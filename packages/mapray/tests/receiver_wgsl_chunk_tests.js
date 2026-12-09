// 影と点光源を受けるマテリアル (地表・B3D・glTF) の WGSL が、影の可視度と点光源の評価を共通の部品から取り込むことのテスト
import { RenderPass, RenderState, TextureFormat } from "../dist/es/gpu/index";
import SurfacePipeline from "../dist/es/SurfacePipeline";
import B3dPipeline from "../dist/es/B3dPipeline";
import ModelPipeline from "../dist/es/ModelPipeline";
import ShaderPreprocessor from "../dist/es/gpu/ShaderPreprocessor";
import { punctualShaderDefines } from "../dist/es/PunctualGrid";
import csm_shadow_wgsl from "../dist/es/shader/wgsl/common/csm_shadow.wgsl";
import punctual_wgsl from "../dist/es/shader/wgsl/common/punctual.wgsl";
import { MODEL_WGSL_VARIANTS } from "./helpers/model_material_variants";


const PASS  = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA16F } ] } );
const STATE = new RenderState( {} );

const RECEIVERS = {
    surface: () => SurfacePipeline.option( PASS, STATE, { punctual: true, smooth_normal: true, atmosphere: true } ),
    b3d:     () => B3dPipeline.option( PASS, STATE, { punctual: true } ),
    gltf:    () => ModelPipeline.option( PASS, STATE, MODEL_WGSL_VARIANTS["punctual/physical"] ),
};

// マテリアルの前処理はライトグリッドの定数 (MAPRAY_PUNCTUAL_*) を本文で置き換えるので、部品も同じ定義で前処理してから比べる
const preprocessed = chunk => new ShaderPreprocessor( { defines: punctualShaderDefines() } ).process( chunk, "chunk" );

const FUNCTIONS = [
    [ "csmSampleVisibility",         preprocessed( csm_shadow_wgsl ) ],
    [ "csmSampleVisibilityNoNormal", preprocessed( csm_shadow_wgsl ) ],
    [ "mapray_evaluate_punctual",    preprocessed( punctual_wgsl ) ],
    [ "mapray_punctual_slice",       preprocessed( punctual_wgsl ) ],
];


function stripComments( source )
{
    return source.replace( /\/\*[\s\S]*?\*\//g, "" ).replace( /\/\/[^\n]*/g, "" );
}


/** `fn <name>(` で始まる定義の全文 (閉じ括弧が行頭の `}` まで) の一覧 */
function definitionsOf( source, name )
{
    const code = stripComments( source );
    return [ ...code.matchAll( new RegExp( `\\bfn\\s+${name}\\s*\\(`, "g" ) ) ]
        .map( m => code.slice( m.index, code.indexOf( "\n}", m.index ) + 2 ) );
}


test.each( Object.keys( RECEIVERS ) )( "the WGSL of the surface, B3D and glTF receivers defines csmSampleVisibility and mapray_evaluate_punctual exactly once, from the common chunk (%s)", name => {
    const fragment = RECEIVERS[name]().shader.fragment_wgsl;
    for ( const [ fn, chunk ] of FUNCTIONS ) {
        expect( [ fn, definitionsOf( fragment, fn ) ] ).toEqual( [ fn, definitionsOf( chunk, fn ) ] );
    }
} );


test( "the WGSL csmSampleVisibility, like the GLSL one, draws no shadow beyond u_shadowFar and fades towards it from u_cascadeFadeStart", () => {
    const [ wgsl ] = definitionsOf( csm_shadow_wgsl, "csmSampleVisibility" );
    expect( wgsl ).toMatch( /if \( viewDepth >= u_shadow\.u_shadowFar \) \{\s*return 1\.0;\s*\}/ );
    expect( wgsl ).toMatch( /let farFadeStart = u_shadow\.u_shadowFar \* u_shadow\.u_cascadeFadeStart;/ );
    expect( wgsl ).toMatch( /v = mix\( v, 1\.0, \( viewDepth - farFadeStart \) \/ \( u_shadow\.u_shadowFar - farFadeStart \) \);/ );
} );


test( "the WGSL moonlight of the ground and glTF dims by the luminance of the transmittance only", () => {
    for ( const fragment of [ RECEIVERS.surface().shader.fragment_wgsl, RECEIVERS.gltf().shader.fragment_wgsl ] ) {
        const code = stripComments( fragment );
        expect( code ).toMatch( /fn mapray_atmosphere_moon_T_to_top\([^)]*\) -> vec3<f32>\s*\{\s*return vec3<f32>\( dot\( mapray_atmosphere_T_to_top\( view_height_km, cos_moon_zenith \), MAPRAY_LUMA_WEIGHTS \) \);/ );
        expect( code ).not.toMatch( /mapray_atmosphere_T_to_top\( [a-z_.]+, (?:cos_moon_zenith|moon_zen) \)(?!, MAPRAY_LUMA_WEIGHTS)/ );
    }
} );
