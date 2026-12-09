/**
 * uniform ブロックを `gl.uniform*` へ送る (WebGL2)
 *
 * {@link UniformBufferFormat} で組んだ 1 描画分のブロックを、UBO ではなく個別の
 * `gl.uniform*` 呼び出しへ展開する。GL を直接呼ぶ描画のマテリアル (`Material.sendUniforms`) だけが使う。
 * エンコーダの経路はブロックを `bindBufferRange` でバインドする。
 *
 * 値が変わった uniform だけを書き込む。初回は WebGL に設定された値が不明なため、必ず書き込む。
 *
 * @internal
 */

import type DynamicBuffers from "../DynamicBuffers";
import UniformBufferFormat, { UniformFormat } from "../UniformBufferFormat";


/** uniform 名に対応するロケーション。未使用の場合は `null` */
interface Entry {
    uniform:  UniformFormat;
    location: WebGLUniformLocation | null;
    /** ブロック先頭を 0 とするワード位置 */
    word_at:  number;
    /** 書き込む 32 ビットワード数 */
    words:    number;
    /** 一度でも送ったか */
    sent:     boolean;
}


class WebGL2UniformWriter {

    /**
     * @param gl      - WebGL2 コンテキスト
     * @param program - リンク済みのプログラム
     * @param format  - uniform ブロックのレイアウト
     */
    constructor( gl:      WebGL2RenderingContext,
                 program: WebGLProgram,
                 format:  UniformBufferFormat )
    {
        this._gl = gl;
        this._entries = format.uniforms.map( uniform => ( {
            uniform,
            // GLSL の配列は先頭要素の名前でルックアップする
            location: ( uniform.count > 0 ? gl.getUniformLocation( program, `${uniform.name}[0]` ) : null )
                   ?? gl.getUniformLocation( program, uniform.name ),
            word_at: uniform.byte_offset >> 2,
            words:   uniform.byte_size   >> 2,
            sent:    false,
        } ) );

        // 比較はビット単位。f32 で比べると -0 と +0 を同一視してしまう
        this._current = new Int32Array( format.byte_size >> 2 );
    }


    /**
     * ブロックの内容を送る
     *
     * 事前に `gl.useProgram()` を実行しておくこと。
     *
     * @param f32        - ブロック先頭を 0 とする float ビュー
     * @param i32        - ブロック先頭を 0 とする int ビュー
     * @param base       - ブロック先頭のワード位置
     * @param allocation - 読み出し元の領域。同じ領域と世代が続く場合は値の比較を省く
     */
    write( f32:         Float32Array,
           i32:         Int32Array,
           base:        number = 0,
           allocation?: DynamicBuffers.Allocation ): void
    {
        if ( allocation !== undefined ) {
            if ( this._last_allocation === allocation
              && this._last_base       === base
              && this._last_generation === allocation.generation ) return;

            this._last_allocation = allocation;
            this._last_base       = base;
            this._last_generation = allocation.generation;
        }
        else {
            this._last_allocation = null;
        }

        this._write( f32, i32, null, base );
    }


    /**
     * ブロックのうち `values` が持つ名前だけを送る
     *
     * 値を小分けに決めるマテリアルが、まだ書いていないフィールドを 0 で上書きしないため。
     * 事前に `gl.useProgram()` を実行しておくこと。
     *
     * @param f32    - ブロック先頭を 0 とする float ビュー
     * @param i32    - ブロック先頭を 0 とする int ビュー
     * @param values - 送る uniform を名前に持つ辞書。値は見ない
     */
    writeNames( f32: Float32Array, i32: Int32Array, values: object, base: number = 0 ): void
    {
        this._last_allocation = null;
        this._write( f32, i32, values, base );
    }


    /**
     * {@link writeNames} と同じだが、前回送った値と同じでも送る
     *
     * 同じプログラムの同じ uniform を `gl.uniform*` で直に書く経路があると、前回の記録が GL の値と食い違う。
     * 事前に `gl.useProgram()` を実行しておくこと。
     *
     * @param f32    - ブロック先頭を 0 とする float ビュー
     * @param i32    - ブロック先頭を 0 とする int ビュー
     * @param values - 送る uniform を名前に持つ辞書。値は見ない
     */
    writeNamesAlways( f32: Float32Array, i32: Int32Array, values: object, base: number = 0 ): void
    {
        for ( const entry of this._entries ) {
            if ( entry.uniform.name in values ) entry.sent = false;
        }
        this.writeNames( f32, i32, values, base );
    }


    /**
     * ブロック内の uniform を 1 つ指定して書き込む
     *
     * 描画時に個別に決まる値を、名前の辞書を作らずに設定できる。
     *
     * 事前に `gl.useProgram()` を実行しておくこと。
     *
     * @param f32   - ブロック先頭を 0 とする float ビュー
     * @param i32   - ブロック先頭を 0 とする int ビュー
     * @param index - 送る uniform の {@link UniformFormat.index}
     *
     * @throws Error
     * `index` がこのブロックの範囲外のとき
     */
    writeIndex( f32: Float32Array, i32: Int32Array, index: number, base: number = 0 ): void
    {
        const entry = this._entries[index];
        if ( entry === undefined ) {
            throw new Error(
                `mapray: uniform index ${index} is out of range (${this._entries.length} declared)` );
        }
        this._last_allocation = null;
        this._send( entry, f32, i32, base );
    }


    /**
     * 前回書き込んだ値と異なる 32 ビットワードがあるか
     *
     * ビット単位で比べるので、同じと判定した uniform は GL 側の値と一致している。
     */
    private _takeIfChanged( i32: Int32Array, at: number, entry: Entry ): boolean
    {
        const current = this._current;
        const { word_at, words } = entry;

        let differs = !entry.sent;
        for ( let w = 0; !differs && w < words; ++w ) {
            if ( current[word_at + w] !== i32[at + w] ) differs = true;
        }
        if ( !differs ) return false;

        for ( let w = 0; w < words; ++w ) current[word_at + w] = i32[at + w];
        entry.sent = true;
        return true;
    }


    private _write( f32: Float32Array, i32: Int32Array, values: object | null, base: number ): void
    {
        for ( const entry of this._entries ) {
            if ( values !== null && !( entry.uniform.name in values ) ) continue;
            this._send( entry, f32, i32, base );
        }
    }


    /**
     * 1 本の uniform を送る
     *
     * 値が前回と同じなら何もしない。
     */
    private _send( entry: Entry, f32: Float32Array, i32: Int32Array, base: number ): void
    {
        const gl = this._gl;
        const { uniform, location } = entry;
        if ( location === null ) return;

        const at = base + entry.word_at;
        if ( !this._takeIfChanged( i32, at, entry ) ) return;

        // 配列と多要素の uniform は `srcOffset` / `srcLength` 付きで渡す。
        // `subarray` はビューを 1 つ確保するので、描画ループでは使わない
        if ( uniform.count > 0 ) {
            // std140 の配列は要素が詰まっているので、まとめて 1 回で送れる
            const n = entry.words;
            // UniformBufferFormat admits only vec4, ivec4 and mat4 arrays (16-byte element stride).
            switch ( uniform.type ) {
            case UniformBufferFormat.UniformType.VEC4:
                gl.uniform4fv( location, f32, at, n );
                break;
            case UniformBufferFormat.UniformType.IVEC4:
                gl.uniform4iv( location, i32, at, n );
                break;
            case UniformBufferFormat.UniformType.MAT4:
                gl.uniformMatrix4fv( location, false, f32, at, n );
                break;
            }
            return;
        }

        switch ( uniform.type ) {
        case UniformBufferFormat.UniformType.FLOAT:
            gl.uniform1f( location, f32[at] );
            break;
        case UniformBufferFormat.UniformType.VEC2:
            gl.uniform2fv( location, f32, at, 2 );
            break;
        case UniformBufferFormat.UniformType.VEC3:
            gl.uniform3fv( location, f32, at, 3 );
            break;
        case UniformBufferFormat.UniformType.VEC4:
            gl.uniform4fv( location, f32, at, 4 );
            break;
        case UniformBufferFormat.UniformType.MAT3: {
            // uniform バッファの mat3 は列にパディングがあるため、除いてから転送する。
            const packed = this._mat3;
            for ( let c = 0; c < 3; ++c ) {
                for ( let r = 0; r < 3; ++r ) packed[3 * c + r] = f32[at + 4 * c + r];
            }
            gl.uniformMatrix3fv( location, false, packed );
            break;
        }
        case UniformBufferFormat.UniformType.MAT4:
            gl.uniformMatrix4fv( location, false, f32, at, 16 );
            break;
        case UniformBufferFormat.UniformType.BOOL:
        case UniformBufferFormat.UniformType.INT:
            gl.uniform1i( location, i32[at] );
            break;
        case UniformBufferFormat.UniformType.UINT:
            gl.uniform1ui( location, i32[at] );
            break;
        case UniformBufferFormat.UniformType.IVEC2:
            gl.uniform2iv( location, i32, at, 2 );
            break;
        case UniformBufferFormat.UniformType.IVEC3:
            gl.uniform3iv( location, i32, at, 3 );
            break;
        case UniformBufferFormat.UniformType.IVEC4:
            gl.uniform4iv( location, i32, at, 4 );
            break;
        }
    }


    /** 前回送った値 (ブロック先頭を 0 とする語) */
    private readonly _current: Int32Array;

    /** mat3 を詰めて送るための作業領域 */
    private readonly _mat3 = new Float32Array( 9 );

    /**
     * {@link write} が前回読んだ領域
     *
     * {@link writeNames} や {@link writeIndex} は領域を更新せずに uniform を書き換えるため、
     * 領域の記録を無効化する。
     */
    private _last_allocation: DynamicBuffers.Allocation | null = null;
    private _last_base:       number = 0;
    private _last_generation: number = 0;

    private readonly _gl:      WebGL2RenderingContext;
    private readonly _entries: Entry[];

}


export default WebGL2UniformWriter;
