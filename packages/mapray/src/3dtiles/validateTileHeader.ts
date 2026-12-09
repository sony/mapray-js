import { validateGlbLayout } from "../gltf/validateGlbHeader";


/**
 * b3dm のヘッダと本体の長さの整合を、解析器へ渡す前に調べる。
 *
 * 根拠は 3D Tiles「Batched 3D Model」(Header / Padding)。
 */


const B3DM_MAGIC = 0x6D643362;  // "b3dm"
const B3DM_VERSION = 1;
const B3DM_HEADER_SIZE = 28;


/**
 * b3dm。各セクション長の合計が `byteLength` に収まり、残りが glb で始まること。
 * glb の後ろの 0 埋めは Padding の節が許すので受ける。
 * @returns 食い違いの説明。問題なければ undefined
 */
export function validateB3dmHeader( buffer: ArrayBuffer ): string | undefined
{
    if ( buffer.byteLength < B3DM_HEADER_SIZE ) {
        return `b3dm: ${buffer.byteLength} bytes is shorter than the ${B3DM_HEADER_SIZE}-byte header`;
    }
    const view = new DataView( buffer );
    if ( view.getUint32( 0, true ) !== B3DM_MAGIC ) {
        return "b3dm: magic is not \"b3dm\"";
    }
    const version = view.getUint32( 4, true );
    if ( version !== B3DM_VERSION ) {
        return `b3dm: version ${version} is not ${B3DM_VERSION}`;
    }
    const byte_length = view.getUint32( 8, true );
    if ( byte_length !== buffer.byteLength ) {
        return `b3dm: byteLength ${byte_length} does not match the ${buffer.byteLength} bytes received`;
    }

    const feature_table_json = view.getUint32( 12, true );
    const feature_table_binary = view.getUint32( 16, true );
    const batch_table_json = view.getUint32( 20, true );
    const batch_table_binary = view.getUint32( 24, true );
    if ( batch_table_json === 0 && batch_table_binary !== 0 ) {
        return `b3dm: batchTableBinaryByteLength ${batch_table_binary} without a Batch Table JSON`;
    }

    const glb_start = B3DM_HEADER_SIZE + feature_table_json + feature_table_binary + batch_table_json + batch_table_binary;
    if ( glb_start > byte_length ) {
        return `b3dm: the table sections end at ${glb_start}, beyond byteLength ${byte_length}`;
    }
    return validateGlbLayout( view, glb_start, byte_length - glb_start, true );
}


/**
 * b3dm に埋め込まれた glb の範囲 (先頭オフセットと header の `length`)
 *
 * {@link validateB3dmHeader} を通した後に呼ぶ。
 *
 * @param buffer  b3dm 全体
 */
export function b3dmGlbRange( buffer: ArrayBuffer ): { start: number, length: number }
{
    const view = new DataView( buffer );
    const start = B3DM_HEADER_SIZE + view.getUint32( 12, true ) + view.getUint32( 16, true )
                + view.getUint32( 20, true ) + view.getUint32( 24, true );
    return { start, length: view.getUint32( start + 8, true ) };
}
