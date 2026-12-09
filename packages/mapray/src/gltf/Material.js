import TextureInfo from "./TextureInfo";
import NormalTextureInfo from "./NormalTextureInfo";
import OcclusionTextureInfo from "./OcclusionTextureInfo";
import CommonData from "./CommonData";
import { LogCode } from "../MaprayError";


const _isNumber = value => typeof value === "number";

/** 数値で、`min` 以上 (`max` が有効なら `max` 以下) であることを検査する関数を返す */
const _inRange = ( min, max = Infinity ) => value => _isNumber( value ) && value >= min && value <= max;

const _unit = _inRange( 0, 1 );
const _nonNegative = _inRange( 0 );
const _ior = _inRange( 1 );


/**
 * マテリアル拡張の数値プロパティを読み取る。
 *
 * 未指定の場合は `fallback` を返す。値が仕様の形式・範囲を満たさない場合は warning を出力して `fallback` を返す。
 *
 * @param {mapray.gltf.Context} ctx
 * @param {*}                   value     JSON の値
 * @param {string}              feature   拡張名とプロパティ名
 * @param {string}              url       JSON Pointer
 * @param {*}                   fallback  既定値
 * @param {function}            [valid]   値が有効なときに true を返す検証関数
 * @return {*}
 * @private
 */
function _readNumber( ctx, value, feature, url, fallback, valid = _isNumber )
{
    if ( value === undefined ) {
        return fallback;
    }
    if ( valid( value ) ) {
        return value;
    }
    ctx.log( LogCode.INVALID_VALUE, `${feature} of ${url} is invalid (${JSON.stringify( value )}); the default is used`, { feature, url } );
    return fallback;
}


/**
 * マテリアル拡張の RGB 色プロパティ (要素数 3 の数値配列) を読み取る。フォールバックの扱いは {@link _readNumber} と同一
 * @private
 */
function _readColor( ctx, value, feature, url, fallback, element_valid = _isNumber )
{
    const valid = v => Array.isArray( v ) && v.length === 3 && v.every( element_valid );
    const color = _readNumber( ctx, value, feature, url, fallback, valid );
    return ( color !== fallback ) ? color.slice() : fallback;
}


/**
 * glTF の material に対応
 * @memberof mapray.gltf
 * @private
 */
class Material {

    /**
     * 初期化
     * @param {mapray.gltf.Context} ctx    読み込みコンテキスト
     * @param {number}              index  マテリアル索引
     */
    constructor( ctx, index )
    {
        const jmaterial = ctx.gjson.materials[index];
        this._index = index;
        this._commonData = new CommonData( jmaterial, ctx );

        this._pbrMetallicRoughness = {
            baseColorFactor: [1.0, 1.0, 1.0, 1.0],
            baseColorTexture: null,
            metallicFactor: 1.0,
            roughnessFactor: 1.0,
            metallicRoughnessTexture: null
        };

        this._doubleSided      = false;
        this._alphaMode        = "OPAQUE";
        this._alphaCutoff      = 0.5;
        this._emissiveFactor   = [0.0, 0.0, 0.0];
        this._emissiveTexture  = null;
        this._normalTexture    = null;
        this._occlusionTexture = null;

        // KHR_materials_emissive_strength
        this._emissiveStrength = 1.0;

        // KHR_materials_ior (default 1.5 → F0 = 0.04 for dielectrics)
        this._ior = 1.5;

        // KHR_materials_specular: dielectric の F0 / F90 とそのテクスチャ
        this._specularFactor      = 1.0;
        this._specularColorFactor = [1.0, 1.0, 1.0];
        this._specularTexture     = null;
        this._specularColorTexture = null;

        // KHR_materials_diffuse_roughness: 拡散反射の粗さ (default 0 = Lambert)
        this._diffuseRoughnessFactor  = 0.0;
        this._diffuseRoughnessTexture = null;

        // KHR_materials_clearcoat: クリアコート層 (default disabled)
        this._clearcoatFactor             = 0.0;
        this._clearcoatRoughnessFactor    = 0.0;
        this._clearcoatTexture            = null;
        this._clearcoatRoughnessTexture   = null;
        this._clearcoatNormalTexture      = null;

        // KHR_materials_sheen: ファブリック光沢 (default disabled = black color)
        this._sheenColorFactor       = [0.0, 0.0, 0.0];
        this._sheenRoughnessFactor   = 0.0;
        this._sheenColorTexture      = null;
        this._sheenRoughnessTexture  = null;

        // KHR_materials_iridescence: 薄膜干渉 (default disabled)
        this._iridescenceFactor              = 0.0;
        this._iridescenceIor                 = 1.3;
        this._iridescenceThicknessMinimum    = 100.0;
        this._iridescenceThicknessMaximum    = 400.0;
        this._iridescenceTexture             = null;
        this._iridescenceThicknessTexture    = null;

        // KHR_materials_anisotropy: 異方性の鏡面反射 (default disabled)
        this._anisotropyStrength = 0.0;
        this._anisotropyRotation = 0.0;
        this._anisotropyTexture  = null;

        // KHR_materials_transmission: 薄い面の透過 (default 0 = 不透明)
        this._transmissionFactor  = 0.0;
        this._transmissionTexture = null;

        // KHR_materials_volume: 透過の厚みと吸収 (default thickness 0 = 薄い面、吸収なし)
        this._thicknessFactor      = 0.0;
        this._thicknessTexture     = null;
        this._attenuationDistance  = Infinity;
        this._attenuationColor     = [1.0, 1.0, 1.0];

        // KHR_materials_dispersion: 波長で屈折率が違う強さ (20 / アッベ数、default 0 = なし)
        this._dispersion = 0.0;

        // glTF の material オブジェクト (specification/2.0/schema/material.schema.json)
        this._setupPbrMetallicRoughness( jmaterial, ctx );
        this._setupGenericParameters( jmaterial, ctx );
        this._setupExtensions( jmaterial, ctx );
    }


    /**
     * materials 配列内の索引
     *
     * @type {number}
     * @readonly
     */
    get index() { return this._index; }


    /**
     * glTF オブジェクトの共通データ
     *
     * @type {mapray.gltf.CommonData}
     * @readonly
     */
    get commonData() { return this._commonData; }


    /**
     * MetallicRoughness PBR パラメータ
     * @type {object}
     * @readonly
     */
    get pbrMetallicRoughness() { return this._pbrMetallicRoughness; }


    /**
     * 両面レンダリングの有無
     * @type {boolean}
     * @readonly
     */
    get doubleSided() { return this._doubleSided; }


    /**
     * αモード
     * @type {string}
     * @readonly
     */
    get alphaMode() { return this._alphaMode; }


    /**
     * αカットオフ
     * @type {number}
     * @readonly
     */
    get alphaCutoff() { return this._alphaCutoff; }


    /**
     * 自己発光係数
     * @type {mapray.Vector3}
     * @readonly
     */
    get emissiveFactor() { return this._emissiveFactor; }


    /**
     * 自己発光テクスチャ
     * @type {?mapray.gltf.TextureInfo}
     * @readonly
     */
    get emissiveTexture() { return this._emissiveTexture; }


    /**
     * 法線テクスチャ
     * @type {?mapray.gltf.NormalTextureInfo}
     * @readonly
     */
    get normalTexture() { return this._normalTexture; }


    /**
     * 遮蔽テクスチャ
     * @type {?mapray.gltf.OcclusionTextureInfo}
     * @readonly
     */
    get occlusionTexture() { return this._occlusionTexture; }


    /**
     * KHR_materials_emissive_strength の emissive 倍率 (default 1.0)
     * @type {number}
     * @readonly
     */
    get emissiveStrength() { return this._emissiveStrength; }


    /**
     * KHR_materials_ior の屈折率 (default 1.5 = F0 0.04 dielectric)
     * @type {number}
     * @readonly
     */
    get ior() { return this._ior; }


    /**
     * KHR_materials_specular の specularFactor (default 1.0、誘電体の F0 と F90 をスケール)
     * @type {number}
     * @readonly
     */
    get specularFactor() { return this._specularFactor; }


    /**
     * KHR_materials_specular の specularColorFactor (default [1,1,1]、誘電体の F0 をスケール)
     * @type {number[]}
     * @readonly
     */
    get specularColorFactor() { return this._specularColorFactor; }


    /** KHR_materials_specular.specularTexture (specularFactor は .a チャンネル) */
    get specularTexture() { return this._specularTexture; }
    /** KHR_materials_specular.specularColorTexture (sRGB の .rgb) */
    get specularColorTexture() { return this._specularColorTexture; }


    /**
     * KHR_materials_diffuse_roughness の diffuseRoughnessFactor (default 0.0)
     * @type {number}
     * @readonly
     */
    get diffuseRoughnessFactor() { return this._diffuseRoughnessFactor; }


    /**
     * KHR_materials_diffuse_roughness の diffuseRoughnessTexture (R チャンネル、無ければ null)
     * @type {?mapray.gltf.TextureInfo}
     * @readonly
     */
    get diffuseRoughnessTexture() { return this._diffuseRoughnessTexture; }


    /** KHR_materials_clearcoat.clearcoatFactor (default 0 = clearcoat 無効) */
    get clearcoatFactor() { return this._clearcoatFactor; }
    /** KHR_materials_clearcoat.clearcoatRoughnessFactor (default 0) */
    get clearcoatRoughnessFactor() { return this._clearcoatRoughnessFactor; }
    /** KHR_materials_clearcoat.clearcoatTexture (factor は .r チャンネル) */
    get clearcoatTexture() { return this._clearcoatTexture; }
    /** KHR_materials_clearcoat.clearcoatRoughnessTexture (roughness は .g チャンネル) */
    get clearcoatRoughnessTexture() { return this._clearcoatRoughnessTexture; }
    /** KHR_materials_clearcoat.clearcoatNormalTexture (NormalTextureInfo) */
    get clearcoatNormalTexture() { return this._clearcoatNormalTexture; }


    /** KHR_materials_sheen.sheenColorFactor (default [0,0,0] = sheen 無効) */
    get sheenColorFactor() { return this._sheenColorFactor; }
    /** KHR_materials_sheen.sheenRoughnessFactor (default 0) */
    get sheenRoughnessFactor() { return this._sheenRoughnessFactor; }
    /** KHR_materials_sheen.sheenColorTexture (RGB) */
    get sheenColorTexture() { return this._sheenColorTexture; }
    /** KHR_materials_sheen.sheenRoughnessTexture (.a) */
    get sheenRoughnessTexture() { return this._sheenRoughnessTexture; }


    /** KHR_materials_iridescence.iridescenceFactor (default 0 = 無効) */
    get iridescenceFactor() { return this._iridescenceFactor; }
    /** KHR_materials_iridescence.iridescenceIor (default 1.3) */
    get iridescenceIor() { return this._iridescenceIor; }
    /** KHR_materials_iridescence.iridescenceThicknessMinimum (nm, default 100) */
    get iridescenceThicknessMinimum() { return this._iridescenceThicknessMinimum; }
    /** KHR_materials_iridescence.iridescenceThicknessMaximum (nm, default 400) */
    get iridescenceThicknessMaximum() { return this._iridescenceThicknessMaximum; }
    /** KHR_materials_iridescence.iridescenceTexture (.r) */
    get iridescenceTexture() { return this._iridescenceTexture; }
    /** KHR_materials_iridescence.iridescenceThicknessTexture (.g, maps 0..1 to min..max) */
    get iridescenceThicknessTexture() { return this._iridescenceThicknessTexture; }
    /** KHR_materials_anisotropy.anisotropyStrength (default 0 = 無効) */
    get anisotropyStrength() { return this._anisotropyStrength; }
    /** KHR_materials_anisotropy.anisotropyRotation (ラジアン、接線から反時計回り、default 0) */
    get anisotropyRotation() { return this._anisotropyRotation; }
    /** KHR_materials_anisotropy.anisotropyTexture (.rg 方向、.b 強度) */
    get anisotropyTexture() { return this._anisotropyTexture; }
    /** KHR_materials_transmission.transmissionFactor (default 0 = 不透明) */
    get transmissionFactor() { return this._transmissionFactor; }
    /** KHR_materials_transmission.transmissionTexture (.r) */
    get transmissionTexture() { return this._transmissionTexture; }
    /** KHR_materials_volume.thicknessFactor (メッシュのローカル座標系での厚み、default 0 = 薄肉サーフェス) */
    get thicknessFactor() { return this._thicknessFactor; }
    /** KHR_materials_volume.thicknessTexture (.g) */
    get thicknessTexture() { return this._thicknessTexture; }
    /** KHR_materials_volume.attenuationDistance (ワールド空間での減衰距離、default Infinity = 吸収なし) */
    get attenuationDistance() { return this._attenuationDistance; }
    /** KHR_materials_volume.attenuationColor (default [1,1,1]) */
    get attenuationColor() { return this._attenuationColor; }
    /** KHR_materials_dispersion.dispersion (分散強度 20 / アッベ数、default 0 = 分散なし) */
    get dispersion() { return this._dispersion; }


    /**
     * this._pbrMetallicRoughness を設定
     *
     * @param {object}              jmaterial  glTF の material オブジェクト
     * @param {mapray.gltf.Context} ctx        読み込みコンテキスト
     * @private
     */
    _setupPbrMetallicRoughness( jmaterial, ctx )
    {
        if ( jmaterial.pbrMetallicRoughness === undefined ) {
            return;
        }

        // glTF の pbrMetallicRoughness オブジェクト (specification/2.0/schema/material.pbrMetallicRoughness.schema.json)
        var src = jmaterial.pbrMetallicRoughness;
        var dst = this._pbrMetallicRoughness;

        if ( src.baseColorFactor !== undefined ) {
            dst.baseColorFactor = src.baseColorFactor.slice();
        }

        if ( src.baseColorTexture !== undefined ) {
            dst.baseColorTexture = new TextureInfo( src.baseColorTexture, ctx );
            ctx.addTextureInfo( dst.baseColorTexture );
        }

        if ( src.metallicFactor !== undefined ) {
            dst.metallicFactor = src.metallicFactor;
        }

        if ( src.roughnessFactor !== undefined ) {
            dst.roughnessFactor = src.roughnessFactor;
        }

        if ( src.metallicRoughnessTexture !== undefined ) {
            dst.metallicRoughnessTexture = new TextureInfo( src.metallicRoughnessTexture, ctx );
            ctx.addTextureInfo( dst.metallicRoughnessTexture );
        }
    }


    /**
     * this._doubleSided などを設定
     *
     * @param {object}              jmaterial  glTF の material オブジェクト
     * @param {mapray.gltf.Context} ctx        読み込みコンテキスト
     * @private
     */
    _setupGenericParameters( jmaterial, ctx )
    {
        if ( jmaterial.doubleSided !== undefined ) {
            this._doubleSided = jmaterial.doubleSided;
        }

        const alpha_mode = jmaterial.alphaMode;
        if ( alpha_mode === "OPAQUE" || alpha_mode === "MASK" || alpha_mode === "BLEND" ) {
            this._alphaMode = alpha_mode;
        }
        else if ( alpha_mode !== undefined ) {
            const url = "#/materials/" + this._index;
            ctx.log( LogCode.INVALID_VALUE, `alphaMode of ${url} is invalid (${JSON.stringify( alpha_mode )}); OPAQUE is used`, { feature: "alphaMode", url } );
        }

        if ( jmaterial.alphaCutoff !== undefined ) {
            this._alphaCutoff = jmaterial.alphaCutoff;
        }

        if ( jmaterial.emissiveFactor !== undefined ) {
            this._emissiveFactor = jmaterial.emissiveFactor.slice();
        }

        if ( jmaterial.emissiveTexture !== undefined ) {
            this._emissiveTexture = new TextureInfo( jmaterial.emissiveTexture, ctx );
            ctx.addTextureInfo( this._emissiveTexture );
        }

        if ( jmaterial.normalTexture !== undefined ) {
            this._normalTexture = new NormalTextureInfo( jmaterial.normalTexture, ctx );
            ctx.addTextureInfo( this._normalTexture );
        }

        if ( jmaterial.occlusionTexture !== undefined ) {
            this._occlusionTexture = new OcclusionTextureInfo( jmaterial.occlusionTexture, ctx );
            ctx.addTextureInfo( this._occlusionTexture );
        }
    }


    /**
     * KHR_materials_* 拡張を解析
     *
     * 係数が仕様の形や値域でなければ、その係数を既定値のままにして warning を出す。
     *
     * @param {object}              jmaterial  glTF の material オブジェクト
     * @param {mapray.gltf.Context} ctx        読み込みコンテキスト
     * @private
     */
    _setupExtensions( jmaterial, ctx )
    {
        const ext = jmaterial.extensions;
        if ( !ext ) return;

        const url = "#/materials/" + this._index;
        const number = ( obj, name, key, fallback, valid ) => _readNumber( ctx, obj[key], `${name} ${key}`, url, fallback, valid );
        const color  = ( obj, name, key, fallback, valid ) => _readColor( ctx, obj[key], `${name} ${key}`, url, fallback, valid );

        // KHR_materials_emissive_strength: emissive 倍率 (HDR 出力用)
        const ems = ext.KHR_materials_emissive_strength;
        if ( ems ) {
            this._emissiveStrength = number( ems, "KHR_materials_emissive_strength", "emissiveStrength", this._emissiveStrength, _nonNegative );
        }

        // KHR_materials_ior: 誘電体の屈折率 (F0 は描画側が求める)
        const ior_ext = ext.KHR_materials_ior;
        if ( ior_ext ) {
            this._ior = number( ior_ext, "KHR_materials_ior", "ior", this._ior, _ior );
        }

        // KHR_materials_specular: dielectric の F0 / F90 とそのテクスチャ
        const spec_ext = ext.KHR_materials_specular;
        if ( spec_ext ) {
            const name = "KHR_materials_specular";
            this._specularFactor = number( spec_ext, name, "specularFactor", this._specularFactor, _nonNegative );
            this._specularColorFactor = color( spec_ext, name, "specularColorFactor", this._specularColorFactor, _nonNegative );
            if ( spec_ext.specularTexture ) {
                this._specularTexture = new TextureInfo( spec_ext.specularTexture, ctx );
                ctx.addTextureInfo( this._specularTexture );
            }
            if ( spec_ext.specularColorTexture ) {
                this._specularColorTexture = new TextureInfo( spec_ext.specularColorTexture, ctx );
                ctx.addTextureInfo( this._specularColorTexture );
            }
        }

        const dr_ext = ext.KHR_materials_diffuse_roughness;
        if ( dr_ext ) {
            this._diffuseRoughnessFactor = number( dr_ext, "KHR_materials_diffuse_roughness", "diffuseRoughnessFactor", this._diffuseRoughnessFactor, _unit );
            if ( dr_ext.diffuseRoughnessTexture ) {
                this._diffuseRoughnessTexture = new TextureInfo( dr_ext.diffuseRoughnessTexture, ctx );
                ctx.addTextureInfo( this._diffuseRoughnessTexture );
            }
        }

        // KHR_materials_clearcoat: 透明クリアコート層 (車塗装 / エナメル)
        const cc_ext = ext.KHR_materials_clearcoat;
        if ( cc_ext ) {
            const name = "KHR_materials_clearcoat";
            this._clearcoatFactor = number( cc_ext, name, "clearcoatFactor", this._clearcoatFactor, _unit );
            this._clearcoatRoughnessFactor = number( cc_ext, name, "clearcoatRoughnessFactor", this._clearcoatRoughnessFactor, _unit );
            if ( cc_ext.clearcoatTexture ) {
                this._clearcoatTexture = new TextureInfo( cc_ext.clearcoatTexture, ctx );
                ctx.addTextureInfo( this._clearcoatTexture );
            }
            if ( cc_ext.clearcoatRoughnessTexture ) {
                this._clearcoatRoughnessTexture = new TextureInfo( cc_ext.clearcoatRoughnessTexture, ctx );
                ctx.addTextureInfo( this._clearcoatRoughnessTexture );
            }
            if ( cc_ext.clearcoatNormalTexture ) {
                this._clearcoatNormalTexture = new NormalTextureInfo( cc_ext.clearcoatNormalTexture, ctx );
                ctx.addTextureInfo( this._clearcoatNormalTexture );
            }
        }

        // KHR_materials_sheen: ファブリック光沢
        const sh_ext = ext.KHR_materials_sheen;
        if ( sh_ext ) {
            const name = "KHR_materials_sheen";
            this._sheenColorFactor = color( sh_ext, name, "sheenColorFactor", this._sheenColorFactor, _unit );
            this._sheenRoughnessFactor = number( sh_ext, name, "sheenRoughnessFactor", this._sheenRoughnessFactor, _unit );
            if ( sh_ext.sheenColorTexture ) {
                this._sheenColorTexture = new TextureInfo( sh_ext.sheenColorTexture, ctx );
                ctx.addTextureInfo( this._sheenColorTexture );
            }
            if ( sh_ext.sheenRoughnessTexture ) {
                this._sheenRoughnessTexture = new TextureInfo( sh_ext.sheenRoughnessTexture, ctx );
                ctx.addTextureInfo( this._sheenRoughnessTexture );
            }
        }

        const tr_ext = ext.KHR_materials_transmission;
        if ( tr_ext ) {
            this._transmissionFactor = number( tr_ext, "KHR_materials_transmission", "transmissionFactor", this._transmissionFactor, _unit );
            if ( tr_ext.transmissionTexture ) {
                this._transmissionTexture = new TextureInfo( tr_ext.transmissionTexture, ctx );
                ctx.addTextureInfo( this._transmissionTexture );
            }
        }

        const vol_ext = ext.KHR_materials_volume;
        if ( vol_ext ) {
            const name = "KHR_materials_volume";
            this._thicknessFactor = number( vol_ext, name, "thicknessFactor", this._thicknessFactor, _nonNegative );
            if ( vol_ext.thicknessTexture ) {
                this._thicknessTexture = new TextureInfo( vol_ext.thicknessTexture, ctx );
                ctx.addTextureInfo( this._thicknessTexture );
            }
            // 仕様で attenuationDistance は 0 より大きい
            this._attenuationDistance = number( vol_ext, name, "attenuationDistance", this._attenuationDistance, d => _isNumber( d ) && d > 0 );
            this._attenuationColor = color( vol_ext, name, "attenuationColor", this._attenuationColor, _unit );
        }

        const disp_ext = ext.KHR_materials_dispersion;
        if ( disp_ext ) {
            this._dispersion = number( disp_ext, "KHR_materials_dispersion", "dispersion", this._dispersion, _nonNegative );
        }

        const an_ext = ext.KHR_materials_anisotropy;
        if ( an_ext ) {
            const name = "KHR_materials_anisotropy";
            this._anisotropyStrength = number( an_ext, name, "anisotropyStrength", this._anisotropyStrength, _unit );
            this._anisotropyRotation = number( an_ext, name, "anisotropyRotation", this._anisotropyRotation );
            if ( an_ext.anisotropyTexture ) {
                this._anisotropyTexture = new TextureInfo( an_ext.anisotropyTexture, ctx );
                ctx.addTextureInfo( this._anisotropyTexture );
            }
        }

        // KHR_materials_iridescence: 薄膜干渉
        const ir_ext = ext.KHR_materials_iridescence;
        if ( ir_ext ) {
            const name = "KHR_materials_iridescence";
            this._iridescenceFactor = number( ir_ext, name, "iridescenceFactor", this._iridescenceFactor, _unit );
            this._iridescenceIor = number( ir_ext, name, "iridescenceIor", this._iridescenceIor, _ior );
            this._iridescenceThicknessMinimum = number( ir_ext, name, "iridescenceThicknessMinimum", this._iridescenceThicknessMinimum, _nonNegative );
            this._iridescenceThicknessMaximum = number( ir_ext, name, "iridescenceThicknessMaximum", this._iridescenceThicknessMaximum, _nonNegative );
            if ( ir_ext.iridescenceTexture ) {
                this._iridescenceTexture = new TextureInfo( ir_ext.iridescenceTexture, ctx );
                ctx.addTextureInfo( this._iridescenceTexture );
            }
            if ( ir_ext.iridescenceThicknessTexture ) {
                this._iridescenceThicknessTexture = new TextureInfo( ir_ext.iridescenceThicknessTexture, ctx );
                ctx.addTextureInfo( this._iridescenceThicknessTexture );
            }
        }
    }

}


export default Material;
