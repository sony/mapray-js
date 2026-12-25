// メッシュの読み込み (MeshLoader / ワーカ / 頂点属性 / feature 数の上限)

import fs from "node:fs";
import path from "node:path";
import GeoMath from "../dist/es/GeoMath";
import Mesh from "../dist/es/Mesh";
import MeshLoader from "../dist/es/3dtiles/MeshLoader";
import Tiles3DScene from "../dist/es/3dtiles/Tiles3DScene";
import EventEmitter from "../dist/es/EventEmitter";
import Viewer from "../dist/es/Viewer";
import { sliceIndexAccessor, tightenIndexBuffer } from "../dist/es/3dtiles/sliceIndexAccessor";
import GltfTool from "../dist/es/gltf/Tool";
import { meshAttributeOptions } from "../dist/es/3dtiles/packVertexAttribute";
import { extractPrimitiveMaterial, effectiveAlphaCutoff } from "../dist/es/3dtiles/primitiveMaterial";
import { MaprayError } from "../dist/es/MaprayError";
import { splat_worker_client } from "../dist/es/splat/SplatWorkerClient";
import { createSceneMock, createGLEnvMock, flushMicrotasks, encodeJson, GLB_JSON, GLB_BIN, pad4, createGlbBytes, createMinimalGlb, createB3dmBytes, feature_table_json, postToMeshWorker, loadErrorFields, ROOT_TILESET_URL, resolveWithUrl } from "./helpers/tiles3d";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub, createCompressionDeviceStub } from "./mocks/glenv-stub.js";


// glTF マテリアル (baseColorFactor / alphaMode / doubleSided) を伝搬する
test( "extractPrimitiveMaterial keeps baseColorFactor and alphaMode", () => {
    const props = extractPrimitiveMaterial( {
        base_color: [0.2, 0.4, 0.6, 0.8],
        alpha_mode: "BLEND",
        alpha_cutoff: 0.3,
        double_sided: true,
    } );

    expect( props.base_color ).toEqual( [0.2, 0.4, 0.6, 0.8] );
    expect( props.alpha_mode ).toBe( "BLEND" );
    expect( props.alpha_cutoff ).toBe( 0.3 );
    expect( props.double_sided ).toBe( true );
    expect( effectiveAlphaCutoff( props ) ).toBe( 0 );
} );


// 既定値は glTF 2.0 仕様 Properties Reference の material / material.pbrMetallicRoughness による
test( "extractPrimitiveMaterial defaults missing material and enables MASK cutoff", () => {
    expect( extractPrimitiveMaterial( undefined ) ).toEqual( {
        base_color: [1, 1, 1, 1],
        alpha_mode: "OPAQUE",
        alpha_cutoff: 0.5,
        double_sided: false,
        unlit: false,
        metallic: 1,
        roughness: 1,
        emissive: [0, 0, 0],
        pbr_factors_declared: false,
    } );

    const mask = extractPrimitiveMaterial( { alpha_mode: "MASK", alpha_cutoff: 0.25 } );
    expect( mask.alpha_mode ).toBe( "MASK" );
    expect( effectiveAlphaCutoff( mask ) ).toBe( 0.25 );
} );


// gltf/Context も同じ検査で拒否する (ワーカへ直接届いた glb の最後の検査)。
// uri の無い buffer は GLB-stored Buffer の節により BIN chunk が必須
test( "gltf Tool.load rejects a glb with an inconsistent header or a missing BIN chunk", async () => {
    const mesh_json = {
        asset: { version: "2.0" }, scene: 0, scenes: [ { nodes: [ 0 ] } ], nodes: [ { mesh: 0 } ],
        meshes: [ { primitives: [ { attributes: { POSITION: 0 } } ] } ],
        buffers: [ { byteLength: 36 } ],
        bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: 36 } ],
        accessors: [ { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" } ],
    };
    const with_bin = createMinimalGlb( mesh_json, new Float32Array( 9 ).buffer );
    const content = await GltfTool.load( with_bin );
    expect( content.scenes ).toHaveLength( 1 );

    const json = pad4( new TextEncoder().encode( JSON.stringify( mesh_json ) ), 0x20 );
    await expect( GltfTool.load( createGlbBytes( [ { type: GLB_JSON, data: json } ], { version: 1 } ) ) ).rejects.toThrow( /glb: version 1/ );
    await expect( GltfTool.load( createGlbBytes( [ { type: GLB_JSON, data: json } ], { length: 12 + 8 + json.length + 1 } ) ) ).rejects.toThrow( /glb: length/ );
    await expect( GltfTool.load( createGlbBytes( [ { type: GLB_BIN, data: new Uint8Array( 36 ) }, { type: GLB_JSON, data: json } ] ) ) ).rejects.toThrow( /first chunk/ );

    await expect( GltfTool.load( createGlbBytes( [ { type: GLB_JSON, data: json } ] ) ) ).rejects.toThrow( /no uri and no BIN chunk/ );
} );


/** ビルド済みのメッシュ読み込みワーカを 1 メッセージ分だけ走らせ、応答を返す */
function loadMeshInWorker( mesh_type, buffer, extra = {} )
{
    return postToMeshWorker( {
        buffer, mesh_type,
        box_center: [ 0, 0, 0 ], box_size: [ 1, 1, 1 ],
        transform: GeoMath.setIdentity( GeoMath.createMatrix() ),
        max_texture_size: 4096,
        ...extra,
    } );
}


test( "the mesh worker attributes invalid b3dm feature tables to tiles_3d", async () => {
    const buffer = createB3dmBytes( createTriangleGlb(), {
        feature_json: feature_table_json( { RTC_CENTER: [ 1 ] } ),
    } );
    const message = await loadMeshInWorker( "b3dm", buffer );
    expect( message.error ).toMatchObject( { code: "parse_error", source: "tiles_3d" } );
} );


test( "the mesh worker attributes invalid embedded glTF to gltf", async () => {
    const buffer = createB3dmBytes( createMinimalGlb( {
        asset: { version: "2.0" },
        extensionsRequired: [ "UNKNOWN_extension" ],
    } ) );
    const message = await loadMeshInWorker( "b3dm", buffer );
    expect( message.error ).toMatchObject( { code: "unsupported_extension", source: "gltf" } );
} );


// splat の glb は MeshLoader が splat の worker へ回す。メッシュの worker に届いた splat (b3dm の中など) は読めない
test( "the mesh worker rejects a glTF that requires KHR_gaussian_splatting", async () => {
    const buffer = createB3dmBytes( createMinimalGlb( {
        asset: { version: "2.0" },
        extensionsUsed: [ "KHR_gaussian_splatting" ],
        extensionsRequired: [ "KHR_gaussian_splatting" ],
    } ) );
    const message = await loadMeshInWorker( "b3dm", buffer );
    expect( message.error ).toMatchObject( { code: "unsupported_extension", source: "gltf", feature: "KHR_gaussian_splatting" } );
} );


/** 三角形 1 枚 (POSITION だけ) の glb。東京付近の ECEF に置く (原点付近は itrfToGocs が退化する) */
function createTriangleGlb( { count = 3, bin_bytes, accessor = {}, buffer_view = {}, buffer_length } = {} )
{
    const base = [ -3959512.825675234, 3352520.7834948446, 3697479.6970841144 ];
    const positions = new Float32Array( [ ...base, base[0] + 1, base[1], base[2], base[0], base[1], base[2] + 1 ] );
    const bin = bin_bytes ?? positions.buffer;
    const json = {
        asset: { version: "2.0" }, scene: 0, scenes: [ { nodes: [ 0 ] } ], nodes: [ { mesh: 0 } ],
        meshes: [ { primitives: [ { attributes: { POSITION: 0 }, mode: 4 } ] } ],
        buffers: [ { byteLength: buffer_length ?? bin.byteLength } ],
        bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: bin.byteLength, ...buffer_view } ],
        accessors: [ { bufferView: 0, componentType: 5126, count, type: "VEC3", ...accessor } ],
    };
    return createMinimalGlb( json, bin );
}


// glTF 2.0「Buffer Views」「Accessing Data from Buffer Views」「GLB-stored Buffer」: bufferView は buffer に、
// accessor の byteOffset + (count-1)*stride + size は bufferView に収まり、BIN chunk は buffer の byteLength 以上
test( "the mesh worker rejects a glTF whose accessor or bufferView leaves its buffer", async () => {
    const ok = await loadMeshInWorker( "glb", createTriangleGlb() );
    expect( ok.error ).toBeUndefined();
    expect( new Float32Array( ok.model_data[0].vertices.positions.buffer ) ).toHaveLength( 9 );

    // インターリーブ: stride 16 で 3 要素は 0 + 2*16 + 12 = 44 バイトの bufferView に収まる
    const interleaved = await loadMeshInWorker( "glb", createTriangleGlb( { bin_bytes: new ArrayBuffer( 48 ), buffer_view: { byteLength: 44, byteStride: 16 } } ) );
    expect( interleaved.error ).toBeUndefined();

    const cases = [
        [ "count one element too many", { count: 4 }, /accessor 0 .* exceeds bufferView/ ],
        // 合計の上限 (Tiles3DSupport.MAX_GLTF_ACCESSOR_COUNT) は範囲検査より先に効き、exceeded_limit を付ける。理由コードの無い失敗は parse_error
        [ "huge count", { count: 1e9 }, /accessor count 1000000000 exceeds the limit/, "exceeded_limit" ],
        [ "count 2^32", { count: 4294967296 }, /exceeds the limit/, "exceeded_limit" ],
        [ "count just under the limit", { count: ( 1 << 25 ) }, /exceeds bufferView/ ],
        [ "count of the largest public PLATEAU tile seen (Sendai bridge LOD3 root)", { count: 18708963 }, /exceeds bufferView/ ],
        [ "count 0", { count: 0 }, /invalid count 0/ ],
        [ "negative count", { count: -1 }, /invalid count -1/ ],
        [ "fractional count", { count: 1.5 }, /invalid count 1.5/ ],
        [ "negative accessor byteOffset", { accessor: { byteOffset: -4 } }, /invalid byteOffset -4/ ],
        [ "accessor byteOffset pushes past the view", { accessor: { byteOffset: 12 } }, /exceeds bufferView/ ],
        [ "missing bufferView index", { accessor: { bufferView: 5 } }, /bufferView 5 does not exist/ ],
        [ "unknown componentType", { accessor: { componentType: 9999 } }, /unknown type\/componentType/ ],
        [ "unknown type", { accessor: { type: "VEC5" } }, /unknown type\/componentType/ ],
        [ "stride too wide for the view", { buffer_view: { byteStride: 16 } }, /exceeds bufferView/ ],
        [ "bufferView longer than the buffer", { buffer_view: { byteLength: 40 } }, /bufferView 0 .* exceeds buffer 0/ ],
        [ "bufferView offset pushes past the buffer", { buffer_view: { byteOffset: 4 } }, /exceeds buffer 0/ ],
        [ "negative bufferView byteLength", { buffer_view: { byteLength: -36 } }, /invalid byteOffset\/byteLength/ ],
        [ "negative bufferView byteOffset", { buffer_view: { byteOffset: -4 } }, /invalid byteOffset\/byteLength/ ],
        [ "buffer byteLength beyond the BIN chunk", { buffer_length: 1000 }, /BIN chunk .* shorter than byteLength 1000/ ],
        [ "buffer byteLength 0 under a 36-byte view", { buffer_length: 0 }, /exceeds buffer 0 \(0 bytes\)/ ],
        [ "negative buffer byteLength", { buffer_length: -1 }, /invalid byteLength/ ],
    ];
    for ( const [ name, options, pattern, code ] of cases ) {
        const message = await loadMeshInWorker( "glb", createTriangleGlb( options ) );
        expect( [ name, message.error?.message, message.model_data ] ).toEqual( [ name, expect.stringMatching( pattern ), undefined ] );
        expect( [ name, message.error?.code ] ).toEqual( [ name, code ?? "parse_error" ] );
    }
} );


test( "the mesh worker reports normal winding for the default transform", async () => {
    const message = await loadMeshInWorker( "glb", createTriangleGlb() );

    expect( message.error ).toBeUndefined();
    expect( message.model_data[0].front_face_reversed ).toBe( false );
} );


test( "the mesh worker reports reversed winding for a mirrored transform", async () => {
    const transform = GeoMath.setIdentity( GeoMath.createMatrix() );
    transform[0] = -1;
    const message = await loadMeshInWorker( "glb", createTriangleGlb(), { transform } );

    expect( message.error ).toBeUndefined();
    expect( message.model_data[0].front_face_reversed ).toBe( true );
} );


/**
 * 三角形 1 枚の glb。`accessors` と `bin` (bufferView は 4 バイト境界で並べた `views` のバイト列) を指定する。
 * POSITION は accessor 0、indices は `indices` があれば accessor 1
 */
function createAccessorGlb( { accessors, views, indices } )
{
    const offsets = [];
    let length = 0;
    for ( const view of views ) {
        offsets.push( length );
        length += Math.ceil( view.byteLength / 4 ) * 4;
    }
    const bin = new Uint8Array( Math.max( length, 4 ) );
    views.forEach( ( view, i ) => bin.set( new Uint8Array( view.buffer, view.byteOffset, view.byteLength ), offsets[i] ) );
    return createMinimalGlb( {
        asset: { version: "2.0" }, scene: 0, scenes: [ { nodes: [ 0 ] } ], nodes: [ { mesh: 0 } ],
        meshes: [ { primitives: [ { attributes: { POSITION: 0 }, indices, mode: 4 } ] } ],
        buffers: [ { byteLength: bin.byteLength } ],
        bufferViews: views.map( ( view, i ) => ( { buffer: 0, byteOffset: offsets[i], byteLength: view.byteLength } ) ),
        accessors,
    }, bin.buffer );
}


/** 東京付近へ平行移動して読み、POSITION と indices を返す (原点のままだと itrfToGocs が退化する) */
async function loadAccessorGlb( options )
{
    const transform = GeoMath.setIdentity( GeoMath.createMatrix() );
    [ transform[12], transform[13], transform[14] ] = [ -3959512.825675234, 3352520.7834948446, 3697479.6970841144 ];
    const message = await loadMeshInWorker( "glb", createAccessorGlb( options ), { transform } );
    if ( message.error ) {
        return message;
    }
    const primitive = message.model_data[0];
    const indices = primitive.indices;
    return {
        positions: [ ...new Float32Array( primitive.vertices.positions.buffer ) ],
        indices: indices ? [ ...new Uint16Array( indices.buffer, indices.byte_offset, indices.num_indices ) ] : undefined,
    };
}


const POSITIONS = new Float32Array( [ 1, 2, 3, 4, 5, 6, 7, 8, 9 ] );
const VEC3_FLOAT = { componentType: 5126, count: 3, type: "VEC3" };


// glTF 2.0 accessor.bufferView: 「When undefined, the accessor MUST be initialized with zeros」。
// sparse は bufferView の有無にかかわらず indices の要素を values で置き換える (「Sparse Accessors」)
test( "the mesh worker reads an accessor without bufferView as zeros and applies sparse substitutions", async () => {
    const explicit = ( values ) => loadAccessorGlb( { accessors: [ { bufferView: 0, ...VEC3_FLOAT } ], views: [ new Float32Array( values ) ] } );
    const sparse = ( { base } ) => ( {
        count: 1,
        indices: { bufferView: base ? 1 : 0, componentType: 5121 },
        values: { bufferView: base ? 2 : 1 },
    } );

    const zeros = await loadAccessorGlb( { accessors: [ { ...VEC3_FLOAT } ], views: [] } );
    expect( zeros ).toEqual( await explicit( [ 0, 0, 0, 0, 0, 0, 0, 0, 0 ] ) );

    const sparse_on_buffer_view = await loadAccessorGlb( {
        accessors: [ { bufferView: 0, ...VEC3_FLOAT, sparse: sparse( { base: true } ) } ],
        views: [ POSITIONS, new Uint8Array( [ 1 ] ), new Float32Array( [ 40, 50, 60 ] ) ],
    } );
    expect( sparse_on_buffer_view ).toEqual( await explicit( [ 1, 2, 3, 40, 50, 60, 7, 8, 9 ] ) );

    const sparse_on_zeros = await loadAccessorGlb( {
        accessors: [ { ...VEC3_FLOAT, sparse: { ...sparse( { base: false } ), count: 2, indices: { bufferView: 0, componentType: 5123 } } } ],
        views: [ new Uint16Array( [ 0, 2 ] ), new Float32Array( [ 1, 2, 3, 7, 8, 9 ] ) ],
    } );
    expect( sparse_on_zeros ).toEqual( await explicit( [ 1, 2, 3, 0, 0, 0, 7, 8, 9 ] ) );

    // 索引の accessor も同じ読み出しを通る (stride 付きの bufferView を密に詰め直したうえで置き換える)
    const sparse_indices = await loadAccessorGlb( {
        accessors: [ { bufferView: 0, ...VEC3_FLOAT }, { componentType: 5123, count: 3, type: "SCALAR",
                                                          sparse: { count: 2, indices: { bufferView: 1, componentType: 5125 }, values: { bufferView: 2 } } } ],
        views: [ POSITIONS, new Uint32Array( [ 1, 2 ] ), new Uint16Array( [ 1, 2 ] ) ],
        indices: 1,
    } );
    expect( sparse_indices.indices ).toEqual( [ 0, 1, 2 ] );
} );


test( "the mesh worker applies sparse substitutions over an interleaved bufferView", async () => {
    // 2 要素ごとに 4 バイトの詰め物を挟む (byteStride 16)
    const interleaved = new Float32Array( [ 1, 2, 3, -1, 4, 5, 6, -1, 7, 8, 9 ] );
    const glb = createAccessorGlb( {
        accessors: [ { bufferView: 0, ...VEC3_FLOAT, sparse: { count: 1, indices: { bufferView: 1, componentType: 5121 }, values: { bufferView: 2 } } } ],
        views: [ interleaved, new Uint8Array( [ 2 ] ), new Float32Array( [ 70, 80, 90 ] ) ],
    } );
    const json = JSON.parse( new TextDecoder().decode( new Uint8Array( glb, 20, new DataView( glb ).getUint32( 12, true ) ) ) );
    json.bufferViews[0].byteStride = 16;
    const bin = new Uint8Array( glb, 20 + new DataView( glb ).getUint32( 12, true ) + 8 );
    const transform = GeoMath.setIdentity( GeoMath.createMatrix() );
    [ transform[12], transform[13], transform[14] ] = [ -3959512.825675234, 3352520.7834948446, 3697479.6970841144 ];
    const message = await loadMeshInWorker( "glb", createMinimalGlb( json, bin.slice().buffer ), { transform } );

    expect( message.error ).toBeUndefined();
    const expected = await loadAccessorGlb( { accessors: [ { bufferView: 0, ...VEC3_FLOAT } ], views: [ new Float32Array( [ 1, 2, 3, 4, 5, 6, 70, 80, 90 ] ) ] } );
    expect( [ ...new Float32Array( message.model_data[0].vertices.positions.buffer ) ] ).toEqual( expected.positions );
} );


test.each( [
    [ "a sparse index outside the accessor", { count: 1, indices: { bufferView: 0, componentType: 5121 }, values: { bufferView: 1 } }, [ 3 ], /sparse index 3 outside its 3 elements/ ],
    [ "a sparse count above the accessor count", { count: 4, indices: { bufferView: 0, componentType: 5121 }, values: { bufferView: 1 } }, [ 0 ], /invalid sparse count 4/ ],
    [ "sparse indices pointing at a missing bufferView", { count: 1, indices: { bufferView: 9, componentType: 5121 }, values: { bufferView: 1 } }, [ 0 ], /bufferView 9 does not exist/ ],
    [ "sparse values without a bufferView", { count: 1, indices: { bufferView: 0, componentType: 5121 }, values: {} }, [ 0 ], /without a bufferView/ ],
    [ "sparse indices of a float componentType", { count: 1, indices: { bufferView: 0, componentType: 5126 }, values: { bufferView: 1 } }, [ 0 ], /sparse indices componentType 5126/ ],
    [ "sparse values longer than their bufferView", { count: 2, indices: { bufferView: 0, componentType: 5121 }, values: { bufferView: 1 } }, [ 0, 1 ], /sparse values .* exceeds its bufferView/ ],
] )( "the mesh worker reports %s as parse_error", async ( _name, jsparse, indices, pattern ) => {
    const message = await loadAccessorGlb( {
        accessors: [ { ...VEC3_FLOAT, sparse: jsparse } ],
        views: [ new Uint8Array( indices ), new Float32Array( [ 1, 2, 3 ] ) ],
    } );

    expect( message.model_data ).toBeUndefined();
    expect( message.error.message ).toMatch( pattern );
    expect( message.error.code ).toBe( "parse_error" );
} );


/** POSITION と NORMAL を持つ三角形 1 枚を `node` の変換で置いた glb を東京付近で読み、法線を返す */
async function loadNormals( { positions, normal, node = {} } )
{
    const normals = new Float32Array( [ ...normal, ...normal, ...normal ] );
    const bin = new Uint8Array( 72 );
    bin.set( new Uint8Array( new Float32Array( positions ).buffer ), 0 );
    bin.set( new Uint8Array( normals.buffer ), 36 );
    const glb = createMinimalGlb( {
        asset: { version: "2.0" }, scene: 0, scenes: [ { nodes: [ 0 ] } ], nodes: [ { mesh: 0, ...node } ],
        meshes: [ { primitives: [ { attributes: { POSITION: 0, NORMAL: 1 }, mode: 4 } ] } ],
        buffers: [ { byteLength: 72 } ],
        bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 36 } ],
        accessors: [ { bufferView: 0, ...VEC3_FLOAT }, { bufferView: 1, ...VEC3_FLOAT } ],
    }, bin.buffer );
    const transform = GeoMath.setIdentity( GeoMath.createMatrix() );
    [ transform[12], transform[13], transform[14] ] = [ -3959512.825675234, 3352520.7834948446, 3697479.6970841144 ];
    const message = await loadMeshInWorker( "glb", glb, { transform } );
    expect( message.error ).toBeUndefined();
    return [ ...new Float32Array( message.model_data[0].vertices.normals.buffer ).slice( 0, 3 ) ];
}


// 法線は変換行列の左上 3x3 の逆転置で変換する (面に垂直なまま保つ)。スケールを頂点と法線へ焼き込んだ glb と一致すること
test.each( [
    [ "a non-uniform scale", [ 1, 1, 10 ], [ 10, 0, 1 ] ],
    [ "a uniform scale", [ 3, 3, 3 ], [ 1, 0, 1 ] ],
    [ "a mirroring scale", [ -1, 1, 1 ], [ -1, 0, 1 ] ],
] )( "the mesh worker transforms normals under %s like a glb with the scale baked in", async ( _name, scale, baked_normal ) => {
    // 面 x + z = 0 上の三角形。法線は (1, 0, 1)/√2
    const positions = [ 0, 0, 0, 1, 0, -1, 0, 1, 0 ];
    const normal = [ Math.SQRT1_2, 0, Math.SQRT1_2 ];
    const length = Math.hypot( ...baked_normal );

    const scaled = await loadNormals( { positions, normal, node: { scale } } );
    const baked = await loadNormals( {
        positions: positions.map( ( v, i ) => v * scale[i % 3] ),
        normal: baked_normal.map( v => v / length ),
    } );

    scaled.forEach( ( v, i ) => expect( v ).toBeCloseTo( baked[i], 5 ) );
} );


// glTF 2.0「Scenes」: `scene` が既定シーン。未定義のときは scenes[0] を描く (どのシーンにも属さないノードは描かない)
test( "the mesh worker draws only the default glTF scene, or scenes[0] when scene is undefined", async () => {
    const base = [ -3959512.825675234, 3352520.7834948446, 3697479.6970841144 ];
    const positions = new Float32Array( [ ...base, base[0] + 1, base[1], base[2], base[0], base[1], base[2] + 1 ] );
    const glb = ( scene ) => createMinimalGlb( {
        asset: { version: "2.0" }, scene,
        scenes: [ { nodes: [ 0 ] }, { nodes: [ 1, 2 ] } ],
        nodes: [ { mesh: 0 }, { mesh: 0, translation: [ 0, 100, 0 ] }, { mesh: 0, translation: [ 0, 200, 0 ] }, { mesh: 0, translation: [ 0, 300, 0 ] } ],
        meshes: [ { primitives: [ { attributes: { POSITION: 0 }, mode: 4 } ] } ],
        buffers: [ { byteLength: positions.byteLength } ],
        bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: positions.byteLength } ],
        accessors: [ { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" } ],
    }, positions.buffer );
    const firstPositions = ( message ) => {
        expect( message.error ).toBeUndefined();
        return message.model_data.map( primitive => [ ...new Float32Array( primitive.vertices.positions.buffer ).slice( 0, 3 ) ] );
    };

    const scene0 = firstPositions( await loadMeshInWorker( "glb", glb( 0 ) ) );
    const scene1 = firstPositions( await loadMeshInWorker( "glb", glb( 1 ) ) );
    const undefined_scene = firstPositions( await loadMeshInWorker( "glb", glb( undefined ) ) );

    expect( scene0 ).toHaveLength( 1 );
    expect( scene1 ).toHaveLength( 2 );
    expect( scene1[0] ).not.toEqual( scene0[0] );
    expect( undefined_scene ).toEqual( scene0 );

    const out_of_range = await loadMeshInWorker( "glb", glb( 2 ) );
    expect( out_of_range.model_data ).toBeUndefined();
    expect( out_of_range.error.code ).toBe( "parse_error" );
} );


test( "gltf Tool.load caps the total accessor count and tags the error as exceeded_limit", async () => {
    const json = ( counts ) => ( {
        asset: { version: "2.0" }, scenes: [ { nodes: [] } ],
        accessors: counts.map( count => ( { bufferView: 0, componentType: 5126, count, type: "SCALAR" } ) ),
    } );
    await expect( GltfTool.load( json( [ 5, 4 ] ), { max_accessor_count: 9 } ) ).resolves.toBeDefined();
    await expect( GltfTool.load( json( [ 5, 4 ] ), {} ) ).resolves.toBeDefined();

    const rejection = GltfTool.load( json( [ 5, 4 ] ), { max_accessor_count: 8 } );
    await expect( rejection ).rejects.toThrow( /accessor count 9 exceeds the limit 8/ );
    await rejection.catch( error => {
        expect( error.code ).toBe( "exceeded_limit" );
        expect( error.feature ).toBe( "accessor_count" );
    } );
    await expect( GltfTool.load( json( [ 1e12 ] ), { max_accessor_count: 1 << 24 } ) ).rejects.toThrow( /resource|exceeds the limit/ );
} );


test.each( [
    [ "a missing count", {} ],
    [ "a negative count", { count: -1500 } ],
] )( "gltf Tool.load still caps the total accessor count when another accessor has %s", async ( _label, other ) => {
    const json = {
        asset: { version: "2.0" }, scenes: [ { nodes: [] } ],
        accessors: [ { bufferView: 0, componentType: 5126, count: 2000, type: "SCALAR" }, other ],
    };
    await expect( GltfTool.load( json, { max_accessor_count: 1000 } ) ).rejects.toThrow( /exceeds the limit 1000/ );
} );


test( "the mesh worker loads a padded b3dm and answers with an error for an inconsistent header", async () => {
    const glb = createTriangleGlb();
    const ft = feature_table_json( { BATCH_LENGTH: 0 } );

    const ok = await loadMeshInWorker( "b3dm", createB3dmBytes( glb, { feature_json: ft, trailing: 4 } ) );
    expect( ok.error ).toBeUndefined();
    expect( new Float32Array( ok.model_data[0].vertices.positions.buffer ) ).toHaveLength( 9 );

    const v2 = await loadMeshInWorker( "b3dm", createB3dmBytes( glb, { feature_json: ft, header: { version: 2 } } ) );
    expect( v2.error.message ).toMatch( /b3dm: version 2/ );
    expect( v2.model_data ).toBeUndefined();

    const no_bin = await loadMeshInWorker( "glb", createMinimalGlb( JSON.parse( new TextDecoder().decode( glb.slice( 20, 20 + new DataView( glb ).getUint32( 12, true ) ) ) ) ) );
    expect( no_bin.error.message ).toMatch( /no uri and no BIN chunk/ );
} );


test( "the mesh worker answers the EXT_mesh_features declarations it ignores for glb and b3dm", async () => {
    const triangle = createTriangleGlb();
    const json = JSON.parse( new TextDecoder().decode( triangle.slice( 20, 20 + new DataView( triangle ).getUint32( 12, true ) ) ) );
    json.extensionsUsed = [ "EXT_mesh_features" ];
    json.meshes[0].primitives[0].extensions = { EXT_mesh_features: { featureIds: [
        { featureCount: 1, texture: { index: 0 } },
        { featureCount: 1, nullFeatureId: 9 },
    ] } };
    const bin = new Float32Array( [ -3959512.825675234, 3352520.7834948446, 3697479.6970841144,
                                    -3959511.825675234, 3352520.7834948446, 3697479.6970841144,
                                    -3959512.825675234, 3352520.7834948446, 3697480.6970841144 ] ).buffer;
    const glb = createMinimalGlb( json, bin );
    const expected = [ "feature ID textures", "implicit feature IDs (offset / repeat)", "nullFeatureId" ];

    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        const from_glb = await loadMeshInWorker( "glb", glb );
        expect( from_glb.error ).toBeUndefined();
        expect( from_glb.unsupported_features ).toEqual( expected );

        const from_b3dm = await loadMeshInWorker( "b3dm", createB3dmBytes( glb, { feature_json: feature_table_json( { BATCH_LENGTH: 0 } ) } ) );
        expect( from_b3dm.error ).toBeUndefined();
        expect( from_b3dm.unsupported_features ).toEqual( expected );
    }
    finally {
        warn.mockRestore();
    }

    expect( ( await loadMeshInWorker( "glb", triangle ) ).unsupported_features ).toEqual( [] );
} );


test( "MeshLoader counts the meshes waiting for GPU upload per scene", () => {
    const loader = Object.create( MeshLoader.prototype );
    const scene_a = {};
    const scene_b = {};
    loader._pending = [ { scene: scene_a }, { scene: scene_b }, { scene: scene_a } ];
    loader._splat_scenes = [];

    expect( loader.getNumPending( scene_a ) ).toBe( 2 );
    expect( loader.getNumPending( scene_b ) ).toBe( 1 );
    expect( loader.getNumPending( {} ) ).toBe( 0 );
} );


test( "MeshLoader counts a splat tile as pending while the splat worker reads it", async () => {
    const { loader } = createMeshLoaderWithFakeWorkers( 1 );
    loader._glenv = { device: { supports_compute: true } };
    let fail;
    const load = jest.spyOn( splat_worker_client, "load" ).mockReturnValue( new Promise( ( _resolve, reject ) => { fail = reject; } ) );
    try {
        const scene = createLoaderSceneMock( 1024 );
        const content = createLoaderContentMock( { mesh_file_type: "glb", buffer_bytes: null } );
        content._buffer = createMinimalGlb( { asset: { version: "2.0" }, extensionsUsed: [ "KHR_gaussian_splatting" ] } );
        loader.update( scene, [ content ] );

        expect( load ).toHaveBeenCalledTimes( 1 );
        expect( loader.getNumPending( scene ) ).toBe( 1 );

        fail( new Error( "broken splat tile" ) );
        await flushMicrotasks();
        expect( loader.getNumPending( scene ) ).toBe( 0 );
        expect( content.getStatus() ).toBe( "FAILED" );
    }
    finally {
        load.mockRestore();
    }
} );


test( "MeshLoader fails a splat tile and stops counting it when the splat worker cannot start", async () => {
    const { loader } = createMeshLoaderWithFakeWorkers( 1 );
    loader._glenv = { device: { supports_compute: true } };
    const scene = createLoaderSceneMock( 1024 );
    const content = createLoaderContentMock( { mesh_file_type: "glb", buffer_bytes: null } );
    content._buffer = createMinimalGlb( { asset: { version: "2.0" }, extensionsUsed: [ "KHR_gaussian_splatting" ] } );

    // jsdom は Worker を持たないので、splat の worker は作れない
    expect( () => loader.update( scene, [ content ] ) ).not.toThrow();
    await flushMicrotasks();
    expect( content.getStatus() ).toBe( "FAILED" );
    expect( loader.getNumPending( scene ) ).toBe( 0 );
} );


// GLB BIN チャンク全体を GPU に載せない
test( "sliceIndexAccessor copies only the index accessor range", () => {
    // 先頭パディング + uint16×3 + 末尾ジャンク (埋め込み JPEG を模擬)
    const chunk = new ArrayBuffer( 256 );
    const view = new DataView( chunk );
    view.setUint16( 32, 0, true );
    view.setUint16( 34, 1, true );
    view.setUint16( 36, 2, true );
    view.setUint8( 200, 0xFF ); // trailing junk

    const sliced = sliceIndexAccessor( chunk, 32, 3, "@@_UNSIGNED_SHORT" );

    expect( sliced.byteLength ).toBe( 6 );
    expect( Array.from( new Uint16Array( sliced ) ) ).toEqual( [0, 1, 2] );
} );


test( "tightenIndexBuffer normalizes offset to zero for GPU upload", () => {
    const chunk = new ArrayBuffer( 1024 );
    new Uint16Array( chunk, 16, 3 ).set( [4, 5, 6] );

    const tight = tightenIndexBuffer( {
        buffer: chunk,
        byte_offset: 16,
        num_indices: 3,
        component_type: "@@_UNSIGNED_SHORT",
    } );

    expect( tight.buffer.byteLength ).toBe( 6 );
    expect( tight.byte_offset ).toBe( 0 );
    expect( Array.from( new Uint16Array( tight.buffer ) ) ).toEqual( [4, 5, 6] );
} );


test( "TileMeshBuilder.createMesh uploads only the index accessor bytes", () => {
    const { loader } = createMeshLoaderWithFakeWorkers( 1 );
    loader._builder._glenv = createGLEnvMock();

    const uploaded = [];
    const allocated = [];
    const gl = loader._builder._glenv.context;
    const orig_bufferData = gl.bufferData;
    gl.bufferData = ( target, size, usage ) => {
        allocated.push( { target, size } );
        return orig_bufferData( target, size, usage );
    };
    const orig_bufferSubData = gl.bufferSubData;
    gl.bufferSubData = ( target, offset, data ) => {
        uploaded.push( { target, offset, byteLength: data.byteLength,
                         values: Array.from( new Uint16Array( data.buffer, data.byteOffset, data.byteLength >> 1 ) ) } );
        return orig_bufferSubData( target, offset, data );
    };

    // 2KB チャンクの途中に index 3 個だけ置く (残りはジャンク)
    const chunk = new ArrayBuffer( 2048 );
    new Uint16Array( chunk, 100, 3 ).set( [0, 1, 2] );

    const content = createLoaderContentMock();
    const binary = {
        draw_mode: "@@_TRIANGLES",
        num_vertices: 3,
        vertices: {
            positions: { buffer: new Float32Array( [0, 0, 0, 1, 0, 0, 0, 1, 0] ).buffer },
        },
        indices: {
            buffer: chunk,
            byte_offset: 100,
            num_indices: 3,
            component_type: "@@_UNSIGNED_SHORT",
        },
    };

    const mesh_data = loader._builder.createMesh( content, binary, new Map() );

    const index_uploads = uploaded.filter( ( u ) => u.target === gl.ELEMENT_ARRAY_BUFFER );
    expect( index_uploads ).toHaveLength( 1 );
    expect( index_uploads[0].byteLength ).toBe( 6 );
    expect( index_uploads[0].offset ).toBe( 0 );
    expect( index_uploads[0].values ).toEqual( [ 0, 1, 2 ] );
    // 確保は 4 の倍数へ切り上げるので、転送したバイト数以上・その +3 以下
    const index_allocs = allocated.filter( ( a ) => a.target === gl.ELEMENT_ARRAY_BUFFER );
    expect( index_allocs ).toHaveLength( 1 );
    expect( index_allocs[0].size ).toBeGreaterThanOrEqual( 6 );
    expect( index_allocs[0].size ).toBeLessThanOrEqual( 6 + 3 );
    expect( mesh_data.triangle_indices.buffer.byteLength ).toBe( 6 );
    expect( mesh_data.triangle_indices.byte_offset ?? 0 ).toBe( 0 );

    loader.dispose();
} );


// COLOR_0 の normalized を worker→Mesh まで落とさない
test( "packVertexAttribute preserves normalized for UNSIGNED_BYTE COLOR_0", () => {
    const colors = new Uint8Array( [255, 128, 0, 255, 0, 255, 0, 255] );
    const packed = MeshLoader.packVertexAttribute( {
        element_count: 2,
        normalized: true,
        buffer: {
            binary: colors.buffer,
            byte_offset: 0,
            byte_stride: 4,
            num_components: 4,
            component_type: "@@_UNSIGNED_BYTE",
        },
    } );

    expect( packed.normalized ).toBe( true );
    expect( packed.component_type ).toBe( "@@_UNSIGNED_BYTE" );
    expect( packed.byte_stride ).toBe( 4 );
    expect( Array.from( new Uint8Array( packed.buffer ) ) ).toEqual( Array.from( colors ) );
} );


test( "packVertexAttribute defaults normalized to false when omitted", () => {
    const colors = new Uint8Array( [1, 2, 3, 4] );
    const packed = MeshLoader.packVertexAttribute( {
        element_count: 1,
        buffer: {
            binary: colors.buffer,
            byte_offset: 0,
            byte_stride: 4,
            num_components: 4,
            component_type: "@@_UNSIGNED_BYTE",
        },
    } );

    expect( packed.normalized ).toBe( false );
} );


test( "meshAttributeOptions forwards normalized for Mesh.addAttribute", () => {
    expect( meshAttributeOptions( {
        byte_stride: 4,
        byte_offset: 0,
        normalized: true,
    } ) ).toEqual( {
        byte_stride: 4,
        byte_offset: 0,
        normalized: true,
    } );
} );


test( "TileMeshBuilder.createMesh sets vertex color attribute normalized", () => {
    const { loader } = createMeshLoaderWithFakeWorkers( 1 );
    loader._builder._glenv = createGLEnvMock();

    const content = createLoaderContentMock();
    const binary = {
        draw_mode: "@@_TRIANGLES",
        num_vertices: 3,
        vertices: {
            positions: { buffer: new Float32Array( 9 ).buffer },
            vertex_colors: {
                buffer: new Uint8Array( [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255] ).buffer,
                byte_stride: 4,
                byte_offset: 0,
                num_components: 4,
                component_type: "@@_UNSIGNED_BYTE",
                normalized: true,
            },
        },
    };

    const mesh_data = loader._builder.createMesh( content, binary, new Map() );
    const color_attr = mesh_data.mesh.attribute_data["a_vertex_color"];

    expect( mesh_data.has_vertex_color ).toBe( true );
    expect( color_attr ).toBeDefined();
    expect( color_attr.normalized ).toBe( true );

    loader.dispose();
} );


// MeshLoader はシーン間で共有される。update() がキューを丸ごと上書きして他シーンの要求を消す、または開始できない要求を掴んだスロットが
// LOADING のまま漏れると、複数シーンの同時読み込みが完全停止する。

const created_loaders = [];

afterEach( () => {
    for ( const dispose of created_loaders.splice( 0 ) ) {
        dispose();
    }
} );

function createMeshLoaderWithFakeWorkers( thread_count, glenv = createFeatureLimitGlenv( 16384 ), is_rendering_lost = () => false )
{
    const workers = [];
    const revoked = [];
    class FakeWorker {
        constructor( url ) {
            this.url = url;
            this.posted = [];
            this.terminated = false;
            workers.push( this );
        }
        postMessage( msg ) { this.posted.push( msg ); }
        terminate() { this.terminated = true; }
    }
    let num_urls = 0;
    const stubbed = ( fn ) => {
        const saved = {
            Worker: global.Worker,
            createObjectURL: global.URL.createObjectURL,
            revokeObjectURL: global.URL.revokeObjectURL,
            cancelAnimationFrame: global.cancelAnimationFrame,
        };
        global.Worker = FakeWorker;
        global.URL.createObjectURL = () => `blob:fake-${num_urls++}`;
        global.URL.revokeObjectURL = ( url ) => { revoked.push( url ); };
        if ( typeof global.cancelAnimationFrame !== "function" ) {
            global.cancelAnimationFrame = () => {};
        }
        try {
            return fn();
        }
        finally {
            global.Worker = saved.Worker;
            global.URL.createObjectURL = saved.createObjectURL;
            global.URL.revokeObjectURL = saved.revokeObjectURL;
            global.cancelAnimationFrame = saved.cancelAnimationFrame;
        }
    };
    const loader = stubbed( () => new MeshLoader( glenv, thread_count, is_rendering_lost ) );
    created_loaders.push( () => stubbed( () => loader.dispose() ) );
    return { loader, workers, revoked, stubbed };
}


/** _startTask が触る最小限の content モック */
function createLoaderContentMock( { status = "NONE", buffer_bytes = 8, mesh_file_type = "b3dm", uri = "tile.b3dm", request_url } = {} )
{
    const identity = GeoMath.setIdentity( GeoMath.createMatrix() );
    const bounding_box = { getGOCSMatrix: () => identity, getTileMatrix: dst => dst, getCenter: () => [ 0, 0, 0 ], getTransform: () => identity };
    return {
        status_log: [],
        _status: status,
        _buffer: buffer_bytes === null ? undefined : new ArrayBuffer( buffer_bytes ),
        getStatus() { return this._status; },
        setStatus( v ) { this._status = v; this.status_log.push( v ); },
        getRequestedMeshBuffer() { return this._buffer; },
        setRequestedMeshBuffer( v ) { this._buffer = v; },
        getNode: () => ( {
            getBoundingBox: () => bounding_box,
            getTransform: () => identity,
        } ),
        getMeshFileType: () => mesh_file_type,
        uri,
        getRequestUrl: () => request_url,
        setLoadedMeshData( d ) { this._mesh_data = d; },
        getLoadedMeshData() { return this._mesh_data ?? []; },
        setBatchTable() {},
        setBatchTableBinary() {},
        setStructuralMetadata() {},
        setAttribution() {},
    };
}


function createLoaderSceneMock( max_texture_size, provider )
{
    return createSceneMock( undefined, { max_texture_size, provider } );
}


/** createLoaderSceneMock と同じ形で、loadError を load_errors に溜める */
function createLoadErrorMeshSceneMock( max_texture_size, provider )
{
    const scene = createLoaderSceneMock( max_texture_size, provider );
    return { scene, load_errors: scene.load_errors };
}


test( "MeshLoader keeps other scenes' requests when a scene updates", () => {
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    const scene_a = createLoaderSceneMock( 111 );
    const scene_b = createLoaderSceneMock( 222 );

    const a1 = createLoaderContentMock();
    loader.update( scene_a, [ a1 ] );          // スロット 1 本を a1 が占有
    expect( workers[0].posted.length ).toBe( 1 );
    expect( workers[0].posted[0].max_texture_size ).toBe( 111 );

    const b1 = createLoaderContentMock();
    loader.update( scene_b, [ b1 ] );          // b1 はキューで待つ
    loader.update( scene_a, [] );              // シーン A の次フレーム (要求なし)

    // 別シーンの update で B の要求が消えてはいけない
    expect( loader._queue.length ).toBe( 1 );
    expect( loader._queue[0].scene ).toBe( scene_b );
} );


// アプリ側の上限 0 は「上限なし」で、GPU の MAX_TEXTURE_SIZE は常に効く。上限は両者の小さい方
test( "MeshLoader caps the worker texture size at the smaller of the GPU MAX_TEXTURE_SIZE and the scene limit", () => {
    const postedFor = ( gpu_max, scene_max ) => {
        const { loader, workers } = createMeshLoaderWithFakeWorkers( 1, createFeatureLimitGlenv( gpu_max ) );
        loader.update( createLoaderSceneMock( scene_max ), [ createLoaderContentMock() ] );
        return workers[0].posted[0].max_texture_size;
    };

    expect( postedFor( 4096, 0 ) ).toBe( 4096 );
    expect( postedFor( 4096, 2048 ) ).toBe( 2048 );
    expect( postedFor( 4096, 8192 ) ).toBe( 4096 );
    // 描画の止まった iOS Safari は MAX_TEXTURE_SIZE に 0 を返す。そのときはシーンの上限だけ (0 ならワーカの上限だけ) が効く
    expect( postedFor( 0, 2048 ) ).toBe( 2048 );
    expect( postedFor( 0, 0 ) ).toBe( 0 );
} );


// GPU の対応 → ワーカに頼む圧縮。3D Tiles は sRGB のフォーマットを使わないので、BC は s3tc だけで選ぶ
// (s3tc があれば BC、無ければ etc があれば ETC2。s3tc_srgb は見ない。texture_compression_format の種類だけを試す)
test.each( [
    // texture_compression, texture_compression_format, s3tc, s3tc_srgb, etc, expected
    [ false, undefined, true,  true,  true,  null ],
    [ true,  undefined, false, false, false, null ],
    [ true,  undefined, true,  false, false, "bc" ],
    [ true,  undefined, true,  true,  false, "bc" ],
    [ true,  undefined, false, true,  false, null ],
    [ true,  undefined, false, false, true,  "etc2" ],
    [ true,  undefined, false, true,  true,  "etc2" ],
    [ true,  undefined, true,  false, true,  "bc" ],
    [ true,  undefined, true,  true,  true,  "bc" ],
    [ true,  "bc",      true,  false, true,  "bc" ],
    [ true,  "bc",      false, true,  true,  null ],
    [ true,  "etc2",    true,  true,  true,  "etc2" ],
    [ true,  "etc2",    true,  true,  false, null ],
] )( "on WebGL2 MeshLoader asks the worker for BC with s3tc alone, then ETC2 (compression %s, format %s, s3tc %s, s3tc_srgb %s, etc %s -> %s)",
     ( texture_compression, texture_compression_format, s3tc, s3tc_srgb, etc, expected ) => {
    const stub = createGLStub();
    const glenv = createGLEnvStub( stub, { _device: createCompressionDeviceStub( stub, { s3tc, s3tc_srgb, etc } ) } );
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1, glenv );
    loader.update( createSceneMock( undefined, { texture_compression, texture_compression_format } ), [ createLoaderContentMock() ] );
    expect( workers[0].posted[0].compress_format ).toBe( expected );
} );


// 圧縮を頼めないことの warning。期待値の文は 3D Tiles の選び方 ({ srgb: false }) の原因の句
describe( "the warning that tile textures are uploaded uncompressed", () => {
    const FEATURE = "3D Tiles texture compression";
    const compressionWarnings = scene => scene.load_errors.filter( e => e.feature === FEATURE );

    /** 2 つの content を 3 本のうち 2 本のワーカで同時に始める。圧縮の種類はそれぞれで選ぶ */
    function startTwo( device_extensions, scene_overrides )
    {
        const stub = createGLStub();
        const glenv = createGLEnvStub( stub, { _device: createCompressionDeviceStub( stub, device_extensions ) } );
        const { loader, workers } = createMeshLoaderWithFakeWorkers( 3, glenv );
        const scene = createSceneMock( undefined, scene_overrides );
        loader.update( scene, [ createLoaderContentMock(), createLoaderContentMock() ] );
        expect( workers.map( worker => worker.posted.length ) ).toEqual( [ 1, 1, 0 ] );
        return { loader, workers, scene };
    }

    test( "is logged once per tileset when the GPU has no compressed format", () => {
        const { loader, workers, scene } = startTwo( {}, { texture_compression: true } );
        expect( compressionWarnings( scene ).map( e => [ e.code, e.level, e.message ] ) ).toEqual( [
            [ "missing_capability", "warning",
              "tile textures are uploaded uncompressed because the GPU supports neither BC nor ETC2 compressed textures" ] ] );

        const other = createSceneMock( undefined, { texture_compression: true } );
        loader.update( other, [ createLoaderContentMock() ] );
        expect( workers[2].posted.length ).toBe( 1 );
        expect( compressionWarnings( other ).length ).toBe( 1 );
    } );

    test( "is not logged when the app turned compression off", () => {
        const { scene } = startTwo( {}, { texture_compression: false } );
        expect( compressionWarnings( scene ) ).toEqual( [] );
    } );

    test( "is not logged when the GPU has a compressed format", () => {
        const { scene } = startTwo( { etc: true }, { texture_compression: true } );
        expect( compressionWarnings( scene ) ).toEqual( [] );
    } );
} );


test( "MeshLoader assigns each queued request to its own scene", () => {
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 2 );
    const scene_a = createLoaderSceneMock( 111 );
    const scene_b = createLoaderSceneMock( 222 );

    loader.update( scene_a, [ createLoaderContentMock() ] );
    loader.update( scene_b, [ createLoaderContentMock() ] );

    // 各要求は自分のシーンの設定 (max_texture_size で識別) で投げられる
    expect( workers[0].posted[0].max_texture_size ).toBe( 111 );
    expect( workers[1].posted[0].max_texture_size ).toBe( 222 );
} );


test( "MeshLoader does not leak the worker slot on a request it cannot start", () => {
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    const scene = createLoaderSceneMock( 0 );

    // 既に LOADING の content は開始できない。掴んだままにするとスロットを潰す
    const busy = createLoaderContentMock( { status: "LOADING" } );
    loader.update( scene, [ busy ] );
    expect( workers[0].posted.length ).toBe( 0 );

    // スロットが漏れていなければ、次の要求は開始できる
    const ok = createLoaderContentMock();
    loader.update( scene, [ ok ] );
    expect( workers[0].posted.length ).toBe( 1 );
} );


test( "MeshLoader discards a detached (already transferred) buffer instead of posting it", () => {
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    const scene = createLoaderSceneMock( 0 );

    // 転送済みバッファ (byteLength 0)。postMessage するとワーカ内の
    // DataView が範囲外で例外になり、応答が来ずスロットが漏れる
    const stale = createLoaderContentMock();
    // 実際に detach する (ArrayBuffer.prototype.transfer は Node 21+)
    stale._buffer = new ArrayBuffer( 8 );
    stale._buffer.transfer();

    loader.update( scene, [ stale ] );
    expect( workers[0].posted.length ).toBe( 0 );
    expect( stale.getRequestedMeshBuffer() ).toBeUndefined();

    const ok = createLoaderContentMock();
    loader.update( scene, [ ok ] );
    expect( workers[0].posted.length ).toBe( 1 );
} );


test( "MeshLoader queues worker results and frees the slot before GPU consumption", () => {
    // 結果は保留キューへ入り、スロットは即座に次の解析へ回る (転送はペース制御)
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    const scene = createLoaderSceneMock( 0 );
    const c1 = createLoaderContentMock();
    const c2 = createLoaderContentMock();
    loader.update( scene, [ c1, c2 ] );
    expect( workers[0].posted.length ).toBe( 1 );

    workers[0].onmessage( { data: { model_data: [ {}, {} ] } } );

    // c1 はまだ消費されていないが、スロットは c2 の解析へ移っている
    expect( c1.getStatus() ).toBe( "LOADING" );
    expect( workers[0].posted.length ).toBe( 2 );
    expect( loader._pending.length ).toBe( 1 );
} );


test( "MeshLoader consumes pending results with per-primitive pacing and never drops them", () => {
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    const scene = createLoaderSceneMock( 0 );
    const c1 = createLoaderContentMock();
    loader.update( scene, [ c1 ] );

    let created = 0;
    loader._builder.createMesh = () => ( { mesh: { dispose() {} }, mesh_buffers: [], texture: undefined } );
    const orig = loader._builder.createMesh.bind( loader._builder );
    loader._builder.createMesh = ( ...a ) => { created++; return orig( ...a ); };

    workers[0].onmessage( { data: { model_data: [ {}, {}, {} ] } } );   // primitive 3 個

    // 予算 0 = 呼び出し 1 回につき最低 1 個 (進行保証) しか処理しない
    loader.__consumePendingResults( 0 );
    expect( created ).toBe( 1 );
    expect( c1.getStatus() ).toBe( "LOADING" );   // 完成まで LOADED にならない

    loader.__consumePendingResults( 0 );
    expect( created ).toBe( 2 );
    expect( c1.getStatus() ).toBe( "LOADING" );

    loader.__consumePendingResults( 0 );
    expect( created ).toBe( 3 );
    expect( c1.getStatus() ).toBe( "LOADED" );    // 3 個目で完成
    expect( c1.getLoadedMeshData().length ).toBe( 3 );
    expect( loader._pending.length ).toBe( 0 );
} );


// 転送待ちは到着順ではなくカメラに近い順。古い視点で要求した遠景が今の近景を待たせない
test( "MeshLoader uploads the pending result nearest to the camera first", () => {
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    const scene = createLoaderSceneMock( 0 );
    scene.camera_position = GeoMath.createVector3( [0, 0, 0] );

    const at = ( distance ) => {
        const content = createLoaderContentMock();
        const box = content.getNode().getBoundingBox();
        box.getDistance = () => distance;
        return content;
    };
    const far = at( 1000 );
    const near = at( 10 );
    loader.update( scene, [ far, near ] );

    loader._builder.createMesh = () => ( { mesh: { dispose() {} }, mesh_buffers: [], texture: undefined } );

    workers[0].onmessage( { data: { model_data: [ {} ] } } );   // far が先に届く
    workers[0].onmessage( { data: { model_data: [ {} ] } } );   // near
    expect( loader._pending.map( p => p.content ) ).toEqual( [ far, near ] );

    loader.__consumePendingResults( 0 );
    expect( near.getStatus() ).toBe( "LOADED" );
    expect( far.getStatus() ).toBe( "LOADING" );

    loader.__consumePendingResults( 0 );
    expect( far.getStatus() ).toBe( "LOADED" );
} );


// 生成途中の結果は、より近いものが届いても先頭に残す (部分生成を往復させない)
test( "MeshLoader finishes a partially uploaded result before a nearer one", () => {
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    const scene = createLoaderSceneMock( 0 );
    scene.camera_position = GeoMath.createVector3( [0, 0, 0] );

    const at = ( distance ) => {
        const content = createLoaderContentMock();
        content.getNode().getBoundingBox().getDistance = () => distance;
        return content;
    };
    const far = at( 1000 );
    const near = at( 10 );
    loader.update( scene, [ far, near ] );
    loader._builder.createMesh = () => ( { mesh: { dispose() {} }, mesh_buffers: [], texture: undefined } );

    workers[0].onmessage( { data: { model_data: [ {}, {} ] } } );   // far: primitive 2 個
    loader.__consumePendingResults( 0 );                            // 1 個だけ生成
    expect( far.getStatus() ).toBe( "LOADING" );

    workers[0].onmessage( { data: { model_data: [ {} ] } } );       // near が届く
    loader.__consumePendingResults( 0 );
    expect( far.getStatus() ).toBe( "LOADED" );
    expect( near.getStatus() ).toBe( "LOADING" );
} );


test( "MeshLoader disposes partially built resources when the result becomes unnecessary", () => {
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    const scene = createLoaderSceneMock( 0 );
    const c1 = createLoaderContentMock();
    loader.update( scene, [ c1 ] );

    const disposables = [];
    loader._builder.createMesh = () => {
        const d = { count: 0, dispose() { ++this.count; } };
        disposables.push( d );
        return { mesh: d, mesh_buffers: [], texture: undefined };
    };

    workers[0].onmessage( { data: { model_data: [ {}, {}, {} ] } } );
    loader.__consumePendingResults( 0 );          // 1 個だけ生成
    expect( disposables.length ).toBe( 1 );

    // eviction が先に走った (status が LOADING でなくなった)
    c1.setStatus( "NONE" );
    loader.__consumePendingResults( 0 );

    // 部分生成分は破棄され、結果は捨てられる
    expect( disposables[0].count ).toBe( 1 );
    expect( loader._pending.length ).toBe( 0 );
    expect( c1.getStatus() ).toBe( "NONE" );
} );


test( "MeshLoader deletes the GL buffers and textures of a partially uploaded result that becomes unnecessary", () => {
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    const glenv = createGLEnvMock();
    const deleted_textures = [];
    const deleted_buffers = [];
    let num_handles = 0;
    glenv.context.createTexture = () => ( { id: num_handles++ } );
    glenv.context.createBuffer = () => ( { id: num_handles++ } );
    glenv.context.deleteTexture = ( handle ) => { deleted_textures.push( handle ); };
    glenv.context.deleteBuffer = ( handle ) => { deleted_buffers.push( handle ); };
    loader._builder._glenv = glenv;

    const scene = createLoaderSceneMock( 0 );
    const c1 = createLoaderContentMock();
    loader.update( scene, [ c1 ] );

    const image = { width: 2, height: 2 };
    const primitive = () => ( {
        draw_mode: "@@_TRIANGLES",
        num_vertices: 3,
        vertices: {
            positions: { buffer: new Float32Array( 9 ).buffer },
            texcoords: { buffer: new Float32Array( 6 ).buffer, num_components: 2, byte_stride: 8, byte_offset: 0, component_type: "@@_FLOAT" },
        },
        image,
    } );
    workers[0].onmessage( { data: { model_data: [ primitive(), primitive() ] } } );
    loader.__consumePendingResults( 0 );          // 1 個だけ生成

    const built = loader._pending[0].state.meshes[0];
    const texture_handle = built.texture.handle.handle;
    const buffer_handles = built.mesh_buffers.map( buffer => buffer.buffer.handle );
    expect( buffer_handles.length ).toBe( 2 );    // a_position と a_texcoord

    c1.setStatus( "NONE" );
    loader.__consumePendingResults( 0 );

    expect( deleted_textures ).toEqual( [ texture_handle ] );
    expect( deleted_buffers ).toEqual( buffer_handles );
    expect( loader._pending.length ).toBe( 0 );
} );


// アプリのリスナーの例外が _finalizeResult から抜けると、結果が待ちの先頭に残り、次のフレームで LOADED の content が破棄される
test( "MeshLoader keeps a content LOADED with its meshes when an app meshLoaded listener throws", () => {
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    // 本物の Tiles3DScene は tileset の読み込みと共有の MeshLoader を持つので、モックに登録と発火の本物のメソッドを付ける
    const scene = createLoaderSceneMock( 0 );
    scene._event_emitter = new EventEmitter();
    scene._load_mesh_set = new Set();
    scene.addLoadMesh = Tiles3DScene.prototype.addLoadMesh;
    scene.addEventListenerForMeshLoaded = Tiles3DScene.prototype.addEventListenerForMeshLoaded;
    scene._logListenerError = Tiles3DScene.prototype._logListenerError;
    scene.addEventListenerForMeshLoaded( () => { throw new Error( "listener failure" ); } );

    const content = createLoaderContentMock();
    loader.update( scene, [ content ] );
    const mesh = { count: 0, dispose() { ++this.count; } };
    loader._builder.createMesh = () => ( { mesh, mesh_buffers: [], texture: undefined } );
    workers[0].onmessage( { data: { model_data: [ {} ] } } );

    loader.__consumePendingResults( 0 );
    loader.__consumePendingResults( 0 );

    expect( content.status_log ).toEqual( [ "LOADING", "LOADED" ] );
    expect( mesh.count ).toBe( 0 );
    expect( scene._load_mesh_set.has( mesh ) ).toBe( true );
} );


// rendering_lost 中は新規の GPU 転送をしない。宙に浮かせず failed 扱いで捨てる
test( "MeshLoader does not upload to the GPU and fails pending results while rendering is lost", () => {
    let rendering_lost = false;
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1, undefined, () => rendering_lost );
    const scene = createLoaderSceneMock( 0 );
    const c1 = createLoaderContentMock();
    loader.update( scene, [ c1 ] );

    let created = 0;
    loader._builder.createMesh = () => { ++created; return { mesh: { dispose() {} }, mesh_buffers: [], texture: undefined }; };

    workers[0].onmessage( { data: { model_data: [ {} ] } } );
    rendering_lost = true;
    loader.__consumePendingResults( 0 );

    expect( created ).toBe( 0 );                   // GL 転送 (texImage2D/bufferData 相当) に入らない
    expect( c1.getStatus() ).toBe( "FAILED" );      // LOADING のまま宙に浮かせない
    expect( loader._pending.length ).toBe( 0 );
} );


test( "MeshLoader fails the content and reuses the slot on a worker error reply", () => {
    // ワーカ内で捕捉された読み込み失敗は { error } で返信される。
    // 黙って捨てると応答が来ず、壊れたタイルがスレッド数だけあると全ロードが停止する
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    const scene = createLoaderSceneMock( 0 );

    const poison = createLoaderContentMock();
    const next = createLoaderContentMock();
    loader.update( scene, [ poison, next ] );
    expect( workers[0].posted.length ).toBe( 1 );

    const silenced = jest.spyOn( console, "error" ).mockImplementation( () => {} );
    try {
        workers[0].onmessage( { data: { error: { code: "parse_error", message: "RangeError: Offset is outside the bounds of the DataView" } } } );
    }
    finally {
        silenced.mockRestore();
    }

    expect( poison.getStatus() ).toBe( "FAILED" );
    expect( poison.getRequestedMeshBuffer() ).toBeUndefined();
    expect( workers[0].posted.length ).toBe( 2 );   // スロットが次の要求へ回る
} );


test( "MeshLoader does not log a worker error that arrives after the scene was removed", () => {
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    const scene = createLoaderSceneMock( 0 );
    let canceled = false;
    scene.isCanceled = () => canceled;

    const content = createLoaderContentMock();
    loader.update( scene, [ content ] );
    expect( workers[0].posted.length ).toBe( 1 );

    canceled = true;
    workers[0].onmessage( { data: {
        error: { code: "parse_error", message: "invalid glb" },
        gltf_errors: [ { code: "parse_error", message: "skipped an accessor" } ],
    } } );

    expect( content.getStatus() ).toBe( "FAILED" );
    expect( scene.load_errors ).toEqual( [] );
} );


const GLTF_WITH_EXTERNAL_BUFFER = {
    asset: { version: "2.0" },
    buffers: [ { byteLength: 12, uri: "mesh.bin" } ],
    images: [ { uri: "textures/diffuse.png" }, { uri: "data:image/png;base64,AA==" } ],
};


// .gltf (JSON) はワーカが fetch できないので、外部 buffers[]/images[].uri は MeshLoader (メインスレッド) が scene.provider 経由で先に取得して渡す。
// パスは content の正規化済み request URL のディレクトリが基準 (data: URI は対象外)。
test( "MeshLoader prefetches gltf external buffers/images through scene.provider before posting to the worker", async () => {
    const requested = [];
    const provider = {
        requestContent: ( uri ) => { requested.push( uri ); return Promise.resolve( new ArrayBuffer( 4 ) ); },
    };
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    const scene = createLoaderSceneMock( 0, provider );
    const content = createLoaderContentMock( {
        mesh_file_type: "gltf",
        uri: "model/scene.gltf",
        request_url: "tileset/model/scene.gltf",
        buffer_bytes: null,
    } );
    content.setRequestedMeshBuffer( encodeJson( GLTF_WITH_EXTERNAL_BUFFER ) );

    loader.update( scene, [ content ] );
    expect( workers[0].posted.length ).toBe( 0 );   // まだ provider からの応答待ち

    await flushMicrotasks();

    expect( requested.sort() ).toEqual( [ "tileset/model/mesh.bin", "tileset/model/textures/diffuse.png" ] );
    expect( workers[0].posted.length ).toBe( 1 );
    expect( Object.keys( workers[0].posted[0].external_resources ).sort() )
        .toEqual( [ "mesh.bin", "textures/diffuse.png" ] );
} );


// glb も外部 uri を持てる (glTF 2.0 仕様 GLB File Format Specification)。b3dm は埋め込みの glb の JSON chunk を見る
test.each( [
    [ "glb", "model/scene.glb", ( json ) => createMinimalGlb( json ) ],
    [ "b3dm", "model/scene.b3dm", ( json ) => createB3dmBytes( createMinimalGlb( json ) ) ],
] )( "MeshLoader prefetches %s external buffers/images through scene.provider before posting to the worker", async ( mesh_file_type, uri, build ) => {
    const requested = [];
    const provider = {
        requestContent: ( request ) => { requested.push( request ); return Promise.resolve( new ArrayBuffer( 4 ) ); },
    };
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    const scene = createLoaderSceneMock( 0, provider );
    const content = createLoaderContentMock( { mesh_file_type, uri, request_url: `tileset/${uri}`, buffer_bytes: null } );
    content.setRequestedMeshBuffer( build( GLTF_WITH_EXTERNAL_BUFFER ) );

    loader.update( scene, [ content ] );
    await flushMicrotasks();

    expect( requested.sort() ).toEqual( [ "tileset/model/mesh.bin", "tileset/model/textures/diffuse.png" ] );
    expect( workers[0].posted.length ).toBe( 1 );
    expect( Object.keys( workers[0].posted[0].external_resources ).sort() )
        .toEqual( [ "mesh.bin", "textures/diffuse.png" ] );
} );


// 外部 uri を持たない glb は、取得を待たずにその場でワーカへ投げる (大多数のタイルの読み込みを遅らせない)
test( "MeshLoader posts a glb without external uris to the worker without waiting for the provider", () => {
    const provider = { requestContent: jest.fn() };
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    const scene = createLoaderSceneMock( 0, provider );
    const content = createLoaderContentMock( { mesh_file_type: "glb", uri: "model/scene.glb", request_url: "tileset/model/scene.glb", buffer_bytes: null } );
    content.setRequestedMeshBuffer( createMinimalGlb( { asset: { version: "2.0" }, buffers: [ { byteLength: 4 } ] } ) );

    loader.update( scene, [ content ] );

    expect( workers[0].posted.length ).toBe( 1 );
    expect( provider.requestContent ).not.toHaveBeenCalled();
} );


// glTF の buffers[].uri / images[].uri は glTF ファイルの場所 (content の記録した URL) が基準。
// 列は [uri, glTF が相対パスのとき, glTF が絶対 URL のとき]。data: は取得しない
const GLTF_EXTERNAL_URLS = [
    [ "a.bin",                      "tileset/model/a.bin",                    "https://host.example/m/a.bin" ],
    [ "./a.bin",                    "tileset/model/a.bin",                    "https://host.example/m/a.bin" ],
    [ "../a.bin",                   "tileset/a.bin",                          "https://host.example/a.bin" ],
    [ "/x/a.bin",                   "/x/a.bin",                               "https://host.example/x/a.bin" ],
    [ "//host.example/a.bin",       "//host.example/a.bin",                   "https://host.example/a.bin" ],
    [ "https://host.example/a.bin", "https://host.example/a.bin",             "https://host.example/a.bin" ],
    [ "HTTPS://Host.Example/A.bin", "https://host.example/A.bin",             "https://host.example/A.bin" ],
    [ "a.bin?v=1#f",                "tileset/model/a.bin?v=1#f",              "https://host.example/m/a.bin?v=1#f" ],
    [ "dir\\a.bin",                "tileset/model/dir/a.bin",                "https://host.example/m/dir/a.bin" ],
    [ "d/../a.bin?q=../x",          "tileset/model/a.bin?q=../x",             "https://host.example/m/a.bin?q=../x" ],
];


test( "MeshLoader resolves a gltf external resource uri against the gltf file", async () => {
    const resolveExternal = async ( request_url ) => {
        const requested = [];
        const provider = { requestContent: ( uri ) => { requested.push( uri ); return Promise.resolve( new ArrayBuffer( 4 ) ); } };
        const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
        const scene = createLoaderSceneMock( 0, provider );
        const content = createLoaderContentMock( { mesh_file_type: "gltf", uri: "scene.gltf", request_url, buffer_bytes: null } );
        content.setRequestedMeshBuffer( encodeJson( {
            asset: { version: "2.0" },
            buffers: [ ...GLTF_EXTERNAL_URLS.map( ( [ uri ] ) => ( { byteLength: 4, uri } ) ), { byteLength: 4, uri: "data:application/octet-stream;base64,AAAAAA==" } ],
        } ) );

        loader.update( scene, [ content ] );
        await flushMicrotasks();
        expect( workers[0].posted.length ).toBe( 1 );
        return requested;
    };

    const relative = await resolveExternal( "tileset/model/scene.gltf" );
    const absolute = await resolveExternal( "https://host.example/m/scene.gltf" );
    expect( GLTF_EXTERNAL_URLS.map( ( [ uri ], i ) => [ uri, relative[i], absolute[i] ] ) ).toEqual( GLTF_EXTERNAL_URLS );
    expect( relative ).toHaveLength( GLTF_EXTERNAL_URLS.length );

    // 表の値は、URL が uri を glTF の URL に対して解いた結果と同じ資源を指す
    expect( GLTF_EXTERNAL_URLS.map( ( [ uri, rel, abs ] ) => [ uri, new URL( rel, ROOT_TILESET_URL ).href, abs ] ) ).toEqual(
        GLTF_EXTERNAL_URLS.map( ( [ uri ] ) => [ uri, resolveWithUrl( [ "tileset/model/scene.gltf" ], uri ), resolveWithUrl( [ "https://host.example/m/scene.gltf" ], uri ) ] ) );
} );


// 敵対データへの防御と対になる、通常の取得失敗への防御: provider が取得できなければ
// そのタイルだけ FAILED にしてスロットを戻す (ワーカへは投げない)。
test( "MeshLoader fails the content when a gltf external resource fetch fails, without posting to the worker", async () => {
    const provider = { requestContent: () => Promise.resolve( null ) };
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    const { scene, load_errors } = createLoadErrorMeshSceneMock( 0, provider );
    const content = createLoaderContentMock( {
        mesh_file_type: "gltf", uri: "scene.gltf", request_url: "scene.gltf", buffer_bytes: null,
    } );
    content.setRequestedMeshBuffer( encodeJson( GLTF_WITH_EXTERNAL_BUFFER ) );

    const silenced = jest.spyOn( console, "error" ).mockImplementation( () => {} );
    try {
        loader.update( scene, [ content ] );
        await flushMicrotasks();
    }
    finally {
        silenced.mockRestore();
    }

    expect( content.getStatus() ).toBe( "FAILED" );
    expect( content.getRequestedMeshBuffer() ).toBeUndefined();
    expect( workers[0].posted.length ).toBe( 0 );
    expect( load_errors ).toHaveLength( 1 );
    expect( load_errors[0].code ).toBe( "fetch_error" );
    expect( load_errors[0].level ).toBe( "warning" );
} );


// glTF 2.0「URIs」が必須とするのは data: と相対パス。file: 等は provider へ渡さず rejected_url で止める
test( "MeshLoader does not fetch a gltf external resource uri with a disallowed scheme and reports rejected_url", async () => {
    const cases = [ "file:///etc/passwd", "javascript:alert(1)", "FILE:///x.bin", "ftp://host/x.bin", "a:b/x.bin" ];
    for ( const uri of cases ) {
        const requested = [];
        const provider = { requestContent: ( u ) => { requested.push( u ); return Promise.resolve( new ArrayBuffer( 4 ) ); } };
        const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
        const { scene, load_errors } = createLoadErrorMeshSceneMock( 0, provider );
        const content = createLoaderContentMock( { mesh_file_type: "gltf", uri: "scene.gltf", request_url: "tileset/scene.gltf", buffer_bytes: null } );
        content.setRequestedMeshBuffer( encodeJson( {
            asset: { version: "2.0" }, buffers: [ { byteLength: 4, uri: "ok.bin" }, { byteLength: 4, uri } ],
        } ) );

        const silenced = jest.spyOn( console, "error" ).mockImplementation( () => {} );
        try {
            loader.update( scene, [ content ] );
            await flushMicrotasks();
        }
        finally {
            silenced.mockRestore();
        }

        expect( [ uri, requested ] ).toEqual( [ uri, [] ] );
        expect( [ uri, content.getStatus(), workers[0].posted.length ] ).toEqual( [ uri, "FAILED", 0 ] );
        expect( load_errors ).toHaveLength( 1 );
        expect( [ uri, load_errors[0].code ] ).toEqual( [ uri, "rejected_url" ] );
        expect( load_errors[0].message ).toMatch( /disallowed scheme/ );
    }
} );


test( "MeshLoader drops a gltf external resource larger than max_content_bytes and reports exceeded_limit", async () => {
    const provider = { requestContent: () => Promise.resolve( new ArrayBuffer( 4097 ) ) };
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    const { scene, load_errors } = createLoadErrorMeshSceneMock( 0, provider );
    scene.max_content_bytes = 4096;
    const content = createLoaderContentMock( { mesh_file_type: "gltf", uri: "scene.gltf", request_url: "scene.gltf", buffer_bytes: null } );
    content.setRequestedMeshBuffer( encodeJson( GLTF_WITH_EXTERNAL_BUFFER ) );

    const silenced = jest.spyOn( console, "error" ).mockImplementation( () => {} );
    try {
        loader.update( scene, [ content ] );
        await flushMicrotasks();
    }
    finally {
        silenced.mockRestore();
    }

    expect( [ content.getStatus(), workers[0].posted.length ] ).toEqual( [ "FAILED", 0 ] );
    expect( load_errors ).toHaveLength( 1 );
    expect( load_errors[0] ).toMatchObject( { code: "exceeded_limit", feature: "content_bytes", level: "warning" } );
    expect( load_errors[0].message ).toMatch( /4097 bytes exceeds max_content_bytes \(4096\)/ );

    // ちょうど上限なら読む
    const exact_provider = { requestContent: () => Promise.resolve( new ArrayBuffer( 4096 ) ) };
    const exact = createMeshLoaderWithFakeWorkers( 1 );
    const exact_scene = createLoaderSceneMock( 0, exact_provider );
    exact_scene.max_content_bytes = 4096;
    const exact_content = createLoaderContentMock( { mesh_file_type: "gltf", uri: "scene.gltf", request_url: "scene.gltf", buffer_bytes: null } );
    exact_content.setRequestedMeshBuffer( encodeJson( GLTF_WITH_EXTERNAL_BUFFER ) );
    exact.loader.update( exact_scene, [ exact_content ] );
    await flushMicrotasks();
    expect( exact.workers[0].posted.length ).toBe( 1 );
} );


test( "MeshLoader treats an upper-case DATA: uri as embedded and does not fetch it", async () => {
    const requested = [];
    const provider = { requestContent: ( u ) => { requested.push( u ); return Promise.resolve( new ArrayBuffer( 4 ) ); } };
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    const scene = createLoaderSceneMock( 0, provider );
    const content = createLoaderContentMock( { mesh_file_type: "gltf", uri: "scene.gltf", request_url: "scene.gltf", buffer_bytes: null } );
    content.setRequestedMeshBuffer( encodeJson( {
        asset: { version: "2.0" }, buffers: [ { byteLength: 1, uri: "DATA:application/octet-stream;base64,AA==" } ],
    } ) );

    loader.update( scene, [ content ] );
    await flushMicrotasks();

    expect( requested ).toEqual( [] );
    expect( workers[0].posted.length ).toBe( 1 );
} );


// ワーカは理由コードの無い失敗を parse_error で返す。その応答を main がログへ写す
test( "MeshLoader reports parse_error for a worker error reply without a more specific code", () => {
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    const { scene, load_errors } = createLoadErrorMeshSceneMock( 0 );
    loader.update( scene, [ createLoaderContentMock() ] );

    const silenced = jest.spyOn( console, "error" ).mockImplementation( () => {} );
    try {
        workers[0].onmessage( { data: { error: { code: "parse_error", message: "RangeError: Offset is outside the bounds of the DataView" } } } );
    }
    finally {
        silenced.mockRestore();
    }

    expect( load_errors ).toHaveLength( 1 );
    expect( load_errors[0].code ).toBe( "parse_error" );
    expect( load_errors[0].level ).toBe( "warning" );
} );


test( "MeshLoader logs to every scene that fails on the same mesh URL through the shared loader", () => {
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 2 );
    const a = createLoadErrorMeshSceneMock( 0 );
    const b = createLoadErrorMeshSceneMock( 0 );
    loader.update( a.scene, [ createLoaderContentMock() ] );
    loader.update( b.scene, [ createLoaderContentMock() ] );

    const silenced = jest.spyOn( console, "error" ).mockImplementation( () => {} );
    try {
        workers[0].onmessage( { data: { error: { code: "parse_error", message: "RangeError: broken" } } } );
        workers[1].onmessage( { data: { error: { code: "parse_error", message: "RangeError: broken" } } } );
    }
    finally {
        silenced.mockRestore();
    }

    expect( a.load_errors ).toHaveLength( 1 );
    expect( b.load_errors ).toHaveLength( 1 );
} );


test( "MeshLoader reports unsupported_extension when the worker tags the error", () => {
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    const { scene, load_errors } = createLoadErrorMeshSceneMock( 0 );
    loader.update( scene, [ createLoaderContentMock() ] );

    const silenced = jest.spyOn( console, "error" ).mockImplementation( () => {} );
    try {
        workers[0].onmessage( { data: {
            error: { code: "unsupported_extension", feature: "KHR_mesh_quantization", message: "Error: glTF extension error: KHR_mesh_quantization" },
        } } );
    }
    finally {
        silenced.mockRestore();
    }

    expect( load_errors ).toHaveLength( 1 );
    expect( load_errors[0].code ).toBe( "unsupported_extension" );
    expect( load_errors[0].feature ).toBe( "KHR_mesh_quantization" );
    expect( load_errors[0].level ).toBe( "warning" );
} );


test( "MeshLoader reports exceeded_limit when the worker tags the accessor count error", () => {
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    const { scene, load_errors } = createLoadErrorMeshSceneMock( 0 );
    loader.update( scene, [ createLoaderContentMock() ] );

    const silenced = jest.spyOn( console, "error" ).mockImplementation( () => {} );
    try {
        workers[0].onmessage( { data: {
            error: { code: "exceeded_limit", feature: "accessor_count", message: "Error: glTF accessor count 40000000 exceeds the limit 33554432" },
        } } );
    }
    finally {
        silenced.mockRestore();
    }

    expect( load_errors ).toHaveLength( 1 );
    expect( load_errors[0] ).toMatchObject( { code: "exceeded_limit", feature: "accessor_count", level: "warning" } );
} );


test( "MeshLoader reports each EXT_mesh_features declaration the worker ignored as unsupported_feature of the content", () => {
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    const { scene, load_errors } = createLoadErrorMeshSceneMock( 0 );
    const content = createLoaderContentMock( { uri: "tile.glb", request_url: "https://example.com/tile.glb" } );
    loader.update( scene, [ content ] );
    loader._builder.createMesh = () => ( { mesh: { dispose() {} }, mesh_buffers: [], texture: undefined } );

    workers[0].onmessage( { data: { model_data: [ {} ], unsupported_features: [ "feature ID textures", "nullFeatureId" ] } } );
    loader.__consumePendingResults( 0 );

    expect( content.getStatus() ).toBe( "LOADED" );
    expect( load_errors.map( loadErrorFields ) ).toEqual( [
        { code: "unsupported_feature", feature: "feature ID textures", url: "https://example.com/tile.glb", level: "warning", source: "tiles_3d",
          message: "Unsupported feature: feature ID textures in tile.glb" },
        { code: "unsupported_feature", feature: "nullFeatureId", url: "https://example.com/tile.glb", level: "warning", source: "tiles_3d",
          message: "Unsupported feature: nullFeatureId in tile.glb" },
    ] );
} );


test( "MeshLoader reports the glTF problems the worker read past with their codes, source gltf and the tile url", () => {
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    const { scene, load_errors } = createLoadErrorMeshSceneMock( 0 );
    const content = createLoaderContentMock( { uri: "tile.glb", request_url: "https://example.com/tile.glb" } );
    loader.update( scene, [ content ] );
    loader._builder.createMesh = () => ( { mesh: { dispose() {} }, mesh_buffers: [], texture: undefined } );

    workers[0].onmessage( { data: { model_data: [ {} ], gltf_errors: [
        { code: "unsupported_extension", feature: "EXT_meshopt_compression", message: "EXT_meshopt_compression cannot be decoded; the uncompressed fallback buffers are read" },
        { code: "unsupported_feature", feature: "KHR_materials_sheen", message: "glTF extension KHR_materials_sheen is not supported; it is ignored" },
        { code: "parse_error", feature: "buffer", url: "#/buffers/0", message: "buffer 0 is too short" },
    ] } } );
    loader.__consumePendingResults( 0 );

    expect( content.getStatus() ).toBe( "LOADED" );
    expect( load_errors.map( loadErrorFields ) ).toEqual( [
        { code: "unsupported_extension", feature: "EXT_meshopt_compression", url: "https://example.com/tile.glb", level: "warning", source: "gltf",
          message: "tile.glb: EXT_meshopt_compression cannot be decoded; the uncompressed fallback buffers are read" },
        { code: "unsupported_feature", feature: "KHR_materials_sheen", url: "https://example.com/tile.glb", level: "warning", source: "gltf",
          message: "tile.glb: glTF extension KHR_materials_sheen is not supported; it is ignored" },
        { code: "parse_error", feature: "buffer", url: "https://example.com/tile.glb#/buffers/0", level: "warning", source: "gltf",
          message: "tile.glb: buffer 0 is too short" },
    ] );
} );


test( "MeshLoader reports the glTF problems a failed worker load carried before the failure", () => {
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    const { scene, load_errors } = createLoadErrorMeshSceneMock( 0 );
    const content = createLoaderContentMock( { uri: "tile.glb", request_url: "https://example.com/tile.glb" } );
    loader.update( scene, [ content ] );

    workers[0].onmessage( { data: {
        error: { code: "parse_error", level: "warning", source: "gltf", message: "Error: first failure" },
        gltf_errors: [
            { code: "unsupported_feature", feature: "KHR_materials_sheen", message: "glTF extension KHR_materials_sheen is not supported; it is ignored" },
            { code: "parse_error", level: "error", message: "second failure" },
        ],
    } } );

    expect( content.getStatus() ).toBe( "FAILED" );
    expect( load_errors.map( e => [ e.code, e.feature, e.level, e.message ] ) ).toEqual( [
        [ "unsupported_feature", "KHR_materials_sheen", "warning", "tile.glb: glTF extension KHR_materials_sheen is not supported; it is ignored" ],
        [ "parse_error", undefined, "error", "tile.glb: second failure" ],
        [ "parse_error", undefined, "warning", "3D Tiles mesh load failed: tile.glb: Error: first failure" ],
    ] );
} );


test( "MeshLoader logs an unsupported feature once per tileset and a glTF problem for every tile that has it", () => {
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 2 );
    const { scene, load_errors } = createLoadErrorMeshSceneMock( 0 );
    const tiles = [ "a.glb", "b.glb" ].map( uri => createLoaderContentMock( { uri, request_url: "https://example.com/" + uri } ) );
    loader.update( scene, tiles );
    for ( const tile of tiles ) {
        tile.getNode = () => ( { getBoundingBox: () => ( { getDistance: () => 0 } ) } );
    }
    loader._builder.createMesh = () => ( { mesh: { dispose() {} }, mesh_buffers: [], texture: undefined } );

    const reply = { model_data: [ {} ], unsupported_features: [ "nullFeatureId" ], gltf_errors: [
        { code: "parse_error", level: "info", feature: "buffer", url: "#/buffers/0", message: "buffer 0 is too short" },
    ] };
    workers[0].onmessage( { data: reply } );
    workers[1].onmessage( { data: reply } );
    // 時間の上限を設けず、2 枚のタイルの結果をどちらも処理させる
    loader.__consumePendingResults( Infinity );

    // EXT_mesh_features の未対応の指定は tileset につき 1 回、個々のタイルの壊れた箇所はタイルごとに届く
    expect( load_errors.map( e => [ e.code, e.feature, e.level ] ) ).toEqual( [
        [ "unsupported_feature", "nullFeatureId", "warning" ],
        [ "parse_error", "buffer", "info" ],
        [ "parse_error", "buffer", "info" ],
    ] );
} );


test( "MeshLoader logs an unsupported glTF extension of extensionsUsed once per tileset", () => {
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 3 );
    const { scene, load_errors } = createLoadErrorMeshSceneMock( 0 );
    const { scene: other_scene, load_errors: other_load_errors } = createLoadErrorMeshSceneMock( 0 );
    const tiles = [ "a.glb", "b.glb", "c.glb" ].map( uri => createLoaderContentMock( { uri, request_url: "https://example.com/" + uri } ) );
    loader.update( scene, tiles.slice( 0, 2 ) );
    loader.update( other_scene, tiles.slice( 2 ) );
    for ( const tile of tiles ) {
        tile.getNode = () => ( { getBoundingBox: () => ( { getDistance: () => 0 } ) } );
    }
    loader._builder.createMesh = () => ( { mesh: { dispose() {} }, mesh_buffers: [], texture: undefined } );

    const reply = { model_data: [ {} ], gltf_errors: [
        { code: "unsupported_feature", level: "warning", feature: "KHR_materials_sheen", url: "#/extensionsUsed/0",
          message: "glTF extension KHR_materials_sheen is not supported; it is ignored" },
    ] };
    for ( const worker of workers ) {
        worker.onmessage( { data: reply } );
    }
    loader.__consumePendingResults( Infinity );

    // 同じ tileset の 2 枚目のタイルでは出さず、別の tileset では出す
    expect( load_errors.map( e => [ e.code, e.feature, e.url ] ) ).toEqual( [
        [ "unsupported_feature", "KHR_materials_sheen", "https://example.com/a.glb#/extensionsUsed/0" ],
    ] );
    expect( other_load_errors.map( e => [ e.code, e.feature, e.url ] ) ).toEqual( [
        [ "unsupported_feature", "KHR_materials_sheen", "https://example.com/c.glb#/extensionsUsed/0" ],
    ] );
} );


test( "MeshLoader logs a glTF sampler with values glTF does not allow once per tileset", () => {
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 2 );
    const { scene, load_errors } = createLoadErrorMeshSceneMock( 0 );
    const tiles = [ "a.glb", "b.glb" ].map( uri => createLoaderContentMock( { uri, request_url: "https://example.com/" + uri } ) );
    loader.update( scene, tiles );
    for ( const tile of tiles ) {
        tile.getNode = () => ( { getBoundingBox: () => ( { getDistance: () => 0 } ) } );
    }
    loader._builder.createMesh = () => ( { mesh: { dispose() {} }, mesh_buffers: [], texture: undefined } );

    const reply = { model_data: [ {} ], gltf_errors: [
        { code: "invalid_value", level: "warning", feature: "sampler", url: "#/samplers/0",
          message: "glTF sampler 0 has values that WebGL does not accept (magFilter 12345); the default values are used" },
    ] };
    for ( const worker of workers ) {
        worker.onmessage( { data: reply } );
    }
    loader.__consumePendingResults( Infinity );

    expect( load_errors.map( e => [ e.code, e.feature, e.url ] ) ).toEqual( [
        [ "invalid_value", "sampler", "https://example.com/a.glb#/samplers/0" ],
    ] );
} );


test( "MeshLoader keeps the level and source a worker failure carries and falls back to tiles_3d without a source", () => {
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 2 );
    const { scene, load_errors } = createLoadErrorMeshSceneMock( 0 );
    loader.update( scene, [ createLoaderContentMock(), createLoaderContentMock() ] );

    const silenced = jest.spyOn( console, "error" ).mockImplementation( () => {} );
    try {
        workers[0].onmessage( { data: { error: { code: "parse_error", level: "error", source: "gltf", message: "broken" } } } );
        workers[1].onmessage( { data: { error: { code: "parse_error", message: "broken" } } } );
    }
    finally {
        silenced.mockRestore();
    }

    expect( load_errors.map( e => [ e.level, e.source ] ) ).toEqual( [ [ "error", "gltf" ], [ "warning", "tiles_3d" ] ] );
} );


test( "MeshLoader logs a warning once when the worker stops with an uncaught exception", () => {
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    const { scene, load_errors } = createLoadErrorMeshSceneMock( 0 );
    const content = createLoaderContentMock( { uri: "tile.glb", request_url: "https://example.com/tile.glb?key=S" } );
    loader.update( scene, [ content ] );

    workers[0].onerror();

    expect( content.getStatus() ).toBe( "FAILED" );
    expect( load_errors.map( loadErrorFields ) ).toEqual( [ {
        code: "parse_error", feature: undefined, url: "https://example.com/tile.glb", level: "warning", source: "tiles_3d",
        message: "3D Tiles mesh load failed: tile.glb: the mesh worker stopped with an uncaught exception",
    } ] );
} );


test( "MeshLoader.dispose terminates workers and ignores later updates", () => {
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 2 );
    const scene = createLoaderSceneMock( 0 );
    loader.update( scene, [ createLoaderContentMock() ] );
    expect( workers[0].posted.length ).toBe( 1 );

    // dispose 中も stub が効くよう再設定する
    const revoked = [];
    const saved_revoke = global.URL.revokeObjectURL;
    global.URL.revokeObjectURL = ( url ) => { revoked.push( url ); };
    try {
        loader.dispose();
    }
    finally {
        global.URL.revokeObjectURL = saved_revoke;
    }

    expect( workers.every( w => w.terminated ) ).toBe( true );
    expect( revoked.length ).toBe( 2 );

    loader.update( scene, [ createLoaderContentMock() ] );
    expect( workers[0].posted.length ).toBe( 1 );
    loader.dispose();
} );


test( "MeshLoader recovers the slot and fails the content when the worker errors", () => {
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    const scene = createLoaderSceneMock( 0 );

    const poison = createLoaderContentMock();
    const next = createLoaderContentMock();
    loader.update( scene, [ poison, next ] );
    expect( workers[0].posted.length ).toBe( 1 );

    // ワーカ内の例外 (onerror)。poison は FAILED になり、スロットは次へ回る
    workers[0].onerror();
    expect( poison.getStatus() ).toBe( "FAILED" );
    expect( workers[0].posted.length ).toBe( 2 );
} );


test( "MeshLoader.setThreadCount adds workers that start on queued requests", () => {
    const { loader, workers, stubbed } = createMeshLoaderWithFakeWorkers( 1 );
    const scene = createLoaderSceneMock( 0 );
    loader.update( scene, [ createLoaderContentMock(), createLoaderContentMock(), createLoaderContentMock() ] );
    expect( workers[0].posted.length ).toBe( 1 );

    stubbed( () => loader.setThreadCount( 3 ) );

    expect( loader.getThreadCount() ).toBe( 3 );
    expect( workers.length ).toBe( 3 );
    expect( loader._pool._tasks.length ).toBe( 3 );
    expect( loader._pool._worker_blob_urls.length ).toBe( 3 );
    // 増えたワーカは次の update を待たずにキューの要求を取る
    expect( workers[1].posted.length ).toBe( 1 );
    expect( workers[2].posted.length ).toBe( 1 );
    expect( loader._queue.length ).toBe( 0 );
} );


test( "MeshLoader.setThreadCount terminates idle workers immediately", () => {
    const { loader, workers, revoked, stubbed } = createMeshLoaderWithFakeWorkers( 4 );
    const scene = createLoaderSceneMock( 0 );
    loader.update( scene, [ createLoaderContentMock() ] );   // workers[0] だけが処理中

    stubbed( () => loader.setThreadCount( 1 ) );

    expect( loader.getThreadCount() ).toBe( 1 );
    expect( workers.map( w => w.terminated ) ).toEqual( [ false, true, true, true ] );
    expect( loader._pool._tasks.map( t => t.worker ) ).toEqual( [ workers[0] ] );
    expect( revoked ).toEqual( [ workers[1].url, workers[2].url, workers[3].url ] );
    expect( loader._pool._worker_blob_urls ).toEqual( [ workers[0].url ] );
} );


test( "MeshLoader.setThreadCount lets a busy worker finish its request before retiring it", () => {
    const { loader, workers, revoked, stubbed } = createMeshLoaderWithFakeWorkers( 2 );
    const scene = createLoaderSceneMock( 0 );
    const c1 = createLoaderContentMock();
    const c2 = createLoaderContentMock();
    const c3 = createLoaderContentMock();
    loader.update( scene, [ c1, c2, c3 ] );
    expect( workers[0].posted.length ).toBe( 1 );
    expect( workers[1].posted.length ).toBe( 1 );

    // 2 本とも処理中。超過の 1 本は止めずに手元の要求を最後まで処理させる
    stubbed( () => loader.setThreadCount( 1 ) );
    expect( loader.getThreadCount() ).toBe( 1 );
    expect( workers.some( w => w.terminated ) ).toBe( false );

    const retiring = loader._pool._tasks.find( t => t.retiring );
    const worker = retiring.worker;
    const content = worker === workers[0] ? c1 : c2;
    stubbed( () => worker.onmessage( { data: { model_data: [ {} ] } } ) );

    // 結果は失わず保留キューへ入り、ワーカは次の要求を取らずに止まる
    expect( loader._pending.map( p => p.content ) ).toEqual( [ content ] );
    expect( content.getStatus() ).toBe( "LOADING" );
    expect( worker.terminated ).toBe( true );
    expect( worker.posted.length ).toBe( 1 );
    expect( revoked ).toEqual( [ worker.url ] );
    expect( loader._pool._tasks.length ).toBe( 1 );
    expect( loader._queue.map( e => e.content ) ).toEqual( [ c3 ] );
} );


test( "MeshLoader.setThreadCount keeps a retiring worker when the count grows back", () => {
    const { loader, workers, stubbed } = createMeshLoaderWithFakeWorkers( 2 );
    const scene = createLoaderSceneMock( 0 );
    loader.update( scene, [ createLoaderContentMock(), createLoaderContentMock(), createLoaderContentMock() ] );

    stubbed( () => loader.setThreadCount( 1 ) );
    stubbed( () => loader.setThreadCount( 2 ) );

    // 停止待ちを呼び戻すので新しいワーカは作らない
    expect( workers.length ).toBe( 2 );
    expect( loader._pool._tasks.every( t => !t.retiring ) ).toBe( true );

    workers[1].onmessage( { data: { model_data: [ {} ] } } );
    expect( workers[1].terminated ).toBe( false );
    expect( workers[1].posted.length ).toBe( 2 );
} );


test.each( [
    [ "an object with no callable toString", { toString: null } ],
    [ "an object whose toString throws", { toString() { throw new Error( "cannot stringify" ); } } ],
] )( "the mesh worker replies to a rejection with %s", ( _name, reason ) => {
    const bundle = fs.readFileSync(
        path.resolve( __dirname, "../src/worker/dist/3dtiles/MeshLoader.js" ), "utf8" );
    const listeners = {};
    const worker_self = {
        addEventListener: ( type, fn ) => { ( listeners[type] ??= [] ).push( fn ); },
        postMessage: jest.fn(),
    };
    new Function( "self", bundle )( worker_self );

    listeners.unhandledrejection[0]( { reason } );

    expect( worker_self.postMessage.mock.calls ).toEqual( [ [ {
        error: {
            code: "parse_error", level: "warning", source: "gltf", feature: undefined,
            message: "a non-Error object was thrown",
        },
        gltf_errors: undefined,
    } ] ] );
} );


// ワーカの error ハンドラが event.preventDefault() を呼ばないと、error が Worker オブジェクトへも伝播し、メインスレッドの worker.onerror とエラー応答の両方が
// スロットを解放して以後の応答が別 content に帰属する。ビルド済みのワーカバンドルを実際に走らせて確かめる (ソースの grep ではない)。
test( "the worker error handler stops propagation and answers exactly once", () => {
    const bundle = fs.readFileSync(
        path.resolve( __dirname, "../src/worker/dist/3dtiles/MeshLoader.js" ), "utf8" );

    const listeners = {};
    const worker_self = {
        addEventListener: ( type, fn ) => { ( listeners[type] ??= [] ).push( fn ); },
        postMessage: jest.fn(),
    };
    // バンドルは self.addEventListener を呼ぶだけのプレーンスクリプト
    new Function( "self", bundle )( worker_self );

    expect( listeners.error ).toHaveLength( 1 );

    const event = { message: "boom", preventDefault: jest.fn() };
    listeners.error[0]( event );

    // 伝播を止める = メインスレッドの worker.onerror は走らない
    expect( event.preventDefault ).toHaveBeenCalledTimes( 1 );
    // 解放経路はエラー応答の 1 本だけ
    expect( worker_self.postMessage ).toHaveBeenCalledTimes( 1 );
    expect( worker_self.postMessage.mock.calls[0][0] ).toEqual( { error: { code: "parse_error", level: "warning", source: "gltf", feature: undefined, message: "boom" } } );

    // message を持たない error でも応答は 1 回返す (返さないとスロットが漏れる)
    worker_self.postMessage.mockClear();
    listeners.error[0]( { preventDefault: () => {} } );
    expect( worker_self.postMessage ).toHaveBeenCalledTimes( 1 );
    expect( worker_self.postMessage.mock.calls[0][0] ).toEqual( { error: { code: "parse_error", level: "warning", source: "gltf", feature: undefined, message: "unknown worker error" } } );
} );


/** MAX_TEXTURE_SIZE を指定した glenv スタブ */
function createFeatureLimitGlenv( max_texture_size )
{
    return createGLEnvStub( createGLStub( { max_texture_size } ) );
}


/** feature_id 頂点属性 (Uint32) の MeshAttributeArray を作る */
function createFeatureIdAttribute( values )
{
    const array = new Uint32Array( values );
    return { buffer: array.buffer, component_type: Mesh.ComponentType.UNSIGNED_INT };
}


/** __featureCountFromIds の通知先 scene モック。loadError を load_errors に溜める */
function createFeatureLimitSceneMock()
{
    return createSceneMock();
}


// feature_id は glb の頂点属性 = 第三者データ。頂点 1 個に 0xFFFFFFFF を入れるだけで feature_count が 42 億になり、
// 描画ループ内の _ensureStyleTexture が Uint8ClampedArray(1 GiB) を確保して 2.68 億回 style を評価する。
test( "MeshLoader drops the feature path when feature ids exceed the style texture limit", () => {
    const { loader } = createMeshLoaderWithFakeWorkers( 1, createFeatureLimitGlenv( 16384 ) );
    const limit = 16384 * 64;
    const scene = createFeatureLimitSceneMock();

    // 正常なタイル: 最大 feature_id 3 → feature 数 4
    expect( loader._builder.__featureCountFromIds( createFeatureIdAttribute( [ 0, 1, 3, 2 ] ), "ok.glb", scene ) ).toBe( 4 );
    // 上限ちょうどは通す (正常データを巻き込まない)
    expect( loader._builder.__featureCountFromIds( createFeatureIdAttribute( [ limit - 1 ] ), "big.glb", scene ) ).toBe( limit );
    expect( scene.load_errors ).toEqual( [] );

    // 1 つ超えたら feature 機能を落とす (undefined = style も GPU feature pick も無効)
    expect( loader._builder.__featureCountFromIds( createFeatureIdAttribute( [ limit ] ), "over.glb", scene ) ).toBeUndefined();
    expect( scene.load_errors ).toHaveLength( 1 );
    expect( scene.load_errors[0].code ).toBe( "exceeded_limit" );
    expect( scene.load_errors[0].level ).toBe( "warning" );

    // 敵対値
    expect( loader._builder.__featureCountFromIds(
        createFeatureIdAttribute( [ 0, 1, 0xFFFFFFFF ] ), "hostile.glb", scene ) ).toBeUndefined();
    // 壊れたタイルが多数あっても通知は 1 度だけ (console の DoS と同じ理由)
    expect( scene.load_errors ).toHaveLength( 1 );
} );


test( "MeshLoader derives the feature limit from the GPU max texture size", () => {
    const { loader } = createMeshLoaderWithFakeWorkers( 1, createFeatureLimitGlenv( 2048 ) );
    const scene = createFeatureLimitSceneMock();
    expect( loader._builder.__featureCountFromIds( createFeatureIdAttribute( [ 2048 * 64 - 1 ] ), "a.glb", scene ) ).toBe( 2048 * 64 );

    expect( loader._builder.__featureCountFromIds( createFeatureIdAttribute( [ 2048 * 64 ] ), "b.glb", scene ) ).toBeUndefined();
    expect( scene.load_errors ).toHaveLength( 1 );
} );


test( "MeshLoader reports the feature limit once to each scene sharing the loader", () => {
    const { loader } = createMeshLoaderWithFakeWorkers( 1, createFeatureLimitGlenv( 2048 ) );
    const a = createFeatureLimitSceneMock();
    const b = createFeatureLimitSceneMock();
    const over = createFeatureIdAttribute( [ 2048 * 64 ] );

    loader._builder.__featureCountFromIds( over, "a1.glb", a );
    loader._builder.__featureCountFromIds( over, "a2.glb", a );
    loader._builder.__featureCountFromIds( over, "b1.glb", b );

    expect( a.load_errors ).toHaveLength( 1 );
    expect( b.load_errors ).toHaveLength( 1 );
} );


/** メッシュ 1 件を読ませて失敗させ、届いたログを返す。`fail` は読み込みを始めた後に失敗を起こす */
async function failMeshLoad( content_options, { provider, max_content_bytes, gltf, fail = () => {} } = {} )
{
    const { loader, workers } = createMeshLoaderWithFakeWorkers( 1 );
    const { scene, load_errors } = createLoadErrorMeshSceneMock( 0, provider );
    if ( max_content_bytes !== undefined ) {
        scene.max_content_bytes = max_content_bytes;
    }
    const content = createLoaderContentMock( content_options );
    if ( gltf ) {
        content.setRequestedMeshBuffer( gltf );
    }
    const error_spy = jest.spyOn( console, "error" ).mockImplementation( () => {} );
    try {
        loader.update( scene, [ content ] );
        await flushMicrotasks();
        await fail( workers[0] );
    }
    finally {
        error_spy.mockRestore();
    }
    expect( content.getStatus() ).toBe( "FAILED" );
    // リスナーがいるので console には出ない
    expect( error_spy ).not.toHaveBeenCalled();
    return load_errors.map( loadErrorFields );
}


// ワーカの例外は postMessage (structured clone) で main へ渡る。理由コードと feature は境界を越えても残る
test( "MeshLoader logs a glTF failure inside the worker with the code and feature the worker gave it", async () => {
    const { UNSUPPORTED_EXTENSION, EXCEEDED_LIMIT, PARSE_ERROR } = Viewer.LogCode;
    const request_url = "https://example.com/t/tile.glb?key=SECRET&v=1";
    const failInWorker = ( glb ) => failMeshLoad( { mesh_file_type: "glb", uri: "tile.glb", request_url }, {
        fail: async ( worker ) => { worker.onmessage( { data: await loadMeshInWorker( "glb", glb ) } ); },
    } );
    const notified = ( code, feature, detail ) => [ {
        code, feature, url: "https://example.com/t/tile.glb?v=1", level: "warning", source: "gltf",
        message: "3D Tiles mesh load failed: tile.glb: " + detail,
    } ];

    expect( await failInWorker( createMinimalGlb( {
        asset: { version: "2.0" }, extensionsUsed: [ "EXT_not_supported" ], extensionsRequired: [ "EXT_not_supported" ],
    } ) ) ).toEqual( notified( UNSUPPORTED_EXTENSION, "EXT_not_supported", "Error: glTF extension error: EXT_not_supported" ) );

    expect( await failInWorker( createTriangleGlb( { count: 1e9 } ) ) ).toEqual( notified(
        EXCEEDED_LIMIT, "accessor_count", `Error: glTF accessor count 1000000000 exceeds the limit ${1 << 25}` ) );

    expect( await failInWorker( createTriangleGlb( { count: 0 } ) ) )
        .toEqual( notified( PARSE_ERROR, undefined, "Error: glTF accessor 0 has an invalid count 0" ) );
} );


test( "MeshLoader logs a failed glTF external resource and the feature count limit with their codes", async () => {
    const { REJECTED_URL, EXCEEDED_LIMIT, FETCH_ERROR } = Viewer.LogCode;
    const gltf = ( uri ) => encodeJson( { asset: { version: "2.0" }, buffers: [ { byteLength: 4, uri } ] } );
    const content_options = () => ( {
        mesh_file_type: "gltf", uri: "scene.gltf", request_url: "https://example.com/t/scene.gltf?session=S&v=1", buffer_bytes: null,
    } );
    const loadGltf = ( uri, provider, max_content_bytes ) => failMeshLoad( content_options(), { provider, max_content_bytes, gltf: gltf( uri ) } );
    const notified = ( code, feature, detail ) => [ {
        code, feature, url: "https://example.com/t/scene.gltf?v=1", level: "warning", source: "tiles_3d",
        message: "3D Tiles mesh load failed: scene.gltf: " + detail,
    } ];

    expect( await loadGltf( "file:///x.bin", { requestContent: () => Promise.resolve( new ArrayBuffer( 4 ) ) } ) )
        .toEqual( notified( REJECTED_URL, undefined, "Error: external glTF resource uri has a disallowed scheme: file:///x.bin" ) );
    expect( await loadGltf( "mesh.bin", { requestContent: () => Promise.resolve( new ArrayBuffer( 4097 ) ) }, 4096 ) )
        .toEqual( notified( EXCEEDED_LIMIT, "content_bytes", "Error: external glTF resource of 4097 bytes exceeds max_content_bytes (4096): mesh.bin" ) );
    // provider の失敗は reject で届き、理由コードを引き継ぐ
    expect( await loadGltf( "mesh.bin", { requestContent: () => Promise.reject( new MaprayError( FETCH_ERROR, "HTTP 404 Not Found" ) ) } ) )
        .toEqual( notified( FETCH_ERROR, undefined, "Error: HTTP 404 Not Found" ) );
    // null は中断か返すデータが無いときだが、外部リソースが無いとこのタイルは読めないので失敗にする
    expect( await loadGltf( "mesh.bin", { requestContent: () => Promise.resolve( null ) } ) )
        .toEqual( notified( FETCH_ERROR, undefined, "Error: external glTF resource was not fetched: mesh.bin" ) );

    const { loader } = createMeshLoaderWithFakeWorkers( 1, createFeatureLimitGlenv( 2048 ) );
    const scene = createFeatureLimitSceneMock();
    loader._builder.__featureCountFromIds( createFeatureIdAttribute( [ 2048 * 64 ] ), "https://example.com/f.glb?token=T", scene );
    expect( scene.load_errors.map( loadErrorFields ) ).toEqual( [ {
        code: EXCEEDED_LIMIT, feature: "feature_id", url: "https://example.com/f.glb", level: "warning", source: "tiles_3d",
        message: `feature id ${2048 * 64} exceeds the supported feature count (${2048 * 64}); ` +
                 "feature styling and GPU feature pick are disabled for such tiles (first: https://example.com/f.glb). " +
                 "Further occurrences are not logged.",
    } ] );
} );
