// tileset JSON の対応形式の検査 (Tiles3DValidator)

import { validateTiles3DJson } from "../dist/es/3dtiles/Tiles3DValidator";


test( "validateTiles3DJson accepts supported content files", () => {
    const result = validateTiles3DJson( {
        asset: { version: "1.0" }, geometricError: 64,
        root: {
            boundingVolume: { box: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] },
            geometricError: 10,
            content: { uri: "root.b3dm" },
            children: [
                { boundingVolume: {}, geometricError: 0, content: { uri: "child.glb" } },
            ],
        },
    } );

    expect( result.format_error ).toEqual( [] );
    expect( result.unsupported_file ).toEqual( [] );
} );


// tileset.schema.json / tile.schema.json は geometricError を required とする。欠けていても挙動 (0 として扱う) は変えず、報告だけする
test( "validateTiles3DJson reports a missing geometricError on the tileset and on tiles", () => {
    const tile = ( extra ) => ( { boundingVolume: {}, ...extra } );
    const result = validateTiles3DJson( {
        asset: { version: "1.0" },
        root: tile( {
            geometricError: 10,
            children: [
                tile( { content: { uri: "タイル🌏.glb" } } ),
                tile( { geometricError: 0 } ),
                tile( { geometricError: 5, children: [ tile( {} ), tile( { geometricError: null } ) ] } ),
            ],
        } ),
    } );
    expect( result.format_error ).toEqual( [ "geometricError is missing on the tileset and on 3 tile(s)" ] );

    const tiles_only = validateTiles3DJson( { asset: { version: "1.0" }, geometricError: 1, root: tile( {} ) } );
    expect( tiles_only.format_error ).toEqual( [ "geometricError is missing on 1 tile(s)" ] );

    const tileset_only = validateTiles3DJson( { asset: { version: "1.0" }, root: tile( { geometricError: 0 } ) } );
    expect( tileset_only.format_error ).toEqual( [ "geometricError is missing on the tileset" ] );

    const complete = validateTiles3DJson( { asset: { version: "1.0" }, geometricError: 0, root: tile( { geometricError: 0 } ) } );
    expect( complete.format_error ).toEqual( [] );
} );


test( "validateTiles3DJson reports unsupported files", () => {
    const result = validateTiles3DJson( {
        asset: { version: "1.0" },
        root: {
            boundingVolume: {},
            geometricError: 10,
            viewerRequestVolume: { sphere: [0, 0, 0, 1] },
            content: { uri: "root.pnts" },
            children: [
                { boundingVolume: {}, geometricError: 0, content: { uri: "child.i3dm" } },
            ],
        },
    } );

    expect( result.unsupported_file ).toEqual( ["root.pnts", "child.i3dm"] );
} );


test( "validateTiles3DJson walks every descendant, not only the root's children", () => {
    const leaf = { boundingVolume: {}, geometricError: 0, viewerRequestVolume: { sphere: [0, 0, 0, 1] }, content: { uri: "leaf.pnts" } };
    const result = validateTiles3DJson( {
        asset: { version: "1.0" },
        root: {
            boundingVolume: {}, geometricError: 10, content: { uri: "root.b3dm" },
            children: [ { boundingVolume: {}, geometricError: 5, content: { uri: "child.b3dm" }, children: [ leaf ] } ],
        },
    } );

    expect( result.unsupported_file ).toEqual( ["leaf.pnts"] );
} );


// 仕様 (Tile JSON): content.uri に拡張子は要らない。形式の拡張子が無い URI は取得後に中身で決まるので、
// 構文だけで未対応とは報告しない (拡張子で未対応と分かる pnts などは報告する)
test( "validateTiles3DJson does not report a content uri without a 3D Tiles format extension", () => {
    const result = validateTiles3DJson( {
        asset: { version: "1.0" },
        root: {
            boundingVolume: {}, geometricError: 10, content: { uri: "tiles/123" },
            children: [
                { boundingVolume: {}, geometricError: 0, content: { uri: "api/tile.php?id=7" } },
                { boundingVolume: {}, geometricError: 0, content: { uri: "v1.2/タイル🌏" } },
                { boundingVolume: {}, geometricError: 0, content: { uri: "model.bin" } },
                { boundingVolume: {}, geometricError: 0, content: { uri: "points.pnts" } },
                { boundingVolume: {}, geometricError: 0, content: { uri: "composite.CMPT#a" } },
            ],
        },
    } );

    expect( result.unsupported_file ).toEqual( [ "points.pnts", "composite.CMPT#a" ] );
} );


test( "validateTiles3DJson ignores the query, the hash and the case of the content extension", () => {
    const result = validateTiles3DJson( {
        asset: { version: "1.0" },
        root: {
            boundingVolume: {}, geometricError: 10, content: { uri: "tile.GLB?v=2" },
            children: [
                { boundingVolume: {}, geometricError: 0, content: { uri: "a/b.b3dm#x" } },
                { boundingVolume: {}, geometricError: 0, content: { uri: "points.PNTS?v=1" } },
            ],
        },
    } );

    expect( result.unsupported_file ).toEqual( ["points.PNTS?v=1"] );
} );


test( "validateTiles3DJson inspects contents[] entries", () => {
    const json = {
        asset: { version: "1.1" },
        geometricError: 1,
        root: {
            boundingVolume: { box: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] },
            contents: [ { uri: "ok.glb" }, { uri: "bad.pnts" } ],
        },
    };
    const result = validateTiles3DJson( json );
    expect( result.unsupported_file ).toContain( "bad.pnts" );
} );
