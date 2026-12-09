// WebGPU のピクセル座標を左下原点に変換する。ディザや画面座標で参照する LUT に WebGL と同じ座標を渡せる。

fn mapray_gl_frag_coord( position : vec4<f32>, target_height : f32 ) -> vec2<f32>
{
    return vec2<f32>( position.x, target_height - position.y );
}
