// 局所光源と平行光の寄与を線形のシーン単位で返す。
// frag_xy は左下原点のピクセル座標。light_exclude はメッシュが受光しないチャンネルを表す。
// マテリアルがグリッドのバインディングを宣言し、mapray_punctual_brdf を定義する。

// 深度スライスの計算は、グリッドを構築する PunctualGrid.ts と揃える。
fn mapray_punctual_slice( z : f32 ) -> i32
{
    if ( z <= MAPRAY_PUNCTUAL_Z0 ) { return 0; }
    return min( MAPRAY_PUNCTUAL_DEPTH_SLICES - 1,
                i32( floor( log( z / MAPRAY_PUNCTUAL_Z0 ) * f32( MAPRAY_PUNCTUAL_DEPTH_SLICES )
                            * u_punctual.u_punctual_inv_log_range ) ) );
}


fn mapray_evaluate_punctual( N_view : vec3<f32>, V_view : vec3<f32>, view_pos : vec3<f32>,
                             frag_xy : vec2<f32>, light_exclude : i32 ) -> vec3<f32>
{
    var sum = vec3<f32>( 0.0 );
    let receive = ~u32( light_exclude );

    if ( u_punctual.u_punctual_dir_lux > 0.0 && ( ~u32( u_punctual.u_punctual_dir_exclude ) & receive ) != 0u ) {
        sum += u_punctual.u_punctual_dir_color * u_punctual.u_punctual_dir_lux
             * mapray_punctual_brdf( N_view, V_view, -u_punctual.u_punctual_dir_dir );
    }

    // スライス分割の基準となる遠端 F より奥も、光源の影響範囲が続く場合は最後のスライスで扱う。
    let view_depth = -view_pos.z;
    let tile = vec2<i32>( frag_xy ) / MAPRAY_PUNCTUAL_TILE_PX;
    let slice = mapray_punctual_slice( view_depth );
    let cell = textureLoad( u_punctual_cells, vec3<i32>( tile, slice ), 0 ).r;
    let count = cell & 0xFFu;
    let offset = cell >> 8u;

    for ( var i = 0u; i < count; i++ ) {
        let entry = i32( offset + i );
        let idx = i32( textureLoad( u_punctual_list,
                                    vec2<i32>( entry & ( MAPRAY_PUNCTUAL_LIST_W - 1 ),
                                               entry >> MAPRAY_PUNCTUAL_LIST_SHIFT ), 0 ).r );

        let base = idx * MAPRAY_PUNCTUAL_LIGHT_VEC4S;
        let pos_range  = MaprayPunctualLights.u_punctual_lights[base];
        let color_int  = MaprayPunctualLights.u_punctual_lights[base + 1];
        let dir_inner  = MaprayPunctualLights.u_punctual_lights[base + 2];
        let outer_type = MaprayPunctualLights.u_punctual_lights[base + 3];

        let light_mask = u32( outer_type.z ) | ( u32( outer_type.w ) << 16u );
        if ( ( light_mask & receive ) == 0u ) { continue; }

        let to_l = pos_range.xyz - view_pos;
        let d = length( to_l );
        if ( d > pos_range.w ) { continue; }
        let L = to_l / max( d, 1e-4 );

        // KHR_lights_punctual getRangeAttenuation: max(min(1-(d/range)^4,1),0)/d^2
        let dr = d / pos_range.w;
        let dr2 = dr * dr;
        var atten = clamp( 1.0 - dr2 * dr2, 0.0, 1.0 ) / max( d * d, 1e-4 );

        if ( outer_type.y > 0.5 ) {
            // KHR_lights_punctual getSpotAttenuation: smoothstep(cos_outer, cos_inner, cosθ)
            let cd = dot( dir_inner.xyz, -L );
            if ( cd <= outer_type.x ) { continue; }
            if ( cd < dir_inner.w ) {
                atten *= smoothstep( outer_type.x, dir_inner.w, cd );
            }
        }

        sum += color_int.rgb * color_int.a * atten
             * mapray_punctual_brdf( N_view, V_view, L );
    }

    return sum * u_atmosphere.u_photometric_to_scene;
}
