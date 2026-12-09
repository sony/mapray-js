// Mesh からは const enum の値しか使わない。TypeScript がこの import を出力から消すので、
// worker バンドル (GL 環境を持たない) にも Mesh とその GL 依存が入らない。値として使うと入ってしまう。
import Mesh from "./Mesh";


/**
 * {@link Mesh.ComponentType} に対応する型付き配列のコンストラクタ
 * @internal
 */
export interface ComponentArrayConstructor {

    new( buffer: ArrayBuffer, byte_offset?: number, length?: number ): Mesh.ComponentArray;

    new( array: ArrayLike<number> ): Mesh.ComponentArray;

    readonly BYTES_PER_ELEMENT: number;

}


/** 要素型ごとの型付き配列。要素のバイト数はこの表の `BYTES_PER_ELEMENT` を使う */
const COMPONENT_ARRAYS: ReadonlyMap<string, ComponentArrayConstructor> = new Map<string, ComponentArrayConstructor>( [
    [ Mesh.ComponentType.BYTE,           Int8Array ],
    [ Mesh.ComponentType.UNSIGNED_BYTE,  Uint8Array ],
    [ Mesh.ComponentType.SHORT,          Int16Array ],
    [ Mesh.ComponentType.UNSIGNED_SHORT, Uint16Array ],
    [ Mesh.ComponentType.INT,            Int32Array ],
    [ Mesh.ComponentType.UNSIGNED_INT,   Uint32Array ],
    [ Mesh.ComponentType.FLOAT,          Float32Array ],
] );


/** glTF 2.0 の accessor.componentType。INT (5124) は glTF に無い */
const GLTF_COMPONENT_TYPES: ReadonlyMap<number, Mesh.ComponentType> = new Map<number, Mesh.ComponentType>( [
    [ 5120, Mesh.ComponentType.BYTE ],
    [ 5121, Mesh.ComponentType.UNSIGNED_BYTE ],
    [ 5122, Mesh.ComponentType.SHORT ],
    [ 5123, Mesh.ComponentType.UNSIGNED_SHORT ],
    [ 5125, Mesh.ComponentType.UNSIGNED_INT ],
    [ 5126, Mesh.ComponentType.FLOAT ],
] );


/**
 * 要素型に対応する型付き配列のコンストラクタ
 *
 * @param component_type  {@link Mesh.ComponentType} の値 (worker からは文字列で届く)
 * @throws 要素型が {@link Mesh.ComponentType} に無いとき
 * @internal
 */
export function componentArrayType( component_type: string ): ComponentArrayConstructor
{
    const constructor = COMPONENT_ARRAYS.get( component_type );
    if ( !constructor ) {
        throw new Error( `unsupported component type: ${component_type}` );
    }
    return constructor;
}


/**
 * 要素型の 1 要素のバイト数
 *
 * @param component_type  {@link Mesh.ComponentType} の値 (worker からは文字列で届く)
 * @throws 要素型が {@link Mesh.ComponentType} に無いとき
 * @internal
 */
export function componentTypeByteSize( component_type: string ): number
{
    return componentArrayType( component_type ).BYTES_PER_ELEMENT;
}


/**
 * glTF の accessor.componentType から要素型へ変換
 *
 * @throws glTF 2.0 に無い componentType のとき
 * @internal
 */
export function componentTypeFromGltf( gltf_component_type: number ): Mesh.ComponentType
{
    const component_type = GLTF_COMPONENT_TYPES.get( gltf_component_type );
    if ( component_type === undefined ) {
        throw new Error( `unsupported glTF componentType: ${gltf_component_type}` );
    }
    return component_type;
}


/**
 * {@link vertexAttributePacking} が返す、詰めた後の頂点属性の形
 * @internal
 */
export interface VertexAttributePacking {

    /** 詰めた後の要素型 ({@link Mesh.ComponentType} の値) */
    readonly component_type: string;

    /** 詰めた後の成分数 */
    readonly num_components: number;

    /** 頂点データをリパックするときに追加する成分の値。追加する成分がなければ空。 */
    readonly fill: readonly number[];

}


/** 正規化する整数の w 成分の埋め値 (正規化して 1.0) */
const NORMALIZED_ONE: ReadonlyMap<string, number> = new Map<string, number>( [
    [ Mesh.ComponentType.BYTE,           127 ],
    [ Mesh.ComponentType.UNSIGNED_BYTE,  255 ],
    [ Mesh.ComponentType.SHORT,          32767 ],
    [ Mesh.ComponentType.UNSIGNED_SHORT, 65535 ],
] );


/**
 * 頂点属性を WebGPU の頂点フォーマットで読める形へ詰める規則
 *
 * WebGPU は 1 頂点のバイト数が 4 の倍数のフォーマットしか持たず、正規化しない整数を浮動小数で読むフォーマットも無い。
 * - float32: そのまま
 * - 正規化しない整数: float32 へ変える (WebGL2 も浮動小数へ変えて読むので値は同じ)
 * - 正規化する整数: 1 頂点が 4 の倍数のバイト数になるまで成分を足す。足す値は GL が欠けた成分に
 *   入れる値 (y・z は 0、w は 1.0) と同じなので、シェーダが読む値は変わらない
 *
 * @param component_type  {@link Mesh.ComponentType} の値 (worker からは文字列で届く)
 * @param num_components  成分数 (1-4)
 * @param normalized      正規化する整数か
 * @throws 要素型が {@link Mesh.ComponentType} に無いとき
 * @internal
 */
export function vertexAttributePacking( component_type: string,
                                        num_components: number,
                                        normalized: boolean ): VertexAttributePacking
{
    const bytes = componentTypeByteSize( component_type );

    if ( component_type === Mesh.ComponentType.FLOAT ) {
        return { component_type, num_components, fill: [] };
    }
    if ( !normalized ) {
        return { component_type: Mesh.ComponentType.FLOAT, num_components, fill: [] };
    }

    let count = num_components;
    while ( ( count * bytes ) % 4 !== 0 ) ++count;

    const fill: number[] = [];
    for ( let c = num_components; c < count; ++c ) {
        fill.push( c === 3 ? NORMALIZED_ONE.get( component_type )! : 0 );
    }
    return { component_type, num_components: count, fill };
}
