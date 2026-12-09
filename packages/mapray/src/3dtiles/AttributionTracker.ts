import { Attribution, Attributions } from "../Attribution";
import type TileTree from "./TileTree";
import type Tiles3DNode from "./Tiles3DNode";
import type Tiles3DScene from "./Tiles3DScene";


/**
 * 描画中のタイルの出典を集計し、変わったフレームで updateAttributions を発火する。
 * 出典欄とダイアログには {@link getAttributions} で渡す (出典欄への書き込みは AttributionController が行う)。
 * @internal
 */
class AttributionTracker {

    private _scene: AttributionTracker.Scene;

    private _tiles: AttributionTracker.Tiles;

    private _event_emitter: Tiles3DScene.SceneEventEmitter;

    private _prev_frame_attribution_map: Map<string, number>;

    private _cache: { root: readonly Attribution[], raw: string[], attributions: Attributions | undefined } | undefined;


    /**
     * @param scene  可視性を読むシーン
     * @param tiles  描画中のノードと tileset 全体の出典
     * @param event_emitter  updateAttributions の発火先
     */
    constructor( scene: AttributionTracker.Scene, tiles: AttributionTracker.Tiles,
                 event_emitter: Tiles3DScene.SceneEventEmitter )
    {
        this._scene = scene;
        this._tiles = tiles;
        this._event_emitter = event_emitter;
        this._prev_frame_attribution_map = new Map();
        this._cache = undefined;
    }


    /**
     * 描画中のタイルの出典を前のフレームと比べ、変わっていれば updateAttributions を発火する
     */
    update(): void
    {
        if ( this._event_emitter.count( "updateAttributions" ) === 0 ) {
            return;
        }

        if ( !this._scene.isDisplayed() ) {
            // 非表示の場合に前のフレームでAttributionが設定されていたら空の配列を設定する
            if ( this._prev_frame_attribution_map.size !== 0 ) {
                this._prev_frame_attribution_map.clear();
                this._event_emitter.emit( "updateAttributions", { attributions: [] } );
            }

            return;
        }

        const nodes = this._getDrawnNodes();
        const attributions = _isDrawing( nodes )
            ? [ ...this._tiles.root_attributions.map( attribution => attribution.display ), ..._collectTileAttributions( nodes ) ]
            : [];

        const attribution_map = _countStrings( attributions );

        // 件数の比較だけでは、前のフレームにあって今は無い出典を見落とす
        const prev_map = this._prev_frame_attribution_map;
        const is_update = attribution_map.size !== prev_map.size ||
            [ ...attribution_map ].some( ( [ attribution, count ] ) => prev_map.get( attribution ) !== count );

        this._prev_frame_attribution_map = attribution_map;

        if ( !is_update ) {
            return;
        }

        this._event_emitter.emit( "updateAttributions", { attributions: attributions } );
    }


    /**
     * 描画中のタイルの出典。表示していないか、タイルを描いていないか、出典が無ければ undefined
     *
     * プロバイダの出典を先に並べ、タイルの出典 (glTF の asset.copyright を `;` で分け、前後の空白を除いたもの) は
     * 描いているタイルに多く出てくる順 (同数は初出順) に続ける。
     */
    getAttributions(): Attributions | undefined
    {
        if ( !this._scene.isDisplayed() ) {
            return undefined;
        }
        const nodes = this._getDrawnNodes();
        if ( !_isDrawing( nodes ) ) {
            return undefined;
        }

        // 出典欄は毎フレーム呼ぶので、描いているタイルの出典が前と同じなら、分割や並べ替えをせずに同じものを返す
        const root = this._tiles.root_attributions;
        const raw = _collectTileAttributions( nodes );
        const cache = this._cache;
        if ( cache && cache.root === root && cache.raw.length === raw.length && cache.raw.every( ( text, i ) => text === raw[i] ) ) {
            return cache.attributions;
        }

        const split: string[] = [];
        for ( const text of raw ) {
            for ( const part of text.split( ";" ) ) {
                const trimmed = part.trim();
                if ( trimmed.length !== 0 ) {
                    split.push( trimmed );
                }
            }
        }
        const tile_texts = [ ..._countStrings( split ) ].sort( ( a, b ) => b[1] - a[1] ).map( ( [ text ] ) => text );

        const attributions = new Attributions();
        for ( const attribution of root ) {
            attributions.add( attribution );
        }
        for ( const text of tile_texts ) {
            attributions.add( new Attribution( text ) );
        }
        const result = attributions.length !== 0 ? attributions : undefined;
        this._cache = { root, raw, attributions: result };
        return result;
    }


    /**
     * 描画中のノード。届いていない子の箱を埋める親も、その親の絵を出しているので含める
     */
    private _getDrawnNodes(): Tiles3DNode[]
    {
        const post_render_nodes = this._tiles.getPostRenderNodes();
        if ( post_render_nodes.length === 0 ) {
            return this._tiles.getRenderNodes();
        }
        return [ ...new Set( [ ...this._tiles.getRenderNodes(), ...post_render_nodes ] ) ];
    }

}



namespace AttributionTracker {


/** 出典の集計がシーンから読むもの。実装は Tiles3DScene */
export interface Scene {

    /** シーンを描く状態か (シーンの可視性と viewer の 3D Tiles 表示) */
    isDisplayed(): boolean;

}


/** 描画中のノードと tileset 全体の出典。実装は TileTree */
export type Tiles = Pick<TileTree, "getRenderNodes" | "getPostRenderNodes" | "root_attributions">;


} // namespace AttributionTracker


/** 出典の文字を持たないタイルでも、提供元のデータを描いている間はプロバイダの出典が要る */
function _isDrawing( nodes: readonly Tiles3DNode[] ): boolean
{
    return nodes.some( node => node.contents.length > 0 );
}


/** 描画中のタイルの出典の文字列 (重複あり) */
function _collectTileAttributions( nodes: readonly Tiles3DNode[] ): string[]
{
    const attributions: string[] = [];
    for ( const node of nodes ) {
        for ( const content of node.contents ) {
            if ( content.attribution.length !== 0 ) {
                attributions.push( content.attribution );
            }
        }
    }
    return attributions;
}


/** 文字列ごとの出現数 (Map の順は初出順) */
function _countStrings( strings: string[] ): Map<string, number>
{
    const counts = new Map<string, number>();
    for ( const s of strings ) {
        counts.set( s, ( counts.get( s ) ?? 0 ) + 1 );
    }
    return counts;
}



export default AttributionTracker;
