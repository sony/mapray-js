/**
 * モデル用テクスチャ
 *
 * {@link Scene.createTexture} で生成し、{@link PbrMaterial.TextureRef.texture} に設定する。
 * アプリケーション側でこのインターフェースを独自に実装してはならない。{@link Scene.createTexture} 以外で生成された
 * オブジェクトや {@link dispose} 済みのテクスチャを設定すると、{@link PbrMaterial} は状態を変えずに例外を投げる。
 *
 * アルファは RGB に乗算せずに転送する (WebGL2 では `UNPACK_PREMULTIPLY_ALPHA_WEBGL` が `false`、WebGPU では `copyExternalImageToTexture` の既定の `premultipliedAlpha: false`)。ただし WebGL2 では `ImageBitmap` にこの設定が効かず、生成時の `premultiplyAlpha` の結果がそのまま載る。乗算しない値を渡すには `createImageBitmap( source, { premultiplyAlpha: "none" } )` で生成すること (既定の `"default"` ではブラウザによって乗算される)。
 */
interface ModelTexture {

    /**
     * テクスチャが GPU メモリ上で占めるバイト数 (推定値、Bytes)
     *
     * 非圧縮テクスチャは生成時の解像度から RGBA8 として算出し、ミップマップを生成した場合は 4/3 倍を計上する。
     * 圧縮テクスチャ (BC1・BC3・ETC2・ETC2 EAC) は、全ミップレベルの圧縮データの実バイト数の合計となる。
     * {@link dispose} 呼び出し後は `0` を返す。
     */
    readonly byte_size: number;


    /**
     * テクスチャの指定矩形領域をピクセルデータで部分更新する
     *
     * {@link ModelTexture.Option.flip_y} を `false` に指定して生成した非圧縮テクスチャに対してのみ使用できる。
     * ピクセルデータは上下反転を行わずにミップレベル 0 へ転送されるため、既定値 (`flip_y: true`) で生成したテクスチャでは上下が逆の行に書き込まれてしまう。
     * ミップマップの再生成は行われない。
     *
     * @param x       左端の X 座標 (テクセル単位)
     * @param y       下端の Y 座標 (テクセル単位)
     * @param width   更新領域の幅 (テクセル単位)
     * @param height  更新領域の高さ (テクセル単位)
     * @param data    RGBA8 形式のピクセルデータ (`width * height * 4` バイト)
     */
    updateSubImage( x: number, y: number, width: number, height: number, data: Uint8Array ): void;


    /**
     * GPU テクスチャリソースを破棄する
     *
     * 破棄済みのテクスチャを {@link PbrMaterial} に設定すると例外が投げられる。
     */
    dispose(): void;

}


namespace ModelTexture {


/**
 * {@link Scene.createTexture} のオプション
 */
export interface Option {

    /**
     * テクセルを sRGB 色空間として格納するかどうか
     *
     * `true` の場合、シェーダでのサンプリング時に GPU ハードウェアによってリニア色空間へデコードされる (テクスチャフィルタリングもリニア空間で行われる)。
     * カラーテクスチャ (ベースカラー・エミッシブ・スペキュラカラー・シーンカラー) に指定し、法線マップ・ラフネス・メタリック・オクルージョンなどの非カラー (リニア) データには指定しない。
     *
     * @defaultValue `false`
     */
    srgb?: boolean;

    /**
     * テクスチャへの転送時に画像を上下反転するかどうか
     *
     * {@link ModelTexture.updateSubImage} で部分更新を行うテクスチャでは `false` を指定する。
     *
     * @defaultValue `true`
     */
    flip_y?: boolean;

}


} // namespace ModelTexture


export default ModelTexture;
