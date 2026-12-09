import type { Area } from "./AreaUtil";
import type GpuTexture from "./gpu/GpuTexture";


/**
 * タイルテクスチャ
 *
 * @see {@link TileTextureCache}
 */
class TileTexture implements Area {

    /**
     * 地図ズームレベル
     */
    readonly z: number;

    /**
     * X タイル座標
     */
    readonly x: number;

    /**
     * Y タイル座標
     */
    readonly y: number;


    /**
     * テクスチャ
     */
    readonly texture: GpuTexture;


    /**
     * @param z       - 地図ズームレベル
     * @param x       - X タイル座標
     * @param y       - Y タイル座標
     * @param texture - テクスチャ
     */
    constructor( z: number,
                 x: number,
                 y: number,
                 texture: GpuTexture )
    {
        this.z = z;
        this.x = x;
        this.y = y;
        this.texture = texture;
    }


    /**
     * リソースを破棄
     */
    dispose(): void
    {
        this.texture.destroy();
    }

}


export default TileTexture;
