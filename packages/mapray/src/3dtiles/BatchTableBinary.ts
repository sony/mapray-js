import { styleVector } from "./style/Tiles3DStyleExpression";


const _COMPONENT_BYTES: Record<string, number> = {
    BYTE: 1, UNSIGNED_BYTE: 1,
    SHORT: 2, UNSIGNED_SHORT: 2,
    INT: 4, UNSIGNED_INT: 4, FLOAT: 4,
    DOUBLE: 8,
};


const _NUM_COMPONENTS: Record<string, number> = {
    SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4,
};


function _readComponent( view: DataView, byte_offset: number, component_type: string ): number
{
    switch ( component_type ) {
        case "BYTE":           return view.getInt8( byte_offset );
        case "UNSIGNED_BYTE":  return view.getUint8( byte_offset );
        case "SHORT":          return view.getInt16( byte_offset, true );
        case "UNSIGNED_SHORT": return view.getUint16( byte_offset, true );
        case "INT":            return view.getInt32( byte_offset, true );
        case "UNSIGNED_INT":   return view.getUint32( byte_offset, true );
        case "FLOAT":          return view.getFloat32( byte_offset, true );
        default:               return view.getFloat64( byte_offset, true ); // DOUBLE
    }
}


/**
 * 3D Tiles 1.0 Batch Table の binary body 列を 1 列デコードする。
 * 範囲が `binary` を超える、または型が不正な列は undefined を返す (他の列は読み続けられる)。
 * VEC2 / VEC3 / VEC4 列の要素はスタイル式のベクトル型の印が付いた配列になる。
 *
 * @param descriptor  Batch Table JSON の列の記述 (`byteOffset` / `componentType` / `type`)
 * @param binary  Batch Table の binary body
 * @param count  feature 数 (BATCH_LENGTH)
 */
export function decodeBatchTableBinaryColumn( descriptor: unknown, binary: ArrayBuffer, count: number ): unknown[] | undefined
{
    if ( typeof descriptor !== "object" || descriptor === null ) {
        return undefined;
    }

    const { byteOffset, componentType, type } = descriptor as { byteOffset?: unknown, componentType?: unknown, type?: unknown };

    if ( typeof byteOffset !== "number" || !Number.isInteger( byteOffset ) || byteOffset < 0 ) {
        return undefined;
    }
    if ( typeof componentType !== "string" || typeof type !== "string" ) {
        return undefined;
    }

    // 型名はタイルのデータから来る。`constructor` 等の継承プロパティを幅にしない
    const component_bytes = Object.prototype.hasOwnProperty.call( _COMPONENT_BYTES, componentType ) ? _COMPONENT_BYTES[componentType] : undefined;
    const num_components = Object.prototype.hasOwnProperty.call( _NUM_COMPONENTS, type ) ? _NUM_COMPONENTS[type] : undefined;
    if ( !component_bytes || !num_components ) {
        return undefined;
    }

    const stride = component_bytes * num_components;
    if ( byteOffset + count * stride > binary.byteLength ) {
        return undefined;
    }

    const view = new DataView( binary );
    const result: unknown[] = [];

    for ( let i = 0; i < count; ++i ) {
        const base = byteOffset + i * stride;
        if ( num_components === 1 ) {
            result.push( _readComponent( view, base, componentType ) );
        }
        else {
            const vec: number[] = [];
            for ( let c = 0; c < num_components; ++c ) {
                vec.push( _readComponent( view, base + c * component_bytes, componentType ) );
            }
            // Styling「Variables」: binary の VEC2 / VEC3 / VEC4 列は vec2 / vec3 / vec4 になる
            result.push( styleVector( vec ) );
        }
    }

    return result;
}
