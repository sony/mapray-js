// ShaderConstants のプリアンブル (#define 宣言列) をシェーダソースへ挿入する位置と、#line ディレクティブによる行番号の維持を検証する。
import { insertShaderConstantsPreamble, shaderConstantsPreamble } from "../dist/es/ShaderConstants";

const P = shaderConstantsPreamble();

describe( "shaderConstantsPreamble", () => {

    const lines = shaderConstantsPreamble().split( "\n" );

    test( "writes a float constant with its decimal digits", () => {
        expect( lines ).toContain( "#define MAPRAY_PBR_NEUTRAL_EXPOSURE_MATCH 0.8088" );
        expect( lines ).toContain( "#define MAPRAY_PBR_NEUTRAL_START 0.76" );
    } );

    test( "rounds the binary tail of a computed constant to 12 significant digits", () => {
        expect( lines ).toContain( "#define MAPRAY_ACES_INPUT_MAT_INV mat3( 1.76474097204, -0.147027852032, -0.0363368301184, -0.675777678244, 1.16025151171, -0.16243643691, -0.0889632937918, -0.0132236596797, 1.19877326703 )" );
    } );

    test( "writes an array of 3 floats as a vec3 and adds a decimal point to a whole number", () => {
        expect( lines ).toContain( "#define MAPRAY_MOONLIGHT_TINT vec3( 0.66, 0.78, 1.0 )" );
    } );

    test( "writes an array of 2 whole numbers as a vec2 of floats", () => {
        expect( lines ).toContain( "#define MAPRAY_TRANSMITTANCE_LUT_SIZE vec2( 256.0, 64.0 )" );
    } );

    test( "writes an array of 9 numbers as a mat3", () => {
        expect( lines ).toContain( "#define MAPRAY_ACES_INPUT_MAT mat3( 0.59719, 0.076, 0.0284, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777 )" );
    } );

} );

describe( "insertShaderConstantsPreamble", () => {

    test( "inserts right after a #version on the first line", () => {
        expect( insertShaderConstantsPreamble( "#version 300 es\nvoid main() {}\n" ) )
            .toBe( "#version 300 es\n" + P + "#line 2\nvoid main() {}\n" );
    } );

    test( "accepts spaces between # and version", () => {
        expect( insertShaderConstantsPreamble( "  #  version 300 es\nvoid main() {}\n" ) )
            .toBe( "  #  version 300 es\n" + P + "#line 2\nvoid main() {}\n" );
    } );

    test( "skips a block comment before #version on the same line", () => {
        expect( insertShaderConstantsPreamble( "/* license */ #version 300 es\nvoid main() {}\n" ) )
            .toBe( "/* license */ #version 300 es\n" + P + "#line 2\nvoid main() {}\n" );
    } );

    test( "skips line comments on earlier lines and resumes at the line after #version", () => {
        const src = "// a\n\n// b\n#version 100\nvoid main() {}\n";
        expect( insertShaderConstantsPreamble( src ) )
            .toBe( "// a\n\n// b\n#version 100\n" + P + "#line 5\nvoid main() {}\n" );
    } );

    test( "counts the lines of a multi-line block comment before #version", () => {
        const src = "/*\n * license\n */\n#version 100\nvoid main() {}\n";
        expect( insertShaderConstantsPreamble( src ) )
            .toBe( "/*\n * license\n */\n#version 100\n" + P + "#line 5\nvoid main() {}\n" );
    } );

    test( "skips block comments between # and version, including one that spans lines", () => {
        expect( insertShaderConstantsPreamble( "#/**/version 100\nvoid main() {}\n" ) )
            .toBe( "#/**/version 100\n" + P + "#line 2\nvoid main() {}\n" );
        expect( insertShaderConstantsPreamble( "#/*\n*/version 100\nvoid main() {}\n" ) )
            .toBe( "#/*\n*/version 100\n" + P + "#line 3\nvoid main() {}\n" );
    } );

    test( "inserts after a block comment that continues from the #version line", () => {
        const src = "#version 100 /* a\n * b */\nvoid main() {}\n";
        expect( insertShaderConstantsPreamble( src ) )
            .toBe( "#version 100 /* a\n * b */\n" + P + "#line 3\nvoid main() {}\n" );
    } );

    test( "follows a line continuation in #version and stops at a line comment", () => {
        expect( insertShaderConstantsPreamble( "#version \\\n100\nvoid main() {}\n" ) )
            .toBe( "#version \\\n100\n" + P + "#line 3\nvoid main() {}\n" );
        expect( insertShaderConstantsPreamble( "#version 100 // a /*\nvoid main() {}\n" ) )
            .toBe( "#version 100 // a /*\n" + P + "#line 2\nvoid main() {}\n" );
    } );

    test( "keeps CRLF line endings and counts them as lines", () => {
        const src = "// a\r\n\r\n#version 100\r\nvoid main() {}\r\n";
        expect( insertShaderConstantsPreamble( src ) )
            .toBe( "// a\r\n\r\n#version 100\r\n" + P + "#line 4\nvoid main() {}\r\n" );
    } );

    test( "treats a lone CR as a line break before and after #version", () => {
        expect( insertShaderConstantsPreamble( "// license\r#version 100\rvoid main() {}\r" ) )
            .toBe( "// license\r#version 100\n" + P + "#line 3\nvoid main() {}\r" );
        expect( insertShaderConstantsPreamble( "#version 100\rvoid main() {}\r" ) )
            .toBe( "#version 100\n" + P + "#line 2\nvoid main() {}\r" );
    } );

    test( "puts the preamble first when there is no #version", () => {
        const src = "// a\nprecision highp float;\nvoid main() {}\n";
        expect( insertShaderConstantsPreamble( src ) ).toBe( P + "#line 1\n" + src );
    } );

    test( "does not take #version inside a comment or after code", () => {
        expect( insertShaderConstantsPreamble( "// #version 300 es\nvoid main() {}\n" ) )
            .toBe( P + "#line 1\n// #version 300 es\nvoid main() {}\n" );
        expect( insertShaderConstantsPreamble( "#define X 1\n#version 300 es\n" ) )
            .toBe( P + "#line 1\n#define X 1\n#version 300 es\n" );
    } );

    test( "adds a newline when #version is the last line without one", () => {
        expect( insertShaderConstantsPreamble( "#version 300 es" ) )
            .toBe( "#version 300 es\n" + P + "#line 2\n" );
    } );

    test( "does not take an identifier that starts with version", () => {
        expect( insertShaderConstantsPreamble( "#versionX\n" ) ).toBe( P + "#line 1\n#versionX\n" );
    } );

} );
