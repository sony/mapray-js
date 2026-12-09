/**
 * テクスチャの圧縮の種類
 *
 * - `"bc"`: アルファなしは BC1、アルファありは BC3
 * - `"etc2"`: アルファなしは ETC2 RGB8、アルファありは ETC2 RGBA8 EAC
 */
type TextureCompression = "bc" | "etc2";


/**
 * 圧縮済みのミップマップ列
 *
 * ワーカーから `postMessage` で渡せる圧縮データ。`compression` と `alpha` でフォーマットを指定する。
 *
 * `data` に各レベルのブロックをレベル 0 から順に、パディングなしで格納する。
 * ブロックは 4×4 テクセル。BC1 と ETC2 RGB8 は 1 ブロック 8 バイト、BC3 と ETC2 RGBA8 EAC は 16 バイト。
 * `data` のバイト長は `levels` 分の合計と一致させる。
 *
 * @internal
 */
export interface CompressedTextureData {
    /** 圧縮の種類 */
    compression: TextureCompression;
    /** アルファを持つか (BC3 と ETC2 RGBA8 EAC なら `true`) */
    alpha: boolean;
    /** ミップレベル 0 の幅 (ピクセル)。4 の倍数 */
    width: number;
    /** ミップレベル 0 の高さ (ピクセル)。4 の倍数 */
    height: number;
    /** 格納されているミップレベル数 (ミップレベル 0 のみの場合は 1) */
    levels: number;
    data: ArrayBuffer;
}


export default TextureCompression;
