// パスの loadOp で消すと、描き直さないフレームにも消えてしまう。間接描画の数で、描き直すときだけ描く。

struct ClearOutput {
    @location(0) color : vec4<f32>,
    @location(1) depth : vec4<f32>,
};

@fragment
fn main() -> ClearOutput
{
    var out : ClearOutput;
    out.color = vec4<f32>( 0.0 );
    out.depth = vec4<f32>( 0.0 );
    return out;
}
