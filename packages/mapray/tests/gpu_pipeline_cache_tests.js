import {
    BindGroupLayout, Device, RenderPass, RenderPipeline, RenderState, TextureFormat, UniformBuffer,
    UniformBufferFormat, UniformFormat,
} from "../dist/es/gpu/index";


class TestDevice extends Device {
    createBuffer() {
        return {};
    }

    createPipeline( option ) {
        return { option };
    }
}


const PASS = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA8 } ] } );
const STATE = new RenderState();


function option( overrides = {} ) {
    return {
        shader: { vertex_wgsl: "vertex", fragment_wgsl: "fragment" },
        vertex_buffers: [],
        bind_group_layouts: [],
        render_state: STATE,
        pass: PASS,
        ...overrides,
    };
}


function textureLayout( overrides ) {
    return new BindGroupLayout( 0, [
        { name: "tex", wgsl_name: "shader_tex", binding: 0, kind: BindGroupLayout.Kind.TEXTURE,
          sampler_binding: 1, ...overrides },
        { name: "first_sampler", binding: 1, kind: BindGroupLayout.Kind.SAMPLER },
        { name: "second_sampler", binding: 2, kind: BindGroupLayout.Kind.SAMPLER },
    ] );
}


function uniformFormat( member ) {
    return new UniformBufferFormat( [ new UniformFormat( member, UniformBufferFormat.UniformType.FLOAT ) ] );
}


function uniformLayout( format, whole_buffer ) {
    return new BindGroupLayout( 0, [ {
        name: "uniforms", binding: 0, kind: BindGroupLayout.Kind.UNIFORM_BUFFER, format, whole_buffer,
    } ] );
}


const SHARED_FORMAT = uniformFormat( "value" );


test.each( [
    [ "resource name", () => textureLayout(), () => textureLayout( { name: "other_tex" } ) ],
    [ "paired sampler", () => textureLayout(), () => textureLayout( { sampler_binding: 2 } ) ],
    [ "fallback texture", () => textureLayout(), () => textureLayout( { fallback: BindGroupLayout.Fallback.WHITE } ) ],
    [ "uniform format instance", () => uniformLayout( SHARED_FORMAT ), () => uniformLayout( uniformFormat( "value" ) ) ],
    [ "whole-buffer binding", () => uniformLayout( SHARED_FORMAT ), () => uniformLayout( SHARED_FORMAT, true ) ],
] )( "Device.getPipeline distinguishes layouts with a different %s", ( _, makeFirst, makeSecond ) => {
    const device = new TestDevice( null );
    const first = device.getPipeline( option( { bind_group_layouts: [ makeFirst() ] } ) );
    expect( device.getPipeline( option( { bind_group_layouts: [ makeSecond() ] } ) ) ).not.toBe( first );
    expect( device.getPipeline( option( { bind_group_layouts: [ makeFirst() ] } ) ) ).toBe( first );
} );


test( "a pipeline accepts the uniform buffer created for its own format instance", () => {
    const device = new TestDevice( null );
    const format = uniformFormat( "value" );
    device.getPipeline( option( { bind_group_layouts: [ uniformLayout( SHARED_FORMAT ) ] } ) );
    const pipeline = device.getPipeline( option( { bind_group_layouts: [ uniformLayout( format ) ] } ) );
    const buffer = new UniformBuffer( device, format );
    expect( () => buffer.requireBindableTo( pipeline.option.bind_group_layouts[0].entries[0] ) ).not.toThrow();
} );


test( "the WGSL uniform struct and renamed variable have distinct names", () => {
    const layout = new BindGroupLayout( 0, [ {
        name: "u_draw", wgsl_name: "Draw", binding: 0,
        kind: BindGroupLayout.Kind.UNIFORM_BUFFER, format: SHARED_FORMAT,
    } ] );
    expect( RenderPipeline.wgslHead( [ layout ] ) ).toMatch( /struct DrawBlock \{[\s\S]*var<uniform> Draw : DrawBlock;/ );
} );


test( "WGSL uniform structs have distinct names across bind groups", () => {
    const layouts = [ "u_color", "color" ].map( ( name, group ) => new BindGroupLayout( group, [ {
        name, binding: 0, kind: BindGroupLayout.Kind.UNIFORM_BUFFER, format: SHARED_FORMAT,
    } ] ) );
    const source = RenderPipeline.wgslHead( layouts );
    const structs = Array.from( source.matchAll( /^struct (\w+)/gm ), match => match[1] );
    expect( new Set( structs ).size ).toBe( 2 );
} );


test( "a WGSL struct name cannot shadow a resource variable in another bind group", () => {
    const uniform = new BindGroupLayout( 0, [ {
        name: "u_draw", binding: 0, kind: BindGroupLayout.Kind.UNIFORM_BUFFER, format: SHARED_FORMAT,
    } ] );
    const texture = new BindGroupLayout( 1, BindGroupLayout.texturePair( "image", 0, { wgsl_name: "Draw" } ) );
    expect( RenderPipeline.wgslHead( [ uniform, texture ] ) ).not.toMatch( /^struct Draw\s/m );
} );


test.each( [ "wgsl", "glsl" ] )( "the pipeline cache distinguishes %s sources with a moved stage boundary", language => {
    const device = new TestDevice( null );
    const vertex = `vertex_${language}`;
    const fragment = `fragment_${language}`;
    const first = option( { shader: { [vertex]: "vertex\n// stage marker", [fragment]: "fragment" } } );
    const second = option( { shader: { [vertex]: "vertex", [fragment]: "// stage marker\nfragment" } } );
    expect( device.getPipeline( first ) ).not.toBe( device.getPipeline( second ) );
} );


test.each( [
    [ "name", { name: "a_other" } ],
    [ "WebGL2 format", { gl_format: "uint16x2" } ],
    [ "WebGL2 integer-to-float setting", { gl_float: true } ],
] )( "Device.getPipeline distinguishes vertex attributes with a different %s", ( _, change ) => {
    const device = new TestDevice( null );
    const attribute = { name: "a_value", location: 0, format: "uint32", byte_offset: 0 };
    const first = option( { vertex_buffers: [ { byte_stride: 4, attributes: [ attribute ] } ] } );
    const second = option( { vertex_buffers: [ { byte_stride: 4, attributes: [ { ...attribute, ...change } ] } ] } );
    expect( device.getPipeline( second ) ).not.toBe( device.getPipeline( first ) );
} );


test.each( [ "vertex_entry", "fragment_entry" ] )( "Device.getPipeline distinguishes shader sources with a different %s", field => {
    const device = new TestDevice( null );
    const first = option();
    const omitted = device.getPipeline( first );
    expect( device.getPipeline( option( { shader: { ...first.shader, [field]: "main" } } ) ) ).toBe( omitted );
    expect( device.getPipeline( option( { shader: { ...first.shader, [field]: "other" } } ) ) ).not.toBe( omitted );
} );


// パイプラインのキーは RenderState の構築時に決まるため、後の書き換えが state に写ると
// キャッシュが別のブレンド設定のパイプラインを返す。
test( "a cached pipeline keeps its blend when the caller mutates the blend option afterwards", () => {
    const device = new TestDevice( null );
    const blend = { ...RenderState.ALPHA_BLEND };
    const pipeline = device.getPipeline( option( { render_state: new RenderState( { blend } ) } ) );

    // BlendFactor は const enum で実行時に参照できないため、既存の定数から値を取る。
    blend.src_color = RenderState.PREMULTIPLIED_BLEND.src_color;

    expect( pipeline.option.render_state.blend.src_color ).toBe( RenderState.ALPHA_BLEND.src_color );
} );


test( "RenderState.ALPHA_BLEND cannot be modified", () => {
    expect( () => { RenderState.ALPHA_BLEND.src_color = RenderState.PREMULTIPLIED_BLEND.src_color; } )
        .toThrow( TypeError );
} );


// 同じディスクリプタのオブジェクトはキーを作らずに前回の値を返すので、使った後に書き換えると古いパイプラインが返る。
// テストは devel ビルドで走るので、検査が効く (production では消える)
test( "Device.getPipeline throws when a descriptor that it has seen is changed afterwards", () => {
    const device = new TestDevice( null );
    const descriptor = option();
    device.getPipeline( descriptor );
    descriptor.shader = { vertex_wgsl: "changed", fragment_wgsl: "fragment" };
    expect( () => device.getPipeline( descriptor ) ).toThrow( "a descriptor was changed after it was used" );
} );


// キーを作り直す検査は重いので、同じディスクリプタでは最初の再利用の後は間引く。
// 何回か使った後の書き換えも、次に検査が回ってきたときに見つかる
test( "Device.getPipeline throws within 16 more uses when a descriptor is changed after repeated use", () => {
    const device = new TestDevice( null );
    const descriptor = option();
    for ( let i = 0; i < 5; ++i ) device.getPipeline( descriptor );
    descriptor.shader = { vertex_wgsl: "changed", fragment_wgsl: "fragment" };
    expect( () => { for ( let i = 0; i < 16; ++i ) device.getPipeline( descriptor ); } )
        .toThrow( "a descriptor was changed after it was used" );
} );
