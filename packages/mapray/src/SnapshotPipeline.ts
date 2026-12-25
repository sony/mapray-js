/**
 * 不透明シーンの描画結果をコピーする WebGPU パイプライン
 *
 * WebGPU の `depth24plus` はテクスチャコピーのコピー元にできないため、フルスクリーン三角形を描画して
 * 深度を `frag_depth` に書く。ベイク用の補助フレームバッファには深度だけをコピーする。
 *
 * @internal
 */

import BindGroupLayout from "./gpu/BindGroupLayout";
import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import RenderState from "./gpu/RenderState";
import PipelineOptionCache from "./gpu/PipelineOptionCache";
import VariantTable from "./VariantTable";

import vs_wgsl from "./shader/wgsl/snapshot.vert.wgsl";
import fs_wgsl from "./shader/wgsl/snapshot.frag.wgsl";


namespace SnapshotPipeline {


/**
 * {@link option} に渡すバリアント
 *
 * 色と深度は別々に決まる。キャンバスにマルチサンプル描画を行う場合、カラーはリゾルブ済みのキャンバスから、
 * 深度はマルチサンプルの深度バッファから読み取る。
 */
export interface Variant {

    /** コピー元の色がマルチサンプルか */
    color_msaa: boolean;

    /** コピー元の深度がマルチサンプルか */
    depth_msaa: boolean;

    /** 深度だけをコピーするか。コピー先は色のアタッチメントを持たず、{@link color_msaa} は使わない */
    depth_only?: boolean;

    /** {@link depth_only} でマルチサンプルの深度をコピーするとき、サンプルの平均ではなく最も奥の値にするか */
    depth_farthest?: boolean;

}


const FRAGMENT = BindGroupLayout.Visibility.FRAGMENT;


const depthEntry = ( depth_msaa: boolean ): BindGroupLayout.Entry => (
    { name: "u_scene_depth", binding: 1, kind: BindGroupLayout.Kind.TEXTURE, visibility: FRAGMENT,
      texture: depth_msaa ? BindGroupLayout.TextureKind.DEPTH_2D_MULTISAMPLED
                          : BindGroupLayout.TextureKind.DEPTH_2D } );


/** uniform を持たないのでグループ 0。インデックスは {@link indexOf} */
const LAYOUTS = [
    ...[ false, true ].flatMap( color_msaa => [ false, true ].map( depth_msaa => new BindGroupLayout( 0, [
        { name: "u_scene_color", binding: 0, kind: BindGroupLayout.Kind.TEXTURE, visibility: FRAGMENT,
          texture: color_msaa ? BindGroupLayout.TextureKind.FLOAT_2D_MULTISAMPLED
                              : BindGroupLayout.TextureKind.UNFILTERABLE_FLOAT_2D },
        depthEntry( depth_msaa ),
    ] ) ) ),
    // 最後の 1 つはマルチサンプルの最も奥の値
    ...[ false, true, true ].map( depth_msaa => new BindGroupLayout( 0, [ depthEntry( depth_msaa ) ] ) ),
];


function indexOf( variant: Variant ): number
{
    if ( variant.depth_only ) return !variant.depth_msaa ? 4 : variant.depth_farthest ? 6 : 5;
    return ( variant.color_msaa ? 2 : 0 ) + ( variant.depth_msaa ? 1 : 0 );
}


/** 全ピクセルを上書きする。ステンシルはコピーしない (水面は読まない) */
export const RENDER_STATE = new RenderState( {
    blend:       null,
    depth_test:  true,
    depth_write: true,
    depth_func:  RenderState.CompareFunc.ALWAYS,
    cull:        RenderState.CullMode.NONE,
} );


/**
 * バリアントのバインディング
 *
 * @param variant - バリアント
 */
export function bindings( variant: Variant ): BindGroupLayout
{
    return LAYOUTS[indexOf( variant )];
}


/** バリアントのマクロ */
function definesOf( variant: Variant ): { [name: string]: string }
{
    const defines: { [name: string]: string } = {};
    if ( !variant.depth_only && variant.color_msaa ) defines.MAPRAY_SCENE_COLOR_MSAA = "";
    if ( variant.depth_only ) defines.DEPTH_ONLY = "";
    if ( variant.depth_only && variant.depth_msaa ) {
        defines[variant.depth_farthest ? "DEPTH_MSAA_FARTHEST" : "DEPTH_MSAA_AVERAGE"] = "";
    }
    return defines;
}


/**
 * パイプラインの生成オプションを作る
 *
 * 呼ぶたびに新しいディスクリプタを返すので、描画ごとに呼ぶ側は {@link optionFor} を使う。
 *
 * @param pass         - 描画先 (コピー先)
 * @param render_state - レンダーステート。コピーには {@link RENDER_STATE}
 * @param variant      - バリアント
 */
export function option( pass:         RenderPass,
                        render_state: RenderState,
                        variant:      Variant = { color_msaa: false, depth_msaa: false } ): RenderPipeline.Option
{
    return RenderPipeline.describe( {
        label: variant.depth_only ? "snapshot_depth" : "snapshot",
        wgsl:     { vertex: vs_wgsl, fragment: fs_wgsl },
        defines:            definesOf( variant ),
        vertex_buffers:     [],
        bind_group_layouts: [ bindings( variant ) ],
        render_state,
        pass,
    } );
}


/**
 * コピー先とバリアントに対応する {@link option} を取得する
 *
 * デバイスがパイプラインを再利用できるよう、同じコピー先とバリアントには同じディスクリプタを返す。
 *
 * @param pass    - 描画先 (コピー先)
 * @param variant - バリアント
 */
export function optionFor( pass:    RenderPass,
                           variant: Variant ): RenderPipeline.Option
{
    return PipelineOptionCache.get( VARIANTS.of( indexOf( variant ) ), pass, RENDER_STATE, option );
}


/** {@link indexOf} のインデックスごとのバリアント */
const VARIANTS = new VariantTable<Variant>( index => index >= 4
    ? { color_msaa: false, depth_msaa: index > 4, depth_only: true, depth_farthest: index === 6 }
    : { color_msaa: ( index & 2 ) !== 0, depth_msaa: ( index & 1 ) !== 0 } );


} // namespace SnapshotPipeline


export default SnapshotPipeline;
