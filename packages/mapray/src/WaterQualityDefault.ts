import type WaterPolygonEntityVisualizer from "./WaterPolygonEntityVisualizer";


/**
 * 水面の品質を決めた順番を表す通し番号を返す。
 *
 * プロファイル ({@link Viewer.applyDeviceProfile}) と水面ごとの setQuality のうち、後に決めた方を効かせるために、
 * 両方が同じ列から番号を取る。Viewer と WaterPolygonEntityVisualizer の循環 import を避けるため、ここに置く。
 *
 * @internal
 */
export function nextWaterQualityStamp(): number
{
    return ++last_stamp;
}


/**
 * プロファイルが決めた水面の既定の品質
 *
 * @internal
 */
export interface WaterQualityDefault {
    quality: WaterPolygonEntityVisualizer.Quality;

    /** {@link nextWaterQualityStamp} で取った番号 */
    stamp: number;
}


let last_stamp = 0;
