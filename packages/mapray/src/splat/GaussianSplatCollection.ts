import GaussianSplat from "./GaussianSplat";
import { MaprayError, LogCode, LogLevel, markOnce, forgetOnce } from "../MaprayError";
import SplatBudgetController from "./SplatBudgetController";
import type SplatRenderer from "./SplatRenderer";


/**
 * viewer が描く {@link GaussianSplat} の集まり
 *
 * {@link mapray.Viewer.gaussian_splat_collection} で取得する。
 *
 * @experimental
 */
class GaussianSplatCollection {

    /**
     * @param log - 要素の問題の出力先
     *
     * @internal
     */
    constructor( log: MaprayError.Handler )
    {
        this._log = log;
        this._items = [];
        this._renderer = null;
        this._splat_budget = 0;
        this._target_frame_rate = 30;
        this._budget_controller = new SplatBudgetController();
    }


    /**
     * 1 フレームに描く splat の数の上限 (全部の {@link GaussianSplat} と 3D Tiles の splat のタイルの合計)。0 なら上限なし
     *
     * 超えたら、全部のデータの描く数を同じ割合で減らす。GPU 時間は描く数にほぼ比例するので、
     * データの総数に関係なくフレーム時間の上限を決められる。
     * {@link setTargetFrameRate} の自動調整は、この上限の中で描く数を動かす。0 以下なら上限なし。NaN のときは上限なしとして描き、警告のログを出す。
     *
     * @defaultValue 0
     *
     * @experimental
     */
    get splat_budget(): number { return this._splat_budget; }

    /**
     * {@link splat_budget} を設定する
     *
     * @param budget - 1 フレームに描く splat の数の上限
     *
     * @experimental
     */
    setSplatBudget( budget: number ): void
    {
        // 上限を上げても、静止中は使い回して予算を測らないので、前の上限で落ち着いた予算から増えない
        if ( !Object.is( budget, this._splat_budget ) ) this._budget_controller.reset();
        this._splat_budget = budget;
    }


    /**
     * 描く数を自動で調整するときの、目標のフレームレート [fps]。0 なら調整しない
     *
     * フレームの間隔が目標より長ければ描く数を減らし、短くて間引いているときは戻す。フレームの間隔は splat 以外の描画も
     * 含むので、地表などが重いときも splat の描く数が減る。目標は垂直同期より低くする。垂直同期より高いと
     * 描く数は下限まで減り続け、同じだと一度減らした描く数が戻らない。
     * 3D Tiles の splat のタイルの描く数も同じく調整するので、{@link GaussianSplat} を使わなくても既定の 30 fps が効く。
     * 0 以下なら調整しない。NaN のときは調整せずに描き、警告のログを出す。
     *
     * @defaultValue 30
     *
     * @experimental
     */
    get target_frame_rate(): number { return this._target_frame_rate; }

    /**
     * {@link target_frame_rate} を設定する
     *
     * @param fps - 目標のフレームレート [fps]
     *
     * @experimental
     */
    setTargetFrameRate( fps: number ): void
    {
        // 落ち着いた予算は前の目標に合わせたもの。残すと、静止中は使い回して予算を測らないので新しい目標へ動かない
        if ( !( fps > 0 ) || fps !== this._target_frame_rate ) this._budget_controller.reset();
        this._target_frame_rate = fps;
    }


    /**
     * 自動調整が今使っている描く数の上限
     *
     * まだ絞ったことがなければ `Infinity`。一度絞った後は、間引いていなくても最後に決めた上限を返す。
     *
     * @experimental
     */
    get adaptive_budget(): number { return this._budget_controller.budget; }


    /**
     * 描く数の予算の自動調整
     *
     * @internal
     */
    get budget_controller(): SplatBudgetController { return this._budget_controller; }


    /**
     * 描くときに使う {@link splat_budget}。NaN なら 0 (上限なし) を返し、警告のログを 1 回出す
     *
     * @internal
     */
    splatBudgetForDraw(): number
    {
        const budget = this._splat_budget;
        return this._checkNotNaN( SPLAT_BUDGET_FEATURE, budget, "splat budget is NaN; no limit is used" ) ? budget : 0;
    }


    /**
     * 描くときに使う {@link target_frame_rate}。NaN なら 0 (調整しない) を返し、警告のログを 1 回出す
     *
     * @internal
     */
    targetFrameRateForDraw(): number
    {
        const fps = this._target_frame_rate;
        return this._checkNotNaN( TARGET_FRAME_RATE_FEATURE, fps, "target frame rate is NaN; the splat count is not adjusted" ) ? fps : 0;
    }


    /** 要素の数 */
    get length(): number { return this._items.length; }


    /**
     * 読み込み中の要素の数
     *
     * @internal
     */
    getNumLoading(): number
    {
        let count = 0;
        for ( const splat of this._items ) {
            if ( splat.status === GaussianSplat.Status.LOADING ) ++count;
        }
        return count;
    }


    /**
     * 全部の要素の {@link GaussianSplat.drawn_count} を 0 にする
     *
     * @internal
     */
    resetDrawnCounts(): void
    {
        for ( const splat of this._items ) splat.resetDrawnCount();
    }


    /**
     * 要素を取得
     *
     * @param index - 番号 (0 以上 {@link length} 未満の整数)
     *
     * @throws RangeError  番号が範囲の外のとき
     */
    get( index: number ): GaussianSplat
    {
        if ( !Number.isInteger( index ) || index < 0 || index >= this._items.length ) {
            throw new RangeError( `GaussianSplatCollection index out of range: ${index}` );
        }
        return this._items[index];
    }


    /**
     * データを読み込み、要素として加える
     *
     * 読み込みは非同期に進む。終わるまで待つには {@link GaussianSplat.ready} を使う。
     *
     * @param options - 読み込むデータと置き方
     * @returns 加えたデータ
     *
     * @throws RangeError   `format`・`up_axis` が定義外の値のとき
     * @throws MaprayError  `data` が無く、`url` が空文字列のとき (`invalid_value`)
     * @throws Error        `url` と `data` のどちらも無いとき、またはファイル形式が決まらないとき
     */
    add( options: GaussianSplat.Option ): GaussianSplat
    {
        const splat = new GaussianSplat( options, this._log );
        this._items.push( splat );
        return splat;
    }


    /**
     * 要素を取り除く
     *
     * 取り除いたデータは GPU のバッファが破棄されて {@link GaussianSplat.Status.DISPOSED} になり、もう描けない。
     * 読み込み中のデータを取り除くと、読み込みが終わってもデータを捨てる。
     * このコレクションに無いデータを渡したときは何もしない。
     *
     * @param splat - 取り除くデータ
     */
    remove( splat: GaussianSplat ): void
    {
        const index = this._items.indexOf( splat );
        if ( index < 0 ) return;
        this._items.splice( index, 1 );
        splat.dispose();
    }


    /** 全部の要素を取り除く。取り除いたデータは {@link remove} と同じく、もう描けない */
    clear(): void
    {
        for ( const splat of this._items ) splat.dispose();
        this._items.length = 0;
    }


    /**
     * フレームをまたいで使う描画の作業領域
     *
     * @internal
     */
    get renderer(): SplatRenderer | null { return this._renderer; }

    /** @internal */
    set renderer( renderer: SplatRenderer | null ) { this._renderer = renderer; }


    /**
     * GPU の資源を全部破棄する
     *
     * @internal
     */
    dispose(): void
    {
        this.clear();
        this._renderer?.dispose();
        this._renderer = null;
    }


    /**
     * NaN でないかを見て、NaN なら警告のログを 1 回出す。NaN でなくなったら、また NaN になったときに出し直す
     */
    private _checkNotNaN( feature: string, value: number, message: string ): boolean
    {
        if ( !Number.isNaN( value ) ) {
            forgetOnce( this, feature );
            return true;
        }
        if ( markOnce( this, feature ) ) {
            this._log( new MaprayError( LogCode.INVALID_VALUE, message, { level: LogLevel.WARNING, feature } ) );
        }
        return false;
    }


    private readonly _log: MaprayError.Handler;
    private readonly _items: GaussianSplat[];
    private _renderer: SplatRenderer | null;
    private _splat_budget: number;
    private _target_frame_rate: number;
    private readonly _budget_controller: SplatBudgetController;

}


const SPLAT_BUDGET_FEATURE      = "GaussianSplatCollection.setSplatBudget()";
const TARGET_FRAME_RATE_FEATURE = "GaussianSplatCollection.setTargetFrameRate()";


export default GaussianSplatCollection;
