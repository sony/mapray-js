/** createImageBitmap に依存しないので、jest から直接呼べる */


/**
 * 画像デコードを許す絶対上限。GPU の典型上限 16384 に合わせ、PLATEAU の最大 4096x8192 は通す。
 */
export const MAX_IMAGE_DECODE_SIDE = 16384;
export const MAX_IMAGE_DECODE_PIXELS = MAX_IMAGE_DECODE_SIDE * MAX_IMAGE_DECODE_SIDE;


export function isDangerousImageSize( width: number, height: number ): boolean
{
    return width > MAX_IMAGE_DECODE_SIDE || height > MAX_IMAGE_DECODE_SIDE || width * height > MAX_IMAGE_DECODE_PIXELS;
}


export interface ImageSize {
    width: number;
    height: number;
    /**
     * 縦横比が実物と違い得るとき true (ICO の項目ごとの最大を合わせたとき、AVIF のとき)。
     * 危険な寸法の判定には使えるが、縮小には使えない。
     */
    upper_bound?: boolean;
}


/** ヘッダ peek に読む先頭バイト数。JPEG は SOF の前に EXIF/ICC が連なり得るため少し広めに取る */
export const IMAGE_HEADER_PEEK_BYTES = 65536;

const _PNG_SIGNATURE = [ 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A ];
const _RIFF = [ 0x52, 0x49, 0x46, 0x46 ];
const _WEBP = [ 0x57, 0x45, 0x42, 0x50 ];
const _GIF8 = [ 0x47, 0x49, 0x46, 0x38 ];
const _BM   = [ 0x42, 0x4D ];
const _FTYP = [ 0x66, 0x74, 0x79, 0x70 ];


/**
 * 画像の宣言寸法をヘッダだけで読む。読めなければ undefined。
 * createImageBitmap は mimeType ではなく中身で形式を決めるので、ブラウザがデコードできる形式 (PNG/JPEG/WebP/GIF/BMP/ICO/AVIF) をすべて見る。
 * ここでは署名だけで振り分け、長さは各形式の関数が読む直前に確かめる。
 *
 * @param whole  bytes が画像の全体か (false は先頭だけ)
 */
export function peekImageSize( bytes: Uint8Array, whole: boolean ): ImageSize | undefined
{
    if ( _matches( bytes, 0, _PNG_SIGNATURE ) ) {
        return _peekPngSize( bytes, 0 );
    }

    if ( _matches( bytes, 0, [ 0xFF, 0xD8 ] ) ) {
        return _peekJpegSize( bytes );
    }

    if ( _matches( bytes, 0, _RIFF ) && _matches( bytes, 8, _WEBP ) ) {
        return _peekWebpSize( bytes );
    }

    if ( _matches( bytes, 0, _GIF8 ) ) {
        return _peekGifSize( bytes );
    }

    if ( _matches( bytes, 0, _BM ) ) {
        return _peekBmpSize( bytes, 14 );
    }

    // ICO より先に見る。ftyp の箱の大きさが 256 や 512 だと、先頭 4 バイトが ICO/CUR の署名と同じになる
    if ( _matches( bytes, 4, _FTYP ) ) {
        // 寸法を持つ箱 (meta, moov) は mdat の前にも後ろにも置けるので、先頭だけでは後ろの箱の寸法を見落とす。
        // 読んだ範囲が箱の境目で終わると、切れた箱も無いので見落としに気付けない
        return whole ? _peekIsobmffSize( bytes ) : undefined;
    }

    // ICO (type 1) と CUR (type 2)
    if ( _matches( bytes, 0, [ 0, 0, 1, 0 ] ) || _matches( bytes, 0, [ 0, 0, 2, 0 ] ) ) {
        return _peekIcoSize( bytes );
    }

    return undefined;
}


/** `offset` から `signature` が並んでいるか。範囲外にはみ出せば一致しない */
function _matches( bytes: Uint8Array, offset: number, signature: readonly number[] ): boolean
{
    return offset + signature.length <= bytes.length && signature.every( ( b, i ) => bytes[offset + i] === b );
}


/** `offset` から始まる PNG の寸法。IHDR: signature(8) + chunk length(4) + type(4) の直後に width(4, BE) と height(4, BE) */
function _peekPngSize( bytes: Uint8Array, offset: number ): ImageSize | undefined
{
    if ( offset + 24 > bytes.length ) {
        return undefined;
    }
    const view = new DataView( bytes.buffer, bytes.byteOffset, bytes.byteLength );
    return { width: view.getUint32( offset + 16, false ), height: view.getUint32( offset + 20, false ) };
}


/** 2 つの寸法を合わせる。片方がもう片方を縦横とも含まなければ、縦横比が実物と違うので upper_bound にする */
function _unionSize( a: ImageSize | undefined, b: ImageSize ): ImageSize
{
    if ( !a ) {
        return b;
    }
    const contains = ( a.width >= b.width && a.height >= b.height ) || ( b.width >= a.width && b.height >= a.height );
    const size: ImageSize = { width: Math.max( a.width, b.width ), height: Math.max( a.height, b.height ) };
    if ( !contains || a.upper_bound || b.upper_bound ) {
        size.upper_bound = true;
    }
    return size;
}


/** JPEG のマーカー列を SOF (Start Of Frame) まで辿って寸法を読む */
function _peekJpegSize( bytes: Uint8Array ): ImageSize | undefined
{
    const view = new DataView( bytes.buffer, bytes.byteOffset, bytes.byteLength );
    let offset = 2;  // SOI (0xFFD8) の直後から

    while ( offset + 4 <= bytes.length ) {
        // マーカーの前の埋め草の 0xFF (ITU T.81 B.1.1.2) を飛ばす。セグメントの間の余計なバイトも、
        // libjpeg が警告だけ出して読み飛ばしデコードするので、同じく飛ばす (止めると寸法の検査をすり抜ける)
        if ( bytes[offset] !== 0xFF || bytes[offset + 1] === 0xFF ) {
            offset += 1;
            continue;
        }
        const marker = bytes[offset + 1];
        if ( marker === 0x00 ) {
            offset += 2;  // 0xFF00 はマーカーではない
            continue;
        }
        if ( marker === 0xDA ) {
            return undefined;  // SOS の後は圧縮データ。SOF より前に SOS があればデコードもできない
        }

        // 長さを持たないマーカー (SOI/EOI/RSTn/TEM) はそのまま読み進める
        if ( marker === 0xD8 || marker === 0x01 || ( marker >= 0xD0 && marker <= 0xD9 ) ) {
            offset += 2;
            continue;
        }

        const length = view.getUint16( offset + 2, false );
        // SOF0-15。DHT(0xC4) / JPG(0xC8) / DAC(0xCC) は SOF ではない
        const is_sof = marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC;
        if ( is_sof ) {
            if ( offset + 9 > bytes.length ) {
                return undefined;
            }
            // セグメント payload: precision(1) + height(2, BE) + width(2, BE) + ...
            return { height: view.getUint16( offset + 5, false ), width: view.getUint16( offset + 7, false ) };
        }

        offset += 2 + length;
    }

    return undefined;  // 読んだ範囲に SOF が無い (EXIF/ICC が極端に大きい等)
}


/** WebP (VP8X 拡張形式 / VP8 ロッシー / VP8L ロスレス) の先頭チャンクから寸法を読む */
function _peekWebpSize( bytes: Uint8Array ): ImageSize | undefined
{
    if ( bytes.length < 16 ) {
        return undefined;
    }
    const view = new DataView( bytes.buffer, bytes.byteOffset, bytes.byteLength );
    const fourcc = String.fromCharCode( bytes[12], bytes[13], bytes[14], bytes[15] );
    const data = 20;  // "RIFF"(4) + size(4) + "WEBP"(4) + fourcc(4) + chunkSize(4) の直後

    if ( fourcc === "VP8X" && bytes.length >= data + 10 ) {
        // flags(1) + reserved(3) + (canvasWidth-1)(3, LE) + (canvasHeight-1)(3, LE)
        const width  = ( bytes[data + 4] | ( bytes[data + 5] << 8 ) | ( bytes[data + 6] << 16 ) ) + 1;
        const height = ( bytes[data + 7] | ( bytes[data + 8] << 8 ) | ( bytes[data + 9] << 16 ) ) + 1;
        return { width, height };
    }

    if ( fourcc === "VP8 " && bytes.length >= data + 10 ) {
        // frame tag(3) + start code(3, 0x9D 0x01 0x2A) + width/height (14bit, 残り 2bit はスケール)
        const width  = view.getUint16( data + 6, true ) & 0x3FFF;
        const height = view.getUint16( data + 8, true ) & 0x3FFF;
        return { width, height };
    }

    if ( fourcc === "VP8L" && bytes.length >= data + 5 ) {
        // signature(1, 0x2F) + (width-1):14bit, (height-1):14bit, ... を 32bit LE で bit-pack
        const bits = bytes[data + 1] | ( bytes[data + 2] << 8 ) | ( bytes[data + 3] << 16 ) | ( bytes[data + 4] << 24 );
        return { width: ( bits & 0x3FFF ) + 1, height: ( ( bits >>> 14 ) & 0x3FFF ) + 1 };
    }

    return undefined;
}


/**
 * GIF の寸法。ブラウザは最初のフレームが論理画面より大きければ、フレームの大きさでデコードする。
 * そのため論理画面と最初のフレーム (位置を足した範囲) の大きい方を返す。
 */
function _peekGifSize( bytes: Uint8Array ): ImageSize | undefined
{
    if ( bytes.length < 13 ) {
        return undefined;
    }
    const view = new DataView( bytes.buffer, bytes.byteOffset, bytes.byteLength );
    const screen_width  = view.getUint16( 6, true );
    const screen_height = view.getUint16( 8, true );

    let offset = 13;  // header(6) + logical screen descriptor(7)
    const flags = bytes[10];
    if ( flags & 0x80 ) {
        offset += 3 * ( 1 << ( ( flags & 0x07 ) + 1 ) );  // global color table
    }

    while ( offset < bytes.length ) {
        const introducer = bytes[offset];
        if ( introducer === 0x2C ) {  // image descriptor
            if ( offset + 9 > bytes.length ) {
                return undefined;
            }
            const right  = view.getUint16( offset + 1, true ) + view.getUint16( offset + 5, true );
            const bottom = view.getUint16( offset + 3, true ) + view.getUint16( offset + 7, true );
            return { width: Math.max( screen_width, right ), height: Math.max( screen_height, bottom ) };
        }
        if ( introducer !== 0x21 ) {
            return undefined;  // trailer か壊れたデータ。フレームが無ければデコードもできない
        }
        // extension: introducer(1) + label(1) + sub-block 列 (長さ 0 のブロックで終わる)
        offset += 2;
        while ( offset < bytes.length && bytes[offset] !== 0 ) {
            offset += bytes[offset] + 1;
        }
        offset += 1;
    }

    return undefined;
}


/** BMP の DIB ヘッダ (`offset` から始まる) の寸法。高さが負の値は上から下へ並ぶ画像 */
function _peekBmpSize( bytes: Uint8Array, offset: number ): ImageSize | undefined
{
    if ( offset + 12 > bytes.length ) {
        return undefined;
    }
    const view = new DataView( bytes.buffer, bytes.byteOffset, bytes.byteLength );
    const header_size = view.getUint32( offset, true );

    if ( header_size === 12 ) {  // BITMAPCOREHEADER
        return { width: view.getUint16( offset + 4, true ), height: view.getUint16( offset + 6, true ) };
    }
    return { width: Math.abs( view.getInt32( offset + 4, true ) ), height: Math.abs( view.getInt32( offset + 8, true ) ) };
}


/**
 * ICO / CUR の寸法。どの項目をデコードするかはブラウザが決めるので、全項目の最大を返す。
 * 項目の中身は PNG か BMP で、ディレクトリの寸法 (最大 256) と食い違っても中身の寸法でデコードされるので、中身を読む。
 */
function _peekIcoSize( bytes: Uint8Array ): ImageSize | undefined
{
    if ( bytes.length < 6 ) {
        return undefined;
    }
    const view = new DataView( bytes.buffer, bytes.byteOffset, bytes.byteLength );
    const count = view.getUint16( 4, true );
    if ( count === 0 || 6 + 16 * count > bytes.length ) {
        return undefined;
    }

    let size: ImageSize | undefined;
    for ( let i = 0; i < count; ++i ) {
        const entry = 6 + 16 * i;
        const data = view.getUint32( entry + 12, true );

        let inner: ImageSize | undefined;
        if ( _matches( bytes, data, _PNG_SIGNATURE ) ) {
            inner = _peekPngSize( bytes, data );
        }
        else {
            // ICO の BMP は AND マスクの分だけ、高さを 2 倍で書く
            const dib = _peekBmpSize( bytes, data );
            inner = dib && { width: dib.width, height: dib.height / 2 };
        }
        if ( !inner ) {
            return undefined;
        }
        size = _unionSize( size, inner );
    }
    return size;
}


/**
 * AVIF (ISOBMFF) の寸法。meta > iprp > ipco にある ispe (画像の寸法) と、アニメーションのトラックの av01 にある寸法の最大を返す。
 * サムネイルやグリッドの部分画像の ispe も拾うが、主画像の ispe も必ずあるので、最大を取れば主画像より小さくはならない。
 * アニメーションは ispe を持たず、av01 にだけ寸法を書くことがある。
 */
function _peekIsobmffSize( bytes: Uint8Array ): ImageSize | undefined
{
    const view = new DataView( bytes.buffer, bytes.byteOffset, bytes.byteLength );
    let found: ImageSize | undefined;

    // 中を辿る箱と、その中身の始まり (full box は version/flags の 4 バイト、stsd はさらに entry_count の 4 バイトを飛ばす)
    const containers: Record<string, number> = { meta: 4, iprp: 0, ipco: 0,
                                                 moov: 0, trak: 0, mdia: 0, minf: 0, stbl: 0, stsd: 8 };

    const walk = ( begin: number, end: number ): void => {
        let offset = begin;
        while ( offset + 8 <= end ) {
            let size = view.getUint32( offset, false );
            const type = String.fromCharCode( bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7] );
            let header = 8;
            if ( size === 1 ) {
                if ( offset + 16 > end ) {
                    return;
                }
                // 64 bit の largesize。上位 32 bit が 0 でなければ、読んだ範囲を超えるのは確か
                size = view.getUint32( offset + 8, false ) === 0 ? view.getUint32( offset + 12, false ) : Number.POSITIVE_INFINITY;
                header = 16;
            }
            else if ( size === 0 ) {
                size = end - offset;  // ファイルの終わりまで
            }
            if ( size < header ) {
                return;  // 壊れた箱
            }
            const box_end = Math.min( offset + size, end );

            if ( type === "ispe" && offset + header + 12 <= box_end ) {
                // full box: version/flags(4) + image_width(4) + image_height(4)
                const width  = view.getUint32( offset + header + 4, false );
                const height = view.getUint32( offset + header + 8, false );
                found = _unionSize( found, { width, height } );
            }
            else if ( type === "av01" && offset + header + 28 <= box_end ) {
                // VisualSampleEntry: reserved(6) + data_reference_index(2) + pre_defined/reserved(16) + width(2) + height(2)
                const width  = view.getUint16( offset + header + 24, false );
                const height = view.getUint16( offset + header + 26, false );
                found = _unionSize( found, { width, height } );
            }
            else if ( type in containers ) {
                walk( offset + header + containers[type], box_end );
            }
            offset += size;
        }
    };

    walk( 0, bytes.length );
    // ispe は irot (回転) と clap (切り抜き) の前の寸法なので、縦横比がデコード後と違い得る
    return found && { ...found, upper_bound: true };
}
