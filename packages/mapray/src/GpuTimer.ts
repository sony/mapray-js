import GLEnv from "./GLEnv";
import Device from "./gpu/Device";
import type GpuTimings from "./gpu/GpuTimings";


/**
 * ラベルごとの直近の GPU 計測結果。
 *
 * 計測は {@link Device.timings} が行う。結果は数フレーム遅れて届くため、{@link poll} で取り込む。
 * 計測の有効化は `PerformanceMonitor` が管理する。
 *
 * @internal
 */
class GpuTimer {

    private readonly _glenv: GLEnv;
    private readonly _is_enabled: () => boolean;
    private readonly _latest_ms: Map<string, number> = new Map();

    /** `poll()` の実行回数。ラベルごとの直近値の鮮度を測る時計。 */
    private _generation = 0;

    /** ラベルごとに、直近値を最後に更新した世代。 */
    private readonly _last_seen_gen: Map<string, number> = new Map();

    /**
     * 直近値を有効とみなす世代数。
     *
     * `poll()` はフレームごとに 1 回呼ばれる想定なので、これはフレーム数でもある。
     * GPU クエリの結果は数フレーム遅れて届くため、毎フレーム走るパスでも更新が
     * 1 フレーム空くことがある。その遅延を吸収しつつ、走らなくなったパスの値を
     * いつまでも「現在値」として見せない猶予として 3 世代とする。
     */
    private static readonly LABEL_EXPIRY_GENERATIONS = 3;

    private _disjoint = false;


    /**
     * @param glenv      - WebGL 環境
     * @param is_enabled - 計測が ON かを答える
     */
    constructor( glenv: GLEnv, is_enabled: () => boolean )
    {
        this._glenv      = glenv;
        this._is_enabled = is_enabled;
    }


    /** GPU 時間を測れるか。デバイスが付く前は `false` */
    get available(): boolean
    {
        return this._glenv.has_device && this._glenv.device.features.has( Device.Feature.TIMESTAMP_QUERY );
    }


    /** デバイスの計測。デバイスが付く前は `null` */
    private get _timings(): GpuTimings | null
    {
        return this._glenv.has_device ? this._glenv.device.timings : null;
    }


    get enabled(): boolean { return this._is_enabled(); }


    begin( label: string ): boolean
    {
        if ( !this.enabled || !this.available ) {
            return false;
        }
        return this._glenv.device.timings.begin( label );
    }


    /**
     * `begin( label )` で開始した区間を閉じる。
     *
     * 同じラベルの計測が進行中のときだけ閉じる。それ以外 (計測が始まらなかった・入れ子で別ラベルが進行中) は
     * 何もしないので、呼び出し側は `begin()` の成否を保持せずに対で書ける。
     */
    end( label: string ): void
    {
        this._timings?.end( label );
    }


    poll(): void
    {
        if ( !this.enabled || !this.available ) {
            // 測れないときは世代を進めない (意味のない世代進行で直近値を失効させない)。
            return;
        }

        ++this._generation;

        const collected = this._glenv.device.timings.collect();
        if ( collected === null ) {
            this._disjoint = true;
            // 直近値も捨てる。残すと disjoint 区間の間ずっと「現在値」として
            // 古い計測値が読み出され続ける。
            this._latest_ms.clear();
            this._last_seen_gen.clear();
            return;
        }
        this._disjoint = false;

        for ( const [ label, ms ] of collected ) {
            this._latest_ms.set( label, ms );
            this._last_seen_gen.set( label, this._generation );
        }
    }


    /**
     * 現在の計測状態を返す。
     *
     * `labels` には「直近 LABEL_EXPIRY_GENERATIONS 世代以内に更新された」
     * ラベルだけが載る。走らなくなったパスの値が現在値として残り続けると、
     * 実行していない処理に時間が付いて見えるため。呼び出し側は欠けたラベルを
     * `labels[key] ?? 0` で 0 として扱う。
     */
    getDebugStats(): GpuTimer.DebugStats
    {
        const labels: Record<string, number> = {};
        this._latest_ms.forEach( ( value, key ) => {
            const last_gen = this._last_seen_gen.get( key ) ?? 0;
            if ( this._generation - last_gen <= GpuTimer.LABEL_EXPIRY_GENERATIONS ) {
                labels[key] = value;
            }
        } );
        return {
            available: this.available,
            disjoint: this._disjoint,
            pending_count: this._timings?.pending_count ?? 0,
            labels,
        };
    }


    /**
     * 保留中の GPU 計測と直近の計測結果を破棄する。
     *
     * 計測を無効にしたときや Viewer の破棄時に呼ぶ。GPU リソースは {@link Device.dispose} で解放する。
     */
    reset(): void
    {
        this._timings?.clear();
        this._latest_ms.clear();
        this._last_seen_gen.clear();
        this._disjoint = false;
    }
}



namespace GpuTimer {

export interface DebugStats {
    available: boolean;
    disjoint: boolean;
    pending_count: number;
    labels: Record<string, number>;
}

}


export default GpuTimer;
