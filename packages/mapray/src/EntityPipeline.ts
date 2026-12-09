/**
 * エンティティの描画パイプラインに共通するディスクリプタのフィールド。
 *
 * @internal
 */

import type BindGroupLayout from "./gpu/BindGroupLayout";
import RenderPipeline from "./gpu/RenderPipeline";


namespace EntityPipeline {


/**
 * RID のバリアントで差し替えるフラグメントシェーダ
 */
export interface RidFragment {

    /** GLSL のフラグメントシェーダ */
    glsl: string;

    /** WGSL のフラグメントシェーダ */
    wgsl: string;

    /** WGSL のエラーメッセージ用の名前 */
    wgsl_origin: string;

    /**
     * バインドグループレイアウト
     *
     * RID のシェーダが使わないテクスチャまでバインドを要求しないよう、必要なリソースだけを宣言する。
     *
     * @defaultValue 通常のバリアントのレイアウト
     */
    bind_group_layouts?: readonly BindGroupLayout[];

}


/**
 * {@link describe} に渡すディスクリプタ。エンティティは GLSL を持ち、出力の数は {@link describe} が決める
 */
export type Description = Omit<RenderPipeline.Description, "glsl" | "color_outputs"> & { glsl: RenderPipeline.GlslSource };


/**
 * エンティティのパイプラインの生成オプションを作る
 *
 * @param d            - 通常のバリアントのディスクリプタ
 * @param rid          - RID のバリアントか
 * @param rid_fragment - RID のバリアントで差し替えるフラグメントシェーダ。RID をマクロで分けるパイプラインは渡さない
 */
export function describe( d:             Description,
                          rid:           boolean = false,
                          rid_fragment?: RidFragment ): RenderPipeline.Option
{
    const replaced = ( rid && rid_fragment !== undefined ) ? {
        ...d,
        glsl: { ...d.glsl, fragment: rid_fragment.glsl },
        wgsl: { ...d.wgsl, fragment: rid_fragment.wgsl, fragment_origin: rid_fragment.wgsl_origin },
        bind_group_layouts: rid_fragment.bind_group_layouts ?? d.bind_group_layouts,
    } : d;
    // ピッキングでは RID のアタッチメントだけを更新し、地物 ID は書き込まない。
    return RenderPipeline.describe( { ...replaced, color_outputs: 1 } );
}


} // namespace EntityPipeline


export default EntityPipeline;
