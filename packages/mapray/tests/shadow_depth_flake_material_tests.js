import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

import ShadowDepthFlakeMaterial from "../dist/es/ShadowDepthFlakeMaterial";
import LightShadow from "../dist/es/LightShadow";
import GeoMath from "../dist/es/GeoMath";


/** 地表断片の座標から GOCS への変換は (1, 2, 3) の平行移動 */
const FLAKE_TO_GOCS = [ 1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  1, 2, 3, 1 ];


function createCaster()
{
    const stub = createGLStub( { uniform_names: [ "u_obj_to_clip" ] } );
    const material = new ShadowDepthFlakeMaterial( { glenv: createGLEnvStub( stub ) } );
    const mesh = { mul_flake_to_gocs: ( m, dst ) => GeoMath.mul_AA( m, FLAKE_TO_GOCS, dst ) };
    return { material, mesh };
}


/** 開いているカスケードの光源の行列が `light_view_proj` のステージで 1 描画ぶん記録して、送られた u_obj_to_clip を返す */
function recordObjToClip( material, mesh, light_view_proj )
{
    const format = material.draw_uniforms;
    const buffer = new ArrayBuffer( format.byte_size );
    const draw = { f32: new Float32Array( buffer ), i32: new Int32Array( buffer ), generation: 0 };
    material.beginRecording( new Map( [ [ format, draw ] ] ) );
    try {
        expect( material.setFlakeParameter( { shadow_light_view_proj: light_view_proj }, {}, mesh, 0 ) ).toBe( true );
    }
    finally {
        material.endRecording();
    }
    const offset = format.require( "u_obj_to_clip" ).byte_offset >> 2;
    return Array.from( draw.f32.subarray( offset, offset + 16 ) );
}


test( "setFlakeParameter records the cascade's light view projection times the flake-to-GOCS matrix as u_obj_to_clip", () => {
    const { material, mesh } = createCaster();

    expect( recordObjToClip( material, mesh, [ 2, 0, 0, 0,  0, 2, 0, 0,  0, 0, 2, 0,  0, 0, 0, 1 ] ) )
        .toEqual( [ 2, 0, 0, 0,  0, 2, 0, 0,  0, 0, 2, 0,  2, 4, 6, 1 ] );

    // 次のカスケードの行列に替えると、次の描画から替わる
    expect( recordObjToClip( material, mesh, [ 1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  0, 0, -1, 1 ] ) )
        .toEqual( [ 1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  1, 2, 2, 1 ] );
} );


test( "the caster description for the shadow pass has no color target, reads only the position and keeps the caster state", () => {
    const { material } = createCaster();

    const option = material.pipelineOption( LightShadow.CASTER_PASS, LightShadow.CASTER_STATE );

    expect( option ).not.toBeNull();
    expect( option.pass.color ).toHaveLength( 0 );
    expect( option.render_state ).toBe( LightShadow.CASTER_STATE );
    expect( option.vertex_buffers.flatMap( b => b.attributes.map( a => a.name ) ) ).toEqual( [ "a_position" ] );
    expect( option.shader.fragment_wgsl ).not.toMatch( /@location/ );
    expect( option.shader.vertex_wgsl ).toMatch( /mapray_shadow_caster_clip\( u_draw\.u_obj_to_clip \* a_position \)/ );
} );
