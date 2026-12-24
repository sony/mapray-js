import GeoMath from "./GeoMath";
// Entity を値として import すると Entity → … → AbstractLineEntity → LineSubdivision → Entity の循環 import ができる
import type Entity from "./Entity";


/**
 * 線の頂点の間に点を足した結果
 *
 * @internal
 */
export interface SubdividedLine {

    /**
     * [lon_0, lat_0, alt_0, lon_1, lat_1, alt_1, ...] (Degrees, Meters)
     *
     * 緯度は {@link normalizeLatitudes} で [-90, 90] に収めてある。
     * 経度は、直前の点との差が 180° 以下になるように 360° の倍数だけずらしてある。
     * ただし、先頭の点と、経度・緯度が有限でない点を端点に持つ区間、経度の差が有限でない区間の終点は、{@link normalizeLatitudes} の経度のままである。
     */
    readonly points: Float64Array;

    /** 点の数 */
    readonly num_points: number;

    /** 1 点に 1 つの属性値。入力に属性が無いときは undefined */
    readonly attributes?: Float64Array;

}


/**
 * 1 区間の最大の分割数
 *
 * @internal
 */
export const MAX_DIVISIONS_PER_SEGMENT = 1000;


/**
 * 持ち上げた区間の 1 つの点で線が曲がる角の上限 (Radians)
 *
 * @internal
 */
export const MAX_LIFTED_TURN_ANGLE = 5 * GeoMath.DEGREE;


/**
 * 区間を弧の形に持ち上げる設定
 *
 * @internal
 */
export interface ArcLift {

    /** 持ち上げる量の倍率 (無次元)。正の有限の数 */
    readonly height_ratio: number;

}


/**
 * 線の頂点の間に、大円・等角航路・3 次元の直線に沿う点を足す
 *
 * 球の半径は {@link GeoMath.EARTH_RADIUS} である。
 * 大円・等角航路に足した点の高度と属性値は、区間の両端の値を弧長の比で線形補間する。
 * 入力の頂点の緯度は {@link normalizeLatitudes} で収めた値、高度・属性値は入力の値のまま出力する。
 * 3 次元の直線 (arc_type が "straight") には、lift を与えたときだけ点を足す。
 *
 * lift を与えたときは、点を足す区間を次のように持ち上げる。
 *
 * - 持ち上げ量 height_ratio × L × √( s (1 − s) ) を高度に足す。s は区間の中の位置 (0〜1)、L は大円・等角航路では区間の弧長、
 *   3 次元の直線では高度 0 の両端を結ぶ弦の長さ (Meters) である。3 次元の直線は、直線の上の点を球の中心から外へ持ち上げる。
 * - 横に s L、縦に持ち上げ量をとった断面の弧 (半楕円) の上に、隣り合う点を結ぶ線の向きが 1 つの点で
 *   {@link MAX_LIFTED_TURN_ANGLE} より大きく曲がらないように点を置く。大円・等角航路では、隣り合う点の s の差を
 *   granularity / 区間の角 以下にもする。点は弧の頂点 (s = 1/2) に置き、頂点の左右に対称に置く。
 * - 分割数は ⌈2π / {@link MAX_LIFTED_TURN_ANGLE}⌉ + ⌈区間の角 / granularity⌉ + 2 以下で、
 *   {@link MAX_DIVISIONS_PER_SEGMENT} を超えるときは s の差の上限を広げて収める。
 * - 足した点の属性値は、持ち上げた後の点の間の 3 次元の距離の累積の比で線形補間する。
 *
 * @param points       入力の頂点 [lon_0, lat_0, alt_0, ...] (Degrees, Meters)
 * @param num_points   入力の頂点の数
 * @param attributes   入力の頂点ごとの属性値。無いときは undefined
 * @param arc_type     区間を結ぶ線の種類
 * @param granularity  足す点の間隔 (Radians)。正の数。3 次元の直線では使わない
 * @param lift         区間を弧の形に持ち上げる設定。持ち上げないときは undefined
 *
 * @internal
 */
export function subdivideLine(
    points: Float64Array,
    num_points: number,
    attributes: Float64Array | undefined,
    arc_type: Entity.ArcType,
    granularity: number,
    lift?: ArcLift,
): SubdividedLine
{
    points = normalizeLatitudes( points, num_points );
    if ( num_points < 2 ) {
        return { points, num_points, attributes };
    }

    const subdivider = ( arc_type === "geodesic" ) ? geodesic : ( arc_type === "rhumb" ) ? rhumb : straight;
    const shape = lift ?? null;

    const divisions: number[] = [];
    let num_out = 1;
    for ( let i = 1; i < num_points; ++i ) {
        const n = subdivider( points, 3 * (i - 1), granularity, shape, null );
        divisions.push( n );
        num_out += n;
    }

    const out_points     = new Float64Array( 3 * num_out );
    const out_attributes = ( attributes !== undefined ) ? new Float64Array( num_out ) : undefined;

    out_points[0] = points[0];
    out_points[1] = points[1];
    out_points[2] = points[2];
    if ( attributes && out_attributes ) {
        out_attributes[0] = attributes[0];
    }

    const writer: PointWriter = {
        points: out_points,
        attributes: out_attributes,
        index: 1,
    };

    for ( let i = 1; i < num_points; ++i ) {
        const b = 3 * (i - 1);
        const n = divisions[i - 1];
        const start_lon = out_points[3 * writer.index - 3];
        const attr0 = attributes ? attributes[i - 1] : 0;
        const attr1 = attributes ? attributes[i] : 0;

        if ( n > 1 ) {
            const alt0  = points[b + 2];
            const alt1  = points[b + 5];
            subdivider( points, b, granularity, shape, {
                writer, n, alt0, alt1, attr0, attr1, lift: shape,
            } );
        }

        const lon1 = points[b + 3];
        const k = writer.index;
        let end_lon = lon1;
        if ( isValidSegment( points, b ) ) {
            // 経度差がちょうど ±180° の大円は極を通り、極の先の点が +180° と -180° のどちら側に出るかは丸めで決まる。
            // そのため大円 (3 次元の直線も真上から見ると大円に沿う) の終点は最後に足した点から経度をつなぐ。
            // 等角航路と点を足さない区間は、入力の経度差を畳んだ値だけ進める
            end_lon = ( n > 1 && arc_type !== "rhumb" )
                ? continueLongitude( out_points[3 * k - 3], lon1 )
                : start_lon + wrapLongitudeDifference( lon1 - points[b] );
        }
        out_points[3 * k]     = end_lon;
        out_points[3 * k + 1] = points[b + 4];
        out_points[3 * k + 2] = points[b + 5];
        if ( attributes && out_attributes ) {
            out_attributes[k] = attributes[i];
            if ( n > 1 && shape !== null ) {
                interpolateByLength( out_points, out_attributes, k - n, k, attr0, attr1 );
            }
        }
        writer.index = k + 1;
    }

    return { points: out_points, num_points: num_out, attributes: out_attributes };
}



interface PointWriter {
    points: Float64Array;
    attributes: Float64Array | undefined;
    index: number;
}


interface InsertTask {
    writer: PointWriter;
    /** 区間の分割数 (2 以上) */
    n: number;
    alt0: number;
    alt1: number;
    attr0: number;
    attr1: number;
    lift: ArcLift | null;
}


/**
 * 区間の分割数を返し、task が与えられたときは足す点 (n - 1 個) を書き込む
 *
 * @param points  入力の頂点
 * @param b       区間の始点の points の添字
 * @param lift    持ち上げるときの形。分割数の求め方が変わる
 */
type Subdivider = ( points: Float64Array, b: number, granularity: number, lift: ArcLift | null, task: InsertTask | null ) => number;


const EPSILON_ANGLE = 1e-12;

/** ほぼ東西の区間で、ψ の差で割ると桁落ちが経度に大きく効くので、緯度の差 (Radians) がこれより小さければ経度を線形にする */
const EPSILON_RHUMB_DLAT = 1e-8;

/** 刻む量が間隔のちょうど整数倍のとき、丸め誤差で分割数が 1 つ増えないようにする (間隔に対する比) */
const EPSILON_DIVISIONS = 1e-9;


/**
 * 区間の端点がどちらも細分化できる値か
 */
function isValidSegment( points: Float64Array, b: number ): boolean
{
    const lon0 = points[b];
    const lat0 = points[b + 1];
    const lon1 = points[b + 3];
    const lat1 = points[b + 4];
    // 巨大な経度どうしの差は Infinity に溢れ、畳んだ差が NaN になって後ろの点の経度に伝わる
    return Number.isFinite( lon1 - lon0 ) &&
           Number.isFinite( lat0 ) && Number.isFinite( lat1 );
}


/**
 * 緯度が [-90, 90] の外の点を {@link GeoMath.normalizeLatitude} で収めた点列
 *
 * 極を越えた点は経度も 180° ずらす。高度と、緯度が有限でない点は入力のままである。
 * 収める点が無いときは points をそのまま返す。
 *
 * @param points      [lon_0, lat_0, alt_0, ...] (Degrees, Meters)
 * @param num_points  点の数
 *
 * @internal
 */
export function normalizeLatitudes( points: Float64Array, num_points: number ): Float64Array
{
    let result = points;
    const lonlat = _normalized_lonlat;
    for ( let i = 0; i < num_points; ++i ) {
        const lat = points[3 * i + 1];
        if ( !Number.isFinite( lat ) || Math.abs( lat ) <= 90 ) {
            continue;
        }
        if ( result === points ) {
            result = points.slice( 0, 3 * num_points );
        }
        GeoMath.normalizeLatitude( points[3 * i], lat, lonlat );
        result[3 * i]     = lonlat[0];
        result[3 * i + 1] = lonlat[1];
    }
    return result;
}

const _normalized_lonlat = GeoMath.createVector2();


/**
 * 経度の差を (-180, 180] に畳む (Degrees)
 *
 * ちょうど ±180° は +180° (東回り) にする。
 *
 * @internal
 */
export function wrapLongitudeDifference( d: number ): number
{
    // % は剰余を正確に求めるので、巨大な差でも範囲内に収まる
    const r = d % 360;
    return (r > 180) ? r - 360 : (r <= -180) ? r + 360 : r;
}


/**
 * prev_lon との差が 180° 以下になるように 360° の倍数だけずらした lon を返す (Degrees)
 */
function continueLongitude( prev_lon: number, lon: number ): number
{
    return prev_lon + wrapLongitudeDifference( lon - prev_lon );
}


function divisionsOf( angle: number, granularity: number ): number
{
    if ( !(angle >= EPSILON_ANGLE) ) {
        return 1;
    }
    return Math.min( Math.max( Math.ceil( angle / granularity - EPSILON_DIVISIONS ), 1 ), MAX_DIVISIONS_PER_SEGMENT );
}


/** 隣り合う点を結ぶ線の向きの差の上限。弧は凸なので、点で曲がる角は前後の線の向きの差の和以下になる */
const MAX_LIFTED_DIRECTION_STEP = MAX_LIFTED_TURN_ANGLE / 2;

/** 区間の片側で、向きの上限で決まる点の数の上限 */
const LIFTED_DIRECTION_STEPS = Math.ceil( (Math.PI / 2) / MAX_LIFTED_DIRECTION_STEP );

/** s の差の上限で決まる分割数の上限。向きで決まる分割数と、頂点の前後の分を残す */
const MAX_LIFTED_GROUND_DIVISIONS = MAX_DIVISIONS_PER_SEGMENT - 2 * LIFTED_DIRECTION_STEPS - 2;

/** 区間の片側に置く点の数の上限 */
const MAX_LIFTED_HALF_POINTS = Math.floor( MAX_DIVISIONS_PER_SEGMENT / 2 );

/** 持ち上げた区間の k 番目の点の、区間の中の位置 s */
const lifted_ratios = new Float64Array( MAX_DIVISIONS_PER_SEGMENT + 1 );

/** 持ち上げた区間の k 番目の点の √( s (1 − s) ) */
const lifted_weights = new Float64Array( MAX_DIVISIONS_PER_SEGMENT + 1 );


/**
 * 持ち上げた区間の分割数を返し、write が true のときは lifted_ratios と lifted_weights に点を書き込む
 *
 * 断面の弧を離心角 φ (0〜π) で s = (1 − cos φ) / 2、持ち上げ量 ∝ sin φ / 2 と表すと、
 * 弧の接線の向き ψ は atan2( H cos φ, sin φ ) で、ψ と s のどちらからも φ を閉じた式で求められる。
 * 始点から頂点 (φ = π / 2) へ、ψ の減り {@link MAX_LIFTED_DIRECTION_STEP} と s の増え ds のうち先に上限に達する方で次の点を決め、
 * 頂点の先は対称に置く。
 *
 * @param H            持ち上げ量の倍率
 * @param angle        区間の角 (Radians)
 * @param granularity  隣り合う点の角の上限 (Radians)。Infinity は制限しない
 */
function liftedDivisionsOf( H: number, angle: number, granularity: number, write: boolean ): number
{
    if ( !(angle >= EPSILON_ANGLE) ) {
        return 1;
    }
    const ds = Math.max( granularity / angle, 1 / MAX_LIFTED_GROUND_DIVISIONS );
    const half_pi = Math.PI / 2;

    let φ = 0;
    let ψ = half_pi;
    let s = 0;
    let m = 0;
    while ( φ < half_pi ) {
        const ψa = ψ - MAX_LIFTED_DIRECTION_STEP;
        const sb = s + ds;
        const φa = ( ψa > EPSILON_DIVISIONS * MAX_LIFTED_DIRECTION_STEP ) ? Math.atan2( H * Math.cos( ψa ), Math.sin( ψa ) ) : half_pi;
        const φb = ( sb < 0.5 - EPSILON_DIVISIONS * ds ) ? 2 * Math.asin( Math.sqrt( sb ) ) : half_pi;
        if ( φa <= φb ) {
            ψ = ψa;
            // H が極端に小さいと φ が丸めで進まないので、点を置かずに向きだけ進める
            if ( !(φa > φ) ) {
                continue;
            }
            φ = φa;
            s = Math.sin( φ / 2 ) ** 2;
        }
        else {
            φ = φb;
            s = sb;
            ψ = Math.atan2( H * Math.cos( φ ), Math.sin( φ ) );
        }
        // 丸め誤差で分割数が MAX_DIVISIONS_PER_SEGMENT を超えないように、片側の点の数が上限に達したら頂点にする
        if ( ++m === MAX_LIFTED_HALF_POINTS ) {
            φ = half_pi;
        }
        if ( write ) {
            lifted_ratios[m]  = ( φ < half_pi ) ? s : 0.5;
            lifted_weights[m] = Math.sin( φ ) / 2;
        }
    }

    const n = 2 * m;
    if ( write ) {
        for ( let k = 1; k < m; ++k ) {
            lifted_ratios[n - k]  = 1 - lifted_ratios[k];
            lifted_weights[n - k] = lifted_weights[k];
        }
    }
    return n;
}


/**
 * 区間の k 番目の点の、区間の中の位置 (0〜1)
 */
function ratioAt( task: InsertTask, k: number ): number
{
    return ( task.lift !== null ) ? lifted_ratios[k] : k / task.n;
}


/**
 * 区間の k 番目の点の持ち上げ量 (Meters)
 *
 * @param height  持ち上げ量の倍率と区間の長さの積 (Meters)
 */
function riseAt( task: InsertTask, k: number, height: number ): number
{
    return ( task.lift !== null ) ? height * lifted_weights[k] : 0;
}


/**
 * @param s       区間の中の位置 (0〜1)
 * @param lon     点の経度 (Degrees)。直前の点から連続化してある
 * @param lat     点の緯度 (Degrees)
 * @param rise    持ち上げ量 (Meters)
 * @param base_alt  持ち上げる前の高度 (Meters)。省略時は両端の高度を s で線形補間する
 */
function writeInsertedPoint( task: InsertTask, s: number, lon: number, lat: number, rise = 0, base_alt?: number )
{
    const { writer } = task;
    const i = writer.index;
    const alt = (base_alt ?? task.alt0 + s * (task.alt1 - task.alt0)) + rise;
    writer.points[3 * i]     = lon;
    writer.points[3 * i + 1] = lat;
    writer.points[3 * i + 2] = alt;
    if ( writer.attributes ) {
        writer.attributes[i] = task.attr0 + s * (task.attr1 - task.attr0);
    }
    writer.index = i + 1;
}


/**
 * points の i0 番目から i1 番目までの点の属性値を、点の間の 3 次元の距離の累積の比で attr0 から attr1 へ線形補間する
 */
function interpolateByLength( points: Float64Array, attributes: Float64Array, i0: number, i1: number, attr0: number, attr1: number )
{
    const lengths = new Float64Array( i1 - i0 + 1 );
    const Degree = GeoMath.DEGREE;
    let px = 0;
    let py = 0;
    let pz = 0;
    for ( let i = i0; i <= i1; ++i ) {
        const λ = points[3 * i]     * Degree;
        const φ = points[3 * i + 1] * Degree;
        const r = GeoMath.EARTH_RADIUS + points[3 * i + 2];
        const x = r * Math.cos( φ ) * Math.cos( λ );
        const y = r * Math.cos( φ ) * Math.sin( λ );
        const z = r * Math.sin( φ );
        if ( i > i0 ) {
            lengths[i - i0] = lengths[i - i0 - 1] + Math.sqrt( (x - px) ** 2 + (y - py) ** 2 + (z - pz) ** 2 );
        }
        px = x;
        py = y;
        pz = z;
    }
    const total = lengths[i1 - i0];
    if ( !(total > 0) || !Number.isFinite( total ) ) {
        return;
    }
    for ( let i = i0 + 1; i < i1; ++i ) {
        attributes[i] = attr0 + (attr1 - attr0) * lengths[i - i0] / total;
    }
}


/**
 * 90° より離れた a と b の a × b
 *
 * b の対蹠点 b' と a の差 d を、度の単位の差と和積の公式から求めて a × b = d × a とする。
 * a と b の成分の積の差で求めると、対蹠点の近くで桁落ちして向きが丸め誤差で決まってしまう。
 *
 * @param lon0  a の経度 (Degrees)
 * @param lat0  a の緯度 (Degrees)
 * @param lon1  b の経度 (Degrees)
 * @param lat1  b の緯度 (Degrees)
 * @param φ0    a の緯度 (Radians)
 * @param λ0    a の経度 (Radians)
 * @param ax    a の x 成分
 * @param ay    a の y 成分
 * @param az    a の z 成分
 */
function crossNearAntipode( lon0: number, lat0: number, lon1: number, lat1: number, φ0: number, λ0: number, ax: number, ay: number, az: number ): [number, number, number]
{
    const Degree = GeoMath.DEGREE;
    // b' の緯度は −lat1、経度は lon1 + 180°。b' と a の経度の差 Δλ は、(−180, 180] に畳んだ経度の差から 180° を引く・足して求める。
    // 対蹠点の近くでは畳んだ差の絶対値が 90° 以上なので、この引き算・足し算は丸めない。
    // 経度の差は RHUMB や CLAMP の線と同じく倍精度で引いた lon1 − lon0 を使うので、ちょうど 180° に丸まる区間は子午線に沿う
    const wrapped = wrapLongitudeDifference( lon1 - lon0 );
    const Δλ = (( wrapped > 0 ) ? wrapped - 180 : wrapped + 180) * Degree;
    const Δφ = -(lat0 + lat1) * Degree;
    const φ_mid = φ0 + Δφ / 2;
    const λ_mid = λ0 + Δλ / 2;
    const λ_b = λ0 + Δλ;
    const sin_hφ = Math.sin( Δφ / 2 );
    const sin_hλ = Math.sin( Δλ / 2 );
    // a や b' が極のとき、cos 90° は 0 にならず、経度が決まらない極の経度が d に入るので、その cos を 0 にする
    const cosφ0 = ( Math.abs( lat0 ) === 90 ) ? 0 : Math.cos( φ0 );
    // cos φ' − cos φ0、cos λ' − cos λ0、sin λ' − sin λ0、sin φ' − sin φ0 を和積の公式で求める
    const dcosφ = ( Math.abs( lat1 ) === 90 ) ? -cosφ0 : -2 * Math.sin( φ_mid ) * sin_hφ;
    const dx = dcosφ * Math.cos( λ_b ) - 2 * cosφ0 * Math.sin( λ_mid ) * sin_hλ;
    const dy = dcosφ * Math.sin( λ_b ) + 2 * cosφ0 * Math.cos( λ_mid ) * sin_hλ;
    const dz = 2 * Math.cos( φ_mid ) * sin_hφ;
    return [dy * az - dz * ay, dz * ax - dx * az, dx * ay - dy * ax];
}


const geodesic: Subdivider = ( points, b, granularity, lift, task ) =>
{
    if ( !isValidSegment( points, b ) ) {
        return 1;
    }

    const Degree = GeoMath.DEGREE;
    const λ0 = points[b]     * Degree;
    const φ0 = points[b + 1] * Degree;
    const λ1 = points[b + 3] * Degree;
    const φ1 = points[b + 4] * Degree;

    const ax = Math.cos( φ0 ) * Math.cos( λ0 );
    const ay = Math.cos( φ0 ) * Math.sin( λ0 );
    const az = Math.sin( φ0 );
    const bx = Math.cos( φ1 ) * Math.cos( λ1 );
    const by = Math.cos( φ1 ) * Math.sin( λ1 );
    const bz = Math.sin( φ1 );

    const lat0 = points[b + 1];
    const lat1 = points[b + 4];
    const dot  = ax * bx + ay * by + az * bz;
    const [cx, cy, cz] = ( dot < 0 ) ?
        crossNearAntipode( points[b], lat0, points[b + 3], lat1, φ0, λ0, ax, ay, az ) :
        [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
    // sin で割る形の補間は対蹠点の近くで桁落ちするので、角は atan2 で求め、補間は直交基底で行う
    const angle = Math.atan2( Math.sqrt( cx * cx + cy * cy + cz * cz ), dot );

    const n = ( lift !== null ) ? liftedDivisionsOf( lift.height_ratio, angle, granularity, task !== null ) : divisionsOf( angle, granularity );
    if ( task === null || n < 2 ) {
        return n;
    }

    // 補間の基底: a に直交し、a から b の側を向く単位ベクトル u (p(θ) = cos θ a + sin θ u)
    // b − (a·b) a は対蹠点の近くで桁落ちして a に直交しなくなるので、(a × b) × a から作る
    let ux = cy * az - cz * ay;
    let uy = cz * ax - cx * az;
    let uz = cx * ay - cy * ax;
    // 90° より離れた区間の a × b は対蹠点の近くでいくらでも小さくなり、成分の 2 乗が非正規化数になりうるので hypot で長さを求める
    let ulen = ( dot < 0 ) ? Math.hypot( ux, uy, uz ) : Math.sqrt( ux * ux + uy * uy + uz * uz );
    // 対蹠点 (経度の差が 180° に丸まる区間と極どうしを含む) では b' − a が 0 になるので、u の長さが 0 になる。
    // ほかに、緯度・経度の差がラジアンへの換算でアンダーフローする区間も 0 になる
    if ( ulen === 0 ) {
        // 大円が 1 本に決まらないので、北極の方向を a に直交化したものを使う
        ux = -az * ax;
        uy = -az * ay;
        uz = 1 - az * az;
        ulen = Math.sqrt( ux * ux + uy * uy + uz * uz );
        if ( ulen < EPSILON_ANGLE ) {
            // a が極なので、入力の経度の子午線を使う
            ux = Math.cos( λ0 );
            uy = Math.sin( λ0 );
            uz = 0;
            ulen = 1;
        }
    }
    ux /= ulen;
    uy /= ulen;
    uz /= ulen;

    const height = ( lift !== null ) ? lift.height_ratio * angle * GeoMath.EARTH_RADIUS : 0;

    const { writer } = task;
    for ( let k = 1; k < n; ++k ) {
        const t = ratioAt( task, k );
        const θ = ( lift !== null ) ? angle * t : angle * k / n;
        const c = Math.cos( θ );
        const s = Math.sin( θ );
        const px = c * ax + s * ux;
        const py = c * ay + s * uy;
        const pz = c * az + s * uz;
        const h  = Math.sqrt( px * px + py * py );
        const prev_lon = writer.points[3 * writer.index - 3];
        // 極の上では経度が決まらないので、直前の点の経度にする
        const lon = ( h < EPSILON_ANGLE ) ? prev_lon : continueLongitude( prev_lon, Math.atan2( py, px ) / Degree );
        writeInsertedPoint( task, t, lon, Math.atan2( pz, h ) / Degree, riseAt( task, k, height ) );
    }
    return n;
};


const rhumb: Subdivider = ( points, b, granularity, lift, task ) =>
{
    if ( !isValidSegment( points, b ) ) {
        return 1;
    }

    const Degree = GeoMath.DEGREE;
    const lat0 = points[b + 1];
    const lat1 = points[b + 4];
    const φ0 = lat0 * Degree;
    const φ1 = lat1 * Degree;
    const Δφ = φ1 - φ0;
    const is_pole0 = Math.abs( lat0 ) === 90;
    const is_pole1 = Math.abs( lat1 ) === 90;

    if ( is_pole0 && is_pole1 && lat0 === lat1 ) {
        return 1;
    }

    if ( is_pole0 || is_pole1 ) {
        // ψ が極で発散するので、極へ向かう等角航路の極限である子午線に沿わせる。
        // 両端が別の極のときは、始点の経度の子午線に沿わせる
        const angle = Math.abs( Δφ );
        const n = ( lift !== null ) ? liftedDivisionsOf( lift.height_ratio, angle, granularity, task !== null ) : divisionsOf( angle, granularity );
        if ( task === null || n < 2 ) {
            return n;
        }
        const lon = ( is_pole0 && !is_pole1 ) ? points[b + 3] : points[b];
        const height = ( lift !== null ) ? lift.height_ratio * angle * GeoMath.EARTH_RADIUS : 0;
        const { writer } = task;
        for ( let k = 1; k < n; ++k ) {
            const s = ratioAt( task, k );
            const prev_lon = writer.points[3 * writer.index - 3];
            const lat = ( lift !== null ) ? lat0 + (lat1 - lat0) * s : lat0 + (lat1 - lat0) * k / n;
            writeInsertedPoint( task, s, continueLongitude( prev_lon, lon ), lat, riseAt( task, k, height ) );
        }
        return n;
    }

    const Δλ_deg = wrapLongitudeDifference( points[b + 3] - points[b] );
    const Δλ     = Δλ_deg * Degree;
    const is_parallel = Math.abs( Δφ ) < EPSILON_RHUMB_DLAT;
    const ψ0 = GeoMath.invGudermannian( φ0 );
    const Δψ = GeoMath.invGudermannian( φ1 ) - ψ0;
    // 等角航路の弧長 / R は sqrt( Δφ² + (Δφ / Δψ)² Δλ² )。緯線に沿う区間は Δφ / Δψ の極限 cos φ を使う
    const q = is_parallel ? Math.cos( (φ0 + φ1) / 2 ) : Δφ / Δψ;
    const angle = Math.sqrt( Δφ * Δφ + q * q * Δλ * Δλ );

    const n = ( lift !== null ) ? liftedDivisionsOf( lift.height_ratio, angle, granularity, task !== null ) : divisionsOf( angle, granularity );
    if ( task === null || n < 2 ) {
        return n;
    }

    const height = ( lift !== null ) ? lift.height_ratio * angle * GeoMath.EARTH_RADIUS : 0;

    const { writer } = task;
    const start_lon = writer.points[3 * writer.index - 3];
    for ( let k = 1; k < n; ++k ) {
        const t = ratioAt( task, k );
        const lat = lat0 + (lat1 - lat0) * t;
        // 等角航路の弧長は緯度に比例するので、緯度の等分が弧長の等分になる
        const s = is_parallel ? t : (GeoMath.invGudermannian( lat * Degree ) - ψ0) / Δψ;
        writeInsertedPoint( task, t, start_lon + Δλ_deg * s, lat, riseAt( task, k, height ) );
    }
    return n;
};


const straight: Subdivider = ( points, b, _granularity, lift, task ) =>
{
    // 持ち上げない 3 次元の直線は両端の頂点だけで描ける
    if ( lift === null || !isValidSegment( points, b ) ) {
        return 1;
    }
    // 高度が有限でないと弦の上の点の経度が NaN になり、後ろの点の経度へ伝わるので、点を足さない
    if ( !Number.isFinite( points[b + 2] ) || !Number.isFinite( points[b + 5] ) ) {
        return 1;
    }

    const Degree = GeoMath.DEGREE;
    const R = GeoMath.EARTH_RADIUS;
    const λ0 = points[b]     * Degree;
    const φ0 = points[b + 1] * Degree;
    const λ1 = points[b + 3] * Degree;
    const φ1 = points[b + 4] * Degree;

    const ax = Math.cos( φ0 ) * Math.cos( λ0 );
    const ay = Math.cos( φ0 ) * Math.sin( λ0 );
    const az = Math.sin( φ0 );
    const bx = Math.cos( φ1 ) * Math.cos( λ1 );
    const by = Math.cos( φ1 ) * Math.sin( λ1 );
    const bz = Math.sin( φ1 );

    const chord = Math.hypot( bx - ax, by - ay, bz - az );
    // 両端が真上・真下に並ぶ区間は、大円と同じく持ち上げない
    const n = liftedDivisionsOf( lift.height_ratio, 2 * Math.asin( Math.min( chord / 2, 1 ) ), Infinity, task !== null );
    if ( task === null || n < 2 ) {
        return n;
    }

    const r0 = R + points[b + 2];
    const r1 = R + points[b + 5];
    const height = lift.height_ratio * chord * R;

    const { writer } = task;
    for ( let k = 1; k < n; ++k ) {
        const t = ratioAt( task, k );
        const px = (1 - t) * r0 * ax + t * r1 * bx;
        const py = (1 - t) * r0 * ay + t * r1 * by;
        const pz = (1 - t) * r0 * az + t * r1 * bz;
        const h  = Math.hypot( px, py );
        const r  = Math.hypot( h, pz );
        const prev_lon = writer.points[3 * writer.index - 3];
        // 対蹠点を結ぶ弦が通る球の中心では向きが決まらないので、直前の点の経緯度にする
        if ( r === 0 ) {
            writeInsertedPoint( task, t, prev_lon, writer.points[3 * writer.index - 2], riseAt( task, k, height ), -R );
            continue;
        }
        // 極の上では経度が決まらないので、直前の点の経度にする
        const lon = ( h < EPSILON_ANGLE * r ) ? prev_lon : continueLongitude( prev_lon, Math.atan2( py, px ) / Degree );
        writeInsertedPoint( task, t, lon, Math.atan2( pz, h ) / Degree, riseAt( task, k, height ), r - R );
    }
    return n;
};
