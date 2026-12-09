// model.vert.wgsl の出力と model.frag.wgsl の入力

struct ModelVertex {
    @builtin(position) position : vec4<f32>,
    @location(0) v_texcoord : vec2<f32>,
#ifdef HAS_TEXCOORD_1
    @location(1) v_texcoord1 : vec2<f32>,
#endif
    @location(2) v_gocs_position : vec3<f32>,
    // 法線マップ dFdx TBN 派生用の translation 抜きの相対座標。v_gocs_position は ~6M m で fp32 の微分が丸めで失われる
    @location(3) v_local_gocs : vec3<f32>,
    // ライトグリッド・CSM 影は view 空間で計算する (GOCS の fp32 精度破綻の回避)。
    @location(4) v_view_position : vec3<f32>,
#ifdef HAS_NORMAL
    @location(5) v_gocs_normal : vec3<f32>,
#endif
#ifdef HAS_TANGENT
    @location(6) v_gocs_tangent : vec3<f32>,
    @location(7) v_gocs_bitangent : vec3<f32>,
#endif
#ifdef VERTEX_COLOR
    @location(8) v_vertex_color : vec3<f32>,
#endif
#ifdef HAS_INSTANCING
    @location(9) v_instance_color : vec4<f32>,
#endif
#ifdef MAPRAY_HOOK_CUSTOM0
    @location(10) v_hook_custom0 : vec4<f32>,
#endif
#ifdef MAPRAY_HOOK_CUSTOM1
    @location(11) v_hook_custom1 : vec4<f32>,
#endif
#ifdef HAS_INSTANCING
#ifdef HAS_MATERIAL_HOOK
    // fragment フックへ渡すインスタンスの値 (インスタンス内で一定なので補間しない)
#ifdef HAS_INSTANCE_SLOT0
    @location(12) @interpolate(flat) v_instance_slot0 : vec4<f32>,
#endif
#ifdef HAS_INSTANCE_SLOT1
    @location(13) @interpolate(flat) v_instance_slot1 : vec4<f32>,
#endif
#ifdef MAPRAY_HOOK_READS_LOD
    @location(14) @interpolate(flat) v_instance_lod : vec3<f32>,
#endif
#endif
#endif
};
