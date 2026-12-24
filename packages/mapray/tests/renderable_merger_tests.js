// 独立した MeshNode を 1 回のインスタンス描画にまとめる (RenderableMerger) ユニットテスト。
//
// 主描画の不透明のリストでは整列で続いた同じメッシュ・マテリアル・フック・巻き順の MeshNode を、影の深度のパスではカスケードに入る同じ組を
// 1 回の instanced draw にし、流したインスタンス行列 R_i と群の world 行列 W0 の積が各ノードの world 行列になることを、GL のスタブへの呼び出しで確かめる。
// まとめないもの (スキン・モーフ・頂点フック・LOD の入力を読むフック・半透明・切り替える前のレベル・ピック) は 1 つずつ描く。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import RenderStage from "../dist/es/RenderStage";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import GeoMath from "../dist/es/GeoMath";
import Scene from "../dist/es/Scene";
import Node from "../dist/es/Node";
import Viewer from "../dist/es/Viewer";
import MeshNode from "../dist/es/MeshNode";
import SkinnedMeshNode from "../dist/es/SkinnedMeshNode";
import PbrMaterial from "../dist/es/PbrMaterial";
import MaterialHook from "../dist/es/MaterialHook";
import ModelMaterial from "../dist/es/ModelMaterial";
import FrameTextures from "../dist/es/FrameTextures";
import { singlePartNode } from "./helpers/instanced";
import LodNode from "../dist/es/LodNode";
import MorphTargetTexture from "../dist/es/MorphTargetTexture";
import { CASCADE_0, EMPTY_CASCADE, lightBox } from "./helpers/cascade";
import { withLogger } from "./helpers/logs";
import { fakeTexture } from "./helpers/texture";
import { createShadowStage } from "./helpers/shadow_stage";


// --- ヘルパー ---------------------------------------------------------

/** スタブのプログラムが持つ頂点属性 (添字が location) */
const ATTRIBUTES = [ "a_position", "a_normal", "a_texcoord", "a_instance_row0", "a_instance_row1", "a_instance_row2", "a_instance_color", "a_instance_lod" ];

/** Scene の構築に必要な分だけの viewer / glenv モックで実 Scene を作る (uniform の場所を返すスタブ) */
function createScene()
{
    const stub = createGLStub( { resolve_uniforms: true } );
    stub.gl.createVertexArray = () => ( {} );
    const viewer = withLogger( {
        camera: {
            canvas_size: { width: 4, height: 4 },
            getFocalLength: () => 4,
            view_to_gocs: GeoMath.setIdentity( GeoMath.createMatrix() ),
            volume_planes: [],
            createRenderInfo() { return { volume_planes: this.volume_planes }; },
        },
        canvas_element: { width: 4, height: 4 },
        computeShadowCascadeViewProjs: () => false,
        frame_number: 1,
        globe: { dem_area_updated: { isEmpty: () => true } },
        getElevation: () => 0,
        getVisibility: () => true,
    } );
    viewer.glenv = createGLEnvStub( stub );
    const scene = new Scene( viewer, viewer.glenv );
    // 頂点バッファの中身をコピーで持ち、積んだインスタンス描画が読むレコードを読めるようにする
    const parameter = stub.gl.getProgramParameter;
    stub.gl.getProgramParameter = ( program, pname ) => pname === stub.gl.ACTIVE_ATTRIBUTES ? ATTRIBUTES.length : parameter( program, pname );
    stub.gl.getActiveAttrib = ( program, i ) => ( { name: ATTRIBUTES[i], size: 1, type: stub.gl.FLOAT_VEC4 } );
    stub.gl.getAttribLocation = ( program, name ) => ATTRIBUTES.indexOf( name );
    const images = new Map();
    const uploads = [];
    let bound = null;
    stub.gl.bindBuffer = ( target, buffer ) => {
        if ( target === stub.gl.ARRAY_BUFFER ) bound = buffer;
    };
    stub.gl.bufferData = ( target, src ) => {
        if ( target !== stub.gl.ARRAY_BUFFER ) return;
        images.set( bound, typeof src === "number" ? new Float32Array( src / 4 ) : new Float32Array( src.buffer.slice( src.byteOffset, src.byteOffset + src.byteLength ) ) );
    };
    stub.gl.bufferSubData = ( target, dst_offset, src, src_offset = 0, length = 0 ) => {
        if ( target !== stub.gl.ARRAY_BUFFER ) return;
        // WebGL2 の規則どおり src_offset と length は src の要素単位で、length 0 は末尾まで
        const begin = src.byteOffset + src_offset * src.BYTES_PER_ELEMENT;
        const end = length === 0 ? src.byteOffset + src.byteLength : begin + length * src.BYTES_PER_ELEMENT;
        images.get( bound ).set( new Float32Array( src.buffer.slice( begin, end ) ), dst_offset / 4 );
        uploads.push( { dst_offset, length: end - begin } );
    };
    stub.reset = () => {
        stub.clear();
        uploads.length = 0;
    };
    return { scene, viewer, stub, uploads, images };
}


/** 主カメラのパス。マテリアルはディスクリプタを取得するときのキーにしか使わない */
const MAIN_PASS = {};


/** 主カメラ (視点空間 = GOCS、視体積は全空間) で描く RenderStage モック */
function createStage( viewer, target = "SCENE" )
{
    const stage = {
        viewer,
        getRenderTarget: () => target,
        render_pass: MAIN_PASS,
        getVolumePlanes: () => [],
        gocs_to_view: GeoMath.setIdentity( GeoMath.createMatrix() ),
        _view_to_clip: GeoMath.setIdentity( GeoMath.createMatrix() ),
        view_to_gocs: GeoMath.setIdentity( GeoMath.createMatrix() ),
        gocs_to_clip: GeoMath.setIdentity( GeoMath.createMatrix() ),
        getTranslucentAlpha: () => 1,
        getTranslucentMode: () => false,
        punctual_grid: null,
        frame_textures: new FrameTextures(),
        display_to_scene: 1,
        onPushPrimitive( primitive, pick_object ) {
            primitive.rid = this.pushed.length + 1;
            this.pushed.push( pick_object );
        },
        pushed: [],
        encodeOpaquePrimitives: RenderStage.prototype.encodeOpaquePrimitives,
        drawPendingGaussianSplats: () => {},
    };
    // 主カメラのパスへの描画の記録には実際の RenderStage を使う。
    stage.encoded = createShadowStage( undefined, stage ).encoded;
    return stage;
}


/** フレームを集めて、主描画と同じ順 (不透明 → 透過 → 半透明) で木の Renderable を積み、積んだ描画を返す */
function drawFrame( scene, viewer, stage )
{
    ++viewer.frame_number;
    scene.updateNodeFrame( stage );
    const prims = { opaque: [], snapshot: [], translucent: [], anchor: {} };
    const op = [], tr = [];
    scene._classify_renderables( stage, op, tr, prims.translucent );
    scene._draw_primitive_lists( stage, prims, op, tr );
    return stage.encoded;
}


/** 影のパスに積んだインスタンス描画のインスタンス数と、そうでない描画の数 */
function encodedCounts( encoded )
{
    return {
        instanced: encoded.filter( e => e.instances ).map( e => e.instances.count ),
        single: encoded.filter( e => !e.instances ).length,
    };
}


/** 積んだインスタンス描画が読むレコード (積んだ時点の頂点バッファの中身) */
function encodedRecords( images, e )
{
    const begin = e.instances.byte_offset / 4;
    return Float32Array.from( images.get( e.instances.buffer.handle ).subarray( begin, begin + 16 * e.instances.count ) );
}


/** 積んだインスタンス描画ごとのレコード (呼んだ時点の頂点バッファの中身) */
function groupRecords( images, encoded )
{
    return encoded.filter( e => e.instances ).map( e => encodedRecords( images, e ) );
}


function addBox( scene, mesh, material, position, { scale = [ 1, 1, 1 ], quaternion = [ 0, 0, 0, 1 ] } = {} )
{
    const node = new MeshNode( mesh, material );
    node.setLocalPosition( position );
    node.setLocalScale( scale );
    node.setLocalQuaternion( quaternion );
    scene.addNode( node );
    return node;
}


function worldOf( node )
{
    return node.getWorldMatrix( GeoMath.createMatrix() );
}


/** 群のセルの一辺 (m) */
const CELL = 2048;


/** 群の座標系 T0: node の位置が入る一辺 2048 m のセルの中心への平行移動。鏡像の群は x を反転する */
function frameOf( node, mirrored = false )
{
    const w = worldOf( node );
    const m = GeoMath.setIdentity( GeoMath.createMatrix() );
    if ( mirrored ) m[0] = -1;
    for ( let k = 0; k < 3; ++k ) m[12 + k] = ( Math.floor( w[12 + k] / CELL ) + 0.5 ) * CELL;
    return m;
}


/** 流したレコード i の 3 行 (3×4、行優先) を列優先 4×4 の affine 行列にする */
function recordMatrix( floats, i )
{
    const f = floats.subarray( 16 * i, 16 * i + 12 );
    const m = GeoMath.setIdentity( GeoMath.createMatrix() );
    for ( let r = 0; r < 3; ++r ) {
        for ( let c = 0; c < 4; ++c ) m[c * 4 + r] = f[r * 4 + c];
    }
    return m;
}


// セルの中心から最大 1774 m のずれを float に丸めるので、位置は刻みの半分 2^-14 m (0.06 mm) まで
const POSITION_TOLERANCE = 2 ** -14 + 1e-6;

function expectMatrixClose( actual, expected, tolerance = POSITION_TOLERANCE )
{
    for ( let k = 0; k < 16; ++k ) expect( Math.abs( actual[k] - expected[k] ) ).toBeLessThanOrEqual( tolerance );
}


const VERTEX_HOOK = "void materialVertex( inout VertexInputs v ) { v.position.z += 0.0; }";
const LOD_HOOK = "void material( inout MaterialInputs m ) { m.baseColor.r *= m.lod_blend; }";


afterEach( () => {
    jest.restoreAllMocks();
} );


// --- 主描画の不透明のリスト -----------------------------------------------

test( "five mesh nodes sharing a mesh and a material are drawn with one instanced draw whose records compose to each world matrix", () => {
    const { scene, viewer, stub, uploads, images } = createScene();
    const mesh = scene.createBoxMesh();
    const material = new PbrMaterial();
    // 近い順 (視点空間の z が大きい順) に並ぶ。一様でない拡大縮小と回転を混ぜる
    const half = Math.PI / 7;
    const nodes = [
        addBox( scene, mesh, material, [ 1, 2, -1 ], { scale: [ 2, 1, 1 ] } ),
        addBox( scene, mesh, material, [ 3, 0.5, -2 ], { scale: [ 1, 2, 3 ] } ),
        addBox( scene, mesh, material, [ 0, 5, -3 ], { quaternion: [ Math.sin( half ), 0, 0, Math.cos( half ) ] } ),
        addBox( scene, mesh, material, [ 4, 1, -4 ], { scale: [ 0.5, 3, 1 ], quaternion: [ 0, 0, Math.sin( half ), Math.cos( half ) ] } ),
        addBox( scene, mesh, material, [ 2, 2, -5 ] ),
    ];
    stub.reset();

    const encoded = drawFrame( scene, viewer, createStage( viewer ) );

    expect( encodedCounts( encoded ) ).toEqual( { instanced: [ 5 ], single: 0 } );
    const floats = groupRecords( images, encoded )[0];
    // レコードは world 行列の 3×3 と、セルの中心からのずれ
    const t0 = frameOf( nodes[0] );
    nodes.forEach( ( node, i ) => {
        const expected = worldOf( node );
        [ 12, 13, 14 ].forEach( k => { expected[k] -= t0[k]; } );
        expectMatrixClose( recordMatrix( floats, i ), expected );
        expectMatrixClose( GeoMath.mul_AA( t0, recordMatrix( floats, i ), GeoMath.createMatrix() ), worldOf( node ) );
    } );

    // 次のフレームは描く 5 個のレコードだけを流す
    stub.reset();
    expect( encodedCounts( drawFrame( scene, viewer, createStage( viewer ) ) ) ).toEqual( { instanced: [ 5 ], single: 0 } );
    expect( uploads ).toEqual( [ { dst_offset: 0, length: 5 * 64 } ] );
} );


test( "the group draw sends the translation to the cell centre as its world matrix and an identity instance pre-transform", () => {
    const { scene, viewer, stub } = createScene();
    const mesh = scene.createBoxMesh();
    const material = new PbrMaterial();
    const first = addBox( scene, mesh, material, [ 3, 1, -2 ], { scale: [ 1, 2, 1 ] } );
    addBox( scene, mesh, material, [ 0, 0, -1 ] );
    stub.reset();

    const encoded = drawFrame( scene, viewer, createStage( viewer ) );

    const floats = m => Array.from( Float32Array.from( m ) );
    expect( encoded.map( e => e.uniform( "u_obj_to_gocs" ) ) ).toEqual( [ floats( frameOf( first ) ) ] );
    expect( encoded.map( e => e.uniform( "u_instance_pre" ) ) ).toEqual( [ floats( GeoMath.setIdentity( GeoMath.createMatrix() ) ) ] );
} );


// 群の順は内容から決まる鍵 (マテリアルは生成の順) なので、カリングで残った集合やカメラに依らない
test( "interleaved materials A, B, A, B are drawn as two instanced draws, ordered by material creation", () => {
    const { scene, viewer, stub, images } = createScene();
    const mesh = scene.createBoxMesh();
    const a = new PbrMaterial(), b = new PbrMaterial();
    // 群ごとの相対の変換が同じにならない置き方 (群 B を群 A のレコードで描くと別の位置になる)
    const positions = [ [ 0, 0, -1 ], [ 5, 1, -2 ], [ 1, 3, -3 ], [ 2, 6, -4 ] ];
    const nodes = [ a, b, a, b ].map( ( material, i ) => addBox( scene, mesh, material, positions[i], { scale: [ 1, 1 + i, 1 ] } ) );
    stub.reset();

    const encoded = drawFrame( scene, viewer, createStage( viewer ) );
    const drawn = groupRecords( images, encoded );

    expect( encodedCounts( encoded ) ).toEqual( { instanced: [ 2, 2 ], single: 0 } );
    expect( encoded.map( e => e.renderable.material ) ).toEqual( [ a, b ] );
    const groups = [ [ nodes[0], nodes[2] ], [ nodes[1], nodes[3] ] ];
    groups.forEach( ( group, g ) => {
        const w0 = frameOf( group[0] );
        group.forEach( ( node, i ) => {
            expectMatrixClose( GeoMath.mul_AA( w0, recordMatrix( drawn[g], i ), GeoMath.createMatrix() ), worldOf( node ) );
        } );
    } );
} );


test( "a run of one mesh node is drawn without instancing", () => {
    const { scene, viewer, stub, uploads } = createScene();
    const mesh = scene.createBoxMesh();
    addBox( scene, mesh, new PbrMaterial(), [ 0, 0, -1 ] );
    addBox( scene, mesh, new PbrMaterial(), [ 0, 0, -2 ] );
    stub.reset();

    const encoded = drawFrame( scene, viewer, createStage( viewer ) );

    expect( encodedCounts( encoded ) ).toEqual( { instanced: [], single: 2 } );
    expect( uploads.length ).toBe( 0 );
    expect( scene.renderable_merger._buffer._glenv ).toBe( null );
} );


describe( "mesh nodes that cannot share an instanced draw are drawn one by one", () => {

    /** 同じメッシュ・マテリアルの 2 つの MeshNode の片方を excluded で変え、描いた draw の数を返す */
    function drawPair( exclude )
    {
        const { scene, viewer, stub } = createScene();
        const mesh = scene.createBoxMesh();
        const material = new PbrMaterial();
        const plain = addBox( scene, mesh, material, [ 0, 0, -1 ] );
        const other = addBox( scene, mesh, material, [ 0, 0, -2 ] );
        const stage = createStage( viewer );
        exclude( { scene, viewer, stage, mesh, material, plain, other } );
        stub.reset();
        return encodedCounts( drawFrame( scene, viewer, stage ) );
    }

    test( "a pair of plain nodes is merged (the cases below differ only in one node)", () => {
        expect( drawPair( () => {} ) ).toEqual( { instanced: [ 2 ], single: 0 } );
    } );

    test( "skinned nodes", () => {
        const { scene, viewer, stub } = createScene();
        const mesh = scene.createMesh( {
            vtype: [ { name: "a_position", size: 3 }, { name: "a_joint", size: 4 }, { name: "a_weight", size: 4 } ],
            vertices: [ 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0,  1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0,  0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0 ],
        } );
        const material = new PbrMaterial();
        const joint = new Node();
        scene.addNode( joint );
        const ibm = new Float32Array( [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 ] );
        [ -1, -2 ].forEach( z => {
            const node = new SkinnedMeshNode( mesh, material, [ joint ], ibm );
            node.setLocalPosition( [ 0, 0, z ] );
            scene.addNode( node );
        } );
        stub.reset();
        expect( encodedCounts( drawFrame( scene, viewer, createStage( viewer ) ) ) ).toEqual( { instanced: [], single: 2 } );
    } );

    test( "nodes with different light receive masks", () => {
        expect( drawPair( ( { other } ) => {
            other.setLightReceiveMask( 0b10 );
        } ) ).toEqual( { instanced: [], single: 2 } );
    } );

    test( "nodes with morph targets", () => {
        expect( drawPair( ( { scene, plain, other } ) => {
            const morph = new MorphTargetTexture( scene.glenv, 24, [ { position: new Float32Array( 72 ), normal: null, tangent: null } ], [] );
            plain.setMorph( morph, [ 0.5 ] );
            other.setMorph( morph, [ 0.5 ] );
        } ) ).toEqual( { instanced: [], single: 2 } );
    } );

    test( "nodes with a vertex hook", () => {
        expect( drawPair( ( { plain, other } ) => {
            const hook = new MaterialHook( { vertex_glsl: VERTEX_HOOK } );
            plain.setMaterialHook( hook );
            other.setMaterialHook( hook );
        } ) ).toEqual( { instanced: [], single: 2 } );
    } );

    test( "nodes with a hook that reads the LOD inputs", () => {
        expect( drawPair( ( { plain, other } ) => {
            const hook = new MaterialHook( { fragment_glsl: LOD_HOOK } );
            plain.setMaterialHook( hook );
            other.setMaterialHook( hook );
        } ) ).toEqual( { instanced: [], single: 2 } );
    } );

    test( "nodes with a fragment-only hook are merged when they share the hook object", () => {
        const hook = new MaterialHook( { fragment_glsl: "void material( inout MaterialInputs m ) { m.roughness = 0.5; }" } );
        expect( drawPair( ( { plain, other } ) => {
            plain.setMaterialHook( hook );
            other.setMaterialHook( hook );
        } ) ).toEqual( { instanced: [ 2 ], single: 0 } );
        expect( drawPair( ( { plain, other } ) => {
            plain.setMaterialHook( hook );
            other.setMaterialHook( new MaterialHook( { fragment_glsl: "void material( inout MaterialInputs m ) { m.roughness = 0.5; }" } ) );
        } ) ).toEqual( { instanced: [], single: 2 } );
    } );

    test( "translucent nodes", () => {
        expect( drawPair( ( { material } ) => {
            material.setAlphaMode( PbrMaterial.AlphaMode.BLEND );
        } ) ).toEqual( { instanced: [], single: 2 } );
    } );

    test( "a node at the level a LodNode switches from (negative fade)", () => {
        expect( drawPair( ( { scene, viewer, stage, other } ) => {
            const update = scene.updateNodeFrame.bind( scene );
            jest.spyOn( scene, "updateNodeFrame" ).mockImplementation( s => {
                update( s );
                scene.node_renderables.find( r => r.node === other ).lod_fade = -0.5;
            } );
        } ) ).toEqual( { instanced: [], single: 2 } );
    } );

    // 面の向きを位置の画素の間の微分で求めると、群の原点からの遠さで精度が落ちる
    test( "nodes whose mesh has no normals (flat normals)", () => {
        const { scene, viewer, stub } = createScene();
        const mesh = scene.createBoxMesh();
        delete mesh.attribute_data["a_normal"];
        const material = new PbrMaterial();
        addBox( scene, mesh, material, [ 0, 0, -1 ] );
        addBox( scene, mesh, material, [ 0, 0, -2 ] );
        stub.reset();
        const encoded = drawFrame( scene, viewer, createStage( viewer ) );
        expect( scene.node_renderables[0].model_material.options.flat_normal ).toBe( true );
        expect( encodedCounts( encoded ) ).toEqual( { instanced: [], single: 2 } );
    } );

    test( "nodes with a normal map and no tangents", () => {
        expect( drawPair( ( { material } ) => {
            material.setNormalTexture( { texture: fakeTexture(), tex_coord: 0, scale: 1 } );
        } ) ).toEqual( { instanced: [], single: 2 } );
    } );


} );


test( "when the instancing variant cannot be built, the nodes are drawn one by one and it is reported once", () => {
    const { scene, viewer, stub } = createScene();
    const mesh = scene.createBoxMesh();
    const material = new PbrMaterial();
    addBox( scene, mesh, material, [ 0, 0, -1 ] );
    addBox( scene, mesh, material, [ 0, 0, -2 ] );
    const intern = ModelMaterial.internVariant.bind( ModelMaterial );
    jest.spyOn( ModelMaterial, "internVariant" ).mockImplementation( ( s, options ) => {
        if ( options.has_instancing ) throw new Error( "link failed" );
        return intern( s, options );
    } );
    const received = [];
    scene.viewer.addEventListenerForLog( info => { received.push( info ); } );
    stub.reset();

    const encoded = [ ...drawFrame( scene, viewer, createStage( viewer ) ), ...drawFrame( scene, viewer, createStage( viewer ) ) ];

    expect( encodedCounts( encoded ) ).toEqual( { instanced: [], single: 4 } );
    expect( received.map( info => [ info.code, info.feature, info.target, info.level, info.source ] ) ).toEqual( [
        [ "shader_error", "instanced merging", undefined, "warning", "rendering" ],
    ] );
    expect( received[0].message ).toContain( "link failed" );
} );


test( "mirrored and non-mirrored nodes with the same mesh and material form separate groups", () => {
    const { scene, viewer, stub } = createScene();
    const mesh = scene.createBoxMesh();
    const material = new PbrMaterial();
    [ 1, 1, -1, -1 ].forEach( ( sx, i ) => addBox( scene, mesh, material, [ 0, 0, -1 - i ], { scale: [ sx, 1, 1 ] } ) );
    const stage = createStage( viewer );
    stub.reset();

    const encoded = drawFrame( scene, viewer, stage );

    expect( encodedCounts( encoded ) ).toEqual( { instanced: [ 2, 2 ], single: 0 } );
    // 鏡像の群だけ巻き順を反転したレンダーステートで積む
    expect( encoded.map( e => e.renderable.mirrored ) ).toEqual( [ false, true ] );
    expect( encoded[1].option.render_state.front_face ).not.toBe( encoded[0].option.render_state.front_face );
} );


test( "a mirrored node is not merged with a non-mirrored node even where their group keys meet in the table", () => {
    const { scene, viewer, stub } = createScene();
    const material = new PbrMaterial();
    // 鍵は巻き順の 1 bit だけ違うので、表の隣り合う番地に入る。メッシュを多く並べて、番地を探し進めた先が
    // 巻き順だけ違う相手の群になる組を作る (群の見分けは sameGroup の巻き順の比較だけになる)
    for ( let i = 0; i < 64; ++i ) {
        const mesh = scene.createBoxMesh();
        addBox( scene, mesh, material, [ 0, 0, -1 - 2 * i ] );
        addBox( scene, mesh, material, [ 0, 0, -2 - 2 * i ], { scale: [ -1, 1, 1 ] } );
    }
    stub.reset();

    const encoded = drawFrame( scene, viewer, createStage( viewer ) );

    expect( encodedCounts( encoded ) ).toEqual( { instanced: [], single: 128 } );
} );


test( "a mirrored group uses a mirrored translation frame whose records compose to each world matrix", () => {
    const { scene, viewer, stub, images } = createScene();
    const mesh = scene.createBoxMesh();
    const material = new PbrMaterial();
    const half = Math.PI / 5;
    const nodes = [
        addBox( scene, mesh, material, [ 1, 0, -1 ], { scale: [ -1, 2, 1 ] } ),
        addBox( scene, mesh, material, [ 4, 2, -2 ], { scale: [ 1, -1, 3 ], quaternion: [ 0, 0, Math.sin( half ), Math.cos( half ) ] } ),
    ];
    stub.reset();

    const encoded = drawFrame( scene, viewer, createStage( viewer ) );
    const drawn = groupRecords( images, encoded );

    expect( encodedCounts( encoded ) ).toEqual( { instanced: [ 2 ], single: 0 } );
    const t0 = frameOf( nodes[0], true );
    nodes.forEach( ( node, i ) => {
        expectMatrixClose( GeoMath.mul_AA( t0, recordMatrix( drawn[0], i ), GeoMath.createMatrix() ), worldOf( node ) );
    } );
    // det T0 < 0 なので u_winding_sign は 1 つずつ描くときと同じ -1
    expect( encoded.map( e => e.uniform( "u_obj_to_gocs" ) ) ).toEqual( [ Array.from( Float32Array.from( t0 ) ) ] );
    expect( encoded.map( e => e.uniform( "u_winding_sign" ) ) ).toEqual( [ [ -1 ] ] );
} );


test( "a node with a zero scale is merged with its own 3×3 in the record", () => {
    const { scene, viewer, stub, images } = createScene();
    const mesh = scene.createBoxMesh();
    const material = new PbrMaterial();
    const nodes = [ addBox( scene, mesh, material, [ 0, 0, -1 ], { scale: [ 1, 0, 1 ] } ), addBox( scene, mesh, material, [ 2, 0, -2 ] ) ];
    stub.reset();

    const encoded = drawFrame( scene, viewer, createStage( viewer ) );
    const drawn = groupRecords( images, encoded );

    expect( encodedCounts( encoded ) ).toEqual( { instanced: [ 2 ], single: 0 } );
    const t0 = frameOf( nodes[0] );
    nodes.forEach( ( node, i ) => {
        expectMatrixClose( GeoMath.mul_AA( t0, recordMatrix( drawn[0], i ), GeoMath.createMatrix() ), worldOf( node ) );
    } );
} );


test( "the pick (RID) pass draws every node by itself with its own rid", () => {
    const { scene, viewer, stub } = createScene();
    const mesh = scene.createBoxMesh();
    const material = new PbrMaterial();
    const nodes = [ 0, 1, 2, 3, 4 ].map( i => addBox( scene, mesh, material, [ i, 0, -1 - i ] ) );
    drawFrame( scene, viewer, createStage( viewer ) );
    const stage = createStage( viewer, "RID" );
    stub.reset();

    const encoded = drawFrame( scene, viewer, stage );

    expect( encodedCounts( encoded ) ).toEqual( { instanced: [], single: 5 } );
    expect( [ ...stage.pushed ].sort( ( p, q ) => nodes.indexOf( p ) - nodes.indexOf( q ) ) ).toEqual( nodes );
    const rids = encoded.map( e => e.uniform( "u_rid" ).join( "," ) );
    expect( rids.length ).toBe( 5 );
    expect( new Set( rids ).size ).toBe( 5 );
} );


test( "the instance records grow past the initial capacity", () => {
    const { scene, viewer, stub, images } = createScene();
    const mesh = scene.createBoxMesh();
    const material = new PbrMaterial();
    const count = 300;
    const nodes = [];
    for ( let i = 0; i < count; ++i ) nodes.push( addBox( scene, mesh, material, [ i % 17, Math.floor( i / 17 ), -1 - i ] ) );
    stub.reset();

    const encoded = drawFrame( scene, viewer, createStage( viewer ) );
    const drawn = groupRecords( images, encoded );

    expect( encodedCounts( encoded ) ).toEqual( { instanced: [ count ], single: 0 } );
    expect( scene.renderable_merger._buffer.capacity ).toBeGreaterThanOrEqual( count );
    const floats = drawn[0];
    expectMatrixClose( GeoMath.mul_AA( frameOf( nodes[0] ), recordMatrix( floats, count - 1 ), GeoMath.createMatrix() ), worldOf( nodes[count - 1] ) );
} );


test( "growing the records on a later frame keeps the groups already written in the pass", () => {
    const { scene, viewer, stub, images } = createScene();
    const mesh = scene.createBoxMesh();
    const a = new PbrMaterial(), b = new PbrMaterial();
    addBox( scene, mesh, a, [ 0, 0, -0.5 ] );
    addBox( scene, mesh, a, [ 1, 0, -0.6 ] );
    drawFrame( scene, viewer, createStage( viewer ) );
    expect( scene.renderable_merger._buffer._glenv ).not.toBe( null );

    // 群 A (近い 200 個) を書いた後で群 B が初めの大きさ 256 を超える
    const nodes = { a: [], b: [] };
    for ( let i = 0; i < 400; ++i ) {
        const group = i < 200 ? "a" : "b";
        nodes[group].push( addBox( scene, mesh, group === "a" ? a : b, [ i % 13, Math.floor( i / 13 ) * 0.5, -1 - i ], { scale: [ 1, 1 + ( i % 3 ), 1 ] } ) );
    }
    stub.reset();
    const encoded = drawFrame( scene, viewer, createStage( viewer ) );
    const drawn = groupRecords( images, encoded );

    expect( encodedCounts( encoded ) ).toEqual( { instanced: [ 202, 200 ], single: 0 } );
    const first = scene.node_renderables[0].node;
    [ [ first, ...scene.node_renderables.slice( 1, 2 ).map( r => r.node ), ...nodes.a ], nodes.b ].forEach( ( members, g ) => {
        const w0 = frameOf( members[0] );
        [ 0, 1, members.length - 1 ].forEach( i => {
            expectMatrixClose( GeoMath.mul_AA( w0, recordMatrix( drawn[g], i ), GeoMath.createMatrix() ), worldOf( members[i] ) );
        } );
    } );
} );


test( "each opaque pass of a frame uploads its own records", () => {
    const { scene, viewer, stub, images } = createScene();
    const mesh = scene.createBoxMesh();
    const material = new PbrMaterial();
    const near = addBox( scene, mesh, material, [ 0, 0, -1 ] );
    const far = addBox( scene, mesh, material, [ 5, 0, -2 ] );
    const stage = createStage( viewer );
    scene.updateNodeFrame( stage );
    const op = [];
    scene._classify_renderables( stage, op, [], [] );
    stub.reset();

    // 同じフレームの 2 回目のパス (水面の鏡像など) が別の順に並べると、そのパスの並びでレコードを流し直す (座標系は同じ)
    scene._draw_opaque_renderables( stage, op, true );
    const first = groupRecords( images, stage.encoded )[0];
    op.find( r => r.node === far ).sort_z = 10;
    scene._draw_opaque_renderables( stage, op, true );
    const second = groupRecords( images, stage.encoded )[1];

    expect( encodedCounts( stage.encoded ) ).toEqual( { instanced: [ 2, 2 ], single: 0 } );
    const t0 = frameOf( near );
    expectMatrixClose( GeoMath.mul_AA( t0, recordMatrix( first, 1 ), GeoMath.createMatrix() ), worldOf( far ) );
    expectMatrixClose( GeoMath.mul_AA( t0, recordMatrix( second, 1 ), GeoMath.createMatrix() ), worldOf( near ) );
} );


// --- 影の深度のパス -------------------------------------------------------

// カスケード 1 は x ∈ [20, 40] の箱。カスケード 0 (x, y ∈ [-10, 10]) と重ならない
const CASCADE_1 = lightBox( 20, 40, -10, 10, 40, -5 );
const CASCADES = [ CASCADE_0, CASCADE_1, EMPTY_CASCADE, EMPTY_CASCADE ];


/** 影を描く Scene と、その影の深度のパスだけを持つ Viewer のスタブ */
function createShadowScene()
{
    const env = createScene();
    env.viewer.computeShadowCascadeViewProjs = dst => {
        CASCADES.forEach( ( m, i ) => dst.set( m, i * 16 ) );
        return true;
    };
    const shadow = Object.create( Viewer.prototype );
    shadow._node_visibility = true;
    shadow._scene = env.scene;
    shadow._glenv = env.scene.glenv;
    shadow._shadow_depth_materials = new Map();
    shadow._shadow_depth_of = new Map();
    return { ...env, shadow, ...createShadowStage() };
}


// どのカスケードも同じ座標系 (5 つの箱が入るセルの中心)
test( "the shadow pass merges, per cascade, only the nodes in that cascade and records light_vp times the cell centre translation", () => {
    const { scene, viewer, stub, images, shadow, stage, encoded, setCascade } = createShadowScene();
    const mesh = scene.createBoxMesh();
    const material = new PbrMaterial();
    // 並びは cascade 1, 0, 1, 0, 0。どれも主カメラの視体積 (全空間) に入る
    const positions = [ [ 30, 0, 0 ], [ 0, 0, 0 ], [ 25, 2, 0 ], [ 3, 3, 0 ], [ 4, 7, 0 ] ];
    const nodes = positions.map( p => addBox( scene, mesh, material, p ) );
    ++viewer.frame_number;
    scene.updateNodeFrame( createStage( viewer ) );
    expect( scene.node_renderables.map( r => r.view_mask & ~1 ) ).toEqual( [ 0b100, 0b10, 0b100, 0b10, 0b10 ] );
    stub.reset();

    const counters = { culled: 0 };
    const draws = [];
    const groups = [];
    const records = [];
    CASCADES.forEach( ( light_vp, c ) => {
        const before = encoded.length;
        setCascade( light_vp );
        draws.push( shadow._encodeNodeShadowCasters( stage, c, counters ) );
        const list = encoded.slice( before );
        groups.push( list.map( e => e.uniform( "u_obj_to_clip" ) ) );
        // 群の頂点バッファはカスケードごとに流し直すので、積んだ時点で読む
        records.push( list.map( e => encodedRecords( images, e ) ) );
    } );

    expect( draws ).toEqual( [ 1, 1, 0, 0 ] );
    expect( encodedCounts( encoded ) ).toEqual( { instanced: [ 3, 2 ], single: 0 } );
    expect( stub.of( "drawElementsInstanced" ).length + stub.of( "drawElements" ).length ).toBe( 0 );
    const t0 = frameOf( nodes[0] );
    expect( groups[0] ).toEqual( [ GeoMath.mul_AA( CASCADE_0, t0, GeoMath.createMatrix() ) ].map( m => Array.from( Float32Array.from( m ) ) ) );
    expect( groups[1] ).toEqual( [ GeoMath.mul_AA( CASCADE_1, t0, GeoMath.createMatrix() ) ].map( m => Array.from( Float32Array.from( m ) ) ) );
    // カスケードごとに流し直す。カスケード 0 は nodes 1, 3, 4、カスケード 1 は nodes 0, 2
    [ [ 1, 3, 4 ], [ 0, 2 ] ].forEach( ( members, c ) => {
        const w0 = t0;
        members.forEach( ( k, i ) => {
            expectMatrixClose( GeoMath.mul_AA( w0, recordMatrix( records[c][0], i ), GeoMath.createMatrix() ), worldOf( nodes[k] ) );
        } );
    } );
    expect( counters.culled ).toBe( 5 * 4 - 5 );
} );


test( "the shadow pass leaves out a renderable that casts no shadow and encodes a lone member by itself", () => {
    const { scene, viewer, shadow, stage, encoded, setCascade } = createShadowScene();
    const mesh = scene.createBoxMesh();
    const material = new PbrMaterial();
    const nodes = [ [ 0, 0, 0 ], [ 2, 0, 0 ], [ 4, 0, 0 ] ].map( p => addBox( scene, mesh, material, p ) );
    // 収集し直すと、群に入れてよいものの数も数え直す
    const collect = () => {
        ++viewer.frame_number;
        scene.updateNodeFrame( createStage( viewer ) );
    };
    collect();
    nodes[1].setCastShadows( false );
    collect();
    setCascade( CASCADE_0 );

    expect( shadow._encodeNodeShadowCasters( stage, 0 ) ).toBe( 1 );
    expect( encodedCounts( encoded ) ).toEqual( { instanced: [ 2 ], single: 0 } );

    nodes[2].setCastShadows( false );
    collect();
    encoded.length = 0;
    expect( shadow._encodeNodeShadowCasters( stage, 0 ) ).toBe( 1 );
    expect( encodedCounts( encoded ) ).toEqual( { instanced: [], single: 1 } );
    expect( encoded[0].renderable.node ).toBe( nodes[0] );
} );


test( "the shadow pass encodes translucent and transmissive nodes one by one", () => {
    const { scene, viewer, shadow, stage, encoded, setCascade } = createShadowScene();
    const mesh = scene.createBoxMesh();
    const translucent = new PbrMaterial( { alpha_mode: PbrMaterial.AlphaMode.BLEND } );
    const transmissive = new PbrMaterial( { transmission: 1 } );
    [ translucent, translucent, transmissive, transmissive ].forEach( ( material, i ) => addBox( scene, mesh, material, [ 2 * i, 0, 0 ] ) );
    ++viewer.frame_number;
    scene.updateNodeFrame( createStage( viewer ) );
    expect( scene.node_renderables.map( r => [ r.blend, r.transmission ] ) ).toEqual( [ [ true, false ], [ true, false ], [ false, true ], [ false, true ] ] );
    setCascade( CASCADE_0 );

    expect( shadow._encodeNodeShadowCasters( stage, 0 ) ).toBe( 4 );
    expect( encodedCounts( encoded ) ).toEqual( { instanced: [], single: 4 } );
} );


test( "two merged groups in one cascade are encoded with their own records", () => {
    const { scene, viewer, images, shadow, stage, encoded, setCascade } = createShadowScene();
    const mesh = scene.createBoxMesh();
    const a = new PbrMaterial(), b = new PbrMaterial();
    // 群ごとの相対の変換が同じにならない置き方
    const placed = [ [ a, [ 0, 0, 0 ] ], [ b, [ 5, 1, 0 ] ], [ a, [ 1, 3, 1 ] ], [ b, [ 2, 4, 2 ] ] ];
    const nodes = placed.map( ( [ material, p ], i ) => addBox( scene, mesh, material, p, { scale: [ 1, 1 + i, 1 ] } ) );
    ++viewer.frame_number;
    scene.updateNodeFrame( createStage( viewer ) );
    setCascade( CASCADE_0 );

    expect( shadow._encodeNodeShadowCasters( stage, 0 ) ).toBe( 2 );

    expect( encodedCounts( encoded ) ).toEqual( { instanced: [ 2, 2 ], single: 0 } );
    const records = encoded.map( e => encodedRecords( images, e ) );
    [ [ nodes[0], nodes[2] ], [ nodes[1], nodes[3] ] ].forEach( ( group, g ) => {
        const w0 = frameOf( group[0] );
        group.forEach( ( node, i ) => {
            expectMatrixClose( GeoMath.mul_AA( w0, recordMatrix( records[g], i ), GeoMath.createMatrix() ), worldOf( node ) );
        } );
    } );
} );


// 主描画に出ないノードの群のインスタンシング variant は、影のパスで初めて作る
test( "a group whose instancing variant is first built in the shadow pass is encoded with its depth variant", () => {
    const { scene, viewer, shadow, stage, encoded, setCascade } = createShadowScene();
    // z < 10 は主カメラの外 (カスケード 0 の中)
    viewer.camera.volume_planes = [ [ 0, 0, 1, -10 ] ];
    const mesh = scene.createBoxMesh();
    const material = new PbrMaterial();
    addBox( scene, mesh, material, [ 0, 0, 2 ] );
    addBox( scene, mesh, material, [ 3, 0, 2 ] );
    // 木の順で群の後ろに、フックの無いインスタンス描画 (主描画の variant は群と違い、深度 variant は群と同じ)
    const instanced = singlePartNode( scene, 3, { material: new PbrMaterial( { alpha_mode: PbrMaterial.AlphaMode.MASK } ) } );
    [ 0, 1, 2 ].forEach( i => {
        const m = GeoMath.setIdentity( GeoMath.createMatrix() );
        m[12] = -3 * i; m[14] = 2;
        instanced.setInstanceTransform( i, m );
    } );
    instanced.setCount( 3 );
    scene.addNode( instanced );
    ++viewer.frame_number;
    scene.updateNodeFrame( createStage( viewer ) );
    expect( scene.node_renderables.map( r => r.view_mask & 0b11 ) ).toEqual( [ 0b10, 0b10, 0b10 ] );
    setCascade( CASCADE_0 );
    const intern = jest.spyOn( ModelMaterial, "internVariant" );

    expect( shadow._encodeNodeShadowCasters( stage, 0 ) ).toBe( 2 );

    // 群のインスタンシング variant はこのパスで初めて作った
    expect( intern.mock.calls.filter( c => c[1].has_instancing ).length ).toBe( 1 );
    const group = scene.renderable_merger._out.find( r => r.instance_count === 2 );
    const at = encoded.findIndex( e => e.instances?.count === 2 );
    expect( at ).toBeGreaterThanOrEqual( 0 );
    expect( encoded[at].renderable ).toBe( group );
    expect( encoded[at].material ).toBe( shadow._getShadowDepthMaterial( group ) );
    expect( encoded[at].uniform( "u_obj_to_clip" ) ).toEqual( Array.from( Float32Array.from( GeoMath.mul_AA( CASCADE_0, group.world_matrix, GeoMath.createMatrix() ) ) ) );
} );


test( "a pooled group renderable left unused by a pass drops the nodes it pointed to", () => {
    const { scene, viewer } = createScene();
    const mesh = scene.createBoxMesh();
    const a = new PbrMaterial(), b = new PbrMaterial();
    const nodes = [ a, a, b, b ].map( ( material, i ) => addBox( scene, mesh, material, [ i, 0, -1 - i ] ) );
    drawFrame( scene, viewer, createStage( viewer ) );
    const pool = scene.renderable_merger._groups;
    expect( pool.map( g => g.node ) ).toEqual( [ nodes[0], nodes[2] ] );

    nodes[3].setMaterial( a );
    nodes[2].setMaterial( a );
    drawFrame( scene, viewer, createStage( viewer ) );

    expect( pool[0].node ).toBe( nodes[0] );
    expect( [ pool[1].node, pool[1].mesh, pool[1].material, pool[1].model_material ] ).toEqual( [ null, null, null, null ] );
} );


// --- 群の座標系はセルの中心 -------------------------------------------------

/** instanced draw ごとのレコード (先頭 12 要素の並びの文字列) */
function recordStrings( drawn )
{
    const out = [];
    for ( const floats of drawn ) {
        for ( let i = 0; i < floats.length / 16; ++i ) out.push( Array.from( floats.subarray( 16 * i, 16 * i + 12 ) ).join( "," ) );
    }
    return out;
}


test( "nodes 5 km apart with the same mesh and material form one group per cell, each anchored to its cell centre", () => {
    const { scene, viewer, stub, images } = createScene();
    const mesh = scene.createBoxMesh();
    const material = new PbrMaterial();
    // x = 10, 12 はセル 0、x = 5010, 5012 はセル 2
    const nodes = [ [ 5010, 0, -1 ], [ 10, 0, -2 ], [ 5012, 0, -3 ], [ 12, 0, -4 ] ].map( p => addBox( scene, mesh, material, p ) );
    stub.reset();

    const encoded = drawFrame( scene, viewer, createStage( viewer ) );
    const drawn = groupRecords( images, encoded );

    expect( encodedCounts( encoded ) ).toEqual( { instanced: [ 2, 2 ], single: 0 } );
    const frames = [ frameOf( nodes[1] ), frameOf( nodes[0] ) ];
    expect( frames[0][12] ).toBe( 1024 );
    expect( frames[1][12] ).toBe( 5120 );
    expect( encoded.map( e => e.uniform( "u_obj_to_gocs" ) ) ).toEqual( frames.map( f => Array.from( Float32Array.from( f ) ) ) );
    [ [ nodes[1], nodes[3] ], [ nodes[0], nodes[2] ] ].forEach( ( members, g ) => {
        members.forEach( ( node, i ) => {
            expectMatrixClose( GeoMath.mul_AA( frames[g], recordMatrix( drawn[g], i ), GeoMath.createMatrix() ), worldOf( node ) );
        } );
    } );
} );


test( "a node 50 km from the others is recorded within 1800 m of its own cell centre", () => {
    const { scene, viewer, stub, images } = createScene();
    const mesh = scene.createBoxMesh();
    const material = new PbrMaterial();
    [ [ 3, 1, -1 ], [ 50003, 1, -2 ], [ 4, 2, -3 ], [ 50004, 2, -4 ] ].forEach( p => addBox( scene, mesh, material, p ) );
    stub.reset();

    const encoded = drawFrame( scene, viewer, createStage( viewer ) );
    const drawn = groupRecords( images, encoded );

    expect( encodedCounts( encoded ) ).toEqual( { instanced: [ 2, 2 ], single: 0 } );
    for ( const floats of drawn ) {
        for ( let i = 0; i < floats.length / 16; ++i ) {
            const m = recordMatrix( floats, i );
            expect( Math.hypot( m[12], m[13], m[14] ) ).toBeLessThan( 1800 );
        }
    }
} );


// 群の座標系はノード自身の位置だけで決まるので、ほかのメンバーが描かれなくても、LodNode が別のレベルを選んでも、見えるメンバーのレコードは変わらない
test( "the visible members' records stay byte-identical whether another member of the group is culled, hidden or at another LodNode level", () => {
    const { scene, viewer, stub, images } = createScene();
    // x <= 100 が主カメラの視体積。LodNode の画面誤差は近面距離を読む
    viewer.camera.volume_planes = [ [ -1, 0, 0, 100 ] ];
    viewer.camera.near = 1;
    const mesh = scene.createBoxMesh();
    const material = new PbrMaterial();
    const half = Math.PI / 9;
    [ [ 1, 2, -2 ], [ 3, 1, -3 ], [ 5, 4, -4 ] ].forEach( ( p, i ) => addBox( scene, mesh, material, p, { scale: [ 1, 1 + i, 1 ], quaternion: [ 0, 0, Math.sin( half * i ), Math.cos( half * i ) ] } ) );
    const frame = () => {
        stub.reset();
        return recordStrings( groupRecords( images, drawFrame( scene, viewer, createStage( viewer ) ) ) );
    };
    const base = frame();
    expect( base.length ).toBe( 3 );
    const keeps = records => { for ( const record of base ) expect( records ).toContain( record ); };

    // 同じセルで視体積の外 (最も近い)。カリングを止めると描く
    const culled = addBox( scene, mesh, material, [ 500, 0, -0.2 ] );
    expect( frame() ).toEqual( base );
    scene.setCulling( false );
    const unculled = frame();
    expect( unculled.length ).toBe( 4 );
    keeps( unculled );
    scene.setCulling( true );

    culled.setVisible( false );
    const hidden = addBox( scene, mesh, material, [ 50, 0, -0.3 ] );
    hidden.setVisible( false );
    expect( frame() ).toEqual( base );

    // 最も近い LodNode の 2 つのレベルは位置が違う箱 (同じメッシュ・マテリアル)
    const lod = new LodNode();
    lod.setLocalPosition( [ 60, 0, -0.1 ] );
    const fine = new MeshNode( mesh, material );
    const coarse = new MeshNode( mesh, material );
    coarse.setLocalPosition( [ 7, 3, 0 ] );
    lod.addLevel( fine, 0 );
    lod.addLevel( coarse, 0.01 );
    scene.addNode( lod );
    const selected = () => scene.node_renderables.filter( r => r.node === fine || r.node === coarse ).map( r => r.node );
    const at_coarse = frame();
    expect( selected() ).toEqual( [ coarse ] );
    scene.setLodFactor( 1e-6 );
    const at_fine = frame();
    expect( selected() ).toEqual( [ fine ] );
    expect( [ at_coarse.length, at_fine.length ] ).toEqual( [ 4, 4 ] );
    keeps( at_coarse );
    keeps( at_fine );
} );


test( "a node with a non-finite world matrix is drawn by itself and the rest of its group still merges", () => {
    const { scene, viewer, stub } = createScene();
    const mesh = scene.createBoxMesh();
    const material = new PbrMaterial();
    for ( let i = 0; i < 20; ++i ) {
        if ( i !== 7 ) {
            addBox( scene, mesh, material, [ i % 5, 1, -1 - i ] );
            continue;
        }
        // 局所の値はどれも有限でも、親の倍率との積で world 行列が無限大に溢れる
        const box = addBox( scene, mesh, material, [ 0, 0, 0 ], { scale: [ 1e300, 1e300, 1e300 ] } );
        const parent = new Node();
        parent.setLocalPosition( [ 2, 1, -1 - i ] );
        parent.setLocalScale( [ 1e300, 1e300, 1e300 ] );
        scene.addNode( parent );
        parent.addChild( box );
    }
    stub.reset();

    const counts = encodedCounts( drawFrame( scene, viewer, createStage( viewer ) ) );

    // world 行列が無限大の箱は奥行きの整列でも位置が決まらないので並びを分けることがあるが、ほかの 19 個はすべてまとめて描く
    expect( counts.instanced.reduce( ( n, c ) => n + c, 0 ) ).toBe( 19 );
    expect( counts.single ).toBeLessThanOrEqual( 1 );
} );


// 1 つずつ描くときとインスタンス描画とでは丸めが違うので、描き方は今の収集の全体での数で決め、カリングで変えない
test( "a lone visible member whose group has another member in the collection, culled, is drawn instanced", () => {
    const { scene, viewer, stub, images } = createScene();
    // x <= 100 が主カメラの視体積
    viewer.camera.volume_planes = [ [ -1, 0, 0, 100 ] ];
    const mesh = scene.createBoxMesh();
    const material = new PbrMaterial();
    const visible = addBox( scene, mesh, material, [ 5, 2, -2 ], { scale: [ 1, 2, 1 ] } );
    addBox( scene, mesh, material, [ 500, 0, -3 ] );
    stub.reset();

    const encoded = drawFrame( scene, viewer, createStage( viewer ) );
    const drawn = groupRecords( images, encoded );

    expect( encodedCounts( encoded ) ).toEqual( { instanced: [ 1 ], single: 0 } );
    const expected = worldOf( visible );
    const t0 = frameOf( visible );
    [ 12, 13, 14 ].forEach( k => { expected[k] -= t0[k]; } );
    expect( Array.from( recordMatrix( drawn[0], 0 ) ) ).toEqual( Array.from( Float32Array.from( expected ) ) );
} );


test( "a lone member with no other member of its group in the collection is drawn without instancing", () => {
    const { scene, viewer, stub } = createScene();
    viewer.camera.volume_planes = [ [ -1, 0, 0, 100 ] ];
    const mesh = scene.createBoxMesh();
    addBox( scene, mesh, new PbrMaterial(), [ 5, 2, -2 ] );
    // 同じメッシュ・マテリアルでも別のセル (x = 5000) は別の群
    const material = new PbrMaterial();
    addBox( scene, mesh, material, [ 6, 2, -3 ] );
    addBox( scene, mesh, material, [ 5000, 0, -3 ] );
    stub.reset();

    const encoded = drawFrame( scene, viewer, createStage( viewer ) );

    expect( encodedCounts( encoded ) ).toEqual( { instanced: [], single: 2 } );
} );


test( "mesh nodes with the same non-default light receive mask are still merged", () => {
    const { scene, viewer, stub } = createScene();
    const mesh = scene.createBoxMesh();
    const material = new PbrMaterial();
    addBox( scene, mesh, material, [ 0, 0, -1 ] ).setLightReceiveMask( 0b10 );
    addBox( scene, mesh, material, [ 0, 0, -2 ] ).setLightReceiveMask( 0b10 );
    stub.reset();

    const encoded = drawFrame( scene, viewer, createStage( viewer ) );

    expect( encodedCounts( encoded ) ).toEqual( { instanced: [ 2 ], single: 0 } );
} );


test.each( [
    [ "MeshNode", ( scene ) => new MeshNode( scene.createBoxMesh(), new PbrMaterial() ) ],
    [ "InstancedMeshNode", ( scene ) => singlePartNode( scene, 1 ) ],
] )( "a %s receives every light channel by default and stores the mask as unsigned", ( _label, create ) => {
    const { scene } = createScene();
    const node = create( scene );

    expect( node.light_receive_mask ).toBe( 0xFFFFFFFF );
    node.setLightReceiveMask( -2 );
    expect( node.light_receive_mask ).toBe( 0xFFFFFFFE );
} );
