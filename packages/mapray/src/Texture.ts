import GLEnv from "./GLEnv";
import type ModelTexture from "./ModelTexture";
import { Vector4 } from "./GeoMath";
import { cfa_assert } from "./util/assertion";
import GpuTexture from "./gpu/GpuTexture";
import SamplerState from "./gpu/SamplerState";
import TextureFormat from "./gpu/TextureFormat";
import type { CompressedTextureData } from "./gpu/TextureCompression";


/**
 * サポートされる入力画像の型
 */
export type SourceImage = HTMLImageElement | HTMLCanvasElement | ImageBitmap;


/**
 * GPU 圧縮形式のミップマップデータ
 *
 * `levels` が完全なミップマップチェーンの段数 (`1 + floor(log2(max(width, height)))`) より少ない場合は、
 * ミップマップを使用するフィルタであっても `levels` 段目までが使用される。多い場合は、完全なチェーンの段数を超えるレベルを転送しない。
 * {@link Option.srgb} が `true` の場合は、対応する sRGB の圧縮フォーマットで転送される。
 *
 * @internal
 */
export type CompressedData = CompressedTextureData;


/**
 * ピクセルデータを直接指定する場合の入力
 *
 * `canvas` を経由せずに `texImage2D` へ転送する。`canvas` は内部で premultiplied
 * alpha として保持するため、半透明のピクセルは往復変換によって RGB 値に量子化誤差が生じる。生成時と
 * 部分更新 (`texSubImage2D`) で同一の値を保持したい場合はこのインターフェースを使用する。
 * 部分更新 ({@link ModelTexture.updateSubImage}) は `flip_y: false` を指定して生成したテクスチャに対してのみ使用できる。
 */
export interface PixelData {

    /**
     * ピクセルデータ (`width * height * 4` バイトの RGBA8)
     */
    data: ArrayBufferView | null;

    /** 幅 (ピクセル) */
    width: number;

    /** 高さ (ピクセル) */
    height: number;

}


/**
 * GPU テクスチャ
 *
 * アプリケーションには {@link ModelTexture} として公開する。
 *
 * @internal
 */
class Texture implements ModelTexture {

    /**
     * @param glenv   - WebGL 環境
     * @param image   - 元画像、ピクセルデータ、または GPU 圧縮済みミップマップデータ (`usage=COLOR` のときは `null`)
     * @param options - オプション
     */
    constructor( glenv:    GLEnv,
                 image:    SourceImage | PixelData | CompressedData | null,
                 options?: Option )
    {
        this._glenv  = glenv;
        this._handle = this._createTexture( image, options ?? {} );
    }


    /**
     * テクスチャのハンドル
     */
    get handle(): GpuTexture { return this._handle; }


    /**
     * テクスチャが GPU メモリ上で占めるバイト数 (推定値)
     *
     * 非圧縮テクスチャは生成時の解像度から RGBA8 として算出し、ミップマップを
     * 生成した場合は 4/3 倍を計上する。圧縮テクスチャ (BC1・BC3・ETC2・ETC2 EAC) は、
     * 全ミップレベルの圧縮データの実バイト数の合計となる。{@link dispose} 呼び出し後は `0` を返す。
     */
    get byte_size(): number { return this._byte_size; }


    /**
     * テクスチャの指定矩形領域をピクセルデータで部分更新する (非圧縮の RGBA8 テクスチャのみ)
     *
     * `flip_y: false` を指定して生成したテクスチャに対してのみ使用できる。上下反転を行わずに転送するため、
     * 既定値 (`flip_y: true`) で生成したテクスチャでは上下が逆の行に書き込まれてしまう。
     *
     * @param x       左端の X 座標 (テクセル単位)
     * @param y       下端の Y 座標 (テクセル単位)
     * @param width   更新領域の幅 (テクセル単位)
     * @param height  更新領域の高さ (テクセル単位)
     * @param data    RGBA8 形式のピクセルデータ (`width * height * 4` バイト)
     */
    updateSubImage( x: number, y: number, width: number, height: number, data: Uint8Array ): void
    {
        cfa_assert( !this._compressed );   // 圧縮テクスチャは部分更新できない
        cfa_assert( !this._flip_y );
        this._handle.writeData( data, { x, y, width, height } );
    }


    /**
     * リソースを破棄
     */
    dispose(): void
    {
        this._handle.destroy();
        this._byte_size = 0;
    }


    /**
     * GPU テクスチャを生成
     *
     * @param image - 元画像
     * @param opts  - オプション集合
     */
    private _createTexture( image: SourceImage | PixelData | CompressedData | null,
                            opts:  Option ): GpuTexture
    {
        const flip_y = opts.flip_y ?? true;
        this._flip_y = flip_y;

        const glenv   = this._glenv;
        const sampler = opts.sampler ?? USAGE_SAMPLERS[opts.usage ?? Texture.Usage.GENERAL];

        if ( Texture._isCompressedData( image ) ) {
            this._compressed = true;
            const format = TextureFormat.compressed( image.compression, image.alpha, opts.srgb === true );
            // 不正なヘッダーが実際の寸法より多いミップレベルを指定していても、1 × 1 のレベルまでしか転送しない。
            const mip_level_count = Math.min( image.levels, GpuTexture.mipLevelCount( image.width, image.height ) );
            const texture = glenv.device.createTexture( {
                width:  image.width,
                height: image.height,
                format, mip_level_count, sampler,
            } );
            this._byte_size = Texture._writeCompressedLevels( texture, image );
            return texture;
        }

        const mipmap  = sampler.mip_filter !== SamplerState.MipFilter.NONE;

        const is_color  = ( opts.usage === Texture.Usage.COLOR );
        const is_pixels = Texture._isPixelData( image );

        let width:  number;
        let height: number;
        if ( is_color ) {
            width = height = 1;
        }
        else if ( is_pixels ) {
            ( { width, height } = image );
        }
        else {
            cfa_assert( image !== null ); // usage=COLOR 以外のときは非 null
            [ width, height ] = GpuTexture.sizeOf( image as SourceImage );
        }

        // SIMPLETEXT はグリフをアルファに持つ (シェーダは .a を読む) ので、sRGB にしない
        const srgb = opts.srgb === true && opts.usage !== Texture.Usage.SIMPLETEXT;

        const texture = glenv.device.createTexture( {
            width, height,
            format:          srgb ? TextureFormat.Format.RGBA8_SRGB : TextureFormat.Format.RGBA8,
            mip_level_count: mipmap ? GpuTexture.mipLevelCount( width, height ) : 1,
            usage:           { render_target: mipmap },
            sampler,
        } );

        try {
            if ( is_color ) {
                // 均一色テクスチャー
                texture.writeData( Texture._getColorArray( opts ) );
            }
            else if ( is_pixels ) {
                // ピクセルデータを直接アップロード (canvas の premultiply 往復を経ない)。
                // 確保はゼロ初期化されるので、データが無ければ書かない
                if ( image.data !== null ) {
                    texture.writeData( flip_y ? Texture._flipRows( image ) : image.data );
                }
            }
            else {
                // 画像テクスチャー
                texture.writeImage( image as SourceImage, { flip_y } );
            }
        }
        catch ( error ) {
            // close() 済みの ImageBitmap などで転送が投げても、テクスチャを残さない
            texture.destroy();
            throw error;
        }

        this._byte_size = width * height * 4;

        if ( mipmap ) {
            texture.generateMipmaps();
            // ミップマップは全レベル合計でおよそ 1/3 増える
            this._byte_size = Math.round( this._byte_size * 4 / 3 );
        }

        return texture;
    }


    /**
     * ピクセルデータの行を上下反転した複製 (ピクセルデータの転送には上下反転が無い)
     */
    private static _flipRows( image: PixelData ): Uint8Array
    {
        cfa_assert( image.data !== null );
        const src = new Uint8Array( image.data.buffer, image.data.byteOffset, image.width * image.height * 4 );
        const dst = new Uint8Array( src.length );
        const row = image.width * 4;
        for ( let y = 0; y < image.height; ++y ) {
            dst.set( src.subarray( y * row, ( y + 1 ) * row ), ( image.height - 1 - y ) * row );
        }
        return dst;
    }


    /**
     * テクスチャの生成パラメータを取得
     *
     * @param opts - オプション集合
     *
     * @return 均一色用の画像データ
     */
    private static _getColorArray( opts: Option ): Uint8Array
    {
        const  color = opts.color ?? [1, 1, 1, 1];
        const pixels = color.map( value => Math.round( 255*value ) );

        return new Uint8Array( pixels );
    }


    /**
     * 圧縮済みミップマップデータを `texture` のミップレベルの数だけ書き、書いたバイト数を返す
     */
    private static _writeCompressedLevels( texture: GpuTexture, image: CompressedData ): number
    {
        const bytes = new Uint8Array( image.data );
        let offset = 0;
        let written = 0;
        for ( let level = 0; level < image.levels; ++level ) {
            const [ width, height ] = texture.mipLevelSize( level );
            const size = TextureFormat.levelByteSize( texture.format, width, height );
            if ( level < texture.mip_level_count ) {
                texture.writeData( bytes.subarray( offset, offset + size ), { mip_level: level } );
                written += size;
            }
            offset += size;
        }
        cfa_assert( offset === bytes.length );
        return written;
    }


    private static _isCompressedData( image: SourceImage | PixelData | CompressedData | null ): image is CompressedData
    {
        return image !== null && "levels" in image;
    }


    /**
     * 入力がピクセルデータ ({@link PixelData}) か？
     *
     * `SourceImage` (image / canvas / ImageBitmap) には `data` が無いので
     * これで判別できる。
     */
    private static _isPixelData( image: SourceImage | PixelData | CompressedData | null ): image is PixelData
    {
        return image !== null && "data" in image && !( "levels" in image );
    }


    private readonly _glenv:  GLEnv;
    private readonly _handle: GpuTexture;

    /** GPU 上のバイト数 (推定値)。_createTexture() で設定される */
    private _byte_size: number = 0;

    /** 圧縮テクスチャか (部分更新できない) */
    private _compressed: boolean = false;

    /** 生成時の `flip_y` ({@link updateSubImage} は false のときだけ使える) */
    private _flip_y: boolean = true;

}


/**
 * {@link Texture.constructor} に与えるオプションの型
 *
 * @internal
 */
export interface Option {

    /**
     * テクスチャ用途
     *
     * @defaultValue {@link Usage.GENERAL}
     */
    usage?: Texture.Usage;

    /**
     * サンプラ
     *
     * ミップフィルタが {@link SamplerState.MipFilter.NONE} でなければミップマップを生成する。
     *
     * @defaultValue `usage` ごとのプリセット
     */
    sampler?: SamplerState;

    /**
     * 画像読み込み時に上下を反転するか？
     *
     * HTMLImageElement・HTMLCanvasElement・ImageBitmap と {@link PixelData} は、`true` のとき上下を反転して転送する。
     * {@link CompressedData} は圧縮ブロックを反転できないので、この値にかかわらず反転しない。
     * `usage=COLOR` の均一色テクスチャには画像が無いので効果がない。
     *
     * @defaultValue `true`
     */
    flip_y?: boolean;

    /**
     * テクセルを sRGB 色空間として格納するかどうか
     *
     * `true` の場合、シェーダでのサンプリング時に GPU ハードウェアによってリニア色空間へデコードされる (テクスチャフィルタリングもリニア空間で行われる)。
     * カラーテクスチャ (ベースカラー・エミッシブなど) に指定し、法線マップやラフネスなどの非カラー (リニア) データには指定しない。
     * 圧縮テクスチャは対応する sRGB の圧縮フォーマットで転送され、デバイスがその圧縮の sRGB に対応している必要がある。
     * `usage=SIMPLETEXT` では無視される。
     *
     * @defaultValue `false`
     */
    srgb?: boolean;

    /**
     * `usage=COLOR` のときの色指定
     *
     * @defaultValue `[1,1,1,1]`
     */
    color?: Vector4;

}


namespace Texture {

/**
 * テクスチャ用途の型
 *
 * {@link Texture.constructor} で `opts.usage` パラメータに指定する値の型
 * である。
 *
 * @internal
 */
export const enum Usage {

    /**
     * 一般用途 (既定値)
     */
    GENERAL = "@@_Usage.GENERAL",

    /**
     * 均一色
     */
    COLOR = "@@_Usage.COLOR",

    /**
     * テキスト表示
     */
    TEXT = "@@_Usage.TEXT",

    /**
     * シンプルテキスト表示
     */
    SIMPLETEXT = "@@_Usage.SIMPLETEXT",

    /**
     * アイコン
     */
    ICON = "@@_Usage.ICON",
}

} // namespace Texture


/** `usage` ごとのサンプラの既定 */
const USAGE_SAMPLERS: { readonly [usage in Texture.Usage]: SamplerState } = {
    [Texture.Usage.GENERAL]:    SamplerState.TRILINEAR_REPEAT,
    [Texture.Usage.COLOR]:      SamplerState.NEAREST_REPEAT,
    [Texture.Usage.TEXT]:       SamplerState.LINEAR_CLAMP,
    [Texture.Usage.SIMPLETEXT]: SamplerState.LINEAR_CLAMP,
    [Texture.Usage.ICON]:       SamplerState.LINEAR_CLAMP,
};


export default Texture;
