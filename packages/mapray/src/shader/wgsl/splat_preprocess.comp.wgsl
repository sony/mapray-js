// Gaussian splat の前処理。画面に残る splat を数え、画面上の楕円・色・ソートの鍵を書く
//
// 配置 (回転・軸の向き・スケール) は u_object_to_clip に含まれるので、位置・共分散・視線方向は splat の位置の座標系のまま扱う。

#include "common/frag_coord.wgsl"
#include "common/ldr_output.wgsl"
#include "common/atmosphere_ground.wgsl"


/** u_lighting の値 */
const LIGHTING_OFF      : u32 = 0u;
const LIGHTING_SIMPLE   : u32 = 1u;
const LIGHTING_PHYSICAL : u32 = 2u;

const SPLAT_WORDS     : u32 = 8u;
/** 書き出す 1 splat 分の vec4 の数 */
const PROJECTED_VEC4 : u32 = 2u;

const SH_C1 : f32 = 0.4886025119029199;

/** 1 次元のディスパッチで投げられるスレッドの数 (ワークグループ 65535 × 256)。これを超える数は 2 次元目で投げる */
const DISPATCH_ROW : u32 = 16776960u;

/** 画面上の長軸の分散がこれ未満の splat を間引く [px²] */
const THIN_VARIANCE : f32 = 0.05;

/** 寄与を測るときだけ足す分散 [px²] */
const CONTRIBUTION_DILATION : f32 = 0.075;

/** 低域フィルタで画面上の分散に足す量の上限 [px²] */
const DILATION : f32 = 0.3;

const DILATION_RATIO : f32 = 1.0;

/** 画面上で小さい splat の四角形の広さの上限 (σ の倍数) */
const SIGMA_MAX : f32 = 2.0;

/** SIGMA_MAX を効かせる splat の、見える範囲の半径の上限 [px] */
const SIGMA_CAP_PX : f32 = 16.0;

/** 描く splat の不透明度の下限。これ未満は 8 bit の描画先に残らない */
const ALPHA_FLOOR : f32 = 1.0 / 255.0;


fn splat_position( base : u32 ) -> vec3<f32>
{
    return vec3<f32>( bitcast<f32>( u_splats[base] ),
                      bitcast<f32>( u_splats[base + 1u] ),
                      bitcast<f32>( u_splats[base + 2u] ) );
}


/** smallest three で詰めた四元数 (x, y, z, w) */
fn splat_rotation( bits : u32 ) -> vec4<f32>
{
    let largest = bits >> 30u;
    let a = ( f32( ( bits >> 20u ) & 1023u ) / 1023.0 * 2.0 - 1.0 ) * 0.70710678118654752;
    let b = ( f32( ( bits >> 10u ) & 1023u ) / 1023.0 * 2.0 - 1.0 ) * 0.70710678118654752;
    let c = ( f32( bits & 1023u ) / 1023.0 * 2.0 - 1.0 ) * 0.70710678118654752;
    let d = sqrt( max( 0.0, 1.0 - a * a - b * b - c * c ) );
    if ( largest == 0u ) { return vec4<f32>( d, a, b, c ); }
    if ( largest == 1u ) { return vec4<f32>( a, d, b, c ); }
    if ( largest == 2u ) { return vec4<f32>( a, b, d, c ); }
    return vec4<f32>( a, b, c, d );
}


fn rotation_matrix( q : vec4<f32> ) -> mat3x3<f32>
{
    let x = q.x;
    let y = q.y;
    let z = q.z;
    let w = q.w;
    return mat3x3<f32>(
        vec3<f32>( 1.0 - 2.0 * ( y * y + z * z ), 2.0 * ( x * y + w * z ),       2.0 * ( x * z - w * y ) ),
        vec3<f32>( 2.0 * ( x * y - w * z ),       1.0 - 2.0 * ( x * x + z * z ), 2.0 * ( y * z + w * x ) ),
        vec3<f32>( 2.0 * ( x * z + w * y ),       2.0 * ( y * z - w * x ),       1.0 - 2.0 * ( x * x + y * y ) ) );
}


fn sh_coefficient( base_byte : u32, k : u32 ) -> vec3<f32>
{
    let at = base_byte + k * 3u;
    return vec3<f32>( sh_byte( at ), sh_byte( at + 1u ), sh_byte( at + 2u ) );
}


fn sh_byte( at : u32 ) -> f32
{
    let word = u_sh[at >> 2u];
    return ( f32( ( word >> ( ( at & 3u ) * 8u ) ) & 255u ) - 128.0 ) / 128.0;
}


fn sh_color( index : u32, dir : vec3<f32> ) -> vec3<f32>
{
    let degree = u_pre.u_sh_degree;
    if ( degree == 0u ) { return vec3<f32>( 0.0 ); }

    let base = index * u_pre.u_sh_words * 4u;
    let x = dir.x;
    let y = dir.y;
    let z = dir.z;

    var color = SH_C1 * ( -y * sh_coefficient( base, 0u ) + z * sh_coefficient( base, 1u ) - x * sh_coefficient( base, 2u ) );
    if ( degree == 1u ) { return color; }

    let xx = x * x;
    let yy = y * y;
    let zz = z * z;
    color += 1.0925484305920792 * x * y * sh_coefficient( base, 3u )
           - 1.0925484305920792 * y * z * sh_coefficient( base, 4u )
           + 0.31539156525252005 * ( 2.0 * zz - xx - yy ) * sh_coefficient( base, 5u )
           - 1.0925484305920792 * x * z * sh_coefficient( base, 6u )
           + 0.5462742152960396 * ( xx - yy ) * sh_coefficient( base, 7u );
    if ( degree == 2u ) { return color; }

    color += -0.5900435899266435 * y * ( 3.0 * xx - yy ) * sh_coefficient( base, 8u )
           + 2.890611442640554 * x * y * z * sh_coefficient( base, 9u )
           - 0.4570457994644658 * y * ( 4.0 * zz - xx - yy ) * sh_coefficient( base, 10u )
           + 0.3731763325901154 * z * ( 2.0 * zz - 3.0 * xx - 3.0 * yy ) * sh_coefficient( base, 11u )
           - 0.4570457994644658 * x * ( 4.0 * zz - xx - yy ) * sh_coefficient( base, 12u )
           + 1.445305721320277 * z * ( xx - yy ) * sh_coefficient( base, 13u )
           - 0.5900435899266435 * x * ( xx - 3.0 * yy ) * sh_coefficient( base, 14u );
    return color;
}


/**
 * 表示色を、このフレームの描画先の色の表し方へ変換する (HDR ならリニア、LDR なら表示色のまま)
 *
 * @param frag_coord - splat の中心の画素 (GL と同じ向き、原点が左下)
 */
fn scene_color( display : vec3<f32>, frag_coord : vec2<f32>, gocs : vec3<f32> ) -> vec3<f32>
{
    let d = clamp( display, vec3<f32>( 0.0 ), vec3<f32>( 1.0 ) );
    // 大気が有効なのは HDR パイプラインのフレームだけ
    if ( u_atmosphere.u_atmosphere_active != 0u && u_pre.u_lighting != LIGHTING_OFF ) {
        let lit = mapray_atmosphere_physical_light( pow( d, vec3<f32>( 2.2 ) ), normalize( gocs ), gocs );
        if ( u_pre.u_lighting == LIGHTING_PHYSICAL ) {
            return mapray_atmosphere_compose_AP_linear( frag_coord, lit, gocs );
        }
        return lit;
    }
    if ( u_ldr.u_ldr_output != 0u ) {
        return d;
    }
    return mapray_display_to_scene( d, pow( d, vec3<f32>( 2.2 ) ), u_ldr.u_inv_ldr_exposure );
}


@compute @workgroup_size(256)
fn main( @builtin(global_invocation_id) gid : vec3<u32> )
{
    let thread = gid.y * DISPATCH_ROW + gid.x;
    if ( thread >= u_pre.u_splat_count ) { return; }

    // スレッドが受け持つ splat を、描くチャンクの表から引く (チャンクごとに先頭から決まった数を描く)
    var lo = 0u;
    var hi = u_pre.u_chunk_count - 1u;
    while ( lo < hi ) {
        let mid = ( lo + hi + 1u ) >> 1u;
        if ( u_chunks[mid * 2u] <= thread ) { lo = mid; } else { hi = mid - 1u; }
    }
    let index = u_chunks[lo * 2u + 1u] + ( thread - u_chunks[lo * 2u] );

    let base = index * SPLAT_WORDS;
    let scale_xy    = unpack2x16float( u_splats[base + 3u] );
    let scale_z_a   = unpack2x16float( u_splats[base + 4u] );
    var alpha = scale_z_a.y * u_pre.u_opacity_scale;
    // 点として描くときは元の不透明度によらず不透明に描くので、不透明度の倍率が 0 以下のときだけ落とす
    let point_mode = u_pre.u_point_size_px > 0.0;
    if ( point_mode ) {
        if ( !( u_pre.u_opacity_scale > 0.0 ) ) { return; }
    }
    // NaN もここで落とす
    else if ( !( alpha >= ALPHA_FLOOR ) ) { return; }

    let position = splat_position( base );
    if ( any( position < u_pre.u_clip_min ) || any( position > u_pre.u_clip_max ) ) { return; }
    let m    = u_pre.u_object_to_clip;
    let clip = m * vec4<f32>( position, 1.0 );
    let w    = clip.w;
    if ( !( w > 0.0 ) ) { return; }

    let ndc = clip.xyz / w;
    if ( ndc.z < -1.0 || ndc.z > 1.0 ) { return; }

    let half_w = 0.5 * u_pre.u_viewport.x;
    let half_h = 0.5 * u_pre.u_viewport.y;
    let to_ndc = vec2<f32>( 1.0 / half_w, 1.0 / half_h );

    // 点として描くときは、中心に決まった大きさの円を不透明に描く。楕円の計算も、楕円による除外も通さない
    if ( point_mode ) {
        let half_size = 0.5 * u_pre.u_point_size_px;
        if ( abs( ndc.x ) - half_size * to_ndc.x > 1.0 || abs( ndc.y ) - half_size * to_ndc.y > 1.0 ) { return; }
        emit_splat( index, position, ndc, w, vec2<f32>( half_size, 0.0 ), half_size, -1.0, 1.0 );
        return;
    }

    // 画面 (y 上向きの画素) へのヤコビアン。射影の行 0・1・3 から求めるので、ピックの非対称な射影でも成り立つ
    let row0 = vec3<f32>( m[0].x, m[1].x, m[2].x );
    let row1 = vec3<f32>( m[0].y, m[1].y, m[2].y );
    let row3 = vec3<f32>( m[0].w, m[1].w, m[2].w );
    let j0 = half_w * ( row0 * w - clip.x * row3 ) / ( w * w );
    let j1 = half_h * ( row1 * w - clip.y * row3 ) / ( w * w );

    let r = rotation_matrix( splat_rotation( u_splats[base + 5u] ) );
    let s = vec3<f32>( scale_xy, scale_z_a.x );
    let a0 = vec3<f32>( dot( j0, r[0] ), dot( j0, r[1] ), dot( j0, r[2] ) ) * s;
    let a1 = vec3<f32>( dot( j1, r[0] ), dot( j1, r[1] ), dot( j1, r[2] ) ) * s;

    var c00 = dot( a0, a0 );
    var c01 = dot( a0, a1 );
    var c11 = dot( a1, a1 );

    // 画面上で小さい splat と、絵への寄与 (不透明度 × ガウスの総量) が小さい splat を間引き、残した splat の面積を
    // 減らした割合だけ広げる。四角形 1 つの頂点と三角形の処理は塗る画素が無くても掛かり、遠景では数百万個の 1 画素未満の
    // splat がその処理の大半を占める。全部捨てると、小さい splat だけでできた面が、画面上でまだ大きくても丸ごと消える
    var keep = min( 1.0, major_variance( c00, c01, c11 ) / THIN_VARIANCE );
    if ( !( keep > 0.0 ) ) { return; }
    if ( u_pre.u_min_contribution > 0.0 ) {
        // 足す分散は描くときの低域フィルタより小さくする。フィルタを全部足すと、どの splat も数画素になって間引けない
        let a_thin = c00 / keep + CONTRIBUTION_DILATION;
        let b_thin = c01 / keep;
        let c_thin = c11 / keep + CONTRIBUTION_DILATION;
        let contribution = alpha * 6.283185 * sqrt( max( a_thin * c_thin - b_thin * b_thin, 0.0 ) );
        keep *= min( 1.0, contribution / u_pre.u_min_contribution );
    }
    if ( keep < 1.0 ) {
        if ( splat_random( index ) >= keep ) { return; }
        c00 /= keep;
        c01 /= keep;
        c11 /= keep;
    }

    // 1 画素未満の splat が消えないよう分散を足す。補う前提で学習したデータは、広げた分だけ不透明度を下げる。
    // 足す量は splat 自身の短軸の分散の DILATION_RATIO 倍までにする。遠くから見ると大半の splat が 1 画素未満になり、
    // 一律に足すと全部が数画素に膨らんで、同じ画素への重ね塗りが描画時間の大半を占めるため
    let det_before = c00 * c11 - c01 * c01;
    let minor_before = 0.5 * ( c00 + c11 ) - sqrt( max( 0.25 * ( c00 - c11 ) * ( c00 - c11 ) + c01 * c01, 0.0 ) );
    let dilation = min( DILATION, DILATION_RATIO * max( minor_before, 0.0 ) );
    c00 += dilation;
    c11 += dilation;
    let det_after = c00 * c11 - c01 * c01;
    if ( u_pre.u_antialiased != 0u ) {
        alpha *= sqrt( max( det_before, 0.0 ) / max( det_after, 1e-12 ) );
        if ( alpha < ALPHA_FLOOR ) { return; }
    }

    let mid = 0.5 * ( c00 + c11 );
    let rad = sqrt( max( 0.25 * ( c00 - c11 ) * ( c00 - c11 ) + c01 * c01, 0.0 ) );
    let lambda1 = mid + rad;
    let lambda2 = max( mid - rad, 1e-6 );
    var axis = vec2<f32>( 1.0, 0.0 );
    if ( abs( c01 ) > 1e-12 ) {
        axis = normalize( vec2<f32>( c01, lambda1 - c00 ) );
    }
    else if ( c11 > c00 ) {
        axis = vec2<f32>( 0.0, 1.0 );
    }

    // 四角形は α·exp(−r²/2) が 1/255 を下回るところまで (3σ で打ち切る)
    let visible_extent = min( 3.0, sqrt( 2.0 * log( alpha * 255.0 ) ) );
    // 大きさの上限は σ の上限によらず見える範囲 (3σ まで) で判断する。縮めた四角形で判断すると、
    // σ の上限を下げたときに、それまで上限で落ちていた巨大な splat が描かれるようになる
    let visible_radius = visible_extent * sqrt( lambda1 );
    if ( visible_radius > u_pre.u_max_radius_px ) { return; }
    // σ の上限は画面上で小さい splat にだけ効かせる。大きな splat で裾を切ると縁が直線で見えるため。
    // 閾値からその 2 倍までの間で元の広さへ戻し、カメラが動いたときに広さが急に変わらないようにする
    let cap_weight = 1.0 - smoothstep( SIGMA_CAP_PX, 2.0 * SIGMA_CAP_PX, visible_radius );
    let extent = mix( visible_extent, min( SIGMA_MAX, visible_extent ), cap_weight );
    let radius1 = extent * sqrt( lambda1 );
    let radius2 = extent * sqrt( lambda2 );

    // 中心が画面の外でも楕円の端が入れば残す (ピックの描画先はピックする点の周りだけなので、中心はたいてい外にある)
    if ( abs( ndc.x ) - radius1 * to_ndc.x > 1.0 || abs( ndc.y ) - radius1 * to_ndc.y > 1.0 ) { return; }

    // 長軸 [px] と短軸の長さ [px]。描画側は短軸を画素の空間で長軸に直交させて戻す
    emit_splat( index, position, ndc, w, axis * radius1, radius2, extent, alpha );
}


/** 2 次の対称行列 (分散) の大きい方の固有値 */
fn major_variance( c00 : f32, c01 : f32, c11 : f32 ) -> f32
{
    return 0.5 * ( c00 + c11 ) + sqrt( max( 0.25 * ( c00 - c11 ) * ( c00 - c11 ) + c01 * c01, 0.0 ) );
}


/** splat ごとに決まる [0, 1) の乱数 (PCG)。フレームごとに変わると、残す splat が入れ替わってちらつく */
fn splat_random( index : u32 ) -> f32
{
    let state = index * 747796405u + 2891336453u;
    let word  = ( ( state >> ( ( state >> 28u ) + 4u ) ) ^ state ) * 277803737u;
    return f32( ( ( word >> 22u ) ^ word ) >> 8u ) / 16777216.0;
}


/** 色を求め、描く splat として書き出す */
fn emit_splat( index      : u32,
               position   : vec3<f32>,
               ndc        : vec3<f32>,
               w          : f32,
               major      : vec2<f32>,
               minor      : f32,
               out_extent : f32,
               out_alpha  : f32 )
{
    let base  = index * SPLAT_WORDS;
    let dir   = normalize( position - u_pre.u_camera_local );
    let dc    = vec3<f32>( unpack2x16float( u_splats[base + 6u] ), unpack2x16float( u_splats[base + 7u] ).x );
    // compute には画素の位置が無いので、描くときの位置 (原点が左上) を作ってから GL の向きにする
    let screen     = vec4<f32>( ( ndc.x * 0.5 + 0.5 ) * u_pre.u_viewport.x, ( 0.5 - ndc.y * 0.5 ) * u_pre.u_viewport.y, 0.0, 1.0 );
    let frag_coord = mapray_gl_frag_coord( screen, u_pre.u_viewport.y );
    let gocs       = ( u_pre.u_object_to_gocs * vec4<f32>( position, 1.0 ) ).xyz;
    var display = max( dc + sh_color( index, dir ), vec3<f32>( 0.0 ) );
    if ( u_pre.u_linear_color != 0u ) {
        // scene_color が表示色を線形へ戻す近似 (2.2 乗) の逆にして、大気の無いフレームでは元の線形の値へ戻るようにする
        display = pow( min( display, vec3<f32>( 1.0 ) ), vec3<f32>( 1.0 / 2.2 ) );
    }
    let color = scene_color( display, frag_coord, gocs );

    let slot = atomicAdd( &u_counter[0], 1u );
    if ( slot >= u_pre.u_capacity ) { return; }

    // ピックでは色の代わりにデータの RID を持たせる (不透明度は残す)
    var color_rg = pack2x16float( color.rg );
    if ( u_pre.u_rid != 0u ) {
        color_rg = u_pre.u_rid;
    }
    // 深度はクリップの w (視線方向の距離) から描画側で求める
    let out = slot * PROJECTED_VEC4;
    u_projected[out]      = vec4<u32>( bitcast<vec2<u32>>( ndc.xy ), bitcast<u32>( w ), bitcast<u32>( major.x ) );
    u_projected[out + 1u] = vec4<u32>( bitcast<u32>( major.y ), color_rg,
                                       pack2x16float( vec2<f32>( color.b, out_alpha ) ),
                                       pack2x16float( vec2<f32>( out_extent, minor ) ) );

    // 遠い順に並べたいので、far で 0・near で最大になる昇順の鍵にする
    u_keys[slot] = u32( clamp( ( u_pre.u_key_log_far - log2( w ) ) * u_pre.u_key_scale, 0.0, u_pre.u_key_max ) );
}
