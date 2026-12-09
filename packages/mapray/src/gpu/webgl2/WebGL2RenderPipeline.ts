/**
 * 描画パイプライン (WebGL2)
 *
 * WebGPU がパイプラインに埋め込むものを、プログラムとバインド時に流すレンダーステートに分けて持つ。
 * 属性の位置はリンク前に `bindAttribLocation()` で WGSL の `@location` と同じ番号に固定し、
 * エンジン側が番号を 2 通り持たずに済むようにする。
 *
 * @internal
 */

import WebGL2UniformBlockBindings from "./WebGL2UniformBlockBindings";
import BindGroupLayout from "../BindGroupLayout";
import RenderPipeline from "../RenderPipeline";
import type UniformBufferFormat from "../UniformBufferFormat";
import WebGL2BindGroupCache from "./WebGL2BindGroupCache";
import WebGL2RenderState from "./WebGL2RenderState";
import { glslHeaderEnd } from "../../ShaderConstants";


class WebGL2RenderPipeline extends RenderPipeline {

    /** リンク済みのプログラム */
    readonly handle: WebGLProgram;

    /** 属性を持つ頂点バッファのスロットのビット。描画の前に、これらのスロットはすべて設定されていなければならない */
    readonly attributed_slots: number;


    /**
     * @param gl         - WebGL2 のコンテキスト
     * @param bind_group_cache - テクスチャユニットへのバインド
     * @param option     - 生成オプション
     * @param render_state - プログラムのバインドのトラッカー。渡さないと生の `gl.useProgram` になる (単体テスト用)
     */
    constructor( gl:         WebGL2RenderingContext,
                 bind_group_cache: WebGL2BindGroupCache,
                 option:     RenderPipeline.Option,
                 render_state?: WebGL2RenderState )
    {
        super( option );

        const { vertex_glsl, fragment_glsl } = option.shader;
        if ( vertex_glsl === undefined || fragment_glsl === undefined ) {
            throw new Error( "mapray: no GLSL source was given to the pipeline" );
        }

        this._gl = gl;
        this._gl_draw_mode = drawMode( gl, this.draw_mode );

        // 描画ごとに頂点属性のディスクリプタを変換しなくて済むよう、パイプライン生成時に変換する。
        this._slots = option.vertex_buffers.map( declared => {
            const buffer = RenderPipeline.resolved( declared );
            const base   = buffer.byte_base ?? 0;
            return {
                attributes: buffer.attributes.map( attribute => {
                    const spec = vertexAttributeOf( gl, WebGL2RenderPipeline.vertexFormatOf( attribute ) );
                    return {
                        location:    attribute.location,
                        count:       spec.count,
                        type:        spec.type,
                        normalized:  spec.normalized,
                        integer:     spec.integer,
                        byte_stride: buffer.byte_stride,
                        // GL の `offset` は絶対位置なので、スロットの基準を足して指す
                        byte_offset: base + attribute.byte_offset,
                    };
                } ),
                // 点スプライトの `instanced` は WebGPU の展開方式のためのもので、
                // `gl.POINTS` は 1 点 1 頂点なので divisor を 0 にする
                divisor: ( buffer.instanced && !RenderPipeline.isPointSprite( this.draw_mode ) ) ? 1 : 0,
            };
        } );
        this._locations = new Map<number, readonly number[]>();
        this.attributed_slots = this._slots.reduce( ( mask, slot, i ) => slot.attributes.length > 0 ? mask | ( 1 << i ) : mask, 0 );

        const blocks   = generatedBlocks( option.bind_group_layouts );
        const program = gl.createProgram();
        if ( program === null ) throw new Error( "mapray: failed to create a program" );
        try {
            let vertex: WebGLShader | undefined;
            let fragment: WebGLShader | undefined;
            try {
                vertex = compile( gl, gl.VERTEX_SHADER, withBlocks( vertex_glsl, blocks ), option.label );
                fragment = compile( gl, gl.FRAGMENT_SHADER, withBlocks( fragment_glsl, blocks ), option.label );
                gl.attachShader( program, vertex );
                gl.attachShader( program, fragment );
                for ( const buffer of option.vertex_buffers ) {
                    for ( const attribute of buffer.attributes ) {
                        gl.bindAttribLocation( program, attribute.location, attribute.name );
                    }
                }
                gl.linkProgram( program );
            }
            finally {
                if ( vertex !== undefined ) gl.deleteShader( vertex );
                if ( fragment !== undefined ) gl.deleteShader( fragment );
            }

            if ( !gl.getProgramParameter( program, gl.LINK_STATUS ) ) {
                const log = gl.getProgramInfoLog( program );
                throw new Error( `mapray: failed to link the program${ label( option.label ) }: ${log}` );
            }

            this.handle = program;
            for ( const block of blocks ) {
                const index = gl.getUniformBlockIndex( program, block.name );
                // 最適化で消えたブロックはバインド先が無い
                if ( index === gl.INVALID_INDEX ) continue;
                gl.uniformBlockBinding( program, index, block.point );
                requireBlockLayout( gl, program, index, block, option.label );
            }
            requireNoLooseUniforms( gl, program, option.label );

            for ( const layout of option.bind_group_layouts ) {
                for ( const entry of layout.entries ) {
                    if ( entry.kind === BindGroupLayout.Kind.UNIFORM_BUFFER && entry.whole_buffer === true ) {
                        WebGL2UniformBlockBindings.linkBlock( gl, program, entry.name );
                    }
                }
            }

            // グループのテクスチャは通し番号の中で連続するので、グループの基点は先頭のテクスチャの番号
            const units = RenderPipeline.textureUnits( option.bind_group_layouts );
            this._unit_bases = option.bind_group_layouts.map( layout =>
                ( layout.texture_count > 0 ) ? units.require( layout.textureNameOf( 0 ) ) : 0 );

            if ( render_state ) render_state.useProgram( program ); else gl.useProgram( program );
            for ( const layout of option.bind_group_layouts ) {
                bind_group_cache.applyTextureUnits( program, layout, this._unit_bases[layout.group] );
            }
        }
        catch ( error ) {
            gl.deleteProgram( program );
            throw error;
        }
    }


    /**
     * グループのテクスチャユニットの基点
     *
     * @param group - グループ番号。このパイプラインがレイアウトを持つこと (`setBindGroup` が記録の時点で検査する)
     */
    textureUnitBase( group: number ): number
    {
        return this._unit_bases[group];
    }


    /**
     * このパイプラインで描く準備をする
     *
     * @param states - レンダーステートを適用するオブジェクト
     */
    bind( states: WebGL2RenderState ): void
    {
        states.useProgram( this.handle );
        states.apply( this.render_state );
    }


    /**
     * スロット 1 本ぶんの頂点属性の指定
     *
     * @param slot - 頂点バッファのスロット番号
     */
    vertexAttribs( slot: number ): WebGL2RenderPipeline.SlotAttribs
    {
        const attribs = this._slots[slot];
        if ( attribs === undefined ) {
            throw new Error( `mapray: this pipeline has no vertex buffer at slot ${slot}` );
        }
        return attribs;
    }


    /**
     * 有効にする頂点属性の location を昇順で取得する
     *
     * @param slot_mask - この描画で頂点バッファを渡したスロットのビット
     */
    attribLocations( slot_mask: number ): readonly number[]
    {
        let locations = this._locations.get( slot_mask );
        if ( locations === undefined ) {
            const list: number[] = [];
            for ( let slot = 0; slot < this._slots.length; ++slot ) {
                if ( ( slot_mask & ( 1 << slot ) ) === 0 ) continue;
                for ( const attribute of this._slots[slot].attributes ) {
                    list.push( attribute.location );
                }
            }
            list.sort( ( a, b ) => a - b );
            locations = list;
            this._locations.set( slot_mask, locations );
        }
        return locations;
    }


    /** {@link RenderPipeline.draw_mode} に対応する GL の描画モード */
    get gl_draw_mode(): GLenum
    {
        return this._gl_draw_mode;
    }


    /** `deleteProgram` で破棄する */
    override destroy(): void
    {
        this._gl.deleteProgram( this.handle );
    }


    /**
     * WebGL2 が頂点属性を読むフォーマット ({@link WebGL2Device.vertexFormatOf} もこれを使う)
     *
     * {@link RenderPipeline.Attribute.gl_float} の整数は `uscaled*` / `sscaled*` で読み、それ以外は
     * {@link RenderPipeline.Attribute.gl_format} があればそれで読む。変換済みのフォーマットを渡した場合も、同じ値を返す。
     *
     * @param attribute - 頂点属性。`format` は埋めてあること
     */
    static vertexFormatOf( attribute: RenderPipeline.Attribute ): string
    {
        const format = attribute.format!;
        if ( attribute.gl_float && /^[us]int/.test( format ) ) {
            return format.replace( /^([us])int/, "$1scaled" );
        }
        return attribute.gl_format ?? format;
    }


    /** インデックスがグループ番号。{@link RenderPipeline.textureUnits} から決める */
    private readonly _unit_bases: readonly number[];

    private readonly _gl: WebGL2RenderingContext;

    private readonly _gl_draw_mode: GLenum;

    /** インデックスがスロット番号 */
    private readonly _slots: WebGL2RenderPipeline.SlotAttribs[];

    /** スロットの組み合わせごとの {@link attribLocations} の答え */
    private readonly _locations: Map<number, readonly number[]>;

}


namespace WebGL2RenderPipeline {

/** `vertexAttrib(I)Pointer` へ渡す指定 */
export interface Attrib {

    location: number;

    count: number;

    type: GLenum;

    normalized: boolean;

    /** `vertexAttribIPointer` を使うか */
    integer: boolean;

    byte_stride: number;

    /** スロットの基準を加算した絶対位置 */
    byte_offset: number;

}


/** 頂点バッファ 1 本ぶんの指定 */
export interface SlotAttribs {

    attributes: readonly Attrib[];

    /** 頂点属性の divisor。インスタンス描画でないなら 0 */
    divisor: number;

}

} // namespace WebGL2RenderPipeline


function label( name: string | undefined ): string
{
    return name === undefined ? "" : ` (${name})`;
}


function compile( gl:     WebGL2RenderingContext,
                  type:   GLenum,
                  source: string,
                  name:   string | undefined ): WebGLShader
{
    const shader = gl.createShader( type ) as WebGLShader;
    gl.shaderSource( shader, source );
    gl.compileShader( shader );

    if ( !gl.getShaderParameter( shader, gl.COMPILE_STATUS ) ) {
        const log = gl.getShaderInfoLog( shader );
        gl.deleteShader( shader );
        const stage = type === gl.VERTEX_SHADER ? "vertex" : "fragment";
        throw new Error( `mapray: failed to compile the ${stage} shader${ label( name ) }: ${log}` );
    }

    return shader;
}


/** {@link vertexAttributeOf} が返す指定 */
type VertexAttribute = Pick<WebGL2RenderPipeline.Attrib, "count" | "type" | "normalized" | "integer">;


/**
 * `GPUVertexFormat` を WebGL2 の頂点属性指定へ対応付ける
 *
 * `integer` が真のときは `vertexAttribIPointer` を使う。整数のまま渡す型を
 * `vertexAttribPointer` で渡すと float に変換されて値が変わる。
 *
 * @param gl     - WebGL2 コンテキスト
 * @param format - `GPUVertexFormat` 文字列。WebGL2 だけの `uscaled*` / `sscaled*` / `snorm10_10_10_2` も受ける
 *
 * @internal
 */
export function vertexAttributeOf( gl:     WebGL2RenderingContext,
                                   format: string ): VertexAttribute
{
    // WebGPU に対応するものが無い packed フォーマット。GL は成分数 4 固定で正規化して読む
    if ( format === "snorm10_10_10_2" ) {
        return { count: 4, type: gl.INT_2_10_10_10_REV, normalized: true, integer: false };
    }

    const m = format.match( /^([a-z]+?)(\d+)(?:x(\d))?$/ );
    if ( !m || !/^(?:float(?:16|32)|[us]int(?:8|16|32)|[us]norm(?:8|16)|[us]scaled(?:8|16|32))(?:x[2-4])?$/.test( format ) ) {
        throw new Error( `mapray: unknown vertex format: ${format}` );
    }
    const kind  = m[1];
    const bits  = parseInt( m[2], 10 );
    const count = m[3] ? parseInt( m[3], 10 ) : 1;

    // uscaled / sscaled は WebGL2 だけのフォーマット (整数を正規化せずに浮動小数で読む。RenderPipeline.Attribute.gl_float)
    const signed = kind === "sint" || kind === "snorm" || kind === "sscaled";
    const type = ( kind === "float" )
        ? ( bits === 16 ? gl.HALF_FLOAT : gl.FLOAT )
        : ( bits === 8  ? ( signed ? gl.BYTE  : gl.UNSIGNED_BYTE )
          : bits === 16 ? ( signed ? gl.SHORT : gl.UNSIGNED_SHORT )
                        : ( signed ? gl.INT   : gl.UNSIGNED_INT ) );

    return {
        count,
        type,
        normalized: kind === "unorm" || kind === "snorm",
        integer:    kind === "uint" || kind === "sint",
    };
}


function drawMode( gl: WebGL2RenderingContext, mode: RenderPipeline.DrawMode ): GLenum
{
    switch ( mode ) {
    case RenderPipeline.DrawMode.POINTS:         return gl.POINTS;
    case RenderPipeline.DrawMode.POINT_LIST:     return gl.POINTS;
    case RenderPipeline.DrawMode.LINES:          return gl.LINES;
    case RenderPipeline.DrawMode.LINE_STRIP:     return gl.LINE_STRIP;
    case RenderPipeline.DrawMode.TRIANGLES:      return gl.TRIANGLES;
    case RenderPipeline.DrawMode.TRIANGLE_STRIP: return gl.TRIANGLE_STRIP;
    default: throw new Error( `mapray: unsupported draw mode: ${mode}` );
    }
}


export default WebGL2RenderPipeline;


/** フォーマットから生成するブロック */
interface GeneratedBlock {
    name:   string;
    point:  number;
    format: UniformBufferFormat;
}


/**
 * レイアウトの、フォーマットを持つ uniform バッファのエントリから生成するブロック
 *
 * バッファ全体をバインドするエントリ (`whole_buffer`) は GLSL が自分で宣言するので含めない。
 */
function generatedBlocks( layouts: readonly BindGroupLayout[] ): GeneratedBlock[]
{
    const blocks: GeneratedBlock[] = [];
    for ( const layout of layouts ) {
        let ordinal = 0;
        for ( const entry of layout.entries ) {
            if ( entry.kind !== BindGroupLayout.Kind.UNIFORM_BUFFER || entry.whole_buffer === true || entry.format === undefined ) continue;
            blocks.push( {
                name:   `MaprayBlock_${entry.name}`,
                point:  WebGL2UniformBlockBindings.generatedPointOf( layout.group, ordinal++ ),
                format: entry.format,
            } );
        }
    }
    return blocks;
}


/**
 * 生成したブロックの宣言を `#version` と `#extension` の直後へ入れ、同じ名前の通常の uniform の宣言を外す
 *
 * 共有の include は GL を直接呼ぶ描画のマテリアルも使い、そちらは通常の uniform の宣言のまま `gl.uniform*` で送る。
 */
function withBlocks( source: string, blocks: readonly GeneratedBlock[] ): string
{
    if ( blocks.length === 0 ) return source;
    for ( const block of blocks ) {
        source = block.format.stripGlslDeclarations( source );
    }
    const preamble = blocks.map( block => block.format.toGlslBlock( { block_name: block.name } ) ).join( "\n" ) + "\n";
    const branch_bodies: number[] | undefined = /#\s*extension\b/.test( source ) ? [] : undefined;
    const end = glslHeaderEnd( source, true, branch_bodies );
    if ( end === undefined ) return preamble + source;
    if ( !branch_bodies?.length || branch_bodies[branch_bodies.length - 1] > end.offset ) {
        return source.slice( 0, end.offset ) + "\n" + preamble + source.slice( end.offset + 1 );
    }

    // 有効な分岐の最初の GLSL 文より前に宣言する。他の分岐や合流後の宣言とは重複させない。
    let marker = "MAPRAY_GENERATED_UNIFORM_BLOCKS";
    while ( source.includes( marker ) ) marker += "_";
    const guarded = `\n#ifndef ${marker}\n#define ${marker}\n${preamble}#endif\n`;
    let result = "";
    let start = 0;
    for ( const offset of branch_bodies ) {
        result += source.slice( start, offset ) + guarded;
        start = offset;
    }
    return result + source.slice( start, end.offset ) + guarded + source.slice( end.offset + 1 );
}


/**
 * GL が決めたブロックの配置が、フォーマットの位置と違えば止める
 *
 * 違うと、両バックエンドが同じバイト列から描いても、WebGL2 だけ別のメンバーを読む。
 */
function requireBlockLayout( gl: WebGL2RenderingContext, program: WebGLProgram, index: number,
                             block: GeneratedBlock, label?: string ): void
{
    const where = `the uniform block '${block.name}'${ label ? ` of the pipeline '${label}'` : "" }`;
    // GL のブロックサイズは末尾のパディングを含めないことがある (std140 の 16 バイト境界切り上げと異なる場合がある)。バインドする範囲が覆えばよい
    const size = gl.getActiveUniformBlockParameter( program, index, gl.UNIFORM_BLOCK_DATA_SIZE ) as number;
    if ( size > block.format.byte_size ) {
        throw new Error( `mapray: ${where} is ${size} bytes in GLSL but ${block.format.byte_size} bytes in its format` );
    }
    const members = Array.from( gl.getActiveUniformBlockParameter( program, index, gl.UNIFORM_BLOCK_ACTIVE_UNIFORM_INDICES ) as Uint32Array );
    if ( members.length === 0 ) return;
    const offsets = gl.getActiveUniforms( program, members, gl.UNIFORM_OFFSET ) as number[];
    members.forEach( ( member, k ) => {
        // 配列のメンバーは "name[0]" で報告される
        const name = ( gl.getActiveUniform( program, member )?.name ?? "" ).replace( /\[0\]$/, "" );
        const expected = block.format.require( name ).byte_offset;
        if ( offsets[k] !== expected ) {
            throw new Error( `mapray: '${name}' of ${where} is at byte ${offsets[k]} in GLSL but at ${expected} in its format` );
        }
    } );
}


/**
 * どのブロックにも入っていない、sampler 以外の uniform が残っていれば止める
 *
 * エンコーダの経路は uniform をブロックでしか送らないので、残ったものは常に 0 のまま描かれる。
 */
function requireNoLooseUniforms( gl: WebGL2RenderingContext, program: WebGLProgram, label?: string ): void
{
    const count = gl.getProgramParameter( program, gl.ACTIVE_UNIFORMS ) as number;
    if ( count === 0 ) return;
    const indices = Array.from( { length: count }, ( _, i ) => i );
    const block_indices = gl.getActiveUniforms( program, indices, gl.UNIFORM_BLOCK_INDEX ) as number[];
    const types = gl.getActiveUniforms( program, indices, gl.UNIFORM_TYPE ) as number[];
    const samplers = samplerTypes( gl );
    for ( let i = 0; i < count; ++i ) {
        if ( block_indices[i] !== -1 || samplers.has( types[i] ) ) continue;
        const name = gl.getActiveUniform( program, i )?.name ?? `#${i}`;
        throw new Error( `mapray: the uniform '${name}' of the pipeline${ label ? ` '${label}'` : "" } is in no uniform block` );
    }
}


function samplerTypes( gl: WebGL2RenderingContext ): ReadonlySet<number>
{
    return new Set( [
        gl.SAMPLER_2D, gl.SAMPLER_3D, gl.SAMPLER_CUBE, gl.SAMPLER_2D_SHADOW, gl.SAMPLER_2D_ARRAY,
        gl.SAMPLER_2D_ARRAY_SHADOW, gl.SAMPLER_CUBE_SHADOW,
        gl.INT_SAMPLER_2D, gl.INT_SAMPLER_3D, gl.INT_SAMPLER_CUBE, gl.INT_SAMPLER_2D_ARRAY,
        gl.UNSIGNED_INT_SAMPLER_2D, gl.UNSIGNED_INT_SAMPLER_3D, gl.UNSIGNED_INT_SAMPLER_CUBE, gl.UNSIGNED_INT_SAMPLER_2D_ARRAY,
    ] );
}
