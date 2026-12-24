import { Enum, type EnumType } from "./util/type";
import { TONEMAP_MODE_EXPONENTIAL, TONEMAP_MODE_ACES, TONEMAP_MODE_PBR_NEUTRAL } from "./ShaderConstants";


/**
 * @enum
 * トーンマップモードの列挙型
 *
 * HDR で描画した映像をキャンバスへ出力するとき、どの方式で階調を圧縮するかを
 * 指定する値の型である。
 *
 * {@link RenderEffects.setTonemapMode} や {@link RenderEffects.tonemap_mode} などで
 * 利用される。
 */
export const TonemapMode = Enum({

    /**
     * 指数（1-exp）圧縮
     *
     * 明るい部分をなだらかに丸めるシンプルな階調圧縮。
     */
    EXPONENTIAL: "exponential",


    /**
     * ACES filmic 近似 (Stephen Hill fit、既定値)
     *
     * フィルミック調の階調になる。
     */
    ACES: "aces",


    /**
     * Khronos PBR Neutral
     *
     * 表示域に収まる色をほぼ変えずに出し、明るい所だけを圧縮する。中間調は ACES と
     * 同じ明るさに合わせてあるが、組み込みのプリセットは ACES で較正して
     * あるので、切り替えるとプリセットのルックはずれる。
     */
    PBR_NEUTRAL: "pbr_neutral",

});

/** @hidden */
export type TonemapMode = EnumType<typeof TonemapMode>;


const TONEMAP_MODES: readonly TonemapMode[] = Object.values( TonemapMode );


/**
 * 定義されていないトーンマップモードを弾く。
 *
 * @throws Error  {@link TonemapMode} に無い値を指定した場合
 *
 * @internal
 */
export function checkTonemapMode( mode: TonemapMode ): void
{
    if ( !TONEMAP_MODES.includes( mode ) ) {
        throw new Error( "unknown tonemap mode: " + String( mode ) );
    }
}


/**
 * シェーダーの `u_tonemap_mode` に渡す値
 * (`common/tonemap_curve.glsl` は同じ番号を MAPRAY_TONEMAP_MODE_* マクロで受ける)。
 *
 * @internal
 */
export function tonemapModeCode( mode: TonemapMode ): number
{
    switch ( mode ) {
    case TonemapMode.EXPONENTIAL: return TONEMAP_MODE_EXPONENTIAL;
    case TonemapMode.PBR_NEUTRAL: return TONEMAP_MODE_PBR_NEUTRAL;
    default:                      return TONEMAP_MODE_ACES;
    }
}
