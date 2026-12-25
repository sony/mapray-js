/**
 * glb の `KHR_gaussian_splatting` の primitive を読む
 *
 * 既定のシーンにある splat の primitive を 1 つのデータにまとめる。属性を accessor から読むものと、
 * `KHR_gaussian_splatting_compression_spz_2` の SPZ を展開するものの両方を扱う。
 * メッシュの primitive や material は無視する。
 *
 * @internal
 */

import GeoMath, { type Matrix } from "../GeoMath";
import { MaprayError, LogCode } from "../MaprayError";
import { SplatPacker, SH_C0, MAX_SH_DEGREE, type SplatData } from "./SplatData";


/**
 * SPZ を展開して `packer` の `first` 番目から書き込む
 *
 * glTF の座標系 (x が左・y が上・z が前) で書く。返す値は SPZ のヘッダの antialiased (低域フィルタを前提に学習したか)。
 * splat の数が `count` と違えば失敗にする。
 */
export type SpzDecoder = ( bytes: Uint8Array, packer: SplatPacker, first: number, count: number ) => Promise<boolean>;


const GAUSSIAN_SPLATTING = "KHR_gaussian_splatting";
const SPZ_COMPRESSION    = "KHR_gaussian_splatting_compression_spz_2";

const REQUIRED_SUPPORTED = [ GAUSSIAN_SPLATTING, SPZ_COMPRESSION, "KHR_mesh_quantization" ];


const ATTRIBUTE_PREFIX = "KHR_gaussian_splatting:";

const GLB_MAGIC  = 0x46546C67;
const CHUNK_JSON = 0x4E4F534A;
const CHUNK_BIN  = 0x004E4942;


/**
 * glb を読む
 *
 * @param buffer        - ファイル全体
 * @param max_sh_degree - 読む SH の次数の上限
 * @param decode_spz    - SPZ で圧縮した primitive を展開する
 */
export async function parseGlb( buffer: ArrayBuffer, max_sh_degree: number, decode_spz: SpzDecoder ): Promise<SplatData>
{
    const { json, bin } = readGlb( buffer );

    const missing = ( json.extensionsRequired ?? [] ).filter( ext => !isIgnorableRequirement( ext ) );
    if ( missing.length > 0 ) {
        throw new MaprayError( LogCode.UNSUPPORTED_EXTENSION, `the glb requires unsupported extensions: ${missing.join( ", " )}`,
                               { feature: missing[0] } );
    }

    const found = findSplatPrimitives( json );
    if ( found.length === 0 ) {
        throw new MaprayError( LogCode.UNSUPPORTED_FORMAT, "the glb has no KHR_gaussian_splatting primitive in its scene" );
    }
    const matrix = found[0].matrix;
    if ( found.some( f => !GeoMath.nearlyEqualMatrices( f.matrix, matrix, 1e-9 ) ) ) {
        throw new MaprayError( LogCode.UNSUPPORTED_FEATURE, "KHR_gaussian_splatting primitives under nodes with different transforms are not supported" );
    }

    const sources = found.map( f => describePrimitive( json, f.primitive ) );
    const linear  = sources[0].linear_color;
    if ( sources.some( s => s.linear_color !== linear ) ) {
        throw new MaprayError( LogCode.UNSUPPORTED_FEATURE, "KHR_gaussian_splatting primitives with different color spaces are not supported" );
    }
    // 次数の低い primitive の足りない係数は 0 のままにする
    const degree = Math.max( 0, Math.min( max_sh_degree, MAX_SH_DEGREE, Math.max( ...sources.map( s => s.sh_degree ) ) ) );
    const total  = sources.reduce( ( sum, s ) => sum + s.count, 0 );

    const packer = new SplatPacker( total, degree );
    let first = 0;
    const antialiased_of: boolean[] = [];
    for ( const source of sources ) {
        if ( source.spz_view !== null ) {
            const bytes = viewBytes( json, bin, source.spz_view );
            antialiased_of.push( await decode_spz( bytes, packer, first, source.count ) );
        }
        else {
            readAttributes( json, bin, source, packer, first );
            antialiased_of.push( false );
        }
        first += source.count;
    }
    // antialiased はデータ全体で 1 つなので、混ぜるとどちらかの splat の不透明度が合わなくなる
    const antialiased = antialiased_of[0];
    if ( antialiased_of.some( a => a !== antialiased ) ) {
        throw new MaprayError( LogCode.UNSUPPORTED_FEATURE, "KHR_gaussian_splatting primitives that differ in antialiasing are not supported" );
    }

    return {
        ...packer.finish( antialiased ),
        linear_color: linear,
        transform:    gltfToFileMatrix( matrix ),
        copyright:    typeof json.asset?.copyright === "string" && json.asset.copyright !== "" ? json.asset.copyright : null,
    };
}


/** glTF の JSON のうち使う部分 */
interface GltfJson {
    asset?:       { copyright?: unknown };
    extensionsRequired?: string[];
    scene?:       number;
    scenes?:      { nodes?: number[] }[];
    nodes?:       GltfNode[];
    meshes?:      { primitives: GltfPrimitive[] }[];
    accessors?:   GltfAccessor[];
    bufferViews?: { buffer: number, byteOffset?: number, byteLength: number, byteStride?: number }[];
    buffers?:     { uri?: string, byteLength: number }[];
}


interface GltfNode {
    children?:    number[];
    mesh?:        number;
    matrix?:      number[];
    translation?: number[];
    rotation?:    number[];
    scale?:       number[];
}


interface GltfPrimitive {
    attributes:  { [semantic: string]: number };
    indices?:    number;
    mode?:       number;
    extensions?: { [name: string]: unknown };
}


/** primitive の `KHR_gaussian_splatting` */
interface SplatExtension {
    colorSpace?: string;
    extensions?: { [name: string]: { bufferView?: number } | undefined };
}


interface GltfAccessor {
    bufferView?:    number;
    byteOffset?:    number;
    componentType:  number;
    normalized?:    boolean;
    count:          number;
    type:           string;
    sparse?:        unknown;
}


/** 読む primitive 1 つ */
interface SplatSource {
    attributes:   { [semantic: string]: number };
    count:        number;
    sh_degree:    number;
    linear_color: boolean;
    /** SPZ の bufferView。属性を accessor から読むなら `null` */
    spz_view:     number | null;
}


/**
 * glb のチャンクを分ける
 */
function readGlb( buffer: ArrayBuffer ): { json: GltfJson, bin: Uint8Array | null }
{
    const view = new DataView( buffer );
    if ( buffer.byteLength < 20 || view.getUint32( 0, true ) !== GLB_MAGIC ) {
        throw new MaprayError( LogCode.PARSE_ERROR, "the file is not a glb" );
    }
    if ( view.getUint32( 4, true ) !== 2 ) {
        throw new MaprayError( LogCode.UNSUPPORTED_FORMAT, `glb version ${view.getUint32( 4, true )} is not supported` );
    }
    const length = Math.min( view.getUint32( 8, true ), buffer.byteLength );

    let json: GltfJson | null = null;
    let bin: Uint8Array | null = null;
    let offset = 12;
    while ( offset + 8 <= length ) {
        const chunk_length = view.getUint32( offset, true );
        const chunk_type   = view.getUint32( offset + 4, true );
        const start = offset + 8;
        if ( start + chunk_length > length ) {
            throw new MaprayError( LogCode.PARSE_ERROR, "the glb is truncated" );
        }
        if ( chunk_type === CHUNK_JSON && json === null ) {
            json = JSON.parse( new TextDecoder().decode( new Uint8Array( buffer, start, chunk_length ) ) ) as GltfJson;
        }
        else if ( chunk_type === CHUNK_BIN && bin === null ) {
            bin = new Uint8Array( buffer, start, chunk_length );
        }
        offset = start + ( ( chunk_length + 3 ) & ~3 );
    }
    if ( json === null ) {
        throw new MaprayError( LogCode.PARSE_ERROR, "the glb has no JSON chunk" );
    }
    return { json, bin };
}


/**
 * material と texture の拡張は描画に関わらないので、必須でも無視してよい
 */
function isIgnorableRequirement( ext: string ): boolean
{
    return REQUIRED_SUPPORTED.includes( ext ) || ext.startsWith( "KHR_materials_" ) || ext.startsWith( "KHR_texture_" );
}


/**
 * 既定のシーンを辿り、splat の primitive とそのノードの全体の変換を集める
 */
function findSplatPrimitives( json: GltfJson ): { primitive: GltfPrimitive, matrix: Matrix }[]
{
    const nodes = json.nodes ?? [];
    const scene = json.scenes?.[json.scene ?? 0];
    let roots: number[];
    if ( scene !== undefined ) {
        roots = scene.nodes ?? [];
    }
    else {
        // シーンが無ければ、どのノードの子でもないノードを根とする
        const children = new Set( nodes.flatMap( node => node.children ?? [] ) );
        roots = nodes.map( ( _, i ) => i ).filter( i => !children.has( i ) );
    }

    const found: { primitive: GltfPrimitive, matrix: Matrix }[] = [];
    const visited = new Set<number>();
    const visit = ( index: number, parent: Matrix ) => {
        const node = nodes[index];
        if ( node === undefined ) return;
        if ( visited.has( index ) ) {
            throw new MaprayError( LogCode.PARSE_ERROR, `node ${index} is reached twice, but glTF nodes must form trees` );
        }
        visited.add( index );
        const matrix = GeoMath.mul_AA( parent, localMatrix( node ), GeoMath.createMatrix() );
        if ( node.mesh !== undefined ) {
            for ( const primitive of json.meshes?.[node.mesh]?.primitives ?? [] ) {
                if ( primitive.extensions?.[GAUSSIAN_SPLATTING] !== undefined ) found.push( { primitive, matrix } );
            }
        }
        for ( const child of node.children ?? [] ) visit( child, matrix );
    };
    const identity = GeoMath.setIdentity( GeoMath.createMatrix() );
    for ( const root of roots ) visit( root, identity );
    return found;
}


/**
 * primitive の読み方を決める
 */
function describePrimitive( json: GltfJson, primitive: GltfPrimitive ): SplatSource
{
    if ( ( primitive.mode ?? 4 ) !== 0 ) {
        throw new MaprayError( LogCode.PARSE_ERROR, "a KHR_gaussian_splatting primitive is not POINTS" );
    }
    if ( primitive.indices !== undefined ) {
        throw new MaprayError( LogCode.UNSUPPORTED_FEATURE, "KHR_gaussian_splatting primitives with indices are not supported" );
    }
    const attributes = primitive.attributes;
    const position = attributes["POSITION"];
    if ( position === undefined || json.accessors?.[position] === undefined ) {
        throw new MaprayError( LogCode.MISSING_REFERENCE, "a KHR_gaussian_splatting primitive has no POSITION" );
    }
    const extension = ( primitive.extensions?.[GAUSSIAN_SPLATTING] ?? {} ) as SplatExtension;
    const spz = extension.extensions?.[SPZ_COMPRESSION];
    const color_space = extension.colorSpace ?? "srgb_rec709_display";
    if ( color_space !== "srgb_rec709_display" && color_space !== "lin_rec709_display" ) {
        throw new MaprayError( LogCode.UNSUPPORTED_FEATURE, `the KHR_gaussian_splatting color space '${color_space}' is not supported` );
    }
    return {
        attributes,
        count:        json.accessors[position].count,
        sh_degree:    shDegreeOf( attributes ),
        linear_color: color_space === "lin_rec709_display",
        spz_view:     typeof spz?.bufferView === "number" ? spz.bufferView : null,
    };
}


/**
 * 属性の名前から SH の次数を決める。次数ごとに係数がそろっている所まで
 */
function shDegreeOf( attributes: { [semantic: string]: number } ): number
{
    let degree = 0;
    for ( let l = 1; l <= MAX_SH_DEGREE; ++l ) {
        for ( let n = 0; n < 2 * l + 1; ++n ) {
            if ( attributes[`${ATTRIBUTE_PREFIX}SH_DEGREE_${l}_COEF_${n}`] === undefined ) return degree;
        }
        degree = l;
    }
    return degree;
}


/**
 * accessor から属性を読んで書き込む
 */
function readAttributes( json: GltfJson, bin: Uint8Array | null, source: SplatSource, packer: SplatPacker, first: number ): void
{
    const read = ( semantic: string, components: number ) => {
        const index = source.attributes[semantic];
        if ( index === undefined ) {
            throw new MaprayError( LogCode.MISSING_REFERENCE, `a KHR_gaussian_splatting primitive has no ${semantic}` );
        }
        return readAccessor( json, bin, index, components, source.count );
    };
    const n = source.count;

    const position = read( "POSITION", 3 );
    for ( let i = 0; i < n; ++i ) packer.setPosition( first + i, position[3 * i], position[3 * i + 1], position[3 * i + 2] );

    const rotation = read( `${ATTRIBUTE_PREFIX}ROTATION`, 4 );
    for ( let i = 0; i < n; ++i ) {
        packer.setRotation( first + i, rotation[4 * i], rotation[4 * i + 1], rotation[4 * i + 2], rotation[4 * i + 3] );
    }

    const scale = read( `${ATTRIBUTE_PREFIX}SCALE`, 3 );
    for ( let i = 0; i < n; ++i ) packer.setScale( first + i, scale[3 * i], scale[3 * i + 1], scale[3 * i + 2] );

    const opacity = read( `${ATTRIBUTE_PREFIX}OPACITY`, 1 );
    for ( let i = 0; i < n; ++i ) {
        const a = opacity[i];
        packer.setAlpha( first + i, a > 0 ? ( a < 1 ? a : 1 ) : 0 );
    }

    const dc = read( `${ATTRIBUTE_PREFIX}SH_DEGREE_0_COEF_0`, 3 );
    for ( let i = 0; i < n; ++i ) {
        packer.setColor( first + i, 0.5 + SH_C0 * dc[3 * i], 0.5 + SH_C0 * dc[3 * i + 1], 0.5 + SH_C0 * dc[3 * i + 2] );
    }

    for ( let l = 1; l <= Math.min( source.sh_degree, packer.sh_degree ); ++l ) {
        for ( let m = 0; m < 2 * l + 1; ++m ) {
            const k = l * l - 1 + m;
            const sh = read( `${ATTRIBUTE_PREFIX}SH_DEGREE_${l}_COEF_${m}`, 3 );
            for ( let i = 0; i < n; ++i ) {
                packer.setSh( first + i, k, 0, sh[3 * i] );
                packer.setSh( first + i, k, 1, sh[3 * i + 1] );
                packer.setSh( first + i, k, 2, sh[3 * i + 2] );
            }
        }
    }
}


// ファイルの値は表のキーにせず switch で分ける。表から引いた値を呼ぶと、ファイルが呼び先を決められる (CodeQL の js/unvalidated-dynamic-method-call)

/** componentType の配列の型。知らない型なら `undefined` */
function componentArrayOf( type: unknown ): Int8ArrayConstructor | Uint8ArrayConstructor | Int16ArrayConstructor |
                                            Uint16ArrayConstructor | Uint32ArrayConstructor | Float32ArrayConstructor | undefined
{
    switch ( type ) {
        case 5120: return Int8Array;
        case 5121: return Uint8Array;
        case 5122: return Int16Array;
        case 5123: return Uint16Array;
        case 5125: return Uint32Array;
        case 5126: return Float32Array;
        default:   return undefined;
    }
}


/** 正規化した整数を [0, 1] または [−1, 1] へ戻す倍率と下限。正規化しなければ倍率 1 で下限なし */
function normalizationOf( type: unknown, normalized: boolean ): { scale: number, min: number }
{
    if ( normalized ) {
        switch ( type ) {
            case 5120: return { scale: 1 / 127,   min: -1 };
            case 5121: return { scale: 1 / 255,   min: 0 };
            case 5122: return { scale: 1 / 32767, min: -1 };
            case 5123: return { scale: 1 / 65535, min: 0 };
        }
    }
    return { scale: 1, min: -Infinity };
}


/** accessor の type の成分の数。知らない type なら `undefined` */
function componentsOf( type: unknown ): number | undefined
{
    switch ( type ) {
        case "SCALAR": return 1;
        case "VEC2":   return 2;
        case "VEC3":   return 3;
        case "VEC4":   return 4;
        default:       return undefined;
    }
}


/**
 * accessor の値を float の配列で読む
 *
 * 要素が隙間なく並んだ float の accessor は、4 バイトの境界にそろっていれば bin のビューをそのまま返す (複写しない)。
 *
 * @param components - 要る成分の数 (accessor の type と合わなければ失敗)
 * @param count      - 要る要素の数 (POSITION の数)
 */
function readAccessor( json: GltfJson, bin: Uint8Array | null, index: number, components: number, count: number ): Float32Array
{
    const accessor = json.accessors?.[index];
    if ( accessor === undefined ) {
        throw new MaprayError( LogCode.MISSING_REFERENCE, `the glb has no accessor ${index}` );
    }
    if ( componentsOf( accessor.type ) !== components ) {
        throw new MaprayError( LogCode.PARSE_ERROR, `accessor ${index} is ${accessor.type}, but ${components} components are needed` );
    }
    if ( accessor.count < count ) {
        throw new MaprayError( LogCode.PARSE_ERROR, `accessor ${index} has fewer elements than POSITION` );
    }
    if ( accessor.sparse !== undefined ) {
        throw new MaprayError( LogCode.UNSUPPORTED_FEATURE, `the sparse accessor ${index} is not supported` );
    }
    const Type = componentArrayOf( accessor.componentType );
    if ( Type === undefined ) {
        throw new MaprayError( LogCode.PARSE_ERROR, `accessor ${index} has an unknown component type ${accessor.componentType}` );
    }
    const length = count * components;
    if ( accessor.bufferView === undefined ) {
        // bufferView の無い accessor は全部 0 (glTF の規定)
        return new Float32Array( length );
    }

    const view = json.bufferViews?.[accessor.bufferView];
    const bytes = viewBytes( json, bin, accessor.bufferView );
    const size   = Type.BYTES_PER_ELEMENT;
    const stride = view?.byteStride ?? size * components;
    const start  = accessor.byteOffset ?? 0;
    const span   = count > 0 ? stride * ( count - 1 ) + size * components : 0;
    if ( start + span > bytes.byteLength ) {
        throw new MaprayError( LogCode.PARSE_ERROR, `accessor ${index} runs past its bufferView` );
    }
    let source = bytes.subarray( start, start + span );
    if ( source.byteOffset % size !== 0 ) source = source.slice();
    const array = new Type( source.buffer as ArrayBuffer, source.byteOffset, Math.floor( source.byteLength / size ) );

    if ( array instanceof Float32Array && stride === size * components ) return array.subarray( 0, length );

    const step = stride / size;
    const { scale, min } = normalizationOf( accessor.componentType, accessor.normalized === true );
    const out = new Float32Array( length );
    for ( let i = 0; i < count; ++i ) {
        for ( let c = 0; c < components; ++c ) {
            const v = array[i * step + c] * scale;
            out[i * components + c] = v > min ? v : min;
        }
    }
    return out;
}


/**
 * bufferView の中身。glb の BIN チャンク (URI を持たない最初の buffer) にあるものだけを読める
 */
function viewBytes( json: GltfJson, bin: Uint8Array | null, index: number ): Uint8Array
{
    const view = json.bufferViews?.[index];
    if ( view === undefined ) {
        throw new MaprayError( LogCode.MISSING_REFERENCE, `the glb has no bufferView ${index}` );
    }
    if ( view.buffer !== 0 || json.buffers?.[0]?.uri !== undefined || bin === null ) {
        throw new MaprayError( LogCode.UNSUPPORTED_FEATURE, "only data in the glb's own BIN chunk can be read" );
    }
    const start = view.byteOffset ?? 0;
    if ( start + view.byteLength > bin.byteLength ) {
        throw new MaprayError( LogCode.PARSE_ERROR, `bufferView ${index} runs past the BIN chunk` );
    }
    return bin.subarray( start, start + view.byteLength );
}


/**
 * ノードの変換 (列優先)
 */
function localMatrix( node: GltfNode ): Matrix
{
    if ( node.matrix !== undefined ) {
        if ( node.matrix.length !== 16 ) {
            throw new MaprayError( LogCode.PARSE_ERROR, `a node matrix has ${node.matrix.length} elements, not 16` );
        }
        return new Float64Array( node.matrix );
    }
    const [ tx, ty, tz ]     = node.translation ?? [ 0, 0, 0 ];
    const [ qx, qy, qz, qw ] = node.rotation ?? [ 0, 0, 0, 1 ];
    const [ sx, sy, sz ]     = node.scale ?? [ 1, 1, 1 ];
    const m = GeoMath.quat_to_matrix( [ sx, sy, sz ], [ qx, qy, qz, qw ], GeoMath.createMatrix() );
    m[12] = tx;
    m[13] = ty;
    m[14] = tz;
    return m;
}


/**
 * glTF のシーンの座標系 (y が上) から元データの座標系 (x が右・y が下・z が前) への変換を、ノードの変換に掛ける
 *
 * glTF の +x を右、+z を後ろとみなす。3D Tiles が glTF を置くときと同じ向き (+x が東、+z が南) になる。
 */
function gltfToFileMatrix( node_matrix: Matrix ): Float64Array
{
    const m = new Float64Array( node_matrix );
    for ( let c = 0; c < 4; ++c ) {
        m[c * 4 + 1] = -m[c * 4 + 1];
        m[c * 4 + 2] = -m[c * 4 + 2];
    }
    return m;
}
