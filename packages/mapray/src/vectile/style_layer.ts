import type { StyleManager, Source } from "./style_manager";
import type { FlakeContext } from "./style_flake";
import type { FeatureState as ExprFeatureState,
              Context as GlobalContext } from "./expression";
import { GeomType } from "./expression";
import type { Specification as PropSpec } from "./property";
import { Property } from "./property";
import type { TileLayer, Feature } from "./tile_layer";
import type { Vector4 } from "../GeoMath";
import type Primitive from "../Primitive";
import type { Json, OJson } from "../util/json_type";
import { isObject as json_isObject } from "../util/json_type";
import { cfa_assert } from "../util/assertion";


/**
 * ベクトル地図スタイルのレイヤーを表現する。
 *
 * このクラスのインスタンスは {@link StyleManager} インスタンスが保有する。
 *
 * @privateRemarks
 *
 * 各スタイルレイヤー型の実装では {@link StyleLayer}, {@link LayerFlake},
 * {@link LayerFeature} の具象クラスをセットで定義する。
 *
 * これらインスタンス間の動的関係は `vectile.asta` のシーケンス図
 * "LayerFlake 初期評価" と "LayerFlake 再評価" を参照のこと。
 */
export abstract class StyleLayer {

    /**
     * このレイヤーの起源である {@link StyleManager} インスタンス
     */
    public readonly style_manager: StyleManager;


    /**
     * スタイルに記述されたレイヤーの ID
     *
     * mapbox の
     * [Layers](https://docs.mapbox.com/mapbox-gl-js/style-spec/layers/)
     * の
     * [id](https://docs.mapbox.com/mapbox-gl-js/style-spec/layers/#id)
     * プロパティと同じ文字列が設定される。
     */
    public readonly id: string;


    /**
     * スタイルに記述されたレイヤーの型
     *
     * mapbox の
     * [Layers](https://docs.mapbox.com/mapbox-gl-js/style-spec/layers/)
     * の
     * [type](https://docs.mapbox.com/mapbox-gl-js/style-spec/layers/#id)
     * プロパティと同じ文字列が設定される。
     */
    public readonly type: string;


    /**
     * レイヤーが使用するソースのオブジェクト
     *
     * @internal
     */
    public readonly __source_inst: Source;


    /**
     * レイヤーが使用するタイル内のレイヤー名
     *
     * @internal
     */
    public readonly __source_layer: string;


    /**
     * レイヤーの `filter` プロパティ
     *
     * @internal
     */
    public readonly __filter: Property;


    /**
     * レイヤーの `minzoom` プロパティ
     *
     * @internal
     */
    public readonly __minzoom: Property;


    /**
     * レイヤーの `maxzoom` プロパティ
     *
     * @internal
     */
    public readonly __maxzoom: Property;


    /**
     * `LayerFlake` インスタンス単位で変化するプロパティに関するデータ
     *
     * @internal
     */
    public readonly __flake_property_data: FlakePropertyData;


    /**
     * フィーチャ単位で変化するプロパティに関するデータ
     *
     * @internal
     */
    public readonly __feature_property_data: FeaturePropertyData;


    /**
     * フックプロパティに関するデータ
     *
     * @internal
     */
    public readonly __hook_property_data: HookPropertyData;


    /**
     * インスタンスの初期化する。
     *
     * @internal
     */
    protected constructor( owner:      StyleManager,
                           json_layer: LayerJson,
                           prop_specs: Iterable<PropSpec> )
    {
        const source_id = json_layer['source'];
        if ( typeof source_id !== 'string' ) {
            throw new SyntaxError( "Vector tile layer requires a 'source' property." );
        }

        const source_inst = owner.__getSource( source_id );
        if ( !source_inst ) {
            throw new Error( `No source instance with name '${source_id}' found.` );
        }

        const source_layer = json_layer['source-layer'];
        if ( typeof source_layer !== 'string' ) {
            throw new SyntaxError( "Vector tile layer requires a 'source-layer' property." );
        }

        const json_layout = json_layer['layout'] || {};
        if ( !json_isObject( json_layout ) ) {
            throw new SyntaxError( "Layer's 'layout' property is invalid type." );
        }

        const json_paint = json_layer['paint'] || {};
        if ( !json_isObject( json_paint ) ) {
            throw new SyntaxError( "Layer's 'paint' property is invalid type." );
        }

        const filter_pspec: PropSpec = {
            name:         'filter',
            category:     'layout',
            value_type:   'boolean',
            default_value: true
        };

        const global_context: GlobalContext = {
            zoom: 0, // この時点でズームは決定できない
            image_names: owner.__image_manager.getImageNames(),
        }

        const filter = new Property( global_context, filter_pspec, json_layer['filter'] );

        if ( filter.hasFState() ) {
            // filter プロパティの評価値はフィーチャ状態の変化を想定しない
            throw new Error( "Layer's 'filter' property cannot use the 'feature-state' operator." );
        }

        const minzoom_pspec: PropSpec = {
            name:         'minzoom',
            category:     'paint',
            value_type:   'number',
            default_value: 0
        };
        const maxzoom_pspec: PropSpec = {
            name:         'maxzoom',
            category:     'paint',
            value_type:   'number',
            default_value: 24
        };

        const minzoom = new Property( global_context, minzoom_pspec, json_layer['minzoom'] );
        const maxzoom = new Property( global_context, maxzoom_pspec, json_layer['maxzoom'] );

        const properties            = new Map<string, Property>();
        const evaluated_value_cache = new Map<Property, unknown>();

        const flake_property_data: FlakePropertyData = {
            cached_properties:        [],
            cached_paint_properties:  [],
            cached_layout_properties: [],
        }

        const feature_property_data: FeaturePropertyData = {
            cached_properties:        [],
            cached_paint_properties:  [],
            cached_layout_properties: [],
        }

        const hook_property_data: HookPropertyData = {
            cached_properties:        new Map<string, Property>(),
            cached_paint_properties:  [],
            cached_layout_properties: [],
        };

        for ( const prop_spec of prop_specs ) {
            // layout または paint からプロパティ値を取得
            const json_prop = (prop_spec.category === 'layout') ?
                json_layout[prop_spec.name] : json_paint[prop_spec.name];

            const property = new Property( global_context, prop_spec, json_prop );

            if ( property.isLayoutType() && property.hasFState() ) {
                // layout 内のプロパティの評価値はフィーチャ状態の変化を想定しない
                throw new Error( "Layer's '${property.name}' property cannot use the 'feature-state' operator." );
            }

            // プロパティを登録
            properties.set( prop_spec.name, property );

            if ( property.hasFData() || property.hasFState() ) {
                // データ式 (fdata=1 or fstate=1)
                feature_property_data.cached_properties.push( property );

                // fdata=1, fstate=0, zoom=0 のプロパティは除外
                const is_excluded = property.hasFData() && !property.hasFState() && !property.hasZoom();

                if ( !is_excluded ) {
                    if ( property.isLayoutType() ) {
                        feature_property_data.cached_layout_properties.push( property );
                    }
                    else {
                        feature_property_data.cached_paint_properties.push( property );
                    }
                }
            }
            else {
                // 非データ式 (fdata=0, fstate=0)
                if ( property.hasZoom() ) {
                    // 非データ式で zoom=1
                    flake_property_data.cached_properties.push( property );

                    if ( property.isLayoutType() ) {
                        flake_property_data.cached_layout_properties.push( property );
                    }
                    else {
                        flake_property_data.cached_paint_properties.push( property );
                    }
                }
                else {
                    // 非データ式で zoom=0 (定数)
                    // 定数値のプロパティと値を登録
                    evaluated_value_cache.set( property, property.evaluate( global_context ) );
                }
            }
        }

        this.style_manager  = owner;
        this.id             = json_layer['id'];
        this.type           = json_layer['type'];
        this.__source_inst  = source_inst;
        this.__source_layer = source_layer;
        this.__filter       = filter;
        this.__minzoom      = minzoom;
        this.__maxzoom      = maxzoom;
        this.__flake_property_data   = flake_property_data;
        this.__feature_property_data = feature_property_data;
        this.__hook_property_data = hook_property_data;
        this._evaluated_value_cache  = evaluated_value_cache;

        this._properties = properties;
    }


    /**
     * `id` が示すプロパティを取得する。
     *
     * {@link StyleLayer} のサブクラスの実装者が呼び出す。
     */
    public getProperty( id: string ): Property
    {
        const item = this._properties.get( id );

        if ( item !== undefined ) {
            return item;
        }
        else {
            throw new Error( `unexpected property '${id}'` );
        }
    }


    /**
     * すべてのプロパティを取得する。
     */
    public getProperties(): IterableIterator<Property>
    {
        return this._properties.values();
    }


    /**
     * 定数プロパティの値を取得する。
     *
     * 定数プロパティ `property` の評価済みの値を取得する。
     *
     * `property` が定数プロパティでなければ `undefined` を返す。
     *
     * @internal
     */
    public __getConstantValue( property: Property ): unknown | undefined
    {
        return this._evaluated_value_cache.get( property );
    }


    /**
     * 引数に対応する {@link LayerFlake} インスタンスを生成する。
     *
     * style フレームワークが呼び出す。
     *
     * @internal
     */
    public abstract __createLayerFlake( tlie_layer: TileLayer,
                                        flake_ctx:  FlakeContext ): LayerFlake;


    /**
     * 対応できるフィーチャのジオメトリ型を確認する。
     *
     * 現在のプロパティ定数値で `geom_type` 型のフィーチャを描画できる
     * かどうかを確認する。
     *
     * 定数プロパティによって結果を決めるので、途中で結果が変わること
     * は想定していない。
     *
     * style フレームワークが呼び出す。
     *
     * @internal
     */
    public abstract __isSupported( geom_type: GeomType ): boolean;


    /**
     * {@link PropSpec} の取得
     *
     * @param property_name - プロパティ名
     * @returns 成功時 {@link PropSpec}, 失敗時 `undefined`
     *
     * @internal
     */
    public abstract getPropSpec( property_name: string ): PropSpec | undefined


    /**
     * hook expression の設定
     *
     * @param property_name - プロパティ名
     * @param expression - Mapbox GL expression
     * @returns 成功時 `true`, 失敗時 `false`, プロパティ未定義時 `undefined`
     */
    setHookExpression( property_name: string, expression: Json ): boolean | undefined
    {
        const prop_spec = this.getPropSpec( property_name );
        if ( !prop_spec ) {
            return undefined;
        }

        const property = this.getProperty( property_name );
        if ( !property ) {
            return undefined;
        }

        const global_context: GlobalContext = {
            zoom: 0, // この時点でズームは決定できない
            image_names: this.style_manager.__image_manager.getImageNames(),
        };

        try {
            property.setHookEvaluator( global_context, prop_spec, expression );
        }
        catch ( e ) {
            if ( e instanceof Error ) {
                console.error( e.message );
            }
            else {
                console.error( e );
            }
            return false;
        }

        const is_layout = property.isLayoutType();

        const prev_property = this.__hook_property_data.cached_properties.get( property_name );
        if ( !prev_property ) {
            this.__hook_property_data.cached_properties.set( property_name, property );
            if ( is_layout ) {
                this.__hook_property_data.cached_layout_properties.push( property );
            }
            else {
                this.__hook_property_data.cached_paint_properties.push( property );
            }
        }

        return true;
    }


    /**
     * hook expression の削除
     *
     * @param property_name - プロパティ名
     * @returns 削除時 `true`, 非削除時 `false`, プロパティ未定義時 `undefined`
     */
    clearHookExpression( property_name: string ): boolean | undefined
    {
        const property = this.getProperty( property_name );
        if ( !property ) {
            return undefined;
        }

        property.clearHookEvaluator();

        const is_layout = property.isLayoutType();

        const prev_property = this.__hook_property_data.cached_properties.get( property_name );
        if ( !prev_property ) {
            return false;
        }

        this.__hook_property_data.cached_properties.delete( property_name );
        if ( is_layout ) {
            const idx = this.__hook_property_data.cached_layout_properties.indexOf( property );
            if ( idx === -1 ) {
                return false;
            }
            this.__hook_property_data.cached_layout_properties.splice( idx, 1 );
        }
        else {
            const idx = this.__hook_property_data.cached_paint_properties.indexOf( property );
            if ( idx === -1 ) {
                return false;
            }
            this.__hook_property_data.cached_paint_properties.splice( idx, 1 );
        }

        return true;
    }


    /**
     * hook expression の設定有無の確認
     *
     * @param property_name - プロパティ名
     * @returns 設定時 `true`, 非設定時 `false`, プロパティ未定義時 `undefined`
     */
    hasHookExpression( property_name: string ): boolean | undefined
    {
        const property = this.getProperty( property_name );
        if ( !property ) {
            return undefined;
        }

        return property.hasHookEvaluator();
    }


    /**
     * expression の取得
     *
     * @param property_name - プロパティ名
     * @returns 成功時 expression, プロパティ未定義時 `undefined`
     */
    getExpression( property_name: string ): Json | undefined
    {
        const property = this.getProperty( property_name );
        if ( !property ) {
            return undefined;
        }

        return property.getExpression();
    }


    /**
     * hook expression の取得
     *
     * @param property_name - プロパティ名
     * @returns 成功時 hook expression 非設定時 null, プロパティ未定義時 `undefined`
     */
    getHookExpression( property_name: string ): Json | null | undefined
    {
        const property = this.getProperty( property_name );
        if ( !property ) {
            return undefined;
        }

        return property.getHookExpression();
    }


    /**
     * プロパティ辞書
     *
     * レイヤーの全プロパティ (`filter` プロパティは除く) をプロパティ
     * 名と対応付ける。
     */
    private readonly _properties: Map<string, Property>;


    /**
     * 定数プロパティの値
     *
     * `StyleLayer` 単位で評価値が決定する式を持つプロパティの評価値
     * キャッシュである。
     */
    private readonly _evaluated_value_cache: Map<Property, unknown>;

}


/**
 * Flake インスタンス内のベクトル地図の特定レイヤー部分を表現する。
 *
 * {@link StyleLayer.__createLayerFlake} メソッドによりサブクラスのインス
 * タンスが生成される。
 *
 * このクラスは {@link StyleLayer} のサブクラスの実装者が使用する。
 *
 * @typeParam StyleLayerT - 生成元のインスタンスの {@link StyleLayer} サブクラス
 *
 * @internal
 */
export abstract class LayerFlake<StyleLayerT extends StyleLayer = StyleLayer> {

    /**
     * 親のスタイルレイヤー
     */
    public readonly style_layer: StyleLayerT;


    /**
     * フィルター済みフィーチャ
     */
    protected readonly _layer_features: Map<Feature, LayerFeature>;


    /**
     * 前回の評価時のズーム値
     *
     * style フレームワークが参照する。
     *
     * @internal
     */
    public __last_zoom: number;


    /**
     * LayerFlake サブクラスから呼び出して初期化する。
     *
     * 実際には初期化はフレームワークが {@link completeInitialization} を
     * 呼び出した後に完了する。
     */
    protected constructor( style_layer: StyleLayerT,
                           tile_layer:  TileLayer,
                           flake_ctx:   FlakeContext )
    {
        this.style_layer     = style_layer;
        this._layer_features = new Map();
        this.__last_zoom     = flake_ctx.zoom;

        this._tile_layer = tile_layer;
        this._evaluated_value_cache = new Map();

        // 初期の評価値を evaluated_value_cache にキャッシュする
        for ( const property of style_layer.__flake_property_data.cached_properties ) {
            const value = property.evaluate( flake_ctx );
            this._evaluated_value_cache.set( property, value );
        }
    }


    /**
     * インスタンスを破棄
     *
     * このメソッドを呼び出した後は `this` にアクセスすることができない。
     *
     * @virtual
     */
    public dispose(): void
    {
        for ( const layer_feature of this._layer_features.values() ) {
            layer_feature.dispose();
        }
    }


    /**
     * 初期化時のフィーチャを生成
     *
     * `this._layer_features` に、初期評価のフィーチャを設定する。
     *
     * style フレームワークが呼び出す。
     *
     * @internal
     */
    public __createInitialLayerFeatures( flake_ctx: FlakeContext ): void
    {
        const slayer = this.style_layer;

        /**
         * `tile_features` の要素毎に `LayerFeature` インスタンスを生成
         */
        const create_features = ( tile_features: Iterable<Feature> ) =>
        {
            const filter = slayer.__filter;

            if ( filter.hasFData() ) {
                // フィーチャ毎にフィルタを評価
                for ( const feature of tile_features ) {
                    if ( filter.evaluate( flake_ctx, feature ) as boolean ) {
                        const layer_feature = this.createLayerFeature( feature, flake_ctx );
                        if ( layer_feature ) {
                            this._layer_features.set( feature, layer_feature );
                        }
                    }
                }
            }
            else {
                // すべてのフィーチャが合格
                if ( filter.evaluate( flake_ctx ) as boolean ) {
                    for ( const feature of tile_features ) {
                        const layer_feature = this.createLayerFeature( feature, flake_ctx );
                        if ( layer_feature ) {
                            this._layer_features.set( feature, layer_feature );
                        }
                    }
                }
            }
        };

        if ( slayer.__isSupported( GeomType.POINT ) ) {
            create_features( this._tile_layer.point_features );
        }

        if ( slayer.__isSupported( GeomType.LINESTRING ) ) {
            create_features( this._tile_layer.linestring_features );
        }

        if ( slayer.__isSupported( GeomType.POLYGON ) ) {
            create_features( this._tile_layer.polygon_features );
        }
    }


    /**
     * {@link LayerFeature} の具象クラスのインスタンスを生成する。
     *
     * style フレームワークから呼び出される。
     *
     * SymbolFeature の座標が Flake 外の場合 DemSampler が Error を返すため undefined とする。
     *
     * @param feature     - 基となるフィーチャ
     * @param layer_flake - 生成されるインスタンスの所有者
     * @param flake_ctx   - コンテキスト
     * @returns 通常時 {@link LayerFeature},  非適正 Feature 時 `undefined`
     */
    public abstract createLayerFeature( feature:   Feature,
                                        flake_ctx: FlakeContext ): LayerFeature | undefined;


    /**
     * インスタンスの初期化を完了させる。
     *
     * style フレームワークから呼び出される。
     */
    public abstract completeInitialization( flake_ctx: FlakeContext ): void;


    /**
     * フィーチャのフィルタと評価を行う。
     *
     * style フレームワークが呼び出す。
     *
     * @internal
     */
    public __evaluateFeatures( flake_ctx: FlakeContext ): void
    {
        // 評価の開始を通知
        const finishEvaluation = this.startEvaluation( flake_ctx );

        const summary: EvaluationSummary = {
            added_features:       new Set(),
            deleted_features:     new Set(),
            evaluated_properties: new Set(),
        };

        // LayerFlake 単位の評価
        this.update_evaluated_value_cache( flake_ctx, summary );

        // フィルターの評価
        this.filterFeatures( flake_ctx, summary );

        // LayerFeature 単位の評価
        for ( const layer_feature of this._layer_features.values() ) {
            if ( layer_feature.__needUpdateEvaluatedValueCacheByVisibility( flake_ctx ) ) {
                layer_feature.__syncAndEvaluatedHookPropertyValueCache( flake_ctx, summary );
                layer_feature.__updateEvaluatedValueCache( flake_ctx, summary );
            }
        }

        if ( this._layer_features.size === 0 ) {
            // 評価値が変化したフィーチャそのものが存在しないので、評
            // 価したプロパティも存在しないようにする
            summary.evaluated_properties.clear();
        }

        // 評価の終了を通知
        finishEvaluation( summary );

        // フィルターで追加された LayerFeature インスタンスを実際
        // に this._layer_features に追加
        for ( const layer_feature of summary.added_features ) {
            this._layer_features.set( layer_feature.feature, layer_feature );
        }

        // 削除された LayerFeature インスタンスの破棄
        for ( const layer_feature of summary.deleted_features ) {
            layer_feature.dispose();
        }

        // 前回ズーム値を更新
        this.__last_zoom = flake_ctx.zoom;
    }


    /**
     * 評価の開始をするときに呼び出される。
     *
     * 評価が終了したときに、戻り値の関数が呼び出される。
     *
     * @see {@link EvaluationSummary}
     */
    public abstract startEvaluation( flake_ctx: FlakeContext ): EvaluationListener;


    /**
     * 描画するプリミティブ配列を取得する。
     *
     * style フレームワークが呼び出される。
     *
     * @see {@link StyleFlake.getPrimitives}
     */
    public abstract getPrimitives( flake_ctx: FlakeContext ): Primitive[];


    /**
     * 自己の評価済みのプロパティ値を取得
     *
     * 自己のキャッシュが持っている `property` の評価値を返す。
     *
     * 自己にプロパティが存在しなければ `undefined` を返す。
     */
    public getOwnEvaluatedValue( property: Property ): unknown
    {
        return this._evaluated_value_cache.get( property );
    }


    /**
     * プロパティ `_evaluated_value_cache` を更新して、結果を `summary`
     * に記録する。
     *
     * @see {@link __evaluateFeatures}
     */
    private update_evaluated_value_cache( flake_ctx: FlakeContext,
                                          summary:   EvaluationSummary ): void
    {
        if ( flake_ctx.zoom === this.__last_zoom ) {
            // プロパティの評価値は変化しない
            return;
        }

        const prop_data = this.style_layer.__flake_property_data;

        for ( const property of prop_data.cached_paint_properties ) {
            const value = property.evaluate( flake_ctx );
            this._evaluated_value_cache.set( property, value );
        }

        if ( Math.round( flake_ctx.zoom ) === Math.round( this.__last_zoom ) ) {
            // layout プロパティの評価値は変化しない
            return;
        }

        // さらにズーム丸め値が変化した
        for ( const property of prop_data.cached_layout_properties ) {
            const value = property.evaluate( flake_ctx );
            this._evaluated_value_cache.set( property, value );
            summary.evaluated_properties.add( property );
        }
    }


    /**
     * フィーチャのフィルター処理
     *
     * `this._layer_features` に表示されるフィーチャに対応したインスタ
     * ンスが設定される。
     *
     * @see {@link createInitailFeatures}
     */
    private filterFeatures( flake_ctx: FlakeContext,
                            summary:   EvaluationSummary ): void
    {
        const slayer = this.style_layer;
        const filter = slayer.__filter;

        if ( !filter.hasZoom() ) {
            // fstate=1 は想定していないので zoom=0 のとき、すべての合否は変わらない
            return;
        }

        if ( Math.round( flake_ctx.zoom ) === Math.round( this.__last_zoom ) ) {
            // filter のズームは layout のよう低頻度で評価する
            return;
        }

        /**
         * `tile_features` の要素毎に `LayerFeature` インスタンスの生
         * 成と削除を行う。
         */
        const filter_features = ( tile_features: Iterable<Feature> ) =>
        {
            const layer_feature_map = this._layer_features;

            if ( filter.hasFData() ) {
                // zoom=1, fdata=1
                for ( const tile_feature of tile_features ) {
                    const layer_feature = layer_feature_map.get( tile_feature );

                    if ( filter.evaluate( flake_ctx, tile_feature ) as boolean ) {
                        if ( layer_feature === undefined ) {
                            // feature は不合格から合格に変わった
                            const new_feature = this.createLayerFeature( tile_feature, flake_ctx );
                            if ( !new_feature ) {
                                continue;
                            }
                            summary.added_features.add( new_feature );
                        }
                    }
                    else if ( layer_feature !== undefined ) {
                        // feature は合格から不合格に変わった
                        summary.deleted_features.add( layer_feature );
                        layer_feature_map.delete( tile_feature )
                    }
                }
            }
            else {
                // zoom=1, fdata=0
                if ( filter.evaluate( flake_ctx ) as boolean ) {
                    // すべてのフィーチャが合格
                    for ( const tile_feature of tile_features ) {
                        if ( !layer_feature_map.has( tile_feature ) ) {
                            // feature は不合格から合格に変わった
                            const new_feature = this.createLayerFeature( tile_feature, flake_ctx );
                            if ( !new_feature ) {
                                continue;
                            }
                            summary.added_features.add( new_feature );
                        }
                    }
                }
                else {
                    // すべてのフィーチャが不合格
                    for ( const tile_feature of tile_features ) {
                        const layer_feature = layer_feature_map.get( tile_feature );
                        if ( layer_feature !== undefined ) {
                            // feature は合格から不合格に変わった
                            summary.deleted_features.add( layer_feature );
                            layer_feature_map.delete( tile_feature )
                        }
                    }
                }
            }
        };

        if ( slayer.__isSupported( GeomType.POINT ) ) {
            filter_features( this._tile_layer.point_features );
        }

        if ( slayer.__isSupported( GeomType.LINESTRING ) ) {
            filter_features( this._tile_layer.linestring_features );
        }

        if ( slayer.__isSupported( GeomType.POLYGON ) ) {
            filter_features( this._tile_layer.polygon_features );
        }
    }


    /**
     * LayerFeature 原点から描画位置までの最大オフセット量の取得
     * @returns [ x 方向のオフセット最大値, y 方向のオフセット最大値 ] default. [0, 0]
     * @internal
     */
    getLayerFeatureOffsetMax(): number[]
    {
        const ret = [0, 0];

        for ( const layer_feature of this._layer_features.values() ) {
            const offset_max = layer_feature.getLayerFeatureOffsetMax();
            if ( ret[0] < offset_max[0] ) {
                ret[0] = offset_max[0];
            }
            if ( ret[1] < offset_max[1] ) {
                ret[1] = offset_max[1];
            }
        }

        return ret;
    }


    /**
     * this に対応するタイルのレイヤー
     */
    private readonly _tile_layer: TileLayer;


    /**
     * プロパティの評価値キャッシュ
     *
     * 登録されているプロパティは `LayerFlake` 単位で評価値が決定する
     * 式を持つ。
     */
    private readonly _evaluated_value_cache: Map<Property, unknown>;

}


/**
 * フィルター済みのフィーチャを表現する。
 *
 * このクラスは {@link StyleLayer} のサブクラスの実装者が使用する。
 *
 * @typeParam LayerFlakeT - インスタンスを生成する {@link LayerFlake} クラス
 * @typeParam FeatureT    - インスタンスに対応する {@link Feature} クラス
 *
 * @internal
 */
export abstract class LayerFeature<LayerFlakeT extends LayerFlake = LayerFlake,
                                      FeatureT extends Feature    = Feature> {

    /**
     * `this` に対応する {@link TileLayer} インスタンス内の {@link Feature}
     * インスタンス
     */
    public readonly feature: FeatureT;


    /**
     * `this` を保有する {@link LayerFlake} インスタンス
     */
    public readonly layer_flake: LayerFlakeT;


    /**
     * visiblity Propery インスタンス
     */
    private readonly _prop_visibility: Property | undefined;


    /**
     * "visibility" は Feature プロパティか (zoom 式以外の変数式があるか) ？
     * Feature プロパティであれば this._evaluated_value_cache に評価値が存在する。
     */
    private readonly _is_visibility_feature_property: boolean;


    /**
     * 前回の "visibility" 評価値
     * 現在の "visibility" 評価値
     * invisible から visible に変更になった場合は zoom 値の変化にかかわらず評価を行う
     */
    private _previous_evaluated_visibility: boolean;
    private _current_evaluated_visibility: boolean;


    /**
     * インスタンスを初期化する。
     *
     * `feature` と `layer_flake` パラメータは同名のプロパティの説明を
     * 参照のこと。
     *
     * `flake_ctx` は `this` 生成時のコンテキストである。
     */
    protected constructor( feature:     FeatureT,
                           layer_flake: LayerFlakeT,
                           flake_ctx:   FlakeContext )
    {
        // 注意: `layer_flake` は構築中の可能性があるため、ここでは
        //       `layer_flake.style_layer` の参照しか許されない

        this.feature                = feature;
        this.layer_flake            = layer_flake;
        this._evaluated_value_cache = new Map();
        this._hook_evaluated_value_cache = new Map<Property, unknown>();

        const style_layer   = layer_flake.style_layer;
        const style_manager = style_layer.style_manager;
        const prop_data     = style_layer.__feature_property_data;

        // "visibility" プロパティは Feature Property か？
        let is_visibility_feature_property = false;

        // 最初にすべてのデータ式のプロパティを評価
        for ( const property of prop_data.cached_properties ) {
            let expr_fstate: ExprFeatureState | undefined;

            // property が feature-state 演算を含み、feature の
            // FeatureState インスタンスが存在すれば expr_fstate に設
            // 定する
            if ( property.hasFState() ) {
                expr_fstate = style_manager.__findExprFeatureState( feature.id );
            }

            const value = property.evaluate( flake_ctx, feature, expr_fstate );
            this._evaluated_value_cache.set( property, value );

            if ( property.name === "visibility" ) {
                is_visibility_feature_property = true;
            }
        }

        this._prop_visibility = style_layer.getProperty( "visibility" );
        this._is_visibility_feature_property = is_visibility_feature_property;
        this._previous_evaluated_visibility = true;
        this._current_evaluated_visibility = true;

        const hook_prop_data     = style_layer.__feature_property_data;

        // 最初にすべてのデータ式のプロパティを評価
        for ( const property of hook_prop_data.cached_properties.values() ) {
            let expr_fstate: ExprFeatureState | undefined;

            // property が feature-state 演算を含み、feature の
            // FeatureState インスタンスが存在すれば expr_fstate に設
            // 定する
            if ( property.hasFState() ) {
                expr_fstate = style_manager.__findExprFeatureState( feature.id );
            }

            const value = property.evaluate( flake_ctx, feature, expr_fstate );
            this._evaluated_value_cache.set( property, value );
        }
    }


    /**
     * インスタンスを破棄
     *
     * デフォルト実装は何もしない。
     *
     * このメソッドを呼び出した後は `this` にアクセスすることができない。
     *
     * @virtual
     */
    public dispose(): void {}


    /**
     * 評価済みのプロパティ値を取得
     *
     * プロパティ `property` の評価値を返す。
     *
     * プロパティが存在しなければ `undefined` を返す。
     */
    public getEvaluatedValue( property: Property ): unknown
    {
        const hook_value = this._hook_evaluated_value_cache.get( property );
        if ( hook_value !== undefined ) {
            return hook_value;
        }

        const own_value = this._evaluated_value_cache.get( property );
        if ( own_value !== undefined ) {
            return own_value;
        }

        const flake_value = this.layer_flake.getOwnEvaluatedValue( property );
        if ( flake_value !== undefined ) {
            return flake_value;
        }

        return this.layer_flake.style_layer.__getConstantValue( property );
    }


    /**
     * 評価済みの色プロパティ値を取得
     *
     * 色プロパティ `property` の評価値を `Color` に変換して返す。
     *
     * 返される R, G, B 値にはそれぞれ A が乗算 (α前乗算) されている。
     *
     * `property` は存在しなければならない。
     *
     * @typeParam Color - 取得先の色の型
     * @param  property - 色として評価されるプロパティ
     * @param       dst - 取得先のインスタンス
     *
     * @return `dst`
     */
    public getEvaluatedColor<Color extends Vector4>( property: Property,
                                                     dst:      Color ): Color
    {
        const value = this.getEvaluatedValue( property );
        cfa_assert( value !== undefined );  // 存在することが前提

        // color の r, g, b は a が乗算された値になっている。
        //
        // 参照: mapbox-gl/src/style-spec/util/color.js

        const color = value as { r: number, g: number, b: number, a: number }

        dst[0] = color.r;
        dst[1] = color.g;
        dst[2] = color.b;
        dst[3] = color.a;

        return dst;
    }


    /**
     * このフィーチャの {@link visibility} の評価値を取得し、後続の評価の要不要を決定
     *
     * style フレームワークから呼び出される。
     *
     * @returns 他プロパティ評価必要 `true`, 他プロパティ評価不要 `false`
     *
     * @internal
     */
    public __needUpdateEvaluatedValueCacheByVisibility( flake_ctx: FlakeContext ): boolean
    {
        const layer_flake   = this.layer_flake;
        const style_layer   = layer_flake.style_layer;

        // visibility プロパティが存在しない場合はデフォルトで "visible" 扱いとします。
        if ( this._prop_visibility === undefined ) {

            // "none" -> "visible" の検知を行う
            this._previous_evaluated_visibility = this._current_evaluated_visibility;
            this._current_evaluated_visibility = true;

            return true;
        }

        const hook_prop_data     = style_layer.__hook_property_data;
        // visibility プロパティの hook expression の値を cache から除去する
        if ( !hook_prop_data.cached_properties.has( "visibility" ) ) {
            this._hook_evaluated_value_cache.delete( this._prop_visibility );
        }

        // feature visibility の更新を行います。
        // feature visibility は layout プロパティですが、
        // paint プロパティの様に振舞うため毎フレーム更新チェックを行います。
        if ( this._is_visibility_feature_property
        // hook visibility 設定時は hook 値が優先して使用されるため評価は不要です。
            && this._prop_visibility.hasHookEvaluator() === false
        // FeatureProperty なので isConstant() === true はありえないですが
        // hook expression と対称なコードにするため入れておきます。
        // expression の値が定数値かつ設定済みの場合は再評価は不要です。
            && ( !this._prop_visibility.isConstant()
                || !this._evaluated_value_cache.has( this._prop_visibility ) ) ) {

            const value = this._prop_visibility.evaluate( flake_ctx, this.feature );
            this._evaluated_value_cache.set( this._prop_visibility, value );
        }

        // hook visibility の更新を行います。
        if ( this._prop_visibility.hasHookEvaluator()
        // hook expression の値が定数値かつ設定済みの場合は再評価は不要です。
             && ( !this._prop_visibility.isHookConstant()
                 || !this._hook_evaluated_value_cache.has( this._prop_visibility ) ) ) {

            const value = this._prop_visibility.hookEvaluate( flake_ctx, this.feature );
            this._hook_evaluated_value_cache.set( this._prop_visibility, value );
        }

        const visibility_value = this.getEvaluatedValue( this._prop_visibility );
        if ( visibility_value === "visible"
            // visibility が存在しない場合はデフォルトで "visible" 扱いとします。
            || visibility_value === undefined
            // visibility が "none" 以外もデフォルトで "visible" 扱いとします。
            || visibility_value !== "none" ) {

            // "none" -> "visible" の検知を行う
            this._previous_evaluated_visibility = this._current_evaluated_visibility;
            this._current_evaluated_visibility = true;

            return true;
        }

        // "none" -> "visible" の検知を行う
        this._previous_evaluated_visibility = this._current_evaluated_visibility;
        this._current_evaluated_visibility = false;

        return false;
    }


    /**
     * このフィーチャの {@link _hook_evaluated_value_cache} の内容を同期して更新
     *
     * hook プロパティを同期して評価、評価値キャッシュを更新する。
     *
     * style フレームワークから呼び出される。
     *
     * @internal
     */
    public __syncAndEvaluatedHookPropertyValueCache( flake_ctx: FlakeContext, summary: EvaluationSummary ): void
    {
        const layer_flake   = this.layer_flake;
        const style_layer   = layer_flake.style_layer;
        const style_manager = style_layer.style_manager;
        const hook_prop_data     = style_layer.__hook_property_data;

        // 削除された hook expression の値を cache から除去する
        for ( const property of this._hook_evaluated_value_cache.keys() ) {
            const property_name = property.name;

            // visibility プロパティの削除チェックは既に終えている
            if ( property_name === "visibility" ) {
                continue;
            }

            if ( !hook_prop_data.cached_properties.has( property_name ) ) {
                this._hook_evaluated_value_cache.delete( property );

                // layout プロパティの hook expression が削除された場合は再生成が必要
                if ( property.isLayoutType() ) {
                    summary.evaluated_properties.add( property );
                }
            }
        }

        // hook expression の値を評価して cache に保持する
        for ( const property of hook_prop_data.cached_paint_properties ) {
            // hook expression は定数式で すでに値が設定されている。
            if ( property.isHookConstant()
                && this._hook_evaluated_value_cache.has( property ) ) {
                continue;
            }

            // fstate=1 or (fdata=1, zoom=1)
            if ( property.hasFState() ) {
                // fdata=?, fstate=1
                const expr_fstate = style_manager.__findExprFeatureState( this.feature.id );
                const value = property.hookEvaluate( flake_ctx, this.feature, expr_fstate );
                this._hook_evaluated_value_cache.set( property, value );
            }
            else {
                // fstate=0 or (fdata=1, zoom=1)
                const value = property.hookEvaluate( flake_ctx, this.feature );
                this._hook_evaluated_value_cache.set( property, value );
            }
        }

        // zoom 値に関係なく layout プロパティの評価を行う

        for ( const property of hook_prop_data.cached_layout_properties ) {
            // visibility プロパティの評価は既に終えている
            if ( property === this._prop_visibility ) {
                continue;
            }

            // hook expression は定数式で既に値が設定されている。
            if ( property.isHookConstant()
                && this._hook_evaluated_value_cache.has( property ) ) {
                continue;
            }

            // fstate=0 or (fdata=1, zoom=1)
            const value = property.hookEvaluate( flake_ctx, this.feature );
            const prev_value = this._hook_evaluated_value_cache.get( property );
            this._hook_evaluated_value_cache.set( property, value );

            // Feature の作り直しを要求する
            // 新規に値を設定
            if ( prev_value === undefined
            // 既存値に変化が有る
                || ( prev_value !== undefined && prev_value !== value ) ) {
                // TODO: 重複設定
                summary.evaluated_properties.add( property );
            }
        }
    }


    /**
     * このフィーチャの {@link _evaluated_value_cache} の内容を更新
     *
     * 評価値が変化する可能性があるプロパティのみを評価して、評価値キャッ
     * シュを更新する。
     *
     * style フレームワークから呼び出される。
     *
     * @internal
     */
    public __updateEvaluatedValueCache( flake_ctx: FlakeContext,
                                        summary:   EvaluationSummary ): void
    {
        const layer_flake   = this.layer_flake;
        const style_layer   = layer_flake.style_layer;
        const style_manager = style_layer.style_manager;
        const prop_data     = style_layer.__feature_property_data;
        const mods_zoom     = (flake_ctx.zoom !== layer_flake.__last_zoom);

        // paint プロパティ
        for ( const property of prop_data.cached_paint_properties ) {

            // paint プロパティは常時評価されますが、
            // hook 設定時は hook 値が優先して使用されるため評価は不要です。
            // layout プロパティは zoom 値変更時のみ評価されるので
            // hook 設定時も評価が必要です。
            if ( property.hasHookEvaluator() ) {
                continue;
            }

            // fstate=1 or (fdata=1, zoom=1)

            if ( property.hasFState() ) {
                // fdata=?, fstate=1
                const expr_fstate = style_manager.__findExprFeatureState( this.feature.id );
                const value = property.evaluate( flake_ctx, this.feature, expr_fstate );
                this._evaluated_value_cache.set( property, value );
            }
            else {
                // fdata=1, fstate=0, zoom=1
                if ( mods_zoom ) {
                    const value = property.evaluate( flake_ctx, this.feature );
                    this._evaluated_value_cache.set( property, value );
                }
            }
        }

        // visibility が "none" から "visible" に変化した場合
        // 強制的に全ての layout プロパティの再評価を行う
        const forced_evaluate =
            ( this._previous_evaluated_visibility === false
                && this._current_evaluated_visibility === true ) ? true : false;

        // layout プロパティ
        const mods_izoom = (Math.round( flake_ctx.zoom ) !== Math.round( layer_flake.__last_zoom ));

        if ( !mods_izoom && !forced_evaluate ) {
            // 整数 zoom が変化しないときは layout プロパティの評価値
            // は変化しない
            return;
        }

        for ( const property of prop_data.cached_layout_properties ) {
            // visibility プロパティの評価は既に終えている
            if ( property === this._prop_visibility ) {
                continue;
            }

            // fdata=1, fstate=0, zoom=1
            const value = property.evaluate( flake_ctx, this.feature );
            this._evaluated_value_cache.set( property, value );

            // TODO: 重複設定
            summary.evaluated_properties.add( property );
        }
    }


    /**
     * このフィーチャの {@link visibility} の評価値を取得し、描画の要不要を決定
     *
     * @returns 描画必要 `true`, 描画不要 `false`
     *
     * @internal
     */
    public getVisibility(): boolean
    {
        // visibility が存在しない場合はデフォルトで "visible" 扱いとします。
        if ( this._prop_visibility === undefined ) {
            return true;
        }

        const visibility_value = this.getEvaluatedValue( this._prop_visibility );
        if ( visibility_value === "visible"
            // visibility が存在しない場合はデフォルトで "visible" 扱いとします。
            || visibility_value === undefined
            // visibility が "none" 以外もデフォルトで "visible" 扱いとします。
            || visibility_value !== "none" ) {
            return true;
        }

        return false;
    }


    /**
     * LayerFeature 原点から描画位置までの最大オフセット量の取得
     * @returns [ x 方向のオフセット最大値, y 方向のオフセット最大値 ] default. [0, 0]
     * @internal
     */
    getLayerFeatureOffsetMax(): number[]
    {
        return [0, 0];
    }


    /**
     * プロパティの評価値キャッシュ
     *
     * フィーチャ単位で違う値に評価される可能性があるプロパティの評価
     * 値はここにキャッシュされる。
     */
    private readonly _evaluated_value_cache: Map<Property, unknown>;

    /**
     * フックプロパティの評価値キャッシュ
     *
     * フックプロパティの評価値はここにキャッシュされる。
     */
    private readonly _hook_evaluated_value_cache: Map<Property, unknown>;

}


/**
 * 非対応のレイヤー型に使用される仮のレイヤーである。
 */
export class UnsupportedLayer extends StyleLayer {

    constructor( owner:      StyleManager,
                 json_layer: LayerJson )
    {
        super( owner, json_layer, [] );
    }


    // from StyleLayer
    override __createLayerFlake( tlie_layer: TileLayer,
                                 flake_ctx:  FlakeContext ): LayerFlake
    {
        return new UnsupportedFlake( this, tlie_layer, flake_ctx );
    }


    // from StyleLayer
    override __isSupported()
    {
        return false;
    }


    // from StyleLayer
    public getPropSpec( property_name: string ): PropSpec | undefined    // eslint-disable-line
    {
        return undefined;
    }

}


/**
 * {@link UnsupportedLayer} 用の {@link LayerFlake} 実装クラスである。
 */
class UnsupportedFlake extends LayerFlake<UnsupportedLayer> {

    constructor( style_layer: UnsupportedLayer,
                 tile_layer:  TileLayer,
                 flake_ctx:   FlakeContext )
    {
        super( style_layer, tile_layer, flake_ctx );
    }


    // from LayerFlake
    override createLayerFeature( _feature:   Feature,
                                 _flake_ctx: FlakeContext ): LayerFeature | undefined
    {
        // どの GeomType にも対応していないので呼び出されることはない
        throw new Error( "Unexcepted createLayerFeature call" );
    }


    // from LayerFlake
    override completeInitialization( _flake_ctx: FlakeContext ): void
    {
    }


    // from LayerFlake
    override startEvaluation( _flake_ctx: FlakeContext ): EvaluationListener
    {
        return _summary => {}
    }


    // from LayerFlake
    override getPrimitives( _flake_ctx: FlakeContext ): Primitive[]
    {
        return [];
    }

}


/**
 * {@link LayerFlake} インスタンス単位で変化するプロパティに関するデータ
 */
interface FlakePropertyData {

    /**
     * すべてのプロパティ
     *
     * 非データ式 (fdata=0, fstate=0)
     */
    readonly cached_properties: Array<Property>;


    /**
     * paint カテゴリのプロパティ
     */
    readonly cached_paint_properties: Array<Property>;


    /**
     * layout カテゴリのプロパティ
     */
    readonly cached_layout_properties: Array<Property>;

}


/**
 * {@link LayerFeature} インスタンス単位で変化するプロパティに関するデータ
 */
interface FeaturePropertyData {

    /**
     * すべてのプロパティ
     *
     * データ式 (fdata=1 or fstate=1)
     */
    readonly cached_properties: Array<Property>;


    /**
     * paint カテゴリのプロパティ
     *
     * `cached_properties` に含まれ layout=0 のもの、
     * ただし fdata=1, fstate=0, zoom=0 を除外する。
     *
     * つまり (fdata=1, zoom=1) or fstate=1 のみ含まれる。
     */
    readonly cached_paint_properties: Array<Property>;


    /**
     * layout カテゴリのプロパティ
     *
     * `cached_properties` に含まれ layout=1 のもの、
     * ただし fdata=1, fstate=0, zoom=0 を除外する。
     *
     * つまり fdata=1, fstate=0, zoom=1 のみ含まれる。
     */
    readonly cached_layout_properties: Array<Property>;

}


/**
 * {@link LayerFeature} インスタンス単位で変化するフックプロパティに関するデータ
 */
interface HookPropertyData {

    /**
     * すべてのプロパティ
     */
    readonly cached_properties: Map<string, Property>;


    /**
     * paint カテゴリのプロパティ
     *
     * `cached_properties` に含まれ layout=0 のもの、
     */
    readonly cached_paint_properties: Array<Property>;


    /**
     * layout カテゴリのプロパティ
     *
     * `cached_properties` に含まれ layout=1 のもの、
     */
    readonly cached_layout_properties: Array<Property>;

}


/**
 * {@link LayerFlake} での評価の概要を知らせるためのインタフェース
 *
 * {@link LayerFlake.startEvaluation} が返した {@link EvaluationListener} 型の
 * 関数の引数に与えられるオブジェクトの形式である。
 *
 * このインタフェースは {@link StyleLayer} のサブクラスの実装者が使用する。
 *
 * @internal
 */
export interface EvaluationSummary {

    /**
     * フィルターで追加されたフィーチャの集合
     *
     * {@link EvaluationListener} 関数が呼び出された時点では、これらの追加
     * されたフィーチャは {@link LayerFlake._layer_features} に存在しない。
     */
    added_features: Set<LayerFeature>;


    /**
     * フィルターで削除されたフィーチャの集合
     *
     * {@link EvaluationListener} 関数が呼び出された時点では、これらの削除
     * されたフィーチャは {@link LayerFlake._layer_features} に存在しない。
     */
    deleted_features: Set<LayerFeature>;


    /**
     * 評価値が変化した可能性のある layout プロパティの集合
     *
     * {@link EvaluationListener} 関数が呼び出された時点の
     * {@link LayerFlake._layer_features} に存在するフィーチャは、これらの
     * プロパティの評価値が変化した可能性のある。
     *
     * @remarks
     *
     * この集合に含まるプロパティは layout 型のみであることに注意する
     * こと。paint 型のプロパティは評価値が変化してもこの集合には含ま
     * れない。
     */
    evaluated_properties: Set<Property>;

}


/**
 * 評価の終了時に呼び出される関数の型
 *
 * この関数型は {@link StyleLayer} のサブクラスの実装者が使用する。
 *
 * @see {@link LayerFlake.startEvaluation}
 *
 * @internal
 */
export interface EvaluationListener {

    ( summary: EvaluationSummary ): void;

}


/**
 * JONS 形式のレイヤーデータの型
 *
 * <https://docs.mapbox.com/mapbox-gl-js/style-spec/layers/>
 *
 * @internal
 */
export type LayerJson = {

    /** レイヤー ID */
    id: string;

    /** レイヤー型 */
    type: string;

} & OJson;
