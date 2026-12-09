import Viewer from "./Viewer";
import Material, { registerBuiltinMaterial } from "./Material";
import RenderStage from "./RenderStage";
import GeoMath, { Vector3, Matrix } from "./GeoMath";
import PointCloud from "./PointCloud";
import * as AtmosphereLighting from "./AtmosphereLighting";
import StageUniforms from "./StageUniforms";
import { AtmosphereLightingMode } from "./AtmosphereLighting";
import PointCloudPipeline from "./PointCloudPipeline";
import PointCloudComputeConstants from "./PointCloudComputeConstants";
import PointCloudComputePipeline from "./PointCloudComputePipeline";
import type ComputePipeline from "./gpu/ComputePipeline";
import Device from "./gpu/Device";
import { MaprayError, LogCode } from "./MaprayError";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";
import type RenderPass from "./gpu/RenderPass";
import type RenderPipeline from "./gpu/RenderPipeline";
import type RenderState from "./gpu/RenderState";
import atmosphere_ground_glsl from "./shader/common/atmosphere_ground.glsl";
import ldr_output_glsl from "./shader/LdrOutputGlsl";

// フックの宣言の `#include` は、四角形と compute のディスクリプタ (describe) の前処理が解く
const ldr_output_wgsl = '#include "common/ldr_output.wgsl"\n';
const atmosphere_ground_wgsl = '#include "common/atmosphere_ground.wgsl"\n';
import Text from "./util/Text";


/**
 * 点群マテリアル
 *
 * このクラスの継承と、サブクラス向けの拡張インタフェース (`@experimental` を付けたメンバ) は実験的な API である。
 * 将来 {@link mapray.MaterialHook} に置き換えられる予定であり、互換性を保たずに変更・削除されることがある。
 * WebGPU では、継承したマテリアルと、実行時に追加する頂点バッファ ({@link mapray.PointCloud.Box.registerFloatVertexBuffer} ほか) は使えない
 * ({@link mapray.Viewer.Option.backend})。
 */
class PointCloudMaterial extends Material {

    /**
     * 点群のマテリアルの継承に使う ({@link PointCloudMaterial})。
     * @experimental
     */
    protected readonly _local_to_clip: Matrix;

    /** `u_viewport_size` と `u_rid` を書く先。描画ごとに配列を作らない */
    private readonly _viewport_size = [ 0, 0 ];
    private readonly _rid = [ 0, 0, 0, 0 ];

    private readonly _options: PointCloudMaterial.Option;

    /** {@link updatePointCloudMaterial} が選んだシェーダのバリアントの id (GL を直接呼ぶ描画で uniform を送るプログラム) */
    private _current_shader_id: string | null = null;

    /** バリアントごとの合成結果。`updatePointCloudMaterial` が埋める */
    private readonly _sources = new Map<string, PointCloudMaterial.Sources>();

    /** 直前に `updatePointCloudMaterial` が選んだ合成結果 */
    private _current_sources: PointCloudMaterial.Sources | null = null;

    /** GL を直接呼ぶ描画で、ステージごとのブロックの値を最後に送った値の表。パスの先頭で `null` に戻す */
    private _sent_stage_values: StageUniforms | null = null;

    /** {@link _sent_stage_values} を送ったプログラム。GL を直接呼ぶ描画の uniform はプログラム単位の状態 */
    private _sent_program: WebGLProgram | null = null;

    /**
     * この箱を GL を直接呼ぶ描画で描くか
     *
     * 継承したマテリアルのフックと名前で送る uniform、実行時に足された uniform / 頂点属性は、
     * マテリアル自身の GLSL プログラムにしか届かない。箱の追加頂点バッファもディスクリプタのスロット 0 には入らない
     */
    private _draws_immediately: boolean = false;

    /** {@link populateShaderHooks} が覚える点の形。{@link _keepAlwaysTrue} が読む */
    private _wgsl_shape: PointCloud.PointShapeType | null = null;


    /**
     * @param viewer  所有者である Viewer
     * @param options オプション
     */
    constructor( viewer: Viewer, options: PointCloudMaterial.Option )
    {
        super( viewer.glenv );
        this._options = options;
        this._local_to_clip = GeoMath.createMatrixf();
    }


    /**
     * 描画対象の点群に本マテリアルが設定された直後に呼ばれます。
     * @internal
     */
    async _attach( point_cloud: PointCloud ): Promise<void>
    {
        if ( this._options.on_attach ) {
            try {
                await this._options.on_attach( point_cloud );
            }
            catch ( error ) {
                point_cloud.log( new MaprayError( LogCode.CALLBACK_ERROR,
                    "on_attach of the point cloud material threw an exception: " + MaprayError.stringOf( error ), { feature: "on_attach" } ) );
                return;
            }
        }
        await this._validateParameters( point_cloud );
    }


    /**
     * 描画対象の点群から本マテリアルが解除される直前に呼ばれます。
     * @internal
     */
    async _detach( point_cloud: PointCloud ): Promise<void>
    {
        if ( this._options.on_detach ) {
            await this._options.on_detach( point_cloud );
        }
    }


    /**
     * 登録済みの頂点属性が点群データ側に存在するかを検証します。
     */
    private async _validateParameters( point_cloud: PointCloud ): Promise<void>
    {
        await point_cloud.provider.init();
        const metadata = point_cloud.provider.getMetadata();

        ENTRIES: for ( const [name, parameter] of this.parameters.entries() ) {
            if ( parameter instanceof Material.VertexAttribute ) {
                if ( !metadata ) {
                    console.error( `Error: PointCloud data doesn't have metadata: ${parameter.name} is required by the renderer.` );
                    break ENTRIES;
                }
                for ( const metadataEntry of metadata.entries ) {
                    if ( parameter.name === metadataEntry.name ) {
                        if ( metadataEntry.type !== "float32" || parameter.type !== "float" ) {
                            console.error( `Error: ${parameter.name} was found. But type didn't match. ${metadataEntry.type} - ${parameter.type}` );
                            break;
                        }
                        continue ENTRIES;
                    }
                }
                console.error( `Error: ${parameter.name} couldn't be found in the PointCloud data.` );
            }
        }
    }


    /**
     * 点群のマテリアルの継承に使う ({@link PointCloudMaterial})。
     * @experimental
     */
    updatePointCloudMaterial( stage: RenderStage, box: PointCloud.Box ): void
    {
        const id = this.getShaderId( stage, box );

        this._draws_immediately = !this.is_builtin || this.parameters.size > 0 || box.has_extra_vertex_buffers;

        // 合成結果はバリアントごとに 1 回だけ作る
        let sources = this._sources.get( id );
        if ( sources === undefined ) {
            const shader_hooks = this.populateShaderHooks( stage, box );
            sources = {
                variant:   PointCloudMaterial._variantOf( stage, box ),
                vertex:    { glsl: this.createShader( "vertex_shader", shader_hooks ),
                             wgsl: this.createWgslShader( "vertex_shader", shader_hooks ) },
                fragment:  { glsl: this.createShader( "fragment_shader", shader_hooks ),
                             wgsl: this.createWgslShader( "fragment_shader", shader_hooks ) },
            };
            // compute ラスタは同じフックから組む。テンプレートだけが違う
            if ( this.glenv.device.features.has( Device.Feature.COMPUTE ) && !sources.variant.rid
                 && PointCloudComputePipeline.acceptsShape( box.owner.getPointShape() ) ) {
                sources.compute = {
                    depth: PointCloudComputePipeline.option( sources.variant,
                        this.createWgslShader( "compute_depth_shader", shader_hooks ) ),
                    color: PointCloudComputePipeline.option( sources.variant,
                        this.createWgslShader( "compute_color_shader", shader_hooks ) ),
                };
            }
            this._sources.set( id, sources );
        }

        this._current_shader_id = id;
        this._current_sources = sources;
    }


    /**
     * GL を直接呼んで描く直前に、{@link updatePointCloudMaterial} が選んだバリアントのプログラムへ切り替える
     *
     * `_draws_immediately` は箱ごとに決まるので、同じバリアントでもディスクリプタで描いた箱の後に GL を直接呼んで描く箱が来る。
     * プログラムは、そのバリアントを最初に GL を直接呼んで描くときに作る。
     *
     * @internal
     */
    useImmediateShader(): void
    {
        const id = this._current_shader_id;
        const sources = this._current_sources;
        // `updatePointCloudMaterial` を上書きして自分で `useShader` を呼ぶ継承したマテリアルは、そのプログラムのまま描く
        if ( id === null || sources === null ) return;
        if ( !this.isShaderAvailable( id ) ) {
            this.registerShader( id, sources.vertex.glsl, sources.fragment.glsl );
        }
        this.useShader( id );
    }


    /** ディスクリプタへ渡すバリアント。`getShaderId` と同じ軸を持つ */
    private static _variantOf( stage: RenderStage, box: PointCloud.Box ): PointCloudPipeline.Variant
    {
        const lighting = PointCloudMaterial._effectiveLightingMode( stage, box );
        return {
            rid:       stage.getRenderTarget() === RenderStage.RenderTarget.RID,
            shape:     box.owner.getPointShape() as 0 | 1 | 2 | 3,
            lighting:  lighting === AtmosphereLightingMode.PHYSICAL ? "ATMOSPHERE_PHYSICAL"
                     : lighting === AtmosphereLightingMode.SIMPLE   ? "ATMOSPHERE_SIMPLE"
                     :                                               "ATMOSPHERE_OFF",
            quantized: box.is_quantized,
        };
    }


    /** @internal */
    override get draw_uniforms(): UniformBufferFormat { return PointCloudPipeline.DRAW_UNIFORMS; }


    /**
     * バリアントはボックスごとの描画先、点の形、大気ライティングの組み合わせで決まる。
     * 既定のマテリアル自身をキーにすると、全ボックスで最初のボックスのディスクリプタが使われる。
     *
     * @internal
     */
    override get pipeline_variant(): object
    {
        // 追加の頂点バッファは箱ごとに違い、持つ箱はディスクリプタを持たない
        return this._draws_immediately ? NO_DESCRIPTION : ( this._current_sources ?? NO_DESCRIPTION );
    }


    /**
     * フックから組んだソースをディスクリプタへ渡す。まだ組んでいなければ `null`
     *
     * バリアントは箱と描画先で変わるので、`updatePointCloudMaterial` が直前に
     * 覚えたものを使う。
     *
     * @internal
     */
    protected override describePipeline( pass:         RenderPass,
                             render_state: RenderState ): RenderPipeline.Option | null
    {
        const sources = this._current_sources;
        if ( sources === null ) return null;

        // ディスクリプタのプログラムとスロット 0 に届かないものがあるので、ディスクリプタを持たないことにして GL を直接呼ぶ描画へ落とす
        if ( this._draws_immediately ) return null;

        return PointCloudPipeline.option( pass, render_state, sources.variant, {
            vertex:   sources.vertex,
            fragment: sources.fragment,
        } );
    }


    /**
     * 点群のマテリアルの継承に使う ({@link PointCloudMaterial})。
     * @experimental
     */
    getShaderId( stage: RenderStage, box: PointCloud.Box ): string
    {
        const is_scene = stage.getRenderTarget() === RenderStage.RenderTarget.SCENE;
        let id = "";
        id += stage.getRenderTarget() === RenderStage.RenderTarget.RID ? "RID" : "SCENE";
        id += "-" + box.owner.getPointShape();
        // 実効ライティングモードを id に含め、モード別にシェーダ variant を分離キャッシュする。
        id += "-" + PointCloudMaterial._effectiveLightingMode( stage, box );
        id += box.owner.getDebugPlugin()?._getShaderIdSuffix( is_scene ) ?? "";
        // 量子化フォーマットによって、コンピュートシェーダでの頂点データの読み方とクアッド描画の頂点レイアウトが変わる。
        if ( box.is_quantized ) id += "-Q";
        return id;
    }


    /**
     * box の点群に設定された実効ライティングモードを解決する。
     * 点群は実法線を持たない (has_normal=false) ので INHERIT/AUTO は SIMPLE に解決される。
     * 明示指定の PHYSICAL は天頂方向の擬似法線で動作するため降格させない。
     */
    private static _effectiveLightingMode( stage: RenderStage, box: PointCloud.Box ): AtmosphereLightingMode
    {
        return AtmosphereLighting.resolveEffectiveMode(
            box.owner.atmosphere_lighting_mode, false, stage.viewer, { pseudo_normal: true } );
    }


    /**
     * GL を直接呼ぶ描画で、ステージごとの uniform ブロックの値と LUT を、次の {@link setParameters} で送り直させる。
     *
     * LUT のテクスチャユニットへの bind はプログラム単位ではなく GL 全体の状態で、
     * 同じ stage でも点群パスは複数回走りうる (structure FBO パスと本パス)。
     * その間に地表・B3D が同じユニットを別のテクスチャで上書きするため、
     * パスの先頭で必ず捨てる。呼ぶのは `RenderStage._draw_point_cloud` の
     * box ループの直前。
     *
     * @internal
     */
    invalidateFrameParameters(): void
    {
        this._sent_stage_values = null;
    }


    /**
     * 点群のマテリアルの継承に使う ({@link PointCloudMaterial})。
     * @experimental
     */
    setParameters( stage: RenderStage, box: PointCloud.Box ): void
    {
        this.sendUniform( DRAW, U_POINT_SIZE, 10 );
        this.sendUniform( DRAW, U_DEBUG, -1.0 );
        // GLSL の実装には無い。WGSL は点を四角形へ展開するのに画面の大きさが要る
        const viewport = this._viewport_size;
        viewport[0] = stage.width;
        viewport[1] = stage.height;
        this.sendUniform( DRAW, U_VIEWPORT_SIZE, viewport );
        if ( stage.getRenderTarget() === RenderStage.RenderTarget.SCENE ) {
            // 頂点属性の値を GOCS へ戻す基準点とスケール (量子化フォーマットは [0,1] → 箱の範囲)
            this.sendUniform( DRAW, U_GOCS_CENTER, box.vertex_origin );
            this.sendUniform( DRAW, U_VERTEX_SCALE, box.vertex_scale );

            // 記録中はエンコーダがステージごとのブロックとフレームのグループをバインドする
            if ( !this.is_recording ) this._sendStageValues( stage );
        }
    }


    /**
     * WebGL を直接呼び出す描画で、ステージ共通の uniform を名前で送り、LUT をバインドする。
     * パスの開始後、プログラムの変更後、またはステージや `ldr_output` の変更後に更新する。
     * ステージはフレームごとに変わるため、プログラムが同じでも太陽の方向とカメラの位置を更新する必要がある。
     */
    private _sendStageValues( stage: RenderStage ): void
    {
        const values  = stage.stage_uniforms;
        const program = this._program;
        if ( this._sent_stage_values === values && this._sent_program === program ) return;
        this._sent_stage_values = values;
        this._sent_program      = program;
        for ( const entry of StageUniforms.entriesOf( PointCloudPipeline.DRAW_BINDINGS ) ) {
            const block = values.blockOf( entry );
            this.sendPackedUniforms( entry.format, block.f32, block.i32, block.values );
        }
        stage.frame_textures.bindImmediate( this.glenv.device, this, PointCloudPipeline.IMAGE_BINDINGS, PointCloudMaterial.IMAGE_UNITS );
    }

    /**
     * 頂点ステージの入出力 (WGSL)
     *
     * `v_gocs_position` は大気ライティングだけが使う。使わないバリアントでも構造体に
     * 置いておく — WGSL は使われない出力を許すので、バリアントごとに構造体を分けない
     */
    private static readonly _WGSL_VERTEX_IO = `
struct PointCloudVertex {
    @builtin(position) position   : vec4<f32>,
    @location(0)       color      : vec3<f32>,
    @location(1)       coord      : vec2<f32>,   // gl_PointCoord 相当
    @location(2)       visibility : f32,
    @location(3)       gocs       : vec3<f32>,
};
`;

    /**
     * 頂点ステージの本体 (WGSL)
     *
     * フックが `mapray_pc_clip` / `mapray_pc_point_size` / `mapray_pc_color` /
     * `mapray_pc_visibility` / `mapray_pc_gocs` を提供する。
     */
    private static readonly _WGSL_VERTEX_MAIN = `
let clip = mapray_pc_clip( a_position );
let size = mapray_pc_point_size( clip );
let sprite = mapray_point_sprite( vi, clip, size, u_draw.u_viewport_size );

var out : PointCloudVertex;
out.position   = sprite.position;
out.coord      = sprite.coord;
out.color      = mapray_pc_color( a_color );
out.visibility = mapray_pc_visibility();
out.gocs       = mapray_pc_gocs( a_position );
return out;
`;

    /**
     * 後処理の既定 (WGSL)
     *
     * 大気ライティングのフックがここを `override` する。フックが無いバリアント (RID など) では恒等。
     * 関数名の重複は `addFunc` が拒むので、テンプレートが 1 回定義してフック側は上書きする。
     */
    private static readonly _WGSL_POST_DEFAULT =
        `fn mapray_pc_post( in : PointCloudVertex, color : vec4<f32> ) -> vec4<f32> {
             return color;
         }`;

    /** フラグメントステージの入出力 (WGSL)。頂点ステージと同じ構造体を受ける */
    private static readonly _WGSL_FRAGMENT_IO = `
struct PointCloudVertex {
    @builtin(position) position   : vec4<f32>,
    @location(0)       color      : vec3<f32>,
    @location(1)       coord      : vec2<f32>,
    @location(2)       visibility : f32,
    @location(3)       gocs       : vec3<f32>,
};
`;

    /**
     * フラグメントステージの本体 (WGSL)
     *
     * フックが `mapray_pc_keep` (形と可視性の判定) と `mapray_pc_shade` を提供する。判定が常に真になる
     * バリアントでは `discard` を書かない — フラグメントステージに `discard` が 1 つでも在ると early-Z が切れ、隠れた点まで塗る。
     */
    private static _wgslFragmentMain( keep_always: boolean ): string
    {
        const keep = keep_always ? "" : "if ( !mapray_pc_keep( in ) ) { discard; }\n";
        return `
${keep}return mapray_pc_post( in, mapray_pc_shade( in ) );
`;
    }

    /**
     * compute ステージのテンプレート (WGSL)
     *
     * フラグメントステージと同じ `PointCloudVertex` を使うが、compute では入出力の属性を付けない。
     * フックの `mapray_pc_shade` / `mapray_pc_post` をそのまま呼ぶため、名前と並びはフラグメントステージと揃える。
     */
    private static readonly _WGSL_COMPUTE_IO = `
struct PointCloudVertex {
    position   : vec4<f32>,
    color      : vec3<f32>,
    coord      : vec2<f32>,
    visibility : f32,
    gocs       : vec3<f32>,
};

struct MaprayPcHit {
    ok        : bool,
    at        : u32,
    tile      : u32,
    inv_depth : u32,
    attr      : u32,
    // フレーム原点 (カメラ位置) から見た位置。ピクセルごとの位置バッファに書き、次フレームのリプロジェクションが読む
    frame_pos : vec3<f32>,
    vertex    : PointCloudVertex,
};

// 量子化とタイルの定数。resolve とリプロジェクションが同じ値で読む
${PointCloudComputeConstants.wgsl()}`;

    /**
     * 点の大きさと中心の小数部を色のワードの上位 16 bit へ詰める (WGSL)
     *
     * resolve が「その点が自分のピクセルを覆うか」を決めるのに要る。
     */
    private static readonly _WGSL_COMPUTE_PACK_ATTR = `
fn mapray_pc_pack_attr( size_px : f32, frac : vec2<f32> ) -> u32 {
    let s  = min( u32( round( size_px * MAPRAY_PC_SIZE_STEP ) ), 127u );
    // 小数部はバケットの番号で持ち、resolve はバケットの中央で読む (誤差が片側に寄らない)
    let fx = min( u32( floor( frac.x * MAPRAY_PC_FRAC_STEP ) ), 15u );
    let fy = min( u32( floor( frac.y * MAPRAY_PC_FRAC_STEP ) ), 15u );
    return s | ( fx << 7u ) | ( fy << 11u ) | ( MAPRAY_PC_CIRCLE << 15u );
}`;

    /**
     * 深度パスとカラーパスで共有する点の投影処理 (WGSL)。
     * 投影結果が異なると最前面の点に色が書き込まれない。クアッドと同じ `mapray_pc_clip`、`mapray_pc_gocs` などのフックを使う。
     */
    private static readonly _WGSL_COMPUTE_PROJECT = `
fn mapray_pc_project( index : u32 ) -> MaprayPcHit {
    var hit : MaprayPcHit;
    hit.ok = false;

    // 点は頂点バッファをそのまま u32 の列として読む。フォーマットはディスクリプタの定数で決まる
    var a_position : vec4<f32>;
    var a_color    : vec3<f32>;
    if ( MAPRAY_PC_QUANTIZED ) {
        // packQuantizedForVertexBuffer の並び (12 byte): w0 = x | y << 16, w1 = z | 詰め物 << 16,
        // w2 = r | g << 8 | b << 16 | 強度 << 24。位置は [0,1] の正規化値 (クアッドの経路の unorm16x4 と同じ)
        let at = ( u_draw.u_first_point + index ) * 3u;
        let w0 = u_points[at];
        let w1 = u_points[at + 1u];
        let w2 = u_points[at + 2u];
        a_position = vec4<f32>( f32( w0 & 0xFFFFu ), f32( w0 >> 16u ), f32( w1 & 0xFFFFu ), 65535.0 ) / 65535.0;
        a_color    = vec3<f32>( f32( w2 & 0xFFu ), f32( ( w2 >> 8u ) & 0xFFu ), f32( ( w2 >> 16u ) & 0xFFu ) ) / 255.0;
    }
    else {
        // raw (24 byte): f32 の位置 3 + 色 3
        let at = ( u_draw.u_first_point + index ) * 6u;
        a_position = vec4<f32>( bitcast<f32>( u_points[at] ), bitcast<f32>( u_points[at + 1u] ),
                                bitcast<f32>( u_points[at + 2u] ), 1.0 );
        a_color    = vec3<f32>( bitcast<f32>( u_points[at + 3u] ), bitcast<f32>( u_points[at + 4u] ),
                                bitcast<f32>( u_points[at + 5u] ) );
    }

    // 箱ごとの u_frame_delta (頂点座標の基準点 − フレーム原点、CPU の f64 で求める) を足し、リプロジェクションと
    // 同じ f32 の式で変換するので複製と深度が一致する。量子化フォーマットは u_vertex_scale (箱の一辺) で
    // [0,1] を [m] へ戻す。raw フォーマットの u_vertex_scale は 1
    let frame_pos = a_position.xyz * u_draw.u_vertex_scale + u_draw.u_frame_delta;
    let clip = u_draw.u_frame_to_clip * vec4<f32>( frame_pos, 1.0 );
    if ( clip.w <= 0.0 ) { return hit; }

    let visibility = mapray_pc_visibility();
    if ( visibility < 0.9 ) { return hit; }

    let size = mapray_pc_point_size( clip );
    if ( size < 1.0 ) { return hit; }

    // z は WebGPU のクリップ深度 [0,1]。xy は GL 流のまま
    let ndc = vec3<f32>( clip.x, clip.y, ( clip.z + clip.w ) * 0.5 ) / clip.w;
    if ( ndc.z < 0.0 || ndc.z > 1.0 ) { return hit; }

    let win  = vec2<f32>( ( ndc.x * 0.5 + 0.5 ) * u_draw.u_viewport_size.x,
                          ( 0.5 - ndc.y * 0.5 ) * u_draw.u_viewport_size.y );
    let cell = vec2<i32>( i32( floor( win.x ) ), i32( floor( win.y ) ) );
    let dims = vec2<i32>( i32( u_draw.u_viewport_size.x ), i32( u_draw.u_viewport_size.y ) );
    if ( cell.x < 0 || cell.x >= dims.x || cell.y < 0 || cell.y >= dims.y ) { return hit; }

    let frac  = win - vec2<f32>( f32( cell.x ), f32( cell.y ) );
    let tiles = ( dims + vec2<i32>( MAPRAY_PC_TILE - 1 ) ) / MAPRAY_PC_TILE;

    hit.at        = u32( cell.y * dims.x + cell.x );
    hit.tile      = u32( ( cell.y / MAPRAY_PC_TILE ) * tiles.x + cell.x / MAPRAY_PC_TILE );
    // 切り捨てると常に手前へ寄って地表・B3D との前後がクアッドの経路とずれる。丸める。
    // 下位 8 bit は同じ深度の残る点を決める順位 (PointCloudComputeRaster.encodeInvDepth)
    let tie = 0x80u | ( ( ( u_draw.u_first_point + index ) * 2654435761u + u_draw.u_slot * 40503u ) >> 25u );
    hit.inv_depth = ( mapray_pc_reverse_depth( ndc.z ) << 8u ) | tie;
    hit.attr      = mapray_pc_pack_attr( size, frac );
    hit.frame_pos = frame_pos;

    hit.vertex.position   = vec4<f32>( f32( cell.x ) + 0.5, f32( cell.y ) + 0.5,
                                       ndc.z, 1.0 / clip.w );
    hit.vertex.color      = mapray_pc_color( a_color );
    // 中心のピクセルでクアッドの経路の gl_PointCoord に当たる値。上が 0 なので y も同じ式
    hit.vertex.coord      = ( vec2<f32>( 0.5 ) - frac + vec2<f32>( size * 0.5 ) ) / size;
    hit.vertex.visibility = visibility;
    hit.vertex.gocs       = mapray_pc_gocs( a_position );

    // 1 ピクセルしか覆わない点は形の判定をここで済ませる。resolve は小数部を 4 bit しか
    // 持たず、1px の点は判定の境界がちょうど半径に乗るので量子化で裏返る。
    // 1 ピクセルとみなすかは resolve と同じ量子化した大きさで決める (1.0〜1.0625px を resolve は 1px として読む)
    if ( f32( hit.attr & 0x7Fu ) <= MAPRAY_PC_SIZE_STEP && !mapray_pc_keep( hit.vertex ) ) { return hit; }

    hit.ok = true;
    return hit;
}`;

    /** 深度パスの本体 (WGSL)。0 が空なのでリバース Z の `atomicMax` で最も手前が残る */
    private static readonly _WGSL_COMPUTE_DEPTH_MAIN = `
let index = gid.x * u_draw.u_point_stride + u_draw.u_point_phase;
if ( index >= u_draw.u_point_count ) { return; }
let hit = mapray_pc_project( index );
if ( !hit.ok ) { return; }
// 最初に深度を書いた点だけが、そのピクセルの色の書き手を未確定 (0) に戻す。
if ( atomicMax( &u_inv_depth[hit.at], hit.inv_depth ) == 0u ) {
    atomicStore( &u_color[hit.at * 2u + 1u], 0u );
}
`;

    /**
     * 色パスの本体 (WGSL)
     *
     * 最も手前の深度と順位に並んだ点のうち、ピクセルを最初に確保した点が色と位置を書く。
     * 色は場面の描画先と同じ f16 で詰める (HDR では 1 を超える)。
     */
    private static readonly _WGSL_COMPUTE_COLOR_MAIN = `
let index = gid.x * u_draw.u_point_stride + u_draw.u_point_phase;
if ( index >= u_draw.u_point_count ) { return; }
let hit = mapray_pc_project( index );
if ( !hit.ok ) { return; }
if ( atomicLoad( &u_inv_depth[hit.at] ) != hit.inv_depth ) { return; }

// 第 2 ワードの上位には点の大きさ (非 0) が入るので、色を詰めた後も 1 より大きい。
let color_word = hit.at * 2u;
if ( atomicMax( &u_color[color_word + 1u], 1u ) != 0u ) { return; }
let color = mapray_pc_post( hit.vertex, mapray_pc_shade( hit.vertex ) );
atomicStore( &u_color[color_word], pack2x16float( color.rg ) );
atomicStore( &u_color[color_word + 1u],
             ( pack2x16float( vec2<f32>( color.b, 0.0 ) ) & 0xFFFFu ) | ( hit.attr << 16u ) );
// 色を書いた点だけが resolve に採られうる。タイルの最大サイズが resolve の走査半径になる
atomicMax( &u_tile_size[hit.tile], hit.attr & 0x7Fu );
// ピクセルごとの位置バッファ (次フレームのリプロジェクションが読む)。残る点だけが書く
u_position[hit.at * 4u]      = hit.frame_pos.x;
u_position[hit.at * 4u + 1u] = hit.frame_pos.y;
u_position[hit.at * 4u + 2u] = hit.frame_pos.z;
// タグ = スロット × 8 + この点のセル。リプロジェクションがフレーム番号の表と突き合わせる
let point_index = i32( u_draw.u_first_point + index );
var cell = 0u;
if ( point_index >= u_draw.u_cell_ends_lo.x ) { cell = cell + 1u; }
if ( point_index >= u_draw.u_cell_ends_lo.y ) { cell = cell + 1u; }
if ( point_index >= u_draw.u_cell_ends_lo.z ) { cell = cell + 1u; }
if ( point_index >= u_draw.u_cell_ends_lo.w ) { cell = cell + 1u; }
if ( point_index >= u_draw.u_cell_ends_hi.x ) { cell = cell + 1u; }
if ( point_index >= u_draw.u_cell_ends_hi.y ) { cell = cell + 1u; }
if ( point_index >= u_draw.u_cell_ends_hi.z ) { cell = cell + 1u; }
u_position[hit.at * 4u + 3u] = f32( u_draw.u_slot * 8u + min( cell, 7u ) );
`;


    /**
     * 点群のマテリアルの継承に使う ({@link PointCloudMaterial})。
     * @experimental
     */
    static readonly TEXUNIT_AERIAL_LUT: number             = 0;
    /**
     * 点群のマテリアルの継承に使う ({@link PointCloudMaterial})。
     * @experimental
     */
    static readonly TEXUNIT_TRANSMITTANCE_LUT: number      = 1;
    /**
     * 点群のマテリアルの継承に使う ({@link PointCloudMaterial})。
     * @experimental
     */
    static readonly TEXUNIT_MULTI_SCATTERING_LUT: number   = 2;

    /** GL を直接呼ぶ描画で `PointCloudPipeline.IMAGE_BINDINGS` の名前をバインドするユニット */
    private static readonly IMAGE_UNITS: ReadonlyMap<string, number> = new Map( [
        [ "u_aerial_perspective_lut", PointCloudMaterial.TEXUNIT_AERIAL_LUT ],
        [ "u_transmittance_lut",      PointCloudMaterial.TEXUNIT_TRANSMITTANCE_LUT ],
        [ "u_multi_scattering_lut",   PointCloudMaterial.TEXUNIT_MULTI_SCATTERING_LUT ],
    ] );


    /**
     * 描画位置を設定
     *
     * 点群のマテリアルの継承に使う ({@link PointCloudMaterial})。
     * @experimental
     *
     * @param center 頂点座標の基準点
     * @param scale  頂点座標に掛けるスケール
     */
    setDebugBoundsParameter( stage: RenderStage, obj_to_clip: Matrix, center: Vector3, scale: number = 1 ): boolean
    {
        mul_local_to_gocs( obj_to_clip, center, this._local_to_clip, scale );
        this.sendUniform( DRAW, U_OBJ_TO_CLIP, this._local_to_clip );
        return true;
    }


    /**
     * 点群のマテリアルの継承に使う ({@link PointCloudMaterial})。
     * @experimental
     */
    populateShaderHooks( render_stage: RenderStage, box: PointCloud.Box ): Material.ShaderHookOption[] {
        const point_cloud = box.owner;
        // フラグメントステージのテンプレートが `discard` を出すかの判定に要る。`createWgslShader` は
        // 箱を受け取らないので、直前に通るここで覚える
        this._wgsl_shape = point_cloud.getPointShape();
        const hooks: Material.ShaderHookOption[] = [];
        const isScene = render_stage.getRenderTarget() === RenderStage.RenderTarget.SCENE;
        const isRID   = render_stage.getRenderTarget() === RenderStage.RenderTarget.RID;

        if ( isScene ) {
            hooks.push({
                    name: "base-color",
                    vs_decl: (`
                        in vec3 a_color;                 // 色
                        out vec3 v_color;                // 色
                    `),
                    vs_funcs: [
                        `vec3 getColor() {
                            return a_color;
                        }`,
                    ],
                    vs_injects: {
                        main: {
                            postamble: `v_color = getColor();`,
                        },
                    },
                    fs_decl: (`
                        in vec3 v_color;                 // 色
                        out vec4 o_color;
                    `),
                    fs_funcs: [
                        `vec4 getColor() {
                            return vec4(v_color, 1.0);
                        }`,
                    ],
                    fs_injects: {
                        main: {
                            postamble: (`o_color = getColor();`),
                        },
                    },

                    // WGSL は属性と varying を `main` の引数と戻り値で運ぶので、
                    // フックはテンプレートへ値を渡す関数だけを足す
                    vs_funcs_wgsl: [
                        `fn mapray_pc_color( a_color : vec3<f32> ) -> vec3<f32> {
                             return a_color;
                         }`,
                    ],
                    fs_funcs_wgsl: [
                        `fn mapray_pc_shade( in : PointCloudVertex ) -> vec4<f32> {
                             return vec4<f32>( in.color, 1.0 );
                         }`,
                    ],
            });
        }
        else if ( isRID ) {
            hooks.push({
                    name: "rid-color",
                    fs_decl: (`
                        uniform vec4 u_rid;              // rid
                        out vec4 o_color;
                    `),
                    fs_funcs: [
                        `vec4 getRID() {
                            return u_rid;
                        }`,
                    ],
                    fs_injects: {
                        main: {
                            postamble: `o_color = getRID();`,
                        },
                    },

                    // RID は色を運ばないが、テンプレートは同じ構造体を使うので値は要る
                    vs_funcs_wgsl: [
                        `fn mapray_pc_color( a_color : vec3<f32> ) -> vec3<f32> {
                             return a_color;
                         }`,
                    ],
                    fs_funcs_wgsl: [
                        `fn mapray_pc_shade( in : PointCloudVertex ) -> vec4<f32> {
                             return u_draw.u_rid;
                         }`,
                    ],
            });
        }

        hooks.push({
                name: "visibility",
                vs_decl: `out float v_visibility;`,
                vs_funcs: [
                    `float getVisibility() {
                        return 1.0;
                    }`,
                ],
                vs_injects: {
                    main: {
                        preamble: `v_visibility = getVisibility();`
                    }
                },
                fs_decl: (`
                    in float v_visibility;
                `),
                fs_funcs: [
                    `bool getVisibility() {
                        return v_visibility == 1.0;
                    }`
                ],
                fs_injects: {
                    main: {
                        transform: ( code: string ) => (`
                            if ( getVisibility() ) {
                                ${Text.indent1(code)}
                            }
                            else {
                                discard;
                            }
                        `),
                    }
                },

                // WGSL の `discard` は文なので、GLSL のように `transform` で本体を包む形には
                // しない — テンプレートの `main` が `mapray_pc_keep` で棄却を判定する
                vs_funcs_wgsl: [
                    `fn mapray_pc_visibility() -> f32 {
                         return 1.0;
                     }`,
                ],
        });

        hooks.push({
                name: "position",
                vs_decl: (`
                    in vec4 a_position;
                    uniform mat4 u_obj_to_clip;      // モデル座標系からクリップ座標系への変換
                `),
                vs_funcs: [
                    // 量子化フォーマットでは a_position が 4 成分で束縛され w は pad になるため、
                    // w に頼らず 1.0 を与える (3 成分束縛の raw では w = 1 が補完される)。
                    `vec4 getPosition() {
                        return u_obj_to_clip * vec4( a_position.xyz, 1.0 );
                    }`,
                ],
                vs_injects: {
                    main: {
                        preamble: `gl_Position = getPosition();`,
                    },
                },

                vs_funcs_wgsl: [
                    // 量子化フォーマットでは a_position が 4 成分でバインドされ w は詰め物なので、GLSL と同じく
                    // w に頼らず 1.0 を与える
                    `fn mapray_pc_clip( a_position : vec4<f32> ) -> vec4<f32> {
                         return u_draw.u_obj_to_clip * vec4<f32>( a_position.xyz, 1.0 );
                     }`,
                    // 大気ライティングが使う。使わないバリアントでもテンプレートが呼ぶので置く
                    `fn mapray_pc_gocs( a_position : vec4<f32> ) -> vec3<f32> {
                         return a_position.xyz * u_draw.u_vertex_scale + u_draw.u_gocs_center;
                     }`,
                ],
        });

        hooks.push({
                name: "point-size",
                vs_decl: `uniform float u_point_size;      // 点描画サイズ(負の場合は[m]、正の場合は[px])`,
                vs_funcs: [
                    `float getPointSize() {
                        if ( u_point_size < 0.0 ) {
                            return -u_point_size / getPosition().w;
                        }
                        else {
                            return u_point_size;
                        }
                    }`,
                ],
                vs_injects: {
                    main: {
                        preamble: `gl_PointSize = getPointSize();`,
                    },
                },

                // WGSL に `gl_PointSize` は無い。テンプレートが四角形へ展開するので、ここは大きさ [px] を返すだけ。
                // 展開は 1 px 未満を 1 px に丸めるが上限は掛けないので、FLEXIBLE の上限
                // (`PointCloud.getPointSizeLimit`) は `PointCloudBoxRenderObject.pointSize` が `u_point_size` に入れる値で掛ける
                vs_funcs_wgsl: [
                    `fn mapray_pc_point_size( clip : vec4<f32> ) -> f32 {
                         if ( u_draw.u_point_size < 0.0 ) {
                             return -u_draw.u_point_size / clip.w;
                         }
                         return u_draw.u_point_size;
                     }`,
                ],
        });

        // Aerial Perspective / 大気ライティング hook (SCENE のみ)。実効モードで分岐:
        //   PHYSICAL: zenith 近似 N·L × T_sun + ambient + AP 合成
        //   SIMPLE  : PHYSICAL から AP 合成だけを除いたもの (軽量、明るさの尺度は同じ)
        //   OFF     : 大気を掛けず、埋め込み RGB を linear デコードして表示
        const effective = PointCloudMaterial._effectiveLightingMode( render_stage, box );
        if ( isScene && effective !== AtmosphereLightingMode.OFF ) {
            const is_simple = ( effective === AtmosphereLightingMode.SIMPLE );

            // 点群は実 normal を持たないので zenith を擬似法線にする。albedo を先に linear 化し、
            // compose_AP_linear と組で二重ガンマを回避する。
            const fs_lighting_func = `vec3 applyAtmosphereLighting( vec3 base_srgb, vec3 world_position ) {
                    vec3 base_linear = pow( base_srgb, vec3( 2.2 ) );
                    return mapray_atmosphere_physical_light( base_linear,
                                                             normalize( world_position ),
                                                             world_position );
                }`;

            // SIMPLE は AP 合成なし。PHYSICAL のみ compose_AP_linear。
            const fs_lit = is_simple
                ? `o_color = vec4( applyAtmosphereLighting( o_color.rgb, v_gocs_position ), o_color.a );`
                : `
                        vec3 lit_rgb = applyAtmosphereLighting( o_color.rgb, v_gocs_position );
                        o_color = vec4( mapray_atmosphere_compose_AP_linear( lit_rgb, v_gocs_position ), o_color.a );`;

            // u_atmosphere_active が真なら HDR パイプラインが張られている
            // (AtmosphereLighting.isAtmosphereLightingEnabled) ので、lit 経路に LDR エンコードは
            // 要らない。非 active 経路は tonemap が gamma を掛ける HDR のときだけ linear 化し、
            // LDR では pow(2.2) と pow(1/2.2) の往復を省いて sRGB をそのまま出す。
            const fs_postamble = `
                if ( u_atmosphere_active ) {
                    ${fs_lit}
                }
                else if ( !u_ldr_output ) {
                    o_color.rgb = mapray_display_to_scene( o_color.rgb, pow( o_color.rgb, vec3( 2.2 ) ), u_inv_ldr_exposure );
                }
            `;

            // GLSL の `compose_AP_linear` は `gl_FragCoord` を直接参照する。WGSL ではピクセルの座標を
            // 明示する必要があるため、`frag_coord` にテンプレートの `in.position` を渡す。
            const wgsl_lighting_func = `fn mapray_pc_light( base_srgb : vec3<f32>, world_position : vec3<f32> ) -> vec3<f32> {
                       let base_linear = pow( base_srgb, vec3<f32>( 2.2 ) );
                       return mapray_atmosphere_physical_light( base_linear,
                                                               normalize( world_position ),
                                                               world_position );
                   }`;

            const wgsl_lit = is_simple
                ? `return vec4<f32>( mapray_pc_light( color.rgb, in.gocs ), color.a );`
                : `let lit_rgb = mapray_pc_light( color.rgb, in.gocs );
                   return vec4<f32>( mapray_atmosphere_compose_AP_linear(
                       in.position.xy, lit_rgb, in.gocs ), color.a );`;

            hooks.push({
                    name: "aerial-perspective",
                    vs_decl: (`
                        uniform vec3 u_gocs_center;      // 頂点座標の基準点 (GOCS)
                        uniform float u_vertex_scale;    // 頂点属性の値に掛けるスケール (量子化フォーマットは箱の一辺)
                        out vec3 v_gocs_position;
                    `),
                    vs_injects: {
                        main: {
                            // 非量子化データでは `u_vertex_scale` が 1 でも乗算を残すと、ドライバの最適化によりピクセル値が数階調ずれる。
                            postamble: box.is_quantized
                                ? `v_gocs_position = a_position.xyz * u_vertex_scale + u_gocs_center;`
                                : `v_gocs_position = a_position.xyz + u_gocs_center;`,
                        },
                    },
                    fs_decl: (
                        // ldr_output.glsl は atmosphere_ground.glsl より前に置く (規約)。
                        // ES 3.0 では既定の `texture()` 経路で動くので MAPRAY_TEX マクロは要らない。
                        ldr_output_glsl
                        + atmosphere_ground_glsl
                        + `
                        in vec3 v_gocs_position;
                        uniform bool u_atmosphere_active;
                        `
                    ),
                    fs_funcs: [ fs_lighting_func ],
                    fs_injects: {
                        main: {
                            postamble: fs_postamble,
                        },
                    },

                    fs_decl_wgsl: ldr_output_wgsl + atmosphere_ground_wgsl,
                    fs_funcs_wgsl: [ wgsl_lighting_func ],
                    fs_injects_wgsl: {
                        mapray_pc_post: {
                            // `u_atmosphere_active` が真なら HDR パイプラインが
                            // 有効なので LDR エンコードは要らない
                            override: `if ( u_atmosphere.u_atmosphere_active != 0u ) {
                                           ${wgsl_lit}
                                       }
                                       if ( u_ldr.u_ldr_output == 0u ) {
                                           return vec4<f32>( mapray_display_to_scene(
                                               color.rgb, pow( color.rgb, vec3<f32>( 2.2 ) ),
                                               u_ldr.u_inv_ldr_exposure ), color.a );
                                       }
                                       return color;`,
                        },
                    },
            });
        }
        else if ( isScene && effective === AtmosphereLightingMode.OFF ) {
            // OFF: 大気を掛けず埋め込み RGB を表示。HDR モード (u_ldr_output=false) では
            // 最終 tonemap が gamma と露出を掛けるため、sRGB→linear デコードして露出の逆数
            // (u_inv_ldr_exposure) を掛けて書く。掛けないと露出の分だけ白飛びする。
            // LDR 直描画モード (u_ldr_output=true) は tonemap パスが無いため linear 化しない。
            hooks.push({
                    name: "off-linear-color",
                    fs_decl: ldr_output_glsl + `
                        uniform float u_inv_ldr_exposure;
                    `,
                    fs_injects: {
                        main: {
                            postamble: `
                                if ( !u_ldr_output ) {
                                    o_color.rgb = mapray_display_to_scene( o_color.rgb, pow( o_color.rgb, vec3( 2.2 ) ), u_inv_ldr_exposure );
                                }
                            `,
                        },
                    },

                    // テンプレートの `main` は `mapray_pc_shade` の戻り値をそのまま返すので、
                    // linear 化はその中で行う
                    fs_decl_wgsl: ldr_output_wgsl,
                    fs_injects_wgsl: {
                        mapray_pc_post: {
                            override: `if ( u_ldr.u_ldr_output != 0u ) {
                                           return color;
                                       }
                                       return vec4<f32>( mapray_display_to_scene(
                                           color.rgb, pow( color.rgb, vec3<f32>( 2.2 ) ),
                                           u_ldr.u_inv_ldr_exposure ), color.a );`,
                        },
                    },
            });
        }

        hooks.push({
                name: "point-cloud-basic",
                fs_injects: {
                    getVisibility: {
                        override: (
                            point_cloud.getPointShape() === PointCloud.PointShapeType.RECTANGLE ? (`
                                return v_visibility >= 0.9;
                            `):
                            point_cloud.getPointShape() === PointCloud.PointShapeType.CIRCLE ? (`
                                return v_visibility >= 0.9 && length( gl_PointCoord - 0.5 ) < 0.5;
                            `):
                            point_cloud.getPointShape() === PointCloud.PointShapeType.CIRCLE_WITH_BORDER ? (`
                                float distance = length( gl_PointCoord - 0.5 );
                                return v_visibility >= 0.9 && distance < 0.5;
                            `):
                            // point_cloud.getPointShape() === PointCloud.PointShapeType.GRADIENT_CIRCLE ?
                            (`
                                vec2 p = 2.0 * gl_PointCoord - 1.0;
                                return v_visibility >= 0.9 && length(p) < 1.0;
                            `)
                        ),
                    },

                    ...( isScene ? {
                            getColor: {
                                override: (
                                    point_cloud.getPointShape() === PointCloud.PointShapeType.RECTANGLE ? (`
                                        return vec4( v_color, 1.0 );
                                    `):
                                    point_cloud.getPointShape() === PointCloud.PointShapeType.CIRCLE ? (`
                                        return vec4( v_color, 1.0 );
                                    `):
                                    point_cloud.getPointShape() === PointCloud.PointShapeType.CIRCLE_WITH_BORDER ? (`
                                        float distance = length( gl_PointCoord - 0.5 );
                                        if ( distance > 0.45 ) {
                                            return vec4( 0, 0, 0, 1.0 );
                                        }
                                        else {
                                            return vec4( v_color, 1.0 );
                                        }
                                    `):
                                    // point_cloud.getPointShape() === PointCloud.PointShapeType.CIRCLE_WITH_BORDER ?
                                    (`
                                        vec2 p = 2.0 * gl_PointCoord - 1.0;
                                        return vec4( v_color * ( 1.0 - 0.3 * tan( ( p.x + p.y ) * 0.25 * MAPRAY_PI ) ),  1.0 );
                                    `)
                                ),
                            },
                    }:{}),
                },

                // `gl_PointCoord` はテンプレートが `in.coord` で配る。テンプレートの `main` が呼ぶのは
                // `mapray_pc_keep` / `mapray_pc_shade` なので、override ではなく置き換える
                fs_funcs_wgsl: [
                    `fn mapray_pc_keep( in : PointCloudVertex ) -> bool {
                         ${PointCloudMaterial._wgslShapeKeep( point_cloud.getPointShape() )}
                     }`,
                    ...( isScene ? [
                        `fn mapray_pc_shape_color( in : PointCloudVertex ) -> vec4<f32> {
                             ${PointCloudMaterial._wgslShapeColor( point_cloud.getPointShape() )}
                         }`,
                    ] : [] ),
                ],
                fs_injects_wgsl: isScene ? {
                    mapray_pc_shade: {
                        override: `return mapray_pc_shape_color( in );`,
                    },
                } : undefined,
        });

        // point-cloud-basic の getColor を transform するため、必ずその後ろに積む
        const debug_hooks = point_cloud.getDebugPlugin()?._getShaderHooks( isScene );
        if ( debug_hooks ) {
            hooks.push( ...debug_hooks );
        }

        return hooks;
    }


    /**
     * `mapray_pc_keep` が常に真になる形状かを返す。
     * 矩形では可視性の既定値 1.0 がしきい値 0.9 を上回るため、`discard` を省ける。
     * フックが可視性や判定を上書きする場合は `discard` を残す。
     *
     * @param shape - 点の形。まだ {@link populateShaderHooks} を通っていなければ `null`
     * @param hooks - 合成に使うフック (差し替えの有無を見る)
     */
    private static _keepAlwaysTrue( shape: PointCloud.PointShapeType | null,
                                    hooks: Material.ShaderHookOption[] ): boolean
    {
        if ( shape !== PointCloud.PointShapeType.RECTANGLE ) return false;
        return !hooks.some( hook => hook.vs_injects_wgsl?.mapray_pc_visibility !== undefined
                                 || hook.fs_injects_wgsl?.mapray_pc_keep       !== undefined );
    }


    /** 点の形ごとの discard の判定 (WGSL) */
    private static _wgslShapeKeep( shape: PointCloud.PointShapeType ): string
    {
        switch ( shape ) {
        case PointCloud.PointShapeType.RECTANGLE:
            return `return in.visibility >= 0.9;`;
        case PointCloud.PointShapeType.CIRCLE:
        case PointCloud.PointShapeType.CIRCLE_WITH_BORDER:
            return `return in.visibility >= 0.9 && length( in.coord - 0.5 ) < 0.5;`;
        default:   // GRADIENT_CIRCLE
            return `let p = 2.0 * in.coord - 1.0;
                    return in.visibility >= 0.9 && length( p ) < 1.0;`;
        }
    }


    /** 点の形ごとの色 (WGSL) */
    private static _wgslShapeColor( shape: PointCloud.PointShapeType ): string
    {
        switch ( shape ) {
        case PointCloud.PointShapeType.RECTANGLE:
        case PointCloud.PointShapeType.CIRCLE:
            return `return vec4<f32>( in.color, 1.0 );`;
        case PointCloud.PointShapeType.CIRCLE_WITH_BORDER:
            return `if ( length( in.coord - 0.5 ) > 0.45 ) {
                        return vec4<f32>( 0.0, 0.0, 0.0, 1.0 );
                    }
                    return vec4<f32>( in.color, 1.0 );`;
        default:   // GRADIENT_CIRCLE
            return `let p = 2.0 * in.coord - 1.0;
                    return vec4<f32>( in.color * ( 1.0 - 0.3 * tan( ( p.x + p.y ) * 0.25 * MAPRAY_PI ) ), 1.0 );`;
        }
    }


    // @ToDo: Redundant
    /**
     * 点群のマテリアルの継承に使う ({@link PointCloudMaterial})。
     * @experimental
     */
    protected createShader( shader_type: "vertex_shader" | "fragment_shader", shader_hooks: Material.ShaderHookOption[] ): string {
        const shader = new Material.ShaderSourceBuilder();

        const main = Material.Func.fromOption([ "void main", [], `` ]);
        shader.addFunc( main, { defInfo: "core" } );

        shader.addHooks( shader_hooks, shader_type );

        const header = ["#version 300 es"];
        if ( shader_type === "fragment_shader" ) {
          header.push("precision highp float;");
        }
        return header.join("\n") + "\n\n" + shader.createSource();
    }


    /**
     * フックから WGSL を組み立てる
     *
     * 入出力のテンプレートはマテリアルが持ち、フックは関数と文だけを足す。WGSL は属性と varying を `main` の引数と
     * 戻り値で受け渡すので、フックの宣言では表せない。`gl_PointSize` が無いので点は四角形へ展開する
     * (`common/point_sprite.wgsl`。1 点 = 1 インスタンス・4 頂点)。
     *
     * @param shader_type  - ステージ
     * @param shader_hooks - フック
     *
     * @internal
     */
    protected createWgslShader( shader_type: PointCloudMaterial.WgslStage,
                                shader_hooks: Material.ShaderHookOption[] ): string
    {
        const shader = new Material.ShaderSourceBuilder( Device.ShaderLanguage.WGSL );

        if ( shader_type === "compute_depth_shader" || shader_type === "compute_color_shader" ) {
            return PointCloudMaterial._composeCompute( shader, shader_type, shader_hooks );
        }

        if ( shader_type === "vertex_shader" ) {
            shader.addDeclaration( PointCloudMaterial._WGSL_VERTEX_IO, { defInfo: "core" } );
            shader.addFunc( new Material.Func(
                "PointCloudVertex", "main",
                [ "@builtin(vertex_index) vi : u32",
                  "@location(0) a_position : vec4<f32>",
                  "@location(1) a_color : vec3<f32>" ],
                PointCloudMaterial._WGSL_VERTEX_MAIN,
                Device.ShaderLanguage.WGSL, "@vertex" ),
                { defInfo: "core" } );
        }
        else {
            shader.addDeclaration( PointCloudMaterial._WGSL_FRAGMENT_IO, { defInfo: "core" } );
            shader.addFunc( Material.Func.fromOption(
                PointCloudMaterial._WGSL_POST_DEFAULT, Device.ShaderLanguage.WGSL ),
                { defInfo: "core" } );
            shader.addFunc( new Material.Func(
                "@location(0) vec4<f32>", "main", [ "in : PointCloudVertex" ],
                PointCloudMaterial._wgslFragmentMain(
                    PointCloudMaterial._keepAlwaysTrue( this._wgsl_shape, shader_hooks ) ),
                Device.ShaderLanguage.WGSL, "@fragment" ),
                { defInfo: "core" } );
        }

        shader.addHooks( shader_hooks, shader_type );
        return shader.createSource();
    }


    /**
     * compute ラスタの 1 本を組み立てる
     *
     * 両方とも同じフックを積む。テンプレートが `mapray_pc_keep` で点を落とすので、
     * 深度パスと色パスが同じ判定を持たなければならない。
     *
     * @param shader       - 組み立て先
     * @param shader_type  - 深度パスか色パスか
     * @param shader_hooks - フック
     */
    private static _composeCompute( shader:       Material.ShaderSourceBuilder,
                                    shader_type:  "compute_depth_shader" | "compute_color_shader",
                                    shader_hooks: Material.ShaderHookOption[] ): string
    {
        const color = ( shader_type === "compute_color_shader" );

        shader.addDeclaration( PointCloudMaterial._WGSL_COMPUTE_IO, { defInfo: "core" } );
        shader.addFunc( Material.Func.fromOption(
            PointCloudMaterial._WGSL_COMPUTE_PACK_ATTR, Device.ShaderLanguage.WGSL ),
            { defInfo: "core" } );
        shader.addFunc( Material.Func.fromOption(
            PointCloudMaterial._WGSL_COMPUTE_PROJECT, Device.ShaderLanguage.WGSL ),
            { defInfo: "core" } );

        shader.addFunc( Material.Func.fromOption(
            PointCloudMaterial._WGSL_POST_DEFAULT, Device.ShaderLanguage.WGSL ),
            { defInfo: "core" } );

        shader.addFunc( new Material.Func(
            "", "main", [ "@builtin(global_invocation_id) gid : vec3<u32>" ],
            color ? PointCloudMaterial._WGSL_COMPUTE_COLOR_MAIN
                  : PointCloudMaterial._WGSL_COMPUTE_DEPTH_MAIN,
            Device.ShaderLanguage.WGSL,
            `@compute @workgroup_size(${PointCloudComputePipeline.WORKGROUP_SIZE})` ),
            { defInfo: "core" } );

        shader.addHooks( shader_hooks, "vertex_shader" );
        // 深度パスもフラグメントステージのフックを積む。`mapray_pc_keep` で点を落とすかを
        // 2 つのパスが同じに決めないと、色を書く点が深度に居ないことになる
        shader.addHooks( shader_hooks, "fragment_shader" );

        return shader.createSource();
    }


    /**
     * compute ラスタのディスクリプタ
     *
     * 組めていない (WebGL2・RID・compute が受け持たない点の形) ときと、GL を直接呼ぶ描画で描く箱では `null`。
     *
     * @internal
     */
    computePipelineOptions(): PointCloudMaterial.ComputeOptions | null
    {
        const sources = this._current_sources;
        if ( sources === null || this._draws_immediately ) return null;
        return sources.compute ?? null;
    }


    /**
     * 点の大きさを設定
     *
     * 点群のマテリアルの継承に使う ({@link PointCloudMaterial})。
     * @experimental
     * @param val 設定する値
     */
    setPointSize( val: number ) {
        this.sendUniform( DRAW, U_POINT_SIZE, val );
    }


    /**
     * デバッグ値を設定 (点の細かさのヒートマップ。負で無効)
     *
     * デバッグプラグイン (`PointCloudDebugPlugin._beforeDrawPoints`) が描画ごとに送る
     * @param val 設定する値
     * @internal
     */
    setDebug( val: number ) {
        this.sendUniform( DRAW, U_DEBUG, val );
    }


    /**
     * RIDを設定する
     *
     * 点群のマテリアルの継承に使う ({@link PointCloudMaterial})。
     * @experimental
     * @param id render id (RID)
     */
    setRenderId( id: number ) {
        const rid = this._rid;
        rid[0] = ( id >> 12 & 0xF ) / 0xF;
        rid[1] = ( id >>  8 & 0xF ) / 0xF;
        rid[2] = ( id >>  4 & 0xF ) / 0xF;
        rid[3] = ( id       & 0xF ) / 0xF;
        this.sendUniform( DRAW, U_RID, rid );
    }


}



namespace PointCloudMaterial {

/**
 * バリアントごとの合成結果
 *
 * GLSL は GL を直接呼ぶ描画とパイプラインの両方が読む。WGSL はパイプラインだけが読む。
 *
 * @internal
 */
export interface Sources {
    variant:  PointCloudPipeline.Variant;
    vertex:   { glsl: string, wgsl: string };
    fragment: { glsl: string, wgsl: string };

    /** compute ラスタのディスクリプタ。WebGPU で、かつ compute が受け持つ形のときだけ組む */
    compute?: ComputeOptions;
}


/** {@link PointCloudMaterial.computePipelineOptions} が返すもの @internal */
export interface ComputeOptions {

    /** 深度を `atomicMax` で決めるパス */
    depth: ComputePipeline.Option;

    /** 勝った点が色を書くパス */
    color: ComputePipeline.Option;

}




/** {@link PointCloudMaterial.createWgslShader} が組み立てるステージ @internal */
export type WgslStage = "vertex_shader" | "fragment_shader"
                      | "compute_depth_shader" | "compute_color_shader";


/**
 * 点群のマテリアルの継承に使う ({@link PointCloudMaterial})。
 * @experimental
 */
export interface Option {
    point_shape_type?: PointCloud.PointShapeType;
    on_attach?: ( point_cloud: PointCloud ) => void;
    on_detach?: ( point_cloud: PointCloud ) => void;
}



} // namespace PointCloudMaterial



/**
 * Box 中心を原点とするローカル座標系からの変換行列を合成する
 * @internal
 */
export const mul_local_to_gocs = ( mat: Matrix, center: Vector3, dst: Matrix, scale: number = 1 ) => {
    const
        m00 = mat[ 0], m01 = mat[ 4], m02 = mat[ 8], m03 = mat[12],
        m10 = mat[ 1], m11 = mat[ 5], m12 = mat[ 9], m13 = mat[13],
        m20 = mat[ 2], m21 = mat[ 6], m22 = mat[10], m23 = mat[14],
        m30 = mat[ 3], m31 = mat[ 7], m32 = mat[11], m33 = mat[15];

    const
        t03 = center[0],
        t13 = center[1],
        t23 = center[2];

    dst[ 0] = m00 * scale;
    dst[ 1] = m10 * scale;
    dst[ 2] = m20 * scale;
    dst[ 3] = m30 * scale;

    dst[ 4] = m01 * scale;
    dst[ 5] = m11 * scale;
    dst[ 6] = m21 * scale;
    dst[ 7] = m31 * scale;

    dst[ 8] = m02 * scale;
    dst[ 9] = m12 * scale;
    dst[10] = m22 * scale;
    dst[11] = m32 * scale;

    dst[12] = m00*t03 + m01*t13 + m02*t23 + m03;
    dst[13] = m10*t03 + m11*t13 + m12*t23 + m13;
    dst[14] = m20*t03 + m21*t13 + m22*t23 + m23;
    dst[15] = m30*t03 + m31*t13 + m32*t23 + m33;

    return dst;
}



/** ディスクリプタを持たない箱のバリアント ({@link PointCloudMaterial.pipeline_variant})。どの描画先でもディスクリプタは `null` */
const NO_DESCRIPTION = Object.freeze( {} );


// 点のまとまりごとに書くメンバー。描画ごとに名前でルックアップしないよう、位置を 1 度だけ取得しておく
const DRAW = PointCloudPipeline.DRAW_UNIFORMS;
const U_POINT_SIZE    = DRAW.require( "u_point_size" );
const U_DEBUG         = DRAW.require( "u_debug" );
const U_VIEWPORT_SIZE = DRAW.require( "u_viewport_size" );
const U_GOCS_CENTER   = DRAW.require( "u_gocs_center" );
const U_VERTEX_SCALE  = DRAW.require( "u_vertex_scale" );
const U_OBJ_TO_CLIP   = DRAW.require( "u_obj_to_clip" );
const U_RID           = DRAW.require( "u_rid" );



export default PointCloudMaterial;


registerBuiltinMaterial( PointCloudMaterial );
