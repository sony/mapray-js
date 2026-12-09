/**
 * モデルメッシュ
 *
 * {@link Scene.createMesh} やプリミティブ生成メソッド ({@link Scene.createBoxMesh} など) によって生成され、
 * {@link MeshNode} や {@link InstancedMeshNode.Part.mesh} に設定して使用する。
 * アプリケーション側でこのインターフェースを独自に実装したオブジェクトは使用できない。{@link Scene} が生成したインスタンス以外を
 * {@link MeshNode} 等に設定した場合、そのノードは描画されずエラーログが出力される。
 */
interface ModelMesh {

    /**
     * 頂点バッファおよびインデックスバッファの GPU リソースを破棄する
     *
     * 破棄したメッシュを {@link MeshNode} や {@link InstancedMeshNode} に渡すと例外になる。
     */
    dispose(): void;

}


export default ModelMesh;
