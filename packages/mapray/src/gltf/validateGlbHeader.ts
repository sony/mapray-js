/**
 * glb のヘッダとチャンク配置の整合を、解析器へ渡す前に調べる。
 *
 * 根拠は glTF 2.0「Binary glTF Layout」(Header / Chunks)。
 */


const GLB_MAGIC = 0x46546C67;   // "glTF"
const GLB_VERSION = 2;
const GLB_HEADER_SIZE = 12;
const GLB_CHUNK_HEADER_SIZE = 8;
const GLB_CHUNK_JSON = 0x4E4F534A;
const GLB_CHUNK_BIN = 0x004E4942;


/**
 * 単体の glb。`length` はバッファ長と一致しなければならない。
 * @returns 食い違いの説明。問題なければ undefined
 */
export function validateGlbHeader( buffer: ArrayBuffer ): string | undefined
{
    return validateGlbLayout( new DataView( buffer ), 0, buffer.byteLength, false );
}



/**
 * `start` から始まる glb の配置を調べる (b3dm に埋め込まれた glb も対象)。
 *
 * @param allow_trailing  `length` の後ろに余りがあってよいか (b3dm の 0 埋め)
 */
export function validateGlbLayout( view: DataView, start: number, available: number, allow_trailing: boolean ): string | undefined
{
    if ( available < GLB_HEADER_SIZE ) {
        return `glb: ${available} bytes is shorter than the ${GLB_HEADER_SIZE}-byte header`;
    }
    if ( view.getUint32( start, true ) !== GLB_MAGIC ) {
        return "glb: magic is not \"glTF\"";
    }
    const version = view.getUint32( start + 4, true );
    if ( version !== GLB_VERSION ) {
        return `glb: version ${version} is not ${GLB_VERSION}`;
    }
    const length = view.getUint32( start + 8, true );
    if ( length > available ) {
        return `glb: length ${length} exceeds the ${available} bytes received`;
    }
    if ( !allow_trailing && length !== available ) {
        return `glb: length ${length} does not match the ${available} bytes received`;
    }
    if ( length < GLB_HEADER_SIZE + GLB_CHUNK_HEADER_SIZE ) {
        return `glb: length ${length} leaves no room for the JSON chunk`;
    }

    let offset = GLB_HEADER_SIZE;
    let chunk_index = 0;
    while ( offset < length ) {
        if ( offset + GLB_CHUNK_HEADER_SIZE > length ) {
            return `glb: chunk header at ${offset} runs past length ${length}`;
        }
        const chunk_length = view.getUint32( start + offset, true );
        const chunk_type = view.getUint32( start + offset + 4, true );
        const chunk_end = offset + GLB_CHUNK_HEADER_SIZE + chunk_length;
        if ( chunk_end > length ) {
            return `glb: chunk ${chunk_index} (${chunk_length} bytes at ${offset}) runs past length ${length}`;
        }
        if ( chunk_length % 4 !== 0 ) {
            return `glb: chunk ${chunk_index} length ${chunk_length} is not a multiple of 4`;
        }
        if ( chunk_index === 0 && chunk_type !== GLB_CHUNK_JSON ) {
            return "glb: the first chunk is not the JSON chunk";
        }
        if ( chunk_index > 0 && chunk_type === GLB_CHUNK_JSON ) {
            return `glb: chunk ${chunk_index} is a second JSON chunk`;
        }
        if ( chunk_type === GLB_CHUNK_BIN && chunk_index !== 1 ) {
            return `glb: the BIN chunk is chunk ${chunk_index}, not the second chunk`;
        }
        offset = chunk_end;
        ++chunk_index;
    }
    return undefined;
}
