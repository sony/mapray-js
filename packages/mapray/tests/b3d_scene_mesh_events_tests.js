// B3dScene のメッシュイベント (meshLoaded / meshUnloaded) が、幾何を持たないタイルを含んでも対になることを見る
import B3dScene from "../dist/es/B3dScene";
import { flushMicrotasks } from "./helpers/async";
import { withLogger } from "./helpers/logs";

// wasm と WebGL に触る 3 つだけを差し替える
jest.mock( "../dist/es/WasmTool", () => {
    const WasmTool = jest.requireActual( "../dist/es/WasmTool" ).default;
    return { __esModule: true, default: class extends WasmTool {
        static createEmObjectByModule() { return Promise.resolve( {} ); }
    } };
} );
jest.mock( "../dist/es/B3dNative", () => ( { __esModule: true, default: class {} } ) );
jest.mock( "../dist/es/B3dBinary", () => {
    // クリップしない (clip_size 1) ときだけ幾何を返し、子の cube へクリップすると空になる、子孫の無いタイル
    class B3dBinaryStub {
        constructor() { this.dispose = jest.fn(); }
        isLeaf() { return true; }
        clip( _origin, size ) { return size === 1 ? { num_vertices: 7, dispose: jest.fn() } : null; }
        getTexture() { return null; }
    }
    B3dBinaryStub.create = jest.fn( () => Promise.resolve( new B3dBinaryStub() ) );
    return { __esModule: true, default: B3dBinaryStub };
} );


// _setupMetadata が受け付ける最小のメタデータ (tile_format 1 は非対応、format は 3 まで)
const METADATA = { format: 3, tile_format: 2, rho: 2, transform: [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 ] };


test( "B3dScene pairs meshLoaded and meshUnloaded for a scene with an empty tile", async () => {
    const provider = {
        init: () => Promise.resolve( METADATA ),
        requestTile: () => Promise.resolve( new ArrayBuffer( 8 ) ),
    };
    const owner = {
        viewer: withLogger( { glenv: {}, scene: { punctual_ready: false } } ),
        getWasmModule: () => ( {} ),
    };
    const scene = new B3dScene( owner, provider );
    await flushMicrotasks();

    const loaded = [];
    const unloaded = [];
    scene.addEventListenerForMeshLoaded( meshes => { loaded.push( ...meshes ); } );
    scene.addEventListenerForMeshUnloaded( meshes => { unloaded.push( ...meshes ); } );

    // MeshNode を作るのと捨てるのは描画中の走査とキャッシュの削減なので、公開 API からは起こせない。
    // 最上位の cube は幾何のあるメッシュ、子の cube は最上位のタイルをクリップした空のメッシュになる
    const root = scene._root_cube;
    root.getMeshNode( 0 );
    root.newChild( 1 ).getMeshNode( 1 );
    const mesh_nodes = root.getMeshesFlattened();
    expect( mesh_nodes.length ).toBe( 2 );
    expect( mesh_nodes.filter( node => node.hasGeometry() ).length ).toBe( 1 );

    for ( const mesh_node of mesh_nodes ) {
        mesh_node.dispose();
    }

    expect( loaded.map( mesh => mesh.num_vertices ) ).toEqual( [ 7 ] );
    expect( unloaded ).toEqual( loaded );
} );
