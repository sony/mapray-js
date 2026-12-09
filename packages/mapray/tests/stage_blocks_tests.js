// ステージで 1 つの値のブロック u_view の値 (StageBlocks.viewValues) を、ステージの入力から手で求めた値と比べる。
//
// マテリアルは u_view のメンバーを書かないので、値を作る式が違うと、そのブロックを読む全部のパイプラインが同じだけずれる。
// 両バックエンドに同じだけ出るので、バックエンドどうしの絵の比較では捕まらない。
import { StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import GeoMath from "../dist/es/GeoMath";
import { VIEW_BLOCK } from "../dist/es/AtmosphereUniforms";
import { SHARED_BLOCK_ENTRIES, viewValues, setPbrDebugMode } from "../dist/es/StageBlocks";
import B3dCubeMaterial from "../dist/es/B3dCubeMaterial";
import B3dCubePipeline from "../dist/es/B3dCubePipeline";
import { attachStageUniforms, createViewStage } from "./helpers/stage_uniforms";


/** 平行移動と回転を持つ view → GOCS (単位行列だと転置や取り違えが見えない) と、その逆 */
function camera()
{
    const view_to_gocs = GeoMath.createMatrix( [ 0, 1, 0, 0,  0, 0, 1, 0,  1, 0, 0, 0,  1000, -2000, 6378137, 1 ] );
    const gocs_to_view = GeoMath.inverse_A( view_to_gocs, GeoMath.createMatrix() );
    const view_to_clip = GeoMath.createMatrix();
    for ( let i = 0; i < 16; ++i ) view_to_clip[i] = ( i % 5 === 0 ) ? 1.25 : 0.01 * i;
    return { view_to_gocs, gocs_to_view, view_to_clip };
}


/** ブロックに詰めた値を、メンバーごとに読む (mat3 は列ごとに vec4 へ詰めた分を戻す) */
function packedOf( block )
{
    const out = {};
    for ( const { name, type, byte_offset, byte_size } of VIEW_BLOCK.uniforms ) {
        const view = /INT|BOOL/.test( type ) ? block.i32 : block.f32;
        const data = Array.from( view.subarray( byte_offset >> 2, ( byte_offset + byte_size ) >> 2 ) );
        out[name] = /MAT3/.test( type ) ? [ 0, 1, 2, 4, 5, 6, 8, 9, 10 ].map( i => data[i] ) : data;
    }
    return out;
}


const f32 = values => Array.from( values, v => Math.fround( v ) );
const sinRadius = degree => Math.sin( 0.5 * degree * Math.PI / 180 );


test( "draw a stage with a tilted camera, a sun, a moon, a distance opacity, an environment map and PBR debug, and check every u_view member", () => {
    const { view_to_gocs, gocs_to_view, view_to_clip } = camera();
    const stage = createViewStage( {
        view_to_gocs, gocs_to_view, _view_to_clip: view_to_clip, _width: 1280, _height: 720,
        viewer: {
            sun:  { sun_direction: GeoMath.createVector3( [ 0.6, 0, 0.8 ] ), angular_diameter_degree: 0.5334 },
            moon: { moon_direction: GeoMath.createVector3( [ 0, -0.8, 0.6 ] ), angular_diameter_degree: 0.5181 },
            atmosphere: { isGroundPhysicalLightingEnabled: () => true },
            scene: { environmentTexture: () => ( { label: "pmrem" } ) },
            getGroundOpacity: () => ( { near_distance: 750, far_distance: 3000, near_opacity: 0.25, far_opacity: 0.75 } ),
        },
    } );
    setPbrDebugMode( 3 );
    try {
        const { tables } = attachStageUniforms( stage );
        const packed = packedOf( tables[0].blockOf( SHARED_BLOCK_ENTRIES.view ) );
        expect( packed ).toEqual( {
            u_view_to_clip:     f32( view_to_clip ),
            u_gocs_to_view:     f32( gocs_to_view ),
            // 視線の向きは view の軸を GOCS へ回す。view の X 軸は GOCS の Y 軸
            u_view_to_gocs_rot: [ 0, 1, 0,  0, 0, 1,  1, 0, 0 ],
            u_gocs_to_view_rot: [ 0, 0, 1,  1, 0, 0,  0, 1, 0 ],
            u_sun_direction:    f32( [ 0.6, 0, 0.8 ] ),
            u_moon_direction:   f32( [ 0, -0.8, 0.6 ] ),
            // カメラの位置は view → GOCS の平行移動
            u_camera_position:  [ 1000, -2000, 6378137 ],
            u_viewport_size:    [ 1280, 720 ],
            u_near_distance:    [ 750 ],
            u_far_distance:     [ 3000 ],
            u_near_opacity:     [ 0.25 ],
            u_far_opacity:      [ 0.75 ],
            // HDR の描画先は露出 8 の逆数
            u_display_to_scene: [ 0.125 ],
            u_sun_sin_radius:   [ Math.fround( sinRadius( 0.5334 ) ) ],
            u_moon_sin_radius:  [ Math.fround( sinRadius( 0.5181 ) ) ],
            u_pbr_debug:        [ 3 ],
            u_physical_lighting_enabled: [ 1 ],
            u_use_envmap:       [ 1 ],
        } );
    }
    finally {
        setPbrDebugMode( 0 );
    }
} );


test( "draw a stage without an atmosphere, an environment map and a distance opacity, and check those members are 0", () => {
    const stage = createViewStage();
    const values = viewValues( stage );
    for ( const name of [ "u_near_distance", "u_far_distance", "u_near_opacity", "u_far_opacity" ] ) {
        expect( values ).not.toHaveProperty( name );
    }
    expect( values.u_physical_lighting_enabled ).toBe( 0 );
    expect( values.u_use_envmap ).toBe( 0 );
    expect( values.u_pbr_debug ).toBe( 0 );
} );


test( "switch ldr_output in the middle of a stage and check u_display_to_scene is 1 in the display color table and the inverse exposure in the other", () => {
    const { stage } = attachStageUniforms( createViewStage() );
    const at = VIEW_BLOCK.require( "u_display_to_scene" ).byte_offset >> 2;
    const hdr = stage.stage_uniforms.blockOf( SHARED_BLOCK_ENTRIES.view );
    stage.ldr_output = true;
    const ldr = stage.stage_uniforms.blockOf( SHARED_BLOCK_ENTRIES.view );
    expect( ldr ).not.toBe( hdr );
    expect( [ hdr.f32[at], ldr.f32[at] ] ).toEqual( [ 0.125, 1 ] );
} );


test( "ask for u_view before the stage registers its frame textures and check it is computed (the sun, moon and stars are recorded first)", () => {
    const { stage } = attachStageUniforms( createViewStage(), { frame_textures_ready: false } );
    expect( () => stage.stage_uniforms.blockOf( SHARED_BLOCK_ENTRIES.view ) ).not.toThrow();
    expect( () => stage.stage_uniforms.blockOf( SHARED_BLOCK_ENTRIES.punctual ) ).toThrow( /before the stage registered its frame textures/ );
} );


test( "the B3D box sends only its own draw values; the display factor comes from u_view", () => {
    // 箱は $debug.render_mode が 1 のときだけ描くので、記録の場面が無い
    const sent = [];
    const material = Object.create( B3dCubeMaterial.prototype );
    material.sendUniforms = ( format, values ) => sent.push( [ format, Object.keys( values ) ] );
    material.setParameters( { _a0cs_to_clip: GeoMath.setIdentity( GeoMath.createMatrix() ), _display_to_scene: 2 },
                            GeoMath.setIdentity( GeoMath.createMatrix() ), [ 1, 0, 0 ] );
    expect( sent ).toEqual( [ [ B3dCubePipeline.DRAW_UNIFORMS, [ "u_obj_to_clip", "u_color" ] ] ] );
    expect( B3dCubePipeline.DRAW_BINDINGS.entries ).toContain( SHARED_BLOCK_ENTRIES.view );
} );
