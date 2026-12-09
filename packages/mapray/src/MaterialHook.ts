import GeoMath, { Matrix, Vector3, Vector4 } from "./GeoMath";
import Texture, { SourceImage } from "./Texture";
import type GLEnv from "./GLEnv";
import type Material from "./Material";
import { LogCode, MaprayError, type LogLevel } from "./MaprayError";
import Device from "./gpu/Device";
import UniformBufferFormat, { UniformFormat } from "./gpu/UniformBufferFormat";
import UniformBuffer from "./gpu/UniformBuffer";
import BindGroupLayout from "./gpu/BindGroupLayout";
import type RenderPipeline from "./gpu/RenderPipeline";
import { vec3Last } from "./AtmosphereUniforms";


/**
 * 標準マテリアルのシェーディング処理をカスタマイズするシェーダフック
 *
 * {@link mapray.MeshNode.setMaterialHook} (メッシュノード単位) および
 * {@link mapray.Tiles3DScene.setMaterialHook} (3D Tiles シーン単位) に設定して使用する。
 * 標準シェーダパイプライン（マテリアルサンプリング → `MaterialInputs` 構築 → `material()` →
 * BRDF・大気散乱・直接光・シャドウ計算 → `materialFinal()` → 出力）の所定のフックポイントにユーザー定義の GLSL または WGSL の関数を挿入し、
 * ライティング計算自体を書き換えることなくマテリアル入力・頂点変位・最終出力カラーをカスタマイズできる。
 *
 * ```ts
 * const hook = new mapray.MaterialHook( {
 *     fragment_glsl: `
 *         void material( inout MaterialInputs m ) {
 *             m.baseColor.rgb = mix( m.baseColor.rgb, tint, blend );
 *         }`,
 * } );
 * hook.setVector3( "tint", [1, 0, 0] );
 * hook.setFloat( "blend", 0.5 );
 * mesh_node.setMaterialHook( hook );
 * ```
 *
 * ## WebGL2 と WebGPU
 *
 * {@link mapray.Viewer.Option.backend} が WebGL2 のときは GLSL のソース (`fragment_glsl`・`vertex_glsl`)、WebGPU のときは WGSL のソース
 * (`fragment_wgsl`・`vertex_wgsl`) を使う。一方の言語のソースを与えたステージを WebGPU と WebGL2 の両方で描くには、ステージごとに両言語のソースを指定する。
 * 両言語のソースは同じフックポイントを定義し、同じ入力を参照する。異なる場合は構築時に例外を投げる ({@link mapray.MaterialHook.Option.fragment_wgsl})。
 * 描画に必要な言語のソースがないフックを、シーンに接続済みのノードへ設定するか、そのフックを設定済みのノードをシーンに追加する場合は例外を投げる。
 * {@link mapray.Tiles3DScene.setMaterialHook} に渡した場合も同様。
 *
 * WebGPU ではフックのシェーダの検証が済んでから描画する。検証には数フレームかかる場合がある。
 * WebGL2 は最初のフレームから描画する。コンパイルに失敗したフックの扱いは両バックエンドで同じで、フックなしの標準描画へフォールバックする (後述の「ユーザー uniform」の末尾を参照)。
 *
 * ## fragment: `void material( inout MaterialInputs m )`
 *
 * `MaterialInputs` の全フィールド (座標系・単位):
 *
 * | フィールド | 型 | 内容 |
 * |---|---|---|
 * | `baseColor` | `vec4` | ベースカラー (線形空間 0〜1、ベースカラーテクスチャおよび頂点カラー乗算済み) |
 * | `metallic` | `float` | メタリック係数 (0〜1、メタリック・ラフネステクスチャ乗算済み) |
 * | `roughness` | `float` | ラフネス係数 (0〜1、メタリック・ラフネステクスチャ乗算済み) |
 * | `emissive` | `vec3` | 自己発光カラー (線形空間、エミッシブテクスチャ乗算済み。ライティング計算後に加算される) |
 * | `normal` | `vec3` | シェーディング法線 (GOCS、単位ベクトル、法線マップ適用後) |
 * | `occlusion` | `float` | アンビエントオクルージョン係数 (0〜1、1 = 遮蔽なし、`strength` 適用後) |
 * | `position` | `vec3` | フラグメント位置 (ビュー空間、m) |
 * | `altitude` | `float` | 楕円体高の近似値 (m、`length(GOCS 位置) - 地球半径`) |
 * | `texcoord` | `vec2` | テクスチャ座標 (`TEXCOORD_0`) |
 * | `frag_coord` | `vec2` | フラグメントの位置 (px、原点は描画バッファの左上、ピクセル中心は各軸 +0.5。読み取り専用) |
 * | `screen_error` | `float` | スクリーン空間誤差 (Pixels、描画バッファのピクセル単位。後述の「LOD の入力」を参照) |
 * | `lod_blend` | `float` | LOD レベル遷移の進行度 (0〜1。後述の「LOD の入力」を参照) |
 * | `fade` | `float` | LOD レベル切り替え時のフェード進行度 (−1〜1。後述の「LOD の入力」を参照) |
 * | `instance_<name>` | `float` / `vec2` / `vec3` / `vec4` | {@link mapray.MaterialHook.Option.instance_attributes} で宣言したインスタンス属性 (後述の「インスタンス属性」を参照) |
 * | `custom0` / `custom1` | `vec4` | 頂点フックが `VertexInputs` の同名フィールドに書き込んだ値の補間値 (読み取り専用。後述の「頂点からフラグメントへ渡す値」を参照) |
 *
 * このフックは BRDF・大気散乱・直接光・シャドウ計算の直前に実行され、変更後の値がそのまま
 * 標準のライティング計算に入力される。Unlit マテリアル ({@link mapray.PbrMaterial.unlit})
 * はライティングを行わないため `material` は呼び出されない (`materialFinal` は呼び出される)。
 *
 * ## fragment: `void materialFinal( inout FinalInputs f )`
 *
 * ライティング・大気散乱 (空気遠近)・シャドウ・自己発光をすべて合成した後、カラーバッファへ出力する直前のカラーを書き換えるフックポイント。
 * フラグメントシェーダソース内で定義された関数名によってフックポイントが判定され、`material` と `materialFinal` の両方を定義することもできる
 * (どちらの関数定義も見つからない場合は `material` として呼び出される)。関数内で `discard` を使用してもよい。
 *
 * | フィールド | 型 | 内容 |
 * |---|---|---|
 * | `color` | `vec3` | 出力カラー。HDR パイプライン有効時は線形 HDR 値 (後段で露出・トーンマッピング・出力ガンマが適用される)。HDR パイプラインを通らない直接描画時はトーンマッピングおよび出力ガンマ適用後の表示色 (0〜1) |
 * | `alpha` | `float` | 出力アルファ。`BLEND` マテリアルではアルファブレンドに使用される。描画順序のソートおよびブレンドの有効・無効はマテリアルの `alpha_mode` に従う |
 * | `screen_error` | `float` | 後述の「LOD の入力」と同じ値 (読み取り専用) |
 * | `lod_blend` | `float` | 後述の「LOD の入力」と同じ値 (読み取り専用) |
 * | `level` | `int` | 後述の「LOD の入力」と同じ値 (読み取り専用) |
 * | `fade` | `float` | 後述の「LOD の入力」と同じ値 (読み取り専用) |
 * | `position` | `vec3` | フラグメント位置 (ビュー空間、m、読み取り専用) |
 * | `frag_coord` | `vec2` | `MaterialInputs` の同名フィールドと同じ値 (読み取り専用) |
 * | `custom0` / `custom1` | `vec4` | `MaterialInputs` の同名フィールドと同じ値 (読み取り専用) |
 * | `instance_<name>` | `float` / `vec2` / `vec3` / `vec4` | `MaterialInputs` の同名フィールドと同じ値 (読み取り専用) |
 *
 * 描画出力に反映されるのは変更後の `color` と `alpha` のみであり、他のフィールドを変更しても描画には影響しない。
 * メインカラーパスでのみ実行され、ピック (RID) パスおよびシャドウ深度パスでは実行されない。そのため `discard` したフラグメントもピック判定およびシャドウ投影の対象となる。
 * Unlit マテリアルや 3D Tiles ({@link mapray.Tiles3DScene.setMaterialHook}) にも適用される (3D Tiles における LOD 入力およびインスタンス属性は 0 となる)。
 * {@link MaterialHook.lodFade} はこのフックポイントを利用して、LOD 遷移前後の 2 つのレベルをスクリーンドアディザリングでクロスフェードするフックを生成する。
 *
 * ## vertex: 3 つのフックポイント
 *
 * 頂点変位 (World Position Offset 相当) を行うフック。頂点シェーダソース内で定義された関数名によってフックポイントが判定され、定義された関数のみが呼び出される。
 * いずれも `void 関数名( inout VertexInputs v )` のシグネチャを持ち、どの定義も見つからない場合は `materialVertex` として呼び出される
 * (関数定義が存在しない場合はコンパイルエラーとなり、フックなしの描画へフォールバックする)。
 *
 * | 関数 | 呼び出し位置 | `position` (m) | `normal` | 主な用途 |
 * |---|---|---|---|---|
 * | `materialVertexMesh` | モーフ・スキニングの後、パーツの変換行列 ({@link mapray.InstancedMeshNode.Part.transform}) およびインスタンス行列の適用前 | メッシュのローカル空間 | `position` と同じ空間 | パーツ固有の軸まわりの回転 (車輪の回転など) |
 * | `materialVertex` | インスタンス行列の適用後 | ノードのローカル空間 | `position` と同じ空間 | ノード空間で定義される変位場 (群全体の揺れやノード内座標に応じた変位など) |
 * | `materialVertexWorld` | ノードのワールド変換の適用後 | GOCS | GOCS | ワールド座標で定義される変位場 (複数ノード間で位相を連続させたい波など) |
 *
 * - 複数のフック関数を定義した場合は `materialVertexMesh` → `materialVertex` → `materialVertexWorld` の順に、同じ `VertexInputs` を
 *   引き継いで呼び出される (`position` と `normal` は各フックポイント間で次の座標系へ変換される)。最終的な頂点座標・法線には最後のフックポイントの出力が使用される。
 * - インスタンス描画を行わない {@link mapray.MeshNode} および 3D Tiles ではインスタンス行列が存在しないため、メッシュ空間とノード空間は一致する。
 * - 3D Tiles では `materialVertexMesh` と `materialVertex` の `position` はタイルの箱の空間 (m) となる。原点はタイルの `boundingVolume` の箱の中心、
 *   軸は箱の 3 軸 (`box` の 3 つの半軸の順) の向きである。`region` のタイルでは region の中心の東・北・上、`sphere` のタイルではタイルの `transform` の軸に沿う箱となる。
 *   `normal` はすべてのフックポイントで GOCS となる (タイル読み込み時に回転済み)。
 * - `materialVertexWorld` の `position` は地球中心原点の GOCS 座標を単精度浮動小数点 (`float`) で保持するため、地表付近では 0.25〜0.5 m 程度の量子化誤差が生じる。
 *   この座標から直接計算する変位場 (ワールド座標に基づく波の位相など) もこの精度の影響を受ける。エンジンは変更前後の差分を変位として元の頂点座標に加算するが、差分計算も
 *   `float` で行われるため、WebGPU では加算される変位自体もこの精度に丸められる (WebGL2 では GPU による)。微細な頂点変位を正確に与える場合は `materialVertex` を使用すること。
 * - 頂点接線 (`TANGENT`) はフックの影響を受けない。法線を回転させるフックでは、法線マップの接空間がシェーディング法線と厳密には一致しなくなる。
 *
 * メインカラーパス・ピック (RID) パス・シャドウ深度パスで同じ頂点フックが実行されるため、変位後の形状がピック判定とシャドウにそのまま反映される
 * (ただし 3D Tiles のシャドウ深度パスでは頂点フックは実行されない)。フラグメントフックはシャドウ深度パスでは実行されない (フラグメントフックによるアルファ変更や `discard` は
 * シャドウ形状には反映されない)。視錐台カリングのバウンディングスフィアは頂点変位に自動追従しないため、頂点を変位させるフックを設定したノードには
 * {@link mapray.Node.setBoundsMargin} で最大変位量以上のマージンを設定すること (未設定の場合、そのノードの視錐台カリングは無効化される)。
 *
 * `VertexInputs` の全フィールド:
 *
 * | フィールド | 型 | 内容 |
 * |---|---|---|
 * | `position` | `vec3` | 頂点位置 (各フックポイントの座標系、m。上の表を参照) |
 * | `normal` | `vec3` | 頂点法線 (各フックポイントの座標系。上の表を参照) |
 * | `texcoord` | `vec2` | テクスチャ座標 (`TEXCOORD_0`)。変更後の値がフラグメントシェーダに渡される |
 * | `screen_error` | `float` | スクリーン空間誤差 (Pixels、描画バッファのピクセル単位。後述の「LOD の入力」を参照) |
 * | `lod_blend` | `float` | LOD レベル遷移の進行度 (0〜1。後述の「LOD の入力」を参照) |
 * | `level` | `int` | 選択された LOD レベルのインデックス (後述の「LOD の入力」を参照) |
 * | `fade` | `float` | LOD レベル切り替え時のフェード進行度 (−1〜1。後述の「LOD の入力」を参照) |
 * | `instance_<name>` | `float` / `vec2` / `vec3` / `vec4` | {@link mapray.MaterialHook.Option.instance_attributes} で宣言したインスタンス属性 (後述の「インスタンス属性」を参照) |
 * | `custom0` / `custom1` | `vec4` | フラグメントシェーダへ補間して渡す任意のユーザーデータ (初期値 0、どの頂点フックポイントからも書き込み可能。後述の「頂点からフラグメントへ渡す値」を参照) |
 *
 * ## 頂点からフラグメントへ渡す値
 *
 * 頂点フックで `v.custom0` / `v.custom1` に書き込んだ値は、プリミティブ上で線形補間されてフラグメントフックの `m.custom0` / `m.custom1` (および `f.custom0` / `f.custom1`) に渡される。
 * 頂点フックが存在し、かつフラグメントシェーダソースのコメント外に `.custom0` / `.custom1` の参照が存在する場合にのみ対応する varying 変数が生成される
 * (参照が存在しない場合は 0 となる)。
 *
 * ## LOD の入力
 *
 * - {@link mapray.InstancedMeshNode} のパーツ: インスタンスごとの値が格納される。`screen_error` は
 *   インスタンスのスクリーン空間誤差 (Pixels。ただし `+Infinity` は `float` の最大値、`NaN` は 0 に変換される。
 *   カメラがインスタンスのバウンディングスフィア内にある場合は `float` の最大値、バウンディングスフィアを持たない場合は 0)、`level` は
 *   インスタンスに選ばれた LOD レベルの番号、`lod_blend` は `clamp( 2ρ' / τ − 1, 0, 1 )`
 *   (ρ' は選択されたレベルのスクリーン空間誤差 `δ · s · K / max( D, near )`、τ は許容誤差 `1 ×` {@link mapray.Scene.lod_factor} (Pixels) で、
 *   {@link mapray.LodNode.lod_blend} と同じ定義。バウンディングスフィアを持たない場合は 0)。
 * - それ以外のノード: `screen_error` はノードの `Node.screen_error` (存在しない場合は 0、カメラがバウンディングスフィア内にある場合は
 *   `float` の最大値)。頂点フックを持ちバウンディングマージンが 0 のノードはバウンディングスフィアが無効となるため `screen_error` は 0 になる
 *   ({@link mapray.Node.setBoundsMargin} でマージンを設定すると算出される)。`lod_blend` と `level` は最も近い祖先の
 *   {@link mapray.LodNode} の {@link mapray.LodNode.lod_blend} および {@link mapray.LodNode.current_level}
 *   (祖先に {@link mapray.LodNode} が存在しない場合は 0)。
 * - 3D Tiles ({@link mapray.Tiles3DScene.setMaterialHook}) では常に 0 となる。
 *
 * `fade` は LOD レベル切り替え時のフェード進行度であり、レベルが切り替わったフレームから {@link mapray.Scene.lod_fade_frames} (= F) フレームの間のみ非 0 となる。
 * 遷移後の新レベルでは `t = (切り替え後の経過フレーム数 + 1) / F` (`0 < t ≤ 1`)、遷移前の旧レベルでは `−t`、フェード期間外では `0` となる
 * (`InstancedMeshNode` のパーツでは `t` は 1/1024 刻みに量子化され、0 には丸められない)。
 * フェード期間中、エンジンはメインカラーパスにおいて遷移前の旧レベルも描画する (ピック (RID) パスおよびシャドウ深度パスでは旧レベルは描画されない)。
 * {@link mapray.InstancedMeshNode} のパーツでは旧レベルのパーツのうち `fade` を参照するフックを持つものを、
 * {@link mapray.LodNode} では旧レベルのサブツリー内の {@link mapray.MeshNode} のうち `fade` を参照するフックを持つものを描画する
 * (`fade` には、当該ノードを含むレベルがフェード中の最も近い祖先の `LodNode` の値が渡される)。`fade` を参照するフックを持たないものは旧レベルとしては描画されない。
 * 遷移前の旧レベルを描画する際の `lod_blend` および `level` には旧レベルの値が渡される。
 *
 * フラグメントシェーダにおける `level` は `materialFinal` の `FinalInputs` にのみ含まれる (`MaterialInputs` には含まれない)。
 *
 * これらの値は描画直前のトラバーサルで算出される。シェーダソースのコメント外に `.screen_error`・`.lod_blend`・`.level`・`.fade` の参照が存在するフックにのみ
 * 値が供給される (参照しないフックでは 0)。{@link mapray.InstancedMeshNode} のパーツがこれらを参照するフックを持つ場合、
 * 単一レベルであっても LOD 判定入力 (カメラ位置など) が変化したフレームではインスタンスレコードが再構築される。
 *
 * ## インスタンス属性
 *
 * {@link mapray.MaterialHook.Option.instance_attributes} で属性名と成分数を宣言すると、`v.instance_<name>` および
 * `m.instance_<name>` として参照できる。値は {@link mapray.InstancedMeshNode.Option.attributes} で同じ名前・成分数を
 * 宣言したノードに {@link mapray.InstancedMeshNode.setInstanceAttribute} で設定した値となり、非インスタンス描画時や
 * 対象の属性を持たないノードでは 0 となる。
 *
 * ## ユーザー uniform
 *
 * {@link setFloat} / {@link setVector3} / {@link setVector4} / {@link setTexture} で
 * 名前と値を登録すると、対応する GLSL の uniform 宣言がエンジンによって自動生成される (シェーダソース内に
 * uniform 宣言を記述する必要はない)。値の変更は次フレームの描画から反映される。ユーザーテクスチャは最大 2 枚まで登録可能。
 * uniform 名は有効な GLSL 識別子である必要があり、`gl_` / `webgl_` / `_webgl_` / `mapray_` / `u_` / `MAPRAY_` / `HAS_MATERIAL_HOOK` で始まる名前、`__` を含む名前、
 * エンジンが生成する構造体の名前 (`MaterialInputs` / `VertexInputs` / `FinalInputs`)、および GLSL ES 3.00 の予約語 (`float` など) は使用できない (指定時は例外を送出する)。
 * 同一の uniform 名を数値 uniform とテクスチャの両方に登録することはできず、一方に登録済みの名前を他方に指定した場合は例外を送出する。
 * WGSL のソース (`fragment_wgsl`・`vertex_wgsl`) を指定したフックでは、数値 uniform の名前に WGSL のキーワード・予約語 (`let`・`type` など) と `_` も使用できない
 * (指定時は例外を送出する)。ユーザーテクスチャの名前は、WGSL では下記の接頭辞の付いた変数名になるため、この制限を受けない。
 *
 * WGSL のソースでは、数値 uniform `<名前>` は `u_hook.<名前>`、ユーザーテクスチャ `<名前>` はテクスチャ `u_hook_texture_<名前>` と
 * サンプラ `u_hook_sampler_<名前>` として参照する (例: `textureSample( u_hook_texture_albedo, u_hook_sampler_albedo, uv )`)。
 *
 * mapray はすべてのシェーダに `MAPRAY_` で始まるマクロを定義するため、フックの GLSL ソースでは `MAPRAY_` で始まる識別子を使用しないこと
 * (関数名・変数名・マクロ名のいずれも、mapray のマクロと同じ名前になるとソースが置き換わり、コンパイルに失敗するか意図しない描画になる)。
 *
 * 同一の `MaterialHook` インスタンスを複数のノードやシーンで共有しても、シェーダプログラムは
 * フックの構成種別ごとにキャッシュされる (シェーダソース・uniform 宣言・インスタンス属性宣言がキャッシュキーとなる)。
 * シェーダのコンパイルに失敗した場合はフックなしの標準描画へフォールバックし、
 * コンパイルエラー全文を {@link mapray.Viewer.addEventListenerForLog} にフック使用ノード単位で通知する。
 * 登録された uniform の名前と型の組み合わせが変化した場合は、次回描画時に再コンパイルされる (uniform 登録時に宣言が追加されるため、シェーダソースが参照する uniform を後から登録した場合も登録後は正常に描画される)。
 */
class MaterialHook {

    /** ユーザーテクスチャの上限 @internal */
    static readonly MAX_TEXTURES = 2;


    private readonly _glsl: LanguageSources;

    private readonly _wgsl: LanguageSources;

    // 利用者が WGSL のソースを渡したか。LOD フェードのコードを追加する前の入力で判定する。
    private _user_wgsl: boolean;

    // ステージごとの判定に使う言語のソース (両方の言語のステージは判定が一致する)
    private readonly _agreed: { readonly fragment: LanguageSources, readonly vertex: LanguageSources };

    private readonly _uniforms: Map<string, UniformEntry>;

    private readonly _textures: Map<string, TextureEntry>;

    // 直前に hashFor を呼んだ GLEnv とそのバリアント ID。uniform の名前と型の組が変わるか、releaseContext でその GLEnv を解放すると null に戻る
    private _hash_glenv: GLEnv | null;

    private _variant: VariantRecord | null;

    // GLEnv ごとのバリアントの記録。uniform の名前と型の組が変わると再生成する
    private _variants: WeakMap<GLEnv, VariantRecord>;

    // 直前に isBrokenFor / markCompileFailed を呼んだ GLEnv と、その GLEnv でフックを使用できない理由。uniform の名前と型の組が変わると null に戻る
    private _error_glenv: GLEnv | null;

    private _compile_error: string | undefined;

    // 他の GLEnv のフォールバック原因。2 つ目の GLEnv が現れたときのみ生成する (単一の Viewer で描画する場合は参照比較のみで済ませる)
    private _compile_errors: WeakMap<GLEnv, string | undefined> | null;

    private _disposed: boolean;

    // フックはシーンを持たないため、ログを GLEnv ごとに保持しておき、その GLEnv で描画するノードが自身を対象として送出する。
    // WeakMap で弱参照保持するのは、破棄された Viewer の GLEnv がフックから強参照され続けるのを防ぐため
    private readonly _logs: WeakMap<GLEnv, HookLogItem[]>;

    private _log_count: number;

    // 宣言順の [名前, 成分数]
    private readonly _instance_attributes: readonly ( readonly [ string, number ] )[];

    private _value_version: number;

    // uniform_format の結果。宣言が変わると undefined に戻す
    private _uniform_format: UniformBufferFormat | null | undefined;

    // GLEnv ごとのユーザー uniform のブロック。releaseContext で GLEnv の参照を手放す
    private readonly _uniform_buffers: Map<GLEnv, UniformBuffer>;


    /**
     * @param options  フックのソース (fragment_glsl / vertex_glsl / fragment_wgsl / vertex_wgsl の少なくとも 1 つ) とインスタンス属性の宣言
     *
     * @throws TypeError  fragment_glsl・vertex_glsl・fragment_wgsl・vertex_wgsl が文字列でも undefined でもないとき
     * @throws Error  instance_attributes が配列でない、名前が `^[a-z][a-z0-9]*(_[a-z0-9]+)*$` に合わない・予約名・重複
     *                (`color`・`transform`・`screen_error`・`lod_blend`・`level`・`fade`) のとき、成分数が 1〜4 の整数でないとき、
     *                同じステージの GLSL と WGSL のソースが定義するフックポイントまたは参照する入力 (`.custom0`・`.custom1`・LOD の入力・`.fade`) が異なるとき
     */
    constructor( options: MaterialHook.Option = {} )
    {
        this._glsl = parseSources( GLSL, checkSource( options.fragment_glsl, "fragment_glsl" ), checkSource( options.vertex_glsl, "vertex_glsl" ) );
        this._wgsl = parseSources( WGSL, checkSource( options.fragment_wgsl, "fragment_wgsl" ), checkSource( options.vertex_wgsl, "vertex_wgsl" ) );
        this._agreed = agreedSources( this._glsl, this._wgsl );
        this._user_wgsl = options.fragment_wgsl !== undefined || options.vertex_wgsl !== undefined;
        this._instance_attributes = validateInstanceAttributes( options.instance_attributes === undefined ? [] : options.instance_attributes );
        this._value_version = 0;
        this._uniform_format = undefined;
        this._uniform_buffers = new Map();
        this._uniforms = new Map();
        this._textures = new Map();
        this._hash_glenv = null;
        this._variant = null;
        this._variants = new WeakMap();
        this._error_glenv = null;
        this._compile_error = undefined;
        this._compile_errors = null;
        this._disposed = false;
        this._logs = new WeakMap();
        this._log_count = 0;
    }


    /**
     * LOD 遷移時に遷移前後の 2 つの LOD レベルをスクリーンドアディザリングでクロスフェードさせるフックを生成する
     *
     * このフックは `fade` を参照するため (「LOD の入力」を参照)、LOD レベルが切り替わったフレームから {@link mapray.Scene.lod_fade_frames} フレームの間、
     * エンジンは遷移後の新レベル (`fade = t`) と遷移前の旧レベル (`fade = −t`) の両方をメインカラーパスで描画する
     * ({@link mapray.InstancedMeshNode} のパーツおよび {@link mapray.LodNode} のレベル内の {@link mapray.MeshNode}。`t` はフレームごとに `1 / lod_fade_frames` から `1` へ進む)。
     * `materialFinal` において、スクリーン空間の 4×4 順序付きディザ (Bayer 行列) の閾値 `b = (k + 0.5) / 16` (`k = 0〜15`) を用い、
     * 遷移後の新レベルでは `b ≥ t` のピクセルを、遷移前の旧レベルでは `b < t` のピクセルを `discard` する。
     * 両レベルが重なる領域では各ピクセルがいずれか一方のレベルのみによって描画されるため、ピクセルの欠けや二重描画が生じない
     * (互いの深度比較に干渉せず、一方のレベルのみが覆うシルエット差分領域はそのレベルの不透明度に応じた割合で描画される)。
     * 描画されるピクセルの割合は新レベルが `t`、旧レベルが `1 − t` となり、フェード期間外 (`fade = 0`) では全ピクセルが描画される。
     * 旧レベルは `t = 1` のフレームで全ピクセルが破棄され、次フレーム以降は描画対象から外れる (`lod_blend` は使用しない)。
     *
     * 描画負荷: フェード期間中のインスタンスやノードは新旧 2 つのレベルを描画するため、頂点処理およびフラグメント処理が約 2 倍になる。
     * また、フェード進行中は旧レベルのインスタンスレコードが毎フレーム再構築され、シャドウマップの再生成が発生する場合がある。
     * `materialFinal` はメインカラーパスでのみ実行されるため、ピック (RID) パスおよびシャドウ深度パスはフェード期間中も切り替え直後から新レベルのみで処理され、`discard` されたピクセルもピックおよびシャドウの対象となる。
     * アルファブレンドを使用しないため不透明 (`OPAQUE`・`MASK`) マテリアルに適している。`BLEND` マテリアルでは新旧レベルがピクセルを排他的に分担するだけで、
     * 背景とのアルファブレンドや描画順序は変化しない。遷移前後の両方のレベルにこのフックを設定すること (新レベルのみに設定すると、
     * フェード期間中に旧レベルが描画されずディザパターンの隙間が生じる)。
     *
     * @param options  ディザフェードと併用するフックのオプション (既定値は空)。`fragment_glsl`・`fragment_wgsl` に `material` 関数、`vertex_glsl`・`vertex_wgsl` に頂点フック関数を定義できる。
     *                 `fragment_glsl`・`fragment_wgsl` に `materialFinal` を定義することはできない (`lodFade` が定義するため)。
     *                 `fragment_glsl` と `fragment_wgsl` の一方だけを指定した場合、`materialFinal` は指定した言語のソースにだけ追加される。
     * @return         生成されたフック (同一ソースのフックとはシェーダプログラムを共有する)
     *
     * @throws Error  `options.fragment_glsl` または `options.fragment_wgsl` が `materialFinal` を定義している場合、または `options` が {@link MaterialHook} コンストラクタの制約を満たさない場合
     *                (`materialFinal` を追加した後のソースで、同じステージの GLSL と WGSL のソースのフックポイントと参照する入力が一致することを含む)
     */
    static lodFade( options: MaterialHook.Option = {} ): MaterialHook
    {
        const glsl = checkSource( options.fragment_glsl, "fragment_glsl" );
        const wgsl = checkSource( options.fragment_wgsl, "fragment_wgsl" );
        for ( const [ source, language, name ] of [ [ glsl, GLSL, "fragment_glsl" ], [ wgsl, WGSL, "fragment_wgsl" ] ] as const ) {
            if ( language.fragment_points[FRAGMENT_POINT_FINAL].test( stripComments( source ) ) ) {
                throw new Error( `MaterialHook.lodFade: options.${name} must not define materialFinal` );
            }
        }
        // 片方の言語だけに `material` が定義されている場合、もう片方に `materialFinal` だけを追加すると、未定義の `material` を使わずに描画できてしまう。
        const neither = glsl === undefined && wgsl === undefined;
        const hook = new MaterialHook( { ...options,
                                         fragment_glsl: ( glsl !== undefined || neither ) ? ( glsl ?? "" ) + LOD_FADE_FRAGMENT : undefined,
                                         fragment_wgsl: ( wgsl !== undefined || neither ) ? ( wgsl ?? "" ) + LOD_FADE_FRAGMENT_WGSL : undefined } );
        hook._user_wgsl = wgsl !== undefined || options.vertex_wgsl !== undefined;
        return hook;
    }


    /**
     * ユーザーテクスチャの GPU リソースを解放し、{@link setTexture} に渡された画像への参照を手放す
     *
     * 使い終えたフックで呼び出すこと。一度描画に使用したフックは、呼び出さずに参照を手放しても、描画した Viewer が破棄されるまで
     * テクスチャと画像を保持し続ける。
     *
     * 解放後は {@link setTexture} の呼び出しが例外を送出するようになり、登録済みテクスチャの再生成およびバインドは行われない。
     * フックのシェーダおよび数値 uniform はそのまま描画に使用できる。二重呼び出しは無視される。
     */
    dispose(): void
    {
        if ( this._disposed ) {
            return;
        }
        this._disposed = true;
        for ( const entry of this._textures.values() ) {
            releaseTextures( entry );
            entry.image = null;
        }
        for ( const buffer of this._uniform_buffers.values() ) {
            buffer.destroy();
        }
        this._uniform_buffers.clear();
    }


    /**
     * `float` 型のユーザー uniform を設定する
     *
     * @param name   GLSL 内で参照する uniform 名。マテリアルのプリプロセッサマクロ (`HAS_SKIN`・`DOUBLE_SIDED`・`UNLIT` など) と同じ名前は使えない (そのマテリアルの描画はフックなしへフォールバックし、`shader_error` をログに通知する)
     * @param value  設定する値
     *
     * @throws Error  `name` が有効な GLSL 識別子でない場合、エンジンが予約する名前・WGSL のソースを指定したフックで使えない名前 (クラスの説明の「ユーザー uniform」) の場合、またはテクスチャとして登録済みの場合
     */
    setFloat( name: string, value: number ): void
    {
        this._setValue( name, "float", value );
    }


    /**
     * `vec3` 型のユーザー uniform を設定する
     *
     * @param name   GLSL 内で参照する uniform 名。マテリアルのプリプロセッサマクロ (`HAS_SKIN`・`DOUBLE_SIDED`・`UNLIT` など) と同じ名前は使えない (そのマテリアルの描画はフックなしへフォールバックし、`shader_error` をログに通知する)
     * @param value  設定する値 (設定時にコピーされる)
     *
     * @throws Error  `name` が有効な GLSL 識別子でない場合、エンジンが予約する名前・WGSL のソースを指定したフックで使えない名前 (クラスの説明の「ユーザー uniform」) の場合、またはテクスチャとして登録済みの場合
     */
    setVector3( name: string, value: Vector3 ): void
    {
        this._setValue( name, "vec3", value );
    }


    /**
     * `vec4` 型のユーザー uniform を設定する
     *
     * @param name   GLSL 内で参照する uniform 名。マテリアルのプリプロセッサマクロ (`HAS_SKIN`・`DOUBLE_SIDED`・`UNLIT` など) と同じ名前は使えない (そのマテリアルの描画はフックなしへフォールバックし、`shader_error` をログに通知する)
     * @param value  設定する値 (設定時にコピーされる)
     *
     * @throws Error  `name` が有効な GLSL 識別子でない場合、エンジンが予約する名前・WGSL のソースを指定したフックで使えない名前 (クラスの説明の「ユーザー uniform」) の場合、またはテクスチャとして登録済みの場合
     */
    setVector4( name: string, value: Vector4 ): void
    {
        this._setValue( name, "vec4", value );
    }


    /**
     * `sampler2D` 型のユーザーテクスチャを設定する
     *
     * 指定した画像から生成された GPU テクスチャはこのフックが所有する (複数の Viewer で共有すると Viewer ごとに生成する)。既存の `name` に
     * 別の画像オブジェクトを指定するとテクスチャを差し替える。同一の画像オブジェクトを再指定した場合はテクスチャを再生成しないため、
     * `HTMLCanvasElement` の内容を描き換えて更新したい場合は新しいキャンバスまたは `ImageBitmap` を渡すこと。
     * 登録可能なテクスチャは最大 2 枚までで、上限を超えた場合は例外を送出する。
     *
     * テクセルは sRGB デコードなしの生値 (`RGBA`) としてサンプリングされる (sRGB 画像を線形空間で扱う場合はシェーダ側で変換する)。画像は上下反転してアップロードされる。
     * アルファは RGB に乗算せずに転送する (WebGL2 では `UNPACK_PREMULTIPLY_ALPHA_WEBGL` が `false`、WebGPU では `copyExternalImageToTexture` の既定の `premultipliedAlpha: false`)。ただし WebGL2 では `ImageBitmap` にこの設定が効かず、生成時の `premultiplyAlpha` の結果がそのまま載る。乗算しない値を渡すには `createImageBitmap( source, { premultiplyAlpha: "none" } )` で生成すること (既定の `"default"` ではブラウザによって乗算される)。
     *
     * @param name   GLSL 内で参照する uniform 名 (WGSL での参照の書き方はクラスの説明の「ユーザー uniform」を参照)。マテリアルのプリプロセッサマクロ (`HAS_SKIN`・`DOUBLE_SIDED`・`UNLIT` など) と同じ名前は使用できない (そのマテリアルの描画はフックなしへフォールバックし、`shader_error` をログに通知する)
     * @param image  バインドする画像ソース
     *
     * @throws Error  {@link dispose} 済みの場合、`name` が有効な GLSL 識別子でない場合、エンジンが予約する名前 (クラスの説明の「ユーザー uniform」) の場合、数値 uniform として登録済みの場合、またはテクスチャ上限 (2 枚) を超えた場合
     */
    setTexture( name: string, image: SourceImage ): void
    {
        if ( this._disposed ) {
            throw new Error( "mapray: MaterialHook is disposed" );
        }
        this._validateName( name );
        this._validateKind( name, this._uniforms, "a value" );

        const entry = this._textures.get( name );
        if ( entry ) {
            if ( entry.image !== image ) {
                releaseTextures( entry );
                entry.image = image;
                ++this._value_version;
            }
            return;
        }

        if ( this._textures.size >= MaterialHook.MAX_TEXTURES ) {
            throw new Error( `MaterialHook supports up to ${MaterialHook.MAX_TEXTURES} textures: "${name}"` );
        }

        this._textures.set( name, { image, texture: undefined, glenv: undefined } );
        this._declarationsChanged();
        ++this._value_version;
    }


    /**
     * シェーダソース (GLSL と WGSL)・uniform 宣言・インスタンス属性宣言から決まるシェーダバリアント識別子 (英小文字と数字)
     *
     * 同一の GLEnv 内では、構成が同じフックは同じ値、異なるフックは異なる値になる。識別子は GLEnv ごとに採番するため、
     * その GLEnv のシェーダプログラムのキャッシュキーにのみ使用する。
     *
     * @param glenv  採番対象の WebGL 環境
     * @internal
     */
    hashFor( glenv: GLEnv ): string
    {
        return this._variantFor( glenv ).hash;
    }


    /** glenv での、このフックの構成のバリアントの記録 */
    private _variantFor( glenv: GLEnv ): VariantRecord
    {
        if ( this._hash_glenv === glenv ) {
            return this._variant as VariantRecord;
        }
        let variant = this._variants.get( glenv );
        if ( variant === undefined ) {
            const src = ( this._glsl.fragment ?? "" ) + "\0" + ( this._glsl.vertex ?? "" ) + "\0"
                      + ( this._wgsl.fragment ?? "" ) + "\0" + ( this._wgsl.vertex ?? "" ) + "\0"
                      + this._uniformDeclarations() + this._instanceFields();
            let variants = _variant_ids.get( glenv );
            if ( variants === undefined ) {
                variants = new Map();
                _variant_ids.set( glenv, variants );
            }
            variant = variants.get( src );
            if ( variant === undefined ) {
                variant = { hash: variants.size.toString( 36 ), verified_stages: 0 };
                variants.set( src, variant );
            }
            this._variants.set( glenv, variant );
        }
        this._enterContext( glenv );
        this._hash_glenv = glenv;
        this._variant = variant;
        return variant;
    }


    // 以下の判定は言語に依らない (両方の言語のソースがあるステージは、構築時に判定が一致することを確かめている)

    /** fragment フックのソースを持つか @internal */
    get has_fragment(): boolean { return !!this._agreed.fragment.fragment; }


    /** fragment ソースが `materialFinal` を定義するか (unlit マテリアルにも fragment のブロックを入れる) @internal */
    get has_final(): boolean { return ( this._agreed.fragment.fragment_points & ( 1 << FRAGMENT_POINT_FINAL ) ) !== 0; }


    /** vertex フックのソースを持つか (頂点フックポイントが 1 つ以上ある) @internal */
    get has_vertex(): boolean { return this._agreed.vertex.vertex_points !== 0; }


    /** vertex ソースが `materialVertexMesh` か `materialVertex` を定義するか (3D Tiles の描画側が u_obj_to_tile をバインドする) @internal */
    get has_vertex_local(): boolean { return ( this._agreed.vertex.vertex_points & ( ( 1 << VERTEX_POINT_MESH ) | ( 1 << VERTEX_POINT_NODE ) ) ) !== 0; }


    /** vertex ソースが `materialVertexWorld` を定義するか (描画側が u_obj_to_gocs をバインドする) @internal */
    get has_vertex_world(): boolean { return ( this._agreed.vertex.vertex_points & ( 1 << VERTEX_POINT_WORLD ) ) !== 0; }


    /** ソースが LOD の入力 (`.screen_error`・`.lod_blend`・`.level`・`.fade`) を参照するか @internal */
    get reads_lod(): boolean { return this._readsLod( LOD_READ_ANY ); }


    /** ソースが LOD の入力の `.fade` を参照するか (参照するフックのパーツおよびメッシュは、LOD 切り替えのクロスフェード期間中、遷移前の旧レベルも描画する) @internal */
    get reads_fade(): boolean { return this._readsLod( LOD_READ_FADE ); }


    /**
     * 指定の言語のソースでこのフックを描けるか検査する
     *
     * fragment と vertex のそれぞれについて、もう一方の言語のソースがあるのにその言語のソースが無い場合に例外を送出する。
     *
     * @param language  描画するシェーダの言語 ({@link GLEnv.shader_language})
     * @throws Error  その言語のソースが無いステージがある場合
     * @internal
     */
    requireSourceFor( language: Device.ShaderLanguage ): void
    {
        const own   = this._sourcesFor( language );
        const other = own === this._glsl ? this._wgsl : this._glsl;
        for ( const stage of [ "fragment", "vertex" ] as const ) {
            if ( !own[stage] && other[stage] ) {
                throw new Error( `MaterialHook: options.${stage}_${own.language.name} is required because the viewer draws with `
                                 + `${own.language.name.toUpperCase()} shaders and options.${stage}_${other.language.name} is given` );
            }
        }
    }


    /** 宣言したインスタンス属性 [名前, 成分数] (宣言順) @internal */
    get instance_attributes(): readonly ( readonly [ string, number ] )[] { return this._instance_attributes; }


    /**
     * uniform の値とテクスチャ画像の世代カウンタ (値が更新されるたびに 1 増加する)
     *
     * シャドウマップのベイク判定において、頂点フックの uniform によって変化する形状をハッシュに畳み込むために使用する。
     * @internal
     */
    get value_version(): number { return this._value_version; }


    /** 登録済みユーザーテクスチャの枚数 @internal */
    get texture_count(): number { return this._textures.size; }


    /** 登録済みユーザーテクスチャの sampler 名 (登録順) @internal */
    get texture_names(): string[] { return [ ...this._textures.keys() ]; }


    /**
     * ソースと、uniform およびテクスチャの宣言をコピーしたフック。画像、GPU リソース、ログは保持しない。
     *
     * コピーを使うと、元の宣言を変更しても、バリアントの構成と {@link hashFor} の値を揃えられる。
     *
     * @internal
     */
    declarationCopy(): MaterialHook
    {
        return Object.assign( Object.create( MaterialHook.prototype ) as MaterialHook, this, {
            _uniforms:        new Map( [ ...this._uniforms ].map( ( [ name, entry ] ) => [ name, { ...entry } ] ) ),
            _textures:        new Map( [ ...this._textures.keys() ].map( name => [ name, { image: null } ] ) ),
            _disposed:        true,
            _uniform_buffers: new Map(),
            _hash_glenv:      null,
            _variant:         null,
            _variants:        new WeakMap(),
            _error_glenv:     null,
            _compile_error:   undefined,
            _compile_errors:  null,
            _logs:            new WeakMap(),
            _log_count:       0,
        } );
    }


    /**
     * フックを使わない描画へ切り替えられるよう、フックのコードに先行するマクロ定義との名前の衝突を検出する。
     *
     * マクロは GLSL の uniform とテクスチャの名前、WGSL の数値 uniform の名前を置き換えるので、両方の言語のマクロを調べる。
     * WGSL のテクスチャの変数は接頭辞が付いて置き換わらないが、バックエンドによらず名前の制限を揃えるため、テクスチャ名も調べる。
     * フラグメントステージを先に調べる。
     *
     * @param source         パイプラインのマクロ (`defines` は両ステージ、`fragment_defines` は fragment だけ、`wgsl_defines` は WGSL の両ステージ)
     * @param fragment_head  fragment のステージでフックのブロックより前に連結する GLSL (中の `#define` を調べる)
     * @param stages         フックを挿入するステージ ({@link STAGE_FRAGMENT} と {@link STAGE_VERTEX} のビット和)
     * @throws MaprayError  `shader_error`。衝突する名前がある場合
     * @internal
     */
    checkShaderNameCollisions( source: Pick<RenderPipeline.Description, "defines" | "fragment_defines" | "wgsl_defines">,
                               fragment_head: readonly string[], stages: number ): void
    {
        const names = [ ...this._uniforms.keys(), ...this._textures.keys() ];
        if ( names.length === 0 ) {
            return;
        }
        const shared = [ ...Object.keys( source.defines ?? {} ), ...Object.keys( source.wgsl_defines ?? {} ) ];
        if ( stages & STAGE_FRAGMENT ) {
            const macros = [ ...shared, ...Object.keys( source.fragment_defines ?? {} ) ];
            for ( const head of fragment_head ) {
                for ( const m of head.matchAll( /^[ \t]*#[ \t]*define[ \t]+([A-Za-z_][A-Za-z0-9_]*)/gm ) ) {
                    macros.push( m[1] );
                }
            }
            MaterialHook._throwOnCollision( names, macros, "fragment" );
        }
        if ( stages & STAGE_VERTEX ) {
            MaterialHook._throwOnCollision( names, shared, "vertex" );
        }
    }


    private static _throwOnCollision( names: readonly string[], macros: readonly string[], stage: string ): void
    {
        const defined = new Set( macros );
        const hit = names.filter( name => defined.has( name ) );
        if ( hit.length > 0 ) {
            throw new MaprayError( LogCode.SHADER_ERROR,
                                   "MaterialHook uniform " + hit.join( ", " ) + " has the same name as a preprocessor macro of the material in the " +
                                   stage + " shader. Drawing without the hook" );
        }
    }


    /**
     * 指定の GLEnv でフックなし描画へフォールバック済みか (シェーダコンパイル失敗、またはマテリアルがその GPU の制約によりフックを使用できない場合)
     *
     * コンパイルの成否および GPU 制約は WebGL コンテキスト (GPU・ドライバ) ごとに異なりうるため、GLEnv 単位で管理する。
     *
     * @param glenv  描画対象の WebGL 環境
     * @internal
     */
    isBrokenFor( glenv: GLEnv ): boolean
    {
        return this.compileErrorFor( glenv ) !== undefined;
    }


    /**
     * 指定の GLEnv におけるフォールバック原因 (コンパイルエラー全文、または GPU 制約の説明)。uniform の名前と型の組み合わせが変化するとクリアされ、次回描画時に再コンパイルされる
     *
     * @param glenv  描画対象の WebGL 環境
     * @internal
     */
    compileErrorFor( glenv: GLEnv ): string | undefined
    {
        if ( this._error_glenv !== glenv ) {
            this._switchErrorGLEnv( glenv );
        }
        return this._compile_error;
    }


    /**
     * 指定の GLEnv で描画するノードが送出するログ一覧 (発生順、追記のみ)
     *
     * @param glenv  描画対象の WebGL 環境
     * @internal
     */
    logsFor( glenv: GLEnv ): readonly HookLogItem[]
    {
        return this._logs.get( glenv ) ?? NO_LOGS;
    }


    /**
     * 全 GLEnv のログ件数の合計。変化したときのみ {@link logsFor} を参照すればよい
     * @internal
     */
    get log_count(): number { return this._log_count; }


    /**
     * 指定の GLEnv でフックを使用できなかったことを記録する (以後その GLEnv ではフックなしで描画する)
     *
     * ログは GLEnv ごとに初回のみ記録する (同一 GLEnv での 2 回目以降は記録しない)。{@link MaprayError} はその `code` と `feature` を維持し、
     * それ以外の例外はシェーダコンパイル失敗 (`shader_error`) として記録する。
     *
     * @param glenv  フックを使用できなかった WebGL 環境
     * @param error  コンパイル時の例外、またはマテリアルが送出したエラー
     * @internal
     */
    markCompileFailed( glenv: GLEnv, error: unknown ): void
    {
        if ( this.isBrokenFor( glenv ) ) {
            return;
        }
        const reason = error instanceof MaprayError ? error : null;
        this._compile_error = reason ? reason.message : error instanceof Error ? error.message : String( error );
        this._saveErrorRecord();
        let logs = this._logs.get( glenv );
        if ( logs === undefined ) {
            logs = [];
            this._logs.set( glenv, logs );
        }
        logs.push( reason ?
            { code: reason.code, feature: reason.feature ?? COMPILE_FAILURE_FEATURE, message: reason.message } :
            { code: LogCode.SHADER_ERROR, feature: COMPILE_FAILURE_FEATURE,
              message: "MaterialHook shader compile failed; drawing without the hook: " + this._compile_error } );
        ++this._log_count;
    }


    /**
     * 指定の GLEnv で、ステージのコンパイルを確かめ終えたことを記録する。同じ構成 ({@link hashFor} が同じ値) のフックすべてに効く
     *
     * @param glenv   描画対象の WebGL 環境
     * @param stages  確かめ終えたステージ ({@link STAGE_FRAGMENT} / {@link STAGE_VERTEX} のビット和)
     * @internal
     */
    markStagesVerified( glenv: GLEnv, stages: number ): void
    {
        this._variantFor( glenv ).verified_stages |= stages;
    }


    /**
     * 指定の GLEnv で、ステージのコンパイルを全部確かめ終えているか。uniform の名前と型の組み合わせが変化するとクリアされる
     *
     * @param glenv   描画対象の WebGL 環境
     * @param stages  ステージ ({@link STAGE_FRAGMENT} / {@link STAGE_VERTEX} のビット和)
     * @internal
     */
    areStagesVerified( glenv: GLEnv, stages: number ): boolean
    {
        return ( this._variantFor( glenv ).verified_stages & stages ) === stages;
    }


    /** 直前の GLEnv の記録を、2 つ目の GLEnv が現れた後は WeakMap にも書く */
    private _saveErrorRecord(): void
    {
        if ( this._compile_errors !== null && this._error_glenv !== null ) {
            this._compile_errors.set( this._error_glenv, this._compile_error );
        }
    }


    /** 直前の GLEnv の記録を WeakMap へ退避し、指定の glenv の記録を取り出す */
    private _switchErrorGLEnv( glenv: GLEnv ): void
    {
        if ( this._error_glenv !== null ) {
            if ( this._compile_errors === null ) {
                this._compile_errors = new WeakMap();
            }
            if ( this._compile_error !== undefined ) {
                this._saveErrorRecord();
            }
        }
        this._enterContext( glenv );
        this._error_glenv = glenv;
        this._compile_error = this._compile_errors?.get( glenv );
    }


    /** glenv を保持する前に、{@link releaseContext} がこのフックを逆引きできるよう登録する */
    private _enterContext( glenv: GLEnv ): void
    {
        let hooks = _hooks_of.get( glenv );
        if ( hooks === undefined ) {
            hooks = new Set();
            _hooks_of.set( glenv, hooks );
        }
        hooks.add( this );
    }


    /**
     * 指定の glenv を使用したすべてのフックから、その GLEnv のテクスチャ・バリアント ID・フォールバック理由を破棄し、glenv への参照を解放する
     *
     * フックは直前に使用した GLEnv を 1 回の参照比較で照合できるよう強参照でキャッシュするため、Viewer 破棄時に `Scene.dispose` から呼び出す。
     * ログは GLEnv を WeakMap で弱参照保持するため残置する。
     *
     * @param glenv  破棄対象の WebGL 環境
     * @internal
     */
    static releaseContext( glenv: GLEnv ): void
    {
        const hooks = _hooks_of.get( glenv );
        if ( hooks === undefined ) {
            return;
        }
        _hooks_of.delete( glenv );
        for ( const hook of hooks ) {
            hook._leaveContext( glenv );
        }
    }


    private _leaveContext( glenv: GLEnv ): void
    {
        if ( this._hash_glenv === glenv ) {
            this._hash_glenv = null;
            this._variant = null;
        }
        this._variants.delete( glenv );
        if ( this._error_glenv === glenv ) {
            this._error_glenv = null;
            this._compile_error = undefined;
        }
        this._compile_errors?.delete( glenv );
        this._uniform_buffers.get( glenv )?.destroy();
        this._uniform_buffers.delete( glenv );
        for ( const entry of this._textures.values() ) {
            if ( entry.glenv === glenv ) {
                entry.texture?.dispose();
                entry.texture = undefined;
                entry.glenv = undefined;
            }
            entry.others?.get( glenv )?.dispose();
            entry.others?.delete( glenv );
        }
    }


    /**
     * fragment stage へ挿入するブロック (フックポイントおよび頂点から渡す custom varying の define + ABI 構造体 + uniform 宣言 + ユーザーコード)
     *
     * WebGPU は WGSL のブロックで、uniform とテクスチャの宣言を含まない (パイプラインのレイアウトから宣言する)。
     *
     * @param language  ブロックの言語 (既定は GLSL)
     * @internal
     */
    fragmentShaderBlock( language: Device.ShaderLanguage = Device.ShaderLanguage.GLSL ): string
    {
        const sources  = this._sourcesFor( language );
        const syntax   = sources.language;
        const inputs: InputsStruct[] = [ [ "MaterialInputs", MATERIAL_INPUTS_FIELDS, "#define MAPRAY_HOOK_FILL_MATERIAL_INPUTS( s )" ] ];
        if ( ( sources.fragment_points & ( 1 << FRAGMENT_POINT_FINAL ) ) !== 0 ) {
            inputs.push( [ "FinalInputs", FINAL_INPUTS_FIELDS, "#define MAPRAY_HOOK_FILL_FINAL_INPUTS( s )" ] );
        }
        return this._definesOf( FRAGMENT_POINTS, sources.fragment_points ) + this._definesOf( CUSTOM_VARYINGS, sources.custom_varyings )
             + this._inputsBlock( syntax, inputs, sources.custom_varyings )
             + syntax.constants + this._uniformDeclarationsIn( syntax ) + ( sources.fragment ?? "" ) + "\n";
    }


    /**
     * vertex stage へ挿入するブロック (フックポイントおよび頂点から渡す custom varying の define + ABI 構造体 + uniform 宣言 + ユーザーコード)
     *
     * WebGPU は WGSL のブロックで、uniform とテクスチャの宣言を含まない (パイプラインのレイアウトから宣言する)。
     *
     * @param language  ブロックの言語 (既定は GLSL)
     * @internal
     */
    vertexShaderBlock( language: Device.ShaderLanguage = Device.ShaderLanguage.GLSL ): string
    {
        const sources  = this._sourcesFor( language );
        const syntax   = sources.language;
        return this._definesOf( VERTEX_POINTS, sources.vertex_points ) + this._definesOf( CUSTOM_VARYINGS, sources.custom_varyings )
             + this._inputsBlock( syntax, [ [ "VertexInputs", VERTEX_INPUTS_FIELDS, "#define MAPRAY_HOOK_FILL_VERTEX_INPUTS( s )" ] ], 0 )
             + this._uniformDeclarationsIn( syntax ) + ( sources.vertex ?? "" ) + "\n";
    }


    /**
     * ユーザー uniform (数値) の uniform ブロックのフォーマット。数値 uniform が無ければ null
     *
     * 数値 uniform の名前と型の並びが同じフックは同じオブジェクトを返す。メンバーの名前は uniform 名で、
     * 登録順から vec3 を末尾へ寄せて並べる (std140 で vec3 の直後にスカラーを置かない)。
     *
     * @internal
     */
    get uniform_format(): UniformBufferFormat | null
    {
        if ( this._uniform_format === undefined ) {
            if ( this._uniforms.size === 0 ) {
                this._uniform_format = null;
            }
            else {
                const decls = [ ...this._uniforms ].map( ( [ name, entry ] ) => [ name, entry.type ] as const );
                const key = decls.map( ( [ name, type ] ) => name + ":" + type ).join( "," );
                let format = _uniform_formats.get( key );
                if ( format === undefined ) {
                    const uniforms = decls.map( ( [ name, type ] ) => {
                        const uniform = new UniformFormat( name, UNIFORM_TYPES[type] );
                        // lodFade の自動生成 WGSL は利用者の uniform を読まない。
                        if ( !validWgslMemberName( name ) ) uniform.wgsl_name = "u_hook_unused_" + name;
                        return uniform;
                    } );
                    format = new UniformBufferFormat( vec3Last( uniforms ) );
                    _uniform_formats.set( key, format );
                }
                this._uniform_format = format;
            }
        }
        return this._uniform_format;
    }


    /**
     * ユーザー uniform (数値) の値をブロックへ書く
     *
     * @param format  {@link uniform_format} のフォーマット
     * @param f32     ブロック先頭を 0 とする float ビュー
     * @param i32     同じバッファの int ビュー
     * @internal
     */
    writeUniforms( format: UniformBufferFormat, f32: Float32Array, i32: Int32Array ): void
    {
        for ( const [ name, entry ] of this._uniforms ) {
            format.require( name ).writeTo( f32, i32, entry.value );
        }
    }


    /**
     * ユーザー uniform (数値) の値を書いた uniform ブロック。数値 uniform が無ければ null
     *
     * GLEnv ごとに 1 つ持ち、{@link uniform_format} が変わったら再生成する。値は {@link value_version} が変わったときだけ書く。
     *
     * @param glenv  描画対象の環境
     * @internal
     */
    uniformBufferFor( glenv: GLEnv ): UniformBuffer | null
    {
        const format = this.uniform_format;
        let buffer = this._uniform_buffers.get( glenv );
        if ( buffer?.format !== format ) {
            buffer?.destroy();
            this._uniform_buffers.delete( glenv );
            if ( format === null ) return null;
            this._enterContext( glenv );
            buffer = new UniformBuffer( glenv.device, format );
            this._uniform_buffers.set( glenv, buffer );
        }
        if ( buffer === undefined ) return null;
        buffer.update( this._value_version, this );
        return buffer;
    }


    /**
     * ユーザー uniform のブロックを `u_hook` へバインドし、ユーザーテクスチャを sampler 名で返す
     *
     * 描画の記録の中で呼ぶ。返す Map は次の呼び出しで書き換わる。解放済みのフックのテクスチャは undefined。
     *
     * @param material  描画を記録しているマテリアル
     * @param glenv     マテリアルの描画対象の環境
     * @internal
     */
    bindValuesTo( material: Material, glenv: GLEnv ): ReadonlyMap<string, Texture | undefined>
    {
        const buffer = this.uniformBufferFor( glenv );
        if ( buffer ) material.bindUniformBuffer( "u_hook", buffer );
        const textures = _tmp_textures;
        textures.clear();
        this.collectTextures( glenv, textures );
        return textures;
    }


    /**
     * ユーザーテクスチャを sampler 名で `out` に書く (解放済みのフックは undefined)
     * @internal
     */
    collectTextures( glenv: GLEnv, out: Map<string, Texture | undefined> ): void
    {
        for ( const [name, entry] of this._textures ) {
            out.set( name, this._disposed ? undefined : this._textureOf( entry, glenv ) );
        }
    }


    private _textureOf( entry: TextureEntry, glenv: GLEnv ): Texture
    {
        if ( entry.texture !== undefined ) {
            if ( entry.glenv === glenv ) return entry.texture;
            ( entry.others ??= new Map() ).set( entry.glenv as GLEnv, entry.texture );
        }
        let texture = entry.others?.get( glenv );
        entry.others?.delete( glenv );
        this._enterContext( glenv );
        // dispose 後は呼ばれないので image は null でない
        texture ??= new Texture( glenv, entry.image as SourceImage );
        entry.texture = texture;
        entry.glenv = glenv;
        return texture;
    }


    private _setValue( name: string, type: UniformEntry["type"], value: number | Vector3 | Vector4 ): void
    {
        this._validateName( name );
        this._validateWgslMemberName( name );
        this._validateKind( name, this._textures, "a texture" );

        const entry = this._uniforms.get( name );
        if ( entry && entry.type === type ) {
            if ( type === "float" ) {
                if ( entry.value !== value ) ++this._value_version;
                entry.value = value;
            }
            else {
                // 再設定はコピーで受ける (毎フレーム更新でも割当なし)
                const dst = entry.value as Vector3;
                const src = value as Vector3;
                for ( let i = 0; i < src.length; ++i ) {
                    if ( dst[i] !== src[i] ) ++this._value_version;
                    dst[i] = src[i];
                }
            }
            return;
        }

        const stored = type === "float" ? value :
                       type === "vec3"  ? GeoMath.copyVector3( value as Vector3, GeoMath.createVector3() ) :
                                          GeoMath.copyVector4( value as Vector4, GeoMath.createVector4() );
        this._uniforms.set( name, { type, value: stored } );
        this._declarationsChanged();
        ++this._value_version;
    }


    /**
     * uniform 宣言の構成が変わったときにハッシュとコンパイルエラーの記録をクリアし、
     * 次回描画時に新しい宣言で再コンパイルさせる。
     */
    private _declarationsChanged(): void
    {
        this._uniform_format = undefined;
        this._hash_glenv = null;
        this._variant = null;
        this._variants = new WeakMap();
        this._error_glenv = null;
        this._compile_error = undefined;
        this._compile_errors = null;
    }


    /**
     * uniform 名の検査。GLSL へ連結するため識別子以外は受け付けない (`__` を含む名前は GLSL の予約、`webgl_`・`_webgl_` で始まる名前は WebGL の予約)。
     * エンジンが生成するマクロと同名の uniform は前処理で宣言ごと置き換わり、コンパイルに失敗する
     */
    private _validateName( name: string ): void
    {
        const valid = /^[A-Za-z_][A-Za-z0-9_]*$/.test( name ) && !name.includes( "__" )
            && !name.startsWith( "gl_" ) && !name.startsWith( "webgl_" ) && !name.startsWith( "_webgl_" )
            && !name.startsWith( "mapray_" ) && !name.startsWith( "u_" ) && !GLSL_RESERVED_WORDS.has( name )
            && !name.startsWith( "MAPRAY_" ) && !name.startsWith( "HAS_MATERIAL_HOOK" ) && !GENERATED_STRUCT_NAMES.has( name );
        if ( !valid ) {
            throw new Error( `MaterialHook: uniform name "${name}" is not a usable GLSL identifier` );
        }
    }


    /**
     * 利用者が WGSL のソースを指定したフックでは、数値 uniform の名前を WGSL の識別子としても検証する。
     * WGSL では単独の `_` を識別子に使えない。
     */
    private _validateWgslMemberName( name: string ): void
    {
        if ( this._user_wgsl && !validWgslMemberName( name ) ) {
            throw new Error( `MaterialHook: uniform name "${name}" is a WGSL keyword or reserved word and cannot be used by a hook with WGSL source` );
        }
    }


    /** 値とテクスチャに同じ名前を登録すると、同じ名前の uniform を 2 つ宣言してコンパイルに失敗する */
    private _validateKind( name: string, other: Map<string, unknown>, other_kind: string ): void
    {
        if ( other.has( name ) ) {
            throw new Error( `MaterialHook: uniform "${name}" is already registered as ${other_kind}` );
        }
    }


    /**
     * 入力構造体と、使う側のシェーダーが構造体の LOD の入力・frag_coord・custom0/1・インスタンス属性を埋めるマクロ `<fill>( s )`
     *
     * LOD の入力の値の式 MAPRAY_HOOK_LOD_<field> と属性の値の式 MAPRAY_INSTANCE_ATTR_<name> は、ModelPipeline が
     * 頂点・フラグメントのステージごとに定義し、無ければ 0 にする。マクロは使う場所 (値を読む変数の宣言の後) で展開される。
     * frag_coord をシェーダのファイルで代入しないのは、フック無しのバリアントの GLSL を変えないため。
     *
     * @param language  ブロックの言語
     * @param structs   入力構造体の名前・固定のフィールド・埋めるマクロの定義の先頭 (#define NAME( s ))
     * @param customs   頂点から渡された値で埋める custom の CUSTOM_VARYINGS のインデックスのビット (それ以外は 0)
     */
    private _inputsBlock( language: LanguageSyntax, structs: readonly InputsStruct[], customs: number ): string
    {
        const lines: string[] = [];
        const declared = new Set<string>();
        const valueMacro = ( macro: string, type: InputType ): string => {
            if ( !declared.has( macro ) ) {
                lines.push( "#ifndef " + macro, "#define " + macro + " " + language.type( type ) + ( type === "int" ? "( 0 )" : "( 0.0 )" ), "#endif" );
                declared.add( macro );
            }
            return macro;
        };
        const valueOf = ( field: string, type: InputType ): string | undefined => {
            if ( LOD_INPUTS.includes( field ) ) return valueMacro( "MAPRAY_HOOK_LOD_" + field, type );
            if ( field === "frag_coord" ) return language.frag_coord;
            const custom = CUSTOM_FIELDS.indexOf( field );
            if ( custom < 0 ) return undefined;
            return ( customs & ( 1 << custom ) ) ? "v_hook_" + field : language.type( type ) + "( 0.0 )";
        };
        const fills: string[] = [];
        for ( const [ name, fields, fill_define ] of structs ) {
            let fill = "";
            for ( const [ field, type ] of fields ) {
                const value = valueOf( field, type );
                if ( value !== undefined ) fill += " s." + field + " = " + value + ";";
            }
            for ( const [ attr, size ] of this._instance_attributes ) {
                fill += " s.instance_" + attr + " = " + valueMacro( "MAPRAY_INSTANCE_ATTR_" + attr, SIZE_TYPES[size] ) + ";";
            }
            fills.push( language.struct( name, fields, this._instance_attributes ), fill_define + fill );
        }
        return "\n" + lines.concat( fills ).join( "\n" ) + "\n";
    }


    /** mask のビットが立った項目の #define 行 */
    private _definesOf( items: readonly { define: string }[], mask: number ): string
    {
        let lines = "";
        for ( let i = 0; i < items.length; ++i ) {
            if ( mask & ( 1 << i ) ) lines += "#define " + items[i].define + "\n";
        }
        return lines;
    }


    /** 入力構造体のインスタンス属性のフィールド (GLSL) */
    private _instanceFields(): string
    {
        let fields = "";
        for ( const [ name, size ] of this._instance_attributes ) {
            fields += "    " + SIZE_TYPES[size] + " instance_" + name + ";\n";
        }
        return fields;
    }


    private _readsLod( index: number ): boolean
    {
        return ( ( this._agreed.fragment.fragment_lod_reads | this._agreed.vertex.vertex_lod_reads ) & ( 1 << index ) ) !== 0;
    }


    private _sourcesFor( language: Device.ShaderLanguage ): LanguageSources
    {
        return language === Device.ShaderLanguage.WGSL ? this._wgsl : this._glsl;
    }


    private _uniformDeclarationsIn( language: LanguageSyntax ): string
    {
        return language.declares_uniforms ? this._uniformDeclarations() : "";
    }


    private _uniformDeclarations(): string
    {
        const lines: string[] = [];
        for ( const [name, entry] of this._uniforms ) {
            lines.push( `uniform ${entry.type} ${name};` );
        }
        for ( const name of this._textures.keys() ) {
            lines.push( `uniform sampler2D ${name};` );
        }
        return lines.length > 0 ? lines.join( "\n" ) + "\n" : "";
    }

}


/**
 * フックのログ。{@link MaterialHook.logsFor}
 * @internal
 */
export interface HookLogItem {
    readonly code: LogCode;
    /** 省略時は warning */
    readonly level?: LogLevel;
    readonly feature: string;
    readonly message: string;
}


const NO_LOGS: readonly HookLogItem[] = Object.freeze( [] );


function checkSource( source: string | undefined, name: string ): string | undefined
{
    if ( source !== undefined && typeof source !== "string" ) {
        throw new TypeError( "MaterialHook: options." + name + " must be a string or undefined" );
    }
    return source;
}


interface UniformEntry {
    type: "float" | "vec3" | "vec4";
    value: number | Vector3 | Vector4;
}


interface TextureEntry {
    /** dispose 後は null */
    image: SourceImage | null;
    /** 直前に描いたコンテキストのテクスチャ */
    texture?: Texture;
    glenv?: GLEnv;
    /** ほかのコンテキストのテクスチャ (2 つ目のコンテキストで描いたときに作る) */
    others?: Map<GLEnv, Texture>;
}


function releaseTextures( entry: TextureEntry ): void
{
    entry.texture?.dispose();
    entry.texture = undefined;
    entry.glenv = undefined;
    entry.others?.forEach( texture => texture.dispose() );
    entry.others = undefined;
}


// 入力構造体のフィールドの型 (GLSL の名前)。WGSL の名前は LanguageSyntax.type で取得する
type InputType = "float" | "int" | "vec2" | "vec3" | "vec4";

// 入力構造体の 1 つのフィールド [名前, 型]
type InputField = readonly [ string, InputType ];

// 入力構造体の名前・固定のフィールド・埋めるマクロの定義の先頭 (#define NAME( s ))
type InputsStruct = readonly [ string, readonly InputField[], string ];

// LOD の入力のフィールド (ModelPipeline が値の式 MAPRAY_HOOK_LOD_<field> を定義する)
const LOD_INPUTS: readonly string[] = [ "screen_error", "lod_blend", "level", "fade" ];

// CUSTOM_VARYINGS のインデックスの順の custom のフィールド。頂点から渡された値は v_hook_<field> で読む
const CUSTOM_FIELDS: readonly string[] = [ "custom0", "custom1" ];


// MaterialInputs の ABI。フィールドはクラス JSDoc の表と一致させる
const MATERIAL_INPUTS_FIELDS: readonly InputField[] = [
    [ "baseColor",    "vec4" ],
    [ "metallic",     "float" ],
    [ "roughness",    "float" ],
    [ "emissive",     "vec3" ],
    [ "normal",       "vec3" ],
    [ "occlusion",    "float" ],
    [ "position",     "vec3" ],
    [ "altitude",     "float" ],
    [ "texcoord",     "vec2" ],
    [ "frag_coord",   "vec2" ],
    [ "screen_error", "float" ],
    [ "lod_blend",    "float" ],
    [ "fade",         "float" ],
    [ "custom0",      "vec4" ],
    [ "custom1",      "vec4" ],
];

const COMPILE_FAILURE_FEATURE = "MaterialHook shader";


// altitude 用の地球半径。GeoMath.EARTH_RADIUS と同じ値を埋め込む
const EARTH_RADIUS_LITERAL = GeoMath.EARTH_RADIUS.toFixed( 1 );


// FinalInputs の ABI。フィールドはクラス JSDoc の表と一致させる
const FINAL_INPUTS_FIELDS: readonly InputField[] = [
    [ "color",        "vec3" ],
    [ "alpha",        "float" ],
    [ "screen_error", "float" ],
    [ "lod_blend",    "float" ],
    [ "level",        "int" ],
    [ "fade",         "float" ],
    [ "position",     "vec3" ],
    [ "frag_coord",   "vec2" ],
    [ "custom0",      "vec4" ],
    [ "custom1",      "vec4" ],
];


const VERTEX_INPUTS_FIELDS: readonly InputField[] = [
    [ "position",     "vec3" ],
    [ "normal",       "vec3" ],
    [ "texcoord",     "vec2" ],
    [ "screen_error", "float" ],
    [ "lod_blend",    "float" ],
    [ "level",        "int" ],
    [ "fade",         "float" ],
    [ "custom0",      "vec4" ],
    [ "custom1",      "vec4" ],
];

// 成分数 → 型
const SIZE_TYPES = [ "float", "float", "vec2", "vec3", "vec4" ] as const;


// ユーザー uniform の型 → uniform ブロックの型
const UNIFORM_TYPES = {
    float: UniformBufferFormat.UniformType.FLOAT,
    vec3:  UniformBufferFormat.UniformType.VEC3,
    vec4:  UniformBufferFormat.UniformType.VEC4,
} as const;


// LOD の入力の参照。名前は 2 つの言語の判定が違うときの例外のメッセージに使う
const LOD_READS = [
    { name: "a LOD input",  pattern: /\.\s*(screen_error|lod_blend|level|fade)\b/ },
    { name: ".fade",        pattern: /\.\s*fade\b/ },
] as const;

const LOD_READ_ANY  = 0;
const LOD_READ_FADE = 1;


// 頂点のフックポイント (実行順)。定義の有無で判定し、define は model.vert / tiles3d_basic.vert が呼び出しを切り替える
const VERTEX_POINTS = [
    { name: "materialVertexMesh",  define: "HAS_MATERIAL_HOOK_VERTEX_MESH" },
    { name: "materialVertex",      define: "HAS_MATERIAL_HOOK_VERTEX_NODE" },
    { name: "materialVertexWorld", define: "HAS_MATERIAL_HOOK_VERTEX_WORLD" },
] as const;

const VERTEX_POINT_MESH  = 0;
const VERTEX_POINT_NODE  = 1;
const VERTEX_POINT_WORLD = 2;


// フラグメントのフックポイント。define は model.frag / tiles3d_basic.frag が呼び出しを切り替える
const FRAGMENT_POINTS = [
    { name: "material",      define: "HAS_MATERIAL_HOOK_MATERIAL" },
    { name: "materialFinal", define: "HAS_MATERIAL_HOOK_FINAL" },
] as const;

const FRAGMENT_POINT_MATERIAL = 0;
const FRAGMENT_POINT_FINAL    = 1;


// 頂点からフラグメントへ渡す値。誤検出は varying が 1 本増えるだけ
const CUSTOM_VARYINGS = [
    { name: ".custom0", pattern: /\.\s*custom0\b/, define: "MAPRAY_HOOK_CUSTOM0" },
    { name: ".custom1", pattern: /\.\s*custom1\b/, define: "MAPRAY_HOOK_CUSTOM1" },
] as const;


// MaterialHook.lodFade の materialFinal。閾値は 4×4 の Bayer 行列 (k + 0.5) / 16 で、切り替えた後のレベルは閾値が fade 未満のピクセル、
// 切り替える前のレベルは閾値が −fade 以上のピクセルだけを描く (同じピクセルを両方が描くことも、どちらも描かないこともない)
const LOD_FADE_FRAGMENT = `
const int mapray_lod_fade_bayer[16] = int[16]( 0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5 );

void materialFinal( inout FinalInputs f )
{
    ivec2 p = ivec2( gl_FragCoord.xy ) & 3;
    float threshold = ( float( mapray_lod_fade_bayer[p.y * 4 + p.x] ) + 0.5 ) / 16.0;
    if ( f.fade > 0.0 ? threshold >= f.fade : threshold < -f.fade ) discard;
}
`;

// LOD_FADE_FRAGMENT の WGSL の実装。ピクセル座標は GL の gl_FragCoord と同じ向きに直して読む (ディザの並びを WebGL2 と同じにする)
const LOD_FADE_FRAGMENT_WGSL = `
fn materialFinal( f: ptr<function, FinalInputs> )
{
    var mapray_lod_fade_bayer = array<i32, 16>( 0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5 );
    let p = vec2<i32>( mapray_gl_frag_coord( mapray_frag_position, u_atmosphere.u_screen_size.y ) ) & vec2<i32>( 3 );
    let threshold = ( f32( mapray_lod_fade_bayer[p.y * 4 + p.x] ) + 0.5 ) / 16.0;
    // 比較を括弧で囲む (囲まないと "threshold < … , threshold >" が WGSL のテンプレートの引数の並びと読まれる)
    if ( select( ( threshold < -(*f).fade ), ( threshold >= (*f).fade ), (*f).fade > 0.0 ) ) {
        discard;
    }
}
`;


/**
 * フックのソースの言語ごとの書き方
 */
interface LanguageSyntax {

    /** 言語。オプションの名前の接尾辞 (fragment_<name>) にもなる */
    readonly name: Device.ShaderLanguage;

    /** VERTEX_POINTS の各関数の定義を探す正規表現 */
    readonly vertex_points: readonly RegExp[];

    /** FRAGMENT_POINTS の各関数の定義を探す正規表現 */
    readonly fragment_points: readonly RegExp[];

    /** ユーザー uniform を宣言するか (WGSL はパイプラインのレイアウトから宣言する) */
    readonly declares_uniforms: boolean;

    /** ブロックが前置する定数の宣言 */
    readonly constants: string;

    /** MaterialInputs・FinalInputs の frag_coord の値の式 (描画バッファの左上原点のピクセル座標) */
    readonly frag_coord: string;

    /** 型の名前 */
    type( type: InputType ): string;

    /** 入力構造体の宣言 */
    struct( name: string, fields: readonly InputField[], instance_attributes: readonly ( readonly [ string, number ] )[] ): string;

}


const GLSL: LanguageSyntax = {
    name: Device.ShaderLanguage.GLSL,
    vertex_points:   VERTEX_POINTS.map( p => definitionPattern( "void", p.name ) ),
    fragment_points: FRAGMENT_POINTS.map( p => definitionPattern( "void", p.name ) ),
    declares_uniforms: true,
    constants: `const float mapray_hook_earth_radius = ${EARTH_RADIUS_LITERAL};\n`,
    // gl_FragCoord は左下原点。u_screen_size は atmosphere_ground.glsl が宣言する描画バッファの大きさ
    frag_coord: "vec2( gl_FragCoord.x, u_screen_size.y - gl_FragCoord.y )",
    type: type => type,
    struct: ( name, fields, instance_attributes ) => "struct " + name + " {\n"
        + fields.map( ( [ field, type ] ) => "    " + type.padEnd( 5 ) + " " + field + ";\n" ).join( "" )
        + instance_attributes.map( ( [ attr, size ] ) => "    " + SIZE_TYPES[size] + " instance_" + attr + ";\n" ).join( "" ) + "};",
};


const WGSL_TYPES: Readonly<Record<InputType, string>> = { float: "f32", int: "i32", vec2: "vec2<f32>", vec3: "vec3<f32>", vec4: "vec4<f32>" };

const WGSL: LanguageSyntax = {
    name: Device.ShaderLanguage.WGSL,
    vertex_points:   VERTEX_POINTS.map( p => definitionPattern( "fn", p.name ) ),
    fragment_points: FRAGMENT_POINTS.map( p => definitionPattern( "fn", p.name ) ),
    declares_uniforms: false,
    constants: `const mapray_hook_earth_radius : f32 = ${EARTH_RADIUS_LITERAL};\n`,
    // @builtin(position) は左上原点。mapray_frag_position は model.frag.wgsl がその値をコピーする
    frag_coord: "mapray_frag_position.xy",
    type: type => WGSL_TYPES[type],
    struct: ( name, fields, instance_attributes ) => "struct " + name + " {\n"
        + fields.map( ( [ field, type ] ) => "    " + field + " : " + WGSL_TYPES[type] + ",\n" ).join( "" )
        + instance_attributes.map( ( [ attr, size ] ) => "    instance_" + attr + " : " + WGSL_TYPES[SIZE_TYPES[size]] + ",\n" ).join( "" ) + "}",
};


/** keyword (GLSL は戻り値の型 void、WGSL は fn) に続く name の関数定義 */
function definitionPattern( keyword: string, name: string ): RegExp
{
    return new RegExp( "\\b" + keyword + "\\s+" + name + "\\s*\\(" );
}


/**
 * 1 つの言語のソースと、そこから読み取った差し込み点と参照
 */
interface LanguageSources {

    readonly language: LanguageSyntax;

    readonly fragment?: string;

    readonly vertex?: string;

    /** VERTEX_POINTS のインデックスのビット */
    readonly vertex_points: number;

    /** FRAGMENT_POINTS のインデックスのビット */
    readonly fragment_points: number;

    /** CUSTOM_VARYINGS のインデックスのビット (fragment が参照するもの) */
    readonly fragment_customs: number;

    /** CUSTOM_VARYINGS のインデックスのビット (頂点フックポイントがあり、fragment が参照するもののみ) */
    readonly custom_varyings: number;

    /** LOD_READS のインデックスのビット (fragment が参照するもの) */
    readonly fragment_lod_reads: number;

    /** LOD_READS のインデックスのビット (vertex が参照するもの) */
    readonly vertex_lod_reads: number;

}


function parseSources( language: LanguageSyntax, fragment_source: string | undefined, vertex_source: string | undefined ): LanguageSources
{
    // メンバ参照だけを探す (引数の名前は利用者が決める)。LOD の入力の誤検出は LOD の値を渡すコスト (インスタンスのレコードのリパック) が増えるだけ。
    // .fade の誤検出は切り替える前のレベルを描くコストが増え、そのレベルが切り替えた後のレベルと重なるだけ
    const fragment = stripComments( fragment_source );
    const vertex   = stripComments( vertex_source );
    // 定義が見つからないソースも materialVertex を呼ぶ (名前の誤りをコンパイルエラーとして報告させる)
    const vertex_points = matchMask( language.vertex_points, vertex ) || ( vertex_source ? 1 << VERTEX_POINT_NODE : 0 );
    const fragment_customs = matchMask( CUSTOM_VARYINGS.map( c => c.pattern ), fragment );
    return {
        language,
        fragment: fragment_source,
        vertex:   vertex_source,
        vertex_points,
        fragment_points: matchMask( language.fragment_points, fragment ) || ( fragment_source ? 1 << FRAGMENT_POINT_MATERIAL : 0 ),
        fragment_customs,
        custom_varyings: vertex_points !== 0 ? fragment_customs : 0,
        fragment_lod_reads: matchMask( LOD_READS.map( r => r.pattern ), fragment ),
        vertex_lod_reads:   matchMask( LOD_READS.map( r => r.pattern ), vertex ),
    };
}


// 2 つの言語の実装で一致させる判定 [ステージ, LanguageSources のフィールド, 各ビットの名前]
const AGREED_MASKS = [
    [ "fragment", "fragment_points",    FRAGMENT_POINTS ],
    [ "fragment", "fragment_customs",   CUSTOM_VARYINGS ],
    [ "fragment", "fragment_lod_reads", LOD_READS ],
    [ "vertex",   "vertex_points",      VERTEX_POINTS ],
    [ "vertex",   "vertex_lod_reads",   LOD_READS ],
] as const;


/**
 * 両方の言語のソースがあるステージについて判定が一致することを確かめ、ステージごとに判定に使う言語のソースを返す
 *
 * 一方の言語だけのステージはその言語、両方の言語のステージは (一致するので) GLSL を返す。
 */
function agreedSources( glsl: LanguageSources, wgsl: LanguageSources ): { fragment: LanguageSources, vertex: LanguageSources }
{
    const differences: string[] = [];
    for ( const [ stage, field, items ] of AGREED_MASKS ) {
        if ( !glsl[stage] || !wgsl[stage] ) continue;
        for ( const [ own, other ] of [ [ glsl, wgsl ], [ wgsl, glsl ] ] ) {
            for ( let i = 0; i < items.length; ++i ) {
                if ( ( own[field] & ~other[field] ) & ( 1 << i ) ) {
                    const verb = field.endsWith( "_points" ) ? "uses the hook point " : "reads ";
                    differences.push( `options.${stage}_${own.language.name} ${verb}${items[i].name} but options.${stage}_${other.language.name} does not` );
                }
            }
        }
    }
    if ( differences.length > 0 ) {
        throw new Error( "MaterialHook: the GLSL and WGSL sources of a stage must define the same hook points and read the same inputs: "
                         + differences.join( "; " ) );
    }
    return { fragment: glsl.fragment ? glsl : wgsl,
             vertex:   glsl.vertex   ? glsl : wgsl };
}


/** GLSL・WGSL のコメントを空白に置き換えた source (undefined は空文字列) */
function stripComments( source: string | undefined ): string
{
    return ( source ?? "" ).replace( /\/\*[\s\S]*?(?:\*\/|$)|\/\/(?:\\\r?\n|[^\n])*/g, " " );
}


/** source に patterns[i] が現れる i のビットを立てた値 */
function matchMask( patterns: readonly RegExp[], source: string ): number
{
    let mask = 0;
    if ( source ) {
        for ( let i = 0; i < patterns.length; ++i ) {
            if ( patterns[i].test( source ) ) mask |= 1 << i;
        }
    }
    return mask;
}


/**
 * u_gocs_to_obj_linear の値 (u_obj_to_gocs の逆の線形部、mat3)。返す配列は次の呼び出しで書き換わる
 * @internal
 */
export function gocsToObjLinear( obj_to_gocs: Matrix ): Float32Array
{
    return GeoMath.upperLeft3x3Of( GeoMath.inverse_A( obj_to_gocs, _world_point_inverse ), _world_point_linear );
}

const _world_point_inverse = GeoMath.createMatrix();
const _world_point_linear = new Float32Array( 9 );


/** fragment フックを走らせるステージのビット ({@link hookBindingEntries} の stages) @internal */
export const STAGE_FRAGMENT = 1;

/** 頂点フックを走らせるステージのビット ({@link hookBindingEntries} の stages) @internal */
export const STAGE_VERTEX = 2;


/**
 * ステージのビット和 ({@link STAGE_FRAGMENT} / {@link STAGE_VERTEX}) をバインドの可視性にする
 * @internal
 */
export function stageVisibility( stages: number ): BindGroupLayout.Visibility
{
    return stages === ( STAGE_FRAGMENT | STAGE_VERTEX ) ? BindGroupLayout.Visibility.BOTH
         : stages === STAGE_VERTEX ? BindGroupLayout.Visibility.VERTEX
         : BindGroupLayout.Visibility.FRAGMENT;
}


/**
 * フックがバインドするエントリ。ユーザーテクスチャの組を登録順に並べ、数値 uniform があれば `u_hook` を最後に置く
 *
 * ユーザーテクスチャ `<名前>` の WGSL の変数は `u_hook_texture_<名前>` と `u_hook_sampler_<名前>`。利用者は `u_` で始まる名前を
 * 登録できないので、ほかのエントリの名前と WGSL の変数名に当たらない。
 *
 * @param hook          - フック
 * @param stages        - フックを走らせるステージ ({@link STAGE_FRAGMENT} / {@link STAGE_VERTEX} のビット和)
 * @param first_binding - 最初のエントリの binding
 * @internal
 */
export function hookBindingEntries( hook: MaterialHook, stages: number, first_binding: number ): BindGroupLayout.Entry[]
{
    const visibility = stageVisibility( stages );
    const entries = hook.texture_names.flatMap( ( name, i ) => BindGroupLayout.texturePair( name, first_binding + 2 * i,
        { visibility, fallback: BindGroupLayout.Fallback.WHITE, wgsl_name: `u_hook_texture_${name}`, sampler_name: `u_hook_sampler_${name}` } ) );
    const format = hook.uniform_format;
    if ( format ) {
        entries.push( { name: "u_hook", binding: first_binding + entries.length, format, kind: BindGroupLayout.Kind.UNIFORM_BUFFER, visibility } );
    }
    return entries;
}


/** インスタンス属性の名前で使えない語 (InstancedMeshNode の固有の値と LOD の入力) @internal */
export const RESERVED_INSTANCE_ATTRIBUTE_NAMES: readonly string[] = Object.freeze( [ "color", "transform", "screen_error", "lod_blend", "level", "fade" ] );


/** インスタンス属性の名前の形 @internal */
export const INSTANCE_ATTRIBUTE_NAME = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;


// フックのブロックが宣言する構造体。同名の uniform は再宣言になりコンパイルに失敗する
const GENERATED_STRUCT_NAMES: ReadonlySet<string> = new Set( [ "MaterialInputs", "VertexInputs", "FinalInputs" ] );


// GLSL ES 3.00 仕様の Keywords の節のキーワードと、将来の予約語 (どちらも識別子に使うとコンパイルエラー)
const GLSL_RESERVED_WORDS: ReadonlySet<string> = new Set( (
    "const uniform layout centroid flat smooth break continue do for while switch case default if else in out inout " +
    "float int void bool true false invariant discard return " +
    "mat2 mat3 mat4 mat2x2 mat2x3 mat2x4 mat3x2 mat3x3 mat3x4 mat4x2 mat4x3 mat4x4 " +
    "vec2 vec3 vec4 ivec2 ivec3 ivec4 bvec2 bvec3 bvec4 uint uvec2 uvec3 uvec4 lowp mediump highp precision " +
    "sampler2D sampler3D samplerCube sampler2DShadow samplerCubeShadow sampler2DArray sampler2DArrayShadow " +
    "isampler2D isampler3D isamplerCube isampler2DArray usampler2D usampler3D usamplerCube usampler2DArray struct " +
    "attribute varying coherent volatile restrict readonly writeonly resource atomic_uint noperspective patch sample subroutine " +
    "common partition active asm class union enum typedef template this goto inline noinline public static extern external interface " +
    "long short double half fixed unsigned superp input output hvec2 hvec3 hvec4 dvec2 dvec3 dvec4 fvec2 fvec3 fvec4 " +
    "sampler3DRect filter image1D image2D image3D imageCube iimage1D iimage2D iimage3D iimageCube uimage1D uimage2D uimage3D uimageCube " +
    "image1DArray image2DArray iimage1DArray iimage2DArray uimage1DArray uimage2DArray imageBuffer iimageBuffer uimageBuffer " +
    "sampler1D sampler1DShadow sampler1DArray sampler1DArrayShadow isampler1D isampler1DArray usampler1D usampler1DArray " +
    "sampler2DRect sampler2DRectShadow isampler2DRect usampler2DRect samplerBuffer isamplerBuffer usamplerBuffer " +
    "sampler2DMS isampler2DMS usampler2DMS sampler2DMSArray isampler2DMSArray usampler2DMSArray"
).split( " " ) );


// W3C WGSL (Candidate Recommendation Draft, 2026-11-25) の Keyword Summary (26 ワード) と Reserved Words (146 ワード)。数値 uniform は `u_hook` の構造体のメンバーになるので、どちらも使えない
const WGSL_RESERVED_WORDS: ReadonlySet<string> = new Set( (
    "alias break case const const_assert continue continuing default diagnostic discard else enable false fn for if let loop override " +
    "requires return struct switch true var while NULL Self abstract active alignas alignof as asm asm_fragment async attribute auto await " +
    "become cast catch class co_await co_return co_yield coherent column_major common compile compile_fragment concept const_cast consteval " +
    "constexpr constinit crate debugger decltype delete demote demote_to_helper do dynamic_cast enum explicit export extends extern " +
    "external fallthrough filter final finally friend from fxgroup get goto groupshared highp impl implements import inline instanceof " +
    "interface layout lowp macro macro_rules match mediump meta mod module move mut mutable namespace new nil noexcept noinline " +
    "nointerpolation non_coherent noncoherent noperspective null nullptr of operator package packoffset partition pass patch pixelfragment " +
    "precise precision premerge priv protected pub public readonly ref regardless register reinterpret_cast require resource restrict self " +
    "set shared sizeof smooth snorm static static_assert static_cast std subroutine super target template this thread_local throw trait try " +
    "type typedef typeid typename typeof union unless unorm unsafe unsized use using varying virtual volatile wgsl where with writeonly " +
    "yield"
).split( " " ) );


function validWgslMemberName( name: string ): boolean
{
    return name !== "_" && !WGSL_RESERVED_WORDS.has( name );
}


function validateInstanceAttributes( declared: readonly Readonly<MaterialHook.InstanceAttribute>[] ): readonly ( readonly [ string, number ] )[]
{
    if ( !Array.isArray( declared ) ) {
        throw new Error( "MaterialHook: instance_attributes must be an array of { name, size }" );
    }
    const list: ( readonly [ string, number ] )[] = [];
    for ( const { name, size } of declared ) {
        if ( typeof name !== "string" || !INSTANCE_ATTRIBUTE_NAME.test( name ) || RESERVED_INSTANCE_ATTRIBUTE_NAMES.includes( name ) ) {
            throw new Error( `MaterialHook: instance attribute name "${name}" must match ^[a-z][a-z0-9]*(_[a-z0-9]+)*$ and not be reserved` );
        }
        if ( !( size === 1 || size === 2 || size === 3 || size === 4 ) ) {
            throw new Error( `MaterialHook: instance attribute "${name}" must have 1 to 4 components` );
        }
        if ( list.some( ( [ declared_name ] ) => declared_name === name ) ) {
            throw new Error( `MaterialHook: instance attribute "${name}" is declared twice` );
        }
        list.push( Object.freeze( [ name, size ] as const ) );
    }
    return Object.freeze( list );
}


/** {@link MaterialHook.hashFor} のバリアント 1 つの記録。同じ GLEnv で同じ構成のフックが共有する */
interface VariantRecord {
    readonly hash: string;
    // コンパイルを確かめ終えたステージ (STAGE_FRAGMENT / STAGE_VERTEX のビット和)
    verified_stages: number;
}


// MaterialHook.hashFor のバリアント ID マップ (GLEnv ごと)。その GLEnv のシェーダプログラムキャッシュはキーを削除しないため、ID を再利用すると別のフックの
// プログラムと衝突する。そのためマップからも削除せず、GLEnv とともに解放する
const _variant_ids = new WeakMap<GLEnv, Map<string, VariantRecord>>();

// MaterialHook.uniform_format のフォーマット。数値 uniform の名前と型の並びがキー
const _uniform_formats = new Map<string, UniformBufferFormat>();

/** {@link MaterialHook.bindValuesTo} が返す先。描画ごとに Map を作らない */
const _tmp_textures = new Map<string, Texture | undefined>();

// GLEnv を参照したフック集合 (MaterialHook.releaseContext が逆引きする)。フックはその GLEnv が releaseContext されるか GC されるまで保持される
const _hooks_of = new WeakMap<GLEnv, Set<MaterialHook>>();


namespace MaterialHook {


/**
 * {@link MaterialHook} のコンストラクタおよび {@link MaterialHook.lodFade} に指定するオプション
 */
export interface Option {

    /**
     * フラグメントフックの GLSL ソース。`void material( inout MaterialInputs m )`・`void materialFinal( inout FinalInputs f )` のうち
     * 使用するフックポイントの関数を定義する ({@link mapray.MaterialHook} の「fragment: materialFinal」を参照)。省略時はフラグメントステージに介入しない。
     */
    fragment_glsl?: string;

    /**
     * 頂点フックの GLSL ソース。`void materialVertexMesh( inout VertexInputs v )`・`void materialVertex( inout VertexInputs v )`・
     * `void materialVertexWorld( inout VertexInputs v )` のうち使用するフックポイントの関数を定義する ({@link mapray.MaterialHook} の「vertex: 3 つのフックポイント」を参照)。
     * 省略時は頂点ステージに介入しない。
     */
    vertex_glsl?: string;

    /**
     * フラグメントフックの WGSL ソース。`fn material( m: ptr<function, MaterialInputs> )`・`fn materialFinal( f: ptr<function, FinalInputs> )` のうち
     * 使用するフックポイントの関数を定義する。WebGPU で描画するときに `fragment_glsl` の代わりに使用する。
     * 関数名・構造体名・フィールド名は GLSL と同じで、フィールドは `(*m).baseColor` のように参照する。
     * ユーザー uniform とユーザーテクスチャの参照の書き方は {@link mapray.MaterialHook} の「ユーザー uniform」を参照。省略時はフラグメントステージに介入しない。
     * `fragment_glsl` も指定する場合は、`fragment_glsl` と同じフックポイントを定義し、同じ入力 (`.custom0`・`.custom1`・LOD の入力・`.fade`) を参照すること。
     * 異なる場合はフックの構築時に例外を送出する。
     */
    fragment_wgsl?: string;

    /**
     * 頂点フックの WGSL ソース。`fn materialVertexMesh( v: ptr<function, VertexInputs> )`・`fn materialVertex( v: ptr<function, VertexInputs> )`・
     * `fn materialVertexWorld( v: ptr<function, VertexInputs> )` のうち使用するフックポイントの関数を定義する。WebGPU で描画するときに `vertex_glsl` の代わりに使用する。
     * 名前の書き方は {@link mapray.MaterialHook.Option.fragment_wgsl}、ユーザー uniform とユーザーテクスチャの参照の書き方は {@link mapray.MaterialHook} の「ユーザー uniform」と同じ
     * (ユーザーテクスチャは `textureSampleLevel` で参照する)。省略時は頂点ステージに介入しない。
     * `vertex_glsl` も指定する場合は、`vertex_glsl` と同じフックポイントを定義し、同じ入力 (LOD の入力・`.fade`) を参照すること。異なる場合はフックの構築時に例外を送出する。
     */
    vertex_wgsl?: string;

    /**
     * フック内で参照するインスタンス属性の名前と成分数 (1〜4) の配列
     *
     * {@link mapray.InstancedMeshNode.Option.attributes} と同じ形で、同じ配列をそのまま渡せる (`type`・`default` は読まない)。
     * 名前 `<name>` の属性は `v.instance_<name>` / `m.instance_<name>` (成分数 1 は `float`、2〜4 は `vec2`〜`vec4`) として参照できる。
     * 属性名は `^[a-z][a-z0-9]*(_[a-z0-9]+)*$` に一致し、重複せず、かつ予約名 (`color`・`transform`・`screen_error`・`lod_blend`・`level`・`fade`) 以外である必要がある。
     * 値は {@link mapray.InstancedMeshNode.Option.attributes} で同じ名前・成分数を宣言したノードから供給される。
     * ノードが同じ名前・成分数の属性を持たない場合は 0 が渡され、{@link mapray.InstancedMeshNode} から {@link mapray.Viewer.addEventListenerForLog} に警告が通知される。
     */
    instance_attributes?: readonly Readonly<InstanceAttribute>[];

}


/**
 * {@link MaterialHook.Option.instance_attributes} の 1 つの属性の宣言
 */
export interface InstanceAttribute {

    /** 属性名。フック内では `instance_<name>` として参照する */
    name: string;

    /** 成分数 (1 は `float`、2〜4 は `vec2`〜`vec4`) */
    size: 1 | 2 | 3 | 4;

}


} // namespace MaterialHook


export default MaterialHook;
