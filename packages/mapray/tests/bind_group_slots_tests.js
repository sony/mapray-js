import BindGroupSlots from "../dist/es/BindGroupSlots";
import { GpuBuffer, TextureFormat, UniformBuffer, UniformBufferFormat, UniformFormat } from "../dist/es/gpu/index";
import { WebGL2Device } from "../dist/es/gpu/webgl2/index";
import { createGLStub } from "./mocks/webgl2-stub.cjs";


const FORMAT = new UniformBufferFormat( [ new UniformFormat( "u_tint", UniformBufferFormat.UniformType.VEC4 ) ] );


/** The slots only compare identities, so materials, layouts and groups can be opaque objects. */
function createFixture()
{
    const stub = createGLStub();
    const device = WebGL2Device.create( { width: 8, height: 4, getContext: () => stub.gl } );
    return {
        device,
        slots:    new BindGroupSlots(),
        material: { name: "material" },
        layout:   { name: "layout" },
        group:    { name: "group" },
    };
}


test( "find before any keep and check null is returned", () => {
    const { slots, material, layout } = createFixture();
    expect( slots.find( material, layout, [] ) ).toBeNull();
} );


test( "find with the same resource objects and check the kept group is reused", () => {
    const { device, slots, material, layout, group } = createFixture();
    const buffer = device.createBuffer( 16, GpuBuffer.Usage.UNIFORM );
    const texture = device.createTexture( { width: 4, height: 4, format: TextureFormat.Format.RGBA8 } );
    slots.keep( material, layout, [ buffer, texture ], group );
    expect( slots.find( material, layout, [ buffer, texture ] ) ).toBe( group );
} );


test( "find with a different resource object at one position and check null is returned", () => {
    const { device, slots, material, layout, group } = createFixture();
    const buffer = device.createBuffer( 16, GpuBuffer.Usage.UNIFORM );
    const other = device.createBuffer( 16, GpuBuffer.Usage.UNIFORM );
    slots.keep( material, layout, [ buffer ], group );
    expect( slots.find( material, layout, [ other ] ) ).toBeNull();
} );


test( "find with a different number of resources and check null is returned", () => {
    const { device, slots, material, layout, group } = createFixture();
    const buffer = device.createBuffer( 16, GpuBuffer.Usage.UNIFORM );
    slots.keep( material, layout, [ buffer ], group );
    expect( slots.find( material, layout, [ buffer, buffer ] ) ).toBeNull();
    expect( slots.find( material, layout, [] ) ).toBeNull();
} );


test( "find a group kept for another material or layout and check null is returned", () => {
    const { device, slots, material, layout, group } = createFixture();
    const buffer = device.createBuffer( 16, GpuBuffer.Usage.UNIFORM );
    slots.keep( material, layout, [ buffer ], group );
    expect( slots.find( { name: "other material" }, layout, [ buffer ] ) ).toBeNull();
    expect( slots.find( material, { name: "other layout" }, [ buffer ] ) ).toBeNull();
} );


test( "find with null resources and check unfilled positions match without a destroyed check", () => {
    const { device, slots, material, layout, group } = createFixture();
    const buffer = device.createBuffer( 16, GpuBuffer.Usage.UNIFORM );
    slots.keep( material, layout, [ null, buffer ], group );
    expect( slots.find( material, layout, [ null, buffer ] ) ).toBe( group );
    expect( slots.find( material, layout, [ buffer, null ] ) ).toBeNull();
} );


test( "keep a new resource set and check only the latest one is found", () => {
    const { device, slots, material, layout, group } = createFixture();
    const old_buffer = device.createBuffer( 16, GpuBuffer.Usage.UNIFORM );
    const new_buffer = device.createBuffer( 16, GpuBuffer.Usage.UNIFORM );
    const new_group = { name: "new group" };
    slots.keep( material, layout, [ old_buffer ], group );
    slots.keep( material, layout, [ new_buffer ], new_group );
    expect( slots.find( material, layout, [ old_buffer ] ) ).toBeNull();
    expect( slots.find( material, layout, [ new_buffer ] ) ).toBe( new_group );
} );


test( "keep an array, modify it afterwards and check find still sees the kept resources", () => {
    const { device, slots, material, layout, group } = createFixture();
    const buffer = device.createBuffer( 16, GpuBuffer.Usage.UNIFORM );
    const other = device.createBuffer( 16, GpuBuffer.Usage.UNIFORM );
    const resources = [ buffer ];
    slots.keep( material, layout, resources, group );
    resources[0] = other;
    resources.push( other );
    expect( slots.find( material, layout, [ buffer ] ) ).toBe( group );
    expect( slots.find( material, layout, resources ) ).toBeNull();
} );


test( "find after the kept GpuBuffer is destroyed and check null is returned", () => {
    const { device, slots, material, layout, group } = createFixture();
    const buffer = device.createBuffer( 16, GpuBuffer.Usage.UNIFORM );
    slots.keep( material, layout, [ buffer ], group );
    buffer.destroy();
    expect( slots.find( material, layout, [ buffer ] ) ).toBeNull();
} );


test( "find after the kept UniformBuffer is destroyed and check null is returned", () => {
    const { device, slots, material, layout, group } = createFixture();
    const uniform = new UniformBuffer( device, FORMAT );
    slots.keep( material, layout, [ uniform ], group );
    expect( slots.find( material, layout, [ uniform ] ) ).toBe( group );
    uniform.destroy();
    expect( slots.find( material, layout, [ uniform ] ) ).toBeNull();
} );


test( "find after the kept GpuTexture is destroyed and check null is returned", () => {
    const { device, slots, material, layout, group } = createFixture();
    const texture = device.createTexture( { width: 4, height: 4, format: TextureFormat.Format.RGBA8 } );
    slots.keep( material, layout, [ texture ], group );
    texture.destroy();
    expect( slots.find( material, layout, [ texture ] ) ).toBeNull();
} );
