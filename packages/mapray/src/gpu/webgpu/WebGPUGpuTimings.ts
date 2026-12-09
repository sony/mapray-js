import type GpuTimings from "../GpuTimings";


/**
 * WebGPU の GPU 時間の計測 (`timestamp-query`)
 *
 * WebGPU の timestamp はパスの境界でしか取れないので、{@link begin} は次に開くパスへ計測を予約する。
 * {@link WebGPUDevice} は、パスを開くときに {@link takePassWrites}、submit のときに {@link resolve} を呼ぶ。
 *
 * @internal
 */
class WebGPUGpuTimings implements GpuTimings {

    /**
     * @param device    - デバイス
     * @param supported - デバイスが `timestamp-query` を持つか。`false` なら何も測らない
     */
    constructor( device:    GPUDevice,
                 supported: boolean )
    {
        this._device    = device;
        this._supported = supported;
    }


    /**
     * 次に開くパスへ計測を予約する
     *
     * 開くパスは予約を消費しても残す (1 ラベルが複数のパスを開くことがある)。
     * 予約は積み重なるので、外側のラベルが合計・内側が内訳になる。
     */
    begin( label: string ): boolean
    {
        if ( !this._supported ) return false;
        if ( this._used + 2 > WebGPUGpuTimings.MAX_TIMESTAMPS / 2 ) return false;
        this._ensureResources();
        this._reserved.push( label );
        return true;
    }


    /**
     * 未消費の予約を捨てる
     *
     * 内側に残った予約も取り除き、次に開く別のパスの時間がこのラベルに集計されるのを防ぐ。
     */
    end( label: string ): void
    {
        const at = this._reserved.lastIndexOf( label );
        if ( at >= 0 ) this._reserved.length = at;
    }


    /** フレームを区切って読み戻しを始め、前のフレームまでの読み戻しが終わった分を返す。読み戻しは 1〜2 フレーム遅れる */
    collect(): ReadonlyMap<string, number> | null
    {
        this._finishFrame();
        const out = this._result ?? new Map<string, number>();
        this._result = null;
        return out;
    }


    /** 予約と読み戻した結果を捨てる。読み戻し中の結果は、届いても受け取らない */
    clear(): void
    {
        this._reserved.length = 0;
        this._labels.length = 0;
        this._result = null;
        ++this._generation;
    }


    get pending_count(): number
    {
        let count = 0;
        for ( const readback of this._readbacks ) {
            if ( readback.mapping ) ++count;
        }
        return count;
    }


    /** クエリの集合と、解決・読み戻しのバッファを破棄する */
    dispose(): void
    {
        this.clear();
        this._query_set?.destroy(); this._query_set = null;
        this._resolve?.destroy();   this._resolve = null;
        this._readbacks.forEach( readback => readback.buffer.destroy() );
        this._readbacks.length = 0;
        this._frame_readback = null;
    }


    /**
     * これから開くパスの `timestampWrites`。予約が無ければ `undefined`
     *
     * 積まれているラベル全部に、同じ timestamp の対を付ける。
     */
    takePassWrites(): GPURenderPassTimestampWrites | undefined
    {
        if ( this._reserved.length === 0 || this._query_set === null ) return undefined;
        // 1 ラベルが複数のパスを開くと begin() の検査を越えて積めるので、ここでも半分の範囲に収める
        if ( this._used + 2 > WebGPUGpuTimings.MAX_TIMESTAMPS / 2 ) return undefined;
        // 同じラベルで複数パスを計測できるよう、予約を保持する。
        // クエリ集合をフレームごとに切り替え、読み戻し前の結果を上書きしないようにする。
        const begin_index = this._base() + this._used;
        this._used += 2;
        for ( const label of this._reserved ) this._labels.push( { label, begin_index } );
        return {
            querySet: this._query_set,
            beginningOfPassWriteIndex: begin_index,
            endOfPassWriteIndex:       begin_index + 1,
        };
    }


    /**
     * ここまでの timestamp を解決して読み戻し用バッファへコピーする (submit ごと)
     *
     * 1 フレームに submit は複数あるので、毎回フレーム先頭からの全区間をコピーし直す。
     * コピー先は、フレームで最初にコピーするときに map 中でない読み戻し用バッファを選び、フレームの終わりまで使う
     * (map を始めるのはフレームの区切りだけなので、途中で map 中にはならない)。両方とも map 中なら、コピーしない。
     */
    resolve( encoder: GPUCommandEncoder ): void
    {
        if ( this._used === 0 || this._query_set === null || this._resolve === null ) return;
        const readback = this._frame_readback ?? this._freeReadback();
        if ( readback === null ) return;
        this._frame_readback = readback;
        const used = this._used;
        encoder.resolveQuerySet( this._query_set, this._base(), used, this._resolve, 0 );
        encoder.copyBufferToBuffer( this._resolve, 0, readback.buffer, 0, used * 8 );
        this._copied = used;
    }


    /** 未送信で破棄されたエンコーダ分のクエリ予約を取り消す */
    discardUnsubmitted(): void
    {
        if ( this._used === this._copied ) return;
        const limit = this._base() + this._copied;
        this._used = this._copied;
        let write = 0;
        for ( const item of this._labels ) {
            if ( item.begin_index < limit ) this._labels[write++] = item;
        }
        this._labels.length = write;
    }


    private _ensureResources(): void
    {
        if ( this._query_set !== null ) return;
        const count = WebGPUGpuTimings.MAX_TIMESTAMPS;
        this._query_set = this._device.createQuerySet( { type: "timestamp", count, label: "mapray gpu timer" } );
        this._resolve = this._device.createBuffer( {
            size: count * 8, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC, label: "mapray gpu timer resolve" } );
        for ( let i = 0; i < 2; ++i ) {
            const buffer = this._device.createBuffer( {
                size: count * 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ, label: `mapray gpu timer readback ${i}` } );
            this._readbacks.push( { buffer, mapping: false } );
        }
    }


    /** map 中でない読み戻し用バッファ。両方とも map 中なら `null` */
    private _freeReadback(): Readback | null
    {
        return this._readbacks.find( readback => !readback.mapping ) ?? null;
    }


    /** フレームの区切り。最後のパスまでコピーし終えた読み戻しを map し、次フレームは反対側の半分へ */
    private _finishFrame(): void
    {
        const used = this._used;
        const base = this._base();
        const labels = this._labels.slice();
        const generation = this._generation;
        const copied = this._copied;
        const readback = this._frame_readback;
        this._used = 0; this._copied = 0; this._labels.length = 0; this._frame_readback = null;
        this._side = this._side === 0 ? 1 : 0;
        // 対で閉じられなかった予約をフレームをまたいで持ち越さない
        this._reserved.length = 0;
        // 最後の submit の後に開いたパスは、まだコピーされていない
        if ( used === 0 || readback === null || copied !== used ) return;

        readback.mapping = true;
        const buffer = readback.buffer;
        // submit の後にしか map できない。呼び出し側は submit を続けて呼ぶことがあるので、
        // マイクロタスクでマッピングを開始する
        Promise.resolve().then( () => buffer.mapAsync( GPUMapMode.READ, 0, used * 8 ) ).then( () => {
            const result = WebGPUGpuTimings._labelTimes(
                new BigInt64Array( buffer.getMappedRange( 0, used * 8 ) ), labels, base );
            buffer.unmap();
            if ( generation === this._generation ) this._result = result;
        } ).catch( () => {
            // デバイス喪失などで map が失敗しても計測を止めるだけ
        } ).finally( () => { readback.mapping = false; } );
    }


    /**
     * 読み戻した timestamp から、ラベルごとのミリ秒を作る
     *
     * パスの時間は、それより前に開いたパスの出口の最大から、そのパスの出口までとする。Metal では、描画パスの
     * 入口の timestamp が、前の compute を待つ前 (頂点ステージの始まり) に取られ、区間がそのまま重なるため。
     * 同じラベルが 1 フレームに複数のパスを開いたとき (例: `scene.entities`) は、その和にする。
     * 入口か出口が 0 (書かれなかったクエリ) のパスと、出口が入口より前のパスは 0 とし、後ろのパスの起点にも使わない。
     *
     * @param ns     - 読み戻した timestamp (ナノ秒)。`base` から詰めてコピーしてある
     * @param labels - 開いた順のパスの、ラベルとクエリのインデックス。同じパスのラベルは並んでいる
     * @param base   - そのフレームが使った、クエリ集合の先頭インデックス
     */
    private static _labelTimes( ns:     BigInt64Array,
                                labels: readonly { label: string, begin_index: number }[],
                                base:   number ): Map<string, number>
    {
        const result = new Map<string, number>();
        let origin: bigint | null = null;
        let busy_until = -Infinity;
        let last_index = -1;
        let ms = 0;
        for ( const { label, begin_index } of labels ) {
            if ( begin_index !== last_index ) {
                last_index = begin_index;
                ms = 0;
                const begin = ns[begin_index - base];
                const end   = ns[begin_index - base + 1];
                if ( begin > 0 && end >= begin ) {
                    // 絶対値のまま Number にすると桁が落ちるので、最初の有効なパスの入口からの差にする
                    origin ??= begin;
                    const begin_ms = Number( begin - origin ) / 1e6;
                    const end_ms   = Number( end - origin ) / 1e6;
                    ms = Math.max( 0, end_ms - Math.max( begin_ms, busy_until ) );
                    busy_until = Math.max( busy_until, end_ms );
                }
            }
            result.set( label, ( result.get( label ) ?? 0 ) + ms );
        }
        return result;
    }


    /** いま使っている側の、クエリ集合の先頭インデックス */
    private _base(): number
    {
        return this._side * ( WebGPUGpuTimings.MAX_TIMESTAMPS / 2 );
    }


    /** 前後のフレームで半分ずつ使うので、1 フレーム 32 パス分 */
    private static readonly MAX_TIMESTAMPS = 128;

    private readonly _device: GPUDevice;

    private readonly _supported: boolean;

    private _query_set: GPUQuerySet | null = null;
    private _resolve:   GPUBuffer | null = null;

    /**
     * 読み戻し用バッファ (2 つ)
     *
     * 同時に map 待ちするバッファが増えるほど計測時のオーバーヘッドが増えるため、
     * 必要最小限の 2 つに留める。
     */
    private readonly _readbacks: Readback[] = [];

    /** このフレームでコピーする先。最初のコピーで選ぶ */
    private _frame_readback: Readback | null = null;

    /** このフレームで使ったクエリの数 */
    private _used = 0;

    /** このフレームで {@link resolve} が読み戻しのバッファへコピーしたクエリの数 */
    private _copied = 0;

    /** このフレームで開いたパスの、ラベルとクエリのインデックス */
    private readonly _labels: { label: string, begin_index: number }[] = [];

    /** 次に開くパスへ付けるラベル。入れ子の外側から順に積む */
    private readonly _reserved: string[] = [];

    /** いまのフレームが使う、クエリ集合の半分 */
    private _side = 0;

    /** 読み戻し終えて、まだ {@link collect} が返していない結果 */
    private _result: Map<string, number> | null = null;

    /** {@link clear} の回数。読み戻しを始めた後に {@link clear} されたら、その結果を受け取らない */
    private _generation = 0;

}


/** 読み戻し用バッファと、map 中か */
interface Readback {
    readonly buffer: GPUBuffer;
    mapping: boolean;
}


export default WebGPUGpuTimings;
