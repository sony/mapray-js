import GLEnv from "./GLEnv";
import Viewer from "./Viewer";
import Layer from "./Layer";
import ImageLayer from "./ImageLayer";
import ContourLayer from "./ContourLayer";
import ImageProvider from "./ImageProvider";


/**
 * 地図レイヤー管理
 *
 * 地図レイヤーを管理するオブジェクトである。
 * インスタンスは {@link mapray.Viewer#layers} から得ることができる。
 *
 * @see {@link Layer}
 */
class LayerCollection {

    private _viewer: Viewer;

    private _glenv: GLEnv;

    private _initial_layers?: ( ImageLayer.Option | ContourLayer.Option | ImageProvider )[];

    private _layers: Layer[];

    private _pending_insertions = 0;

    private _draw_layers?: Layer[];


    /**
     * @param viewer  Viewer
     * @param layers  初期化プロパティ配列
     */
    constructor( viewer: Viewer, layers?: ( ImageLayer.Option | ContourLayer.Option | ImageProvider )[] )
    {
        this._viewer      = viewer;
        this._glenv       = viewer.glenv;
        this._layers      = [];
        this._initial_layers = layers;
    }


    async init(): Promise<void>
    {
        // 初期レイヤーを追加
        if ( this._initial_layers ) {
            for ( let i = 0; i < this._initial_layers.length; ++i ) {
                this._layers.push( this._createLayer( this._initial_layers[i] ) );
            }
            await Promise.all( this._layers.map( layer => layer.init() ) );
        }
    }


    /**
     * Viewerを取得
     * @internal
     */
    get viewer(): Viewer { return this._viewer; }

    /**
     * WebGL 環境を取得
     * @internal
     */
    get glenv(): GLEnv { return this._glenv; }


    /**
     * レイヤー数
     */
    get num_layers(): number { return this._layers.length; }


    /**
     * レイヤーを取得
     *
     * @param  index  レイヤーの場所
     * @return Layer  レイヤー
     */
    getLayer( index: number )
    {
        return this._layers[index];
    }


    /**
     * すべてのレイヤーを削除
     */
    clear()
    {
        while ( this.num_layers > 0 ) {
            this.remove( 0 );
        }
    }


    /**
     * レイヤーを末尾に追加
     *
     * @param layer          レイヤーのプロパティ
     */
    async add( layer: ImageLayer.Option | ContourLayer.Option | ImageProvider ): Promise<ImageLayer | ContourLayer>
    {
        return this.insert( this.num_layers, layer );
    }


    /**
     * レイヤーを末尾に追加
     *
     * @param index          挿入場所
     * @param layer  レイヤーのプロパティ
     */
    async insert( index: number, layer: ImageLayer.Option | ContourLayer.Option | ImageProvider ): Promise<ImageLayer | ContourLayer>
    {
        const new_layer = this._createLayer( layer );
        ++this._pending_insertions;
        try {
            await new_layer.init();
            this._layers.splice( index, 0, new_layer );
            this.dirtyDrawingLayers();
            return new_layer;
        }
        finally {
            --this._pending_insertions;
        }
    }

    private _createLayer( layer: ImageLayer.Option | ContourLayer.Option | ImageProvider ): ImageLayer | ContourLayer
    {
        const isContour = "type" in layer && layer.type === Layer.Type.CONTOUR;
        return isContour ? new ContourLayer( this, layer ): new ImageLayer( this, layer as ImageLayer.Option | ImageProvider );
    }


    /**
     * レイヤーのインデックスを検索
     *
     * @param layer レイヤー
     * @return インデックス（レイヤーがコレクションに含まれない場合は `-1` ）
     */
    indexOf( layer: Layer ): number
    {
        return this._layers.indexOf( layer );
    }


    /**
     * 特定のレイヤーを削除
     *
     * @param indexOrLayer 削除対象か削除対象のインデックス
     */
    remove( indexOrLayer: number | Layer )
    {
        const index = (
            typeof( indexOrLayer ) === "number" ? indexOrLayer :
            this._layers.indexOf( indexOrLayer )
        );
        if ( index !== -1 ) {
            this._layers.splice( index, 1 );
            this.dirtyDrawingLayers();
        }
    }


    /**
     * 描画レイヤー数を取得
     *
     * @return 描画レイヤー数
     */
    get num_drawing_layers(): number
    {
        if ( !this._draw_layers ) {
            this._draw_layers = this._updateDrawingLayers();
        }
        return this._draw_layers.length;
    }


    /**
     * 描画レイヤーを取得
     *
     * @param  index  レイヤーの場所
     * @return Layer  レイヤー
     */
    getDrawingLayer( index: number ): Layer
    {
        if ( !this._draw_layers ) {
            this._draw_layers = this._updateDrawingLayers();
        }
        return this._draw_layers[index];
    }


    /**
     * フレームの最後の処理
     * @internal
     */
    endFrame()
    {
        const layers = this._layers;

        for ( const layer of layers ) {
            layer.endFrame();
        }
    }


    /**
     * 取り消し処理
     * @internal
     */
    dispose()
    {
        const layers = this._layers;

        for ( const layer of layers ) {
            layer.endFrame();
        }
    }


    /**
     * 描画レイヤー配列を無効化
     * @internal
     */
    dirtyDrawingLayers()
    {
        this._draw_layers = undefined;
    }


    /**
     * 描画レイヤー配列を更新
     * @internal
     */
    private _updateDrawingLayers(): Layer[]
    {
        const layers = this._layers;

        const draw_layers = [];
        for ( const layer of layers ) {
            if ( layer.getVisibility() && layer.isReady() ) {
                draw_layers.push( layer );
            }
        }
        return draw_layers;
    }


    /**
     * プロバイダの初期化中のレイヤーがあるかを取得
     * @internal
     */
    isInitializing(): boolean
    {
        return this._pending_insertions > 0 || this._layers.some( layer => layer.isInitializing() );
    }


    /**
     * レスポンス待ちのリクエスト数を取得
     *
     * @return  レスポンス待ちのリクエスト数
     * @internal
     */
    getNumRequested(): number
    {
        let count = 0;
        for ( const layer of this._layers ) {
            count += layer.getNumRequested();
        }
        return count;
    }

}


export default LayerCollection;
