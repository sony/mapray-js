import type TextureCompression from "../../gpu/TextureCompression";
import type { CompressedTextureData } from "../../gpu/TextureCompression";


/** `wasm/bc1` / `wasm/etc2` の Emscripten モジュール。関数名は `_<prefix>_encoder_*` */
type EncoderModule = { HEAPU8: Uint8Array } & Record<string, unknown>;


/** エンコーダごとに違うもの */
export interface EncoderSpec {
    /** wasm の関数名の接頭辞 (`bc1` / `etc2`) */
    prefix: string;

    factory: ( options: { wasmBinary: ArrayBuffer, locateFile: ( path: string ) => string } ) => unknown;

    wasm_base64: string;

    /** 圧縮の種類。エンコーダはアルファ無しのフォーマット (BC1・ETC2 RGB8) だけを作る */
    compression: TextureCompression;

    /** `<prefix>_encoder_encode` の high_quality 引数 */
    high_quality: number;
}


/**
 * デコード済み画像をミップマップ列に圧縮する関数を作る (アルファの扱いは {@link encodeBc1} と同じ)。
 */
export function createEncoder( spec: EncoderSpec ): ( image: ImageBitmap, ignore_alpha: boolean ) => Promise<CompressedTextureData | null>
{
    let module_promise: Promise<EncoderModule> | undefined;

    /** wasm はワーカごとに 1 回だけコンパイルし、そのワーカ内で使い回す */
    const getModule = (): Promise<EncoderModule> => {
        if ( !module_promise ) {
            const binary = Uint8Array.from( atob( spec.wasm_base64 ), c => c.charCodeAt( 0 ) );
            // wasmBinary を渡してもグルーは wasm の URL を組み立てる。既定の基準は Blob ワーカの blob: URL で、
            // new URL() が Invalid URL を投げるので、基準を使わない locateFile に差し替える
            module_promise = spec.factory( { wasmBinary: binary.buffer, locateFile: path => path } ) as Promise<EncoderModule>;
        }
        return module_promise;
    };

    return async ( image, ignore_alpha ) => {
        // WebGL は S3TC の level 0 の幅と高さが 4 の倍数でないと compressedTexImage2D を拒否し、テクスチャが黒く描かれる。
        // UV は 0〜1 なので、次の 4 の倍数へ引き伸ばしても貼り付く位置は変わらない
        const width = ( image.width + 3 ) & ~3;
        const height = ( image.height + 3 ) & ~3;

        const canvas = new OffscreenCanvas( width, height );
        const ctx = canvas.getContext( "2d", { willReadFrequently: true } );
        if ( !ctx ) {
            return null;
        }
        ctx.drawImage( image, 0, 0, width, height );
        const rgba = ctx.getImageData( 0, 0, width, height ).data;
        if ( ignore_alpha ) {
            // エンコーダはアルファが一定である前提で色を選ぶので 255 に揃える。
            // 乗算済みのため、アルファ 0 の画素はもう黒になっている
            for ( let i = 3; i < rgba.length; i += 4 ) {
                rgba[i] = 255;
            }
        }

        const mod = await getModule();
        const call = ( name: string, ...args: number[] ) => ( mod[`_${spec.prefix}_encoder_${name}`] as ( ...a: number[] ) => number )( ...args );

        const enc = call( "create", width, height );
        if ( !enc ) {
            // wasm 側の寸法上限を超えた場合。MeshLoader で絞っているので通常は来ない
            return null;
        }
        try {
            mod.HEAPU8.set( rgba, call( "get_input", enc ) );
            if ( call( "has_alpha", enc ) ) {
                return null;
            }
            const levels = call( "encode", enc, 1, spec.high_quality );
            const begin = call( "get_output", enc );
            const size = call( "get_output_size", enc );
            // wasm のヒープは次の encode で書き換わるので、転送用に複製する
            const data = mod.HEAPU8.slice( begin, begin + size ).buffer;
            return { compression: spec.compression, alpha: false, width, height, levels, data };
        }
        finally {
            call( "destroy", enc );
        }
    };
}
