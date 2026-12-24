// 幅のある線分 (頂点シェーダ)
//

#include "common/clip_space.wgsl"

struct LineVertex {
    @builtin(position) position : vec4<f32>,
#ifdef PATH
    @location(0)       length   : f32,
#endif // PATH
#ifdef DASH
    // 破線の周期を収めるピースの始点と終点のクリップ座標と、ピースに収める周期の数。
    // ピースの頂点はすべて同じ a_dash_start と a_dash_end を持つので、補間しない値もピースの中で揃う
    @location(1) @interpolate(flat) dash_start  : vec4<f32>,
    @location(2) @interpolate(flat) dash_end    : vec4<f32>,
    // x: ピースに収める周期の数、yzw: 描く線分の向きのクリップ座標 {x, y, w}
    @location(3) @interpolate(flat) dash_cycles_dir : vec4<f32>,
    // x: ピースの始点からの長さの、ピースの長さに対する割合、yzw: 中心線の点のクリップ座標 {x, y, w}
    @location(4)       dash_t_center : vec4<f32>,
#endif // DASH
#ifdef LINE_OUTLINE
    // 比 lat_num / lat_den が画面上で線形に補間した横の距離 (画素) になる
    @location(5)       lat_num  : f32,
    @location(6)       lat_den  : f32,
#endif // LINE_OUTLINE
};

#ifdef DASH
#include "line_dash.wgsl"
#endif // DASH

fn offset( cpos : vec4<f32>, cdir : vec4<f32>, a_where : vec2<f32> ) -> vec2<f32>
{
    var p = cpos;
    p.y *= u_draw.u_sparam.z;   // 画面空間に変換
    var d = cdir;
    d.y *= u_draw.u_sparam.z;   // 画面空間に変換

    let ds = normalize( p.w * d.xy - d.w * p.xy );
    let wt = a_where * u_draw.u_thickness;
    return mat2x2<f32>( vec2<f32>( ds.x, ds.y ), vec2<f32>( -ds.y, ds.x ) ) * wt;
}

#ifdef GROUND_PLANE_DEPTH
// 押し出した頂点を手前へ寄せる w の量の上限 (中心線の深さでの半分の太さの世界の長さの倍数)。
// 視線が接平面となす角が atan(1/8) (約 7°) 以上なら縁の真下の深さに届く。それより浅い視線で大きく寄せると、線の手前の建物などに縁が重なる
const GROUND_PLANE_PULL_LIMIT : f32 = 8.0;

// u_obj_to_clip の行 i の xyz
fn groundPlaneClipRow( i : i32 ) -> vec3<f32>
{
    let m = u_draw.u_obj_to_clip;
    return vec3<f32>( m[0][i], m[1][i], m[2][i] );
}

// 押し出した頂点のクリップ座標の z (line.vert の groundPlaneDepth と同じ)
//
// 押し出しは中心線の点を通る画面に平行な板を作るので、斜めから見ると手前側の半分が地表に隠れる。
// 押し出した画面上の位置の真下にある接平面の点の深さにして、地表より手前に置く。
// 奥へは動かさない。xy と w は変えないので、画面上の位置と補間は変わらない。
// center は中心線の点、pos は押し出した頂点のクリップ座標 (w は center と同じ、mapray_clip_space で変換する前)。
// a_up は線分の始点の鉛直上方向 (モデル座標系、単位ベクトル)
fn groundPlaneDepth( center : vec4<f32>, pos : vec4<f32>, a_direction : vec3<f32>, a_up : vec3<f32> ) -> f32
{
    // 地表断片の変換は平行移動だけなので、a_up はモデル座標系でもそのまま鉛直上方向
    let t1 = a_direction - dot( a_direction, a_up ) * a_up;
    let t2 = cross( a_up, t1 );
    let a  = u_draw.u_obj_to_clip * vec4<f32>( t1, 0.0 );
    let b  = u_draw.u_obj_to_clip * vec4<f32>( t2, 0.0 );

    // center + i t1 + j t2 が pos と同じ画面上の位置に写る i, j を解く
    let s   = pos.xy / center.w;
    let ap  = a.xy - s * a.w;
    let bp  = b.xy - s * b.w;
    let rhs = pos.xy - center.xy;
    let det = ap.x * bp.y - ap.y * bp.x;
    // 接平面を真横から見るときと、線分の向きが決まらないときは解かない
    let solvable = abs( det ) > 1e-3 * length( ap ) * length( bp );
    let rdet = select( 0.0, 1.0 / det, solvable );
    let i = ( rhs.x * bp.y - rhs.y * bp.x ) * rdet;
    let j = ( ap.x * rhs.y - ap.y * rhs.x ) * rdet;
    let hit_w = center.w + i * a.w + j * b.w;

    // 地表断片の変換は平行移動だけなので、行 1 から視線方向 (行 3) の成分を除いた長さが投影の y の倍率になる。
    // 画面の一部を描く非対称な投影 (ピックなど) でも描画と同じ倍率にする
    let r1 = groundPlaneClipRow( 1 );
    let r2 = groundPlaneClipRow( 2 );
    let r3 = groundPlaneClipRow( 3 );
    let mpp   = center.w * u_draw.u_sparam.y / length( r1 - dot( r1, r3 ) / dot( r3, r3 ) * r3 );
    let limit = min( GROUND_PLANE_PULL_LIMIT * u_draw.u_thickness.y * mpp, 0.5 * center.w );
    // 交点が視点の後ろにあるときは、縁の下に接平面が無い
    let delta = select( 0.0, clamp( center.w - hit_w, 0.0, limit ), solvable && hit_w > 0.0 && center.w > 0.0 );

    // 透視投影の z は w だけで決まるので、w を delta だけ減らした点の z / w を center.w に掛ける。
    // 近クリップ面より奥の点は面を越えて引かない (mapray_clip_space で変換する前の WebGL の規約で判定する)
    let pulled_z = ( center.z - dot( r2, r3 ) / dot( r3, r3 ) * delta ) * center.w / ( center.w - delta );
    // 寄せない頂点は、center.w が 0 のときに 0 / 0 にならないよう割らずに返す
    return select( center.z, max( pulled_z, min( center.z, -center.w ) ), delta > 0.0 );
}
#endif // GROUND_PLANE_DEPTH

@vertex
fn main( @location(0) a_position  : vec4<f32>,
         @location(1) a_direction : vec3<f32>,
         @location(2) a_where     : vec2<f32>,
#ifdef PATH
         @location(3) a_length    : vec2<f32>,
#endif // PATH
#ifdef DASH
         // 破線の周期を収めるピースの始点・終点 (モデル座標系) と、ピースの中の長さの割合
         @location(4) a_dash_start : vec3<f32>,
         @location(5) a_dash_end   : vec3<f32>,
         @location(6) a_dash_t     : f32,
#endif // DASH
#ifdef GROUND_PLANE_DEPTH
         @location(11) a_up : vec3<f32>,
#endif // GROUND_PLANE_DEPTH
         ) -> LineVertex
{
    var center = u_draw.u_obj_to_clip * a_position;
    let cdir = u_draw.u_obj_to_clip * vec4<f32>( a_direction, 0.0 );

    // 近クリップ面より後ろの端点のまま太さを付けると、GPU が四角形の対角線をクリップしたとき太さが画素幅から大きく外れる。
    // progress_shift は端点を動かした分の線分上の位置の変化で、線分に沿って線形に変わる頂点の値をこの分だけ補正する。
    // 近クリップ面の判定は mapray_clip_space() で変換する前の WebGL のクリップ空間 (z >= -w) で行う。
    let near_dist       = center.z + center.w;
    let cdir_near       = cdir.z + cdir.w;
    let other_near_dist = near_dist - a_where.x * cdir_near;
    var progress_shift  = 0.0;
    if ( near_dist < 0.0 && other_near_dist > 0.0 ) {
        progress_shift = -near_dist / cdir_near;
        center += progress_shift * cdir;
    }
    let progress = 0.5 + 0.5 * a_where.x + progress_shift;  // 線分上の位置: 始点 0, 終点 1

    var clip = vec4<f32>( center.xy + offset( center, cdir, a_where ) * u_draw.u_sparam.xy * center.w,
                          center.zw );
#ifdef GROUND_PLANE_DEPTH
    clip.z = groundPlaneDepth( center, clip, a_direction, a_up );
#endif // GROUND_PLANE_DEPTH

    var out : LineVertex;
    out.position = mapray_clip_space( clip );
#ifdef PATH
    out.length   = mix( a_length.x, a_length.y, progress );
#endif // PATH
#ifdef DASH
    out.dash_start  = u_draw.u_obj_to_clip * vec4<f32>( a_dash_start, 1.0 );
    out.dash_end    = u_draw.u_obj_to_clip * vec4<f32>( a_dash_end, 1.0 );
    out.dash_cycles_dir = vec4<f32>( dashCycles( out.dash_start, out.dash_end ), cdir.xyw );
    // 地表断片の線分はピースの一部なので、線分の位置の変化をピースへの射影でピースの割合に直す
    let dash_piece    = a_dash_end - a_dash_start;
    let dash_piece_sq = dot( dash_piece, dash_piece );
    let dash_t        = a_dash_t + select( 0.0, progress_shift * dot( a_direction, dash_piece ) / dash_piece_sq, dash_piece_sq > 0.0 );
    out.dash_t_center = vec4<f32>( dash_t, center.xyw );
#endif // DASH
#ifdef LINE_OUTLINE
    // 押し出しは xy だけをずらし w は変えないので、この w で割れば画面上の線形補間になる
    out.lat_num = a_where.y * u_draw.u_thickness.y * clip.w;
    out.lat_den = clip.w;
#endif // LINE_OUTLINE
    return out;
}
