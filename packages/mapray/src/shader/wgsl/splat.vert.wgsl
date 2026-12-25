// インスタンス 1 つが splat 1 個で、4 頂点の三角形ストリップ。u_order は前処理の書き込み先の番号を、描く順に並べたもの
// SPLAT_RID (ピック) では並べないので、u_order を読まずに書き込み先の順に描く。
//
// 前処理が書く 1 splat 分 (vec4 × 2):
//   [0] 中心の NDC の x, y (f32)、クリップの w (f32)、長軸 [px] の x (f32)
//   [1] 長軸 [px] の y (f32)、色の rg (f16 × 2。ピックでは RID)、(色の b, 不透明度) (f16 × 2)、(extent, 短軸の長さ [px]) (f16 × 2)

#include "common/splat_depth.wgsl"

/** 1 splat 分の vec4 の数 */
const PROJECTED_VEC4 : u32 = 2u;


struct SplatVaryings {
    @builtin(position)                position : vec4<f32>,
    @location(0)                      corner   : vec2<f32>,
    @location(1) @interpolate(flat)   color    : vec4<f32>,
    /** 四角形の端が何 σ か */
    @location(2) @interpolate(flat)   extent   : f32,
#ifdef SPLAT_RID
    @location(3) @interpolate(flat)   rid      : u32,
#endif
#ifdef SPLAT_DEPTH_ACCUM
    /** クリップの w × MAPRAY_SPLAT_W_SCALE */
    @location(4) @interpolate(flat)   view_w   : f32,
#endif
};


@vertex
fn main( @builtin(vertex_index)   vi : u32,
         @builtin(instance_index) ii : u32 ) -> SplatVaryings
{
    let corner = vec2<f32>( select( -1.0, 1.0, ( vi & 1u ) != 0u ), select( -1.0, 1.0, vi >= 2u ) );

#ifdef SPLAT_RID
    let at = ii * PROJECTED_VEC4;
#else
    let at = u_order[ii] * PROJECTED_VEC4;
#endif
    let p0 = u_projected[at];
    let p1 = u_projected[at + 1u];
    let center = bitcast<vec2<f32>>( p0.xy );
    let w      = bitcast<f32>( p0.z );
    let major  = vec2<f32>( bitcast<f32>( p0.w ), bitcast<f32>( p1.x ) );
    let ba     = unpack2x16float( p1.z );
    let extent_minor = unpack2x16float( p1.w );
    // 不透明度がちょうど 1/255 の splat は長軸が 0 になる。0 で割ると頂点が NaN になるので下限を付ける
    let minor  = vec2<f32>( -major.y, major.x ) * ( extent_minor.y * inverseSqrt( max( dot( major, major ), 1e-12 ) ) );

    let depth  = mapray_splat_depth( w, u_draw.u_projection );

    var out : SplatVaryings;
    out.position = vec4<f32>( center + ( corner.x * major + corner.y * minor ) * u_draw.u_to_ndc, depth, 1.0 );
    out.corner   = corner;
    out.extent   = extent_minor.x;
#ifdef SPLAT_DEPTH_ACCUM
    // 重ねる描画先が f16 なので、不透明度 × w を f16 の上限の手前で抑える
    out.view_w   = min( w * MAPRAY_SPLAT_W_SCALE, 65000.0 );
#endif
#ifdef SPLAT_RID
    out.color    = vec4<f32>( 0.0, 0.0, 0.0, ba.y );
    out.rid      = p1.y;
#else
    out.color    = vec4<f32>( unpack2x16float( p1.y ), ba );
#endif
    return out;
}
