/**
 * ラスタマップのタイルの描画パイプラインのディスクリプタ
 *
 * シェーダは表示モード・アニメーション・下地の有無で内容が変わるので `RastermapTilesPolygonMaterial` が
 * フックから組み、{@link option} は組み上がったソースを受け取る。
 * WGSL はフックの `*_wgsl` を {@link wgsl} が同じ順に積んで組む。
 *
 * @internal
 */

import { SHARED_BLOCK_ENTRIES } from "./StageBlocks";
import { insertShaderConstantsPreamble } from "./ShaderConstants";
import Material from "./Material";
import ReceiverLighting from "./ReceiverLighting";
import BindGroupLayout from "./gpu/BindGroupLayout";
import Device from "./gpu/Device";
import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import EntityPipeline from "./EntityPipeline";
import RenderState from "./gpu/RenderState";
import UniformBufferFormat, { UniformFormat } from "./gpu/UniformBufferFormat";


namespace RastermapTilesPolygonPipeline {


const FLOAT = UniformBufferFormat.UniformType.FLOAT;
const VEC2  = UniformBufferFormat.UniformType.VEC2;
const VEC3  = UniformBufferFormat.UniformType.VEC3;
const VEC4  = UniformBufferFormat.UniformType.VEC4;
const MAT4  = UniformBufferFormat.UniformType.MAT4;
const BOOL  = UniformBufferFormat.UniformType.BOOL;


/** 描画ごとの uniform。`*_texcoord_rect_hi` はタイルの画像の切り出し矩形 */
export const DRAW_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "u_obj_to_clip",   MAT4 ),
    new UniformFormat( "u_obj_to_gocs",   MAT4 ),
    new UniformFormat( "u_invalid_color", VEC4 ),
    new UniformFormat( "u_rid",           VEC4 ),
    new UniformFormat( "u_colormap0_texcoord_rect_hi",  VEC4 ),
    new UniformFormat( "u_colormap1_texcoord_rect_hi",  VEC4 ),
    new UniformFormat( "u_colormap2_texcoord_rect_hi",  VEC4 ),
    new UniformFormat( "u_heightmap1_texcoord_rect_hi", VEC4 ),
    new UniformFormat( "u_heightmap2_texcoord_rect_hi", VEC4 ),
    new UniformFormat( "u_heightmap3_texcoord_rect_hi", VEC4 ),
    new UniformFormat( "u_heightmap1_resolution", FLOAT ),
    new UniformFormat( "u_heightmap1_offset",     FLOAT ),
    new UniformFormat( "u_heightmap1_no_data",    FLOAT ),
    new UniformFormat( "u_heightmap2_resolution", FLOAT ),
    new UniformFormat( "u_heightmap2_offset",     FLOAT ),
    new UniformFormat( "u_heightmap2_no_data",    FLOAT ),
    new UniformFormat( "u_heightmap3_resolution", FLOAT ),
    new UniformFormat( "u_heightmap3_offset",     FLOAT ),
    new UniformFormat( "u_heightmap3_no_data",    FLOAT ),
    new UniformFormat( "u_color_table_min",       FLOAT ),
    new UniformFormat( "u_color_table_max",       FLOAT ),
    new UniformFormat( "u_interpolation_alpha",   FLOAT ),
    // グリッドのフックが宣言するが、マテリアルは送らない (0 のまま)
    new UniformFormat( "u_unit_size",             VEC2 ),
    // vec3 の直後の 4 バイトに scalar を詰めると std140 と Metal の並びが食い違い、ANGLE が描画ごとにブロックをリパックする
    new UniformFormat( "u_up",                    VEC3 ),
] );


/** SCENE のバリアントの uniform のバインディング。描画ごとの `u_draw` だけが動的オフセットで、他はパスに 1 つ */
export const SCENE_DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
    SHARED_BLOCK_ENTRIES.view,
    SHARED_BLOCK_ENTRIES.atmosphere,
    SHARED_BLOCK_ENTRIES.ldr_output,
] );


/** RID のバリアントの uniform のバインディング */
export const RID_DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
] );


/**
 * タイルの画像のバインディング
 *
 * バリアントが読まない画像と、タイルがまだ無い画像はマテリアルがバインドしないので、すべてに既定 (白) を持たせる。
 * 標高と領域の画像は頂点ステージでサンプリングするので `BOTH`。
 */
export const IMAGE_BINDINGS = new BindGroupLayout( 1, [
    ...BindGroupLayout.texturePair( "u_colormap0_image_hi", 0,
        { visibility: BindGroupLayout.Visibility.FRAGMENT, fallback: BindGroupLayout.Fallback.WHITE } ),
    ...BindGroupLayout.texturePair( "u_colormap1_image_hi", 2,
        { visibility: BindGroupLayout.Visibility.FRAGMENT, fallback: BindGroupLayout.Fallback.WHITE } ),
    ...BindGroupLayout.texturePair( "u_colormap2_image_hi", 4,
        { visibility: BindGroupLayout.Visibility.FRAGMENT, fallback: BindGroupLayout.Fallback.WHITE } ),
    ...BindGroupLayout.texturePair( "u_heightmap1_image_hi", 6,
        { visibility: BindGroupLayout.Visibility.BOTH, fallback: BindGroupLayout.Fallback.WHITE } ),
    ...BindGroupLayout.texturePair( "u_heightmap2_image_hi", 8,
        { visibility: BindGroupLayout.Visibility.BOTH, fallback: BindGroupLayout.Fallback.WHITE } ),
    ...BindGroupLayout.texturePair( "u_heightmap3_image_hi", 10,
        { visibility: BindGroupLayout.Visibility.BOTH, fallback: BindGroupLayout.Fallback.WHITE } ),
    ...BindGroupLayout.texturePair( "u_color_table_image", 12,
        { visibility: BindGroupLayout.Visibility.FRAGMENT, fallback: BindGroupLayout.Fallback.WHITE } ),
    ...BindGroupLayout.texturePair( "u_region_image", 14,
        { visibility: BindGroupLayout.Visibility.BOTH, fallback: BindGroupLayout.Fallback.WHITE } ),
] );


/** 大気の LUT。フレームに 1 回しか変わらないので、タイルごとに変わる {@link IMAGE_BINDINGS} とは別のグループにする */
export const LUT_BINDINGS = new BindGroupLayout( 2, ReceiverLighting.frameEntries( { shadow: false, punctual: false, sky_view: false }, 0 ) );


/** SCENE のバリアントのバインドグループレイアウトの並び */
export const SCENE_LAYOUTS: readonly BindGroupLayout[] = Object.freeze( [ SCENE_DRAW_BINDINGS, IMAGE_BINDINGS, LUT_BINDINGS ] );


/** RID のバリアントのバインドグループレイアウトの並び */
export const RID_LAYOUTS: readonly BindGroupLayout[] = Object.freeze( [ RID_DRAW_BINDINGS, IMAGE_BINDINGS ] );


/**
 * テクスチャの名前からユニット番号
 *
 * グループ 0 はテクスチャを持たないので、画像の番号は RID のバリアント ({@link RID_LAYOUTS}) でも同じ。
 */
export const TEXTURE_UNITS = RenderPipeline.textureUnits( SCENE_LAYOUTS );


/**
 * 頂点属性
 *
 * 並びはメッシュの性質なので、ストライドとオフセットは `Mesh.resolveOption` が埋める。
 * RID のバリアントは `a_normal` を読まない。
 */
export const VERTEX_BUFFERS: RenderPipeline.VertexBuffer[] = [ {
    attributes: [
        { name: "a_position", location: 0, format: "float32x3" },
        { name: "a_uv",       location: 1, format: "float32x2" },
        { name: "a_height",   location: 2, format: "float32" },
        { name: "a_normal",   location: 3, format: "float32x3" },
    ],
} ];


/**
 * フック。WGSL の断片は {@link Material.ShaderHookOption} の `*_wgsl` に書く
 *
 * GLSL の関数名と WGSL の関数名は 1 対 1 で、WGSL は `mapray_rm_` を付けた snake_case。
 * 頂点ステージの `main` とフラグメントステージの `main` は WGSL でも同じ名前で差し込める (中身は {@link wgsl} が囲む)。
 */
export type Hook = Material.ShaderHookOption;


/** バリアントごとにマテリアルが組んだソース */
export interface Sources {

    /** RID のバリアントか */
    rid: boolean;

    /** 頂点ステージ。GLSL は共通定数のプリアンブルを入れる前のもの */
    vertex: { glsl: string, wgsl: string };

    /** フラグメントステージ。GLSL は共通定数のプリアンブルを入れる前のもの */
    fragment: { glsl: string, wgsl: string };

}


/**
 * パイプラインの生成オプションを作る
 *
 * @param pass         - 描画先
 * @param render_state - レンダーステート
 * @param sources      - マテリアルが組んだソース
 */
export function option( pass:         RenderPass,
                        render_state: RenderState,
                        sources:      Sources ): RenderPipeline.Option
{
    const option = EntityPipeline.describe( {
        label: "rastermap_tiles",
        // GLSL は下で、マテリアルが組んだプリアンブル付きのものに差し替える
        glsl: { vertex: "", fragment: "" },
        wgsl: {
            vertex:          sources.vertex.wgsl,
            fragment:        sources.fragment.wgsl,
            vertex_origin:   "RastermapTilesPolygonMaterial (vertex)",
            fragment_origin: "RastermapTilesPolygonMaterial (fragment)",
        },
        vertex_buffers:     VERTEX_BUFFERS,
        bind_group_layouts: sources.rid ? RID_LAYOUTS : SCENE_LAYOUTS,
        render_state,
        pass,
    } );
    return {
        ...option,
        shader: {
            ...option.shader,
            vertex_glsl:   insertShaderConstantsPreamble( sources.vertex.glsl ),
            fragment_glsl: insertShaderConstantsPreamble( sources.fragment.glsl ),
        },
    };
}


/**
 * フックの `*_wgsl` から WGSL を組む
 *
 * 頂点と断片の入出力は {@link VERTEX_IO} が固定で持つ。GLSL の属性・varying はフックの宣言にあるが、
 * WGSL では構造体のフィールドなので、フックは関数と文だけを足す。`main` の後始末 (戻り値) は差し込みの外に置く。
 *
 * @param shader_type - ステージ
 * @param hooks       - フック
 * @param scene       - SCENE のバリアントか (フラグメントステージに大気を取り込む)
 */
export function wgsl( shader_type: "vertex_shader" | "fragment_shader",
                      hooks:       readonly Hook[],
                      scene:       boolean ): string
{
    const vertex = shader_type === "vertex_shader";
    const builder = new WgslBuilder();

    if ( vertex ) {
        builder.addMain( "@vertex\nfn main( @location(0) a_position : vec4<f32>,\n" +
                         "         @location(1) a_uv       : vec2<f32>,\n" +
                         "         @location(2) a_height   : f32,\n" +
                         "         @location(3) a_normal   : vec3<f32> ) -> RastermapVertex",
                         "var vout : RastermapVertex;", "return vout;" );
    }
    else {
        builder.addMain( "@fragment\nfn main( in : RastermapVertex ) -> @location(0) vec4<f32>", "", "return o_color;" );
    }

    for ( const hook of hooks ) {
        const funcs   = vertex ? hook.vs_funcs_wgsl   : hook.fs_funcs_wgsl;
        const injects = vertex ? hook.vs_injects_wgsl : hook.fs_injects_wgsl;
        for ( const func of funcs ?? [] ) {
            builder.addFunc( typeof func === "string" ? func : Material.Func.fromOption( func, Device.ShaderLanguage.WGSL ).getOuterCode() );
        }
        for ( const name of Object.keys( injects ?? {} ) ) builder.inject( name, injects![name] );
    }

    const head = vertex ? '#include "common/clip_space.wgsl"\n\n' + VERTEX_IO
                        : ( scene ? SCENE_FRAGMENT_HEAD : "" ) + VERTEX_IO + FRAGMENT_IO;
    return head + "\n" + builder.source();
}


/** 頂点ステージとフラグメントステージが受け渡すフィールド。バリアントによらず全部を宣言し、使わないフィールドは 0 のまま */
const VERTEX_IO = `struct RastermapVertex {
    @builtin(position) position : vec4<f32>,
    @location(0) uv                    : vec2<f32>,
    @location(1) no_data               : f32,
    @location(2) region_type           : f32,
    @location(3) color_table_value     : f32,
    @location(4) colormap0_texcoord_hi : vec2<f32>,
    @location(5) colormap1_texcoord_hi : vec2<f32>,
    @location(6) colormap2_texcoord_hi : vec2<f32>,
    @location(7) gocs_position         : vec3<f32>,
    @location(8) gocs_normal           : vec3<f32>,
};
`;


/** フラグメントステージの GLSL の `out vec4 o_color` と `DISCARD_LIMIT` に当たるもの */
const FRAGMENT_IO = `
var<private> o_color : vec4<f32>;

const DISCARD_LIMIT : f32 = 0.000001;
`;


/** SCENE のフラグメントステージの大気。GLSL の basic-logic フックの `applyAtmosphereToColor` と同じ式 */
const SCENE_FRAGMENT_HEAD = `#include "common/frag_coord.wgsl"
#include "common/ldr_output.wgsl"
#include "common/atmosphere_ground.wgsl"

fn mapray_rm_apply_atmosphere( in : RastermapVertex, color : vec4<f32> ) -> vec4<f32>
{
    if ( u_ldr.u_ldr_output != 0u ) { return color; }

    var normal_gocs = normalize( in.gocs_normal );
    if ( dot( normal_gocs, in.gocs_position ) < 0.0 ) {
        normal_gocs = -normal_gocs;
    }

    var color_linear = pow( max( color.rgb, vec3<f32>( 0.0 ) ), vec3<f32>( 2.2 ) );
    if ( u_view.u_physical_lighting_enabled != 0u ) {
        color_linear = mapray_atmosphere_physical_light( color_linear, normal_gocs, in.gocs_position );
    }
    else {
        // 生の表示輝度なのでシーン単位へ変換する (surface.frag と同じ)
        color_linear = mapray_display_to_scene( max( color.rgb, vec3<f32>( 0.0 ) ), color_linear, u_view.u_display_to_scene );
    }
    let fc = mapray_gl_frag_coord( in.position, u_atmosphere.u_screen_size.y );
    return vec4<f32>( mapray_atmosphere_compose_AP_linear( fc, color_linear, in.gocs_position ), color.a );
}

`;


/**
 * WGSL の関数を名前で積み、差し込みを受ける
 *
 * 差し込みの意味は `Material.ShaderSourceBuilder.injectFunc` と同じ (override は中身を置き換え、preamble と postamble は前後に足す)。
 * WGSL のモジュール直下の宣言は順序によらないので、前方宣言は作らない。
 */
class WgslBuilder {

    private readonly _funcs = new Map<string, { head: string, prologue: string, inner: string, epilogue: string }>();


    /** 差し込みの外に前後の文を持つ `main` */
    addMain( head: string, prologue: string, epilogue: string ): void
    {
        this._funcs.set( "main", { head, prologue: dedent( prologue ), inner: "", epilogue: dedent( epilogue ) } );
    }


    addFunc( text: string ): void
    {
        const m = text.match( /^\s*fn\s+(\w+)\s*(\([^{]*)\{([\s\S]*)\}\s*$/ );
        if ( m === null ) throw new Error( "mapray: cannot parse the WGSL function: " + text );
        const name = m[1];
        if ( this._funcs.has( name ) ) throw new Error( `mapray: func already exists: ${name}` );
        this._funcs.set( name, { head: `fn ${name}${m[2].trimEnd()}`, prologue: "", inner: dedent( m[3] ), epilogue: "" } );
    }


    inject( name: string, option: Material.FuncInjectOption ): void
    {
        const func = this._funcs.get( name );
        if ( func === undefined ) throw new Error( `mapray: func not found: ${name}` );
        if ( option.override )  func.inner = dedent( option.override );
        if ( option.preamble )  func.inner = dedent( option.preamble ) + "\n" + func.inner;
        if ( option.postamble ) func.inner = func.inner + "\n" + dedent( option.postamble );
        if ( option.transform ) func.inner = dedent( option.transform( func.inner ) );
    }


    source(): string
    {
        const parts: string[] = [];
        for ( const [ name, func ] of this._funcs ) {
            if ( name === "main" ) continue;
            parts.push( WgslBuilder._define( func ) );
        }
        parts.push( WgslBuilder._define( this._funcs.get( "main" )! ) );
        return parts.join( "\n\n" ) + "\n";
    }


    private static _define( func: { head: string, prologue: string, inner: string, epilogue: string } ): string
    {
        const body = [ func.prologue, func.inner, func.epilogue ]
            .flatMap( text => text.split( "\n" ) )
            .filter( line => line.trim() !== "" )
            .map( line => "    " + line.trimEnd() );
        return `${func.head}\n{\n${body.join( "\n" )}\n}`;
    }

}


/** 共通の字下げを外す。空の行は字下げの幅に数えない */
function dedent( text: string ): string
{
    const lines = text.split( "\n" );
    const widths = lines.filter( line => line.trim() !== "" ).map( line => line.length - line.trimStart().length );
    const width = widths.length > 0 ? Math.min( ...widths ) : 0;
    return lines.map( line => line.slice( Math.min( width, line.length - line.trimStart().length ) ) ).join( "\n" );
}


} // namespace RastermapTilesPolygonPipeline


export default RastermapTilesPolygonPipeline;
