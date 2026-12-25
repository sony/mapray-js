// 走査 (SSE 選択 / 視錐台 / 距離範囲 / パス間再利用)

import fs from "node:fs";
import path from "node:path";
import GeoMath, { GeoPoint } from "../dist/es/GeoMath";
import Tiles3DScene from "../dist/es/3dtiles/Tiles3DScene";
import { getItrf, itrfToGocs } from "../dist/es/3dtiles/TileGeometry";
import Tiles3DTileset from "../dist/es/3dtiles/Tiles3DTileset";
import Tiles3DNode from "../dist/es/3dtiles/Tiles3DNode";
import FrameState from "../dist/es/3dtiles/FrameState";
import Camera from "../dist/es/Camera";
import StandardTraverseTask from "../dist/es/3dtiles/StandardTraverseTask";
import ImplicitTileTraverseTask from "../dist/es/3dtiles/ImplicitTileTraverseTask";
import ImplicitTileTree from "../dist/es/3dtiles/ImplicitTileTree";
import TileTree from "../dist/es/3dtiles/TileTree";
import { createSceneMock, createStageMock, createFrameSceneMock, createBoxVolumeAt, flushMicrotasks } from "./helpers/tiles3d";


// ADD refine が traversal で親も描画対象になる
test( "StandardTraverseTask keeps ADD parent when child is selected", () => {
    const scene = createSceneMock();
    const tile_json = {
        asset: { version: "1.0" },
        root: {
            boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ),
            geometricError: 64,
            refine: "ADD",
            content: { uri: "root.glb" },
            children: [
                {
                    boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 50 ),
                    geometricError: 0,
                    content: { uri: "child.glb" },
                },
            ],
        },
    };
    const root = new Tiles3DNode( scene, new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );
    const markLoaded = ( node ) => {
        for ( const content of node.contents ) {
            content.setStatus( "LOADED" );
        }
        for ( const child of node.children ) {
            markLoaded( child );
        }
    };
    markLoaded( root );

    const center = root.getBoundingBox().getCenter();
    const near_pos = GeoMath.add3( center, [500, 0, 0], GeoMath.createVector3() );
    const task = new StandardTraverseTask( root, new FrameState( createFrameSceneMock(), createStageMock( near_pos ), 1 ) );
    task.traverse();

    const rendered = task.getRenderNodes();
    expect( rendered ).toContain( root.children[0] );
    expect( rendered ).toContain( root );
} );


/** LOADED 状態の mesh content を持つ 2 レベルのツリーを作る */
function createLoadedTree()
{
    const scene = createSceneMock();
    const tile_json = {
        asset: { version: "1.0" },
        root: {
            boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ),
            geometricError: 64,
            refine: "REPLACE",
            content: { uri: "root.glb" },
            children: [
                {
                    boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 50 ),
                    geometricError: 0,
                    content: { uri: "child.glb" },
                },
            ],
        },
    };
    const tileset = new Tiles3DTileset( tile_json );
    const root = new Tiles3DNode( scene, tileset, tile_json.root, undefined, {} );

    // 全 content をロード済みにする
    const markLoaded = ( node ) => {
        for ( const content of node.contents ) {
            content.setStatus( "LOADED" );
        }
        for ( const child of node.children ) {
            markLoaded( child );
        }
    };
    markLoaded( root );

    return root;
}


test( "FrameState.getScreenSpaceError decreases with distance", () => {
    const root = createLoadedTree();
    const center = root.getBoundingBox().getCenter();

    const near_pos = GeoMath.add3( center, [500, 0, 0], GeoMath.createVector3() );
    const far_pos = GeoMath.add3( center, [50000, 0, 0], GeoMath.createVector3() );

    const near_state = new FrameState( createFrameSceneMock(), createStageMock( near_pos ), 1 );
    const far_state = new FrameState( createFrameSceneMock(), createStageMock( far_pos ), 1 );

    const near_sse = near_state.getScreenSpaceError( root );
    const far_sse = far_state.getScreenSpaceError( root );

    expect( near_sse ).toBeGreaterThan( far_sse );
} );


/** 描画に使う投影 (Camera.getCanvasToView) で、キャンバス上端の画素が見る方向から縦の半画角の tan を取る */
function verticalHalfTan( width, height, fov )
{
    const camera = new Camera( { width, height } );
    camera.fov = fov;
    camera.near = 1;
    const m = camera.getCanvasToView( GeoMath.createMatrix() );
    // キャンバス座標 (x, 0, 0, 1) を写した同次座標の y と z (x に依らない)
    const y = m[13] / m[15];
    const z = m[14] / m[15];
    return y / -z;
}


// camera.fov は対角の画角。画面の高さと組む SSE は、描画の投影と同じ縦の画角で測る
test.each( [
    [ "a landscape canvas", 600, 400 ],
    [ "a portrait canvas", 400, 600 ],
    [ "a wide canvas", 1920, 1080 ],
] )( "FrameState.getScreenSpaceError uses the vertical angle of the rendering projection on %s", ( _label, width, height ) => {
    const root = createLoadedTree();
    const center = root.getBoundingBox().getCenter();
    const pos = GeoMath.add3( center, [50000, 0, 0], GeoMath.createVector3() );
    const fov = 60;

    const state = new FrameState( createFrameSceneMock(), createStageMock( pos, height, fov, [], width ), 1 );

    const distance = root.getBoundingBox().getDistance( pos );
    const expected = root.getGeometricError() * height / ( distance * 2 * verticalHalfTan( width, height, fov ) );
    expect( state.getScreenSpaceError( root ) ).toBeCloseTo( expected, 9 );
} );


// 描画はタイルを vertical_offset だけ上へずらす。判定がずらす前の箱を見ると、
// 近づいたときに、画面に入っているタイルを視錐台の外とみなして描かなくなる。
describe( "FrameState follows the vertical offset of the scene", () => {

    const sceneWithOffset = ( vertical_offset ) => ( { ...createFrameSceneMock(), vertical_offset } );

    const createDistanceBox = ( center, size ) => ( {
        getCenter: () => center,
        getSize: () => size,
        isVisible: () => true,
        getDistance: ( point ) => {
            const dx = Math.max( Math.abs( point[0] - center[0] ) - size[0] / 2, 0 );
            const dy = Math.max( Math.abs( point[1] - center[1] ) - size[1] / 2, 0 );
            const dz = Math.max( Math.abs( point[2] - center[2] ) - size[2] / 2, 0 );
            return Math.sqrt( dx * dx + dy * dy + dz * dz );
        },
    } );

    const createTraversalNode = ( box, children = [], status = "LOADED", refine = "REPLACE", implicit_info ) => {
        const content = { uri: "tile.glb", getType: () => "TILE", getStatus: () => status };
        return {
            children,
            contents: [ content ],
            getBoundingBox: () => box,
            getGeometricError: () => 1e9,
            getRefine: () => refine,
            isInViewerRequestVolume: () => true,
            hasMeshContent: () => true,
            allContentLoaded: () => status === "LOADED",
            allContentSettled: () => status === "LOADED",
            hasValidContent: () => true,
            hasJsonContent: () => false,
            hasUnresolvedContent: () => false,
            hasOnlyFailedContent: () => false,
            hasLoadedSplat: () => false,
            getImplicitTileInfo: () => implicit_info,
            touchNode: () => {},
        };
    };

    const expectTraversalSelectsChild = ( scene, camera_pos, root, child ) => {
        root.children.push( child );
        child.parent = root;
        const task = new StandardTraverseTask(
            root,
            new FrameState( scene, createStageMock( camera_pos ), 1 )
        );
        task.traverse();
        expect( task.getRenderNodes() ).toEqual( [ child ] );
    };

    /** 箱の中心から上へ 250 m の平面。上側だけを視錐台の内側とする */
    const createPlaneAboveBox = ( root ) => {
        const center = root.getBoundingBox().getCenter();
        const up = GeoMath.normalize3( center, GeoMath.createVector3() );
        const point = GeoMath.add3( center, GeoMath.scale3( 250, up, GeoMath.createVector3() ), GeoMath.createVector3() );
        return [ up[0], up[1], up[2], -GeoMath.dot3( up, point ) ];
    };

    test( "isNodeVisible culls a box below the frustum when the scene has no offset", () => {
        const root = createLoadedTree();
        const pos = GeoMath.add3( root.getBoundingBox().getCenter(), [ 0, 0, 1000 ], GeoMath.createVector3() );
        const state = new FrameState( sceneWithOffset( 0 ), createStageMock( pos, 400, 60, [ createPlaneAboveBox( root ) ] ), 1 );
        expect( state.isNodeVisible( root ) ).toBe( false );
    } );

    test( "isNodeVisible keeps a box that the vertical offset lifts into the frustum", () => {
        const root = createLoadedTree();
        const pos = GeoMath.add3( root.getBoundingBox().getCenter(), [ 0, 0, 1000 ], GeoMath.createVector3() );
        // 箱の半分の大きさは 100 m なので、300 m 上げると平面より上に出る
        const state = new FrameState( sceneWithOffset( 300 ), createStageMock( pos, 400, 60, [ createPlaneAboveBox( root ) ] ), 1 );
        expect( state.isNodeVisible( root ) ).toBe( true );
    } );

    test( "isNodeVisible keeps an ancestor when a descendant offset moves into the frustum", () => {
        // 中心が 500 km 離れた子を親箱の Y 面に置き、中心方向のオフセット差で子だけが面を越える。
        const earth_radius = 6378137; // WGS84 の長半径 (TileGeometry.getItrf と同じ)
        const child_y = 500000;
        const child_x = Math.sqrt( earth_radius * earth_radius - child_y * child_y );
        const root = {
            children: [],
            getBoundingBox: () => ({
                getCenter: () => [ earth_radius, 0, 0 ],
                getSize: () => [ 40000, 1000002, 2 ],
                isVisible: planes => planes.every( plane => {
                    const radius = 20000 * Math.abs( plane[0] ) +
                                   500001 * Math.abs( plane[1] ) +
                                   Math.abs( plane[2] );
                    return plane[0] * earth_radius + plane[3] > -radius;
                } ),
                getDistance: () => 0,
            }),
            isInViewerRequestVolume: () => true,
            hasJsonContent: () => false,
            hasUnresolvedContent: () => false,
            getImplicitTileInfo: () => undefined,
        };
        const child = {
            children: [],
            getBoundingBox: () => ({
                getCenter: () => [ child_x, child_y, 0 ],
                getSize: () => [ 2, 2, 2 ],
                isVisible: planes => planes.every( plane =>
                    plane[0] * child_x + plane[1] * child_y + plane[3] >
                    -( Math.abs( plane[0] ) + Math.abs( plane[1] ) + Math.abs( plane[2] ) ) ),
                getDistance: () => 0,
            }),
            isInViewerRequestVolume: () => true,
            hasJsonContent: () => false,
            hasUnresolvedContent: () => false,
            getImplicitTileInfo: () => undefined,
        };
        root.children.push( child );
        const plane = [ 0, 1, 0, -( child_y + 1.5 ) ];
        const stage = createStageMock( [ earth_radius, 0, 1000 ], 400, 60, [ plane ] );
        const state = new FrameState( sceneWithOffset( 37 ), stage, 1 );

        expect( state.isNodeVisible( child ) ).toBe( true );
        expect( state.isNodeVisibleForTraversal( root ) ).toBe( true );
    } );

    test.each( [ "LOADED", "NONE" ] )(
        "does not render or request an out-of-range leaf beyond max_distance (%s)",
        status => {
            const earth_radius = 6378137;
            const leaf = createTraversalNode(
                createDistanceBox( [ earth_radius, 0, 0 ], [ 2, 2, 2 ] ),
                [],
                status
            );
            const task = new StandardTraverseTask(
                leaf,
                new FrameState(
                    { ...sceneWithOffset( 37 ), max_distance: 150 },
                    createStageMock( [ 6378375, 0, 0 ] ),
                    1
                )
            );

            task.traverse();

            expect( task.getRenderNodes() ).toEqual( [] );
            expect( task.getRequestContents() ).toEqual( [] );
        }
    );

    test.each( [ "LOADED", "NONE" ] )(
        "does not render or request an out-of-range leaf inside min_distance (%s)",
        status => {
            const earth_radius = 6378137;
            const leaf = createTraversalNode(
                createDistanceBox( [ earth_radius, 0, 0 ], [ 2, 2, 2 ] ),
                [],
                status
            );
            const task = new StandardTraverseTask(
                leaf,
                new FrameState(
                    { ...sceneWithOffset( 37 ), min_distance: 50 },
                    createStageMock( [ earth_radius + 37, 0, 0 ] ),
                    1
                )
            );

            task.traverse();

            expect( task.getRenderNodes() ).toEqual( [] );
            expect( task.getRequestContents() ).toEqual( [] );
        }
    );

    test( "traversal keeps a parent when an offset child is within max_distance", () => {
        const earth_radius = 6378137;
        const child_y = 500000;
        const child_x = Math.sqrt( earth_radius * earth_radius - child_y * child_y );
        const root = createTraversalNode( createDistanceBox(
            [ earth_radius, 0, 0 ], [ 40000, 1000002, 2 ]
        ) );
        const child = createTraversalNode( createDistanceBox(
            [ child_x, child_y, 0 ], [ 2, 2, 2 ]
        ) );
        const camera_pos = [
            child_x + 37 * child_x / earth_radius,
            child_y + 101,
            0,
        ];

        // 親の最近点は 100 m、オフセット後の子は約 97.1 m。
        expectTraversalSelectsChild(
            { ...sceneWithOffset( 37 ), max_distance: 99 },
            camera_pos,
            root,
            child
        );
    } );

    test( "traversal keeps a parent when an offset child reaches min_distance", () => {
        const earth_radius = 6378137;
        const root = createTraversalNode( createDistanceBox(
            [ earth_radius, 0, 0 ], [ 4, 1000002, 4 ]
        ) );
        const child = createTraversalNode( createDistanceBox(
            [ earth_radius, 500000, 0 ], [ 2, 2, 2 ]
        ) );

        // 親の最遠距離は約 500051 m、オフセット後の子は約 500055 m。
        expectTraversalSelectsChild(
            { ...sceneWithOffset( 37 ), min_distance: 500053 },
            [ earth_radius + 37, -50, 0 ],
            root,
            child
        );
    } );

    test( "traversal does not render an out-of-range ADD parent", () => {
        const earth_radius = 6378137;
        const child_y = 500000;
        const child_x = Math.sqrt( earth_radius * earth_radius - child_y * child_y );
        const root = createTraversalNode(
            createDistanceBox( [ earth_radius, 0, 0 ], [ 40000, 1000002, 2 ] ),
            [],
            "LOADED",
            "ADD"
        );
        const child = createTraversalNode(
            createDistanceBox( [ child_x, child_y, 0 ], [ 2, 2, 2 ] )
        );
        const camera_pos = [
            child_x + 37 * child_x / earth_radius,
            child_y + 101,
            0,
        ];

        expectTraversalSelectsChild(
            { ...sceneWithOffset( 37 ), max_distance: 99 },
            camera_pos,
            root,
            child
        );
    } );

    test( "implicit traversal requests an out-of-range expandable tile without rendering it", () => {
        const earth_radius = 6378137;
        const leaf = createTraversalNode(
            createDistanceBox( [ earth_radius, 0, 0 ], [ 2, 2, 2 ] ),
            [],
            "LOADED",
            "REPLACE",
            { expandable: true, subtree_indices: [] }
        );
        const request_subtree = jest.fn();
        const task = new ImplicitTileTraverseTask(
            { getRootNode: () => leaf, requestSubtree: request_subtree },
            new FrameState(
                { ...sceneWithOffset( 37 ), max_distance: 150 },
                createStageMock( [ earth_radius + 238, 0, 0 ] ),
                1
            )
        );

        task.traverse();

        expect( request_subtree ).toHaveBeenCalledWith( leaf );
        expect( task.getRenderNodes() ).toEqual( [] );
        expect( task.getPostRenderNodes() ).toEqual( [] );
    } );

    test( "implicit partial loading does not fill or render an out-of-range child", () => {
        const earth_radius = 6378137;
        const root = createTraversalNode(
            createDistanceBox( [ earth_radius, 0, 0 ], [ 400, 100, 2 ] )
        );
        const out_of_range_child = createTraversalNode(
            createDistanceBox( [ earth_radius, 0, 0 ], [ 2, 2, 2 ] )
        );
        const in_range_child = createTraversalNode(
            createDistanceBox( [ earth_radius + 150, 0, 0 ], [ 2, 2, 2 ] ),
            [],
            "NONE"
        );
        root.children.push( out_of_range_child, in_range_child );
        out_of_range_child.parent = root;
        in_range_child.parent = root;
        const task = new ImplicitTileTraverseTask(
            { getRootNode: () => root, requestSubtree: () => {} },
            new FrameState(
                { ...sceneWithOffset( 37 ), max_distance: 150 },
                createStageMock( [ earth_radius + 238, 0, 0 ] ),
                1
            )
        );

        task.traverse();

        expect( task.getRenderNodes() ).toEqual( [] );
        expect( task.getPostRenderNodes() ).toEqual( [ root ] );
        expect( task.getEmptyNodes().map( empty => empty.node ) ).toEqual( [ in_range_child ] );
        expect( task.getRequestContents() ).toEqual( in_range_child.contents );
    } );

    test( "getScreenSpaceError measures the distance to the box moved by the vertical offset", () => {
        const root = createLoadedTree();
        const center = root.getBoundingBox().getCenter();
        const up = GeoMath.normalize3( center, GeoMath.createVector3() );
        const above = ( meters ) => GeoMath.add3( center, GeoMath.scale3( meters, up, GeoMath.createVector3() ), GeoMath.createVector3() );

        // 箱を 600 m 上げてカメラを 1500 m 上に置くのと、箱をそのままにカメラを 900 m 上に置くのは同じ距離になる
        const offset_state = new FrameState( sceneWithOffset( 600 ), createStageMock( above( 1500 ) ), 1 );
        const moved_camera_state = new FrameState( sceneWithOffset( 0 ), createStageMock( above( 900 ) ), 1 );
        expect( offset_state.getScreenSpaceError( root ) ).toBeCloseTo( moved_camera_state.getScreenSpaceError( root ), 9 );
    } );

} );


test( "StandardTraverseTask selects child tiles near the camera and parent tiles far away", () => {
    const root = createLoadedTree();
    const center = root.getBoundingBox().getCenter();

    // 近距離: root の SSE が閾値を超え、子ノードが選択される
    const near_pos = GeoMath.add3( center, [500, 0, 0], GeoMath.createVector3() );
    const near_task = new StandardTraverseTask( root, new FrameState( createFrameSceneMock(), createStageMock( near_pos ), 1 ) );
    near_task.traverse();
    expect( near_task.getRenderNodes() ).toEqual( [root.children[0]] );

    // 遠距離: root の SSE が閾値未満になり、root 自身が選択される
    const far_pos = GeoMath.add3( center, [500000, 0, 0], GeoMath.createVector3() );
    const far_task = new StandardTraverseTask( root, new FrameState( createFrameSceneMock(), createStageMock( far_pos ), 1 ) );
    far_task.traverse();
    expect( far_task.getRenderNodes() ).toEqual( [root] );
} );


// implicit は SSE 未満なら子をリクエストしない
test( "ImplicitTileTraverseTask does not request children when SSE is below threshold", () => {
    const scene = createSceneMock();
    const tile_json = {
        asset: { version: "1.1" },
        root: {
            boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ),
            geometricError: 1, // 遠距離で SSE がすぐ閾値未満になる
            refine: "REPLACE",
            content: { uri: "root.glb" },
            children: [
                {
                    boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 50 ),
                    geometricError: 0,
                    content: { uri: "child.glb" },
                },
            ],
        },
    };
    const root = new Tiles3DNode( scene, new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );
    for ( const content of root.contents ) {
        content.setStatus( "LOADED" );
    }
    // 子は未ロードのまま
    root.setImplicitTileInfo( { level: 0, morton_index: 0, subtree_indices: [] } );

    const center = root.getBoundingBox().getCenter();
    const far_pos = GeoMath.add3( center, [500000, 0, 0], GeoMath.createVector3() );
    const tile_tree = {
        getRootNode: () => root,
        requestSubtree: () => {},
    };
    const task = new ImplicitTileTraverseTask(
        /** @type {any} */ ( tile_tree ),
        new FrameState( createFrameSceneMock(), createStageMock( far_pos ), 1 )
    );
    task.traverse();

    expect( task.getRenderNodes() ).toEqual( [root] );
    expect( task.getRequestContents() ).toEqual( [] );
} );


/** 500 m 先から細分が要る implicit の root と、その子の json を受け取って走査する */
function traverseImplicitRoot( children_json, setup, refine = "REPLACE" )
{
    const tile_json = {
        asset: { version: "1.1" },
        root: {
            boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ),
            geometricError: 64,   // 500 m の距離で SSE ≈ 55 > 閾値 10 (細分が要る)
            refine,
            content: { uri: "root.glb" },
            children: children_json,
        },
    };
    const root = new Tiles3DNode( createSceneMock(), new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );
    root.setImplicitTileInfo( { level: 0, morton_index: 0, subtree_indices: [] } );
    setup( root );

    const tile_tree = { getRootNode: () => root, requestSubtree: () => {} };
    const near_pos = GeoMath.add3( root.getBoundingBox().getCenter(), [ 500, 0, 0 ], GeoMath.createVector3() );
    const task = new ImplicitTileTraverseTask(
        /** @type {any} */ ( tile_tree ),
        new FrameState( createFrameSceneMock(), createStageMock( near_pos ), 1 )
    );
    task.traverse();
    return { root, task };
}


// 兄弟がそろっていないとき、content の無い子ではなくその下のメッシュを選ぶ (空の子を返すと何も描かれず穴になる)
test( "ImplicitTileTraverseTask draws the loaded meshes under an empty child while a sibling has failed", () => {
    const { task } = traverseImplicitRoot( [
        {
            boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 50 ),
            geometricError: 32,
            children: [
                { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 25 ), geometricError: 16, content: { uri: "grandchild.glb" } },
            ],
        },
        { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 50 ), geometricError: 32, content: { uri: "failed.glb" } },
    ], ( root ) => {
        root.contents[0].setStatus( "LOADED" );
        root.children[0].children[0].contents[0].setStatus( "LOADED" );
        root.children[1].contents[0].setStatus( "FAILED" );
    } );

    expect( task.getRenderNodes().map( node => node.contents.map( content => content.uri ) ) ).toEqual( [ [ "grandchild.glb" ] ] );
} );


test( "ImplicitTileTraverseTask draws only a splat parent while one of its children is loading", () => {
    const { root, task } = traverseImplicitRoot( [
        { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 50 ), geometricError: 32, content: { uri: "loaded.glb" } },
        { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 50 ), geometricError: 32, content: { uri: "loading.glb" } },
    ], ( root ) => {
        root.contents[0].setStatus( "LOADED" );
        root.contents[0].setLoadedSplat( { bytes: 0, dispose: () => {} } );
        root.children[0].contents[0].setStatus( "LOADED" );
    } );

    expect( [ task.getRenderNodes(), task.getPostRenderNodes(), task.getEmptyNodes() ] ).toEqual( [ [ root ], [], [] ] );
    expect( task.getRequestContents().map( ( c ) => c.uri ) ).toContain( "loading.glb" );
} );


test( "ImplicitTileTraverseTask draws an ADD splat parent with its loaded children while another child is loading", () => {
    const { root, task } = traverseImplicitRoot( [
        { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 50 ), geometricError: 32, content: { uri: "loaded.glb" } },
        { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 50 ), geometricError: 32, content: { uri: "loading.glb" } },
    ], ( root ) => {
        root.contents[0].setStatus( "LOADED" );
        root.contents[0].setLoadedSplat( { bytes: 0, dispose: () => {} } );
        root.children[0].contents[0].setStatus( "LOADED" );
    }, "ADD" );

    expect( task.getRenderNodes() ).toEqual( expect.arrayContaining( [ root, root.children[0] ] ) );
    expect( [ task.getPostRenderNodes(), task.getEmptyNodes() ] ).toEqual( [ [], [] ] );
    expect( task.getRequestContents().map( ( c ) => c.uri ) ).toContain( "loading.glb" );
} );


// 取れなかった子 subtree の場所は親で埋める (代わりのノードを空の子として扱うと穴になる)
test( "ImplicitTileTraverseTask fills the place of an unavailable child subtree with the parent", () => {
    const { root, task } = traverseImplicitRoot( [
        { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 50 ), geometricError: 32, content: { uri: "child.glb" } },
        { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 50 ), geometricError: 32 },
    ], ( root ) => {
        root.contents[0].setStatus( "LOADED" );
        root.children[0].contents[0].setStatus( "LOADED" );
        root.children[1].setImplicitTileInfo( { level: 1, morton_index: 0, subtree_indices: [], unavailable: true } );
    } );

    expect( [ task.getPostRenderNodes(), task.getEmptyNodes().map( empty => empty.node ) ] )
        .toEqual( [ [ root ], [ root.children[1] ] ] );
} );


// 剪定で子を外された implicit ノードは、再訪問で細分が要るときに木へ子の作り直しを頼む
test.each( [
    [ "a boundary node with child subtrees", { subtree_indices: [ 1 ], expandable: false }, 1 ],
    [ "an intermediate node that had children", { subtree_indices: [], expandable: true }, 1 ],
    [ "a leaf node", { subtree_indices: [], expandable: false }, 0 ],
] )( "ImplicitTileTraverseTask asks the tree to rebuild the children of %s as needed", ( _label, info, expected_requests ) => {
    const tile_json = {
        asset: { version: "1.1" },
        root: {
            boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ),
            geometricError: 64,   // 500 m の距離で SSE ≈ 55 > 閾値 10 (細分が要る)
            refine: "REPLACE",
            content: { uri: "root.glb" },
        },
    };
    const root = new Tiles3DNode( createSceneMock(), new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );
    root.setImplicitTileInfo( { level: 2, morton_index: 3, ...info } );

    const requested = [];
    const tile_tree = { getRootNode: () => root, requestSubtree: ( node ) => { requested.push( node ); } };
    const near_pos = GeoMath.add3( root.getBoundingBox().getCenter(), [ 500, 0, 0 ], GeoMath.createVector3() );
    const task = new ImplicitTileTraverseTask(
        /** @type {any} */ ( tile_tree ),
        new FrameState( createFrameSceneMock(), createStageMock( near_pos ), 1 )
    );
    task.traverse();

    expect( requested ).toEqual( Array( expected_requests ).fill( root ) );
    // 子が揃うまでは自身を描く
    expect( task.getRenderNodes() ).toEqual( [ root ] );
} );


/** browser-test の implicit fixture (subtree 1 つで level 0 と level 1 の 4 タイル) を木にする */
async function createImplicitFixtureTree()
{
    const dir = path.resolve( __dirname, "../../../test-data/3dtiles-implicit" );
    const tileset_json = JSON.parse( fs.readFileSync( path.join( dir, "tileset.json" ), "utf8" ) );
    const provider = {
        requestContent: ( uri ) => {
            const bytes = fs.readFileSync( path.join( dir, uri ) );
            return Promise.resolve( bytes.buffer.slice( bytes.byteOffset, bytes.byteOffset + bytes.byteLength ) );
        },
    };
    const scene = createSceneMock( undefined, { provider } );
    const tree = new ImplicitTileTree( /** @type {any} */ ( scene ), new Tiles3DTileset( tileset_json ), tileset_json );
    const root = await tree.createTree();
    return { root, tile_tree: { getRootNode: () => root, requestSubtree: ( node ) => tree.requestSubtree( node ) } };
}


/** 描画が要求した content を読み込み済みにしながら、選ばれるノードが変わらなくなるまで走査する */
function traverseUntilSettled( tile_tree, frame_scene, camera_pos )
{
    let task;
    for ( let i = 0; i < 4; ++i ) {
        task = new ImplicitTileTraverseTask( /** @type {any} */ ( tile_tree ), new FrameState( frame_scene, createStageMock( camera_pos ), 1 ) );
        task.traverse();
        for ( const content of task.getRequestContents() ) {
            content.setStatus( "LOADED" );
        }
    }
    return task.getRenderNodes().flatMap( ( node ) => node.contents.map( ( content ) => content.uri ) ).sort();
}


/** fixture の root の箱の中心から、地球中心と逆向きに distance 離れた位置 */
function cameraAboveFixture( root, distance )
{
    const center = root.getBoundingBox().getCenter();
    return GeoMath.add3( center, GeoMath.scale3( distance / GeoMath.length3( center ), center, GeoMath.createVector3() ), GeoMath.createVector3() );
}


// browser-test の 3dtiles-implicit (visual の level 1 / level 0 と同じ fixture・距離・閾値)
test( "ImplicitTileTraverseTask draws the four level 1 tiles of the implicit fixture from 420 m", async () => {
    const { root, tile_tree } = await createImplicitFixtureTree();

    const uris = traverseUntilSettled( tile_tree, createFrameSceneMock( 4 ), cameraAboveFixture( root, 420 ) );

    expect( uris ).toEqual( [ "content/1/0/0.glb", "content/1/0/1.glb", "content/1/1/0.glb", "content/1/1/1.glb" ] );
} );


test( "ImplicitTileTraverseTask keeps the level 0 tile of the implicit fixture when the SSE threshold is high", async () => {
    const { root, tile_tree } = await createImplicitFixtureTree();

    const uris = traverseUntilSettled( tile_tree, createFrameSceneMock( 1000 ), cameraAboveFixture( root, 420 ) );

    expect( uris ).toEqual( [ "content/0/0/0.glb" ] );
} );


// 視錐台外の子は細分時にリクエストしない
test( "StandardTraverseTask does not request frustum-culled children", () => {
    const scene = createSceneMock();
    const near_vol = createBoxVolumeAt( 139.75, 35.68, 50, 40 );
    const far_vol = createBoxVolumeAt( 140.5, 35.68, 50, 40 ); // 大きく東へずらす
    const tile_json = {
        asset: { version: "1.0" },
        root: {
            boundingVolume: createBoxVolumeAt( 140.1, 35.68, 50, 200 ),
            geometricError: 1000, // 近距離で必ず細分
            refine: "REPLACE",
            content: { uri: "root.glb" },
            children: [
                { boundingVolume: near_vol, geometricError: 0, content: { uri: "near.glb" } },
                { boundingVolume: far_vol, geometricError: 0, content: { uri: "far.glb" } },
            ],
        },
    };
    const root = new Tiles3DNode( scene, new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );
    for ( const content of root.contents ) {
        content.setStatus( "LOADED" );
    }
    // 子は未ロード

    const near_center = root.children[0].getBoundingBox().getCenter();
    // near 子の外側に切る平面 (far 子を完全に外側へ)
    const far_center = root.children[1].getBoundingBox().getCenter();
    const mid = GeoMath.createVector3( [
        ( near_center[0] + far_center[0] ) * 0.5,
        ( near_center[1] + far_center[1] ) * 0.5,
        ( near_center[2] + far_center[2] ) * 0.5,
    ] );
    const dir = GeoMath.normalize3( GeoMath.sub3( near_center, far_center, GeoMath.createVector3() ), GeoMath.createVector3() );
    // 平面: n·x + d >= 0 が内側。near 側を残す
    const d = -( dir[0] * mid[0] + dir[1] * mid[1] + dir[2] * mid[2] );
    const plane = [dir[0], dir[1], dir[2], d];

    const camera_pos = GeoMath.add3( near_center, [200, 0, 0], GeoMath.createVector3() );
    const task = new StandardTraverseTask(
        root,
        new FrameState( createFrameSceneMock(), createStageMock( camera_pos, 400, 60, [plane] ), 1 )
    );
    task.traverse();

    const requested_uris = task.getRequestContents().map( ( c ) => c.uri );
    expect( requested_uris ).toContain( "near.glb" );
    expect( requested_uris ).not.toContain( "far.glb" );
} );


/** 2 つの子 (近い方・大きく東へずらした方) を持つ tileset の JSON */
function createTwoChildTileJson( far_child_uri )
{
    return {
        asset: { version: "1.0" },
        root: {
            boundingVolume: createBoxVolumeAt( 140.1, 35.68, 50, 40000 ),
            geometricError: 1000, // 近距離で必ず細分
            refine: "REPLACE",
            content: { uri: "root.glb" },
            children: [
                { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 40 ), geometricError: 0, content: { uri: "near.glb" } },
                { boundingVolume: createBoxVolumeAt( 140.5, 35.68, 50, 40 ), geometricError: 0, content: { uri: far_child_uri } },
            ],
        },
    };
}


/** 2 つの子の中間で切り、near 側だけを内側に残す視錐台平面 */
function createPlaneBetweenChildren( root )
{
    const near_center = root.children[0].getBoundingBox().getCenter();
    const far_center = root.children[1].getBoundingBox().getCenter();
    const mid = GeoMath.createVector3( [
        ( near_center[0] + far_center[0] ) * 0.5,
        ( near_center[1] + far_center[1] ) * 0.5,
        ( near_center[2] + far_center[2] ) * 0.5,
    ] );
    const dir = GeoMath.normalize3( GeoMath.sub3( near_center, far_center, GeoMath.createVector3() ), GeoMath.createVector3() );
    const d = -( dir[0] * mid[0] + dir[1] * mid[1] + dir[2] * mid[2] );
    return [dir[0], dir[1], dir[2], d];
}


// 視錐台外の外部 tileset (json content) は細分時にリクエストしない (_getMeshNodes の json 分岐と _findRenderMeshNode 冒頭の両経路)。
test( "StandardTraverseTask does not request a frustum-culled external tileset", () => {
    const tile_json = createTwoChildTileJson( "external/tileset.json" );
    const root = new Tiles3DNode( createSceneMock(), new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );
    for ( const content of root.contents ) {
        content.setStatus( "LOADED" );
    }

    const plane = createPlaneBetweenChildren( root );
    const camera_pos = GeoMath.add3( root.children[0].getBoundingBox().getCenter(), [200, 0, 0], GeoMath.createVector3() );
    const task = new StandardTraverseTask(
        root,
        new FrameState( createFrameSceneMock(), createStageMock( camera_pos, 400, 60, [plane] ), 1 )
    );
    task.traverse();

    const requested_uris = task.getRequestContents().map( ( c ) => c.uri );
    expect( requested_uris ).toContain( "near.glb" );
    expect( requested_uris ).not.toContain( "external/tileset.json" );
} );


// 画面外の兄弟だけが未ロードのとき、細分の再帰はその兄弟へ入る (_isChildMeshLoaded は画面外を飛ばすので true を返す)。
// 再帰先の冒頭で無条件にフェッチしてはならない。
test( "StandardTraverseTask does not request an unloaded sibling outside the frustum", () => {
    const tile_json = createTwoChildTileJson( "far.glb" );
    const root = new Tiles3DNode( createSceneMock(), new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );
    for ( const content of root.contents ) {
        content.setStatus( "LOADED" );
    }
    // 画面内の子だけロード済み。画面外の子は未ロード
    for ( const content of root.children[0].contents ) {
        content.setStatus( "LOADED" );
    }

    const plane = createPlaneBetweenChildren( root );
    const camera_pos = GeoMath.add3( root.children[0].getBoundingBox().getCenter(), [200, 0, 0], GeoMath.createVector3() );
    const task = new StandardTraverseTask(
        root,
        new FrameState( createFrameSceneMock(), createStageMock( camera_pos, 400, 60, [plane] ), 1 )
    );
    task.traverse();

    expect( task.getRenderNodes() ).toEqual( [root.children[0]] );
    expect( task.getRequestContents().map( ( c ) => c.uri ) ).not.toContain( "far.glb" );
} );


// パンや回転で未ロードの子が画面に入っても、読み込み済みの兄弟は粗い親に戻さない
test( "StandardTraverseTask keeps drawing a loaded child and fills the box of its unloaded sibling with the parent", () => {
    const tile_json = createTwoChildTileJson( "far.glb" );
    const root = new Tiles3DNode( createSceneMock(), new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );
    for ( const content of [ ...root.contents, ...root.children[0].contents ] ) {
        content.setStatus( "LOADED" );
    }

    const camera_pos = GeoMath.add3( root.children[0].getBoundingBox().getCenter(), [200, 0, 0], GeoMath.createVector3() );
    const task = new StandardTraverseTask( root, new FrameState( createFrameSceneMock(), createStageMock( camera_pos ), 1 ) );
    task.traverse();

    expect( task.getRenderNodes() ).toEqual( [root.children[0]] );
    expect( task.getPostRenderNodes() ).toEqual( [root] );
    expect( task.getEmptyNodes().map( ( e ) => e.node ) ).toEqual( [root.children[1]] );
    expect( task.getRequestContents().map( ( c ) => c.uri ) ).toContain( "far.glb" );
} );


// splat は箱のステンシルで切り抜けず、届いた子と重ねると密度が倍になるので、子がそろうまで親だけを描く
test( "StandardTraverseTask draws only a splat parent while one of its children is loading", () => {
    const tile_json = createTwoChildTileJson( "far.glb" );
    const root = new Tiles3DNode( createSceneMock(), new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );
    for ( const content of [ ...root.contents, ...root.children[0].contents ] ) {
        content.setStatus( "LOADED" );
    }
    root.contents[0].setLoadedSplat( { bytes: 0, dispose: () => {} } );

    const camera_pos = GeoMath.add3( root.children[0].getBoundingBox().getCenter(), [200, 0, 0], GeoMath.createVector3() );
    const task = new StandardTraverseTask( root, new FrameState( createFrameSceneMock(), createStageMock( camera_pos ), 1 ) );
    task.traverse();

    expect( task.getRenderNodes() ).toEqual( [root] );
    expect( task.getPostRenderNodes() ).toEqual( [] );
    expect( task.getEmptyNodes() ).toEqual( [] );
    expect( task.getRequestContents().map( ( c ) => c.uri ) ).toContain( "far.glb" );
} );


/** 深さの違う 2 か所で子が未ロードの木。各段で片方の子だけがロード済み */
function createNestedPendingTileJson()
{
    return {
        asset: { version: "1.0" },
        root: {
            boundingVolume: createBoxVolumeAt( 140.1, 35.68, 50, 40000 ),
            geometricError: 1000, // 近距離で必ず細分
            refine: "REPLACE",
            content: { uri: "root.glb" },
            children: [
                {
                    boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 2000 ),
                    geometricError: 500, // この段でも細分が要る
                    content: { uri: "near.glb" },
                    children: [
                        { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 40 ), geometricError: 0, content: { uri: "near-loaded.glb" } },
                        { boundingVolume: createBoxVolumeAt( 139.76, 35.68, 50, 40 ), geometricError: 0, content: { uri: "near-pending.glb" } },
                    ],
                },
                { boundingVolume: createBoxVolumeAt( 140.5, 35.68, 50, 40 ), geometricError: 0, content: { uri: "far-pending.glb" } },
            ],
        },
    };
}


/** createNestedPendingTileJson の木を、ロード済みの孫の近くから走査する */
function traverseNestedPending()
{
    const tile_json = createNestedPendingTileJson();
    const root = new Tiles3DNode( createSceneMock(), new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );
    const near_child = root.children[0];
    for ( const content of [ ...root.contents, ...near_child.contents, ...near_child.children[0].contents ] ) {
        content.setStatus( "LOADED" );
    }

    const camera_pos = GeoMath.add3( near_child.children[0].getBoundingBox().getCenter(), [200, 0, 0], GeoMath.createVector3() );
    const task = new StandardTraverseTask( root, new FrameState( createFrameSceneMock(), createStageMock( camera_pos ), 1 ) );
    task.traverse();

    return { root, near_child, task };
}


// 箱を埋めるのは 1 段上の親。深い箱に粗い祖先を描くとそこだけ解像度が落ちる
test( "StandardTraverseTask pairs an empty box with its own parent at each depth", () => {
    const { root, near_child, task } = traverseNestedPending();

    expect( task.getEmptyNodes().map( ( e ) => [ e.node, e.post_render_node ] ) ).toEqual( [
        [ near_child.children[1], near_child ],
        [ root.children[1], root ],
    ] );
} );


// 1 フレームに深さの違う親が同時に並ぶ。描画側はこれを箱ごとに描き分ける必要がある
test( "StandardTraverseTask reports parents of different depths in the same frame", () => {
    const { root, near_child, task } = traverseNestedPending();

    expect( task.getPostRenderNodes() ).toEqual( [ near_child, root ] );
} );


// 画面外の base ノードもフェッチしない (base 探索は視錐台でカリングする)
test( "StandardTraverseTask does not request a base node outside the frustum", () => {
    const tile_json = createTwoChildTileJson( "far.glb" );
    delete tile_json.root.content; // root 自身は content を持たない = 子が base になる
    const root = new Tiles3DNode( createSceneMock(), new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );

    const plane = createPlaneBetweenChildren( root );
    const camera_pos = GeoMath.add3( root.children[0].getBoundingBox().getCenter(), [200, 0, 0], GeoMath.createVector3() );
    const task = new StandardTraverseTask(
        root,
        new FrameState( createFrameSceneMock(), createStageMock( camera_pos, 400, 60, [plane] ), 1 )
    );
    task.traverse();

    const requested_uris = task.getRequestContents().map( ( c ) => c.uri );
    expect( requested_uris ).toContain( "near.glb" );
    expect( requested_uris ).not.toContain( "far.glb" );
} );


// 表示距離の範囲 (setDistanceRange)。範囲外のタイルは要求も描画もしない。
// 粗いデータセットを遠景、細かいデータセットを近景に重ねるために使う
test( "a tile farther than max_distance is neither requested nor rendered", () => {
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

    // 箱 (半辺 100 m) の最近点まで約 400 m。上限 300 m なら範囲外
    const far = new StandardTraverseTask( root, new FrameState( createFrameSceneMock( 10, 1, 0, 300 ), createStageMock( camera_pos ), 1 ) );
    far.traverse();
    expect( far.getRequestContents() ).toEqual( [] );
    expect( far.getRenderNodes() ).toEqual( [] );

    // 上限 600 m なら範囲内で、要求する
    const near = new StandardTraverseTask( root, new FrameState( createFrameSceneMock( 10, 1, 0, 600 ), createStageMock( camera_pos ), 1 ) );
    near.traverse();
    expect( near.getRequestContents() ).toEqual( root.contents );
} );


test( "a tile that lies entirely nearer than min_distance is left to the near scene", () => {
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

    // 箱の最遠点まで約 670 m。下限 1000 m なら箱全体が近い側に収まる = 描かない
    const inside = new StandardTraverseTask( root, new FrameState( createFrameSceneMock( 10, 1, 1000, Number.POSITIVE_INFINITY ), createStageMock( camera_pos ), 1 ) );
    inside.traverse();
    expect( inside.getRequestContents() ).toEqual( [] );
    expect( inside.getRenderNodes() ).toEqual( [] );

    // 下限 500 m なら箱の奥側が範囲に掛かるので描く (境界をまたぐタイルは両シーンが描く)
    const straddle = new StandardTraverseTask( root, new FrameState( createFrameSceneMock( 10, 1, 500, Number.POSITIVE_INFINITY ), createStageMock( camera_pos ), 1 ) );
    straddle.traverse();
    expect( straddle.getRequestContents() ).toEqual( root.contents );
} );


test( "Tiles3DScene keeps the distance range as an option and a setter", () => {
    const scene = Object.create( Tiles3DScene.prototype );
    scene._min_distance = 0;
    scene._max_distance = Number.POSITIVE_INFINITY;
    expect( scene.min_distance ).toBe( 0 );
    expect( scene.max_distance ).toBe( Number.POSITIVE_INFINITY );

    scene.setDistanceRange( 1200, 5000 );
    expect( scene.min_distance ).toBe( 1200 );
    expect( scene.max_distance ).toBe( 5000 );
} );


// implicit 側も同型。deleteCache はフェッチせず、描画すると決めたノードの
// content は描画経路が要求する (ルートには他に要求元がいない)
test( "ImplicitTileTraverseTask requests the content of the node it renders, not from deleteCache", () => {
    const tile_json = {
        asset: { version: "1.1" },
        root: {
            boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ),
            geometricError: 1, // 遠距離で SSE がすぐ閾値未満になる
            refine: "REPLACE",
            content: { uri: "root.glb" },
        },
    };
    const root = new Tiles3DNode( createSceneMock(), new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );
    root.setImplicitTileInfo( { level: 0, morton_index: 0, subtree_indices: [] } );

    const far_pos = GeoMath.add3( root.getBoundingBox().getCenter(), [500000, 0, 0], GeoMath.createVector3() );
    const tile_tree = { getRootNode: () => root, requestSubtree: () => {} };

    const delete_task = new ImplicitTileTraverseTask(
        /** @type {any} */ ( tile_tree ),
        new FrameState( createFrameSceneMock(), createStageMock( far_pos ), 1 )
    );
    delete_task.deleteCache();
    expect( delete_task.getRequestContents() ).toEqual( [] );

    const render_task = new ImplicitTileTraverseTask(
        /** @type {any} */ ( tile_tree ),
        new FrameState( createFrameSceneMock(), createStageMock( far_pos ), 1 )
    );
    render_task.traverse();
    expect( render_task.getRenderNodes() ).toEqual( [root] );
    expect( render_task.getRequestContents() ).toEqual( root.contents );
} );


/** TileTree 構築用の scene モック (未ロード content 1 つの tileset) */
async function createSimpleTileTree()
{
    const tile_json = {
        asset: { version: "1.0" },
        root: {
            boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ),
            geometricError: 64,
            content: { uri: "root.glb" },
        },
    };

    const provider = {
        init: () => Promise.resolve( { tile_json, attributions: [] } ),
        options: { relative_content_path: false },
    };

    const tree = new TileTree( createSceneMock( undefined, { provider } ) );

    // provider.init() の解決を待つ
    await flushMicrotasks();

    return tree;
}


/** requestContent の呼び出しを記録する RequestManager モック */
function createRequestManagerMock()
{
    return {
        calls: [],
        requestContent( content ) { this.calls.push( content ); },
    };
}


test( "TileTree.update runs the traversal once per render stage and reuses it for later passes", async () => {
    const tree = await createSimpleTileTree();
    const request_manager = createRequestManagerMock();

    const camera_pos = getItrf( new GeoPoint( 139.75, 35.68, 1000 ) );
    const stage_a = createStageMock( camera_pos );
    const stage_b = createStageMock( camera_pos );

    // パス 1 (traversal 実行): 未ロード content がリクエストされる
    tree.update( new FrameState( createFrameSceneMock(), stage_a, 1 ), request_manager );
    expect( request_manager.calls ).toHaveLength( 1 );
    const nodes_pass1 = tree.getRenderNodes();
    const tiles_pass1 = tree.getRenderTileList();

    // パス 2 (同一レンダーステージ): traversal は再実行されず結果を再利用する
    tree.update( new FrameState( createFrameSceneMock(), stage_a, 2 ), request_manager );
    expect( request_manager.calls ).toHaveLength( 1 );
    expect( tree.getRenderNodes() ).toBe( nodes_pass1 );
    expect( tree.getRenderTileList() ).toBe( tiles_pass1 );

    // 別レンダーステージ (カメラが異なるパス): traversal が再実行される
    tree.update( new FrameState( createFrameSceneMock(), stage_b, 3 ), request_manager );
    expect( request_manager.calls ).toHaveLength( 2 );
    expect( tree.getRenderNodes() ).not.toBe( nodes_pass1 );
} );


test( "TileTree.update re-runs the traversal after resetTraversalReuse (frame end)", async () => {
    const tree = await createSimpleTileTree();
    const request_manager = createRequestManagerMock();

    const camera_pos = getItrf( new GeoPoint( 139.75, 35.68, 1000 ) );
    const stage = createStageMock( camera_pos );

    tree.update( new FrameState( createFrameSceneMock(), stage, 1 ), request_manager );
    expect( request_manager.calls ).toHaveLength( 1 );

    // フレーム終了後は同一レンダーステージでも再度 traversal する
    tree.resetTraversalReuse();
    tree.update( new FrameState( createFrameSceneMock(), stage, 2 ), request_manager );
    expect( request_manager.calls ).toHaveLength( 2 );
} );


// 仕様 (tile.viewerRequestVolume): カメラがこの中に入るまで content を要求せず、geometricError による細分もしない
const VRV_LON = 139.75;
const VRV_LAT = 35.68;
const VRV_CENTER = getItrf( new GeoPoint( VRV_LON, VRV_LAT, 50 ) );
const VRV_DEGREE = Math.PI / 180;


/** VRV_CENTER から ITRF で offset だけ離れた位置 (GOCS) */
function cameraAtItrfOffset( offset )
{
    return itrfToGocs( GeoMath.add3( VRV_CENTER, offset, GeoMath.createVector3() ) );
}


/** viewerRequestVolume 付きの葉を 1 枚持つ木を走査し、要求と描画を返す */
function traverseWithRequestVolume( viewer_request_volume, camera_pos, transform )
{
    const tile_json = {
        asset: { version: "1.0" },
        root: {
            boundingVolume: createBoxVolumeAt( VRV_LON, VRV_LAT, 50, 10000 ),
            geometricError: 1000,
            children: [ {
                boundingVolume: createBoxVolumeAt( VRV_LON, VRV_LAT, 50, 10000 ),
                geometricError: 0,
                viewerRequestVolume: viewer_request_volume,
                content: { uri: "leaf.glb" },
                ...( transform ? { transform } : {} ),
            } ],
        },
    };
    const root = new Tiles3DNode( createSceneMock(), new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );
    const task = new StandardTraverseTask( root, new FrameState( createFrameSceneMock(), createStageMock( camera_pos ), 1 ) );
    task.traverse();
    const requested = task.getRequestContents().map( c => c.uri );

    root.children[0].contents[0].setStatus( "LOADED" );
    const loaded_task = new StandardTraverseTask( root, new FrameState( createFrameSceneMock(), createStageMock( camera_pos ), 1 ) );
    loaded_task.traverse();
    return { requested, rendered: loaded_task.getRenderNodes().map( n => n.contents[0]?.uri ) };
}


test.each( [
    // 立方体の角 (40, 40, 0) は box の中、半径 50 の球の外
    [ "box", { box: [ ...VRV_CENTER, 50, 0, 0, 0, 50, 0, 0, 0, 50 ] }, [ [ 0, 0, 30 ], [ 40, 40, 0 ] ], [ [ 0, 0, 60 ], [ 60, 0, 0 ] ] ],
    [ "sphere", { sphere: [ ...VRV_CENTER, 50 ] }, [ [ 0, 0, 30 ], [ 30, 30, 0 ] ], [ [ 40, 40, 0 ], [ 0, 0, 60 ] ] ],
] )( "a tile with a %s viewerRequestVolume is requested and drawn only while the camera is inside it", ( _, volume, inside, outside ) => {
    for ( const offset of inside ) {
        expect( [ offset, traverseWithRequestVolume( volume, cameraAtItrfOffset( offset ) ) ] )
            .toEqual( [ offset, { requested: [ "leaf.glb" ], rendered: [ "leaf.glb" ] } ] );
    }
    for ( const offset of outside ) {
        expect( [ offset, traverseWithRequestVolume( volume, cameraAtItrfOffset( offset ) ) ] )
            .toEqual( [ offset, { requested: [], rendered: [] } ] );
    }
} );


test( "a region viewerRequestVolume contains the camera by longitude, latitude and height", () => {
    const d = 0.001;
    const region = { region: [ ( VRV_LON - d ) * VRV_DEGREE, ( VRV_LAT - d ) * VRV_DEGREE, ( VRV_LON + d ) * VRV_DEGREE, ( VRV_LAT + d ) * VRV_DEGREE, 0, 100 ] };
    const at = ( lon, lat, height ) => GeoPoint.toGocsArray( [ lon, lat, height ], 1, GeoMath.createVector3() );
    const result = ( pos ) => traverseWithRequestVolume( region, pos ).requested;

    expect( result( at( VRV_LON, VRV_LAT, 50 ) ) ).toEqual( [ "leaf.glb" ] );
    expect( result( at( VRV_LON + 0.9 * d, VRV_LAT - 0.9 * d, 99 ) ) ).toEqual( [ "leaf.glb" ] );
    expect( result( at( VRV_LON, VRV_LAT, 150 ) ) ).toEqual( [] );
    expect( result( at( VRV_LON + 1.1 * d, VRV_LAT, 50 ) ) ).toEqual( [] );
    expect( result( at( VRV_LON, VRV_LAT - 1.1 * d, 50 ) ) ).toEqual( [] );

    // 日付変更線をまたぐ region (west > east)
    const across = { region: [ 179.9 * VRV_DEGREE, -0.1 * VRV_DEGREE, -179.9 * VRV_DEGREE, 0.1 * VRV_DEGREE, 0, 100 ] };
    expect( traverseWithRequestVolume( across, at( -179.95, 0, 50 ) ).requested ).toEqual( [ "leaf.glb" ] );
    expect( traverseWithRequestVolume( across, at( 179.95, 0, 50 ) ).requested ).toEqual( [ "leaf.glb" ] );
    expect( traverseWithRequestVolume( across, at( 0, 0, 50 ) ).requested ).toEqual( [] );
} );


// 仕様 (tile.transform): box / sphere の viewerRequestVolume は transform を受け、region は受けない
test( "the tile transform moves a box viewerRequestVolume but not a region one", () => {
    const transform = [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1000, 0, 0, 1 ];
    const camera = cameraAtItrfOffset( [ 1000, 0, 0 ] );
    const local_box = { box: [ ...VRV_CENTER, 50, 0, 0, 0, 50, 0, 0, 0, 50 ] };
    expect( traverseWithRequestVolume( local_box, camera, transform ).requested ).toEqual( [ "leaf.glb" ] );
    expect( traverseWithRequestVolume( local_box, camera ).requested ).toEqual( [] );

    const d = 0.001;
    const region = { region: [ ( VRV_LON - d ) * VRV_DEGREE, ( VRV_LAT - d ) * VRV_DEGREE, ( VRV_LON + d ) * VRV_DEGREE, ( VRV_LAT + d ) * VRV_DEGREE, 0, 100 ] };
    expect( traverseWithRequestVolume( region, cameraAtItrfOffset( [ 0, 0, 0 ] ), transform ).requested ).toEqual( [ "leaf.glb" ] );
} );


test( "a tile is not refined while the camera is outside its viewerRequestVolume", () => {
    const vrv = { box: [ ...VRV_CENTER, 50, 0, 0, 0, 50, 0, 0, 0, 50 ] };
    const tile_json = {
        asset: { version: "1.0" },
        root: {
            boundingVolume: createBoxVolumeAt( VRV_LON, VRV_LAT, 50, 10000 ),
            geometricError: 1000,
            viewerRequestVolume: vrv,
            content: { uri: "parent.glb" },
            children: [ { boundingVolume: createBoxVolumeAt( VRV_LON, VRV_LAT, 50, 10000 ), geometricError: 0, content: { uri: "child.glb" } } ],
        },
    };
    const root = new Tiles3DNode( createSceneMock(), new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );
    root.contents[0].setStatus( "LOADED" );
    const traverse = ( camera_pos ) => {
        const task = new StandardTraverseTask( root, new FrameState( createFrameSceneMock(), createStageMock( camera_pos ), 1 ) );
        task.traverse();
        return { requested: task.getRequestContents().map( c => c.uri ), rendered: task.getRenderNodes().map( n => n.contents[0].uri ) };
    };

    // 中にいれば SSE で細分し、子を要求する (子がそろうまで親を描く)
    expect( traverse( cameraAtItrfOffset( [ 0, 0, 30 ] ) ) ).toEqual( { requested: [ "child.glb" ], rendered: [ "parent.glb" ] } );
    // 外にいれば親も子も扱わない
    expect( traverse( cameraAtItrfOffset( [ 0, 0, 100 ] ) ) ).toEqual( { requested: [], rendered: [] } );
} );


test( "ImplicitTileTree keeps the viewerRequestVolume of the implicit root", async () => {
    const vrv = { sphere: [ ...VRV_CENTER, 50 ] };
    const tile_json = {
        asset: { version: "1.1" }, geometricError: 100,
        root: {
            boundingVolume: createBoxVolumeAt( VRV_LON, VRV_LAT, 50, 100 ), geometricError: 100, viewerRequestVolume: vrv,
            content: { uri: "content/{level}/{x}/{y}.glb" },
            implicitTiling: { subdivisionScheme: "QUADTREE", subtreeLevels: 1, availableLevels: 1, subtrees: { uri: "subtrees/{level}.{x}.{y}.subtree" } },
        },
    };
    const subtree = { tileAvailability: { constant: 1 }, contentAvailability: [ { constant: 1 } ], childSubtreeAvailability: { constant: 0 } };
    const provider = { requestContent: () => Promise.resolve( new TextEncoder().encode( JSON.stringify( subtree ) ).buffer ) };
    const root = await new ImplicitTileTree( createSceneMock( undefined, { provider } ), new Tiles3DTileset( tile_json ), tile_json ).createTree();

    expect( root.isInViewerRequestVolume( cameraAtItrfOffset( [ 0, 0, 30 ] ) ) ).toBe( true );
    expect( root.isInViewerRequestVolume( cameraAtItrfOffset( [ 0, 0, 60 ] ) ) ).toBe( false );
} );


// 箱の中では距離が 0。誤差 0 で 0 / 0 の NaN を返すと、閾値の比較が偽になって細分してしまう
test( "FrameState.getScreenSpaceError returns 0 for a zero geometric error even with the camera inside the box", () => {
    const root = createLoadedTree();
    const child = root.children[0];
    const inside = child.getBoundingBox().getCenter();
    const state = new FrameState( createFrameSceneMock(), createStageMock( inside ), 1 );

    expect( state.getScreenSpaceError( child ) ).toBe( 0 );
} );


/** content を mesh (glb) と未対応形式 (pnts) の 2 つ持つ子 */
function mixedContentsChildJson()
{
    return {
        boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 50 ),
        geometricError: 0,
        contents: [ { uri: "child.glb" }, { uri: "child.pnts" } ],
    };
}


// 未対応形式 (種別 NONE) は要求しても状態が変わらない。未ロードと数えると親から子へ切り替わらない
test( "StandardTraverseTask switches to a child whose only unloaded content is of an unsupported type", () => {
    const tile_json = {
        asset: { version: "1.1" },
        root: {
            boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ),
            geometricError: 64,
            refine: "REPLACE",
            content: { uri: "root.glb" },
            children: [ mixedContentsChildJson() ],
        },
    };
    const root = new Tiles3DNode( createSceneMock(), new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );
    root.contents[0].setStatus( "LOADED" );
    root.children[0].contents[0].setStatus( "LOADED" );
    expect( root.children[0].contents[1].getType() ).toBe( "NONE" );

    const near_pos = GeoMath.add3( root.getBoundingBox().getCenter(), [ 500, 0, 0 ], GeoMath.createVector3() );
    const task = new StandardTraverseTask( root, new FrameState( createFrameSceneMock(), createStageMock( near_pos ), 1 ) );
    task.traverse();

    expect( task.getRenderNodes().map( n => n.contents[0].uri ) ).toEqual( [ "child.glb" ] );
} );


test( "ImplicitTileTraverseTask switches to a child whose only unloaded content is of an unsupported type", () => {
    const { root, task } = traverseImplicitRoot( [ mixedContentsChildJson() ], ( root ) => {
        root.contents[0].setStatus( "LOADED" );
        root.children[0].contents[0].setStatus( "LOADED" );
    } );

    expect( root.children[0].contents[1].getType() ).toBe( "NONE" );
    expect( task.getRenderNodes().map( n => n.contents[0].uri ) ).toEqual( [ "child.glb" ] );
} );


// 仕様 (tile.viewerRequestVolume): content の無い中間ノードの viewerRequestVolume も、外にいる間は細分させない
test( "StandardTraverseTask does not refine through a content-less tile while the camera is outside its viewerRequestVolume", () => {
    const tile_json = {
        asset: { version: "1.0" },
        root: {
            boundingVolume: createBoxVolumeAt( VRV_LON, VRV_LAT, 50, 10000 ),
            geometricError: 1000,
            content: { uri: "parent.glb" },
            children: [ {
                boundingVolume: createBoxVolumeAt( VRV_LON, VRV_LAT, 50, 10000 ),
                geometricError: 500,
                viewerRequestVolume: { box: [ ...VRV_CENTER, 50, 0, 0, 0, 50, 0, 0, 0, 50 ] },
                children: [ { boundingVolume: createBoxVolumeAt( VRV_LON, VRV_LAT, 50, 10000 ), geometricError: 0, content: { uri: "leaf.glb" } } ],
            } ],
        },
    };
    const root = new Tiles3DNode( createSceneMock(), new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );
    root.contents[0].setStatus( "LOADED" );
    const traverse = ( camera_pos ) => {
        const task = new StandardTraverseTask( root, new FrameState( createFrameSceneMock(), createStageMock( camera_pos ), 1 ) );
        task.traverse();
        return { requested: task.getRequestContents().map( c => c.uri ), rendered: task.getRenderNodes().map( n => n.contents[0].uri ) };
    };

    expect( traverse( cameraAtItrfOffset( [ 0, 0, 30 ] ) ) ).toEqual( { requested: [ "leaf.glb" ], rendered: [ "parent.glb" ] } );
    expect( traverse( cameraAtItrfOffset( [ 0, 0, 100 ] ) ) ).toEqual( { requested: [], rendered: [ "parent.glb" ] } );
} );


// 自身の content がすべて失敗したノードは描くものが無い。SSE が低いからと返すと、その場所が穴になる (StandardTraverseTask と同じ)
test( "ImplicitTileTraverseTask draws the children of a node whose content failed even when its SSE is below the threshold", () => {
    const tile_json = {
        asset: { version: "1.1" },
        root: {
            boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ),
            geometricError: 64,
            refine: "REPLACE",
            content: { uri: "root.glb" },
            children: [
                { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 50 ), geometricError: 32, content: { uri: "a.glb" } },
                { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 50 ), geometricError: 32, content: { uri: "b.glb" } },
            ],
        },
    };
    const root = new Tiles3DNode( createSceneMock(), new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );
    root.setImplicitTileInfo( { level: 0, morton_index: 0, subtree_indices: [] } );
    root.contents[0].setStatus( "FAILED" );
    for ( const child of root.children ) {
        child.contents[0].setStatus( "LOADED" );
    }

    const tile_tree = { getRootNode: () => root, requestSubtree: () => {} };
    const near_pos = GeoMath.add3( root.getBoundingBox().getCenter(), [ 500, 0, 0 ], GeoMath.createVector3() );
    // 閾値 1000 では root の SSE (≈ 55) も閾値未満
    const task = new ImplicitTileTraverseTask( /** @type {any} */ ( tile_tree ), new FrameState( createFrameSceneMock( 1000 ), createStageMock( near_pos ), 1 ) );
    task.traverse();

    expect( task.getRenderNodes().map( n => n.contents[0].uri ) ).toEqual( [ "a.glb", "b.glb" ] );
} );
