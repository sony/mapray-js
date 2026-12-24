import AltitudeMode from "./AltitudeMode";
import EasyBindingBlock from "./animation/EasyBindingBlock";
import Scene from "./Scene";
import ModelContainer from "./ModelContainer";
import RenderStage from "./RenderStage";
import type FlakeMesh from "./FlakeMesh";
import Mesh from "./Mesh";
import GeoRegion from "./GeoRegion";
import Primitive from "./Primitive";
import EntityRegion from "./EntityRegion";
import { Area } from "./AreaUtil";
import { DemSamplerProvider } from "./DemSampler";
import { Attributions } from "./Attribution";
import { MaprayError, LogCode, LogLevel, LogSource, describeValue } from "./MaprayError";
import { guardRenderValue } from "./RenderValueGuard";
import { Enum, type EnumType } from "./util/type";


/**
 * シーン・エンティティ
 *
 * シーン・エンティティの基底クラスである。
 * @see {@link mapray.Scene}
 */
abstract class Entity {

    /**
     * 所属可能シーン
     */
    readonly scene: Scene;

    /**
     * 高度モード
     */
    protected _altitude_mode: AltitudeMode = AltitudeMode.ABSOLUTE;

    /**
     * 今のところ Entity (基底クラス) 自体のアニメーション可能パラメータと
     * 子孫は存在しないので animation には何も追加しない
     */
    protected _animation: any = new EasyBindingBlock();

    /**
     * 表示状態を示すフラグ
     */
    protected _visibility: boolean = true;

    /**
     * Viewer.pick() の対象とするかどうか
     */
    protected _pickable: boolean = true;

    /** アンカーモード */
    protected _anchor_mode: boolean = false;

    /** z-index (アンカーモード時の前後判定) */
    private _z_index: number = 0;


    protected _render_type: Entity.RenderType = Entity.RenderType.NORMAL;

    protected _bake_target: Entity.BakeTarget = Entity.BakeTarget.GROUND_AND_STRUCTURE;

    protected _stencil_flag: boolean = false;

    /** 描画に使えない値をログに出した subject。値が描画に使えるようになったら外す */
    private _reported_render_values?: Set<string>;

    private _is_attached: boolean;

    protected _attributions?: Attributions = undefined;


    /**
     * インスタンス生成後に、それを scene に追加することができる。
     *
     * @param scene  所属可能シーン
     * @param opts   オプション集合
     *
     * @internal
     */
    protected constructor( scene: Scene, opts?: Entity.Option )
    {
        this.scene = scene;

        // 生成情報から設定
        if ( opts && opts.json ) {
            this._setupEntityByJson( opts.json );
        }

        this._is_attached = false;
    }


    /**
     * 可視性フラグを取得
     */
    get visibility(): boolean { return this._visibility; }


    /**
     * 可視性フラグを設定
     * @param visibility  可視性フラグ
     */
    setVisibility( visibility: boolean )
    {
        this._visibility = visibility;
    }


    /**
     * アンカーモード。
     *
     * 隠面処理で本来隠れる場合でも最前面に描画し、マウスピックも可能にする描画モード。
     * 現在は、隠面処理で本来隠れる部分を半透明で描画する。
     *
     * このプロパティを有効にする場合は、次の点に注意する必要がある。
     * - 透明・半透明のモデルへの適用は想定していない。有効にすると表示が乱れる可能性がある。
     * - アンカーモードのエンティティどうしの前後判定は Z ソートで行い、ピクセル単位では判定しない。
     *
     * 本機能は実験的な機能であり、将来のバージョンで代替手段の提供とともに削除される予定である。
     * @experimental
     */
    get anchor_mode(): boolean { return this._anchor_mode; }

    /**
     * アンカーモードを設定。
     *
     * 本機能は実験的な機能であり、将来のバージョンで代替手段の提供とともに削除される予定である。
     * @see {@link mapray.Entity.anchor_mode}
     * @param anchor_mode  アンカーモードを有効にするかどうか
     * @experimental
     */
    setAnchorMode( anchor_mode: boolean )
    {
        this._anchor_mode = anchor_mode;
    }


    /**
     * Z-Index
     * 大きいほど手前に表示される。（アンカーモード時のみ有効）
     * @internal
     */
    get z_index(): number { return this._z_index; }


    /**
     * Z-Index を設定。
     *
     * 大きいほど手前に表示される。アンカーモードのときのみ有効。
     *
     * 本機能は実験的な機能であり、将来のバージョンで代替手段の提供とともに削除される予定である。
     * @see {@link mapray.Entity.anchor_mode}
     * @experimental
     */
    setZIndex( z_index: number ): void
    {
        this._z_index = z_index;
    }


    /**
     * アニメーションパラメータ設定
     */
    get animation(): any { return this._animation; } // BindingBlock


    /**
     * 高度モード取得
     */
    get altitude_mode(): AltitudeMode
    {
        return this._altitude_mode;
    }


    /**
     * 高度モードを設定。
     *
     * @param value  高度モード。{@link AltitudeMode} の値
     *
     * @throws RangeError  `value` が {@link AltitudeMode} の値でない場合 (高度モードは変わらない)
     */
    setAltitudeMode( value: AltitudeMode ): void
    {
        if ( !Entity.isAltitudeMode( value ) ) {
            throw new RangeError( "altitude_mode must be an AltitudeMode: " + describeValue( value ) );
        }
        if ( this._altitude_mode !== value ) {
            const prev_mode = this._altitude_mode;
            this._altitude_mode = value;
            this.onChangeAltitudeMode( prev_mode );
        }
    }

    get render_type(): Entity.RenderType { return this._render_type; }

    get stencil_flag(): boolean { return this._stencil_flag; }

    get bake_target(): Entity.BakeTarget { return this._bake_target; }


    /**
     * 描画方法を設定。
     *
     * @param render_type  描画方法
     */
    setRenderType( render_type: Entity.RenderType ): void
    {
        this._render_type = render_type;
    }


    /**
     * {@link Entity.RenderType.BAKE} で焼き付ける先を設定。
     *
     * @param bake_target  焼き付け先
     */
    setBakeTarget( bake_target: Entity.BakeTarget ): void
    {
        this._bake_target = bake_target;
    }


    /**
     * 陰影をシーン輝度で計算するか。
     *
     * true ならトーンマップ前 (HDR FBO) に描かれ、地表と同じトーンマップに乗る。
     * false は表示色 (sRGB) なので、トーンマップ後まで遅らせる (理由は RenderStage._render)。
     * 既定は false。
     *
     * @internal
     */
    get scene_referred(): boolean { return false; }


    /**
     * 描き終えた不透明シーンのカラーと深度を読んで描くか。
     *
     * true のエンティティの不透明プリミティブは他の不透明物の後に描かれ、その直前に
     * `RenderStage` がシーンのスナップショットを 1 回取る (画面空間反射・屈折・
     * 水深に使う)。既定は false。
     *
     * @internal
     */
    get needs_scene_snapshot(): boolean { return false; }


    /**
     * 地表の一部として描くか。
     *
     * `RenderType.NORMAL` で描くとき、true のエンティティのクランプ プリミティブは
     * 深度を書き込みながら描かれ、エンティティ描画をトーンマップ後まで遅らせるフレームでも
     * 遅らせずに描かれる。
     * 既定は false。
     *
     * @internal
     */
    get draws_as_ground_surface(): boolean { return false; }


    /**
     * 地表断片のマスク画像を使って描くか。
     *
     * `draws_as_ground_surface` も true のエンティティについて、地表断片を
     * ワイヤーフレームのマテリアルで描くフレームでは、`RenderStage` がこのエンティティを
     * 描く前に地表断片のマスク画像を用意する。
     * 既定は false。
     *
     * @internal
     */
    get needs_flake_mask(): boolean { return false; }


    /**
     * Attributions 取得
     */
    getAttributions(): Attributions | undefined
    {
        return this._attributions;
    }


    /**
     * Attributions 設定
     */
    setAttributions( attributions: Attributions | undefined )
    {
        this._attributions = attributions;
    }


    /**
     * バウンディングボックスを算出
     */
    abstract getBounds(): GeoRegion;


    /**
     * 描画に使う数を検査する
     *
     * float32 で有限な数なら `subject` の印を外して `value` を返す。
     * そうでなければ `subject` ごとに 1 回だけ warning をログに出して `fallback` を返す。
     *
     * @param feature   ログの `feature` (値を決める API)
     * @param subject   ログの文で値を指す英語の名詞句。印の鍵も兼ねる
     * @param value     描画に使う数
     * @param fallback  `value` が使えないときに描画に使う数
     *
     * @internal
     */
    __guardRenderValue( feature: string, subject: string, value: number, fallback: number ): number
    {
        if ( Number.isFinite( Math.fround( value ) ) ) {
            this._reported_render_values?.delete( subject );
            return value;
        }
        return guardRenderValue( this._reported_render_values ??= new Set(), this.scene.viewer, this, feature, subject, value, fallback, LogSource.ENTITY );
    }


    /**
     * 描画やアニメーションに使えない値をログに出す
     *
     * 同じ `subject` は {@link __clearRenderValueLog} か、値が使える {@link __guardRenderValue} の呼び出しまで 1 回だけ出す。
     *
     * @param feature  ログの `feature` (値を決める API)
     * @param subject  ログの文で値を指す英語の名詞句。印の鍵も兼ねる
     * @param level    置き換えて描くか値を読み飛ばすなら warning、描かないなら error
     * @param code     原因
     * @param message  何が起きて、どう続けたか
     * @param url      ログの `url`
     *
     * @internal
     */
    __logRenderValueOnce( feature: string, subject: string, level: LogLevel, code: LogCode, message: string, url?: string ): void
    {
        const reported = ( this._reported_render_values ??= new Set() );
        if ( reported.has( subject ) ) {
            return;
        }
        reported.add( subject );
        this.scene.viewer.log( new MaprayError( code, message, { level, source: LogSource.ENTITY, feature, url, target: this } ) );
    }


    /**
     * `subject` の値をログに出してから、まだ使える値に戻っていないか
     *
     * @internal
     */
    __hasRenderValueLog( subject: string ): boolean
    {
        return this._reported_render_values?.has( subject ) ?? false;
    }


    /**
     * `subject` の値が使えるようになったので、次に使えなくなったらまたログに出す
     *
     * @internal
     */
    __clearRenderValueLog( subject: string ): void
    {
        this._reported_render_values?.delete( subject );
    }


    /**
     * 高度モードが変更された後の通知
     *
     * this.altitude_mode が変更されたときに呼び出される。
     * 既定の実装は何もしない。
     *
     * @param prev_mode  直前のモード
     */
    protected onChangeAltitudeMode( prev_mode: AltitudeMode )
    {
    }


    /**
     * PrimitiveProducer インタフェースを取得
     *
     * PrimitiveProducer インタフェースを取得するためにシーンレンダラーが呼び出す。
     * PrimitiveProducer インタフェースが実装されていなければ undefined を返す。
     * 既定の実装は undefined を返す。
     * @return PrimitiveProducer インタフェース
     * @internal
     */
    getPrimitiveProducer(): Entity.PrimitiveProducer | undefined
    {
        return undefined;
    }


    /**
     * FlakePrimitiveProducer インタフェースを取得
     *
     * FlakePrimitiveProducer インタフェースを取得するためにシーンレンダラーが呼び出す。
     * FlakePrimitiveProducer インタフェースが実装されていなければ undefined を返す。
     *
     * 既定の実装は undefined を返す。
     *
     * @return FlakePrimitiveProducer インタフェース
     * @internal
     */
    getFlakePrimitiveProducer(): Entity.FlakePrimitiveProducer | undefined
    {
        return undefined;
    }



    use_stencil(): boolean
    {
        return false;
    }

    /**
     * このEntityを `Viewer.pick()` による選択対象とするかを設定する。
     * @param pickable 選択可能か否か
     */
    setPickable( pickable: boolean ): void {
        this._pickable = pickable;
    }

    /**
     * このEntityが `Viewer.pick()` による選択対象であるかを取得する。
     */
    isPickable(): boolean {
        return this._pickable;
    }

    /**
     * JSON データによる Entity 共通の初期化
     */
    private _setupEntityByJson( json: Entity.Json )
    {
        if ( json.altitude_mode ) {
            switch ( json.altitude_mode ) {
            case "absolute":
                this._altitude_mode = AltitudeMode.ABSOLUTE;
                break;
            case "relative":
                this._altitude_mode = AltitudeMode.RELATIVE;
                break;
            case "clamp":
                this._altitude_mode = AltitudeMode.CLAMP;
                break;
            default:
                console.error( "unrecognized altitude_mode: " + json.altitude_mode );
            }
        }

        if ( json.visibility !== undefined ) this.setVisibility( json.visibility );
    }


    /**
     *  @internal
     */
    onAttach()
    {
        this._is_attached = true;
    }


    /**
     *  @internal
     */
    onDetach()
    {
        this._is_attached = false;
    }


    isAttached(
)    {
        return this._is_attached;
    }

}



namespace Entity {


/**
 * {@link AltitudeMode} の値か
 *
 * @internal
 */
export function isAltitudeMode( value: unknown ): value is AltitudeMode
{
    return typeof value === "number" && typeof AltitudeMode[value] === "string";
}



/** Entity Option */
export interface Option {
    /**
     * 生成情報
     */
    json?: Entity.Json;

    /** 参照辞書 */
    refs?: Entity.ReferenceMap;

}



/** Entity Json */
export interface Json {

    id?: string;

    type: string;

    /** 高度モード */
    altitude_mode?: "absolute" | "relative" | "clamp";

    /** 可視性 */
    visibility?: boolean;

}



export interface ReferenceMap {
    [key: string]: ModelContainer | Entity;
}



/**
 * エンティティのプリミティブを生成
 *
 * シーンレンダラーにエンティティのプリミティブを与える。
 * @internal
 */
export abstract class PrimitiveProducer {

    private _need_to_create_regions: boolean = false;

    private _entity: Entity;


    /**
     */
    constructor( entity: Entity )
    {
        this._entity = entity;
    }


    /**
     * エンティティ
     */
    getEntity(): Entity {
        return this._entity;
    }


    /**
     * 領域が更新されたとき呼び出す
     *
     * 領域を変更したい場合に PrimitiveProducer の実装者が呼び出す必要がある。
     */
    needToCreateRegions()
    {
        this._need_to_create_regions = true;
    }


    /**
     * need_to_create_regions を取得
     *
     * エンティティの領域を変更する (createRegions() を呼び出す) 必要があるかどうかを確認するためにシーンレンダラーが呼び出す。
     *
     * @return 領域を変更する必要があるとき true, それ以外のとき false
     *
     * @see {@link needToCreateRegions}
     */
    checkToCreateRegions()
    {
        var result = this._need_to_create_regions;
        this._need_to_create_regions = false;
        return result;
    }


    /**
     * エンティティに標高値は必要か？
     *
     * エンティティが標高値を必要としているかどうかを確認するためレンダラーが呼び出す。
     * 既定の実装では entity.altitude_mode が AltitudeMode.ABSOLUTE なら false, それ以外なら true を返す。
     *
     * @return   エンティティに標高値が必要なら true, それ以外なら false
     */
    needsElevation()
    {
        return (this.getEntity().altitude_mode !== AltitudeMode.ABSOLUTE);
    }


    /**
     * エンティティ領域を生成
     *
     * エンティティの領域を確認するためレンダラーが呼び出す。
     * 既定の実装では `[]` を返す。
     *
     * @return エンティティ領域の配列
     */
    createRegions(): EntityRegion[]
    {
        return [];
    }


    /**
     * 更新されたエンティティ領域の通知
     *
     * エンティティの領域の標高が変化したことを通知するためレンダラーが呼び出す。regions は標高が更新されたエンティティ領域を含む配列である。
     * 既定の実装では何もしない。
     *
     * @param regions  エンティティ領域の配列
     */
    onChangeElevation( regions: EntityRegion[] )
    {
    }


    /**
     * プリミティブ配列を取得
     *
     * レンダリング時にこのエンティティを描画するための 0 個以上のプリミティブを含む配列を返す。
     * このメソッドが呼び出されたフレームのレンダリングが終了するまで、返した配列とそれに含まれるプリミティブは変更してはならない。
     *
     * @param   stage  レンダリングステージ
     * @return         プリミティブ配列
     */
    abstract getPrimitives( stage: RenderStage ): Primitive[];
}



/**
 * 地表断片エンティティのプリミティブを生産
 *
 * シーンレンダラーに地表断片エンティティのプリミティブを与える。
 * @internal
 */
export abstract class FlakePrimitiveProducer {

    private _entity: Entity;

    private _updated: boolean = false;

    /**
     * @param {mapray.Entity} entity  FlakePrimitiveProducer に対応するエンティティ
     */
    constructor( entity: Entity )
    {
        this._entity  = entity;
    }


    /**
     * エンティティ
     */
    getEntity(): Entity {
        return this._entity;
    }


    /**
     * 位置や形状の変化を通知
     */
    notifyForUpdate()
    {
        this._updated = true;
    }


    /**
     * 領域状態を取得
     *
     * area が示す領域の状態を取得する。
     * @param  area  確認する領域
     * @return       領域の状態
     *
     * @virtual
     */
    getAreaStatus( area: Area ): AreaStatus
    {
        return AreaStatus.EMPTY;
    }


    /**
     * メッシュを生成
     *
     * area の領域に対応するメッシュを取得する。
     * area に形状がないときは null を返す。
     *
     * @param area  メッシュの領域
     * @param dpows  領域の分割指数
     * @param dem_sampler_provider  DEM Sampler Provider
     * @param height_range  地表メッシュの標高範囲
     *
     * @virtual
     */
    createMesh( area: Area, dpows: number[], dem_sampler_provider: DemSamplerProvider, height_range: FlakeMesh.HeightRange ): Mesh | null
    {
        return null;
    }


    /**
     * マテリアルとプロパティを取得
     *
     * @param  stage  レンダリングステージ
     * @return マテリアル及びプロパティ
     */
    abstract getMaterialAndProperties( stage: RenderStage ): { material: any, properties: any }; // PropSet


    /**
     * 地表断片のマスク画像にメッシュの領域と AnnotationArea を描き込むか
     *
     * @virtual
     */
    contributesToFlakeMask(): boolean
    {
        return false;
    }


    /**
     * 通常描画 ({@link mapray.Entity.RenderType.NORMAL | NORMAL}) のパスごとのプロパティを取得
     *
     * 配列を返したときは、要素の順にパスを分け、パスごとにエンティティのすべての地表断片を、
     * プリミティブのプロパティをその要素に替えて描く。
     *
     * @param _stage       レンダリングステージ
     * @param _properties  {@link FlakePrimitiveProducer.getMaterialAndProperties} が返したプロパティ
     * @return 1 パスで描くときは undefined
     *
     * @virtual
     */
    getDrawPassProperties( _stage: RenderStage, _properties: object ): object[] | undefined
    {
        return undefined;
    }


    /**
     * 更新状態を確認
     *
     * レンダラーが呼び出す。
     * 更新状態を返してから、更新なし状態に設定する。
     *
     * @return  更新ありのとき true, それ以外のとき false
     */
    checkForUpdate()
    {
        let updated = this._updated;

        this._updated = false;

        return updated;
    }

}



/**
 * 領域状態の列挙型
 */
export enum AreaStatus {

    /**
     * 何もない領域
     */
    EMPTY,


    /**
     * 完全に満たされた領域
     */
    FULL,


    /**
     * 部分領域または領域不明
     */
    PARTIAL,

}


export enum RenderType {
    NORMAL,
    BAKE
}

export enum BakeTarget {
    GROUND_AND_STRUCTURE,
    GROUND,
    STRUCTURE,
}


/**
 * @enum
 * 線の頂点の間を結ぶ線の種類の列挙型
 *
 * {@link mapray.AbstractLineEntity.setArcType} や {@link mapray.AbstractLineEntity.arc_type} などで
 * 利用される値の型である。
 */
export const ArcType = Enum({

    /**
     * 頂点の間を直線で結ぶ
     *
     * 高度モードが {@link mapray.AltitudeMode.CLAMP} 以外のときは 3 次元の直線で結ぶので、長い区間は地中に潜ることがある。
     * CLAMP のときは、地図 (メルカトル図法) 上の直線で結び、経度の差が 180° 以下の側を通る。
     */
    STRAIGHT: "straight",


    /**
     * 球面の大円に沿う
     *
     * 地球を球とみなした大円で、楕円体の測地線ではない。
     * 高度モードが {@link mapray.AltitudeMode.CLAMP} 以外のときは曲線を 3 次元の折れ線で近似するので、高度が低いと地中に潜ることがある。
     * 高度モードが {@link mapray.AltitudeMode.CLAMP} のときは、メルカトル図法で描ける範囲 (緯度約 ±85.05°) を外れる部分を描かない。
     */
    GEODESIC: "geodesic",


    /**
     * 球面の等角航路に沿う
     *
     * 経度の差が 180° 以下の側を通る。
     * 高度モードが {@link mapray.AltitudeMode.CLAMP} 以外のときは曲線を 3 次元の折れ線で近似するので、高度が低いと地中に潜ることがある。
     * 高度モードが {@link mapray.AltitudeMode.CLAMP} のときは {@link mapray.Entity.ArcType.STRAIGHT | STRAIGHT} と同じ線になる。
     */
    RHUMB: "rhumb",

});

/** @hidden */
export type ArcType = EnumType<typeof ArcType>;


} // namespace Entity



/**
 * 生成情報のキーに値が与えられているか
 *
 * 値が `null` なら、その項目を使わずに warning でログに出して `false` を返す。
 *
 * `null` だけを扱うのは、setter に渡すと中でコピーするときに例外になり、生成と読み込みの全体が失敗するため。
 * 型が違う値 (`font_size` の文字列など) は検査せずに `true` を返す (型は実行時に検査しない)。
 *
 * @param entity    生成情報を処理するエンティティ (ログの target)
 * @param feature   キーの名前 (ログの feature)
 * @param value     キーの値
 * @param expected  キーが取る値の種類 (ログの文に入れる。`"an array"` など)
 *
 * @internal
 */
export function isJsonValueGiven<T>( entity: Entity, feature: string, value: T | null | undefined, expected: string ): value is T
{
    if ( value === null ) {
        const message = feature + " null in json is not " + expected + "; it is ignored";
        entity.scene.log( new MaprayError( LogCode.INVALID_VALUE, message, { level: LogLevel.WARNING, feature, target: entity } ), LogSource.ENTITY );
        return false;
    }
    return value !== undefined;
}


/**
 * 生成情報の entry の必須キーに値が与えられているか
 *
 * 値が `undefined` なら、`consequence` になることを warning でログに出して `false` を返す。
 * `null` は {@link isJsonValueGiven} と同じに扱う。
 *
 * @param entity       生成情報を処理するエンティティ (ログの target)
 * @param feature      キーの名前 (ログの feature)
 * @param value        キーの値
 * @param expected     キーが取る値の種類 (ログの文に入れる。`"an array"` など)
 * @param consequence  値が無いときの結果 (ログの文に入れる。`"the entity is not drawn"` など)
 *
 * @internal
 */
export function isRequiredJsonEntryValueGiven<T>( entity: Entity, feature: string, value: T | null | undefined, expected: string, consequence: string ): value is T
{
    if ( value === undefined ) {
        const message = feature + " undefined of the entry is not " + expected + "; " + consequence;
        entity.scene.log( new MaprayError( LogCode.INVALID_VALUE, message, { level: LogLevel.WARNING, feature, target: entity } ), LogSource.ENTITY );
        return false;
    }
    return isJsonValueGiven( entity, feature, value, expected );
}


/**
 * 最後の entry だけを使う生成情報の entries から、その entry を取り出す
 *
 * entries が空でない配列でなければ `undefined` を返す。
 * 最後の entry がオブジェクトでなければ、warning でログに出して `undefined` を返す。
 *
 * @param entity   生成情報を処理するエンティティ (ログの target)
 * @param entries  生成情報の entries
 *
 * @internal
 */
export function getLastJsonEntry<T extends object>( entity: Entity, entries: unknown ): T | undefined
{
    if ( !Array.isArray( entries ) || entries.length === 0 ) {
        return undefined;
    }
    const index = entries.length - 1;
    const entry: unknown = entries[index];
    if ( typeof entry !== "object" || entry === null ) {
        const message = "entries[" + index + "] " + describeValue( entry ) + " in json is not an object; it is ignored";
        entity.scene.log( new MaprayError( LogCode.INVALID_VALUE, message, { level: LogLevel.WARNING, feature: "entries", target: entity } ), LogSource.ENTITY );
        return undefined;
    }
    return entry as T;
}



export default Entity;
