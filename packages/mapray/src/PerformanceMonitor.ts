import GLEnv from "./GLEnv";
import GpuTimer from "./GpuTimer";


/**
 * エンジンの性能計測。
 *
 * 計測の ON/OFF はこのオブジェクトだけが持ち、CPU 区間時間と {@link GpuTimer} を
 * まとめて管理する。無効時は `beginCpu()` / `endCpu()` が即座に戻り、
 * `performance.now()` も呼ばないので、計測しないアプリの負荷はメソッド呼び出し分
 * だけになる。
 *
 * @internal
 */
class PerformanceMonitor {

    private readonly _gpu: GpuTimer;

    private _enabled = false;

    /**
     * 区間ごとの開始時刻 [ms]。
     *
     * `NaN` は「このサイクルで対応する `beginCpu()` が呼ばれていない」印。
     * 0 を未設定として使うと `performance.now()` の起点と区別できず、対応する
     * begin の無い `endCpu()` がフレーム冒頭からの経過時間を区間値として書いてしまう。
     */
    private readonly _begin_ms: Record<PerformanceMonitor.CpuSection, number>;

    /** 計測中フレームの区間ごとの所要時間 [ms] (フレーム途中は虫食い) */
    private readonly _elapsed_ms: Record<PerformanceMonitor.CpuSection, number>;

    /**
     * 直前に完了したフレームの区間値 [ms]。{@link getCpuStats} が返すのはこちら。
     *
     * 読み手 (デバッグ UI 等) はフレーム更新の途中で読む。計測中のバッファを
     * そのまま見せると「クリア済み・書き込み前」の虫食いを読んでしまうため、
     * フレーム境界で確定値をこちらへ写して読み取り用に固定する。
     */
    private readonly _latest_ms: Record<PerformanceMonitor.CpuSection, number>;


    constructor( glenv: GLEnv )
    {
        this._gpu        = new GpuTimer( glenv, () => this._enabled );
        this._begin_ms   = PerformanceMonitor._createSectionRecord( Number.NaN );
        this._elapsed_ms = PerformanceMonitor._createSectionRecord( 0.0 );
        this._latest_ms  = PerformanceMonitor._createSectionRecord( 0.0 );
    }


    get enabled(): boolean { return this._enabled; }


    get gpu(): GpuTimer { return this._gpu; }


    /**
     * 計測の有効・無効を切り替える。
     *
     * 無効化すると GPU タイマーも停止し (保留中のクエリは解放される)、CPU 区間値も
     * 0 に戻す。停止後に古い値が「現在値」として読まれることはない。
     */
    setEnabled( enabled: boolean ): void
    {
        if ( this._enabled === enabled ) {
            return;
        }

        this._enabled = enabled;

        if ( !enabled ) {
            this._gpu.reset();
            this._clearAllSections();
        }
    }


    /**
     * フレームの計測を開始する。
     *
     * GPU クエリの回収もここで行うので、フレーム更新の先頭で呼ぶ。
     */
    beginFrame(): void
    {
        if ( !this._enabled ) {
            return;
        }

        this._gpu.poll();

        // 直前フレームの確定値を読み取り用に写してから、計測中バッファを空にする。
        // 走らなかった区間が 0 と読める性質は、写した先でそのまま保たれる。
        // 開始時刻は 0 ではなく NaN に戻す (未計測と「時刻 0 に開始」を混同しない)。
        for ( const section of PerformanceMonitor.CPU_SECTIONS ) {
            this._latest_ms[section]  = this._elapsed_ms[section];
            this._elapsed_ms[section] = 0.0;
            this._begin_ms[section]   = Number.NaN;
        }

        this._begin_ms.frame_total = performance.now();
    }


    /**
     * フレームの計測を終了する。
     *
     * 対応する {@link beginFrame} が呼ばれていないとき (フレーム途中で計測が
     * 有効化された等) は何もしない。
     */
    endFrame(): void
    {
        if ( !this._enabled ) {
            return;
        }

        this._endSection( "frame_total" );
    }


    /**
     * CPU 区間の計測を開始する。
     */
    beginCpu( section: PerformanceMonitor.CpuSection ): void
    {
        if ( !this._enabled ) {
            return;
        }

        this._begin_ms[section] = performance.now();
    }


    /**
     * CPU 区間の計測を終了する。
     *
     * 対応する {@link beginCpu} がこのフレームで呼ばれていないときは何もしない。
     * 計測が区間の途中で有効化された場合や、begin を通らない経路から end だけが
     * 呼ばれた場合に、無関係な起点からの経過時間を区間値として書かないため。
     */
    endCpu( section: PerformanceMonitor.CpuSection ): void
    {
        if ( !this._enabled ) {
            return;
        }

        this._endSection( section );
    }


    /**
     * CPU 区間値のスナップショットを取得する。
     *
     * 返るのは直前に完了したフレームの値 (GPU 側の「ラベルごとの直近値」と同じ
     * 1 フレーム遅れの意味論)。フレーム更新の途中で呼んでも、計測中のフレームの
     * 書きかけを読むことはない。
     */
    getCpuStats(): PerformanceMonitor.CpuStats
    {
        const stats = {} as PerformanceMonitor.CpuStats;
        for ( const section of PerformanceMonitor.CPU_SECTIONS ) {
            stats[`${section}_ms`] = this._latest_ms[section];
        }
        return stats;
    }


    /**
     * GPU 側のリソースを破棄する。
     *
     * Viewer の破棄経路から呼ぶ。
     */
    dispose(): void
    {
        this._enabled = false;
        this._gpu.reset();
        this._clearAllSections();
    }


    /**
     * 開始済みの区間を閉じる。
     *
     * 開始時刻を消費して NaN に戻すので、同じ begin を二重の end で使い回すことは
     * ない (2 回目は何もしない)。
     */
    private _endSection( section: PerformanceMonitor.CpuSection ): void
    {
        const begin_ms = this._begin_ms[section];
        if ( Number.isNaN( begin_ms ) ) {
            return;
        }

        this._elapsed_ms[section] = performance.now() - begin_ms;
        this._begin_ms[section]   = Number.NaN;
    }


    /** 計測中バッファと読み取り用バッファの両方を初期状態に戻す。 */
    private _clearAllSections(): void
    {
        for ( const section of PerformanceMonitor.CPU_SECTIONS ) {
            this._begin_ms[section]   = Number.NaN;
            this._elapsed_ms[section] = 0.0;
            this._latest_ms[section]  = 0.0;
        }
    }


    private static _createSectionRecord( initial_ms: number ): Record<PerformanceMonitor.CpuSection, number>
    {
        const record = {} as Record<PerformanceMonitor.CpuSection, number>;
        for ( const section of PerformanceMonitor.CPU_SECTIONS ) {
            record[section] = initial_ms;
        }
        return record;
    }

}



namespace PerformanceMonitor {

/**
 * CPU 計測区間の一覧 (フレーム内の実行順)。
 *
 * 計測区間の唯一の情報源。区間の追加・改名はここだけで行い、{@link CpuSection} /
 * {@link CpuStats} と内部バッファはこの配列から導出する。
 *
 * - `frame_total`: {@link PerformanceMonitor.beginFrame} / {@link PerformanceMonitor.endFrame}
 * - `atmosphere_update`: 大気表現の更新
 * - `extra_render`: 追加レンダラー更新
 * - `hdr_begin`: HDR FBO clear
 * - `scene_render`: シーン描画
 * - `postprocess`: ポストプロセス
 * - `legacy_postprocess`: `Viewer.addPostProcess` で登録したコールバックの実行
 * - `shadow_casters`: CSM 影キャスタ深度パス (dirty 判定を含む。スキップフレームは判定コストのみ)
 */
export const CPU_SECTIONS = [
    "frame_total",
    "atmosphere_update",
    "extra_render",
    "hdr_begin",
    "scene_render",
    "postprocess",
    "legacy_postprocess",
    "shadow_casters",
] as const;


/** CPU 計測区間。 */
export type CpuSection = typeof CPU_SECTIONS[number];


/** CPU 区間ごとの所要時間 [ms] ({@link CPU_SECTIONS} の各区間に `_ms` を付けたキー) */
export type CpuStats = { [K in CpuSection as `${K}_ms`]: number };


/**
 * GPU 計測ラベルの一覧 (フレーム内の実行順)。
 *
 * GPU 計測区間の唯一の情報源。ラベルの追加・改名はここだけで行う。計測を張る側
 * (AtmosphereLUT / RenderStage / PostProcessPipeline) は {@link GpuLabel} 型を
 * 通して参照するので、この配列と食い違う文字列リテラルはコンパイルエラーになる。
 */
export const GPU_LABELS = [
    // 大気 LUT のベイク (AtmosphereLUT)
    "lut.transmittance",
    "lut.multi",
    "lut.skyview",
    "lut.aerial",
    // シーン描画 (RenderStage)
    "scene.extras",
    "scene.framebuffer.clear",
    "scene.ground.draw",
    "scene.clamped.normal",
    "scene.framebuffer.copyGround",
    "scene.b3d.structure",
    "scene.pointCloud.structure",
    "scene.b3d",
    "scene.pointCloud",
    // 点群の内訳 (compute ラスタ)。外側の `scene.pointCloud` が合計のまま残る
    "scene.pointCloud.quads",
    "scene.pointCloud.computeDepth",
    "scene.pointCloud.computeColor",
    "scene.pointCloud.resolve",
    // GpuLayer (アプリケーションの compute と描画)
    "scene.gpuLayer.compute",
    "scene.gpuLayer.draw",
    // Gaussian splat。`scene.gaussianSplat` は、後に続く区間を含む合計
    "scene.gaussianSplat",
    "scene.gaussianSplat.preprocess",
    "scene.gaussianSplat.sort",
    "scene.gaussianSplat.draw",
    "scene.entities.alpha",
    "scene.ground.drawAlpha",
    "scene.clamped.alpha",
    "scene.framebuffer.copyGroundStructure",
    "scene.framebuffer.snapshot",
    "scene.framebuffer.snapshot.mipmaps",
    "scene.vectile",
    "scene.clamped.bake",
    "scene.entities",
    "scene.skyLayer",
    // ポストプロセス (PostProcessPipeline)
    "post.resolveScene",
    "post.bloomExtract",
    "post.sunShafts",
    "post.bloomBlur",
    "post.tonemap",
    "post.fxaa",
    "post.resolveLdr",
    "post.present",
    // キャンバスのマルチサンプルの描画のリゾルブ (Viewer、フレームの描画の後に 1 回)
    "canvas.resolve",
    // CSM 影キャスタ深度パス (Viewer、主パスの前に同じフレームの分を焼く)
    "shadow.casters",
] as const;


/** GPU 計測ラベル。 */
export type GpuLabel = typeof GPU_LABELS[number];

}


export default PerformanceMonitor;
