import GeoMath, { Vector3, Vector4 } from "./GeoMath";
import Viewer from "./Viewer";
import ContainerController from "./ContainerController"
import Color from "./util/Color";
import { Attribution, Attributions } from "./Attribution";
import ImageLayer from "./ImageLayer";
import { cfa_assert } from "./util/assertion";



/**
 * 著作権表示の表示制御
 */
class AttributionController extends ContainerController {

    private _default_attributions: string[];

    private _attributions: string[];


    private _background_color: Vector4;

    private _text_color: Vector3;

    protected _sub_container: HTMLElement;

    private _normalize_attribution_styles: boolean;

    private _data_container: HTMLElement;

    /** 出している出典の判定用の値。undefined は「次の更新で必ず書き換える」 (出典が 0 件の値 "" と区別する) */
    private _data_signature: string | undefined;

    private _logo_container: HTMLElement;

    private _corner_logo_containers: Map<ContainerController.ContainerPosition, HTMLElement>;

    /** 出典のハッシュから、画面に出しているロゴの要素 */
    private _logo_elements: Map<string, HTMLElement>;


    /**
     * コンストラクタ
     * @param options      表示オプション（ 任意で著作権コンテナの表示に関するオプションを指定する。 ）
     */
    constructor( options: AttributionController.Option = {} )
    {
        super( options );

        this._position = options.position ?? ContainerController.ContainerPosition.BOTTOM_RIGHT;
        this._background_color = Color.createColor( options.background_color ?? [ 1, 1, 1, 0.5 ] );
        this._text_color = options.text_color ?? [ 0, 0, 0 ];
        this._normalize_attribution_styles = options.normalize_attribution_styles ?? true;

        this._default_attributions = [];
        this._attributions = [];

        this._container.classList.add( "mapray-attribution" );

        this._sub_container = document.createElement( "div" );
        this._sub_container.classList.add( "mapray-attribution-container" );
        this._container.appendChild( this._sub_container );

        // アプリが足す出典はこの前に入れ、データの出典はいつも後ろに並べる
        this._data_container = document.createElement( "span" );
        this._data_container.classList.add( "mapray-attribution-data" );
        this._sub_container.appendChild( this._data_container );
        this._data_signature = undefined;

        const dialog_link_container = document.createElement( "div" );
        dialog_link_container.classList.add( "mapray-attribution-dialog-link-container" );

        const attribution_container = document.createElement( "a" );
        attribution_container.appendChild( document.createTextNode( "Data attributions" ) );
        attribution_container.style.textDecoration = "underline";
        dialog_link_container.appendChild( attribution_container );
        dialog_link_container.addEventListener( "click", event => {
            this.showAttributionDialog();
        });

        this._container.appendChild( dialog_link_container );

        // 縮小表示で隠れないよう、出典欄とは別の要素に置く
        this._logo_container = _createLogoContainer( "right" );
        this._corner_logo_containers = new Map();
        this._logo_elements = new Map();
        this._updateLogoContainers();

        if ( options.is_default ?? false ) {
            this._addAttribution( AttributionController.MAPRAY_DEFAULT_ATTRIBUTION, true );
        }

        if ( options.attributions ) {
            this._addAttribution( options.attributions, false );
        }
    }


    /** @internal */
    protected override get _class_name(): string { return "AttributionController"; }


    /**
     * @internal
     */
    override init( viewer: Viewer ): void
    {
        super.init( viewer );
        this._updateBackgroundColor();
        this._updateTextColor();
        this._placeLogoContainer();
    }


    override setPosition( position: ContainerController.ContainerPosition ): void
    {
        super.setPosition( position );
        this._placeLogoContainer();
    }


    /**
     * 著作権表示の表示・非表示を切り替える
     *
     * 非表示にすると、`show_attributions` を指定したデータの出典とロゴも表示しない
     * ({@link mapray.Attribution.LogoDisplay.position} で別の隅に置いたロゴも含む)。
     * Mapray のロゴ ({@link mapray.Viewer.logo_controller}) は変わらない。
     * @param visibility 真偽値 ( true で表示、false で非表示 )
     */
    override setVisibility( visibility: boolean ): void
    {
        super.setVisibility( visibility );
        this._updateLogoContainers();
    }


    /**
     * @internal
     */
    override destroy(): void
    {
        this._logo_container.remove();
        for ( const container of this._corner_logo_containers.values() ) {
            container.remove();
        }
        super.destroy();
    }


    private _placeLogoContainer(): void
    {
        if ( this._container.parentElement ) {
            this._container.before( this._logo_container );
        }
    }


    private _updateLogoContainers(): void
    {
        for ( const container of [ this._logo_container, ...this._corner_logo_containers.values() ] ) {
            const shown = this.getVisibility() && container.childElementCount > 0;
            container.style.display = shown ? "block" : "none";
        }
    }


    /**
     * 表示中のデータの出典を、出典欄と画面に出す
     *
     * `show_attributions` を指定したデータ (画像レイヤ・DEM レイヤ・点群・b3d と 3D Tiles のシーン) のうち、
     * 表示しているものの出典を毎フレーム集め、変わったときだけ書き換える。
     * ロゴは {@link mapray.Attribution.Json.logo_display} を持つ出典のものだけ出し、
     * その出典の文字は {@link mapray.Attribution.LogoDisplay.show_text} が true のときだけ出す。
     *
     * @internal
     */
    updateDataAttributions(): void
    {
        if ( !this._viewer ) {
            return;
        }
        const attributions = this._collectDataAttributions( this._viewer );
        const signature = JSON.stringify( attributions.map( attribution => attribution.key ) );
        if ( signature === this._data_signature ) {
            return;
        }
        this._showDataAttributions( attributions );
        // 表示に失敗したら、次のフレームでやり直す
        this._data_signature = signature;
    }


    /** 表示中のデータの出典 (同じ出典は 1 つにまとめ、最初に出てきた順) */
    private _collectDataAttributions( viewer: Viewer ): Attribution[]
    {
        const sources: ( Attributions | undefined )[] = [];

        const layers = viewer.layers;
        for ( let i = 0; i < layers.num_layers; ++i ) {
            const layer = layers.getLayer( i );
            if ( layer instanceof ImageLayer ) {
                sources.push( layer.getDisplayedAttributions() );
            }
        }

        const dem_layers = viewer.dem_layers;
        for ( let i = 0; i < dem_layers.num_layers; ++i ) {
            sources.push( dem_layers.getLayer( i ).getDisplayedAttributions() );
        }

        const pc_collection = viewer.point_cloud_collection;
        for ( let i = 0; i < pc_collection.length; ++i ) {
            sources.push( pc_collection.get( i ).getDisplayedAttributions() );
        }

        const it = viewer.b3d_collection.getIterator();
        while ( it.value !== null ) {
            sources.push( it.value.getDisplayedAttributions() );
            it.next();
        }

        const keys = new Set<string>();
        const result: Attribution[] = [];
        for ( const attributions of sources ) {
            for ( const attribution of attributions?.asArray() ?? [] ) {
                if ( !keys.has( attribution.key ) ) {
                    keys.add( attribution.key );
                    result.push( attribution );
                }
            }
        }
        return result;
    }


    private _showDataAttributions( attributions: Attribution[] ): void
    {
        // 見た目が同じ文字は二重に出さない (ロゴは出す)。アプリや既定の出典は HTML なので表示される文字で比べ、
        // データの出典どうしは最初に出てきたもの (のリンク) を残す
        const shown_texts = new Set<string>();
        for ( const element of Array.from( this._sub_container.children ) ) {
            if ( element !== this._data_container ) {
                shown_texts.add( element.textContent ?? "" );
            }
        }

        const text_elements: HTMLElement[] = [];
        const logos = new Map<HTMLElement, HTMLElement[]>();
        for ( const container of [ this._logo_container, ...this._corner_logo_containers.values() ] ) {
            logos.set( container, [] );
        }
        const logo_elements = new Map<string, HTMLElement>();

        for ( const attribution of attributions ) {
            const logo_display = attribution.logo && attribution.logo_display;
            const shows_text = !logo_display || logo_display.show_text === true;
            if ( shows_text && attribution.display.length !== 0 && !shown_texts.has( attribution.display ) ) {
                shown_texts.add( attribution.display );
                text_elements.push( this._createDataAttributionElement( attribution ) );
            }

            if ( attribution.logo && logo_display ) {
                const container = logo_display.position !== undefined
                    ? this._getCornerLogoContainer( logo_display.position )
                    : this._logo_container;
                // タイルが入れ替わるたびに並びが変わるので、同じ出典のロゴは作り直さずに使い回す (読み込み直しでちらつかないように)
                const element = this._logo_elements.get( attribution.key ) ??
                                _createLogoElement( attribution.logo, logo_display, attribution );
                logo_elements.set( attribution.key, element );
                let list = logos.get( container );
                if ( !list ) {
                    list = [];
                    logos.set( container, list );
                }
                list.push( element );
            }
        }

        this._data_container.replaceChildren( ...text_elements );
        for ( const [ container, elements ] of logos ) {
            const current = Array.from( container.children );
            if ( current.length !== elements.length || current.some( ( element, i ) => element !== elements[i] ) ) {
                container.replaceChildren( ...elements );
            }
        }
        this._logo_elements = logo_elements;
        this._updateLogoContainers();
    }


    /** データの出典の文字。データ由来の文字列なので HTML にはしない */
    private _createDataAttributionElement( attribution: Attribution ): HTMLElement
    {
        const element = document.createElement( "a" );
        element.textContent = attribution.display;
        _setLink( element, attribution.link );
        if ( this._normalize_attribution_styles ) {
            element.style.color = "unset";
        }
        return element;
    }


    /** position を指定したロゴの入れ物。Viewer のその隅に、ほかのコントロールと並べて置く */
    private _getCornerLogoContainer( position: ContainerController.ContainerPosition ): HTMLElement
    {
        let container = this._corner_logo_containers.get( position );
        if ( !container ) {
            const is_left = position === ContainerController.ContainerPosition.TOP_LEFT ||
                            position === ContainerController.ContainerPosition.BOTTOM_LEFT;
            container = _createLogoContainer( is_left ? "left" : "right" );
            this._corner_logo_containers.set( position, container );
        }
        if ( !container.parentElement && this._viewer ) {
            this._viewer.container_element.getElementsByClassName( "control-" + position )[0]?.appendChild( container );
        }
        return container;
    }


    /**
     * 指定した著作権をコンテナに追加
     *
     * 追加した著作権は、`show_attributions` を指定したデータの出典よりも前に並ぶ。
     * データの出典と表示される文字が同じものを足すと、データの出典の文字は重ねて出さない。
     * @param attribution 単体もしくは配列の文字列 ( HTMLタグ可 )
     */
    addAttribution( attribution: string | string[] ): void
    {
        this._addAttribution( attribution, false );
    }


    /**
     * 指定した著作権をコンテナに追加
     * @param attribution 単体もしくは配列の文字列 ( HTMLタグ可 )
     * @param is_default デフォルト要素として追加するか
     */
    private _addAttribution( attribution: string | string[], is_default: boolean ): void
    {
        if ( Array.isArray( attribution ) ) {
            attribution.forEach( attribution_element => {
                this._addAttribution( attribution_element, is_default );
            });
        }
        else if ( this._isValidAttribution( attribution ) ) {
            this._data_signature = undefined;
            this._addDomNodeForAttribution( attribution, is_default );
            if ( is_default ) {
                this._default_attributions.push( attribution );
            }
            else {
                this._attributions.push( attribution );
            }
        }
    }


    /**
     * 指定した著作権をコンテナから削除
     * @param attribution 対象の著作権を示す文字列
     */
    removeAttribution( attribution: string ): void
    {
        this._removeDomNodeForAttribution( attribution );
    }


    private _removeDomNodeForAttribution( attribution: string ): void
    {
        const index: number = this._attributions.indexOf( attribution );
        if ( index !== -1 ) {
            // 同じ文字で隠していたデータの出典を、次の updateDataAttributions で出し直す
            this._data_signature = undefined;
            this._sub_container.removeChild( this._sub_container.children[index + this._default_attributions.length] );
            this._attributions.splice( index, 1 );
        };
    }


    /**
     * {@link addAttribution} で追加した著作権をリセット
     *
     * 「©Mapray」を含むデフォルトの著作権と、`show_attributions` を指定したデータの出典はリセットしない。
     */
    clearAttribution(): void
    {
        for ( const attribution of [ ...this._attributions ] ) {
            this._removeDomNodeForAttribution( attribution );
        }
    }


    /**
     * コンテナが持つ著作権を取得
     * @returns 著作権の配列
     */
    getAttributions(): string[]
    {
        return this._attributions;
    }


    /**
     * 指定した著作権をコンテナが持つデフォルトの著作権から削除
     * @param attribution 対象の著作権を示す文字列
     */
    private _removeDefaultAttribution( attribution: string ): void
    {
        const index: number = this._default_attributions.indexOf( attribution );
        if ( index !== -1 ) {
            this._data_signature = undefined;
            this._sub_container.removeChild( this._sub_container.children[index] );
            this._default_attributions.splice( index, 1 );
        };
    }


    /**
     * コンテナが持つデフォルトの著作権をリセット
     */
    private _clearDefaultAttribution(): void
    {
        for ( let i = 0; i < this._default_attributions.length; i++ ) {
            if ( this._sub_container.firstElementChild ) {
                this._sub_container.removeChild( this._sub_container.firstElementChild );
            }
        }
        this._default_attributions = [];
        this._data_signature = undefined;
    }


    /**
     * コンテナが持つデフォルトの著作権を取得
     * @returns デフォルトの著作権配列
     */
    private _getDefaultAttributions(): string[]
    {
        return this._default_attributions;
    }


    /**
     * コンテナの背景色を変更
     * @param color GeoMath で表される色情報
     */
    setBackgroundColor( color: Vector3 | Vector4 ): void
    {
        const color_vec4 = Color.createColor( color );
        const equals = (
            this._background_color[0] === color_vec4[0] &&
            this._background_color[1] === color_vec4[1] &&
            this._background_color[2] === color_vec4[2] &&
            this._background_color[3] === color_vec4[3]
        );
        if ( equals ) return;

        this._background_color = color_vec4;
        // 表示状態の更新
        this._updateBackgroundColor();
    }


    /**
     * コンテナの現在の背景色を取得
     * @returns GeoMath で表される色情報
     */
    getBackgroundColor(): Vector4
    {
        return this._background_color;
    }


    /**
     * コンテナの文字色を変更
     * @param color GeoMath で表される色情報
     */
    setTextColor( color: Vector3 ): void
    {
        if ( this._text_color === color ) return;

        this._text_color = color;
        this._updateTextColor();
    }


    /**
     * コンテナの現在の文字色を取得
     * @returns GeoMath で表される色情報
     */
    getTextColor(): Vector3
    {
        return this._text_color;
    }


    /**
     * 著作権を追加する際に、コンテナに既にある著作権と重複していないかを確認
     * @param attribution 確認する対象の著作権
     * @returns 重複していないなら true、重複しているなら false
     */
    private _isValidAttribution( attribution: string ): boolean
    {
        if ( this._default_attributions ) {
            if ( this._default_attributions.includes( attribution ) ) {
                return false;
            }
        }
        if ( this._attributions ) {
            if ( this._attributions.includes( attribution ) ) {
                return false;
            }
        }
        return true;
    }


    /**
     * コンテナに著作権を追加
     *
     * 追加した著作権はコンテナに表示されている著作権の末尾に配置される。
     * @param attribution 著作権
     */
    private _addDomNodeForAttribution( attribution: string, is_default: boolean ): void
    {
        const attribution_container = document.createElement( "a" );
        attribution_container.innerHTML = attribution;

        if ( this._normalize_attribution_styles ) {
            attribution_container.querySelectorAll( `a` ).forEach( container_element => {
                    container_element.setAttribute( `target`, `_blank` );
                    container_element.setAttribute( `rel`, `noopener` );
                    container_element.style.color = "unset";
            });
        }

        if ( is_default ) {
            this._sub_container.insertBefore( attribution_container, this._sub_container.children[this._default_attributions.length] );
        }
        else {
            this._sub_container.insertBefore( attribution_container, this._data_container );
        }
    }


    /**
     * コンテナの背景色の変更処理
     */
    private _updateBackgroundColor(): void
    {
        this._container.style.backgroundColor = Color.toRGBString( this._background_color );
    }


    private _updateTextColor(): void
    {
        this._container.style.color = Color.toRGBString( this._text_color );
    }


    /**
     * エンティティの著作権情報を収集
     * @experimental
     */
    collectEntityAttributions(): Attributions
    {
        cfa_assert( this._viewer );
        const instance_set = new Set<Attributions>();
        const hash_set = new Set<number>();
        const dedup_attributions = new Attributions();
        const scene = this._viewer.scene;
        const entities = scene.num_entities;
        for ( let i = 0; i < entities; ++i ) {
            const entity = scene.getEntity( i );
            const attributions = entity.getAttributions();
            if ( !attributions ) continue;
            addAttributionIfNotExists( attributions, dedup_attributions, instance_set, hash_set );
        }
        return dedup_attributions;
    }


    /**
     * 点群の著作権情報を収集
     * @experimental
     */
    collectPointCloudAttributions(): Attributions
    {
        cfa_assert( this._viewer );
        const instance_set = new Set<Attributions>();
        const hash_set = new Set<number>();
        const dedup_attributions = new Attributions();
        const pc_collection = this._viewer.point_cloud_collection;
        for ( let i = 0; i < pc_collection.length; ++i ) {
            const pc = pc_collection.get( i );
            const attributions = pc.provider.getAttributions();
            if ( !attributions ) continue;
            addAttributionIfNotExists( attributions, dedup_attributions, instance_set, hash_set );
        }
        return dedup_attributions;
    }


    /**
     * B3dの著作権情報を収集
     * @experimental
     */
    collectB3dAttributions(): Attributions
    {
        cfa_assert( this._viewer );
        const instance_set = new Set<Attributions>();
        const hash_set = new Set<number>();
        const dedup_attributions = new Attributions();
        const it = this._viewer.b3d_collection.getIterator();
        while ( it.value !== null ) {
            const attributions = it.value.getAttributions();
            if ( attributions ) {
                addAttributionIfNotExists( attributions, dedup_attributions, instance_set, hash_set );
            }
            it.next();
        }
        return dedup_attributions;
    }


    /**
     * 画像レイヤの著作権情報を収集
     * @experimental
     */
    collectImageLayerAttributions(): Attributions
    {
        cfa_assert( this._viewer );
        const instance_set = new Set<Attributions>();
        const hash_set = new Set<number>();
        const dedup_attributions = new Attributions();
        {
            const attributions = this._viewer.image_provider.getAttributions();
            if ( attributions ) {
                addAttributionIfNotExists( attributions, dedup_attributions, instance_set, hash_set );
            }
        }
        const layers = this._viewer.layers;
        for ( let i = 0; i < layers.num_layers; ++i ) {
            const layer = layers.getLayer( i );
            if ( !( layer instanceof ImageLayer ) ) continue;
            const attributions = layer.provider.getAttributions();
            if ( !attributions ) continue;
            addAttributionIfNotExists( attributions, dedup_attributions, instance_set, hash_set );
        }
        return dedup_attributions;
    }


    /**
     * 地形レイヤの著作権情報を収集
     * @experimental
     */
    collectDemLayerAttributions(): Attributions
    {
        cfa_assert( this._viewer );
        const instance_set = new Set<Attributions>();
        const hash_set = new Set<number>();
        const dedup_attributions = new Attributions();
        const dem_layers = this._viewer.dem_layers;
        {
            const attributions = this._viewer.dem_layers.getBaseLayer().provider.getAttributions();
            if ( attributions ) {
                addAttributionIfNotExists( attributions, dedup_attributions, instance_set, hash_set );
            }
        }
        for ( let i = 0; i < dem_layers.num_layers; ++i ) {
            const attributions = dem_layers.getLayer( i ).provider.getAttributions();
            if ( !attributions ) continue;
            addAttributionIfNotExists( attributions, dedup_attributions, instance_set, hash_set );
        }
        return dedup_attributions;
    }


    /**
     * Vectileの著作権情報を収集
     * @experimental
     */
    collectVectileAttributions(): Attributions
    {
        cfa_assert( this._viewer );
        const instance_set = new Set<Attributions>();
        const hash_set = new Set<number>();
        const dedup_attributions = new Attributions();
        const style_manager = this._viewer.vectile_manager;
        if ( style_manager ) {
            for ( const id of style_manager.__getSourceIds() ) {
                const source = style_manager.__getSource( id );
                cfa_assert( source );
                if ( !source.metadata.attributions ) continue;
                addAttributionIfNotExists( source.metadata.attributions, dedup_attributions, instance_set, hash_set );
            }
        }
        return dedup_attributions;
    }


    /**
     * Attribution 一覧ダイアログを表示
     * @experimental
     */
    showAttributionDialog(): void
    {
        cfa_assert( this._viewer );

        let closeDialog: () => void;

        let dialog_overlay = this._viewer.container_element.getElementsByClassName( "mapray-attribution-overlay" )[0] as HTMLDivElement;
        if ( !dialog_overlay ) {
            dialog_overlay = document.createElement( "div" );
            dialog_overlay.className = "mapray-attribution-overlay";
            dialog_overlay.addEventListener( "click", event => {
                if ( event.target === dialog_overlay ) {
                    closeDialog();
                }
            });
        }

        let dialog = this._viewer.container_element.getElementsByClassName( "mapray-attribution-dialog" )[0] as HTMLDivElement;
        if ( !dialog ) {
            dialog = document.createElement( "div" );
            dialog.className = "mapray-attribution-dialog";
            dialog_overlay.appendChild( dialog );
            this._viewer.container_element.appendChild( dialog_overlay );
        }

        closeDialog = () => {
            while ( dialog.firstChild ) dialog.firstChild.remove();
            dialog_overlay.style.display = "none";
        };

        const title_el = document.createElement( "div" );
        title_el.classList.add( "mapray-attribution-dialog-title" );
        title_el.appendChild( document.createTextNode( "Attributions" ) );

        const close_button_el = document.createElement( "button" );
        close_button_el.classList.add( "mapray-attribution-dialog-title-close-button" );
        close_button_el.appendChild( document.createElement( "span" ) );
        close_button_el.appendChild( document.createElement( "span" ) );
        close_button_el.onclick = event => { closeDialog(); }
        title_el.appendChild( close_button_el );

        dialog.appendChild( title_el );

        const content_el = document.createElement( "div" );
        content_el.classList.add( "mapray-attribution-dialog-content" );
        addAttributionsToElement( "Image Layer", this.collectImageLayerAttributions(), content_el );
        addAttributionsToElement( "DEM Layer",   this.collectDemLayerAttributions(), content_el );
        addAttributionsToElement( "Entities",    this.collectEntityAttributions(), content_el );
        addAttributionsToElement( "Point Cloud", this.collectPointCloudAttributions(), content_el );
        addAttributionsToElement( "Building",    this.collectB3dAttributions(), content_el );
        addAttributionsToElement( "Vectile",     this.collectVectileAttributions(), content_el );

        if ( content_el.firstElementChild ) {
            dialog.appendChild( content_el );
        }
        else {
            dialog.appendChild( document.createTextNode( "No attribution provided" ) );
        }

        dialog_overlay.style.display = "flex";
    }
}



/**
 * データの出典のリンクを付ける。データ由来の値なので http と https だけを受け付ける (javascript: などは付けない)
 * @returns リンクを付けたか
 */
function _setLink( element: HTMLAnchorElement, link: string | undefined ): boolean
{
    if ( !link ) {
        return false;
    }
    let url: URL;
    try {
        url = new URL( link, document.baseURI );
    }
    catch {
        return false;
    }
    if ( url.protocol !== "http:" && url.protocol !== "https:" ) {
        return false;
    }
    element.href = url.href;
    element.target = "_blank";
    element.rel = "noopener";
    return true;
}


function _createLogoContainer( side: "left" | "right" ): HTMLElement
{
    const container = document.createElement( "div" );
    container.classList.add( "mapray-attribution-logos" );
    container.style.float = side;
    container.style.clear = "both";
    container.style.pointerEvents = "none";
    return container;
}


/** 画面に出すロゴ。link があれば、押すとそのリンクを開く */
function _createLogoElement( logo: string, logo_display: Attribution.ReadonlyLogoDisplay, attribution: Attribution ): HTMLElement
{
    const img = document.createElement( "img" );
    img.src = logo;
    img.alt = attribution.display;
    img.setAttribute( "aria-label", attribution.display );
    img.style.display = "block";
    if ( logo_display.height !== undefined ) {
        img.style.height = logo_display.height + "px";
        img.style.width = "auto";
    }

    let element: HTMLElement = img;
    const anchor = document.createElement( "a" );
    if ( _setLink( anchor, attribution.link ) ) {
        anchor.style.display = "block";
        anchor.style.pointerEvents = "auto";
        anchor.appendChild( img );
        element = anchor;
    }

    const margin = logo_display.margin;
    if ( margin ) {
        element.style.margin = margin.map( value => value + "px" ).join( " " );
    }
    return element;
}


/**
 * attributions の中の Attribution を取り出して、それぞれの hash が hash_set に
 * 含まれていなければ targetAttributions に追加する
 */
function addAttributionIfNotExists( attributions: Attributions, targetAttributions: Attributions, instance_set: Set<Attributions>, hash_set: Set<number> )
{
    if ( instance_set.has( attributions ) ) return;
    instance_set.add( attributions );

    for ( let i = 0; i < attributions.length; ++i ) {
        const attr = attributions.get( i );
        if ( hash_set.has( attr.hash ) ) continue;
        hash_set.add( attr.hash );
        targetAttributions.add( attr );
    }
}


function addAttributionsToElement( title: string, attributions: Attributions, outer_el: HTMLDivElement ) {
    if ( attributions.length === 0 ) return;

    {
        const title_el = document.createElement( "div" );
        title_el.classList.add( "mapray-attribution-category" );
        title_el.textContent = title;
        outer_el.appendChild( title_el );
    }

    {
        const grid_el = document.createElement( "div" );
        grid_el.classList.add( "mapray-grid" );
        for ( let i = 0; i < attributions.length; ++i ) {
            addAttributionToElement( attributions.get( i ), grid_el );
        }
        outer_el.appendChild( grid_el );
    }
}


/**
* Attribution 情報を作成して Grid テーブルに追加する
*/
function addAttributionToElement( attribution: Attribution, outer_el: HTMLDivElement )
{
    { // logo
        const logo = document.createElement( "div" );
        logo.classList.add( "mapray-logo-cell" );
        if ( attribution.logo ) {
            const img = document.createElement( "img" );
            img.src = attribution.logo!;
            img.ariaLabel = attribution.display + " logo image";
            logo.appendChild( img );
        }
        outer_el.appendChild( logo );
    }

    const content = document.createElement( "div" );
    content.classList.add( "mapray-cell" );

    { // display
        const display = document.createElement( "div" );
        display.classList.add( "mapray-cell-title" );
        const link = document.createElement( "a" );
        if ( _setLink( link, attribution.link ) ) {
            link.style.textDecoration = "underline";
            link.appendChild( document.createTextNode( attribution.display ) );
            const link_icon = document.createElement( "span" );
            link_icon.classList.add( "mapray-attribution-link-icon" );
            link_icon.setAttribute( "role", "img" );
            link_icon.ariaLabel = "opens in a new tab";
            link.appendChild( link_icon );
            display.appendChild( link );
        }
        else {
            display.appendChild( document.createTextNode( attribution.display ) );
        }
        content.appendChild( display );
    }

    if ( attribution.description ) { // description
        const description = document.createElement( "div" );
        description.classList.add( "mapray-cell-description" );
        for ( const line of attribution.description.split("\n") ) {
            const line_div = document.createElement( "div" );
            line_div.appendChild( document.createTextNode( line ) );
            description.appendChild( line_div );
        }
        content.appendChild( description );
    }

    outer_el.appendChild( content );
}



namespace AttributionController {



export interface Option extends ContainerController.Option {
    /**
     * 著作権コンテナに表示する著作権を指定
     * @example
     * ```ts
     * const myAttributions = [
     *     `<a href="https://mapray.com">©Mapray</a>`,
     *     `<a href="http://www.jaxa.jp/">©JAXA</a>`,
     *     `<a href="https://www.gsi.go.jp/kiban/index.html">測量法に基づく国土地理院長承認（複製）H30JHf626</a>`
     * ］
     * ```
     */
    attributions?: string | string[];

    /**
     * 著作権コンテナに含まれるAタグなどに適用されるブラウザデフォルトスタイルを無効にする。
     *
     * `setTextColor` を使って指定したテキスト色が上書きされるのを防ぐために利用します（デフォルトで有効です）。
     * この動作を無効にするには `false` を指定します。
     *
     * @defaultValue `true`
     */
    normalize_attribution_styles?: boolean;

    /**
     * 背景色を指定
     * @example
     * ```ts
     * background_color: [0, 1, 0, 0.5]
     * ```
     */
    background_color?: Vector3 | Vector4;

    /**
     * 文字色を指定
     * @example
     * ```ts
     * text_color: [0, 1, 0]
     * ```
     */
    text_color?: Vector3;

    /**
     * Viewer に格納されるコンテナに対してこのオプションを用いることを想定
     * true にすることで、©Mapray ( デフォルトの著作権 ) が表示される。
     * ユーザ側でこのオプションを指定することはない。またこのパラメータは途中で変えることができない。
     */
    is_default?: boolean;
}



/**
 * Mapray 著作権
 */
export const MAPRAY_DEFAULT_ATTRIBUTION: string = `<a href="https://mapray.com">©Mapray</a>`;



} // namespace AttributionController



export default AttributionController;
