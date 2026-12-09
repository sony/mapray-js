// WGSL には gl_PointSize と gl_PointCoord がないため、各点を画面に平行な四角形として描画する。
// 1 点につき 4 頂点の三角形ストリップを描画し、サイズの上限は呼び出し側で設定する。

#include "common/clip_space.wgsl"

struct MaprayPointSprite {
    position : vec4<f32>,
    coord    : vec2<f32>,
};


/**
 * @param vertex_index  - インスタンス内の頂点インデックス (0〜3)
 * @param clip          - WebGL のクリップ空間における点の座標
 * @param size_px       - 点の一辺 [px]
 * @param viewport_size - ビューポートの大きさ [px]
 */
fn mapray_point_sprite( vertex_index : u32, clip : vec4<f32>,
                        size_px : f32, viewport_size : vec2<f32> ) -> MaprayPointSprite
{
    let c = vec2<f32>( f32( vertex_index & 1u ), f32( ( vertex_index >> 1u ) & 1u ) );
    // 1 px 未満の点が消えないよう、WebGL の gl_PointSize と同じく 1 px を下限とする。
    let offset = ( c - vec2<f32>( 0.5 ) ) * max( size_px, 1.0 ) / viewport_size * 2.0 * clip.w;

    var out : MaprayPointSprite;
    out.position = mapray_clip_space( vec4<f32>( clip.xy + offset, clip.z, clip.w ) );
    // 上端が 0 になるよう、gl_PointCoord に合わせて Y を反転する。
    out.coord = vec2<f32>( c.x, 1.0 - c.y );
    return out;
}
