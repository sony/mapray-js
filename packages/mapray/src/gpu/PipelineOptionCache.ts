/**
 * バリアント、描画先、レンダーステートの組み合わせごとにパイプラインのディスクリプタを再利用する。
 *
 * 同じディスクリプタを `Mesh.resolveOption` と `Device.getPipeline` に渡すことで、
 * 描画のたびにシェーダを前処理せずに済む。内容が同じバリアントには同じオブジェクトを渡す。
 *
 * @internal
 */

import type RenderPass from "./RenderPass";
import type RenderPipeline from "./RenderPipeline";
import type RenderState from "./RenderState";


class PipelineOptionCache {

    /**
     * キャッシュ済みのディスクリプタ。該当するディスクリプタがない組は `null`、未登録の組は `undefined`。
     *
     * @param variant      - バリアント
     * @param pass         - 描画先
     * @param render_state - レンダーステート
     */
    static find( variant:      object,
                 pass:         RenderPass,
                 render_state: RenderState ): RenderPipeline.Option | null | undefined
    {
        return PipelineOptionCache._table.get( variant )?.get( pass )?.get( render_state );
    }


    /**
     * ディスクリプタをキャッシュに登録する
     *
     * @param variant      - バリアント
     * @param pass         - 描画先
     * @param render_state - レンダーステート
     * @param option       - ディスクリプタ。該当する設定がなければ `null`。登録後は変更しないこと
     */
    static store( variant:      object,
                  pass:         RenderPass,
                  render_state: RenderState,
                  option:       RenderPipeline.Option | null ): void
    {
        const table = PipelineOptionCache._table;
        let by_pass = table.get( variant );
        if ( by_pass === undefined ) {
            by_pass = new WeakMap();
            table.set( variant, by_pass );
        }
        let by_state = by_pass.get( pass );
        if ( by_state === undefined ) {
            by_state = new WeakMap();
            by_pass.set( pass, by_state );
        }
        by_state.set( render_state, option );
    }


    /**
     * キャッシュ済みのディスクリプタを取得する。未登録の場合は `build` で生成して保存する。
     *
     * 描画ごとに関数を生成せずに済むよう、`build` には既存の関数を渡す。
     *
     * @param variant      - バリアント。`build` の第 3 引数に渡す
     * @param pass         - 描画先
     * @param render_state - レンダーステート
     * @param build        - ディスクリプタを作る関数
     */
    static get<V extends object>( variant:      V,
                                  pass:         RenderPass,
                                  render_state: RenderState,
                                  build:        ( pass: RenderPass, render_state: RenderState, variant: V ) => RenderPipeline.Option ): RenderPipeline.Option
    {
        const known = PipelineOptionCache.find( variant, pass, render_state );
        if ( known ) return known;

        const made = build( pass, render_state, variant );
        PipelineOptionCache.store( variant, pass, render_state, made );
        return made;
    }


    private static readonly _table =
        new WeakMap<object, WeakMap<RenderPass, WeakMap<RenderState, RenderPipeline.Option | null>>>();

}


export default PipelineOptionCache;
