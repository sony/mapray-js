// B3D の建物 (b3d_basic.frag の WGSL 実装)。ライティングモードはプリアンブルの #define で切り替える。
// bool の uniform は u32 で受ける。

#include "common/frag_coord.wgsl"
#include "common/csm_shadow.wgsl"
#include "common/ldr_output.wgsl"
#include "common/atmosphere_ground.wgsl"
#ifdef HAS_PUNCTUAL
#include "common/punctual.wgsl"
#endif

#include "b3d_basic_vertex.wgsl"


// 時刻非依存の固定ライティング。視点座標系 +Z の固定光と環境光だけで陰影を付ける。
// ATMOSPHERE_OFF と大気ライティング無効 (大気なし・環境 OFF・LDR 直描画) のフォールバック。
// shadow_vis は固定光の項にだけ掛かる。additive は陰影を受けない線形の加算項 (局所光源)。
fn b3d_offlike_color( v_normal : vec3<f32>, txi_srgb : vec3<f32>, shadow_vis : f32, additive : vec3<f32> ) -> vec3<f32>
{
    let normal = normalize( v_normal );
    let dlit   = mapray_fixed_shading( normal.z, shadow_vis );
    // LDR 直描画は sRGB のテクスチャ色に陰影を直接掛ける。
    // 線形化の後に掛けると表示時に dlit が dlit^(1/2.2) となり、陰影が浅くなる。
    if ( u_ldr.u_ldr_output != 0u ) {
        // 加算項は負の光度の局所光源で負になる。WGSL の pow は底が負だと結果が不定なので、符号を保って変換する
        return txi_srgb * dlit + sign( additive ) * pow( abs( additive ), vec3<f32>( 1.0 / 2.2 ) );
    }
    return mapray_display_to_scene( txi_srgb * dlit, pow( txi_srgb, vec3<f32>( 2.2 ) ) * dlit, u_ldr.u_inv_ldr_exposure )
         + additive;
}


#ifdef HAS_PUNCTUAL
// ライトグリッド (common/punctual.wgsl) が呼ぶ表面 BRDF。反射率は main が入れる
var<private> mapray_punctual_diffuse : vec3<f32>;

// B3D はマテリアルパラメータを持たないので Lambert 拡散のみ
fn mapray_punctual_brdf( N : vec3<f32>, V : vec3<f32>, L : vec3<f32> ) -> vec3<f32>
{
    let NdotL = clamp( dot( N, L ), 0.0, 1.0 );
    return NdotL * mapray_punctual_diffuse / MAPRAY_PI;
}
#endif


@fragment
fn main( in : B3dVertex ) -> @location(0) vec4<f32>
{
    // 影のデバッグ表示 (B3D の受光面にも適用)
    if ( u_shadow.u_shadow_enabled != 0u && ( u_shadow.u_shadowDebug == 1 || u_shadow.u_shadowDebug == 2 ) ) {
        if ( u_shadow.u_shadowDebug == 1 ) {
            return vec4<f32>( vec3<f32>( csmSampleVisibility( in.view_position, in.gocs_normal ) ), 1.0 );
        }
        return vec4<f32>( csmCascadeDebugColor( -in.view_position.z ), 1.0 );
    }

    // CSM 影の可視性 (1.0=光が届く / 0.0=影)。有効時のみ計算
    var csm_vis = 1.0;
    if ( u_shadow.u_shadow_enabled != 0u ) {
        csm_vis = csmSampleVisibility( in.view_position, in.gocs_normal );
    }

    let txi_srgb = textureSample( u_teximage, u_teximage_sampler, in.texcoord ).rgb;

    // 局所光源は大気減光の二重掛けを避けて AP 合成の外側・影乗算の後に加算する
#ifdef HAS_PUNCTUAL
    mapray_punctual_diffuse = pow( txi_srgb, vec3<f32>( 2.2 ) );
    let additive = mapray_evaluate_punctual( normalize( in.normal ), normalize( -in.view_position ), in.view_position,
                                             mapray_gl_frag_coord( in.position, u_atmosphere.u_screen_size.y ),
                                             u_draw.u_punctual_light_exclude );
#else
    let additive = vec3<f32>( 0.0 );
#endif
    var color : vec3<f32>;

#ifdef ATMOSPHERE_OFF
    color = b3d_offlike_color( in.normal, txi_srgb, csm_vis, additive );
#else
    // u_atmosphere_active は HDR パイプラインが構築されるフレームでしか真にならないので、照明した値は線形のまま書く
    if ( u_atmosphere.u_atmosphere_active != 0u ) {
        // 上限は線形の反射率に掛ける。固定ライティングの経路の色は変えないので掛けない
        let txi_linear  = min( pow( txi_srgb, vec3<f32>( 2.2 ) ), vec3<f32>( u_atmosphere.u_building_reflectance_limit ) );
        let normal_gocs = normalize( in.gocs_normal );
        let E = mapray_irradiance( normal_gocs, in.gocs_position );
        color = mapray_lambert( txi_linear, mapray_shadowed_irradiance( E, csm_vis, 1.0 ) );
        // AP 合成前の線形の照明値をそのまま出す
        if ( u_shadow.u_shadowDebug == 3 ) {
            return vec4<f32>( color, 1.0 );
        }
#ifndef ATMOSPHERE_SIMPLE
        color = mapray_atmosphere_compose_AP_linear( mapray_gl_frag_coord( in.position, u_atmosphere.u_screen_size.y ),
                                                     color, in.gocs_position );
#endif
        color += additive;
    }
    else {
        color = b3d_offlike_color( in.normal, txi_srgb, csm_vis, additive );
    }
#endif

    var frag_color = vec4<f32>( color, 1.0 );

#ifdef CLIP_COLORING
    frag_color += vec4<f32>( u_draw.u_clip_color, 0.0 );
#endif

    return frag_color;
}
