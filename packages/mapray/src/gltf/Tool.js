import Context from "./Context";
import DracoModuleLoader from "./DracoModuleLoader";


/**
 * glTF 関連のツール
 *
 * @memberof mapray.gltf
 * @private
 */
class Tool {

    /**
     * @summary glTF データを解析してオブジェクトを構築
     *
     * @param  {object} body       データの本体 ( JSON オブジェクト or glb(ArrayBuffer) )
     * @param  {object} [options]  オプション集合
     * @param  {string} [options.base_resouece]     基底となるリソース
     * @param  {any} [options.binary_type]  バイナリタイプ
     * @param  {any} [options.image_type]   イメージタイプ (バイト列を返す型なら Context.decodeImage で復号する)
     * @param  {string[]} [options.supported_extensions]  ローダーを呼び出す側が対応できる glTF 拡張機能のリスト
     * @param  {boolean} [options.decode_buffer_view_image]  bufferView の画像を ImageBitmap にデコードするか
     * @param  {object} [options.meshopt_decoder]  EXT_meshopt_compression の復号器 (src/wasm/meshopt_decoder.js の MeshoptDecoder)。省略すると拡張に非対応になる。拡張が必須か、圧縮された bufferView の元のバッファに実体が無ければ unsupported_extension で読み込みに失敗し、実体があれば圧縮されていないバッファを読む
     * @param  {object} [options.ktx2_transcoder]  KHR_texture_basisu の変換器 ({@link mapray.gltf.Ktx2Transcoder})。省略すると拡張に非対応で、core の画像があればそちらを使う
     * @param  {number} [options.max_accessor_count]  accessor.count の合計の上限 (省略時は無制限)
     * @param  {function(Blob): Promise<ImageBitmap>} [options.decode_data_image]  data: URI の画像のデコード (省略時は createImageBitmap)
     * @param  {boolean} [options.scene_from_nodes]  scenes の無いファイルを、親を持たないノードを最上位に並べたシーン 1 つとして読むか (nodes も無ければ、メッシュごとに変換なしのノードを並べる。既定は false で、シーン 0 個)
     * @param  {function(mapray.MaprayError)} [options.log]  読み込みを継続可能な問題 (未対応拡張のスキップなど) のログ出力先。
     *                                    省略時は、バッファ取得失敗や Draco デコード失敗などを console に出力する。読み込み自体の失敗は返却する Promise の reject で通知し、このコールバックには渡さない
     *                                    (複数同時に失敗した場合の 2 件目以降のみ level: error でログに渡す)。reject 理由は、エラーコードが定まる失敗であれば
     *                                    {@link mapray.MaprayError} (外部リソース取得失敗は `fetch_error`、必須拡張の未対応は `unsupported_extension` など)
     * @return {Promise}           読込み Promise (mapray.gltf.Content)
     */
    static
    load( body, options )
    {
        const context = new Context( body, options );
        return context.load();
    }

    static
    async loadDracoModule()
    {
        const loader = new DracoModuleLoader();
        await loader.load();
    }

}


export default Tool;
