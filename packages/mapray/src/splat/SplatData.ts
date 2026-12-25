/**
 * Gaussian splat の内部表現
 *
 * GPU の storage バッファへそのまま送る形で持つ。
 *
 * 1 splat は {@link SPLAT_WORDS} 個の u32:
 *
 * | word | 中身 |
 * | ---- | ---- |
 * | 0..2 | 位置 (f32 × 3、splat の位置の座標系) |
 * | 3    | 大きさ x, y (f16 × 2、線形) |
 * | 4    | 大きさ z, 不透明度 (f16 × 2) |
 * | 5    | 回転 (四元数の smallest three、2 + 10 × 3 bit) |
 * | 6    | 色 r, g (f16 × 2、SH 0 次の色。0〜1 の外も持つ) |
 * | 7    | 色 b (f16)、上位 16 bit は未使用 |
 *
 * 共分散ではなく大きさと回転で持つのは、mm 単位の splat の分散が f16 の非正規化数の域に入り精度が落ちるため。
 *
 * SH の 1 次以上の係数は別の配列に、splat ごとに u32 を {@link shWordsPerSplat} 個ずつ持つ。
 * 係数は u8 (値 = (u8 − 128) / 128) で、係数番号が外側・色の成分が内側に並ぶ (k × 3 + c)。
 *
 * @internal
 */

import { toFloat16Bits } from "../util/float16";


/** 1 splat の u32 の数 */
export const SPLAT_WORDS = 8;


/** 扱う SH の最大次数 */
export const MAX_SH_DEGREE = 3;


/** SH 0 次の基底の係数 */
export const SH_C0 = 0.28209479177387814;


/** SH の 1 次以上の係数の数 (色の成分ごと) */
export function shCoefficientCount( degree: number ): number
{
    return ( degree + 1 ) * ( degree + 1 ) - 1;
}


/** splat 1 個の SH の u32 の数 */
export function shWordsPerSplat( degree: number ): number
{
    return Math.ceil( shCoefficientCount( degree ) * 3 / 4 );
}


/**
 * splat の集まり
 */
export interface SplatData {

    /** splat の数 */
    count: number;

    /** 持っている SH の次数 */
    sh_degree: number;

    /**
     * Mip-Splatting のように、低域フィルタで広げた分の不透明度を補う前提で学習されたか
     */
    antialiased: boolean;

    /** u32 × ({@link SPLAT_WORDS} × {@link count}) */
    splats: Uint32Array;

    /** SH の 1 次以上の係数。{@link sh_degree} が 0 なら `null` */
    sh: Uint32Array | null;

    /**
     * 色 (SH を評価した値) が線形か。偽なら表示用の sRGB の符号化をした値
     */
    linear_color: boolean;

    /**
     * splat のデータの座標系から元データの座標系 (x が右・y が下・z が前) への変換 (列優先の 4 × 4)。`null` なら同じ座標系
     *
     * 位置・範囲・チャンクの範囲はデータの座標系で持つ。glb ではノードの変換をデータへ焼き込まずにここへ置く。
     * 焼き込むと、回転に合わせて SH の係数も回す必要があるため。
     */
    transform: Float64Array | null;

    /** 出典 (glb の `asset.copyright`)。無ければ `null` */
    copyright: string | null;

    /** 位置の範囲 (データの座標系) */
    bounds_min: [ number, number, number ];

    /** 位置の範囲 (データの座標系) */
    bounds_max: [ number, number, number ];

    /**
     * チャンクの区切り。チャンク c の splat は `[chunk_starts[c], chunk_starts[c + 1])` にある。要素数はチャンクの数 + 1
     *
     * チャンクは空間的にまとまった splat の集まりで、中は描く優先度の高い順に並ぶ。
     */
    chunk_starts: Uint32Array;

    /**
     * チャンクごとの、splat の 3σ の広がりを含む範囲 (最小 xyz、最大 xyz の 6 個ずつ。データの座標系)
     *
     * 位置か大きさが有限でない splat は含めない。そのような splat しか無いチャンクの範囲は空 (最小 > 最大)。
     */
    chunk_bounds: Float32Array;

}


/**
 * {@link SplatData} を属性ごとに書き込む
 *
 * SPZ は属性ごとにまとめて流れてくるので、splat ごとの u32 を f16 (16 bit) 単位で書けるようにしてある。
 */
export class SplatPacker {

    constructor( count: number, sh_degree: number )
    {
        this.count     = count;
        this.sh_degree = sh_degree;
        this.splats    = new Uint32Array( count * SPLAT_WORDS );
        this._f32      = new Float32Array( this.splats.buffer );
        this._u16      = new Uint16Array( this.splats.buffer );
        this._sh_words = shWordsPerSplat( sh_degree );
        this._sh_bytes = this._sh_words * 4;
        this.sh        = sh_degree > 0 ? new Uint32Array( count * this._sh_words ) : null;
        this._sh_u8    = this.sh !== null ? new Uint8Array( this.sh.buffer ) : null;
        // 128 は値 0。書かれなかった係数が色を変えないようにする
        this._sh_u8?.fill( 128 );
        this._min = [  Infinity,  Infinity,  Infinity ];
        this._max = [ -Infinity, -Infinity, -Infinity ];
    }


    readonly count: number;

    readonly sh_degree: number;

    readonly splats: Uint32Array;

    readonly sh: Uint32Array | null;


    setPosition( i: number, x: number, y: number, z: number ): void
    {
        const base = i * SPLAT_WORDS;
        const f32  = this._f32;
        f32[base]     = x;
        f32[base + 1] = y;
        f32[base + 2] = z;
        const min = this._min;
        const max = this._max;
        if ( x < min[0] ) min[0] = x;
        if ( y < min[1] ) min[1] = y;
        if ( z < min[2] ) min[2] = z;
        if ( x > max[0] ) max[0] = x;
        if ( y > max[1] ) max[1] = y;
        if ( z > max[2] ) max[2] = z;
    }


    /** 大きさ (線形の標準偏差) */
    setScale( i: number, sx: number, sy: number, sz: number ): void
    {
        const h = ( i * SPLAT_WORDS + 3 ) * 2;
        const u16 = this._u16;
        u16[h]     = toFloat16Bits( sx );
        u16[h + 1] = toFloat16Bits( sy );
        u16[h + 2] = toFloat16Bits( sz );
    }


    /** 不透明度 [0, 1] */
    setAlpha( i: number, alpha: number ): void
    {
        this._u16[( i * SPLAT_WORDS + 4 ) * 2 + 1] = toFloat16Bits( alpha );
    }


    /** 回転。正規化していなくてよい */
    setRotation( i: number, x: number, y: number, z: number, w: number ): void
    {
        this.splats[i * SPLAT_WORDS + 5] = packQuaternion( x, y, z, w );
    }


    /** SH 0 次の色 (0.5 + {@link SH_C0} × DC 係数) */
    setColor( i: number, r: number, g: number, b: number ): void
    {
        const h = ( i * SPLAT_WORDS + 6 ) * 2;
        const u16 = this._u16;
        u16[h]     = toFloat16Bits( r );
        u16[h + 1] = toFloat16Bits( g );
        u16[h + 2] = toFloat16Bits( b );
    }


    /**
     * SH の 1 次以上の係数
     *
     * @param k         - 係数の番号 (0 始まり、1 次の最初が 0)
     * @param channel   - 色の成分 (0: r, 1: g, 2: b)
     */
    setSh( i: number, k: number, channel: number, value: number ): void
    {
        const q = Math.round( value * 128 + 128 );
        ( this._sh_u8 as Uint8Array )[i * this._sh_bytes + k * 3 + channel] = q < 0 ? 0 : q > 255 ? 255 : q;
    }


    /** 書き終えた内容。全体を 1 つのチャンクとし、その範囲は中心だけで作る */
    finish( antialiased: boolean ): SplatData
    {
        const empty = this.count === 0;
        const min: [ number, number, number ] = empty ? [ 0, 0, 0 ] : [ this._min[0], this._min[1], this._min[2] ];
        const max: [ number, number, number ] = empty ? [ 0, 0, 0 ] : [ this._max[0], this._max[1], this._max[2] ];
        return {
            count:        this.count,
            sh_degree:    this.sh_degree,
            antialiased,
            linear_color: false,
            transform:    null,
            copyright:    null,
            splats:       this.splats,
            sh:           this.sh,
            bounds_min:   min,
            bounds_max:   max,
            chunk_starts: new Uint32Array( [ 0, this.count ] ),
            chunk_bounds: new Float32Array( [ ...min, ...max ] ),
        };
    }


    private readonly _f32: Float32Array;
    private readonly _u16: Uint16Array;
    private readonly _sh_u8: Uint8Array | null;
    private readonly _sh_words: number;
    private readonly _sh_bytes: number;
    private readonly _min: number[];
    private readonly _max: number[];

}


const SQRT2 = Math.SQRT2;


/**
 * 四元数 (x, y, z, w) を 32 bit へ詰める (smallest three)
 *
 * 絶対値が最大の成分の番号を上位 2 bit に置き、その成分を正にそろえたうえで残り 3 成分を 10 bit ずつ持つ。
 * 残りの成分は [−1/√2, 1/√2] に収まる。
 */
export function packQuaternion( x: number, y: number, z: number, w: number ): number
{
    let len = Math.sqrt( x * x + y * y + z * z + w * w );
    if ( !( len > 0 ) ) {
        x = 0; y = 0; z = 0; w = 1; len = 1;
    }
    const q = [ x / len, y / len, z / len, w / len ];
    let largest = 0;
    for ( let i = 1; i < 4; ++i ) {
        if ( Math.abs( q[i] ) > Math.abs( q[largest] ) ) largest = i;
    }
    const sign = q[largest] < 0 ? -1 : 1;
    let bits = largest << 30;
    let shift = 20;
    for ( let i = 0; i < 4; ++i ) {
        if ( i === largest ) continue;
        const u = Math.round( ( sign * q[i] * SQRT2 + 1 ) * 0.5 * 1023 );
        bits |= ( u < 0 ? 0 : u > 1023 ? 1023 : u ) << shift;
        shift -= 10;
    }
    return bits >>> 0;
}


/**
 * 学習時の不透明度 (シグモイドを通す前) を [0, 1] へ
 *
 * 実データには ±∞ や NaN が混じる。NaN は描かれない 0 にする。
 */
export function sigmoid( x: number ): number
{
    const a = 1 / ( 1 + Math.exp( -x ) );
    return a === a ? a : 0;
}
