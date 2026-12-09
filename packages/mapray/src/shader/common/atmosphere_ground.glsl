// Mapray 共通 GLSL: 大気ライティング + 空気遠近合成
//
// Hillaire 2020 EGSR 互換の地表/建物/点群向け関数群。
//
// - mapray_atmosphere_T_to_top(view_height_km, cos_view_zenith)
//      透過率 LUT を参照する。地平線下なら vec3(0)。
// - mapray_atmosphere_moon_T_to_top(view_height_km, cos_moon_zenith)
//      月の直接光の透過率。明るさだけで色を持たない。
// - mapray_atmosphere_psi_ms(view_height_km, cos_sun_zenith)
//      多重散乱 LUT の Ψ_ms を返す。
// - mapray_atmosphere_ambient(view_height_km, cos_sun_zenith)
//      u_ambient × π × Ψ_ms による半球アンビエント光。
// - mapray_irradiance(normal_gocs, world_position)
//      受光点に届く照度を光源成分ごと (太陽・月・空) に計算して返す。
// - mapray_shadowed_irradiance(E, V_shadow, V_sky)
//      シャドウマップの可視性をベイク対象光源の直接光成分にのみ、半球可視率を空の間接光成分にのみ乗算して合算する。
// - mapray_lambert(albedo_linear, irradiance)
//      ランバート面の輝度 (地表専用の露出込み)。
// - mapray_atmosphere_physical_light(albedo_linear, normal_gocs, world_position)
//      上 3 つの合成。影を受けない面 (点群など) 用。
// - mapray_atmosphere_sample_AP(world_position)
//      空気遠近 LUT を参照する。
//      rgb は散乱光、a は視線方向の透過率。
// - mapray_atmosphere_compose_AP(base_srgb, world_position)
//      sRGB を線形化し、`base × T + inscatter` で合成する。
//      `u_aerial_lut_blend` で合成量を調整する。
//
// 使い方:
//    [前文]        #version 300 es / #define NIGHTIMAGE 等
//    [このファイル]  ← 共通宣言 + 関数定義
//    [利用側]      varying / in、main()、マテリアル別の処理
//
// GLSL ES 1.0 から取り込む場合は **このファイルの前に**
//      #define MAPRAY_TEX(s,c) texture2D(s,c)
// を定義する。ES 3.0 では既定の `texture` を使う。

#ifndef MAPRAY_TEX
#define MAPRAY_TEX(s, c) texture(s, c)
#endif

// 惑星スケール (半径²≈4e7 km², dot(world_pos)≈4e13 m²) を扱うため highp 必須。
// mediump では h*h / dot(world_position,...) が桁あふれの可能性。
// デスクトップでは mediump が highp 相当の実装も多く、問題が隠れやすいので注意。
precision highp float;


// Uniform 宣言（利用側で再宣言しない）
uniform sampler2D u_transmittance_lut;
uniform sampler2D u_multi_scattering_lut;
uniform sampler2D u_aerial_perspective_lut;
uniform bool      u_use_aerial_perspective_lut;
uniform vec3      u_sun_dir_gocs;
uniform vec3      u_lut_camera_position;
uniform vec2      u_screen_size;
uniform float     u_bottom_radius_km;
uniform float     u_top_radius_km;
uniform float     u_aerial_lut_blend;
uniform float     u_aerial_distance;
uniform float     u_sun_illuminance;   // 太陽照度 E_sun (LUT 正規化単位、既定 1.0)
// 地表テクスチャ (衛星写真等) は照明焼き込み済みの写真で物理 albedo ではないため、
// 太陽照度の二重計上を補正する地表専用係数 (空/太陽/AP には掛けない)。
uniform float     u_ground_exposure;
// 表示輝度で決めた色 (素テクスチャ・水面の空グラデーション) をシーン単位へ
// 写す係数。露出は tonemap 側で掛かるので、物理量でない値だけここで基準露出の逆数を掛ける。
uniform float     u_inv_ldr_exposure;

// 絶対測光量 (lux / cd·m⁻²) の光源をシーン単位 (E_sun = 1) へ変換する係数 = 暗順応ゲイン / Sun.SOLAR_ILLUMINANCE_LUX。
// ゲインは昼 1 〜 夜 Moon.NIGHT_ADAPTATION_GAIN (AtmosphereLighting.resolvePunctualAdaptationGain)。
// 露出は tonemap 側で適用するためここには含めない。KHR_lights_punctual の評価結果に 1 回乗算する。
uniform float     u_photometric_to_scene;
uniform float     u_ambient;
// 月光。実際の満月照度は E_sun の約 1/400,000 で暗すぎるため、
// 暗順応した人間の知覚を模した演出スケール (E_sun 単位、0 で無効)。満ち欠けは考慮しない。
uniform vec3      u_moon_dir_gocs;
uniform float     u_moon_illuminance;
// シャドウマップをどの光源でベイクしたかを表す選択マスク。(1,0) = 太陽、(0,1) = 月、(0,0) = シャドウなし。
// 光源方向の可視性は該当光源の直接光にのみ掛かり、空の間接光はシャドウマップでは減衰しない (半球可視率は別の量)。
uniform vec2      u_shadow_light_select;
uniform float     u_multi_scattering_factor;  // MS 物理倍率。multi_scattering の値をそのまま渡す
// 空気遠近アトラスの形状（x: レイヤー数、y: タイル幅、z: 列数、w: 行数）。
// ブロック (タイル + 両側 1px padding) を z×w の格子に敷き詰める。AtmosphereLUT の
// AP プロファイル設定と同期させる。
uniform vec4      u_ap_atlas;

// u_ldr_output と mapray_ldr_tonemap は common/ldr_output.glsl にある。本ファイルの consumer は
// ldr_output.glsl を本ファイルより前に取り込むこと
// （SurfaceMaterial / B3dMaterial / WaterMaterial / PointCloudMaterial）。


// common/atmosphere_math.glsl の transmittance_lut_uv と同一式。
vec2 mapray_transmittance_lut_uv( vec2 unit_range )
{
    return 0.5 / MAPRAY_TRANSMITTANCE_LUT_SIZE
         + unit_range * ( 1.0 - 1.0 / MAPRAY_TRANSMITTANCE_LUT_SIZE );
}

// 透過率 LUT（Bruneton 非線形パラメタ）
// 地平線下 (惑星に遮蔽) なら vec3(0)。
vec3 mapray_atmosphere_T_to_top( float view_height_km, float cos_view_zenith )
{
    float h           = view_height_km;
    float ratio       = u_bottom_radius_km / max( h, 1e-3 );
    float cos_horizon = -sqrt( max( 1.0 - ratio * ratio, 0.0 ) );
    if ( cos_view_zenith < cos_horizon ) return vec3( 0.0 );

    float bottom_sq = u_bottom_radius_km * u_bottom_radius_km;
    float top_sq    = u_top_radius_km * u_top_radius_km;
    float H         = sqrt( max( 0.0, top_sq - bottom_sq ) );
    float rho       = sqrt( max( 0.0, h * h - bottom_sq ) );
    float discr     = h * h * ( cos_view_zenith * cos_view_zenith - 1.0 ) + top_sq;
    float d         = max( 0.0, -h * cos_view_zenith + sqrt( max( discr, 0.0 ) ) );
    float d_min     = u_top_radius_km - h;
    float d_max     = rho + H;
    float x_mu      = ( d_max - d_min > 0.0 ) ? ( d - d_min ) / ( d_max - d_min ) : 0.0;
    float x_r       = ( H > 0.0 ) ? rho / H : 0.0;
    return MAPRAY_TEX( u_transmittance_lut,
                       mapray_transmittance_lut_uv( clamp( vec2( x_mu, x_r ), 0.0, 1.0 ) ) ).rgb;
}


// 月の直接光の透過率。月光の色は MAPRAY_MOONLIGHT_TINT だけで決め、透過率は明るさだけを掛ける。
// 透過率の色まで掛けると、月の仰角 30° 前後で赤みが MOONLIGHT_TINT の青みを打ち消し、灰色になる。
vec3 mapray_atmosphere_moon_T_to_top( float view_height_km, float cos_moon_zenith )
{
    return vec3( dot( mapray_atmosphere_T_to_top( view_height_km, cos_moon_zenith ), MAPRAY_LUMA_WEIGHTS ) );
}


// 多重散乱 LUT を参照する。薄明時の半球アンビエント光に使う。
//
// view_height_km : 惑星中心からの距離 (km)
// cos_sun_zenith : 太陽天頂角の cos
// 返値           : u_multi_scattering_factor を掛けた Ψ_ms。Ψ_ms 自体の Hillaire スケールは
//                   MS LUT 生成側の ISOTROPIC_PHASE = 1/(4π) で決まる
vec3 mapray_atmosphere_psi_ms( float view_height_km, float cos_sun_zenith )
{
    float u = clamp( cos_sun_zenith * 0.5 + 0.5, 0.0, 1.0 );
    float v = clamp( ( view_height_km - u_bottom_radius_km )
                   / max( u_top_radius_km - u_bottom_radius_km, 1e-3 ), 0.0, 1.0 );
    return u_multi_scattering_factor * MAPRAY_TEX( u_multi_scattering_lut, vec2( u, v ) ).rgb;
}


// ランバート半球積分のアンビエント照度: π × Ψ_ms × u_ambient。
// Hillaire 参照実装に合わせた薄明アンビエント光。
vec3 mapray_atmosphere_ambient( float view_height_km, float cos_sun_zenith )
{
    return u_ambient * MAPRAY_PI * mapray_atmosphere_psi_ms( view_height_km, cos_sun_zenith );
}


// 位置 (GOCS [m]) の大気の局所量。返値は惑星中心からの距離 [km] (地表を下限にする)
float mapray_atmosphere_local( vec3 world_position, out vec3 zenith, out float cos_sun_zenith )
{
    vec3  pos_km         = world_position * MAPRAY_METERS_TO_KILOMETERS;
    float view_height_km = max( length( pos_km ), u_bottom_radius_km );
    zenith         = pos_km / view_height_km;
    cos_sun_zenith = clamp( dot( zenith, u_sun_dir_gocs ), -1.0, 1.0 );
    return view_height_km;
}


// 太陽・月が地平線より上にある度合い (地平線を跨ぐ寄与を切り替える)
float mapray_above_horizon( float cos_zenith )
{
    return smoothstep( -MAPRAY_HORIZON_FADE_COS, MAPRAY_HORIZON_FADE_COS, cos_zenith );
}


// 受光点に届く照度の各成分。空・空気遠近・太陽と同じシーン単位 (E_sun = 1)、露出なし、遮蔽項なし。
struct MaprayIrradiance {
    vec3 sun;    // E_sun × T_sun × max(N·L, 0)
    vec3 moon;   // E_moon × T_moon × max(N·M, 0) × 月色 (u_moon_illuminance == 0 なら 0)
    vec3 sky;    // E_sky = u_ambient × π × Ψ_ms × E_sun (法線に依存しない等方的な空の間接光)
};


// normal_gocs    : 法線 (GOCS 方向、正規化済み)
// world_position : GOCS 位置 (m)
//
// 空の inscatter は LUT 内で E_sun が掛かるため、地表も E_sun を掛けて初めて
// `base × T + inscatter` の合成が物理的に整合する。
// 月光は太陽と同じ Transmittance LUT で減光する (地平線下で自動的に 0)。
MaprayIrradiance mapray_irradiance( vec3 normal_gocs, vec3 world_position )
{
    vec3  zenith;
    float cos_sun_zenith;
    float view_height_km  = mapray_atmosphere_local( world_position, zenith, cos_sun_zenith );
    vec3  T_sun           = mapray_atmosphere_T_to_top( view_height_km, cos_sun_zenith );
    float NdotL           = max( dot( normal_gocs, u_sun_dir_gocs ), 0.0 );

    MaprayIrradiance E;
    E.sun  = NdotL * T_sun * u_sun_illuminance;
    E.sky  = mapray_atmosphere_ambient( view_height_km, cos_sun_zenith ) * u_sun_illuminance;
    E.moon = vec3( 0.0 );

    if ( u_moon_illuminance > 0.0 ) {
        float cos_moon_zenith = clamp( dot( zenith, u_moon_dir_gocs ), -1.0, 1.0 );
        vec3  T_moon          = mapray_atmosphere_moon_T_to_top( view_height_km, cos_moon_zenith );
        float NdotM           = max( dot( normal_gocs, u_moon_dir_gocs ), 0.0 );
        E.moon = NdotM * T_moon * u_moon_illuminance * MAPRAY_MOONLIGHT_TINT;
    }
    return E;
}


// 光源ごとの可視性を適用した照度の合算値。
//
// V_shadow : シャドウマップの可視性 (csmSampleVisibility)。u_shadow_light_select が示す光源の直接光にのみ掛かる
// V_sky    : 空の半球可視率 (occlusion テクスチャ。無ければ 1.0)。空の間接光にのみ掛かる
vec3 mapray_shadowed_irradiance( MaprayIrradiance E, float V_shadow, float V_sky )
{
    return E.sun  * mix( 1.0, V_shadow, u_shadow_light_select.x )
         + E.moon * mix( 1.0, V_shadow, u_shadow_light_select.y )
         + E.sky  * V_sky;
}


// ランバート面の線形輝度 = (albedo/π) × 照度 × ground_exposure。
// ambient の π はランバート BRDF の 1/π と相殺する。
// ground_exposure はテクスチャに含まれる照明の二重計上補正 (既定 0.45)。
vec3 mapray_lambert( vec3 albedo_linear, vec3 irradiance )
{
    return ( albedo_linear / MAPRAY_PI ) * irradiance * u_ground_exposure;
}


// 影を受けないランバート面の線形輝度 (点群・地平線下の地面の照り返しなど)。
//
// albedo_linear  : 反射率 (sRGB→linear デコード済み)
// 返値           : (albedo/π) × (E_sun × T_sun × N·L + E_sky + E_moon × T_moon × N·M × 月色) × ground_exposure
vec3 mapray_atmosphere_physical_light( vec3 albedo_linear, vec3 normal_gocs, vec3 world_position )
{
    return mapray_lambert( albedo_linear,
                           mapray_shadowed_irradiance( mapray_irradiance( normal_gocs, world_position ), 1.0, 1.0 ) );
}


// SkyView LUT の座標 (Hillaire 2020 §5.3、atmosphere_skyview_lut.frag の逆写像)。v ∈ [0, 0.5) が空、[0.5, 1] が地平線より下。
// clamp_below_horizon で地平線より下の方向を地平線の値 (v = 0.5) に丸める
vec2 mapray_atmosphere_sky_view_uv( vec3 dir, vec3 zenith, vec3 right, vec3 forward, float view_height_km,
                                    bool clamp_below_horizon )
{
    float height_km           = max( view_height_km, 1e-3 );
    float horizon             = sqrt( max( height_km * height_km - u_bottom_radius_km * u_bottom_radius_km, 0.0 ) );
    float ground_to_horizon   = acos( clamp( horizon / height_km, -1.0, 1.0 ) );
    float zenith_horizon_angle = max( MAPRAY_PI - ground_to_horizon, 1e-3 );

    float view_zenith_angle = acos( clamp( dot( dir, zenith ), -1.0, 1.0 ) );
    if ( clamp_below_horizon ) view_zenith_angle = min( view_zenith_angle, zenith_horizon_angle );

    float v;
    if ( view_zenith_angle < zenith_horizon_angle || clamp_below_horizon ) {
        v = ( 1.0 - sqrt( max( 1.0 - view_zenith_angle / zenith_horizon_angle, 0.0 ) ) ) * 0.5;
    } else {
        float coord = ( view_zenith_angle - zenith_horizon_angle ) / max( ground_to_horizon, 1e-3 );
        v = sqrt( max( coord, 0.0 ) ) * 0.5 + 0.5;
    }
    float azimuth = atan( dot( dir, right ), dot( dir, forward ) );
    return vec2( azimuth / ( 2.0 * MAPRAY_PI ) + 0.5, v );
}


#ifdef MAPRAY_USE_SKY_VIEW
// SkyView LUT (空の描画と同一) を方向で引くための uniform。
// 取り込み側が MAPRAY_USE_SKY_VIEW を定義したときだけ有効にする。sampler を無条件に
// 宣言すると、バインドしない material が texture unit 0 を暗黙に参照してしまう。
uniform bool      u_sky_view_active;
uniform sampler2D u_sky_view_lut;
uniform bool      u_moon_sky_view_active;   // 月の SkyView LUT (月光の散乱) を足すか
uniform sampler2D u_moon_sky_view_lut;      // 太陽の LUT と同じ basis・座標
uniform vec3      u_sky_view_zenith;    // LUT を計算したときのカメラ局所基底 (GOCS)
uniform vec3      u_sky_view_forward;
uniform vec3      u_sky_view_right;
uniform float     u_sky_view_height_km; // 同じく視点高度 (惑星中心からの距離)


// 指定方向の空の線形輝度を SkyView LUT から返す。LUT が無ければ vec3(0)。
//
// パラメタ化は atmosphere.frag の同処理と同一 (変更時は両方を揃えること)。
// LUT はカメラ位置で計算した無限遠の空ドームなので、水面反射のようにカメラ以外を
// 起点とする光線でも方向だけで引く近似になる。地平線より下は地平線値へ丸める。
vec3 mapray_atmosphere_sky_radiance( vec3 dir_gocs )
{
    if ( !u_sky_view_active ) return vec3( 0.0 );

    vec2 uv = mapray_atmosphere_sky_view_uv( dir_gocs, u_sky_view_zenith, u_sky_view_right, u_sky_view_forward,
                                             u_sky_view_height_km, true );

    vec3 sky = MAPRAY_TEX( u_sky_view_lut, uv ).rgb;
    if ( u_moon_sky_view_active ) {
        // 空の描画 (atmosphere.frag) と同じく、月光の散乱は消費側で tint を掛ける。
        sky += MAPRAY_TEX( u_moon_sky_view_lut, uv ).rgb * MAPRAY_MOONLIGHT_TINT;
    }
    return sky;
}
#endif // MAPRAY_USE_SKY_VIEW


// 空気遠近アトラスを参照する。
// 近距離側は near_weight でフェードし黒縁を避ける。
// 返値の rgb は散乱光、a は視線方向の透過率。
//
// layer i は「大気入口を起点」とした大気内の路長を表す。
// (atmosphere_aerial_perspective_lut.frag と対応)。利用側でも
// ピクセルごとに t_into（カメラから大気上端までの真空区間）を引く。
// 地上視点では t_into = 0 となり、宇宙視点でも同じアトラスを使える。
//
vec4 mapray_atmosphere_sample_AP( vec3 world_position )
{
    if ( !u_use_aerial_perspective_lut ) {
        return vec4( 0.0, 0.0, 0.0, 1.0 );
    }

    // atlas ジオメトリは AP プロファイル (地上/宇宙/精細) で変わるため uniform から取る。
    // max() は uniform 未設定 (0) のときの 0 除算ガード。
    float LAYERS_F    = max( u_ap_atlas.x, 1.0 );
    float TILE_W      = max( u_ap_atlas.y, 1.0 );
    float COLS_F      = max( u_ap_atlas.z, 1.0 );
    float ROWS_F      = max( u_ap_atlas.w, 1.0 );
    const float PAD   = 1.0;
    float BLOCK_W     = TILE_W + 2.0 * PAD;
    vec2  ATLAS_SIZE  = vec2( COLS_F, ROWS_F ) * BLOCK_W;

    vec3  view_vec = world_position - u_lut_camera_position;
    float dist     = length( view_vec );

    // ピクセルごとにカメラから大気上端までの真空距離を求め、空気遠近 LUT が
    // 表す大気内路長から差し引く。地上視点では分岐に入らない。
    //
    float top_radius_m  = u_top_radius_km * 1000.0;
    float cam_dot_cam   = dot( u_lut_camera_position, u_lut_camera_position );
    float top_sq        = top_radius_m * top_radius_m;
    float t_into_m      = 0.0;
    if ( cam_dot_cam > top_sq && dist > 1e-3 ) {
        // カメラ視線と大気上端球の最寄り交点。dist はガード済み。
        vec3  ray_dir = view_vec * ( 1.0 / dist );
        float b       = dot( ray_dir, u_lut_camera_position );
        float c       = cam_dot_cam - top_sq;
        float h       = b * b - c;
        // カメラは大気外なので、h >= 0 なら t0 が前方解になる。
        // h < 0 は大気球と交差しない宇宙方向を表す。
        t_into_m = ( h >= 0.0 ) ? max( 0.0, -b - sqrt( h ) ) : dist;
    }
    float dist_in_atmo = max( 0.0, dist - t_into_m );
    float depth_t      = clamp( dist_in_atmo / max( u_aerial_distance, 1.0 ), 0.0, 1.0 );

    float slice_norm  = depth_t * LAYERS_F;
    float near_weight = 1.0;
    if ( slice_norm < 0.5 ) {
        near_weight = clamp( slice_norm * 2.0, 0.0, 1.0 );
        slice_norm  = 0.5;
    }
    float w        = sqrt( slice_norm / LAYERS_F );
    float slice_f  = clamp( w * LAYERS_F - 0.5, 0.0, LAYERS_F - 1.0 );
    // 深度レイヤの区分線形補間は折れ目誤差がレイヤ境界の等距離面 (宇宙視点では
    // ディスク上の同心円) に整列し、バンディングとして知覚される。
    // 宇宙プロファイル (層数が多い側) に限り、スクリーン座標の IGN 三角ディザで
    // slice 座標を ±MAPRAY_AERIAL_PERSPECTIVE_SLICE_DITHER レイヤ揺らし、折れ目を無相関ノイズに分散する。
    // 地上プロファイルは対象外 = 地上ビューの描画は bit-identical に保つ。
    // フレーム項なしの決定的ディザなので静止画でも安定し、LUT 更新スキップとも無干渉。
    if ( LAYERS_F > float( MAPRAY_AERIAL_PERSPECTIVE_LAYERS ) ) {
        float ign = fract( MAPRAY_IGN_COEFFS.z * fract( MAPRAY_IGN_COEFFS.x * gl_FragCoord.x
                                                      + MAPRAY_IGN_COEFFS.y * gl_FragCoord.y ) );
        float tri = ( ign < 0.5 ) ? ( sqrt( 2.0 * ign ) - 1.0 )
                                  : ( 1.0 - sqrt( 2.0 - 2.0 * ign ) );
        slice_f = clamp( slice_f + MAPRAY_AERIAL_PERSPECTIVE_SLICE_DITHER * tri, 0.0, LAYERS_F - 1.0 );
    }
    float slice_lo = floor( slice_f );
    float slice_hi = min( slice_lo + 1.0, LAYERS_F - 1.0 );
    float frac     = slice_f - slice_lo;

    vec2  screen_uv  = gl_FragCoord.xy / max( u_screen_size, vec2( 1.0 ) );
    // スライス番号 → 格子内の (列, 行) ブロック位置 → アトラス UV。
    // lo/hi スライスは行をまたぎ得るため、それぞれ独立に座標を求める。
    float row_lo = floor( slice_lo / COLS_F );
    float row_hi = floor( slice_hi / COLS_F );
    vec2  base_lo = vec2( slice_lo - row_lo * COLS_F, row_lo ) * BLOCK_W;
    vec2  base_hi = vec2( slice_hi - row_hi * COLS_F, row_hi ) * BLOCK_W;
    vec2  in_tile = vec2( PAD ) + screen_uv * TILE_W;
    vec4  ap_lo   = MAPRAY_TEX( u_aerial_perspective_lut, ( base_lo + in_tile ) / ATLAS_SIZE );
    vec4  ap_hi   = MAPRAY_TEX( u_aerial_perspective_lut, ( base_hi + in_tile ) / ATLAS_SIZE );
    vec4  ap      = mix( ap_lo, ap_hi, frac );

    ap.rgb *= near_weight;
    ap.a    = mix( 1.0, ap.a, near_weight );
    return ap;
}


// Hillaire 物理合成（線形 HDR）:
//    composed = base_linear × T + inscatter
//
// Mapray のテクスチャは sRGB のまま GPU にアップロードされるので、
// pow(., 2.2) で線形化してから加算する。AP=0 なら base をそのまま返す。
// 出力は線形 HDR FBO へ書き、後段でトーンマップとガンマ補正を行う。
// base が既に線形値のとき用。pow を二重に掛けないため、
// ライティング項を sRGB→linear デコードに巻き込まずに済む。
vec3 mapray_atmosphere_compose_AP_linear( vec3 base_linear, vec3 world_position )
{
    // 空気遠近が無効なフレーム (u_aerial_lut_blend == 0) は、下の mix が
    // base_linear をそのまま返す。LUT サンプルと昼夜境界フェードを全画素で払う意味が
    // ないので先に抜ける。
    if ( u_aerial_lut_blend <= 0.0 ) {
        return base_linear;
    }

    vec4  ap        = mapray_atmosphere_sample_AP( world_position );
    float trans     = clamp( ap.a, 0.0, 1.0 );
    vec3  inscatter = ap.rgb;
    vec3  composed  = base_linear * trans + inscatter;

    // 昼夜境界での空気遠近 LUT 解像度由来のブロックノイズ対策。
    // 太陽影側の inscatter は小さいので、cos_sun_zenith に基づき AP blend を
    // smoothstep でフェードさせ、見た目を保ったままブロックノイズを抑える。
    // u_sun_dir_gocs は CPU 側で正規化済み、world_position は GOCS 原点(惑星中心)起点。
    float r2             = dot( world_position, world_position );
    float inv_r          = inversesqrt( max( r2, 1.0 ) );
    float cos_sun_zenith = dot( u_sun_dir_gocs, world_position ) * inv_r;
    // 昼夜境界フェードの開始/終了（cos_sun_zenith 空間）。
    float blend = u_aerial_lut_blend * smoothstep( MAPRAY_TERMINATOR_FADE_BEGIN_COS, MAPRAY_TERMINATOR_FADE_END_COS, cos_sun_zenith );

    return mix( base_linear, composed, blend );
}


// sRGB の base を受ける版（ライティング非適用の素テクスチャ色など）。
// 線形化してから線形版コアへ委譲する。
vec3 mapray_atmosphere_compose_AP( vec3 base_srgb, vec3 world_position )
{
    vec3 base_linear = pow( base_srgb, vec3( 2.2 ) ) * u_inv_ldr_exposure;
    return mapray_atmosphere_compose_AP_linear( base_linear, world_position );
}
