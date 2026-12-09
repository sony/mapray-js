import RenderState from "./RenderState";


/**
 * サンプラの状態
 *
 * シェーダステージごとのサンプラ数を抑えるため、同じ設定のサンプラをテクスチャ間で共有する。
 * WebGPU の `maxSamplersPerShaderStage` の保証値は 16。
 *
 * 縮小フィルタとミップレベル間のフィルタは独立して指定する。
 */
class SamplerState {

    /** 拡大フィルタ */
    readonly mag_filter: SamplerState.Filter;

    /** 縮小フィルタ */
    readonly min_filter: SamplerState.Filter;

    /** ミップレベル間のフィルタ */
    readonly mip_filter: SamplerState.MipFilter;

    /** u 方向の繰り返し方 */
    readonly address_u: SamplerState.AddressMode;

    /** v 方向の繰り返し方 */
    readonly address_v: SamplerState.AddressMode;

    /** w 方向の繰り返し方。3D テクスチャだけが使う */
    readonly address_w: SamplerState.AddressMode;

    /** 異方性フィルタの最大値。1 は無効 */
    readonly max_anisotropy: number;

    /**
     * 深度比較サンプラの比較関数。通常のサンプラでは `null`
     */
    readonly compare: RenderState.CompareFunc | null;


    /**
     * @param option - 省略したエントリは既定値になる
     *
     * @throws Error
     * 異方性フィルタを有効にし、拡大・縮小フィルタに非線形フィルタか、ミップフィルタに `NEAREST` を指定した場合
     */
    constructor( option: SamplerState.Option = {} )
    {
        this.mag_filter     = option.mag_filter ?? SamplerState.Filter.LINEAR;
        this.min_filter     = option.min_filter ?? SamplerState.Filter.LINEAR;
        this.mip_filter     = option.mip_filter ?? SamplerState.MipFilter.NONE;
        this.address_u      = option.address_u ?? SamplerState.AddressMode.CLAMP_TO_EDGE;
        this.address_v      = option.address_v ?? SamplerState.AddressMode.CLAMP_TO_EDGE;
        this.address_w      = option.address_w ?? SamplerState.AddressMode.CLAMP_TO_EDGE;
        this.max_anisotropy = option.max_anisotropy ?? 1;
        this.compare        = option.compare ?? null;

        if ( this.max_anisotropy > 1 ) {
            // WebGPU の異方性フィルタには、3 種類のフィルタすべてに線形補間が必要。
            // ミップフィルタが NONE の場合も、WebGPU には linear を渡す。
            const linear = this.mag_filter === SamplerState.Filter.LINEAR
                        && this.min_filter === SamplerState.Filter.LINEAR
                        && this.mip_filter !== SamplerState.MipFilter.NEAREST;
            if ( !linear ) {
                throw new Error(
                    "mapray: maxAnisotropy > 1 requires linear mag/min filters and a non-nearest mip filter" );
            }
        }

        this._key = [
            this.mag_filter, this.min_filter, this.mip_filter,
            this.address_u, this.address_v, this.address_w,
            this.max_anisotropy,
            this.compare ?? "-",
        ].join( "|" );
    }


    /**
     * サンプラの設定から決まるキャッシュキー
     */
    get key(): string { return this._key; }


    /**
     * 指定した設定だけを変更したサンプラの状態を作る
     *
     * @param option - 上書きするエントリ
     */
    with( option: SamplerState.Option ): SamplerState
    {
        return new SamplerState( {
            mag_filter:     option.mag_filter ?? this.mag_filter,
            min_filter:     option.min_filter ?? this.min_filter,
            mip_filter:     option.mip_filter ?? this.mip_filter,
            address_u:      option.address_u ?? this.address_u,
            address_v:      option.address_v ?? this.address_v,
            address_w:      option.address_w ?? this.address_w,
            max_anisotropy: option.max_anisotropy ?? this.max_anisotropy,
            compare:        option.compare !== undefined ? option.compare : this.compare,
        } );
    }


    private readonly _key: string;

}


namespace SamplerState {

/**
 * 拡大・縮小フィルタ
 */
export const enum Filter {

    NEAREST = "@@_SS_NEAREST",
    LINEAR  = "@@_SS_LINEAR",

}


/**
 * ミップレベル間のフィルタ
 */
export const enum MipFilter {

    /**
     * ミップマップのないテクスチャに使う
     *
     * ミップマップのあるテクスチャに使うと、ミップレベルの選択がバックエンドによって異なる。
     */
    NONE    = "@@_SS_MIP_NONE",
    NEAREST = "@@_SS_MIP_NEAREST",
    LINEAR  = "@@_SS_MIP_LINEAR",

}


/**
 * 範囲外の座標の扱い
 */
export const enum AddressMode {

    CLAMP_TO_EDGE = "@@_SS_CLAMP_TO_EDGE",
    REPEAT        = "@@_SS_REPEAT",
    MIRROR_REPEAT = "@@_SS_MIRROR_REPEAT",

}


/**
 * {@link SamplerState.constructor} のオプション
 */
export interface Option {

    /** @defaultValue {@link Filter.LINEAR} */
    mag_filter?: Filter;

    /** @defaultValue {@link Filter.LINEAR} */
    min_filter?: Filter;

    /** @defaultValue {@link MipFilter.NONE} */
    mip_filter?: MipFilter;

    /** @defaultValue {@link AddressMode.CLAMP_TO_EDGE} */
    address_u?: AddressMode;

    /** @defaultValue {@link AddressMode.CLAMP_TO_EDGE} */
    address_v?: AddressMode;

    /** @defaultValue {@link AddressMode.CLAMP_TO_EDGE} */
    address_w?: AddressMode;

    /** @defaultValue `1` */
    max_anisotropy?: number;

    /** @defaultValue `null` */
    compare?: RenderState.CompareFunc | null;

}


/** タイル画像などに使うサンプラ */
export const TRILINEAR_REPEAT = new SamplerState( {
    mip_filter: MipFilter.LINEAR,
    address_u:  AddressMode.REPEAT,
    address_v:  AddressMode.REPEAT,
} );

/** 文字やアイコンに使うサンプラ */
export const LINEAR_CLAMP = new SamplerState();

/** 描画先のテクスチャに使うサンプラ */
export const LINEAR_REPEAT = new SamplerState( {
    address_u:  AddressMode.REPEAT,
    address_v:  AddressMode.REPEAT,
} );

/** 単色テクスチャやカラーマップに使うサンプラ */
export const NEAREST_REPEAT = new SamplerState( {
    mag_filter: Filter.NEAREST,
    min_filter: Filter.NEAREST,
    address_u:  AddressMode.REPEAT,
    address_v:  AddressMode.REPEAT,
} );

/** 3D ノイズなど、3 軸で繰り返すテクスチャに使うサンプラ */
export const LINEAR_REPEAT_3D = new SamplerState( {
    address_u:  AddressMode.REPEAT,
    address_v:  AddressMode.REPEAT,
    address_w:  AddressMode.REPEAT,
} );

/** 標高マップに使うサンプラ */
export const NEAREST_CLAMP = new SamplerState( {
    mag_filter: Filter.NEAREST,
    min_filter: Filter.NEAREST,
} );

} // namespace SamplerState


export default SamplerState;
