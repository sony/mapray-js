// GLSL ES 3.0。`#version` は B3dMaterial 側で先頭に付与。
// 大気ライティングと空気遠近合成の uniform と mapray_atmosphere_* 関数は、前文と
// csm_shadow.glsl・atmosphere_ground.glsl が提供する。
// HAS_PUNCTUAL 時はライトグリッド (punctual.glsl: mapray_evaluate_punctual) も連結される。
//
// ライティングモードは前文の #define で切り替える。
//   ATMOSPHERE_PHYSICAL: 法線ベースの物理ライティング + 空気遠近合成
//   ATMOSPHERE_SIMPLE  : PHYSICAL から空気遠近の合成を除いたもの（明るさの尺度は同じ）
//   ATMOSPHERE_OFF     : 大気 LUT を使わない時刻非依存の固定ライティング
// 大気ライティングは反射色を線形化してから計算し、二重ガンマを避ける。

in vec3 v_normal;          // 法線 (視点座標系)
in vec3 v_gocs_normal;
in vec2 v_texcoord;
// GOCS 座標は地球半径オーダー (6.37e6) なので highp 必須 (b3d_basic.vert と精度を揃える)。
in highp vec3 v_gocs_position;

// CSM 影 (csm_shadow.glsl が csmSampleVisibility 等を提供)
uniform bool   u_shadow_enabled; // CSM 影 ON/OFF (frame uniform)
in highp vec3 v_view_position;   // 視点座標 (影のサンプル位置・ライトグリッド用)

uniform sampler2D u_teximage;
uniform vec3      u_clip_color;

#ifndef ATMOSPHERE_OFF
// 大気が照らす経路でだけ使う反射率の上限 (Atmosphere.setBuildingReflectanceLimit)。
// テクスチャの無い面はタイルの純白 (線形 1.0) を引き、写真の屋根 (0.05〜0.2) より
// 1 桁明るく照らされて bloom で光源のように光るので、データの値を頭打ちにする。
uniform float u_building_reflectance_limit;
#endif

#ifndef ATMOSPHERE_OFF
// 大気なし・環境シェーダー OFF・minimal・HDR パイプラインが張られないフレームで false。
// false 時は大気計算をスキップし、OFF モード相当にする。
uniform bool u_atmosphere_active;
#endif

out vec4 frag_color;


// 時刻非依存の固定ライティング。太陽方向 (u_sun_dir_gocs) は使わず、
// 視点座標系 +Z の固定光 (配分 MAPRAY_OFF_LIGHT_SHARE) と環境光 (MAPRAY_OFF_AMBIENT_SHARE) だけで陰影を付ける。
// ATMOSPHERE_OFF と大気ライティング無効 (大気なし・環境 OFF・LDR 直描画) のフォールバック。
// shadow_vis は CSM 影の可視性で固定光の項にだけ掛かる (環境光の項は影でも残る)。
// additive は陰影を受けない線形の加算項 (局所光源)。負の光度では負になる。pow の底が負だと GLSL では未定義なので、
// LDR では符号を保って gamma で写す (負の寄与はそのまま暗くし、最終の負の値は 8bit への書き込みで 0 になる)。
vec3 b3d_offlike_color( vec3 txi_srgb, float shadow_vis, vec3 additive )
{
    vec3  normal = normalize( v_normal );
    float dlit   = normal.z * MAPRAY_OFF_LIGHT_SHARE * shadow_vis + MAPRAY_OFF_AMBIENT_SHARE;
    // LDR 直描画は sRGB のテクスチャ色に陰影を直接掛ける。
    // 線形化してから掛けると dlit が dlit^(1/2.2) に化け、陰影が浅く明るくなる。
    if ( u_ldr_output ) {
        return txi_srgb * dlit + sign( additive ) * pow( abs( additive ), vec3( 1.0 / 2.2 ) );
    }
    // HDR FBO へは線形のシーン単位で書く (トーンマップが露出とガンマを掛ける)。
    // 大気が無いときの表示色は LDR 直描画と同じ txi_srgb * dlit (mapray_display_to_scene)。
    return mapray_display_to_scene( txi_srgb * dlit, pow( txi_srgb, vec3( 2.2 ) ) * dlit, u_inv_ldr_exposure )
         + additive;
}


#ifdef HAS_PUNCTUAL
// ライトグリッド (common/punctual.glsl) が呼ぶ表面 BRDF。
// GLSL 関数はローカルを捕捉できないため、main が設定するグローバル経由で渡す。
vec3 mapray_punctual_diffuse;

// B3D はマテリアルパラメータを持たないので Lambert 拡散のみ (tiles3d_basic.frag の PBR 係数無し分岐と同式)
vec3 mapray_punctual_brdf( vec3 N, vec3 V, vec3 L )
{
    float NdotL = clamp( dot( N, L ), 0.0, 1.0 );
    return NdotL * mapray_punctual_diffuse / MAPRAY_PI;
}
#endif


void
main()
{
    // 影デバッグ可視化 (B3D 受光面にも適用)
    if ( u_shadow_enabled && ( u_shadowDebug == 1 || u_shadowDebug == 2 ) ) {
        if ( u_shadowDebug == 1 ) {
            frag_color = vec4( vec3( csmSampleVisibility( v_view_position, v_gocs_normal ) ), 1.0 );
        } else {
            frag_color = vec4( csmCascadeDebugColor( -v_view_position.z ), 1.0 );
        }
        return;
    }

    // CSM 影の可視性 (1.0=光が届く / 0.0=影)。有効時のみ計算。
    float csm_vis = 1.0;
    if ( u_shadow_enabled ) {
        csm_vis = csmSampleVisibility( v_view_position, v_gocs_normal );
    }

    vec3 txi_srgb = texture( u_teximage, v_texcoord ).rgb;
    vec3 color;

    // 局所光源は大気減光の二重掛けを避けて AP 合成の外側・影乗算の後に加算する
    // (露光係数を掛けない点も tiles3d_basic.frag と同じ)。
#ifdef HAS_PUNCTUAL
    mapray_punctual_diffuse = pow( txi_srgb, vec3( 2.2 ) );
    vec3 additive = mapray_evaluate_punctual( normalize( v_normal ), normalize( -v_view_position ), v_view_position );
#else
    const vec3 additive = vec3( 0.0 );
#endif

#ifdef ATMOSPHERE_OFF
    color = b3d_offlike_color( txi_srgb, csm_vis, additive );
#else
    // u_atmosphere_active は HDR パイプラインが張られるフレームでしか真にならない
    // (AtmosphereLighting.isAtmosphereLightingEnabled) ので、照明した値は線形のまま書く。
    if ( u_atmosphere_active ) {
        // 上限は線形の反射率に掛ける。固定ライティングの経路の色は変えないので掛けない。
        vec3 txi_linear = min( pow( txi_srgb, vec3( 2.2 ) ), vec3( u_building_reflectance_limit ) );
        vec3 normal_gocs = normalize( v_gocs_normal );
        // SIMPLE は PHYSICAL から空気遠近の合成だけを除いたもの (明るさの尺度は同じ)。
        // シャドウはシャドウマップをベイクした光源の直接光にだけ掛かり、AP 合成の前に入る (空気遠近の inscatter は遮蔽されない)。
        MaprayIrradiance E = mapray_irradiance( normal_gocs, v_gocs_position );
        color = mapray_lambert( txi_linear, mapray_shadowed_irradiance( E, csm_vis, 1.0 ) );
        // AP 合成前の線形の照明値をそのまま出す (影の中と日向の比を線形のまま読むため)
        if ( u_shadowDebug == 3 ) {
            frag_color = vec4( color, 1.0 );
            return;
        }
#ifndef ATMOSPHERE_SIMPLE
        // 入力は線形化済みなので、二重ガンマを避けるため線形版の合成関数を使う。
        color = mapray_atmosphere_compose_AP_linear( color, v_gocs_position );
#endif
        color += additive;
    }
    else {
        color = b3d_offlike_color( txi_srgb, csm_vis, additive );
    }
#endif

    frag_color = vec4( color, 1.0 );

#ifdef CLIP_COLORING
    frag_color += vec4( u_clip_color, 0 );
#endif
}
