import CredentialMode from "../CredentialMode";
import { cfa_assert } from "./assertion";


const ABSOLUTE_URL_PATTERN = new RegExp("^([a-zA-Z0-9+-.]+):(.*)$");


/**
 * Utility for DOM
 * @internal
 */
namespace Dom {


    /**
     * キャンバスコンテキストを生成します。
     * @param width 幅
     * @param height 高さ
     * @param options キャンバスコンテキスト作成オプション
     */
    export function createCanvasContext( width: number, height: number, options?: CanvasRenderingContext2DSettings & Dom.CanvasOption ): CanvasRenderingContext2D
    {
        const canvas = document.createElement( "canvas" );
        const pixel_ratio = options?.pixel_ratio ?? 1;
        canvas.width  = width  * pixel_ratio;
        canvas.height = height * pixel_ratio;
        const context = canvas.getContext( "2d", options );
        if ( !context ) {
            throw new Error("Cannot get context of canvas");
        }
        if ( pixel_ratio !== 1 ) {
            context.scale( pixel_ratio, pixel_ratio );
        }
        return context;
    }



    /**
     * キャンバスコンテキストを生成します。
     * @param image 画像
     */
    export function createCanvasContextFromImage( image: HTMLImageElement, options?: CanvasRenderingContext2DSettings & Dom.CanvasOption ): CanvasRenderingContext2D
    {
        const context = Dom.createCanvasContext( image.width, image.height, options );
        context.drawImage( image, 0, 0 );
        return context;
    }



    /**
     * キャンバスのピクセル情報を保持した、2Dコンテキストを生成します。
     * @param canvas
     */
    export function copyTo2dCanvasContext( canvas: HTMLCanvasElement, dst_ctx?: CanvasRenderingContext2D, options?: CanvasRenderingContext2DSettings ): CanvasRenderingContext2D
    {
        const dst = dst_ctx ? dst_ctx.canvas : document.createElement( "canvas" );
        if ( dst.width !== canvas.width ) {
            dst.width = canvas.width;
        }
        if ( dst.height !== canvas.height ) {
            dst.height = canvas.height;
        }
        const context = dst_ctx ?? dst.getContext( "2d", options );
        if ( !context ) {
            throw new Error("Cannot get context of canvas");
        }
        context.drawImage( canvas, 0, 0 );
        return context;
    }



    /**
     * キャンバスの内容を保持する画像データを Blob として返却します。
     */
    export async function convertCanvasToBlob( canvas: HTMLCanvasElement, mimeType: string ): Promise<Blob>
    {
        const blob = await new Promise<Blob | null>( resolve => {
                canvas.toBlob( resolve, mimeType );
        });
        if ( !blob ) {
            throw new Error("failed to capture image");
        }
        return blob;
    }



    /**
     * 画像を読み込みます。
     * @param src
     * @Param options
     */
    export async function loadImage( src: string | Blob, options: Dom.ImageLoadOption={} ): Promise<HTMLImageElement>
    {
        return await new Promise( (resolve, reject) => {
                const object_url = src instanceof Blob ? URL.createObjectURL( src ) : undefined;
                const revoke = () => { if ( object_url ) URL.revokeObjectURL( object_url ); };
                const image = new Image();
                image.onload  = event => { revoke(); resolve( image ); };
                image.onerror = event => { revoke(); reject( new Error("Failed to load image") ); };
                image.crossOrigin = options.crossOrigin ?? (
                    options.credentials === CredentialMode.INCLUDE ? "use-credentials" : "anonymous"
                );
                image.src = object_url ?? src as string;
        } );
    }


    /**
     * 画像が読み込まれるまで待ちます。
     * @param image
     */
    export async function waitForLoad( image: HTMLImageElement ): Promise<HTMLImageElement>
    {
        if ( !image.src ) throw new Error( "src was not set" );
        if ( image.complete ) return image;

        return await new Promise( (resolve, reject) => {
                const prevOnLoad: (((event: Event) => void) | null)  = image.onload;
                const prevOnError = image.onerror;
                image.onload = event => {
                    if ( typeof prevOnLoad === "function" ) prevOnLoad( event );
                    resolve( image );
                };
                image.onerror = event => {
                    if ( prevOnError ) prevOnError( event );
                    reject( new Error("Failed to load image") );
                };
        } );
    }


    export function convertSVGToDataURL( src: string ): string {
        return "data:image/svg+xml;charset=utf-8," + encodeURIComponent( src );
    }


    /**
     * 各種画像データを Base64 へ変換します。
     * @param src 変換元データ
     */
    export function toBase64String( src: HTMLImageElement | HTMLCanvasElement ): string {
        return (
            src instanceof HTMLImageElement ? convertImageToBase64String( src ) :
            convertCanvasToBase64String( src )
        );
    }


    /**
     * 画像の内容を Base64 へ変換します。
     * @param image 画像
     */
    export function convertImageToBase64String( image: HTMLImageElement ): string {
        const w = image.naturalWidth;
        const h = image.naturalHeight;
        const ctx = createCanvasContext( w, h );
        ctx.drawImage( image, 0, 0, w, h );
        return ctx.canvas.toDataURL();
    }


    /**
     * キャンバスの内容を Base64 へ変換します。
     * @param canvas キャンバス
     */
    export function convertCanvasToBase64String( canvas: HTMLCanvasElement ): string
    {
        return canvas.toDataURL();
    }


    /**
     * {@link resolveUrl} が絶対 url としてそのまま返す url か
     */
    export function isAbsoluteUrl( url: string ): boolean
    {
        return ABSOLUTE_URL_PATTERN.test( url );
    }


    /**
     * 相対URLであり、ベースURL配下をでるかを判別します
     *
     * URL パーサはタブと改行をどこにあっても消し、`%2e` を `.` として読むので、`.<TAB>.` や `%2e%2e` も
     * `..` と同じ (基底 url の外へ出る) として扱う。
     */
    export function isSafeRelativeUrl( url: string ): boolean
    {
        const cleaned = url.replace( /[\t\n\r]/g, "" ).replace( /%2e/gi, "." );
        return !ABSOLUTE_URL_PATTERN.test( cleaned ) && cleaned.indexOf( ".." ) === -1 && cleaned[0] !== "/";
    }


    /**
     * 相対URL、絶対URLを解決します。
     * `url` が絶対URLの場合はそのまま返却し、 `url` が相対URLの場合は baseUrl からの相対URLとして絶対URLを返します。
     * @param baseUrl ベースとなるurl（末尾がスラッシュでなければならない）
     * @param url     baseUrlからの相対url か 絶対url
     */
    export function resolveUrl( baseUrl: string, url: string ): string
    {
        if ( ABSOLUTE_URL_PATTERN.test( url ) ) {
            // url がデータ url または絶対 url のときは
            // そのまま url をリクエスト
            return url;
        }
        else if ( url[0] === "/" ) {
            const m = ABSOLUTE_URL_PATTERN.exec( baseUrl );
            cfa_assert( m );
            if ( url[1] === "/" ) { // Protocol Relative
                return m[1] + ":" + url;
            }
            else { // Host Relative
                const index = m[2].indexOf( "/", 2 );
                cfa_assert( index !== -1 );
                return m[1] + ":" + m[2].slice( 0, index ) + url;
            }
        }
        else {
            // それ以外のときは url を相対 url と解釈し
            // 基底 url と結合した url をリクエスト
            return baseUrl + url;
        }
    }


    /**
     * URLから、相対パス解決時にベースとなるURLを抽出します。
     * クエリーパラメータやハッシュ部分を取り除きます。
     */
    export function getBaseUrl( url: string ): string
    {
        let base_end = url.length;
        let idx = url.indexOf( "?" );
        if ( idx !== -1 && idx < base_end ) base_end = idx;
        idx = url.indexOf( "#" );
        if ( idx !== -1 && idx < base_end ) base_end = idx;
        idx = url.lastIndexOf( "/", base_end );
        if ( idx === -1 ) throw new Error( "invalid url" );
        return url.substr( 0, idx + 1 );
    }


    export const SYSTEM_FONT_FAMILY = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif, 'Apple Color Emoji', 'Segoe UI Emoji', 'Segoe UI Symbol'";


    /** font の文字列を canvas が受け付けるかを確かめるための context */
    let font_check_context: CanvasRenderingContext2D | undefined;


    /**
     * font の文字列を canvas が受け付けるか
     *
     * canvas は受け付けない font の代入を無視するので、番兵の font を入れてから `font` を代入して判定する。
     */
    export function isFontAccepted( font: string ): boolean
    {
        const context = font_check_context ??= Dom.createCanvasContext( 1, 1 );
        context.font = "1px mapray-font-sentinel";  // 正しい font の直列化と重ならない番兵。代入後の読み戻しがこれのままなら、canvas は代入を無視した
        const sentinel = context.font;
        context.font = font;
        return context.font !== sentinel;
    }


    export interface ImageLoadOption {
        crossOrigin?: "anonymous" | "use-credentials";
        credentials?: CredentialMode;
    }

}


namespace Dom {


export interface CanvasOption {
    pixel_ratio?: number;
}


}


export default Dom;
