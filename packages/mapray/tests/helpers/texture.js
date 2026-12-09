// PbrMaterial のテクスチャ参照に渡すテクスチャを、GL を使わずに作る道具

import Texture from "../../dist/es/Texture";


/**
 * Texture のインスタンスとして通る偽のテクスチャを作る (PbrMaterial は Texture のインスタンスでない参照を使わない)
 *
 * @param fields  持たせるプロパティ (`handle` を渡すと、ModelMaterial がバインドする値になる)
 * @returns       偽のテクスチャ
 */
export function fakeTexture( fields = {} )
{
    // Texture.handle は GpuTexture。ModelMaterial はその handle (生の WebGLTexture) をバインドする
    const { handle, ...rest } = fields;
    const texture = Object.defineProperties( Object.create( Texture.prototype ), Object.getOwnPropertyDescriptors( rest ) );
    Object.defineProperty( texture, "handle", { value: { handle, target: TEXTURE_2D } } );
    return texture;
}


const TEXTURE_2D = 0x0DE1;


/**
 * RGBA32F テクスチャの最初の確保と、その直後の転送を GL の呼び出し記録から取り出す
 *
 * `device.createTexture` は `texStorage2D` で確保し、`writeData` は `texSubImage2D` で転送する。
 *
 * @param stub  `createGLStub` の戻り値
 * @returns     `{ width, height, upload }`。`upload` は転送の引数 (`texSubImage2D` の順)。確保が無ければ `undefined`
 */
export function rgba32fUpload( stub )
{
    const calls = stub.calls;
    const at = calls.findIndex( c => c.name === "texStorage2D" && c.args[2] === stub.gl.RGBA32F );
    if ( at < 0 ) return undefined;
    const [ , , , width, height ] = calls[at].args;
    const upload = calls.slice( at + 1 ).find( c => c.name === "texSubImage2D" );
    return { width, height, upload: upload?.args };
}


/**
 * WebGL の呼び出しから、テクスチャに設定した `texParameteri` の値を取得する。
 * `texParameteri` の対象を特定するため、`activeTexture` と `bindTexture` の呼び出しも追跡する。
 *
 * @param stub     `createGLStub` の戻り値
 * @param texture  生のテクスチャ
 * @returns        パラメータ名 (GL 定数) から最後に当てた値
 */
export function textureParameters( stub, texture )
{
    const gl = stub.gl;
    const bound = new Map();
    let unit = gl.TEXTURE0;
    const params = new Map();
    for ( const { name, args } of stub.calls ) {
        if ( name === "activeTexture" ) unit = args[0];
        else if ( name === "bindTexture" ) bound.set( `${unit}:${args[0]}`, args[1] );
        else if ( name === "texParameteri" && bound.get( `${unit}:${args[0]}` ) === texture ) params.set( args[1], args[2] );
    }
    return params;
}


/**
 * `RenderPipeline.TextureUnits` の表にある名前
 *
 * @param table  `RenderPipeline.textureUnits` などの戻り値
 * @returns      名前の配列
 */
export function textureUnitNames( table )
{
    return [ ...table._units.keys() ];
}
