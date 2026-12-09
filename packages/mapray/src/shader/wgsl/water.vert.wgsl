// 頂点シェーダでは画面座標の微分を使えないため、LUT のミップレベルを明示する。

#include "common/clip_space.wgsl"

#include "water_vertex.wgsl"

@vertex
fn main( @location(0) a_position : vec4<f32>,
         @location(1) a_normal   : vec3<f32> ) -> WaterVertex
{
    var out : WaterVertex;
    out.position   = mapray_clip_space( u_draw.u_obj_to_clip * a_position );
    out.v_position = a_position;
    out.v_normal   = a_normal;

    let vertex_position = ( u_draw.u_obj_to_gocs * a_position ).xyz;
    out.v_gocs_position = vertex_position;

    // 多重散乱 LUT の天頂方向の半球散乱光に u_ambient·π を掛け [0,1] に clamp する。
    // 環境シェーダー OFF / 大気なしでは LUT が更新されないので固定 ambient に戻す。
    var sky_ambient  = vec3<f32>( clamp( u_atmosphere.u_ambient, 0.0, 1.0 ) );
    var moon_ambient = vec3<f32>( 0.0 );
    if ( u_atmosphere.u_atmosphere_lut_ready != 0u ) {
        let pos_km         = vertex_position * 0.001;
        let view_height_km = max( length( pos_km ), u_atmosphere.u_bottom_radius_km );
        let zenith         = pos_km / view_height_km;
        let ms_v           = clamp( ( view_height_km - u_atmosphere.u_bottom_radius_km )
                                  / max( u_atmosphere.u_top_radius_km - u_atmosphere.u_bottom_radius_km, 1e-3 ), 0.0, 1.0 );
        let cos_sun_zenith = clamp( dot( zenith, u_atmosphere.u_sun_dir_gocs ), -1.0, 1.0 );
        let ms_u           = clamp( cos_sun_zenith * 0.5 + 0.5, 0.0, 1.0 );
        let psi_ms         = textureSampleLevel( u_multi_scattering_lut, u_multi_scattering_lut_sampler,
                                                 vec2<f32>( ms_u, ms_v ), 0.0 ).rgb;
        // u_multi_scattering_factor は TS 側で正規化済みの物理倍率。
        sky_ambient = clamp( u_atmosphere.u_multi_scattering_factor * u_atmosphere.u_ambient * MAPRAY_PI * psi_ms,
                             vec3<f32>( 0.0 ), vec3<f32>( 1.0 ) );

        // 月も太陽と同じ Ψ_ms で半球散乱光を持つ (地表と同じ形)。
        if ( u_atmosphere.u_moon_illuminance > 0.0 ) {
            let cos_moon_zenith = clamp( dot( zenith, u_atmosphere.u_moon_dir_gocs ), -1.0, 1.0 );
            let mm_u            = clamp( cos_moon_zenith * 0.5 + 0.5, 0.0, 1.0 );
            let psi_ms_moon     = textureSampleLevel( u_multi_scattering_lut, u_multi_scattering_lut_sampler,
                                                      vec2<f32>( mm_u, ms_v ), 0.0 ).rgb;
            moon_ambient = clamp( u_atmosphere.u_multi_scattering_factor * u_atmosphere.u_ambient * MAPRAY_PI * psi_ms_moon,
                                  vec3<f32>( 0.0 ), vec3<f32>( 1.0 ) );
        }
    }

    out.v_sky_ambient  = sky_ambient;
    out.v_moon_ambient = moon_ambient;
    return out;
}
