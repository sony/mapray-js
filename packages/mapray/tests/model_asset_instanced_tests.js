// ModelAsset.createInstancedNode / createParts のユニットテスト。
//
// gltf.Content 相当の最小オブジェクト (model_asset_tests と同じ流儀) を
// Tool.load 境界のスタブから返し、1 つの InstancedMeshNode の 1 つの段にプリミティブ毎の部品が並ぶ構成、
// 各部品の transform が createInstance の同じプリミティブの MeshNode の world 行列と一致すること (オラクル)、
// 別のモデルの部品を粗い段に加えると遠方で選ばれること、skin とアニメーションの拒否を検証する。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

jest.mock( "../dist/es/gltf/Tool.js", () => ( {
    __esModule: true,
    default: { load: async ( body ) => body },
} ) );

import GeoMath from "../dist/es/GeoMath";
import Scene from "../dist/es/Scene";
import Resource from "../dist/es/Resource";
import ModelAsset from "../dist/es/ModelAsset";
import MeshNode from "../dist/es/MeshNode";
import InstancedMeshNode from "../dist/es/InstancedMeshNode";
import Node from "../dist/es/Node";
import Updater from "../dist/es/animation/Updater";
import MaterialHook from "../dist/es/MaterialHook";


// --- ヘルパー ---------------------------------------------------------

function createScene()
{
    const stub = createGLStub();
    const viewer = {
        // updateNodeFrame は主カメラの姿勢と視体積 (と影のカスケード) から判定のビューを作る
        camera: {
            canvas_size: { width: 4, height: 4 },
            getFocalLength: () => 4,
            near: 1,
            view_to_gocs: GeoMath.setIdentity( GeoMath.createMatrix() ),
            volume_planes: [],
            createRenderInfo() { return { volume_planes: this.volume_planes }; },
        },
        computeShadowCascadeViewProjs: () => false,
        frame_number: 1,
        getElevation: () => 0,
        getVisibility: () => true,
    };
    const scene = new Scene( viewer, createGLEnvStub( stub ) );
    return { scene, viewer };
}


function createStage( viewer )
{
    return {
        viewer,
        getRenderTarget: () => "SCENE",
        getVolumePlanes: () => [],
        gocs_to_view: GeoMath.setIdentity( GeoMath.createMatrix() ),
        view_to_gocs: GeoMath.setIdentity( GeoMath.createMatrix() ),
        onPushPrimitive() {},
    };
}


class JsonResource extends Resource {
    constructor( json ) { super(); this._json = json; }
    async load() { return this._json; }
}


function accessor( typed_array, type, num_components, component_type = 5126 )
{
    return {
        normalized: false,
        byteOffset: 0,
        componentType: component_type,
        type,
        count: typed_array.length / num_components,
        min: null,
        max: null,
        bufferView: {
            byteOffset: 0,
            byteStride: 0,
            buffer: { binary: typed_array.buffer },
        },
    };
}


function fakeNode( index, name, fields = {} )
{
    return {
        index,
        commonData: { getName: () => name },
        children: [],
        matrix: null,
        translation: null,
        rotation: null,
        scale: null,
        mesh: null,
        skin: -1,
        instancing: null,
        ...fields,
    };
}


/** POSITION だけのプリミティブを materials の数だけ持つ gltf.Mesh 相当 */
function fakeMesh( mesh_index, materials, extra_attributes = {} )
{
    const positions = new Float32Array( [ 0, 0, 0,  1, 0, 0,  0, 0, 4 ] );
    return {
        index: mesh_index,
        primitives: materials.map( material => ( {
            mode: 4,
            attributes: {
                POSITION: accessor( positions, "VEC3", 3 ),
                ...extra_attributes,
            },
            indices: null,
            material,
            variant_materials: new Map(),
            targets: [],
        } ) ),
    };
}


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


/**
 * 3 段の階層に 4 プリミティブを持つ gltf.Content 相当
 *
 * base (translation, mesh 0: 1 prim) -> arm (TRS 全部、mesh 1: 2 prims)
 * -> tip (matrix 指定、mesh 2: 1 prim)。base の下にメッシュ無しの empty も置く。
 */
function buildTreeContent()
{
    const tip = fakeNode( 2, "tip", {
        // X 軸 90 度回転 + 平行移動 [5, 6, 7] (列優先)
        matrix: [ 1, 0, 0, 0,  0, 0, 1, 0,  0, -1, 0, 0,  5, 6, 7, 1 ],
        mesh: fakeMesh( 2, [ fakeGltfMaterial( 2 ) ] ),
    } );
    const arm = fakeNode( 1, "arm", {
        translation: [0, 0, 8],
        rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2],
        scale: [2, 2, 2],
        mesh: fakeMesh( 1, [ fakeGltfMaterial( 1 ), fakeGltfMaterial( 3 ) ] ),
        children: [tip],
    } );
    const empty = fakeNode( 3, "empty", { translation: [100, 0, 0] } );
    const base = fakeNode( 0, "base", {
        translation: [1, 2, 3],
        mesh: fakeMesh( 0, [ fakeGltfMaterial( 0 ) ] ),
        children: [arm, empty],
    } );
    return {
        scenes: [ { root_nodes: [base] } ],
        default_scene_index: 0,
        animations: [ {
            name: "spin",
            channels: [ {
                target: 1, transform: "translation", interpolation: "LINEAR", pointer: null,
                time: accessor( new Float32Array( [0, 1] ), "SCALAR", 1 ),
                value_data: accessor( new Float32Array( [0, 0, 0, 1, 0, 0] ), "VEC3", 3 ),
            } ],
        } ],
        skins: [],
        lights: [],
        material_variants: [],
    };
}


function buildSkinContent()
{
    const weights = new Float32Array( [ 1, 0, 0, 0,  1, 0, 0, 0,  0, 1, 0, 0 ] );
    const joints  = new Uint8Array( [ 0, 0, 0, 0,  0, 0, 0, 0,  1, 0, 0, 0 ] );
    const ibm = new Float32Array( 32 );
    ibm[0] = ibm[5] = ibm[10] = ibm[15] = 1;
    ibm[16] = ibm[21] = ibm[26] = ibm[31] = 1;
    ibm[30] = -4;

    const j1 = fakeNode( 2, "j1", { translation: [0, 0, 4] } );
    const j0 = fakeNode( 1, "j0", { children: [j1] } );
    const skinned = fakeNode( 0, "skinned", {
        mesh: fakeMesh( 0, [ null ], {
            JOINTS_0:  accessor( joints, "VEC4", 4, 5121 ),
            WEIGHTS_0: accessor( weights, "VEC4", 4 ),
        } ),
        skin: 0,
    } );
    return {
        scenes: [ { root_nodes: [skinned, j0] } ],
        default_scene_index: 0,
        animations: [],
        skins: [ { inverse_bind_matrices: accessor( ibm, "MAT4", 16 ), joints: [1, 2] } ],
        lights: [],
        material_variants: [],
    };
}


async function loadAsset( scene, content )
{
    const asset = new ModelAsset( scene, new JsonResource( content ) );
    await asset.load();
    return asset;
}


function collectNodes( node, out = [] )
{
    out.push( node );
    for ( const child of node.children ) collectNodes( child, out );
    return out;
}


// --- 構成 -----------------------------------------------------------------

test( "createInstancedNode builds one InstancedMeshNode whose single level has one part per primitive", async () => {
    const { scene } = createScene();
    const asset = await loadAsset( scene, buildTreeContent() );

    const node = asset.createInstancedNode( 16 );
    expect( node ).toBeInstanceOf( InstancedMeshNode );
    expect( [ node.capacity, node.count, node.children.length, node.hysteresis ] ).toEqual( [ 16, 0, 0, 0.1 ] );
    expect( node.levels.map( level => [ level.geometric_error, level.parts.length ] ) ).toEqual( [ [ 0, 4 ] ] );
    const parts = node.levels[0].parts;
    expect( parts.every( part => part.material_hook === null && part.cast_shadows === true && part.transform.length === 16 ) ).toBe( true );

    // Mesh / PbrMaterial は createInstance と同じ共有資源
    const reference = collectNodes( asset.createInstance() ).filter( n => n instanceof MeshNode );
    expect( reference.length ).toBe( 4 );
    expect( new Set( parts.map( p => p.mesh ) ).size ).toBe( 4 );
    for ( const mesh_node of reference ) {
        const twin = parts.find( p => p.mesh === mesh_node.mesh );
        expect( twin ).toBeDefined();
        expect( twin.material ).toBe( mesh_node.material );
    }

    // 2 つ作ってもノードとバッファは別、資源は共有
    const second = asset.createInstancedNode( 2 );
    expect( second ).not.toBe( node );
    expect( second._instance_buffer ).not.toBe( node._instance_buffer );
    expect( second.levels[0].parts[0].mesh ).toBe( parts[0].mesh );
} );


test( "createParts gives each part its own transform, also for the primitives of one glTF node", async () => {
    const { scene } = createScene();
    const asset = await loadAsset( scene, buildTreeContent() );
    const transforms = asset.createParts().map( part => part.transform );
    // arm の 2 つのプリミティブは同じ値で別の行列
    expect( new Set( transforms ).size ).toBe( 4 );
    expect( new Set( transforms.map( t => Array.from( t ).join() ) ).size ).toBe( 3 );
} );


test( "each part transform equals the model-root-relative world matrix of the createInstance MeshNode", async () => {
    const { scene, viewer } = createScene();
    const asset = await loadAsset( scene, buildTreeContent() );

    // createInstance の木をシーンの根に単位変換で置き、MeshNode の world = モデル根相対にする
    const instance = asset.createInstance();
    scene.addNode( instance );
    scene.updateNodeFrame( createStage( viewer ) );
    const reference = collectNodes( instance ).filter( n => n instanceof MeshNode );

    const parts = asset.createInstancedNode( 4 ).levels[0].parts;
    expect( parts.length ).toBe( reference.length );

    let nontrivial = 0;
    for ( const part of parts ) {
        const twin = reference.find( n => n.mesh === part.mesh );
        const expected = twin.getWorldMatrix( GeoMath.createMatrix() );
        const pre = part.transform;
        for ( let k = 0; k < 16; ++k ) {
            expect( Math.abs( pre[k] - expected[k] ) ).toBeLessThan( 1e-6 );
        }
        // 回転かスケールを含む行列が実際に比較されていること
        if ( Math.abs( pre[0] - 1 ) > 1e-6 || Math.abs( pre[1] ) > 1e-6 || Math.abs( pre[6] ) > 1e-6 ) {
            ++nontrivial;
        }
    }
    expect( nontrivial ).toBeGreaterThanOrEqual( 3 );

    // 独立計算: base T(1,2,3) × arm (T(0,0,8) R_z(90) S(2)) の平行移動は (1, 2, 11)、x 軸は 2 倍で y 方向
    const arm = parts.find( p => Math.abs( p.transform[14] - 11 ) < 1e-6 && Math.abs( p.transform[1] - 2 ) < 1e-6 );
    expect( arm ).toBeDefined();
    const arm_pre = arm.transform;
    expect( arm_pre[12] ).toBeCloseTo( 1, 6 );
    expect( arm_pre[13] ).toBeCloseTo( 2, 6 );
    expect( arm_pre[0] ).toBeCloseTo( 0, 6 );
    expect( arm_pre[4] ).toBeCloseTo( -2, 6 );
    expect( arm_pre[5] ).toBeCloseTo( 0, 6 );
} );


test( "the node renders one renderable per part with its transform and the shared count", async () => {
    const { scene, viewer } = createScene();
    const asset = await loadAsset( scene, buildTreeContent() );

    const node = asset.createInstancedNode( 8 );
    node.setCount( 3 );
    scene.addNode( node );
    scene.updateNodeFrame( createStage( viewer ) );

    const renderables = scene._renderables;
    const parts = node.levels[0].parts;
    expect( renderables.length ).toBe( 4 );
    renderables.forEach( ( r, i ) => {
        expect( r.node ).toBe( node );
        expect( Array.from( r.instance_pre ) ).toEqual( Array.from( parts[i].transform ) );
        expect( r.instance_count ).toBe( 3 );
        expect( r.instance_bucket ).toBe( 0 );
        expect( r.instance_buffer ).toBe( node._instance_buffer );
        expect( r.mesh ).toBe( parts[i].mesh );
        expect( r.model_material._options.has_instancing ).toBe( true );
    } );
} );


// 焦点距離 4 px、近面 1 m: 幾何誤差 2 m の段は球の面までの距離が 8 m を超えると選ばれる
test( "the parts of a second asset added as a coarser level are chosen far away", async () => {
    const { scene, viewer } = createScene();
    const detailed = await loadAsset( scene, buildTreeContent() );
    const coarse = await loadAsset( scene, {
        scenes: [ { root_nodes: [ fakeNode( 0, "coarse", { translation: [ 0, 0, 1 ], mesh: fakeMesh( 0, [ fakeGltfMaterial( 0 ) ] ) } ) ] } ],
        default_scene_index: 0, animations: [], skins: [], lights: [], material_variants: [],
    } );
    const hook = new MaterialHook( { fragment_glsl: "void material( inout MaterialInputs m ) {}" } );
    const coarse_parts = coarse.createParts( { material_hook: hook, cast_shadows: false } );
    expect( coarse_parts.map( p => [ p.material_hook, p.cast_shadows, p.transform[14] ] ) ).toEqual( [ [ hook, false, 1 ] ] );

    const node = detailed.createInstancedNode( 2, { levels: [ { geometric_error: 2, parts: coarse_parts } ], hysteresis: 0 } );
    expect( node.levels.map( l => [ l.geometric_error, l.parts.length ] ) ).toEqual( [ [ 0, 4 ], [ 2, 1 ] ] );
    expect( node.hysteresis ).toBe( 0 );
    const far = GeoMath.setIdentity( GeoMath.createMatrix() );
    far[12] = 1000;
    node.setInstanceTransform( 1, far );
    node.setCount( 2 );
    scene.addNode( node );
    scene.updateNodeFrame( createStage( viewer ) );

    // 原点のインスタンスは形の球の面まで近面より近いので細かい段、1000 m 先は粗い段
    expect( Array.from( node.getInstanceLevels( 0, new Int8Array( 2 ) ) ) ).toEqual( [ 0, 1 ] );
    const renderables = scene._renderables;
    expect( renderables.map( r => [ r.instance_bucket, r.instance_count ] ) ).toEqual( [ [ 0, 1 ], [ 0, 1 ], [ 0, 1 ], [ 0, 1 ], [ 1, 1 ] ] );
    expect( renderables[4].mesh ).toBe( coarse_parts[0].mesh );
    expect( renderables[4].hook ).toBe( hook );
    expect( renderables[4].cast_shadows ).toBe( false );
} );


// --- 拒否 -------------------------------------------------------------------

test( "createInstancedNode and createParts reject an unloaded asset", () => {
    const { scene } = createScene();
    const unloaded = new ModelAsset( scene, new JsonResource( buildTreeContent() ) );
    expect( () => unloaded.createInstancedNode( 4 ) ).toThrow( "not loaded" );
    expect( () => unloaded.createParts() ).toThrow( "not loaded" );
} );


test( "createInstancedNode rejects a non-positive or non-integer capacity", async () => {
    const { scene } = createScene();
    const asset = await loadAsset( scene, buildTreeContent() );
    expect( () => asset.createInstancedNode( 0 ) ).toThrow( "capacity" );
    expect( () => asset.createInstancedNode( 1.5 ) ).toThrow( "capacity" );
} );


test( "createInstancedNode rejects a non-numeric level geometric_error", async () => {
    const { scene } = createScene();
    const asset = await loadAsset( scene, buildTreeContent() );
    expect( () => asset.createInstancedNode( 2, { levels: [ { geometric_error: "1", parts: [] } ] } ) ).toThrow( TypeError );
} );


test( "createInstancedNode and createParts reject a model without mesh primitives", async () => {
    const { scene } = createScene();
    const empty = await loadAsset( scene, {
        scenes: [ { root_nodes: [ fakeNode( 0, "empty" ) ] } ],
        default_scene_index: 0,
        animations: [],
        skins: [],
        lights: [],
        material_variants: [],
    } );
    expect( () => empty.createInstancedNode( 4 ) ).toThrow( "no mesh primitives" );
    expect( () => empty.createParts() ).toThrow( "no mesh primitives" );
} );


test( "skinned models cannot be instanced", async () => {
    const { scene } = createScene();
    const asset = await loadAsset( scene, buildSkinContent() );
    expect( () => asset.createInstancedNode( 4 ) ).toThrow( "skinned models are not supported for instancing" );
    expect( () => asset.createParts() ).toThrow( "skinned models are not supported for instancing" );
    // createInstance は引き続き使える
    expect( () => asset.createInstance() ).not.toThrow();
} );


test( "a skinned model is refused for instancing even when the skinned node is hidden by KHR_node_visibility", async () => {
    const { scene } = createScene();
    const content = buildSkinContent();
    content.scenes[0].root_nodes[0].visible = false;
    const asset = await loadAsset( scene, content );
    expect( () => asset.createParts() ).toThrow( "skinned models are not supported for instancing" );
} );


test( "named nodes, animation and material variants are refused for the instanced node", async () => {
    const { scene } = createScene();
    const asset = await loadAsset( scene, buildTreeContent() );
    const node = asset.createInstancedNode( 4 );
    const updater = new Updater();

    expect( () => asset.bindAnimation( node, "spin", updater ) ).toThrow( "not supported for instanced models" );
    expect( () => asset.unbindAnimation( node, updater ) ).toThrow( "not supported for instanced models" );
    expect( () => asset.getNode( node, "arm" ) ).toThrow( "not supported for instanced models" );

    // createInstance のインスタンスには接続できる
    const instance = asset.createInstance();
    expect( () => asset.bindAnimation( instance, "spin", updater ) ).not.toThrow();
} );


test( "createInstancedNode leaves out the primitives of nodes hidden by KHR_node_visibility", async () => {
    const { scene } = createScene();
    const material = fakeGltfMaterial( 0 );
    const shown = fakeNode( 0, "shown", { mesh: fakeMesh( 0, [ material ] ) } );
    const hidden = fakeNode( 1, "hidden", { visible: false, mesh: fakeMesh( 1, [ material ] ), children: [ fakeNode( 2, "child", { mesh: fakeMesh( 2, [ material ] ) } ) ] } );
    const asset = await loadAsset( scene, { scenes: [ { root_nodes: [ shown, hidden ] } ], default_scene_index: 0, animations: [], skins: [], lights: [], material_variants: [] } );
    expect( asset.createInstancedNode( 4 ).levels[0].parts.length ).toBe( 1 );
    expect( asset.createParts().length ).toBe( 1 );
} );


test( "each part is drawn mirrored when exactly one of the node world and the part transform is a mirror", async () => {
    const { scene, viewer } = createScene();
    const asset = await loadAsset( scene, buildTreeContent() );
    const node = asset.createInstancedNode( 4 );
    node.setCount( 1 );
    const mirror = new Node();
    mirror.addChild( asset.createInstancedNode( 4 ) );
    mirror.children[0].setCount( 1 );
    mirror.setLocalScale( [ -1, 1, 1 ] );
    // 部品の 1 つを鏡像の transform にした段
    const parts = node.levels[0].parts.map( ( part, i ) => {
        if ( i !== 0 ) return part;
        const transform = GeoMath.copyMatrix( part.transform, GeoMath.createMatrix() );
        transform[0] = -transform[0]; transform[1] = -transform[1]; transform[2] = -transform[2];
        return { ...part, transform };
    } );
    node.removeLevel( 0 );
    node.addLevel( { geometric_error: 0, parts } );
    scene.addNode( node );
    scene.addNode( mirror );
    scene.updateNodeFrame( createStage( viewer ) );

    const mirrored = node => scene._renderables.filter( r => r.node === node ).map( r => r.mirrored );
    expect( mirrored( node ) ).toEqual( [ true, false, false, false ] );
    expect( mirrored( mirror.children[0] ) ).toEqual( [ true, true, true, true ] );
} );
