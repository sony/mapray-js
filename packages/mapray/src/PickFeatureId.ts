/**
 * pick の 2 枚目カラーアタッチメント (COLOR_ATTACHMENT1) に feature ID を焼く
 * 取り決めを 1 箇所に集めたモジュール。
 *
 * 次の 2 つは、食い違うと pick が別の feature を返すので、ここにまとめる。
 * RID の予約値 ({@link RESERVED_RID}) も同じ理由でここに置く。
 *
 * - GPU 側の符号化: {@link FEATURE_ID_FS_PREAMBLE} の `mapray_encodeFeatureId()`
 *   (32bit 値を下位バイトから RGBA8 へ)
 * - CPU 側の復元: {@link decodeFeatureId}
 *
 * 使用側は 3D Tiles (`Tiles3DScene` / `TileRenderer` / `Tiles3DMaterial`) と
 * b3dtile (`B3dScene` / `shader/b3d_rid.frag`)、読み戻しは `PickTool`。
 *
 * @internal
 */


/**
 * pick FBO の RID (COLOR_ATTACHMENT0) の予約値。
 *
 * `B3D_SCENE` / `TILES_3D` は「タイル単位に rid を採番できなかった」ときの
 * フォールバックで、カテゴリだけを伝える (RID 16bit 溢れ)。
 * pick はこの値を見てカテゴリを決め、feature の特定は CPU レイに委ねる。
 * b3dtile と 3D Tiles で別の値なのは、フォールバックでもカテゴリを取り違えないため。
 *
 * 動的な rid は {@link RESERVED_RID.NUM_RESERVED} から採番する。
 *
 * @internal
 */
export const RESERVED_RID = Object.freeze( {
    /** 何も描かれていない */
    NONE: 0,
    /** 地表 */
    GROUND: 1,
    /** b3dtile (タイル未登録) */
    B3D_SCENE: 2,
    /** 3D Tiles (タイル未登録) */
    TILES_3D: 3,
    /** 予約値の個数 */
    NUM_RESERVED: 4,
} );


/**
 * RID フラグメントシェーダ (GLSL ES 3.0) の先頭に置く共通宣言。
 *
 * feature ID を RGBA8 (下位バイトから) へ焼く `mapray_encodeFeatureId()` と、
 * それが要求する精度指定を含む。`#version` 行と `#define` の後に連結すること。
 *
 * @internal
 */
export const FEATURE_ID_FS_PREAMBLE = `precision highp float;
precision highp int;

// 32bit の feature ID / パレットインデックスを下位バイトから RGBA8 へ焼く。
// 復元は PickFeatureId.decodeFeatureId()。
vec4 mapray_encodeFeatureId( float id )
{
    // id + 0.5 は 2^23 以上で float32 の間隔 1 のちょうど中間になり、奇数が偶数へ丸められる。
    // FLOAT の feature ID が整数から僅かにずれても拾えるよう、round() で丸める。
    uint i = uint( round( id ) );
    return vec4(
        float(  i        & 0xFFu ),
        float( (i >>  8) & 0xFFu ),
        float( (i >> 16) & 0xFFu ),
        float( (i >> 24) & 0xFFu )
    ) / 255.0;
}
`;


/**
 * `readPixels` した RGBA8 から feature ID を復元する。
 *
 * `mapray_encodeFeatureId()` の逆変換。float 経由なので厳密に表現できるのは
 * 2^24 までで、これはスタイルテクスチャ側と同じ制約。
 *
 * @param pixels  RGBA8 で読み戻した画素列
 * @param offset  対象画素の先頭バイト位置
 *
 * @internal
 */
export function decodeFeatureId( pixels: Uint8Array, offset: number ): number
{
    return pixels[offset]
        + pixels[offset + 1] * 256
        + pixels[offset + 2] * 65536
        + pixels[offset + 3] * 16777216;
}
