import etc2_factory from "../../wasm/etc2.js";
import etc2_base64 from "../../wasm/etc2.wasm";
import type { CompressedTextureData } from "../../gpu/TextureCompression";
import { createEncoder } from "./CompressedTextureEncoder";


const encode = createEncoder( {
    prefix: "etc2",
    factory: etc2_factory,
    wasm_base64: etc2_base64,
    compression: "etc2",
    high_quality: 1,   // T/H モードも探索する (平坦な色の境界が改善する)
} );


/**
 * デコード済み画像を ETC2 RGB8 のミップマップ列に圧縮する。
 *
 * ETC2 RGB8 はアルファを持てないので、255 未満のアルファを含む画像は `null` を返し、
 * 呼び出し側は非圧縮のまま使う。`ignore_alpha` が真なら、アルファを 255 とみなして圧縮する
 * (glTF の OPAQUE のマテリアルと自己発光のテクスチャは、仕様上アルファを使わない)。
 */
export async function encodeEtc2( image: ImageBitmap, ignore_alpha = false ): Promise<CompressedTextureData | null>
{
    return encode( image, ignore_alpha );
}
