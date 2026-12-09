// 描画パス 1 本の開閉 (DrawPass) の順序を固定する。
import DrawPass from "../dist/es/DrawPass";
import DrawRecorder from "../dist/es/DrawRecorder";
import StageUniforms from "../dist/es/StageUniforms";
import { attachStageUniforms } from "./helpers/stage_uniforms";
import Device from "../dist/es/gpu/Device";
import { BindGroupLayout, UniformBufferFormat, UniformFormat } from "../dist/es/gpu/index";


function createGLEnv( backend )
{
    const log = [];
    const glenv = {
        log,
        backend,
        device: {
            dynamic_buffers: { flush: () => log.push( "flush" ) },
            beginRenderPass: () => {
                log.push( "begin" );
                return { end: () => log.push( "end" ) };
            },
            submit: () => log.push( "submit" ),
        },
        webgl2_device: {
            render_state:  { apply: state => log.push( [ "apply", state ] ) },
            sampler_cache: { unbindAll: () => log.push( "unbindSamplers" ) },
        },
    };
    return glenv;
}


test( "on both backends, run a pass whose body throws and check it flushes, ends and submits", () => {
    for ( const backend of [ Device.Backend.WEBGL2, Device.Backend.WEBGPU ] ) {
        const glenv = createGLEnv( backend );
        const pass = new DrawPass( glenv );

        expect( () => pass.run( {}, {}, () => { throw new Error( "body" ); } ) ).toThrow( "body" );

        expect( { backend, log: glenv.log } ).toEqual( { backend, log: [ "begin", "flush", "end", "submit" ] } );
        expect( pass.is_open ).toBe( false );
    }
} );


/** 描画命令を `log` に記録する。`drawable` が偽の場合は記録しない。 */
function stubRecorder( log, drawable = () => true )
{
    return {
        encode: ( encoder, material ) => {
            const ok = drawable();
            log.push( [ "encode", encoder.name, material.name, ok ] );
            return ok;
        },
        reset: () => {},
    };
}


/** パスを開くたびに名前の違うエンコーダを返す */
function namedEncoders( glenv )
{
    let opened = 0;
    glenv.device.beginRenderPass = ( pass, targets ) => {
        const name = `encoder${++opened}`;
        glenv.log.push( [ "begin", pass, targets ] );
        return { name, end: () => glenv.log.push( "end" ) };
    };
}


const readyMaterial = name => ( { name, isPipelineReady: () => true, draw_uniforms: null } );


test( "runDeferred opens the pass at the first draw with the owner's target, reopens it after close and counts the draws", () => {
    const glenv = createGLEnv( Device.Backend.WEBGPU );
    namedEncoders( glenv );
    const owner = { render_pass: "pass1", render_targets: "targets1", num_unready_draws: 0 };
    const pass = new DrawPass( glenv, owner );
    pass.recorder = stubRecorder( glenv.log );
    const counts = { encoded: 0 };

    pass.runDeferred( counts, () => {
        expect( glenv.log ).toEqual( [] );
        expect( pass.encode( readyMaterial( "a" ), {}, {} ) ).toBe( true );
        expect( pass.encode( readyMaterial( "b" ), {}, {} ) ).toBe( true );
        pass.close();
        owner.render_targets = "targets2";
        expect( pass.encode( readyMaterial( "c" ), {}, {} ) ).toBe( true );
        expect( pass.counts ).toBe( counts );
    } );

    expect( glenv.log ).toEqual( [
        [ "begin", "pass1", "targets1" ], [ "encode", "encoder1", "a", true ], [ "encode", "encoder1", "b", true ],
        "flush", "end", "submit",
        [ "begin", "pass1", "targets2" ], [ "encode", "encoder2", "c", true ],
        "flush", "end", "submit",
    ] );
    expect( counts.encoded ).toBe( 3 );
    expect( pass.in_section ).toBe( false );
    expect( pass.counts ).toBeNull();
} );


test( "a draw the recorder does not encode is not counted", () => {
    const glenv = createGLEnv( Device.Backend.WEBGPU );
    namedEncoders( glenv );
    const pass = new DrawPass( glenv, { render_pass: "pass", render_targets: "targets", num_unready_draws: 0 } );
    pass.recorder = stubRecorder( glenv.log, () => false );
    const counts = { encoded: 0 };

    pass.runDeferred( counts, () => {
        expect( pass.encode( readyMaterial( "a" ), {}, {} ) ).toBe( false );
    } );

    expect( counts.encoded ).toBe( 0 );
} );


test( "a draw whose pipeline is not ready is counted on the owner, and the pass is not opened for it", () => {
    const glenv = createGLEnv( Device.Backend.WEBGPU );
    namedEncoders( glenv );
    const owner = { render_pass: "pass", render_targets: "targets", num_unready_draws: 0 };
    const pass = new DrawPass( glenv, owner );
    pass.recorder = stubRecorder( glenv.log );
    const counts = { encoded: 0 };
    const hooks = [];
    const unready = { name: "unready", isPipelineReady: ( _option, hook ) => { hooks.push( hook ); return false; } };
    const hook = {};

    pass.runDeferred( counts, () => {
        expect( pass.encode( unready, {}, {}, hook ) ).toBe( false );
        expect( pass.encode( unready, {}, {} ) ).toBe( false );
        // null は確かめない
        expect( pass.encode( unready, {}, {}, null ) ).toBe( true );
    } );

    expect( hooks ).toEqual( [ hook, undefined ] );
    expect( owner.num_unready_draws ).toBe( 2 );
    expect( counts.encoded ).toBe( 1 );
    expect( glenv.log ).toEqual( [ [ "begin", "pass", "targets" ], [ "encode", "encoder1", "unready", true ], "flush", "end", "submit" ] );
} );


test( "encode outside a section throws", () => {
    const glenv = createGLEnv( Device.Backend.WEBGPU );
    const pass = new DrawPass( glenv, { render_pass: "pass", render_targets: "targets", num_unready_draws: 0 } );
    expect( () => pass.encode( readyMaterial( "a" ), {}, {} ) ).toThrow( /not open/ );
} );


test( "the descriptor target is the fixed pass, else the owner's target when drawing, else the pass opened by run", () => {
    const glenv = createGLEnv( Device.Backend.WEBGPU );
    const owner = { render_pass: "owner1", render_targets: {}, num_unready_draws: 0 };

    expect( new DrawPass( glenv, owner, "caster" ).render_pass ).toBe( "caster" );

    const following = new DrawPass( glenv, owner );
    following.run( "opened", {}, () => {
        owner.render_pass = "owner2";
        expect( following.render_pass ).toBe( "owner2" );
    } );

    const own = new DrawPass( glenv );
    expect( () => own.render_pass ).toThrow( /not open/ );
    own.run( "opened", {}, () => expect( own.render_pass ).toBe( "opened" ) );
    expect( () => own.render_pass ).toThrow( /not open/ );
} );


test( "run counts the draws of its section", () => {
    const glenv = createGLEnv( Device.Backend.WEBGPU );
    namedEncoders( glenv );
    const pass = new DrawPass( glenv, { render_pass: "pass", render_targets: "targets", num_unready_draws: 0 } );
    pass.recorder = stubRecorder( glenv.log );
    const counts = { encoded: 0 };

    pass.run( "pass", "targets", () => pass.encode( readyMaterial( "a" ), {}, {} ), counts );
    pass.run( "pass", "targets", () => pass.encode( readyMaterial( "b" ), {}, {} ) );

    expect( counts.encoded ).toBe( 1 );
    expect( glenv.log ).toEqual( [
        [ "begin", "pass", "targets" ], [ "encode", "encoder1", "a", true ], "flush", "end", "submit",
        [ "begin", "pass", "targets" ], [ "encode", "encoder2", "b", true ], "flush", "end", "submit",
    ] );
} );


test( "encodeMesh throws for a material without a pipeline description", () => {
    const glenv = createGLEnv( Device.Backend.WEBGPU );
    const pass = new DrawPass( glenv, null, "pass" );
    class Plain { pipelineOption() { return null; } }
    expect( () => pass.encodeMesh( new Plain(), { resolveOption: o => o }, {}, () => {} ) ).toThrow( "mapray: Plain has no pipeline description" );
} );


test( "run refuses to open a pass that is already open", () => {
    const glenv = createGLEnv( Device.Backend.WEBGPU );
    const pass = new DrawPass( glenv, { render_pass: {}, render_targets: {}, num_unready_draws: 0 } );
    pass.runDeferred( { encoded: 0 }, () => {
        pass.open();
        expect( () => pass.run( {}, {}, () => {} ) ).toThrow( /already open/ );
        expect( () => pass.runDeferred( { encoded: 0 }, () => {} ) ).toThrow( /already open/ );
    } );
} );


test( "runCompute ends the compute pass when the body throws and leaves flush and submit to the render pass", () => {
    const glenv = createGLEnv( Device.Backend.WEBGPU );
    glenv.device.beginComputePass = label => {
        glenv.log.push( [ "beginCompute", label ] );
        return { end: () => glenv.log.push( "endCompute" ) };
    };
    const pass = new DrawPass( glenv );

    expect( () => pass.runCompute( "depth", () => { throw new Error( "body" ); } ) ).toThrow( "body" );
    pass.run( {}, {}, () => {} );

    expect( glenv.log ).toEqual( [ [ "beginCompute", "depth" ], "endCompute", "begin", "flush", "end", "submit" ] );
    pass.run( {}, {}, () => {
        expect( () => pass.runCompute( "color", () => {} ) ).toThrow( /render pass is open/ );
    } );
} );


test( "close a pass without an owner, record before the next pass opens, and check the stage block of the given table is allocated again", () => {
    const glenv = createGLEnv( Device.Backend.WEBGPU );
    let next_offset = 0;
    glenv.device.dynamic_buffers.alloc = byte_size => ( { page: glenv, byte_offset: ( next_offset += 256 ) - 256, byte_size,
                                                          f32: new Float32Array( byte_size / 4 ), i32: new Int32Array( byte_size / 4 ) } );
    glenv.device.createBindGroup = ( layout, resources ) => ( { layout, resources } );
    glenv.device.getPipeline = option => ( { option } );
    const DRAW  = new UniformBufferFormat( [ new UniformFormat( "u_obj_to_clip", UniformBufferFormat.UniformType.MAT4 ) ] );
    const BLOCK = new UniformBufferFormat( [ new UniformFormat( "u_shared", UniformBufferFormat.UniformType.VEC4 ) ] );
    const layout = new BindGroupLayout( 0, [
        { name: "u_draw", binding: 0, format: DRAW, kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
        { name: "u_shared", binding: 1, format: BLOCK, kind: BindGroupLayout.Kind.UNIFORM_BUFFER },
    ] );
    StageUniforms.register( BLOCK, () => ( { u_shared: [ 1, 2, 3, 4 ] } ) );
    const received = [];
    const material = {
        beginRecording() {},
        endRecording: () => new Map(),
    };
    const source = { bind_groups: null, record: () => true, emit: () => {} };
    const encoder = { setPipeline() {}, setBindGroup( index, group ) { if ( index === 0 ) received.push( group.resources.u_shared ); },
                      end: () => glenv.log.push( "end" ) };
    glenv.device.beginRenderPass = () => { glenv.log.push( "begin" ); return encoder; };
    const pass = new DrawPass( glenv );
    // 持ち主の無いパスは、記録の前に値の表を渡す (点群の compute と同じ)
    pass.setStageUniforms( attachStageUniforms( {} ).stage.stage_uniforms );
    const recorded = DrawRecorder.createRecorded();

    pass.run( {}, {}, enc => {
        pass.recorder.encode( enc, material, { bind_group_layouts: [ layout ] }, DRAW, source );
        pass.recorder.encode( enc, material, { bind_group_layouts: [ layout ] }, DRAW, source );
    } );
    pass.recorder.record( material, [ layout ], DRAW, source, recorded );
    pass.run( {}, {}, enc => pass.recorder.emit( enc, { bind_group_layouts: [ layout ] }, recorded, source ) );

    expect( received[1] ).toBe( received[0] );
    expect( received[2] ).not.toBe( received[0] );
    expect( recorded.groups[0].resources.u_shared ).toBe( received[2] );
    // 値は int のビューでコピーする
    expect( Array.from( new Float32Array( received[2].i32.buffer, 0, 4 ) ) ).toEqual( [ 1, 2, 3, 4 ] );
    expect( glenv.log ).toEqual( [ "begin", "flush", "end", "submit", "begin", "flush", "end", "submit" ] );
} );


test( "a pass that only runs compute passes records the same table again after each compute pass and allocates its stage block again", () => {
    const glenv = createGLEnv( Device.Backend.WEBGPU );
    glenv.device.beginComputePass = () => ( { end: () => glenv.log.push( "endCompute" ) } );
    let next_offset = 0;
    glenv.device.dynamic_buffers.alloc = byte_size => ( { page: glenv, byte_offset: ( next_offset += 256 ) - 256, byte_size,
                                                          f32: new Float32Array( byte_size / 4 ), i32: new Int32Array( byte_size / 4 ) } );
    glenv.device.createBindGroup = ( layout, resources ) => ( { layout, resources } );
    const DRAW  = new UniformBufferFormat( [ new UniformFormat( "u_value", UniformBufferFormat.UniformType.VEC4 ) ] );
    const BLOCK = new UniformBufferFormat( [ new UniformFormat( "u_compute_shared", UniformBufferFormat.UniformType.VEC4 ) ] );
    const layout = new BindGroupLayout( 0, [
        { name: "u_draw", binding: 0, format: DRAW, kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
        { name: "u_compute_shared", binding: 1, format: BLOCK, kind: BindGroupLayout.Kind.UNIFORM_BUFFER },
    ] );
    StageUniforms.register( BLOCK, () => ( { u_compute_shared: [ 1, 2, 3, 4 ] } ) );
    const pass = new DrawPass( glenv );
    pass.setStageUniforms( attachStageUniforms( {} ).stage.stage_uniforms );
    const source = { draw_format: DRAW, draw_values: { u_value: [ 0, 0, 0, 0 ] }, resources: {} };
    const blocks = [];
    for ( let frame = 0; frame < 2; ++frame ) {
        const recorded = DrawRecorder.createRecorded();
        pass.recorder.recordDirect( [ layout ], source, recorded );
        pass.recorder.recordDirect( [ layout ], source, recorded );
        blocks.push( recorded.groups[0].resources.u_compute_shared );
        pass.runCompute( "compute", () => {} );
    }

    expect( blocks[1] ).not.toBe( blocks[0] );
    expect( glenv.log ).toEqual( [ "endCompute", "endCompute" ] );
} );
