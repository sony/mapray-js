/**
 * スクリーン空間誤差の許容値 τ' を基準許容値 τ から引き上げた際の、メインパスの総三角形数 T(τ') のヒストグラム
 *
 * 各対象要素 (LodNode・インスタンス・単体メッシュ) の選択 LOD レベルは τ' に対して単調に粗くなるステップ関数であるため、レベルが切り替わる閾値 τ' ごとに
 * 三角形数の増減分を累積しておけば、T(τ') は τ' 以下の閾値における増減分の総和として求まる。閾値は対数等間隔のビン (バケット) に振り分ける:
 * ビン k (0 ≤ k < {@link BUCKETS}) は区間 `(e_k, e_{k+1}]` (`e_k = τ · 2^(k / BUCKETS_PER_OCTAVE)`) に対応し、τ から `τ · 2^16` までをカバーする。
 * ビン {@link BUCKETS} はそれを超える有限の閾値に対応し、`τ' = +Infinity` のときにのみ適用される。T は τ、各ビンの上端 `e_{k+1}`、および `+Infinity` において評価される。
 *
 * @internal
 */
class LodHistogram {

    // 2^(1/4) ≈ 1.19 倍刻みであれば、許容値を 1 段階引き上げても LOD レベルの遷移が目立ちにくい。2^16 倍の許容値でも三角形予算に収まらない場合は、
    // ほぼ最粗レベルまで落としても予算内に収まらないため、それ以上は細分せず +Infinity として扱う

    /** ビン (バケット) 数 (+Infinity 用のビンを除く) */
    static readonly BUCKETS = 64;

    /** 許容値 1 オクターブ (2 倍) あたりのビン数 */
    static readonly BUCKETS_PER_OCTAVE = 4;

    /** 前フレームの許容値を維持する三角形数の下限比率 (三角形予算に対する比) */
    static readonly KEEP_RATIO = 0.9;


    private readonly _deltas: Float64Array;

    private _base: number;

    private _tolerance: number;


    constructor()
    {
        this._deltas = new Float64Array( LodHistogram.BUCKETS + 1 );
        this._base = 0;
        this._tolerance = 1;
    }


    /** 基準許容値 τ (Pixels) */
    get tolerance(): number { return this._tolerance; }


    /**
     * ヒストグラムを初期化し、基準許容値を `tolerance` (Pixels、正の有限値) に設定する
     */
    begin( tolerance: number ): void
    {
        this._deltas.fill( 0 );
        this._base = 0;
        this._tolerance = tolerance;
    }


    /**
     * τ' に依存しない固定の三角形数を加算する
     */
    addConstant( triangles: number ): void
    {
        this._base += triangles;
    }


    /**
     * 同じ基準許容値を持つ別のヒストグラム `other` の三角形数をすべて合算する
     */
    addHistogram( other: LodHistogram ): void
    {
        this._base += other._base;
        const deltas = this._deltas;
        const added = other._deltas;
        for ( let k = 0; k <= LodHistogram.BUCKETS; ++k ) {
            deltas[k] += added[k];
        }
    }


    /**
     * `τ' ≥ threshold` で三角形数が `delta` 変化するステップを加算する
     *
     * `threshold ≤ τ` の場合は `τ' = τ` から適用される。`+Infinity` または `NaN` の場合は適用されない (LOD 選択規則では `ρ = +Infinity` や `NaN` は
     * 許容値が `+Infinity` であっても許容値以下とはみなされない)。
     *
     * @param threshold  レベルが切り替わる許容値の閾値 (Pixels)
     * @param delta      三角形数の増減分
     */
    addStep( threshold: number, delta: number ): void
    {
        if ( !( threshold < Infinity ) ) return;
        const tau = this._tolerance;
        if ( threshold <= tau ) {
            this._base += delta;
            return;
        }
        const k = Math.ceil( LodHistogram.BUCKETS_PER_OCTAVE * Math.log2( threshold / tau ) ) - 1;
        this._deltas[Math.min( Math.max( k, 0 ), LodHistogram.BUCKETS )] += delta;
    }


    /**
     * `LodNode` および `InstanceBuffer` の LOD レベル選択規則に従う 1 要素分のコスト階段関数を加算する
     *
     * レベル i のスクリーン空間誤差は `ρ_i = errors[i] · unit`。前フレームの選択レベル `previous` (レベル数以上または負の場合は未選択) があるとき、τ' に対する選択レベルは
     * - `τ' < ρ_previous / (1 + h / 2)`: `ρ_i ≤ τ'` を満たす最も粗いレベル (存在しなければ最も細かいレベル)
     * - それ以上: `ρ_i ≤ τ' / (1 + h / 2)` を満たす最も粗いレベルが `previous` より粗ければそのレベル、そうでなければ `previous`
     * となる。`unit` が `+Infinity` または `NaN` の場合は τ' によらず最も細かいレベルが選ばれる。
     *
     * @param unit      幾何誤差 δ = 1 m あたりのスクリーン空間誤差 (Pixels)
     * @param errors    各レベルの幾何誤差 (m、登録順)
     * @param order     レベル番号を幾何誤差の降順 (同値なら登録順) に並べた配列
     * @param costs     各レベルの三角形数 (登録順)
     * @param previous  前フレームの選択レベル番号
     * @param h         ヒステリシス幅 (0 以上、τ に対する比率。遷移境界は `τ' · (1 + h / 2)` と `τ' / (1 + h / 2)`)
     */
    addLevels( unit: number, errors: ArrayLike<number>, order: ArrayLike<number>, costs: ArrayLike<number>, previous: number, h: number ): void
    {
        const n = order.length;
        if ( n === 0 ) return;

        // 幾何誤差の昇順に、同一幾何誤差のグループ単位で走査する。グループの代表は order 内で先頭 (先に登録されたレベル)
        let end = n - 1;
        let start = groupStart( errors, order, end );
        let current = order[start];
        this._base += costs[current];
        if ( !( unit < Infinity ) ) return;

        const valid = previous >= 0 && previous < errors.length;
        const dp = valid ? errors[previous] : 0;
        const k = 1 + h / 2;
        for ( ;; ) {
            const rep = order[start];
            const d = errors[rep];
            let next = rep;
            let threshold: number;
            if ( !valid ) {
                threshold = d * unit;
            }
            else if ( d < dp ) {
                // previous より細かいレベルは τ' < ρ_previous / (1 + h / 2) の範囲でのみ選ばれる
                if ( !( d * k < dp ) ) next = current;
                threshold = d * unit;
            }
            else if ( d === dp ) {
                // previous と同じ幾何誤差のグループは τ' ≥ ρ_previous / (1 + h / 2) で previous に遷移する
                next = previous;
                threshold = dp * unit / k;
            }
            else {
                // previous より粗いレベルは ρ · (1 + h / 2) ≤ τ' で選ばれる
                threshold = k * d * unit;
            }
            if ( next !== current ) {
                this.addStep( threshold, costs[next] - costs[current] );
                current = next;
            }
            end = start - 1;
            if ( end < 0 ) break;
            start = groupStart( errors, order, end );
        }
    }


    /**
     * 事前計算された `steps` (同じ基準許容値に対して {@link LodHistogram.LevelSteps.build} で構築したもの) の 1 要素分を加算する
     *
     * 加算される値・対象ビン・演算順序は、`steps` の構築時と同じ入力で {@link addLevels}`( unit, ..., previous, ... )` を呼んだ場合と一致する。
     *
     * @param steps     レベル遷移の事前計算テーブル
     * @param unit      幾何誤差 δ = 1 m あたりのスクリーン空間誤差 (Pixels)
     * @param previous  前フレームの選択レベル番号 (レベル数以上または負の場合は未選択)
     */
    addLevelSteps( steps: LodHistogram.LevelSteps, unit: number, previous: number ): void
    {
        this._base += steps.finest_cost;
        if ( !( unit < Infinity ) ) return;
        const n = steps.num_levels;
        const p = ( previous >= 0 && previous < n ) ? previous : n;
        const coefs = steps.coefs;
        const divisors = steps.divisors;
        const offsets = steps.offsets;
        const changes = steps.changes;
        const deltas = this._deltas;
        const f = LodHistogram.BUCKETS_PER_OCTAVE * Math.log2( unit );
        for ( let j = steps.starts[p], end = steps.starts[p + 1]; j < end; ++j ) {
            const x = offsets[j] + f;
            if ( x <= -STEP_EPSILON ) {
                this._base += changes[j];
                continue;
            }
            // addStep のビン番号は ceil( x ) − 1 (x = 4 log2( 閾値 / τ ))。整数境界付近・範囲外・NaN の場合は丸め誤差を避けるため addStep と同一の式で再計算する
            const c = Math.ceil( x );
            if ( !( c - x >= STEP_EPSILON && c - x <= 1 - STEP_EPSILON && c <= LodHistogram.BUCKETS ) ) {
                this.addStep( coefs[j] * unit / divisors[j], changes[j] );
                continue;
            }
            deltas[c - 1] += changes[j];
        }
    }


    /**
     * インデックス `index` における総三角形数を返す (`-1` は基準許容値 τ、`0`〜`BUCKETS - 1` は各ビンの上端、`BUCKETS` は `+Infinity`)
     */
    trianglesAt( index: number ): number
    {
        let total = this._base;
        const deltas = this._deltas;
        for ( let k = 0; k <= index; ++k ) {
            total += deltas[k];
        }
        return total;
    }


    /**
     * インデックス `index` に対応する許容値 (Pixels) を返す (インデックスの定義は {@link trianglesAt} と同じ)
     */
    toleranceAt( index: number ): number
    {
        if ( index < 0 ) return this._tolerance;
        if ( index >= LodHistogram.BUCKETS ) return Infinity;
        return this._tolerance * Math.pow( 2, ( index + 1 ) / LodHistogram.BUCKETS_PER_OCTAVE );
    }


    /**
     * 総三角形数が `budget` 以下となる最小の許容値インデックス (`-1` = τ を含む、{@link trianglesAt} と同じインデックス) を求める
     *
     * 前フレームのインデックス `previous` (未設定時は `NaN`) における三角形数が `budget` 以下かつ `budget * KEEP_RATIO` 以上であれば `previous` を維持する
     * (予算境界付近での許容値のチャタリングを防ぐ)。それ以外の場合は `budget` 以下となる最小のインデックスを返す (`+Infinity` でも予算を超える場合は {@link BUCKETS})。
     */
    solve( budget: number, previous: number ): number
    {
        if ( previous === previous ) {
            const kept = this.trianglesAt( previous );
            if ( kept <= budget && kept >= LodHistogram.KEEP_RATIO * budget ) {
                return previous;
            }
        }
        let total = this._base;
        if ( total <= budget ) return -1;
        const deltas = this._deltas;
        for ( let k = 0; k < LodHistogram.BUCKETS; ++k ) {
            total += deltas[k];
            if ( total <= budget ) return k;
        }
        return LodHistogram.BUCKETS;
    }

}


namespace LodHistogram {


/**
 * {@link LodHistogram.addLevels} における 1 要素分のステップ関数を、直前の選択レベルごとに `unit` (δ = 1 m あたりのスクリーン空間誤差) に依存しない形で事前計算したテーブル
 *
 * 直前のレベル `p` (`p = n` は未選択) における遷移 `j` (`starts[p] ≤ j < starts[p + 1]`、幾何誤差の昇順) は、許容値 `coefs[j] · unit / divisors[j]`
 * (`addLevels` の閾値と同一の式・丸め) で三角形数が `changes[j]` 変化する。`offsets[j] = 4 log2( coefs[j] / divisors[j] / τ )` を保持し、
 * {@link LodHistogram.addLevelSteps} では各遷移で対数を再計算せず `offsets[j] + 4 log2( unit )` からビンを決定する。
 * @internal
 */
export class LevelSteps {

    /** レベル数 */
    num_levels: number = 0;

    /** テーブル構築時の基準許容値 τ (Pixels) */
    tolerance: number = NaN;

    /** 最も細かいレベル (同一幾何誤差なら先に登録されたもの) の三角形数 */
    finest_cost: number = 0;

    starts: Int32Array = new Int32Array( 2 );

    coefs: Float64Array = new Float64Array( 0 );

    divisors: Float64Array = new Float64Array( 0 );

    offsets: Float64Array = new Float64Array( 0 );

    changes: Float64Array = new Float64Array( 0 );


    /**
     * 基準許容値 `tolerance` に対し、{@link LodHistogram.addLevels} と同じ入力 (`unit` と `previous` を除く) からレベル遷移テーブルを構築する
     */
    build( tolerance: number, errors: ArrayLike<number>, order: ArrayLike<number>, costs: ArrayLike<number>, h: number ): void
    {
        const n = order.length;
        this.num_levels = n;
        this.tolerance = tolerance;
        if ( this.starts.length < n + 2 ) this.starts = new Int32Array( n + 2 );
        const capacity = ( n + 1 ) * n;
        if ( this.coefs.length < capacity ) {
            this.coefs = new Float64Array( capacity );
            this.divisors = new Float64Array( capacity );
            this.offsets = new Float64Array( capacity );
            this.changes = new Float64Array( capacity );
        }
        const starts = this.starts;
        starts[0] = 0;
        if ( n === 0 ) {
            this.finest_cost = 0;
            starts[1] = 0;
            return;
        }
        this.finest_cost = costs[order[groupStart( errors, order, n - 1 )]];
        const k = 1 + h / 2;
        let j = 0;
        for ( let p = 0; p <= n; ++p ) {
            // addLevels と同じ順序で走査し、addStep に渡す閾値を unit を乗じる前の係数として記録する
            const valid = p < n;
            const dp = valid ? errors[p] : 0;
            let end = n - 1;
            let start = groupStart( errors, order, end );
            let current = order[start];
            for ( ;; ) {
                const rep = order[start];
                const d = errors[rep];
                let next = rep;
                let coef: number;
                let divisor = 1;
                if ( !valid ) {
                    coef = d;
                }
                else if ( d < dp ) {
                    if ( !( d * k < dp ) ) next = current;
                    coef = d;
                }
                else if ( d === dp ) {
                    next = p;
                    coef = dp;
                    divisor = k;
                }
                else {
                    coef = k * d;
                }
                if ( next !== current ) {
                    this.coefs[j] = coef;
                    this.divisors[j] = divisor;
                    this.offsets[j] = LodHistogram.BUCKETS_PER_OCTAVE * Math.log2( coef / divisor / tolerance );
                    this.changes[j] = costs[next] - costs[current];
                    ++j;
                    current = next;
                }
                end = start - 1;
                if ( end < 0 ) break;
                start = groupStart( errors, order, end );
            }
            starts[p + 1] = j;
        }
    }

}


} // namespace LodHistogram


// offsets[j] + 4 log2( unit ) と addStep の 4 log2( 閾値 / τ ) の浮動小数点丸め誤差 (10^-12 程度) より十分大きく、整数境界付近を addStep で再計算させるためのマージン
const STEP_EPSILON = 1e-6;


/** `order[end]` と同じ幾何誤差を持つグループの `order` 内での先頭インデックスを返す */
function groupStart( errors: ArrayLike<number>, order: ArrayLike<number>, end: number ): number
{
    const d = errors[order[end]];
    let start = end;
    while ( start > 0 && errors[order[start - 1]] === d ) --start;
    return start;
}


export default LodHistogram;
