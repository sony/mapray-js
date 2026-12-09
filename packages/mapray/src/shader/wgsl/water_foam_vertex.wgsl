// water_foam.vert.wgsl の出力と water_foam.frag.wgsl の入力

struct WaterFoamVertex {
    @builtin(position) position : vec4<f32>,
    @location(0)       uv       : vec2<f32>,
};
