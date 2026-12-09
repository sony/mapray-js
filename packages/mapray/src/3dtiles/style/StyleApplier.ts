import type GLEnv from "../../GLEnv";
import Texture from "../../Texture";
import SamplerState from "../../gpu/SamplerState";
import Tiles3DStyle from "./Tiles3DStyle";
import { isStyleVector } from "./Tiles3DStyleExpression";
import { buildStyleTexelData, featureStyleTexel, isTranslucentAlpha, styleTexLayout, StyleTexelErrorKind } from "./StyleTexture";
import type Tiles3DNodeContent from "../Tiles3DNodeContent";
import type Tiles3DScene from "../Tiles3DScene";
import type { Tiles3DLoadContext } from "../Tiles3DLoadContext";
import { MaprayError, LogCode, logOnce, markOnce, forgetOnce } from "../../MaprayError";


/**
 * 1 フレームに style テクスチャの再評価へ使ってよい時間 (ms)。
 *
 * setStyle は表示中の全タイルの版を一度に古くするので、予算なしでは次フレームで
 * 全タイル分の評価 + アップロードを一括で払う。予算を超えた分は旧版のまま描いて
 * 次フレームへ持ち越す (進行保証のため 1 フレーム最低 1 タイルは進む)。
 * MeshLoader の GPU 転送予算 (UPLOAD_BUDGET_MS) と同じ桁に合わせている。
 */
const STYLE_REBUILD_BUDGET_MS = 3;

/** 評価の失敗の種類の全部。警告はスタイルごと・種類ごとに 1 回なので、setStyle で種類ごとに忘れる */
const STYLE_TEXEL_ERROR_KINDS = Object.keys( {
    evaluation: true,
    color:      true,
} satisfies Record<StyleTexelErrorKind, true> ) as StyleTexelErrorKind[];


/**
 * シーンのスタイル (OGC 3D Tiles Style、合成方法、feature-state) を持ち、タイルごとの style テクスチャを生成・更新・解放する。
 * style テクスチャはタイルのメッシュデータに付くが、生成と作り直しの判断はここだけが行う。
 * @internal
 */
class StyleApplier {

    private _scene: StyleApplier.Scene;

    private _glenv: GLEnv;

    // OGC 3D Tiles Style (feature 単位の塗り分け)。null で解除。
    private _style?: Tiles3DStyle;

    // Tiles3DScene を実行時に import すると循環するので値は文字列で書く
    private _style_color_blend: Tiles3DScene.StyleColorBlendMode = "highlight";

    private _style_color_blend_amount: number = 0.5;

    // setStyle 毎に増やし、各 tile の style_texture を遅延再生成するための版番号。
    private _style_version: number = 0;

    private _revision: number = 0;

    private _style_rebuild_frame: number = -1;

    private _style_rebuild_start: number = 0;

    // テスト用。未設定なら MAX_TEXTURE_SIZE。少数 feature でも 2D 折返しを実 GPU で検証する。
    private _style_tex_max_size?: number;

    // feature-state (hover/select 等)。content 単位で feature_id → 状態を持つ。
    // 式の `${state.NAME}` から参照され、setFeatureState で該当テクセルのみ部分更新する。
    private _feature_states: Map<Tiles3DNodeContent, Map<number, Tiles3DStyle.State>> = new Map();


    /**
     * @param scene  フレーム番号と失敗の通知先
     * @param glenv  style テクスチャを作る GL 環境
     */
    constructor( scene: StyleApplier.Scene, glenv: GLEnv )
    {
        this._scene = scene;
        this._glenv = glenv;
    }


    /**
     * スタイルの差し替えと feature-state の書き換えのたびに増える番号。
     * 予算で後から作り直すテクスチャの変化は含まないので、それはタイルの `style_texture_version` で見る。
     */
    get revision(): number
    {
        return this._revision;
    }


    /** 現在のスタイル (未設定なら undefined) */
    get style(): Tiles3DStyle | undefined
    {
        return this._style;
    }


    /** スタイルを差し替え、全タイルの style テクスチャを古くする (`null` で解除) */
    setStyle( style: Tiles3DStyle | Tiles3DStyle.StyleJson | null ): void
    {
        if ( style == null ) {
            this._style = undefined;
        }
        else if ( style instanceof Tiles3DStyle ) {
            this._style = style;
        }
        else {
            this._style = Tiles3DStyle.fromJson( style );
        }
        ++this._style_version;
        ++this._revision;
        for ( const kind of STYLE_TEXEL_ERROR_KINDS ) {
            forgetOnce( this, kind );
        }
    }


    /** スタイルの色と元の色の合成方法 */
    get style_color_blend_mode(): Tiles3DScene.StyleColorBlendMode
    {
        return this._style_color_blend;
    }


    /** @param mode - 合成方法 (検査済みの値) */
    setStyleColorBlendMode( mode: Tiles3DScene.StyleColorBlendMode ): void
    {
        this._style_color_blend = mode;
    }


    /** MIX で混ぜる割合 (値域 [0, 1]) */
    get style_color_blend_amount(): number
    {
        return this._style_color_blend_amount;
    }


    /** @param amount - 混ぜる割合。[0, 1] にクランプし、有限でない値は無視する */
    setStyleColorBlendAmount( amount: number ): void
    {
        if ( !Number.isFinite( amount ) ) {
            return;
        }
        this._style_color_blend_amount = Math.max( 0, Math.min( 1, amount ) );
    }


    /** tile にスタイルを掛けるか */
    isStyled( tile: Tiles3DNodeContent.TileMeshData ): boolean
    {
        return !!this._style && _isStyleTarget( tile );
    }


    /**
     * 描画中の style テクスチャで feature が隠れているか (alpha 0 はシェーダが discard する)。
     * スタイルを掛けないタイルと、テクスチャをまだ作っていないタイルは隠れていないとみなす。
     */
    isFeatureHidden( tile: Tiles3DNodeContent.TileMeshData, feature_id: number ): boolean
    {
        const data = tile.style_texel_data;
        return this.isStyled( tile ) && data !== undefined && data[feature_id * 4 + 3] === 0;
    }


    /**
     * content の feature の state を既存値へマージし (`null` で解除)、該当テクセルだけを書き換える。
     */
    setFeatureState( content: Tiles3DNodeContent, feature_id: number, state: Tiles3DStyle.State | null ): void
    {
        let per = this._feature_states.get( content );
        if ( state == null ) {
            per?.delete( feature_id );
            if ( per && per.size === 0 ) {
                this._feature_states.delete( content );
            }
        }
        else {
            if ( !per ) {
                per = new Map();
                this._feature_states.set( content, per );
            }
            per.set( feature_id, { ...per.get( feature_id ), ...state } );
        }
        this._updateFeatureTexel( content, feature_id );
    }


    /**
     * ノードキャッシュから外された content の feature-state を捨てる。content を鍵に持つので、残すと content とデコード済みの属性行が GC されない。アンロードだけなら同じ content が戻るので呼ばない。
     */
    pruneFeatureStates( content: Tiles3DNodeContent ): void
    {
        this._feature_states.delete( content );
    }


    /** すべての feature-state を解除し、該当 content の style テクスチャを次の描画で作り直させる */
    clearFeatureStates(): void
    {
        const contents = [ ...this._feature_states.keys() ];
        this._feature_states.clear();
        ++this._revision;
        // state を外した色に戻すため、該当 content のテクスチャを次回描画で作り直させる。
        for ( const content of contents ) {
            for ( const mesh of content.getLoadedMeshData() ) {
                mesh.style_texture_version = undefined;
            }
        }
    }


    /**
     * シーン破棄から呼び出される。content をキーに持つので、消さないと木ごと GC できない
     */
    cancel(): void
    {
        this._feature_states.clear();
    }


    /**
     * tile の feature style テクスチャを (必要なら生成して) 返す。
     * style 未設定、または feature 数が上限を超えてスタイルを掛けないタイルなら undefined。
     * feature を持たないタイルは、属性の無い feature 0 だけのテクスチャ (1x1) になる。
     */
    ensureStyleTexture( tile: Tiles3DNodeContent.TileMeshData ): Texture | undefined
    {
        if ( !this._style || !_isStyleTarget( tile ) ) {
            return undefined;
        }
        if ( tile.style_texture && tile.style_texture_version === this._style_version ) {
            return tile.style_texture;
        }
        // 版が古い / 未生成なら作り直す。
        if ( tile.style_texture ) {
            // 既存タイルの再評価は予算で分散する。未生成タイルは遅らせると別タイルのテクスチャが束縛されたまま描かれる。
            if ( !this._takeStyleRebuildBudget() ) {
                return tile.style_texture;
            }
            tile.style_texture.dispose();
            tile.style_texture = undefined;
        }

        // feature 数が最大テクスチャ幅を超える巨大タイルでも壊れないよう、
        // 幅 min(count, MAX_TEXTURE_SIZE) で 2D に折り返す (シェーダと配置一致)。
        const max_size = this._styleTextureMaxSize();
        // 暗黙の feature には ID が無いので、feature-state も引かない
        const states = tile.content && tile.feature_ids ? this._feature_states.get( tile.content ) : undefined;
        const get_state = states ? ( fid: number ) => states.get( fid ) : undefined;
        // 評価の例外は feature ごとに既定値へ置き換わり、ここへは投げられない。
        const build = buildStyleTexelData(
            tile.feature_count ?? 1, tile.get_feature_properties ?? _noFeatureProperties, this._style, max_size, get_state,
            ( kind, detail ) => this._warnStyleTexelError( kind, detail ) );
        const { data, layout } = build;
        if ( layout.dropped > 0 ) {
            // 壊れたタイルが多数あってもログは 1 度だけ (feature 数上限と同じ理由)
            logOnce( this, new MaprayError( LogCode.EXCEEDED_LIMIT,
                `3D Tiles feature-style: ${layout.dropped} features exceed ` +
                `max texture area (${max_size}x${max_size}); those are left unstyled.`,
                { feature: "feature_style_texture" } ), e => this._scene.log( e ) );
        }

        // canvas 経由だと premultiplied 往復で alpha<1 の RGB が量子化し、部分更新と色が食い違う。
        // flip_y 既定 true だと 2D 折返しの行が反転し feature_id → texel がずれる。
        const pixels = {
            data:   new Uint8Array( data.buffer, data.byteOffset, data.byteLength ),
            width:  layout.width,
            height: layout.height,
        };
        const texture = new Texture( this._glenv, pixels, {
            sampler: SamplerState.NEAREST_CLAMP,
            flip_y:  false,
        } );
        tile.style_texture = texture;
        tile.style_texel_data = data;
        tile.style_texture_version = this._style_version;
        tile.style_has_translucent = build.has_translucent;
        return texture;
    }


    releaseStyleTexture( tile: Tiles3DNodeContent.TileMeshData ): void
    {
        tile.style_texture?.dispose();
        tile.style_texture = undefined;
        tile.style_texel_data = undefined;
        tile.style_texture_version = undefined;
        tile.style_has_translucent = undefined;
    }


    /**
     * feature 単位の評価の失敗を警告する。失敗した feature は呼び出し前に既定値で塗られている。
     *
     * 警告は style 1 つにつき種類ごとに 1 回だけ出す。評価は feature 数 × タイル数だけ走るので、
     * 毎回警告するとログが警告で埋まる。
     */
    private _warnStyleTexelError( kind: StyleTexelErrorKind, detail: unknown ): void
    {
        if ( !markOnce( this, kind ) ) {
            return;
        }
        const reason = kind === "evaluation"
            ? `evaluation failed (${String( detail )}); the failed property uses its default. If show failed, the other properties are not evaluated and the feature is shown in white (show: shown, color: white)`
            : `color did not evaluate to a color (${_describeStyleValue( detail )}); those features use the default color (white) and keep the result of show`;
        this._scene.log( new MaprayError( LogCode.INVALID_VALUE,
            `3D Tiles feature style ${reason}. Further failures of this kind are not reported for this style.`,
            { feature: "feature style " + kind } ) );
    }


    private _styleTextureMaxSize(): number
    {
        return this._style_tex_max_size ?? this._glenv.device.limits.max_texture_dimension_2d;
    }


    /** setFeatureState 用: content の各メッシュで feature_id のテクセルだけを書き換える。 */
    private _updateFeatureTexel( content: Tiles3DNodeContent, feature_id: number ): void
    {
        if ( !this._style ) {
            return;
        }
        const max_size = this._styleTextureMaxSize();
        const state = this._feature_states.get( content )?.get( feature_id );
        for ( const mesh of content.getLoadedMeshData() ) {
            if ( !mesh.style_texture || !mesh.feature_count || !mesh.get_feature_properties ) {
                continue;
            }
            // 上限を超えた feature はテクスチャに載っていない
            const { width, usable_count } = styleTexLayout( mesh.feature_count, max_size );
            if ( feature_id >= usable_count ) {
                continue;
            }
            // 版が古いテクスチャは次の ensureStyleTexture で state 込みで全体再生成される。
            if ( mesh.style_texture_version !== this._style_version ) {
                continue;
            }
            // 評価の例外は既定値に置き換わるので、setFeatureState を呼んだアプリの hover ハンドラへは出ない。
            const rgba = featureStyleTexel( this._style, mesh.get_feature_properties, feature_id, state,
                ( kind, detail ) => this._warnStyleTexelError( kind, detail ) );
            // 半透明解除は全 texel を読まないと判定できない。解除は setStyle で作り直す。
            if ( isTranslucentAlpha( rgba[3] ) ) {
                mesh.style_has_translucent = true;
            }
            const x = feature_id % width;
            const y = Math.floor( feature_id / width );
            mesh.style_texture.updateSubImage( x, y, 1, 1, new Uint8Array( rgba ) );
            mesh.style_texel_data?.set( rgba, feature_id * 4 );
            ++this._revision;
        }
    }


    /**
     * style 再評価のフレーム予算を 1 タイル分消費する。予算が残っていれば `true`。
     *
     * 予算はフレーム単位 ({@link StyleApplier.Scene.frame_count} で判別) で、
     * 全レンダーステージの合計。進行保証のため 1 フレームに最低 1 タイルは通す
     * (通さないと版が永久に追いつかない)。
     */
    private _takeStyleRebuildBudget(): boolean
    {
        const frame_count = this._scene.frame_count;
        if ( frame_count !== this._style_rebuild_frame ) {
            this._style_rebuild_frame = frame_count;
            this._style_rebuild_start = performance.now();
            return true;
        }
        return performance.now() - this._style_rebuild_start <= STYLE_REBUILD_BUDGET_MS;
    }

}



namespace StyleApplier {


/** スタイルの適用がシーンから読むもの。実装は Tiles3DScene */
export interface Scene extends Pick<Tiles3DLoadContext, "log"> {

    /** endFrame ごとに 1 つ進むフレーム番号 */
    readonly frame_count: number;

}


} // namespace StyleApplier


/**
 * スタイルを掛けるタイルか。feature ID を持たないタイルは属性の無い 1 つの feature として扱う
 * (Styling: "treated as an implicit single feature without properties")。feature ID があっても
 * feature 数が上限を超えたタイル (feature_count が undefined) には掛けない。
 */
function _isStyleTarget( tile: Tiles3DNodeContent.TileMeshData ): boolean
{
    return tile.feature_ids ? !!( tile.feature_count && tile.get_feature_properties ) : true;
}


/** feature を持たないタイルの暗黙の feature の属性 (空) */
function _noFeatureProperties(): undefined
{
    return undefined;
}


/**
 * 警告に載せる値の短い説明。値は属性 (第三者データ) から来るので長さを切る。
 */
function _describeStyleValue( value: unknown ): string
{
    if ( Array.isArray( value ) ) {
        return isStyleVector( value ) ? `vec${value.length}` : `array of length ${value.length}`;
    }
    const text = typeof value === "string" ? JSON.stringify( value ) : String( value );
    return `${typeof value} ${text.length > 64 ? text.slice( 0, 64 ) + "..." : text}`;
}



export default StyleApplier;
