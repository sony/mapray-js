// 同じモデルの .glb (BIN チャンク) と .gltf (外部 .bin) を実際の解析器で読み、同じ内容になることを見る。
// 描画までは見ない (ModelAsset が .glb を binary で取得する経路は model_asset_tests.js が見る)。
import fs from "fs";
import path from "path";
import GltfTool from "../dist/es/gltf/Tool";
import { readFloatAccessor } from "../dist/es/gltf/readFloatAccessor";


const DIR = path.resolve( __dirname, "../../../test-data/scene-graph/animated-morph-cube" );

/** jsdom の ArrayBuffer に写す (Node の Buffer の ArrayBuffer は、解析器の instanceof ArrayBuffer に当たらない) */
function readBytes( name )
{
    const bytes = new Uint8Array( fs.readFileSync( path.join( DIR, name ) ) );
    return bytes.buffer;
}

function loadGlb()
{
    return GltfTool.load( readBytes( "AnimatedMorphCube.glb" ) );
}

/** .gltf の外部 uri は同じディレクトリのファイルから返す */
function loadGltf()
{
    const json = JSON.parse( fs.readFileSync( path.join( DIR, "AnimatedMorphCube.gltf" ), "utf8" ) );
    const base_resource = { loadSubResource: async uri => readBytes( uri ) };
    return GltfTool.load( json, { base_resource } );
}

function primitivesOf( content )
{
    const out = [];
    const visit = node => {
        if ( node.mesh ) out.push( ...node.mesh.primitives );
        node.children.forEach( visit );
    };
    content.scenes.forEach( scene => scene.root_nodes.forEach( visit ) );
    return out;
}

const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

function floats( accessor )
{
    return Array.from( readFloatAccessor( accessor, COMPONENTS[accessor.type] ) );
}

/** インデックスの値 (glTF の componentType 5121 / 5123 / 5125 = UNSIGNED_BYTE / SHORT / INT) */
const INDEX_ARRAYS = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array };

function indexValues( accessor )
{
    const view = accessor.bufferView;
    return Array.from( new INDEX_ARRAYS[accessor.componentType]( view.buffer.binary, view.byteOffset + accessor.byteOffset, accessor.count ) );
}

/** 頂点属性とモーフターゲットの値を、属性名ごとに並べる */
function geometryOf( content )
{
    return primitivesOf( content ).map( primitive => ( {
        mode: primitive.mode,
        indices: indexValues( primitive.indices ),
        attributes: Object.fromEntries( Object.entries( primitive.attributes ).map( ( [ name, a ] ) => [ name, floats( a ) ] ) ),
        targets: primitive.targets.map( target => Object.fromEntries( Object.entries( target ).map( ( [ name, a ] ) => [ name, floats( a ) ] ) ) ),
    } ) );
}


test( "a .glb and the .gltf with an external .bin read into the same vertices and morph targets", async () => {
    const [ glb, gltf ] = await Promise.all( [ loadGlb(), loadGltf() ] );
    const from_glb = geometryOf( glb );

    // AnimatedMorphCube は 24 頂点のプリミティブ 1 つに、POSITION / NORMAL / TANGENT の差分を持つターゲットが 2 つ
    expect( from_glb.length ).toBe( 1 );
    expect( from_glb[0].attributes.POSITION.length ).toBe( 24 * 3 );
    expect( from_glb[0].targets.length ).toBe( 2 );
    expect( geometryOf( gltf ) ).toEqual( from_glb );
} );


test( "a .glb and the .gltf with an external .bin read into the same animation keyframes", async () => {
    const [ glb, gltf ] = await Promise.all( [ loadGlb(), loadGltf() ] );
    const keyframes = content => content.animations.map( animation => animation.channels.map( channel => ( {
        transform: channel.transform,
        time: floats( channel.time ),
        value: floats( channel.value_data ),
    } ) ) );
    const from_glb = keyframes( glb );

    expect( from_glb.length ).toBe( 1 );
    expect( from_glb[0][0].time.length ).toBeGreaterThan( 1 );
    expect( keyframes( gltf ) ).toEqual( from_glb );
} );
