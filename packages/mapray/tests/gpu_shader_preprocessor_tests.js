import { BindGroupLayout, RenderPass, RenderPipeline, RenderState, ShaderPreprocessor, TextureFormat,
         UniformBufferFormat, UniformFormat } from "../dist/es/gpu/index";


function run( source, options = {} )
{
    return new ShaderPreprocessor( options ).process( source, "test" );
}


// 内容だけを検証するテストでは空行を除く。
function body( text )
{
    return text.split( "\n" ).map( s => s.trim() ).filter( s => s !== "" );
}


test( "#ifdef keeps its body only when the macro is defined", () => {
    const src = [
        "#ifdef ATMOSPHERE",
        "  let a = 1.0;",
        "#else",
        "  let a = 2.0;",
        "#endif",
    ].join( "\n" );

    expect( body( run( src, { defines: { ATMOSPHERE: "" } } ) ) ).toEqual( [ "let a = 1.0;" ] );
    expect( body( run( src ) ) ).toEqual( [ "let a = 2.0;" ] );
} );


test( "#ifndef keeps its body only when the macro is undefined", () => {
    const src = "#ifndef UNLIT\nlit();\n#endif";
    expect( body( run( src ) ) ).toEqual( [ "lit();" ] );
    expect( body( run( src, { defines: { UNLIT: "" } } ) ) ).toEqual( [] );
} );


test( "a chain of #elif defined(...) keeps only the first true branch", () => {
    // surface.frag の NIGHTIMAGE / OPACITY_BY_DISTANCE / ATMOSPHERE の分岐と同じ形。
    const src = [
        "#ifdef NIGHTIMAGE",
        "night();",
        "#elif defined(OPACITY_BY_DISTANCE)",
        "fade();",
        "#elif defined(ATMOSPHERE)",
        "atmos();",
        "#else",
        "plain();",
        "#endif",
    ].join( "\n" );

    expect( body( run( src, { defines: { NIGHTIMAGE: "" } } ) ) ).toEqual( [ "night();" ] );
    expect( body( run( src, { defines: { OPACITY_BY_DISTANCE: "" } } ) ) ).toEqual( [ "fade();" ] );
    expect( body( run( src, { defines: { ATMOSPHERE: "" } } ) ) ).toEqual( [ "atmos();" ] );
    expect( body( run( src, { defines: { ATMOSPHERE: "", NIGHTIMAGE: "" } } ) ) ).toEqual( [ "night();" ] );
    expect( body( run( src ) ) ).toEqual( [ "plain();" ] );
} );


test( "#if evaluates integer comparisons", () => {
    // point_cloud.frag の POINT_SHAPE_TYPE 分岐と同じ形。
    const src = [
        "#if POINT_SHAPE_TYPE == 0",
        "rectangle();",
        "#elif POINT_SHAPE_TYPE > 0",
        "circle();",
        "#endif",
    ].join( "\n" );

    expect( body( run( src, { defines: { POINT_SHAPE_TYPE: "0" } } ) ) ).toEqual( [ "rectangle();" ] );
    expect( body( run( src, { defines: { POINT_SHAPE_TYPE: "2" } } ) ) ).toEqual( [ "circle();" ] );
    // C と同様に、式に含まれる未定義マクロは 0 として評価する。
    expect( body( run( src ) ) ).toEqual( [ "rectangle();" ] );
} );


test( "#if combines defined with logical operators", () => {
    const src = "#if defined(A) && !defined(B)\nyes();\n#endif";
    expect( body( run( src, { defines: { A: "" } } ) ) ).toEqual( [ "yes();" ] );
    expect( body( run( src, { defines: { A: "", B: "" } } ) ) ).toEqual( [] );
    expect( body( run( src ) ) ).toEqual( [] );
} );


test( "a true #ifdef inside a false outer block outputs nothing", () => {
    // 外側の条件が偽なら、内側の #ifdef が真でも出力しない。
    const src = [
        "#ifdef NEVER",
        "#ifdef ALWAYS",
        "leaked();",
        "#endif",
        "#endif",
        "kept();",
    ].join( "\n" );

    expect( body( run( src, { defines: { ALWAYS: "" } } ) ) ).toEqual( [ "kept();" ] );
} );


test( "an #else inside a false outer block outputs nothing either", () => {
    const src = [
        "#ifdef NEVER",
        "#ifdef ALSO_NEVER",
        "a();",
        "#else",
        "b();",
        "#endif",
        "#endif",
        "kept();",
    ].join( "\n" );

    expect( body( run( src ) ) ).toEqual( [ "kept();" ] );
} );


test( "the inside of a false outer block is not evaluated", () => {
    // 内側の #if が壊れた式でも、外側が偽なら通る (C と同じ振る舞い)。
    // "#if 1 2" は有効なブロックでは例外になる (下の不正な式の表)。
    const src = [
        "#ifdef NEVER",
        "#if 1 2",
        "inner();",
        "#endif",
        "#endif",
        "outer();",
    ].join( "\n" );

    expect( body( run( src ) ) ).toEqual( [ "outer();" ] );
} );


test( "the line count matches the source to keep the line numbers of errors", () => {
    const src = [
        "#ifdef X",
        "a();",
        "#else",
        "b();",
        "#endif",
        "c();",
    ].join( "\n" );

    expect( run( src ).split( "\n" ).length ).toBe( 6 );
    // 残る行の位置も元のまま
    expect( run( src ).split( "\n" )[3].trim() ).toBe( "b();" );
} );


test( "an object-like macro is replaced in the body", () => {
    const src = "let d = _DIST_FACTOR_;";
    const out = run( src, { defines: { _DIST_FACTOR_: "(f32(0.5))" } } );
    expect( body( out ) ).toEqual( [ "let d = (f32(0.5));" ] );
} );


test( "a space before parentheses makes the replacement an object-like macro", () => {
    const src = "#define SCALE (1.0)\nlet v = SCALE;";
    expect( body( run( src ) ) ).toEqual( [ "let v = (1.0);" ] );
} );


test( "a macro does not match part of an identifier", () => {
    const out = run( "let ab = A;\nlet cd = AB;", { defines: { A: "1" } } );
    expect( body( out ) ).toEqual( [ "let ab = 1;", "let cd = AB;" ] );
} );


test.each( [
    [ "1e-4", "e" ], [ "1.e+4f", "e" ], [ "1.0f", "f" ], [ ".25h", "h" ],
    [ "8u", "u" ], [ "8i", "i" ], [ "0xABu", "xABu" ],
    [ "0x1p-4", "x1p" ], [ "0X1.8P+1h", "P" ], [ "0x.8p-4f", "f" ],
] )( "the literal %s is preserved while the macro %s expands", ( literal, name ) => {
    const out = run( `let value = ${literal};\nlet expanded = ${name};`, { defines: { [name]: "7" } } );
    expect( body( out ) ).toEqual( [ `let value = ${literal};`, "let expanded = 7;" ] );
} );


test( "a function-like macro keeps the exponent in its replacement text", () => {
    const out = run( "#define ADD(e) (1e-4 + e)\nlet v = ADD(3);" );
    expect( body( out ) ).toEqual( [ "let v = (1e-4 + 3);" ] );
} );


test( "a function-like macro expands its arguments", () => {
    // GLSL 側の #define MAPRAY_TEX(s,c) texture2D(s,c) と同じ形。
    const src = [
        "#ifndef MAPRAY_TEX",
        "#define MAPRAY_TEX(s,c) textureSample(s, samp, c)",
        "#endif",
        "let v = MAPRAY_TEX(u_image, uv);",
    ].join( "\n" );

    expect( body( run( src ) ) ).toEqual( [ "let v = textureSample(u_image, samp, uv);" ] );
} );


test( "an #ifndef guard lets a default macro definition be replaced", () => {
    // プリアンブルで MAPRAY_TEX を定義すると、#ifndef 内の既定の定義を読み飛ばす。
    const src = [
        "#ifndef MAPRAY_TEX",
        "#define MAPRAY_TEX(s,c) fallback(s,c)",
        "#endif",
        "let v = MAPRAY_TEX(a, b);",
    ].join( "\n" );

    expect( body( run( src ) ) ).toEqual( [ "let v = fallback(a,b);" ] );

    const overridden = "#define MAPRAY_TEX(s,c) custom(c,s)\n" + src;
    expect( body( run( overridden ) ) ).toEqual( [ "let v = custom(b,a);" ] );
} );


test( "an argument that contains a later parameter name is not replaced twice", () => {
    // 仮引数を順に置換すると、最初の実引数 `b` まで書き換わって `(1+1)` になる。
    const src = [
        "#define F(a,b) (a+b)",
        "let v = F(b,1);",
    ].join( "\n" );

    expect( body( run( src ) ) ).toEqual( [ "let v = (b+1);" ] );
} );


test( "an argument is not read as a regular expression replacement string", () => {
    // `String.replace` の置換文字列では `$&` が一致部分を表すため、実引数をそのまま渡すと仮引数名に置き換わる。
    const src = [
        "#define ID(x) [x]",
        "let v = ID($&);",
    ].join( "\n" );

    expect( body( run( src ) ) ).toEqual( [ "let v = [$&];" ] );
} );


test( "arguments that contain parentheses are split correctly", () => {
    const src = [
        "#define F(a,b) ((a) + (b))",
        "let v = F(g(1, 2), 3);",
    ].join( "\n" );

    expect( body( run( src ) ) ).toEqual( [ "let v = ((g(1, 2)) + (3));" ] );
} );


test( "a wrong number of arguments throws", () => {
    const src = "#define F(a,b) (a)\nF(1);";
    expect( () => run( src ) ).toThrow( new RegExp( "macro expects 2 argument" ) );
} );


test.each( [ "F()", "F ()", "F( )" ] )( "a function-like macro with no parameters expands %s with no arguments", call => {
    expect( body( run( `#define F() 1.0\nlet v = ${call};` ) ) ).toEqual( [ "let v = 1.0;" ] );
} );


test( "a function-like macro with no parameters rejects a non-empty argument", () => {
    expect( () => run( "#define F() 1.0\nlet v = F( 1 );" ) ).toThrow( "macro expects 0 argument(s) but got 1" );
} );


test( "a function-like macro with one parameter expands G() with one empty argument", () => {
    expect( body( run( "#define G(x) [x]\nlet v = G();" ) ) ).toEqual( [ "let v = [];" ] );
} );


test( "a self-referencing macro stops expanding", () => {
    // C と同じく、展開中のマクロは再展開しない。
    const src = "#define A B\n#define B A\nlet v = A;";
    expect( body( run( src ) ) ).toEqual( [ "let v = A;" ] );
} );


test( "each object-like macro invocation keeps its own suppressed self-reference", () => {
    const out = run( "let v = A + A;", { defines: { A: "(A)" } } );
    expect( body( out ) ).toEqual( [ "let v = (A) + (A);" ] );
} );


test( "a self-referencing function-like macro keeps its suppressed call", () => {
    const src = "#define F(x) [F(x)]\nlet v = F(2);";
    expect( body( run( src ) ) ).toEqual( [ "let v = [F(2)];" ] );
} );


test( "an alias forwards the following arguments to a function-like macro", () => {
    const src = "#define ALIAS F\n#define F(x) [x]\nlet v = ALIAS(F(2));";
    expect( body( run( src ) ) ).toEqual( [ "let v = [[2]];" ] );
} );


test( "#undef removes a definition", () => {
    const src = "#define X\n#undef X\n#ifdef X\nyes();\n#else\nno();\n#endif";
    expect( body( run( src ) ) ).toEqual( [ "no();" ] );
} );


test( "#include expands the included source and the include guard works", () => {
    const math = [
        "#ifndef MATH_INCLUDED",
        "#define MATH_INCLUDED",
        "fn helper() {}",
        "#endif",
    ].join( "\n" );

    const src = '#include "math"\n#include "math"\nuse_helper();';

    expect( body( run( src, { includes: { math } } ) ) )
        .toEqual( [ "fn helper() {}", "use_helper();" ] );
} );


test.each( [ [ "CRLF", "\r\n" ], [ "CR", "\r" ] ] )( "%s line endings give the same output as LF", ( _name, eol ) => {
    const math = [
        "#ifndef MATH_INCLUDED",
        "#define MATH_INCLUDED",
        "fn helper() {}",
        "#endif",
    ];
    const src = [
        '#include "math"',
        "#ifdef ATMOSPHERE",
        "  let a = 1.0;",
        "#else",
        "  let a = 2.0;",
        "#endif",
        "use_helper();",
    ];
    const options = { includes: { math: math.join( "\n" ) } };
    const expected = run( src.join( "\n" ), options );

    expect( run( src.join( eol ), { includes: { math: math.join( eol ) } } ) ).toBe( expected );
    expect( body( expected ) ).toEqual( [ "fn helper() {}", "let a = 2.0;", "use_helper();" ] );
} );


test( "a circular #include throws", () => {
    const includes = { a: '#include "b"', b: '#include "a"' };
    expect( () => run( '#include "a"', { includes } ) )
        .toThrow( new RegExp( "circular #include" ) );
} );


test( "a missing #include throws", () => {
    expect( () => run( '#include "missing"' ) ).toThrow( new RegExp( "not found" ) );
} );


// 名前が Object.prototype にあっても、登録した #include だけを引く
test( "an #include named after an Object.prototype member is reported as not found", () => {
    expect( () => run( '#include "constructor"' ) ).toThrow( "#include 'constructor' not found" );
} );


// GLSL の整数は 10 進・8 進・16 進で、符号なしの接尾辞 u を付けられる
test.each( [
    [ "#if 0x10 == 16" ],
    [ "#if 0X1f == 31" ],
    [ "#if 010 == 8" ],
    [ "#if 16u == 16" ],
    [ "#if 0x10u == 16" ],
] )( "%s keeps its body, reading the integer as GLSL does", condition => {
    expect( body( run( [ condition, "kept();", "#endif" ].join( "\n" ) ) ) ).toEqual( [ "kept();" ] );
} );


test( "an unterminated #if throws", () => {
    expect( () => run( "#ifdef X\na();" ) ).toThrow( new RegExp( "unterminated #if" ) );
} );


test( "an #endif or #else without #if throws", () => {
    expect( () => run( "#endif" ) ).toThrow( new RegExp( "#endif without #if" ) );
    expect( () => run( "#else" ) ).toThrow( new RegExp( "#else without #if" ) );
} );


test( "an unknown directive throws", () => {
    expect( () => run( "#nonsense" ) ).toThrow( new RegExp( "unknown preprocessor directive" ) );
} );


test( "#version and #precision pass through unchanged", () => {
    // 言語処理系が解釈するので、プリプロセッサは残すだけ。
    const out = run( "#version 300 es\nprecision highp float;" );
    expect( out.split( "\n" )[0] ).toBe( "#version 300 es" );
} );


test( "a directive with a trailing comment is handled", () => {
    const src = "#ifdef X  // 大気あり\na();\n#endif // X";
    expect( body( run( src, { defines: { X: "" } } ) ) ).toEqual( [ "a();" ] );
} );

test( "a macro call inside a line comment is ignored", () => {
    const src = "#define F(x) (x)\nlet v = F(2); // F(a, b)";
    expect( body( run( src ) ) ).toEqual( [ "let v = (2);" ] );
} );


test( "nested block comments hide directives without moving the remaining source lines", () => {
    const src = [
        "/* outer",
        "/* inner */",
        '#include "missing.wgsl"',
        "#if 1 / 0",
        "*/ #define VALUE 2",
        "let v = VALUE;",
    ].join( "\n" );

    expect( run( src ).split( "\n" ).map( line => line.trim() ) )
        .toEqual( [ "", "", "", "", "", "let v = 2;" ] );
} );


test( "a block comment keeps adjacent tokens separate", () => {
    expect( body( run( "let/* separator */v = 2;" ) )[0] ).toMatch( /^let\s+v = 2;$/ );
} );


test( "a block comment after the macro name separates it from the replacement", () => {
    const src = "#define SCALE/* separator */(1.0)\nlet v = SCALE;";
    expect( body( run( src ) ) ).toEqual( [ "let v = (1.0);" ] );
} );


test( "an unterminated block comment reports the opening line", () => {
    expect( () => run( "let v = 2;\n/* outer\n/* inner */" ) )
        .toThrow( "unterminated block comment at test:2" );
} );


test.each( [ '"fixture/*/entry.wgsl"', "<fixture/*/entry.wgsl>" ] )( "#include treats %s as a path", path => {
    expect( body( run( `#include ${path} // comment`, { includes: { "fixture/*/entry.wgsl": "included();" } } ) ) )
        .toEqual( [ "included();" ] );
} );


// 期待値は GLSL ES 3.00 §3.4 の演算子 (C と同じ優先順位。割り算は 0 の方向へ切り捨てる) から書いたもの
const IF_EXPRESSIONS = [
    [ "1 < 2",            true  ],
    [ "2 < 1",            false ],
    [ "2 <= 2",           true  ],
    [ "3 <= 2",           false ],
    [ "3 >= 3",           true  ],
    [ "2 >= 3",           false ],
    [ "1 + 2 == 3",       true  ],
    [ "5 - 2 == 3",       true  ],
    [ "2 * 3 == 6",       true  ],
    [ "7 / 2 == 3",       true  ],
    [ "-7 / 2 == -3",     true  ],
    [ "7 % 3 == 1",       true  ],
    [ "-1 < 0",           true  ],
    [ "+1 == 1",          true  ],
    [ "2 + 3 * 4 == 14",  true  ],
    [ "(2 + 3) * 4 == 20", true  ],
    [ "0 && 8 / 0 > 1",    false ],
    [ "1 || 8 % 0 > 1",    true  ],
    [ "1 || (1 && 8 / 0)", true  ],
];


test.each( IF_EXPRESSIONS )( "#if %s evaluates to %s when deciding whether to keep its body", ( expression, kept ) => {
    const src = `#if ${expression}\nyes();\n#endif`;
    expect( body( run( src ) ) ).toEqual( kept ? [ "yes();" ] : [] );
} );


const MALFORMED_DIRECTIVES = [
    [ "#if 1 / 0",    "division by zero in #if at test:1" ],
    [ "#if 1 % 0",    "division by zero in #if at test:1" ],
    [ "#if 1 && 1 / 0", "division by zero in #if at test:1" ],
    [ "#if 0 || 1 % 0", "division by zero in #if at test:1" ],
    [ "#if 1 || (2", "')' expected in #if at test:1" ],
    [ "#if 0 && )", "unexpected ')' in #if at test:1" ],
    [ "#if (1",       "')' expected in #if at test:1" ],
    [ "#if",          "incomplete #if expression at test:1" ],
    [ "#if 1 2",      "unexpected '2' in #if at test:1" ],
    [ "#include foo", "malformed #include at test:1" ],
    [ "#define 1x",   "malformed #define at test:1" ],
    [ "#undef 1",     "macro name expected at test:1" ],
];


test.each( MALFORMED_DIRECTIVES )( "the malformed directive '%s' throws with the cause and its line", ( directive, message ) => {
    expect( () => run( `${directive}\n#endif` ) ).toThrow( message );
} );


test( "#undef and #version in an inactive branch neither undefine the macro nor reach the output", () => {
    const src = "#if 0\n#undef A\n#version 300 es\n#endif\n#ifdef A\nkept();\n#endif";
    expect( body( run( src, { defines: { A: "" } } ) ) ).toEqual( [ "kept();" ] );
} );


test( "defined without parentheses tests the macro the same as defined( NAME )", () => {
    const src = "#if defined A && !defined B\nyes();\n#endif";
    expect( body( run( src, { defines: { A: "" } } ) ) ).toEqual( [ "yes();" ] );
    expect( body( run( src, { defines: { A: "", B: "" } } ) ) ).toEqual( [] );
} );


test( "define without a value defines the macro as empty", () => {
    const pp = new ShaderPreprocessor();
    pp.define( "FLAG" );
    expect( pp.isDefined( "FLAG" ) ).toBe( true );
    expect( body( pp.process( "a FLAG b" ) ) ).toEqual( [ "a  b" ] );
} );


test( "process without an origin names the source as <source> in its errors", () => {
    expect( () => new ShaderPreprocessor().process( "#nonsense" ) ).toThrow( "at <source>:1" );
} );


test( "describe with prebuilt GLSL and wgsl_defines and check the GLSL is unchanged byte for byte while the WGSL sees the defines", () => {
    const draw = new BindGroupLayout( 0, [
        { name: "u_draw", binding: 0, kind: BindGroupLayout.Kind.UNIFORM_BUFFER, has_dynamic_offset: true,
          format: new UniformBufferFormat( [ new UniformFormat( "u_opacity", UniformBufferFormat.UniformType.FLOAT ) ] ) },
    ] );
    const textures = new BindGroupLayout( 1, BindGroupLayout.texturePair( "u_image", 0,
                                                                          { visibility: BindGroupLayout.Visibility.FRAGMENT } ) );
    // マテリアルが組み立てた GLSL には、ドライバへ渡す `#define` が含まれる。
    const vertex   = "#version 300 es\n#define LIT\nin vec4 a_position;\nvoid main() { gl_Position = a_position; }\n";
    const fragment = "#version 300 es\n#define LIT\nprecision highp float;\nout vec4 o_color;\nvoid main() { o_color = vec4( 1.0 ); }\n";
    const wgsl = "#ifdef LIT\nconst LIT_ON: u32 = 1u;\n#endif\n";
    const option = RenderPipeline.describe( {
        label: "lit",
        glsl: { vertex, fragment, vertex_version: null, fragment_version: null, shader_constants: false },
        wgsl: { vertex: wgsl + "@vertex fn main() -> @builtin(position) vec4f { return vec4f( 0.0 ); }\n",
                fragment: wgsl + "@fragment fn main() -> @location(0) vec4f { return vec4f( u_draw.u_opacity ); }\n" },
        wgsl_defines: { LIT: "" },
        vertex_buffers: [],
        bind_group_layouts: [ draw, textures ],
        render_state: new RenderState( {} ),
        pass: new RenderPass( { color: [ { format: TextureFormat.Format.RGBA8 } ] } ),
        color_outputs: 1,
    } );

    expect( option.shader.vertex_glsl ).toBe( vertex );
    expect( option.shader.fragment_glsl ).toBe( fragment );
    for ( const stage of [ option.shader.vertex_wgsl, option.shader.fragment_wgsl ] ) {
        expect( stage ).toContain( "const LIT_ON" );
        expect( stage ).toContain( "var<uniform> u_draw" );
        expect( stage ).toContain( "var u_image_sampler" );
    }
    expect( option.color_outputs ).toBe( 1 );
} );


test( "describe without GLSL leaves the GLSL sources out", () => {
    // WebGPU だけで描くディスクリプタ (コピー) は GLSL を持たない
    const option = RenderPipeline.describe( {
        label: "copy",
        wgsl: { vertex: "@vertex fn main() -> @builtin(position) vec4f { return vec4f( 0.0 ); }\n",
                fragment: "@fragment fn main() -> @location(0) vec4f { return vec4f( 0.0 ); }\n" },
        vertex_buffers: [],
        bind_group_layouts: [],
        render_state: new RenderState( {} ),
        pass: new RenderPass( { color: [ { format: TextureFormat.Format.RGBA8 } ] } ),
    } );
    expect( option.shader.vertex_glsl ).toBeUndefined();
    expect( option.shader.fragment_glsl ).toBeUndefined();
    expect( option.shader.fragment_wgsl ).toContain( "@fragment" );
} );


test( "the point sprite and shadow caster includes share one clip space declaration", () => {
    const option = RenderPipeline.describe( {
        label: "clip-space",
        wgsl: {
            vertex: '#include "common/point_sprite.wgsl"\n#include "common/shadow_caster.wgsl"',
            fragment: "",
        },
        vertex_buffers: [],
        bind_group_layouts: [],
        render_state: new RenderState( {} ),
        pass: new RenderPass( { color: [ { format: TextureFormat.Format.RGBA8 } ] } ),
    } );

    expect( option.shader.vertex_wgsl.match( /\bfn mapray_clip_space\b/g ) ).toEqual( [ "fn mapray_clip_space" ] );
} );
