// 3D Tiles の単体テストが、ビルド済みのメッシュワーカ (src/worker/dist) を jsdom で動かすための差し替えと呼び出し

import fs from "node:fs";
import path from "node:path";


// ワーカの画像デコードを jsdom で動かすための差し替え (global.Blob / ImageData / createImageBitmap に入れて使う)

/** arrayBuffer() を持つ最小の Blob。jsdom の Blob には無く、_decodeImage が寸法を読めない */
export class FakeBlob {
    constructor( parts, options ) {
        const views = parts.map( p => ( p instanceof Uint8Array ) ? p : new Uint8Array( p ) );
        const total = views.reduce( ( n, v ) => n + v.length, 0 );
        this._bytes = new Uint8Array( total );
        let offset = 0;
        for ( const v of views ) { this._bytes.set( v, offset ); offset += v.length; }
        this.type = options?.type ?? "";
    }
    get size() { return this._bytes.length; }
    slice( start, end ) { return new FakeBlob( [ this._bytes.slice( start ?? 0, end ?? this._bytes.length ) ] ); }
    async arrayBuffer() {
        return this._bytes.buffer.slice( this._bytes.byteOffset, this._bytes.byteOffset + this._bytes.byteLength );
    }
}


/** createImageBitmap 相当の source として渡ってくる ImageData を真似る */
export class FakeImageData {
    constructor( width, height ) { this.width = width; this.height = height; }
}


export function createImageBitmapStub( native_size )
{
    const calls = [];
    const stub = async ( source, options ) => {
        calls.push( { source, options } );
        if ( source instanceof FakeImageData ) {
            return { width: source.width, height: source.height, close: jest.fn() };
        }
        if ( options && options.resizeWidth ) {
            return { width: options.resizeWidth, height: options.resizeHeight, close: jest.fn() };
        }
        return { width: native_size.width, height: native_size.height, close: jest.fn() };
    };
    stub.calls = calls;
    return stub;
}


const MESH_WORKER_BUNDLE = fs.readFileSync( path.resolve( __dirname, "../../src/worker/dist/3dtiles/MeshLoader.js" ), "utf8" );


/**
 * ビルド済みの 3D Tiles メッシュワーカを動かし、`data` を 1 回送って最初の返信を返す
 *
 * `self_fields` はワーカの `self` に足すもの (ホストが渡す wasm の base64 など)
 */
export function postToMeshWorker( data, self_fields = {} )
{
    const listeners = {};
    let resolve_message;
    const done = new Promise( resolve => { resolve_message = resolve; } );

    const worker_self = {
        location: globalThis.location,
        ...self_fields,
        addEventListener: ( type, fn ) => { ( listeners[type] ??= [] ).push( fn ); },
        postMessage: message => { resolve_message( message ); },
    };
    new Function( "self", MESH_WORKER_BUNDLE )( worker_self );
    listeners.message[0]( { data } );

    return done;
}
