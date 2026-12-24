// 線の縁取り (line_outline.glsl の WGSL 実装)
//
// LINE_OUTLINE の線のフラグメントシェーダ (line.frag.wgsl, line2.frag.wgsl) が読み込む。


// sectionColor の結果。ok が false のときは描かない。band は縁取りの色で塗るか
struct LineSection {
    ok    : bool,
    c     : vec3<f32>,
    alpha : f32,
    band  : bool,
};


// 線の断面の色
//
// lat                横の距離 (画素)
// h                  芯 (縁取りを除く線) の半分の太さ (画素)
// ho                 縁取りの外形の半分の太さ (画素)
// outer_is_geometry  ho が押し出した図形の縁か。縁の画素は MSAA で覆い方が決まるので ho で切らない
// base, base_alpha   芯の色と不透明度 (破線の隙間の色を含む)
// line_alpha         線の不透明度 (縁取りに使う)
// gap_unfilled       塗らない破線の隙間か
fn sectionColor( lat : f32, h : f32, ho : f32, outer_is_geometry : bool,
                 base : vec3<f32>, base_alpha : f32, line_alpha : f32, gap_unfilled : bool ) -> LineSection
{
    var r : LineSection;
    r.ok    = false;
    r.c     = base;
    r.alpha = 0.0;
    r.band  = false;

    if ( !outer_is_geometry && lat > ho ) {
        return r;
    }

    r.band = u_draw.u_outline_width > 0.0 && ( lat > h || gap_unfilled );

    if ( r.band ) {
        r.ok    = true;
        r.c     = u_draw.u_outline_color;
        r.alpha = line_alpha;
        return r;
    }

    if ( gap_unfilled ) {
        return r;
    }

    r.ok    = true;
    r.alpha = base_alpha;
    return r;
}
