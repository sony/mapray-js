import type Texture from "../Texture";
import type { GltfSamplerValues } from "../gltf/gltfSamplerState";


/**
 * worker → メインへ渡す glTF マテリアルのセット。
 * baseColorTexture のほか、LOD1 色・半透明・PBR の係数とマップを運ぶ。
 *
 * `ModelData.PBRMaterial` (glTF の値そのまま) を検証して GPU 向けに写したもの。
 * 係数・モードは同じ名前で持ち、テクスチャは画像の代わりに sampler と UV 変換だけを持つ。
 */


/**
 * KHR_texture_transform の UV アフィン変換。
 *
 * `uv' = matrix * uv + offset` で、`matrix` は 2x2 を row-major
 * (m00, m01, m10, m11) で持つ。同次 3x3 にしないのは、シェーダ側で
 * `mat2 * uv + offset` の 1 式で済ませるため。
 */
export interface UvTransformProps {
    matrix: [number, number, number, number];

    offset: [number, number];

    /** 使う TEXCOORD セット。拡張に無ければ textureInfo.texCoord を入れる ({@link textureUvSet} はこちらを先に見る) */
    texcoord_index: number;
}


/** テクスチャ 1 枚の取り扱い。画像そのものは `MeshBinary` が別に運ぶ */
export interface PrimitiveTextureProps {
    /** glTF の sampler の値。許さない値は `gltfSamplerState` が既定にする (知らせるのはワーカの `gltf/Context.js`) */
    sampler?: GltfSamplerValues;

    uv_transform?: UvTransformProps;

    /** glTF textureInfo.texCoord */
    texcoord_index: number;
}


/**
 * 主スレッドで生成した PBR マップと shader variant。
 *
 * worker → メインのメッセージには乗らない (GL 資源は postMessage で運べない)。
 * メインスレッドの `TileMeshBuilder._createMaterialMaps` が primitive ごとに作る。
 */
export interface PrimitiveMaterialMaps {
    /** {@link PbrShaderBit} の OR。0 なら PBR 拡張なしの shader を使う */
    shader_bits: number;

    metallic_roughness?: Texture;
    normal?: Texture;
    occlusion?: Texture;
    emissive?: Texture;
}


/**
 * glTF に無い項目は glTF 2.0 の既定値で埋まる。
 */
export interface PrimitiveMaterialProps {
    /** RGBA (線形、0〜1)。glTF baseColorFactor、既定は白不透明 */
    base_color: [number, number, number, number];

    /** glTF alphaMode、既定は OPAQUE */
    alpha_mode: "OPAQUE" | "MASK" | "BLEND";

    /** MASK 時の discard 閾値。glTF alphaCutoff、既定は 0.5 */
    alpha_cutoff: number;

    /** true なら裏面も描画。glTF doubleSided、既定は false */
    double_sided: boolean;

    /** glTF KHR_materials_unlit を持つか。true なら NORMAL の有無に関わらず陰影計算をしない */
    unlit: boolean;

    /** glTF metallicFactor、既定は 1 */
    metallic: number;

    /** glTF roughnessFactor、既定は 1 */
    roughness: number;

    /** glTF emissiveFactor (RGB、線形)、既定は [0, 0, 0] */
    emissive: [number, number, number];

    /** glTF normalTexture.scale */
    normal_scale?: number;

    /** glTF occlusionTexture.strength */
    occlusion_strength?: number;

    /**
     * metallic / roughness / emissive が既定以外で宣言されたか。
     * 既定 (metallic=1 / roughness=1) のまま PBR を当てると暗くなるので、既定と同じ値は未宣言とみなす。
     * PBR 経路は、この宣言か PBR マップがあるときだけ。
     */
    pbr_factors_declared: boolean;

    base_color_texture?: PrimitiveTextureProps;
    metallic_roughness_texture?: PrimitiveTextureProps;
    normal_texture?: PrimitiveTextureProps;
    occlusion_texture?: PrimitiveTextureProps;
    emissive_texture?: PrimitiveTextureProps;

    /** 主スレッドが生成した PBR マップ */
    maps?: PrimitiveMaterialMaps;
}


/**
 * PBR 由来の shader variant ビット。
 *
 * 0 は PBR 拡張なし (`#define` を足さず、base color だけのシェーダーになる)。
 */
export const PbrShaderBit = Object.freeze( {
    METALLIC_ROUGHNESS_MAP: 1 << 0,
    NORMAL_MAP:             1 << 1,
    OCCLUSION_MAP:          1 << 2,
    EMISSIVE_MAP:           1 << 3,
    TEXTURE_TRANSFORM:      1 << 4,
    /** metallic / roughness / emissive の係数を適用する */
    FACTORS:                1 << 5,
    /** 各テクスチャが TEXCOORD_0 の代わりに TEXCOORD_1 を引く */
    BASE_COLOR_UV1:         1 << 6,
    METALLIC_ROUGHNESS_UV1: 1 << 7,
    NORMAL_UV1:             1 << 8,
    OCCLUSION_UV1:          1 << 9,
    EMISSIVE_UV1:           1 << 10,
} );


/** マップ由来のビット (FACTORS を除く) の全体。variant 名の桁数に使う */
export const PBR_MAP_BIT_MASK =
      PbrShaderBit.METALLIC_ROUGHNESS_MAP
    | PbrShaderBit.NORMAL_MAP
    | PbrShaderBit.OCCLUSION_MAP
    | PbrShaderBit.EMISSIVE_MAP;


const DEFAULT_BASE_COLOR: [number, number, number, number] = [1, 1, 1, 1];

const DEFAULT_EMISSIVE: [number, number, number] = [0, 0, 0];


/**
 * KHR_texture_transform の offset / rotation / scale から
 * `uv' = matrix * uv + offset` の 2x2 (row-major) を作る。
 *
 * 拡張仕様の M = T · R · S。rotation は UV を原点まわりに反時計回りへ回す。
 */
export function uvTransformFromKhr( src: unknown ): UvTransformProps
{
    const raw = ( src ?? {} ) as {
        offset?: unknown;
        rotation?: unknown;
        scale?: unknown;
        texcoord_index?: unknown;
    };

    const offset = _finiteVector2( raw.offset, [0, 0] );
    const scale  = _finiteVector2( raw.scale,  [1, 1] );
    const rotation = _finiteOr( raw.rotation, 0 );

    const c = Math.cos( rotation );
    const s = Math.sin( rotation );

    return {
        matrix: [ c * scale[0], s * scale[1], -s * scale[0], c * scale[1] ],
        offset: offset,
        texcoord_index: _finiteOr( raw.texcoord_index, 0 ),
    };
}


/**
 * ModelData.PBRMaterial 相当から描画用 props を抜き出す。
 * 欠落・未知値は glTF 既定に fall back する。
 *
 * 冪等であること。ワーカの出力を主スレッドでもう一度正規化に通す。
 */
export function extractPrimitiveMaterial( material: unknown ): PrimitiveMaterialProps
{
    const props: PrimitiveMaterialProps = {
        base_color: [DEFAULT_BASE_COLOR[0], DEFAULT_BASE_COLOR[1], DEFAULT_BASE_COLOR[2], DEFAULT_BASE_COLOR[3]],
        alpha_mode: "OPAQUE",
        alpha_cutoff: 0.5,
        double_sided: false,
        unlit: false,
        metallic: 1,
        roughness: 1,
        emissive: [DEFAULT_EMISSIVE[0], DEFAULT_EMISSIVE[1], DEFAULT_EMISSIVE[2]],
        pbr_factors_declared: false,
    };

    if ( !_isObject( material ) ) {
        return props;
    }

    const src = material as {
        base_color?: unknown;
        alpha_mode?: unknown;
        alpha_cutoff?: unknown;
        double_sided?: unknown;
        unlit?: unknown;
        metallic?: unknown;
        roughness?: unknown;
        emissive?: unknown;
        normal_scale?: unknown;
        occlusion_strength?: unknown;
        pbr_factors_declared?: unknown;
        base_color_texture?: unknown;
        metallic_roughness_texture?: unknown;
        normal_texture?: unknown;
        occlusion_texture?: unknown;
        emissive_texture?: unknown;
        maps?: unknown;
    };

    const base_color = _finiteNumbers( src.base_color, 4 );
    if ( base_color ) {
        props.base_color = base_color as [number, number, number, number];
    }

    const mode = src.alpha_mode;
    if ( mode === "OPAQUE" || mode === "MASK" || mode === "BLEND" ) {
        props.alpha_mode = mode;
    }

    props.alpha_cutoff = _finiteOr( src.alpha_cutoff, props.alpha_cutoff );

    if ( typeof src.double_sided === "boolean" ) {
        props.double_sided = src.double_sided;
    }

    props.unlit = src.unlit === true;
    props.metallic = _finiteOr( src.metallic, props.metallic );
    props.roughness = _finiteOr( src.roughness, props.roughness );

    const emissive = _finiteNumbers( src.emissive, 3 );
    if ( emissive ) {
        props.emissive = emissive as [number, number, number];
    }

    props.pbr_factors_declared = src.pbr_factors_declared === true;

    // 抽出済み props を再度通しても消えないよう、props 直下の値を textureInfo より先に見る。
    const normal_scale = _finiteOr( src.normal_scale,
        _texturePropertyNumber( src.normal_texture, "normal_scale" ) );
    if ( normal_scale !== undefined ) {
        props.normal_scale = normal_scale;
    }

    const occlusion_strength = _finiteOr( src.occlusion_strength,
        _texturePropertyNumber( src.occlusion_texture, "occlusion_strength" ) );
    if ( occlusion_strength !== undefined ) {
        props.occlusion_strength = occlusion_strength;
    }

    _assignTexture( props, "base_color_texture",         src.base_color_texture );
    _assignTexture( props, "metallic_roughness_texture", src.metallic_roughness_texture );
    _assignTexture( props, "normal_texture",             src.normal_texture );
    _assignTexture( props, "occlusion_texture",          src.occlusion_texture );
    _assignTexture( props, "emissive_texture",           src.emissive_texture );

    // 主スレッドで作った Texture は再抽出でも落とさない (正規化を 2 度通す経路がある)
    if ( _isObject( src.maps ) ) {
        props.maps = src.maps as PrimitiveMaterialMaps;
    }

    return props;
}


/**
 * MASK 用の discard 閾値。OPAQUE/BLEND では 0（discard しない）。
 */
export function effectiveAlphaCutoff( material: PrimitiveMaterialProps ): number
{
    return material.alpha_mode === "MASK" ? material.alpha_cutoff : 0;
}


/**
 * テクスチャが引く TEXCOORD セットの番号。KHR_texture_transform の texCoord が textureInfo.texCoord より優先する。
 * 番号として読めない値は 0。
 */
export function textureUvSet( texture?: PrimitiveTextureProps ): number
{
    const set = texture?.uv_transform?.texcoord_index ?? texture?.texcoord_index ?? 0;
    return ( Number.isInteger( set ) && set >= 0 ) ? set : 0;
}


/**
 * 描画に使う shader variant ビット。マップを 1 枚も作れなかったタイルは 0。
 */
export function pbrShaderBits( material?: PrimitiveMaterialProps ): number
{
    return material?.maps?.shader_bits ?? 0;
}


function _finiteOr<T>( value: unknown, fallback: T ): number | T
{
    return ( typeof value === "number" && Number.isFinite( value ) ) ? value : fallback;
}


/** 先頭 `count` 個を数へ変換して、すべて有限ならその配列 */
function _finiteNumbers( value: unknown, count: number ): number[] | undefined
{
    if ( !Array.isArray( value ) || value.length < count ) {
        return undefined;
    }
    const numbers = Array.from( value.slice( 0, count ), Number );
    return numbers.every( Number.isFinite ) ? numbers : undefined;
}


function _finiteVector2( value: unknown, fallback: [number, number] ): [number, number]
{
    return ( _finiteNumbers( value, 2 ) as [number, number] | undefined ) ?? [fallback[0], fallback[1]];
}


function _isObject( value: unknown ): value is object
{
    return typeof value === "object" && value !== null;
}


function _numberOrUndefined( value: unknown ): number | undefined
{
    return typeof value === "number" ? value : undefined;
}


/**
 * ModelData のテクスチャ記述子 (`{ sampler, texcoord_index, properties, texture_transform }`)
 * または既に抽出済みの {@link PrimitiveTextureProps} から props を作る。
 */
function _extractTexture( src: unknown ): PrimitiveTextureProps | undefined
{
    if ( !_isObject( src ) ) {
        return undefined;
    }

    const raw = src as {
        sampler?: unknown;
        texcoord_index?: unknown;
        texture_transform?: unknown;
        uv_transform?: unknown;
    };

    const out: PrimitiveTextureProps = {
        texcoord_index: _finiteOr( raw.texcoord_index, 0 ),
    };

    if ( _isObject( raw.sampler ) ) {
        const s = raw.sampler as { mag_filter?: unknown, min_filter?: unknown, wrap_s?: unknown, wrap_t?: unknown };
        out.sampler = {
            mag_filter: _numberOrUndefined( s.mag_filter ),
            min_filter: _numberOrUndefined( s.min_filter ),
            wrap_s:     _numberOrUndefined( s.wrap_s ),
            wrap_t:     _numberOrUndefined( s.wrap_t ),
        };
    }

    // 生の KHR_texture_transform (Content.js が付ける) と、抽出済み行列の両方を受ける
    if ( _isObject( raw.texture_transform ) ) {
        out.uv_transform = uvTransformFromKhr( raw.texture_transform );
    }
    else if ( _isObject( raw.uv_transform ) ) {
        const uv = raw.uv_transform as UvTransformProps;
        out.uv_transform = {
            matrix: [uv.matrix[0], uv.matrix[1], uv.matrix[2], uv.matrix[3]],
            offset: [uv.offset[0], uv.offset[1]],
            texcoord_index: uv.texcoord_index,
        };
    }

    return out;
}


function _assignTexture(
    props: PrimitiveMaterialProps,
    key: "base_color_texture" | "metallic_roughness_texture" | "normal_texture" | "occlusion_texture" | "emissive_texture",
    src: unknown ): void
{
    const extracted = _extractTexture( src );
    if ( extracted ) {
        props[key] = extracted;
    }
}


/** ModelData.Texture の properties (normal_scale / occlusion_strength) を読む */
function _texturePropertyNumber( src: unknown, name: string ): number | undefined
{
    const properties = _isObject( src ) ? ( src as { properties?: unknown } ).properties : undefined;
    return _isObject( properties ) ? _finiteOr( ( properties as { [k: string]: unknown } )[name], undefined ) : undefined;
}
