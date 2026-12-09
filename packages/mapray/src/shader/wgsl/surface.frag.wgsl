// 地表のフラグメントシェーダ。空気遠近の合成には左下原点のピクセル座標を使う。

#include "common/frag_coord.wgsl"
#include "common/csm_shadow.wgsl"
#include "common/ldr_output.wgsl"
#include "common/atmosphere_ground.wgsl"
#ifdef HAS_PUNCTUAL
#include "common/punctual.wgsl"
#endif

#include "surface_vertex.wgsl"


// CSM 影の可視性 (1.0 = 光が届く / 0.0 = 影)。無効時は 1.0。
// USE_SMOOTH_NORMAL を使わない場合は、法線によるシャドウバイアスを省く。
fn mapray_ground_shadow_visibility( in : SurfaceVertex ) -> f32
{
    if ( u_shadow.u_shadow_enabled == 0u ) { return 1.0; }
#ifdef USE_SMOOTH_NORMAL
    return csmSampleVisibility( in.view_position, in.gocs_normal );
#else
    return csmSampleVisibilityNoNormal( in.view_position );
#endif
}


#ifdef HAS_PUNCTUAL
// ライトグリッド (common/punctual.wgsl) が呼ぶ地表の BRDF (Lambert)。反射率は mapray_ground_punctual が入れる
var<private> mapray_punctual_diffuse : vec3<f32>;

fn mapray_punctual_brdf( N : vec3<f32>, V : vec3<f32>, L : vec3<f32> ) -> vec3<f32>
{
    let NdotL = clamp( dot( N, L ), 0.0, 1.0 );
    return NdotL * mapray_punctual_diffuse / MAPRAY_PI;
}

// 局所光源の寄与 (線形のシーン単位)。HAS_PUNCTUAL は RID / NIGHTIMAGE に付かないので
// USE_SMOOTH_NORMAL の gocs_normal が常にある
fn mapray_ground_punctual( in : SurfaceVertex, base_srgb : vec3<f32> ) -> vec3<f32>
{
    mapray_punctual_diffuse = pow( base_srgb, vec3<f32>( 2.2 ) );
    let N_view = normalize( u_shadow.u_gocsToViewRot * normalize( in.gocs_normal ) );
    return mapray_evaluate_punctual( N_view, normalize( -in.view_position ), in.view_position,
                                     mapray_gl_frag_coord( in.position, u_atmosphere.u_screen_size.y ),
                                     u_draw.u_punctual_light_exclude );
}
#endif


#ifdef USE_SMOOTH_NORMAL
// 物理ライティング。法線は FlakeMesh が DEM の中央差分から作った smooth 法線。
// shadow_vis はシャドウマップを描画した光源 (u_shadow_light_select) の直射にだけ掛かる
fn apply_physical_lighting( base_srgb      : vec3<f32>,
                            world_position : vec3<f32>,
                            gocs_normal    : vec3<f32>,
                            shadow_vis     : f32 ) -> vec3<f32>
{
    let base_linear = pow( base_srgb, vec3<f32>( 2.2 ) );

    if ( u_view.u_physical_lighting_enabled == 0u ) {
        // 固定ライティングで求めた表示輝度をシーン単位に変換する。
        let dlit = mapray_fixed_shading( 1.0, shadow_vis );
        return mapray_display_to_scene( base_srgb * dlit, base_linear * dlit, u_ldr.u_inv_ldr_exposure );
    }

    var normal_gocs = normalize( gocs_normal );
    if ( dot( normal_gocs, world_position ) < 0.0 ) { normal_gocs = -normal_gocs; }

    let E = mapray_irradiance( normal_gocs, world_position );
    return mapray_lambert( base_linear, mapray_shadowed_irradiance( E, shadow_vis, 1.0 ) );
}
#endif


@fragment
fn main( in : SurfaceVertex ) -> @location(0) vec4<f32>
{
    // 影のデバッグ表示 (地表にも適用)。可視性・カスケードを画面に直接出す
    if ( u_shadow.u_shadow_enabled != 0u && ( u_shadow.u_shadowDebug == 1 || u_shadow.u_shadowDebug == 2 ) ) {
        if ( u_shadow.u_shadowDebug == 1 ) {
            return vec4<f32>( vec3<f32>( mapray_ground_shadow_visibility( in ) ), 1.0 );
        }
        return vec4<f32>( csmCascadeDebugColor( -in.view_position.z ), 1.0 );
    }

    let color_hi   = textureSample( u_image_hi,   u_image_hi_sampler,   in.texcoord_hi );
    let color_lo   = textureSample( u_image_lo,   u_image_lo_sampler,   in.texcoord_lo );
    let color_mask = textureSample( u_image_mask, u_image_mask_sampler, in.texcoord_mask );

    let lo_lod = u_draw.u_image_param.x;
    let delta  = u_draw.u_image_param.y;
    let ratio  = clamp( ( in.lod - lo_lod ) * delta, 0.0, 1.0 );

#ifdef NIGHTIMAGE
    let base_color = mix( color_lo, color_hi, ratio );
    let out_alpha  = base_color.a * in.opacity;
#elif defined(OPACITY_BY_DISTANCE)
    let base_color = mix( color_lo, color_hi, ratio );
    let out_alpha  = base_color.a * mix( u_view.u_near_opacity, u_view.u_far_opacity,
        clamp( ( in.camera_distance - u_view.u_near_distance )
             / ( u_view.u_far_distance - u_view.u_near_distance ), 0.0, 1.0 ) );
#elif defined(ATMOSPHERE)
    let base_color = mix( color_lo, color_hi, ratio );
    let out_alpha  = base_color.a * u_draw.u_opacity;
#else
    if ( color_mask.x != 0.0 ) {
        discard;
    }
    let base_color = mix( color_lo, color_hi, ratio );
    let out_alpha  = base_color.a * u_draw.u_opacity;
#endif

    // LDR 直描画では物理ライティングも AP も掛けない。影だけは B3D・3D Tiles と同じ固定配分で掛ける
    if ( u_ldr.u_ldr_output != 0u ) {
        var ldr_rgb = base_color.rgb * mapray_fixed_shading( 1.0, mapray_ground_shadow_visibility( in ) );
#ifdef HAS_PUNCTUAL
        // 局所光源は線形の加算項なので、表示色へ gamma で変換して足す (b3d_offlike_color と同じ。負の光度で負になるので符号を保つ)
        let punctual = mapray_ground_punctual( in, base_color.rgb );
        ldr_rgb += sign( punctual ) * pow( abs( punctual ), vec3<f32>( 1.0 / 2.2 ) );
#endif
        return vec4<f32>( ldr_rgb, out_alpha );
    }

    // 空気遠近の関数は GL と同じ向きのピクセル座標で画面上の位置を参照する
    let fc = mapray_gl_frag_coord( in.position, u_atmosphere.u_screen_size.y );

#ifdef NIGHTIMAGE
    // 夜側の都市光には空気遠近だけを適用する。
    return vec4<f32>( mapray_atmosphere_compose_AP( fc, base_color.rgb, in.gocs_position ), out_alpha );
#else
    // 空気遠近の散乱光が影で暗くならないよう、影は合成前に適用する。
    let lit_rgb = apply_physical_lighting( base_color.rgb, in.gocs_position, in.gocs_normal,
                                           mapray_ground_shadow_visibility( in ) );
    // AP 合成前の線形の照明値をそのまま出す (影の中と日向の比を線形のまま読むため)
    if ( u_shadow.u_shadowDebug == 3 ) {
        return vec4<f32>( lit_rgb, 1.0 );
    }
    var out_rgb = mapray_atmosphere_compose_AP_linear( fc, lit_rgb, in.gocs_position );
#ifdef HAS_PUNCTUAL
    // 大気による減衰を二重に適用しないよう、局所光源の寄与は空気遠近の合成後に加える。
    out_rgb += mapray_ground_punctual( in, base_color.rgb );
#endif
    return vec4<f32>( out_rgb, out_alpha );
#endif
}
