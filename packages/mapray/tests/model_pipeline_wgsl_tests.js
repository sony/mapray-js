// ModelPipeline の WGSL が、同じバリアントの GLSL (model.vert / model.frag) と同じ属性・テクスチャ・uniform を読むことのテスト
import { RenderPass, RenderState, TextureFormat } from "../dist/es/gpu/index";
import BindGroupLayout from "../dist/es/gpu/BindGroupLayout";
import ShaderPreprocessor from "../dist/es/gpu/ShaderPreprocessor";
import ModelPipeline from "../dist/es/ModelPipeline";
import LightShadow from "../dist/es/LightShadow";
import { ATMOSPHERE_BLOCK, PUNCTUAL_BLOCK, SHADOW_BLOCK, SKY_VIEW_BLOCK, VIEW_BLOCK } from "../dist/es/AtmosphereUniforms";
import model_vs_code from "../dist/es/shader/model.vert";
import model_fs_code from "../dist/es/shader/model.frag";
import model_vs_wgsl from "../dist/es/shader/wgsl/model.vert.wgsl";
import model_fs_wgsl from "../dist/es/shader/wgsl/model.frag.wgsl";
import rid_fs_wgsl from "../dist/es/shader/wgsl/rid.frag.wgsl";
import depth_only_fs_wgsl from "../dist/es/shader/wgsl/common/depth_only.frag.wgsl";
import model_depth_cutout_fs_wgsl from "../dist/es/shader/wgsl/model_depth_cutout.frag.wgsl";
import model_vertex_wgsl from "../dist/es/shader/wgsl/model_vertex.wgsl";
import model_depth_vertex_wgsl from "../dist/es/shader/wgsl/model_depth_vertex.wgsl";
import { MODEL_VARIANTS, MODEL_WGSL_VARIANTS } from "./helpers/model_material_variants";


const PASS  = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA16F } ] } );
const STATE = new RenderState( {} );

const VARIANT_NAMES = Object.keys( MODEL_WGSL_VARIANTS );

const SAMPLER_TYPES = new Set( [ "sampler2D", "sampler3D", "sampler2DArray", "sampler2DArrayShadow", "usampler2D", "usampler3D" ] );


function optionOf( name )
{
    return ModelPipeline.option( PASS, STATE, MODEL_WGSL_VARIANTS[name] );
}


function stripComments( source )
{
    return source.replace( /\/\*[\s\S]*?\*\//g, "" ).replace( /\/\/[^\n]*/g, "" );
}


/** GLSL の前処理 (ShaderPreprocessor は `#error` を知らないので、その行だけ空にする) */
function preprocess( source, defines = {} )
{
    return new ShaderPreprocessor( { defines } ).process( source.replace( /^[ \t]*#[ \t]*error\b.*$/gm, "" ), "model" );
}


/** バリアントの GLSL のプリアンブルの `#define` */
function glslDefines( source )
{
    const defines = {};
    for ( const m of source.matchAll( /^#define\s+(\w+)(?:[ \t]+(.*))?$/gm ) ) defines[m[1]] = ( m[2] ?? "" ).trim();
    return defines;
}


/** `#ifdef` で外れた宣言を除いた、有効な uniform の宣言 ([型, 名前]) */
function activeUniforms( source )
{
    return [ ...preprocess( source ).matchAll( /^\s*uniform\s+(?:highp\s+|mediump\s+|lowp\s+)?(\w+)\s+(\w+)\s*(?:\[[^\]]*\])?\s*;/gm ) ]
        .map( m => [ m[1], m[2] ] );
}


/** GLSL の本体 (uniform の宣言の行を除く) が読む `u_` の名前 */
function glslReads( source, defines )
{
    const body = stripComments( preprocess( source, defines ) ).replace( /^\s*uniform\s+[^;]*;/gm, "" );
    return new Set( [ ...body.matchAll( /\bu_\w+/g ) ].map( m => m[0] ) );
}


/** WGSL が uniform 構造体から読むメンバの名前 */
function wgslMemberReads( source )
{
    return new Set( [ ...stripComments( source ).matchAll( /\bu_(?:draw|atmosphere|view|ldr|shadow|punctual|sky_view)\.(u_\w+)/g ) ].map( m => m[1] ) );
}


/** WGSL がテクスチャ関数に渡すテクスチャの名前 */
function wgslTextureReads( source )
{
    return new Set( [ ...stripComments( source ).matchAll( /\btexture(?:Sample\w*|Load|Dimensions)\(\s*(\w+)/g ) ].map( m => m[1] ) );
}


test.each( VARIANT_NAMES )( "the %s variant has WGSL for both stages with every directive and macro resolved", name => {
    const { vertex_wgsl, fragment_wgsl } = optionOf( name ).shader;
    for ( const source of [ vertex_wgsl, fragment_wgsl ] ) {
        expect( typeof source ).toBe( "string" );
        expect( source ).not.toMatch( /^\s*#\s*(include|define|ifdef|ifndef|if|else|elif|endif)\b/m );
        // ShaderPreprocessor は関数形式のマクロを引数が 1 行に収まるときだけ展開する
        expect( stripComments( source ) ).not.toMatch( /\b(PBR_UV|MAPRAY_FINAL_COLOR|MAPRAY_BASE_NORMAL|MAPRAY_BASE_TANGENT|cubeUV_\w+)\b/ );
    }
} );


/** ModelPipeline がフックのブロックの前に置く、フックの入力の値の式の #define を除いたソース */
function withoutHookValues( source )
{
    return source.replace( /^(#define MAPRAY_(HOOK_LOD|INSTANCE_ATTR)_\w+ .*\n)+/, "" );
}


test( "the hook variant puts the hook blocks before the model WGSL, as the GLSL does", () => {
    const variant = MODEL_VARIANTS.hook;
    const { vertex, fragment } = ModelPipeline.wgsl( variant );
    expect( withoutHookValues( vertex ) ).toBe( variant.hook.vertexShaderBlock( "wgsl" ) + model_vs_wgsl );
    expect( fragment ).toBe( model_fs_wgsl );
} );


test.each( [
    [ "rid_hook",   MODEL_VARIANTS.rid_hook,   rid_fs_wgsl ],
    [ "depth_hook", MODEL_VARIANTS.depth_hook, depth_only_fs_wgsl ],
    [ "depth_hook cutout instancing", { ...MODEL_VARIANTS.depth_hook, alpha_mode: "MASK", has_texture: true, has_instancing: true }, model_depth_cutout_fs_wgsl ],
] )( "the %s variant runs the vertex hook in model.vert.wgsl and keeps its own fragment shader", ( _, variant, fragment ) => {
    const wgsl = ModelPipeline.wgsl( variant );
    expect( withoutHookValues( wgsl.vertex ) ).toBe( variant.hook.vertexShaderBlock( "wgsl" ) + model_vs_wgsl );
    expect( wgsl.fragment ).toBe( fragment );
    const { vertex_wgsl, fragment_wgsl } = ModelPipeline.option( PASS, STATE, variant ).shader;
    expect( [ typeof vertex_wgsl, typeof fragment_wgsl ] ).toEqual( [ "string", "string" ] );
} );


test( "the cutout depth fragment reads its inputs at the locations model.vert.wgsl writes them", () => {
    const locations = source => Object.fromEntries( [ ...stripComments( source ).matchAll( /@location\((\d+)\)\s*(v_\w+)\s*:/g ) ].map( m => [ m[2], m[1] ] ) );
    const written = locations( model_vertex_wgsl );
    const read = locations( model_depth_vertex_wgsl );
    expect( Object.keys( read ).length ).toBeGreaterThan( 0 );
    expect( Object.fromEntries( Object.keys( read ).map( name => [ name, written[name] ] ) ) ).toEqual( read );
} );


test( "the glTF shadow caster descriptions have no color target, read their own vertex attributes, keep the caster state and clamp through mapray_shadow_caster_clip", () => {
    const cases = [
        [ { depth_only: true }, [ "a_position" ], false ],
        [ { depth_only: true, has_skin: true }, [ "a_position", "a_joint", "a_weight" ], false ],
        [ { depth_only: true, has_instancing: true }, [ "a_position", "a_instance_row0", "a_instance_row1", "a_instance_row2" ], false ],
        [ { depth_only: true, alpha_mode: "MASK", has_texture: true, has_texcoord_1: true }, [ "a_position", "a_texcoord", "a_texcoord1" ], true ],
    ];
    for ( const [ variant, attributes, cutout ] of cases ) {
        const option = ModelPipeline.option( LightShadow.CASTER_PASS, LightShadow.CASTER_STATE, variant );
        const names = option.vertex_buffers.flatMap( buffer => buffer.attributes.map( a => a.name ) );
        const label = JSON.stringify( variant );
        expect( { label, color: option.pass.color.length } ).toEqual( { label, color: 0 } );
        expect( { label, state: option.render_state === LightShadow.CASTER_STATE } ).toEqual( { label, state: true } );
        expect( { label, attributes: attributes.every( a => names.includes( a ) ) } ).toEqual( { label, attributes: true } );
        expect( { label, normal: names.includes( "a_normal" ) } ).toEqual( { label, normal: false } );
        expect( option.shader.vertex_wgsl ).toMatch( /mapray_shadow_caster_clip\( u_draw\.u_obj_to_clip \* obj_pos \)/ );
        expect( option.shader.fragment_wgsl ).not.toMatch( /@location\(\d+\)\s*vec4/ );
        expect( { label, discard: /discard/.test( option.shader.fragment_wgsl ) } ).toEqual( { label, discard: cutout } );
    }
    // スキンとインスタンスの位置の計算は主描画と同じ関数を使う。
    const skin = ModelPipeline.option( LightShadow.CASTER_PASS, LightShadow.CASTER_STATE, { depth_only: true, has_skin: true } );
    expect( skin.shader.vertex_wgsl ).toMatch( /mapray_skin_matrix\(/ );
    expect( optionOf( VARIANT_NAMES.find( name => MODEL_WGSL_VARIANTS[name].has_skin ) ).shader.vertex_wgsl ).toMatch( /mapray_skin_matrix\(/ );
} );


test.each( VARIANT_NAMES )( "the WGSL vertex inputs of the %s variant are the mesh attributes at their pipeline locations", name => {
    const variant = MODEL_WGSL_VARIANTS[name];
    const inputs = [ ...optionOf( name ).shader.vertex_wgsl.matchAll( /@location\((\d+)\)\s+(a_\w+)\s*:/g ) ]
        .map( m => [ m[2], Number( m[1] ) ] );

    const mesh = inputs.filter( ( [ a ] ) => !a.startsWith( "a_instance_" ) ).map( ( [ a ] ) => a );
    expect( [ ...mesh ].sort() ).toEqual( [ ...ModelPipeline.meshAttributesOf( variant ) ].sort() );

    const instance = inputs.filter( ( [ a ] ) => a.startsWith( "a_instance_" ) ).map( ( [ a ] ) => a );
    expect( instance ).toEqual( variant.has_instancing ? [ "a_instance_row0", "a_instance_row1", "a_instance_row2", "a_instance_color" ] : [] );

    for ( const [ attribute, location ] of inputs ) {
        expect( [ attribute, location ] ).toEqual( [ attribute, ModelPipeline.ATTRIBUTE_LOCATIONS[attribute] ] );
    }
} );


test.each( VARIANT_NAMES )( "the WGSL of the %s variant reads the textures the GLSL reads", name => {
    const option = optionOf( name );
    // 大気ライティングの無いバリアントは拡張のマップを宣言しても読まない
    const reads = source => activeUniforms( source )
        .filter( ( [ type, uniform ] ) => SAMPLER_TYPES.has( type ) && glslReads( source ).has( uniform ) )
        .map( ( [ , uniform ] ) => uniform );
    const glsl = [ ...reads( option.shader.vertex_glsl ), ...reads( option.shader.fragment_glsl ) ];
    const wgsl = [ ...wgslTextureReads( option.shader.vertex_wgsl ), ...wgslTextureReads( option.shader.fragment_wgsl ) ];

    expect( [ ...new Set( wgsl ) ].sort() ).toEqual( [ ...new Set( glsl ) ].sort() );
} );


test.each( VARIANT_NAMES )( "the WGSL of the %s variant reads the uniforms model.vert and model.frag read, from the block that holds them", name => {
    const variant = MODEL_WGSL_VARIANTS[name];
    const option = optionOf( name );
    const glsl = ModelPipeline.glsl( variant );
    const reads = ( code, source ) => [ ...glslReads( code, glslDefines( source ) ) ]
        .filter( uniform => !option.bind_group_layouts.some( l => l.get( uniform )?.kind === BindGroupLayout.Kind.TEXTURE ) );

    const vertex   = wgslMemberReads( option.shader.vertex_wgsl );
    const fragment = wgslMemberReads( option.shader.fragment_wgsl );
    expect( reads( model_vs_code, glsl.vertex ).filter( u => !vertex.has( u ) ) ).toEqual( [] );
    if ( !variant.rid_material ) {
        expect( reads( model_fs_code, glsl.fragment ).filter( u => !fragment.has( u ) ) ).toEqual( [] );
    }

    // WGSL は GLSL のバリアントが読まない uniform を読まない。共有の部品 (大気・LDR 出力) を含めた GLSL 全体と比べる
    const all = new Set( [ ...glslReads( glsl.vertex ), ...glslReads( glsl.fragment ) ] );
    expect( [ ...vertex, ...fragment ].filter( u => !all.has( u ) ) ).toEqual( [] );

    // 読むメンバはその名前を持つブロックの変数から読む
    const blocks = { u_draw: ModelPipeline.DRAW_UNIFORMS, u_atmosphere: ATMOSPHERE_BLOCK, u_shadow: SHADOW_BLOCK,
                     u_punctual: PUNCTUAL_BLOCK, u_sky_view: SKY_VIEW_BLOCK, u_view: VIEW_BLOCK };
    const wrong = [];
    for ( const source of [ option.shader.vertex_wgsl, option.shader.fragment_wgsl ] ) {
        for ( const m of stripComments( source ).matchAll( /\b(u_draw|u_atmosphere|u_shadow|u_punctual|u_sky_view|u_view)\.(u_\w+)/g ) ) {
            if ( blocks[m[1]].get( m[2] ) === undefined ) wrong.push( `${m[1]}.${m[2]}` );
        }
    }
    expect( [ ...new Set( wrong ) ] ).toEqual( [] );
} );


test.each( VARIANT_NAMES )( "every texture and sampler the WGSL of the %s variant reads is a binding of its layouts", name => {
    const option = optionOf( name );
    const bound = new Set( option.bind_group_layouts.flatMap( layout => layout.entries.map( e => e.name ) ) );
    const missing = [];
    for ( const source of [ option.shader.vertex_wgsl, option.shader.fragment_wgsl ] ) {
        const declared = new Set( [ ...source.matchAll( /@group\((\d+)\)\s*@binding\(\d+\)\s*var(?:<[^>]*>)?\s+(\w+)\s*:/g ) ].map( m => m[2] ) );
        for ( const m of stripComments( source ).matchAll( /\btexture(Sample\w*|Load|Dimensions)\(\s*(\w+)\s*,\s*(\w+)?/g ) ) {
            const names = m[1].startsWith( "Sample" ) ? [ m[2], m[3] ] : [ m[2] ];
            for ( const n of names ) if ( !declared.has( n ) || !bound.has( n ) ) missing.push( n );
        }
    }
    expect( [ ...new Set( missing ) ] ).toEqual( [] );
} );


test( "the WGSL takes the values of the GLSL preamble's defines", () => {
    const morph = optionOf( "morph8/physical" ).shader;
    expect( morph.vertex_wgsl ).toMatch( /for \( var t = 0; t < 8; t\+\+ \)/ );

    const fragment_glsl = optionOf( "base/physical" ).shader.fragment_glsl;
    const width = fragment_glsl.match( /^#define CUBEUV_TEXEL_WIDTH (\S+)$/m )[1];
    expect( optionOf( "base/physical" ).shader.fragment_wgsl ).toContain( `px * vec2<f32>( ${width},` );
} );


test( "the RID variants draw u_rid and declare only the per-draw block", () => {
    for ( const name of [ "rid", "rid_normal", "rid_skin_instancing" ] ) {
        const { vertex_wgsl, fragment_wgsl } = optionOf( name ).shader;
        expect( fragment_wgsl ).toMatch( /return u_draw\.u_rid;/ );
        for ( const source of [ vertex_wgsl, fragment_wgsl ] ) {
            expect( [ ...source.matchAll( /var<uniform>\s+(\w+)/g ) ].map( m => m[1] ) ).toEqual( [ "u_draw" ] );
        }
    }
} );


test( "the WGSL declares the uniform blocks from the pipeline's formats", () => {
    const { vertex_wgsl, fragment_wgsl } = optionOf( "base/physical" ).shader;
    for ( const [ format, struct_name, binding, var_name ] of [
        [ ModelPipeline.DRAW_UNIFORMS, "Draw", 0, "u_draw" ],
        [ VIEW_BLOCK, "View", 1, "u_view" ],
        [ ATMOSPHERE_BLOCK, "Atmosphere", 2, "u_atmosphere" ],
        [ SHADOW_BLOCK, "Shadow", 4, "u_shadow" ],
        [ PUNCTUAL_BLOCK, "Punctual", 5, "u_punctual" ],
        [ SKY_VIEW_BLOCK, "Sky_view", 6, "u_sky_view" ],
    ] ) {
        const struct = format.toWgslStruct( { struct_name, group: 0, binding, var_name } );
        expect( vertex_wgsl ).toContain( struct );
        expect( fragment_wgsl ).toContain( struct );
    }
} );


test.each( VARIANT_NAMES )( "the WGSL of the %s variant takes every y derivative with the GL sign", name => {
    // dpdy は下向きのフレームバッファ座標で微分する。GL の dFdy (上向き) と同じ値は -dpdy で、外すと平らな法線と接線の向きが反転する
    const option = ModelPipeline.option( PASS, STATE, MODEL_WGSL_VARIANTS[name] );
    const source = option.shader.fragment_wgsl;
    const uses = source.match( /.?\s*dpdy\s*\(/g ) ?? [];
    for ( const use of uses ) expect( use ).toMatch( /^-\s*dpdy/ );
} );


test( "the flat normal variant takes y derivatives at all, so the sign check above is not vacuous", () => {
    const source = ModelPipeline.option( PASS, STATE, MODEL_WGSL_VARIANTS["flat/off"] ).shader.fragment_wgsl;
    expect( ( source.match( /-\s*dpdy\s*\(/g ) ?? [] ).length ).toBeGreaterThan( 0 );
} );


const HOOK_DEFINES = Object.fromEntries( [
    "HAS_NORMAL", "HAS_INSTANCING", "HAS_INSTANCE_SLOT0", "HAS_INSTANCE_SLOT1", "MAPRAY_HOOK_READS_LOD", "MAPRAY_HOOK_CUSTOM0", "MAPRAY_HOOK_CUSTOM1",
    "HAS_MATERIAL_HOOK", "HAS_MATERIAL_HOOK_VERTEX", "HAS_MATERIAL_HOOK_VERTEX_MESH", "HAS_MATERIAL_HOOK_VERTEX_NODE", "HAS_MATERIAL_HOOK_VERTEX_WORLD",
    "HAS_MATERIAL_HOOK_MATERIAL", "HAS_MATERIAL_HOOK_FINAL",
].map( name => [ name, "" ] ) );

const HOOK_CALL = /(?<!\b(?:fn|void|vec4)\s+)\b(materialVertexMesh|materialVertex|materialVertexWorld|material|materialFinal|MAPRAY_HOOK_FILL_\w+_INPUTS|MAPRAY_FINAL_COLOR)\s*\(/g;


/** フックの #define を立てて前処理した source の、差し込み点の呼び出しの並び (MAPRAY_FINAL_COLOR は展開しない) */
function hookCalls( source, defines )
{
    const text = source.replace( /^[ \t]*#[ \t]*(include|define[ \t]+MAPRAY_FINAL_COLOR)\b.*$/gm, "" );
    return [ ...stripComments( preprocess( text, defines ) ).matchAll( HOOK_CALL ) ].map( m => m[1] );
}


// model.vert・model.frag の HAS_MATERIAL_HOOK* のブロックから数えた並び
const VERTEX_HOOK_CALLS = [ "MAPRAY_HOOK_FILL_VERTEX_INPUTS", "materialVertexMesh", "materialVertex", "materialVertexWorld" ];
const FRAGMENT_HOOK_CALLS = [ "MAPRAY_HOOK_FILL_FINAL_INPUTS", "materialFinal", "MAPRAY_HOOK_FILL_MATERIAL_INPUTS", "material",
                              "MAPRAY_FINAL_COLOR", "MAPRAY_FINAL_COLOR" ];
const UNLIT_FRAGMENT_HOOK_CALLS = [ "MAPRAY_HOOK_FILL_FINAL_INPUTS", "materialFinal", "MAPRAY_FINAL_COLOR" ];


test.each( [
    [ "vertex", model_vs_code, model_vs_wgsl, HOOK_DEFINES, VERTEX_HOOK_CALLS ],
    [ "fragment", model_fs_code, model_fs_wgsl, HOOK_DEFINES, FRAGMENT_HOOK_CALLS ],
    [ "unlit fragment", model_fs_code, model_fs_wgsl, { ...HOOK_DEFINES, UNLIT: "" }, UNLIT_FRAGMENT_HOOK_CALLS ],
] )( "the %s WGSL calls the hook insertion points in the same number and order as the GLSL", ( _, glsl_source, wgsl_source, defines, expected ) => {
    expect( hookCalls( glsl_source, defines ) ).toEqual( expected );
    expect( hookCalls( wgsl_source, defines ) ).toEqual( expected );
} );


