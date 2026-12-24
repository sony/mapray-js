import mapray from "@mapray/mapray-js";

import GeoMath = mapray.GeoMath;
import GeoPoint = mapray.GeoPoint;



/**
 * 標準 Mapray Viewer
 *
 * コアライブラリのラッパです。
 * マウス操作やキーボード操作など一般的な操作がサポートされます。
 *
 * ```js
 * import mapray from "@mapray/mapray-js";
 * import maprayui from "@mapray/ui";
 *
 * const node = document.getElementById("id"); // HTMLElement要素を取得します
 * const ACCESS_TOKEN = "..."; // 事前に取得した値を指定します。
 *
 * const stdViewer = new maprayui.StandardUIViewer( node, ACCESS_TOKEN );
 *
 * const mtFujiPosition = new mapray.GeoPoint(138.72884, 35.36423, 0);
 *
 * // カメラ視点の変更
 * stdViewer.setCameraPosition({
 *   longitude: mtFujiPosition.longitude,
 *   latitude: mtFujiPosition.latitude - 0.05,
 *   height: mtFujiPosition.altitude + 6000
 * });
 *
 * // カメラ視線先の変更
 * stdViewer.setLookAtPosition({
 *   longitude: mtFujiPosition.longitude,
 *   latitude: mtFujiPosition.latitude,
 *   height: mtFujiPosition.altitude + 3000
 * });
 *
 * const pin = new mapray.MakiPinEntity(stdViewer.viewer.scene)
 * pin.setAltitudeMode( mapray.AltitudeMode.RELATIVE );
 * pin.setMakiId( "mountain-15" );
 * pin.setPosition( mtFujiPosition );
 * stdViewer.addEntity(pin);
 * ```
 */
class StandardUIViewer extends mapray.RenderCallback
{

    private _camera_parameter: StandardUIViewer.CameraParameter & StandardUIViewer.RollPitchYawData & mapray.GeoPointData & {
        clamped_height: number;
    };

    private _last_camera_parameter: StandardUIViewer.CameraParameter & StandardUIViewer.RollPitchYawData & mapray.GeoPointData & {
        clamped_height: number;
    };

    private _operation_mode: StandardUIViewer.OperationMode;

    /** マウスダウンした位置 */
    private _mouse_down_position: [x: number, y: number];

    /** 直前のマウス位置 */
    private _pre_mouse_position: [x: number, y: number];

    /** 回転中心 */
    private _rotate_center?: mapray.Vector3;

    /** 左ドラッグの解き方。掴んだ瞬間に決め、ジェスチャ中は変えない */
    private _translate_grab?: { method: "pan", altitude: number, min_grazing_angle: number } | { method: "look" } | { method: "strafe", position: mapray.Vector3 };

    /** 平行移動の移動量（マウスの移動量） */
    private _translate_drag: mapray.Vector2;

    /** 平行移動の移動量（マウスの移動量） */
    private _translate_eye_drag: mapray.Vector2;

    /** 回転の移動量（マウスの移動量） */
    private _rotate_drag: mapray.Vector2;

    /** 自由回転の移動量（マウスの移動量） */
    private _free_rotate_drag: mapray.Vector2;

    /** 高度変更の移動量（マウスの移動量） */
    private _height_drag: mapray.Vector2;

    /** 視線方向への移動量（ホイールの移動量） */
    private _zoom_wheel: number;

    /** 画角変更の指定回数 */
    private _fovy_key: number;

    /** リセット用の画角 */
    private _default_fov = StandardUIViewer.DEFAULT_CAMERA_PARAMETER.fov;

    /** [px/秒]。ドラッグバッファに混ぜると delta_time を掛ける側が区別できなくなる */
    private _key_velocity: { forward: number, yaw: number };

    /** URLHash更新フラグ */
    private _update_url_hash: boolean;

    private _update_url_hash_backup: boolean;

    /** URLに含む値の桁数(true:全桁, false:桁数制限) */
    private _update_url_hash_full_digits: boolean;

    private _viewer_camera_mode: StandardUIViewer.CameraMode;

    private _animation: mapray.animation.EasyBindingBlock;

    private _updater: mapray.animation.Updater;

    private _curve_move?: mapray.animation.KFLinearCurve;

    private _curve_rotation?: mapray.animation.KFLinearCurve;

    private _flycamera_total_time: number;

    private _flycamera_target_time: number;

    private _flycamera_on_success?: () => void;

    private _controllable: boolean;

    private _altitude_range: { min: number, max: number };

    private _min_zoom_limit: number;

    private _is_underground: boolean;

    private _buf_matrix1: mapray.Matrix;
    private _buf_matrix2: mapray.Matrix;


    /**
     * コンストラクタ
     * @param container         ビューワ作成先のコンテナ（IDまたは要素）
     */
    constructor( container: string | HTMLElement )

    /**
     * コンストラクタ
     * @param container         ビューワ作成先のコンテナ（IDまたは要素）
     * @param options           生成オプション
     */
    constructor( container: string | HTMLElement, options: StandardUIViewer.Option )

    /**
     * コンストラクタ
     * @param container         ビューワ作成先のコンテナ（IDまたは要素）
     * @param token             アクセストークン か APIキー
     */
    constructor( container: string | HTMLElement, token: string )

    /**
     * コンストラクタ
     * @param container         ビューワ作成先のコンテナ（IDまたは要素）
     * @param token             アクセストークン か APIキー
     * @param options           生成オプション
     */
    constructor( container: string | HTMLElement, token: string, options: StandardUIViewer.Option )

    constructor( container: string | HTMLElement, ...args: [] | [StandardUIViewer.Option] | [string] | [string, StandardUIViewer.Option] )
    {
        super();
        while ( args.length > 0 && args[args.length - 1] === undefined ) args.pop();
        let token: string | null;
        let options: StandardUIViewer.Option;
        if      (args.length === 0)          { token = null;    options = {};      }
        else if (args.length === 1) {
            if (typeof args[0] === "string") { token = args[0]; options = {};      }
            else                             { token = null;    options = args[0]; }
        }
        else                                 { token = args[0]; options = args[1]; }

        void this.createViewer( container, token, options ).catch( ( error: unknown ) => {
            // Viewer の初期化失敗は呼び出し側から viewer.init_promise で取得できる。
            if ( !this._viewer ) {
                console.error( error );
            }
        } );

        // カメラパラメータ
        this._camera_parameter = {
            latitude: 0,         // 緯度
            longitude: 0,        // 経度
            height: 0,           // 高度
            clamped_height: 0,   // 補正された高度
            pitch: 0,            // 上下（X軸）回転
            yaw: 0,              // 左右（Z軸）回転
            fov: 0,              // 画角
            near: 0,             // 近接平面距離
            far: 0,              // 遠方平面距離
            roll: 0,
            speed_factor: 2000,
        };

        this._operation_mode = StandardUIViewer.OperationMode.NONE;

        this._mouse_down_position = [0, 0];
        this._pre_mouse_position  = [0, 0];
        this._rotate_center = GeoMath.createVector3();

        this._translate_drag        = GeoMath.createVector2f();
        this._translate_eye_drag    = GeoMath.createVector2f();
        this._rotate_drag           = GeoMath.createVector2f();
        this._free_rotate_drag      = GeoMath.createVector2f();
        this._height_drag           = GeoMath.createVector2f();

        this._zoom_wheel = 0;
        this._fovy_key = 0;

        this._default_fov = StandardUIViewer.DEFAULT_CAMERA_PARAMETER.fov;

        this._key_velocity = { forward: 0, yaw: 0 };

        this._update_url_hash = false;
        this._update_url_hash_backup = false;
        this._update_url_hash_full_digits = false;

        this._last_camera_parameter = {
          latitude: -1,         // 緯度
          longitude: -1,        // 経度
          height: 0,            // 高度
          clamped_height: 0,    // 補正された高度
          pitch: 0,             // 上下（X軸）回転
          yaw: 0,               // 左右（Z軸）回転
          fov: 0,               // 画角
          near: 0,              // 近接平面距離
          far: 0,               // 遠方平面距離
          roll: 0,
          speed_factor: 2000,
        };

        // for FlyCamera
        this._viewer_camera_mode = StandardUIViewer.CameraMode.CAMERA_FREE;
        this._animation = new mapray.animation.EasyBindingBlock();
        this._updater = new mapray.animation.Updater();
        this._flycamera_total_time = 0;
        this._flycamera_target_time = 0;

        this._altitude_range = {
            min: StandardUIViewer.ALTITUDE_RANGE.min,
            max: StandardUIViewer.ALTITUDE_RANGE.max || Number.MAX_VALUE,
        };
        this._min_zoom_limit = StandardUIViewer.DEFAULT_MIN_ZOOM_LIMIT;
        this._is_underground = false;

        this._buf_matrix1 = GeoMath.createMatrix();
        this._buf_matrix2 = GeoMath.createMatrix();

        // カメラパラメータの初期化
        this._initCameraParameter( options );

        this._controllable = true;

        // イベントリスナーの追加
        this._addEventListener();
    }


    /**
     * ビューワの作成
     * @param container                               ビューワ作成先のコンテナ（IDまたは要素）
     * @param token                                   アクセストークン か APIキー
     * @param options                                 生成オプション
     */
    protected async createViewer( container: string | HTMLElement, token: string | null, options: StandardUIViewer.Option = {} ): Promise<void>
    {
        if ( this._viewer ) {
            this.destroy();
        }

        const {
            camera_position,
            lookat_position,
            camera_parameter,
            url_update,
            ...viewer_options
        } = options;
        delete viewer_options.dem_provider;
        delete viewer_options.image_provider;
        delete viewer_options.render_callback;

        const viewer = this._viewer = new mapray.Viewer(
            container, {
                ...viewer_options,
                dem_provider: this.createDemProvider( token, options ),
                image_provider: this.createImageProvider( options ),
                render_callback: this,
            }
        );

        await viewer.init_promise;

        const element = viewer.canvas_element;

        // For getting KeybordEvent
        element.setAttribute( 'tabindex', '0' );
    }


    /**
     * 破棄関数
     */
    destroy(): void
    {
        if ( !this._viewer ) {
            return;
        }

        this._removeEventListener()

        this._viewer.destroy();
    }


    /**
     * ビューワ
     */
    get viewer(): mapray.Viewer
    {
        return this._viewer as mapray.Viewer;
    }


    /**
     * DEMプロバイダの生成
     *
     * @param token        アクセストークン か APIキー
     * @param options      生成オプション
     * @returns            DEMプロバイダ
     */
    protected createDemProvider( token: string | null, options: StandardUIViewer.Option ): mapray.DemProvider
    {
        if ( options.dem_provider ) {
            return options.dem_provider;
        }
        else if ( token ) {
            const cloudApi = new mapray.cloud.CloudApiV2( token );
            return new mapray.StandardDemProvider( cloudApi.getDefaultDemAsResource() );
        }
        else {
            return new mapray.DemProvider( new mapray.FlatDemProvider.Hook() );
        }
    }


    /**
     * 画像プロバイダの生成
     *
     * @param options 生成オプション
     * @returns       画像プロバイダ
     */
    protected createImageProvider( options: StandardUIViewer.Option ): mapray.ImageProvider
    {
        return options.image_provider ?? new mapray.StandardImageProvider( {
            url: "https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/",
            format: "jpg",
            min_level: 2,
            max_level: 18,
            attributions: [
                {
                    display: "国土地理院",
                    link: "https://www.gsi.go.jp/kiban/index.html",
                    logo: "https://resource.mapray.com/third-party/gsi/logo-s.png"
                },
                {
                    display: "NASA",
                    link: "https://lpdaac.usgs.gov/data_access",
                    description: "Images on 世界衛星モザイク画像 obtained from site https://lpdaac.usgs.gov/data_access maintained by the NASA Land Processes Distributed Active Archive Center (LP DAAC), USGS/Earth Resources Observation and Science (EROS) Center, Sioux Falls, South Dakota, (Year). Source of image data product."
                },
                {
                    display: "GSI,TSIC,GEO Grid/AIST",
                    description: "Landsat8画像"
                },
                {
                    display: "courtesy of the U.S. Geological Survey",
                    description: "Landsat8画像"
                },
                {
                    display: "GEBCO",
                    description: "海底地形"
                },
                {
                    display: "© Axelspace",
                    description: "GRUS画像"
                }
            ]
        } );
    }

    /**
     * カメラパラメータの初期化
     *
     * @param options オプション
     */
    private _initCameraParameter( options: StandardUIViewer.Option ): void
    {
        const camera_position = options.camera_position ?? StandardUIViewer.DEFAULT_CAMERA_POSITION;
        const lookat_position = options.lookat_position ?? StandardUIViewer.DEFAULT_LOOKAT_POSITION;
        const camera_parameter = options.camera_parameter ?? StandardUIViewer.DEFAULT_CAMERA_PARAMETER;

        // カメラ位置の設定
        this.setCameraPosition( camera_position );

        //　注視点位置の設定
        this.setLookAtPosition( lookat_position );

        // カメラパラメータの設定
        this.setCameraParameter( camera_parameter );

        // カメラ姿勢の確定
        this.updateCamera();
    }


    /**
     * URL Hash 書き換え機能を有効にします。
     * カメラ移動時に自動的に URL Hash を書き換えます。
     * @param readUrlOnStart true の場合、関数呼び出し時に URL Hash で示される位置に移動します。
     */
    enableURLUpdate( readUrlOnStart: boolean ): void
    {
        if ( readUrlOnStart ) {
            this._restoreCameraParameterFromHash();
        }
        this._update_url_hash = true;
    }


    /**
     * URL Hash 書き換え機能を無効にします。
     */
    disableURLUpdate(): void
    {
        this._update_url_hash = false;
    }


    /**
     * URLHash変更イベント処理
     */
     private _onHashChange(): void
     {
         this._restoreCameraParameterFromHash();
     }


     /**
      * URL Hashの値を取得し、カメラ位置を更新します。
      */
     private _restoreCameraParameterFromHash(): void
     {
         const param = this.getCameraParameterFromHash( window.location.hash );
         if ( !param ) {
             return;
         }
         this.setCameraPosition( param.camera_position );
         this.setLookAtPosition( param.lookat_position, param.yaw );
         this.updateCamera();
     }


    /**
     * URL Hashからカメラパラメータを取り出す。
     * @param urlHash hash string
     * @returns パラメータが不足、不正な場合は undefined
     */
    getCameraParameterFromHash( urlHash: string ): StandardUIViewer.HashCameraParameter | undefined
    {
        if ( urlHash.length < 3 ) {
            return undefined;
        }

        // 先頭の#を削除
        if ( urlHash[0] === "#" ) {
            urlHash = urlHash.slice( 1 );
        }
        const params = urlHash.split( "/" );
        if ( params.length < 2 ) { // 必須項目が不足
            return undefined;
        }

        // 1, 2番目のパラメータは latitude, longitude
        const latitude  = parseFloat( params[0] );
        const longitude = parseFloat( params[1] );
        if ( isNaN( latitude ) || isNaN( longitude ) ) {
            return undefined;
        }

        // パラメータの解析
        const paramMap: { [key: string]: number } = {};
        for ( let i = 2; i < params.length; i++ ) {
            const param = params[i];
            const key = param.slice( -1 );
            const value = parseFloat( param.slice( 0, -1 ) );
            if ( isNaN( value ) ) {
                continue;
            }
            paramMap[key] = value;
        }

        const altitude = paramMap["a"] !== undefined ? paramMap["a"] : 8000.0;
        const range    = paramMap["r"] !== undefined ? paramMap["r"] : 1000.0;
        const tilt     = paramMap["t"] !== undefined ? paramMap["t"] : 0.0;
        const heading  = paramMap["h"] !== undefined ? paramMap["h"] : 0.0;

        const tilt_rad    = tilt * GeoMath.DEGREE;
        const camera_z    = range * Math.cos( tilt_rad );
        const flat_length = range * Math.sin( tilt_rad );

        const camera_geoPoint = this._getOffsetPoint( longitude, latitude, flat_length, heading, new GeoPoint() );

        return {
            camera_position: {
                height: altitude + camera_z,
                longitude: camera_geoPoint.longitude,
                latitude: camera_geoPoint.latitude,
            },
            lookat_position: {
                height: altitude,
                longitude: longitude,
                latitude: latitude,
            },
            yaw: heading,
        };
    }


    /**
     * イベントリスナーの追加
     */
    private _addEventListener(): void
    {
        const canvas = this.viewer.canvas_element;

        this._onBlur = this._onBlur.bind( this );
        this._onCanvasBlur = this._onCanvasBlur.bind( this );
        this._onMouseDown = this._onMouseDown.bind( this );
        this._onMouseMove = this._onMouseMove.bind( this );
        this._onMouseUp = this._onMouseUp.bind( this );
        this._onMouseWheel = this._onMouseWheel.bind( this );
        this._onKeyDown = this._onKeyDown.bind( this );
        this._onKeyUp = this._onKeyUp.bind( this );
        this._onHashChange = this._onHashChange.bind( this );
        this._onContextMenu = this._onContextMenu.bind( this );

        window.addEventListener( "blur", this._onBlur, { passive: false } );
        canvas.addEventListener( "blur", this._onCanvasBlur, { passive: true } );
        canvas.addEventListener( "mousedown", this._onMouseDown, { passive: true } );
        canvas.addEventListener( "mousemove", this._onMouseMove, { passive: true } );
        document.addEventListener( "mousemove", this._onMouseMove, { capture: true } );
        canvas.addEventListener( "mouseup", this._onMouseUp, { passive: true } );
        document.addEventListener( "mouseup", this._onMouseUp, { capture: false } );
        canvas.addEventListener( "wheel", this._onMouseWheel, { passive : false } );
        canvas.addEventListener( "keydown", this._onKeyDown, { capture: false, passive: false } );
        canvas.addEventListener( "keyup", this._onKeyUp, { passive: true } );
        canvas.addEventListener( "contextmenu", this._onContextMenu, { passive: false } );
        window.addEventListener( "hashchange", this._onHashChange, { passive: false } );
    }


    /**
     * イベントリスナーの削除
     */
    private _removeEventListener(): void
    {
        const canvas = this.viewer.canvas_element;
        window.removeEventListener( "blur", this._onBlur, { passive: false } as EventListenerOptions );
        canvas.removeEventListener( "blur", this._onCanvasBlur, { passive: true } as EventListenerOptions );
        canvas.removeEventListener( "mousedown", this._onMouseDown, { passive: true } as EventListenerOptions );
        canvas.removeEventListener( "mousemove", this._onMouseMove, { passive: true } as EventListenerOptions );
        document.removeEventListener( "mousemove", this._onMouseMove, { capture: true } as EventListenerOptions );
        canvas.removeEventListener( "mouseup", this._onMouseUp, { passive: true } as EventListenerOptions );
        document.removeEventListener( "mouseup", this._onMouseUp, { capture: false } as EventListenerOptions );
        canvas.removeEventListener( "wheel", this._onMouseWheel, { passive : false } as EventListenerOptions );
        canvas.removeEventListener( "keydown", this._onKeyDown, { capture: false, passive: false } as EventListenerOptions );
        canvas.removeEventListener( "keyup", this._onKeyUp, { passive: true } as EventListenerOptions );
        canvas.removeEventListener( "contextmenu", this._onContextMenu, { passive: false } as EventListenerOptions );
        window.removeEventListener( "hashchange", this._onHashChange, { passive: false } as EventListenerOptions );
    }


    /**
     * レンダリングループ開始の処理
     */
    override onStart(): void
    {

    }


    /**
     * レンダリングループ終了の処理
     */
    override onStop(): void
    {

    }

    /**
     * フレームレンダリング前の処理
     *
     * - 値の計算
     *   - {@link updateTranslation}：longitude, latitude, heightの計算
     *   - {@link updateRotation}：roll, pitch, yawの計算
     * - 値の適用
     *   - {@link updateClipPlane}：near, farの更新
     *   - {@link updateCamera}：カメラ姿勢を
     *
     * ただし、フライカメラが動作している間は上記処理は停止されます。
     *
     * @param delta_time  全フレームからの経過時間（秒）
     */
    override onUpdateFrame( delta_time: number ): void
    {
        if ( this._viewer_camera_mode === StandardUIViewer.CameraMode.CAMERA_FLY ) {
            this.updateFlyCamera( delta_time );
        }
        else {
            if ( this._controllable ) {
                // マウス等の操作量をカメラパラメータへ反映
                this.updateTranslation( delta_time );   // 平行移動
                this.updateRotation( delta_time );      // 回転
                this.updateFreeRotation( delta_time );  // 自由回転
                this.updateTranslationOfHeight();       // 高さ変更
                this.updateTranslationOfEyeDirection(); // 視線方向移動
                this.updateFovy();                      // 画角変更
            }

            GEO_POINT_BUF.longitude = this._camera_parameter.longitude;
            GEO_POINT_BUF.latitude = this._camera_parameter.latitude;
            const groundElevation = this.viewer.getElevation( GEO_POINT_BUF, true );

            this._correctAltitude( groundElevation ); // カメラ拘束条件を適用

            // この時点でカメラ位置・方向が確定

            this._is_underground = this._camera_parameter.height < groundElevation + StandardUIViewer.ALTITUDE_RANGE.min;

            this.updateClipPlane( groundElevation ); // クリップ範囲の更新

            this.onUpdateCameraParameter(); // カメラパラメータ更新後の処理

            this.updateCamera(); // カメラパラメータを適用
        }
    }

    /**
     * カメラの位置・向きの更新
     */
    protected updateCamera(): void
    {
        const camera = this.viewer.camera;

        const mat1 = this._buf_matrix1;
        const mat2 = this._buf_matrix2;

        // 補正された高度を利用する
        const camera_geoPoint = new GeoPoint( this._camera_parameter.longitude, this._camera_parameter.latitude, this._camera_parameter.clamped_height );

        const pitch_matrix = GeoMath.rotation_matrix( [1, 0, 0], this._camera_parameter.pitch, mat1 ); // using => mat1
        const yaw_matrix   = GeoMath.rotation_matrix( [0, 0, 1], this._camera_parameter.yaw, mat2 ); // using => mat1, mat2
        const eye_matrix   = GeoMath.mul_AA( yaw_matrix, pitch_matrix, mat2 ); // using => mat2

        const camera_matrix = camera_geoPoint.getMlocsToGocsMatrix( mat1 ); // using => mat1, mat2
        GeoMath.mul_AA( camera_matrix, eye_matrix, camera.view_to_gocs );

        camera.fov = this._camera_parameter.fov;

        camera.near = this._camera_parameter.near;
        camera.far = this._camera_parameter.far;

        // URL書き換え
        this._updateURLHash();
    }


    /**
     * アドレスバーの URL Hash の更新
     */
    private _updateURLHash(): void
    {
      if ( !this._update_url_hash || this._hasPendingInput() ) {
          return;
      }
      const changed = (
          ( this._last_camera_parameter.latitude !== this._camera_parameter.latitude ) ||
          ( this._last_camera_parameter.longitude !== this._camera_parameter.longitude ) ||
          ( this._last_camera_parameter.clamped_height !== this._camera_parameter.clamped_height ) ||
          ( this._last_camera_parameter.pitch !== this._camera_parameter.pitch ) ||
          ( this._last_camera_parameter.yaw !== this._camera_parameter.yaw )
      );
      if ( changed ) {
          const new_hash = this.createCameraParameterHash();
          this._last_camera_parameter.latitude = this._camera_parameter.latitude;
          this._last_camera_parameter.longitude = this._camera_parameter.longitude;
          this._last_camera_parameter.clamped_height = this._camera_parameter.clamped_height;
          this._last_camera_parameter.pitch = this._camera_parameter.pitch;
          this._last_camera_parameter.yaw = this._camera_parameter.yaw;

          if ( new_hash ) {
              if ( window.location.hash !== new_hash ) {
                history.replaceState(null, window.location.hash, new_hash);
              }
          }
      }
    }


    /**
     * 現在のカメラ情報から URL Hash string を取得
     * @returns Hash Stringが生成できないときは undefined
     */
    createCameraParameterHash(): string | undefined
    {
        const viewer = this.viewer;

        // 注視点
        // 画面中央を移動基準にする
        const center_position = GeoMath.createVector2( this._canvasCenter() );

        // レイと地表の交点を求める
        const pickResult = viewer.pick( center_position, { get_b3d_detail: false } );
        if ( !pickResult ) {
            return undefined;
        }
        const cross_point = pickResult.position;
        const cross_geoPoint = new mapray.GeoPoint();
        cross_geoPoint.setFromGocs( cross_point );

        // カメラ位置と交点の距離を求める
        const camera = viewer.camera;
        const length = GeoMath.length3(GeoMath.createVector3([
              camera.view_to_gocs[12] - cross_point[0],
              camera.view_to_gocs[13] - cross_point[1],
              camera.view_to_gocs[14] - cross_point[2],
        ]));

        // URLの生成
        const lat = cross_geoPoint.latitude;
        const lon = cross_geoPoint.longitude;
        const alt = cross_geoPoint.altitude;
        const tilt = this._camera_parameter.pitch;
        const range = length;
        const heading = this._camera_parameter.yaw;
        return "#" + (
          this._update_url_hash_full_digits ? (
            lat + "/" + lon + "/" + alt + "a/" +
            tilt + "t/" + range + "r/" + heading + "h"
          ):
          (
            lat.toFixed(10) + "/" + lon.toFixed(10) + "/" + alt.toFixed(5) + "a/" +
            tilt.toFixed(5) + "t/" + range.toFixed(5) + "r/" + heading.toFixed(5) + "h"
          )
        );
    }



    /**
     * クリップ範囲の更新
     */
    protected updateClipPlane( groundElevation: number ): void
    {
        const camera_height_from_ground = Math.abs( this._camera_parameter.clamped_height - groundElevation );

        this._camera_parameter.near = Math.max( Math.max( 1.0, camera_height_from_ground ) * StandardUIViewer.NEAR_FACTOR, StandardUIViewer.MINIMUM_NEAR );
        this._camera_parameter.far = Math.max( this._camera_parameter.near * StandardUIViewer.FAR_FACTOR, StandardUIViewer.MINIMUM_FAR );
    }


    /**
     * 高度の補正（地表面以下にならないようにする）
     */
    private _correctAltitude( groundElevation: number ): void
    {
        this._camera_parameter.clamped_height = GeoMath.clamp( this._camera_parameter.height, groundElevation + this._altitude_range.min, groundElevation + this._altitude_range.max );
    }


    /**
     * 地下部分が視界に入るかを判定する（近似的な計算）。
     *
     * カメラ位置が地表面より下である場合と、地表面からカメラ位置までの距離が 2m 以下である場合に `true` を返します。
     *
     * @see {@link setCameraAltitudeRange}
     * @experimental
     */
    isUnderground(): boolean
    {
        return this._is_underground;
    }


    /**
     * カメラパラメータが確定してから呼ばれる
     *
     * @experimental
     */
    protected onUpdateCameraParameter(): void
    {
        if ( this._is_underground ) {
            this.viewer.setGroundBackSideVisibility( true );
            this.viewer.setGroundEdgeVisibility( false );
        }
        else {
            this.viewer.setGroundBackSideVisibility( false );
            this.viewer.setGroundEdgeVisibility( true );
        }
    }


    /**
     * カメラ高度の移動可能範囲を指定します
     * 
     * @param min 下限
     * @param max 上限（省略可）
     */
    setCameraAltitudeRange( min: number, max: number = Number.MAX_VALUE ): void
    {
        if ( min > max ) throw new Error( "Illegal Argument" );
        this._altitude_range.min = min;
        this._altitude_range.max = max;

        GEO_POINT_BUF.longitude = this._camera_parameter.longitude;
        GEO_POINT_BUF.latitude = this._camera_parameter.latitude;
        const groundElevation = this.viewer.getElevation( GEO_POINT_BUF );
        this._correctAltitude( groundElevation );
    }


    /**
     * カメラズームイン操作で近づくことのできる最小距離[m]を設定します。
     * 設定後のズームイン操作で有効になります。
     *
     * @param min_zoom_limit 最小距離
     * @experimental
     */
    setCameraZoomLimit( min_zoom_limit: number ): void
    {
        this._min_zoom_limit = min_zoom_limit;
    }


    /**
     * 操作系のイベントをリセットする
     */
    resetOpEvent(): void
    {
        this._resetEventParameter();
    }


    /**
     * フォーカスが外れた時のイベント
     *
     * @param event  イベントデータ
     */
    onBlur( event: Event ): void
    {
        this._resetEventParameter();
    }


    /**
     * フォーカスが外れた時のイベント
     *
     * @param event  イベントデータ
     */
    private _onBlur( event: Event ): void
    {
        this.onBlur( event );
    }


    /**
     * 回転中心をスクリーン座標から決める。
     *
     * pick (地形・建物等への正確なヒット) を第一候補、外れた場合は視線と地球楕円体
     * (海面高度の球近似) の交点をフォールバックにする。空をクリックした等でどちらも
     * 取れないときは、そのドラッグを自由回転 (FREE_ROTATE) に切り替える。
     * 中心が無いままだと {@link updateRotation} がドラッグ量を毎フレーム捨てて
     * 「ドラッグしてもカメラが動かない」状態になるため。
     */
    private _setRotateCenterFromScreen( screen_position: [x: number, y: number] ): void
    {
        const pickResult = this.viewer.pick( screen_position, { get_b3d_detail: false } );
        this._rotate_center = pickResult
            ? pickResult.position
            : this._rayEllipsoidIntersection( screen_position );
        if ( !this._rotate_center ) {
            this._operation_mode = StandardUIViewer.OperationMode.FREE_ROTATE;
        }
    }


    /**
     * スクリーン座標の視線と地球楕円体 (海面高度の球近似) の交点 (GOCS) を求める。
     * 前方に交点がない場合は undefined。
     */
    private _rayEllipsoidIntersection( screen_position: [x: number, y: number] ): mapray.Vector3 | undefined
    {
        const ray = this.viewer.camera.getRay( GeoMath.createVector2( screen_position ) );
        const r   = GeoMath.EARTH_RADIUS;
        const b   = GeoMath.dot3( ray.position, ray.direction );
        const c   = GeoMath.lengthSquared3( ray.position ) - r * r;
        const d   = b * b - c;
        if ( d < 0.0 ) return undefined;      // 球と交差しない (空方向)
        const t = -b - Math.sqrt( d );
        if ( t <= 0.0 ) return undefined;     // 交点がカメラの背後 (地平線より上を向いている)
        return GeoMath.createVector3([
            ray.position[0] + ray.direction[0] * t,
            ray.position[1] + ray.direction[1] * t,
            ray.position[2] + ray.direction[2] * t,
        ]);
    }


    /**
     * canvas のフォーカスが外れた時のイベント
     *
     * keyup は canvas にしか来ないので、フォーカスがドキュメント内の他の要素へ
     * 移ると押しっぱなしの速度が解除されないまま残る。window の blur は
     * ドキュメント内のフォーカス移動では発火しないため、これを拾う必要がある。
     *
     * マウスの状態は document の mouseup で解除されるので触らない。ここで
     * _resetEventParameter を呼ぶと、ボタンを押したままフォーカスが外れた
     * ときに進行中のジェスチャが中断される
     */
    private _onCanvasBlur(): void
    {
        this._key_velocity.forward = 0;
        this._key_velocity.yaw = 0;
    }


    /**
     * マウスを押した時のイベント
     *
     * @param point 要素上の座標
     * @param event  マウスイベントデータ
     */
    onMouseDown( point: [x: number, y: number], event: MouseEvent ): void
    {
        this._mouse_down_position = point;
        this._pre_mouse_position = point;

        // 左ボタン
        if ( event.button === 0 ) {
            if ( event.shiftKey ) {
                this._operation_mode = StandardUIViewer.OperationMode.ROTATE;
                this._setRotateCenterFromScreen( this._mouse_down_position );
            }
            else if ( event.ctrlKey ) {
                this._operation_mode = StandardUIViewer.OperationMode.FREE_ROTATE;
            }
            else {
                this._operation_mode = StandardUIViewer.OperationMode.TRANSLATE;
            }
        }
        // 中ボタン
        else if ( event.button === 1 ) {
            this._operation_mode = StandardUIViewer.OperationMode.ROTATE;
            this._setRotateCenterFromScreen( this._mouse_down_position );
        }
        // 右ボタン
        else if ( event.button === 2 ) {
            this._operation_mode = (
                event.shiftKey ? StandardUIViewer.OperationMode.HEIGHT_TRANSLATE:
                    StandardUIViewer.OperationMode.EYE_TRANSLATE
            );
        }
    }


    /**
     * 右クリックメニューを無効化するイベント
     *
     * @param event  マウスイベントデータ
     */
    private _onContextMenu( event: MouseEvent ): void
    {
        event.preventDefault();
    }


    /**
     * マウスを押した時のイベント
     *
     * @param event  マウスイベントデータ
     */
    private _onMouseDown( event: MouseEvent ): void
    {
        const point = this._mousePos( this.viewer.canvas_element, event );
        this.onMouseDown( point, event );
    }


    /**
     * マウスを動かした時のイベント
     *
     * @param point 要素上の座標
     * @param event  マウスイベントデータ
     */
    onMouseMove( point: [x: number, y: number], event: MouseEvent ): void
    {
        const mouse_position = point;

        //　平行移動
        if ( this._operation_mode === StandardUIViewer.OperationMode.TRANSLATE ) {
            this._translate_drag[0] += mouse_position[0] - this._pre_mouse_position[0];
            this._translate_drag[1] += mouse_position[1] - this._pre_mouse_position[1];
        }
        //　回転移動
        else if ( this._operation_mode === StandardUIViewer.OperationMode.ROTATE ) {
            this._rotate_drag[0] += mouse_position[0] - this._pre_mouse_position[0];
            this._rotate_drag[1] += mouse_position[1] - this._pre_mouse_position[1];
        }
        else if ( this._operation_mode === StandardUIViewer.OperationMode.FREE_ROTATE ) {
            this._free_rotate_drag[0] += mouse_position[0] - this._pre_mouse_position[0];
            this._free_rotate_drag[1] += mouse_position[1] - this._pre_mouse_position[1];
        }
        // 高度変更
        else if ( this._operation_mode === StandardUIViewer.OperationMode.HEIGHT_TRANSLATE ) {
            // 横方向は平行移動する
            this._translate_drag[0] += mouse_position[0] - this._pre_mouse_position[0];
            this._height_drag[1] += mouse_position[1] - this._pre_mouse_position[1];
        }
        else if ( this._operation_mode === StandardUIViewer.OperationMode.EYE_TRANSLATE ) {
            this._translate_eye_drag[1] += mouse_position[1] - this._pre_mouse_position[1];
        }

        // マウス位置の更新
        this._pre_mouse_position = mouse_position;

    }


    /**
     * マウスを動かした時のイベント
     *
     * @param event  マウスイベントデータ
     */
    private _onMouseMove( event: MouseEvent ): void
    {
        const point = this._mousePos( this.viewer.canvas_element, event );
        this.onMouseMove( point, event );
    }


    /**
     * マウスを上げた時のイベント
     *
     * @param point 要素上の座標
     * @param event  マウスイベントデータ
     */
    onMouseUp( point: [x: number, y: number], event: MouseEvent ): void
    {
        this._resetEventParameter();
    }


    /**
     * マウスを上げた時のイベント
     *
     * @param  event  マウスイベントデータ
     */
    private _onMouseUp( event: MouseEvent ): void
    {
        const point = this._mousePos( this.viewer.canvas_element, event );
        this.onMouseUp( point, event );
    }


    /**
     * マウスホイールを動かした時のイベント
     *
     * @param point 要素上の座標
     * @param event ホイールイベント
     */
    onMouseWheel( point: [x: number, y: number], event: WheelEvent ): void
    {
        event.preventDefault();

        if ( this._viewer_camera_mode != StandardUIViewer.CameraMode.CAMERA_FREE ) {
            return;
        }

        this._mouse_down_position = point;

        const zoom = -1 * Math.sign( event.deltaY ) * Math.ceil( Math.abs( event.deltaY ) / 100 );

        this._zoom_wheel += zoom;
    }


    /**
     * マウスホイールを動かした時のイベント
     */
    private _onMouseWheel( event: WheelEvent ): void
    {
        const point = this._mousePos( this.viewer.canvas_element, event );
        this.onMouseWheel( point, event );
    }


    /**
     * キーを押した時のイベント
     */
    onKeyDown( event: KeyboardEvent ): void
    {
        switch( event.key )
        {
            // [c] 画角の拡大
            case "c":
            case "C":
                this._fovy_key = 1;
                break;

            // [z] 画角の縮小
            case "z":
            case "Z":
                this._fovy_key = -1;
                break;

            // [x] 画角の初期化
            case "x":
            case "X":
                this._camera_parameter.fov = this._default_fov;
                break;

            // ↑ 前進
            case "ArrowUp":
                event.preventDefault();
                this._key_velocity.forward = KEY_VELOCITY;
                break;

            // ↓ 後退
            case "ArrowDown":
                event.preventDefault();
                this._key_velocity.forward = -KEY_VELOCITY;
                break;

            // ← 左回転
            case "ArrowLeft":
                event.preventDefault();
                this._key_velocity.yaw = KEY_VELOCITY;
                break;

            case "ArrowRight":
                event.preventDefault();
                this._key_velocity.yaw = -KEY_VELOCITY;
                break;
        }
    }


    /**
     * キーを押した時のイベント
     */
    private _onKeyDown( event: KeyboardEvent ): void
    {
        this.onKeyDown( event );
    }


    /**
     * キーを挙げた時のイベント
     */
    onKeyUp( event: KeyboardEvent ): void
    {
        switch ( event.key )
        {
            // [c] 画角の拡大 / [z] 画角の縮小
            case "c":
            case "C":
            case "z":
            case "Z":
                this._fovy_key = 0;
                break;

            // ↑ 前進 / ↓ 後退
            case "ArrowUp":
            case "ArrowDown":
                this._key_velocity.forward = 0;
                break;

            // ← 左回転 / → 右回転
            case "ArrowLeft":
            case "ArrowRight":
                this._key_velocity.yaw = 0;
                break;
        }
    }


    /**
     * キーを挙げた時のイベント
     *
     * @param event
     */
    private _onKeyUp( event: KeyboardEvent ): void
    {
        this.onKeyUp( event );
    }


    /**
     * イベントパラメータの初期化
     */
    private _resetEventParameter(): void
    {
        this._translate_drag[0] = 0;
        this._translate_drag[1] = 0;

        this._rotate_drag[0] = 0;
        this._rotate_drag[1] = 0;

        this._free_rotate_drag[0] = 0;
        this._free_rotate_drag[1] = 0;

        this._height_drag[0] = 0;
        this._height_drag[1] = 0;

        this._translate_eye_drag[0] = 0;
        this._translate_eye_drag[1] = 0;

        this._zoom_wheel = 0;
        this._fovy_key = 0;

        // 押しっぱなしのキーは OS のリピートが次の keydown で復帰させる
        this._key_velocity.forward = 0;
        this._key_velocity.yaw = 0;

        this._translate_grab = undefined;

        this._operation_mode = StandardUIViewer.OperationMode.NONE;
    }


    private _hasPendingInput(): boolean
    {
        return (
            this._operation_mode !== StandardUIViewer.OperationMode.NONE ||
            this._key_velocity.forward !== 0 ||
            this._key_velocity.yaw !== 0
        );
    }


    private _cameraPosition(): mapray.Vector3
    {
        const view_to_gocs = this.viewer.camera.view_to_gocs;
        return GeoMath.createVector3( [view_to_gocs[12], view_to_gocs[13], view_to_gocs[14]] );
    }


    /** pick と getRay は CSS ピクセルを取るので、バッファ画素の canvas.width は使えない */
    private _canvasCenter(): [x: number, y: number]
    {
        const canvas = this.viewer.canvas_element;
        return [canvas.clientWidth / 2, canvas.clientHeight / 2];
    }


    /**
     * カメラの平行移動
     */
    protected updateTranslation( delta_time: number ): void
    {
        if ( this._operation_mode === StandardUIViewer.OperationMode.TRANSLATE && this._updateGrabbedTranslation() ) {
            return;
        }

        const viewer = this.viewer;

        const drag_x = this._translate_drag[0];
        const drag_y = this._translate_drag[1] + this._key_velocity.forward * delta_time;

        if ( drag_x !== 0 || drag_y !== 0 ) {
            // ジェスチャ中に画面中央へ移すと、次の mousemove が掴みとの差分ぶん跳ぶ
            const dragging = this._operation_mode !== StandardUIViewer.OperationMode.NONE;
            const origin = dragging ? this._mouse_down_position : this._canvasCenter();

            const end_mouse_position: [x: number, y: number] = [origin[0] + drag_x, origin[1] + drag_y];

            let start_spherical_position: mapray.GeoPoint;
            let end_spherical_position: mapray.GeoPoint;

            // 左ドラッグ中は掴んだときの解き方を使う。毎フレーム pick し直すと、手前へ引く途中で架線などカメラより高い点に触れた瞬間に解き方が変わる
            const grab = this._translate_grab ?? this._grabForTranslation( origin );
            if ( grab.method === "look" ) {
                return;
            }
            if ( grab.method === "pan" ) {
                const points = this._panPointsOnSphere( origin, end_mouse_position, grab.altitude, grab.min_grazing_angle );
                if ( !points ) {
                    return;
                }
                [start_spherical_position, end_spherical_position] = points;
            }
            else {
                // カメラより高い点は、キーでは strafe せず両端の pick の差で動かす
                const pickResult_end = viewer.pick( end_mouse_position, { get_b3d_detail: false } );
                if ( !pickResult_end ) {
                    return;
                }
                start_spherical_position = new mapray.GeoPoint().setFromGocs( grab.position );
                end_spherical_position = new mapray.GeoPoint().setFromGocs( pickResult_end.position );
            }

            const delta_latitude = end_spherical_position.latitude - start_spherical_position.latitude;
            const delta_longitude = end_spherical_position.longitude - start_spherical_position.longitude;

            const mouse_to_camera = start_spherical_position.longitude - this._camera_parameter.longitude;
            const mouse_to_camera_deg = mouse_to_camera - 360 * Math.floor( mouse_to_camera / 360 + 0.5);

            this._camera_parameter.latitude += ( Math.abs( mouse_to_camera_deg ) < 90 ) ? -delta_latitude : delta_latitude;
            this._camera_parameter.longitude -= delta_longitude;

            this._translate_drag[0] = 0;
            this._translate_drag[1] = 0;

            if ( dragging ) {
                this._mouse_down_position = this._pre_mouse_position;
            }
        }
    }


    /**
     * パンの起点と終点のカーソルが、掴んだ高度の球の上で指す位置
     *
     * 止めた後はカーソルの下が掴んだ点より奥になるので、起点も pick ではなく同じ制限をかけたレイで求める
     *
     * @returns カメラが球より下にあるとき、または下限をかけるレイが真上・真下を向いていて方位が決まらないときは undefined
     */
    private _panPointsOnSphere( origin: [x: number, y: number], end: [x: number, y: number], altitude: number, min_grazing_angle: number ): [mapray.GeoPoint, mapray.GeoPoint] | undefined
    {
        const camera = this.viewer.camera;
        const origin_ray = camera.getRay( origin );

        // getRay() の始点は近接平面上なので、終点のレイと共有する始点にはカメラ位置を使う
        const eye = this._cameraPosition();
        const radius = altitude + GeoMath.EARTH_RADIUS;
        if ( GeoMath.length3( eye ) <= radius ) {
            return undefined;
        }

        const start_hit = StandardUIViewer._intersectPanSphere( eye, origin_ray.direction, radius, min_grazing_angle, false );
        let end_hit = StandardUIViewer._intersectPanSphere( eye, camera.getRay( end ).direction, radius, min_grazing_angle, false );

        // 掴んだ点が 1° の線より手前だと、止めた先でカーソルの方位を使えば、カーソルの下に何もないまま掴んだ点より遠い
        // 1° の線上の速さで横に動く。起点の方位のまま線まで下がるだけにする。掴んだ点がもっと浅ければ線は掴んだ点の距離にあり、
        // 横に引くだけで画面端寄りのレイが線を越えるので、方位はカーソルに従わせる
        if ( end_hit?.limited && min_grazing_angle >= PAN_MIN_GRAZING_ANGLE ) {
            end_hit = StandardUIViewer._intersectPanSphere( eye, origin_ray.direction, radius, min_grazing_angle, true );
        }

        if ( !start_hit || !end_hit ) {
            return undefined;
        }

        return [new mapray.GeoPoint().setFromGocs( start_hit.position ), new mapray.GeoPoint().setFromGocs( end_hit.position )];
    }


    /**
     * パンで、カメラ位置からのレイと掴んだ高度の球との交点を求める
     *
     * 球に浅く当たるほど 1px あたりの移動量が発散し、球の水平線を越えると交点が取れなくなるので、
     * 球に当たる角度が min_grazing_angle より浅いレイは、方位を保ったままその角度まで下げる
     *
     * @param eye               カメラ位置 (GOCS)
     * @param direction         レイの向き
     * @param radius            掴んだ高度の球の半径。eye より内側であること
     * @param min_grazing_angle 球に当たる角度の下限 [度]
     * @param on_limit          true なら下限より深いレイも、方位を保ったまま下限の角度にする
     * @returns 交点と、レイを下限の角度にしたか。真上・真下を向いていて方位が決まらないときは undefined
     */
    private static _intersectPanSphere( eye: mapray.Vector3, direction: mapray.Vector3, radius: number, min_grazing_angle: number, on_limit: boolean ): { position: mapray.Vector3, limited: boolean } | undefined
    {
        const up = GeoMath.normalize3( eye, GeoMath.createVector3() );

        // レイの水平成分の長さが limit を超えると、球に当たる角度が下限より浅くなる
        const limit = radius * Math.cos( min_grazing_angle * GeoMath.DEGREE ) / GeoMath.length3( eye );

        const vertical = GeoMath.dot3( direction, up );
        const horizontal_length = Math.sqrt( Math.max( 1 - vertical * vertical, 0 ) );

        const limited = on_limit || vertical >= 0 || horizontal_length > limit;
        let ray_direction = direction;
        if ( limited ) {
            if ( horizontal_length === 0 ) {
                return undefined;
            }
            const horizontal = GeoMath.sub3( direction, GeoMath.scale3( vertical, up, GeoMath.createVector3() ), GeoMath.createVector3() );
            ray_direction = GeoMath.scale3( limit / horizontal_length, horizontal, horizontal );
            GeoMath.sub3( ray_direction, GeoMath.scale3( Math.sqrt( 1 - limit * limit ), up, GeoMath.createVector3() ), ray_direction );
        }

        const variable_B = 2.0 * GeoMath.dot3( eye, ray_direction );
        const variable_C = GeoMath.lengthSquared3( eye ) - radius * radius;
        const variable_D = Math.max( variable_B * variable_B - 4.0 * variable_C, 0 );
        const variable_t = 0.5 * ( -variable_B - Math.sqrt( variable_D ) );

        const position = GeoMath.createVector3();
        return { position: GeoMath.add3( GeoMath.scale3( variable_t, ray_direction, position ), eye, position ), limited };
    }


    /**
     * レイが position を通る地心中心の球に当たる角度 [度]
     */
    private static _grazingAngle( direction: mapray.Vector3, position: mapray.Vector3 ): number
    {
        const up = GeoMath.normalize3( position, GeoMath.createVector3() );
        return Math.asin( GeoMath.clamp( -GeoMath.dot3( direction, up ), 0, 1 ) ) / GeoMath.DEGREE;
    }


    /**
     * 球の上を滑らせると不自然になる左ドラッグを、掴んだ瞬間の状況で解き分ける
     *
     * @returns このフレームを処理したら true。false なら従来の平行移動に任せる
     */
    private _updateGrabbedTranslation(): boolean
    {
        const drag_x = this._translate_drag[0];
        const drag_y = this._translate_drag[1];

        if ( !this._translate_grab ) {
            // マウスが動く前でも ↑↓ が効いていれば掴む。でないと解き方が決まるまでの間だけ従来の平行移動が走る
            if ( drag_x === 0 && drag_y === 0 && this._key_velocity.forward === 0 ) {
                return false;
            }
            this._translate_grab = this._grabForTranslation( this._mouse_down_position );
        }

        const grab = this._translate_grab;
        if ( grab.method === "pan" ) {
            return false;
        }

        // 前進に当たる画面上の向きがないので、押しっぱなしの ↑↓ はこのジェスチャ中は効かせない
        if ( drag_x === 0 && drag_y === 0 ) {
            return true;
        }

        const origin = this._mouse_down_position;
        const end_mouse_position: [x: number, y: number] = [origin[0] + drag_x, origin[1] + drag_y];

        if ( grab.method === "strafe" ) {
            this._strafe( grab.position, origin, end_mouse_position );
        }
        else {
            this._look( origin, end_mouse_position );
        }

        this._translate_drag[0] = 0;
        this._translate_drag[1] = 0;
        this._mouse_down_position = this._pre_mouse_position;

        return true;
    }


    /**
     * 空は掴める面がないので向きを変える。カメラより高い面は水平移動では目線より下へ運べないので、画面と平行に動かす
     */
    private _grabForTranslation( screen_position: [x: number, y: number] ): NonNullable<StandardUIViewer["_translate_grab"]>
    {
        const pickResult = this.viewer.pick( screen_position, { get_b3d_detail: false } );
        if ( !pickResult ) {
            return { method: "look" };
        }

        const position = pickResult.position;
        const altitude = new mapray.GeoPoint().setFromGocs( position ).altitude;
        if ( altitude >= this._camera_parameter.clamped_height ) {
            return { method: "strafe", position };
        }

        // 掴んだ時点で下限より浅ければその角度を下限にする。でないと手前へ引いても下限に届くまで動かない
        const ray = this.viewer.camera.getRay( screen_position );
        return { method: "pan", altitude, min_grazing_angle: Math.min( PAN_MIN_GRAZING_ANGLE, StandardUIViewer._grazingAngle( ray.direction, position ) ) };
    }


    /**
     * 掴んだ点を通り視線に垂直な面の上で、掴んだ点がカーソルについてくるようにカメラを平行移動する
     */
    private _strafe( point: mapray.Vector3, from: [x: number, y: number], to: [x: number, y: number] ): void
    {
        const camera = this.viewer.camera;
        const normal = camera.getRay( this._canvasCenter() ).direction;

        const from_position = this._intersectPlane( from, point, normal );
        const to_position = this._intersectPlane( to, point, normal );
        if ( !from_position || !to_position ) {
            return;
        }

        const eye = this._cameraPosition();
        GeoMath.add3( eye, GeoMath.sub3( from_position, to_position, to_position ), eye );

        const eye_spherical_position = new mapray.GeoPoint().setFromGocs( eye );
        this._camera_parameter.latitude  = eye_spherical_position.latitude;
        this._camera_parameter.longitude = eye_spherical_position.longitude;
        this._camera_parameter.height    = eye_spherical_position.altitude;
    }


    private _intersectPlane( screen_position: [x: number, y: number], point: mapray.Vector3, normal: mapray.Vector3 ): mapray.Vector3 | undefined
    {
        const ray = this.viewer.camera.getRay( screen_position );

        const denominator = GeoMath.dot3( ray.direction, normal );
        if ( denominator <= 0 ) {
            return undefined;
        }

        const t = ( GeoMath.dot3( point, normal ) - GeoMath.dot3( ray.position, normal ) ) / denominator;
        if ( t <= 0 ) {
            return undefined;
        }

        const position = GeoMath.createVector3();
        return GeoMath.add3( GeoMath.scale3( t, ray.direction, position ), ray.position, position );
    }


    /**
     * 掴んだ空の方向がカーソルの下に残るように、カメラの向きだけを変える
     */
    private _look( from: [x: number, y: number], to: [x: number, y: number] ): void
    {
        const camera = this.viewer.camera;
        const view_to_gocs = camera.view_to_gocs;
        // 列 0, 1, 2 がカメラ位置の東・北・上
        const frame = new mapray.GeoPoint().setFromGocs( this._cameraPosition() ).getMlocsToGocsMatrix( GeoMath.createMatrix() );

        const project = ( d: mapray.Vector3, m: mapray.Matrix ): [x: number, y: number, z: number] => [
            d[0] * m[0] + d[1] * m[1] + d[2] * m[2],
            d[0] * m[4] + d[1] * m[5] + d[2] * m[6],
            d[0] * m[8] + d[1] * m[9] + d[2] * m[10],
        ];
        const target = project( camera.getRay( from ).direction, frame );
        const view_ray = project( camera.getRay( to ).direction, view_to_gocs );

        // 方位角と仰角の差を別々に足すと、画面中央を外れた斜めのドラッグでは yaw と pitch の回転が可換でない分だけずれ、
        // ずれが 1 フレームの移動量で変わる。updateCamera() の向き Rz(yaw) Rx(pitch) で view_ray が target に重なる角を直接解く。
        // Rz は上の成分を変えないので、pitch は view_ray[1] sin(pitch) + view_ray[2] cos(pitch) = target[2] だけで決まる
        const parameter = this._camera_parameter;
        const current_pitch = parameter.pitch * GeoMath.DEGREE;
        const wrapNearCurrent = ( angle: number ) => angle - 2 * Math.PI * Math.floor( ( angle - current_pitch ) / ( 2 * Math.PI ) + 0.5 );

        const amplitude = Math.hypot( view_ray[1], view_ray[2] );
        const phase = Math.atan2( view_ray[2], view_ray[1] );
        const sine = Math.asin( GeoMath.clamp( target[2] / amplitude, -1, 1 ) );
        const pitch_a = wrapNearCurrent( sine - phase );
        const pitch_b = wrapNearCurrent( Math.PI - sine - phase );
        const solved_pitch = Math.abs( pitch_a - current_pitch ) <= Math.abs( pitch_b - current_pitch ) ? pitch_a : pitch_b;

        parameter.pitch = this._clampFreePitch( solved_pitch / GeoMath.DEGREE );

        const pitch = parameter.pitch * GeoMath.DEGREE;
        const pitched_x = view_ray[0];
        const pitched_y = view_ray[1] * Math.cos( pitch ) - view_ray[2] * Math.sin( pitch );
        const yaw = ( Math.atan2( target[1], target[0] ) - Math.atan2( pitched_y, pitched_x ) ) / GeoMath.DEGREE;

        const delta_yaw = yaw - parameter.yaw;
        parameter.yaw += delta_yaw - 360 * Math.floor( delta_yaw / 360 + 0.5 );
    }


    /**
     * カメラの回転（回転中心指定）
     */
    protected updateRotation( delta_time: number ): void
    {
        if ( this._rotate_drag[0] === 0 && this._rotate_drag[1] === 0 ) {
            return;
        }

        if ( !this._rotate_center ) {
            this._rotate_drag[0] = 0;
            this._rotate_drag[1] = 0;
            return;
        }

        const camera = this.viewer.camera;

        const camera_position = GeoMath.createVector3([
                camera.view_to_gocs[12],
                camera.view_to_gocs[13],
                camera.view_to_gocs[14]
        ]);

        const camera_direction = GeoMath.sub3( camera_position, this._rotate_center, GeoMath.createVector3() );

        const center_geoPoint = new mapray.GeoPoint();
        center_geoPoint.setFromGocs( this._rotate_center );
        const center_matrix = center_geoPoint.getMlocsToGocsMatrix( GeoMath.createMatrix() );

        const rotate_axis = GeoMath.createVector3([
                center_matrix[8],
                center_matrix[9],
                center_matrix[10],
        ]);
        GeoMath.normalize3( rotate_axis, rotate_axis );

        // カメラ自身を回転
        const yaw   = -this._rotate_drag[0] / 10.0;
        const pitch = -this._rotate_drag[1] / 10.0;

        let rotated_direction = this.rotateVector( camera_direction, rotate_axis, yaw );

        // pitch: 0=直下, 90=水平, 180=天頂。空を見上げられるよう上限は 180 (自由回転と揃える)。
        const after_pitch = GeoMath.clamp( this._camera_parameter.pitch + pitch, 0, 180 );

        if ( after_pitch !== this._camera_parameter.pitch ) {
            rotate_axis[0] = camera.view_to_gocs[0];
            rotate_axis[1] = camera.view_to_gocs[1];
            rotate_axis[2] = camera.view_to_gocs[2];

            rotated_direction = this.rotateVector( rotated_direction, rotate_axis, pitch );
        }

        const new_position = GeoMath.add3( this._rotate_center, rotated_direction, GeoMath.createVector3() );
        const new_spherical_position = new mapray.GeoPoint();
        new_spherical_position.setFromGocs( new_position );

        this._camera_parameter.latitude  = new_spherical_position.latitude;
        this._camera_parameter.longitude = new_spherical_position.longitude;
        this._camera_parameter.height    = new_spherical_position.altitude;
        this._camera_parameter.yaw += yaw;
        this._camera_parameter.pitch = after_pitch;

        this._rotate_drag[0] = 0;
        this._rotate_drag[1] = 0;
    }


    /**
     * カメラの回転（自由回転）
     */
    private updateFreeRotation( delta_time: number ): void
    {
        const key_yaw = this._key_velocity.yaw * delta_time;

        if ( this._free_rotate_drag[0] === 0 && this._free_rotate_drag[1] === 0 && key_yaw === 0 ) {
            return;
        }

        // カメラ自身を回転
        const yaw = ( this._free_rotate_drag[0] + key_yaw ) / 10.0;
        const pitch = this._free_rotate_drag[1] / 10.0;

        this._camera_parameter.yaw += yaw;
        this._camera_parameter.pitch = this._clampFreePitch( this._camera_parameter.pitch + pitch );

        this._free_rotate_drag[0] = 0;
        this._free_rotate_drag[1] = 0;
    }


    /** pitch: 0=直下, 90=水平, 180=天頂。空を見上げられるよう上限は 180 (中心回転と揃える)。 */
    private _clampFreePitch( pitch: number ): number
    {
        return GeoMath.clamp( pitch, 0, 180 );
    }


    /**
     * 高度変更
     */
    protected updateTranslationOfHeight(): void
    {
        if ( this._height_drag[0] === 0 && this._height_drag[1] === 0 ) {
            return;
        }

        const height_drag = this._height_drag[1];

        const factor = this._is_underground ?
            GeoMath.gudermannian( ( 50000 - this._camera_parameter.height ) / 10000 ) + Math.PI / 2:
            GeoMath.gudermannian( ( this._camera_parameter.height - 50000 ) / 10000 ) + Math.PI / 2;
        const delta_height = height_drag * 100 * factor;

        this._camera_parameter.height += delta_height;

        this._height_drag[0] = 0;
        this._height_drag[1] = 0;
    }


    /**
     * 視線方向への移動
     */
    protected updateTranslationOfEyeDirection(): void
    {
        let zoom = 0;
        if ( this._zoom_wheel !== 0 ) {
            zoom = Math.pow( 0.9, this._zoom_wheel );
            this._zoom_wheel = 0;
        }
        else if ( this._translate_eye_drag[1] !== 0 ) {
            zoom = Math.pow( 0.995, this._translate_eye_drag[1] );
            this._translate_eye_drag[1] = 0;
        }

        if ( zoom === 0 ) {
            return;
        }

        const viewer = this.viewer;
        const camera = viewer.camera;

        // 移動中心
        const pickResult = viewer.pick( this._mouse_down_position, { get_b3d_detail: false } );

        let translation_center: mapray.Vector3;
        if ( pickResult ) {
            translation_center = pickResult.position;
        }
        else {
            if ( !this._is_underground && zoom < 1.0 ) {
                return;
            }
            const pivot_distance = this._is_underground ? 1000 : this._min_zoom_limit;
            const ray = camera.getRay( this._mouse_down_position );

            translation_center = GeoMath.createVector3( [
                ray.position[0] + ray.direction[0] * pivot_distance,
                ray.position[1] + ray.direction[1] * pivot_distance,
                ray.position[2] + ray.direction[2] * pivot_distance,
            ] );
        }

        const translation_vector = GeoMath.createVector3();
        translation_vector[0] = translation_center[0] - camera.view_to_gocs[12];
        translation_vector[1] = translation_center[1] - camera.view_to_gocs[13];
        translation_vector[2] = translation_center[2] - camera.view_to_gocs[14];

        const dist = GeoMath.length3( translation_vector );
        const actual_zoom = (
            1.0 <= zoom ? zoom:                        // ズームアウト時は制限なし（以下ズームイン）
            this._min_zoom_limit < dist * zoom ? zoom: // 通常のズーム操作をして制限を超えないなら制限なし
            this._min_zoom_limit / dist                // 距離が this._min_distance となるようにズーム
        );
        GeoMath.scale3( actual_zoom, translation_vector, translation_vector );

        const new_camera_gocs_position = GeoMath.sub3( translation_center, translation_vector, GeoMath.createVector3() );
        const new_camera_spherical_position = new mapray.GeoPoint();
        new_camera_spherical_position.setFromGocs( new_camera_gocs_position );

        const elevation = viewer.getElevation( new_camera_spherical_position );
        const clamp_pos = (
            (elevation + this._altitude_range.min) > new_camera_spherical_position.altitude ? elevation + this._altitude_range.min:
            (elevation + this._altitude_range.max) < new_camera_spherical_position.altitude ? elevation + this._altitude_range.max:
            undefined
        );

        if ( clamp_pos !== undefined ) {
            // 視線方向に沿って戻すと、高度の下限に達したあとは移動中心とカメラを結ぶ直線が下限と
            // カメラの位置でしか交わらず前に進めなくなる。視線が水平に近いと戻す量も発散する。
            // そのため緯度経度はそのままにして高さだけを合わせる。
            new_camera_spherical_position.altitude = clamp_pos;
        }
        this._camera_parameter.latitude = new_camera_spherical_position.latitude;
        this._camera_parameter.longitude = new_camera_spherical_position.longitude;
        this._camera_parameter.height = new_camera_spherical_position.altitude;

        this._zoom_wheel = 0;
    }


    /**
     * 画角変更
     */
    private updateFovy(): void
    {
        const tanθh = Math.tan( 0.5 * this._camera_parameter.fov * GeoMath.DEGREE );
        const θ = 2 * Math.atan( tanθh * Math.pow( StandardUIViewer.FOV_FACTOR, -this._fovy_key ) );
        const range = StandardUIViewer.FOV_RANGE;
        this._camera_parameter.fov = GeoMath.clamp( θ / GeoMath.DEGREE, range.min, range.max );

        this._fovy_key = 0;
    }


    /**
     * カメラ位置の取得
     * 
     * @returns カメラ位置
     */
    getCameraPosition(): mapray.GeoPointData
    {
        const parameter = this._camera_parameter;
        return {
            longitude: parameter.longitude,
            latitude: parameter.latitude,
            height: parameter.clamped_height
        };
    }


    /**
     * カメラ位置の設定
     *
     * @param position            カメラ位置
     */
    setCameraPosition( position: mapray.GeoPointData ): void
    {
        this._camera_parameter.latitude = position.latitude;
        this._camera_parameter.longitude = position.longitude;
        this._camera_parameter.height = position.height;

        // 最低高度補正
        this._camera_parameter.height = GeoMath.clamp( this._camera_parameter.height, this._altitude_range.min, this._altitude_range.max );

        // strafe の掴みは移動前の世界座標なので、ジェスチャ中に飛ばされたら持ち越さない
        this._translate_grab = undefined;
    }



    /**
     * カメラ方向の取得
     * 
     * @returns カメラ方向
     */
    getCameraAngle(): StandardUIViewer.RollPitchYawData
    {
        const parameter = this._camera_parameter;
        return {
            roll: parameter.roll,
            pitch: parameter.pitch,
            yaw: parameter.yaw,
        };
    }


    /**
     * カメラ方向の設定
     */
    setCameraAngle( angle: StandardUIViewer.RollPitchYawData ): void
    {
        const parameter = this._camera_parameter;
        parameter.roll = angle.roll;
        parameter.pitch = angle.pitch;
        parameter.yaw = angle.yaw;
    }


    /**
     * 閾値のある同一判定
     *
     * @param  value1 値1
     * @param  value1 値2
     * @param  threshold 閾値
     * @returns 判定結果
     */
    private _isSame( value1: number, value2: number, threshold: number = 0.000001 ): boolean
    {
        return Math.abs( value1 - value2 ) < threshold;
    }


    /**
     * 注視点の設定
     *
     * @param position カメラ位置
     * @param yaw      ヨー角
     */
    setLookAtPosition( position: mapray.GeoPointData, yaw: number = 0 ): void
    {
        const isSame = (
            this._isSame( this._camera_parameter.longitude, position.longitude ) &&
            this._isSame( this._camera_parameter.latitude, position.latitude )
        );
        if ( isSame ) {
            this._camera_parameter.yaw = yaw;
            this._camera_parameter.pitch = 0;
            return;
        }

        // 現在位置のローカル行列を取得
        const current_camera_geoPoint = new GeoPoint( this._camera_parameter.longitude, this._camera_parameter.latitude, this._camera_parameter.height );
        const current_camera_matrix = current_camera_geoPoint.getMlocsToGocsMatrix( GeoMath.createMatrix() );

        // 注視点のローカル行列を取得
        const target_camera_geoPoint = new GeoPoint( position.longitude, position.latitude, position.height );
        const target_camera_matrix = target_camera_geoPoint.getMlocsToGocsMatrix( GeoMath.createMatrix() );

        const current_y_direction = GeoMath.createVector3([
                current_camera_matrix[4],
                current_camera_matrix[5],
                current_camera_matrix[6]
        ]);
        GeoMath.normalize3( current_y_direction, current_y_direction );

        const target_camera_direction = GeoMath.createVector3([
                target_camera_matrix[12] - current_camera_matrix[12],
                target_camera_matrix[13] - current_camera_matrix[13],
                target_camera_matrix[14] - current_camera_matrix[14]
        ]);
        GeoMath.normalize3( target_camera_direction, target_camera_direction );

        let rotate_axis = GeoMath.createVector3([
                current_camera_matrix[8],
                current_camera_matrix[9],
                current_camera_matrix[10]
        ]);

        const yaw2 = this.calculateAngle( rotate_axis, current_y_direction, target_camera_direction );
        this._camera_parameter.yaw = yaw2;

        const current_camera_direction = GeoMath.createVector3([
                current_camera_matrix[8],
                current_camera_matrix[9],
                current_camera_matrix[10]
        ]);

        const pitch_axis = GeoMath.createVector3([
                current_camera_matrix[0],
                current_camera_matrix[1],
                current_camera_matrix[2]
        ]);
        rotate_axis = this.rotateVector( pitch_axis, rotate_axis, yaw2 );

        GeoMath.scale3( -1, target_camera_direction, target_camera_direction );

        const pitch = GeoMath.clamp( Math.abs( this.calculateAngle( rotate_axis, current_camera_direction, target_camera_direction ) ), 0, 90 );
        this._camera_parameter.pitch = pitch;
    }



    /**
     * カメラパラメータの取得
     * 
     * @returns カメラパラメータ
     */
    getCameraParameter(): StandardUIViewer.CameraParameter
    {
        const parameter = this._camera_parameter;
        return {
            fov: parameter.fov,
            near: parameter.near,
            far: parameter.far,
            speed_factor: parameter.speed_factor,
        };
    }



    /**
     * カメラパラメータの設定
     *
     * @param parameter  カメラパラメータ
     */
    setCameraParameter( parameter: StandardUIViewer.CameraParameterOption ): void
    {
        if ( parameter.fov ) {
            this._camera_parameter.fov = parameter.fov;
            this._default_fov = parameter.fov;
        }

        if ( parameter.near ) { this._camera_parameter.near = parameter.near; }
        if ( parameter.far ) { this._camera_parameter.far = parameter.far; }
        if ( parameter.speed_factor ) { this._camera_parameter.speed_factor = parameter.speed_factor; }
    }



    /**
     * レイヤの取得
     *
     * @param index  レイヤ番号
     * @returns      レイヤ
     */
    getLayer( index: number ): mapray.Layer
    {
        return this.viewer.layers.getLayer( index );
    }

    /**
     * レイヤ数の取得
     *
     * @returns レイヤ数
     */
    getLayerNum(): number
    {
        return this.viewer.layers.num_layers;
    }


    /**
     * レイヤの追加（末尾）
     *
     * @param layer                  作成するレイヤのプロパティ
     */
    async addLayer( layer: mapray.ImageLayer.Option | mapray.ContourLayer.Option | mapray.ImageProvider ) /* auto-type */
    {
        return await this.viewer.layers.add( layer );
    }


    /**
     * レイヤの追加（任意）
     *
     * @param index                  挿入場所
     * @param layer                  作成するレイヤのプロパティ
     */
    async insertLayer( index: number, layer: mapray.ImageLayer.Option | mapray.ContourLayer.Option | mapray.ImageProvider ) /* auto-type */
    {
        return await this.viewer.layers.insert( index, layer );
    }


    /**
     * レイヤの削除
     *
     * @param indexOrLayer    レイヤ番号またはレイヤインスタンス
     */
    removeLayer( indexOrLayer: number | mapray.Layer )
    {
        this.viewer.layers.remove( indexOrLayer );
    }


    /**
     * レイヤの全削除
     */
    clearLayer(): void
    {
        this.viewer.layers.clear();
    }


    /**
     * エンティティの取得
     *
     * @param index エンティティ番号
     * @returns     エンティティ
     */
    getEntity( index: number ): mapray.Entity
    {
        return this.viewer.scene.getEntity( index );
    }


    /**
     * エンティティ数の取得
     *
     * @returns    エンティティ数
     */
    getEntityNum(): number
    {
        return this.viewer.scene.num_entities;
    }


    /**
     * エンティティの追加
     *
     * @param entity    エンティティ
     */
    addEntity( entity: mapray.Entity ): void
    {
        this.viewer.scene.addEntity( entity );
    }


    /**
     * エンティティの削除
     *
     * @param entity    エンティティ
     */
    removeEntity( entity: mapray.Entity ): void
    {
        const viewer = this._viewer as mapray.Viewer;
        viewer.scene.removeEntity( entity );
    }


    /**
     * エンティティの全削除
     */
    clearEntities(): void
    {
        this.viewer.scene.clearEntities();
    }


    /**
     * 3次元ベクトルの任意軸の回転
     *
     * @param vector   対象ベクトル
     * @param axis     回転軸
     * @param angle    回転角度（deg.）
     * @returns        回転後ベクトル
     */
    protected rotateVector( vector: mapray.Vector3, axis: mapray.Vector3, angle: number ): mapray.Vector3
    {
        const mat = GeoMath.rotation_matrix( axis, angle, this._buf_matrix1 );

        const target_vector = GeoMath.createVector3();
        target_vector[0] = vector[0] * mat[0] + vector[1] * mat[4] + vector[2] * mat[8]  + mat[12];
        target_vector[1] = vector[0] * mat[1] + vector[1] * mat[5] + vector[2] * mat[9]  + mat[13];
        target_vector[2] = vector[0] * mat[2] + vector[1] * mat[6] + vector[2] * mat[10] + mat[14];

        return target_vector;
    }


    /**
     * 任意軸回りの回転角度の算出
     *
     * @param axis          回転軸（長さ1とする）
     * @param basis_vector  基準ベクトル
     * @param target_vector 目標ベクトル
     * @returns             回転角度（deg.）
     */
    protected calculateAngle( axis: mapray.Vector3, basis_vector: mapray.Vector3, target_vector: mapray.Vector3 ): number
    {
        // z成分を除去し、xy平面で計算する（basis_vectorをx軸方向とする）。
        const x_axis = GeoMath.createVector3();
        const y_axis = GeoMath.createVector3();
        const z_axis = axis;
        const t_vector = GeoMath.createVector3();

        GeoMath.sub3(  basis_vector, GeoMath.scale3( GeoMath.dot3( z_axis,  basis_vector ), z_axis, x_axis ), x_axis );
        GeoMath.sub3( target_vector, GeoMath.scale3( GeoMath.dot3( z_axis, target_vector ), z_axis, t_vector ), t_vector );

        if ( GeoMath.length3( x_axis ) < 1.0e-6 || GeoMath.length3( t_vector ) < 1.0e-6 ) {
            return 0.0;
        }

        GeoMath.normalize3( x_axis, x_axis );
        GeoMath.normalize3( t_vector, t_vector );
        GeoMath.cross3( z_axis, x_axis, y_axis );

        const angle = Math.atan2( GeoMath.dot3( y_axis, t_vector ), GeoMath.dot3( x_axis, t_vector ) );
        return angle / GeoMath.DEGREE;
    }


    /**
     * 要素上での座標を取得
     *
     * @param el     HTMLElement
     * @param event  イベントオブジェクト
     * @returns      要素(el)の上での座標
     */
    private _mousePos( el: HTMLElement, event: MouseEvent ): [x: number, y: number]
    {
        const rect = el.getBoundingClientRect();
        return [
            event.clientX - rect.left - el.clientLeft,
            event.clientY - rect.top - el.clientTop
        ];
    };


    /**
     * ２点間のカメラアニメーション
     *
     * 指定した位置間でカメラアニメーションを行う。
     *
     * @param  options 引数オブジェクト
     * @returns Promise
     */
    async startFlyCamera( options: StandardUIViewer.FlyParam ): Promise<void>
    {
        if ( this._viewer_camera_mode !== StandardUIViewer.CameraMode.CAMERA_FREE ) {
            throw new Error( "viewer camera is not in CAMERA_FREE mode" );
        }

        if ( options.time === null || options.time === undefined ) {
            throw new Error( "time is not defined" );
        }

        if ( !options.iscs_end ) {
            throw new Error( "iscs_end is not defined" );
        }

        // animation
        // 経過時間の初期化
        this._flycamera_total_time = 0;
        this._flycamera_target_time = options.time; // km/s

        // create curve
        const curves = this.createFlyCurve( this.viewer, options );
        this._curve_move = curves.move;
        this._curve_rotation = curves.rotation;

        // EasyBindingBlock
        this._setupAnimationBindingBlock();

        // bind
        this._animation.bind( "position", this._updater, this._curve_move );
        this._animation.bind( "orientation", this._updater, this._curve_rotation );

        this._update_url_hash_backup = this._update_url_hash;   // URL更新フラグの待避
        this._update_url_hash = false;
        this._viewer_camera_mode = StandardUIViewer.CameraMode.CAMERA_FLY;

        await new Promise<void>( (onSuccess, onError) => {
            // onSuccess, onErrorは関数です。onSuccessを呼ぶまで、このプロミスは完了しません。
            this._flycamera_on_success = onSuccess; // onSuccessをグローバル変数に登録
        });
    }


    /**
     * KeyFrameでの位置や回転を算出
     *
     * @param   options 引数オブジェクト
     * @returns fly_param 算出した情報
     */
    private _calculateKeyPoint( viewer: mapray.Viewer, options: StandardUIViewer.FlyParam ): StandardUIViewer.FlyParamKeyPoint {
        //
        //        b -----------> c ---- max_altitude
        //        ^              |  ^  
        //        |              |  height
        //        |              v  v  
        //        |              e --- 
        //        |             /:  ^  
        //        |            / :  |  
        //        a           /  :  end_altitude
        //                   d   :  |  
        //        _-__           :  v  
        //  0 --./    \__---____-h-----
        //                   |<->|     
        //                     end_from_lookat
        //
        // a: fly_iscs_start = options.iscs_start (or current position)
        // b: start_top
        // c: end_top
        // d: target_iscs_end = options.iscs_end
        // e: fly_iscs_end

        let fly_iscs_start;
        if ( options.iscs_start ) {
            fly_iscs_start = options.iscs_start;
        }
        else {
            const view_to_gocs = viewer.camera.view_to_gocs;
            fly_iscs_start = new mapray.GeoPoint();
            fly_iscs_start.setFromGocs( GeoMath.createVector3([
                        view_to_gocs[12],
                        view_to_gocs[13],
                        view_to_gocs[14]
            ]));
        }

        const target_iscs_end = options.iscs_end;

        const MAX_HEIGHT = 1200000; // meter
        const end_from_lookat = options.end_from_lookat ?? 20000;
        const end_altitude = options.end_altitude ?? 20000;

        // [アニメーションに利用する途中と最終の位置情報]
        // カメラの最終地点を計算
        const fly_iscs_end = this._getOffsetPoint( target_iscs_end.longitude, target_iscs_end.latitude, end_from_lookat, 0, new GeoPoint() );
        fly_iscs_end.altitude = viewer.getElevation( fly_iscs_end ) + end_altitude;

        if ( options.target_clamp ?? true ) {
            target_iscs_end.altitude = viewer.getElevation( target_iscs_end );
        }
        const target_angle = this._getLookAtAngle( fly_iscs_end, target_iscs_end );

        // 途中点
        const from = new GeoPoint( fly_iscs_start.longitude, fly_iscs_start.latitude, 0 );
        const to = new GeoPoint( target_iscs_end.longitude, target_iscs_end.latitude, 0 );
        const height = Math.min( from.getGeographicDistanceTo(to), MAX_HEIGHT );
        const max_altitude = fly_iscs_end.altitude + height;

        const start_top = new GeoPoint();
        start_top.assign( fly_iscs_start );
        start_top.altitude = max_altitude;

        const end_top = new GeoPoint();
        end_top.assign( fly_iscs_end );
        end_top.altitude = max_altitude;

        this.setCameraParameter( { near: 30, far:10000000 } );

        return {
            fly_iscs_start,
            fly_iscs_end,
            target_angle,
            start_top,
            end_top,
            heading: this._camera_parameter.yaw,
            tilt: this._camera_parameter.pitch,
            roll: 0,
        };
    }


    /**
     * curveの作成
     * this._curve_move と this._curve_rotation を作成 
     *
     * @param  viewer Viewer
     * @param  options 引数オブジェクト
     * @returns 移動用Curveと回転用curve
     */
    protected createFlyCurve( viewer: mapray.Viewer, options: StandardUIViewer.FlyParam ): { move: mapray.animation.KFLinearCurve, rotation: mapray.animation.KFLinearCurve }
    {
        // calculate key point
        const fly_param = this._calculateKeyPoint( viewer, options );

        let keyframes_m = [];
        let keyframes_r = [];

        let curve_move = new mapray.animation.KFLinearCurve( mapray.animation.Type.find( "vector3" ) );
        let curve_rotation = new mapray.animation.KFLinearCurve( mapray.animation.Type.find( "vector3" ) );

        const start = fly_param.fly_iscs_start;
        const end = fly_param.fly_iscs_end;
        const interval = this._flycamera_target_time/3.0;

        const up_flag = (
            options.climb === false ? false:
            start.altitude <= fly_param.start_top.altitude
        );

        keyframes_m.push( mapray.animation.Time.fromNumber( 0 ) );
        keyframes_m.push( mapray.GeoMath.createVector3( [start.longitude , start.latitude, start.altitude] ) );
        if ( up_flag ) {
            keyframes_m.push( mapray.animation.Time.fromNumber( interval ));
            keyframes_m.push( mapray.GeoMath.createVector3( [fly_param.start_top.longitude, fly_param.start_top.latitude, fly_param.start_top.altitude] ) );
            keyframes_m.push( mapray.animation.Time.fromNumber( interval * 2 ) );
            keyframes_m.push( mapray.GeoMath.createVector3( [fly_param.end_top.longitude, fly_param.end_top.latitude, fly_param.end_top.altitude] ) );
        }
        keyframes_m.push( mapray.animation.Time.fromNumber( this._flycamera_target_time));
        keyframes_m.push( mapray.GeoMath.createVector3( [end.longitude, end.latitude, end.altitude] ) );
        curve_move.setKeyFrames( keyframes_m);

        keyframes_r.push( mapray.animation.Time.fromNumber( 0 ) );
        keyframes_r.push( mapray.GeoMath.createVector3( [fly_param.heading, fly_param.tilt, fly_param.roll] ) );
        if ( up_flag ) {
            keyframes_r.push( mapray.animation.Time.fromNumber( interval ) );
            keyframes_r.push( mapray.GeoMath.createVector3( [fly_param.heading, 10, fly_param.roll] ) );
            keyframes_r.push( mapray.animation.Time.fromNumber( interval * 2 ) );
            keyframes_r.push( mapray.GeoMath.createVector3( [fly_param.heading, 10, fly_param.roll] ) );
        }
        keyframes_r.push( mapray.animation.Time.fromNumber( this._flycamera_target_time ) );
        keyframes_r.push( mapray.GeoMath.createVector3([fly_param.target_angle.heading, fly_param.target_angle.tilt*-1, this._camera_parameter.roll] ) );
        curve_rotation.setKeyFrames( keyframes_r );

        return { move: curve_move, rotation: curve_rotation };
    }


    /**
     * Fly中のupdate処理
     *
     * Fly実行中(this._viewer_camera_mode が StandardUIViewer.CameraMode.CAMERA_FLY の時)は onUpdateFrame から呼び出されます
     */
    protected updateFlyCamera( delta_time: number ): void
    {
        this._flycamera_total_time += delta_time;

        this._updater.update( mapray.animation.Time.fromNumber( this._flycamera_total_time ) );

        if ( this._flycamera_total_time >= this._flycamera_target_time ) {
            this.onEndFlyCamera();
        }
    }


    /**
     * fly完了処理
     *
     * Fly完了時に呼び出されます
     */
    protected onEndFlyCamera(): void
    {
        // unbind
        this._animation.unbind( "position" );
        this._animation.unbind( "orientation" );

        this._curve_move = undefined;
        this._curve_rotation = undefined;

        this._update_url_hash = this._update_url_hash_backup;       // URL更新フラグの復帰
        this._viewer_camera_mode = StandardUIViewer.CameraMode.CAMERA_FREE;
        this._resetEventParameter();

        if ( this._flycamera_on_success ) {
            this._flycamera_on_success(); // ここで処理完了を通知する
            this._flycamera_on_success = undefined;
        }
    }


    /**
     * アニメーションの BindingBlock を初期化
     */
    private _setupAnimationBindingBlock(): void
    {
        const block = this._animation;  // 実体は EasyBindingBlock

        const vector3 = mapray.animation.Type.find( "vector3" );

        // パラメータ名: position
        // パラメータ型: vector3
        //   ベクトルの要素が longitude, latitude, altitude 順であると解釈
        block.addEntry( "position", [vector3], null, (value: mapray.Vector3) => {
            this.setCameraPosition(
              {longitude: value[0], latitude: value[1], height: value[2]}
            );
            this._camera_parameter.clamped_height = value[2];
        } );

        // パラメータ名: view
        // パラメータ型: vector3
        //   型が matirix のときはビュー行列
        //   型が vector3 のとき、要素が heading, tilt, roll 順であると解釈
        block.addEntry( "orientation", [vector3], null, (value: mapray.Vector3) => {
            this._camera_parameter.yaw = value[0];
            this._camera_parameter.pitch = value[1];
            this.updateCamera();
        } );
    }


    /**
     * startからtargetを見るためののheadingとtiltを算出
     *
     * @param  start地点
     * @param  target地点
     * @returns HeadingとTilt
     */
    private _getLookAtAngle( start: mapray.GeoPoint, target: mapray.GeoPoint ): StandardUIViewer.HeadingTilt
    {
        // 現在の視線方向を取得
        const s_matrix = start.getMlocsToGocsMatrix( GeoMath.createMatrix() );
        let s_y_dir = GeoMath.createVector3( [s_matrix[4], s_matrix[5], s_matrix[6]] );
        s_y_dir = GeoMath.normalize3( s_y_dir, GeoMath.createVector3() );

        const t_matrix = target.getMlocsToGocsMatrix( GeoMath.createMatrix() );
        let t_dir = GeoMath.createVector3([t_matrix[12] - s_matrix[12], t_matrix[13] - s_matrix[13], t_matrix[14] - s_matrix[14]]);
        t_dir = GeoMath.normalize3( t_dir, GeoMath.createVector3() );

        const rotate_axis = GeoMath.createVector3( [s_matrix[8], s_matrix[9], s_matrix[10]] );
        const heading_angle = this.calculateAngle( rotate_axis, s_y_dir, t_dir );
        const s_x_dir = GeoMath.createVector3( [s_matrix[8], s_matrix[9], s_matrix[10]] );
        const rotate_axis2 = GeoMath.createVector3( [s_matrix[0], s_matrix[1], s_matrix[2]] );

        t_dir[0] = -1 * t_dir[0];
        t_dir[1] = -1 * t_dir[1];
        t_dir[2] = -1 * t_dir[2];

        const tilt_angle = -1.0*GeoMath.clamp(
          Math.abs( this.calculateAngle( rotate_axis2, s_x_dir, t_dir ) ), 0, 90
        );

        return {
            heading: heading_angle,
            tilt: tilt_angle
        };
    }


    /**
     * ある地点から指定距離、指定方向に移動した位置を算出する
     *
     * @param longitude     経度
     * @param latitude      緯度
     * @param distance      距離(m)
     * @param bearing       方角(deg)
     * @param dst           計算結果が格納されるオブジェクト
     */
    private _getOffsetPoint( longitude: number, latitude: number, distance: number, bearing: number, dst: mapray.GeoPoint ): mapray.GeoPoint
    {
        const heading_theta = -(180 - bearing) * GeoMath.DEGREE;
        const vec_x = -distance * Math.sin( heading_theta );
        const vec_y =  distance * Math.cos( heading_theta );

        dst.setFromArray([longitude, latitude, 0]);
        const mat = dst.getMlocsToGocsMatrix( GeoMath.createMatrix() );

        dst.setFromGocs([
                vec_x * mat[0] + vec_y * mat[4] + mat[12],
                vec_x * mat[1] + vec_y * mat[5] + mat[13],
                vec_x * mat[2] + vec_y * mat[6] + mat[14]
        ]);

        return dst;
    }


    /**
     * 操作可否状態の取得
     * 
     * @returns 操作可否
     */
    protected getControllable(): boolean { return this._controllable; }


    /**
     * 操作可否を設定
     * 
     * @param flag 
     */
    protected setControllable( flag: boolean ): void
    {
        if ( !this._controllable && flag ) {
            this._resetEventParameter();
        }
        this._controllable = flag;
    }
}



namespace StandardUIViewer {



export interface Option extends mapray.Viewer.Option {
     /** カメラ位置 */
     camera_position?: mapray.GeoPointData;

     /** 注視点位置 */
     lookat_position?: mapray.GeoPointData;

     /** カメラパラメータ */
     camera_parameter?: StandardUIViewer.CameraParameterOption;

     /** URL Hash更新 */
     url_update?: boolean;
}



export interface FlyParam {
    /**
     * 時間（秒）
     *
     * カメラアニメーションの開始から終了までの時間（秒）
     */
    time: number;

    /**
     * カメラ開始位置
     *
     * カメラアニメーションスタート時点でのカメラ位置。
     * 省略時は現在のカメラ位置からアニメーションを開始する。
     */
    iscs_start?: mapray.GeoPoint;

    /**
     * 終了時の注視点
     *
     * カメラアニメーション終了時点でのカメラの注視点。
     * `target_clamp` が `true` の場合は高度を自動計算
     */
    iscs_end: mapray.GeoPoint;

    /**
     * 終了時注視点のクランプモード
     *
     * カメラアニメーション終了時点でのカメラの注視点の高度を0（`iscs_end` の高度を0にした位置）にするか。
     * 省略時は `true`
     */
    target_clamp?: boolean;

    /**
     * 終了時のカメラの高度(m)
     *
     * カメラアニメーション終了時点でのカメラ位置の高度(m)。省略時は20km。
     */
    end_altitude?: number;

    /**
     * 終了時のカメラの相対水平距離(m)
     *
     * カメラアニメーション終了時点での相対水平カメラ位置。
     * 注視点を基準として南方向に指定した距離(m)だけ移動した位置にカメラを配置する。省略時は20km。
     */
    end_from_lookat?: number;

    /**
     * カメラ上昇モード
     *
     * カメラアニメーションの移動中にカメラが一度上昇するか。省略時は `true`。
     */
    climb?: boolean;
}



export interface FlyParamKeyPoint {
    fly_iscs_start: mapray.GeoPoint;

    fly_iscs_end: mapray.GeoPoint;

    target_angle: HeadingTilt;

    start_top: mapray.GeoPoint;

    end_top: mapray.GeoPoint;

    heading: number;

    tilt: number;

    roll: number;
}



export interface HeadingTilt {
    /** 方向(度) */
    heading: number;

    /** 傾斜角(度) */
    tilt: number;
}



export interface CameraParameter {
    /** 画角（度） */
    fov: number;

    /** 近接平面距離（m） */
    near: number;

    /** 遠方平面距離（m） */
    far: number;

    /** 移動速度係数 */
    speed_factor: number;
}



export interface CameraParameterOption {
    /** 画角（度） */
    fov?: number;

    /** 近接平面距離（m） */
    near?: number;

    /** 遠方平面距離（m） */
    far?: number;

    /** 移動速度係数 */
    speed_factor?: number;
}



export interface RollPitchYawData {
    /** ロール */
    roll: number;

    /** ピッチ */
    pitch: number;

    /** ヨー */
    yaw: number;
}



export interface RollPitchYawOption {
    /** ロール */
    roll?: number;

    /** ピッチ */
    pitch?: number;

    /** ヨー */
    yaw?: number;
}



export interface HashCameraParameter {
    /** カメラ位置 */
    camera_position: mapray.GeoPointData;

    /** 視点位置 */
    lookat_position: mapray.GeoPointData;

    /** カメラヨー */
    yaw: number;
}



export enum CameraMode {
    NONE,
    CAMERA_FREE,
    CAMERA_FLY,
}



export enum OperationMode {
    NONE,
    TRANSLATE,
    ROTATE,
    FREE_ROTATE,
    EYE_TRANSLATE,
    HEIGHT_TRANSLATE,
    CHANGE_FOVY, // 未使用
}



// カメラ位置の初期値（本栖湖付近）
export const DEFAULT_CAMERA_POSITION = { latitude: 35.475968, longitude: 138.573161, height: 2000 };

// 注視点位置の初期値（富士山付近）
export const DEFAULT_LOOKAT_POSITION = { latitude: 35.360626, longitude: 138.727363, height: 2000 };

// カメラパラメータの初期値
export const DEFAULT_CAMERA_PARAMETER = { fov: 60, near: 30, far: 500000, speed_factor: 2000 };

// カメラと地表面までの最低距離
export const ALTITUDE_RANGE: { min: number, max?: number } = { min: 2.0, max: undefined };

// ズームインで近寄れる最小距離[m]
export const DEFAULT_MIN_ZOOM_LIMIT = 0.1;

// 最小近接平面距離 (この値は ALTITUDE_RANGE.min * 0.5 より小さい値を指定します)
export const MINIMUM_NEAR = 1.0;

// 最小遠方平面距離
// export const MINIMUM_FAR = 500000;
export const MINIMUM_FAR = 2870162;

// 高度からの近接平面距離を計算するための係数
export const NEAR_FACTOR = 0.01;

// 近接平面距離からの遠方平面距離を計算するための係数
export const FAR_FACTOR = 10000;

// 画角の適用範囲
export const FOV_RANGE = { min: 5, max: 120 };

// 画角の倍率　θ' = 2 atan(tan(θ/2)*f)
export const FOV_FACTOR = 1.148698354997035;

} // namespace StandardUIViewer



const GEO_POINT_BUF: GeoPoint = new GeoPoint();


// パンで球に当てるレイの、球とのなす角の下限 [度]
const PAN_MIN_GRAZING_ANGLE = 1;


// 矢印キーによる移動・回転の速度[px/秒]
const KEY_VELOCITY = 100;


export default StandardUIViewer;
