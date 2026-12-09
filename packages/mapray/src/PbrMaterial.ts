import GeoMath, { Vector2, Vector3, Vector4 } from "./GeoMath";
import { Enum, type EnumType } from "./util/type";
import Texture from "./Texture";
import type ModelTexture from "./ModelTexture";
import BindingBlock from "./animation/BindingBlock";
import EasyBindingBlock from "./animation/EasyBindingBlock";
import Type from "./animation/Type";


// PbrMaterial.creation_serial の次の値
let next_material_serial = 0;


/**
 * PBR マテリアルパラメータ
 *
 * glTF 2.0 の material 1 要素に対応するマテリアル定義オブジェクトである。GPU リソースは保持しない。
 * 各フィールドの意味と既定値は glTF 2.0 仕様の material の既定値に準拠する。
 * カラー値はすべてリニア色空間 (sRGB デコード済み) で保持する。
 *
 * モデルの読み込み時には (モデルデータ, glTF material インデックス) ごとに 1 インスタンスが
 * 生成され、同一 material を参照するプリミティブ間および同一モデルデータから生成されたノード間で共有される。
 * プロパティを変更すると、それを共有するすべての描画に反映される。
 */
class PbrMaterial {

    private _base_color: Vector4;

    private _metallic: number;

    private _roughness: number;

    private _emissive: Vector3;

    private _alpha_mode: PbrMaterial.AlphaMode;

    private _alpha_cutoff: number;

    private _double_sided: boolean;

    private _base_color_texture: Readonly<PbrMaterial.TextureRef> | null;

    private _metallic_roughness_texture: Readonly<PbrMaterial.TextureRef> | null;

    private _normal_texture: Readonly<PbrMaterial.NormalTextureRef> | null;

    private _occlusion_texture: Readonly<PbrMaterial.OcclusionTextureRef> | null;

    private _emissive_texture: Readonly<PbrMaterial.TextureRef> | null;

    private _unlit: boolean;

    private _emissive_strength: number;

    private _emissive_exposure_weight: number;

    private _ior: number;

    private _specular: number;

    private _specular_color: Vector3;
    private _specular_texture: Readonly<PbrMaterial.TextureRef> | null;
    private _specular_color_texture: Readonly<PbrMaterial.TextureRef> | null;
    private _diffuse_roughness: number;
    private _diffuse_roughness_texture: Readonly<PbrMaterial.TextureRef> | null;
    private _transmission: number;
    private _transmission_texture: Readonly<PbrMaterial.TextureRef> | null;
    private _variant_version: number;

    private _clearcoat?: Readonly<PbrMaterial.Clearcoat>;

    private _sheen?: Readonly<PbrMaterial.Sheen>;

    private _iridescence?: Readonly<PbrMaterial.Iridescence>;

    private _anisotropy?: Readonly<PbrMaterial.Anisotropy>;

    private _volume?: Readonly<PbrMaterial.Volume>;

    private _dispersion: number;

    /**
     * 生成された順の番号 (マテリアルごとに一意で、生成のたびに増える)
     * @internal
     */
    readonly creation_serial: number = next_material_serial++;

    private _animation: EasyBindingBlock | null;


    /**
     * @param options  生成オプション。省略したフィールドは glTF 2.0 の既定値になる
     * @throws TypeError  拡張レイヤー (`clearcoat`・`sheen`・`iridescence`・`anisotropy`・`volume`) がオブジェクトでも undefined でもない場合、テクスチャ参照の `texture` が {@link Scene.createTexture} で生成したものでない場合、テクスチャ参照の `transform` がオブジェクトでも undefined でもない場合
     * @throws RangeError テクスチャ参照の `tex_coord` が 0・1 以外の場合
     * @throws Error      `alpha_mode` に未知のαモードを指定した場合、またはテクスチャ参照の `texture` が解放済み ({@link ModelTexture.dispose} 呼び出し後) の場合
     */
    constructor( options: PbrMaterial.Option = {} )
    {
        this._animation = null;
        this._variant_version = 0;

        this._base_color   = GeoMath.createVector4f( options.base_color ?? [1.0, 1.0, 1.0, 1.0] );
        this._metallic     = options.metallic ?? 1.0;
        this._roughness    = options.roughness ?? 1.0;
        this._emissive     = GeoMath.createVector3f( options.emissive ?? [0.0, 0.0, 0.0] );
        this._alpha_mode   = PbrMaterial.AlphaMode.OPAQUE;
        if ( options.alpha_mode !== undefined ) this.setAlphaMode( options.alpha_mode );
        this._alpha_cutoff = options.alpha_cutoff ?? 0.5;
        this._double_sided = options.double_sided ?? false;

        this._base_color_texture         = copyTextureRef( acceptTextureRef( "base_color_texture", options.base_color_texture ) );
        this._metallic_roughness_texture = copyTextureRef( acceptTextureRef( "metallic_roughness_texture", options.metallic_roughness_texture ) );
        this._normal_texture             = copyNormalTextureRef( acceptTextureRef( "normal_texture", options.normal_texture ) );
        this._occlusion_texture          = copyOcclusionTextureRef( acceptTextureRef( "occlusion_texture", options.occlusion_texture ) );
        this._emissive_texture           = copyTextureRef( acceptTextureRef( "emissive_texture", options.emissive_texture ) );

        this._unlit             = options.unlit ?? false;
        this._emissive_strength = options.emissive_strength ?? 1.0;
        this._emissive_exposure_weight = options.emissive_exposure_weight ?? 0.0;
        this._ior               = options.ior ?? 1.5;
        this._specular          = options.specular ?? 1.0;
        this._specular_color    = GeoMath.createVector3f( options.specular_color ?? [1.0, 1.0, 1.0] );
        this._specular_texture       = copyTextureRef( acceptTextureRef( "specular_texture", options.specular_texture ) );
        this._specular_color_texture = copyTextureRef( acceptTextureRef( "specular_color_texture", options.specular_color_texture ) );
        this._diffuse_roughness         = options.diffuse_roughness ?? 0.0;
        this._diffuse_roughness_texture = copyTextureRef( acceptTextureRef( "diffuse_roughness_texture", options.diffuse_roughness_texture ) );
        this._transmission              = options.transmission ?? 0.0;
        this._transmission_texture      = copyTextureRef( acceptTextureRef( "transmission_texture", options.transmission_texture ) );

        this._clearcoat   = copyClearcoat( options.clearcoat );
        this._sheen       = copySheen( options.sheen );
        this._iridescence = copyIridescence( options.iridescence );
        this._anisotropy  = copyAnisotropy( options.anisotropy );
        this._volume      = copyVolume( options.volume );
        this._dispersion  = options.dispersion ?? 0.0;
        this._variant_version = 0;
    }


    /**
     * shader variant を左右する設定 (テクスチャの有無・層・alphaMode など) の変更回数。
     * MeshNode が variant の作り直しを判断する。
     * @internal
     */
    get variant_version(): number { return this._variant_version; }


    /**
     * アニメーションパラメータ設定
     *
     * | パラメータ名      | 型      | 対応する設定 |
     * |-------------------|---------|--------------|
     * | base_color        | vector4 | {@link setBaseColor} |
     * | metallic          | number  | {@link setMetallic} |
     * | roughness         | number  | {@link setRoughness} |
     * | emissive          | vector3 | {@link setEmissive} |
     * | alpha_cutoff      | number  | {@link setAlphaCutoff} |
     * | emissive_strength | number  | {@link setEmissiveStrength} |
     * | ior               | number  | {@link setIor} |
     * | specular          | number  | {@link setSpecular} |
     * | specular_color    | vector3 | {@link setSpecularColor} |
     * | diffuse_roughness | number  | {@link setDiffuseRoughness} |
     * | transmission      | number  | {@link setTransmission} |
     * | dispersion        | number  | {@link setDispersion} |
     */
    get animation(): BindingBlock
    {
        // 3D Tiles 等で大量に生成されるため、アニメーションを使用するマテリアルのみ遅延生成する
        if ( this._animation === null ) {
            this._animation = new EasyBindingBlock();
            this._setupAnimationBindingBlock( this._animation );
        }
        return this._animation;
    }


    private _setupAnimationBindingBlock( block: EasyBindingBlock ): void
    {
        const number  = Type.find( "number" );
        const vector3 = Type.find( "vector3" );
        const vector4 = Type.find( "vector4" );
        block.addEntry( "base_color",        [vector4], null, ( value: any ) => { this.setBaseColor( value ); } );
        block.addEntry( "metallic",          [number],  null, ( value: any ) => { this.setMetallic( value ); } );
        block.addEntry( "roughness",         [number],  null, ( value: any ) => { this.setRoughness( value ); } );
        block.addEntry( "emissive",          [vector3], null, ( value: any ) => { this.setEmissive( value ); } );
        block.addEntry( "alpha_cutoff",      [number],  null, ( value: any ) => { this.setAlphaCutoff( value ); } );
        block.addEntry( "emissive_strength", [number],  null, ( value: any ) => { this.setEmissiveStrength( value ); } );
        block.addEntry( "ior",               [number],  null, ( value: any ) => { this.setIor( value ); } );
        block.addEntry( "specular",          [number],  null, ( value: any ) => { this.setSpecular( value ); } );
        block.addEntry( "specular_color",    [vector3], null, ( value: any ) => { this.setSpecularColor( value ); } );
        block.addEntry( "diffuse_roughness", [number],  null, ( value: any ) => { this.setDiffuseRoughness( value ); } );
        block.addEntry( "transmission",      [number],  null, ( value: any ) => { this.setTransmission( value ); } );
        block.addEntry( "dispersion",        [number],  null, ( value: any ) => { this.setDispersion( value ); } );
    }


    /**
     * ベースカラー係数 (RGBA)
     *
     * リニア色空間、各成分の値域 0〜1。glTF の baseColorFactor に対応する。
     */
    get base_color(): Readonly<Vector4> { return this._base_color; }


    /**
     * ベースカラー係数を設定
     *
     * @param color  ベースカラー (RGBA、リニア色空間、各成分 0〜1)
     */
    setBaseColor( color: Vector4 ): void
    {
        GeoMath.copyVector4( color, this._base_color );
    }


    /**
     * メタリック (金属度)
     *
     * 値域 0〜1 (0 = 誘電体 / 非金属、1 = 金属)。無次元。
     */
    get metallic(): number { return this._metallic; }


    /**
     * メタリック (金属度) を設定
     *
     * @param value  メタリック (0〜1)
     */
    setMetallic( value: number ): void
    {
        this._metallic = value;
    }


    /**
     * ラフネス (粗さ)
     *
     * 値域 0〜1 (0 = 完全鏡面、1 = 最大粗さ)。無次元。
     */
    get roughness(): number { return this._roughness; }


    /**
     * ラフネス (粗さ) を設定
     *
     * @param value  ラフネス (0〜1)
     */
    setRoughness( value: number ): void
    {
        this._roughness = value;
    }


    /**
     * エミッシブ (自己発光) 係数 (RGB)
     *
     * リニア色空間、各成分の値域 0〜1。実際の発光強度は
     * {@link emissive_strength} との積になる。
     */
    get emissive(): Readonly<Vector3> { return this._emissive; }


    /**
     * エミッシブ (自己発光) 係数を設定
     *
     * @param color  エミッシブ係数 (RGB、リニア色空間、各成分 0〜1)
     */
    setEmissive( color: Vector3 ): void
    {
        GeoMath.copyVector3( color, this._emissive );
    }


    /**
     * αモード
     */
    get alpha_mode(): PbrMaterial.AlphaMode { return this._alpha_mode; }


    /**
     * αモードを設定
     *
     * @param mode  αモード
     * @throws Error  未知のαモードを指定した場合
     */
    setAlphaMode( mode: PbrMaterial.AlphaMode ): void
    {
        if ( !ALPHA_MODES.includes( mode ) ) {
            throw new Error( "unknown alpha mode: " + String( mode ) );
        }
        this._alpha_mode = mode;
        ++this._variant_version;
    }


    /**
     * αカットオフ値
     *
     * {@link alpha_mode} が {@link PbrMaterial.AlphaMode.MASK} のとき、α が
     * この値未満のフラグメントを破棄する。値域 0〜1。
     */
    get alpha_cutoff(): number { return this._alpha_cutoff; }


    /**
     * αカットオフ値を設定
     *
     * @param value  αカットオフ値 (0〜1)
     */
    setAlphaCutoff( value: number ): void
    {
        this._alpha_cutoff = value;
    }


    /**
     * 両面レンダリングの有無
     */
    get double_sided(): boolean { return this._double_sided; }


    /**
     * 両面レンダリングの有無を設定
     *
     * @param value  両面レンダリングするとき true
     */
    setDoubleSided( value: boolean ): void
    {
        this._double_sided = value;
        ++this._variant_version;
    }


    /**
     * ベースカラーテクスチャ
     *
     * テクセルは sRGB として解釈される ({@link ModelTexture} を `srgb: true` で生成すること)。null のとき使用しない。
     */
    get base_color_texture(): Readonly<PbrMaterial.TextureRef> | null { return this._base_color_texture; }


    /**
     * ベースカラーテクスチャを設定
     *
     * @param ref  テクスチャ参照 (null で解除)。指定されたオブジェクトはコピーして保持される
     * @throws TypeError  `ref.texture` が {@link Scene.createTexture} で生成したものでない場合、`ref.transform` がオブジェクトでも undefined でもない場合
     * @throws RangeError `ref.tex_coord` が 0・1 以外の場合
     * @throws Error      `ref.texture` が解放済み ({@link ModelTexture.dispose} 呼び出し後) の場合
     */
    setBaseColorTexture( ref: PbrMaterial.TextureRef | null ): void
    {
        this._base_color_texture = copyTextureRef( acceptTextureRef( "base_color_texture", ref ) );
        ++this._variant_version;
    }


    /**
     * メタリック・ラフネステクスチャ
     *
     * B チャンネルがメタリック、G チャンネルがラフネス (リニア値)。null のとき使用しない。
     */
    get metallic_roughness_texture(): Readonly<PbrMaterial.TextureRef> | null { return this._metallic_roughness_texture; }


    /**
     * メタリック・ラフネステクスチャを設定
     *
     * @param ref  テクスチャ参照 (null で解除)。指定されたオブジェクトはコピーして保持される
     * @throws TypeError  `ref.texture` が {@link Scene.createTexture} で生成したものでない場合、`ref.transform` がオブジェクトでも undefined でもない場合
     * @throws RangeError `ref.tex_coord` が 0・1 以外の場合
     * @throws Error      `ref.texture` が解放済み ({@link ModelTexture.dispose} 呼び出し後) の場合
     */
    setMetallicRoughnessTexture( ref: PbrMaterial.TextureRef | null ): void
    {
        this._metallic_roughness_texture = copyTextureRef( acceptTextureRef( "metallic_roughness_texture", ref ) );
        ++this._variant_version;
    }


    /**
     * 法線テクスチャ
     *
     * タンジェント空間法線マップ (RGB、リニア値)。null のとき使用しない。
     */
    get normal_texture(): Readonly<PbrMaterial.NormalTextureRef> | null { return this._normal_texture; }


    /**
     * 法線テクスチャを設定
     *
     * @param ref  テクスチャ参照 (null で解除)。指定されたオブジェクトはコピーして保持される
     * @throws TypeError  `ref.texture` が {@link Scene.createTexture} で生成したものでない場合、`ref.transform` がオブジェクトでも undefined でもない場合
     * @throws RangeError `ref.tex_coord` が 0・1 以外の場合
     * @throws Error      `ref.texture` が解放済み ({@link ModelTexture.dispose} 呼び出し後) の場合
     */
    setNormalTexture( ref: PbrMaterial.NormalTextureRef | null ): void
    {
        this._normal_texture = copyNormalTextureRef( acceptTextureRef( "normal_texture", ref ) );
        ++this._variant_version;
    }


    /**
     * オクルージョンテクスチャ
     *
     * R チャンネルがアンビエントオクルージョン (リニア値、値域 0〜1)。null のとき使用しない。
     */
    get occlusion_texture(): Readonly<PbrMaterial.OcclusionTextureRef> | null { return this._occlusion_texture; }


    /**
     * オクルージョンテクスチャを設定
     *
     * @param ref  テクスチャ参照 (null で解除)。指定されたオブジェクトはコピーして保持される
     * @throws TypeError  `ref.texture` が {@link Scene.createTexture} で生成したものでない場合、`ref.transform` がオブジェクトでも undefined でもない場合
     * @throws RangeError `ref.tex_coord` が 0・1 以外の場合
     * @throws Error      `ref.texture` が解放済み ({@link ModelTexture.dispose} 呼び出し後) の場合
     */
    setOcclusionTexture( ref: PbrMaterial.OcclusionTextureRef | null ): void
    {
        this._occlusion_texture = copyOcclusionTextureRef( acceptTextureRef( "occlusion_texture", ref ) );
        ++this._variant_version;
    }


    /**
     * エミッシブテクスチャ
     *
     * テクセルは sRGB として解釈される ({@link ModelTexture} を `srgb: true` で生成すること)。null のとき使用しない。
     */
    get emissive_texture(): Readonly<PbrMaterial.TextureRef> | null { return this._emissive_texture; }


    /**
     * エミッシブテクスチャを設定
     *
     * @param ref  テクスチャ参照 (null で解除)。指定されたオブジェクトはコピーして保持される
     * @throws TypeError  `ref.texture` が {@link Scene.createTexture} で生成したものでない場合、`ref.transform` がオブジェクトでも undefined でもない場合
     * @throws RangeError `ref.tex_coord` が 0・1 以外の場合
     * @throws Error      `ref.texture` が解放済み ({@link ModelTexture.dispose} 呼び出し後) の場合
     */
    setEmissiveTexture( ref: PbrMaterial.TextureRef | null ): void
    {
        this._emissive_texture = copyTextureRef( acceptTextureRef( "emissive_texture", ref ) );
        ++this._variant_version;
    }


    /**
     * ライティングの無効化 (KHR_materials_unlit)
     *
     * true のときシェーディングを行わずベースカラーをそのまま出力する。
     */
    get unlit(): boolean { return this._unlit; }


    /**
     * ライティングの無効化を設定
     *
     * @param value  ライティングを無効にするとき true
     */
    setUnlit( value: boolean ): void
    {
        this._unlit = value;
        ++this._variant_version;
    }


    /**
     * エミッシブ強度倍率 (KHR_materials_emissive_strength)
     *
     * {@link emissive} に乗算される。値域 0 以上 (1.0 を超える HDR 値も可)。無次元。
     */
    get emissive_strength(): number { return this._emissive_strength; }


    /**
     * エミッシブ強度倍率を設定
     *
     * @param value  エミッシブ強度倍率 (0 以上)
     */
    setEmissiveStrength( value: number ): void
    {
        this._emissive_strength = value;
    }


    /**
     * エミッシブの露出補正ウェイト
     *
     * 0 は表示色基準 (glTF の既定値): シーン露出に依らず {@link emissive} × {@link emissive_strength} の値が
     * トーンマップ前の表示色空間で維持される。1 は物理輝度基準: 直射日光下のサーフェスと同様にシーン露出が適用される
     * (夜間は明るく、昼間は相対的に抑えられる)。中間値は線形補間。
     */
    get emissive_exposure_weight(): number { return this._emissive_exposure_weight; }


    /**
     * エミッシブの露出補正ウェイトを設定
     *
     * @param value  0 (表示色基準) 〜 1 (物理輝度基準)
     */
    setEmissiveExposureWeight( value: number ): void
    {
        this._emissive_exposure_weight = value;
    }


    /**
     * 屈折率 (KHR_materials_ior)
     *
     * 誘電体 (非金属) の垂直入射フレネル反射率 F0 の計算に使用する。無次元。既定値 1.5 (F0 = 0.04 に相当)。
     */
    get ior(): number { return this._ior; }


    /**
     * 屈折率を設定
     *
     * @param value  屈折率 (1 以上)
     */
    setIor( value: number ): void
    {
        this._ior = value;
    }


    /**
     * スペキュラ強度 (KHR_materials_specular の specularFactor)
     *
     * 誘電体 (非金属) の F0 および F90 のフレネル反射率をスケールする。値域 0〜1。無次元。
     */
    get specular(): number { return this._specular; }


    /**
     * スペキュラ強度を設定
     *
     * @param value  スペキュラ強度 (0〜1)
     */
    setSpecular( value: number ): void
    {
        this._specular = value;
    }


    /**
     * スペキュラカラー (KHR_materials_specular の specularColorFactor)
     *
     * 誘電体 (非金属) の F0 反射率を RGB でスケールする。リニア色空間、各成分 0 以上。
     */
    get specular_color(): Readonly<Vector3> { return this._specular_color; }


    /**
     * スペキュラカラーを設定
     *
     * @param color  スペキュラカラー (RGB、リニア色空間、各成分 0 以上)
     */
    setSpecularColor( color: Vector3 ): void
    {
        GeoMath.copyVector3( color, this._specular_color );
    }


    /**
     * スペキュラ強度テクスチャ (KHR_materials_specular の specularTexture)
     *
     * A チャンネル (リニア値) を {@link specular} に乗算する。null のとき使用しない。
     */
    get specular_texture(): Readonly<PbrMaterial.TextureRef> | null { return this._specular_texture; }


    /**
     * スペキュラ強度テクスチャを設定
     *
     * @param ref  テクスチャ参照 (null で解除)。指定されたオブジェクトはコピーして保持される
     * @throws TypeError  `ref.texture` が {@link Scene.createTexture} で生成したものでない場合、`ref.transform` がオブジェクトでも undefined でもない場合
     * @throws RangeError `ref.tex_coord` が 0・1 以外の場合
     * @throws Error      `ref.texture` が解放済み ({@link ModelTexture.dispose} 呼び出し後) の場合
     */
    setSpecularTexture( ref: PbrMaterial.TextureRef | null ): void
    {
        this._specular_texture = copyTextureRef( acceptTextureRef( "specular_texture", ref ) );
        ++this._variant_version;
    }


    /**
     * スペキュラカラーテクスチャ (KHR_materials_specular の specularColorTexture)
     *
     * RGB を sRGB として解釈し ({@link ModelTexture} を `srgb: true` で生成すること)、{@link specular_color} に乗算する。null のとき使用しない。
     */
    get specular_color_texture(): Readonly<PbrMaterial.TextureRef> | null { return this._specular_color_texture; }


    /**
     * スペキュラカラーテクスチャを設定
     *
     * @param ref  テクスチャ参照 (null で解除)。指定されたオブジェクトはコピーして保持される
     * @throws TypeError  `ref.texture` が {@link Scene.createTexture} で生成したものでない場合、`ref.transform` がオブジェクトでも undefined でもない場合
     * @throws RangeError `ref.tex_coord` が 0・1 以外の場合
     * @throws Error      `ref.texture` が解放済み ({@link ModelTexture.dispose} 呼び出し後) の場合
     */
    setSpecularColorTexture( ref: PbrMaterial.TextureRef | null ): void
    {
        this._specular_color_texture = copyTextureRef( acceptTextureRef( "specular_color_texture", ref ) );
        ++this._variant_version;
    }


    /**
     * ディフューズラフネス (KHR_materials_diffuse_roughness の diffuseRoughnessFactor)
     *
     * 0 で Lambert 拡散、1 で最大粗さの拡散反射 (EON モデル)。値域 0〜1。Oren–Nayar の粗さパラメータ σ (マイクロファセット傾斜角の
     * 標準偏差) に換算すると σ = 値 × π/2 であり、1 は σ = π/2 に相当する (Portsmouth et al. 2025, Fig. 3: r = 1/2 が σ = π/4)。
     * `standard` 以上の PBR 品質で有効となる。
     */
    get diffuse_roughness(): number { return this._diffuse_roughness; }


    /**
     * ディフューズラフネスを設定
     *
     * @param value  ディフューズラフネス (0〜1)
     */
    setDiffuseRoughness( value: number ): void
    {
        // 0 ↔ 正の切り替えは shader variant (EON の有無) を変える
        if ( ( this._diffuse_roughness > 0 ) !== ( value > 0 ) ) ++this._variant_version;
        this._diffuse_roughness = value;
    }


    /**
     * ディフューズラフネステクスチャ (KHR_materials_diffuse_roughness の diffuseRoughnessTexture)
     *
     * R チャンネル (リニア値) を {@link diffuse_roughness} に乗算する。null のとき使用しない。
     */
    get diffuse_roughness_texture(): Readonly<PbrMaterial.TextureRef> | null { return this._diffuse_roughness_texture; }


    /**
     * ディフューズラフネステクスチャを設定
     *
     * @param ref  テクスチャ参照 (null で解除)。指定されたオブジェクトはコピーして保持される
     * @throws TypeError  `ref.texture` が {@link Scene.createTexture} で生成したものでない場合、`ref.transform` がオブジェクトでも undefined でもない場合
     * @throws RangeError `ref.tex_coord` が 0・1 以外の場合
     * @throws Error      `ref.texture` が解放済み ({@link ModelTexture.dispose} 呼び出し後) の場合
     */
    setDiffuseRoughnessTexture( ref: PbrMaterial.TextureRef | null ): void
    {
        this._diffuse_roughness_texture = copyTextureRef( acceptTextureRef( "diffuse_roughness_texture", ref ) );
        ++this._variant_version;
    }


    /**
     * 透過率 (KHR_materials_transmission の transmissionFactor)
     *
     * サーフェスに入射した光のうち、拡散反射せずに透過する割合。値域 0〜1。0 で不透明。
     * 透過サーフェスは不透明パス描画後のカラーバッファのコピーをラフネスに応じてミップサンプリングして
     * 透過・屈折を表現する (金属成分は透過しない)。カラーバッファのコピーは水面描画前に取得されるため
     * 水面は透過対象に含まれず、コピーを取得しないフレーム (地表の不透明度が 1 未満のとき) では
     * 透過率 0 として描画する。{@link alpha_mode} が BLEND の場合は通常のアルファブレンドとして描画し、
     * transmission は適用しない。シーングラフのノードのみが対象で、PBR 品質が `full` のときに有効となる。
     */
    get transmission(): number { return this._transmission; }


    /**
     * 透過率を設定
     *
     * @param value  透過率 (0〜1)
     */
    setTransmission( value: number ): void
    {
        // 0 ↔ 正の切り替えは shader variant と描画順 (コピーを読むバケツ) を変える
        if ( ( this._transmission > 0 ) !== ( value > 0 ) ) ++this._variant_version;
        this._transmission = value;
    }


    /**
     * 透過率テクスチャ (KHR_materials_transmission の transmissionTexture)
     *
     * R チャンネル (リニア値) を {@link transmission} に乗算する。null のとき使用しない。
     */
    get transmission_texture(): Readonly<PbrMaterial.TextureRef> | null { return this._transmission_texture; }


    /**
     * 透過率テクスチャを設定
     *
     * @param ref  テクスチャ参照 (null で解除)。指定されたオブジェクトはコピーして保持される
     * @throws TypeError  `ref.texture` が {@link Scene.createTexture} で生成したものでない場合、`ref.transform` がオブジェクトでも undefined でもない場合
     * @throws RangeError `ref.tex_coord` が 0・1 以外の場合
     * @throws Error      `ref.texture` が解放済み ({@link ModelTexture.dispose} 呼び出し後) の場合
     */
    setTransmissionTexture( ref: PbrMaterial.TextureRef | null ): void
    {
        this._transmission_texture = copyTextureRef( acceptTextureRef( "transmission_texture", ref ) );
        ++this._variant_version;
    }


    /**
     * クリアコートレイヤー (KHR_materials_clearcoat)
     *
     * undefined のときクリアコートなし。
     */
    get clearcoat(): Readonly<PbrMaterial.Clearcoat> | undefined { return this._clearcoat; }


    /**
     * クリアコートレイヤーを設定
     *
     * @param value  クリアコートレイヤーのパラメータ (undefined で解除)。指定されたオブジェクトはコピーして保持される
     * @throws TypeError  `value` がオブジェクトでも undefined でもない場合、テクスチャ参照の `texture` が {@link Scene.createTexture} で生成したものでない場合、テクスチャ参照の `transform` がオブジェクトでも undefined でもない場合
     * @throws RangeError テクスチャ参照の `tex_coord` が 0・1 以外の場合
     * @throws Error      テクスチャ参照の `texture` が解放済み ({@link ModelTexture.dispose} 呼び出し後) の場合
     */
    setClearcoat( value?: PbrMaterial.Clearcoat ): void
    {
        this._clearcoat = copyClearcoat( value );
        ++this._variant_version;
    }


    /**
     * シーン (ファブリック光沢) レイヤー (KHR_materials_sheen)
     *
     * undefined のときシーンレイヤーなし。
     */
    get sheen(): Readonly<PbrMaterial.Sheen> | undefined { return this._sheen; }


    /**
     * シーン (ファブリック光沢) レイヤーを設定
     *
     * @param value  シーンレイヤーのパラメータ (undefined で解除)。指定されたオブジェクトはコピーして保持される
     * @throws TypeError  `value` がオブジェクトでも undefined でもない場合、テクスチャ参照の `texture` が {@link Scene.createTexture} で生成したものでない場合、テクスチャ参照の `transform` がオブジェクトでも undefined でもない場合
     * @throws RangeError テクスチャ参照の `tex_coord` が 0・1 以外の場合
     * @throws Error      テクスチャ参照の `texture` が解放済み ({@link ModelTexture.dispose} 呼び出し後) の場合
     */
    setSheen( value?: PbrMaterial.Sheen ): void
    {
        this._sheen = copySheen( value );
        ++this._variant_version;
    }


    /**
     * イリデッセンス (薄膜干渉) レイヤー (KHR_materials_iridescence)
     *
     * undefined のとき薄膜干渉なし。
     */
    get iridescence(): Readonly<PbrMaterial.Iridescence> | undefined { return this._iridescence; }


    /**
     * イリデッセンス (薄膜干渉) レイヤーを設定
     *
     * @param value  イリデッセンスレイヤーのパラメータ (undefined で解除)。指定されたオブジェクトはコピーして保持される
     * @throws TypeError  `value` がオブジェクトでも undefined でもない場合、テクスチャ参照の `texture` が {@link Scene.createTexture} で生成したものでない場合、テクスチャ参照の `transform` がオブジェクトでも undefined でもない場合
     * @throws RangeError テクスチャ参照の `tex_coord` が 0・1 以外の場合
     * @throws Error      テクスチャ参照の `texture` が解放済み ({@link ModelTexture.dispose} 呼び出し後) の場合
     */
    setIridescence( value?: PbrMaterial.Iridescence ): void
    {
        this._iridescence = copyIridescence( value );
        ++this._variant_version;
    }


    /**
     * 異方性反射 (KHR_materials_anisotropy)
     *
     * undefined のとき等方性反射。PBR 品質が `full` のときに有効となる。
     */
    get anisotropy(): Readonly<PbrMaterial.Anisotropy> | undefined { return this._anisotropy; }


    /**
     * 異方性反射を設定
     *
     * @param value  パラメータ (undefined で解除)。指定されたオブジェクトはコピーして保持される
     * @throws TypeError  `value` がオブジェクトでも undefined でもない場合、テクスチャ参照の `texture` が {@link Scene.createTexture} で生成したものでない場合、テクスチャ参照の `transform` がオブジェクトでも undefined でもない場合
     * @throws RangeError テクスチャ参照の `tex_coord` が 0・1 以外の場合
     * @throws Error      テクスチャ参照の `texture` が解放済み ({@link ModelTexture.dispose} 呼び出し後) の場合
     */
    setAnisotropy( value?: PbrMaterial.Anisotropy ): void
    {
        this._anisotropy = copyAnisotropy( value );
        ++this._variant_version;
    }


    /**
     * ボリューム (透過の厚みと吸収) (KHR_materials_volume)
     *
     * undefined のとき薄肉サーフェス (Thin-walled: 屈折および吸収なし)。{@link transmission} が 0 より大きいときのみ有効。
     */
    get volume(): Readonly<PbrMaterial.Volume> | undefined { return this._volume; }


    /**
     * ボリューム (透過の厚みと吸収) を設定
     *
     * @param value  パラメータ (undefined で薄肉サーフェスに戻す)。指定されたオブジェクトはコピーして保持される
     * @throws TypeError  `value` がオブジェクトでも undefined でもない場合、テクスチャ参照の `texture` が {@link Scene.createTexture} で生成したものでない場合、テクスチャ参照の `transform` がオブジェクトでも undefined でもない場合
     * @throws RangeError テクスチャ参照の `tex_coord` が 0・1 以外の場合
     * @throws Error      テクスチャ参照の `texture` が解放済み ({@link ModelTexture.dispose} 呼び出し後) の場合
     */
    setVolume( value?: PbrMaterial.Volume ): void
    {
        this._volume = copyVolume( value );
        ++this._variant_version;
    }


    /**
     * 分散 (KHR_materials_dispersion の dispersion)
     *
     * 波長による屈折率差の強度 (20 / アッベ数)。0 で分散なし。{@link transmission} と
     * {@link volume} を持つシーングラフのノードで PBR 品質が `full` のときのみ有効となり (ModelEntity では無効)、
     * 透過光を RGB チャンネルごとに異なる屈折率 (ior ∓ (ior - 1) × 0.025 × dispersion) でサンプリングする。
     */
    get dispersion(): number { return this._dispersion; }


    /**
     * 分散を設定
     *
     * @param value  分散 (0 以上。20 / アッベ数)
     */
    setDispersion( value: number ): void
    {
        // 0 ↔ 正の切り替えは shader variant を変える
        if ( ( this._dispersion > 0 ) !== ( value > 0 ) ) ++this._variant_version;
        this._dispersion = value;
    }

}



namespace PbrMaterial {



/**
 * {@link PbrMaterial} の生成オプション
 *
 * 各フィールドの意味と既定値は同名のプロパティを参照。
 */
export interface Option {

    /** ベースカラー係数 (RGBA、リニア色空間、各成分 0〜1) */
    base_color?: Vector4;

    /** メタリック (金属度、0〜1) */
    metallic?: number;

    /** ラフネス (粗さ、0〜1) */
    roughness?: number;

    /** エミッシブ (自己発光) 係数 (RGB、リニア色空間、各成分 0〜1) */
    emissive?: Vector3;

    /** αモード */
    alpha_mode?: AlphaMode;

    /** αカットオフ値 (0〜1) */
    alpha_cutoff?: number;

    /** 両面レンダリングの有無 */
    double_sided?: boolean;

    /** ベースカラーテクスチャ */
    base_color_texture?: Readonly<TextureRef> | null;

    /** メタリック・ラフネステクスチャ */
    metallic_roughness_texture?: Readonly<TextureRef> | null;

    /** 法線テクスチャ */
    normal_texture?: Readonly<NormalTextureRef> | null;

    /** オクルージョンテクスチャ */
    occlusion_texture?: Readonly<OcclusionTextureRef> | null;

    /** エミッシブテクスチャ */
    emissive_texture?: Readonly<TextureRef> | null;

    /** ライティングの無効化 (KHR_materials_unlit) */
    unlit?: boolean;

    /** エミッシブ強度倍率 (KHR_materials_emissive_strength、0 以上) */
    emissive_strength?: number;

    /** エミッシブの露出補正ウェイト (0: 表示色基準、1: 物理輝度基準。既定値 0) */
    emissive_exposure_weight?: number;

    /** 屈折率 (KHR_materials_ior、1 以上) */
    ior?: number;

    /** スペキュラ強度 (KHR_materials_specular、0〜1) */
    specular?: number;

    /** スペキュラカラー (KHR_materials_specular、RGB、リニア色空間) */
    specular_color?: Vector3;

    /** スペキュラ強度テクスチャ (KHR_materials_specular、A チャンネル) */
    specular_texture?: Readonly<TextureRef> | null;

    /** スペキュラカラーテクスチャ (KHR_materials_specular、RGB、sRGB。ModelTexture は srgb: true で生成する) */
    specular_color_texture?: Readonly<TextureRef> | null;

    /** ディフューズラフネス (KHR_materials_diffuse_roughness、0〜1。既定値 0 = Lambert) */
    diffuse_roughness?: number;

    /** ディフューズラフネステクスチャ (KHR_materials_diffuse_roughness、R チャンネル、リニア値。ModelTexture は srgb なしで生成する) */
    diffuse_roughness_texture?: Readonly<TextureRef> | null;

    /** 透過率 (KHR_materials_transmission、0〜1。既定値 0 = 不透明) */
    transmission?: number;

    /** 透過率テクスチャ (KHR_materials_transmission、R チャンネル、リニア値) */
    transmission_texture?: Readonly<TextureRef> | null;

    /** クリアコートレイヤー (KHR_materials_clearcoat) */
    clearcoat?: Clearcoat;

    /** シーン (ファブリック光沢) レイヤー (KHR_materials_sheen) */
    sheen?: Sheen;

    /** イリデッセンス (薄膜干渉) レイヤー (KHR_materials_iridescence) */
    iridescence?: Iridescence;

    /** 異方性反射 (KHR_materials_anisotropy) */
    anisotropy?: Anisotropy;

    /** ボリューム (透過の厚みと吸収) (KHR_materials_volume) */
    volume?: Volume;

    /** 分散 (KHR_materials_dispersion、20 / アッベ数。既定値 0 = 分散なし) */
    dispersion?: number;

}



/**
 * @enum
 * αモードの列挙型
 *
 * glTF 2.0 の material.alphaMode に対応する値の型である。
 */
export const AlphaMode = Enum({

    /**
     * α を無視して不透明として描画する (既定値)
     */
    OPAQUE: "OPAQUE",


    /**
     * α が {@link PbrMaterial.alpha_cutoff} 未満のフラグメントを破棄する
     */
    MASK: "MASK",


    /**
     * α 値で背景と合成する
     */
    BLEND: "BLEND",

});

/** @hidden */
export type AlphaMode = EnumType<typeof AlphaMode>;



/**
 * テクスチャ 1 枚分の参照
 */
export interface TextureRef {

    /**
     * 参照するテクスチャ ({@link Scene.createTexture} で生成したもの)
     *
     * カラーテクスチャ (ベースカラー・エミッシブ・スペキュラカラー・シーンカラー) は `srgb: true` で生成したもの、
     * 非カラーデータ (メタリック・ラフネス・法線・オクルージョン等) は既定 (リニア: `srgb: false`) で生成したものを指定する。
     */
    texture: ModelTexture;

    /**
     * 使用する TEXCOORD セット番号 (0 または 1)
     *
     * @defaultValue 0
     */
    tex_coord?: 0 | 1;

    /** UV 変換 (KHR_texture_transform 相当)。省略時は恒等変換 */
    transform?: Readonly<TextureTransform>;

}


/**
 * 法線テクスチャの参照
 */
export interface NormalTextureRef extends TextureRef {

    /**
     * 法線の XY 成分に掛けるスケール。無次元
     *
     * @defaultValue 1
     */
    scale?: number;

}


/**
 * オクルージョンテクスチャの参照
 */
export interface OcclusionTextureRef extends TextureRef {

    /**
     * オクルージョンの適用強度。値域 0〜1
     *
     * @defaultValue 1
     */
    strength?: number;

}


/**
 * テクスチャの UV 変換 (KHR_texture_transform 相当)
 *
 * `uv' = T(offset) * R(rotation) * S(scale) * uv` の順で適用される。
 */
export interface TextureTransform {

    /** UV オフセット。省略時 [0, 0] */
    offset?: Readonly<Vector2>;

    /** 回転角 (Degrees)。省略時 0 */
    rotation?: number;

    /** UV スケール。省略時 [1, 1] */
    scale?: Readonly<Vector2>;

}


/**
 * クリアコートレイヤーのパラメータ (KHR_materials_clearcoat)
 */
export interface Clearcoat {

    /** クリアコート強度。値域 0〜1 (0 はレイヤーなしと同等)。無次元 */
    factor: number;

    /** クリアコートレイヤーのラフネス。値域 0〜1。無次元 */
    roughness: number;

    /** クリアコート強度テクスチャ (R チャンネル、リニア値)。null または省略時は使用しない */
    texture?: Readonly<TextureRef> | null;

    /** クリアコートラフネステクスチャ (G チャンネル、リニア値)。null または省略時は使用しない */
    roughness_texture?: Readonly<TextureRef> | null;

    /** クリアコートレイヤーの法線テクスチャ。null または省略時は使用しない */
    normal_texture?: Readonly<NormalTextureRef> | null;

}


/**
 * シーン (ファブリック光沢) レイヤーのパラメータ (KHR_materials_sheen)
 */
export interface Sheen {

    /** シーンカラー。リニア色空間、各成分 0〜1 ([0,0,0] はレイヤーなしと同等) */
    color: Readonly<Vector3>;

    /** シーンのラフネス。値域 0〜1。無次元 */
    roughness: number;

    /** シーンカラーテクスチャ (RGB、sRGB として解釈。ModelTexture は srgb: true で生成する)。null または省略時は使用しない */
    color_texture?: Readonly<TextureRef> | null;

    /** シーンラフネステクスチャ (A チャンネル、リニア値)。null または省略時は使用しない */
    roughness_texture?: Readonly<TextureRef> | null;

}


/**
 * イリデッセンス (薄膜干渉) レイヤーのパラメータ (KHR_materials_iridescence)
 */
export interface Iridescence {

    /** 薄膜干渉の強度。値域 0〜1 (0 はレイヤーなしと同等)。無次元 */
    factor: number;

    /** 薄膜の屈折率。無次元、glTF の既定値 1.3 */
    ior: number;

    /** 薄膜厚の最小値。単位ナノメートル、glTF の既定値 100 */
    thickness_minimum: number;

    /** 薄膜厚の最大値。単位ナノメートル、glTF の既定値 400 */
    thickness_maximum: number;

    /** 薄膜干渉強度テクスチャ (R チャンネル、リニア値)。null または省略時は使用しない */
    texture?: Readonly<TextureRef> | null;

    /** 薄膜厚テクスチャ (G チャンネルで最小値〜最大値を線形補間、リニア値)。null または省略時は使用しない */
    thickness_texture?: Readonly<TextureRef> | null;

}


/**
 * 異方性反射のパラメータ (KHR_materials_anisotropy)
 */
export interface Anisotropy {

    /** 異方性の強度。値域 0〜1 (0 は等方性反射と同等)。無次元 */
    strength: number;

    /** 異方性の方向。タンジェント軸から反時計回りの回転角 (Degrees) */
    rotation: number;

    /** 異方性テクスチャ (RG がタンジェント空間での方向ベクトル ([0,1] → [-1,1])、B が強度。リニア値)。null または省略時は使用しない */
    texture?: Readonly<TextureRef> | null;

}


/**
 * ボリューム (透過の厚みと吸収) のパラメータ (KHR_materials_volume)
 */
export interface Volume {

    /** サーフェス内部の厚み。メッシュのローカル座標系での距離で表し、ノードのスケールが適用される (インスタンス行列のスケールは適用されない)。0 以下の場合は薄肉サーフェス (Thin-walled) として扱われる */
    thickness: number;

    /** 厚みテクスチャ (G チャンネルで 0〜thickness をスケール、リニア値)。null または省略時は使用しない */
    thickness_texture?: Readonly<TextureRef> | null;

    /** 白色光がこの距離 (ワールド空間、単位: m) 進むと attenuation_color まで減衰する。Infinity で吸収なし */
    attenuation_distance: number;

    /** 減衰カラー (RGB、リニア色空間) */
    attenuation_color: Readonly<Vector3>;

}



}



const ALPHA_MODES: readonly PbrMaterial.AlphaMode[] = Object.values( PbrMaterial.AlphaMode );


function acceptTextureRef<T extends PbrMaterial.TextureRef>( slot: string, ref: Readonly<T> | null | undefined ): Readonly<T> | null
{
    if ( ref === null || ref === undefined ) return null;
    if ( !( ref.texture instanceof Texture ) ) {
        throw new TypeError( "PbrMaterial: " + slot + " must be created by Scene.createTexture()" );
    }
    if ( ref.texture.handle.destroyed ) {
        throw new Error( "PbrMaterial: " + slot + " must not be a disposed texture" );
    }
    const tex_coord: unknown = ref.tex_coord;
    if ( tex_coord !== undefined && tex_coord !== 0 && tex_coord !== 1 ) {
        throw new RangeError( "PbrMaterial: " + slot + ".tex_coord must be 0 or 1: " + String( tex_coord ) );
    }
    const transform: unknown = ref.transform;
    if ( transform !== undefined && ( typeof transform !== "object" || transform === null ) ) {
        throw new TypeError( "PbrMaterial: " + slot + ".transform must be an object or undefined" );
    }
    return ref;
}


// 呼び出し側が後から中身を書き換えると、variant の選択 (variant_version) と描画が食い違うので、写して凍結する
function copyTextureRef( ref: Readonly<PbrMaterial.TextureRef> | null | undefined ): Readonly<PbrMaterial.TextureRef> | null
{
    if ( !ref ) return null;
    return Object.freeze( { texture: ref.texture, tex_coord: ref.tex_coord ?? 0, transform: copyTransform( ref.transform ) } );
}


function copyNormalTextureRef( ref: Readonly<PbrMaterial.NormalTextureRef> | null | undefined ): Readonly<PbrMaterial.NormalTextureRef> | null
{
    if ( !ref ) return null;
    return Object.freeze( { texture: ref.texture, tex_coord: ref.tex_coord ?? 0, transform: copyTransform( ref.transform ), scale: ref.scale ?? 1.0 } );
}


function copyOcclusionTextureRef( ref: Readonly<PbrMaterial.OcclusionTextureRef> | null | undefined ): Readonly<PbrMaterial.OcclusionTextureRef> | null
{
    if ( !ref ) return null;
    return Object.freeze( { texture: ref.texture, tex_coord: ref.tex_coord ?? 0, transform: copyTransform( ref.transform ), strength: ref.strength ?? 1.0 } );
}


function copyTransform( t: Readonly<PbrMaterial.TextureTransform> | undefined ): Readonly<PbrMaterial.TextureTransform> | undefined
{
    if ( t === undefined ) return undefined;
    return Object.freeze( {
        // 複製するだけなので、Readonly を外して GeoMath に渡してよい
        offset:   t.offset && GeoMath.createVector2( t.offset as Vector2 ),
        rotation: t.rotation,
        scale:    t.scale && GeoMath.createVector2( t.scale as Vector2 ),
    } );
}


// null は省略の意味を持たない (Option の型も setter の引数も undefined だけを許す)
function acceptLayer<T extends object>( name: string, v: Readonly<T> | undefined ): v is Readonly<T>
{
    if ( v === undefined ) return false;
    if ( typeof v !== "object" || v === null ) {
        throw new TypeError( "PbrMaterial: " + name + " must be an object or undefined" );
    }
    return true;
}


function copyClearcoat( v: Readonly<PbrMaterial.Clearcoat> | undefined ): Readonly<PbrMaterial.Clearcoat> | undefined
{
    if ( !acceptLayer( "clearcoat", v ) ) return undefined;
    return Object.freeze( {
        factor:            v.factor,
        roughness:         v.roughness,
        texture:           copyTextureRef( acceptTextureRef( "clearcoat.texture", v.texture ) ),
        roughness_texture: copyTextureRef( acceptTextureRef( "clearcoat.roughness_texture", v.roughness_texture ) ),
        normal_texture:    copyNormalTextureRef( acceptTextureRef( "clearcoat.normal_texture", v.normal_texture ) ),
    } );
}


function copySheen( v: Readonly<PbrMaterial.Sheen> | undefined ): Readonly<PbrMaterial.Sheen> | undefined
{
    if ( !acceptLayer( "sheen", v ) ) return undefined;
    return Object.freeze( {
        color:             GeoMath.createVector3( v.color as Vector3 ),
        roughness:         v.roughness,
        color_texture:     copyTextureRef( acceptTextureRef( "sheen.color_texture", v.color_texture ) ),
        roughness_texture: copyTextureRef( acceptTextureRef( "sheen.roughness_texture", v.roughness_texture ) ),
    } );
}


function copyIridescence( v: Readonly<PbrMaterial.Iridescence> | undefined ): Readonly<PbrMaterial.Iridescence> | undefined
{
    if ( !acceptLayer( "iridescence", v ) ) return undefined;
    return Object.freeze( {
        factor:            v.factor,
        ior:               v.ior,
        thickness_minimum: v.thickness_minimum,
        thickness_maximum: v.thickness_maximum,
        texture:           copyTextureRef( acceptTextureRef( "iridescence.texture", v.texture ) ),
        thickness_texture: copyTextureRef( acceptTextureRef( "iridescence.thickness_texture", v.thickness_texture ) ),
    } );
}


function copyAnisotropy( v: Readonly<PbrMaterial.Anisotropy> | undefined ): Readonly<PbrMaterial.Anisotropy> | undefined
{
    if ( !acceptLayer( "anisotropy", v ) ) return undefined;
    return Object.freeze( {
        strength: v.strength,
        rotation: v.rotation,
        texture:  copyTextureRef( acceptTextureRef( "anisotropy.texture", v.texture ) ),
    } );
}


function copyVolume( v: Readonly<PbrMaterial.Volume> | undefined ): Readonly<PbrMaterial.Volume> | undefined
{
    if ( !acceptLayer( "volume", v ) ) return undefined;
    return Object.freeze( {
        thickness:            v.thickness,
        thickness_texture:    copyTextureRef( acceptTextureRef( "volume.thickness_texture", v.thickness_texture ) ),
        attenuation_distance: v.attenuation_distance,
        attenuation_color:    GeoMath.createVector3( v.attenuation_color as Vector3 ),
    } );
}



export default PbrMaterial;
