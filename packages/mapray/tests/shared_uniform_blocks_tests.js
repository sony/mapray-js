// 全マテリアルで同じ値になる uniform は、名前ごとに 1 つの並び (AtmosphereUniforms の *_BLOCK) を同じバインドの名前で持つ。
// マテリアルが自分のブロックへコピーすると、同じ値がマテリアルごとに違う並びになり、WGSL の共通部品が読む変数名とも合わなくなる。
import fs from "fs";
import path from "path";

import { StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import { BindGroupLayout } from "../dist/es/gpu/index";
import { ATMOSPHERE_BLOCK, LDR_OUTPUT_BLOCK, PUNCTUAL_BLOCK, SHADOW_BLOCK, SKY_VIEW_BLOCK, SUN_DISC_BLOCK,
         VIEW_BLOCK } from "../dist/es/AtmosphereUniforms";
import { SHARED_BLOCK_ENTRIES } from "../dist/es/StageBlocks";

const DIST_DIR = path.join( __dirname, "..", "dist", "es" );


/** dist/es の下の `*Pipeline.js` (gpu/ の抽象は除く) */
function pipelineModules()
{
    const found = [];
    const walk = dir => {
        for ( const entry of fs.readdirSync( dir, { withFileTypes: true } ) ) {
            const full = path.join( dir, entry.name );
            if ( entry.isDirectory() ) {
                if ( path.relative( DIST_DIR, full ) !== "gpu" ) walk( full );
            }
            else if ( entry.name.endsWith( "Pipeline.js" ) ) {
                found.push( path.relative( DIST_DIR, full ) );
            }
        }
    };
    walk( DIST_DIR );
    return found.sort();
}


/** モジュールが公開する値 (名前空間の中も 1 階層たどる) からバインドグループのレイアウトを集める */
function layoutsOf( module_exports )
{
    const found = new Map();
    const visit = ( value, name, depth ) => {
        if ( value instanceof BindGroupLayout ) {
            found.set( value, name );
        }
        else if ( depth < 2 && value !== null && ( typeof value === "object" || typeof value === "function" ) ) {
            for ( const key of Object.keys( value ) ) visit( value[key], name === "" ? key : `${name}.${key}`, depth + 1 );
        }
    };
    visit( module_exports, "", 0 );
    return found;
}


/** モジュールが取り込む WGSL の部品の中に `common/<chunk>.wgsl` があるか (モジュールの中に書いた WGSL も見る) */
function readsWgslChunk( file, chunk )
{
    const pattern = new RegExp( `common/${chunk}\\.wgsl` );
    const source = fs.readFileSync( path.join( DIST_DIR, file ), "utf8" );
    if ( pattern.test( source ) ) return true;
    return [ ...source.matchAll( /from\s*["'](\.[^"']*\.wgsl\.js)["']/g ) ].some( ( [ , wgsl ] ) =>
        pattern.test( fs.readFileSync( path.join( DIST_DIR, path.dirname( file ), wgsl ), "utf8" ) ) );
}


/** モジュールが取り込む WGSL と GLSL の部品の中に `common/ldr_output` があるか */
function readsLdrOutput( file )
{
    const source = fs.readFileSync( path.join( DIST_DIR, file ), "utf8" );
    return /LdrOutputGlsl\.js/.test( source ) || readsWgslChunk( file, "ldr_output" );
}


const MODULES = pipelineModules();

const ENTRIES = MODULES.flatMap( file => {
    const exports = require( path.join( DIST_DIR, file ) );
    return [ ...layoutsOf( exports ) ].flatMap( ( [ layout, name ] ) =>
        layout.entries.filter( entry => entry.kind === BindGroupLayout.Kind.UNIFORM_BUFFER && entry.format !== undefined )
                      .map( entry => [ `${file} ${name} ${entry.name}`, layout, entry ] ) );
} );


describe( "shared uniform blocks", () => {

    test( "the pipeline modules are found and publish uniform buffer entries", () => {
        // 対象を抽出できないと後続の検査が素通りするため、検出結果が空でないことを確認する。
        expect( MODULES ).toContain( "SkyPipeline.js" );
        expect( MODULES ).toContain( "PointCloudComputePipeline.js" );
        expect( ENTRIES.length ).toBeGreaterThan( 30 );
    } );

    test( "every block holding u_ldr_exposure is LDR_OUTPUT_BLOCK bound as u_ldr in group 0", () => {
        const holders = ENTRIES.filter( ( [ , , entry ] ) => entry.format.get( "u_ldr_exposure" ) !== undefined );
        expect( holders.length ).toBeGreaterThanOrEqual( 12 );
        const wrong = holders.filter( ( [ , layout, entry ] ) =>
            entry.name !== "u_ldr" || entry.format !== LDR_OUTPUT_BLOCK || layout.group !== 0
            || entry.binding !== SHARED_BLOCK_ENTRIES.ldr_output.binding || entry.has_dynamic_offset === true );
        expect( wrong.map( ( [ name ] ) => name ) ).toEqual( [] );
    } );

    test( "no block other than LDR_OUTPUT_BLOCK is bound as u_ldr", () => {
        const wrong = ENTRIES.filter( ( [ , , entry ] ) => entry.name === "u_ldr" && entry.format !== LDR_OUTPUT_BLOCK );
        expect( wrong.map( ( [ name ] ) => name ) ).toEqual( [] );
    } );

    // [ ブロックにしか無いメンバー, ブロック, バインド, そのブロックを読む WGSL の部品 (無ければ null), 持つエントリの下限 ]
    const SHARED = [
        [ "u_sun_dir_gocs",     ATMOSPHERE_BLOCK, SHARED_BLOCK_ENTRIES.atmosphere, "atmosphere_ground",  8 ],
        [ "u_shadowDebug",      SHADOW_BLOCK,     SHARED_BLOCK_ENTRIES.shadow,     null,                 3 ],
        [ "u_punctual_dir_lux", PUNCTUAL_BLOCK,   SHARED_BLOCK_ENTRIES.punctual,   null,                 3 ],
        [ "u_sky_view_zenith",  SKY_VIEW_BLOCK,   SHARED_BLOCK_ENTRIES.sky_view,   null,                 2 ],
        [ "u_camera_height_km", SUN_DISC_BLOCK,   SHARED_BLOCK_ENTRIES.sun_disc,   "disc_transmittance", 2 ],
        [ "u_pbr_debug",        VIEW_BLOCK,       SHARED_BLOCK_ENTRIES.view,       null,                 18 ],
    ];

    test( "no pipeline binds a uniform buffer named u_atmo", () => {
        // 共有の値は部品ごとの名前でバインドする。u_atmo はマテリアルごとに違う中身を同じ名前で持っていた
        expect( ENTRIES.filter( ( [ , , entry ] ) => entry.name === "u_atmo" ).map( ( [ name ] ) => name ) ).toEqual( [] );
    } );

    test( "no WGSL in the build reads u_atmo", () => {
        // マテリアルが文字列で持つ WGSL の断片 (点群・heightmap) と共通部品も見る
        const readers = [];
        const walk = dir => {
            for ( const entry of fs.readdirSync( dir, { withFileTypes: true } ) ) {
                const full = path.join( dir, entry.name );
                if ( entry.isDirectory() ) walk( full );
                else if ( entry.name.endsWith( ".js" ) && /\bu_atmo\./.test( fs.readFileSync( full, "utf8" ) ) ) {
                    readers.push( path.relative( DIST_DIR, full ) );
                }
            }
        };
        walk( DIST_DIR );
        expect( readers ).toEqual( [] );
    } );

    test.each( SHARED )( "every block holding %s is the shared block bound in group 0", ( member, format, shared, chunk, at_least ) => {
        const holders = ENTRIES.filter( ( [ , , entry ] ) => entry.format.get( member ) !== undefined );
        expect( holders.length ).toBeGreaterThanOrEqual( at_least );
        const wrong = holders.filter( ( [ , layout, entry ] ) =>
            entry.name !== shared.name || entry.format !== format || layout.group !== 0
            || entry.binding !== shared.binding || entry.has_dynamic_offset === true );
        expect( wrong.map( ( [ name ] ) => name ) ).toEqual( [] );
    } );

    test.each( SHARED )( "no block other than the one holding %s is bound under its name", ( member, format, shared ) => {
        const wrong = ENTRIES.filter( ( [ , , entry ] ) => entry.name === shared.name && entry.format !== format );
        expect( wrong.map( ( [ name ] ) => name ) ).toEqual( [] );
    } );

    test.each( SHARED.filter( row => row[3] !== null ) )( "every pipeline module whose WGSL includes the chunk reading %s declares its block", ( member, format, shared, chunk ) => {
        const readers = MODULES.filter( file => readsWgslChunk( file, chunk ) );
        expect( readers.length ).toBeGreaterThan( 0 );
        const declared = new Set( ENTRIES.filter( ( [ , , entry ] ) => entry.name === shared.name ).map( ( [ name ] ) => name.split( " " )[0] ) );
        expect( readers.filter( file => !declared.has( file ) ) ).toEqual( [] );
    } );

    test( "the receive mask of a draw is in no shared block", () => {
        // 受光チャンネルはメッシュごとに違いうるので、全受光マテリアルで描画ごとの `u_draw` に置く
        const holders = ENTRIES.filter( ( [ , , entry ] ) => entry.format.get( "u_punctual_light_exclude" ) !== undefined );
        expect( holders.length ).toBeGreaterThanOrEqual( 3 );
        expect( holders.filter( ( [ , , entry ] ) => entry.name !== "u_draw" ).map( ( [ name ] ) => name ) ).toEqual( [] );
    } );

    test( "the disc pipelines read the LUT flag and the radii from u_sun_disc, the camera from u_view, and bind no u_atmosphere", () => {
        // GLSL では無名ブロックのメンバーがグローバルの名前になる。半径の名前が重なるので、両方を持つパイプラインはリンクできない
        for ( const name of [ "u_atmosphere_lut_ready", "u_bottom_radius_km", "u_top_radius_km", "u_camera_height_km" ] ) {
            expect( SUN_DISC_BLOCK.get( name ) ).not.toBeUndefined();
        }
        expect( SUN_DISC_BLOCK.get( "u_camera_position" ) ).toBeUndefined();
        const layouts = new Map();
        for ( const [ name, layout, entry ] of ENTRIES ) {
            const key = `${name.split( " " ).slice( 0, 2 ).join( " " )}`;
            if ( !layouts.has( key ) ) layouts.set( key, new Set() );
            layouts.get( key ).add( entry.name );
        }
        const disc = [ ...layouts ].filter( ( [ , names ] ) => names.has( SHARED_BLOCK_ENTRIES.sun_disc.name ) );
        expect( disc.length ).toBeGreaterThanOrEqual( 2 );
        expect( disc.filter( ( [ , names ] ) => names.has( SHARED_BLOCK_ENTRIES.atmosphere.name ) ).map( ( [ key ] ) => key ) ).toEqual( [] );
        expect( disc.filter( ( [ , names ] ) => !names.has( SHARED_BLOCK_ENTRIES.view.name ) ).map( ( [ key ] ) => key ) ).toEqual( [] );
    } );

    test( "the inverse exposure is only in LDR_OUTPUT_BLOCK", () => {
        // 星・雲・大気のブロックを持つマテリアルが同じ値を読む。ほかのブロックに同じ名前を置くと 2 か所で書くことになる
        const holders = ENTRIES.filter( ( [ , , entry ] ) => entry.format.get( "u_inv_ldr_exposure" ) !== undefined );
        expect( holders.length ).toBeGreaterThanOrEqual( 12 );
        expect( holders.filter( ( [ , , entry ] ) => entry.format !== LDR_OUTPUT_BLOCK ).map( ( [ name ] ) => name ) ).toEqual( [] );
    } );

    test( "every pipeline module that includes ldr_output declares u_ldr", () => {
        const readers = MODULES.filter( readsLdrOutput );
        expect( readers ).toContain( "SkyPipeline.js" );
        const declared = new Set( ENTRIES.filter( ( [ , , entry ] ) => entry.name === "u_ldr" ).map( ( [ name ] ) => name.split( " " )[0] ) );
        expect( readers.filter( file => !declared.has( file ) ) ).toEqual( [] );
    } );

} );
