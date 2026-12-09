/**
 * 空・天体・雲のレンダーステート
 *
 * 空と天体は地表より先に描くため、深度テストと深度書き込みは不要。
 * 雲は地表とモデルの後に描くため、深度を比較する ({@link skyLayer})。
 * ブレンドは合成時もフレームバッファのアルファ値は保持する。
 *
 * @internal
 */

import RenderState from "./gpu/RenderState";


namespace ExtrasState {


function make( src_color:  RenderState.BlendFactor,
               dst_color:  RenderState.BlendFactor,
               front_face: RenderState.FrontFace = RenderState.FrontFace.CCW,
               cull:       RenderState.CullMode  = RenderState.CullMode.BACK ): RenderState
{
    return new RenderState( {
        blend: { src_color, dst_color,
                 src_alpha: RenderState.BlendFactor.ZERO,
                 dst_alpha: RenderState.BlendFactor.ONE },
        depth_test:  false,
        depth_write: false,
        front_face,
        cull,
    } );
}


/** α合成 (月のマスク) */
export const ALPHA = make( RenderState.BlendFactor.SRC_ALPHA, RenderState.BlendFactor.ONE_MINUS_SRC_ALPHA );

/** 球の内側に描く天の川のアルファ合成。表裏を反転する */
export const ALPHA_INSIDE = make( RenderState.BlendFactor.SRC_ALPHA, RenderState.BlendFactor.ONE_MINUS_SRC_ALPHA,
                                  RenderState.FrontFace.CW );

/** α合成で両面を描く (空のマスク。フルスクリーン三角形) */
export const ALPHA_BOTH = make( RenderState.BlendFactor.SRC_ALPHA, RenderState.BlendFactor.ONE_MINUS_SRC_ALPHA,
                                RenderState.FrontFace.CCW, RenderState.CullMode.NONE );

/** 加算 + α で両面を描く (空。フルスクリーン三角形) */
export const ADD_ALPHA_BOTH = make( RenderState.BlendFactor.SRC_ALPHA, RenderState.BlendFactor.ONE,
                                    RenderState.FrontFace.CCW, RenderState.CullMode.NONE );

/** 比較 (明) */
export const LIGHTEN = make( RenderState.BlendFactor.ONE_MINUS_DST, RenderState.BlendFactor.ONE );

/** 加算 */
export const ADD = make( RenderState.BlendFactor.ONE, RenderState.BlendFactor.ONE );


/** 雲のアルファ合成と深度テスト・書き込み。内側から見える面も描く */
export const SKY_LAYER = ALPHA_BOTH.with( { depth_test: true, depth_write: true, depth_func: RenderState.CompareFunc.LESS_EQUAL } );

/** {@link SKY_LAYER} で深度を書かない */
export const SKY_LAYER_NO_DEPTH_WRITE = SKY_LAYER.with( { depth_write: false } );


/**
 * 雲の状態
 *
 * @param depth_write - 深度を書くか (`RenderStage.sky_layer_state`)
 */
export function skyLayer( depth_write: boolean ): RenderState
{
    return depth_write ? SKY_LAYER : SKY_LAYER_NO_DEPTH_WRITE;
}


/**
 * 太陽・月・星・星座を背後へ重ねる状態
 *
 * HDR では描画先の値が 1 を超えることがあり、比較 (明) の係数 `1 - dst` が負になる。
 * このため HDR では加算を使い、値が [0, 1] に収まる LDR では比較 (明) を使う。
 *
 * @param ldr_output - LDR 直描画か (`RenderStage.ldr_output`)
 */
export function brighten( ldr_output: boolean ): RenderState
{
    return ldr_output ? LIGHTEN : ADD;
}


} // namespace ExtrasState


export default ExtrasState;
