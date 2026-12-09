/**
 * ModelAsset のモーフターゲット: 差分テクスチャの詰め方、既定の重み、weights チャンネルの分割
 */
import { jest } from "@jest/globals";
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

// gltf の解析は境界 (Tool.load) でスタブし、リソースの JSON を gltf.Content 相当としてそのまま返す (model_asset_tests と同じ)
jest.mock( "../dist/es/gltf/Tool.js", () => ( {
    __esModule: true,
    default: { load: jest.fn( async ( body ) => body ) },
} ) );

import Scene from "../dist/es/Scene";
import Resource from "../dist/es/Resource";
import ModelAsset from "../dist/es/ModelAsset";
import MeshNode from "../dist/es/MeshNode";
import ModelMaterial from "../dist/es/ModelMaterial";
import { AtmosphereLightingMode } from "../dist/es/AtmosphereLighting";
import { MAX_MORPH_TARGETS } from "../dist/es/MorphTargetTexture";
import Updater from "../dist/es/animation/Updater";
import Time from "../dist/es/animation/Time";
import { withLogger } from "./helpers/logs";
import { rgba32fUpload } from "./helpers/texture";
import { pipelineGlslOf } from "./helpers/pipeline_glsl";


function createScene()
{
    const stub = createGLStub();
    const viewer = withLogger( {
        camera: { canvas_size: { width: 4, height: 4 } },
        frame_number: 1,
        getElevation: () => 0,
        getVisibility: () => true,
    } );
    const scene = new Scene( viewer, createGLEnvStub( stub ) );
    return { scene, stub };
}


/** Viewer.addEventListenerForLog に届いた通知を集める */
function listenErrors( scene )
{
    const received = [];
    scene.viewer.addEventListenerForLog( info => { received.push( info ); } );
    return received;
}


const summary = received => received.map( info => [ info.code, info.feature, info.target ] );


/** メモリ上のオブジェクトをそのまま返すリソース */
class JsonResource extends Resource {
    constructor( json ) { super(); this._json = json; }
    async load() { return this._json; }
}


/** gltf.Accessor 相当 (型配列の内容をそのまま参照する) */
function accessor( typed_array, type, num_components )
{
    return {
        normalized: false,
        byteOffset: 0,
        componentType: 5126,
        type,
        count: typed_array.length / num_components,
        min: null,
        max: null,
        bufferView: { byteOffset: 0, byteStride: 0, buffer: { binary: typed_array.buffer } },
    };
}


function vec3s( ...values ) { return accessor( new Float32Array( values ), "VEC3", 3 ); }


/** gltf.Material 相当 (createPbrMaterialFromGltf が読む分だけ) */
function fakeGltfMaterial( index )
{
    return {
        index,
        pbrMetallicRoughness: {
            baseColorFactor: [1, 0, 0, 1],
            metallicFactor: 1.0,
            roughnessFactor: 0.5,
            baseColorTexture: null,
            metallicRoughnessTexture: null,
        },
        emissiveFactor: [0, 0, 0],
        alphaMode: "OPAQUE",
        alphaCutoff: 0.5,
        doubleSided: false,
        normalTexture: null,
        occlusionTexture: null,
        emissiveTexture: null,
        commonData: { getExtensions: () => null },
        emissiveStrength: 1.0,
        ior: 1.5,
        specularFactor: 1.0,
        specularColorFactor: [1, 1, 1],
        specularTexture: null,
        specularColorTexture: null,
        diffuseRoughnessFactor: 0.0,
        diffuseRoughnessTexture: null,
        clearcoatFactor: 0.0,
        sheenColorFactor: [0, 0, 0],
        iridescenceFactor: 0.0,
        anisotropyStrength: 0.0,
        anisotropyRotation: 0.0,
        anisotropyTexture: null,
        transmissionFactor: 0.0,
        transmissionTexture: null,
        thicknessFactor: 0.0,
        thicknessTexture: null,
        attenuationDistance: Infinity,
        attenuationColor: [1.0, 1.0, 1.0],
        dispersion: 0.0,
    };
}


/** 3 頂点の三角形 1 枚の gltf.Mesh 相当 */
function fakeMesh( mesh_index, targets, weights = null, target_names = null )
{
    return {
        index: mesh_index,
        weights,
        target_names,
        primitives: [ {
            mode: 4,
            attributes: { POSITION: vec3s( 0, 0, 0,  1, 0, 0,  0, 1, 0 ), NORMAL: vec3s( 0, 0, 1,  0, 0, 1,  0, 0, 1 ) },
            indices: null,
            material: fakeGltfMaterial( 0 ),
            variant_materials: new Map(),
            targets,
        } ],
    };
}


/** gltf.Node 相当 */
function fakeNode( index, name, fields = {} )
{
    return {
        index, commonData: { getName: () => name }, children: [], matrix: null, translation: null, rotation: null, scale: null,
        mesh: null, skin: -1, light: -1, instancing: null, visible: true, weights: null, ...fields,
    };
}


function content( root, animations = [] )
{
    return { scenes: [ { root_nodes: [root] } ], default_scene_index: 0, animations, skins: [], lights: [], material_variants: [] };
}


async function loadMeshNode( scene, root, animations )
{
    const asset = new ModelAsset( scene, new JsonResource( content( root, animations ) ) );
    await asset.load();
    const instance = asset.createInstance();
    const mesh_node = asset.getNode( instance, "m" ).children.find( child => child instanceof MeshNode );
    return { asset, instance, mesh_node };
}


const TWO_TARGETS = [
    { POSITION: vec3s( 1, 0, 0,  2, 0, 0,  3, 0, 0 ), NORMAL: vec3s( 0, 1, 0,  0, 1, 0,  0, 1, 0 ) },
    { POSITION: vec3s( 0, 0, 4,  0, 0, 4,  0, 0, 4 ) },
];


// --- 差分テクスチャ -----------------------------------------------------

test( "the target deltas are packed into one RGBA32F texture, position then normal per vertex, one row block per target", async () => {
    const { scene, stub } = createScene();
    const { mesh_node } = await loadMeshNode( scene, fakeNode( 0, "m", { mesh: fakeMesh( 0, TWO_TARGETS ) } ) );

    expect( mesh_node.has_morph ).toBe( true );
    const texture = rgba32fUpload( stub );
    expect( texture ).toBeDefined();
    const { width, height, upload: [ , , , , , , format, type, data ] } = texture;
    // 3 頂点 × (位置 + 法線) = 6 テクセル幅、ターゲットごとに 1 行
    expect( [ width, height, format, type ] ).toEqual( [ 6, 2, stub.gl.RGBA, stub.gl.FLOAT ] );
    expect( data.length ).toBe( 6 * 2 * 4 );
    // ターゲット 0: 頂点 1 の位置 (テクセル 2) と法線 (テクセル 3)
    expect( Array.from( data.subarray( 2 * 4, 2 * 4 + 3 ) ) ).toEqual( [ 2, 0, 0 ] );
    expect( Array.from( data.subarray( 3 * 4, 3 * 4 + 3 ) ) ).toEqual( [ 0, 1, 0 ] );
    // ターゲット 1 は 2 行目。法線の差分が無いので 0
    expect( Array.from( data.subarray( 6 * 4, 6 * 4 + 3 ) ) ).toEqual( [ 0, 0, 4 ] );
    expect( Array.from( data.subarray( 7 * 4, 7 * 4 + 3 ) ) ).toEqual( [ 0, 0, 0 ] );
} );


test( "a mesh without targets has no morph", async () => {
    const { scene } = createScene();
    const { mesh_node } = await loadMeshNode( scene, fakeNode( 0, "m", { mesh: fakeMesh( 0, [] ) } ) );
    expect( mesh_node.has_morph ).toBe( false );
} );


test( "only the first 8 targets are packed, and the rest are reported as a resource limit", async () => {
    const { scene, stub } = createScene();
    const received = listenErrors( scene );
    const targets = Array.from( { length: MAX_MORPH_TARGETS + 2 }, ( _, i ) => ( { POSITION: vec3s( i, 0, 0,  i, 0, 0,  i, 0, 0 ) } ) );
    const { asset, mesh_node } = await loadMeshNode( scene, fakeNode( 0, "m", { mesh: fakeMesh( 0, targets ) } ) );
    expect( rgba32fUpload( stub ).height ).toBe( MAX_MORPH_TARGETS );
    expect( mesh_node.morph_weights.length ).toBe( MAX_MORPH_TARGETS );
    expect( summary( received ) ).toEqual( [ [ "exceeded_limit", "morph target count", asset ] ] );
    expect( received[0].message ).toContain( "morph targets" );
    expect( received[0].message ).toContain( String( MAX_MORPH_TARGETS + 2 ) );
} );


test( "the target names of the glTF mesh become morph_target_names, with null where a name is missing", async () => {
    const { scene } = createScene();
    const named = await loadMeshNode( scene, fakeNode( 0, "m", { mesh: fakeMesh( 0, TWO_TARGETS, null, [ "smile" ] ) } ) );
    expect( named.mesh_node.morph_target_names ).toEqual( [ "smile", null ] );
    const unnamed = await loadMeshNode( scene, fakeNode( 1, "m", { mesh: fakeMesh( 1, TWO_TARGETS ) } ) );
    expect( unnamed.mesh_node.morph_target_names ).toEqual( [ null, null ] );
} );


test( "setting the same glTF mesh again keeps its morph targets", async () => {
    const { scene } = createScene();
    const { mesh_node } = await loadMeshNode( scene, fakeNode( 0, "m", { mesh: fakeMesh( 0, TWO_TARGETS, null, [ "smile", "blink" ] ) } ) );
    mesh_node.setMesh( mesh_node.mesh );
    expect( mesh_node.morph_target_names ).toEqual( [ "smile", "blink" ] );
    expect( Array.from( mesh_node.morph_weights ) ).toEqual( [ 0, 0 ] );
} );


// --- 既定の重み ---------------------------------------------------------

test( "the default morph weights come from mesh.weights when node.weights is absent", async () => {
    const { scene } = createScene();
    const from_mesh = await loadMeshNode( scene, fakeNode( 0, "m", { mesh: fakeMesh( 0, TWO_TARGETS, [ 0.25, 0.75 ] ) } ) );
    expect( Array.from( from_mesh.mesh_node.morph_weights.subarray( 0, 2 ) ) ).toEqual( [ 0.25, 0.75 ] );
} );


test( "node.weights overrides mesh.weights for the default morph weights", async () => {
    const { scene } = createScene();
    const from_node = await loadMeshNode( scene, fakeNode( 0, "m", { mesh: fakeMesh( 0, TWO_TARGETS, [ 0.25, 0.75 ] ), weights: [ 1, 0 ] } ) );
    expect( Array.from( from_node.mesh_node.morph_weights.subarray( 0, 2 ) ) ).toEqual( [ 1, 0 ] );
} );


test( "the default morph weights are 0 when neither node.weights nor mesh.weights is given", async () => {
    const { scene } = createScene();
    const none = await loadMeshNode( scene, fakeNode( 0, "m", { mesh: fakeMesh( 0, TWO_TARGETS ) } ) );
    expect( Array.from( none.mesh_node.morph_weights ) ).toEqual( [ 0, 0 ] );
} );


// --- weights チャンネル -------------------------------------------------

/** 2 ターゲットの weights チャンネル: t = 0 で (0, 1)、t = 1 で (1, 0) */
function weightsAnimation( channel_fields = {} )
{
    const times = new Float32Array( [ 0, 1 ] );
    const values = new Float32Array( [ 0, 1,  1, 0 ] );
    return [ {
        name: "blend",
        channels: [ {
            target: 0, transform: "weights", interpolation: "LINEAR", pointer: null,
            time: accessor( times, "SCALAR", 1 ), value_data: accessor( values, "SCALAR", 1 ),
            ...channel_fields,
        } ],
    } ];
}


test( "the weights channel is split into one curve per target and drives morph_weight<i>", async () => {
    const { scene } = createScene();
    const { asset, instance, mesh_node } = await loadMeshNode( scene, fakeNode( 0, "m", { mesh: fakeMesh( 0, TWO_TARGETS ) } ), weightsAnimation() );

    const updater = new Updater();
    asset.bindAnimation( instance, "blend", updater );
    updater.update( Time.fromNumber( 0.25 ) );
    expect( Array.from( mesh_node.morph_weights.subarray( 0, 2 ) ) ).toEqual( [ 0.25, 0.75 ] );
    updater.update( Time.fromNumber( 1 ) );
    expect( Array.from( mesh_node.morph_weights.subarray( 0, 2 ) ) ).toEqual( [ 1, 0 ] );
} );


test( "a KHR_animation_pointer /nodes/{i}/weights channel is split the same way", async () => {
    const { scene } = createScene();
    const { asset, instance, mesh_node } = await loadMeshNode( scene, fakeNode( 0, "m", { mesh: fakeMesh( 0, TWO_TARGETS ) } ),
                                                               weightsAnimation( { transform: null, pointer: "/nodes/0/weights" } ) );
    const updater = new Updater();
    asset.bindAnimation( instance, "blend", updater );
    updater.update( Time.fromNumber( 0.5 ) );
    expect( Array.from( mesh_node.morph_weights.subarray( 0, 2 ) ) ).toEqual( [ 0.5, 0.5 ] );
} );


// CUBICSPLINE の出力はキーごとに入接線・値・出接線がそれぞれターゲット数ずつ並ぶ。ターゲット 0 は t³、1 は 1 - t
test( "a CUBICSPLINE weights channel reads the tangents of each target", async () => {
    const { scene } = createScene();
    const values = new Float32Array( [ 0, -1,  0, 1,  0, -1,
                                       3, -1,  1, 0,  3, -1 ] );
    const { asset, instance, mesh_node } = await loadMeshNode( scene, fakeNode( 0, "m", { mesh: fakeMesh( 0, TWO_TARGETS ) } ),
                                                               weightsAnimation( { interpolation: "CUBICSPLINE", value_data: accessor( values, "SCALAR", 1 ) } ) );
    const updater = new Updater();
    asset.bindAnimation( instance, "blend", updater );
    updater.update( Time.fromNumber( 0.5 ) );
    expect( mesh_node.morph_weights[0] ).toBeCloseTo( 0.125, 6 );
    expect( mesh_node.morph_weights[1] ).toBeCloseTo( 0.5, 6 );
} );


test( "a STEP weights channel holds each key until the next", async () => {
    const { scene } = createScene();
    const { asset, instance, mesh_node } = await loadMeshNode( scene, fakeNode( 0, "m", { mesh: fakeMesh( 0, TWO_TARGETS ) } ),
                                                               weightsAnimation( { interpolation: "STEP" } ) );
    const updater = new Updater();
    asset.bindAnimation( instance, "blend", updater );
    updater.update( Time.fromNumber( 0.75 ) );
    expect( Array.from( mesh_node.morph_weights.subarray( 0, 2 ) ) ).toEqual( [ 0, 1 ] );
} );


test( "a weights channel whose output is shorter than times x targets is skipped and reported", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const short = weightsAnimation( { value_data: accessor( new Float32Array( [ 0, 1, 1 ] ), "SCALAR", 1 ) } );
    const { asset, instance, mesh_node } = await loadMeshNode( scene, fakeNode( 0, "m", { mesh: fakeMesh( 0, TWO_TARGETS, [ 0.5, 0.5 ] ) } ), short );
    const updater = new Updater();
    asset.bindAnimation( instance, "blend", updater );
    updater.update( Time.fromNumber( 1 ) );
    expect( Array.from( mesh_node.morph_weights.subarray( 0, 2 ) ) ).toEqual( [ 0.5, 0.5 ] );
    expect( summary( received ) ).toEqual( [ [ "parse_error", "animation morph weights", asset ] ] );
    expect( received[0].message ).toContain( "morph weights" );
} );


// --- shader variant ------------------------------------------------------

test( "the variant key appends the morph suffix only when there are targets", () => {
    const legacy = ModelMaterial.cacheKeyFor( {} );
    expect( ModelMaterial.cacheKeyFor( { morph_targets: 0 } ) ).toBe( legacy );
    expect( ModelMaterial.cacheKeyFor( { morph_targets: 2 } ) ).toBe( legacy + "h2" );
    expect( ModelMaterial.cacheKeyFor( { morph_targets: 3, morph_normals: true, morph_tangents: true } ) ).toBe( legacy + "h3fv" );
} );


test( "the preamble of a morphing variant declares the target count and stride", () => {
    const material = new ModelMaterial( createGLEnvStub( createGLStub() ), { atmosphere_lighting_mode: AtmosphereLightingMode.OFF, has_normal: true, morph_targets: 2, morph_normals: true } );
    const vs = pipelineGlslOf( material ).vertex;
    expect( vs ).toContain( "#define HAS_MORPH" );
    expect( vs ).toContain( "#define MORPH_TARGETS 2" );
    expect( vs ).toContain( "#define MORPH_STRIDE 2" );
    expect( vs ).toContain( "#define MORPH_NORMAL" );
    expect( vs ).not.toContain( "#define MORPH_TANGENT" );
} );


// --- テクスチャの寸法・属性の有無 ----------------------------------------

test( "deltas of attributes the primitive does not have are not packed (stride follows the vertex attributes)", async () => {
    const { scene, stub } = createScene();
    const mesh = fakeMesh( 0, [ {
        POSITION: vec3s( 1, 0, 0,  2, 0, 0,  3, 0, 0 ),
        NORMAL:   vec3s( 0, 0, 1,  0, 0, 1,  0, 0, 1 ),
        TANGENT:  vec3s( 0, 1, 0,  0, 1, 0,  0, 1, 0 ),
    } ] );
    delete mesh.primitives[0].attributes.NORMAL;
    // 頂点は POSITION だけ (NORMAL・TANGENT が無い)
    const { mesh_node } = await loadMeshNode( scene, fakeNode( 0, "m", { mesh } ) );
    expect( rgba32fUpload( stub ).width ).toBe( 3 );   // 3 頂点 × 位置だけ
    expect( mesh_node._morph.has_normals ).toBe( false );
    expect( mesh_node._morph.has_tangents ).toBe( false );
    expect( ModelMaterial.cacheKeyFor( { morph_targets: 1 } ) ).toBe( ModelMaterial.cacheKeyFor( {} ) + "h1" );
} );


test( "texels beyond MAX_TEXTURE_SIZE wrap to the next row, and a target keeps its own block of rows", async () => {
    const stub = createGLStub( { max_texture_size: 4 } );
    const scene = new Scene( withLogger( { camera: { canvas_size: { width: 4, height: 4 } }, frame_number: 1, getElevation: () => 0, getVisibility: () => true } ), createGLEnvStub( stub ) );
    const { mesh_node } = await loadMeshNode( scene, fakeNode( 0, "m", { mesh: fakeMesh( 0, TWO_TARGETS ) } ) );
    const { width, height, upload: [ , , , , , , , , data ] } = rgba32fUpload( stub );
    // 6 テクセルが幅 4 に 2 行で入り、ターゲット 2 つで 4 行
    expect( [ width, height ] ).toEqual( [ 4, 4 ] );
    expect( mesh_node._morph.rows_per_target ).toBe( 2 );
    // ターゲット 0 の頂点 2 の位置 = テクセル 4 = 2 行目の先頭
    expect( Array.from( data.subarray( 4 * 4, 4 * 4 + 3 ) ) ).toEqual( [ 3, 0, 0 ] );
    // ターゲット 1 は 3 行目から
    expect( Array.from( data.subarray( 8 * 4, 8 * 4 + 3 ) ) ).toEqual( [ 0, 0, 4 ] );
} );


test( "targets that do not fit in a texture are dropped and reported instead of failing the load", async () => {
    const stub = createGLStub( { max_texture_size: 2 } );
    const scene = new Scene( withLogger( { camera: { canvas_size: { width: 4, height: 4 } }, frame_number: 1, getElevation: () => 0, getVisibility: () => true } ), createGLEnvStub( stub ) );
    const received = listenErrors( scene );
    const { asset, mesh_node } = await loadMeshNode( scene, fakeNode( 0, "m", { mesh: fakeMesh( 0, TWO_TARGETS ) } ) );
    expect( mesh_node.has_morph ).toBe( false );
    expect( summary( received ) ).toEqual( [ [ "exceeded_limit", "morph target texture", asset ] ] );
    expect( received[0].message ).toContain( "morph targets" );
    expect( received[0].message ).toContain( "texture" );
} );


test( "a target accessor shorter than POSITION drops the morph and is reported", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const { asset, mesh_node } = await loadMeshNode( scene, fakeNode( 0, "m", { mesh: fakeMesh( 0, [ { POSITION: vec3s( 1, 0, 0 ) } ] ) } ) );
    expect( mesh_node.has_morph ).toBe( false );
    expect( summary( received ) ).toEqual( [ [ "parse_error", "morph target length", asset ] ] );
    expect( received[0].message ).toContain( "shorter than POSITION" );
} );


test( "dispose deletes the texture", async () => {
    const { scene, stub } = createScene();
    const { mesh_node } = await loadMeshNode( scene, fakeNode( 0, "m", { mesh: fakeMesh( 0, TWO_TARGETS ) } ) );
    const texture = mesh_node._morph.gpu_texture.handle;
    mesh_node._morph.dispose();
    expect( stub.of( "deleteTexture" ).map( call => call.args[0] ) ).toContain( texture );
    expect( mesh_node._morph.gpu_texture ).toBeNull();
} );


// --- MeshNode -----------------------------------------------------------

test( "a non-morphing MeshNode does not expose morph_weight animation parameters", async () => {
    const { scene } = createScene();
    const plain = await loadMeshNode( scene, fakeNode( 0, "m", { mesh: fakeMesh( 0, [] ) } ) );
    expect( plain.mesh_node.animation.enumSupportedParameters().map( p => p.id ) ).not.toContain( "morph_weight0" );
} );


test( "a morphing MeshNode exposes morph_weight0 through morph_weight7 animation parameters", async () => {
    const { scene } = createScene();
    const { mesh_node } = await loadMeshNode( scene, fakeNode( 0, "m", { mesh: fakeMesh( 0, TWO_TARGETS ) } ) );
    const ids = mesh_node.animation.enumSupportedParameters().map( p => p.id );
    expect( ids ).toContain( "morph_weight0" );
    expect( ids ).toContain( "morph_weight7" );
} );


test( "MeshNode.setMesh with a mesh without morph targets drops the targets and weights", async () => {
    const { scene } = createScene();
    const { mesh_node } = await loadMeshNode( scene, fakeNode( 0, "m", { mesh: fakeMesh( 0, TWO_TARGETS ) } ) );
    mesh_node.setMesh( scene.createMesh( { vtype: "P", vertices: [ 0, 0, 0,  1, 0, 0,  0, 1, 0 ] } ) );
    expect( mesh_node.has_morph ).toBe( false );
    expect( mesh_node.morph_weights.length ).toBe( 0 );
} );


test( "with more than 8 targets the weights channel keeps the full stride and only 8 curves are created", async () => {
    const { scene } = createScene();
    const count = MAX_MORPH_TARGETS + 2;
    const targets = Array.from( { length: count }, ( _, i ) => ( { POSITION: vec3s( i, 0, 0,  i, 0, 0,  i, 0, 0 ) } ) );
    const times = new Float32Array( [ 0, 1 ] );
    const values = new Float32Array( count * 2 );
    for ( let t = 0; t < count; ++t ) { values[t] = t; values[count + t] = -t; }   // key 0: w_t = t、key 1: w_t = -t
    const animations = [ { name: "blend", channels: [ { target: 0, transform: "weights", interpolation: "LINEAR", pointer: null,
                                                         time: accessor( times, "SCALAR", 1 ), value_data: accessor( values, "SCALAR", 1 ) } ] } ];
    const warn = jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    try {
        const { asset, instance, mesh_node } = await loadMeshNode( scene, fakeNode( 0, "m", { mesh: fakeMesh( 0, targets ) } ), animations );
        const updater = new Updater();
        asset.bindAnimation( instance, "blend", updater );
        updater.update( Time.fromNumber( 0 ) );
        expect( Array.from( mesh_node.morph_weights ) ).toEqual( [ 0, 1, 2, 3, 4, 5, 6, 7 ] );
        updater.update( Time.fromNumber( 0.5 ) );
        expect( Array.from( mesh_node.morph_weights ) ).toEqual( [ 0, 0, 0, 0, 0, 0, 0, 0 ] );
    }
    finally {
        warn.mockRestore();
    }
} );


test( "instanced nodes ignore the morph and report it once per asset", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const asset = new ModelAsset( scene, new JsonResource( content( fakeNode( 0, "m", { mesh: fakeMesh( 0, TWO_TARGETS ) } ) ) ) );
    await asset.load();
    asset.createInstancedNode( 4 );
    asset.createInstancedNode( 4 );
    asset.createInstancedNode( 4 );
    expect( summary( received ) ).toEqual( [ [ "unsupported_feature", "morph targets in instanced nodes", asset ] ] );
    expect( received[0].message ).toContain( "morph targets are ignored" );
} );


test( "EXT_mesh_gpu_instancing nodes ignore the morph and report it", async () => {
    const { scene } = createScene();
    const received = listenErrors( scene );
    const instancing = {
        TRANSLATION: accessor( new Float32Array( [ 0, 0, 0,  5, 0, 0 ] ), "VEC3", 3 ),
        ROTATION: accessor( new Float32Array( [ 0, 0, 0, 1,  0, 0, 0, 1 ] ), "VEC4", 4 ),
        SCALE: accessor( new Float32Array( [ 1, 1, 1,  1, 1, 1 ] ), "VEC3", 3 ),
    };
    const asset = new ModelAsset( scene, new JsonResource( content( fakeNode( 0, "m", { mesh: fakeMesh( 0, TWO_TARGETS ), instancing } ) ) ) );
    await asset.load();
    asset.createInstance();
    expect( summary( received ) ).toEqual( [ [ "unsupported_feature", "morph targets in instanced nodes", asset ] ] );
    expect( received[0].message ).toContain( "morph targets are ignored" );
} );
