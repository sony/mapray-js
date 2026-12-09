// GLSL ES 3.0。`#version` は Tiles3DMaterial が付与。反射色は線形化してから計算する。
// テクスチャは TEXCOORD_0、*_UV1 のものは TEXCOORD_1 を引く。vert と同じ条件に保つ。
// HAS_MATERIAL_HOOK は MaterialHook の fragment フック (構造体とユーザー関数は
// MaterialHook.fragmentShaderBlock が前置する)。MAPRAY_HOOK_CUSTOM0/1 は頂点フックが渡す値、
// HAS_MATERIAL_HOOK_MATERIAL/FINAL はフックが定義する差し込み点 (同じブロックが定義する)。
#if defined(TEXTURE) || defined(METALLIC_ROUGHNESS_MAP) || defined(NORMAL_MAP) || defined(OCCLUSION_MAP) || defined(EMISSIVE_MAP) || defined(HAS_MATERIAL_HOOK)
#define TILES3D_TEXCOORD
#endif
#if defined(BASE_COLOR_UV1) || defined(METALLIC_ROUGHNESS_UV1) || defined(NORMAL_UV1) || defined(OCCLUSION_UV1) || defined(EMISSIVE_UV1)
#define TILES3D_TEXCOORD1
#endif

#ifdef TILES3D_TEXCOORD
in vec2 v_texcoord;
#endif

#ifdef TILES3D_TEXCOORD1
in vec2 v_texcoord1;
#endif

#ifdef TEXTURE
uniform sampler2D u_teximage;
#endif

#ifdef HAS_NORMAL
in vec3 v_gocs_normal;     // GOCS 空間の頂点法線 (worker 側で事前変換済)
#endif

#ifdef VERTEX_COLOR
in vec4 v_vertex_color;
#endif

#ifdef MAPRAY_HOOK_CUSTOM0
in vec4 v_hook_custom0;
#endif
#ifdef MAPRAY_HOOK_CUSTOM1
in vec4 v_hook_custom1;
#endif

#ifdef FEATURE_STYLE
flat in float v_feature_id;
// feature_id → texel は StyleTexture.ts の配置 (幅 min(feature 数, MAX_TEXTURE_SIZE) で折り返し) と一致させる。alpha==0 は非表示。
uniform sampler2D u_feature_style;
#ifdef FEATURE_STYLE_MIX
uniform float u_style_blend_amount;   // 0: 元の色, 1: スタイルの色
#endif
// 0: 全 feature, 1: スタイルの alpha が 1 の feature だけ, 2: alpha < 1 の feature だけ
uniform int u_style_alpha_pass;
#endif

in vec3 v_gocs_position;   // Aerial Perspective LUT と、法線の無いメッシュで天頂を法線の代わりにする計算用

// ライトグリッド / MaterialInputs.position / CSM 影のサンプル位置 (view 空間)。
// tiles3d_basic.vert 側は HAS_PUNCTUAL / HAS_MATERIAL_HOOK / MAPRAY_CSM_SHADOW_ENABLED の
// いずれかで出力し、この frag は常に MAPRAY_CSM_SHADOW_ENABLED 付きで連結される。
in vec3 v_view_position;

// CSM 影。csmSampleVisibility / csmCascadeDebugColor / u_shadowDebug は
// csm_shadow.glsl が提供し、Tiles3DMaterial が RID 以外の全 variant に必ず連結する
// (RID は別の frag を使うので、この宣言が RID に混ざることはない)。
uniform bool   u_shadow_enabled; // CSM 影 ON/OFF (フレーム単位)

// 視線方向を view 空間で作って GOCS へ回すための回転部 (Tiles3DMaterial が無条件にバインド)。
uniform mat3 u_view_to_gocs_rot;

#ifdef NORMAL_MAP
in vec3 v_gocs_offset;     // 接空間を作る画面微分用 (tiles3d_basic.vert を参照)
#endif

// glTF baseColorFactor。テクスチャ無し LOD1 の色に必須。
uniform vec4 u_base_color;
// MASK 時のみ正。0 なら discard しない (OPAQUE/BLEND)。
uniform float u_alpha_cutoff;
// OPAQUE 時のみ 1。glTF の OPAQUE はテクスチャと頂点色のアルファを無視する (スタイルのアルファは別に効く)
uniform float u_ignore_texture_alpha;

// 固定ライティング (大気なし・環境 OFF・LDR 直描画) の定数光源 (視点座標系) と、
// GOCS の法線を視点座標系へ回す回転。b3d_basic.frag の b3d_offlike_color と同じ式にするため。
uniform mat3 u_gocs_to_view_rot;

#ifndef ATMOSPHERE_OFF
// viewer.atmosphere 未設定または環境シェーダー OFF で false。
// false 時は大気計算をスキップし、OFF モード相当にする。
uniform bool u_atmosphere_active;
// 大気が照らす経路でだけ使う反射率の上限 (Atmosphere.setBuildingReflectanceLimit)。
uniform float u_building_reflectance_limit;
#endif

#ifdef PBR_FACTORS
uniform float u_metallic;
uniform float u_roughness;
uniform vec3  u_emissive;     // 線形値
#endif

#ifdef METALLIC_ROUGHNESS_MAP
uniform sampler2D u_metallic_roughness_map;
#endif

#ifdef NORMAL_MAP
uniform sampler2D u_normal_map;
uniform float     u_normal_scale;
#endif

#ifdef OCCLUSION_MAP
uniform sampler2D u_occlusion_map;
uniform float     u_occlusion_strength;
#endif

#ifdef EMISSIVE_MAP
uniform sampler2D u_emissive_map;
#endif

out vec4 frag_color;


// UV 変換は 2x2 と offset に分けて受け、`mat2 * uv + offset` の 1 式で掛ける。未使用タイルではマクロが UV の varying になる。

#ifdef TEXTURE_TRANSFORM
vec2 tiles3d_transformUV( vec2 uv, vec4 xform, vec2 offset )
{
    return vec2( dot( xform.xy, uv ), dot( xform.zw, uv ) ) + offset;
}
#endif

#ifdef BASE_COLOR_UV1
#define TILES3D_BASE_COLOR_TEXCOORD  v_texcoord1
#else
#define TILES3D_BASE_COLOR_TEXCOORD  v_texcoord
#endif

#ifdef METALLIC_ROUGHNESS_UV1
#define TILES3D_METALLIC_ROUGHNESS_TEXCOORD  v_texcoord1
#else
#define TILES3D_METALLIC_ROUGHNESS_TEXCOORD  v_texcoord
#endif

#ifdef NORMAL_UV1
#define TILES3D_NORMAL_TEXCOORD  v_texcoord1
#else
#define TILES3D_NORMAL_TEXCOORD  v_texcoord
#endif

#ifdef OCCLUSION_UV1
#define TILES3D_OCCLUSION_TEXCOORD  v_texcoord1
#else
#define TILES3D_OCCLUSION_TEXCOORD  v_texcoord
#endif

#ifdef EMISSIVE_UV1
#define TILES3D_EMISSIVE_TEXCOORD  v_texcoord1
#else
#define TILES3D_EMISSIVE_TEXCOORD  v_texcoord
#endif

#if defined(TEXTURE) && defined(TEXTURE_TRANSFORM)
uniform vec4 u_base_color_uv_xform;
uniform vec2 u_base_color_uv_offset;
#define TILES3D_BASE_COLOR_UV  tiles3d_transformUV( TILES3D_BASE_COLOR_TEXCOORD, u_base_color_uv_xform, u_base_color_uv_offset )
#elif defined(TEXTURE)
#define TILES3D_BASE_COLOR_UV  TILES3D_BASE_COLOR_TEXCOORD
#endif

#if defined(METALLIC_ROUGHNESS_MAP) && defined(TEXTURE_TRANSFORM)
uniform vec4 u_metallic_roughness_uv_xform;
uniform vec2 u_metallic_roughness_uv_offset;
#define TILES3D_METALLIC_ROUGHNESS_UV  tiles3d_transformUV( TILES3D_METALLIC_ROUGHNESS_TEXCOORD, u_metallic_roughness_uv_xform, u_metallic_roughness_uv_offset )
#elif defined(METALLIC_ROUGHNESS_MAP)
#define TILES3D_METALLIC_ROUGHNESS_UV  TILES3D_METALLIC_ROUGHNESS_TEXCOORD
#endif

#if defined(NORMAL_MAP) && defined(TEXTURE_TRANSFORM)
uniform vec4 u_normal_uv_xform;
uniform vec2 u_normal_uv_offset;
#define TILES3D_NORMAL_UV  tiles3d_transformUV( TILES3D_NORMAL_TEXCOORD, u_normal_uv_xform, u_normal_uv_offset )
#elif defined(NORMAL_MAP)
#define TILES3D_NORMAL_UV  TILES3D_NORMAL_TEXCOORD
#endif

#if defined(OCCLUSION_MAP) && defined(TEXTURE_TRANSFORM)
uniform vec4 u_occlusion_uv_xform;
uniform vec2 u_occlusion_uv_offset;
#define TILES3D_OCCLUSION_UV  tiles3d_transformUV( TILES3D_OCCLUSION_TEXCOORD, u_occlusion_uv_xform, u_occlusion_uv_offset )
#elif defined(OCCLUSION_MAP)
#define TILES3D_OCCLUSION_UV  TILES3D_OCCLUSION_TEXCOORD
#endif

#if defined(EMISSIVE_MAP) && defined(TEXTURE_TRANSFORM)
uniform vec4 u_emissive_uv_xform;
uniform vec2 u_emissive_uv_offset;
#define TILES3D_EMISSIVE_UV  tiles3d_transformUV( TILES3D_EMISSIVE_TEXCOORD, u_emissive_uv_xform, u_emissive_uv_offset )
#elif defined(EMISSIVE_MAP)
#define TILES3D_EMISSIVE_UV  TILES3D_EMISSIVE_TEXCOORD
#endif


// 法線マップか PBR 係数を使う variant では、陰影用の法線を 1 回だけ計算してローカルに持つ。それ以外は式を直接展開する。

// 鏡面ローブを評価できる variant (法線が要る)。有効なときだけ、各ライティング経路が
// 直射光成分に鏡面の実効 albedo を掛けて加算する。
#if defined(PBR_FACTORS) && defined(HAS_NORMAL)
#define TILES3D_PBR_SPECULAR
#endif

#ifdef HAS_NORMAL
// glTF の doubleSided は、裏面の法線を反転してから陰影を計算する。反転しないと、裏から見た面は光源の反対を向き、
// 固定ライティングでは真っ黒になる。片面マテリアルは背面をカリングするので、ここに来るのは表面だけ
vec3 tiles3d_facingNormal( vec3 normal )
{
    return gl_FrontFacing ? normal : -normal;
}
#endif

#if defined(HAS_NORMAL) && ( defined(NORMAL_MAP) || defined(PBR_FACTORS) || defined(HAS_MATERIAL_HOOK) )
#define TILES3D_NEED_SHADING_NORMAL
#define TILES3D_SHADING_NORMAL  tiles3d_shading_normal
#elif defined(HAS_NORMAL)
#define TILES3D_SHADING_NORMAL  tiles3d_facingNormal( normalize( v_gocs_normal ) )
#endif

#ifdef TILES3D_NEED_SHADING_NORMAL
// main() の先頭で 1 度だけ設定する。法線マップの計算は画面微分と texture fetch を
// 伴うため、参照箇所 (簡易ライティング / 大気ライティング / 鏡面) ごとに呼び直さない。
vec3 tiles3d_shading_normal;


vec3 tiles3d_shadingNormal()
{
    vec3 normal_gocs = normalize( v_gocs_normal );

#ifdef NORMAL_MAP
    // TANGENT 属性は worker が運ばないので、接空間を画面微分から作る。UV が退化した画素 (det≈0) では接空間が定まらず、頂点法線のまま使う。
    vec3 dp_dx  = dFdx( v_gocs_offset );
    vec3 dp_dy  = dFdy( v_gocs_offset );
    vec2 duv_dx = dFdx( TILES3D_NORMAL_UV );
    vec2 duv_dy = dFdy( TILES3D_NORMAL_UV );

    float det = duv_dx.x * duv_dy.y - duv_dy.x * duv_dx.y;
    if ( abs( det ) > 1.0e-12 ) {
        vec3 tangent = ( duv_dy.y * dp_dx - duv_dx.y * dp_dy ) / det;
        tangent = tangent - normal_gocs * dot( normal_gocs, tangent );
        if ( dot( tangent, tangent ) > 1.0e-20 ) {
            tangent = normalize( tangent );
            vec3 bitangent = cross( normal_gocs, tangent );
            vec3 sampled = texture( u_normal_map, TILES3D_NORMAL_UV ).xyz * 2.0 - 1.0;
            sampled.xy *= u_normal_scale;
            normal_gocs = normalize( sampled.x * tangent + sampled.y * bitangent + sampled.z * normal_gocs );
        }
    }
#endif

    // 法線マップで傾けた後の法線ごと反転する (接空間の 3 軸をすべて反転するのと同じ)
    return tiles3d_facingNormal( normal_gocs );
}
#endif


#ifdef OCCLUSION_MAP
// glTF: 適用後の遮蔽 = 1 - strength × (1 - occlusionTexture.r)
float tiles3d_occlusion()
{
    float sampled = texture( u_occlusion_map, TILES3D_OCCLUSION_UV ).r;
    return 1.0 - u_occlusion_strength * ( 1.0 - sampled );
}
#endif


// 遮蔽率の適用サイトはこのマクロで引く。フック variant はマップの有無に
// 関わらず MaterialInputs.occlusion (main が設定するグローバル) を使う。
#if defined(HAS_MATERIAL_HOOK)
float mapray_hook_occlusion;
#define TILES3D_HAS_OCCLUSION
#define TILES3D_OCCLUSION mapray_hook_occlusion
#elif defined(OCCLUSION_MAP)
#define TILES3D_HAS_OCCLUSION
#define TILES3D_OCCLUSION tiles3d_occlusion()
#endif


#ifdef PBR_FACTORS
// metallicRoughnessTexture は B=metallic, G=roughness で、値は線形。
vec2 tiles3d_metallicRoughness()
{
    vec2 mr = vec2( u_metallic, u_roughness );

#ifdef METALLIC_ROUGHNESS_MAP
    vec4 sampled = texture( u_metallic_roughness_map, TILES3D_METALLIC_ROUGHNESS_UV );
    mr *= vec2( sampled.b, sampled.g );
#endif

    return clamp( mr, vec2( 0.0 ), vec2( 1.0 ) );
}


#ifdef HAS_NORMAL
// glTF 2.0 Appendix B: ior=1.5 → f0=0.04。
const float TILES3D_DIELECTRIC_F0 = MAPRAY_DIELECTRIC_F0;

// Appendix B: α=0 は GGX が 0 除算になるのでクランプする。
const float TILES3D_MIN_ALPHA = 1.0e-4;


// Karis 2014 EnvBRDFApprox (common/pbr_brdf.glsl)。grazing で A<0/B>1 になるので丸める。
vec2 tiles3d_envBRDF( float NdotV, float roughness )
{
    return clamp( mapray_env_brdf_approx( NdotV, roughness ), 0.0, 1.0 );
}


// glTF-Sample-Renderer getIBLGGXFresnel + Fdez-Aguera 2019。分母は 0.428 以上で 0 除算しない。
vec3 tiles3d_iblGGXFresnel( vec3 f0, vec2 f_ab, float NdotV, float roughness )
{
    vec3  Fr     = max( vec3( 1.0 - roughness ), f0 ) - f0;
    vec3  k_S    = f0 + Fr * pow( 1.0 - NdotV, MAPRAY_SCHLICK_EXPONENT );
    vec3  FssEss = k_S * f_ab.x + f_ab.y;
    float Ems    = 1.0 - ( f_ab.x + f_ab.y );
    vec3  F_avg  = f0 + ( 1.0 - f0 ) * MAPRAY_FRESNEL_HEMISPHERE_AVERAGE;
    vec3  FmsEms = Ems * FssEss * F_avg / ( 1.0 - F_avg * Ems );
    return FssEss + FmsEms;
}


// 直射 albedo − 環境 albedo。各経路が直射成分に掛けて加算する。
vec3 tiles3d_direct_excess;


// 直射と環境で albedo を分ける (punctual BRDF は光源方向が要り、環境は積分になるため)。A = π × material (経路の M が 1/π を持つ)。
// 一様環境・太陽 1 灯・N·x の 0 クランプは glTF 2.0 Appendix B からの簡略化。
void tiles3d_pbrAlbedo( vec3 albedo_linear, vec3 normal_gocs, vec2 metallic_roughness,
                             out vec3 ambient_albedo, out vec3 direct_albedo )
{
    float metallic  = metallic_roughness.x;
    float roughness = metallic_roughness.y;

    // GOCS 同士の引き算は fp32 の ulp 0.5m で視線が画素ごとにジッタするため view 空間で作る
    vec3 view_dir  = normalize( u_view_to_gocs_rot * normalize( -v_view_position ) );
    vec3 light_dir = u_sun_dir_gocs;
    vec3 half_dir  = normalize( view_dir + light_dir );

    float NdotL = clamp( dot( normal_gocs, light_dir ), 0.0, 1.0 );
    float NdotV = clamp( dot( normal_gocs, view_dir  ), 0.0, 1.0 );
    float VdotH = clamp( dot( view_dir,    half_dir  ), 0.0, 1.0 );
    float NdotH = dot( normal_gocs, half_dir );

    float alpha = max( roughness * roughness, TILES3D_MIN_ALPHA );

    // D と V は common/pbr_brdf.glsl。仕様の χ⁺(H·L)·χ⁺(H·V) は H が L と V の二等分線である限り常に 1
    // (V·(L+V) = V·L + 1 ≥ 0) なので項として持たない。
    float specular_brdf = mapray_V_GGX( alpha, NdotL, NdotV ) * mapray_D_GGX( alpha, NdotH );

    // Schlick。f90 = 1 (grazing 角の反射率はどの物質でも白へ漸近する)。
    vec3  f_dielectric = mapray_F_schlick( vec3( TILES3D_DIELECTRIC_F0 ), 1.0, VdotH );
    vec3  f_metal      = mapray_F_schlick( albedo_linear, 1.0, VdotH );

    // 環境光: 定数環境へ縮約した split-sum IBL。f_ab は f0 に依らないので誘電体と金属で 1 回だけ引く。
    vec2 f_ab             = tiles3d_envBRDF( NdotV, roughness );
    vec3 f_env_dielectric = tiles3d_iblGGXFresnel( vec3( TILES3D_DIELECTRIC_F0 ), f_ab, NdotV, roughness );
    vec3 f_env_metal      = tiles3d_iblGGXFresnel( albedo_linear, f_ab, NdotV, roughness );

    ambient_albedo = mix( mix( albedo_linear, vec3( 1.0 ), f_env_dielectric ),
                          f_env_metal, metallic );

    // 直射光は material = (1-m)·mix( baseColor/π, νD, F(0.04) ) + m·F(baseColor)·νD を、拡散 (1-m)·(1-F(0.04))·baseColor/π と鏡面 ((1-m)·F(0.04) + m·F(baseColor))·νD に展開し、π を掛けて実効 albedo にする。
    direct_albedo  = ( 1.0 - metallic ) * ( 1.0 - f_dielectric ) * albedo_linear
                   + MAPRAY_PI * specular_brdf * mix( f_dielectric, f_metal, metallic );
}
#endif  // HAS_NORMAL


// 自己発光。テクスチャは sRGB なので線形化してから係数を掛ける。
vec3 tiles3d_emissive()
{
    vec3 emissive = u_emissive;

#ifdef EMISSIVE_MAP
    emissive *= pow( texture( u_emissive_map, TILES3D_EMISSIVE_UV ).rgb, vec3( 2.2 ) );
#endif

    return emissive;
}
#endif


// 時刻非依存の固定ライティング。b3d_basic.frag の b3d_offlike_color と同じ式で、
// 太陽方向は使わず視点座標系 +Z の固定光 (MAPRAY_OFF_LIGHT_SHARE) と法線だけで陰影を付ける。
// ATMOSPHERE_OFF と大気ライティング無効 (大気なし・環境 OFF・LDR 直描画) のフォールバック。
// 法線無し (Google PRT 等) は陰影を付けないが、影は正対面 (N.z = 1) として掛ける。鏡面は太陽の項なのでこの経路には無い。
// shadow_vis は CSM 影の可視性で固定光の項にだけ掛かる (環境光の項は影でも残る)。
// additive は陰影を受けない線形の加算項 (自己発光と局所光源)。
vec3 tiles3d_offlike_color( vec3 albedo_linear, float shadow_vis, vec3 additive )
{
#ifdef HAS_NORMAL
    vec3 normal = normalize( u_gocs_to_view_rot * TILES3D_SHADING_NORMAL );
    float dlit = normal.z * MAPRAY_OFF_LIGHT_SHARE * shadow_vis + MAPRAY_OFF_AMBIENT_SHARE;
#else
    float dlit = MAPRAY_OFF_LIGHT_SHARE * shadow_vis + MAPRAY_OFF_AMBIENT_SHARE;
#endif
#ifdef TILES3D_HAS_OCCLUSION
    dlit *= TILES3D_OCCLUSION;
#endif
    // glTF の色は線形で持っているので、表示色 (sRGB) へ戻してから陰影を掛ける。
    vec3 display = pow( albedo_linear, vec3( 1.0 / 2.2 ) );
    // LDR 直描画 (大気なし) は表示色に陰影を直接掛ける。additive は負の光度で負になるので符号を保って写す (b3d_offlike_color と同じ)。
    if ( u_ldr_output ) {
        return display * dlit + sign( additive ) * pow( abs( additive ), vec3( 1.0 / 2.2 ) );
    }
    // HDR FBO へは線形のシーン単位で書く。大気が無いときの表示色は LDR 直描画と同じ (mapray_display_to_scene)。
    return mapray_display_to_scene( display * dlit, albedo_linear * dlit, u_inv_ldr_exposure ) + additive;
}


#ifdef HAS_PUNCTUAL
// ライトグリッド (common/punctual.glsl) が呼ぶ表面 BRDF。
// GLSL 関数はローカルを捕捉できないため、main が設定するグローバル経由で渡す。
vec3 mapray_punctual_diffuse;
#ifdef TILES3D_PBR_SPECULAR
float mapray_punctual_metallic;
float mapray_punctual_alpha;
vec3  mapray_punctual_f_metal;   // 金属の F0 = baseColor (glTF 2.0 Appendix B)
#endif


// 太陽経路 tiles3d_pbrAlbedo と同じ BRDF (common/pbr_brdf.glsl)
vec3 mapray_punctual_brdf( vec3 N, vec3 V, vec3 L )
{
    float NdotL = clamp( dot( N, L ), 0.0, 1.0 );
    if ( NdotL <= 0.0 ) return vec3( 0.0 );

#ifdef TILES3D_PBR_SPECULAR
    vec3  half_dir = normalize( L + V );
    float NdotV = clamp( dot( N, V ), 0.0, 1.0 );
    float VdotH = clamp( dot( V, half_dir ), 0.0, 1.0 );
    float NdotH = dot( N, half_dir );

    float specular_brdf = mapray_V_GGX( mapray_punctual_alpha, NdotL, NdotV ) * mapray_D_GGX( mapray_punctual_alpha, NdotH );
    vec3  f_dielectric  = mapray_F_schlick( vec3( TILES3D_DIELECTRIC_F0 ), 1.0, VdotH );
    vec3  f_metal       = mapray_F_schlick( mapray_punctual_f_metal, 1.0, VdotH );

    vec3 diffuse_term  = ( 1.0 - mapray_punctual_metallic ) * ( vec3( 1.0 ) - f_dielectric )
                       * mapray_punctual_diffuse / MAPRAY_PI;
    vec3 specular_term = specular_brdf * mix( f_dielectric, f_metal, mapray_punctual_metallic );
    return NdotL * ( diffuse_term + specular_term );
#else
    return NdotL * mapray_punctual_diffuse / MAPRAY_PI;
#endif
}
#endif


#ifdef HAS_MATERIAL_HOOK_FINAL
// materialFinal に書き込む直前の色を渡し、書き換えた色を返す。LOD の入力とインスタンス属性は 3D Tiles では 0
vec4 tiles3d_hookFinal( vec4 color )
{
    FinalInputs f;
    f.color        = color.rgb;
    f.alpha        = color.a;
    f.position     = v_view_position;
    MAPRAY_HOOK_FILL_FINAL_INPUTS( f );
    materialFinal( f );
    return vec4( f.color, f.alpha );
}
#endif


void
main()
{
    // glTF は baseColorFactor と COLOR_0 を線形、baseColorTexture を sRGB と定める。
    // 掛け合わせてから一括で decode すると、線形の 2 つにまでガンマが掛かる。
    vec4 color = u_base_color;

#ifdef TEXTURE
    vec4 base_tex = texture( u_teximage, TILES3D_BASE_COLOR_UV );
    color.rgb *= pow( base_tex.rgb, vec3( 2.2 ) );
    color.a   *= u_ignore_texture_alpha > 0.5 ? 1.0 : base_tex.a;
#endif

#ifdef VERTEX_COLOR
    // COLOR_0 が VEC3 のとき、GL は 4 成分目を 1 で埋める
    color.rgb *= v_vertex_color.rgb;
    color.a   *= u_ignore_texture_alpha > 0.5 ? 1.0 : v_vertex_color.a;
#endif

    // glTF alphaMode=MASK。閾値未満は破棄し、残りは不透明にする。
    // alpha を残すと、フレームバッファの alpha やブレンドで透けてしまう。スタイルの alpha はこの後で掛ける。
    if ( u_alpha_cutoff > 0.0 ) {
        if ( color.a < u_alpha_cutoff ) {
            discard;
        }
        color.a = 1.0;
    }

#ifdef FEATURE_STYLE
    int   fs_fid = int( v_feature_id + 0.5 );
    int   fs_w   = textureSize( u_feature_style, 0 ).x;   // 折り返し幅
    ivec2 fs_uv  = ivec2( fs_fid % fs_w, fs_fid / fs_w );
    vec4 feature_style = texelFetch( u_feature_style, fs_uv, 0 );
    if ( feature_style.a <= 0.0 ) {
        discard;
    }
    if ( ( u_style_alpha_pass == 1 && feature_style.a < 1.0 ) || ( u_style_alpha_pass == 2 && feature_style.a >= 1.0 ) ) {
        discard;
    }
    // スタイルの色は利用者が指定した表示色なので sRGB として decode する。
    vec3 style_rgb = pow( feature_style.rgb, vec3( 2.2 ) );
#if defined( FEATURE_STYLE_HIGHLIGHT )
    color = vec4( color.rgb * style_rgb, color.a * feature_style.a );
#elif defined( FEATURE_STYLE_MIX )
    color = vec4( mix( color.rgb, style_rgb, u_style_blend_amount ), color.a * feature_style.a );
#else
    color = vec4( style_rgb, feature_style.a );
#endif
#endif

    vec3 albedo_linear = color.rgb;
#ifndef ATMOSPHERE_OFF
    // 反射率の上限で頭打ちにする。大気が照らす経路だけに掛ける (固定ライティングに掛けると大気を使わないときの色が変わる)。
    if ( u_atmosphere_active ) {
        albedo_linear = min( albedo_linear, vec3( u_building_reflectance_limit ) );
    }
#endif
    vec3 out_color;

#if defined(HAS_PUNCTUAL) && !defined(HAS_MATERIAL_HOOK)
    // 直射拡散色は PBR の環境用置換 (pbr_ambient_albedo) が入る前の baseColor
    mapray_punctual_diffuse = albedo_linear;
#endif

#ifdef TILES3D_NEED_SHADING_NORMAL
    tiles3d_shading_normal = tiles3d_shadingNormal();
#endif

#ifdef PBR_FACTORS
    vec2 metallic_roughness = tiles3d_metallicRoughness();
#endif

#ifdef HAS_MATERIAL_HOOK
    // フック: サンプル済みの入力を渡し、書き換え結果を以降のライティングが消費する。
    // metallic / roughness は PBR 係数を持つ variant でのみ描画に反映される。
    MaterialInputs mapray_hook_inputs;
    mapray_hook_inputs.baseColor = vec4( albedo_linear, color.a );
#ifdef PBR_FACTORS
    mapray_hook_inputs.metallic  = metallic_roughness.x;
    mapray_hook_inputs.roughness = metallic_roughness.y;
    mapray_hook_inputs.emissive  = tiles3d_emissive();
#else
    mapray_hook_inputs.metallic  = 1.0;
    mapray_hook_inputs.roughness = 1.0;
    mapray_hook_inputs.emissive  = vec3( 0.0 );
#endif
#ifdef HAS_NORMAL
    mapray_hook_inputs.normal    = TILES3D_SHADING_NORMAL;
#else
    mapray_hook_inputs.normal    = normalize( v_gocs_position );
#endif
#ifdef OCCLUSION_MAP
    mapray_hook_inputs.occlusion = tiles3d_occlusion();
#else
    mapray_hook_inputs.occlusion = 1.0;
#endif
    mapray_hook_inputs.position  = v_view_position;
    mapray_hook_inputs.altitude  = length( v_gocs_position ) - mapray_hook_earth_radius;
    mapray_hook_inputs.texcoord  = v_texcoord;
    MAPRAY_HOOK_FILL_MATERIAL_INPUTS( mapray_hook_inputs );
#ifdef HAS_MATERIAL_HOOK_MATERIAL
    material( mapray_hook_inputs );
#endif
    albedo_linear = mapray_hook_inputs.baseColor.rgb;
    color.a       = mapray_hook_inputs.baseColor.a;
#ifdef PBR_FACTORS
    metallic_roughness = clamp( vec2( mapray_hook_inputs.metallic, mapray_hook_inputs.roughness ),
                                vec2( 0.0 ), vec2( 1.0 ) );
#endif
#ifdef TILES3D_NEED_SHADING_NORMAL
    tiles3d_shading_normal = normalize( mapray_hook_inputs.normal );
#endif
    mapray_hook_occlusion = mapray_hook_inputs.occlusion;
#ifdef HAS_PUNCTUAL
    mapray_punctual_diffuse = albedo_linear;
#endif
#endif

    // CSM 影の可視性 (1.0=光が届く / 0.0=影)。有効時のみサンプルする。
    // 法線は normal-offset bias で幾何の面から参照点をずらすのに使うので、法線マップとフックの前の頂点法線を渡す。
    // 裏面で反転しないと、日の当たる裏面では参照点が面の奥へずれて、その面が自分の影に入る。
    // 法線を持たないタイル (Google PRT 等) は 1 引数版 (bias 無効) を呼ぶ。
    float csm_vis = 1.0;
#ifndef SHADOW_STUB
    if ( u_shadow_enabled ) {
#ifdef HAS_NORMAL
        csm_vis = csmSampleVisibility( v_view_position, tiles3d_facingNormal( normalize( v_gocs_normal ) ) );
#else
        csm_vis = csmSampleVisibility( v_view_position );
#endif
        // 影デバッグ可視化 (サンプリングが効いているかの確認用)。
        if ( u_shadowDebug == 1 ) {
            frag_color = vec4( vec3( csm_vis ), 1.0 );
            return;
        }
        else if ( u_shadowDebug == 2 ) {
            frag_color = vec4( csmCascadeDebugColor( -v_view_position.z ), 1.0 );
            return;
        }
    }
#endif

#ifdef PBR_FACTORS
#if defined(HAS_PUNCTUAL) && defined(TILES3D_PBR_SPECULAR)
    mapray_punctual_metallic = metallic_roughness.x;
    mapray_punctual_alpha    = max( metallic_roughness.y * metallic_roughness.y, TILES3D_MIN_ALPHA );
    mapray_punctual_f_metal  = albedo_linear;
#endif
#ifdef TILES3D_PBR_SPECULAR
    // in と out に同じ変数を渡さない (GLSL の引数エイリアスは未定義)。
    vec3 pbr_ambient_albedo;
    vec3 pbr_direct_albedo;
    tiles3d_pbrAlbedo( albedo_linear, TILES3D_SHADING_NORMAL, metallic_roughness,
                            pbr_ambient_albedo, pbr_direct_albedo );
    albedo_linear              = pbr_ambient_albedo;
    tiles3d_direct_excess = pbr_direct_albedo - pbr_ambient_albedo;
#else
    // 法線無しでは微小面が決まらず鏡面を落とせない。金属は環境光の下で黒く潰れる。
    albedo_linear *= 1.0 - metallic_roughness.x;
#endif
#endif

#ifdef HAS_MATERIAL_HOOK
    vec3 emissive = mapray_hook_inputs.emissive;
#elif defined( PBR_FACTORS )
    vec3 emissive = tiles3d_emissive();
#else
    const vec3 emissive = vec3( 0.0 );
#endif
    // 陰影と影を受けない線形の加算項。自己発光は照明と遮蔽の後に足す。
    vec3 additive = emissive;
#ifdef HAS_PUNCTUAL
    // 局所光源に太陽向けの大気減光を掛けるのは二重減衰のため AP 合成の外側で加算する
    additive += mapray_evaluate_punctual( u_gocs_to_view_rot * TILES3D_SHADING_NORMAL,
                                          normalize( -v_view_position ),
                                          v_view_position );
#endif

#ifdef ATMOSPHERE_OFF
    out_color = tiles3d_offlike_color( albedo_linear, csm_vis, additive );
#else
    // u_atmosphere_active は HDR パイプラインが張られるフレームでしか真にならない
    // (AtmosphereLighting.isAtmosphereLightingEnabled) ので、照明した値は線形のまま書く。
    if ( u_atmosphere_active ) {
#ifdef HAS_NORMAL
        vec3 normal_gocs = TILES3D_SHADING_NORMAL;
#else
        // 法線の無いメッシュ (Google PRT 等) は天頂を法線の代わりにする (点群と同じ)
        vec3 normal_gocs = normalize( v_gocs_position );
#endif
        // SIMPLE は PHYSICAL から空気遠近の合成だけを除いたもの (明るさの尺度は同じ)
        MaprayIrradiance E = mapray_irradiance( normal_gocs, v_gocs_position );
#ifdef TILES3D_HAS_OCCLUSION
        // AO は天球半球の可視率なので天空光にだけ乗算する (直接光の遮蔽はシャドウマップが担う)
        float sky_vis = TILES3D_OCCLUSION;
#else
        const float sky_vis = 1.0;
#endif
        // シャドウはシャドウマップをベイクした光源の直接光にだけ掛かり、AP 合成の前に入る (空気遠近の inscatter は遮蔽されない)。
        // V_sky = 0 で空の項を外し、太陽と月の直射だけを取り出す。
        vec3 e_direct = mapray_shadowed_irradiance( E, csm_vis, 0.0 );
        vec3 e_sky    = E.sky * sky_vis;
        out_color = mapray_lambert( albedo_linear, e_direct + e_sky );
#ifdef TILES3D_PBR_SPECULAR
        // 鏡面を含む反射率の超過分は直射にだけ掛かる (環境光は定数環境へ縮約した反射率で済んでいる)
        out_color += mapray_lambert( tiles3d_direct_excess, e_direct );
#endif
        // AP 合成前の線形の照明値をそのまま出す (影の中と日向の比を線形のまま読むため)
        if ( u_shadowDebug == 3 ) {
            frag_color = vec4( out_color, 1.0 );
            return;
        }
#ifndef ATMOSPHERE_SIMPLE
        // 入力は線形化済みなので、二重ガンマを避けるため線形版の合成関数を使う。
        out_color = mapray_atmosphere_compose_AP_linear( out_color, v_gocs_position );
#endif
        out_color += additive;
    }
    else {
        // viewer.atmosphere 未設定または環境シェーダー OFF では固定ライティングにする。
        out_color = tiles3d_offlike_color( albedo_linear, csm_vis, additive );
    }
#endif

#ifdef HAS_MATERIAL_HOOK_FINAL
    frag_color = tiles3d_hookFinal( vec4( out_color, color.a ) );
#else
    frag_color = vec4( out_color, color.a );
#endif
}
