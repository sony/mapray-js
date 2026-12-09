import GLEnv from "./GLEnv";
import Noise3DTexture from "./Noise3DTexture";
import WaterMaterial from "./WaterMaterial";
import type * as WaterFeatures from "./WaterFeatures";
import type GpuTexture from "./gpu/GpuTexture";


/**
 * 水シェーダー用リソース
 */
class WaterResource {

    private _initial_time: number;                      // 初期化時間 [mmsec]
    private _current_time: number;                      // 現在時間 [mmsec]
    private _custom_time: number | undefined;           // ユーザ指定の時間
    private _is_time_pausing: boolean;                  // 一時停止か否か
    private _noise_image_size: number;                  // 3DTexture のノイズサイズ [px]
    private _noise_changed: boolean;                    // 3DTexture のノイズ再生成が必要であるかを意味するフラグ

    // 波 Noise 3DGLTexture
    private _noise_3dgltexture_cache?: Map<GLEnv, Noise3DTexture.Noise3DGLTexture>;
    // 水マテリアル。GL 環境ごとに、組み分けの種類 (WaterFeatures.ShaderVariant.key) ごと
    private _water_material_cache?: Map<GLEnv, Map<string, WaterMaterial>>;

    /**
     * constructor
     */
    constructor()
    {
        this._initial_time = Date.now();
        this._current_time = this._initial_time;
        this._custom_time = undefined;
        this._is_time_pausing = false;
        this._noise_image_size = 64;
        this._noise_changed = false;
    }


    /**
     * 破棄
     */
    dispose( glenv?: GLEnv )
    {
        if ( this._noise_3dgltexture_cache ) {
            if ( glenv ) {
                const texture = this._noise_3dgltexture_cache.get( glenv );
                if ( texture ) {
                    texture.dispose();
                    this._noise_3dgltexture_cache.delete( glenv );
                }
            }
            else {
                for ( const texture of this._noise_3dgltexture_cache.values() ) {
                    texture.dispose();
                }
                this._noise_3dgltexture_cache.clear();
            }
        }

        if ( this._water_material_cache ) {
            if ( glenv ) {
                const materials = this._water_material_cache.get( glenv );
                if ( materials ) {
                    for ( const material of materials.values() ) {
                        material.dispose();
                    }
                    this._water_material_cache.delete( glenv );
                }
            }
            else {
                for ( const materials of this._water_material_cache.values() ) {
                    for ( const material of materials.values() ) {
                        material.dispose();
                    }
                }
                this._water_material_cache.clear();
            }
        }
    }


    /**
     * 現在時刻の更新
     */
    updateCurrentTime()
    {
        if ( this._is_time_pausing ) {
            return;
        }

        this._current_time = Date.now();
    }


    /**
     * Custom 時刻を設定 [sec]
     * @internal
     */
    setCustomTime( time: number | undefined )
    {
        const custom_time_was_undefined = this._custom_time === undefined;
        this._custom_time = time;
        if ( custom_time_was_undefined && time !== undefined ) {
            this._noise_changed = true;
        }
        else if ( time === undefined ) {
            this._noise_changed = true;
        }
    }


    /**
     * 現在経過時刻 [sec]
     */
    getElapsedTimeSec()
    {
        return (
            this._custom_time ??
            ( this._current_time - this._initial_time ) * 0.001
        );
    }


    /**
     * 一時停止か否か
     */
    isTimePausing(): boolean
    {
        return this._is_time_pausing;
    }


    /**
     * 一時停止するか否か？設定
     */
    setTimePausing( is: boolean )
    {
        this._is_time_pausing = is;
    }


    /**
     * 水シェーダー用 3D ノイズテクスチャの勾配チャンネル復元係数を返す
     *
     * シェーダーは `( texel * 2 - 1 ) * scale` でノイズの微分を復元する。
     */
    getNoiseGradientScale(): number
    {
        return Noise3DTexture.getNoiseGradientScale();
    }


    /**
     * 水シェーダー用 3D ノイズテクスチャを {@link GpuTexture} で返す
     */
    getNoise3DTexture( glenv: GLEnv ): GpuTexture | null
    {
        return this._noise3DTexture( glenv )?.getTexture() ?? null;
    }


    private _noise3DTexture( glenv: GLEnv ): Noise3DTexture.Noise3DGLTexture | null
    {
        if ( !this._noise_3dgltexture_cache ) {
            this._noise_3dgltexture_cache = new Map();
        }

        if ( this._noise_changed ) {
            const texture = this._noise_3dgltexture_cache.get( glenv );
            if ( texture ) {
                texture.dispose();
                this._noise_3dgltexture_cache.delete( glenv );
                Noise3DTexture.clearNoise3DTexture();
            }
            this._noise_changed = false;
        }

        let texture: Noise3DTexture.Noise3DGLTexture | null | undefined
            = this._noise_3dgltexture_cache.get( glenv );
        if ( !texture ) {
            // 固定時刻のときは乱数も固定してテクスチャを再現可能にする。
            const fixed_random = this._custom_time !== undefined;
            // Noise 3DTexture Image の作成
            Noise3DTexture.createNoise3DTexture( this._noise_image_size, { fixed_random } );
            // Noise 3DGLTexture の作成
            texture = Noise3DTexture.createNoise3DGLTexture( glenv );
            if ( !texture ) {
                return null;
            }
            this._noise_3dgltexture_cache.set( glenv, texture );
        }

        return texture;
    }


    /**
     * 水マテリアルを 1 つでも作ったか。
     */
    get has_water_material(): boolean
    {
        return ( this._water_material_cache?.size ?? 0 ) > 0;
    }


    /**
     * 水マテリアルの取得
     */
    getWaterMaterial( glenv: GLEnv, variant: WaterFeatures.ShaderVariant ): WaterMaterial
    {
        if ( !this._water_material_cache ) {
            this._water_material_cache = new Map();
        }

        let materials = this._water_material_cache.get( glenv );
        if ( !materials ) {
            materials = new Map();
            this._water_material_cache.set( glenv, materials );
        }

        let material = materials.get( variant.key );
        if ( !material ) {
            material = new WaterMaterial( glenv, variant );
            materials.set( variant.key, material );
        }

        return material;
    }

}


export default WaterResource;
