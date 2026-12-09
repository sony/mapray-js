import { UniformBufferFormat, UniformFormat } from "../dist/es/gpu/index";

const T = UniformBufferFormat.UniformType;


// --- std140 レイアウトの参照実装 ------------------------------------------
//
// std140 と WGSL の uniform バッファで配置が一致する型に絞り、仕様からサイズとアライメントを求める。

function referenceLayout( decls )
{
    let offset = 0;
    const out = [];

    for ( const [ , type, count ] of decls ) {
        const scalars = (
            type === T.BOOL || type === T.INT || type === T.UINT || type === T.FLOAT ? 1 :
            type === T.VEC2 || type === T.IVEC2 ? 2 :
            type === T.VEC3 || type === T.IVEC3 ? 3 :
            type === T.VEC4 || type === T.IVEC4 ? 4 :
            16   // MAT4
        );
        const packed = scalars * 4;
        const align = count > 0 ? 16 : ( packed <= 8 ? packed : 16 );
        const size  = count > 0 ? Math.ceil( packed / 16 ) * 16 * count : packed;

        offset = Math.ceil( offset / align ) * align;
        out.push( offset );
        offset += size;
    }

    return { offsets: out, byte_size: Math.ceil( offset / 16 ) * 16 };
}


function build( decls )
{
    return new UniformBufferFormat( decls.map( d => new UniformFormat( d[0], d[1], d[2] ?? 0 ) ) );
}


test( "a scalar and a vec3 pack into the same 16-byte slot", () => {
    // std140: vec3 は align 16 / size 12 なので、直後の float が offset 12 に入る。
    const format = build([
        [ "u_gocs", T.VEC3 ],
        [ "u_opacity", T.FLOAT ],
    ]);

    expect( format.get( "u_gocs" ).byte_offset ).toBe( 0 );
    expect( format.get( "u_opacity" ).byte_offset ).toBe( 12 );
    expect( format.byte_size ).toBe( 16 );
} );


test( "vec2 aligns to 8 and leaves a gap after a float", () => {
    const format = build([
        [ "a", T.FLOAT ],
        [ "b", T.VEC2 ],
    ]);

    expect( format.get( "a" ).byte_offset ).toBe( 0 );
    expect( format.get( "b" ).byte_offset ).toBe( 8 );
    expect( format.byte_size ).toBe( 16 );
} );


test( "mat4 starts on a 16-byte boundary and takes 64 bytes", () => {
    const format = build([
        [ "u_flag", T.INT ],
        [ "u_obj_to_clip", T.MAT4 ],
    ]);

    expect( format.get( "u_obj_to_clip" ).byte_offset ).toBe( 16 );
    expect( format.get( "u_obj_to_clip" ).byte_size ).toBe( 64 );
    expect( format.byte_size ).toBe( 80 );
} );


test( "array elements are laid out every 16 bytes", () => {
    // 配列の要素には、パディングなしで 16 バイト境界に揃う vec4 を使う。
    const format = build([
        [ "u_flag", T.INT ],
        [ "u_lods", T.VEC4, 4 ],
    ]);

    const entry = format.get( "u_lods" );
    expect( entry.byte_offset ).toBe( 16 );
    expect( entry.byte_stride ).toBe( 16 );
    expect( entry.byte_size ).toBe( 64 );
    expect( format.byte_size ).toBe( 80 );
} );


test( "the SurfaceMaterial declarations match the reference implementation", () => {
    // 実際に surface.vert / surface.frag が持つ uniform の型構成に合わせた並び。
    const decls = [
        [ "u_obj_to_clip",      T.MAT4 ],
        [ "u_lut_obj_to_gocs",  T.MAT4 ],
        [ "u_texcoord_rect_hi", T.VEC4 ],
        [ "u_texcoord_rect_lo", T.VEC4 ],
        [ "u_corner_lod",       T.VEC4 ],
        [ "u_image_param",      T.VEC2 ],
        [ "u_opacity",          T.FLOAT ],
        [ "u_physical_lighting_enabled", T.BOOL ],
        [ "u_sun_direction",    T.VEC3 ],
        [ "u_near_distance",    T.FLOAT ],
        [ "u_far_distance",     T.FLOAT ],
    ];

    const format = build( decls );
    const reference = referenceLayout( decls );

    decls.forEach( ( d, i ) => {
        expect( format.get( d[0] ).byte_offset ).toBe( reference.offsets[i] );
    } );
    expect( format.byte_size ).toBe( reference.byte_size );
} );


test( "the offsets change with the declaration order because the layout depends on it", () => {
    const a = build([ [ "x", T.FLOAT ], [ "y", T.VEC4 ] ]);
    const b = build([ [ "y", T.VEC4 ], [ "x", T.FLOAT ] ]);

    expect( a.get( "y" ).byte_offset ).toBe( 16 );
    expect( b.get( "y" ).byte_offset ).toBe( 0 );
    expect( a.byte_size ).toBe( 32 );
    expect( b.byte_size ).toBe( 32 );
} );


test( "each block writes a shared uniform at its own offset", () => {
    const shared = new UniformFormat( "opacity", T.FLOAT );
    const single = new UniformBufferFormat( [ shared ] );
    const with_color = new UniformBufferFormat( [ new UniformFormat( "color", T.VEC4 ), shared ] );

    const single_f32 = new Float32Array( single.byte_size / 4 );
    const color_f32  = new Float32Array( with_color.byte_size / 4 );
    single.require( "opacity" ).writeTo( single_f32, new Int32Array( single_f32.buffer ), 0.25 );
    with_color.require( "opacity" ).writeTo( color_f32, new Int32Array( color_f32.buffer ), 0.75 );

    expect( single_f32[0] ).toBe( 0.25 );
    expect( color_f32[4] ).toBe( 0.75 );
} );


test( "a duplicated name throws", () => {
    expect( () => build([ [ "u_a", T.FLOAT ], [ "u_a", T.VEC2 ] ]) )
        .toThrow( new RegExp( "duplicated uniform name" ) );
} );


test( "an unsupported type throws", () => {
    // mat2 は std140 (32 バイト) と WGSL (16 バイト) でサイズが違うため型として持たない。
    expect( () => new UniformFormat( "u_m", "@@_UBF_MAT2" ) )
        .toThrow( new RegExp( "unsupported uniform type" ) );
} );


test( "get returns undefined for an undeclared name", () => {
    const format = build([ [ "u_a", T.FLOAT ] ]);
    expect( format.get( "u_b" ) ).toBeUndefined();
} );


test( "a negative array count throws", () => {
    expect( () => new UniformFormat( "u_a", T.FLOAT, -1 ) )
        .toThrow( new RegExp( "invalid array count" ) );
} );


test( "an array of elements that are not a multiple of 16 bytes throws at construction", () => {
    // float 配列の要素間隔は gl.uniform1fv では 4 バイト、std140 では 16 バイトになる。
    for ( const type of [ T.FLOAT, T.VEC2, T.VEC3, T.INT, T.IVEC3 ] ) {
        expect( () => build([ [ "u_a", type, 4 ] ]) )
            .toThrow( new RegExp( "disagree on the element stride" ) );
    }

    expect( () => build([ [ "u_a", T.VEC4, 4 ], [ "u_b", T.MAT4, 2 ], [ "u_c", T.IVEC4, 3 ] ]) )
        .not.toThrow();
} );


// --- WGSL 宣言の生成 ------------------------------------------------------

function wgsl( decls, options = {} )
{
    return build( decls ).toWgslStruct( {
        struct_name: options.struct_name ?? "Draw",
        group: options.group ?? 2,
        binding: options.binding ?? 0,
        var_name: options.var_name ?? "u_draw",
    } );
}


test( "the WGSL declaration gives each member its @align", () => {
    const out = wgsl([
        [ "u_obj_to_view", T.MAT4 ],
        [ "u_color", T.VEC4 ],
        [ "u_opacity", T.FLOAT ],
    ]);

    expect( out.split( "\n" ) ).toEqual( [
        "struct Draw {",
        "    @align(16) u_obj_to_view : mat4x4<f32>,",
        "    @align(16) u_color : vec4<f32>,",
        "    @align(4) @size(16) u_opacity : f32,",
        "};",
        "@group(2) @binding(0) var<uniform> u_draw : Draw;",
    ] );
} );


test( "a WGSL bool becomes u32", () => {
    // WGSL の bool は host-shareable でないので uniform バッファに置けない。
    const out = wgsl([ [ "u_enabled", T.BOOL ] ]);
    expect( out ).toContain( "u_enabled : u32," );
} );


test( "@size on the last member makes the struct size match byte_size", () => {
    // vec3 + float は 16 バイトにぴったり収まるので @size は出ない。
    const packed = wgsl([ [ "u_gocs", T.VEC3 ], [ "u_opacity", T.FLOAT ] ]);
    expect( packed ).toContain( "@align(4) u_opacity : f32," );
    expect( packed ).not.toContain( "@size(" );

    // float 単体は 4 バイトだが byte_size は 16 に切り上がるので @size(16) が付く。
    const padded = wgsl([ [ "u_opacity", T.FLOAT ] ]);
    expect( padded ).toContain( "@align(4) @size(16) u_opacity : f32," );
} );


test( "an integer vector becomes vec<i32>", () => {
    const out = wgsl([ [ "u_ids", T.IVEC3 ] ]);
    expect( out ).toContain( "u_ids : vec3<i32>," );
} );



// --- 配列 uniform ---------------------------------------------------------

test( "arrays of vec4 and mat4 go into WGSL unchanged", () => {
    // vec4 と mat4 は、std140、WGSL、gl.uniform*v で配列の要素間隔が一致する。
    expect( wgsl([ [ "u_planes", T.VEC4, 4 ] ]) ).toContain( "u_planes : array<vec4<f32>, 4>," );
    expect( wgsl([ [ "u_mats", T.MAT4, 2 ] ]) ).toContain( "u_mats : array<mat4x4<f32>, 2>," );
    expect( wgsl([ [ "u_ids", T.IVEC4, 3 ] ]) ).toContain( "u_ids : array<vec4<i32>, 3>," );
} );


test( "the CSM shadow uniform block can be built", () => {
    // CSM のシェーダに合わせ、4 カスケード分の u_cascadeTexelWorldSize を 1 つの vec4 にまとめる。
    const decls = [
        [ "u_gocsToShadow",         T.MAT4, 4 ],
        [ "u_cascadeSplits",        T.VEC4 ],
        [ "u_cascadeTexelWorldSize", T.VEC4 ],
        [ "u_shadowTexelSize",      T.FLOAT ],
        [ "u_shadowDepthBias",      T.FLOAT ],
        [ "u_shadowNormalBias",     T.FLOAT ],
        [ "u_shadowPcfRadius",      T.FLOAT ],
        [ "u_cascadeFadeStart",     T.FLOAT ],
        [ "u_shadowDebug",          T.INT ],
        [ "u_shadowLightDir",       T.VEC3 ],
    ];
    const format = build( decls );
    const reference = referenceLayout( decls );

    decls.forEach( ( d, i ) => {
        expect( format.get( d[0] ).byte_offset ).toBe( reference.offsets[i] );
    } );

    expect( format.get( "u_gocsToShadow" ).byte_offset ).toBe( 0 );
    expect( format.get( "u_gocsToShadow" ).byte_size ).toBe( 256 );
    expect( format.get( "u_cascadeSplits" ).byte_offset ).toBe( 256 );
    expect( format.byte_size ).toBe( reference.byte_size );

    expect( format.toWgslStruct( { struct_name: "Csm", group: 0, binding: 0, var_name: "u_csm" } ) )
        .toContain( "u_gocsToShadow : array<mat4x4<f32>, 4>," );
} );


test( "the GLSL block declares every member in order with highp and its array length", () => {
    const out = build([
        [ "u_obj_to_view", T.MAT4 ],
        [ "u_normal",      T.MAT3 ],
        [ "u_color",       T.VEC4 ],
        [ "u_lights",      T.VEC4, 3 ],
        [ "u_index",       T.IVEC2 ],
        [ "u_count",       T.UINT ],
        [ "u_opacity",     T.FLOAT ],
    ]).toGlslBlock( { block_name: "MaprayDraw" } );

    expect( out.split( "\n" ) ).toEqual( [
        "layout(std140) uniform MaprayDraw {",
        "    highp mat4 u_obj_to_view;",
        "    highp mat3 u_normal;",
        "    highp vec4 u_color;",
        "    highp vec4 u_lights[3];",
        "    highp ivec2 u_index;",
        "    highp uint u_count;",
        "    highp float u_opacity;",
        "};",
    ] );
} );


test( "a GLSL bool member has no precision qualifier", () => {
    // GLSL ES 3.00 では bool に精度修飾子を付けられない。std140 では WGSL の u32 と同じく 4 バイトを占める。
    const out = build([ [ "u_enabled", T.BOOL ] ]).toGlslBlock( { block_name: "B" } );
    expect( out ).toContain( "    bool u_enabled;" );
} );


test( "the GLSL block and the WGSL struct list the same members in the same order", () => {
    const decls = [
        [ "u_a", T.VEC3 ], [ "u_b", T.FLOAT ], [ "u_c", T.MAT4 ], [ "u_d", T.IVEC4 ], [ "u_e", T.BOOL ], [ "u_f", T.VEC2 ],
    ];
    const glsl = build( decls ).toGlslBlock( { block_name: "B" } );
    const names_glsl = [ ...glsl.matchAll( /(\w+)(?:\[\d+\])?;/g ) ].map( m => m[1] );
    const names_wgsl = [ ...wgsl( decls ).matchAll( /\) (\w+) :/g ) ].map( m => m[1] );
    expect( names_glsl ).toEqual( decls.map( d => d[0] ) );
    expect( names_wgsl ).toEqual( names_glsl );
} );


test( "stripGlslDeclarations blanks the plain declarations of the members and keeps the others", () => {
    const format = build([ [ "u_color", T.VEC4 ], [ "u_lights", T.VEC4, 2 ] ]);
    const source = [
        "uniform highp vec4 u_color;   // the color",
        "uniform vec4 u_lights[MAX];",
        "uniform sampler2D u_image;",
        "uniform float u_other;",
    ].join( "\n" );
    expect( format.stripGlslDeclarations( source ).split( "\n" ) )
        .toEqual( [ "", "", "uniform sampler2D u_image;", "uniform float u_other;" ] );
} );


test.each( [ "uniform sampler2D u_image;", "void main() {}", "/* comment\ncontinued */" ] )(
    "stripGlslDeclarations preserves %s after the target declaration",
    suffix => {
        const format = build([ [ "u_color", T.VEC4 ] ]);
        expect( format.stripGlslDeclarations( `uniform vec4 u_color; ${suffix}` ) ).toBe( ` ${suffix}` );
    }
);


test( "stripGlslDeclarations can remove adjacent declarations from one line", () => {
    const format = build([ [ "u_color", T.VEC4 ], [ "u_alpha", T.FLOAT ] ]);
    const source = "uniform sampler2D u_image; uniform vec4 u_color; uniform float u_alpha; void main() {}";
    expect( format.stripGlslDeclarations( source ) ).toBe( "uniform sampler2D u_image; void main() {}" );
} );


test( "stripGlslDeclarations preserves both comments and line numbers", () => {
    const format = build([ [ "u_color", T.VEC4 ] ]);
    const comment = "/*\nuniform vec4 u_color;\n*/";
    const directive = "#define CONSTANT \\\nuniform vec4 u_color;";
    const source = `${comment}\n${directive}\nuniform\r\nvec4 u_color;\r\nvoid main() {}`;
    expect( format.stripGlslDeclarations( source ) ).toBe( `${comment}\n${directive}\n\r\n\r\nvoid main() {}` );
} );


test( "stripGlslDeclarations throws when the GLSL type or array-ness disagrees with the member", () => {
    expect( () => build([ [ "u_color", T.VEC4 ] ]).stripGlslDeclarations( "uniform vec3 u_color;" ) )
        .toThrow( /'u_color' is declared as vec3 in GLSL but as vec4 in its uniform block/ );
    expect( () => build([ [ "u_lights", T.VEC4, 2 ] ]).stripGlslDeclarations( "uniform vec4 u_lights;" ) )
        .toThrow( /'u_lights' is declared as vec4 in GLSL but as vec4\[2\]/ );
} );


test( "stripGlslDeclarations names the GLSL array size when a scalar member is declared as an array", () => {
    expect( () => build([ [ "u_color", T.VEC4 ] ]).stripGlslDeclarations( "uniform vec4 u_color[2];" ) )
        .toThrow( "'u_color' is declared as vec4[2] in GLSL but as vec4 in its uniform block" );
} );


test.each( [ "10", "012", "0xAu" ] )( "stripGlslDeclarations removes a declaration with matching GLSL array length %s", length => {
    const format = build([ [ "u_lights", T.VEC4, 10 ] ]);
    expect( format.stripGlslDeclarations( `uniform vec4 u_lights[ ${length} ];` ) ).toBe( "" );
} );


test.each( [ "10", "012", "0xAu" ] )( "stripGlslDeclarations rejects a mismatched GLSL array length %s", length => {
    const format = build([ [ "u_lights", T.VEC4, 2 ] ]);
    expect( () => format.stripGlslDeclarations( `uniform vec4 u_lights[ ${length} ];` ) )
        .toThrow( `in GLSL but as vec4[2] in its uniform block` );
} );


test( "writeValues looks up each name and writes float or int values", () => {
    const format = new UniformBufferFormat( [
        new UniformFormat( "u_matrix",  T.MAT4 ),
        new UniformFormat( "u_color",   T.VEC4 ),
        new UniformFormat( "u_opacity", T.FLOAT ),
        new UniformFormat( "u_enabled", T.BOOL ),
        new UniformFormat( "u_index",   T.IVEC2 ),
    ] );
    const f32 = new Float32Array( format.byte_size / 4 );
    const i32 = new Int32Array( f32.buffer );

    format.writeValues( f32, i32, {
        u_matrix:  [ 1,0,0,0, 0,1,0,0, 0,0,1,0, 5,6,7,1 ],
        u_color:   [ 0.25, 0.5, 0.75, 1 ],
        u_opacity: 0.5,
        u_enabled: 1,
        u_index:   [ 3, 4 ],
    } );

    expect( f32[format.get( "u_matrix" ).byte_offset / 4 + 12] ).toBe( 5 );
    expect( f32[format.get( "u_color" ).byte_offset / 4 + 2] ).toBe( 0.75 );
    expect( f32[format.get( "u_opacity" ).byte_offset / 4] ).toBe( 0.5 );
    // bool / ivec は int ビューへ入る。float として読むと別の値になる
    expect( i32[format.get( "u_enabled" ).byte_offset / 4] ).toBe( 1 );
    expect( i32[format.get( "u_index" ).byte_offset / 4 + 1] ).toBe( 4 );
} );


test( "writeValues leaves the uniforms that were not given unchanged", () => {
    const format = new UniformBufferFormat( [
        new UniformFormat( "u_a", T.FLOAT ),
        new UniformFormat( "u_b", T.FLOAT ),
    ] );
    const f32 = new Float32Array( format.byte_size / 4 );
    const i32 = new Int32Array( f32.buffer );

    f32[format.get( "u_b" ).byte_offset / 4] = 9;
    format.writeValues( f32, i32, { u_a: 1 } );
    expect( f32[format.get( "u_b" ).byte_offset / 4] ).toBe( 9 );
} );


test( "writeValues rejects an unknown name", () => {
    const format = new UniformBufferFormat( [ new UniformFormat( "u_a", T.FLOAT ) ] );
    const f32 = new Float32Array( format.byte_size / 4 );
    expect( () => format.writeValues( f32, new Int32Array( f32.buffer ), { u_x: 1 } ) )
        .toThrow( /is not in this uniform block/ );
} );


// 要素数が多すぎると隣の uniform を上書きし、少なすぎると前の描画の値が残る。

test( "writeTo rejects a value longer than the declaration", () => {
    const format = build([ [ "u_gocs", T.VEC3 ], [ "u_opacity", T.FLOAT ] ]);
    const f32 = new Float32Array( format.byte_size / 4 );
    const i32 = new Int32Array( f32.buffer );
    const opacity_at = format.get( "u_opacity" ).byte_offset / 4;

    f32[opacity_at] = 0.5;
    expect( () => format.writeValues( f32, i32, { u_gocs: [ 1, 2, 3, 9 ] } ) )
        .toThrow( /'u_gocs' needs 3 elements but got 4/ );

    // 隣は書き換わっていない (vec3 の直後は同じ 16 バイトのスロットに入る)
    expect( f32[opacity_at] ).toBe( 0.5 );
} );


test( "writeTo rejects a value shorter than the declaration", () => {
    const format = build([ [ "u_gocs", T.VEC3 ] ]);
    const f32 = new Float32Array( format.byte_size / 4 );
    expect( () => format.writeValues( f32, new Int32Array( f32.buffer ), { u_gocs: [ 1, 2 ] } ) )
        .toThrow( /needs 3 elements but got 2/ );
} );


test( "writeTo rejects a number for a uniform of several elements", () => {
    const format = build([ [ "u_matrix", T.MAT4 ] ]);
    const f32 = new Float32Array( format.byte_size / 4 );
    expect( () => format.writeValues( f32, new Int32Array( f32.buffer ), { u_matrix: 1 } ) )
        .toThrow( /needs 16 elements but got a number/ );
} );


test( "writeTo requires every element of an array uniform", () => {
    const format = build([ [ "u_planes", T.VEC4, 4 ] ]);
    const f32 = new Float32Array( format.byte_size / 4 );
    const i32 = new Int32Array( f32.buffer );

    expect( () => format.writeValues( f32, i32, { u_planes: new Float32Array( 12 ) } ) )
        .toThrow( /'u_planes' needs 16 elements but got 12/ );
    expect( () => format.writeValues( f32, i32, { u_planes: new Float32Array( 16 ) } ) )
        .not.toThrow();
} );


// --- mat3 ---------------------------------------------------------------
//
// std140 (OpenGL 4.6 §7.6.2.2、規則 4・5) と WGSL の「Alignment and Size」の表では、
// mat3 の各列は 16 バイト境界に揃う。行列全体のサイズは 48 バイト、アライメントは 16 バイト。

test( "a mat3 is 48 bytes aligned to 16 in both std140 and WGSL", () => {
    const format = build([
        [ "a", T.FLOAT ],
        [ "m", T.MAT3 ],
        [ "b", T.FLOAT ],
    ]);

    expect( format.get( "a" ).byte_offset ).toBe( 0 );
    expect( format.get( "m" ).byte_offset ).toBe( 16 );
    expect( format.get( "m" ).byte_size ).toBe( 48 );
    expect( format.get( "b" ).byte_offset ).toBe( 64 );
    expect( format.byte_size ).toBe( 80 );
} );


test( "a mat3 after a vec3 starts on the next 16-byte boundary", () => {
    const format = build([
        [ "v", T.VEC3 ],
        [ "m", T.MAT3 ],
    ]);

    expect( format.get( "m" ).byte_offset ).toBe( 16 );
    expect( format.byte_size ).toBe( 64 );
} );


test( "a mat3 is written column by column with a 4-byte gap after each column", () => {
    const format = build([
        [ "a", T.FLOAT ],
        [ "m", T.MAT3 ],
        [ "b", T.FLOAT ],
    ]);
    const f32 = new Float32Array( format.byte_size / 4 ).fill( -1 );
    const i32 = new Int32Array( f32.buffer );

    format.writeValues( f32, i32, { m: [ 1, 2, 3, 4, 5, 6, 7, 8, 9 ] } );

    expect( Array.from( f32 ) ).toEqual( [
        -1, -1, -1, -1,
        1, 2, 3, -1,
        4, 5, 6, -1,
        7, 8, 9, -1,
        -1, -1, -1, -1,
    ] );
} );


test( "a mat3 needs exactly 9 values", () => {
    const format = build([ [ "m", T.MAT3 ] ]);
    const f32 = new Float32Array( format.byte_size / 4 );
    const i32 = new Int32Array( f32.buffer );

    expect( () => format.writeValues( f32, i32, { m: new Float32Array( 12 ) } ) ).toThrow( /'m' needs 9 elements/ );
    expect( () => format.writeValues( f32, i32, { m: new Float32Array( 8 ) } ) ).toThrow( /'m' needs 9 elements/ );
    expect( () => format.writeValues( f32, i32, { m: 1 } ) ).toThrow( /'m' needs 9 elements/ );
} );


test( "mat3 arrays are rejected", () => {
    expect( () => new UniformFormat( "m", T.MAT3, 2 ) ).toThrow( /mat3 arrays are not supported/ );
} );


test( "a mat3 is declared as mat3x3<f32> aligned to 16 in WGSL", () => {
    const out = wgsl([
        [ "a", T.FLOAT ],
        [ "m", T.MAT3 ],
    ]);

    expect( out.split( "\n" ) ).toEqual( [
        "struct Draw {",
        "    @align(4) a : f32,",
        "    @align(16) m : mat3x3<f32>,",
        "};",
        "@group(2) @binding(0) var<uniform> u_draw : Draw;",
    ] );
} );
