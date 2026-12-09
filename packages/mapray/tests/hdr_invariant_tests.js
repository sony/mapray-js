// トーンマップ前の HDR FBO はシーン単位 (露出はトーンマップが掛ける)。そこへ描く
// シェーダーは「光を計算した物理値」か「表示色をシーン単位へ写した値」のどちらかを
// 書かなければならない。表示色を素で書くと露出ぶん (既定 14 倍) 明るく飽和し、bloom も出る。
//
// 約束は材質ごとに別のファイルにあり、1 つを読んでも破れたと分からないので、全シェーダーを
// 表に載せて分類ごとに検査する。表に無いシェーダー・材質が増えると落ちる。
import fs from "fs";
import path from "path";
import ts from "typescript";

import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import PostProcessPipeline from "../dist/es/PostProcessPipeline";
import * as AtmosphereLighting from "../dist/es/AtmosphereLighting";
import * as AtmosphereUniforms from "../dist/es/AtmosphereUniforms";
import UniformBufferFormat from "../dist/es/gpu/UniformBufferFormat";
import Atmosphere from "../dist/es/Atmosphere";
import { TonemapMode, tonemapModeCode } from "../dist/es/TonemapMode";

const SRC_DIR    = path.join( __dirname, "..", "src" );
const SHADER_DIR = path.join( SRC_DIR, "shader" );
const readSrc    = name => fs.readFileSync( path.join( SRC_DIR, name ), "utf8" );
const readShader = name => fs.readFileSync( path.join( SHADER_DIR, name ), "utf8" );
const stripComments = src => src.replace( /\/\*[\s\S]*?\*\//g, "" ).replace( /\/\/[^\n]*/g, "" );


/** 光を計算する。出力は物理値 (LDR 直描画では mapray_ldr_tonemap で終わる)。 */
const PHYSICAL = "physical";
/** 表示色で決める。シェーダーが u_display_to_scene か u_inv_ldr_exposure で変換する。 */
const DISPLAY = "display";
/** 表示色で決める。材質が CPU で露出の逆数を掛けた uniform を渡す。 */
const DISPLAY_CPU = "display-cpu";
/** HDR FBO には描かない (LUT・焼き込み・深度・ピック・ポストプロセス)。 */
const NOT_SCENE = "not-scene";


/**
 * 全フラグメントシェーダーの分類と、それを使う材質 (src からの相対パス)。
 * vert は色を頂点で決めるシェーダーのときだけ書く。
 */
const SHADERS = {
    "atmosphere.frag":                     { cls: PHYSICAL,    material: "SkyMaterial.ts", pipeline: "SkyPipeline.ts" },
    "sun.frag":                            { cls: PHYSICAL,    material: "SunMaterial.ts", pipeline: "SunPipeline.ts" },
    "moon.frag":                           { cls: PHYSICAL,    material: "MoonMaterial.ts", pipeline: "MoonPipeline.ts" },
    "water.frag":                          { cls: PHYSICAL,    material: "WaterMaterial.ts", pipeline: "WaterPipeline.ts" },
    "b3d_basic.frag":                      { cls: PHYSICAL,    material: "B3dMaterial.ts", pipeline: "B3dPipeline.ts" },
    "tiles3d_basic.frag":                  { cls: PHYSICAL,    material: "3dtiles/Tiles3DMaterial.ts", pipeline: "3dtiles/Tiles3DPipeline.ts" },
    "surface.frag":                        { cls: PHYSICAL,    material: "SurfaceMaterial.ts", pipeline: "SurfacePipeline.ts" },
    "model.frag":                          { cls: PHYSICAL,    material: "ModelMaterial.ts", pipeline: "ModelPipeline.ts" },

    "cloud.frag":                          { cls: DISPLAY,     material: "CloudMaterial.ts", pipeline: "CloudPipeline.ts" },
    "star.frag":                           { cls: DISPLAY,     material: "StarMaterial.ts", pipeline: "StarPipeline.ts", vert: "star.vert" },
    "contour_surface.frag":                { cls: DISPLAY,     material: "ContourSurfaceMaterial.ts", pipeline: "ContourSurfacePipeline.ts" },
    "wireframe.frag":                      { cls: DISPLAY,     material: "WireframeMaterial.ts", pipeline: "WireframePipeline.ts" },
    "flake_bbox.frag":                     { cls: DISPLAY,     material: "debug/GlobeDebugPlugin.ts", pipeline: "FlakeBboxPipeline.ts" },
    "b3d_cube.frag":                       { cls: DISPLAY,     material: "B3dCubeMaterial.ts", pipeline: "B3dCubePipeline.ts" },
    "point_cloud_debug_face.frag":         { cls: DISPLAY,     material: "debug/PointCloudDebugPlugin.ts", pipeline: "PointCloudDebugPipeline.ts" },
    "point_cloud_debug_wire.frag":         { cls: DISPLAY,     material: "debug/PointCloudDebugPlugin.ts", pipeline: "PointCloudDebugPipeline.ts" },
    "polygon.frag":                        { cls: DISPLAY,     material: "PolygonMaterial.ts", pipeline: "PolygonPipeline.ts" },
    "polygon2.frag":                       { cls: DISPLAY,     material: "PolygonMaterial.ts", pipeline: "PolygonPipeline.ts" },
    "line.frag":                           { cls: DISPLAY,     material: "LineMaterial.ts", pipeline: "LinePipeline.ts" },
    "line2.frag":                          { cls: DISPLAY,     material: "LineMaterial.ts", pipeline: "LinePipeline.ts" },
    "text.frag":                           { cls: DISPLAY,     material: "TextMaterial.ts", pipeline: "TextPipeline.ts" },
    "simple_text.frag":                    { cls: DISPLAY,     material: "SimpleTextMaterial.ts", pipeline: "SimpleTextPipeline.ts" },
    "pin.frag":                            { cls: DISPLAY,     material: "PinMaterial.ts", pipeline: "PinPipeline.ts" },
    "image_icon.frag":                     { cls: DISPLAY,     material: "ImageIconMaterial.ts", pipeline: "ImageIconPipeline.ts" },
    "flat_color_scene.frag":               { cls: DISPLAY,     material: "FlatColorMaterial.ts", pipeline: "FlatColorPipeline.ts" },
    "vectile/symbol_color.frag":           { cls: DISPLAY,     material: "vectile/style_layers/symbol.ts", pipeline: "vectile/SymbolPipeline.ts" },
    "vectile/symbol_sdfield.frag":         { cls: DISPLAY,     material: "vectile/style_layers/symbol.ts", pipeline: "vectile/SymbolPipeline.ts" },

    "milkyway.frag":                       { cls: DISPLAY_CPU, material: "MilkyWayMaterial.ts", pipeline: "MilkyWayPipeline.ts" },
    "constellation.frag":                  { cls: DISPLAY_CPU, material: "ConstellationMaterial.ts", pipeline: "ConstellationPipeline.ts" },

    "atmosphere_transmittance_lut.frag":   { cls: NOT_SCENE,   material: "AtmosphereLUT.ts", pipeline: "TransmittanceLutPipeline.ts" },
    "atmosphere_multi_scattering_lut.frag":{ cls: NOT_SCENE,   material: "AtmosphereLUT.ts", pipeline: "MultiScatteringLutPipeline.ts" },
    "atmosphere_skyview_lut.frag":         { cls: NOT_SCENE,   material: "AtmosphereLUT.ts", pipeline: "SkyViewLutPipeline.ts" },
    "atmosphere_aerial_perspective_lut.frag": { cls: NOT_SCENE, material: "AtmosphereLUT.ts", pipeline: "AerialPerspectiveLutPipeline.ts" },
    "atmosphere_cubemap_render.frag":      { cls: NOT_SCENE,   material: "PMREMGenerator.ts", pipeline: "PMREMPipeline.ts" },
    "environment_render.frag":             { cls: NOT_SCENE,   material: "PMREMGenerator.ts", pipeline: "PMREMPipeline.ts" },
    "environment_blur.frag":               { cls: NOT_SCENE,   material: "PMREMGenerator.ts", pipeline: "PMREMPipeline.ts" },
    "environment_ggx.frag":                { cls: NOT_SCENE,   material: "PMREMGenerator.ts", pipeline: "PMREMPipeline.ts" },
    "environment_irradiance.frag":         { cls: NOT_SCENE,   material: "PMREMGenerator.ts", pipeline: "PMREMPipeline.ts" },
    "water_foam.frag":                     { cls: NOT_SCENE,   material: "WaterFoamMaterial.ts", pipeline: "WaterFoamPipeline.ts" },
    "depth.frag":                          { cls: NOT_SCENE,   material: "PickTool.ts", pipeline: "DepthReadbackPipeline.ts" },
    "shadow_depth_flake.frag":             { cls: NOT_SCENE,   material: "ShadowDepthFlakePipeline.ts", pipeline: "shader/ShadowCasterShader.ts" },
    "rid_readback.frag":                   { cls: NOT_SCENE,   material: "PickTool.ts", pipeline: "RidReadbackPipeline.ts" },
    "feature_id_readback.frag":            { cls: NOT_SCENE,   material: "PickTool.ts", pipeline: "FeatureIdReadbackPipeline.ts" },
    "rid.frag":                            { cls: NOT_SCENE,   material: "TextMaterial.ts", pipeline: "TextPipeline.ts" },
    "b3d_rid.frag":                        { cls: NOT_SCENE,   material: "B3dMaterial.ts" },
    "surface_rid.frag":                    { cls: NOT_SCENE,   material: "SurfaceMaterial.ts", pipeline: "SurfacePipeline.ts" },
    "image_icon_rid.frag":                 { cls: NOT_SCENE,   material: "ImageIconMaterial.ts", pipeline: "ImageIconPipeline.ts" },
    "vectile/symbol_color_rid.frag":       { cls: NOT_SCENE,   material: "vectile/style_layers/symbol.ts", pipeline: "vectile/SymbolPipeline.ts" },
    "vectile/symbol_sdfield_rid.frag":     { cls: NOT_SCENE,   material: "vectile/style_layers/symbol.ts", pipeline: "vectile/SymbolPipeline.ts" },
    "tonemap_composite.frag":              { cls: NOT_SCENE,   material: "PostProcessPipeline.ts", pipeline: "TonemapPipeline.ts" },
    "bloom_extract.frag":                  { cls: NOT_SCENE,   material: "PostProcessPipeline.ts", pipeline: "BloomExtractPipeline.ts" },
    "bloom_blur.frag":                     { cls: NOT_SCENE,   material: "PostProcessPipeline.ts", pipeline: "BloomBlurPipeline.ts" },
    "bloom_downsample.frag":               { cls: NOT_SCENE,   material: "PostProcessPipeline.ts", pipeline: "BloomDownsamplePipeline.ts" },
    "bloom_upsample.frag":                 { cls: NOT_SCENE,   material: "PostProcessPipeline.ts", pipeline: "BloomUpsamplePipeline.ts" },
    "sun_shafts.frag":                     { cls: NOT_SCENE,   material: "PostProcessPipeline.ts", pipeline: "SunShaftsPipeline.ts" },
    "ae_downsample.frag":                  { cls: NOT_SCENE,   material: "PostProcessPipeline.ts", pipeline: "AeDownsamplePipeline.ts" },
    "ae_adapt.frag":                       { cls: NOT_SCENE,   material: "PostProcessPipeline.ts", pipeline: "AeAdaptPipeline.ts" },
    "fxaa.frag":                           { cls: NOT_SCENE,   material: "PostProcessPipeline.ts", pipeline: "FxaaPipeline.ts" },
    "ldr_present.frag":                    { cls: NOT_SCENE,   material: "PostProcessPipeline.ts", pipeline: "LdrPresentPipeline.ts" },
};


/**
 * シェーダーをソース中で組み立てる材質 (Material.ShaderSourceBuilder)。
 * exempt は既知の未対応。理由を値の文字列に書く。
 */
const INLINE_MATERIALS = {
    "PointCloudMaterial.ts":            { cls: PHYSICAL },
    "RastermapTilesPolygonMaterial.ts": { cls: DISPLAY },
};


/** 物理値を出す印。シェーダーか材質が光源の強さを読んでいる。 */
const PHYSICAL_MARK = /u_sun_illuminance|mapray_atmosphere_|u_disc_radiance|resolveSunIlluminance|resolveMoonIlluminance/;
/** 表示色をシーン単位へ写す印 (シェーダー側)。宣言を除いた式の中で探す。 */
const DISPLAY_SHADER_MARK = /u_display_to_scene|u_inv_ldr_exposure/;
/** 表示色の写像を材質が束縛している印。 */
const DISPLAY_BIND_MARK = /"u_display_to_scene"|"u_ldr_exposure"|\bu_display_to_scene:(?!\s*f32\b)/;
/** パイプラインのグループ 0 のレイアウトが、LDR 出力のブロック (`u_inv_ldr_exposure` を持つ) を読む目印 */
const LDR_BLOCK_MARK = /SHARED_BLOCK_ENTRIES\.ldr_output\b/;
/** パイプラインのグループ 0 のレイアウトが、ビューのブロック (`u_display_to_scene` を持つ) を読む目印 */
const VIEW_BLOCK_MARK = /SHARED_BLOCK_ENTRIES\.view\b/;
/** CPU 側で露出の逆数を掛けている印。 */
const DISPLAY_CPU_MARK = /\/\s*(?:render_)?stage\.ldr_exposure|1\.0 \/ render_stage\.ldr_exposure/;


function listFragments( dir, prefix = "" )
{
    const out = [];
    for ( const entry of fs.readdirSync( dir, { withFileTypes: true } ) ) {
        const rel = prefix + entry.name;
        if ( entry.isDirectory() ) {
            if ( entry.name !== "common" ) out.push( ...listFragments( path.join( dir, entry.name ), rel + "/" ) );
        }
        else if ( entry.name.endsWith( ".frag" ) ) {
            out.push( rel );
        }
    }
    return out.sort();
}


function listSources( dir, prefix = "" )
{
    const out = [];
    for ( const entry of fs.readdirSync( dir, { withFileTypes: true } ) ) {
        const rel = prefix + entry.name;
        if ( entry.isDirectory() ) {
            if ( entry.name !== "shader" && entry.name !== "wasm" ) out.push( ...listSources( path.join( dir, entry.name ), rel + "/" ) );
        }
        else if ( /\.(ts|js)$/.test( entry.name ) && !entry.name.endsWith( ".d.ts" ) ) {
            out.push( rel );
        }
    }
    return out;
}


/** uniform の宣言を除く。宣言だけでは色に掛かっていない。 */
const stripDeclarations = src => src.replace( /^\s*uniform\s+(?:(?:lowp|mediump|highp)\s+)?float\s+(?:u_display_to_scene|u_inv_ldr_exposure)\s*;/gm, "" );


/** src 中の class 宣言を、本体の {} ごと切り出す。 */
function classBlocks( src )
{
    const out = [];
    const re = /\bclass\s+(\w+)[^{]*\{/g;
    for ( let m; ( m = re.exec( src ) ) !== null; ) {
        let depth = 1;
        let i = re.lastIndex;
        for ( ; i < src.length && depth > 0; ++i ) {
            if ( src[i] === "{" ) ++depth;
            else if ( src[i] === "}" ) --depth;
        }
        out.push( { start: m.index, end: i, text: src.slice( m.index, i ) } );
    }
    return out;
}


function importOf( src, file )
{
    const name = path.basename( file ).replace( /\.ts$/, "" );
    return new RegExp( `import\\s+(\\w+)\\s+from\\s+"[^"]*/${ name.replace( ".", "\\." ) }"` ).exec( src );
}


/** 基底のマテリアルの名前から、そのファイル。子の class の本体に基底の本体を足すときに読む */
const ENTITY_BASES = { EntityMaterial: "EntityMaterial.ts", PointEntityMaterial: "PointEntityMaterial.ts" };


/**
 * class の本体に、`u_display_to_scene` をバインドする EntityMaterial までの基底クラスの本体を追加する。
 * `setParameters` が基底クラスの実装を呼ばない場合は、そこで打ち切る。
 */
function withEntityBases( cls_text )
{
    const base = /extends\s+(\w+)/.exec( cls_text.slice( 0, cls_text.indexOf( "{" ) ) )?.[1];
    if ( !( base in ENTITY_BASES ) ) return cls_text;
    const overrides = /\bsetParameters\s*\([^)]*\)\s*(?::\s*void\s*)?\{/.test( cls_text );
    const calls_base = /super\.setParameters\(/.test( cls_text );
    if ( overrides && !calls_base ) return cls_text;
    const base_cls = classBlocks( stripComments( readSrc( ENTITY_BASES[base] ) ) ).find( c => new RegExp( `^class\\s+${base}\\b` ).test( c.text ) );
    return cls_text + withEntityBases( base_cls.text );
}


/**
 * マテリアルのファイルのうち、fragment シェーダーを使う class の本体。シェーダーをマテリアルが読まず
 * パイプラインが読むときは、そのパイプラインを使う class。基底の本体は {@link withEntityBases} が足す。
 */
function materialClassText( file, shader, pipeline )
{
    const src = stripComments( readSrc( file ) );
    const imp = importOf( src, shader ) ?? ( pipeline ? importOf( src, pipeline ) : null );
    if ( !imp ) throw new Error( `${file} imports neither ${shader} nor ${pipeline}` );
    const use_re = new RegExp( `\\b${ imp[1] }\\b`, "g" );
    use_re.lastIndex = imp.index + imp[0].length;
    // モジュールの定数で使う名前もあるので、class の中の最初の使い所を探す
    const blocks = classBlocks( src );
    let cls;
    for ( let m; cls === undefined && ( m = use_re.exec( src ) ) !== null; ) {
        cls = blocks.filter( c => c.start <= m.index && m.index < c.end ).pop();
    }
    if ( !cls ) throw new Error( `${file}: ${imp[1]} is not used inside a class` );
    return withEntityBases( cls.text );
}


/**
 * 表示色の変換を、ステージごとの uniform ブロックの値の表から受けるか
 *
 * パイプラインが LDR 出力のブロックか、ビューのブロックを読む。ほかのパイプラインのレイアウトを使うパイプライン
 * (ピンの `TextPipeline.LAYOUTS` ほか) は、使う先のパイプラインを見る。
 */
function receivesDisplayMapping( pipeline )
{
    const src = stripComments( readSrc( pipeline ) );
    if ( LDR_BLOCK_MARK.test( src ) || VIEW_BLOCK_MARK.test( src ) ) return true;
    const shared = src.match( /\b(\w+Pipeline)\.(?:LAYOUTS|DRAW_BINDINGS)\b/ );
    return shared !== null && `${shared[1]}.ts` !== path.basename( pipeline ) &&
           receivesDisplayMapping( path.join( path.dirname( pipeline ), `${shared[1]}.ts` ) );
}


/** 材質のソースに、基底の EntityMaterial (u_display_to_scene を束縛する) を足したもの。 */
function materialText( file )
{
    const src = stripComments( readSrc( file ) );
    return /extends\s+EntityMaterial\b/.test( src ) ? src + stripComments( readSrc( "EntityMaterial.ts" ) ) : src;
}



/** `Material.sendUniforms` の偽物が受け取った値を、GLSL から見える形で `calls` に残す。BOOL は GLSL の bool として真偽に戻す */
function recordUniforms( calls, format, values ) {
    for ( const [ name, value ] of Object.entries( values ) ) {
        const uniform = format.uniforms.find( u => u.name === name );
        if ( uniform === undefined ) throw new Error( `${name} is not in the uniform block` );
        calls[name] = uniform.type === UniformBufferFormat.UniformType.BOOL ? value !== 0 : value;
    }
}

describe( "units of shaders that draw into the HDR FBO", () => {

    test( "every fragment shader is in the table", () => {
        const missing = listFragments( SHADER_DIR ).filter( f => !( f in SHADERS ) );
        expect( missing ).toEqual( [] );
        const stale = Object.keys( SHADERS ).filter( f => !fs.existsSync( path.join( SHADER_DIR, f ) ) );
        expect( stale ).toEqual( [] );
    } );

    test( "every file that loads a shader and every material built in source is in the table", () => {
        const listed = new Set( [ ...Object.values( SHADERS ).map( e => e.material ),
                                  ...Object.values( SHADERS ).map( e => e.pipeline ).filter( f => f ),
                                  ...Object.keys( INLINE_MATERIALS ) ] );
        const unlisted = listSources( SRC_DIR ).filter( f => {
            if ( f === "Material.ts" ) return false;
            // キャンバスへ写すときの FXAA。HDR の描画先へは描かない
            if ( f === "gpu/webgl2/WebGL2CanvasPresenter.ts" ) return false;
            const src = readSrc( f );
            const loads = /from\s+"(?:\.\.?\/)+shader\/[^"]+\.frag"/.test( src );
            const builds = /new\s+Material\.ShaderSourceBuilder\(/.test( src );
            return ( loads || builds ) && !listed.has( f );
        } );
        expect( unlisted ).toEqual( [] );
    } );

    test( "the pipeline of each row loads the shader, and the material uses the pipeline", () => {
        const importOf = ( src, file ) => new RegExp(
            `import\\s+\\w+\\s+from\\s+"[^"]*/${ path.basename( file ).replace( /\.ts$/, "" ).replace( ".", "\\." ) }"` ).test( src );
        const wrong = Object.entries( SHADERS )
            .filter( ( [ , { pipeline } ] ) => pipeline )
            .filter( ( [ shader, { material, pipeline } ] ) =>
                !importOf( stripComments( readSrc( pipeline ) ), shader ) ||
                !importOf( stripComments( readSrc( material ) ), pipeline ) )
            .map( ( [ shader ] ) => shader );
        expect( wrong ).toEqual( [] );
    } );

    for ( const [ file, { cls, material, pipeline, vert } ] of Object.entries( SHADERS ) ) {
        if ( cls === NOT_SCENE ) continue;
        test( `${file} (${cls})`, () => {
            // コメントに名前があるだけで通らないよう、コードだけを見る。
            const shader = stripComments( readShader( file ) + "\n" + ( vert ? readShader( vert ) : "" ) );
            const mat = materialText( material );
            if ( cls === PHYSICAL ) {
                expect( shader + mat ).toMatch( PHYSICAL_MARK );
            }
            else if ( cls === DISPLAY ) {
                expect( stripDeclarations( shader ) ).toMatch( DISPLAY_SHADER_MARK );
                // 同じファイルの別の class が束縛していても、このシェーダーには届かない。
                expect( DISPLAY_BIND_MARK.test( materialClassText( material, file, pipeline ) ) ||
                        receivesDisplayMapping( pipeline ) ).toBe( true );
            }
            else {
                expect( mat ).toMatch( DISPLAY_CPU_MARK );
            }
        } );
    }

    for ( const [ file, { cls, exempt } ] of Object.entries( INLINE_MATERIALS ) ) {
        ( exempt ? test.skip : test )( `${file} (${cls}, shader source assembled in code)`, () => {
            const src = materialText( file );
            const pipeline = file.replace( /Material\.ts$/, "Pipeline.ts" );
            if ( cls === PHYSICAL ) {
                // 大気の値は、パイプラインが読む共有の u_atmosphere へステージが作る
                expect( stripComments( readSrc( pipeline ) ) ).toMatch( /SHARED_BLOCK_ENTRIES\.atmosphere\b/ );
            }
            expect( stripDeclarations( src ) ).toMatch( DISPLAY_SHADER_MARK );
            expect( DISPLAY_BIND_MARK.test( src ) || receivesDisplayMapping( pipeline ) ).toBe( true );
        } );
    }

    // 点群は物理ライティングの材質だが、大気を掛けない経路 (大気なし・OFF・env off) では
    // 埋め込み RGB (表示色) をそのまま HDR FBO へ書く。PHYSICAL の印は照明経路だけで
    // 満たされてしまうので、表示色を linear 化して書く箇所を個別に見る。
    test( "PointCloudMaterial.ts: unlit paths map display colors with u_inv_ldr_exposure", () => {
        const src = stripComments( readSrc( "PointCloudMaterial.ts" ) );
        const writes = src.match( /o_color\.rgb\s*=\s*mapray_display_to_scene\([^;]*;/g ) ?? [];
        // 大気 hook の非 active 分岐と OFF hook の 2 箇所
        expect( writes.length ).toBe( 2 );
        for ( const w of writes ) {
            expect( w ).toMatch( /pow\(\s*o_color\.rgb,\s*vec3\(\s*2\.2\s*\)\s*\),\s*u_inv_ldr_exposure\s*\);$/ );
        }
        // OFF hook は atmosphere_ground.glsl を取り込まないので自前で宣言する
        const off = src.slice( src.indexOf( 'name: "off-linear-color"' ) );
        expect( off.slice( 0, off.indexOf( "postamble" ) ) ).toMatch( /uniform float u_inv_ldr_exposure;/ );
    } );


    // 大気が無い HDR フレームでは露出の逆数だけだと曲線の分だけ地図が暗くなる。
    // 地表・B3D・点群の、表示色をトーンマップ前へ入れる経路は共通の写像を通す。
    // .ts のマテリアルは GLSL と WGSL の hook を同じファイルに持つ。WGSL は係数をブロックの名前を付けて読むので、それで見分ける
    test.each( [
        [ "shader/surface.frag",              1, 0 ],
        [ "RastermapTilesPolygonMaterial.ts", 1, 0 ],
        [ "shader/b3d_basic.frag",            1, 0 ],
        [ "shader/tiles3d_basic.frag",        1, 0 ],
        [ "PointCloudMaterial.ts",            2, 2 ],
    ] )( "%s maps display colors through mapray_display_to_scene", ( file, glsl, wgsl ) => {
        const src = stripComments( readSrc( file ) );
        const calls = src.match( /mapray_display_to_scene\([^;]*;/g ) ?? [];
        const wgsl_call = /\bu_(?:ldr|frame)\.u_(?:inv_ldr_exposure|display_to_scene)\b/;
        expect( calls.filter( c => !wgsl_call.test( c ) ).length ).toBe( glsl );
        expect( calls.filter( c => wgsl_call.test( c ) ).length ).toBe( wgsl );
    } );


    test( "the exact inverse applies only to HDR frames without an atmosphere", () => {
        const src = readSrc( "AtmosphereLighting.ts" );
        expect( src ).toMatch( /u_display_exact_inverse: \( !ldr_output && !viewer\.atmosphere \) \? 1 : 0/ );
    } );

    test( "the display-color factor is 1 after the tonemap and on direct-to-canvas frames", () => {
        const stage = readSrc( "RenderStage.ts" );
        expect( stage ).toMatch( /get display_to_scene\(\): number\s*\{\s*return this\.ldr_output \? 1\.0 : 1\.0 \/ this\.ldr_exposure;/ );
        // 注記エンティティはビューの uniform ブロックを参照する。`ldr_output` ごとの値は `stage_blocks_tests` で検証する。
        expect( stripComments( readSrc( "StageBlocks.ts" ) ) ).toMatch( /\bu_display_to_scene:\s*stage\.display_to_scene,/ );
    } );

} );


// --- トーンマップの順写像・逆写像 (LDR 直描画) ----------------

describe( "tonemap_composite.frag and ldr_output.glsl share one tonemap curve and its exact inverse", () => {

    const composite = stripComments( readShader( "tonemap_composite.frag" ) );
    const curve     = stripComments( readShader( "common/tonemap_curve.glsl" ) );
    const ldr       = stripComments( readShader( "common/ldr_output.glsl" ) );

    // 定数は ShaderConstants の 1 箇所 (シェーダへは MAPRAY_ マクロで注入)。
    const LC = ( () => {
        const source = fs.readFileSync( path.join( __dirname, "..", "src", "ShaderConstants.ts" ), "utf8" );
        const js = ts.transpileModule( source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } } ).outputText;
        const module = { exports: {} };
        new Function( "module", "exports", js )( module, module.exports );
        return module.exports;
    } )();
    const rows = c => [ [ c[0], c[3], c[6] ], [ c[1], c[4], c[7] ], [ c[2], c[5], c[8] ] ];   // 列優先 → 行
    const mul = ( m, v ) => m.map( r => r[0] * v[0] + r[1] * v[1] + r[2] * v[2] );

    const IN      = rows( LC.ACES_INPUT_MAT );
    const OUT     = rows( LC.ACES_OUTPUT_MAT );
    const IN_INV  = rows( LC.ACES_INPUT_MAT_INV );
    const OUT_INV = rows( LC.ACES_OUTPUT_MAT_INV );
    const [ p, q, r, s, t ] = [ LC.ACES_FIT_A, LC.ACES_FIT_B, LC.ACES_FIT_C, LC.ACES_FIT_D, LC.ACES_FIT_E ];
    const WHITE_POINT = [ ...LC.TONEMAP_WHITE_POINT ];
    const LDR_CLAMP   = Number( ldr.match( /mapray_tonemap_curve_inverse\( display_rgb, ([\d.]+) \)/ )[1] );

    // tonemap_composite.frag の式 (ディザを除く)
    const forward = ( x, aces, gamma ) => {
        const l = aces
            ? mul( OUT, mul( IN, x ).map( v => ( v * ( v + p ) - q ) / ( v * ( r * v + s ) + t ) ) ).map( v => Math.min( Math.max( v, 0 ), 1 ) )
            : x.map( ( v, k ) => 1 - Math.exp( -v / WHITE_POINT[k] ) );
        return gamma ? l.map( v => Math.sign( v ) * Math.pow( Math.abs( v ), 1 / 2.2 ) ) : l;
    };
    // シェーダーの式を JS に写したもの (mapray_tonemap_curve_inverse / mapray_aces_rrt_odt_fit_inverse)
    const inv = ( c, aces, gamma, clamp ) => {
        const cc = c.map( v => Math.min( Math.max( v, 0 ), clamp ) );
        const l = gamma ? cc.map( v => Math.pow( v, 2.2 ) ) : cc;
        if ( !aces ) return l.map( ( v, k ) => -Math.log( 1 - v ) * WHITE_POINT[k] );
        const y = mul( OUT_INV, l );
        const v = y.map( y => {
            const A = r * y - 1, B = s * y - p, C = t * y + q;
            return 2 * C / ( Math.sqrt( B * B - 4 * A * C ) - B );
        } );
        return mul( IN_INV, v );
    };

    test( "the final tonemap pass calls the shared curve and defines no curve of its own", () => {
        expect( composite ).toMatch( /vec3 ldr = mapray_tonemap_curve\( combined \);/ );
        for ( const own of [ /aces_rrt_odt_fit\s*\(/, /pbr_neutral\s*\(/, /WHITE_POINT/, /ACES_(INPUT|OUTPUT)_MAT/, /uniform\s+\w+\s+u_tonemap_mode/ ] ) {
            expect( composite ).not.toMatch( own );
        }
        expect( readSrc( "TonemapPipeline.ts" ) ).toMatch( /tonemap_composite_fs_code\.replace\( \/\^#version\[\^\\n\]\*\\n\/, version => version \+ tonemap_curve_glsl \+ "\\n" \)/ );
        // replace() は先頭の #version の行にしか当たらない。先頭にコメントや空行が入ると曲線が入らずコンパイルできない
        expect( readShader( "tonemap_composite.frag" ) ).toMatch( /^#version[^\n]*\n/ );
        // 曲線の定義は tonemap_curve.glsl だけにある
        expect( ldr ).not.toMatch( /vec3 mapray_tonemap_curve\(/ );
        expect( curve ).toMatch( /vec3 mapray_tonemap_curve\( vec3 exposed \)/ );
    } );

    test( "u_tonemap_mode codes in the shaders match tonemapModeCode", () => {
        // 曲線ごとの目印。番号だけ入れ替えても落ちるように、分岐の中身で見分ける。
        // 順写像と逆写像 (mapray_tonemap_curve_inverse) の両方を見る。
        const marks = [
            [ TonemapMode.ACES,        /ACES_OUTPUT_MAT \* (?:mapray_)?aces_rrt_odt_fit\(/ ],
            [ TonemapMode.PBR_NEUTRAL, /(?:mapray_)?pbr_neutral\(/ ],
            [ TonemapMode.ACES,        /MAPRAY_ACES_INPUT_MAT_INV \* mapray_aces_rrt_odt_fit_inverse\(/ ],
            [ TonemapMode.PBR_NEUTRAL, /mapray_pbr_neutral_inverse\(/ ],
        ];
        for ( const [ src, used ] of [ [ curve, marks ] ] ) {
            for ( const [ mode, mark ] of used ) {
                const branch = src.match( new RegExp( "if \\( u_tonemap_mode == (MAPRAY_\\w+) \\) \\{([^}]*)\\}", "g" ) )
                    .map( b => b.match( /u_tonemap_mode == MAPRAY_(\w+) \) \{([\s\S]*)\}/ ) )
                    .find( m => mark.test( m[2] ) );
                expect( LC[branch[1]] ).toBe( tonemapModeCode( mode ) );
            }
        }
        // 1-exp は既定の else 側。ACES / PBR Neutral のどちらとも違う番号であること自体を見る
        expect( [ LC.TONEMAP_MODE_ACES, LC.TONEMAP_MODE_PBR_NEUTRAL ] ).not.toContain( tonemapModeCode( TonemapMode.EXPONENTIAL ) );
    } );

    test( "the shared curve follows the tonemap settings (mode / gamma)", () => {
        const from = curve.slice( curve.indexOf( "vec3 mapray_tonemap_curve( vec3 exposed )" ) );
        const body = from.slice( 0, from.indexOf( "return ldr;" ) );
        expect( body ).toMatch( /if \( u_tonemap_mode == MAPRAY_TONEMAP_MODE_ACES \)/ );
        expect( body ).toMatch( /if \( u_tonemap_mode == MAPRAY_TONEMAP_MODE_PBR_NEUTRAL \)/ );
        expect( body ).toMatch( /if \( u_tonemap_gamma \)/ );
        expect( ldr ).toMatch( /vec3 mapray_ldr_tonemap\( vec3 hdr_rgb \)\s*\{\s*return mapray_tonemap_curve\( max\( hdr_rgb, vec3\( 0\.0 \) \) \* u_ldr_exposure \);/ );
    } );

    // 下の往復は JS の写し同士で回すので、写しとシェーダーの式が同じであることをここで押さえる。
    test( "the shader writes the curves and inverses the JS copies model", () => {
        for ( const line of [
            "ldr = clamp( MAPRAY_ACES_OUTPUT_MAT * mapray_aces_rrt_odt_fit( MAPRAY_ACES_INPUT_MAT * exposed ), 0.0, 1.0 );",
            "ldr = vec3( 1.0 ) - exp( -exposed / MAPRAY_TONEMAP_WHITE_POINT );",
            "ldr = sign( ldr ) * pow( abs( ldr ), vec3( 1.0 / 2.2 ) );",
            "l = pow( l, vec3( 2.2 ) );",
            "return MAPRAY_ACES_INPUT_MAT_INV * mapray_aces_rrt_odt_fit_inverse( MAPRAY_ACES_OUTPUT_MAT_INV * l );",
            "return -log( vec3( 1.0 ) - l ) * MAPRAY_TONEMAP_WHITE_POINT;",
            "return 2.0 * c / ( sqrt( b * b - 4.0 * a * c ) - b );",
            "vec3 a = v * ( v + MAPRAY_ACES_FIT_A ) - MAPRAY_ACES_FIT_B;",
            "vec3 b = v * ( MAPRAY_ACES_FIT_C * v + MAPRAY_ACES_FIT_D ) + MAPRAY_ACES_FIT_E;",
        ] ) {
            expect( [ line, curve.includes( line ) ] ).toEqual( [ line, true ] );
        }
    } );

    test( "the inverse of the rational fit uses the same coefficients", () => {
        const body = curve.slice( curve.indexOf( "mapray_aces_rrt_odt_fit_inverse( vec3 y )" ) );
        expect( body ).toContain( "MAPRAY_ACES_FIT_C * y - 1.0" );
        expect( body ).toContain( "MAPRAY_ACES_FIT_D * y - MAPRAY_ACES_FIT_A" );
        expect( body ).toContain( "MAPRAY_ACES_FIT_E * y + MAPRAY_ACES_FIT_B" );
    } );

    test.each( [ [ true, true ], [ true, false ], [ false, true ], [ false, false ] ] )(
        "forward(inverse(c)) = c over [0, 0.99] (aces=%s, gamma=%s)", ( aces, gamma ) => {
            for ( const clamp of [ LDR_CLAMP ] ) {
                let worst = 0;
                for ( let i = 0; i <= 99; ++i ) {
                    const g = i / 100;
                    for ( const c of [ [ g, g, g ], [ g, g * 0.5, g * 0.2 ], [ g * 0.3, g, g * 0.6 ], [ g * 0.2, g * 0.4, g ] ] ) {
                        const back = forward( inv( c, aces, gamma, clamp ), aces, gamma );
                        worst = Math.max( worst, ...back.map( ( v, k ) => Math.abs( v - c[k] ) ) );
                    }
                }
                // 逆行列は前文で 12 桁に丸めて書く。暗部では gamma の傾きで誤差が広がるが、
                // 8bit 出力の 1 LSB (3.9e-3) より十分小さい。
                expect( worst ).toBeLessThan( 1e-4 );
            }
        } );

    // 下の 2 つの写像は JS の写しで回すので、写しとシェーダーの式が同じであることをここで押さえる。
    test( "the shader writes the display-to-scene mappings the JS copies model", () => {
        expect( ldr ).toMatch( /vec3 mapray_display_to_scene\( vec3 display_srgb, vec3 linear, float display_to_scene \)\s*\{\s*if \( u_display_exact_inverse \) \{\s*return mapray_tonemap_curve_inverse\( clamp\( display_srgb, 0\.0, 1\.0 \), 254\.0 \/ 255\.0 \)\s*\/ max\( u_ldr_exposure, 1e-4 \);\s*\}\s*return linear \* display_to_scene;\s*\}/ );
        expect( ldr ).toMatch( /vec3 mapray_display_to_scene_additive\( vec3 display_srgb, vec3 linear, float display_to_scene \)\s*\{\s*vec3 scene = mapray_display_to_scene\( display_srgb, linear, display_to_scene \);\s*if \( u_display_exact_inverse \) \{\s*scene -= mapray_display_to_scene\( vec3\( 0\.0 \), vec3\( 0\.0 \), display_to_scene \);\s*\}\s*return scene;\s*\}/ );
    } );

    describe( "mapray_display_to_scene_additive maps black to zero", () => {
        // mapray_display_to_scene / mapray_display_to_scene_additive の写し
        const toScene = ( c, linear, f, exact, exposure, aces, gamma ) => exact
            ? inv( c.map( v => Math.min( Math.max( v, 0 ), 1 ) ), aces, gamma, 254 / 255 ).map( v => v / Math.max( exposure, 1e-4 ) )
            : linear.map( v => v * f );
        const toSceneAdditive = ( c, linear, f, exact, exposure, aces, gamma ) => {
            const scene = toScene( c, linear, f, exact, exposure, aces, gamma );
            if ( !exact ) return scene;
            const black = toScene( [ 0, 0, 0 ], [ 0, 0, 0 ], f, exact, exposure, aces, gamma );
            return scene.map( ( v, k ) => v - black[k] );
        };
        const EXPOSURES = [ 0.5, 1, 14, 100 ];

        test.each( [ true, false ] )( "the ACES exact inverse of black is positive, so the correction is needed (gamma=%s)", gamma => {
            for ( const exposure of EXPOSURES ) {
                for ( const v of toScene( [ 0, 0, 0 ], [ 0, 0, 0 ], 1 / exposure, true, exposure, true, gamma ) ) {
                    expect( v ).toBeGreaterThan( 1e-4 / exposure );
                }
            }
        } );

        test.each( [ true, false ] )( "adding black emission to a lit color leaves the displayed color unchanged (gamma=%s)", gamma => {
            for ( const exposure of EXPOSURES ) {
                const black = toSceneAdditive( [ 0, 0, 0 ], [ 0, 0, 0 ], 1 / exposure, true, exposure, true, gamma );
                expect( black ).toEqual( [ 0, 0, 0 ] );
                for ( const c of [ [ 0.02, 0.02, 0.02 ], [ 0.2, 0.1, 0.05 ], [ 0.5, 0.7, 0.9 ] ] ) {
                    const lit = toScene( c, c, 1 / exposure, true, exposure, true, gamma );
                    const shown = forward( lit.map( ( v, k ) => ( v + black[k] ) * exposure ), true, gamma );
                    shown.forEach( ( v, k ) => expect( v ).toBeCloseTo( c[k], 4 ) );
                }
            }
        } );

        test( "non-black emission still adds a positive amount", () => {
            for ( const exposure of EXPOSURES ) {
                for ( const v of toSceneAdditive( [ 0.3, 0.3, 0.3 ], [ 0, 0, 0 ], 1 / exposure, true, exposure, true, true ) ) {
                    expect( v ).toBeGreaterThan( 0 );
                }
            }
        } );

        test( "without the exact inverse it keeps linear * display_to_scene", () => {
            const linear = [ 0.0, 0.25, 0.8 ];
            for ( const exposure of EXPOSURES ) {
                const f = 1 / exposure;
                expect( toSceneAdditive( [ 0.1, 0.5, 0.9 ], linear, f, false, exposure, true, true ) )
                    .toEqual( linear.map( v => v * f ) );
            }
        } );
    } );

    test( "tonemap settings are read from their owner, RenderEffects", () => {
        const src = readSrc( "AtmosphereLighting.ts" );
        expect( src ).toMatch( /u_tonemap_mode:\s*tonemapModeCode\( effects\?\.tonemap_mode \?\? TonemapMode\.ACES \)/ );
        expect( src ).toMatch( /u_tonemap_gamma:\s*\( effects\?\.apply_gamma \?\? true \) \? 1 : 0/ );
        expect( src ).toMatch( /const exposure = resolveLDRExposure\( viewer \);/ );
        expect( src ).toMatch( /u_ldr_exposure:\s*exposure,/ );
        expect( src ).toMatch( /u_inv_ldr_exposure:\s*1\.0 \/ exposure,/ );
        // tonemap_composite の分岐と LDR 直描画・逆写像の分岐が同じ設定で切り替わる
        expect( readSrc( "PostProcessPipeline.ts" ) ).toMatch( /u_tonemap_mode:\s*tonemapModeCode\( this\._tonemap_mode \),/ );
        expect( readSrc( "RenderEffects.ts" ) ).toMatch( /pipeline\.setTonemapMode\( this\._tonemap_mode \)/ );
        expect( readSrc( "RenderEffects.ts" ) ).toMatch( /pipeline\.setApplyGamma\( this\._apply_gamma \)/ );
    } );

    test( "every pipeline whose shader includes ldr_output.glsl reads u_ldr, whose values the stage makes with ldrOutputValues", () => {
        const pipelines = listSources( SRC_DIR ).filter( f => /Pipeline\.ts$/.test( f ) );
        const unbound = listSources( SRC_DIR ).filter( f => {
            const src = stripComments( readSrc( f ) );
            if ( !/import\s+ldr_output_glsl\s+from/.test( src ) ) return false;
            if ( LDR_BLOCK_MARK.test( src ) ) return false;
            // GLSL を組むマテリアルは、自分が使うパイプラインのレイアウトで読む
            return !pipelines.some( p => new RegExp( `from\\s+"\\./${ path.basename( p, ".ts" ) }"` ).test( src ) &&
                                         LDR_BLOCK_MARK.test( stripComments( readSrc( p ) ) ) );
        } );
        expect( unbound ).toEqual( [] );
        expect( stripComments( readSrc( "StageBlocks.ts" ) ) ).toMatch( /StageUniforms\.register\(\s*LDR_OUTPUT_BLOCK,\s*ldrOutputValues\s*\);/ );
    } );

    test( "ldrOutputValues passes the RenderEffects settings even without an HDR pipeline", () => {
        const calls = {};
        const material = { sendUniforms: ( format, values ) => recordUniforms( calls, format, values ) };
        const viewer = {
            render_effects: { tonemap_mode: "exponential", apply_gamma: false, tonemap_exposure: 2.0 },
            // HDR → LDR へ切り替えた後のパイプラインは古い設定を持ったまま残る
            post_process_pipeline: { enabled: false, tonemap_mode: "aces", apply_gamma: true },
        };
        material.sendUniforms( AtmosphereUniforms.LDR_OUTPUT_BLOCK, AtmosphereLighting.ldrOutputValues( { viewer }, true ) );
        expect( calls["u_ldr_output"] ).toBe( true );
        expect( calls["u_tonemap_mode"] ).toBe( 0 );
        expect( calls["u_tonemap_gamma"] ).toBe( false );
        expect( calls["u_ldr_exposure"] ).toBeCloseTo( 2.0 * Atmosphere.SCENE_BASE_EXPOSURE, 6 );
        viewer.render_effects.tonemap_mode = "aces";
        material.sendUniforms( AtmosphereUniforms.LDR_OUTPUT_BLOCK, AtmosphereLighting.ldrOutputValues( { viewer }, true ) );
        expect( calls["u_tonemap_mode"] ).toBe( 1 );
    } );

    // --- PBR Neutral ---------------------------------------------------------
    // シェーダーの式を JS に写し、定数は ShaderConstants から読む。

    const PN_START = LC.PBR_NEUTRAL_START;
    const PN_DESAT = LC.PBR_NEUTRAL_DESAT;
    const PN_K     = LC.PBR_NEUTRAL_EXPOSURE_MATCH;
    const PN_TOE   = LC.PBR_NEUTRAL_TOE;
    const PN_CURVE = LC.PBR_NEUTRAL_TOE_CURVE;
    const PN_OFF   = LC.PBR_NEUTRAL_OFFSET;
    const clamp01 = v => Math.min( Math.max( v, 0 ), 1 );

    const neutralForward = x => {
        let c = x.map( v => v * PN_K );
        const m = Math.min( ...c );
        const offset = m < PN_TOE ? m - PN_CURVE * m * m : PN_OFF;
        c = c.map( v => v - offset );
        const peak = Math.max( ...c );
        if ( peak < PN_START ) return c.map( clamp01 );
        const d = 1 - PN_START;
        const np = 1 - d * d / ( peak + d - PN_START );
        const g = 1 - 1 / ( PN_DESAT * ( peak - np ) + 1 );
        return c.map( v => clamp01( v * np / peak * ( 1 - g ) + np * g ) );
    };
    const neutralInverse = l => {
        let c = l.slice();
        const np = Math.max( ...c );
        if ( np >= PN_START ) {
            const d = 1 - PN_START;
            const peak = PN_START - d + d * d / ( 1 - np );
            const g = 1 - 1 / ( PN_DESAT * ( peak - np ) + 1 );
            c = c.map( v => ( v - g * np ) / ( 1 - g ) * ( peak / np ) );
        }
        const y = Math.min( ...c );
        const offset = y < PN_OFF ? Math.sqrt( Math.max( y, 0 ) / PN_CURVE ) - y : PN_OFF;
        return c.map( v => ( v + offset ) / PN_K );
    };

    const bodyOf = ( src, signature ) => {
        const head = src.indexOf( signature );
        const open = src.indexOf( "{", head );
        let depth = 0, i = open;
        for ( ; i < src.length; ++i ) {
            if ( src[i] === "{" ) ++depth;
            else if ( src[i] === "}" && --depth === 0 ) break;
        }
        return src.slice( open + 1, i ).replace( /MAPRAY_/g, "" ).replace( /\s+/g, " " ).trim();
    };

    test( "PBR Neutral is defined once, in the shared curve, with the shared constants", () => {
        for ( const src of [ ldr, composite ] ) expect( src ).not.toMatch( /pbr_neutral\s*\(\s*vec3/ );
        const body = bodyOf( curve, "vec3 mapray_pbr_neutral( vec3 c )" );
        expect( body ).toContain( "float offset = x < PBR_NEUTRAL_TOE ? x - PBR_NEUTRAL_TOE_CURVE * x * x : PBR_NEUTRAL_OFFSET;" );
        expect( body ).not.toMatch( /\b0\.\d+/ );
    } );

    // 逆写像は JS に写して往復を見るので、シェーダー側が同じ式で書かれていることを別に見る。
    test( "the shader writes the PBR Neutral inverse with the same expression as the JS model", () => {
        const body = bodyOf( curve, "vec3 mapray_pbr_neutral_inverse( vec3 c )" );
        expect( body ).toContain( "float peak = PBR_NEUTRAL_START - d + d * d / ( 1.0 - new_peak );" );
        expect( body ).toContain( "float g = 1.0 - 1.0 / ( PBR_NEUTRAL_DESAT * ( peak - new_peak ) + 1.0 );" );
        expect( body ).toContain( "c = ( c - g * new_peak ) / ( 1.0 - g ) * ( peak / new_peak );" );
        expect( body ).toContain( "float offset = y < PBR_NEUTRAL_OFFSET ? sqrt( max( y, 0.0 ) / PBR_NEUTRAL_TOE_CURVE ) - y : PBR_NEUTRAL_OFFSET;" );
        expect( curve ).toMatch( /return mapray_pbr_neutral_inverse\( l \) \/ MAPRAY_PBR_NEUTRAL_EXPOSURE_MATCH;/ );
    } );

    test( "PBR Neutral satisfies forward(inverse(c)) = c over [0.02, 0.99]", () => {
        let worst = 0;
        for ( let i = 2; i <= 99; ++i ) {
            const g = i / 100;
            for ( const c of [ [ g, g, g ], [ g, g * 0.7, g * 0.5 ], [ g * 0.6, g, g * 0.8 ] ] ) {
                const back = neutralForward( neutralInverse( c ) );
                worst = Math.max( worst, ...back.map( ( v, k ) => Math.abs( v - c[k] ) ) );
            }
        }
        expect( worst ).toBeLessThan( 1e-4 );
    } );

    test( "PBR Neutral maps 0.18 gray to the same display luminance as ACES", () => {
        const lum = c => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
        const g = [ 0.18, 0.18, 0.18 ];
        expect( lum( neutralForward( g ) ) ).toBeCloseTo( lum( forward( g, true, false ) ), 3 );
    } );

} );


// --- 自動露出の測光 ----------------------------------------------------------

/**
 * パスの uniform ブロックへ最後に書いた値
 *
 * ポスト処理はエンコーダで描き、uniform はブロックへ書く。WebGL2 はそのブロックを `bindBufferRange` でバインドするので、
 * `gl.uniform*` には出ない。どちらのバックエンドも、ここで書いたバイト列から描く。
 */
function writtenBlockValue( spy, name )
{
    for ( let i = spy.mock.calls.length - 1; i >= 0; --i ) {
        const values = spy.mock.calls[i][2];
        if ( name in values ) return typeof values[name] === "number" ? values[name] : Array.from( values[name] );
    }
    return undefined;
}


describe( "auto exposure meters in exposed units", () => {

    afterEach( () => jest.restoreAllMocks() );

    // 定数 (LUM_THRESHOLD 0.005、key 0.5) は露出を掛けた後の値に対して決めてある。
    // HDR FBO の値は露出を掛ける前 (露出はトーンマップで掛ける) なので、測る側で掛けて揃える。
    test( "the first pass u_meter_scale is the scene exposure, without the user's tonemap exposure", () => {
        const stub = createGLStub( { resolve_uniforms: true } );
        const written = jest.spyOn( UniformBufferFormat.prototype, "writeValues" );
        const glenv = createGLEnvStub( stub );
        const pipeline = new PostProcessPipeline( glenv, 8, 4, { quality_preset: "low" } );
        pipeline.setAutoExposureEnabled( true );
        pipeline.setSceneExposure( 14.0 );
        pipeline.setTonemapExposure( 2.0 );

        pipeline.beginScene();
        pipeline.hdr_frame_buffer.bind();
        pipeline.endScene();

        expect( writtenBlockValue( written, "u_meter_scale" ) ).toBeCloseTo( 14.0, 6 );
        expect( writtenBlockValue( written, "u_exposure" ) ).toBeCloseTo( 28.0, 6 );
    } );

    test.each( [
        [ 0.0, "disabled", false ],
        [ 1.0, "enabled",  true  ],
    ] )( "the adapt pass receives u_highlight_protection %p when highlight protection is %s", ( expected, _label, enabled ) => {
        const stub = createGLStub( { resolve_uniforms: true } );
        const written = jest.spyOn( UniformBufferFormat.prototype, "writeValues" );
        const glenv = createGLEnvStub( stub );
        const pipeline = new PostProcessPipeline( glenv, 8, 4, { quality_preset: "low" } );
        pipeline.setAutoExposureEnabled( true );
        pipeline.setAutoExposureHighlightProtection( enabled );

        pipeline.beginScene();
        pipeline.hdr_frame_buffer.bind();
        pipeline.endScene();

        expect( writtenBlockValue( written, "u_highlight_protection" ) ).toBe( expected );
    } );

    test.each( [
        [ 1.0, "the default", undefined ],
        [ 0.25, "set to 0.25", 0.25 ],
    ] )( "the adapt pass receives u_dark_compensation %p when the ratio is %s", ( expected, _label, ratio ) => {
        const stub = createGLStub( { resolve_uniforms: true } );
        const written = jest.spyOn( UniformBufferFormat.prototype, "writeValues" );
        const glenv = createGLEnvStub( stub );
        const pipeline = new PostProcessPipeline( glenv, 8, 4, { quality_preset: "low" } );
        pipeline.setAutoExposureEnabled( true );
        if ( ratio !== undefined ) pipeline.setAutoExposureDarkCompensation( ratio );

        pipeline.beginScene();
        pipeline.hdr_frame_buffer.bind();
        pipeline.endScene();

        expect( writtenBlockValue( written, "u_dark_compensation" ) ).toBe( expected );
    } );

    test( "the tonemap pass receives the auto-exposure range as multipliers 2^min_ev and 2^max_ev", () => {
        const stub = createGLStub( { resolve_uniforms: true } );
        const written = jest.spyOn( UniformBufferFormat.prototype, "writeValues" );
        const glenv = createGLEnvStub( stub );
        const pipeline = new PostProcessPipeline( glenv, 8, 4, { quality_preset: "low" } );
        pipeline.setAutoExposureEnabled( true );
        pipeline.setAutoExposureRange( -3.0, 1.0 );

        pipeline.beginScene();
        pipeline.hdr_frame_buffer.bind();
        pipeline.endScene();

        const params = writtenBlockValue( written, "u_ae_params" );
        expect( params[1] ).toBeCloseTo( 0.125, 6 );
        expect( params[2] ).toBeCloseTo( 2.0, 6 );
    } );

    test( "metered values are scaled into the exposed units the constants assume", () => {
        const src = readShader( "ae_downsample.frag" );
        expect( src ).toMatch( /\* u_meter_scale;/ );
        expect( src ).toMatch( /MAPRAY_AE_LUM_THRESHOLD/ );
    } );

} );


// --- LDR 直描画の露出と太陽 --------------------------------------------------

describe( "display mapping and illuminance are read from their owners", () => {

    const viewerStub = extra => ( { post_process_pipeline: null, canvas_element: { width: 8, height: 4 }, ...extra } );

    test( "resolveLDRExposure reads the RenderEffects tonemap exposure (even with a disabled or stale pipeline)", () => {
        const atmosphere = new Atmosphere();
        const viewer = viewerStub( {
            atmosphere,
            render_effects: { tonemap_exposure: 3.0 },
            post_process_pipeline: { enabled: false, tonemap_exposure: 1.0 },
        } );
        expect( AtmosphereLighting.resolveLDRExposure( viewer ) ).toBeCloseTo( 3.0 * Atmosphere.SCENE_BASE_EXPOSURE * 1.4, 6 );
    } );

    test( "u_sun_illuminance follows Sun.illuminance without an atmosphere", () => {
        const calls = {};
        const material = {
            setBoolean: ( n, v ) => { calls[n] = v; }, setInteger: ( n, v ) => { calls[n] = v; },
            setFloat: ( n, v ) => { calls[n] = v; }, setVector2: ( n, v ) => { calls[n] = v; },
            setVector3: ( n, v ) => { calls[n] = v; }, setVector4: ( n, v ) => { calls[n] = v; },
            bindTexture2D: () => {},
            sendUniforms: ( format, values ) => recordUniforms( calls, format, values ),
        };
        const viewer = viewerStub( { sun: { illuminance: 2.5, sun_direction: [ 0, 0, 1 ] } } );
        material.sendUniforms( AtmosphereUniforms.ATMOSPHERE_BLOCK, AtmosphereLighting.atmosphereValues( { viewer, view_to_gocs: [ 1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1 ] } ) );
        expect( calls["u_sun_illuminance"] ).toBeCloseTo( 2.5, 9 );
    } );

} );
