// SymbolLayer のテキストまたは SDF アイコン (フラグメントシェーダ)。

#include "vectile/symbol_vertex.wgsl"


// sdfield.ts の DIST_FACTOR と同じ値
const DIST_FACTOR : f32 = _DIST_FACTOR_;

// sdfield.ts の DIST_LOWER と同じ値
const DIST_LOWER : f32 = _DIST_LOWER_;

#include "vectile/symbol_sdfield_coverage.wgsl"


@fragment
fn main( in : SymbolVertex ) -> @location(0) vec4<f32>
{
    // ピクセルの左下角に対応するテクスチャ座標
    let tc_base = in.texcoord - 0.5 * u_draw.u_img_psize;

    // 距離のサンプリング
    var sdistance : array<f32, 9>;

    {
        var tc = tc_base + vec2<f32>( 0.0, 0.0 ) * u_draw.u_img_psize;
        sdistance[0] = textureSample( u_image, u_image_sampler, tc ).x;

        tc = tc_base + vec2<f32>( 0.0, 0.5 ) * u_draw.u_img_psize;
        sdistance[STRIDE] = textureSample( u_image, u_image_sampler, tc ).x;

        tc = tc_base + vec2<f32>( 0.0, 1.0 ) * u_draw.u_img_psize;
        sdistance[STRIDE * 2] = textureSample( u_image, u_image_sampler, tc ).x;

        tc = tc_base + vec2<f32>( 0.5, 0.0 ) * u_draw.u_img_psize;
        sdistance[1] = textureSample( u_image, u_image_sampler, tc ).x;

        tc = tc_base + vec2<f32>( 0.5, 0.5 ) * u_draw.u_img_psize;
        sdistance[1 + STRIDE] = textureSample( u_image, u_image_sampler, tc ).x;

        tc = tc_base + vec2<f32>( 0.5, 1.0 ) * u_draw.u_img_psize;
        sdistance[1 + STRIDE * 2] = textureSample( u_image, u_image_sampler, tc ).x;

        tc = tc_base + vec2<f32>( 1.0, 0.0 ) * u_draw.u_img_psize;
        sdistance[2] = textureSample( u_image, u_image_sampler, tc ).x;

        tc = tc_base + vec2<f32>( 1.0, 0.5 ) * u_draw.u_img_psize;
        sdistance[2 + STRIDE] = textureSample( u_image, u_image_sampler, tc ).x;

        tc = tc_base + vec2<f32>( 1.0, 1.0 ) * u_draw.u_img_psize;
        sdistance[2 + STRIDE * 2] = textureSample( u_image, u_image_sampler, tc ).x;
    }

    // ζ_b: シンボル本体の被覆率
    var zeta_b = 0.0;

    // ζ_u: シンボル本体と縁取りの合併の被覆率
    var zeta_u = 0.0;

    // 最小距離がこれ以下のとき、シンボル本体内
    let body_edge_dist = ( 0.0 - DIST_LOWER ) * DIST_FACTOR;

    // 被覆率 ζ_b, ζ_u を計算
    {
        var d00 = sdistance[0];
        var d10 = sdistance[1];
        var d01 = sdistance[STRIDE];
        var d11 = sdistance[1 + STRIDE];
        zeta_b += coverage( d00, d10, d01, body_edge_dist );
        zeta_u += coverage( d00, d10, d01,   u_draw.u_halo_width );
        zeta_b += coverage( d01, d10, d11, body_edge_dist );
        zeta_u += coverage( d01, d10, d11,   u_draw.u_halo_width );

        d00 = sdistance[1];
        d10 = sdistance[2];
        d01 = sdistance[1 + STRIDE];
        d11 = sdistance[2 + STRIDE];
        zeta_b += coverage( d00, d10, d01, body_edge_dist );
        zeta_u += coverage( d00, d10, d01,   u_draw.u_halo_width );
        zeta_b += coverage( d01, d10, d11, body_edge_dist );
        zeta_u += coverage( d01, d10, d11,   u_draw.u_halo_width );

        d00 = sdistance[3];
        d10 = sdistance[4];
        d01 = sdistance[3 + STRIDE];
        d11 = sdistance[4 + STRIDE];
        zeta_b += coverage( d00, d10, d01, body_edge_dist );
        zeta_u += coverage( d00, d10, d01,   u_draw.u_halo_width );
        zeta_b += coverage( d01, d10, d11, body_edge_dist );
        zeta_u += coverage( d01, d10, d11,   u_draw.u_halo_width );

        d00 = sdistance[4];
        d10 = sdistance[5];
        d01 = sdistance[4 + STRIDE];
        d11 = sdistance[5 + STRIDE];
        zeta_b += coverage( d00, d10, d01, body_edge_dist );
        zeta_u += coverage( d00, d10, d01,   u_draw.u_halo_width );
        zeta_b += coverage( d01, d10, d11, body_edge_dist );
        zeta_u += coverage( d01, d10, d11,   u_draw.u_halo_width );
    }

    // ζ_h: シンボル縁取りの被覆率
    let zeta_h = zeta_u - zeta_b;

    // 混合は C = Cs + (1 - As) Cd を前提
    let color = vec4<f32>( zeta_b * u_draw.u_color.rgb + zeta_h * u_draw.u_halo_color.rgb,
                           zeta_b * u_draw.u_color.a   + zeta_h * u_draw.u_halo_color.a ) * u_draw.u_opacity;
    return vec4<f32>( color.rgb * u_view.u_display_to_scene, color.a );
}
