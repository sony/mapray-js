// KHR_mesh_quantization の glTF をメインスレッドで読むとき、WebGPU の頂点フォーマットに無い形の属性をリパックすることを確かめる。
// 詰め直さないと Mesh が両方のバックエンドで例外にする (32 ビット未満の 3 成分、正規化しない整数)。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import ModelPipeline from "../dist/es/ModelPipeline";
import { buildMeshForPrimitive, GLTF_VERTEX_ATTRIB_IDS } from "../dist/es/ModelContainer";
import Device from "../dist/es/gpu/Device";
import { RenderPass, RenderState, TextureFormat } from "../dist/es/gpu/index";


const PASS  = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA16F } ], depth_stencil: { format: TextureFormat.Format.DEPTH24_STENCIL8 } } );
const STATE = new RenderState( {} );


/** 3 頂点の accessor。`values` は頂点ごとの成分を並べたもの */
function accessor( componentType, type, normalized, values, ArrayType )
{
    const data = new ArrayType( values );
    return {
        normalized, byteOffset: 0, componentType, type, count: 3, min: null, max: null,
        bufferView: { byteOffset: 0, byteStride: undefined, buffer: { binary: data.buffer } },
    };
}


/** SHORT 正規化の VEC3 の POSITION、BYTE 正規化の VEC3 の NORMAL、正規化しない USHORT の VEC2 の TEXCOORD_0 */
function quantizedPrimitive()
{
    return {
        mode: 4, indices: null,
        attributes: {
            POSITION:   accessor( 5122, "VEC3", true,  [ 0, 0, 0,  32767, 0, 0,  0, 32767, 0 ], Int16Array ),
            NORMAL:     accessor( 5120, "VEC3", true,  [ 0, 0, 127,  0, 0, 127,  0, 0, 127 ], Int8Array ),
            TEXCOORD_0: accessor( 5123, "VEC2", false, [ 0, 0,  2, 0,  0, 2 ], Uint16Array ),
        },
    };
}


test.each( [ Device.Backend.WEBGL2, Device.Backend.WEBGPU ] )( "a quantized glTF primitive resolves against the model pipeline on %s", backend => {
    const mesh = buildMeshForPrimitive( createGLEnvStub( createGLStub(), { backend } ), new Map(), quantizedPrimitive() );
    const option = ModelPipeline.option( PASS, STATE, { has_normal: true } );
    expect( () => mesh.resolveOption( option ) ).not.toThrow();
} );


test( "quantized attributes are padded to four components when normalized and read as float when not", () => {
    const mesh = buildMeshForPrimitive( createGLEnvStub( createGLStub(), { backend: Device.Backend.WEBGPU } ), new Map(), quantizedPrimitive() );
    const attributes = mesh.resolveOption( ModelPipeline.option( PASS, STATE, { has_normal: true } ) )
        .vertex_buffers.flatMap( buffer => buffer.attributes );
    const formatOf = name => attributes.find( attribute => attribute.name === name ).format;
    expect( formatOf( "a_position" ) ).toBe( "snorm16x4" );
    expect( formatOf( "a_normal" ) ).toBe( "snorm8x4" );
    expect( formatOf( "a_texcoord" ) ).toBe( "float32x2" );
} );


test( "an accessor used by two primitives is packed into one buffer", () => {
    const glenv = createGLEnvStub( createGLStub(), { backend: Device.Backend.WEBGPU } );
    const buffer_map = new Map();
    const primitive = quantizedPrimitive();
    buildMeshForPrimitive( glenv, buffer_map, primitive );
    const packed = buffer_map.get( primitive.attributes.POSITION );
    buildMeshForPrimitive( glenv, buffer_map, primitive );
    expect( packed ).toBeDefined();
    expect( buffer_map.get( primitive.attributes.POSITION ) ).toBe( packed );
} );


test( "the bounding sphere of a normalized SHORT VEC3 position is read from the padded buffer", () => {
    const glenv = createGLEnvStub( createGLStub(), { backend: Device.Backend.WEBGPU } );
    const mesh = buildMeshForPrimitive( glenv, new Map(), quantizedPrimitive(), undefined, new Map() );
    expect( mesh.bounding_sphere.center[0] ).toBeCloseTo( 0.5, 5 );
    expect( mesh.bounding_sphere.center[1] ).toBeCloseTo( 0.5, 5 );
    expect( mesh.bounding_sphere.center[2] ).toBeCloseTo( 0, 5 );
    expect( mesh.bounding_sphere.radius ).toBeCloseTo( Math.SQRT1_2, 5 );
} );


test( "the bounding sphere of a non-normalized SHORT VEC3 position is read from the float buffer", () => {
    const glenv = createGLEnvStub( createGLStub(), { backend: Device.Backend.WEBGPU } );
    const primitive = {
        mode: 4, indices: null,
        attributes: { POSITION: accessor( 5122, "VEC3", false, [ 0, 0, 0,  4, 0, 0,  0, 4, 0 ], Int16Array ) },
    };
    const mesh = buildMeshForPrimitive( glenv, new Map(), primitive, undefined, new Map() );
    expect( mesh.bounding_sphere.center[0] ).toBeCloseTo( 2, 5 );
    expect( mesh.bounding_sphere.center[1] ).toBeCloseTo( 2, 5 );
    expect( mesh.bounding_sphere.radius ).toBeCloseTo( Math.sqrt( 8 ), 5 );
} );


test.each( [
    [ "UNSIGNED_BYTE", 5121, Uint8Array, 8 ],
    [ "UNSIGNED_SHORT", 5123, Uint16Array, 16 ],
] )( "JOINTS_0 of %s stays an integer attribute that the skinned model pipeline reads as integers", ( _label, component_type, ArrayType, bits ) => {
    const glenv = createGLEnvStub( createGLStub(), { backend: Device.Backend.WEBGPU } );
    const primitive = {
        mode: 4, indices: null,
        attributes: {
            POSITION:  accessor( 5126, "VEC3", false, [ 0, 0, 0,  1, 0, 0,  0, 1, 0 ], Float32Array ),
            NORMAL:    accessor( 5126, "VEC3", false, [ 0, 0, 1,  0, 0, 1,  0, 0, 1 ], Float32Array ),
            JOINTS_0:  accessor( component_type, "VEC4", false, [ 0, 1, 2, 3,  0, 1, 2, 3,  0, 1, 2, 3 ], ArrayType ),
            WEIGHTS_0: accessor( 5126, "VEC4", false, [ 1, 0, 0, 0,  1, 0, 0, 0,  1, 0, 0, 0 ], Float32Array ),
            TEXCOORD_0: accessor( 5126, "VEC2", false, [ 0, 0,  1, 0,  0, 1 ], Float32Array ),
        },
    };
    const mesh = buildMeshForPrimitive( glenv, new Map(), primitive, { ...GLTF_VERTEX_ATTRIB_IDS, JOINTS_0: "a_joint", WEIGHTS_0: "a_weight" } );
    const attributes = mesh.resolveOption( ModelPipeline.option( PASS, STATE, { has_normal: true, has_skin: true } ) )
        .vertex_buffers.flatMap( buffer => buffer.attributes );
    // リパックすると float32x4 になり、vec4<u32> で受ける WGSL とパイプラインが作れない (WebGL2 は uscaled で読む)
    expect( attributes.find( attribute => attribute.name === "a_joint" ).format ).toMatch( new RegExp( `^u(?:int|scaled)${bits}x4$` ) );
} );
