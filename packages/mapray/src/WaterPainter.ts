import { Vector2 } from "./GeoMath";
import Viewer from "./Viewer";
import type * as WaterFeatures from "./WaterFeatures";
import GLEnv from "./GLEnv";
import WaterMaterial from "./WaterMaterial";
import WaterWaveSpectrum from "./WaterWaveSpectrum";
import WaterFoamRenderer from "./WaterFoamRenderer";
import WaterShoreMap from "./WaterShoreMap";
import SamplerState from "./gpu/SamplerState";
import TextureFormat from "./gpu/TextureFormat";


class WaterPainter {

    private _water_shader_parameter: WaterPainter.WaterShaderParameter;
    private _foam_renderer?: WaterFoamRenderer;

    /** 海面から 10m の風速 (m/s)。 */
    private _wind_speed: number = WaterPainter.DEFAULT_WIND_SPEED;

    /** 風が吹いていく向き (degree)。MLOCS で 0 が東、90 が北。 */
    private _wind_angle: number = 195.65;

    /** 吹送距離 (m)。{@link WaterPolygonEntityVisualizer.setWindFetch} を参照。 */
    private _wind_fetch: number = 2000;

    /** 濁り具合 [0, 1]。既定の水面がここに来る。 */
    private _water_turbidity: number = 0.1;

    /** 既定の水面に相当する濁り。この値で吸光・散乱が既定値と一致する。 */
    private static readonly TURBIDITY_ANCHOR = 0.1;

    /** 純水の吸収係数 [1/m] @ (650, 550, 450) nm。Pope & Fry 1997。 */
    private static readonly PURE_WATER_ABSORPTION = [ 0.340, 0.0565, 0.0092 ];

    /** 純水の分子散乱係数 [1/m] @ 同波長。Morel 1974。 */
    private static readonly PURE_WATER_SCATTERING = [ 0.0007, 0.0019, 0.0045 ];

    /** RGB を代表する波長 [nm]。 */
    private static readonly RGB_WAVELENGTH_NM = [ 650.0, 550.0, 450.0 ];

    /** 黄色物質 (CDOM) の吸収の指数減衰の傾き [1/nm]。Bricaud 1981 の 0.014。 */
    private static readonly CDOM_SLOPE = 0.014;

    /** 懸濁粒子の散乱のうち後方へ向かう比。Petzold 1972 の海水で 0.013〜0.019。 */
    private static readonly PARTICLE_BACKSCATTER_RATIO = 0.018;

    /** 分子散乱は前後対称なので半分が後方。 */
    private static readonly PURE_WATER_BACKSCATTER_RATIO = 0.5;

    /** 汀線マップの可視化モード。0 で通常描画。シェーダーの u_debug_view と同じ値。 */
    private _debug_view: number = 0;

    /** 表層の流れの速さ (m/s) と、流れていく向き (degree、MLOCS)。 */
    private _current_speed: number = 0;
    private _current_angle: number = 0;

    /** 効果の倍率。1 が物理的に正しい倍率。既定は目視で追い込んだ見た目。 */
    private _wave_height_scale: number = 1.0;
    private _whitecap_scale: number = 1.0;
    private _shore_break_scale: number = 0.3;
    private _caustics_scale: number = 0.4;
    private _refraction_scale: number = 0.76;
    private _reflection_scale: number = 1.0;
    private _specular_scale: number = 0.1;
    private _foam_life_scale: number = 6.0 / WaterPainter.FOAM_DECAY_SEC;

    /** 既定の風速 (m/s)。波長 6.07m / 波高 0.65m の既定の水面から逆算した値。 */
    static readonly DEFAULT_WIND_SPEED = 16.9;

    /**
     * 白波の泡が消えるまでの時定数 (s)。泡の面積が 1/e になる時間。
     * 外洋の観測で 1.4〜4.8 s (Callaghan, Deane, Stokes 2012) の中央。
     */
    static readonly FOAM_DECAY_SEC = 3.1;

    /**
     * 白波の被覆率を foam_strength へ写す係数。
     *
     * ノブは泡の量の倍率であって面積ではない。しかも斜めから見た画面では
     * 遠くの水面が圧縮されるので、画面上の面積と海面上の被覆率は一致しない。
     * 既定の水面 (foam_strength 0.51) が波の形から風速 16.9m/s に対応するので、
     * そこで両者が一致するように置く。
     */
    private static readonly FOAM_PER_COVERAGE = 8.64;

    /**
     * 汀線マップのテクスチャ (インデックス + タイルの配列)。マップ実体ごとにキャッシュする。
     *
     * マップはポリゴン単位で作るので、1 つの Painter が複数のマップを扱う。
     */
    private _shore_tex_cache: Map<WaterShoreMap, Map<GLEnv, WaterShoreMap.Textures>> = new Map();

    /** 手放したが、まだ参照されている可能性のある汀線テクスチャ。 */
    private _shore_tex_pending: [ GLEnv, WaterShoreMap.Textures ][] = [];


    constructor()
    {
        this._water_shader_parameter = WaterPainter.createWaterShaderParameterDefault();
        this._foam_renderer = new WaterFoamRenderer();
        this._derive();
    }


    dispose()
    {
        this._foam_renderer?.dispose();
        this.flushReleasedShoreTextures();
        this._disposeShoreTextures();
    }


    /**
     * 汀線マップのテクスチャ。未生成なら作る。
     *
     * タイルは線形補間で引く。距離はセル単位の折れ線になるが、NEAREST だとセルが
     * そのまま平らな区画として見え、打ち寄せる波が区画ごとに途切れる。索引は整数
     * テクスチャなので NEAREST。
     */
    getShoreTextures( glenv: GLEnv, map: WaterShoreMap | null ): WaterShoreMap.Textures | null
    {
        if ( !map ) {
            return null;
        }
        let per_env = this._shore_tex_cache.get( map );
        if ( !per_env ) {
            per_env = new Map();
            this._shore_tex_cache.set( map, per_env );
        }
        // テクスチャが有効かどうかを isTexture で確かめない。SDK はコンテキストの復帰を扱わないので、
        // 確かめても毎フレーム GL 呼び出しが 1 回増えるだけになる。
        const cached = per_env.get( glenv );
        if ( cached ) {
            return cached;
        }

        if ( !map.index || !map.tile_data || !map.depth_map ) {
            // 転送後に CPU 側を解放したあとで、別の GLEnv から要求された
            // (Viewer が 2 つ)。呼び出し側が境界リングから作り直す。
            return null;
        }

        const n = map.tiles_per_side;
        const L = map.tile_cells + 2;
        const cd = map.depth_map_size;
        const device = glenv.device;
        const index = WaterShoreMap.createShoreTexture( device, {
            width: n, height: n, format: TextureFormat.Format.R16UI, sampler: SamplerState.NEAREST_CLAMP,
        }, map.index );
        // タイル 0 枚のマップもある。レイヤー数 0 では確保できないため、参照されない 1 レイヤーを置く
        const tiles = WaterShoreMap.createShoreTexture( device, {
            width: L, height: L, layers: Math.max( 1, map.tile_count ), format: TextureFormat.Format.RGBA8,
            sampler: SamplerState.LINEAR_CLAMP,
        }, map.tile_count > 0 ? map.tile_data : new Uint8Array( L * L * 4 ) );
        const depth = WaterShoreMap.createShoreTexture( device, {
            width: cd, height: cd, format: TextureFormat.Format.R8, sampler: SamplerState.LINEAR_CLAMP,
        }, map.depth_map );

        const textures: WaterShoreMap.Textures = {
            index, tiles, depth,
            tiles_per_side: n,
            tile_cells: map.tile_cells,
        };
        per_env.set( glenv, textures );

        // 転送は 1 回で済むので CPU 側は手放す。
        map.releaseData();

        return textures;
    }


    /**
     * 使わなくなった汀線マップのテクスチャを手放す。
     *
     * すぐには消さない。追加パス (泡) はシーン描画より前に走り、前フレームに撮った
     * setup がこのハンドルを持っている。実際に消すのは {@link flushReleasedShoreTextures} で、
     * 次のフレームの汀線の更新の冒頭 (描画より前) か作り直しの完了時に呼ばれる。
     * そのときには setup が入れ替わっている。
     */
    releaseShoreTexture( map: WaterShoreMap ): void
    {
        const per_env = this._shore_tex_cache.get( map );
        if ( !per_env ) return;
        for ( const [ glenv, tex ] of per_env ) {
            this._shore_tex_pending.push( [ glenv, tex ] );
        }
        this._shore_tex_cache.delete( map );
    }


    /** {@link releaseShoreTexture} で手放した汀線テクスチャを実際に消す。それを束縛した描画が終わってから呼ぶ。 */
    flushReleasedShoreTextures(): void
    {
        for ( const [ , tex ] of this._shore_tex_pending ) {
            WaterPainter._destroyShoreTextures( tex );
        }
        this._shore_tex_pending.length = 0;
    }


    private _disposeShoreTextures(): void
    {
        for ( const per_env of this._shore_tex_cache.values() ) {
            for ( const tex of per_env.values() ) {
                WaterPainter._destroyShoreTextures( tex );
            }
        }
        this._shore_tex_cache.clear();
    }


    private static _destroyShoreTextures( tex: WaterShoreMap.Textures ): void
    {
        tex.index.destroy();
        tex.tiles.destroy();
        tex.depth.destroy();
    }


    getFoamRenderer(): WaterFoamRenderer | undefined
    {
        return this._foam_renderer;
    }


    /** 泡が消えるまでの時定数 [sec] (実効値)。0 で履歴を持たず、その場の砕波条件だけで出す。 */
    getFoamLife(): number { return this._water_shader_parameter.water_parameter.foam_life; }


    getSunSpecular(): number
    {
        return this._water_shader_parameter.sun_specular;
    }


    /** 太陽の鏡面反射の強度倍率 ({@link WaterPainter.WaterShaderParameter.sun_specular_strength})。 */
    getSunSpecularStrength(): number
    {
        return this._water_shader_parameter.sun_specular_strength;
    }


    /** 基準波長 (m)。風速・吹送距離・流れから導いた値。 */
    getWaveLength(): number
    {
        return this._water_shader_parameter.wave_parameter.wave_length;
    }


    getWaveHeight(): number
    {
        return this._water_shader_parameter.wave_parameter.wave_height;
    }


    /** 波が進む向き (degree、MLOCS)。水に対する風 (風 − 流れ) の向き。 */
    getWaveDirectionAngleDegree(): number
    {
        return this._water_shader_parameter.wave_parameter.wave_direction_angle_degree;
    }


    /** 風が吹いていく向き (degree、MLOCS)。 */
    getWindAngleDegree(): number { return this._wind_angle; }
    setWindAngleDegree( value: number ) { this._wind_angle = value; this._derive(); }


    getWaveCycleSec(): number
    {
        return this._water_shader_parameter.wave_parameter.wave_cycle_sec;
    }


    getWaveSpeed(): number
    {
        return this._water_shader_parameter.wave_parameter.wave_speed;
    }


    /** 海面から 10m の風速 (m/s)。 */
    getWindSpeed(): number { return this._wind_speed; }
    setWindSpeed( value: number ) { this._wind_speed = value; this._derive(); }


    /** 吹送距離 (m)。 */
    getWindFetch(): number { return this._wind_fetch; }
    /**
     * 濁り具合 [0, 1] から吸収係数 σa と散乱係数 σs を決める
     * ({@link WaterPolygonEntityVisualizer.setWaterTurbidity})。
     *
     * 個別の σa / σs を直接置きたいときは {@link setDebugParameters}。
     */
    setWaterTurbidity( value: number )
    {
        const t = Math.min( Math.max( value, 0.0 ), 1.0 );
        this._water_turbidity = t;

        const p = this._water_shader_parameter.water_parameter;
        const a = WaterPainter.TURBIDITY_ANCHOR;
        // 既定の水面を通す 2 区間の線形補間。純水と既定と濁った湖の 3 点だけで
        // 決まるので、途中の係数を目視で合わせる必要がない。
        const mix = ( pure: number, def: number, turb: number ): number => (
            t <= a ? pure + ( def - pure ) * ( t / a )
                   : def  + ( turb - def ) * ( ( t - a ) / ( 1.0 - a ) )
        );

        // 濁りが動かすのは 2 つだけ。色は純水の吸収と CDOM の傾きから出るので、
        // チャンネルごとに曲線を置く必要がない。
        const cdom440 = mix( 0.0, 0.05, 1.30 );
        const particle = mix( 0.0, 0.15, 2.50 );

        const A = WaterPainter.PURE_WATER_ABSORPTION;
        const B = WaterPainter.PURE_WATER_SCATTERING;
        const L = WaterPainter.RGB_WAVELENGTH_NM;
        const cdom = ( i: number ): number => (
            cdom440 * Math.exp( -WaterPainter.CDOM_SLOPE * ( L[i] - 440.0 ) )
        );
        p.water_sigma_a_r = A[0] + cdom( 0 );
        p.water_sigma_a_g = A[1] + cdom( 1 );
        p.water_sigma_a_b = A[2] + cdom( 2 );
        p.water_sigma_s_r = B[0] + particle;
        p.water_sigma_s_g = B[1] + particle;
        p.water_sigma_s_b = B[2] + particle;
        const bb_particle = WaterPainter.PARTICLE_BACKSCATTER_RATIO * particle;
        const bb_water = WaterPainter.PURE_WATER_BACKSCATTER_RATIO;
        p.water_sigma_bb_r = bb_water * B[0] + bb_particle;
        p.water_sigma_bb_g = bb_water * B[1] + bb_particle;
        p.water_sigma_bb_b = bb_water * B[2] + bb_particle;
    }


    /** 濁り具合 [0, 1]。 */
    getWaterTurbidity(): number { return this._water_turbidity; }



    /**
     * シェーダーへ渡している値の全体 ({@link WaterPolygonEntityVisualizer.parameters})。
     *
     * 絵の追い込みと、数値プローブで条件を組むために使う。
     *
     * @internal
     */
    getDebugParameters(): Readonly<WaterPainter.WaterShaderParameter>
    {
        return this._water_shader_parameter;
    }


    /**
     * シェーダーへ渡す値を部分的に上書きする ({@link WaterPolygonEntityVisualizer.setDebugParameters})。
     *
     * @internal
     */
    setDebugParameters( patch: WaterPainter.WaterShaderParameterPatch ): void
    {
        const p = this._water_shader_parameter;
        for ( const key of Object.keys( patch ) as ( keyof WaterPainter.WaterShaderParameter )[] ) {
            const v = patch[key];
            if ( v === undefined ) {
                continue;
            }
            if ( key === "wave_parameter" || key === "water_parameter" ) {
                Object.assign( p[key], v );
            }
            else {
                // @ts-ignore キーごとに型が違うが、patch 側で絞ってある
                p[key] = v;
            }
        }
    }


    /** 汀線マップの可視化モード (シェーダーの u_debug_view)。0 で通常描画。 */
    getDebugView(): number { return this._debug_view; }
    setDebugView( v: number ) { this._debug_view = v; }


    /** 表層の流れの速さ (m/s)。 */
    getCurrentSpeed(): number { return this._current_speed; }


    /**
     * 表層の流れの速さ (m/s)。0 で流れなし。
     *
     * 波は水に乗ったまま自分の位相速度で進むので、地面から見た速さは流速の分だけ変わる。
     * 波を育てるのは水に対する風 (風 − 流れ) なので、向かい合う流れでは波が高くなる。
     */
    setCurrentSpeed( value: number ) { this._current_speed = value; this._derive(); }


    /** 流れていく向き (degree、MLOCS)。 */
    getCurrentAngleDegree(): number { return this._current_angle; }
    setCurrentAngleDegree( value: number ) { this._current_angle = value; this._derive(); }


    /** 流れを波平面座標 (x が波の進む向き、y がその左) のベクトル (m/s) にして返す。 */
    getCurrentVector( dst: Vector2 ): Vector2
    {
        const r = ( this._current_angle - this.getWaveDirectionAngleDegree() ) * Math.PI / 180.0;
        dst[0] = this._current_speed * Math.cos( r );
        dst[1] = this._current_speed * Math.sin( r );
        return dst;
    }


    /** 効果の倍率。1 が物理的に正しい倍率。 */
    getWaveHeightScale(): number { return this._wave_height_scale; }
    setWaveHeightScale( v: number ) { this._wave_height_scale = v; this._derive(); }
    getWhitecapScale(): number { return this._whitecap_scale; }
    setWhitecapScale( v: number ) { this._whitecap_scale = v; this._derive(); }
    getShoreBreakScale(): number { return this._shore_break_scale; }
    setShoreBreakScale( v: number ) { this._shore_break_scale = v; this._derive(); }
    getCausticsScale(): number { return this._caustics_scale; }
    setCausticsScale( v: number ) { this._caustics_scale = v; this._derive(); }
    getRefractionScale(): number { return this._refraction_scale; }
    setRefractionScale( v: number ) { this._refraction_scale = v; this._derive(); }
    getReflectionScale(): number { return this._reflection_scale; }
    setReflectionScale( v: number ) { this._reflection_scale = v; this._derive(); }
    getSpecularScale(): number { return this._specular_scale; }
    setSpecularScale( v: number ) { this._specular_scale = v; this._derive(); }
    getFoamLifeScale(): number { return this._foam_life_scale; }
    setFoamLifeScale( v: number ) { this._foam_life_scale = v; this._derive(); }


    /** 吹送距離 (m)。意味と目安は {@link WaterPolygonEntityVisualizer.setWindFetch}。 */
    setWindFetch( value: number )
    {
        this._wind_fetch = Math.max( value, 1.0 );
        this._derive();
    }


    /**
     * 入力 (風・流れ・吹送距離) と効果の倍率から、シェーダーへ渡す値をすべて決め直す。
     *
     * 入力の今の値だけを読むので、設定した順や回数に依らず同じ値になる。
     */
    private _derive(): void
    {
        const p = this._water_shader_parameter;
        const w = p.wave_parameter;
        const q = p.water_parameter;

        // 水と一緒に動く座標では一様な流れは消え、波を育てるのは水に対する風だけ (Galilei 変換)。
        const aw = this._wind_angle * Math.PI / 180.0;
        const ac = this._current_angle * Math.PI / 180.0;
        const rx = this._wind_speed * Math.cos( aw ) - this._current_speed * Math.cos( ac );
        const ry = this._wind_speed * Math.sin( aw ) - this._current_speed * Math.sin( ac );
        const u  = Math.hypot( rx, ry );
        const dir = ( u > 1e-6 ) ? Math.atan2( ry, rx ) * 180.0 / Math.PI : this._wind_angle;
        w.wave_direction_angle_degree = ( ( dir % 360.0 ) + 360.0 ) % 360.0;

        // 無風でも波長は mm 級まで縮めない (画素より細かくなってちらつく)。波高は 0。
        const ue  = Math.max( u, WaterPainter.CALM_WIND_SPEED );
        const lam = WaterWaveSpectrum.wavelengthAtAge( WaterWaveSpectrum.waveAgeFromFetch( this._wind_fetch, ue ), ue );
        const d   = WaterWaveSpectrum.derive( lam, ue );
        const calm = u < WaterPainter.CALM_WIND_SPEED;
        w.wave_length = lam;
        w.wave_speed  = d.wave_speed;
        w.wave_height = calm ? 0.0 : d.wave_height * this._wave_height_scale;
        q.foam_strength = calm ? 0.0
            : this._whitecap_scale * Math.min( WaterPainter.FOAM_PER_COVERAGE * d.whitecap_coverage, 1.0 );

        q.foam_shore        = this._shore_break_scale;
        q.water_shore_waves = this._shore_break_scale;
        q.water_caustics    = this._caustics_scale;
        q.water_refraction  = this._refraction_scale;
        q.foam_life         = WaterPainter.FOAM_DECAY_SEC * this._foam_life_scale;
        p.reflection_scale      = this._reflection_scale;
        p.sun_specular_strength = this._specular_scale;
    }


    /** 波が立たないとみなす水に対する風速 (m/s)。これ未満では波高と白波を 0 にする。 */
    private static readonly CALM_WIND_SPEED = 0.5;


    getWaveNormalRotationAngleDegree(): number
    {
        return this._water_shader_parameter.wave_parameter.wave_normal_rotation_angle_degree;
    }


    getWavePartialDeltaAngleDegree(): number
    {
        return this._water_shader_parameter.wave_parameter.wave_partial_delta_angle_degree;
    }


    getWaveSharpness(): number
    {
        return this._water_shader_parameter.wave_parameter.wave_sharpness;
    }


    /**
     * Gerstner の急峻度 Q ({@link WaterPolygonEntityVisualizer.setWaveSteepness})。
     *
     * 変位後の点から変位前の点を不動点反復で逆算するため、0 より大きくすると
     * 波の場の評価が増える。
     */
    getWaveSteepness(): number
    {
        return this._water_shader_parameter.wave_parameter.wave_steepness;
    }

    setWaveSteepness( v: number )
    {
        this._water_shader_parameter.wave_parameter.wave_steepness = v;
    }



    /**
     * 緑が片道で 1/e² まで落ちる深さ [m] (= 2/σt の緑成分)。
     *
     * 水柱の式には入らない。水底の礫の混ざり具合 (seabedAlbedo) が
     * 「どこまで水底が見えるか」を尺度に持つので、そこへ渡す。
     */
    getWaterVisibilityDepth(): number
    {
        const p = this._water_shader_parameter.water_parameter;
        return 2.0 / Math.max( p.water_sigma_a_g + p.water_sigma_s_g, 1e-6 );
    }


    getWaterSigmaAR(): number { return this._water_shader_parameter.water_parameter.water_sigma_a_r; }
    getWaterSigmaAG(): number { return this._water_shader_parameter.water_parameter.water_sigma_a_g; }
    getWaterSigmaAB(): number { return this._water_shader_parameter.water_parameter.water_sigma_a_b; }

    getWaterSigmaSR(): number { return this._water_shader_parameter.water_parameter.water_sigma_s_r; }
    getWaterSigmaSG(): number { return this._water_shader_parameter.water_parameter.water_sigma_s_g; }
    getWaterSigmaSB(): number { return this._water_shader_parameter.water_parameter.water_sigma_s_b; }

    getWaterSigmaBbR(): number { return this._water_shader_parameter.water_parameter.water_sigma_bb_r; }
    getWaterSigmaBbG(): number { return this._water_shader_parameter.water_parameter.water_sigma_bb_g; }
    getWaterSigmaBbB(): number { return this._water_shader_parameter.water_parameter.water_sigma_bb_b; }

    getWaterPhaseG(): number { return this._water_shader_parameter.water_parameter.water_phase_g; }


    getWaterDiffuseMin()
    {
        return this._water_shader_parameter.water_parameter.water_diffuse_min;
    }


    /**
     * 水底の砂と礫の反射率 [0,1]。線形 (sRGB ではない)。
     *
     * 手続き的な水底をこの 2 色でノイズと水深で混ぜる。照度は含まない。
     */
    getSeabedSandR(): number { return this._water_shader_parameter.water_parameter.seabed_sand_r; }
    setSeabedSandR( v: number ) { this._water_shader_parameter.water_parameter.seabed_sand_r = v; }
    getSeabedSandG(): number { return this._water_shader_parameter.water_parameter.seabed_sand_g; }
    setSeabedSandG( v: number ) { this._water_shader_parameter.water_parameter.seabed_sand_g = v; }
    getSeabedSandB(): number { return this._water_shader_parameter.water_parameter.seabed_sand_b; }
    setSeabedSandB( v: number ) { this._water_shader_parameter.water_parameter.seabed_sand_b = v; }
    getSeabedRockR(): number { return this._water_shader_parameter.water_parameter.seabed_rock_r; }
    setSeabedRockR( v: number ) { this._water_shader_parameter.water_parameter.seabed_rock_r = v; }
    getSeabedRockG(): number { return this._water_shader_parameter.water_parameter.seabed_rock_g; }
    setSeabedRockG( v: number ) { this._water_shader_parameter.water_parameter.seabed_rock_g = v; }
    getSeabedRockB(): number { return this._water_shader_parameter.water_parameter.seabed_rock_b; }
    setSeabedRockB( v: number ) { this._water_shader_parameter.water_parameter.seabed_rock_b = v; }

    /** 水底の透けの実効値 (倍率そのもの)。 */
    getWaterRefraction(): number
    {
        return this._water_shader_parameter.water_parameter.water_refraction;
    }

    /** コースティクスの強さ。0 で無効。 */
    getWaterCaustics(): number
    {
        return this._water_shader_parameter.water_parameter.water_caustics;
    }

    /**
     * 岸に打ち寄せる波の強さ。0 で無効。
     *
     * 汀線マップ (岸までの距離と向き) から、峰が汀線に平行で岸へ寄る波を作る。
     */
    getWaterShoreWaves(): number
    {
        return this._water_shader_parameter.water_parameter.water_shore_waves;
    }



    /**
     * 白波。
     *
     * 泡は水面を置き換える粗い拡散面として合成する。加算にすると太陽の鏡面と
     * 同じで必ず白飛びする。
     */
    getFoamStrength(): number { return this._water_shader_parameter.water_parameter.foam_strength; }

    /** 砕波とみなす 波高/水深 の比。 */
    getFoamBreakRatio(): number { return this._water_shader_parameter.water_parameter.foam_break_ratio; }

    /** 砕波とみなす水面の傾き (tan)。外洋の白波はこちらで出る。 */
    getFoamSlope(): number { return this._water_shader_parameter.water_parameter.foam_slope; }

    /** 峰とみなす高さ (振幅に対する比)。下げると谷まで白くなる。 */
    getFoamCrest(): number { return this._water_shader_parameter.water_parameter.foam_crest; }

    /**
     * 汀線際に足す白波の量。砕けた後の泡が岸に溜まるぶん。
     *
     * 既定は 0.32。
     */
    getFoamShore(): number { return this._water_shader_parameter.water_parameter.foam_shore; }

    /** 泡の反射率。1 を超えるとエネルギーが増えるので上限は 1。 */
    getFoamAlbedo(): number { return this._water_shader_parameter.water_parameter.foam_albedo; }

    /**
     * 砕波判定に使う水底の勾配。
     *
     * DEM は海に水深を持たないので、岸からの距離にこの勾配を掛けた水深で
     * 砕波を判定する。砕波帯の幅は 波高/(砕波比*勾配) になる。砂浜は 2% 前後、
     * 急な磯は 20% 以上。
     */
    getFoamBedSlope(): number { return this._water_shader_parameter.water_parameter.foam_bed_slope; }
    setFoamBedSlope( v: number ) { this._water_shader_parameter.water_parameter.foam_bed_slope = v; }

    /**
     * 波の群れで白波の量を変調する強さ。
     *
     * 0 で変調なし (線の長さと間隔がどこも同じになる)。1 で最も強い群だけに
     * 白波が出る。波高への包絡の効き方は振れ幅 22% しかないので、白波は
     * 別に強く効かせる。実際の白波の被覆率は波のエネルギーに対して強く
     * 非線形なので、そのほうが近い。
     */
    getFoamGroup(): number { return this._water_shader_parameter.water_parameter.foam_group; }

    getMaterial( viewer: Viewer, variant: WaterFeatures.ShaderVariant ): WaterMaterial
    {
        const had_material = viewer.has_water_material;
        const material = viewer.water_resource.getWaterMaterial( viewer.glenv, variant );
        // フレームの最初の登録時にマテリアルがなければノイズを登録できない。
        // マテリアルを作ったフレームでも水面がノイズを参照できるよう、生成後に登録する。
        if ( !had_material ) viewer.registerNoiseTextureTo( viewer.frame_textures );
        return material;
    }


    static createWaterShaderParameterDefault(): WaterPainter.WaterShaderParameter
    {
        return {
            sun_specular: 10000,    // Specular sharpness; converted to GGX roughness
            sun_specular_strength: 0.1,
            reflection_scale: 1.0,
            wave_parameter: WaterPainter.createWaterShaderWaveParameterDefault(),
            water_parameter: WaterPainter.createWaterShaderWaterParameterDefault(),
        };
    }


    static createWaterShaderWaveParameterDefault(): WaterPainter.WaterShaderWaveParameter
    {
        return {
            // 東京湾の海面で目視調整した値。波長・急峻度は、うねりと風波の 2 群に
            // 分けたスペクトル (water_wave.glsl の波の表) での意味で決めてある。
            wave_height: 0.65,                  // Wave height [m]
            wave_length: 6.07,                  // Wave length [m]
            wave_direction_angle_degree: 195.65, // Wave direction in MLOCS [degree] 0: East 90: North

            wave_cycle_sec: 10,                 // Wave-group beat period [sec]
            wave_speed: 3.26,                   // Wave speed [m/s]
            wave_normal_rotation_angle_degree: 10, // Wave normal rotation angle [degree]
            wave_partial_delta_angle_degree: 3.48, // Wave LOD (normal softening) amount [degree]; 4 = 1x pixel footprint
            wave_sharpness: 8.8,                // Sharpness of the waves
            wave_steepness: 0.42,               // Gerstner の急峻度 (0 で正弦波)
        };
    }


    static createWaterShaderWaterParameterDefault(): WaterPainter.WaterShaderWaterParameter
    {
        return {
            // 水の固有光学特性 [1/m]。既定は濁り 0.1 (setWaterTurbidity が上書きする)。
            water_sigma_a_r: 0.343,             // Absorption coefficient (red)
            water_sigma_a_g: 0.067,
            water_sigma_a_b: 0.053,
            water_sigma_s_r: 0.151,             // Scattering coefficient (red)
            water_sigma_s_g: 0.152,
            water_sigma_s_b: 0.154,
            water_sigma_bb_r: 0.0031,           // Backscattering coefficient (red)
            water_sigma_bb_g: 0.0037,
            water_sigma_bb_b: 0.0050,
            water_phase_g: 0.8,                 // Henyey-Greenstein asymmetry
            seabed_sand_r: 0.62,                // Seabed sand albedo (red)
            seabed_sand_g: 0.55,
            seabed_sand_b: 0.42,
            seabed_rock_r: 0.28,                // Seabed gravel albedo (red)
            seabed_rock_g: 0.27,
            seabed_rock_b: 0.25,
            water_diffuse_min: 0.8,             // Lower bound of N·L for light entering the water body
            water_refraction: 0.76,             // Refraction (see-through) strength [0,1]
            water_caustics: 0.4,                // Caustics intensity (0 = off)
            foam_strength: 0.51,                // 白波の量 (0 で無効)
            // 砕波とみなす 波高/水深。水深が汀線距離 x 水底勾配の代用値なので、孤立波の
            // 砕波条件 (0.78) ではなく目視で寄せた値を置く。
            foam_break_ratio: 1.79,
            // 砕波とみなす傾きと曲率。どちらも波の場の RMS に対する比 (sigma
            // 単位) で、白波の被覆率を目視で合わせた値を置く。
            foam_slope: 0.58,
            foam_crest: 0.54,
            foam_shore: 0.32,                   // 汀線際に足す量
            foam_albedo: 0.47,                  // 泡の反射率
            foam_bed_slope: 0.02,               // 砕波判定に使う水底の勾配 (砂浜は 2% 前後)
            foam_group: 0.82,                   // 波の群れで白波の量を変調する強さ
            // 砕けた泡が消えるまでの時定数 [sec]。0 で履歴を持たず、波が去った
            // 瞬間に泡も消える。追加パス 1 本で泡を状態として持つ。
            foam_life: 6.0,
            water_shore_waves: 0.3,
        };
    }


}

namespace WaterPainter {

/**
 * {@link WaterPainter.setDebugParameters} が受け取る部分指定。
 *
 * @internal
 */
export type WaterShaderParameterPatch = {
    [K in keyof WaterShaderParameter]?:
        WaterShaderParameter[K] extends object ? Partial<WaterShaderParameter[K]>
                                               : WaterShaderParameter[K]
};


export interface WaterShaderParameter {
    /**
     * 太陽の鏡面反射の鋭さ。
     *
     * Phong 指数と同じ尺度で、`alpha = sqrt( 2 / (spe + 2) )` により GGX の粗さへ
     * 換算される。粗さには太陽の視直径 (Sun.angular_diameter) による下限があるため、
     * 大きくしてもローブが太陽円盤より細くはならない。
     */
    sun_specular: number

    /**
     * 太陽の鏡面反射の強度倍率。1.0 が物理値、既定 0.1
     * (物理値で白飛びする理由は {@link WaterPolygonEntityVisualizer.setSpecularScale})。
     *
     * 白飛びの面積は鋭さ ({@link sun_specular}) では動かせない。ローブの幅を決めて
     * いるのは画素内に収まらない短波の傾き分散で、近景では実効粗さが太陽の視直径の
     * 40-130 倍になるため。
     */
    sun_specular_strength: number

    /** フレネル反射率に掛ける倍率。1 が Schlick のフレネル。合成比だけを変え、1 を超えた分は切る。 */
    reflection_scale: number
    wave_parameter: WaterShaderWaveParameter
    water_parameter: WaterShaderWaterParameter
}


export interface WaterShaderWaveParameter {
    wave_height: number                         // Wave height [m]
    wave_direction_angle_degree: number         // Wave direction in MLOCS [degree] 0: East 90: North

    wave_length: number                         // Wave length [m]
    /**
     * 波群 (うねりの粗密) が入れ替わる周期 [sec]。
     *
     * 進行波の重ね合わせでは基準波の周期は `wave_length / wave_speed` で
     * 決まってしまうため、このノブはそれとは独立な「粗い帯と穏やかな帯が
     * 入れ替わる速さ」を制御する。値を小さくすると海面の状態が速く移り変わる。
     */
    wave_cycle_sec: number
    wave_speed: number                          // Wave speed [m/s]
    wave_normal_rotation_angle_degree: number   // Wave normal rotation angle [degree]
    /**
     * 波の LOD (法線のぼかし) の量 [degree]。既定の 4 が画素フットプリント等倍。
     *
     * 波の勾配は解析的に求まるので、中央差分のステップ幅ではない。画素が覆う
     * 水面上の距離に対する倍率として働き、値を上げるほど遠景の細波が早く消えて
     * 法線が滑らかになる。
     */
    wave_partial_delta_angle_degree: number
    wave_sharpness: number                      // Sharpness of the waves
    wave_steepness: number                      // Gerstner の急峻度 (0 で正弦波)
}


export interface WaterShaderWaterParameter {
    /**
     * 吸収係数 (R) [1/m]。
     *
     * 散乱係数と位相の 3 つで水の色が決まる。見た目の深水色を直に置くノブは無い。
     */
    water_sigma_a_r: number
    /** 吸収係数 (G) [1/m]。 */
    water_sigma_a_g: number
    /** 吸収係数 (B) [1/m]。 */
    water_sigma_a_b: number

    /** 散乱係数 (R) [1/m]。 */
    water_sigma_s_r: number
    /** 散乱係数 (G) [1/m]。 */
    water_sigma_s_g: number
    /** 散乱係数 (B) [1/m]。 */
    water_sigma_s_b: number

    /**
     * 後方散乱係数 (R) [1/m]。
     *
     * 多重散乱で戻る光の量を決める。散乱係数のうち粒子は 1.8%、分子散乱は半分。
     */
    water_sigma_bb_r: number
    /** 後方散乱係数 (G) [1/m]。 */
    water_sigma_bb_g: number
    /** 後方散乱係数 (B) [1/m]。 */
    water_sigma_bb_b: number

    /**
     * Henyey-Greenstein の非対称パラメータ。
     *
     * 海水の懸濁粒子は強い前方散乱で、実測は 0.9 前後 (Petzold 1972)。
     */
    water_phase_g: number

    /** 水底の砂の反射率 (R)。線形。 */
    seabed_sand_r: number
    /** 水底の砂の反射率 (G)。 */
    seabed_sand_g: number
    /** 水底の砂の反射率 (B)。 */
    seabed_sand_b: number
    /** 水底の礫の反射率 (R)。 */
    seabed_rock_r: number
    /** 水底の礫の反射率 (G)。 */
    seabed_rock_g: number
    /** 水底の礫の反射率 (B)。 */
    seabed_rock_b: number

    /**
     * 水柱に入る太陽光の N·L の下限。
     *
     * 水体の陰影はポリゴン法線で決まる (波法線で N·L を取ると水面がゴムシートに
     * 見える) ため、太陽が低いときに水が沈み込みすぎないようにする下限。
     */
    water_diffuse_min: number

    /**
     * 屈折 (水底の透け) の強さ [0,1]。
     *
     * 0 で水体色のみの不透明な水面。1 で水底のシーンカラーを Beer-Lambert の
     * 透過率ぶん透かす。
     *
     * スナップショットのカラーが無いフレーム (HDR パイプラインかつ半透明地表) では
     * 屈折像として読むものが無く、反映されない。
     */
    water_refraction: number

    /**
     * コースティクスの強さ。0 で無効。
     *
     * 波面で屈折した光が水底で集光する明暗。波の 2 階微分 (ヘッシアン) から
     * 光線写像のヤコビアンを求めて算出する。`water_refraction` が 0 だと
     * 水底が見えないので効果も見えない。
     */
    water_caustics: number

    foam_strength: number
    foam_break_ratio: number
    foam_slope: number
    foam_crest: number
    foam_shore: number
    foam_albedo: number
    foam_bed_slope: number
    foam_group: number

    /** 砕けた泡が消えるまでの時定数 [sec]。0 で履歴を持たない。 */
    foam_life: number

    /**
     * 岸に打ち寄せる波の強さ。0 で無効。
     *
     * 汀線マップから、峰が汀線に平行で岸へ向かって寄る波を作る。沖では通常の
     * 波に戻る。水面ポリゴンの境界リングを汀線として使うので DEM は要らない。
     */
    water_shore_waves: number
}

} // namespace WaterPainter

export default WaterPainter;
