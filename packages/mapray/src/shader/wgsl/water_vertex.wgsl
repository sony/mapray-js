// water.vert.wgsl の出力と water.frag.wgsl の入力

struct WaterVertex {
    @builtin(position) position        : vec4<f32>,
    @location(0)       v_position      : vec4<f32>,   // 位置 (モデル座標系)
    @location(1)       v_normal        : vec3<f32>,   // 法線 (モデル座標系)
    @location(2)       v_gocs_position : vec3<f32>,   // GOCS 座標 (Hillaire AP / T_sun サンプル用)
    @location(3)       v_sky_ambient   : vec3<f32>,   // 水面へ降る半球散乱光 (太陽。E_sun = 1 あたり)
    @location(4)       v_moon_ambient  : vec3<f32>,   // 同、月 (E_moon = 1 あたり。tint は frag で掛ける)
};
