// 空気遠近 LUT。Hillaire 2020 5.4 節に対応。
// layer 群を「列 × 行」の格子にタイリングした 2D アトラス (RGBA16F)。
// 各レイヤーは二乗分布で深度を割り当てる:
//   w_i = (i + 0.5) / LAYERS,   t_far_i = w_i² × max_distance
// → 近距離側に解像度が集中する。
//
// 出力: rgb は線形散乱光、a は平均透過率。
//
// 共通の uniform と関数は common/atmosphere_math.glsl にある (AtmosphereLUT.ts が前に結合する)。

in vec2 v_texcoord;
layout(location = 0) out vec4 o_color;

uniform float u_mie_phase_g;
uniform float u_sun_illuminance;

uniform vec3  u_sun_direction;
uniform vec3  u_view_position_km;       // camera in km, planet center origin
uniform vec3  u_corner_00;              // GOCS direction (m units OK; we normalize)
uniform vec3  u_corner_10;
uniform vec3  u_corner_01;
uniform vec3  u_corner_11;
uniform float u_max_distance_km;

uniform int   u_layer_count;
uniform int   u_cols;           // アトラスの列数 (layer_count = cols × rows)
uniform int   u_step_count;
uniform float u_block_width;
uniform float u_tile_width;
uniform float u_pad_pixels;

// u_step_count の上限 MAPRAY_LUT_MAX_STEP_COUNT でループを括り、シェーダーが展開できる形を保つ。
// 地面ヒット後も積分を延長する距離 (km)。main() の t_atm 計算のコメントを参照。
const float GROUND_EXTEND_KM = 300.0;

void main() {
    // アトラス格子: 列×行に layer をタイリングし 1 パスで描画する (テクスチャ幅上限 8192px の回避)。
    // gl_FragCoord から col/row/layer を除算・剰余で逆算する。
    int   col         = int( gl_FragCoord.x / u_block_width );
    int   row         = int( gl_FragCoord.y / u_block_width );
    int   layer_index = row * u_cols + col;
    float local_x     = gl_FragCoord.x - float( col ) * u_block_width;
    float local_y     = gl_FragCoord.y - float( row ) * u_block_width;

    // ブロック内ピクセルを画面 UV に変換する (padding 画素は clamp で端を複製 =
    // 隣接ブロックへの bilinear 滲み防止。縦方向も同様)。
    float screen_uv_x = clamp( ( local_x - u_pad_pixels ) / u_tile_width, 0.0, 1.0 );
    float screen_uv_y = clamp( ( local_y - u_pad_pixels ) / u_tile_width, 0.0, 1.0 );

    vec3 dir_bot = mix( u_corner_00, u_corner_10, screen_uv_x );
    vec3 dir_top = mix( u_corner_01, u_corner_11, screen_uv_x );
    vec3 ray_dir = normalize( mix( dir_bot, dir_top, screen_uv_y ) );

    // レイヤー i の二乗分布深度。t_far は大気入口を起点とした路長。
    // カメラ起点だと宇宙視点で深度分布が真空区間に潰れ、有効レイヤーが数枚に減ってバンディングが出る。
    // 利用側も同じ t_into を引き、地上視点と宇宙視点を揃える。
    float w_i   = ( float( layer_index ) + 0.5 ) / float( u_layer_count );
    float t_far = w_i * w_i * u_max_distance_km;

    vec3 world_pos = u_view_position_km;
    vec3 sun_dir   = normalize( u_sun_direction );

    float view_height = length( world_pos );
    float t_top;
    if ( view_height >= u_top_radius ) {
        // LUT の参照側も実際の大気上端を路長の起点にする。
        vec2 interval = ray_sphere_interval( world_pos, ray_dir, u_top_radius );
        t_top = interval.y - interval.x;
        if ( t_top <= 0.0 ) {
            o_color = vec4( 0.0, 0.0, 0.0, 1.0 );
            return;
        }
        world_pos += ray_dir * interval.x;
    } else {
        t_top = ray_sphere_nearest( world_pos, ray_dir, u_top_radius );
    }

    // 大気上端 (出口) までの距離。地面ヒット後も GROUND_EXTEND_KM まで積分を延長する:
    // 地面で打ち切ると slice 間補間で飽和値と途中値が混ざり、宇宙視点に同心円状のバンディングが出るため。
    // 延長部は補間の補助にのみ使われ、利用側は地面以深を直接参照しない。
    // 打ち切り距離はレイヤー間隔の最大値を覆う範囲で、深い layer の dt 粗化を防ぐ値。
    float t_bot = ray_sphere_nearest( world_pos, ray_dir, u_bottom_radius );
    float t_atm = ( t_top > 0.0 ) ? t_top : 0.0;

    if ( t_bot > 0.0 ) {
        t_atm = min( t_atm, t_bot + GROUND_EXTEND_KM );
    }
    float t_max = min( t_far, t_atm );

    // 大気を通らない場合は黒 (透明) を返して早期終了する。
    if ( t_max <= 0.0 ) {
        o_color = vec4( 0.0, 0.0, 0.0, 1.0 );
        return;
    }

    // 品質プリセットで遠方レイヤーのレイマーチ回数を抑える。
    int steps = ( layer_index + 1 ) * 2;
    steps = min( steps, clamp( u_step_count, 1, MAPRAY_LUT_MAX_STEP_COUNT ) );

    float dt = t_max / float( steps );
    float cos_sun_view = dot( sun_dir, ray_dir );
    float phase_r = rayleigh_phase( cos_sun_view );
    float phase_m = cornette_shanks( cos_sun_view, u_mie_phase_g );

    vec3 luminance = vec3( 0.0 );
    vec3 throughput = vec3( 1.0 );

    for ( int i = 0; i < MAPRAY_LUT_MAX_STEP_COUNT; i++ ) {
        if ( i >= steps ) break;
        float t = ( float( i ) + 0.5 ) * dt;

        vec3 sample_pos = world_pos + t * ray_dir;
        float r_km = length( sample_pos );
        // 地面延長部 (r < bottom) のサンプルは海面密度に飽和させる
        float h_km = max( r_km - u_bottom_radius, 0.0 );
        vec3 zenith = sample_pos / r_km;

        ScatterMedium m = calc_scatter_medium( h_km );
        vec3 sample_T = exp( -m.extinction * dt );

        float cos_sun_zenith = dot( sun_dir, zenith );
        vec3 T_sun = sample_transmittance_to_top( r_km, cos_sun_zenith );

        // 惑星影。判定の形は atmosphere_skyview_lut.frag を参照。
        float shadow_ratio    = u_bottom_radius / max( r_km, 1e-3 );
        float cos_sun_horizon = -sqrt( max( 1.0 - shadow_ratio * shadow_ratio, 0.0 ) );
        float shadow = ( cos_sun_zenith < cos_sun_horizon ) ? 0.0 : 1.0;

        vec3 phase_scatter = m.mie_scattering * phase_m + m.rayleigh_scattering * phase_r;
        vec3 ms_lum = sample_multi_scattering( r_km, cos_sun_zenith );

        vec3 scattered = u_sun_illuminance * (
              shadow * T_sun * phase_scatter
            + ms_lum * m.scattering );

        vec3 inv_sigma = 1.0 / max( m.extinction, vec3( 1e-7 ) );
        vec3 integrated = ( scattered - scattered * sample_T ) * inv_sigma;
        luminance += throughput * integrated;
        throughput *= sample_T;
    }

    // 出力 alpha は透過率。base * trans + inscatter で合成するので、消費側で a をそのまま乗ずる。
    float trans_scalar = clamp( ( throughput.r + throughput.g + throughput.b ) / 3.0, 0.0, 1.0 );
    o_color = vec4( luminance, trans_scalar );
}
