/**
 * レンダーステートを WebGPU のディスクリプタへ変換する
 *
 * {@link RenderState} は WebGPU では `GPURenderPipeline` に埋め込まれる。
 * ここは対応表だけを持ち、状態は持たない。
 *
 * @internal
 */

import RenderState from "../RenderState";
import { lookup } from "../lookup";


const BLEND_FACTOR: { [factor: string]: GPUBlendFactor } = {
    "@@_RS_ZERO":                "zero",
    "@@_RS_ONE":                 "one",
    "@@_RS_SRC_ALPHA":           "src-alpha",
    "@@_RS_ONE_MINUS_SRC_ALPHA": "one-minus-src-alpha",
    "@@_RS_DST":                 "dst",
    "@@_RS_ONE_MINUS_DST":       "one-minus-dst",
    "@@_RS_DST_ALPHA":           "dst-alpha",
    "@@_RS_ONE_MINUS_DST_ALPHA": "one-minus-dst-alpha",
};


/**
 * {@link RenderState.CompareFunc} から WebGPU の比較関数への表 (深度・ステンシル・サンプラの比較で共通)
 *
 * @internal
 */
export const COMPARE_FUNC: { readonly [func: string]: GPUCompareFunction } = {
    "@@_RS_NEVER":         "never",
    "@@_RS_LESS":          "less",
    "@@_RS_EQUAL":         "equal",
    "@@_RS_LESS_EQUAL":    "less-equal",
    "@@_RS_GREATER":       "greater",
    "@@_RS_NOT_EQUAL":     "not-equal",
    "@@_RS_ALWAYS":        "always",
};


const STENCIL_OP: { [op: string]: GPUStencilOperation } = {
    "@@_RS_KEEP":            "keep",
    "@@_RS_SOP_ZERO":        "zero",
    "@@_RS_REPLACE":         "replace",
    "@@_RS_INVERT":          "invert",
    "@@_RS_INCREMENT_WRAP":  "increment-wrap",
    "@@_RS_DECREMENT_WRAP":  "decrement-wrap",
};


const CULL_MODE: { [mode: string]: GPUCullMode } = {
    "@@_RS_CULL_NONE":  "none",
    "@@_RS_CULL_FRONT": "front",
    "@@_RS_CULL_BACK":  "back",
};


const FRONT_FACE: { [face: string]: GPUFrontFace } = {
    "@@_RS_CCW": "ccw",
    "@@_RS_CW":  "cw",
};


class WebGPURenderState {

    // インスタンスは生成できない
    private constructor() {}


    /**
     * カラーターゲットのブレンド設定
     *
     * ブレンド式は常に加算。
     *
     * @param state - レンダーステート
     * @return 無効のときは `undefined`
     */
    static toBlendState( state: RenderState ): GPUBlendState | undefined
    {
        const blend = state.blend;
        if ( !blend ) return undefined;

        return {
            color: {
                operation: "add",
                srcFactor: lookup( BLEND_FACTOR, blend.src_color, "blend factor" ),
                dstFactor: lookup( BLEND_FACTOR, blend.dst_color, "blend factor" ),
            },
            alpha: {
                operation: "add",
                srcFactor: lookup( BLEND_FACTOR, blend.src_alpha, "blend factor" ),
                dstFactor: lookup( BLEND_FACTOR, blend.dst_alpha, "blend factor" ),
            },
        };
    }


    /**
     * カラーの書き込みマスク
     */
    static toColorWriteMask( state: RenderState ): GPUColorWriteFlags
    {
        return state.color_write ? GPUColorWrite.ALL : 0;
    }


    /**
     * 深度・ステンシルの設定
     *
     * WebGPU に「深度テストを無効にする」設定は無いので、比較関数を
     * `always` にして表す。
     *
     * @param state  - レンダーステート
     * @param format - 深度アタッチメントのフォーマット。深度が無いときは `null`
     * @return 深度アタッチメントが無いときは `undefined`
     */
    static toDepthStencilState( state:  RenderState,
                                format: GPUTextureFormat | null,
                                with_bias: boolean = true ): GPUDepthStencilState | undefined
    {
        if ( format === null ) return undefined;

        const descriptor: GPUDepthStencilState = {
            format,
            // GL は深度テストを無効にすると深度を書かない。WebGPU には無効が無く always で比べるので、書き込みも止める。
            depthWriteEnabled: state.depth_test && state.depth_write,
            depthCompare: state.depth_test
                ? lookup( COMPARE_FUNC, state.depth_func, "compare function" )
                : "always",
            depthBias:           with_bias ? state.depth_bias : 0,
            depthBiasSlopeScale: with_bias ? state.depth_bias_slope_scale : 0,
        };

        const stencil = state.stencil;
        if ( stencil ) {
            const face = ( f: RenderState.StencilFace ): GPUStencilFaceState => ( {
                compare:     lookup( COMPARE_FUNC, f.compare, "compare function" ),
                failOp:      lookup( STENCIL_OP, f.fail_op, "stencil op" ),
                depthFailOp: lookup( STENCIL_OP, f.depth_fail_op, "stencil op" ),
                passOp:      lookup( STENCIL_OP, f.pass_op, "stencil op" ),
            } );
            descriptor.stencilFront    = face( stencil.front );
            descriptor.stencilBack     = face( stencil.back );
            descriptor.stencilReadMask = stencil.read_mask;
            descriptor.stencilWriteMask = stencil.write_mask ?? 0xff;
        }

        return descriptor;
    }


    /**
     * プリミティブの設定
     *
     * @param state    - レンダーステート
     * @param topology - プリミティブの並び
     */
    static toPrimitiveState( state:    RenderState,
                             topology: GPUPrimitiveTopology ): GPUPrimitiveState
    {
        return {
            topology,
            cullMode:  lookup( CULL_MODE, state.cull, "cull mode" ),
            frontFace: lookup( FRONT_FACE, state.front_face, "front face" ),
        };
    }

}


export default WebGPURenderState;
