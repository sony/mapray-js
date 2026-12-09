// load_feature_id_attribute を ON にすると頂点あたり 4 バイトの属性と feature palette が常駐するので既定は OFF (opt-in)。
// GPU pick のテストは自分で true を渡すため、既定値が変わっても落ちない。ここで既定値を固定する
import B3dScene from "../dist/es/B3dScene";
import { flushMicrotasks } from "./helpers/async";
import { withLogger, collectLogs } from "./helpers/logs";

/** B3dScene のコンストラクタが触る最小限の owner。wasm 初期化には入らない */
function createOwnerMock()
{
    return {
        viewer: { glenv: {}, scene: { punctual_ready: false } },
        getWasmModule: () => null,
    };
}

const PROVIDER_MOCK = {};


test( "B3dScene reports parse_error when metadata JSON parsing rejects initialization", async () => {
    const owner = {
        viewer: withLogger( { glenv: {}, scene: { punctual_ready: false } } ),
        getWasmModule: () => ( {} ),
    };
    const received = collectLogs( owner.viewer );
    new B3dScene( owner, { init: () => Promise.reject( new SyntaxError( "invalid JSON" ) ) } );
    await flushMicrotasks();
    expect( received[0].code ).toBe( "parse_error" );
} );


test( "B3dScene keeps the feature id vertex attribute off by default", () => {
    const scene = new B3dScene( createOwnerMock(), PROVIDER_MOCK );
    // B3dNative.clip / B3dBinary はこの値を真偽で見るので、未指定 = 無効
    expect( scene.options.load_feature_id_attribute ?? false ).toBe( false );
} );


test( "B3dScene enables the feature id vertex attribute only when asked", () => {
    const on = new B3dScene( createOwnerMock(), PROVIDER_MOCK, { load_feature_id_attribute: true } );
    expect( on.options.load_feature_id_attribute ).toBe( true );

    const off = new B3dScene( createOwnerMock(), PROVIDER_MOCK, { load_feature_id_attribute: false } );
    expect( off.options.load_feature_id_attribute ).toBe( false );

    // 他のオプションを渡しても feature ID は有効にならない
    const other = new B3dScene( createOwnerMock(), PROVIDER_MOCK, { load_custom_attribute: true } );
    expect( other.options.load_feature_id_attribute ).toBeFalsy();
    expect( other.options.load_custom_attribute ).toBe( true );
} );


test( "B3dScene logs a failed initialization to the viewer at level error with source b3d", async () => {
    const owner = {
        viewer: withLogger( { glenv: {}, scene: { punctual_ready: false } } ),
        // truthy を返すとコンストラクタが _startInitialization に入る
        getWasmModule: () => ( {} ),
    };
    const provider = {
        init: () => Promise.reject( new Error( "network" ) ),
    };

    const received = collectLogs( owner.viewer );
    const error_spy = jest.spyOn( console, "error" ).mockImplementation( () => {} );
    try {
        const scene = new B3dScene( owner, provider );

        // 初期化は非同期。reject が catch へ届くのを待つ
        await flushMicrotasks();

        expect( received.map( info => [ info.code, info.feature, info.target, info.level, info.source ] ) ).toEqual( [
            [ "fetch_error", "b3d scene", scene, "error", "b3d" ],
        ] );
        expect( received[0].message ).toContain( "B3D scene cannot be initialized" );
        expect( received[0].message ).toContain( "network" );
        expect( error_spy ).not.toHaveBeenCalled();
    }
    finally {
        error_spy.mockRestore();
    }
} );


test( "B3dScene logs metadata it cannot read as parse_error, not fetch_error", async () => {
    const owner = {
        viewer: withLogger( { glenv: {}, scene: { punctual_ready: false } } ),
        getWasmModule: () => ( {} ),
    };
    const provider = {
        init: () => Promise.resolve( { format: 99 } ),
    };

    const received = collectLogs( owner.viewer );
    const scene = new B3dScene( owner, provider );
    await flushMicrotasks();

    expect( received.map( info => [ info.code, info.feature, info.target, info.level ] ) ).toEqual( [
        [ "parse_error", "b3d scene", scene, "error" ],
    ] );
    expect( received[0].message ).toContain( "unrecognized b3dtile metadata format" );
} );


// wasm フックは b3dtile 形式だけのもの。基底で abstract にすると
// 3D Tiles 側が空実装を置くしかない。任意メソッドにして呼び出し側を `?.` にする。
test( "B3dSceneBase leaves the wasm hook optional", () => {
    const owner = createOwnerMock();
    const scene = new B3dScene( owner, {} );

    // b3dtile 実装は持つ
    expect( typeof scene.onLoadWasmModule ).toBe( "function" );

    // 基底クラスは実装を強制しない (prototype 上に abstract の残骸が無い)
    const base_proto = Object.getPrototypeOf( Object.getPrototypeOf( scene ) );
    expect( Object.prototype.hasOwnProperty.call( base_proto, "onLoadWasmModule" ) ).toBe( false );
} );
