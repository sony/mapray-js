/**
 * キャンバスの代わりの描画先の色を、FXAA を掛けてキャンバスへ写す (WebGL2)
 *
 * アンチエイリアスが FXAA のときに {@link WebGL2Device} が持つ。キャンバスへの描画はすべて代わりの描画先へ描かれ、
 * フレームの最後に {@link present} が既定のフレームバッファへ写す。
 * FXAA の計算は、ポストプロセスの FXAA (`FxaaPipeline`) と同じシェーダと定数を使う。
 *
 * @internal
 */

import fxaa_frag from "../../shader/fxaa.frag";
import { insertShaderConstantsPreamble } from "../../ShaderConstants";
import type WebGL2TextureBinder from "./WebGL2TextureBinder";


// 画面全体を 1 枚の三角形で覆う。頂点番号から座標を作るので頂点バッファは要らない
const VERTEX_CODE = `#version 300 es
out vec2 v_texcoord;

void main()
{
    // 頂点番号 0,1,2 → uv = (0,0), (2,0), (0,2)
    vec2 uv = vec2( float( ( gl_VertexID << 1 ) & 2 ), float( gl_VertexID & 2 ) );
    v_texcoord = uv;
    gl_Position = vec4( uv * 2.0 - 1.0, 0.0, 1.0 );
}
`;


class WebGL2CanvasPresenter {

    /**
     * @param gl - WebGL2 コンテキスト
     *
     * @throws Error
     * シェーダをコンパイルできないとき
     */
    constructor( gl: WebGL2RenderingContext )
    {
        this._gl = gl;
        this._program = WebGL2CanvasPresenter._createProgram( gl );
        this._source_location     = gl.getUniformLocation( this._program, "u_source_texture" );
        this._texel_size_location = gl.getUniformLocation( this._program, "u_texel_size" );
        this._vertex_array = gl.createVertexArray();
    }


    /**
     * `color` を、FXAA を掛けて、バインドされている描画先 (既定のフレームバッファ) の全面へ写す
     *
     * 生の `gl` で状態を変える。呼び出し側は、この後でステートキャッシュを捨てる。
     *
     * @param color  - 写す元。線形フィルタで読める 2D テクスチャ
     * @param width  - 写す元と先の幅
     * @param height - 写す元と先の高さ
     * @param binder - テクスチャのバインドの管理
     */
    present( color: WebGLTexture, width: number, height: number, binder: WebGL2TextureBinder ): void
    {
        const gl = this._gl;

        gl.viewport( 0, 0, width, height );
        gl.disable( gl.DEPTH_TEST );
        gl.disable( gl.STENCIL_TEST );
        gl.disable( gl.BLEND );
        gl.disable( gl.CULL_FACE );
        gl.disable( gl.SCISSOR_TEST );
        gl.disable( gl.SAMPLE_ALPHA_TO_COVERAGE );
        gl.disable( gl.RASTERIZER_DISCARD );
        gl.colorMask( true, true, true, true );

        gl.useProgram( this._program );
        // ユニットに残ったサンプラオブジェクトは外れ、テクスチャ側のフィルタ (線形) で読む
        binder.bindUnit( 0, gl.TEXTURE_2D, color );
        gl.uniform1i( this._source_location, 0 );
        gl.uniform2f( this._texel_size_location, 1 / width, 1 / height );

        gl.bindVertexArray( this._vertex_array );
        gl.drawArrays( gl.TRIANGLES, 0, 3 );
        gl.bindVertexArray( null );
    }


    /** 持っている GL のオブジェクトを破棄する */
    dispose(): void
    {
        const gl = this._gl;
        gl.deleteProgram( this._program );
        gl.deleteVertexArray( this._vertex_array );
    }


    private static _createProgram( gl: WebGL2RenderingContext ): WebGLProgram
    {
        const compile = ( type: GLenum, source: string ): WebGLShader => {
            const shader = gl.createShader( type );
            if ( shader === null ) throw new Error( "mapray: failed to create a shader" );
            gl.shaderSource( shader, source );
            gl.compileShader( shader );
            return shader;
        };
        const vertex   = compile( gl.VERTEX_SHADER, VERTEX_CODE );
        const fragment = compile( gl.FRAGMENT_SHADER, insertShaderConstantsPreamble( fxaa_frag ) );
        const program  = gl.createProgram();
        try {
            if ( program === null ) throw new Error( "mapray: failed to create a program" );
            gl.attachShader( program, vertex );
            gl.attachShader( program, fragment );
            gl.linkProgram( program );
            if ( !gl.getProgramParameter( program, gl.LINK_STATUS ) ) {
                const logs = [ gl.getProgramInfoLog( program ), gl.getShaderInfoLog( vertex ), gl.getShaderInfoLog( fragment ) ];
                throw new Error( `mapray: failed to link the canvas FXAA program: ${logs.filter( text => text ).join( "\n" )}` );
            }
            return program;
        }
        catch ( error ) {
            if ( program !== null ) gl.deleteProgram( program );
            throw error;
        }
        finally {
            gl.deleteShader( vertex );
            gl.deleteShader( fragment );
        }
    }


    private readonly _gl: WebGL2RenderingContext;
    private readonly _program: WebGLProgram;
    private readonly _source_location:     WebGLUniformLocation | null;
    private readonly _texel_size_location: WebGLUniformLocation | null;
    private readonly _vertex_array: WebGLVertexArrayObject | null;

}


export default WebGL2CanvasPresenter;
