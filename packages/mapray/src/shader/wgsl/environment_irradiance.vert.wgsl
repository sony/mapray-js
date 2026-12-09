// environment_irradiance.vert の WGSL 実装。書き込み範囲 (viewport) を覆う 2 枚の三角形。位置は NDC
// フラグメントステージはピクセルの位置だけで値を決めるので、y を反転しなくても書く範囲は同じ

@vertex
fn main( @location(0) position : vec2<f32> ) -> @builtin(position) vec4<f32>
{
    return vec4<f32>( position, 0.0, 1.0 );
}
