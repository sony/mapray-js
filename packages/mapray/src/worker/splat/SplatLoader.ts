import spz_factory from "../../wasm/spz.js";
import spz_wasm_base64 from "../../wasm/spz.wasm";
import { LogCode, MaprayError } from "../../MaprayError";
import { parseGlb } from "../../splat/GlbSplatParser";
import { parsePly } from "../../splat/PlyParser";
import { chunkSplats } from "../../splat/SplatChunks";
import { SplatPacker, SH_C0, MAX_SH_DEGREE, sigmoid, shCoefficientCount, type SplatData } from "../../splat/SplatData";
import type { SplatLoadRequest, SplatLoadResponse } from "../../splat/SplatWorkerProtocol";


/** spz の `SplatAttribute` と同じ値 */
const enum Attribute {
    POSITIONS = 0,
    ALPHAS    = 1,
    COLORS    = 2,
    SCALES    = 3,
    ROTATIONS = 4,
    SH        = 5,
}


/** spz の `CoordinateSystem` と同じ値 */
const enum CoordinateSystem {
    RDF = 6,
    LUF = 7,
}


/** `wasm/spz` の Emscripten モジュール */
interface SpzModule {
    HEAPU8:  Uint8Array;
    HEAPF32: Float32Array;
    _malloc( size: number ): number;
    _free( ptr: number ): void;
    _spz_load( data: number, size: number ): number;
    _spz_num_points( decoder: number ): number;
    _spz_sh_degree( decoder: number ): number;
    _spz_antialiased( decoder: number ): number;
    _spz_unpack( decoder: number, attribute: number, first: number, count: number, to: number, out: number ): number;
    _spz_release_attribute( decoder: number, attribute: number ): void;
    _spz_release( decoder: number ): void;
}


/** SPZ のヘッダ */
interface SpzHeader {
    count:       number;
    sh_degree:   number;
    antialiased: boolean;
}


/** 1 回の展開で wasm に書かせる splat の数 */
const UNPACK_CHUNK_SPLATS = 1 << 16;


let spz_module: Promise<SpzModule> | null = null;

/** spz が標準出力に書いた最後のエラー */
let spz_error: string | null = null;


function getSpzModule(): Promise<SpzModule>
{
    if ( spz_module === null ) {
        const binary = Uint8Array.from( atob( spz_wasm_base64 ), c => c.charCodeAt( 0 ) );
        spz_module = ( spz_factory as ( options: object ) => Promise<SpzModule> )( {
            wasmBinary: binary.buffer,
            // wasmBinary を渡してもグルーは wasm の URL を組み立てる。既定の基準は Blob ワーカの blob: URL で、
            // new URL() が Invalid URL を投げるので、基準を使わない
            locateFile: ( path: string ) => path,
            print: ( line: string ) => {
                if ( line.includes( "ERROR]" ) ) spz_error = line.replace( /^\[SPZ:? ERROR\]\s*/, "" );
            },
        } );
        spz_module.catch( () => { spz_module = null; } );
    }
    return spz_module;
}


self.onmessage = async ( event: MessageEvent<SplatLoadRequest> ) => {
    const request = event.data;
    let response: SplatLoadResponse;
    try {
        const parsed = request.format === "ply" ? parsePly( request.buffer, request.max_sh_degree )
                     : request.format === "glb" ? await parseGlb( request.buffer, request.max_sh_degree, decodeGltfSpz )
                     : await parseSpz( new Uint8Array( request.buffer ), request.max_sh_degree );
        response = { id: request.id, ok: true, data: chunkSplats( parsed ) };
    }
    catch ( error ) {
        response = { id: request.id, ok: false, error: { ...MaprayError.toPlain( error, LogCode.PARSE_ERROR ), message: MaprayError.messageOf( error ) } };
    }

    const transfer: Transferable[] = [];
    if ( response.ok ) {
        const data = response.data;
        transfer.push( data.splats.buffer, data.chunk_starts.buffer, data.chunk_bounds.buffer );
        if ( data.sh !== null ) transfer.push( data.sh.buffer );
    }
    ( self as unknown as Worker ).postMessage( response, transfer );
};


/**
 * SPZ を読む
 *
 * 座標系は PLY と同じ RDF (x 右・y 下・z 前) にそろえる。
 */
async function parseSpz( bytes: Uint8Array, max_sh_degree: number ): Promise<SplatData>
{
    let packer = null as SplatPacker | null;
    const header = await streamSpz( bytes, CoordinateSystem.RDF, info => {
        packer = new SplatPacker( info.count, Math.max( 0, Math.min( info.sh_degree, max_sh_degree, MAX_SH_DEGREE ) ) );
        return { packer, first: 0 };
    } );
    return packer!.finish( header.antialiased );
}


/**
 * glb の `KHR_gaussian_splatting_compression_spz_2` を読む
 *
 * 拡張の規定どおり glTF の座標系 (LUF) で展開する。
 */
async function decodeGltfSpz( bytes: Uint8Array, packer: SplatPacker, first: number, count: number ): Promise<boolean>
{
    const header = await streamSpz( bytes, CoordinateSystem.LUF, info => info.count === count ? { packer, first } : null );
    if ( header.count !== count ) {
        throw new MaprayError( LogCode.PARSE_ERROR, `the SPZ data has ${header.count} splats, but the accessors have ${count}` );
    }
    return header.antialiased;
}


/** SPZ の書き込み先 */
interface SpzTarget {
    packer: SplatPacker;
    /** 最初の splat を書く番号 */
    first:  number;
}


/**
 * SPZ を展開して書き込む
 *
 * 属性ごとに一定数の splat ずつ展開し、そのまま内部表現へ書き込む (属性全体の float 配列を作らない)。
 *
 * @param to     - 展開する座標系
 * @param target - ヘッダを見て書き込み先を返す。`null` なら書き込まない
 */
async function streamSpz( bytes:  Uint8Array,
                          to:     CoordinateSystem,
                          target: ( header: SpzHeader ) => SpzTarget | null ): Promise<SpzHeader>
{
    const spz = await getSpzModule();
    try {
        const decoder = loadSpz( spz, bytes );
        try {
            const header = {
                count:       spz._spz_num_points( decoder ),
                sh_degree:   spz._spz_sh_degree( decoder ),
                antialiased: spz._spz_antialiased( decoder ) !== 0,
            };
            const out = target( header );
            if ( out !== null ) unpackSpz( spz, decoder, header, to, out );
            return header;
        }
        finally {
            spz._spz_release( decoder );
        }
    }
    catch ( error ) {
        // wasm が中断した (メモリーが足りないなど) モジュールは使えないので、次の読み込みで作り直す
        if ( !( error instanceof MaprayError ) ) spz_module = null;
        throw error;
    }
}


/**
 * SPZ のファイル全体を wasm に渡して読む
 *
 * @return spz のデコーダ。使い終わったら `_spz_release` で解放する
 */
function loadSpz( spz: SpzModule, bytes: Uint8Array ): number
{
    const ptr = allocate( spz, bytes.byteLength );
    let decoder: number;
    try {
        spz.HEAPU8.set( bytes, ptr );
        spz_error = null;
        decoder = spz._spz_load( ptr, bytes.byteLength );
    }
    finally {
        spz._free( ptr );
    }
    if ( decoder === 0 ) {
        throw new MaprayError( LogCode.PARSE_ERROR, `could not decode the SPZ data: ${spz_error ?? "unknown error"}` );
    }
    return decoder;
}


function unpackSpz( spz: SpzModule, decoder: number, header: SpzHeader, to: CoordinateSystem, out: SpzTarget ): void
{
    const file_coeffs = shCoefficientCount( header.sh_degree );
    const used_coeffs = shCoefficientCount( Math.min( header.sh_degree, out.packer.sh_degree ) );
    const floats_per_splat = [ 3, 1, 3, 3, 4, used_coeffs > 0 ? file_coeffs * 3 : 0 ];

    const buffer = allocate( spz, UNPACK_CHUNK_SPLATS * Math.max( ...floats_per_splat ) * Float32Array.BYTES_PER_ELEMENT );
    try {
        for ( let attribute = Attribute.POSITIONS; attribute <= Attribute.SH; ++attribute ) {
            const floats = floats_per_splat[attribute];
            if ( floats > 0 ) {
                for ( let first = 0; first < header.count; first += UNPACK_CHUNK_SPLATS ) {
                    const count = Math.min( UNPACK_CHUNK_SPLATS, header.count - first );
                    if ( spz._spz_unpack( decoder, attribute, first, count, to, buffer ) === 0 ) {
                        throw new MaprayError( LogCode.PARSE_ERROR, "could not unpack the SPZ data" );
                    }
                    const data = new Float32Array( spz.HEAPF32.buffer, buffer, count * floats );
                    writeChunk( out.packer, attribute, out.first + first, data, file_coeffs, used_coeffs );
                }
            }
            spz._spz_release_attribute( decoder, attribute );
        }
    }
    finally {
        spz._free( buffer );
    }
}


/** wasm のメモリーを確保する。確保できなければ例外 */
function allocate( spz: SpzModule, size: number ): number
{
    const ptr = spz._malloc( size );
    if ( ptr === 0 ) {
        throw new MaprayError( LogCode.EXCEEDED_LIMIT, `could not allocate ${size} bytes to decode the SPZ data`,
                               { feature: "SPZ decoder memory" } );
    }
    return ptr;
}


/**
 * SPZ の 1 かたまりを書き込む
 *
 * @param first       - かたまりの最初の splat の番号
 * @param data        - 属性の値 (splat ごとに属性の成分が並ぶ)
 * @param file_coeffs - ファイルの SH の係数の数 (色の成分ごと)
 * @param used_coeffs - 残す SH の係数の数
 */
function writeChunk( packer:      SplatPacker,
                     attribute:   number,
                     first:       number,
                     data:        Float32Array,
                     file_coeffs: number,
                     used_coeffs: number ): void
{
    switch ( attribute ) {
    case Attribute.POSITIONS: {
        const n = data.length / 3;
        for ( let j = 0; j < n; ++j ) packer.setPosition( first + j, data[3 * j], data[3 * j + 1], data[3 * j + 2] );
        break;
    }
    case Attribute.ALPHAS: {
        for ( let j = 0; j < data.length; ++j ) packer.setAlpha( first + j, sigmoid( data[j] ) );
        break;
    }
    case Attribute.COLORS: {
        const n = data.length / 3;
        for ( let j = 0; j < n; ++j ) {
            packer.setColor( first + j, 0.5 + SH_C0 * data[3 * j],
                                        0.5 + SH_C0 * data[3 * j + 1],
                                        0.5 + SH_C0 * data[3 * j + 2] );
        }
        break;
    }
    case Attribute.SCALES: {
        const n = data.length / 3;
        for ( let j = 0; j < n; ++j ) {
            packer.setScale( first + j, Math.exp( data[3 * j] ), Math.exp( data[3 * j + 1] ), Math.exp( data[3 * j + 2] ) );
        }
        break;
    }
    case Attribute.ROTATIONS: {
        const n = data.length / 4;
        for ( let j = 0; j < n; ++j ) {
            packer.setRotation( first + j, data[4 * j], data[4 * j + 1], data[4 * j + 2], data[4 * j + 3] );
        }
        break;
    }
    case Attribute.SH: {
        const stride = file_coeffs * 3;
        const n = data.length / stride;
        for ( let j = 0; j < n; ++j ) {
            const base = j * stride;
            for ( let k = 0; k < used_coeffs; ++k ) {
                packer.setSh( first + j, k, 0, data[base + k * 3] );
                packer.setSh( first + j, k, 1, data[base + k * 3 + 1] );
                packer.setSh( first + j, k, 2, data[base + k * 3 + 2] );
            }
        }
        break;
    }
    default:
        break;
    }
}
