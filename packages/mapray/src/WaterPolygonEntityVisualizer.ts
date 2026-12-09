import GeoMath, { Vector2, Vector3 } from "./GeoMath";
import Camera from "./Camera";
import Viewer from "./Viewer";
import WaterPainter from "./WaterPainter";
import AltitudeMode from "./AltitudeMode";
import WaterPolygonEntity from "./WaterPolygonEntity";
import NatureUtil from "./NatureUtil";

import GeoPoint from "./GeoPoint";
import type Globe from "./Globe";
import WaterFoamRenderer from "./WaterFoamRenderer";
import WaterFoamMaterial from "./WaterFoamMaterial";
import WaterMaterial from "./WaterMaterial";
import WaterShoreMap from "./WaterShoreMap";
import * as WaterFeatures from "./WaterFeatures";
import { Enum, EnumType } from "./util/type";
import * as WaterProfile from "./WaterProfile";
import { nextWaterQualityStamp } from "./WaterQualityDefault";
import type GpuTexture from "./gpu/GpuTexture";


/** 画面空間反射の既定のステップ数。 */
const DEFAULT_REFLECTION_STEPS = 40;

/**
 * 画面空間反射の既定の二分探索回数 n。
 *
 * 残差 (画面上のレイ長 / (ステップ数·2^n)) が、品質が使う最小のステップ数 20 と
 * 4K の対角レイで、述語の 1 テクセルを下回る最小の n。
 */
const DEFAULT_REFLECTION_REFINE = 8;

/**
 * 見通しの深さの下限 [m]。水面シェーダーはこれで割るので、0 を渡すと水面が NaN で消える。
 * 公開の setter (濁り) からは 0.7 m より浅くならないが、内部の上書き口は素通しなので
 * uniform へ渡す直前で切る。
 */
const MIN_WATER_VISIBILITY_DEPTH = 1e-3;


class WaterPolygonEntityVisualizer {

    /** この Visualizer を設定した水面のうち、シーンにあるもの。 */
    private _entities: WaterPolygonEntity[] = [];

    private _water_painter: WaterPainter;
    /** 登録した水面と、そのメッシュの中心 (GOCS)。 */
    private _water_polygon_centers: Map<WaterPolygonEntity, Vector3>;

    /**
     * 水面全体の中心 (GOCS)。泡のパッチの基準。
     * (0,0,0) は「まだ求まっていない」。
     */
    private _water_polygons_center: Vector3 = GeoMath.createVector3();

    /** 中心を求め直す必要があるか (メッシュが変わった)。 */
    private _center_dirty: boolean = true;

    /** 中心を求めたときのカメラ。動いていなければ求め直さない。 */
    private _center_camera: Camera | null = null;

    /** 水域の種類。生成時に決めたら変えられない (持つバッファが変わる)。 */
    private readonly _usage: WaterPolygonEntityVisualizer.Usage;

    /** 水域の種類が持たない機能。 */
    private readonly _usage_caps: Readonly<WaterFeatures.UsageCaps>;

    /** setQuality で設定した描画品質。設定するまでは undefined。 */
    private _quality?: WaterPolygonEntityVisualizer.Quality;

    /** setQuality を呼んだ順番 (プロファイルの既定と比べて新しい方が効く)。呼ぶまでは 0。 */
    private _quality_stamp: number = 0;

    /** 実際に描いている描画品質 (setQuality かプロファイルの既定)。 */
    private _applied_quality: WaterPolygonEntityVisualizer.Quality = "medium";

    /** 描画品質で止める機能。適用するまでは {@link WaterPolygonEntityVisualizer.Quality.MEDIUM | Quality.MEDIUM}。 */
    private _quality_values: Readonly<WaterFeatures.QualityValues> = WaterFeatures.QUALITY_VALUES.medium;

    /** 実効値。{@link _resolveFeatures} が書く。 */
    private readonly _features: WaterFeatures.Values = WaterFeatures.create();

    /** 水面シェーダーの組み分け。品質と水域の種類だけで決まる。 */
    private _shader_variant: WaterFeatures.ShaderVariant;

    /**
     * 画面空間反射のレイマーチのステップ数の上限。
     *
     * 水面シェーダーがこの値で clamp するので、これを超えて渡しても切り捨てられる。
     * 上限を 3 箇所 (シェーダー・この setter・UI) に手で書くとずれるため、ここを唯一の
     * 出どころにする。
     */
    static readonly REFLECTION_STEPS_MAX = WaterFeatures.REFLECTION_STEPS_MAX;

    /** 画面空間反射の二分探索回数の上限。@see {@link WaterPolygonEntityVisualizer.REFLECTION_STEPS_MAX} */
    static readonly REFLECTION_REFINE_MAX = 10;

    private _reflection_steps: number = DEFAULT_REFLECTION_STEPS;

    private _reflection_refine: number = DEFAULT_REFLECTION_REFINE;

    /** 汀線マップの可視化モード。シェーダーへは整数で渡すので、列挙はここが持つ。 */
    private _debug_view: WaterPolygonEntityVisualizer.DebugView = WaterPolygonEntityVisualizer.DebugView.NONE;
    private _filtered_fresnel = true;


    /**
     * @param options  生成オプション
     */
    constructor( options?: WaterPolygonEntityVisualizer.Option )
    {
        this._usage = options?.usage ?? WaterPolygonEntityVisualizer.Usage.SHORE;
        this._usage_caps = WaterFeatures.USAGE_CAPS[this._usage];
        this._shader_variant = WaterFeatures.shaderVariant( this._quality_values, this._usage_caps );

        this._water_painter = new WaterPainter();

        if ( options?.preset !== undefined ) {
            this.applyPreset( options.preset );
        }

        // 汀線マップに書き込む値なので、読み込み前のここで入れる。setter でも
        // 変えられるが、水面を読み込んだ後だと作り直しが 1 回増える。
        if ( options?.seabed !== undefined ) {
            this._seabed = options.seabed;
        }
        if ( options?.seabed_slope !== undefined ) {
            this.setSeabedSlope( options.seabed_slope );
        }

        this._water_polygon_centers = new Map();

        // 書き込み先のテクスチャの大きさは水域の種類でも変わる (外洋の泡マップ)。確保は初めて作るときなので、
        // ここで決めておけば取り直しは起きない。
        this._syncPasses();
    }


    /** 水域の種類。 */
    get usage(): WaterPolygonEntityVisualizer.Usage { return this._usage; }


    /**
     * 描き終えた不透明シーンのコピーを読むか。
     *
     * 読むのは画面空間反射と、実 DEM の海底で水の厚みを測るときだけ。読まないフレームに
     * コピーを取ると、全画面の色と深度のコピー (マルチサンプルなら解決) が無駄になる。
     *
     * @internal
     */
    needsSceneSnapshot(): boolean
    {
        return this._resolveFeatures().reflection_steps > 0
            || this._seabed === WaterPolygonEntityVisualizer.Seabed.REAL;
    }


    /**
     * @internal
     */
    getMaterial( viewer: Viewer ): WaterMaterial
    {
        return this._water_painter.getMaterial( viewer, this._shader_variant );
    }


    /**
     * 実効値を求め直して返す。
     *
     * 設定された値は painter が持ち、品質と水域の種類はここで掛ける。値を書き戻さないので、
     * getter は設定された値を返す。
     */
    private _resolveFeatures(): WaterFeatures.Values
    {
        return WaterFeatures.resolve( this._water_painter.getDebugParameters().water_parameter,
                                      this._reflection_steps, this._quality_values,
                                      this._usage_caps, this._features );
    }


    /**
     * 実効値を求め直し、止まった追加パスの書き込み先を手放す。
     *
     * 実効値を動かす setter と品質から呼ぶ。追加パスはシーン描画より前に走るので、
     * 次のフレームの描画を待つと、切り替えた直後に前の設定のまま 1 回作ってしまう。
     */
    private _syncPasses(): void
    {
        this._applyPassStates( this._resolveFeatures() );
    }


    private _applyPassStates( f: Readonly<WaterFeatures.Values> ): void
    {
        const foam_renderer = this._water_painter.getFoamRenderer();
        if ( foam_renderer ) {
            foam_renderer.setExtraTextureSize( f.foam_size, f.foam_size );
            foam_renderer.setBakeRateHz( f.foam_rate_hz );
            if ( !f.foam_pass ) {
                foam_renderer.releaseTargets();
            }
        }
    }


    /**
     * 実効値。品質と水域の種類を掛けたあとの、実際にシェーダーと追加パスへ渡る値。
     *
     * 返すのは内部の器なので、読んだ値は状態を変える前にコピーしておくこと。
     *
     * @internal
     */
    getResolvedFeatures(): Readonly<WaterFeatures.Values>
    {
        return this._resolveFeatures();
    }


    /**
     * フレームの最初の呼び出しで実効値を求め、汀線マップの作り直しを進める。
     *
     * setPrimitiveProperties はエンティティごと・ステージごと (pick も) に呼ばれる。
     * 同じ同期処理 (= 同じフレームの描画) の中では 1 回で済ませ、旗はマイクロタスクで
     * 戻す。汀線マップの確認間隔と作る予算もフレーム単位で守りたいので、ここに乗せる。
     */
    private _beginFrame( viewer: Viewer ): Readonly<WaterFeatures.Values>
    {
        if ( this._frame_open ) {
            return this._features;
        }
        this._frame_open = true;
        ++this._frame_seq;
        queueMicrotask( this._end_frame );

        this._followProfileQuality( viewer );

        const f = this._resolveFeatures();
        // setter を通らない変更 (内部の上書き口) で止まったパスも、ここで拾って手放す。
        this._applyPassStates( f );
        if ( f.shore_map ) {
            this._updateShoreMaps( viewer );
        }
        else {
            // 作る予定が残ると {@link getPendingBakes} が 0 にならない。
            this._shore_maps_dirty = false;
        }
        return f;
    }


    private _frame_open: boolean = false;

    /** {@link _beginFrame} が開いたフレームの通し番号。 */
    private _frame_seq: number = 0;

    /** 水面をシーンへ描いた最後のフレーム ({@link _frame_seq})。画面外と pick では更新しない。 */
    private _scene_drawn_seq: number = -Infinity;

    /** このフレームで追加パスの設定を積んだか。 */
    private _bakes_pushed: boolean = false;

    private readonly _end_frame = (): void => {
        this._frame_open   = false;
        this._bakes_pushed = false;
    };

    /** 描画の時に追加パスの設定を積む口。プリミティブのプロパティへ渡す。確保は 1 回。 */
    private readonly _on_scene_draw = ( viewer: Viewer ): void => {
        this._scene_drawn_seq = this._frame_seq;
        this._pushBakeSetups( viewer );
    };


    /**
     * 前のフレームで水面をシーンへ描いたか。
     *
     * 汀線マップは描いている水域から作る。見えていない水域まで作ると、起動直後に全水域の
     * 計算が集中し、見ている水域の汀線もその分だけ遅れる。
     */
    private _drawnRecently(): boolean
    {
        return this._scene_drawn_seq >= this._frame_seq - 1;
    }


    /**
     * @internal
     */
    setPrimitiveProperties( viewer: Viewer, props: object,
                            entity?: WaterPolygonEntity ): boolean
    {
        const p = props as WaterMaterial.WaterMaterialProperty;
        const painter = this._water_painter;
        const f = this._beginFrame( viewer );

        p.u_use_ssr    = f.reflection_steps > 0;
        p.u_ssr_steps  = f.reflection_steps;
        p.u_ssr_refine = this._reflection_refine;

        p.u_sun_specular          = painter.getSunSpecular();
        p.u_sun_specular_strength = painter.getSunSpecularStrength();
        p.u_reflection_scale = painter.getReflectionScale();

        p.wave_length                 = painter.getWaveLength();
        p.wave_direction_angle_degree = painter.getWaveDirectionAngleDegree();
        p.u_wave_height               = painter.getWaveHeight();
        p.u_wave_cycle_sec            = painter.getWaveCycleSec();
        p.u_current                   = painter.getCurrentVector( this._current_vec );
        p.u_wave_speed                = painter.getWaveSpeed();
        p.u_wave_normal_rotation_angle_degree = painter.getWaveNormalRotationAngleDegree();
        p.u_wave_partial_delta_angle_degree   = painter.getWavePartialDeltaAngleDegree();
        p.u_wave_sharpness            = painter.getWaveSharpness();
        p.u_wave_steepness            = painter.getWaveSteepness();
        p.u_wave_count                = f.wave_count;
        p.u_wave_self_disp            = f.wave_self_disp;

        p.u_water_sigma_a_r = painter.getWaterSigmaAR();
        p.u_water_sigma_a_g = painter.getWaterSigmaAG();
        p.u_water_sigma_a_b = painter.getWaterSigmaAB();
        p.u_water_sigma_s_r = painter.getWaterSigmaSR();
        p.u_water_sigma_s_g = painter.getWaterSigmaSG();
        p.u_water_sigma_s_b = painter.getWaterSigmaSB();
        p.u_water_sigma_bb_r = painter.getWaterSigmaBbR();
        p.u_water_sigma_bb_g = painter.getWaterSigmaBbG();
        p.u_water_sigma_bb_b = painter.getWaterSigmaBbB();
        p.u_water_phase_g   = painter.getWaterPhaseG();
        p.u_water_visibility_depth =
            Math.max( painter.getWaterVisibilityDepth(), MIN_WATER_VISIBILITY_DEPTH );
        p.u_seabed_sand_r      = painter.getSeabedSandR();
        p.u_seabed_sand_g      = painter.getSeabedSandG();
        p.u_seabed_sand_b      = painter.getSeabedSandB();
        p.u_seabed_rock_r      = painter.getSeabedRockR();
        p.u_seabed_rock_g      = painter.getSeabedRockG();
        p.u_seabed_rock_b      = painter.getSeabedRockB();
        p.u_water_diffuse_min  = painter.getWaterDiffuseMin();
        // 混合はセル単位の判定を汀線マップに書き込んであるので、その値を読む。
        // シーンのコピーの深度を使うと、海面付近の DEM を信じないという設定の意味が消える。
        p.u_seabed_real        = this._seabed === WaterPolygonEntityVisualizer.Seabed.REAL;

        p.u_water_refraction = f.water_refraction;
        p.u_water_caustics   = f.water_caustics;

        p.u_foam_strength    = f.foam_strength;
        p.u_foam_break_ratio = painter.getFoamBreakRatio();
        p.u_foam_slope       = painter.getFoamSlope();
        p.u_foam_crest       = painter.getFoamCrest();
        p.u_foam_shore       = f.foam_shore;
        p.u_foam_albedo      = painter.getFoamAlbedo();
        p.u_foam_group       = painter.getFoamGroup();
        p.u_shore_waves      = f.shore_waves;
        p.u_debug_view       = painter.getDebugView();
        p.u_filtered_fresnel = this._filtered_fresnel;

        // 汀線マップ。ポリゴンごとに作ってあるので、描いているエンティティのものを使う。
        const shore_map = ( entity && f.shore_map ) ? ( this._shore_maps.get( entity ) ?? null ) : null;
        if ( shore_map ) {
            const shore_tex = painter.getShoreTextures( viewer.glenv, shore_map );
            if ( !shore_tex && !shore_map.data_released ) {
                // まだできていないので作る。
                this._shore_maps_dirty = true;
            }
            // 解放済みなら作り直さない ({@link WaterShoreMap.data_released})。作り直しが
            // 続くと waitForIdle() が解決しなくなる。
            p.shore = this._shoreProperty( entity!, shore_map, shore_tex );
        }
        else {
            p.shore = undefined;
        }

        // 泡の履歴。シーン描画より前の追加パスなので、描画時 ({@link _pushBakeSetups})
        // に積んだ設定は次のフレームで計算される (秒の時定数で動く泡には見えない遅れ)。
        // 時定数が 0 なら履歴を持たず、水面シェーダーのその場の判定だけで泡を出す。
        const foam_renderer = painter.getFoamRenderer();
        p.foam = ( foam_renderer && f.foam_pass )
            ? WaterPolygonEntityVisualizer._fillBakeProperty(
                this._foam_prop, foam_renderer, foam_renderer.getFoamTexture( viewer.glenv ) )
            : undefined;

        p.on_scene_draw = this._on_scene_draw;

        return true;
    }


    /**
     * 追加パスが作ったマップを水面シェーダーへ渡す器に詰める。
     *
     * 値は Visualizer 単位なので、全エンティティの props が同じ器を指してよい。
     */
    private static _fillBakeProperty( dst: WaterPolygonEntityVisualizer.BakeProperty,
                                      renderer: WaterFoamRenderer,
                                      texture: GpuTexture | null ): WaterPolygonEntityVisualizer.BakeProperty
    {
        dst.texture      = texture;
        dst.patch_origin = renderer.patch_origin;
        dst.patch_size   = renderer.patch_size;
        dst.align_origin = renderer.align_origin;
        return dst;
    }


    private readonly _foam_prop: WaterPolygonEntityVisualizer.BakeProperty =
        { texture: null, patch_origin: GeoMath.createVector2(), patch_size: 0, align_origin: null };


    /**
     * 汀線マップを水面シェーダーへ渡す器。エンティティごとに持つ。
     *
     * props は参照を持つだけなので、使い回すと最後に詰めたエンティティのマップが
     * 全エンティティに入る。
     */
    private _shoreProperty( entity: WaterPolygonEntity, map: WaterShoreMap,
                            textures: WaterShoreMap.Textures | null ): WaterPolygonEntityVisualizer.ShoreProperty
    {
        let prop = this._shore_prop_cache.get( entity );
        if ( !prop ) {
            prop = {
                textures,
                origin_gocs:    map.origin_gocs,
                east_gocs:      map.east_gocs,
                north_gocs:     map.north_gocs,
                extent:         map.extent,
                max_shore_dist: map.max_shore_dist,
                depth_scale:    map.depth_scale,
                deff_scale:     map.deff_scale,
                wave_dir_2d:    GeoMath.createVector2(),
            };
            this._shore_prop_cache.set( entity, prop );
        }
        prop.textures       = textures;
        prop.origin_gocs    = map.origin_gocs;
        prop.east_gocs      = map.east_gocs;
        prop.north_gocs     = map.north_gocs;
        prop.extent         = map.extent;
        prop.max_shore_dist = map.max_shore_dist;
        prop.depth_scale    = map.depth_scale;
        prop.deff_scale     = map.deff_scale;
        this._shoreWaveDir2D( map, prop.wave_dir_2d );
        return prop;
    }


    private _shore_prop_cache: Map<WaterPolygonEntity, WaterPolygonEntityVisualizer.ShoreProperty> = new Map();


    /**
     * まだ作っている途中の汀線マップの数。
     *
     * 作り直しはフレームに分けて進むので、DEM の通信が終わった時点ではまだ絵が
     * 変わり続けている。{@link Viewer.load_status} がこれを数え、
     * {@link Viewer.waitForIdle} が落ち着くまで待つ。
     *
     * @internal
     */
    getPendingBakes(): number
    {
        if ( !this._resolveFeatures().shore_map ) {
            return 0;               // 汀線マップを持たないので焼くものが無い
        }
        if ( !this._drawnRecently() ) {
            return 0;               // 見えていない水域は焼かないので、待ちも報告しない
        }
        if ( this._shore_job !== null ) {
            return 1;
        }
        // 作り直しと DEM の待ちは描画中にしか進まない (_updateShoreMaps の呼び出し元は
        // setPrimitiveProperties)。作れる水面が無いまま旗を立てておくと
        // Viewer.waitForIdle が永久に解けない。
        return ( ( this._shore_maps_dirty || this._shore_dem_wait ) && this._hasBakeableEntity() ) ? 1 : 0;
    }


    /** 汀線マップを作れる水面があるか。境界リングを持ち、かつ描かれるもの。 */
    private _hasBakeableEntity(): boolean
    {
        for ( const entity of this._water_polygon_centers.keys() ) {
            if ( !entity.visibility ) {
                continue;
            }
            for ( const boundary of entity.boundaries ) {
                if ( boundary.points && boundary.points.length >= 9 ) {
                    return true;
                }
            }
        }
        return false;
    }


    destroy()
    {
        this._entities = [];
        this._releaseRenderResources();
        this._water_painter.dispose();
    }


    /**
     * 追加レンダラーの登録と、作ったものを手放す。
     *
     * 外し忘れると、Visualizer を捨てた後も Viewer が毎フレーム走らせ続ける。
     * このとき extra_texture_cache は破棄済みなので renderPrepare が新しい FBO を
     * 確保し直し、誰も解放しないものが増える。
     */
    private _releaseRenderResources(): void
    {
        for ( const entity of this._water_polygon_centers.keys() ) {
            const scene = entity.scene;
            if ( !scene ) continue;
            const foam_renderer = this._water_painter.getFoamRenderer();
            if ( foam_renderer ) scene.removeExtraRenderer( foam_renderer );
        }
        this._water_polygon_centers.clear();
        this._shore_maps_dirty = false;

        this._abortShoreBake();
        this._water_painter.flushReleasedShoreTextures();
        for ( const map of this._shore_maps.values() ) {
            this._water_painter.releaseShoreTexture( map );
        }
        this._shore_maps.clear();
        this._shore_prop_cache.clear();
    }


    /**
     * 1 つのエンティティが持つ汀線マップと向きのキャッシュを手放す。
     */
    private _releaseShoreMapOf( water_polygon_entity: WaterPolygonEntity ): void
    {
        const map = this._shore_maps.get( water_polygon_entity );
        if ( map ) {
            this._water_painter.releaseShoreTexture( map );
            this._shore_maps.delete( water_polygon_entity );
        }
        this._shore_prop_cache.delete( water_polygon_entity );
    }


    /**
     * 作っている途中の仕事を捨てる。
     *
     * 仕事は対象のエンティティを握っているので、外されたエンティティが残ると
     * 完了処理が破棄済みのものを _shore_maps へ入れ直す。できたぶんは手放す。
     */
    private _abortShoreJob(): void
    {
        const job = this._shore_job;
        if ( job === null ) {
            return;
        }
        for ( const map of job.maps.values() ) {
            this._water_painter.releaseShoreTexture( map );
        }
        this._shore_job = null;
    }


    /**
     * 作っている途中の仕事と DEM の待ちを捨て、保持していたタイルを手放す。
     */
    private _abortShoreBake(): void
    {
        this._abortShoreJob();
        this._shore_dem_wait = false;
        this._shore_dem_rounds = 0;
        this._shore_dem?.clear();
    }


    /**
     * 基準波長 (m)。読み取りのみ。
     *
     * 風速 ({@link setWindSpeed})・吹送距離 ({@link setWindFetch})・流れ ({@link setCurrentSpeed})
     * から導く。水に対する風速 U と吹送距離 F から JONSWAP の成長則で波齢 c_p/U を決め、
     * その波齢のピーク波長 2π (c_p/U)² U² / g を取る。波齢の上限は完全発達の約 1.29。
     * 直接設定する口は無い。波を長くするには吹送距離を延ばすか風を強める。
     */
    get wave_length(): number { return this._water_painter.getWaveLength(); }


    /**
     * 有義波高を線形和の振幅に写した値 (m)。読み取りのみ。
     *
     * {@link wave_length} と水に対する風速から、発達途上の海の有義波高を求め、
     * {@link setWaveHeightScale} の倍率を掛けた値。風が弱すぎる (0.5 m/s 未満) と 0。
     */
    get wave_height(): number { return this._water_painter.getWaveHeight(); }


    /**
     * 風が吹いていく向き (= 風で立つ波が進む向き) を設定する。
     *
     * 気象でいう風向 (風が吹いてくる向き) とは 180 度逆なので注意する。北風 (北から吹く風) は
     * 南へ吹いていくので 270。流れがあるときは、波の向きは水に対する風 (風 − 流れ) の向きになる
     * ({@link wave_direction_angle_degree})。
     *
     * @param value  向き (Degrees)。地図の東を 0、北を 90 とする反時計回り (MLOCS)。
     *               非有限値は無視する
     *
     * @defaultValue `195.65`
     */
    setWindAngleDegree( value: number )
    {
        if ( !Number.isFinite( value ) ) return;
        this._water_painter.setWindAngleDegree( value );
        this._syncPasses();
    }


    /** 風が吹いていく向き (Degrees、東 0、北 90)。 */
    get wind_angle_degree(): number { return this._water_painter.getWindAngleDegree(); }


    /**
     * 波が進む向き (Degrees、東 0、北 90、[0, 360))。読み取りのみ。
     *
     * 水に対する風 (風のベクトル − 流れのベクトル) の向き。流れが無ければ {@link wind_angle_degree} と同じ。
     */
    get wave_direction_angle_degree(): number { return this._water_painter.getWaveDirectionAngleDegree(); }


    /**
     * 岸で砕ける波の倍率。岸に打ち寄せる波の振れ幅と、砕けて汀線に溜まる泡の量に掛ける。
     *
     * 打ち寄せる波は、汀線マップの岸までの距離と向きから、峰が汀線に平行で岸へ向かう波を作る。
     * 泡は、水深 h に対して波の振れ幅 H が H/h > 1.79 となる峰で生まれる。1.79 は孤立波の
     * 砕波条件 H > 0.78h (McCowan 1894) を、汀線マップの水深と振れ幅の尺度に合わせて目視で決めた比。
     * どちらも物理的な判定で場所が決まり、この倍率は強さだけを変える。
     * 水深で砕ける波なので風の白波 ({@link setWhitecapScale}) とは独立で、風が弱く白波が無くても出る。
     *
     * 汀線は水面ポリゴンの境界リングと、DEM から削り出した陸のきわの両方から取る。
     * 描画品質 {@link WaterPolygonEntityVisualizer.Quality.MINIMAL | Quality.MINIMAL} / {@link WaterPolygonEntityVisualizer.Quality.LOW | Quality.LOW} と水域の種類 {@link WaterPolygonEntityVisualizer.Usage.OFFSHORE | Usage.OFFSHORE} では描かない
     * (設定した値は残り、品質を上げると反映される)。
     *
     * @param value  倍率 [0, 1]。0 で打ち寄せる波も泡も無し。範囲外は切り詰め、非有限値は無視する
     *
     * @defaultValue `0.3`
     */
    setShoreBreakScale( value: number )
    {
        this._water_painter.setShoreBreakScale(
            WaterPolygonEntityVisualizer._clamp( value, 0.0, 1.0, this.shore_break_scale ) );
        this._syncPasses();
    }

    /** 岸で砕ける波の倍率 [0, 1]。設定した値 (品質・水域の種類は掛からない)。 */
    get shore_break_scale(): number { return this._water_painter.getShoreBreakScale(); }


    /**
     * 海底の求め方。既定 {@link WaterPolygonEntityVisualizer.Seabed.VIRTUAL | Seabed.VIRTUAL}。
     *
     * 打ち寄せ波の波長と砕波の判定は水深で決まる。その水深をどこから取るかを
     * 選ぶ。汀線マップに書き込むので、変えると作り直しが走る。
     *
     * - {@link WaterPolygonEntityVisualizer.Seabed.REAL | Seabed.REAL} DEM を海底として使う。内陸の湖・ダム・河川向け。
     * - {@link WaterPolygonEntityVisualizer.Seabed.VIRTUAL | Seabed.VIRTUAL} 岸からの距離に一定勾配を掛ける。外洋向け。
     * - {@link WaterPolygonEntityVisualizer.Seabed.MIXED | Seabed.MIXED} 標高が海面付近のセルだけ仮想にし、残りは DEM。
     *
     * 自動判定にしないのは、海の DEM が海底を 0m にクランプしているため。
     * 実 DEM を素直に信じると水深が水面高ぶんにしかならず仮想より悪くなる。
     * 海か内陸かはアプリが知っている。
     */
    setSeabed( value: WaterPolygonEntityVisualizer.Seabed )
    {
        if ( this._seabed === value ) {
            return;
        }
        this._seabed = value;
        this._shore_maps_dirty = true;
    }


    /** 海底の求め方。 */
    get seabed(): WaterPolygonEntityVisualizer.Seabed { return this._seabed; }


    /**
     * 仮想海底の勾配を設定する。
     *
     * {@link WaterPolygonEntityVisualizer.Seabed.VIRTUAL | Seabed.VIRTUAL} と、{@link WaterPolygonEntityVisualizer.Seabed.MIXED | Seabed.MIXED} が仮想へ回したセルで、
     * 岸からの距離にこの値を掛けて水深とする。砂浜で 2% 前後。汀線マップに
     * 書き込むので、変えると作り直しが走る。
     *
     * @param value  勾配 (水平距離に対する深さの比)。0 より大きい値。それ以外と非有限値は無視する
     *
     * @defaultValue `0.02`
     */
    setSeabedSlope( value: number )
    {
        if ( !Number.isFinite( value ) || value <= 0.0 ) return;
        if ( this._water_painter.getFoamBedSlope() === value ) return;
        this._water_painter.setFoamBedSlope( value );
        this._shore_maps_dirty = true;
    }


    /** 仮想海底の勾配 (水平距離に対する深さの比)。0 より大きい。 */
    get seabed_slope(): number { return this._water_painter.getFoamBedSlope(); }


    /**
     * 水底の透けの倍率。水中から戻る光のうち、水底で反射して戻る分に掛ける。
     *
     * 水底がどれだけ見えるかは物理で決まる。水柱の往復の透過率 exp(−(σa + b_b) L_光 − σt L_視線)
     * (σ は {@link setWaterTurbidity} が決める吸収・散乱係数、L は屈折した光路長) と、
     * 水面のフレネル透過率である。この倍率はその結果に掛ける。0 で水底を描かず、
     * 水柱の散乱光だけの不透明な水面になる (水柱を深水まで飽和させる)。
     *
     * 描画品質 {@link WaterPolygonEntityVisualizer.Quality.MINIMAL | Quality.MINIMAL} / {@link WaterPolygonEntityVisualizer.Quality.LOW | Quality.LOW} では描かない (設定した値は残る)。
     * 半透明の地表を HDR で描くフレームでは、透かす水底のコピーが無いので反映されない。
     *
     * @param value  倍率 [0, 1]。範囲外は切り詰め、非有限値は無視する
     *
     * @defaultValue `0.76`
     */
    setRefractionScale( value: number )
    {
        this._water_painter.setRefractionScale(
            WaterPolygonEntityVisualizer._clamp( value, 0.0, 1.0, this.refraction_scale ) );
    }

    /** 水底の透けの倍率 [0, 1]。設定した値 (品質は掛からない)。 */
    get refraction_scale(): number { return this._water_painter.getRefractionScale(); }

    /**
     * 集光 (コースティクス) の倍率。水底に届く直達光の明暗に掛ける。
     *
     * 波の峰がレンズになって水底に光を集める。画素ごとに水面の曲率 (高さの 2 階微分 ∇²h) と
     * 水深 d から集光の利得 G = max(1 + c·d·∇²h, 0) を求め、水底の直達光を
     * E_直達 × (1 + 倍率 × (G − 1)) にする。倍率 1 が物理的に正しい倍率、0 で集光なし。
     * 利得の空間平均は 1 なので、倍率を変えても水底の平均の明るさは変わらない。
     *
     * 水底が透けて見えないと効かないので、{@link setRefractionScale} が 0 の間は描かない。
     * 描画品質 {@link WaterPolygonEntityVisualizer.Quality.HIGH | Quality.HIGH} 以外と水域の種類 {@link WaterPolygonEntityVisualizer.Usage.OFFSHORE | Usage.OFFSHORE} でも描かない (設定した値は残る)。
     *
     * @param value  倍率 [0, 2]。範囲外は切り詰め、非有限値は無視する
     *
     * @defaultValue `0.4`
     */
    setCausticsScale( value: number )
    {
        this._water_painter.setCausticsScale(
            WaterPolygonEntityVisualizer._clamp( value, 0.0, 2.0, this.caustics_scale ) );
    }

    /** 集光の倍率 [0, 2]。設定した値 (品質・水域の種類は掛からない)。 */
    get caustics_scale(): number { return this._water_painter.getCausticsScale(); }

    /**
     * 反射の倍率。水面が空や周りを映す割合 (フレネル反射率 F) に掛ける。
     *
     * 水面の色は mix(水中から戻る光, 映り込み, F) で、F は Schlick の近似
     * F = F0 + (1 − F0)(1 − cosθ)⁵ (F0 = 0.02、θ は視線と波の法線のなす角)。倍率は F に掛け、
     * 1 を超えた分は切る。合成比が変わるだけなので、水面全体が明るくなることは無い。
     * 太陽と月の照り返しは別 ({@link setSpecularScale})。
     *
     * @param value  倍率 [0, 4]。範囲外は切り詰め、非有限値は無視する
     *
     * @defaultValue `1`
     */
    setReflectionScale( value: number )
    {
        this._water_painter.setReflectionScale(
            WaterPolygonEntityVisualizer._clamp( value, 0.0, 4.0, this.reflection_scale ) );
    }

    /** 反射の倍率 [0, 4]。 */
    get reflection_scale(): number { return this._water_painter.getReflectionScale(); }

    /**
     * 太陽と月の照り返し (鏡面のギラつき) の倍率。1 が物理的に正しい倍率。
     *
     * 照り返しは GGX の鏡面反射に太陽・月の照度を掛けたもの。物理的に正しい値では輝度が表示域を
     * 数桁超え、水面が白い面になってブルームで水際の地表まで滲むので、既定は 0.1 に抑えている。
     *
     * @param value  倍率 [0, 2]。範囲外は切り詰め、非有限値は無視する
     *
     * @defaultValue `0.1`
     */
    setSpecularScale( value: number )
    {
        this._water_painter.setSpecularScale(
            WaterPolygonEntityVisualizer._clamp( value, 0.0, 2.0, this.specular_scale ) );
    }

    /** 照り返しの倍率 [0, 2]。 */
    get specular_scale(): number { return this._water_painter.getSpecularScale(); }

    /**
     * 水底の砂の反射率。
     *
     * 手続き的な水底を、この砂と礫の 2 色でノイズと水深から混ぜる。照度は含まない。
     *
     * @param color  線形 (sRGB ではない) の反射率 `[ r, g, b ]`。各成分 [0, 1]。
     *               範囲外は切り詰め、非有限値の成分は無視する
     *
     * @throws Error  要素が 3 つに満たない場合
     */
    setSeabedSandColor( color: Vector3 )
    {
        const painter = this._water_painter;
        const c = WaterPolygonEntityVisualizer._clampColor(
            color, this.getSeabedSandColor( this._color_tmp ), "setSeabedSandColor" );
        painter.setSeabedSandR( c[0] );
        painter.setSeabedSandG( c[1] );
        painter.setSeabedSandB( c[2] );
    }

    /**
     * 水底の砂の反射率。
     *
     * @param dst  書き込み先
     *
     * @return  dst。線形の反射率 `[ r, g, b ]`、各成分 [0, 1]
     *
     * @see {@link setSeabedSandColor}
     */
    getSeabedSandColor( dst: Vector3 ): Vector3
    {
        const painter = this._water_painter;
        dst[0] = painter.getSeabedSandR();
        dst[1] = painter.getSeabedSandG();
        dst[2] = painter.getSeabedSandB();
        return dst;
    }

    /**
     * 水底の礫の反射率。
     *
     * @param color  線形 (sRGB ではない) の反射率 `[ r, g, b ]`。各成分 [0, 1]。
     *               範囲外は切り詰め、非有限値の成分は無視する
     *
     * @throws Error  要素が 3 つに満たない場合
     *
     * @see {@link setSeabedSandColor}
     */
    setSeabedRockColor( color: Vector3 )
    {
        const painter = this._water_painter;
        const c = WaterPolygonEntityVisualizer._clampColor(
            color, this.getSeabedRockColor( this._color_tmp ), "setSeabedRockColor" );
        painter.setSeabedRockR( c[0] );
        painter.setSeabedRockG( c[1] );
        painter.setSeabedRockB( c[2] );
    }

    /**
     * 水底の礫の反射率。
     *
     * @param dst  書き込み先
     *
     * @return  dst。線形の反射率 `[ r, g, b ]`、各成分 [0, 1]
     *
     * @see {@link setSeabedRockColor}
     */
    getSeabedRockColor( dst: Vector3 ): Vector3
    {
        const painter = this._water_painter;
        dst[0] = painter.getSeabedRockR();
        dst[1] = painter.getSeabedRockG();
        dst[2] = painter.getSeabedRockB();
        return dst;
    }

    private readonly _color_tmp: Vector3 = GeoMath.createVector3();

    /**
     * 波高の倍率。風から導いた波高に掛ける。
     *
     * 波高そのものは物理で決まる ({@link wave_height})。地図の縮尺で波を強調したいときや、
     * 穏やかに見せたいときに使う。波長・位相速度・白波の量は変わらない。
     *
     * @param value  倍率 [0, 4]。範囲外は切り詰め、非有限値は無視する
     *
     * @defaultValue `1`
     */
    setWaveHeightScale( value: number )
    {
        this._water_painter.setWaveHeightScale(
            WaterPolygonEntityVisualizer._clamp( value, 0.0, 4.0, this.wave_height_scale ) );
    }

    /** 波高の倍率 [0, 4]。 */
    get wave_height_scale(): number { return this._water_painter.getWaveHeightScale(); }


    /**
     * 沖の白波の倍率。風から導いた白波の量に掛ける。岸で砕ける波の泡 ({@link setShoreBreakScale}) には効かない。
     *
     * 白波の量は、水に対する風速から海面の白波被覆率 (Monahan & O'Muircheartaigh 1980) を求め、
     * 既定の水面に合わせて較正し 1 で頭打ちにしたもの。この倍率はその結果に掛ける ({@link whitecap_strength})。
     * 描画品質 {@link WaterPolygonEntityVisualizer.Quality.MINIMAL | Quality.MINIMAL} では描かない (設定した値は残る)。
     *
     * @param value  倍率 [0, 10]。0 で白波なし。範囲外は切り詰め、非有限値は無視する
     *
     * @defaultValue `1`
     */
    setWhitecapScale( value: number )
    {
        this._water_painter.setWhitecapScale(
            WaterPolygonEntityVisualizer._clamp( value, 0.0, 10.0, this.whitecap_scale ) );
        this._syncPasses();
    }

    /** 沖の白波の倍率 [0, 10]。 */
    get whitecap_scale(): number { return this._water_painter.getWhitecapScale(); }

    /** 沖の白波の量 (実効値)。読み取りのみ。導出した量 × {@link setWhitecapScale} の倍率。 */
    get whitecap_strength(): number { return this._water_painter.getFoamStrength(); }


    /**
     * 砕けた泡が消えるまでの時間の倍率。
     *
     * 泡の面積は時定数 τ で exp(−t/τ) のように減る。τ = 3.1 s × 倍率。3.1 s は外洋の観測で
     * 白波の泡が消える時間 1.4〜4.8 s (Callaghan, Deane, Stokes 2012) の中央。
     * 0 で泡の履歴を持たず、その場の砕波条件だけで泡を出す。0 より大きいと泡を移流・減衰させる
     * 追加パスが 1 本走り、砕けた跡が水面に残る。
     * 描画品質 {@link WaterPolygonEntityVisualizer.Quality.MINIMAL | Quality.MINIMAL} / {@link WaterPolygonEntityVisualizer.Quality.LOW | Quality.LOW} では履歴を持たない (設定した値は残る)。
     *
     * @param value  倍率 [0, 10]。範囲外は切り詰め、非有限値は無視する
     *
     * @defaultValue `6.0 / 3.1` (時定数 6 秒)
     */
    setFoamLifeScale( value: number )
    {
        this._water_painter.setFoamLifeScale(
            WaterPolygonEntityVisualizer._clamp( value, 0.0, 10.0, this.foam_life_scale ) );
        this._syncPasses();
    }

    /** 泡が消えるまでの時間の倍率 [0, 10]。 */
    get foam_life_scale(): number { return this._water_painter.getFoamLifeScale(); }

    /** 泡が消えるまでの時定数 (秒、実効値)。読み取りのみ。3.1 s × {@link setFoamLifeScale} の倍率。 */
    get foam_life(): number { return this._water_painter.getFoamLife(); }

    /**
     * 風速を設定する。波長・波高・位相速度・白波の量はこれと吹送距離と流れから決まる。
     *
     * 波を育てるのは水に対する風 (風のベクトル − 流れのベクトル) で、その大きさ U で
     * 波が育つ ({@link wave_length}、{@link wave_height}、{@link whitecap_strength})。
     * 0.5 m/s 未満では波高と白波が 0 になる (波長は 0.5 m/s の値を保つ)。
     *
     * @param value  海面から 10m の高さの風速 (m/s)。気象の予報値や観測値をそのまま渡せる。
     *               0 以上。負は 0 に切り詰め、非有限値は無視する
     *
     * @defaultValue `16.9` (既定の水面、波長約 6 m・波高約 0.65 m に当たる風)
     */
    setWindSpeed( value: number )
    {
        this._water_painter.setWindSpeed(
            WaterPolygonEntityVisualizer._clamp( value, 0.0, Infinity, this.wind_speed ) );
        this._syncPasses();
    }

    /** 海面から 10m の風速 (m/s)。0 以上。 */
    get wind_speed(): number { return this._water_painter.getWindSpeed(); }

    /**
     * 吹送距離を設定する。風上の岸からこの水面までの距離で、波がどこまで育つかを決める。
     *
     * 同じ風でも海と湖と川で波がまるで違うのは、この距離が違うため。距離が短いほど波は若く、
     * 短く、急峻になる。十分に長いと完全発達 (波齢約 1.29) で頭打ちになる。目安は、川 100 m 前後、
     * 小さな湖 500 m〜2 km、湾 10〜30 km、外洋 30 km 以上 (完全発達の波は地図の縮尺では長すぎるので、
     * 地図で見せる外洋は完全発達より手前の距離を使う)。
     *
     * @param value  吹送距離 (m)。1 未満は 1 に切り上げ、非有限値は無視する
     *
     * @defaultValue `2000`
     */
    setWindFetch( value: number )
    {
        if ( !Number.isFinite( value ) ) return;
        this._water_painter.setWindFetch( value );
        this._syncPasses();
    }

    /** 吹送距離 (m)。1 以上。 */
    get wind_fetch(): number { return this._water_painter.getWindFetch(); }

    /**
     * 濁り具合。0 が純水、1 が濁った湖。
     *
     * 吸光係数・散乱率・色が飽和する水深をまとめて決める。濁りは主に黄色物質
     * (CDOM) と懸濁粒子で、前者は青を強く吸い、後者は散乱を増やして波長依存を
     * 弱める。そのため濁るほど青が抜けて緑〜褐色に寄り、見通しが悪くなる。
     *
     * @param value  濁り [0, 1]。範囲外は切り詰め、非有限値は無視する
     */
    setWaterTurbidity( value: number )
    {
        if ( !Number.isFinite( value ) ) return;
        this._water_painter.setWaterTurbidity(
            WaterPolygonEntityVisualizer._clamp( value, 0.0, 1.0, this.water_turbidity ) );
    }

    /** 濁り具合 [0, 1]。 */
    get water_turbidity(): number { return this._water_painter.getWaterTurbidity(); }

    /**
     * 汀線マップをそのまま色にして描く。水面の陰影は描かない。
     *
     * タイルの割り当て、距離と水深の等高線、向きの一貫性が落ちる中線を見るための
     * もの。{@link WaterPolygonEntityVisualizer.DebugView.NONE | DebugView.NONE} で通常描画に戻る。
     *
     * @internal
     */
    setDebugView( value: WaterPolygonEntityVisualizer.DebugView ): void
    {
        this._debug_view = value;
        this._water_painter.setDebugView( WaterPolygonEntityVisualizer.DEBUG_VIEW_CODE[value] );
    }


    /**
     * 汀線マップの可視化モード。
     *
     * @internal
     */
    get debug_view(): WaterPolygonEntityVisualizer.DebugView { return this._debug_view; }


    /**
     * 画素に収まらない波の傾きでフレネルを平均する (既定 true)。
     *
     * 遠景の荒れた水面が、かすめる視線で空を鏡のように映さなくなる。波が画素で
     * 解像している近景は変わらない (Bruneton, Neyret, Holzschuch 2010)。
     *
     * @internal
     */
    setFilteredFresnel( enabled: boolean ): void
    {
        this._filtered_fresnel = !!enabled;
    }


    /** @internal */
    get filtered_fresnel(): boolean { return this._filtered_fresnel; }


    /**
     * シェーダーへ渡している値の全体。読み取り専用。
     *
     * 公開 API が畳んで隠している派生量まで含む。品質と水域の種類は掛かっていない
     * (掛けた値は {@link getResolvedFeatures})。公開の書き込み口は各 setter と
     * {@link applyPreset} で、この語彙から書き戻す口は持たない
     * ({@link setDebugParameters} は内部専用の抜け道)。
     *
     * @internal
     */
    get parameters(): Readonly<WaterPainter.WaterShaderParameter>
    {
        return this._water_painter.getDebugParameters();
    }

    /**
     * シェーダーへ渡す値を部分的に上書きする。
     *
     * 与えたフィールドだけを書き換える。公開 API の畳み込みを迂回するので、
     * 物理的にありえない組み合わせも作れる。風速連動が有効な間は、次の導出で
     * 上書きされるフィールドがある。
     *
     * @internal
     */
    setDebugParameters( patch: WaterPainter.WaterShaderParameterPatch ): void
    {
        this._water_painter.setDebugParameters( patch );
        this._syncPasses();
    }

    /**
     * 表層の流れの速さを設定する。0 で流れなし。
     *
     * 流れは 2 つの形で効く。
     * 1. 波の模様は水に乗って運ばれるので、地面から見た波の速さは「水に対する位相速度 +
     *    流速の波向き成分」になる (流れの中の深水波の分散関係 (ω − k·U_c)² = g k)。
     * 2. 波を育てるのは水に対する風 (風 − 流れ) なので、風と向かい合う流れでは波が高く白波が多く、
     *    風と同じ向きの流れでは波が低くなる。無風でも流れがあれば、水に対する風が生じて波が立つ。
     *
     * 流れは水面全体で一様とみなす。流れの速さが場所で変わる所 (潮目・河口) の波の変形は扱わない。
     *
     * @param value  速さ (m/s)。0 以上。負は 0 に切り詰め、非有限値は無視する
     *
     * @defaultValue `0`
     */
    setCurrentSpeed( value: number )
    {
        this._water_painter.setCurrentSpeed(
            WaterPolygonEntityVisualizer._clamp( value, 0.0, Infinity, this.current_speed ) );
        this._syncPasses();
    }

    /** 表層の流れの速さ (m/s)。0 以上。 */
    get current_speed(): number { return this._water_painter.getCurrentSpeed(); }

    /**
     * 流れていく向きを設定する。
     *
     * 風の向き ({@link setWindAngleDegree}) と同じ基準。
     *
     * @param value  向き (Degrees)。地図の東を 0、北を 90 とする反時計回り (MLOCS)。非有限値は無視する
     *
     * @defaultValue `0`
     */
    setCurrentAngleDegree( value: number )
    {
        if ( !Number.isFinite( value ) ) return;
        this._water_painter.setCurrentAngleDegree( value );
        this._syncPasses();
    }

    /** 流れていく向き (Degrees、東 0、北 90)。 */
    get current_angle_degree(): number { return this._water_painter.getCurrentAngleDegree(); }

    /**
     * 波の急峻度。
     *
     * 0 で正弦波、上げると峰が進行方向へ尖る。水平変位を伴うので波が
     * 「運ばれる」ように見える。1 に近づくと峰が自己交差する。
     *
     * @param value  急峻度 [0, 0.9]。範囲外は切り詰め、非有限値は無視する
     */
    setWaveSteepness( value: number )
    {
        this._water_painter.setWaveSteepness(
            WaterPolygonEntityVisualizer._clamp( value, 0.0, 0.9, this.wave_steepness ) );
    }

    /** 波の急峻度 [0, 0.9]。0 で正弦波。 */
    get wave_steepness(): number { return this._water_painter.getWaveSteepness(); }


    /**
     * {@link WaterPolygonEntityVisualizer.PresetValues} の各フィールドを、対応する
     * public setter へ振り分ける表。
     *
     * 型が全フィールドの網羅を強制するため、フィールドを増やしたときに
     * {@link WaterPolygonEntityVisualizer.applyPreset} からの取りこぼしが起きない。
     * どの setter もほかの入力を書き換えないので、適用順は結果に効かない。
     */
    private static readonly PRESET_VALUE_APPLIERS: {
        [K in keyof WaterPolygonEntityVisualizer.PresetValues]-?:
            ( visualizer: WaterPolygonEntityVisualizer,
              value: NonNullable<WaterPolygonEntityVisualizer.PresetValues[K]> ) => void
    } = {
        wind_speed:                  ( v, x ) => v.setWindSpeed( x ),
        wind_angle_degree:           ( v, x ) => v.setWindAngleDegree( x ),
        wind_fetch:                  ( v, x ) => v.setWindFetch( x ),
        current_speed:               ( v, x ) => v.setCurrentSpeed( x ),
        current_angle_degree:        ( v, x ) => v.setCurrentAngleDegree( x ),
        wave_steepness:              ( v, x ) => v.setWaveSteepness( x ),
        water_turbidity:             ( v, x ) => v.setWaterTurbidity( x ),
        seabed:                      ( v, x ) => v.setSeabed( x ),
        seabed_slope:                ( v, x ) => v.setSeabedSlope( x ),
        seabed_sand_color:           ( v, x ) => v.setSeabedSandColor( x ),
        seabed_rock_color:           ( v, x ) => v.setSeabedRockColor( x ),
        wave_height_scale:           ( v, x ) => v.setWaveHeightScale( x ),
        whitecap_scale:              ( v, x ) => v.setWhitecapScale( x ),
        shore_break_scale:           ( v, x ) => v.setShoreBreakScale( x ),
        refraction_scale:            ( v, x ) => v.setRefractionScale( x ),
        caustics_scale:              ( v, x ) => v.setCausticsScale( x ),
        reflection_scale:            ( v, x ) => v.setReflectionScale( x ),
        specular_scale:              ( v, x ) => v.setSpecularScale( x ),
        foam_life_scale:             ( v, x ) => v.setFoamLifeScale( x ),
    };


    /**
     * 水域プリセットを適用する。
     *
     * 風・波・水の色・泡の組み合わせを、対応する既存の public setter 経由でまとめて
     * 適用する (各 setter の clamp や非有限値の無視も通常どおり発生する)。
     *
     * 描画品質 ({@link setQuality}) と水域の種類 ({@link Usage}) は別の軸で、設定した値を
     * 書き換えずに描くかどうかだけを決める。呼ぶ順序はどちらが先でもよい。
     *
     * 水面高 ({@link setWaterPolygonEntityHeight}) と海底の求め方 ({@link setSeabed})
     * は場所が決めるものなので、ライブラリ組み込みのプリセットは変更しない。
     *
     * @param preset  水域プリセット
     *
     * @throws Error  未知のプリセットを指定した場合
     */
    applyPreset( preset: WaterPolygonEntityVisualizer.Preset ): void;

    /**
     * 任意の設定値をまとめて適用する。
     *
     * 指定されたフィールドだけが、対応する setter と同じ検証を通して適用される。
     * 省略されたフィールドは現在値のまま変わらない。
     *
     * @param values  適用する設定値
     */
    applyPreset( values: WaterPolygonEntityVisualizer.PresetValues ): void;

    /** @see {@link applyPreset} */
    applyPreset( preset: WaterPolygonEntityVisualizer.Preset | WaterPolygonEntityVisualizer.PresetValues ): void;

    applyPreset( preset: WaterPolygonEntityVisualizer.Preset | WaterPolygonEntityVisualizer.PresetValues ): void
    {
        let values: WaterPolygonEntityVisualizer.PresetValues;
        if ( typeof preset === "string" ) {
            values = WaterPolygonEntityVisualizer.PRESETS[preset];
            if ( !values ) {
                throw new Error( "unknown water preset: " + preset );
            }
        }
        else {
            values = preset;
        }

        const appliers = WaterPolygonEntityVisualizer.PRESET_VALUE_APPLIERS;
        for ( const key of Object.keys( appliers ) as ( keyof WaterPolygonEntityVisualizer.PresetValues )[] ) {
            const value = values[key];
            if ( value === undefined ) continue;
            ( appliers[key] as ( v: WaterPolygonEntityVisualizer, x: unknown ) => void )( this, value );
        }
    }


    /**
     * 描画品質プリセットを適用する。
     *
     * 水域プリセット ({@link WaterPolygonEntityVisualizer.applyPreset}) とは軸が
     * 違い、負荷の大きい経路 (画面空間反射・屈折・コースティクス・泡の履歴・
     * 汀線波・書き込み先のテクスチャの解像度・波の評価コスト) を段階的に止める。止めるだけで、
     * 設定された値 (setter とプリセットが書いたもの) は書き換えない。そのため
     * 水域プリセットとの順序に依らず同じ結果になり、品質を上げ直すと設定した値の
     * とおりに戻る。getter が返すのも設定した値。
     *
     * 止めた追加パスは書き込み先 (FBO とテクスチャ) を手放す。シェーダーは残すので、
     * 上げ直してもコンパイルし直さない。
     *
     * @param value  描画品質
     *
     * @throws Error  未知の品質を指定した場合
     *
     * @defaultValue 当てるまでは {@link Quality.MEDIUM} と同じ状態
     */
    setQuality( value: WaterPolygonEntityVisualizer.Quality ): void
    {
        if ( !WaterFeatures.QUALITY_VALUES[value] ) {
            throw new Error( "unknown water quality: " + value );
        }
        this._quality       = value;
        this._quality_stamp = nextWaterQualityStamp();
        this._applyQuality( value );
    }


    /**
     * プロファイル ({@link Viewer.applyDeviceProfile}) の水面の既定の品質が setQuality より後に決まっていれば、そちらで描く。
     */
    private _followProfileQuality( viewer: Viewer ): void
    {
        const profile = viewer.__water_quality;
        const desired = ( profile !== undefined && profile.stamp > this._quality_stamp )
            ? profile.quality
            : ( this._quality ?? "medium" );
        if ( desired !== this._applied_quality ) {
            this._applyQuality( desired );
        }
    }


    private _applyQuality( value: WaterPolygonEntityVisualizer.Quality ): void
    {
        const values = WaterFeatures.QUALITY_VALUES[value];
        this._applied_quality = value;
        this._quality_values  = values;
        const variant = WaterFeatures.shaderVariant( values, this._usage_caps );
        if ( variant.key !== this._shader_variant.key ) {
            this._shader_variant = variant;
            // プリミティブは生成時点のマテリアルを保持するため、マテリアルを再取得させてシェーダバリアントの切り替えを反映する。
            for ( const entity of this._water_polygon_centers.keys() ) {
                this._invokeOnChangeMaterial( entity );
            }
        }
        this._syncPasses();
    }


    /**
     * 適用済みの描画品質。
     *
     * {@link WaterPolygonEntityVisualizer.setQuality} を呼んでいなければ undefined
     * (状態は {@link WaterPolygonEntityVisualizer.Quality.MEDIUM | Quality.MEDIUM} と同じ)。
     *
     * @see {@link WaterPolygonEntityVisualizer.setQuality}
     */
    get quality(): WaterPolygonEntityVisualizer.Quality | undefined { return this._quality; }


    /**
     * 実際に描いている描画品質。
     *
     * {@link WaterPolygonEntityVisualizer.setQuality} で設定した値か、それより後に当てた
     * プロファイル ({@link Viewer.applyDeviceProfile}) の水面の既定の品質。どちらも無ければ medium。
     * プロファイルの既定は次に描くフレームの始めに反映する。
     */
    get applied_quality(): WaterPolygonEntityVisualizer.Quality { return this._applied_quality; }


    /**
     * doc に書いた値域へ収める。非有限値は fallback を返す。
     *
     * setter は現在値を fallback に渡して非有限値を無視する。素通りすると uniform に
     * NaN が入って水面が丸ごと消えるところまで行く。
     */
    private static _clamp( value: number, lo: number, hi: number, fallback: number ): number
    {
        return Number.isFinite( value ) ? Math.min( Math.max( value, lo ), hi ) : fallback;
    }


    /** 反射率の 3 要素を 0〜1 に収める。非有限値の成分は current のまま。要素が足りない配列は撥ねる。 */
    private static _clampColor( color: Vector3, current: Vector3, name: string ): Vector3
    {
        if ( color.length < 3 ) {
            throw new Error( `${name}: needs 3 components` );
        }
        for ( let i = 0; i < 3; ++i ) {
            current[i] = WaterPolygonEntityVisualizer._clamp( color[i], 0.0, 1.0, current[i] );
        }
        return current;
    }


    /**
     * 画面空間反射のレイマーチのステップ数。0 で探索しない。
     *
     * 描画品質はこれを頭打ちにする ({@link WaterPolygonEntityVisualizer.Quality.LOW | Quality.LOW} と {@link WaterPolygonEntityVisualizer.Quality.MEDIUM | Quality.MEDIUM} は 20 ステップ、
     * {@link WaterPolygonEntityVisualizer.Quality.MINIMAL | Quality.MINIMAL} と水域の種類 {@link WaterPolygonEntityVisualizer.Usage.OFFSHORE | Usage.OFFSHORE} は探索しない)。設定した値は
     * 書き換えないので、品質を上げ直すとこのステップ数に戻る。
     *
     * @param value  ステップ数 [0, {@link REFLECTION_STEPS_MAX}]。整数に丸めて切り詰め、非有限値は無視する
     *
     * @defaultValue `40`
     */
    setReflectionSteps( value: number )
    {
        this._reflection_steps = WaterPolygonEntityVisualizer._clamp(
            Math.round( value ), 0, WaterPolygonEntityVisualizer.REFLECTION_STEPS_MAX, this._reflection_steps );
    }

    /** 画面空間反射のレイマーチのステップ数 [0, {@link REFLECTION_STEPS_MAX}]。設定した値 (品質・水域の種類は掛からない)。 */
    get reflection_steps(): number { return this._reflection_steps; }


    /**
     * 画面空間反射の二分探索の回数。
     *
     * ステップ数と違い {@link setQuality} は触らない。歩幅が粗い品質ほど必要な回数は
     * 増えるので、品質で下げると残差の要件を満たせなくなる。
     *
     * @param value  回数 [1, {@link REFLECTION_REFINE_MAX}]。整数に丸めて切り詰め、非有限値は無視する
     *
     * @defaultValue `8`
     */
    setReflectionRefine( value: number )
    {
        this._reflection_refine = WaterPolygonEntityVisualizer._clamp(
            Math.round( value ), 1, WaterPolygonEntityVisualizer.REFLECTION_REFINE_MAX, this._reflection_refine );
    }

    /** 画面空間反射の二分探索の回数 [1, {@link REFLECTION_REFINE_MAX}]。 */
    get reflection_refine(): number { return this._reflection_refine; }


    /**
     * 評価する波の本数。描画品質が決める。
     *
     * @internal
     */
    get wave_count(): number { return this._quality_values.wave_count; }


    /**
     * Gerstner の自己変位を解くか。描画品質が決める。
     *
     * @internal
     */
    get wave_self_disp(): boolean { return this._quality_values.wave_self_disp; }


    /**
     * Request recreating Mesh to the attached entity.
     */
    private _invokeOnChangeBoundary( water_polygon_entity: WaterPolygonEntity )
    {
        const primitive_producer = water_polygon_entity.getPrimitiveProducer();
        if ( primitive_producer ) {
            primitive_producer.onChangeBoundary();
        }
    }


    /**
     * Request changing Material to the entity.
     */
    private _invokeOnChangeMaterial( water_polygon_entity: WaterPolygonEntity )
    {
        const primitive_producer = water_polygon_entity.getPrimitiveProducer();
        if ( primitive_producer ) {
            primitive_producer.onChangeMaterial();
        }
    }


    /**
     * @internal
     */
    onAttach( water_polygon_entity: WaterPolygonEntity ): boolean
    {
        if ( this._entities.includes( water_polygon_entity ) ) {
            return false;
        }
        this._entities.push( water_polygon_entity );

        this._registerEntityGeometry( water_polygon_entity );

        // Visualizer is changed. => Material is changed.
        this._invokeOnChangeMaterial( water_polygon_entity );

        return true;
    }


    /**
     * @internal
     */
    onDetach( water_polygon_entity: WaterPolygonEntity ): boolean
    {
        const idx = this._entities.indexOf( water_polygon_entity );
        if ( idx === -1 ) {
            return false;
        }
        this._entities.splice( idx, 1 );

        this._unregisterEntityGeometry( water_polygon_entity );

        // Visualizer is changed. => Material is changed.
        this._invokeOnChangeMaterial( water_polygon_entity );

        return true;
    }


    /**
     * エンティティの形状情報を追跡し始める。
     *
     * 集めた中心は泡のパッチの基準に使う。
     */
    private _registerEntityGeometry( water_polygon_entity: WaterPolygonEntity ): boolean
    {
        if ( !water_polygon_entity.isAttached() ) {
            return false;
        }

        this._water_polygon_centers.set( water_polygon_entity, GeoMath.createVector3() );

        // Request recreating Mesh.
        this._invokeOnChangeBoundary( water_polygon_entity );

        // エンティティは 1 つずつ追加されるので、ここで作ると n 個の追加に対して
        // n 回の全作り直しになる。実際に要るまで遅らせて 1 回にまとめる。
        this._shore_maps_dirty = true;

        const foam_renderer = this._water_painter.getFoamRenderer();
        if ( foam_renderer ) {
            water_polygon_entity.scene.addExtraRenderer( foam_renderer );
        }

        return true;
    }


    /**
     * 水面のメッシュが作り直されたことを受け取る。
     *
     * @internal
     */
    onUpdateEntityMesh( water_polygon_entity: WaterPolygonEntity,
                        vertices: Float32Array, indices: Uint32Array,
                        stride: number, origin: Vector3 ): void
    {
        const center = this._water_polygon_centers.get( water_polygon_entity );
        if ( !center ) {
            return;
        }
        const ret = NatureUtil.calcTrianglesCenterBBoxArea( vertices, indices, stride, 0, origin );
        if ( ret ) {
            // ret[3..9] は BBox と面積。読み手が居ないので取らない。
            center[0] = ret[0];
            center[1] = ret[1];
            center[2] = ret[2];
            this._center_dirty = true;
        }
    }


    private _unregisterEntityGeometry( water_polygon_entity: WaterPolygonEntity ): boolean
    {
        if ( !water_polygon_entity.isAttached() ) {
            return false;
        }

        if ( !this._water_polygon_centers.has( water_polygon_entity ) ) {
            return false;
        }

        this._water_polygon_centers.delete( water_polygon_entity );
        // 中心は最寄りのポリゴンから取るので、外したポリゴンの中心が残るとパッチが
        // 誰も描かない場所に書き込まれる。
        this._center_dirty = true;

        this._releaseShoreMapOf( water_polygon_entity );
        this._abortShoreBake();
        if ( this._water_polygon_centers.size > 0 ) {
            // 残ったポリゴンの汀線は隣の岸にも依存するので、作り直す。
            this._shore_maps_dirty = true;
        }

        // Check for remove ExtraRenderer
        const scene = water_polygon_entity.scene;
        let find_other_entity_with_scene = false;
        for ( const entity of this._entities ) {
            if ( entity === water_polygon_entity ) {
                continue;
            }
            if ( entity.isAttached() && entity.scene === scene
                 && this._water_polygon_centers.has( entity ) ) {
                find_other_entity_with_scene = true;
                break;
            }
        }

        if ( !find_other_entity_with_scene ) {
            const foam_renderer = this._water_painter.getFoamRenderer();
            if ( foam_renderer ) {
                scene.removeExtraRenderer( foam_renderer );
            }
        }

        // As all WaterPolygonEntity are deleted, WaterPainter is disposed.
        if ( this._water_polygon_centers.size === 0 ) {
            this._water_painter.dispose();
        }

        return true;
    }


    setWaterPolygonEntityHeight( height: number )
    {
        const water_polygon_entities = this._water_polygon_centers.keys();
        for ( const water_polygon_entity of water_polygon_entities ) {
            water_polygon_entity.changeHeight( height );
        }
        // 水面高は陸の判定 (水面高 + 余白より高い地形を陸とする) と REAL / MIXED の
        // 水深を決めるので、汀線マップは作り直す。
        this._shore_maps_dirty = true;
    }


    private _bake_tmp = {
        center:   GeoMath.createVector2(),
        f_ag:     GeoMath.createVector3(),
        s_ag:     GeoMath.createVector3(),
        n_ag:     GeoMath.createVector3(),
        wave_mlocs: GeoMath.createVector3(),
        cam_rel:  GeoMath.createVector3(),
        fwd:      GeoMath.createVector3(),
        hit:      GeoMath.createVector3(),
        align_origin: GeoMath.createVector3(),
        mlocs_to_gocs: GeoMath.createMatrix(),
        geo_point: new GeoPoint(),
        align_size:   0,
        plane_offset: 0,
        hit_dist:     0,
        cam_h:        0,
    };

    /**
     * 波平面の枠組みを組む。結果は {@link _bake_tmp} に書く。
     *
     * AlignGOCS の軸は GOCS の軸そのものなので、波平面の基底は GOCS で組めば
     * そのまま渡せる。原点は align 原点 (水面中心を align_size 格子へ丸めた点)。
     *
     * hit_dist / cam_h は呼び出し側でパッチの広さを決めるのに使う。
     * 水面が無いフレームは false。
     */
    private _wavePlaneFrame( viewer: Viewer ): boolean
    {
        this._updateWaterPolygonsCenter( viewer.camera );

        const center_gocs = this._water_polygons_center;
        if ( center_gocs[0] === 0 && center_gocs[1] === 0 && center_gocs[2] === 0 ) {
            return false;
        }

        const t = this._bake_tmp;
        const align_size = this._water_painter.getWaveLength();

        // 水面中心での MLOCS -> GOCS。z 軸が地心方向の上、xy が水面内。
        t.geo_point.setFromGocs( center_gocs );
        const m = t.geo_point.getMlocsToGocsMatrix( t.mlocs_to_gocs );

        t.n_ag[0] = m[8]; t.n_ag[1] = m[9]; t.n_ag[2] = m[10];

        NatureUtil.calcWaveVectorInMLOCS(
            this._water_painter.getWaveDirectionAngleDegree(), 1.0, t.wave_mlocs );
        GeoMath.transformDirection_A( m, t.wave_mlocs, t.f_ag );
        GeoMath.normalize3( t.f_ag, t.f_ag );
        GeoMath.cross3( t.n_ag, t.f_ag, t.s_ag );
        GeoMath.normalize3( t.s_ag, t.s_ag );

        // align 原点 (WaterMaterial 側と同じ丸め方でなければ模様がずれる)
        const align_origin = t.align_origin;
        align_origin[0] = align_size * Math.floor( center_gocs[0] / align_size );
        align_origin[1] = align_size * Math.floor( center_gocs[1] / align_size );
        align_origin[2] = align_size * Math.floor( center_gocs[2] / align_size );

        // 水面上の点の法線方向成分 (平面のオフセット)
        const c_rel_x = center_gocs[0] - align_origin[0];
        const c_rel_y = center_gocs[1] - align_origin[1];
        const c_rel_z = center_gocs[2] - align_origin[2];
        const plane_offset = c_rel_x * t.n_ag[0] + c_rel_y * t.n_ag[1] + c_rel_z * t.n_ag[2];

        // パッチ中心は「視線が水面と交わる点」。カメラ位置の真下に置くと、
        // 見ている水面がパッチの外に出て泡の履歴がまったく効かない。
        const cam = viewer.camera.view_to_gocs;
        t.cam_rel[0] = cam[12] - align_origin[0];
        t.cam_rel[1] = cam[13] - align_origin[1];
        t.cam_rel[2] = cam[14] - align_origin[2];

        // view 座標系の -z が前方。
        t.fwd[0] = -cam[8]; t.fwd[1] = -cam[9]; t.fwd[2] = -cam[10];

        const denom = GeoMath.dot3( t.fwd, t.n_ag );
        const cam_h = GeoMath.dot3( t.cam_rel, t.n_ag ) - plane_offset;
        let hit_dist = 0.0;
        if ( Math.abs( denom ) > 1e-4 ) {
            const tt = -cam_h / denom;
            if ( tt > 0.0 ) hit_dist = tt;
        }

        // 交点 (見ていない/上を向いているときはカメラ直下へ落とす)
        t.hit[0] = t.cam_rel[0] + hit_dist * t.fwd[0];
        t.hit[1] = t.cam_rel[1] + hit_dist * t.fwd[1];
        t.hit[2] = t.cam_rel[2] + hit_dist * t.fwd[2];
        t.center[0] = GeoMath.dot3( t.hit, t.f_ag );
        t.center[1] = GeoMath.dot3( t.hit, t.s_ag );

        t.align_size   = align_size;
        t.plane_offset = plane_offset;
        t.hit_dist     = hit_dist;
        t.cam_h        = cam_h;
        return true;
    }


    /** 視距離からパッチの一辺を決める。連続に変えると縮尺が脈打つので 2 のべき乗に量子化する。 */
    private static _patchSize( hit_dist: number, cam_h: number, max_size: number ): number
    {
        const want = Math.min( Math.max( 1.5 * ( hit_dist > 0 ? hit_dist : Math.abs( cam_h ) ), 40.0 ), max_size );
        const step = Math.pow( 2.0, Math.round( Math.log2( want / 40.0 ) ) );
        return 40.0 * step;
    }


    /**
     * 追加パス (泡) へこのフレームの設定を積む。
     *
     * 水面をシーンへ描くとき ({@link WaterMaterial.WaterMaterialProperty.on_scene_draw})
     * に呼ばれるので、画面外の水面と pick パスは積まない。積まれなかったフレームは
     * `WaterBakeRenderer.isSkipFrame` が作らない。エンティティごとに呼ばれるが、
     * 設定は Visualizer 単位なので 1 フレーム 1 回にまとめる。
     *
     * 器は使い回す。渡した設定を追加パスが読むのは次のフレームの頭 (シーン描画より
     * 前) で、書き換えるのはその後のシーン描画なので、読む前に上書きされない。
     */
    private _pushBakeSetups( viewer: Viewer ): void
    {
        const f = this._beginFrame( viewer );
        if ( this._bakes_pushed ) {
            return;
        }
        this._bakes_pushed = true;

        const foam_renderer = f.foam_pass ? this._water_painter.getFoamRenderer() : undefined;
        if ( !foam_renderer ) {
            return;
        }
        if ( !this._wavePlaneFrame( viewer ) ) {
            return;
        }
        this._fillBakeWave( viewer, f );
        foam_renderer.setup( this._fillFoamSetup( viewer, f ) );
    }


    /** 泡マップの書き込みに渡す波の場と基底。表示と同じ場で書き込まないと、書き込まれる泡と見えている波がずれる。 */
    private _fillBakeWave( viewer: Viewer, f: Readonly<WaterFeatures.Values> ): void
    {
        const painter = this._water_painter;
        const t = this._bake_tmp;
        const w = this._bake_wave;
        w.time             = viewer.water_resource.getElapsedTimeSec();
        w.noise_grad_scale = viewer.water_resource.getNoiseGradientScale();
        w.align_size       = t.align_size;
        w.wave_speed       = painter.getWaveSpeed();
        w.wave_cycle_sec   = painter.getWaveCycleSec();
        w.wave_sharpness   = painter.getWaveSharpness();
        w.wave_height      = painter.getWaveHeight();
        // 0 にすると自己変位が消えるだけでなく、シェーダーが warp 近似の経路へ
        // 切り替わり、峰の位置そのものが表示とずれる。
        w.wave_steepness   = painter.getWaveSteepness();
        // 品質で絞った本数・自己変位の有無も揃えないと、低品質で書き込まれる模様と
        // 見えている波がずれる。自己変位の逆算で場の評価は 3 倍になる。
        w.wave_count       = f.wave_count;
        w.wave_self_disp   = f.wave_self_disp;
        painter.getCurrentVector( w.current );

        const b = this._bake_basis;
        b.plane_offset = t.plane_offset;

        this._bake_noise_texture = viewer.water_resource.getNoise3DTexture( viewer.glenv );
    }


    private _fillFoamSetup( viewer: Viewer, f: Readonly<WaterFeatures.Values> ): WaterFoamRenderer.Setup
    {
        const painter = this._water_painter;
        const t = this._bake_tmp;
        const s = this._foam_setup;

        s.patch_size = WaterPolygonEntityVisualizer._patchSize( t.hit_dist, t.cam_h, 1280.0 );

        // 泡は水粒子の速さで動く。深水波の Stokes ドリフト (位相速度の数 %) に表層の流れを足す。
        // 波平面座標では波の進行方向が x 軸。
        const current = this._bake_wave.current;
        s.flow[0] = 0.06 * painter.getWaveSpeed() + current[0];
        s.flow[1] = current[1];

        s.slope = painter.getFoamSlope();
        s.crest = painter.getFoamCrest();
        s.group = painter.getFoamGroup();
        s.life  = f.foam_life;
        // 砕けてから泡が立ちきるまでの時間。
        //
        // 泡の平衡値は 生成量 x 寿命 / この時間 になるので、寿命に対して
        // 短すぎると、たまにしか砕けない場所でも必ず 1.0 で頭打ちになる。
        // そうなると被覆が一様になり、水面シェーダー側の模様 (Voronoi) の
        // 細胞境界がそのまま輪郭として出る。
        //
        // 寿命に比例させる。0.4 倍なら、砕波が時間の 2 割で起きる場所の
        // 平衡値が 0.5 になり、常に砕けている汀線際だけが白く埋まる。
        s.rise  = Math.max( 0.4 * f.foam_life, 0.15 );
        s.shore = ( f.shore_map && f.foam_shore > 0.0 ) ? this._pickFoamShore( viewer, f ) : undefined;
        s.noise_texture = this._bake_noise_texture;
        return s;
    }


    private readonly _bake_wave: WaterFoamRenderer.Setup["wave"] = {
        time: 0, noise_grad_scale: 1, align_size: 1, wave_speed: 0, wave_cycle_sec: 1,
        wave_sharpness: 1, wave_height: 0, wave_steepness: 0, wave_count: 1, wave_self_disp: false,
        current: GeoMath.createVector2(),
    };

    private readonly _bake_basis: WaterFoamRenderer.Setup["basis"] = {
        f_ag: this._bake_tmp.f_ag,
        s_ag: this._bake_tmp.s_ag,
        n_ag: this._bake_tmp.n_ag,
        plane_offset: 0,
    };

    private _bake_noise_texture: GpuTexture | null = null;

    private readonly _foam_setup: WaterFoamRenderer.Setup = {
        patch_size:    0,
        center:        this._bake_tmp.center,
        align_origin:  this._bake_tmp.align_origin,
        flow:          GeoMath.createVector2(),
        slope:         0,
        crest:         0,
        group:         0,
        life:          0,
        rise:          0,
        wave:          this._bake_wave,
        basis:         this._bake_basis,
        shore:         undefined,
        noise_texture: null,
    };


    /**
     * パッチ中心を覆う汀線マップを 1 枚選ぶ。
     *
     * 汀線マップはポリゴン単位、泡パッチは Visualizer 単位なので 1 対 1 には
     * ならない。カメラが見ている水面のマップが 1 枚あれば砕波帯は出せるので、
     * 中心を含むものを採る。またぐ場合は片方しか出ないが、パッチ (最大 1.28km)
     * より小さいポリゴンでしか起きない。
     */
    private _pickFoamShore( viewer: Viewer, f: Readonly<WaterFeatures.Values> ): WaterFoamMaterial.ShoreParameter | undefined
    {
        const t = this._bake_tmp;
        const align_origin = t.align_origin;
        // 交点は既に align 原点からの相対で持っている。波平面座標
        // (center) から組み直すと基底の取り方を間違えやすいので、そのまま使う。
        const cx = t.hit[0], cy = t.hit[1], cz = t.hit[2];

        for ( const map of this._shore_maps.values() ) {
            const ro = this._foam_shore_rel;
            ro[0] = map.origin_gocs[0] - align_origin[0];
            ro[1] = map.origin_gocs[1] - align_origin[1];
            ro[2] = map.origin_gocs[2] - align_origin[2];
            const rx = cx - ro[0], ry = cy - ro[1], rz = cz - ro[2];
            const u = ( rx * map.east_gocs[0] + ry * map.east_gocs[1] + rz * map.east_gocs[2] ) / map.extent;
            const v = ( rx * map.north_gocs[0] + ry * map.north_gocs[1] + rz * map.north_gocs[2] ) / map.extent;
            if ( u < 0 || u > 1 || v < 0 || v > 1 ) {
                continue;
            }
            const textures = this._water_painter.getShoreTextures( viewer.glenv, map );
            if ( !textures ) {
                continue;
            }
            let shore = this._foam_shore_param;
            if ( !shore ) {
                shore = this._foam_shore_param = {
                    textures, rel_origin: ro, east: map.east_gocs, north: map.north_gocs,
                    extent: 0, depth_scale: 0, break_ratio: 0, seabed_real: false,
                };
            }
            shore.textures    = textures;
            shore.rel_origin  = ro;
            shore.east        = map.east_gocs;
            shore.north       = map.north_gocs;
            shore.extent      = map.extent;
            shore.depth_scale = map.depth_scale;
            shore.break_ratio = this._water_painter.getFoamBreakRatio();
            shore.seabed_real = this._seabed === WaterPolygonEntityVisualizer.Seabed.REAL;
            return shore;
        }
        return undefined;
    }


    private _foam_shore_param?: WaterFoamMaterial.ShoreParameter;
    private _foam_shore_rel = GeoMath.createVector3();


    /**
     * 必要なら汀線マップを作り直す。
     *
     * 地形から汀線を取るとき、読み込み時点の DEM は粗いことが多い。まずは今ある DEM で
     * 作って出し、そのとき読んだ細かさ ({@link Globe.FixedDemReader}) のタイルが揃ったら
     * 作り直す。読む細かさは標本の間隔で決まり、今メモリにある DEM やカメラには依らない
     * ので、揃ってから作った汀線はタイルの届き方に依らず 1 つに決まる。揃うまでは
     * {@link getPendingBakes} が作成待ちを報告する。
     */
    private _updateShoreMaps( viewer: Viewer ): void
    {
        // 作っている途中なら進めるだけ。dirty は終わってから見る。画面から外れても、
        // 戻ったときに読み直さないようタイルは保持し続ける。
        if ( this._shore_job !== null ) {
            this._shore_dem?.hold();
            if ( this._drawnRecently() ) {
                this._advanceShoreJob( WaterPolygonEntityVisualizer._shoreDeadline( viewer ) );
            }
            return;
        }
        if ( !this._drawnRecently()
             || performance.now() >= WaterPolygonEntityVisualizer._shoreDeadline( viewer ) ) {
            if ( this._shore_dem_wait ) this._shore_dem?.hold();
            return;
        }
        this._water_painter.flushReleasedShoreTextures();
        if ( this._shore_maps_dirty ) {
            // 水面が変わったので、DEM が揃うのを待たずに今ある DEM で作って出す。
            this._shore_maps_dirty = false;
            this._shore_dem_wait = false;
            this._shore_dem_rounds = 0;
            this._startShoreJob( viewer, true );
            return;
        }
        if ( !this._shore_dem_wait ) {
            return;
        }
        const dem = this._shore_dem!;
        dem.hold();
        if ( !dem.refresh() ) {
            return;
        }
        this._shore_dem_wait = false;
        // 揃ってから作る回は途中で足りなくなったら捨てる (_advanceShoreJob)。最後の回は
        // 足りなくても作り切る。届かないタイルを待ち続けないため。
        const last = ++this._shore_dem_rounds >= WaterPolygonEntityVisualizer.SHORE_DEM_ROUNDS_MAX;
        this._startShoreJob( viewer, last );
    }


    /**
     * 汀線マップを作り直す仕事を始める。
     *
     * 作る処理は {@link _advanceShoreJob} が数フレームに分けて進め、終わるまで今のマップを
     * 使い続ける。全ポリゴンの境界を集めてから作る ({@link WaterShoreMap.Option.all_water})。
     * エンティティは 1 つずつ追加されるため、追加のたびに全部作り直す。
     *
     * @param keep_partial  DEM が揃っていなくても作り切って出すか。false なら、足りないと
     *                      分かった時点で捨てて待ちに戻る
     */
    private _startShoreJob( viewer: Viewer, keep_partial: boolean ): void
    {
        const per_entity = new Map<WaterPolygonEntity, ArrayLike<number>[]>();
        for ( const entity of this._water_polygon_centers.keys() ) {
            const rings: ArrayLike<number>[] = [];
            for ( const boundary of entity.boundaries ) {
                if ( boundary.points && boundary.points.length >= 9 ) {
                    rings.push( boundary.points );
                }
            }
            if ( rings.length > 0 ) {
                per_entity.set( entity, rings );
            }
        }
        const entities = [ ...per_entity.keys() ];
        const all_water = [ ...per_entity.values() ];

        const from_terrain = this._shore_from_terrain;
        const dem = this._shore_dem ??= viewer.globe.createFixedDemReader();
        dem.reset();
        const geo = this._shore_dem_geo;
        const terrains = entities.map( entity => from_terrain ? {
            water_height: entity.getHeight() ?? 0.0,
            margin:       this._shore_terrain_margin,
            sample: ( lons: Float64Array, lats: Float64Array, out: Float64Array, resolution: number ) => {
                for ( let i = 0; i < out.length; ++i ) {
                    geo.longitude = lons[i];
                    geo.latitude  = lats[i];
                    out[i] = dem.getElevation( geo, resolution );
                }
            },
        } : undefined );

        // 陸に接する区間の選び出しは水域全体で 1 つに決まる。ポリゴンごとに
        // 作る途中で呼ぶと、標高の問い合わせがポリゴン数ぶん重複する。
        const shore_segments = WaterShoreMap.classifyShore( all_water, terrains );
        // 格子が掛かるタイルも先に要求する。作っている途中で足りないと分かると、
        // 捨てて待ち直すことになる。
        for ( let i = 0; i < entities.length; ++i ) {
            const terrain = terrains[i];
            if ( terrain ) {
                WaterShoreMap.prefetchTerrain( all_water[i], { all_water, shore_segments, terrain } );
            }
        }
        if ( !keep_partial && !dem.complete ) {
            this._shore_dem_wait = true;
            return;
        }

        this._shore_job = { entities, all_water, terrains, shore_segments, keep_partial,
                            index: 0, steps: null, maps: new Map() };
    }


    /**
     * 作る仕事を締め切りまで進める。
     *
     * マップはポリゴンごとに作る。Visualizer 単位でまとめると、離れたポリゴンが
     * あるだけで範囲が広がり、セルが汀線を解像できなくなる。
     */
    private _advanceShoreJob( deadline: number ): void
    {
        // 先に作った水域が締め切りを使い切っていたら、次のフレームに回す。
        if ( performance.now() >= deadline ) return;
        const job = this._shore_job!;
        do {
            if ( job.steps === null ) {
                if ( job.index >= job.entities.length ) {
                    this._finishShoreJob( job );
                    return;
                }
                job.steps = WaterShoreMap.buildSteps( job.all_water[job.index], {
                    all_water: job.all_water,
                    shore_segments: job.shore_segments,
                    terrain:   job.terrains[job.index],
                    seabed:    this._seabed,
                    bed_slope: this._water_painter.getFoamBedSlope(),
                } );
            }
            const r = job.steps.next();
            if ( !job.keep_partial && !this._shore_dem!.complete ) {
                // 作り切っても、揃ったらまた作り直すことになる。
                this._abortShoreJob();
                this._shore_dem_wait = true;
                return;
            }
            if ( r.done ) {
                if ( r.value ) {
                    job.maps.set( job.entities[job.index], r.value );
                }
                job.steps = null;
                ++job.index;
            }
        } while ( performance.now() < deadline );
    }


    private _finishShoreJob( job: WaterPolygonEntityVisualizer.ShoreJob ): void
    {
        // 手放す前に消す。順序が逆だと、このフレームの描画がまだ束縛している今回のぶんまで消える。
        this._water_painter.flushReleasedShoreTextures();
        for ( const prev of this._shore_maps.values() ) {
            this._water_painter.releaseShoreTexture( prev );
        }
        this._shore_maps = job.maps;
        this._shore_job = null;

        const dem = this._shore_dem!;
        if ( dem.complete || this._shore_dem_rounds >= WaterPolygonEntityVisualizer.SHORE_DEM_ROUNDS_MAX ) {
            // 保持していたタイルは、ここから先は描画のキャッシュの決まりで追い出してよい。
            dem.clear();
            this._shore_dem_rounds = 0;
        }
        else {
            this._shore_dem_wait = true;
        }
    }


    /** ポリゴンごとの汀線マップ。 */
    private _shore_maps: Map<WaterPolygonEntity, WaterShoreMap> = new Map();

    /** 汀線マップを作り直す必要があるか。 */
    private _shore_maps_dirty: boolean = false;

    /** 海底の求め方。 */
    private _seabed: WaterShoreMap.Seabed = WaterShoreMap.Seabed.VIRTUAL;

    /** 地形から汀線を取るか。 */
    private _shore_from_terrain: boolean = true;

    /** 地形を陸と判定する余裕 [m]。 */
    private _shore_terrain_margin: number = 2.0;

    /** 流れを波平面座標へ写す一時領域。毎フレーム確保しない。 */
    private _current_vec: Vector2 = GeoMath.createVector2();

    /** 作り直しの途中経過。null なら作っていない。 */
    private _shore_job: WaterPolygonEntityVisualizer.ShoreJob | null = null;

    /** 汀線マップが読む DEM。読んだタイルを揃うまで保持する。 */
    private _shore_dem: Globe.FixedDemReader | null = null;

    /** 前回作ったときに DEM が揃っておらず、揃うのを待っているか。 */
    private _shore_dem_wait: boolean = false;

    /** 揃うのを待って作り直した回数。 */
    private _shore_dem_rounds: number = 0;

    private _shore_dem_geo = new GeoPoint();

    /** 1 フレームに汀線マップを作る時間 [ms]。Viewer の全水域で合わせた値。60 fps の半分を残す。 */
    private static readonly SHORE_BAKE_BUDGET_MS = 8;

    /** Viewer ごとの、このフレームの汀線マップ作成の締め切り。 */
    private static readonly _shore_budget = new WeakMap<Viewer, { deadline: number, open: boolean }>();


    /**
     * このフレームで汀線マップを作ってよい締め切り (performance.now の時刻)。
     *
     * 最初に問い合わせた水域が {@link SHORE_BAKE_BUDGET_MS} 先に設定し、同じフレームの
     * ほかの水域も同じ締め切りを使う。水域ごとに持つと、作っている水域の数だけ延びる。
     */
    private static _shoreDeadline( viewer: Viewer ): number
    {
        let budget = WaterPolygonEntityVisualizer._shore_budget.get( viewer );
        if ( !budget ) {
            budget = { deadline: 0, open: false };
            WaterPolygonEntityVisualizer._shore_budget.set( viewer, budget );
        }
        if ( !budget.open ) {
            budget.open = true;
            budget.deadline = performance.now() + WaterPolygonEntityVisualizer.SHORE_BAKE_BUDGET_MS;
            const b = budget;
            queueMicrotask( () => { b.open = false; } );
        }
        return budget.deadline;
    }

    /**
     * 揃うのを待って作り直す回数の上限。
     *
     * 揃えたタイルで汀線の分類が変わると格子の範囲も変わり、そこのタイルがまた足りなく
     * なるので、1 回では揃わないことがある (東京湾の既定カメラで 2 回)。上限は、いつまでも
     * 届かないタイルを待ち続けないためのもの。
     */
    private static readonly SHORE_DEM_ROUNDS_MAX = 4;

    private _shore_mlocs_tmp = GeoMath.createVector3();
    private _shore_gocs_tmp = GeoMath.createVector3();
    private _shore_geo_tmp = new GeoPoint();
    private _shore_m_tmp = GeoMath.createMatrix();

    /**
     * うねりの進行方向を汀線マップの east/north 基底へ射影する。
     *
     * どの岸に波が立つかを決めるのに使う。マップと同じ基底に揃えないと
     * 内積の符号が意味を持たない。
     */
    private _shoreWaveDir2D( map: WaterShoreMap, d: Vector2 ): Vector2
    {
        // マップ原点での MLOCS -> GOCS でうねりの向きを世界座標へ
        this._shore_geo_tmp.setFromGocs( map.origin_gocs );
        const m = this._shore_geo_tmp.getMlocsToGocsMatrix( this._shore_m_tmp );
        NatureUtil.calcWaveVectorInMLOCS(
            this._water_painter.getWaveDirectionAngleDegree(), 1.0, this._shore_mlocs_tmp );
        const g = GeoMath.transformDirection_A( m, this._shore_mlocs_tmp, this._shore_gocs_tmp );

        d[0] = GeoMath.dot3( g, map.east_gocs );
        d[1] = GeoMath.dot3( g, map.north_gocs );
        const l = Math.hypot( d[0], d[1] );
        if ( l > 1e-6 ) { d[0] /= l; d[1] /= l; }
        return d;
    }


    /**
     * 水面全体の中心を求め直す。
     *
     * カメラから最も近いポリゴンの中心を採る。遠いポリゴンで基準が動くと、
     * 見ている水面の泡がずれる。
     *
     * setPrimitiveProperties から 1 フレームに何度も呼ばれるので、メッシュが
     * 変わったときとカメラが動いたときだけ計算する。
     */
    private _updateWaterPolygonsCenter( camera: Camera ): void
    {
        if ( !this._center_dirty && this._center_camera
             && NatureUtil.isMatrixSame( camera.view_to_gocs,
                                         this._center_camera.view_to_gocs ) ) {
            return;
        }
        if ( !this._center_camera ) {
            this._center_camera = new Camera( camera.canvas_size );
        }
        this._center_camera.copyViewParameters( camera );
        this._center_dirty = false;

        const center = this._water_polygons_center;
        const cam = camera.view_to_gocs;
        let best = Number.MAX_VALUE;
        for ( const c of this._water_polygon_centers.values() ) {
            const dx = c[0] - cam[12], dy = c[1] - cam[13], dz = c[2] - cam[14];
            const d2 = dx * dx + dy * dy + dz * dz;
            if ( d2 < best ) {
                best = d2;
                center[0] = c[0]; center[1] = c[1]; center[2] = c[2];
            }
        }
    }


    /**
     * @internal
     */
    getWaterPainter(): WaterPainter
    {
        return this._water_painter;
    }

}


namespace WaterPolygonEntityVisualizer {


/**
 * 汀線マップを数フレームに分けて作る仕事。
 *
 * @internal
 */
export interface ShoreJob {
    entities: WaterPolygonEntity[];
    all_water: ArrayLike<number>[][];
    terrains: ( WaterShoreMap.Terrain | undefined )[];
    shore_segments: WaterShoreMap.ShoreSegments;
    /** 次に作るポリゴン。 */
    index: number;
    /** 作っている途中のポリゴン。 */
    steps: Generator<void, WaterShoreMap | null, void> | null;
    maps: Map<WaterPolygonEntity, WaterShoreMap>;
    /** DEM が揃っていなくても作り切るか。 */
    keep_partial: boolean;
}



/**
 * @enum
 * 水域プリセットの列挙型
 *
 * {@link WaterPolygonEntityVisualizer.applyPreset} に指定する値の型である。
 *
 * 物理量 (風速・吹送距離・流速・濁り・急峻度・水底の色) と効果の倍率の組み合わせを、
 * 代表的な水域ぶん用意する。場所が決めるもの (海底の求め方、風と流れの向き) は含まない。
 */
export const Preset = Enum({

    /** 内海。湾や瀬戸のように陸に囲まれた海。弱い風で、白波は風速に任せる */
    INNER_SEA: "inner_sea",

    /** 湖・池。風が育つ距離が短く、濁っていて、白波が立たない */
    LAKE: "lake",

    /** 川。流れが支配する。風波はほとんど立たない */
    RIVER: "river",

    /** 外洋。うねりが大きく、白波が立つ */
    OPEN_SEA: "open_sea",

});
export type Preset = EnumType<typeof Preset>;


/**
 * {@link WaterPolygonEntityVisualizer.applyPreset} に渡せる見た目の設定値。
 *
 * setter/property と同じ語彙で揃えたバンドル用の型である (全フィールド optional)。
 * 指定したフィールドだけが、対応する setter と同じ検証 (clamp・非有限値の無視) を
 * 通して適用される。省略したフィールドは現在値のまま変わらない。
 *
 * ライブラリ組み込みの {@link WaterPolygonEntityVisualizer.PRESETS} だけでなく、
 * 利用者が自作したバンドルを {@link WaterPolygonEntityVisualizer.applyPreset} へ
 * 直接渡す用途も想定している。
 *
 * どのフィールドもほかのフィールドを書き換えないので、同じ値の組なら、まとめて渡しても
 * 1 つずつ setter を呼んでも、どの順でも結果は同じになる。
 */
export interface PresetValues {

    /** 海面から 10m の風速 (m/s)。@see {@link WaterPolygonEntityVisualizer.setWindSpeed} */
    wind_speed?: number,

    /** 風が吹いていく向き (Degrees、東 0、北 90)。@see {@link WaterPolygonEntityVisualizer.setWindAngleDegree} */
    wind_angle_degree?: number,

    /** 吹送距離 (m)。@see {@link WaterPolygonEntityVisualizer.setWindFetch} */
    wind_fetch?: number,

    /** 表層の流れの速さ (m/s)。@see {@link WaterPolygonEntityVisualizer.setCurrentSpeed} */
    current_speed?: number,

    /** 流れていく向き (Degrees、東 0、北 90)。@see {@link WaterPolygonEntityVisualizer.setCurrentAngleDegree} */
    current_angle_degree?: number,

    /** @see {@link WaterPolygonEntityVisualizer.setWaveSteepness} */
    wave_steepness?: number,

    /** @see {@link WaterPolygonEntityVisualizer.setWaterTurbidity} */
    water_turbidity?: number,

    /**
     * 海底の求め方。場所が決めるものなので、ライブラリ組み込みプリセットには
     * 含まれない (自作バンドルで水域と一緒に指定できるよう型には含めている)。
     *
     * @see {@link WaterPolygonEntityVisualizer.setSeabed}
     */
    seabed?: Seabed,

    /** 仮想海底の勾配。@see {@link WaterPolygonEntityVisualizer.setSeabedSlope} */
    seabed_slope?: number,

    /** @see {@link WaterPolygonEntityVisualizer.setSeabedSandColor} */
    seabed_sand_color?: Vector3,

    /** @see {@link WaterPolygonEntityVisualizer.setSeabedRockColor} */
    seabed_rock_color?: Vector3,

    /** @see {@link WaterPolygonEntityVisualizer.setWaveHeightScale} */
    wave_height_scale?: number,

    /** @see {@link WaterPolygonEntityVisualizer.setWhitecapScale} */
    whitecap_scale?: number,

    /** @see {@link WaterPolygonEntityVisualizer.setShoreBreakScale} */
    shore_break_scale?: number,

    /** @see {@link WaterPolygonEntityVisualizer.setRefractionScale} */
    refraction_scale?: number,

    /** @see {@link WaterPolygonEntityVisualizer.setCausticsScale} */
    caustics_scale?: number,

    /** @see {@link WaterPolygonEntityVisualizer.setReflectionScale} */
    reflection_scale?: number,

    /** @see {@link WaterPolygonEntityVisualizer.setSpecularScale} */
    specular_scale?: number,

    /** @see {@link WaterPolygonEntityVisualizer.setFoamLifeScale} */
    foam_life_scale?: number,

}

/**
 * 水域プリセット ({@link WaterPolygonEntityVisualizer.Preset}) ごとの適用値。
 *
 * 凍結済みの読み出し専用テーブル。
 */
export const PRESETS: Readonly<Record<Preset, Readonly<PresetValues>>> = WaterProfile.PRESETS;


/**
 * @enum
 * 汀線マップの可視化モードの列挙型。{@link WaterPolygonEntityVisualizer.setDebugView} で使う。
 *
 * @internal
 */
export const DebugView = Enum({

    /** 通常描画 */
    NONE: "none",

    /** 岸までの距離。陸は赤、岸で黄、飽和で青。16 m ごとに等高線 */
    SHORE_DISTANCE: "shore_distance",

    /** 岸への向き (RG) と一貫性 (B が明るいほど低い) */
    SHORE_DIRECTION: "shore_direction",

    /** 水深。不明は紫、浅い所は緑、深い所は濃い青。1 m ごとに等高線 */
    SHORE_DEPTH: "shore_depth",

    /** タイルの割り当て (層ごとの色)。タイルが無い所は濃い青、マップの外は灰 */
    SHORE_TILES: "shore_tiles",

});
/** @internal */
export type DebugView = EnumType<typeof DebugView>;


/**
 * {@link DebugView} に対応するシェーダーの u_debug_view。
 *
 * @internal
 */
export const DEBUG_VIEW_CODE: Readonly<Record<DebugView, number>> = Object.freeze({
    none: 0,
    shore_distance: 1,
    shore_direction: 2,
    shore_depth: 3,
    shore_tiles: 4,
});


/**
 * 海底の求め方。{@link WaterShoreMap.Seabed} の再輸出。
 */
export const Seabed = WaterShoreMap.Seabed;
export type Seabed = WaterShoreMap.Seabed;


/**
 * @enum
 * 水面の描画品質の列挙型
 *
 * {@link WaterPolygonEntityVisualizer.setQuality} に指定する値の型である。
 *
 * 止めるのは負荷の大きい経路 (画面空間反射・コースティクス・泡の履歴・屈折・
 * 汀線波・波の場の評価コスト) だけで、水域の性格 (風・波・濁り) は見た目
 * プリセット ({@link WaterPolygonEntityVisualizer.Preset}) の領分。品質は設定された
 * 値を書き換えずに描くかどうかを決めるだけなので、両者を当てる順序は結果に
 * 影響しない。
 *
 * 値は {@link Atmosphere.Quality} と同じ 4 語。
 */
export const Quality = Enum({

    /**
     * 低スペック GPU 向け。水面の追加機能をすべて止める。屈折も汀線波も泡も出さない。
     * 波の評価も 6 本まで絞り、Gerstner の自己変位 (最も重い経路) を止める。
     */
    MINIMAL: "minimal",

    /**
     * スマートフォン向け。
     *
     * コースティクス・泡の履歴・汀線波・屈折を止める。画面空間反射は 20 ステップまで
     * 残す (これより少ないステップ数は反射が穴だらけになる)。白波はその場の判定だけで
     * 出す。波は 8 本まで、自己変位は止める。
     */
    LOW: "low",

    /**
     * タブレット / 統合 GPU 向け。
     *
     * 屈折・汀線波・泡の履歴 (256px / 10Hz) を使い、コースティクスは止める。
     * 画面空間反射は 20 ステップで頭打ち。波は 12 本まで、自己変位は止める
     * (見た目の急峻度は保たれる)。
     */
    MEDIUM: "medium",

    /**
     * デスクトップ GPU 向け。
     *
     * すべて有効。泡の履歴 512px / 20Hz、
     * 画面空間反射は設定したステップ数 (既定 40)。波は 16 本、Gerstner の自己変位も解く。
     */
    HIGH: "high",

});
export type Quality = EnumType<typeof Quality>;


/**
 * {@link WaterPolygonEntityVisualizer.setQuality} が品質ごとに止める機能。
 *
 * @internal
 */
export type QualityValues = WaterFeatures.QualityValues;


/**
 * 追加パスが作ったマップを水面シェーダーへ渡す器。
 *
 * @internal
 */
export type BakeProperty = NonNullable<WaterMaterial.WaterMaterialProperty["foam"]>;


/**
 * 汀線マップを水面シェーダーへ渡す器。
 *
 * @internal
 */
export type ShoreProperty = NonNullable<WaterMaterial.WaterMaterialProperty["shore"]>;


/**
 * @enum
 * 水域の種類の列挙型
 *
 * {@link WaterPolygonEntityVisualizer.Option.usage} に指定する値の型である。
 *
 * 岸辺と外洋では要る情報が違う。岸辺は汀線までの距離・浅水砕波・水底の集光
 * といった数百 m の帯の話で、外洋は大きなうねりと空の反射と太陽光条の話。
 * 同じパイプラインで両方を賄おうとすると、岸辺の精度を落とすか外洋で無駄な
 * 負荷を払うかのどちらかになるので、Visualizer 単位で分ける。
 *
 * 水域の種類は生成時に決める。持つバッファそのものが変わるため、後から切り替える
 * 手段は用意しない。
 */
export const Usage = Enum({

    /**
     * 岸辺・近海。
     *
     * 汀線マップ、コースティクス、画面空間反射をすべて使う。
     */
    SHORE: "shore",

    /**
     * 外洋。
     *
     * 汀線マップとコースティクスを持たず、反射は空 (SkyView LUT) と太陽の
     * 鏡面だけにする。映り込む物が視界に無いので、画面空間の探索は当たらない
     * ままステップ数ぶんの深度テクスチャ読みを払うだけになる。泡マップは品質に依らず
     * 256px。どの品質・どの setter・どの水域プリセットでもこれらは戻らない
     * (設定した値は残るが描かない)。
     */
    OFFSHORE: "offshore",

});
export type Usage = EnumType<typeof Usage>;


/**
 * {@link WaterPolygonEntityVisualizer} の生成オプション
 */
export interface Option {
    /** 水域の種類。既定 {@link Usage.SHORE}。後から変えられない。 */
    usage?: Usage

    /**
     * 海底の求め方。既定 {@link Seabed.VIRTUAL}。
     *
     * 水域が海か内陸かは後から変わらないので、ここで決める。
     * {@link WaterPolygonEntityVisualizer.setSeabed} でも変えられるが、汀線マップを
     * 作り直すことになる (水面を読み込んだ後に呼ぶと 2 回作る)。
     */
    seabed?: Seabed

    /**
     * 仮想海底の勾配 (水平距離に対する深さの比)。0 より大きい値。既定 0.02 (砂浜の 2% 相当)。
     *
     * {@link Seabed.VIRTUAL} と、{@link Seabed.MIXED} が仮想へ回したセルで、
     * 岸からの距離にこの値を掛けて水深とする。汀線マップに書き込むので、
     * 海底の求め方と同じく初期化時に決める。
     */
    seabed_slope?: number

    /**
     * 構築時に当てる見た目。既定は当てない (各 setter の既定値のまま)。
     *
     * {@link WaterPolygonEntityVisualizer.applyPreset} と同じものを受ける。
     * 見た目は後からいくらでも変えられるので、ここで渡すのは最初の 1 回を
     * 省く近道でしか無い。水域の種類 {@link Usage.OFFSHORE} と組み合わせても、外洋が
     * 持たない機能 (集光・汀線際の泡) は描かれない。
     */
    preset?: Preset | PresetValues
}


}   // namespace WaterPolygonEntityVisualizer


export default WaterPolygonEntityVisualizer;
