// 描き終えた不透明シーンのコピー (フラグメントシェーダ)
//
// マルチサンプルのカラーはサンプルを平均してリゾルブする。
// カラーと一緒にコピーする深度はサンプル 0 を使う。`DEPTH_ONLY` では深度だけをコピーする。

struct SnapshotOutput {
#ifndef DEPTH_ONLY
    @location(0)         color : vec4<f32>,
#endif
    @builtin(frag_depth) depth : f32,
};

#ifndef DEPTH_ONLY
// `textureNumSamples` はマルチサンプルテクスチャにだけ使える。
#ifdef MAPRAY_SCENE_COLOR_MSAA
fn loadSceneColor( at : vec2<i32> ) -> vec4<f32>
{
    let n = textureNumSamples( u_scene_color );
    var sum = vec4<f32>( 0.0 );
    for ( var i = 0u; i < n; i++ ) {
        sum += textureLoad( u_scene_color, at, i );
    }
    return sum / f32( n );
}
#else
fn loadSceneColor( at : vec2<i32> ) -> vec4<f32>
{
    return textureLoad( u_scene_color, at, 0 );
}
#endif
#endif

@fragment
fn main( @builtin(position) position : vec4<f32> ) -> SnapshotOutput
{
    let at = vec2<i32>( position.xy );

    var out : SnapshotOutput;
#ifndef DEPTH_ONLY
    out.color = loadSceneColor( at );
#endif
#ifdef DEPTH_MSAA_AVERAGE
    // OpenGL ES 3.0 の blitFramebuffer が許容する最小深度と最大深度の間の値として、サンプルの平均を使う。
    var sum = 0.0;
    let n = textureNumSamples( u_scene_depth );
    for ( var i = 0u; i < n; i = i + 1u ) { sum = sum + textureLoad( u_scene_depth, at, i ); }
    out.depth = sum / f32( n );
#else
    out.depth = textureLoad( u_scene_depth, at, 0 );
#endif
    return out;
}
