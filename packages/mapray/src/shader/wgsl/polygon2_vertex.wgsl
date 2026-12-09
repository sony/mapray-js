// polygon2.vert.wgsl の出力と polygon2.frag.wgsl の入力

struct Polygon2Vertex {
    @builtin(position) position    : vec4<f32>,
    @location(0)       lit_diffuse : vec3<f32>,
};
