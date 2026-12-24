import { AtmosphereLightingMode } from "../AtmosphereLighting";
import GeoMath, { GeoPoint, Orientation, type Matrix, type Vector3 } from "../GeoMath";
import type Device from "../gpu/Device";
import { MaprayError, LogCode, LogLevel, markOnce, forgetOnce, describeValue } from "../MaprayError";
import { MAX_SH_DEGREE, type SplatData } from "./SplatData";
import { createSplatGpuResources, destroySplatGpuResources,
         type SplatGpuResources, type SplatRenderParameters } from "./SplatSource";
import { splat_worker_client } from "./SplatWorkerClient";
import { Enum, type EnumType } from "../util/type";


/**
 * 3D Gaussian Splatting のデータ 1 つ
 *
 * PLY (3D Gaussian Splatting の学習コードが出力する形式)・SPZ・glb (`KHR_gaussian_splatting`) を読み、地球上の指定した位置に置いて描く。
 * {@link GaussianSplatCollection.add} で作って viewer に加えると描かれる。アプリは生成しない。
 *
 * WebGPU バックエンド ({@link mapray.Viewer.Backend | Viewer.Backend.WEBGPU}) でだけ描かれる。WebGL2 では描かれず、警告のログが出る。
 *
 * ```ts
 * const splat = viewer.gaussian_splat_collection.add( {
 *     url:    "https://example.com/site.spz",
 *     origin: new mapray.GeoPoint( 139.7, 35.6, 40 ),
 * } );
 * await splat.ready;
 * ```
 *
 * @experimental
 */
class GaussianSplat {

    /**
     * @param options - 読み込むデータと置き方
     * @param log     - 問題の出力先
     *
     * @throws RangeError   `format`・`up_axis` が定義外の値のとき
     * @throws MaprayError  `data` が無く、`url` が空文字列のとき (`invalid_value`)
     * @throws Error        `url` と `data` のどちらも無いとき、またはファイル形式が決まらないとき
     *
     * @internal
     */
    constructor( options: GaussianSplat.Option, log: MaprayError.Handler )
    {
        if ( options.url === undefined && options.data === undefined ) {
            throw new Error( "GaussianSplat needs either url or data" );
        }
        if ( options.data === undefined && options.url === "" ) {
            throw new MaprayError( LogCode.INVALID_VALUE, "the splat URL is empty", { feature: URL_FEATURE } );
        }
        const format = options.format ?? GaussianSplat.formatOf( options.url );
        checkEnum( "format", GaussianSplat.Format, format );
        if ( options.up_axis !== undefined ) checkEnum( "up_axis", GaussianSplat.UpAxis, options.up_axis );

        this._log         = log;
        this._origin      = options.origin.clone();
        this._orientation = options.orientation?.clone() ?? new Orientation();
        this._scale       = options.scale ?? 1;
        this._up_axis     = options.up_axis ?? GaussianSplat.UpAxis.NEGATIVE_Y;
        this._visibility  = true;
        this._opacity_scale   = 1;
        this._sh_degree       = MAX_SH_DEGREE;
        this._clip_box = null;
        this._point_size = 0;
        this._atm_lighting_mode = AtmosphereLightingMode.INHERIT;
        this._min_contribution = GaussianSplat.DEFAULT_MIN_CONTRIBUTION;
        this._lod_density = GaussianSplat.DEFAULT_LOD_DENSITY;
        this._status = GaussianSplat.Status.LOADING;
        this._data   = null;
        this._gpu    = null;
        this._matrix_dirty = true;
        this._object_to_gocs = GeoMath.createMatrix();
        this._gocs_to_object = GeoMath.createMatrix();

        this.ready = this._load( options, format );
        // 待たない呼び出し側で未処理の拒否にならないようにする。失敗は status と ready で分かる
        this.ready.catch( () => {} );
    }


    /**
     * 読み込みが終わると解決する
     *
     * 失敗すると {@link mapray.MaprayError} で拒否され、viewer のログ ({@link mapray.Viewer.addEventListenerForLog}) にも出る。
     * {@link GaussianSplat.Option.request_init} の `signal` で取り消したときは、`signal` の `reason` (既定では `AbortError` の `DOMException`) で拒否され、
     * ログには出ない ({@link GaussianSplat.Status.CANCELED})。読み込み中に取り除いたときは、読み込みを取り消して解決する。
     * 読み込みの worker は全 viewer で 1 本なので、worker が落ちると、そのとき読み込み中のほかの splat もまとめて失敗する。
     */
    readonly ready: Promise<void>;


    /** 読み込みの状態 */
    get status(): GaussianSplat.Status { return this._status; }


    /** splat の数。読み込みが終わるまでと、取り除いた後は 0 */
    get count(): number { return this._data?.count ?? 0; }


    /**
     * 読み込んだ SH の次数
     *
     * ファイルの次数と {@link GaussianSplat.Option.max_sh_degree} の小さい方。読み込みが終わるまでと、取り除いた後は 0。
     */
    get data_sh_degree(): number { return this._data?.sh_degree ?? 0; }


    /**
     * 画面上の 1 画素あたりに描く splat の数の目安 (簡易 LoD)
     *
     * データはチャンクに分けてあり、チャンクの中は描く優先度 (不透明度 × 大きさ) の順に並ぶ。画面上で小さく写るチャンクほど
     * 先頭から少ない数だけを描く。下げると速くなるが、遠景が疎になる。`Infinity` で全部描く。0 なら何も描かない。
     *
     * 0 以上の値をとる。負の値のときは 0、NaN のときは {@link GaussianSplat.DEFAULT_LOD_DENSITY} として描き、警告のログを出す。
     *
     * @defaultValue {@link GaussianSplat.DEFAULT_LOD_DENSITY}
     *
     * @experimental
     */
    get lod_density(): number { return this._lod_density; }

    /**
     * {@link lod_density} を設定する
     *
     * @param value - 画面上の 1 画素あたりに描く splat の数の目安
     *
     * @experimental
     */
    setLodDensity( value: number ): void { this._lod_density = value; }


    /**
     * 直前のフレームで描く対象にした splat の数 (画面の外や不透明度の下限で落とす前)
     *
     * @experimental
     */
    get drawn_count(): number { return this._gpu?.lod.total ?? 0; }


    /**
     * {@link drawn_count} を 0 にする
     *
     * @internal
     */
    resetDrawnCount(): void
    {
        if ( this._gpu !== null ) this._gpu.lod.total = 0;
    }


    /**
     * 描く splat の、絵への寄与の下限 [px²]
     *
     * 寄与は不透明度 × 画面上のガウスの総量 (2π × 2 軸の標準偏差の積)。これ未満の splat を間引き、
     * 残した splat を減らした割合だけ広げる。大きくすると描く数が減り、薄く小さい splat が重なる所の絵が粗くなる。0 以下なら寄与では間引かない。
     * 有限でないときは {@link GaussianSplat.DEFAULT_MIN_CONTRIBUTION} として描き、警告のログを出す。
     *
     * @defaultValue {@link GaussianSplat.DEFAULT_MIN_CONTRIBUTION}
     *
     * @internal
     */
    get min_contribution(): number { return this._min_contribution; }

    /**
     * {@link min_contribution} を設定する
     *
     * @param value - 絵への寄与の下限 [px²]
     *
     * @internal
     */
    setMinContribution( value: number ): void { this._min_contribution = value; }


    /**
     * 点として描くときの点の直径 (Pixels)。0 以下なら splat として描く
     *
     * 0 より大きいと、各 splat の中心にこの大きさの円を splat の色 (SH を含む) で不透明に描く。薄い splat も不透明な点になる。
     *
     * 有限の値をとる。有限でない値のときは 0 として描き、警告のログを出す。
     *
     * @defaultValue 0
     */
    get point_size(): number { return this._point_size; }

    /**
     * {@link point_size} を設定する
     *
     * @param size - 点の直径 (Pixels)
     */
    setPointSize( size: number ): void { this._point_size = size; }


    /**
     * 大気ライティングのモード
     *
     * - {@link mapray.AtmosphereLightingMode.INHERIT}: viewer.atmosphere の既定 (Atmosphere.setDefaultLightingMode) に従う
     * - AUTO / PHYSICAL: 天頂を法線とみなして太陽と空の光で照らし、遠景のかすみを重ねる
     * - SIMPLE: 照らすだけで、かすみを重ねない
     * - OFF: 大気を掛けず、データの色をそのまま出す
     *
     * 点群と違い、AUTO は PHYSICAL になる。かすみは splat ごとに 1 回だけ計算し、画面を埋めても重くならないため。
     * 大気が無効なときは、モードによらずデータの色をそのまま出す。
     *
     * @defaultValue {@link mapray.AtmosphereLightingMode.INHERIT}
     */
    get atmosphere_lighting_mode(): AtmosphereLightingMode { return this._atm_lighting_mode; }

    /**
     * {@link atmosphere_lighting_mode} を設定する
     *
     * @param mode - 大気ライティングのモード
     *
     * @throws RangeError  定義外の値のとき
     */
    setAtmosphereLightingMode( mode: AtmosphereLightingMode ): void
    {
        checkEnum( "atmosphere_lighting_mode", AtmosphereLightingMode, mode );
        this._atm_lighting_mode = mode;
    }


    /**
     * splat の位置の範囲 ({@link Box} と同じ座標系)
     *
     * @param dst - 結果を代入するボックス
     *
     * @return `dst`。読み込みが終わるまでと、取り除いた後は `null` を返し、`dst` は変えない
     */
    getBounds( dst: GaussianSplat.Box ): GaussianSplat.Box | null
    {
        const data = this._data;
        return data !== null ? assignBox( dst, data.bounds_min, data.bounds_max ) : null;
    }


    /**
     * 切り抜きのボックス。`null` なら切り抜かない
     *
     * 中心がボックスの外にある splat を描かない。撮影範囲の外の浮遊ノイズや空を表す splat を消すのに使う。
     * splat の位置の座標系 ({@link Box}) で決めるので、置き方 ({@link setOrigin} など) を変えても切る範囲は変わらない。
     *
     * @param dst - 結果を代入するボックス
     *
     * @return `dst`。切り抜かないときは `null` を返し、`dst` は変えない
     *
     * @defaultValue null
     *
     * @internal
     */
    getClipBox( dst: GaussianSplat.Box ): GaussianSplat.Box | null
    {
        const box = this._clip_box;
        return box !== null ? assignBox( dst, box.min, box.max ) : null;
    }

    /**
     * 切り抜きのボックスを設定する ({@link getClipBox})
     *
     * 渡したボックスは複製して持つ。
     *
     * @param box - splat の位置の座標系 ({@link Box}) のボックス。`null` なら切り抜かない
     *
     * @internal
     */
    setClipBox( box: GaussianSplat.Box | null ): void
    {
        this._clip_box = box !== null ? { min: [ box.min[0], box.min[1], box.min[2] ],
                                          max: [ box.max[0], box.max[1], box.max[2] ] } : null;
    }


    /** 読み込みに失敗したときの理由。失敗していなければ `null` */
    get error(): string | null { return this._error; }


    /**
     * 表示するか
     *
     * @defaultValue true
     */
    get visibility(): boolean { return this._visibility; }

    /**
     * {@link visibility} を設定する
     *
     * @param visibility - 表示するなら `true`
     */
    setVisibility( visibility: boolean ): void { this._visibility = visibility; }


    /**
     * 原点 (元データの座標系の原点を置く位置)
     *
     * 経度・緯度・高さは有限の値をとる。どれかが有限でないときは描かず、エラーのログを出す。
     *
     * @param dst - 結果を代入する位置
     */
    getOrigin( dst: GeoPoint ): GeoPoint { return dst.assign( this._origin ); }

    /**
     * 原点を設定する ({@link getOrigin})
     *
     * @param origin - 元データの座標系の原点を置く位置
     */
    setOrigin( origin: GeoPoint ): void
    {
        this._origin.assign( origin );
        this._matrix_dirty = true;
    }


    /**
     * 向き (原点の東・北・上に対する)
     *
     * heading・tilt・roll は有限の値をとる。どれかが有限でないときは描かず、エラーのログを出す。
     *
     * @param dst - 結果を代入する向き
     */
    getOrientation( dst: Orientation ): Orientation { return dst.assign( this._orientation ); }

    /**
     * 向きを設定する ({@link getOrientation})
     *
     * @param orientation - 原点の東・北・上に対する向き
     */
    setOrientation( orientation: Orientation ): void
    {
        this._orientation.assign( orientation );
        this._matrix_dirty = true;
    }


    /**
     * 拡大率 (元データの 1 単位が何メートルか)
     *
     * 0 でない有限の値をとる。負の値は鏡像にする。0 や有限でない値のときは 1 として置き、警告のログを出す。
     *
     * @defaultValue 1
     */
    get scale(): number { return this._scale; }

    /**
     * {@link scale} を設定する
     *
     * @param scale - 元データの 1 単位が何メートルか
     */
    setScale( scale: number ): void
    {
        this._scale = scale;
        this._matrix_dirty = true;
    }


    /**
     * 元データのどの軸が上か
     *
     * @defaultValue {@link GaussianSplat.UpAxis.NEGATIVE_Y}
     */
    get up_axis(): GaussianSplat.UpAxis { return this._up_axis; }

    /**
     * {@link up_axis} を設定する
     *
     * @param up_axis - 元データの上の軸
     *
     * @throws RangeError  定義外の値のとき
     */
    setUpAxis( up_axis: GaussianSplat.UpAxis ): void
    {
        checkEnum( "up_axis", GaussianSplat.UpAxis, up_axis );
        this._up_axis = up_axis;
        this._matrix_dirty = true;
    }


    /**
     * 不透明度に掛ける倍率
     *
     * 掛けた後の不透明度は 1 で止まる。大きくすると、各 splat が半透明のぼかしではなく不透明な楕円に近づく。
     * 0 以下にすると何も描かれない。有限でないときは 1 として描き、警告のログを出す。
     *
     * @defaultValue 1
     *
     * @internal
     */
    get opacity_scale(): number { return this._opacity_scale; }

    /**
     * {@link opacity_scale} を設定する
     *
     * @param value - 不透明度に掛ける倍率
     *
     * @internal
     */
    setOpacityScale( value: number ): void { this._opacity_scale = value; }


    /**
     * 評価する SH の次数
     *
     * 0 以上の値をとり、小数は切り捨てる。データが持つ次数 ({@link data_sh_degree}) を超える値は、データの次数として扱う。
     * 負の値のときは 0、NaN のときは 3 として描き、警告のログを出す。
     *
     * @defaultValue 3
     */
    get sh_degree(): number { return this._sh_degree; }

    /**
     * {@link sh_degree} を設定する
     *
     * @param degree - 評価する SH の次数
     */
    setShDegree( degree: number ): void { this._sh_degree = degree; }


    /**
     * splat の位置の座標系 ({@link Box}) から GOCS への変換行列
     *
     * @param dst - 結果を代入する行列
     */
    getObjectToGocsMatrix( dst: Matrix ): Matrix
    {
        this._updateMatrix();
        return GeoMath.copyMatrix( this._object_to_gocs, dst );
    }


    /**
     * GOCS の位置を splat の位置の座標系 ({@link Box}) へ
     *
     * @internal
     */
    gocsToObject( position: Vector3, dst: Vector3 ): Vector3
    {
        this._updateMatrix();
        const m = this._gocs_to_object;
        const x = position[0], y = position[1], z = position[2];
        dst[0] = m[0] * x + m[4] * y + m[ 8] * z + m[12];
        dst[1] = m[1] * x + m[5] * y + m[ 9] * z + m[13];
        dst[2] = m[2] * x + m[6] * y + m[10] * z + m[14];
        return dst;
    }


    /**
     * 描画に使う GPU のバッファ。描けない状態なら `null`
     *
     * 最初に呼ばれたときに作る。
     *
     * @internal
     */
    gpuResources( device: Device ): SplatGpuResources | null
    {
        const data = this._data;
        if ( data === null || this._status !== GaussianSplat.Status.READY ) return null;
        // 変換行列が NaN だと LoD が選ぶ数も NaN になり、前処理のディスパッチが失敗するうえ、描く数の予算にも NaN が残る
        if ( !this._checkPlacement() ) return null;

        if ( this._gpu === null ) {
            this._gpu = createSplatGpuResources( device, data );
            // CPU 側の配列は大きいので持ち続けない
            this._data = { ...data, splats: new Uint32Array( 0 ), sh: null };
        }
        return this._gpu;
    }


    /**
     * GPU のバッファと読み込んだデータを手放し、もう描けない状態にする
     *
     * 読み込み中なら、ファイルの取得と worker での読み込みを取り消す。worker が読んでいる最中なら、読み終えたデータを捨てる。
     *
     * @internal
     */
    dispose(): void
    {
        this._abort.abort();
        if ( this._gpu !== null ) {
            destroySplatGpuResources( this._gpu );
            this._gpu = null;
        }
        this._data   = null;
        this._status = GaussianSplat.Status.DISPOSED;
    }


    /**
     * 描画のときの値
     *
     * @internal
     */
    get render_parameters(): SplatRenderParameters
    {
        const opacity_scale = this._opacity_scale;
        const opacity_ok = this._checkValue( OPACITY_SCALE_FEATURE, Number.isFinite( Math.fround( opacity_scale ) ),
                                             () => `opacity scale ${opacity_scale} is not finite; using 1` );
        const point_size = this._point_size;
        const point_ok = this._checkValue( POINT_SIZE_FEATURE, Number.isFinite( Math.fround( point_size ) ),
                                           () => `point size ${point_size} is not finite; drawing splats` );
        const degree = this._sh_degree;
        const degree_ok = this._checkValue( SH_DEGREE_FEATURE, degree >= 0,
                                            () => `SH degree ${degree} is not a number from 0; using ${Number.isNaN( degree ) ? MAX_SH_DEGREE : 0}` );
        const used_degree = degree_ok ? Math.floor( degree ) : ( Number.isNaN( degree ) ? MAX_SH_DEGREE : 0 );
        const density = this._lod_density;
        const density_ok = this._checkValue( LOD_DENSITY_FEATURE, density >= 0,
            () => `LoD density ${density} is not a number from 0; using ${density < 0 ? 0 : GaussianSplat.DEFAULT_LOD_DENSITY}` );
        const contribution = this._min_contribution;
        const contribution_ok = this._checkValue( MIN_CONTRIBUTION_FEATURE, Number.isFinite( contribution ),
            () => `minimum contribution ${contribution} is not finite; using ${GaussianSplat.DEFAULT_MIN_CONTRIBUTION}` );
        return {
            opacity_scale:    opacity_ok ? opacity_scale : 1,
            sh_degree:        Math.min( used_degree, this.data_sh_degree ),
            antialiased:      this._data?.antialiased ?? false,
            linear_color:     this._data?.linear_color ?? false,
            clip_box:         this._clip_box,
            point_size:       point_ok ? point_size : 0,
            atmosphere_lighting_mode: this._atm_lighting_mode,
            min_contribution: contribution_ok ? contribution : GaussianSplat.DEFAULT_MIN_CONTRIBUTION,
            lod_density:      density_ok ? density : ( density < 0 ? 0 : GaussianSplat.DEFAULT_LOD_DENSITY ),
        };
    }


    /**
     * 値が使えるかを見て、使えなければログを 1 回出す。使えるようになったら、また使えなくなったときに出し直す
     */
    private _checkValue( feature: string, valid: boolean, message: () => string, level: LogLevel = LogLevel.WARNING ): boolean
    {
        if ( valid ) {
            forgetOnce( this, feature );
            return true;
        }
        if ( markOnce( this, feature ) ) {
            this._log( new MaprayError( LogCode.INVALID_VALUE, message(), { level, feature, target: this } ) );
        }
        return false;
    }


    /** 原点と向きが有限かを見る。どちらかが有限でなければ全体を描かないので、ログは error にする */
    private _checkPlacement(): boolean
    {
        const o = this._origin;
        const origin_ok = this._checkValue( ORIGIN_FEATURE,
            Number.isFinite( o.longitude ) && Number.isFinite( o.latitude ) && Number.isFinite( o.altitude ),
            () => `origin (${o.longitude}, ${o.latitude}, ${o.altitude}) is not finite; the splats are not drawn`, LogLevel.ERROR );
        const r = this._orientation;
        const orientation_ok = this._checkValue( ORIENTATION_FEATURE,
            Number.isFinite( r.heading ) && Number.isFinite( r.tilt ) && Number.isFinite( r.roll ),
            () => `orientation (${r.heading}, ${r.tilt}, ${r.roll}) is not finite; the splats are not drawn`, LogLevel.ERROR );
        return origin_ok && orientation_ok;
    }


    private async _load( option: GaussianSplat.Option, format: GaussianSplat.Format ): Promise<void>
    {
        // 最初の await より前に読み、警告を追加したときに出す (取り除いた後には出さない)
        const max_sh_degree = this._maxShDegreeOf( option );
        const signal = this._abort.signal;
        const detach = followSignal( option.request_init?.signal, this._abort );
        try {
            let buffer: ArrayBuffer;
            if ( option.data !== undefined ) {
                // 呼び出し側の配列を worker へ移すと使えなくなるので複製する
                buffer = option.data.slice( 0 );
            }
            else {
                buffer = await fetchSplatFile( option.url!, { ...option.request_init, signal } );
            }
            const data = await splat_worker_client.load( format, buffer, max_sh_degree, signal );
            if ( this._status === GaussianSplat.Status.DISPOSED ) return;
            this._data   = data;
            this._status = GaussianSplat.Status.READY;
            this._matrix_dirty = true;
        }
        catch ( error ) {
            // 取り除くと読み込みを取り消すので、そこで終わったものは失敗にしない
            if ( this._status === GaussianSplat.Status.DISPOSED ) return;
            if ( signal.aborted || ( error instanceof DOMException && error.name === "AbortError" ) ) {
                this._status = GaussianSplat.Status.CANCELED;
                throw error;
            }
            const failure = new MaprayError( MaprayError.codeOf( error, LogCode.PARSE_ERROR ), MaprayError.messageOf( error ),
                { level: LogLevel.ERROR, feature: error instanceof MaprayError ? error.feature : undefined, url: option.url, target: this } );
            this._error = failure.message;
            this._status = GaussianSplat.Status.FAILED;
            this._log( failure );
            throw failure;
        }
        finally {
            detach();
        }
    }


    private _maxShDegreeOf( option: GaussianSplat.Option ): number
    {
        const degree = option.max_sh_degree ?? MAX_SH_DEGREE;
        if ( degree >= 0 ) return Math.min( MAX_SH_DEGREE, Math.floor( degree ) );
        const used = Number.isNaN( degree ) ? MAX_SH_DEGREE : 0;
        this._log( new MaprayError( LogCode.INVALID_VALUE, `max SH degree ${degree} is not a number from 0; using ${used}`,
                                    { level: LogLevel.WARNING, feature: MAX_SH_DEGREE_FEATURE, target: this } ) );
        return used;
    }


    private _updateMatrix(): void
    {
        const scale = this._scale;
        const scale_ok = this._checkValue( SCALE_FEATURE, scale !== 0 && Number.isFinite( scale ),
                                           () => `scale ${scale} is zero or not finite; using 1` );
        if ( !this._matrix_dirty ) return;
        this._matrix_dirty = false;

        const mlocs = this._origin.getMlocsToGocsMatrix( MATRIX_A );
        const s = scale_ok ? scale : 1;
        const orient = this._orientation.getTransformMatrix( [ s, s, s ], MATRIX_B );
        const local = GeoMath.mul_AA( mlocs, orient, MATRIX_C );
        const transform = this._data?.transform;
        if ( transform != null ) {
            const file_to_gocs = GeoMath.mul_AA( local, GaussianSplat.basisOf( this._up_axis ), MATRIX_A );
            GeoMath.mul_AA( file_to_gocs, transform, this._object_to_gocs );
        }
        else {
            GeoMath.mul_AA( local, GaussianSplat.basisOf( this._up_axis ), this._object_to_gocs );
        }
        GeoMath.inverse_A( this._object_to_gocs, this._gocs_to_object );
    }


    private readonly _log: MaprayError.Handler;
    private readonly _origin: GeoPoint;
    private readonly _orientation: Orientation;
    private _scale: number;
    private _up_axis: GaussianSplat.UpAxis;
    private _visibility: boolean;
    private _opacity_scale: number;
    private _sh_degree: number;
    private _clip_box: GaussianSplat.Box | null;
    private _point_size: number;
    private _atm_lighting_mode: AtmosphereLightingMode;
    private _min_contribution: number;
    private _lod_density: number;
    private _status: GaussianSplat.Status;
    private _error: string | null = null;
    /** 取り除いたときに読み込みを取り消す */
    private readonly _abort = new AbortController();
    private _data: SplatData | null;
    private _gpu: SplatGpuResources | null;
    private _matrix_dirty: boolean;
    private readonly _object_to_gocs: Matrix;
    private readonly _gocs_to_object: Matrix;

}


/**
 * `source` が取り消されたら `target` も取り消す
 *
 * @return 監視をやめる関数
 */
function followSignal( source: AbortSignal | null | undefined, target: AbortController ): () => void
{
    if ( source == null ) return () => {};
    if ( source.aborted ) {
        target.abort( source.reason );
        return () => {};
    }
    const onAbort = () => target.abort( source.reason );
    source.addEventListener( "abort", onAbort, { once: true } );
    return () => source.removeEventListener( "abort", onAbort );
}


async function fetchSplatFile( url: string, init: RequestInit ): Promise<ArrayBuffer>
{
    let response: Response;
    try {
        response = await fetch( url, init );
    }
    catch ( error ) {
        throw fetchFailure( url, error, init.signal );
    }
    if ( !response.ok ) {
        throw new MaprayError( LogCode.FETCH_ERROR, `failed to fetch the splat file (HTTP ${response.status})`, { url } );
    }
    try {
        return await response.arrayBuffer();
    }
    catch ( error ) {
        throw fetchFailure( url, error, init.signal );
    }
}


function fetchFailure( url: string, error: unknown, signal: AbortSignal | null | undefined ): unknown
{
    // 本文の読み込み中に取り消すと、signal の reason でなく AbortError で拒否されることがある
    if ( signal?.aborted ) return signal.reason;
    if ( error instanceof DOMException && error.name === "AbortError" ) return error;
    return new MaprayError( LogCode.FETCH_ERROR, `failed to fetch the splat file: ${MaprayError.messageOf( error )}`, { url } );
}


function checkEnum( name: string, values: object, value: unknown ): void
{
    const allowed = Object.values( values ) as unknown[];
    if ( !allowed.includes( value ) ) {
        throw new RangeError( `${name} must be one of ${allowed.map( describeValue ).join( ", " )}: ${describeValue( value )}` );
    }
}


function assignBox( dst: GaussianSplat.Box, min: readonly number[], max: readonly number[] ): GaussianSplat.Box
{
    for ( let i = 0; i < 3; ++i ) {
        dst.min[i] = min[i];
        dst.max[i] = max[i];
    }
    return dst;
}


const OPACITY_SCALE_FEATURE = "GaussianSplat.setOpacityScale()";
const POINT_SIZE_FEATURE    = "GaussianSplat.setPointSize()";
const SH_DEGREE_FEATURE     = "GaussianSplat.setShDegree()";
const SCALE_FEATURE         = "GaussianSplat.setScale()";
const ORIGIN_FEATURE        = "GaussianSplat.setOrigin()";
const ORIENTATION_FEATURE   = "GaussianSplat.setOrientation()";
const LOD_DENSITY_FEATURE   = "GaussianSplat.setLodDensity()";
const MIN_CONTRIBUTION_FEATURE = "GaussianSplat.setMinContribution()";
const MAX_SH_DEGREE_FEATURE = "GaussianSplat.Option.max_sh_degree";
const URL_FEATURE           = "GaussianSplat.Option.url";


const MATRIX_A = GeoMath.createMatrix();
const MATRIX_B = GeoMath.createMatrix();
const MATRIX_C = GeoMath.createMatrix();


/**
 * @experimental
 */
namespace GaussianSplat {


/**
 * 描く splat の絵への寄与の下限の既定値 [px²]
 *
 * @internal
 */
export const DEFAULT_MIN_CONTRIBUTION = 0.1;

/**
 * 画面上の 1 画素あたりに描く splat の数の目安の既定値
 *
 * @experimental
 */
export const DEFAULT_LOD_DENSITY = 2;

/**
 * {@link GaussianSplat} の生成オプション
 *
 * `url` か `data` のどちらかを指定する。
 *
 * @experimental
 */
export interface Option {

    /** 読み込むファイルの URL */
    url?: string;

    /** ファイルの中身。`url` の代わりに使う */
    data?: ArrayBuffer;

    /** ファイル形式。`data` を使うときは必須。`url` では、省略すると拡張子 (`.ply`・`.spz`) で決める */
    format?: Format;

    /** `url` を取得するときの `fetch` のオプション */
    request_init?: RequestInit;

    /** 元データの座標系の原点を置く位置 */
    origin: GeoPoint;

    /** 向き (原点の東・北・上に対する) @defaultValue 回転なし */
    orientation?: Orientation;

    /** 元データの 1 単位が何メートルか ({@link GaussianSplat.scale}) @defaultValue 1 */
    scale?: number;

    /** 元データのどの軸が上か @defaultValue {@link UpAxis.NEGATIVE_Y} */
    up_axis?: UpAxis;

    /**
     * 読み込む SH の次数の上限
     *
     * これより上の係数は捨てる。GPU のメモリを節約したいときに下げる。
     *
     * 0 以上の値をとり、小数は切り捨てる。3 を超える値は 3 として扱う。負の値のときは 0、NaN のときは 3 として読み、警告のログを出す。
     *
     * @defaultValue 3
     */
    max_sh_degree?: number;

}


/**
 * 元データのどの軸が上か
 *
 * 元データの座標系は、x が右・y が下・z が前 (3D Gaussian Splatting の学習ツールの PLY と同じ) として扱う。
 * SPZ は読み込み時にこの座標系へそろえる。
 * glb はシーンの座標系 (y が上) の +x を右・+z を後ろとして、この座標系へそろえる (3D Tiles が glTF を置く向きと同じ)。
 * このため glb は既定の {@link UpAxis.NEGATIVE_Y} のままで、シーンの +y が上になる。
 *
 * @experimental
 */
export const UpAxis = Enum({
    /** −y が上 (学習ツールの多くの出力) */
    NEGATIVE_Y: "negative-y",
    /** +y が上 */
    POSITIVE_Y: "positive-y",
    /** +z が上 */
    POSITIVE_Z: "positive-z",
    /** −z が上 */
    NEGATIVE_Z: "negative-z",
});

export type UpAxis = EnumType<typeof UpAxis>;


/**
 * 読み込みの状態
 *
 * @experimental
 */
export const Status = Enum({
    /** 読み込み中 */
    LOADING: "loading",
    /** 描ける */
    READY: "ready",
    /**
     * 読み込みに失敗した
     *
     * 読み込みの worker が落ちたときは、そのとき読み込み中の splat がすべてこの状態になる (次の読み込みで worker を作り直す)。
     */
    FAILED: "failed",
    /** コレクションから取り除いた後。GPU のバッファと読み込んだデータを手放していて、もう描けない */
    DISPOSED: "disposed",
    /** {@link Option.request_init} の `signal` で読み込みを取り消した。{@link GaussianSplat.error} は `null` のまま */
    CANCELED: "canceled",
});

export type Status = EnumType<typeof Status>;


/**
 * ファイル形式
 *
 * @experimental
 */
export const Format = Enum({
    /** 3D Gaussian Splatting の学習コードが出力する PLY */
    PLY: "ply",
    /** SPZ */
    SPZ: "spz",
    /** glb (`KHR_gaussian_splatting`) */
    GLB: "glb",
});

export type Format = EnumType<typeof Format>;


/**
 * 元データの座標系から、原点の東・北・上の座標系への回転
 *
 * 上の軸を +z へ、x はそのまま東へ向ける (行列式は常に +1)。
 *
 * @internal
 */
export function basisOf( up_axis: UpAxis ): Matrix
{
    switch ( up_axis ) {
    case UpAxis.NEGATIVE_Y: return BASIS_NEGATIVE_Y;
    case UpAxis.POSITIVE_Y: return BASIS_POSITIVE_Y;
    case UpAxis.POSITIVE_Z: return BASIS_POSITIVE_Z;
    case UpAxis.NEGATIVE_Z: return BASIS_NEGATIVE_Z;
    }
}


// 列ごとに、元データの x, y, z 軸が行き着く東・北・上の向き
const BASIS_NEGATIVE_Y = GeoMath.createMatrix( [ 1, 0, 0, 0,   0, 0, -1, 0,   0,  1, 0, 0,   0, 0, 0, 1 ] );
const BASIS_POSITIVE_Y = GeoMath.createMatrix( [ 1, 0, 0, 0,   0, 0,  1, 0,   0, -1, 0, 0,   0, 0, 0, 1 ] );
const BASIS_POSITIVE_Z = GeoMath.createMatrix( [ 1, 0, 0, 0,   0, 1,  0, 0,   0,  0, 1, 0,   0, 0, 0, 1 ] );
const BASIS_NEGATIVE_Z = GeoMath.createMatrix( [ 1, 0, 0, 0,   0, -1, 0, 0,   0,  0, -1, 0,  0, 0, 0, 1 ] );


/**
 * URL の拡張子からファイル形式を決める
 *
 * @internal
 */
export function formatOf( url: string | undefined ): Format
{
    const path = ( url ?? "" ).split( /[?#]/ )[0].toLowerCase();
    if ( path.endsWith( ".ply" ) ) return "ply";
    if ( path.endsWith( ".spz" ) ) return "spz";
    if ( path.endsWith( ".glb" ) ) return "glb";
    throw new Error( `cannot tell the splat file format from the URL '${url}'; specify the format option` );
}


/**
 * 軸に沿った箱 (splat の位置の座標系)
 *
 * PLY と SPZ では元データの座標系 ({@link UpAxis}) と同じ。glb では splat の primitive の座標系 (ノードの変換を掛ける前の glTF の座標系) になる。
 *
 * @experimental
 */
export interface Box {
    /** 最小の角 */
    min: [ number, number, number ];
    /** 最大の角 */
    max: [ number, number, number ];
}


} // namespace GaussianSplat


export default GaussianSplat;
