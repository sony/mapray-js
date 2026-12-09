// B3dCollection.removeScene() と Viewer.destroy() は、読み込み中の B3dScene に cancel() を呼ぶ。
// 取り消したあとに provider の応答やタイルの解読の完了が届いても、件数・状態・ログが崩れないことを見る
import B3dScene from "../dist/es/B3dScene";
import B3dBinary from "../dist/es/B3dBinary";
import { createDeferred, flushMicrotasks } from "./helpers/async";
import { withLogger, collectLogs } from "./helpers/logs";

// wasm と WebGL に触る 3 つだけを差し替える
jest.mock( "../dist/es/WasmTool", () => {
    const WasmTool = jest.requireActual( "../dist/es/WasmTool" ).default;
    return { __esModule: true, default: class extends WasmTool {
        static createEmObjectByModule() { return Promise.resolve( {} ); }
    } };
} );
jest.mock( "../dist/es/B3dNative", () => ( { __esModule: true, default: class {} } ) );
jest.mock( "../dist/es/B3dBinary", () => {
    class B3dBinaryStub {
        constructor() { this.dispose = jest.fn(); }
    }
    B3dBinaryStub.create = jest.fn( () => Promise.resolve( new B3dBinaryStub() ) );
    return { __esModule: true, default: B3dBinaryStub };
} );


// _setupMetadata が受け付ける最小のメタデータ (tile_format 1 は非対応、format は 3 まで)
const METADATA = { format: 3, tile_format: 2, rho: 2, transform: [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 ] };


function createOwner()
{
    return {
        viewer: withLogger( { glenv: {}, scene: { punctual_ready: false } } ),
        // truthy を返すとコンストラクタが初期化に入る
        getWasmModule: () => ( {} ),
    };
}


beforeEach( () => {
    B3dBinary.create.mockClear();
} );


test( "B3dScene.cancel drops an in-flight tile request at once and ignores its late reply", async () => {
    const tile = createDeferred();
    const provider = {
        init: () => Promise.resolve( METADATA ),
        // 最上位タイルはすぐ返し、子のタイルは signal を見ずに後で返す provider
        requestTile: ( level ) => level === 0 ? Promise.resolve( new ArrayBuffer( 8 ) ) : tile.promise,
    };
    const owner = createOwner();
    const received = collectLogs( owner.viewer );
    const scene = new B3dScene( owner, provider );
    await flushMicrotasks();

    // 子のタイルを要求するのは描画中の走査 (B3dStage) なので、公開 API からは起こせない。要求だけを直接起こす
    const request = scene._root_cube.newChild( 1 )._requestTile();
    expect( scene.getNumRequested() ).toBe( 1 );

    expect( () => scene.cancel() ).not.toThrow();
    expect( scene.getNumRequested() ).toBe( 0 );

    tile.resolve( new ArrayBuffer( 8 ) );
    await request;
    expect( scene.getNumRequested() ).toBe( 0 );
    // 最上位タイルの 1 回だけで、取り消した子のタイルは解読しない
    expect( B3dBinary.create ).toHaveBeenCalledTimes( 1 );
    expect( received ).toEqual( [] );
} );


// AbortController.abort() は中断リスナを同期で呼ぶ。provider がそこで removeScene() 相当の取り消しを起こすと
// cancelTileRequest() へ再入し、状態を先に確定していないと件数を二重に減らす
test( "B3dScene.cancel counts a tile once when the provider's abort listener cancels the scene again", async () => {
    const tile = createDeferred();
    let scene = null;
    let reentered = 0;
    const provider = {
        init: () => Promise.resolve( METADATA ),
        requestTile: ( level, _x, _y, _z, options ) => {
            if ( level === 0 ) return Promise.resolve( new ArrayBuffer( 8 ) );
            options.signal.addEventListener( "abort", () => { ++reentered; scene.cancel(); } );
            return tile.promise;
        },
    };
    const owner = createOwner();
    const received = collectLogs( owner.viewer );
    scene = new B3dScene( owner, provider );
    await flushMicrotasks();

    const request = scene._root_cube.newChild( 1 )._requestTile();
    expect( scene.getNumRequested() ).toBe( 1 );

    expect( () => scene.cancel() ).not.toThrow();
    expect( reentered ).toBe( 1 );
    expect( scene.getNumRequested() ).toBe( 0 );

    tile.resolve( new ArrayBuffer( 8 ) );
    await request;
    expect( scene.getNumRequested() ).toBe( 0 );
    expect( received ).toEqual( [] );
} );


test( "B3dScene does not log an initialization that was canceled", async () => {
    const provider = {
        // 取り消されたら reject する provider (StandardB3dProvider は fetch の AbortError で reject する)
        init: ( { signal } ) => new Promise( ( _resolve, reject ) => {
            signal.addEventListener( "abort", () => reject( new Error( "aborted" ) ) );
        } ),
    };
    const owner = createOwner();
    const received = collectLogs( owner.viewer );
    const scene = new B3dScene( owner, provider );

    scene.cancel();
    await flushMicrotasks();

    expect( received ).toEqual( [] );
} );


test( "B3dScene disposes the root tile decoded after the scene was canceled", async () => {
    const decoded = createDeferred();
    const provider = {
        init: () => Promise.resolve( METADATA ),
        requestTile: () => Promise.resolve( new ArrayBuffer( 8 ) ),
    };
    const owner = createOwner();
    const received = collectLogs( owner.viewer );
    B3dBinary.create.mockImplementationOnce( () => decoded.promise );
    const scene = new B3dScene( owner, provider );
    await flushMicrotasks();
    expect( B3dBinary.create ).toHaveBeenCalledTimes( 1 );

    scene.cancel();
    const binary = new B3dBinary();
    decoded.resolve( binary );
    await flushMicrotasks();

    expect( binary.dispose ).toHaveBeenCalledTimes( 1 );
    // 最上位の cube が作られていれば、外したシーンのタイルが残っている
    expect( scene._root_cube ).toBeNull();
    expect( received ).toEqual( [] );
} );
