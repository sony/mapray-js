import type Atmosphere from "./Atmosphere";
import { SCENE_BASE_EXPOSURE, SCENE_EXPOSURE_MIN } from "./ShaderConstants";


export { SCENE_BASE_EXPOSURE };


// シーン露出の実装をこのモジュールに置き、Atmosphere からは委譲する。
// material 群がこのモジュールを直接参照することで、Atmosphere と material の間の
// 値レベルの循環参照 (Atmosphere ⇄ SkyMaterial / AtmosphereLighting) を避ける。
// ここから Atmosphere への参照は型のみ (import type) なので実行時の依存は生じない。


/**
 * 大気パラメータから決まるシーン露出。
 *
 * トーンマップ (`tonemap_composite.frag` の `u_exposure`) と LDR 直描画の
 * `u_ldr_exposure` に掛かる。HDR FBO には物理輝度をそのまま書くので、
 * この値をマテリアル側で掛けてはならない。
 *
 * @internal
 */
export function computeSceneExposure( parameters: Readonly<Pick<Atmosphere.Parameters, "g_exposure" | "exposure_scale">> ): number
{
    return Math.max( SCENE_EXPOSURE_MIN, userSceneExposure( parameters ) );
}


function userSceneExposure( parameters: Readonly<Pick<Atmosphere.Parameters, "g_exposure" | "exposure_scale">> ): number
{
    const user_factor = Math.abs( parameters.g_exposure ) / 2.0;
    return SCENE_BASE_EXPOSURE * user_factor * parameters.exposure_scale;
}


/**
 * 大気からシーン露出を解決する。大気を持たない構成では基準値を返す。
 *
 * @internal
 */
export function resolveSceneExposure( atmosphere: Atmosphere | undefined | null ): number
{
    if ( !atmosphere ) return SCENE_BASE_EXPOSURE;
    // 負の露出は輝度の符号を反転させる (指数トーンマップのガンマで NaN)。
    const exposure = atmosphere.__guardRenderValue( "Atmosphere scene exposure",
        "the scene exposure from Atmosphere.setGroundExposure() and Atmosphere.setExposureScale()",
        userSceneExposure( atmosphere.parameters ),
        computeSceneExposure( atmosphere.__default_parameters ), 0.0 );
    return Math.max( SCENE_EXPOSURE_MIN, exposure );
}
