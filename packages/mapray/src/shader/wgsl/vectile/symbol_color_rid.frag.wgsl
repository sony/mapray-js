// SymbolLayer の通常アイコンのピッキング用の ID 描画 (フラグメントシェーダ)

#include "vectile/symbol_vertex.wgsl"

@fragment
fn main( in : SymbolVertex ) -> @location(0) vec4<f32>
{
    // textureSample は uniform control flow でしか呼べないので、分岐の前でサンプリングする
    let color = textureSample( u_image, u_image_sampler, in.texcoord );

    // 色は混合しない。通常版で描いたときの不透明度が 0 になるピクセルだけ ID を書かない
    let alpha = color.a * u_draw.u_opacity;

    if ( alpha <= 0.0 ) {
        discard;
    }
    return u_draw.u_rid;
}
