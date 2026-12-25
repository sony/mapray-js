/**
 * Gaussian splat の compute と描画のディスクリプタ (WebGPU 専用)
 *
 * 1 フレームの流れ: 前処理 (splat ごと) → 間接実行の引数 → 基数ソート (4 bit × RADIX_PASSES 回) → 描画 → シーンへの重ね合わせ (シーンの描画だけ)。
 *
 * @internal
 */

import BindGroupLayout from "../gpu/BindGroupLayout";
import ComputePipeline from "../gpu/ComputePipeline";
import RenderPass from "../gpu/RenderPass";
import RenderPipeline from "../gpu/RenderPipeline";
import RenderState from "../gpu/RenderState";
import TextureFormat from "../gpu/TextureFormat";
import UniformBufferFormat, { UniformFormat } from "../gpu/UniformBufferFormat";
import { vec3Last } from "../AtmosphereUniforms";
import ReceiverLighting from "../ReceiverLighting";
import { SHARED_BLOCK_ENTRIES } from "../StageBlocks";

import preprocess_wgsl from "../shader/wgsl/splat_preprocess.comp.wgsl";
import args_wgsl from "../shader/wgsl/splat_args.comp.wgsl";
import histogram_wgsl from "../shader/wgsl/splat_sort_histogram.comp.wgsl";
import scan_wgsl from "../shader/wgsl/splat_sort_scan.comp.wgsl";
import scatter_wgsl from "../shader/wgsl/splat_sort_scatter.comp.wgsl";
import splat_vs_wgsl from "../shader/wgsl/splat.vert.wgsl";
import splat_fs_wgsl from "../shader/wgsl/splat.frag.wgsl";
import composite_vs_wgsl from "../shader/wgsl/snapshot.vert.wgsl";
import composite_fs_wgsl from "../shader/wgsl/splat_composite.frag.wgsl";
import depth_resolve_fs_wgsl from "../shader/wgsl/splat_depth_resolve.frag.wgsl";
import depth_change_wgsl from "../shader/wgsl/splat_depth_change.comp.wgsl";
import gate_wgsl from "../shader/wgsl/splat_gate.comp.wgsl";
import clear_fs_wgsl from "../shader/wgsl/splat_clear.frag.wgsl";


namespace SplatPipeline {


/** compute の 1 ワークグループのスレッド数 */
export const WORKGROUP_SIZE = 256;

/** 前処理が splat 1 個に書く u32 の数 */
export const PROJECTED_WORDS = 8;

/**
 * ソートの鍵のビット数
 *
 * 鍵は near から far までの距離の対数を等分する。near/far の比が 1e9 でも、隣の鍵の距離の比は 1 + 1.3e-6 程度に収まる。
 * 20 bit では、遠景で距離がごく近い大きな splat どうしが同じ鍵になり、重なる順が入れ替わる。
 * 24 bit より細かくしても、前処理の f32 の log2 の精度で頭打ちになる。
 */
export const KEY_BITS = 24;

/** ソートの 1 回で並べる鍵のビット数 */
export const RADIX_BITS = 4;

/** 鍵を並べ終えるまでのソートの回数 */
export const RADIX_PASSES = Math.ceil( KEY_BITS / RADIX_BITS );

/** 並べ終えた値が入る組。回ごとに 2 組の間を行き来し、鍵の組 0 から始まる */
export const SORTED_SET = RADIX_PASSES % 2;

/**
 * 1 フレームに描ける splat の上限
 *
 * ソートのディスパッチはブロック数をそのままワークグループ数にするので、`maxComputeWorkgroupsPerDimension` の既定値 65535 で決まる。
 */
export const MAX_DRAW_COUNT = 65535 * WORKGROUP_SIZE;

const STORAGE = BindGroupLayout.Kind.STORAGE_BUFFER;
const READ    = BindGroupLayout.StorageAccess.READ_ONLY;
const WRITE   = BindGroupLayout.StorageAccess.READ_WRITE;
const COMPUTE = BindGroupLayout.Visibility.COMPUTE;

/** 前処理の、オブジェクトごとの uniform */
export const PREPROCESS_UNIFORMS = new UniformBufferFormat( vec3Last( [
    new UniformFormat( "u_object_to_clip", UniformBufferFormat.UniformType.MAT4 ),
    // 大気の光とかすみを求める位置 (GOCS)。f32 では地球規模の並進の精度が数十 cm になるが、大気には十分
    new UniformFormat( "u_object_to_gocs", UniformBufferFormat.UniformType.MAT4 ),
    // 視点の位置 (splat の位置の座標系)。SH を評価する視線方向に使う
    new UniformFormat( "u_camera_local",   UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_viewport",       UniformBufferFormat.UniformType.VEC2 ),
    // 描く splat の数 (チャンクの表で描く数の合計)
    new UniformFormat( "u_splat_count",    UniformBufferFormat.UniformType.UINT ),
    new UniformFormat( "u_chunk_count",    UniformBufferFormat.UniformType.UINT ),
    new UniformFormat( "u_capacity",       UniformBufferFormat.UniformType.UINT ),
    new UniformFormat( "u_sh_degree",      UniformBufferFormat.UniformType.UINT ),
    new UniformFormat( "u_sh_words",       UniformBufferFormat.UniformType.UINT ),
    new UniformFormat( "u_antialiased",    UniformBufferFormat.UniformType.UINT ),
    // 色が線形か。偽なら表示用の sRGB の符号化をした値
    new UniformFormat( "u_linear_color",   UniformBufferFormat.UniformType.UINT ),
    new UniformFormat( "u_opacity_scale",  UniformBufferFormat.UniformType.FLOAT ),
    // 点として描くときの点の直径 [px]。0 なら splat として描く
    new UniformFormat( "u_point_size_px",  UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_max_radius_px",  UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_min_contribution", UniformBufferFormat.UniformType.FLOAT ),
    // 切り抜きのボックス (splat の位置の座標系)。切り抜かないときは無限に広い箱
    new UniformFormat( "u_clip_min",       UniformBufferFormat.UniformType.VEC3 ),
    new UniformFormat( "u_clip_max",       UniformBufferFormat.UniformType.VEC3 ),
    // ピックのときデータの RID。0 なら色を書く
    new UniformFormat( "u_rid",            UniformBufferFormat.UniformType.UINT ),
    // 大気の掛け方
    new UniformFormat( "u_lighting",       UniformBufferFormat.UniformType.UINT ),
    // ソートの鍵 = clamp( ( u_key_log_far - log2( クリップの w ) ) × u_key_scale, 0, u_key_max )
    new UniformFormat( "u_key_log_far",    UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_key_scale",      UniformBufferFormat.UniformType.FLOAT ),
    new UniformFormat( "u_key_max",        UniformBufferFormat.UniformType.FLOAT ),
] ) );

export const PREPROCESS_UNIFORM_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_pre", binding: 0, format: PREPROCESS_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true, visibility: COMPUTE },
    { ...SHARED_BLOCK_ENTRIES.atmosphere, visibility: COMPUTE },
    { ...SHARED_BLOCK_ENTRIES.ldr_output, visibility: COMPUTE },
] );

/** 遠景のかすみの LUT。フレーム共有のテクスチャのグループ */
export const PREPROCESS_FRAME_BINDINGS = new BindGroupLayout( 2, ReceiverLighting.frameEntries(
    { shadow: false, punctual: false, sky_view: false }, 0, COMPUTE ) );

export const PREPROCESS_BINDINGS = new BindGroupLayout( 1, [
    { name: "u_splats",    binding: 0, kind: STORAGE, storage: READ,  visibility: COMPUTE, wgsl_type: "array<u32>" },
    { name: "u_sh",        binding: 1, kind: STORAGE, storage: READ,  visibility: COMPUTE, wgsl_type: "array<u32>" },
    { name: "u_projected", binding: 2, kind: STORAGE, storage: WRITE, visibility: COMPUTE, wgsl_type: "array<vec4<u32>>" },
    { name: "u_keys",      binding: 3, kind: STORAGE, storage: WRITE, visibility: COMPUTE, wgsl_type: "array<u32>" },
    { name: "u_counter",   binding: 4, kind: STORAGE, storage: WRITE, visibility: COMPUTE, wgsl_type: "array<atomic<u32>>" },
    // 描くチャンクごとに (それより前のチャンクで描く数の合計, チャンクの最初の splat の番号)
    { name: "u_chunks",    binding: 5, kind: STORAGE, storage: READ,  visibility: COMPUTE, wgsl_type: "array<u32>" },
] );

export const PREPROCESS_OPTION = ComputePipeline.describe( {
    label:              "splat_preprocess",
    compute:            preprocess_wgsl,
    bind_group_layouts: [ PREPROCESS_UNIFORM_BINDINGS, PREPROCESS_BINDINGS, PREPROCESS_FRAME_BINDINGS ],
} );

export const ARGS_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "u_capacity", UniformBufferFormat.UniformType.UINT ),
] );

export const ARGS_UNIFORM_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_info", binding: 0, format: ARGS_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true, visibility: COMPUTE },
] );

export const ARGS_BINDINGS = new BindGroupLayout( 1, [
    { name: "u_counter", binding: 0, kind: STORAGE, storage: WRITE, visibility: COMPUTE, wgsl_type: "array<u32>" },
    { name: "u_args",    binding: 1, kind: STORAGE, storage: WRITE, visibility: COMPUTE, wgsl_type: "array<u32>" },
] );

export const ARGS_OPTION = ComputePipeline.describe( {
    label:              "splat_args",
    compute:            args_wgsl,
    bind_group_layouts: [ ARGS_UNIFORM_BINDINGS, ARGS_BINDINGS ],
} );

/** ソートの 1 回ごとの uniform */
export const SORT_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "u_shift", UniformBufferFormat.UniformType.UINT ),
    new UniformFormat( "u_first", UniformBufferFormat.UniformType.UINT ),
    new UniformFormat( "u_last",  UniformBufferFormat.UniformType.UINT ),
] );

export const SORT_UNIFORM_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_sort", binding: 0, format: SORT_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true, visibility: COMPUTE },
] );

export const HISTOGRAM_BINDINGS = new BindGroupLayout( 1, [
    { name: "u_keys_in", binding: 0, kind: STORAGE, storage: READ,  visibility: COMPUTE, wgsl_type: "array<u32>" },
    { name: "u_counter", binding: 1, kind: STORAGE, storage: READ,  visibility: COMPUTE, wgsl_type: "array<u32>" },
    { name: "u_hist",    binding: 2, kind: STORAGE, storage: WRITE, visibility: COMPUTE, wgsl_type: "array<u32>" },
] );

export const HISTOGRAM_OPTION = ComputePipeline.describe( {
    label:              "splat_sort_histogram",
    compute:            histogram_wgsl,
    bind_group_layouts: [ SORT_UNIFORM_BINDINGS, HISTOGRAM_BINDINGS ],
} );

export const SCATTER_BINDINGS = new BindGroupLayout( 1, [
    { name: "u_keys_in",    binding: 0, kind: STORAGE, storage: READ,  visibility: COMPUTE, wgsl_type: "array<u32>" },
    { name: "u_values_in",  binding: 1, kind: STORAGE, storage: READ,  visibility: COMPUTE, wgsl_type: "array<u32>" },
    { name: "u_keys_out",   binding: 2, kind: STORAGE, storage: WRITE, visibility: COMPUTE, wgsl_type: "array<u32>" },
    { name: "u_values_out", binding: 3, kind: STORAGE, storage: WRITE, visibility: COMPUTE, wgsl_type: "array<u32>" },
    { name: "u_hist",       binding: 4, kind: STORAGE, storage: READ,  visibility: COMPUTE, wgsl_type: "array<u32>" },
    { name: "u_counter",    binding: 5, kind: STORAGE, storage: READ,  visibility: COMPUTE, wgsl_type: "array<u32>" },
] );

export const SCATTER_OPTION = ComputePipeline.describe( {
    label:              "splat_sort_scatter",
    compute:            scatter_wgsl,
    bind_group_layouts: [ SORT_UNIFORM_BINDINGS, SCATTER_BINDINGS ],
} );

/** 累積和の段ごとの uniform */
export const SCAN_UNIFORMS = new UniformBufferFormat( [
    new UniformFormat( "u_level", UniformBufferFormat.UniformType.UINT ),
] );

export const SCAN_UNIFORM_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_scan", binding: 0, format: SCAN_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true, visibility: COMPUTE },
] );

export const SCAN_BINDINGS = new BindGroupLayout( 1, [
    { name: "u_counter", binding: 0, kind: STORAGE, storage: READ,  visibility: COMPUTE, wgsl_type: "array<u32>" },
    { name: "u_data",    binding: 1, kind: STORAGE, storage: WRITE, visibility: COMPUTE, wgsl_type: "array<u32>" },
    { name: "u_sums",    binding: 2, kind: STORAGE, storage: WRITE, visibility: COMPUTE, wgsl_type: "array<u32>" },
] );


function scanOptionOf( entry_point: "scan_local" | "scan_add" ): ComputePipeline.Option
{
    return ComputePipeline.describe( {
        label:              "splat_sort_scan",
        compute:            scan_wgsl,
        bind_group_layouts: [ SCAN_UNIFORM_BINDINGS, SCAN_BINDINGS ],
        entry_point,
    } );
}

export const SCAN_LOCAL_OPTION = scanOptionOf( "scan_local" );
export const SCAN_ADD_OPTION   = scanOptionOf( "scan_add" );

export const DRAW_UNIFORMS = new UniformBufferFormat( [
    // ビュー → クリップの射影の z と w の行 (z の係数, 定数, w の z の係数, 定数)。前処理が書いた w から深度を求める。
    // w からビューの z を戻すので、透視投影 (w の z の係数が 0 でない) が前提
    new UniformFormat( "u_projection", UniformBufferFormat.UniformType.VEC4 ),
    // 描画先の 1 画素あたりの NDC の幅と高さ
    new UniformFormat( "u_to_ndc",     UniformBufferFormat.UniformType.VEC2 ),
] );

export const DRAW_UNIFORM_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true, visibility: BindGroupLayout.Visibility.BOTH },
] );

export const DRAW_BINDINGS = new BindGroupLayout( 1, [
    { name: "u_projected", binding: 0, kind: STORAGE, storage: READ,
      visibility: BindGroupLayout.Visibility.VERTEX, wgsl_type: "array<vec4<u32>>" },
    { name: "u_order",     binding: 1, kind: STORAGE, storage: READ,
      visibility: BindGroupLayout.Visibility.VERTEX, wgsl_type: "array<u32>" },
] );

/**
 * シーンの深度を splat の描画先へ写せず、シーンへ直接描くときのレンダーステート
 *
 * 後ろから乗算済みアルファで重ねる。深度は地表や建物に隠れるかを見るだけで書かない。
 * 描画先のアルファ (a の成分) は変えない (ページとの合成に使われるため)。
 */
export const DRAW_STATE = new RenderState( {
    blend:       RenderState.PREMULTIPLIED_BLEND,
    depth_test:  true,
    depth_write: false,
    depth_func:  RenderState.CompareFunc.LESS_EQUAL,
    cull:        RenderState.CullMode.NONE,
} );

/**
 * splat の描画先へ描くときのレンダーステート
 *
 * 描画先は透明で消してあり、後でシーンへ重ねる。重ねるときに後ろのシーンをどれだけ残すかを知るため、不透明度も重ねる。
 */
export const OFFSCREEN_DRAW_STATE = new RenderState( {
    blend: {
        src_color: RenderState.BlendFactor.ONE,
        dst_color: RenderState.BlendFactor.ONE_MINUS_SRC_ALPHA,
        src_alpha: RenderState.BlendFactor.ONE,
        dst_alpha: RenderState.BlendFactor.ONE_MINUS_SRC_ALPHA,
    },
    depth_test:  true,
    depth_write: false,
    depth_func:  RenderState.CompareFunc.LESS_EQUAL,
    cull:        RenderState.CullMode.NONE,
} );

/**
 * ピックの描画のレンダーステート
 *
 * 並べずに描くので、深度を書いて最も手前の splat を残す。
 */
export const PICK_STATE = new RenderState( {
    blend:       null,
    depth_test:  true,
    depth_write: true,
    depth_func:  RenderState.CompareFunc.LESS_EQUAL,
    cull:        RenderState.CullMode.NONE,
} );


export interface DrawVariant {
    /** ピック (RID と深度を書く) か */
    readonly rid: boolean;
    /** 深度を書くための距離を 2 枚目の描画先 ({@link DEPTH_ACCUM_FORMAT}) へ重ねるか */
    readonly depth_accum: boolean;
}

export const SCENE_VARIANT:       DrawVariant = Object.freeze( { rid: false, depth_accum: false } );
export const PICK_VARIANT:        DrawVariant = Object.freeze( { rid: true,  depth_accum: false } );
export const SCENE_DEPTH_VARIANT: DrawVariant = Object.freeze( { rid: false, depth_accum: true } );

/** 深度を書くための距離を重ねる描画先のフォーマット。f16 で足りる (距離の相対誤差が 1/2000 程度) */
export const DEPTH_ACCUM_FORMAT = TextureFormat.Format.RGBA16F;


/**
 * 描画のディスクリプタを作る
 *
 * @param pass         - 描画先
 * @param render_state - レンダーステート
 * @param variant      - バリアント
 */
export function drawOption( pass: RenderPass, render_state: RenderState, variant: DrawVariant ): RenderPipeline.Option
{
    return RenderPipeline.describe( {
        label: variant.rid ? "splat_rid" : variant.depth_accum ? "splat_depth_accum" : "splat",
        wgsl: {
            vertex:   splat_vs_wgsl,
            fragment: splat_fs_wgsl,
        },
        defines: variant.rid ? { SPLAT_RID: "1" } : variant.depth_accum ? { SPLAT_DEPTH_ACCUM: "1" } : {},
        draw_mode: RenderPipeline.DrawMode.TRIANGLE_STRIP,
        vertex_buffers:     [],
        bind_group_layouts: [ DRAW_UNIFORM_BINDINGS, DRAW_BINDINGS ],
        render_state,
        pass,
    } );
}


/** splat の描画先の色を、シーンへ重ねる描画のバインディング。グループ 0 は {@link DEPTH_RESOLVE_UNIFORM_BINDINGS} */
export const COMPOSITE_BINDINGS = new BindGroupLayout( 1, [
    { name: "u_splat_color", binding: 0, kind: BindGroupLayout.Kind.TEXTURE,
      visibility: BindGroupLayout.Visibility.FRAGMENT, texture: BindGroupLayout.TextureKind.UNFILTERABLE_FLOAT_2D },
    { name: "u_splat_depth", binding: 1, kind: BindGroupLayout.Kind.TEXTURE,
      visibility: BindGroupLayout.Visibility.FRAGMENT, texture: BindGroupLayout.TextureKind.UNFILTERABLE_FLOAT_2D },
    // splat の描画先へ写した、画素の中で最も奥のシーンの深度
    { name: "u_scene_depth", binding: 2, kind: BindGroupLayout.Kind.TEXTURE,
      visibility: BindGroupLayout.Visibility.FRAGMENT, texture: BindGroupLayout.TextureKind.DEPTH_2D },
] );

/** 重ね合わせのレンダーステート */
export const COMPOSITE_STATE = new RenderState( {
    blend:       RenderState.PREMULTIPLIED_BLEND,
    depth_test:  true,
    depth_write: false,
    depth_func:  RenderState.CompareFunc.LESS_EQUAL,
    cull:        RenderState.CullMode.NONE,
} );

export const COMPOSITE_VARIANT = Object.freeze( {} );


/**
 * 重ね合わせのディスクリプタを作る
 *
 * @param pass         - シーンの描画先
 * @param render_state - レンダーステート
 */
export function compositeOption( pass: RenderPass, render_state: RenderState ): RenderPipeline.Option
{
    return RenderPipeline.describe( {
        label: "splat_composite",
        wgsl: {
            vertex:   composite_vs_wgsl,
            fragment: composite_fs_wgsl,
        },
        vertex_buffers:     [],
        bind_group_layouts: [ DEPTH_RESOLVE_UNIFORM_BINDINGS, COMPOSITE_BINDINGS ],
        render_state,
        pass,
    } );
}


export const DEPTH_RESOLVE_UNIFORMS = new UniformBufferFormat( [
    // ビュー → クリップの射影の z と w の行 (z の係数, 定数, w の z の係数, 定数)。
    // w からビューの z を戻すので、透視投影 (w の z の係数が 0 でない) が前提
    new UniformFormat( "u_projection", UniformBufferFormat.UniformType.VEC4 ),
    // 深度を書く、splat の重なりの不透明度の下限
    new UniformFormat( "u_threshold",  UniformBufferFormat.UniformType.FLOAT ),
] );

export const DEPTH_RESOLVE_UNIFORM_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_resolve", binding: 0, format: DEPTH_RESOLVE_UNIFORMS,
      kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true, visibility: BindGroupLayout.Visibility.FRAGMENT },
] );

export const DEPTH_RESOLVE_BINDINGS = new BindGroupLayout( 1, [
    { name: "u_splat_depth", binding: 0, kind: BindGroupLayout.Kind.TEXTURE,
      visibility: BindGroupLayout.Visibility.FRAGMENT, texture: BindGroupLayout.TextureKind.UNFILTERABLE_FLOAT_2D },
] );

/** 深度を書く描画のレンダーステート。シーンの深度より奥なら書かない */
export const DEPTH_RESOLVE_STATE = new RenderState( {
    blend:       null,
    color_write: false,
    depth_test:  true,
    depth_write: true,
    depth_func:  RenderState.CompareFunc.LESS_EQUAL,
    cull:        RenderState.CullMode.NONE,
} );

export const DEPTH_RESOLVE_VARIANT = Object.freeze( {} );


/**
 * 深度を書く描画のディスクリプタを作る
 *
 * @param pass         - シーンの描画先
 * @param render_state - レンダーステート
 */
export function depthResolveOption( pass: RenderPass, render_state: RenderState ): RenderPipeline.Option
{
    return RenderPipeline.describe( {
        label: "splat_depth_resolve",
        wgsl: {
            vertex:   composite_vs_wgsl,
            fragment: depth_resolve_fs_wgsl,
        },
        vertex_buffers:     [],
        bind_group_layouts: [ DEPTH_RESOLVE_UNIFORM_BINDINGS, DEPTH_RESOLVE_BINDINGS ],
        render_state,
        pass,
    } );
}


export const DEPTH_CHANGE_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_depth",      binding: 0, kind: BindGroupLayout.Kind.TEXTURE, visibility: COMPUTE,
      texture: BindGroupLayout.TextureKind.DEPTH_2D },
    { name: "u_last_depth", binding: 1, kind: STORAGE, storage: WRITE, visibility: COMPUTE, wgsl_type: "array<f32>" },
    { name: "u_changed",    binding: 2, kind: STORAGE, storage: WRITE, visibility: COMPUTE, wgsl_type: "array<atomic<u32>>" },
] );


export const DEPTH_CHANGE_OPTION = ComputePipeline.describe( {
    label:              "splat_depth_change",
    compute:            depth_change_wgsl,
    bind_group_layouts: [ DEPTH_CHANGE_BINDINGS ],
} );


/** {@link DEPTH_CHANGE_OPTION} のワークグループの一辺 */
export const DEPTH_CHANGE_TILE = 8;


export const GATE_BINDINGS = new BindGroupLayout( 0, [
    { name: "u_changed", binding: 0, kind: STORAGE, storage: WRITE, visibility: COMPUTE, wgsl_type: "array<u32>" },
    { name: "u_args",    binding: 1, kind: STORAGE, storage: READ,  visibility: COMPUTE, wgsl_type: "array<u32>" },
    { name: "u_gated",   binding: 2, kind: STORAGE, storage: WRITE, visibility: COMPUTE, wgsl_type: "array<u32>" },
] );


function gateOptionOf( entry_point: "gate" | "force" ): ComputePipeline.Option
{
    return ComputePipeline.describe( {
        label:              "splat_gate",
        compute:            gate_wgsl,
        bind_group_layouts: [ GATE_BINDINGS ],
        entry_point,
    } );
}

/** 深度が変わったときだけ描き直す */
export const GATE_OPTION  = gateOptionOf( "gate" );
/** 必ず描き直す */
export const FORCE_OPTION = gateOptionOf( "force" );


/** splat の描画先を消す描画のレンダーステート */
export const CLEAR_STATE = new RenderState( {
    blend:       null,
    depth_test:  false,
    depth_write: false,
    cull:        RenderState.CullMode.NONE,
} );

export const CLEAR_VARIANT = Object.freeze( {} );


/**
 * splat の描画先を消す描画のディスクリプタを作る
 *
 * @param pass         - splat を描くパス
 * @param render_state - レンダーステート
 */
export function clearOption( pass: RenderPass, render_state: RenderState ): RenderPipeline.Option
{
    return RenderPipeline.describe( {
        label: "splat_clear",
        wgsl: {
            vertex:   composite_vs_wgsl,
            fragment: clear_fs_wgsl,
        },
        vertex_buffers:     [],
        bind_group_layouts: [],
        render_state,
        pass,
    } );
}


/**
 * 累積和の段ごとの長さ
 *
 * 段 0 の長さは 16 × ブロック数で、段ごとに 256 分の 1 になる。256 以下になった段で終わる。
 *
 * @param capacity - ソートする数の上限
 */
export function scanLevels( capacity: number ): number[]
{
    const lengths: number[] = [];
    let length = ( 1 << RADIX_BITS ) * Math.ceil( capacity / WORKGROUP_SIZE );
    lengths.push( length );
    while ( length > WORKGROUP_SIZE ) {
        length = Math.ceil( length / WORKGROUP_SIZE );
        lengths.push( length );
    }
    return lengths;
}


} // namespace SplatPipeline


export default SplatPipeline;
