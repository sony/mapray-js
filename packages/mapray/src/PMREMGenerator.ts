// Portions derived from three.js PMREMGenerator.
// See third_party/LICENSES.md for the MIT license notice.

import GLEnv from "./GLEnv";
import GeoMath, { Vector3 } from "./GeoMath";
import FrameBuffer from "./FrameBuffer";
import Device from "./gpu/Device";
import TextureFormat from "./gpu/TextureFormat";
import type GpuTexture from "./gpu/GpuTexture";
import type RenderPass from "./gpu/RenderPass";
import type RenderPipeline from "./gpu/RenderPipeline";
import type RenderState from "./gpu/RenderState";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";
import SamplerState from "./gpu/SamplerState";
import Material, { registerBuiltinMaterial } from "./Material";
import DrawPass from "./DrawPass";
import AtmosphereLutQuad from "./AtmosphereLutQuad";
import PMREMPipeline from "./PMREMPipeline";
import Mesh from "./Mesh";
import MeshBuffer from "./MeshBuffer";
import type Atmosphere from "./Atmosphere";

import { Vector3 as Vec3T } from "./GeoMath";

import { MaprayError, LogCode, logOnce } from "./MaprayError";
import { PMREM_LOD_MIN as LOD_MIN, PMREM_EXTRA_LOD_SIGMA as EXTRA_LOD_SIGMA, PMREM_MIN_ATLAS_WIDTH,
         PMREM_ROUGHNESS_MIP_KNOTS, PMREM_MIP_LOG_SCALE, PMREM_IMAGE_WIDTH } from "./ShaderConstants";

const { IRRADIANCE_WIDTH, IRRADIANCE_HEIGHT, IRRADIANCE_FACE_SAMPLES } = PMREMPipeline;

const PASS_KINDS: readonly PMREMPipeline.Kind[] = [ "render_rgbe", "render_linear", "atmosphere", "blur", "ggx", "irradiance_partial", "irradiance_resolve" ];

const CLEAR_BLACK: [ number, number, number, number ] = [ 0, 0, 0, 1 ];

/** カラーアタッチメントのテクスチャ */
function colorOf( fbo: FrameBuffer ): GpuTexture
{
    return fbo.colorAttachment()!;
}


/**
 * ミップレベル (bilinearCubeUV の mip。キューブマップ 1 辺の log2、粗いレベルは負値) に対応するラフネス。
 * ModelMaterial が注入する model_roughness_to_mip (折れ点の区分線形と −2·log2( scale·r )) の逆写像
 */
function roughnessOfMip( mip: number ): number
{
    const knots = PMREM_ROUGHNESS_MIP_KNOTS;
    const last  = knots[knots.length - 1];
    if ( mip > last[1] ) return Math.pow( 2, -mip / 2 ) / PMREM_MIP_LOG_SCALE;
    for ( let k = 1; k < knots.length; ++k ) {
        const [ r0, m0 ] = knots[k - 1], [ r1, m1 ] = knots[k];
        if ( mip <= m1 ) return r0 + ( mip - m0 ) * ( r1 - r0 ) / ( m1 - m0 );
    }
    return last[0];
}

/**
 * キューブマップの 1 面 ([−1, 1]²、中心からの距離 1) を N × N に分割した各セルの立体角。
 * 原点から (x, y) までの矩形の立体角 atan( xy / √(x² + y² + 1) ) の加減算で厳密に求める
 */
function cubeFaceCellSolidAngles( n: number ): number[]
{
    const corner = ( x: number, y: number ) => Math.atan2( x * y, Math.sqrt( x * x + y * y + 1 ) );
    const out: number[] = [];
    for ( let j = 0; j < n; ++j ) {
        for ( let i = 0; i < n; ++i ) {
            const x0 = 2 * i / n - 1, x1 = 2 * ( i + 1 ) / n - 1;
            const y0 = 2 * j / n - 1, y1 = 2 * ( j + 1 ) / n - 1;
            out.push( corner( x1, y1 ) - corner( x0, y1 ) - corner( x1, y0 ) + corner( x0, y0 ) );
        }
    }
    return out;
}

const MAX_SAMPLES = PMREMPipeline.BLUR_MAX_SAMPLES;

// Golden Ratio
const PHI = ( 1 + Math.sqrt( 5 ) ) / 2;
const INV_PHI = 1 / PHI;

// Vertices of a dodecahedron (except the opposites, which represent the
// same axis), used as axis directions evenly spread on a sphere.
const _axisDirections = [
    GeoMath.createVector3( [- PHI, INV_PHI, 0] ),
    GeoMath.createVector3( [PHI, INV_PHI, 0] ),
    GeoMath.createVector3( [- INV_PHI, 0, PHI] ),
    GeoMath.createVector3( [INV_PHI, 0, PHI] ),
    GeoMath.createVector3( [0, PHI, - INV_PHI] ),
    GeoMath.createVector3( [0, PHI, INV_PHI] ),
    GeoMath.createVector3( [- 1, 1, - 1] ),
    GeoMath.createVector3( [1, 1, - 1] ),
    GeoMath.createVector3( [- 1, 1, 1] ),
    GeoMath.createVector3( [1, 1, 1] ) ];


/** 立方体の一辺は入力の幅の 1/4 以下の 2 のべき乗。atlas は横 3 面 (最小幅つき) × 縦 4 面 */
function atlasOf( image_width: number ): PMREMGenerator.AtlasLayout
{
    const lod_max   = Math.floor( Math.log2( image_width / 4 ) );
    const cube_size = Math.pow( 2, lod_max );
    // 拡散の環境光の表は、2 段目 (一辺 cube_size / 2) の右の空きに余白 1 テクセルつきで置く
    const irradiance = { x: 3 * cube_size / 2, y: 4 * ( cube_size - cube_size / 2 ),
                         width: IRRADIANCE_WIDTH + 2, height: IRRADIANCE_HEIGHT + 2 };
    return { cube_size, lod_max, width: Math.max( 3 * cube_size, PMREM_MIN_ATLAS_WIDTH ), height: 4 * cube_size, irradiance };
}


/**
 * IBL 用 prefiltered 環境マップ (PMREM) の生成器
 *
 * equirectangular HDR 画像または大気 SkyView LUT を、roughness 毎に
 * prefilter された cubemap atlas (PMREM: Prefiltered Mipmapped Radiance
 * Environment Map) に変換し、id 付きで保持する。生成された環境マップは
 * `ModelMaterial` が specular IBL のサンプリングに使う。
 *
 * 通常は直接構築せず {@link Scene.environment_map_generator} (遅延生成) を使う。
 * HDR ファイルからの登録は {@link Scene.loadEnvironmentMap}、
 * 大気連動の動的 bake は {@link enableAtmosphereDrivenBake} を参照。
 *
 * @internal
 */
class PMREMGenerator {

    private _environment_maps: { [id:string]: FrameBuffer } = Object.create( null );
    private _ping_pong_buffer!: FrameBuffer;
    private _irradiance_quad!: Mesh;

    // パスごとの uniform の格納先。WebGL2 のプログラムもここが持つ
    private readonly _materials = new Map<PMREMPipeline.Kind, PMREMMaterial>();

    private readonly _config: PMREMPipeline.Config;

    private readonly _pass: DrawPass;

    private _glenv: GLEnv;
    private readonly _log?: MaprayError.Handler;
    private readonly _blur_weights = new Float32Array( MAX_SAMPLES );

    // GGX のパスへ送る各レベルの σ ({@link PMREMPipeline.SIGMA_SLOTS} 個のスロット)
    private readonly _sigma_values = new Float32Array( PMREMPipeline.SIGMA_SLOTS );

    private readonly _cell_omega = new Float32Array( cubeFaceCellSolidAngles( IRRADIANCE_FACE_SAMPLES ) );

    // 大気の SkyView LUT に合わせて焼き直す env_id ごとの状態。counter は前に焼こうとしてからのフレーム数で、
    // max( stride, 下限 ) に達し、かつ LUT の計算回数 (AtmosphereLUT.sky_view_generation) が
    // baked_generation から変わっていれば焼き直して 0 に戻す
    private _atm_driven_envs: Map<string, { stride: number, counter: number, baked_generation: number }> = new Map();

    // DeviceProfile.PbrSettings.env_map_stride 連動の再焼成間隔の下限。
    // undefined = 抑制なし、"off" = 自動再焼成の停止 (1-shot)。
    private _atm_stride_cap: number | "off" | undefined = undefined;

    private _lod_max = 0;
    private _cube_size = 0;
    private _target_width = 0;
    private _target_height = 0;

    private _sizeLods: number[] = [];
    private _lodPlanes: Mesh.Initializer[] = [];
    private _level_meshes: Mesh[] = [];
    private _sigmas: number[] = [];

    // Mesh.Initializer で渡したバッファは Mesh が解放しないので、ここで持って dispose() で消す
    private _mesh_buffers: MeshBuffer[] = [];

    /** cubemap atlas の幅 (ピクセル) */
    get targetWidth(): number { return this._target_width; }

    /** cubemap atlas の高さ (ピクセル) */
    get targetHeight(): number { return this._target_height; }

    /** prefilter mip チェーンの最大 LOD */
    get lodMax(): number { return this._lod_max; }

    /**
     * @param glenv        WebGL 環境
     * @param log  ログの出力先 (Scene が自分の log を渡す)
     */
    constructor( glenv: GLEnv, log?: MaprayError.Handler ) {
        this._glenv = glenv;
        this._log = log;
        if ( !glenv.supports_hdr_render_target ) {
            log?.( new MaprayError( LogCode.MISSING_CAPABILITY,
                Device.NO_HDR_RENDER_TARGET_CAUSE + "; " +
                "environment maps are stored in RGBA8 and their radiance is clamped to 0..1",
                { feature: "environment map HDR" } ) );
        }

        const { cube_size, lod_max, width, height } = PMREMGenerator.ATLAS;
        this._lod_max = lod_max;
        this._cube_size = cube_size;
        this._target_width = width;
        this._target_height = height;
        this._pass = new DrawPass( glenv );
        this._createMesh();
        if ( this._sigmas.length > PMREMPipeline.SIGMA_SLOTS ) {
            throw new Error( "mapray: too many environment map blur levels" );
        }
        this._sigma_values.set( this._sigmas );
        this._config = { atlas_width: width, atlas_height: height, lod_max, levels: this._sigmas.length,
                         image_width: PMREMGenerator.IMAGE_WIDTH, image_height: PMREMGenerator.IMAGE_HEIGHT };
        try {
            this._level_meshes = this._lodPlanes.map( init => new Mesh( this._glenv, init ) );
            for ( const kind of PASS_KINDS ) {
                this._materials.set( kind, new PMREMMaterial( glenv, kind, this._config ) );
            }
            this._irradiance_quad = this._createQuad();
            this._ping_pong_buffer = this._createAtlas();
        }
        catch ( error ) {
            // 例外送出時はインスタンスが呼び出し元に返らず dispose() を呼べないため、生成済みリソースをここで解放する
            this.dispose();
            throw error;
        }
    }

    /**
     * 環境マップ・作業用のバッファ・シェーダ・メッシュをすべて解放する
     *
     * {@link getEnvironmentMap} で得た環境マップも消えるので、解放した後はそのテクスチャを描画に使わないこと。
     * 解放した後のこのインスタンスは使えない。
     */
    dispose(): void
    {
        for ( const id of Object.keys( this._environment_maps ) ) {
            this._environment_maps[id].dispose();
        }
        this._environment_maps = Object.create( null );
        this._atm_driven_envs.clear();
        // コンストラクタ途中で例外が発生した場合にも呼ばれるため、未生成のリソースはスキップする
        this._ping_pong_buffer?.dispose();

        for ( const material of this._materials.values() ) {
            material.dispose();
        }
        this._materials.clear();

        for ( const mesh of this._level_meshes ) {
            mesh.dispose();
        }
        this._level_meshes = [];
        this._irradiance_quad?.dispose();
        for ( const buffer of this._mesh_buffers ) {
            buffer.dispose();
        }
        this._mesh_buffers = [];
    }


    /**
     * 指定 id の環境マップが生成済みかどうかを取得
     *
     * @param id  環境マップの id
     */
    checkEnvironmentMap( id: string ) {
        if ( id in this._environment_maps ) {
            return true;
        }
        return false;
    }

    /**
     * 指定 id の環境マップ (cubemap atlas を保持する FrameBuffer) を取得
     *
     * @param id  環境マップの id
     * @returns 環境マップ。未生成の場合は undefined
     */
    getEnvironmentMap( id: string ) {
        if ( this.checkEnvironmentMap( id ) ) {
            return this._environment_maps[id];
        }
        else {
            this._log?.( new MaprayError( LogCode.MISSING_REFERENCE,
                "no environment map is registered with the id '" + id + "'", { feature: "environment map" } ) );
            return undefined;
        }
    }

    /**
     * 指定 id の空の環境マップを生成
     *
     * 通常は {@link fromHDRImage} / {@link renderEnvironmentMap} が内部で呼ぶため、
     * 直接呼び出す必要はない。
     *
     * @param id  環境マップの id
     */
    createEnvironmentMap( id: string ) {
        this._environment_maps[id]?.dispose();
        this._environment_maps[id] = this._createAtlas();
    }

    /**
     * mapray の atmosphere SkyView LUT を直接 cubemap atlas に焼く動的キャプチャ。
     *
     * 標準の {@link fromHDRImage} は HDR ファイル → equirect → cubemap だが、こちらは
     * SkyView LUT → cubemap を 1 パスで実行する。毎フレーム or 数フレームに 1 回呼ばれることを
     * 想定。Hillaire 大気の時刻変化 (朝/昼/夕) が IBL specular に連動する。
     *
     * @param id             env_id (Scene.setEnvironmentMap で選ぶ id)
     * @param skyViewLUT     SkyView LUT (AtmosphereLUT.getSkyViewLUTTexture())
     * @param localZenith    GOCS basis (LUT 生成時カメラ basis に同期)
     * @param localForward   同上
     * @param localRight     同上
     * @param viewHeightKm   LUT 生成時カメラ高度 (km)
     * @param bottomRadiusKm 地球半径 (km、UI tunable)
     * @param skyExposure    LUT の値に掛ける倍率 (LUT はシーン単位なので、{@link bakeEnvironmentMapFromAtmosphere} は 1 を渡す)
     */
    renderEnvironmentMapFromAtmosphere(
        id: string,
        skyViewLUT: GpuTexture,
        localZenith: Vec3T,
        localForward: Vec3T,
        localRight: Vec3T,
        viewHeightKm: number,
        bottomRadiusKm: number,
        skyExposure: number
    ): void
    {
        if ( !this.checkEnvironmentMap( id ) ) {
            this.createEnvironmentMap( id );
        }
        // レベル 0 (最大解像度の面) に大気の空をベイクする
        this._renderSource( id, "atmosphere", skyViewLUT, {
            u_local_zenith:     localZenith,
            u_local_forward:    localForward,
            u_local_right:      localRight,
            u_view_height_km:   viewHeightKm,
            u_bottom_radius_km: bottomRadiusKm,
            u_sky_exposure:     skyExposure,
        } );
        this._prefilter( id );
    }


    /**
     * Atmosphere の SkyView LUT に追従して env_id を自動 bake する登録。
     * 登録時点で 1 回 bake する。以後は SkyView LUT が描き直されたときに、最短で stride フレームごとに焼き直す。
     *
     * 実 bake は {@link tickAtmosphereDrivenBakes} が毎フレーム呼ばれた際に行う。
     * Viewer が `_atmosphere.updateLUTWithMatrix` の直後に tick を呼ぶ。
     *
     * @param id         env_id (Scene.setEnvironmentMap で選ぶ id)
     * @param atmosphere Atmosphere (現在の LUT / basis / parameters を読む)
     * @param stride     再焼成の最短間隔 (フレーム数)。そのまま保持し、使うときに小数を切り捨て、1 未満と NaN を 1 にする
     */
    enableAtmosphereDrivenBake( id: string, atmosphere: Atmosphere, stride: number = 1 ): void
    {
        const registered = this._atm_driven_envs.get( id );
        if ( registered !== undefined ) {
            // 登録済みの id では間隔だけを変える。焼き直すと、間隔を変えただけの呼び出しで
            // モデルに映る空がその場で切り替わってしまう
            registered.stride = stride;
            return;
        }
                // その場で bake して UI 切替直後の見栄えを保証
        const generation = PMREMGenerator._skyViewGeneration( atmosphere );
        const baked = this.bakeEnvironmentMapFromAtmosphere( id, atmosphere );
        this._atm_driven_envs.set( id, { stride, counter: 0, baked_generation: baked ? generation : -1 } );
    }


    /**
     * {@link enableAtmosphereDrivenBake} による自動 bake 登録を解除する。
     *
     * @param id  env_id
     */
    disableAtmosphereDrivenBake( id: string ): void
    {
        this._atm_driven_envs.delete( id );
    }


    /**
     * 指定 env_id が atmosphere-driven 自動 bake に登録済みかどうかを取得
     *
     * @param id  env_id
     */
    isAtmosphereDrivenBake( id: string ): boolean
    {
        return this._atm_driven_envs.has( id );
    }


    /**
     * atmosphere-driven 自動 bake の再焼成間隔の下限を設定する。
     * {@link DeviceProfile.PbrSettings.env_map_stride} 連動用。
     *
     * 登録済み・以後登録される bake の実効 stride が `max( 登録 stride, cap )`
     * に抑制される (登録側の設定がより疎ならそちらを維持する)。`"off"` は
     * 自動再焼成を停止し、atmosphere 指定時は現在の大気で 1 回だけ焼き直す
     * (1-shot)。登録自体は維持されるため、後で数値の下限に戻せば自動再焼成が
     * 再開する。
     *
     * @param cap         再焼成間隔の下限 (フレーム単位)、または `"off"`
     * @param atmosphere  `"off"` 指定時の 1-shot bake に使う Atmosphere (省略時は焼き直さない)
     */
    setAtmosphereDrivenStrideCap( cap: number | "off", atmosphere?: Atmosphere ): void
    {
        this._atm_stride_cap = ( cap === "off" ) ? "off" : Math.max( 1, Math.floor( cap ) );
        if ( cap === "off" && atmosphere ) {
            // 自動再焼成を止める前に、適用時点の大気で 1 回だけ焼き直す
            for ( const id of this._atm_driven_envs.keys() ) {
                this.bakeEnvironmentMapFromAtmosphere( id, atmosphere );
            }
        }
    }


    /** 保持している stride から、焼き直しの判定に使う間隔を求める */
    private static _usedStride( stride: number ): number
    {
        return ( stride >= 1 ) ? Math.floor( stride ) : 1;
    }


    /**
     * 登録済 env をすべて解除する。
     */
    disableAllAtmosphereDrivenBakes(): void
    {
        this._atm_driven_envs.clear();
    }


    /**
     * Viewer から毎フレーム呼ばれ、空が変わった env_id を再 bake する。stride は再 bake の最短間隔。
     * Atmosphere LUT 更新後に呼ぶ前提。
     * {@link setAtmosphereDrivenStrideCap} が `"off"` の間は何もしない。
     */
    tickAtmosphereDrivenBakes( atmosphere: Atmosphere ): void
    {
        if ( this._atm_driven_envs.size === 0 || this._atm_stride_cap === "off" ) return;
        const cap = this._atm_stride_cap ?? 1;
        // 環境マップは世界の向きで焼くので、Sky-View LUT を計算し直したとき (太陽・位置・大気の変化。
        // カメラの回転は含まない) だけ中身が変わる
        const generation = PMREMGenerator._skyViewGeneration( atmosphere );
        for ( const [id, state] of this._atm_driven_envs ) {
            state.counter++;
            if ( state.counter >= Math.max( PMREMGenerator._usedStride( state.stride ), cap ) && generation !== state.baked_generation ) {
                state.counter = 0;
                if ( this.bakeEnvironmentMapFromAtmosphere( id, atmosphere ) ) {
                    state.baked_generation = generation;
                }
            }
        }
    }


    /** LUT がまだ無いときは −1 (どの通し番号とも一致しないので、最初に LUT ができた時点で焼き直す) */
    private static _skyViewGeneration( atmosphere: Atmosphere ): number
    {
        return atmosphere.getLUT()?.sky_view_generation ?? -1;
    }


    /**
     * 環境マップを現在の Atmosphere の状態で 1 回だけ焼く (1-shot)。
     *
     * Atmosphere から LUT / basis / exposure を読み取って
     * {@link renderEnvironmentMapFromAtmosphere} を呼ぶ。LUT が未生成の場合は
     * 何もしない。{@link enableAtmosphereDrivenBake} と異なり自動再焼成の
     * 登録は行わない。
     *
     * @param id          env_id (Scene.setEnvironmentMap で選ぶ id)
     * @param atmosphere  Atmosphere (現在の LUT / basis / parameters を読む)
     * @returns           焼いたか (LUT が未生成なら false)
     */
    bakeEnvironmentMapFromAtmosphere( id: string, atmosphere: Atmosphere ): boolean
    {
        // LUT とその基底は AtmosphereLUT が持つ (Atmosphere からは getLUT() 経由)。
        const atm_lut = atmosphere.getLUT();
        const lut = atm_lut?.getSkyViewLUTTexture();
        const lz  = atm_lut?.getLocalZenith();
        const lf  = atm_lut?.getLocalForward();
        const lr  = atm_lut?.getLocalRight();
        if ( !atm_lut || !lut || !lz || !lf || !lr ) return false;  // 初回 LUT 未生成等

        const view_height_km   = atm_lut.getViewHeightKm();
        const bottom_radius_km = atm_lut.getBottomRadiusKm();
        // SkyView LUT は既にシーン単位 (E_sun 焼き込み済み)。露出は tonemap で 1 回だけ
        // 掛かるので、ここで重ねると環境マップ経路だけ SkyView 経路より明るくなる。
        this.renderEnvironmentMapFromAtmosphere(
            id, lut, lz, lf, lr, view_height_km, bottom_radius_km, 1.0
        );
        return true;
    }


    /**
     * RGBE バイト列から prefiltered 環境マップを生成して登録する。
     *
     * 入力は {@link RGBELoader} がデコードした {@link IMAGE_WIDTH}×{@link IMAGE_HEIGHT}
     * equirectangular RGBE バイト列 (幅 × 高さ × 4)。
     *
     * @param id      環境マップの id
     * @param buffer  RGBE バイト列
     */
    fromHDRImage( id: string, buffer: Uint8Array ) {
        const width  = PMREMGenerator.IMAGE_WIDTH;
        const height = PMREMGenerator.IMAGE_HEIGHT;
        // 緯度経度画像は下の行から読む (v = 0 が南極)。行を上下に入れ替えて書く
        const flipped = new Uint8Array( buffer.length );
        const row = 4 * width;
        for ( let y = 0; y < height; ++y ) {
            flipped.set( buffer.subarray( y * row, ( y + 1 ) * row ), ( height - 1 - y ) * row );
        }
        // RGBE は成分で指数を共有するため、そのまま補間せず、シェーダでデコードしてから補間する。
        const source = this._glenv.device.createTexture( {
            width, height, format: TextureFormat.Format.RGBA8, sampler: SamplerState.NEAREST_REPEAT,
            usage: { sampled: true },
        } );
        try {
            source.writeData( flipped );
            this.renderEnvironmentMap( id, source, true );
        }
        finally {
            source.destroy();
        }
    }

    /**
     * equirectangular テクスチャから prefiltered 環境マップを生成して登録する。
     *
     * cubemap への射影と roughness 毎の blur (mip チェーン) を実行する。
     * 同じ id が既に存在する場合は上書きする。
     *
     * @param id        環境マップの id
     * @param texture   equirectangular 入力テクスチャ
     * @param fromRGBE  入力が RGBE エンコードされているか
     */
    renderEnvironmentMap( id: string, texture: GpuTexture, fromRGBE: boolean ) {
        if ( !this.checkEnvironmentMap( id ) ) {
            this.createEnvironmentMap( id );
        }
        this._renderSource( id, fromRGBE ? "render_rgbe" : "render_linear", texture, null );
        this._prefilter( id );
    }


    /**
     * LOD 0 から各ミップレベルを生成する。まず全レベルをガウスブラーで生成してピンポンバッファへコピーする。
     * 粗いレベル (1 辺 2^LOD_MIN、ラフネス 0.305 以上) はそれをサンプル元として GGX 重点サンプリングで再計算する。
     * 細かいレベルは GGX のローブ幅が 1 テクセル未満であり解像度が支配的なため、ガウスブラーのまま維持する。
     * 最後に拡散イラディアンス LUT を生成する。
     */
    private _prefilter( id: string ): void
    {
        const env = this._environment_maps[id];
        this._blurMips( id );

        // GGX は全レベルのブラー結果を読みながら同じ atlas へ書くので、読む側を ping-pong へコピーする
        const { width, height } = PMREMGenerator.ATLAS;
        this._glenv.device.copyTargets( env.targets, this._ping_pong_buffer.targets, 0, 0, width, height );

        const source = colorOf( this._ping_pong_buffer );
        const values = { source_sigma: this._sigma_values, roughness: 0 };
        for ( let lod = this._lod_max - LOD_MIN + 1; lod < this._lodPlanes.length; ++lod ) {
            values.roughness = roughnessOfMip( this._mipOfLevel( lod ) );
            this._draw( "ggx", env, false, this._level_meshes[lod], this._levelRect( lod ), source, values );
        }

        this._bakeIrradiance( id );
    }


    /** LOD インデックス (0 = 最大解像度) から bilinearCubeUV のミップ番号 (1 辺の log2。粗いレベルは LOD_MIN から負値へ減少) へ変換する */
    private _mipOfLevel( lod: number ): number
    {
        const sharp = this._lod_max - LOD_MIN;
        return lod <= sharp ? this._lod_max - lod : LOD_MIN - ( lod - sharp );
    }


    /** LOD `lod` の atlas 上の描画領域を返す */
    private _levelRect( lod: number ): PMREMGenerator.Rect
    {
        const outputSize = this._sizeLods[lod];
        const x = 3 * outputSize * ( lod > this._lod_max - LOD_MIN ? lod - this._lod_max + LOD_MIN : 0 );
        const y = 4 * ( this._cube_size - outputSize );
        return { x, y, width: 3 * outputSize, height: 2 * outputSize };
    }


    /** 入力 (緯度経度画像か Sky-View LUT) を atlas のレベル 0 へ描く。ping-pong と atlas は消してから使う */
    private _renderSource( id: string, kind: PMREMPipeline.Kind, source: GpuTexture, values: object | null ): void
    {
        const ping = this._ping_pong_buffer;
        this._glenv.device.clearTargets( ping.render_pass, ping.targets, CLEAR_BLACK );
        this._draw( kind, this._environment_maps[id], true, this._level_meshes[0],
                    { x: 0, y: 0, width: 3 * this._cube_size, height: 2 * this._cube_size }, source, values );
    }


    /**
     * 1 つのパスを開いて、atlas の矩形へメッシュを 1 回描く
     *
     * @param kind   - どのパスか
     * @param target - 描画先
     * @param clear  - 描く前に描画先の全面を消すか
     * @param mesh   - 矩形を覆うメッシュ
     * @param rect   - 書き込む矩形 (atlas のテクセル座標。行 0 は v = 0 の行)
     * @param source - 読むテクスチャ
     * @param values - 描画ごとの uniform。持たないパスは null
     */
    private _draw( kind: PMREMPipeline.Kind, target: FrameBuffer, clear: boolean, mesh: Mesh,
                   rect: PMREMGenerator.Rect, source: GpuTexture, values: object | null ): void
    {
        const pass     = clear ? AtmosphereLutQuad.clearingPass( target ) : target.render_pass;
        const material = this._materials.get( kind )!;
        const format   = material.draw_uniforms;
        this._pass.run( pass, target.targets, encoder => {
            encoder.setViewport( rect.x, rect.y, rect.width, rect.height );
            this._pass.encodeMesh( material, mesh, PMREMPipeline.STATE, () => {
                if ( format !== null ) material.sendUniforms( format, values as UniformValues );
                material.bindGpuTexture( PMREMPipeline.textureUnitOf( kind ), source );
            } );
        } );
    }


    /**
     * 拡散イラディアンス LUT を生成する。ピンポンバッファの縮小ミップ (1 辺 2^LOD_MIN) からキューブマップ 6 面それぞれの
     * 部分和を環境マップの空き領域に描画し、その合計をピンポンバッファに書き出してから環境マップへ Blit する
     * (同一テクスチャへの同時読み書きを避けるため)。
     */
    private _bakeIrradiance( id: string ): void
    {
        const r    = PMREMGenerator.ATLAS.irradiance;
        const env  = this._environment_maps[id];
        const ping = this._ping_pong_buffer;
        const quad = this._irradiance_quad;

        // 面ごとの部分和を atlas へ、6 面の合算を ping-pong へ描き、合算を atlas へコピーする
        this._draw( "irradiance_partial", env, false, quad, { x: r.x, y: r.y, width: 6 * r.width, height: r.height }, colorOf( ping ),
                    { cell_omega: this._cell_omega, origin: [ r.x, r.y ], table_stride: [ r.width, 0 ] } );
        this._draw( "irradiance_resolve", ping, false, quad, r, colorOf( env ), {
            origin: [ r.x, r.y ], partial_origin: [ r.x, r.y ], table_stride: [ r.width, 0 ],
            texel_size: [ 1 / PMREMGenerator.ATLAS.width, 1 / PMREMGenerator.ATLAS.height ],
        } );
        this._glenv.device.copyTargets( ping.targets, env.targets, r.x, r.y, 6 * r.width, r.height );
    }


    private _createQuad(): Mesh
    {
        const position = new Float32Array( [ -1, -1,  1, -1,  1, 1,  -1, -1,  1, 1,  -1, 1 ] );
        const init = new Mesh.Initializer( Mesh.DrawMode.TRIANGLES, 6 );
        init.addAttribute( "position", this._createMeshBuffer( position ), 2, Mesh.ComponentType.FLOAT );
        return new Mesh( this._glenv, init );
    }


    private _createMeshBuffer( data: Float32Array ): MeshBuffer
    {
        const buffer = new MeshBuffer( this._glenv, data );
        this._mesh_buffers.push( buffer );
        return buffer;
    }


    /** 各段を 1 つ前の段からぼかす。段 i のガウスは σ_i² − σ_{i−1}² の分だけ足す */
    private _blurMips( id: string ): void
    {
        const n = this._lodPlanes.length;
        for ( let i = 1; i < n; i++ ) {
            const sigma = Math.sqrt( this._sigmas[i] * this._sigmas[i] - this._sigmas[i - 1] * this._sigmas[i - 1] );
            const poleAxis = _axisDirections[( n - i - 1 ) % _axisDirections.length];
            this._blur( i - 1, i, sigma, poleAxis, id );
        }
    }

    /** atlas 1 枚。HDR を描けない環境では RGBA8。ping-pong へコピーするのでコピー元にできるようにする */
    private _createAtlas(): FrameBuffer
    {
        const hdr = this._glenv.supports_hdr_render_target;
        return new FrameBuffer( this._glenv, this._target_width, this._target_height, {
            color_containers: [ {
                type: FrameBuffer.ContainerType.TEXTURE,
                option: {
                    format: hdr ? TextureFormat.Format.RGBA16F : TextureFormat.Format.RGBA8,
                    sampler: SamplerState.LINEAR_CLAMP,
                    copy_src: true,
                },
            } ],
        } );
    }

    /**
     * This is a two-pass Gaussian blur for a cubemap. Normally this is done
     * vertically and horizontally, but this breaks down on a cube. Here we apply
     * the blur latitudinally (around the poles), and then longitudinally (towards
     * the poles) to approximate the orthogonally-separable blur. It is least
     * accurate at the poles, but still does a decent job.
     */
    private _blur( lodIn: number, lodOut: number, sigma: number, poleAxis: Vector3, id:string ) {

        this._halfBlur(
            this._environment_maps[id],
            this._ping_pong_buffer,
            lodIn,
            lodOut,
            sigma,
            true, //latitudinal
            poleAxis );

        this._halfBlur(
            this._ping_pong_buffer,
            this._environment_maps[id],
            lodOut,
            lodOut,
            sigma,
            false, // longitudinal
            poleAxis );
    }

    _halfBlur( targetIn: FrameBuffer, targetOut: FrameBuffer, lodIn: number, lodOut: number, sigmaRadians: number, latitudinal: boolean, poleAxis: Vector3 )
    {
        // Number of standard deviations at which to cut off the discrete approximation.
        const STANDARD_DEVIATIONS = 3;


        const pixels = this._sizeLods[lodIn] - 1;
        const radiansPerPixel = isFinite( sigmaRadians ) ? Math.PI / ( 2 * pixels ) : 2 * Math.PI / ( 2 * MAX_SAMPLES - 1 );
        const sigmaPixels = sigmaRadians / radiansPerPixel;
        const samples = isFinite( sigmaRadians ) ? 1 + Math.floor( STANDARD_DEVIATIONS * sigmaPixels ) : MAX_SAMPLES;

        // ベイクし直すたびに同じ sigma で来るので、2 回目からは出さない
        const log = this._log;
        if ( samples > MAX_SAMPLES && log ) {
            logOnce( this, new MaprayError( LogCode.EXCEEDED_LIMIT,
                `environment map blur sigma ${sigmaRadians} rad needs ${samples} samples; it is clipped to ${MAX_SAMPLES}`,
                { feature: "environment map blur samples" } ), log );
        }

        const gaussian = ( i: number ) => {
            const x = i / sigmaPixels;
            return Math.exp( - x * x / 2 );
        };

        let sum = 0;

        for ( let i = 0; i < MAX_SAMPLES; ++ i ) {

            const weight = gaussian( i );

            if ( i === 0 ) {

                sum += weight;

            } else if ( i < samples ) {

                sum += 2 * weight;

            }

        }

        // 正規化の前の値を float32 の配列へ置くと丸めが 2 回入り、重みが 1 ulp ずれる
        const weights = this._blur_weights;
        for ( let i = 0; i < MAX_SAMPLES; i ++ ) {
            weights[i] = gaussian( i ) / sum;
        }

        const mipInt = this._lod_max - lodIn;
        this._draw( "blur", targetOut, false, this._level_meshes[lodOut], this._levelRect( lodOut ), colorOf( targetIn ), {
            weights, poleAxis, samples, latitudinal: latitudinal ? 1 : 0, dTheta: radiansPerPixel, mipInt,
        } );
    }


    private _createMesh()
    {
        let lod = this._lod_max;

        const totalLods = this._lod_max - LOD_MIN + 1 + EXTRA_LOD_SIGMA.length;

        for ( let i = 0; i < totalLods; i ++ ) {

            const sizeLod = Math.pow( 2, lod );
            this._sizeLods.push( sizeLod );
            let sigma = 1.0 / sizeLod;

            if ( i > this._lod_max - LOD_MIN ) {

                sigma = EXTRA_LOD_SIGMA[i - this._lod_max + LOD_MIN - 1];

            } else if ( i === 0 ) {

                sigma = 0;

            }

            this._sigmas.push( sigma );

            const texelSize = 1.0 / ( sizeLod - 2 );
            const min = - texelSize;
            const max = 1 + texelSize;
            const uv1 = [ min, min, max, min, max, max, min, min, max, max, min, max ];

            const cubeFaces = 6;
            const vertices = 6;
            const positionSize = 3;
            const uvSize = 2;
            const faceIndexSize = 1;

            const position = new Float32Array( positionSize * vertices * cubeFaces );
            const uv = new Float32Array( uvSize * vertices * cubeFaces );
            const faceIndex = new Float32Array( faceIndexSize * vertices * cubeFaces );

            for ( let face = 0; face < cubeFaces; face++ ) {

                const x = ( face % 3 ) * 2 / 3 - 1;
                const y = face > 2 ? 0 : - 1;
                const coordinates = [
                    x, y, 0,
                    x + 2 / 3, y, 0,
                    x + 2 / 3, y + 1, 0,
                    x, y, 0,
                    x + 2 / 3, y + 1, 0,
                    x, y + 1, 0
                ];
                position.set( coordinates, positionSize * vertices * face );
                uv.set( uv1, uvSize * vertices * face );
                const fill = [ face, face, face, face, face, face ];
                faceIndex.set( fill, faceIndexSize * vertices * face );
            }
            const init = new Mesh.Initializer( Mesh.DrawMode.TRIANGLES, vertices * cubeFaces );
            init.addAttribute( "position", this._createMeshBuffer( position ), positionSize, Mesh.ComponentType.FLOAT );
            init.addAttribute( "uv", this._createMeshBuffer( uv ), uvSize, Mesh.ComponentType.FLOAT );
            init.addAttribute( "faceIndex", this._createMeshBuffer( faceIndex ), faceIndexSize, Mesh.ComponentType.FLOAT );
            this._lodPlanes.push( init );

            if ( lod > LOD_MIN ) {
                lod --;
            }
        }
    }
}

/** パス 1 種類の uniform の格納先 */
class PMREMMaterial extends Material {

    constructor( glenv: GLEnv, kind: PMREMPipeline.Kind, config: PMREMPipeline.Config )
    {
        super( glenv );
        this._kind   = kind;
        this._config = config;
    }


    override get draw_uniforms(): UniformBufferFormat | null { return PMREMPipeline.uniformsOf( this._kind ); }


    protected override describePipeline( pass: RenderPass, _render_state: RenderState ): RenderPipeline.Option
    {
        return PMREMPipeline.option( this._kind, this._config, pass );
    }


    private readonly _kind: PMREMPipeline.Kind;

    private readonly _config: PMREMPipeline.Config;

}
registerBuiltinMaterial( PMREMMaterial );

type UniformValues = Parameters<Material["sendUniforms"]>[1];


namespace PMREMGenerator {
    /** atlas の中の矩形 (テクセル座標。行 0 は v = 0 で読まれる行) */
    export interface Rect { x: number, y: number, width: number, height: number }


    /** 入力 equirectangular HDR 画像の幅 (ピクセル、固定) */
    export const IMAGE_WIDTH: number = PMREM_IMAGE_WIDTH;

    /** 入力 equirectangular HDR 画像の高さ (ピクセル、固定) */
    export const IMAGE_HEIGHT: number = 512;

    /** IMAGE_WIDTH から決まる packed cubemap atlas の寸法 (ModelPipeline の `_cubemapDefines` も読む) @internal */
    export const ATLAS: AtlasLayout = atlasOf( IMAGE_WIDTH );

    /** @internal */
    export interface AtlasLayout {
        readonly cube_size: number;
        readonly lod_max: number;
        readonly width: number;
        readonly height: number;
        /** 拡散イラディアンス LUT の配置領域 [ピクセル] (左下座標・幅・高さ、パディング込み) */
        readonly irradiance: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
    }

}

export default PMREMGenerator;

