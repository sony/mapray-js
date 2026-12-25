/**
 * 32 bit 浮動小数点数と IEEE 754 binary16 (半精度) のビット列の相互変換
 *
 * WGSL の `pack2x16float` / `unpack2x16float` と同じ表現を CPU で扱う。
 *
 * @internal
 */


const F32 = new Float32Array( 1 );
const U32 = new Uint32Array( F32.buffer );


/**
 * 半精度のビット列へ変換する
 *
 * 最近接偶数へ丸める。半精度で表せない大きさは無限大、小さすぎる値は非正規化数か 0 になる。
 *
 * @return 下位 16 bit に半精度のビット列
 */
export function toFloat16Bits( value: number ): number
{
    F32[0] = value;
    const x    = U32[0];
    const sign = ( x >>> 16 ) & 0x8000;
    const exp  = ( x >>> 23 ) & 0xFF;
    let   mant = x & 0x7FFFFF;

    if ( exp === 0xFF ) {
        // 無限大と NaN。NaN は仮数の上位を残して quiet NaN にする
        return sign | 0x7C00 | ( mant !== 0 ? 0x200 | ( mant >>> 13 ) : 0 );
    }

    const e = exp - 127 + 15;
    if ( e >= 0x1F ) {
        return sign | 0x7C00;
    }
    if ( e <= 0 ) {
        if ( e < -10 ) return sign;
        // 非正規化数
        mant |= 0x800000;
        const shift = 14 - e;
        const half  = 1 << ( shift - 1 );
        const rest  = mant & ( ( 1 << shift ) - 1 );
        let   bits  = mant >>> shift;
        if ( rest > half || ( rest === half && ( bits & 1 ) !== 0 ) ) ++bits;
        return sign | bits;
    }

    let bits = ( e << 10 ) | ( mant >>> 13 );
    const rest = mant & 0x1FFF;
    // 繰り上がりが指数へ伝わっても表現として正しい (最大値を超えれば無限大になる)
    if ( rest > 0x1000 || ( rest === 0x1000 && ( bits & 1 ) !== 0 ) ) ++bits;
    return sign | bits;
}


/**
 * 半精度のビット列を数値へ戻す
 *
 * @param bits - 下位 16 bit に半精度のビット列
 */
export function fromFloat16Bits( bits: number ): number
{
    const sign = ( bits & 0x8000 ) !== 0 ? -1 : 1;
    const exp  = ( bits >>> 10 ) & 0x1F;
    const mant = bits & 0x3FF;
    if ( exp === 0 ) return sign * mant * Math.pow( 2, -24 );
    if ( exp === 0x1F ) return mant !== 0 ? NaN : sign * Infinity;
    return sign * ( 1 + mant / 1024 ) * Math.pow( 2, exp - 15 );
}
