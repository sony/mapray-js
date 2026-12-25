import * as Tiles3DTypes from "./Tiles3DTypes";
import { Enum, type EnumType } from "../util/type";
import type { Attribution } from "../Attribution";


/**
 * 3D Tiles データプロバイダ
 *
 * レンダラーに 3D Tiles データを与えるためのクラス。
 * コンストラクタの引数によって実際の処理が決定される。
 * 独自の 3D Tiles プロバイダを作成する際は、通常このクラスを直接継承するのではなく {@link Tiles3DProvider.Hook} を用いる方法で行う。
 *
 * @see {@link mapray.StandardTiles3DProvider}
 */
class Tiles3DProvider {

    private _hook: Tiles3DProvider.Hook;

    private _options: Tiles3DProvider.Option;


    /**
     * 引数により与えるフックにより、このプロバイダの動作（初期化処理や読み込み処理）が決定する。
     *
     * @param hook  3D Tiles プロバイダの動作を決定するフック
     * @param options  プロバイダオプション
     */
    constructor( hook: Tiles3DProvider.Hook, options?: Tiles3DProvider.Option ) {
        this._hook = hook;
        // 呼び出し側のオブジェクトへ既定値を書き込まない
        this._options = Object.freeze( { relative_content_path: true, ...options } );
    }


    /**
     * タイルプロバイダを初期化しルートタイルをリクエストする。
     *
     * - 初期化またはリクエストに失敗した場合は reject する。エラーメッセージは {@link Viewer.addEventListenerForLog} のログに記録される。
     * - `options.signal` により中断された場合、およびリクエストに対応するデータが存在しない場合は `null` を返す。
     *
     * @param options  リクエストオプション (AbortSignal など)
     * @returns       ルートタイルの情報 (中断された場合、または対応するデータが存在しない場合は `null`)
     */
    init( options?: Tiles3DProvider.RequestOption ): Promise<Tiles3DProvider.RootInfo | null>
    {
        return this._hook.init( options );
    }


    /**
     * 3D Tiles コンテンツをリクエストする。
     *
     * - リクエストに失敗した場合は reject する。エラーメッセージは {@link Viewer.addEventListenerForLog} のログに記録される。
     * - `options.signal` により中断された場合、およびリクエストに対応するデータが存在しない場合は `null` を返す。
     *
     * @param content_uri  タイルが持つコンテンツ URI
     * @param type  リクエストするコンテンツの種別
     * @param options  リクエストオプション (AbortSignal など)
     * @returns           `type` が `"JSON"` の場合は tileset JSON、`"ARRAYBUFFER"` の場合は ArrayBuffer (中断された場合、または対応するデータが存在しない場合は `null`)
     */
    requestContent( content_uri: string, type: Tiles3DProvider.ContentType, options?: Tiles3DProvider.RequestOption ): Promise<Tiles3DProvider.TileJson | ArrayBuffer | null>
    {
        return this._hook.requestContent( content_uri, type, options );
    }

    /**
     * このプロバイダのオプション
     */
    get options(): Readonly<Tiles3DProvider.Option>
    {
        return this._options;
    }

}


namespace Tiles3DProvider {



/**
 * リクエストするコンテンツのタイプ
 */
export const ContentType = Enum({

    /** tileset JSON (外部タイルセット) */
    JSON: "JSON",

    /** バイナリのコンテンツ (glb / b3dm など) */
    ARRAYBUFFER: "ARRAYBUFFER",
});

/** @hidden */
export type ContentType = EnumType<typeof ContentType>;



/**
 * tileset.json の内容
 *
 * 3D Tiles の tileset JSON (外部タイルセットを含む) を表す。
 */
export type TileJson = Tiles3DTypes.TileJson;



/**
 * プロバイダリクエストのオプション
 *
 * 省略時はキャンセルできない。
 */
export interface RequestOption {
    /** 中断信号（可能であれば処理を中断する） */
    signal?: AbortSignal;
}



/**
 * 3D Tiles プロバイダフック
 *
 * 独自の 3D Tiles プロバイダを作成する際に実装するインターフェース。
 *
 * @see {@link Tiles3DProvider}
 */
export interface Hook {

    /**
     * タイルプロバイダを初期化しルートタイルをリクエストする。
     *
     * - 初期化またはリクエストに失敗した場合は reject する。エラーメッセージは {@link Viewer.addEventListenerForLog} のログに記録される。
     * - `options.signal` により中断された場合、およびリクエストに対応するデータが存在しない場合は `null` を返す。
     *
     * @param options  リクエストオプション (AbortSignal など)
     * @returns       ルートタイルの情報 (中断された場合、または対応するデータが存在しない場合は `null`)
     */
    init( options?: RequestOption ): Promise<RootInfo | null>;


    /**
     * 3D Tiles コンテンツをリクエストする。
     *
     * - リクエストに失敗した場合は reject する。エラーメッセージは {@link Viewer.addEventListenerForLog} のログに記録される。
     * - `options.signal` により中断された場合、およびリクエストに対応するデータが存在しない場合は `null` を返す。
     *
     * @param content_uri  タイルが持つコンテンツ URI
     * @param type  リクエストするコンテンツの種別
     * @param options  リクエストオプション (AbortSignal など)
     * @returns           `type` が `"JSON"` の場合は tileset JSON、`"ARRAYBUFFER"` の場合は ArrayBuffer (中断された場合、または対応するデータが存在しない場合は `null`)
     */
    requestContent( content_uri: string, type: Tiles3DProvider.ContentType, options?: RequestOption ): Promise<Tiles3DProvider.TileJson | ArrayBuffer | null>;

}



export interface Option {

    /**
     * タイルに設定されているパスが相対パスか？
     *
     * 未設定の場合は true が設定される。
     * false の場合はルートからのパスとして解釈される。
     */
    relative_content_path?: boolean;
}



/**
 * ルートタイルの情報
 */
export interface RootInfo {
    /** ルートタイルの JSON (tileset.json の内容) */
    tile_json: TileJson;

    /**
     * 出典 (データセットの提供元など)。無ければ空配列
     *
     * 文字列は `{ display: 文字列 }` と同じ。ロゴを画面に出すときは {@link mapray.Attribution.Json.logo_display} を指定する。
     */
    attributions: ( string | Attribution.Json )[];
}


/**
 * mapray cloud のデータセット情報
 */
export interface CloudInfo {

    /** tileset の URL */
    url: string;

    /** 出典。要素の形は使う側で確かめる */
    attributions: unknown[];
}


/**
 * mapray cloud のデータセット情報か。
 *
 * 文字列の `url` と配列の `attributions` を持つ JSON をデータセット情報と判定する。
 *
 * @param json  判定する JSON
 */
export function isCloudInfo( json: object ): json is CloudInfo
{
    return "url" in json && typeof json.url === "string" && "attributions" in json && Array.isArray( json.attributions );
}


} // namespace Tiles3DProvider



export default Tiles3DProvider;
