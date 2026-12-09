import GLEnv from "./GLEnv";
import Scene from "./Scene";
import GeoMath, { Vector3, Vector4, Matrix } from "./GeoMath";
import GeoPoint from "./GeoPoint";
import GeoRegion from "./GeoRegion";
import PointCloudFilter from "./PointCloudFilter";
import PointCloudMaterial from "./PointCloudMaterial";
import PointCloudProvider from "./PointCloudProvider";
import PointCloudBoxCollector from "./PointCloudBoxCollector";
import { AttributeBindInfoDict } from "./Material";
import { AtmosphereLightingMode } from "./AtmosphereLighting";
import * as ViewerDefs from "./ViewerDefs";
import type { Attributions } from "./Attribution";
import { MaprayError, LogCode, LogLevel, LogSource, logOnce } from "./MaprayError";
import type PointCloudCollection from "./PointCloudCollection";
import Device from "./gpu/Device";
import GpuBuffer from "./gpu/GpuBuffer";
import WebGL2Buffer from "./gpu/webgl2/WebGL2Buffer";

import type PointCloudDebugPlugin from "./debug/PointCloudDebugPlugin";


/**
 * 点群データを表現するクラス
 *
 * ```typescript
 * const provider = new mapray.StandardPointCloudProvider({
 *     resource: {
 *         prefix: "https://..."
 *     }
 * });
 * const point_cloud = viewer.point_cloud_collection.add( provider );
 * point_cloud.setPointShape( mapray.PointCloud.PointShapeType.GRADIENT_CIRCLE );
 * ```
 *
 * プロバイダのメタデータは、WebGPU では読み込まれない ({@link PointCloudProvider.Metadata})。
 *
 * @see {@link PointCloudProvider}
 */
class PointCloud {

    private readonly _glenv: GLEnv;

    private readonly _scene: Scene;

    private readonly _provider: PointCloudProvider;

    private _root: PointCloud.Box;

    private _matrix: Matrix;

    private _matrix_is_identity: boolean = true;

    private _points_per_pixel: number;

    private _plane_threshold: number = 0.8;

    private _point_shape: PointCloud.PointShapeType;

    private _point_size_type: PointCloud.PointSizeType;

    private _point_size: number;

    private _point_size_limit: number;

    private _visibility: boolean;

    private _atm_lighting_mode: AtmosphereLightingMode;

    private _rid?: number;

    private _filter?: PointCloudFilter;

    /**
     * この `PointCloud` が生成し、破棄する責任を持つ既定のマテリアル。
     * 利用者が渡したマテリアルは入れない。
     *
     * @internal
     */
    private _default_material?: PointCloudMaterial;

    private _material: PointCloudMaterial;

    /** 描画で例外を投げたマテリアル。{@link setMaterial} で替えるまで、この点群を描かない */
    private _failed_material: PointCloudMaterial | null = null;

    /** @internal */
    private _is_destroyed: boolean = false;

    private _debug_plugin?: PointCloudDebugPlugin;

    private _listeners: {
        [key: string]: PointCloud.Listener[];
        "load": PointCloud.Listener[];
        "unload": PointCloud.Listener[];
    };


    private readonly _show_attributions: boolean;


    /**
     * @param scene 所属するシーン
     * @param provider プロバイダ
     * @param add_options  {@link PointCloudCollection.add} のオプション
     * @throws Error  WebGPU で `option.material` に継承したマテリアルを渡したとき
     */
    constructor( scene: Scene, option: PointCloud.Option | PointCloudProvider, add_options?: PointCloudCollection.AddOption )
    {
        this._show_attributions = add_options?.show_attributions ?? false;
        this._glenv = scene.glenv;
        this._scene = scene;

        this._listeners = {
            "load": [],
            "unload": [],
        };

        if ( option instanceof PointCloudProvider ) {
            this._provider = option;
            this._default_material = new PointCloudMaterial( scene.viewer, {} );
            this._material = this._default_material;
        }
        else {
            PointCloud._assertMaterialAvailable( scene.glenv, option.material );
            this._provider = option.provider;
            this._material = option.material;
        }

        this._root = PointCloud.Box.createRoot( this );
        this._matrix = GeoMath.setIdentity( GeoMath.createMatrix() );

        // properties
        this._points_per_pixel = 0.7;
        this._point_shape = PointCloud.PointShapeType.CIRCLE;
        this._point_size_type = PointCloud.PointSizeType.FLEXIBLE;
        this._point_size = 1;
        this._point_size_limit = 10;
        this._visibility = true;
        this._atm_lighting_mode = AtmosphereLightingMode.INHERIT;
    }


    /**
     * 初期化
     * {@link PointCloudBoxCollector} へ追加時に自動的に呼ばれる。
     * @internal
     */
    async init() {
        await this._provider.init();
        if ( this._is_destroyed ) {
            return;
        }

        const content_root = this._provider.getContentRoot();
        if ( content_root ) {
            this._root = PointCloud.Box.createRoot( this, content_root );
        }
    }

    /**
     * 破棄
     * {@link PointCloudBoxCollector} から削除時に自動的に呼ばれる。
     * @internal
     */
    async destroy() {
        if ( this._is_destroyed ) {
            return;
        }
        this._is_destroyed = true;
        this.setDebugPlugin( undefined );
        this._disposeDefaultMaterial();
        if (this._provider) {
            await this._provider.destroy();
        }
        if (this._root) {
            await this._root.dispose();
        }
    }


    /**
     * 指定した種類のイベントリスナーを登録します。
     * @experimental
     * @param type イベント種別
     * @param listener リスナー
     */
    addEventListener( type: PointCloud.EventType, listener: PointCloud.Listener ): void {
        const listeners = this._listeners[ type ];
        if ( !listeners ) {
            throw new Error(`${type} not found`);
        }
        listeners.push( listener );
    }


    /**
     * 指定した種類のイベントリスナーを削除します。
     * @experimental
     * @param type イベント種別
     * @param listener リスナー
     */
    removeEventListener( type: PointCloud.EventType, listener: PointCloud.Listener ): void {
        const listeners = this._listeners[ type ];
        if ( !listeners ) {
            throw new Error(`${type} not found`);
        }
        const index = listeners.indexOf( listener );
        if ( index !== -1 ) {
            listeners.splice( index, 1 );
        }
    }


    /**
     * リスナーにイベントが起きたことを通知します。
     * @experimental
     * @internal
     * @param type イベント種別
     * @param event イベント
     */
    notifyEvent( type: PointCloud.EventType, event: PointCloud.Event ): void {
        const listeners = this._listeners[ type ];
        if ( !listeners ) {
            throw new Error(`${type} not found`);
        }
        for ( let listener of listeners ) {
            listener( event );
        }
    }


    /**
     * 行列を設定
     */
    setMatrix( mat: Matrix ): void
    {
        GeoMath.copyMatrix( mat, this._matrix );
        this._matrix_is_identity = mat.every( ( v, i ) => v === ( i % 5 === 0 ? 1 : 0 ) );
    }


    /**
     * 行列が単位行列か
     *
     * compute ラスタは点群の行列を掛けずに投影するので、単位行列でない点群はクワッド描画経路で描く
     * ({@link RenderStage.encodePointsCompute})。
     *
     * @internal
     */
    isMatrixIdentity(): boolean
    {
        return this._matrix_is_identity;
    }


    /**
     * 行列を取得
     * @param dst 結果を保持する行列
     */
    getMatrix( dst: Matrix ): Matrix
    {
        return GeoMath.copyMatrix( this._matrix, dst );
    }


    /**
     * @experimental
     */
    getFilter() {
        return this._filter;
    }


    /**
     * @experimental
     */
    setFilter( filter?: PointCloudFilter ) {
        this._filter = filter;
    }


    /**
     * @experimental
     */
    clearFilter() {
        this._filter = undefined;
    }


    /**
     * 可視性フラグを取得
     */
    getVisibility(): boolean
    {
        return this._visibility;
    }


     /**
      * 可視性フラグを設定
      * @param visibility  可視性フラグ
      */
     setVisibility( visibility: boolean )
     {
         this._visibility = visibility;
     }


    /**
     * @internal
     */
    get glenv() { return this._glenv }


    /**
     * @internal
     */
    get scene() { return this._scene }


    /**
     * 問題を {@link Viewer.addEventListenerForLog} へ出す。
     *
     * target が無い問題には、この点群を target として付ける。source が無い問題の source は点群にする。
     * @internal
     */
    log( error: MaprayError ): void
    {
        this._scene.viewer.log( error.with( { target: error.target ?? this } ), LogSource.POINT_CLOUD );
    }


    /**
     * プロバイダ
     */
    get provider() { return this._provider; }


    /**
     * 出典欄に出す出典 (`show_attributions` で、点群を表示している間だけ)
     * @internal
     */
    getDisplayedAttributions(): Attributions | undefined
    {
        if ( !this._show_attributions || !this._visibility || !this._scene.viewer.getVisibility( ViewerDefs.Category.POINT_CLOUD ) ) {
            return undefined;
        }
        return this._provider.getAttributions();
    }


    /**
     * ルートBox
     * @internal
     */
    get root() { return this._root };


    /**
     * バウンディングボックスを算出
     */
    getBounds(): GeoRegion
    {
        return this._provider.getBounds();
    }


    /**
     * 読み込み済みの `Box` を引数として、指定されたコールバック関数を呼び出します。
     * 読み込み済みとは、`Box.status == PointCloud.Status.LOADED` を満たす `Box` を指します。
     * @experimental
     * @param callback コールバック関数
     */
    forEach( callback: ( box: PointCloud.Box ) => void ) {
        this.root.forEach( callback );
    }


    /**
     * 渡された座標に最も近い点のGOCS座標を返す。
     * 最大距離よりも近い点が見つからない場合はundefinedを返す。
     * @experimental
     * @param pos GOCS座標系
     * @param max_distance 最大距離（デフォルト: 5m）
     */
    getNearestPointPosition( pos: Vector3, max_distance: number = 5 ): Vector3 | undefined {
        let nearest: Vector3 | undefined;
        let nearest_dist_sq = max_distance * max_distance;

        this.root.forEach( box => {
            // @ts-ignore
            const child_indices = box._metaInfo?.indices;
            if ( !child_indices ) {
                return;
            }

            // Boxを8分割した領域ごとに最近傍点を探す
            for (let i=0; i<8; i++) {
                const child = box.getChild( i );
                if ( child && child.is_loaded ) {
                    continue;
                }

                // 領域が探索範囲外にある場合、スキップする
                let dist_sq = 0.0;
                for (let j=0; j<3; j++) {
                    const gocs_min = box.gocs_center[j] - ( ((i >> j) & 1) ? 0 : box.size );
                    const gocs_max = box.gocs_center[j] + ( ((i >> j) & 1) ? box.size : 0 );
                    const nearest_point = Math.max( gocs_min, Math.min( pos[j], gocs_max ) );
                    dist_sq += (nearest_point - pos[j]) * (nearest_point - pos[j]);
                }
                if ( dist_sq > nearest_dist_sq ) {
                    continue;
                }

                const vpos = GeoMath.createVector3();
                const vidx_init = (i == 0) ? 0 : child_indices[i-1];
                for (let vidx=vidx_init; vidx<child_indices[i]; vidx++) {
                    box.getVertexPosition( vidx, vpos );
                    const dist_sq = GeoMath.lengthSquared3([
                        pos[0] - vpos[0],
                        pos[1] - vpos[1],
                        pos[2] - vpos[2],
                    ]);
                    if ( dist_sq <= nearest_dist_sq ) {
                        nearest = GeoMath.createVector3( vpos );
                        nearest_dist_sq = dist_sq;
                    }
                }
            }
        }, { min: [ pos[0]-max_distance, pos[1]-max_distance, pos[2]-max_distance ],
             max: [ pos[0]+max_distance, pos[1]+max_distance, pos[2]+max_distance ]} );

        return nearest;
    }


    /**
     * マテリアルを設定
     *
     * `material` は呼び出し側が所有し、`PointCloud` は破棄しない。
     * `PointCloud` が生成した既定のマテリアルは、別のマテリアルに置き換えた時点で破棄される。
     * 継承したマテリアルは {@link PointCloudMaterial} を参照。
     * @experimental
     * @param material - マテリアル
     * @throws Error  WebGPU で継承したマテリアルを渡したとき
     */
    setMaterial( material: PointCloudMaterial ) {
        PointCloud._assertMaterialAvailable( this._glenv, material );
        this._material._detach( this ).catch( err => { console.error( err ); } );
        if ( material !== this._default_material ) {
            this._disposeDefaultMaterial();
        }
        this._material = material;
        this._failed_material = null;
        this._material._attach( this ).catch( err => { console.error( err ); } );
    }


    /**
     * いまのマテリアルが描画で例外を投げたか
     * @internal
     */
    get material_failed(): boolean
    {
        return this._failed_material === this._material;
    }


    /**
     * 描画に失敗したマテリアルを {@link setMaterial} で交換するまで描画対象から外す。マテリアルごとに一度ログで通知する。
     *
     * @internal
     */
    failMaterial( error: MaprayError ): void
    {
        this._failed_material = this._material;
        logOnce( this._material, error, e => this.log( e ) );
    }


    /**
     * 継承したマテリアルのフックと、名前で送る uniform は、マテリアル自身の GLSL プログラムが要る。
     * WebGPU のパイプラインはそれを持たないので、設定した時点で例外にする
     */
    private static _assertMaterialAvailable( glenv: GLEnv, material: PointCloudMaterial ): void
    {
        if ( material.is_builtin ) return;
        glenv.assertWebGL2Only( "a PointCloudMaterial subclass defined by the application",
                                "A pipeline cannot run its shader hooks and the uniforms it sets by name." );
    }


    /**
     * マテリアルを取得
     * @experimental
     */
    getMaterial() {
        return this._material;
    }


    // Properties

    /**
     * 点群Box読み込みを行う際の解像度[points/pixel]
     */
    getPointsPerPixel(): number { return this._points_per_pixel; }

    /**
     * 点群Box読み込みを行う際の解像度[points/pixel]を設定
     * @param val 設定する値
     */
    setPointsPerPixel( val: number ) {
        console.assert( val <= 1 );
        this._points_per_pixel = val;
    }

    /**
     * 点を描画する際の形状
     * @return {@link PointCloud.PointShapeType}
     */
    getPointShape() { return this._point_shape; }

    /**
     * 点を描画する際の形状を設定
     * @param {PointCloud.PointShapeType} val 設定する値
     */
    setPointShape( val: PointCloud.PointShapeType ) {
        this._point_shape = val;
    }

    /**
     * 大気ライティングモード (既定 INHERIT)
     * @see {@link PointCloud.setAtmosphereLightingMode}
     */
    get atmosphere_lighting_mode(): AtmosphereLightingMode { return this._atm_lighting_mode; }

    /**
     * 大気ライティングモードを設定する。
     *
     * - {@link mapray.AtmosphereLightingMode.INHERIT} (既定): viewer.atmosphere の全体デフォルトに追随
     *   (Atmosphere.setDefaultLightingMode による「まとめ変更」に従う)。
     * - AUTO    : エンジンが自動判定する。点群は法線を持たないため SIMPLE に解決される。
     * - PHYSICAL: 天頂近似の直達光 + アンビエント + 空気遠近の合成 (明示指定時のみ)。
     * - SIMPLE  : PHYSICAL から空気遠近の合成を除いたもの (軽量、明るさは PHYSICAL と同じ)。点群で推奨。
     * - OFF     : 大気エフェクト無効。点の色をそのまま表示。
     *
     * シェーダは実効モード別に再ビルド・キャッシュされ、次フレームから反映される。
     *
     * @param val 設定する {@link mapray.AtmosphereLightingMode}
     */
    setAtmosphereLightingMode( val: AtmosphereLightingMode ) {
        this._atm_lighting_mode = val;
    }

    /**
     * 点が平面上に分布しているかの閾値
     */
    get plane_threshold(): number { return this._plane_threshold; }

    /**
     * 点が平面上に分布しているかの閾値を設定。
     *
     * Box 内の点の分布の最も薄い方向の広がりが、Box の一辺に対してこの比率より
     * 小さい場合に平面上に分布しているとみなし、解像度計算を平面向けに切り替える。
     * 値を大きくするほど平面と判定されやすくなる。既定値は 0.8。
     * 0 を設定すると全てを平面でないと判定する。
     *
     * @param val 設定する値
     */
    setPlaneThreshold( val: number ) {
        this._plane_threshold = val;
    }

    /**
     * 点を描画する際のサイズの指定方法
     * @return {PointCloud.PointSizeType}
     */
    getPointSizeType() { return this._point_size_type; }

    /**
     * 点を描画する際のサイズの指定方法を設定
     * @param val 設定する値
     */
    setPointSizeType( val: PointCloud.PointSizeType ) {
        this._point_size_type = val;
    }

    /**
     * 点を描画する際のサイズ
     * point_size_typeにより単位が異なる
     * @see {@link PointCloud.getPointSizeType}
     */
    getPointSize(): number { return this._point_size; }

    /**
     * 点を描画する際のサイズを設定。
     * {@link PointCloud.setPointSizeType}により指定された値によって解釈される単位が異なる。
     * @param val 設定する値
     */
    setPointSize( val: number ) {
        console.assert( val > 0 );
        this._point_size = val;
    }

    /**
     * 点を描画する際の最大ピクセルサイズ
     */
    getPointSizeLimit(): number { return this._point_size_limit; }

    /**
     * 点を描画する際の最大ピクセルサイズを設定
     * @param val 設定する値
     */
    setPointSizeLimit( val: number ) {
        console.assert( val > 0 );
        this._point_size_limit = val;
    }

    /**
     * Render ID をセットする
     * @param id render id
     * @internal
     */
    setRenderId( id: number ): void {
        this._rid = id;
    }

    /**
     * Render IDを取得する
     * @returns render ID
     * @internal
     */
    getRenderId(): number | undefined {
        return this._rid;
    }


    /**
     * デバッグ表示プラグインを取得
     * @experimental
     */
    getDebugPlugin(): PointCloudDebugPlugin | undefined { return this._debug_plugin; }


    /**
     * デバッグ表示プラグインを設定。
     * `undefined` を設定するとデバッグ関連の処理は一切実行されなくなる。
     * @experimental
     */
    setDebugPlugin( plugin?: PointCloudDebugPlugin ): void
    {
        if ( this._debug_plugin === plugin ) return;
        this._debug_plugin?._detach();
        this._debug_plugin = plugin;
        this._debug_plugin?._attach( this );
    }


    /**
     * @internal
     */
    private _disposeDefaultMaterial(): void
    {
        const material = this._default_material;
        if ( material !== undefined ) {
            this._default_material = undefined;
            material.dispose();
        }
    }


    /**
     * デバッグプラグインの統計 `PointCloudDebugPlugin.Statistics.lod` に LOD の内訳を記録するか (既定値は `false`)。
     *
     * @internal
     */
    static lod_debug: boolean = false;

    /**
     * LOD のレベルの選び方 (既定 AUTO)。WebGPU だけが読む。WebGL2 は常に `DESCEND_BELOW_TARGET`
     * @internal
     */
    // 名前空間の enum はクラス本体より後に評価されるので 0 (AUTO) を直接書く
    static lod_mode: PointCloud.LodMode = 0;
}



namespace PointCloud {



export type EventType = "load" | "unload";


export interface Event {
    point_cloud: PointCloud;
    box: Box;
}

export type Listener = (event: Event) => void;



export interface Option {
    provider: PointCloudProvider;

    /**
     * マテリアル
     *
     * 呼び出し側が所有し、`PointCloud` は破棄しない。
     * 継承したマテリアルは {@link PointCloudMaterial} を参照。
     * @experimental
     */
    material: PointCloudMaterial;
}


/**
 * LOD のレベルの選び方
 * @internal
 */
export enum LodMode {
    /** `DESCEND_BELOW_TARGET` と同じ選び方 */
    AUTO,

    /**
     * 目標の点密度を挟む二つの LOD レベルから、点密度が目標に近い方を選ぶ。
     * 点のサイズが固定 (`PIXEL` または `MILLIMETERS`) の場合は、粗いレベルで点がまばらになり、背景が透けることがある。
     */
    NEAREST_LEVEL,

    /** 目標を下回ったら必ず 1 レベル降りる */
    DESCEND_BELOW_TARGET,
}


/**
 * デバッグプラグインの統計 (`PointCloudDebugPlugin.Statistics.lod`) の 1 レベル分
 * @internal
 */
export interface LodLevelStats {
    /** 箱の半辺長 [m] */
    size: number;

    /** 描画した箱の数 */
    boxes: number;

    /** 描画した点の数 */
    points: number;

    /** 実測点数と投影面積から見積もった箱の数 */
    measured_boxes: number;

    ppp_min: number;

    ppp_max: number;

    /** 点数で重み付けした ppp の和 */
    ppp_weighted_sum: number;

    /** 点数で重み付けした「格子の間隔による ppp」の和 */
    ppp_grid_weighted_sum: number;

    /** 点数で重み付けした「実測点数と投影面積による ppp」の和 */
    ppp_measured_weighted_sum: number;

    /** `eigenVectorLength[0] / size` の箱ごとの和 */
    ev0_ratio_sum: number;

    /** 視軸方向の距離 [m] の範囲 */
    depth_min: number;

    depth_max: number;
}





/**
 * 点描画の種類
 */
export enum PointShapeType {
    /**
     * 矩形
     */
    RECTANGLE,

    /**
     * 円
     */
    CIRCLE,

    /**
     * 境界線付きの円
     */
    CIRCLE_WITH_BORDER,

    /**
     * グラデーションで塗り潰した円
     */
    GRADIENT_CIRCLE,
};



export const ListOfPointShapeTypes = [
    PointShapeType.RECTANGLE,
    PointShapeType.CIRCLE,
    PointShapeType.CIRCLE_WITH_BORDER,
    PointShapeType.GRADIENT_CIRCLE,
];



/**
 * 点描画のサイズ指定方法の種類
 */
export enum PointSizeType {
    /**
     * setPointSize()により指定された値をピクセルとして解釈する
     */
    PIXEL,

    /**
     * setPointSize()により指定された値をmmとして解釈する
     */
    MILLIMETERS,

    /**
     * setPointSize()により指定された値を参照せず、表示位置に応じて適切なサイズを自動的に指定する。
     */
    FLEXIBLE,
};



/**
 * 点群ツリーを構成するノード。
 * ルート要素(level === 0) は、Box.createRoot()を用いて作成する。
 */
export class Box {

    /**
     * 親Box
     */
    private _parent?: Box;

    /**
     * 所属するPointCloud。
     * ルート要素の場合は {@link Box.createRoot} で設定される。
     */
    private _owner!: PointCloud;

    /** レベル */
    level: number;

    /** x */
    x: number;

    /** y */
    y: number;

    /** z */
    z: number;

    /**
     * Box一辺の半分の長さ
     * @internal
     */
    size: number;

    /**
     * 軸方向に投影した際の面積
     * @internal
     */
    proj_area: number;


    /**
     * GOCS座標系でのBoxの中心位置
     */
    gocs_center: Vector3;

    /**
     * GOCS座標系での上方向
     */
    private _upward_vector?: Vector3;

    /**
     * GOCS座標系でのBoxの最小位置
     * @internal
     */
    gocs_min: Vector3;

    /**
     * GOCS座標系でのBoxの最大位置
     * @internal
     */
    gocs_max: Vector3;

    /**
     * 
     * @internal
     */
    private _status: PointCloud.Status;

    /**
     * 子Box、セルに関する情報
     */
    private _metaInfo!: PointCloud.BoxInfo;


    /** 子のセルごとの点の終わり (累積のインデックス、8 個)。セルの情報が無ければ `undefined` @internal */
    get cell_ends(): ArrayLike<number> | undefined { return this._metaInfo?.indices; }

    /**
     * 子Box。
     * `(u, v, w)` のインデックスは `(u | v << 1 | w << 2)` によって算出される。
     * @internal
     */
    private _children: [ Box?, Box?, Box?, Box?, Box?, Box?, Box?, Box? ];

    /**
     * @internal
     */
    average!: Vector3;

    /**
     * @internal
     */
    eigenVector!: [ Vector3, Vector3, Vector3 ];

    /**
     * @internal
     */
    eigenVectorLength!: [ number, number, number ];

    /**
     * @internal
     */
    private _vertex_buffer!: WebGLBuffer;

    /** 頂点バッファ。GL を直接呼ぶ描画は `_vertex_buffer` (生のハンドル) を使う */
    private _vertex_gpu_buffer?: GpuBuffer;

    /**
     * @internal
     */
    private _vertex_values!: Float32Array | Uint8Array;

    /**
     * 量子化フォーマットの場合のみ設定される。
     * @internal
     */
    private _vertex_view?: DataView;

    /**
     * 頂点座標の基準点(GOCS)
     * @internal
     */
    private _vertex_origin: Vector3;

    /**
     * 頂点座標に掛かるスケール
     * @internal
     */
    private _vertex_scale: number = 1;

    /**
     * @internal
     */
    private _vertex_length!: number;

    /**
     * @internal
     */
    private _vertex_attribs!: AttributeBindInfoDict;

    /**
     * @internal
     */
    private _abort_controller?: AbortController;


    /**
     * @param parent 親Box(level === 0の場合はnull)
     * @param level レベル
     * @param x x
     * @param y y
     * @param z z
     */
    constructor( parent: Box | undefined, level: number, x: number, y: number, z: number )
    {
        this._parent = parent;
        if (parent) {
            this._owner = parent._owner;
        }

        this.level = level;
        this.x = x;
        this.y = y;
        this.z = z;

        /*
        2次元(X,Y)までを下記に図示する。Z軸についても同様。
        ^ Y
        |
        +-------------+-------------M
        | cell (0, 1) | cell (1, 1) |
        |             |             |   c: gocs_center [GOCS]
        |             |             |   m: gocs_min [GOCS]
        |             |             |   M: gocs_max [GOCS]
        |             |             |
        +-------------c-------------+
        | cell (0, 0) | cell (1, 0) |
        |             |             |
        |             |             |
        |             |             |
        |             |             |
        m-------------+-------------+ --> X
                      |<--size[m]-->|
        */

        const size = this.size = (
            level ===  0 ? 2147483648: // 2^31
            level  <  31 ? 1 << (31-level):
            Math.pow(0.5, level-31)
        );

        this.proj_area = 4.0 * size * size;

        this.gocs_center = GeoMath.createVector3([
                MIN_INT + (2 * x + 1) * size,
                MIN_INT + (2 * y + 1) * size,
                MIN_INT + (2 * z + 1) * size
        ]);

        this.gocs_min = GeoMath.createVector3([
                this.gocs_center[0] - size,
                this.gocs_center[1] - size,
                this.gocs_center[2] - size
        ]);

        this.gocs_max = GeoMath.createVector3([
                this.gocs_center[0] + size,
                this.gocs_center[1] + size,
                this.gocs_center[2] + size
        ]);

        this._vertex_origin = this.gocs_center;

        this._status = Box.Status.NOT_LOADED;

        this._children = [
            undefined, undefined, undefined, undefined,
            undefined, undefined, undefined, undefined,
        ];

        this._vertex_attribs = {};
    }

    /**
     * 読み込み済みの `Box` を引数として、指定されたコールバック関数を呼び出します。
     * 読み込み済みとは、`Box.status == PointCloud.Status.LOADED` を満たす `Box` を指します。
     * `bounds` が指定された場合は、`bounds`と交差するBoxのみを対象としてコールバック関数を呼び出します。
     * @experimental
     * @param callback コールバック関数
     * @param bounds バウンディングボックス（GOCS座標）
     */
    forEach( callback: ( box: PointCloud.Box ) => void, bounds?: { min: Vector3, max: Vector3 } ) {
        if ( bounds ) {
            // Check for intersection along each dimension (x, y, z)
            if ( bounds.max[0] < this.gocs_min[0] || bounds.min[0] > this.gocs_max[0] ||
                 bounds.max[1] < this.gocs_min[1] || bounds.min[1] > this.gocs_max[1] ||
                 bounds.max[2] < this.gocs_min[2] || bounds.min[2] > this.gocs_max[2] ) {
                return;
            }
        }

        for (let i=0; i<this._children.length; i++) {
            const child = this._children[i];
            if ( child && child.status === Box.Status.LOADED ) {
                child.forEach( callback, bounds );
            }
        }
        callback( this );
    }



    /**
     * 読み込みステータス
     */
    get status() {
        return this._status;
    }


    /**
     * 読み込みが完了しているか
     */
    get is_loaded() {
        return this._status === Box.Status.LOADED;
    }


    /**
     * PointCloudオブジェクト
     */
    get owner(): PointCloud {
        return this._owner;
    }


    /**
     * 親ノード
     */
    get parent(): Box | undefined {
        return this._parent;
    }


    /**
     * @internal
     */
    get vertex_attribs() {
        return this._vertex_attribs;
    }


    /**
     * 組み込み属性 (`a_position` と `a_color`) 以外の頂点属性を持つか。
     * `registerFloatVertexBuffer` で追加した属性はディスクリプタのスロット 0 に入らないため、
     * マテリアルは WebGL を直接呼び出す描画へ切り替える。
     *
     * @internal
     */
    get has_extra_vertex_buffers(): boolean {
        for ( const name in this._vertex_attribs ) {
            if ( name !== "a_position" && name !== "a_color" ) return true;
        }
        return false;
    }


    /**
     * 頂点座標の基準点(GOCS)。頂点属性の値にスケール {@link vertex_scale} を掛けて加算すると GOCS 座標になる。
     * @internal
     */
    get vertex_origin(): Vector3 {
        return this._vertex_origin;
    }


    /**
     * 頂点バッファ
     *
     * エンコーダはこれを直にバインドする。GL を直接呼ぶ描画は `vertex_attribs` の生のハンドルを
     * `vertexAttribPointer` へ渡す。
     *
     * @internal
     */
    get vertex_gpu_buffer(): GpuBuffer | undefined {
        return this._vertex_gpu_buffer;
    }


    /**
     * 頂点座標に掛かるスケール
     * @internal
     */
    get vertex_scale(): number {
        return this._vertex_scale;
    }


    /**
     * 頂点バッファが量子化フォーマットか (読み込み前は false)
     *
     * ディスクリプタのバリアント (`PointCloudPipeline.Variant.quantized`) と compute ラスタの読み方が変わる
     * @internal
     */
    get is_quantized(): boolean {
        return this._vertex_view !== undefined;
    }


    /**
     * 上方向のベクトル
     */
    get upward_vector(): Vector3 {
        let upward_vector = this._upward_vector;
        if ( !upward_vector ) {
            const gp = new GeoPoint();
            gp.setFromGocs( this.gocs_center );
            upward_vector = this._upward_vector = gp.getUpwardVector( GeoMath.createVector3() );
        }
        return upward_vector;
    }


    /**
     * Boxに含まれる点の数
     */
    get vertex_length(): number
    {
        return this._metaInfo?.indices[7] || 0;
    }


    /**
     * 子Boxの情報を取得
     * 
     * @param index 番号
     */
    getChildInfo( index: number ): PointCloud.ChildInfo | undefined
    {
        if (!this._metaInfo) return undefined;
        return this._metaInfo.children[ index ];
    }


    /**
     * Box領域を8分割した領域ごとに点が存在するかを調べる。
     * 
     * @param index 子Boxと同様の順番
     * @return 点が存在する場合に `true` となる。
     */
    cellPointsAvailable( index: number ): boolean
    {
        return (
            this._metaInfo &&
            (index === 0 ?
                this._metaInfo.indices[ index ] > 0:
                this._metaInfo.indices[ index ] > this._metaInfo.indices[ index - 1 ]
            )
        );
    }


    /**
     * Box領域を8分割した領域ごとに点の数を調べる
     *
     * @internal
     * @param index 子Boxと同様の順番
     * @return 点の数
     */
    getNumPoints( index?: number ): number
    {
        if ( !this._metaInfo ) return -1;
        if ( index === undefined ) {
            return this._metaInfo.indices[7];
        }
        else {
            return ( index === 0 ?
                this._metaInfo.indices[ index ] :
                this._metaInfo.indices[ index ] - this._metaInfo.indices[ index - 1 ]
            );
        }
    }


    /**
     * 子Boxの番号を返します。
     * @param child 子Box
     */
    indexOf( child: Box ): number
    {
        return this._children.indexOf( child );
    }


    /**
     * カリングするか？
     * @param  clip_planes  クリップ平面配列
     * @return 見えないとき `true`, 見えるまたは不明のとき `false`
     */
    isInvisible( clip_planes: Vector4[] ): boolean
    {
        if ( this.level === 0 ) return false;

        const xmin = this.gocs_min[0];
        const xmax = this.gocs_max[0];
        const ymin = this.gocs_min[1];
        const ymax = this.gocs_max[1];
        const zmin = this.gocs_min[2];
        const zmax = this.gocs_max[2];

        for ( let i = 0; i < clip_planes.length; ++i ) {
            const  p = clip_planes[i];
            const px = p[0];
            const py = p[1];
            const pz = p[2];
            const pw = p[3];

            // 以下がすべて成り立つとボックス全体は平面の裏側にある
            //   px*xmin + py*ymin + pz*zmin + pw < 0
            //   px*xmax + py*ymin + pz*zmin + pw < 0
            //   px*xmin + py*ymax + pz*zmin + pw < 0
            //   px*xmax + py*ymax + pz*zmin + pw < 0
            //   px*xmin + py*ymin + pz*zmax + pw < 0
            //   px*xmax + py*ymin + pz*zmax + pw < 0
            //   px*xmin + py*ymax + pz*zmax + pw < 0
            //   px*xmax + py*ymax + pz*zmax + pw < 0

            const c0 =  px*xmin + py*ymin;
            const c1 =  px*xmax + py*ymin;
            const c2 =  px*xmin + py*ymax;
            const c3 =  px*xmax + py*ymax;
            const c4 = -pz*zmin - pw;
            const c5 = -pz*zmax - pw;

            if ( c0 < c4 && c1 < c4 && c2 < c4 && c3 < c4 &&
                 c0 < c5 && c1 < c5 && c2 < c5 && c3 < c5 ) {
                // ボックス全体が平面の裏側にあるので見えない
                return true;
            }
        }

        return false;  // 見えている可能性がある
    }


    /**
     * 頂点座標の復元パラメータを設定します。
     *
     * 量子化レコードの [0, 65535] は Box の範囲 [gocs_min, gocs_max] に対応する。
     * @internal
     */
    private _setupVertexDecode( is_quantized: boolean ): void {
        if ( is_quantized ) {
            this._vertex_origin = this.gocs_min;
            this._vertex_scale  = 2 * this.size;
        }
        else {
            this._vertex_origin = this.gocs_center;
            this._vertex_scale  = 1;
        }
    }


    /**
     * 頂点位置を取得します。
     * 座標値は `Gocs座標系` です。
     * @experimental
     */
    getVertexPosition( vertexIndex: number, dst: Vector3 ): Vector3 {
        const view = this._vertex_view;
        if ( view ) {
            // 量子化ステップは Box の大きさに比例するため、浅いレベルの Box では
            // 測量精度より粗い値が返る。厳密な座標が必要な場合は深いレベルから読むこと。
            let offset = vertexIndex * PointCloudProvider.QUANTIZED_STRIDE + PointCloudProvider.QUANTIZED_OFFSET.POSITION;
            const scale = this._vertex_scale / 65535;
            dst[0] = view.getUint16( offset,     true ) * scale + this._vertex_origin[0];
            dst[1] = view.getUint16( offset + 2, true ) * scale + this._vertex_origin[1];
            dst[2] = view.getUint16( offset + 4, true ) * scale + this._vertex_origin[2];
            return dst;
        }
        let index = vertexIndex * 6;
        dst[0] = this._vertex_values[index++] + this.gocs_center[0];
        dst[1] = this._vertex_values[index++] + this.gocs_center[1];
        dst[2] = this._vertex_values[index++] + this.gocs_center[2];
        return dst;
    }


    /**
     * 頂点色を取得します。
     * @experimental
     */
    getVertexColor( vertexIndex: number, dst: Vector3 ): Vector3 {
        const view = this._vertex_view;
        if ( view ) {
            let offset = vertexIndex * PointCloudProvider.QUANTIZED_STRIDE + PointCloudProvider.QUANTIZED_OFFSET.COLOR;
            dst[0] = view.getUint8( offset++ ) / 255;
            dst[1] = view.getUint8( offset++ ) / 255;
            dst[2] = view.getUint8( offset++ ) / 255;
            return dst;
        }
        let index = vertexIndex * 6 + 3;
        dst[0] = this._vertex_values[index++];
        dst[1] = this._vertex_values[index++];
        dst[2] = this._vertex_values[index++];
        return dst;
    }


    private _uploadVertices( values: Float32Array | Uint8Array, is_quantized: boolean,
                             byte_stride: number, number_of_points: number ): void
    {
        const device = this._owner.glenv.device;
        // 量子化フォーマットは転送フォーマットのままではバインドできないので詰め替える
        // (PointCloudProvider.packQuantizedForVertexBuffer)。compute ラスタも詰め替えた並びを読む
        const vertex_data = is_quantized
            ? PointCloudProvider.packQuantizedForVertexBuffer( values as Uint8Array, number_of_points )
            : values;

        // compute ラスタが同じバッファを storage として読む (WebGPU のみ)
        this._vertex_gpu_buffer = device.createBuffer(
            GpuBuffer.alignedByteSize( vertex_data.byteLength ),
            device.features.has( Device.Feature.COMPUTE ) ? GpuBuffer.Usage.VERTEX_STORAGE : GpuBuffer.Usage.VERTEX );
        this._vertex_gpu_buffer.write( vertex_data );

        // GL を直接呼ぶ描画は生の `WebGLBuffer` を `vertexAttribPointer` へ渡すので `_vertex_attribs` も
        // 作る。WebGPU に `WebGLBuffer` は無いので辞書は作らない
        if ( this._owner.glenv.backend === Device.Backend.WEBGL2 ) {
            const gl = this._owner.glenv.context;
            this._vertex_buffer = ( this._vertex_gpu_buffer as WebGL2Buffer ).handle;
            if ( is_quantized ) {
                /*
                 * +------------+-----+-----------+----
                 * | a_position | pad | a_color   | ...
                 * +------------+-----+-----------+----
                 *
                 * |<---6 B---->|<2 B>|<---4 B--->|
                 *
                 * packQuantizedForVertexBuffer() で詰め替えた後のレイアウト。
                 * 正規化された [0,1] の値として読み込ませ、Box 範囲への復元は
                 * u_obj_to_clip に畳み込む(_vertex_origin / _vertex_scale)。
                 *
                 * どちらも 4 成分でバインドする。3 成分の正規化整数はドライバがネイティブに
                 * 扱えず、タイルごとの詰め替えを誘発する。
                 */
                this._vertex_attribs = {
                    "a_position": {
                        buffer:         this._vertex_buffer,
                        num_components: 4,
                        component_type: gl.UNSIGNED_SHORT,
                        normalized:     true,
                        byte_stride:    byte_stride,
                        byte_offset:    PointCloudProvider.QUANTIZED_GPU_OFFSET.POSITION
                    },
                    "a_color": {
                        buffer:         this._vertex_buffer,
                        num_components: 4,
                        component_type: gl.UNSIGNED_BYTE,
                        normalized:     true,
                        byte_stride:    byte_stride,
                        byte_offset:    PointCloudProvider.QUANTIZED_GPU_OFFSET.COLOR
                    }
                };
            }
            else {
                /*
                 * +------------+------------+----
                 * | a_position | a_color    | ...
                 * +------------+------------+----
                 *
                 * |<---12 B--->|<---12 B--->|
                 */
                this._vertex_attribs = {
                    "a_position": {
                        buffer:         this._vertex_buffer,
                        num_components: 3,
                        component_type: gl.FLOAT,
                        normalized:     false,
                        byte_stride:    byte_stride,
                        byte_offset:    0
                    },
                    "a_color": {
                        buffer:         this._vertex_buffer,
                        num_components: 3,
                        component_type: gl.FLOAT,
                        normalized:     false,
                        byte_stride:    byte_stride,
                        byte_offset:    12
                    }
                };
            }
        }
    }


    /**
     * 点群の読み込み処理
     */
    async load(): Promise<void> {
        if ( !this._owner.provider.isReady() ) return;
        this._status = Box.Status.LOADING;

        try {
            this._abort_controller = new AbortController();
            const event = await this._owner.provider.requestTile( this.level, this.x, this.y, this.z, {
                signal: this._abort_controller.signal,
            } );

            // @ts-ignore
            if ( this._status === PointCloud.Status.DESTROYED ) {
                return;
            }
            const children = [];
            {
                let childFlags = event.header.childFlags;
                for ( let i=7; i>=0; --i ) {
                    if (childFlags & 1) {
                        children[i] = {};
                    }
                    childFlags = childFlags >> 1;
                }
            }
            this._metaInfo = {
                children: children,
                indices: event.header.indices,
            };

            this.average = event.header.average;
            this.eigenVector = event.header.eigenVector;
            this.eigenVectorLength = event.header.eigenVectorLength;

            const values = event.body;
            const format = this._owner.provider.getInfo().format;
            const is_quantized = format === PointCloudProvider.Format.QUANTIZED;
            const byte_stride = PointCloudProvider.getPointStride( format );
            const number_of_points = values.byteLength / byte_stride;

            ASSERT: {
                for ( let i=0; i<8; ++i ) {
                    if (this._metaInfo.indices[i] > number_of_points) {
                        console.log("warning fix indices");
                        this._metaInfo.indices[i] = number_of_points;
                    }
                }
            }

            this._vertex_values = values;
            this._vertex_view = is_quantized ? new DataView( values.buffer, values.byteOffset, values.byteLength ) : undefined;
            this._setupVertexDecode( is_quantized );
            this._vertex_length = number_of_points;

            // 子だけを持つ箱も読み込み済みにして、次の探索で子へ進める。
            if ( number_of_points > 0 ) this._uploadVertices( values, is_quantized, byte_stride, number_of_points );

            const metadata = this._owner.provider.getMetadata();
            if ( number_of_points > 0 && metadata && event.metadata && !Box._isRuntimeVertexBufferAvailable( this._owner.glenv ) ) {
                const owner = this._owner;
                logOnce( owner, new MaprayError( LogCode.UNSUPPORTED_FEATURE,
                    "point cloud metadata is not loaded on the WebGPU backend; the points are drawn without it",
                    { level: LogLevel.WARNING, feature: "point cloud metadata" } ), e => owner.log( e ) );
            }
            else if ( number_of_points > 0 && metadata && event.metadata ) {
                let byte_stride = 0;
                for ( const entry of metadata.entries ) {
                    const typeInfo = TypeInfo[entry.type];
                    if ( typeInfo ) {
                        byte_stride += typeInfo.byte_size * entry.size;
                    }
                    else {
                        console.error( "point cloud metadata type not supported: " + entry.type );
                        break; // because we couldn't estimate offset
                    }
                }
                let byte_offset = 0;
                for ( const entry of metadata.entries ) {
                    const typeInfo = TypeInfo[entry.type];
                    if ( typeInfo ) {
                        this.registerFloatVertexBuffer( entry.name, {
                                num_components: entry.size,
                                byte_stride: byte_stride,
                                byte_offset: byte_offset,
                        }, event.metadata );
                        byte_offset += typeInfo.byte_size * entry.size;
                    }
                }
            }

            this._status = Box.Status.LOADED;

            this.owner.notifyEvent( "load", {
                    point_cloud: this.owner,
                    box: this,
            });
        }
        catch ( error: unknown ) {
            let skip_error = false;
            if ( error && typeof( error ) === "object" ) {
                if ( "message" in error ) {
                    skip_error ||= (
                        error.message === "cancel" ||
                        error.message === "not loading" ||
                        error.message === "The user aborted a request."
                    );
                }
                if ( "is_aborted" in error && typeof( error.is_aborted ) === "boolean" ) {
                    skip_error ||= error.is_aborted;
                }
            }
            if ( !skip_error ) {
                console.log( error );
                this._status = Box.Status.DESTROYED;
            }
        };
    }


    /**
     * VertexBufferを登録します。
     * 実行時の頂点バッファは {@link PointCloudMaterial} を参照。
     * @experimental
     * @param name
     * @param attribute
     * @param values
     * @throws Error  WebGPU で呼んだとき
     */
    public registerFloatVertexBuffer( name: string, attribute: { num_components: number, byte_stride: number, byte_offset: number }, values: Float32Array ): void {
        if ( this._vertex_attribs[ name ] ) {
            throw new Error("vertex attribute already exists: " + name);
        }
        Box._assertRuntimeVertexBufferAvailable( this._owner.glenv, "registerFloatVertexBuffer" );
        const gl = this._owner.glenv.context;
        const buffer = gl.createBuffer();
        if ( !buffer ) throw new Error( "failed to create buffer" );
        gl.bindBuffer( gl.ARRAY_BUFFER, buffer );
        gl.bufferData( gl.ARRAY_BUFFER, values, gl.STREAM_DRAW );
        gl.bindBuffer( gl.ARRAY_BUFFER, null );
        this._vertex_attribs[ name ] = {
            buffer: buffer,
            num_components: attribute.num_components,
            component_type: gl.FLOAT,
            normalized: false,
            byte_stride: attribute.byte_stride,
            byte_offset: attribute.byte_offset,
        };
    }


    /**
     * 頂点バッファが登録されているか確認します
     * @experimental
     */
    public isFloatVertexBufferAvailable( name: string ): boolean {
        return !!this._vertex_attribs[ name ];
    }


    /**
     * 実行時に頂点バッファを変更できるかを返す。
     * WebGPU のパイプラインでは頂点レイアウトが生成時に決まるため、実行時には属性を追加できない。
     */
    private static _isRuntimeVertexBufferAvailable( glenv: GLEnv ): boolean
    {
        return glenv.backend === Device.Backend.WEBGL2;
    }


    /**
     * 実行時に頂点バッファを登録・更新・削除できるかを検証し、できない場合は例外を投げる。
     */
    private static _assertRuntimeVertexBufferAvailable( glenv: GLEnv, what: string ): void
    {
        if ( !Box._isRuntimeVertexBufferAvailable( glenv ) ) {
            throw GLEnv.webgl2OnlyError( what, "The vertex layout of a pipeline is fixed when it is created." );
        }
    }


    /**
     * 頂点バッファの値を更新します
     * 実行時の頂点バッファは {@link PointCloudMaterial} を参照。
     * @experimental
     * @throws Error  WebGPU で呼んだとき
     */
    public updateFloatVertexBuffer( name: string, values: Float32Array ): void {
        // 登録が WebGPU で例外なので、更新も同じ扱いにする
        Box._assertRuntimeVertexBufferAvailable( this._owner.glenv, "updateFloatVertexBuffer" );
        const vertex_attrib = this._vertex_attribs[ name ];
        if ( !vertex_attrib ) {
            throw new Error("point attribute is not exists");
        }
        const gl = this._owner.glenv.context;
        gl.bindBuffer( gl.ARRAY_BUFFER, vertex_attrib.buffer );
        gl.bufferSubData( gl.ARRAY_BUFFER, 0, values );
        gl.bindBuffer( gl.ARRAY_BUFFER, null );
    }


    /**
     * バッファを削除します
     * 実行時の頂点バッファは {@link PointCloudMaterial} を参照。
     * @experimental
     * @throws Error  WebGPU で呼んだとき
     */
    public unregisterFloatVertexBuffer( name: string ): void {
        Box._assertRuntimeVertexBufferAvailable( this._owner.glenv, "unregisterFloatVertexBuffer" );
        const vertex_attrib = this._vertex_attribs[ name ];
        if ( !vertex_attrib ) {
            throw new Error("point attribute is not exists");
        }
        delete this._vertex_attribs[ name ];
        let bufferIsStillNeeded = false;
        for ( const va of Object.values( this._vertex_attribs ) ) {
            if ( va && va.buffer === vertex_attrib.buffer ) {
                bufferIsStillNeeded = true;
                break;
            }
        }
        if ( !bufferIsStillNeeded ) {
            const gl = this._owner.glenv.context;
            gl.deleteBuffer( vertex_attrib.buffer );
        }
    }


    /**
     * 子Boxを生成。(すでに存在する場合は既存のBoxを返す)
     * LOADED 状態でのみ呼ぶことができる
     * 
     * @param index 番号
     */
    newChild( index: number ): Box | undefined
    {
        const [ u, v, w ] = PointCloud.CHILDREN_INDICES[ index ];
        return this.newChildAt( u, v, w );
    }


    /**
     * 子Boxを生成。(すでに存在する場合は既存のBoxを返す)
     * LOADED 状態でのみ呼ぶことができる
     * 
     * @param u x方向-側は0、+側は1
     * @param v y方向-側は0、+側は1
     * @param w z方向-側は0、+側は1
     */
    newChildAt( u: number, v: number, w: number ): Box | undefined
    {
        console.assert( this._status === Box.Status.LOADED );
        const index = u | v << 1 | w << 2;
        const child = this._children[ index ];
        if ( child ) return child;

        if ( !this.getChildInfo( index ) ) return undefined;

        return this._children[ index ] = new Box( this,
            this.level + 1,
            (this.x * 2) + u,
            (this.y * 2) + v,
            (this.z * 2) + w
        );
    }


    /**
     * @summary 子Boxを取得。
     * 存在しない場合は null を返却する。
     * 
     * @param {number} index 番号
     * @return {Box}
     */
    getChild( index: number ) {
        return this._children[ index ];
    }


    /**
     * 子孫Boxを全て削除する。
     * 全ての状態でこの関数を呼ぶことができ、複数回呼ぶことができる。
     */
    disposeChildren() {
        for (let i=0; i<this._children.length; i++) {
            const child = this._children[i];
            if ( child ) {
                child.dispose();
                this._children[i] = undefined;
            }
        }
    }


    /**
     * Boxを破棄します。子孫Boxも全て削除する。
     * 全ての状態でこの関数を呼ぶことができ、複数回呼ぶことができる。
     */
    dispose() {
        if ( this._status === Box.Status.LOADING ) {
            if ( this._abort_controller ) {
                this._abort_controller.abort();
            }
        }

        this.owner.notifyEvent( "unload", {
                point_cloud: this.owner,
                box: this,
        });

        this.disposeChildren();

        // 本体の頂点バッファは `GpuBuffer` が持つ。GL を直接呼ぶ描画の辞書は同じものを
        // 生のハンドルで指しているので、二重に消さないよう先に除く
        const own_handle = this._vertex_gpu_buffer !== undefined ? this._vertex_buffer : null;
        this._vertex_gpu_buffer?.destroy();
        this._vertex_gpu_buffer = undefined;

        // 辞書は GL を直接呼ぶ描画のためのもので WebGL2 でしか作られない。WebGPU で `glenv.context`
        // を参照すると例外になり、視界から外れた箱の破棄で点群の探索全体が止まる
        const gl = this._owner.glenv.backend === Device.Backend.WEBGL2
                 ? this._owner.glenv.context : null;
        const deletedBuffers: WebGLBuffer[] = own_handle !== null ? [ own_handle ] : [];
        for ( const vertex_attrib of Object.values( this._vertex_attribs ) ) {
            if ( vertex_attrib && deletedBuffers.indexOf( vertex_attrib.buffer ) === -1 ) {
                gl?.deleteBuffer( vertex_attrib.buffer );
                deletedBuffers.push( vertex_attrib.buffer );
            }
        };
        this._vertex_attribs = {};

        this._status = Box.Status.DESTROYED;
    }


    /**
     * Boxの文字列表現を返します。
     */
    toString() {
        return `Box-${this.level}-${this.x}-${this.y}-${this.z}`;
    }


    /**
     * Boxのツリー形式の文字列表現を返します。
     * @param indent ルート要素のインデント文字列を指定します。
     */
    toTreeString( indent = "" ): string
    {
        return this._children.reduce(
            (text, child) => (
                text +
                (child ? "\n" + child.toTreeString( indent + "  " ) : "")
            ),
            indent + this.toString()
        );
    }


    /**
     * ルートBoxを生成します。
     * @param owner
     */
    static createRoot( owner: PointCloud, content_root?: [level: number, x: number, y: number, z: number] ): Box
    {
        const box = content_root ? new Box( undefined, ...content_root ) : new Box( undefined, 0, 0, 0, 0 );
        box._owner = owner;
        return box;
    }

    static get Status() {
        return Status;
    }
}



export type ChildInfo = object;


export interface BoxInfo {
    children: (ChildInfo | undefined)[];
    indices: Int32Array;
}



export const CHILDREN_INDICES = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [1, 1, 0],
    [0, 0, 1],
    [1, 0, 1],
    [0, 1, 1],
    [1, 1, 1],
];



/**
 * Boxの状態。
 *
 * ```text
 * NOT_LOADED ---------> LOADING ---------> LOADED -----------> DESTROYED 
 *              load()            (async)            dispose()      ^     
 *                |                                                 |     
 *                `-------------------------------------------------'     
 *                                      error                             
 * ```
 *
 * @see Box.status
 */
export enum Status {
    /**
     * 準備中 (初期状態)。
     * load()を呼ぶと LOADING へ遷移し読み込み処理が開始される。
     */
    NOT_LOADED,

    /**
     * 読み込み中。
     * 読み込み処理が終了すると、LOADED か DESTROYED のいずれかに遷移する。
     * 正常に処理が完了すると LOADED 、何らかのエラーが発生した場合は DESTROYED となる。
     * また、LOADING 中に dispose() が呼ばれた場合、即座に DESTROYED に遷移する。
     */
    LOADING,

    /**
     * 読み込み完了(描画可能)。
     * dispose()を呼ぶと DESTROYED に遷移する。
     */
    LOADED,

    /**
     * 破棄状態
     * 他の状態に遷移することはない。
     */
    DESTROYED,
};



export const MIN_INT = 1 << 31;


} // namespace PointCloud



const TypeInfo = {
    "float32": { byte_size: 4 },
};



export default PointCloud;
