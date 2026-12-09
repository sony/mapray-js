interface FloatAccessor {
    componentType: number;
    count: number;
    byteOffset: number;
    bufferView: { byteOffset: number; byteStride?: number; buffer: { binary: ArrayBuffer | null } };
}


interface SkinAccessors {
    inverse_bind_matrices: FloatAccessor | null;
    joints: number[];
}


/**
 * float アクセサを Float32Array で読み出す (密配置前提)
 *
 * componentType が FLOAT 以外 (正規化整数の rotation 出力など) または非密配置なら null。
 */
export function readFloatAccessor( accessor: FloatAccessor, num_components: number ): Float32Array | null
{
    const GL_FLOAT = 5126;
    if ( accessor.componentType !== GL_FLOAT ) {
        return null;
    }
    const view = accessor.bufferView;
    const binary = view.buffer.binary;
    const packed_stride = num_components * Float32Array.BYTES_PER_ELEMENT;
    if ( !binary || ( view.byteStride && view.byteStride !== packed_stride ) ) {
        return null;
    }
    return new Float32Array( binary, accessor.byteOffset + view.byteOffset,
                             accessor.count * num_components );
}


/**
 * skin の逆バインド行列を、ジョイントごとに 16 要素 (列優先) で並べて読み出す
 *
 * inverseBindMatrices を省いた skin は glTF の規定どおり単位行列とする。読めないときは null。
 */
export function readInverseBindMatrices( skin: SkinAccessors ): Float32Array | null
{
    const length = skin.joints.length * 16;
    if ( skin.inverse_bind_matrices === null ) {
        const out = new Float32Array( length );
        for ( let i = 0; i < length; i += 16 ) {
            out[i] = out[i + 5] = out[i + 10] = out[i + 15] = 1;
        }
        return out;
    }
    const matrices = readFloatAccessor( skin.inverse_bind_matrices, 16 );
    if ( matrices === null || matrices.length < length ) {
        return null;
    }
    return matrices.slice( 0, length );
}
