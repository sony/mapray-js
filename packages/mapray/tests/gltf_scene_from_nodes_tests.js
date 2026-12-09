// scenes の無い glTF を ModelAsset で読むと、ノードがあってもメッシュが 1 つも読まれなかった
import GltfTool from "../dist/es/gltf/Tool";


/** scenes を持たず、base の子に arm を持つ glTF (メッシュは持たない) */
function nodesWithoutScenes()
{
    return {
        asset: { version: "2.0" },
        nodes: [
            { name: "base", children: [ 1 ] },
            { name: "arm" },
            { name: "loose" },
        ],
    };
}


test( "with scene_from_nodes a glTF without scenes gets one scene whose roots are the nodes without a parent", async () => {
    const content = await GltfTool.load( nodesWithoutScenes(), { scene_from_nodes: true } );

    expect( content.scenes.length ).toBe( 1 );
    const roots = content.scenes[0].root_nodes;
    expect( roots.map( node => node.index ) ).toEqual( [ 0, 2 ] );
    expect( roots[0].children.map( node => node.index ) ).toEqual( [ 1 ] );
    expect( content.default_scene_index ).toBe( -1 );
} );


test( "without scene_from_nodes a glTF without scenes has no scene", async () => {
    const content = await GltfTool.load( nodesWithoutScenes() );

    expect( content.scenes.length ).toBe( 0 );
} );


test( "scene_from_nodes leaves a glTF that has scenes as it is", async () => {
    const json = { ...nodesWithoutScenes(), scenes: [ { nodes: [ 2 ] } ], scene: 0 };
    const content = await GltfTool.load( json, { scene_from_nodes: true } );

    expect( content.scenes.length ).toBe( 1 );
    expect( content.scenes[0].root_nodes.map( node => node.index ) ).toEqual( [ 2 ] );
} );
