import { UniformBufferFormat, UniformFormat } from "../dist/es/gpu/index";
import { WebGL2UniformWriter, WebGL2UniformWriterCache } from "../dist/es/gpu/webgl2/index";

const T = UniformBufferFormat.UniformType;


function fakeGL()
{
    const gl = { calls: [], locations: {} };
    gl.getUniformLocation = ( program, name ) => gl.locations[name] ?? null;
    for ( const fn of [ "uniform1f", "uniform1i", "uniform1ui", "uniform2fv", "uniform3fv",
                        "uniform4fv", "uniformMatrix4fv", "uniform2iv", "uniform3iv", "uniform4iv" ] ) {
        // 転送先は型付き配列そのものなので、呼ばれた時点の値を控える
        gl[fn] = ( location, ...args ) => gl.calls.push( [ fn, ...args.map(
            a => ( a && a.length !== undefined ) ? "<array>" : a ) ] );
    }
    gl.uniformMatrix3fv = ( location, transpose, data, ...rest ) =>
        gl.calls.push( [ "uniformMatrix3fv", transpose, Array.from( data ), ...rest ] );
    return gl;
}


/** `decls` から format と、名前ごとに全ロケーションを持つ writer を作る */
function build( decls )
{
    const format = new UniformBufferFormat( decls.map( ( [ name, type, count ] ) =>
        new UniformFormat( name, type, count ?? 0 ) ) );
    const gl = fakeGL();
    for ( const [ name ] of decls ) gl.locations[name] = { name };

    const words = format.byte_size >> 2;
    const buffer = new ArrayBuffer( format.byte_size );
    const views = { f32: new Float32Array( buffer ), i32: new Int32Array( buffer ) };

    return { gl, format, views, words, writer: new WebGL2UniformWriter( gl, {}, format ) };
}


function send( t )
{
    t.gl.calls.length = 0;
    t.writer.write( t.views.f32, t.views.i32 );
    return t.gl.calls;
}


test( "the first write sends even a value of 0 because the GL value before construction is unknown", () => {
    // writer を再生成する使い方があるので、一度も送っていない uniform は必ず送る。
    // 省くと前の writer が入れた値が残ったまま描いてしまう
    const t = build([ [ "u_a", T.FLOAT ], [ "u_b", T.VEC3 ], [ "u_m", T.MAT4 ] ]);
    expect( send( t ).map( c => c[0] ) )
        .toEqual( [ "uniform1f", "uniform3fv", "uniformMatrix4fv" ] );

    expect( send( t ) ).toEqual( [] );
} );


test( "a recreated writer sends the same values again", () => {
    const t = build([ [ "u_a", T.FLOAT ] ]);
    const a = t.format.get( "u_a" ).byte_offset >> 2;
    t.views.f32[a] = 1.0;
    expect( send( t ) ).toHaveLength( 1 );
    expect( send( t ) ).toEqual( [] );

    const again = new WebGL2UniformWriter( t.gl, {}, t.format );
    t.gl.calls.length = 0;
    again.write( t.views.f32, t.views.i32 );
    expect( t.gl.calls ).toEqual( [ [ "uniform1f", 1.0 ] ] );
} );


test( "only the uniforms whose values changed are sent", () => {
    const t = build([ [ "u_a", T.FLOAT ], [ "u_b", T.FLOAT ], [ "u_c", T.FLOAT ] ]);
    const a = t.format.get( "u_a" ).byte_offset >> 2;
    const b = t.format.get( "u_b" ).byte_offset >> 2;

    t.views.f32[a] = 1.5;
    t.views.f32[b] = 2.5;
    expect( send( t ) ).toEqual( [ [ "uniform1f", 1.5 ], [ "uniform1f", 2.5 ], [ "uniform1f", 0 ] ] );

    expect( send( t ) ).toEqual( [] );

    t.views.f32[b] = 9.0;
    expect( send( t ) ).toEqual( [ [ "uniform1f", 9.0 ] ] );
} );


test( "the comparison is bitwise, so -0 and +0 are sent as different values", () => {
    // f32 の `===` では -0 === +0 になる。1.0/x の符号が変わるので同一視できない
    const t = build([ [ "u_a", T.FLOAT ] ]);
    const a = t.format.get( "u_a" ).byte_offset >> 2;

    t.views.f32[a] = 1.0;
    expect( send( t ) ).toHaveLength( 1 );   // 初回
    t.views.f32[a] = -0.0;
    expect( send( t ) ).toHaveLength( 1 );
    t.views.f32[a] = 0.0;
    expect( send( t ) ).toEqual( [ [ "uniform1f", 0 ] ] );
} );


test( "a multi-element uniform is sent whole when any one word differs", () => {
    const t = build([ [ "u_m", T.MAT4 ] ]);
    const m = t.format.get( "u_m" ).byte_offset >> 2;

    t.views.f32.fill( 1.0, m, m + 16 );
    expect( send( t ) ).toEqual( [ [ "uniformMatrix4fv", false, "<array>", m, 16 ] ] );
    expect( send( t ) ).toEqual( [] );

    t.views.f32[m + 15] = 2.0;   // 最後の 1 ワードだけ
    expect( send( t ) ).toHaveLength( 1 );
} );


test( "writeNames looks only at the named uniforms and does not remember the others", () => {
    const t = build([ [ "u_a", T.FLOAT ], [ "u_b", T.FLOAT ] ]);
    const a = t.format.get( "u_a" ).byte_offset >> 2;
    const b = t.format.get( "u_b" ).byte_offset >> 2;

    t.views.f32[a] = 1.0;
    t.views.f32[b] = 2.0;
    t.gl.calls.length = 0;
    t.writer.writeNames( t.views.f32, t.views.i32, { u_a: 0 } );
    expect( t.gl.calls ).toEqual( [ [ "uniform1f", 1.0 ] ] );

    // u_b はまだ送っていないので、次の全量送信で出る
    expect( send( t ) ).toEqual( [ [ "uniform1f", 2.0 ] ] );
} );


test( "a uniform removed by linking (null location) is not sent", () => {
    const t = build([ [ "u_a", T.FLOAT ], [ "u_b", T.FLOAT ] ]);
    t.gl.locations["u_a"] = null;
    const writer = new WebGL2UniformWriter( t.gl, {}, t.format );
    const b = t.format.get( "u_b" ).byte_offset >> 2;

    t.views.f32.fill( 7.0 );
    t.gl.calls.length = 0;
    writer.write( t.views.f32, t.views.i32 );
    expect( t.gl.calls ).toEqual( [ [ "uniform1f", 7.0 ] ] );
    void b;
} );


test( "integer uniforms are also skipped by the bitwise comparison", () => {
    const t = build([ [ "u_i", T.INT ], [ "u_iv", T.IVEC3 ] ]);
    const i = t.format.get( "u_i" ).byte_offset >> 2;
    const iv = t.format.get( "u_iv" ).byte_offset >> 2;

    t.views.i32[i] = 3;
    t.views.i32[iv] = 4;
    expect( send( t ) ).toEqual( [ [ "uniform1i", 3 ], [ "uniform3iv", "<array>", iv, 3 ] ] );
    expect( send( t ) ).toEqual( [] );
} );


test( "an array is sent at once with srcOffset", () => {
    const t = build([ [ "u_v", T.VEC4, 3 ] ]);
    const v = t.format.get( "u_v" ).byte_offset >> 2;

    t.views.f32[v + 8] = 5.0;
    expect( send( t ) ).toEqual( [ [ "uniform4fv", "<array>", v, 12 ] ] );
    expect( send( t ) ).toEqual( [] );
} );


test( "no views are allocated (subarray is not used)", () => {
    // 描画ループでのオブジェクト確保を禁じているため、転送は元の配列 +
    // srcOffset/srcLength で行う。渡された配列がブロック全体であることで確かめる
    const t = build([ [ "u_b", T.VEC3 ] ]);
    const b = t.format.get( "u_b" ).byte_offset >> 2;
    t.views.f32[b] = 1.0;

    const seen = [];
    t.gl.uniform3fv = ( location, data, at, n ) => seen.push( { same: data === t.views.f32, at, n } );
    t.writer.write( t.views.f32, t.views.i32 );
    expect( seen ).toEqual( [ { same: true, at: b, n: 3 } ] );
} );


test( "writeIndex sends one uniform and calls GL only when its value changed", () => {
    // 描画時に個別に決まる uniform を、名前の辞書を作らずに送る。
    const t = build([ [ "u_a", T.FLOAT ], [ "u_m", T.MAT4 ], [ "u_i", T.INT ] ]);
    const a = t.format.get( "u_a" );
    const i = t.format.get( "u_i" );

    t.views.f32[a.byte_offset >> 2] = 1.5;
    t.gl.calls.length = 0;
    t.writer.writeIndex( t.views.f32, t.views.i32, a.index );
    expect( t.gl.calls ).toEqual( [ [ "uniform1f", 1.5 ] ] );

    t.gl.calls.length = 0;
    t.writer.writeIndex( t.views.f32, t.views.i32, a.index );
    expect( t.gl.calls ).toEqual( [] );

    t.views.f32[a.byte_offset >> 2] = 2.5;
    t.writer.writeIndex( t.views.f32, t.views.i32, a.index );
    expect( t.gl.calls ).toEqual( [ [ "uniform1f", 2.5 ] ] );

    t.views.i32[i.byte_offset >> 2] = 4;
    t.gl.calls.length = 0;
    t.writer.writeIndex( t.views.f32, t.views.i32, i.index );
    expect( t.gl.calls ).toEqual( [ [ "uniform1i", 4 ] ] );

    // 送っていない u_m の値は覚えない。次の全量送信で出る
    expect( send( t ).map( c => c[0] ) ).toEqual( [ "uniformMatrix4fv" ] );
} );


// 領域を渡す write の省略。大気ブロックはフレームに 1 回しか書かれないのに、
// バインドグループが描画ごとに write を呼ぶので全 uniform の比較が積み上がる


/** 動的バッファの領域と同じ形。write が見るのは同一性と世代だけ */
function allocation( t )
{
    return { byte_offset: 0, f32: t.views.f32, i32: t.views.i32, generation: 0 };
}


test( "sending the same range with the same generation again compares nothing", () => {
    const t = build([ [ "u_a", T.FLOAT ] ]);
    const a = t.format.get( "u_a" ).byte_offset >> 2;
    const region = allocation( t );

    t.views.f32[a] = 1.0;
    t.gl.calls.length = 0;
    t.writer.write( t.views.f32, t.views.i32, 0, region );
    expect( t.gl.calls ).toEqual( [ [ "uniform1f", 1.0 ] ] );

    // 世代を変えずに内容を書き換え、値の比較が省かれることを確かめる。
    t.views.f32[a] = 2.0;
    t.gl.calls.length = 0;
    t.writer.write( t.views.f32, t.views.i32, 0, region );
    expect( t.gl.calls ).toEqual( [] );
} );


test( "a raised generation sends again even for the same range", () => {
    const t = build([ [ "u_a", T.FLOAT ] ]);
    const a = t.format.get( "u_a" ).byte_offset >> 2;
    const region = allocation( t );

    t.writer.write( t.views.f32, t.views.i32, 0, region );

    t.views.f32[a] = 2.0;
    ++region.generation;
    t.gl.calls.length = 0;
    t.writer.write( t.views.f32, t.views.i32, 0, region );
    expect( t.gl.calls ).toEqual( [ [ "uniform1f", 2.0 ] ] );
} );


test( "the next write compares again after another path sent the uniforms", () => {
    // 領域を更新せずに書き込んだ場合は、次の write で同じ領域でも比較し直す必要がある。
    const t = build([ [ "u_a", T.FLOAT ], [ "u_b", T.FLOAT ] ]);
    const a = t.format.get( "u_a" );
    const region = allocation( t );

    for ( const other of [ () => t.writer.writeIndex( t.views.f32, t.views.i32, a.index ),
                           () => t.writer.writeNames( t.views.f32, t.views.i32, { u_b: 0 } ),
                           () => t.writer.write( t.views.f32, t.views.i32 ) ] ) {
        t.writer.write( t.views.f32, t.views.i32, 0, region );
        other();

        // 世代を上げずに書き換える。忘れていれば比べ直して送る
        t.views.f32[a.byte_offset >> 2] += 1.0;
        t.gl.calls.length = 0;
        t.writer.write( t.views.f32, t.views.i32, 0, region );
        expect( t.gl.calls.map( c => c[0] ) ).toEqual( [ "uniform1f" ] );
    }
} );


test( "writeIndex does not send a uniform removed by linking (null location)", () => {
    const t = build([ [ "u_a", T.FLOAT ] ]);
    t.gl.locations["u_a"] = null;
    const writer = new WebGL2UniformWriter( t.gl, {}, t.format );

    t.gl.calls.length = 0;
    writer.writeIndex( t.views.f32, t.views.i32, t.format.get( "u_a" ).index );
    expect( t.gl.calls ).toEqual( [] );
} );


test( "writeIndex rejects an index out of range", () => {
    // インデックスはディスクリプタの読み込み時に取得しておく値。範囲外を渡すと `undefined` を
    // 送ろうとして、原因の分からない TypeError になる
    const t = build([ [ "u_a", T.FLOAT ] ]);

    expect( () => t.writer.writeIndex( t.views.f32, t.views.i32, 1 ) )
        .toThrow( /uniform index 1 is out of range/ );
    expect( () => t.writer.writeIndex( t.views.f32, t.views.i32, -1 ) )
        .toThrow( /uniform index -1 is out of range/ );
    expect( () => t.writer.writeIndex( t.views.f32, t.views.i32, 0 ) ).not.toThrow();
} );


test( "a mat3 is sent as 9 packed values without the gaps of the block", () => {
    const t = build([ [ "u_a", T.FLOAT ], [ "u_rot", T.MAT3 ] ]);
    t.views.f32.fill( -1 );
    t.format.writeValues( t.views.f32, t.views.i32, { u_rot: [ 1, 2, 3, 4, 5, 6, 7, 8, 9 ] } );

    const calls = send( t ).filter( c => c[0] === "uniformMatrix3fv" );
    expect( calls ).toEqual( [ [ "uniformMatrix3fv", false, [ 1, 2, 3, 4, 5, 6, 7, 8, 9 ] ] ] );

    expect( send( t ) ).toEqual( [] );
    t.format.writeValues( t.views.f32, t.views.i32, { u_rot: [ 1, 2, 3, 4, 5, 6, 7, 8, 10 ] } );
    expect( send( t ) ).toEqual( [ [ "uniformMatrix3fv", false, [ 1, 2, 3, 4, 5, 6, 7, 8, 10 ] ] ] );
} );


// 期待値は OpenGL ES 3.0 の Uniform* の形と、std140 の配列の要素の大きさ (ivec4 は 4 ワード、mat4 は 16 ワード) から書いたもの
test.each( [
    [ "an ivec4 array", T.IVEC4, 2, [ "uniform4iv", "<array>", 0, 8 ] ],
    [ "a mat4 array",   T.MAT4,  2, [ "uniformMatrix4fv", false, "<array>", 0, 32 ] ],
    [ "a uint",         T.UINT,  0, [ "uniform1ui", 7 ] ],
    [ "an ivec2",       T.IVEC2, 0, [ "uniform2iv", "<array>", 0, 2 ] ],
    [ "an ivec4",       T.IVEC4, 0, [ "uniform4iv", "<array>", 0, 4 ] ],
] )( "%s is sent with the GL function of its type", ( _what, type, count, expected ) => {
    const t = build( [ [ "u_x", type, count ] ] );
    t.views.i32[0] = 7;
    expect( send( t ) ).toEqual( [ expected ] );
} );


// 前回値はライターごとに持つので、同じ uniform を 2 つのライターが送ると、片方の送信をもう片方が見落とす
test( "the writer cache rejects a second format that shares a uniform name in the same program", () => {
    const gl = fakeGL();
    gl.locations.u_color = { name: "u_color" };
    const cache = new WebGL2UniformWriterCache( gl );
    const program = {};
    cache.get( program, new UniformBufferFormat( [ new UniformFormat( "u_color", T.VEC4 ) ] ) );
    const other = new UniformBufferFormat( [ new UniformFormat( "u_color", T.VEC4 ) ] );
    expect( () => cache.get( program, other ) ).toThrow( "'u_color' is in two uniform formats of the same program" );
} );
