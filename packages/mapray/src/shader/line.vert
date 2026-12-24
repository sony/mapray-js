/**
 * 太さ付き線分の頂点シェーダ
 */

in vec4 a_position;      // 頂点位置 (モデル座標系)
in vec3 a_direction;     // 線分方向 (モデル座標系) = 終点位置 - 始点位置
in vec2 a_where;         // 線分の4隅指定: 始点左: {-1, 1}, 始点右: {-1, -1}, 終点左: {1, 1}, 終点右: {1, -1}
in vec2 a_length;        // 始点と終点の始点からの距離: {始点, 終点} (PathEntityのみ利用)

uniform mat4 u_obj_to_clip;     // モデル座標系からクリップ座標系への変換
uniform vec3 u_sparam;          // 画面パラメータ: {2/w, 2/h, h/w}
uniform vec2 u_thickness;       // 押し出す太さ (縁取りを含む) の半分: {u, v}

out highp float  v_length;  // 始点からの距離 (PathEntityのみ利用)

#ifdef DASH
in vec3  a_dash_start;  // 破線の周期を収めるピースの始点 (モデル座標系)
in vec3  a_dash_end;    // 破線の周期を収めるピースの終点 (モデル座標系)
in float a_dash_t;      // ピースの始点からの長さの、ピースの長さに対する割合

uniform highp float u_dash_cycle;  // 破線の 1 周期の長さ (画素)

// ピースの頂点はすべて同じ a_dash_start と a_dash_end を持つので、補間しない値もピースの中で揃う
flat out highp vec4  v_dash_start;   // ピースの始点のクリップ座標
flat out highp vec4  v_dash_end;     // ピースの終点のクリップ座標
flat out highp vec4  v_dash_cycles_dir;  // {ピースに収める周期の数, 描く線分の向きのクリップ座標 {x, y, w}}
out highp float v_dash_t;
out highp vec3  v_dash_center;  // 中心線の点のクリップ座標 {x, y, w}
#endif // DASH

#ifdef GROUND_PLANE_DEPTH
in vec3 a_up;  // 線分の始点の鉛直上方向 (モデル座標系、単位ベクトル)
#endif // GROUND_PLANE_DEPTH

#ifdef LINE_OUTLINE
// 比 v_lat_num / v_lat_den が画面上で線形に補間した横の距離 (画素) になる
out highp float v_lat_num;
out highp float v_lat_den;
#endif // LINE_OUTLINE


vec2
offset( vec4 cpos, vec4 cdir )
{
    vec4 p = cpos;
    p.y *= u_sparam.z;  // 画面空間に変換
    vec4 d = cdir;
    d.y *= u_sparam.z;  // 画面空間に変換

    vec2 ds = normalize( p.w * d.xy - d.w * p.xy );
    vec2 wt = a_where * u_thickness;
    return mat2( ds.x, ds.y, -ds.y, ds.x ) * wt;
}


#ifdef GROUND_PLANE_DEPTH
// 押し出した頂点を手前へ寄せる w の量の上限 (中心線の深さでの半分の太さの世界の長さの倍数)。
// 視線が接平面となす角が atan(1/8) (約 7°) 以上なら縁の真下の深さに届く。それより浅い視線で大きく寄せると、線の手前の建物などに縁が重なる
const highp float GROUND_PLANE_PULL_LIMIT = 8.0;


/**
 * u_obj_to_clip の行 i の xyz
 */
highp vec3
groundPlaneClipRow( int i )
{
    return vec3( u_obj_to_clip[0][i], u_obj_to_clip[1][i], u_obj_to_clip[2][i] );
}


/**
 * 押し出した頂点のクリップ座標の z
 *
 * 押し出しは中心線の点を通る画面に平行な板を作るので、斜めから見ると手前側の半分が地表に隠れる。
 * 押し出した画面上の位置の真下にある接平面の点の深さにして、地表より手前に置く。
 * 奥へは動かさない。xy と w は変えないので、画面上の位置と補間は変わらない。
 *
 * center  中心線の点のクリップ座標
 * pos     押し出した頂点のクリップ座標 (w は center と同じ)
 */
highp float
groundPlaneDepth( highp vec4 center, highp vec4 pos )
{
    // 地表断片の変換は平行移動だけなので、a_up はモデル座標系でもそのまま鉛直上方向
    highp vec3 t1 = a_direction - dot( a_direction, a_up ) * a_up;
    highp vec3 t2 = cross( a_up, t1 );
    highp vec4 a  = u_obj_to_clip * vec4( t1, 0.0 );
    highp vec4 b  = u_obj_to_clip * vec4( t2, 0.0 );

    // center + i t1 + j t2 が pos と同じ画面上の位置に写る i, j を解く
    highp vec2 s   = pos.xy / center.w;
    highp vec2 ap  = a.xy - s * a.w;
    highp vec2 bp  = b.xy - s * b.w;
    highp vec2 rhs = pos.xy - center.xy;
    highp float det = ap.x * bp.y - ap.y * bp.x;
    // 接平面を真横から見るときと、線分の向きが決まらないときは解かない
    bool solvable = abs( det ) > 1e-3 * length( ap ) * length( bp );
    highp float rdet = solvable ? 1.0 / det : 0.0;
    highp float i = ( rhs.x * bp.y - rhs.y * bp.x ) * rdet;
    highp float j = ( ap.x * rhs.y - ap.y * rhs.x ) * rdet;
    highp float hit_w = center.w + i * a.w + j * b.w;

    // 地表断片の変換は平行移動だけなので、行 1 から視線方向 (行 3) の成分を除いた長さが投影の y の倍率になる。
    // 画面の一部を描く非対称な投影 (ピックなど) でも描画と同じ倍率にする
    highp vec3 r1 = groundPlaneClipRow( 1 );
    highp vec3 r2 = groundPlaneClipRow( 2 );
    highp vec3 r3 = groundPlaneClipRow( 3 );
    highp float mpp = center.w * u_sparam.y / length( r1 - dot( r1, r3 ) / dot( r3, r3 ) * r3 );
    highp float limit = min( GROUND_PLANE_PULL_LIMIT * u_thickness.y * mpp, 0.5 * center.w );
    // 交点が視点の後ろにあるときは、縁の下に接平面が無い
    highp float delta = ( solvable && hit_w > 0.0 && center.w > 0.0 ) ? clamp( center.w - hit_w, 0.0, limit ) : 0.0;

    // 透視投影の z は w だけで決まるので、w を delta だけ減らした点の z / w を center.w に掛ける。
    // 近クリップ面より奥の点は面を越えて引かない
    highp float pulled_z = ( center.z - dot( r2, r3 ) / dot( r3, r3 ) * delta ) * center.w / ( center.w - delta );
    // 寄せない頂点は、center.w が 0 のときに 0 / 0 にならないよう割らずに返す
    return ( delta > 0.0 ) ? max( pulled_z, min( center.z, -center.w ) ) : center.z;
}
#endif // GROUND_PLANE_DEPTH


void
main()
{
    vec4 cpos = u_obj_to_clip * a_position;
    vec4 cdir = u_obj_to_clip * vec4( a_direction, 0 );

    // 近クリップ面より後ろの端点のまま太さを付けると、GPU が四角形の対角線をクリップしたとき太さが画素幅から大きく外れる。
    // progress_shift は端点を動かした分の線分上の位置の変化で、線分に沿って線形に変わる頂点の値をこの分だけ補正する
    float near_dist       = cpos.z + cpos.w;
    float cdir_near       = cdir.z + cdir.w;
    float other_near_dist = near_dist - a_where.x * cdir_near;
    float progress_shift  = 0.0;
    if ( near_dist < 0.0 && other_near_dist > 0.0 ) {
        progress_shift = -near_dist / cdir_near;
        cpos += progress_shift * cdir;
    }
    float progress = 0.5 + 0.5 * a_where.x + progress_shift;  // 線分上の位置: 始点 0, 終点 1

#ifdef DASH
    v_dash_start  = u_obj_to_clip * vec4( a_dash_start, 1 );
    v_dash_end    = u_obj_to_clip * vec4( a_dash_end, 1 );
    v_dash_cycles_dir = vec4( dashCycles( v_dash_start, v_dash_end, u_sparam.xy, u_dash_cycle ), cdir.xyw );
    // 地表断片の線分はピースの一部なので、線分の位置の変化をピースへの射影でピースの割合に直す
    highp vec3  dash_piece = a_dash_end - a_dash_start;
    highp float dash_piece_sq = dot( dash_piece, dash_piece );
    v_dash_t      = a_dash_t + ( ( dash_piece_sq > 0.0 ) ? progress_shift * dot( a_direction, dash_piece ) / dash_piece_sq : 0.0 );
    v_dash_center = cpos.xyw;
#endif // DASH

    gl_Position = cpos;
    gl_Position.xy += offset( cpos, cdir ) * u_sparam.xy * cpos.w;
#ifdef GROUND_PLANE_DEPTH
    gl_Position.z = groundPlaneDepth( cpos, gl_Position );
#endif // GROUND_PLANE_DEPTH
    v_length = mix( a_length.x, a_length.y, progress );

#ifdef LINE_OUTLINE
    // 押し出しは xy だけをずらし w は変えないので、この w で割れば画面上の線形補間になる
    v_lat_num = a_where.y * u_thickness.y * gl_Position.w;
    v_lat_den = gl_Position.w;
#endif // LINE_OUTLINE
}
