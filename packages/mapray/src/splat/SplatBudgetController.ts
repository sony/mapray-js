/**
 * splat の描く数の予算を、フレームの間隔が目標に収まるよう動かす
 *
 * GPU 時間はいつでも計測できるとは限らないので、いつでも取れるフレームの間隔を見る。
 * 描く数とフレーム時間はほぼ比例するので、間隔が目標を超えた割合だけ描く数を減らす。
 * 間隔は垂直同期の刻みに丸まるので、目標の前後に幅を持たせる。それでも、上げると 1 つ上の刻みに
 * 移り、下げると戻る、を繰り返すことがある。上げた直後に遅くなったら上げる前の予算に戻し、遅かった数を
 * 覚えて、次はその数との中間までしか上げない。間が狭まったら上げるのをやめる。
 * 上げずに遅くなったときは splat の外の遅さかもしれないので、遅かった数として覚えない。
 * 遅かった数をまだ覚えたことがなければ、2 倍ずつ上げて早く戻す。
 *
 * @internal
 */
class SplatBudgetController {

    /** 予算を変えるまでに見るフレームの数 */
    static readonly WINDOW = 12;

    /** 予算の下限 */
    static readonly MIN_BUDGET = 100_000;

    /** これより長い間隔は、タブが隠れていたなどで描画の重さを表さないので捨てる [ms] */
    static readonly MAX_INTERVAL_MS = 500;

    /** 予算が落ち着いたとみなすのに要る、予算を変えなかった区切りの数。描き始めの区切りは GPU に溜まる前の間隔で短く出ることがあるので 1 では足りない */
    static readonly STEADY_WINDOWS = 2;

    /** 遅かった数を覚えておく区切りの数。場面が軽くなっても、この間はその数まで上げない */
    static readonly CEILING_WINDOWS = 50;

    /** 遅かった数との中間までの上げ幅がこの割合を下回るなら上げない */
    static readonly MIN_RAISE = 1.05;


    constructor()
    {
        this._budget    = Infinity;
        this._intervals = [];
        this._last_ms   = Number.NaN;
    }


    /** 予算が落ち着いたか。描いた絵を使い回してよいのは、予算が落ち着いてから */
    get settled(): boolean { return this._steady_windows >= SplatBudgetController.STEADY_WINDOWS; }


    /** 今の予算。まだ絞ったことがなければ `Infinity`。一度絞ると、{@link reset} するまで `Infinity` に戻らない */
    get budget(): number { return this._budget; }


    /**
     * フレームに 1 回呼び、このフレームの描く数の上限を返す
     *
     * @param now_ms    - 今の時刻 [ms]
     * @param wanted    - LoD が選んだ描く数の合計
     * @param limit     - 描く数の上限
     * @param target_ms - 目標のフレームの間隔 [ms]。0 以下なら調整しない
     */
    update( now_ms: number, wanted: number, limit: number, target_ms: number ): number
    {
        if ( !( target_ms > 0 ) ) {
            this.reset();
            return limit;
        }

        const interval = now_ms - this._last_ms;
        this._last_ms = now_ms;
        if ( interval > 0 && interval < SplatBudgetController.MAX_INTERVAL_MS ) {
            this._intervals.push( interval );
        }
        else {
            this._intervals.length = 0;
        }

        if ( this._intervals.length >= SplatBudgetController.WINDOW ) {
            const sorted = this._intervals.sort( ( a, b ) => a - b );
            const median = sorted[sorted.length >> 1];
            this._intervals.length = 0;

            if ( ++this._ceiling_age > SplatBudgetController.CEILING_WINDOWS ) this._ceiling = Infinity;

            const before = this._budget;
            if ( median > target_ms * 1.05 ) {
                this._lower( median / target_ms, wanted, limit );
            }
            else if ( median < target_ms * 0.85 && wanted > this._budget ) {
                this._raise( limit );
            }
            else {
                this._raised_from = Number.NaN;
            }
            this._steady_windows = this._budget === before ? this._steady_windows + 1 : 0;
        }
        return Math.min( this._budget, limit );
    }


    /**
     * 予算を変えずに、このフレームの描く数の上限を返す
     *
     * 前の絵を使い回したフレームの間隔は splat の重さを表さないので数えない。
     */
    hold( now_ms: number, limit: number ): number
    {
        this._last_ms = now_ms;
        return Math.min( this._budget, limit );
    }


    /** 絞った予算を戻し、間隔の記録を捨てる */
    reset(): void
    {
        this._budget = Infinity;
        this._intervals.length = 0;
        this._last_ms = Number.NaN;
        this._steady_windows = 0;
        this._raised_from = Number.NaN;
        this._ceiling = Infinity;
        this._ceiling_seen = false;
    }


    /**
     * @param slowness - 間隔の中央値 / 目標の間隔
     */
    private _lower( slowness: number, wanted: number, limit: number ): void
    {
        const raised_from = this._raised_from;
        this._raised_from = Number.NaN;

        // 描いている数が下限以下なら、下げても描く数は減らない。splat の外の遅さで予算だけ深く絞られるのを避ける
        const current = Math.min( this._budget, limit, wanted );
        if ( current <= SplatBudgetController.MIN_BUDGET ) return;

        // 上げた分を描いていなければ、遅さは上げたせいではない
        if ( current > raised_from ) {
            // 上げたことで 1 つ上の刻みに移ったとみて、上げる前に戻す
            this._ceiling      = current;
            this._ceiling_age  = 0;
            this._ceiling_seen = true;
            this._budget       = raised_from;
            return;
        }

        // 上げずに遅くなったときは、地表の読み込みなど splat の外の遅さかもしれないので、遅かった数として覚えない
        const ratio = Math.min( Math.max( 1 / slowness, 0.5 ), 0.9 );
        let next = Math.max( SplatBudgetController.MIN_BUDGET, Math.floor( current * ratio ) );
        // LoD が選んだ数が予算より小さいとき、その数から下げると予算が一度に深く落ちるので、今の予算の半分で止める
        if ( Number.isFinite( this._budget ) ) next = Math.max( next, Math.floor( Math.min( this._budget, limit ) * 0.5 ) );
        this._budget = Math.min( this._budget, next );
    }


    private _raise( limit: number ): void
    {
        this._raised_from = Number.NaN;
        // 覚えた数を忘れた後も 1.2 倍にとどめる。2 倍で試すと、刻みの間で戻して試し直す回数が増える
        const factor = this._ceiling_seen ? 1.2 : 2;
        let next = Math.min( limit, Math.ceil( this._budget * factor ) );
        const middle = Math.floor( ( this._budget + this._ceiling ) / 2 );
        if ( middle < next ) {
            // 遅かった数との間が狭まったら、刻みの間で試し続けないよう上げるのをやめる
            if ( middle < this._budget * SplatBudgetController.MIN_RAISE ) return;
            next = middle;
        }
        if ( next <= this._budget ) return;
        this._raised_from = this._budget;
        this._budget      = next;
    }


    private _budget: number;
    private readonly _intervals: number[];
    private _last_ms: number;
    private _steady_windows = 0;
    /** 直前の区切りで上げたときの、上げる前の予算。上げていなければ NaN */
    private _raised_from = Number.NaN;
    /** 最近遅かった描く数。覚えていなければ Infinity */
    private _ceiling = Infinity;
    private _ceiling_age = 0;
    /** {@link reset} の後に遅かった数を覚えたことがあるか */
    private _ceiling_seen = false;

}


export default SplatBudgetController;
