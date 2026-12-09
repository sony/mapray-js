/**
 * Unit tests for ShadowDirtyState (CSM シャドウマップ再ベイク要否判定)
 *
 * Viewer が毎フレーム渡すスナップショット (カメラ / ライト方向 / パラメータ世代 /
 * キャスタ集合ハッシュ) の比較ロジックと、CasterHasher のオブジェクト識別子
 * ハッシュを検証する。WebGL 非依存の純粋な数値処理なのでモックは不要。
 *
 * 実コンパイル後 (build-devel) の dist/es/ShadowDirtyState.js を import すること。
 */
import ShadowDirtyState from "../dist/es/ShadowDirtyState";
import GeoMath from "../dist/es/GeoMath";


// テスト共有のカメラ/ライト状態ヘルパ
function makeFrame() {
    const view = GeoMath.createMatrix();
    GeoMath.setIdentity( view );
    return {
        view,
        near: 1.0,
        far: 1.0e7,
        fov: 46.0,
        width: 800,
        height: 600,
        dir: new Float64Array( [ 0.0, 0.0, -1.0 ] ),
        params_revision: 0,
        caster_hash: 12345,
    };
}

function check( state, f ) {
    return state.checkAndUpdate(
        f.view, f.near, f.far, f.fov, f.width, f.height,
        f.dir, f.params_revision, f.caster_hash
    );
}


// ──────────────────────────────────────────────
// 1. 基本の dirty / skip 判定
// ──────────────────────────────────────────────

test( "the first frame requires a shadow bake", () => {
    const state = new ShadowDirtyState();
    const f = makeFrame();
    expect( check( state, f ) ).toBe( true );
} );


test( "an identical frame skips the shadow bake", () => {
    const state = new ShadowDirtyState();
    const f = makeFrame();
    expect( check( state, f ) ).toBe( true );
    // 完全一致の 2 フレーム目以降はスキップ
    expect( check( state, f ) ).toBe( false );
    expect( check( state, f ) ).toBe( false );
} );


test( "a camera translation requires a shadow bake", () => {
    const state = new ShadowDirtyState();
    const f = makeFrame();
    check( state, f );

    // カメラ移動 (view 行列の平行移動成分の変化) → 再ベイク
    f.view[12] += 1.0;
    expect( check( state, f ) ).toBe( true );

    // その後静止すればスキップに戻る
    expect( check( state, f ) ).toBe( false );
} );


test( "a camera rotation requires a shadow bake", () => {
    const state = new ShadowDirtyState();
    const f = makeFrame();
    check( state, f );

    // 回転成分のわずかな変化も検出する (厳密一致比較)
    f.view[0] = 0.9999999;
    expect( check( state, f ) ).toBe( true );
} );


test.each( [
    [ "near", 2.0 ],
    [ "far", 5.0e6 ],
    [ "fov", 60.0 ],
    [ "width", 1024 ],
    [ "height", 768 ],
] )( "a change of the projection %s requires a shadow bake and then skips", ( key, value ) => {
    const state = new ShadowDirtyState();
    const f = makeFrame();
    check( state, f );

    f[key] = value;
    expect( check( state, f ) ).toBe( true );
    expect( check( state, f ) ).toBe( false );
} );


test( "a light direction change requires a shadow bake", () => {
    const state = new ShadowDirtyState();
    const f = makeFrame();
    check( state, f );

    // 太陽方向の変化 (in-place 更新でも値比較なので検出できる)
    for ( let i = 0; i < 3; ++i ) {
        f.dir[i] += 0.1;
        expect( check( state, f ) ).toBe( true );
        expect( check( state, f ) ).toBe( false );
    }
} );


test( "a params_revision change requires a shadow bake", () => {
    const state = new ShadowDirtyState();
    const f = makeFrame();
    check( state, f );

    // シャドウ設定変更 (解像度・bias・preset 等) は世代カウンタで通知される
    f.params_revision = 1;
    expect( check( state, f ) ).toBe( true );
    expect( check( state, f ) ).toBe( false );
} );


test( "a caster hash change requires a shadow bake", () => {
    const state = new ShadowDirtyState();
    const f = makeFrame();
    check( state, f );

    // キャスタ集合の変化 (タイルロード・エンティティ追加等) はハッシュで通知される
    f.caster_hash = 99999;
    expect( check( state, f ) ).toBe( true );
    expect( check( state, f ) ).toBe( false );
} );


test( "invalidate forces a shadow bake", () => {
    const state = new ShadowDirtyState();
    const f = makeFrame();
    check( state, f );
    expect( check( state, f ) ).toBe( false );

    state.invalidate();
    expect( check( state, f ) ).toBe( true );
    expect( check( state, f ) ).toBe( false );
} );


test( "a skipped frame does not update the snapshot", () => {
    const state = new ShadowDirtyState();
    const f = makeFrame();
    check( state, f );

    // false (スキップ) の判定はスナップショットを変更しない:
    // 同じ入力で何度呼んでも false のまま
    for ( let i = 0; i < 5; ++i ) {
        expect( check( state, f ) ).toBe( false );
    }
    // 変化すれば必ず true
    f.caster_hash = 1;
    expect( check( state, f ) ).toBe( true );
} );


// ──────────────────────────────────────────────
// 2. CasterHasher
// ──────────────────────────────────────────────

test( "CasterHasher gives the same hash for the same sequence", () => {
    const h = new ShadowDirtyState.CasterHasher();
    const tileA = {};
    const tileB = {};

    h.reset();
    h.addNumber( 2 );
    h.addObject( tileA );
    h.addObject( tileB );
    const first = h.value;

    // 静的シーン: 次フレームも同じリスト → 同じハッシュ
    h.reset();
    h.addNumber( 2 );
    h.addObject( tileA );
    h.addObject( tileB );
    expect( h.value ).toBe( first );
} );


test( "CasterHasher changes the hash when a tile is added", () => {
    const h = new ShadowDirtyState.CasterHasher();
    const tileA = {};
    const tileB = {};
    const tileC = {};

    h.reset();
    h.addNumber( 2 );
    h.addObject( tileA );
    h.addObject( tileB );
    const before = h.value;

    // タイル追加 (ロード完了) → ハッシュが変わり再ベイクされる
    h.reset();
    h.addNumber( 3 );
    h.addObject( tileA );
    h.addObject( tileB );
    h.addObject( tileC );
    expect( h.value ).not.toBe( before );
} );


test( "CasterHasher changes the hash when a tile is removed", () => {
    const h = new ShadowDirtyState.CasterHasher();
    const tileA = {};
    const tileB = {};

    h.reset();
    h.addNumber( 2 );
    h.addObject( tileA );
    h.addObject( tileB );
    const before = h.value;

    // タイル解放 → ハッシュが変わる
    h.reset();
    h.addNumber( 1 );
    h.addObject( tileA );
    expect( h.value ).not.toBe( before );
} );


test( "CasterHasher changes the hash when an object is replaced", () => {
    const h = new ShadowDirtyState.CasterHasher();
    const meshOld = {};
    const meshNew = {};

    // 同じ個数でもオブジェクト識別子が変われば別ハッシュ
    // (DEM 更新によるフレークメッシュ再生成などを想定)
    h.reset();
    h.addNumber( 1 );
    h.addObject( meshOld );
    const before = h.value;

    h.reset();
    h.addNumber( 1 );
    h.addObject( meshNew );
    expect( h.value ).not.toBe( before );
} );


test( "CasterHasher changes the hash when a number changes", () => {
    const h = new ShadowDirtyState.CasterHasher();

    // トランスフォーム成分などの数値変化 (アニメーション時刻の変化を想定)
    h.reset();
    h.addNumber( 1.0 );
    h.addNumber( 100.5 );
    const before = h.value;

    h.reset();
    h.addNumber( 1.0 );
    h.addNumber( 100.5000001 );
    expect( h.value ).not.toBe( before );
} );


test( "CasterHasher keeps object ids across resets", () => {
    const h = new ShadowDirtyState.CasterHasher();
    const tile = {};

    // reset() は識別子の採番を巻き戻さない (WeakMap で永続)
    h.reset();
    h.addObject( tile );
    const first = h.value;

    h.reset();
    h.addObject( {} );  // 別オブジェクトを挟んでも
    h.reset();
    h.addObject( tile );
    expect( h.value ).toBe( first );
} );


test( "CasterHasher gives a uint32 value", () => {
    const h = new ShadowDirtyState.CasterHasher();
    h.reset();
    for ( let i = 0; i < 100; ++i ) {
        h.addNumber( i * 1.7 );
        h.addObject( {} );
    }
    const v = h.value;
    expect( Number.isInteger( v ) ).toBe( true );
    expect( v ).toBeGreaterThanOrEqual( 0 );
    expect( v ).toBeLessThanOrEqual( 0xFFFFFFFF );
} );


test( "switching the baked light from the sun to the moon direction requires a shadow bake", () => {
    const state = new ShadowDirtyState();
    const f = makeFrame();
    // 太陽 (南東、仰角 35.7°) の逆向きで焼いた後、月 (南西、仰角 45°) の逆向きへ
    f.dir = new Float64Array( [ -0.574, 0.574, -0.584 ] );
    expect( check( state, f ) ).toBe( true );
    expect( check( state, f ) ).toBe( false );
    f.dir = new Float64Array( [ 0.5, 0.5, -0.707 ] );
    expect( check( state, f ) ).toBe( true );
    // 月の向きのまま次のフレームはスキップ
    expect( check( state, f ) ).toBe( false );
} );
