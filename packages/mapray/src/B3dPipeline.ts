/**
 * B3D の建物の描画パイプラインのディスクリプタ
 *
 * WebGL2 と WebGPU の両方がここから `RenderPipeline` を作る。
 *
 * @internal
 */

import { SHARED_BLOCK_ENTRIES } from "./StageBlocks";
import * as AtmosphereLighting from "./AtmosphereLighting";
import { AtmosphereLightingMode } from "./AtmosphereLighting";
import { punctualShaderDefines } from "./PunctualGrid";
import ReceiverLighting from "./ReceiverLighting";
import { FEATURE_ID_FS_PREAMBLE } from "./PickFeatureId";
import BindGroupLayout from "./gpu/BindGroupLayout";
import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import RenderState from "./gpu/RenderState";
import VariantTable from "./VariantTable";
import { cfa_assert } from "./util/assertion";
import UniformBufferFormat, { UniformFormat } from "./gpu/UniformBufferFormat";
import ShadowCasterShader from "./shader/ShadowCasterShader";

import vs_code from "./shader/b3d_basic.vert";
import fs_code from "./shader/b3d_basic.frag";
import rid_vs_code from "./shader/b3d_rid.vert";
import rid_fs_code from "./shader/b3d_rid.frag";
import atmosphere_ground_glsl from "./shader/common/atmosphere_ground.glsl";
import ldr_output_glsl from "./shader/LdrOutputGlsl";
import csm_shadow_glsl from "./shader/common/csm_shadow.glsl";
import punctual_glsl from "./shader/common/punctual.glsl";

import vs_wgsl from "./shader/wgsl/b3d_basic.vert.wgsl";
import fs_wgsl from "./shader/wgsl/b3d_basic.frag.wgsl";
import rid_vs_wgsl from "./shader/wgsl/b3d_rid.vert.wgsl";
import rid_fs_wgsl from "./shader/wgsl/b3d_rid.frag.wgsl";
import b3d_basic_vertex_wgsl from "./shader/wgsl/b3d_basic_vertex.wgsl";


namespace B3dPipeline {


/** 描画ごとの uniform。並びは `B3dMaterial.setParameters` が送る順と同じ */
export const DRAW_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "u_obj_to_clip", UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_obj_to_view", UniformBufferFormat.UniformType.MAT4 ),
    new UniformFormat( "u_obj_to_gocs", UniformBufferFormat.UniformType.MAT4 ),
    // RID のバリアントだけが読む
    new UniformFormat( "u_rid",         UniformBufferFormat.UniformType.VEC4 ),
    // 受光チャンネルの補数。B3D は送らないので 0 (全チャンネル) のまま。同じ名前の値は全マテリアルで同じブロックに置く
    new UniformFormat( "u_punctual_light_exclude", UniformBufferFormat.UniformType.INT ),
    new UniformFormat( "u_clip_color",  UniformBufferFormat.UniformType.VEC3 ),
] );


/** 描画の uniform のバインディング。描画ごとの `u_draw` だけが動的オフセットで、他はパスに 1 つ */
export const DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
    SHARED_BLOCK_ENTRIES.atmosphere,
    SHARED_BLOCK_ENTRIES.ldr_output,
    SHARED_BLOCK_ENTRIES.shadow,
    SHARED_BLOCK_ENTRIES.punctual,
] );


/** RID と影のキャスタのバリアントのバインディング。大気を読まないので `u_draw` だけ */
export const RID_DRAW_BINDINGS = new BindGroupLayout( 0, [ DRAW_BINDINGS.entries[0] ] );


/** タイルの画像。描画ごとに変わる */
export const IMAGE_BINDINGS = new BindGroupLayout( 1, [
    ...BindGroupLayout.texturePair( "u_teximage", 0, { visibility: BindGroupLayout.Visibility.FRAGMENT } ),
] );


/** バリアントのバインドグループレイアウトの並び */
const BINDINGS = ReceiverLighting.frameVariantBindings( [ RID_DRAW_BINDINGS ], DRAW_BINDINGS, IMAGE_BINDINGS );

function bindingsOf( variant: Variant ): ReceiverLighting.Bindings
{
    return BINDINGS( !variant.rid && !variant.depth_only, variant.punctual );
}


/**
 * バリアントのテクスチャの名前からユニット番号
 *
 * 画像 ({@link IMAGE_BINDINGS}) が 0 から、フレームのテクスチャがその後に続く。RID と影のキャスタはテクスチャを持たない。
 *
 * @param variant - バリアント
 */
export function textureUnitsOf( variant: Variant ): RenderPipeline.TextureUnits
{
    return bindingsOf( variant ).units;
}


/**
 * 頂点属性。属性ごとに別の `MeshBuffer` なので、スロットを属性ごとに分ける
 *
 * WebGPU には 3 成分の `unorm16x3` / `snorm8x3` が無いので 4 成分で宣言し、WebGL2 は 3 成分のまま読むので `gl_format` で分ける。
 * `B3dBinary` は、デバイスが読むフォーマット (`Device.vertexFormatOf`) が 4 成分のときだけ 4 成分へリパックする。
 */
export const POSITION: RenderPipeline.VertexBuffer = { attributes: [ { name: "a_position", location: 0, format: "unorm16x4", gl_format: "unorm16x3" } ] };
export const NORMAL:   RenderPipeline.VertexBuffer = { attributes: [ { name: "a_normal",   location: 1, format: "snorm8x4",  gl_format: "snorm8x3" } ] };
const TEXCOORD: RenderPipeline.VertexBuffer = { attributes: [ { name: "a_texcoord", location: 2, format: "unorm16x2" } ] };
const FEATURE_INDEX: RenderPipeline.VertexBuffer = { attributes: [ { name: "a_feature_index", location: 1, format: "float32" } ] };


/**
 * {@link option} に渡すバリアント
 *
 * マテリアルの生成オプションと描くメッシュから {@link variantOf} で取得する。
 */
export interface Variant {

    /** ピック ID と地物のパレットインデックスを出力するパスかどうか。 */
    rid?: boolean;

    /** シャドウマップに深度を出力するパスかどうか。頂点位置と `u_obj_to_clip` を使う。 */
    depth_only?: boolean;

    /** クリップされたタイルに色を足す (`CLIP_COLORING`) */
    clip_coloring?: boolean;

    /** 点光源の影響を計算するかどうか (`HAS_PUNCTUAL`)。ピック時は無効にする。 */
    punctual?: boolean;

    /** 大気ライティングのモード。{@link variantOf} のバリアントは `resolveEffectiveMode` で解いた後の値を持つ */
    lighting?: AtmosphereLightingMode;

    /**
     * 法線を持つタイルか (rid 以外)
     *
     * GLSL は持っていない属性を (0,0,0,1) で読むのでバリアントを分けない。WebGPU は宣言した属性が配置に全部要るので分ける。
     *
     * @defaultValue `true`
     */
    has_normal?: boolean;

    /** テクスチャ座標を持つタイルか (rid 以外)。理由は {@link has_normal} と同じ @defaultValue `true` */
    has_texcoord?: boolean;

    /** feature のパレットインデックスを持つタイルか (rid だけ)。理由は {@link has_normal} と同じ @defaultValue `true` */
    has_feature_index?: boolean;

}


/**
 * `B3dMaterial.Option` からバリアントのビットを導く。{@link meshBitsOf} と合わせて {@link variantOf} に渡す
 *
 * @param option - マテリアルの生成オプション
 */
export function materialBitsOf( option: {
    ridMaterial: boolean,
    clip_coloring: boolean,
    use_punctual_grid?: boolean,
    depth_only?: boolean,
    atmosphere_lighting_mode?: AtmosphereLightingMode,
} ): number
{
    const rid = option.ridMaterial;
    if ( rid ) return RID;
    if ( option.depth_only === true ) return DEPTH_ONLY;

    // マクロ (definesOf) は解いた後の値しか読まないので、解いた後の値でバリアントを分ける
    const lighting = AtmosphereLighting.resolveEffectiveMode( option.atmosphere_lighting_mode ?? AtmosphereLightingMode.INHERIT, true );
    const lighting_index = LIGHTING_MODES.indexOf( lighting );
    cfa_assert( lighting_index >= 0 );
    return ( option.clip_coloring ? CLIP_COLORING : 0 ) |
           ( option.use_punctual_grid === true ? PUNCTUAL : 0 ) |
           ( lighting_index << LIGHTING_SHIFT );
}


/**
 * 描くメッシュが持つ属性からバリアントのビットを導く
 *
 * @param material_bits - {@link materialBitsOf} の値
 * @param mesh          - 描くメッシュ
 */
export function meshBitsOf( material_bits: number,
                            mesh:          { hasAttribute( name: string ): boolean } ): number
{
    if ( ( material_bits & DEPTH_ONLY ) !== 0 ) return 0;
    if ( ( material_bits & RID ) !== 0 ) {
        return mesh.hasAttribute( "a_feature_index" ) ? 0 : NO_FEATURE_INDEX;
    }
    return ( mesh.hasAttribute( "a_normal" )   ? 0 : NO_NORMAL ) |
           ( mesh.hasAttribute( "a_texcoord" ) ? 0 : NO_TEXCOORD );
}


/**
 * ビットの組のバリアント。中身が同じなら同じオブジェクトなので、ディスクリプタの表のキーになる
 *
 * @param bits - {@link materialBitsOf} と {@link meshBitsOf} の論理和
 */
export function variantOf( bits: number ): Readonly<Variant>
{
    return VARIANTS.of( bits );
}


/** {@link VARIANTS} のビット。大気ライティングのモードは {@link LIGHTING_MODES} のインデックスを 2 ビットで持つ */
const RID              = 1 << 0;
const CLIP_COLORING    = 1 << 1;
const PUNCTUAL         = 1 << 2;
const NO_NORMAL        = 1 << 3;
const NO_TEXCOORD      = 1 << 4;
const NO_FEATURE_INDEX = 1 << 5;
const DEPTH_ONLY       = 1 << 6;
const LIGHTING_SHIFT   = 7;

/** `resolveEffectiveMode` が法線ありで返すモード */
const LIGHTING_MODES: readonly AtmosphereLightingMode[] = [
    AtmosphereLightingMode.PHYSICAL, AtmosphereLightingMode.SIMPLE, AtmosphereLightingMode.OFF,
];

const VARIANTS = new VariantTable<Variant>( bits => ( {
    rid:               ( bits & RID ) !== 0,
    depth_only:        ( bits & DEPTH_ONLY ) !== 0,
    clip_coloring:     ( bits & CLIP_COLORING ) !== 0,
    punctual:          ( bits & PUNCTUAL ) !== 0,
    lighting:          LIGHTING_MODES[bits >> LIGHTING_SHIFT],
    has_normal:        ( bits & NO_NORMAL ) === 0,
    has_texcoord:      ( bits & NO_TEXCOORD ) === 0,
    has_feature_index: ( bits & NO_FEATURE_INDEX ) === 0,
} ) );


/**
 * バリアントのマクロ
 *
 * RID と深度の GLSL はマクロを読まない。WGSL は、メッシュに無い属性の宣言を外すマクロも読む。
 * 法線の無いメッシュの `B3D_NO_NORMAL` は、GLSL も面の向きを決め打ちにするのに読む。
 *
 * @param variant - バリアント
 */
function definesOf( variant: Variant ): Pick<RenderPipeline.Description, "defines" | "wgsl_defines">
{
    if ( variant.depth_only ) return {};
    if ( variant.rid ) {
        return { wgsl_defines: ( variant.has_feature_index ?? true ) ? {} : { B3D_NO_FEATURE_INDEX: "" } };
    }

    const defines: { [name: string]: string } = {};
    if ( variant.clip_coloring ) defines.CLIP_COLORING = "";
    if ( variant.punctual )      Object.assign( defines, punctualShaderDefines() );
    // 大気のモードは INHERIT と AUTO を Viewer の既定に従って解く。has_normal = true の理由は B3dStage._getMaterial (B3dScene.ts) と同じ
    Object.assign( defines, AtmosphereLighting.atmosphereDefines( variant.lighting ?? AtmosphereLightingMode.INHERIT, true ) );

    const wgsl_defines: { [name: string]: string } = {};
    // GLSL も法線の無い面の向きを決め打ちにするので、両方へ立てる
    if ( !( variant.has_normal ?? true ) )   defines.B3D_NO_NORMAL = "";
    if ( !( variant.has_texcoord ?? true ) ) wgsl_defines.B3D_NO_TEXCOORD = "";
    return { defines, wgsl_defines };
}


/**
 * バリアントの GLSL
 *
 * @param variant - バリアント
 */
function glslOf( variant: Variant ): RenderPipeline.GlslSource
{
    // 地表のキャスタと同じ頂点の式 (`u_obj_to_clip * a_position`) なので、同じソースを使う
    if ( variant.depth_only ) {
        return ShadowCasterShader.GLSL;
    }

    // pick 用 RID は MRT 2 出力 (location=0 rid, location=1 パレットインデックス)
    if ( variant.rid ) {
        return { vertex: rid_vs_code, fragment: rid_fs_code, fragment_includes: [ FEATURE_ID_FS_PREAMBLE ] };
    }

    // ldr_output.glsl は atmosphere_ground.glsl より前に置く。影のチャンクは atmosphere_ground.glsl の
    // 前に置く (precision highp が漏れないように)。punctual.glsl は b3d_basic.frag の mapray_punctual_brdf をプロトタイプで参照する
    return { vertex: vs_code, fragment: fs_code,
             fragment_includes: [ csm_shadow_glsl, ldr_output_glsl, atmosphere_ground_glsl, variant.punctual ? punctual_glsl : "" ] };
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
    let vertex_buffers: RenderPipeline.VertexBuffer[];
    if ( variant.depth_only ) {
        vertex_buffers = [ POSITION ];
    }
    else if ( variant.rid ) {
        vertex_buffers = ( variant.has_feature_index ?? true ) ? [ POSITION, FEATURE_INDEX ] : [ POSITION ];
    }
    else {
        vertex_buffers = [ POSITION ];
        if ( variant.has_normal ?? true )   vertex_buffers.push( NORMAL );
        if ( variant.has_texcoord ?? true ) vertex_buffers.push( TEXCOORD );
    }

    const descriptor = RenderPipeline.describe( {
        label: variant.depth_only ? "b3d_shadow_caster" : variant.rid ? "b3d_rid" : "b3d_basic",
        glsl:  glslOf( variant ),
        wgsl:  variant.depth_only ? ShadowCasterShader.WGSL
             : variant.rid ? { vertex: rid_vs_wgsl, fragment: rid_fs_wgsl } : { vertex: vs_wgsl, fragment: fs_wgsl },
        includes:           { "b3d_basic_vertex.wgsl": b3d_basic_vertex_wgsl },
        ...definesOf( variant ),
        vertex_buffers,
        bind_group_layouts: bindingsOf( variant ).layouts,
        render_state,
        pass,
    } );

    if ( !variant.rid && !variant.depth_only && !variant.punctual ) {
        descriptor.punctual_variant = {
            describe: () => option( pass, render_state, { ...variant, punctual: true } ),
        };
    }
    return descriptor;
}


} // namespace B3dPipeline


export default B3dPipeline;
