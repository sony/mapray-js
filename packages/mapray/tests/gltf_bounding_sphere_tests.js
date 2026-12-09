// glTF から作る Mesh の境界球のユニットテスト。
//
// 境界球を読むのはシーングラフ (ModelAsset) のノードだけなので、ModelAsset の経路では求め、
// ModelContainer (ModelEntity) の経路では求めない。同じ POSITION アクセサを共有する
// プリミティブでは 1 回だけ求める。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

jest.mock( "../dist/es/gltf/Tool.js", () => ( {
    __esModule: true,
    default: { load: async ( body ) => body },
} ) );

import Mesh from "../dist/es/Mesh";
import Scene from "../dist/es/Scene";
import Resource from "../dist/es/Resource";
import ResourceCache from "../dist/es/ResourceCache";
import ModelAsset from "../dist/es/ModelAsset";
import ModelContainer from "../dist/es/ModelContainer";
import MeshNode from "../dist/es/MeshNode";


// --- ヘルパー ---------------------------------------------------------

function createScene()
{
    const stub = createGLStub();
    const viewer = {
        camera: { canvas_size: { width: 4, height: 4 } },
        frame_number: 1,
        getElevation: () => 0,
        getVisibility: () => true,
    };
    return new Scene( viewer, createGLEnvStub( stub ) );
}


/** ModelContainer が要求する分だけの Scene モック */
function createSceneMock()
{
    return {
        glenv: createGLEnvStub( createGLStub() ),
        viewer: {},
        pbr_quality: "full",
        resource_cache: new ResourceCache(),
    };
}


class JsonResource extends Resource {
    constructor( json ) { super(); this._json = json; }
    async load() { return this._json; }
}


/** 原点で直角の三角形 (0, 0, 0), (1, 0, 0), (0, 0, 4)。最小包含球は斜辺の中点を中心とする */
const TRIANGLE = [ 0, 0, 0,  1, 0, 0,  0, 0, 4 ];
const TRIANGLE_CENTER = [ 0.5, 0, 2 ];
const TRIANGLE_RADIUS = Math.hypot( 1, 4 ) / 2;


function positionAccessor( values = TRIANGLE )
{
    const positions = new Float32Array( values );
    return {
        normalized: false,
        byteOffset: 0,
        componentType: 5126,
        type: "VEC3",
        count: positions.length / 3,
        min: null,
        max: null,
        bufferView: {
            byteOffset: 0,
            byteStride: 0,
            buffer: { binary: positions.buffer },
        },
    };
}


function primitive( position )
{
    return {
        mode: 4,
        attributes: { POSITION: position },
        indices: null,
        material: null,
        variant_materials: new Map(),
        targets: [],
    };
}


function fakeNode( index, mesh )
{
    return {
        index,
        commonData: { getName: () => "node" + index },
        children: [],
        matrix: null,
        translation: null,
        rotation: null,
        scale: null,
        mesh,
        skin: -1,
        instancing: null,
    };
}


/** 1 ノード・1 メッシュの gltf.Content 相当 (ModelAsset 用) */
function assetContent( primitives )
{
    return {
        scenes: [ { root_nodes: [ fakeNode( 0, { index: 0, primitives } ) ] } ],
        default_scene_index: 0,
        animations: [],
        skins: [],
        lights: [],
        material_variants: [],
    };
}


async function meshNodesOf( content )
{
    const asset = new ModelAsset( createScene(), new JsonResource( content ) );
    await asset.load();
    const nodes = [];
    const visit = node => {
        if ( node instanceof MeshNode ) nodes.push( node );
        node.children.forEach( visit );
    };
    visit( asset.createInstance() );
    return nodes;
}


function expectSphere( sphere, center, radius )
{
    for ( let i = 0; i < 3; ++i ) {
        expect( sphere.center[i] ).toBeCloseTo( center[i], 6 );
    }
    expect( sphere.radius ).toBeCloseTo( radius, 6 );
}


afterEach( () => {
    jest.restoreAllMocks();
} );


// --- 経路ごとの有無 ---------------------------------------------------

test( "a ModelAsset mesh gets the minimal sphere of its POSITION", async () => {
    const [ node ] = await meshNodesOf( assetContent( [ primitive( positionAccessor() ) ] ) );
    expectSphere( node.mesh.bounding_sphere, TRIANGLE_CENTER, TRIANGLE_RADIUS );
} );


test( "a ModelContainer mesh gets no sphere", () => {
    const content = {
        scenes: [ { name: "scene", root_nodes: [ { matrix: null, children: [], mesh: { primitives: [ primitive( positionAccessor() ) ] } } ] } ],
        default_scene_index: 0,
    };
    const spy = jest.spyOn( Mesh, "computeBoundingSphere" );
    const prims = new ModelContainer( createSceneMock(), content ).createPrimitives();
    expect( prims ).toHaveLength( 1 );
    expect( prims[0].mesh ).toBeInstanceOf( Mesh );
    expect( prims[0].mesh.bounding_sphere ).toBeUndefined();
    expect( spy ).not.toHaveBeenCalled();
} );


// --- 共有アクセサ -----------------------------------------------------

test( "primitives sharing a POSITION accessor compute its sphere once", async () => {
    const shared = positionAccessor();
    const other = positionAccessor( [ 0, 0, 0,  2, 0, 0 ] );
    const spy = jest.spyOn( Mesh, "computeBoundingSphere" );
    const nodes = await meshNodesOf( assetContent( [ primitive( shared ), primitive( shared ), primitive( other ) ] ) );

    expect( spy ).toHaveBeenCalledTimes( 2 );
    expect( nodes ).toHaveLength( 3 );
    expect( nodes[0].mesh ).not.toBe( nodes[1].mesh );
    expectSphere( nodes[0].mesh.bounding_sphere, TRIANGLE_CENTER, TRIANGLE_RADIUS );
    expectSphere( nodes[1].mesh.bounding_sphere, TRIANGLE_CENTER, TRIANGLE_RADIUS );
    expectSphere( nodes[2].mesh.bounding_sphere, [ 1, 0, 0 ], 1 );
} );
