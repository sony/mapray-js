/**
 * レンダーステート
 *
 * WebGPU のパイプラインに含まれる状態と、WebGL2 で描画時に設定する状態を共通の形式で保持する。
 * 同じ状態の WebGPU パイプラインは、{@link key} を使って再利用できる。
 *
 * @internal
 */


/** GL の `polygonOffset( factor, units )` に対応する既定値 */
const NO_DEPTH_BIAS = 0;


// キーは構築時に一度だけ作るので、呼び出し側が後で書き換えても内容が変わらないよう凍結したものを持つ。
// 凍結済みのもの (ALPHA_BLEND など) は複製しない。同じ定数であることを同一性で判定する呼び出し側がある。
function frozenBlend( blend: RenderState.Blend ): RenderState.Blend
{
    return Object.isFrozen( blend ) ? blend : Object.freeze( { ...blend } );
}


function frozenStencil( stencil: RenderState.Stencil ): RenderState.Stencil
{
    if ( Object.isFrozen( stencil ) && Object.isFrozen( stencil.front ) && Object.isFrozen( stencil.back ) ) {
        return stencil;
    }
    return Object.freeze( { ...stencil,
                            front: Object.freeze( { ...stencil.front } ),
                            back:  Object.freeze( { ...stencil.back } ) } );
}


class RenderState {

    /** ブレンド。`null` は無効 */
    readonly blend: RenderState.Blend | null;

    /** 深度テストを行うか */
    readonly depth_test: boolean;

    /** 深度バッファへ書き込むか */
    readonly depth_write: boolean;

    /** 深度の比較関数 */
    readonly depth_func: RenderState.CompareFunc;

    /** ステンシル。`null` は無効 */
    readonly stencil: RenderState.Stencil | null;

    /** カリング */
    readonly cull: RenderState.CullMode;

    /** 表面の向き */
    readonly front_face: RenderState.FrontFace;

    /** カラーバッファへ書き込むか */
    readonly color_write: boolean;

    /** 深度オフセットの定数項 (GL の `polygonOffset` の units) */
    readonly depth_bias: number;

    /** 深度オフセットの傾き係数 (GL の `polygonOffset` の factor) */
    readonly depth_bias_slope_scale: number;


    /**
     * @param option - 省略したエントリは既定値になる
     */
    constructor( option: RenderState.Option = {} )
    {
        this.blend       = option.blend ? frozenBlend( option.blend ) : null;
        this.depth_test  = option.depth_test ?? true;
        this.depth_write = option.depth_write ?? true;
        this.depth_func  = option.depth_func ?? RenderState.CompareFunc.LESS_EQUAL;
        this.stencil     = option.stencil ? frozenStencil( option.stencil ) : null;
        this.cull        = option.cull ?? RenderState.CullMode.BACK;
        this.front_face  = option.front_face ?? RenderState.FrontFace.CCW;
        this.color_write = option.color_write ?? true;

        this.depth_bias             = option.depth_bias ?? NO_DEPTH_BIAS;
        this.depth_bias_slope_scale = option.depth_bias_slope_scale ?? NO_DEPTH_BIAS;

        this._key = RenderState._buildKey( this );
    }


    /**
     * レンダーステートの内容から決まるパイプラインのキャッシュキー
     */
    get key(): string { return this._key; }


    /**
     * 指定した設定だけを変更したレンダーステートを作る
     *
     * @param option - 上書きするエントリ
     */
    with( option: RenderState.Option ): RenderState
    {
        return new RenderState( {
            blend:                  option.blend                  !== undefined ? option.blend                  : this.blend,
            depth_test:             option.depth_test             ?? this.depth_test,
            depth_write:            option.depth_write            ?? this.depth_write,
            depth_func:             option.depth_func             ?? this.depth_func,
            stencil:                option.stencil                !== undefined ? option.stencil                : this.stencil,
            cull:                   option.cull                   ?? this.cull,
            front_face:             option.front_face             ?? this.front_face,
            color_write:            option.color_write            ?? this.color_write,
            depth_bias:             option.depth_bias             ?? this.depth_bias,
            depth_bias_slope_scale: option.depth_bias_slope_scale ?? this.depth_bias_slope_scale,
        } );
    }


    private static _buildKey( state: RenderState ): string
    {
        const b = state.blend;
        const blend_key = b ? `${b.src_color},${b.dst_color},${b.src_alpha},${b.dst_alpha}` : "-";

        const s = state.stencil;
        const face_key = ( f: RenderState.StencilFace ) =>
            `${f.compare},${f.fail_op},${f.depth_fail_op},${f.pass_op}`;
        const stencil_key = s
            ? `${face_key( s.front )}/${face_key( s.back )}/${s.reference},${s.read_mask},${s.write_mask ?? 0xff}`
            : "-";

        return [
            blend_key,
            stencil_key,
            state.depth_test ? 1 : 0,
            state.depth_write ? 1 : 0,
            state.depth_func,
            state.cull,
            state.front_face,
            state.color_write ? 1 : 0,
            state.depth_bias,
            state.depth_bias_slope_scale,
        ].join( "|" );
    }


    private readonly _key: string;

}


namespace RenderState {

/**
 * ブレンド係数
 *
 * ブレンド式は加算に固定する。
 */
export const enum BlendFactor {

    ZERO                     = "@@_RS_ZERO",
    ONE                      = "@@_RS_ONE",
    SRC_ALPHA                = "@@_RS_SRC_ALPHA",
    ONE_MINUS_SRC_ALPHA      = "@@_RS_ONE_MINUS_SRC_ALPHA",
    DST                      = "@@_RS_DST",
    ONE_MINUS_DST            = "@@_RS_ONE_MINUS_DST",
    DST_ALPHA                = "@@_RS_DST_ALPHA",
    ONE_MINUS_DST_ALPHA      = "@@_RS_ONE_MINUS_DST_ALPHA",

}


/**
 * 比較関数
 */
export const enum CompareFunc {

    NEVER         = "@@_RS_NEVER",
    LESS          = "@@_RS_LESS",
    EQUAL         = "@@_RS_EQUAL",
    LESS_EQUAL    = "@@_RS_LESS_EQUAL",
    GREATER       = "@@_RS_GREATER",
    NOT_EQUAL     = "@@_RS_NOT_EQUAL",
    ALWAYS        = "@@_RS_ALWAYS",

}


/**
 * ステンシル操作
 */
export const enum StencilOp {

    KEEP            = "@@_RS_KEEP",
    ZERO            = "@@_RS_SOP_ZERO",
    REPLACE         = "@@_RS_REPLACE",
    INVERT          = "@@_RS_INVERT",
    INCREMENT_WRAP  = "@@_RS_INCREMENT_WRAP",
    DECREMENT_WRAP  = "@@_RS_DECREMENT_WRAP",

}


/**
 * カリング
 */
export const enum CullMode {

    NONE  = "@@_RS_CULL_NONE",
    FRONT = "@@_RS_CULL_FRONT",
    BACK  = "@@_RS_CULL_BACK",

}


/**
 * 表面の向き
 */
export const enum FrontFace {

    CCW = "@@_RS_CCW",
    CW  = "@@_RS_CW",

}


/**
 * ブレンドの設定
 */
export interface Blend {

    src_color: BlendFactor;
    dst_color: BlendFactor;
    src_alpha: BlendFactor;
    dst_alpha: BlendFactor;

}


/**
 * ステンシルの片面分の設定
 */
export interface StencilFace {

    compare:       CompareFunc;
    fail_op:       StencilOp;
    depth_fail_op: StencilOp;
    pass_op:       StencilOp;

}


/**
 * ステンシルの設定
 */
export interface Stencil {

    front:     StencilFace;
    back:      StencilFace;
    reference: number;
    read_mask: number;

    /** 書き込むビット。省略時は全ビット (0xff) */
    write_mask?: number;

}


/**
 * {@link RenderState.constructor} のオプション
 */
export interface Option {

    /** @defaultValue `null` (ブレンド無効) */
    blend?: Blend | null;

    /** @defaultValue `true` */
    depth_test?: boolean;

    /** @defaultValue `true` */
    depth_write?: boolean;

    /** @defaultValue {@link CompareFunc.LESS_EQUAL} */
    depth_func?: CompareFunc;

    /** @defaultValue `null` (ステンシル無効) */
    stencil?: Stencil | null;

    /** @defaultValue {@link CullMode.BACK} */
    cull?: CullMode;

    /** @defaultValue {@link FrontFace.CCW} */
    front_face?: FrontFace;

    /** @defaultValue `true` */
    color_write?: boolean;

    /** @defaultValue `0` */
    depth_bias?: number;

    /** @defaultValue `0` */
    depth_bias_slope_scale?: number;

}


/**
 * マテリアルで共有するレンダーステート
 */
export const ALPHA_BLEND: Blend = Object.freeze( {
    src_color: BlendFactor.SRC_ALPHA,
    dst_color: BlendFactor.ONE_MINUS_SRC_ALPHA,
    src_alpha: BlendFactor.ZERO,
    dst_alpha: BlendFactor.ONE,
} );


export const PREMULTIPLIED_BLEND: Blend = Object.freeze( {
    src_color: BlendFactor.ONE,
    dst_color: BlendFactor.ONE_MINUS_SRC_ALPHA,
    src_alpha: BlendFactor.ZERO,
    dst_alpha: BlendFactor.ONE,
} );


} // namespace RenderState


export default RenderState;
