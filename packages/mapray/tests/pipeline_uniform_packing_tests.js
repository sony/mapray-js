// uniform ブロックで vec3 の直後の 4 バイトにスカラーを詰める並びを禁じる (ANGLE (Metal) で描画ごとの書き込みが数倍重くなる)。
// フォーマットは vec3Last を通して vec3 を末尾へ寄せる。
import fs from "fs";
import path from "path";

import { StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import { UniformBufferFormat, UniformFormat } from "../dist/es/gpu/index";
import { SHARED_BLOCK_ENTRIES } from "../dist/es/StageBlocks";

const DIST_DIR = path.join( __dirname, "..", "dist", "es" );

const T = UniformBufferFormat.UniformType;


/** dist/es の下の `*Pipeline.js` (gpu/ の抽象は除く) と大気の uniform の定義 */
function pipelineModules()
{
    const found = [];
    const walk = dir => {
        for ( const entry of fs.readdirSync( dir, { withFileTypes: true } ) ) {
            const full = path.join( dir, entry.name );
            if ( entry.isDirectory() ) {
                if ( path.relative( DIST_DIR, full ) !== "gpu" ) walk( full );
            }
            else if ( entry.name.endsWith( "Pipeline.js" ) || entry.name === "AtmosphereUniforms.js" ) {
                found.push( path.relative( DIST_DIR, full ) );
            }
        }
    };
    walk( DIST_DIR );
    return found.sort();
}


/** モジュールが公開する値 (名前空間の中も 1 階層たどる) から uniform ブロックを集める */
function formatsOf( module_exports )
{
    const found = new Map();
    const visit = ( value, name, depth ) => {
        if ( value instanceof UniformBufferFormat ) {
            found.set( value, name );
        }
        else if ( depth < 2 && value !== null && ( typeof value === "object" || typeof value === "function" ) ) {
            for ( const key of Object.keys( value ) ) visit( value[key], name === "" ? key : `${name}.${key}`, depth + 1 );
        }
    };
    visit( module_exports, "", 0 );
    return found;
}


/** vec3 の直後 (同じ 16 バイトの残り 4 バイト) に置かれたメンバーの名前 */
function scalarsAfterVec3( format )
{
    const packed = [];
    for ( const uniform of format.uniforms ) {
        if ( ( uniform.type !== T.VEC3 && uniform.type !== T.IVEC3 ) || uniform.count > 0 ) continue;
        const next = format.uniforms.find( u => u.byte_offset === uniform.byte_offset + 12 );
        if ( next !== undefined ) packed.push( `${uniform.name} -> ${next.name}` );
    }
    return packed;
}


const MODULES = pipelineModules();

const BLOCKS = MODULES.flatMap( file => {
    const exports = require( path.join( DIST_DIR, file ) );
    return [ ...formatsOf( exports ) ].map( ( [ format, name ] ) => [ `${file} ${name}`, format ] );
} );


describe( "pipeline uniform block packing", () => {

    test( "the pipeline modules are found and publish uniform blocks", () => {
        // 対象を抽出できないと後続の検査が素通りするため、検出結果が空でないことを確認する。
        expect( MODULES ).toContain( "PointCloudPipeline.js" );
        expect( MODULES ).toContain( "SurfacePipeline.js" );
        expect( BLOCKS.length ).toBeGreaterThan( 10 );
        // ステージごとのブロック (u_view を含む) も集める
        const formats = BLOCKS.map( ( [ , format ] ) => format );
        for ( const entry of Object.values( SHARED_BLOCK_ENTRIES ) ) expect( formats ).toContain( entry.format );
    } );

    test.each( BLOCKS )( "%s keeps scalars out of the slot after a vec3", ( name, format ) => {
        expect( scalarsAfterVec3( format ) ).toEqual( [] );
    } );

    test( "a block with a float right after a vec3 is detected", () => {
        const format = new UniformBufferFormat( [
            new UniformFormat( "u_center", T.VEC3 ),
            new UniformFormat( "u_scale",  T.FLOAT ),
        ] );
        expect( scalarsAfterVec3( format ) ).toEqual( [ "u_center -> u_scale" ] );
    } );

} );
