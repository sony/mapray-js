// Mesh からは const enum の値しか使わない (worker バンドルに Mesh の GL 依存を入れないため)
import Mesh from "../Mesh";
import { componentTypeByteSize } from "../MeshComponentType";


/** glTF 2.0 が indices accessor に許す componentType */
const INDEX_COMPONENT_TYPES: readonly string[] = [
    Mesh.ComponentType.UNSIGNED_BYTE,
    Mesh.ComponentType.UNSIGNED_SHORT,
    Mesh.ComponentType.UNSIGNED_INT,
];


/**
 * INDEX accessor の範囲だけを切り出したバッファを返す
 *
 * GLB BIN チャンク全体 (埋め込み画像含む) を GPU に載せないための前処理。
 *
 * @param binary  glTF buffer 全体
 * @param byte_offset  accessor 先頭バイト
 * @param num_indices  インデックス数
 * @param component_type  Mesh.ComponentType 文字列
 */
export function sliceIndexAccessor(
    binary: ArrayBuffer,
    byte_offset: number,
    num_indices: number,
    component_type: string
): ArrayBuffer
{
    if ( INDEX_COMPONENT_TYPES.indexOf( component_type ) < 0 ) {
        throw new Error( "unsupported index component_type: " + component_type );
    }

    const elem_size = componentTypeByteSize( component_type );

    const byte_length = num_indices * elem_size;
    const end = byte_offset + byte_length;

    if ( byte_offset < 0 || end > binary.byteLength ) {
        throw new Error( "index accessor range is out of buffer" );
    }

    // 既に密ならコピーを避ける
    if ( byte_offset === 0 && byte_length === binary.byteLength ) {
        return binary;
    }

    return binary.slice( byte_offset, end );
}


/**
 * 8 bit のインデックスを 16 bit へ広げる。WebGPU のインデックスは 16 bit と 32 bit だけ
 *
 * @param buffer  密に詰めたインデックス
 * @param component_type  Mesh.ComponentType 文字列
 * @return 広げたインデックスと要素型。8 bit でなければ引数のまま
 */
export function widenIndexBuffer( buffer: ArrayBuffer, component_type: string ): { buffer: ArrayBuffer, component_type: string }
{
    if ( component_type !== Mesh.ComponentType.UNSIGNED_BYTE ) {
        return { buffer, component_type };
    }
    return {
        buffer: Uint16Array.from( new Uint8Array( buffer ) ).buffer as ArrayBuffer,
        component_type: Mesh.ComponentType.UNSIGNED_SHORT,
    };
}


/**
 * MeshBinary.indices を GPU 転送用に密バッファへ正規化する
 */
export function tightenIndexBuffer( indices: {
    buffer: ArrayBuffer;
    byte_offset: number;
    num_indices: number;
    component_type: string;
} ): {
    buffer: ArrayBuffer;
    byte_offset: number;
    num_indices: number;
    component_type: string;
}
{
    const buffer = sliceIndexAccessor(
        indices.buffer,
        indices.byte_offset,
        indices.num_indices,
        indices.component_type
    );

    return {
        buffer,
        byte_offset: 0,
        num_indices: indices.num_indices,
        component_type: indices.component_type,
    };
}
