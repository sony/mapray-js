// setStyle は表示中の全タイルの style 版を一度に古くするので、予算が無いと次フレームで全 feature の評価とアップロードを一括で払う。

import Tiles3DScene from "../dist/es/3dtiles/Tiles3DScene";
import StyleApplier from "../dist/es/3dtiles/style/StyleApplier";


/** 予算判定だけを検査するための最小インスタンス (描画資源は使わない) */
function createStyleBudgetScene()
{
    const scene = Object.create( Tiles3DScene.prototype );
    scene._frame_count = 1;
    scene._style_applier = new StyleApplier( scene );
    scene._style_applier._style_rebuild_frame = -1;
    scene._style_applier._style_rebuild_start = 0;
    return scene;
}


/** performance.now() を手動時計に差し替える。実時間だと負荷時 (GC や CI の混雑) に「予算内なら連続で通る」テストが落ちる。 */
function installManualClock()
{
    let now = 1000;
    const spy = jest.spyOn( performance, "now" ).mockImplementation( () => now );
    return {
        advance: ( ms ) => { now += ms; },
        get now() { return now; },
        spy,
    };
}


afterEach( () => {
    jest.restoreAllMocks();
} );


test( "style rebuild budget lets at least one tile through per frame", () => {
    const clock = installManualClock();
    const scene = createStyleBudgetScene();

    // 1 件目は必ず通る (通さないと版が永久に追いつかない)
    expect( scene._style_applier._takeStyleRebuildBudget() ).toBe( true );

    // 同一フレームで予算を使い切った状態
    clock.advance( 1000 );
    expect( scene._style_applier._takeStyleRebuildBudget() ).toBe( false );
    expect( scene._style_applier._takeStyleRebuildBudget() ).toBe( false );

    // フレームが進めば再び最低 1 件は通る
    scene._frame_count = 2;
    expect( scene._style_applier._takeStyleRebuildBudget() ).toBe( true );
} );


// 予算の境界。1ms 刻みで進めて、超えた瞬間に閉じることを固定する。
// 3ms の既定値を変えたらここが落ちる。
test( "style rebuild budget closes on the frame it exceeds the budget", () => {
    const clock = installManualClock();
    const scene = createStyleBudgetScene();

    expect( scene._style_applier._takeStyleRebuildBudget() ).toBe( true );

    const admitted = [];
    for ( let elapsed = 1; elapsed <= 5; ++elapsed ) {
        clock.advance( 1 );
        admitted.push( scene._style_applier._takeStyleRebuildBudget() );
    }

    // 経過 1,2,3ms は予算内、4,5ms は予算外
    expect( admitted ).toEqual( [ true, true, true, false, false ] );
} );
