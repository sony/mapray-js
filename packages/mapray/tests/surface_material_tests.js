import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

import { RenderPass, RenderState, TextureFormat } from "../dist/es/gpu/index";
import SurfaceMaterial from "../dist/es/SurfaceMaterial";
import StageUniforms from "../dist/es/StageUniforms";
import { PUNCTUAL_BLOCK } from "../dist/es/AtmosphereUniforms";


function createSurfaceMaterial( options = {} )
{
    const stub = createGLStub();
    const viewer = { glenv: createGLEnvStub( stub ), tile_texture_cache: {} };
    return { stub, material: new SurfaceMaterial( viewer, options ) };
}


test( "SurfaceMaterial.dispose() deletes the textures created by the constructor", () => {
    const { stub, material } = createSurfaceMaterial();
    const created = stub.of( "createTexture" ).map( call => call.result );

    material.dispose();

    const deleted = stub.of( "deleteTexture" ).map( call => call.args[0] );
    expect( created ).toHaveLength( 2 );
    expect( deleted ).toEqual( created );
} );


test( "SurfaceMaterial compiles no GL program of its own, since the pipeline builds the program it draws with", () => {
    const { stub } = createSurfaceMaterial( { atmosphereMaterial: true } );

    expect( stub.of( "shaderSource" ) ).toEqual( [] );
    expect( stub.of( "useProgram" ) ).toEqual( [] );
} );


test( "create two surface materials with the same option and check pipelineOption returns the identical Option object", () => {
    const pass  = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA16F } ],
                                    depth: { format: TextureFormat.Format.DEPTH24_STENCIL8 } } );
    const state = new RenderState( {} );
    const options = { atmosphereMaterial: true };

    const first  = createSurfaceMaterial( options ).material.pipelineOption( pass, state );
    const second = createSurfaceMaterial( { ...options } ).material.pipelineOption( pass, state );
    expect( first ).not.toBeNull();
    expect( second ).toBe( first );

    // バリアントが違うマテリアルと、同じマテリアルの別のレンダーステートは別のディスクリプタ
    const night = createSurfaceMaterial( { nightMaterial: true } ).material.pipelineOption( pass, state );
    expect( night ).not.toBe( first );
    const other_state = createSurfaceMaterial( options ).material.pipelineOption( pass, new RenderState( { depth_write: false } ) );
    expect( other_state ).not.toBe( first );
    expect( other_state.render_state.depth_write ).toBe( false );
} );


/** 地表の描画を記録できるだけの viewer とステージ。ライトグリッドは有効で、地表の受光チャンネルは 5 */
function createPunctualWorld()
{
    const stub = createGLStub();
    const IDENTITY = [ 1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  0, 0, 0, 1 ];
    const tile_texture_cache = {
        getImageZBias:        () => 0,
        getZoomLevelRange:    () => ( { min: 0, max: 20 } ),
        findNearestAncestors: () => [ null, null ],
    };
    const viewer = {
        glenv: createGLEnvStub( stub ),
        tile_texture_cache,
        post_process_pipeline: null,
        canvas_element: { width: 800, height: 600 },
        sun: { sun_direction: [ 0, 0, 1 ] },
        scene: { ground_light_receive_mask: 5 },
        layers: { num_drawing_layers: 0, getDrawingLayer: () => undefined },
        getGroundOpacity: () => 1.0,
    };
    const texture = {};
    viewer.globe = { cache: { SURFACE_MATERIAL_EMPTY_TEXTURE: texture } };
    const grid = {
        enabled: true,
        uniformValues: () => ( { u_punctual_dir_lux: 2 } ),
        ensureTextures: () => {},
        cells_gpu_texture: texture,
        list_gpu_texture: texture,
    };
    const stage = {
        viewer, view_to_gocs: IDENTITY, gocs_to_view: IDENTITY, gocs_to_clip: IDENTITY,
        ldr_output: false, punctual_grid: grid,
    };
    return { viewer, stage };
}


/** 領域を 0 で埋めて作る */
function allocation( format )
{
    const buffer = new ArrayBuffer( format.byte_size );
    return { f32: new Float32Array( buffer ), i32: new Int32Array( buffer ), generation: 0 };
}


test( "two ground flakes of one stage each carry the complement of the ground receive mask in their own u_draw", () => {
    const { viewer, stage } = createPunctualWorld();
    const material = new SurfaceMaterial( viewer, { punctualMaterial: true } );
    const mesh = { mul_flake_to_gocs: ( m, dst ) => dst };
    const rflake = { flake: { z: 3, x: 1, y: 2, mask: null }, lod: 3, lod_00: 3, lod_10: 3, lod_01: 3, lod_11: 3,
                     getRenderObject: () => ( { num_entities: 0 } ) };

    const draws = [ 0, 1 ].map( () => {
        const draw = allocation( material.draw_uniforms );
        material.beginRecording( new Map( [ [ material.draw_uniforms, draw ] ] ) );
        try {
            expect( material.setFlakeParameter( stage, rflake, mesh, 0 ) ).toBe( true );
        }
        finally {
            material.endRecording();
        }
        return draw;
    } );

    const exclude = material.draw_uniforms.require( "u_punctual_light_exclude" );
    expect( draws.map( draw => draw.i32[exclude.byte_offset >> 2] ) ).toEqual( [ ~5, ~5 ] );
    // 受光チャンネルは描画ごとの値なので、ステージごとのブロックには無い
    const stage_formats = StageUniforms.entriesOf( material.pipelineOption( new RenderPass( { color: [ { format: TextureFormat.Format.RGBA16F } ] } ),
                                                                            new RenderState( {} ) ).bind_group_layouts[0] ).map( entry => entry.format );
    expect( stage_formats ).toContain( PUNCTUAL_BLOCK );
    expect( stage_formats.filter( format => format.get( "u_punctual_light_exclude" ) !== undefined ) ).toEqual( [] );
} );
