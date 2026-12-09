import TextureFormat from "./TextureFormat";
import type GpuTexture from "./GpuTexture";
import type GpuTextureView from "./GpuTextureView";


/** Default color clear value. */
const DEFAULT_CLEAR_VALUE: readonly [ number, number, number, number ] = Object.freeze( [ 0, 0, 0, 1 ] as const );


/**
 * レンダーパスのディスクリプタ
 *
 * アタッチメントごとに、パスの開始時と終了時に内容をどう扱うかを指定する。
 * 描画先のテクスチャは {@link RenderPass.Targets} で渡す。
 *
 * WebGPU の `loadOp` によるクリアはパスの開始時に行われる。フレームの途中でクリアするには、
 * パスを開き直して対象のアタッチメントに `CLEAR` を指定する。
 */
class RenderPass {

    /** カラーアタッチメント */
    readonly color: readonly RenderPass.ColorAttachment[];

    /** 深度・ステンシルアタッチメント。アタッチメントがない場合は `null` */
    readonly depth_stencil: RenderPass.DepthStencilAttachment | null;

    /**
     * サンプル数
     *
     * WebGPU では 1 または 4 を指定する。WebGL2 ではこの値を使用しない。
     */
    readonly sample_count: number;

    /**
     * ディザリングを有効にするか
     *
     * WebGL2 でのみ使用する。
     */
    readonly dither: boolean;


    /**
     * @param option - パスの内容
     */
    constructor( option: RenderPass.Option )
    {
        this.color         = Object.freeze( ( option.color ?? [] ).map( a => RenderPass._normalizeColor( a ) ) );
        this.depth_stencil = option.depth_stencil ? Object.freeze( RenderPass._normalizeDepth( option.depth_stencil ) ) : null;
        this.sample_count  = option.sample_count ?? 1;
        this.dither        = option.dither ?? true;

        if ( this.color.length === 0 && this.depth_stencil === null ) {
            throw new Error( "mapray: a render pass needs at least one attachment" );
        }
        if ( this.sample_count < 1 ) {
            throw new Error( `mapray: invalid sample count: ${this.sample_count}` );
        }

        this._color_formats = Object.freeze( this.color.map( a => a.format ) );
        this._key = [
            this._color_formats.join( "," ),
            this.depth_stencil?.format ?? "-",
            this.sample_count,
        ].join( "|" );
    }


    /**
     * アタッチメントのフォーマットとサンプル数から決まる、パイプライン互換性のキー
     */
    get key(): string { return this._key; }


    /** カラーアタッチメントのフォーマット */
    get color_formats(): readonly TextureFormat.Format[]
    {
        return this._color_formats;
    }


    /** 深度アタッチメントのフォーマット。アタッチメントがない場合は `null` */
    get depth_format(): TextureFormat.Format | null
    {
        return this.depth_stencil?.format ?? null;
    }


    /** 深度をクリアするか */
    get clears_depth(): boolean
    {
        return this.depth_stencil?.depth_load_op === RenderPass.LoadOp.CLEAR;
    }


    /**
     * 指定した設定だけを変更したパスを作る
     *
     * フレームの途中でクリアするときは、対象のアタッチメントの読み込み操作を変更する。
     *
     * @param option - 上書きするエントリ
     */
    with( option: RenderPass.Option ): RenderPass
    {
        return new RenderPass( {
            color:         option.color ?? this.color.map( a => ( { ...a } ) ),
            depth_stencil: option.depth_stencil !== undefined
                ? option.depth_stencil
                : ( this.depth_stencil ? { ...this.depth_stencil } : null ),
            sample_count:  option.sample_count ?? this.sample_count,
            dither:        option.dither ?? this.dither,
        } );
    }


    private static _normalizeColor( a: RenderPass.ColorAttachmentOption ): RenderPass.ColorAttachment
    {
        const clear_value: readonly [ number, number, number, number ] = a.clear_value
            ? Object.freeze( [ a.clear_value[0], a.clear_value[1], a.clear_value[2], a.clear_value[3] ] as const )
            : DEFAULT_CLEAR_VALUE;
        return Object.freeze( {
            format:      a.format,
            load_op:     a.load_op ?? RenderPass.LoadOp.LOAD,
            clear_value,
            store_op:    a.store_op ?? RenderPass.StoreOp.STORE,
        } );
    }


    private static _normalizeDepth( a: RenderPass.DepthStencilAttachmentOption ): RenderPass.DepthStencilAttachment
    {
        const has_stencil = a.format === TextureFormat.Format.DEPTH24_STENCIL8
                         || a.format === TextureFormat.Format.DEPTH32F_STENCIL8;
        return {
            format:              a.format,
            depth_load_op:       a.depth_load_op ?? RenderPass.LoadOp.LOAD,
            depth_clear_value:   a.depth_clear_value ?? 1,
            depth_store_op:      a.depth_store_op ?? RenderPass.StoreOp.STORE,
            has_stencil,
            stencil_load_op:     has_stencil ? ( a.stencil_load_op ?? RenderPass.LoadOp.LOAD ) : RenderPass.LoadOp.LOAD,
            stencil_clear_value: a.stencil_clear_value ?? 0,
            stencil_store_op:    has_stencil ? ( a.stencil_store_op ?? RenderPass.StoreOp.STORE ) : RenderPass.StoreOp.STORE,
        };
    }


    private readonly _color_formats: readonly TextureFormat.Format[];
    private readonly _key: string;

}


namespace RenderPass {

/**
 * パス開始時の読み込み操作
 */
export const enum LoadOp {

    /** 前の内容を残す */
    LOAD  = "@@_RP_LOAD",

    /** クリア値で埋める */
    CLEAR = "@@_RP_CLEAR",

}


/**
 * パス終了時の保存操作
 */
export const enum StoreOp {

    /** 書き戻す */
    STORE   = "@@_RP_STORE",

    /** パスの終了後に内容を参照しないアタッチメントに指定する */
    DISCARD = "@@_RP_DISCARD",

}


export interface ColorAttachmentOption {
    format: TextureFormat.Format;
    load_op?: LoadOp;
    clear_value?: readonly [ number, number, number, number ];
    store_op?: StoreOp;
}


export interface ColorAttachment {
    readonly format: TextureFormat.Format;
    readonly load_op: LoadOp;
    readonly clear_value: readonly [ number, number, number, number ];
    readonly store_op: StoreOp;
}


export interface DepthStencilAttachmentOption {
    format: TextureFormat.Format;
    depth_load_op?: LoadOp;
    depth_clear_value?: number;
    depth_store_op?: StoreOp;
    stencil_load_op?: LoadOp;
    stencil_clear_value?: number;
    stencil_store_op?: StoreOp;
}


export interface DepthStencilAttachment {
    readonly format: TextureFormat.Format;
    readonly depth_load_op: LoadOp;
    readonly depth_clear_value: number;
    readonly depth_store_op: StoreOp;
    /** フォーマットがステンシルを持つか */
    readonly has_stencil: boolean;
    readonly stencil_load_op: LoadOp;
    readonly stencil_clear_value: number;
    readonly stencil_store_op: StoreOp;
}


/**
 * {@link RenderPass.constructor} のオプション
 */
export interface Option {

    color?: ColorAttachmentOption[];

    depth_stencil?: DepthStencilAttachmentOption | null;

    /** @defaultValue `1` */
    sample_count?: number;

    /** ディザリングを有効にするか ({@link RenderPass.dither}) @defaultValue `true` */
    dither?: boolean;

}

/**
 * 描画先のテクスチャまたはテクスチャビュー
 *
 * テクスチャを渡すとミップレベル 0 に描画する。ビューを渡すと指定されたレイヤーとミップレベルに描画する。
 */
export type TargetTexture = GpuTexture | GpuTextureView;


/**
 * {@link Device.beginRenderPass} に渡す描画先
 *
 * `color` と `depth_stencil` の両方を省略するとキャンバスに描画する。
 * WebGL2 で自前のフレームバッファへ描画する場合は、そのアタッチメントを指定する。
 */
export interface Targets {

    /** カラーアタッチメント。{@link RenderPass.color} と同じ数 */
    color?: TargetTexture[];

    /** マルチサンプルの解決先。解決先のないアタッチメントには `undefined` を指定する */
    resolve?: ( TargetTexture | undefined )[];

    /** 深度・ステンシルアタッチメント */
    depth_stencil?: TargetTexture;

}

} // namespace RenderPass


export default RenderPass;
