// LodHistogram (許容値 τ' ごとの主描画の三角形数の表) のユニットテスト。
//
// addLevels で足した表の T(τ') を、LodNode のレベルの選択の規則 (ヒステリシス付き) を τ' ごとに当てて求めた三角形数と、
// 表が T を求める全部の許容値 (τ、桶の上端 τ · 2^((k + 1) / 4)、+Infinity) で比べる。
import LodHistogram from "../dist/es/LodHistogram";


// --- ヘルパー ---------------------------------------------------------

/** 決定的な [0, 1) の擬似乱数 (xorshift32) */
function random( seed )
{
    let state = seed >>> 0;
    return () => {
        state ^= state << 13; state >>>= 0;
        state ^= state >>> 17;
        state ^= state << 5;  state >>>= 0;
        return state / 4294967296;
    };
}


/** 幾何誤差の降順 (同じなら登録順) のレベルの番号 */
function orderOf( errors )
{
    return Int32Array.from( errors.map( ( _, i ) => i ).sort( ( a, b ) => errors[b] - errors[a] ) );
}


/** errors[i] ≤ limit の最も粗いレベル (同じ幾何誤差なら先に登録したレベル)。無ければ -1 */
function coarsestWithin( errors, limit )
{
    let best = -1;
    errors.forEach( ( e, i ) => { if ( e <= limit && ( best < 0 || e > errors[best] ) ) best = i; } );
    return best;
}


function finest( errors )
{
    let best = 0;
    errors.forEach( ( e, i ) => { if ( e < errors[best] ) best = i; } );
    return best;
}


/** LodNode の規則で許容値 tau のレベルを選ぶ (unit は δ = 1 の画面誤差。帯の端は tau · (1 + h / 2) と tau / (1 + h / 2)) */
function selectLevel( errors, unit, previous, h, tau )
{
    if ( !( unit < Infinity ) ) return finest( errors );
    const k = 1 + h / 2;
    if ( previous < 0 || errors[previous] * unit > tau * k ) {
        const index = coarsestWithin( errors, tau / unit );
        return index >= 0 ? index : finest( errors );
    }
    const coarser = coarsestWithin( errors, tau / ( k * unit ) );
    return ( coarser >= 0 && errors[coarser] > errors[previous] ) ? coarser : previous;
}


/** 表が T を求める許容値の番号 (-1 は τ、64 は +Infinity) */
const INDICES = Array.from( { length: LodHistogram.BUCKETS + 2 }, ( _, i ) => i - 1 );


function expectMatchesRule( items, tau )
{
    const histogram = new LodHistogram();
    histogram.begin( tau );
    for ( const { unit, errors, costs, previous, h } of items ) {
        histogram.addLevels( unit, errors, orderOf( errors ), costs, previous, h );
    }
    const actual = INDICES.map( index => histogram.trianglesAt( index ) );
    const expected = INDICES.map( index => {
        const t = histogram.toleranceAt( index );
        return items.reduce( ( sum, { unit, errors, costs, previous, h } ) => sum + costs[selectLevel( errors, unit, previous, h, t )], 0 );
    } );
    expect( actual ).toEqual( expected );
}


// --- テスト -------------------------------------------------------------

test( "the triangle count at each tolerance follows the level rule when the previous level has a finer level within the hysteresis band", () => {
    // 直前のレベル 2 (δ = 1.04) の 1 つ細かいレベル 1 (δ = 1) は δ · (1 + h / 2) = 1.05 ≥ 1.04 なので、τ' を上げる途中でレベル 1 を選ぶことは無い
    const errors = [ 0, 1, 1.04, 4 ];
    const costs = [ 1000, 300, 200, 50 ];
    for ( const previous of [ -1, 0, 1, 2, 3 ] ) {
        expectMatchesRule( [ { unit: 3, errors, costs, previous, h: 0.1 } ], 1 );
    }
} );


test( "the triangle count at each tolerance follows the level rule for random levels, previous levels and hysteresis", () => {
    const rnd = random( 20261017 );
    for ( let trial = 0; trial < 300; ++trial ) {
        const items = [];
        for ( let j = 0; j < 4; ++j ) {
            const n = 1 + Math.floor( rnd() * 5 );
            // 同じ幾何誤差のレベルも作る
            const errors = Array.from( { length: n }, () => rnd() < 0.2 ? 1 : 8 * rnd() );
            errors[Math.floor( rnd() * n )] = 0;
            const costs = errors.map( () => Math.floor( 1000 * rnd() ) );
            const previous = Math.floor( rnd() * ( n + 1 ) ) - 1;
            const h = [ 0, 0.1, 0.5, 1 ][Math.floor( rnd() * 4 )];
            const unit = rnd() < 0.05 ? Infinity : 0.1 + 20 * rnd();
            items.push( { unit, errors, costs, previous, h } );
        }
        expectMatchesRule( items, 0.5 + rnd() );
    }
} );


test( "a step at +Infinity or NaN never takes effect, and a step at or below the base tolerance takes effect from it", () => {
    const histogram = new LodHistogram();
    histogram.begin( 2 );
    histogram.addConstant( 100 );
    histogram.addStep( Infinity, -10 );
    histogram.addStep( NaN, -20 );
    histogram.addStep( 2, -30 );
    histogram.addStep( 1, -5 );
    // 3 は桶 2 (2 · 2^(2/4), 2 · 2^(3/4)]
    histogram.addStep( 3, -15 );
    expect( INDICES.map( index => histogram.trianglesAt( index ) ) ).toEqual( INDICES.map( index => index < 2 ? 65 : 50 ) );
} );


test( "solve keeps the previous index only while its count is within 90% to 100% of the budget", () => {
    const histogram = new LodHistogram();
    histogram.begin( 1 );
    histogram.addConstant( 1000 );
    // T: τ で 1000、桶 0 の上端から 800、桶 3 の上端から 500
    histogram.addStep( 1.1, -200 );
    histogram.addStep( 2, -300 );
    expect( histogram.solve( 850, NaN ) ).toBe( 0 );
    // 前の番号 5 の 500 は 540 の 0.9 倍以上なので保ち、560 の 0.9 倍未満なので求め直す
    expect( histogram.solve( 540, 5 ) ).toBe( 5 );
    expect( histogram.solve( 560, 5 ) ).toBe( 3 );
    expect( histogram.solve( 850, 3 ) ).toBe( 0 );
    // 前の番号 0 の 800 は予算を超える
    expect( histogram.solve( 790, 0 ) ).toBe( 3 );
    expect( histogram.solve( 1000, 3 ) ).toBe( -1 );
    expect( histogram.solve( 400, 3 ) ).toBe( LodHistogram.BUCKETS );
} );


/** 表の τ' によらない三角形数と桶の増減の bit 列 */
function bitsOf( histogram )
{
    return Array.from( new Uint32Array( Float64Array.from( [ histogram._base, ...histogram._deltas ] ).buffer ) );
}


// 桶の境目のちょうど上 (しきい値 = τ · 2^(m / 4)) に乗る unit も混ぜ、addStep で求め直す経路も通す
test( "addLevelSteps adds the same values to the same buckets as addLevels for random levels, units, previous levels and tolerances", () => {
    const rnd = random( 20261021 );
    const spy = jest.spyOn( LodHistogram.prototype, "addStep" );
    let fast_steps = 0, exact_steps = 0, overflow = 0, boundary = 0;
    try {
        for ( let trial = 0; trial < 200; ++trial ) {
            const tau = Math.pow( 2, 8 * rnd() - 4 );
            const n = 1 + Math.floor( rnd() * 6 );
            const errors = Array.from( { length: n }, () => rnd() < 0.2 ? 0.5 : 4 * rnd() );
            errors[Math.floor( rnd() * n )] = 0;
            const order = orderOf( errors );
            const costs = errors.map( () => Math.floor( 5000 * rnd() ) );
            const h = [ 0, 0.1, 0.5, 1 ][Math.floor( rnd() * 4 )];
            const steps = new LodHistogram.LevelSteps();
            steps.build( tau, errors, order, costs, h );
            const generic = new LodHistogram();
            const fast = new LodHistogram();
            generic.begin( tau );
            fast.begin( tau );
            for ( let j = 0; j < 40; ++j ) {
                const previous = Math.floor( rnd() * ( n + 2 ) ) - 1;
                let unit;
                const kind = rnd();
                if ( kind < 0.03 ) unit = [ Infinity, NaN, 0 ][j % 3];
                else if ( kind < 0.25 ) {
                    // 正の幾何誤差のレベルのしきい値が桶の上端 τ · 2^(m / 4) に乗る unit
                    const d = errors.filter( e => e > 0 )[0] ?? 1;
                    unit = tau * Math.pow( 2, Math.floor( 80 * rnd() - 8 ) / 4 ) / d;
                    ++boundary;
                }
                else unit = tau * Math.pow( 2, 30 * rnd() - 10 );
                generic.addLevels( unit, errors, order, costs, previous, h );
                const before = spy.mock.calls.length;
                fast.addLevelSteps( steps, unit, previous );
                const exact = spy.mock.calls.length - before;
                exact_steps += exact;
                const p = ( previous >= 0 && previous < n ) ? previous : n;
                if ( unit < Infinity ) fast_steps += steps.starts[p + 1] - steps.starts[p] - exact;
            }
            expect( bitsOf( fast ) ).toEqual( bitsOf( generic ) );
            if ( generic._deltas[LodHistogram.BUCKETS] !== 0 ) ++overflow;
            const totals = INDICES.map( index => generic.trianglesAt( index ) );
            for ( const budget of [ ...totals.map( t => t + 0.5 ), Math.min( ...totals ) - 1 ] ) {
                for ( const previous of [ NaN, -1, 7, LodHistogram.BUCKETS ] ) {
                    expect( fast.solve( budget, previous ) ).toBe( generic.solve( budget, previous ) );
                }
            }
        }
    }
    finally {
        spy.mockRestore();
    }
    // 対数の和で桶を決めた切り替えも、境目と桶の外で addStep で求め直した切り替えも十分にある
    expect( boundary ).toBeGreaterThan( 500 );
    expect( exact_steps ).toBeGreaterThan( 500 );
    expect( fast_steps ).toBeGreaterThan( 10000 );
    expect( overflow ).toBeGreaterThan( 20 );
} );
