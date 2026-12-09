/**
 * worker → メインへ渡す頂点属性の密バッファ化と、Mesh への upload オプション。
 * COLOR_0 の normalized を落とすと ubyte 色が 0..255 のまま描画され白飛びする。
 */


import { componentArrayType, vertexAttributePacking } from "../MeshComponentType";

export interface PackedVertexAttribute {
    buffer: ArrayBuffer;
    byte_stride: number;
    byte_offset: number;
    num_components: number;
    component_type: string;
    /** glTF accessor.normalized。省略時は false 扱い */
    normalized: boolean;
}


export interface SourceVertexAttribute {
    element_count: number;
    normalized?: boolean;
    buffer: {
        binary: ArrayBuffer;
        byte_offset: number;
        byte_stride: number;
        num_components: number;
        component_type: string;
    };
}


/**
 * 任意 componentType の属性を密バッファへコピーし、{@link vertexAttributePacking} の形へ詰める。
 */
export function packVertexAttribute( attribute: SourceVertexAttribute ): PackedVertexAttribute
{
    const buf = attribute.buffer;
    const count = attribute.element_count;
    const comps = buf.num_components;
    const normalized = attribute.normalized ?? false;
    const SourceArray = componentArrayType( buf.component_type );
    const elem_bytes = comps * SourceArray.BYTES_PER_ELEMENT;
    const tight = new ArrayBuffer( count * elem_bytes );
    const dst = new Uint8Array( tight );
    const src = new Uint8Array( buf.binary );
    const stride = buf.byte_stride;
    const base = buf.byte_offset;

    for ( let i = 0; i < count; ++i ) {
        const s = base + i * stride;
        dst.set( src.subarray( s, s + elem_bytes ), i * elem_bytes );
    }

    const packing = vertexAttributePacking( buf.component_type, comps, normalized );
    const PackedArray = componentArrayType( packing.component_type );
    const packed_comps = packing.num_components;
    const packed_stride = packed_comps * PackedArray.BYTES_PER_ELEMENT;

    let out = tight;
    if ( packing.component_type !== buf.component_type || packed_comps !== comps ) {
        out = new ArrayBuffer( count * packed_stride );
        const values = new SourceArray( tight );
        const packed = new PackedArray( out );
        for ( let i = 0; i < count; ++i ) {
            for ( let c = 0; c < comps; ++c ) {
                packed[i * packed_comps + c] = values[i * comps + c];
            }
            for ( let c = comps; c < packed_comps; ++c ) {
                packed[i * packed_comps + c] = packing.fill[c - comps];
            }
        }
    }

    return {
        buffer: out,
        byte_stride: packed_stride,
        byte_offset: 0,
        num_components: packed_comps,
        component_type: packing.component_type,
        normalized,
    };
}


/**
 * Mesh.Initializer#addAttribute に渡すオプションを組み立てる。
 */
export function meshAttributeOptions( attribute: {
    byte_stride: number;
    byte_offset: number;
    normalized?: boolean;
} ): { byte_stride: number; byte_offset: number; normalized: boolean }
{
    return {
        byte_stride: attribute.byte_stride,
        byte_offset: attribute.byte_offset,
        normalized: attribute.normalized ?? false,
    };
}

