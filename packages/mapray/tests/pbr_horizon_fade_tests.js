// 地平線フェードの幅のユニットテスト。
//
// cos で固定幅 0.2 のフェードは曲面上で 1 画素に潰れ、SkyView LUT の空と
// ambient フォールバックが画素ごとに択一されて点描になる。
import model_fs_code from "../dist/es/shader/model.frag";
import { HORIZON_REFLECTION_FADE_MIN, HORIZON_REFLECTION_FADE_GRADIENT_SCALE } from "../dist/es/ShaderConstants";


test( "model.frag derives the horizon fade width from the screen space gradient", () => {
    expect( model_fs_code ).toContain( "float w = max( MAPRAY_HORIZON_REFLECTION_FADE_MIN, MAPRAY_HORIZON_REFLECTION_FADE_GRADIENT_SCALE * fwidth( cos_zenith ) );" );
    expect( HORIZON_REFLECTION_FADE_MIN ).toBe( 0.10 );
    expect( HORIZON_REFLECTION_FADE_GRADIENT_SCALE ).toBe( 2.0 );
    expect( model_fs_code ).toContain( "return smoothstep( -w, w, cos_zenith );" );
    expect( model_fs_code ).not.toContain( "smoothstep( -0.15, 0.05," );
} );


test( "the specular IBL and the clearcoat IBL share the horizon fade", () => {
    expect( model_fs_code ).toContain( "float horizon_fade = model_horizon_fade( dot( R_blurred, u_sky_view_zenith ) );" );
    expect( model_fs_code ).toContain( "vec3 sky_radiance_R = model_sample_specular_env( R_env, roughness, sky_radiance_mean );" );
    expect( model_fs_code ).toContain( "vec3 cc_sky_R = model_sample_specular_env( model_specular_dominant_dir( reflect( -V, Ncc ), Ncc, cc_rough ), cc_rough, sky_radiance_mean );" );
} );


test( "a reflection below the horizon sees the ground lit like the terrain shader, not a scaled sky", () => {
    expect( model_fs_code ).toContain( "return mapray_atmosphere_physical_light( vec3( MAPRAY_GROUND_ALBEDO ), normalize( v_gocs_position ), v_gocs_position );" );
    expect( model_fs_code ).toContain( "return mix( model_ground_bounce_radiance(), model_sample_sky_view( R_blurred ), horizon_fade );" );
    expect( model_fs_code ).not.toContain( "BELOW_HORIZON_REFLECTANCE" );
} );


// V = N で前処理した環境を引くときは、反射方向をローブの主方向へ寄せる (Moving Frostbite to PBR Listing 22。α = roughness²)
test( "the specular environment is read along the Frostbite dominant direction", () => {
    expect( model_fs_code ).toContain( "float smoothness = clamp( 1.0 - alpha, 0.0, 1.0 );" );
    expect( model_fs_code ).toContain( "return normalize( mix( N, R, smoothness * ( sqrt( smoothness ) + alpha ) ) );" );
    expect( model_fs_code ).not.toContain( "mix( R, N, roughness * roughness )" );

    // 異方性は曲げた法線の反射のまま引く (Khronos と同じ)。補正は等方の GGX のもの
    expect( model_fs_code ).toMatch( /#ifdef HAS_ANISOTROPY[\s\S]{0,200}vec3 R_env = R;[\s\S]{0,40}#else\s+vec3 R_env = model_specular_dominant_dir\( R, N, roughness \);/ );
} );
