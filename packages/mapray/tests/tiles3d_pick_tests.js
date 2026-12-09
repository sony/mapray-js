// ピック (TileTree.getRayIntersection と RID 描画)

import GeoMath, { GeoPoint } from "../dist/es/GeoMath";
import Ray from "../dist/es/Ray";
import Tiles3DNodeContent from "../dist/es/3dtiles/Tiles3DNodeContent";
import TileTree from "../dist/es/3dtiles/TileTree";
import TileRenderer from "../dist/es/3dtiles/TileRenderer";
import Tiles3DScene from "../dist/es/3dtiles/Tiles3DScene";
import Tiles3DMaterial from "../dist/es/3dtiles/Tiles3DMaterial";
import Tiles3DPipeline from "../dist/es/3dtiles/Tiles3DPipeline";
import Tiles3DStyle from "../dist/es/3dtiles/style/Tiles3DStyle";
import RenderStage from "../dist/es/RenderStage";
import ShadowDirtyState from "../dist/es/ShadowDirtyState";
import { AtmosphereLightingMode } from "../dist/es/AtmosphereLighting";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub, createWebGPUDeviceStub } from "./mocks/glenv-stub.js";
import { createSceneMock, createStyleSceneStub } from "./helpers/tiles3d";
import { pipelineGlslOf } from "./helpers/pipeline_glsl";
import { recordDraw } from "./helpers/shadow_stage";
import { DIGITS_GOCS_DISTANCE_DIFFERENCE, DIGITS_SUB_CENTIMETER } from "./helpers/numeric";


/** スタイルのテクスチャのユニット。色・RID・影の深度のバリアントで同じ番号 */
const FEATURE_STYLE_UNIT = Tiles3DPipeline.textureUnitsOf(
    Tiles3DPipeline.variantOf( Tiles3DPipeline.materialBitsOf( { rid_material: true, rid_feature_style: true } ) ) ).require( "u_feature_style" );


/** pick 判定用の TileTree を作る (traversal を経ずにノードを直接差し込む) */
function createPickTileTree( nodes, vertical_offset = 0 )
{
    const provider = {
        init: () => Promise.resolve( null ),
        options: {},
    };
    const tree = new TileTree( createSceneMock( undefined, { provider, vertical_offset } ) );
    tree._frame_state = {};
    tree._render_nodes = nodes;
    return tree;
}


/** 合成ジオメトリの TileMeshData モック。Mesh.ComponentType は const enum のため文字列値を直接指定する */
function createPickMeshData( positions, options = {} )
{
    const gocs_matrix = options.gocs_matrix ?? GeoMath.setIdentity( GeoMath.createMatrix() );
    const mesh_data = {
        positions: { buffer: new Float32Array( positions ).buffer, component_type: "@@_FLOAT" },
        gocs_matrix,
        box_center: options.box_center ?? [ gocs_matrix[12], gocs_matrix[13], gocs_matrix[14] ],
        has_vertex_color: false,
        has_normals: false,
    };

    if ( options.indices ) {
        mesh_data.triangle_indices = {
            buffer: new Uint16Array( options.indices ).buffer,
            component_type: "@@_UNSIGNED_SHORT",
        };
    }

    // GLB チャンク内の途中にある index bufferView を模擬
    if ( options.indices_view ) {
        mesh_data.triangle_indices = {
            buffer: options.indices_view.buffer,
            component_type: "@@_UNSIGNED_SHORT",
            byte_offset: options.indices_view.byte_offset,
            length: options.indices_view.length,
        };
    }

    if ( options.feature_ids ) {
        mesh_data.feature_ids = { buffer: new Uint16Array( options.feature_ids ).buffer, component_type: "@@_UNSIGNED_SHORT" };
    }

    return mesh_data;
}


/** mesh_data 群を 1 content として持つノードモックを作る (OBB 判定は常にヒット) */
function createPickNodeMock( mesh_data_list )
{
    const content = { getLoadedMeshData: () => mesh_data_list };
    const node = {
        getRayIntersection: ( ray, limit ) => ( { tmin: 0, tmax: limit, node: node } ),
        contents: [content],
    };
    return { node, content };
}


/** +z 方向のレイから見て表向き (法線 -z) になる巻き順の z = 定数平面の三角形 */
function createTriangleAt( z )
{
    return [ 0, 0, z,  0, 1, z,  1, 0, z ];
}


/** 三角形内部を +z 方向に通るレイ */
function createPickRay()
{
    return new Ray( GeoMath.createVector3( [0.2, 0.2, 0] ), GeoMath.createVector3( [0, 0, 1] ) );
}


test( "TileTree.getRayIntersection picks the nearest triangle with its feature ids", () => {
    // z=10 と z=20 の 2 三角形 (インデックス付き)。頂点毎の feature id は 7 / 9
    const mesh_data = createPickMeshData(
        [ ...createTriangleAt( 10 ), ...createTriangleAt( 20 ) ],
        { indices: [0, 1, 2, 3, 4, 5], feature_ids: [7, 7, 7, 9, 9, 9] }
    );
    const { node, content } = createPickNodeMock( [mesh_data] );
    const tree = createPickTileTree( [node] );

    const result = tree.getRayIntersection( createPickRay(), 1000 );

    expect( result ).not.toBeNull();
    expect( result.distance ).toBeCloseTo( 10, 10 );
    // tile_feature_id は単一 number に正規化 (3 頂点一致なのでその値)
    expect( result.tile_feature_id ).toBe( 7 );
    expect( result.tile_content ).toBe( content );
} );


// 描画と同じく、タイル中心の鉛直方向へずらした位置で当たる
test( "TileTree.getRayIntersection hits the tile moved down by the vertical offset", () => {
    // 地表の東京タワー脇に水平な三角形 (mlocs: x 東 / y 北 / z 上、上から見て反時計回り = 表は上)
    const mlocs_to_gocs = new GeoPoint( 139.7454, 35.6586, 0 ).getMlocsToGocsMatrix( GeoMath.createMatrix() );
    const mesh_data = createPickMeshData( [ -10, -10, 0,  10, -10, 0,  -10, 10, 0 ], { gocs_matrix: mlocs_to_gocs } );
    const up = GeoMath.createVector3( [ mlocs_to_gocs[8], mlocs_to_gocs[9], mlocs_to_gocs[10] ] );
    // 三角形の内側 (西 5 m・南 5 m) の上空 100 m から真下へ
    const origin = GeoMath.createVector3();
    for ( let i = 0; i < 3; ++i ) {
        origin[i] = mlocs_to_gocs[12 + i] - 5 * mlocs_to_gocs[i] - 5 * mlocs_to_gocs[4 + i] + 100 * up[i];
    }
    const ray = new Ray( origin, GeoMath.scale3( -1, up, GeoMath.createVector3() ) );

    const at_ground = createPickTileTree( [ createPickNodeMock( [ mesh_data ] ).node ] ).getRayIntersection( ray, 1000 );
    const lowered = createPickTileTree( [ createPickNodeMock( [ mesh_data ] ).node ], -80 ).getRayIntersection( ray, 1000 );

    expect( at_ground.distance ).toBeCloseTo( 100, DIGITS_GOCS_DISTANCE_DIFFERENCE );
    // ずらす向きは地心方向で、楕円体の法線との差 (0.2° 未満) による距離の差は 80 m に対し 0.5 mm 程度
    expect( lowered.distance - at_ground.distance ).toBeCloseTo( 80, DIGITS_SUB_CENTIMETER );
} );


test( "TileTree.getRayIntersection moves the tile toward the box center's up, not the matrix origin's", () => {
    const mlocs_to_gocs = new GeoPoint( 139.7454, 35.6586, 0 ).getMlocsToGocsMatrix( GeoMath.createMatrix() );
    // 箱の中心を 500 km 北に置き、真上の向きを約 4.5° 傾ける
    const box_center = new GeoPoint( 139.7454, 40.1586, 0 ).getAsGocs( GeoMath.createVector3() );
    const mesh_data = createPickMeshData( [ -10, -10, 0,  10, -10, 0,  -10, 10, 0 ], { gocs_matrix: mlocs_to_gocs, box_center } );
    const up = GeoMath.createVector3( [ mlocs_to_gocs[8], mlocs_to_gocs[9], mlocs_to_gocs[10] ] );
    const origin = GeoMath.createVector3();
    for ( let i = 0; i < 3; ++i ) {
        origin[i] = mlocs_to_gocs[12 + i] - 5 * mlocs_to_gocs[i] - 5 * mlocs_to_gocs[4 + i] + 100 * up[i];
    }
    const ray = new Ray( origin, GeoMath.scale3( -1, up, GeoMath.createVector3() ) );

    const at_ground = createPickTileTree( [ createPickNodeMock( [ mesh_data ] ).node ] ).getRayIntersection( ray, 1000 );
    const lowered = createPickTileTree( [ createPickNodeMock( [ mesh_data ] ).node ], -80 ).getRayIntersection( ray, 1000 );

    // 水平な三角形を箱の中心の真下へ 80 m 動かすと、真下へのレイの距離は 80 m × (2 つの真上の内積) だけ延びる
    const cos_tilt = GeoMath.dot3( up, box_center ) / GeoMath.length3( box_center );
    expect( lowered.distance - at_ground.distance ).toBeCloseTo( 80 * cos_tilt, DIGITS_SUB_CENTIMETER );
    expect( 80 - 80 * cos_tilt ).toBeGreaterThan( 0.1 );
} );


/**
 * feature 0 (10 m、z=10) と feature 1 (20 m、z=20) の三角形を持つタイルを描いた後のシーン。
 * style テクスチャは描画と同じ ensureStyleTexture で作る
 */
function createStyledPickScene( style, mesh_options = { feature_ids: [ 0, 0, 0, 1, 1, 1 ] } )
{
    const { scene } = createStyleSceneStub( style );
    const heights = [ 10, 20 ];
    const mesh_data = createPickMeshData( [ ...createTriangleAt( 10 ), ...createTriangleAt( 20 ) ],
                                          { indices: [ 0, 1, 2, 3, 4, 5 ], ...mesh_options } );
    if ( mesh_data.feature_ids ) {
        mesh_data.feature_count = 2;
        mesh_data.get_feature_properties = ( fid ) => ( { h: heights[fid] } );
    }
    const { node, content } = createPickNodeMock( [ mesh_data ] );
    scene._tile_tree = createPickTileTree( [ node ] );
    scene._visibility = true;
    scene._owner.viewer.getVisibility = () => true;
    scene._style_applier.ensureStyleTexture( mesh_data );
    return { scene, content, mesh_data };
}


// GPU のピック (RID) と同じく、スタイルで隠れた feature は素通りして奥の feature に当たる
test( "Tiles3DScene.getRayIntersection passes through features hidden by the style", () => {
    const { scene, content } = createStyledPickScene( Tiles3DStyle.fromJson( { show: "${h} >= 15" } ) );

    const result = scene.getRayIntersection( createPickRay(), 1000 );

    expect( result.distance ).toBeCloseTo( 20, 10 );
    expect( result.tile_feature_id ).toBe( 1 );
    expect( result.tile_content ).toBe( content );
} );


test( "Tiles3DScene.getRayIntersection passes through a hidden feature whose color fails to evaluate", () => {
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        const { scene } = createStyledPickScene( Tiles3DStyle.fromJson( { show: "${h} >= 15", color: "color('no-such-color')" } ) );

        expect( scene.getRayIntersection( createPickRay(), 1000 ).tile_feature_id ).toBe( 1 );
    }
    finally {
        warn.mockRestore();
    }
} );


test( "Tiles3DScene.getRayIntersection returns null when every feature on the ray is hidden", () => {
    const { scene } = createStyledPickScene( Tiles3DStyle.fromJson( { show: "false" } ) );

    expect( scene.getRayIntersection( createPickRay(), 1000 ) ).toBeNull();
} );


// OpenGL ES 3.0 §2.18 (Flatshading): 独立三角形の provoking vertex は 3 番目の頂点。シェーダはその feature で discard する
test( "Tiles3DScene.getRayIntersection decides hiding by the provoking vertex like the flat-shaded draw", () => {
    const style = Tiles3DStyle.fromJson( { show: "${h} >= 15" } );
    const hidden = createStyledPickScene( style, { feature_ids: [ 1, 1, 0, 1, 1, 1 ] } ).scene;
    expect( hidden.getRayIntersection( createPickRay(), 1000 ).distance ).toBeCloseTo( 20, 10 );

    const shown = createStyledPickScene( style, { feature_ids: [ 0, 0, 1, 1, 1, 1 ] } ).scene;
    expect( shown.getRayIntersection( createPickRay(), 1000 ).distance ).toBeCloseTo( 10, 10 );
} );


// WGSL §Interpolation: flat の既定の sampling は first。WebGPU はプリミティブの最初の頂点の feature で discard する
test( "Tiles3DScene.getRayIntersection decides hiding by the first vertex on a device whose flat value comes from it", () => {
    const style = Tiles3DStyle.fromJson( { show: "${h} >= 15" } );
    const onWebGPU = ( scene ) => {
        scene._owner.viewer.glenv._device = createWebGPUDeviceStub();
        return scene;
    };
    const shown = onWebGPU( createStyledPickScene( style, { feature_ids: [ 1, 1, 0, 1, 1, 1 ] } ).scene );
    expect( shown.getRayIntersection( createPickRay(), 1000 ).distance ).toBeCloseTo( 10, 10 );

    const hidden = onWebGPU( createStyledPickScene( style, { feature_ids: [ 0, 0, 1, 1, 1, 1 ] } ).scene );
    expect( hidden.getRayIntersection( createPickRay(), 1000 ).distance ).toBeCloseTo( 20, 10 );
} );


test( "Tiles3DScene.getRayIntersection treats a mesh without feature ids as one feature", () => {
    const { scene } = createStyledPickScene( Tiles3DStyle.fromJson( { show: "false" } ), {} );
    expect( scene.getRayIntersection( createPickRay(), 1000 ) ).toBeNull();

    const shown = createStyledPickScene( Tiles3DStyle.fromJson( { show: "true" } ), {} ).scene;
    expect( shown.getRayIntersection( createPickRay(), 1000 ).distance ).toBeCloseTo( 10, 10 );
} );


test( "Tiles3DScene.getRayIntersection follows feature-state changes to the drawn style", () => {
    const { scene, content } = createStyledPickScene( Tiles3DStyle.fromJson( { show: "${state.hidden} !== true" } ) );
    expect( scene.getRayIntersection( createPickRay(), 1000 ).tile_feature_id ).toBe( 0 );

    scene._style_applier.setFeatureState( content, 0, { hidden: true } );
    expect( scene.getRayIntersection( createPickRay(), 1000 ).tile_feature_id ).toBe( 1 );

    scene._style_applier.setFeatureState( content, 0, { hidden: false } );
    expect( scene.getRayIntersection( createPickRay(), 1000 ).tile_feature_id ).toBe( 0 );
} );


test( "Tiles3DScene.getRayIntersection hits every feature once the style is removed", () => {
    const { scene } = createStyledPickScene( Tiles3DStyle.fromJson( { show: "false" } ) );

    scene._style_applier.setStyle( null );

    expect( scene.getRayIntersection( createPickRay(), 1000 ).tile_feature_id ).toBe( 0 );
} );


// index bufferView がチャンク先頭に無い場合でも正しい三角形を見る
test( "createTypedArray respects byte_offset and length", () => {
    // 先頭 3 要素はゴミ、続く 3 要素が本物
    const packed = new Uint16Array( [9, 9, 9, 0, 1, 2] );
    const view = Tiles3DNodeContent.createTypedArray( {
        buffer: packed.buffer,
        component_type: "@@_UNSIGNED_SHORT",
        byte_offset: 6,
        length: 3,
    } );

    expect( view ).toBeDefined();
    expect( Array.from( view ) ).toEqual( [0, 1, 2] );
} );


test( "TileTree.getRayIntersection picks using indices at a non-zero byte_offset", () => {
    // 先頭 [0,1,2] は近い三角形 (z=10)、bufferView 本体は遠い [3,4,5] (z=50)
    // offset/length を無視すると近い方に誤ヒットする
    const packed = new Uint16Array( [0, 1, 2, 3, 4, 5] );
    const mesh_data = createPickMeshData(
        [ ...createTriangleAt( 10 ), ...createTriangleAt( 50 ) ],
        {
            indices_view: {
                buffer: packed.buffer,
                byte_offset: 6,
                length: 3,
            },
        }
    );
    const { node } = createPickNodeMock( [mesh_data] );
    const tree = createPickTileTree( [node] );

    const result = tree.getRayIntersection( createPickRay(), 1000 );

    expect( result ).not.toBeNull();
    expect( result.distance ).toBeCloseTo( 50, 10 );
} );


// シード付き合成ジオメトリへの固定レイ pick を、referencePick の結果と完全一致で比較する。


/** シード付き整数 LCG (Numerical Recipes 定数)。Math.imul の 32bit 整数演算のみで全実行環境で同一列を生成する。Math.random はシード不可・環境依存なので使わない */
function createSeededRandom( seed )
{
    let state = seed >>> 0;
    return () => {
        state = ( Math.imul( state, 1664525 ) + 1013904223 ) >>> 0;
        return state / 4294967296;   // [0, 1)
    };
}


/**
 * セル列メッシュの頂点配列を生成する。
 *
 * セル j は xy 平面の [x0 + j, x0 + j + 1] × [y0, y0 + 1] を占め、
 * 下三角形と上三角形 (いずれも +z 方向レイに対して表向き = 法線 -z、
 * back_face 指定時は逆巻き) を持つ。頂点は rand で xy ±0.05 / z ±0.5
 * ジッタされる。golden レイはセル境界から 0.25 以上内側を狙い、重なる
 * メッシュ同士の z 差は 1 以上あるため、ジッタで命中判定は変化しない。
 */
function generateCellMeshPositions( rand, cell_count, x0, y0, z0, z_step, back_face = false )
{
    const jxy = () => ( rand() - 0.5 ) * 0.1;
    const jz = () => rand() - 0.5;
    const positions = [];
    for ( let j = 0; j < cell_count; ++j ) {
        const x = x0 + j;
        const z = z0 + z_step * j;
        const lower = [ x + jxy(), y0 + jxy(), z + jz(),
                        x + jxy(), y0 + 1 + jxy(), z + jz(),
                        x + 1 + jxy(), y0 + jxy(), z + jz() ];
        const upper = [ x + 1 + jxy(), y0 + 1 + jxy(), z + jz(),
                        x + 1 + jxy(), y0 + jxy(), z + jz(),
                        x + jxy(), y0 + 1 + jxy(), z + jz() ];
        for ( const tri of [lower, upper] ) {
            if ( back_face ) {
                positions.push( tri[0], tri[1], tri[2], tri[6], tri[7], tri[8], tri[3], tri[4], tri[5] );
            }
            else {
                positions.push( ...tri );
            }
        }
    }
    return positions;
}


/** ピック用シーン。メッシュ D の回転は cos = 0.6 / sin = 0.8 (3-4-5) の z 軸回りで、トリガ関数を使わない */
function buildPickScene()
{
    const pos_a = generateCellMeshPositions( createSeededRandom( 1 ), 8, 0, 0, 10, 2 );
    const indices_a = [];
    for ( let t = pos_a.length / 9 - 1; t >= 0; --t ) {
        indices_a.push( t * 3, t * 3 + 1, t * 3 + 2 );
    }
    const mesh_a = createPickMeshData( pos_a, { indices: indices_a } );

    const mesh_b = createPickMeshData( generateCellMeshPositions( createSeededRandom( 2 ), 8, 4, 0, 5, 2 ) );

    const pos_c = generateCellMeshPositions( createSeededRandom( 3 ), 6, 0, 10, 8, 2 );
    const indices_c = [];
    const fids_c = [];
    for ( let t = 0; t < pos_c.length / 9; ++t ) {
        indices_c.push( t * 3, t * 3 + 1, t * 3 + 2 );
        fids_c.push( ...( t === 9 ? [7, 8, 9] : [100 + t, 100 + t, 100 + t] ) );
    }
    const mesh_c = createPickMeshData( pos_c, { indices: indices_c, feature_ids: fids_c } );

    const gocs_d = GeoMath.setIdentity( GeoMath.createMatrix() );
    gocs_d[0] = 0.6;  gocs_d[1] = 0.8;
    gocs_d[4] = -0.8; gocs_d[5] = 0.6;
    gocs_d[12] = 30;  gocs_d[13] = -20;  gocs_d[14] = 42.5;
    const mesh_d = createPickMeshData(
        generateCellMeshPositions( createSeededRandom( 4 ), 4, 0, 0, 0, 1 ),
        { gocs_matrix: gocs_d }
    );

    const mesh_e = createPickMeshData( generateCellMeshPositions( createSeededRandom( 5 ), 2, 40, 0, 10, 0, true ) );

    const mesh_f = createPickMeshData( generateCellMeshPositions( createSeededRandom( 6 ), 2, 2, 0, 6, 0 ) );

    const node_ab = createPickNodeMock( [mesh_a, mesh_b] );
    const node_c = createPickNodeMock( [mesh_c] );
    const node_d = createPickNodeMock( [mesh_d] );
    const node_e = createPickNodeMock( [mesh_e] );
    const node_f = createPickNodeMock( [mesh_f] );

    const tree = createPickTileTree( [node_ab.node, node_c.node, node_d.node, node_e.node, node_f.node] );
    const content_labels = new Map( [
        [node_ab.content, "AB"], [node_c.content, "C"], [node_d.content, "D"],
        [node_e.content, "E"], [node_f.content, "F"],
    ] );
    const meshes = [
        { mesh: mesh_a, label: "AB" }, { mesh: mesh_b, label: "AB" }, { mesh: mesh_c, label: "C" },
        { mesh: mesh_d, label: "D" }, { mesh: mesh_e, label: "E" }, { mesh: mesh_f, label: "F" },
    ];
    return { tree, content_labels, meshes };
}


/** 全三角形を総当たりする参照実装 (Möller–Trumbore)。TileTree の絞り込みや交差式とは独立。座標は gocs_matrix × 頂点 */
function referencePick( meshes, origin, direction, limit )
{
    let best = null;
    for ( const { mesh, label } of meshes ) {
        const pos = new Float32Array( mesh.positions.buffer );
        const idx = mesh.triangle_indices ? new Uint16Array( mesh.triangle_indices.buffer ) : null;
        const m = mesh.gocs_matrix;
        const world = i => [ 0, 1, 2 ].map( r => m[r] * pos[i * 3] + m[4 + r] * pos[i * 3 + 1] + m[8 + r] * pos[i * 3 + 2] + m[12 + r] );
        const sub = ( a, b ) => [ a[0] - b[0], a[1] - b[1], a[2] - b[2] ];
        const cross = ( a, b ) => [ a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0] ];
        const dot = ( a, b ) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        const count = idx ? idx.length / 3 : pos.length / 9;
        for ( let t = 0; t < count; ++t ) {
            const [ i0, i1, i2 ] = idx ? [ idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2] ] : [ t * 3, t * 3 + 1, t * 3 + 2 ];
            const p0 = world( i0 ), e1 = sub( world( i1 ), p0 ), e2 = sub( world( i2 ), p0 );
            // 表 = 反時計回り。法線とレイが向かい合わないものは裏面として捨てる
            if ( dot( direction, cross( e1, e2 ) ) >= 0 ) continue;
            const pv = cross( direction, e2 );
            const det = dot( e1, pv );
            const tv = sub( origin, p0 );
            const u = dot( tv, pv ) / det;
            const qv = cross( tv, e1 );
            const v = dot( direction, qv ) / det;
            const dist = dot( e2, qv ) / det;
            if ( u < 0 || v < 0 || u + v > 1 || dist <= 0 || dist >= limit ) continue;
            if ( !best || dist < best.distance ) best = { distance: dist, label };
        }
    }
    return best;
}


/** 期待値はケースの組み立てから決まるもの (当たるメッシュ、feature ID の規則: 3 頂点一致→その値 / 全異なる→v0) だけを書き、距離は referencePick と突き合わせる。 */
/** limit: "exact" は同じレイの実際の距離をちょうど limit にする (t >= limit の棄却を見る)。 */
const PICK_CASES = [
    { name: "hits mesh A cell0 lower triangle (indexed)",
      ray: [[0.35, 0.30, -5], [0, 0, 1]], limit: 1000,
      hit: { tile_feature_id: undefined, content: "AB" } },
    { name: "hits mesh A cell1 upper triangle",
      ray: [[1.65, 0.70, -5], [0, 0, 1]], limit: 1000,
      hit: { tile_feature_id: undefined, content: "AB" } },
    { name: "hits mesh B in its exclusive region (non-indexed)",
      ray: [[10.35, 0.30, -5], [0, 0, 1]], limit: 1000,
      hit: { tile_feature_id: undefined, content: "AB" } },
    { name: "prefers nearer mesh B over mesh A (lower triangles)",
      ray: [[5.35, 0.30, -5], [0, 0, 1]], limit: 1000,
      hit: { tile_feature_id: undefined, content: "AB" } },
    { name: "prefers nearer mesh B over mesh A (upper triangles)",
      ray: [[7.65, 0.70, -5], [0, 0, 1]], limit: 1000,
      hit: { tile_feature_id: undefined, content: "AB" } },
    { name: "hits mesh C with uniform per-vertex feature ids",
      ray: [[2.35, 10.30, -5], [0, 0, 1]], limit: 1000,
      hit: { tile_feature_id: 104, content: "C" } },
    { name: "hits mesh C triangle with distinct per-vertex feature ids",
      ray: [[4.65, 10.70, -5], [0, 0, 1]], limit: 1000,
      hit: { tile_feature_id: 7, content: "C" } },
    { name: "hits rotated+translated mesh D cell2",
      ray: [[31.17, -17.94, 0], [0, 0, 1]], limit: 1000,
      hit: { tile_feature_id: undefined, content: "D" } },
    { name: "hits rotated+translated mesh D cell0",
      ray: [[29.97, -19.54, 0], [0, 0, 1]], limit: 1000,
      hit: { tile_feature_id: undefined, content: "D" } },
    { name: "hits mesh A cell0 with a diagonal ray",
      ray: [[0.2, 0.0, -5], [0.01, 0.02, 1]], limit: 1000,
      hit: { tile_feature_id: undefined, content: "AB" } },
    { name: "misses all meshes",
      ray: [[100, 100, -5], [0, 0, 1]], limit: 1000, hit: null },
    { name: "misses outside the cell rows",
      ray: [[3.5, 1.5, -5], [0, 0, 1]], limit: 1000, hit: null },
    { name: "rejects back-face only mesh E",
      ray: [[40.35, 0.30, -5], [0, 0, 1]], limit: 1000, hit: null },
    { name: "rejects all triangles as back faces for the reversed ray",
      ray: [[0.35, 0.30, 50], [0, 0, -1]], limit: 1000, hit: null },
    { name: "rejects triangles behind the ray origin",
      ray: [[0.35, 0.30, 50], [0, 0, 1]], limit: 1000, hit: null },
    { name: "rejects a hit beyond the limit",
      ray: [[0.35, 0.30, -5], [0, 0, 1]], limit: 10, hit: null },
    { name: "accepts a hit just within the limit",
      ray: [[0.35, 0.30, -5], [0, 0, 1]], limit: 16,
      hit: { tile_feature_id: undefined, content: "AB" } },
    { name: "rejects a hit at exactly the limit distance (t >= limit)",
      ray: [[0.35, 0.30, -5], [0, 0, 1]], limit: "exact", hit: null },
    { name: "prefers mesh F in another node over mesh A",
      ray: [[2.35, 0.30, -5], [0, 0, 1]], limit: 1000,
      hit: { tile_feature_id: undefined, content: "F" } },
];


test.each( PICK_CASES )( "TileTree.getRayIntersection agrees with a brute-force reference: $name", ( pick ) => {
    const { tree, content_labels, meshes } = buildPickScene();
    const ray = new Ray( GeoMath.createVector3( pick.ray[0] ), GeoMath.createVector3( pick.ray[1] ) );
    // 実装が返す距離そのものを境界にして、同じ値の t が棄却されることを見る (期待値ではなく入力)
    const limit = pick.limit === "exact" ? tree.getRayIntersection( ray, 1000 ).distance : pick.limit;

    const result = tree.getRayIntersection( ray, limit );
    const reference = referencePick( meshes, pick.ray[0], pick.ray[1], limit );

    if ( pick.hit === null ) {
        expect( result ).toBeNull();
        if ( pick.limit !== "exact" ) {
            expect( reference ).toBeNull();
        }
    }
    else {
        expect( reference?.label ).toBe( pick.hit.content );
        expect( result.distance ).toBeCloseTo( reference.distance, 9 );
        expect( content_labels.get( result.tile_content ) ).toBe( pick.hit.content );
        expect( result.tile_feature_id ).toEqual( pick.hit.tile_feature_id );
        // 3D Tiles の pick 結果は b3dtile 用の feature_id を持たない (排他)
        expect( result.feature_id ).toBeUndefined();
    }
} );


/** RID 描画を本物の Tiles3DMaterial と GL スタブで動かす renderer と stage */
function createRidDrawFixture( style )
{
    const { scene, stub } = createStyleSceneStub( style );
    scene._style_applier._style_color_blend = Tiles3DScene.StyleColorBlendMode.REPLACE;
    const identity = GeoMath.setIdentity( GeoMath.createMatrix() );
    const renderer = Object.create( TileRenderer.prototype );
    renderer._viewer = scene._owner.viewer;
    renderer._scene = scene;
    renderer._shader_cache = {};
    renderer._atm_mode = AtmosphereLightingMode.INHERIT;
    renderer._style_applier = scene._style_applier;
    renderer._createGocsMatrix = () => identity;
    // 描画ごとにマテリアルの送信を記録し、記録したテクスチャをメッシュへ渡す (描いたマテリアルとテクスチャを createRidTile が残す)
    const encodeMesh = ( material, mesh, _state, send ) => {
        mesh.draw( material, recordDraw( material, material.draw_uniforms, send ).textures );
        return true;
    };
    const stage = {
        getRenderTarget: () => RenderStage.RenderTarget.RID,
        registerPickTile: () => 1,
        gocs_to_view: identity,
        _view_to_clip: identity,
        shadow_light_view_proj: identity,
        entity_pass: { encodeMesh },
        shadow_pass: { encodeMesh },
    };
    return { renderer, stub, stage };
}


/** feature 0 が 10 m、feature 1 が 20 m の建物を持つタイル。draw のたびに使われた material と feature style のテクスチャを記録する */
function createRidTile( draws, overrides = {} )
{
    const heights = [ 10, 20 ];
    const tile = {
        feature_count: 2,
        feature_ids: {},
        get_feature_properties: ( fid ) => ( { h: heights[fid] } ),
        ...overrides,
    };
    tile.mesh = {
        hasAttribute: () => true,
        draw: ( material, textures ) => draws.push( {
            tile,
            material,
            feature_style: textures.get( FEATURE_STYLE_UNIT )?.handle,
        } ),
    };
    return tile;
}


// show で隠した feature は描かれないので、pick でも当ててはならない
test( "the RID pass draws a styled tile with the feature style RID material and its style texture", () => {
    const { renderer, stage } = createRidDrawFixture( Tiles3DStyle.fromJson( { show: "${h} >= 15" } ) );
    const draws = [];
    const tile = createRidTile( draws );

    renderer._drawTile( stage, [ tile ] );

    expect( draws ).toHaveLength( 1 );
    expect( draws[0].material._options ).toMatchObject( { rid_material: true, rid_feature_style: true } );
    expect( tile.style_texture ).toBeDefined();
    expect( draws[0].feature_style ).toBe( tile.style_texture.handle.handle );
} );


// RID パスは通常描画と同じ style texture を引くので、color が失敗しても show=false の feature は当たらない
test( "the RID pass binds a style texture that hides a feature whose color fails but show is false", () => {
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        const { renderer, stub, stage } = createRidDrawFixture( Tiles3DStyle.fromJson( { show: "${h} >= 15", color: "color('no-such-color')" } ) );
        const draws = [];
        const tile = createRidTile( draws );

        renderer._drawTile( stage, [ tile ] );

        expect( draws[0].feature_style ).toBe( tile.style_texture.handle.handle );
        const upload = stub.of( "texSubImage2D" ).map( c => c.args.at( -1 ) ).find( a => a instanceof Uint8Array );
        expect( Array.from( upload.slice( 0, 8 ) ) ).toEqual( [ 255, 255, 255, 0, 255, 255, 255, 255 ] );
    }
    finally {
        warn.mockRestore();
    }
} );


test( "the RID pass keeps the plain RID material for a tile the style does not apply to", () => {
    const { renderer, stage } = createRidDrawFixture( Tiles3DStyle.fromJson( { show: "${h} >= 15" } ) );
    const draws = [];
    const styled = createRidTile( draws );
    // feature ID を持つのに属性が無いタイルにはスタイルが掛からない
    const unstyled = createRidTile( draws, { get_feature_properties: undefined } );

    renderer._drawTile( stage, [ unstyled, styled ] );

    const material_of = ( tile ) => draws.find( d => d.tile === tile ).material;
    expect( material_of( unstyled )._options ).toEqual( { rid_material: true } );
    expect( material_of( unstyled ) ).toBe( renderer._shader_cache["tiles3d_rid"] );
    expect( material_of( styled )._options.rid_feature_style ).toBe( true );
    expect( unstyled.style_texture ).toBeUndefined();
} );


test( "the RID pass without a style draws every tile with the plain RID material and no style texture", () => {
    const { renderer, stage } = createRidDrawFixture( undefined );
    const draws = [];
    const tile = createRidTile( draws );

    renderer._drawTile( stage, [ tile ] );

    expect( draws.map( d => d.material._options ) ).toEqual( [ { rid_material: true } ] );
    expect( draws[0].feature_style ).toBeUndefined();
} );


// 主描画とピックで描かない feature は、影も落とさない
test( "the shadow depth pass draws a styled tile with the feature style depth material and its style texture", () => {
    const { renderer, stage } = createRidDrawFixture( Tiles3DStyle.fromJson( { show: "${h} >= 15" } ) );
    renderer._shadow_gocs_scratch = GeoMath.createMatrix();
    renderer._shadow_clip_scratch = GeoMath.createMatrix();
    const draws = [];
    const styled = createRidTile( draws );
    const unstyled = createRidTile( draws, { get_feature_properties: undefined } );

    expect( renderer.encodeShadowCasters( stage, [ styled, unstyled ] ) ).toBe( 2 );

    const draw_of = ( tile ) => draws.find( d => d.tile === tile );
    expect( draw_of( styled ).material._options ).toEqual( { depth_only: true, depth_feature_style: true } );
    expect( draw_of( styled ).feature_style ).toBe( styled.style_texture.handle.handle );
    expect( draw_of( unstyled ).material._options ).toEqual( { depth_only: true, depth_feature_style: false } );
    expect( unstyled.style_texture ).toBeUndefined();
} );


test( "the shadow depth pass without a style draws with the plain depth material", () => {
    const { renderer, stage } = createRidDrawFixture( undefined );
    renderer._shadow_gocs_scratch = GeoMath.createMatrix();
    renderer._shadow_clip_scratch = GeoMath.createMatrix();
    const draws = [];
    const tile = createRidTile( draws );

    renderer.encodeShadowCasters( stage, [ tile ] );

    expect( draws.map( d => d.material._options ) ).toEqual( [ { depth_only: true, depth_feature_style: false } ] );
    expect( draws[0].feature_style ).toBeUndefined();
} );


test( "the shadow caster hash changes when the style or a feature state changes", () => {
    const { scene, content, mesh_data } = createStyledPickScene( Tiles3DStyle.fromJson( { show: "${state.hidden} !== true" } ) );
    scene._shadow_casters_from_traversal = false;
    scene._tile_tree.getRenderTileList = () => [ mesh_data ];
    scene._vertical_offset = 0;
    const hasher = new ShadowDirtyState.CasterHasher();
    const hash = () => {
        hasher.reset();
        scene.hashShadowCasters( hasher );
        return hasher.value;
    };

    const initial = hash();
    expect( hash() ).toBe( initial );

    scene._style_applier.setFeatureState( content, 0, { hidden: true } );
    const hidden = hash();
    expect( hidden ).not.toBe( initial );

    scene._style_applier.setStyle( Tiles3DStyle.fromJson( { show: "${h} >= 15" } ) );
    const restyled = hash();
    expect( restyled ).not.toBe( hidden );

    // 予算で後から作り直したテクスチャも、次のフレームで焼き直す
    scene._style_applier.ensureStyleTexture( mesh_data );
    expect( hash() ).not.toBe( restyled );
} );


/** Tiles3DMaterial のパイプラインのディスクリプタが持つ fragment shader のソース */
function tileFragmentSource( options )
{
    const material = new Tiles3DMaterial( createGLEnvStub( createGLStub() ), options );
    return { source: pipelineGlslOf( material ).fragment };
}


/** 空白を詰めた行の並び (書式の違いを無視して文を比べる) */
function glslStatements( source )
{
    return source.split( "\n" ).map( line => line.replace( /\s+/g, " " ).trim() ).filter( line => line.length > 0 );
}


test( "the feature style RID fragment shader discards hidden features with the texel lookup of the normal draw", () => {
    const { source } = tileFragmentSource( { rid_material: true, rid_feature_style: true } );
    const { source: normal } = tileFragmentSource( {
        use_feature_style: true, has_normal: true, atmosphere_lighting_mode: AtmosphereLightingMode.OFF,
    } );

    expect( source ).toContain( "#define RID_FEATURE_STYLE" );
    // feature_id → texel の式は通常描画 (tiles3d_basic.frag) と一字一句同じであること
    const normal_lines = glslStatements( normal );
    const first = normal_lines.findIndex( line => line.startsWith( "int fs_fid" ) );
    const lookup = normal_lines.slice( first, first + 4 );
    expect( lookup.at( -1 ) ).toMatch( /texelFetch\( u_feature_style, fs_uv, 0 \)/ );
    const rid_lines = glslStatements( source );
    const rid_first = rid_lines.indexOf( lookup[0] );
    expect( rid_first ).toBeGreaterThanOrEqual( 0 );
    expect( rid_lines.slice( rid_first, rid_first + 4 ) ).toEqual( lookup );
    // alpha 0 だけを捨てる (半透明の feature は見えているので当たる)
    expect( rid_lines.slice( rid_first + 4, rid_first + 7 ) ).toEqual( [ "if ( feature_style.a <= 0.0 ) {", "discard;", "}" ] );
} );


test( "the feature style depth fragment shader discards hidden features with the RID lookup", () => {
    const { source } = tileFragmentSource( { depth_only: true, depth_feature_style: true } );
    const { source: rid } = tileFragmentSource( { rid_material: true, rid_feature_style: true } );

    const rid_lines = glslStatements( rid );
    const first = rid_lines.findIndex( line => line.startsWith( "int fs_fid" ) );
    const lookup = rid_lines.slice( first, first + 7 );
    expect( lookup.at( -2 ) ).toBe( "discard;" );
    const depth_lines = glslStatements( source );
    const depth_first = depth_lines.indexOf( lookup[0] );
    expect( depth_first ).toBeGreaterThanOrEqual( 0 );
    expect( depth_lines.slice( depth_first, depth_first + 7 ) ).toEqual( lookup );

    expect( source ).toContain( "#define DEPTH_FEATURE_STYLE" );
    expect( tileFragmentSource( { depth_only: true } ).source ).not.toContain( "#define DEPTH_FEATURE_STYLE" );
} );


test( "the plain RID fragment shader does not read the feature style", () => {
    const { source } = tileFragmentSource( { rid_material: true } );

    expect( source ).not.toContain( "#define RID_FEATURE_STYLE" );
} );
