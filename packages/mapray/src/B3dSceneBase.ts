import EventEmitter from "./EventEmitter";
import type Mesh from "./Mesh";
import Ray from "./Ray";
import RenderStage from "./RenderStage";
import type Viewer from "./Viewer";
import type { Attributions } from "./Attribution";
import { MaprayError, LogCode, markOnce, type LogSource } from "./MaprayError";
import type B3dCollection from "./B3dCollection";


/**
 * 3D シーンの共通基底クラス
 *
 * {@link mapray.B3dScene} (B3D 形式) と {@link mapray.Tiles3DScene} (OGC 3D Tiles) の
 * 共通インターフェースと、両形式で同じ実装 (イベントの登録と可視性) を持つ。
 * どちらも {@link mapray.B3dCollection} が生成して表示する。
 *
 * アプリはこのクラスを派生しない。{@link mapray.B3dCollection.getIterator} が返す要素や
 * ピック結果 (`Viewer.B3dRayIntersection` の `b3d_scene`) の型として使う。
 */
abstract class B3dSceneBase {

    /**
     * シーンのイベント
     * @internal
     */
    protected readonly _event_emitter: B3dSceneBase.SceneEventEmitter;

    /**
     * 可視性フラグ
     * @internal
     */
    protected _visibility: boolean;

    /**
     * このシーンを持つコレクション
     * @internal
     */
    abstract readonly _owner: B3dCollection;


    /**
     * @internal
     */
    constructor()
    {
        this._event_emitter = new EventEmitter();
        this._visibility    = true;
    }


    /**
     * source を持たない問題に付ける source
     * @internal
     */
    protected abstract get _log_source(): LogSource;


    /**
     * 問題を {@link Viewer.addEventListenerForLog} へ出す。
     *
     * target が無い問題には、このシーンを target として付ける。
     * source が無い問題の source はフォーマットで決まる (glTF の内容の問題は、作った側が source を付けている)。
     * @internal
     */
    log( error: MaprayError ): void
    {
        this._owner.viewer.log( error.with( { target: error.target ?? this } ), this._log_source );
    }


    /**
     * 描画処理
     * @internal
     */
    abstract draw( stage: RenderStage ): void;


    /**
     * フレーム終了処理
     * @internal
     */
    abstract endFrame(): void;


    /**
     * リクエストの取り消しを試みる
     * @internal
     */
    abstract cancel(): void;


    /**
     * b3dtile デコーダの wasm モジュールの読み込み完了を通知
     *
     * {@link mapray.B3dCollection} が読み込み完了時に、その時点で持つシーンへ 1 回だけ呼ぶ
     * (完了後に生成したシーンは生成時にモジュールを受け取る)。3D Tiles のシーンは
     * このメソッドを持たない。
     * @internal
     */
    onLoadWasmModule?(): void;


    /**
     * 読み込み中のタイル数 ({@link mapray.Viewer.load_status} の集計に使う)
     * @internal
     */
    abstract getNumRequested(): number;


    /**
     * {@link getNumRequested} に数えない初期化 (メタデータ・最上位タイルの取得) の途中かを取得
     * @internal
     */
    isInitializing(): boolean
    {
        return false;
    }


    /**
     * 出典ダイアログに出す出典 (持たなければ `undefined`)
     * @internal
     */
    abstract getAttributions(): Attributions | undefined;


    /**
     * 出典欄に出す出典 (`show_attributions` で、シーンを表示している間だけ。無ければ `undefined`)
     * @internal
     */
    abstract getDisplayedAttributions(): Attributions | undefined;


    /**
     * シーンとレイの交点を探す
     *
     * 戻り値に含まれる feature ID のプロパティは形式ごとに異なる。b3dtile 形式は
     * 64bit ID を `feature_id: [lo, hi]` で、3D Tiles 形式は `tile_feature_id: number` を
     * `tile_content` と対で返す。
     *
     * @param ray  半直線を表すレイ (GOCS)
     * @param limit  制限距離 (ray.direction の長さを単位)
     * @return 交点の情報 交点が見つからない場合は null を返す
     *
     * @internal
     */
    abstract getRayIntersection( ray: Ray, limit: number ): object | null;


    /**
     * このシーンが属する pick カテゴリ
     *
     * {@link mapray.Viewer.pick} が返す `category` と、
     * {@link mapray.Viewer.setVisibility} で可視性を切り替える対象を決める。
     * b3dtile 形式は `B3D_SCENE`、3D Tiles 形式は `TILES_3D`。
     * @internal
     */
    abstract get pick_category(): Viewer.Category;


    /**
     * 可視性フラグを設定
     *
     * @param visibility  可視性フラグ
     *
     * @see {@link mapray.B3dSceneBase.visibility}
     */
    setVisibility( visibility: boolean ): void
    {
        this._visibility = visibility;
    }


    /**
     * 可視性フラグを取得
     *
     * @defaultValue true
     *
     * @see {@link mapray.B3dSceneBase.setVisibility}
     */
    get visibility(): boolean
    {
        return this._visibility;
    }


    /**
     * 表示詳細度のためのパラメータを設定
     *
     * 値が大きいほど粗いタイルで細分を打ち切り、表示の詳細度が低くなる (無次元)。
     * 既定値と下限は形式ごとに異なる (b3dtile 形式は 2 で下限なし、3D Tiles 形式は 1 で
     * {@link mapray.Tiles3DScene.MIN_LOD_FACTOR} 未満を丸める)。
     */
    abstract setLodFactor( lod_factor: number ): void;


    /**
     * 表示する出典（Attribution）の更新が必要な際に呼ばれるイベントリスナを登録する。
     *
     * 発火するのは出典情報を持つプロバイダの実装のみ（{@link mapray.Tiles3DScene}）。
     * b3dtile 形式では発火しない。
     * 文字列は HTML エスケープされずに渡される（`show_attributions` で出典表示欄に出力する際はプレーンテキストとして扱われる）。
     *
     * `event` が投げた例外は発火元へ返さず、{@link mapray.Viewer.addEventListenerForLog} へ `callback_error` として、シーンとイベントの組ごとに 1 回だけ出す。
     *
     * @param event  著作権文字列の配列を受け取るコールバック関数
     */
    addEventListenerForUpdateAttributions( event: ( attributions: string[] ) => void ): void
    {
        this._event_emitter.on( "updateAttributions", e => {
            try { event( e.attributions ); }
            catch ( error ) { this._logListenerError( "updateAttributions", error ); }
        } );
    }


    /**
     * メッシュが読み込まれた際に呼ばれるイベントを登録
     *
     * `event` が投げた例外は発火元へ返さず、{@link mapray.Viewer.addEventListenerForLog} へ `callback_error` として、シーンとイベントの組ごとに 1 回だけ出す。
     *
     * @param event  メッシュ配列と任意のメタデータを受け取る関数
     */
    addEventListenerForMeshLoaded( event: ( meshes: B3dSceneBase.SceneMesh[], metadata?: object ) => void ): void
    {
        this._event_emitter.on( "meshLoaded", e => {
            try { event( e.meshes, e.metadata ); }
            catch ( error ) { this._logListenerError( "meshLoaded", error ); }
        } );
    }


    /**
     * メッシュが削除された際に呼ばれるイベントを登録
     *
     * `event` が投げた例外は発火元へ返さず、{@link mapray.Viewer.addEventListenerForLog} へ `callback_error` として、シーンとイベントの組ごとに 1 回だけ出す。
     *
     * @param event  削除されたメッシュ配列を受け取る関数
     */
    addEventListenerForMeshUnloaded( event: ( meshes: B3dSceneBase.SceneMesh[] ) => void ): void
    {
        this._event_emitter.on( "meshUnloaded", e => {
            try { event( e.meshes ); }
            catch ( error ) { this._logListenerError( "meshUnloaded", error ); }
        } );
    }


    /**
     * アプリのリスナーが投げた例外を、シーンとイベントの組ごとに 1 回だけログに出す
     *
     * 例外を発火元へ返すと、メッシュの登録・解放やシーンの取り外しが途中で止まり、残りのリスナーも呼ばれない。
     */
    private _logListenerError( event_name: string, error: unknown ): void
    {
        if ( markOnce( this, event_name ) ) {
            this.log( new MaprayError( LogCode.CALLBACK_ERROR,
                "a " + event_name + " listener threw an exception: " + MaprayError.stringOf( error ) + "; the other listeners are still called",
                { feature: event_name } ) );
        }
    }


}



namespace B3dSceneBase {



/**
 * メッシュイベントが渡すメッシュ
 *
 * 内部構造は公開しない。イベントで扱えるのは読み込み・解放の発生と規模だけ。
 */
export interface SceneMesh {

    /** 頂点数 */
    readonly num_vertices: number;

}



/**
 * 両形式に共通のシーンのイベント
 * @internal
 */
export type SceneEventMap = {
    "updateAttributions": { attributions: string[] },
    "meshLoaded":         { meshes: Mesh[], metadata?: object },
    "meshUnloaded":       { meshes: Mesh[] }
};


/**
 * シーンのイベントエミッタ型
 * @internal
 */
export type SceneEventEmitter = EventEmitter<SceneEventMap>;



} // namespace B3dSceneBase



export default B3dSceneBase;
