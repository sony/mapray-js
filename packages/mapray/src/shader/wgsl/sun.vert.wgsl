//
// Modified from GPU Gems 2 (https://developer.nvidia.com/gpugems/GPUGems2/gpugems2_chapter16.html)
// Includes the following third-party code.
//
// s_p_oneil@hotmail.com
// Copyright (c) 2000, Sean O'Neil
// All rights reserved.
//
// Redistribution and use in source and binary forms, with or without
// modification, are permitted provided that the following conditions are met:
//
// * Redistributions of source code must retain the above copyright notice,
//   this list of conditions and the following disclaimer.
// * Redistributions in binary form must reproduce the above copyright notice,
//   this list of conditions and the following disclaimer in the documentation
//   and/or other materials provided with the distribution.
// * Neither the name of this project nor the names of its contributors
//   may be used to endorse or promote products derived from this software
//   without specific prior written permission.
//
// THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
// AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
// IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
// ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE
// LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
// CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
// SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
// INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
// CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
// ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
// POSSIBILITY OF SUCH DAMAGE.


// 太陽 (頂点シェーダ)。
// 頂点シェーダでは画面座標の微分を使えないため、LUT のミップレベルを明示する。

#include "common/clip_space.wgsl"
#include "common/disc_transmittance.wgsl"

// ディスク内放射状減衰の急峻化指数 (sun.vert と同じ)
const DISC_CORE_FALLOFF = 16.0;


// sun.vert の legacy_sun_transmittance と同じ式・定数。O'Neil (GPU Gems 2) の大気による太陽の透過率
fn legacy_sun_transmittance() -> vec3<f32>
{
    let sun_pos  = u_view.u_sun_direction * MAPRAY_LEGACY_SUN_DISTANCE;
    let ray      = normalize( sun_pos - u_draw.u_legacy_camera_position );
    let h_normal = ( u_draw.u_legacy_camera_height - MAPRAY_LEGACY_PLANET_RADIUS )
                 / ( MAPRAY_LEGACY_ATMOSPHERE_RADIUS - MAPRAY_LEGACY_PLANET_RADIUS );
    let density  = exp( -h_normal / u_draw.u_scale_depth );

    let cos_th  = dot( ray, u_draw.u_legacy_camera_position ) / u_draw.u_legacy_camera_height;
    let x       = 1.0 - cos_th;
    let scale   = u_draw.u_scale_depth * exp( -0.00287 + x * ( 0.459 + x * ( 3.83 + x * ( -6.80 + x * 5.25 ) ) ) );
    let scatter = density * scale;
    return exp( -scatter * ( MAPRAY_LEGACY_INV_WAVELENGTH4 * u_draw.u_kr * 4.0 * MAPRAY_PI + u_draw.u_km * 4.0 * MAPRAY_PI ) );
}


// centroid は sun.vert と同じ理由。MSAA の縁のピクセルで外挿すると外側のリングの頂点に黒い点が出る
struct SunVertex {
    @builtin(position)                          position : vec4<f32>,
    @location(0) @interpolate(perspective, centroid) color : vec4<f32>,
};

@vertex
fn main( @location(0) a_position : vec3<f32>,
         @location(1) a_glow     : f32 ) -> SunVertex
{
    var out : SunVertex;
    out.position = mapray_clip_space( u_draw.u_billboard_matrix * vec4<f32>( a_position, 1.0 ) );

    if ( u_draw.u_legacy_glow != 0u ) {
        // 輝度 (u_disc_radiance = Sun.illuminance) は fragment で掛ける。
        out.color = vec4<f32>( legacy_sun_transmittance() * a_glow, 1.0 );
        return out;
    }

    var t_sun = vec3<f32>( 1.0 );
    if ( u_sun_disc.u_atmosphere_lut_ready != 0u ) {
        let zenith      = normalize( u_view.u_camera_position );
        let view_height = max( u_sun_disc.u_camera_height_km, u_sun_disc.u_bottom_radius_km );
        let cos_zenith  = clamp( dot( zenith, u_view.u_sun_direction ), -1.0, 1.0 );
        t_sun = disc_transmittance( view_height, cos_zenith );
    }

    // 物理輝度は fragment で掛ける。10^4 オーダーの絶対値を varying に含めない。
    let core = pow( a_glow, DISC_CORE_FALLOFF );
    out.color = vec4<f32>( t_sun * core, 1.0 );
    return out;
}
