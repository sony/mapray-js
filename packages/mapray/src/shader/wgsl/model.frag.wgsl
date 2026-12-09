// glTF モデルの PBR フラグメントシェーダ。
// ModelPipeline は GLSL と同じマクロを使い、uniform とテクスチャをプリアンブルで宣言する。
// マテリアルフックの宣言は MaterialHook.fragmentShaderBlock が追加する。

#include "common/frag_coord.wgsl"
#ifdef SHADOW_STUB
// シャドウマップを使わないバリアントでは、光が遮られないものとして扱う。
fn csmSampleVisibility( viewPos : vec3<f32>, normal : vec3<f32> ) -> f32 { return 1.0; }
fn csmSampleVisibilityNoNormal( viewPos : vec3<f32> ) -> f32 { return 1.0; }
#else
#include "common/csm_shadow.wgsl"
#endif
#include "util_cubemap.wgsl"
#include "util_reflection.wgsl"
#include "common/ldr_output.wgsl"
#include "common/pbr_brdf.wgsl"
#include "common/atmosphere_ground.wgsl"
#ifdef HAS_PUNCTUAL
#include "common/punctual.wgsl"
#endif

#include "model_vertex.wgsl"


// 関数間で共有する入力の名前は model.frag と揃える。
var<private> v_texcoord : vec2<f32>;
#ifdef HAS_TEXCOORD_1
var<private> v_texcoord1 : vec2<f32>;
#endif
var<private> v_gocs_position : vec3<f32>;
var<private> v_view_position : vec3<f32>;  // ライトグリッド、CSM、MaterialInputs.position で使う視点座標。
#ifdef HAS_NORMAL
var<private> v_gocs_normal : vec3<f32>;
#endif
var<private> v_local_gocs : vec3<f32>;     // 接空間を求めるための、平行移動を除いた相対座標。
#ifdef HAS_TANGENT
var<private> v_gocs_tangent : vec3<f32>;
var<private> v_gocs_bitangent : vec3<f32>;
#endif
#ifdef VERTEX_COLOR
var<private> v_vertex_color : vec3<f32>;
#endif
#ifdef HAS_INSTANCING
var<private> v_instance_color : vec4<f32>;
#endif
#ifdef HAS_MATERIAL_HOOK
#ifdef HAS_INSTANCING
#ifdef HAS_INSTANCE_SLOT0
var<private> v_instance_slot0 : vec4<f32>;
#endif
#ifdef HAS_INSTANCE_SLOT1
var<private> v_instance_slot1 : vec4<f32>;
#endif
#endif
#ifdef MAPRAY_HOOK_CUSTOM0
var<private> v_hook_custom0 : vec4<f32>;
#endif
#ifdef MAPRAY_HOOK_CUSTOM1
var<private> v_hook_custom1 : vec4<f32>;
#endif
// マテリアルフックに渡す LOD。インスタンス描画以外では u_draw の値を使う。
#if defined( MAPRAY_HOOK_READS_LOD ) && defined( HAS_INSTANCING )
var<private> v_instance_lod : vec3<f32>;
#endif
#endif
var<private> gl_FrontFacing : bool;
// `@builtin(position)` (原点が左上)。GL の向きが要る所は mapray_gl_frag_coord を通す
var<private> mapray_frag_position : vec4<f32>;


#ifdef HAS_NORMAL
// 幾何法線。NORMAL の無い三角形は仕様どおり面の法線 (位置の微分の外積。見えている側を向く)
fn mapray_geometric_normal() -> vec3<f32>
{
#ifdef FLAT_NORMAL
    // dpdy は下向きのフレームバッファ座標で微分するので、上向きのウィンドウ座標で微分する GL の dFdy は -dpdy
    return normalize( cross( dpdx( v_local_gocs ), -dpdy( v_local_gocs ) ) );
#else
    return normalize( v_gocs_normal );
#endif
}

// 両面マテリアルの裏面では法線を視点側へ反転する。画面微分で求めた面法線は、最初から視点側を向く。
fn model_facing_geometric_normal() -> vec3<f32>
{
    var n = mapray_geometric_normal();
#if defined( DOUBLE_SIDED ) && !defined( FLAT_NORMAL )
    if ( !gl_FrontFacing ) { n = -n; }
#endif
    return n;
}
#endif


// glTF KHR per-texture texCoord (0 / 1) を選択するマクロ。
// HAS_TEXCOORD_1 が未定義の場合は常に v_texcoord (uv0) を返す。
#ifdef HAS_TEXCOORD_1
#define PBR_UV(set_idx) select( v_texcoord, v_texcoord1, (set_idx) == 1 )
#else
#define PBR_UV(set_idx) v_texcoord
#endif

// KHR_texture_transform: per-texture mat3 (offset/rotation/scale 合成) を uv に適用。
fn apply_uv_xform( uv : vec2<f32>, m : mat3x3<f32> ) -> vec2<f32>
{
    let r = m * vec3<f32>( uv, 1.0 );
    return r.xy;
}


// PBR デバッグ可視化の番号は model.frag の u_pbr_debug の表と同じ (0 = 通常)

const MODEL_RECIPROCAL_PI : f32 = 1.0 / MAPRAY_PI;
const MODEL_EPSILON       : f32 = 1e-6;


// ---------------- PBR BRDF (Cook-Torrance / GGX) ----------------------------

// 線形 → sRGB の正確な符号化。テクセルは GPU が正確な sRGB でデコードするので、表示色の経路はこの逆関数で元の値へ戻す
fn model_linear_to_srgb( c : vec3<f32> ) -> vec3<f32>
{
    let low  = c * 12.92;
    let high = 1.055 * pow( c, vec3<f32>( 1.0 / 2.4 ) ) - 0.055;
    return mix( low, high, step( vec3<f32>( 0.0031308 ), c ) );
}


// D_GGX / V_GGX / Fresnel / split-sum の近似は common/pbr_brdf.wgsl (3D Tiles と共有)


#ifdef HAS_ANISOTROPY
// 異方性 GGX の V·D (Burley 2012 の D、Heitz 2014 の相関 V。Khronos Sample Renderer と同じ式)。接線方向の粗さだけが強さで増える
fn model_aniso_vd( alpha : f32, strength : f32, N : vec3<f32>, V : vec3<f32>, L : vec3<f32>, H : vec3<f32>,
                   T : vec3<f32>, B : vec3<f32> ) -> f32
{
    let at = mix( alpha, 1.0, strength * strength );
    let ab = clamp( alpha, MAPRAY_ANISOTROPY_ALPHA_MIN, 1.0 );
    let NdotL = clamp( dot( N, L ), 0.0, 1.0 );
    let NdotH = clamp( dot( N, H ), MAPRAY_ANISOTROPY_ALPHA_MIN, 1.0 );
    let NdotV = clamp( dot( N, V ), 0.0, 1.0 );
    let a2 = at * ab;
    let f  = vec3<f32>( ab * dot( T, H ), at * dot( B, H ), a2 * NdotH );
    let w2 = a2 / dot( f, f );
    let D  = a2 * w2 * w2 * MODEL_RECIPROCAL_PI;
    let GGXV = NdotL * length( vec3<f32>( at * dot( T, V ), ab * dot( B, V ), NdotV ) );
    let GGXL = NdotV * length( vec3<f32>( at * dot( T, L ), ab * dot( B, L ), NdotL ) );
    let Vis = clamp( 0.5 / max( GGXV + GGXL, MODEL_EPSILON ), 0.0, 1.0 );
    return Vis * D;
}

// model_disc_light_normalization の異方性のバリアント。D の正規化 1/(π αt αb) の比 (Karis 2013 の線光源と同じ扱い)
fn model_disc_light_normalization_aniso( alpha : f32, strength : f32, sin_radius : f32 ) -> f32
{
    let at = mix( alpha, 1.0, strength * strength );
    let ab = clamp( alpha, MAPRAY_ANISOTROPY_ALPHA_MIN, 1.0 );
    let w  = sin_radius / MAPRAY_SPHERE_LIGHT_ALPHA_DIVISOR;
    return ( at * ab ) / ( min( at + w, 1.0 ) * min( ab + w, 1.0 ) );
}
#endif


// 太陽と月は円盤の光源。鏡面は反射方向にいちばん近い円盤上の点から来るとみなす (Karis 2013 式 11)。
// 無限遠にあるので、円盤の半径は視半径の sin になる
fn model_disc_light_dir( L : vec3<f32>, R : vec3<f32>, sin_radius : f32 ) -> vec3<f32>
{
    let to_ray = dot( L, R ) * R - L;
    let d      = length( to_ray );
    return normalize( select( L + to_ray, L + to_ray * ( sin_radius / d ), d > sin_radius ) );
}

// 円盤上の点へ動かして増えた光を戻す係数 (α/α')² (Karis 2013 式 10・14)
fn model_disc_light_normalization( alpha : f32, sin_radius : f32 ) -> f32
{
    let r = alpha / min( alpha + sin_radius / MAPRAY_SPHERE_LIGHT_ALPHA_DIVISOR, 1.0 );
    return r * r;
}


#ifdef HAS_TRANSMISSION
// GL の uv (原点が左下) で不透明シーンのコピーを読む位置。コピーは WebGPU の描画先をそのままコピーしたもので、行 0 が画面の上
fn model_snapshot_uv( uv : vec2<f32> ) -> vec2<f32>
{
    return vec2<f32>( uv.x, 1.0 - uv.y );
}
#endif


#ifdef HAS_VOLUME
// 屈折光がマテリアルを抜ける位置を画面に投影する。出口が視点の後ろにある場合はフォールバックする。
fn model_volume_exit_uv( ray_gocs : vec3<f32>, fallback_uv : vec2<f32> ) -> vec2<f32>
{
    let exit_view = v_view_position + transpose( u_view.u_view_to_gocs_rot ) * ray_gocs;
    let exit_clip = u_view.u_view_to_clip * vec4<f32>( exit_view, 1.0 );
    return select( fallback_uv, clamp( exit_clip.xy / exit_clip.w * 0.5 + 0.5, vec2<f32>( 0.0 ), vec2<f32>( 1.0 ) ),
                   exit_clip.w > 0.0 );
}
#endif


#ifdef HAS_DIFFUSE_ROUGHNESS
// EON (Portsmouth et al. 2025, JCGT 14-1): エネルギー保存する Oren-Nayar。粗さ 0 で Lambert に一致する。
// 仕様どおり誘電体の baseColor に掛け、金属との混合 (1 - metallic) は後から掛ける (rho² の項があり順序で結果が変わる)
const MODEL_EON_EPSILON : f32 = 1e-7;

// 粗さと NdotV だけで決まるため、ピクセルごとに一度求めて全光源で共有する。
struct ModelEonTerms {
    rough  : f32,
    A      : f32,
    avg    : f32,
    aV     : f32,
    rho_ms : vec3<f32>,
};

fn model_eon_dir_albedo( mu : f32, rough : f32, A : f32 ) -> f32
{
    let m = 1.0 - mu;
    let g = m * ( 0.0571085289 + m * ( 0.491881867 + m * ( -0.332181442 + m * 0.0714429953 ) ) );
    return A * ( 1.0 + rough * g );
}

fn model_eon_prepare( rho : vec3<f32>, rough : f32, NdotV : f32 ) -> ModelEonTerms
{
    var t : ModelEonTerms;
    t.rough  = rough;
    t.A      = 1.0 / ( 1.0 + ( 0.5 - 2.0 * MODEL_RECIPROCAL_PI / 3.0 ) * rough );
    t.avg    = t.A * ( 1.0 + ( 2.0 / 3.0 - 28.0 * MODEL_RECIPROCAL_PI / 15.0 ) * rough );
    t.aV     = model_eon_dir_albedo( NdotV, rough, t.A );
    t.rho_ms = rho * rho * t.avg / max( vec3<f32>( MODEL_EON_EPSILON ), vec3<f32>( 1.0 ) - rho * ( 1.0 - t.avg ) );
    return t;
}

fn model_eon_brdf( rho : vec3<f32>, t : ModelEonTerms, NdotL : f32, NdotV : f32, LdotV : f32 ) -> vec3<f32>
{
    let s  = LdotV - NdotL * NdotV;
    let st = select( s, s / max( max( NdotL, NdotV ), MODEL_EON_EPSILON ), s > 0.0 );
    let single = rho * MODEL_RECIPROCAL_PI * t.A * ( 1.0 + t.rough * st );
    let aL     = model_eon_dir_albedo( NdotL, t.rough, t.A );
    let multi  = t.rho_ms * MODEL_RECIPROCAL_PI * max( MODEL_EON_EPSILON, 1.0 - t.aV ) * max( MODEL_EON_EPSILON, 1.0 - aL )
               / max( MODEL_EON_EPSILON, 1.0 - t.avg );
    return single + multi;
}

// 半球全体から照らされたときの反射率 (IBL の拡散項に使う)
fn model_eon_albedo( rho : vec3<f32>, t : ModelEonTerms ) -> vec3<f32>
{
    return rho * t.aV + t.rho_ms * ( 1.0 - t.aV );
}
#endif


#ifdef HAS_PUNCTUAL
// ライトグリッド (common/punctual.wgsl) が呼ぶ表面 BRDF。マテリアルの値は main が設定する
var<private> mapray_punctual_diffuse : vec3<f32>;
var<private> mapray_punctual_f0 : vec3<f32>;
var<private> mapray_punctual_f90 : f32;
var<private> mapray_punctual_alpha : f32;
#ifdef HAS_DIFFUSE_ROUGHNESS
var<private> mapray_punctual_eon : ModelEonTerms;
var<private> mapray_punctual_eon_rho : vec3<f32>;
var<private> mapray_punctual_eon_dielectric : f32;
#endif
#ifdef HAS_ANISOTROPY
var<private> mapray_punctual_aniso_T : vec3<f32>;
var<private> mapray_punctual_aniso_B : vec3<f32>;
var<private> mapray_punctual_aniso_strength : f32;
#endif

fn mapray_punctual_brdf( N : vec3<f32>, V : vec3<f32>, L : vec3<f32> ) -> vec3<f32>
{
    let NdotL = clamp( dot( N, L ), 0.0, 1.0 );
    if ( NdotL <= 0.0 ) { return vec3<f32>( 0.0 ); }
    let H = normalize( L + V );
    let NdotV = clamp( dot( N, V ), 0.0, 1.0 );
    let NdotH = clamp( dot( N, H ), 0.0, 1.0 );
    let VdotH = clamp( dot( V, H ), 0.0, 1.0 );

    let F = mapray_F_schlick( mapray_punctual_f0, mapray_punctual_f90, VdotH );
#ifdef HAS_ANISOTROPY
    let specular_term = F * model_aniso_vd( mapray_punctual_alpha, mapray_punctual_aniso_strength, N, V, L, H, mapray_punctual_aniso_T, mapray_punctual_aniso_B );
#else
    let specular_term = F * ( mapray_V_GGX( mapray_punctual_alpha, NdotL, NdotV ) * mapray_D_GGX( mapray_punctual_alpha, NdotH ) );
#endif
#ifdef HAS_DIFFUSE_ROUGHNESS
    let diffuse_term  = ( vec3<f32>( 1.0 ) - F ) * mapray_punctual_eon_dielectric
                      * model_eon_brdf( mapray_punctual_eon_rho, mapray_punctual_eon, NdotL, NdotV, dot( L, V ) );
#else
    let diffuse_term  = ( vec3<f32>( 1.0 ) - F ) * mapray_punctual_diffuse * MODEL_RECIPROCAL_PI;
#endif
    return NdotL * ( diffuse_term + specular_term );
}
#endif


// ---------------- KHR_materials_iridescence helpers --------------------------
// Portions derived from Khronos glTF Sample Renderer iridescence.glsl.
// See third_party/LICENSES.md for the Apache-2.0 license notice.

#ifdef HAS_IRIDESCENCE
fn ir_sq( x : f32 ) -> f32 { return x * x; }

fn ir_fresnel_to_ior( f0 : vec3<f32> ) -> vec3<f32>
{
    let sqrt_f0 = sqrt( clamp( f0, vec3<f32>( 0.0 ), vec3<f32>( 0.9999 ) ) );
    return ( vec3<f32>( 1.0 ) + sqrt_f0 ) / max( vec3<f32>( 1.0 ) - sqrt_f0, vec3<f32>( 1e-3 ) );
}

fn ir_ior_to_fresnel( transmitted_ior : vec3<f32>, incident_ior : f32 ) -> vec3<f32>
{
    let a = ( transmitted_ior - vec3<f32>( incident_ior ) ) / ( transmitted_ior + vec3<f32>( incident_ior ) );
    return a * a;
}

fn ir_ior_to_fresnel_scalar( transmitted_ior : f32, incident_ior : f32 ) -> f32
{
    let a = ( transmitted_ior - incident_ior ) / ( transmitted_ior + incident_ior );
    return a * a;
}

fn ir_F_Schlick( f0 : vec3<f32>, cos_theta : f32 ) -> vec3<f32>
{
    let p = 1.0 - cos_theta;
    var p5 = p * p; p5 *= p5 * p;
    return f0 + ( vec3<f32>( 1.0 ) - f0 ) * p5;
}

fn ir_eval_sensitivity( OPD : f32, shift : vec3<f32> ) -> vec3<f32>
{
    // 光路差に対する XYZ 感度をフーリエ空間で評価する。
    let phase = 2.0 * MAPRAY_PI * OPD * 1.0e-9;
    let val = MAPRAY_IRIDESCENCE_SENSITIVITY_VAL;
    let pos = MAPRAY_IRIDESCENCE_SENSITIVITY_POS;
    let var_ = MAPRAY_IRIDESCENCE_SENSITIVITY_VAR;
    let x2  = MAPRAY_IRIDESCENCE_SENSITIVITY_X2;   // (振幅, 分散, 中心周波数)

    var xyz = val * sqrt( 2.0 * MAPRAY_PI * var_ ) * cos( pos * phase + shift ) * exp( -ir_sq( phase ) * var_ );
    xyz.x += x2.x * sqrt( 2.0 * MAPRAY_PI * x2.y ) * cos( x2.z * phase + shift.x ) * exp( -x2.y * ir_sq( phase ) );
    xyz /= MAPRAY_IRIDESCENCE_XYZ_NORM;

    return MAPRAY_XYZ_TO_REC709 * xyz;
}

fn ir_eval_iridescence( outside_ior : f32, eta2 : f32, cos_theta1 : f32, thin_film_thickness : f32, base_F0 : vec3<f32> ) -> vec3<f32>
{
    // 厚みがゼロに近いときは、結果が連続になるよう外側の媒質の屈折率へ近づける。
    let iridescence_ior = mix( outside_ior, eta2, smoothstep( 0.0, MAPRAY_IRIDESCENCE_THICKNESS_RAMP, thin_film_thickness ) );

    // スネルの法則で薄膜内の屈折角を求める。
    let sin_theta2_sq = ir_sq( outside_ior / iridescence_ior ) * ( 1.0 - ir_sq( cos_theta1 ) );
    let cos_theta2_sq = 1.0 - sin_theta2_sq;
    if ( cos_theta2_sq < 0.0 ) {
        return vec3<f32>( 1.0 ); // 全反射。
    }
    let cos_theta2 = sqrt( cos_theta2_sq );

    // 空気と薄膜の境界。
    let R0   = ir_ior_to_fresnel_scalar( iridescence_ior, outside_ior );
    let R12  = R0 + ( 1.0 - R0 ) * pow( 1.0 - cos_theta1, MAPRAY_SCHLICK_EXPONENT );
    let T121 = 1.0 - R12;
    let phi12 = select( 0.0, MAPRAY_PI, iridescence_ior < outside_ior );
    let phi21 = MAPRAY_PI - phi12;

    // 薄膜と基材の境界。
    let base_ior = ir_fresnel_to_ior( clamp( base_F0, vec3<f32>( 0.0 ), vec3<f32>( 0.9999 ) ) );
    let R1  = ir_ior_to_fresnel( base_ior, iridescence_ior );
    let R23 = ir_F_Schlick( R1, cos_theta2 );
    var phi23 = vec3<f32>( 0.0 );
    if ( base_ior.x < iridescence_ior ) { phi23.x = MAPRAY_PI; }
    if ( base_ior.y < iridescence_ior ) { phi23.y = MAPRAY_PI; }
    if ( base_ior.z < iridescence_ior ) { phi23.z = MAPRAY_PI; }

    // 光路差と位相差。
    let OPD = 2.0 * iridescence_ior * thin_film_thickness * cos_theta2;
    let phi = vec3<f32>( phi21 ) + phi23;

    let R123 = clamp( vec3<f32>( R12 ) * R23, vec3<f32>( 1e-5 ), vec3<f32>( 0.9999 ) );
    let r123 = sqrt( R123 );
    let Rs   = ir_sq( T121 ) * R23 / ( vec3<f32>( 1.0 ) - R123 );

    // m = 0 は直流成分。
    var I = vec3<f32>( R12 ) + Rs;

    // 参照実装と同じく、干渉の最初の 2 次までを使う。
    var Cm = Rs - vec3<f32>( T121 );
    Cm *= r123;
    I += Cm * 2.0 * ir_eval_sensitivity( 1.0 * OPD, 1.0 * phi );
    Cm *= r123;
    I += Cm * 2.0 * ir_eval_sensitivity( 2.0 * OPD, 2.0 * phi );

    return max( I, vec3<f32>( 0.0 ) );
}
#endif


// ---------------- Sheen BRDF (Charlie distribution / Ashikhmin visibility) ---
// Estevez & Kulla 2017 / glTF Khronos spec 準拠の Charlie 分布。Fresnel を持たず、sheenColorFactor がそのまま反射率係数

fn model_D_Charlie( alpha : f32, NdotH : f32 ) -> f32
{
    let inv_alpha = 1.0 / max( alpha, MODEL_EPSILON );
    let sin2 = max( 1.0 - NdotH * NdotH, 0.0 );
    return ( 2.0 + inv_alpha ) * pow( sin2, inv_alpha * 0.5 ) / ( 2.0 * MAPRAY_PI );
}

fn model_V_Ashikhmin( NdotL : f32, NdotV : f32 ) -> f32
{
    return 1.0 / max( 4.0 * ( NdotL + NdotV - NdotL * NdotV ), MODEL_EPSILON );
}

// Sheen albedo scaling (IBL の Charlie 振幅をエネルギー保存的に減衰)。
// 本来 LUT 必要だが解析近似で代用 (Filament/threejs 系)。
fn model_sheen_albedo_scale( NdotV : f32, sheen_rough : f32 ) -> f32
{
    // 滑らかなとき (rough≈0) はエッジに強く出るが正面では弱い。粗いとき (rough≈1) はほぼ均一に出る。
    let r = clamp( sheen_rough, 0.0, 1.0 );
    let a = clamp( NdotV, 0.0, 1.0 );
    return pow( 1.0 - a, mix( MAPRAY_SHEEN_ALBEDO_EXPONENT_SMOOTH, MAPRAY_SHEEN_ALBEDO_EXPONENT_ROUGH, r ) );
}


// ---------------- PMREM cubemap sample (HDR IBL) -----------------------------
// 粗さ → レベル番号は折れ点 MODEL_CUBE_R*/M* (ModelPipeline が前処理の定義で入れる) の区分線形。隣り合う 2 レベルを線形補間して読む

fn model_roughness_to_mip( r : f32 ) -> f32
{
    if ( r >= MODEL_CUBE_R1 ) { return ( MODEL_CUBE_R0 - r ) * ( MODEL_CUBE_M1 - MODEL_CUBE_M0 ) / ( MODEL_CUBE_R0 - MODEL_CUBE_R1 ) + MODEL_CUBE_M0; }
    if ( r >= MODEL_CUBE_R4 ) { return ( MODEL_CUBE_R1 - r ) * ( MODEL_CUBE_M4 - MODEL_CUBE_M1 ) / ( MODEL_CUBE_R1 - MODEL_CUBE_R4 ) + MODEL_CUBE_M1; }
    if ( r >= MODEL_CUBE_R5 ) { return ( MODEL_CUBE_R4 - r ) * ( MODEL_CUBE_M5 - MODEL_CUBE_M4 ) / ( MODEL_CUBE_R4 - MODEL_CUBE_R5 ) + MODEL_CUBE_M4; }
    if ( r >= MODEL_CUBE_R6 ) { return ( MODEL_CUBE_R5 - r ) * ( MODEL_CUBE_M6 - MODEL_CUBE_M5 ) / ( MODEL_CUBE_R5 - MODEL_CUBE_R6 ) + MODEL_CUBE_M5; }
    return -2.0 * log2( MAPRAY_PMREM_MIP_LOG_SCALE * r );
}

// GOCS の方向をモデル位置の local frame (Y = zenith、X = right、Z = forward) へ移す。HDR cubemap は Y-up でベイクされているので
// local zenith を cubemap の「上」に合わせる。forward は GOCS Y 軸を水平面に射影した安定な基準
fn model_rotate_gocs_to_local_y_up( dir_gocs : vec3<f32>, zenith_gocs : vec3<f32> ) -> vec3<f32>
{
    // 極 (北極 / 南極) で reference 軸が degenerate にならないよう切り替える
    var ref_ = vec3<f32>( 0.0, 1.0, 0.0 );  // GOCS Y 軸を horizontal reference に
    if ( abs( dot( ref_, zenith_gocs ) ) > MAPRAY_POLE_REFERENCE_SWITCH_COS ) {
        ref_ = vec3<f32>( 1.0, 0.0, 0.0 );
    }
    let right   = normalize( cross( zenith_gocs, ref_ ) );
    let forward = cross( right, zenith_gocs );
    return vec3<f32>( dot( dir_gocs, right ),
                      dot( dir_gocs, zenith_gocs ),
                      dot( dir_gocs, forward ) );
}

// 拡散の環境光 E/π を、PMREM が atlas の空きにベイクした緯度経度の表からサンプリングする (表は local Y-up 系)
fn model_sample_env_irradiance( dir : vec3<f32> ) -> vec3<f32>
{
    let d   = model_rotate_gocs_to_local_y_up( dir, normalize( v_gocs_position ) );
    let uv  = vec2<f32>( atan2( d.z, d.x ) / ( 2.0 * MAPRAY_PI ) + 0.5, acos( clamp( d.y, -1.0, 1.0 ) ) / MAPRAY_PI );
    let px  = ENV_IRRADIANCE_ORIGIN + uv * ENV_IRRADIANCE_SIZE;
    return textureSample( u_env_cubemap, u_env_cubemap_sampler, px * vec2<f32>( CUBEUV_TEXEL_WIDTH, CUBEUV_TEXEL_HEIGHT ) ).rgb;
}


fn model_sample_envmap( dir : vec3<f32>, roughness : f32 ) -> vec3<f32>
{
    // dir は GOCS 系 → モデル local frame (Y-up) に回転して cubemap をサンプリングする
    let zenith = normalize( v_gocs_position );
    let dir_local = model_rotate_gocs_to_local_y_up( dir, zenith );

    let mip = clamp( model_roughness_to_mip( roughness ), MODEL_CUBE_M0, CUBEUV_MAX_MIP );
    let mipF = fract( mip );
    let mipInt = floor( mip );

    let uv0 = bilinearCubeUV( dir_local, mipInt );
    let c0  = textureSample( u_env_cubemap, u_env_cubemap_sampler, uv0 ).rgb;
    // ピクセルごとの分岐の後では textureSample を呼べないので、次のレベルも分岐の前にサンプリングする
    let uv1 = bilinearCubeUV( dir_local, mipInt + 1.0 );
    let c1  = textureSample( u_env_cubemap, u_env_cubemap_sampler, uv1 ).rgb;
    if ( mipF == 0.0 ) { return c0; }

    return mix( c0, c1, mipF );
}


#ifdef ATMOSPHERE_PHYSICAL
const MODEL_SKYVIEW_FOOTPRINT_SAMPLES = 8;   // 4 方向 × 2 タップ

// SkyView LUT (Hillaire 2020 Section 5.3) を方向ベクトルでサンプル。
// 同期 UV パラメタ化は atmosphere.frag と完全一致 (LUT 生成と同じカメラ basis 前提)。
fn model_sample_sky_view( world_dir : vec3<f32> ) -> vec3<f32>
{
    // 地平線より下は LUT の地面側の半分をサンプリングする (下の値は呼び出し側で地面の照り返しへフェードする)
    let uv = mapray_atmosphere_sky_view_uv( normalize( world_dir ), u_sky_view.u_sky_view_zenith, u_sky_view.u_sky_view_right,
                                            u_sky_view.u_sky_view_forward, u_sky_view.u_sky_view_height_km, false );

    // LUT に mip が無く、v は地平線付近で導関数が発散するので bilinear の 2 テクセルでは
    // 飛びを埋められない。ピクセルの footprint に 4 点置いて平均し、prefilter を代替する。
    let lut_texel = 1.0 / vec2<f32>( textureDimensions( u_sky_view_lut, 0 ) );
    // 方位角が ±π を跨ぐピクセルでは dFdx( u ) が LUT 全幅まで跳ねるのでテクセル数で頭を押さえる
    let fp_limit = lut_texel * MAPRAY_SKYVIEW_FOOTPRINT_TEXEL_LIMIT;
    let duv_dx = clamp( dpdx( uv ), -fp_limit, fp_limit );
    let duv_dy = clamp( -dpdy( uv ), -fp_limit, fp_limit );

    var sum = vec3<f32>( 0.0 );
    for ( var i = 0; i < 4; i++ ) {
        let sign_xy = vec2<f32>( select( 1.0, -1.0, i == 0 || i == 3 ),
                                 select( 1.0, -1.0, i == 0 || i == 1 ) );
        let step_uv = sign_xy.x * duv_dx + sign_xy.y * duv_dy;
        sum += textureSample( u_sky_view_lut, u_sky_view_lut_sampler, uv + MAPRAY_SKYVIEW_FOOTPRINT_TAPS.x * step_uv ).rgb;
        sum += textureSample( u_sky_view_lut, u_sky_view_lut_sampler, uv + MAPRAY_SKYVIEW_FOOTPRINT_TAPS.y * step_uv ).rgb;
    }
    var sky = sum / f32( MODEL_SKYVIEW_FOOTPRINT_SAMPLES );
#ifdef HAS_MOON_SKY_VIEW
    // 月光の散乱は 1 点だけサンプリングする (footprint の平均は太陽の LUT だけ。空の描画と同じく tint は消費側で掛ける)
    if ( u_sky_view.u_moon_sky_view_active != 0u ) {
        sky += textureSample( u_moon_sky_view_lut, u_moon_sky_view_lut_sampler, uv ).rgb * MAPRAY_MOONLIGHT_TINT;
    }
#endif
    return sky;
}


// 地平線より下を向く反射が見る地面の輝度。地表のシェーダと同じ照明 (太陽・空・月と ground_exposure) を、
// 多重散乱 LUT と同じアルベドの水平なランバート面に当てる。地面の点は遠いが、太陽の高さはこの断片のものを使う
fn model_ground_bounce_radiance() -> vec3<f32>
{
    return mapray_atmosphere_physical_light( vec3<f32>( MAPRAY_GROUND_ALBEDO ), normalize( v_gocs_position ), v_gocs_position );
}


// 地平線を跨ぐ反射方向の切り替え。幅を画面空間の勾配から決めて遷移を数ピクセルに保つ
// (固定幅では曲面上で 1 ピクセルに潰れ、LUT の prefilter が無いぶんが点描として残る)。
fn model_horizon_fade( cos_zenith : f32 ) -> f32
{
    let w = max( MAPRAY_HORIZON_REFLECTION_FADE_MIN, MAPRAY_HORIZON_REFLECTION_FADE_GRADIENT_SCALE * fwidth( cos_zenith ) );
    return smoothstep( -w, w, cos_zenith );
}


#endif


// 反射方向をローブの主方向へ寄せる。V = N で前処理したローブをサンプリングするときの補正
// (Lagarde & de Rousiers 2014 "Moving Frostbite to PBR" Listing 22、α は GGX の α)
fn model_specular_dominant_dir( R : vec3<f32>, N : vec3<f32>, roughness : f32 ) -> vec3<f32>
{
    let alpha      = roughness * roughness;
    let smoothness = clamp( 1.0 - alpha, 0.0, 1.0 );
    return normalize( mix( N, R, smoothness * ( sqrt( smoothness ) + alpha ) ) );
}


// 鏡面の映り込みを向き R_blurred で envmap → SkyView LUT (地平線より下は地面の照り返し) → 平均の順にサンプリングする
fn model_sample_specular_env( R_blurred : vec3<f32>, roughness : f32, mean_radiance : vec3<f32> ) -> vec3<f32>
{
    if ( u_view.u_use_envmap != 0u ) {
        return model_sample_envmap( R_blurred, roughness );
    }
#ifdef ATMOSPHERE_PHYSICAL
    if ( u_sky_view.u_sky_view_active != 0u ) {
        let horizon_fade = model_horizon_fade( dot( R_blurred, u_sky_view.u_sky_view_zenith ) );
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
fn model_derive_tbn( world_pos : vec3<f32>, surf_normal : vec3<f32>, uv : vec2<f32> ) -> mat3x3<f32>
{
    let q0  = dpdx( world_pos );
    let q1  = -dpdy( world_pos );
    let st0 = dpdx( uv );
    let st1 = -dpdy( uv );

    let q1perp = cross( q1, surf_normal );
    let q0perp = cross( surf_normal, q0 );

    let T = q1perp * st0.x + q0perp * st1.x;
    let B = q1perp * st0.y + q0perp * st1.y;

    let det   = max( dot( T, T ), dot( B, B ) );
    let scale = select( inverseSqrt( det ), 0.0, det == 0.0 );
    return mat3x3<f32>( T * scale, B * scale, surf_normal );
}
#endif


// 大気ライティングが無いときの陰影 (B3D・3D Tiles の表示色と同じ)。視点 +Z の固定光と環境光を sRGB の色に掛け、影は固定光の項、
// AO は全体に掛ける。additive は陰影を受けないシーン単位の加算項 (自己発光と局所光源)
fn model_offlike_color( base_linear : vec3<f32>, N_view : vec3<f32>, shadow_vis : f32, occlusion : f32, additive : vec3<f32> ) -> vec3<f32>
{
    let base_srgb = model_linear_to_srgb( base_linear );
    let dlit = mapray_fixed_shading( N_view.z, shadow_vis ) * occlusion;
    if ( u_ldr.u_ldr_output != 0u ) {
        return base_srgb * dlit + mapray_ldr_tonemap( additive );
    }
    return mapray_display_to_scene( base_srgb * dlit, base_linear * dlit, u_ldr.u_inv_ldr_exposure ) + additive;
}


#ifdef HAS_MATERIAL_HOOK_FINAL
// materialFinal に書き込む直前の色を渡し、書き換えた色を返す (MaterialHook の「fragment: materialFinal」)
fn mapray_hook_final( color : vec4<f32> ) -> vec4<f32>
{
    var f : FinalInputs;
    f.color = color.rgb;
    f.alpha = color.a;
    f.position = v_view_position;
    MAPRAY_HOOK_FILL_FINAL_INPUTS( f );
    materialFinal( &f );
    return vec4<f32>( f.color, f.alpha );
}
#define MAPRAY_FINAL_COLOR( color ) mapray_hook_final( color )
#else
#define MAPRAY_FINAL_COLOR( color ) ( color )
#endif


@fragment
fn main( in : ModelVertex, @builtin(front_facing) front_facing : bool ) -> @location(0) vec4<f32>
{
    v_texcoord = in.v_texcoord;
#ifdef HAS_TEXCOORD_1
    v_texcoord1 = in.v_texcoord1;
#endif
    v_gocs_position = in.v_gocs_position;
    v_view_position = in.v_view_position;
#ifdef HAS_NORMAL
    v_gocs_normal = in.v_gocs_normal;
#endif
    v_local_gocs = in.v_local_gocs;
#ifdef HAS_TANGENT
    v_gocs_tangent = in.v_gocs_tangent;
    v_gocs_bitangent = in.v_gocs_bitangent;
#endif
#ifdef VERTEX_COLOR
    v_vertex_color = in.v_vertex_color;
#endif
#ifdef HAS_INSTANCING
    v_instance_color = in.v_instance_color;
#endif
#ifdef HAS_MATERIAL_HOOK
#ifdef HAS_INSTANCING
#ifdef HAS_INSTANCE_SLOT0
    v_instance_slot0 = in.v_instance_slot0;
#endif
#ifdef HAS_INSTANCE_SLOT1
    v_instance_slot1 = in.v_instance_slot1;
#endif
#endif
#ifdef MAPRAY_HOOK_CUSTOM0
    v_hook_custom0 = in.v_hook_custom0;
#endif
#ifdef MAPRAY_HOOK_CUSTOM1
    v_hook_custom1 = in.v_hook_custom1;
#endif
#if defined( MAPRAY_HOOK_READS_LOD ) && defined( HAS_INSTANCING )
    v_instance_lod = in.v_instance_lod;
#endif
#endif
    gl_FrontFacing = front_facing;
    mapray_frag_position = in.position;

    // -- base color -----------------------------------------------------------
    // 基本色、自己発光、sheen、specular の色は sRGB テクスチャなので、サンプリング時に線形色へ変換される。
    var base = u_draw.u_base_color;
#ifdef TEXTURE
    let base_tex = textureSample( u_base_image, u_base_image_sampler, apply_uv_xform( PBR_UV( u_draw.u_base_uv_set ), u_draw.u_base_uv_xform ) );
    base = vec4<f32>( base.rgb * base_tex.rgb, base.a * select( base_tex.a, 1.0, u_draw.u_ignore_texture_alpha > 0.5 ) );
#endif
#ifdef VERTEX_COLOR
    base = vec4<f32>( base.rgb * v_vertex_color, base.a );
#endif
#ifdef HAS_INSTANCING
    base *= v_instance_color;
#endif

#ifdef ALPHA_CUTOFF
    if ( base.a < u_draw.u_alpha_cutoff ) { discard; }
#endif

#ifdef UNLIT
    // 表示色 (Khronos Sample Renderer と同じく照明も露出も掛けない)。LDR 直描画は sRGB をそのまま、
    // HDR は露出の逆数で書いて tonemap の ×露出で戻す (地図・B3D の表示色と同じ経路)。
    let base_srgb = model_linear_to_srgb( base.rgb );
    // ShaderPreprocessor は関数形式のマクロの引数を 1 行の中でしか読まないので、色は先に求める
    let unlit_rgb = select( mapray_display_to_scene( base_srgb, base.rgb, u_ldr.u_inv_ldr_exposure ), base_srgb, u_ldr.u_ldr_output != 0u );
    return MAPRAY_FINAL_COLOR( vec4<f32>( unlit_rgb, base.a ) );
#else

    // -- metallic / roughness ------------------------------------------------
    var metallic  = u_draw.u_metallic;
    var roughness = u_draw.u_roughness;
#ifdef HAS_METALLIC_ROUGHNESS_MAP
    let mr = textureSample( u_metallic_roughness_texture, u_metallic_roughness_texture_sampler, apply_uv_xform( PBR_UV( u_draw.u_mr_uv_set ), u_draw.u_mr_uv_xform ) );
    roughness *= mr.g;
    metallic  *= mr.b;
#endif
#ifdef HAS_OCCLUSION_MAP
#ifdef OCCLUSION_FROM_MR_MAP
    let occlusion_tex = mr.r;
#else
    let occlusion_tex = textureSample( u_occlusion_texture, u_occlusion_texture_sampler, apply_uv_xform( PBR_UV( u_draw.u_occlusion_uv_set ), u_draw.u_occlusion_uv_xform ) ).r;
#endif
#endif
#ifdef HAS_MATERIAL_HOOK_MATERIAL
    // フックにはクランプ前のサンプル値を渡す (クランプはフック後に掛け直す)
    let mapray_hook_raw_roughness = roughness;
#endif
    roughness = clamp( roughness, MAPRAY_ROUGHNESS_FLOOR, 1.0 );  // 完全鏡面回避 (mip 0 cubemap 相当 floor)
#ifdef HAS_MATERIAL_HOOK_MATERIAL
    var alpha = roughness * roughness;
#else
    let alpha = roughness * roughness;
#endif

    // -- normal (GOCS 系) ----------------------------------------------------
#ifdef HAS_NORMAL
    var N = model_facing_geometric_normal();
#ifdef HAS_ANISOTROPY
    let aniso_Ng = N;
#endif

#ifdef HAS_NORMAL_MAP
    let _normal_uv = apply_uv_xform( PBR_UV( u_draw.u_normal_uv_set ), u_draw.u_normal_uv_xform );
    var n_tan = textureSample( u_normal_texture, u_normal_texture_sampler, _normal_uv ).xyz * 2.0 - 1.0;
    n_tan = vec3<f32>( n_tan.xy * u_draw.u_normal_scale, n_tan.z );
#ifdef HAS_TANGENT
    var TBN = mat3x3<f32>(
        normalize( v_gocs_tangent ),
        normalize( v_gocs_bitangent ),
        N
    );
#else
    n_tan.y *= -1.0;  // tangent / uv orientation を揃える
    // 地心から約 600 万 m 離れた GOCS 座標ではピクセル間の差が f32 の丸め誤差に埋もれるため、平行移動を除いた v_local_gocs を使う。
    var TBN = model_derive_tbn( v_local_gocs, N, _normal_uv );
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
    var N = normalize( v_gocs_position );
#endif

    // -- view 方向 (GOCS) ----------------------------------------------------
    // GOCS の f32 では値の刻みが約 0.5 m になり、ピクセルごとの視線方向がぶれるため、視点座標系で求める。
    let V_view = normalize( -v_view_position );
    let V = normalize( u_view.u_view_to_gocs_rot * V_view );

#ifdef HAS_MATERIAL_HOOK_MATERIAL
    // フック: サンプル済みの入力を渡し、書き換え結果を BRDF・大気・ランプ・影が消費する
    var mapray_hook_inputs : MaterialInputs;
    mapray_hook_inputs.baseColor = base;
    mapray_hook_inputs.metallic  = metallic;
    mapray_hook_inputs.roughness = mapray_hook_raw_roughness;
    mapray_hook_inputs.emissive  = u_draw.u_emissive_factor;
#ifdef HAS_EMISSIVE_MAP
    mapray_hook_inputs.emissive *= textureSample( u_emissive_texture, u_emissive_texture_sampler, apply_uv_xform( PBR_UV( u_draw.u_emissive_uv_set ), u_draw.u_emissive_uv_xform ) ).rgb;
#endif
    mapray_hook_inputs.normal    = N;
#ifdef HAS_OCCLUSION_MAP
    mapray_hook_inputs.occlusion = mix( 1.0, occlusion_tex, u_draw.u_occlusion_strength );
#else
    mapray_hook_inputs.occlusion = 1.0;
#endif
    mapray_hook_inputs.position  = v_view_position;
    mapray_hook_inputs.altitude  = length( v_gocs_position ) - mapray_hook_earth_radius;
    mapray_hook_inputs.texcoord  = v_texcoord;
    MAPRAY_HOOK_FILL_MATERIAL_INPUTS( mapray_hook_inputs );
    material( &mapray_hook_inputs );
    base      = mapray_hook_inputs.baseColor;
    metallic  = clamp( mapray_hook_inputs.metallic, 0.0, 1.0 );
    roughness = clamp( mapray_hook_inputs.roughness, MAPRAY_ROUGHNESS_FLOOR, 1.0 );
    alpha     = roughness * roughness;
    N         = normalize( mapray_hook_inputs.normal );
#endif

    // -- material 分解 (dielectric / metal lerp) -----------------------------
    let diffuse_color  = base.rgb * ( 1.0 - metallic );
#ifdef HAS_DIFFUSE_ROUGHNESS
    var diffuse_roughness = u_draw.u_diffuse_roughness;
#ifdef HAS_DIFFUSE_ROUGHNESS_MAP
#ifdef DIFFUSE_ROUGHNESS_FROM_MR_MAP
    diffuse_roughness *= mr.r;
#else
    diffuse_roughness *= textureSample( u_diffuse_roughness_texture, u_diffuse_roughness_texture_sampler, apply_uv_xform( PBR_UV( u_draw.u_diffuse_roughness_uv_set ), u_draw.u_diffuse_roughness_uv_xform ) ).r;
#endif
#endif
    diffuse_roughness = clamp( diffuse_roughness, 0.0, 1.0 );
    let eon_rho = clamp( base.rgb, vec3<f32>( 0.0 ), vec3<f32>( 1.0 ) );
    let eon = model_eon_prepare( eon_rho, diffuse_roughness, clamp( dot( N, V ), 0.0, 1.0 ) );
#endif
#ifdef HAS_ANISOTROPY
    var aniso_dir      = vec2<f32>( 1.0, 0.0 );
    var aniso_strength = u_draw.u_anisotropy.z;
#ifdef HAS_ANISOTROPY_MAP
    let aniso_tex = textureSample( u_anisotropy_texture, u_anisotropy_texture_sampler, apply_uv_xform( PBR_UV( u_draw.u_anisotropy_uv_set ), u_draw.u_anisotropy_uv_xform ) ).xyz;
    aniso_dir       = aniso_tex.xy * 2.0 - 1.0;
    aniso_strength *= aniso_tex.z;
#endif
    aniso_dir = mat2x2<f32>( u_draw.u_anisotropy.x, u_draw.u_anisotropy.y, -u_draw.u_anisotropy.y, u_draw.u_anisotropy.x ) * aniso_dir;
#ifdef HAS_TANGENT
    var aniso_T0 = normalize( v_gocs_tangent );
    var aniso_B0 = normalize( v_gocs_bitangent );
#else
    // TANGENT 属性の無いモデルは法線マップと同じ画面微分から接線を求める (UV も法線マップのもの)。
    // 画面微分の従法線は glTF と逆向きなので、従法線は法線と接線の外積で取り直す
#ifdef HAS_NORMAL_MAP
    let aniso_tbn_uv = _normal_uv;
#else
    let aniso_tbn_uv = PBR_UV( 0 );
#endif
    var aniso_T0 = normalize( model_derive_tbn( v_local_gocs, aniso_Ng, aniso_tbn_uv )[0] );
    var aniso_B0 = cross( aniso_Ng, aniso_T0 );
#endif
#ifdef DOUBLE_SIDED
    if ( !gl_FrontFacing ) {
        aniso_T0 = -aniso_T0;
        aniso_B0 = -aniso_B0;
    }
#endif
    let aniso_T = normalize( aniso_T0 * aniso_dir.x + aniso_B0 * aniso_dir.y );
    let aniso_B = normalize( cross( aniso_Ng, aniso_T ) );
    aniso_strength = clamp( aniso_strength, 0.0, 1.0 );
#endif
#ifdef HAS_TRANSMISSION
    var transmission = select( 0.0, u_draw.u_transmission, u_draw.u_transmission_enabled != 0u );
#ifdef HAS_TRANSMISSION_MAP
    transmission *= textureSample( u_transmission_texture, u_transmission_texture_sampler, apply_uv_xform( PBR_UV( u_draw.u_transmission_uv_set ), u_draw.u_transmission_uv_xform ) ).r;
#endif
    transmission = clamp( transmission, 0.0, 1.0 );
#if defined( HAS_VOLUME ) && defined( HAS_VOLUME_MAP )
    // 下のピクセルごとの分岐の中では textureSample を呼べないので、厚みのテクスチャは分岐の前にサンプリングする
    let thickness_tex = textureSample( u_thickness_texture, u_thickness_texture_sampler, apply_uv_xform( PBR_UV( u_draw.u_thickness_uv_set ), u_draw.u_thickness_uv_xform ) ).g;
#endif
    // 厚みが無ければ屈折せず真後ろを読む。粗さは ior で縮めてミップレベル数へ変換する (Khronos Sample Renderer と同じ)
    var transmitted = vec3<f32>( 0.0 );
    if ( transmission > 0.0 ) {
        let snap_size = vec2<f32>( textureDimensions( u_scene_snapshot, 0 ) );
        let lod = log2( snap_size.x ) * clamp( roughness * clamp( u_draw.u_ior * 2.0 - 2.0, 0.0, 1.0 ), 0.0, 1.0 );
        var snap_uv = mapray_gl_frag_coord( mapray_frag_position, snap_size.y ) / snap_size;
#ifdef HAS_VOLUME
        var thickness = u_draw.u_thickness;
#ifdef HAS_VOLUME_MAP
        thickness *= thickness_tex;
#endif
        // 厚みはメッシュ座標なので節のスケールで世界の長さへ (インスタンス行列のスケールは含まない)
        let model_scale = vec3<f32>( length( u_draw.u_obj_to_gocs[0].xyz ), length( u_draw.u_obj_to_gocs[1].xyz ), length( u_draw.u_obj_to_gocs[2].xyz ) );
        let ray_gocs = refract( -V, N, 1.0 / u_draw.u_ior ) * thickness * model_scale;
        let straight_uv = snap_uv;
        snap_uv = model_volume_exit_uv( ray_gocs, straight_uv );
#ifdef HAS_DISPERSION
        // 赤は小さい屈折率、青は大きい屈折率の出口で読む (緑は分散なしの出口そのもの)
        let half_spread = ( u_draw.u_ior - 1.0 ) * MAPRAY_DISPERSION_HALF_SPREAD * u_draw.u_dispersion;
        let uv_r = model_volume_exit_uv( refract( -V, N, 1.0 / ( u_draw.u_ior - half_spread ) ) * thickness * model_scale, straight_uv );
        let uv_b = model_volume_exit_uv( refract( -V, N, 1.0 / ( u_draw.u_ior + half_spread ) ) * thickness * model_scale, straight_uv );
        var behind = vec3<f32>( textureSampleLevel( u_scene_snapshot, u_scene_snapshot_sampler, model_snapshot_uv( uv_r ), lod ).r,
                                textureSampleLevel( u_scene_snapshot, u_scene_snapshot_sampler, model_snapshot_uv( snap_uv ), lod ).g,
                                textureSampleLevel( u_scene_snapshot, u_scene_snapshot_sampler, model_snapshot_uv( uv_b ), lod ).b );
#else
        var behind = textureSampleLevel( u_scene_snapshot, u_scene_snapshot_sampler, model_snapshot_uv( snap_uv ), lod ).rgb;
#endif
#else
        var behind = textureSampleLevel( u_scene_snapshot, u_scene_snapshot_sampler, model_snapshot_uv( snap_uv ), lod ).rgb;
#endif
        if ( u_ldr.u_ldr_output != 0u ) { behind = mapray_ldr_tonemap_inverse( behind ); }
#ifdef HAS_VOLUME
        if ( u_draw.u_attenuation_distance > 0.0 ) {
            // 色 0・距離 0 で pow( 0, 0 ) にならないよう色を持ち上げる
            behind *= pow( max( u_draw.u_attenuation_color, vec3<f32>( 1e-6 ) ), vec3<f32>( length( ray_gocs ) / u_draw.u_attenuation_distance ) );
        }
#endif
        // 金属は透過しない (仕様の mix( dielectric, metal, metallic ))
        transmitted = behind * base.rgb * ( 1.0 - metallic );
    }
#endif
    var dielectric_f0   = u_draw.u_dielectric_f0_color;
    var specular_weight = u_draw.u_specular_weight;
#ifdef HAS_SPECULAR_MAP
    let specular_tex = textureSample( u_specular_texture, u_specular_texture_sampler, apply_uv_xform( PBR_UV( u_draw.u_specular_uv_set ), u_draw.u_specular_uv_xform ) );
    specular_weight *= specular_tex.a;
#endif
#ifdef HAS_SPECULAR_COLOR_MAP
#ifdef SPECULAR_COLOR_FROM_SPECULAR_MAP
    dielectric_f0 *= specular_tex.rgb;
#else
    dielectric_f0 *= textureSample( u_specular_color_texture, u_specular_color_texture_sampler,
                                    apply_uv_xform( PBR_UV( u_draw.u_specular_color_uv_set ), u_draw.u_specular_color_uv_xform ) ).rgb;
#endif
#endif
    // 仕様どおり F0 を頭打ちにしてから specularWeight を掛ける
    var specular_color = mix( min( dielectric_f0, vec3<f32>( 1.0 ) ) * specular_weight, base.rgb, metallic );
    var specular_f90   = mix( specular_weight, 1.0, metallic );
#ifdef HAS_IRIDESCENCE
    // 薄膜干渉は specularWeight を掛ける前の F0 から評価し、Fresnel ごと置き換える (Khronos Sample Renderer と同じ)
    let iridescence_base_f0 = mix( min( dielectric_f0, vec3<f32>( 1.0 ) ), base.rgb, metallic );
#endif

    // -- 自己発光 ------------------------------------------------------------
#ifdef HAS_MATERIAL_HOOK_MATERIAL
    var emissive = mapray_hook_inputs.emissive;
#else
    var emissive = u_draw.u_emissive_factor;
#ifdef HAS_EMISSIVE_MAP
    emissive *= textureSample( u_emissive_texture, u_emissive_texture_sampler, apply_uv_xform( PBR_UV( u_draw.u_emissive_uv_set ), u_draw.u_emissive_uv_xform ) ).rgb;
#endif
#endif
    // 表示色 (重み 0) は地図・B3D と同じ変換で書いて tonemap で元の値に戻す。物理輝度 (重み 1) はそのまま。
    emissive = mix( mapray_display_to_scene_additive( model_linear_to_srgb( emissive ), emissive, u_ldr.u_inv_ldr_exposure ),
                    emissive, u_draw.u_emissive_exposure_weight );

    // -- 遮蔽 (AO) ------------------------------------------------------------
#ifdef HAS_MATERIAL_HOOK_MATERIAL
    let occlusion = mapray_hook_inputs.occlusion;
#elif defined( HAS_OCCLUSION_MAP )
    let occlusion = mix( 1.0, occlusion_tex, u_draw.u_occlusion_strength );  // glTF spec
#else
    let occlusion = 1.0;
#endif

    // -- CSM 影の可視性。シャドウマップを描画した光源 (太陽か月) の直射だけを減衰し、ambient・IBL・自己発光は影でも残す --------
    var shadow_vis = 1.0;
    if ( u_shadow.u_shadow_enabled != 0u ) {
#ifdef HAS_NORMAL
        // 法線オフセットは参照点を法線の向きへずらす。両面のマテリアルの裏面に頂点法線のまま渡すと、日の当たる裏面では
        // 参照点が面の奥へずれて、その面が自分の影に入る
        shadow_vis = csmSampleVisibility( v_view_position, model_facing_geometric_normal() );
#else
        shadow_vis = csmSampleVisibilityNoNormal( v_view_position );
#endif
    }

    // 大気ライティングが無いと以降の物理照明は 0 になるので、ここで表示色の固定陰影を書いて終える。
    // デバッグ表示 (u_pbr_debug) は照明に依らない成分を見せるため後段へ通す。
#if defined( ATMOSPHERE_PHYSICAL ) || defined( ATMOSPHERE_SIMPLE )
    if ( u_atmosphere.u_atmosphere_active == 0u && u_view.u_pbr_debug == 0 )
#else
    if ( u_view.u_pbr_debug == 0 )
#endif
    {
        var additive = emissive;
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
        mapray_punctual_aniso_T = u_view.u_gocs_to_view_rot * aniso_T;
        mapray_punctual_aniso_B = u_view.u_gocs_to_view_rot * aniso_B;
        mapray_punctual_aniso_strength = aniso_strength;
#endif
        mapray_punctual_alpha   = alpha;
        additive += mapray_evaluate_punctual( u_view.u_gocs_to_view_rot * N, V_view, v_view_position,
                                              mapray_gl_frag_coord( mapray_frag_position, u_atmosphere.u_screen_size.y ),
                                              u_draw.u_punctual_light_exclude );
#endif
#ifdef HAS_TRANSMISSION
        // この分岐の色は表示色なので、線形の透過光を同じ単位に揃えてから混ぜる
        let transmitted_display = select( transmitted, mapray_ldr_tonemap( transmitted ), u_ldr.u_ldr_output != 0u );
        return MAPRAY_FINAL_COLOR( vec4<f32>( mix( model_offlike_color( base.rgb, transpose( u_view.u_view_to_gocs_rot ) * N, shadow_vis, occlusion, additive ), transmitted_display, transmission ), base.a ) );
#else
        return MAPRAY_FINAL_COLOR( vec4<f32>( model_offlike_color( base.rgb, transpose( u_view.u_view_to_gocs_rot ) * N, shadow_vis, occlusion, additive ), base.a ) );
#endif
    }

    // -- 大気量計算 (PHYSICAL / SIMPLE 共通) ---------------------------------
    var Lo_direct   = vec3<f32>( 0.0 );
    var Lo_ambient  = vec3<f32>( 0.0 );
    var diffuse_ibl  = vec3<f32>( 0.0 );  // debug 可視化のため main scope に出す
    var specular_ibl = vec3<f32>( 0.0 );

#if defined( ATMOSPHERE_PHYSICAL ) || defined( ATMOSPHERE_SIMPLE )
    {
        // fragment 位置での view_height (太陽 transmittance / ambient 評価用)。
        // SkyView LUT サンプリングで使う u_sky_view_height_km (LUT 生成時カメラ高度) とは別物。
        let frag_view_height_km = max( length( v_gocs_position ) * MAPRAY_METERS_TO_KILOMETERS, u_atmosphere.u_bottom_radius_km );
        let sun_zen        = clamp( dot( normalize( v_gocs_position ), u_atmosphere.u_sun_dir_gocs ), -1.0, 1.0 );

        // 直達減光 T_sun (太陽 → 地表)
        let T_sun = mapray_atmosphere_T_to_top( frag_view_height_km, sun_zen );
        // 太陽地平線下は地球の影で direct = 0
        let sun_above = mapray_above_horizon( sun_zen );
        // CSM 影は地図のシャドウマップを描画した光源 (u_shadow_light_select) の直射にだけ掛かる
        let sun_vis  = mix( 1.0, shadow_vis, u_atmosphere.u_shadow_light_select.x );
        let moon_vis = mix( 1.0, shadow_vis, u_atmosphere.u_shadow_light_select.y );

        let L = u_atmosphere.u_sun_dir_gocs;
        let H = normalize( L + V );

        let NdotL = clamp( dot( N, L ), 0.0, 1.0 );
        let NdotV = clamp( dot( N, V ), 0.0, 1.0 );
        let NdotH = clamp( dot( N, H ), 0.0, 1.0 );
        let VdotH = clamp( dot( V, H ), 0.0, 1.0 );

#ifdef HAS_IRIDESCENCE
        // KHR_materials_iridescence: F0 を薄膜干渉で変調 (Belcour 2017)
        {
            var ir_factor = u_draw.u_iridescence_factor;
#ifdef HAS_IRIDESCENCE_MAP
            let ir_tex = textureSample( u_iridescence_texture, u_iridescence_texture_sampler, apply_uv_xform( PBR_UV( u_draw.u_iridescence_uv_set ), u_draw.u_iridescence_uv_xform ) );
            ir_factor *= ir_tex.r;
#endif
            var ir_t = 1.0;  // default thickness = max
#ifdef HAS_IRIDESCENCE_THICKNESS_MAP
#ifdef IRIDESCENCE_THICKNESS_FROM_IRIDESCENCE_MAP
            ir_t = ir_tex.g;
#else
            ir_t = textureSample( u_iridescence_thickness_texture, u_iridescence_thickness_texture_sampler,
                                  apply_uv_xform( PBR_UV( u_draw.u_iridescence_thickness_uv_set ), u_draw.u_iridescence_thickness_uv_xform ) ).g;
#endif
#endif
            let ir_thickness = mix( u_draw.u_iridescence_thickness_min, u_draw.u_iridescence_thickness_max, ir_t );
            if ( ir_factor > 0.0 && ir_thickness > 0.0 ) {
                let ir_F0 = ir_eval_iridescence( 1.0, u_draw.u_iridescence_ior, NdotV, ir_thickness, iridescence_base_f0 );
                specular_color = mix( specular_color, ir_F0, ir_factor );
                specular_f90   = mix( specular_f90, 1.0, ir_factor );
            }
        }
#endif

        let F = mapray_F_schlick( specular_color, specular_f90, VdotH );

        // 鏡面だけ円盤上の点から来る光で評価する。放射照度 (N·L) は中心の向きのまま (Karis 2013)
        let R_spec = reflect( -V, N );
        let Ls     = model_disc_light_dir( L, R_spec, u_view.u_sun_sin_radius );
        let Hs     = normalize( Ls + V );
        let Fs     = mapray_F_schlick( specular_color, specular_f90, clamp( dot( V, Hs ), 0.0, 1.0 ) );
#ifdef HAS_ANISOTROPY
        let specular_term = Fs * model_aniso_vd( alpha, aniso_strength, N, V, Ls, Hs, aniso_T, aniso_B )
                          * model_disc_light_normalization_aniso( alpha, aniso_strength, u_view.u_sun_sin_radius );
#else
        let specular_term = Fs * ( mapray_V_GGX( alpha, clamp( dot( N, Ls ), 0.0, 1.0 ), NdotV )
                                 * mapray_D_GGX( alpha, clamp( dot( N, Hs ), 0.0, 1.0 ) ) )
                          * model_disc_light_normalization( alpha, u_view.u_sun_sin_radius );
#endif
#ifdef HAS_DIFFUSE_ROUGHNESS
        var diffuse_term  = ( vec3<f32>( 1.0 ) - F ) * ( 1.0 - metallic ) * model_eon_brdf( eon_rho, eon, NdotL, NdotV, dot( L, V ) );
#else
        var diffuse_term  = ( vec3<f32>( 1.0 ) - F ) * diffuse_color * MODEL_RECIPROCAL_PI;
#endif

#ifdef HAS_TRANSMISSION
        diffuse_term *= 1.0 - transmission;
#endif
        let sun_irradiance = NdotL * T_sun * sun_above * u_atmosphere.u_sun_illuminance * sun_vis;
        Lo_direct = sun_irradiance * ( diffuse_term + specular_term );

        if ( u_atmosphere.u_moon_illuminance > 0.0 ) {
            // 月は 2 つめの点光源なので、方向が変わる BRDF を評価し直す。
            // 暗順応視覚 (Purkinje 効果) の tint は地表・B3D・3D Tiles と共通 (MAPRAY_MOONLIGHT_TINT)。
            let moon_zen   = clamp( dot( normalize( v_gocs_position ), u_atmosphere.u_moon_dir_gocs ), -1.0, 1.0 );
            let T_moon     = mapray_atmosphere_moon_T_to_top( frag_view_height_km, moon_zen );
            let moon_above = mapray_above_horizon( moon_zen );

            let Lm     = u_atmosphere.u_moon_dir_gocs;
            let Hm     = normalize( Lm + V );
            let NdotLm = clamp( dot( N, Lm ), 0.0, 1.0 );
            let NdotHm = clamp( dot( N, Hm ), 0.0, 1.0 );
            let VdotHm = clamp( dot( V, Hm ), 0.0, 1.0 );

            let Fm = mapray_F_schlick( specular_color, specular_f90, VdotHm );

            let Lms  = model_disc_light_dir( Lm, R_spec, u_view.u_moon_sin_radius );
            let Hms  = normalize( Lms + V );
            let Fms  = mapray_F_schlick( specular_color, specular_f90, clamp( dot( V, Hms ), 0.0, 1.0 ) );
#ifdef HAS_ANISOTROPY
            let moon_specular = Fms * model_aniso_vd( alpha, aniso_strength, N, V, Lms, Hms, aniso_T, aniso_B )
                              * model_disc_light_normalization_aniso( alpha, aniso_strength, u_view.u_moon_sin_radius );
#else
            let moon_specular = Fms * ( mapray_V_GGX( alpha, clamp( dot( N, Lms ), 0.0, 1.0 ), NdotV )
                                      * mapray_D_GGX( alpha, clamp( dot( N, Hms ), 0.0, 1.0 ) ) )
                              * model_disc_light_normalization( alpha, u_view.u_moon_sin_radius );
#endif
#ifdef HAS_DIFFUSE_ROUGHNESS
            var moon_diffuse  = ( vec3<f32>( 1.0 ) - Fm ) * ( 1.0 - metallic ) * model_eon_brdf( eon_rho, eon, NdotLm, NdotV, dot( Lm, V ) );
#else
            var moon_diffuse  = ( vec3<f32>( 1.0 ) - Fm ) * diffuse_color * MODEL_RECIPROCAL_PI;
#endif

#ifdef HAS_TRANSMISSION
            moon_diffuse *= 1.0 - transmission;
#endif
            Lo_direct += NdotLm * T_moon * moon_above * u_atmosphere.u_moon_illuminance * MAPRAY_MOONLIGHT_TINT * moon_vis
                       * ( moon_diffuse + moon_specular );
        }

        // ---- IBL (Karis 2014 split-sum 近似 + Fdez-Agüera 多重散乱補正) ----
        let fab = mapray_env_brdf_approx( NdotV, roughness );
        let FssEss = specular_color * fab.x + specular_f90 * fab.y;
        let Ess = fab.x + fab.y;
        let Ems = 1.0 - Ess;
        let Favg = specular_color + ( specular_f90 - specular_color ) * MAPRAY_FRESNEL_HEMISPHERE_AVERAGE;
        let Fms = FssEss * Favg / max( 1.0 - Ems * Favg, vec3<f32>( MODEL_EPSILON ) );
        let multi_scatter = Fms * Ems;
        let total_scatter = FssEss + multi_scatter;
        let max_scatter   = max( max( total_scatter.r, total_scatter.g ), total_scatter.b );

        // Diffuse IBL の cosine-weighted irradiance: 大気 ambient = π × Ψ_ms → Ψ_ms
        let sky_ambient = mapray_atmosphere_ambient( frag_view_height_km, sun_zen );
        var sky_radiance_mean = sky_ambient * MODEL_RECIPROCAL_PI * u_atmosphere.u_sun_illuminance;
        if ( u_view.u_use_envmap != 0u ) {
            sky_radiance_mean = model_sample_env_irradiance( N );
        }

        // ---- IBL specular の反射方向 R を計算 ---------------------------------
#ifdef HAS_ANISOTROPY
        // 異方性の映り込みは接線方向へ曲げた法線で近似する
        let aniso_tangent = cross( aniso_B, V );
        let aniso_normal  = cross( aniso_tangent, aniso_B );
        var aniso_bend    = 1.0 - aniso_strength * ( 1.0 - roughness );
        aniso_bend *= aniso_bend;
        aniso_bend *= aniso_bend;
        let R = reflect( -V, normalize( mix( aniso_normal, N, aniso_bend ) ) );
#else
        let R = reflect( -V, N );
#endif
        // cubemap の天頂は GOCS の Z 軸に固定で、モデル位置の local zenith には合わせない
#ifdef HAS_ANISOTROPY
        // 異方性は曲げた法線の反射のままサンプリングする (Khronos glTF-Sample-Renderer と同じ。主方向の補正は等方の GGX から導いたもの)
        let R_env = R;
#else
        let R_env = model_specular_dominant_dir( R, N, roughness );
#endif
        let sky_radiance_R = model_sample_specular_env( R_env, roughness, sky_radiance_mean );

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
        // Charlie + Ashikhmin の direct/IBL lobe を、sheen_albedo_scale で減衰した base layer に加算する
        var sheen_color = u_draw.u_sheen_color_factor;
#ifdef HAS_SHEEN_COLOR_MAP
        let sheen_tex = textureSample( u_sheen_color_texture, u_sheen_color_texture_sampler, apply_uv_xform( PBR_UV( u_draw.u_sheen_color_uv_set ), u_draw.u_sheen_color_uv_xform ) );
        sheen_color *= sheen_tex.rgb;
#endif
        var sheen_rough = u_draw.u_sheen_roughness_factor;
#ifdef HAS_SHEEN_ROUGHNESS_MAP
#ifdef SHEEN_ROUGHNESS_FROM_COLOR_MAP
        sheen_rough *= sheen_tex.a;
#else
        sheen_rough *= textureSample( u_sheen_roughness_texture, u_sheen_roughness_texture_sampler,
                                      apply_uv_xform( PBR_UV( u_draw.u_sheen_roughness_uv_set ), u_draw.u_sheen_roughness_uv_xform ) ).a;
#endif
#endif
        sheen_rough = clamp( sheen_rough, MAPRAY_ROUGHNESS_FLOOR, 1.0 );
        let sheen_alpha = sheen_rough * sheen_rough;

        // Direct sheen: D_Charlie × V_Ashikhmin × sheenColor × NdotL × T_sun
        let Ds = model_D_Charlie( sheen_alpha, NdotH );
        let Vs = model_V_Ashikhmin( NdotL, NdotV );
        let sheen_direct = sheen_color * ( Ds * Vs ) * sun_irradiance;

        // IBL sheen: 簡易近似 - 半球平均輝度を sheen_color × albedo_scale で取り込み
        let sheen_E = model_sheen_albedo_scale( NdotV, sheen_rough );
        // PMREM cubemap がある場合は中間 roughness で sample、なければ ambient で代用
        var sheen_env : vec3<f32>;
        if ( u_view.u_use_envmap != 0u ) {
            sheen_env = model_sample_envmap( N, sheen_rough );
        } else {
            sheen_env = sky_radiance_mean;
        }
        let sheen_ibl = sheen_color * sheen_env * sheen_E;

        // Base 層の減衰: sheen が "覆う" 比率で減衰 (max(sheenColor) × albedo_scale 近似)
        let max_sheen_color = max( max( sheen_color.r, sheen_color.g ), sheen_color.b );
        let sheen_atten = 1.0 - max_sheen_color * sheen_E;
        Lo_direct  = Lo_direct  * sheen_atten + sheen_direct;
        Lo_ambient = Lo_ambient * sheen_atten + sheen_ibl;
#endif

#ifdef HAS_CLEARCOAT
        // -------- KHR_materials_clearcoat: 透明 dielectric 層を base の上に追加 --------
        // 自身の GGX (direct) + sky IBL (specular) を加算し、base 層には Fresnel(NccdotV) で減衰係数を掛ける
        var cc = u_draw.u_clearcoat_factor;
#ifdef HAS_CLEARCOAT_MAP
        let cc_tex = textureSample( u_clearcoat_texture, u_clearcoat_texture_sampler, apply_uv_xform( PBR_UV( u_draw.u_clearcoat_uv_set ), u_draw.u_clearcoat_uv_xform ) );
        cc *= cc_tex.r;
#endif
        var cc_rough = u_draw.u_clearcoat_roughness_factor;
#ifdef HAS_CLEARCOAT_ROUGHNESS_MAP
#ifdef CLEARCOAT_ROUGHNESS_FROM_CLEARCOAT_MAP
        cc_rough *= cc_tex.g;
#else
        cc_rough *= textureSample( u_clearcoat_roughness_texture, u_clearcoat_roughness_texture_sampler,
                                   apply_uv_xform( PBR_UV( u_draw.u_clearcoat_roughness_uv_set ), u_draw.u_clearcoat_roughness_uv_xform ) ).g;
#endif
#endif
        cc_rough = clamp( cc_rough, MAPRAY_ROUGHNESS_FLOOR, 1.0 );
        let cc_alpha = cc_rough * cc_rough;

        // clearcoat normal: geometric normal をベースに、clearcoatNormalTexture があれば perturb
        var Ncc : vec3<f32>;
#ifdef HAS_NORMAL
        Ncc = model_facing_geometric_normal();
#else
        Ncc = normalize( v_gocs_position );
#endif
#ifdef HAS_CLEARCOAT_NORMAL_MAP
        let cc_n_uv = apply_uv_xform( PBR_UV( u_draw.u_clearcoat_normal_uv_set ), u_draw.u_clearcoat_normal_uv_xform );
        var cc_ntan = textureSample( u_clearcoat_normal_texture, u_clearcoat_normal_texture_sampler, cc_n_uv ).xyz * 2.0 - 1.0;
        cc_ntan = vec3<f32>( cc_ntan.xy * u_draw.u_clearcoat_normal_scale, cc_ntan.z );
#ifdef HAS_TANGENT
        let cc_TBN = mat3x3<f32>( normalize( v_gocs_tangent ), normalize( v_gocs_bitangent ), Ncc );
#else
        cc_ntan.y *= -1.0;
        let cc_TBN = model_derive_tbn( v_local_gocs, Ncc, cc_n_uv );
#endif
        Ncc = normalize( cc_TBN * cc_ntan );
#endif

        // clearcoat の F0/F90 は固定 ior=1.5 → 0.04 / 1.0 (spec)
        let NccdotL = clamp( dot( Ncc, L ), 0.0, 1.0 );
        let NccdotV = clamp( dot( Ncc, V ), 0.0, 1.0 );
        let L_cc    = model_disc_light_dir( L, reflect( -V, Ncc ), u_view.u_sun_sin_radius );
        let H_cc    = normalize( L_cc + V );
        let NccdotH = clamp( dot( Ncc, H_cc ), 0.0, 1.0 );
        let VccdotH = clamp( dot( V, H_cc ), 0.0, 1.0 );

        // Direct: GGX で reflectance を計算 (F0 = 0.04 / F90 = 1)
        let F_cc_VH = mapray_F_schlick( vec3<f32>( MAPRAY_DIELECTRIC_F0 ), 1.0, VccdotH );
        let Vv_cc   = mapray_V_GGX( cc_alpha, clamp( dot( Ncc, L_cc ), 0.0, 1.0 ), NccdotV );
        let Dv_cc   = mapray_D_GGX( cc_alpha, NccdotH ) * model_disc_light_normalization( cc_alpha, u_view.u_sun_sin_radius );
        var cc_direct_spec = cc * F_cc_VH * ( Vv_cc * Dv_cc ) * NccdotL * T_sun * sun_above * u_atmosphere.u_sun_illuminance * sun_vis;
        if ( u_atmosphere.u_moon_illuminance > 0.0 ) {
            // 月も太陽と同じく円盤の光源として受ける (本体の層の月の項と同じ扱い)
            let moon_zen  = clamp( dot( normalize( v_gocs_position ), u_atmosphere.u_moon_dir_gocs ), -1.0, 1.0 );
            let Lm_cc     = model_disc_light_dir( u_atmosphere.u_moon_dir_gocs, reflect( -V, Ncc ), u_view.u_moon_sin_radius );
            let Hm_cc     = normalize( Lm_cc + V );
            let Fm_cc     = mapray_F_schlick( vec3<f32>( MAPRAY_DIELECTRIC_F0 ), 1.0, clamp( dot( V, Hm_cc ), 0.0, 1.0 ) );
            let VDm_cc    = mapray_V_GGX( cc_alpha, clamp( dot( Ncc, Lm_cc ), 0.0, 1.0 ), NccdotV )
                          * mapray_D_GGX( cc_alpha, clamp( dot( Ncc, Hm_cc ), 0.0, 1.0 ) )
                          * model_disc_light_normalization( cc_alpha, u_view.u_moon_sin_radius );
            cc_direct_spec += cc * Fm_cc * VDm_cc * clamp( dot( Ncc, u_atmosphere.u_moon_dir_gocs ), 0.0, 1.0 )
                            * mapray_atmosphere_moon_T_to_top( frag_view_height_km, moon_zen ) * mapray_above_horizon( moon_zen )
                            * u_atmosphere.u_moon_illuminance * MAPRAY_MOONLIGHT_TINT * moon_vis;
        }

        // Base 層の減衰: clearcoat が遮るので (1 - cc × Fresnel(NccdotV)) を掛ける
        let F_cc_NV = mapray_F_schlick( vec3<f32>( MAPRAY_DIELECTRIC_F0 ), 1.0, NccdotV );
        let cc_atten = vec3<f32>( 1.0 ) - cc * F_cc_NV;

        Lo_direct = Lo_direct * cc_atten + cc_direct_spec;

        // IBL clearcoat: sky を clearcoat reflection 方向で取って加算。base IBL も attenuate。
        let cc_sky_R = model_sample_specular_env( model_specular_dominant_dir( reflect( -V, Ncc ), Ncc, cc_rough ), cc_rough, sky_radiance_mean );

        let cc_fab    = mapray_env_brdf_approx( NccdotV, cc_rough );
        let cc_FssEss = vec3<f32>( MAPRAY_DIELECTRIC_F0 ) * cc_fab.x + vec3<f32>( 1.0 ) * cc_fab.y;
        let cc_ibl_specular = cc * cc_FssEss * cc_sky_R;

        Lo_ambient = Lo_ambient * cc_atten + cc_ibl_specular;
#endif
    }
#endif

    // 遮蔽は空の半球の可視率として環境光にだけ掛かる (直射の影は太陽と月の項に掛けてある)
    Lo_ambient *= occlusion;

    var lit = Lo_direct + Lo_ambient + emissive;

    // PBR デバッグ可視化 — AP 合成より前に return して大気の干渉を排除
    if ( u_view.u_pbr_debug != 0 ) {
        // 1: Texture Coordinates 0 (uv → RG)
        if ( u_view.u_pbr_debug == 1 ) { return vec4<f32>( v_texcoord, 0.0, 1.0 ); }
        // 2: Normal Texture (タンジェント空間の生サンプル)
#ifdef HAS_NORMAL_MAP
        if ( u_view.u_pbr_debug == 2 ) { return vec4<f32>( textureSample( u_normal_texture, u_normal_texture_sampler, apply_uv_xform( PBR_UV( u_draw.u_normal_uv_set ), u_draw.u_normal_uv_xform ) ).xyz, 1.0 ); }
#else
        if ( u_view.u_pbr_debug == 2 ) { return vec4<f32>( 0.5, 0.5, 1.0, 1.0 ); }  // flat default
#endif
        // 3: Geometry Normal (normal map 適用前)
#ifdef HAS_NORMAL
        if ( u_view.u_pbr_debug == 3 ) { return vec4<f32>( mapray_geometric_normal() * 0.5 + 0.5, 1.0 ); }
#else
        if ( u_view.u_pbr_debug == 3 ) { return vec4<f32>( 0.5, 0.5, 1.0, 1.0 ); }
#endif
        // 4: Geometry Tangent
#ifdef HAS_TANGENT
        if ( u_view.u_pbr_debug == 4 ) { return vec4<f32>( normalize( v_gocs_tangent ) * 0.5 + 0.5, 1.0 ); }
#else
        // TANGENT 属性なし → dFdx ベースで派生したものを表示 (法線マップ計算と同じ手法)
        if ( u_view.u_pbr_debug == 4 ) {
#if defined( HAS_NORMAL ) && ( defined( HAS_NORMAL_MAP ) || defined( HAS_CLEARCOAT_NORMAL_MAP ) || defined( HAS_ANISOTROPY ) )
            let _dbg_tbn = model_derive_tbn( v_local_gocs, mapray_geometric_normal(), v_texcoord );
            return vec4<f32>( _dbg_tbn[0] * 0.5 + 0.5, 1.0 );
#else
            return vec4<f32>( 0.0, 0.0, 0.0, 1.0 );
#endif
        }
#endif
        // 5: Geometry Bitangent
#ifdef HAS_TANGENT
        if ( u_view.u_pbr_debug == 5 ) { return vec4<f32>( normalize( v_gocs_bitangent ) * 0.5 + 0.5, 1.0 ); }
#else
        if ( u_view.u_pbr_debug == 5 ) {
#if defined( HAS_NORMAL ) && ( defined( HAS_NORMAL_MAP ) || defined( HAS_CLEARCOAT_NORMAL_MAP ) || defined( HAS_ANISOTROPY ) )
            let _dbg_tbn = model_derive_tbn( v_local_gocs, mapray_geometric_normal(), v_texcoord );
            return vec4<f32>( _dbg_tbn[1] * 0.5 + 0.5, 1.0 );
#else
            return vec4<f32>( 0.0, 0.0, 0.0, 1.0 );
#endif
        }
#endif
        // 6: Shading Normal (final N after normal map)
        if ( u_view.u_pbr_debug == 6 ) { return vec4<f32>( N * 0.5 + 0.5, 1.0 ); }
        // 7: Alpha
        if ( u_view.u_pbr_debug == 7 ) { return vec4<f32>( vec3<f32>( base.a ), 1.0 ); }
        // 8: Occlusion
#ifdef HAS_OCCLUSION_MAP
        if ( u_view.u_pbr_debug == 8 ) { return vec4<f32>( vec3<f32>( occlusion_tex ), 1.0 ); }
#else
        if ( u_view.u_pbr_debug == 8 ) { return vec4<f32>( 1.0, 1.0, 1.0, 1.0 ); }
#endif
        // 9: Emissive
        if ( u_view.u_pbr_debug == 9 ) {
            var e = u_draw.u_emissive_factor;
#ifdef HAS_EMISSIVE_MAP
            e *= textureSample( u_emissive_texture, u_emissive_texture_sampler, apply_uv_xform( PBR_UV( u_draw.u_emissive_uv_set ), u_draw.u_emissive_uv_xform ) ).rgb;
#endif
            return vec4<f32>( e, 1.0 );
        }
        // 10: Base Color (linear)
        if ( u_view.u_pbr_debug == 10 ) { return vec4<f32>( base.rgb, 1.0 ); }
        // 11: Metallic
        if ( u_view.u_pbr_debug == 11 ) { return vec4<f32>( vec3<f32>( metallic ), 1.0 ); }
        // 12: Roughness
        if ( u_view.u_pbr_debug == 12 ) { return vec4<f32>( vec3<f32>( roughness ), 1.0 ); }
        // 13: Specular IBL
        if ( u_view.u_pbr_debug == 13 ) { return vec4<f32>( max( specular_ibl, vec3<f32>( 0.0 ) ), 1.0 ); }
        // 14: Diffuse IBL
        if ( u_view.u_pbr_debug == 14 ) { return vec4<f32>( max( diffuse_ibl, vec3<f32>( 0.0 ) ), 1.0 ); }
        // 15: Direct sun
        if ( u_view.u_pbr_debug == 15 ) { return vec4<f32>( max( Lo_direct, vec3<f32>( 0.0 ) ), 1.0 ); }
    }

#ifdef ATMOSPHERE_PHYSICAL
    // AP 合成は線形空間で。mapray_atmosphere_compose_AP は sRGB ベース color 入力前提で
    // 内部で pow(2.2) decode するので、linear 入力の model.frag では使えない。インライン展開。
    let ap = mapray_atmosphere_sample_AP( mapray_gl_frag_coord( mapray_frag_position, u_atmosphere.u_screen_size.y ), v_gocs_position );
    let inscatter = ap.rgb;
    let trans = clamp( ap.a, 0.0, 1.0 );
    lit = mix( lit, lit * trans + inscatter, u_atmosphere.u_aerial_lut_blend );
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
    mapray_punctual_aniso_T = u_view.u_gocs_to_view_rot * aniso_T;
    mapray_punctual_aniso_B = u_view.u_gocs_to_view_rot * aniso_B;
    mapray_punctual_aniso_strength = aniso_strength;
#endif
    lit += mapray_evaluate_punctual( u_view.u_gocs_to_view_rot * N,
                                     V_view,
                                     v_view_position,
                                     mapray_gl_frag_coord( mapray_frag_position, u_atmosphere.u_screen_size.y ),
                                     u_draw.u_punctual_light_exclude );
#endif

    // LDR 直描画時は後段が無いため、空・水面と同じ露出 + tonemap をここで掛ける
    // (u_ldr_output / mapray_ldr_tonemap は common/ldr_output.wgsl が提供)。
    if ( u_ldr.u_ldr_output != 0u ) {
        lit = mapray_ldr_tonemap( lit );
    }

    return MAPRAY_FINAL_COLOR( vec4<f32>( lit, base.a ) );
#endif  // UNLIT
}
