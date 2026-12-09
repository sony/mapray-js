import type { Matrix } from "./GeoMath";
import ShadowCasterCulling from "./ShadowCasterCulling";
import { CSM_CASCADE_COUNT } from "./ShaderConstants";


/**
 * シーングラフの 1 回のトラバーサルで可視判定を行う視錐台 (視体積) のセット
 *
 * ビュー 0 はメインカメラ、ビュー 1 + i はシャドウカスケード i に対応する。判定結果は、ビュー v と交差する場合に bit v を立てたビットマスクで表す。
 * 各平面は内向き法線を持つ `[nx, ny, nz, w]` で表され、点 p の符号付き距離 (m) は `n·p + w` となる。ビュー v の平面は
 * `planes` 配列の平面インデックス `[offsets[v], offsets[v] + counts[v])` に格納される。`counts[v]` が 0 のビューは全空間 (カリングなし) を表す。
 *
 * @internal
 */
interface CullViews {

    /** 平面配列 (1 平面あたり 4 要素、最大 {@link CullViews.MAX_PLANES} 枚分) */
    readonly planes: Float64Array;

    /** 各ビューの先頭平面インデックス */
    readonly offsets: Int32Array;

    /** 各ビューの平面数 */
    readonly counts: Int32Array;

    /** 有効なビュー数 */
    count: number;

}


/**
 * @internal
 */
namespace CullViews {

/** メインカメラの視錐台平面数 (near, far, left, right, bottom, top) */
export const MAIN_PLANES = 6;

/**
 * シャドウカスケードの視体積平面数 (left, right, bottom, top, far)
 *
 * 光源側 (near) の平面は設けない。カスケードの視体積より光源側にあるシャドウキャスタも視体積内へ影を落とすためである
 * ({@link ShadowCasterCulling.aabbAffectsCascade} と同様)。
 */
export const CASCADE_PLANES = 5;

/** ビュー数の上限 (ビットマスクは 8 bit に収まる) */
export const MAX_VIEWS = 1 + CSM_CASCADE_COUNT;

/** 平面総数の上限 */
export const MAX_PLANES = MAIN_PLANES + CASCADE_PLANES * CSM_CASCADE_COUNT;


/**
 * 空の視錐台セット (ビュー数 0) を生成する
 *
 * ビュー v の平面は `planes` の平面インデックス `offsets[v]` から格納される。`offsets` は生成時に固定される (ビュー 0 は 0、ビュー 1+i は `MAIN_PLANES + CASCADE_PLANES * i`)。
 */
export function create(): CullViews
{
    const offsets = new Int32Array( MAX_VIEWS );
    for ( let v = 1; v < MAX_VIEWS; ++v ) {
        offsets[v] = MAIN_PLANES + ( v - 1 ) * CASCADE_PLANES;
    }
    return {
        planes:  new Float64Array( 4 * MAX_PLANES ),
        offsets,
        counts:  new Int32Array( MAX_VIEWS ),
        count:   0,
    };
}


/**
 * 全ビューのビットを立てたビットマスク
 *
 * カリング対象外 (バウンディングスフィアなし・全空間) の要素が全ビューに含まれることを表す。
 */
export const ALL_MASK = ( 1 << MAX_VIEWS ) - 1;


/** いずれのビューも平面を持たない (任意の位置の要素が全ビューに含まれる) かどうかを判定する */
export function isUnbounded( views: CullViews ): boolean
{
    for ( let v = 0; v < views.count; ++v ) {
        if ( views.counts[v] > 0 ) return false;
    }
    return true;
}


/** 1 枚以上の平面を持つビューの数を返す */
export function boundedCount( views: CullViews ): number
{
    let count = 0;
    for ( let v = 0; v < views.count; ++v ) {
        if ( views.counts[v] > 0 ) ++count;
    }
    return count;
}


/**
 * 球 (中心 x, y, z、半径 radius [m]、平面と同じ座標系) が交差しうるビューのビットマスクを返す。いずれかの平面の外側に完全に外れるビューのビットは 0 となる。
 *
 * @param views   視錐台セット
 * @param x       球の中心 X
 * @param y       球の中心 Y
 * @param z       球の中心 Z
 * @param radius  球の半径 (m)
 */
export function sphereMask( views: CullViews, x: number, y: number, z: number, radius: number ): number
{
    const planes = views.planes;
    let mask = 0;
    for ( let v = 0; v < views.count; ++v ) {
        let inside = true;
        for ( let k = 0, o = views.offsets[v] * 4; k < views.counts[v]; ++k, o += 4 ) {
            if ( planes[o] * x + planes[o + 1] * y + planes[o + 2] * z + planes[o + 3] < -radius ) {
                inside = false;
                break;
            }
        }
        if ( inside ) mask |= 1 << v;
    }
    return mask;
}


/**
 * 全平面の検査を表す 32 bit ビットマスク定数
 *
 * 全ビットが 1 のため、平面数が 32 枚を超えてビットシフトが巡回しても全平面が対象となる。
 * {@link PLANE_BITS_FIT} が `false` の場合も、この定数を渡すことで全平面を検査できる。
 */
export const ALL_PLANES = -1;

/** 平面総数が 32 以下であり、平面インデックスのビット集合を 32 bit 整数で表現できるかどうか */
export const PLANE_BITS_FIT = MAX_PLANES <= 32;


/**
 * 球がビュー v の平面のうち、`bits` で指定された平面のいずれの外側にも完全に外れていないかを判定する
 *
 * 平面方程式の評価は {@link sphereMask} と同一の演算順序であるため、`bits` でビットが立っていない平面の内側にあることが呼び出し側で保証されていれば、結果は `sphereMask` の bit v と一致する。
 *
 * @param views   視錐台セット
 * @param v       ビュー番号
 * @param x       球の中心 X
 * @param y       球の中心 Y
 * @param z       球の中心 Z
 * @param radius  球の半径 (m)
 * @param bits    検査対象とする平面インデックスのビットマスク
 */
export function sphereInView( views: CullViews, v: number, x: number, y: number, z: number, radius: number, bits: number ): boolean
{
    const first = views.offsets[v];
    const count = views.counts[v];
    if ( ( bits & ( ( ( 1 << count ) - 1 ) << first ) ) === 0 ) return true;
    const planes = views.planes;
    for ( let k = 0, o = first * 4; k < count; ++k, o += 4 ) {
        if ( ( bits & ( 1 << ( first + k ) ) ) !== 0 && planes[o] * x + planes[o + 1] * y + planes[o + 2] * z + planes[o + 3] < -radius ) return false;
    }
    return true;
}


/**
 * {@link sphereMask} のうち、`skip` で指定されたビューを除外し、`bits` で指定された平面のみを検査してビューのビットマスクを返す
 *
 * `skip` のビューの外側にあること、および `bits` でビットが立っていない平面の内側にあることが呼び出し側で保証されていれば、結果は `sphereMask` と一致する。
 *
 * @param views   視錐台セット
 * @param skip    視錐台外と確定済みのビューのビットマスク
 * @param x       球の中心 X
 * @param y       球の中心 Y
 * @param z       球の中心 Z
 * @param radius  球の半径 (m)
 * @param bits    検査対象とする平面インデックスのビットマスク
 */
export function sphereMaskPlanes( views: CullViews, skip: number, x: number, y: number, z: number, radius: number, bits: number ): number
{
    let mask = 0;
    for ( let v = 0; v < views.count; ++v ) {
        if ( ( skip & ( 1 << v ) ) === 0 && sphereInView( views, v, x, y, z, radius, bits ) ) mask |= 1 << v;
    }
    return mask;
}


/**
 * ビュー 0 にメインカメラの視錐台平面 (ビュー空間、内向き単位法線) を設定する
 *
 * {@link MAIN_PLANES} 枚を超える平面は無視される。`views.count` は更新しないので、呼び出し側が設定する。
 */
export function setMainView( views: CullViews, planes: readonly ArrayLike<number>[] ): void
{
    const count = Math.min( planes.length, MAIN_PLANES );
    const dst = views.planes;
    for ( let k = 0; k < count; ++k ) {
        const p = planes[k];
        dst[k * 4    ] = p[0];
        dst[k * 4 + 1] = p[1];
        dst[k * 4 + 2] = p[2];
        dst[k * 4 + 3] = p[3];
    }
    views.counts[0] = count;
}


/**
 * 平面方程式を座標変換 `q = m · p` によって p の座標系へ変換し、`dst` に書き込む
 *
 * 法線ベクトルは単位長に正規化するので、変換後の `n·p + w` は p の座標系における符号付き距離になり、{@link sphereInView} には
 * p の座標系の半径を渡す。`m` が剛体変換なら、この距離は `src` の座標系の距離 (m) と等しい。
 *
 * @param src  変換元の視錐台セット
 * @param m    p の座標系から `src` の座標系へのアフィン変換行列
 * @param dst  書き込み先の視錐台セット (`src` とは別のインスタンス)
 */
export function transform( src: CullViews, m: Matrix, dst: CullViews ): void
{
    const s = src.planes;
    const d = dst.planes;
    dst.count = src.count;
    for ( let v = 0; v < src.count; ++v ) {
        const count = src.counts[v];
        dst.counts[v] = count;
        for ( let k = 0, o = src.offsets[v] * 4; k < count; ++k, o += 4 ) {
            const nx = s[o], ny = s[o + 1], nz = s[o + 2];
            const px = nx * m[0] + ny * m[1] + nz * m[ 2];
            const py = nx * m[4] + ny * m[5] + nz * m[ 6];
            const pz = nx * m[8] + ny * m[9] + nz * m[10];
            const inv = 1 / Math.sqrt( px * px + py * py + pz * pz );
            d[o    ] = px * inv;
            d[o + 1] = py * inv;
            d[o + 2] = pz * inv;
            d[o + 3] = ( nx * m[12] + ny * m[13] + nz * m[14] + s[o + 3] ) * inv;
        }
    }
}


// カスケード視体積の各平面 (left, right, bottom, top, far) を抽出する行インデックスと符号。行 r・符号 s の平面は s·row_r + (1 + マージン)·row_3
const CASCADE_ROWS  = [ 0, 0, 1, 1, 2 ] as const;
const CASCADE_SIGNS = [ 1, -1, 1, -1, -1 ] as const;


/**
 * カスケードのライト空間正射影行列 (GOCS → ライトクリップ空間) から、ビュー v の 5 枚の平面をビュー空間で構築する
 *
 * GPU で描画されるオブジェクトが浮動小数点丸め差によりカリングされるのを防ぐため、{@link ShadowCasterCulling.aabbAffectsCascade} と同じ {@link ShadowCasterCulling.NDC_MARGIN} 分だけライトクリップ空間の視体積を外側へ拡張する。
 *
 * `views.count` は更新しないので、呼び出し側が設定する。
 *
 * @param views         書き込み先の視錐台セット
 * @param v             ビュー番号 (1 以上)
 * @param light_vp      GOCS → ライトクリップ空間の列優先行列配列 (16 × カスケード数)
 * @param vp_offset     `light_vp` の開始オフセット (16 × カスケード番号)
 * @param view_to_gocs  ビュー空間から GOCS への剛体変換行列
 */
export function setCascadeView( views: CullViews, v: number, light_vp: ArrayLike<number>, vp_offset: number, view_to_gocs: Matrix ): void
{
    const m = light_vp;
    const b = vp_offset;
    const l = 1 + ShadowCasterCulling.NDC_MARGIN;
    const planes = views.planes;
    let o = views.offsets[v] * 4;
    for ( let p = 0; p < CASCADE_PLANES; ++p, o += 4 ) {
        const r = CASCADE_ROWS[p];
        const sign = CASCADE_SIGNS[p];
        const a  = sign * m[b + r]      + l * m[b + 3];
        const bb = sign * m[b + 4 + r]  + l * m[b + 7];
        const c  = sign * m[b + 8 + r]  + l * m[b + 11];
        const d  = sign * m[b + 12 + r] + l * m[b + 15];
        // GOCS の平面 (a, b, c, d) を g = view_to_gocs · q によりビュー空間の点 q の平面方程式へ変換する
        const t = view_to_gocs;
        const nx = a * t[0] + bb * t[1] + c * t[ 2];
        const ny = a * t[4] + bb * t[5] + c * t[ 6];
        const nz = a * t[8] + bb * t[9] + c * t[10];
        const w  = a * t[12] + bb * t[13] + c * t[14] + d;
        const inv = 1 / Math.sqrt( nx * nx + ny * ny + nz * nz );
        planes[o    ] = nx * inv;
        planes[o + 1] = ny * inv;
        planes[o + 2] = nz * inv;
        planes[o + 3] = w * inv;
    }
    views.counts[v] = CASCADE_PLANES;
}

}


export default CullViews;
