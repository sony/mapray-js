/**
 * 頂点属性を WebGPU の頂点フォーマットに対応付ける
 *
 * WebGPU には符号付きの `INT_2_10_10_10_REV` に対応する頂点フォーマットがないため、
 * 地形メッシュの法線は `uint32` として読み込み、WGSL で各成分を取り出す。
 *
 * @internal
 */

import Mesh from "../Mesh";


/** 要素型ごとのバイト数と WebGPU フォーマットの接頭辞 */
const COMPONENT_INFO: { [ctype: string]: { bytes: number, plain: string, norm: string | null } } = {
    "@@_BYTE":           { bytes: 1, plain: "sint8",   norm: "snorm8" },
    "@@_UNSIGNED_BYTE":  { bytes: 1, plain: "uint8",   norm: "unorm8" },
    "@@_SHORT":          { bytes: 2, plain: "sint16",  norm: "snorm16" },
    "@@_UNSIGNED_SHORT": { bytes: 2, plain: "uint16",  norm: "unorm16" },
    "@@_INT":            { bytes: 4, plain: "sint32",  norm: null },
    "@@_UNSIGNED_INT":   { bytes: 4, plain: "uint32",  norm: null },
    "@@_FLOAT":          { bytes: 4, plain: "float32", norm: null },
};


/** WebGPU では 32 ビット未満の成分を 3 つ持つフォーマットは使えない */
const NARROW_COMPONENT_COUNTS = [ 1, 2, 4 ];

const WIDE_COMPONENT_COUNTS = [ 1, 2, 3, 4 ];


class VertexLayout {

    private constructor() {}


    /**
     * 要素型と成分数から WebGPU の頂点フォーマットを求める
     *
     * @param component_type - 要素型
     * @param num_components - 成分数 (1～4)
     * @param normalized     - 整数の成分を正規化するか
     *
     * @return WebGPU の `GPUVertexFormat` 文字列
     *
     * @throws Error
     * 要素型、成分数、正規化の指定に対応する WebGPU フォーマットがない場合
     */
    static toFormat( component_type: Mesh.ComponentType,
                     num_components: number,
                     normalized:     boolean ): string
    {
        const info = COMPONENT_INFO[component_type];
        if ( info === undefined ) {
            throw new Error( `mapray: unsupported component type: ${component_type}` );
        }

        if ( normalized && info.norm === null ) {
            throw new Error(
                `mapray: WebGPU has no normalized 32-bit vertex format ` +
                `(${component_type} normalized). Feed float32 instead.` );
        }

        const counts = ( info.bytes < 4 ) ? NARROW_COMPONENT_COUNTS : WIDE_COMPONENT_COUNTS;
        if ( !counts.includes( num_components ) ) {
            throw new Error(
                `mapray: WebGPU has no ${num_components}-component vertex format for ` +
                `${component_type.replace( /^@@_/, "" )}. Pad the data to ${VertexLayout._nextValidCount( counts, num_components )} components.` );
        }

        const prefix = normalized ? info.norm as string : info.plain;
        return ( num_components === 1 ) ? prefix : `${prefix}x${num_components}`;
    }


    /**
     * 頂点フォーマットのバイト数
     *
     * @param format - `GPUVertexFormat` 文字列
     */
    static formatByteSize( format: string ): number
    {
        const { bits, count } = VertexLayout._parseFormat( format );
        return ( bits >> 3 ) * count;
    }


    /**
     * 頂点フォーマットの成分の数
     *
     * @param format - `GPUVertexFormat` 文字列
     */
    static formatComponentCount( format: string ): number
    {
        return VertexLayout._parseFormat( format ).count;
    }


    /** `GPUVertexFormat` 文字列を、1 成分のビット数と成分の数に分ける */
    private static _parseFormat( format: string ): { bits: number, count: number }
    {
        const m = format.match( /^([a-z]+)(\d+)(?:x(\d))?$/ );
        if ( !m ) {
            throw new Error( `mapray: unknown vertex format: ${format}` );
        }
        return { bits: parseInt( m[2], 10 ), count: m[3] ? parseInt( m[3], 10 ) : 1 };
    }


    /**
     * 頂点属性のストライドとバイトオフセットが WebGPU のアライメント要件を満たすか検査する。
     * WebGPU のパイプラインを作るときだけ呼び出す。
     *
     * @throws Error
     * 制約を満たさないとき
     */
    static validateAttribute( attribute: VertexLayout.Attribute ): void
    {
        const { format, byte_offset, byte_stride, name } = attribute;
        const label = name ?? format;
        const size  = VertexLayout.formatByteSize( format );

        if ( byte_stride % 4 !== 0 ) {
            throw new Error(
                `mapray: vertex stride of '${label}' must be a multiple of 4, got ${byte_stride}. ` +
                `Pad the vertex data.` );
        }
        const offset_align = Math.min( 4, size );
        if ( byte_offset % offset_align !== 0 ) {
            throw new Error(
                `mapray: vertex offset of '${label}' must be a multiple of ${offset_align}, got ${byte_offset}.` );
        }
    }


    private static _nextValidCount( counts: number[], num_components: number ): number
    {
        for ( const c of counts ) {
            if ( c >= num_components ) return c;
        }
        return counts[counts.length - 1];
    }

}


namespace VertexLayout {

/**
 * {@link VertexLayout.validateAttribute} に渡す属性
 */
export interface Attribute {

    /** `GPUVertexFormat` 文字列 */
    format: string;

    /** 頂点バッファ先頭からのバイトオフセット */
    byte_offset: number;

    /** 頂点間のバイトストライド */
    byte_stride: number;

    /** エラーメッセージ用の名前 */
    name?: string;

}

} // namespace VertexLayout


export default VertexLayout;
