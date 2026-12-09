// LUT の生成とポストプロセスに使う全画面の矩形。
// WebGPU のテクスチャは左上が原点なので、描き込んだ行を同じ座標で参照できるよう v を反転する。

struct FullscreenVertex {
    @builtin(position) position : vec4<f32>,
    @location(0)       texcoord : vec2<f32>,
};

@vertex
fn main( @location(0) a_position : vec2<f32>,
         @location(1) a_texcoord : vec2<f32> ) -> FullscreenVertex
{
    var out : FullscreenVertex;
    out.texcoord = vec2<f32>( a_texcoord.x, 1.0 - a_texcoord.y );
    out.position = vec4<f32>( a_position, 0.0, 1.0 );
    return out;
}
