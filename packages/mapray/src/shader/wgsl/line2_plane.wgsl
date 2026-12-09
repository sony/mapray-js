// line2.vert.wgsl と line2.frag.wgsl が共有する、平面までの符号付き距離

fn getPlaneDistance( plane_normal : vec4<f32>, position : vec3<f32> ) -> f32
{
    // plane_normal.w には vs 側で計算した特定の値が入っている
    return dot( plane_normal.xyz, position ) + plane_normal.w;
}
