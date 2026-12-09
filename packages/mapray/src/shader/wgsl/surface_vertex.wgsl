// surface.vert.wgsl の出力と surface.frag.wgsl の入力

struct SurfaceVertex {
    @builtin(position) position      : vec4<f32>,
    @location(0)       texcoord_hi   : vec2<f32>,
    @location(1)       texcoord_lo   : vec2<f32>,
    @location(2)       texcoord_mask : vec2<f32>,
    @location(3)       lod           : f32,
    @location(4)       gocs_position : vec3<f32>,
#ifdef USE_SMOOTH_NORMAL
    @location(5)       gocs_normal   : vec3<f32>,
#endif
#ifdef NIGHTIMAGE
    @location(6)       opacity       : f32,
#elif defined(OPACITY_BY_DISTANCE)
    @location(6)       camera_distance : f32,
#endif
    @location(7)       view_position : vec3<f32>,   // 視点座標 (影のサンプル位置。GOCS では f32 の精度が足りない)
};
