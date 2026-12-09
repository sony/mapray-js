// model_depth.vert.wgsl の出力と model_depth_cutout.frag.wgsl の入力。@location は model_vertex.wgsl の ModelVertex と同じ番号にする
// (頂点フックの深度のバリアントは model.vert.wgsl の出力を受ける)

struct ModelDepthVertex {
    @builtin(position) position : vec4<f32>,
#ifdef ALPHA_CUTOFF
    @location(0) v_texcoord : vec2<f32>,
#ifdef HAS_TEXCOORD_1
    @location(1) v_texcoord1 : vec2<f32>,
#endif
#ifdef HAS_INSTANCING
    @location(9) v_instance_color : vec4<f32>,
#endif
#endif
};
