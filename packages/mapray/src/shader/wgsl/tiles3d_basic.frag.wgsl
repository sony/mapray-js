// 3D Tiles (tiles3d_basic.frag の WGSL 実装)。反射色は線形化してから計算する。ライティングモードはプリアンブルの #define で切り替える。
// テクスチャは TEXCOORD_0、*_UV1 のものは TEXCOORD_1 を参照する。vert と同じ条件に保つ。bool の uniform は u32 で受ける。
// フックの構造体・差し込み点の #define・ユーザー関数は MaterialHook.fragmentShaderBlock が前置する

#include "common/frag_coord.wgsl"
#include "common/csm_shadow.wgsl"
#include "common/pbr_brdf.wgsl"
#include "common/ldr_output.wgsl"
#include "common/atmosphere_ground.wgsl"
#ifdef HAS_PUNCTUAL
#include "common/punctual.wgsl"
#endif
#ifdef FEATURE_STYLE
#include "common/feature_style.wgsl"
#endif

#if defined(TEXTURE) || defined(METALLIC_ROUGHNESS_MAP) || defined(NORMAL_MAP) || defined(OCCLUSION_MAP) || defined(EMISSIVE_MAP) || defined(HAS_MATERIAL_HOOK)
#define TILES3D_TEXCOORD
#endif
#if defined(BASE_COLOR_UV1) || defined(METALLIC_ROUGHNESS_UV1) || defined(NORMAL_UV1) || defined(OCCLUSION_UV1) || defined(EMISSIVE_UV1)
#define TILES3D_TEXCOORD1
#endif

// 鏡面ローブを評価できるバリアント (法線が要る)
#if defined(PBR_FACTORS) && defined(HAS_NORMAL)
#define TILES3D_PBR_SPECULAR
#endif

struct Tiles3DFragment {
    @builtin(position)     position      : vec4<f32>,
    @builtin(front_facing) front_facing  : bool,
    @location(0)           gocs_position : vec3<f32>,
    @location(1)           view_position : vec3<f32>,
#ifdef TILES3D_TEXCOORD
    @location(2)           texcoord      : vec2<f32>,
#endif
#ifdef TILES3D_TEXCOORD1
    @location(3)           texcoord1     : vec2<f32>,
#endif
#ifdef HAS_NORMAL
    @location(4)           gocs_normal   : vec3<f32>,
#endif
#ifdef VERTEX_COLOR
    @location(5)           vertex_color  : vec4<f32>,
#endif
#ifdef FEATURE_STYLE
    @location(6) @interpolate(flat) feature_id : f32,
#endif
#ifdef NORMAL_MAP
    @location(7)           gocs_offset   : vec3<f32>,
#endif
#ifdef MAPRAY_HOOK_CUSTOM0
    @location(8)           hook_custom0  : vec4<f32>,
#endif
#ifdef MAPRAY_HOOK_CUSTOM1
    @location(9)           hook_custom1  : vec4<f32>,
#endif
};


// `@builtin(position)` (原点が左上)。フックの frag_coord が読む
var<private> mapray_frag_position : vec4<f32>;
// フックの custom0/1 (MaterialHook の入力構造体のマクロが読む)
#ifdef MAPRAY_HOOK_CUSTOM0
var<private> v_hook_custom0 : vec4<f32>;
#endif
#ifdef MAPRAY_HOOK_CUSTOM1
var<private> v_hook_custom1 : vec4<f32>;
#endif


#ifdef TEXTURE_TRANSFORM
#include "common/tiles3d_uv_transform.wgsl"
#endif

#ifdef TEXTURE
fn tiles3d_base_color_uv( in : Tiles3DFragment ) -> vec2<f32>
{
#ifdef BASE_COLOR_UV1
    let uv = in.texcoord1;
#else
    let uv = in.texcoord;
#endif
#ifdef TEXTURE_TRANSFORM
    return tiles3d_transform_uv( uv, u_draw.u_base_color_uv_xform, u_draw.u_base_color_uv_offset );
#else
    return uv;
#endif
}
#endif

#ifdef METALLIC_ROUGHNESS_MAP
fn tiles3d_metallic_roughness_uv( in : Tiles3DFragment ) -> vec2<f32>
{
#ifdef METALLIC_ROUGHNESS_UV1
    let uv = in.texcoord1;
#else
    let uv = in.texcoord;
#endif
#ifdef TEXTURE_TRANSFORM
    return tiles3d_transform_uv( uv, u_draw.u_metallic_roughness_uv_xform, u_draw.u_metallic_roughness_uv_offset );
#else
    return uv;
#endif
}
#endif

#ifdef NORMAL_MAP
fn tiles3d_normal_uv( in : Tiles3DFragment ) -> vec2<f32>
{
#ifdef NORMAL_UV1
    let uv = in.texcoord1;
#else
    let uv = in.texcoord;
#endif
#ifdef TEXTURE_TRANSFORM
    return tiles3d_transform_uv( uv, u_draw.u_normal_uv_xform, u_draw.u_normal_uv_offset );
#else
    return uv;
#endif
}
#endif

#ifdef OCCLUSION_MAP
fn tiles3d_occlusion_uv( in : Tiles3DFragment ) -> vec2<f32>
{
#ifdef OCCLUSION_UV1
    let uv = in.texcoord1;
#else
    let uv = in.texcoord;
#endif
#ifdef TEXTURE_TRANSFORM
    return tiles3d_transform_uv( uv, u_draw.u_occlusion_uv_xform, u_draw.u_occlusion_uv_offset );
#else
    return uv;
#endif
}
#endif

#ifdef EMISSIVE_MAP
fn tiles3d_emissive_uv( in : Tiles3DFragment ) -> vec2<f32>
{
#ifdef EMISSIVE_UV1
    let uv = in.texcoord1;
#else
    let uv = in.texcoord;
#endif
#ifdef TEXTURE_TRANSFORM
    return tiles3d_transform_uv( uv, u_draw.u_emissive_uv_xform, u_draw.u_emissive_uv_offset );
#else
    return uv;
#endif
}
#endif


#ifdef HAS_NORMAL
// glTF の doubleSided は、裏面の法線を反転してから陰影を計算する。反転しないと、裏から見た面は光源の反対を向き、
// 固定ライティングでは真っ黒になる。片面マテリアルは背面をカリングするので、ここに来るのは表面だけ
fn tiles3d_facing_normal( normal : vec3<f32>, front_facing : bool ) -> vec3<f32>
{
    return select( -normal, normal, front_facing );
}


// 陰影用の法線は main で一度求め、各ライティング経路で共有する。
var<private> tiles3d_shading_normal : vec3<f32>;

fn tiles3d_shading_normal_of( in : Tiles3DFragment ) -> vec3<f32>
{
    var normal_gocs = normalize( in.gocs_normal );

#ifdef NORMAL_MAP
    // TANGENT 属性は worker が運ばないので、接空間を画面微分から作る。UV が退化したピクセル (det≈0) では接空間が定まらず、頂点法線のまま使う。
    // サンプルは分岐の外で取る (分岐の中の textureSample は WGSL の一様性の検査が通らない)
    let normal_uv = tiles3d_normal_uv( in );
    var sampled = textureSample( u_normal_map, u_normal_map_sampler, normal_uv ).xyz * 2.0 - 1.0;
    let dp_dx  = dpdx( in.gocs_offset );
    let dp_dy  = dpdy( in.gocs_offset );
    let duv_dx = dpdx( normal_uv );
    let duv_dy = dpdy( normal_uv );

    let det = duv_dx.x * duv_dy.y - duv_dy.x * duv_dx.y;
    if ( abs( det ) > 1.0e-12 ) {
        var tangent = ( duv_dy.y * dp_dx - duv_dx.y * dp_dy ) / det;
        tangent = tangent - normal_gocs * dot( normal_gocs, tangent );
        if ( dot( tangent, tangent ) > 1.0e-20 ) {
            tangent = normalize( tangent );
            let bitangent = cross( normal_gocs, tangent );
            sampled = vec3<f32>( sampled.xy * u_draw.u_normal_scale, sampled.z );
            normal_gocs = normalize( sampled.x * tangent + sampled.y * bitangent + sampled.z * normal_gocs );
        }
    }
#endif

    // 法線マップで傾けた後の法線ごと反転する (接空間の 3 軸をすべて反転するのと同じ)
    return tiles3d_facing_normal( normal_gocs, in.front_facing );
}
#endif


#ifdef OCCLUSION_MAP
// glTF: 適用後の遮蔽 = 1 - strength × (1 - occlusionTexture.r)
fn tiles3d_occlusion( in : Tiles3DFragment ) -> f32
{
    let sampled = textureSample( u_occlusion_map, u_occlusion_map_sampler, tiles3d_occlusion_uv( in ) ).r;
    return 1.0 - u_draw.u_occlusion_strength * ( 1.0 - sampled );
}
#endif


#ifdef PBR_FACTORS
// metallicRoughnessTexture は B=metallic, G=roughness で、値は線形
fn tiles3d_metallic_roughness( in : Tiles3DFragment ) -> vec2<f32>
{
    var mr = vec2<f32>( u_draw.u_metallic, u_draw.u_roughness );
#ifdef METALLIC_ROUGHNESS_MAP
    let sampled = textureSample( u_metallic_roughness_map, u_metallic_roughness_map_sampler, tiles3d_metallic_roughness_uv( in ) );
    mr *= vec2<f32>( sampled.b, sampled.g );
#endif
    return clamp( mr, vec2<f32>( 0.0 ), vec2<f32>( 1.0 ) );
}


// 自己発光。テクスチャは sRGB なので線形化してから係数を掛ける
fn tiles3d_emissive( in : Tiles3DFragment ) -> vec3<f32>
{
    var emissive = u_draw.u_emissive;
#ifdef EMISSIVE_MAP
    emissive *= pow( textureSample( u_emissive_map, u_emissive_map_sampler, tiles3d_emissive_uv( in ) ).rgb, vec3<f32>( 2.2 ) );
#endif
    return emissive;
}


#ifdef TILES3D_PBR_SPECULAR
// glTF 2.0 Appendix B: ior=1.5 → f0=0.04
const TILES3D_DIELECTRIC_F0 : f32 = MAPRAY_DIELECTRIC_F0;

// Appendix B: α=0 は GGX が 0 除算になるのでクランプする
const TILES3D_MIN_ALPHA : f32 = 1.0e-4;


// Karis 2014 EnvBRDFApprox (common/pbr_brdf.wgsl)。grazing で A<0/B>1 になるので丸める
fn tiles3d_env_brdf( NdotV : f32, roughness : f32 ) -> vec2<f32>
{
    return clamp( mapray_env_brdf_approx( NdotV, roughness ), vec2<f32>( 0.0 ), vec2<f32>( 1.0 ) );
}


// glTF-Sample-Renderer getIBLGGXFresnel + Fdez-Aguera 2019。分母は 0.428 以上で 0 除算しない
fn tiles3d_ibl_ggx_fresnel( f0 : vec3<f32>, f_ab : vec2<f32>, NdotV : f32, roughness : f32 ) -> vec3<f32>
{
    let Fr     = max( vec3<f32>( 1.0 - roughness ), f0 ) - f0;
    let k_S    = f0 + Fr * pow( 1.0 - NdotV, MAPRAY_SCHLICK_EXPONENT );
    let FssEss = k_S * f_ab.x + f_ab.y;
    let Ems    = 1.0 - ( f_ab.x + f_ab.y );
    let F_avg  = f0 + ( 1.0 - f0 ) * MAPRAY_FRESNEL_HEMISPHERE_AVERAGE;
    let FmsEms = Ems * FssEss * F_avg / ( 1.0 - F_avg * Ems );
    return FssEss + FmsEms;
}


struct Tiles3DPbrAlbedo {
    ambient : vec3<f32>,
    direct  : vec3<f32>,
};


// 直射と環境で albedo を分ける (punctual BRDF は光源方向が要り、環境は積分になるため)。A = π × material (経路の M が 1/π を持つ)。
// 一様環境・太陽 1 灯・N·x の 0 クランプは glTF 2.0 Appendix B からの簡略化
fn tiles3d_pbr_albedo( albedo_linear : vec3<f32>, normal_gocs : vec3<f32>, metallic_roughness : vec2<f32>, view_position : vec3<f32> ) -> Tiles3DPbrAlbedo
{
    let metallic  = metallic_roughness.x;
    let roughness = metallic_roughness.y;

    // GOCS の f32 では値の刻みが約 0.5 m になり、ピクセルごとの視線方向がぶれるため、視点座標系で求める。
    let view_dir  = normalize( u_view.u_view_to_gocs_rot * normalize( -view_position ) );
    let light_dir = u_atmosphere.u_sun_dir_gocs;
    let half_dir  = normalize( view_dir + light_dir );

    let NdotL = clamp( dot( normal_gocs, light_dir ), 0.0, 1.0 );
    let NdotV = clamp( dot( normal_gocs, view_dir  ), 0.0, 1.0 );
    let VdotH = clamp( dot( view_dir,    half_dir  ), 0.0, 1.0 );
    let NdotH = dot( normal_gocs, half_dir );

    let alpha = max( roughness * roughness, TILES3D_MIN_ALPHA );

    // D と V は common/pbr_brdf.wgsl。仕様の χ⁺(H·L)·χ⁺(H·V) は H が L と V の二等分線である限り常に 1 なので項として持たない
    let specular_brdf = mapray_V_GGX( alpha, NdotL, NdotV ) * mapray_D_GGX( alpha, NdotH );

    // Schlick。f90 = 1 (grazing 角の反射率はどの物質でも白へ漸近する)
    let f_dielectric = mapray_F_schlick( vec3<f32>( TILES3D_DIELECTRIC_F0 ), 1.0, VdotH );
    let f_metal      = mapray_F_schlick( albedo_linear, 1.0, VdotH );

    // 環境光: 定数環境へ縮約した split-sum IBL。f_ab は f0 に依らないので誘電体と金属で 1 回だけサンプリングする
    let f_ab             = tiles3d_env_brdf( NdotV, roughness );
    let f_env_dielectric = tiles3d_ibl_ggx_fresnel( vec3<f32>( TILES3D_DIELECTRIC_F0 ), f_ab, NdotV, roughness );
    let f_env_metal      = tiles3d_ibl_ggx_fresnel( albedo_linear, f_ab, NdotV, roughness );

    var out : Tiles3DPbrAlbedo;
    out.ambient = mix( mix( albedo_linear, vec3<f32>( 1.0 ), f_env_dielectric ), f_env_metal, metallic );
    // 直射光は material = (1-m)·mix( baseColor/π, νD, F(0.04) ) + m·F(baseColor)·νD を、拡散 (1-m)·(1-F(0.04))·baseColor/π と
    // 鏡面 ((1-m)·F(0.04) + m·F(baseColor))·νD に展開し、π を掛けて実効 albedo にする
    out.direct  = ( 1.0 - metallic ) * ( 1.0 - f_dielectric ) * albedo_linear
                + MAPRAY_PI * specular_brdf * mix( f_dielectric, f_metal, metallic );
    return out;
}
#endif  // TILES3D_PBR_SPECULAR
#endif  // PBR_FACTORS


// 時刻非依存の固定ライティング。b3d_basic.frag.wgsl の b3d_offlike_color と同じ式で、
// 太陽方向は使わず視点座標系 +Z の固定光 (MAPRAY_OFF_LIGHT_SHARE) と法線だけで陰影を付ける。
// ATMOSPHERE_OFF と大気ライティング無効 (大気なし・環境 OFF・LDR 直描画) のフォールバック。
// 法線無し (フォトグラメトリデータ等) は陰影を付けないが、影は正対面 (N.z = 1) として掛ける。鏡面は太陽の項なのでこの経路には無い。
// shadow_vis は CSM 影の可視性で固定光の項にだけ掛かる (環境光の項は影でも残る)。occlusion は遮蔽率 (マップが無ければ 1)。
// additive は陰影を受けない線形の加算項 (自己発光と局所光源)
fn tiles3d_offlike_color( albedo_linear : vec3<f32>, shadow_vis : f32, occlusion : f32, additive : vec3<f32> ) -> vec3<f32>
{
#ifdef HAS_NORMAL
    let normal = normalize( u_view.u_gocs_to_view_rot * tiles3d_shading_normal );
    var dlit = mapray_fixed_shading( normal.z, shadow_vis );
#else
    var dlit = mapray_fixed_shading( 1.0, shadow_vis );
#endif
    dlit *= occlusion;
    // glTF の色は線形で持っているので、表示色 (sRGB) へ戻してから陰影を掛ける
    let display = pow( albedo_linear, vec3<f32>( 1.0 / 2.2 ) );
    // LDR 直描画 (大気なし) は表示色に陰影を直接掛ける
    if ( u_ldr.u_ldr_output != 0u ) {
        // 加算項は負の光度の局所光源で負になる。WGSL の pow は底が負だと結果が不定なので、符号を保って変換する
        return display * dlit + sign( additive ) * pow( abs( additive ), vec3<f32>( 1.0 / 2.2 ) );
    }
    // HDR FBO へは線形のシーン単位で書く。大気が無いときの表示色は LDR 直描画と同じ
    return mapray_display_to_scene( display * dlit, albedo_linear * dlit, u_ldr.u_inv_ldr_exposure ) + additive;
}


#ifdef HAS_PUNCTUAL
// ライトグリッド (common/punctual.wgsl) が呼ぶ表面 BRDF。反射率は main が入れる
var<private> mapray_punctual_diffuse : vec3<f32>;
#ifdef TILES3D_PBR_SPECULAR
var<private> mapray_punctual_metallic : f32;
var<private> mapray_punctual_alpha    : f32;
var<private> mapray_punctual_f_metal  : vec3<f32>;   // 金属の F0 = baseColor (glTF 2.0 Appendix B)
#endif


// 太陽経路 tiles3d_pbr_albedo と同じ BRDF (common/pbr_brdf.wgsl)
fn mapray_punctual_brdf( N : vec3<f32>, V : vec3<f32>, L : vec3<f32> ) -> vec3<f32>
{
    let NdotL = clamp( dot( N, L ), 0.0, 1.0 );
    if ( NdotL <= 0.0 ) {
        return vec3<f32>( 0.0 );
    }

#ifdef TILES3D_PBR_SPECULAR
    let half_dir = normalize( L + V );
    let NdotV = clamp( dot( N, V ), 0.0, 1.0 );
    let VdotH = clamp( dot( V, half_dir ), 0.0, 1.0 );
    let NdotH = dot( N, half_dir );

    let specular_brdf = mapray_V_GGX( mapray_punctual_alpha, NdotL, NdotV ) * mapray_D_GGX( mapray_punctual_alpha, NdotH );
    let f_dielectric  = mapray_F_schlick( vec3<f32>( TILES3D_DIELECTRIC_F0 ), 1.0, VdotH );
    let f_metal       = mapray_F_schlick( mapray_punctual_f_metal, 1.0, VdotH );

    let diffuse_term  = ( 1.0 - mapray_punctual_metallic ) * ( vec3<f32>( 1.0 ) - f_dielectric )
                      * mapray_punctual_diffuse / MAPRAY_PI;
    let specular_term = specular_brdf * mix( f_dielectric, f_metal, mapray_punctual_metallic );
    return NdotL * ( diffuse_term + specular_term );
#else
    return NdotL * mapray_punctual_diffuse / MAPRAY_PI;
#endif
}
#endif


#ifdef HAS_MATERIAL_HOOK_FINAL
// materialFinal に書き込む直前の色を渡し、書き換えた色を返す。LOD の入力とインスタンス属性は 3D Tiles では 0
fn tiles3d_hook_final( in : Tiles3DFragment, color : vec4<f32> ) -> vec4<f32>
{
    var f : FinalInputs;
    f.color        = color.rgb;
    f.alpha        = color.a;
    f.position     = in.view_position;
    MAPRAY_HOOK_FILL_FINAL_INPUTS( f );
    materialFinal( &f );
    return vec4<f32>( f.color, f.alpha );
}
#define TILES3D_FINAL_COLOR( in, color ) tiles3d_hook_final( in, color )
#else
#define TILES3D_FINAL_COLOR( in, color ) ( color )
#endif


@fragment
fn main( in : Tiles3DFragment ) -> @location(0) vec4<f32>
{
    mapray_frag_position = in.position;
#ifdef MAPRAY_HOOK_CUSTOM0
    v_hook_custom0 = in.hook_custom0;
#endif
#ifdef MAPRAY_HOOK_CUSTOM1
    v_hook_custom1 = in.hook_custom1;
#endif
    // glTF は baseColorFactor と COLOR_0 を線形、baseColorTexture を sRGB と定める。
    // 掛け合わせてから一括で decode すると、線形の 2 つにまでガンマが掛かる
    var color = u_draw.u_base_color;
    let ignore_texture_alpha = u_draw.u_ignore_texture_alpha > 0.5;

#ifdef TEXTURE
    let base_tex = textureSample( u_teximage, u_teximage_sampler, tiles3d_base_color_uv( in ) );
    color = vec4<f32>( color.rgb * pow( base_tex.rgb, vec3<f32>( 2.2 ) ), color.a * select( base_tex.a, 1.0, ignore_texture_alpha ) );
#endif

#ifdef VERTEX_COLOR
    // COLOR_0 が VEC3 のとき、4 成分目は 1 で埋まる
    color = vec4<f32>( color.rgb * in.vertex_color.rgb, color.a * select( in.vertex_color.a, 1.0, ignore_texture_alpha ) );
#endif

    // glTF alphaMode=MASK。閾値未満は破棄し、残りは不透明にする。
    // 不透明なマテリアルが透けないよう、テクスチャのアルファを 1 にする。スタイルのアルファはこの後で適用する。
    if ( u_draw.u_alpha_cutoff > 0.0 ) {
        if ( color.a < u_draw.u_alpha_cutoff ) {
            discard;
        }
        color.a = 1.0;
    }

#ifdef FEATURE_STYLE
    let feature_style = mapray_feature_style( u_feature_style, in.feature_id );
    if ( feature_style.a <= 0.0 ) {
        discard;
    }
    // 0: 全 feature, 1: スタイルの alpha が 1 の feature だけ, 2: alpha < 1 の feature だけ
    let alpha_pass = u_draw.u_style_alpha_pass;
    if ( ( alpha_pass == 1 && feature_style.a < 1.0 ) || ( alpha_pass == 2 && feature_style.a >= 1.0 ) ) {
        discard;
    }
    // スタイルの色は利用者が指定した表示色なので sRGB として decode する
    let style_rgb = pow( feature_style.rgb, vec3<f32>( 2.2 ) );
#if defined(FEATURE_STYLE_HIGHLIGHT)
    color = vec4<f32>( color.rgb * style_rgb, color.a * feature_style.a );
#elif defined(FEATURE_STYLE_MIX)
    color = vec4<f32>( mix( color.rgb, style_rgb, u_draw.u_style_blend_amount ), color.a * feature_style.a );
#else
    color = vec4<f32>( style_rgb, feature_style.a );
#endif
#endif

    var albedo_linear = color.rgb;
#ifndef ATMOSPHERE_OFF
    // 反射率の上限で頭打ちにする。大気が照らす経路だけに掛ける (固定ライティングに掛けると大気を使わないときの色が変わる)
    if ( u_atmosphere.u_atmosphere_active != 0u ) {
        albedo_linear = min( albedo_linear, vec3<f32>( u_atmosphere.u_building_reflectance_limit ) );
    }
#endif

#if defined(HAS_PUNCTUAL) && !defined(HAS_MATERIAL_HOOK)
    // 直射拡散色は PBR の環境用置換 (ambient albedo) が入る前の baseColor
    mapray_punctual_diffuse = albedo_linear;
#endif

#ifdef HAS_NORMAL
    tiles3d_shading_normal = tiles3d_shading_normal_of( in );
#endif

#ifdef OCCLUSION_MAP
    var occlusion = tiles3d_occlusion( in );
#else
    var occlusion = 1.0;
#endif

#ifdef PBR_FACTORS
    var metallic_roughness = tiles3d_metallic_roughness( in );
#endif

#ifdef HAS_MATERIAL_HOOK
    // フック: サンプル済みの入力を渡し、書き換え結果を以降のライティングが消費する。
    // metallic / roughness は PBR 係数を持つ variant でのみ描画に反映される
    var mapray_hook_inputs : MaterialInputs;
    mapray_hook_inputs.baseColor = vec4<f32>( albedo_linear, color.a );
#ifdef PBR_FACTORS
    mapray_hook_inputs.metallic  = metallic_roughness.x;
    mapray_hook_inputs.roughness = metallic_roughness.y;
    mapray_hook_inputs.emissive  = tiles3d_emissive( in );
#else
    mapray_hook_inputs.metallic  = 1.0;
    mapray_hook_inputs.roughness = 1.0;
    mapray_hook_inputs.emissive  = vec3<f32>( 0.0 );
#endif
#ifdef HAS_NORMAL
    mapray_hook_inputs.normal    = tiles3d_shading_normal;
#else
    mapray_hook_inputs.normal    = normalize( in.gocs_position );
#endif
    mapray_hook_inputs.occlusion = occlusion;
    mapray_hook_inputs.position  = in.view_position;
    mapray_hook_inputs.altitude  = length( in.gocs_position ) - mapray_hook_earth_radius;
    mapray_hook_inputs.texcoord  = in.texcoord;
    MAPRAY_HOOK_FILL_MATERIAL_INPUTS( mapray_hook_inputs );
#ifdef HAS_MATERIAL_HOOK_MATERIAL
    material( &mapray_hook_inputs );
#endif
    albedo_linear = mapray_hook_inputs.baseColor.rgb;
    color.a       = mapray_hook_inputs.baseColor.a;
#ifdef PBR_FACTORS
    metallic_roughness = clamp( vec2<f32>( mapray_hook_inputs.metallic, mapray_hook_inputs.roughness ),
                                vec2<f32>( 0.0 ), vec2<f32>( 1.0 ) );
#endif
#ifdef HAS_NORMAL
    tiles3d_shading_normal = normalize( mapray_hook_inputs.normal );
#endif
    occlusion = mapray_hook_inputs.occlusion;
#ifdef HAS_PUNCTUAL
    mapray_punctual_diffuse = albedo_linear;
#endif
#endif

    // CSM 影の可視性 (1.0=光が届く / 0.0=影)。有効時のみサンプルする。
    // 法線は normal-offset bias で幾何の面から参照点をずらすのに使うので、法線マップの前の頂点法線を渡す。
    // 裏面で反転しないと、日の当たる裏面では参照点が面の奥へずれて、その面が自分の影に入る。
    // 法線を持たないタイル (フォトグラメトリデータ等) は法線を取らないバリアント (bias 無効) を呼ぶ
    var csm_vis = 1.0;
#ifndef SHADOW_STUB
    if ( u_shadow.u_shadow_enabled != 0u ) {
#ifdef HAS_NORMAL
        csm_vis = csmSampleVisibility( in.view_position, tiles3d_facing_normal( normalize( in.gocs_normal ), in.front_facing ) );
#else
        csm_vis = csmSampleVisibilityNoNormal( in.view_position );
#endif
        // 影デバッグ可視化 (サンプリングが効いているかの確認用)
        if ( u_shadow.u_shadowDebug == 1 ) {
            return vec4<f32>( vec3<f32>( csm_vis ), 1.0 );
        }
        if ( u_shadow.u_shadowDebug == 2 ) {
            return vec4<f32>( csmCascadeDebugColor( -in.view_position.z ), 1.0 );
        }
    }
#endif

#ifdef PBR_FACTORS
#ifdef TILES3D_PBR_SPECULAR
#ifdef HAS_PUNCTUAL
    mapray_punctual_metallic = metallic_roughness.x;
    mapray_punctual_alpha    = max( metallic_roughness.y * metallic_roughness.y, TILES3D_MIN_ALPHA );
    mapray_punctual_f_metal  = albedo_linear;
#endif
    let pbr = tiles3d_pbr_albedo( albedo_linear, tiles3d_shading_normal, metallic_roughness, in.view_position );
    albedo_linear = pbr.ambient;
    // 直射 albedo − 環境 albedo。直射成分に掛けて加算する
    let direct_excess = pbr.direct - pbr.ambient;
#else
    // 法線無しでは微小面が決まらず鏡面を落とせない。金属は環境光の下で黒く潰れる
    albedo_linear *= 1.0 - metallic_roughness.x;
#endif
#endif

    // 陰影と影を受けない線形の加算項。自己発光は照明と遮蔽の後に足す
#ifdef HAS_MATERIAL_HOOK
    var additive = mapray_hook_inputs.emissive;
#elif defined(PBR_FACTORS)
    var additive = tiles3d_emissive( in );
#else
    var additive = vec3<f32>( 0.0 );
#endif

#ifdef HAS_PUNCTUAL
    // 局所光源に太陽向けの大気減光を掛けるのは二重減衰のため AP 合成の外側で加算する
    additive += mapray_evaluate_punctual( u_view.u_gocs_to_view_rot * tiles3d_shading_normal,
                                          normalize( -in.view_position ), in.view_position,
                                          mapray_gl_frag_coord( in.position, u_atmosphere.u_screen_size.y ),
                                          u_draw.u_punctual_light_exclude );
#endif

    var out_color : vec3<f32>;
#ifdef ATMOSPHERE_OFF
    out_color = tiles3d_offlike_color( albedo_linear, csm_vis, occlusion, additive );
#else
    // u_atmosphere_active は HDR パイプラインが構築されるフレームでしか真にならないので、照明した値は線形のまま書く
    if ( u_atmosphere.u_atmosphere_active != 0u ) {
#ifdef HAS_NORMAL
        let normal_gocs = tiles3d_shading_normal;
#else
        // 法線の無いメッシュ (フォトグラメトリデータ等) は天頂を法線の代わりにする (点群と同じ)
        let normal_gocs = normalize( in.gocs_position );
#endif
        // SIMPLE は PHYSICAL から空気遠近の合成だけを除いたもの (明るさの尺度は同じ)
        let E = mapray_irradiance( normal_gocs, in.gocs_position );
        // シャドウはシャドウマップをベイクした光源の直接光にだけ掛かり、AP 合成の前に入る (空気遠近の inscatter は遮蔽されない)。
        // V_sky = 0 で空の項を外し、太陽と月の直射だけを取り出す。AO は天球半球の可視率なので天空光にだけ乗算する
        let e_direct = mapray_shadowed_irradiance( E, csm_vis, 0.0 );
        let e_sky    = E.sky * occlusion;
        out_color = mapray_lambert( albedo_linear, e_direct + e_sky );
#ifdef TILES3D_PBR_SPECULAR
        // 鏡面を含む反射率の超過分は直射にだけ掛かる (環境光は定数環境へ縮約した反射率で済んでいる)
        out_color += mapray_lambert( direct_excess, e_direct );
#endif
        // AP 合成前の線形の照明値をそのまま出す (影の中と日向の比を線形のまま読むため)
        if ( u_shadow.u_shadowDebug == 3 ) {
            return vec4<f32>( out_color, 1.0 );
        }
#ifndef ATMOSPHERE_SIMPLE
        // 入力は線形化済みなので、二重ガンマを避けるため線形用の合成関数を使う
        out_color = mapray_atmosphere_compose_AP_linear( mapray_gl_frag_coord( in.position, u_atmosphere.u_screen_size.y ),
                                                         out_color, in.gocs_position );
#endif
        out_color += additive;
    }
    else {
        // viewer.atmosphere 未設定または環境シェーダー OFF では固定ライティングにする
        out_color = tiles3d_offlike_color( albedo_linear, csm_vis, occlusion, additive );
    }
#endif

    return TILES3D_FINAL_COLOR( in, vec4<f32>( out_color, color.a ) );
}
