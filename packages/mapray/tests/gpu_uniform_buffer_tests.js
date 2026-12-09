import { BindGroupLayout, UniformBuffer, UniformBufferFormat, UniformFormat } from "../dist/es/gpu/index";
import { WebGL2Device } from "../dist/es/gpu/webgl2/index";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createWebGPUDeviceStub, withWebGPUGlobals } from "./mocks/glenv-stub.js";

const K = BindGroupLayout.Kind;
const FORMAT = new UniformBufferFormat( [ new UniformFormat( "u_tint", UniformBufferFormat.UniformType.VEC4 ) ] );


function createDevice()
{
    const stub = createGLStub();
    return { stub, device: WebGL2Device.create( { width: 8, height: 4, getContext: () => stub.gl } ) };
}


test( "update writes once for a new version and skips the same version", () => {
    const { stub, device } = createDevice();
    const buffer = new UniformBuffer( device, FORMAT );
    let writes = 0;
    const source = { writeUniforms: ( format, f32 ) => { ++writes; f32[0] = 0.5; } };

    stub.clear();
    buffer.update( 0, source );
    buffer.update( 0, source );
    expect( writes ).toBe( 1 );
    expect( stub.of( "bufferSubData" ).length ).toBe( 1 );

    buffer.update( 1, source );
    expect( writes ).toBe( 2 );
    expect( stub.of( "bufferSubData" ).length ).toBe( 2 );
} );


test( "update hands two views of the same bytes and keeps them across calls", () => {
    const { device } = createDevice();
    const buffer = new UniformBuffer( device, FORMAT );
    const seen = [];
    const source = { writeUniforms: ( format, f32, i32 ) => seen.push( [ f32, i32, format ] ) };
    buffer.update( 0, source );
    buffer.update( 1, source );
    expect( seen[0][2] ).toBe( FORMAT );
    expect( seen[0][0].buffer ).toBe( seen[0][1].buffer );
    expect( seen[0][0].byteLength ).toBe( FORMAT.byte_size );
    expect( seen[1][0] ).toBe( seen[0][0] );
} );


test( "WebGL2: a UniformBuffer in group 1 is bound whole at the group's generated binding point", () => {
    const { stub, device } = createDevice();
    const layout = new BindGroupLayout( 1, [ { name: "u_hook", binding: 0, kind: K.UNIFORM_BUFFER, format: FORMAT } ] );
    const buffer = new UniformBuffer( device, FORMAT );
    const group  = device.createBindGroup( layout, { u_hook: buffer } );

    stub.clear();
    group.bind( {} );
    const calls = stub.of( "bindBufferBase" );
    expect( calls.length ).toBe( 1 );
    // グループ 0 の 8 個と 0 番 (MaprayPunctualLights) の後ろ
    expect( calls[0].args[1] ).toBe( 9 );
    expect( calls[0].args[2] ).toBe( buffer.buffer.handle );
} );


test( "a UniformBuffer with a different format is rejected when the group is created", () => {
    const { device } = createDevice();
    const other  = new UniformBufferFormat( [ new UniformFormat( "u_tint", UniformBufferFormat.UniformType.VEC4 ) ] );
    const layout = new BindGroupLayout( 1, [ { name: "u_hook", binding: 0, kind: K.UNIFORM_BUFFER, format: other } ] );
    expect( () => device.createBindGroup( layout, { u_hook: new UniformBuffer( device, FORMAT ) } ) )
        .toThrow( "has a different format" );
} );


test( "a UniformBuffer is rejected by dynamic offset, whole buffer and unformatted entries", () => {
    const { device } = createDevice();
    const buffer = new UniformBuffer( device, FORMAT );
    const entries = [
        { name: "u_hook", binding: 0, kind: K.UNIFORM_BUFFER, format: FORMAT, has_dynamic_offset: true },
        { name: "MaprayPunctualLights", binding: 0, kind: K.UNIFORM_BUFFER, whole_buffer: true, format: FORMAT },
        { name: "u_hook", binding: 0, kind: K.UNIFORM_BUFFER },
    ];
    for ( const entry of entries ) {
        const layout = new BindGroupLayout( 1, [ entry ] );
        expect( () => device.createBindGroup( layout, { [entry.name]: buffer } ) ).toThrow( "cannot take a UniformBuffer" );
    }
} );


test( "WebGPU: a UniformBuffer with a different format, or for an entry with a dynamic offset, is rejected when the group is created", () => {
    withWebGPUGlobals( () => {
        const device = createWebGPUDeviceStub();
        const buffer = new UniformBuffer( device, FORMAT );
        const other  = new UniformBufferFormat( [ new UniformFormat( "u_tint", UniformBufferFormat.UniformType.VEC4 ) ] );
        const layout = format_or_entry => new BindGroupLayout( 1, [ { name: "u_hook", binding: 0, kind: K.UNIFORM_BUFFER, ...format_or_entry } ] );
        expect( () => device.createBindGroup( layout( { format: other } ), { u_hook: buffer } ) ).toThrow( "has a different format" );
        expect( () => device.createBindGroup( layout( { format: FORMAT, has_dynamic_offset: true } ), { u_hook: buffer } ) )
            .toThrow( "cannot take a UniformBuffer" );
    } );
} );


test( "getBindGroup returns the same group for the same UniformBuffer and another for another buffer", () => {
    const { device } = createDevice();
    const layout = new BindGroupLayout( 1, [ { name: "u_hook", binding: 0, kind: K.UNIFORM_BUFFER, format: FORMAT } ] );
    const a = new UniformBuffer( device, FORMAT );
    const b = new UniformBuffer( device, FORMAT );
    const group = device.getBindGroup( layout, { u_hook: a } );
    a.update( 3, { writeUniforms: ( format, f32 ) => { f32[0] = 1; } } );
    expect( device.getBindGroup( layout, { u_hook: a } ) ).toBe( group );
    expect( device.getBindGroup( layout, { u_hook: b } ) ).not.toBe( group );
} );


test( "an unbound UniformBuffer entry fails with the material name", () => {
    const { device } = createDevice();
    const layout = new BindGroupLayout( 1, [ { name: "u_hook", binding: 0, kind: K.UNIFORM_BUFFER, format: FORMAT } ] );
    expect( () => device.fillBindGroupResources( layout, {}, "HookedMaterial" ) ).toThrow( "HookedMaterial did not bind u_hook" );
} );
