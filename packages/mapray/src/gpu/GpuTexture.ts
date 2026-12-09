import TextureFormat from "./TextureFormat";
import SamplerState from "./SamplerState";
import GpuTextureView from "./GpuTextureView";


/**
 * GPU テクスチャ
 *
 * 生成時にフォーマット、寸法、ミップレベル数、用途を固定する。
 * フィルタとアドレスモードは {@link SamplerState} で指定する。
 */
abstract class GpuTexture {

    /** 幅 */
    readonly width: number;

    /** 高さ */
    readonly height: number;

    /** 奥行き。2D では 1 */
    readonly depth: number;

    /** 2D 配列のレイヤー数。配列でなければ 1 */
    readonly layers: number;

    /** 2D 配列か。レイヤーが 1 枚でも配列としてバインドするものは真 */
    readonly is_array: boolean;

    /** フォーマット */
    readonly format: TextureFormat.Format;

    /** ミップレベル数 */
    readonly mip_level_count: number;

    /** マルチサンプル数。1 なら単一サンプル */
    readonly sample_count: number;

    /** 用途 */
    readonly usage: GpuTexture.Usage;

    /** サンプリングするときのサンプラ */
    readonly sampler_state: SamplerState;

    /**
     * 破棄済みか
     *
     * 破棄済みのテクスチャを含むバインドグループは再利用できない。
     */
    get destroyed(): boolean { return this._destroyed; }


    /**
     * @param option - 生成オプション
     */
    protected constructor( option: GpuTexture.Option )
    {
        const depth  = option.depth ?? 1;
        const layers = option.layers ?? 1;

        if ( option.width <= 0 || option.height <= 0 || depth <= 0 || layers <= 0 ) {
            throw new Error( `mapray: invalid texture size: ${option.width}x${option.height}x${depth} (${layers} layers)` );
        }
        if ( option.layers !== undefined && depth > 1 ) {
            throw new Error( "mapray: a texture cannot be both 3D and a 2D array" );
        }

        const mip_level_count = option.mip_level_count ?? 1;
        const max_levels = GpuTexture.mipLevelCount( option.width, option.height, depth );
        if ( mip_level_count < 1 || mip_level_count > max_levels ) {
            const size = `${option.width}x${option.height}` + ( depth > 1 ? `x${depth}` : "" );
            throw new Error(
                `mapray: mip level count ${mip_level_count} is out of range for ` +
                `${size} (max ${max_levels})` );
        }

        this.width           = option.width;
        this.height          = option.height;
        this.depth           = depth;
        this.layers          = layers;
        this.is_array        = option.layers !== undefined;
        this.format          = option.format;
        this.mip_level_count = mip_level_count;
        this.sample_count    = option.sample_count ?? 1;
        // 整数は線形補間でサンプリングできないので、既定は最近傍 (両バックエンドで同じ)
        this.sampler_state = option.sampler ?? ( TextureFormat.isUnsignedInteger( option.format ) ? SamplerState.NEAREST_CLAMP
                                                                                              : SamplerState.LINEAR_CLAMP );
        this.usage = {
            // マルチサンプルのテクスチャはサンプリングできないので、既定はサンプル数が 1 のときだけ真
            sampled:       option.usage?.sampled ?? ( ( option.sample_count ?? 1 ) === 1 ),
            render_target: option.usage?.render_target ?? false,
            copy_src:      option.usage?.copy_src ?? false,
        };

        if ( !TextureFormat.isRenderable( option.format ) ) {
            // 圧縮テクスチャは描画先にできないため、ミップレベルごとにデータを書き込む。
            if ( this.usage.render_target ) {
                throw new Error( `mapray: ${option.format} cannot be a render target` );
            }
            // サンプル数を先に見る。マルチサンプルでは sampled の既定が偽になり、理由を取り違える
            if ( this.sample_count > 1 ) {
                throw new Error( `mapray: ${option.format} cannot be multisampled` );
            }
            if ( !this.usage.sampled ) {
                throw new Error( `mapray: ${option.format} must be sampled` );
            }
            if ( depth > 1 || this.is_array ) {
                throw new Error( `mapray: ${option.format} must be a 2D texture` );
            }
            const [ block_width, block_height ] = TextureFormat.roundUpToBlock( option.format, option.width, option.height );
            if ( block_width !== option.width || block_height !== option.height ) {
                // WebGPU では圧縮テクスチャの幅と高さがブロックサイズの倍数である必要がある。
                throw new Error( `mapray: the size ${option.width}x${option.height} of ${option.format} is not a multiple of its block size` );
            }
        }
        else if ( mip_level_count > 1 && !this.usage.render_target ) {
            // ミップマップの生成時は、各ミップレベルを描画先に使う。
            throw new Error( "mapray: a texture with mip levels must allow use as a render target" );
        }
        if ( this.usage.copy_src && !TextureFormat.isCopyable( option.format ) ) {
            throw new Error( `mapray: ${option.format} cannot be used as a copy source` );
        }
        if ( this.sample_count > 1 ) {
            if ( this.usage.sampled ) {
                throw new Error( "mapray: a multisample texture cannot be sampled;"
                               + " resolve it into a single-sample one first" );
            }
            if ( !this.usage.render_target ) {
                throw new Error( "mapray: a multisample texture must be a render target" );
            }
            if ( mip_level_count > 1 ) {
                throw new Error( "mapray: a multisample texture cannot have mip levels" );
            }
            if ( depth > 1 ) {
                throw new Error( "mapray: a multisample texture cannot be 3D" );
            }
            if ( this.is_array ) {
                throw new Error( "mapray: a multisample texture cannot be a 2D array" );
            }
        }
    }


    /**
     * 生データを書き込む
     *
     * 最初の行がテクスチャ座標の `v = 0` に対応する。
     *
     * 圧縮フォーマットはミップレベル単位で書き込む。`data` の各ブロックはパディングなしで並べる。
     *
     * @param data   - ピクセルデータ
     * @param option - 書き込み範囲
     *
     * @throws Error
     * 圧縮フォーマットに `x`・`y`・`width`・`height`・`bytes_per_row` を渡したとき、
     * 圧縮フォーマットで `data` のバイト数がそのミップレベルのバイト数と違うとき
     */
    abstract writeData( data: ArrayBufferView, option?: GpuTexture.WriteOption ): void;


    /**
     * 画像から書き込む
     *
     * @param source - 元画像
     * @param option - 書き込みオプション
     *
     * @throws Error
     * 描画先にできないフォーマット (圧縮) のとき
     */
    writeImage( source: GpuTexture.ImageSource, option?: GpuTexture.ImageOption ): void
    {
        this._assertRenderable( "writeImage" );
        this._writeImage( source, option );
    }


    /**
     * ミップレベルを生成する
     *
     * @throws Error
     * 描画先にできないフォーマット (圧縮) のとき
     */
    generateMipmaps(): void
    {
        this._assertRenderable( "generateMipmaps" );
        this._generateMipmaps();
    }


    /** {@link writeImage} の実装 */
    protected abstract _writeImage( source: GpuTexture.ImageSource, option?: GpuTexture.ImageOption ): void;


    /** {@link generateMipmaps} の実装 */
    protected abstract _generateMipmaps(): void;


    /**
     * 描画先のアタッチメントに使う、単一のレイヤーとミップレベルのビューを生成する。
     *
     * @param option - 対象のレイヤーとミップレベル
     *
     * @throws Error
     * 描画先にできないフォーマット (圧縮) のとき、2D 配列でないとき、`usage.sampled` が偽のとき、レイヤーまたはミップレベルが範囲外のとき
     */
    createView( option: GpuTextureView.Option ): GpuTextureView
    {
        return new GpuTextureView( this, option );
    }


    /**
     * リソースを破棄する
     *
     * 実装では {@link _destroyed} を `true` にする。
     */
    abstract destroy(): void;


    /**
     * 寸法から作れるミップレベル数
     *
     * @param width  - 幅
     * @param height - 高さ
     * @param depth  - 3D テクスチャの奥行き。2D 配列のレイヤー数は含めない。
     */
    static mipLevelCount( width: number, height: number, depth: number = 1 ): number
    {
        return 1 + Math.floor( Math.log2( Math.max( width, height, depth ) ) );
    }


    /**
     * ミップレベルの幅と高さ
     *
     * @param level - ミップレベル
     */
    mipLevelSize( level: number ): [ width: number, height: number ]
    {
        // JavaScript のビットシフトはシフト量を 32 で割った余りを使う。
        const shift = Math.min( level, 31 );
        return [ Math.max( 1, this.width >> shift ), Math.max( 1, this.height >> shift ) ];
    }


    /** 3D の奥行きはミップごとに縮むが、2D 配列のレイヤー数は全ミップで共通。 */
    protected _writeDepth( option: GpuTexture.WriteOption ): number
    {
        if ( option.depth !== undefined ) return option.depth;
        const z = option.z ?? 0;
        if ( this.is_array ) return this.layers - z;

        const level = option.mip_level ?? 0;
        return ( level === 0 ? this.depth : Math.max( 1, this.depth >> Math.min( level, 31 ) ) ) - z;
    }


    /**
     * {@link writeData} が書く範囲の幅と高さを求め、圧縮フォーマットの書き込みを検査する
     *
     * @param data   - {@link writeData} のデータ
     * @param option - {@link writeData} のオプション
     *
     * @throws Error
     * 圧縮フォーマットに `x`・`y`・`width`・`height`・`bytes_per_row` を渡したとき
     * (WebGL2 の圧縮のアップロードは行の長さを指定できない)、圧縮フォーマットで `data` のバイト数がそのミップレベルのバイト数と違うとき
     */
    protected _checkWrite( data: ArrayBufferView, option: GpuTexture.WriteOption ): [ width: number, height: number ]
    {
        const mip_level = option.mip_level ?? 0;
        // 範囲外は GPU が非同期の検証エラーで捨てるだけなので、ここで止める
        if ( !Number.isInteger( mip_level ) || mip_level < 0 || mip_level >= this.mip_level_count ) {
            throw new Error( `mapray: mip level ${mip_level} is out of range for ${this.mip_level_count} level(s)` );
        }
        if ( TextureFormat.compressionOf( this.format ) === null ) {
            if ( mip_level === 0 || ( option.width !== undefined && option.height !== undefined ) ) {
                return [ option.width ?? this.width, option.height ?? this.height ];
            }
            const [ width, height ] = this.mipLevelSize( mip_level );
            return [ option.width ?? width, option.height ?? height ];
        }
        if ( option.x !== undefined || option.y !== undefined || option.width !== undefined ||
             option.height !== undefined || option.bytes_per_row !== undefined ) {
            throw new Error( `mapray: writeData of ${this.format} writes a whole mip level`
                           + " and takes no x, y, width, height or bytes_per_row" );
        }
        const [ width, height ] = this.mipLevelSize( mip_level );
        const byte_size = TextureFormat.levelByteSize( this.format, width, height );
        if ( data.byteLength !== byte_size ) {
            // GPU API に渡す前に、呼び出し元へ同期的にエラーを返す。
            throw new Error( `mapray: writeData of ${this.format} mip level ${mip_level} needs ${byte_size} bytes,`
                           + ` but got ${data.byteLength}` );
        }
        return [ width, height ];
    }


    /**
     * 描画先にできないフォーマットなら例外を投げる
     *
     * @param operation - 例外メッセージに含める操作名
     */
    private _assertRenderable( operation: string ): void
    {
        if ( !TextureFormat.isRenderable( this.format ) ) {
            throw new Error( `mapray: ${operation} is not available for ${this.format}` );
        }
    }


    /** {@link destroy} で `true` にする。 */
    protected _destroyed: boolean = false;

}


namespace GpuTexture {

/**
 * 用途
 */
export interface Usage {

    /** シェーダからサンプリングするか */
    readonly sampled: boolean;

    /** 描画先にするか */
    readonly render_target: boolean;

    /** コピー元にするか (読み戻しなど) */
    readonly copy_src: boolean;

}


/**
 * アップロードできる画像
 *
 * `texImage2D` と `copyExternalImageToTexture` が受け取るものに揃える。
 */
export type ImageSource = TexImageSource;


/**
 * GPU に転送するときの画像の寸法
 *
 * @param source - 画像
 */
export function sizeOf( source: ImageSource ): [ width: number, height: number ]
{
    // HTMLImageElement は表示寸法と元画像の寸法が異なる場合がある。
    if ( "naturalWidth" in source ) return [ source.naturalWidth, source.naturalHeight ];
    // `VideoFrame` が実行環境に存在しない場合もあるため、プロパティで型を絞り込む。
    if ( "displayWidth" in source ) return [ source.displayWidth, source.displayHeight ];
    if ( "videoWidth"   in source ) return [ source.videoWidth,   source.videoHeight ];
    return [ source.width, source.height ];
}


/**
 * {@link GpuTexture} の生成オプション
 */
export interface Option {

    width: number;

    height: number;

    /** @defaultValue `1` (2D) */
    depth?: number;

    /**
     * 2D 配列のレイヤー数
     *
     * `1` を指定しても 2D 配列になる。{@link depth} を 2 以上にすると併用できない。
     *
     * @defaultValue 配列ではない
     */
    layers?: number;

    format: TextureFormat.Format;

    /** @defaultValue `1` */
    mip_level_count?: number;

    /**
     * マルチサンプル数
     *
     * 2 以上の場合は `usage.sampled` を `false` にする。WebGL2 ではマルチサンプルをレンダーバッファに保持する。
     * 内容をサンプリングするには、単一サンプルのテクスチャにリゾルブする。
     *
     * @defaultValue `1`
     */
    sample_count?: number;

    usage?: Partial<Usage>;

    /**
     * このテクスチャをサンプリングするときのサンプラ
     *
     * WebGPU ではサンプラをバインドグループに別途渡す。
     *
     * @defaultValue {@link SamplerState.LINEAR_CLAMP}。整数の形式は {@link SamplerState.NEAREST_CLAMP}
     */
    sampler?: SamplerState;

}


/**
 * {@link GpuTexture.writeData} のオプション
 */
export interface WriteOption {

    /** @defaultValue `0` */
    x?: number;

    /** @defaultValue `0` */
    y?: number;

    /** 3D は奥行きの位置、2D 配列はレイヤー番号 @defaultValue `0` */
    z?: number;

    /** @defaultValue 指定したミップレベルの幅 */
    width?: number;

    /** @defaultValue 指定したミップレベルの高さ */
    height?: number;

    /** 3D は奥行き、2D 配列はレイヤー数 @defaultValue `z` から末尾まで (指定したミップレベルの奥行きか配列のレイヤー数から `z` を引いた数) */
    depth?: number;

    /** @defaultValue `0` */
    mip_level?: number;

    /**
     * `data` の 1 行のバイト数
     *
     * 行末にパディングがある場合は、そのバイト数も含める。
     *
     * @defaultValue 幅に 1 ピクセルのバイト数を掛けた値
     */
    bytes_per_row?: number;

}


/**
 * {@link GpuTexture.writeImage} のオプション
 */
export interface ImageOption {

    /**
     * 上下を反転するか
     *
     * WebGL2 は `ImageBitmap` に `UNPACK_FLIP_Y_WEBGL` を適用しないため、ピクセルを読み出して上下を反転してから転送する。
     *
     * @defaultValue `false`
     */
    flip_y?: boolean;

    /** @defaultValue `0` */
    mip_level?: number;

}

} // namespace GpuTexture


export default GpuTexture;
