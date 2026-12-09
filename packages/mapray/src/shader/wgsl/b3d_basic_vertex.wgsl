// b3d_basic.vert.wgsl の出力と b3d_basic.frag.wgsl の入力

struct B3dVertex {
    @builtin(position) position      : vec4<f32>,
    @location(0)       normal        : vec3<f32>,   // 視点座標系
    @location(1)       gocs_normal   : vec3<f32>,
    @location(2)       texcoord      : vec2<f32>,
    @location(3)       gocs_position : vec3<f32>,
    @location(4)       view_position : vec3<f32>,   // 視点座標 (影のサンプル位置・ライトグリッド用)
};
