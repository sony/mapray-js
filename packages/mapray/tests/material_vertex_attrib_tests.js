// GLEnv.enableAndDisableVertexAttribArray は前回と今回の昇順リストをマージ走査するため、昇順でない配列を渡すと食い違う。
// location は getActiveAttrib の列挙順 (ドライバ依存) で集まり、開発機 (Apple M2 Pro / ANGLE Metal) は昇順を返すので browser-test では露見しない。
import Material from "../dist/es/Material";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";


function createMaterial( attribs )
{
    const stub = createGLStub();

    stub.gl.getProgramParameter = ( _program, pname ) => {
        if ( pname === stub.gl.LINK_STATUS ) return true;
        if ( pname === stub.gl.ACTIVE_ATTRIBUTES ) return attribs.length;
        return 0;  // ACTIVE_UNIFORMS
    };
    stub.gl.getActiveAttrib = ( _program, i ) => (
        { name: attribs[i].name, type: stub.gl[attribs[i].gl_type ?? "FLOAT"], size: 1 }
    );
    stub.gl.getAttribLocation = ( _program, name ) => {
        const found = attribs.find( a => a.name === name );
        return found ? found.location : -1;
    };

    const glenv = createGLEnvStub( stub );

    return { stub, glenv, material: new Material( glenv, "vs", "fs" ) };
}


/** 名前の集合を mesh 側の束縛情報辞書にする */
function meshAttribs( names )
{
    const dict = {};
    for ( const name of names ) {
        dict[name] = {
            buffer: {},
            num_components: 3,
            component_type: 0x1406,  // FLOAT
            normalized: false,
            byte_stride: 0,
            byte_offset: 0,
        };
    }
    return dict;
}


/** enable / disable の呼び出し列を再生して、いま有効な location の集合を得る */
function enabledLocations( stub )
{
    const enabled = new Set();
    for ( const call of stub.calls ) {
        if ( call.name === "enableVertexAttribArray" ) enabled.add( call.args[0] );
        else if ( call.name === "disableVertexAttribArray" ) enabled.delete( call.args[0] );
    }
    return [ ...enabled ].sort( ( a, b ) => a - b );
}


// 非昇順に列挙するドライバを模す (a_texcoord=5, a_position=0, a_normal=3)。
const UNSORTED_ATTRIBS = [
    { name: "a_texcoord", location: 5 },
    { name: "a_position", location: 0 },
    { name: "a_normal",   location: 3 },
];


test( "Material.bindVertexAttribs hands GLEnv the locations in ascending order", () => {
    const { glenv, material } = createMaterial( UNSORTED_ATTRIBS );
    const passed = [];
    glenv.enableAndDisableVertexAttribArray = locations => { passed.push( [ ...locations ] ); };

    material.bindVertexAttribs( meshAttribs( [ "a_position", "a_normal", "a_texcoord" ] ) );

    expect( passed.length ).toBe( 1 );
    expect( passed[0] ).toEqual( [ 0, 3, 5 ] );
} );


// 非昇順のままだと差分走査が要求中の location まで disable し、属性が無効のまま draw される。
test( "GLEnv keeps the enabled set correct across a growing and shrinking bind sequence", () => {
    const { stub, material } = createMaterial( UNSORTED_ATTRIBS );

    const sequence = [
        { names: [ "a_texcoord" ],                              expected: [ 5 ] },
        { names: [ "a_position", "a_texcoord" ],                expected: [ 0, 5 ] },
        { names: [ "a_normal" ],                                expected: [ 3 ] },
        { names: [ "a_position", "a_normal", "a_texcoord" ],    expected: [ 0, 3, 5 ] },
        { names: [ "a_position" ],                              expected: [ 0 ] },
    ];

    for ( const step of sequence ) {
        material.bindVertexAttribs( meshAttribs( step.names ) );
        expect( enabledLocations( stub ) ).toEqual( step.expected );
    }
} );


// 整数属性 (ivec / uvec) は vertexAttribIPointer で束縛する。vertexAttribPointer で束縛すると
// シェーダには整数が浮動小数点として変換されて渡る。
test.each( [ "INT_VEC2", "INT_VEC3", "INT_VEC4", "UNSIGNED_INT_VEC2", "UNSIGNED_INT_VEC3", "UNSIGNED_INT_VEC4" ] )(
    "Material.bindVertexAttribs binds a %s attribute with vertexAttribIPointer", ( gl_type ) => {
        const { stub, material } = createMaterial( [ { name: "a_ids", location: 1, gl_type } ] );
        const mesh = meshAttribs( [ "a_ids" ] );
        mesh["a_ids"].component_type = stub.gl.UNSIGNED_INT;

        material.bindVertexAttribs( mesh );

        expect( stub.calls.filter( c => c.name === "vertexAttribIPointer" ).length ).toBe( 1 );
        expect( stub.calls.filter( c => c.name === "vertexAttribPointer" ).length ).toBe( 0 );
    } );
