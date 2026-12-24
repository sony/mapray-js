/**
 * 3D Gaussian Splatting の PLY (INRIA の学習コードが出力する形式) を読む
 *
 * `binary_little_endian` の `vertex` 要素だけを読む。属性名は INRIA の実装に合わせる
 * (`x y z`、`f_dc_0..2`、`f_rest_*`、`opacity`、`scale_0..2`、`rot_0..3`)。
 * 不透明度はシグモイドを通す前、大きさは対数、回転は (w, x, y, z)、`f_rest` は色の成分が外側に並ぶ。
 *
 * @internal
 */

import { MaprayError, LogCode } from "../MaprayError";
import { SplatPacker, SH_C0, MAX_SH_DEGREE, sigmoid, shCoefficientCount, type SplatData } from "./SplatData";


const TYPE_SIZES: { [type: string]: number } = {
    char: 1, int8: 1, uchar: 1, uint8: 1,
    short: 2, int16: 2, ushort: 2, uint16: 2,
    int: 4, int32: 4, uint: 4, uint32: 4,
    float: 4, float32: 4,
    double: 8, float64: 8,
};


interface PlyProperty {
    name:   string;
    type:   string;
    offset: number;
}


interface PlyElement {
    name:       string;
    count:      number;
    stride:     number;
    properties: PlyProperty[];
    has_list:   boolean;
}


interface PlyHeader {
    body_offset: number;
    elements:    PlyElement[];
}


/**
 * ヘッダを読む
 *
 * @param bytes - ファイル全体
 */
export function parsePlyHeader( bytes: Uint8Array ): PlyHeader
{
    // 改行は LF と CRLF のどちらもある
    const limit = Math.min( bytes.length, 1 << 20 );
    let text = "";
    let end = -1;
    let line_start = 0;
    for ( let i = 0; i < limit; ++i ) {
        text += String.fromCharCode( bytes[i] );
        if ( bytes[i] !== 0x0A ) continue;
        if ( text.slice( line_start, i ).replace( /\r$/, "" ) === "end_header" ) {
            end = i + 1;
            break;
        }
        line_start = i + 1;
    }
    if ( end < 0 ) {
        throw new MaprayError( LogCode.PARSE_ERROR, "the PLY header has no end_header" );
    }

    const lines = text.split( /\r?\n/ );
    if ( lines[0] !== "ply" ) {
        throw new MaprayError( LogCode.PARSE_ERROR, "the data is not a PLY file" );
    }

    const elements: PlyElement[] = [];
    let format = "";
    for ( const line of lines ) {
        const words = line.trim().split( /\s+/ );
        switch ( words[0] ) {
        case "format":
            format = words[1];
            break;
        case "element": {
            const count = Number( words[2] );
            if ( !Number.isSafeInteger( count ) || count < 0 ) {
                throw new MaprayError( LogCode.PARSE_ERROR, `the PLY element '${words[1]}' has an invalid count '${words[2]}'` );
            }
            elements.push( { name: words[1], count, stride: 0, properties: [], has_list: false } );
            break;
        }
        case "property": {
            const element = elements[elements.length - 1];
            if ( element === undefined ) {
                throw new MaprayError( LogCode.PARSE_ERROR, "a PLY property appears before any element" );
            }
            if ( words[1] === "list" ) {
                element.has_list = true;
                break;
            }
            const size = TYPE_SIZES[words[1]];
            if ( size === undefined ) {
                throw new MaprayError( LogCode.PARSE_ERROR, `the PLY property type '${words[1]}' is not supported` );
            }
            element.properties.push( { name: words[2], type: words[1], offset: element.stride } );
            element.stride += size;
            break;
        }
        default:
            break;
        }
    }
    if ( format !== "binary_little_endian" ) {
        throw new MaprayError( LogCode.UNSUPPORTED_FORMAT, `the PLY format '${format}' is not supported (only binary_little_endian)` );
    }
    return { body_offset: end, elements };
}


/**
 * PLY を読んで内部表現にする
 *
 * @param buffer        - ファイル全体
 * @param max_sh_degree - 読む SH の次数の上限。これより上の係数は捨てる
 */
export function parsePly( buffer: ArrayBuffer, max_sh_degree: number = MAX_SH_DEGREE ): SplatData
{
    const bytes  = new Uint8Array( buffer );
    const header = parsePlyHeader( bytes );

    let offset = header.body_offset;
    let vertex: PlyElement | undefined;
    for ( const element of header.elements ) {
        // list は要素ごとに長さが変わり、読み飛ばす量が決まらない。vertex より後ろの要素は読まないので構わない
        if ( element.has_list ) {
            throw new MaprayError( LogCode.UNSUPPORTED_FEATURE, `the PLY element '${element.name}' has a list property, which is not supported` );
        }
        if ( element.name === "vertex" ) {
            vertex = element;
            break;
        }
        offset += element.count * element.stride;
    }
    if ( vertex === undefined ) {
        throw new MaprayError( LogCode.UNSUPPORTED_FORMAT, "the PLY file has no vertex element" );
    }
    if ( offset + vertex.count * vertex.stride > bytes.length ) {
        throw new MaprayError( LogCode.PARSE_ERROR, "the PLY file is shorter than its header says" );
    }

    const props = new Map<string, PlyProperty>();
    for ( const p of vertex.properties ) props.set( p.name, p );

    const required = [ "x", "y", "z", "f_dc_0", "f_dc_1", "f_dc_2", "opacity",
                       "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3" ];
    for ( const name of required ) {
        if ( !props.has( name ) ) {
            throw new MaprayError( LogCode.UNSUPPORTED_FORMAT, `the PLY file has no '${name}' property (not a 3D Gaussian Splatting PLY)` );
        }
    }

    let rest_count = 0;
    while ( props.has( `f_rest_${rest_count}` ) ) ++rest_count;
    const file_degree = Math.round( Math.sqrt( rest_count / 3 + 1 ) ) - 1;
    if ( rest_count !== shCoefficientCount( file_degree ) * 3 ) {
        throw new MaprayError( LogCode.PARSE_ERROR, `the PLY file has ${rest_count} f_rest properties, which is not a SH degree` );
    }
    const degree = Math.max( 0, Math.min( file_degree, max_sh_degree, MAX_SH_DEGREE ) );
    const per_channel = shCoefficientCount( file_degree );
    const used = shCoefficientCount( degree );

    const reader = new FieldReader( buffer, offset, vertex );
    const field = ( name: string ): number => reader.indexOf( props.get( name ) as PlyProperty );

    const fx  = field( "x" ),       fy  = field( "y" ),       fz  = field( "z" );
    const fr  = field( "f_dc_0" ),  fg  = field( "f_dc_1" ),  fb  = field( "f_dc_2" );
    const fo  = field( "opacity" );
    const fs0 = field( "scale_0" ), fs1 = field( "scale_1" ), fs2 = field( "scale_2" );
    const fq0 = field( "rot_0" ),   fq1 = field( "rot_1" ),   fq2 = field( "rot_2" ), fq3 = field( "rot_3" );
    const f_rest: number[] = [];
    for ( let i = 0; i < rest_count; ++i ) f_rest.push( field( `f_rest_${i}` ) );

    const count  = vertex.count;
    const packer = new SplatPacker( count, degree );
    for ( let i = 0; i < count; ++i ) {
        reader.seek( i );
        packer.setPosition( i, reader.get( fx ), reader.get( fy ), reader.get( fz ) );
        packer.setScale( i, Math.exp( reader.get( fs0 ) ), Math.exp( reader.get( fs1 ) ), Math.exp( reader.get( fs2 ) ) );
        packer.setAlpha( i, sigmoid( reader.get( fo ) ) );
        packer.setRotation( i, reader.get( fq1 ), reader.get( fq2 ), reader.get( fq3 ), reader.get( fq0 ) );
        packer.setColor( i, 0.5 + SH_C0 * reader.get( fr ),
                            0.5 + SH_C0 * reader.get( fg ),
                            0.5 + SH_C0 * reader.get( fb ) );
        for ( let c = 0; c < 3; ++c ) {
            for ( let k = 0; k < used; ++k ) {
                packer.setSh( i, k, c, reader.get( f_rest[c * per_channel + k] ) );
            }
        }
    }

    return packer.finish( false );
}


class FieldReader {

    constructor( buffer: ArrayBuffer, offset: number, element: PlyElement )
    {
        this._element = element;
        this._offset  = offset;
        this._base    = offset;
        const all_float = element.properties.every( p => p.type === "float" || p.type === "float32" );
        if ( all_float && offset % 4 === 0 ) {
            this._f32 = new Float32Array( buffer, offset, element.count * element.stride / 4 );
            this._view = null;
        }
        else {
            this._f32 = null;
            this._view = new DataView( buffer );
        }
        this._getters = element.properties.map( p => this._getterOf( p ) );
    }


    indexOf( property: PlyProperty ): number
    {
        return this._element.properties.indexOf( property );
    }


    seek( index: number ): void
    {
        this._base = this._offset + index * this._element.stride;
    }


    get( field: number ): number
    {
        return this._getters[field]( this._base );
    }


    private _getterOf( p: PlyProperty ): ( base: number ) => number
    {
        const f32 = this._f32;
        if ( f32 !== null ) {
            const word = p.offset / 4;
            const origin = this._offset;
            return base => f32[( base - origin ) / 4 + word];
        }
        const view = this._view as DataView;
        const o = p.offset;
        switch ( p.type ) {
        case "char": case "int8":    return base => view.getInt8( base + o );
        case "uchar": case "uint8":  return base => view.getUint8( base + o );
        case "short": case "int16":  return base => view.getInt16( base + o, true );
        case "ushort": case "uint16":return base => view.getUint16( base + o, true );
        case "int": case "int32":    return base => view.getInt32( base + o, true );
        case "uint": case "uint32":  return base => view.getUint32( base + o, true );
        case "double": case "float64": return base => view.getFloat64( base + o, true );
        default:                     return base => view.getFloat32( base + o, true );
        }
    }


    private readonly _element: PlyElement;
    private readonly _offset: number;
    private _base: number;
    private readonly _f32: Float32Array | null;
    private readonly _view: DataView | null;
    private readonly _getters: ( ( base: number ) => number )[];

}
