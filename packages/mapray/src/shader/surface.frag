// 大気ライティングと空気遠近合成の uniform と mapray_atmosphere_* 関数は、前文と
// atmosphere_ground.glsl が提供する。

in vec2  v_texcoord_hi;
in vec2  v_texcoord_lo;
in vec2  v_texcoord_mask;
in float v_lod;
in vec3  v_gocs_position;

// USE_SMOOTH_NORMAL は物理ライティングへ到達しうるバリアントだけで定義される
// (surface.vert 側と同じ条件で SurfaceMaterial._getPreamble が付ける)。
#ifdef USE_SMOOTH_NORMAL
    in vec3  v_gocs_normal;
#endif

#ifdef NIGHTIMAGE
    in float v_opacity;
#elif defined(ATMOSPHERE)
    uniform float u_opacity;
#elif defined(OPACITY_BY_DISTANCE)
    in float v_camera_distance;
    uniform float u_near_distance;
    uniform float u_far_distance;
    uniform float u_near_opacity;
    uniform float u_far_opacity;
#else
    uniform float u_opacity;
#endif

uniform sampler2D u_image_hi;
uniform sampler2D u_image_lo;
uniform sampler2D u_image_mask;

uniform vec2 u_image_param;

uniform bool  u_physical_lighting_enabled;

// CSM 影 (地表受光)。csm_shadow.glsl が前段に連結され csmSampleVisibility 等を提供する。
in highp vec3  v_view_position;     // 視点座標 (影のサンプル位置・カスケード選択)
uniform bool   u_shadow_enabled;    // CSM 影 ON/OFF (frame uniform)

out vec4 o_color;


// CSM 影の可視性 (1.0 = 光が届く / 0.0 = 影)。無効時は 1.0。
float mapray_ground_shadow_visibility()
{
    if ( !u_shadow_enabled ) return 1.0;
    // v_gocs_normal は USE_SMOOTH_NORMAL のバリアントにしか無い。無いときは
    // 法線を取らない 1 引数版を使う (normal bias が効かないだけで結果は妥当)。
    return csmSampleVisibility( v_view_position
#ifdef USE_SMOOTH_NORMAL
                              , v_gocs_normal
#endif
                              );
}


// 大気ライティングが無いときの陰影。B3D・3D Tiles の固定ライティング (b3d_offlike_color) と同じ配分で、
// 地表は法線を使わず正対面 (N.z = 1) として扱う。影は固定光の項にだけ掛かる。
float mapray_ground_fixed_shading( float shadow_vis )
{
    return MAPRAY_OFF_LIGHT_SHARE * shadow_vis + MAPRAY_OFF_AMBIENT_SHARE;
}


#ifdef HAS_PUNCTUAL
// ライトグリッド (common/punctual.glsl) が呼ぶ地表の BRDF (Lambert)。反射率は mapray_ground_punctual が入れる
vec3 mapray_punctual_diffuse;

vec3 mapray_punctual_brdf( vec3 N, vec3 V, vec3 L )
{
    float NdotL = clamp( dot( N, L ), 0.0, 1.0 );
    return NdotL * mapray_punctual_diffuse / MAPRAY_PI;
}

// 局所光源の寄与 (線形のシーン単位)。HAS_PUNCTUAL は RID / NIGHTIMAGE に付かないので
// USE_SMOOTH_NORMAL の v_gocs_normal が常にある
vec3 mapray_ground_punctual( vec3 base_srgb )
{
    mapray_punctual_diffuse = pow( base_srgb, vec3( 2.2 ) );
    vec3 N_view = normalize( u_gocsToViewRot * normalize( v_gocs_normal ) );
    return mapray_evaluate_punctual( N_view, normalize( -v_view_position ), v_view_position );
}
#endif


/**
 * 物理ライティング (共通 mapray_irradiance / mapray_lambert に委譲)。
 *
 * base_srgb      : 反射率 (sRGB encoded)
 * world_position : GOCS 位置 (m)
 * shadow_vis     : CSM 影の可視性。焼いた光源 (u_shadow_light_select) の直射にだけ掛かる
 * 返値           : 空/AP と同一エネルギー単位の linear luminance。
 *                  呼び出し側は mapray_atmosphere_compose_AP_linear() で合成すること。
 *
 * 法線は FlakeMesh 側で DEM 標高グリッドの中央差分から計算した smooth vertex normal
 * (a_normal) を varying で受け取る (per-triangle dFdx/dFdy の facet ノイズ回避)。
 */
#ifdef USE_SMOOTH_NORMAL
vec3 apply_physical_lighting( vec3 base_srgb, vec3 world_position, float shadow_vis )
{
    vec3 base_linear = pow( base_srgb, vec3( 2.2 ) );

    if ( !u_physical_lighting_enabled ) {
        // 素の表示輝度なのでシーン単位へ写して返す。陰影は大気なしの固定配分。
        float dlit = mapray_ground_fixed_shading( shadow_vis );
        return mapray_display_to_scene( base_srgb * dlit, base_linear * dlit, u_inv_ldr_exposure );
    }

    // 万一 zenith と逆符号なら反転する。
    vec3 normal_gocs = normalize( v_gocs_normal );
    if ( dot( normal_gocs, world_position ) < 0.0 ) normal_gocs = -normal_gocs;

    MaprayIrradiance E = mapray_irradiance( normal_gocs, world_position );
    return mapray_lambert( base_linear, mapray_shadowed_irradiance( E, shadow_vis, 1.0 ) );
}
#endif // USE_SMOOTH_NORMAL


void
main()
{
    // 影デバッグ可視化 (地表にも適用)。visibility / cascade を画面に直接出力。
    if ( u_shadow_enabled && ( u_shadowDebug == 1 || u_shadowDebug == 2 ) ) {
        if ( u_shadowDebug == 1 ) {
            o_color = vec4( vec3( csmSampleVisibility( v_view_position
#ifdef USE_SMOOTH_NORMAL
                                                    , v_gocs_normal
#endif
                                                    ) ), 1.0 );
        } else {
            o_color = vec4( csmCascadeDebugColor( -v_view_position.z ), 1.0 );
        }
        return;
    }

    vec4 color_hi   = texture( u_image_hi,   v_texcoord_hi );
    vec4 color_lo   = texture( u_image_lo,   v_texcoord_lo );
    vec4 color_mask = texture( u_image_mask, v_texcoord_mask );

    float lo_lod = u_image_param.x;
    float delta  = u_image_param.y;
    float ratio  = clamp( ( v_lod - lo_lod ) * delta, 0.0, 1.0 );

#ifdef NIGHTIMAGE
    vec4  base_color = mix( color_lo, color_hi, ratio );
    float out_alpha  = base_color.a * v_opacity;
#elif defined(OPACITY_BY_DISTANCE)
    vec4  base_color = mix( color_lo, color_hi, ratio );
    float out_alpha  = base_color.a * mix( u_near_opacity, u_far_opacity,
        clamp( ( v_camera_distance - u_near_distance ) / ( u_far_distance - u_near_distance ), 0.0, 1.0 )
    );
#elif defined(ATMOSPHERE)
    vec4  base_color = mix( color_lo, color_hi, ratio );
    float out_alpha  = base_color.a * u_opacity;
#else
    if ( color_mask.x != 0.0 ) {
        discard;
    }
    vec4  base_color = mix( color_lo, color_hi, ratio );
    float out_alpha  = base_color.a * u_opacity;
#endif

    // LDR 直描画では物理ライティングも AP も掛けない (Atmosphere.isGroundPhysicalLightingEnabled
    // が偽) ので、素の sRGB をそのまま書き、pow(2.2) と pow(1/2.2) の往復を省く。
    // 影だけは B3D / タイル / Model 系と同じ固定配分で掛ける (地表だけ抜けるのを防ぐ)。
    if ( u_ldr_output ) {
        vec3 ldr_rgb = base_color.rgb * mapray_ground_fixed_shading( mapray_ground_shadow_visibility() );
#ifdef HAS_PUNCTUAL
        // 局所光源は線形の加算項なので、表示色へ gamma で写して足す (b3d_offlike_color と同じ。負の光度で負になるので符号を保つ)
        vec3 punctual = mapray_ground_punctual( base_color.rgb );
        ldr_rgb += sign( punctual ) * pow( abs( punctual ), vec3( 1.0 / 2.2 ) );
#endif
        o_color = vec4( ldr_rgb, out_alpha );
        return;
    }

#ifdef NIGHTIMAGE
    // 夜側の都市光は太陽のライティングを掛けず AP だけ合成する。素の sRGB なので非線形版を使う。
    o_color = vec4( mapray_atmosphere_compose_AP( base_color.rgb, v_gocs_position ), out_alpha );
#else
    // 影は AP 合成の前に掛かる (空気遠近の inscatter は遮蔽されない)
    vec3 lit_rgb = apply_physical_lighting( base_color.rgb, v_gocs_position, mapray_ground_shadow_visibility() );
    // AP 合成前の線形の照明値をそのまま出す (影の中と日向の比を線形のまま読むため)
    if ( u_shadowDebug == 3 ) {
        o_color = vec4( lit_rgb, 1.0 );
        return;
    }
    vec3 out_rgb = mapray_atmosphere_compose_AP_linear( lit_rgb, v_gocs_position );
#ifdef HAS_PUNCTUAL
    // 局所光源は大気減光の二重掛けを避けて AP 合成の後に加算する (b3d_basic.frag と同じ)
    out_rgb += mapray_ground_punctual( base_color.rgb );
#endif
    o_color = vec4( out_rgb, out_alpha );
#endif
}
