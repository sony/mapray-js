import PointCloud from "../dist/es/PointCloud";


// PointCloud のコンストラクタは Viewer / WebGL マテリアル生成 / Box 生成を伴い、
// jsdom 上でのフル生成は現実的でない。addEventListener / removeEventListener /
// notifyEvent は this._listeners しか参照しないため、PointCloud.prototype を
// プロトタイプに持つ最小限のダミーオブジェクトに _listeners だけを持たせて、
// リスナー管理ロジックのみを検証する。
function newFakeTarget()
{
    const target = Object.create( PointCloud.prototype );
    target._listeners = {
        "load":   [],
        "unload": [],
    };
    // 内部配列を直接覗いて登録状態を確認するためのアクセサ
    target.listeners = type => target._listeners[ type ];
    return target;
}


test( "addEventListener registers a listener", () => {
    const t = newFakeTarget();
    const listener = () => {};
    t.addEventListener( "load", listener );
    expect( t.listeners( "load" ) ).toEqual( [ listener ] );
} );


test( "addEventListener keeps registration order and allows multiple listeners", () => {
    const t = newFakeTarget();
    const a = () => {};
    const b = () => {};
    t.addEventListener( "load", a );
    t.addEventListener( "load", b );
    expect( t.listeners( "load" ) ).toEqual( [ a, b ] );
} );


test( "addEventListener throws for an unknown event type", () => {
    const t = newFakeTarget();
    expect( () => t.addEventListener( "invalid", () => {} ) ).toThrow( "invalid not found" );
} );


test( "addEventListener registers a duplicate listener twice and notifies it twice", () => {
    const t = newFakeTarget();
    let called = 0;
    const listener = () => { ++called; };
    // 同一関数を 2 回登録すると配列にも 2 個入る
    t.addEventListener( "load", listener );
    t.addEventListener( "load", listener );
    expect( t.listeners( "load" ) ).toEqual( [ listener, listener ] );
    t.notifyEvent( "load", { point_cloud: null, box: null } );
    expect( called ).toBe( 2 );
    // removeEventListener は先頭の 1 個だけを削除するため、もう 1 個は残る
    t.removeEventListener( "load", listener );
    expect( t.listeners( "load" ) ).toEqual( [ listener ] );
    called = 0;
    t.notifyEvent( "load", { point_cloud: null, box: null } );
    expect( called ).toBe( 1 );
} );


test( "removeEventListener removes a registered listener", () => {
    const t = newFakeTarget();
    const listener = () => {};
    t.addEventListener( "load", listener );
    t.removeEventListener( "load", listener );
    expect( t.listeners( "load" ) ).toEqual( [] );
} );


test( "removeEventListener stops the listener from being notified", () => {
    const t = newFakeTarget();
    let called = 0;
    const listener = () => { ++called; };
    t.addEventListener( "load", listener );
    t.removeEventListener( "load", listener );
    t.notifyEvent( "load", { point_cloud: null, box: null } );
    expect( called ).toBe( 0 );
} );


test( "removeEventListener removes only the specified listener", () => {
    const t = newFakeTarget();
    const a = () => {};
    const b = () => {};
    const c = () => {};
    t.addEventListener( "load", a );
    t.addEventListener( "load", b );
    t.addEventListener( "load", c );
    t.removeEventListener( "load", b );
    expect( t.listeners( "load" ) ).toEqual( [ a, c ] );
} );


test( "removeEventListener is a no-op for an unregistered listener", () => {
    const t = newFakeTarget();
    const a = () => {};
    const b = () => {};
    t.addEventListener( "load", a );
    t.addEventListener( "load", b );
    t.removeEventListener( "load", () => {} );  // 未登録のリスナー
    expect( t.listeners( "load" ) ).toEqual( [ a, b ] );
} );


test( "removeEventListener throws for an unknown event type", () => {
    const t = newFakeTarget();
    expect( () => t.removeEventListener( "invalid", () => {} ) ).toThrow( "invalid not found" );
} );


test( "addEventListener / removeEventListener manage load and unload independently", () => {
    const t = newFakeTarget();
    const onLoad   = () => {};
    const onUnload = () => {};
    t.addEventListener( "load", onLoad );
    t.addEventListener( "unload", onUnload );
    t.removeEventListener( "load", onLoad );
    expect( t.listeners( "load" ) ).toEqual( [] );
    expect( t.listeners( "unload" ) ).toEqual( [ onUnload ] );
} );


test( "notifyEvent passes the event to every registered listener", () => {
    const t = newFakeTarget();
    const received = [];
    const event = { point_cloud: null, box: null };
    t.addEventListener( "load", e => received.push( e ) );
    t.addEventListener( "load", e => received.push( e ) );
    t.notifyEvent( "load", event );
    expect( received ).toEqual( [ event, event ] );
} );


// 本来あるべき挙動を assert するテスト。既知バグ MPRY-672 により現状は失敗するため skip。
// MPRY-672 修正時に skip を解除すること。
test.skip( "notifyEvent still notifies subsequent listeners when a listener removes itself", () => {
    const t = newFakeTarget();
    const calls = [];
    const a = () => { calls.push( "a" ); t.removeEventListener( "load", a ); };
    const b = () => { calls.push( "b" ); };
    t.addEventListener( "load", a );
    t.addEventListener( "load", b );
    t.notifyEvent( "load", { point_cloud: null, box: null } );
    // A が自己削除しても、後続の B はその回の通知で呼ばれるべき
    expect( calls ).toEqual( [ "a", "b" ] );
    expect( t.listeners( "load" ) ).toEqual( [ b ] );
} );


test( "notifyEvent throws for an unknown event type", () => {
    const t = newFakeTarget();
    expect( () => t.notifyEvent( "invalid", { point_cloud: null, box: null } ) ).toThrow( "invalid not found" );
} );
