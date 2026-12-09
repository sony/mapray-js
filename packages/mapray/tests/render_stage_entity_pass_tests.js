// エンティティ描画と、パスの外で WebGL を直接呼び出す描画の順序を確認する。
// WebGL2 のエンコーダはパスを閉じるときにコマンドを実行する。順序を保つため、WebGL を直接呼ぶ前にパスを閉じる。
import RenderStage from "../dist/es/RenderStage";
import GLEnv from "../dist/es/GLEnv";
import Device from "../dist/es/gpu/Device";
import Viewer from "../dist/es/Viewer";
import { withLogger, collectLogs } from "./helpers/logs";
import DrawPass from "../dist/es/DrawPass";
import { PrimitiveDrawSource, RenderableDrawSource } from "../dist/es/DrawSources";
import GeoMath from "../dist/es/GeoMath";
import { B3dStage } from "../dist/es/B3dScene";
import TileRenderer from "../dist/es/3dtiles/TileRenderer";
import RenderState from "../dist/es/gpu/RenderState";
import { BindGroupLayout, UniformBufferFormat, UniformFormat } from "../dist/es/gpu/index";
import StageUniforms from "../dist/es/StageUniforms";
import { attachStageUniforms } from "./helpers/stage_uniforms";


function createStage( backend ) {
    const log = [];
    const viewer = withLogger( Object.create( Viewer.prototype ) );
    const gl = {};
    const glenv = {
        backend,
        context: gl,
        device: {
            canvas_render_pass: {},
            dynamic_buffers: { flush: () => log.push( [ "flush" ] ) },
            beginRenderPass: () => ( { end: () => log.push( [ "end" ] ) } ),
            submit: () => log.push( [ "submit" ] ),
        },
        withLegacyState: body => { log.push( [ "legacy" ] ); body( gl ); return true; },
        webgl2_device: {
            applyStateOutsidePass: ( state, targets ) => log.push( [ "apply", state, targets ] ),
        },
    };
    const stage = Object.assign( Object.create( RenderStage.prototype ), {
        _glenv: glenv,
        _skipped: [],
        _viewer: viewer,
    } );
    stage._entity_pass      = new DrawPass( glenv, stage );
    stage._point_cloud_pass = new DrawPass( glenv, stage );
    // 区間の中で呼ぶ
    const open = () => {
        stage._entity_pass.open();
    };
    return { stage, log, open, logs: collectLogs( viewer ) };
}


test( "withLegacyState closes the open entity pass, then applies the state for the current targets, then runs the body", () => {
    const { stage, log, open } = createStage( Device.Backend.WEBGL2 );
    const targets = { color: [ { width: 32, height: 16 } ] };
    Object.defineProperty( stage, "render_targets", { get: () => targets } );
    const state = new RenderState( { depth_write: true } );
    stage._withEntityPass( { encoded: 0, immediate: 0 }, () => {
        open();
        stage.withLegacyState( () => log.push( [ "body" ] ), state );
    } );
    expect( log.map( ( [ op ] ) => op ) ).toEqual( [ "flush", "end", "submit", "apply", "legacy", "body" ] );
    expect( stage._entity_pass.is_open ).toBe( false );
    const [ , applied, applied_targets ] = log.find( ( [ op ] ) => op === "apply" );
    expect( applied ).toBe( state );
    expect( applied_targets ).toBe( targets );
} );


test( "withLegacyState also closes an open point cloud pass before the raw GL", () => {
    const { stage, log } = createStage( Device.Backend.WEBGL2 );
    const point_cloud_glenv = { ...stage._glenv,
                                device: { ...stage._glenv.device, beginRenderPass: () => ( { end: () => log.push( [ "end_point_cloud" ] ) } ) } };
    stage._point_cloud_pass = new DrawPass( point_cloud_glenv, stage );
    stage._point_cloud_pass.runDeferred( { encoded: 0, immediate: 0 }, () => {
        stage._point_cloud_pass.open();
        stage.withLegacyState( () => {}, new RenderState( {} ) );
    } );
    expect( log.map( ( [ op ] ) => op ) ).toEqual( [ "flush", "end_point_cloud", "submit", "apply", "legacy" ] );
    expect( stage._point_cloud_pass.is_open ).toBe( false );
} );


test( "withLegacyState on WebGPU throws the WebGL2 only error without running the body or recording a skipped target", () => {
    const { stage } = createStage( Device.Backend.WEBGPU );
    stage._glenv = new GLEnv( {}, Device.Backend.WEBGPU );
    let called = false;
    expect( () => stage.withLegacyState( () => { called = true; }, new RenderState( {} ) ) )
        .toThrow( "mapray: glenv.webgl2_device is not available on the WebGPU backend." );
    expect( called ).toBe( false );
    expect( stage.skipped_categories ).toEqual( [] );
} );


test( "the entity pass section closes the pass it opened, also when the body throws", () => {
    const { stage, log, open } = createStage( Device.Backend.WEBGPU );
    const counts = { encoded: 0, immediate: 0 };
    expect( () => stage._withEntityPass( counts, () => { open(); throw new Error( "body" ); } ) ).toThrow( "body" );
    expect( log.map( ( [ op ] ) => op ) ).toEqual( [ "flush", "end", "submit" ] );
    expect( stage._entity_pass.is_open ).toBe( false );
    expect( stage._entity_pass.in_section ).toBe( false );
    expect( stage._entity_pass.counts ).toBeNull();
} );


test( "no pass is opened when the section encodes nothing", () => {
    const { stage, log } = createStage( Device.Backend.WEBGL2 );
    stage._withEntityPass( { encoded: 0, immediate: 0 }, () => {} );
    expect( log ).toEqual( [] );
} );


test( "close the entity pass between two primitives and check the second primitive is encoded into a reopened pass with freshly allocated stage blocks", () => {
    const DRAW  = new UniformBufferFormat( [ new UniformFormat( "u_obj_to_clip", UniformBufferFormat.UniformType.MAT4 ) ] );
    const BLOCK = new UniformBufferFormat( [ new UniformFormat( "u_shared", UniformBufferFormat.UniformType.VEC4 ) ] );
    const layout = new BindGroupLayout( 0, [
        { name: "u_draw", binding: 0, format: DRAW, kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
        { name: "u_shared", binding: 1, format: BLOCK, kind: BindGroupLayout.Kind.UNIFORM_BUFFER },
    ] );
    const option = { bind_group_layouts: [ layout ] };
    StageUniforms.register( BLOCK, () => ( { u_shared: [ 1, 2, 3, 4 ] } ) );

    const log = [];
    const page = {};
    const shared = [];
    let next_offset = 0;
    const glenv = {
        backend: Device.Backend.WEBGL2,
        device: {
            canvas_render_pass: {},
            dynamic_buffers: {
                alloc: byte_size => ( { page, byte_offset: ( next_offset += 256 ) - 256, byte_size, generation: 0,
                                        f32: new Float32Array( byte_size / 4 ), i32: new Int32Array( byte_size / 4 ) } ),
                flush: () => log.push( "flush" ),
            },
            beginRenderPass: () => {
                log.push( "begin" );
                return {
                    setPipeline() {},
                    setBindGroup( index, group ) { if ( index === 0 ) shared.push( group.resources.u_shared ); },
                    end: () => log.push( "end" ),
                };
            },
            submit: () => log.push( "submit" ),
            getPipeline: () => ( {} ),
            createBindGroup: ( group_layout, resources ) => ( { layout: group_layout, resources } ),
        },
    };
    const material = {
        draw_uniforms: DRAW,
        selectDrawMaterial() { return this; },
        updateMaterial() {},
        isDoubleSided: () => false,
        pipelineOption: () => option,
        setParameters() {},
        beginRecording() {},
        endRecording: () => new Map(),
    };
    const primitive = {
        material,
        transform: GeoMath.setIdentity( GeoMath.createMatrix() ),
        mesh: { resolveOption: declared => declared, encode: () => log.push( "draw" ) },
    };
    const stage = Object.assign( Object.create( RenderStage.prototype ), {
        _glenv: glenv,
        _skipped: [],
        _primitive_draw: new PrimitiveDrawSource(),
    } );
    Object.defineProperty( stage, "ldr_output", { value: false } );
    attachStageUniforms( stage );
    stage._entity_pass      = new DrawPass( glenv, stage );
    stage._point_cloud_pass = new DrawPass( glenv, stage );
    const state = new RenderState( {} );
    const counts = { encoded: 0, immediate: 0 };

    stage._withEntityPass( counts, () => {
        stage.encodeOrSkipPrimitive( primitive, state );
        stage._closeEntityPass();
        stage.encodeOrSkipPrimitive( primitive, state );
    } );

    expect( stage.skipped_categories ).toEqual( [] );
    expect( log ).toEqual( [ "begin", "draw", "flush", "end", "submit", "begin", "draw", "flush", "end", "submit" ] );
    expect( counts.encoded ).toBe( 2 );
    expect( shared[0] ).toBeDefined();
    expect( shared[1] ).not.toBe( shared[0] );
} );


test( "on both backends, a primitive whose material has no description is skipped and leaves entity:<material> once", () => {
    class BareMaterial {
        constructor() { this.draw_uniforms = null; }
        selectDrawMaterial() { return this; }
    }
    const material = new BareMaterial();
    const state = new RenderState( {} );
    for ( const backend of [ Device.Backend.WEBGL2, Device.Backend.WEBGPU ] ) {
        const { stage, log } = createStage( backend );
        const counts = { encoded: 0, immediate: 0 };
        stage._withEntityPass( counts, () => {
            for ( let i = 0; i < 2; ++i ) stage.encodeOrSkipPrimitive( { material }, state );
        } );
        expect( { backend, ops: log.map( ( [ op ] ) => op ), skipped: stage.skipped_categories, counts } )
            .toEqual( { backend, ops: [], skipped: [ "entity:BareMaterial" ], counts: { encoded: 0, immediate: 2 } } );
    }
} );


function createEncodingStage( backend ) {
    const { stage, log } = createStage( backend );
    const page = {};
    Object.assign( stage._glenv.device, {
        dynamic_buffers: { alloc: byte_size => ( { page, byte_offset: 0, byte_size } ), flush: () => log.push( [ "flush" ] ) },
        beginRenderPass: () => ( { setPipeline() {}, setBindGroup() {}, end: () => log.push( [ "end" ] ) } ),
        getPipeline: () => ( {} ),
        createBindGroup: ( group_layout, resources ) => ( { layout: group_layout, resources } ),
    } );
    stage._primitive_draw = new PrimitiveDrawSource();
    return { stage, state: new RenderState( {} ), log };
}


test( "the main pass opens no entity pass for a renderable without a description, a renderable with no instance to draw, or a primitive without a description", () => {
    const { stage, state, log } = createEncodingStage( Device.Backend.WEBGL2 );
    const begin = stage._glenv.device.beginRenderPass;
    stage._glenv.device.beginRenderPass = ( ...args ) => { log.push( [ "begin" ] ); return begin( ...args ); };
    stage._renderable_draw = new RenderableDrawSource();
    stage.getRenderTarget = () => RenderStage.RenderTarget.SCENE;
    const option = { bind_group_layouts: [] };
    const material = described => ( {
        draw_uniforms: null,
        selectDrawMaterial() { return this; },
        updateMaterial() {},
        isDoubleSided: () => false,
        pipelineOption: () => described ? option : null,
        isPipelineReady: () => true,
        bindDraw() {},
        beginRecording() {},
        endRecording: () => new Map(),
    } );
    const instance_buffer = {
        vertexBinding: () => ( { buffer: {}, byte_offset: 0 } ),
        resolveOption: declared => declared,
    };
    const renderable = instance_count => ( {
        mirrored: false,
        material: { double_sided: false },
        mesh: { resolveOption: declared => declared, encode() {} },
        instance_buffer,
        instance_count,
        instance_fade_count: 0,
    } );
    const undescribed_primitive = {
        material: { ...material( false ), draw_uniforms: {} },
        transform: GeoMath.setIdentity( GeoMath.createMatrix() ),
        mesh: { resolveOption: declared => declared, encode() {} },
    };
    const counts = { encoded: 0, immediate: 0 };
    const results = [];
    stage._withEntityPass( counts, () => {
        const pass = stage.entity_pass;
        results.push( stage.encodeRenderable( pass, material( false ), renderable( 3 ), state, 0, 3 ) );
        results.push( stage.encodeRenderable( pass, material( true ), renderable( 0 ), state, 0, 0 ) );
        results.push( stage.encodePrimitive( pass, undescribed_primitive.material, undescribed_primitive, state ) );
        results.push( stage._entity_pass.is_open );
        results.push( stage.encodeRenderable( pass, material( true ), renderable( 3 ), state, 0, 3 ) );
    } );
    expect( results ).toEqual( [ false, true, false, false, true ] );
    expect( log.filter( ( [ op ] ) => op === "begin" ).length ).toBe( 1 );
    expect( counts.encoded ).toBe( 1 );
} );


// ディスクリプタがなく、GLSL プログラムで直接描画するマテリアル。
function glslMaterialClass( name ) {
    return { [name]: class { get draw_uniforms() { return null; } selectDrawMaterial() { return this; } } }[name];
}


function primitiveOf( material ) {
    return { material, transform: GeoMath.createMatrix() };
}


test.each( [ Device.Backend.WEBGL2, Device.Backend.WEBGPU ] )( "%s logs one error per GLSL-only material class, however many frames and primitives skip it", backend => {
    const { stage, logs } = createStage( backend );
    const First = glslMaterialClass( "FirstGlslMaterial" );
    const Second = glslMaterialClass( "SecondGlslMaterial" );

    for ( let frame = 0; frame < 3; ++frame ) {
        for ( let i = 0; i < 4; ++i ) stage.encodeOrSkipPrimitive( primitiveOf( new First() ), {} );
    }
    expect( logs ).toHaveLength( 1 );
    expect( logs[0] ).toMatchObject( { level: "error", code: "unsupported_feature", feature: "GLSL material" } );
    expect( logs[0].message ).toContain( "FirstGlslMaterial" );
    expect( logs[0].message ).toContain( "not drawn" );

    stage.encodeOrSkipPrimitive( primitiveOf( new Second() ), {} );
    expect( logs ).toHaveLength( 2 );
    expect( logs[1].message ).toContain( "SecondGlslMaterial" );
    expect( stage.skipped_categories ).toEqual( [ "entity:FirstGlslMaterial", "entity:SecondGlslMaterial" ] );
} );


test( "each Viewer logs a GLSL-only material class once, even when another Viewer has logged it", () => {
    const first = createStage( Device.Backend.WEBGL2 );
    const second = createStage( Device.Backend.WEBGL2 );
    const Shared = glslMaterialClass( "SharedGlslMaterial" );

    for ( let frame = 0; frame < 2; ++frame ) {
        first.stage.encodeOrSkipPrimitive( primitiveOf( new Shared() ), {} );
        second.stage.encodeOrSkipPrimitive( primitiveOf( new Shared() ), {} );
    }
    expect( first.logs ).toHaveLength( 1 );
    expect( second.logs ).toHaveLength( 1 );
} );


test( "a primitive whose material has a description but cannot be encoded outside the entity pass is skipped without a log", () => {
    const { stage, logs } = createStage( Device.Backend.WEBGL2 );
    class DescribedMaterial {
        get draw_uniforms() { return {}; }
        selectDrawMaterial() { return this; }
    }
    stage.encodeOrSkipPrimitive( primitiveOf( new DescribedMaterial() ), new RenderState( {} ) );
    expect( logs ).toEqual( [] );
    expect( stage.skipped_categories ).toEqual( [ "entity:DescribedMaterial" ] );
} );


test( "B3D and 3D Tiles meshes open the entity pass and count as encoded only when their pipeline is ready", () => {
    const { stage, state, log } = createEncodingStage( Device.Backend.WEBGPU );
    const begin = stage._glenv.device.beginRenderPass;
    stage._glenv.device.beginRenderPass = ( ...args ) => { log.push( [ "begin" ] ); return begin( ...args ); };
    const material = () => ( {
        ready: false,
        draw_uniforms: null,
        pipelineOption: () => ( { bind_group_layouts: [] } ),
        isPipelineReady() { return this.ready; },
        setMeshContents() {},
        setParameters() {},
        beginRecording() {},
        endRecording: () => new Map(),
    } );
    const b3d_material  = material();
    const tile_material = material();
    const mesh = { bind_groups: null, resolveOption: declared => declared, encode: () => log.push( [ "draw" ] ) };
    const b3d = Object.assign( Object.create( B3dStage.prototype ), {
        _pstage: stage,
        _mesh_node_list: [ { getTileMesh: () => mesh, isClipped: () => false, getTransform: () => null, getTileTexture: () => null } ],
    } );
    const tiles = Object.assign( Object.create( TileRenderer.prototype ), { _scene: { material_hook: null } } );
    const drawFrame = ( b3d_ready, tile_ready ) => {
        b3d_material.ready  = b3d_ready;
        tile_material.ready = tile_ready;
        stage.num_unready_draws = 0;
        log.length = 0;
        const counts = { encoded: 0, immediate: 0 };
        stage._withEntityPass( counts, () => {
            b3d._encodeMeshNodes( b3d_material, false );
            tiles._emitDraw( stage, tile_material, mesh, state, () => {} );
        } );
        return { counts, unready: stage.num_unready_draws, ops: log.map( ( [ op ] ) => op ) };
    };
    const pass_with = draws => [ "begin", ...Array( draws ).fill( "draw" ), "flush", "end", "submit" ];

    expect( drawFrame( false, false ) ).toEqual( { counts: { encoded: 0, immediate: 0 }, unready: 2, ops: [] } );
    expect( drawFrame( false, true ) ).toEqual( { counts: { encoded: 1, immediate: 0 }, unready: 1, ops: pass_with( 1 ) } );
    expect( drawFrame( true, true ) ).toEqual( { counts: { encoded: 2, immediate: 0 }, unready: 0, ops: pass_with( 2 ) } );
} );


test( "encodeOpaquePrimitives encodes the primitives from near to far with the given state", () => {
    const stage = Object.create( RenderStage.prototype );
    const calls = [];
    stage.encodeOrSkipPrimitive = ( primitive, state ) => calls.push( [ primitive.sort_z, state ] );
    const state = new RenderState( {} );

    stage.encodeOpaquePrimitives( [ { sort_z: -30 }, { sort_z: -2 }, { sort_z: -10 } ], state );

    expect( calls ).toEqual( [ [ -2, state ], [ -10, state ], [ -30, state ] ] );
} );
