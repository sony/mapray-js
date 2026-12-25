// SPLAT_RID (ピック) では並べずに描き、不透明度が PICK_ALPHA 以上の画素だけが RID を書いて、深度テストで最も手前の splat を残す。
// extent が負の splat は点として、四角形に内接する円を不透明に塗る。
// SPLAT_DEPTH_ACCUM では 2 枚目の描画先へ (不透明度 × w, 不透明度, 不透明度 / w) を色と同じく後ろから重ね、画素ごとの
// splat の重なりの不透明度と、その重みでの w の平均・調和平均を残す。

#include "common/splat_depth.wgsl"

struct SplatVaryings {
    @builtin(position)                position : vec4<f32>,
    @location(0)                      corner   : vec2<f32>,
    @location(1) @interpolate(flat)   color    : vec4<f32>,
    @location(2) @interpolate(flat)   extent   : f32,
#ifdef SPLAT_RID
    @location(3) @interpolate(flat)   rid      : u32,
#endif
#ifdef SPLAT_DEPTH_ACCUM
    @location(4) @interpolate(flat)   view_w   : f32,
#endif
};


struct SplatOutput {
    @location(0) color : vec4<f32>,
#ifdef SPLAT_DEPTH_ACCUM
    @location(1) depth : vec4<f32>,
#endif
};


const PICK_ALPHA : f32 = 0.5;


@fragment
fn main( in : SplatVaryings ) -> SplatOutput
{
    var out : SplatOutput;
    var alpha : f32;
    if ( in.extent < 0.0 ) {
        if ( dot( in.corner, in.corner ) > 1.0 ) {
            discard;
        }
        alpha = min( in.color.a, 1.0 );
    }
    else {
        let r = in.corner * in.extent;
        // 不透明度の倍率で 1 を超えうる。超えたまま乗算済みアルファで重ねると、後ろの色を負の割合で混ぜてしまう
        alpha = min( in.color.a * exp( -0.5 * dot( r, r ) ), 1.0 );
    }
#ifdef SPLAT_RID
    if ( alpha < PICK_ALPHA ) {
        discard;
    }
    let id = in.rid;
    out.color = vec4<f32>( f32( ( id >> 12u ) & 15u ), f32( ( id >> 8u ) & 15u ),
                           f32( ( id >> 4u ) & 15u ), f32( id & 15u ) ) / 15.0;
#else
    if ( alpha < 1.0 / 255.0 ) {
        discard;
    }
    out.color = vec4<f32>( in.color.rgb * alpha, alpha );
#ifdef SPLAT_DEPTH_ACCUM
    // 逆数を頂点シェーダから渡すと、渡す値が 1 つ増えるだけで目に見えて重くなる
    let inv_w = mapray_splat_inv_w_scale( u_draw.u_projection ) * MAPRAY_SPLAT_W_SCALE / in.view_w;
    out.depth = vec4<f32>( alpha * in.view_w, alpha, alpha * inv_w, alpha );
#endif
#endif
    return out;
}
