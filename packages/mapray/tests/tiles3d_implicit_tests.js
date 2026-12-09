// implicit tiling (Subtree / ImplicitTileTree)

import GeoMath, { GeoPoint } from "../dist/es/GeoMath";
import Viewer from "../dist/es/Viewer";
import { getItrf, itrfToGocs, TileBox } from "../dist/es/3dtiles/TileGeometry";
import Tiles3DTileset from "../dist/es/3dtiles/Tiles3DTileset";
import Tiles3DNode from "../dist/es/3dtiles/Tiles3DNode";
import Subtree from "../dist/es/3dtiles/Subtree";
import ImplicitTileTree from "../dist/es/3dtiles/ImplicitTileTree";
import RequestManager from "../dist/es/3dtiles/RequestManager";
import { createSceneMock, createTranslationSceneTransform, createBoxVolumeAt, flushMicrotasks, createLoadErrorSceneMock, loadErrorFields, encodeJson } from "./helpers/tiles3d";
import { createDeferred } from "./helpers/async";


function createSubtreeBinary( json, binary_bytes )
{
    const encoder = new TextEncoder();
    const json_bytes = encoder.encode( JSON.stringify( json ) );
    const binary = binary_bytes ?? new Uint8Array( 0 );

    const buffer = new ArrayBuffer( 24 + json_bytes.length + binary.length );
    const view = new DataView( buffer );
    const bytes = new Uint8Array( buffer );

    view.setUint32( 0, 0x74627573, true );                       // "subt"
    view.setUint32( 4, 1, true );                                // version
    view.setBigUint64( 8, BigInt( json_bytes.length ), true );   // JSON byte length
    view.setBigUint64( 16, BigInt( binary.length ), true );      // binary byte length

    bytes.set( json_bytes, 24 );
    bytes.set( binary, 24 + json_bytes.length );

    return buffer;
}


function createSubtreeProviderMock( buffer )
{
    const requested_uris = [];
    return {
        requested_uris,
        requestContent: ( uri ) => {
            requested_uris.push( uri );
            // Error を渡せば取得失敗 (provider は失敗で reject する)
            return buffer instanceof Error ? Promise.reject( buffer ) : Promise.resolve( buffer );
        },
    };
}


const QUADTREE_TILING = {
    subtrees: { uri: "subtrees/{level}.{x}.{y}.subtree" },
    subtreeLevels: 2,
    availableLevels: 4,
    subdivisionScheme: "QUADTREE",
};


test( "ImplicitTileTree applies scene_transform only once (no double bake)", async () => {
    const subtree_bin = createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 1 } ],
        childSubtreeAvailability: { constant: 0 },
    } );
    const provider = createSubtreeProviderMock( subtree_bin );

    const box = [
        -3978000, 3370000, 3662000,
        100, 0, 0,
        0, 100, 0,
        0, 0, 100,
    ];
    const root_json = {
        asset: { version: "1.1" },
        geometricError: 100,
        root: {
            boundingVolume: { box: box.slice() },
            geometricError: 100,
            content: { uri: "content/{level}/{x}/{y}.glb" },
            implicitTiling: {
                subdivisionScheme: "QUADTREE",
                subtreeLevels: 1,
                availableLevels: 1,
                subtrees: { uri: "subtrees/{level}.{x}.{y}.subtree" },
            },
        },
    };

    const base_scene = {
        getSceneTransform: ( dst ) => GeoMath.setIdentity( dst ),
        provider,
    };
    const offset_scene = {
        getSceneTransform: ( dst ) => GeoMath.copyMatrix( createTranslationSceneTransform( 100 ), dst ),
        provider,
    };

    const base_root = await new ImplicitTileTree(
        /** @type {any} */ ( base_scene ),
        new Tiles3DTileset( root_json ),
        root_json
    ).createTree();
    const offset_root = await new ImplicitTileTree(
        /** @type {any} */ ( offset_scene ),
        new Tiles3DTileset( root_json ),
        root_json
    ).createTree();

    expect( base_root ).toBeDefined();
    expect( offset_root ).toBeDefined();

    const delta = GeoMath.length3( GeoMath.sub3(
        offset_root.getBoundingBox().getCenter(),
        base_root.getBoundingBox().getCenter(),
        GeoMath.createVector3()
    ) );
    // 二重適用だと ~200m。1 回なら ~100m
    expect( delta ).toBeGreaterThan( 80 );
    expect( delta ).toBeLessThan( 120 );
} );


// implicit ノードもタイル transform を持つ。
// これが恒等だと BV だけが動いて glb 頂点が取り残される。
test( "ImplicitTileTree hands the tile transform to implicit nodes", async () => {
    const subtree_bin = createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 1 } ],
        childSubtreeAvailability: { constant: 0 },
    } );
    const provider = createSubtreeProviderMock( subtree_bin );

    // 純粋な並進。box はタイル局所なので BV の中心は transform 1 回分だけ動く。
    const transform = GeoMath.setIdentity( GeoMath.createMatrix() );
    transform[12] = -3978780;
    transform[13] = 3369406;
    transform[14] = 3661514;

    const root_json = {
        asset: { version: "1.1" },
        geometricError: 100,
        root: {
            transform: Array.from( transform ),
            boundingVolume: { box: [ 0, 0, 0, 100, 0, 0, 0, 100, 0, 0, 0, 100 ] },
            geometricError: 100,
            content: { uri: "content/{level}/{x}/{y}.glb" },
            implicitTiling: {
                subdivisionScheme: "QUADTREE",
                subtreeLevels: 2,
                availableLevels: 2,
                subtrees: { uri: "subtrees/{level}.{x}.{y}.subtree" },
            },
        },
    };

    const scene = createSceneMock( undefined, {
        provider,
    } );

    const root = await new ImplicitTileTree(
        /** @type {any} */ ( scene ),
        new Tiles3DTileset( root_json ),
        root_json
    ).createTree();

    expect( root ).toBeDefined();

    // メッシュ化が使う経路 (MeshLoader は node.getTransform() を渡す)
    const node_tf = root.getTransform();
    expect( node_tf[12] ).toBeCloseTo( transform[12], 3 );
    expect( node_tf[13] ).toBeCloseTo( transform[13], 3 );
    expect( node_tf[14] ).toBeCloseTo( transform[14], 3 );

    // BV も同じ transform を 1 回だけ受ける (二重適用なら 2 倍の位置になる)。
    // Box は中心を GOCS へ写すので、期待値も同じ変換を通す。
    const expected_center = itrfToGocs( [ transform[12], transform[13], transform[14] ] );
    const center = root.getBoundingBox().getCenter();
    expect( center[0] ).toBeCloseTo( expected_center[0], 3 );
    expect( center[1] ).toBeCloseTo( expected_center[1], 3 );
    expect( center[2] ).toBeCloseTo( expected_center[2], 3 );

    // 子も transform を継承する
    const child = root.children[0];
    expect( child ).toBeDefined();
    const child_tf = child.getTransform();
    expect( child_tf[12] ).toBeCloseTo( transform[12], 3 );
    expect( child_tf[13] ).toBeCloseTo( transform[13], 3 );
    expect( child_tf[14] ).toBeCloseTo( transform[14], 3 );

    // 子 BV はルート box の 1 象限。中心は原点から半径の半分だけ離れる
    const child_center = child.getBoundingBox().getCenter();
    const child_delta = GeoMath.length3( GeoMath.sub3(
        child_center, center, GeoMath.createVector3()
    ) );
    expect( child_delta ).toBeGreaterThan( 1 );
    expect( child_delta ).toBeLessThan( 200 );
} );


// region root は tile transform を受けない絶対座標。局所へ落として
// Box 側の適用と打ち消すので、transform の有無で BV が動いてはならない。
test( "ImplicitTileTree keeps a region root absolute under a tile transform", async () => {
    const subtree_bin = createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 1 } ],
        childSubtreeAvailability: { constant: 0 },
    } );
    const provider = createSubtreeProviderMock( subtree_bin );

    const to_rad = Math.PI / 180;
    const region = [ 139.74 * to_rad, 35.67 * to_rad, 139.76 * to_rad, 35.69 * to_rad, 0, 100 ];

    const transform = GeoMath.setIdentity( GeoMath.createMatrix() );
    transform[12] = 5000;
    transform[13] = -7000;
    transform[14] = 3000;

    const makeJson = ( with_transform ) => ( {
        asset: { version: "1.1" },
        geometricError: 100,
        root: {
            ...( with_transform ? { transform: Array.from( transform ) } : {} ),
            boundingVolume: { region: region.slice() },
            geometricError: 100,
            content: { uri: "content/{level}/{x}/{y}.glb" },
            implicitTiling: {
                subdivisionScheme: "QUADTREE",
                subtreeLevels: 1,
                availableLevels: 1,
                subtrees: { uri: "subtrees/{level}.{x}.{y}.subtree" },
            },
        },
    } );

    const makeScene = () => createSceneMock( undefined, {
        provider,
    } );

    const plain_json = makeJson( false );
    const moved_json = makeJson( true );

    const plain = await new ImplicitTileTree(
        /** @type {any} */ ( makeScene() ), new Tiles3DTileset( plain_json ), plain_json
    ).createTree();
    const moved = await new ImplicitTileTree(
        /** @type {any} */ ( makeScene() ), new Tiles3DTileset( moved_json ), moved_json
    ).createTree();

    const delta = GeoMath.length3( GeoMath.sub3(
        moved.getBoundingBox().getCenter(),
        plain.getBoundingBox().getCenter(),
        GeoMath.createVector3()
    ) );
    // region BV は transform を受けない -> ずれない
    expect( delta ).toBeLessThan( 1e-3 );

    // 一方でコンテンツ側は transform を受ける
    expect( moved.getTransform()[12] ).toBeCloseTo( transform[12], 3 );
    expect( plain.getTransform()[12] ).toBeCloseTo( 0, 6 );
} );


/** GOCS の Tiles3DNode.Box と region (度) の格子点の食い違い (m)。excess = 格子点が箱からはみ出す最大距離 (内側なら 0 以下)、slack = どの格子点も届かない箱の面までの最大距離 */
function regionGridFitToGocsBox( box, west, south, east, north, min_height, max_height, steps )
{
    const center = box.getCenter();
    const half_vec = box.getHalfVec();
    const reach = [0, 0, 0];
    let excess = -Infinity;

    for ( let i = 0; i <= steps; ++i ) {
        for ( let j = 0; j <= steps; ++j ) {
            for ( const height of [min_height, max_height] ) {
                const point = GeoPoint.toGocsArray( [
                    west + ( east - west ) * i / steps, south + ( north - south ) * j / steps, height
                ], 1, GeoMath.createVector3() );
                const delta = GeoMath.sub3( point, center, GeoMath.createVector3() );
                half_vec.forEach( ( half, k ) => {
                    const length = GeoMath.length3( half );
                    const projection = Math.abs( GeoMath.dot3( delta, half ) ) / length;
                    excess = Math.max( excess, projection - length );
                    reach[k] = Math.max( reach[k], projection );
                } );
            }
        }
    }

    const slack = Math.max( ...half_vec.map( ( half, k ) => GeoMath.length3( half ) - reach[k] ) );
    return { excess, slack };
}


// implicit region は経度・緯度・高さで等分する (ImplicitTiling "Subdivision Scheme")。
// root の OBB を直交に割ると、子午線の収束と曲率の分だけ子 region が子の箱からはみ出す。
test( "ImplicitTileTree bounds each implicit child by its longitude / latitude / height subregion", async () => {
    const subtree_bin = createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 1 } ],
        childSubtreeAvailability: { constant: 0 },
    } );

    const cases = [
        // [scheme, west, south, east, north, min_h, max_h] (度)。east > 180 は antimeridian 跨ぎ
        ["QUADTREE", 139.7, 35.6, 139.8, 35.7, 0, 300],     // PLATEAU の市区町村規模
        ["QUADTREE", 10, 60, 10.1, 60.1, -50, 300],         // 高緯度
        ["QUADTREE", 179.95, -0.05, 180.05, 0.05, 0, 100],  // antimeridian と赤道を跨ぐ
        ["OCTREE", 139.7, 35.6, 139.8, 35.7, 0, 3000],      // 高さも等分する
    ];

    for ( const [scheme, west, south, east, north, min_h, max_h] of cases ) {
        const to_rad = Math.PI / 180;
        const wrapped_east = east > 180 ? east - 360 : east;
        const root_json = {
            asset: { version: "1.1" },
            geometricError: 100,
            root: {
                boundingVolume: { region: [ west * to_rad, south * to_rad, wrapped_east * to_rad, north * to_rad, min_h, max_h ] },
                geometricError: 100,
                content: { uri: scheme === "OCTREE" ? "content/{level}/{x}/{y}/{z}.glb" : "content/{level}/{x}/{y}.glb" },
                implicitTiling: {
                    subdivisionScheme: scheme,
                    subtreeLevels: 3,
                    availableLevels: 3,
                    subtrees: { uri: scheme === "OCTREE" ? "subtrees/{level}.{x}.{y}.{z}.subtree" : "subtrees/{level}.{x}.{y}.subtree" },
                },
            },
        };
        const scene = createSceneMock( undefined, {
            provider: createSubtreeProviderMock( subtree_bin ),
        } );

        const root = await new ImplicitTileTree(
            /** @type {any} */ ( scene ), new Tiles3DTileset( root_json ), root_json
        ).createTree();

        const nodes = [];
        const collect = ( node ) => {
            nodes.push( node );
            node.children.forEach( collect );
        };
        root.children.forEach( collect );
        expect( nodes.length ).toBe( scheme === "OCTREE" ? 8 + 64 : 4 + 16 );

        let worst_excess = -Infinity;
        let worst_slack = -Infinity;
        for ( const node of nodes ) {
            const { level, coords } = node.getImplicitTileInfo();
            const count = 2 ** level;
            const z_count = scheme === "OCTREE" ? count : 1;
            const z = coords.z ?? 0;
            const fit = regionGridFitToGocsBox(
                node.getBoundingBox(),
                west + ( east - west ) * coords.x / count, south + ( north - south ) * coords.y / count,
                west + ( east - west ) * ( coords.x + 1 ) / count, south + ( north - south ) * ( coords.y + 1 ) / count,
                min_h + ( max_h - min_h ) * z / z_count, min_h + ( max_h - min_h ) * ( z + 1 ) / z_count,
                8
            );
            worst_excess = Math.max( worst_excess, fit.excess );
            worst_slack = Math.max( worst_slack, fit.slack );
        }
        // 5cm は Tiles3DNode.Box の ITRF -> GOCS 近似と格子の粗さの分 (このタイル幅で数 mm)
        expect( { scheme, west, south, excess_below_5cm: worst_excess < 0.05, slack_below_5cm: worst_slack < 0.05 } )
            .toEqual( { scheme, west, south, excess_below_5cm: true, slack_below_5cm: true } );
    }
} );


// geometricError は transform のスケールを 1 回だけ受ける。
// 親のスケール済み値を継承するとレベルごとに累乗で増える。
test( "ImplicitTileTree does not compound the geometric error scale per level", async () => {
    const subtree_bin = createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 1 } ],
        childSubtreeAvailability: { constant: 0 },
    } );
    const provider = createSubtreeProviderMock( subtree_bin );

    const transform = GeoMath.setIdentity( GeoMath.createMatrix() );
    transform[0] = 2;   // x 方向 2 倍
    transform[5] = 2;
    transform[10] = 2;

    const root_json = {
        asset: { version: "1.1" },
        geometricError: 100,
        root: {
            transform: Array.from( transform ),
            boundingVolume: { box: [ 0, 0, 0, 100, 0, 0, 0, 100, 0, 0, 0, 100 ] },
            geometricError: 100,
            content: { uri: "content/{level}/{x}/{y}.glb" },
            implicitTiling: {
                subdivisionScheme: "QUADTREE",
                subtreeLevels: 3,
                availableLevels: 3,
                subtrees: { uri: "subtrees/{level}.{x}.{y}.subtree" },
            },
        },
    };

    const scene = createSceneMock( undefined, {
        provider,
    } );

    const root = await new ImplicitTileTree(
        /** @type {any} */ ( scene ),
        new Tiles3DTileset( root_json ),
        root_json
    ).createTree();

    // 100 * scale(2)
    expect( root.getGeometricError() ).toBeCloseTo( 200, 6 );

    const level1 = root.children[0];
    // (100 / 2) * scale(2) = 100。累乗なら 200
    expect( level1.getGeometricError() ).toBeCloseTo( 100, 6 );

    const level2 = level1.children[0];
    // (100 / 4) * scale(2) = 50。累乗なら 200
    expect( level2.getGeometricError() ).toBeCloseTo( 50, 6 );
} );


// geometricError: 0 は仕様上正当 (それ以上細分しないタイル)。
// 真偽値判定で弾くとタイルセットが丸ごと無言で消える。
test( "ImplicitTileTree accepts geometricError 0", async () => {
    const subtree_bin = createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 1 } ],
        childSubtreeAvailability: { constant: 0 },
    } );
    const provider = createSubtreeProviderMock( subtree_bin );

    const root_json = {
        asset: { version: "1.1" },
        geometricError: 0,
        root: {
            boundingVolume: { box: [ -3978000, 3370000, 3662000, 100, 0, 0, 0, 100, 0, 0, 0, 100 ] },
            geometricError: 0,
            content: { uri: "content/{level}/{x}/{y}.glb" },
            implicitTiling: {
                subdivisionScheme: "QUADTREE",
                subtreeLevels: 1,
                availableLevels: 1,
                subtrees: { uri: "subtrees/{level}.{x}.{y}.subtree" },
            },
        },
    };

    const scene = createSceneMock( undefined, { provider } );

    const root = await new ImplicitTileTree(
        /** @type {any} */ ( scene ), new Tiles3DTileset( root_json ), root_json
    ).createTree();

    expect( root ).toBeDefined();
    expect( root.getGeometricError() ).toBe( 0 );
    expect( scene.load_errors ).toEqual( [] );
} );


// content テンプレート無しの implicit root (bounding volume だけの骨組み)
// でも木は作れる。弾くとタイルセットが丸ごと消える。
test( "ImplicitTileTree builds a tree without a content template", async () => {
    const subtree_bin = createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 0 } ],
        childSubtreeAvailability: { constant: 0 },
    } );
    const provider = createSubtreeProviderMock( subtree_bin );

    const root_json = {
        asset: { version: "1.1" },
        geometricError: 100,
        root: {
            boundingVolume: { box: [ -3978000, 3370000, 3662000, 100, 0, 0, 0, 100, 0, 0, 0, 100 ] },
            geometricError: 100,
            implicitTiling: {
                subdivisionScheme: "QUADTREE",
                subtreeLevels: 2,
                availableLevels: 2,
                subtrees: { uri: "subtrees/{level}.{x}.{y}.subtree" },
            },
        },
    };

    const scene = createSceneMock( undefined, {
        provider,
    } );

    const root = await new ImplicitTileTree(
        /** @type {any} */ ( scene ), new Tiles3DTileset( root_json ), root_json
    ).createTree();

    expect( root ).toBeDefined();
    expect( root.hasMeshContent() ).toBe( false );
    expect( root.children ).toHaveLength( 4 );
} );


// 弾くときは理由を出す。黙って undefined を返すとタイルセットが
// 1 枚も出ないのに手掛かりが残らない。
test( "ImplicitTileTree reports why it refused to build a tree", async () => {
    const provider = createSubtreeProviderMock( createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        childSubtreeAvailability: { constant: 0 },
    } ) );

    const makeScene = () => createSceneMock( undefined, { provider } );

    const tiling = {
        subdivisionScheme: "QUADTREE",
        subtreeLevels: 1,
        availableLevels: 1,
        subtrees: { uri: "subtrees/{level}.{x}.{y}.subtree" },
    };

    const no_error_scene = makeScene();
    const no_error_json = {
        asset: { version: "1.1" },
        geometricError: 100,
        root: {
            boundingVolume: { box: [ -3978000, 3370000, 3662000, 100, 0, 0, 0, 100, 0, 0, 0, 100 ] },
            content: { uri: "c/{level}/{x}/{y}.glb" },
            implicitTiling: tiling,
        },
    };
    expect( await new ImplicitTileTree(
        /** @type {any} */ ( no_error_scene ), new Tiles3DTileset( no_error_json ), no_error_json
    ).createTree() ).toBeUndefined();
    expect( no_error_scene.load_errors ).toHaveLength( 1 );
    expect( no_error_scene.load_errors[0].message ).toContain( "geometricError" );

    const bad_bv_scene = makeScene();
    const bad_bv_json = {
        asset: { version: "1.1" },
        geometricError: 100,
        root: {
            boundingVolume: { extensions: { "3DTILES_bounding_volume_S2": { token: "1" } } },
            geometricError: 100,
            content: { uri: "c/{level}/{x}/{y}.glb" },
            implicitTiling: tiling,
        },
    };
    expect( await new ImplicitTileTree(
        /** @type {any} */ ( bad_bv_scene ), new Tiles3DTileset( bad_bv_json ), bad_bv_json
    ).createTree() ).toBeUndefined();
    expect( bad_bv_scene.load_errors ).toHaveLength( 1 );
    expect( bad_bv_scene.load_errors[0].message ).toContain( "boundingVolume" );
} );


// implicit root が region / sphere でもツリーを構築する
test( "ImplicitTileTree creates a root for region boundingVolume", async () => {
    const subtree_bin = createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 1 } ],
        childSubtreeAvailability: { constant: 0 },
    } );
    const provider = createSubtreeProviderMock( subtree_bin );

    // 東京付近の小さな region (radians)
    const to_rad = Math.PI / 180;
    const west = 139.74 * to_rad;
    const south = 35.67 * to_rad;
    const east = 139.76 * to_rad;
    const north = 35.69 * to_rad;
    const root_json = {
        asset: { version: "1.1" },
        geometricError: 100,
        root: {
            boundingVolume: { region: [west, south, east, north, 0, 100] },
            geometricError: 100,
            content: { uri: "content/{level}/{x}/{y}.glb" },
            implicitTiling: {
                subdivisionScheme: "QUADTREE",
                subtreeLevels: 1,
                availableLevels: 1,
                subtrees: { uri: "subtrees/{level}.{x}.{y}.subtree" },
            },
        },
    };

    const scene = createSceneMock( undefined, {
        provider,
    } );

    const root = await new ImplicitTileTree(
        /** @type {any} */ ( scene ),
        new Tiles3DTileset( root_json ),
        root_json
    ).createTree();

    expect( root ).toBeDefined();
    const center = root.getBoundingBox().getCenter();
    // 東京付近の GOCS 上にあること (原点や未定義に落ちない)
    expect( GeoMath.length3( center ) ).toBeGreaterThan( 6e6 );
} );


test( "ImplicitTileTree creates a root for sphere boundingVolume", async () => {
    const subtree_bin = createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 1 } ],
        childSubtreeAvailability: { constant: 0 },
    } );
    const provider = createSubtreeProviderMock( subtree_bin );

    const root_json = {
        asset: { version: "1.1" },
        geometricError: 100,
        root: {
            boundingVolume: { sphere: [-3978000, 3370000, 3662000, 200] },
            geometricError: 100,
            content: { uri: "content/{level}/{x}/{y}.glb" },
            implicitTiling: {
                subdivisionScheme: "QUADTREE",
                subtreeLevels: 1,
                availableLevels: 1,
                subtrees: { uri: "subtrees/{level}.{x}.{y}.subtree" },
            },
        },
    };

    const scene = createSceneMock( undefined, {
        provider,
    } );

    const root = await new ImplicitTileTree(
        /** @type {any} */ ( scene ),
        new Tiles3DTileset( root_json ),
        root_json
    ).createTree();

    expect( root ).toBeDefined();
    expect( root.getBoundingBox().getSize()[0] ).toBeGreaterThan( 100 );
} );


// ルート subtree が取れないときも同じ問題が起きる。availability 未初期化のまま木を作ると TypeError になり、
// 通知に原因と無関係な文言が出る。
test( "ImplicitTileTree builds no tree and logs nothing when the provider returns null for the root subtree", async () => {
    const root_json = {
        asset: { version: "1.1" },
        geometricError: 100,
        root: {
            boundingVolume: { sphere: [-3978000, 3370000, 3662000, 200] },
            geometricError: 100,
            content: { uri: "content/{level}/{x}/{y}.glb" },
            implicitTiling: {
                subdivisionScheme: "QUADTREE",
                subtreeLevels: 1,
                availableLevels: 1,
                subtrees: { uri: "subtrees/{level}.{x}.{y}.subtree" },
            },
        },
    };

    const scene = createSceneMock( undefined, {
        provider: createSubtreeProviderMock( null ),   // 返すデータが無い
    } );

    const root = await new ImplicitTileTree(
        /** @type {any} */ ( scene ),
        new Tiles3DTileset( root_json ),
        root_json
    ).createTree();

    expect( root ).toBeUndefined();
    expect( scene.load_errors ).toEqual( [] );
} );


test( "Subtree does not fetch a subtree or buffer uri with a disallowed scheme", async () => {
    const requested = [];
    const provider = createSubtreeProviderMock( createSubtreeBinary( {
        buffers: [ { uri: "file:///tmp/tiles.bin", byteLength: 1 } ],
        bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: 1 } ],
        tileAvailability: { bitstream: 0, availableCount: 1 },
        childSubtreeAvailability: { constant: 0 },
    } ) );

    const file_tiling = { ...QUADTREE_TILING, subtrees: { uri: "file:///tmp/{level}.{x}.{y}.subtree" } };
    const by_template = new Subtree( provider, file_tiling, 0, { x: 0, y: 0 } );
    expect( await by_template.requestSubtree( 0, { x: 0, y: 0 } ) ).toBe( false );
    expect( by_template.getLastError().code ).toBe( Viewer.LogCode.REJECTED_URL );
    expect( provider.requested_uris ).toEqual( [] );

    const by_buffer = new Subtree( provider, QUADTREE_TILING, 0, { x: 0, y: 0 } );
    expect( await by_buffer.requestSubtree( 0, { x: 0, y: 0 } ) ).toBe( false );
    expect( by_buffer.getLastError().code ).toBe( Viewer.LogCode.REJECTED_URL );
    expect( provider.requested_uris ).toEqual( [ "subtrees/0.0.0.subtree" ] );
    void requested;
} );


test( "ImplicitTileTree reports rejected_url for a root subtree uri with a disallowed scheme", async () => {
    const root_json = {
        asset: { version: "1.1" }, geometricError: 100,
        root: {
            boundingVolume: { sphere: [-3978000, 3370000, 3662000, 200] }, geometricError: 100,
            content: { uri: "content/{level}/{x}/{y}.glb" },
            implicitTiling: { subdivisionScheme: "QUADTREE", subtreeLevels: 1, availableLevels: 1,
                              subtrees: { uri: "javascript:alert({level})" } },
        },
    };
    const provider = createSubtreeProviderMock( createSubtreeBinary( { tileAvailability: { constant: 1 }, childSubtreeAvailability: { constant: 0 } } ) );
    const scene = createLoadErrorSceneMock( provider );

    const root = await new ImplicitTileTree( scene, new Tiles3DTileset( root_json ), root_json ).createTree();

    expect( root ).toBeUndefined();
    expect( provider.requested_uris ).toEqual( [] );
    expect( scene.load_errors ).toEqual( [ expect.objectContaining( { code: Viewer.LogCode.REJECTED_URL, level: "error" } ) ] );
} );


test( "ImplicitTileTree refuses a subtreeLevels that would expand unboundedly", async () => {
    const subtree_bin = createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 1 } ],
        childSubtreeAvailability: { constant: 0 },
    } );

    const box = [
        -3978000, 3370000, 3662000,
        100, 0, 0,
        0, 100, 0,
        0, 0, 100,
    ];
    const makeRootJson = ( scheme, subtree_levels ) => ( {
        asset: { version: "1.1" },
        geometricError: 100,
        root: {
            boundingVolume: { box: box.slice() },
            geometricError: 100,
            content: { uri: "content/{level}/{x}/{y}.glb" },
            implicitTiling: {
                subdivisionScheme: scheme,
                subtreeLevels: subtree_levels,
                availableLevels: subtree_levels,
                subtrees: { uri: "subtrees/{level}.{x}.{y}.subtree" },
            },
        },
    } );

    const buildTree = async ( scheme, subtree_levels ) => {
        const root_json = makeRootJson( scheme, subtree_levels );
        const scene = createSceneMock( undefined, {
            provider: createSubtreeProviderMock( subtree_bin ),
        } );
        const root = await new ImplicitTileTree(
            /** @type {any} */ ( scene ),
            new Tiles3DTileset( root_json ),
            root_json
        ).createTree();
        const load_errors = scene.load_errors;
        return { root, messages: load_errors.map( e => e.message ), load_errors };
    };

    // OCTREE の subtreeLevels 20 は 8^19 ノード。上限が無いと同期展開で固まる
    const hostile = await buildTree( "OCTREE", 20 );
    expect( hostile.root ).toBeUndefined();
    expect( hostile.messages.join( "\n" ) ).toMatch( /subtreeLevels 20/ );
    expect( hostile.load_errors ).toHaveLength( 1 );
    expect( hostile.load_errors[0] ).toMatchObject( { code: "exceeded_limit", level: "error" } );

    // 実データの範囲は展開される (過剰拒否の検出)
    const normal = await buildTree( "QUADTREE", 3 );
    expect( normal.root ).toBeDefined();
    expect( normal.root.children.length ).toBe( 4 );
    expect( normal.messages ).toEqual( [] );
} );


// MAX_MORTON_BITS には抵触しないが MAX_SUBTREE_NODES だけを超える水準。
// このガードだけを単独で踏むテストが無いと、無効化してもここ以外の全テストが green のまま通る
test( "ImplicitTileTree refuses a subtreeLevels that exceeds MAX_SUBTREE_NODES alone", async () => {
    const subtree_bin = createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 1 } ],
        childSubtreeAvailability: { constant: 0 },
    } );

    const buildTree = async ( subtree_levels ) => {
        const root_json = {
            asset: { version: "1.1" },
            geometricError: 100,
            root: {
                boundingVolume: { box: [ -3978000, 3370000, 3662000, 100, 0, 0, 0, 100, 0, 0, 0, 100 ] },
                geometricError: 100,
                content: { uri: "content/{level}/{x}/{y}.glb" },
                implicitTiling: {
                    subdivisionScheme: "QUADTREE",
                    subtreeLevels: subtree_levels,
                    availableLevels: subtree_levels,
                    subtrees: { uri: "subtrees/{level}.{x}.{y}.subtree" },
                },
            },
        };
        const scene = createSceneMock( undefined, {
            provider: createSubtreeProviderMock( subtree_bin ),
        } );
        const root = await new ImplicitTileTree(
            /** @type {any} */ ( scene ), new Tiles3DTileset( root_json ), root_json
        ).createTree();
        const load_errors = scene.load_errors;
        return { root, messages: load_errors.map( e => e.message ), load_errors };
    };

    // QUADTREE の subtreeLevels 11: morton bits = 2*11 = 22 (<=31, MAX_MORTON_BITS は踏まない)
    // だが node 数は 4^1+...+4^10 = 1398100 > 500000 (MAX_SUBTREE_NODES)
    const hostile = await buildTree( 11 );
    expect( hostile.root ).toBeUndefined();
    expect( hostile.messages.join( "\n" ) ).toMatch( /expands to more than/ );
    expect( hostile.load_errors ).toHaveLength( 1 );
    expect( hostile.load_errors[0] ).toMatchObject( { code: "exceeded_limit", level: "error" } );

    // 一つ手前の 10 段は node 数 349524 で収まる (過剰拒否の検出)
    const normal = await buildTree( 10 );
    expect( normal.root ).toBeDefined();
    expect( normal.root.children.length ).toBe( 4 );
    expect( normal.messages ).toEqual( [] );
} );


test( "ImplicitTileTree reports parse_error for a structurally invalid root subtree", async () => {
    const subtree_bin = createSubtreeBinary( {} );   // tileAvailability/childSubtreeAvailability が無い
    const root_json = createImplicitRootJson( 2, 4 );
    const scene = createSceneMock( undefined, {
        provider: createSubtreeProviderMock( subtree_bin ),
    } );
    const load_errors = scene.load_errors;
    const root = await new ImplicitTileTree(
        /** @type {any} */ ( scene ), new Tiles3DTileset( root_json ), root_json
    ).createTree();

    expect( root ).toBeUndefined();
    expect( load_errors ).toHaveLength( 1 );
    expect( load_errors[0].code ).toBe( "parse_error" );
    expect( load_errors[0].level ).toBe( "error" );
} );


test( "ImplicitTileTree reports fetch_error for a failed child subtree fetch", async () => {
    const root_subtree_bin = createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 1 } ],
        childSubtreeAvailability: { constant: 1 },
    } );
    const provider = {
        requestContent: ( uri ) => uri.startsWith( "subtrees/0." ) ? Promise.resolve( root_subtree_bin ) : Promise.reject( new Error( "HTTP 404 Not Found" ) ),
    };
    const root_json = createImplicitRootJson( 2, 4 );
    const scene = createSceneMock( undefined, { provider } );
    const load_errors = scene.load_errors;
    const tree = new ImplicitTileTree( /** @type {any} */ ( scene ), new Tiles3DTileset( root_json ), root_json );
    const root = await tree.createTree();
    const boundary = root.children[0];
    expect( boundary.getImplicitTileInfo().subtree_indices.length ).toBeGreaterThan( 0 );

    tree.requestSubtree( boundary );
    await flushMicrotasks();
    await flushMicrotasks();

    expect( load_errors.length ).toBeGreaterThan( 0 );
    expect( load_errors[0].code ).toBe( "fetch_error" );
    expect( load_errors[0].level ).toBe( "warning" );
} );


/** QUADTREE/OCTREE の子タイル座標 (3D Tiles 1.1 の Implicit Tiling の子タイルの座標) */
function expectedChildCoords( parent_coords, child_index, is_octree )
{
    const coords = {
        x: 2 * parent_coords.x + ( child_index & 1 ),
        y: 2 * parent_coords.y + ( ( child_index >> 1 ) & 1 ),
    };
    if ( is_octree ) {
        coords.z = 2 * ( parent_coords.z ?? 0 ) + ( ( child_index >> 2 ) & 1 );
    }
    return coords;
}


/** implicit root_json を subtreeLevels/availableLevels/childSubtreeAvailability 付きで作る */
function createImplicitRootJson( subtree_levels, available_levels )
{
    return {
        asset: { version: "1.1" },
        geometricError: 100,
        root: {
            boundingVolume: { box: [ -3978000, 3370000, 3662000, 100, 0, 0, 0, 100, 0, 0, 0, 100 ] },
            geometricError: 100,
            content: { uri: "content/{level}/{x}/{y}.glb" },
            implicitTiling: {
                subdivisionScheme: "QUADTREE",
                subtreeLevels: subtree_levels,
                availableLevels: available_levels,
                subtrees: { uri: "subtrees/{level}.{x}.{y}.subtree" },
            },
        },
    };
}


async function stepChild( tree, node, expected_coords )
{
    if ( node.children.length === 0 ) {
        tree.requestSubtree( node );
        await flushMicrotasks();
        await flushMicrotasks();
    }

    const found = node.children.find( ( child ) => {
        const coords = child.getImplicitTileInfo().coords;
        return coords.x === expected_coords.x && coords.y === expected_coords.y;
    } );
    expect( found ).toBeDefined();
    return found;
}


// 境界ノード (subtree_indices を持つ) が剪定されても、再訪問で子 subtree を
// 要求し直して生え直す。availability は subtree にキャッシュ済みなので再フェッチしない
test( "ImplicitTileTree rebuilds a pruned boundary node's children without refetching", async () => {
    const subtree_bin = createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 1 } ],
        childSubtreeAvailability: { constant: 1 },
    } );
    const requested_uris = [];
    const provider = {
        requestContent: ( uri ) => {
            requested_uris.push( uri );
            return Promise.resolve( subtree_bin );
        },
    };
    const root_json = createImplicitRootJson( 2, 4 );
    const scene = createSceneMock( undefined, {
        provider,
    } );

    const tree = new ImplicitTileTree( /** @type {any} */ ( scene ), new Tiles3DTileset( root_json ), root_json );
    const root = await tree.createTree();

    const boundary = root.children[0];
    expect( boundary.getImplicitTileInfo().subtree_indices.length ).toBeGreaterThan( 0 );

    tree.requestSubtree( boundary );
    await flushMicrotasks();
    await flushMicrotasks();
    expect( boundary.children.length ).toBe( 4 );

    const uris_before_prune = requested_uris.length;

    // 剪定 (ImplicitTileTraverseTask._deleteNodeCache が呼ぶ経路と同じ)
    boundary.clearChildNode();
    expect( boundary.children.length ).toBe( 0 );
    // 境界情報自体は消えていない
    expect( boundary.getImplicitTileInfo().subtree_indices.length ).toBeGreaterThan( 0 );

    // 再訪問
    tree.requestSubtree( boundary );
    await flushMicrotasks();
    await flushMicrotasks();

    expect( boundary.children.length ).toBe( 4 );
    // 読み込み済みの subtree を再利用するので、ネットワーク要求は増えない
    expect( requested_uris.length ).toBe( uris_before_prune );
} );


// 境界ではない中間ノード (subtree_indices が空) が剪定された場合も、
// 同じ subtree の availability から再フェッチなしで子を作り直せる
test( "ImplicitTileTree rebuilds a pruned intermediate node's children from the same subtree", async () => {
    const subtree_bin = createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 1 } ],
        childSubtreeAvailability: { constant: 0 },
    } );
    const root_json = createImplicitRootJson( 3, 3 );
    const scene = createSceneMock( undefined, {
        provider: createSubtreeProviderMock( subtree_bin ),
    } );

    const tree = new ImplicitTileTree( /** @type {any} */ ( scene ), new Tiles3DTileset( root_json ), root_json );
    const root = await tree.createTree();

    const intermediate = root.children[0];
    const info = intermediate.getImplicitTileInfo();
    expect( info.subtree_indices.length ).toBe( 0 );   // 境界ではない
    expect( info.expandable ).toBe( true );
    expect( intermediate.children.length ).toBe( 4 );

    intermediate.clearChildNode();
    expect( intermediate.children.length ).toBe( 0 );

    // 同期的に直る (ネットワーク要求を経由しない)
    tree.requestSubtree( intermediate );
    expect( intermediate.children.length ).toBe( 4 );
} );


// subtree の取得が失敗しても subtree_indices は残り、剪定の後に再訪問すれば再要求される。
// 剪定までは取り直さない (毎フレーム取り直すと、失敗し続ける subtree を際限なく要求する)
test( "ImplicitTileTree retries a failed child subtree once the boundary node is pruned", async () => {
    // ルート (level 0) は常に childSubtreeAvailability:1 で境界を作る
    const root_subtree_bin = createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 1 } ],
        childSubtreeAvailability: { constant: 1 },
    } );
    const child_subtree_bin = createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 1 } ],
        childSubtreeAvailability: { constant: 0 },
    } );
    let fail = true;
    const requested = [];
    const provider = {
        requestContent: ( uri ) => {
            requested.push( uri );
            if ( uri.startsWith( "subtrees/0." ) ) {
                return Promise.resolve( root_subtree_bin );
            }
            // 境界の子 subtree (level 2) だけ最初は失敗させる
            if ( fail && uri.startsWith( "subtrees/2." ) ) {
                return Promise.reject( new Error( "HTTP 503 Service Unavailable" ) );
            }
            return Promise.resolve( child_subtree_bin );
        },
    };
    const root_json = createImplicitRootJson( 2, 4 );
    const scene = createSceneMock( undefined, {
        provider,
    } );

    const tree = new ImplicitTileTree( /** @type {any} */ ( scene ), new Tiles3DTileset( root_json ), root_json );
    const root = await tree.createTree();
    const boundary = root.children[0];
    expect( boundary.getImplicitTileInfo().subtree_indices.length ).toBeGreaterThan( 0 );

    tree.requestSubtree( boundary );
    await flushMicrotasks();
    await flushMicrotasks();
    // 全部取得失敗。取れなかった場所には親が穴埋めする代わりのノードが入る
    expect( boundary.children.map( child => child.getImplicitTileInfo().unavailable ) ).toEqual( [ true, true, true, true ] );
    // 失敗しても境界情報は残る (消えると二度と再要求されない)
    expect( boundary.getImplicitTileInfo().subtree_indices.length ).toBeGreaterThan( 0 );

    fail = false;
    const requested_before_revisit = requested.length;
    tree.requestSubtree( boundary );
    await flushMicrotasks();
    expect( requested.length ).toBe( requested_before_revisit );   // 剪定前の再訪問では取り直さない

    boundary.clearChildNode();
    tree.requestSubtree( boundary );
    await flushMicrotasks();
    await flushMicrotasks();
    expect( boundary.children.map( child => child.getImplicitTileInfo().unavailable ?? false ) ).toEqual( [ false, false, false, false ] );
} );


// 子 subtree は全部そろってから足す。届いた子から足すと、届いていない子の場所が親にも子にも埋まらない
test( "ImplicitTileTree adds the child subtrees of a boundary node together once all of them settle", async () => {
    const root_subtree_bin = createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 1 } ],
        childSubtreeAvailability: { constant: 1 },
    } );
    const child_subtree_bin = createSubtreeBinary( SUBTREE_ALL_AVAILABLE );
    const late = createDeferred();
    const provider = {
        requestContent: ( uri ) => {
            if ( uri.startsWith( "subtrees/0." ) ) {
                return Promise.resolve( root_subtree_bin );
            }
            return uri === "subtrees/2.1.1.subtree" ? late.promise : Promise.resolve( child_subtree_bin );
        },
    };
    const root_json = createImplicitRootJson( 2, 4 );
    const scene = createSceneMock( undefined, { provider } );
    const tree = new ImplicitTileTree( /** @type {any} */ ( scene ), new Tiles3DTileset( root_json ), root_json );
    const root = await tree.createTree();
    const boundary = root.children[0];

    tree.requestSubtree( boundary );
    await flushMicrotasks();
    const count_while_one_is_pending = boundary.children.length;

    late.resolve( child_subtree_bin );
    await flushMicrotasks();

    expect( [ count_while_one_is_pending, boundary.children.length ] ).toEqual( [ 0, 4 ] );
} );


// 取れなかった子 subtree の場所には代わりのノードを置き、親が穴埋めできるようにする
test.each( [
    [ "returns null", () => Promise.resolve( null ), 0 ],
    [ "rejects", () => Promise.reject( new Error( "HTTP 500" ) ), 1 ],
] )( "ImplicitTileTree puts an unavailable node where the provider %s for a child subtree", async ( _label, child_result, log_count ) => {
    const root_subtree_bin = createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 1 } ],
        childSubtreeAvailability: { constant: 1 },
    } );
    const child_subtree_bin = createSubtreeBinary( SUBTREE_ALL_AVAILABLE );
    const provider = {
        requestContent: ( uri ) => {
            if ( uri.startsWith( "subtrees/0." ) ) {
                return Promise.resolve( root_subtree_bin );
            }
            return uri === "subtrees/2.1.1.subtree" ? child_result() : Promise.resolve( child_subtree_bin );
        },
    };
    const root_json = createImplicitRootJson( 2, 4 );
    const scene = createSceneMock( undefined, { provider } );
    const tree = new ImplicitTileTree( /** @type {any} */ ( scene ), new Tiles3DTileset( root_json ), root_json );
    const root = await tree.createTree();
    const boundary = root.children[0];

    tree.requestSubtree( boundary );
    await flushMicrotasks();

    const unavailable = boundary.children
        .filter( child => child.getImplicitTileInfo().unavailable )
        .map( child => child.getImplicitTileInfo().coords );
    expect( [ boundary.children.length, unavailable ] ).toEqual( [ 4, [ { x: 1, y: 1 } ] ] );
    expect( scene.load_errors ).toHaveLength( log_count );
} );


/** root subtree の取得を止めておき、シーンを外した (abort した) 後に結果を返す */
async function createTreeAbortedWhileLoading( root_subtree_result )
{
    const pending = createDeferred();
    const provider = { requestContent: () => pending.promise };
    const root_json = createImplicitRootJson( 2, 4 );
    const scene = createLoadErrorSceneMock( provider );
    const controller = new AbortController();
    const tree = new ImplicitTileTree( scene, new Tiles3DTileset( root_json ), root_json, controller.signal );

    const created = tree.createTree();
    controller.abort();
    pending.resolve( root_subtree_result );

    return { root: await created, tree, scene };
}


// シーンを外した後に中断で失敗しても、外したシーンへ level error のログ を出さない
test( "ImplicitTileTree does not report a root subtree aborted by removing the scene", async () => {
    const { scene } = await createTreeAbortedWhileLoading( null );

    expect( scene.load_errors ).toEqual( [] );
} );


// AbortSignal を見ない provider が後から結果を返しても、外したシーンの木を作らない
test( "ImplicitTileTree does not build a tree after the scene is removed", async () => {
    const { root, tree } = await createTreeAbortedWhileLoading( createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 1 } ],
        childSubtreeAvailability: { constant: 0 },
    } ) );

    expect( [ root, tree.getRootNode() ] ).toEqual( [ undefined, undefined ] );
} );


test( "ImplicitTileTree neither adds nor reports child subtrees that arrive after the scene is removed", async () => {
    const root_subtree_bin = createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 1 } ],
        childSubtreeAvailability: { constant: 1 },
    } );
    const children = createDeferred();
    const provider = {
        requestContent: ( uri ) => ( uri.startsWith( "subtrees/0." ) ? Promise.resolve( root_subtree_bin ) : children.promise ),
    };
    const root_json = createImplicitRootJson( 2, 4 );
    const scene = createLoadErrorSceneMock( provider );
    const controller = new AbortController();
    const tree = new ImplicitTileTree( scene, new Tiles3DTileset( root_json ), root_json, controller.signal );
    const root = await tree.createTree();
    const boundary = root.children[0];

    tree.requestSubtree( boundary );
    controller.abort();
    children.resolve( null );
    await flushMicrotasks();

    expect( [ boundary.children.length, scene.load_errors ] ).toEqual( [ 0, [] ] );
} );


// 要求中に再訪問しても二重に fetch しない (成功・失敗・重複のいずれでもフラグは落ちる)
test( "ImplicitTileTree does not dispatch a second request while one is in flight", async () => {
    const good = createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 1 } ],
        childSubtreeAvailability: { constant: 1 },
    } );
    const requested = [];
    const provider = {
        requestContent: ( uri ) => {
            requested.push( uri );
            return Promise.resolve( good );
        },
    };
    const root_json = createImplicitRootJson( 2, 4 );
    const scene = createSceneMock( undefined, {
        provider,
    } );

    const tree = new ImplicitTileTree( /** @type {any} */ ( scene ), new Tiles3DTileset( root_json ), root_json );
    const root = await tree.createTree();
    const boundary = root.children[0];

    requested.length = 0;   // createTree 分のルート取得を除外
    tree.requestSubtree( boundary );
    tree.requestSubtree( boundary );   // 同期的に 2 回。要求中フラグが 2 回目を止める
    const dispatched_sync = requested.length;

    await flushMicrotasks();
    await flushMicrotasks();

    expect( dispatched_sync ).toBe( 4 );   // 4 子分だけ (2 回目は何も要求しない)
    expect( requested.length ).toBe( 4 );  // 解決後も増えない
    expect( boundary.children.length ).toBe( 4 );
} );


// 複数世代の subtree を連鎖させても、タイル座標が 32bit の << で破損しない。morton をリセットしないと累積ビット数が 31bit を超える。
// QUADTREE subtreeLevels=6 を 3 世代連鎖し、レベル 17 (座標 34bit) まで降りる。
test( "ImplicitTileTree keeps tile coordinates correct across chained subtree generations", async () => {
    const subtree_bin = createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 1 } ],
        childSubtreeAvailability: { constant: 1 },
    } );
    const root_json = createImplicitRootJson( 6, 18 );
    const scene = createSceneMock( undefined, {
        provider: createSubtreeProviderMock( subtree_bin ),
    } );

    const tree = new ImplicitTileTree( /** @type {any} */ ( scene ), new Tiles3DTileset( root_json ), root_json );
    const root = await tree.createTree();

    // 常に「右上」(child_index 3) を選んで降りる。世代の境界はレベル 6 と 12
    const TOTAL_STEPS = 17;
    let node = root;
    let coords = { x: 0, y: 0 };
    for ( let i = 0; i < TOTAL_STEPS; ++i ) {
        coords = expectedChildCoords( coords, 3, false );
        node = await stepChild( tree, node, coords );
    }

    expect( node.getImplicitTileInfo().level ).toBe( TOTAL_STEPS );
    expect( coords.x ).toBe( 2 ** TOTAL_STEPS - 1 );
    expect( coords.y ).toBe( 2 ** TOTAL_STEPS - 1 );
    expect( node.getImplicitTileInfo().coords ).toEqual( coords );

    // content uri もグローバル座標で正しく埋まる (座標破損の影響を直接受ける経路)
    const content = node.contents[0];
    expect( content.uri ).toBe( `content/${TOTAL_STEPS}/${coords.x}/${coords.y}.glb` );
} );


// subtreeLevels 1 では subtree の root 自身が最深段。root の先の子 subtree を集めないと、木が root から先へ育たない
test( "ImplicitTileTree descends through child subtrees when subtreeLevels is 1", async () => {
    const subtree_bin = createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 1 } ],
        childSubtreeAvailability: { constant: 1 },
    } );
    const root_json = createImplicitRootJson( 1, 3 );
    const scene = createSceneMock( undefined, {
        provider: createSubtreeProviderMock( subtree_bin ),
    } );

    const tree = new ImplicitTileTree( /** @type {any} */ ( scene ), new Tiles3DTileset( root_json ), root_json );
    const root = await tree.createTree();

    expect( root.getImplicitTileInfo().subtree_indices ).toEqual( [ 0, 1, 2, 3 ] );
    expect( root.getImplicitTileInfo().expandable ).toBe( true );

    const child = await stepChild( tree, root, expectedChildCoords( { x: 0, y: 0 }, 3, false ) );
    expect( root.children.length ).toBe( 4 );
    expect( child.getImplicitTileInfo().subtree_indices ).toEqual( [ 0, 1, 2, 3 ] );

    const grandchild = await stepChild( tree, child, expectedChildCoords( { x: 1, y: 1 }, 0, false ) );
    expect( grandchild.getImplicitTileInfo().level ).toBe( 2 );
    expect( grandchild.contents[0].uri ).toBe( "content/2/2/2.glb" );
} );


// ImplicitTiling「Template URIs」: content の template URI も変数を出現ごとに置換する
test( "ImplicitTileTree substitutes every occurrence of each variable in the content template", async () => {
    const subtree_bin = createSubtreeBinary( {
        tileAvailability: { constant: 1 },
        contentAvailability: [ { constant: 1 } ],
        childSubtreeAvailability: { constant: 0 },
    } );

    const createTree = async ( scheme, content_uri ) => {
        const root_json = createImplicitRootJson( 2, 2 );
        root_json.root.content.uri = content_uri;
        root_json.root.implicitTiling.subdivisionScheme = scheme;
        if ( scheme === "OCTREE" ) {
            root_json.root.implicitTiling.subtrees.uri = "subtrees/{level}.{x}.{y}.{z}.subtree";
        }
        const scene = createSceneMock( undefined, {
            provider: createSubtreeProviderMock( subtree_bin ),
        } );
        return await new ImplicitTileTree( /** @type {any} */ ( scene ), new Tiles3DTileset( root_json ), root_json ).createTree();
    };

    const quad = await createTree( "QUADTREE", "content/{level}/{x}/{y}/{level}_{x}_{y}.glb" );
    expect( quad.contents[0].uri ).toBe( "content/0/0/0/0_0_0.glb" );
    const quad_uris = quad.children.map( child => child.contents[0].uri ).sort();
    expect( quad_uris ).toEqual( [
        "content/1/0/0/1_0_0.glb", "content/1/0/1/1_0_1.glb", "content/1/1/0/1_1_0.glb", "content/1/1/1/1_1_1.glb",
    ] );

    const oct = await createTree( "OCTREE", "c/{z}{z}/{level}-{x}-{y}-{z}.glb" );
    const oct_uris = oct.children.map( child => child.contents[0].uri );
    expect( oct_uris ).toContain( "c/11/1-1-1-1.glb" );
    expect( oct_uris ).toContain( "c/00/1-1-0-0.glb" );
    expect( oct_uris.every( uri => !uri.includes( "{" ) ) ).toBe( true );
} );


test( "ImplicitTileTree logs each refused tree and failed root subtree with its code at level error", async () => {
    const { PARSE_ERROR, EXCEEDED_LIMIT, FETCH_ERROR, REJECTED_URL } = Viewer.LogCode;
    const good = createSubtreeBinary( { tileAvailability: { constant: 1 }, childSubtreeAvailability: { constant: 0 } } );
    const buildTree = async ( { root = {}, tiling = {}, subtree = good } ) => {
        const root_json = createImplicitRootJson( 2, 4 );
        Object.assign( root_json.root, root );
        Object.assign( root_json.root.implicitTiling, tiling );
        const scene = createLoadErrorSceneMock( createSubtreeProviderMock( subtree ) );
        await new ImplicitTileTree( scene, new Tiles3DTileset( root_json ), root_json ).createTree();
        return scene.load_errors.map( loadErrorFields );
    };
    const error_log = ( code, message, feature ) => [ { code, feature, url: undefined, level: "error", source: "tiles_3d", message } ];

    expect( await buildTree( { root: { geometricError: undefined } } ) )
        .toEqual( error_log( PARSE_ERROR, "Implicit tiling not loaded: root tile has no geometricError" ) );
    expect( await buildTree( { root: { boundingVolume: { extensions: { "3DTILES_bounding_volume_S2": {} } } } } ) )
        .toEqual( error_log( PARSE_ERROR, "Implicit tiling not loaded: unsupported root boundingVolume (box / region / sphere only)" ) );
    expect( await buildTree( { tiling: { subtreeLevels: 0 } } ) )
        .toEqual( error_log( PARSE_ERROR, "Implicit tiling not loaded: invalid subtreeLevels (0)" ) );
    expect( await buildTree( { tiling: { subdivisionScheme: "OCTREE", subtreeLevels: 20 } } ) )
        .toEqual( error_log( EXCEEDED_LIMIT, "Implicit tiling not loaded: subtreeLevels 20 needs 60 morton bits (max 31)" ) );
    expect( await buildTree( { tiling: { subtreeLevels: 11 } } ) )
        .toEqual( error_log( EXCEEDED_LIMIT, "Implicit tiling not loaded: subtreeLevels 11 expands to more than 500000 nodes" ) );

    // subtree の失敗は取得なら fetch_error、解析なら parse_error。feature "subtree" で見分け、原因の文を続ける
    expect( await buildTree( { subtree: new Error( "HTTP 404 Not Found" ) } ) )
        .toEqual( error_log( FETCH_ERROR, "Failed to load implicit tiling root subtree: HTTP 404 Not Found", "subtree" ) );
    expect( await buildTree( { subtree: createSubtreeBinary( {} ) } ) )
        .toEqual( error_log( PARSE_ERROR, "Failed to load implicit tiling root subtree: subtree is missing tileAvailability or childSubtreeAvailability", "subtree" ) );
    expect( await buildTree( { tiling: { subtrees: { uri: "file:///tmp/{level}.{x}.{y}.subtree?key=K" } } } ) )
        .toEqual( error_log( REJECTED_URL, "Failed to load implicit tiling root subtree: subtree uri has a disallowed scheme: file:///tmp/0.0.0.subtree", "subtree" ) );
} );


test.each( [
    { subdivisionScheme: "QUADTREE", subtreeLevels: 0 },
    { subdivisionScheme: "OCTREE", subtreeLevels: 20 },
    { subdivisionScheme: "QUADTREE", subtreeLevels: 11 },
] )( "ImplicitTileTree returns no root tile when $subdivisionScheme subtreeLevels $subtreeLevels is refused", async ( tiling ) => {
    const good = createSubtreeBinary( { tileAvailability: { constant: 1 }, childSubtreeAvailability: { constant: 0 } } );
    const root_json = createImplicitRootJson( 2, 4 );
    Object.assign( root_json.root.implicitTiling, tiling );
    const scene = createLoadErrorSceneMock( createSubtreeProviderMock( good ) );
    const tree = new ImplicitTileTree( scene, new Tiles3DTileset( root_json ), root_json );
    expect( await tree.createTree() ).toBeUndefined();
    expect( tree.getRootNode() ).toBeUndefined();
    expect( scene.load_errors ).toHaveLength( 1 );
} );


test( "ImplicitTileTree logs a failed child subtree per subtree with its cause as the code", async () => {
    const { PARSE_ERROR, FETCH_ERROR, REJECTED_URL } = Viewer.LogCode;
    const root_subtree = createSubtreeBinary( {
        tileAvailability: { constant: 1 }, contentAvailability: [ { constant: 1 } ], childSubtreeAvailability: { constant: 1 },
    } );
    const failChildren = async ( child_subtree ) => {
        const provider = {
            requestContent: ( uri ) => {
                if ( uri.startsWith( "subtrees/0." ) ) return Promise.resolve( root_subtree );
                // Error を渡せば取得失敗 (provider は失敗で reject する)
                return child_subtree instanceof Error ? Promise.reject( child_subtree ) : Promise.resolve( child_subtree );
            },
        };
        const root_json = createImplicitRootJson( 2, 4 );
        const scene = createLoadErrorSceneMock( provider );
        const tree = new ImplicitTileTree( scene, new Tiles3DTileset( root_json ), root_json );
        const root = await tree.createTree();
        tree.requestSubtree( root.children[0] );
        await flushMicrotasks();
        await flushMicrotasks();
        return scene.load_errors.map( loadErrorFields ).sort( ( a, b ) => ( a.feature < b.feature ? -1 : 1 ) );
    };
    const perChild = ( code, cause ) => [ [ 0, 0 ], [ 0, 1 ], [ 1, 0 ], [ 1, 1 ] ].map( ( [ x, y ] ) => ( {
        code, feature: `level 2 (${x},${y})`, url: undefined, level: "warning", source: "tiles_3d",
        message: `Failed to load implicit tiling child subtree: level 2 (${x}, ${y}): ${cause}`,
    } ) );

    expect( await failChildren( new Error( "HTTP 404 Not Found" ) ) ).toEqual( perChild( FETCH_ERROR, "HTTP 404 Not Found" ) );
    expect( await failChildren( createSubtreeBinary( {} ) ) ).toEqual( perChild( PARSE_ERROR, "subtree is missing tileAvailability or childSubtreeAvailability" ) );
    expect( await failChildren( createSubtreeBinary( {
        buffers: [ { uri: "file:///tmp/tiles.bin", byteLength: 1 } ],
        bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: 1 } ],
        tileAvailability: { bitstream: 0, availableCount: 1 },
        childSubtreeAvailability: { constant: 0 },
    } ) ) ).toEqual( perChild( REJECTED_URL, "subtree buffer uri has a disallowed scheme: file:///tmp/tiles.bin" ) );
} );


const SUBTREE_ALL_AVAILABLE = {
    tileAvailability: { constant: 1 },
    contentAvailability: [ { constant: 1 } ],
    childSubtreeAvailability: { constant: 0 },
};


// implicit の content は展開したテンプレートを root tileset 基準で解く。列は [テンプレート, provider が受け取る URL, 記録する URL]
const IMPLICIT_CONTENT_URLS = [
    [ "a{level}.glb",                       "a0.glb",                             "a0.glb" ],
    [ "./a{level}.glb",                     "a0.glb",                             "a0.glb" ],
    [ "../a{level}.glb",                    "../a0.glb",                          "../a0.glb" ],
    [ "/x/a{level}.glb",                    "/x/a0.glb",                          "/x/a0.glb" ],
    [ "//host.example/a{level}.glb",        "//host.example/a0.glb",              "//host.example/a0.glb" ],
    [ "https://host.example/a{level}.glb",  "https://host.example/a0.glb",        "https://host.example/a0.glb" ],
    [ "HTTPS://Host.Example/A{level}.glb",  "https://host.example/A0.glb",        "https://host.example/A0.glb" ],
    [ "data:model/gltf-binary;base64,AAAA", "data:model/gltf-binary;base64,AAAA", "data:model/gltf-binary;base64,AAAA" ],
    [ "a{level}.glb?v={x}#{y}",             "a0.glb?v=0#0",                       "a0.glb?v=0#0" ],
    [ "dir\\a{level}.glb",                  "dir/a0.glb",                         "dir/a0.glb" ],
    [ "d/../a{level}.glb?q=../x",           "a0.glb?q=../x",                      "a0.glb?q=../x" ],
];


test( "RequestManager resolves an implicit content template against the root tileset", async () => {
    const actual = [];
    for ( const [ template ] of IMPLICIT_CONTENT_URLS ) {
        const requested = [];
        const provider = {
            options: { relative_content_path: true },
            requestContent: ( uri ) => {
                requested.push( uri );
                return Promise.resolve( uri === "subtrees/0.0.0.subtree" ? encodeJson( SUBTREE_ALL_AVAILABLE ) : null );
            },
        };
        const scene = createSceneMock( undefined, { provider } );
        const root_json = createImplicitRootJson( 1, 1 );
        root_json.root.content.uri = template;
        const root = await new ImplicitTileTree( scene, new Tiles3DTileset( root_json ), root_json ).createTree();

        const manager = new RequestManager( scene, 4, 4 );
        manager.requestContent( root.contents[0] );
        manager.update( [0, 0, 0] );
        await flushMicrotasks();

        actual.push( [ template, requested[1], root.contents[0].getRequestUrl() ] );
    }
    expect( actual ).toEqual( IMPLICIT_CONTENT_URLS );
} );


// 子の box は root の 3 軸に沿って等分したもの。QUADTREE は 3 本目の軸を分けない
test( "ImplicitTileTree splits a box or sphere root into child boxes along the root axes", async () => {
    const itrf = getItrf( new GeoPoint( 139.75, 35.68, 50 ) );
    // 東京の ITRF へ平行移動し、z 軸回りに 30 度回すタイル transform
    const transform = [
        Math.cos( Math.PI / 6 ), Math.sin( Math.PI / 6 ), 0, 0,
        -Math.sin( Math.PI / 6 ), Math.cos( Math.PI / 6 ), 0, 0,
        0, 0, 1, 0,
        itrf[0], itrf[1], itrf[2], 1,
    ];
    const cases = [
        [ "QUADTREE", { box: [ 5, -3, 2, 60, 80, 0, -40, 30, 0, 0, 0, 25 ] }, [ 5, -3, 2 ], [ [ 60, 80, 0 ], [ -40, 30, 0 ], [ 0, 0, 25 ] ] ],
        [ "OCTREE", { sphere: [ 5, -3, 2, 40 ] }, [ 5, -3, 2 ], [ [ 40, 0, 0 ], [ 0, 40, 0 ], [ 0, 0, 40 ] ] ],
    ];

    const maxDifference = ( actual, expected ) => {
        const a = [ actual.getCenter(), ...actual.getHalfVec() ].flatMap( v => [ ...v ] );
        const e = [ expected.getCenter(), ...expected.getHalfVec() ].flatMap( v => [ ...v ] );
        return Math.max( ...a.map( ( v, i ) => Math.abs( v - e[i] ) ) );
    };

    for ( const [ scheme, bounding_volume, center, axes ] of cases ) {
        const root_json = createImplicitRootJson( 2, 2 );
        root_json.root.boundingVolume = bounding_volume;
        root_json.root.transform = transform;
        root_json.root.implicitTiling.subdivisionScheme = scheme;
        if ( scheme === "OCTREE" ) {
            root_json.root.implicitTiling.subtrees.uri = "subtrees/{level}.{x}.{y}.{z}.subtree";
        }
        const scene = createSceneMock( undefined, { provider: createSubtreeProviderMock( encodeJson( SUBTREE_ALL_AVAILABLE ) ) } );
        const root = await new ImplicitTileTree( scene, new Tiles3DTileset( root_json ), root_json ).createTree();

        const root_box = new Tiles3DNode.Box( TileBox.fromArray( [ ...center, ...axes.flat() ] ), transform );
        expect( [ scheme, "root", maxDifference( root.getBoundingBox(), root_box ) < 1e-4 ] ).toEqual( [ scheme, "root", true ] );

        expect( root.children ).toHaveLength( scheme === "OCTREE" ? 8 : 4 );
        for ( const child of root.children ) {
            const { coords } = child.getImplicitTileInfo();
            const offsets = [ coords.x - 0.5, coords.y - 0.5, scheme === "OCTREE" ? coords.z - 0.5 : 0 ];
            const child_center = [ 0, 1, 2 ].map( i => center[i] + offsets[0] * axes[0][i] + offsets[1] * axes[1][i] + offsets[2] * axes[2][i] );
            const child_axes = [ axes[0].map( v => v / 2 ), axes[1].map( v => v / 2 ), scheme === "OCTREE" ? axes[2].map( v => v / 2 ) : axes[2] ];
            const expected = new Tiles3DNode.Box( TileBox.fromArray( [ ...child_center, ...child_axes.flat() ] ), transform );
            expect( [ scheme, coords, maxDifference( child.getBoundingBox(), expected ) < 1e-4 ] ).toEqual( [ scheme, coords, true ] );
        }
    }
} );


// 展開するのは 1.1 のルート tileset の root.implicitTiling だけ。他はテンプレートを取得せず、bounding volume だけのタイルにして報告する
const IMPLICIT_TILING = {
    subdivisionScheme: "QUADTREE", subtreeLevels: 1, availableLevels: 1, subtrees: { uri: "subtrees/{level}.{x}.{y}.subtree" },
};


test( "Tiles3DNode does not load the content template of a non-root implicitTiling or a 3DTILES_implicit_tiling tile and reports it once", () => {
    const bv = createBoxVolumeAt( 139.75, 35.68, 50, 100 );
    const scene = createLoadErrorSceneMock( { options: { relative_content_path: true } } );
    const tile_json = {
        asset: { version: "1.1" }, geometricError: 100,
        root: {
            boundingVolume: bv, geometricError: 100,
            extensions: { "3DTILES_implicit_tiling": IMPLICIT_TILING },
            content: { uri: "legacy/{level}/{x}/{y}.b3dm" },
            children: [
                {
                    boundingVolume: bv, geometricError: 10, implicitTiling: IMPLICIT_TILING,
                    content: { uri: "content/{level}/{x}/{y}.glb" },
                    children: [ { boundingVolume: bv, geometricError: 0, content: { uri: "explicit.glb" } } ],
                },
                { boundingVolume: bv, geometricError: 10, implicitTiling: IMPLICIT_TILING },
            ],
        },
    };
    const root = new Tiles3DNode( scene, new Tiles3DTileset( tile_json ), tile_json.root, undefined, { relative_content_path: true } );

    expect( root.contents ).toEqual( [] );
    expect( root.children[0].contents ).toEqual( [] );
    expect( root.children[1].contents ).toEqual( [] );
    expect( root.children[0].children[0].contents.map( c => c.uri ) ).toEqual( [ "explicit.glb" ] );

    const { UNSUPPORTED_FEATURE } = Viewer.LogCode;
    expect( scene.load_errors.map( loadErrorFields ) ).toEqual( [
        { code: UNSUPPORTED_FEATURE, feature: "3DTILES_implicit_tiling", url: "legacy/{level}/{x}/{y}.b3dm", level: "warning", source: "tiles_3d",
          message: "Unsupported feature: 3DTILES_implicit_tiling; the tile content is not loaded: legacy/{level}/{x}/{y}.b3dm" },
        { code: UNSUPPORTED_FEATURE, feature: "implicitTiling", url: "content/{level}/{x}/{y}.glb", level: "warning", source: "tiles_3d",
          message: "Unsupported feature: implicitTiling outside the root tile of a 3D Tiles 1.1 root tileset; the tile content is not loaded: content/{level}/{x}/{y}.glb" },
        { code: UNSUPPORTED_FEATURE, feature: "implicitTiling", url: "subtrees/{level}.{x}.{y}.subtree", level: "warning", source: "tiles_3d",
          message: "Unsupported feature: implicitTiling outside the root tile of a 3D Tiles 1.1 root tileset; the tile content is not loaded: subtrees/{level}.{x}.{y}.subtree" },
    ] );
} );


test( "RequestManager does not request the content template of an external tileset whose root has implicitTiling", async () => {
    const bv = createBoxVolumeAt( 139.75, 35.68, 50, 100 );
    const external = {
        asset: { version: "1.1" }, geometricError: 10,
        root: { boundingVolume: bv, geometricError: 10, implicitTiling: IMPLICIT_TILING, content: { uri: "content/{level}/{x}/{y}.glb" } },
    };
    const requested = [];
    const provider = {
        options: { relative_content_path: true },
        requestContent: ( uri ) => {
            requested.push( uri );
            return Promise.resolve( uri === "ext/tileset.json" ? encodeJson( external ) : null );
        },
    };
    const scene = createLoadErrorSceneMock( provider );
    scene.initTilesetInfo( "1.1", [], [], [] );
    const tile_json = {
        asset: { version: "1.1" }, geometricError: 100,
        root: { boundingVolume: bv, geometricError: 100, content: { uri: "ext/tileset.json" } },
    };
    const root = new Tiles3DNode( scene, new Tiles3DTileset( tile_json ), tile_json.root, undefined, { relative_content_path: true } );

    const manager = new RequestManager( scene, 4, 4 );
    manager.requestContent( root.contents[0] );
    manager.update( [0, 0, 0] );
    await flushMicrotasks();

    expect( root.children ).toHaveLength( 1 );
    expect( root.children[0].contents ).toEqual( [] );
    expect( requested ).toEqual( [ "ext/tileset.json" ] );
    expect( scene.load_errors.map( loadErrorFields ) ).toEqual( [ {
        code: Viewer.LogCode.UNSUPPORTED_FEATURE, feature: "implicitTiling", url: "ext/content/{level}/{x}/{y}.glb", level: "warning", source: "tiles_3d",
        message: "Unsupported feature: implicitTiling outside the root tile of a 3D Tiles 1.1 root tileset; the tile content is not loaded: ext/content/{level}/{x}/{y}.glb",
    } ] );
} );


test( "ImplicitTileTree reports implicit contents once and leaves the tiles without those contents", async () => {
    const provider = {
        options: { relative_content_path: true },
        requestContent: ( uri ) => Promise.resolve( uri === "subtrees/0.0.0.subtree" ? encodeJson( SUBTREE_ALL_AVAILABLE ) : null ),
    };
    const contents = [ { uri: "a/{level}/{x}/{y}.glb" }, { uri: "b/{level}/{x}/{y}.glb" } ];

    const only_contents = createImplicitRootJson( 2, 2 );
    delete only_contents.root.content;
    only_contents.root.contents = contents;
    const scene = createLoadErrorSceneMock( provider );
    const root = await new ImplicitTileTree( scene, new Tiles3DTileset( only_contents ), only_contents ).createTree();

    expect( root.children ).toHaveLength( 4 );
    expect( [ root, ...root.children ].map( node => node.hasMeshContent() ) ).toEqual( [ false, false, false, false, false ] );
    expect( scene.load_errors.map( loadErrorFields ) ).toEqual( [ {
        code: Viewer.LogCode.UNSUPPORTED_FEATURE, feature: "implicitTiling contents", url: undefined, level: "warning", source: "tiles_3d",
        message: "Unsupported feature: implicitTiling contents (multiple contents); the contents templates are not loaded",
    } ] );

    // content も書かれていれば、それだけは今まで通り展開する
    const both = createImplicitRootJson( 2, 2 );
    both.root.contents = contents;
    const both_scene = createLoadErrorSceneMock( provider );
    const both_root = await new ImplicitTileTree( both_scene, new Tiles3DTileset( both ), both ).createTree();

    expect( both_root.children.map( node => node.contents.map( c => c.uri ) ) ).toEqual( [
        [ "content/1/0/0.glb" ], [ "content/1/1/0.glb" ], [ "content/1/0/1.glb" ], [ "content/1/1/1.glb" ],
    ] );
    expect( both_scene.load_errors.map( e => e.feature ) ).toEqual( [ "implicitTiling contents" ] );
} );
