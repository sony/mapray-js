// 要求 (RequestManager の優先度・形式判定・失敗・中断・サイズ上限)

import GeoMath from "../dist/es/GeoMath";
import Viewer from "../dist/es/Viewer";
import { sanitizeUrlForNotification, sanitizeTextForNotification } from "../dist/es/3dtiles/Utility";
import { isAllowedContentUri } from "../dist/es/3dtiles/ContentUri";
import Tiles3DTileset from "../dist/es/3dtiles/Tiles3DTileset";
import Tiles3DNode from "../dist/es/3dtiles/Tiles3DNode";
import Tiles3DNodeContent from "../dist/es/3dtiles/Tiles3DNodeContent";
import TileTree from "../dist/es/3dtiles/TileTree";
import RequestManager from "../dist/es/3dtiles/RequestManager";
import { MaprayError } from "../dist/es/MaprayError";
import { createSceneMock, createBoxVolumeAt, flushMicrotasks, encodeText, encodeJson, GLB_JSON, GLB_BIN, pad4, createGlbBytes, createMinimalGlb, createB3dmBytes, feature_table_json, createLoadErrorSceneMock, createContentNodeMock, loadErrorFields, ROOT_TILESET_URL, resolveWithUrl } from "./helpers/tiles3d";


test( "TileTree reports parse_error when the provider rejects invalid root JSON", async () => {
    const provider = { init: () => Promise.reject( new SyntaxError( "invalid JSON" ) ) };
    const scene = createLoadErrorSceneMock( provider );
    new TileTree( scene );
    await flushMicrotasks();
    expect( scene.load_errors[0].code ).toBe( "parse_error" );
} );


/** RequestManager 構築用の scene モック */
function createRequestSceneMock( provider )
{
    return createSceneMock( undefined, { provider } );
}


/** リクエスト対象のメッシュ content モックを作る */
function createRequestContentMock( uri )
{
    let status = "NONE";
    let requested_buffer = undefined;
    let request_url = undefined;
    const node = {
        getBoundingBox: () => ( { getDistance: () => 100 } ),
        getGeometricError: () => 0,
        getContentBaseUrl: () => "",
    };
    return {
        uri,
        getType: () => "MESH",
        getStatus: () => status,
        setStatus: ( s ) => { status = s; },
        getNode: () => node,
        getRequestUrl: () => request_url,
        setRequestUrl: ( u ) => { request_url = u; },
        getRequestedMeshBuffer: () => requested_buffer,
        setRequestedMeshBuffer: ( b ) => { requested_buffer = b; },
    };
}


function createPriorityContentMock( uri, type, distance, geometric_error )
{
    let status = "NONE";
    let requested_buffer = undefined;
    let request_url = undefined;
    const node = {
        getBoundingBox: () => ( { getDistance: () => distance } ),
        getGeometricError: () => geometric_error ?? 0,
        getContentBaseUrl: () => "",
        // TILE 経路は external tileset の循環検出で祖先を辿る
        get contents() { return [content]; },
        parent: undefined,
    };
    const content = {
        uri,
        getType: () => type,
        getStatus: () => status,
        setStatus: ( s ) => { status = s; },
        getNode: () => node,
        getRequestUrl: () => request_url,
        setRequestUrl: ( u ) => { request_url = u; },
        getRequestedMeshBuffer: () => requested_buffer,
        setRequestedMeshBuffer: ( b ) => { requested_buffer = b; },
    };
    return content;
}


// 優先度ソートの比較子は「TILE 先行 (降順)」と「距離 - geometricError 昇順」で
// 向きが逆なので、符号を反転させても絵には出にくい。
test( "RequestManager requests tile JSON before mesh content", () => {
    const requested = [];
    const provider = {
        options: { relative_content_path: false },
        requestContent: ( uri ) => { requested.push( uri ); return new Promise( () => {} ); },
    };
    // in-flight 上限も 1 フレーム上限も十分大きく取り、順序だけを見る
    const manager = new RequestManager( createRequestSceneMock( provider ), 16, 16 );

    // 近い MESH を先に登録しても TILE が先に出る
    manager.requestContent( createPriorityContentMock( "near.b3dm", "MESH", 10 ) );
    manager.requestContent( createPriorityContentMock( "far.json", "TILE", 9000 ) );
    manager.requestContent( createPriorityContentMock( "mid.b3dm", "MESH", 50 ) );

    manager.update( [0, 0, 0] );

    expect( requested ).toEqual( [ "far.json", "near.b3dm", "mid.b3dm" ] );
} );


test( "RequestManager requests the nearest content first within one content type", () => {
    const requested = [];
    const provider = {
        options: { relative_content_path: false },
        requestContent: ( uri ) => { requested.push( uri ); return new Promise( () => {} ); },
    };
    const manager = new RequestManager( createRequestSceneMock( provider ), 16, 16 );

    manager.requestContent( createPriorityContentMock( "c.b3dm", "MESH", 300 ) );
    manager.requestContent( createPriorityContentMock( "a.b3dm", "MESH", 100 ) );
    manager.requestContent( createPriorityContentMock( "b.b3dm", "MESH", 200 ) );

    manager.update( [0, 0, 0] );

    expect( requested ).toEqual( [ "a.b3dm", "b.b3dm", "c.b3dm" ] );
} );


// 優先度キーは距離そのものではなく distance - geometricError。
// 粗いタイル (geometricError 大) を先に出して穴埋めを早くする。
test( "RequestManager priority subtracts the geometric error from the distance", () => {
    const requested = [];
    const provider = {
        options: { relative_content_path: false },
        requestContent: ( uri ) => { requested.push( uri ); return new Promise( () => {} ); },
    };
    const manager = new RequestManager( createRequestSceneMock( provider ), 16, 16 );

    // 距離だけで見れば near が先。geometricError を引くと coarse が先になる
    manager.requestContent( createPriorityContentMock( "near.b3dm", "MESH", 100, 0 ) );
    manager.requestContent( createPriorityContentMock( "coarse.b3dm", "MESH", 150, 120 ) );

    manager.update( [0, 0, 0] );

    expect( requested ).toEqual( [ "coarse.b3dm", "near.b3dm" ] );
} );


// 読み込み済みメッシュの登録順も同じキーで昇順。ここが降順になると
// 遠いタイルから GPU 転送されて手前が最後まで出ない。
test( "RequestManager returns loaded mesh contents nearest first", () => {
    const provider = {
        options: { relative_content_path: false },
        requestContent: () => new Promise( () => {} ),
    };
    const manager = new RequestManager( createRequestSceneMock( provider ), 16, 16 );

    const far = createPriorityContentMock( "far.b3dm", "MESH", 900 );
    const near = createPriorityContentMock( "near.b3dm", "MESH", 10 );
    const mid = createPriorityContentMock( "mid.b3dm", "MESH", 400 );
    for ( const content of [ far, near, mid ] ) {
        content.setRequestedMeshBuffer( new ArrayBuffer( 8 ) );
        manager.requestContent( content );
    }

    manager.update( [0, 0, 0] );

    expect( manager.getRequestedMeshContents().map( c => c.uri ) )
        .toEqual( [ "near.b3dm", "mid.b3dm", "far.b3dm" ] );
} );


test( "Tiles3DNodeContent leaves a content without a format extension for its bytes to decide", () => {
    const { node } = createContentNodeMock();
    const typeOf = ( uri ) => new Tiles3DNodeContent( node, { uri } ).getType();

    expect( typeOf( "tile.glb" ) ).toBe( "MESH" );
    expect( typeOf( "tile.B3DM?v=1" ) ).toBe( "MESH" );
    expect( typeOf( "sub/tileset.json#x" ) ).toBe( "TILE" );
    // 拡張子で未対応と分かる形式は読まない
    expect( typeOf( "points.pnts" ) ).toBe( "NONE" );
    expect( typeOf( "inst.i3dm" ) ).toBe( "NONE" );
    expect( typeOf( "" ) ).toBe( "NONE" );

    for ( const uri of [ "tiles/123", "api/tile.php?id=7", "model.bin", "v1.2/タイル🌏", "tile.", ".hidden", "a/b/c?format=glb" ] ) {
        expect( [ uri, typeOf( uri ) ] ).toEqual( [ uri, "UNKNOWN" ] );
    }
} );


test( "RequestManager decides the format of an extensionless content from its bytes", async () => {
    const bytes = ( text ) => new TextEncoder().encode( text ).buffer;
    const withMagic = ( magic ) => {
        const buffer = new Uint8Array( 32 );
        buffer.set( new TextEncoder().encode( magic ), 0 );
        return buffer.buffer;
    };
    const external = {
        asset: { version: "1.0" },
        geometricError: 0,
        root: {
            boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 10 ),
            geometricError: 0,
            content: { uri: "inner/leaf" },
        },
    };
    const responses = {
        "tiles/glb": createMinimalGlb(),
        "tiles/b3dm": createB3dmBytes( createMinimalGlb(), { feature_json: feature_table_json( { BATCH_LENGTH: 0 } ) } ),
        "tiles/external": bytes( " \n" + JSON.stringify( external ) ),
        "tiles/pnts": withMagic( "pnts" ),
        "tiles/cmpt": withMagic( "cmpt" ),
        "tiles/garbage": new Uint8Array( [ 0xff, 0xfe, 0x00, 0x01, 0x80 ] ).buffer,
        "tiles/empty": new ArrayBuffer( 0 ),
        "tiles/short": bytes( "glT" ),
        "tiles/array": bytes( "[1, 2]" ),
        "tiles/null": bytes( "null" ),
        "tiles/broken-json": bytes( "{\"asset\":" ),
        "tiles/glTF-lowercase": withMagic( "gltf" ),
    };
    const requested = [];
    const provider = {
        options: { relative_content_path: true },
        requestContent: ( uri, type ) => {
            requested.push( [ uri, type ] );
            return Promise.resolve( uri in responses ? responses[uri].slice( 0 ) : null );
        },
    };

    const scene = createSceneMock();
    const uris = Object.keys( responses );
    const tile_json = {
        asset: { version: "1.0" },
        root: {
            boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ),
            geometricError: 100,
            refine: "REPLACE",
            children: uris.map( uri => ( {
                boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 10 ), geometricError: 0, content: { uri },
            } ) ),
        },
    };
    const root = new Tiles3DNode( scene, new Tiles3DTileset( tile_json ), tile_json.root, undefined, { relative_content_path: true } );
    const contentOf = ( uri ) => root.children[uris.indexOf( uri )].contents[0];

    const manager = new RequestManager( { ...createRequestSceneMock( provider ), _owner: scene._owner, getEventEmitter: scene.getEventEmitter }, 64, 64 );
    for ( const uri of uris ) {
        manager.requestContent( contentOf( uri ) );
    }
    manager.update( [0, 0, 0] );
    await flushMicrotasks();

    // 種別が分からないので、どれもバイト列として取りに行く
    expect( requested.map( r => r[1] ) ).toEqual( uris.map( () => "ARRAYBUFFER" ) );

    expect( contentOf( "tiles/glb" ).getType() ).toBe( "MESH" );
    expect( contentOf( "tiles/glb" ).getMeshFileType() ).toBe( "glb" );
    expect( contentOf( "tiles/glb" ).getRequestedMeshBuffer().byteLength ).toBe( responses["tiles/glb"].byteLength );
    expect( contentOf( "tiles/b3dm" ).getMeshFileType() ).toBe( "b3dm" );
    expect( manager.getRequestedMeshContents() ).toEqual( expect.arrayContaining( [ contentOf( "tiles/glb" ), contentOf( "tiles/b3dm" ) ] ) );

    const external_node = root.children[uris.indexOf( "tiles/external" )];
    expect( contentOf( "tiles/external" ).getType() ).toBe( "TILE" );
    expect( contentOf( "tiles/external" ).getStatus() ).toBe( "LOADED" );
    expect( external_node.children ).toHaveLength( 1 );

    // 外部 tileset の中の相対 URI は、その tileset の位置を基準に解決する
    const leaf = external_node.children[0].contents[0];
    expect( leaf.getType() ).toBe( "UNKNOWN" );
    manager.requestContent( leaf );
    manager.update( [0, 0, 0] );
    expect( requested[requested.length - 1] ).toEqual( [ "tiles/inner/leaf", "ARRAYBUFFER" ] );

    // magic が未対応の形式・どの形式でもない中身は読まずに報告し、細分を止めない (NONE)
    const rejected = [ "tiles/pnts", "tiles/cmpt", "tiles/garbage", "tiles/empty", "tiles/short",
                       "tiles/array", "tiles/null", "tiles/broken-json", "tiles/glTF-lowercase" ];
    for ( const uri of rejected ) {
        expect( [ uri, contentOf( uri ).getType() ] ).toEqual( [ uri, "NONE" ] );
    }
    const messages = scene.load_errors.map( e => e.message );
    expect( messages.filter( m => /Unsupported content format/.test( m ) ) ).toHaveLength( rejected.length );
    expect( messages.some( m => m.includes( "(pnts)" ) ) ).toBe( true );
} );


/** RequestManager に content を 1 段だけ持つ tileset を読ませ、各 uri の content を返す */
async function loadContentsWithBytes( responses, uris, max_content_bytes = Number.POSITIVE_INFINITY )
{
    const requested = [];
    const provider = {
        options: { relative_content_path: true },
        requestContent: ( uri, type ) => {
            requested.push( [ uri, type ] );
            const response = responses[uri];
            // 表に無い・null の uri は取得失敗 (provider は失敗で reject する)
            if ( response === undefined || response === null ) {
                return Promise.reject( new Error( "HTTP 404 Not Found" ) );
            }
            return Promise.resolve( response instanceof ArrayBuffer ? response.slice( 0 ) : response );
        },
    };
    const scene = createLoadErrorSceneMock( provider );
    scene._max_content_bytes = max_content_bytes;
    scene.initTilesetInfo( "1.0", [], [], [] );
    const tile_json = {
        asset: { version: "1.0" },
        geometricError: 100,
        root: {
            boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 100 ),
            geometricError: 100,
            refine: "REPLACE",
            children: uris.map( uri => ( {
                boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 10 ), geometricError: 0, content: { uri },
            } ) ),
        },
    };
    const root = new Tiles3DNode( scene, new Tiles3DTileset( tile_json ), tile_json.root, undefined, { relative_content_path: true } );
    const contentOf = ( uri ) => root.children[uris.indexOf( uri )].contents[0];

    const manager = new RequestManager( scene, 64, 64 );
    for ( const uri of uris ) {
        manager.requestContent( contentOf( uri ) );
    }
    manager.update( [0, 0, 0] );
    await flushMicrotasks();

    return { scene, manager, root, requested, contentOf };
}


/** 先頭に magic を置いた 32 バイト */
const bytesWithMagic = ( magic ) => {
    const buffer = new Uint8Array( 32 );
    buffer.set( new TextEncoder().encode( magic ), 0 );
    return buffer.buffer;
};


const HTML_PAGE = "<!DOCTYPE html><html><body>404 Not Found</body></html>";


// 仕様 (File Extensions and Media Types): 拡張子は任意で、形式は header の magic で決まる。
// 拡張子と中身が食い違う content は、拡張子を信じて解析器へ渡さずに読まない
test( "RequestManager does not load a mesh content whose bytes do not match its file extension", async () => {
    const ok_glb = createMinimalGlb();
    const ok_b3dm = createB3dmBytes( ok_glb, { feature_json: feature_table_json( { BATCH_LENGTH: 0 } ) } );
    const responses = {
        // 一致する (読む)
        "ok.glb": ok_glb,
        "ok.b3dm": ok_b3dm,
        "ok.gltf": encodeText( "{\"asset\":{\"version\":\"2.0\"}}" ),
        // glTF は RFC 8259 8.1 に従い BOM を無視してよい (glTF 2.0「JSON Encoding」)
        "bom.gltf": encodeText( "﻿ {\"asset\":{\"version\":\"2.0\"}}" ),
        "OK.GLB": ok_glb,
        "ok.glb?x=1": ok_glb,
        "タイル🌏.glb#frag": ok_glb,
        // 食い違う (読まない)
        "json.glb": encodeText( "{\"asset\":{\"version\":\"2.0\"}}" ),
        "html.glb": encodeText( HTML_PAGE ),
        "b3dm.glb": bytesWithMagic( "b3dm" ),
        "empty.glb": new ArrayBuffer( 0 ),
        "short.glb": encodeText( "glT" ),
        "gltf.b3dm": bytesWithMagic( "glTF" ),
        "pnts.b3dm": bytesWithMagic( "pnts" ),
        "binary.gltf": bytesWithMagic( "glTF" ),
        "html.gltf": encodeText( HTML_PAGE ),
        "empty.gltf": new ArrayBuffer( 0 ),
        "HTML.GLB": encodeText( HTML_PAGE ),
        "html.glb?x=1": encodeText( HTML_PAGE ),
        "lower-magic.glb": bytesWithMagic( "gltf" ),
    };
    const uris = Object.keys( responses );
    const { scene, manager, contentOf } = await loadContentsWithBytes( responses, uris );

    const accepted = [ "ok.glb", "ok.b3dm", "ok.gltf", "bom.gltf", "OK.GLB", "ok.glb?x=1", "タイル🌏.glb#frag" ];
    for ( const uri of accepted ) {
        expect( [ uri, contentOf( uri ).getType(), contentOf( uri ).getRequestedMeshBuffer()?.byteLength ] )
            .toEqual( [ uri, "MESH", responses[uri].byteLength ] );
    }
    expect( manager.getRequestedMeshContents() ).toHaveLength( accepted.length );

    const rejected = uris.filter( uri => !accepted.includes( uri ) );
    for ( const uri of rejected ) {
        const content = contentOf( uri );
        expect( [ uri, content.getType(), content.getStatus(), content.getRequestedMeshBuffer() ] )
            .toEqual( [ uri, "NONE", "NONE", undefined ] );
    }
    const mismatches = scene.load_errors.filter( e => e.code === Viewer.LogCode.PARSE_ERROR );
    expect( mismatches.map( e => e.url ).sort() ).toEqual( rejected.sort() );
    expect( mismatches.every( e => e.level === "warning" ) ).toBe( true );
    expect( mismatches.find( e => e.url === "b3dm.glb" ) ).toMatchObject( { feature: "glb" } );
    expect( mismatches.find( e => e.url === "b3dm.glb" ).message ).toMatch( /\(\.glb, found b3dm\)/ );
    expect( mismatches.find( e => e.url === "html.gltf" ).message ).toMatch( /\(\.gltf, found unknown\)/ );
    expect( scene.load_errors ).toHaveLength( rejected.length );
} );


const TILESET_BOX = createBoxVolumeAt( 139.75, 35.68, 50, 10 );


const VALID_TILESET = {
    asset: { version: "1.1" }, geometricError: 0,
    root: { boundingVolume: TILESET_BOX, geometricError: 0 },
};


const GLTF_JSON = { asset: { version: "2.0" }, scenes: [ { nodes: [] } ], nodes: [] };


// 仕様 (JSON encoding): 「JSON shall use UTF-8 encoding without BOM」。外部 tileset として
// 読むのは asset と root を持つオブジェクトだけ (required の geometricError は無くても報告だけして読む)
test( "RequestManager treats only a strict tileset JSON without a file extension as an external tileset", async () => {
    const bytes = ( text ) => new TextEncoder().encode( text ).buffer;
    const without = ( key ) => { const json = { ...VALID_TILESET }; delete json[key]; return json; };
    const responses = {
        "tiles/ok": bytes( JSON.stringify( VALID_TILESET ) ),
        "tiles/ok-whitespace": bytes( "\r\n\t " + JSON.stringify( VALID_TILESET ) + "\n" ),
        "tiles/bom": bytes( "﻿" + JSON.stringify( VALID_TILESET ) ),
        "tiles/gltf-json": bytes( JSON.stringify( GLTF_JSON ) ),
        "tiles/no-asset": bytes( JSON.stringify( without( "asset" ) ) ),
        "tiles/no-geometric-error": bytes( JSON.stringify( without( "geometricError" ) ) ),
        "tiles/no-root": bytes( JSON.stringify( without( "root" ) ) ),
        "tiles/string-geometric-error": bytes( JSON.stringify( { ...VALID_TILESET, geometricError: "0" } ) ),
        "tiles/root-array": bytes( JSON.stringify( { ...VALID_TILESET, root: [] } ) ),
        "tiles/asset-null": bytes( JSON.stringify( { ...VALID_TILESET, asset: null } ) ),
        "tiles/empty-object": bytes( "{}" ),
        "tiles/truncated": bytes( JSON.stringify( VALID_TILESET ).slice( 0, 40 ) ),
        "tiles/utf16": new Uint8Array( [ 0xff, 0xfe, 0x7b, 0x00, 0x7d, 0x00 ] ).buffer,
    };
    const uris = Object.keys( responses );
    const { scene, contentOf } = await loadContentsWithBytes( responses, uris );

    const accepted = [ "tiles/ok", "tiles/ok-whitespace", "tiles/no-geometric-error", "tiles/string-geometric-error" ];
    for ( const uri of accepted ) {
        expect( [ uri, contentOf( uri ).getType(), contentOf( uri ).getStatus() ] ).toEqual( [ uri, "TILE", "LOADED" ] );
    }
    // geometricError の無い tileset は 0 として読み、報告する (型違いの検査は validateTiles3DJson の範囲外)
    const geometric_error = scene.load_errors.filter( e => e.feature === "geometricError" );
    expect( geometric_error.map( e => [ e.url, e.code ] ) ).toEqual( [
        [ "tiles/no-geometric-error", Viewer.LogCode.PARSE_ERROR ],
    ] );

    const rejected = uris.filter( uri => !accepted.includes( uri ) );
    for ( const uri of rejected ) {
        expect( [ uri, contentOf( uri ).getType(), contentOf( uri ).getStatus() ] ).toEqual( [ uri, "NONE", "NONE" ] );
    }
    const errors = scene.load_errors.filter( e => e.feature !== "geometricError" );
    expect( errors.map( e => e.url ).sort() ).toEqual( rejected.sort() );
    expect( errors.every( e => e.code === Viewer.LogCode.UNSUPPORTED_FORMAT ) ).toBe( true );
    // JSON として読めたが tileset でないもの (glTF の JSON 等) と、JSON でないもの (BOM 付きを含む) を分ける
    const featureOf = ( uri ) => errors.find( e => e.url === uri ).feature;
    expect( featureOf( "tiles/gltf-json" ) ).toBe( "json" );
    expect( featureOf( "tiles/no-asset" ) ).toBe( "json" );
    expect( featureOf( "tiles/bom" ) ).toBe( "unknown" );
    expect( featureOf( "tiles/truncated" ) ).toBe( "unknown" );
} );


test( "RequestManager does not add an external .json content that is not a strict tileset JSON", async () => {
    const tileset_text = JSON.stringify( VALID_TILESET );
    const responses = {
        "ok.json": encodeJson( VALID_TILESET ),
        "UPPER.JSON?v=1": encodeJson( VALID_TILESET ),
        "bom.json": encodeText( "﻿" + tileset_text ),
        "binary.json": bytesWithMagic( "glTF" ),
        "html.json": encodeText( HTML_PAGE ),
        "empty.json": new ArrayBuffer( 0 ),
        "truncated.json": encodeText( tileset_text.slice( 0, tileset_text.length - 1 ) ),
        "array.json": encodeJson( [ VALID_TILESET ] ),
        "null.json": encodeText( "null" ),
        "number.json": encodeText( "42" ),
        "gltf.json": encodeJson( GLTF_JSON ),
        "no-geometric-error.json": encodeJson( { asset: VALID_TILESET.asset, root: VALID_TILESET.root } ),
        "empty-object.json": encodeText( "{}" ),
        "latin1.json": new Uint8Array( [ 0x7b, 0x22, 0xe9, 0x22, 0x3a, 0x31, 0x7d ] ).buffer,
    };
    const uris = Object.keys( responses );
    const { scene, requested, contentOf } = await loadContentsWithBytes( responses, uris );

    // provider に JSON として解釈させると BOM が黙って取り除かれるので、バイト列で取る
    expect( requested.map( r => r[1] ) ).toEqual( uris.map( () => "ARRAYBUFFER" ) );

    const accepted = [ "ok.json", "UPPER.JSON?v=1", "no-geometric-error.json" ];
    for ( const uri of accepted ) {
        expect( [ uri, contentOf( uri ).getType(), contentOf( uri ).getStatus() ] ).toEqual( [ uri, "TILE", "LOADED" ] );
        expect( contentOf( uri ).getNode().children ).toHaveLength( 1 );
    }

    const rejected = uris.filter( uri => !accepted.includes( uri ) );
    for ( const uri of rejected ) {
        const content = contentOf( uri );
        expect( [ uri, content.getType(), content.getStatus(), content.getNode().children.length ] )
            .toEqual( [ uri, "NONE", "NONE", 0 ] );
    }
    expect( scene.load_errors.map( e => [ e.url, e.code, e.feature ] ).sort() ).toEqual( [
        ...rejected.map( uri => [ uri, Viewer.LogCode.PARSE_ERROR, "json" ] ),
        // 読んだ上で geometricError の欠落を報告する (tile の geometricError と同じ扱い)
        [ "no-geometric-error.json", Viewer.LogCode.PARSE_ERROR, "geometricError" ],
    ].sort() );
} );


test( "RequestManager reports a content whose header is inconsistent instead of parsing it", async () => {
    const json = pad4( new TextEncoder().encode( "{\"asset\":{\"version\":\"2.0\"}}" ), 0x20 );
    const glb = createMinimalGlb();
    const ft = feature_table_json( { BATCH_LENGTH: 0 } );
    const responses = {
        "ok.glb": glb,
        "ok.b3dm": createB3dmBytes( glb, { feature_json: ft } ),
        "padded.b3dm": createB3dmBytes( glb, { feature_json: ft, trailing: 4 } ),
        "ok-glb-noext": glb,
        "ok-b3dm-noext": createB3dmBytes( glb, { feature_json: ft, trailing: 4 } ),
        "long.glb": createGlbBytes( [ { type: GLB_JSON, data: json } ], { length: 12 + 8 + json.length + 1 } ),
        "short.glb": createGlbBytes( [ { type: GLB_JSON, data: json } ], { length: 12 + 8 + json.length - 1 } ),
        "v1.glb": createGlbBytes( [ { type: GLB_JSON, data: json } ], { version: 1 } ),
        "bin-first.glb": createGlbBytes( [ { type: GLB_BIN, data: new Uint8Array( 8 ) }, { type: GLB_JSON, data: json } ] ),
        "chunk-overflow.glb": createGlbBytes( [ { type: GLB_JSON, data: json, length: 0xFFFFFFFF } ] ),
        "v2.b3dm": createB3dmBytes( glb, { feature_json: ft, header: { version: 2 } } ),
        "sections.b3dm": createB3dmBytes( glb, { feature_json: ft, header: { batchTableJSONByteLength: 1 << 20 } } ),
        "long.b3dm": createB3dmBytes( glb, { feature_json: ft, header: { byteLength: 28 + ft.length + glb.byteLength + 1 } } ),
        "v1-glb-noext": createGlbBytes( [ { type: GLB_JSON, data: json } ], { version: 1 } ),
        "sections-noext": createB3dmBytes( glb, { feature_json: ft, header: { batchTableJSONByteLength: 1 << 20 } } ),
    };
    const uris = Object.keys( responses );
    const { scene, manager, contentOf } = await loadContentsWithBytes( responses, uris );

    const accepted = [ "ok.glb", "ok.b3dm", "padded.b3dm", "ok-glb-noext", "ok-b3dm-noext" ];
    for ( const uri of accepted ) {
        expect( [ uri, contentOf( uri ).getType(), contentOf( uri ).getRequestedMeshBuffer()?.byteLength ] )
            .toEqual( [ uri, "MESH", responses[uri].byteLength ] );
    }
    expect( contentOf( "ok-b3dm-noext" ).getMeshFileType() ).toBe( "b3dm" );
    expect( manager.getRequestedMeshContents() ).toHaveLength( accepted.length );

    // 壊れたデータはワーカで落としたときと同じ FAILED (再要求しない)
    const rejected = uris.filter( uri => !accepted.includes( uri ) );
    for ( const uri of rejected ) {
        const content = contentOf( uri );
        expect( [ uri, content.getStatus(), content.getRequestedMeshBuffer() ] ).toEqual( [ uri, "FAILED", undefined ] );
    }
    const errors = scene.load_errors;
    expect( errors.map( e => e.url ).sort() ).toEqual( rejected.sort() );
    expect( errors.every( e => e.code === Viewer.LogCode.PARSE_ERROR && e.level === "warning" ) ).toBe( true );
    expect( errors.find( e => e.url === "long.glb" ) ).toMatchObject( { feature: "glb" } );
    expect( errors.find( e => e.url === "long.glb" ).message ).toMatch( /glb: length \d+ exceeds/ );
    expect( errors.find( e => e.url === "v2.b3dm" ) ).toMatchObject( { feature: "b3dm" } );
    expect( errors.find( e => e.url === "sections-noext" ).message ).toMatch( /beyond byteLength/ );
} );


test( "RequestManager does not fetch a content uri with a disallowed scheme and reports rejected_url", async () => {
    const glb = createMinimalGlb();
    const responses = {
        "ok.glb": glb, "http://example.com/ok.glb": glb, "HTTPS://EXAMPLE.COM/ok.glb": glb, "//example.com/ok.glb": glb,
        "data:model/gltf-binary;base64,AAAA": glb, "blob:https://example.com/1234": glb, "sub/tileset.json": encodeJson( VALID_TILESET ),
        "file:///etc/passwd": glb, "file:///tmp/tile.glb": glb, "javascript:alert(1)": glb, "JAVASCRIPT:alert(1)//.glb": glb,
        "ftp://example.com/tile.glb": glb, "file:///tmp/tileset.json": encodeJson( VALID_TILESET ), "file:///tmp/noext": glb,
        "mailto:a@b.c?x=.glb": glb, "chrome-extension://abc/tile.b3dm": glb, "a:b/tile.glb": glb,
    };
    const uris = Object.keys( responses );
    // provider が受け取るのは URL.href の形 (スキームとホストは小文字)
    responses["https://example.com/ok.glb"] = glb;
    const { scene, requested, contentOf } = await loadContentsWithBytes( responses, uris );

    const rejected = uris.filter( uri => !isAllowedContentUri( uri ) );
    expect( rejected ).toHaveLength( 10 );
    const fetched = requested.map( r => r[0] );
    for ( const uri of rejected ) {
        expect( fetched ).not.toContain( uri );
        expect( [ uri, contentOf( uri ).getStatus() ] ).toEqual( [ uri, "FAILED" ] );
    }
    // スキームの大小は URL.href の形 (小文字) に揃えて渡る
    const fetched_hrefs = fetched.map( url => resolveWithUrl( [], url ) );
    for ( const uri of uris.filter( uri => !rejected.includes( uri ) ) ) {
        expect( fetched_hrefs ).toContain( resolveWithUrl( [], uri ) );
    }
    const rejected_url = scene.load_errors.filter( e => e.code === Viewer.LogCode.REJECTED_URL );
    // ログの url は正規化済み (スキームは小文字になる)
    expect( rejected_url.map( e => e.url ).sort() ).toEqual( rejected.map( sanitizeUrlForNotification ).sort() );
    expect( rejected_url.every( e => e.level === "warning" && /disallowed scheme/.test( e.message ) ) ).toBe( true );
    expect( scene.load_errors.filter( e => e.code !== Viewer.LogCode.REJECTED_URL ) ).toEqual( [] );
} );


test.each( [
    [ "//user:secret@example.com/a.glb?key=k&v=1", "//example.com/a.glb?v=1" ],
    [ "tiles/a.glb?%74oken=secret&v=2",                  "tiles/a.glb?v=2" ],
    [ "https://example.com/a.glb?%74oken=secret&v=2",    "https://example.com/a.glb?v=2" ],
    [ "tiles/a.glb?Token=secret",                         "tiles/a.glb" ],
    [ "https://example.com/a.glb?Access_Token=secret",   "https://example.com/a.glb" ],
    [ "tiles/a.glb?key=secret#frag",                      "tiles/a.glb#frag" ],
    [ "tiles/a.glb?v=1&session=secret#frag",              "tiles/a.glb?v=1#frag" ],
    [ "tiles/a.glb?%zz=1&session=secret",                 "tiles/a.glb?%zz=1" ],
    [ "tiles/a.glb?access+token=1",                       "tiles/a.glb?access+token=1" ],
    [ "tiles/a.glb?signature=s&v=1",                      "tiles/a.glb?v=1" ],
    [ "tiles/a.glb?Sig=s&v=1",                            "tiles/a.glb?v=1" ],
    [ "tiles/a.glb?api_key=s&apikey=t&v=1",               "tiles/a.glb?v=1" ],
    [ "https://example.com/a.glb?X-Amz-Signature=s&X-Amz-Credential=c&x-amz-date=d&v=1", "https://example.com/a.glb?v=1" ],
    [ "https://example.com/a.glb?X-Goog-Signature=s&x-goog-expires=9&v=1", "https://example.com/a.glb?v=1" ],
    [ "tiles/a.glb?x-amz-signature=s",                    "tiles/a.glb" ],
    [ "https://user:pass@example.com/a.glb?v=1",          "https://example.com/a.glb?v=1" ],
    [ "https://user@example.com/a.glb",                   "https://example.com/a.glb" ],
    [ "https://example.com/t.json#access_token=s",       "https://example.com/t.json" ],
    [ "https://example.com/t.json#access_token=s&token_type=bearer", "https://example.com/t.json#token_type=bearer" ],
    [ "tiles/t.json?v=1#access_token=s",                  "tiles/t.json?v=1" ],
    [ "https://example.com/x?a=1?key=s",                  "https://example.com/x?a=1" ],
    [ "tiles/a.glb?a=1?key=s&v=2",                        "tiles/a.glb?a=1&v=2" ],
    [ "https://example.com/a.glb?password=p&auth=q&client_secret=r&access-token=t&v=1", "https://example.com/a.glb?v=1" ],
    [ "https://example.com/a.glb?next=b.glb?v=2",         "https://example.com/a.glb?next=b.glb?v=2" ],
    [ "model.glb#/images/3",                              "model.glb#/images/3" ],
    [ "tiles/a.glb",                                      "tiles/a.glb" ],
    [ "https://example.com/a.glb?v=2",                    "https://example.com/a.glb?v=2" ],
    [ undefined,                                          undefined ],
] )( "sanitizeUrlForNotification turns %s into %s", ( url, expected ) => {
    expect( sanitizeUrlForNotification( url ) ).toBe( expected );
} );


test.each( [
    [ "fetch https://user:part@secret@example.com/a.glb failed", "fetch https://example.com/a.glb failed" ],
    [ "fetch //user:secret@example.com/a.glb failed", "fetch //example.com/a.glb failed" ],
    [ "fetch //user:part@secret@example.com/a.glb?key=k&v=1 failed", "fetch //example.com/a.glb?v=1 failed" ],
    [ "Failed to fetch tiles/a.glb?token=secret",                        "Failed to fetch tiles/a.glb" ],
    [ "mesh load failed: tiles/a.glb?key=k&v=1: bad header",             "mesh load failed: tiles/a.glb?v=1: bad header" ],
    [ "fetch https://example.com/a.glb?access_token=t&v=1, retrying.",   "fetch https://example.com/a.glb?v=1, retrying." ],
    [ "a.glb?session=s and b.glb?%74oken=t",                              "a.glb and b.glb" ],
    [ "(tiles/a.glb?Token=s)",                                            "(tiles/a.glb)" ],
    [ "is this a URL? token=s",                                           "is this a URL? token=s" ],
    [ "fetch https://user:pass@example.com/a.glb failed",                 "fetch https://example.com/a.glb failed" ],
    [ "fetch https://user:pass@example.com/a.glb?sig=s&v=1: bad",         "fetch https://example.com/a.glb?v=1: bad" ],
    [ "mail me@example.com about https://example.com/a",                  "mail me@example.com about https://example.com/a" ],
    [ "fetch https://example.com/t.json#access_token=t failed",          "fetch https://example.com/t.json failed" ],
    [ "model.glb#/images/3: bad index",                                   "model.glb#/images/3: bad index" ],
    [ "no query here",                                                    "no query here" ],
    [ "",                                                                 "" ],
] )( "sanitizeTextForNotification turns %j into %j", ( text, expected ) => {
    expect( sanitizeTextForNotification( text ) ).toBe( expected );
} );


test( "RequestManager drops a fetched content larger than max_content_bytes and reports exceeded_limit", async () => {
    const glb = createMinimalGlb();
    const limit = 1024;
    const padded = ( extra ) => {
        // JSON chunk の末尾を空白で伸ばした、長さの違う有効な glb
        const json = pad4( new TextEncoder().encode( "{\"asset\":{\"version\":\"2.0\"}}" + " ".repeat( extra ) ), 0x20 );
        return createGlbBytes( [ { type: GLB_JSON, data: json } ] );
    };
    const at_limit = padded( limit - glb.byteLength );
    const over_limit = padded( limit - glb.byteLength + 4 );
    expect( [ at_limit.byteLength, over_limit.byteLength ] ).toEqual( [ limit, limit + 4 ] );
    expect( encodeJson( VALID_TILESET ).byteLength ).toBeLessThan( limit );
    const big_tileset = encodeJson( { ...VALID_TILESET, extras: { pad: "x".repeat( limit ) } } );

    const responses = {
        "small.glb": glb, "limit.glb": at_limit, "over.glb": over_limit, "limit-noext": at_limit, "over-noext": over_limit,
        "ok.json": encodeJson( VALID_TILESET ), "big.json": big_tileset, "big-noext": big_tileset,
    };
    const uris = Object.keys( responses );
    const { scene, contentOf } = await loadContentsWithBytes( responses, uris, limit );

    for ( const uri of [ "small.glb", "limit.glb", "limit-noext" ] ) {
        expect( [ uri, contentOf( uri ).getType(), contentOf( uri ).getRequestedMeshBuffer()?.byteLength ] ).toEqual( [ uri, "MESH", responses[uri].byteLength ] );
    }
    expect( [ contentOf( "ok.json" ).getType(), contentOf( "ok.json" ).getStatus() ] ).toEqual( [ "TILE", "LOADED" ] );

    const rejected = [ "over.glb", "over-noext", "big.json", "big-noext" ];
    for ( const uri of rejected ) {
        expect( [ uri, contentOf( uri ).getStatus(), contentOf( uri ).getRequestedMeshBuffer(), contentOf( uri ).getNode().children.length ] )
            .toEqual( [ uri, "FAILED", undefined, 0 ] );
    }
    const errors = scene.load_errors;
    expect( errors.map( e => [ e.url, e.code, e.feature ] ).sort() )
        .toEqual( rejected.map( uri => [ uri, Viewer.LogCode.EXCEEDED_LIMIT, "content_bytes" ] ).sort() );
    expect( errors[0].message ).toMatch( new RegExp( `exceeds max_content_bytes \\(${limit}\\)` ) );
    expect( errors.every( e => e.level === "warning" ) ).toBe( true );
} );


test( "RequestManager accepts any content size when max_content_bytes is unlimited", async () => {
    const json = pad4( new TextEncoder().encode( "{\"asset\":{\"version\":\"2.0\"}}" + " ".repeat( 1 << 20 ) ), 0x20 );
    const big = createGlbBytes( [ { type: GLB_JSON, data: json } ] );
    const { scene, contentOf } = await loadContentsWithBytes( { "big.glb": big }, [ "big.glb" ] );
    expect( contentOf( "big.glb" ).getRequestedMeshBuffer()?.byteLength ).toBe( big.byteLength );
    expect( scene.load_errors ).toEqual( [] );
} );


test( "RequestManager reports a missing tile geometricError in an external tileset and loads it", async () => {
    const external = {
        asset: { version: "1.0" }, geometricError: 10,
        root: { boundingVolume: createBoxVolumeAt( 139.75, 35.68, 50, 10 ), content: { uri: "leaf.glb" } },
    };
    const { scene, contentOf } = await loadContentsWithBytes( { "sub/tileset.json": encodeJson( external ) }, [ "sub/tileset.json" ] );

    const content = contentOf( "sub/tileset.json" );
    expect( content.getStatus() ).toBe( "LOADED" );
    expect( content.getNode().children[0].getGeometricError() ).toBe( 0 );
    expect( scene.load_errors ).toEqual( [ expect.objectContaining( {
        code: Viewer.LogCode.PARSE_ERROR, feature: "geometricError", url: "sub/tileset.json", level: "warning",
    } ) ] );
} );


// Viewer.load_status はこの数を足すので、取得中と取得済み未メッシュ化の両方が入らないと
// 読み込みの途中で「完了」と判定される。
test( "RequestManager counts requests in flight and fetched contents awaiting meshing", () => {
    const provider = {
        options: { relative_content_path: false },
        requestContent: () => new Promise( () => {} ),
    };
    const manager = new RequestManager( createRequestSceneMock( provider ), 16, 16 );
    expect( manager.getNumLoading() ).toBe( 0 );

    const fetched = createPriorityContentMock( "fetched.b3dm", "MESH", 10 );
    fetched.setRequestedMeshBuffer( new ArrayBuffer( 8 ) );
    manager.requestContent( fetched );
    manager.requestContent( createPriorityContentMock( "a.b3dm", "MESH", 20 ) );
    manager.requestContent( createPriorityContentMock( "b.json", "TILE", 30 ) );

    manager.update( [0, 0, 0] );

    expect( manager.getNumLoading() ).toBe( 3 );
} );


test( "RequestManager releases the in-flight slot and marks the content FAILED when a request fails", async () => {
    let request_count = 0;
    const provider = {
        options: { relative_content_path: false },
        requestContent: () => { ++request_count; return Promise.reject( new Error( "network" ) ); },
    };
    const manager = new RequestManager( createRequestSceneMock( provider ), 1, 4 );   // in-flight 上限 1

    const first = createRequestContentMock( "a.b3dm" );
    manager.requestContent( first );
    manager.update( [0, 0, 0] );
    expect( request_count ).toBe( 1 );
    expect( first.getStatus() ).toBe( "LOADING" );

    await flushMicrotasks();

    // 失敗した content は FAILED になる (NONE ではないので再リクエストされない)
    expect( first.getStatus() ).toBe( "FAILED" );

    // 枠が解放されているので次のリクエストが開始できる
    // (解放されない場合は上限 1 に達したままで開始されない)
    const second = createRequestContentMock( "b.b3dm" );
    manager.requestContent( second );
    manager.update( [0, 0, 0] );
    expect( request_count ).toBe( 2 );
} );


test( "RequestManager marks the content FAILED for an empty mesh response", async () => {
    const provider = {
        options: { relative_content_path: false },
        requestContent: () => Promise.resolve( null ),
    };
    const manager = new RequestManager( createRequestSceneMock( provider ), 1, 4 );

    const content = createRequestContentMock( "a.b3dm" );
    manager.requestContent( content );
    manager.update( [0, 0, 0] );

    await flushMicrotasks();

    expect( content.getStatus() ).toBe( "FAILED" );
    expect( content.getRequestedMeshBuffer() ).toBeUndefined();
} );


test( "RequestManager.cancel ignores in-flight completions and stops requesting", async () => {
    let request_count = 0;
    let resolveRequest;
    const provider = {
        options: { relative_content_path: false },
        requestContent: () => { ++request_count; return new Promise( r => { resolveRequest = r; } ); },
    };
    const manager = new RequestManager( createRequestSceneMock( provider ), 4, 4 );

    const content = createRequestContentMock( "a.b3dm" );
    manager.requestContent( content );
    manager.update( [0, 0, 0] );
    expect( request_count ).toBe( 1 );

    manager.cancel();

    // cancel 後に完了しても破棄済みシーンへは書き込まない
    resolveRequest( new ArrayBuffer( 8 ) );
    await flushMicrotasks();
    expect( content.getRequestedMeshBuffer() ).toBeUndefined();

    // cancel 後の update は何もしない
    manager.requestContent( createRequestContentMock( "b.b3dm" ) );
    manager.update( [0, 0, 0] );
    expect( request_count ).toBe( 1 );
} );


// signal の生産者。RequestManager は content ごとに AbortController を持ち、
// cancel / eviction で送信中リクエストを中断する
test( "RequestManager passes an AbortSignal to the provider and aborts it on cancel", async () => {
    const signals = [];
    const provider = {
        options: { relative_content_path: false },
        requestContent: ( uri, type, options ) => {
            signals.push( options?.signal );
            return new Promise( () => {} );   // 完了しない
        },
    };
    const manager = new RequestManager( createRequestSceneMock( provider ), 4, 4 );

    manager.requestContent( createRequestContentMock( "a.b3dm" ) );
    manager.update( [0, 0, 0] );

    expect( signals ).toHaveLength( 1 );
    expect( signals[0] ).toBeInstanceOf( AbortSignal );
    expect( signals[0].aborted ).toBe( false );

    manager.cancel();
    expect( signals[0].aborted ).toBe( true );
} );


test( "RequestManager.abortRequest cancels the fetch, returns the content to NONE and drops a late buffer", async () => {
    let resolveRequest;
    const signals = [];
    const provider = {
        options: { relative_content_path: false },
        requestContent: ( uri, type, options ) => {
            signals.push( options?.signal );
            return new Promise( r => { resolveRequest = r; } );
        },
    };
    const manager = new RequestManager( createRequestSceneMock( provider ), 4, 4 );

    const content = createRequestContentMock( "a.b3dm" );
    manager.requestContent( content );
    manager.update( [0, 0, 0] );
    expect( content.getStatus() ).toBe( "LOADING" );

    expect( manager.abortRequest( content ) ).toBe( true );
    expect( signals[0].aborted ).toBe( true );
    // 中断は失敗ではない。再訪時に出し直せるよう NONE に戻す
    expect( content.getStatus() ).toBe( "NONE" );

    // 中断を実装しない provider が後から成功で返しても、バッファは受け取らない
    resolveRequest( new ArrayBuffer( 8 ) );
    await flushMicrotasks();
    expect( content.getRequestedMeshBuffer() ).toBeUndefined();
    expect( content.getStatus() ).toBe( "NONE" );

    // 送信中でない content の中断は何もしない
    expect( manager.abortRequest( content ) ).toBe( false );
} );


test( "RequestManager releases the in-flight slot for an aborted request", async () => {
    let request_count = 0;
    let rejectRequest;
    const provider = {
        options: { relative_content_path: false },
        requestContent: () => {
            ++request_count;
            return new Promise( ( _r, reject ) => { rejectRequest = reject; } );
        },
    };
    const manager = new RequestManager( createRequestSceneMock( provider ), 1, 4 );   // in-flight 上限 1

    const first = createRequestContentMock( "a.b3dm" );
    manager.requestContent( first );
    manager.update( [0, 0, 0] );
    expect( request_count ).toBe( 1 );

    manager.abortRequest( first );
    rejectRequest( new Error( "aborted" ) );   // fetch は AbortError で reject する
    await flushMicrotasks();

    // 中断で FAILED にしない (NONE のまま再リクエストできる)
    expect( first.getStatus() ).toBe( "NONE" );

    // 枠が返っているので次のリクエストが開始できる
    manager.requestContent( createRequestContentMock( "b.b3dm" ) );
    manager.update( [0, 0, 0] );
    expect( request_count ).toBe( 2 );
} );


test( "a rejection from an aborted request does not touch the retry that replaced it", async () => {
    const rejects = [];
    const provider = {
        options: { relative_content_path: false },
        requestContent: () => new Promise( ( _r, reject ) => { rejects.push( reject ); } ),
    };
    const manager = new RequestManager( createRequestSceneMock( provider ), 4, 4 );

    const content = createRequestContentMock( "a.b3dm" );
    manager.requestContent( content );
    manager.update( [0, 0, 0] );

    manager.abortRequest( content );

    // 中断後に同じ content を再リクエスト (画面に戻ってきた場合)
    manager.requestContent( content );
    manager.update( [0, 0, 0] );
    expect( rejects ).toHaveLength( 2 );
    expect( content.getStatus() ).toBe( "LOADING" );

    // 中断した 1 本目の reject が後から届いても、2 本目を壊さない
    rejects[0]( new Error( "aborted" ) );
    await flushMicrotasks();

    expect( content.getStatus() ).toBe( "LOADING" );
    expect( manager.abortRequest( content ) ).toBe( true );
} );


// external tileset の自己参照でノードが増殖しない
test( "RequestManager rejects a cyclic external tileset URL", async () => {
    const bv = createBoxVolumeAt( 139.75, 35.68, 50, 100 );
    const looping_tileset = {
        asset: { version: "1.0" }, geometricError: 0,
        root: {
            boundingVolume: bv,
            geometricError: 0,
            // 自分自身 (loop/tileset.json) を再度指す
            content: { uri: "tileset.json" },
        },
    };

    const requested = [];
    const provider = {
        options: { relative_content_path: true },
        requestContent: ( uri ) => {
            requested.push( uri );
            if ( uri === "loop/tileset.json" ) {
                return Promise.resolve( encodeJson( looping_tileset ) );
            }
            return Promise.resolve( null );
        },
    };

    const scene = createLoadErrorSceneMock( provider );

    const root_json = {
        asset: { version: "1.0" },
        root: {
            boundingVolume: bv,
            geometricError: 100,
            refine: "REPLACE",
            content: { uri: "loop/tileset.json" },
        },
    };
    const tileset = new Tiles3DTileset( root_json );
    const root = new Tiles3DNode( scene, tileset, root_json.root, undefined, {
        relative_content_path: true,
    } );
    const tile_content = root.contents.find( ( c ) => c.getType() === "TILE" );
    expect( tile_content ).toBeDefined();

    const manager = new RequestManager( scene, 4, 4 );
    manager.requestContent( tile_content );
    manager.update( [0, 0, 0] );
    await flushMicrotasks();

    expect( tile_content.getStatus() ).toBe( "LOADED" );
    expect( root.children ).toHaveLength( 1 );
    expect( requested ).toEqual( ["loop/tileset.json"] );

    // 読み込んだ外部 tileset の TILE content を要求 → 循環なので FAILED、再 fetch しない
    const nested = root.children[0];
    const nested_tile = nested.contents.find( ( c ) => c.getType() === "TILE" );
    expect( nested_tile ).toBeDefined();

    manager.requestContent( nested_tile );
    manager.update( [0, 0, 0] );
    await flushMicrotasks();

    expect( nested_tile.getStatus() ).toBe( "FAILED" );
    expect( nested.children ).toHaveLength( 0 );
    expect( requested ).toEqual( ["loop/tileset.json"] );

    expect( scene.load_errors ).toHaveLength( 1 );
    const info = scene.load_errors[0];
    expect( info.code ).toBe( "rejected_url" );
    expect( info.level ).toBe( "warning" );
    expect( info.url ).toContain( "loop/tileset.json" );
} );


test( "RequestManager loads the root tileset but rejects only an external tileset with an unsupported required extension", async () => {
    const bv = createBoxVolumeAt( 139.75, 35.68, 50, 100 );
    const external_tileset = {
        asset: { version: "1.0" }, geometricError: 0,
        extensionsRequired: [ "3DTILES_bounding_volume_S2" ],
        root: { boundingVolume: bv, geometricError: 0, content: { uri: "leaf.glb" } },
    };
    const provider = {
        options: { relative_content_path: true },
        requestContent: ( uri ) => Promise.resolve( uri === "external/tileset.json" ? encodeJson( external_tileset ) : null ),
    };
    const scene = createLoadErrorSceneMock( provider );
    // root (ここでは拡張の問題は無い) を読み終えた状態を模す。実経路では TileTree が設定する
    scene.initTilesetInfo( "1.0", [], [], [] );

    const root_json = {
        asset: { version: "1.0" },
        root: {
            boundingVolume: bv,
            geometricError: 100,
            refine: "REPLACE",
            content: { uri: "external/tileset.json" },
        },
    };
    const tileset = new Tiles3DTileset( root_json );
    const root = new Tiles3DNode( scene, tileset, root_json.root, undefined, { relative_content_path: true } );
    const tile_content = root.contents.find( ( c ) => c.getType() === "TILE" );
    expect( tile_content ).toBeDefined();

    const manager = new RequestManager( scene, 4, 4 );
    manager.requestContent( tile_content );
    manager.update( [0, 0, 0] );
    await flushMicrotasks();

    // root 自体は読める (今回のケースでは root に拡張の問題は無い)。外部 tileset だけが落ちる
    expect( tile_content.getStatus() ).toBe( "FAILED" );
    expect( root.children ).toHaveLength( 0 );

    expect( scene.load_errors ).toHaveLength( 1 );
    const info = scene.load_errors[0];
    expect( info.code ).toBe( "unsupported_extension" );
    expect( info.feature ).toBe( "3DTILES_bounding_volume_S2" );
    expect( info.level ).toBe( "warning" );   // 外部 tileset の範囲だけ。root やシーン全体は続く

    // 外部 tileset を読んだ事実 (extensions_required・unsupported) は合算される
    expect( scene.tileset_info ).toBeDefined();
    expect( scene.tileset_info.external_tilesets ).toBe( 1 );
    expect( scene.tileset_info.extensions_required ).toContain( "3DTILES_bounding_volume_S2" );
    expect( scene.tileset_info.unsupported ).toHaveLength( 1 );
} );


// 仕様: content.group は「the tileset's groups」の添字。クラスはルートの schema に定義される
test( "RequestManager reads the groups, properties and metadata of an external tileset with the root schema classes", async () => {
    const bv = createBoxVolumeAt( 139.75, 35.68, 50, 100 );
    const building = { properties: { height: { type: "SCALAR", componentType: "FLOAT32" } } };
    const external_tileset = {
        asset: { version: "1.1" }, geometricError: 0,
        properties: { Height: { minimum: 0, maximum: 1 } },
        metadata: { class: "building", properties: { height: 3 } },
        groups: [ { class: "building", properties: { height: 2 } } ],
        root: {
            boundingVolume: bv, geometricError: 0,
            content: { uri: "leaf.glb", group: 0, metadata: { class: "building", properties: { height: 4 } } },
        },
    };
    const provider = {
        options: { relative_content_path: true },
        requestContent: ( uri ) => Promise.resolve( uri === "external/tileset.json" ? encodeJson( external_tileset ) : null ),
    };
    const scene = createLoadErrorSceneMock( provider );
    scene.initTilesetInfo( "1.1", [], [], [] );

    const root_json = {
        asset: { version: "1.1" },
        properties: { Root: {} },
        schema: { classes: { building } },
        groups: [ { class: "building", properties: { height: 1 } } ],
        root: { boundingVolume: bv, geometricError: 100, content: { uri: "external/tileset.json", group: 0 } },
    };
    const tileset = new Tiles3DTileset( root_json );
    const root = new Tiles3DNode( scene, tileset, root_json.root, undefined, { relative_content_path: true } );

    const manager = new RequestManager( scene, 4, 4 );
    manager.requestContent( root.contents[0] );
    manager.update( [0, 0, 0] );
    await flushMicrotasks();

    expect( root.children ).toHaveLength( 1 );
    const external_root = root.children[0];
    const leaf = external_root.contents[0];
    expect( root.contents[0].group_metadata ).toEqual( { class: building, properties: { height: 1 } } );
    expect( leaf.group_metadata ).toEqual( { class: building, properties: { height: 2 } } );
    expect( leaf.metadata ).toEqual( { class: building, properties: { height: 4 } } );

    expect( external_root.tileset ).not.toBe( tileset );
    expect( external_root.tileset.getMetadataClass( "building" ) ).toBe( building );
    expect( external_root.tileset.properties ).toEqual( { Height: { minimum: 0, maximum: 1 } } );
    expect( external_root.tileset.metadata ).toEqual( { class: building, properties: { height: 3 } } );
    expect( tileset.properties ).toEqual( { Root: {} } );
    expect( tileset.properties ).toEqual( { Root: {} } );
    expect( scene.load_errors ).toEqual( [] );
} );


test( "the same unsupported-extension rejection is reported again when the content is requested again", async () => {
    const bv = createBoxVolumeAt( 139.75, 35.68, 50, 100 );
    const external_tileset = {
        asset: { version: "1.0" }, geometricError: 0,
        extensionsRequired: [ "3DTILES_bounding_volume_S2" ],
        root: { boundingVolume: bv, geometricError: 0, content: { uri: "leaf.glb" } },
    };
    const provider = {
        options: { relative_content_path: true },
        requestContent: () => Promise.resolve( encodeJson( external_tileset ) ),
    };
    const scene = createLoadErrorSceneMock( provider );

    const root_json = {
        asset: { version: "1.0" },
        root: { boundingVolume: bv, geometricError: 100, content: { uri: "external/tileset.json" } },
    };
    const tileset = new Tiles3DTileset( root_json );
    const root = new Tiles3DNode( scene, tileset, root_json.root, undefined, { relative_content_path: true } );
    const tile_content = root.contents.find( ( c ) => c.getType() === "TILE" );

    const manager = new RequestManager( scene, 4, 4 );

    // 1 回目: 失敗して FAILED になる
    manager.requestContent( tile_content );
    manager.update( [0, 0, 0] );
    await flushMicrotasks();
    expect( scene.load_errors ).toHaveLength( 1 );

    // キャッシュ削除相当で NONE に戻して同じ URL を再要求すると、読み込みの失敗は間引かずにもう 1 件届く
    tile_content.setStatus( "NONE" );
    manager.requestContent( tile_content );
    manager.update( [0, 0, 0] );
    await flushMicrotasks();
    expect( scene.load_errors ).toHaveLength( 2 );
    expect( scene.load_errors[1].code ).toBe( "unsupported_extension" );
} );


test( "TileTree/RequestManager report unsupported_format for a pnts/i3dm/cmpt content reference", async () => {
    const bv = createBoxVolumeAt( 139.75, 35.68, 50, 100 );
    const tile_json = {
        asset: { version: "1.0" }, geometricError: 64,
        root: {
            boundingVolume: bv,
            geometricError: 100,
            content: { uri: "root.glb" },
            children: [ {
                boundingVolume: bv,
                geometricError: 0,
                content: { uri: "leaf.pnts" },
            } ],
        },
    };
    const provider = {
        init: () => Promise.resolve( { tile_json, attributions: [] } ),
        options: { relative_content_path: false },
    };
    const scene = createLoadErrorSceneMock( provider );

    new TileTree( scene );
    await flushMicrotasks();

    expect( scene.load_errors ).toHaveLength( 1 );
    const info = scene.load_errors[0];
    expect( info.code ).toBe( "unsupported_format" );
    expect( info.feature ).toBe( "leaf.pnts" );
    expect( info.level ).toBe( "warning" );
} );


test( "RequestManager reports fetch_error for an external tileset (TILE content) fetch failure", async () => {
    const provider = { options: { relative_content_path: false }, requestContent: () => Promise.reject( new Error( "HTTP 404 Not Found" ) ) };
    const scene = createLoadErrorSceneMock( provider );
    const manager = new RequestManager( scene, 1, 4 );

    const content = createPriorityContentMock( "external/tileset.json", "TILE", 100, 0 );
    manager.requestContent( content );
    manager.update( [0, 0, 0] );
    await flushMicrotasks();

    expect( content.getStatus() ).toBe( "FAILED" );
    expect( scene.load_errors ).toHaveLength( 1 );
    const info = scene.load_errors[0];
    expect( info.code ).toBe( "fetch_error" );
    expect( info.level ).toBe( "warning" );
    expect( info.url ).toContain( "external/tileset.json" );
    expect( info.message ).toBe( "Failed to fetch external tileset: external/tileset.json: HTTP 404 Not Found" );
} );


test( "RequestManager reports parse_error, not fetch_error, when a fetched external tileset cannot be read", async () => {
    // children が配列でない tileset JSON は、取得の後の正規化で例外になる
    const json = { asset: { version: "1.1" }, root: { geometricError: 1, children: 5 } };
    const buffer = new TextEncoder().encode( JSON.stringify( json ) ).buffer;
    const provider = { options: { relative_content_path: false }, requestContent: () => Promise.resolve( buffer ) };
    const scene = createLoadErrorSceneMock( provider );
    const manager = new RequestManager( scene, 1, 4 );

    const content = createPriorityContentMock( "external/tileset.json", "TILE", 100, 0 );
    manager.requestContent( content );
    manager.update( [0, 0, 0] );
    await flushMicrotasks();

    expect( content.getStatus() ).toBe( "FAILED" );
    expect( scene.load_errors.map( e => [ e.code, e.url ] ) ).toEqual( [ [ "parse_error", "external/tileset.json" ] ] );
    expect( scene.load_errors[0].message ).toMatch( /^Failed to read external tileset: external\/tileset\.json: / );
} );


// null は中断か、返すデータが無いという provider の答えで、どちらも失敗ではない。
// 返すデータが無いタイルは FAILED にして、ノードが剪定されるまで取り直さない
test( "RequestManager treats a null result as no content and logs nothing", async () => {
    const requested = [];
    const provider = {
        options: { relative_content_path: false },
        requestContent: ( uri ) => {
            requested.push( uri );
            return Promise.resolve( null );
        },
    };
    const scene = createLoadErrorSceneMock( provider );
    const manager = new RequestManager( scene, 1, 4 );

    const content = createPriorityContentMock( "external/tileset.json", "TILE", 100, 0 );
    manager.requestContent( content );
    manager.update( [0, 0, 0] );
    await flushMicrotasks();

    expect( content.getStatus() ).toBe( "FAILED" );
    expect( scene.load_errors ).toEqual( [] );

    manager.requestContent( content );
    manager.update( [0, 0, 0] );
    await flushMicrotasks();

    expect( requested ).toEqual( [ "external/tileset.json" ] );
} );


// 中断したタイルは NONE に戻し、次の要求で取り直す
test( "RequestManager logs nothing when an aborted request resolves null and requests it again", async () => {
    const pending = [];
    const provider = {
        options: { relative_content_path: false },
        requestContent: ( uri ) => new Promise( r => { pending.push( { uri, resolve: r } ); } ),
    };
    const scene = createLoadErrorSceneMock( provider );
    const manager = new RequestManager( scene, 1, 4 );

    const content = createPriorityContentMock( "a.b3dm", "TILE", 100, 0 );
    manager.requestContent( content );
    manager.update( [0, 0, 0] );
    expect( manager.abortRequest( content ) ).toBe( true );
    pending[0].resolve( null );
    await flushMicrotasks();

    expect( content.getStatus() ).toBe( "NONE" );
    expect( scene.load_errors ).toEqual( [] );

    manager.requestContent( content );
    manager.update( [0, 0, 0] );
    await flushMicrotasks();

    expect( pending.map( r => r.uri ) ).toEqual( [ "a.b3dm", "a.b3dm" ] );
} );


/**
 * content uri を 1 つ要求し、provider が受け取った URL の列と、その content が記録した URL を返す
 *
 * @param uri           解決する content uri
 * @param tileset_uris  root から順に辿る外部 tileset の uri (空なら root tileset に直接書いた content)
 * @param relative      provider の relative_content_path
 */
async function resolveContentUrls( uri, tileset_uris, relative = true )
{
    const fetched = [];
    const provider = {
        options: { relative_content_path: relative },
        requestContent: ( url ) => {
            fetched.push( url );
            const depth = fetched.length;
            if ( depth > tileset_uris.length ) {
                return Promise.resolve( null );
            }
            const next_uri = depth < tileset_uris.length ? tileset_uris[depth] : uri;
            return Promise.resolve( encodeJson( { ...VALID_TILESET, root: { ...VALID_TILESET.root, content: { uri: next_uri } } } ) );
        },
    };
    const scene = createLoadErrorSceneMock( provider );
    scene.initTilesetInfo( "1.0", [], [], [] );
    const root_json = {
        asset: { version: "1.0" },
        root: { boundingVolume: TILESET_BOX, geometricError: 100, content: { uri: tileset_uris[0] ?? uri } },
    };
    const root = new Tiles3DNode( scene, new Tiles3DTileset( root_json ), root_json.root, undefined, { relative_content_path: relative } );
    const manager = new RequestManager( scene, 4, 4 );

    let node = root;
    for ( let i = 0; ; ++i ) {
        manager.requestContent( node.contents[0] );
        manager.update( [0, 0, 0] );
        await flushMicrotasks();
        if ( i === tileset_uris.length ) {
            break;
        }
        node = node.children[0];
    }

    return { fetched, request_url: node.contents[0].getRequestUrl() };
}


/** 表の各行 [content uri, provider が受け取る URL, 記録する URL] を、tileset_uris の位置に置いて解決した結果 */
async function resolveContentUrlTable( rows, tileset_uris, relative = true )
{
    const actual = [];
    for ( const [ uri ] of rows ) {
        const { fetched, request_url } = await resolveContentUrls( uri, tileset_uris, relative );
        actual.push( [ uri, fetched[fetched.length - 1], request_url ] );
    }
    return actual;
}


// 列は [content uri, provider が受け取る URL, content.getRequestUrl()]。2 つの URL は同じ値で、RFC 3986 5.2 で uri を
// その content を書いた tileset の URL に対して解いたもの (スキームを持てば URL.href、root tileset 基準なら相対参照のまま)
const ROOT_CONTENT_URLS = [
    [ "a.glb",                              "a.glb",                              "a.glb" ],
    [ "./a.glb",                            "a.glb",                              "a.glb" ],
    [ "../a.glb",                           "../a.glb",                           "../a.glb" ],
    [ "/x/a.glb",                           "/x/a.glb",                           "/x/a.glb" ],
    [ "//host.example/a.glb",               "//host.example/a.glb",               "//host.example/a.glb" ],
    [ "https://host.example/a.glb",         "https://host.example/a.glb",         "https://host.example/a.glb" ],
    [ "HTTPS://Host.Example/A.glb",         "https://host.example/A.glb",         "https://host.example/A.glb" ],
    [ "data:model/gltf-binary;base64,AAAA", "data:model/gltf-binary;base64,AAAA", "data:model/gltf-binary;base64,AAAA" ],
    [ "a.glb?v=1#f",                        "a.glb?v=1#f",                        "a.glb?v=1#f" ],
    [ "dir\\a.glb",                        "dir/a.glb",                          "dir/a.glb" ],
    [ "d/../a.glb?q=../x",                  "a.glb?q=../x",                       "a.glb?q=../x" ],
    // 空のセグメントは畳まない (別の資源を指しうる)
    [ "d//a.glb",                           "d//a.glb",                           "d//a.glb" ],
];


// 外部 tileset (TILE) を指す content。root tileset に置いたもの
const ROOT_TILESET_CONTENT_URLS = [
    [ "t.json",                      "t.json",                      "t.json" ],
    [ "./t.json",                    "t.json",                      "t.json" ],
    [ "../t.json",                   "../t.json",                   "../t.json" ],
    [ "/x/t.json",                   "/x/t.json",                   "/x/t.json" ],
    [ "//host.example/t.json",       "//host.example/t.json",       "//host.example/t.json" ],
    [ "https://host.example/t.json", "https://host.example/t.json", "https://host.example/t.json" ],
    [ "HTTPS://Host.Example/T.json", "https://host.example/T.json", "https://host.example/T.json" ],
    [ "t.json?v=1#f",                "t.json?v=1#f",                "t.json?v=1#f" ],
    [ "dir\\t.json",               "dir/t.json",                  "dir/t.json" ],
    [ "d/../t.json?q=../x",          "t.json?q=../x",               "t.json?q=../x" ],
];


// 外部 tileset (TILE) を指す content。外部 tileset ext/sub/tileset.json に置いたもの
const EXTERNAL_TILESET_CONTENT_URLS = [
    [ "t.json",                      "ext/sub/t.json",              "ext/sub/t.json" ],
    [ "./t.json",                    "ext/sub/t.json",              "ext/sub/t.json" ],
    [ "../t.json",                   "ext/t.json",                  "ext/t.json" ],
    [ "/x/t.json",                   "/x/t.json",                   "/x/t.json" ],
    [ "//host.example/t.json",       "//host.example/t.json",       "//host.example/t.json" ],
    [ "https://host.example/t.json", "https://host.example/t.json", "https://host.example/t.json" ],
    [ "HTTPS://Host.Example/T.json", "https://host.example/T.json", "https://host.example/T.json" ],
    [ "t.json?v=1#f",                "ext/sub/t.json?v=1#f",        "ext/sub/t.json?v=1#f" ],
    [ "dir\\t.json",               "ext/sub/dir/t.json",          "ext/sub/dir/t.json" ],
    [ "d/../t.json?q=../x",          "ext/sub/t.json?q=../x",       "ext/sub/t.json?q=../x" ],
];


// 外部 tileset ext/sub/tileset.json の中の content
const EXTERNAL_CONTENT_URLS = [
    [ "a.glb",                              "ext/sub/a.glb",                      "ext/sub/a.glb" ],
    [ "./a.glb",                            "ext/sub/a.glb",                      "ext/sub/a.glb" ],
    [ "../a.glb",                           "ext/a.glb",                          "ext/a.glb" ],
    [ "/x/a.glb",                           "/x/a.glb",                           "/x/a.glb" ],
    [ "//host.example/a.glb",               "//host.example/a.glb",               "//host.example/a.glb" ],
    [ "https://host.example/a.glb",         "https://host.example/a.glb",         "https://host.example/a.glb" ],
    [ "HTTPS://Host.Example/A.glb",         "https://host.example/A.glb",         "https://host.example/A.glb" ],
    [ "data:model/gltf-binary;base64,AAAA", "data:model/gltf-binary;base64,AAAA", "data:model/gltf-binary;base64,AAAA" ],
    [ "a.glb?v=1#f",                        "ext/sub/a.glb?v=1#f",                "ext/sub/a.glb?v=1#f" ],
    [ "dir\\a.glb",                        "ext/sub/dir/a.glb",                  "ext/sub/dir/a.glb" ],
    [ "d/../a.glb?q=../x",                  "ext/sub/a.glb?q=../x",               "ext/sub/a.glb?q=../x" ],
];


// ext/sub/tileset.json の中の外部 tileset ../inner/tileset.json の中の content
const NESTED_CONTENT_URLS = [
    [ "a.glb",                              "ext/inner/a.glb",                    "ext/inner/a.glb" ],
    [ "./a.glb",                            "ext/inner/a.glb",                    "ext/inner/a.glb" ],
    [ "../a.glb",                           "ext/a.glb",                          "ext/a.glb" ],
    [ "/x/a.glb",                           "/x/a.glb",                           "/x/a.glb" ],
    [ "//host.example/a.glb",               "//host.example/a.glb",               "//host.example/a.glb" ],
    [ "https://host.example/a.glb",         "https://host.example/a.glb",         "https://host.example/a.glb" ],
    [ "HTTPS://Host.Example/A.glb",         "https://host.example/A.glb",         "https://host.example/A.glb" ],
    [ "data:model/gltf-binary;base64,AAAA", "data:model/gltf-binary;base64,AAAA", "data:model/gltf-binary;base64,AAAA" ],
    [ "a.glb?v=1#f",                        "ext/inner/a.glb?v=1#f",              "ext/inner/a.glb?v=1#f" ],
    [ "dir\\a.glb",                        "ext/inner/dir/a.glb",                "ext/inner/dir/a.glb" ],
    [ "d/../a.glb?q=../x",                  "ext/inner/a.glb?q=../x",             "ext/inner/a.glb?q=../x" ],
];


// 絶対 URL の外部 tileset https://other.example/ext/tileset.json の中の content
const ABSOLUTE_EXTERNAL_CONTENT_URLS = [
    [ "a.glb",                              "https://other.example/ext/a.glb",         "https://other.example/ext/a.glb" ],
    [ "./a.glb",                            "https://other.example/ext/a.glb",         "https://other.example/ext/a.glb" ],
    [ "../a.glb",                           "https://other.example/a.glb",             "https://other.example/a.glb" ],
    [ "/x/a.glb",                           "https://other.example/x/a.glb",           "https://other.example/x/a.glb" ],
    [ "//host.example/a.glb",               "https://host.example/a.glb",              "https://host.example/a.glb" ],
    [ "https://host.example/a.glb",         "https://host.example/a.glb",              "https://host.example/a.glb" ],
    [ "HTTPS://Host.Example/A.glb",         "https://host.example/A.glb",              "https://host.example/A.glb" ],
    [ "data:model/gltf-binary;base64,AAAA", "data:model/gltf-binary;base64,AAAA",      "data:model/gltf-binary;base64,AAAA" ],
    [ "a.glb?v=1#f",                        "https://other.example/ext/a.glb?v=1#f",   "https://other.example/ext/a.glb?v=1#f" ],
    [ "dir\\a.glb",                        "https://other.example/ext/dir/a.glb",     "https://other.example/ext/dir/a.glb" ],
    [ "d/../a.glb?q=../x",                  "https://other.example/ext/a.glb?q=../x",  "https://other.example/ext/a.glb?q=../x" ],
];


// provider へ渡す URL と content.getRequestUrl() (循環検出・通知・glTF 外部参照の基準) を、content の置き場所と uri の形ごとに固定する
test( "RequestManager resolves a content uri in the root tileset", async () => {
    expect( await resolveContentUrlTable( ROOT_CONTENT_URLS, [] ) ).toEqual( ROOT_CONTENT_URLS );
} );


test( "RequestManager resolves a content uri that points to an external tileset", async () => {
    expect( await resolveContentUrlTable( ROOT_TILESET_CONTENT_URLS, [] ) ).toEqual( ROOT_TILESET_CONTENT_URLS );
    expect( await resolveContentUrlTable( EXTERNAL_TILESET_CONTENT_URLS, [ "ext/sub/tileset.json" ] ) ).toEqual( EXTERNAL_TILESET_CONTENT_URLS );
} );


test( "RequestManager resolves a content uri in an external tileset against that tileset", async () => {
    expect( await resolveContentUrlTable( EXTERNAL_CONTENT_URLS, [ "ext/sub/tileset.json" ] ) ).toEqual( EXTERNAL_CONTENT_URLS );
    // 拡張子が無く、中身で外部 tileset と分かったものも同じ基準になる
    expect( await resolveContentUrlTable( EXTERNAL_CONTENT_URLS, [ "ext/sub/tileset" ] ) ).toEqual( EXTERNAL_CONTENT_URLS );
} );


test( "RequestManager resolves a content uri in a nested external tileset against the innermost tileset", async () => {
    expect( await resolveContentUrlTable( NESTED_CONTENT_URLS, [ "ext/sub/tileset.json", "../inner/tileset.json" ] ) ).toEqual( NESTED_CONTENT_URLS );

    const { fetched } = await resolveContentUrls( "a.glb", [ "ext/sub/tileset.json", "../inner/tileset.json" ] );
    expect( fetched.slice( 0, 2 ) ).toEqual( [ "ext/sub/tileset.json", "ext/inner/tileset.json" ] );
} );


test( "RequestManager resolves a content uri in an external tileset at an absolute URL against that URL", async () => {
    expect( await resolveContentUrlTable( ABSOLUTE_EXTERNAL_CONTENT_URLS, [ "https://other.example/ext/tileset.json" ] ) )
        .toEqual( ABSOLUTE_EXTERNAL_CONTENT_URLS );
} );


// relative_content_path: false は「content uri は root からのパス」(Google Photorealistic 3D Tiles)
test( "RequestManager resolves every content uri against the root tileset when relative_content_path is false", async () => {
    expect( await resolveContentUrlTable( ROOT_CONTENT_URLS, [ "ext/sub/tileset.json" ], false ) ).toEqual( ROOT_CONTENT_URLS );
} );


// 上の表の値は、URL が uri をその tileset の URL に対して解いた結果と同じ資源を指す
test( "every content URL in the tables addresses what URL resolution of the uri against its tileset addresses", () => {
    const tables = [
        [ ROOT_CONTENT_URLS, [] ],
        [ ROOT_TILESET_CONTENT_URLS, [] ],
        [ EXTERNAL_TILESET_CONTENT_URLS, [ "ext/sub/tileset.json" ] ],
        [ EXTERNAL_CONTENT_URLS, [ "ext/sub/tileset.json" ] ],
        [ NESTED_CONTENT_URLS, [ "ext/sub/tileset.json", "../inner/tileset.json" ] ],
        [ ABSOLUTE_EXTERNAL_CONTENT_URLS, [ "https://other.example/ext/tileset.json" ] ],
    ];
    for ( const [ rows, base_uris ] of tables ) {
        expect( rows.map( ( [ uri, provider_url ] ) => [ uri, new URL( provider_url, ROOT_TILESET_URL ).href ] ) )
            .toEqual( rows.map( ( [ uri ] ) => [ uri, resolveWithUrl( base_uris, uri ) ] ) );
    }
} );


// 失敗の通知が経路ごとに届ける code / feature / url / level / message。url はクエリの資格情報を除いた形で、message は除かない
test( "RequestManager logs each content failure with its code, feature, url and level", async () => {
    const limit = 2048;
    const json = pad4( new TextEncoder().encode( "{\"asset\":{\"version\":\"2.0\"}}" ), 0x20 );
    const over = pad4( new TextEncoder().encode( "{\"asset\":{\"version\":\"2.0\"}}" + " ".repeat( limit ) ), 0x20 );
    const long_glb = createGlbBytes( [ { type: GLB_JSON, data: json } ], { length: 12 + 8 + json.length + 1 } );
    const over_glb = createGlbBytes( [ { type: GLB_JSON, data: over } ] );
    const external = {
        asset: { version: "1.0" }, geometricError: 10,
        root: {
            boundingVolume: TILESET_BOX, viewerRequestVolume: TILESET_BOX,
            children: [ { boundingVolume: TILESET_BOX, geometricError: 0, content: { uri: "pts.pnts" } } ],
        },
    };
    const s2 = { ...VALID_TILESET, extensionsRequired: [ "3DTILES_bounding_volume_S2" ] };
    const responses = {
        "file:///tmp/a.glb?key=SECRET&x=1": createMinimalGlb(),
        "https://example.com/missing.glb?key=SECRET": null,
        "missing.json": null,
        "missing-noext": null,
        "long.glb": long_glb,
        "b3dm-in.glb": createB3dmBytes( createMinimalGlb(), { feature_json: feature_table_json( { BATCH_LENGTH: 0 } ) } ),
        "not-tileset.json": encodeJson( { a: 1 } ),
        "points-noext": bytesWithMagic( "pnts" ),
        "unknown-noext": new Uint8Array( [ 0xff, 0xfe, 0x00, 0x01, 0x80 ] ).buffer,
        "over.glb": over_glb,
        "ext/tileset.json": encodeJson( external ),
        "s2/tileset.json": encodeJson( s2 ),
    };
    const uris = Object.keys( responses );
    const { scene } = await loadContentsWithBytes( responses, uris, limit );

    const { PARSE_ERROR, REJECTED_URL, FETCH_ERROR, UNSUPPORTED_FORMAT, UNSUPPORTED_EXTENSION, EXCEEDED_LIMIT } = Viewer.LogCode;
    const s2_error = {
        code: UNSUPPORTED_EXTENSION, feature: "3DTILES_bounding_volume_S2", url: "s2/tileset.json", level: "warning", source: "tiles_3d",
        message: "External tileset not loaded: unsupported required extension(s): 3DTILES_bounding_volume_S2: s2/tileset.json",
    };
    const expected = [
        { code: REJECTED_URL, feature: undefined, url: "file:///tmp/a.glb?x=1", level: "warning", source: "tiles_3d",
          message: "Rejected content uri with a disallowed scheme: file:///tmp/a.glb?x=1" },
        { code: FETCH_ERROR, feature: undefined, url: "https://example.com/missing.glb", level: "warning", source: "tiles_3d",
          message: "Failed to fetch mesh content: https://example.com/missing.glb: HTTP 404 Not Found" },
        { code: FETCH_ERROR, feature: undefined, url: "missing.json", level: "warning", source: "tiles_3d",
          message: "Failed to fetch external tileset: missing.json: HTTP 404 Not Found" },
        { code: FETCH_ERROR, feature: undefined, url: "missing-noext", level: "warning", source: "tiles_3d",
          message: "Failed to fetch 3D Tiles content: missing-noext: HTTP 404 Not Found" },
        { code: PARSE_ERROR, feature: "glb", url: "long.glb", level: "warning", source: "tiles_3d",
          message: "Content header is inconsistent (" + RequestManager.findHeaderError( "glb", long_glb ) + "): long.glb" },
        { code: PARSE_ERROR, feature: "glb", url: "b3dm-in.glb", level: "warning", source: "tiles_3d",
          message: "Content does not match its file extension (.glb, found b3dm): b3dm-in.glb" },
        { code: PARSE_ERROR, feature: "json", url: "not-tileset.json", level: "warning", source: "tiles_3d",
          message: "External tileset is not a tileset JSON (UTF-8 without BOM, with asset and root): not-tileset.json" },
        { code: UNSUPPORTED_FORMAT, feature: "pnts", url: "points-noext", level: "warning", source: "tiles_3d",
          message: "Unsupported content format (pnts): points-noext" },
        { code: UNSUPPORTED_FORMAT, feature: "unknown", url: "unknown-noext", level: "warning", source: "tiles_3d",
          message: "Unsupported content format: unknown-noext" },
        { code: EXCEEDED_LIMIT, feature: "content_bytes", url: "over.glb", level: "warning", source: "tiles_3d",
          message: "Content of " + over_glb.byteLength + " bytes exceeds max_content_bytes (" + limit + "): over.glb" },
        { code: PARSE_ERROR, feature: "geometricError", url: "ext/tileset.json", level: "warning", source: "tiles_3d",
          message: "geometricError is missing on 1 tile(s) in ext/tileset.json" },
        { code: UNSUPPORTED_FORMAT, feature: "pts.pnts", url: "ext/tileset.json", level: "warning", source: "tiles_3d",
          message: "Unsupported file type: pts.pnts referenced in ext/tileset.json" },
        s2_error,
    ];
    const byMessage = ( a, b ) => ( a.message < b.message ? -1 : a.message > b.message ? 1 : 0 );
    expect( scene.load_errors.map( loadErrorFields ).sort( byMessage ) ).toEqual( expected.sort( byMessage ) );
    expect( scene.tileset_info.unsupported.map( loadErrorFields ) ).toEqual( [ s2_error ] );
} );


test( "RequestManager logs a rejected request with the url stripped of its credentials", async () => {
    const provider = {
        options: { relative_content_path: false },
        requestContent: () => Promise.reject( new Error( "network" ) ),
    };
    const scene = createLoadErrorSceneMock( provider );
    const manager = new RequestManager( scene, 4, 4 );
    const content = createRequestContentMock( "https://example.com/r.glb?token=T&v=2" );
    manager.requestContent( content );
    manager.update( [0, 0, 0] );
    await flushMicrotasks();

    expect( scene.load_errors.map( loadErrorFields ) ).toEqual( [ {
        code: Viewer.LogCode.FETCH_ERROR, feature: undefined, url: "https://example.com/r.glb?v=2", level: "warning", source: "tiles_3d",
        message: "Failed to fetch mesh content: https://example.com/r.glb?v=2: network",
    } ] );
} );


// MaprayError で reject されれば、理由コードと feature を引き継ぐ (url は要求した URL のまま)
test( "RequestManager logs a rejected request with the code and feature of its MaprayError cause", async () => {
    const provider = {
        options: { relative_content_path: false },
        requestContent: () => Promise.reject( new MaprayError( Viewer.LogCode.REJECTED_URL, "content uri is not on the Map Tiles API origin", { feature: "origin" } ) ),
    };
    const scene = createLoadErrorSceneMock( provider );
    const manager = new RequestManager( scene, 4, 4 );
    const content = createRequestContentMock( "https://evil.example/r.glb" );
    manager.requestContent( content );
    manager.update( [0, 0, 0] );
    await flushMicrotasks();

    expect( content.getStatus() ).toBe( "FAILED" );
    expect( scene.load_errors.map( loadErrorFields ) ).toEqual( [ {
        code: Viewer.LogCode.REJECTED_URL, feature: "origin", url: "https://evil.example/r.glb", level: "warning", source: "tiles_3d",
        message: "Failed to fetch mesh content: https://evil.example/r.glb: content uri is not on the Map Tiles API origin",
    } ] );
} );


test( "RequestManager logs a cyclic and a too deep external tileset as rejected_url", async () => {
    // n/tileset.json は常に自分の 1 段下の n/tileset.json を指すので、URL は毎段違い、深さだけが増える
    const nested = { ...VALID_TILESET, root: { ...VALID_TILESET.root, content: { uri: "n/tileset.json" } } };
    const looping = { ...VALID_TILESET, root: { ...VALID_TILESET.root, content: { uri: "tileset.json" } } };
    const provider = {
        options: { relative_content_path: true },
        requestContent: ( uri ) => Promise.resolve( encodeJson( uri.startsWith( "loop/" ) ? looping : nested ) ),
    };
    const scene = createLoadErrorSceneMock( provider );
    scene.initTilesetInfo( "1.0", [], [], [] );
    const root_json = {
        asset: { version: "1.0" },
        root: {
            boundingVolume: TILESET_BOX, geometricError: 100,
            children: [
                { boundingVolume: TILESET_BOX, geometricError: 0, content: { uri: "loop/tileset.json" } },
                { boundingVolume: TILESET_BOX, geometricError: 0, content: { uri: "n/tileset.json" } },
            ],
        },
    };
    const root = new Tiles3DNode( scene, new Tiles3DTileset( root_json ), root_json.root, undefined, { relative_content_path: true } );
    const manager = new RequestManager( scene, 4, 4 );

    const pendingTileContents = ( node ) => [
        ...node.contents.filter( c => c.getType() === "TILE" && c.getStatus() === "NONE" ),
        ...node.children.flatMap( pendingTileContents ),
    ];
    for ( let i = 0; i < RequestManager.MAX_EXTERNAL_TILESET_DEPTH + 4; ++i ) {
        for ( const content of pendingTileContents( root ) ) {
            manager.requestContent( content );
        }
        manager.update( [0, 0, 0] );
        await flushMicrotasks();
    }

    const too_deep = "n/".repeat( RequestManager.MAX_EXTERNAL_TILESET_DEPTH + 1 ) + "tileset.json";
    expect( scene.load_errors.map( loadErrorFields ) ).toEqual( [
        { code: Viewer.LogCode.REJECTED_URL, feature: undefined, url: "loop/tileset.json", level: "warning", source: "tiles_3d",
          message: "Rejected external tileset (cycle or depth limit): loop/tileset.json" },
        { code: Viewer.LogCode.REJECTED_URL, feature: undefined, url: too_deep, level: "warning", source: "tiles_3d",
          message: "Rejected external tileset (cycle or depth limit): " + too_deep },
    ] );
} );
