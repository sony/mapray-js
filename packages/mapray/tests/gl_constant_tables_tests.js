// WebGL2 の定数値が、Chromium から取得した `mocks/webgl2-constants.cjs` と一致することを確認する。
// WebGPU にも共通の処理で定数が必要になるため、WebGL2 の描画コンテキストに依存せず定数表から取得する。
import { GL_SAMPLER } from "../dist/es/gltf/gltfSamplerState";
import { TextureFormat } from "../dist/es/gpu/index";
import GL_CONSTANTS from "./mocks/webgl2-constants.cjs";


test( "the glTF GL_SAMPLER table matches the real constants", () => {
    const found = [];
    for ( const [ name, value ] of Object.entries( GL_SAMPLER ) ) {
        if ( GL_CONSTANTS[name] !== value ) {
            found.push( `${name}: table 0x${value.toString( 16 )} / real ${GL_CONSTANTS[name]}` );
        }
    }
    expect( found ).toEqual( [] );
    // 表が空でも通らないよう、拾えていることを確かめる
    expect( Object.keys( GL_SAMPLER ).length ).toBeGreaterThan( 5 );
} );


// 内部フォーマットに対応する `format` と `type` は OpenGL ES 3.0 の表 3.2 に従う。
// 圧縮フォーマットの定数は `gpu_texture_format_tests.js` で確認する。
const UNCOMPRESSED_TEXTURE_FORMATS = {
    "@@_TF_RGBA8":             [ "RGBA8",              "RGBA",            "UNSIGNED_BYTE" ],
    "@@_TF_RGBA8_SRGB":        [ "SRGB8_ALPHA8",       "RGBA",            "UNSIGNED_BYTE" ],
    "@@_TF_R8":                [ "R8",                 "RED",             "UNSIGNED_BYTE" ],
    "@@_TF_RG8":               [ "RG8",                "RG",              "UNSIGNED_BYTE" ],
    "@@_TF_R16UI":             [ "R16UI",              "RED_INTEGER",     "UNSIGNED_SHORT" ],
    "@@_TF_R32UI":             [ "R32UI",              "RED_INTEGER",     "UNSIGNED_INT" ],
    "@@_TF_RGBA16F":           [ "RGBA16F",            "RGBA",            "HALF_FLOAT" ],
    "@@_TF_R32F":              [ "R32F",               "RED",             "FLOAT" ],
    "@@_TF_RGBA32F":           [ "RGBA32F",            "RGBA",            "FLOAT" ],
    "@@_TF_DEPTH24":           [ "DEPTH_COMPONENT24",  "DEPTH_COMPONENT", "UNSIGNED_INT" ],
    "@@_TF_DEPTH32F":          [ "DEPTH_COMPONENT32F", "DEPTH_COMPONENT", "FLOAT" ],
    "@@_TF_DEPTH24_STENCIL8":  [ "DEPTH24_STENCIL8",   "DEPTH_STENCIL",   "UNSIGNED_INT_24_8" ],
    "@@_TF_DEPTH32F_STENCIL8": [ "DEPTH32F_STENCIL8",  "DEPTH_STENCIL",   "FLOAT_32_UNSIGNED_INT_24_8_REV" ],
};


// WebGL2 に無い、WebGPU だけのフォーマット
const WEBGPU_ONLY_TEXTURE_FORMATS = [ "@@_TF_BGRA8" ];


test( "every uncompressed texture format has the real WebGL2 internal format, format and type", () => {
    const uncompressed = Object.values( TextureFormat.Format )
        .filter( format => TextureFormat.compressionOf( format ) === null && !WEBGPU_ONLY_TEXTURE_FORMATS.includes( format ) );
    expect( uncompressed.sort() ).toEqual( Object.keys( UNCOMPRESSED_TEXTURE_FORMATS ).sort() );

    for ( const [ format, names ] of Object.entries( UNCOMPRESSED_TEXTURE_FORMATS ) ) {
        const expected = names.map( name => GL_CONSTANTS[name] );
        expect( expected ).not.toContain( undefined );
        expect( [ format, ...TextureFormat.toWebGL2( format ) ] ).toEqual( [ format, ...expected ] );
        expect( [ format, TextureFormat.toWebGL2Internal( format ) ] ).toEqual( [ format, expected[0] ] );
    }
} );


test.each( WEBGPU_ONLY_TEXTURE_FORMATS )( "the WebGPU only texture format %s has no WebGL2 format", format => {
    expect( Object.values( TextureFormat.Format ) ).toContain( format );
    expect( () => TextureFormat.toWebGL2( format ) ).toThrow( `mapray: ${format} is only for WebGPU` );
    expect( () => TextureFormat.toWebGL2Internal( format ) ).toThrow( `mapray: ${format} is only for WebGPU` );
} );
