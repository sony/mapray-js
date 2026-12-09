// PBR モデル用 fragment shader (GLSL ES 3.0)。GOCS 系で全 BRDF を組む。
// 共通大気ライティング/AP 合成は preamble + atmosphere_ground.glsl が提供する。
//
// preamble マクロ:
//   UNLIT                       : 直射 + 環境光無効
//   TEXTURE                     : baseColorTexture を使う
//   HAS_NORMAL                  : 頂点 NORMAL あり (PBR ライティングに必要)
//   HAS_TANGENT                 : 頂点 TANGENT あり (vert 側で TBN を構築)
//   HAS_NORMAL_MAP              : 法線テクスチャあり
//   HAS_METALLIC_ROUGHNESS_MAP  : gltf 規約 g=roughness, b=metallic
//   HAS_EMISSIVE_MAP            : Emissive テクスチャあり
//   HAS_OCCLUSION_MAP           : Occlusion テクスチャあり (gltf 規約: .r)
//   VERTEX_COLOR                : COLOR_0 属性あり
//   HAS_INSTANCING              : インスタンス色 (base color に乗算) あり
//   MAPRAY_HOOK_READS_LOD       : フックが LOD の入力を読む (インスタンス描画は v_instance_lod、それ以外は uniform)
//   HAS_INSTANCE_SLOT0/1        : フックが読むインスタンス属性の区画 (v_instance_slot0/1)
//   DOUBLE_SIDED                : 両面描画 (gl_FrontFacing で法線反転)
//   ALPHA_CUTOFF                : MASK モード (texture.a < u_alpha_cutoff で discard)
//   HAS_MATERIAL_HOOK           : MaterialHook の fragment フック (構造体とユーザー関数は
//                                 MaterialHook.fragmentShaderBlock が前置する)
//   HAS_MATERIAL_HOOK_MATERIAL/FINAL : フックが定義する差し込み点 material / materialFinal (fragmentShaderBlock が定義する)
//   MAPRAY_HOOK_CUSTOM0/1       : 頂点フックが渡す値 v_hook_custom0/1 (fragmentShaderBlock が定義する)
//   ATMOSPHERE_PHYSICAL/SIMPLE/OFF
//
// 出力は HDR 線形 luminance (PostProcessPipeline 側で tonemap + 出力ガンマ)。

in vec2 v_texcoord;
#ifdef HAS_TEXCOORD_1
in vec2 v_texcoord1;
#endif
in vec3 v_gocs_position;
// CSM 影 (csm_shadow.glsl が前段で csmSampleVisibility 等を提供)
uniform bool   u_shadow_enabled;    // CSM 影 ON/OFF (frame uniform)
in vec3 v_view_position;  // ライトグリッド / CSM 影 / MaterialInputs.position 用 (view 空間)
#ifdef HAS_NORMAL
in vec3 v_gocs_normal;
#endif
in vec3 v_local_gocs;     // 法線マップ dFdx 派生 TBN 用 (translation 抜き相対座標)

#ifdef HAS_NORMAL
// 幾何法線。NORMAL の無い三角形は仕様どおり面の法線 (位置の微分の外積。見えている側を向く)
vec3 mapray_geometric_normal()
{
#ifdef FLAT_NORMAL
    return normalize( cross( dFdx( v_local_gocs ), dFdy( v_local_gocs ) ) );
#else
    return normalize( v_gocs_normal );
#endif
}

// 両面の材質の裏面では幾何法線を視点の側へ反転する。FLAT_NORMAL の面の法線は元から見えている側を向く
vec3 model_facing_geometric_normal()
{
    vec3 n = mapray_geometric_normal();
#if defined( DOUBLE_SIDED ) && !defined( FLAT_NORMAL )
    if ( !gl_FrontFacing ) n = -n;
#endif
    return n;
}
#endif
#ifdef HAS_TANGENT
in vec3 v_gocs_tangent;
in vec3 v_gocs_bitangent;
#endif
#ifdef VERTEX_COLOR
in vec3 v_vertex_color;
#endif
#ifdef HAS_INSTANCING
in vec4 v_instance_color;
#endif

#ifdef HAS_MATERIAL_HOOK
#ifdef HAS_INSTANCING
#ifdef HAS_INSTANCE_SLOT0
flat in vec4 v_instance_slot0;
#endif
#ifdef HAS_INSTANCE_SLOT1
flat in vec4 v_instance_slot1;
#endif
#endif
#ifdef MAPRAY_HOOK_CUSTOM0
in vec4 v_hook_custom0;
#endif
#ifdef MAPRAY_HOOK_CUSTOM1
in vec4 v_hook_custom1;
#endif
// フックの LOD の入力 (MaterialHook の「LOD の入力」)
#if defined(MAPRAY_HOOK_READS_LOD) && defined(HAS_INSTANCING)
flat in vec3 v_instance_lod;
#elif defined(MAPRAY_HOOK_READS_LOD)
uniform float u_screen_error;
uniform float u_lod_blend;
uniform float u_fade;
// model.vert も宣言する。int の既定の精度は fragment だけ mediump で、精度が食い違うとリンクに失敗する
uniform highp int u_level;
#endif
#endif

out vec4 frag_color;

uniform vec4  u_base_color;
// OPAQUE 時のみ 1。glTF の OPAQUE はテクスチャのアルファを無視する (インスタンスの色のアルファは別に効く)
uniform float u_ignore_texture_alpha;
uniform float u_metallic;
uniform float u_roughness;
uniform vec3  u_emissive_factor;
uniform float u_emissive_exposure_weight;  // 0: 表示色、1: シーン単位の物理輝度

// 視線方向を view 空間で作って GOCS へ回すための回転部 (ModelMaterial が無条件にバインド)。
uniform mat3  u_view_to_gocs_rot;

#ifdef TEXTURE
uniform sampler2D u_base_image;
uniform int       u_base_uv_set;
uniform mat3      u_base_uv_xform;
#endif
#ifdef HAS_METALLIC_ROUGHNESS_MAP
uniform sampler2D u_metallic_roughness_texture;
uniform int       u_mr_uv_set;
uniform mat3      u_mr_uv_xform;
#endif
#ifdef HAS_NORMAL_MAP
uniform sampler2D u_normal_texture;
uniform vec2      u_normal_scale;
uniform int       u_normal_uv_set;
uniform mat3      u_normal_uv_xform;
#endif
#ifdef HAS_EMISSIVE_MAP
uniform sampler2D u_emissive_texture;
uniform int       u_emissive_uv_set;
uniform mat3      u_emissive_uv_xform;
#endif
#ifdef HAS_OCCLUSION_MAP
uniform float     u_occlusion_strength;
#ifndef OCCLUSION_FROM_MR_MAP
uniform sampler2D u_occlusion_texture;
uniform int       u_occlusion_uv_set;
uniform mat3      u_occlusion_uv_xform;
#endif
#endif

// glTF KHR per-texture texCoord (0 / 1) を選択するマクロ。
// HAS_TEXCOORD_1 が未定義の場合は常に v_texcoord (uv0) を返す。
#ifdef HAS_TEXCOORD_1
#define PBR_UV(set_idx) ((set_idx) == 1 ? v_texcoord1 : v_texcoord)
#else
#define PBR_UV(set_idx) v_texcoord
#endif

// KHR_texture_transform: per-texture mat3 (offset/rotation/scale 合成) を uv に適用。
// transform 未指定マテリアルでも CPU 側で identity を bind するため、コスト ~3 mul/add。
vec2 apply_uv_xform( vec2 uv, mat3 m )
{
    vec3 r = m * vec3( uv, 1.0 );
    return r.xy;
}

#if defined( ATMOSPHERE_PHYSICAL ) || defined( ATMOSPHERE_SIMPLE )
uniform bool u_atmosphere_active;

// 太陽・月の視半径の sin (円盤の光源の鏡面)
uniform float u_sun_sin_radius;
uniform float u_moon_sin_radius;
#endif

#ifdef ATMOSPHERE_PHYSICAL
// Specular IBL: SkyView LUT を reflection 方向で sample (PHYSICAL のみ使用)
uniform sampler2D u_sky_view_lut;
uniform vec3      u_sky_view_zenith;
uniform vec3      u_sky_view_forward;
uniform vec3      u_sky_view_right;
// SkyView LUT 生成時のカメラ高度 (km)。CPU 側で atmosphere.getViewHeightKm() を bind。
// fragment 位置からの view_height (= length(v_gocs_position)/1000) とは別物。
uniform float     u_sky_view_height_km;
uniform bool      u_sky_view_active;
#ifdef HAS_MOON_SKY_VIEW
uniform sampler2D u_moon_sky_view_lut;     // 太陽の LUT と同じ basis・座標
uniform bool      u_moon_sky_view_active;  // 月の LUT が黒ならサンプリングしない
#endif
#endif

// HDR cubemap (PMREM) IBL — env_id が指定されていれば SkyView LUT より優先
uniform sampler2D u_env_cubemap;
uniform bool      u_use_envmap;

// KHR_materials_ior + KHR_materials_specular。テクスチャを掛けてから min を取るので F0 は CPU で頭打ちにしない。
// u_dielectric_f0_color = ((ior-1)/(ior+1))^2 * specularColorFactor
// u_specular_weight     = specularFactor (既定 1.0)
uniform vec3  u_dielectric_f0_color;
uniform float u_specular_weight;
#ifdef HAS_DIFFUSE_ROUGHNESS
uniform float u_diffuse_roughness;
#if defined(HAS_DIFFUSE_ROUGHNESS_MAP) && !defined(DIFFUSE_ROUGHNESS_FROM_MR_MAP)
uniform sampler2D u_diffuse_roughness_texture;
uniform int       u_diffuse_roughness_uv_set;
uniform mat3      u_diffuse_roughness_uv_xform;
#endif
#endif
#ifdef HAS_SPECULAR_MAP
uniform sampler2D u_specular_texture;
uniform int       u_specular_uv_set;
uniform mat3      u_specular_uv_xform;
#endif
#if defined( HAS_SPECULAR_COLOR_MAP ) && !defined( SPECULAR_COLOR_FROM_SPECULAR_MAP )
uniform sampler2D u_specular_color_texture;
uniform int       u_specular_color_uv_set;
uniform mat3      u_specular_color_uv_xform;
#endif

#ifdef HAS_TRANSMISSION
// KHR_materials_transmission: 描き終えた不透明シーンのコピーを粗さに応じたミップで読む (ldr_output.glsl の u_ldr_output で形式を揃える)
uniform sampler2D u_scene_snapshot;
uniform bool  u_transmission_enabled;
uniform float u_transmission;
uniform float u_ior;
#ifdef HAS_TRANSMISSION_MAP
uniform sampler2D u_transmission_texture;
uniform int       u_transmission_uv_set;
uniform mat3      u_transmission_uv_xform;
#endif
#ifdef HAS_VOLUME
// KHR_materials_volume: 厚みはメッシュ座標 (u_obj_to_gocs のスケールで世界の長さへ)。u_attenuation_distance 0 は無限大 (吸収なし)
uniform mat4  u_obj_to_gocs;
uniform mat4  u_view_to_clip;
uniform float u_thickness;
uniform vec3  u_attenuation_color;
uniform float u_attenuation_distance;
#ifdef HAS_VOLUME_MAP
uniform sampler2D u_thickness_texture;
uniform int       u_thickness_uv_set;
uniform mat3      u_thickness_uv_xform;
#endif
#ifdef HAS_DISPERSION
// KHR_materials_dispersion: 20 / アッベ数。RGB の屈折率は ior ∓ (ior - 1) × 0.025 × dispersion
uniform float u_dispersion;
#endif
#endif
#endif
#ifdef HAS_ANISOTROPY
// KHR_materials_anisotropy: u_anisotropy = (cos 回転, sin 回転, 強さ)
uniform vec3 u_anisotropy;
#ifdef HAS_ANISOTROPY_MAP
uniform sampler2D u_anisotropy_texture;
uniform int       u_anisotropy_uv_set;
uniform mat3      u_anisotropy_uv_xform;
#endif
#endif
#ifdef HAS_IRIDESCENCE
// KHR_materials_iridescence: 薄膜干渉 (Belcour & Barla 2017 / Khronos リファレンス)
uniform float u_iridescence_factor;
uniform float u_iridescence_ior;
uniform float u_iridescence_thickness_min;
uniform float u_iridescence_thickness_max;
#ifdef HAS_IRIDESCENCE_MAP
uniform sampler2D u_iridescence_texture;
uniform int       u_iridescence_uv_set;
uniform mat3      u_iridescence_uv_xform;
#endif
#if defined( HAS_IRIDESCENCE_THICKNESS_MAP ) && !defined( IRIDESCENCE_THICKNESS_FROM_IRIDESCENCE_MAP )
uniform sampler2D u_iridescence_thickness_texture;
uniform int       u_iridescence_thickness_uv_set;
uniform mat3      u_iridescence_thickness_uv_xform;
#endif
#endif

#ifdef HAS_SHEEN
// KHR_materials_sheen: ファブリック光沢 (Charlie distribution + Ashikhmin visibility)
uniform vec3  u_sheen_color_factor;
uniform float u_sheen_roughness_factor;
#ifdef HAS_SHEEN_COLOR_MAP
uniform sampler2D u_sheen_color_texture;
uniform int       u_sheen_color_uv_set;
uniform mat3      u_sheen_color_uv_xform;
#endif
#if defined( HAS_SHEEN_ROUGHNESS_MAP ) && !defined( SHEEN_ROUGHNESS_FROM_COLOR_MAP )
uniform sampler2D u_sheen_roughness_texture;
uniform int       u_sheen_roughness_uv_set;
uniform mat3      u_sheen_roughness_uv_xform;
#endif
#endif

#ifdef HAS_CLEARCOAT
// KHR_materials_clearcoat: 透明クリアコート層 (ior 1.5 固定 → F0 = 0.04)
uniform float u_clearcoat_factor;
uniform float u_clearcoat_roughness_factor;
#ifdef HAS_CLEARCOAT_MAP
uniform sampler2D u_clearcoat_texture;
uniform int       u_clearcoat_uv_set;
uniform mat3      u_clearcoat_uv_xform;
#endif
#if defined( HAS_CLEARCOAT_ROUGHNESS_MAP ) && !defined( CLEARCOAT_ROUGHNESS_FROM_CLEARCOAT_MAP )
uniform sampler2D u_clearcoat_roughness_texture;
uniform int       u_clearcoat_roughness_uv_set;
uniform mat3      u_clearcoat_roughness_uv_xform;
#endif
#ifdef HAS_CLEARCOAT_NORMAL_MAP
uniform sampler2D u_clearcoat_normal_texture;
uniform vec2      u_clearcoat_normal_scale;
uniform int       u_clearcoat_normal_uv_set;
uniform mat3      u_clearcoat_normal_uv_xform;
#endif
#endif

#ifdef ALPHA_CUTOFF
uniform float u_alpha_cutoff;
#endif

// PBR デバッグ可視化 (glTF Sample Viewer 互換ラベル)
//   0  = None (通常)
//   1  = Texture Coordinates 0
//   2  = Normal Texture (タンジェント空間のまま .xyz 表示)
//   3  = Geometry Normal (normal map 適用前)
//   4  = Geometry Tangent (TANGENT 属性 / なければ dFdx 派生)
//   5  = Geometry Bitangent
//   6  = Shading Normal (normal map 適用後の最終 N)
//   7  = Alpha
//   8  = Occlusion (raw texture .r)
//   9  = Emissive (linear)
//  10  = Base Color (linear)
//  11  = Metallic
//  12  = Roughness
//  13  = Specular IBL
//  14  = Diffuse IBL
//  15  = Direct sun
uniform int u_pbr_debug;

const float MODEL_RECIPROCAL_PI = 1.0 / MAPRAY_PI;
const float MODEL_EPSILON       = 1e-6;


// ---------------- PBR BRDF (Cook-Torrance / GGX) ----------------------------

// 線形 → sRGB の正確な符号化。テクセルは GPU が正確な sRGB で復号するので、表示色の経路はこの逆関数で元の値へ戻す
vec3 model_linear_to_srgb( vec3 c )
{
    vec3 low  = c * 12.92;
    vec3 high = 1.055 * pow( c, vec3( 1.0 / 2.4 ) ) - 0.055;
    return mix( low, high, step( vec3( 0.0031308 ), c ) );
}


// D_GGX / V_GGX / Fresnel / split-sum の近似は common/pbr_brdf.glsl (3D Tiles と共有)


#ifdef HAS_ANISOTROPY
// 異方性 GGX の V·D (Burley 2012 の D、Heitz 2014 の相関 V。Khronos Sample Renderer と同じ式)。接線方向の粗さだけが強さで増える
float model_aniso_vd( float alpha, float strength, vec3 N, vec3 V, vec3 L, vec3 H, vec3 T, vec3 B )
{
    float at = mix( alpha, 1.0, strength * strength );
    float ab = clamp( alpha, MAPRAY_ANISOTROPY_ALPHA_MIN, 1.0 );
    float NdotL = clamp( dot( N, L ), 0.0, 1.0 );
    float NdotH = clamp( dot( N, H ), MAPRAY_ANISOTROPY_ALPHA_MIN, 1.0 );
    float NdotV = clamp( dot( N, V ), 0.0, 1.0 );
    float a2 = at * ab;
    vec3  f  = vec3( ab * dot( T, H ), at * dot( B, H ), a2 * NdotH );
    float w2 = a2 / dot( f, f );
    float D  = a2 * w2 * w2 * MODEL_RECIPROCAL_PI;
    float GGXV = NdotL * length( vec3( at * dot( T, V ), ab * dot( B, V ), NdotV ) );
    float GGXL = NdotV * length( vec3( at * dot( T, L ), ab * dot( B, L ), NdotL ) );
    float Vis = clamp( 0.5 / max( GGXV + GGXL, MODEL_EPSILON ), 0.0, 1.0 );
    return Vis * D;
}

// model_disc_light_normalization の異方性版。D の正規化 1/(π αt αb) の比 (Karis 2013 の線光源と同じ扱い)
float model_disc_light_normalization_aniso( float alpha, float strength, float sin_radius )
{
    float at = mix( alpha, 1.0, strength * strength );
    float ab = clamp( alpha, MAPRAY_ANISOTROPY_ALPHA_MIN, 1.0 );
    float w  = sin_radius / MAPRAY_SPHERE_LIGHT_ALPHA_DIVISOR;
    return ( at * ab ) / ( min( at + w, 1.0 ) * min( ab + w, 1.0 ) );
}
#endif


// 太陽と月は円盤の光源。鏡面は反射方向にいちばん近い円盤上の点から来るとみなす (Karis 2013 式 11)。
// 無限遠にあるので、円盤の半径は視半径の sin になる
vec3 model_disc_light_dir( vec3 L, vec3 R, float sin_radius )
{
    vec3  to_ray = dot( L, R ) * R - L;
    float d      = length( to_ray );
    return normalize( d > sin_radius ? L + to_ray * ( sin_radius / d ) : L + to_ray );
}

// 円盤上の点へ動かして増えた光を戻す係数 (α/α')² (Karis 2013 式 10・14)
float model_disc_light_normalization( float alpha, float sin_radius )
{
    float r = alpha / min( alpha + sin_radius / MAPRAY_SPHERE_LIGHT_ALPHA_DIVISOR, 1.0 );
    return r * r;
}


#ifdef HAS_VOLUME
// 屈折した光が厚みぶん進んだ出口を画面に投影した読み出し位置。出口が視点の後ろへ回ったら (カメラがガラスに密着) fallback
vec2 model_volume_exit_uv( vec3 ray_gocs, vec2 fallback_uv )
{
    vec3 exit_view = v_view_position + transpose( u_view_to_gocs_rot ) * ray_gocs;
    vec4 exit_clip = u_view_to_clip * vec4( exit_view, 1.0 );
    return exit_clip.w > 0.0 ? clamp( exit_clip.xy / exit_clip.w * 0.5 + 0.5, 0.0, 1.0 ) : fallback_uv;
}
#endif


#ifdef HAS_DIFFUSE_ROUGHNESS
// EON (Portsmouth et al. 2025, JCGT 14-1): エネルギー保存する Oren-Nayar。粗さ 0 で Lambert に一致する。
// 仕様どおり誘電体の baseColor に掛け、金属との混合 (1 - metallic) は後から掛ける (rho² の項があり順序で結果が変わる)
const float MODEL_EON_EPSILON = 1e-7;

// 粗さと NdotV だけで決まる項。光源ごとに繰り返さないよう画素で 1 度だけ求める
struct ModelEonTerms {
    float rough;
    float A;
    float avg;
    float aV;
    vec3  rho_ms;
};

float model_eon_dir_albedo( float mu, float rough, float A )
{
    float m = 1.0 - mu;
    float g = m * ( 0.0571085289 + m * ( 0.491881867 + m * ( -0.332181442 + m * 0.0714429953 ) ) );
    return A * ( 1.0 + rough * g );
}

ModelEonTerms model_eon_prepare( vec3 rho, float rough, float NdotV )
{
    ModelEonTerms t;
    t.rough  = rough;
    t.A      = 1.0 / ( 1.0 + ( 0.5 - 2.0 * MODEL_RECIPROCAL_PI / 3.0 ) * rough );
    t.avg    = t.A * ( 1.0 + ( 2.0 / 3.0 - 28.0 * MODEL_RECIPROCAL_PI / 15.0 ) * rough );
    t.aV     = model_eon_dir_albedo( NdotV, rough, t.A );
    t.rho_ms = rho * rho * t.avg / max( vec3( MODEL_EON_EPSILON ), vec3( 1.0 ) - rho * ( 1.0 - t.avg ) );
    return t;
}

vec3 model_eon_brdf( vec3 rho, ModelEonTerms t, float NdotL, float NdotV, float LdotV )
{
    float s  = LdotV - NdotL * NdotV;
    float st = ( s > 0.0 ) ? s / max( max( NdotL, NdotV ), MODEL_EON_EPSILON ) : s;
    vec3  single = rho * MODEL_RECIPROCAL_PI * t.A * ( 1.0 + t.rough * st );
    float aL     = model_eon_dir_albedo( NdotL, t.rough, t.A );
    vec3  multi  = t.rho_ms * MODEL_RECIPROCAL_PI * max( MODEL_EON_EPSILON, 1.0 - t.aV ) * max( MODEL_EON_EPSILON, 1.0 - aL )
                 / max( MODEL_EON_EPSILON, 1.0 - t.avg );
    return single + multi;
}

// 半球全体から照らされたときの反射率 (IBL の拡散項に使う)
vec3 model_eon_albedo( vec3 rho, ModelEonTerms t )
{
    return rho * t.aV + t.rho_ms * ( 1.0 - t.aV );
}
#endif


#ifdef HAS_PUNCTUAL
// gocs → view の回転部 (法線をライトグリッドの view 空間へ回す)
uniform mat3 u_gocs_to_view_rot;

// ライトグリッド (common/punctual.glsl) が呼ぶ表面 BRDF。
// GLSL 関数はローカルを捕捉できないため、main が設定するグローバル経由で渡す。
vec3  mapray_punctual_diffuse;
vec3  mapray_punctual_f0;
float mapray_punctual_f90;
float mapray_punctual_alpha;
#ifdef HAS_DIFFUSE_ROUGHNESS
ModelEonTerms mapray_punctual_eon;
vec3  mapray_punctual_eon_rho;
float mapray_punctual_eon_dielectric;
#endif
#ifdef HAS_ANISOTROPY
vec3  mapray_punctual_aniso_T;
vec3  mapray_punctual_aniso_B;
float mapray_punctual_aniso_strength;
#endif

vec3 mapray_punctual_brdf( vec3 N, vec3 V, vec3 L )
{
    float NdotL = clamp( dot( N, L ), 0.0, 1.0 );
    if ( NdotL <= 0.0 ) return vec3( 0.0 );
    vec3 H = normalize( L + V );
    float NdotV = clamp( dot( N, V ), 0.0, 1.0 );
    float NdotH = clamp( dot( N, H ), 0.0, 1.0 );
    float VdotH = clamp( dot( V, H ), 0.0, 1.0 );

    vec3  F  = mapray_F_schlick( mapray_punctual_f0, mapray_punctual_f90, VdotH );
#ifdef HAS_ANISOTROPY
    vec3 specular_term = F * model_aniso_vd( mapray_punctual_alpha, mapray_punctual_aniso_strength, N, V, L, H, mapray_punctual_aniso_T, mapray_punctual_aniso_B );
#else
    vec3 specular_term = F * ( mapray_V_GGX( mapray_punctual_alpha, NdotL, NdotV ) * mapray_D_GGX( mapray_punctual_alpha, NdotH ) );
#endif
#ifdef HAS_DIFFUSE_ROUGHNESS
    vec3 diffuse_term  = ( vec3( 1.0 ) - F ) * mapray_punctual_eon_dielectric
                       * model_eon_brdf( mapray_punctual_eon_rho, mapray_punctual_eon, NdotL, NdotV, dot( L, V ) );
#else
    vec3 diffuse_term  = ( vec3( 1.0 ) - F ) * mapray_punctual_diffuse * MODEL_RECIPROCAL_PI;
#endif
    return NdotL * ( diffuse_term + specular_term );
}
#endif


// ---------------- KHR_materials_iridescence helpers --------------------------
// Portions derived from Khronos glTF Sample Renderer iridescence.glsl.
// See third_party/LICENSES.md for the Apache-2.0 license notice.

#ifdef HAS_IRIDESCENCE
float ir_sq( float x ) { return x * x; }

vec3 ir_fresnel_to_ior( vec3 f0 )
{
    vec3 sqrt_f0 = sqrt( clamp( f0, 0.0, 0.9999 ) );
    return ( vec3( 1.0 ) + sqrt_f0 ) / max( vec3( 1.0 ) - sqrt_f0, vec3( 1e-3 ) );
}

vec3 ir_ior_to_fresnel( vec3 transmitted_ior, float incident_ior )
{
    vec3 a = ( transmitted_ior - vec3( incident_ior ) ) / ( transmitted_ior + vec3( incident_ior ) );
    return a * a;
}

float ir_ior_to_fresnel_scalar( float transmitted_ior, float incident_ior )
{
    float a = ( transmitted_ior - incident_ior ) / ( transmitted_ior + incident_ior );
    return a * a;
}

vec3 ir_F_Schlick( vec3 f0, float cos_theta )
{
    float p = 1.0 - cos_theta;
    float p5 = p * p; p5 *= p5 * p;
    return f0 + ( vec3( 1.0 ) - f0 ) * p5;
}

vec3 ir_eval_sensitivity( float OPD, vec3 shift )
{
    // Evaluate Fourier-space XYZ sensitivity for the optical path difference.
    float phase = 2.0 * MAPRAY_PI * OPD * 1.0e-9;
    vec3 val = MAPRAY_IRIDESCENCE_SENSITIVITY_VAL;
    vec3 pos = MAPRAY_IRIDESCENCE_SENSITIVITY_POS;
    vec3 var = MAPRAY_IRIDESCENCE_SENSITIVITY_VAR;
    vec3 x2  = MAPRAY_IRIDESCENCE_SENSITIVITY_X2;   // (振幅, 分散, 中心周波数)

    vec3 xyz = val * sqrt( 2.0 * MAPRAY_PI * var ) * cos( pos * phase + shift ) * exp( -ir_sq( phase ) * var );
    xyz.x += x2.x * sqrt( 2.0 * MAPRAY_PI * x2.y ) * cos( x2.z * phase + shift.x ) * exp( -x2.y * ir_sq( phase ) );
    xyz /= MAPRAY_IRIDESCENCE_XYZ_NORM;

    return MAPRAY_XYZ_TO_REC709 * xyz;
}

vec3 ir_eval_iridescence( float outside_ior, float eta2, float cos_theta1, float thin_film_thickness, vec3 base_F0 )
{
    // Blend to the outside IOR near zero thickness to keep the result continuous.
    float iridescence_ior = mix( outside_ior, eta2, smoothstep( 0.0, MAPRAY_IRIDESCENCE_THICKNESS_RAMP, thin_film_thickness ) );

    // Refract to the thin-film layer using Snell's law.
    float sin_theta2_sq = ir_sq( outside_ior / iridescence_ior ) * ( 1.0 - ir_sq( cos_theta1 ) );
    float cos_theta2_sq = 1.0 - sin_theta2_sq;
    if ( cos_theta2_sq < 0.0 ) {
        return vec3( 1.0 ); // Total internal reflection.
    }
    float cos_theta2 = sqrt( cos_theta2_sq );

    // First interface: air to thin-film layer.
    float R0   = ir_ior_to_fresnel_scalar( iridescence_ior, outside_ior );
    float R12  = R0 + ( 1.0 - R0 ) * pow( 1.0 - cos_theta1, MAPRAY_SCHLICK_EXPONENT );
    float T121 = 1.0 - R12;
    float phi12 = ( iridescence_ior < outside_ior ) ? MAPRAY_PI : 0.0;
    float phi21 = MAPRAY_PI - phi12;

    // Second interface: thin-film layer to base material.
    vec3 base_ior = ir_fresnel_to_ior( clamp( base_F0, 0.0, 0.9999 ) );
    vec3 R1  = ir_ior_to_fresnel( base_ior, iridescence_ior );
    vec3 R23 = ir_F_Schlick( R1, cos_theta2 );
    vec3 phi23 = vec3( 0.0 );
    if ( base_ior.x < iridescence_ior ) phi23.x = MAPRAY_PI;
    if ( base_ior.y < iridescence_ior ) phi23.y = MAPRAY_PI;
    if ( base_ior.z < iridescence_ior ) phi23.z = MAPRAY_PI;

    // Optical path difference and phase shift.
    float OPD = 2.0 * iridescence_ior * thin_film_thickness * cos_theta2;
    vec3  phi = vec3( phi21 ) + phi23;

    vec3 R123 = clamp( vec3( R12 ) * R23, vec3( 1e-5 ), vec3( 0.9999 ) );
    vec3 r123 = sqrt( R123 );
    vec3 Rs   = ir_sq( T121 ) * R23 / ( vec3( 1.0 ) - R123 );

    // m=0 is the DC term.
    vec3 I = vec3( R12 ) + Rs;

    // The first two interference orders match the reference implementation.
    vec3 Cm = Rs - vec3( T121 );
    Cm *= r123;
    I += Cm * 2.0 * ir_eval_sensitivity( 1.0 * OPD, 1.0 * phi );
    Cm *= r123;
    I += Cm * 2.0 * ir_eval_sensitivity( 2.0 * OPD, 2.0 * phi );

    return max( I, vec3( 0.0 ) );
}
#endif


// ---------------- Sheen BRDF (Charlie distribution / Ashikhmin visibility) ---
// Estevez & Kulla 2017 / glTF Khronos spec 準拠の Charlie 分布。
// Sheen は Fresnel を持たず、sheenColorFactor がそのまま反射率係数。

float model_D_Charlie( float alpha, float NdotH )
{
    float inv_alpha = 1.0 / max( alpha, MODEL_EPSILON );
    float sin2 = max( 1.0 - NdotH * NdotH, 0.0 );
    return ( 2.0 + inv_alpha ) * pow( sin2, inv_alpha * 0.5 ) / ( 2.0 * MAPRAY_PI );
}

float model_V_Ashikhmin( float NdotL, float NdotV )
{
    return 1.0 / max( 4.0 * ( NdotL + NdotV - NdotL * NdotV ), MODEL_EPSILON );
}

// Sheen albedo scaling (IBL の Charlie 振幅をエネルギー保存的に減衰)。
// 本来 LUT 必要だが解析近似で代用 (Filament/threejs 系)。
float model_sheen_albedo_scale( float NdotV, float sheen_rough )
{
    // 滑らかなとき (rough≈0) はエッジに強く出るが正面では弱い。
    // 粗いとき (rough≈1) はほぼ均一に出る。
    float r = clamp( sheen_rough, 0.0, 1.0 );
    float a = clamp( NdotV, 0.0, 1.0 );
    return pow( 1.0 - a, mix( MAPRAY_SHEEN_ALBEDO_EXPONENT_SMOOTH, MAPRAY_SHEEN_ALBEDO_EXPONENT_ROUGH, r ) );
}


// ---------------- IBL helpers (split-sum 近似 + SkyView LUT) -----------------


// ---------------- PMREM cubemap sample (HDR IBL) -----------------------------
// 粗さ → 段番号は折れ点 MODEL_CUBE_R*/M* (ShaderConstants.PMREM_ROUGHNESS_MIP_KNOTS から ModelMaterial が注入) の区分線形。
// 隣り合う 2 段を線形補間して読む。

float model_roughness_to_mip( float r )
{
    if ( r >= MODEL_CUBE_R1 ) return ( MODEL_CUBE_R0 - r ) * ( MODEL_CUBE_M1 - MODEL_CUBE_M0 ) / ( MODEL_CUBE_R0 - MODEL_CUBE_R1 ) + MODEL_CUBE_M0;
    if ( r >= MODEL_CUBE_R4 ) return ( MODEL_CUBE_R1 - r ) * ( MODEL_CUBE_M4 - MODEL_CUBE_M1 ) / ( MODEL_CUBE_R1 - MODEL_CUBE_R4 ) + MODEL_CUBE_M1;
    if ( r >= MODEL_CUBE_R5 ) return ( MODEL_CUBE_R4 - r ) * ( MODEL_CUBE_M5 - MODEL_CUBE_M4 ) / ( MODEL_CUBE_R4 - MODEL_CUBE_R5 ) + MODEL_CUBE_M4;
    if ( r >= MODEL_CUBE_R6 ) return ( MODEL_CUBE_R5 - r ) * ( MODEL_CUBE_M6 - MODEL_CUBE_M5 ) / ( MODEL_CUBE_R5 - MODEL_CUBE_R6 ) + MODEL_CUBE_M5;
    return -2.0 * log2( MAPRAY_PMREM_MIP_LOG_SCALE * r );
}

// GOCS の direction (R = reflect(-V, N) など) を **モデル位置の local frame** に変換する。
// HDR cubemap は Y-up convention (horizon が中央) で焼かれているため、cubemap 内で見た
// 「上」がモデル位置の local zenith と一致するよう回転を入れる。
// これをやらないと、地球の反対側に置いたモデルでは horizon が傾いて見える。
//
// reference: local Y = zenith = normalize(pos)
// reference: local X = right、Z = forward (GOCS Y 軸を horizontal plane に projection した安定 reference)
vec3 model_rotate_gocs_to_local_y_up( vec3 dir_gocs, vec3 zenith_gocs )
{
    // 極 (北極 / 南極) で reference 軸が degenerate にならないよう切り替える
    vec3 ref = vec3( 0.0, 1.0, 0.0 );  // GOCS Y 軸を horizontal reference に
    if ( abs( dot( ref, zenith_gocs ) ) > MAPRAY_POLE_REFERENCE_SWITCH_COS ) {
        ref = vec3( 1.0, 0.0, 0.0 );
    }
    vec3 right   = normalize( cross( zenith_gocs, ref ) );
    vec3 forward = cross( right, zenith_gocs );
    return vec3( dot( dir_gocs, right ),
                 dot( dir_gocs, zenith_gocs ),
                 dot( dir_gocs, forward ) );
}

// 拡散の環境光 E/π を、PMREM が atlas の空きに焼いた緯度経度の表から引く (表は local Y-up 系)
vec3 model_sample_env_irradiance( vec3 dir )
{
    vec3  d   = model_rotate_gocs_to_local_y_up( dir, normalize( v_gocs_position ) );
    vec2  uv  = vec2( atan( d.z, d.x ) / ( 2.0 * MAPRAY_PI ) + 0.5, acos( clamp( d.y, -1.0, 1.0 ) ) / MAPRAY_PI );
    vec2  px  = ENV_IRRADIANCE_ORIGIN + uv * ENV_IRRADIANCE_SIZE;
    return texture( u_env_cubemap, px * vec2( CUBEUV_TEXEL_WIDTH, CUBEUV_TEXEL_HEIGHT ) ).rgb;
}


vec3 model_sample_envmap( vec3 dir, float roughness )
{
    // dir は GOCS 系 → モデル local frame (Y-up) に回転して cubemap を引く
    vec3 zenith = normalize( v_gocs_position );
    vec3 dir_local = model_rotate_gocs_to_local_y_up( dir, zenith );

    float mip = clamp( model_roughness_to_mip( roughness ), MODEL_CUBE_M0, CUBEUV_MAX_MIP );
    float mipF = fract( mip );
    float mipInt = floor( mip );

    vec2 uv0 = bilinearCubeUV( dir_local, mipInt );
    vec3 c0  = texture( u_env_cubemap, uv0 ).rgb;
    if ( mipF == 0.0 ) return c0;

    vec2 uv1 = bilinearCubeUV( dir_local, mipInt + 1.0 );
    vec3 c1  = texture( u_env_cubemap, uv1 ).rgb;
    return mix( c0, c1, mipF );
}


#ifdef ATMOSPHERE_PHYSICAL
const int MODEL_SKYVIEW_FOOTPRINT_SAMPLES = 8;   // 4 方向 × 2 タップ

// SkyView LUT (Hillaire 2020 Section 5.3) を方向ベクトルでサンプル。
// 同期 UV パラメタ化は atmosphere.frag と完全一致 (LUT 生成と同じカメラ basis 前提)。
vec3 model_sample_sky_view( vec3 world_dir )
{
    // 地平線より下は LUT の地面側の半分を引く (下の値は呼び出し側で地面の照り返しへフェードする)
    vec2 uv = mapray_atmosphere_sky_view_uv( normalize( world_dir ), u_sky_view_zenith, u_sky_view_right, u_sky_view_forward,
                                             u_sky_view_height_km, false );

    // LUT に mip が無く、v は地平線付近で導関数が発散するので bilinear の 2 テクセルでは
    // 飛びを埋められない。画素の footprint に 4 点置いて平均し、prefilter を代替する。
    vec2 lut_texel = 1.0 / vec2( textureSize( u_sky_view_lut, 0 ) );
    // 方位角が ±π を跨ぐ画素では dFdx( u ) が LUT 全幅まで跳ねるのでテクセル数で頭を押さえる
    vec2 fp_limit = lut_texel * MAPRAY_SKYVIEW_FOOTPRINT_TEXEL_LIMIT;
    vec2 duv_dx = clamp( dFdx( uv ), -fp_limit, fp_limit );
    vec2 duv_dy = clamp( dFdy( uv ), -fp_limit, fp_limit );

    vec3 sum = vec3( 0.0 );
    for ( int i = 0; i < 4; ++i ) {
        vec2 sign_xy = vec2( ( i == 0 || i == 3 ) ? -1.0 : 1.0,
                             ( i == 0 || i == 1 ) ? -1.0 : 1.0 );
        vec2 step_uv = sign_xy.x * duv_dx + sign_xy.y * duv_dy;
        sum += texture( u_sky_view_lut, uv + MAPRAY_SKYVIEW_FOOTPRINT_TAPS.x * step_uv ).rgb;
        sum += texture( u_sky_view_lut, uv + MAPRAY_SKYVIEW_FOOTPRINT_TAPS.y * step_uv ).rgb;
    }
    vec3 sky = sum / float( MODEL_SKYVIEW_FOOTPRINT_SAMPLES );
#ifdef HAS_MOON_SKY_VIEW
    // 月光の散乱は 1 点だけ引く (footprint の平均は太陽の LUT だけ。空の描画と同じく tint は消費側で掛ける)
    if ( u_moon_sky_view_active ) {
        sky += texture( u_moon_sky_view_lut, uv ).rgb * MAPRAY_MOONLIGHT_TINT;
    }
#endif
    return sky;
}


// 地平線より下を向く反射が見る地面の輝度。地表のシェーダと同じ照明 (太陽・空・月と ground_exposure) を、
// 多重散乱 LUT と同じアルベドの水平なランバート面に当てる。地面の点は遠いが、太陽の高さはこの断片のものを使う
vec3 model_ground_bounce_radiance()
{
    return mapray_atmosphere_physical_light( vec3( MAPRAY_GROUND_ALBEDO ), normalize( v_gocs_position ), v_gocs_position );
}


// 地平線を跨ぐ反射方向の切り替え。幅を画面空間の勾配から決めて遷移を数画素に保つ
// (固定幅では曲面上で 1 画素に潰れ、LUT の prefilter が無いぶんが点描として残る)。
float model_horizon_fade( float cos_zenith )
{
    float w = max( MAPRAY_HORIZON_REFLECTION_FADE_MIN, MAPRAY_HORIZON_REFLECTION_FADE_GRADIENT_SCALE * fwidth( cos_zenith ) );
    return smoothstep( -w, w, cos_zenith );
}


#endif


// 反射方向をローブの主方向へ寄せる。V = N で前処理したローブを引くときの補正
// (Lagarde & de Rousiers 2014 "Moving Frostbite to PBR" Listing 22、α は GGX の α)
vec3 model_specular_dominant_dir( vec3 R, vec3 N, float roughness )
{
    float alpha      = roughness * roughness;
    float smoothness = clamp( 1.0 - alpha, 0.0, 1.0 );
    return normalize( mix( N, R, smoothness * ( sqrt( smoothness ) + alpha ) ) );
}


// 鏡面の映り込みを向き R_blurred で envmap → SkyView LUT (地平線より下は地面の照り返し) → 平均の順に引く
vec3 model_sample_specular_env( vec3 R_blurred, float roughness, vec3 mean_radiance )
{
    if ( u_use_envmap ) {
        return model_sample_envmap( R_blurred, roughness );
    }
#ifdef ATMOSPHERE_PHYSICAL
    if ( u_sky_view_active ) {
        float horizon_fade = model_horizon_fade( dot( R_blurred, u_sky_view_zenith ) );
        return mix( model_ground_bounce_radiance(), model_sample_sky_view( R_blurred ), horizon_fade );
    }
#endif
    return mean_radiance;
}


// ---------------- Normal mapping (no TANGENT 用の dFdx TBN) -----------------

// HAS_NORMAL_MAP / HAS_CLEARCOAT_NORMAL_MAP のいずれかが有効、かつ TANGENT が無いとき
// dFdx ベースの TBN 派生が必要 (clearcoat 単独 normal map もあり得る)。
#if ( defined( HAS_NORMAL_MAP ) || defined( HAS_CLEARCOAT_NORMAL_MAP ) || defined( HAS_ANISOTROPY ) ) && !defined( HAS_TANGENT )
// Christian Schueler "Normal Mapping Without Precomputed Tangents"
// http://www.thetenthplanet.de/archives/1180
mat3 model_derive_tbn( vec3 world_pos, vec3 surf_normal, vec2 uv )
{
    vec3 q0  = dFdx( world_pos );
    vec3 q1  = dFdy( world_pos );
    vec2 st0 = dFdx( uv );
    vec2 st1 = dFdy( uv );

    vec3 q1perp = cross( q1, surf_normal );
    vec3 q0perp = cross( surf_normal, q0 );

    vec3 T = q1perp * st0.x + q0perp * st1.x;
    vec3 B = q1perp * st0.y + q0perp * st1.y;

    float det   = max( dot( T, T ), dot( B, B ) );
    float scale = ( det == 0.0 ) ? 0.0 : inversesqrt( det );
    return mat3( T * scale, B * scale, surf_normal );
}
#endif


// 大気ライティングが無いときの陰影。B3D・3D Tiles の表示色と同じ約束事:
// 視点座標系 +Z の固定光と環境光 (MAPRAY_OFF_*_SHARE) を sRGB の色に掛け、HDR へは mapray_display_to_scene で書く。
// 影は地表・B3D と同じく固定光の項にだけ掛け (環境光の項は影でも残る)、遮蔽 (AO) は全体に掛ける。
// additive は陰影を受けないシーン単位の加算項 (自己発光と局所光源) で、LDR 直描画では
// 照明結果と同じ露出 + tonemap を通す (表示色の自己発光は 1/露出 で入っているので元の値に戻る)。
vec3 model_offlike_color( vec3 base_linear, vec3 N_view, float shadow_vis, float occlusion, vec3 additive )
{
    vec3  base_srgb = model_linear_to_srgb( base_linear );
    float dlit = ( N_view.z * MAPRAY_OFF_LIGHT_SHARE * shadow_vis + MAPRAY_OFF_AMBIENT_SHARE ) * occlusion;
    if ( u_ldr_output ) {
        return base_srgb * dlit + mapray_ldr_tonemap( additive );
    }
    return mapray_display_to_scene( base_srgb * dlit, base_linear * dlit, u_inv_ldr_exposure ) + additive;
}


#ifdef HAS_MATERIAL_HOOK_FINAL
// materialFinal に書き込む直前の色を渡し、書き換えた色を返す (MaterialHook の「fragment: materialFinal」)
vec4 mapray_hook_final( vec4 color )
{
    FinalInputs f;
    f.color = color.rgb;
    f.alpha = color.a;
    f.position = v_view_position;
    MAPRAY_HOOK_FILL_FINAL_INPUTS( f );
    materialFinal( f );
    return vec4( f.color, f.alpha );
}
#define MAPRAY_FINAL_COLOR( color ) mapray_hook_final( color )
#else
#define MAPRAY_FINAL_COLOR( color ) ( color )
#endif


void
main()
{
    // -- base color -----------------------------------------------------------
    // 色のテクスチャ (基本色・自己発光・sheen 色・specular 色) は sRGB 形式で上げてあり、GPU が線形へ復号する
    vec4 base = u_base_color;
#ifdef TEXTURE
    vec4 base_tex = texture( u_base_image, apply_uv_xform( PBR_UV( u_base_uv_set ), u_base_uv_xform ) );
    base.rgb *= base_tex.rgb;
    base.a   *= u_ignore_texture_alpha > 0.5 ? 1.0 : base_tex.a;
#endif
#ifdef VERTEX_COLOR
    base.rgb *= v_vertex_color;
#endif
#ifdef HAS_INSTANCING
    base *= v_instance_color;
#endif

#ifdef ALPHA_CUTOFF
    if ( base.a < u_alpha_cutoff ) discard;
#endif

#ifdef UNLIT
    // 表示色 (Khronos Sample Renderer と同じく照明も露出も掛けない)。LDR 直描画は sRGB をそのまま、
    // HDR は露出の逆数で書いて tonemap の ×露出で戻す (地図・B3D の表示色と同じ経路)。
    vec3 base_srgb = model_linear_to_srgb( base.rgb );
    frag_color = MAPRAY_FINAL_COLOR( vec4( u_ldr_output ? base_srgb
                                                        : mapray_display_to_scene( base_srgb, base.rgb, u_inv_ldr_exposure ),
                                           base.a ) );
    return;
#else

    // -- metallic / roughness ------------------------------------------------
    float metallic  = u_metallic;
    float roughness = u_roughness;
#ifdef HAS_METALLIC_ROUGHNESS_MAP
    vec4 mr = texture( u_metallic_roughness_texture, apply_uv_xform( PBR_UV( u_mr_uv_set ), u_mr_uv_xform ) );
    roughness *= mr.g;
    metallic  *= mr.b;
#endif
#ifdef HAS_OCCLUSION_MAP
#ifdef OCCLUSION_FROM_MR_MAP
    float occlusion_tex = mr.r;
#else
    float occlusion_tex = texture( u_occlusion_texture, apply_uv_xform( PBR_UV( u_occlusion_uv_set ), u_occlusion_uv_xform ) ).r;
#endif
#endif
#ifdef HAS_MATERIAL_HOOK_MATERIAL
    // フックにはクランプ前のサンプル値を渡す (クランプはフック後に掛け直す)
    float mapray_hook_raw_roughness = roughness;
#endif
    roughness = clamp( roughness, MAPRAY_ROUGHNESS_FLOOR, 1.0 );  // 完全鏡面回避 (mip 0 cubemap 相当 floor)
    float alpha = roughness * roughness;

    // -- normal (GOCS 系) ----------------------------------------------------
#ifdef HAS_NORMAL
    vec3 N = model_facing_geometric_normal();
#ifdef HAS_ANISOTROPY
    vec3 aniso_Ng = N;
#endif

#ifdef HAS_NORMAL_MAP
    vec2 _normal_uv = apply_uv_xform( PBR_UV( u_normal_uv_set ), u_normal_uv_xform );
    vec3 n_tan = texture( u_normal_texture, _normal_uv ).xyz * 2.0 - 1.0;
    n_tan.xy *= u_normal_scale;
#ifdef HAS_TANGENT
    mat3 TBN = mat3(
        normalize( v_gocs_tangent ),
        normalize( v_gocs_bitangent ),
        N
    );
#else
    n_tan.y *= -1.0;  // tangent / uv orientation を揃える
    // v_gocs_position は magnitude ~6M で float32 dFdx の precision が破綻するため、
    // translation 抜きの相対座標 v_local_gocs を使う (dFdx 等価)。
    mat3 TBN = model_derive_tbn( v_local_gocs, N, _normal_uv );
#endif
#ifdef DOUBLE_SIDED
    if ( !gl_FrontFacing ) {
        TBN[0] = -TBN[0];
        TBN[1] = -TBN[1];
    }
#endif
    N = normalize( TBN * n_tan );
#endif
#else
    // 法線なし: 地球中心方向 (天頂) を流用
    vec3 N = normalize( v_gocs_position );
#endif

    // -- view 方向 (GOCS) ----------------------------------------------------
    // GOCS 同士の引き算は fp32 の ulp 0.5m で V が画素ごとにジッタするため view 空間で作る
    vec3 V_view = normalize( -v_view_position );
    vec3 V = normalize( u_view_to_gocs_rot * V_view );

#ifdef HAS_MATERIAL_HOOK_MATERIAL
    // フック: サンプル済みの入力を渡し、書き換え結果を BRDF・大気・ランプ・影が消費する
    MaterialInputs mapray_hook_inputs;
    mapray_hook_inputs.baseColor = base;
    mapray_hook_inputs.metallic  = metallic;
    mapray_hook_inputs.roughness = mapray_hook_raw_roughness;
    mapray_hook_inputs.emissive  = u_emissive_factor;
#ifdef HAS_EMISSIVE_MAP
    mapray_hook_inputs.emissive *= texture( u_emissive_texture, apply_uv_xform( PBR_UV( u_emissive_uv_set ), u_emissive_uv_xform ) ).rgb;
#endif
    mapray_hook_inputs.normal    = N;
#ifdef HAS_OCCLUSION_MAP
    mapray_hook_inputs.occlusion = mix( 1.0, occlusion_tex, u_occlusion_strength );
#else
    mapray_hook_inputs.occlusion = 1.0;
#endif
    mapray_hook_inputs.position  = v_view_position;
    mapray_hook_inputs.altitude  = length( v_gocs_position ) - mapray_hook_earth_radius;
    mapray_hook_inputs.texcoord  = v_texcoord;
    MAPRAY_HOOK_FILL_MATERIAL_INPUTS( mapray_hook_inputs );
    material( mapray_hook_inputs );
    base      = mapray_hook_inputs.baseColor;
    metallic  = clamp( mapray_hook_inputs.metallic, 0.0, 1.0 );
    roughness = clamp( mapray_hook_inputs.roughness, MAPRAY_ROUGHNESS_FLOOR, 1.0 );
    alpha     = roughness * roughness;
    N         = normalize( mapray_hook_inputs.normal );
#endif

    // -- material 分解 (dielectric / metal lerp) -----------------------------
    vec3  diffuse_color  = base.rgb * ( 1.0 - metallic );
#ifdef HAS_DIFFUSE_ROUGHNESS
    float diffuse_roughness = u_diffuse_roughness;
#ifdef HAS_DIFFUSE_ROUGHNESS_MAP
#ifdef DIFFUSE_ROUGHNESS_FROM_MR_MAP
    diffuse_roughness *= mr.r;
#else
    diffuse_roughness *= texture( u_diffuse_roughness_texture, apply_uv_xform( PBR_UV( u_diffuse_roughness_uv_set ), u_diffuse_roughness_uv_xform ) ).r;
#endif
#endif
    diffuse_roughness = clamp( diffuse_roughness, 0.0, 1.0 );
    vec3 eon_rho = clamp( base.rgb, 0.0, 1.0 );
    ModelEonTerms eon = model_eon_prepare( eon_rho, diffuse_roughness, clamp( dot( N, V ), 0.0, 1.0 ) );
#endif
#ifdef HAS_ANISOTROPY
    vec2  aniso_dir      = vec2( 1.0, 0.0 );
    float aniso_strength = u_anisotropy.z;
#ifdef HAS_ANISOTROPY_MAP
    vec3 aniso_tex = texture( u_anisotropy_texture, apply_uv_xform( PBR_UV( u_anisotropy_uv_set ), u_anisotropy_uv_xform ) ).xyz;
    aniso_dir       = aniso_tex.xy * 2.0 - 1.0;
    aniso_strength *= aniso_tex.z;
#endif
    aniso_dir = mat2( u_anisotropy.x, u_anisotropy.y, -u_anisotropy.y, u_anisotropy.x ) * aniso_dir;
#ifdef HAS_TANGENT
    vec3 aniso_T0 = normalize( v_gocs_tangent );
    vec3 aniso_B0 = normalize( v_gocs_bitangent );
#else
    // TANGENT 属性の無いモデルは法線マップと同じ画面微分から接線を求める (UV も法線マップのもの)。
    // 画面微分の従法線は glTF と逆向きなので、従法線は法線と接線の外積で取り直す
#ifdef HAS_NORMAL_MAP
    vec2 aniso_tbn_uv = _normal_uv;
#else
    vec2 aniso_tbn_uv = PBR_UV( 0 );
#endif
    vec3 aniso_T0 = normalize( model_derive_tbn( v_local_gocs, aniso_Ng, aniso_tbn_uv )[0] );
    vec3 aniso_B0 = cross( aniso_Ng, aniso_T0 );
#endif
#ifdef DOUBLE_SIDED
    if ( !gl_FrontFacing ) {
        aniso_T0 = -aniso_T0;
        aniso_B0 = -aniso_B0;
    }
#endif
    vec3 aniso_T = normalize( aniso_T0 * aniso_dir.x + aniso_B0 * aniso_dir.y );
    vec3 aniso_B = normalize( cross( aniso_Ng, aniso_T ) );
    aniso_strength = clamp( aniso_strength, 0.0, 1.0 );
#endif
#ifdef HAS_TRANSMISSION
    float transmission = u_transmission_enabled ? u_transmission : 0.0;
#ifdef HAS_TRANSMISSION_MAP
    transmission *= texture( u_transmission_texture, apply_uv_xform( PBR_UV( u_transmission_uv_set ), u_transmission_uv_xform ) ).r;
#endif
    transmission = clamp( transmission, 0.0, 1.0 );
    // 厚みが無ければ屈折せず真後ろを読む。粗さは ior で縮めてミップ段数へ写す (Khronos Sample Renderer と同じ)
    vec3 transmitted = vec3( 0.0 );
    if ( transmission > 0.0 ) {
        vec2  snap_size = vec2( textureSize( u_scene_snapshot, 0 ) );
        float lod = log2( snap_size.x ) * clamp( roughness * clamp( u_ior * 2.0 - 2.0, 0.0, 1.0 ), 0.0, 1.0 );
        vec2  snap_uv = gl_FragCoord.xy / snap_size;
#ifdef HAS_VOLUME
        float thickness = u_thickness;
#ifdef HAS_VOLUME_MAP
        thickness *= texture( u_thickness_texture, apply_uv_xform( PBR_UV( u_thickness_uv_set ), u_thickness_uv_xform ) ).g;
#endif
        // 厚みはメッシュ座標なので節のスケールで世界の長さへ (インスタンス行列のスケールは含まない)
        vec3 model_scale = vec3( length( u_obj_to_gocs[0].xyz ), length( u_obj_to_gocs[1].xyz ), length( u_obj_to_gocs[2].xyz ) );
        vec3 ray_gocs = refract( -V, N, 1.0 / u_ior ) * thickness * model_scale;
        vec2 straight_uv = snap_uv;
        snap_uv = model_volume_exit_uv( ray_gocs, straight_uv );
#ifdef HAS_DISPERSION
        // 赤は小さい屈折率、青は大きい屈折率の出口で読む (緑は分散なしの出口そのもの)
        float half_spread = ( u_ior - 1.0 ) * MAPRAY_DISPERSION_HALF_SPREAD * u_dispersion;
        vec2  uv_r = model_volume_exit_uv( refract( -V, N, 1.0 / ( u_ior - half_spread ) ) * thickness * model_scale, straight_uv );
        vec2  uv_b = model_volume_exit_uv( refract( -V, N, 1.0 / ( u_ior + half_spread ) ) * thickness * model_scale, straight_uv );
        vec3  behind = vec3( textureLod( u_scene_snapshot, uv_r, lod ).r,
                             textureLod( u_scene_snapshot, snap_uv, lod ).g,
                             textureLod( u_scene_snapshot, uv_b, lod ).b );
#else
        vec3  behind = textureLod( u_scene_snapshot, snap_uv, lod ).rgb;
#endif
#else
        vec3  behind = textureLod( u_scene_snapshot, snap_uv, lod ).rgb;
#endif
        if ( u_ldr_output ) behind = mapray_ldr_tonemap_inverse( behind );
#ifdef HAS_VOLUME
        if ( u_attenuation_distance > 0.0 ) {
            // 色 0・距離 0 で pow( 0, 0 ) にならないよう色を持ち上げる
            behind *= pow( max( u_attenuation_color, vec3( 1e-6 ) ), vec3( length( ray_gocs ) / u_attenuation_distance ) );
        }
#endif
        // 金属は透過しない (仕様の mix( dielectric, metal, metallic ))
        transmitted = behind * base.rgb * ( 1.0 - metallic );
    }
#endif
    vec3  dielectric_f0   = u_dielectric_f0_color;
    float specular_weight = u_specular_weight;
#ifdef HAS_SPECULAR_MAP
    vec4 specular_tex = texture( u_specular_texture, apply_uv_xform( PBR_UV( u_specular_uv_set ), u_specular_uv_xform ) );
    specular_weight *= specular_tex.a;
#endif
#ifdef HAS_SPECULAR_COLOR_MAP
#ifdef SPECULAR_COLOR_FROM_SPECULAR_MAP
    dielectric_f0 *= specular_tex.rgb;
#else
    dielectric_f0 *= texture( u_specular_color_texture,
                              apply_uv_xform( PBR_UV( u_specular_color_uv_set ), u_specular_color_uv_xform ) ).rgb;
#endif
#endif
    // 仕様どおり F0 を頭打ちにしてから specularWeight を掛ける
    vec3  specular_color = mix( min( dielectric_f0, vec3( 1.0 ) ) * specular_weight, base.rgb, metallic );
    float specular_f90   = mix( specular_weight, 1.0, metallic );
#ifdef HAS_IRIDESCENCE
    // 薄膜干渉は specularWeight を掛ける前の F0 から評価し、Fresnel ごと置き換える (Khronos Sample Renderer と同じ)
    vec3  iridescence_base_f0 = mix( min( dielectric_f0, vec3( 1.0 ) ), base.rgb, metallic );
#endif

    // -- 自己発光 ------------------------------------------------------------
#ifdef HAS_MATERIAL_HOOK_MATERIAL
    vec3 emissive = mapray_hook_inputs.emissive;
#else
    vec3 emissive = u_emissive_factor;
#ifdef HAS_EMISSIVE_MAP
    emissive *= texture( u_emissive_texture, apply_uv_xform( PBR_UV( u_emissive_uv_set ), u_emissive_uv_xform ) ).rgb;
#endif
#endif
    // 表示色 (重み 0) は地図・B3D と同じ写像で書いて tonemap で元の値に戻す。物理輝度 (重み 1) はそのまま。
    emissive = mix( mapray_display_to_scene_additive( model_linear_to_srgb( emissive ), emissive, u_inv_ldr_exposure ),
                    emissive, u_emissive_exposure_weight );

    // -- 遮蔽 (AO) ------------------------------------------------------------
#ifdef HAS_MATERIAL_HOOK_MATERIAL
    float occlusion = mapray_hook_inputs.occlusion;
#elif defined( HAS_OCCLUSION_MAP )
    float occlusion = mix( 1.0, occlusion_tex, u_occlusion_strength );  // glTF spec
#else
    const float occlusion = 1.0;
#endif

    // -- CSM 影の可視性。焼いた光源 (太陽か月) の直射だけを減衰し、ambient・IBL・自己発光は影でも残す --------
    float shadow_vis = 1.0;
    if ( u_shadow_enabled ) {
#ifdef HAS_NORMAL
        // 法線オフセットは参照点を法線の向きへずらす。両面の材質の裏面に頂点法線のまま渡すと、日の当たる裏面では
        // 参照点が面の奥へずれて、その面が自分の影に入る
        shadow_vis = csmSampleVisibility( v_view_position, model_facing_geometric_normal() );
#else
        shadow_vis = csmSampleVisibility( v_view_position );
#endif
    }

    // 大気ライティングが無いと以降の物理照明は 0 になるので、ここで表示色の固定陰影を書いて終える。
    // デバッグ表示 (u_pbr_debug) は照明に依らない成分を見せるため後段へ通す。
#if defined( ATMOSPHERE_PHYSICAL ) || defined( ATMOSPHERE_SIMPLE )
    if ( !u_atmosphere_active && u_pbr_debug == 0 )
#else
    if ( u_pbr_debug == 0 )
#endif
    {
        vec3 additive = emissive;
#ifdef HAS_PUNCTUAL
        mapray_punctual_diffuse = diffuse_color;
        mapray_punctual_f0      = specular_color;
        mapray_punctual_f90     = specular_f90;
#ifdef HAS_DIFFUSE_ROUGHNESS
        mapray_punctual_eon            = eon;
        mapray_punctual_eon_rho        = eon_rho;
        mapray_punctual_eon_dielectric = 1.0 - metallic;
#endif
#ifdef HAS_TRANSMISSION
        mapray_punctual_diffuse *= 1.0 - transmission;
#ifdef HAS_DIFFUSE_ROUGHNESS
        mapray_punctual_eon_dielectric *= 1.0 - transmission;
#endif
#endif
#ifdef HAS_ANISOTROPY
        // ライトグリッドは view 空間で評価する
        mapray_punctual_aniso_T = u_gocs_to_view_rot * aniso_T;
        mapray_punctual_aniso_B = u_gocs_to_view_rot * aniso_B;
        mapray_punctual_aniso_strength = aniso_strength;
#endif
        mapray_punctual_alpha   = alpha;
        additive += mapray_evaluate_punctual( u_gocs_to_view_rot * N, V_view, v_view_position );
#endif
#ifdef HAS_TRANSMISSION
        // この分岐の色は表示色なので、線形の透過光を同じ単位に揃えてから混ぜる
        vec3 transmitted_display = u_ldr_output ? mapray_ldr_tonemap( transmitted ) : transmitted;
        frag_color = MAPRAY_FINAL_COLOR( vec4( mix( model_offlike_color( base.rgb, transpose( u_view_to_gocs_rot ) * N, shadow_vis, occlusion, additive ), transmitted_display, transmission ), base.a ) );
#else
        frag_color = MAPRAY_FINAL_COLOR( vec4( model_offlike_color( base.rgb, transpose( u_view_to_gocs_rot ) * N, shadow_vis, occlusion, additive ), base.a ) );
#endif
        return;
    }

    // -- 大気量計算 (PHYSICAL / SIMPLE 共通) ---------------------------------
    vec3 Lo_direct   = vec3( 0.0 );
    vec3 Lo_ambient  = vec3( 0.0 );
    vec3 diffuse_ibl  = vec3( 0.0 );  // debug 可視化のため main scope に出す
    vec3 specular_ibl = vec3( 0.0 );

#if defined( ATMOSPHERE_PHYSICAL ) || defined( ATMOSPHERE_SIMPLE )
    {
        // fragment 位置での view_height (太陽 transmittance / ambient 評価用)。
        // SkyView LUT サンプリングで使う u_sky_view_height_km (LUT 生成時カメラ高度) とは別物。
        float frag_view_height_km = max( length( v_gocs_position ) * MAPRAY_METERS_TO_KILOMETERS, u_bottom_radius_km );
        float sun_zen        = clamp( dot( normalize( v_gocs_position ), u_sun_dir_gocs ), -1.0, 1.0 );

        // 直達減光 T_sun (太陽 → 地表)
        vec3  T_sun = mapray_atmosphere_T_to_top( frag_view_height_km, sun_zen );
        // 太陽地平線下は地球の影で direct = 0
        float sun_above = mapray_above_horizon( sun_zen );
        // CSM 影は地図を焼いた光源 (u_shadow_light_select) の直射にだけ掛かる
        float sun_vis  = mix( 1.0, shadow_vis, u_shadow_light_select.x );
        float moon_vis = mix( 1.0, shadow_vis, u_shadow_light_select.y );

        vec3 L = u_sun_dir_gocs;
        vec3 H = normalize( L + V );

        float NdotL = clamp( dot( N, L ), 0.0, 1.0 );
        float NdotV = clamp( dot( N, V ), 0.0, 1.0 );
        float NdotH = clamp( dot( N, H ), 0.0, 1.0 );
        float VdotH = clamp( dot( V, H ), 0.0, 1.0 );

#ifdef HAS_IRIDESCENCE
        // KHR_materials_iridescence: F0 を薄膜干渉で変調 (Belcour 2017)
        {
            float ir_factor = u_iridescence_factor;
#ifdef HAS_IRIDESCENCE_MAP
            vec4 ir_tex = texture( u_iridescence_texture, apply_uv_xform( PBR_UV( u_iridescence_uv_set ), u_iridescence_uv_xform ) );
            ir_factor *= ir_tex.r;
#endif
            float ir_t = 1.0;  // default thickness = max
#ifdef HAS_IRIDESCENCE_THICKNESS_MAP
#ifdef IRIDESCENCE_THICKNESS_FROM_IRIDESCENCE_MAP
            ir_t = ir_tex.g;
#else
            ir_t = texture( u_iridescence_thickness_texture,
                            apply_uv_xform( PBR_UV( u_iridescence_thickness_uv_set ), u_iridescence_thickness_uv_xform ) ).g;
#endif
#endif
            float ir_thickness = mix( u_iridescence_thickness_min, u_iridescence_thickness_max, ir_t );
            if ( ir_factor > 0.0 && ir_thickness > 0.0 ) {
                vec3 ir_F0 = ir_eval_iridescence( 1.0, u_iridescence_ior, NdotV, ir_thickness, iridescence_base_f0 );
                specular_color = mix( specular_color, ir_F0, ir_factor );
                specular_f90   = mix( specular_f90, 1.0, ir_factor );
            }
        }
#endif

        vec3  F = mapray_F_schlick( specular_color, specular_f90, VdotH );

        // 鏡面だけ円盤上の点から来る光で評価する。放射照度 (N·L) は中心の向きのまま (Karis 2013)
        vec3  R_spec = reflect( -V, N );
        vec3  Ls     = model_disc_light_dir( L, R_spec, u_sun_sin_radius );
        vec3  Hs     = normalize( Ls + V );
        vec3  Fs     = mapray_F_schlick( specular_color, specular_f90, clamp( dot( V, Hs ), 0.0, 1.0 ) );
#ifdef HAS_ANISOTROPY
        vec3 specular_term = Fs * model_aniso_vd( alpha, aniso_strength, N, V, Ls, Hs, aniso_T, aniso_B )
                           * model_disc_light_normalization_aniso( alpha, aniso_strength, u_sun_sin_radius );
#else
        vec3 specular_term = Fs * ( mapray_V_GGX( alpha, clamp( dot( N, Ls ), 0.0, 1.0 ), NdotV )
                                  * mapray_D_GGX( alpha, clamp( dot( N, Hs ), 0.0, 1.0 ) ) )
                           * model_disc_light_normalization( alpha, u_sun_sin_radius );
#endif
#ifdef HAS_DIFFUSE_ROUGHNESS
        vec3 diffuse_term  = ( vec3( 1.0 ) - F ) * ( 1.0 - metallic ) * model_eon_brdf( eon_rho, eon, NdotL, NdotV, dot( L, V ) );
#else
        vec3 diffuse_term  = ( vec3( 1.0 ) - F ) * diffuse_color * MODEL_RECIPROCAL_PI;
#endif

#ifdef HAS_TRANSMISSION
        diffuse_term *= 1.0 - transmission;
#endif
        vec3 sun_irradiance = NdotL * T_sun * sun_above * u_sun_illuminance * sun_vis;
        Lo_direct = sun_irradiance * ( diffuse_term + specular_term );

        if ( u_moon_illuminance > 0.0 ) {
            // 月は 2 つめの点光源なので、方向が変わる BRDF を評価し直す。
            // 暗順応視覚 (Purkinje 効果) の tint は地表・B3D・3D Tiles と共通 (MAPRAY_MOONLIGHT_TINT)。
            float moon_zen   = clamp( dot( normalize( v_gocs_position ), u_moon_dir_gocs ), -1.0, 1.0 );
            vec3  T_moon     = mapray_atmosphere_moon_T_to_top( frag_view_height_km, moon_zen );
            float moon_above = mapray_above_horizon( moon_zen );

            vec3  Lm     = u_moon_dir_gocs;
            vec3  Hm     = normalize( Lm + V );
            float NdotLm = clamp( dot( N, Lm ), 0.0, 1.0 );
            float NdotHm = clamp( dot( N, Hm ), 0.0, 1.0 );
            float VdotHm = clamp( dot( V, Hm ), 0.0, 1.0 );

            vec3  Fm = mapray_F_schlick( specular_color, specular_f90, VdotHm );

            vec3  Lms  = model_disc_light_dir( Lm, R_spec, u_moon_sin_radius );
            vec3  Hms  = normalize( Lms + V );
            vec3  Fms  = mapray_F_schlick( specular_color, specular_f90, clamp( dot( V, Hms ), 0.0, 1.0 ) );
#ifdef HAS_ANISOTROPY
            vec3  moon_specular = Fms * model_aniso_vd( alpha, aniso_strength, N, V, Lms, Hms, aniso_T, aniso_B )
                                * model_disc_light_normalization_aniso( alpha, aniso_strength, u_moon_sin_radius );
#else
            vec3  moon_specular = Fms * ( mapray_V_GGX( alpha, clamp( dot( N, Lms ), 0.0, 1.0 ), NdotV )
                                        * mapray_D_GGX( alpha, clamp( dot( N, Hms ), 0.0, 1.0 ) ) )
                                * model_disc_light_normalization( alpha, u_moon_sin_radius );
#endif
#ifdef HAS_DIFFUSE_ROUGHNESS
            vec3  moon_diffuse  = ( vec3( 1.0 ) - Fm ) * ( 1.0 - metallic ) * model_eon_brdf( eon_rho, eon, NdotLm, NdotV, dot( Lm, V ) );
#else
            vec3  moon_diffuse  = ( vec3( 1.0 ) - Fm ) * diffuse_color * MODEL_RECIPROCAL_PI;
#endif

#ifdef HAS_TRANSMISSION
            moon_diffuse *= 1.0 - transmission;
#endif
            Lo_direct += NdotLm * T_moon * moon_above * u_moon_illuminance * MAPRAY_MOONLIGHT_TINT * moon_vis
                       * ( moon_diffuse + moon_specular );
        }

        // ---- IBL (Karis 2014 split-sum 近似 + Fdez-Agüera 多重散乱補正) ----
        vec2  fab = mapray_env_brdf_approx( NdotV, roughness );
        vec3  FssEss = specular_color * fab.x + specular_f90 * fab.y;
        float Ess = fab.x + fab.y;
        float Ems = 1.0 - Ess;
        vec3  Favg = specular_color + ( specular_f90 - specular_color ) * MAPRAY_FRESNEL_HEMISPHERE_AVERAGE;
        vec3  Fms = FssEss * Favg / max( 1.0 - Ems * Favg, MODEL_EPSILON );
        vec3  multi_scatter = Fms * Ems;
        vec3  total_scatter = FssEss + multi_scatter;
        float max_scatter   = max( max( total_scatter.r, total_scatter.g ), total_scatter.b );

        // Diffuse IBL の cosine-weighted irradiance: 大気 ambient = π × Ψ_ms → Ψ_ms
        vec3 sky_ambient = mapray_atmosphere_ambient( frag_view_height_km, sun_zen );
        vec3 sky_radiance_mean = sky_ambient * MODEL_RECIPROCAL_PI * u_sun_illuminance;
        if ( u_use_envmap ) {
            sky_radiance_mean = model_sample_env_irradiance( N );
        }

        // ---- IBL specular の反射方向 R を計算 ---------------------------------
#ifdef HAS_ANISOTROPY
        // 異方性の映り込みは接線方向へ曲げた法線で近似する
        vec3  aniso_tangent = cross( aniso_B, V );
        vec3  aniso_normal  = cross( aniso_tangent, aniso_B );
        float aniso_bend    = 1.0 - aniso_strength * ( 1.0 - roughness );
        aniso_bend *= aniso_bend;
        aniso_bend *= aniso_bend;
        vec3 R = reflect( -V, normalize( mix( aniso_normal, N, aniso_bend ) ) );
#else
        vec3 R = reflect( -V, N );
#endif
        // cubemap の天頂は GOCS の Z 軸に固定で、モデル位置の local zenith には合わせない
#ifdef HAS_ANISOTROPY
        // 異方性は曲げた法線の反射のまま引く (Khronos glTF-Sample-Renderer と同じ。主方向の補正は等方の GGX から導いたもの)
        vec3 R_env = R;
#else
        vec3 R_env = model_specular_dominant_dir( R, N, roughness );
#endif
        vec3 sky_radiance_R = model_sample_specular_env( R_env, roughness, sky_radiance_mean );

#ifdef HAS_DIFFUSE_ROUGHNESS
        diffuse_ibl  = ( 1.0 - metallic ) * model_eon_albedo( eon_rho, eon ) * ( 1.0 - max_scatter ) * sky_radiance_mean;
#else
        diffuse_ibl  = diffuse_color * ( 1.0 - max_scatter ) * sky_radiance_mean;
#endif
#ifdef HAS_TRANSMISSION
        // 透過した背景が拡散項の代わりになる (仕様の mix( diffuse, specular_btdf × baseColor, transmission ))
        diffuse_ibl = mix( diffuse_ibl, transmitted * ( 1.0 - max_scatter ), transmission );
#endif
        specular_ibl = FssEss * sky_radiance_R
                     + multi_scatter * sky_radiance_mean;
        Lo_ambient = diffuse_ibl + specular_ibl;

#ifdef HAS_SHEEN
        // -------- KHR_materials_sheen: ファブリック光沢を base に加算 ----------
        // 流れ:
        //   1. sheen color/roughness をサンプル
        //   2. Charlie + Ashikhmin で direct/IBL の sheen lobe を計算
        //   3. base layer を sheen_albedo_scale で減衰し、sheen lobe を加算
        vec3  sheen_color = u_sheen_color_factor;
#ifdef HAS_SHEEN_COLOR_MAP
        vec4 sheen_tex = texture( u_sheen_color_texture, apply_uv_xform( PBR_UV( u_sheen_color_uv_set ), u_sheen_color_uv_xform ) );
        sheen_color *= sheen_tex.rgb;
#endif
        float sheen_rough = u_sheen_roughness_factor;
#ifdef HAS_SHEEN_ROUGHNESS_MAP
#ifdef SHEEN_ROUGHNESS_FROM_COLOR_MAP
        sheen_rough *= sheen_tex.a;
#else
        sheen_rough *= texture( u_sheen_roughness_texture,
                                apply_uv_xform( PBR_UV( u_sheen_roughness_uv_set ), u_sheen_roughness_uv_xform ) ).a;
#endif
#endif
        sheen_rough = clamp( sheen_rough, MAPRAY_ROUGHNESS_FLOOR, 1.0 );
        float sheen_alpha = sheen_rough * sheen_rough;

        // Direct sheen: D_Charlie × V_Ashikhmin × sheenColor × NdotL × T_sun
        float Ds = model_D_Charlie( sheen_alpha, NdotH );
        float Vs = model_V_Ashikhmin( NdotL, NdotV );
        vec3  sheen_direct = sheen_color * ( Ds * Vs ) * sun_irradiance;

        // IBL sheen: 簡易近似 - 半球平均輝度を sheen_color × albedo_scale で取り込み
        float sheen_E = model_sheen_albedo_scale( NdotV, sheen_rough );
        // PMREM cubemap がある場合は中間 roughness で sample、なければ ambient で代用
        vec3 sheen_env;
        if ( u_use_envmap ) {
            sheen_env = model_sample_envmap( N, sheen_rough );
        } else {
            sheen_env = sky_radiance_mean;
        }
        vec3 sheen_ibl = sheen_color * sheen_env * sheen_E;

        // Base 層の減衰: sheen が "覆う" 比率で減衰 (max(sheenColor) × albedo_scale 近似)
        float max_sheen_color = max( max( sheen_color.r, sheen_color.g ), sheen_color.b );
        float sheen_atten = 1.0 - max_sheen_color * sheen_E;
        Lo_direct  = Lo_direct  * sheen_atten + sheen_direct;
        Lo_ambient = Lo_ambient * sheen_atten + sheen_ibl;
#endif

#ifdef HAS_CLEARCOAT
        // -------- KHR_materials_clearcoat: 透明 dielectric 層を base の上に追加 --------
        // 流れ:
        //   1. clearcoat factor / roughness / normal をサンプル
        //   2. 自身の GGX BRDF (direct) + sky IBL (specular) を加算
        //   3. base 層には Fresnel(NccdotV) で減衰係数を掛ける (光が clearcoat に "取られる")
        float cc = u_clearcoat_factor;
#ifdef HAS_CLEARCOAT_MAP
        vec4 cc_tex = texture( u_clearcoat_texture, apply_uv_xform( PBR_UV( u_clearcoat_uv_set ), u_clearcoat_uv_xform ) );
        cc *= cc_tex.r;
#endif
        float cc_rough = u_clearcoat_roughness_factor;
#ifdef HAS_CLEARCOAT_ROUGHNESS_MAP
#ifdef CLEARCOAT_ROUGHNESS_FROM_CLEARCOAT_MAP
        cc_rough *= cc_tex.g;
#else
        cc_rough *= texture( u_clearcoat_roughness_texture,
                             apply_uv_xform( PBR_UV( u_clearcoat_roughness_uv_set ), u_clearcoat_roughness_uv_xform ) ).g;
#endif
#endif
        cc_rough = clamp( cc_rough, MAPRAY_ROUGHNESS_FLOOR, 1.0 );
        float cc_alpha = cc_rough * cc_rough;

        // clearcoat normal: geometric normal をベースに、clearcoatNormalTexture があれば perturb
        vec3 Ncc;
#ifdef HAS_NORMAL
        Ncc = model_facing_geometric_normal();
#else
        Ncc = normalize( v_gocs_position );
#endif
#ifdef HAS_CLEARCOAT_NORMAL_MAP
        vec2 cc_n_uv = apply_uv_xform( PBR_UV( u_clearcoat_normal_uv_set ), u_clearcoat_normal_uv_xform );
        vec3 cc_ntan = texture( u_clearcoat_normal_texture, cc_n_uv ).xyz * 2.0 - 1.0;
        cc_ntan.xy *= u_clearcoat_normal_scale;
#ifdef HAS_TANGENT
        mat3 cc_TBN = mat3( normalize( v_gocs_tangent ), normalize( v_gocs_bitangent ), Ncc );
#else
        cc_ntan.y *= -1.0;
        mat3 cc_TBN = model_derive_tbn( v_local_gocs, Ncc, cc_n_uv );
#endif
        Ncc = normalize( cc_TBN * cc_ntan );
#endif

        // clearcoat の F0/F90 は固定 ior=1.5 → 0.04 / 1.0 (spec)
        float NccdotL = clamp( dot( Ncc, L ), 0.0, 1.0 );
        float NccdotV = clamp( dot( Ncc, V ), 0.0, 1.0 );
        vec3  L_cc    = model_disc_light_dir( L, reflect( -V, Ncc ), u_sun_sin_radius );
        vec3  H_cc    = normalize( L_cc + V );
        float NccdotH = clamp( dot( Ncc, H_cc ), 0.0, 1.0 );
        float VccdotH = clamp( dot( V, H_cc ), 0.0, 1.0 );

        // Direct: GGX で reflectance を計算 (F0 = 0.04 / F90 = 1)
        vec3  F_cc_VH = mapray_F_schlick( vec3( MAPRAY_DIELECTRIC_F0 ), 1.0, VccdotH );
        float Vv_cc   = mapray_V_GGX( cc_alpha, clamp( dot( Ncc, L_cc ), 0.0, 1.0 ), NccdotV );
        float Dv_cc   = mapray_D_GGX( cc_alpha, NccdotH ) * model_disc_light_normalization( cc_alpha, u_sun_sin_radius );
        vec3  cc_direct_spec = cc * F_cc_VH * ( Vv_cc * Dv_cc ) * NccdotL * T_sun * sun_above * u_sun_illuminance * sun_vis;
        if ( u_moon_illuminance > 0.0 ) {
            // 月も太陽と同じく円盤の光源として受ける (本体の層の月の項と同じ扱い)
            float moon_zen  = clamp( dot( normalize( v_gocs_position ), u_moon_dir_gocs ), -1.0, 1.0 );
            vec3  Lm_cc     = model_disc_light_dir( u_moon_dir_gocs, reflect( -V, Ncc ), u_moon_sin_radius );
            vec3  Hm_cc     = normalize( Lm_cc + V );
            vec3  Fm_cc     = mapray_F_schlick( vec3( MAPRAY_DIELECTRIC_F0 ), 1.0, clamp( dot( V, Hm_cc ), 0.0, 1.0 ) );
            float VDm_cc    = mapray_V_GGX( cc_alpha, clamp( dot( Ncc, Lm_cc ), 0.0, 1.0 ), NccdotV )
                            * mapray_D_GGX( cc_alpha, clamp( dot( Ncc, Hm_cc ), 0.0, 1.0 ) )
                            * model_disc_light_normalization( cc_alpha, u_moon_sin_radius );
            cc_direct_spec += cc * Fm_cc * VDm_cc * clamp( dot( Ncc, u_moon_dir_gocs ), 0.0, 1.0 )
                            * mapray_atmosphere_moon_T_to_top( frag_view_height_km, moon_zen ) * mapray_above_horizon( moon_zen )
                            * u_moon_illuminance * MAPRAY_MOONLIGHT_TINT * moon_vis;
        }

        // Base 層の減衰: clearcoat が遮るので (1 - cc × Fresnel(NccdotV)) を掛ける
        vec3 F_cc_NV = mapray_F_schlick( vec3( MAPRAY_DIELECTRIC_F0 ), 1.0, NccdotV );
        vec3 cc_atten = vec3( 1.0 ) - cc * F_cc_NV;

        Lo_direct = Lo_direct * cc_atten + cc_direct_spec;

        // IBL clearcoat: sky を clearcoat reflection 方向で取って加算。base IBL も attenuate。
        vec3 cc_sky_R = model_sample_specular_env( model_specular_dominant_dir( reflect( -V, Ncc ), Ncc, cc_rough ), cc_rough, sky_radiance_mean );

        vec2 cc_fab    = mapray_env_brdf_approx( NccdotV, cc_rough );
        vec3 cc_FssEss = vec3( MAPRAY_DIELECTRIC_F0 ) * cc_fab.x + vec3( 1.0 ) * cc_fab.y;
        vec3 cc_ibl_specular = cc * cc_FssEss * cc_sky_R;

        Lo_ambient = Lo_ambient * cc_atten + cc_ibl_specular;
#endif
    }
#endif

    // 遮蔽は空の半球の可視率として環境光にだけ掛かる (直射の影は太陽と月の項に掛けてある)
    Lo_ambient *= occlusion;

    vec3 lit = Lo_direct + Lo_ambient + emissive;

    // PBR デバッグ可視化 — AP 合成より前に return して大気の干渉を排除
    if ( u_pbr_debug != 0 ) {
        // 1: Texture Coordinates 0 (uv → RG)
        if ( u_pbr_debug == 1 ) { frag_color = vec4( v_texcoord, 0.0, 1.0 ); return; }
        // 2: Normal Texture (タンジェント空間の生サンプル)
#ifdef HAS_NORMAL_MAP
        if ( u_pbr_debug == 2 ) { frag_color = vec4( texture( u_normal_texture, apply_uv_xform( PBR_UV( u_normal_uv_set ), u_normal_uv_xform ) ).xyz, 1.0 ); return; }
#else
        if ( u_pbr_debug == 2 ) { frag_color = vec4( 0.5, 0.5, 1.0, 1.0 ); return; }  // flat default
#endif
        // 3: Geometry Normal (normal map 適用前)
#ifdef HAS_NORMAL
        if ( u_pbr_debug == 3 ) { frag_color = vec4( mapray_geometric_normal() * 0.5 + 0.5, 1.0 ); return; }
#else
        if ( u_pbr_debug == 3 ) { frag_color = vec4( 0.5, 0.5, 1.0, 1.0 ); return; }
#endif
        // 4: Geometry Tangent
#ifdef HAS_TANGENT
        if ( u_pbr_debug == 4 ) { frag_color = vec4( normalize( v_gocs_tangent ) * 0.5 + 0.5, 1.0 ); return; }
#else
        // TANGENT 属性なし → dFdx ベースで派生したものを表示 (法線マップ計算と同じ手法)
        if ( u_pbr_debug == 4 ) {
#if defined( HAS_NORMAL ) && ( defined( HAS_NORMAL_MAP ) || defined( HAS_CLEARCOAT_NORMAL_MAP ) || defined( HAS_ANISOTROPY ) )
            mat3 _dbg_tbn = model_derive_tbn( v_local_gocs, mapray_geometric_normal(), v_texcoord );
            frag_color = vec4( _dbg_tbn[0] * 0.5 + 0.5, 1.0 );
#else
            frag_color = vec4( 0.0, 0.0, 0.0, 1.0 );
#endif
            return;
        }
#endif
        // 5: Geometry Bitangent
#ifdef HAS_TANGENT
        if ( u_pbr_debug == 5 ) { frag_color = vec4( normalize( v_gocs_bitangent ) * 0.5 + 0.5, 1.0 ); return; }
#else
        if ( u_pbr_debug == 5 ) {
#if defined( HAS_NORMAL ) && ( defined( HAS_NORMAL_MAP ) || defined( HAS_CLEARCOAT_NORMAL_MAP ) || defined( HAS_ANISOTROPY ) )
            mat3 _dbg_tbn = model_derive_tbn( v_local_gocs, mapray_geometric_normal(), v_texcoord );
            frag_color = vec4( _dbg_tbn[1] * 0.5 + 0.5, 1.0 );
#else
            frag_color = vec4( 0.0, 0.0, 0.0, 1.0 );
#endif
            return;
        }
#endif
        // 6: Shading Normal (final N after normal map)
        if ( u_pbr_debug == 6 ) { frag_color = vec4( N * 0.5 + 0.5, 1.0 ); return; }
        // 7: Alpha
        if ( u_pbr_debug == 7 ) { frag_color = vec4( vec3( base.a ), 1.0 ); return; }
        // 8: Occlusion
#ifdef HAS_OCCLUSION_MAP
        if ( u_pbr_debug == 8 ) { frag_color = vec4( vec3( occlusion_tex ), 1.0 ); return; }
#else
        if ( u_pbr_debug == 8 ) { frag_color = vec4( 1.0, 1.0, 1.0, 1.0 ); return; }
#endif
        // 9: Emissive
        if ( u_pbr_debug == 9 ) {
            vec3 e = u_emissive_factor;
#ifdef HAS_EMISSIVE_MAP
            e *= texture( u_emissive_texture, apply_uv_xform( PBR_UV( u_emissive_uv_set ), u_emissive_uv_xform ) ).rgb;
#endif
            frag_color = vec4( e, 1.0 ); return;
        }
        // 10: Base Color (linear)
        if ( u_pbr_debug == 10 ) { frag_color = vec4( base.rgb, 1.0 ); return; }
        // 11: Metallic
        if ( u_pbr_debug == 11 ) { frag_color = vec4( vec3( metallic ), 1.0 ); return; }
        // 12: Roughness
        if ( u_pbr_debug == 12 ) { frag_color = vec4( vec3( roughness ), 1.0 ); return; }
        // 13: Specular IBL
        if ( u_pbr_debug == 13 ) { frag_color = vec4( max( specular_ibl, 0.0 ), 1.0 ); return; }
        // 14: Diffuse IBL
        if ( u_pbr_debug == 14 ) { frag_color = vec4( max( diffuse_ibl, 0.0 ), 1.0 ); return; }
        // 15: Direct sun
        if ( u_pbr_debug == 15 ) { frag_color = vec4( max( Lo_direct, 0.0 ), 1.0 ); return; }
    }

#ifdef ATMOSPHERE_PHYSICAL
    // AP 合成は線形空間で。mapray_atmosphere_compose_AP は sRGB ベース color 入力前提で
    // 内部で pow(2.2) decode するので、linear 入力の model.frag では使えない。インライン展開。
    vec4 ap = mapray_atmosphere_sample_AP( v_gocs_position );
    vec3 inscatter = ap.rgb;
    float trans = clamp( ap.a, 0.0, 1.0 );
    lit = mix( lit, lit * trans + inscatter, u_aerial_lut_blend );
#endif

#ifdef HAS_PUNCTUAL
    // 局所光源に太陽向けの大気減光を掛けるのは二重減衰のため AP 合成の外側で加算する
    mapray_punctual_diffuse = diffuse_color;
    mapray_punctual_f0      = specular_color;
    mapray_punctual_f90     = specular_f90;
    mapray_punctual_alpha   = alpha;
#ifdef HAS_DIFFUSE_ROUGHNESS
    mapray_punctual_eon            = eon;
    mapray_punctual_eon_rho        = eon_rho;
    mapray_punctual_eon_dielectric = 1.0 - metallic;
#endif
#ifdef HAS_TRANSMISSION
    mapray_punctual_diffuse *= 1.0 - transmission;
#ifdef HAS_DIFFUSE_ROUGHNESS
    mapray_punctual_eon_dielectric *= 1.0 - transmission;
#endif
#endif
#ifdef HAS_ANISOTROPY
    mapray_punctual_aniso_T = u_gocs_to_view_rot * aniso_T;
    mapray_punctual_aniso_B = u_gocs_to_view_rot * aniso_B;
    mapray_punctual_aniso_strength = aniso_strength;
#endif
    lit += mapray_evaluate_punctual( u_gocs_to_view_rot * N,
                                     V_view,
                                     v_view_position );
#endif

    // LDR 直描画時は後段が無いため、空・水面と同じ露出 + tonemap をここで掛ける
    // (u_ldr_output / mapray_ldr_tonemap は common/ldr_output.glsl が提供)。
    if ( u_ldr_output ) {
        lit = mapray_ldr_tonemap( lit );
    }

    frag_color = MAPRAY_FINAL_COLOR( vec4( lit, base.a ) );
#endif  // UNLIT
}
