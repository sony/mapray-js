import bc1_factory from "../../wasm/bc1.js";
import bc1_base64 from "../../wasm/bc1.wasm";
import type { CompressedTextureData } from "../../gpu/TextureCompression";
import { createEncoder } from "./CompressedTextureEncoder";


const encode = createEncoder( {
    prefix: "bc1",
    factory: bc1_factory,
    wasm_base64: bc1_base64,
    compression: "bc",
    high_quality: 0,   // stb_dxt の高品質モード (約 1.4 倍の時間) は使わない
} );


/**
 * デコード済み画像を BC1 のミップマップ列に圧縮する。
 *
 * BC1 はアルファを持てないので、255 未満のアルファを含む画像は `null` を返し、
 * 呼び出し側は非圧縮のまま使う。`ignore_alpha` が真なら、アルファを 255 とみなして圧縮する
 * (glTF の OPAQUE のマテリアルと自己発光のテクスチャは、仕様上アルファを使わない)。
 */
export async function encodeBc1( image: ImageBitmap, ignore_alpha = false ): Promise<CompressedTextureData | null>
{
    return encode( image, ignore_alpha );
}
