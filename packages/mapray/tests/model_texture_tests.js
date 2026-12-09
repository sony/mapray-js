// Scene.createTexture が返すテクスチャを、公開の ModelTexture のメンバーだけで使う操作のテスト
//
// アプリに渡すオプションは srgb と flip_y だけで、ほかの項目 (GL の定数のフィルタ・用途) は内部へ届かないことも確かめる。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import Scene from "../dist/es/Scene";
import { withLogger } from "./helpers/logs";


function createScene()
{
    const stub = createGLStub();
    const scene = new Scene( withLogger( { camera: { canvas_size: { width: 4, height: 4 } } } ), createGLEnvStub( stub ) );
    return { scene, stub, gl: stub.gl };
}


/** 2×2 の RGBA8 のピクセルデータ */
const pixels = () => ( { data: new Uint8Array( 16 ), width: 2, height: 2 } );


test( "a texture from Scene.createTexture is updated, measured and disposed through the ModelTexture members", () => {
    const { scene, stub } = createScene();

    const texture = scene.createTexture( pixels(), { flip_y: false } );
    // 2×2×4 バイトとミップマップの 1/3
    expect( texture.byte_size ).toBe( 21 );

    stub.clear();
    texture.updateSubImage( 1, 0, 1, 1, new Uint8Array( 4 ) );
    const updates = stub.of( "texSubImage2D" );
    expect( updates.length ).toBe( 1 );
    expect( updates[0].args.slice( 2, 6 ) ).toEqual( [ 1, 0, 1, 1 ] );

    texture.dispose();
    expect( stub.of( "deleteTexture" ).length ).toBe( 1 );
    expect( texture.byte_size ).toBe( 0 );
} );


test( "srgb and flip_y reach the GL upload", () => {
    const { scene, stub, gl } = createScene();
    stub.clear();
    const upload = () => {
        const storage = stub.of( "texStorage2D" ).pop();
        const data = stub.of( "texSubImage2D" ).pop().args[8];
        stub.clear();
        return { internal_format: storage.args[2], rows: [ Array.from( data.subarray( 0, 8 ) ), Array.from( data.subarray( 8, 16 ) ) ] };
    };
    // 上の行と下の行で値が異なる 2×2 のピクセル
    const top    = [ 1, 2, 3, 4, 5, 6, 7, 8 ];
    const bottom = [ 9, 10, 11, 12, 13, 14, 15, 16 ];
    const rows = () => ( { data: new Uint8Array( [ ...top, ...bottom ] ), width: 2, height: 2 } );

    scene.createTexture( rows() );
    expect( upload() ).toEqual( { internal_format: gl.RGBA8, rows: [ bottom, top ] } );

    scene.createTexture( rows(), { srgb: true, flip_y: false } );
    expect( upload() ).toEqual( { internal_format: gl.SRGB8_ALPHA8, rows: [ top, bottom ] } );
} );


test( "options other than srgb and flip_y do not reach the texture", () => {
    const { scene, stub, gl } = createScene();

    // 型では渡せないが、JavaScript のアプリは内部のオプションの名前を書けてしまう
    scene.createTexture( pixels(), { mag_filter: gl.NEAREST, wrap_s: gl.CLAMP_TO_EDGE, usage: "@@_Usage.COLOR", color: [ 1, 0, 0, 1 ] } );

    const params = new Map( stub.of( "texParameteri" ).map( c => [ c.args[1], c.args[2] ] ) );
    expect( params.get( gl.TEXTURE_MAG_FILTER ) ).toBe( gl.LINEAR );
    expect( params.get( gl.TEXTURE_WRAP_S ) ).toBe( gl.REPEAT );
    // 均一色 (1×1) ではなく、与えた 2×2 のピクセルで作る
    expect( stub.of( "texStorage2D" )[0].args.slice( 3, 5 ) ).toEqual( [ 2, 2 ] );
} );
