/**
 * 地表の描画パイプラインのディスクリプタ
 *
 * WebGL2 と WebGPU の両方がここから `RenderPipeline` を作る。
 *
 * @internal
 */

import { SHARED_BLOCK_ENTRIES } from "./StageBlocks";
import { punctualShaderDefines } from "./PunctualGrid";
import ReceiverLighting from "./ReceiverLighting";
import BindGroupLayout from "./gpu/BindGroupLayout";
import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import RenderState from "./gpu/RenderState";
import VariantTable from "./VariantTable";
import UniformBufferFormat, { UniformFormat } from "./gpu/UniformBufferFormat";

import surface_vs_code from "./shader/surface.vert";
import surface_fs_code from "./shader/surface.frag";
import surface_rid_fs_code from "./shader/surface_rid.frag";
import atmosphere_ground_glsl from "./shader/common/atmosphere_ground.glsl";
import ldr_output_glsl from "./shader/LdrOutputGlsl";
import csm_shadow_glsl from "./shader/common/csm_shadow.glsl";
import punctual_glsl from "./shader/common/punctual.glsl";

import surface_vs_wgsl from "./shader/wgsl/surface.vert.wgsl";
import surface_fs_wgsl from "./shader/wgsl/surface.frag.wgsl";
import surface_rid_fs_wgsl from "./shader/wgsl/surface_rid.frag.wgsl";
import surface_vertex_wgsl from "./shader/wgsl/surface_vertex.wgsl";


namespace SurfacePipeline {


/** 描画ごとの uniform */
export const DRAW_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "u_obj_to_clip",      UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_lut_obj_to_gocs",  UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_obj_to_view",      UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_texcoord_rect_hi", UniformBufferFormat.UniformType.VEC4 ),
    new UniformFormat( "u_texcoord_rect_lo", UniformBufferFormat.UniformType.VEC4 ),
    new UniformFormat( "u_corner_lod",       UniformBufferFormat.UniformType.VEC4 ),
    new UniformFormat( "u_image_param",      UniformBufferFormat.UniformType.VEC2 ),
    new UniformFormat( "u_opacity",          UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_obj_to_gocs",      UniformBufferFormat.UniformType.MAT4 ),
    // RID のバリアントだけが読む。エンコーダはパイプラインのプログラムを使うので、マテリアルの構築時に 1 回入れても届かない
    new UniformFormat( "u_rid",              UniformBufferFormat.UniformType.VEC4 ),
    // 描くメッシュの受光チャンネル。地表はステージで 1 つの値だが、同じ名前の値は全マテリアルで同じブロックに置く
    new UniformFormat( "u_punctual_light_exclude", UniformBufferFormat.UniformType.INT ),
] );


/** 描画の uniform のバインディング。描画ごとの `u_draw` だけが動的オフセットで、他はパスに 1 つ */
export const DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
    SHARED_BLOCK_ENTRIES.view,
    SHARED_BLOCK_ENTRIES.atmosphere,
    SHARED_BLOCK_ENTRIES.ldr_output,
    SHARED_BLOCK_ENTRIES.shadow,
    SHARED_BLOCK_ENTRIES.punctual,
] );


/** 画像のバインディング。GLSL の `sampler2D` 1 つが WGSL の texture + sampler に割れる */
export const IMAGE_BINDINGS = new BindGroupLayout( 1, [
    ...BindGroupLayout.texturePair( "u_image_hi",   0, { visibility: BindGroupLayout.Visibility.FRAGMENT } ),
    ...BindGroupLayout.texturePair( "u_image_lo",   2, { visibility: BindGroupLayout.Visibility.FRAGMENT } ),
    ...BindGroupLayout.texturePair( "u_image_mask", 4, { visibility: BindGroupLayout.Visibility.FRAGMENT } ),
] );


/**
 * バリアントのバインドグループレイアウトの並び
 *
 * `atmosphere_ground.glsl` は LUT のサンプラを `#ifdef` の外で宣言するので、RID 以外の全バリアントがフレームのグループを持つ。
 * グループを外すとサンプラが既定のユニット 0 (画像) を指したまま描く。
 */
const BINDINGS = ReceiverLighting.frameVariantBindings( [ DRAW_BINDINGS, IMAGE_BINDINGS ], DRAW_BINDINGS, IMAGE_BINDINGS );

function bindingsOf( variant: Variant ): ReceiverLighting.Bindings
{
    return BINDINGS( !variant.rid, variant.punctual );
}


/**
 * バリアントのテクスチャの名前からユニット番号
 *
 * 画像 ({@link IMAGE_BINDINGS}) が 0 から、フレームのテクスチャがその後に続く。
 *
 * @param variant - バリアント
 */
export function textureUnitsOf( variant: Variant ): RenderPipeline.TextureUnits
{
    return bindingsOf( variant ).units;
}


/**
 * 頂点属性
 *
 * `FlakeMesh` の頂点レイアウト (stride 28 byte) のうち、バリアントが読む属性だけ。offset 20 の高さは地表のシェーダが読まない。
 * WebGPU には符号付き 10_10_10_2 の頂点フォーマットが無いので、`a_normal` (`INT_2_10_10_10_REV`) は `uint32` で渡して WGSL で展開する。
 */
const POSITION_AND_UV: RenderPipeline.Attribute[] = [
    { name: "a_position", location: 0, format: "float32x3", byte_offset: 0 },
    { name: "a_uv",       location: 1, format: "float32x2", byte_offset: 12 },
];

/** 滑らかな法線を読まないバリアントの頂点属性 */
export const VERTEX_BUFFERS: RenderPipeline.VertexBuffer[] = [ {
    byte_stride: 28,
    attributes: POSITION_AND_UV,
} ];

/** 滑らかな法線 (`USE_SMOOTH_NORMAL`) を読むバリアントの頂点属性 */
export const SMOOTH_NORMAL_VERTEX_BUFFERS: RenderPipeline.VertexBuffer[] = [ {
    byte_stride: 28,
    attributes: [
        ...POSITION_AND_UV,
        // GLSL は vec4 として正規化して読む。WGSL は uint32 で受けて展開する
        { name: "a_normal", location: 3, format: "uint32", gl_format: "snorm10_10_10_2", byte_offset: 24 },
    ],
} ];


/**
 * {@link option} に渡すバリアント
 *
 * 名前は `SurfaceMaterial.Option` から {@link fromMaterialOption} で導く。
 */
export interface Variant {

    /** ピック ID を出力するパスかどうか。 */
    rid?: boolean;

    /** 夜間画像を使うかどうか (`NIGHTIMAGE`)。 */
    night_image?: boolean;

    /** 大気を描画するかどうか (`ATMOSPHERE`)。 */
    atmosphere?: boolean;

    /** 距離に応じて不透明度を変えるかどうか (`OPACITY_BY_DISTANCE`)。 */
    opacity_by_distance?: boolean;

    /** 点光源の影響を計算するかどうか (`HAS_PUNCTUAL`)。ピック時と夜間画像の描画時は無効にする。 */
    punctual?: boolean;

    /** 物理ライティングに頂点法線 `a_normal` を使うかどうか (`USE_SMOOTH_NORMAL`)。ピック時と夜間画像の描画時は無効にする。 */
    smooth_normal?: boolean;

}


/**
 * `SurfaceMaterial.Option` から {@link Variant} を導く
 *
 * @param option - マテリアルの生成オプション
 */
export function fromMaterialOption( option: {
    ridMaterial?: boolean,
    nightMaterial?: boolean,
    atmosphereMaterial?: boolean,
    atmosphereFromSpaceMaterial?: boolean,
    groundOpacityByDistanceMaterial?: boolean,
    punctualMaterial?: boolean,
} ): Variant
{
    const rid   = option.ridMaterial === true;
    const night = option.nightMaterial === true;

    return VARIANTS.of( ( rid ? RID : 0 ) |
                        ( night ? NIGHT_IMAGE : 0 ) |
                        ( option.atmosphereMaterial === true || option.atmosphereFromSpaceMaterial === true ? ATMOSPHERE : 0 ) |
                        ( option.groundOpacityByDistanceMaterial === true ? OPACITY_BY_DISTANCE : 0 ) |
                        ( option.punctualMaterial === true && !rid && !night ? PUNCTUAL : 0 ) |
                        ( !rid && !night ? SMOOTH_NORMAL : 0 ) );
}


/** {@link VARIANTS} のビット */
const RID                 = 1 << 0;
const NIGHT_IMAGE         = 1 << 1;
const ATMOSPHERE          = 1 << 2;
const OPACITY_BY_DISTANCE = 1 << 3;
const PUNCTUAL            = 1 << 4;
const SMOOTH_NORMAL       = 1 << 5;


/** {@link fromMaterialOption} が返すバリアント。中身が同じなら同じオブジェクトなので、ディスクリプタの表のキーになる */
const VARIANTS = new VariantTable<Variant>( bits => ( {
    rid:                 ( bits & RID )                 !== 0,
    night_image:         ( bits & NIGHT_IMAGE )         !== 0,
    atmosphere:          ( bits & ATMOSPHERE )          !== 0,
    opacity_by_distance: ( bits & OPACITY_BY_DISTANCE ) !== 0,
    punctual:            ( bits & PUNCTUAL )            !== 0,
    smooth_normal:       ( bits & SMOOTH_NORMAL )       !== 0,
} ) );


/**
 * バリアントの `#define`
 *
 * GLSL のプリアンブルと WGSL の前処理に同じものを渡す (値の無い定義は `""`)。
 *
 * @param variant - バリアント
 */
function definesOf( variant: Variant ): { [name: string]: string }
{
    const defines: { [name: string]: string } = {};
    if ( variant.night_image )         defines.NIGHTIMAGE = "";
    if ( variant.smooth_normal )       defines.USE_SMOOTH_NORMAL = "";
    if ( variant.atmosphere )          defines.ATMOSPHERE = "";
    if ( variant.opacity_by_distance ) defines.OPACITY_BY_DISTANCE = "";
    if ( variant.punctual )            Object.assign( defines, punctualShaderDefines() );
    return defines;
}


/**
 * パイプラインの生成オプションを作る
 *
 * 呼ぶたびに新しいディスクリプタを作る。描画ごとに参照する側は `Material.pipelineOption` を通す。
 *
 * @param pass         - 描画先
 * @param render_state - レンダーステート
 * @param variant      - バリアント
 */
export function option( pass:         RenderPass,
                        render_state: RenderState,
                        variant:      Variant = {} ): RenderPipeline.Option
{
    // 影のチャンクは常に入れて実行時に u_shadow_enabled で切る。atmosphere_ground.glsl より前に置く
    const glsl = variant.rid
        ? { vertex: surface_vs_code, fragment: surface_rid_fs_code }
        : { vertex: surface_vs_code, fragment: surface_fs_code,
            fragment_includes: [ csm_shadow_glsl, ldr_output_glsl, atmosphere_ground_glsl, variant.punctual ? punctual_glsl : "" ] };

    const descriptor = RenderPipeline.describe( {
        label: "surface",
        glsl,
        wgsl: variant.rid ? { vertex: surface_vs_wgsl, fragment: surface_rid_fs_wgsl, fragment_origin: "surface_rid.frag.wgsl" }
                          : { vertex: surface_vs_wgsl, fragment: surface_fs_wgsl },
        includes:           { "surface_vertex.wgsl": surface_vertex_wgsl },
        defines:            definesOf( variant ),
        vertex_buffers:     variant.smooth_normal ? SMOOTH_NORMAL_VERTEX_BUFFERS : VERTEX_BUFFERS,
        bind_group_layouts: bindingsOf( variant ).layouts,
        render_state,
        // ピックの描画先は feature ID も持つが、地表は RID だけを書く (WebGL2 の drawBuffers の既定と同じ)
        color_outputs: 1,
        pass,
    } );

    if ( !variant.rid && !variant.night_image && !variant.punctual ) {
        descriptor.punctual_variant = {
            ground: true,
            describe: () => option( pass, render_state, { ...variant, punctual: true } ),
        };
    }
    return descriptor;
}


} // namespace SurfacePipeline


export default SurfacePipeline;
