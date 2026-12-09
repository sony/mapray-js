// symbol.vert.wgsl の出力と symbol_color.frag.wgsl・symbol_color_rid.frag.wgsl・symbol_sdfield.frag.wgsl・symbol_sdfield_rid.frag.wgsl の入力

struct SymbolVertex {
    @builtin(position) position : vec4<f32>,
    @location(0)       texcoord : vec2<f32>,
};
