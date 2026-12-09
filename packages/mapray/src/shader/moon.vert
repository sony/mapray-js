/**
 * 月 (頂点シェーダ)。
 *
 * 月ディスクは太陽ディスク (sun.vert) と同型に扱う。すなわち明るさは HDR 物理輝度
 * (u_disc_radiance) で与え、地平線付近の減光・赤化は Hillaire Transmittance LUT
 * (カメラ→月方向の大気透過率) で表す。
 * これにより HDR FBO 上で「月マスク(黒) → 大気 inscatter を加算 → 月放射を加算」の
 * 3 段合成が L = L_moon・T + L_sky として成立する。
 */

uniform mat4  u_moon_matrix;
uniform mat4  u_billboard_matrix;

in vec3 a_position;
in vec2 a_texcoord;     // テクスチャ座標

out vec4 v_color;
out vec2 v_texcoord;       // テクスチャ座標


#ifndef MASK_MOON

uniform vec3  u_sun_direction;      // 太陽方向 (GOCS, 正規化)。月面の昼夜境界に使う。
uniform vec3  u_moon_direction;     // 月方向 (GOCS, 正規化)。大気透過率の参照に使う。

// 月 disc の HDR 物理輝度。= (E_moon/Ω_moon) × user_intensity。露出は tonemap 側。
uniform float u_disc_radiance;

// 大気透過率 (Hillaire Transmittance LUT)。
uniform bool      u_atmosphere_lut_ready;
uniform sampler2D u_transmittance_lut;
uniform vec3      u_camera_position;    // カメラ位置 (GOCS, m)。zenith 方向の算出に使う。
uniform float     u_camera_height_km;   // カメラ高度 (km, 惑星中心からの距離)
uniform float     u_bottom_radius_km;
uniform float     u_top_radius_km;


float sigmoid( float a, float x )
{
    return 1.0 / ( 1.0 + exp( -( a * x )) );
}


// common/atmosphere_math.glsl の transmittance_lut_uv と同一式。
vec2 mapray_transmittance_lut_uv( vec2 unit_range )
{
    return 0.5 / MAPRAY_TRANSMITTANCE_LUT_SIZE
         + unit_range * ( 1.0 - 1.0 / MAPRAY_TRANSMITTANCE_LUT_SIZE );
}


// Bruneton 2017 Table 4 のパラメタ化で Transmittance LUT を引く (sun.vert と同一の数式)。
vec3
moon_transmittance( float view_height_km, float cos_zenith )
{
    float bottom_sq = u_bottom_radius_km * u_bottom_radius_km;
    float top_sq    = u_top_radius_km * u_top_radius_km;
    float horizon   = sqrt( max( 0.0, top_sq - bottom_sq ) );
    float rho       = sqrt( max( 0.0, view_height_km * view_height_km - bottom_sq ) );
    float discr     = view_height_km * view_height_km * ( cos_zenith * cos_zenith - 1.0 ) + top_sq;
    float d_top     = max( 0.0, -view_height_km * cos_zenith + sqrt( max( discr, 0.0 ) ) );
    float d_min     = u_top_radius_km - view_height_km;
    float d_max     = rho + horizon;
    float lut_u = ( d_max - d_min > 0.0 ) ? ( d_top - d_min ) / ( d_max - d_min ) : 0.0;
    float lut_v = ( horizon > 0.0 ) ? rho / horizon : 0.0;
    vec2 uv = mapray_transmittance_lut_uv( clamp( vec2( lut_u, lut_v ), 0.0, 1.0 ) );
    return texture( u_transmittance_lut, uv ).rgb;
}

#endif


void
main()
{
    vec3 moon =  mat3( u_moon_matrix ) * a_position;
    gl_Position = u_billboard_matrix * vec4( moon, 1.0 );

#ifndef MASK_MOON
    vec3 t_moon = vec3( 1.0 );
    if ( u_atmosphere_lut_ready ) {
        vec3  zenith      = normalize( u_camera_position );
        float view_height = max( u_camera_height_km, u_bottom_radius_km );
        float cos_zenith  = clamp( dot( zenith, u_moon_direction ), -1.0, 1.0 );
        t_moon = moon_transmittance( view_height, cos_zenith );
    }

    // lighting (月面の昼夜境界)
    float moon_light = sigmoid ( MAPRAY_TERMINATOR_SIGMOID_GAIN, dot( u_sun_direction, normalize( moon ) ) );
    v_color = vec4( t_moon * ( moon_light * u_disc_radiance ), 1.0 );
    v_texcoord = a_texcoord;
#endif

}
