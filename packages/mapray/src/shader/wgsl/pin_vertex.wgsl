// pin.vert.wgsl の出力と pin.frag.wgsl の入力

struct PinVertex {
    @builtin(position) position     : vec4<f32>,
    @location(0)       texcoord     : vec2<f32>,
    @location(1)       maskcoord    : vec2<f32>,
    @location(2)       edge_dist    : f32,
    @location(3)       fg_color     : vec3<f32>,
    @location(4)       bg_color     : vec3<f32>,
    @location(5)       border_color : vec3<f32>,
};
