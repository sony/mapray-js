// キャッシュ (GPU バイト会計 / 保持量の上限 / 解放)

import GeoMath from "../dist/es/GeoMath";
import Texture from "../dist/es/Texture";
import SamplerState from "../dist/es/gpu/SamplerState";
import MeshBuffer from "../dist/es/MeshBuffer";
import Tiles3DScene from "../dist/es/3dtiles/Tiles3DScene";
import Tiles3DTileset from "../dist/es/3dtiles/Tiles3DTileset";
import Tiles3DNode from "../dist/es/3dtiles/Tiles3DNode";
import Tiles3DNodeContent from "../dist/es/3dtiles/Tiles3DNodeContent";
import FrameState from "../dist/es/3dtiles/FrameState";
import StandardTraverseTask from "../dist/es/3dtiles/StandardTraverseTask";
import ImplicitTileTraverseTask from "../dist/es/3dtiles/ImplicitTileTraverseTask";
import TileTree from "../dist/es/3dtiles/TileTree";
import StructuralMetadata from "../dist/es/3dtiles/StructuralMetadata";
import { createSceneMock, createStageMock, createFrameSceneMock, createBoxVolumeAt, createGLEnvMock, flushMicrotasks, createContentNodeMock } from "./helpers/tiles3d";


// キャッシュ削除の base 探索はフェッチを誘発しない。TileTree はリクエスト集合を traverse の直後に読むので、
// deleteCache が足したリクエストは捨てられ、探索だけが毎回空振りする。
test( "StandardTraverseTask.deleteCache does not request contents", () => {
    const tile_json = {
        asset: { version: "1.0" },
        root: {
            boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ),
            geometricError: 64,
            content: { uri: "root.glb" },
        },
    };
    const root = new Tiles3DNode( createSceneMock(), new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );
    const camera_pos = GeoMath.add3( root.getBoundingBox().getCenter(), [500, 0, 0], GeoMath.createVector3() );

    const delete_task = new StandardTraverseTask( root, new FrameState( createFrameSceneMock(), createStageMock( camera_pos ), 1 ) );
    delete_task.deleteCache();
    expect( delete_task.getRequestContents() ).toEqual( [] );

    // 同じ木を描画のために辿ればリクエストされる (探索そのものが無効なのではない)
    const render_task = new StandardTraverseTask( root, new FrameState( createFrameSceneMock(), createStageMock( camera_pos ), 1 ) );
    render_task.traverse();
    expect( render_task.getRequestContents() ).toEqual( root.contents );
} );


test( "Texture.byte_size is computed from the image dimensions", () => {
    const glenv = createGLEnvMock();

    // ミップフィルタなし → ミップマップなし → w * h * 4
    const texture = new Texture( glenv, { width: 2048, height: 1024 }, { sampler: SamplerState.LINEAR_REPEAT } );
    expect( texture.byte_size ).toBe( 2048 * 1024 * 4 );

    // dispose 後は 0
    texture.dispose();
    expect( texture.byte_size ).toBe( 0 );
} );


test( "Texture.byte_size adds one third for generated mipmaps", () => {
    const glenv = createGLEnvMock();

    // 既定 (GENERAL) は LINEAR_MIPMAP_LINEAR → ミップマップ生成 → 4/3 倍
    const texture = new Texture( glenv, { width: 512, height: 512 } );
    expect( texture.byte_size ).toBe( Math.round( 512 * 512 * 4 * 4 / 3 ) );
} );


test( "Texture.byte_size uses natural dimensions for HTMLImageElement-like sources", () => {
    const glenv = createGLEnvMock();

    // naturalWidth / naturalHeight を持つ画像は元画像の寸法でアップロードされる
    const image = { width: 100, height: 50, naturalWidth: 400, naturalHeight: 200 };
    const texture = new Texture( glenv, image, { sampler: SamplerState.LINEAR_REPEAT } );
    expect( texture.byte_size ).toBe( 400 * 200 * 4 );
} );


test( "Texture.byte_size counts a uniform color texture as one pixel", () => {
    const glenv = createGLEnvMock();

    // usage=COLOR ("@@_Usage.COLOR") は 1x1 RGBA
    const texture = new Texture( glenv, null, { usage: "@@_Usage.COLOR", color: [1, 0, 0, 1] } );
    expect( texture.byte_size ).toBe( 4 );
} );


test( "MeshBuffer.byte_size retains the byte length passed to bufferData", () => {
    const glenv = createGLEnvMock();

    const from_buffer = new MeshBuffer( glenv, new ArrayBuffer( 120 ) );
    expect( from_buffer.byte_size ).toBe( 120 );

    // typed array ビューでも byteLength が使われる ("@@_Target.INDEX" = INDEX)
    const from_view = new MeshBuffer( glenv, new Uint16Array( 30 ), { target: "@@_Target.INDEX" } );
    expect( from_view.byte_size ).toBe( 60 );

    // dispose 後は 0
    from_buffer.dispose();
    expect( from_buffer.byte_size ).toBe( 0 );
} );


/** GPU リソース集計用の TileTree を作る (ノードツリーを直接差し込む) */
function createResourceTileTree( root_node )
{
    const provider = {
        init: () => Promise.resolve( null ),
        options: {},
    };
    const tree = new TileTree( createSceneMock( undefined, { provider } ) );
    tree._root_node = root_node;
    return tree;
}


/** 集計用のノードモックを作る */
function createResourceNodeMock( mesh_data_lists, children = [] )
{
    return {
        contents: mesh_data_lists.map( list => ( { getLoadedMeshData: () => list } ) ),
        children,
    };
}


test( "TileTree.collectGpuResourceInfo totals bytes and dedupes shared textures", () => {
    const shared_texture = { byte_size: 1000 };
    const own_texture = { byte_size: 400 };

    // 同一 content 内でテクスチャを共有する 2 メッシュ
    const mesh_a = { texture: shared_texture, mesh_buffers: [ { byte_size: 100 }, { byte_size: 20 } ] };
    const mesh_b = { texture: shared_texture, mesh_buffers: [ { byte_size: 30 } ] };

    // 子ノード: 独自テクスチャのメッシュとテクスチャなしのメッシュ
    const mesh_c = { texture: own_texture, mesh_buffers: [ { byte_size: 50 } ] };
    const mesh_d = { mesh_buffers: [ { byte_size: 7 } ] };

    const child = createResourceNodeMock( [ [mesh_c, mesh_d] ] );
    const root = createResourceNodeMock( [ [mesh_a, mesh_b], [] ], [child] );

    const info = createResourceTileTree( root ).collectGpuResourceInfo();

    expect( info.texture_bytes ).toBe( 1400 );   // 共有テクスチャは 1 回だけ計上
    expect( info.buffer_bytes ).toBe( 207 );
    expect( info.texture_count ).toBe( 2 );
    expect( info.mesh_count ).toBe( 4 );
} );


test( "TileTree.collectGpuResourceInfo returns zeros before the root node is loaded", () => {
    const info = createResourceTileTree( null ).collectGpuResourceInfo();

    expect( info ).toEqual( { texture_bytes: 0, buffer_bytes: 0, texture_count: 0, mesh_count: 0 } );
} );


// 上限超過時は現在の絵に寄与していないものから解放する。描画ノードだけを working set とみなすと中間ノードや画面境界の兄弟まで捨ててちらつくので、直近 600 フレームの訪問ノードと各データセットの base は保護する。

/** 3 段 4 ノードのツリー: root(base) → c0 → g0, root → c1 */
const BUDGET_TILE_JSON = {
    asset: { version: "1.0" },
    root: {
        boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 400 ),
        geometricError: 256,
        refine: "REPLACE",
        content: { uri: "root.glb" },
        children: [
            {
                boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 200 ),
                geometricError: 64,
                content: { uri: "c0.glb" },
                children: [
                    {
                        boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ),
                        geometricError: 0,
                        content: { uri: "g0.glb" },
                    },
                ],
            },
            {
                boundingVolume: createBoxVolumeAt( 139.7501, 35.6801, 50, 200 ),
                geometricError: 64,
                content: { uri: "c1.glb" },
            },
        ],
    },
};


/** eviction 用の実物ツリー。scene だけモックにして会計の通知先を TileTree に繋ぎ、content → scene → TileTree の配線ごと検証する */
function createBudgetTileTree()
{
    let tree;
    const unloaded_uris = [];
    const scene = createSceneMock( undefined, {
        provider: { init: () => Promise.resolve( null ), options: {} },
        removeLoadMesh: ( meshes ) => {
            for ( const mesh of meshes ) {
                unloaded_uris.push( mesh.uri );
            }
        },
        addCacheBytes: ( delta ) => { tree.addCacheBytes( delta ); },
    } );

    tree = new TileTree( scene );
    const root = new Tiles3DNode( scene, new Tiles3DTileset( BUDGET_TILE_JSON ), BUDGET_TILE_JSON.root, undefined, {} );
    tree._root_node = root;

    const nodes = {
        root,
        c0: root.children[0],
        c1: root.children[1],
        g0: root.children[0].children[0],
    };

    return { tree, nodes, unloaded_uris };
}


/** content にロード済みメッシュを積む (bytes = 頂点バッファ, texture_bytes = テクスチャ) */
function loadContentMesh( content, bytes, texture_bytes = 0 )
{
    const data = {
        mesh: { uri: content.uri, dispose: () => {} },
        mesh_buffers: [ { byte_size: bytes, dispose: () => {} } ],
    };
    if ( texture_bytes > 0 ) {
        data.texture = { byte_size: texture_bytes, dispose: () => {} };
    }
    content.setLoadedMeshData( [ data ] );
    content.setStatus( "LOADED" );
}


/** 各ノードに bytes バイトのメッシュを積み、touch フレームを設定する */
function loadBudgetTree( nodes, bytes, touch )
{
    for ( const [ name, node ] of Object.entries( nodes ) ) {
        loadContentMesh( node.contents[0], bytes );
        node.touchNode( touch[name] ?? 0 );
    }
}


/** abortRequest の呼び出しを記録する RequestManager モック */
function createAbortRecordingManager()
{
    const aborted = [];
    return { aborted, abortRequest: ( content ) => { aborted.push( content.uri ); return true; } };
}


test( "content byte accounting returns to zero when the data is released", () => {
    const { tree, nodes } = createBudgetTileTree();
    const content = nodes.c0.contents[0];

    expect( tree.getCacheBytes() ).toBe( 0 );

    // 未消費の fetch バッファも常駐量に数える
    content.setRequestedMeshBuffer( new ArrayBuffer( 300 ) );
    expect( tree.getCacheBytes() ).toBe( 300 );
    expect( content.getResidentBytes() ).toBe( 300 );

    // ワーカへ渡したらバッファ分は消え、メッシュとテクスチャ分が入る
    content.setRequestedMeshBuffer( undefined );
    loadContentMesh( content, 1000, 4000 );
    expect( tree.getCacheBytes() ).toBe( 5000 );

    loadContentMesh( nodes.c1.contents[0], 500 );
    expect( tree.getCacheBytes() ).toBe( 5500 );

    content.unloadMeshData();
    nodes.c1.contents[0].unloadMeshData();
    expect( tree.getCacheBytes() ).toBe( 0 );
} );


test( "a content evicted from the cache drops its buffer, metadata and status", () => {
    const { tree, nodes } = createBudgetTileTree();
    const content = nodes.c0.contents[0];

    loadContentMesh( content, 1000 );
    content.setRequestedMeshBuffer( new ArrayBuffer( 64 ) );
    content.setBatchTable( { name: ["a"] } );
    content.setBatchTableBinary( new ArrayBuffer( 8 ) );
    content.setStructuralMetadata( StructuralMetadata.fromTransferable( { tables: [ { count: 1, columns: { h: [ 1 ] } } ] } ), 0 );

    content.evictLoadedData();

    expect( tree.getCacheBytes() ).toBe( 0 );
    expect( content.getLoadedMeshData() ).toEqual( [] );
    expect( content.getRequestedMeshBuffer() ).toBeUndefined();
    expect( content.batch_table ).toBeUndefined();
    expect( content.batch_table_binary ).toBeUndefined();
    expect( content.getStructuralMetadata() ).toBeUndefined();
    // 失敗ではないので再訪時に読み直せる状態に戻す
    expect( content.getStatus() ).toBe( "NONE" );
} );


test( "the cache budget keeps the base tile and the recently visited tiles", () => {
    const { tree, nodes, unloaded_uris } = createBudgetTileTree();
    const frame = 10000;

    // root は base なので古くても残す。c1 は直近訪問。c0 / g0 は保護窓 (600 フレーム) より前
    loadBudgetTree( nodes, 100, { root: frame - 9000, c0: frame - 5000, c1: frame - 10, g0: frame - 2000 } );
    expect( tree.getCacheBytes() ).toBe( 400 );

    // 上限 1 バイト: 解放できるものは全部解放する
    tree.reduceCacheIfNecessary( 1, frame, createAbortRecordingManager() );

    // base (root) と直近訪問 (c1) は残る = 絵は変わらない
    expect( nodes.root.contents[0].getLoadedMeshData() ).toHaveLength( 1 );
    expect( nodes.c1.contents[0].getLoadedMeshData() ).toHaveLength( 1 );
    expect( nodes.c0.contents[0].getLoadedMeshData() ).toEqual( [] );
    expect( nodes.g0.contents[0].getLoadedMeshData() ).toEqual( [] );

    expect( unloaded_uris.sort() ).toEqual( [ "c0.glb", "g0.glb" ] );
    expect( tree.getCacheBytes() ).toBe( 200 );
} );


test( "the cache budget evicts in visit order and stops at the low water mark", () => {
    const { tree, nodes, unloaded_uris } = createBudgetTileTree();
    const frame = 10000;

    // 3 つとも解放候補。訪問が古い順に g0 → c0 → c1
    loadBudgetTree( nodes, 100, { root: frame, c0: frame - 3000, c1: frame - 1000, g0: frame - 9000 } );
    expect( tree.getCacheBytes() ).toBe( 400 );

    // 上限 350 → 低水位 315。最も古い 1 件 (100 バイト) を捨てれば足りる
    tree.reduceCacheIfNecessary( 350, frame, createAbortRecordingManager() );

    expect( unloaded_uris ).toEqual( [ "g0.glb" ] );
    expect( tree.getCacheBytes() ).toBe( 300 );
    expect( nodes.c0.contents[0].getLoadedMeshData() ).toHaveLength( 1 );
    expect( nodes.c1.contents[0].getLoadedMeshData() ).toHaveLength( 1 );
} );


test( "the cache budget frees down to the low water mark, not just under the limit", () => {
    const { tree, nodes, unloaded_uris } = createBudgetTileTree();
    const frame = 10000;

    loadBudgetTree( nodes, 100, { root: frame, c0: frame - 3000, c1: frame - 1000, g0: frame - 9000 } );

    // 上限 320 → 低水位 288。1 件 (400→300) では低水位に届かないので 2 件目まで進む。
    // 上限ちょうどで止めると、次のロード 1 件で毎フレーム解放が走る
    tree.reduceCacheIfNecessary( 320, frame, createAbortRecordingManager() );

    expect( unloaded_uris ).toEqual( [ "g0.glb", "c0.glb" ] );
    expect( tree.getCacheBytes() ).toBe( 200 );
} );


test( "the cache budget protects tiles visited within the hysteresis window", () => {
    const { tree, nodes, unloaded_uris } = createBudgetTileTree();
    const frame = 10000;

    // 600 フレームの境界: c0 は 600 フレーム前 (保護)、g0 は 601 フレーム前 (対象)
    loadBudgetTree( nodes, 100, { root: frame, c0: frame - 600, c1: frame - 600, g0: frame - 601 } );

    tree.reduceCacheIfNecessary( 1, frame, createAbortRecordingManager() );

    expect( unloaded_uris ).toEqual( [ "g0.glb" ] );
    // 予算を下回れなくても保護対象は捨てない (絵の正しさ優先の soft cap)
    expect( tree.getCacheBytes() ).toBe( 300 );
} );


test( "the cache budget drops the render tile lists even when evictLoadedData throws", () => {
    const { tree, nodes } = createBudgetTileTree();
    const frame = 10000;

    // 訪問が古い順に c0 (解放できる) → g0 (投げる)
    loadBudgetTree( nodes, 100, { root: frame, c0: frame - 9000, c1: frame, g0: frame - 3000 } );
    nodes.g0.contents[0].evictLoadedData = () => { throw new Error( "evict boom" ); };
    tree._render_tile_list = [ {} ];

    expect( () => tree.reduceCacheIfNecessary( 1, frame, createAbortRecordingManager() ) ).toThrow( "evict boom" );

    expect( nodes.c0.contents[0].getLoadedMeshData() ).toEqual( [] );
    expect( tree._render_tile_list ).toBeNull();
} );


test( "the cache budget does not walk the tree while it is under the limit", () => {
    const { tree, nodes } = createBudgetTileTree();

    loadBudgetTree( nodes, 100, { root: 0, c0: 0, c1: 0, g0: 0 } );

    // 毎フレーム呼ばれるので、超過していないときは走査しない (判定は O(1))
    const spy = jest.spyOn( nodes.c0, "contents", "get" );
    try {
        tree.reduceCacheIfNecessary( 1000, 5000, createAbortRecordingManager() );
        expect( spy ).not.toHaveBeenCalled();
    }
    finally {
        spy.mockRestore();
    }
} );


test( "the cache budget is disabled by an infinite limit", () => {
    const { tree, nodes, unloaded_uris } = createBudgetTileTree();
    const frame = 100000;

    loadBudgetTree( nodes, 100, { root: 0, c0: 0, c1: 0, g0: 0 } );

    tree.reduceCacheIfNecessary( Number.POSITIVE_INFINITY, frame, createAbortRecordingManager() );

    expect( unloaded_uris ).toEqual( [] );
    expect( tree.getCacheBytes() ).toBe( 400 );
} );


test( "the cache budget aborts an in-flight fetch instead of evicting it", () => {
    const { tree, nodes, unloaded_uris } = createBudgetTileTree();
    const frame = 10000;

    loadBudgetTree( nodes, 100, { root: frame, c0: frame - 3000, c1: frame, g0: frame - 9000 } );

    // g0 は fetch 中 (解放するメッシュは無い)。最も古いので最初に処理される
    const in_flight = nodes.g0.contents[0];
    in_flight.unloadMeshData();
    in_flight.setStatus( "LOADING" );
    unloaded_uris.length = 0;   // 準備で出たイベントは数えない

    const manager = createAbortRecordingManager();
    tree.reduceCacheIfNecessary( 1, frame, manager );

    expect( manager.aborted ).toEqual( [ "g0.glb" ] );
    // 中断しただけで LOADING を壊さない (完了通知の受け手は RequestManager)
    expect( in_flight.getStatus() ).toBe( "LOADING" );
    expect( unloaded_uris ).toEqual( [ "c0.glb" ] );
} );


test( "the cache budget drops the cached tile lists it invalidated", () => {
    const { tree, nodes } = createBudgetTileTree();
    const frame = 10000;

    loadBudgetTree( nodes, 100, { root: frame, c0: frame - 3000, c1: frame, g0: frame } );

    // 解放対象の content のメッシュを含むリストを作らせる
    tree._render_nodes = [ nodes.c0 ];
    expect( tree.getRenderTileList() ).toHaveLength( 1 );

    tree.reduceCacheIfNecessary( 1, frame, createAbortRecordingManager() );

    // 解放済み TileMeshData への参照を残さない
    expect( tree.getRenderTileList() ).toEqual( [] );
} );


// 既定は上限なし。3D Tiles は解放すると再取得が要るので、上限は opt-in の安全弁にする
test( "Tiles3DScene keeps every loaded tile by default and takes the cache limit as an opt-in", () => {
    expect( Tiles3DScene.DEFAULT_MAX_CACHE_BYTES ).toBe( Number.POSITIVE_INFINITY );

    const scene = Object.create( Tiles3DScene.prototype );
    scene._max_cache_bytes = Tiles3DScene.DEFAULT_MAX_CACHE_BYTES;
    expect( scene.max_cache_bytes ).toBe( Number.POSITIVE_INFINITY );

    scene.setMaxCacheBytes( 32 * 1024 * 1024 );
    expect( scene.max_cache_bytes ).toBe( 32 * 1024 * 1024 );
} );


// 訪問・保護・剪定の窓は実フレーム単位。draw() が 1 フレームに何回呼ばれても
// (structure / main / pick) 進むのは endFrame の 1 回だけ
test( "Tiles3DScene.endFrame advances the frame counter once per frame", () => {
    const scene = Object.create( Tiles3DScene.prototype );

    scene._canceled = false;
    scene._frame_count = 123;
    scene._camera_pos = GeoMath.createVector3();
    scene._max_cache_bytes = Number.POSITIVE_INFINITY;
    scene._frame_state = {};
    scene._tile_tree = { resetTraversalReuse: () => {}, reduceCacheIfNecessary: () => {} };
    scene._owner = { viewer: { debug_stats: null, camera: { view_to_gocs: GeoMath.setIdentity( GeoMath.createMatrix() ) } } };
    scene._request_manager = { update: () => {}, getRequestedMeshContents: () => [] };
    scene._mesh_loader = { update: () => {} };
    scene._attribution = { update: () => {} };

    scene.endFrame();
    expect( scene._frame_count ).toBe( 124 );
} );


// 間隔ごとの剪定はデータを持つ部分木を外さない。外すと再取得になり、
// 周回カメラで戻ってきた建物が消える
test( "the interval cache pass keeps subtrees that hold tile data and prunes empty ones", () => {
    const { tree, nodes, unloaded_uris } = createBudgetTileTree();
    nodes.g0.markAsLoadedTilesetRoot();    // 外部 tileset の根 = 読み直せる = 剪定で外せる子
    const g0 = nodes.g0.contents[0];
    loadContentMesh( nodes.root.contents[0], 100 );    // 剪定は base (ロード済みの根) の下を歩く
    loadContentMesh( g0, 1000 );
    for ( const node of Object.values( nodes ) ) node.touchNode( 0 );

    const camera_pos = GeoMath.add3( nodes.root.getBoundingBox().getCenter(), [500, 0, 0], GeoMath.createVector3() );
    const run = () => {
        const task = new StandardTraverseTask( nodes.root, new FrameState( createFrameSceneMock(), createStageMock( camera_pos ), 1000 ) );
        task.deleteCache();
    };

    // ロード済みの g0 を持つ c0 配下は、1000 フレーム未訪問でも残る
    run();
    expect( nodes.c0.children ).toContain( nodes.g0 );
    expect( g0.getStatus() ).toBe( "LOADED" );
    expect( tree.getCacheBytes() ).toBe( 1100 );
    expect( unloaded_uris ).toEqual( [] );

    // ロード中 (fetch 済みバッファ保持) でも残る
    g0.unloadMeshData();
    g0.setStatus( "LOADING" );
    g0.setRequestedMeshBuffer( new ArrayBuffer( 16 ) );
    run();
    expect( nodes.c0.children ).toContain( nodes.g0 );
    expect( g0.getStatus() ).toBe( "LOADING" );

    // データが無くなれば外れる。直書きの子 (c0 / c1) は読み直せないので残る
    g0.setRequestedMeshBuffer( undefined );
    g0.setStatus( "NONE" );
    run();
    expect( nodes.c0.children ).not.toContain( nodes.g0 );
    expect( nodes.root.children ).toEqual( [ nodes.c0, nodes.c1 ] );
} );


test( "ImplicitTileTraverseTask.deleteCache keeps subtrees that hold tile data", () => {
    const { tree, nodes } = createBudgetTileTree();
    nodes.g0.setImplicitTileInfo( { level: 2, morton_index: 0, subtree_indices: [] } );   // 読み直せる子
    const g0 = nodes.g0.contents[0];
    loadContentMesh( nodes.root.contents[0], 100 );
    loadContentMesh( g0, 1000 );
    for ( const node of Object.values( nodes ) ) node.touchNode( 0 );

    const far_pos = GeoMath.add3( nodes.root.getBoundingBox().getCenter(), [500000, 0, 0], GeoMath.createVector3() );
    const tile_tree = { getRootNode: () => nodes.root, requestSubtree: () => {} };
    const run = () => {
        const task = new ImplicitTileTraverseTask(
            /** @type {any} */ ( tile_tree ),
            new FrameState( createFrameSceneMock(), createStageMock( far_pos ), 1000 )
        );
        task.deleteCache();
    };

    run();
    expect( nodes.c0.children ).toContain( nodes.g0 );
    expect( g0.getStatus() ).toBe( "LOADED" );
    expect( tree.getCacheBytes() ).toBe( 1100 );

    g0.unloadMeshData();
    g0.setStatus( "NONE" );
    run();
    expect( nodes.c0.children ).not.toContain( nodes.g0 );
} );


test( "Tiles3DScene.endFrame applies the cache limit to the tile tree", () => {
    const scene = Object.create( Tiles3DScene.prototype );
    const reduce_calls = [];

    scene._canceled = false;
    scene._frame_count = 123;
    scene._camera_pos = GeoMath.createVector3();
    scene._max_cache_bytes = 4096;
    scene._frame_state = {};
    scene._tile_tree = {
        resetTraversalReuse: () => {},
        reduceCacheIfNecessary: ( ...args ) => { reduce_calls.push( args ); },
    };
    scene._owner = { viewer: { debug_stats: null, camera: { view_to_gocs: GeoMath.setIdentity( GeoMath.createMatrix() ) } } };
    scene._request_manager = { update: () => {}, getRequestedMeshContents: () => [] };
    scene._mesh_loader = { update: () => {} };
    scene._attribution = { update: () => {} };

    scene.endFrame();

    expect( reduce_calls ).toEqual( [ [ 4096, 123, scene._request_manager ] ] );
} );


// tileset.json / schema は RequestManager を通らないので、TileTree が
// 自分の中断信号を持ってシーン破棄で止める
test( "TileTree aborts the tileset requests it owns on cancel", async () => {
    let init_signal;
    const content_signals = [];
    const tile_json = {
        asset: { version: "1.0" },
        schemaUri: "schema.json",
        root: {
            boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ),
            geometricError: 64,
            content: { uri: "root.glb" },
        },
    };
    const provider = {
        init: ( options ) => {
            init_signal = options?.signal;
            return Promise.resolve( { tile_json, attributions: [] } );
        },
        requestContent: ( uri, type, options ) => {
            content_signals.push( options?.signal );
            return Promise.resolve( { classes: {} } );
        },
        options: { relative_content_path: false },
    };
    const tree = new TileTree( createSceneMock( undefined, { provider } ) );
    await flushMicrotasks();
    await flushMicrotasks();

    expect( init_signal ).toBeInstanceOf( AbortSignal );
    // schemaUri も同じ信号 (1 回の cancel で tileset 構築の全リクエストが止まる)
    expect( content_signals[0] ).toBe( init_signal );
    expect( init_signal.aborted ).toBe( false );

    tree.cancel();
    expect( init_signal.aborted ).toBe( true );
} );


test( "Tiles3DNodeContent.disposeMeshData frees GPU resources once per shared texture", () => {
    const { node } = createContentNodeMock();
    const content = new Tiles3DNodeContent( node, { uri: "tile.b3dm" } );

    const makeDisposable = () => ( { dispose_count: 0, dispose() { ++this.dispose_count; } } );

    // 2 メッシュがテクスチャを共有する
    const shared_texture = makeDisposable();
    const mesh_a = makeDisposable();
    const mesh_b = makeDisposable();
    const buffers_a = [ makeDisposable(), makeDisposable() ];
    const buffers_b = [ makeDisposable() ];

    content.setLoadedMeshData( [
        { mesh: mesh_a, texture: shared_texture, mesh_buffers: buffers_a },
        { mesh: mesh_b, texture: shared_texture, mesh_buffers: buffers_b },
    ] );

    content.disposeMeshData();

    // 共有テクスチャは 1 回だけ破棄される
    expect( shared_texture.dispose_count ).toBe( 1 );
    expect( mesh_a.dispose_count ).toBe( 1 );
    expect( mesh_b.dispose_count ).toBe( 1 );
    for ( const buffer of [...buffers_a, ...buffers_b] ) {
        expect( buffer.dispose_count ).toBe( 1 );
    }

    // メッシュデータは切り離される
    expect( content.getLoadedMeshData() ).toEqual( [] );
} );


test( "Tiles3DNodeContent.unloadMeshData frees GPU resources and fires the event first", () => {
    // 上限超過の解放 (reduceCacheIfNecessary) の unload でも GPU 実解放が走ること。
    // 参照を切るだけだと GPU メモリが累積して context lost に至る。
    let disposed_before_event = false;
    const texture = { dispose_count: 0, dispose() { ++this.dispose_count; } };
    const { node } = createContentNodeMock( () => {
        disposed_before_event = texture.dispose_count > 0;
    } );
    const content = new Tiles3DNodeContent( node, { uri: "tile.b3dm" } );

    const mesh = { dispose_count: 0, dispose() { ++this.dispose_count; } };
    const buffer = { dispose_count: 0, dispose() { ++this.dispose_count; } };
    content.setLoadedMeshData( [ { mesh, texture, mesh_buffers: [ buffer ] } ] );

    content.unloadMeshData();

    expect( texture.dispose_count ).toBe( 1 );
    expect( mesh.dispose_count ).toBe( 1 );
    expect( buffer.dispose_count ).toBe( 1 );
    // リスナーは生きたメッシュに触れる (破棄はイベントの後)
    expect( disposed_before_event ).toBe( false );
    expect( content.getLoadedMeshData() ).toEqual( [] );

    // 二重呼び出しは何もしない
    content.unloadMeshData();
    expect( texture.dispose_count ).toBe( 1 );
} );


test( "Tiles3DNodeContent.setLoadedMeshData disposes the data it overwrites", () => {
    const { node } = createContentNodeMock();
    const content = new Tiles3DNodeContent( node, { uri: "tile.b3dm" } );

    const makeDisposable = () => ( { dispose_count: 0, dispose() { ++this.dispose_count; } } );
    const old_texture = makeDisposable();
    const old_mesh = makeDisposable();
    const old_buffer = makeDisposable();
    content.setLoadedMeshData( [ { mesh: old_mesh, texture: old_texture, mesh_buffers: [ old_buffer ] } ] );

    const new_mesh = makeDisposable();
    content.setLoadedMeshData( [ { mesh: new_mesh, mesh_buffers: [] } ] );

    // 旧データの GPU 資源は解放され、新データは生きている
    expect( old_texture.dispose_count ).toBe( 1 );
    expect( old_mesh.dispose_count ).toBe( 1 );
    expect( old_buffer.dispose_count ).toBe( 1 );
    expect( new_mesh.dispose_count ).toBe( 0 );
    expect( content.getLoadedMeshData().length ).toBe( 1 );
} );


test( "TileTree.disposeAllMeshData disposes every mesh content on the tree", () => {
    const disposed = [];
    const makeContent = ( type, name ) => ( {
        getType: () => type,
        disposeMeshData: () => { disposed.push( name ); },
    } );

    const child = {
        contents: [ makeContent( "MESH", "child_mesh" ) ],
        children: [],
    };
    const root = {
        contents: [ makeContent( "MESH", "root_mesh" ), makeContent( "TILE", "root_tile" ) ],
        children: [child],
    };

    createResourceTileTree( root ).disposeAllMeshData();

    // TILE content は対象外
    expect( disposed ).toEqual( ["root_mesh", "child_mesh"] );
} );


test( "Tiles3DNodeContent disposes and accounts PBR map textures, not just base color", () => {
    const { node, accounting } = createContentNodeMock();
    const content = new Tiles3DNodeContent( node, { uri: "tile.b3dm" } );

    const makeTexture = ( byte_size ) => ( {
        byte_size,
        dispose_count: 0,
        dispose() { ++this.dispose_count; },
    } );

    const base   = makeTexture( 100 );
    const mr     = makeTexture( 200 );
    const normal = makeTexture( 400 );
    const occ    = makeTexture( 800 );
    const emis   = makeTexture( 1600 );
    const mesh   = { dispose_count: 0, dispose() { ++this.dispose_count; } };

    content.setLoadedMeshData( [ {
        mesh,
        texture: base,
        mesh_buffers: [],
        material: {
            maps: {
                shader_bits: 15,
                metallic_roughness: mr,
                normal: normal,
                occlusion: occ,
                emissive: emis,
            },
        },
    } ] );

    // baseColor だけを数えると 100 になり、キャッシュ上限が効いていても
    // GPU メモリだけが増え続ける
    expect( accounting.cache_bytes ).toBe( 100 + 200 + 400 + 800 + 1600 );

    content.unloadMeshData();

    for ( const texture of [ base, mr, normal, occ, emis ] ) {
        expect( texture.dispose_count ).toBe( 1 );
    }
    expect( accounting.cache_bytes ).toBe( 0 );
} );


test( "Tiles3DNodeContent counts a texture shared between base color and a PBR map once", () => {
    const { node, accounting } = createContentNodeMock();
    const content = new Tiles3DNodeContent( node, { uri: "tile.b3dm" } );

    const shared = { byte_size: 512, dispose_count: 0, dispose() { ++this.dispose_count; } };
    const mesh = { dispose_count: 0, dispose() { ++this.dispose_count; } };

    content.setLoadedMeshData( [ {
        mesh,
        texture: shared,
        mesh_buffers: [],
        material: { maps: { shader_bits: 1, occlusion: shared } },
    } ] );

    expect( accounting.cache_bytes ).toBe( 512 );

    content.unloadMeshData();
    expect( shared.dispose_count ).toBe( 1 );
} );


// 外部 tileset の根を剪定で外したら、参照元の JSON content を読み直せる状態に戻す。
// LOADED のまま残すと、走査は子の無いロード済み JSON ノードとして降りるだけで、その枝が二度と戻らない
test( "clearChildNode resets the external tileset content of a kept child whose loaded root it drops", () => {
    const scene = createSceneMock();
    const tile_json = {
        asset: { version: "1.0" },
        root: {
            boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ),
            geometricError: 64,
            content: { uri: "a.glb" },
            children: [
                {
                    boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 50 ),
                    geometricError: 32,
                    content: { uri: "external.json" },
                },
            ],
        },
    };
    const tileset = new Tiles3DTileset( tile_json );
    const node_a = new Tiles3DNode( scene, tileset, tile_json.root, undefined, {} );
    const node_b = node_a.children[0];

    const external_json = {
        asset: { version: "1.0" },
        root: {
            boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 50 ),
            geometricError: 16,
            content: { uri: "external_root.glb" },
        },
    };
    const external_root = new Tiles3DNode( scene, new Tiles3DTileset( external_json, tileset ), external_json.root, node_b, {} );
    external_root.markAsLoadedTilesetRoot();
    node_b.children.push( external_root );
    node_b.contents[0].setStatus( "LOADED" );

    node_a.clearChildNode();

    expect( node_a.children ).toEqual( [ node_b ] );
    expect( node_b.children ).toEqual( [] );
    expect( node_b.contents[0].getStatus() ).toBe( "NONE" );
} );
