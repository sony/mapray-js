import { BindGroupLayout, VertexLayout, RenderPipeline, RenderState, RenderPass, TextureFormat } from "../dist/es/gpu/index";
import Mesh from "../dist/es/Mesh";

const PASS = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA8 } ] } );

/** `RenderPipeline.validate` に渡す最小のオプション */
function pipelineOption( byte_stride, attributes ) {
    return {
        label: "probe",
        shader: { vertex_glsl: "", fragment_glsl: "" },
        vertex_buffers: [ { byte_stride, attributes } ],
        bind_group_layouts: [],
        render_state: new RenderState( {} ),
        draw_mode: RenderPipeline.DrawMode.TRIANGLES,
        pass: PASS,
    };
}

const C = Mesh.ComponentType;


test( "float32 formats exist for every component count", () => {
    expect( VertexLayout.toFormat( C.FLOAT, 1, false ) ).toBe( "float32" );
    expect( VertexLayout.toFormat( C.FLOAT, 2, false ) ).toBe( "float32x2" );
    expect( VertexLayout.toFormat( C.FLOAT, 3, false ) ).toBe( "float32x3" );
    expect( VertexLayout.toFormat( C.FLOAT, 4, false ) ).toBe( "float32x4" );
} );


test( "the FlakeMesh vertex attributes map unchanged", () => {
    // a_position(float32x3) / a_uv(float32x2) / a_height(float32) / stride 28。
    expect( VertexLayout.toFormat( C.FLOAT, 3, false ) ).toBe( "float32x3" );
    expect( VertexLayout.toFormat( C.FLOAT, 2, false ) ).toBe( "float32x2" );
    expect( VertexLayout.toFormat( C.FLOAT, 1, false ) ).toBe( "float32" );

    for ( const [ name, format, offset ] of [
        [ "a_position", "float32x3", 0 ],
        [ "a_uv",       "float32x2", 12 ],
        [ "a_height",   "float32",   20 ],
        [ "a_normal",   "uint32",    24 ],
    ] ) {
        VertexLayout.validateAttribute( { name, format, byte_offset: offset, byte_stride: 28 } );
    }
} );


test( "one UNSIGNED_INT component, used for a packed INT_2_10_10_10_REV normal, maps to the 4-byte uint32", () => {
    // WebGPU に符号付き 10_10_10_2 は無い。1 ワードのまま渡して WGSL 側で展開する。
    expect( VertexLayout.toFormat( C.UNSIGNED_INT, 1, false ) ).toBe( "uint32" );
    expect( VertexLayout.formatByteSize( "uint32" ) ).toBe( 4 );
} );


test.each( [
    [ 1, "sint32" ],
    [ 2, "sint32x2" ],
    [ 3, "sint32x3" ],
    [ 4, "sint32x4" ],
] )( "INT with %i component(s) maps to %s", ( num_components, format ) => {
    expect( VertexLayout.toFormat( C.INT, num_components, false ) ).toBe( format );
} );


test( "INT has no normalized format, the same as UNSIGNED_INT", () => {
    expect( () => VertexLayout.toFormat( C.INT, 1, true ) )
        .toThrow( "mapray: WebGPU has no normalized 32-bit vertex format (@@_INT normalized). Feed float32 instead." );
} );


test( "two normalized 16-bit components become unorm16x2", () => {
    expect( VertexLayout.toFormat( C.UNSIGNED_SHORT, 2, true ) ).toBe( "unorm16x2" );
    expect( VertexLayout.toFormat( C.SHORT, 4, true ) ).toBe( "snorm16x4" );
    expect( VertexLayout.toFormat( C.UNSIGNED_BYTE, 4, true ) ).toBe( "unorm8x4" );
} );


test( "three components narrower than 32 bits throw and name the component count to pad to", () => {
    // B3dBinary の a_position (unorm16 x 3) と a_normal (snorm8 x 3) がこれに当たる。
    expect( () => VertexLayout.toFormat( C.UNSIGNED_SHORT, 3, true ) )
        .toThrow( "WebGPU has no 3-component vertex format for UNSIGNED_SHORT. Pad the data to 4 components." );
    expect( () => VertexLayout.toFormat( C.BYTE, 3, true ) )
        .toThrow( "WebGPU has no 3-component vertex format for BYTE. Pad the data to 4 components." );
} );


test( "a normalized 32-bit type throws", () => {
    expect( () => VertexLayout.toFormat( C.FLOAT, 3, true ) )
        .toThrow( new RegExp( "no normalized 32-bit vertex format" ) );
    expect( () => VertexLayout.toFormat( C.UNSIGNED_INT, 1, true ) )
        .toThrow( new RegExp( "no normalized 32-bit vertex format" ) );
} );


test( "a component count of 0 or 5 throws", () => {
    expect( () => VertexLayout.toFormat( C.FLOAT, 0, false ) ).toThrow();
    expect( () => VertexLayout.toFormat( C.FLOAT, 5, false ) ).toThrow();
} );


test( "formatByteSize returns the component size times the component count", () => {
    expect( VertexLayout.formatByteSize( "float32x3" ) ).toBe( 12 );
    expect( VertexLayout.formatByteSize( "unorm16x2" ) ).toBe( 4 );
    expect( VertexLayout.formatByteSize( "snorm8x4" ) ).toBe( 4 );
    expect( VertexLayout.formatByteSize( "uint8" ) ).toBe( 1 );
    expect( () => VertexLayout.formatByteSize( "bogus" ) ).toThrow( new RegExp( "unknown vertex format" ) );
} );


test( "a stride that is not a multiple of 4 throws", () => {
    // B3dBinary の a_position は unorm16 x 3 なのでストライド 6 になる。
    expect( () => VertexLayout.validateAttribute( {
        name: "a_position", format: "unorm16x2", byte_offset: 0, byte_stride: 6,
    } ) ).toThrow( new RegExp( "must be a multiple of 4" ) );
} );


// unorm16x3 (6 byte) → unorm16x4 (8 byte)、snorm8x3 (3 byte) → snorm8x4 (4 byte)。
test.each( [
    [ "a_position", "unorm16x4", 8 ],
    [ "a_normal",   "snorm8x4",  4 ],
    [ "a_texcoord", "unorm16x2", 4 ],
] )( "the B3D vertex attribute %s meets the WebGPU constraints as %s", ( name, format, byte_stride ) => {
    expect( () => VertexLayout.validateAttribute( { name, format, byte_offset: 0, byte_stride } ) ).not.toThrow();
} );


// 属性がストライドを超えないかは、両バックエンドで `RenderPipeline.validate` が検証する。
test( "RenderPipeline.validate throws when an attribute overruns the stride", () => {
    expect( () => RenderPipeline.validate( pipelineOption( 28, [
        { name: "a_uv", location: 0, format: "float32x2", byte_offset: 24 },
    ] ) ) ).toThrow( new RegExp( "overruns the stride" ) );
} );


test( "RenderPipeline.validate accepts stride 6 (the tightly packed unorm16x3 B3D a_position)", () => {
    expect( () => RenderPipeline.validate( pipelineOption( 6, [
        { name: "a_position", location: 0, format: "unorm16x3", byte_offset: 0 },
    ] ) ) ).not.toThrow();
} );


test( "VertexLayout.validateAttribute rejects the same stride 6 as not a multiple of 4", () => {
    expect( () => VertexLayout.validateAttribute( {
        name: "a_position", format: "unorm16x3", byte_offset: 0, byte_stride: 6,
    } ) ).toThrow( new RegExp( "must be a multiple of 4" ) );
} );


test( "a misaligned offset throws", () => {
    expect( () => VertexLayout.validateAttribute( {
        name: "a_uv", format: "float32x2", byte_offset: 2, byte_stride: 16,
    } ) ).toThrow( new RegExp( "must be a multiple of 4" ) );

    // 1 バイトのフォーマットは 1 バイト境界でよい
    VertexLayout.validateAttribute( { name: "a_flag", format: "uint8", byte_offset: 3, byte_stride: 4 } );
} );


test.each( [
    [ "an unresolved vertex layout", pipelineOption( undefined, [ { name: "a_uv", location: 0, format: "float32x2", byte_offset: 0 } ] ),
      "the vertex layout is unresolved" ],
    [ "bind group layouts out of group order", { ...pipelineOption( 8, [] ), bind_group_layouts: [ new BindGroupLayout( 1, [] ) ] },
      "bind group layouts must be given in group order" ],
    [ "two attributes at one location", pipelineOption( 16, [
        { name: "a_position", location: 2, format: "float32x2", byte_offset: 0 },
        { name: "a_uv",       location: 2, format: "float32x2", byte_offset: 8 },
    ] ), "duplicated attribute location: 2" ],
] )( "RenderPipeline.validate rejects %s", ( _what, option, message ) => {
    expect( () => RenderPipeline.validate( option ) ).toThrow( message );
} );


test( "validateAttribute names an attribute without a name by its format", () => {
    expect( () => VertexLayout.validateAttribute( { format: "float32x2", byte_offset: 0, byte_stride: 6 } ) )
        .toThrow( "vertex stride of 'float32x2' must be a multiple of 4" );
} );
