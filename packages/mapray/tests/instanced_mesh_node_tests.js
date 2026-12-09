// InstancedMeshNode のユニットテスト。
//
// count / capacity のガード、16 要素行列から 3×4 行への変換、色の量子化、
// Renderable の収集 (count 0 は描かないが子は集める)、群境界球、インスタンス単位のカリング、
// 同じフレームのやり直し、variant の解決、ピック位置からのインスタンス絞り込みを固定する。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import GeoMath from "../dist/es/GeoMath";
import Scene from "../dist/es/Scene";
import Node from "../dist/es/Node";
import MeshNode from "../dist/es/MeshNode";
import InstancedMeshNode from "../dist/es/InstancedMeshNode";
import PbrMaterial from "../dist/es/PbrMaterial";
import MaterialHook from "../dist/es/MaterialHook";
import Viewer from "../dist/es/Viewer";
import { CASCADE_0, EMPTY_CASCADE } from "./helpers/cascade";
import { singlePartNode } from "./helpers/instanced";
import { createShadowStage } from "./helpers/shadow_stage";
import { drawCollected } from "./helpers/hook_draws";
import FrameTextures from "../dist/es/FrameTextures";
import { withLogger, collectLogs } from "./helpers/logs";


// --- ヘルパー ---------------------------------------------------------

/** Scene の構築に必要な分だけの viewer / glenv モックで実 Scene を作る */
function createScene()
{
    const stub = createGLStub();
    const viewer = withLogger( {
        canvas_element: { width: 4, height: 4 },
        // updateNodeFrame は主カメラの姿勢と視体積 (と影のカスケード) から判定のビューを作る
        camera: {
            canvas_size: { width: 4, height: 4 },
            getFocalLength: () => 4,
            view_to_gocs: GeoMath.setIdentity( GeoMath.createMatrix() ),
            volume_planes: [],
            createRenderInfo() { return { volume_planes: this.volume_planes }; },
        },
        computeShadowCascadeViewProjs: () => false,
        frame_number: 1,
        getElevation: () => 0,
        getVisibility: () => true,
    } );
    const scene = new Scene( viewer, createGLEnvStub( stub ) );
    return { scene, viewer, stub };
}


/**
 * `updateNodeFrame` と描画リストの構築に必要な RenderStage のモック。
 * `encode` を指定すると、実際の RenderStage が Renderable の描画を記録し、`encoded` から確認できる。
 */
function createStage( viewer, { target = "SCENE", planes = [], encode = false } = {} )
{
    const stage = {
        viewer,
        getRenderTarget: () => target,
        getVolumePlanes: () => planes,
        gocs_to_view: GeoMath.setIdentity( GeoMath.createMatrix() ),
        _view_to_clip: GeoMath.setIdentity( GeoMath.createMatrix() ),
        view_to_gocs: GeoMath.setIdentity( GeoMath.createMatrix() ),
        onPushPrimitive( primitive, pick_object ) {
            primitive.rid = this.pushed.length;
            this.pushed.push( pick_object );
        },
        pushed: [],
    };
    if ( encode ) {
        Object.assign( stage, {
            gocs_to_clip: GeoMath.setIdentity( GeoMath.createMatrix() ),
            getTranslucentAlpha: () => 1,
            getTranslucentMode: () => false,
            punctual_grid: null,
            frame_textures: new FrameTextures(),
            display_to_scene: 1,
            // マテリアルはディスクリプタを取得するときのキーにしか使わない
            render_pass: {},
        } );
        stage.encoded = createShadowStage( undefined, stage ).encoded;
    }
    // SCENE のステージは主カメラで描く。updateNodeFrame は主カメラ (viewer.camera) から判定する
    if ( target === "SCENE" ) {
        viewer.camera.volume_planes = planes;
        viewer.camera.view_to_gocs = stage.view_to_gocs;
    }
    return stage;
}


function createInstancedNode( scene, capacity = 8 )
{
    return singlePartNode( scene, capacity );
}


/** singlePartNode に名前付き属性 attributes を宣言したもの (part は部品の残りのフィールド) */
function singlePartNodeWith( scene, capacity, attributes, part = {} )
{
    return new InstancedMeshNode( capacity, { attributes, levels: [ { geometric_error: 0,
        parts: [ { mesh: scene.createBoxMesh(), material: new PbrMaterial(), ...part } ] } ] } );
}


/** 部品 parts (mesh / material 以外の既定は単位箱と新しいマテリアル) を持つレベル 1 つの群 */
function partsNode( scene, capacity, parts )
{
    return new InstancedMeshNode( capacity, { levels: [ { geometric_error: 0,
        parts: parts.map( part => ( { mesh: scene.createBoxMesh(), material: new PbrMaterial(), ...part } ) ) } ] } );
}


/** 群のただ 1 つのレベルを、部品の mesh を差し替えたレベルで登録し直す */
function replaceMesh( node, mesh )
{
    const [ level ] = node.levels;
    node.removeLevel( 0 );
    node.addLevel( { geometric_error: level.geometric_error, parts: level.parts.map( part => ( { ...part, mesh } ) ) } );
}


function translation( x, y, z, scale = 1 )
{
    const m = GeoMath.setIdentity( GeoMath.createMatrix() );
    m[0] = m[5] = m[10] = scale;
    m[12] = x; m[13] = y; m[14] = z;
    return m;
}


/** 主描画のエンコーダと同じく、Renderable のレベルの頂点バッファのバインドを取る (マスタ VBO を初めて使うときの転送はここで起きる) */
function bindInstances( renderable )
{
    return { ...renderable.instance_buffer.vertexBinding( renderable.instance_bucket ) };
}


/** viewer に影を描かせる (ビュー 1 から 4 がカスケード) */
function castShadows( viewer )
{
    viewer.computeShadowCascadeViewProjs = ( dst ) => {
        for ( let i = 0; i < 4; ++i ) {
            dst.set( i === 0 ? CASCADE_0 : EMPTY_CASCADE, i * 16 );
        }
        return true;
    };
}


/** レベル bucket に詰めたレコードの z 平行移動を詰めた順に読む (count 個) */
function packedZs( buffer, bucket, count )
{
    const f = new Float32Array( buffer._packed_u32.buffer );
    const offset = buffer._bucket_offsets[bucket];
    const zs = [];
    for ( let i = 0; i < count; ++i ) {
        zs.push( f[( offset + i ) * buffer.float_stride + 11] );
    }
    return zs;
}


// --- capacity / count ---------------------------------------------------

test( "capacity must be a positive integer and count starts at zero", () => {
    expect( () => new InstancedMeshNode( 0 ) ).toThrow( RangeError );
    expect( () => new InstancedMeshNode( -1 ) ).toThrow( RangeError );
    expect( () => new InstancedMeshNode( 2.5 ) ).toThrow( "capacity" );

    const node = new InstancedMeshNode( 3 );
    expect( node.capacity ).toBe( 3 );
    expect( node.count ).toBe( 0 );
    expect( node.levels ).toEqual( [] );
    expect( node.hysteresis ).toBe( 0.1 );
    expect( node ).toBeInstanceOf( Node );
    expect( node ).not.toBeInstanceOf( MeshNode );
} );


test( "setCount accepts integers in [0, capacity] and rejects the rest", () => {
    const { scene } = createScene();
    const node = createInstancedNode( scene, 3 );

    node.setCount( 3 );
    expect( node.count ).toBe( 3 );
    node.setCount( 0 );
    expect( node.count ).toBe( 0 );

    expect( () => node.setCount( 4 ) ).toThrow( RangeError );
    expect( () => node.setCount( -1 ) ).toThrow( RangeError );
    expect( () => node.setCount( 1.5 ) ).toThrow( RangeError );
    expect( node.count ).toBe( 0 );
} );


test( "instance values may be written beyond count as long as they fit the capacity", () => {
    const { scene } = createScene();
    const node = createInstancedNode( scene, 4 );

    expect( () => node.setInstanceTransform( 3, translation( 1, 2, 3 ) ) ).not.toThrow();
    expect( () => node.setInstanceTransform( 4, translation( 1, 2, 3 ) ) ).toThrow( RangeError );
    expect( () => node.setInstanceTransforms( 2, new Float32Array( 48 ) ) ).toThrow( RangeError );
    expect( () => node.setInstanceColor( 4, [1, 1, 1, 1] ) ).toThrow( RangeError );
    expect( () => node.setInstanceColors( 0, new Float32Array( 20 ) ) ).toThrow( RangeError );
    expect( () => node.setCapacity( 0 ) ).toThrow( RangeError );

    const attributed = singlePartNodeWith( scene, 4, [ { name: "value", size: 4 } ] );
    expect( () => attributed.setInstanceAttribute( "value", -1, [0, 0, 0, 0] ) ).toThrow( RangeError );
    expect( () => attributed.setInstanceAttributes( "value", 1, new Float32Array( 12 ) ) ).not.toThrow();
    expect( () => attributed.setInstanceAttributes( "value", 2, new Float32Array( 12 ) ) ).toThrow( RangeError );
} );


test( "the bulk setters write the same instance data from a plain array as from a typed array", () => {
    const { scene } = createScene();
    const transforms = [ ...translation( 1, 2, 3 ), ...translation( -4, 5, 6 ) ];
    const placements = [ 1, 2, 3, 0, 0, 0, 1, 2,  4, 5, 6, 0, 0, 0, 1, 1 ];
    const colors     = [ 0.5, 0.25, 1, 1,  1, 0, 0, 0.5 ];
    const flags      = [ 1, 0 ];
    const write = ( node, as_array ) => {
        node.setInstanceTransforms( 0, as_array( transforms, Float32Array ) );
        node.setInstanceColors( 0, as_array( colors, Float32Array ) );
        node.setInstanceVisibleFlags( 0, as_array( flags, Uint8Array ) );
        node.setInstancePlacements( 2, as_array( placements, Float32Array ) );
        node.setCount( 4 );
        node._instance_buffer.data;   // 配置を行列へ展開させる
        return node._instance_buffer;
    };
    const typed = write( createInstancedNode( scene, 4 ), ( values, Type ) => new Type( values ) );
    const plain = write( createInstancedNode( scene, 4 ), values => values );

    expect( Array.from( plain.data ) ).toEqual( Array.from( typed.data ) );
    expect( Array.from( plain._visible ) ).toEqual( Array.from( typed._visible ) );
    expect( Array.from( typed._visible.subarray( 0, 2 ) ) ).toEqual( [ 1, 0 ] );
} );


test( "a data length that is not a whole number of instances is an Error, not a RangeError", () => {
    const { scene } = createScene();
    const node = createInstancedNode( scene, 4 );

    expect( () => node.setInstanceTransforms( 0, new Float32Array( 20 ) ) ).toThrow( "multiple of 16" );
    expect( () => node.setInstanceTransforms( 0, new Float32Array( 20 ) ) ).not.toThrow( RangeError );
} );


// --- 値の格納 -------------------------------------------------------------

test( "setInstanceTransforms stores each 16 element matrix as three rows", () => {
    const { scene } = createScene();
    const node = createInstancedNode( scene, 4 );

    const transforms = new Float32Array( 32 );
    transforms.set( translation( 10, 20, 30 ), 0 );
    transforms.set( translation( -1, -2, -3, 2 ), 16 );
    node.setInstanceTransforms( 1, transforms );

    const f = node._instance_buffer.data;
    const stride = node._instance_buffer.float_stride;
    expect( Array.from( f.subarray( stride, stride + 12 ) ) )
        .toEqual( [1, 0, 0, 10,  0, 1, 0, 20,  0, 0, 1, 30] );
    expect( Array.from( f.subarray( 2 * stride, 2 * stride + 12 ) ) )
        .toEqual( [2, 0, 0, -1,  0, 2, 0, -2,  0, 0, 2, -3] );
} );


test( "instance colors are quantized to RGBA8 and float attributes kept as float after the 64 byte base", () => {
    const { scene } = createScene();
    const node = singlePartNodeWith( scene, 2, [ { name: "value", size: 4 } ] );

    node.setInstanceColor( 1, [0.5, 0.0, 1.0, 0.25] );
    const u8 = new Uint8Array( node._instance_buffer.data.buffer );
    const base = node._instance_buffer.byte_stride + 48;
    expect( Array.from( u8.subarray( base, base + 4 ) ) ).toEqual( [128, 0, 255, 64] );

    node.setInstanceAttribute( "value", 1, [1.5, -2, 3, 4] );
    const f = node._instance_buffer.data;
    const vbase = node._instance_buffer.float_stride + 16;
    expect( Array.from( f.subarray( vbase, vbase + 4 ) ) ).toEqual( [1.5, -2, 3, 4] );
} );


// --- 名前付き属性 -------------------------------------------------------

test( "attribute declarations are validated at construction", () => {
    const { scene } = createScene();
    const make = attributes => () => singlePartNodeWith( scene, 2, attributes );
    for ( const name of [ "Value", "9a", "a b", "a__b", "a_", "color", "transform", "screen_error", "lod_blend", "level" ] ) {
        expect( make( [ { name, size: 1 } ] ) ).toThrow( /attribute name/ );
    }
    expect( make( [ { name: "a1_b2_c", size: 1 } ] ) ).not.toThrow();
    expect( make( [ { name: "a", size: 1 }, { name: "a", size: 2 } ] ) ).toThrow( /declared twice/ );
    for ( const size of [ 0, 5, 2.5 ] ) {
        expect( make( [ { name: "a", size } ] ) ).toThrow( /1 to 4 components/ );
    }
    expect( make( [ { name: "a", size: 1, type: "half" } ] ) ).toThrow( /unknown type/ );
    expect( make( [ { name: "a", size: 2, default: [ 1 ] } ] ) ).toThrow( /default/ );
    // 値は検査しない (数値の値域は入力として受け付ける)
    expect( make( [ { name: "a", size: 1, default: [ NaN ] } ] ) ).not.toThrow();
    expect( make( [ { name: "a", size: 2, default: [ Infinity, -1e40 ] } ] ) ).not.toThrow();
    expect( make( [ { name: "a", size: 4 }, { name: "b", size: 4 }, { name: "c", size: 1 } ] ) ).toThrow( /more than 2 slots/ );
    expect( make( [ { name: "a", size: 4 }, { name: "b", size: 4 } ] ) ).not.toThrow();
} );


test( "attributes reads back a frozen copy of the declarations with the type and default filled in", () => {
    const { scene } = createScene();
    const declared = [ { name: "speed", size: 1 }, { name: "tint", size: 3, type: InstancedMeshNode.AttributeType.UNORM8, default: [ 1, 0.5, 0 ] } ];
    const node = singlePartNodeWith( scene, 2, declared );
    declared[0].name = "changed";
    expect( node.attributes ).toEqual( [
        { name: "speed", size: 1, type: "float", default: [ 0 ] },
        { name: "tint", size: 3, type: "unorm8", default: [ 1, 0.5, 0 ] },
    ] );
    expect( node.attributes ).toBe( node.attributes );
    expect( Object.isFrozen( node.attributes ) && Object.isFrozen( node.attributes[1] ) && Object.isFrozen( node.attributes[1].default ) ).toBe( true );
    expect( InstancedMeshNode.AttributeType ).toEqual( { FLOAT: "float", UNORM8: "unorm8" } );
    expect( Object.isFrozen( InstancedMeshNode.AttributeType ) ).toBe( true );
    expect( createInstancedNode( scene ).attributes ).toEqual( [] );
} );


test( "setInstanceAttribute(s) and getInstanceAttribute go through the declared name, size and type", () => {
    const { scene } = createScene();
    const node = singlePartNodeWith( scene, 4, [
        { name: "speed", size: 1, default: [ 2 ] },
        { name: "tint", size: 3, type: "unorm8" },
    ] );
    const read = ( name, index, n ) => Array.from( node.getInstanceAttribute( name, index, new Float64Array( n ) ) );

    expect( read( "speed", 3, 1 ) ).toEqual( [ 2 ] );
    node.setInstanceAttribute( "speed", 1, [ -7.5 ] );
    node.setInstanceAttributes( "speed", 2, new Float32Array( [ 1, 3 ] ) );
    expect( [ 0, 1, 2, 3 ].map( i => read( "speed", i, 1 )[0] ) ).toEqual( [ 2, -7.5, 1, 3 ] );

    node.setInstanceAttribute( "tint", 0, [ 255, 0.5, -1 ] );
    expect( read( "tint", 0, 3 ) ).toEqual( [ 1, 128 / 255, 0 ] );
    // dst は成分数以上ならよく、先頭だけ書く
    const dst = node.getInstanceAttribute( "tint", 0, new Float32Array( [ 9, 9, 9, 9 ] ) );
    expect( dst[3] ).toBe( 9 );

    expect( () => node.setInstanceAttribute( "missing", 0, [ 1 ] ) ).toThrow( /no instance attribute named "missing"/ );
    expect( () => node.setInstanceAttribute( "tint", 0, [ 1, 1 ] ) ).toThrow( /3 components/ );
    expect( () => node.setInstanceAttributes( "tint", 0, [ 1, 1 ] ) ).toThrow();
    expect( () => node.getInstanceAttribute( "tint", 0, new Float32Array( 2 ) ) ).toThrow( /3 elements/ );
    expect( () => node.getInstanceAttribute( "speed", 4, new Float32Array( 1 ) ) ).toThrow();
} );


test( "setCapacity keeps the written attributes and gives the new instances the declared defaults", () => {
    const { scene } = createScene();
    const node = singlePartNodeWith( scene, 2, [ { name: "speed", size: 1, default: [ 4 ] } ] );
    node.setInstanceAttribute( "speed", 1, [ 8 ] );
    node.setCapacity( 3 );
    expect( [ 0, 1, 2 ].map( i => node.getInstanceAttribute( "speed", i, new Float32Array( 1 ) )[0] ) ).toEqual( [ 4, 8, 4 ] );
} );


// --- Renderable の収集 --------------------------------------------------

test( "a node with count 0 is not collected but its children are", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );

    const node = createInstancedNode( scene );
    const child = new MeshNode( scene.createBoxMesh(), new PbrMaterial() );
    node.addChild( child );
    scene.addNode( node );

    scene.updateNodeFrame( stage );
    expect( scene._renderables.map( r => r.node ) ).toEqual( [child] );

    node.setCount( 5 );
    viewer.frame_number = 2;
    scene.updateNodeFrame( stage );
    expect( scene._renderables.map( r => r.node ) ).toEqual( [node, child] );

    // 不可視なら部分木ごと集めない
    node.setVisible( false );
    viewer.frame_number = 3;
    scene.updateNodeFrame( stage );
    expect( scene._renderables.length ).toBe( 0 );
} );


test( "a tree change after the frame's collection is collected again in the same frame, and no change collects once", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );
    const rid = createStage( viewer, { target: "RID" } );

    const node = createInstancedNode( scene );
    node.setCount( 2 );
    scene.addNode( node );
    scene.updateNodeFrame( stage );
    const serial = scene.collect_serial;

    // 同じフレームで木が変わらなければ収集し直さない
    scene.updateNodeFrame( rid );
    expect( scene.collect_serial ).toBe( serial );

    // 描いた後にアプリが数を変えてすぐピックすると、同じフレームでも今の数で集める
    node.setCount( 5 );
    scene.updateNodeFrame( rid );
    expect( scene.collect_serial ).toBeGreaterThan( serial );
    expect( scene._renderables[0].instance_count ).toBe( 5 );

    // 動かしたメッシュも、同じフレームで今の world 行列になる
    const mesh = new MeshNode( scene.createBoxMesh(), new PbrMaterial() );
    scene.addNode( mesh );
    scene.updateNodeFrame( rid );
    mesh.setLocalPosition( [ 10, 0, 0 ] );
    scene.updateNodeFrame( rid );
    expect( mesh.world_matrix[12] ).toBe( 10 );
    expect( scene._renderables.some( r => r.node === mesh ) ).toBe( true );

    // 外したノードは同じフレームの収集から消える
    scene.removeNode( mesh );
    scene.updateNodeFrame( rid );
    expect( scene._renderables.some( r => r.node === mesh ) ).toBe( false );
    const after = scene.collect_serial;
    scene.updateNodeFrame( stage );
    expect( scene.collect_serial ).toBe( after );
} );


test( "the collected renderable carries the instance buffer and count and an automatic sphere around the instances", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );

    const node = createInstancedNode( scene, 100 );
    node.setCount( 42 );
    scene.addNode( node );
    scene.updateNodeFrame( stage );

    expect( scene._renderables.length ).toBe( 1 );
    const renderable = scene._renderables[0];
    expect( renderable.instance_buffer ).toBe( node._instance_buffer );
    expect( renderable.instance_count ).toBe( 42 );
    // 既定の単位行列のインスタンスはすべて原点にあるので、群の球は 1 m の箱を包む球 (半径 √3 / 2)
    expect( Array.from( renderable.bounding_sphere.center ) ).toEqual( [0, 0, 0] );
    expect( renderable.bounding_sphere.radius ).toBeCloseTo( Math.sqrt( 3 ) / 2, 12 );
    expect( renderable.mesh ).toBe( node.levels[0].parts[0].mesh );
} );


// 平面 z = 10 より奥 (z < 10) を視体積の外とする: 判定は z - 10 < -半径 で捨てる
test( "the automatic sphere follows instance transforms", () => {
    const { scene, viewer } = createScene();

    const node = createInstancedNode( scene );
    node.setCount( 1 );
    scene.addNode( node );
    const stage = createStage( viewer, { planes: [ [0, 0, 1, -10] ] } );
    const drawn = frame => {
        viewer.frame_number = frame;
        scene.updateNodeFrame( stage );
        const op = [], tp = [];
        scene._classify_renderables( stage, op, tp );
        return op.length;
    };

    // 原点の箱は平面の外
    expect( drawn( 1 ) ).toBe( 0 );
    // 箱を z = 12 へ動かすと次の判定で球が追う
    node.setInstanceTransform( 0, translation( 0, 0, 12 ) );
    expect( drawn( 2 ) ).toBe( 1 );
    expect( Array.from( node._groupBoundingSphere().center ) ).toEqual( [0, 0, 12] );
    // 平面の外へ戻すと、また描かない
    node.setInstanceTransform( 0, translation( 0, 0, 0 ) );
    expect( drawn( 3 ) ).toBe( 0 );
} );


/** sphere が、球 (c, r) をすべて含むか (誤差 1e-9) */
function contains( sphere, c, r )
{
    const d = Math.hypot( c[0] - sphere.center[0], c[1] - sphere.center[1], c[2] - sphere.center[2] );
    return d + r <= sphere.radius + 1e-9;
}


test( "the automatic sphere contains every scaled, off-origin instance of the mesh", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );
    const node = createInstancedNode( scene, 64 );
    const box = Math.sqrt( 3 ) / 2;
    const placed = [];
    for ( let i = 0; i < 64; ++i ) {
        const x = 1000 + ( i % 8 ) * 7, y = -300 + Math.floor( i / 8 ) * 3, z = ( i % 5 ) * 2, scale = 1 + ( i % 4 );
        node.setInstanceTransform( i, translation( x, y, z, scale ) );
        placed.push( [ [ x, y, z ], box * scale ] );
    }
    node.setCount( 64 );
    scene.addNode( node );
    scene.updateNodeFrame( stage );

    const sphere = scene._renderables[0].bounding_sphere;
    for ( const [ c, r ] of placed ) expect( contains( sphere, c, r ) ).toBe( true );
    // 原点ではなくインスタンスの塊の中にある (片寄った群を原点中心で包むと半径が 1000 m を超える)
    expect( sphere.center[0] ).toBeGreaterThan( 1000 );
    expect( sphere.radius ).toBeLessThan( 100 );
} );


test( "the automatic sphere covers every part moved by its transform", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );
    const box = Math.sqrt( 3 ) / 2;
    // 2 つ目の部品はインスタンスの座標系の x = 20 に 2 倍で置かれる
    const primary = partsNode( scene, 4, [ { transform: translation( 0, 0, 0 ) }, { transform: translation( 20, 0, 0, 2 ) } ] );
    primary.setInstanceTransform( 0, translation( 0, 0, 0 ) );
    primary.setInstanceTransform( 1, translation( 0, 100, 0 ) );
    primary.setCount( 2 );
    scene.addNode( primary );
    scene.updateNodeFrame( stage );

    for ( const renderable of scene._renderables ) {
        const sphere = renderable.bounding_sphere;
        for ( const y of [ 0, 100 ] ) {
            expect( contains( sphere, [ 0, y, 0 ], box ) ).toBe( true );
            expect( contains( sphere, [ 20, y, 0 ], box * 2 ) ).toBe( true );
        }
    }
    expect( scene._renderables.length ).toBe( 2 );
} );


test( "the automatic sphere covers the parts of every level, and a mesh without a sphere disables culling", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );
    const node = new InstancedMeshNode( 8, { levels: [
        { geometric_error: 0, parts: [ { mesh: scene.createBoxMesh(), material: new PbrMaterial() } ] },
        { geometric_error: 10, parts: [ { mesh: scene.createBoxMesh( { width: 6, height: 6, depth: 6 } ), material: new PbrMaterial() } ] },
    ] } );
    node.setInstanceTransform( 0, translation( 50, 0, 0 ) );
    node.setCount( 1 );
    scene.addNode( node );
    scene.updateNodeFrame( stage );
    const spheres = scene._renderables.map( r => r.bounding_sphere );
    expect( spheres.length ).toBeGreaterThan( 0 );
    for ( const sphere of spheres ) expect( contains( sphere, [ 50, 0, 0 ], 3 * Math.sqrt( 3 ) ) ).toBe( true );

    const bare = createInstancedNode( scene, 2 );
    bare.levels[0].parts[0].mesh.bounding_sphere = undefined;
    bare.setCount( 1 );
    scene.addNode( bare );
    viewer.frame_number = 2;
    scene.updateNodeFrame( stage );
    expect( scene._renderables.find( r => r.node === bare ).bounding_sphere ).toBeUndefined();
} );


/** 原点中心で一辺 size の箱の 8 隅を、列優先の行列 m で移した点 */
function boxCorners( m, size = 1 )
{
    const h = size / 2, out = [];
    for ( const x of [ -h, h ] ) for ( const y of [ -h, h ] ) for ( const z of [ -h, h ] ) {
        out.push( [ m[0] * x + m[4] * y + m[ 8] * z + m[12], m[1] * x + m[5] * y + m[ 9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14] ] );
    }
    return out;
}


/** Z 軸まわりに angle 回したあと、(sx, sy, sz) で伸ばしてから (tx, ty, tz) へ移す列優先行列 (せん断を作る) */
function scaledAfterRotation( angle, sx, sy, sz, tx = 0, ty = 0, tz = 0 )
{
    const c = Math.cos( angle ), s = Math.sin( angle );
    const m = GeoMath.setIdentity( GeoMath.createMatrix() );
    m[0] = sx * c; m[1] = sy * s;
    m[4] = -sx * s; m[5] = sy * c;
    m[10] = sz;
    m[12] = tx; m[13] = ty; m[14] = tz;
    return m;
}


// 群の球は実際の形 (箱の 8 隅) を包む。期待値は球の式ではなく隅の座標で確かめる
test( "the automatic sphere contains every box corner after later updates, rotation and sheared model-root matrices", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );
    const sphereOf = frame => {
        viewer.frame_number = frame;
        scene.updateNodeFrame( stage );
        return scene._renderables.map( r => r.bounding_sphere );
    };
    const inside = ( sphere, points ) => points.every( p => contains( sphere, p, 0 ) );

    const node = createInstancedNode( scene, 16 );
    node.setCount( 1 );
    scene.addNode( node );
    sphereOf( 1 );

    // 最初のフレームの後に、まとめて置き直す・数を増やす・回す
    const transforms = new Float32Array( 16 * 16 );
    const matrices = [];
    for ( let i = 0; i < 16; ++i ) {
        const m = scaledAfterRotation( i * 0.4, 1, 1, 1, 200 + i * 5, -50, i );
        transforms.set( m, i * 16 );
        matrices.push( m );
    }
    node.setInstanceTransforms( 0, transforms );
    let [ sphere ] = sphereOf( 2 );
    expect( inside( sphere, boxCorners( matrices[0] ) ) ).toBe( true );
    expect( sphere.center[0] ).toBeGreaterThan( 100 );
    node.setCount( 16 );
    [ sphere ] = sphereOf( 3 );
    for ( const m of matrices ) expect( inside( sphere, boxCorners( m ) ) ).toBe( true );

    // レベルを大きいメッシュの部品で登録し直しても (変換の世代は進まない) 次の判定で包み直す
    replaceMesh( node, scene.createBoxMesh( { width: 10, height: 10, depth: 10 } ) );
    [ sphere ] = sphereOf( 4 );
    for ( const m of matrices ) expect( inside( sphere, boxCorners( m, 10 ) ) ).toBe( true );

    // 非一様スケールの後に回した部品の transform (列の長さの最大では足りない形)
    const pre = scaledAfterRotation( Math.PI / 4, 3, 1, 1, 0, 0, 0 );
    const sheared = partsNode( scene, 2, [ { transform: scaledAfterRotation( 0, 1, 1, 1 ) }, { transform: pre } ] );
    sheared.setCount( 1 );
    scene.addNode( sheared );
    const spheres = sphereOf( 5 ).slice( 1 );
    expect( spheres.length ).toBe( 2 );
    for ( const s of spheres ) expect( inside( s, boxCorners( pre ) ) ).toBe( true );
} );


test( "a hook that moves vertices keeps the group always drawn", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );
    const node = singlePartNode( scene, 8, { material_hook: new MaterialHook( { vertex_glsl: "void vertex( inout VertexInputs v ) { v.position.z += 1.0; }" } ) } );
    node.setCount( 1 );
    expect( node.levels[0].parts[0].material_hook.has_vertex ).toBe( true );
    scene.addNode( node );
    scene.updateNodeFrame( stage );
    expect( scene._renderables[0].bounding_sphere ).toBeUndefined();
} );


test( "a hook that moves vertices in a part of a later level keeps the group always drawn too", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );
    const hook = new MaterialHook( { vertex_glsl: "void vertex( inout VertexInputs v ) { v.position.z += 1.0; }" } );
    const node = new InstancedMeshNode( 1, { levels: [
        { geometric_error: 0, parts: [ { mesh: scene.createBoxMesh(), material: new PbrMaterial() } ] },
        { geometric_error: 5, parts: [ { mesh: scene.createBoxMesh(), material: new PbrMaterial(), material_hook: hook } ] },
    ] } );
    node.setCount( 1 );
    scene.addNode( node );
    scene.updateNodeFrame( stage );
    expect( node.bounds ).toBeUndefined();
    expect( scene._renderables[0].bounding_sphere ).toBeUndefined();
} );


test( "a vertex hook that fails to compile no longer keeps the group from being culled", () => {
    const { scene, viewer, stub } = createScene();
    const sources = new Map();
    stub.gl.shaderSource = ( shader, source ) => { sources.set( shader, source ); };
    stub.gl.getShaderParameter = ( shader ) => !( sources.get( shader ) ?? "" ).includes( "MAPRAY_TEST_FAIL" );
    stub.gl.getShaderInfoLog = () => "0:1: 'vertex' : test compile error";
    const received = [];
    scene.viewer.addEventListenerForLog( info => { received.push( info ); } );
    {
        const hook = new MaterialHook( { vertex_glsl: "/*MAPRAY_TEST_FAIL*/ void vertex( inout VertexInputs v ) { v.position.z += 1.0; }" } );
        const node = singlePartNode( scene, 1, { material_hook: hook } );
        node.setCount( 1 );
        scene.addNode( node );
        scene.updateNodeFrame( createStage( viewer ) );
        expect( scene._renderables[0].hook ).toBe( hook );
        expect( scene._renderables[0].bounding_sphere ).toBeUndefined();
        // コンパイルは描くときに走り、失敗した描画は積まない
        expect( drawCollected( scene ) ).toMatchObject( { encoded: { length: 0 }, unready: 1 } );
        expect( hook.isBrokenFor( scene.glenv ) ).toBe( true );

        // 次の収集は、描画に使わないフックを頂点を動かすものとみなさない (MeshNode と同じ)
        ++viewer.frame_number;
        scene.updateNodeFrame( createStage( viewer ) );
        expect( scene._renderables[0].hook ).toBeUndefined();
        expect( scene._renderables[0].bounding_sphere ).toBeDefined();
        expect( node.bounds ).toBeDefined();
        expect( drawCollected( scene ) ).toMatchObject( { encoded: { length: 1 }, unready: 0 } );

        // フック無しで描くことは、そのノードを対象にして 1 回だけログにする (フックが同じ feature を 2 度記録しない)
        expect( received.map( info => [ info.code, info.feature, info.target, info.level, info.source ] ) ).toEqual( [
            [ "shader_error", "MaterialHook shader", node, "warning", "rendering" ],
        ] );
        expect( received[0].message ).toContain( "test compile error" );
    }
} );


// マスタ VBO を使わない収集だけのフレームでは流さず、描くときに流す
test( "the first collection creates both VBOs and a later frame that draws uploads only the pending range", () => {
    const { scene, viewer, stub } = createScene();
    const stage = createStage( viewer );

    const node = createInstancedNode( scene, 6 );
    node.setCount( 6 );
    scene.addNode( node );
    stub.clear();

    scene.updateNodeFrame( stage );
    expect( stub.of( "bufferData" ).length ).toBe( 2 );
    // 確保の直後に全体を 1 回ずつ書き込む (GpuBuffer.write)。範囲を絞った転送はまだ無い
    expect( stub.of( "bufferSubData" ).map( c => [ c.args[1], c.args[2].byteLength ] ) ).toEqual( [ [ 0, 6 * 64 ], [ 0, 6 * 64 ] ] );
    stub.clear();

    node.setInstanceTransform( 3, translation( 1, 1, 1 ) );
    viewer.frame_number = 2;
    scene.updateNodeFrame( stage );
    expect( stub.of( "bufferSubData" ).length ).toBe( 0 );

    bindInstances( scene._renderables[0] );
    const uploads = stub.of( "bufferSubData" );
    expect( uploads.length ).toBe( 1 );
    expect( uploads[0].args[1] ).toBe( 3 * 64 );
    expect( uploads[0].args[2].byteLength ).toBe( 64 );
} );


// --- インスタンス単位のカリング -------------------------------------------

/** 1 m の箱を positions ([x, y, z] の列) に置いた群 */
function placedNode( scene, positions )
{
    const node = createInstancedNode( scene, positions.length );
    positions.forEach( ( [ x, y, z ], i ) => node.setInstanceTransform( i, translation( x, y, z ) ) );
    node.setCount( positions.length );
    return node;
}


/** フレームを進めて木を集め、node のレベル 0 の描画数と、詰め直しの VBO を使ったか */
function packedFrame( scene, viewer, stage, node, frame )
{
    viewer.frame_number = frame;
    scene.updateNodeFrame( stage );
    const renderable = scene._renderables.find( r => r.node === node );
    return { count: renderable ? renderable.instance_count : 0, packed: !node._instance_buffer._pack_uses_master };
}


// 平面 z = 10 の手前 (z < 10 - 半径) は外
const Z10 = [ [0, 0, 1, -10] ];


test( "instances outside the view volume are not packed, and a fully visible group keeps drawing the master VBO", () => {
    const { scene, viewer, stub } = createScene();
    const node = placedNode( scene, [ [0, 0, 0], [0, 0, 20], [5, 0, 30] ] );
    scene.addNode( node );
    stub.clear();

    expect( packedFrame( scene, viewer, createStage( viewer, { planes: Z10 } ), node, 1 ) ).toEqual( { count: 2, packed: true } );

    // 全部が内側なら詰め直した配列を作らず、マスタ VBO (2 本) だけで描く
    const visible = placedNode( scene, [ [0, 0, 20], [0, 0, 30] ] );
    scene.addNode( visible );
    packedFrame( scene, viewer, createStage( viewer, { planes: Z10 } ), visible, 2 );
    expect( visible._instance_buffer._pack_uses_master ).toBe( true );
    expect( visible._instance_buffer._packed_u32 ).toBeNull();
} );


// マスタのレコードには LOD の値が無いので、フックが読むなら全部が内側でも詰め直したレコードから描く
test( "a part hook that reads screen_error, lod_blend or level keeps a fully visible group off the master VBO", () => {
    const { scene, viewer } = createScene();
    const lod_hook = new MaterialHook( { vertex_glsl: "void materialVertex( inout VertexInputs v ) { v.position.z += v.lod_blend; }" } );
    const other_hook = new MaterialHook( { vertex_glsl: "void materialVertex( inout VertexInputs v ) { v.position.z += 1.0; }" } );
    const positioned = ( node ) => {
        [ [0, 0, 20], [0, 0, 30] ].forEach( ( [ x, y, z ], i ) => node.setInstanceTransform( i, translation( x, y, z ) ) );
        node.setCount( 2 );
        node.setBoundsMargin( 1 );
        scene.addNode( node );
        return node;
    };
    const reading = positioned( partsNode( scene, 2, [ {}, { material_hook: lod_hook } ] ) );
    const not_reading = positioned( partsNode( scene, 2, [ { material_hook: other_hook } ] ) );

    expect( packedFrame( scene, viewer, createStage( viewer, { planes: Z10 } ), reading, 1 ) ).toEqual( { count: 2, packed: true } );
    expect( reading._instance_buffer._packed_u32 ).not.toBeNull();
    expect( packedFrame( scene, viewer, createStage( viewer, { planes: Z10 } ), not_reading, 2 ) ).toEqual( { count: 2, packed: false } );
} );


test( "parts with hooks of the same source share the variants and each part's renderable carries its own hook", () => {
    const { scene, viewer } = createScene();
    const source = { vertex_glsl: "void materialVertex( inout VertexInputs v ) { v.position.z += amp; }" };
    const hooks = [ 1, 2 ].map( amp => {
        const hook = new MaterialHook( source );
        hook.setFloat( "amp", amp );
        return hook;
    } );
    const node = partsNode( scene, 1, hooks.map( hook => ( { material_hook: hook } ) ) );
    node.setCount( 1 );
    node.setBoundsMargin( 3 );
    scene.addNode( node );
    scene.updateNodeFrame( createStage( viewer ) );
    const [ a, b ] = scene._renderables.filter( r => r.node === node );
    expect( b.model_material ).toBe( a.model_material );
    expect( b.rid_material ).toBe( a.rid_material );
    expect( a.hook ).toBe( hooks[0] );
    expect( b.hook ).toBe( hooks[1] );
} );


test( "parts resolve variants with the node's attribute layout and report once when the hook reads an attribute the node lacks", () => {
    const { scene, viewer } = createScene();
    const hook = new MaterialHook( {
        fragment_glsl: "void material( inout MaterialInputs m ) { m.baseColor.rgb *= m.instance_tint; }",
        instance_attributes: [ { name: "tint", size: 3 }, { name: "speed", size: 2 } ],
    } );
    const node = singlePartNodeWith( scene, 1, [ { name: "tint", size: 3 }, { name: "speed", size: 1 } ], { material_hook: hook } );
    node.setCount( 1 );
    scene.addNode( node );
    const received = [];
    scene.viewer.addEventListenerForLog( info => { received.push( info ); } );
    {
        scene.updateNodeFrame( createStage( viewer ) );
        viewer.frame_number = 2;
        scene.updateNodeFrame( createStage( viewer ) );
        const renderable = scene._renderables.find( r => r.node === node );
        expect( renderable.model_material._options.instance_layout ).toBe( node._instance_buffer.layout );
        // fragment だけのフックは RID に入らないので、RID の variant は置き場所を持たない
        expect( renderable.rid_material._options.instance_layout ).toBeUndefined();
        const attributes = received.filter( info => info.code === "missing_reference" );
        expect( attributes.map( info => [ info.feature, info.target, info.level, info.source ] ) ).toEqual( [ [ 'instance attribute "speed"', node, "warning", "scene_graph" ] ] );
        expect( attributes[0].message ).toContain( "\"speed\" with 2 components" );
    }
} );


// z = 0 は主カメラの外でカスケード 0 の中、z = -20 はどちらの外 (カスケードの受光側の向こう)、z = 20 と 30 は両方の中
test( "an instance outside the main view but inside a cascade is packed after the main view instances and drawn only by the shadow pass", () => {
    const { scene, viewer } = createScene();
    castShadows( viewer );
    const node = placedNode( scene, [ [0, 0, 0], [0, 0, 20], [0, 0, -20], [5, 0, 30] ] );
    scene.addNode( node );
    viewer.frame_number = 1;
    scene.updateNodeFrame( createStage( viewer, { planes: Z10 } ) );

    const renderable = scene._renderables.find( r => r.node === node );
    expect( renderable.instance_count ).toBe( 2 );
    expect( renderable.instance_shadow_count ).toBe( 3 );
    expect( renderable.view_mask ).toBe( 0b11 );
    expect( packedZs( node._instance_buffer, 0, 3 ) ).toEqual( [ 20, 30, 0 ] );

    // 影を描かないときは主カメラだけで判定し、影だけの分は無い
    viewer.computeShadowCascadeViewProjs = () => false;
    viewer.frame_number = 2;
    scene.updateNodeFrame( createStage( viewer, { planes: Z10 } ) );
    const plain = scene._renderables.find( r => r.node === node );
    expect( [ plain.instance_count, plain.instance_shadow_count, plain.view_mask ] ).toEqual( [ 2, 2, 0b1 ] );
} );


test( "the main pass draws instance_count instances and the shadow pass instance_shadow_count from the start of the bucket", () => {
    const { scene, viewer, stub } = createScene();
    castShadows( viewer );
    const node = placedNode( scene, [ [0, 0, 0], [0, 0, 20] ] );
    scene.addNode( node );
    const stage = createStage( viewer, { planes: Z10, encode: true } );
    scene.updateNodeFrame( stage );
    const renderable = scene._renderables.find( r => r.node === node );
    expect( [ renderable.instance_count, renderable.instance_shadow_count ] ).toEqual( [ 1, 2 ] );

    scene._draw_opaque_renderables( stage, [ renderable ] );
    expect( stage.encoded.map( e => e.instances.count ) ).toEqual( [ 1 ] );

    // 影のパスは主描画の variant から深度 variant を取得する
    const shadow = Object.create( Viewer.prototype );
    shadow._node_visibility = true;
    shadow._scene = scene;
    shadow._glenv = scene.glenv;
    shadow._shadow_depth_materials = new Map();
    shadow._shadow_depth_of = new Map();
    const { stage: shadow_stage, encoded } = createShadowStage( CASCADE_0 );
    shadow._encodeNodeShadowCasters( shadow_stage, 0 );
    // Jest が Renderable のオブジェクトグラフ全体の差分を計算すると終わらないため、失敗時の出力には含めない。
    expect( encoded.map( e => [ e.renderable === renderable, e.instances.count ] ) ).toEqual( [ [ true, 2 ] ] );
} );


// 平面の詰め直しの配列から描くフレームは、マスタ VBO へ流さない。流さなかった書き込みはマスタ VBO から描くフレームに届く
test( "a frame that draws from the packed buffer uploads nothing to the master VBOs", () => {
    const { scene, viewer, stub } = createScene();
    const node = placedNode( scene, [ [0, 0, 0], [0, 0, 20] ] );
    scene.addNode( node );
    const buffer = node._instance_buffer;
    const masterUploads = () => {
        const uploads = [];
        let bound = null;
        for ( const call of stub.calls ) {
            if ( call.name === "bindBuffer" ) bound = call.args[1];
            if ( call.name === "bufferSubData" && buffer._vbos.some( vbo => vbo?.handle === bound ) ) uploads.push( call.args[1] / buffer.byte_stride );
        }
        return uploads;
    };

    viewer.frame_number = 1;
    scene.updateNodeFrame( createStage( viewer, { planes: Z10 } ) );
    bindInstances( scene._renderables[0] );
    stub.clear();

    node.setInstanceTransform( 1, translation( 0, 0, 25 ) );
    viewer.frame_number = 2;
    scene.updateNodeFrame( createStage( viewer, { planes: Z10 } ) );
    bindInstances( scene._renderables[0] );
    expect( buffer._pack_uses_master ).toBe( false );
    expect( scene._renderables[0].instance_count ).toBe( 1 );
    expect( stub.of( "bufferSubData" ).length ).toBe( 1 );
    expect( masterUploads() ).toEqual( [] );

    // 全部が見えるとマスタ VBO から描き、その前に貯めた書き込みを流す
    viewer.frame_number = 3;
    scene.updateNodeFrame( createStage( viewer ) );
    bindInstances( scene._renderables[0] );
    expect( buffer._pack_uses_master ).toBe( true );
    expect( masterUploads() ).toEqual( [ 1 ] );
} );


// ピックが先に収集したフレームも主カメラの視体積で判定する。ピックの狭い視体積 (ここでは何も入らない平面) は使わない
test( "a frame first collected by the pick stage culls with the main camera, exactly like a frame first collected by the main stage", () => {
    const collect = ( pick_first ) => {
        const { scene, viewer } = createScene();
        castShadows( viewer );
        const node = placedNode( scene, [ [0, 0, 0], [0, 0, 20], [0, 0, -20] ] );
        const plain = new MeshNode( scene.createBoxMesh(), new PbrMaterial() );
        plain.setLocalPosition( [ 0, 0, 2 ] );
        scene.addNode( node );
        scene.addNode( plain );
        const main = createStage( viewer, { planes: Z10 } );
        const pick = createStage( viewer, { target: "RID", planes: [ [1, 0, 0, -1000] ] } );
        scene.updateNodeFrame( pick_first ? pick : main );
        scene.updateNodeFrame( pick_first ? main : pick );
        return scene._renderables.map( r => [ r.view_mask, r.instance_count, r.instance_shadow_count ] );
    };
    expect( collect( false ) ).toEqual( [ [ 0b11, 1, 2 ], [ 0b10, undefined, undefined ] ] );
    expect( collect( true ) ).toEqual( collect( false ) );
} );


// 視点空間の平面 x >= 0。カメラを GOCS の x = 0 から x = -10 へ動かすと、GOCS の x >= -10 が主カメラの中になる
const X0 = [ [1, 0, 0, 0] ];


/** レベル bucket に詰めたレコードの x 平行移動を詰めた順に読む (count 個) */
function packedXs( buffer, bucket, count )
{
    const f = new Float32Array( buffer._packed_u32.buffer );
    const offset = buffer._bucket_offsets[bucket];
    const xs = [];
    for ( let i = 0; i < count; ++i ) {
        xs.push( f[( offset + i ) * buffer.float_stride + 3] );
    }
    return xs;
}


// 同じフレームの 2 つ目のステージは、カメラが同じなら収集も詰め直しもやり直さない
test( "a second stage in the same frame with the same camera neither collects nor packs again", () => {
    const { scene, viewer } = createScene();
    castShadows( viewer );
    const node = placedNode( scene, [ [-5, 0, 0], [5, 0, 0] ] );
    scene.addNode( node );
    const pack = jest.spyOn( node._instance_buffer, "pack" );
    const discard = jest.spyOn( node._instance_buffer, "discardAll" );
    const world = jest.spyOn( scene._root, "updateWorldMatrices" );
    const main = createStage( viewer, { planes: X0 } );
    scene.updateNodeFrame( createStage( viewer, { target: "RID" } ) );
    scene.updateNodeFrame( main );
    expect( [ pack.mock.calls.length, discard.mock.calls.length, world.mock.calls.length ] ).toEqual( [ 1, 0, 1 ] );
} );


// フレームの中でカメラを動かす前にピックした (StandardUIViewer のドラッグ) フレームも、主描画は動かした後のカメラで判定する
test( "a frame collected by a pick before the camera moved packs and masks again for the main stage, like a fresh main-first frame", () => {
    const collect = ( pick_first ) => {
        const { scene, viewer, stub } = createScene();
        castShadows( viewer );
        // x = -5 は動かす前は主カメラの外でカスケード 0 の中、動かした後は主カメラの中。x = 5 は両方の中、x = -50 はどれの外
        const node = placedNode( scene, [ [-5, 0, 0], [5, 0, 0], [-50, 0, 0] ] );
        const plain = new MeshNode( scene.createBoxMesh(), new PbrMaterial() );
        plain.setLocalPosition( [ -5, 0, 2 ] );
        scene.addNode( node );
        scene.addNode( plain );
        const buffer = node._instance_buffer;
        const begin_frame = jest.spyOn( buffer, "beginFrame" );
        const world = jest.spyOn( scene._root, "updateWorldMatrices" );

        const main = createStage( viewer, { planes: X0 } );
        let pick_vbo = null;
        if ( pick_first ) {
            viewer.camera.view_to_gocs = translation( 0, 0, 0 );
            scene.updateNodeFrame( createStage( viewer, { target: "RID" } ) );
            expect( scene._renderables.map( r => r.view_mask ) ).toEqual( [ 0b11, 0b10 ] );
            pick_vbo = buffer._bucket_vbos[buffer._bucket_current].handle;
            stub.clear();
        }
        viewer.camera.view_to_gocs = translation( -10, 0, 0 );
        scene.updateNodeFrame( main );

        // やり直すのはビューに依る部分だけ。収集と world 行列の確定、マスタ VBO のフレームの開始はフレームに 1 回
        expect( [ begin_frame.mock.calls.length, world.mock.calls.length ] ).toEqual( [ 1, 1 ] );
        if ( pick_first ) {
            // 詰め直しはピックが描いた VBO でない方へ流す
            const uploaded = stub.calls.filter( c => c.name === "bindBuffer" ).map( c => c.args[1] );
            expect( uploaded ).not.toContain( pick_vbo );
            expect( buffer._bucket_vbos[buffer._bucket_current].handle ).not.toBe( pick_vbo );
        }
        const renderable = scene._renderables.find( r => r.node === node );
        return {
            renderables: scene._renderables.map( r => [ r.node === node ? "node" : "plain", r.view_mask, r.instance_count, r.instance_shadow_count, r.sort_z ] ),
            packed: packedXs( buffer, 0, renderable.instance_shadow_count ),
            uses_master: buffer._pack_uses_master,
        };
    };
    const fresh = collect( false );
    expect( fresh ).toEqual( {
        renderables: [ [ "node", 0b11, 2, 2, fresh.renderables[0][4] ], [ "plain", 0b11, undefined, undefined, 2 ] ],
        packed: [ -5, 5 ],
        uses_master: false,
    } );
    expect( collect( true ) ).toEqual( fresh );
} );


// ピックは主カメラのビューに入るものを、さらに自分の狭い視体積で絞って描く
test( "the pick stage draws only renderables in the main view that also pass its own narrow planes", () => {
    const { scene, viewer } = createScene();
    castShadows( viewer );
    const near = new MeshNode( scene.createBoxMesh(), new PbrMaterial() );
    near.setLocalPosition( [ 0, 0, 20 ] );
    const aside = new MeshNode( scene.createBoxMesh(), new PbrMaterial() );
    aside.setLocalPosition( [ 50, 0, 20 ] );
    const shadow_only = new MeshNode( scene.createBoxMesh(), new PbrMaterial() );
    shadow_only.setLocalPosition( [ 0, 0, 2 ] );
    [ near, aside, shadow_only ].forEach( n => scene.addNode( n ) );
    scene.updateNodeFrame( createStage( viewer, { planes: Z10 } ) );

    // x <= 10 だけを見るピック。shadow_only はピックの視体積には入るが主カメラの外
    const pick = createStage( viewer, { target: "RID", planes: [ [-1, 0, 0, 10] ] } );
    scene._classify_renderables( pick, [], [], [] );
    expect( pick.pushed ).toEqual( [ near ] );
} );


// ピックの後に onUpdateFrame がインスタンスを書き換えてカメラも動かしたフレームの主描画は、書き換えた後のインスタンスで群の球を求め直す
test( "instances written after a pick in the same frame refresh the automatic group sphere before the main stage packs again", () => {
    const box = Math.sqrt( 3 ) / 2;
    const collect = ( pick_first ) => {
        const { scene, viewer } = createScene();
        const node = placedNode( scene, [ [-50, 0, 0], [-40, 0, 0] ] );
        scene.addNode( node );
        const main = createStage( viewer, { planes: X0 } );
        if ( pick_first ) {
            // 群の球は x = -50 と -40 の箱を包み、カメラが x = 0 なら主カメラ (GOCS の x >= 0) の外
            scene.updateNodeFrame( createStage( viewer, { target: "RID" } ) );
            expect( scene._renderables ).toEqual( [] );
        }
        node.setInstanceTransform( 1, translation( 5, 0, 0 ) );
        viewer.camera.view_to_gocs = translation( -10, 0, 0 );
        scene.updateNodeFrame( main );

        expect( scene._renderables.length ).toBe( 1 );
        const renderable = scene._renderables[0];
        const sphere = renderable.bounding_sphere;
        expect( contains( sphere, [ -50, 0, 0 ], box ) && contains( sphere, [ 5, 0, 0 ], box ) ).toBe( true );
        return {
            counts: [ renderable.instance_count, renderable.instance_shadow_count, renderable.view_mask ],
            sphere: [ ...sphere.center, sphere.radius ],
            view_sphere: Array.from( renderable.view_sphere ),
            packed: packedXs( node._instance_buffer, 0, renderable.instance_shadow_count ),
        };
    };
    const fresh = collect( false );
    expect( [ fresh.counts, fresh.packed ] ).toEqual( [ [ 1, 1, 0b1 ], [ 5 ] ] );
    expect( fresh.view_sphere[0] ).toBeCloseTo( fresh.sphere[0] + 10, 9 );
    expect( collect( true ) ).toEqual( fresh );
} );


// 視点空間の平面 x <= 50。カメラが GOCS の x = 60 なら x <= 110、x = 0 なら x <= 50 が主カメラの中
const X50 = [ [-1, 0, 0, 50] ];


/**
 * LOD の群 (x = 5, 20, 45)・素の MeshNode (x = 30)・群 (x = 100) の順に置いた木
 *
 * LOD の群のレベルの幾何誤差は 0・0.025・0.075 m で、焦点距離 400 px・近面 1 m では箱の面までの距離が 10 m と 30 m を超えると粗いレベルになる。
 * pass( stage, x ) はカメラを GOCS の x へ置いて stage で updateNodeFrame を呼ぶ。フレーム番号は進めない。
 */
function lodPlainAndFarTree()
{
    const { scene, viewer } = createScene();
    viewer.camera.getFocalLength = () => 400;
    viewer.camera.near = 1;
    const lod = new InstancedMeshNode( 3, { levels: [ 0, 0.025, 0.075 ].map( geometric_error =>
        ( { geometric_error, parts: [ { mesh: scene.createBoxMesh(), material: new PbrMaterial() } ] } ) ) } );
    [ 5, 20, 45 ].forEach( ( x, i ) => lod.setInstanceTransform( i, translation( x, 0, 0 ) ) );
    lod.setCount( 3 );
    const plain = new MeshNode( scene.createBoxMesh(), new PbrMaterial() );
    plain.setLocalPosition( [ 30, 0, 0 ] );
    const far = placedNode( scene, [ [100, 0, 0] ] );
    [ lod, plain, far ].forEach( n => scene.addNode( n ) );

    const names = new Map( [ [ lod, "lod" ], [ plain, "plain" ], [ far, "far" ] ] );
    const main = createStage( viewer, { planes: X50 } );
    const pick = createStage( viewer, { target: "RID" } );
    const pass = ( stage, x ) => {
        viewer.camera.view_to_gocs = translation( x, 0, 0 );
        scene.updateNodeFrame( stage );
    };
    const snapshot = () => scene._renderables.map( r => [ names.get( r.node ), r.instance_bucket, r.instance_count, r.view_mask, r.view_sphere[0] ] );
    const stats = () => {
        viewer.debug_stats = { num_scene_renderables_drawn: 0, num_scene_renderables_culled: 0 };
        scene._classify_renderables( main, [], [], [] );
        return viewer.debug_stats;
    };
    return { scene, viewer, names, main, pick, pass, snapshot, stats };
}


/** カメラを GOCS の x へ置いて新しい木を主描画で集めたときの、snapshot と stats */
function freshLodPlainAndFar( x )
{
    const tree = lodPlainAndFarTree();
    tree.pass( tree.main, x );
    return { snapshot: tree.snapshot(), stats: tree.stats() };
}


// x = 60 では LOD の群はレベル 1 と 2 の 2 つ、x = 0 ではレベル 0 から 2 の 3 つ。x = 100 の群は x = 0 ではどのビューにも入らず 0 個
test( "re-evaluation re-emits a group whose bucket count grows or drops to zero without moving the plain renderable and the group after it", () => {
    const { scene, names, main, pick, pass, snapshot } = lodPlainAndFarTree();
    pass( pick, 60 );
    expect( snapshot().map( r => r.slice( 0, 3 ) ) ).toEqual( [
        [ "lod", 1, 1 ], [ "lod", 2, 2 ], [ "plain", undefined, undefined ], [ "far", 0, 1 ],
    ] );

    pass( main, 0 );
    expect( snapshot().map( r => r.slice( 0, 3 ) ) ).toEqual( [
        [ "lod", 0, 1 ], [ "lod", 1, 1 ], [ "lod", 2, 1 ], [ "plain", undefined, undefined ],
    ] );
    expect( snapshot() ).toEqual( freshLodPlainAndFar( 0 ).snapshot );
    // far は出さなかったが、次のやり直しで出し直す位置は plain の後
    expect( scene._frame_instanced_starts ).toEqual( [ 0, 4 ] );

    const opaque = [], transmission = [], translucent = [];
    scene._classify_renderables( main, opaque, transmission, translucent );
    expect( opaque.map( r => [ names.get( r.node ), r.instance_bucket ] ) ).toEqual( [
        [ "lod", 0 ], [ "lod", 1 ], [ "lod", 2 ], [ "plain", undefined ],
    ] );
    expect( [ transmission.length, translucent.length ] ).toEqual( [ 0, 0 ] );
} );


// 部品が 2 つのレベルは、まとめて 1 回詰め直し、両方の部品が同じバッファの詰め直したレベルを描く
test( "a two-part node re-evaluated in the same frame packs its buffer once and both parts draw the repacked level", () => {
    const build = () => {
        const { scene, viewer } = createScene();
        const primary = partsNode( scene, 2, [ { transform: translation( 0, 0, 0 ) }, { transform: translation( 0, 0, 1 ) } ] );
        primary.setInstanceTransform( 0, translation( 0, 0, 0 ) );
        primary.setInstanceTransform( 1, translation( 100, 0, 0 ) );
        primary.setCount( 2 );
        scene.addNode( primary );
        const main = createStage( viewer, { planes: X50 } );
        const snapshot = () => scene._renderables.map( r => [ r.instance_pre[14], r.instance_buffer === primary._instance_buffer, r.instance_count, r.view_mask ] );
        return { scene, viewer, primary, main, snapshot };
    };

    const { scene, viewer, primary, main, snapshot } = build();
    const buffer = primary._instance_buffer;
    viewer.camera.view_to_gocs = translation( 60, 0, 0 );
    scene.updateNodeFrame( createStage( viewer, { target: "RID" } ) );
    expect( snapshot() ).toEqual( [ [ 0, true, 2, 0b1 ], [ 1, true, 2, 0b1 ] ] );

    const pack = jest.spyOn( buffer, "pack" );
    viewer.camera.view_to_gocs = translation( 0, 0, 0 );
    scene.updateNodeFrame( main );
    expect( pack ).toHaveBeenCalledTimes( 1 );
    expect( snapshot() ).toEqual( [ [ 0, true, 1, 0b1 ], [ 1, true, 1, 0b1 ] ] );
    expect( packedXs( buffer, 0, 1 ) ).toEqual( [ 0 ] );

    const fresh = build();
    fresh.viewer.camera.view_to_gocs = translation( 0, 0, 0 );
    fresh.scene.updateNodeFrame( fresh.main );
    expect( snapshot() ).toEqual( fresh.snapshot() );
} );


// ピック → 主描画 → ピック → 主描画と、カメラを変えながらフレームの中で 3 回やり直す。どの回も新しく集めたものと同じ
test( "three re-evaluations in one frame with changing cameras each match a fresh collection at that camera", () => {
    const { scene, main, pick, pass, snapshot } = lodPlainAndFarTree();
    const world = jest.spyOn( scene._root, "updateWorldMatrices" );
    // x = 0 で外れた far は x = 70 で plain の後へ戻り、x = -2 でまた外れる
    const passes = [ [ pick, 60 ], [ main, 0 ], [ pick, 70 ], [ main, -2 ] ];
    for ( const [ stage, x ] of passes ) {
        pass( stage, x );
        expect( snapshot() ).toEqual( freshLodPlainAndFar( x ).snapshot );
    }
    expect( world ).toHaveBeenCalledTimes( 1 );
} );


// 主カメラに入らない群の数は、やり直すたびに数え直す
test( "re-evaluation resets and recounts the groups culled from the main view, matching a fresh collection", () => {
    const { main, pass, stats } = lodPlainAndFarTree();
    const expected = [
        [ 0, { num_scene_renderables_drawn: 4, num_scene_renderables_culled: 1 } ],
        [ -2, { num_scene_renderables_drawn: 4, num_scene_renderables_culled: 1 } ],
        [ 60, { num_scene_renderables_drawn: 4, num_scene_renderables_culled: 0 } ],
    ];
    for ( const [ x, counts ] of expected ) {
        pass( main, x );
        expect( stats() ).toEqual( counts );
        expect( counts ).toEqual( freshLodPlainAndFar( x ).stats );
    }
} );


// 視点空間は GOCS と一致させ、ノードは回転と平行移動のある親の下に置く。視点空間の平面 y >= 10 はノードローカルでは x >= 3
test( "planes are moved into node-local space through the world matrix, and the instance radius sets the margin", () => {
    const { scene, viewer } = createScene();
    const parent = new Node();
    parent.setLocalPosition( [ 5, 7, 9 ] );
    parent.setLocalQuaternion( [ 0, 0, Math.SQRT1_2, Math.SQRT1_2 ] );   // Z 軸まわり 90 度: ローカル x は GOCS の y
    // 中心が平面の外へ 0.8 m (半径 √3 / 2 ≈ 0.866 より近い) と 0.9 m (遠い)、と内側
    const node = placedNode( scene, [ [2.2, 0, 0], [2.1, 0, 0], [30, 4, -6] ] );
    parent.addChild( node );
    scene.addNode( parent );
    const stage = createStage( viewer, { planes: [ [0, 1, 0, -10] ] } );
    expect( packedFrame( scene, viewer, stage, node, 1 ).count ).toBe( 2 );

    // カメラが同じでもメッシュを大きくすると (半径 √3) 0.9 m 外の箱も残す
    replaceMesh( node, scene.createBoxMesh( { width: 2, height: 2, depth: 2 } ) );
    expect( packedFrame( scene, viewer, stage, node, 2 ).count ).toBe( 3 );
} );


test( "turning the view without moving the camera packs again", () => {
    const { scene, viewer } = createScene();
    const node = placedNode( scene, [ [0, 0, 0], [0, 0, 20] ] );
    scene.addNode( node );
    const stage = createStage( viewer, { planes: Z10 } );
    expect( packedFrame( scene, viewer, stage, node, 1 ).count ).toBe( 1 );

    // 視点空間を x 軸まわりに 180 度回す (原点は動かない): GOCS の z は視点空間の -z になり、z = 0 の箱だけが残る
    const flip = GeoMath.setIdentity( GeoMath.createMatrix() );
    flip[5] = -1; flip[10] = -1;
    stage.gocs_to_view = flip;
    stage.view_to_gocs = flip;
    viewer.camera.view_to_gocs = flip;
    // 平面 -z >= 10 (視点空間) = GOCS の z <= -10。どちらの箱も外
    expect( packedFrame( scene, viewer, stage, node, 2 ).count ).toBe( 0 );
} );


test( "per-instance culling combines with an empty level and covers every part", () => {
    const { scene, viewer } = createScene();
    viewer.camera.near = 1;
    const node = placedNode( scene, [ [0, 0, 20], [0, 0, 0], [0, 0, 60] ] );
    // 焦点距離 4 px: 幾何誤差 12 m の部品の無いレベルは箱の面までの距離が 48 m を超えると選ばれる
    node.addLevel( { geometric_error: 12, parts: [] } );
    scene.addNode( node );
    // 平面で z = 0 を、部品の無いレベルで z = 60 を捨てる
    expect( packedFrame( scene, viewer, createStage( viewer, { planes: Z10 } ), node, 1 ).count ).toBe( 1 );

    // 2 つ目の部品がインスタンスの座標系の z = +15 にある群: 1 つ目の箱は外でも 2 つ目が内側なので残す
    const two = partsNode( scene, 2, [ { transform: translation( 0, 0, 0 ) }, { transform: translation( 0, 0, 15 ) } ] );
    two.setInstanceTransform( 0, translation( 0, 0, 0 ) );
    two.setCount( 1 );
    scene.addNode( two );
    viewer.frame_number = 2;
    scene.updateNodeFrame( createStage( viewer, { planes: Z10 } ) );
    expect( scene._renderables.filter( r => r.node === two ).map( r => r.instance_count ) ).toEqual( [ 1, 1 ] );
} );


// --- 群まるごとのカリング -----------------------------------------------

// 平面 z = 100 の手前は外。z = 0 と z = 20 の箱を包む群の球もまるごと外
const Z100 = [ [0, 0, 1, -100] ];


/**
 * debug_stats を付けてフレームを集め、分類の後の描画数と捨てた数
 *
 * DebugStats への計上は描画 (GL が要る) の中の分類でしか起きないため、private の _classify_renderables を直接呼ぶ
 */
function classifiedStats( scene, viewer, stage, frame )
{
    viewer.debug_stats = { num_scene_renderables_drawn: 0, num_scene_renderables_culled: 0 };
    viewer.frame_number = frame;
    scene.updateNodeFrame( stage );
    scene._classify_renderables( stage, [], [] );
    return viewer.debug_stats;
}


test( "a group whose sphere is entirely outside the view drops every instance without testing them one by one", () => {
    const { scene, viewer } = createScene();
    const node = placedNode( scene, [ [0, 0, 0], [0, 0, 20] ] );
    scene.addNode( node );
    const pack = jest.spyOn( node._instance_buffer, "pack" );

    expect( packedFrame( scene, viewer, createStage( viewer, { planes: Z100 } ), node, 1 ).count ).toBe( 0 );
    expect( pack ).not.toHaveBeenCalled();
} );


// Renderable が出ないので Scene の群の球の判定には届かない。群ごとに 1 と数える
test( "each group culled as a whole counts as one culled scene renderable", () => {
    const { scene, viewer } = createScene();
    scene.addNode( placedNode( scene, [ [0, 0, 0], [0, 0, 20] ] ) );
    scene.addNode( placedNode( scene, [ [3, 0, 1], [3, 0, 2] ] ) );
    const stage = createStage( viewer, { planes: Z100 } );

    expect( classifiedStats( scene, viewer, stage, 1 ) ).toEqual( { num_scene_renderables_drawn: 0, num_scene_renderables_culled: 2 } );
    // 平面 z = 10 では 1 つ目の群が z = 20 の箱を描き、2 つ目だけがまるごと外。前のフレームの 2 は持ち越さない
    expect( classifiedStats( scene, viewer, createStage( viewer, { planes: Z10 } ), 2 ) ).toEqual( { num_scene_renderables_drawn: 1, num_scene_renderables_culled: 1 } );
} );


test( "a group that comes back into the same view as its last pack packs again", () => {
    const { scene, viewer } = createScene();
    const node = placedNode( scene, [ [0, 0, 0], [0, 0, 20] ] );
    scene.addNode( node );

    expect( packedFrame( scene, viewer, createStage( viewer, { planes: Z10 } ), node, 1 ).count ).toBe( 1 );
    expect( packedFrame( scene, viewer, createStage( viewer, { planes: Z100 } ), node, 2 ).count ).toBe( 0 );
    // カメラ位置・平面・形が 1 フレーム目の pack と同じでも、捨てた後なので詰め直す
    expect( packedFrame( scene, viewer, createStage( viewer, { planes: Z10 } ), node, 3 ).count ).toBe( 1 );
} );


// 影のベイク判定は version を畳み込むので、外にいる間 version が進み続けると毎フレーム焼き直す
test( "a group that stays outside the view advances the buffer version only when it leaves", () => {
    const { scene, viewer } = createScene();
    const node = placedNode( scene, [ [0, 0, 0], [0, 0, 20] ] );
    scene.addNode( node );
    const buffer = node._instance_buffer;
    packedFrame( scene, viewer, createStage( viewer, { planes: Z10 } ), node, 1 );

    const before = buffer.version;
    packedFrame( scene, viewer, createStage( viewer, { planes: Z100 } ), node, 2 );
    expect( buffer.version ).toBe( before + 1 );
    packedFrame( scene, viewer, createStage( viewer, { planes: Z100 } ), node, 3 );
    expect( buffer.version ).toBe( before + 1 );
} );


// z = 0 と z = 2 の箱を包む群の球は、平面 z = 10 の完全に外で、カスケード 0 の中
test( "a group outside the main view but inside a cascade is packed for the shadow pass only", () => {
    const { scene, viewer } = createScene();
    castShadows( viewer );
    const node = placedNode( scene, [ [0, 0, 0], [0, 0, 2] ] );
    scene.addNode( node );
    const stage = createStage( viewer, { planes: Z10 } );

    const stats = classifiedStats( scene, viewer, stage, 1 );
    const renderable = scene._renderables.find( r => r.node === node );
    expect( [ renderable.instance_count, renderable.instance_shadow_count, renderable.view_mask ] ).toEqual( [ 0, 2, 0b10 ] );
    // 主描画には出さず、捨てた数に入る
    expect( stats ).toEqual( { num_scene_renderables_drawn: 0, num_scene_renderables_culled: 1 } );
} );


// 群の球が主カメラの外の群は、レベルがいくつに分かれても群として 1 と数える。主カメラに入る群は、影だけのレベルがあっても数えない
test( "a group outside the main view counts once as culled however many levels it fills, and a group in the main view counts none", () => {
    const { scene, viewer } = createScene();
    castShadows( viewer );
    viewer.camera.near = 1;
    // 焦点距離 4 px: 幾何誤差 0.25 m のレベルは箱の面までの距離が 1 m を超えると選ばれる
    const levels = () => [ 0, 0.25 ].map( geometric_error => ( { geometric_error, parts: [ { mesh: scene.createBoxMesh(), material: new PbrMaterial() } ] } ) );
    // カメラの中の z = 0 と、3 m の z = 3 でレベル 0 とレベル 1 に分かれる。群の球は平面 z = 10 の外で、カスケード 0 の中
    const shadow_only = new InstancedMeshNode( 2, { levels: levels() } );
    shadow_only.setInstanceTransform( 1, translation( 0, 0, 3 ) );
    shadow_only.setCount( 2 );
    // レベル 0 の z = 0 は影だけ、レベル 1 の z = 20 は主カメラの中
    const mixed = new InstancedMeshNode( 2, { levels: levels() } );
    mixed.setInstanceTransform( 1, translation( 0, 0, 20 ) );
    mixed.setCount( 2 );
    scene.addNode( shadow_only );
    scene.addNode( mixed );

    const stats = classifiedStats( scene, viewer, createStage( viewer, { planes: Z10 } ), 1 );
    expect( scene._renderables.map( r => [ r.node === shadow_only ? "shadow_only" : "mixed", r.instance_bucket, r.view_mask ] ) ).toEqual( [
        [ "shadow_only", 0, 0b10 ], [ "shadow_only", 1, 0b10 ], [ "mixed", 0, 0b10 ], [ "mixed", 1, 0b11 ],
    ] );
    expect( stats ).toEqual( { num_scene_renderables_drawn: 1, num_scene_renderables_culled: 1 } );
} );


// 影だけを落とす群がどのビューからも外れたら、影のパスにも残さない
test( "a group that was shadow-only and then leaves every view is dropped from the shadow pass too", () => {
    const { scene, viewer } = createScene();
    castShadows( viewer );
    const node = placedNode( scene, [ [0, 0, 0], [0, 0, 2] ] );
    scene.addNode( node );
    const buffer = node._instance_buffer;
    packedFrame( scene, viewer, createStage( viewer, { planes: Z10 } ), node, 1 );
    expect( buffer.bucketShadowCount( 0 ) ).toBe( 2 );

    node.setInstanceTransforms( 0, new Float32Array( [ ...translation( 0, 0, -20 ), ...translation( 0, 0, -22 ) ] ) );
    packedFrame( scene, viewer, createStage( viewer, { planes: Z10 } ), node, 2 );
    expect( [ buffer.bucketCount( 0 ), buffer.bucketShadowCount( 0 ), buffer.bucketViewMask( 0 ) ] ).toEqual( [ 0, 0, 0 ] );
    expect( scene._renderables.find( r => r.node === node ) ).toBeUndefined();

    // 外にいる間は世代を進めない (影のベイク判定が毎フレーム焼き直さない)
    const version = buffer.version;
    packedFrame( scene, viewer, createStage( viewer, { planes: Z10 } ), node, 3 );
    expect( buffer.version ).toBe( version );
} );


// z = -20 と z = -22 の箱を包む群の球は、平面 z = 10 の外で、カスケードの受光側の向こう
test( "a group outside the main view and every cascade is dropped as a whole", () => {
    const { scene, viewer } = createScene();
    castShadows( viewer );
    const node = placedNode( scene, [ [0, 0, -20], [0, 0, -22] ] );
    scene.addNode( node );
    const pack = jest.spyOn( node._instance_buffer, "pack" );

    const stats = classifiedStats( scene, viewer, createStage( viewer, { planes: Z10 } ), 1 );
    expect( scene._renderables.find( r => r.node === node ) ).toBeUndefined();
    expect( pack ).not.toHaveBeenCalled();
    expect( stats ).toEqual( { num_scene_renderables_drawn: 0, num_scene_renderables_culled: 1 } );
} );


test( "a group outside the main view is dropped in a frame first collected by the pick stage", () => {
    const { scene, viewer } = createScene();
    const node = placedNode( scene, [ [0, 0, 0], [0, 0, 2] ] );
    scene.addNode( node );
    viewer.camera.volume_planes = Z10;

    // ピックの視体積は全空間でも、主カメラの平面 z = 10 で群ごと捨てる
    expect( packedFrame( scene, viewer, createStage( viewer, { target: "RID" } ), node, 1 ).count ).toBe( 0 );
    expect( scene._renderables.find( r => r.node === node ) ).toBeUndefined();
} );


test( "a group without a sphere is never culled as a whole", () => {
    const { scene, viewer } = createScene();
    const node = placedNode( scene, [ [0, 0, 0], [0, 0, 2] ] );
    const [ level ] = node.levels;
    node.removeLevel( 0 );
    node.addLevel( { geometric_error: 0, parts: [ { ...level.parts[0], material_hook: new MaterialHook( { vertex_glsl: "void vertex( inout VertexInputs v ) { v.position.z += 1.0; }" } ) } ] } );
    scene.addNode( node );
    expect( packedFrame( scene, viewer, createStage( viewer, { planes: Z10 } ), node, 1 ).count ).toBe( 2 );
} );


// --- variant の解決 -----------------------------------------------------

test( "instanced nodes resolve instancing variants for both the model and RID programs", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );

    const instanced_a = createInstancedNode( scene );
    const instanced_b = createInstancedNode( scene );
    const plain = new MeshNode( scene.createBoxMesh(), new PbrMaterial() );
    instanced_a.setCount( 1 );
    instanced_b.setCount( 1 );
    scene.addNode( instanced_a );
    scene.addNode( instanced_b );
    scene.addNode( plain );

    scene.updateNodeFrame( stage );
    const [a, b, c] = scene._renderables;

    expect( a.model_material._options.has_instancing ).toBe( true );
    expect( a.rid_material._options.has_instancing ).toBe( true );
    expect( a.rid_material._options.rid_material ).toBe( true );
    expect( a.model_material ).not.toBe( c.model_material );
    expect( a.rid_material ).not.toBe( c.rid_material );
    expect( c.model_material._options.has_instancing ).toBeUndefined();

    // 同じ構成のインスタンスノードはプログラムを共有する
    expect( a.model_material ).toBe( b.model_material );
    expect( a.rid_material ).toBe( b.rid_material );
} );


test( "an instanced renderable is encoded as one instanced draw of instance_count records", () => {
    const { scene, viewer } = createScene();
    const node = placedNode( scene, [ [ 0, 0, 0 ], [ 1, 0, 0 ], [ 2, 0, 0 ] ] );
    scene.addNode( node );
    const stage = createStage( viewer, { encode: true } );
    scene.updateNodeFrame( stage );

    scene._draw_opaque_renderables( stage, [ scene._renderables[0] ] );

    expect( stage.encoded.map( e => [ e.renderable === scene._renderables[0], e.instances.count ] ) ).toEqual( [ [ true, 3 ] ] );
} );


test( "an instanced renderable adds the previous level's fade records before the bucket in the main pass and not in the pick pass", () => {
    const { scene, viewer } = createScene();
    const node = placedNode( scene, [ [ 0, 0, 0 ], [ 1, 0, 0 ], [ 2, 0, 0 ] ] );
    scene.addNode( node );
    const main = createStage( viewer, { encode: true } );
    const pick = createStage( viewer, { target: "RID", encode: true } );
    scene.updateNodeFrame( main );
    const renderable = scene._renderables[0];
    renderable.instance_fade_count = 3;
    const binding = jest.spyOn( node._instance_buffer, "vertexBinding" );

    scene._draw_opaque_renderables( main, [ renderable ] );
    // ピックの収集を通していないので、収集が入れる rid をここで入れる
    pick.onPushPrimitive( renderable, renderable.node );
    scene._draw_opaque_renderables( pick, [ renderable ] );

    expect( [ main.encoded[0].instances.count, pick.encoded[0].instances.count ] ).toEqual( [ 3 + 3, 3 ] );
    expect( binding.mock.calls.map( c => [ c[0], c[1] ] ) ).toEqual( [ [ renderable.instance_bucket, 3 ], [ renderable.instance_bucket, 0 ] ] );
} );


// --- ピック -------------------------------------------------------------

test( "_pickInstance returns the instance whose bounding sphere is nearest to the hit position", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );

    const node = createInstancedNode( scene, 4 );  // 単位箱 (境界球半径 sqrt(3)/2)
    node.setInstanceTransform( 0, translation( 0, 0, 0 ) );
    node.setInstanceTransform( 1, translation( 10, 0, 0 ) );
    node.setInstanceTransform( 2, translation( 20, 0, 0 ) );
    node.setInstanceTransform( 3, translation( 30, 0, 0 ) );
    node.setCount( 3 );  // 3 番は描かれないので候補にならない
    scene.addNode( node );
    scene.updateNodeFrame( stage );

    expect( node._pickInstance( [10.3, 0.1, -0.2] ) ).toBe( 1 );
    expect( node._pickInstance( [19.6, 0, 0] ) ).toBe( 2 );
    // どの球にも入らない位置は最近傍
    expect( node._pickInstance( [1000, 0, 0] ) ).toBe( 2 );

    // count 0 と通常の MeshNode は undefined
    node.setCount( 0 );
    expect( node._pickInstance( [0, 0, 0] ) ).toBeUndefined();
    expect( new MeshNode( scene.createBoxMesh(), new PbrMaterial() )._pickInstance( [0, 0, 0] ) ).toBeUndefined();
} );


test( "_pickInstance maps the GOCS position through the node world matrix and honours instance scale", () => {
    const { scene, viewer } = createScene();
    const stage = createStage( viewer );

    const group = new Node();
    group.setLocalPosition( [100, 0, 0] );
    const node = createInstancedNode( scene, 2 );
    node.setLocalPosition( [0, 50, 0] );
    // 0 番は 5 倍の大きな箱 (半径 ~4.33)、1 番は原点から 3m の小さな箱 (半径 ~0.87)
    node.setInstanceTransform( 0, translation( 0, 0, 0, 5 ) );
    node.setInstanceTransform( 1, translation( 3, 0, 0 ) );
    node.setCount( 2 );
    group.addChild( node );
    scene.addNode( group );
    scene.updateNodeFrame( stage );

    // ノードローカル (2, 0, 0): 0 番の球の中 (最近傍中心は 1 番だが球には入らない)
    expect( node._pickInstance( [102, 50, 0] ) ).toBe( 0 );
    // ノードローカル (2.8, 0, 0): 両方の球に入り、中心が近い 1 番
    expect( node._pickInstance( [102.8, 50, 0] ) ).toBe( 1 );
} );



// ピックは同じフレームの収集を使い回すので、その後に外したノードを当てない
test( "a pick after removing nodes in the same frame does not hit the removed nodes", () => {
    const { scene, viewer } = createScene();
    const instanced = createInstancedNode( scene, 1 );
    instanced.setCount( 1 );
    const plain = new MeshNode( scene.createBoxMesh(), new PbrMaterial() );
    const kept = new MeshNode( scene.createBoxMesh(), new PbrMaterial() );
    scene.addNode( instanced );
    scene.addNode( plain );
    scene.addNode( kept );
    scene.updateNodeFrame( createStage( viewer ) );

    scene.removeNode( instanced );
    scene.removeNode( plain );
    const pick = createStage( viewer, { target: "RID" } );
    scene.updateNodeFrame( pick );
    scene._classify_renderables( pick, [], [], [] );

    expect( pick.pushed ).toEqual( [ kept ] );
    expect( instanced._pickInstance( GeoMath.createVector3() ) ).toBeUndefined();
} );


test( "dispose deletes the instance buffers, keeps the instances and rebuilds the buffers when drawn again", () => {
    const { scene, viewer, stub } = createScene();
    const stage = createStage( viewer );
    const node = createInstancedNode( scene, 4 );
    node.setCount( 2 );
    node.setInstanceTransform( 1, translation( 5, 0, 0 ) );
    scene.addNode( node );
    scene.updateNodeFrame( stage );
    bindInstances( scene._renderables[0] );

    scene.removeNode( node );
    stub.clear();
    node.dispose();
    const deleted = stub.of( "deleteBuffer" ).map( c => c.args[0] ).filter( b => b !== null );
    expect( deleted.length ).toBeGreaterThan( 0 );
    expect( node.count ).toBe( 2 );

    // 木に戻して描くと作り直す
    scene.addNode( node );
    viewer.frame_number = 2;
    stub.clear();
    scene.updateNodeFrame( stage );
    bindInstances( scene._renderables[0] );
    expect( stub.of( "bufferData" ).length ).toBeGreaterThan( 0 );
} );


test( "a disposed mesh is rejected by the MeshNode constructor, MeshNode.setMesh and InstancedMeshNode.addLevel", () => {
    const { scene } = createScene();
    const disposed = scene.createBoxMesh();
    disposed.dispose();

    expect( () => new MeshNode( disposed, new PbrMaterial() ) ).toThrow( "disposed" );

    const live = scene.createBoxMesh();
    const node = new MeshNode( live, new PbrMaterial() );
    expect( () => node.setMesh( disposed ) ).toThrow( "disposed" );
    expect( node.mesh ).toBe( live );

    const group = partsNode( scene, 1, [ {} ] );
    expect( () => group.addLevel( { geometric_error: 1, parts: [ { mesh: disposed, material: new PbrMaterial() } ] } ) ).toThrow( "disposed" );
    expect( group.levels.length ).toBe( 1 );
} );
