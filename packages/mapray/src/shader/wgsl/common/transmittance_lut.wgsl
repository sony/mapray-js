#ifndef MAPRAY_TRANSMITTANCE_LUT_WGSL
#define MAPRAY_TRANSMITTANCE_LUT_WGSL

// Bruneton 2017 の GetTextureCoordFromUnitRange に従い、[0, 1] の両端を
// 透過率 LUT の端のテクセルの中心に対応付ける。
fn mapray_transmittance_lut_uv( unit_range : vec2<f32> ) -> vec2<f32>
{
    return 0.5 / MAPRAY_TRANSMITTANCE_LUT_SIZE
         + unit_range * ( 1.0 - 1.0 / MAPRAY_TRANSMITTANCE_LUT_SIZE );
}


fn transmittance_lut_unit_range( uv : vec2<f32> ) -> vec2<f32>
{
    return ( uv - 0.5 / MAPRAY_TRANSMITTANCE_LUT_SIZE )
         / ( 1.0 - 1.0 / MAPRAY_TRANSMITTANCE_LUT_SIZE );
}

#endif
