// 拡散イラディアンス E/π を正距円筒図法の LUT に書き出す。面ごとの部分和 (PARTIAL) と 6 面の合算 (RESOLVE) の 2 パス。
// envMap は PARTIAL では環境マップ、RESOLVE では部分和を書き出したピンポンバッファ

#include "util_cubemap.wgsl"
#include "util_reflection.wgsl"
#include "cube_face_direction.wgsl"

// atlas は GL と同じ行の並びで描くので、上原点のピクセル座標がそのまま GL の gl_FragCoord と同じ値になる

#ifdef IRRADIANCE_PARTIAL
// キューブマップ面の各セルの立体角 (厳密値)。4 個ずつ vec4 に詰めてある
#define CELL_OMEGA( k ) u_draw.cell_omega[( k ) / 4][( k ) - 4 * ( ( k ) / 4 )]

@fragment
fn main( @builtin(position) frag_coord : vec4<f32> ) -> @location(0) vec4<f32>
{
    // 面ごとのテーブルが横に並ぶ。パディングを除いた座標系で、テクセル c の中心は c + 0.5、u = 0 と 1 は同一経度に対応する
    let q     = frag_coord.xy - u_draw.origin;
    let face  = floor( q.x / u_draw.table_stride.x );
    let p     = q - vec2<f32>( face * u_draw.table_stride.x, 0.0 ) - 1.0;
    // 上下パディング行は極を越えるため、反対側の経度へ折り返す (極を跨ぐバイリニア補間を連続にする)
    let t     = p.y / IRRADIANCE_HEIGHT;
    let phi   = ( p.x / IRRADIANCE_WIDTH - 0.5 ) * 2.0 * MAPRAY_PI + select( 0.0, MAPRAY_PI, t < 0.0 || t > 1.0 );
    let theta = select( select( t, 2.0 - t, t > 1.0 ), -t, t < 0.0 ) * MAPRAY_PI;
    let normal = vec3<f32>( sin( theta ) * cos( phi ), cos( theta ), sin( theta ) * sin( phi ) );

    // キューブマップ面をグリッド分割し、各サンプル方向の放射輝度を立体角とコサイン項で重み付けして積算する (決定論的求積)
    var sum = vec3<f32>( 0.0 );
    for ( var j : i32 = 0; j < IRRADIANCE_FACE_SAMPLES; j = j + 1 ) {
        for ( var i : i32 = 0; i < IRRADIANCE_FACE_SAMPLES; i = i + 1 ) {
            let uv  = ( vec2<f32>( f32( i ), f32( j ) ) + 0.5 ) / f32( IRRADIANCE_FACE_SAMPLES );
            let dir = normalize( getDirection( uv, face ) );
            let L   = textureSampleLevel( envMap, envMap_sampler, bilinearCubeUV( dir, IRRADIANCE_SOURCE_MIP ), 0.0 ).rgb;
            sum += L * max( dot( normal, dir ), 0.0 ) * CELL_OMEGA( j * IRRADIANCE_FACE_SAMPLES + i );
        }
    }
    return vec4<f32>( sum / MAPRAY_PI, 1.0 );
}
#endif

#ifdef IRRADIANCE_RESOLVE
@fragment
fn main( @builtin(position) frag_coord : vec4<f32> ) -> @location(0) vec4<f32>
{
    let local = frag_coord.xy - u_draw.origin;
    var sum   = vec3<f32>( 0.0 );
    for ( var face : i32 = 0; face < 6; face = face + 1 ) {
        sum += textureSampleLevel( envMap, envMap_sampler, ( u_draw.partial_origin + f32( face ) * u_draw.table_stride + local ) * u_draw.texel_size, 0.0 ).rgb;
    }
    return vec4<f32>( sum, 1.0 );
}
#endif
