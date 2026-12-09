import type GLEnv from "./GLEnv";
import Device from "./gpu/Device";
import { insertShaderConstantsPreamble } from "./ShaderConstants";


/**
 * WebGL シェーダラッパー
 *
 * 頂点シェーダとフラグメントシェーダのセットである。
 */
class Shader {

    /**
     * 頂点シェーダオブジェクト
     */
    readonly vs_object: WebGLShader;


    /**
     * フラグメントシェーダオブジェクト
     */
    readonly fs_object: WebGLShader;


    /**
     * @param glenv   - WebGL 環境
     * @param vs_code - 頂点シェーダのソースコード
     * @param fs_code - フラグメントシェーダのソースコード
     *
     * @throws Error
     * コンパイルエラー
     */
    constructor( glenv:   GLEnv,
                 vs_code: string,
                 fs_code: string )
    {
        this._glenv = glenv;

        this.vs_object = this._compile_shader( 'VERTEX_SHADER', vs_code );

        try {
            this.fs_object = this._compile_shader( 'FRAGMENT_SHADER', fs_code );
        }
        catch ( e ) {
            const gl = glenv.context;
            gl.deleteShader( this.vs_object );
            throw e;
        }
    }


    /**
     * シェーダを破棄
     */
    dispose(): void
    {
        // GLSL のシェーダは WebGL2 でしか作られない
        if ( this._glenv.backend === Device.Backend.WEBGPU ) return;

        const gl = this._glenv.context;

        gl.deleteShader( this.vs_object );
        gl.deleteShader( this.fs_object );

        // @ts-ignore
        this.vs_object = null;
        // @ts-ignore
        this.fs_object = null;
    }


    /**
     * シェーダをコンパイル
     *
     * @param type   - 'VERTEX_SHADER' or 'FRAGMENT_SHADER'
     * @param source - ソースコード文字列
     *
     * @returns コンパイルされたシェーダオブジェクト
     *
     * @throws Error
     * コンパイルエラー
     */
    private _compile_shader( type:   'VERTEX_SHADER' | 'FRAGMENT_SHADER',
                             source: string ): WebGLShader
    {
        const gl     = this._glenv.context;
        const shader = gl.createShader( gl[type] );
        if ( !shader ) {
            throw new Error( `Failed to create ${type} object` );
        }
        try {
            gl.shaderSource( shader, insertShaderConstantsPreamble( source ) );
            gl.compileShader( shader );
            if ( !gl.getShaderParameter( shader, gl.COMPILE_STATUS ) ) {
                // コンパイルエラー
                const log = gl.getShaderInfoLog( shader );
                DEBUG: {
                    if ( log ) {
                        const m = log.match(new RegExp("ERROR:\\s+(\\d+):(\\d+):"));
                        if ( m ) {
                            const col = parseInt(m[1]);
                            const targetLineNumber = parseInt(m[2]);
                            const spaces: string[] = [];
                            for ( let i=0; i<6; i++ ) spaces[5-i] = i ? spaces[6-i] + " " : "";
                            // プリアンブルの直後に #line ディレクティブを挿入し、コンパイルエラーの行番号を元の source に合わせる
                            let anotatedCode = source.split("\n").map((line, index)=>{
                                    const lineNumber = index + 1;
                                    const lineNumberText = lineNumber.toString();
                                    const top = lineNumber === targetLineNumber ? "> " : "  ";
                                    let text = `${top}${spaces[lineNumberText.length]}${lineNumberText}: ${line}`;
                                    if ( lineNumber === targetLineNumber ) {
                                        text += "\n"
                                        for ( let i=0; i<9+col; i++ ) {
                                            text += " ";
                                        }
                                        text += "^";
                                    }
                                    return text;
                            }).join("\n");
                            console.log(anotatedCode);
                        }
                    }
                }
                throw new Error( `${type} compilation failed: ${log ?? "unknown error"}` );
            }
        }
        catch ( e ) {
            gl.deleteShader( shader );
            throw e;
        }
        return shader;
    }


    private readonly _glenv: GLEnv;

}


export default Shader;
