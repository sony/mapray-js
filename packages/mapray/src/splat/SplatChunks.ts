/**
 * splat をチャンクに分け、チャンクの中を描く優先度の順に並べ替える
 *
 * 描画はチャンクごとに先頭から必要な数だけを描く (簡易 LoD)。先頭に重要な splat が来ていれば、
 * 遠くのチャンクを少ない数で描いても絵の大部分が残る。
 *
 * @internal
 */

import { fromFloat16Bits } from "../util/float16";
import { SPLAT_WORDS, shWordsPerSplat, type SplatData } from "./SplatData";


/** 1 チャンクの splat の数の上限 */
export const CHUNK_CAPACITY = 16384;


/**
 * splat をチャンクに分けて並べ替えた内部表現を作る
 *
 * 位置の範囲の長い軸を中央値で割ることを、splat の数が {@link CHUNK_CAPACITY} 以下になるまで繰り返す (kd 分割)。
 * 中央値で割るので、遠くの浮遊ノイズがあってもチャンクの大きさは偏らない。
 *
 * @param data - 読み込んだ内部表現。配列は作り直すので、これの配列は使われなくなる
 */
export function chunkSplats( data: SplatData, capacity: number = CHUNK_CAPACITY ): SplatData
{
    const count = data.count;
    if ( count <= capacity ) {
        return reorder( data, sortedIndices( data, [ 0, count ] ), [ 0, count ] );
    }

    const positions = new Float32Array( data.splats.buffer );
    const order = new Uint32Array( count );
    for ( let i = 0; i < count; ++i ) order[i] = i;

    // 深さ優先で割るので、葉は空間的に近い順に並ぶ。
    // 割る軸を選ぶための子の範囲は、splat を走査し直さず、親の範囲を割った位置で切って求める (走査し直すと深さごとに全 splat を読み直す)
    const leaves: number[] = [];
    const stack: Node[] = [ { begin: 0, end: count, box: boundsOf( positions, order, 0, count ) } ];
    while ( stack.length > 0 ) {
        const { begin, end, box } = stack.pop() as Node;
        if ( end - begin <= capacity ) {
            leaves.push( begin, end );
            continue;
        }
        const axis = longestAxis( box );
        const mid  = ( begin + end ) >>> 1;
        selectNth( positions, order, begin, end, mid, axis );
        const split = positions[order[mid] * SPLAT_WORDS + axis];
        const lower = box.slice();
        const upper = box.slice();
        lower[axis + 3] = split;
        upper[axis]     = split;
        // 後に積んだ方を先に割るので、[begin, mid) を後に積む
        stack.push( { begin: mid, end, box: upper }, { begin, end: mid, box: lower } );
    }

    const ranks = new Uint32Array( count );
    const starts: number[] = [ 0 ];
    let at = 0;
    for ( let l = 0; l < leaves.length; l += 2 ) {
        const begin = leaves[l];
        const end   = leaves[l + 1];
        const local = sortedIndices( data, [ begin, end ], order );
        ranks.set( local, at );
        at += local.length;
        starts.push( at );
    }
    return reorder( data, ranks, starts );
}


interface Node {
    begin: number;
    end:   number;
    /** 位置の範囲 (最小 xyz、最大 xyz) */
    box:   number[];
}


function longestAxis( box: number[] ): number
{
    const dx = box[3] - box[0], dy = box[4] - box[1], dz = box[5] - box[2];
    // NaN の位置を含むと広がりが NaN になる。比較が偽になって 2 (z) に倒れても割る位置は決まるので止まる
    return ( dx >= dy && dx >= dz ) ? 0 : ( dy >= dz ) ? 1 : 2;
}


function boundsOf( positions: Float32Array, order: Uint32Array, begin: number, end: number ): number[]
{
    let x0 = Infinity, y0 = Infinity, z0 = Infinity;
    let x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for ( let i = begin; i < end; ++i ) {
        const b = order[i] * SPLAT_WORDS;
        const x = positions[b], y = positions[b + 1], z = positions[b + 2];
        if ( x < x0 ) x0 = x;
        if ( x > x1 ) x1 = x;
        if ( y < y0 ) y0 = y;
        if ( y > y1 ) y1 = y;
        if ( z < z0 ) z0 = z;
        if ( z > z1 ) z1 = z;
    }
    return [ x0, y0, z0, x1, y1, z1 ];
}


/**
 * quickselect。NaN の位置は比較が常に偽になるので、どちらの側に行っても止まる。
 */
function selectNth( positions: Float32Array, order: Uint32Array, begin: number, end: number, nth: number, axis: number ): void
{
    let lo = begin;
    let hi = end - 1;
    while ( hi > lo ) {
        const pivot = positions[order[( lo + hi ) >>> 1] * SPLAT_WORDS + axis];
        let i = lo;
        let j = hi;
        while ( i <= j ) {
            while ( positions[order[i] * SPLAT_WORDS + axis] < pivot ) ++i;
            while ( positions[order[j] * SPLAT_WORDS + axis] > pivot ) --j;
            if ( i <= j ) {
                const t = order[i]; order[i] = order[j]; order[j] = t;
                ++i;
                --j;
            }
        }
        if ( nth <= j ) hi = j;
        else if ( nth >= i ) lo = i;
        else return;
    }
}


/**
 * 範囲の splat の番号を、描く優先度の高い順に並べる
 *
 * 優先度は「不透明度 × 楕円体の表面積の目安」。大きく濃い splat ほど、遠くで間引いたときに絵へ残る寄与が大きい。
 *
 * @param range - 範囲 `[begin, end)`
 * @param order - 範囲の番号を引く表。省略すると番号そのもの
 */
function sortedIndices( data: SplatData, range: [ number, number ], order?: Uint32Array ): Uint32Array
{
    const [ begin, end ] = range;
    const n = end - begin;
    const words = data.splats;
    const half  = halfTable();
    // 優先度を 27 bit の整数にして番号 (14 bit 以下) と 1 つの float64 に詰め、数値として並べる
    const keys = new Float64Array( n );
    for ( let k = 0; k < n; ++k ) {
        const index = order !== undefined ? order[begin + k] : begin + k;
        const base  = index * SPLAT_WORDS;
        const sx = half[words[base + 3] & 0xFFFF];
        const sy = half[words[base + 3] >>> 16];
        const sz = half[words[base + 4] & 0xFFFF];
        const a  = half[words[base + 4] >>> 16];
        const priority = a * ( sx * sy + sy * sz + sz * sx );
        // 大きさが f16 で無限大の splat は前処理で落ちるので、先頭の枠を取らないよう、優先度を最低にする
        const level = Math.log2( Number.isFinite( priority ) && priority > 0 ? priority : 1e-30 ) + 64;
        const q = Math.round( Math.min( Math.max( level, 0 ), 127 ) * ( 1 << 20 ) );
        keys[k] = ( PRIORITY_LEVELS - q ) * INDEX_SPAN + k;
    }
    keys.sort();
    const result = new Uint32Array( n );
    for ( let k = 0; k < n; ++k ) {
        const local = keys[k] % INDEX_SPAN;
        result[k] = order !== undefined ? order[begin + local] : begin + local;
    }
    return result;
}

/** 半精度のビット列から値を引く表。数百万回戻すので計算せずに引く */
function halfTable(): Float32Array
{
    if ( half_table === null ) {
        half_table = new Float32Array( 65536 );
        for ( let bits = 0; bits < 65536; ++bits ) half_table[bits] = fromFloat16Bits( bits );
    }
    return half_table;
}

let half_table: Float32Array | null = null;


const PRIORITY_LEVELS = 128 * ( 1 << 20 );
const INDEX_SPAN = 1 << 24;


/**
 * 並べた番号の順に作り直す
 *
 * @param ranks  - 新しい並びの k 番目に置く、元の splat の番号
 * @param starts - 新しい並びでのチャンクの区切り
 */
function reorder( data: SplatData, ranks: Uint32Array, starts: number[] ): SplatData
{
    const count  = data.count;
    const src    = data.splats;
    const splats = new Uint32Array( count * SPLAT_WORDS );
    const sh_words = data.sh !== null ? shWordsPerSplat( data.sh_degree ) : 0;
    const sh = data.sh !== null ? new Uint32Array( count * sh_words ) : null;
    const src_sh = data.sh;
    for ( let k = 0; k < count; ++k ) {
        const from = ranks[k] * SPLAT_WORDS;
        const to   = k * SPLAT_WORDS;
        for ( let w = 0; w < SPLAT_WORDS; ++w ) splats[to + w] = src[from + w];
        if ( sh !== null && src_sh !== null ) {
            const sh_from = ranks[k] * sh_words;
            const sh_to   = k * sh_words;
            for ( let w = 0; w < sh_words; ++w ) sh[sh_to + w] = src_sh[sh_from + w];
        }
    }

    // 楕円は 3σ まで描くので、範囲もそこまで広げる。有限でない splat を入れると範囲が無限になるので入れない
    const chunks = starts.length - 1;
    const bounds = new Float32Array( chunks * 6 );
    const positions = new Float32Array( splats.buffer );
    const half = halfTable();
    for ( let c = 0; c < chunks; ++c ) {
        let x0 = Infinity, y0 = Infinity, z0 = Infinity;
        let x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
        for ( let i = starts[c]; i < starts[c + 1]; ++i ) {
            const b = i * SPLAT_WORDS;
            const x = positions[b], y = positions[b + 1], z = positions[b + 2];
            const extent = 3 * Math.max( half[splats[b + 3] & 0xFFFF], half[splats[b + 3] >>> 16], half[splats[b + 4] & 0xFFFF] );
            if ( !( Number.isFinite( x ) && Number.isFinite( y ) && Number.isFinite( z ) && Number.isFinite( extent ) ) ) continue;
            const r = Math.max( extent, 0 );
            if ( x - r < x0 ) x0 = x - r;
            if ( x + r > x1 ) x1 = x + r;
            if ( y - r < y0 ) y0 = y - r;
            if ( y + r > y1 ) y1 = y + r;
            if ( z - r < z0 ) z0 = z - r;
            if ( z + r > z1 ) z1 = z + r;
        }
        bounds.set( [ x0, y0, z0, x1, y1, z1 ], c * 6 );
    }

    return { ...data, splats, sh, chunk_starts: new Uint32Array( starts ), chunk_bounds: bounds };
}
