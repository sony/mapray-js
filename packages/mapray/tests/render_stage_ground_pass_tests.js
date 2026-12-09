// 地表のパスの開閉。
import RenderStage from "../dist/es/RenderStage";
import DrawPass from "../dist/es/DrawPass";
import { FlakeDrawSource } from "../dist/es/DrawSources";
import BindGroupSlots from "../dist/es/BindGroupSlots";
import Device from "../dist/es/gpu/Device";
import { BindGroupLayout, UniformBufferFormat, UniformFormat } from "../dist/es/gpu/index";


const DRAW = new UniformBufferFormat( [ new UniformFormat( "u_obj_to_clip", UniformBufferFormat.UniformType.MAT4 ) ] );

const OPTION = { bind_group_layouts: [ new BindGroupLayout( 0, [
    { name: "u_draw", binding: 0, format: DRAW, kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true },
] ) ] };


test( "throw inside a ground pass body and check the pass still flushes, ends and submits", () => {
    const log = [];
    const page = {};
    let next_offset = 0;
    const glenv = {
        backend: Device.Backend.WEBGL2,
        device: {
            canvas_render_pass: {},
            dynamic_buffers: {
                alloc: byte_size => ( { page, byte_offset: ( next_offset += 256 ) - 256, byte_size } ),
                flush: () => log.push( "flush" ),
            },
            beginRenderPass: () => {
                log.push( "begin" );
                return { setPipeline() {}, setBindGroup() {}, end: () => log.push( "end" ) };
            },
            submit: () => log.push( "submit" ),
            getPipeline: () => ( {} ),
            createBindGroup: ( layout, resources ) => ( { layout, resources } ),
        },
        webgl2_device: {
            render_state:  { apply: state => log.push( [ "apply", state ] ) },
            sampler_cache: { unbindAll: () => log.push( "unbindSamplers" ) },
        },
    };
    const drawn_states = [];
    const material = {
        draw_uniforms: DRAW,
        pipelineOption: ( pass, state ) => { drawn_states.push( state ); return OPTION; },
        beginRecording() {},
        endRecording: () => new Map(),
        setFlakeParameter: () => true,
        isWireframe: () => false,
        isPipelineReady: () => true,
    };
    const stage = Object.assign( Object.create( RenderStage.prototype ), {
        _glenv: glenv,
        _viewer: { getGroundOpacity: () => 1.0 },
        _flake_draw: new FlakeDrawSource(),
        _flake_material: material,
        _debug_stats: null,
        getRenderTarget: () => RenderStage.RenderTarget.RID,
    } );
    stage._ground_pass = new DrawPass( glenv, stage );
    const mesh = { bind_groups: new BindGroupSlots(), encode: () => log.push( "draw" ) };

    expect( () => stage._withGroundPass( () => {
        stage._encode_flake_base( {}, mesh, false, true );
        throw new Error( "body" );
    } ) ).toThrow( "body" );

    expect( drawn_states.length ).toBe( 1 );
    expect( log ).toEqual( [ "begin", "draw", "flush", "end", "submit" ] );
    expect( stage._ground_pass.is_open ).toBe( false );
} );
