// 古い形式の tileset JSON の読み替え (normalizeTilesetJson)

import Tiles3DNode from "../dist/es/3dtiles/Tiles3DNode";
import { normalizeTilesetJson } from "../dist/es/3dtiles/normalizeTilesetJson";


// 正規化は検証より前に生 JSON を辿るので、そこでも上限が要る
test( "normalizeTilesetJson stops recursing at the depth limit", () => {
    let node = { boundingVolume: { box: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] }, content: { url: "a.glb" } };
    const root_json = node;
    for ( let i = 0; i < Tiles3DNode.MAX_NODE_DEPTH + 40; ++i ) {
        const child = { boundingVolume: { box: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] }, content: { url: "c.glb" } };
        node.children = [child];
        node = child;
    }

    normalizeTilesetJson( { asset: { version: "1.1" }, geometricError: 1, root: root_json } );

    // 深さ 0 (ルート) から上限までは url -> uri へ写っている
    let cursor = root_json;
    for ( let depth = 0; depth <= Tiles3DNode.MAX_NODE_DEPTH; ++depth ) {
        expect( cursor.content.uri ).toBe( depth === 0 ? "a.glb" : "c.glb" );
        cursor = cursor.children[0];
    }

    // それより深い節点はノード構築もされないので、正規化もしない。
    expect( cursor.content.uri ).toBeUndefined();
    expect( cursor.children[0].content.uri ).toBeUndefined();
} );


test( "normalizeTilesetJson maps legacy content.url to uri", () => {
    const json = {
        asset: { version: "1.0" },
        geometricError: 1,
        root: {
            boundingVolume: { box: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] },
            content: { url: "tile.glb" },
            children: [
                {
                    boundingVolume: { box: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] },
                    contents: [ { url: "a.b3dm" }, { uri: "b.glb" } ],
                },
            ],
        },
    };

    normalizeTilesetJson( json );
    expect( json.root.content.uri ).toBe( "tile.glb" );
    expect( json.root.children[0].contents[0].uri ).toBe( "a.b3dm" );
    expect( json.root.children[0].contents[1].uri ).toBe( "b.glb" );
} );
