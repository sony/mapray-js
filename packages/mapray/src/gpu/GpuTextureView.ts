import type GpuTexture from "./GpuTexture";
import TextureFormat from "./TextureFormat";


/**
 * テクスチャの単一のレイヤーとミップレベルを参照するビュー。描画先のアタッチメントに使う。
 */
class GpuTextureView {

    /** 元のテクスチャ */
    readonly texture: GpuTexture;

    /** 2D 配列のレイヤー番号 */
    readonly layer: number;

    /** ミップレベル */
    readonly level: number;

    /** このミップレベルの幅 */
    readonly width: number;

    /** このミップレベルの高さ */
    readonly height: number;


    /**
     * @param texture - 元のテクスチャ
     * @param option  - 参照するレイヤーとミップレベル
     *
     * @throws Error
     * テクスチャが描画先やサンプリングに使えない場合、2D 配列でない場合、またはレイヤーやミップレベルの指定が範囲外の場合
     */
    constructor( texture: GpuTexture, option: GpuTextureView.Option )
    {
        const layer = option.layer;
        const level = option.level ?? 0;

        if ( !TextureFormat.isRenderable( texture.format ) ) {
            throw new Error( `mapray: a texture view is not available for ${texture.format}` );
        }
        if ( !texture.usage.sampled ) {
            // WebGL2 ではレンダーバッファの特定のレイヤーをアタッチメントに指定できない。
            throw new Error( "mapray: a texture view needs a texture with usage.sampled" );
        }
        if ( !texture.is_array ) {
            throw new Error( "mapray: a texture view needs a 2D array texture" );
        }
        if ( !Number.isInteger( layer ) || layer < 0 || layer >= texture.layers ) {
            throw new Error( `mapray: layer ${layer} is out of range for a texture with ${texture.layers} layers` );
        }
        if ( !Number.isInteger( level ) || level < 0 || level >= texture.mip_level_count ) {
            throw new Error(
                `mapray: mip level ${level} is out of range for a texture with ${texture.mip_level_count} levels` );
        }

        this.texture = texture;
        this.layer   = layer;
        this.level   = level;
        [ this.width, this.height ] = texture.mipLevelSize( level );
    }


    /** フォーマット。元のテクスチャと同じ */
    get format(): TextureFormat.Format { return this.texture.format; }

}


namespace GpuTextureView {

/**
 * `GpuTexture.createView` のオプション
 */
export interface Option {

    /** 2D 配列のレイヤー番号 */
    layer: number;

    /** @defaultValue `0` */
    level?: number;

}

} // namespace GpuTextureView


export default GpuTextureView;
