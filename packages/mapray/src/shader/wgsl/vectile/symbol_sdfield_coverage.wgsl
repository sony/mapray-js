// symbol_sdfield.frag.wgsl と symbol_sdfield_rid.frag.wgsl が共有する被覆率の計算

// 被覆率を計算するためのピクセルの分割数。現在の実装は等間隔に分割するが、
// 別の分割方法でも実装可能である
const DIVS_Zeta = vec2<i32>( 2, 2 );

// DIVS_Zeta[0] + 1 の値
const STRIDE : i32 = 3;


/** 三角形内の図形の被覆率を計算
 *
 *  詳細は `vector-tile-style.org` の「シンボルの縁取り表示」を参照の
 *  こと。
 */
fn coverage( dist_a : f32, dist_b : f32, dist_c : f32, w : f32 ) -> f32
{
    var d : array<f32, 3>;
    d[0] = dist_a;
    d[1] = dist_b;
    d[2] = dist_c;

    // 昇順ソート。WGSL は同じ配列の 2 要素を ptr で同時に渡せない (エイリアシングの規則) ので値を入れ替える
    if ( d[0] > d[1] ) { let t = d[0]; d[0] = d[1]; d[1] = t; }
    if ( d[0] > d[2] ) { let t = d[0]; d[0] = d[2]; d[2] = t; }
    if ( d[1] > d[2] ) { let t = d[1]; d[1] = d[2]; d[2] = t; }

    // ピクセルに対する三角形の数
    let num_triangles = 2 * DIVS_Zeta[0] * DIVS_Zeta[1];

    // ピクセルに対する三角形の面積
    let area = 1.0 / f32( num_triangles );

    if ( d[0] > w ) {
        // 図形と三角形は重ならない
        return 0.0 * area;
    }

    if ( d[2] <= w ) {
        // 図形は三角形を覆っている
        return 1.0 * area;
    }

    if ( d[1] > w ) {
        // 1 つ頂点が図形内 (r1)
        let n = ( w    - d[0] ) * ( w    - d[0] );
        let m = ( d[1] - d[0] ) * ( d[2] - d[0] );
        return n / m * area;
    }
    else {
        // 2 つ頂点が図形内 (r2)
        let n = ( w    - d[2] ) * ( w    - d[2] );
        let m = ( d[1] - d[2] ) * ( d[0] - d[2] );
        return ( 1.0 - n / m ) * area;
    }
}
