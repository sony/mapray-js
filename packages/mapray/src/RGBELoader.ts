// Portions derived from hdrpng.js.
// See third_party/LICENSES.md for the MIT license notice.

import Loader from "./Loader";
import Scene from "./Scene";
import Resource, { URLResource } from "./Resource";
import { MaprayError, LogCode, LogLevel } from "./MaprayError";


/**
 * Radiance HDR (.hdr) ローダー
 *
 * RGBE (Radiance) 形式の HDR 画像を読み込み、RGBE バイト列としてデコードする。
 * flat (非 RLE) と adaptive RLE の両スキャンライン形式に対応する。
 * 主に {@link Scene.loadEnvironmentMap} から呼ばれ、結果は IBL 用環境マップとなる。
 *
 * @internal
 */
class RGBELoader extends Loader {

    private _onData?: RGBELoader.DataCallback;

    private _parse_failed = false;

    /**
     * @param scene     読み込み先のシーン
     * @param resource  HDR ファイルの URL または Resource
     * @param options   オプション集合
     */
    constructor( scene: Scene, resource: string | Resource, options: RGBELoader.Option = {} )
    {
        let actualResource: Resource;
        if ( resource instanceof Resource ) {
            actualResource = resource;
        }
        else if ( typeof resource === "string" ) {
            // @ts-ignore
            actualResource = new URLResource( resource, {
                type: Resource.Type.BINARY
            } );
        }
        else {
            throw new Error( "Unsupported Resource: " + resource );
        }

        super( scene, actualResource );

        this._onData = options.onData;
    }

    /**
     * 読み込み処理の実態。継承クラスによって実装される。
     */
    protected _load(): Promise<void>
    {
        return (
            this._resource.load( { type: Resource.Type.BINARY } )
            .catch( ( error: unknown ) => {
                if ( this.status === Loader.Status.CANCELED ) throw error;
                throw new MaprayError( LogCode.FETCH_ERROR, MaprayError.messageOf( error ), { url: this._url(), level: LogLevel.ERROR } );
            } )
            .then( ( data: ArrayBuffer ) => {
                this._check_cancel();
                if ( this._onData ) {
                    this._onData( this._load_data( data ));
                }
            } )
        );
    }

    /**
     * load() の失敗をログにする。読めなかった HDR に続く onData の失敗は、その理由をログ済みなので出さない
     * @internal
     */
    protected override _logLoadFailure( error: unknown ): void
    {
        if ( this.status === Loader.Status.CANCELED ) return;
        if ( error instanceof MaprayError ) {
            this._scene.log( error );
        }
        else if ( !this._parse_failed ) {
            super._logLoadFailure( error );
        }
    }

    /** 読めない HDR をログにする (onData には空のデータを渡す) */
    private _reportParseFailed( feature: string, message: string ): void
    {
        this._parse_failed = true;
        this._scene.log( new MaprayError( LogCode.PARSE_ERROR, message, { feature, url: this._url() } ) );
    }

    private _url(): string | undefined
    {
        return this._resource instanceof URLResource ? this._resource.url : undefined;
    }

    private _load_data( data:ArrayBuffer ) {

        const data_view = new Uint8Array( data );
        let header = "";
        let pos = 0;
        let format;
        const null_data: RGBELoader.HDRData = { byte_buffer:undefined, width:0, height:0};

        // read header.
        while ( true ) {
            if ( pos >= data_view.length ) {
                this._reportParseFailed( "HDR header", "the HDR header has no resolution line" );
                return null_data;
            }
            const ch = data_view[pos++];
            header += String.fromCharCode( ch );
            if ( ch === 10 && /\n\n[^\n]+\n$/.test( header ) ) {
                break;
            }
        }

        // check format.
        const match = header.match( /FORMAT=(.*)$/m );
        if ( match ) {
            format = match[1];
            if ( format != "32-bit_rle_rgbe" ) {
                this._reportParseFailed( "HDR FORMAT", "unknown HDR format: " + format );
                return null_data;
            }
        }

        // parse resolution
        const rez = header.split( /\n/ ).reverse()[1].split( " " );
        const width = +rez[3];
        const height = +rez[1];
        // 走査の向きは -Y +X (上の行から、左から) だけを読む
        if ( rez[0] !== "-Y" || rez[2] !== "+X" || !( Number.isInteger( width ) && width > 0 && Number.isInteger( height ) && height > 0 ) ) {
            this._reportParseFailed( "HDR resolution", "unsupported HDR resolution line: " + rez.join( " " ) );
            return null_data;
        }

        // Create image.
        const img = new Uint8Array( width * height * 4 );
        let ipos = 0;

        // Read all scanlines
        for ( let j = 0; j < height; j++ ) {
            if ( pos + 4 > data_view.length ) {
                this._reportParseFailed( "HDR scanline", "unexpected end of HDR scanline data" );
                return null_data;
            }
            let rgbe = data_view.slice( pos, pos+=4 );
            let scanline = [];

            if ( rgbe[0] != 2 || ( rgbe[1] != 2 ) || ( rgbe[2] & 0x80 ) ) {
                // this file is not run length encoded
                let len = width;
                pos -= 4;
                if ( pos + len * 4 > data_view.length ) {
                    this._reportParseFailed( "HDR scanline", "unexpected end of HDR scanline data" );
                    return null_data;
                }
                while ( len > 0 ) {
                    img.set( data_view.slice( pos, pos+=4 ), ipos );
                    len--;
                    ipos += 4;
                }
            }
            else {
                if ( ( rgbe[2] << 8 ) + rgbe[3] != width ) {
                    this._reportParseFailed( "HDR scanline", "an HDR scanline width does not match the image width" );
                    return null_data;
                }

                for ( let i = 0; i < 4; i++ ) {
                    let ptr = i*width;
                    const ptr_end = ( i+1 ) * width;
                    let buf;
                    let count;
                    while ( ptr < ptr_end ) {
                        if ( pos + 2 > data_view.length ) {
                            this._reportParseFailed( "HDR scanline", "unexpected end of HDR scanline data" );
                            return null_data;
                        }
                        buf = data_view.slice( pos, pos+=2 );
                        if ( buf[0] > 128 ) {
                            count = buf[0]-128;
                            if ( ptr + count > ptr_end ) {
                                this._reportParseFailed( "HDR scanline", "an HDR RLE run overruns the scanline" );
                                return null_data;
                            }
                            while ( count-- > 0 ) {
                                scanline[ptr++] = buf[1];
                            }
                        }
                        else {
                            if ( buf[0] === 0 || ptr + buf[0] > ptr_end || pos + buf[0] - 1 > data_view.length ) {
                                this._reportParseFailed( "HDR scanline", "an HDR RLE literal packet is out of bounds" );
                                return null_data;
                            }
                            count = buf[0]-1;
                            scanline[ptr++]=buf[1];
                            while ( count-- > 0 ) {
                                scanline[ptr++] = data_view[pos++];
                            }
                        }
                    }
                }
                for ( let i = 0; i < width; i++ ) {
                    img[ipos++] = scanline[i];
                    img[ipos++] = scanline[i+width];
                    img[ipos++] = scanline[i+2*width];
                    img[ipos++] = scanline[i+3*width];
                }
            }
        }

        const image_data: RGBELoader.HDRData = { byte_buffer:img, width:width, height:height };
        return image_data;
    }

}

/** @internal */
namespace RGBELoader {

/**
 * RGBELoader のオプション
 */
export interface Option {
    /** デコード完了時に呼ばれるコールバック */
    onData?: RGBELoader.DataCallback;
}

/**
 * デコード完了コールバック
 *
 * @param data  デコード結果
 */
export type DataCallback = ( data: HDRData  ) => void;


/**
 * デコードされた HDR 画像データ
 */
export interface HDRData {
    /** RGBE バイト列 (幅 × 高さ × 4)。デコードに失敗した場合は undefined */
    byte_buffer?: Uint8Array,
    /** 画像の幅 (ピクセル) */
    width: number,
    /** 画像の高さ (ピクセル) */
    height:number
}

}


export default RGBELoader;
