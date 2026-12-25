// data: URI 判定が部分一致 (path.includes("base64,")) だと、"base64," を含むだけの外部 URL が
// _base_resource の URL フィルタを経ずに素の fetch へ落ちる。
import Context from "../dist/es/gltf/Context";
import GltfSampler from "../dist/es/gltf/Sampler";
import GltfNode from "../dist/es/gltf/Node";
import GltfSkin from "../dist/es/gltf/Skin";
import GltfAnimation from "../dist/es/gltf/Animation";
import GltfContent from "../dist/es/gltf/Content";
import GltfMaterial from "../dist/es/gltf/Material";
import GltfPrimitive from "../dist/es/gltf/Primitive";
import GltfTexture from "../dist/es/gltf/Texture";
import ImageEntry from "../dist/es/gltf/ImageEntry";
import TextureInfo from "../dist/es/gltf/TextureInfo";
import BufferEntry from "../dist/es/gltf/BufferEntry";
import Resource, { URLResource } from "../dist/es/Resource";
import Ktx2Transcoder from "../dist/es/gltf/Ktx2Transcoder";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";
import { createDeferred, flushMicrotasks } from "./helpers/async";


function newContext( base_resource ) {
    const ctx = Object.create( Context.prototype );
    ctx._base_resource = base_resource;
    ctx._binary_type = Resource.Type.BINARY;
    ctx._image_type = Resource.Type.IMAGE;
    return ctx;
}


/** 呼ばれたら即座に失敗させる (このテストでは fetch が呼ばれないことそのものを検証する) */
function forbiddenFetch() {
    throw new Error( "fetch must not be called for this path" );
}


let original_fetch;
beforeEach( () => { original_fetch = global.fetch; } );
afterEach( () => { global.fetch = original_fetch; } );


test( "loadBinary does not fetch an absolute http(s) URL that merely contains \"base64,\"", async () => {
    global.fetch = forbiddenFetch;

    const sentinel = new ArrayBuffer( 4 );
    const loadSubResource = jest.fn().mockResolvedValue( sentinel );
    const ctx = newContext( { loadSubResource } );

    const url = "http://169.254.169.254/latest/meta-data/?x=base64,";
    const result = await ctx.loadBinary( url );

    expect( loadSubResource ).toHaveBeenCalledWith( url, { type: Resource.Type.BINARY } );
    expect( result ).toBe( sentinel );
} );


test( "loadImage does not fetch an absolute http(s) URL that merely contains \"base64,\"", async () => {
    global.fetch = forbiddenFetch;

    const sentinel = {};
    const loadSubResource = jest.fn().mockResolvedValue( sentinel );
    const ctx = newContext( { loadSubResource } );

    const url = "http://169.254.169.254/latest/meta-data/?x=base64,";
    const result = await ctx.loadImage( url );

    expect( loadSubResource ).toHaveBeenCalledWith( url, { type: Resource.Type.IMAGE } );
    expect( result ).toBe( sentinel );
} );


test( "loadBinary decodes a correct base64 data: URI without touching _base_resource or fetch", async () => {
    global.fetch = forbiddenFetch;

    const ctx = newContext( undefined );  // glb/b3dm の worker 経路では base_resource が無い (埋め込みバッファ前提)

    const bytes = Uint8Array.from( [ 1, 2, 3, 4, 255 ] );
    const base64 = Buffer.from( bytes ).toString( "base64" );
    const buffer = await ctx.loadBinary( `data:application/octet-stream;base64,${base64}` );

    expect( new Uint8Array( buffer ) ).toEqual( bytes );
} );


/** jsdom の Blob は arrayBuffer()/text() を実装しないため FileReader 経由で読む */
function readBlobBytes( blob ) {
    return new Promise( ( resolve, reject ) => {
        const reader = new FileReader();
        reader.onload = () => resolve( new Uint8Array( reader.result ) );
        reader.onerror = reject;
        reader.readAsArrayBuffer( blob );
    } );
}


test( "loadImage decodes a correct base64 data: URI as a Blob with the declared mime type", async () => {
    global.fetch = forbiddenFetch;
    const original_create_image_bitmap = global.createImageBitmap;
    // jsdom は createImageBitmap を実装しない。Blob の中身 (mimeType・bytes) を
    // そのまま確認できる最小スタブを立てる。
    global.createImageBitmap = jest.fn( async ( blob ) => (
        { type: blob.type, bytes: await readBlobBytes( blob ) }
    ) );

    try {
        const ctx = newContext( undefined );
        const bytes = Uint8Array.from( [ 0x89, 0x50, 0x4e, 0x47 ] );
        const base64 = Buffer.from( bytes ).toString( "base64" );

        const result = await ctx.loadImage( `data:image/png;base64,${base64}` );

        expect( result.type ).toBe( "image/png" );
        expect( result.bytes ).toEqual( bytes );
    }
    finally {
        global.createImageBitmap = original_create_image_bitmap;
    }
} );


test( "loadImage decodes a data: URI image without premultiplying the alpha", async () => {
    global.fetch = forbiddenFetch;
    const original_create_image_bitmap = global.createImageBitmap;
    // 既定の premultiplyAlpha だと Chromium は乗算済みで作り、半透明の色が暗く載る
    global.createImageBitmap = jest.fn( async () => ( {} ) );

    try {
        const ctx = newContext( undefined );
        const base64 = Buffer.from( Uint8Array.from( [ 0x89, 0x50, 0x4e, 0x47 ] ) ).toString( "base64" );

        await ctx.loadImage( `data:image/png;base64,${base64}` );

        // glTF の規約どおり、埋め込みのガンマ・ICC も掛けない
        expect( global.createImageBitmap.mock.calls[0][1] ).toEqual( { premultiplyAlpha: "none", colorSpaceConversion: "none" } );
    }
    finally {
        global.createImageBitmap = original_create_image_bitmap;
    }
} );

test( "loadBinary routes a non-data: scheme to _base_resource, where the URL filter can reject it", async () => {
    const base_resource = new URLResource( "https://example.com/tileset.json" );
    // 3D Tiles が通す現実のフィルタを模す。javascript: はどの SDK フィルタでも通らない想定
    base_resource.setFilter( url => /^https?:/i.test( url ) );

    const ctx = newContext( base_resource );

    await expect( ctx.loadBinary( "javascript:alert(1)" ) ).rejects.toThrow();
} );


test( "loadBinary is stopped by the URL filter of a user-defined Resource", async () => {
    global.fetch = forbiddenFetch;
    class UserResource extends Resource {
        async _loadSubResource( url ) { this.requested = url; return new ArrayBuffer( 4 ); }
    }
    const base_resource = new UserResource();
    base_resource.setFilter( "https://example.com/" );

    const ctx = newContext( base_resource );

    await expect( ctx.loadBinary( "https://evil.example/a.bin" ) ).rejects.toThrow();
    expect( base_resource.requested ).toBeUndefined();

    await expect( ctx.loadBinary( "https://example.com/a.bin" ) ).resolves.toBeInstanceOf( ArrayBuffer );
    expect( base_resource.requested ).toBe( "https://example.com/a.bin" );
} );


describe( "glb chunks", () => {

    /** 12 バイトヘッダの後に chunks を並べた glb。各 chunk は { type: 4 文字, bytes: 長さ 4 の倍数の Uint8Array } */
    function buildGlb( chunks )
    {
        const length = 12 + chunks.reduce( ( sum, c ) => sum + 8 + c.bytes.length, 0 );
        const glb = new ArrayBuffer( length );
        const view = new DataView( glb );
        view.setUint32( 0, 0x46546C67, true );  // "glTF"
        view.setUint32( 4, 2, true );
        view.setUint32( 8, length, true );
        let offset = 12;
        for ( const chunk of chunks ) {
            view.setUint32( offset, chunk.bytes.length, true );
            new Uint8Array( glb, offset + 4, 4 ).set( new TextEncoder().encode( chunk.type ) );
            new Uint8Array( glb, offset + 8 ).set( chunk.bytes );
            offset += 8 + chunk.bytes.length;
        }
        return glb;
    }

    const JSON_CHUNK = { type: "JSON", bytes: new TextEncoder().encode( '{"asset":{"version":"2.0"}}\x20' ) };  // 28 バイト
    const BIN_CHUNK  = { type: "BIN\0", bytes: new Uint8Array( [ 1, 2, 3, 4, 5, 6, 7, 8 ] ) };
    const UNKNOWN_CHUNK = { type: "XYZW", bytes: new Uint8Array( [ 9, 10, 11, 12 ] ) };

    test( "the BIN chunk is buffer 0 and an unknown chunk after it is skipped", () => {
        const ctx = new Context( buildGlb( [ JSON_CHUNK, BIN_CHUNK, UNKNOWN_CHUNK ] ) );

        // ヘッダ検査の失敗はコンストラクタでは投げず _glb_error に残るので、ここで通ったことを確かめる
        expect( ctx._glb_error ).toBeNull();
        expect( Array.from( new Uint8Array( ctx.getBinary( 0 ) ) ) ).toEqual( [ 1, 2, 3, 4, 5, 6, 7, 8 ] );
        expect( ctx.getBinary( 1 ) ).toBeUndefined();
    } );

    test( "an unknown chunk without a BIN chunk is not read as buffer 0", () => {
        const ctx = new Context( buildGlb( [ JSON_CHUNK, UNKNOWN_CHUNK ] ) );

        expect( ctx._glb_error ).toBeNull();
        expect( ctx.getBinary( 0 ) ).toBeUndefined();
    } );
} );


describe( "gltf.Texture source selection", () => {
    const ctx = ( textures, usable = () => true, extensionsRequired = [], reports = [] ) => ( {
        gjson: { textures, samplers: [], extensionsRequired },
        findImage: ( index ) => ( { index } ),
        findSampler( index ) { return new GltfSampler( this, index ); },
        canUseTextureExtension: usable,
        isUnsupportedExtension: () => false,
        log: ( code, message, options ) => { reports.push( { code, feature: options?.feature } ); },
    } );

    test( "prefers the KHR_texture_basisu source over WebP and the core source", () => {
        const texture = new GltfTexture( ctx( [ { source: 0, extensions: { EXT_texture_webp: { source: 1 }, KHR_texture_basisu: { source: 2 } } } ] ), 0 );
        expect( texture.source.index ).toBe( 2 );
        const no_transcoder = name => name !== "KHR_texture_basisu";
        expect( new GltfTexture( ctx( [ { source: 0, extensions: { EXT_texture_webp: { source: 1 }, KHR_texture_basisu: { source: 2 } } } ], no_transcoder ), 0 ).source.index ).toBe( 1 );
    } );

    test( "prefers the EXT_texture_webp source over the core fallback source", () => {
        const texture = new GltfTexture( ctx( [ { source: 0, extensions: { EXT_texture_webp: { source: 1 } } } ] ), 0 );
        expect( texture.source.index ).toBe( 1 );
    } );

    test( "uses the core source when the texture has no EXT_texture_webp source", () => {
        const texture = new GltfTexture( ctx( [ { source: 0 } ] ), 0 );
        expect( texture.source.index ).toBe( 0 );
    } );

    test( "uses the EXT_texture_webp source when there is no core source", () => {
        const texture = new GltfTexture( ctx( [ { extensions: { EXT_texture_webp: { source: 2 } } } ] ), 0 );
        expect( texture.source.index ).toBe( 2 );
    } );

    test( "prefers the EXT_texture_avif source over the core source, and WebP over AVIF when both are offered", () => {
        expect( new GltfTexture( ctx( [ { source: 0, extensions: { EXT_texture_avif: { source: 3 } } } ] ), 0 ).source.index ).toBe( 3 );
        expect( new GltfTexture( ctx( [ { source: 0, extensions: { EXT_texture_webp: { source: 1 }, EXT_texture_avif: { source: 3 } } } ] ), 0 ).source.index ).toBe( 1 );
    } );

    test( "an extension the context cannot use (unsupported or undecodable) falls back to the core source", () => {
        const only_webp = name => name === "EXT_texture_webp";
        const textures = [ { source: 0, extensions: { EXT_texture_webp: { source: 1 }, EXT_texture_avif: { source: 3 } } },
                           { source: 0, extensions: { EXT_texture_avif: { source: 3 } } } ];
        expect( new GltfTexture( ctx( textures, only_webp ), 0 ).source.index ).toBe( 1 );
        expect( new GltfTexture( ctx( textures, only_webp ), 1 ).source.index ).toBe( 0 );
    } );

    test( "a required extension whose source cannot be decoded fails with the unsupported extension code", () => {
        expect( () => new GltfTexture( ctx( [ { extensions: { EXT_texture_avif: { source: 3 } } } ], () => false, [ "EXT_texture_avif" ] ), 0 ) )
            .toThrow( expect.objectContaining( { code: "unsupported_extension", feature: "EXT_texture_avif" } ) );
    } );

    test( "an optional extension without a core source leaves the texture without an image instead of failing the load", () => {
        const reports = [];
        expect( new GltfTexture( ctx( [ { extensions: { EXT_texture_avif: { source: 3 } } } ], () => false, [], reports ), 0 ).source ).toBeUndefined();
        expect( new GltfTexture( ctx( [ { extensions: {} } ] ), 0 ).source ).toBeUndefined();
        expect( reports ).toEqual( [ { code: "missing_reference", feature: "texture image" } ] );
    } );

    test( "an extension that cannot be decoded in this environment reports the fallback to another image", () => {
        const reports = [];
        const only_webp = name => name === "EXT_texture_webp";
        new GltfTexture( ctx( [ { source: 0, extensions: { KHR_texture_basisu: { source: 2 }, EXT_texture_avif: { source: 3 } } } ], only_webp, [], reports ), 0 );
        expect( reports ).toEqual( [ { code: "missing_capability", feature: "KHR_texture_basisu" }, { code: "missing_capability", feature: "EXT_texture_avif" } ] );
    } );
} );


describe( "KHR_materials_variants on gltf.Primitive and gltf.Content", () => {
    test( "mappings resolve to one gltf.Material per material index, out-of-range indices are ignored, names are listed", () => {
        const gjson = {
            asset: { version: "2.0" },
            materials: [ {}, {} ],
            extensions: { KHR_materials_variants: { variants: [ { name: "a" }, { name: "b" } ] } },
        };
        const reports = [];
        const ctx = { gjson, extractUsedExtensions: ( extensions ) => extensions,
                      log: ( code, message, options ) => { reports.push( { code, feature: options?.feature } ); } };
        const prim = new GltfPrimitive( { attributes: {}, material: 0, extensions: { KHR_materials_variants: { mappings: [
            { material: 1, variants: [ 0 ] }, { material: 0, variants: [ 1 ] }, { material: 5, variants: [ 2 ] } ] } } }, ctx );
        expect( prim.material.index ).toBe( 0 );
        expect( prim.variant_materials.get( 0 ).index ).toBe( 1 );
        expect( prim.variant_materials.get( 1 ) ).toBe( prim.material );
        expect( prim.variant_materials.has( 2 ) ).toBe( false );
        expect( reports ).toEqual( [ { code: "missing_reference", feature: "KHR_materials_variants material" } ] );
        expect( new GltfPrimitive( { attributes: {}, material: 0 }, ctx ).variant_materials.size ).toBe( 0 );
        expect( new GltfContent( ctx, [], -1 ).material_variants ).toEqual( [ "a", "b" ] );
    } );
} );


describe( "KHR_node_visibility on gltf.Node", () => {
    test( "the node reads visible, which is true unless the extension says false", () => {
        const gjson = { asset: { version: "2.0" }, nodes: [
            { extensions: { KHR_node_visibility: { visible: false } } },
            { extensions: { KHR_node_visibility: { visible: true } } },
            { extensions: { KHR_node_visibility: {} } },
            {},
        ] };
        const ctx = { gjson, extractUsedExtensions: ( extensions ) => extensions };
        expect( [ 0, 1, 2, 3 ].map( i => new GltfNode( ctx, i ).visible ) ).toEqual( [ false, true, true, true ] );
    } );
} );


describe( "gltf.Skin", () => {
    test( "a skin without inverseBindMatrices reads as null instead of failing", () => {
        const ctx = { gjson: { asset: { version: "2.0" }, skins: [ { joints: [ 1, 2 ] } ] } };
        const skin = new GltfSkin( ctx, 0 );
        expect( skin.inverse_bind_matrices ).toBeNull();
        expect( skin.joints ).toEqual( [ 1, 2 ] );
    } );
} );


describe( "KHR_lights_punctual on gltf.Node and gltf.Content", () => {
    test( "the node reads its light index and the content lists the lights", () => {
        const gjson = {
            asset: { version: "2.0" },
            extensions: { KHR_lights_punctual: { lights: [ { type: "point", intensity: 3 } ] } },
            nodes: [ { extensions: { KHR_lights_punctual: { light: 0 } } }, {} ],
        };
        const ctx = { gjson, extractUsedExtensions: ( extensions ) => extensions };
        expect( new GltfNode( ctx, 0 ).light ).toBe( 0 );
        expect( new GltfNode( ctx, 1 ).light ).toBe( -1 );
        expect( new GltfNode( ctx, 0 ).visible ).toBe( true );
        expect( new GltfContent( ctx, [], -1 ).lights ).toEqual( [ { type: "point", intensity: 3 } ] );
        expect( new GltfContent( { ...ctx, gjson: { asset: { version: "2.0" } } }, [], -1 ).lights ).toEqual( [] );
    } );
} );


describe( "image codec probe", () => {
    afterEach( () => { Context.resetImageCodecProbe(); delete global.createImageBitmap; } );

    const used = ( ...names ) => ( { asset: { version: "2.0" }, extensionsUsed: names,
                                     textures: names.map( name => ( { source: 0, extensions: { [name]: { source: 1 } } } ) ) } );

    test( "the probe images are a WebP and an AVIF file", () => {
        const bytes = base64 => Uint8Array.from( atob( base64 ), c => c.charCodeAt( 0 ) );
        const ascii = ( b, from, to ) => String.fromCharCode( ...b.subarray( from, to ) );
        const webp = bytes( "UklGRhoAAABXRUJQVlA4TA4AAAAvAAAAAAcQEf0PRET/Aw==" );
        expect( ascii( webp, 0, 4 ) ).toBe( "RIFF" );
        expect( ascii( webp, 8, 12 ) ).toBe( "WEBP" );
        expect( new DataView( webp.buffer ).getUint32( 4, true ) ).toBe( webp.length - 8 );
        const avif = bytes( "AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAETAAAAFwAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAAAQAAAAEAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBAAwAAAAAE2NvbHJuY2x4AAEADQAGgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAAH21kYXQSAAoFGAAGBCAyDBgACiiihAAAsBNL2A==" );
        expect( ascii( avif, 4, 12 ) ).toBe( "ftypavif" );
    } );

    test( "a codec the browser rejects is unusable while one it decodes is usable, and the probe runs once", async () => {
        const probed = [];
        global.createImageBitmap = jest.fn( async blob => {
            probed.push( blob.type );
            if ( blob.type === "image/avif" ) throw new Error( "unsupported" );
            return { decoded: true };
        } );
        Context.resetImageCodecProbe();
        const ctx = new Context( used( "EXT_texture_webp", "EXT_texture_avif" ), {} );
        await ctx._loadExtensionsUsed();
        expect( ctx.canUseTextureExtension( "EXT_texture_webp" ) ).toBe( true );
        expect( ctx.canUseTextureExtension( "EXT_texture_avif" ) ).toBe( false );
        expect( probed.sort() ).toEqual( [ "image/avif", "image/webp" ] );

        const again = new Context( used( "EXT_texture_avif" ), {} );
        await again._loadExtensionsUsed();
        expect( global.createImageBitmap ).toHaveBeenCalledTimes( 2 );
    } );

    test( "an extension missing from the supported table is unusable even when the browser decodes it", async () => {
        global.createImageBitmap = jest.fn( async () => ( {} ) );
        Context.resetImageCodecProbe();
        const ctx = new Context( used( "EXT_texture_avif" ), {} );
        await ctx._loadExtensionsUsed();
        expect( ctx.canUseTextureExtension( "EXT_texture_avif" ) ).toBe( true );
        expect( ctx.canUseTextureExtension( "KHR_texture_basisu" ) ).toBe( false );
        expect( ctx.canUseTextureExtension( "EXT_texture_unknown" ) ).toBe( false );
    } );

    test( "KHR_texture_basisu is usable only when a transcoder is passed, and KTX2 bytes go to it", async () => {
        global.createImageBitmap = jest.fn( async () => ( {} ) );
        Context.resetImageCodecProbe();
        const transcoded = { compression: "bc", alpha: false, width: 4, height: 4, levels: 1, data: new ArrayBuffer( 8 ) };
        const transcoder = { supported: true, transcode: jest.fn( async () => transcoded ) };
        const ctx = new Context( used( "KHR_texture_basisu" ), { ktx2_transcoder: transcoder } );
        await ctx._loadExtensionsUsed();
        expect( ctx.canUseTextureExtension( "KHR_texture_basisu" ) ).toBe( true );
        expect( ctx._getSupportedExtensionNames().has( "KHR_texture_basisu" ) ).toBe( true );
        const bytes = new Uint8Array( [ 0xAB, 0x4B, 0x54, 0x58, 0x20, 0x32, 0x30, 0xBB, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0 ] );
        expect( await ctx.decodeImage( bytes, "image/ktx2" ) ).toBe( transcoded );
        expect( transcoder.transcode ).toHaveBeenCalledWith( bytes );
        // 拡張子の無い uri や octet-stream の data URI は mimeType が立たないので、識別子で判定する
        expect( await ctx.decodeImage( bytes, "" ) ).toBe( transcoded );
        expect( await ctx.decodeImage( bytes, "application/octet-stream" ) ).toBe( transcoded );
        expect( transcoder.transcode ).toHaveBeenCalledTimes( 3 );
        expect( global.createImageBitmap ).not.toHaveBeenCalled();
        await ctx.decodeImage( new Uint8Array( [ 0x89, 0x50, 0x4E, 0x47 ] ), "image/png" );
        expect( global.createImageBitmap ).toHaveBeenCalledTimes( 1 );

        const without = new Context( used( "KHR_texture_basisu" ), {} );
        await without._loadExtensionsUsed();
        expect( without.canUseTextureExtension( "KHR_texture_basisu" ) ).toBe( false );
        expect( without._getSupportedExtensionNames().has( "KHR_texture_basisu" ) ).toBe( false );
        await expect( without.decodeImage( bytes, "image/ktx2" ) ).rejects.toThrow( /ktx2_transcoder/ );
    } );

    test( "contents without image extensions never probe", async () => {
        global.createImageBitmap = jest.fn();
        Context.resetImageCodecProbe();
        const ctx = new Context( used(), {} );
        await ctx._loadExtensionsUsed();
        expect( global.createImageBitmap ).not.toHaveBeenCalled();
        expect( ctx.canUseTextureExtension( "EXT_texture_webp" ) ).toBe( false );
    } );

    test( "a texture using the extension is probed even when extensionsUsed omits it", async () => {
        global.createImageBitmap = jest.fn( async () => ( {} ) );
        Context.resetImageCodecProbe();
        const gjson = { asset: { version: "2.0" }, textures: [ { source: 0, extensions: { EXT_texture_webp: { source: 1 } } } ] };
        const ctx = new Context( gjson, {} );
        await ctx._loadExtensionsUsed();
        expect( ctx.canUseTextureExtension( "EXT_texture_webp" ) ).toBe( true );
    } );

    test( "a browser without createImageBitmap, or one that throws synchronously, is treated as unable to decode", async () => {
        Context.resetImageCodecProbe();
        const ctx = new Context( used( "EXT_texture_webp" ), {} );
        await ctx._loadExtensionsUsed();
        expect( ctx.canUseTextureExtension( "EXT_texture_webp" ) ).toBe( false );

        global.createImageBitmap = () => { throw new TypeError( "not a Blob" ); };
        Context.resetImageCodecProbe();
        const again = new Context( used( "EXT_texture_webp" ), {} );
        await expect( again._loadExtensionsUsed() ).resolves.toBeUndefined();
        expect( again.canUseTextureExtension( "EXT_texture_webp" ) ).toBe( false );
    } );
} );


// TextureSettingsTest (Khronos): 同じ画像を wrap の違うサンプラーで使う texture は、
// 別のテクスチャとして残る (wrap は GL テクスチャが持つ)。
describe( "gltf.ImageEntry texture sharing", () => {
    const REPEAT = 10497, CLAMP = 33071, MIRROR = 33648;

    function share( samplers, textures )
    {
        const image = { index: 0 };
        const ctx = { gjson: { samplers, textures }, findImage: () => image,
                      findSampler( index ) { return new GltfSampler( this, index ); } };
        const entry = new ImageEntry( image );
        const infos = textures.map( ( _, index ) => {
            const info = new TextureInfo( { index }, ctx );
            entry.addTextureInfo( info );
            return info;
        } );
        entry.rebuildTextureInfo();
        return infos;
    }

    test( "keeps a separate texture for each distinct sampler of one image", () => {
        const samplers = [
            { wrapS: REPEAT, wrapT: MIRROR },
            { wrapS: MIRROR, wrapT: REPEAT },
            { wrapS: CLAMP,  wrapT: REPEAT },
        ];
        const infos = share( samplers, [ { sampler: 0, source: 0 }, { sampler: 1, source: 0 }, { sampler: 2, source: 0 } ] );

        expect( new Set( infos.map( i => i.texture ) ).size ).toBe( 3 );
        expect( infos.map( i => [ i.texture.sampler.wrapS, i.texture.sampler.wrapT ] ) )
            .toEqual( [ [ REPEAT, MIRROR ], [ MIRROR, REPEAT ], [ CLAMP, REPEAT ] ] );
    } );

    test( "still shares one texture between references with an identical sampler", () => {
        const samplers = [ { wrapS: CLAMP, wrapT: REPEAT } ];
        const infos = share( samplers, [ { sampler: 0, source: 0 }, { sampler: 0, source: 0 }, { source: 0 } ] );

        expect( infos[1].texture ).toBe( infos[0].texture );
        expect( infos[2].texture ).not.toBe( infos[0].texture );  // sampler 無し (REPEAT/REPEAT) は別
    } );
} );


// KHR_texture_basisu: 壊れた KTX2 は、テクスチャが core の画像を持つならそちらで読み込みを終える (拡張の README "fallback")
describe( "KHR_texture_basisu fallback to the core image", () => {
    const KTX2 = "data:image/ktx2;base64," + Buffer.from( [ 0xAB, 0x4B, 0x54, 0x58, 0x20, 0x32, 0x30, 0xBB, 0x0D, 0x0A, 0x1A, 0x0A ] ).toString( "base64" );
    const PNG = "data:image/png;base64," + Buffer.from( [ 0x89, 0x50, 0x4E, 0x47 ] ).toString( "base64" );

    beforeEach( () => {
        global.createImageBitmap = jest.fn( async blob => ( { decoded: blob.type } ) );
        Context.resetImageCodecProbe();
        jest.spyOn( console, "warn" ).mockImplementation( () => {} );
    } );
    afterEach( () => { delete global.createImageBitmap; jest.restoreAllMocks(); } );

    /** 材質と同じく TextureInfo を登録してから本体の解析を終え、読み込みの結果を返す */
    async function load( textures, transcode, log )
    {
        const json = { asset: { version: "2.0" }, extensionsUsed: [ "KHR_texture_basisu" ],
                       images: [ { uri: PNG }, { uri: KTX2 } ], textures };
        const ctx = new Context( json, { ktx2_transcoder: { supported: true, transcode: jest.fn( transcode ) }, decode_buffer_view_image: true, log } );
        await ctx._loadExtensionsUsed();
        const settled = new Promise( ( resolve, reject ) => { ctx._resolve = resolve; ctx._reject = reject; } );
        const infos = textures.map( ( _, index ) => {
            const info = new TextureInfo( { index }, ctx );
            ctx.addTextureInfo( info );
            return info;
        } );
        ctx._onFinishLoadBody();
        return { settled, infos, ctx };
    }

    const broken = async () => { throw new Error( "broken KTX2" ); };

    test( "a KTX2 image that cannot be read is replaced by the core image of its textures", async () => {
        const { settled, infos } = await load( [ { source: 0, extensions: { KHR_texture_basisu: { source: 1 } } },
                                                 { source: 0, extensions: { KHR_texture_basisu: { source: 1 } } } ], broken );
        await expect( settled ).resolves.toBeDefined();
        expect( infos.map( info => info.texture.source.index ) ).toEqual( [ 0, 0 ] );
        expect( infos[0].texture.source.image ).toEqual( { decoded: "image/png" } );
        // 同じサンプラーの 2 つは core の画像の側で 1 つにまとまる
        expect( infos[1].texture ).toBe( infos[0].texture );
        // log を渡さない読み込みでは console にも出さない
        expect( console.warn ).not.toHaveBeenCalled();
    } );

    test( "with log, the replacement is reported as parse_error instead of the console", async () => {
        const reports = [];
        const { settled } = await load( [ { source: 0, extensions: { KHR_texture_basisu: { source: 1 } } } ], broken, error => { reports.push( error ); } );
        await expect( settled ).resolves.toBeDefined();
        expect( reports.map( e => [ e.code, e.feature, e.level ] ) ).toEqual( [ [ "parse_error", "KHR_texture_basisu", "warning" ] ] );
        expect( reports[0].message ).toMatch( /images\[1\].*broken KTX2/ );
        expect( console.warn ).not.toHaveBeenCalled();
    } );

    test( "a KTX2 image the GPU cannot take compressed is reported when it is uploaded as RGBA8", async () => {
        const reports = [];
        const pixels = { width: 2, height: 2, data: new Uint8Array( 16 ) };
        const { settled } = await load( [ { source: 0, extensions: { KHR_texture_basisu: { source: 1 } } } ], async () => pixels, error => { reports.push( error ); } );
        await expect( settled ).resolves.toBeDefined();
        expect( reports.map( e => [ e.code, e.feature, e.level ] ) ).toEqual( [ [ "missing_capability", "KTX2 GPU compression", "warning" ] ] );
    } );

    test( "a KTX2 image that comes back compressed is not reported", async () => {
        const reports = [];
        const compressed = { compression: "etc2", alpha: true, width: 4, height: 4, levels: 1, data: new ArrayBuffer( 16 ) };
        const { settled } = await load( [ { source: 0, extensions: { KHR_texture_basisu: { source: 1 } } } ], async () => compressed, error => { reports.push( error ); } );
        await expect( settled ).resolves.toBeDefined();
        expect( reports ).toEqual( [] );
    } );

    test( "logs caused by the environment are reported once per transcoder, and a bad size once per image", async () => {
        const KTX2_BYTES = new Uint8Array( [ 0xAB, 0x4B, 0x54, 0x58, 0x20, 0x32, 0x30, 0xBB, 0x0D, 0x0A, 0x1A, 0x0A ] );
        const pixels = { width: 6, height: 6, data: new Uint8Array( 144 ) };
        const json = { asset: { version: "2.0" } };
        const decodeTwice = async ( transcoder, reports ) => {
            const ctx = new Context( json, { ktx2_transcoder: transcoder, log: error => { reports.push( error ); } } );
            await ctx.decodeImage( KTX2_BYTES, "image/ktx2" );
            await ctx.decodeImage( KTX2_BYTES, "image/ktx2" );
        };
        const summary = reports => reports.map( e => [ e.code, e.feature, e.level ] );

        const plain = { supported: true, compresses: false, transcodes_on_main_thread: true, transcode: async () => pixels };
        const first = [];
        await decodeTwice( plain, first );
        expect( summary( first ) ).toEqual( [ [ "missing_capability", "KTX2 GPU compression", "warning" ],
                                              [ "missing_capability", "KTX2 transcoder worker", "warning" ] ] );
        // 同じ変換器 (= 同じ WebGL コンテキスト) の次のモデルでは出さない
        const second = [];
        await decodeTwice( plain, second );
        expect( second ).toEqual( [] );
        // log を渡さない読み込みは数えないので、同じ変換器で後から log を渡した読み込みに届く
        const unlogged = { ...plain };
        await new Context( json, { ktx2_transcoder: unlogged } ).decodeImage( KTX2_BYTES, "image/ktx2" );
        const after_unlogged = [];
        await decodeTwice( unlogged, after_unlogged );
        expect( summary( after_unlogged ) ).toEqual( summary( first ) );

        // 圧縮できる環境で寸法が 4 の倍数でないのは画像の問題なので、画像ごとに出す
        const sized = [];
        await decodeTwice( { supported: true, compresses: true, transcodes_on_main_thread: false, transcode: async () => pixels }, sized );
        expect( summary( sized ) ).toEqual( [ [ "invalid_value", "KTX2 image size", "warning" ], [ "invalid_value", "KTX2 image size", "warning" ] ] );
        expect( sized[0].message ).toMatch( /6x6/ );
    } );

    test( "the KTX2 compression warning gives the cause from the transcoder of a GPU without compressed textures", async () => {
        const KTX2_BYTES = new Uint8Array( [ 0xAB, 0x4B, 0x54, 0x58, 0x20, 0x32, 0x30, 0xBB, 0x0D, 0x0A, 0x1A, 0x0A ] );
        const pixels = { width: 4, height: 4, data: new Uint8Array( 64 ) };
        // Basis の wasm を動かさずに、本物の getter (compresses・no_compression_cause) を読ませる
        const transcoder = Object.assign( new Ktx2Transcoder( createGLEnvStub( createGLStub() ) ), { transcode: async () => pixels } );
        const reports = [];
        await new Context( { asset: { version: "2.0" } }, { ktx2_transcoder: transcoder, log: error => { reports.push( error ); } } )
            .decodeImage( KTX2_BYTES, "image/ktx2" );

        expect( reports.filter( e => e.feature === "KTX2 GPU compression" ).map( e => e.message ) ).toEqual(
            [ "KTX2 images are uploaded as uncompressed RGBA8 because the GPU supports neither BC nor ETC2 sRGB compressed textures" ] );
    } );

    test( "a texture without a core image loses its image while another texture of the broken KTX2 image falls back", async () => {
        const reports = [];
        const { settled, infos } = await load( [ { source: 0, extensions: { KHR_texture_basisu: { source: 1 } } },
                                                 { extensions: { KHR_texture_basisu: { source: 1 } } } ], broken, error => { reports.push( error ); } );
        await expect( settled ).resolves.toBeDefined();
        expect( infos[0].texture.source.index ).toBe( 0 );
        expect( infos[1].texture.source ).toBeUndefined();
        expect( reports.map( e => [ e.code, e.feature, e.level ] ) ).toEqual( [ [ "parse_error", "KHR_texture_basisu", "warning" ],
                                                                              [ "parse_error", "texture image", "warning" ] ] );
    } );

    test( "a texture loses its image when the core image fails too, or is the broken KTX2 image itself", async () => {
        global.createImageBitmap = jest.fn( async () => { throw new Error( "broken PNG" ); } );
        const both = await load( [ { source: 0, extensions: { KHR_texture_basisu: { source: 1 } } } ], broken );
        await expect( both.settled ).resolves.toBeDefined();
        expect( both.infos[0].texture.source ).toBeUndefined();

        const same = await load( [ { source: 1, extensions: { KHR_texture_basisu: { source: 1 } } } ], broken );
        await expect( same.settled ).resolves.toBeDefined();
        expect( same.infos[0].texture.source ).toBeUndefined();
    } );

    test( "a KTX2 image that is read never loads the core image", async () => {
        const transcoded = { compression: "bc", alpha: false, width: 4, height: 4, levels: 1, data: new ArrayBuffer( 8 ) };
        const { settled, infos } = await load( [ { source: 0, extensions: { KHR_texture_basisu: { source: 1 } } } ], async () => transcoded );
        await expect( settled ).resolves.toBeDefined();
        expect( infos[0].texture.source.index ).toBe( 1 );
        expect( infos[0].texture.source.image ).toBe( transcoded );
        expect( global.createImageBitmap ).not.toHaveBeenCalled();
    } );
} );


// 読めない画像はその画像を使うテクスチャから外し、代わりの core の画像があればそちらに戻す。load() は失敗させない
describe( "an image that cannot be read", () => {
    const PNG = "data:image/png;base64," + Buffer.from( [ 0x89, 0x50, 0x4E, 0x47 ] ).toString( "base64" );
    const dataUri = mime_type => "data:" + mime_type + ";base64," + Buffer.from( [ 0x01, 0x02, 0x03 ] ).toString( "base64" );
    const undecodable = new Error( "The source image could not be decoded." );

    beforeEach( () => {
        global.createImageBitmap = jest.fn( async blob => ( { decoded: blob.type } ) );
        Context.resetImageCodecProbe();
    } );
    afterEach( () => { delete global.createImageBitmap; Context.resetImageCodecProbe(); } );

    /** プローブを済ませてから decode を差し替え、TextureInfo を登録して本体の解析を終える */
    async function load( json, decode, options = {} )
    {
        const reports = [];
        const ctx = new Context( { asset: { version: "2.0" }, ...json }, { decode_buffer_view_image: true, log: error => { reports.push( error ); }, ...options } );
        await ctx._loadExtensionsUsed();
        global.createImageBitmap = jest.fn( decode );
        const settled = new Promise( ( resolve, reject ) => { ctx._resolve = resolve; ctx._reject = reject; } );
        const infos = json.textures.map( ( _, index ) => {
            const info = new TextureInfo( { index }, ctx );
            ctx.addTextureInfo( info );
            return info;
        } );
        ctx._onFinishLoadBody();
        return { settled, infos, reports };
    }

    const summary = reports => reports.map( e => [ e.code, e.feature, e.level, e.url ] );

    test( "an image that cannot be decoded leaves every texture using it without an image, and the load succeeds", async () => {
        const { settled, infos, reports } = await load( { images: [ { uri: PNG } ], textures: [ { source: 0 }, { source: 0 } ] },
                                                        async () => { throw undecodable; } );
        await expect( settled ).resolves.toBeDefined();
        expect( infos.map( info => info.texture.source ) ).toEqual( [ undefined, undefined ] );
        expect( summary( reports ) ).toEqual( [ [ "parse_error", "texture image", "warning", "#/images/0" ] ] );
        expect( reports[0].message ).toMatch( /could not be decoded/ );
    } );

    test( "an image that cannot be fetched is reported as fetch_error, and the load succeeds", async () => {
        const base_resource = { loadSubResource: async () => { throw new Error( "404 Not Found" ); } };
        const { settled, infos, reports } = await load( { images: [ { uri: "missing.png" } ], textures: [ { source: 0 } ] },
                                                        async blob => ( { decoded: blob.type } ), { base_resource } );
        await expect( settled ).resolves.toBeDefined();
        expect( infos[0].texture.source ).toBeUndefined();
        expect( summary( reports ) ).toEqual( [ [ "fetch_error", "texture image", "warning", "#/images/0" ] ] );
    } );

    test.each( [
        [ "EXT_texture_webp", "image/webp" ],
        [ "EXT_texture_avif", "image/avif" ],
    ] )( "the core image of the texture replaces a %s image that cannot be decoded", async ( name, mime_type ) => {
        const { settled, infos, reports } = await load( {
            extensionsUsed: [ name ],
            images: [ { uri: PNG }, { uri: dataUri( mime_type ) } ],
            textures: [ { source: 0, extensions: { [name]: { source: 1 } } } ],
        }, async blob => {
            if ( blob.type === mime_type ) throw undecodable;
            return { decoded: blob.type };
        }, { supported_extensions: [ name ] } );
        await expect( settled ).resolves.toBeDefined();
        expect( infos[0].texture.source.image ).toEqual( { decoded: "image/png" } );
        expect( summary( reports ) ).toEqual( [ [ "parse_error", name, "warning", "#/images/1" ] ] );
    } );

    test( "a texture that falls back to a core image which has already failed is left without an image", async () => {
        const webp_failure = createDeferred();
        const { settled, infos } = await load( {
            extensionsUsed: [ "EXT_texture_webp" ],
            images: [ { uri: PNG }, { uri: dataUri( "image/webp" ) } ],
            textures: [ { source: 0 }, { source: 0, extensions: { EXT_texture_webp: { source: 1 } } } ],
        }, async blob => {
            if ( blob.type === "image/webp" ) await webp_failure.promise;
            throw undecodable;
        }, { supported_extensions: [ "EXT_texture_webp" ] } );
        // core の画像の失敗を先に済ませてから WebP を失敗させる
        await flushMicrotasks();
        webp_failure.resolve();
        await expect( settled ).resolves.toBeDefined();
        expect( infos.map( info => info.texture.source ) ).toEqual( [ undefined, undefined ] );
    } );
} );


describe( "glTF cameras on gltf.Node and gltf.Content", () => {
    test( "nodes carry the camera index and the content lists the glTF cameras as is", async () => {
        const cameras = [ { type: "perspective", perspective: { yfov: 0.7, znear: 0.01, zfar: 100 } },
                          { type: "orthographic", orthographic: { xmag: 1, ymag: 1, znear: 0.01, zfar: 100 } } ];
        const json = { asset: { version: "2.0" }, scene: 0, scenes: [ { nodes: [ 0, 1, 2 ] } ],
                       nodes: [ { camera: 0 }, { camera: 1 }, {} ], cameras };
        const content = await new Context( json, {} ).load();
        expect( content.cameras ).toEqual( cameras );
        expect( content.scenes[0].root_nodes.map( node => node.camera ) ).toEqual( [ 0, 1, -1 ] );

        const none = await new Context( { asset: { version: "2.0" }, scenes: [ { nodes: [ 0 ] } ], nodes: [ {} ] }, {} ).load();
        expect( none.cameras ).toEqual( [] );
    } );
} );


describe( "a material texture without an image that can be decoded", () => {
    afterEach( () => { Context.resetImageCodecProbe(); } );

    /** AVIF だけを source に持つテクスチャを baseColorTexture に使う材質を、読み込みの中で作る (createImageBitmap が無いので AVIF は復号できない) */
    async function loadAvifOnlyMaterial()
    {
        const json = {
            asset: { version: "2.0" },
            scenes: [ { nodes: [] } ],
            extensionsUsed: [ "EXT_texture_avif" ],
            materials: [ { pbrMetallicRoughness: { baseColorTexture: { index: 0 } } } ],
            textures: [ { extensions: { EXT_texture_avif: { source: 0 } } } ],
            images: [ { uri: "a.avif" } ],
        };
        const ctx = new Context( json, { supported_extensions: [ "EXT_texture_avif" ], log: () => {} } );
        let material;
        // jest では gltf.Mesh が Primitive のスタブを使い材質を作らないので、シーンの代わりにここで作る
        ctx._loadScenes = () => { material = new GltfMaterial( ctx, 0 ); };
        const content = await ctx.load();
        return { content, material };
    }

    test( "the load succeeds and the texture info is kept without an image", async () => {
        const { material } = await loadAvifOnlyMaterial();

        expect( material.pbrMetallicRoughness.baseColorTexture.texture.source ).toBeUndefined();
    } );

    test( "the ModelData texture of the slot has no source", async () => {
        const { content, material } = await loadAvifOnlyMaterial();

        // convertModelData() は Primitive (スタブ) を経由して材質に届くので、材質のテクスチャを変換する内部関数を直接呼ぶ
        expect( content._convertModelTexture( material.pbrMetallicRoughness.baseColorTexture ).source ).toBeNull();
    } );
} );


describe( "gltf.Context appending decompressed data to a buffer", () => {
    test( "the first append position is the buffer length rounded up to 4 bytes, also beyond 2 GiB", () => {
        const ctx = Object.create( Context.prototype );
        // 読み込みの経路で試すには 2 GiB を超える buffer が要るので、内部の _appendBinary を直接呼び、それが読む byteLength だけを持つ代わりを置く
        ctx._binaries = [ { byteLength: 2 ** 31 + 1 } ];

        // 2^31 + 1 を 4 の倍数へ切り上げた 2^31 + 4
        expect( ctx._appendBinary( new Map(), 0, new ArrayBuffer( 4 ) ) ).toBe( 2 ** 31 + 4 );
    } );

    test( "a buffer already aligned to 4 bytes is appended at its end", () => {
        const ctx = Object.create( Context.prototype );
        ctx._binaries = [ { byteLength: 12 } ];

        expect( ctx._appendBinary( new Map(), 0, new ArrayBuffer( 4 ) ) ).toBe( 12 );
    } );
} );


describe( "EXT_mesh_gpu_instancing accessors on gltf.Node", () => {
    function setupInstancingNode() {
        const buffer = { index: 0, byteLength: 48, binary: new ArrayBuffer( 48 ), createSubBuffer: jest.fn( () => ( { index: 0, byteLength: 48, binary: new ArrayBuffer( 48 ) } ) ) };
        const entry = new BufferEntry( buffer );
        const ctx = {
            gjson: {
                accessors: [ { bufferView: 0, componentType: 5126, count: 4, type: "VEC3" } ],
                bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: 48 } ],
            },
            _buffer_entries: [ entry ],
            findBuffer: () => buffer,
            addAccessor: Context.prototype.addAccessor,
        };

        const node = { _mesh: {}, _instancing: null };
        const jnode = { mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 0 } } } };
        GltfNode.prototype._setupInstancing.call( node, jnode, ctx );
        return { buffer, entry, accessor: node._instancing.TRANSLATION };
    }

    test( "the instancing accessor has its byte order rewritten like a vertex attribute", () => {
        const { entry, accessor } = setupInstancingNode();
        const spy = jest.spyOn( accessor, "modifyByteOrder" );

        entry.rewriteByteOrder();

        expect( spy ).toHaveBeenCalledTimes( 1 );
    } );

    test( "the instancing accessor is rebuilt on a split buffer like a vertex attribute", () => {
        const { buffer, entry, accessor } = setupInstancingNode();

        entry.splitBufferAndRebuildAccessors();

        expect( buffer.createSubBuffer ).toHaveBeenCalledTimes( 1 );
        expect( accessor.bufferView.buffer ).not.toBe( buffer );
    } );
} );


describe( "accessors read on the CPU through the gltf.Context", () => {
    function newCpuContext( accessors ) {
        const buffer = { index: 0, byteLength: 96, binary: new ArrayBuffer( 96 ), createSubBuffer: jest.fn( () => ( { index: 0, byteLength: 96, binary: new ArrayBuffer( 96 ) } ) ) };
        const entry = new BufferEntry( buffer );
        const ctx = {
            gjson: {
                accessors,
                bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: 96 } ],
                animations: [ { channels: [ { sampler: 0, target: { node: 0, path: "translation" } } ], samplers: [ { input: 0, output: 1 } ] } ],
                skins: [ { joints: [ 0 ], inverseBindMatrices: 0 } ],
            },
            _buffer_entries: [ entry ],
            findBuffer: () => buffer,
            addAccessor: Context.prototype.addAccessor,
        };
        return { buffer, entry, ctx };
    }

    function expectRewrittenButNotSplit( { buffer, entry }, accessors ) {
        const spies = accessors.map( accessor => jest.spyOn( accessor, "modifyByteOrder" ) );
        const view = accessors.map( accessor => accessor.bufferView );

        entry.rewriteByteOrder();
        entry.splitBufferAndRebuildAccessors();

        for ( const spy of spies ) {
            expect( spy ).toHaveBeenCalledTimes( 1 );
        }
        expect( buffer.createSubBuffer ).not.toHaveBeenCalled();
        accessors.forEach( ( accessor, i ) => expect( accessor.bufferView ).toBe( view[i] ) );
    }

    test( "the animation sampler accessors have their byte order rewritten and are not rebuilt by the buffer split", () => {
        const setup = newCpuContext( [
            { bufferView: 0, componentType: 5126, count: 2, type: "SCALAR" },
            { bufferView: 0, byteOffset: 8, componentType: 5126, count: 2, type: "VEC3" },
        ] );
        const animation = new GltfAnimation( setup.ctx, 0 );
        const channel = animation.channels[0];

        expectRewrittenButNotSplit( setup, [ channel.time, channel.value_data ] );
    } );

    test( "the skin inverseBindMatrices accessor has its byte order rewritten and is not rebuilt by the buffer split", () => {
        const setup = newCpuContext( [ { bufferView: 0, componentType: 5126, count: 1, type: "MAT4" } ] );
        const skin = new GltfSkin( setup.ctx, 0 );

        expectRewrittenButNotSplit( setup, [ skin.inverse_bind_matrices ] );
    } );

    test( "a skin without inverseBindMatrices registers no accessor", () => {
        const setup = newCpuContext( [] );
        setup.ctx.gjson.skins[0] = { joints: [ 0 ] };

        expect( new GltfSkin( setup.ctx, 0 ).inverse_bind_matrices ).toBeNull();
        expect( () => setup.entry.rewriteByteOrder() ).not.toThrow();
    } );

    test( "the morph target accessors have their byte order rewritten and are not rebuilt by the buffer split", () => {
        const setup = newCpuContext( [
            { bufferView: 0, componentType: 5126, count: 2, type: "VEC3" },
            { bufferView: 0, byteOffset: 24, componentType: 5126, count: 2, type: "VEC3" },
        ] );
        const primitive = { _targets: null };
        GltfPrimitive.prototype._setupTargets.call( primitive, { targets: [ { POSITION: 0, NORMAL: 1 } ] }, setup.ctx );
        const target = primitive._targets[0];

        expectRewrittenButNotSplit( setup, [ target.POSITION, target.NORMAL ] );
    } );

    test( "a sparse morph target accessor without a bufferView is rewritten on its own dense buffer", () => {
        const setup = newCpuContext( [ { componentType: 5126, count: 2, type: "VEC3", sparse: { count: 1, indices: { bufferView: 0, componentType: 5123 }, values: { bufferView: 0, byteOffset: 8 } } } ] );
        const dense = { index: 1, byteLength: 24, binary: new ArrayBuffer( 24 ), createSubBuffer: jest.fn() };
        const dense_entry = new BufferEntry( dense );
        setup.ctx._buffer_entries[1] = dense_entry;
        setup.ctx.findDenseBufferView = () => ( { buffer: dense, byteOffset: 0, byteLength: 24, byteStride: 0 } );
        const primitive = { _targets: null };
        GltfPrimitive.prototype._setupTargets.call( primitive, { targets: [ { POSITION: 0 } ] }, setup.ctx );
        const accessor = primitive._targets[0].POSITION;
        const spy = jest.spyOn( accessor, "modifyByteOrder" );

        dense_entry.rewriteByteOrder();

        expect( spy ).toHaveBeenCalledTimes( 1 );
    } );
} );
