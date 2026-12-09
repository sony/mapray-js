// テクスチャと描画先が WebGL2 へ送るフィルタとラップ。
//
// 期待値は GL の値で書く。プリセットと比べると、実装がそのプリセットを使う限り何も確かめない。
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import Texture from "../dist/es/Texture";
import FrameBuffer from "../dist/es/FrameBuffer";
import AtmosphereLUT from "../dist/es/AtmosphereLUT";
import SamplerState from "../dist/es/gpu/SamplerState";
import TextureFormat from "../dist/es/gpu/TextureFormat";


const NAMES = [
    "NEAREST", "LINEAR", "NEAREST_MIPMAP_NEAREST", "LINEAR_MIPMAP_NEAREST", "NEAREST_MIPMAP_LINEAR", "LINEAR_MIPMAP_LINEAR",
    "REPEAT", "CLAMP_TO_EDGE", "MIRRORED_REPEAT",
];


/** `create` が作った 1 枚のテクスチャへ送った MAG・MIN・WRAP_S・WRAP_T・WRAP_R を GL の名前で返す */
function sentSampler( create )
{
    const stub = createGLStub();
    const gl = stub.gl;
    create( createGLEnvStub( stub ) );
    expect( stub.of( "createTexture" ) ).toHaveLength( 1 );
    const params = new Map( stub.of( "texParameteri" ).map( c => [ c.args[1], c.args[2] ] ) );
    return [ gl.TEXTURE_MAG_FILTER, gl.TEXTURE_MIN_FILTER, gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R ]
        .map( pname => NAMES.find( name => gl[name] === params.get( pname ) ) );
}


const pixels = () => ( { data: new Uint8Array( 16 ), width: 2, height: 2 } );


test.each( [
    [ "GENERAL",    Texture.Usage.GENERAL,    [ "LINEAR",  "LINEAR_MIPMAP_LINEAR", "REPEAT",        "REPEAT",        "CLAMP_TO_EDGE" ] ],
    [ "TEXT",       Texture.Usage.TEXT,       [ "LINEAR",  "LINEAR",               "CLAMP_TO_EDGE", "CLAMP_TO_EDGE", "CLAMP_TO_EDGE" ] ],
    [ "SIMPLETEXT", Texture.Usage.SIMPLETEXT, [ "LINEAR",  "LINEAR",               "CLAMP_TO_EDGE", "CLAMP_TO_EDGE", "CLAMP_TO_EDGE" ] ],
    [ "ICON",       Texture.Usage.ICON,       [ "LINEAR",  "LINEAR",               "CLAMP_TO_EDGE", "CLAMP_TO_EDGE", "CLAMP_TO_EDGE" ] ],
    [ "COLOR",      Texture.Usage.COLOR,      [ "NEAREST", "NEAREST",              "REPEAT",        "REPEAT",        "CLAMP_TO_EDGE" ] ],
] )( "a %s texture sends its usage's filter and wrap to WebGL2", ( _name, usage, expected ) => {
    const image = usage === Texture.Usage.COLOR ? null : pixels();
    expect( sentSampler( glenv => new Texture( glenv, image, { usage } ) ) ).toEqual( expected );
} );


test( "a texture without a usage is a GENERAL texture", () => {
    expect( sentSampler( glenv => new Texture( glenv, pixels() ) ) )
        .toEqual( [ "LINEAR", "LINEAR_MIPMAP_LINEAR", "REPEAT", "REPEAT", "CLAMP_TO_EDGE" ] );
} );


test.each( [
    // B3D・グラデーションとパレットの線形・マスク色の無いアイコン
    [ "LINEAR_CLAMP",  [ "LINEAR",  "LINEAR",  "CLAMP_TO_EDGE", "CLAMP_TO_EDGE", "CLAMP_TO_EDGE" ] ],
    // 3D Tiles のスタイル・グラデーションとパレットの段階・マスク色のあるアイコン
    [ "NEAREST_CLAMP", [ "NEAREST", "NEAREST", "CLAMP_TO_EDGE", "CLAMP_TO_EDGE", "CLAMP_TO_EDGE" ] ],
] )( "a texture given %s overrides its usage", ( name, expected ) => {
    expect( sentSampler( glenv => new Texture( glenv, pixels(), { sampler: SamplerState[name], usage: Texture.Usage.COLOR } ) ) )
        .toEqual( expected );
} );


test.each( [
    [ "no sampler",    undefined,                    [ "LINEAR", "LINEAR", "REPEAT",        "REPEAT",        "CLAMP_TO_EDGE" ] ],
    [ "LINEAR_CLAMP",  () => SamplerState.LINEAR_CLAMP, [ "LINEAR", "LINEAR", "CLAMP_TO_EDGE", "CLAMP_TO_EDGE", "CLAMP_TO_EDGE" ] ],
] )( "a frame buffer color texture with %s sends that filter and wrap", ( _name, sampler, expected ) => {
    expect( sentSampler( glenv => {
        const option = { format: TextureFormat.Format.RGBA8, sampler: sampler?.() };
        new FrameBuffer( glenv, 4, 4, { color_containers: [ { type: FrameBuffer.ContainerType.TEXTURE, option } ] } ).targets;
    } ) ).toEqual( expected );
} );


test( "the sky-view LUT repeats only along the azimuth", () => {
    const container = AtmosphereLUT.prototype._createSkyViewColorTexture.call( AtmosphereLUT.prototype );
    expect( sentSampler( glenv => new FrameBuffer( glenv, 4, 4, { color_containers: [ container ] } ).targets ) )
        .toEqual( [ "LINEAR", "LINEAR", "REPEAT", "CLAMP_TO_EDGE", "CLAMP_TO_EDGE" ] );
} );
