// KHR_lights_punctual のライトグリッド評価 (fragment 共有 include)。
//
// gl_FragCoord のタイルと view 深度のスライスからセルを引き、そのセルに届く
// ライトだけを照明する。CPU 側の構築は PunctualGrid.ts (定数 MAPRAY_PUNCTUAL_*
// は同ファイルの punctualShaderDefines がマクロとして渡す)。
// BRDF はマテリアル側が mapray_punctual_brdf を定義して提供する。

// セル索引の offset (最大 2^24) が mediump uint を超えるため
precision highp int;

uniform highp usampler3D u_punctual_cells;   // texel = count | (offset << 8)
uniform highp usampler2D u_punctual_list;    // ライト番号リスト

// ライト値 (PunctualGrid._packLights と同じ並び。1 灯 = vec4 × MAPRAY_PUNCTUAL_LIGHT_VEC4S)。
// struct の配列にするとドライバが要素ごとに active uniform を報告してリンクが重くなるので vec4 の配列で持つ
//   [0] view 空間の位置, range   [1] 色, 光度 (フェード係数乗算済み)
//   [2] view 空間の進行方向, cos(inner)   [3] cos(outer), spot なら 1, ライトチャンネルの下位 16 bit, 上位 16 bit
layout(std140) uniform MaprayPunctualLights {
    vec4 u_punctual_lights[MAPRAY_PUNCTUAL_MAX_LIGHTS * MAPRAY_PUNCTUAL_LIGHT_VEC4S];
};

// 1 / log( F / Z0 ) (スライス式の F = ランプが届く最大距離 (m))
uniform float u_punctual_inv_log_range;

// ノード平行光 (グリッド外・最大 1)。lux 0 は無効
uniform vec3  u_punctual_dir_dir;    // view 空間・光の進行方向
uniform vec3  u_punctual_dir_color;
uniform float u_punctual_dir_lux;
uniform int   u_punctual_dir_exclude;  // ~ライトチャンネル (未設定の 0 は全チャンネル)

// 描画するメッシュの ~受光チャンネル (draw ごと。未設定の 0 は全チャンネルを受ける)
uniform int u_punctual_light_exclude;

// マテリアル側が定義する表面 BRDF (view 空間、L は表面 → 光源方向)
vec3 mapray_punctual_brdf( vec3 N_view, vec3 V_view, vec3 L_view );


// view 空間の前方距離からスライス番号を求める (PunctualGrid.ts と同一式)
int mapray_punctual_slice( float z )
{
    if ( z <= MAPRAY_PUNCTUAL_Z0 ) return 0;
    return min( MAPRAY_PUNCTUAL_DEPTH_SLICES - 1,
                int( floor( log( z / MAPRAY_PUNCTUAL_Z0 ) * float( MAPRAY_PUNCTUAL_DEPTH_SLICES )
                            * u_punctual_inv_log_range ) ) );
}


// このフラグメントに届くランプ + 平行光の寄与 (線形 HDR)。lux / cd の絶対測光量を
// u_photometric_to_scene (atmosphere_ground.glsl) でシーン単位 (E_sun = 1) へ写して返す。
vec3 mapray_evaluate_punctual( vec3 N_view, vec3 V_view, vec3 view_pos )
{
    vec3 sum = vec3( 0.0 );
    uint receive = ~uint( u_punctual_light_exclude );

    if ( u_punctual_dir_lux > 0.0 && ( ~uint( u_punctual_dir_exclude ) & receive ) != 0u ) {
        sum += u_punctual_dir_color * u_punctual_dir_lux
             * mapray_punctual_brdf( N_view, V_view, -u_punctual_dir_dir );
    }

    // F より奥のフラグメントは末尾スライスが受け持つ (グリッドが末尾スライスを影響球の奥端まで伸ばす)
    float view_depth = -view_pos.z;
    ivec2 tile = ivec2( gl_FragCoord.xy ) / MAPRAY_PUNCTUAL_TILE_PX;
    int slice = mapray_punctual_slice( view_depth );
    uint cell = texelFetch( u_punctual_cells, ivec3( tile, slice ), 0 ).r;
    uint count = cell & 0xFFu;
    uint offset = cell >> 8u;

    for ( uint i = 0u; i < count; ++i ) {
        int entry = int( offset + i );
        int idx = int( texelFetch( u_punctual_list,
                                   ivec2( entry & ( MAPRAY_PUNCTUAL_LIST_W - 1 ),
                                          entry >> MAPRAY_PUNCTUAL_LIST_SHIFT ), 0 ).r );

        int  base = idx * MAPRAY_PUNCTUAL_LIGHT_VEC4S;
        vec4 pos_range  = u_punctual_lights[base];
        vec4 color_int  = u_punctual_lights[base + 1];
        vec4 dir_inner  = u_punctual_lights[base + 2];
        vec4 outer_type = u_punctual_lights[base + 3];

        // ライトリンク: 照らすチャンネルと受光チャンネルが重ならなければ寄与しない
        uint light_mask = uint( outer_type.z ) | ( uint( outer_type.w ) << 16u );
        if ( ( light_mask & receive ) == 0u ) continue;

        vec3 to_l = pos_range.xyz - view_pos;
        float d = length( to_l );
        if ( d > pos_range.w ) continue;
        vec3 L = to_l / max( d, 1e-4 );

        // KHR_lights_punctual getRangeAttenuation: max(min(1-(d/range)^4,1),0)/d^2
        float dr = d / pos_range.w;
        float dr2 = dr * dr;
        float atten = clamp( 1.0 - dr2 * dr2, 0.0, 1.0 ) / max( d * d, 1e-4 );

        if ( outer_type.y > 0.5 ) {
            // KHR_lights_punctual getSpotAttenuation: smoothstep(cos_outer, cos_inner, cosθ)
            float cd = dot( dir_inner.xyz, -L );
            if ( cd <= outer_type.x ) continue;
            if ( cd < dir_inner.w ) {
                atten *= smoothstep( outer_type.x, dir_inner.w, cd );
            }
        }

        sum += color_int.rgb * color_int.a * atten
             * mapray_punctual_brdf( N_view, V_view, L );
    }

    return sum * u_photometric_to_scene;
}
