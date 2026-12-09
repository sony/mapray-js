/**
 * レンダーステートを WebGL2 へ適用する
 *
 * WebGPU ではパイプラインに埋め込まれる {@link RenderState} を `gl.enable` などで切り替える。
 * 前回から変わった状態だけを WebGL に設定する。
 *
 * @internal
 */

import RenderState from "../RenderState";
import { lookup } from "../lookup";


class WebGL2RenderState {

    /**
     * @param gl - WebGL2 コンテキスト
     */
    constructor( gl: WebGL2RenderingContext )
    {
        this._gl      = gl;
        this._current = null;

        this._blend_factor = {
            "@@_RS_ZERO":                gl.ZERO,
            "@@_RS_ONE":                 gl.ONE,
            "@@_RS_SRC_ALPHA":           gl.SRC_ALPHA,
            "@@_RS_ONE_MINUS_SRC_ALPHA": gl.ONE_MINUS_SRC_ALPHA,
            "@@_RS_DST":                 gl.DST_COLOR,
            "@@_RS_ONE_MINUS_DST":       gl.ONE_MINUS_DST_COLOR,
            "@@_RS_DST_ALPHA":           gl.DST_ALPHA,
            "@@_RS_ONE_MINUS_DST_ALPHA": gl.ONE_MINUS_DST_ALPHA,
        };

        this._compare_func = compareFuncTable( gl );

        this._stencil_op = {
            "@@_RS_KEEP":            gl.KEEP,
            "@@_RS_SOP_ZERO":        gl.ZERO,
            "@@_RS_REPLACE":         gl.REPLACE,
            "@@_RS_INVERT":          gl.INVERT,
            "@@_RS_INCREMENT_WRAP":  gl.INCR_WRAP,
            "@@_RS_DECREMENT_WRAP":  gl.DECR_WRAP,
        };
    }


    /**
     * 状態を適用する
     *
     * @param state - レンダーステート
     */
    apply( state: RenderState ): void
    {
        const gl   = this._gl;
        const prev = this._current;

        this.forgetOutsidePass();
        if ( prev && prev.key === state.key ) return;

        // ---- ブレンド ----
        const blend = state.blend;
        if ( !prev || ( prev.blend !== null ) !== ( blend !== null ) ) {
            if ( blend ) gl.enable( gl.BLEND );
            else         gl.disable( gl.BLEND );
        }
        if ( blend ) {
            if ( !this._additive_blend_known ) {
                gl.blendEquation( gl.FUNC_ADD );
                this._additive_blend_known = true;
            }
            const pb = prev?.blend;
            if ( !pb || pb.src_color !== blend.src_color || pb.dst_color !== blend.dst_color ||
                        pb.src_alpha !== blend.src_alpha || pb.dst_alpha !== blend.dst_alpha ) {
                gl.blendFuncSeparate(
                    this._factor( blend.src_color ), this._factor( blend.dst_color ),
                    this._factor( blend.src_alpha ), this._factor( blend.dst_alpha ) );
            }
        }

        // ---- 深度 ----
        if ( !prev || prev.depth_test !== state.depth_test ) {
            if ( state.depth_test ) gl.enable( gl.DEPTH_TEST );
            else                    gl.disable( gl.DEPTH_TEST );
        }
        if ( !prev || prev.depth_func !== state.depth_func ) {
            gl.depthFunc( this._compare( state.depth_func ) );
        }
        if ( !prev || prev.depth_write !== state.depth_write ) {
            gl.depthMask( state.depth_write );
        }

        // ---- ステンシル ----
        const stencil = state.stencil;
        if ( !prev || ( prev.stencil !== null ) !== ( stencil !== null ) ) {
            if ( stencil ) gl.enable( gl.STENCIL_TEST );
            else           gl.disable( gl.STENCIL_TEST );
        }
        if ( stencil ) {
            const ps = prev?.stencil;
            const changed = !ps || ps.reference !== stencil.reference || ps.read_mask !== stencil.read_mask;
            const write_mask = stencil.write_mask ?? 0xff;
            if ( !ps || ( ps.write_mask ?? 0xff ) !== write_mask ) gl.stencilMask( write_mask );
            this._applyStencilFace( gl.FRONT, stencil.front, stencil, ps?.front, changed );
            this._applyStencilFace( gl.BACK,  stencil.back,  stencil, ps?.back,  changed );
        }

        // ---- カリング ----
        if ( !prev || prev.cull !== state.cull ) {
            if ( state.cull === RenderState.CullMode.NONE ) {
                gl.disable( gl.CULL_FACE );
            }
            else {
                gl.enable( gl.CULL_FACE );
                gl.cullFace( state.cull === RenderState.CullMode.FRONT ? gl.FRONT : gl.BACK );
            }
        }
        if ( !prev || prev.front_face !== state.front_face ) {
            gl.frontFace( state.front_face === RenderState.FrontFace.CW ? gl.CW : gl.CCW );
        }

        // ---- カラーマスク ----
        if ( !prev || prev.color_write !== state.color_write ) {
            const w = state.color_write;
            gl.colorMask( w, w, w, w );
        }

        // ---- 深度オフセット ----
        const biased = state.depth_bias !== 0 || state.depth_bias_slope_scale !== 0;
        const prev_biased = prev ? ( prev.depth_bias !== 0 || prev.depth_bias_slope_scale !== 0 ) : false;
        if ( !prev || biased !== prev_biased ) {
            if ( biased ) gl.enable( gl.POLYGON_OFFSET_FILL );
            else          gl.disable( gl.POLYGON_OFFSET_FILL );
        }
        if ( biased && ( !prev || prev.depth_bias !== state.depth_bias ||
                                  prev.depth_bias_slope_scale !== state.depth_bias_slope_scale ) ) {
            // GL は (factor, units) の順。WebGPU の slope scale が factor に当たる
            gl.polygonOffset( state.depth_bias_slope_scale, state.depth_bias );
        }

        this._current = state;
    }


    /**
     * パスの外で GL を直接呼ぶ描画の前に、レンダーステートを当てる
     *
     * 前回ここで当てたときと同じレンダーステート・同じ描画先で、その後に {@link forgetOutsidePass} が呼ばれていなければ、
     * GL を呼ばずに `false` を返す。GL を直接呼ぶ描画が続く間は、最初の 1 回だけ当てる。
     * ステートキャッシュを無効化してから、すべての項目を `state` の値に設定する。
     *
     * {@link invalidate} は直接描画の後に毎回呼ばれるため、再適用の判定には使わない。
     * レンダーパスを開始するときは、{@link forgetOutsidePass} で再適用を予約する。
     *
     * @param state  - レンダーステート
     * @param target - 描画先のフレームバッファ。`null` は既定のフレームバッファ
     *
     * @return 当てたとき `true`
     */
    applyOutsidePass( state: RenderState, target: WebGLFramebuffer | null ): boolean
    {
        const last = this._outside_pass;
        if ( last !== null && last.state.key === state.key && last.target === target ) return false;

        this.invalidate( true );
        this.apply( state );
        this._outside_pass = { state, target };
        return true;
    }


    /**
     * {@link applyOutsidePass} で適用した状態の記録を無効化する
     *
     * レンダーステートかビューポートを GL へ送る所 (パスを開くとき、クリア、{@link apply}) が呼ぶ。
     */
    forgetOutsidePass(): void
    {
        this._outside_pass = null;
    }


    /**
     * プログラムをバインドする
     *
     * 同じプログラムなら何もしない。GL へ `useProgram` を出す経路はここに 1 本化する。
     * 別の経路でバインドした後は {@link invalidate} を呼ぶこと。
     */
    useProgram( program: WebGLProgram | null ): void
    {
        if ( this._program === program ) return;
        this._gl.useProgram( program );
        this._program = program;
    }


    /**
     * `DITHER` を切り替える。前と同じなら何もしない
     *
     * @param enabled - ディザリングをするか
     */
    applyDither( enabled: boolean ): void
    {
        if ( this._dither === enabled ) return;
        const gl = this._gl;
        if ( enabled ) gl.enable( gl.DITHER );
        else           gl.disable( gl.DITHER );
        this._dither = enabled;
    }


    /** 外部 GL のあと、次にデバイスが描画先を使うときにシザーを戻す。 */
    forgetScissor(): void
    {
        this._scissor_unknown = true;
    }


    /** 組み込みのパスは自身で設定したシザーを終了時に解除する。 */
    restoreScissor(): void
    {
        if ( !this._scissor_unknown ) return;
        const gl = this._gl;
        gl.disable( gl.SCISSOR_TEST );
        this._scissor_unknown = false;
    }


    /**
     * ステートキャッシュが持っている状態を捨てる
     *
     * 生の `gl` で状態を触った後に呼ぶ。次の適用は全エントリを送り直す。
     * ディザの記録は捨てない。パスを開くたびにここを通るので、捨てると毎回 `DITHER` を送り直す。
     * そのため `DITHER` は生の `gl` で切り替えず、パスの `RenderPass.dither` で決める。
     *
     * @param keep_blend_equation - ブレンド式が変わらない内部処理では、その記録を保持する
     */
    invalidate( keep_blend_equation: boolean = false ): void
    {
        this._current = null;
        this._program = undefined;
        if ( !keep_blend_equation ) this._additive_blend_known = false;
    }


    private _applyStencilFace( face:      GLenum,
                               next:      RenderState.StencilFace,
                               stencil:   RenderState.Stencil,
                               prev:      RenderState.StencilFace | undefined,
                               ref_changed: boolean ): void
    {
        const gl = this._gl;

        if ( ref_changed || !prev || prev.compare !== next.compare ) {
            gl.stencilFuncSeparate( face, this._compare( next.compare ),
                                    stencil.reference, stencil.read_mask );
        }
        if ( !prev || prev.fail_op !== next.fail_op ||
                      prev.depth_fail_op !== next.depth_fail_op ||
                      prev.pass_op !== next.pass_op ) {
            gl.stencilOpSeparate( face, this._op( next.fail_op ),
                                  this._op( next.depth_fail_op ), this._op( next.pass_op ) );
        }
    }


    private _factor( value: RenderState.BlendFactor ): GLenum
    {
        return lookup( this._blend_factor, value, "blend factor" );
    }


    private _compare( value: RenderState.CompareFunc ): GLenum
    {
        return lookup( this._compare_func, value, "compare function" );
    }


    private _op( value: RenderState.StencilOp ): GLenum
    {
        return lookup( this._stencil_op, value, "stencil op" );
    }


    private readonly _gl:            WebGL2RenderingContext;
    private readonly _blend_factor:  { [key: string]: GLenum };
    private readonly _compare_func:  { [key: string]: GLenum };
    private readonly _stencil_op:    { [key: string]: GLenum };
    private _current:                RenderState | null;
    /** バインドされているプログラム。`undefined` は不明 */
    private _program:                WebGLProgram | null | undefined = undefined;
    /** {@link applyOutsidePass} が最後に当てたレンダーステートと描画先。`null` は覚えが無い */
    private _outside_pass: { state: RenderState, target: WebGLFramebuffer | null } | null = null;
    /** `DITHER` の状態。GL の初期値は有効 */
    private _dither:                 boolean = true;

    /** 外部 GL を許した後は、次にブレンドを使う描画で式を戻す。 */
    private _additive_blend_known = false;
    private _scissor_unknown = false;

}


/**
 * {@link RenderState.CompareFunc} から GL の比較関数への表 (深度・ステンシル・サンプラの比較で共通)
 *
 * @param gl - WebGL2 コンテキスト
 *
 * @internal
 */
export function compareFuncTable( gl: WebGL2RenderingContext ): { [func: string]: GLenum }
{
    return {
        "@@_RS_NEVER":         gl.NEVER,
        "@@_RS_LESS":          gl.LESS,
        "@@_RS_EQUAL":         gl.EQUAL,
        "@@_RS_LESS_EQUAL":    gl.LEQUAL,
        "@@_RS_GREATER":       gl.GREATER,
        "@@_RS_NOT_EQUAL":     gl.NOTEQUAL,
        "@@_RS_ALWAYS":        gl.ALWAYS,
    };
}


export default WebGL2RenderState;
