/**
 * Modified from GPU Gems 2 (https://developer.nvidia.com/gpugems/GPUGems2/gpugems2_chapter16.html)
 * Includes the following third-party code.
 *
 * s_p_oneil@hotmail.com
 * Copyright (c) 2000, Sean O'Neil
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions are met:
 *
 * * Redistributions of source code must retain the above copyright notice,
 *   this list of conditions and the following disclaimer.
 * * Redistributions in binary form must reproduce the above copyright notice,
 *   this list of conditions and the following disclaimer in the documentation
 *   and/or other materials provided with the distribution.
 * * Neither the name of this project nor the names of its contributors
 *   may be used to endorse or promote products derived from this software
 *   without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
 * AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
 * IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
 * ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE
 * LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
 * CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
 * SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
 * INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
 * CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
 * ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
 * POSSIBILITY OF SUCH DAMAGE.
 */


// 太陽 (頂点シェーダ)。
// 太陽ディスクの地平線赤化は Hillaire Transmittance LUT (カメラ→太陽方向の大気透過率) で表す。
// 大気が無い LDR 直描画 (u_legacy_glow) だけは、bloom が無く halo を作れないので
// 表示色の glow と O'Neil の赤化を描く。

uniform mat4  u_billboard_matrix;
uniform vec3  u_sun_direction;      // 太陽方向 (GOCS, 正規化)

// 大気透過率 (Hillaire Transmittance LUT)。
uniform bool      u_atmosphere_lut_ready;
uniform sampler2D u_transmittance_lut;
uniform vec3      u_camera_position;    // カメラ位置 (GOCS, m)。zenith 方向の算出に使う。
uniform float     u_camera_height_km;   // カメラ高度 (km, 惑星中心からの距離)
uniform float     u_bottom_radius_km;
uniform float     u_top_radius_km;

// 大気なしの LDR 直描画用の glow (u_legacy_glow が真のときだけ使う)。
uniform bool  u_legacy_glow;
uniform vec3  u_legacy_camera_position;   // カメラ位置 (GOCS, 1/1000000 m)
uniform float u_legacy_camera_height;     // カメラの地心距離 (1/1000000 m)
uniform float u_kr;                       // LEGACY_SUN_KR
uniform float u_km;                       // LEGACY_SUN_KM
uniform float u_scale_depth;              // LEGACY_SUN_SCALE_DEPTH

in vec3  a_position;
in float a_glow;

// centroid: MSAA の縁の画素でも三角形の内側で補間させる。画素中心で評価すると外挿になり、
// 頂点で pow を掛けてリング間で急に落ちる値が負へ振れて、外側のリングの頂点に黒い点が出る。
centroid out vec4 v_color;

// ディスク内放射状減衰の急峻化指数。HDR+bloom では内核のみ HDR 化し halo は bloom に任せる。
// この指数で外周を潰すと a_glow≈0.7 以下が threshold 未満となり ~0.5° の物理 disc に落ちる。
const float DISC_CORE_FALLOFF = 16.0;


// common/atmosphere_math.glsl の transmittance_lut_uv と同一式。
vec2 mapray_transmittance_lut_uv( vec2 unit_range )
{
    return 0.5 / MAPRAY_TRANSMITTANCE_LUT_SIZE
         + unit_range * ( 1.0 - 1.0 / MAPRAY_TRANSMITTANCE_LUT_SIZE );
}


// Bruneton 2017 Table 4 のパラメタ化で Transmittance LUT を引く (地表/b3d と同一の数式)。
vec3
sun_transmittance( float view_height_km, float cos_zenith )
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


// O'Neil (GPU Gems 2) の大気による太陽の透過率。
vec3
legacy_sun_transmittance()
{
    const float sun_length        = MAPRAY_LEGACY_SUN_DISTANCE;
    const float planet_radius     = MAPRAY_LEGACY_PLANET_RADIUS;
    const float atmosphere_radius = MAPRAY_LEGACY_ATMOSPHERE_RADIUS;
    const vec3  inv_wave_length   = MAPRAY_LEGACY_INV_WAVELENGTH4;

    vec3  sun_pos  = u_sun_direction * sun_length;
    vec3  ray      = normalize( sun_pos - u_legacy_camera_position );
    float h_normal = ( u_legacy_camera_height - planet_radius ) / ( atmosphere_radius - planet_radius );
    float density  = exp( -h_normal / u_scale_depth );

    float cos_th  = dot( ray, u_legacy_camera_position ) / u_legacy_camera_height;
    float x       = 1.0 - cos_th;
    float scale   = u_scale_depth * exp( -0.00287 + x * ( 0.459 + x * ( 3.83 + x * ( -6.80 + x * 5.25 ) ) ) );
    float scatter = density * scale;
    return exp( -scatter * ( inv_wave_length * u_kr * 4.0 * MAPRAY_PI + u_km * 4.0 * MAPRAY_PI ) );
}


void
main()
{
    gl_Position = u_billboard_matrix * vec4( a_position, 1.0 );

    if ( u_legacy_glow ) {
        // 輝度 (u_disc_radiance = Sun.illuminance) は fragment で掛ける。
        v_color = vec4( legacy_sun_transmittance() * a_glow, 1.0 );
        return;
    }

    vec3 t_sun = vec3( 1.0 );
    if ( u_atmosphere_lut_ready ) {
        vec3  zenith      = normalize( u_camera_position );
        float view_height = max( u_camera_height_km, u_bottom_radius_km );
        float cos_zenith  = clamp( dot( zenith, u_sun_direction ), -1.0, 1.0 );
        t_sun = sun_transmittance( view_height, cos_zenith );
    }

    // 物理輝度は fragment で掛ける。10^4 オーダーの絶対値を varying に載せない。
    float core = pow( a_glow, DISC_CORE_FALLOFF );
    v_color = vec4( t_sun * core, 1.0 );
}
