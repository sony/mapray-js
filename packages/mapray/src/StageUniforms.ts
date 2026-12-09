import type RenderStage from "./RenderStage";
import BindGroupLayout from "./gpu/BindGroupLayout";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";
import { cfa_assert } from "./util/assertion";


/**
 * ステージごとの uniform ブロックの値の表
 *
 * ステージは `ldr_output` の値ごとに、ブロックの値を保持する。ブロックは初めて参照されたときに計算し、
 * フォーマットに従ってバッファに格納する。マテリアルはグループ 0 のレイアウトで、参照するブロックを宣言する。
 *
 * @internal
 */
class StageUniforms {

    /**
     * @param stage      - 値を作るステージ
     * @param ldr_output - 値を作るときの `RenderStage.ldr_output`
     */
    constructor( stage: RenderStage, ldr_output: boolean )
    {
        this.stage      = stage;
        this.ldr_output = ldr_output;
        this._blocks    = new Map();
        this._frame_textures_ready = false;
    }


    /** 値を作るステージ */
    readonly stage: RenderStage;


    /** 値を作るときの `RenderStage.ldr_output` */
    readonly ldr_output: boolean;


    /**
     * フレームテクスチャや点光源グリッドを使う uniform の計算を有効にする
     *
     * 点光源グリッドの構築とフレームテクスチャの登録を済ませてから呼ぶ。
     */
    allowFrameTextureValues(): void
    {
        this._frame_textures_ready = true;
    }


    /**
     * ブロックの値を取得する。初回は値を計算する
     *
     * 初回の計算時には、ステージの現在の `ldr_output` がこの表の `ldr_output` と一致している必要がある。
     *
     * @param entry - ブロックを読むレイアウトのエントリ ({@link entriesOf})
     *
     * @throws Error
     * フォーマットに計算関数が未登録の場合、または準備前にフレームのリソースを使うブロックを要求した場合
     */
    blockOf( entry: StageUniforms.Entry ): StageUniforms.Block
    {
        const format = entry.format;
        let block = this._blocks.get( format );
        if ( block !== undefined ) return block;

        const registered = registry.get( format );
        if ( registered === undefined ) {
            throw new Error( `mapray: no stage uniform values are registered for '${entry.name}'` );
        }
        if ( registered.reads_frame_textures && !this._frame_textures_ready ) {
            throw new Error( "mapray: stage uniform values were requested before the stage registered its frame textures" );
        }
        // display_to_scene などの getter はステージの現在の出力モードに依存する。
        cfa_assert( this.stage.ldr_output === this.ldr_output );
        const values = registered.compute( this.stage, this.ldr_output );
        const f32 = new Float32Array( format.byte_size / 4 );
        const i32 = new Int32Array( f32.buffer );
        format.writeValues( f32, i32, values );
        block = { f32, i32, values };
        this._blocks.set( format, block );
        return block;
    }


    /**
     * ブロックの値を作る関数を登録する
     *
     * `StageBlocks` が、フォーマットごとに 1 回だけ呼ぶ。関数が省略したメンバーは、バッファ上では 0 のままになる。
     * WebGL2 の個別転送では、関数が返した名前の uniform だけを更新する。
     *
     * @param format               - ブロックのフォーマット
     * @param compute              - 値を作る関数
     * @param reads_frame_textures - フレームテクスチャまたは点光源グリッドを使う場合は `true`
     *
     * @throws Error
     * 同じフォーマットを 2 回登録したとき
     */
    static register( format:               UniformBufferFormat,
                     compute:              StageUniforms.Compute,
                     reads_frame_textures: boolean = false ): void
    {
        if ( registry.has( format ) ) {
            throw new Error( "mapray: stage uniform values are already registered for this uniform block" );
        }
        registry.set( format, { compute, reads_frame_textures } );
    }


    /**
     * レイアウトのうち、ステージごとのブロックを読むエントリ
     *
     * フォーマット付きの uniform バッファが対象。動的オフセットまたは `whole_buffer` を使うエントリは除く。
     *
     * @param layout - バインドグループレイアウト
     */
    static entriesOf( layout: BindGroupLayout ): readonly StageUniforms.Entry[]
    {
        let entries = stage_entries.get( layout );
        if ( entries === undefined ) {
            entries = Object.freeze( layout.entries.filter( ( entry ): entry is StageUniforms.Entry =>
                BindGroupLayout.takesUniformBuffer( entry ) ) );
            stage_entries.set( layout, entries );
        }
        return entries;
    }


    private readonly _blocks: Map<UniformBufferFormat, StageUniforms.Block>;

    private _frame_textures_ready: boolean;

}


const registry = new Map<UniformBufferFormat, { compute: StageUniforms.Compute, reads_frame_textures: boolean }>();

const stage_entries = new WeakMap<BindGroupLayout, readonly StageUniforms.Entry[]>();


/** @internal */
namespace StageUniforms {


/**
 * ブロックの値を作る関数
 *
 * ステージとビューアの状態から値を計算する。返した値は直後にバッファへコピーするため、配列を再利用できる。
 *
 * @internal
 */
export type Compute = ( stage: RenderStage, ldr_output: boolean ) => UniformBufferFormat.Values;


/**
 * 計算したブロックの値
 *
 * @internal
 */
export interface Block {

    /** ブロックを浮動小数点数として参照するビュー */
    readonly f32: Float32Array;

    /** 同じバッファを符号付き整数として参照するビュー */
    readonly i32: Int32Array;

    /**
     * WebGL2 の個別転送で送る uniform の名前をキーに持つ辞書。
     *
     * 値の配列は計算関数が再利用できるため、計算時点の値は `f32` と `i32` から読む。
     */
    readonly values: UniformBufferFormat.Values;

}


/**
 * ステージごとのブロックを読むレイアウトのエントリ
 *
 * @internal
 */
export interface Entry extends BindGroupLayout.Entry {
    readonly format: UniformBufferFormat;
}


} // namespace StageUniforms


/** @internal */
export default StageUniforms;
