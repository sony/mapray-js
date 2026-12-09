/**
 * 日時から太陽と月の方向を求める低精度の天文計算。
 *
 * @module
 * @internal
 */

import GeoMath, { type Vector3 } from "../GeoMath";

const DEG = Math.PI / 180;
const J2000_MS = Date.UTC(2000, 0, 1, 12, 0, 0);
const DAY_MS = 86400000;

function daysFromJ2000(date: Date): number {
    return (date.getTime() - J2000_MS) / DAY_MS;
}

function obliquity(days: number): number {
    return 23.439 - 0.0000004 * days;
}

function gmst(days: number): number {
    return 280.46061837 + 360.98564736629 * days;
}

function equatorialToGocs(x: number, y: number, z: number, days: number, dst: Vector3): Vector3 {
    const theta = gmst(days) * DEG;
    const cosine = Math.cos(theta);
    const sine = Math.sin(theta);
    dst[0] = cosine * x + sine * y;
    dst[1] = -sine * x + cosine * y;
    dst[2] = z;
    return GeoMath.normalize3(dst, dst);
}

function eclipticToGocs(longitude: number, latitude: number, days: number, dst: Vector3): Vector3 {
    const epsilon = obliquity(days) * DEG;
    const lambda = longitude * DEG;
    const beta = latitude * DEG;
    const x = Math.cos(beta) * Math.cos(lambda);
    const y = Math.cos(epsilon) * Math.cos(beta) * Math.sin(lambda) - Math.sin(epsilon) * Math.sin(beta);
    const z = Math.sin(epsilon) * Math.cos(beta) * Math.sin(lambda) + Math.cos(epsilon) * Math.sin(beta);
    return equatorialToGocs(x, y, z, days, dst);
}

/** 地球の中心から太陽へ向かう単位ベクトル (GOCS)。 */
export function sunDirection(date: Date, dst: Vector3 = GeoMath.createVector3()): Vector3 {
    const days = daysFromJ2000(date);
    const meanLongitude = 280.460 + 0.9856474 * days;
    const meanAnomaly = (357.528 + 0.9856003 * days) * DEG;
    const longitude = meanLongitude + 1.915 * Math.sin(meanAnomaly) + 0.020 * Math.sin(2 * meanAnomaly);
    return eclipticToGocs(longitude, 0, days, dst);
}

/** 地球の中心から月へ向かう単位ベクトル (GOCS)。 */
export function moonDirection(date: Date, dst: Vector3 = GeoMath.createVector3()): Vector3 {
    const days = daysFromJ2000(date);
    const centuries = days / 36525;
    const sin = (angle: number) => Math.sin(angle * DEG);
    const longitude = 218.32 + 481267.881 * centuries
        + 6.29 * sin(135.0 + 477198.87 * centuries) - 1.27 * sin(259.3 - 413335.36 * centuries)
        + 0.66 * sin(235.7 + 890534.22 * centuries) + 0.21 * sin(269.9 + 954397.74 * centuries)
        - 0.19 * sin(357.5 + 35999.05 * centuries) - 0.11 * sin(186.5 + 966404.03 * centuries);
    const latitude = 5.13 * sin(93.3 + 483202.02 * centuries) + 0.28 * sin(228.2 + 960400.89 * centuries)
        - 0.28 * sin(318.3 + 6003.15 * centuries) - 0.17 * sin(217.6 - 407332.21 * centuries);
    return eclipticToGocs(longitude, latitude, days, dst);
}
