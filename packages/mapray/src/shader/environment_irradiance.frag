// 拡散イラディアンス E/π (コサイン重み付き半球積分 ÷ π) を正距円筒図法 (Equirectangular) の LUT に書き出す。
// LUT は上下左右に 1 テクセルのパディングを持ち、経度の境界および極でのバイリニア補間の連続性を保つ。
// 1 パスで全 6 面を積分するとフラグメントあたりの負荷が高いため、キューブマップ面ごとの部分和パス (PARTIAL) と
// 6 面の合算パス (RESOLVE) の 2 パスに分割する。
precision highp float;
layout( location = 0 ) out vec4 fragColor;

uniform sampler2D envMap;   // PARTIAL: 環境マップ、RESOLVE: 部分和を書き出したピンポンバッファ
uniform vec2      origin;   // 描画領域の左下座標 (ピクセル)

#ifdef IRRADIANCE_PARTIAL
uniform vec2      table_stride;   // 面ごとの部分和テーブルの間隔 (ピクセル)
uniform vec4      cell_omega[( IRRADIANCE_FACE_SAMPLES * IRRADIANCE_FACE_SAMPLES + 3 ) / 4];   // キューブマップ面の各セルの立体角 (厳密値)。4 個ずつ vec4 に詰めてある
#define CELL_OMEGA( k ) cell_omega[( k ) / 4][( k ) - 4 * ( ( k ) / 4 )]

void main()
{
    // 面ごとのテーブルが横に並ぶ。パディングを除いた座標系で、テクセル c の中心は c + 0.5、u = 0 と 1 は同一経度に対応する
    vec2  q     = gl_FragCoord.xy - origin;
    float face  = floor( q.x / table_stride.x );
    vec2  p     = q - vec2( face * table_stride.x, 0.0 ) - 1.0;
    // 上下パディング行は極を越えるため、反対側の経度へ折り返す (極を跨ぐバイリニア補間を連続にする)
    float t     = p.y / IRRADIANCE_HEIGHT;
    float phi   = ( p.x / IRRADIANCE_WIDTH - 0.5 ) * 2.0 * MAPRAY_PI + ( ( t < 0.0 || t > 1.0 ) ? MAPRAY_PI : 0.0 );
    float theta = ( t < 0.0 ? -t : ( t > 1.0 ? 2.0 - t : t ) ) * MAPRAY_PI;
    vec3  normal = vec3( sin( theta ) * cos( phi ), cos( theta ), sin( theta ) * sin( phi ) );

    // キューブマップ面をグリッド分割し、各サンプル方向の放射輝度を立体角とコサイン項で重み付けして積算する (決定論的求積)
    vec3 sum = vec3( 0.0 );
    for ( int j = 0; j < IRRADIANCE_FACE_SAMPLES; ++j ) {
        for ( int i = 0; i < IRRADIANCE_FACE_SAMPLES; ++i ) {
            vec2 uv  = ( vec2( float( i ), float( j ) ) + 0.5 ) / float( IRRADIANCE_FACE_SAMPLES );
            vec3 dir = normalize( getDirection( uv, face ) );
            vec3 L   = texture( envMap, bilinearCubeUV( dir, IRRADIANCE_SOURCE_MIP ) ).rgb;
            sum += L * max( dot( normal, dir ), 0.0 ) * CELL_OMEGA( j * IRRADIANCE_FACE_SAMPLES + i );
        }
    }
    fragColor = vec4( sum / MAPRAY_PI, 1.0 );
}
#endif

#ifdef IRRADIANCE_RESOLVE
uniform vec2      partial_origin;   // 部分和の先頭テーブルの左下座標 (ピクセル)
uniform vec2      table_stride;
uniform vec2      texel_size;       // ピンポンバッファの 1 / (幅, 高さ)

void main()
{
    vec2 local = gl_FragCoord.xy - origin;
    vec3 sum   = vec3( 0.0 );
    for ( int face = 0; face < 6; ++face ) {
        sum += texture( envMap, ( partial_origin + float( face ) * table_stride + local ) * texel_size ).rgb;
    }
    fragColor = vec4( sum, 1.0 );
}
#endif
