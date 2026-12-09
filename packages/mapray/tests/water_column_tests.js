// 水柱の色 (shader/water.frag の解析的単散乱 + 多重散乱) の検証。
//
// 式は GPU 上にしかないので、シェーダーのソースから定数を読み、式を JS へ写して
// 性質を見る。写しがシェーダーとずれないよう、ソース側の形も別に照合する。
//
// 濁り → σa/σs の写像は WaterPainter が持つので、そちらは dist/es を動かして見る。

import fs from "fs";
import path from "path";

import WaterPainter from "../dist/es/WaterPainter";

const SRC_DIR    = path.join( __dirname, "..", "src" );
const readSrc    = name => fs.readFileSync( path.join( SRC_DIR, name ), "utf8" );
const stripComments = src => src.replace( /\/\/[^\n]*/g, "" );

const WATER_FRAG = readSrc( path.join( "shader", "water.frag" ) );
const FRAG       = stripComments( WATER_FRAG );
const WAVE_GLSL  = readSrc( "shader/common/water_wave.glsl" );
const glslDefine = name => Number( new RegExp( `#define\\s+${ name }\\s+([-0-9.eE+]+)` ).exec( WAVE_GLSL )[1] );
const PAINTER    = readSrc( "WaterPainter.ts" );

/** GLSL の #define / TS の代入から数値の定数を読む。 */
const constOf = ( src, name ) =>
    Number( src.match( new RegExp( name + "(?:\\s*=\\s*|\\s+)([-\\d.]+)" ) )[1] );

/** TS の `名前: [a, b, c]` を読む。 */
const tripleOf = ( src, name ) =>
    src.match( new RegExp( name + "\\s*=\\s*\\[([^\\]]*)\\]" ) )[1].split( "," ).map( Number );


// --- シェーダーの式を JS に写したもの ------------------------------------------

const WATER_DIFFUSE_PATH = constOf( FRAG, "WATER_DIFFUSE_PATH" );
const WATER_DIFFUSE_REFLECTANCE_F = constOf( FRAG, "WATER_DIFFUSE_REFLECTANCE_F" );

const hgPhase = ( mu, g ) => {
    const g2 = g * g;
    const d  = 1.0 + g2 - 2.0 * g * mu;
    return ( 1.0 - g2 ) / ( 4.0 * Math.PI * d * Math.sqrt( Math.max( d, 1e-4 ) ) );
};

const add = ( a, b ) => a.map( ( v, i ) => v + b[i] );

/** columnSingleScatter: 光源方向から視線方向へ 1 回散乱した分。 */
const singleScatter = ( sa, ss, g, path_v, path_l, E, s_l, mu ) => {
    const st    = add( sa, ss );
    const ratio = path_l / Math.max( path_v, 1e-4 );
    const build = st.map( t => 1.0 - Math.exp( -t * ( path_v + path_l ) ) );
    const p     = hgPhase( mu, g );
    return ss.map( ( s, i ) =>
        s * ( p * s_l ) * E[i] * build[i] / Math.max( st[i] * ( 1.0 + ratio ), 1e-6 ) );
};

/** columnMultiScatter: 半無限水柱の照度反射率 f·b_b/(a+b_b)。 */
const deepReflectance = ( sa, bb ) =>
    bb.map( ( b, i ) => WATER_DIFFUSE_REFLECTANCE_F * b / Math.max( sa[i] + b, 1e-6 ) );

const multiScatter = ( sa, ss, bb, path_v, h, E ) => {
    const st    = add( sa, ss );
    const R_inf = deepReflectance( sa, bb );
    const build = st.map( t => 1.0 - Math.exp( -t * ( path_v + h * WATER_DIFFUSE_PATH ) ) );
    return R_inf.map( ( r, i ) => r / Math.PI * E[i] * build[i] );
};

/** 水底までの往復の透過率。行きは前方散乱された光も届くので σa + b_b、帰りは直進した像だけ σt。 */
const bottomTransmittance = ( sa, ss, bb, path_v, path_l ) =>
    sa.map( ( a, i ) => Math.exp( -( a + ss[i] ) * path_v ) * Math.exp( -( a + bb[i] ) * path_l ) );


// 既定 (濁り 0.1) 付近の値。個々のテストはここから動かして使う。
const SA = [ 0.343, 0.067, 0.053 ];
const SS = [ 0.151, 0.152, 0.154 ];
const BB = [ 0.0031, 0.0037, 0.0050 ];
const G  = 0.8;
const E  = [ 1.0, 1.0, 1.0 ];


describe( "analytic water column integration from σa / σs", () => {

    test( "zero-thickness water column returns no scattering", () => {
        const single = singleScatter( SA, SS, G, 0.0, 0.0, E, 1.0, -1.0 );
        const multi  = multiScatter( SA, SS, BB, 0.0, 0.0, E );
        for ( let i = 0; i < 3; ++i ) {
            expect( single[i] ).toBeCloseTo( 0.0, 12 );
            expect( multi[i] ).toBeCloseTo( 0.0, 12 );
        }
    } );

    test( "deep-water limit matches the closed-form reflectance", () => {
        // 天底視・鉛直太陽 (s_v = s_l = 1) で厚み 1 km。
        const R_inf = deepReflectance( SA, BB );
        const multi = multiScatter( SA, SS, BB, 1000.0, 1000.0, E );
        for ( let i = 0; i < 3; ++i ) {
            expect( multi[i] ).toBeCloseTo( R_inf[i] / Math.PI, 9 );
        }
        // 単散乱も σs·p·s_l/(σt·k) へ飽和する
        const single = singleScatter( SA, SS, G, 1000.0, 1000.0, E, 1.0, -1.0 );
        const p = hgPhase( -1.0, G );
        for ( let i = 0; i < 3; ++i ) {
            const st = SA[i] + SS[i];
            expect( single[i] ).toBeCloseTo( SS[i] * p / ( st * 2.0 ), 9 );
        }
    } );

    test( "deep-water reflectance is monotonic and never exceeds 1", () => {
        let prev = -1;
        for ( let k = 0; k <= 20; ++k ) {
            const bb = BB.map( () => 0.001 + k * 0.5 );
            const R  = deepReflectance( SA, bb );
            for ( const r of R ) expect( r ).toBeLessThanOrEqual( 1.0 );
            expect( R[2] ).toBeGreaterThan( prev );
            prev = R[2];
        }
    } );

    test( "bottom transmittance depends on actual depth and vanishes at 4000 m", () => {
        const shallow = bottomTransmittance( SA, SS, BB, 5.0, 5.0 );
        const deep    = bottomTransmittance( SA, SS, BB, 4000.0, 4000.0 );
        expect( Math.max( ...shallow ) ).toBeGreaterThan( 0.1 );
        expect( Math.max( ...deep ) ).toBeLessThan( 1e-30 );
    } );

    test( "a lower sun lengthens the light path and darkens the bottom", () => {
        // s_l は屈折で [1, 1/cos48.8°] に収まる
        const high = bottomTransmittance( SA, SS, BB, 10.0, 10.0 * 1.00 );
        const low  = bottomTransmittance( SA, SS, BB, 10.0, 10.0 * 1.51 );
        for ( let i = 0; i < 3; ++i ) expect( low[i] ).toBeLessThan( high[i] );
    } );

} );


describe( "water.frag uses the same formulas as the JS reference", () => {

    const bodyOf = signature => {
        const head = FRAG.indexOf( signature );
        expect( head ).toBeGreaterThanOrEqual( 0 );
        const open = FRAG.indexOf( "{", head );
        let depth = 0, i = open;
        for ( ; i < FRAG.length; ++i ) {
            if ( FRAG[i] === "{" ) ++depth;
            else if ( FRAG[i] === "}" && --depth === 0 ) break;
        }
        return FRAG.slice( open + 1, i ).replace( /\s+/g, " " ).trim();
    };

    test( "single scattering uses the UE5 Single Layer Water analytic integral", () => {
        const body = bodyOf( "vec3 columnSingleScatter(" );
        expect( body ).toContain( "float ratio = path_l / max( path_v, 1e-4 );" );
        expect( body ).toContain( "build = vec3( 1.0 ) - exp( -sigma_t * ( path_v + path_l ) )" );
        expect( body ).toContain( "u_water_sigma_s * ( hgPhase( mu, u_water_phase_g ) * s_l ) * E * build" );
        expect( body ).toContain( "sigma_t * ( 1.0 + ratio )" );
        expect( bodyOf( "float hgPhase(" ) )
            .toContain( "( 1.0 - g2 ) / ( 4.0 * MAPRAY_PI * d * sqrt( max( d, 1e-4 ) ) )" );
    } );

    test( "view and light paths come from actual depth and bottom transmittance uses the same path", () => {
        const body = bodyOf( "vec4 getWaterColor(" );
        expect( body ).toContain( "float path_v = h * slant;" );
        expect( body ).toContain( "float path_l_sun = h * s_l_sun;" );
        expect( body ).toContain( "vec3 T_v = exp( -sigma_t * path_v );" );
    } );

    test( "scattering angle uses the refracted view and refracted light directions", () => {
        const body = bodyOf( "vec4 getWaterColor(" );
        expect( body ).toContain( "dot( rdir, waterRefractedToward( n_v, u_light_dir ) )" );
        expect( body ).toContain( "dot( rdir, waterRefractedToward( n_v, g_moon_light_v ) )" );
        const refr = bodyOf( "vec3 waterRefractedToward(" );
        expect( refr ).toContain( "( dir - dot( flat_norm, dir ) * flat_norm ) / WATER_IOR" );
    } );

    test( "multiple scattering is the semi-infinite column irradiance reflectance from the backscattering coefficient", () => {
        const body = bodyOf( "vec3 columnMultiScatter(" );
        expect( body ).toContain( "WATER_DIFFUSE_REFLECTANCE_F * u_water_sigma_bb" );
        expect( body ).toContain( "max( u_water_sigma_a + u_water_sigma_bb, vec3( 1e-6 ) )" );
        expect( body ).toContain( "h * WATER_DIFFUSE_PATH" );
        // 拡散近似の σs(1-g) は吸収が支配する水では戻る光を 5 倍以上多く見積もる
        expect( body ).not.toContain( "1.0 - u_water_phase_g" );
        expect( body ).not.toContain( "sqrt(" );
    } );

    test( "bottom irradiance attenuates by σa + b_b and caustics apply only to the direct beam", () => {
        const body = bodyOf( "vec4 getWaterColor(" );
        expect( body ).toContain( "T_beam = exp( -sigma_t * path_l_sun )" );
        expect( body ).toContain( "T_irr = exp( -( u_water_sigma_a + u_water_sigma_bb ) * path_l_sun )" );
        expect( body ).toContain( "E_bed += E_direct * T_beam * ( u_water_caustics * ( gain - 1.0 ) )" );
        // 焦点を作る波面は水底の真上。その画素の水面点のヘッシアンではない
        expect( body ).toContain( "waterWaveHessAt( p2_bed, p_ag_bed, f_v_ag, s_v_ag, foam_fp )" );
        expect( body ).toContain( "causticGain( hess_bed, bed_depth )" );
        // 倍率は一次近似。折り目で発散する 1/|det| とそのクランプは持たない
        const gain = bodyOf( "float causticGain(" );
        expect( gain ).toContain( "x = WATER_RAY_C * depth_m * ( hess.x + hess.z )" );
        // 両側とも一次。発散側だけ 1/(1-x) にすると画素平均が 1 を超える
        expect( gain ).toContain( "return max( 1.0 + x, 0.0 );" );
        expect( gain ).not.toContain( "1.0 / ( 1.0 - x )" );
        expect( gain ).not.toContain( "causticJacobian" );
        expect( body ).toContain( "u_water_refraction * T_v * bottom" );
        // 底が見えない画素と波が解像できない画素では波の場を再評価しない
        expect( body ).toContain( "u_water_caustics > 0.0 && bed_visible && wave_resolved" );
        // 縞は直達光にだけ掛ける。天空光を含む底の色全体へ倍率を掛ける形を持たない
        expect( body ).not.toContain( "bottom *= max( 1.0 + u_water_caustics" );
    } );

    test( "there are no appearance knobs outside σa / σs (deep color, saturation depth, log10 absorbance)", () => {
        for ( const gone of [ "u_water_scatter_", "u_water_transparency", "u_water_absorbance_",
                              "beerLambert" ] ) {
            expect( FRAG ).not.toContain( gone );
        }
        expect( readSrc( "WaterMaterial.ts" ) ).not.toContain( "u_water_transparency" );
    } );

    test( "diffuse light mean path is longer than collimated light (Mobley 1994 distribution function)", () => {
        // 1.0 は「拡散光も鉛直に降る」という意味になり、浅い水が明るくなりすぎる。
        expect( WATER_DIFFUSE_PATH ).toBeGreaterThan( 1.1 );
        expect( WATER_DIFFUSE_PATH ).toBeLessThan( 1.4 );
    } );

    test( "refracted slant stays within the critical angle", () => {
        const body = bodyOf( "float waterSlant(" );
        expect( body ).toContain( "float s2 = ( 1.0 - c * c ) / ( WATER_IOR * WATER_IOR );" );
        expect( body ).toContain( "return inversesqrt( max( 1.0 - s2, 1e-4 ) );" );
        // かすめる入射 (c = 0) でも 1/cos(48.8°) で止まる。
        const n = glslDefine( "WATER_IOR" );
        expect( 1.0 / Math.sqrt( 1.0 - 1.0 / ( n * n ) ) ).toBeCloseTo( 1.0 / Math.cos( 48.8 * Math.PI / 180 ), 2 );
    } );

} );


describe( "turbidity determines σa / σs", () => {

    const sigmasAt = t => {
        const painter = new WaterPainter();
        painter.setWaterTurbidity( t );
        const p = painter.getDebugParameters().water_parameter;
        return {
            sa: [ p.water_sigma_a_r, p.water_sigma_a_g, p.water_sigma_a_b ],
            ss: [ p.water_sigma_s_r, p.water_sigma_s_g, p.water_sigma_s_b ],
            bb: [ p.water_sigma_bb_r, p.water_sigma_bb_g, p.water_sigma_bb_b ],
            g:  p.water_phase_g,
        };
    };

    const TURBIDITY = [ 0, 0.05, 0.1, 0.2, 0.4, 0.6, 0.8, 1.0 ];

    test( "σa / σs are positive and single-scattering albedo is below 1 at every turbidity", () => {
        // 見た目の色から σ を逆算する決め方では σa が負になりうる (深水色からだと濁り 1 で緑が負になる)。
        for ( const t of TURBIDITY ) {
            const { sa, ss } = sigmasAt( t );
            for ( let i = 0; i < 3; ++i ) {
                expect( sa[i] ).toBeGreaterThan( 0.0 );
                expect( ss[i] ).toBeGreaterThan( 0.0 );
                expect( ss[i] / ( sa[i] + ss[i] ) ).toBeLessThan( 1.0 );
            }
        }
    } );

    test( "zero turbidity gives the pure water inherent optical properties", () => {
        const { sa, ss } = sigmasAt( 0 );
        const a_w = tripleOf( PAINTER, "PURE_WATER_ABSORPTION" );
        const b_w = tripleOf( PAINTER, "PURE_WATER_SCATTERING" );
        for ( let i = 0; i < 3; ++i ) {
            expect( sa[i] ).toBeCloseTo( a_w[i], 6 );
            expect( ss[i] ).toBeCloseTo( b_w[i], 6 );
        }
        // 純水の吸収は赤が最大・青が最小 (Pope & Fry 1997)
        expect( a_w[0] ).toBeGreaterThan( a_w[1] );
        expect( a_w[1] ).toBeGreaterThan( a_w[2] );
    } );

    test( "backscattering is 1.8% of particle scattering plus half of molecular scattering", () => {
        // 透明度から濁りを解いた式と同じ b_b なので、較正と色が 1 つの量で繋がる。
        const ratio_p = constOf( PAINTER, "PARTICLE_BACKSCATTER_RATIO" );
        const ratio_w = constOf( PAINTER, "PURE_WATER_BACKSCATTER_RATIO" );
        const b_w = tripleOf( PAINTER, "PURE_WATER_SCATTERING" );
        expect( ratio_p ).toBeCloseTo( 0.018, 6 );
        expect( ratio_w ).toBeCloseTo( 0.5, 6 );
        for ( const t of TURBIDITY ) {
            const { ss, bb } = sigmasAt( t );
            for ( let i = 0; i < 3; ++i ) {
                const particle = ss[i] - b_w[i];
                expect( bb[i] ).toBeCloseTo( ratio_w * b_w[i] + ratio_p * particle, 9 );
                expect( bb[i] ).toBeLessThan( ss[i] );
            }
        }
    } );

    test( "higher turbidity increases extinction and monotonically reduces visibility depth", () => {
        let prev = Infinity;
        for ( const t of TURBIDITY ) {
            const { sa, ss } = sigmasAt( t );
            const depth = 2.0 / ( sa[1] + ss[1] );
            expect( depth ).toBeLessThan( prev );
            prev = depth;
        }
    } );

    test( "particle scattering is nearly wavelength-independent (absorption sets the color)", () => {
        const { ss } = sigmasAt( 1.0 );
        expect( Math.abs( ss[2] / ss[0] - 1.0 ) ).toBeLessThan( 0.01 );
    } );

    test( "clear water reflects mostly blue and turbid water mostly green", () => {
        const clear  = sigmasAt( 0.05 );
        const turbid = sigmasAt( 0.7 );
        const Rc = deepReflectance( clear.sa,  clear.bb );
        const Rt = deepReflectance( turbid.sa, turbid.bb );
        expect( Rc[2] ).toBeGreaterThan( Rc[1] );   // 青 > 緑
        expect( Rt[1] ).toBeGreaterThan( Rt[2] );   // 緑 > 青
        expect( Rt[1] ).toBeGreaterThan( Rc[1] );   // 濁るほど緑が増える
    } );

} );
