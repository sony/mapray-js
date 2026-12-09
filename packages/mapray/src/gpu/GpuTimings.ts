/**
 * GPU 時間の計測 ({@link Device.timings})
 *
 * WebGL2 は {@link begin} から {@link end} までの GPU 時間を `TIME_ELAPSED_EXT` で計測する。
 * 計測は入れ子にできず、計測中に {@link begin} を呼ぶと `false` を返す。
 *
 * WebGPU は区間内で開始したパスの GPU 時間を合計する。パスがなければ結果は得られない。
 * パスの時間は、それより前に開いたパスが終わってから、そのパスが終わるまでで、前のパスと重なった時間は前のパスに数える。
 * 計測を入れ子にした場合は、内側の計測の対象となるパスも外側の合計に含まれる。
 *
 * 結果は非同期で取得するため、{@link collect} で取得できるまでに数フレームかかる。
 */
interface GpuTimings {

    /**
     * 指定したラベルで計測を開始する
     *
     * @param label - 計測のラベル
     *
     * @return 計測を開始できた場合は `true`
     */
    begin( label: string ): boolean;


    /**
     * {@link begin} で始めた区間を閉じる
     *
     * 指定したラベルを計測していなければ何もしない。
     *
     * @param label - {@link begin} に渡したラベル
     */
    end( label: string ): void;


    /**
     * 取得可能になった計測結果を返す
     *
     * 各フレームの先頭で 1 回呼ぶ。WebGPU では、この呼び出しがフレームの区切りになる。
     *
     * @return ラベルごとの計測時間 (ミリ秒)。GPU が計測を無効にした場合は `null`
     */
    collect(): ReadonlyMap<string, number> | null;


    /**
     * 保留中の計測と読み戻し中の結果を破棄する
     */
    clear(): void;


    /**
     * 始めたが、まだ結果を読めていない計測の数
     *
     * WebGL2 は進行中と保留中のクエリの数、WebGPU は読み戻し中のバッファの数。
     */
    get pending_count(): number;


    /**
     * GPU リソースを解放する
     */
    dispose(): void;

}


export default GpuTimings;
