/// <reference types="@webgpu/types" preserve="true" />
import type { Matrix, Vector3, Vector4 } from "./GeoMath";
import { Enum, type EnumType } from "./util/type";


/**
 * アプリケーション独自の WebGPU のコンピュート処理と描画をシーンに追加するレイヤー。
 *
 * {@link Viewer.addGpuLayer} で登録する。WebGPU では、各フレームで地表・B3D・3D Tiles・点群の後に、
 * エンティティの前でレイヤーを描画する。{@link pickable} が真のレイヤーは {@link Viewer.pick} の呼び出しでも描画する。
 * WebGL2 での登録、カテゴリーによる非表示、ピックからの除外は {@link Viewer.addGpuLayer}、
 * {@link Viewer.setVisibility}、{@link Viewer.PickOption.exclude_category} を参照。
 *
 * レイヤーごとに、登録順に {@link onCompute}、続いてそのレイヤー専用のレンダーパスで {@link onDraw} を呼び、
 * そのレイヤーのコマンドだけを 1 回の `queue.submit` で GPU に渡す。レンダーパスは既存のカラー・深度・ステンシルを読み込む。
 * 深度は地表・B3D・点群と共有する。先のレイヤーの描画は、後のレイヤーの描画先に読み込まれる。
 * 後のレイヤーが同じ回にコンピュート処理で書いた結果は、先のレイヤーからは次の回に見える。
 *
 * ピックでは行列がピック位置の周辺だけを描く射影になり、描画先のサイズ、フォーマット、サンプル数も
 * 通常の描画と異なる場合がある。視錐台に依存するコンピュート処理は呼び出しごとに実行する。
 * 視錐台に依存しない結果はピックでも再利用できる。パイプラインは {@link GpuLayer.Target.key} ごとに保持する。
 *
 * 次のフレームやピックのコールバックは、そのレイヤーの送信の後に始まるため、呼び出しごとに同じバッファを
 * `queue.writeBuffer` で更新できる。同じ回のバッファ書き込みは、そのレイヤーの送信より先に実行される。
 * コンピュート処理と描画で異なる値が必要なら、バッファを分ける。
 * レンダーパスの `end` とコマンドエンコーダの `finish` は mapray が呼ぶ。
 *
 * コールバックが例外を投げるか、レイヤーが記録したコマンドが WebGPU の検証で失敗すると、そのレイヤーのその回のコマンドは
 * GPU に渡らず、描画されない。ほかのレイヤーと地表・エンティティの描画は影響を受けない。次の回もコールバックは呼ばれる。
 * 失敗はレイヤーと種類ごとに一度だけ、`target` をレイヤーとして {@link Viewer.addEventListenerForLog} に通知する。
 * 例外は `callback_error`、検証の失敗は `draw_error` で、検証の結果は後のフレームで届く。
 * コールバックの中で `pushErrorScope` したエラースコープは、例外を投げる場合も含めて、コールバックの終了前に `popErrorScope` で閉じる。
 * 閉じないと、mapray が失敗を検出するエラースコープと対応がずれ、以後の失敗が通知されなくなる。
 *
 * パイプラインと GPU リソースはアプリケーションが作成し、{@link onDetach} で破棄する。
 * WebGPU の型は SDK が参照する `@webgpu/types` から解決される。
 * この API は WebGPU 専用の実験的な機能で、互換性のない変更や削除が行われることがある。
 *
 * @experimental
 */
interface GpuLayer {

    /**
     * ピック対象にするか。既定値は `false`。
     * 有効な場合は、{@link GpuLayer.FrameState.rid} の色をブレンドせずに出力し、深度も書き込む。
     * ヒットすると {@link Viewer.pick} は `Viewer.Category.GPU_LAYER` とレイヤー自体を返す。レイヤー内の個別のオブジェクトは判別しない。
     */
    readonly pickable?: boolean;

    /**
     * レイヤーの登録後、GPU デバイスが利用できる時点で一度だけ呼ばれる。
     */
    onAttach?( context: GpuLayer.AttachContext ): void;

    /**
     * レンダーパスの外でコンピュート処理を記録する。
     * {@link GpuLayer.ComputeContext.encoder} には `clearBuffer` や `copyBufferToBuffer` も記録できる。
     * 開いたコンピュートパスは、コールバックの終了前に閉じる。開いたままでは、そのレイヤーのコマンドが検証で失敗する。
     * 例外を投げた回は、このレイヤーの {@link onDraw} を呼ばない。
     */
    onCompute?( frame: GpuLayer.FrameState, context: GpuLayer.ComputeContext ): void;

    /**
     * このレイヤー専用のレンダーパスに描画コマンドを記録する。
     * パスの開始時点では、ビューポートとシザーは描画先全体を覆い、パイプラインとバインドグループは設定されていない
     * (WebGPU のレンダーパスの初期状態)。ほかのレイヤーが設定した状態は残らない。
     *
     * 描画先のアルファ値はページとの合成に使われる。背景を透かさない場合はアルファ値に 1 を書くか、
     * ブレンドステートでアルファ値を保持する。トーンマップを通る場合、出力のアルファ値は 1 になる。
     */
    onDraw( frame: GpuLayer.FrameState, pass: GPURenderPassEncoder ): void;

    /**
     * {@link onAttach} が呼ばれたレイヤーについて、{@link Viewer.removeGpuLayer} で登録を解除するか、Viewer を破棄すると呼ばれる。
     * デバイスの準備前に解除された場合や WebGL2 では呼ばれない。
     * アプリケーションが作成した GPU リソースはここで破棄する。
     */
    onDetach?(): void;

}


/**
 * @experimental
 */
namespace GpuLayer {

/**
 * {@link GpuLayer.onAttach} に渡す環境
 *
 * @experimental
 */
export interface AttachContext {
    /** パイプラインやリソースの生成に使う GPU デバイス。 */
    readonly device: GPUDevice;
}


/**
 * パイプラインの生成に必要な描画先の情報。
 *
 * @experimental
 */
export interface Target {
    /** カラーアタッチメントのフォーマット (HDR のときは `rgba16float`) */
    readonly color_formats: readonly GPUTextureFormat[];
    /** 深度ステンシルのフォーマット。アタッチメントがなければ `null`。 */
    readonly depth_stencil_format: GPUTextureFormat | null;
    /** サンプル数。1 または 4 */
    readonly sample_count: number;
    /** フォーマットとサンプル数から決まるキー。これが同じならパイプラインを共有できる */
    readonly key: string;
}


/**
 * 各レイヤーのコールバックに渡す描画状態。
 * 行列は列優先の `Float64Array`。GOCS と視点座標系の距離の単位はメートル。
 * GOCS 座標をそのまま単精度に変換すると地表で数メートルの誤差が生じるため、
 * GPU に渡す前にローカル原点からの相対座標に変換する。
 *
 * 状態と行列はコールバック終了後に再利用される。後で使う場合は値をコピーする。
 * 受け取った行列の変更は mapray の描画に反映されない。
 *
 * @experimental
 */
export interface FrameState {

    /** mapray が使用する GPU デバイス。 */
    readonly device: GPUDevice;

    /** 描画先の情報。フォーマットとサンプル数が一致するパイプラインを使う。 */
    readonly target: Target;

    /** 描画先の幅 [px]。 */
    readonly width: number;

    /** 描画先の高さ [px]。 */
    readonly height: number;

    /** 視点座標系から GOCS への変換 */
    readonly view_to_gocs: Readonly<Matrix>;

    /** GOCS から視点座標系への変換 */
    readonly gocs_to_view: Readonly<Matrix>;

    /**
     * 視点座標系から WebGL のクリップ座標系への変換。
     * mapray はこの行列を WebGPU 向けに変換せずに渡す。WebGPU ではシーンと深度を揃えるため、アプリのシェーダがクリップ座標の Z を `z' = (z + w) / 2` で変換する。
     * これは mapray 内部のクリップ空間変換と同じ処理である。深度が 1 の位置が遠方で、比較関数は `less-equal`。
     */
    readonly view_to_clip: Readonly<Matrix>;

    /**
     * GOCS から WebGL のクリップ座標系への変換。
     * 列優先の 4 × 4 行列を列ベクトルに左から掛ける。この行列は射影を含むため、
     * モデルから GOCS へのアフィン変換と組み合わせる場合は `GeoMath.mul_GA( gocs_to_clip, model_to_gocs, dst )` を使う。
     * `GeoMath.mul_AA` は射影を表す 4 行目を扱わない。WebGPU 用の深度の変換は {@link GpuLayer.FrameState.view_to_clip} を参照。
     */
    readonly gocs_to_clip: Readonly<Matrix>;

    /** 太陽への方向 (GOCS、単位ベクトル) */
    readonly sun_direction: Readonly<Vector3>;

    /**
     * 描画先が表示色 (sRGB) を受け取るか。
     * `false` の場合は、出力をトーンマップ前の線形輝度として扱う。出力した値はトーンマップで変わる。
     */
    readonly ldr_output: boolean;

    /**
     * 表示色 (sRGB、各成分 0〜1) を線形に直した値に掛けて、トーンマップ後の色を表示色に近づける係数。
     * 線形に直す式は、出力ガンマ ({@link RenderEffects.setApplyGamma}) の逆の、各成分の 2.2 乗 (`pow( c, 2.2 )`)。
     * 表示色に直接掛けると、出力ガンマが重なって色が白っぽくなる。
     * {@link ldr_output} が `true` の場合は、表示色をそのまま出力する (この値は 1)。
     * `false` の場合は 1 / ({@link RenderEffects.tonemap_exposure} × 大気の露出) で、トーンマップの露出だけを打ち消す。トーンマップの曲線は打ち消さないので、彩度や明るさの高い色ほど表示色からずれる
     * (ACES のトーンマップでは、表示色 (1, 0, 1) が約 (0.84, 0, 0.80) になる)。
     */
    readonly display_to_scene: number;

    /** 描画先の種別 */
    readonly render_target: RenderTarget;

    /**
     * ピック用の色 (RGBA、各成分 0〜1)。`render_target` が `"rid"` の場合にだけ値を持つ。
     * レイヤーに割り当てられた色をブレンドせずに出力する。色が変わると別の対象の ID になる。
     * 描画先の `rgba8unorm` には sRGB 変換をせずに格納する。
     */
    readonly rid: Readonly<Vector4> | null;

    /**
     * モデルと水面の描画済みのピクセルを示すステンシルのビットマスク。
     * 深度テストを行わない地表ポリゴンなどが、先に描いたピクセルを上書きしないために参照する。
     * 不透明な 3D モデルなどの描画ではステンシル演算 `REPLACE` でこのビットを立てる。
     */
    readonly scene_referred_stencil_bit: number;

}


/**
 * {@link GpuLayer.onCompute} に渡す環境
 *
 * @experimental
 */
export interface ComputeContext {

    /**
     * このレイヤー専用のコマンドエンコーダ。ここで記録したコマンドは、同じ回のこのレイヤーの {@link GpuLayer.onDraw} より前に実行される。
     * 開いたコンピュートパスはコールバックの終了前に閉じる。
     */
    readonly encoder: GPUCommandEncoder;

    /**
     * コンピュートパスを開く。
     * `encoder.beginComputePass()` を直接呼び出した場合、そのパスは GPU 時間の計測対象に含まれない。
     */
    beginComputePass( label?: string ): GPUComputePassEncoder;

}


/**
 * @enum
 * 描画先の種別
 *
 * @see {@link GpuLayer.FrameState.render_target}
 *
 * @experimental
 */
export const RenderTarget = Enum({

    /** シーンの描画先 */
    SCENE: "scene",

    /** ピックの描画先 */
    RID: "rid",

});

/** @hidden */
export type RenderTarget = EnumType<typeof RenderTarget>;

}


export default GpuLayer;
