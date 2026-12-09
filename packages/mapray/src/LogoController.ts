import Viewer from "./Viewer";
import ContainerController from "./ContainerController"

import Dom from "./util/Dom";

import LOGO from "./resources/svg/mapray.svg";
import LOGO_MINI from "./resources/svg/mapray_small.svg";



/**
 * ロゴの表示制御
 */
class LogoController extends ContainerController {

    protected _sub_container: HTMLAnchorElement;


    /**
     * コンストラクタ
     * @param options   表示オプション
     */
    constructor( options: LogoController.Option = {} )
    {
        super( options );

        this._position = options.position ?? ContainerController.ContainerPosition.BOTTOM_LEFT;

        this._sub_container = document.createElement( "a" );
        this._sub_container.classList.add( "mapray-logo" );
        this._sub_container.setAttribute( "href", "https://mapray.com" );
        this._sub_container.setAttribute( "target", "_blank" );
        this._sub_container.setAttribute( "aria-label", "mapray" );

        this._container.appendChild( this._sub_container );
    }


    /** @internal */
    protected override get _class_name(): string { return "LogoController"; }


    getLogoImage( option: { mini: boolean } ): Promise<HTMLImageElement>
    {
        const svg = option.mini ? LOGO_MINI as string : LOGO as string;
        const cached = LOGO_IMAGES.get( svg );
        if ( cached ) {
            return cached;
        }
        const promise = Dom.loadImage( Dom.convertSVGToDataURL( svg ) );
        LOGO_IMAGES.set( svg, promise );
        promise.catch( () => {
            // 失敗を残すと以後の撮影がすべて失敗するので、次の呼び出しで読み直させる
            if ( LOGO_IMAGES.get( svg ) === promise ) {
                LOGO_IMAGES.delete( svg );
            }
        });
        return promise;
    }
}



/** ロゴの SVG ごとの画像の読み込み。読み込み中も共有し、同時に撮影しても 1 回だけ読む */
const LOGO_IMAGES = new Map<string, Promise<HTMLImageElement>>();



namespace LogoController {



export interface Option extends ContainerController.Option {
}



} // namespace LogoController



export default LogoController;
