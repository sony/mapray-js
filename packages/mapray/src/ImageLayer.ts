import * as ViewerDefs from "./ViewerDefs";
import ImageProvider from "./ImageProvider";
import TileTextureCache from "./TileTextureCache";
import SurfaceMaterial from "./SurfaceMaterial";
import LayerCollection from "./LayerCollection";
import Layer from "./Layer";
import { Vector3 } from "./GeoMath";
import GeoRegion from "./GeoRegion";
import type { Attributions } from "./Attribution";



/**
 * 画像レイヤー
 *
 * 画像レイヤーを表現するオブジェクトである。
 *
 * @see {@link LayerCollection}
 */
class ImageLayer extends Layer {

    private _provider: ImageProvider;

    private _pending_provider_changes = 0;

    private _info!: Required<ImageProvider.Info>;

    private _status: Layer.Status = Layer.Status.NOT_LOADED;

    private _draw_type: ImageLayer.DrawType;

    private _material: SurfaceMaterial | null = null;

    private _tile_cache: TileTextureCache;

    private _pole_info: ViewerDefs.PoleInfo;

    private readonly _show_attributions: boolean;

    /**
     * @param owner         レイヤー管理
     * @param init          初期化プロパティ
     */
    constructor( owner: LayerCollection, init: ImageLayer.Option | ImageProvider )
    {
        const props: ImageLayer.Option = ImageLayer.isOption( init ) ? init : { type: Layer.Type.IMAGE, image_provider: init };
        super( owner, props );

        this._provider = props.image_provider;
        this._draw_type = props.draw_type ?? ImageLayer.DrawType.NORMAL;
        this._show_attributions = props.show_attributions ?? false;

        this._pole_info = new ViewerDefs.PoleInfo( props.pole );
        this._tile_cache = new TileTextureCache( this._glenv, this._provider, { pole_info: this._pole_info } );

        // WebGPU のデバイスは非同期で取得するため、初期化中に追加されたレイヤーは、最初に描画するときにマテリアルを作る。
    }


    override async init(): Promise<void>
    {
        await this._loadProvider();
        await this._tile_cache.init();
    }


    /**
     * 描画タイプを取得
     */
    getDrawType(): ImageLayer.DrawType { return this._draw_type; }


    /**
     * タイルテクスチャキャッシュを取得
     * @internal
     */
    getTileCache(): TileTextureCache { return this._tile_cache; }


    getZoomLevelRange(): ImageProvider.Range
    {
        return this._info.zoom_level_range;
    }


    getBounds(): GeoRegion
    {
        return this._info.bounds;
    }


    /**
     * 画像プロバイダを取得
     */
    get provider(): ImageProvider
    {
        return this._provider;
    }

    /**
     * 画像プロバイダを設定
     *
     * @param provider  画像プロバイダ
     */
    async setProvider( provider: ImageProvider )
    {
        if ( this._provider === provider ) {
            return;
        }

        const tile_cache = new TileTextureCache( this._glenv, provider, { pole_info: this._pole_info } );
        ++this._pending_provider_changes;
        try {
            await tile_cache.init();

            this._tile_cache.dispose();
            this._provider = provider;
            this._tile_cache = tile_cache;

            // プロバイダを変更またはプロバイダの状態が変化したら描画レイヤーを更新
            this._owner.dirtyDrawingLayers();
        }
        catch ( err ) {
            tile_cache.dispose();
        }
        finally {
            --this._pending_provider_changes;
        }
    }


    private async _loadProvider(): Promise<void>
    {
        try {
            this._status = Layer.Status.LOADING;
            this._info = await this._provider.init();
            if ( this._info.pixel_format.type !== "color"  ) {
                throw new Error( "unsupported pixel type" );
            }
            this._status = Layer.Status.LOADED;
            // プロバイダの状態が変化したら描画レイヤーを更新
            this._owner.dirtyDrawingLayers();
        }
        catch ( err ) {
            this._status = Layer.Status.ERROR;
            throw err;
        }
    }



    /**
     * 出典欄に出す出典 (`show_attributions` で、レイヤと地表が見えている間だけ。不透明度 0 は見えていないとみなす)
     * @internal
     */
    getDisplayedAttributions(): Attributions | undefined
    {
        if ( !this._show_attributions || !this.getVisibility() || this.getOpacity() <= 0 || !this.isReady() ||
             !this._viewer.getVisibility( ViewerDefs.Category.GROUND ) ) {
            return undefined;
        }
        return this._provider.getAttributions();
    }


    /**
     * マテリアルを取得
     *
     * @return マテリアル
     * @internal
     */
    override getMateral(): SurfaceMaterial
    {
        if ( this._material === null ) {
            const material_cache = this._viewer.material_cache;
            this._material = ( this._draw_type === ImageLayer.DrawType.NIGHT )
                ? material_cache.surface_night_material ??= new SurfaceMaterial( this._viewer, { nightMaterial: true } )
                : material_cache.surface_material ??= new SurfaceMaterial( this._viewer );
        }
        return this._material;
    }


    /**
     * 描画の準備ができているかを取得
     * @internal
     */
    override isReady(): boolean
    {
        return this._status === Layer.Status.LOADED;
    }


    /**
     * @internal
     */
    override isInitializing(): boolean
    {
        return this._pending_provider_changes > 0 || this._status === Layer.Status.LOADING;
    }


    /**
     * レスポンス待ちのリクエスト数を取得
     *
     * @return  レスポンス待ちのリクエスト数
     * @internal
     */
    override getNumRequested(): number
    {
        return this._tile_cache.getNumRequested();
    }


    /**
     * フレームの最後の処理
     * @internal
     */
    endFrame(): void
    {
        this._tile_cache.endFrame();
    }


    /**
     * 取り消し処理
     * @internal
     */
    dispose(): void
    {
        this._tile_cache.endFrame();
    }


}



namespace ImageLayer {



export interface Option extends Layer.Option {

    /** レイヤータイプ */
    type: Layer.Type.IMAGE;

    /** 画像プロバイダ */
    image_provider: ImageProvider;

    /** 描画タイプ */
    draw_type?: DrawType;

    /** 北極と南極の極地に関するオプション
     * Groundの極地表示が無効であればレイヤーの極地表示も無効となる
    */
    pole?: PoleOption;

    /**
     * プロバイダの出典を出典欄に出すか
     *
     * true のとき、レイヤが見えている間 (表示していて、不透明度が 0 でなく、地表を表示している間)、プロバイダの出典 ({@link mapray.ImageProvider.Info.attributions}) を
     * {@link mapray.Viewer.attribution_controller} の出典欄に出し、非表示か削除で取り下げる。
     * ロゴは {@link mapray.Attribution.Json.logo_display} を持つ出典のものだけ画面に出す。
     * 出典ダイアログには、この値に関係なく出典を出す。
     *
     * @defaultValue false
     */
    show_attributions?: boolean;

}

export function isOption( value: Option | ImageProvider ): value is Option
{
    return "image_provider" in value;
}



/**
 * 描画タイプ
 */
export enum DrawType {

    /**
     * 通常のレイヤー
     */
    NORMAL = "@@_ImageLayer.DrawType.NORMAL",

    /**
     * 夜部分のみ描画するレイヤー
     */
    NIGHT = "@@_ImageLayer.DrawType.NIGHT",

}



/**
 * 北側と南側の極地に関するレイヤー用オプションの型
 *
 * @see {@link Option.pole}
 */
export interface PoleOption {

    /**
     * 北側極地の表示色
     *
     * @defaultValue `[0.8, 0.8, 0.8]`
     */
    north_color?: Vector3;

    /**
     * 南側極地の表示色
     *
     * @defaultValue `[0.8, 0.8, 0.8]`
     */
    south_color?: Vector3;

}



} // namespace ImageLayer



export default ImageLayer;
