// SkyView LUT の footprint 平均のユニットテスト。
//
// LUT は mip を持たず、v は地平線付近で導関数が発散する。bilinear の 2 テクセルでは
// 1 画素が跨ぐ段数を埋められず、金属面の反射に点描が残る。画面勾配から footprint を
// 求めて 8 点平均する (勾配に依存しない一律のぼかしは平坦な光沢面を鈍らせる)。
import fs from "fs";
import path from "path";

import model_fs_code from "../dist/es/shader/model.frag";
import { SKYVIEW_FOOTPRINT_TEXEL_LIMIT, SKYVIEW_FOOTPRINT_TAPS } from "../dist/es/ShaderConstants";


test( "model.frag averages the SkyView LUT over the screen space footprint", () => {
    expect( model_fs_code ).toContain( "vec2 duv_dx = clamp( dFdx( uv ), -fp_limit, fp_limit );" );
    expect( model_fs_code ).toContain( "vec2 duv_dy = clamp( dFdy( uv ), -fp_limit, fp_limit );" );
    expect( model_fs_code ).toContain( "sum += texture( u_sky_view_lut, uv + MAPRAY_SKYVIEW_FOOTPRINT_TAPS.x * step_uv ).rgb;" );
    expect( model_fs_code ).toContain( "sum += texture( u_sky_view_lut, uv + MAPRAY_SKYVIEW_FOOTPRINT_TAPS.y * step_uv ).rgb;" );
    expect( model_fs_code ).toContain( "vec3 sky = sum / float( MODEL_SKYVIEW_FOOTPRINT_SAMPLES );" );
    // 月光の散乱は footprint の平均に入れず 1 点で足す
    expect( model_fs_code ).toContain( "sky += texture( u_moon_sky_view_lut, uv ).rgb * MAPRAY_MOONLIGHT_TINT;" );
    expect( model_fs_code ).toContain( "const int MODEL_SKYVIEW_FOOTPRINT_SAMPLES = 8;" );
    expect( SKYVIEW_FOOTPRINT_TAPS ).toEqual( [ 0.125, 0.375 ] );
    expect( model_fs_code ).not.toContain( "return texture( u_sky_view_lut, vec2( u, v ) ).rgb;" );
} );


test( "the footprint is taken from the LUT size and clamped against the azimuth wrap", () => {
    expect( model_fs_code ).toContain( "vec2 lut_texel = 1.0 / vec2( textureSize( u_sky_view_lut, 0 ) );" );
    expect( model_fs_code ).toContain( "vec2 fp_limit = lut_texel * MAPRAY_SKYVIEW_FOOTPRINT_TEXEL_LIMIT;" );
    expect( SKYVIEW_FOOTPRINT_TEXEL_LIMIT ).toBe( 8.0 );
} );


test( "no shader source declares u_skyview_lut", () => {
    // Sky-View LUT は全マテリアルで u_sky_view_lut の 1 つの名前でバインドする。マテリアルが持つ文字列のシェーダとバインドの表も見る
    const dist = path.join( __dirname, "..", "dist", "es" );
    const holders = [];
    const walk = dir => {
        for ( const entry of fs.readdirSync( dir, { withFileTypes: true } ) ) {
            const full = path.join( dir, entry.name );
            if ( entry.isDirectory() ) walk( full );
            else if ( entry.name.endsWith( ".js" ) && /\bu_skyview_lut\b/.test( fs.readFileSync( full, "utf8" ) ) ) {
                holders.push( path.relative( dist, full ) );
            }
        }
    };
    walk( dist );
    expect( holders ).toEqual( [] );
} );
