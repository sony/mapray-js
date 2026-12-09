// image_icon.vert.wgsl の出力と image_icon.frag.wgsl・image_icon_rid.frag.wgsl の入力

struct IconVertex {
    @builtin(position) position : vec4<f32>,
    @location(0)       texcoord : vec2<f32>,
};
