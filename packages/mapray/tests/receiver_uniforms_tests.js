import { csmShadow, punctual } from "../dist/es/AtmosphereUniforms";
import { UniformBufferFormat } from "../dist/es/gpu/index";
import csm_shadow_glsl from "../dist/es/shader/common/csm_shadow.glsl";
import punctual_glsl from "../dist/es/shader/common/punctual.glsl";
import surface_fs_code from "../dist/es/shader/surface.frag";
import model_fs_code from "../dist/es/shader/model.frag";
import b3d_fs_code from "../dist/es/shader/b3d_basic.frag";
import tiles3d_fs_code from "../dist/es/shader/tiles3d_basic.frag";

const T = UniformBufferFormat.UniformType;

// ディスクリプタの経路では、受光するマテリアルがこの並びを自分のブロックへ取り込む。GLSL の uniform を 1 つでも落とすと、
// その uniform はディスクリプタの経路で 0 のまま読まれる。期待値は GLSL の宣言そのもの


/** GLSL の型から並びの型 */
const TYPE = { float: T.FLOAT, int: T.INT, bool: T.BOOL, vec3: T.VEC3, vec4: T.VEC4, mat3: T.MAT3, mat4: T.MAT4 };


/** uniform ブロックの外にある、テクスチャ以外の uniform の宣言 (名前 → [型, 配列の要素数]) */
function looseUniforms( source )
{
    const outside = source.replace( /uniform\s+\w+\s*\{[\s\S]*?\};/g, "" );
    const out = new Map();
    for ( const m of outside.matchAll( /^\s*uniform\s+(?:highp\s+|mediump\s+|lowp\s+)?(\w+)\s+(\w+)\s*(?:\[\s*(\w+)\s*\])?\s*;/gm ) ) {
        const [ , type, name, count ] = m;
        if ( /sampler/.test( type ) ) continue;
        out.set( name, [ type, count ] );
    }
    return out;
}


test( "csmShadow carries every non-texture uniform that csm_shadow.glsl declares, with the GLSL type", () => {
    const glsl = looseUniforms( csm_shadow_glsl );
    const formats = new Map( csmShadow().map( u => [ u.name, u ] ) );
    expect( [ ...glsl.keys() ].filter( name => !formats.has( name ) ) ).toEqual( [] );
    for ( const [ name, [ type, count ] ] of glsl ) {
        const u = formats.get( name );
        expect( [ name, u.type ] ).toEqual( [ name, TYPE[type] ] );
        // 配列の要素数は CSM_CASCADE_COUNT (csm_shadow.glsl は MAPRAY_CSM_CASCADE_COUNT と同じ 4)
        expect( [ name, u.count ] ).toEqual( [ name, count === undefined ? 0 : 4 ] );
    }
} );


test.each( [
    [ "surface.frag", surface_fs_code ],
    [ "model.frag", model_fs_code ],
    [ "b3d_basic.frag", b3d_fs_code ],
    [ "tiles3d_basic.frag", tiles3d_fs_code ],
] )( "csmShadow carries u_shadow_enabled as the bool that %s declares", ( _name, source ) => {
    expect( looseUniforms( source ).get( "u_shadow_enabled" ) ).toEqual( [ "bool", undefined ] );
    expect( csmShadow().find( u => u.name === "u_shadow_enabled" ).type ).toBe( T.BOOL );
} );


test( "csmShadow has nothing csm_shadow.glsl and the receivers do not declare", () => {
    const glsl = looseUniforms( csm_shadow_glsl );
    expect( csmShadow().map( u => u.name ).filter( name => !glsl.has( name ) ) ).toEqual( [ "u_shadow_enabled" ] );
} );


test( "punctual carries exactly the non-texture uniforms outside the light block of punctual.glsl", () => {
    const glsl = looseUniforms( punctual_glsl );
    expect( new Set( punctual().map( u => u.name ) ) ).toEqual( new Set( glsl.keys() ) );
    for ( const u of punctual() ) {
        expect( [ u.name, u.type ] ).toEqual( [ u.name, TYPE[glsl.get( u.name )[0]] ] );
    }
} );


test( "the formats build a uniform block, each call with its own placement", () => {
    const a = new UniformBufferFormat( [ ...csmShadow(), ...punctual() ] );
    const b = new UniformBufferFormat( [ ...csmShadow(), ...punctual() ] );
    expect( a.byte_size ).toBe( b.byte_size );
    expect( a.get( "u_viewToShadow" ) ).not.toBe( b.get( "u_viewToShadow" ) );
} );
