import type Atmosphere from "./Atmosphere";
import type RenderEffects from "./RenderEffects";


/**
 * {@link decideHDRPipeline} が読む大気の状態。
 *
 * @internal
 */
export interface AtmosphereState {
    isEnvironmentActive(): boolean;
    readonly quality: Atmosphere.Quality;
    readonly quality_features: { readonly hdr_pipeline: boolean };
}


/**
 * {@link decideHDRPipeline} の結果。
 *
 * @internal
 */
export interface Decision {

    /** このフレームで HDR ポストプロセスパイプラインを張るか。 */
    enabled: boolean;

    /**
     * パイプラインに渡す品質。大気があればその品質、無ければ {@link NO_ATMOSPHERE_QUALITY}。
     * `enabled` が false のときも値は入る (使われない)。
     */
    quality: Atmosphere.Quality;

    /** 張るよう求められたが RGBA16F を描画できないため張らなかったか (警告用)。 */
    unsupported: boolean;
}


/**
 * 大気なしで HDR パイプラインを張るとき (`HDRMode.ON`) の品質。
 *
 * 大気なしでは品質の選び手がいないので固定する。`new PostProcessPipeline` の既定、
 * `new Atmosphere()` の既定と同じ値にし、大気の有無で bloom・AA の段が変わらないようにする。
 *
 * @internal
 */
export const NO_ATMOSPHERE_QUALITY: Atmosphere.Quality = "medium";


/**
 * HDR パイプラインを張るかどうかと、その品質を決める。
 *
 * 大気は「環境シェーダーが動く状態か」と「品質が許す機能」という素の状態だけを返し、
 * 張るかどうかは描画側の方針としてここで合成する。
 *
 * - `hdr_mode` が ON / OFF なら大気に依らずそれに従う。AUTO は大気の要求
 *   (大気あり・環境が有効・品質が `hdr_pipeline` を許す) に従う
 * - 求められても RGBA16F を描画できない環境では張らない (HDR FBO が
 *   framebuffer-incomplete になり描画が止まるため)
 *
 * @param render_effects              HDR の張り方 ({@link RenderEffects.hdr_mode}) の持ち主
 * @param atmosphere                  大気。無ければ `undefined`
 * @param supports_hdr_render_target  RGBA16F を描画できるか
 * @param dst                         結果の書き込み先 (毎フレーム呼ぶので確保しない)
 * @returns `dst`
 *
 * @internal
 */
export function decideHDRPipeline( render_effects: Pick<RenderEffects, "__isPipelineRequired">,
                                   atmosphere: AtmosphereState | undefined,
                                   supports_hdr_render_target: boolean,
                                   dst: Decision ): Decision
{
    const atmosphere_requires_hdr = atmosphere !== undefined
        && atmosphere.isEnvironmentActive()
        && atmosphere.quality_features.hdr_pipeline;
    const required = render_effects.__isPipelineRequired( atmosphere_requires_hdr );

    dst.enabled     = required && supports_hdr_render_target;
    dst.quality     = atmosphere ? atmosphere.quality : NO_ATMOSPHERE_QUALITY;
    dst.unsupported = required && !supports_hdr_render_target;
    return dst;
}
