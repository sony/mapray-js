/**
 * デバッグ統計
 *
 * エンジン開発用の統計オブジェクトである。
 *
 * NOTE: オブジェクトの振舞いはエンジンの実装に依存するため、一般アプリの開発では使用できない。
 */
class DebugStats {

    /**
     *  リクエスト待ちの DEM 数
     */
    num_wait_reqs_dem: number;

    /**
     *  リクエスト待ちの画像数
     */
    num_wait_reqs_img: number;

    /**
     *  描画地表断片数
     */
    num_drawing_flakes: number;

    /**
     *  描画地表断頂点数
     */
    num_drawing_flake_vertices: number;

    /**
     *  地表断片処理 A の数
     */
    num_procA_flakes: number;

    /**
     *  地表断片処理 B の数
     */
    num_procB_flakes: number;

    /**
     *  3D Tiles のロード済みメッシュ数
     */
    num_3dtiles_meshes: number;

    /**
     *  3D Tiles のテクスチャ枚数
     */
    num_3dtiles_textures: number;

    /**
     *  3D Tiles のテクスチャの GPU バイト数 (非圧縮は RGBA 8bit 換算の推定値、圧縮済みは圧縮データの実バイト数)
     */
    num_3dtiles_texture_bytes: number;

    /**
     *  3D Tiles の頂点・インデックスバッファの GPU バイト数
     */
    num_3dtiles_buffer_bytes: number;

    /**
     *  CSM 影キャスタ深度パスの draw call 数 (全カスケード合計。ベイクをスキップしたフレームは 0)
     */
    readonly num_shadow_caster_draws: number;

    /**
     *  CSM 影キャスタ深度パスのカスケード別 draw call 数
     */
    readonly num_shadow_caster_draws_by_cascade: readonly number[];

    /**
     *  CSM 影キャスタのカスケード錐台カリングでスキップされた draw 数
     */
    readonly num_shadow_casters_culled: number;

    /**
     * シーングラフの描画単位のうち、視錐台カリングを通過して描画された数 (メインカラーパスのみ)
     */
    readonly num_scene_renderables_drawn: number;

    /**
     * シーングラフの描画単位のうち、メインカメラの視錐台外としてカリングされた数 (メインカラーパスのみ)。
     * インスタンスグループは、グループ全体のバウンディングスフィアがメインカメラの視錐台外であれば LOD レベル数にかかわらず 1 として計上される。
     */
    readonly num_scene_renderables_culled: number;

    /**
     * シーングラフの描画においてシェーダプログラムをバインドした回数 (メインカラーパスのみ)。
     * 同一プログラムが連続する描画単位では再バインドされない。
     */
    readonly num_scene_program_binds: number;

    /**
     * ライトグリッドのセルあたり上限超過により棄却されたライト登録数の累計
     */
    readonly num_punctual_cell_overflow: number;

    /**
     * ライトグリッドのライトインデックスリスト容量超過により棄却されたライト登録数の累計
     */
    readonly num_punctual_list_overflow: number;

    /**
     *
     */
    constructor()
    {
        this.num_wait_reqs_dem          = 0;
        this.num_wait_reqs_img          = 0;
        this.num_drawing_flakes         = 0;
        this.num_drawing_flake_vertices = 0;
        this.num_procA_flakes           = 0;
        this.num_procB_flakes           = 0;
        this.num_3dtiles_meshes         = 0;
        this.num_3dtiles_textures       = 0;
        this.num_3dtiles_texture_bytes  = 0;
        this.num_3dtiles_buffer_bytes   = 0;
        this.num_shadow_caster_draws    = 0;
        this.num_shadow_caster_draws_by_cascade = [ 0, 0, 0, 0 ];
        this.num_shadow_casters_culled  = 0;
        this.num_scene_renderables_drawn  = 0;
        this.num_scene_renderables_culled = 0;
        this.num_scene_program_binds  = 0;
        this.num_punctual_cell_overflow = 0;
        this.num_punctual_list_overflow = 0;
    }


    /**
     * 統計値をクリア
     * @package
     */
    clearStats(): void
    {
        const self = this as WritableDebugStats;
        this.num_wait_reqs_dem          = 0;
        this.num_wait_reqs_img          = 0;
        this.num_drawing_flakes         = 0;
        this.num_drawing_flake_vertices = 0;
        this.num_procA_flakes           = 0;
        this.num_procB_flakes           = 0;
        this.num_3dtiles_meshes         = 0;
        this.num_3dtiles_textures       = 0;
        this.num_3dtiles_texture_bytes  = 0;
        this.num_3dtiles_buffer_bytes   = 0;
        self.num_shadow_caster_draws    = 0;
        self.num_shadow_caster_draws_by_cascade.fill( 0 );
        self.num_shadow_casters_culled  = 0;
        self.num_scene_renderables_drawn  = 0;
        self.num_scene_renderables_culled = 0;
        self.num_scene_program_binds  = 0;
        self.num_punctual_cell_overflow = 0;
        self.num_punctual_list_overflow = 0;
    }


    /**
     * 更新が完了したときに呼び出される
     */
    onUpdate(): void
    {
    }

}


/**
 * エンジンが {@link DebugStats} の読み取り専用の項目に書き込むときの型
 * @internal
 */
export type WritableDebugStats = { -readonly [K in keyof DebugStats]: DebugStats[K] } & { num_shadow_caster_draws_by_cascade: number[] };


export default DebugStats;
