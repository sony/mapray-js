import type BindGroupLayout from "./BindGroupLayout";
import RenderPipeline from "./RenderPipeline";
import ShaderPreprocessor from "./ShaderPreprocessor";
import { WGSL_INCLUDES } from "../shader/wgsl/common";


/**
 * コンピュートパイプライン
 *
 * WebGPU 専用。利用できるかどうかは {@link Device.supports_compute} で確認できる。
 */
abstract class ComputePipeline {

    /** バインドグループレイアウト。インデックスが `@group` の番号になる */
    readonly bind_group_layouts: readonly BindGroupLayout[];

    /** WGSL の入口 */
    readonly entry_point: string;


    protected constructor( option: ComputePipeline.Option )
    {
        ComputePipeline.validate( option );

        this.bind_group_layouts = option.bind_group_layouts;
        this.entry_point        = option.entry_point ?? "main";
    }


    /**
     * リソースを破棄する
     */
    abstract destroy(): void;

}


namespace ComputePipeline {

/**
 * シェーダのソース
 *
 * コンピュートシェーダは WGSL で指定する。
 */
export interface ShaderSource {

    /** WebGPU が使う compute シェーダ */
    compute_wgsl: string;

}


/**
 * パイプラインの生成オプション
 */
export interface Option {

    /** デバッグ用の名前 */
    label?: string;

    /** シェーダのソース */
    shader: ShaderSource;

    /** バインドグループレイアウト。インデックスが `@group` の番号になる */
    bind_group_layouts: BindGroupLayout[];

    /** WGSL の入口 @defaultValue `"main"` */
    entry_point?: string;

}


/**
 * WGSL とバインドグループのレイアウトを指定するディスクリプタ
 *
 * {@link describe} で {@link Option} に変換する。
 */
export interface Description {

    /** デバッグ用の名前 */
    label: string;

    /** compute シェーダの WGSL */
    compute: string;

    /** エラーメッセージ用の名前 @defaultValue `` `${label}.comp.wgsl` `` */
    compute_origin?: string;

    /** プリプロセッサの初期マクロ */
    defines?: { [name: string]: string };

    /** `#include` の対応表。既定の登録表 (`shader/wgsl/common`) に上書きマージする */
    includes?: { [path: string]: string };

    /** プリアンブルの後・本文の前に置く WGSL。前処理は通さない */
    prelude?: string;

    /** バインドグループレイアウト。インデックスが `@group` の番号になる */
    bind_group_layouts: BindGroupLayout[];

    /** WGSL の入口 @defaultValue `"main"` */
    entry_point?: string;

}


/**
 * ディスクリプタからパイプラインの生成オプションを作る
 *
 * uniform の構造体とバインディングの宣言を `bind_group_layouts` から生成し、シェーダの先頭に追加する。
 *
 * @param d - ディスクリプタ
 */
export function describe( d: Description ): Option
{
    const includes = { ...WGSL_INCLUDES, ...( d.includes ?? {} ) };
    const body = new ShaderPreprocessor( { includes, defines: d.defines ?? {} } )
        .process( d.compute, d.compute_origin ?? `${d.label}.comp.wgsl` );

    return {
        label: d.label,
        shader: { compute_wgsl: RenderPipeline.wgslHead( d.bind_group_layouts ) + ( d.prelude ?? "" ) + body },
        bind_group_layouts: d.bind_group_layouts,
        entry_point:        d.entry_point,
    };
}


/**
 * オプションを検証する
 *
 * @param option - 生成オプション
 *
 * @throws Error
 * WebGPU で利用できない設定の組み合わせを指定したとき
 */
export function validate( option: Option ): void
{
    if ( option.bind_group_layouts.some( ( layout, i ) => layout.group !== i ) ) {
        throw new Error( "mapray: bind group layouts must be given in group order" );
    }
    if ( !option.shader.compute_wgsl ) {
        throw new Error( "mapray: no WGSL source was given to the compute pipeline" );
    }
}


/**
 * パイプラインの設定からキャッシュキーを生成する
 *
 * @param option - 生成オプション
 */
export function key( option: Option ): string
{
    return [
        option.shader.compute_wgsl,
        option.bind_group_layouts.map( layout => layout.key ).join( "|" ),
        option.entry_point ?? "main",
    ].join( "\n" );
}

} // namespace ComputePipeline


export default ComputePipeline;
