import Node from "./Node";
import Mesh from "./Mesh";
import type ModelMesh from "./ModelMesh";
import PbrMaterial from "./PbrMaterial";
import ModelMaterial from "./ModelMaterial";
import MaterialHook, { INSTANCE_ATTRIBUTE_NAME, RESERVED_INSTANCE_ATTRIBUTE_NAMES } from "./MaterialHook";
import InstanceBuffer, { maxStretch, PLACEMENT_SIZE } from "./InstanceBuffer";
import CullViews from "./CullViews";
import GeoMath, { Matrix, Vector3, Vector4 } from "./GeoMath";
import { effectiveHook, meshVariantOptions, logHookItems, resolveVariantPair, checkMeshGLEnv, checkMeshNotDisposed } from "./MeshNode";
import { MaprayError, LogCode, LogSource } from "./MaprayError";
import { Enum, type EnumType } from "./util/type";
import type Scene from "./Scene";
import type GLEnv from "./GLEnv";
import type Light from "./Light";
import type { Renderable, PipelineCheckPart } from "./MeshNode";



/**
 * 同一形状を多数のインスタンスとして描画するシーングラフのノード
 *
 * 最大 `capacity` 個までのインスタンスを GPU インスタンシングによって描画する。各インスタンスはノードのローカル座標系における変換行列
 * (単位: メートル)、ベースカラーに乗算されるインスタンスカラー、可視フラグ、および生成時に宣言した名前付きカスタム属性
 * ({@link InstancedMeshNode.Option.attributes}、{@link mapray.MaterialHook} から `instance_<name>` として参照可能) を持つ。ライティング・大気散乱・IBL のシェーディングは通常の `MeshNode` と同様に適用される。
 *
 * 描画形状は LOD レベル ({@link addLevel}) として登録する。各レベルは幾何誤差 δ (インスタンスのローカル座標系における m) とパーツ ({@link InstancedMeshNode.Part}: メッシュ・
 * マテリアル・フック・シャドウ投影フラグ・インスタンス座標系でのローカル変換) の配列で構成され、選択されたレベルのすべてのパーツが描画される。フレーム収集のたびに各インスタンスについて、
 * 1 インスタンスの形状バウンディングスフィア (全レベルの全パーツのメッシュのバウンディングスフィアをパーツの `transform` で変換して包含する球) をインスタンス変換で移した球
 * (ワールド半径は {@link bounds_margin} 込み) に対し、カメラ位置から球表面までのワールド距離 D (m) とメインカメラの焦点距離 K (Pixels、描画バッファのピクセル単位) から
 * レベル i のスクリーン空間誤差 `ρ_i = δ_i · s · K / max( D, near )` を算出し、許容誤差 `τ = 1 ×` {@link mapray.Scene.lod_factor} (Pixels、{@link mapray.Scene.lod_budget} 設定時はバジェット内に収まるよう引き上げられた許容誤差) に対して
 * `ρ_i ≤ τ` を満たす最も粗い (δ が最大の) レベルを選択する。`s` はインスタンス変換の最大軸スケール上界とノードのワールド行列の最大軸スケールの積であり、
 * δ をワールド空間のメートル単位へ換算する ({@link mapray.LodNode} と同様)。条件を満たすレベルが存在しない場合、カメラが球の内部にある場合、または形状バウンディングスフィアが存在しない
 * (バウンディングスフィアを持たないメッシュが含まれる) 場合は最も細かい (δ が最小の) レベルを選択する。δ が等しいレベル間では先に登録されたレベルが優先される。
 * 直前の収集で選択されていたレベルはヒステリシス幅 {@link hysteresis} の範囲内で維持される ({@link mapray.LodNode} と同一の規則をインスタンス単位で適用)。
 * いずれのビュー (メインカメラおよびシャドウカスケード) にも入らなかったインスタンスはレベルの再選択を行わず、直前に評価したレベルを保持し、
 * 次回ビューに入った際にそのレベルをヒステリシスの基準として優先する。
 * パーツが空のレベルを選択したインスタンスは描画されない (遠方のインスタンスをカリングするには、大きな δ で空のパーツ配列を持つレベルを追加する)。
 * インスタンス単体の投影半径による自動棄却は行われず、描画の有無はレベル選択のみによって決まる。
 * {@link mapray.Scene.lod_budget} が設定されている場合、メインカメラに入るインスタンスの各レベルのパーツの三角形数を集計し、バジェット内に収まる許容誤差でレベルを選択する。
 * 許容誤差が引き上げられると、各インスタンスはより粗いレベル (空のレベルが登録されていれば非描画レベル) へ遷移する。
 *
 * 描画するインスタンス数は {@link setCount} で指定する (初期値 0)。`count` 以上のインデックスのインスタンスにデータを書き込んでおくこともでき、
 * 後から `count` を増やした時点で描画対象となる。値の変更は次フレームから反映される。多数のインスタンスを毎フレーム更新する場合は
 * {@link setInstanceTransforms}・{@link setInstancePlacements} などの一括設定メソッドを使用することでメモリアロケーションを回避できる。
 * インスタンスの変換は 4×4 行列のほか、配置データ (位置・回転四元数・一様スケール、{@link setInstancePlacement}) でも指定できる。
 *
 * glTF モデルを多数配置する場合は {@link mapray.ModelAsset.createInstancedNode} を使用できる。
 *
 * パーツの {@link mapray.MaterialHook} では、インスタンスごとのスクリーン空間誤差・LOD 遷移進行度・レベル番号・フェード進行度を `screen_error`・`lod_blend`・`level`・`fade` として参照できる。
 * これらを参照するフックがある場合、LOD 判定入力 (カメラ位置など) が変化したフレームごとにインスタンスレコードが再パッキングされる。
 * `fade` を参照するフックを持つパーツがある場合、LOD レベルが切り替わったインスタンスは {@link mapray.Scene.lod_fade_frames} フレームの間、
 * 遷移前の旧レベルのパーツのうち `fade` を参照するフックを持つものもメインカラーパスで描画される ({@link mapray.MaterialHook.lodFade})。
 *
 * このノードはシャドウを落とす (`cast_shadows` が `false` のパーツを除く)。インスタンスデータを更新したフレームではシャドウマップが
 * 再生成される。ピック時は {@link mapray.Viewer.NodePickResult.instance_index} にピックされたインスタンスのインデックスが格納される。
 */
class InstancedMeshNode extends Node {

    /** @internal */
    static override readonly CLASS_NAME: string = "InstancedMeshNode";


    private readonly _instance_buffer: InstanceBuffer;

    private readonly _attributes: readonly Readonly<InstancedMeshNode.AttributeDescriptor>[];

    // 登録順のレベル
    private readonly _levels: LevelState[];

    private _levels_view: readonly Readonly<InstancedMeshNode.Level>[];

    private _hysteresis: number;
    // 選択に使う幅。_hysteresis が 0 以上の有限値でなければ 0
    private _hysteresis_used: number;

    private _light_receive_mask: number;

    // カリングに使う自動の群境界と、LodNode の見積もりだけに使う自動の群境界 (余白 0 の頂点フックがあるときに作る)
    private readonly _auto: AutoSphere;
    private _estimate_auto: AutoSphere | null;

    private readonly _group_state: GroupState;

    private readonly _lod_input: InstanceBuffer.LodInput;

    private _max_level_triangles: number;

    // レベルの余白の最大 (m)
    private _max_level_margin: number;

    // バッファの beginFrame を呼んだフレーム番号 (同じフレームで収集し直しても、マスタ VBO の転送と交代がフレームに 1 回で済むようにする)
    private _begun_frame: number;

    // 最後に収集したシーンの Scene.scene_id。フレーム番号と収集の番号はシーンごとに数えるので、シーンが変われば比べない
    private _collected_scene_id: number;

    // 最後にレベルを選んだ収集の番号と Viewer のフレーム番号
    private _selection_serial: number;
    private _selection_frame: number;


    /**
     * @param capacity  インスタンス数の上限 (1 以上の整数)
     * @param options   レベル・{@link hysteresis}・名前付き属性 (省略時はレベル無し、0.1、属性無し)
     *
     * @throws Error       options.levels が {@link addLevel} の条件を満たさないとき、
     *                     または options.attributes が {@link InstancedMeshNode.Option.attributes} の条件を満たさないとき
     * @throws RangeError  capacity が 1 以上の整数でないとき
     * @throws TypeError   options.hysteresis が数値でないとき、レベルの geometric_error・bounds_margin が数値でないとき
     */
    constructor( capacity: number, options: InstancedMeshNode.Option = {} )
    {
        super();
        this._attributes = validateAttributes( options.attributes ?? [] );
        this._instance_buffer = new InstanceBuffer( capacity, InstanceBuffer.createLayout( this._attributes.map( d => ( {
            name: d.name, size: d.size, unorm8: d.type === InstancedMeshNode.AttributeType.UNORM8, default: d.default as ArrayLike<number>,
        } ) ) ) );
        this._levels = [];
        this._levels_view = Object.freeze( [] );
        this._hysteresis = 0.1;
        this._hysteresis_used = 0.1;
        this._light_receive_mask = 0xFFFFFFFF;
        this._auto = createAutoSphere();
        this._estimate_auto = null;
        this._group_state = createGroupState();
        this._lod_input = { focal_length: NaN, near: NaN, tolerance: NaN, hysteresis: 0, keep_previous: false, fresh_lod: false,
                            reselect: false, histogram: null, costs: new Float64Array( 0 ), frame: NaN, fade_frames: 0 };
        this._max_level_triangles = 0;
        this._max_level_margin = 0;
        this._begun_frame = NaN;
        this._collected_scene_id = -1;
        this._selection_serial = -1;
        this._selection_frame = -1;

        if ( options.hysteresis !== undefined ) {
            this.setHysteresis( options.hysteresis );
        }
        for ( const level of options.levels ?? [] ) {
            this.addLevel( level );
        }
    }


    /**
     * 登録したレベル (登録順)
     *
     * 呼び出しのたびに作らない凍結した配列 (要素の Level と、その parts と Part も凍結) を返す。
     * Level の bounds_margin、Part の material_hook と cast_shadows は既定値で埋め、transform は与えたときだけ複製を持つ (書き換えても描画は変わらない)。
     * レベルを加える・外したとき、{@link mapray.ModelAsset.setMaterialVariant} が部品のマテリアルを変えたときは別の配列になる。
     */
    get levels(): readonly Readonly<InstancedMeshNode.Level>[] { return this._levels_view; }


    /**
     * 1 インスタンスのバウンディングスフィア (インスタンスの座標系、単位メートル)
     *
     * 全レベルの全パーツのメッシュのバウンディングスフィアをパーツの transform ({@link InstancedMeshNode.Part.transform}) で変換して包む球であり、
     * インスタンスの変換 (行列・配置) とノードのワールド行列を適用する前の値である。{@link bounds_margin} とレベルの余白
     * ({@link InstancedMeshNode.Level.bounds_margin}) は含まない。カリングと画面上の誤差は、
     * この球をインスタンスの変換とワールド行列で変換して余白を加えた球で算出する。
     * パーツが 1 つも無いとき、またはバウンディングスフィアを持たないメッシュのパーツがあるときは undefined となる。
     * 返す球はノードが保持するインスタンスであり、レベルの追加・削除時および収集時に再計算する (呼び出しのたびには生成しない)。
     */
    get shape_sphere(): Readonly<InstancedMeshNode.ShapeSphere> | undefined
    {
        const state = this._group_state;
        return state.has_shape ? state.shape : undefined;
    }


    /**
     * レベルを加える
     *
     * level の parts は複製して保持する (後から level を書き換えても反映されない)。parts が空のレベルは、
     * そのレベルを選んだインスタンスを描かない。レベルを加えた次の収集では、直前のレベルを優先しない ({@link hysteresis})。
     *
     * @param level  レベル (geometric_error はインスタンスの座標系の m で 0 以上の有限値。最も細かいレベルは 0)。
     *               範囲外の geometric_error・bounds_margin (負・NaN・無限大) は {@link levels} にそのまま残り、レベルの選択とカリングでは 0 として扱う
     *
     * @throws TypeError   geometric_error が数値でないとき、bounds_margin が数値でも undefined でもないとき
     * @throws Error       レベルがすでに 127 個あるとき、parts が配列でないとき、部品の mesh が Scene の生成したメッシュ、material が PbrMaterial、
     *                     material_hook が MaterialHook・null・undefined、transform が 16 要素の行列・undefined でないとき、
     *                     部品の mesh が {@link ModelMesh.dispose} 済みのとき、
     *                     またはノードが Scene に接続されていて、部品の mesh が別の Viewer の Scene で生成したメッシュのとき、
     *                     部品の material_hook が描画するバックエンドの言語のソースが無いステージを持つとき
     */
    addLevel( level: InstancedMeshNode.Level ): void
    {
        const error = level.geometric_error;
        if ( typeof error !== "number" ) {
            throw new TypeError( "InstancedMeshNode.addLevel: geometric_error must be a number" );
        }
        const margin = ( level.bounds_margin === undefined ) ? 0 : level.bounds_margin;
        if ( typeof margin !== "number" ) {
            throw new TypeError( "InstancedMeshNode.addLevel: bounds_margin must be a number" );
        }
        if ( this._levels.length >= InstanceBuffer.MAX_LEVELS ) {
            throw new Error( "InstancedMeshNode.addLevel: at most " + InstanceBuffer.MAX_LEVELS + " levels" );
        }
        if ( !Array.isArray( level.parts ) ) {
            throw new Error( "InstancedMeshNode.addLevel: parts must be an array" );
        }
        const slots = level.parts.map( part => this._createSlot( part ) );
        this._levels.push( { geometric_error: error, bounds_margin: margin, error_used: usedValue( error ), margin_used: usedValue( margin ),
                             slots, view: freezeLevel( error, margin, slots ) } );
        this._levelsChanged();
        if ( slots.some( slot => slot.hook !== null ) ) this._scene?.requestPipelineCheck( this );
    }


    /**
     * レベルを外す
     *
     * 後ろのレベルの番号は 1 つずつ詰まる。レベルを外した次の収集では、直前のレベルを優先しない ({@link hysteresis})。
     *
     * @param index  外すレベルの番号 ({@link levels} の添字)
     *
     * @throws RangeError  index が {@link levels} の添字でないとき
     */
    removeLevel( index: number ): void
    {
        if ( !Number.isInteger( index ) || index < 0 || index >= this._levels.length ) {
            throw new RangeError( "InstancedMeshNode.removeLevel: index out of range: " + index );
        }
        this._levels.splice( index, 1 );
        this._levelsChanged();
    }


    /**
     * 受けるライトチャンネル (32 bit のビットマスク)
     *
     * {@link mapray.Light.light_mask} との論理積が 0 のライト (点光源・スポットライト・平行光源) から照らされない (ライトリンク)。
     * 照明の式は変えない。Sun・Moon・環境光 (IBL) はこのマスクの対象外。既定値は全ビット ({@link mapray.Light.ALL_LIGHT_CHANNELS})。
     * 子ノードへは継承しない。
     */
    get light_receive_mask(): number { return this._light_receive_mask; }


    /**
     * 受けるライトチャンネルを設定
     *
     * @param mask  32 bit のビットマスク (符号なしに正規化する)
     */
    setLightReceiveMask( mask: number ): void
    {
        this._light_receive_mask = mask >>> 0;
    }


    /**
     * レベルを切り替える画面誤差の幅 (許容値 τ に対する比、0 以上。既定値は 0.1)
     *
     * {@link setHysteresis} に渡した値をそのまま返す (0 以上の有限値でないときは 0 として扱う)。
     *
     * @see {@link setHysteresis}
     */
    get hysteresis(): number { return this._hysteresis; }


    /**
     * レベルを切り替える画面誤差の幅を設定
     *
     * インスタンスごとに、直前の収集で選んだレベル P より粗いレベルへは ρ ≤ τ / (1 + ratio / 2) になるまで移らず、P は ρ_P > τ · (1 + ratio / 2) になるまで
     * 細かいレベルへ移さない ({@link mapray.LodNode.setHysteresis} と同じ)。どのビューにも入らなかったインスタンスはレベルを選び直さないので、直前に評価したレベルを保つ。
     * 直前の収集で非表示だったインスタンス、直前の収集で {@link count} 以上の番号だったインスタンス、群ごとどのビューにも入らなかった収集の次、
     * このノードが辿られなかった収集の次、レベルを加える・外した次の収集は優先しない。
     *
     * 値はそのまま保持し、0 以上の有限値でない値は 0 として扱う。
     *
     * @param ratio  τ に対する比 (0 以上の有限値)
     *
     * @throws TypeError  ratio が数値でないとき
     */
    setHysteresis( ratio: number ): void
    {
        if ( typeof ratio !== "number" ) {
            throw new TypeError( "InstancedMeshNode.setHysteresis: ratio must be a number" );
        }
        this._hysteresis = ratio;
        this._hysteresis_used = ( Number.isFinite( ratio ) && ratio >= 0 ) ? ratio : 0;
    }


    /**
     * インスタンス数の上限
     */
    get capacity(): number { return this._instance_buffer.capacity; }


    /**
     * インスタンス数の上限を設定
     *
     * 両方の数に収まるインスタンスの値 (変換・色・名前付き属性・表示) は保たれ、増えた分は既定値になる。
     * {@link count} が新しい上限を超えていれば上限に切り詰める。GPU のバッファは作り直す (レベルごとに詰め直した配列と VBO は次の収集で作る)。
     *
     * @param n  上限 (1 以上の整数)
     *
     * @throws RangeError  n が 1 以上の整数でないとき
     */
    setCapacity( n: number ): void
    {
        this._instance_buffer.setCapacity( n );
        this._markTreeChanged();
    }


    /**
     * 描画するインスタンス数
     */
    get count(): number { return this._instance_buffer.count; }


    /**
     * 描画するインスタンス数を設定
     *
     * インスタンス番号 0 から n - 1 までが描画される。
     *
     * @param n  インスタンス数 (0 以上 capacity 以下の整数)
     *
     * @throws RangeError  n が 0 以上 capacity 以下の整数でないとき
     */
    setCount( n: number ): void
    {
        this._instance_buffer.setCount( n );
        this._markTreeChanged();
    }


    /**
     * インスタンスの変換行列を設定
     *
     * インスタンスの座標系 (部品の transform を掛けた先) からこのノードの座標系への変換 (単位メートル)。
     * 既定値は単位行列。回転とスケールの成分は剛体回転と一様スケールを想定する (法線も同じ行列で変換する)。
     * 行列式は正とする。鏡像 (行列式が負) の行列では、片面の材質の表の面が裏としてカリングされる。
     *
     * @param index   インスタンス番号 (0 以上 capacity 未満)
     * @param matrix  変換行列
     *
     * @throws RangeError  index が範囲外のとき
     */
    setInstanceTransform( index: number, matrix: Matrix ): void
    {
        this._instance_buffer.setTransform( index, matrix );
        this._markTreeChanged();
    }


    /**
     * インスタンスの変換行列を一括設定
     *
     * transforms は 1 インスタンスにつき 16 要素の列優先行列 ({@link mapray.Matrix}
     * と同じ並び) を連結したもので、インスタンス番号 offset から順に設定する。
     * 毎フレームの更新に使う主経路であり、呼び出しで割り当ては発生しない。
     * 行列式の約束は {@link setInstanceTransform} と同じ。
     *
     * @param offset      先頭のインスタンス番号
     * @param transforms  変換行列の連続データ (長さは 16 の倍数)
     *
     * @throws RangeError  offset が範囲外、または offset + インスタンス数が capacity を超えるとき
     * @throws Error       長さが 16 の倍数でないとき
     */
    setInstanceTransforms( offset: number, transforms: ArrayLike<number> ): void
    {
        this._instance_buffer.setTransforms( offset, transforms );
        this._markTreeChanged();
    }


    /**
     * インスタンスの配置を設定
     *
     * 配置は 8 要素 `[x, y, z, qx, qy, qz, qw, s]` で、インスタンスの座標系の点 p を、回転の単位四元数 (qx, qy, qz, qw) で回して
     * 一様スケール s (0 より大きい倍率) を掛け、位置 (x, y, z) (このノードの座標系、単位メートル) へ移す。
     * 行列 `T(x, y, z) · R(q) · S(s)` を {@link setInstanceTransform} に与えたのと同じに描く。四元数は正規化しない。
     * 行列を毎フレーム組み立てずに済み、エンジンは描くインスタンスだけを行列に直す。
     * 同じインスタンスに {@link setInstanceTransform} と配置の両方を書いたときは、後に書いたほうが効く。
     *
     * @param index      インスタンス番号 (0 以上 capacity 未満)
     * @param placement  配置 (8 要素)
     *
     * @throws RangeError  index が範囲外のとき
     * @throws Error       placement の長さが 8 でないとき
     */
    setInstancePlacement( index: number, placement: ArrayLike<number> ): void
    {
        if ( placement.length !== PLACEMENT_SIZE ) {
            throw new Error( "InstancedMeshNode.setInstancePlacement: placement takes " + PLACEMENT_SIZE + " components" );
        }
        this._instance_buffer.setPlacement( index, placement );
        this._markTreeChanged();
    }


    /**
     * インスタンスの配置を一括設定
     *
     * placements は 1 インスタンスにつき 8 要素 ({@link setInstancePlacement} と同じ並び: 位置 x, y, z (m)、
     * 回転の単位四元数 x, y, z, w、一様スケール) を連結したもので、インスタンス番号 offset から順に設定する。
     * 呼び出しで割り当ては発生しない。
     *
     * @param offset      先頭のインスタンス番号
     * @param placements  配置の連続データ (長さは 8 の倍数)
     *
     * @throws RangeError  offset が範囲外、または offset + インスタンス数が capacity を超えるとき
     * @throws Error       長さが 8 の倍数でないとき
     */
    setInstancePlacements( offset: number, placements: ArrayLike<number> ): void
    {
        this._instance_buffer.setPlacements( offset, placements );
        this._markTreeChanged();
    }


    /**
     * インスタンスの色を設定
     *
     * マテリアルのベースカラーに乗算される RGBA (線形 0–1)。RGBA8 に量子化して
     * 保持する。既定値は (1, 1, 1, 1)。
     *
     * @param index  インスタンス番号 (0 以上 capacity 未満)
     * @param color  色 (線形 RGBA、各成分 0–1)
     *
     * @throws RangeError  index が範囲外のとき
     */
    setInstanceColor( index: number, color: Vector4 ): void
    {
        this._instance_buffer.setColor( index, color );
    }


    /**
     * インスタンスの色を一括設定
     *
     * colors は 1 インスタンスにつき 4 要素 (線形 RGBA、各成分 0–1) を連結したもので、
     * インスタンス番号 offset から順に設定する。RGBA8 に量子化して保持する。
     *
     * @param offset  先頭のインスタンス番号
     * @param colors  色の連続データ (長さは 4 の倍数)
     *
     * @throws RangeError  offset が範囲外、または offset + インスタンス数が capacity を超えるとき
     * @throws Error       長さが 4 の倍数でないとき
     */
    setInstanceColors( offset: number, colors: ArrayLike<number> ): void
    {
        this._instance_buffer.setColors( offset, colors );
    }


    /**
     * 生成時に宣言した名前付き属性 ({@link InstancedMeshNode.Option.attributes}、宣言順)
     *
     * 呼び出しのたびに作らない凍結した配列を返す。要素の type と default は既定値で埋めてある。
     */
    get attributes(): readonly Readonly<InstancedMeshNode.AttributeDescriptor>[] { return this._attributes; }


    /**
     * インスタンスの名前付き属性を設定
     *
     * 型が {@link InstancedMeshNode.AttributeType.UNORM8} の属性は 0–1 にクランプして 8 bit に量子化して保持する。
     * 描画には直接影響せず、{@link mapray.MaterialHook} が `instance_<name>` として読む。
     *
     * @param name   属性の名前
     * @param index  インスタンス番号 (0 以上 capacity 未満)
     * @param value  値 (長さは属性の成分数)
     *
     * @throws RangeError  index が範囲外のとき
     * @throws Error       name が宣言した属性でない、または value の長さが成分数でないとき
     */
    setInstanceAttribute( name: string, index: number, value: ArrayLike<number> ): void
    {
        const entry = this._attributeEntry( name, "setInstanceAttribute" );
        if ( value.length !== entry.size ) {
            throw new Error( "InstancedMeshNode.setInstanceAttribute: \"" + name + "\" takes " + entry.size + " components" );
        }
        this._instance_buffer.setAttribute( entry, index, value );
    }


    /**
     * インスタンスの名前付き属性を一括設定
     *
     * values は 1 インスタンスにつき属性の成分数の要素を連結したもので、インスタンス番号 offset から values.length / 成分数 個を設定する。
     *
     * @param name    属性の名前
     * @param offset  先頭のインスタンス番号
     * @param values  値の連続データ (長さは成分数の倍数)
     *
     * @throws RangeError  offset が範囲外、または offset + インスタンス数が capacity を超えるとき
     * @throws Error       name が宣言した属性でない、または長さが成分数の倍数でないとき
     */
    setInstanceAttributes( name: string, offset: number, values: ArrayLike<number> ): void
    {
        this._instance_buffer.setAttributes( this._attributeEntry( name, "setInstanceAttributes" ), offset, values );
    }


    /**
     * インスタンスの名前付き属性を読み出す
     *
     * dst の先頭から属性の成分数の要素に書く。{@link InstancedMeshNode.AttributeType.UNORM8} の属性は量子化した後の値 (0–1) を返す。
     *
     * @param name   属性の名前
     * @param index  インスタンス番号 (0 以上 capacity 未満)
     * @param dst    書き込み先 (長さは成分数以上)
     * @return       dst
     *
     * @throws RangeError  index が範囲外のとき
     * @throws Error       name が宣言した属性でない、または dst の長さが成分数より短いとき
     */
    getInstanceAttribute<T extends Float64Array | Float32Array>( name: string, index: number, dst: T ): T
    {
        const entry = this._attributeEntry( name, "getInstanceAttribute" );
        if ( dst.length < entry.size ) {
            throw new Error( "InstancedMeshNode.getInstanceAttribute: dst needs " + entry.size + " elements for \"" + name + "\"" );
        }
        return this._instance_buffer.getAttribute( entry, index, dst );
    }


    /**
     * インスタンスの表示を設定
     *
     * false のインスタンスは主描画にも影にもピックにも出ない (レベルも選ばない)。既定値は true。
     * `bounds` は非表示のインスタンスも包む。
     *
     * @param index    インスタンス番号 (0 以上 capacity 未満)
     * @param visible  描くとき true
     *
     * @throws RangeError  index が範囲外のとき
     */
    setInstanceVisible( index: number, visible: boolean ): void
    {
        this._instance_buffer.setVisible( index, visible );
        this._markTreeChanged();
    }


    /**
     * インスタンスの表示を一括設定
     *
     * flags は 1 インスタンスにつき 1 要素 (0 は非表示、それ以外は表示) で、インスタンス番号 offset から順に設定する。
     *
     * @param offset  先頭のインスタンス番号
     * @param flags   表示の連続データ
     *
     * @throws RangeError  offset が範囲外、または offset + インスタンス数が capacity を超えるとき
     * @see {@link setInstanceVisible}
     */
    setInstanceVisibleFlags( offset: number, flags: ArrayLike<number> ): void
    {
        this._instance_buffer.setVisibleFlags( offset, flags );
        this._markTreeChanged();
    }


    /**
     * インスタンスの GPU のバッファを解放する
     *
     * 木から外してから呼ぶ。インスタンスの行列・色・属性・表示は残り、木に戻して描くとバッファを作り直す。
     * 部品のメッシュとマテリアルは解放しない (メッシュは {@link ModelMesh.dispose} で解放する)。
     */
    dispose(): void
    {
        this._instance_buffer.dispose();
    }


    /**
     * 直前にレベルを選んだ収集の Viewer のフレーム番号 (まだ選んでいなければ -1)
     *
     * 読み出し ({@link getInstanceLevels}・{@link getInstanceScreenErrors}・{@link getInstanceViewMasks}・{@link getLevelCounts}) は
     * この収集の結果である。このノードが辿られなかったフレーム (非表示の部分木の中など) では進まない。
     *
     * @internal
     */
    get selection_frame(): number { return this._selection_frame; }


    /**
     * 直前の収集で各インスタンスに選んだレベルを読み出す
     *
     * インスタンス番号 offset から dst の長さ分だけ、選んだレベル ({@link levels} の添字) を dst に書く。
     * 部品の無いレベルを選んだインスタンスはそのレベルの番号 (描かない)。次のインスタンスは -1:
     * 非表示、どのビューにも入らない (群ごと入らないときを含む)、レベルが無い、収集のときの count 以上の番号、
     * レベルを加える・外した後でまだ収集していない。ただし、どのビューにも入らないインスタンスはレベルを選び直さず、
     * 直前に評価したレベルが部品の無いレベルならその番号になる。
     *
     * @param offset  先頭のインスタンス番号
     * @param dst     書き込み先
     * @return        dst
     *
     * @throws RangeError  offset が範囲外、または offset + dst の長さが capacity を超えるとき
     *
     * @internal
     */
    getInstanceLevels( offset: number, dst: Int8Array ): Int8Array
    {
        return this._instance_buffer.readLevels( offset, dst );
    }


    /**
     * 直前の収集で求めた各インスタンスの画面上の誤差を読み出す
     *
     * インスタンスの形の球 (世界半径 r、{@link bounds_margin} 込み) の半径を幾何誤差とした ρ = r · K / max( D, 近面距離 )
     * (Pixels、描画バッファの画素。投影した半径の画素数) を dst に書く。カメラが球の中なら +Infinity。
     * 非表示、群ごとどのビューにも入らない、形の球が無い、レベルが無い、収集のときの count 以上の番号のインスタンスは NaN。
     * レベルを加える・外した後でまだ収集していないときも NaN。
     * 部品の無い最も粗いレベルに確実に入るため、またはどのビューにも入らないため収集で画面上の誤差を求めなかったインスタンスは、この呼び出しで、
     * 収集のときのカメラとインスタンスの変換から同じ式で求める (値は収集で求めたときと同じ)。
     *
     * @param offset  先頭のインスタンス番号
     * @param dst     書き込み先
     * @return        dst
     *
     * @throws RangeError  offset が範囲外、または offset + dst の長さが capacity を超えるとき
     *
     * @internal
     */
    getInstanceScreenErrors( offset: number, dst: Float32Array ): Float32Array
    {
        return this._instance_buffer.readScreenErrors( offset, dst );
    }


    /**
     * 直前の収集で求めた各インスタンスの入りうるビューのマスクを読み出す
     *
     * bit 0 は主カメラ、bit 1 + i は影のカスケード i (`view_mask` と同じ)。描かないインスタンス ({@link getInstanceLevels} が -1 か
     * 部品の無いレベル) は 0。影のカスケードの bit は、同じレベルのほかのインスタンスがすでにそのカスケードに入るとき欠けることがある
     * (影のパスで描くかどうかはレベルごとに決まる)。主カメラに入らないインスタンスで、入るカスケードがすべてそうなら 1 つだけ立つ。
     *
     * @param offset  先頭のインスタンス番号
     * @param dst     書き込み先
     * @return        dst
     *
     * @throws RangeError  offset が範囲外、または offset + dst の長さが capacity を超えるとき
     *
     * @internal
     */
    getInstanceViewMasks( offset: number, dst: Uint8Array ): Uint8Array
    {
        return this._instance_buffer.readViewMasks( offset, dst );
    }


    /**
     * 直前の収集でレベルごとに主描画で描くインスタンス数を読み出す
     *
     * dst[i] にレベル i ({@link levels} の添字) の数を書く。レベルの数より後ろの要素は 0。レベルを加える・外した後でまだ収集していないときも 0。
     *
     * @param dst  書き込み先
     * @return     dst
     *
     * @internal
     */
    getLevelCounts( dst: Int32Array ): Int32Array
    {
        const buffer = this._instance_buffer;
        const n = Math.min( dst.length, this._levels.length );
        for ( let i = 0; i < n; ++i ) {
            dst[i] = buffer.bucketCount( i );
        }
        dst.fill( 0, n );
        return dst;
    }


    /** @internal */
    override _collectRenderables( out: Renderable[], lights: Light[] | null ): void
    {
        if ( !this.visible ) {
            return;
        }
        const scene = this._scene;
        if ( scene !== null ) {
            scene.recordInstancedNode( this, out.length );
            if ( this._collected_scene_id !== scene.scene_id ) {
                this._collected_scene_id = scene.scene_id;
                this._begun_frame = NaN;
                this._selection_serial = -1;
            }
            if ( this._begun_frame !== scene.node_frame ) {
                this._instance_buffer.beginFrame( scene.glenv );
                this._begun_frame = scene.node_frame;
            }
            this._selectAndPack( scene, this._groupState( scene ) );
            this._emitRenderables( scene, out );
        }
        super._collectRenderables( out, lights );
    }


    /**
     * 収集の後でビューだけが変わったとき、現在のビューでレベルを再選択してパッキングし直し、パーツの Renderable を out へ再出力する
     *
     * Scene が、収集のときに {@link Scene.recordInstancedNode} で記録した順に呼ぶ。
     * @internal
     */
    _recollectForViews( scene: Scene, out: Renderable[] ): void
    {
        // 収集の後でインスタンスやレベルが書き換えられていればグループの値も古い
        this._selectAndPack( scene, this._updateGroupState( scene ) );
        this._emitRenderables( scene, out );
    }


    /**
     * LodNode のレベルの見積もりに使うグループ全体のバウンディングスフィアをワールド座標 (GOCS) で out に書き込む (半径は余白込み)
     *
     * カリング用のバウンディングスフィアと異なり、余白が 0 の頂点フックがあってもメッシュのバウンディングスフィアで見積もる。
     * scene の収集ごとに 1 回、収集されていないノードでも、インスタンスの変換または形状が変わっていれば再計算する。
     * @return  グループ全体のバウンディングスフィアがあれば true
     * @internal
     */
    _worldEstimateSphere( scene: Scene, out: Mesh.BoundingSphere ): boolean
    {
        const state = this._groupState( scene );
        if ( state.estimate_serial !== state.serial ) {
            state.estimate_serial = state.serial;
            // カリングの球は配置で書いたインスタンスを緩く包むので、配置があれば見積もりは別に包む
            const buffer = this._instance_buffer;
            const auto = ( state.unbounded_hook || buffer.has_placements ) ? ( this._estimate_auto ??= createAutoSphere() ) : this._auto;
            state.estimate = refreshAutoSphere( auto, buffer, state.has_shape ? state.shape : null, false, false );
        }
        return this._toWorldSphere( state.estimate, state.outer_margin, out );
    }


    /**
     * レベル level のパーツ part (ModelAsset のマテリアルバリアントが {@link _setPartMaterial} に渡す)
     * @internal
     */
    _partSlot( level: number, part: number ): PartSlot
    {
        return this._levels[level].slots[part];
    }


    /**
     * パーツ slot のマテリアルを差し替える (ModelAsset のマテリアルバリアント用)
     *
     * slot のレベルが削除されていれば何もしない (レベル番号が詰まっても、他のレベルのパーツを書き換えない)。
     * @internal
     */
    _setPartMaterial( slot: PartSlot, material: PbrMaterial ): void
    {
        if ( slot.material === material ) return;
        const state = this._levels.find( level => level.slots.includes( slot ) );
        if ( state === undefined ) return;
        slot.material = material;
        slot.renderable.material = material;
        slot.resolved = false;
        state.view = freezeLevel( state.geometric_error, state.bounds_margin, state.slots );
        this._levels_view = Object.freeze( this._levels.map( s => s.view ) );
    }


    /**
     * ピック位置に最も近いインスタンスの番号を求める
     *
     * 直前の収集で部品のあるレベルを選んで主描画に描いたインスタンス (影だけを落とすものは除く) のうち、そのレベルの部品の形に position が最も近いものを選ぶ。
     * 距離はノードの座標系 (m) で測る。部品のメッシュが境界箱を持てば、position を部品のメッシュ座標へ戻して箱に寄せた点をノードの座標系へ移した点との距離
     * (箱の中は 0、同じなら箱の中心との距離) で、持たなければ部品で移した境界球の面からの距離 (球の中は 0、同じなら中心との距離) で比べる。
     * 境界箱も境界球も持たなければ部品の原点との距離で比べる。候補が無ければ undefined。
     * @internal
     */
    override _pickInstance( position: Vector3 ): number | undefined
    {
        if ( this._scene === null ) return undefined;
        const buffer = this._instance_buffer;
        const inv = GeoMath.inverse_A( this.getWorldMatrix( TEMP_WORLD ), TEMP_INV );
        const px = inv[0] * position[0] + inv[4] * position[1] + inv[ 8] * position[2] + inv[12];
        const py = inv[1] * position[0] + inv[5] * position[1] + inv[ 9] * position[2] + inv[13];
        const pz = inv[2] * position[0] + inv[6] * position[1] + inv[10] * position[2] + inv[14];

        const f = buffer.data;
        const stride = buffer.float_stride;
        const inst = TEMP_INSTANCE;
        let best = -1;
        let best_out = Infinity;
        let best_center = Infinity;
        for ( let i = 0, count = buffer.count; i < count; ++i ) {
            const level = buffer.levelOf( i );
            if ( level < 0 || ( buffer.viewMaskOf( i ) & 1 ) === 0 ) continue;
            const b = i * stride;
            // 行優先 3×4 のインスタンス行列を列優先 4×4 へ
            inst[0] = f[b];     inst[4] = f[b + 1]; inst[ 8] = f[b + 2];  inst[12] = f[b + 3];
            inst[1] = f[b + 4]; inst[5] = f[b + 5]; inst[ 9] = f[b + 6];  inst[13] = f[b + 7];
            inst[2] = f[b + 8]; inst[6] = f[b + 9]; inst[10] = f[b + 10]; inst[14] = f[b + 11];
            for ( const slot of this._levels[level].slots ) {
                const m = slot.pre !== null ? GeoMath.mul_AA( inst, slot.pre, TEMP_TO_NODE ) : inst;
                const score = TEMP_SCORE;
                partDistance( m, slot.mesh, px, py, pz, score );
                if ( score[0] < best_out || ( score[0] === best_out && score[1] < best_center ) ) {
                    best = i;
                    best_out = score[0];
                    best_center = score[1];
                }
            }
        }
        return best >= 0 ? best : undefined;
    }


    private _attributeEntry( name: string, method: string ): InstanceBuffer.LayoutEntry
    {
        const entry = this._instance_buffer.layout.attributes.get( name );
        if ( entry === undefined ) {
            throw new Error( "InstancedMeshNode." + method + ": no instance attribute named \"" + name + "\"" );
        }
        return entry;
    }


    private _levelsChanged(): void
    {
        const levels = this._levels;
        this._levels_view = Object.freeze( levels.map( s => s.view ) );
        this._instance_buffer.setLevels( levels.map( s => s.error_used ), levels.map( s => s.slots.length > 0 ? 1 : 0 ), levels.map( s => s.margin_used ) );
        this._max_level_margin = levels.reduce( ( max, s ) => Math.max( max, s.margin_used ), 0 );
        const state = this._group_state;
        state.has_shape = this._shapeSphere( state.shape );
        const costs = this._lod_input.costs = Float64Array.from( levels, s => s.slots.reduce( ( sum, slot ) => sum + slot.mesh.triangle_count, 0 ) );
        this._max_level_triangles = costs.reduce( ( max, cost ) => Math.max( max, cost ), 0 );
        this._markTreeChanged();
    }


    /** @internal */
    override _setScene( scene: Scene | null ): void
    {
        const old_scene = this._scene;
        super._setScene( scene );
        if ( scene !== old_scene && this._levels.some( level => level.slots.some( slot => slot.hook !== null ) ) ) scene?.requestPipelineCheck( this );
    }


    /** @internal */
    override _pipelineCheckParts( scene: Scene, out: PipelineCheckPart[] ): void
    {
        const mirrored = this.world_mirrored;
        for ( const level of this._levels ) {
            for ( const slot of level.slots ) {
                if ( slot.hook === null || !this._resolveSlot( scene, slot ) ) continue;
                const hook = slot.renderable.hook;
                if ( hook === undefined ) continue;
                out.push( { mesh: slot.mesh, material: slot.material, mirrored: mirrored !== slot.pre_mirrored, hook,
                            instance_buffer: this._instance_buffer, model_material: slot.model_material as ModelMaterial,
                            blend: slot.material.alpha_mode === PbrMaterial.AlphaMode.BLEND } );
            }
        }
    }


    /** @internal */
    override _checkGLEnv( glenv: GLEnv ): void
    {
        for ( const level of this._levels ) {
            for ( const slot of level.slots ) {
                checkMeshGLEnv( slot.mesh, glenv, "InstancedMeshNode" );
                slot.hook?.requireSourceFor( glenv.shader_language );
            }
        }
        super._checkGLEnv( glenv );
    }


    /**
     * レベルの 1 インスタンスの部品の三角形数の最大 (三角形の個数。レベルが無ければ 0)
     * @internal
     */
    _maxLevelTriangles(): number
    {
        return this._max_level_triangles;
    }


    private _createSlot( part: Readonly<InstancedMeshNode.Part> ): PartSlot
    {
        if ( !( part.mesh instanceof Mesh ) || !( part.material instanceof PbrMaterial ) ) {
            throw new Error( "InstancedMeshNode.addLevel: each part needs a mesh created by a Scene.create*Mesh() method and a PbrMaterial" );
        }
        checkMeshNotDisposed( part.mesh, "InstancedMeshNode.addLevel" );
        if ( this._scene !== null ) {
            checkMeshGLEnv( part.mesh, this._scene.glenv, "InstancedMeshNode.addLevel" );
        }
        const hook = part.material_hook ?? null;
        if ( hook !== null && !( hook instanceof MaterialHook ) ) {
            throw new Error( "InstancedMeshNode.addLevel: material_hook must be a MaterialHook or null" );
        }
        if ( this._scene !== null ) hook?.requireSourceFor( this._scene.glenv.shader_language );
        const transform = part.transform;
        if ( transform !== undefined && ( transform === null || transform.length !== 16 ) ) {
            throw new Error( "InstancedMeshNode.addLevel: transform must be a 4x4 matrix" );
        }
        const pre = transform !== undefined ? GeoMath.copyMatrix( transform as Matrix, GeoMath.createMatrix() ) : null;
        return {
            mesh: part.mesh,
            material: part.material,
            hook,
            cast_shadows: part.cast_shadows !== false,
            pre,
            pre_mirrored: pre !== null && GeoMath.isMirrored( pre ),
            renderable: {
                mesh: part.mesh,
                material: part.material,
                world_matrix: this._world_matrix,
                mirrored: false,
                bounding_sphere: undefined,
                bounds_margin: 0,
                blend: false,
                transmission: false,
                node: this,
                model_material: null as unknown as ModelMaterial,
                rid_material: null as unknown as ModelMaterial,
                sort_z: 0,
                draw_group: 0,
                cell_x: 0,
                cell_y: 0,
                cell_z: 0,
                merge_group: -1,
                view_sphere: GeoMath.createVector4(),
                screen_error: NaN,
                view_mask: 0,
                instance_pre: pre ?? undefined,
                cast_shadows: part.cast_shadows !== false,
            },
            resolved: false,
            model_material: null,
            rid_material: null,
            hook_hash: null,
            material_version: -1,
            default_mode: null,
            hook_logs_seen: 0,
            hook_logs: 0,
        };
    }


    /** 群の境界球 (ノード座標系) を世界座標 (GOCS) で out に書く (半径は余白 margin 込み)。group が無ければ false */
    private _toWorldSphere( group: Mesh.BoundingSphere | undefined, margin: number, out: Mesh.BoundingSphere ): boolean
    {
        if ( group === undefined ) return false;
        const w = this._world_matrix;
        const c = group.center;
        out.center[0] = w[0] * c[0] + w[4] * c[1] + w[ 8] * c[2] + w[12];
        out.center[1] = w[1] * c[0] + w[5] * c[1] + w[ 9] * c[2] + w[13];
        out.center[2] = w[2] * c[0] + w[6] * c[1] + w[10] * c[2] + w[14];
        out.radius = group.radius * GeoMath.maxAxisScale( w ) + margin;
        return true;
    }


    /** 群の値。今の収集でまだ求めていなければ求める */
    private _groupState( scene: Scene ): GroupState
    {
        const state = this._group_state;
        return ( state.serial === scene.collect_serial ) ? state : this._updateGroupState( scene );
    }


    /** 群の値を今のレベルと余白から求め直す */
    private _updateGroupState( scene: Scene ): GroupState
    {
        const state = this._group_state;
        state.serial = scene.collect_serial;
        state.margin = this._bounds_margin_used;
        state.outer_margin = state.margin + this._max_level_margin;
        this._scanPartHooks( scene, state );
        state.has_shape = this._shapeSphere( state.shape );
        return state;
    }


    /**
     * 部品のフックから、余白 ({@link bounds_margin} とそのレベルの {@link InstancedMeshNode.Level.bounds_margin}) が 0 で頂点を動かすフックがあるか (unbounded_hook) と
     * LOD の入力を読むフックがあるか (reads_lod)、そのうち fade を読むフックがあるか (reads_fade) を state に書く
     */
    private _scanPartHooks( scene: Scene, state: GroupState ): void
    {
        // フックが頂点を動かすとメッシュの境界球の外へ出うる。動かす距離の上限は余白で宣言できる
        const node_bounded = this._bounds_margin_used > 0;
        let unbounded_hook = false;
        let reads_lod = false;
        let reads_fade = false;
        for ( const level of this._levels ) {
            const bounded = node_bounded || level.margin_used > 0;
            for ( const slot of level.slots ) {
                const hook = effectiveHook( slot.hook, slot.material, scene.glenv );
                if ( hook === null ) continue;
                if ( hook.has_vertex && !bounded ) unbounded_hook = true;
                if ( hook.reads_lod ) reads_lod = true;
                if ( hook.reads_fade ) reads_fade = true;
            }
        }
        state.unbounded_hook = unbounded_hook;
        state.reads_lod = reads_lod;
        state.reads_fade = reads_fade;
    }


    /**
     * 1 インスタンスの形を包む球 (インスタンスの座標系) を out に書く
     *
     * 全レベルの全部品のメッシュの境界球を、部品の transform で移して包む。頂点フックの扱いは使う側が決める。
     * 部品が無いか、境界球を持たないメッシュがあれば false。
     */
    private _shapeSphere( out: Mesh.BoundingSphere ): boolean
    {
        out.radius = -1;
        for ( const level of this._levels ) {
            for ( const slot of level.slots ) {
                const sphere = slot.mesh.bounding_sphere;
                if ( sphere === undefined ) return false;
                const pre = slot.pre;
                if ( pre === null ) {
                    unionSphere( out, sphere.center, sphere.radius );
                    continue;
                }
                const c = sphere.center;
                const moved = TEMP_CENTER;
                moved[0] = pre[0] * c[0] + pre[4] * c[1] + pre[ 8] * c[2] + pre[12];
                moved[1] = pre[1] * c[0] + pre[5] * c[1] + pre[ 9] * c[2] + pre[13];
                moved[2] = pre[2] * c[0] + pre[6] * c[1] + pre[10] * c[2] + pre[14];
                unionSphere( out, moved, sphere.radius * maxStretch( pre[0], pre[4], pre[8], pre[1], pre[5], pre[9], pre[2], pre[6], pre[10] ) );
            }
        }
        return out.radius >= 0;
    }


    /** カリングに使う群の境界球 (ノード座標系)。無いときはカリングしない */
    private _groupBoundingSphere(): Mesh.BoundingSphere | undefined
    {
        return this._auto.valid ? this._auto.sphere : undefined;
    }


    /**
     * 群の境界球を求め、カメラ位置とビューの平面をノードローカルへ移し、world 行列・形の球・レベルの選択の入力と共に
     * バッファへレベルの選択と詰め直しを依頼する
     *
     * 群の境界球がどのビューにも入らなければ、インスタンスを 1 つずつ判定せずに全部を捨てる。
     * 主カメラのビューに入らない群は、Scene の統計に群として 1 つ数える。群とインスタンスの球には余白を足す。
     */
    private _selectAndPack( scene: Scene, state: GroupState ): void
    {
        const buffer = this._instance_buffer;
        const shape = state.has_shape ? state.shape : null;
        const cull = !state.unbounded_hook;
        refreshAutoSphere( this._auto, buffer, cull ? shape : null, true, true );

        const lod = this._lod_input;
        const serial = scene.collect_serial;
        const basis = scene.lod_basis_serial;
        if ( basis >= 0 ) {
            // 三角形数の予算で選び直す収集。予算を求めた収集で選んだノードは、そこで優先したレベルをまた優先する
            lod.reselect = this._selection_serial === basis;
            lod.keep_previous = lod.reselect || this._selection_serial === basis - 1;
        }
        else {
            lod.reselect = false;
            lod.keep_previous = this._selection_serial === serial || this._selection_serial === serial - 1;
        }
        // ほかの LodNode の選んだレベルの中なら、そのレベルの三角形数に含めて数える
        lod.histogram = scene.lod_covering ? null : scene.lod_histogram;
        lod.focal_length = scene.frame_focal_length;
        lod.near = scene.frame_near;
        lod.tolerance = scene.lod_tolerance;
        lod.hysteresis = this._hysteresis_used;
        lod.fresh_lod = state.reads_lod;
        lod.frame = scene.node_frame;
        lod.fade_frames = state.reads_fade ? scene.lod_fade_length : 0;
        this._selection_serial = scene.collect_serial;
        this._selection_frame = scene.node_frame;

        const w = this._world_matrix;
        const inv = GeoMath.inverse_A( w, TEMP_INV );
        const cam = scene.frame_camera_position;
        const cx = inv[0] * cam[0] + inv[4] * cam[1] + inv[ 8] * cam[2] + inv[12];
        const cy = inv[1] * cam[0] + inv[5] * cam[1] + inv[ 9] * cam[2] + inv[13];
        const cz = inv[2] * cam[0] + inv[6] * cam[1] + inv[10] * cam[2] + inv[14];

        // 視点空間の平面 n·q + w を q = (gocs_to_view · world) p でノードローカルの p の式へ直す。gocs_to_view は剛体なので値は世界距離のまま
        const m = GeoMath.mul_AA( scene.frame_gocs_to_view, w, TEMP_OBJ_TO_VIEW );
        const views = TEMP_VIEWS;
        CullViews.transform( scene.frame_views, m, views );

        const group = this._groupBoundingSphere();
        const group_mask = ( group !== undefined ) ?
            CullViews.sphereMask( views, group.center[0], group.center[1], group.center[2], group.radius * GeoMath.maxAxisScale( w ) + state.outer_margin ) :
            CullViews.ALL_MASK;
        if ( ( group_mask & 1 ) === 0 ) {
            scene.countCulledGroup();
        }
        if ( group_mask === 0 ) {
            buffer.discardAll();
            return;
        }

        buffer.pack( cx, cy, cz, w, views, group_mask, shape, cull, state.margin, lod );
    }


    /** 読み出し用の値を記録し、レベルごとに詰めたインスタンスがあれば部品ごとの Renderable を出す */
    private _emitRenderables( scene: Scene, out: Renderable[] ): void
    {
        this._beginRecord( scene );
        const state = this._group_state;
        const group = this._groupBoundingSphere();
        const bounds = TEMP_BOUNDS;
        if ( this._toWorldSphere( group, state.outer_margin, bounds ) ) {
            const c = bounds.center;
            this._recordBounds( c[0], c[1], c[2], bounds.radius, scene.screenErrorOfSphere( c[0], c[1], c[2], bounds.radius, bounds.radius ) );
        }

        const buffer = this._instance_buffer;
        if ( buffer.count === 0 ) return;
        const levels = this._levels;
        const mirrored = this.world_mirrored;
        for ( let l = 0; l < levels.length; ++l ) {
            const shadow_count = buffer.bucketShadowCount( l );
            const fade_count = buffer.bucketFadeCount( l );
            if ( shadow_count === 0 && fade_count === 0 ) continue;
            const level_mask = buffer.bucketViewMask( l );
            for ( const slot of levels[l].slots ) {
                const view_mask = slot.cast_shadows ? level_mask : ( level_mask & 1 );
                if ( view_mask === 0 ) continue;
                const drawable = this._resolveSlot( scene, slot );
                if ( slot.hook !== null && slot.hook.log_count !== slot.hook_logs_seen ) {
                    slot.hook_logs_seen = slot.hook.log_count;
                    slot.hook_logs = logHookItems( scene, this, slot.hook, slot.hook_logs );
                }
                if ( !drawable ) continue;
                const renderable = slot.renderable;
                // fade を読まない部品は切り替える前のレベルのレコードを描かない (描くと切り替えた後のレベルにそのまま重なる)
                const fades = ( renderable.hook?.reads_fade === true ) ? fade_count : 0;
                if ( buffer.bucketCount( l ) + fades === 0 && ( view_mask & ~1 ) === 0 ) continue;
                renderable.bounding_sphere = group;
                renderable.bounds_margin = state.outer_margin;
                renderable.model_material = slot.model_material as ModelMaterial;
                renderable.rid_material = slot.rid_material as ModelMaterial;
                // ModelMaterial.isTranslucent と同じ判定
                renderable.blend = slot.material.alpha_mode === PbrMaterial.AlphaMode.BLEND;
                renderable.transmission = !renderable.blend && renderable.model_material.options.has_transmission === true;
                renderable.instance_buffer = buffer;
                renderable.instance_count = buffer.bucketCount( l );
                renderable.instance_shadow_count = shadow_count;
                renderable.instance_fade_count = fades;
                renderable.instance_bucket = l;
                renderable.mirrored = mirrored !== slot.pre_mirrored;
                renderable.view_mask = view_mask;
                renderable.light_receive_mask = this._light_receive_mask;
                this._record_view_mask |= view_mask;
                out.push( renderable );
            }
        }
    }


    /**
     * 部品の variant を、部品のマテリアル・フックと全体の既定の照明に合わせて解決する (変わっていなければ解決済みのものを使う)
     *
     * フックのコンパイル失敗はフック無しで解決し直す。それ以外の失敗はログにし、
     * マテリアル・フック・照明のどれかが変わるまでその部品を描かない。
     * @return  描けるとき true
     */
    private _resolveSlot( scene: Scene, slot: PartSlot ): boolean
    {
        const mode = ModelMaterial.defaultLightingMode( scene );
        if ( slot.resolved && slot.hook_hash === ( effectiveHook( slot.hook, slot.material, scene.glenv )?.hashFor( scene.glenv ) ?? null ) &&
             slot.material_version === slot.material.variant_version && slot.default_mode === mode ) {
            return slot.model_material !== null;
        }
        const layout = this._instance_buffer.layout;
        const resolved = resolveVariantPair( scene, slot.material, slot.hook, hook => {
            const options = meshVariantOptions( scene, slot.mesh, slot.material, hook, this );
            options.has_instancing = true;
            options.instance_layout = layout;
            return options;
        }, this );
        if ( typeof resolved === "string" ) {
            const part = this._partLabel( slot );
            // 描けないのはこの部品だけで、ノードの他の部品は描く
            scene.log( new MaprayError( LogCode.SHADER_ERROR,
                "InstancedMeshNode '" + this.name + "' does not draw " + part + ": " + resolved, { feature: part, target: this } ) );
            slot.model_material = null;
            slot.rid_material = null;
        }
        else {
            slot.model_material = resolved[0];
            slot.rid_material = resolved[1];
            const hook = resolved[0].options.hook;
            if ( hook ) {
                for ( const [ name, size ] of hook.instance_attributes ) {
                    if ( layout.attributes.get( name )?.size === size ) continue;
                    scene.log( new MaprayError( LogCode.MISSING_REFERENCE,
                        "InstancedMeshNode '" + this.name + "' has no instance attribute \"" + name + "\" with "
                        + size + " components; the hook reads 0", { feature: "instance attribute \"" + name + "\"", target: this, source: LogSource.SCENE_GRAPH } ) );
                }
            }
        }
        const effective = effectiveHook( slot.hook, slot.material, scene.glenv );
        slot.renderable.hook = effective ?? undefined;
        slot.resolved = true;
        slot.hook_hash = effective?.hashFor( scene.glenv ) ?? null;
        slot.material_version = slot.material.variant_version;
        slot.default_mode = mode;
        return slot.model_material !== null;
    }


    /** ログで部品を区別する名前 ("level 0 part 1") */
    private _partLabel( slot: PartSlot ): string
    {
        for ( let l = 0; l < this._levels.length; ++l ) {
            const p = this._levels[l].slots.indexOf( slot );
            if ( p >= 0 ) return "level " + l + " part " + p;
        }
        return "a part";
    }

}


namespace InstancedMeshNode {


/**
 * {@link InstancedMeshNode} の生成オプション
 */
export interface Option {

    /** 初期登録する LOD レベルの配列 (配列順に {@link InstancedMeshNode.addLevel} される) */
    levels?: readonly Readonly<Level>[];

    /** LOD レベル切り替えのヒステリシス幅 ({@link InstancedMeshNode.setHysteresis}、既定値: 0.1) */
    hysteresis?: number;

    /**
     * インスタンスごとの名前付きカスタム属性の定義配列 (既定値: 空)
     *
     * 属性名は `^[a-z][a-z0-9]*(_[a-z0-9]+)*$` に一致し、重複せず、かつ予約名 (`color`・`transform`・`screen_error`・`lod_blend`・`level`・`fade`) 以外である必要がある。
     * ノード生成後に属性構成を変更することはできない。属性の成分数の合計は、型ごとに 4 成分の頂点属性スロットへ宣言順にパッキングして最大 2 スロットまで
     * (各属性は同一型のスロットのうち空き成分数が足りる最初のスロットに配置される。`float` と `unorm8` は別スロットとなる)。
     * 例: `float` の `[1, 2, 1]` は 1 スロット、`[4, 4]` は 2 スロットに収まるが、`[4, 4, 1]` は 3 スロットを要するため例外となる。
     */
    attributes?: readonly Readonly<AttributeDescriptor>[];

}


/**
 * {@link InstancedMeshNode} の名前付きカスタム属性の定義
 */
export interface AttributeDescriptor {

    /**
     * 属性名 (`^[a-z][a-z0-9]*(_[a-z0-9]+)*$`、予約名 `color`・`transform`・`screen_error`・`lod_blend`・`level`・`fade` 以外、重複不可)。
     * {@link mapray.MaterialHook} 内では `instance_<name>` として参照できる ({@link mapray.MaterialHook.Option.instance_attributes} で同じ名前と成分数を宣言する)
     */
    name: string;

    /** 成分数 (1 は `float`、2〜4 は `vec2`〜`vec4`) */
    size: 1 | 2 | 3 | 4;

    /** 格納データ型 (既定値: {@link InstancedMeshNode.AttributeType.FLOAT}) */
    type?: AttributeType;

    /**
     * ノード生成時および `capacity` 拡張時に各インスタンスへ設定される初期値 (長さは成分数、既定値はすべて 0)。
     * `FLOAT` は 32 bit 浮動小数点に丸められ、`UNORM8` は 0–1 にクランプしたうえで 1/255 刻みに量子化された値となる
     */
    default?: ArrayLike<number>;

}


/**
 * @enum
 * 名前付きカスタム属性の格納データ型
 */
export const AttributeType = Enum( {

    /** 32 bit 浮動小数点数 (`float`) として保持する */
    FLOAT: "float",

    /** 0–1 にクランプして 8 bit 符号なし正規化整数 (1/255 刻み) として保持し、シェーダからは 0–1 の `float` として参照する */
    UNORM8: "unorm8",

} );

export type AttributeType = EnumType<typeof AttributeType>;


/**
 * {@link InstancedMeshNode} の 1 つの LOD レベル定義
 */
export interface Level {

    /**
     * 幾何誤差 (インスタンスのローカル座標系における m、0 以上の有限値)。そのレベルと最高詳細レベルとの形状誤差の目安を表し、最高詳細レベルでは 0 とする
     *
     * インスタンス変換およびノードのワールド行列にスケールが含まれる場合、エンジンが最大スケール倍率を乗じてワールド空間のメートル単位で評価する。
     */
    geometric_error: number;

    /** このレベルで描画するパーツの配列 (すべて描画される)。空配列のレベルを選択したインスタンスは描画されない */
    parts: readonly Readonly<Part>[];

    /**
     * このレベルのバウンディングスフィアマージン (単位: メートル、0 以上の有限値、既定値: 0)
     *
     * 直前の収集でこのレベルを選択していたインスタンスの視錐台カリングにおいて、形状バウンディングスフィアのワールド半径にノードの {@link mapray.Node.bounds_margin} に加えて加算される。
     * また、描画対象ビューの判定には選択された後のレベルのマージンが使用される。直前の選択レベルを持たないインスタンス (初回収集時、直前に非表示だったもの、
     * {@link mapray.InstancedMeshNode.setHysteresis} により前レベルが維持されない収集時) には全レベルの最大マージンが加算される。
     * なお、スクリーン空間誤差 (距離 D と ρ) の算出および LOD レベルの選択自体にはこのマージンは含まれない
     * (レベルごとのマージン差によって選択レベルが振動するのを防ぐため)。
     *
     * 頂点フックで形状を拡張するレベル (遠方で最小ピクセルサイズを確保するために拡大するマーカなど) に最大拡張距離を設定することで、他の詳細レベルの視錐台カリングを不要に緩めずに済む。
     * 正のマージンを持つレベルのパーツの頂点フックは、ノード自体の `bounds_margin` が 0 であっても変位量が有界であるとみなされ、ノード全体の視錐台カリングを妨げない。
     * いずれのビューにも入らないインスタンスはレベルの再選択を行わないため、直前のレベルのマージンで視錐台外と判定されたインスタンスは、直前のレベルのバウンディングスフィアがビューに入るまで再評価されない。
     * グループ全体のカリング判定および `Node.bounds` には、ノードの `bounds_margin` に全レベルの最大マージンを加算した値が用いられる。
     */
    bounds_margin?: number;

}


/**
 * {@link InstancedMeshNode.shape_sphere} が返す形状バウンディングスフィア
 */
export interface ShapeSphere {

    /** 中心座標 (インスタンスのローカル座標系、単位: メートル) */
    readonly center: Readonly<Vector3>;

    /** 半径 (単位: メートル) */
    readonly radius: number;

}


/**
 * {@link InstancedMeshNode.Level} を構成するパーツ定義
 */
export interface Part {

    /** 描画するメッシュ ({@link Scene.createMesh} 等で生成したもの。それ以外のオブジェクトを指定すると {@link InstancedMeshNode.addLevel} が例外を送出する) */
    mesh: ModelMesh;

    /** マテリアル */
    material: PbrMaterial;

    /** マテリアルフック (既定値: `null`)。頂点変位フック使用時のカリングについては {@link Node.setBoundsMargin} を参照 */
    material_hook?: MaterialHook | null;

    /** シャドウを落とすか (既定値: `true`) */
    cast_shadows?: boolean;

    /** パーツのメッシュ座標系からインスタンスのローカル座標系への変換行列 (単位: メートル、既定値: 単位行列) */
    transform?: Readonly<Matrix>;

}


} // namespace InstancedMeshNode


interface LevelState {
    readonly geometric_error: number;
    readonly bounds_margin: number;
    // 範囲外の値は選択の比較と球の半径を壊すので、内部では 0 として扱う (levels には渡された値を残す)
    readonly error_used: number;
    readonly margin_used: number;
    readonly slots: PartSlot[];
    /** {@link InstancedMeshNode.levels} の要素 */
    view: Readonly<InstancedMeshNode.Level>;
}


/** @internal */
export interface PartSlot {
    readonly mesh: Mesh;
    material: PbrMaterial;
    readonly hook: MaterialHook | null;
    readonly cast_shadows: boolean;
    /** 部品の transform の複製 (無ければ null = 単位行列) と、それが鏡像か */
    readonly pre: Matrix | null;
    readonly pre_mirrored: boolean;
    readonly renderable: Renderable;
    /** 解決済みの variant と、それが前提にしたフックのハッシュ・マテリアルの世代・全体の既定の照明 */
    resolved: boolean;
    model_material: ModelMaterial | null;
    rid_material: ModelMaterial | null;
    hook_hash: string | null;
    material_version: number;
    default_mode: string | null;
    /** hook の log_count のうち見た数と、この GLEnv の logsFor のうち出した数 */
    hook_logs_seen: number;
    hook_logs: number;
}


/** 名前付き属性の宣言を検証し、type と default を埋めた凍結した複製を返す */
function validateAttributes( attributes: readonly Readonly<InstancedMeshNode.AttributeDescriptor>[] ): readonly Readonly<InstancedMeshNode.AttributeDescriptor>[]
{
    if ( !Array.isArray( attributes ) ) {
        throw new Error( "InstancedMeshNode: attributes must be an array" );
    }
    const names = new Set<string>();
    const list = attributes.map( d => {
        const { name, size } = d;
        if ( typeof name !== "string" || !INSTANCE_ATTRIBUTE_NAME.test( name ) || RESERVED_INSTANCE_ATTRIBUTE_NAMES.includes( name ) ) {
            throw new Error( "InstancedMeshNode: attribute name \"" + name + "\" must match ^[a-z][a-z0-9]*(_[a-z0-9]+)*$ and not be reserved" );
        }
        if ( names.has( name ) ) {
            throw new Error( "InstancedMeshNode: attribute name \"" + name + "\" is declared twice" );
        }
        names.add( name );
        if ( !( size === 1 || size === 2 || size === 3 || size === 4 ) ) {
            throw new Error( "InstancedMeshNode: attribute \"" + name + "\" must have 1 to 4 components" );
        }
        const type = d.type ?? InstancedMeshNode.AttributeType.FLOAT;
        if ( type !== InstancedMeshNode.AttributeType.FLOAT && type !== InstancedMeshNode.AttributeType.UNORM8 ) {
            throw new Error( "InstancedMeshNode: attribute \"" + name + "\" has an unknown type: " + type );
        }
        const value = d.default;
        if ( value !== undefined && ( value === null || value.length !== size ) ) {
            throw new Error( "InstancedMeshNode: the default of attribute \"" + name + "\" must have " + size + " components" );
        }
        const copy = Object.freeze( Array.from( { length: size }, ( _, k ) => value?.[k] ?? 0 ) );
        return Object.freeze( { name, size, type, default: copy } );
    } );
    return Object.freeze( list );
}


/** {@link InstancedMeshNode.levels} に出す凍結したレベル */
function freezeLevel( geometric_error: number, bounds_margin: number, slots: readonly PartSlot[] ): Readonly<InstancedMeshNode.Level>
{
    const parts = slots.map( slot => {
        const part: InstancedMeshNode.Part = { mesh: slot.mesh, material: slot.material, material_hook: slot.hook, cast_shadows: slot.cast_shadows };
        if ( slot.pre !== null ) {
            part.transform = GeoMath.copyMatrix( slot.pre, GeoMath.createMatrix() );
        }
        return Object.freeze( part );
    } );
    return Object.freeze( { geometric_error, bounds_margin, parts: Object.freeze( parts ) } );
}


/**
 * ノード座標の点 p の、部品 (メッシュ座標からノード座標への変換 m) の形からの距離を score に書く
 *
 * score[0] は形の外の距離の 2 乗 (中は 0)、score[1] は形の中心との距離の 2 乗で、どちらもノードの座標系 (m)。メッシュが境界箱を持てば
 * p をメッシュ座標へ戻して箱に寄せた点と箱の中心を m でノード座標へ移して、持たなければ m で移した境界球 (無ければ原点) で測る。
 */
function partDistance( m: Matrix, mesh: Mesh, px: number, py: number, pz: number, score: Float64Array ): void
{
    const box = mesh.bounding_box;
    if ( box !== undefined ) {
        const r = GeoMath.inverse_A( m, TEMP_TO_MESH );
        const qx = r[0] * px + r[4] * py + r[ 8] * pz + r[12];
        const qy = r[1] * px + r[5] * py + r[ 9] * pz + r[13];
        const qz = r[2] * px + r[6] * py + r[10] * pz + r[14];
        const lo = box[0], hi = box[1];
        const kx = Math.min( Math.max( qx, lo[0] ), hi[0] );
        const ky = Math.min( Math.max( qy, lo[1] ), hi[1] );
        const kz = Math.min( Math.max( qz, lo[2] ), hi[2] );
        const ox = px - ( m[0] * kx + m[4] * ky + m[ 8] * kz + m[12] );
        const oy = py - ( m[1] * kx + m[5] * ky + m[ 9] * kz + m[13] );
        const oz = pz - ( m[2] * kx + m[6] * ky + m[10] * kz + m[14] );
        const bx = ( lo[0] + hi[0] ) / 2, by = ( lo[1] + hi[1] ) / 2, bz = ( lo[2] + hi[2] ) / 2;
        const cx = px - ( m[0] * bx + m[4] * by + m[ 8] * bz + m[12] );
        const cy = py - ( m[1] * bx + m[5] * by + m[ 9] * bz + m[13] );
        const cz = pz - ( m[2] * bx + m[6] * by + m[10] * bz + m[14] );
        score[0] = ox * ox + oy * oy + oz * oz;
        score[1] = cx * cx + cy * cy + cz * cz;
        return;
    }
    const sphere = mesh.bounding_sphere;
    const c = sphere?.center ?? ORIGIN;
    const dx = px - ( m[0] * c[0] + m[4] * c[1] + m[ 8] * c[2] + m[12] );
    const dy = py - ( m[1] * c[0] + m[5] * c[1] + m[ 9] * c[2] + m[13] );
    const dz = pz - ( m[2] * c[0] + m[6] * c[1] + m[10] * c[2] + m[14] );
    const d2 = dx * dx + dy * dy + dz * dz;
    const radius = ( sphere?.radius ?? 0 ) * maxStretch( m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10] );
    const out = Math.max( Math.sqrt( d2 ) - radius, 0 );
    score[0] = out * out;
    score[1] = d2;
}


// メソッド・補助関数用の一時領域 (同期処理間で共有できる)
const TEMP_WORLD = GeoMath.createMatrix();
const TEMP_INV = GeoMath.createMatrix();
const TEMP_INSTANCE = GeoMath.setIdentity( GeoMath.createMatrix() );
const TEMP_TO_NODE = GeoMath.createMatrix();
const TEMP_TO_MESH = GeoMath.createMatrix();
const TEMP_SCORE = new Float64Array( 2 );
const ORIGIN: Vector3 = GeoMath.createVector3();
const TEMP_BOUNDS: Mesh.BoundingSphere = { center: GeoMath.createVector3(), radius: -1 };
const TEMP_OBJ_TO_VIEW = GeoMath.createMatrix();
const TEMP_VIEWS = CullViews.create();
const TEMP_CENTER = GeoMath.createVector3();


/**
 * acc を、acc と球 (center, radius) の両方を包む最小の球にする (acc.radius < 0 は空)
 * @internal
 */
export function unionSphere( acc: Mesh.BoundingSphere, center: Vector3, radius: number ): void
{
    const a = acc.center;
    if ( acc.radius < 0 ) {
        GeoMath.copyVector3( center, a );
        acc.radius = radius;
        return;
    }
    const dx = center[0] - a[0], dy = center[1] - a[1], dz = center[2] - a[2];
    const d = Math.sqrt( dx * dx + dy * dy + dz * dz );
    if ( d + radius <= acc.radius ) return;
    if ( d + acc.radius <= radius ) {
        GeoMath.copyVector3( center, a );
        acc.radius = radius;
        return;
    }
    const r = ( d + acc.radius + radius ) / 2;
    const t = ( r - acc.radius ) / d;
    a[0] += dx * t;
    a[1] += dy * t;
    a[2] += dz * t;
    acc.radius = r;
}


/**
 * インスタンスの群を包む自動の球と、それを求めたときの 1 インスタンスの形の球と変換の世代
 *
 * 形の球は世代ではなく値で比べる (レベルの追加やメッシュの境界球の書き換えは世代を進めない)。
 */
interface AutoSphere {
    readonly sphere: Mesh.BoundingSphere;
    readonly shape: Mesh.BoundingSphere;
    version: number;
    valid: boolean;
}


function createAutoSphere(): AutoSphere
{
    return {
        sphere: { center: GeoMath.createVector3(), radius: 0 },
        shape: { center: GeoMath.createVector3(), radius: -1 },
        version: -1,
        valid: false,
    };
}


/**
 * 収集 ({@link Scene.collect_serial}) ごとに 1 回求める群の値
 *
 * LodNode の見積もりも同じ収集で読むので、読むたびに全レベルの部品を走査しないようにする。
 */
interface GroupState {
    /** 求めた収集の番号 */
    serial: number;
    /** ノードの bounds_margin (m) */
    margin: number;
    /** ノードの bounds_margin にレベルの余白の最大を足したもの (m)。群の判定・bounds・LodNode の見積もりに使う */
    outer_margin: number;
    /** 余白 0 で頂点を動かすフックを持つ部品があるか */
    unbounded_hook: boolean;
    /** LOD の値を読むフックを持つ部品があるか */
    reads_lod: boolean;
    /** fade を読むフックを持つ部品があるか */
    reads_fade: boolean;
    /** 1 インスタンスの形の球 (has_shape が false なら無効) */
    readonly shape: Mesh.BoundingSphere;
    has_shape: boolean;
    /** LodNode の見積もりの群の境界球 (ノード座標系) と、それを求めた収集の番号 */
    estimate: Mesh.BoundingSphere | undefined;
    estimate_serial: number;
}


function createGroupState(): GroupState
{
    return {
        serial: -1,
        margin: 0,
        outer_margin: 0,
        unbounded_hook: false,
        reads_lod: false,
        reads_fade: false,
        shape: { center: GeoMath.createVector3(), radius: -1 },
        has_shape: false,
        estimate: undefined,
        estimate_serial: -1,
    };
}


/**
 * auto を、インスタンスの変換か形の球 shape が変わったときだけ求め直し、群の球を返す (shape が null なら無い)
 *
 * reselecting と loose は {@link InstanceBuffer.computeBoundingSphere} へ渡す (直後にレベルを選び直すとき true、配置を位置の箱で包むとき true)。
 * 1 つの auto を違う loose で求めるのは、loose が結果を変えない (配置で書いたことが無い) ときだけにする。
 */
function refreshAutoSphere( auto: AutoSphere, buffer: InstanceBuffer, shape: Mesh.BoundingSphere | null, reselecting: boolean, loose: boolean ): Mesh.BoundingSphere | undefined
{
    const cached = auto.shape;
    if ( shape === null ) {
        auto.valid = false;
        cached.radius = -1;
        return undefined;
    }
    const version = buffer.transform_version;
    if ( version !== auto.version || shape.radius !== cached.radius ||
         shape.center[0] !== cached.center[0] || shape.center[1] !== cached.center[1] || shape.center[2] !== cached.center[2] ) {
        GeoMath.copyVector3( shape.center, cached.center );
        cached.radius = shape.radius;
        auto.version = version;
        auto.valid = buffer.computeBoundingSphere( shape.center, shape.radius, auto.sphere, reselecting, loose );
    }
    return auto.valid ? auto.sphere : undefined;
}


/** 選択とカリングに使う幾何誤差・余白 (0 以上の有限値でなければ 0) */
function usedValue( value: number ): number
{
    return ( Number.isFinite( value ) && value >= 0 ) ? value : 0;
}


export default InstancedMeshNode;
