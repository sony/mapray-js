import { WebGL2VertexAttribs } from "../dist/es/gpu/webgl2/index";


function fakeGL()
{
    const gl = { calls: [] };
    for ( const fn of [ "enableVertexAttribArray", "disableVertexAttribArray", "vertexAttribDivisor", "bindVertexArray" ] ) {
        gl[fn] = ( ...args ) => gl.calls.push( [ fn, ...args ] );
    }
    return gl;
}


test( "only the changes of enable and disable are sent", () => {
    const gl = fakeGL();
    const attribs = new WebGL2VertexAttribs( gl );

    attribs.set( [ 0, 1, 2 ] );
    expect( gl.calls ).toEqual( [
        [ "enableVertexAttribArray", 0 ],
        [ "enableVertexAttribArray", 1 ],
        [ "enableVertexAttribArray", 2 ],
    ] );

    gl.calls.length = 0;
    attribs.set( [ 0, 1, 2 ] );
    expect( gl.calls ).toEqual( [] );

    gl.calls.length = 0;
    attribs.set( [ 0, 2, 3 ] );
    expect( gl.calls ).toEqual( [
        [ "disableVertexAttribArray", 1 ],
        [ "enableVertexAttribArray", 3 ],
    ] );
} );


test( "set does not keep the given array, so later writes by the caller have no effect", () => {
    // 描画ごとに配列を作り直さないため内部でコピーする。参照を持つと次の描画で崩れる
    const gl = fakeGL();
    const attribs = new WebGL2VertexAttribs( gl );

    const required = [ 0, 1 ];
    attribs.set( required );
    required.length = 0;
    required.push( 5 );

    gl.calls.length = 0;
    attribs.set( [ 0, 1 ] );
    expect( gl.calls ).toEqual( [] );
} );


test( "a divisor is sent only when it changes", () => {
    const gl = fakeGL();
    const attribs = new WebGL2VertexAttribs( gl );

    // 一度も設定していない location は、0 でも 1 回は送る (構築前の GL は不明)
    attribs.setDivisor( 0, 0 );
    expect( gl.calls ).toEqual( [ [ "vertexAttribDivisor", 0, 0 ] ] );

    gl.calls.length = 0;
    attribs.setDivisor( 0, 0 );
    attribs.setDivisor( 0, 0 );
    expect( gl.calls ).toEqual( [] );

    attribs.setDivisor( 0, 1 );
    expect( gl.calls ).toEqual( [ [ "vertexAttribDivisor", 0, 1 ] ] );
    expect( attribs.divisorOf( 0 ) ).toBe( 1 );

    // location ごとに独立
    gl.calls.length = 0;
    attribs.setDivisor( 1, 1 );
    attribs.setDivisor( 1, 1 );
    expect( gl.calls ).toEqual( [ [ "vertexAttribDivisor", 1, 1 ] ] );
} );


test( "after invalidate a known divisor is resent once and then skipped", () => {
    const gl = fakeGL();
    const attribs = new WebGL2VertexAttribs( gl );
    attribs.setDivisor( 2, 0 );
    attribs.invalidate();

    gl.calls.length = 0;
    attribs.setDivisor( 2, 0 );
    attribs.setDivisor( 2, 0 );
    expect( gl.calls ).toEqual( [ [ "vertexAttribDivisor", 2, 0 ] ] );
} );


test( "set and setDivisor throw while a non-default VAO is bound", () => {
    // 既定以外の VAO に書き込むと、その VAO の状態も、既定の VAO を対象とするキャッシュも正しく維持できない。
    const gl = fakeGL();
    const attribs = new WebGL2VertexAttribs( gl );
    const vao = {};

    attribs.bindVertexArray( vao );
    expect( () => attribs.set( [ 0 ] ) ).toThrow( "default VAO" );
    expect( () => attribs.setDivisor( 0, 1 ) ).toThrow( "default VAO" );
    expect( gl.calls ).toEqual( [ [ "bindVertexArray", vao ] ] );

    attribs.bindVertexArray( null );
    attribs.set( [ 0 ] );
    attribs.setDivisor( 0, 1 );
    expect( gl.calls.slice( 1 ) ).toEqual( [
        [ "bindVertexArray", null ],
        [ "enableVertexAttribArray", 0 ],
        [ "vertexAttribDivisor", 0, 1 ],
    ] );
} );


test( "invalidate forgets divisors, rebinds the default VAO and keeps the enabled locations", () => {
    const gl = fakeGL();
    const attribs = new WebGL2VertexAttribs( gl );
    attribs.set( [ 0, 3 ] );
    attribs.setDivisor( 3, 1 );
    attribs.bindVertexArray( {} );

    gl.calls.length = 0;
    attribs.invalidate();
    expect( gl.calls ).toEqual( [ [ "bindVertexArray", null ] ] );
    expect( attribs.divisorOf( 3 ) ).toBeUndefined();
    expect( attribs.enabled_locations ).toEqual( [ 0, 3 ] );

    // 記録が不明なので、同じ値でも送り直す。有効化は記録どおりなので送らない
    gl.calls.length = 0;
    attribs.setDivisor( 3, 1 );
    attribs.set( [ 0, 3 ] );
    expect( gl.calls ).toEqual( [ [ "vertexAttribDivisor", 3, 1 ] ] );
} );
