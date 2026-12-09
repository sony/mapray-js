import { Vector3 } from "../../GeoMath";
import Content from "../../gltf/Content";
import Tool from "../../gltf/Tool";
import { ModelData } from "../../ModelData";
import { StructuralMetadataTransferable, resolveFeatureIdBinding } from "../../3dtiles/StructuralMetadata";
import { extractStructuralMetadata } from "./GltfStructuralMetadata";
import { validateB3dmHeader, b3dmGlbRange } from "../../3dtiles/validateTileHeader";
import { MaprayError, LogCode, LogSource } from "../../MaprayError";

namespace b3dm
{

export interface FileInfo {
    model_data: ModelData;

    batch_table_json?: JSON;

    batch_table_binary?: ArrayBuffer;

    /** feature table の BATCH_LENGTH */
    batch_length?: number;

    structural_metadata?: StructuralMetadataTransferable;

    /** 読み飛ばした EXT_mesh_features の指定 ({@link resolveFeatureIdBinding} の `unsupported`) */
    unsupported_features: string[];
}


/**
 * @param load_options  埋め込みの glb を読む Tool.load のオプション (外部 uri の取得と画像のデコードを含む)
 */
export async function load( buffer: ArrayBuffer, load_options: Record<string, unknown> ): Promise<FileInfo | undefined>
{
    const header_error = validateB3dmHeader( buffer );
    if ( header_error !== undefined ) {
        throw new Error( header_error );
    }

    // セクションは header の後ろに feature table JSON / binary、batch table JSON / binary の順で並ぶ
    const data_view = new DataView( buffer );
    let offset = 28;
    const nextSection = ( length_offset: number ): ArrayBuffer | undefined => {
        const start = offset;
        offset += data_view.getUint32( length_offset, true );
        return offset > start ? buffer.slice( start, offset ) : undefined;
    };
    const decoder = new TextDecoder();

    let rtc_center: Vector3 | undefined = undefined;
    let batch_length: number | undefined = undefined;

    const feature_table_bytes = nextSection( 12 );
    const feature_table_binary = new DataView( buffer, offset, data_view.getUint32( 16, true ) );
    offset += feature_table_binary.byteLength;

    if ( feature_table_bytes ) {
        const feature_table = JSON.parse( decoder.decode( feature_table_bytes ) ) as Record<string, unknown>;
        rtc_center = readRtcCenter( feature_table.RTC_CENTER, feature_table_binary );
        batch_length = readBatchLength( feature_table.BATCH_LENGTH, feature_table_binary );
    }

    const batch_table_bytes = nextSection( 20 );
    const batch_table_json = batch_table_bytes ? JSON.parse( decoder.decode( batch_table_bytes ) ) as JSON : undefined;
    const batch_table_binary = nextSection( 24 );

    // gltf (末尾の 0 埋めは glb に含めない。Padding の節: 「Clients must take into account the length from the binary glTF header」)
    // 理由コードの付いた例外 (Context.js の unsupported_extension 等) は握り潰さず呼び出し側へ運ぶ
    const glb = b3dmGlbRange( buffer );
    const mesh: Content = await Tool.load( buffer.slice( glb.start, glb.start + glb.length ), load_options )
        .catch( ( error: unknown ) => {
            if ( error instanceof MaprayError ) {
                throw error.with( { source: error.source ?? LogSource.GLTF } );
            }
            throw new MaprayError( LogCode.PARSE_ERROR, MaprayError.messageOf( error ), { source: LogSource.GLTF } );
        } );

    if ( rtc_center ) {
        addCenterOffsetExtension( mesh, rtc_center );
    }

    const binding = resolveFeatureIdBinding( mesh.gjson );
    const structural = await extractStructuralMetadata( mesh, binding.property_table_index );

    return {
        // eslint-disable-next-line
        model_data: mesh.convertModelData(),
        batch_table_json: batch_table_json,
        batch_table_binary: batch_table_binary,
        batch_length: batch_length,
        // 引く propertyTable は EXT_mesh_features の指定に従う (0 番固定ではない)
        structural_metadata: structural,
        unsupported_features: binding.unsupported,
    };
}



/**
 * feature table の binary body 参照 (`{ byteOffset }`) が指す位置。
 * 範囲外は壊れたデータとして例外にする (読めない値を黙って NaN にしない)。
 *
 * @param value      JSON の値 (binary body 参照でなければ undefined を返す)
 * @param binary     feature table の binary body
 * @param byte_size  読む値全体のバイト数
 * @param semantic   エラーメッセージに出す semantic 名
 */
function binaryBodyOffset( value: unknown, binary: DataView, byte_size: number, semantic: string ): number | undefined
{
    if ( typeof value !== "object" || value === null || Array.isArray( value ) ) {
        return undefined;
    }
    const byte_offset = ( value as { byteOffset?: unknown } ).byteOffset;
    if ( typeof byte_offset !== "number" || !Number.isSafeInteger( byte_offset ) || byte_offset < 0 ||
         byte_offset + byte_size > binary.byteLength ) {
        throw new Error( `b3dm: feature table ${semantic} byteOffset ${String( byte_offset )} is outside the ${binary.byteLength}-byte binary body` );
    }
    return byte_offset;
}


/** RTC_CENTER (float32[3]) を JSON の配列か binary body から読む */
function readRtcCenter( value: unknown, binary: DataView ): Vector3 | undefined
{
    if ( value === undefined ) {
        return undefined;
    }
    let center: unknown[];
    const byte_offset = binaryBodyOffset( value, binary, 12, "RTC_CENTER" );
    if ( byte_offset !== undefined ) {
        center = [ 0, 1, 2 ].map( i => binary.getFloat32( byte_offset + 4 * i, true ) );
    }
    else if ( Array.isArray( value ) && value.length === 3 ) {
        center = value;
    }
    else {
        throw new Error( "b3dm: feature table RTC_CENTER is neither a 3-number array nor a binary body reference" );
    }
    if ( !center.every( v => typeof v === "number" && Number.isFinite( v ) ) ) {
        throw new Error( "b3dm: feature table RTC_CENTER is not finite" );
    }
    return center as Vector3;
}


/** BATCH_LENGTH (uint32) を JSON の数値か binary body から読む。JSON の不正値は無いものとして扱う */
function readBatchLength( value: unknown, binary: DataView ): number | undefined
{
    const byte_offset = binaryBodyOffset( value, binary, 4, "BATCH_LENGTH" );
    if ( byte_offset !== undefined ) {
        return binary.getUint32( byte_offset, true );
    }
    if ( typeof value === "number" && Number.isSafeInteger( value ) && value >= 0 ) {
        return value;
    }
    return undefined;
}


function addCenterOffsetExtension( content: Content, offset: Vector3 )
{
    if ( !content._commonData._extensions ) {
        content._commonData._extensions = {};
    }

    // eslint-disable-next-line
    const ext = content._commonData._extensions;

    // eslint-disable-next-line
    if ( ext.CESIUM_RTC ) {
        // @ts-ignore: glTF の extensions は生 JSON
        // eslint-disable-next-line
        const center: number[] = ext.CESIUM_RTC.center;
        for ( let i = 0; i < 3; ++i ) {
            center[i] += offset[i];
        }
    }
    else {
        // eslint-disable-next-line
        ext.CESIUM_RTC = { center: [offset[0], offset[1], offset[2]] };
    }
}



} // namespace b3dm



export default b3dm;
