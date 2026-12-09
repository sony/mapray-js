import Material from "../dist/es/Material";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";


// attrib alias 逆引きは parameters 全走査ではなく事前 Map を使う

test( "Material.buildAttribBindNameMap maps shader attrib name to bind key", () => {
    const parameters = new Map();
    // registerVertexAttribute({ name: "a_position", alias_name: "position" }) と同じ
    parameters.set( "position", new Material.VertexAttribute( {
        name: "a_position",
        alias_name: "position",
        type: "vec3",
    } ) );
    parameters.set( "u_color", new Material.Uniform( {
        name: "u_color",
        type: "vec3",
        initialValue: [1, 1, 1],
    } ) );

    const map = Material.buildAttribBindNameMap( parameters );

    // shader 名 a_position → メッシュ側の bind キー "position"
    expect( map.get( "a_position" ) ).toBe( "position" );
    expect( map.has( "u_color" ) ).toBe( false );
} );


test( "Material.buildAttribBindNameMap falls back to the shader name without alias", () => {
    const parameters = new Map();
    parameters.set( "a_normal", new Material.VertexAttribute( {
        name: "a_normal",
        type: "vec3",
    } ) );

    const map = Material.buildAttribBindNameMap( parameters );

    expect( map.get( "a_normal" ) ).toBe( "a_normal" );
} );


// uniform の別名も生成時に解決する。setXxx は全描画の全 uniform を通るため
// (エンジン全体の hot path)、そこに parameters.get + instanceof を載せない。

test( "Material.applyUniformAliases bakes the alias into the location dict", () => {
    const parameters = new Map();
    // registerUniform({ name: "u_color", alias_name: "color" }) と同じ
    parameters.set( "color", new Material.Uniform( {
        name: "u_color",
        alias_name: "color",
        type: "vec3",
        initialValue: [1, 1, 1],
    } ) );

    const dict = { u_color: "LOC_COLOR" };
    Material.applyUniformAliases( dict, parameters );

    // 別名でも実 uniform のロケーションが引ける
    expect( dict.color ).toBe( "LOC_COLOR" );
    // 実名側は残る
    expect( dict.u_color ).toBe( "LOC_COLOR" );
} );


test( "Material.applyUniformAliases leaves aliasless uniforms and attributes alone", () => {
    const parameters = new Map();
    parameters.set( "u_alpha", new Material.Uniform( {
        name: "u_alpha",
        type: "float",
        initialValue: 1,
    } ) );
    parameters.set( "position", new Material.VertexAttribute( {
        name: "a_position",
        alias_name: "position",
        type: "vec3",
    } ) );

    const dict = { u_alpha: "LOC_ALPHA", a_position: "LOC_POS" };
    Material.applyUniformAliases( dict, parameters );

    expect( Object.keys( dict ).sort() ).toEqual( [ "a_position", "u_alpha" ] );
} );


test( "Material.applyUniformAliases maps an alias of an inactive uniform to undefined", () => {
    const parameters = new Map();
    parameters.set( "color", new Material.Uniform( {
        name: "u_color",
        alias_name: "color",
        type: "vec3",
        initialValue: [1, 1, 1],
    } ) );

    // シェーダが u_color を使っていない (最適化で消えた) ケース
    const dict = {};
    Material.applyUniformAliases( dict, parameters );

    expect( dict.color ).toBeUndefined();
} );


// setXxx が別名でも実名でも正しいロケーションへ届くことを Material 越しに固定する
// (_getUniformLocation は parameters を引かずロケーション辞書だけを見る)。

function createMaterialStub()
{
    const stub = createGLStub();
    const locations = { u_alpha: "LOC_ALPHA", u_color: "LOC_COLOR" };
    const names = Object.keys( locations );

    stub.gl.getProgramParameter = ( _program, pname ) => {
        if ( pname === stub.gl.LINK_STATUS ) return true;
        if ( pname === stub.gl.ACTIVE_UNIFORMS ) return names.length;
        return 0;
    };
    stub.gl.getActiveUniform = ( _program, i ) => ( { name: names[i], type: 0, size: 1 } );
    stub.gl.getUniformLocation = ( _program, name ) => locations[name] ?? null;

    const material = new Material( createGLEnvStub( stub ), "vs", "fs" );
    return { stub, material };
}


test( "Material.setXxx resolves both the shader uniform name and its alias", () => {
    const { stub, material } = createMaterialStub();
    material.registerUniform( {
        name: "u_color",
        alias_name: "color",
        type: "vec3",
        initialValue: [0, 0, 0],
    } );
    stub.clear();

    material.setFloat( "u_alpha", 0.5 );
    material.setVector3( "color", new Float32Array( [1, 2, 3] ) );

    expect( stub.of( "uniform1f" ).map( c => c.args[0] ) ).toEqual( [ "LOC_ALPHA" ] );
    expect( stub.of( "uniform3fv" ).map( c => c.args[0] ) ).toEqual( [ "LOC_COLOR" ] );
} );


test( "Material.setXxx skips uniforms the shader does not expose", () => {
    const { stub, material } = createMaterialStub();
    stub.clear();

    material.setFloat( "u_missing", 1.0 );

    expect( stub.of( "uniform1f" ).length ).toBe( 0 );
} );


test( "Material.applyUniformAliases maps an alias of an array uniform to its elements", () => {
    const parameters = new Map();
    parameters.set( "colors", new Material.Uniform( {
        name: "u_colors",
        alias_name: "colors",
        type: "vec3",
        initialValue: [1, 1, 1],
    } ) );

    // 配列の uniform は ACTIVE_UNIFORMS に "u_colors[0]" として現れ、辞書には要素ごとに入る
    const dict = { "u_colors[0]": "LOC_0", "u_colors[1]": "LOC_1" };
    Material.applyUniformAliases( dict, parameters );

    expect( dict.colors ).toBe( "LOC_0" );
    expect( dict["colors[0]"] ).toBe( "LOC_0" );
    expect( dict["colors[1]"] ).toBe( "LOC_1" );
} );


test( "Material.setXxx reaches every element of an array uniform", () => {
    const stub = createGLStub();
    const locations = { "u_values[0]": "LOC_V0", "u_values[1]": "LOC_V1" };

    stub.gl.getProgramParameter = ( _program, pname ) => {
        if ( pname === stub.gl.LINK_STATUS ) return true;
        if ( pname === stub.gl.ACTIVE_UNIFORMS ) return 1;
        return 0;
    };
    stub.gl.getActiveUniform = () => ( { name: "u_values[0]", type: 0, size: 2 } );
    stub.gl.getUniformLocation = ( _program, name ) => locations[name] ?? null;

    const material = new Material( createGLEnvStub( stub ), "vs", "fs" );
    stub.clear();

    material.setFloat( "u_values[1]", 0.25 );

    expect( stub.of( "uniform1f" ).map( c => c.args ) ).toEqual( [ [ "LOC_V1", 0.25 ] ] );
} );
