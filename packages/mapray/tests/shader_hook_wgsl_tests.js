// シェーダフックの WGSL 合成を固定する。
//
// WGSL には `gl_Position` も前方宣言も無く、関数の構文も違う (`fn 名( 引数 ) ->
// 戻り値`)。GLSL から自動変換はせず断片を書いた人が両方書く方針なので、
// 合成する側が両方の構文を正しく出すことをここで確かめる。
import Material from "../dist/es/Material";

const GLSL = "glsl";
const WGSL = "wgsl";


/** 色を足すフック。GLSL と WGSL の両方の断片を持つ */
const COLOR_HOOK = {
    name: "base-color",
    vs_decl: `in vec3 a_color;`,
    vs_funcs: [ `vec3 getColor() {
                    return a_color;
                }` ],
    vs_injects: { main: { postamble: `v_color = getColor();` } },

    vs_decl_wgsl: `var<private> v_color : vec3<f32>;`,
    vs_funcs_wgsl: [ `fn getColor() -> vec3<f32> {
                          return a_color;
                      }` ],
    vs_injects_wgsl: { main: { postamble: `v_color = getColor();` } },
};


function build( language, main )
{
    const shader = new Material.ShaderSourceBuilder( language );
    shader.addFunc( Material.Func.fromOption( main, language ), { defInfo: "core" } );
    shader.addHooks( [ COLOR_HOOK ], "vertex_shader" );
    return shader.createSource();
}


test( "GLSL composition is unchanged", () => {
    const source = build( GLSL, [ "void main", [], `` ] );
    expect( source ).toContain( "in vec3 a_color;" );
    // 引数が空のとき既存の文字列形は `(  )` になる。空白は無害なので合わせる
    expect( source ).toMatch( /vec3\s+getColor\(\s*\)\s*\{/ );
    // GLSL は前方宣言を出す
    expect( source ).toMatch( /vec3\s+getColor\(\s*\)\s*;/ );
    expect( source ).toContain( "void main() {" );
    expect( source ).toContain( "v_color = getColor();" );
} );


test( "WGSL composition emits fn syntax and no forward declarations", () => {
    const source = build( WGSL, `fn main() {}` );
    expect( source ).toContain( "var<private> v_color : vec3<f32>;" );
    expect( source ).toContain( "fn getColor() -> vec3<f32> {" );
    expect( source ).toContain( "fn main() {" );
    expect( source ).toContain( "v_color = getColor();" );

    // WGSL に前方宣言は無い。`fn getColor() -> vec3<f32>;` が出てはいけない
    expect( source ).not.toMatch( /fn\s+getColor\s*\([^)]*\)\s*->[^{]*;/ );
    // GLSL の構文が混ざってはいけない
    expect( source ).not.toContain( "vec3 getColor(" );
} );


test( "a WGSL function is parsed from a string", () => {
    const func = Material.Func.fromOption(
        `fn shade( pos : vec3<f32>, k : f32 ) -> vec4<f32> {
             return vec4<f32>( pos * k, 1.0 );
         }`, WGSL );
    expect( func.name ).toBe( "shade" );
    expect( func.returnType ).toBe( "vec4<f32>" );
    expect( func.getOuterCode() ).toContain( "fn shade( pos : vec3<f32>, k : f32 ) -> vec4<f32> {" );
} );


test( "a WGSL function without a return value emits no ->", () => {
    const func = Material.Func.fromOption( `fn touch() { let a = 1.0; }`, WGSL );
    expect( func.returnType ).toBe( "" );
    expect( func.getOuterCode() ).toContain( "fn touch() {" );
    expect( func.getOuterCode() ).not.toContain( "->" );
} );


test( "a hook without a WGSL fragment adds nothing on WebGPU", () => {
    const glsl_only = { name: "glsl-only", vs_decl: `in vec3 a_only;` };
    const shader = new Material.ShaderSourceBuilder( WGSL );
    shader.addFunc( Material.Func.fromOption( `fn main() {}`, WGSL ), { defInfo: "core" } );
    shader.addHooks( [ glsl_only ], "vertex_shader" );
    expect( shader.createSource() ).not.toContain( "a_only" );
} );
