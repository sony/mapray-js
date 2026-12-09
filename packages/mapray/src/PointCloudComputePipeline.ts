/**
 * 点群の compute ラスタのディスクリプタ (WebGPU 専用)
 *
 * 点を四角形へ展開せず、compute が 1 点 1 スレッドで投影して画面バッファへ深度と色を書き、
 * 全画面の resolve が描画先へ戻す。
 *
 * @internal
 */

import ReceiverLighting from "./ReceiverLighting";
import BindGroupLayout from "./gpu/BindGroupLayout";
import ComputePipeline from "./gpu/ComputePipeline";
import PointCloud from "./PointCloud";
import PointCloudComputeConstants from "./PointCloudComputeConstants";
import PointCloudPipeline from "./PointCloudPipeline";
import { SHARED_BLOCK_ENTRIES } from "./StageBlocks";
import RenderPass from "./gpu/RenderPass";
import RenderPipeline from "./gpu/RenderPipeline";
import RenderState from "./gpu/RenderState";
import UniformBufferFormat, { UniformFormat } from "./gpu/UniformBufferFormat";

import resolve_vs_wgsl from "./shader/wgsl/point_cloud_resolve.vert.wgsl";
import resolve_fs_wgsl from "./shader/wgsl/point_cloud_resolve.frag.wgsl";


namespace PointCloudComputePipeline {


/**
 * コンピュートシェーダで描画できる点のサイズの上限 [px]。
 * これを超える点はクアッドで描画する。値は `PointCloud.getPointSizeLimit` の FLEXIBLE の既定値 (10 px) と揃える。
 * 解決パスの走査範囲をシェーダ生成時に決めるため、変更するとパイプラインのディスクリプタが変わる。
 */
export const MAX_POINT_SIZE = 10;


/**
 * resolve の走査半径の上限
 */
export const MAX_SCAN_RADIUS = scanRadius( MAX_POINT_SIZE );


/**
 * ディスパッチ 1 本あたりのスレッド数。WGSL の `@workgroup_size` と同じ値
 */
export const WORKGROUP_SIZE = 256;


/**
 * compute の描画ごとの uniform
 *
 * 前半は {@link PointCloudPipeline.DRAW_UNIFORMS} と同じ並び (マテリアルが送る値をそのまま使う)。
 */
export const DRAW_UNIFORMS = new UniformBufferFormat( [
    ...PointCloudPipeline.drawUniformFormats(),
    new UniformFormat( "u_first_point", UniformBufferFormat.UniformType.UINT ),
    new UniformFormat( "u_point_count", UniformBufferFormat.UniformType.UINT ),
    // 箱の gocs_center − フレーム原点。精度のため CPU の f64 で求める。
    // 色パスがピクセルごとの位置をフレーム原点基準で書くのに使う
    new UniformFormat( "u_frame_delta", UniformBufferFormat.UniformType.VEC3 ),
    // フレーム原点基準の位置 → クリップ (gocs_to_clip × translate(フレーム原点))。
    // リプロジェクションと同じ行列・同じ位置ベクトルで深度を出さないと、複製が箱の点と数単位ずれて勝つ
    new UniformFormat( "u_frame_to_clip", UniformBufferFormat.UniformType.MAT4 ),
    // 箱のスロット。複製が「元の箱がまだ描かれているか」をフレーム番号の表で確かめるのに使う
    new UniformFormat( "u_slot", UniformBufferFormat.UniformType.UINT ),
    // 子のセルごとの点の終わり (累積)。箱はセル単位で描かれるので、複製は自分のセルが
    // まだ描かれているかをフレーム番号の表で確かめる
    new UniformFormat( "u_cell_ends_lo", UniformBufferFormat.UniformType.IVEC4 ),
    new UniformFormat( "u_cell_ends_hi", UniformBufferFormat.UniformType.IVEC4 ),
    // 予算: このフレームは点を stride 個おきに (phase から) 描く。残りは前フレームの複製が肩代わりする
    new UniformFormat( "u_point_stride", UniformBufferFormat.UniformType.UINT ),
    new UniformFormat( "u_point_phase",  UniformBufferFormat.UniformType.UINT ),
] );


/** クアッド描画と同じレイアウトの uniform バインディング。コンピュートステージから参照する。 */
export const DRAW_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true,
      visibility: BindGroupLayout.Visibility.COMPUTE },
    { ...SHARED_BLOCK_ENTRIES.atmosphere, visibility: BindGroupLayout.Visibility.COMPUTE },
    { ...SHARED_BLOCK_ENTRIES.ldr_output, visibility: BindGroupLayout.Visibility.COMPUTE },
] );


/** 大気 LUT のバインディング。色を決めるのが compute なので compute から読む */
export const IMAGE_BINDINGS = new BindGroupLayout( 1, ReceiverLighting.frameEntries(
    { shadow: false, punctual: false, sky_view: false }, 0, BindGroupLayout.Visibility.COMPUTE ) );


/**
 * 点と画面バッファのバインディング
 *
 * 点は箱の頂点バッファを `array<u32>` のまま読む (構造体にすると詰め物の規則が絡む)。
 * raw は stride 24 byte の f32 位置 3 + 色 3 を `bitcast` し、量子化フォーマットは stride 12 byte の
 * u16 / u8 をビット演算で取り出す。どちらかはディスクリプタの定数 `MAPRAY_PC_QUANTIZED` で決まる。
 */
export const RASTER_BINDINGS = new BindGroupLayout( 2, [
    { name: "u_points", binding: 0, kind: BindGroupLayout.Kind.STORAGE_BUFFER,
      storage: BindGroupLayout.StorageAccess.READ_ONLY,
      visibility: BindGroupLayout.Visibility.COMPUTE, wgsl_type: "array<u32>" },
    { name: "u_inv_depth", binding: 1, kind: BindGroupLayout.Kind.STORAGE_BUFFER,
      storage: BindGroupLayout.StorageAccess.READ_WRITE,
      visibility: BindGroupLayout.Visibility.COMPUTE, wgsl_type: "array<atomic<u32>>" },
    { name: "u_color", binding: 2, kind: BindGroupLayout.Kind.STORAGE_BUFFER,
      storage: BindGroupLayout.StorageAccess.READ_WRITE,
      visibility: BindGroupLayout.Visibility.COMPUTE, wgsl_type: "array<atomic<u32>>" },
    { name: "u_tile_size", binding: 3, kind: BindGroupLayout.Kind.STORAGE_BUFFER,
      storage: BindGroupLayout.StorageAccess.READ_WRITE,
      visibility: BindGroupLayout.Visibility.COMPUTE, wgsl_type: "array<atomic<u32>>" },
    // フレーム原点からの位置 (vec4<f32> 相当。w はタグ (スロット × 8 + セル))。色パスが残る点だけ書く
    { name: "u_position", binding: 4, kind: BindGroupLayout.Kind.STORAGE_BUFFER,
      storage: BindGroupLayout.StorageAccess.READ_WRITE,
      visibility: BindGroupLayout.Visibility.COMPUTE, wgsl_type: "array<f32>" },
] );


/**
 * resolve の uniform
 *
 * 走査半径は uniform で渡さず、展開した枝を選べるようピクセルごとにタイルの最大サイズから出す。
 */
export const RESOLVE_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "u_viewport_size", UniformBufferFormat.UniformType.VEC2 ),
] );


/** resolve の uniform のバインディング */
export const RESOLVE_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_resolve", binding: 0, format: RESOLVE_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true,
      visibility: BindGroupLayout.Visibility.FRAGMENT },
] );


/** resolve が読む画面バッファ。compute と同じ実体を読むだけの型でバインドする */
export const RESOLVE_RASTER_BINDINGS = new BindGroupLayout( 1, [
    { name: "u_inv_depth", binding: 0, kind: BindGroupLayout.Kind.STORAGE_BUFFER,
      storage: BindGroupLayout.StorageAccess.READ_ONLY,
      visibility: BindGroupLayout.Visibility.FRAGMENT, wgsl_type: "array<u32>" },
    { name: "u_color", binding: 1, kind: BindGroupLayout.Kind.STORAGE_BUFFER,
      storage: BindGroupLayout.StorageAccess.READ_ONLY,
      visibility: BindGroupLayout.Visibility.FRAGMENT, wgsl_type: "array<u32>" },
    { name: "u_tile_size", binding: 2, kind: BindGroupLayout.Kind.STORAGE_BUFFER,
      storage: BindGroupLayout.StorageAccess.READ_ONLY,
      visibility: BindGroupLayout.Visibility.FRAGMENT, wgsl_type: "array<u32>" },
] );


/**
 * compute ラスタが受け持つ点の形か
 *
 * 縁の色が座標で変わる形 (`CIRCLE_WITH_BORDER` / `GRADIENT_CIRCLE`) は、色を
 * 決めるのが compute・覆うピクセルを決めるのが resolve と分かれるので出せない。
 *
 * @param shape - 点の形
 */
export function acceptsShape( shape: PointCloud.PointShapeType ): boolean
{
    return shape === PointCloud.PointShapeType.RECTANGLE
        || shape === PointCloud.PointShapeType.CIRCLE;
}


/**
 * コンピュートシェーダで描画できる点のサイズかを返す。
 * 1 px 未満の点は中心ピクセルも覆わないことがあるため、{@link MAX_POINT_SIZE} を超える点と同様にクアッドで描画する。
 * 負の値 (`MILLIMETERS`) は投影後にピクセル幅が決まるため、この段階では判定できない。
 *
 * @param point_size - `u_point_size` に入れる値
 */
export function acceptsPointSize( point_size: number ): boolean
{
    return point_size >= 1 && point_size <= MAX_POINT_SIZE;
}


/**
 * この箱を compute ラスタへ回すか
 *
 * @param shape      - 点の形
 * @param point_size - `u_point_size` に入れる値
 */
export function accepts( shape: PointCloud.PointShapeType, point_size: number ): boolean
{
    return acceptsShape( shape ) && acceptsPointSize( point_size );
}


/**
 * 走査半径
 *
 * 大きさ `size` の点が覆いうるピクセルは、中心のピクセルから `ceil( size / 2 - 0.5 )` の
 * 範囲にある (`|dx + 0.5 - 小数部| < size / 2` を満たす整数 `dx` の最大値)。
 *
 * @param point_size - 点の大きさ [px]
 */
export function scanRadius( point_size: number ): number
{
    return Math.max( 0, Math.ceil( point_size / 2 - 0.5 ) );
}


/** バリアントで決まる WGSL の定数。マテリアルの compute のテンプレートが読む */
function variantConstants( variant: PointCloudPipeline.Variant ): string
{
    const circle = ( variant.shape === PointCloud.PointShapeType.CIRCLE ) ? 1 : 0;

    return `const MAPRAY_PC_CIRCLE : u32 = ${circle}u;\n`
         + `const MAPRAY_PC_QUANTIZED : bool = ${variant.quantized ? "true" : "false"};\n\n`;
}


/**
 * compute パイプラインの生成オプションを作る
 *
 * @param variant - バリアント。点の形が覆う判定に効く
 * @param source  - マテリアルがフックから合成した compute シェーダ
 */
export function option( variant: PointCloudPipeline.Variant,
                        source:  string ): ComputePipeline.Option
{
    return ComputePipeline.describe( {
        label:              "point_cloud_compute",
        compute:            source,
        compute_origin:     "point_cloud.comp (composed)",
        prelude:            variantConstants( variant ),
        bind_group_layouts: [ DRAW_BINDINGS, IMAGE_BINDINGS, RASTER_BINDINGS ],
    } );
}


/**
 * 半径 `radius` の走査 1 本 (WGSL)
 *
 * 境界を定数で書く。uniform の境界だとループが展開されず、タップあたりのコストが上がる。
 *
 * @param radius - 走査半径 [px]
 */
function scanLoop( radius: number ): string
{
    return `        for ( var dy = ${-radius}; dy <= ${radius}; dy = dy + 1 ) {\n`
         + `            for ( var dx = ${-radius}; dx <= ${radius}; dx = dx + 1 ) {\n`
         + `                best = mapray_pc_tap( best, at, dims, dx, dy );\n`
         + `            }\n`
         + `        }\n`;
}


/**
 * ピクセルごとの走査 (WGSL)
 *
 * タイルの最大サイズから出した半径で枝分かれする (ほとんどのタイルは中心のピクセル 1 枚で済む)。
 * 呼ぶ関数 `mapray_pc_tap` / `mapray_pc_tile_radius` は `point_cloud_resolve.frag.wgsl` にある。
 */
function scanWgsl(): string
{
    let body = "";
    for ( let radius = 0; radius < MAX_SCAN_RADIUS; ++radius ) {
        const head = ( radius === 0 ) ? "if" : "else if";
        body += `    ${head} ( radius == ${radius} ) {\n${scanLoop( radius )}    }\n`;
    }
    body += `    else {\n${scanLoop( MAX_SCAN_RADIUS )}    }\n`;

    return "fn mapray_pc_scan( at : vec2<i32>, dims : vec2<i32>, radius : i32 ) -> MaprayPcBest\n"
         + "{\n"
         + "    var best : MaprayPcBest;\n"
         + "    best.inv_depth = 0u;\n"
         + "    best.at        = 0u;\n"
         + body
         + "    return best;\n"
         + "}";
}


/**
 * resolve の描画パイプラインの生成オプションを作る
 *
 * @param pass         - 描画先
 * @param render_state - レンダーステート
 */
export function resolveOption( pass:         RenderPass,
                               render_state: RenderState ): RenderPipeline.Option
{
    return RenderPipeline.describe( {
        label: "point_cloud_resolve",
        wgsl: {
            vertex:   resolve_vs_wgsl,
            fragment: PointCloudComputeConstants.wgsl() + scanWgsl() + "\n\n" + resolve_fs_wgsl,
        },
        vertex_buffers:     [],
        bind_group_layouts: [ RESOLVE_BINDINGS, RESOLVE_RASTER_BINDINGS ],
        render_state,
        pass,
    } );
}



// ---- 前フレームの画面バッファをリプロジェクションする 2 パス ----
// マテリアルのバリアントに依らない固定のディスクリプタ。
// 色と形の判定は前フレームの色パスで済んでいるので、深度だけを再計算し色はそのままコピーする。


/** リプロジェクションパスの uniform。箱に依らずフレームに 1 つ */
export const REPROJECT_UNIFORMS = new UniformBufferFormat( [
    // 前フレームの原点を基準とする位置を、現在のフレームのクリップ空間へ変換する行列。
    // 精度を保つため、現在の `gocs_to_clip` と前フレームの原点への平行移動を CPU 上で倍精度で合成する。
    new UniformFormat( "u_prev_to_clip",   UniformBufferFormat.UniformType.MAT4 ),
    // 前フレーム原点 − 今フレーム原点。位置を今フレーム原点基準へ書き直すのに使う
    new UniformFormat( "u_frame_shift",    UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_viewport_size",  UniformBufferFormat.UniformType.VEC2 ),
    // 今フレームの番号。フレーム番号の表の値と違うスロットの複製は、元の箱が描かれなくなったので捨てる
    new UniformFormat( "u_frame",          UniformBufferFormat.UniformType.UINT ),
] );


/** リプロジェクションパスの uniform のバインディング */
export const REPROJECT_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_reproject", binding: 0, format: REPROJECT_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true,
      visibility: BindGroupLayout.Visibility.COMPUTE },
] );


/**
 * リプロジェクションパスが読み書きするバッファのバインディング
 *
 * 書く側は箱の compute と同じ実体。読む側と書く側は毎フレーム {@link PointCloudComputeRaster.swap} で入れ替わる。
 */
export const REPROJECT_RASTER_BINDINGS = new BindGroupLayout( 1, [
    { name: "u_inv_depth_read", binding: 0, kind: BindGroupLayout.Kind.STORAGE_BUFFER,
      storage: BindGroupLayout.StorageAccess.READ_ONLY,
      visibility: BindGroupLayout.Visibility.COMPUTE, wgsl_type: "array<u32>" },
    { name: "u_color_read", binding: 1, kind: BindGroupLayout.Kind.STORAGE_BUFFER,
      storage: BindGroupLayout.StorageAccess.READ_ONLY,
      visibility: BindGroupLayout.Visibility.COMPUTE, wgsl_type: "array<u32>" },
    { name: "u_position_read", binding: 2, kind: BindGroupLayout.Kind.STORAGE_BUFFER,
      storage: BindGroupLayout.StorageAccess.READ_ONLY,
      visibility: BindGroupLayout.Visibility.COMPUTE, wgsl_type: "array<f32>" },
    { name: "u_inv_depth_write", binding: 3, kind: BindGroupLayout.Kind.STORAGE_BUFFER,
      storage: BindGroupLayout.StorageAccess.READ_WRITE,
      visibility: BindGroupLayout.Visibility.COMPUTE, wgsl_type: "array<atomic<u32>>" },
    { name: "u_color_write", binding: 4, kind: BindGroupLayout.Kind.STORAGE_BUFFER,
      storage: BindGroupLayout.StorageAccess.READ_WRITE,
      visibility: BindGroupLayout.Visibility.COMPUTE, wgsl_type: "array<atomic<u32>>" },
    { name: "u_position_write", binding: 5, kind: BindGroupLayout.Kind.STORAGE_BUFFER,
      storage: BindGroupLayout.StorageAccess.READ_WRITE,
      visibility: BindGroupLayout.Visibility.COMPUTE, wgsl_type: "array<f32>" },
    { name: "u_tile_size", binding: 6, kind: BindGroupLayout.Kind.STORAGE_BUFFER,
      storage: BindGroupLayout.StorageAccess.READ_WRITE,
      visibility: BindGroupLayout.Visibility.COMPUTE, wgsl_type: "array<atomic<u32>>" },
    { name: "u_slot_alive", binding: 7, kind: BindGroupLayout.Kind.STORAGE_BUFFER,
      storage: BindGroupLayout.StorageAccess.READ_ONLY,
      visibility: BindGroupLayout.Visibility.COMPUTE, wgsl_type: "array<u32>" },
] );


/**
 * リプロジェクション 1 ピクセル分の判定 (WGSL)
 *
 * `mapray_pc_project` (マテリアル側) と同じ式で書く側のピクセル・タイル・リバース Z を求める。
 */
const REPROJECT_WGSL = `
struct MaprayPcReprojectHit {
    ok        : bool,
    at        : u32,
    tile      : u32,
    inv_depth : u32,
    frame_pos : vec3<f32>,
    slot      : u32,
};

fn mapray_pc_pixel_count() -> u32
{
    return u32( u_reproject.u_viewport_size.x ) * u32( u_reproject.u_viewport_size.y );
}

fn mapray_pc_reproject( k : u32 ) -> MaprayPcReprojectHit
{
    var hit : MaprayPcReprojectHit;
    hit.ok = false;

    // 元の箱のセルがこのフレームに描かれていない複製は捨てる (LOD で置き換わった箱や
    // 描くセルが減った箱の点が残らないように)。タグは スロット × 8 + セル
    let tag  = u32( u_position_read[k * 4u + 3u] );
    let slot = tag >> 3u;
    if ( u_slot_alive[slot * 2u] != u_reproject.u_frame ) { return hit; }
    if ( ( ( u_slot_alive[slot * 2u + 1u] >> ( tag & 7u ) ) & 1u ) == 0u ) { return hit; }
    hit.slot = tag;

    let pos = vec3<f32>( u_position_read[k * 4u], u_position_read[k * 4u + 1u],
                         u_position_read[k * 4u + 2u] );

    let clip = u_reproject.u_prev_to_clip * vec4<f32>( pos, 1.0 );
    if ( clip.w <= 0.0 ) { return hit; }

    let ndc = vec3<f32>( clip.x, clip.y, ( clip.z + clip.w ) * 0.5 ) / clip.w;
    if ( ndc.z < 0.0 || ndc.z > 1.0 ) { return hit; }

    let win  = vec2<f32>( ( ndc.x * 0.5 + 0.5 ) * u_reproject.u_viewport_size.x,
                          ( 0.5 - ndc.y * 0.5 ) * u_reproject.u_viewport_size.y );
    let cell = vec2<i32>( i32( floor( win.x ) ), i32( floor( win.y ) ) );
    let dims = vec2<i32>( i32( u_reproject.u_viewport_size.x ), i32( u_reproject.u_viewport_size.y ) );
    if ( cell.x < 0 || cell.x >= dims.x || cell.y < 0 || cell.y >= dims.y ) { return hit; }

    let tiles = ( dims + vec2<i32>( MAPRAY_PC_TILE - 1 ) ) / MAPRAY_PC_TILE;

    hit.at        = u32( cell.y * dims.x + cell.x );
    hit.tile      = u32( ( cell.y / MAPRAY_PC_TILE ) * tiles.x + cell.x / MAPRAY_PC_TILE );
    // 同じ深度なら今フレームの点を優先し、点の色や大きさが前フレームのまま残るのを防ぐ。
    // 残りの順位は引き継ぐ。0 は遠クリップ面でも空を表す値として空ける。
    let tie = max( 1u, u_inv_depth_read[k] & 0x7Fu );
    hit.inv_depth = ( mapray_pc_reverse_depth( ndc.z ) << 8u ) | tie;
    hit.frame_pos = pos + u_reproject.u_frame_shift;
    hit.ok        = true;
    return hit;
}
`;


/** リプロジェクション・深度パスの本体 (WGSL)。ピクセル 1 つに 1 スレッド。x 方向のワークグループ数の上限 (65535) を超える画面は y 方向へ折り返す */
const REPROJECT_DEPTH_MAIN = `
@compute @workgroup_size(${WORKGROUP_SIZE})
fn main_depth( @builtin(global_invocation_id) gid : vec3<u32>, @builtin(num_workgroups) groups : vec3<u32> )
{
    let k = gid.y * groups.x * ${WORKGROUP_SIZE}u + gid.x;
    if ( k >= mapray_pc_pixel_count() ) { return; }
    if ( u_inv_depth_read[k] == 0u ) { return; }
    let hit = mapray_pc_reproject( k );
    if ( !hit.ok ) { return; }
    if ( atomicMax( &u_inv_depth_write[hit.at], hit.inv_depth ) == 0u ) {
        atomicStore( &u_color_write[hit.at * 2u + 1u], 0u );
    }
}
`;


/**
 * リプロジェクション・色パスの本体 (WGSL)
 *
 * 深度が一致し、書く側のピクセルを確保できた点だけが色を書く。大きさ (`attr` の下位 7 bit) は色のワードの上位 16 bit にある
 * ({@link PointCloudComputeRaster.encodeAttributes})。箱の色パスと同じ規則で `u_tile_size` を更新する。
 */
const REPROJECT_COLOR_MAIN = `
@compute @workgroup_size(${WORKGROUP_SIZE})
fn main_color( @builtin(global_invocation_id) gid : vec3<u32>, @builtin(num_workgroups) groups : vec3<u32> )
{
    let k = gid.y * groups.x * ${WORKGROUP_SIZE}u + gid.x;
    if ( k >= mapray_pc_pixel_count() ) { return; }
    if ( u_inv_depth_read[k] == 0u ) { return; }
    let hit = mapray_pc_reproject( k );
    if ( !hit.ok ) { return; }
    if ( atomicLoad( &u_inv_depth_write[hit.at] ) != hit.inv_depth ) { return; }

    let color_word = hit.at * 2u;
    if ( atomicMax( &u_color_write[color_word + 1u], 1u ) != 0u ) { return; }
    let color1 = u_color_read[k * 2u + 1u];
    atomicStore( &u_color_write[color_word], u_color_read[k * 2u] );
    atomicStore( &u_color_write[color_word + 1u], color1 );
    atomicMax( &u_tile_size[hit.tile], ( color1 >> 16u ) & 0x7Fu );

    u_position_write[hit.at * 4u]      = hit.frame_pos.x;
    u_position_write[hit.at * 4u + 1u] = hit.frame_pos.y;
    u_position_write[hit.at * 4u + 2u] = hit.frame_pos.z;
    u_position_write[hit.at * 4u + 3u] = f32( hit.slot );
}
`;


/**
 * リプロジェクションパスのディスクリプタを作る
 *
 * @param entry_point - 深度パスか色パスか
 */
function reprojectOptionOf( entry_point: "main_depth" | "main_color" ): ComputePipeline.Option
{
    const body = ( entry_point === "main_depth" ) ? REPROJECT_DEPTH_MAIN : REPROJECT_COLOR_MAIN;
    return ComputePipeline.describe( {
        label:              "point_cloud_reproject",
        compute:            PointCloudComputeConstants.wgsl() + REPROJECT_WGSL + "\n" + body,
        bind_group_layouts: [ REPROJECT_BINDINGS, REPROJECT_RASTER_BINDINGS ],
        entry_point,
    } );
}

// ディスクリプタはシェーダ全文を含み、毎フレーム組むとキーの組み立てがコストになるので 1 度だけ組む
export const REPROJECT_DEPTH_OPTION = reprojectOptionOf( "main_depth" );
export const REPROJECT_COLOR_OPTION = reprojectOptionOf( "main_color" );


} // namespace PointCloudComputePipeline


export default PointCloudComputePipeline;
