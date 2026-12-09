/**
 * Scene.createMesh のモーフターゲット (MeshData.morph_targets) と MeshNode の重みの API
 */
import { jest } from "@jest/globals";
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import Scene from "../dist/es/Scene";
import MeshNode from "../dist/es/MeshNode";
import PbrMaterial from "../dist/es/PbrMaterial";
import { MAX_MORPH_TARGETS } from "../dist/es/MorphTargetTexture";
import TextureFormat from "../dist/es/gpu/TextureFormat";
import Updater from "../dist/es/animation/Updater";
import Time from "../dist/es/animation/Time";
import KFLinearCurve from "../dist/es/animation/KFLinearCurve";
import Type from "../dist/es/animation/Type";
import GltfMesh from "../dist/es/gltf/Mesh";
import { withLogger } from "./helpers/logs";
import { rgba32fUpload, textureParameters } from "./helpers/texture";


function createScene( stub_options = {} )
{
    const stub = createGLStub( stub_options );
    const viewer = withLogger( {
        camera: { canvas_size: { width: 4, height: 4 } },
        frame_number: 1,
        getElevation: () => 0,
        getVisibility: () => true,
    } );
    const scene = new Scene( viewer, createGLEnvStub( stub ) );
    return { scene, stub };
}


// 位置と法線を持つ 3 頂点の三角形
const TRIANGLE_PN = {
    vtype: "PN",
    vertices: [ 0, 0, 0,  0, 0, 1,
                1, 0, 0,  0, 0, 1,
                0, 1, 0,  0, 0, 1 ],
};

const SMILE = { name: "smile", position: [ 1, 0, 0,  2, 0, 0,  3, 0, 0 ], normal: [ 0, 1, 0,  0, 1, 0,  0, 1, 0 ] };
const BLINK = { position: [ 0, 0, 4,  0, 0, 4,  0, 0, 4 ] };

const material = () => new PbrMaterial();

const morphUpload = stub => rgba32fUpload( stub );


// --- 差分の置き方 -------------------------------------------------------

test( "createMesh packs the position and normal deltas of each target into one float texture", () => {
    const { scene, stub } = createScene();
    scene.createMesh( { ...TRIANGLE_PN, morph_targets: [ SMILE, BLINK ] } );

    const { width, height, upload: [ , , , , , , , , data ] } = morphUpload( stub );
    // 3 頂点 × (位置 + 法線) = 6 テクセル幅、ターゲットごとに 1 行
    expect( [ width, height ] ).toEqual( [ 6, 2 ] );
    expect( Array.from( data.subarray( 2 * 4, 2 * 4 + 3 ) ) ).toEqual( [ 2, 0, 0 ] );
    expect( Array.from( data.subarray( 3 * 4, 3 * 4 + 3 ) ) ).toEqual( [ 0, 1, 0 ] );
    // 法線の差分を省いたターゲットの法線のテクセルは 0
    expect( Array.from( data.subarray( 6 * 4, 6 * 4 + 3 ) ) ).toEqual( [ 0, 0, 4 ] );
    expect( Array.from( data.subarray( 7 * 4, 7 * 4 + 3 ) ) ).toEqual( [ 0, 0, 0 ] );
} );


test( "targets without normal deltas leave the normals out of the texture", () => {
    const { scene, stub } = createScene();
    scene.createMesh( { ...TRIANGLE_PN, morph_targets: [ BLINK ] } );
    const { width, height } = morphUpload( stub );
    expect( [ width, height ] ).toEqual( [ 3, 1 ] );
} );


test( "a mesh without morph_targets, or with an empty list, makes no morph texture", () => {
    const { scene, stub } = createScene();
    scene.createMesh( TRIANGLE_PN );
    scene.createMesh( { ...TRIANGLE_PN, morph_targets: [] } );
    expect( morphUpload( stub ) ).toBeUndefined();
} );


test( "disposing the mesh deletes its morph texture", () => {
    const { scene, stub } = createScene();
    const mesh = scene.createMesh( { ...TRIANGLE_PN, morph_targets: [ BLINK ] } );
    const texture = stub.of( "createTexture" ).at( -1 ).result;
    mesh.dispose();
    expect( stub.of( "deleteTexture" ).map( call => call.args[0] ) ).toContain( texture );
} );


test( "the morph texture is read with NEAREST and CLAMP_TO_EDGE set on its raw handle", () => {
    // WebGL2 はサンプラをバインドせずに生のハンドルをバインドするので、テクスチャ側の状態で texelFetch の完全性が決まる
    const { scene, stub } = createScene();
    const mesh = scene.createMesh( { ...TRIANGLE_PN, morph_targets: [ BLINK ] } );
    const gl = stub.gl;
    const params = textureParameters( stub, mesh.morph.gpu_texture.handle );
    expect( params.get( gl.TEXTURE_MIN_FILTER ) ).toBe( gl.NEAREST );
    expect( params.get( gl.TEXTURE_MAG_FILTER ) ).toBe( gl.NEAREST );
    expect( params.get( gl.TEXTURE_WRAP_S ) ).toBe( gl.CLAMP_TO_EDGE );
    expect( params.get( gl.TEXTURE_WRAP_T ) ).toBe( gl.CLAMP_TO_EDGE );
} );


test( "the morph texture hands the encoder the GpuTexture that wraps the GL texture it created", () => {
    const { scene, stub } = createScene();
    const morph = scene.createMesh( { ...TRIANGLE_PN, morph_targets: [ SMILE, BLINK ] } ).morph;
    expect( morph.gpu_texture.handle ).toBe( stub.of( "createTexture" ).at( -1 ).result );
    expect( [ morph.gpu_texture.width, morph.gpu_texture.height ] ).toEqual( [ 6, 2 ] );
    expect( morph.gpu_texture.format ).toBe( TextureFormat.Format.RGBA32F );
    morph.dispose();
    expect( morph.gpu_texture ).toBeNull();
} );


// --- 入力の検査 ---------------------------------------------------------

describe( "createMesh rejects morph targets that do not match the mesh, before making any GPU buffer", () => {

    const cases = [
        [ "more than the maximum number of targets", Array.from( { length: MAX_MORPH_TARGETS + 1 }, () => BLINK ), RangeError ],
        [ "a position array of the wrong length", [ { position: [ 1, 0, 0 ] } ], RangeError ],
        [ "a normal array of the wrong length", [ { position: BLINK.position, normal: [ 0, 1, 0 ] } ], RangeError ],
        [ "a target without position", [ { normal: SMILE.normal } ], TypeError ],
    ];

    test.each( cases )( "%s", ( _label, morph_targets, error_type ) => {
        const { scene, stub } = createScene();
        const create_buffer = jest.spyOn( stub.gl, "createBuffer" );
        expect( () => scene.createMesh( { ...TRIANGLE_PN, morph_targets } ) ).toThrow( error_type );
        expect( create_buffer ).not.toHaveBeenCalled();
    } );

    test( "normal deltas on a mesh without normals", () => {
        const { scene, stub } = createScene();
        const create_buffer = jest.spyOn( stub.gl, "createBuffer" );
        const mesh = { vtype: "P", vertices: [ 0, 0, 0,  1, 0, 0,  0, 1, 0 ] };
        expect( () => scene.createMesh( { ...mesh, morph_targets: [ SMILE ] } ) ).toThrow( /a_normal/ );
        expect( create_buffer ).not.toHaveBeenCalled();
    } );

    test( "tangent deltas on a mesh without tangents", () => {
        const { scene, stub } = createScene();
        const create_buffer = jest.spyOn( stub.gl, "createBuffer" );
        expect( () => scene.createMesh( { ...TRIANGLE_PN, morph_targets: [ { ...BLINK, tangent: BLINK.position } ] } ) ).toThrow( /a_tangent/ );
        expect( create_buffer ).not.toHaveBeenCalled();
    } );

    test( "deltas that do not fit in a texture of the GPU", () => {
        // MAX_TEXTURE_SIZE 2 では 3 頂点 × 2 ターゲットは収まらない (1 ターゲット 2 行、2 ターゲットで高さ 4)
        const { scene, stub } = createScene( { max_texture_size: 2 } );
        const create_buffer = jest.spyOn( stub.gl, "createBuffer" );
        expect( () => scene.createMesh( { ...TRIANGLE_PN, morph_targets: [ BLINK, BLINK ] } ) ).toThrow( /do not fit/ );
        expect( create_buffer ).not.toHaveBeenCalled();
    } );

    test( "a mesh without vertices", () => {
        const { scene } = createScene();
        expect( () => scene.createMesh( { vtype: "PN", vertices: [], morph_targets: [ { position: [] } ] } ) ).toThrow( RangeError );
    } );

    test( "vertex data whose length is not a whole number of vertices", () => {
        const { scene } = createScene();
        expect( () => scene.createMesh( { vtype: "PN", vertices: TRIANGLE_PN.vertices.slice( 0, 16 ), morph_targets: [ BLINK ] } ) ).toThrow( RangeError );
    } );

    test( "a morph_targets value that is not an array", () => {
        const { scene } = createScene();
        expect( () => scene.createMesh( { ...TRIANGLE_PN, morph_targets: BLINK } ) ).toThrow( TypeError );
    } );

} );


test( "exactly the maximum number of targets is accepted", () => {
    const { scene } = createScene();
    const mesh = scene.createMesh( { ...TRIANGLE_PN, morph_targets: Array.from( { length: MAX_MORPH_TARGETS }, () => BLINK ) } );
    expect( new MeshNode( mesh, material() ).morph_weights.length ).toBe( MAX_MORPH_TARGETS );
} );


// --- MeshNode の名前と重み ----------------------------------------------

test( "a MeshNode reads the target names of its mesh, with null for a target without a name", () => {
    const { scene } = createScene();
    const node = new MeshNode( scene.createMesh( { ...TRIANGLE_PN, morph_targets: [ SMILE, BLINK ] } ), material() );
    expect( node.morph_target_names ).toEqual( [ "smile", null ] );
    expect( node.has_morph ).toBe( true );
} );


test( "the weights of a mesh made with createMesh start at 0, one per target", () => {
    const { scene } = createScene();
    const node = new MeshNode( scene.createMesh( { ...TRIANGLE_PN, morph_targets: [ SMILE, BLINK ] } ), material() );
    expect( Array.from( node.morph_weights ) ).toEqual( [ 0, 0 ] );
} );


test( "setMorphWeights keeps the values as given, including values outside 0 to 1", () => {
    const { scene } = createScene();
    const node = new MeshNode( scene.createMesh( { ...TRIANGLE_PN, morph_targets: [ SMILE, BLINK ] } ), material() );
    node.setMorphWeights( [ 1.5, -0.25 ] );
    expect( Array.from( node.morph_weights ) ).toEqual( [ 1.5, -0.25 ] );
} );


test( "setMorphWeights with the wrong number of weights throws and keeps the weights", () => {
    const { scene } = createScene();
    const node = new MeshNode( scene.createMesh( { ...TRIANGLE_PN, morph_targets: [ SMILE, BLINK ] } ), material() );
    node.setMorphWeights( [ 0.5, 0.5 ] );
    expect( () => node.setMorphWeights( [ 1 ] ) ).toThrow( RangeError );
    expect( () => node.setMorphWeights( [ 1, 1, 1 ] ) ).toThrow( RangeError );
    expect( Array.from( node.morph_weights ) ).toEqual( [ 0.5, 0.5 ] );
} );


test( "two nodes sharing a mesh keep their own weights", () => {
    const { scene } = createScene();
    const mesh = scene.createMesh( { ...TRIANGLE_PN, morph_targets: [ SMILE ] } );
    const a = new MeshNode( mesh, material() );
    const b = new MeshNode( mesh, material() );
    a.setMorphWeights( [ 1 ] );
    expect( Array.from( a.morph_weights ) ).toEqual( [ 1 ] );
    expect( Array.from( b.morph_weights ) ).toEqual( [ 0 ] );
} );


test( "a node whose mesh has no morph targets has no names and no weights", () => {
    const { scene } = createScene();
    const node = new MeshNode( scene.createMesh( TRIANGLE_PN ), material() );
    expect( node.morph_target_names ).toEqual( [] );
    expect( node.morph_weights.length ).toBe( 0 );
    expect( node.has_morph ).toBe( false );
    node.setMorphWeights( [] );
    expect( () => node.setMorphWeights( [ 1 ] ) ).toThrow( RangeError );
} );


test( "setMesh replaces the targets and weights with those of the new mesh", () => {
    const { scene } = createScene();
    const node = new MeshNode( scene.createMesh( { ...TRIANGLE_PN, morph_targets: [ SMILE, BLINK ] } ), material() );
    node.setMorphWeights( [ 1, 1 ] );

    node.setMesh( scene.createMesh( TRIANGLE_PN ) );
    expect( node.morph_target_names ).toEqual( [] );
    expect( node.morph_weights.length ).toBe( 0 );

    node.setMesh( scene.createMesh( { ...TRIANGLE_PN, morph_targets: [ { ...BLINK, name: "blink" } ] } ) );
    expect( node.morph_target_names ).toEqual( [ "blink" ] );
    expect( Array.from( node.morph_weights ) ).toEqual( [ 0 ] );
} );


test( "the morph_weight<i> animation parameters drive the weights of a mesh made with createMesh", () => {
    const { scene } = createScene();
    const node = new MeshNode( scene.createMesh( { ...TRIANGLE_PN, morph_targets: [ SMILE, BLINK ] } ), material() );
    const curve = new KFLinearCurve( Type.find( "number" ) );
    curve.setKeyFrames( [ Time.fromNumber( 0 ), 0, Time.fromNumber( 1 ), 1 ] );
    const updater = new Updater();
    node.animation.bind( "morph_weight1", updater, curve );

    updater.update( Time.fromNumber( 0.25 ) );
    expect( Array.from( node.morph_weights ) ).toEqual( [ 0, 0.25 ] );

    // バインドした重みは、次の update で上書きされる
    node.setMorphWeights( [ 0.5, 0.5 ] );
    updater.update( Time.fromNumber( 0.75 ) );
    expect( Array.from( node.morph_weights ) ).toEqual( [ 0.5, 0.75 ] );
} );


// --- glTF のターゲットの名前 --------------------------------------------

test( "a glTF mesh reads mesh.extras.targetNames, with null for an element that is not a string", () => {
    const ctx = { gjson: { meshes: [ { primitives: [], extras: { targetNames: [ "smile", 3 ] } }, { primitives: [] } ] } };
    expect( new GltfMesh( ctx, 0 ).target_names ).toEqual( [ "smile", null ] );
    expect( new GltfMesh( ctx, 1 ).target_names ).toBeNull();
} );
