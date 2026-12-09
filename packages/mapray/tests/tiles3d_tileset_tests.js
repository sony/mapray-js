// tileset JSON から作るノードの木と、TileTree の読み込みと通知 (Tiles3DNode / TileTree)

import GeoMath, { GeoPoint } from "../dist/es/GeoMath";
import Viewer from "../dist/es/Viewer";
import Tiles3DStyle from "../dist/es/3dtiles/style/Tiles3DStyle";
import { getItrf, itrfToGocs, regionToItrfBox } from "../dist/es/3dtiles/TileGeometry";
import Tiles3DTileset from "../dist/es/3dtiles/Tiles3DTileset";
import Tiles3DNode from "../dist/es/3dtiles/Tiles3DNode";
import TileTree from "../dist/es/3dtiles/TileTree";
import Ray from "../dist/es/Ray";
import RequestManager from "../dist/es/3dtiles/RequestManager";
import { MaprayError } from "../dist/es/MaprayError";
import { createSceneMock, createTranslationSceneTransform, createBoxVolumeAt, flushMicrotasks, createLoadErrorSceneMock, createStyleSceneStub, loadErrorFields, ROOT_TILESET_URL, resolveWithUrl } from "./helpers/tiles3d";


test( "Tiles3DNode builds the node tree from tileset JSON", () => {
    const scene = createSceneMock();
    const tile_json = {
        asset: { version: "1.0" },
        root: {
            boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ),
            geometricError: 100,
            refine: "REPLACE",
            content: { uri: "root.glb" },
            children: [
                {
                    boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 50 ),
                    geometricError: 0,
                    content: { uri: "child.glb" },
                },
                {
                    boundingVolume: createBoxVolumeAt( 139.7501, 35.6801, 50, 50 ),
                    geometricError: 0,
                    content: { uri: "external/tileset.json" },
                },
            ],
        },
    };
    const tileset = new Tiles3DTileset( tile_json );
    const root = new Tiles3DNode( scene, tileset, tile_json.root, undefined, { relative_content_path: true } );

    expect( root.parent ).toBeUndefined();
    expect( root.children ).toHaveLength( 2 );
    expect( root.getRefine() ).toBe( "REPLACE" );
    expect( root.getGeometricError() ).toBe( 100 );
    expect( root.tileset ).toBe( tileset );
    expect( root.hasMeshContent() ).toBe( true );
    expect( root.hasJsonContent() ).toBe( false );
    expect( root.allContentSettled() ).toBe( false );

    const mesh_child = root.children[0];
    expect( mesh_child.parent ).toBe( root );
    expect( mesh_child.getRefine() ).toBe( "REPLACE" );  // 親から継承
    expect( mesh_child.hasMeshContent() ).toBe( true );
    expect( mesh_child.contents[0].getType() ).toBe( "MESH" );
    expect( mesh_child.contents[0].getStatus() ).toBe( "NONE" );
    expect( mesh_child.contents[0].uri ).toBe( "child.glb" );

    const json_child = root.children[1];
    expect( json_child.hasJsonContent() ).toBe( true );
    expect( json_child.contents[0].getType() ).toBe( "TILE" );
} );


test( "Tiles3DNode counts a failed content as settled and a loading one as not, and marks a failed-only node", () => {
    const tile_json = {
        asset: { version: "1.0" },
        root: {
            boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ),
            geometricError: 10,
            content: { uri: "root.glb" },
        },
    };
    const root = new Tiles3DNode( createSceneMock(), new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );
    const content = root.contents[0];

    content.setStatus( "LOADING" );
    expect( root.allContentSettled() ).toBe( false );
    expect( root.hasOnlyFailedContent() ).toBe( false );
    content.setStatus( "FAILED" );
    expect( root.allContentSettled() ).toBe( true );
    expect( root.hasOnlyFailedContent() ).toBe( true );
    content.setStatus( "LOADED" );
    expect( root.allContentSettled() ).toBe( true );
    expect( root.hasOnlyFailedContent() ).toBe( false );
} );


test( "Tiles3DNode converts box bounding volume to mapray GOCS", () => {
    const scene = createSceneMock();
    const lon = 139.75, lat = 35.68, alt = 50;
    const tile_json = {
        asset: { version: "1.0" },
        root: {
            boundingVolume: createBoxVolumeAt( lon, lat, alt, 100 ),
            geometricError: 10,
        },
    };
    const root = new Tiles3DNode( scene, new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );

    const box = root.getBoundingBox();
    const expected_center = GeoPoint.toGocsArray( [lon, lat, alt], 1, GeoMath.createVector3() );
    for ( let i = 0; i < 3; ++i ) {
        expect( box.getCenter()[i] ).toBeCloseTo( expected_center[i], 1 );
    }

    // 半径 100m の box なので各軸のサイズは約 200m
    const size = box.getSize();
    for ( let i = 0; i < 3; ++i ) {
        expect( size[i] ).toBeGreaterThan( 190 );
        expect( size[i] ).toBeLessThan( 210 );
    }
} );


test( "Tiles3DNode converts region bounding volume to a box", () => {
    const scene = createSceneMock();
    const to_radian = GeoMath.DEGREE;
    const tile_json = {
        asset: { version: "1.0" },
        root: {
            // 経度 139.7-139.8, 緯度 35.6-35.7, 高さ 0-100
            boundingVolume: { region: [ 139.7 * to_radian, 35.6 * to_radian, 139.8 * to_radian, 35.7 * to_radian, 0, 100 ] },
            geometricError: 10,
        },
    };
    const root = new Tiles3DNode( scene, new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );

    const box = root.getBoundingBox();
    // 保守 OBB の中心は region の地理中心から曲率分だけずれる (数 m)
    const expected_center = GeoPoint.toGocsArray( [139.75, 35.65, 50], 1, GeoMath.createVector3() );
    const center_offset = GeoMath.length3( GeoMath.sub3(
        box.getCenter(), expected_center, GeoMath.createVector3()
    ) );
    expect( center_offset ).toBeLessThan( 20 );

    // 高さ方向 (第 3 軸) は 100m + 曲率分
    expect( box.getSize()[2] ).toBeGreaterThan( 100 );
    expect( box.getSize()[2] ).toBeLessThan( 120 );

} );


test( "region tile keeps content transform separate from absolute region box", () => {
    const scene = createSceneMock();
    const to_radian = GeoMath.DEGREE;
    const transform = GeoMath.setIdentity( GeoMath.createMatrix() );
    transform[12] = -3978780;
    transform[13] = 3369406;
    transform[14] = 3661514;
    const tile_json = {
        asset: { version: "1.1" },
        root: {
            transform: Array.from( transform ),
            boundingVolume: {
                region: [ 139.7 * to_radian, 35.6 * to_radian, 139.8 * to_radian, 35.7 * to_radian, 0, 100 ],
            },
            geometricError: 10,
        },
    };
    const root = new Tiles3DNode( scene, new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );

    // region BV は絶対座標なので Box transform は単位行列のまま
    const box_tf = root.getBoundingBox().getTransform();
    expect( box_tf[12] ).toBeCloseTo( 0, 6 );
    expect( box_tf[13] ).toBeCloseTo( 0, 6 );
    expect( box_tf[14] ).toBeCloseTo( 0, 6 );

    // glb 等のコンテンツはタイル transform 基準
    const node_tf = root.getTransform();
    expect( node_tf[12] ).toBeCloseTo( -3978780, 6 );
    expect( node_tf[13] ).toBeCloseTo( 3369406, 6 );
    expect( node_tf[14] ).toBeCloseTo( 3661514, 6 );
} );


// scene_transform は BV 種別によらず 1 回だけ、メッシュと同じ合成
test( "box BV applies scene_transform once", () => {
    const volume = createBoxVolumeAt( 139.75, 35.68, 50, 100 );
    const base = new Tiles3DNode(
        createSceneMock(),
        new Tiles3DTileset( { asset: { version: "1.0" }, root: { boundingVolume: volume, geometricError: 1 } } ),
        { boundingVolume: volume, geometricError: 1 },
        undefined,
        {}
    );
    const offset = new Tiles3DNode(
        createSceneMock( createTranslationSceneTransform( 100 ) ),
        new Tiles3DTileset( { asset: { version: "1.0" }, root: { boundingVolume: volume, geometricError: 1 } } ),
        { boundingVolume: volume, geometricError: 1 },
        undefined,
        {}
    );

    const base_c = base.getBoundingBox().getCenter();
    const offset_c = offset.getBoundingBox().getCenter();
    // ITRF +Z 100m を 1 回だけ。二重だと差が約 200m 相当になる
    const delta = GeoMath.length3( GeoMath.sub3( offset_c, base_c, GeoMath.createVector3() ) );
    expect( delta ).toBeGreaterThan( 80 );
    expect( delta ).toBeLessThan( 120 );
} );


test( "region BV applies scene_transform once like box BV", () => {
    const to_radian = GeoMath.DEGREE;
    const region = {
        region: [ 139.7 * to_radian, 35.6 * to_radian, 139.8 * to_radian, 35.7 * to_radian, 0, 100 ],
    };
    const root_json = { boundingVolume: region, geometricError: 10 };
    const base = new Tiles3DNode(
        createSceneMock(),
        new Tiles3DTileset( { asset: { version: "1.0" }, root: root_json } ),
        root_json,
        undefined,
        {}
    );
    const offset = new Tiles3DNode(
        createSceneMock( createTranslationSceneTransform( 100 ) ),
        new Tiles3DTileset( { asset: { version: "1.0" }, root: root_json } ),
        root_json,
        undefined,
        {}
    );

    const delta = GeoMath.length3( GeoMath.sub3(
        offset.getBoundingBox().getCenter(),
        base.getBoundingBox().getCenter(),
        GeoMath.createVector3()
    ) );
    expect( delta ).toBeGreaterThan( 80 );
    expect( delta ).toBeLessThan( 120 );
} );


// 累積 transform を JSON へ書き戻すと、同じ JSON から 2 度ツリーを作ったとき親の transform が二重に掛かる。
test( "Tiles3DNode does not write the accumulated transform back into the JSON", () => {
    const parent_transform = GeoMath.setIdentity( GeoMath.createMatrix() );
    parent_transform[12] = 1000;
    const child_transform = GeoMath.setIdentity( GeoMath.createMatrix() );
    child_transform[12] = 200;

    const tile_json = {
        asset: { version: "1.1" },
        root: {
            transform: Array.from( parent_transform ),
            boundingVolume: { box: [ 0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10 ] },
            geometricError: 10,
            children: [
                {
                    transform: Array.from( child_transform ),
                    boundingVolume: { box: [ 0, 0, 0, 5, 0, 0, 0, 5, 0, 0, 0, 5 ] },
                    geometricError: 5,
                },
            ],
        },
    };

    const child_json_before = tile_json.root.children[0].transform.slice();

    const first = new Tiles3DNode(
        createSceneMock(), new Tiles3DTileset( tile_json ), tile_json.root, undefined, {}
    );
    expect( first.children[0].getTransform()[12] ).toBeCloseTo( 1200, 6 );

    // JSON は書き換わっていない
    expect( tile_json.root.children[0].transform ).toEqual( child_json_before );

    // 同じ JSON で作り直しても同じ結果になる (二重適用なら 1400 になる)
    const second = new Tiles3DNode(
        createSceneMock(), new Tiles3DTileset( tile_json ), tile_json.root, undefined, {}
    );
    expect( second.children[0].getTransform()[12] ).toBeCloseTo( 1200, 6 );
} );


// EmptyBox は常に不可視なのでタイルは恒久的に出ない。
// 黙って消すとアプリ側が「空のタイルセット」と区別できない。
test( "Tiles3DNode reports unsupported boundingVolumes of different kinds in one tileset once", () => {
    const scene = createSceneMock();
    const tile_json = {
        asset: { version: "1.1" },
        root: {
            boundingVolume: { extensions: { "3DTILES_bounding_volume_S2": { token: "1" } } },
            geometricError: 10,
            children: [
                { boundingVolume: { extensions: { "3DTILES_bounding_volume_cylinder": {} } }, geometricError: 5 },
                { boundingVolume: {}, geometricError: 5 },
            ],
        },
    };

    new Tiles3DNode( scene, new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );

    expect( scene.load_errors.map( e => e.feature ) ).toEqual( [ "3DTILES_bounding_volume_S2" ] );
} );


test( "Tiles3DNode reports a permanently hidden unsupported boundingVolume", () => {
    const scene = createSceneMock();
    const tile_json = {
        asset: { version: "1.1" },
        root: {
            boundingVolume: { extensions: { "3DTILES_bounding_volume_S2": { token: "1" } } },
            geometricError: 10,
            content: { uri: "a.glb" },
            children: [
                {
                    boundingVolume: { extensions: { "3DTILES_bounding_volume_S2": { token: "2" } } },
                    geometricError: 5,
                    content: { uri: "b.glb" },
                },
                {
                    boundingVolume: { extensions: { "3DTILES_bounding_volume_S2": { token: "3" } } },
                    geometricError: 5,
                    content: { uri: "c.glb" },
                },
            ],
        },
    };

    // 未知 boundingVolume で TypeError にしない
    const root = new Tiles3DNode( scene, new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );
    expect( root.getBoundingBox().isVisible( [] ) ).toBe( false );

    // S2 タイルセットは全ノードが該当する。ノード毎に emit するとタイル数だけ溢れる
    expect( scene.load_errors.map( e => e.message ) ).toHaveLength( 1 );
    expect( scene.load_errors.map( e => e.message )[0] ).toContain( "permanently hidden" );
    expect( scene.load_errors.map( e => e.message )[0] ).toContain( "extensions" );
} );


// children はプロバイダ由来。深いネストで構築時にスタックが溢れる
test( "Tiles3DNode stops building the tree at the depth limit", () => {
    const scene = createSceneMock();
    const depth = Tiles3DNode.MAX_NODE_DEPTH + 40;

    // ルートから depth 段の一本鎖
    let node = { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 1 ), geometricError: 1 };
    const root_json = node;
    for ( let i = 0; i < depth; ++i ) {
        const child = { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 1 ), geometricError: 1 };
        node.children = [child];
        node = child;
    }

    const tile_json = { asset: { version: "1.1" }, root: root_json };

    let root;
    expect( () => {
        root = new Tiles3DNode( scene, new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );
    } ).not.toThrow();

    let built = 0;
    for ( let cursor = root; cursor.children.length > 0; cursor = cursor.children[0] ) {
        ++built;
    }
    expect( built ).toBe( Tiles3DNode.MAX_NODE_DEPTH );

    // 打ち切りを黙ってやると、出ないタイルの理由がアプリ側から追えない
    expect( scene.load_errors.map( e => e.message ) ).toHaveLength( 1 );
    expect( scene.load_errors.map( e => e.message )[0] ).toContain( "truncated at depth " + Tiles3DNode.MAX_NODE_DEPTH );
} );


// pre-1.0 の小文字 refine を受理
test( "Tiles3DNode normalizes lowercase refine values", () => {
    const scene = createSceneMock();
    const tile_json = {
        asset: { version: "1.0" },
        root: {
            boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ),
            geometricError: 10,
            refine: "add",
            content: { uri: "root.glb" },
            children: [
                {
                    boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 50 ),
                    geometricError: 0,
                    refine: "replace",
                    content: { uri: "child.glb" },
                },
            ],
        },
    };
    const root = new Tiles3DNode( scene, new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );

    expect( root.getRefine() ).toBe( "ADD" );
    expect( root.children[0].getRefine() ).toBe( "REPLACE" );
} );


test( "Tiles3DNode scales geometric error by the tile transform", () => {
    const scene = createSceneMock();
    const transform = GeoMath.setIdentity( GeoMath.createMatrix() );
    transform[0] = 2;  // x 方向 2 倍
    const tile_json = {
        asset: { version: "1.0" },
        root: {
            transform: Array.from( transform ),
            boundingVolume: createBoxVolumeAt( 0, 0, 0, 100 ),
            geometricError: 16,
        },
    };
    const root = new Tiles3DNode( scene, new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );

    expect( root.getGeometricError() ).toBeCloseTo( 32, 6 );
} );


/** Tiles3DNode.Box の構築結果 (問い合わせはすべてこの値から決まる) */
function boxFields( box )
{
    return {
        center: [ ...box.getCenter() ],
        half_vec: box.getHalfVec().map( v => [ ...v ] ),
        size: [ ...box.getSize() ],
        transform: [ ...box.getTransform() ],
    };
}


/**
 * boundingVolume.box の 12 要素を node_transform で動かしてから ITRF -> GOCS へ写した、Tiles3DNode.Box の期待値
 * (中心と、中心から各面へのベクトルの先端を写して差を取る)
 */
function expectedBoxFields( array, node_transform, tile_transform )
{
    const center = GeoMath.transformPosition_A( node_transform, array.slice( 0, 3 ), GeoMath.createVector3() );
    const axes = [ 3, 6, 9 ].map( i => GeoMath.transformDirection_A( node_transform, array.slice( i, i + 3 ), GeoMath.createVector3() ) );
    const gocs_center = center.every( v => v === 0 ) ? [ 0, 0, 0 ] : itrfToGocs( center );
    const half_vec = axes.map( axis => [ ...GeoMath.sub3( itrfToGocs( GeoMath.add3( center, axis, GeoMath.createVector3() ) ), gocs_center, GeoMath.createVector3() ) ] );
    return {
        center: [ ...gocs_center ],
        half_vec,
        size: half_vec.map( v => GeoMath.length3( v ) * 2 ),
        transform: [ ...tile_transform ],
    };
}


// 東京の ITRF へ平行移動し、z 軸回りに 30 度回して 2 倍に拡大するタイル transform
const TOKYO_ITRF = getItrf( new GeoPoint( 139.75, 35.68, 50 ) );
const TILE_TRANSFORM = [
    2 * Math.cos( Math.PI / 6 ), 2 * Math.sin( Math.PI / 6 ), 0, 0,
    -2 * Math.sin( Math.PI / 6 ), 2 * Math.cos( Math.PI / 6 ), 0, 0,
    0, 0, 2, 0,
    TOKYO_ITRF[0], TOKYO_ITRF[1], TOKYO_ITRF[2], 1,
];


test( "Tiles3DNode.Box places a box, sphere and region bounding volume in GOCS through the tile and scene transforms", () => {
    const identity = GeoMath.setIdentity( GeoMath.createMatrix() );
    const scene_transform = createTranslationSceneTransform( 100 );
    const node_transform = GeoMath.mul_AA( TILE_TRANSFORM, scene_transform, GeoMath.createMatrix() );
    const region = [ 139.7 * GeoMath.DEGREE, 35.6 * GeoMath.DEGREE, 139.8 * GeoMath.DEGREE, 35.7 * GeoMath.DEGREE, 0, 100 ];
    // region は tile transform を受けない。scene transform は tile * scene * inv(tile) として world で掛かる
    const region_world_scene = GeoMath.mul_AA( TILE_TRANSFORM,
        GeoMath.mul_AA( scene_transform, GeoMath.inverse_A( TILE_TRANSFORM, GeoMath.createMatrix() ), GeoMath.createMatrix() ), GeoMath.createMatrix() );

    const cases = [
        [ "box", { box: [ 5, -3, 2, 60, 80, 0, -40, 30, 0, 0, 0, 25 ] },
          expectedBoxFields( [ 5, -3, 2, 60, 80, 0, -40, 30, 0, 0, 0, 25 ], node_transform, TILE_TRANSFORM ) ],
        // sphere はそれを囲む軸平行の box
        [ "sphere", { sphere: [ 5, -3, 2, 40 ] },
          expectedBoxFields( [ 5, -3, 2, 40, 0, 0, 0, 40, 0, 0, 0, 40 ], node_transform, TILE_TRANSFORM ) ],
        [ "region", { region },
          expectedBoxFields( regionToItrfBox( region ), region_world_scene, identity ) ],
    ];

    for ( const [ name, bounding_volume, expected ] of cases ) {
        const tile = { boundingVolume: bounding_volume, geometricError: 1, transform: TILE_TRANSFORM };
        const node = new Tiles3DNode( createSceneMock( scene_transform ), new Tiles3DTileset( { asset: { version: "1.0" }, root: tile } ), tile, undefined, {} );
        expect( [ name, boxFields( node.getBoundingBox() ) ] ).toEqual( [ name, expected ] );
    }

    // 対応しない boundingVolume は原点の空の box で、常に見えない
    const empty = new Tiles3DNode.EmptyBox();
    expect( boxFields( empty ) ).toEqual( expectedBoxFields( [ 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0 ], identity, identity ) );
    expect( empty.isVisible( [] ) ).toBe( false );
} );


// 隅・面からの距離・可視判定・レイの当たりは、中心と 3 本の半軸 (どちらも GOCS) だけで決まる
test( "Tiles3DNode.Box answers corner, distance, visibility and ray queries from its center and half axes", () => {
    const tile = { boundingVolume: { box: [ 5, -3, 2, 60, 80, 0, -40, 30, 0, 0, 0, 25 ] }, geometricError: 1, transform: TILE_TRANSFORM };
    const node = new Tiles3DNode( createSceneMock(), new Tiles3DTileset( { asset: { version: "1.0" }, root: tile } ), tile, undefined, {} );
    const box = node.getBoundingBox();
    const center = box.getCenter();
    const half_vec = box.getHalfVec();

    const corners = [];
    for ( const sx of [ -1, 1 ] ) {
        for ( const sy of [ -1, 1 ] ) {
            for ( const sz of [ -1, 1 ] ) {
                corners.push( [ 0, 1, 2 ].map( i => center[i] + sx * half_vec[0][i] + sy * half_vec[1][i] + sz * half_vec[2][i] ) );
            }
        }
    }
    // GOCS へ写した半軸は直交からずれるので、内側の判定は面の中心で見る
    for ( const sign of [ -1, 1 ] ) {
        for ( const h of half_vec ) {
            expect( box.getDistance( [ 0, 1, 2 ].map( i => center[i] + sign * h[i] ) ) ).toBeLessThan( 1e-6 );
        }
    }

    const axis = GeoMath.normalize3( half_vec[0], GeoMath.createVector3() );
    const length = GeoMath.length3( half_vec[0] );
    const outside = [ 0, 1, 2 ].map( i => center[i] + axis[i] * ( length + 30 ) );
    expect( box.getDistance( outside ) ).toBeCloseTo( 30, 6 );

    // 半軸 0 の向きの面の外側を残す平面: 中心を 30 m 越えた所より外だけ
    const plane_through = ( d ) => [ axis[0], axis[1], axis[2], -GeoMath.dot3( axis, center ) - d ];
    expect( box.isVisible( [ plane_through( length - 1 ) ] ) ).toBe( true );
    expect( box.isVisible( [ plane_through( length + 1 ) ] ) ).toBe( false );

    // 面の外 100 m から中心へ向かうレイは 100 m で当たり、2 * length 先で抜ける
    const ray = new Ray( [ 0, 1, 2 ].map( i => center[i] + axis[i] * ( length + 100 ) ), [ -axis[0], -axis[1], -axis[2] ] );
    const hit = node.getRayIntersection( ray, 1e6 );
    expect( hit.tmin ).toBeCloseTo( 100, 4 );
    expect( hit.tmax ).toBeCloseTo( 100 + 2 * length, 4 );
    expect( node.getRayIntersection( new Ray( ray.position, axis ), 1e6 ) ).toBeNull();

    // getGOCSMatrix は各軸の長さを対角に、-h0-h1-h2 の隅を平行移動に持つ
    const gocs = box.getGOCSMatrix();
    expect( [ gocs[0], gocs[5], gocs[10] ] ).toEqual( [ ...box.getSize() ] );
    expect( [ gocs[12], gocs[13], gocs[14] ] ).toEqual( corners[0] );
} );


// extensionsRequired は「この拡張を読めないなら表示するな」の宣言。実装の無い拡張を許可リストに並べると、警告が最も要るデータで
// 警告が出ず通常経路へ落ちる (1.0 + 3DTILES_implicit_tiling なら {level}/{x}/{y} 入りの URI をそのまま fetch して 404 を撒く)。
test( "TileTree refuses a tileset that requires an unimplemented extension", async () => {
    const load = async ( extensions_required ) => {
        const tile_json = {
            asset: { version: "1.0" }, geometricError: 64,
            extensionsRequired: extensions_required,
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
        const scene = createSceneMock( undefined, { provider } );
        const tree = new TileTree( scene );
        await flushMicrotasks();
        return { tree, failures: scene.load_errors.map( e => e.message ) };
    };

    // 1.1 のコア機能を読めることは、同名の 1.0 拡張への対応ではない
    for ( const ext of [ "3DTILES_implicit_tiling", "3DTILES_multiple_contents",
                         "3DTILES_metadata", "3DTILES_bounding_volume_S2" ] ) {
        const { tree, failures } = await load( [ ext ] );
        expect( failures.length ).toBe( 1 );
        expect( failures[0] ).toContain( ext );
        // ルートを作らない = 以降のタイル要求もしない
        expect( tree._root_node ).toBeNull();
    }

    // 複数まとめて 1 件のイベントで報告する
    const many = await load( [ "3DTILES_bounding_volume_S2", "3DTILES_batch_table_hierarchy" ] );
    expect( many.failures.length ).toBe( 1 );
    expect( many.failures[0] ).toContain( "3DTILES_bounding_volume_S2" );
    expect( many.failures[0] ).toContain( "3DTILES_batch_table_hierarchy" );

    // 実装のある拡張・宣言なしは読む
    for ( const required of [ [ "3DTILES_content_gltf" ], [], undefined ] ) {
        const { tree, failures } = await load( required );
        expect( failures ).toEqual( [] );
        expect( tree._root_node ).not.toBeNull();
    }
} );


test( "TileTree does not fetch a schemaUri with a disallowed scheme and reports rejected_url", async () => {
    const requested = [];
    const tile_json = {
        asset: { version: "1.1" }, geometricError: 64, schemaUri: "file:///etc/passwd",
        root: { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ), geometricError: 64, content: { uri: "root.glb" } },
    };
    const provider = {
        init: () => Promise.resolve( { tile_json, attributions: [] } ),
        requestContent: ( uri ) => { requested.push( uri ); return Promise.resolve( { classes: {} } ); },
        options: { relative_content_path: false },
    };
    const scene = createLoadErrorSceneMock( provider );

    const tree = new TileTree( scene );
    await flushMicrotasks();
    await flushMicrotasks();

    expect( requested ).toEqual( [] );
    expect( scene.load_errors ).toEqual( [ expect.objectContaining( {
        code: Viewer.LogCode.REJECTED_URL, url: "file:///etc/passwd", level: "warning",
    } ) ] );
    // schema が無いだけで tileset 自体は読む
    expect( tree._root_node ).toBeDefined();
    tree.cancel();
} );


// provider は中断とデータ無しの両方で null を返す。成功として扱うと schemaUri の誤りが黙って埋もれる
test( "TileTree reports fetch_error when the schemaUri has no data", async () => {
    const tile_json = {
        asset: { version: "1.1" }, geometricError: 64, schemaUri: "schema.json",
        root: { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ), geometricError: 64, content: { uri: "root.glb" } },
    };
    const provider = {
        init: () => Promise.resolve( { tile_json, attributions: [] } ),
        requestContent: ( uri ) => Promise.resolve( uri === "schema.json" ? null : { classes: {} } ),
        options: { relative_content_path: false },
    };
    const scene = createLoadErrorSceneMock( provider );

    const tree = new TileTree( scene );
    await flushMicrotasks();
    await flushMicrotasks();

    expect( scene.load_errors ).toEqual( [ expect.objectContaining( {
        code: Viewer.LogCode.FETCH_ERROR, url: "schema.json", level: "warning",
    } ) ] );
    // schema が無いだけで tileset 自体は読む
    expect( tree._root_node ).toBeDefined();
    tree.cancel();
} );


test( "TileTree reports nothing when the schemaUri request is cancelled", async () => {
    const tile_json = {
        asset: { version: "1.1" }, geometricError: 64, schemaUri: "schema.json",
        root: { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ), geometricError: 64, content: { uri: "root.glb" } },
    };
    let cancel_tree = () => {};
    const provider = {
        init: () => Promise.resolve( { tile_json, attributions: [] } ),
        requestContent: ( uri ) => {
            if ( uri !== "schema.json" ) return Promise.resolve( { classes: {} } );
            cancel_tree();
            return Promise.resolve( null );
        },
        options: { relative_content_path: false },
    };
    const scene = createLoadErrorSceneMock( provider );

    const tree = new TileTree( scene );
    cancel_tree = () => tree.cancel();
    await flushMicrotasks();
    await flushMicrotasks();

    expect( scene.load_errors ).toEqual( [] );
} );


// schemaUri は root tileset を基準に解く (RFC 3986 5.2)。列は [schemaUri, provider が受け取る URL]
const SCHEMA_URLS = [
    [ "a.json",                      "a.json" ],
    [ "./a.json",                    "a.json" ],
    [ "../a.json",                   "../a.json" ],
    [ "/x/a.json",                   "/x/a.json" ],
    [ "//host.example/a.json",       "//host.example/a.json" ],
    [ "https://host.example/a.json", "https://host.example/a.json" ],
    [ "HTTPS://Host.Example/A.json", "https://host.example/A.json" ],
    [ "data:application/json,{}",    "data:application/json,{}" ],
    [ "a.json?v=1#f",                "a.json?v=1#f" ],
    [ "dir\\a.json",                "dir/a.json" ],
    [ "d/../a.json?q=../x",          "a.json?q=../x" ],
];


test( "TileTree resolves a schemaUri against the root tileset", async () => {
    const actual = [];
    for ( const [ schema_uri ] of SCHEMA_URLS ) {
        const requested = [];
        const tile_json = {
            asset: { version: "1.1" }, geometricError: 64, schemaUri: schema_uri,
            root: { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ), geometricError: 64 },
        };
        const provider = {
            init: () => Promise.resolve( { tile_json, attributions: [] } ),
            requestContent: ( uri ) => { requested.push( uri ); return Promise.resolve( { classes: {} } ); },
            options: { relative_content_path: true },
        };
        const tree = new TileTree( createLoadErrorSceneMock( provider ) );
        await flushMicrotasks();
        await flushMicrotasks();
        actual.push( [ schema_uri, ...requested ] );
        tree.cancel();
    }
    expect( actual ).toEqual( SCHEMA_URLS );
    expect( SCHEMA_URLS.map( ( [ uri, url ] ) => [ uri, new URL( url, ROOT_TILESET_URL ).href ] ) )
        .toEqual( SCHEMA_URLS.map( ( [ uri ] ) => [ uri, resolveWithUrl( [], uri ) ] ) );
} );


test( "TileTree reports a schemaUri it cannot fetch as fetch_error and still loads the tileset", async () => {
    const tile_json = {
        asset: { version: "1.1" }, geometricError: 64, schemaUri: "schema.json",
        root: { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ), geometricError: 64, content: { uri: "root.glb" } },
    };
    const provider = {
        init: () => Promise.resolve( { tile_json, attributions: [] } ),
        requestContent: () => Promise.reject( new Error( "404 Not Found" ) ),
        options: { relative_content_path: false },
    };
    const scene = createLoadErrorSceneMock( provider );

    const tree = new TileTree( scene );
    await flushMicrotasks();
    await flushMicrotasks();

    expect( scene.load_errors ).toEqual( [ expect.objectContaining( {
        code: Viewer.LogCode.FETCH_ERROR, feature: "schema", url: "schema.json", level: "warning",
    } ) ] );
    expect( tree._root_node ).not.toBeNull();
    tree.cancel();
} );


test( "TileTree stops building the tree when canceled while fetching the schemaUri", async () => {
    const tile_json = {
        // content が無い root は木を作ると missing_reference を出すので、作ったかどうかがログで分かる
        asset: { version: "1.1" }, geometricError: 64, schemaUri: "schema.json",
        root: { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ), geometricError: 64 },
    };
    let requested = false;
    const provider = {
        init: () => Promise.resolve( { tile_json, attributions: [] } ),
        // Tiles3DProvider は中断されたら null を返してよい
        requestContent: ( _uri, _type, { signal } ) => new Promise( ( resolve ) => {
            requested = true;
            signal.addEventListener( "abort", () => resolve( null ) );
        } ),
        options: { relative_content_path: false },
    };
    const scene = createLoadErrorSceneMock( provider );

    const tree = new TileTree( scene );
    await flushMicrotasks();
    expect( requested ).toBe( true );

    tree.cancel();
    await flushMicrotasks();
    await flushMicrotasks();

    expect( tree._root_node ).toBeNull();
    expect( scene.load_errors ).toEqual( [] );
} );


test( "TileTree reports a missing geometricError in the root tileset and treats it as 0", async () => {
    const tile_json = {
        asset: { version: "1.0" },
        root: {
            boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ),
            geometricError: 64,
            children: [ { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 10 ), content: { uri: "a.glb" } } ],
        },
    };
    const provider = {
        init: () => Promise.resolve( { tile_json, attributions: [] } ),
        requestContent: () => Promise.resolve( null ),
        options: { relative_content_path: false },
    };
    const scene = createLoadErrorSceneMock( provider );

    const tree = new TileTree( scene );
    await flushMicrotasks();
    await flushMicrotasks();

    const errors = scene.load_errors.filter( e => e.code === Viewer.LogCode.PARSE_ERROR );
    expect( errors ).toHaveLength( 1 );
    expect( errors[0] ).toMatchObject( { feature: "geometricError", level: "warning" } );
    expect( errors[0].message ).toMatch( /geometricError is missing on the tileset and on 1 tile\(s\) in root JSON/ );
    expect( tree._root_node.children[0].getGeometricError() ).toBe( 0 );
    tree.cancel();
} );


test( "TileTree computes tileset_info once the root tileset.json is read", async () => {
    const bv = createBoxVolumeAt( 139.75, 35.68, 50, 100 );
    const tile_json = {
        asset: { version: "1.0" }, geometricError: 64,
        extensionsUsed: [ "3DTILES_content_gltf" ],
        extensionsRequired: [ "3DTILES_content_gltf" ],
        root: { boundingVolume: bv, geometricError: 64, content: { uri: "root.glb" } },
    };
    const provider = {
        init: () => Promise.resolve( { tile_json, attributions: [] } ),
        options: { relative_content_path: false },
    };
    const scene = createLoadErrorSceneMock( provider );

    expect( scene.tileset_info ).toBeUndefined();

    new TileTree( scene );
    await flushMicrotasks();

    expect( scene.tileset_info ).toEqual( {
        version: "1.0",
        extensions_used: [ "3DTILES_content_gltf" ],
        extensions_required: [ "3DTILES_content_gltf" ],
        unsupported: [],
        external_tilesets: 0,
    } );
    expect( scene.load_errors ).toEqual( [] );
} );


test( "TileTree refuses an unsupported required extension and records it in tileset_info", async () => {
    const bv = createBoxVolumeAt( 139.75, 35.68, 50, 100 );
    const tile_json = {
        asset: { version: "1.0" },
        extensionsRequired: [ "3DTILES_bounding_volume_S2", "3DTILES_batch_table_hierarchy" ],
        root: { boundingVolume: bv, geometricError: 64, content: { uri: "root.glb" } },
    };
    const provider = {
        init: () => Promise.resolve( { tile_json, attributions: [] } ),
        options: { relative_content_path: false },
    };
    const scene = createLoadErrorSceneMock( provider );

    const tree = new TileTree( scene );
    await flushMicrotasks();

    expect( tree._root_node ).toBeNull();
    expect( scene.tileset_info.unsupported ).toHaveLength( 1 );
    expect( scene.tileset_info.unsupported[0].code ).toBe( "unsupported_extension" );
    expect( scene.tileset_info.unsupported[0].level ).toBe( "error" );   // root なのでシーン全体が読めない
    expect( scene.tileset_info.unsupported[0].target ).toBe( scene );

    // 複数の未対応拡張でもログは 1 件にまとめる
    expect( scene.load_errors ).toHaveLength( 1 );
    expect( scene.load_errors[0].feature ).toContain( "3DTILES_bounding_volume_S2" );
    expect( scene.load_errors[0].feature ).toContain( "3DTILES_batch_table_hierarchy" );
} );


test( "a load error's url never carries key= or session= query credentials", async () => {
    const bv = createBoxVolumeAt( 139.75, 35.68, 50, 100 );
    const provider = {
        options: { relative_content_path: false },
        requestContent: () => Promise.reject( new Error( "HTTP 404 Not Found" ) ),   // 常に取得失敗 (fetch_error)
    };
    const scene = createLoadErrorSceneMock( provider );

    const root_json = {
        asset: { version: "1.0" },
        root: {
            boundingVolume: bv,
            geometricError: 100,
            content: { uri: "https://example.com/tiles/leaf.b3dm?session=SECRET-SESSION&key=SECRET-KEY" },
        },
    };
    const tileset = new Tiles3DTileset( root_json );
    const root = new Tiles3DNode( scene, tileset, root_json.root, undefined, { relative_content_path: false } );
    const mesh_content = root.contents.find( ( c ) => c.getType() === "MESH" );
    expect( mesh_content ).toBeDefined();

    const manager = new RequestManager( scene, 4, 4 );
    manager.requestContent( mesh_content );
    manager.update( [0, 0, 0] );
    await flushMicrotasks();

    expect( scene.load_errors ).toHaveLength( 1 );
    const { code, url, level } = scene.load_errors[0];
    expect( code ).toBe( "fetch_error" );   // メッシュ content の取得失敗
    expect( level ).toBe( "warning" );
    expect( url ).toBeDefined();
    expect( url ).not.toContain( "SECRET-SESSION" );
    expect( url ).not.toContain( "SECRET-KEY" );
    expect( url ).not.toMatch( /[?&](key|session)=/ );
} );


test.each( [
    [ "null JSON", null ],
    [ "an array", [] ],
    [ "a missing root", { asset: { version: "1.0" } } ],
    [ "a null root", { asset: { version: "1.0" }, root: null } ],
] )( "TileTree reports parse_error after fetching %s", async ( _name, tile_json ) => {
    const scene = createLoadErrorSceneMock( {
        init: () => Promise.resolve( { tile_json, attributions: [] } ),
        options: { relative_content_path: false },
    } );
    const tree = new TileTree( scene );
    await flushMicrotasks();

    expect( scene.load_errors.map( item => [ item.code, item.level ] ) ).toEqual( [ [ "parse_error", "error" ] ] );
    expect( tree.initializing ).toBe( false );
} );


test( "TileTree reports fetch_error at level error when provider.init rejects", async () => {
    const provider = {
        init: () => Promise.reject( new Error( "HTTP 404 Not Found" ) ),
        options: { relative_content_path: false },
    };
    const scene = createLoadErrorSceneMock( provider );

    const tree = new TileTree( scene );
    await flushMicrotasks();

    expect( tree._root_node ).toBeNull();
    expect( scene.load_errors ).toHaveLength( 1 );
    const info = scene.load_errors[0];
    expect( info.code ).toBe( "fetch_error" );
    expect( info.level ).toBe( "error" );
    expect( info.message ).toBe( "Failed to load tileset: HTTP 404 Not Found" );
} );


// null は中断か、返す tileset が無いという provider の答えで、どちらも失敗ではないので木を作らずログにも出さない
test( "TileTree treats a null root result as no content and logs nothing", async () => {
    let init_count = 0;
    const provider = {
        init: () => {
            ++init_count;
            return Promise.resolve( null );
        },
        options: { relative_content_path: false },
    };
    const scene = createLoadErrorSceneMock( provider );

    const tree = new TileTree( scene );
    await flushMicrotasks();
    await flushMicrotasks();

    expect( [ tree._root_node, tree.initializing, scene.load_errors, init_count ] ).toEqual( [ null, false, [], 1 ] );
} );


test( "Tiles3DNode resolves its contents against the nearest external tileset ancestor", () => {
    const scene = createSceneMock();
    const box = { box: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] };
    const tileset = new Tiles3DTileset( {
        asset: { version: "1.0" },
        geometricError: 100,
        root: { boundingVolume: box, content: { uri: "A/a.json" }, geometricError: 100 },
    } );

    const outer = new Tiles3DNode( scene, tileset, { boundingVolume: box, content: { uri: "A/a.json" }, geometricError: 100 },
                                   undefined, { relative_content_path: true } );
    const mid = new Tiles3DNode( scene, tileset, { boundingVolume: box, content: { uri: "B/b.json" }, geometricError: 50 },
                                 outer, { relative_content_path: true } );
    const leaf = new Tiles3DNode( scene, tileset, { boundingVolume: box, content: { uri: "tile.b3dm" }, geometricError: 10 },
                                  mid, { relative_content_path: true } );

    expect( outer.getContentBaseUrl() ).toBe( "" );
    expect( mid.getContentBaseUrl() ).toBe( "A/a.json" );
    expect( leaf.getContentBaseUrl() ).toBe( "A/B/b.json" );

    // 拡張子の無い content が中身で外部 tileset と分かったら、tileset JSON に書かれた子孫の基準も変わる
    const unknown = new Tiles3DNode( scene, tileset, {
        boundingVolume: box, content: { uri: "C/c" }, geometricError: 50,
        children: [ { boundingVolume: box, geometricError: 10, children: [ { boundingVolume: box, content: { uri: "d.glb" }, geometricError: 1 } ] } ],
    }, outer, { relative_content_path: true } );
    const grandchild = unknown.children[0].children[0];
    expect( grandchild.getContentBaseUrl() ).toBe( "A/a.json" );

    unknown.contents[0].resolveType( "TILE" );
    unknown.updateChildContentBaseUrl();
    expect( unknown.getContentBaseUrl() ).toBe( "A/a.json" );
    expect( unknown.children[0].getContentBaseUrl() ).toBe( "A/C/c" );
    expect( grandchild.getContentBaseUrl() ).toBe( "A/C/c" );
} );


test.each( [
    [ { color: "color('red')" },                         [ 255, 0, 0, 255 ] ],
    [ { show: "false" },                                 [ 255, 255, 255, 0 ] ],
    [ { show: "true" },                                  [ 255, 255, 255, 255 ] ],
    // 属性は無いので ${h} は undefined (Styling「Variables」)
    [ { color: "${h} === undefined ? color('lime') : color('red')" }, [ 0, 255, 0, 255 ] ],
] )( "a tile without feature IDs evaluates %j as one feature without properties", ( json, texel ) => {
    const { scene, stub } = createStyleSceneStub( Tiles3DStyle.fromJson( json ) );
    const tile = {};
    expect( scene._style_applier.ensureStyleTexture( tile ) ).toBeDefined();
    const upload = stub.of( "texSubImage2D" ).at( -1 ).args;
    expect( [ upload[4], upload[5] ] ).toEqual( [ 1, 1 ] );
    expect( Array.from( upload[8] ) ).toEqual( texel );
} );


test( "clearChildNode keeps children that the tileset JSON declares", () => {
    // JSON が children に書いた子は、その JSON を解釈し直さない限り戻らない。
    // 捨ててしまうと glb を読み直しても葉のままになり、二度と精細化しない。
    const { scene } = createStyleSceneStub( Tiles3DStyle.fromJson( { color: "color('red')" } ) );
    scene.getSceneTransform = ( dst ) => GeoMath.setIdentity( dst );
    const tile_json = {
        asset: { version: "1.0" },
        root: {
            boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ),
            geometricError: 100,
            refine: "REPLACE",
            content: { uri: "root.glb" },
            children: [
                {
                    boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 50 ),
                    geometricError: 50,
                    content: { uri: "child.glb" },
                    children: [
                        {
                            boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 25 ),
                            geometricError: 25,
                            content: { uri: "grandchild.glb" },
                        },
                    ],
                },
            ],
        },
    };
    const tileset = new Tiles3DTileset( tile_json );
    const root = new Tiles3DNode( scene, tileset, tile_json.root, undefined, { relative_content_path: true } );

    const mesh_child = root.children[0];
    expect( mesh_child.children ).toHaveLength( 1 );

    root.clearChildNode();

    expect( root.children ).toHaveLength( 1 );
    expect( root.children[0] ).toBe( mesh_child );
    expect( mesh_child.children ).toHaveLength( 1 );
} );


test( "TileTree logs each root tileset failure with its code, feature, url and level", async () => {
    const bv = createBoxVolumeAt( 139.75, 35.68, 50, 100 );
    const { FETCH_ERROR, UNSUPPORTED_EXTENSION, REJECTED_URL, PARSE_ERROR } = Viewer.LogCode;
    const loadRoot = async ( init ) => {
        const scene = createLoadErrorSceneMock( {
            init, requestContent: () => Promise.resolve( null ), options: { relative_content_path: false },
        } );
        const tree = new TileTree( scene );
        await flushMicrotasks();
        await flushMicrotasks();
        tree.cancel();
        return scene;
    };
    const resolved = ( tile_json ) => () => Promise.resolve( { tile_json, attributions: [] } );

    // 中断していないときの null は返す tileset が無いという答えなので、ログに出さない
    expect( ( await loadRoot( () => Promise.resolve( null ) ) ).load_errors ).toEqual( [] );

    expect( ( await loadRoot( () => Promise.reject( new Error( "boom" ) ) ) ).load_errors.map( loadErrorFields ) ).toEqual( [
        { code: FETCH_ERROR, feature: undefined, url: undefined, level: "error", source: "tiles_3d", message: "Failed to load tileset: boom" },
    ] );

    // MaprayError で reject されれば理由コードと url (資格情報は除かれる) を引き継ぎ、深刻さは error に上げる
    const rejected_url = new MaprayError( REJECTED_URL, "root url is not on the Map Tiles API origin: https://evil.example/root.json?key=K",
                                          { url: "https://evil.example/root.json?key=K" } );
    expect( ( await loadRoot( () => Promise.reject( rejected_url ) ) ).load_errors.map( loadErrorFields ) ).toEqual( [
        { code: REJECTED_URL, feature: undefined, url: "https://evil.example/root.json", level: "error", source: "tiles_3d",
          message: "Failed to load tileset: root url is not on the Map Tiles API origin: https://evil.example/root.json" },
    ] );

    const unsupported = await loadRoot( resolved( {
        asset: { version: "1.0" }, geometricError: 64,
        extensionsRequired: [ "3DTILES_bounding_volume_S2", "3DTILES_batch_table_hierarchy" ],
        root: { boundingVolume: bv, geometricError: 64 },
    } ) );
    const unsupported_error = {
        code: UNSUPPORTED_EXTENSION, feature: "3DTILES_bounding_volume_S2, 3DTILES_batch_table_hierarchy", url: undefined, level: "error", source: "tiles_3d",
        message: "Tileset not loaded: unsupported required extension(s): 3DTILES_bounding_volume_S2, 3DTILES_batch_table_hierarchy",
    };
    expect( unsupported.load_errors.map( loadErrorFields ) ).toEqual( [ unsupported_error ] );
    expect( unsupported.tileset_info.unsupported.map( loadErrorFields ) ).toEqual( [ unsupported_error ] );

    const schema = await loadRoot( resolved( {
        asset: { version: "1.1" }, schemaUri: "file:///etc/schema.json?key=K&a=b",
        root: { boundingVolume: bv, geometricError: 64, content: { uri: "root.glb" } },
    } ) );
    expect( schema.load_errors.map( loadErrorFields ) ).toEqual( [
        { code: REJECTED_URL, feature: undefined, url: "file:///etc/schema.json?a=b", level: "warning", source: "tiles_3d",
          message: "Rejected schemaUri with a disallowed scheme: file:///etc/schema.json?a=b" },
        { code: PARSE_ERROR, feature: "geometricError", url: undefined, level: "warning", source: "tiles_3d",
          message: "geometricError is missing on the tileset in root JSON" },
    ] );
} );


// tileset.json と schema の取得は RequestManager を通らないので、その間も読み込み中として数えないと
// viewer.load_status が空の画面で 0 になり、Capture の sync や描画の安定待ちが早く終わる
test( "TileTree reports initializing until its root node exists", async () => {
    let resolveInit;
    const tile_json = {
        asset: { version: "1.0" },
        root: { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ), geometricError: 64, content: { uri: "root.glb" } },
    };
    const provider = {
        init: () => new Promise( ( resolve ) => { resolveInit = resolve; } ),
        requestContent: () => Promise.resolve( {} ),
        options: { relative_content_path: false },
    };
    const tree = new TileTree( createSceneMock( undefined, { provider } ) );
    await flushMicrotasks();
    expect( tree.initializing ).toBe( true );

    resolveInit( { tile_json, attributions: [] } );
    await flushMicrotasks();
    await flushMicrotasks();
    expect( tree._root_node ).not.toBeNull();
    expect( tree.initializing ).toBe( false );
} );


test( "TileTree stops reporting initializing when the tileset fails to load", async () => {
    const provider = {
        init: () => Promise.reject( new Error( "404" ) ),
        requestContent: () => Promise.resolve( {} ),
        options: { relative_content_path: false },
    };
    const tree = new TileTree( createSceneMock( undefined, { provider } ) );
    await flushMicrotasks();
    await flushMicrotasks();

    expect( tree._root_node ).toBeNull();
    expect( tree.initializing ).toBe( false );
} );


test( "Tiles3DNode logs an unsupported boundingVolume and the depth limit with their codes", () => {
    const { PARSE_ERROR, EXCEEDED_LIMIT } = Viewer.LogCode;
    const loadNode = ( root ) => {
        const scene = createLoadErrorSceneMock( {} );
        const tile_json = { asset: { version: "1.1" }, root };
        new Tiles3DNode( scene, new Tiles3DTileset( tile_json ), tile_json.root, undefined, {} );
        return scene.load_errors.map( loadErrorFields );
    };

    expect( loadNode( {
        boundingVolume: { extensions: { "3DTILES_bounding_volume_S2": { token: "1" } } }, geometricError: 10,
    } ) ).toEqual( [ {
        code: PARSE_ERROR, feature: "3DTILES_bounding_volume_S2", url: undefined, level: "warning", source: "tiles_3d",
        message: "Tiles are permanently hidden: boundingVolume must be box, region or sphere (found: extensions)",
    } ] );

    expect( loadNode( { boundingVolume: { cylinder: [ 1 ] }, geometricError: 10 } ) ).toEqual( [ {
        code: PARSE_ERROR, feature: undefined, url: undefined, level: "warning", source: "tiles_3d",
        message: "Tiles are permanently hidden: boundingVolume must be box, region or sphere (found: cylinder)",
    } ] );

    let node = { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 1 ), geometricError: 1 };
    const deep = node;
    for ( let i = 0; i < Tiles3DNode.MAX_NODE_DEPTH + 1; ++i ) {
        node.children = [ { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 1 ), geometricError: 1 } ];
        node = node.children[0];
    }
    expect( loadNode( deep ) ).toEqual( [ {
        code: EXCEEDED_LIMIT, feature: undefined, url: undefined, level: "warning", source: "tiles_3d",
        message: "Tile tree truncated at depth " + Tiles3DNode.MAX_NODE_DEPTH + ": deeper children are not loaded",
    } ] );
} );


test( "TileTree does not log a root tileset load that was cancelled", async () => {
    // StandardTiles3DProvider は取り消されると null を返すか、失敗する
    for ( const settle of [ ( resolve ) => resolve( null ), ( _resolve, reject ) => reject( new Error( "aborted" ) ) ] ) {
        const scene = createLoadErrorSceneMock( {
            init: ( { signal } ) => new Promise( ( resolve, reject ) => {
                signal.addEventListener( "abort", () => settle( resolve, reject ) );
            } ),
            requestContent: () => Promise.resolve( null ), options: { relative_content_path: false },
        } );
        const tree = new TileTree( scene );
        tree.cancel();
        await flushMicrotasks();
        await flushMicrotasks();
        expect( scene.load_errors ).toEqual( [] );
    }
} );
