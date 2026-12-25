// PLY・SPZ の読み込みと内部表現への詰め方はワーカ専用のコードなので、ビルド済みのワーカバンドルを動かして確かめる

import fs from "node:fs";
import path from "node:path";
import { shWordsPerSplat } from "../dist/es/splat/SplatData";
// ビルド済みのワーカのソース (文字列)
import SPLAT_WORKER_BUNDLE from "../dist/es/worker/dist/splat/SplatLoader.js";
import { DIGITS_FLOAT16, DIGITS_MATRIX, DIGITS_SH_UNORM8 } from "./helpers/numeric";


// ホストがワーカに渡す SPZ のデコーダ
const SPZ_WASM_BASE64 = fs.readFileSync( path.resolve( __dirname, "../src/wasm/spz.wasm" ) ).toString( "base64" );

// ワーカだけが使う値は import できないので写しを持つ
const SPLAT_WORDS = 8;
const SH_C0 = 0.28209479177387814;


/**
 * ワーカを 1 本起こし、要求を送って返事を受ける関数を返す
 *
 * @param web_assembly - ワーカから見える `WebAssembly`
 */
function startSplatWorker( web_assembly = WebAssembly )
{
    let resolve_message;
    const worker_self = {
        location: { href: "http://localhost/" },
        __mapray_spz_wasm_base64: SPZ_WASM_BASE64,
        postMessage: message => { resolve_message( message ); },
    };
    new Function( "self", "WebAssembly", SPLAT_WORKER_BUNDLE )( worker_self, web_assembly );
    return request => new Promise( resolve => {
        resolve_message = resolve;
        worker_self.onmessage( { data: request } );
    } );
}


function postToSplatWorker( request )
{
    return startSplatWorker()( request );
}


/**
 * 3D Gaussian Splatting の PLY を作る
 *
 * @param comment - ヘッダに入れるコメント (データ部の位置をずらすのに使う)
 */
function makePly( vertices, rest_count, comment = "", eol = "\n" )
{
    const names = [ "x", "y", "z", "nx", "ny", "nz", "f_dc_0", "f_dc_1", "f_dc_2" ];
    for ( let i = 0; i < rest_count; ++i ) names.push( `f_rest_${i}` );
    names.push( "opacity", "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3" );

    let header = `ply${eol}format binary_little_endian 1.0${eol}`;
    if ( comment !== "" ) header += `comment ${comment}${eol}`;
    header += `element vertex ${vertices.length}${eol}`;
    for ( const name of names ) header += `property float ${name}${eol}`;
    header += `end_header${eol}`;

    const head = new TextEncoder().encode( header );
    const bytes = new Uint8Array( head.length + vertices.length * names.length * 4 );
    bytes.set( head );
    const view = new DataView( bytes.buffer );
    let offset = head.length;
    for ( const v of vertices ) {
        for ( const name of names ) {
            view.setFloat32( offset, v[name] ?? 0, true );
            offset += 4;
        }
    }
    return bytes.buffer;
}


/**
 * 型の混ざった PLY を作る
 *
 * vertex の前に uchar の要素を置き、vertex には float の属性の前に uchar の属性を置く。
 *
 * @param vertices    - splat の属性 (SH は 0 次)
 * @param uchar_props - vertex の先頭に置く uchar の属性名
 * @param before      - vertex の前に置く要素 ({ name, count })。null なら置かない
 * @param after       - vertex の後に置く、3 つの頂点番号の list を持つ要素の名前。null なら置かない
 */
function makeMixedPly( vertices, uchar_props, before, after = null )
{
    const floats = [ "x", "y", "z", "f_dc_0", "f_dc_1", "f_dc_2", "opacity",
                     "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3" ];

    let header = "ply\nformat binary_little_endian 1.0\n";
    if ( before !== null ) header += `element ${before.name} ${before.count}\nproperty uchar v\n`;
    header += `element vertex ${vertices.length}\n`;
    for ( const name of uchar_props ) header += `property uchar ${name}\n`;
    for ( const name of floats ) header += `property float ${name}\n`;
    if ( after !== null ) header += `element ${after} 1\nproperty list uchar int vertex_indices\n`;
    header += "end_header\n";

    const head = new TextEncoder().encode( header );
    const before_bytes = before === null ? 0 : before.count;
    const after_bytes  = after === null ? 0 : 1 + 3 * 4;
    const stride = uchar_props.length + floats.length * 4;
    const bytes = new Uint8Array( head.length + before_bytes + vertices.length * stride + after_bytes );
    bytes.set( head );
    // vertex の前の要素は、読み飛ばさないと位置が崩れる値で埋める
    bytes.fill( 0xFF, head.length, head.length + before_bytes );
    const view = new DataView( bytes.buffer );
    let offset = head.length + before_bytes;
    for ( const v of vertices ) {
        for ( const name of uchar_props ) view.setUint8( offset++, v[name] ?? 0 );
        for ( const name of floats ) {
            view.setFloat32( offset, v[name] ?? 0, true );
            offset += 4;
        }
    }
    if ( after !== null ) {
        view.setUint8( offset++, 3 );
        for ( let i = 0; i < 3; ++i, offset += 4 ) view.setInt32( offset, i, true );
    }
    return bytes.buffer;
}


function fromFloat16Bits( bits )
{
    const sign = ( bits & 0x8000 ) ? -1 : 1;
    const exp  = ( bits >>> 10 ) & 0x1F;
    const mant = bits & 0x3FF;
    if ( exp === 0 ) return sign * mant * Math.pow( 2, -24 );
    if ( exp === 0x1F ) return mant ? NaN : sign * Infinity;
    return sign * ( 1 + mant / 1024 ) * Math.pow( 2, exp - 15 );
}


function decodeSplat( data, index )
{
    const words = data.splats;
    const base  = index * SPLAT_WORDS;
    const f32   = new Float32Array( words.buffer );
    const half  = ( word, hi ) => fromFloat16Bits( ( words[base + word] >>> ( hi ? 16 : 0 ) ) & 0xFFFF );

    const bits = words[base + 5];
    const largest = bits >>> 30;
    const q = [ 0, 0, 0, 0 ];
    let shift = 20, sum = 0;
    for ( let i = 0; i < 4; ++i ) {
        if ( i === largest ) continue;
        q[i] = ( ( ( bits >>> shift ) & 1023 ) / 1023 * 2 - 1 ) / Math.SQRT2;
        sum += q[i] * q[i];
        shift -= 10;
    }
    q[largest] = Math.sqrt( Math.max( 0, 1 - sum ) );

    return {
        position: [ f32[base], f32[base + 1], f32[base + 2] ],
        scale:    [ half( 3, false ), half( 3, true ), half( 4, false ) ],
        alpha:    half( 4, true ),
        rotation: q,
        color:    [ half( 6, false ), half( 6, true ), half( 7, false ) ],
    };
}


function decodeSh( data, index, k, channel )
{
    const words_per_splat = shWordsPerSplat( data.sh_degree );
    const bytes = new Uint8Array( data.sh.buffer );
    return ( bytes[index * words_per_splat * 4 + k * 3 + channel] - 128 ) / 128;
}


/** 位置が `position` の splat の番号 (チャンク分割で並びが変わるので位置で探す) */
function indexAt( data, position )
{
    const f32 = new Float32Array( data.splats.buffer );
    for ( let i = 0; i < data.count; ++i ) {
        const b = i * SPLAT_WORDS;
        if ( f32[b] === position[0] && f32[b + 1] === position[1] && f32[b + 2] === position[2] ) return i;
    }
    throw new Error( `no splat at ${position}` );
}


function normalized( q )
{
    const n = Math.hypot( ...q );
    return q.map( v => v / n );
}


/**
 * 内部表現は成分を 10 bit に量子化するので、成分の誤差は 1/1023/√2 ≈ 7e-4 以下、内積は 1 − 1e-6 程度になる。
 * 量子化より大きなずれ (成分の取り違えなど) は内積が 0.9999 を下回る。
 */
function expectRotation( actual, expected, min_dot = 0.9999 )
{
    // q と −q は同じ回転
    const dot = Math.abs( actual.reduce( ( s, v, i ) => s + v * expected[i], 0 ) );
    expect( dot ).toBeGreaterThan( min_dot );
}


const VERTEX_A = {
    x: 1.5, y: -2, z: 3,
    f_dc_0: 0.5, f_dc_1: -1, f_dc_2: 2,
    opacity: 0,
    scale_0: Math.log( 0.25 ), scale_1: Math.log( 0.5 ), scale_2: Math.log( 2 ),
    // (w, x, y, z)。正規化していない
    rot_0: 2, rot_1: 0, rot_2: 0, rot_3: 0,
};

const POSITION_A = [ 1.5, -2, 3 ];
const POSITION_B = [ -4, 0.25, 0.5 ];

const VERTEX_B = {
    x: -4, y: 0.25, z: 0.5,
    opacity: 2,
    scale_0: Math.log( 4 ), scale_1: Math.log( 0.125 ), scale_2: Math.log( 1.5 ),
    rot_0: 0.3, rot_1: 0.5, rot_2: -0.7, rot_3: 0.4,
};


describe( "splat loader (PLY)", () => {

    describe( "with two splats of SH degree 1", () => {

        let response, a, b;

        beforeAll( async () => {
            // SH 1 次: f_rest は成分ごとに 3 個ずつ (r の 3 個、g の 3 個、b の 3 個)
            const rest = {};
            for ( let c = 0; c < 3; ++c ) {
                for ( let k = 0; k < 3; ++k ) rest[`f_rest_${c * 3 + k}`] = ( c * 3 + k + 1 ) / 16;
            }
            const buffer = makePly( [ { ...VERTEX_A, ...rest }, VERTEX_B ], 9 );
            response = await postToSplatWorker( { id: 7, format: "ply", buffer, max_sh_degree: 3 } );
            a = indexAt( response.data, POSITION_A );
            b = indexAt( response.data, POSITION_B );
        } );

        test( "answers the request with its id", () => {
            expect( response.id ).toBe( 7 );
            expect( response.ok ).toBe( true );
        } );

        test( "reports the count, SH degree and antialiasing", () => {
            const { count, sh_degree, antialiased } = response.data;
            expect( { count, sh_degree, antialiased } ).toEqual( { count: 2, sh_degree: 1, antialiased: false } );
        } );

        test( "bounds the positions", () => {
            expect( response.data.bounds_min ).toEqual( [ -4, -2, 0.5 ] );
            expect( response.data.bounds_max ).toEqual( [ 1.5, 0.25, 3 ] );
        } );

        test( "keeps the positions", () => {
            expect( [ a, b ].sort() ).toEqual( [ 0, 1 ] );
        } );

        test( "takes the exponential of the log scales", () => {
            expect( decodeSplat( response.data, a ).scale ).toEqual( [ 0.25, 0.5, 2 ] );
            expect( decodeSplat( response.data, b ).scale ).toEqual( [ 4, 0.125, 1.5 ] );
        } );

        test( "passes the opacity through the sigmoid", () => {
            expect( decodeSplat( response.data, a ).alpha ).toBe( 0.5 );
            expect( decodeSplat( response.data, b ).alpha ).toBeCloseTo( 1 / ( 1 + Math.exp( -2 ) ), DIGITS_FLOAT16 );
        } );

        test( "normalizes the rotation", () => {
            expectRotation( decodeSplat( response.data, a ).rotation, [ 0, 0, 0, 1 ] );
        } );

        test( "reorders the rotation from (w, x, y, z) to (x, y, z, w)", () => {
            expectRotation( decodeSplat( response.data, b ).rotation, normalized( [ 0.5, -0.7, 0.4, 0.3 ] ) );
        } );

        test( "turns the DC coefficients into colors", () => {
            const color = decodeSplat( response.data, a ).color;
            [ 0.5, -1, 2 ].forEach( ( dc, k ) => expect( color[k] ).toBeCloseTo( 0.5 + SH_C0 * dc, DIGITS_FLOAT16 ) );
        } );

        test( "puts the SH coefficients index-major and channel-minor", () => {
            for ( let c = 0; c < 3; ++c ) {
                for ( let k = 0; k < 3; ++k ) {
                    expect( decodeSh( response.data, a, k, c ) ).toBeCloseTo( ( c * 3 + k + 1 ) / 16, DIGITS_SH_UNORM8 );
                }
            }
        } );

        test( "gives zeros to a splat whose coefficients are zero", () => {
            expect( decodeSh( response.data, b, 2, 2 ) ).toBe( 0 );
        } );

    } );

    test( "keeps only the coefficients up to max_sh_degree", async () => {
        // SH 3 次: f_rest は成分ごとに 15 個ずつ
        const rest = {};
        for ( let c = 0; c < 3; ++c ) {
            for ( let k = 0; k < 15; ++k ) rest[`f_rest_${c * 15 + k}`] = ( c * 15 + k + 1 ) / 64;
        }
        const buffer = makePly( [ { ...VERTEX_A, ...rest } ], 45 );
        const response = await postToSplatWorker( { id: 1, format: "ply", buffer, max_sh_degree: 1 } );
        expect( response.data.sh_degree ).toBe( 1 );
        for ( let c = 0; c < 3; ++c ) {
            for ( let k = 0; k < 3; ++k ) {
                expect( decodeSh( response.data, 0, k, c ) ).toBeCloseTo( ( c * 15 + k + 1 ) / 64, DIGITS_SH_UNORM8 );
            }
        }
    } );

    test( "drops SH coefficients above max_sh_degree", async () => {
        const buffer = makePly( [ VERTEX_A ], 45 );
        const response = await postToSplatWorker( { id: 1, format: "ply", buffer, max_sh_degree: 0 } );
        expect( response.ok ).toBe( true );
        expect( response.data.sh_degree ).toBe( 0 );
        expect( response.data.sh ).toBeNull();
    } );

    test( "reads data that does not start on a 4-byte boundary", async () => {
        const buffer = makePly( [ VERTEX_A, VERTEX_B ], 0, "x" );
        expect( buffer.byteLength % 4 ).not.toBe( 0 );
        const response = await postToSplatWorker( { id: 1, format: "ply", buffer, max_sh_degree: 3 } );
        expect( response.ok ).toBe( true );
        expect( decodeSplat( response.data, indexAt( response.data, POSITION_B ) ).alpha ).toBeCloseTo( 1 / ( 1 + Math.exp( -2 ) ), DIGITS_FLOAT16 );
    } );

    test( "reads a vertex that has uchar properties", async () => {
        const buffer = makeMixedPly( [ { ...VERTEX_A, red: 200 }, { ...VERTEX_B, red: 7 } ], [ "red" ], null );
        const response = await postToSplatWorker( { id: 1, format: "ply", buffer, max_sh_degree: 3 } );
        expect( response.ok ).toBe( true );
        expect( decodeSplat( response.data, indexAt( response.data, POSITION_B ) ).scale ).toEqual( [ 4, 0.125, 1.5 ] );
    } );

    test( "skips the elements before the vertex", async () => {
        const buffer = makeMixedPly( [ VERTEX_A, VERTEX_B ], [], { name: "camera", count: 3 } );
        const response = await postToSplatWorker( { id: 1, format: "ply", buffer, max_sh_degree: 3 } );
        expect( response.ok ).toBe( true );
        expect( decodeSplat( response.data, indexAt( response.data, POSITION_A ) ).scale ).toEqual( [ 0.25, 0.5, 2 ] );
    } );

    test( "reads a PLY whose element after the vertex has a list property", async () => {
        const buffer = makeMixedPly( [ VERTEX_A, VERTEX_B ], [], null, "face" );
        const response = await postToSplatWorker( { id: 1, format: "ply", buffer, max_sh_degree: 3 } );
        expect( response.ok ).toBe( true );
        expect( decodeSplat( response.data, indexAt( response.data, POSITION_B ) ).scale ).toEqual( [ 4, 0.125, 1.5 ] );
    } );

    test.each( [
        [ "before the vertex", "element camera 1\nproperty list uchar float v\nelement vertex 1\nproperty float x\n" ],
        [ "in the vertex",     "element vertex 1\nproperty float x\nproperty list uchar float v\n" ],
    ] )( "reports a list property %s as unsupported", async ( _, elements ) => {
        const header = `ply\nformat binary_little_endian 1.0\n${elements}end_header\n`;
        const buffer = new TextEncoder().encode( header + "\0".repeat( 16 ) ).buffer;
        const response = await postToSplatWorker( { id: 3, format: "ply", buffer, max_sh_degree: 3 } );
        expect( response.ok ).toBe( false );
        expect( response.error ).toMatchObject( { code: "unsupported_feature", message: expect.stringMatching( /list property/ ) } );
    } );

    test( "maps an infinite or NaN opacity to 1 or 0", async () => {
        const buffer = makePly( [ { ...VERTEX_A, opacity: Infinity }, { ...VERTEX_B, opacity: NaN } ], 0 );
        const response = await postToSplatWorker( { id: 1, format: "ply", buffer, max_sh_degree: 3 } );
        expect( decodeSplat( response.data, indexAt( response.data, POSITION_A ) ).alpha ).toBe( 1 );
        expect( decodeSplat( response.data, indexAt( response.data, POSITION_B ) ).alpha ).toBe( 0 );
    } );

    test( "takes a zero rotation for the identity", async () => {
        const buffer = makePly( [ { ...VERTEX_A, rot_0: 0 } ], 0 );
        const response = await postToSplatWorker( { id: 1, format: "ply", buffer, max_sh_degree: 3 } );
        expectRotation( decodeSplat( response.data, 0 ).rotation, [ 0, 0, 0, 1 ] );
    } );

    test( "saturates SH coefficients outside the u8 range", async () => {
        // f_rest_0 は r の係数 0、f_rest_4 は g の係数 1
        const buffer = makePly( [ { ...VERTEX_A, f_rest_0: 3, f_rest_4: -3 } ], 9 );
        const response = await postToSplatWorker( { id: 1, format: "ply", buffer, max_sh_degree: 3 } );
        expect( decodeSh( response.data, 0, 0, 0 ) ).toBe( 127 / 128 );
        expect( decodeSh( response.data, 0, 1, 1 ) ).toBe( -1 );
    } );

    test( "gives a PLY without vertices zero bounds", async () => {
        const response = await postToSplatWorker( { id: 1, format: "ply", buffer: makePly( [], 0 ), max_sh_degree: 3 } );
        expect( response.ok ).toBe( true );
        expect( response.data.count ).toBe( 0 );
        expect( response.data.bounds_min ).toEqual( [ 0, 0, 0 ] );
        expect( response.data.bounds_max ).toEqual( [ 0, 0, 0 ] );
    } );

    test( "reads a header whose lines end with CRLF", async () => {
        const buffer = makePly( [ VERTEX_A, VERTEX_B ], 0, "", "\r\n" );
        const response = await postToSplatWorker( { id: 3, format: "ply", buffer, max_sh_degree: 3 } );
        expect( response.ok ).toBe( true );
        expect( response.data.count ).toBe( 2 );
        expect( decodeSplat( response.data, indexAt( response.data, POSITION_A ) ).alpha ).toBe( 0.5 );
    } );

    test( "reports a file that is not a 3D Gaussian Splatting PLY", async () => {
        const header = "ply\nformat binary_little_endian 1.0\nelement vertex 1\nproperty float x\nend_header\n";
        const buffer = new TextEncoder().encode( header + "\0\0\0\0" ).buffer;
        const response = await postToSplatWorker( { id: 3, format: "ply", buffer, max_sh_degree: 3 } );
        expect( response.ok ).toBe( false );
        expect( response.error ).toMatchObject( { code: "unsupported_format", message: expect.stringMatching( /no 'y' property/ ) } );
    } );

    test( "reports an ASCII PLY as unsupported", async () => {
        const buffer = new TextEncoder().encode( "ply\nformat ascii 1.0\nelement vertex 0\nend_header\n" ).buffer;
        const response = await postToSplatWorker( { id: 3, format: "ply", buffer, max_sh_degree: 3 } );
        expect( response.ok ).toBe( false );
        expect( response.error ).toMatchObject( { code: "unsupported_format", message: expect.stringMatching( /ascii/ ) } );
    } );

    test( "reports an f_rest count that is not a SH degree", async () => {
        const buffer = makePly( [ VERTEX_A ], 10 );
        const response = await postToSplatWorker( { id: 3, format: "ply", buffer, max_sh_degree: 3 } );
        expect( response.ok ).toBe( false );
        expect( response.error ).toMatchObject( { code: "parse_error", message: expect.stringMatching( /10 f_rest/ ) } );
    } );

    test.each( [ "abc", "-1", "1.5" ] )( "reports an element count of '%s' as invalid", async ( count ) => {
        const header = `ply\nformat binary_little_endian 1.0\nelement vertex ${count}\nproperty float x\nend_header\n`;
        const buffer = new TextEncoder().encode( header ).buffer;
        const response = await postToSplatWorker( { id: 3, format: "ply", buffer, max_sh_degree: 3 } );
        expect( response.ok ).toBe( false );
        expect( response.error ).toMatchObject( { code: "parse_error", message: expect.stringMatching( /invalid count/ ) } );
    } );

} );

describe( "splat loader (chunks)", () => {

    // 1 チャンクの上限
    const CAPACITY = 16384;

    // CAPACITY を超えるので 2 回割られて 4 チャンクになる
    const COUNT = 40000;

    function randomVertices( n )
    {
        let seed = 12345;
        const random = () => ( seed = ( seed * 1103515245 + 12345 ) % 2147483648 ) / 2147483648;
        const vertices = [];
        for ( let i = 0; i < n; ++i ) {
            vertices.push( {
                x: random() * 100, y: random() * 10, z: random() * 50,
                opacity: random() * 8 - 4,
                scale_0: Math.log( 0.01 + random() ), scale_1: Math.log( 0.01 + random() ), scale_2: Math.log( 0.01 + random() ),
                rot_0: 1,
            } );
        }
        return vertices;
    }

    let data, starts, chunks;
    const boxOf = c => data.chunk_bounds.subarray( c * 6, c * 6 + 6 );

    beforeAll( async () => {
        const response = await postToSplatWorker( { id: 1, format: "ply", buffer: makePly( randomVertices( COUNT ), 0 ), max_sh_degree: 3 } );
        data = response.data;
        starts = Array.from( data.chunk_starts );
        chunks = starts.length - 1;
    } );

    test( "keeps every splat", () => {
        expect( data.count ).toBe( COUNT );
    } );

    test( "covers all the splats with the chunk starts", () => {
        expect( [ starts[0], starts[chunks] ] ).toEqual( [ 0, COUNT ] );
    } );

    test( "gives each chunk a range", () => {
        expect( data.chunk_bounds.length ).toBe( chunks * 6 );
    } );

    test( "keeps each chunk between one splat and the capacity", () => {
        const sizes = starts.slice( 1 ).map( ( end, c ) => end - starts[c] );
        expect( Math.min( ...sizes ) ).toBeGreaterThan( 0 );
        expect( Math.max( ...sizes ) ).toBeLessThanOrEqual( CAPACITY );
    } );

    test( "puts each splat with its 3-sigma extent inside the range of its chunk", () => {
        let outside = 0;
        for ( let c = 0; c < chunks; ++c ) {
            const box = boxOf( c );
            for ( let i = starts[c]; i < starts[c + 1]; ++i ) {
                const { position: p, scale } = decodeSplat( data, i );
                const r = 3 * Math.max( ...scale );
                if ( [ 0, 1, 2 ].some( k => p[k] - r < box[k] || p[k] + r > box[k + 3] ) ) ++outside;
            }
        }
        expect( outside ).toBe( 0 );
    } );

    test( "orders each chunk by priority", () => {
        let unordered = 0;
        for ( let c = 0; c < chunks; ++c ) {
            let previous = Infinity;
            for ( let i = starts[c]; i < starts[c + 1]; ++i ) {
                // 不透明度 × 表面積の目安が大きい順 (f16 に丸めた値で比べるので少しの誤差を許す)
                const s = decodeSplat( data, i );
                const [ sx, sy, sz ] = s.scale;
                const priority = s.alpha * ( sx * sy + sy * sz + sz * sx );
                if ( priority > previous * 1.001 + 1e-30 ) ++unordered;
                previous = priority;
            }
        }
        expect( unordered ).toBe( 0 );
    } );

    test( "splits the splats into four chunks", () => {
        expect( chunks ).toBe( 4 );
    } );

    test( "splits along the longest axis (x) first", () => {
        // 前半の 2 チャンクと後半の 2 チャンクは、splat の中心の x が重ならない
        const xs = ( first, end ) => {
            const result = [];
            for ( let i = starts[first]; i < starts[end]; ++i ) result.push( decodeSplat( data, i ).position[0] );
            return result;
        };
        expect( Math.max( ...xs( 0, 2 ) ) ).toBeLessThanOrEqual( Math.min( ...xs( 2, 4 ) ) );
    } );

    test( "gives a single splat a range of its 3-sigma extent", async () => {
        // VERTEX_A の大きさは (0.25, 0.5, 2) なので、中心 (1.5, -2, 3) から 3 × 2 = 6 ずつ広げる
        const response = await postToSplatWorker( { id: 2, format: "ply", buffer: makePly( [ VERTEX_A ], 0 ), max_sh_degree: 3 } );
        expect( Array.from( response.data.chunk_bounds ) ).toEqual( [ -4.5, -8, -3, 7.5, 4, 9 ] );
    } );

    test( "leaves a splat whose scale overflows a half float out of the range", async () => {
        // e^12 は f16 の最大 65504 を超えて ∞ になる
        const buffer = makePly( [ VERTEX_A, { ...VERTEX_B, scale_0: 12 } ], 0 );
        const response = await postToSplatWorker( { id: 2, format: "ply", buffer, max_sh_degree: 3 } );
        expect( Array.from( response.data.chunk_bounds ) ).toEqual( [ -4.5, -8, -3, 7.5, 4, 9 ] );
    } );

    test( "puts a splat whose scale overflows a half float last in its chunk", async () => {
        const buffer = makePly( [ { ...VERTEX_B, scale_0: 12 }, VERTEX_A ], 0 );
        const response = await postToSplatWorker( { id: 2, format: "ply", buffer, max_sh_degree: 3 } );
        expect( Array.from( decodeSplat( response.data, 0 ).position ) ).toEqual( POSITION_A );
    } );

    test( "leaves the range empty when no splat of the chunk is finite", async () => {
        const buffer = makePly( [ { ...VERTEX_A, scale_0: 12 } ], 0 );
        const response = await postToSplatWorker( { id: 2, format: "ply", buffer, max_sh_degree: 3 } );
        expect( Array.from( response.data.chunk_bounds ) ).toEqual( [ Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity ] );
    } );

} );


const COMPONENT_TYPES = {
    5120: { size: 1, set: "setInt8" },
    5121: { size: 1, set: "setUint8" },
    5122: { size: 2, set: "setInt16" },
    5123: { size: 2, set: "setUint16" },
    5126: { size: 4, set: "setFloat32" },
};

const TYPE_COMPONENTS = { SCALAR: 1, VEC3: 3, VEC4: 4 };


/**
 * KHR_gaussian_splatting の glb を作る
 *
 * @param attributes - 属性名 (POSITION など) → { type, componentType, normalized, values (要素ごとの成分を平らに並べたもの), stride }
 * @param option     - nodes (省略するとメッシュを持つノード 1 つ)、gltf (JSON に足す項目)、primitive (primitive に足す項目)、
 *                      extension (KHR_gaussian_splatting に足す項目)
 */
function makeGlb( attributes, option = {} )
{
    const accessors = [];
    const views = [];
    const parts = [];
    let offset = 0;
    const gltf_attributes = {};
    for ( const [ semantic, a ] of Object.entries( attributes ) ) {
        const { size, set } = COMPONENT_TYPES[a.componentType];
        const n = TYPE_COMPONENTS[a.type];
        const count = a.values.length / n;
        const stride = a.stride ?? size * n;
        const bytes = new Uint8Array( ( stride * count + 3 ) & ~3 );
        const view = new DataView( bytes.buffer );
        for ( let i = 0; i < count; ++i ) {
            for ( let c = 0; c < n; ++c ) view[set]( i * stride + c * size, a.values[i * n + c], true );
        }
        views.push( { buffer: 0, byteOffset: offset, byteLength: bytes.length, ...( a.stride !== undefined ? { byteStride: a.stride } : {} ) } );
        accessors.push( { bufferView: views.length - 1, componentType: a.componentType, normalized: a.normalized ?? false, count, type: a.type } );
        gltf_attributes[semantic] = accessors.length - 1;
        parts.push( bytes );
        offset += bytes.length;
    }

    const gltf = {
        asset: { version: "2.0" },
        extensionsUsed: [ "KHR_gaussian_splatting" ],
        scene: 0,
        scenes: [ { nodes: [ 0 ] } ],
        nodes: option.nodes ?? [ { mesh: 0 } ],
        meshes: [ { primitives: [ {
            attributes: gltf_attributes,
            mode: 0,
            extensions: { KHR_gaussian_splatting: { kernel: "ellipse", colorSpace: "srgb_rec709_display", ...option.extension } },
            ...option.primitive,
        } ] } ],
        accessors,
        bufferViews: views,
        buffers: [ { byteLength: offset } ],
        ...option.gltf,
    };

    let json = new TextEncoder().encode( JSON.stringify( gltf ) );
    const json_length = ( json.length + 3 ) & ~3;
    const total = 12 + 8 + json_length + 8 + offset;
    const out = new Uint8Array( total );
    const view = new DataView( out.buffer );
    view.setUint32( 0, 0x46546C67, true );
    view.setUint32( 4, 2, true );
    view.setUint32( 8, total, true );
    view.setUint32( 12, json_length, true );
    view.setUint32( 16, 0x4E4F534A, true );
    out.fill( 0x20, 20, 20 + json_length );
    out.set( json, 20 );
    let at = 20 + json_length;
    view.setUint32( at, offset, true );
    view.setUint32( at + 4, 0x004E4942, true );
    at += 8;
    for ( const part of parts ) {
        out.set( part, at );
        at += part.length;
    }
    return out.buffer;
}


/** splat 2 個の float の属性 */
const GLB_SPLATS = {
    "POSITION":                                  { type: "VEC3",   componentType: 5126, values: [ 1.5, -2, 3,   -4, 0, 0.5 ] },
    "KHR_gaussian_splatting:ROTATION":           { type: "VEC4",   componentType: 5126, values: [ 0, 0, 0, 1,   0.5, -0.5, 0.5, 0.5 ] },
    "KHR_gaussian_splatting:SCALE":              { type: "VEC3",   componentType: 5126, values: [ 0.25, 0.5, 2,   1, 1, 1 ] },
    "KHR_gaussian_splatting:OPACITY":            { type: "SCALAR", componentType: 5126, values: [ 0.5, 1 ] },
    "KHR_gaussian_splatting:SH_DEGREE_0_COEF_0": { type: "VEC3",   componentType: 5126, values: [ 0.5, -1, 2,   0, 0, 0 ] },
};


/** SH 1 次の係数。COEF_n の成分 c は (n × 3 + c + 1) / 16 */
const GLB_SH1 = Object.fromEntries( [ 0, 1, 2 ].map( n => [
    `KHR_gaussian_splatting:SH_DEGREE_1_COEF_${n}`,
    { type: "VEC3", componentType: 5126, values: [ 0, 1, 2 ].map( c => ( n * 3 + c + 1 ) / 16 ).concat( [ 0, 0, 0 ] ) },
] ) );


/** glTF の座標系 → 元データの座標系 (y と z の符号を反転) を、列優先の行列 m の左から掛ける */
function gltfToFile( m )
{
    return m.map( ( v, i ) => ( i % 4 === 1 || i % 4 === 2 ) ? -v : v );
}


describe( "splat loader (glb)", () => {

    test( "reads the KHR_gaussian_splatting attributes", async () => {
        const buffer = makeGlb( { ...GLB_SPLATS, ...GLB_SH1 } );
        const response = await postToSplatWorker( { id: 5, format: "glb", buffer, max_sh_degree: 3 } );

        expect( response.ok ).toBe( true );
        const data = response.data;
        expect( data.count ).toBe( 2 );
        expect( data.sh_degree ).toBe( 1 );
        expect( data.antialiased ).toBe( false );
        expect( data.linear_color ).toBe( false );
        expect( data.bounds_min ).toEqual( [ -4, -2, 0.5 ] );
        expect( Array.from( data.transform ) ).toEqual( gltfToFile( [ 1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  0, 0, 0, 1 ] ) );

        const ia = indexAt( data, [ 1.5, -2, 3 ] );
        const a = decodeSplat( data, ia );
        // 大きさと不透明度は線形のまま
        expect( a.scale ).toEqual( [ 0.25, 0.5, 2 ] );
        expect( a.alpha ).toBe( 0.5 );
        expectRotation( a.rotation, [ 0, 0, 0, 1 ] );
        expect( a.color[0] ).toBeCloseTo( 0.5 + SH_C0 * 0.5, DIGITS_FLOAT16 );
        expect( a.color[1] ).toBeCloseTo( 0.5 - SH_C0, DIGITS_FLOAT16 );
        for ( let n = 0; n < 3; ++n ) {
            for ( let c = 0; c < 3; ++c ) expect( decodeSh( data, ia, n, c ) ).toBeCloseTo( ( n * 3 + c + 1 ) / 16, DIGITS_SH_UNORM8 );
        }

        // glTF の回転は (x, y, z, w)
        expectRotation( decodeSplat( data, indexAt( data, [ -4, 0, 0.5 ] ) ).rotation, [ 0.5, -0.5, 0.5, 0.5 ] );
    } );

    test( "reads normalized integer attributes from an interleaved view", async () => {
        const buffer = makeGlb( {
            ...GLB_SPLATS,
            "KHR_gaussian_splatting:ROTATION": { type: "VEC4", componentType: 5122, normalized: true, stride: 12,
                                                 values: [ 0, 0, 0, 32767,   16384, -16384, 16384, 16384 ] },
            "KHR_gaussian_splatting:OPACITY":  { type: "SCALAR", componentType: 5121, normalized: true, stride: 4, values: [ 255, 51 ] },
            "KHR_gaussian_splatting:SCALE":    { type: "VEC3", componentType: 5121, values: [ 1, 2, 3,   4, 5, 6 ] },
        } );
        const response = await postToSplatWorker( { id: 1, format: "glb", buffer, max_sh_degree: 3 } );
        expect( response.ok ).toBe( true );
        const b = decodeSplat( response.data, indexAt( response.data, [ -4, 0, 0.5 ] ) );
        expectRotation( b.rotation, [ 0.5, -0.5, 0.5, 0.5 ] );
        expect( b.alpha ).toBeCloseTo( 0.2, DIGITS_FLOAT16 );
        // 正規化しない整数はそのままの値
        expect( b.scale ).toEqual( [ 4, 5, 6 ] );
    } );

    test( "puts the node transforms into the data transform", async () => {
        const nodes = [
            { translation: [ 10, 20, 30 ], children: [ 1 ] },
            // z 軸まわりに 90°、2 倍
            { rotation: [ 0, 0, Math.SQRT1_2, Math.SQRT1_2 ], scale: [ 2, 2, 2 ], mesh: 0 },
        ];
        const response = await postToSplatWorker( { id: 1, format: "glb", buffer: makeGlb( GLB_SPLATS, { nodes } ), max_sh_degree: 3 } );
        expect( response.ok ).toBe( true );
        const expected = gltfToFile( [ 0, 2, 0, 0,   -2, 0, 0, 0,   0, 0, 2, 0,   10, 20, 30, 1 ] );
        Array.from( response.data.transform ).forEach( ( v, i ) => expect( v ).toBeCloseTo( expected[i], DIGITS_MATRIX ) );
        // 位置はノードの変換を掛ける前のまま
        expect( response.data.bounds_max ).toEqual( [ 1.5, 0, 3 ] );
    } );

    test( "marks linear colors", async () => {
        const buffer = makeGlb( GLB_SPLATS, { extension: { colorSpace: "lin_rec709_display" } } );
        const response = await postToSplatWorker( { id: 1, format: "glb", buffer, max_sh_degree: 3 } );
        expect( response.data.linear_color ).toBe( true );
    } );

    test( "keeps the copyright of the asset", async () => {
        const buffer = makeGlb( GLB_SPLATS, { gltf: { asset: { version: "2.0", copyright: "Example Survey" } } } );
        const response = await postToSplatWorker( { id: 1, format: "glb", buffer, max_sh_degree: 3 } );
        expect( response.data.copyright ).toBe( "Example Survey" );
    } );

    test( "sets the copyright to null when the asset has none", async () => {
        const response = await postToSplatWorker( { id: 1, format: "glb", buffer: makeGlb( GLB_SPLATS ), max_sh_degree: 3 } );
        expect( response.data.copyright ).toBeNull();
    } );

    test( "drops SH coefficients above max_sh_degree", async () => {
        const buffer = makeGlb( { ...GLB_SPLATS, ...GLB_SH1 } );
        const response = await postToSplatWorker( { id: 1, format: "glb", buffer, max_sh_degree: 0 } );
        expect( response.data.sh_degree ).toBe( 0 );
        expect( response.data.sh ).toBeNull();
    } );

    test( "keeps the SH coefficients of a primitive when another primitive has a lower degree", async () => {
        const OTHER_POSITION = { type: "VEC3", componentType: 5126, values: [ 10, 0, 0,   20, 0, 0 ] };
        // 属性の accessor は makeGlb に渡した順の番号になる。SH 1 次の 3 つが 5〜7、OTHER_POSITION が 8
        const extensions = { KHR_gaussian_splatting: { kernel: "ellipse", colorSpace: "srgb_rec709_display" } };
        const common = {
            "KHR_gaussian_splatting:ROTATION": 1, "KHR_gaussian_splatting:SCALE": 2,
            "KHR_gaussian_splatting:OPACITY": 3, "KHR_gaussian_splatting:SH_DEGREE_0_COEF_0": 4,
        };
        const meshes = [ { primitives: [
            { mode: 0, extensions, attributes: { POSITION: 0, ...common, "KHR_gaussian_splatting:SH_DEGREE_1_COEF_0": 5,
                                                 "KHR_gaussian_splatting:SH_DEGREE_1_COEF_1": 6, "KHR_gaussian_splatting:SH_DEGREE_1_COEF_2": 7 } },
            { mode: 0, extensions, attributes: { POSITION: 8, ...common } },
        ] } ];
        const buffer = makeGlb( { ...GLB_SPLATS, ...GLB_SH1, OTHER_POSITION }, { gltf: { meshes } } );
        const response = await postToSplatWorker( { id: 1, format: "glb", buffer, max_sh_degree: 3 } );

        expect( response.ok ).toBe( true );
        const data = response.data;
        expect( data.count ).toBe( 4 );
        expect( data.sh_degree ).toBe( 1 );
        const with_sh = indexAt( data, [ 1.5, -2, 3 ] );
        const without_sh = indexAt( data, [ 10, 0, 0 ] );
        for ( let n = 0; n < 3; ++n ) {
            for ( let c = 0; c < 3; ++c ) {
                expect( decodeSh( data, with_sh, n, c ) ).toBeCloseTo( ( n * 3 + c + 1 ) / 16, DIGITS_SH_UNORM8 );
                expect( decodeSh( data, without_sh, n, c ) ).toBe( 0 );
            }
        }
    } );

    test( "reports a required extension it cannot read", async () => {
        const buffer = makeGlb( GLB_SPLATS, { gltf: { extensionsRequired: [ "KHR_gaussian_splatting", "EXT_meshopt_compression" ] } } );
        const response = await postToSplatWorker( { id: 1, format: "glb", buffer, max_sh_degree: 3 } );
        expect( response.ok ).toBe( false );
        expect( response.error ).toMatchObject( { code: "unsupported_extension", feature: "EXT_meshopt_compression" } );
    } );

    test( "reports splat primitives under nodes with different transforms", async () => {
        const nodes = [ { mesh: 0 }, { mesh: 0, translation: [ 1, 0, 0 ] } ];
        const buffer = makeGlb( GLB_SPLATS, { nodes, gltf: { scenes: [ { nodes: [ 0, 1 ] } ] } } );
        const response = await postToSplatWorker( { id: 1, format: "glb", buffer, max_sh_degree: 3 } );
        expect( response.ok ).toBe( false );
        expect( response.error ).toMatchObject( { code: "unsupported_feature", message: expect.stringMatching( /different transforms/ ) } );
    } );

    test( "tells transforms apart by their scale even with a large translation", async () => {
        const nodes = [ { mesh: 0, translation: [ 1e6, 0, 0 ], scale: [ 0.001, 0.001, 0.001 ] },
                        { mesh: 0, translation: [ 1e6, 0, 0 ], scale: [ 0.0015, 0.0015, 0.0015 ] } ];
        const buffer = makeGlb( GLB_SPLATS, { nodes, gltf: { scenes: [ { nodes: [ 0, 1 ] } ] } } );
        const response = await postToSplatWorker( { id: 1, format: "glb", buffer, max_sh_degree: 3 } );
        expect( response.ok ).toBe( false );
        expect( response.error ).toMatchObject( { code: "unsupported_feature", message: expect.stringMatching( /different transforms/ ) } );
    } );

    test( "reports a splat primitive with indices", async () => {
        const buffer = makeGlb( GLB_SPLATS, { primitive: { indices: 0 } } );
        const response = await postToSplatWorker( { id: 1, format: "glb", buffer, max_sh_degree: 3 } );
        expect( response.ok ).toBe( false );
        expect( response.error ).toMatchObject( { code: "unsupported_feature", message: expect.stringMatching( /indices/ ) } );
    } );

    test( "reports nodes that do not form trees", async () => {
        const nodes = [ { mesh: 0, children: [ 1, 1 ] }, { children: [ 0 ] } ];
        const response = await postToSplatWorker( { id: 1, format: "glb", buffer: makeGlb( GLB_SPLATS, { nodes } ), max_sh_degree: 3 } );
        expect( response.ok ).toBe( false );
        expect( response.error ).toMatchObject( { code: "parse_error", message: expect.stringMatching( /node 0 is reached twice/ ) } );
    } );

    test( "reports a node matrix without 16 elements", async () => {
        const nodes = [ { mesh: 0, matrix: [ 1, 0, 0, 0,   0, 1, 0, 0,   0, 0, 1, 0 ] } ];
        const response = await postToSplatWorker( { id: 1, format: "glb", buffer: makeGlb( GLB_SPLATS, { nodes } ), max_sh_degree: 3 } );
        expect( response.ok ).toBe( false );
        expect( response.error ).toMatchObject( { code: "parse_error", message: expect.stringMatching( /12 elements/ ) } );
    } );

    test( "reports an unknown color space", async () => {
        const buffer = makeGlb( GLB_SPLATS, { extension: { colorSpace: "lin_rec709" } } );
        const response = await postToSplatWorker( { id: 1, format: "glb", buffer, max_sh_degree: 3 } );
        expect( response.ok ).toBe( false );
        expect( response.error ).toMatchObject( { code: "unsupported_feature", message: expect.stringMatching( /'lin_rec709'/ ) } );
    } );

    test( "reports a glb without splat primitives", async () => {
        const buffer = makeGlb( GLB_SPLATS, { nodes: [ {} ] } );
        const response = await postToSplatWorker( { id: 1, format: "glb", buffer, max_sh_degree: 3 } );
        expect( response.ok ).toBe( false );
        expect( response.error ).toMatchObject( { code: "unsupported_format", message: expect.stringMatching( /no KHR_gaussian_splatting primitive/ ) } );
    } );

} );


const SPZ_BYTES = fs.readFileSync( path.resolve( __dirname, "splat_loader_tests/tiny.spz" ) );

const SPZ_A = {
    position: [ 1.5, -2, 3 ], log_scale: [ -2, -1, 0.5 ], logit_alpha: 2, dc: [ 0.5, -1, 1.5 ], rotation: [ 0, 0, 0, 1 ],
    sh: [ 0.25, -0.5, 0.125,   0, 0.5, -0.25,   -0.125, 0, 0.75 ],
};

const SPZ_B = { position: [ -4, 0.25, 0.5 ], rotation: normalized( [ 0.5, -0.7, 0.4, 0.3 ] ) };

// SPZ の量子化の刻み: 位置は 1/4096、大きさは log で 1/16、不透明度は 1/255、色は DC 係数で 1/(0.15 × 255)
const SPZ_POSITION_ERROR  = 1 / 4096;
const SPZ_LOG_SCALE_ERROR = 1 / 32 + 1e-3;
const SPZ_ALPHA_ERROR     = 0.003;
const SPZ_COLOR_ERROR     = 0.006;
// SH は 8 bit で書いてあり、内部表現の u8 へ丸め直す
const SPZ_SH_ERROR        = 1 / 64;


/** 位置が `position` に最も近い splat の番号 (SPZ は位置を量子化するので完全には一致しない) */
function nearestIndex( data, position )
{
    let best = -1, best_d = Infinity;
    for ( let i = 0; i < data.count; ++i ) {
        const p = decodeSplat( data, i ).position;
        const d = Math.hypot( p[0] - position[0], p[1] - position[1], p[2] - position[2] );
        if ( d < best_d ) { best = i; best_d = d; }
    }
    expect( best_d ).toBeLessThan( SPZ_POSITION_ERROR );
    return best;
}


function expectNear( actual, expected, error )
{
    expect( Math.abs( actual - expected ) ).toBeLessThanOrEqual( error );
}


/**
 * SPZ を KHR_gaussian_splatting_compression_spz_2 で持つ glb (属性の accessor は bufferView を持たない)
 *
 * @param option - plain_primitive: 真なら、同じ accessor を圧縮せずに読む primitive を足す (bufferView が無いので値はすべて 0)
 */
function makeSpzGlb( spz_bytes, count, option = {} )
{
    const semantics = {
        "POSITION": "VEC3",
        "KHR_gaussian_splatting:ROTATION": "VEC4",
        "KHR_gaussian_splatting:SCALE": "VEC3",
        "KHR_gaussian_splatting:OPACITY": "SCALAR",
        "KHR_gaussian_splatting:SH_DEGREE_0_COEF_0": "VEC3",
        "KHR_gaussian_splatting:SH_DEGREE_1_COEF_0": "VEC3",
        "KHR_gaussian_splatting:SH_DEGREE_1_COEF_1": "VEC3",
        "KHR_gaussian_splatting:SH_DEGREE_1_COEF_2": "VEC3",
    };
    const names = Object.keys( semantics );
    const attributes = Object.fromEntries( names.map( ( name, i ) => [ name, i ] ) );
    const gltf = {
        asset: { version: "2.0" },
        extensionsUsed: [ "KHR_gaussian_splatting", "KHR_gaussian_splatting_compression_spz_2" ],
        extensionsRequired: [ "KHR_gaussian_splatting_compression_spz_2" ],
        scene: 0,
        scenes: [ { nodes: [ 0 ] } ],
        nodes: [ { mesh: 0 } ],
        meshes: [ { primitives: [ {
            attributes,
            mode: 0,
            extensions: { KHR_gaussian_splatting: {
                kernel: "ellipse",
                extensions: { KHR_gaussian_splatting_compression_spz_2: { bufferView: 0 } },
            } },
        } ].concat( option.plain_primitive ? [ { attributes, mode: 0, extensions: { KHR_gaussian_splatting: { kernel: "ellipse" } } } ] : [] ) } ],
        accessors: names.map( name => ( { componentType: 5126, count, type: semantics[name] } ) ),
        bufferViews: [ { buffer: 0, byteOffset: 0, byteLength: spz_bytes.length } ],
        buffers: [ { byteLength: ( spz_bytes.length + 3 ) & ~3 } ],
    };

    const json = new TextEncoder().encode( JSON.stringify( gltf ) );
    const json_length = ( json.length + 3 ) & ~3;
    const bin_length = ( spz_bytes.length + 3 ) & ~3;
    const total = 12 + 8 + json_length + 8 + bin_length;
    const out = new Uint8Array( total );
    const view = new DataView( out.buffer );
    view.setUint32( 0, 0x46546C67, true );
    view.setUint32( 4, 2, true );
    view.setUint32( 8, total, true );
    view.setUint32( 12, json_length, true );
    view.setUint32( 16, 0x4E4F534A, true );
    out.fill( 0x20, 20, 20 + json_length );
    out.set( json, 20 );
    view.setUint32( 20 + json_length, bin_length, true );
    view.setUint32( 24 + json_length, 0x004E4942, true );
    out.set( spz_bytes, 28 + json_length );
    return out.buffer;
}


function spzBuffer()
{
    return SPZ_BYTES.buffer.slice( SPZ_BYTES.byteOffset, SPZ_BYTES.byteOffset + SPZ_BYTES.length );
}


/**
 * wasm の中断 (メモリー不足など) を起こせる `WebAssembly`
 *
 * 本物の中断を起こすには GB 単位のメモリーが要るので、`armed` の間、`abort_on( args )` が真になる呼び出しで
 * Emscripten の abort と同じ `RuntimeError` を投げる。export の名前は縮められていて分からないので、引数で見分ける。
 *
 * @param abort_on - wasm の関数に渡す引数を受け取り、中断させるなら真を返す
 */
function abortingWebAssembly( abort_on )
{
    const result = { armed: false, instantiated: 0, web_assembly: Object.create( WebAssembly ) };
    result.web_assembly.instantiate = async ( binary, imports ) => {
        const { instance, module } = await WebAssembly.instantiate( binary, imports );
        ++result.instantiated;
        const exports = {};
        for ( const [ name, value ] of Object.entries( instance.exports ) ) {
            exports[name] = typeof value !== "function" ? value : ( ...args ) => {
                if ( result.armed && abort_on( args ) ) throw new WebAssembly.RuntimeError( "Aborted(OOM)" );
                return value( ...args );
            };
        }
        return { instance: { exports }, module };
    };
    return result;
}


describe( "splat loader (SPZ)", () => {

    describe( "with two splats of SH degree 1", () => {

        let data;

        beforeAll( async () => {
            const response = await postToSplatWorker( { id: 4, format: "spz", buffer: spzBuffer(), max_sh_degree: 3 } );
            expect( response.ok ).toBe( true );
            data = response.data;
        } );

        test( "reports the count, SH degree and antialiasing", () => {
            const { count, sh_degree, antialiased } = data;
            expect( { count, sh_degree, antialiased } ).toEqual( { count: 2, sh_degree: 1, antialiased: true } );
        } );

        test( "has no transform", () => {
            expect( data.transform ).toBeNull();
        } );

        test( "takes the exponential of the log scales", () => {
            const a = decodeSplat( data, nearestIndex( data, SPZ_A.position ) );
            a.scale.forEach( ( s, k ) => expectNear( Math.log( s ), SPZ_A.log_scale[k], SPZ_LOG_SCALE_ERROR ) );
        } );

        test( "passes the opacity through the sigmoid", () => {
            const a = decodeSplat( data, nearestIndex( data, SPZ_A.position ) );
            expectNear( a.alpha, 1 / ( 1 + Math.exp( -SPZ_A.logit_alpha ) ), SPZ_ALPHA_ERROR );
        } );

        test( "turns the DC coefficients into colors", () => {
            const a = decodeSplat( data, nearestIndex( data, SPZ_A.position ) );
            a.color.forEach( ( c, k ) => expectNear( c, 0.5 + SH_C0 * SPZ_A.dc[k], SPZ_COLOR_ERROR ) );
        } );

        // SPZ (v4) と内部表現で 2 回量子化するので、内積の下限を 0.999 に緩める
        test.each( [
            [ "A", SPZ_A ],
            [ "B", SPZ_B ],
        ] )( "keeps the rotation of splat %s", ( _label, splat ) => {
            expectRotation( decodeSplat( data, nearestIndex( data, splat.position ) ).rotation, splat.rotation, 0.999 );
        } );

        test( "puts the SH coefficients index-major and channel-minor", () => {
            const ia = nearestIndex( data, SPZ_A.position );
            for ( let k = 0; k < 3; ++k ) {
                for ( let c = 0; c < 3; ++c ) expectNear( decodeSh( data, ia, k, c ), SPZ_A.sh[k * 3 + c], SPZ_SH_ERROR );
            }
        } );

    } );

    test( "drops SH coefficients above max_sh_degree", async () => {
        const response = await postToSplatWorker( { id: 1, format: "spz", buffer: spzBuffer(), max_sh_degree: 0 } );
        expect( response.ok ).toBe( true );
        expect( response.data.sh_degree ).toBe( 0 );
        expect( response.data.sh ).toBeNull();
    } );

    test( "reports bytes that are not SPZ with the reason from the decoder", async () => {
        const log = jest.spyOn( console, "log" ).mockImplementation( () => {} );
        const buffer = new Uint8Array( 64 ).fill( 7 ).buffer;
        const response = await postToSplatWorker( { id: 1, format: "spz", buffer, max_sh_degree: 3 } );
        expect( response.ok ).toBe( false );
        expect( response.error.message ).toBe( "could not decode the SPZ data: loadSpzPacked: unrecognized format" );
        expect( log ).not.toHaveBeenCalled();
        log.mockRestore();
    } );

    test( "creates the SPZ decoder again after the wasm aborts, and reads the next data", async () => {
        const wasm = abortingWebAssembly( args => args[1] === SPZ_BYTES.length );
        const post = startSplatWorker( wasm.web_assembly );

        wasm.armed = true;
        const aborted = await post( { id: 1, format: "spz", buffer: spzBuffer(), max_sh_degree: 3 } );
        expect( aborted.ok ).toBe( false );
        expect( aborted.error.message ).toMatch( /Aborted/ );

        wasm.armed = false;
        const next = await post( { id: 2, format: "spz", buffer: spzBuffer(), max_sh_degree: 3 } );
        expect( next.ok ).toBe( true );
        expect( next.data.count ).toBe( 2 );
        expect( wasm.instantiated ).toBe( 2 );
    } );

    test( "keeps the SPZ decoder after data it cannot decode", async () => {
        const log = jest.spyOn( console, "log" ).mockImplementation( () => {} );
        const wasm = abortingWebAssembly( () => false );
        const post = startSplatWorker( wasm.web_assembly );

        const bad = await post( { id: 1, format: "spz", buffer: new Uint8Array( 64 ).fill( 7 ).buffer, max_sh_degree: 3 } );
        expect( bad.ok ).toBe( false );
        const next = await post( { id: 2, format: "spz", buffer: spzBuffer(), max_sh_degree: 3 } );
        expect( next.ok ).toBe( true );
        expect( wasm.instantiated ).toBe( 1 );
        log.mockRestore();
    } );

    // 拡張の規定どおり glTF の座標系 (x 左・y 上・z 前) で展開する。元データの座標系 (x 右・y 下・z 前) から見ると
    // z 軸まわりの 180° の回転なので、位置の x, y と、x, y について奇関数の SH 1 次の係数 0 (y) と 2 (x) の符号が反転する
    test( "reads KHR_gaussian_splatting_compression_spz_2 in the glTF frame", async () => {
        const response = await postToSplatWorker( { id: 1, format: "glb", buffer: makeSpzGlb( SPZ_BYTES, 2 ), max_sh_degree: 3 } );

        expect( response.ok ).toBe( true );
        const data = response.data;
        expect( data.sh_degree ).toBe( 1 );
        expect( data.antialiased ).toBe( true );
        expect( Array.from( data.transform ) ).toEqual( gltfToFile( [ 1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  0, 0, 0, 1 ] ) );

        const [ x, y, z ] = SPZ_A.position;
        const ia = nearestIndex( data, [ -x, -y, z ] );
        const a = decodeSplat( data, ia );
        a.color.forEach( ( c, k ) => expectNear( c, 0.5 + SH_C0 * SPZ_A.dc[k], SPZ_COLOR_ERROR ) );
        const flip = [ -1, 1, -1 ];
        for ( let k = 0; k < 3; ++k ) {
            for ( let c = 0; c < 3; ++c ) expectNear( decodeSh( data, ia, k, c ), flip[k] * SPZ_A.sh[k * 3 + c], SPZ_SH_ERROR );
        }

        const [ qx, qy, qz, qw ] = SPZ_B.rotation;
        const b = decodeSplat( data, nearestIndex( data, [ -SPZ_B.position[0], -SPZ_B.position[1], SPZ_B.position[2] ] ) );
        const turned = [ -qx, -qy, qz, qw ];
        expect( Math.abs( b.rotation.reduce( ( s, v, i ) => s + v * turned[i], 0 ) ) ).toBeGreaterThan( 0.999 );
    } );

    test( "reports SPZ data whose splat count differs from the accessors", async () => {
        const response = await postToSplatWorker( { id: 1, format: "glb", buffer: makeSpzGlb( SPZ_BYTES, 3 ), max_sh_degree: 3 } );
        expect( response.ok ).toBe( false );
        expect( response.error ).toMatchObject( { code: "parse_error", message: expect.stringMatching( /has 2 splats, but the accessors have 3/ ) } );
    } );

    test( "reports SPZ data and uncompressed attributes that differ in antialiasing", async () => {
        // tiny.spz は antialiased。accessor から読む primitive は antialiased でない
        const response = await postToSplatWorker( { id: 1, format: "glb", buffer: makeSpzGlb( SPZ_BYTES, 2, { plain_primitive: true } ), max_sh_degree: 3 } );
        expect( response.ok ).toBe( false );
        expect( response.error ).toMatchObject( { code: "unsupported_feature", message: expect.stringMatching( /differ in antialiasing/ ) } );
    } );

} );
