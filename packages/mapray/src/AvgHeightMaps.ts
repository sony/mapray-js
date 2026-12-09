import { NanState, type PixelInfo } from "./DemSampler";

/**
 * 平均標高マップ
 *
 * @see {@link DemBinary}
 */
class AvgHeightMaps {

    private _ρ:                    number;
    private _height_maps:  Float32Array[];
    private _hmin_maps:    Float32Array[];
    private _hmax_maps:    Float32Array[];
    private _nan_state_maps: NanState[][];

    /**
     * @param ρ                      - 解像度の指数
     * @param sample_height_func     - DemBinary で定義された標高値取得のコールバック関数
     * @param sample_pixel_info_func - DemBinary で定義されたpixel情報取得のコールバック関数
     */
    constructor( ρ: number,
                 sample_height_func: ( u: number, v: number ) => number,
                 sample_pixel_info_func: ( u: number, v: number ) => PixelInfo )
    {
        this._ρ   = ρ;
        this._height_maps    = [];   // Level: -1, -2, ..., -ρ
        this._hmin_maps      = [];
        this._hmax_maps      = [];
        this._nan_state_maps = [];

        if ( ρ >= 1 ) {
            // Level: -1
            const first_maps = this._create_first_maps( sample_height_func, sample_pixel_info_func );
            this._height_maps.push( first_maps.height_map );
            this._hmin_maps.push( first_maps.hmin_map );
            this._hmax_maps.push( first_maps.hmax_map );
            this._nan_state_maps.push( first_maps.nan_state_map );

            // Level: -2 .. -ρ
            let src_maps = first_maps;
            for ( let lv = -2; lv >= -ρ; --lv ) {
                const next_maps = this._create_next_maps( lv, src_maps );

                this._height_maps.push( next_maps.height_map );
                this._hmin_maps.push( next_maps.hmin_map );
                this._hmax_maps.push( next_maps.hmax_map );
                this._nan_state_maps.push( next_maps.nan_state_map );

                src_maps = next_maps;
            }
        }
    }


    /**
     * レベル -1 の平均標高マップを生成
     *
     * @param sample_height_func     - DemBinary で定義された標高値取得のコールバック関数
     * @param sample_pixel_info_func - DemBinary で定義された pixel 情報取得のコールバック関数
     *
     * @returns  レベル -1 の平均標高マップ
     */
    private _create_first_maps( sample_height_func: ( u: number, v: number ) => number,
                                sample_pixel_info_func: ( u: number, v: number ) => PixelInfo ): PixelInfoMaps
    {
        const size                           = 1 << ( this._ρ - 1 );
        const volume                         = size * size;
        const dst_map                        = new Float32Array( volume );
        const dst_hmin_map                   = new Float32Array( volume );
        const dst_hmax_map                   = new Float32Array( volume );
        const dst_nan_state_map : NanState[] = Array.from( { length : volume } );

        const w0 = 0.25;    // 1/4
        const w1 = 0.125;   // 1/8
        const w2 = 0.0625;  // 1/16

        for ( let v = 0; v < size; ++v ) {
            const v_index = v * 2;
            let dst_index = v * size;
            for ( let u = 0, u_index = 0; u < size; ++u, u_index += 2, ++dst_index ) {
                // 標高データを取り出す
                const h00 = sample_height_func( u_index,     v_index     ) * w2;  // ┏
                const h10 = sample_height_func( u_index + 1, v_index     ) * w1;  // ↑
                const h20 = sample_height_func( u_index + 2, v_index     ) * w2;  //    ┓
                const h01 = sample_height_func( u_index,     v_index + 1 ) * w1;  // ←
                const h11 = sample_height_func( u_index + 1, v_index + 1 ) * w0;  // 中心
                const h21 = sample_height_func( u_index + 2, v_index + 1 ) * w1;  // →
                const h02 = sample_height_func( u_index,     v_index + 2 ) * w2;  // ┗
                const h12 = sample_height_func( u_index + 1, v_index + 2 ) * w1;  // ↓
                const h22 = sample_height_func( u_index + 2, v_index + 2 ) * w2;  //    ┛

                let height = h11;
                if ( isNaN( h11 ) ) {
                    // 平均標高(NaN)を書き込む
                    dst_map[dst_index] = height;
                }
                else {
                    height += isNaN( h00 ) ?  0 : h00;
                    height += isNaN( h10 ) ?  0 : h10;
                    height += isNaN( h20 ) ?  0 : h20;
                    height += isNaN( h01 ) ?  0 : h01;
                    height += isNaN( h21 ) ?  0 : h21;
                    height += isNaN( h02 ) ?  0 : h02;
                    height += isNaN( h12 ) ?  0 : h12;
                    height += isNaN( h22 ) ?  0 : h22;

                    // 平均標高を書き込む
                    dst_map[dst_index] = height;
                }

                const pixel_states = [
                    sample_pixel_info_func( u_index,     v_index     ),
                    sample_pixel_info_func( u_index + 1, v_index     ),
                    sample_pixel_info_func( u_index,     v_index + 1 ),
                    sample_pixel_info_func( u_index + 1, v_index + 1 ),
                ];

                let min =  Number.MAX_VALUE;
                let max = -Number.MAX_VALUE;

                let total_nan_state = NanState.NO_NAN;

                for ( let i = 0; i < 4; ++i ) {
                    const pixel_state = pixel_states[i];
                    const ns = pixel_state === null ? NanState.ALL_NAN : pixel_state.nan_state;

                    if ( i === 0 )                     total_nan_state = ns;
                    else if ( total_nan_state !== ns ) total_nan_state = NanState.PARTIAL_NAN;

                    if ( pixel_state === null || ns === NanState.ALL_NAN ) continue;

                    min = Math.min( min, pixel_state.range[0] );
                    max = Math.max( max, pixel_state.range[1] );
                }

                dst_hmin_map[dst_index] = min ===  Number.MAX_VALUE ? NaN : min;
                dst_hmax_map[dst_index] = max === -Number.MAX_VALUE ? NaN : max;
                dst_nan_state_map[dst_index] = total_nan_state;
            }
        }

        return {
            height_map: dst_map,
            hmin_map: dst_hmin_map,
            hmax_map: dst_hmax_map,
            nan_state_map: dst_nan_state_map
        };
    }


    /**
     * レベル -2 .. -ρ の平均標高マップ, 最小標高マップ, 最大標高マップを生成
     *
     * @param lv             - 生成するマップのレベル
     * @param src_map        - 元となる平均標高マップ (レベル lv + 1)
     * @param hmin_map       - 元となる最小標高マップ (レベル lv + 1)
     * @param hmax_map       - 元となる最大標高マップ (レベル lv + 1)
     * @param nan_states_map - 元となる nan_state マップ (レベル lv + 1)
     *
     * @returns  レベル lv の平均標高, 最小標高, 最大標高 のマップ
     */
    private _create_next_maps( lv: number,
                               pixel_maps: PixelInfoMaps ): PixelInfoMaps
    {
        const size                           = 1 << ( this._ρ + lv );
        const volume                         = size * size;
        const dst_map                        = new Float32Array( volume );
        const dst_hmin_map                   = new Float32Array( volume );
        const dst_hmax_map                   = new Float32Array( volume );
        const dst_nan_state_map : NanState[] = Array.from( { length : volume } );

        const src_pitch = 2 * size;
        const dst_pitch =     size;

        for ( let v = 0; v < size; ++v ) {
            let src_index = 2 * v * src_pitch;
            let dst_index =     v * dst_pitch;

            for ( let u = 0; u < size; ++u, src_index += 2, ++dst_index ) {

                const index_list = [
                    src_index,
                    src_index + 1,
                    src_index + src_pitch,
                    src_index + src_pitch + 1
                ];

                let min =  Number.MAX_VALUE;
                let max = -Number.MAX_VALUE;

                let total_nan_state = NanState.NO_NAN;
                let hsum = 0;
                let count = 0;
                for ( let i = 0; i < 4; ++i ) {
                    const idx = index_list[i];
                    const ns = pixel_maps.nan_state_map[idx];

                    if ( i === 0 )                     total_nan_state = ns;
                    else if ( total_nan_state !== ns ) total_nan_state = NanState.PARTIAL_NAN;

                    if ( ns === NanState.ALL_NAN ) continue;

                    min = Math.min( min, pixel_maps.hmin_map[idx] );
                    max = Math.max( max, pixel_maps.hmax_map[idx] );

                    hsum += pixel_maps.height_map[idx];;
                    ++count;
                }

                // Pixel 情報を書き込む
                dst_map[dst_index]           = count === 0 ? NaN : hsum / count;
                dst_hmin_map[dst_index]      = count === 0 ? NaN : min;
                dst_hmax_map[dst_index]      = count === 0 ? NaN : max;
                dst_nan_state_map[dst_index] = total_nan_state;
            }
        }

        return {
            height_map: dst_map,
            hmin_map: dst_hmin_map,
            hmax_map: dst_hmax_map,
            nan_state_map: dst_nan_state_map
        };
    }


    /**
     * 平均標高を取得
     *
     * 地表断片 <zg, xg, yg> の平均標高を取得する。
     *
     * @param zg - 地表断片分割レベル (0 <= zg < ρ)
     * @param xg - 地表断片 X 座標
     * @param yg - 地表断片 Y 座標
     *
     * @returns  平均標高
     */
    sampleHeight( zg: number,
                  xg: number,
                  yg: number ): number
    {
        const height_map = this._height_maps[this._ρ - zg - 1];
        const size = 1 << zg;
        return height_map[yg * size + xg];
    }


    /**
     * hmin, hmax, nan_state を取得
     *
     * 地表断片 <zg, xg, yg> の hmin, hmax, nan_state を取得する。
     *
     * @param zg - 地表断片分割レベル (0 <= zg < ρ)
     * @param xg - 地表断片 X 座標
     * @param yg - 地表断片 Y 座標
     *
     * @returns  { [ hmin, hmax ], nan_state }
     */
    samplePixelInfo( zg: number,
                     xg: number,
                     yg: number ): PixelInfo
    {
        const hmin_map = this._hmin_maps[this._ρ - zg - 1];
        const hmax_map = this._hmax_maps[this._ρ - zg - 1];
        const nan_state_map = this._nan_state_maps[this._ρ - zg - 1];
        const index = yg * ( 1 << zg ) + xg;
        return isNaN( hmin_map[index] ) ? null : { range: [ hmin_map[index], hmax_map[index] ], nan_state: nan_state_map[index] };
    }

}



type PixelInfoMaps = {
    height_map: Float32Array,
    hmin_map: Float32Array,
    hmax_map: Float32Array,
    nan_state_map: NanState[]
};



export default AvgHeightMaps;
