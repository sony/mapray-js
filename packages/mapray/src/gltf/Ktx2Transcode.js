// basis_transcoder の transcoder_texture_format
const TRANSCODER_FORMAT = { ETC1_RGB: 0, ETC2_RGBA: 1, BC1_RGB: 2, BC3_RGBA: 3, RGBA32: 13 };

/** 非圧縮 RGBA8 ピクセルデータへの変換 (compression と alpha は undefined) */
const RGBA32 = { transcoder_format: TRANSCODER_FORMAT.RGBA32, compression: undefined, alpha: undefined };


/**
 * トランスコード先のテクスチャフォーマットを選択する
 *
 * @param {"bc" | "etc2" | null} compression  メインスレッドが選んだ圧縮の種類 (TextureCompression)。null は非圧縮
 * @param {boolean} has_alpha
 * @return {{ transcoder_format: number, compression: "bc" | "etc2" | undefined, alpha: boolean | undefined }}
 *   非圧縮なら compression と alpha は undefined
 */
export function selectKtx2Format( compression, has_alpha )
{
    const alpha = Boolean( has_alpha );
    switch ( compression ) {
        case "bc":
            return { transcoder_format: alpha ? TRANSCODER_FORMAT.BC3_RGBA : TRANSCODER_FORMAT.BC1_RGB, compression, alpha };
        case "etc2":
            return { transcoder_format: alpha ? TRANSCODER_FORMAT.ETC2_RGBA : TRANSCODER_FORMAT.ETC1_RGB, compression, alpha };
        default:
            return RGBA32;
    }
}


/**
 * KTX2 (Basis Universal) のバイナリデータをトランスコードする
 *
 * @param {object}     basis    初期化済みの Basis モジュール
 * @param {Uint8Array} bytes
 * @param {"bc" | "etc2" | null} selected_compression  {@link selectKtx2Format} の compression
 * @return {{ compression?: "bc" | "etc2", alpha?: boolean, width: number, height: number, levels?: number, data: ArrayBuffer | Uint8Array }}
 *   Texture.CompressedData (全ミップレベルを連結) または Texture.PixelData (レベル 0 の非圧縮 RGBA8)
 */
export function transcodeKtx2( basis, bytes, selected_compression )
{
    const file = new basis.KTX2File( bytes );
    try {
        // isValid() は識別子の後が 0 で埋まったファイルも通す。KTX2 の仕様で pixelWidth は 1 以上、faceCount は 1 か 6。
        // pixelHeight 0 は 1D テクスチャで、glTF のテクスチャには使えない
        if ( !file.isValid() || file.getWidth() === 0 || file.getHeight() === 0 || ( file.getFaces() !== 1 && file.getFaces() !== 6 ) ) {
            throw new Error( "invalid KTX2 file" );
        }
        if ( file.isHDR() ) {
            throw new Error( "KTX2 UASTC HDR images are not supported" );
        }
        if ( !file.isETC1S() && !file.isUASTC() ) {
            throw new Error( "KTX2 image is not Basis Universal (ETC1S / UASTC)" );
        }
        if ( file.getFaces() !== 1 || file.getLayers() > 1 ) {
            throw new Error( "KTX2 cube maps and texture arrays are not supported" );
        }
        if ( !file.startTranscoding() ) {
            throw new Error( "KTX2 transcoding failed to start" );
        }

        const width = file.getWidth();
        const height = file.getHeight();
        // ブロック圧縮フォーマットは幅・高さが 4 の倍数である必要があるため、非対応サイズは非圧縮 RGBA8 にフォールバックする。levels == 0 は実行時ミップマップ生成を表す
        const blocks = width % 4 === 0 && height % 4 === 0;
        const { transcoder_format, compression, alpha } = blocks ? selectKtx2Format( selected_compression, file.getHasAlpha() ) : RGBA32;
        const levels = compression === undefined ? 1 : Math.max( 1, file.getLevels() );
        const chunks = [];
        let total = 0;
        for ( let level = 0; level < levels; ++level ) {
            const dst = new Uint8Array( file.getImageTranscodedSizeInBytes( level, 0, 0, transcoder_format ) );
            if ( !file.transcodeImage( dst, level, 0, 0, transcoder_format, 0, -1, -1 ) ) {
                throw new Error( "KTX2 transcoding failed at level " + level );
            }
            chunks.push( dst );
            total += dst.length;
        }

        if ( compression === undefined ) {
            return { data: chunks[0], width, height };
        }
        const data = new Uint8Array( total );
        let offset = 0;
        for ( const chunk of chunks ) {
            data.set( chunk, offset );
            offset += chunk.length;
        }
        return { compression, alpha, width, height, levels, data: data.buffer };
    }
    finally {
        file.close();
        file.delete();
    }
}
