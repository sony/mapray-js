import SplatBudgetController from "../dist/es/splat/SplatBudgetController";


/** `interval_ms` おきに `frames` フレーム進め、最後のフレームの上限を返す */
function run( controller, frames, interval_ms, wanted, limit, target_ms, start_ms = 0 )
{
    let result = 0;
    for ( let i = 0; i < frames; ++i ) {
        result = controller.update( start_ms + i * interval_ms, wanted, limit, target_ms );
    }
    return result;
}


describe( "SplatBudgetController", () => {

    const W = SplatBudgetController.WINDOW;

    test( "returns the limit while frames meet the target", () => {
        const controller = new SplatBudgetController();
        expect( run( controller, W * 3, 30, 2_000_000, 5_000_000, 1000 / 30 ) ).toBe( 5_000_000 );
    } );

    test( "does not cut the budget while frames meet the target", () => {
        const controller = new SplatBudgetController();
        run( controller, W * 3, 30, 2_000_000, 5_000_000, 1000 / 30 );
        expect( controller.budget ).toBe( Infinity );
    } );

    test( "cuts the budget by the ratio frames exceed the target", () => {
        const controller = new SplatBudgetController();
        // 60 ms の間隔は目標 30 ms の 2 倍。1 回で下げるのは半分まで
        const budget = run( controller, W + 1, 60, 2_000_000, Infinity, 30 );
        expect( budget ).toBe( 1_000_000 );
    } );

    test( "cuts by at least 10 percent when frames are slightly slow", () => {
        const controller = new SplatBudgetController();
        expect( run( controller, W + 1, 33, 2_000_000, Infinity, 30 ) ).toBe( 1_800_000 );
    } );

    test( "raises a cut budget twice as much when frames are fast and the LoD wants more", () => {
        const controller = new SplatBudgetController();
        // 1_000_000 まで絞ってから速くする
        run( controller, W + 1, 60, 2_000_000, Infinity, 30 );
        // 間が空いた最初のフレームの間隔は捨てるので、W + 1 フレーム進める
        const raised = run( controller, W + 1, 20, 4_000_000, Infinity, 30, 10_000 );
        expect( raised ).toBe( 2_000_000 );
    } );

    test( "raises by 1.2 times once a raise it drew was slow", () => {
        const controller = new SplatBudgetController();
        run( controller, W + 1, 60, 4_000_000, Infinity, 30 );
        expect( run( controller, W, 20, 4_000_000, Infinity, 30, ( W + 1 ) * 60 ) ).toBe( 4_000_000 );
        const start = ( W + 1 ) * 60 + W * 20;
        // 上げた 4_000_000 で描いて遅かったので、上げる前に戻して 4_000_000 を覚える
        expect( run( controller, W, 60, 4_000_000, Infinity, 30, start ) ).toBe( 2_000_000 );
        expect( run( controller, W, 20, 4_000_000, Infinity, 30, start + W * 60 ) ).toBe( 2_400_000 );
    } );

    test( "comes back quickly after frames were slow for several windows without a raise", () => {
        const controller = new SplatBudgetController();
        // splat の外の原因で何区切りも遅く、予算を使い切ったまま絞られる
        run( controller, W * 4 + 1, 70, 3_000_000, Infinity, 1000 / 30 );
        expect( controller.budget ).toBe( 187_500 );
        // 遅かった数を覚えていないので、2 倍ずつ上げる: 375_000 → 750_000 → 1_500_000 → 3_000_000
        expect( run( controller, W * 4 + 1, 1000 / 60, 3_000_000, Infinity, 1000 / 30, 10_000 ) ).toBe( 3_000_000 );
    } );

    test( "comes back quickly from a cut made while the LoD wanted few", () => {
        const controller = new SplatBudgetController();
        run( controller, W + 1, 60, 200_000, 3_000_000, 30 );
        expect( controller.budget ).toBe( 100_000 );
        // 100_000 → 200_000 → 400_000 → 800_000 → 1_600_000 → 3_000_000
        expect( run( controller, W * 5 + 1, 20, 3_000_000, 3_000_000, 30, 10_000 ) ).toBe( 3_000_000 );
    } );

    test( "does not raise the budget when the LoD wants no more than it", () => {
        const controller = new SplatBudgetController();
        run( controller, W + 1, 60, 2_000_000, Infinity, 30 );
        expect( run( controller, W * 2, 20, 500_000, Infinity, 30, 10_000 ) ).toBe( 1_000_000 );
    } );

    test( "never goes below the minimum", () => {
        const controller = new SplatBudgetController();
        expect( run( controller, W * 20, 200, 2_000_000, Infinity, 30 ) ).toBe( SplatBudgetController.MIN_BUDGET );
    } );

    test( "ignores long gaps such as a hidden tab", () => {
        const controller = new SplatBudgetController();
        expect( run( controller, W * 2, SplatBudgetController.MAX_INTERVAL_MS + 1, 2_000_000, Infinity, 30 ) ).toBe( Infinity );
    } );

    test( "settles after two windows that keep the budget", () => {
        const controller = new SplatBudgetController();
        run( controller, W + 1, 30, 2_000_000, Infinity, 30 );
        expect( controller.settled ).toBe( false );
        run( controller, W, 30, 2_000_000, Infinity, 30, ( W + 1 ) * 30 );
        expect( controller.settled ).toBe( true );
    } );

    test( "is not settled while the budget keeps changing", () => {
        const controller = new SplatBudgetController();
        run( controller, W * 2 + 1, 60, 2_000_000, Infinity, 30 );
        expect( controller.budget ).toBe( 500_000 );
        expect( controller.settled ).toBe( false );
    } );

    test( "reset clears settled", () => {
        const controller = new SplatBudgetController();
        run( controller, W * 2 + 1, 30, 2_000_000, Infinity, 30 );
        controller.reset();
        expect( controller.settled ).toBe( false );
    } );

    test.each( [
        [ "the budget without a limit", Infinity, 1_000_000 ],
        [ "the limit below the budget", 800_000, 800_000 ],
    ] )( "hold returns %s", ( _, limit, expected ) => {
        const controller = new SplatBudgetController();
        run( controller, W + 1, 60, 2_000_000, Infinity, 30 );
        expect( controller.hold( 10_000, limit ) ).toBe( expected );
    } );

    test( "hold keeps the budget", () => {
        const controller = new SplatBudgetController();
        run( controller, W + 1, 60, 2_000_000, Infinity, 30 );
        controller.hold( 10_000, 800_000 );
        expect( controller.budget ).toBe( 1_000_000 );
    } );

    test( "counts the next window from the held frame", () => {
        const controller = new SplatBudgetController();
        run( controller, W + 1, 60, 2_000_000, Infinity, 30 );
        controller.hold( 10_005, Infinity );
        // 間が空いたフレームの間隔なら捨てられるので、W フレームで 1 区切りになるのは hold の時刻から数えたとき
        expect( run( controller, W, 60, 2_000_000, Infinity, 30, 10_065 ) ).toBe( 500_000 );
    } );

    test( "does not cut the budget for slow frames while it draws no more than the minimum", () => {
        const controller = new SplatBudgetController();
        run( controller, W * 3, 60, 0, Infinity, 30 );
        expect( controller.budget ).toBe( Infinity );
    } );

    test( "cuts a budget by at most half when the LoD wants far less than it", () => {
        const controller = new SplatBudgetController();
        run( controller, W + 1, 60, 2_000_000, Infinity, 30 );
        expect( run( controller, W, 60, 200_000, Infinity, 30, ( W + 1 ) * 60 ) ).toBe( 500_000 );
    } );

    test( "keeps a raised budget when frames are slow while it draws no more than the minimum", () => {
        const controller = new SplatBudgetController();
        run( controller, W + 1, 60, 2_000_000, Infinity, 30 );
        expect( run( controller, W, 20, 2_000_000, Infinity, 30, ( W + 1 ) * 60 ) ).toBe( 2_000_000 );
        const start = ( W + 1 ) * 60 + W * 20;
        expect( run( controller, W, 60, 0, Infinity, 30, start ) ).toBe( 2_000_000 );
        // 上げた記録も消えるので、次に遅くなっても上げる前には戻さず、割合で下げる
        expect( run( controller, W, 60, 2_000_000, Infinity, 30, start + W * 60 ) ).toBe( 1_000_000 );
    } );

    test( "does not take a slow window for a raise when the LoD wanted less than before the raise", () => {
        const controller = new SplatBudgetController();
        run( controller, W + 1, 60, 2_000_000, Infinity, 30 );
        expect( run( controller, W, 20, 4_000_000, Infinity, 30, ( W + 1 ) * 60 ) ).toBe( 2_000_000 );
        const start = ( W + 1 ) * 60 + W * 20;
        // 上げる前に戻すのでなく、割合で下げる (今の予算の半分で止まる)
        expect( run( controller, W, 60, 200_000, Infinity, 30, start ) ).toBe( 1_000_000 );
        // 描いていない数を遅かった数として覚えないので、まだ 2 倍ずつ上げる
        expect( run( controller, W, 20, 4_000_000, Infinity, 30, start + W * 60 ) ).toBe( 2_000_000 );
    } );

    test( "raises to the limit even by less than 5 percent", () => {
        const controller = new SplatBudgetController();
        run( controller, W + 1, 33, 3_200_000, 3_050_000, 30 );
        expect( controller.budget ).toBe( 2_745_000 );
        expect( run( controller, W + 1, 20, 3_200_000, 2_800_000, 30, 10_000 ) ).toBe( 2_800_000 );
    } );

    /**
     * 75 Hz の画面で、描く数が `threshold` 以下なら間隔が 2 刻み (26.7 ms)、超えたら 3 刻み (40 ms) になるとして、目標 30 fps を `windows` 区切り回し、
     * 区切りごとの予算を返す
     */
    function runOnVsync( controller, windows, wanted, threshold, start_ms = 0 )
    {
        const budgets = [];
        let now = start_ms;
        for ( let w = 0; w < windows; ++w ) {
            for ( let i = 0; i < W; ++i ) {
                const drawn = Math.min( wanted, controller.budget );
                now += drawn > threshold ? 3000 / 75 : 2000 / 75;
                controller.update( now, wanted, Infinity, 1000 / 30 );
            }
            budgets.push( controller.budget );
        }
        return { budgets, now };
    }

    function countChanges( budgets )
    {
        let changes = 0;
        for ( let i = 1; i < budgets.length; ++i ) if ( budgets[i] !== budgets[i - 1] ) ++changes;
        return changes;
    }

    test( "settles on vsync steps instead of moving between them", () => {
        const controller = new SplatBudgetController();
        const { budgets } = runOnVsync( controller, 30 + SplatBudgetController.CEILING_WINDOWS, 3_000_000, 1_000_000 );
        const last = budgets.slice( 30 );
        // 覚えた数を忘れた後に、上げて戻すのを 2 回まで繰り返す
        expect( countChanges( last ) ).toBeLessThanOrEqual( 4 );
        expect( last.at( -1 ) ).toBeLessThanOrEqual( 1_000_000 );
        expect( last.at( -1 ) ).toBeGreaterThan( 1_000_000 * 0.8 );
    } );

    test( "raises past a slow count again after it forgets the count", () => {
        const controller = new SplatBudgetController();
        const { now } = runOnVsync( controller, 30, 3_000_000, 1_000_000 );
        // 場面が軽くなり、3_000_000 まで 2 刻みで描ける
        const { budgets } = runOnVsync( controller, SplatBudgetController.CEILING_WINDOWS + 10, 3_000_000, 3_000_000, now );
        expect( budgets.at( -1 ) ).toBeGreaterThan( 1_500_000 );
    } );

    test( "returns the limit when the target is off", () => {
        const controller = new SplatBudgetController();
        run( controller, W + 1, 60, 2_000_000, Infinity, 30 );
        expect( controller.update( 10_000, 2_000_000, 3_000_000, 0 ) ).toBe( 3_000_000 );
    } );

    test( "restores a cut budget when the target is off", () => {
        const controller = new SplatBudgetController();
        run( controller, W + 1, 60, 2_000_000, Infinity, 30 );
        controller.update( 10_000, 2_000_000, 3_000_000, 0 );
        expect( controller.budget ).toBe( Infinity );
    } );

} );
