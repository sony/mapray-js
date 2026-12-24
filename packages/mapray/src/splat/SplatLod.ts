/**
 * データごとに描くチャンクと、チャンクの先頭から描く splat の数を決める (簡易 LoD)
 *
 * チャンクの中は描く優先度の順に並んでいる。画面上で小さいチャンクほど少ない数を描く。
 *
 * @internal
 */

import GeoMath, { type Matrix } from "../GeoMath";


/**
 * チャンクの選び方
 */
export interface LodOption {

    /** 画面上の 1 画素あたりに描く splat の数の目安。`Infinity` で全部描き、0 以下なら何も描かない */
    density: number;

    /** 描画先の幅 [px] */
    width: number;

    /** 描画先の高さ [px] */
    height: number;

}


/**
 * データ 1 つ分の選んだ結果
 *
 * 入れ物は使い回す (描画ループで確保しないため)。
 */
export class LodSelection {

    constructor( chunk_count: number )
    {
        this.counts = new Float64Array( chunk_count );
        this.total = 0;
    }


    /** チャンクごとの描く数。視錐台の外は 0 */
    readonly counts: Float64Array;

    /** 描く数の合計 (全部の区間) */
    total: number;

}


/**
 * GPU のバッファ 1 つに収めたチャンクの範囲 (区間) の表
 *
 * 入れ物は使い回す。
 */
export class SegmentTable {

    /**
     * @param first_chunk - 区間の最初のチャンク
     * @param end_chunk   - 区間の最後のチャンクの次
     */
    constructor( readonly first_chunk: number, readonly end_chunk: number )
    {
        this.table = new Uint32Array( ( end_chunk - first_chunk ) * 2 );
        this.visible_chunks = 0;
        this.total = 0;
    }


    /**
     * 描くチャンクごとに (区間でそれより前のチャンクで描く数の合計, チャンクの最初の splat の区間の中での番号) の u32 2 個
     */
    readonly table: Uint32Array;

    /** {@link table} に入っているチャンクの数 */
    visible_chunks: number;

    /** 区間で描く数の合計 */
    total: number;

}


/**
 * チャンクごとの描く数を決める
 *
 * 視錐台は splat の位置の座標系 → クリップの行列の行から取り出す (GL 流のクリップ: −w ≤ x, y, z ≤ w)。
 * 画面上の大きさはチャンクの外接球で見積もる。カメラが外接球の中にいるチャンクは全部描く。
 *
 * @param object_to_clip - splat の位置の座標系 → クリップ
 * @param out            - 結果を書く先。{@link LodSelection.counts} だけを埋める
 */
export function selectChunks( object_to_clip: Matrix,
                              starts:         Uint32Array,
                              bounds:         Float32Array,
                              option:         LodOption,
                              out:            LodSelection ): void
{
    // カメラが外接球の中にいるチャンクを全部描く扱いより先に見る
    if ( !( option.density > 0 ) ) {
        out.counts.fill( 0 );
        return;
    }

    const m = object_to_clip;
    GeoMath.frustumPlanes( m, PLANES );
    // 行 3 の係数。列優先なので行 i は m[i], m[4 + i], m[8 + i], m[12 + i]
    const r3x = m[3], r3y = m[7], r3z = m[11], r3w = m[15];

    // 外接球が画面の横と縦に広がる画素数 (距離 w・半径 1 あたり)。行 0・行 1 の xyz の長さが、球を写した楕円体のその向きの広がり。
    // glb のノードの変換は軸ごとに拡大率が違ってよいので、縦だけで見積もると横に伸びたチャンクを小さく見積もる
    const px_per_unit = Math.max( Math.hypot( m[0], m[4], m[8] ) * 0.5 * option.width,
                                  Math.hypot( m[1], m[5], m[9] ) * 0.5 * option.height );
    const density = option.density;

    const chunks = starts.length - 1;
    const counts = out.counts;
    for ( let c = 0; c < chunks; ++c ) {
        const b  = c * 6;
        // 有限な splat を持たないチャンクは範囲が空。中心と半径が NaN になるので先に除く
        if ( !( bounds[b] <= bounds[b + 3] ) ) {
            counts[c] = 0;
            continue;
        }
        const cx = 0.5 * ( bounds[b]     + bounds[b + 3] );
        const cy = 0.5 * ( bounds[b + 1] + bounds[b + 4] );
        const cz = 0.5 * ( bounds[b + 2] + bounds[b + 5] );
        const radius = 0.5 * Math.hypot( bounds[b + 3] - bounds[b], bounds[b + 4] - bounds[b + 1], bounds[b + 5] - bounds[b + 2] );
        const count  = starts[c + 1] - starts[c];

        let inside = true;
        for ( let p = 0; p < 6 && inside; ++p ) {
            const plane = PLANES[p];
            if ( plane[0] * cx + plane[1] * cy + plane[2] * cz + plane[3] < -radius ) inside = false;
        }
        if ( !inside ) {
            counts[c] = 0;
            continue;
        }

        const w = r3x * cx + r3y * cy + r3z * cz + r3w;
        if ( !( density < Infinity ) || w <= radius * Math.hypot( r3x, r3y, r3z ) ) {
            counts[c] = count;
            continue;
        }
        const r_px = radius * px_per_unit / w;
        counts[c] = Math.min( count, Math.ceil( density * Math.PI * r_px * r_px ) );
    }
}


/**
 * 描く数の合計を `limit` まで減らし、区間の表を作る
 *
 * 先頭のチャンクからの累計を減らして切り捨て、隣との差をチャンクの描く数にする。チャンクごとに切り上げると合計が `limit` を超える。
 * 割合 `limit / wanted` は先に求めず、掛けてから割る。先に求めると、丸めの誤差で合計が `limit` より 1 少なくなることがある。
 *
 * @param limit  - 全部のデータで描く数の合計の上限。`wanted` 以下
 * @param wanted - 全部のデータの `counts` の合計
 * @param counts - チャンクごとの描く数 ({@link LodSelection.counts})。整数
 * @param before - この区間より前の区間の `counts` の合計
 *
 * @return 次の区間の `before`。全部のデータの区間へ順に渡すと、描く数の合計は `limit` を切り捨てた数になる
 */
export function buildTable( starts: Uint32Array, limit: number, wanted: number, counts: Float64Array, out: SegmentTable, before: number = 0 ): number
{
    const table  = out.table;
    const origin = starts[out.first_chunk];
    let visible = 0;
    let total = 0;
    let sum = before;
    for ( let c = out.first_chunk; c < out.end_chunk; ++c ) {
        if ( counts[c] === 0 ) continue;
        const start = Math.floor( sum * limit / wanted );
        sum += counts[c];
        const n = Math.floor( sum * limit / wanted ) - start;
        if ( n === 0 ) continue;
        table[visible * 2]     = total;
        table[visible * 2 + 1] = starts[c] - origin;
        total += n;
        ++visible;
    }
    out.visible_chunks = visible;
    out.total = total;
    return sum;
}


/**
 * チャンクを、splat 1 個あたり `bytes_per_splat` バイトのバッファが `max_bytes` に収まる区間に分ける
 *
 * バッファを 1 つずつバインドするので、上限 (`maxStorageBufferBindingSize`) を超えるデータは区間ごとに投げる。
 *
 * @return 区間の区切りのチャンクの番号 (先頭は 0、末尾はチャンクの数)
 */
export function splitSegments( starts: Uint32Array, bytes_per_splat: number, max_bytes: number ): number[]
{
    const chunks = starts.length - 1;
    const max_splats = Math.floor( max_bytes / bytes_per_splat );
    const bounds = [ 0 ];
    for ( let c = 0; c < chunks; ++c ) {
        const first = starts[bounds[bounds.length - 1]];
        if ( starts[c + 1] - first > max_splats && c > bounds[bounds.length - 1] ) bounds.push( c );
        // 1 チャンクは SH 3 次でも 1 MiB に満たず、WebGPU が保証する上限 128 MiB に収まるので起きない
        if ( starts[c + 1] - starts[c] > max_splats ) {
            throw new Error( "a Gaussian splat chunk does not fit in a storage buffer" );
        }
    }
    bounds.push( chunks );
    return bounds;
}


const PLANES = Array.from( { length: 6 }, () => GeoMath.createVector4() );
