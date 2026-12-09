import type TextureCompression from "./TextureCompression";


/**
 * WebGL2 の仕様と拡張で定義された定数。
 *
 * フォーマットの対応表は WebGL2 コンテキストを作る前に構築するため、数値を使う。
 */
const GL = {
    RGBA8:                                0x8058,
    SRGB8_ALPHA8:                         0x8C43,
    R8:                                   0x8229,
    RG8:                                  0x822B,
    R16UI:                                0x8234,
    R32UI:                                0x8236,
    RGBA16F:                              0x881A,
    R32F:                                 0x822E,
    RGBA32F:                              0x8814,
    DEPTH_COMPONENT24:                    0x81A6,
    DEPTH_COMPONENT32F:                   0x8CAC,
    DEPTH24_STENCIL8:                     0x88F0,
    DEPTH32F_STENCIL8:                    0x8CAD,
    RGBA:                                 0x1908,
    RED:                                  0x1903,
    RG:                                   0x8227,
    RED_INTEGER:                          0x8D94,
    DEPTH_COMPONENT:                      0x1902,
    DEPTH_STENCIL:                        0x84F9,
    UNSIGNED_BYTE:                        0x1401,
    UNSIGNED_SHORT:                       0x1403,
    UNSIGNED_INT:                         0x1405,
    HALF_FLOAT:                           0x140B,
    FLOAT:                                0x1406,
    UNSIGNED_INT_24_8:                    0x84FA,
    FLOAT_32_UNSIGNED_INT_24_8_REV:       0x8DAD,
    COMPRESSED_RGB_S3TC_DXT1_EXT:         0x83F0,
    COMPRESSED_SRGB_S3TC_DXT1_EXT:        0x8C4C,
    COMPRESSED_RGBA_S3TC_DXT5_EXT:        0x83F3,
    COMPRESSED_SRGB_ALPHA_S3TC_DXT5_EXT:  0x8C4F,
    COMPRESSED_RGB8_ETC2:                 0x9274,
    COMPRESSED_SRGB8_ETC2:                0x9275,
    COMPRESSED_RGBA8_ETC2_EAC:            0x9278,
    COMPRESSED_SRGB8_ALPHA8_ETC2_EAC:     0x9279,
} as const;


/** 圧縮フォーマットのブロック */
interface Block {

    /** 幅 (テクセル) */
    width: number;

    /** 高さ (テクセル) */
    height: number;

    /** 1 ブロックのバイト数 */
    byte_size: number;

}


/** 圧縮フォーマット固有の情報 */
interface Compressed {

    block: Block;

    /** WebGL2 の内部フォーマット */
    gl_internal: GLenum;

    compression: TextureCompression;

    /** アルファを持つか */
    alpha: boolean;

    /** 対応する sRGB フォーマット。すでに sRGB の場合は `null` */
    srgb_format: string | null;

}


interface Entry {

    /** WebGPU のフォーマット名 */
    webgpu: string;

    /** WebGL2 の内部フォーマット、フォーマット、型。圧縮フォーマットと WebGPU だけのフォーマットでは `null` */
    gl: readonly [ internal: GLenum, format: GLenum, type: GLenum ] | null;

    /** 1 テクセルのバイト数。圧縮フォーマットは 0 */
    byte_size: number;

    /** ステンシルを持つか */
    stencil: boolean;

    /** `copyTextureToBuffer` などのコピー元にできるか */
    copyable: boolean;

    /** 描画先にできるか */
    renderable: boolean;

    /** sRGB として格納するか */
    srgb: boolean;

    /** 圧縮ブロックの情報。非圧縮フォーマットでは `null` */
    compressed: Compressed | null;

}


/** 非圧縮のフォーマットの {@link Entry} で共通の値 */
const PLAIN = { renderable: true, srgb: false, compressed: null } as const;


/**
 * 圧縮フォーマットの {@link Entry}
 *
 * WebGPU ではアルファなしの BC1 も `bc1-rgba-unorm` 系のフォーマットに対応付ける。
 */
function compressedEntry( webgpu:      string,
                          gl_internal: GLenum,
                          block_bytes: number,
                          compression: TextureCompression,
                          alpha:       boolean,
                          srgb_format: string | null ): Entry
{
    return {
        webgpu, gl: null, byte_size: 0,
        stencil: false, copyable: false,
        renderable: false, srgb: srgb_format === null,
        compressed: {
            block: { width: 4, height: 4, byte_size: block_bytes },
            gl_internal, compression, alpha, srgb_format,
        },
    };
}


const TABLE: { [format: string]: Entry } = {
    "@@_TF_RGBA8": {
        webgpu: "rgba8unorm", gl: [ GL.RGBA8, GL.RGBA, GL.UNSIGNED_BYTE ],
        byte_size: 4, stencil: false, copyable: true, ...PLAIN,
    },
    "@@_TF_RGBA8_SRGB": {
        webgpu: "rgba8unorm-srgb", gl: [ GL.SRGB8_ALPHA8, GL.RGBA, GL.UNSIGNED_BYTE ],
        byte_size: 4, stencil: false, copyable: true, ...PLAIN, srgb: true,
    },
    "@@_TF_BGRA8": {
        webgpu: "bgra8unorm", gl: null,
        byte_size: 4, stencil: false, copyable: true, ...PLAIN,
    },
    "@@_TF_R8": {
        webgpu: "r8unorm", gl: [ GL.R8, GL.RED, GL.UNSIGNED_BYTE ],
        byte_size: 1, stencil: false, copyable: true, ...PLAIN,
    },
    "@@_TF_RG8": {
        webgpu: "rg8unorm", gl: [ GL.RG8, GL.RG, GL.UNSIGNED_BYTE ],
        byte_size: 2, stencil: false, copyable: true, ...PLAIN,
    },
    "@@_TF_R16UI": {
        webgpu: "r16uint", gl: [ GL.R16UI, GL.RED_INTEGER, GL.UNSIGNED_SHORT ],
        byte_size: 2, stencil: false, copyable: true, ...PLAIN,
    },
    "@@_TF_R32UI": {
        webgpu: "r32uint", gl: [ GL.R32UI, GL.RED_INTEGER, GL.UNSIGNED_INT ],
        byte_size: 4, stencil: false, copyable: true, ...PLAIN,
    },
    "@@_TF_RGBA16F": {
        webgpu: "rgba16float", gl: [ GL.RGBA16F, GL.RGBA, GL.HALF_FLOAT ],
        byte_size: 8, stencil: false, copyable: true, ...PLAIN,
    },
    // R32F と RGBA32F を WebGPU で線形補間するには float32-filterable が必要。
    "@@_TF_R32F": {
        webgpu: "r32float", gl: [ GL.R32F, GL.RED, GL.FLOAT ],
        byte_size: 4, stencil: false, copyable: true, ...PLAIN,
    },
    "@@_TF_RGBA32F": {
        webgpu: "rgba32float", gl: [ GL.RGBA32F, GL.RGBA, GL.FLOAT ],
        byte_size: 16, stencil: false, copyable: true, ...PLAIN,
    },
    "@@_TF_DEPTH24": {
        webgpu: "depth24plus", gl: [ GL.DEPTH_COMPONENT24, GL.DEPTH_COMPONENT, GL.UNSIGNED_INT ],
        byte_size: 4, stencil: false, copyable: false, ...PLAIN,
    },
    "@@_TF_DEPTH32F": {
        webgpu: "depth32float", gl: [ GL.DEPTH_COMPONENT32F, GL.DEPTH_COMPONENT, GL.FLOAT ],
        byte_size: 4, stencil: false, copyable: true, ...PLAIN,
    },
    "@@_TF_DEPTH24_STENCIL8": {
        webgpu: "depth24plus-stencil8", gl: [ GL.DEPTH24_STENCIL8, GL.DEPTH_STENCIL, GL.UNSIGNED_INT_24_8 ],
        byte_size: 4, stencil: true, copyable: false, ...PLAIN,
    },
    "@@_TF_DEPTH32F_STENCIL8": {
        webgpu: "depth32float-stencil8", gl: [ GL.DEPTH32F_STENCIL8, GL.DEPTH_STENCIL, GL.FLOAT_32_UNSIGNED_INT_24_8_REV ],
        byte_size: 8, stencil: true, copyable: true, ...PLAIN,
    },

    "@@_TF_BC1_RGB":         compressedEntry( "bc1-rgba-unorm",       GL.COMPRESSED_RGB_S3TC_DXT1_EXT,          8, "bc",   false, "@@_TF_BC1_RGB_SRGB" ),
    "@@_TF_BC1_RGB_SRGB":    compressedEntry( "bc1-rgba-unorm-srgb",  GL.COMPRESSED_SRGB_S3TC_DXT1_EXT,         8, "bc",   false, null ),
    "@@_TF_BC3":             compressedEntry( "bc3-rgba-unorm",       GL.COMPRESSED_RGBA_S3TC_DXT5_EXT,        16, "bc",   true,  "@@_TF_BC3_SRGB" ),
    "@@_TF_BC3_SRGB":        compressedEntry( "bc3-rgba-unorm-srgb",  GL.COMPRESSED_SRGB_ALPHA_S3TC_DXT5_EXT,  16, "bc",   true,  null ),
    "@@_TF_ETC2_RGB8":       compressedEntry( "etc2-rgb8unorm",       GL.COMPRESSED_RGB8_ETC2,                  8, "etc2", false, "@@_TF_ETC2_RGB8_SRGB" ),
    "@@_TF_ETC2_RGB8_SRGB":  compressedEntry( "etc2-rgb8unorm-srgb",  GL.COMPRESSED_SRGB8_ETC2,                 8, "etc2", false, null ),
    "@@_TF_ETC2_RGBA8":      compressedEntry( "etc2-rgba8unorm",      GL.COMPRESSED_RGBA8_ETC2_EAC,            16, "etc2", true,  "@@_TF_ETC2_RGBA8_SRGB" ),
    "@@_TF_ETC2_RGBA8_SRGB": compressedEntry( "etc2-rgba8unorm-srgb", GL.COMPRESSED_SRGB8_ALPHA8_ETC2_EAC,     16, "etc2", true,  null ),
};


/**
 * テクスチャのフォーマット
 *
 * バックエンドごとのフォーマット名と、コピーや描画先に対応するかを管理する。
 */
class TextureFormat {

    private constructor() {}


    /**
     * WebGPU のフォーマット名
     *
     * @param format - フォーマット
     *
     * @internal
     */
    static toWebGPU( format: TextureFormat.Format ): GPUTextureFormat
    {
        return TextureFormat._entry( format ).webgpu as GPUTextureFormat;
    }


    /**
     * WebGL2 の内部フォーマット、フォーマット、型を取得する
     *
     * @param format - フォーマット
     *
     * @throws Error
     * 圧縮フォーマットの場合。内部フォーマットは {@link toWebGL2Internal} で取得する。
     * WebGL2 に無いフォーマット ({@link TextureFormat.Format.BGRA8}) の場合。
     */
    static toWebGL2( format: TextureFormat.Format ): readonly [ GLenum, GLenum, GLenum ]
    {
        const entry = TextureFormat._entry( format );
        if ( entry.gl === null ) {
            throw new Error( entry.compressed !== null
                ? `mapray: ${format} is compressed and has only a WebGL2 internal format`
                : `mapray: ${format} is only for WebGPU` );
        }
        return entry.gl;
    }


    /**
     * WebGL2 の内部フォーマット (`texStorage2D` などに渡す値)
     *
     * @param format - フォーマット
     */
    static toWebGL2Internal( format: TextureFormat.Format ): GLenum
    {
        const compressed = TextureFormat._entry( format ).compressed;
        return compressed !== null ? compressed.gl_internal : TextureFormat.toWebGL2( format )[0];
    }


    /** 符号なし整数のテクセルを持つフォーマットか */
    static isUnsignedInteger( format: TextureFormat.Format ): boolean
    {
        return TextureFormat._entry( format ).gl?.[1] === GL.RED_INTEGER;
    }


    /**
     * 1 テクセルのバイト数
     *
     * @throws Error
     * 圧縮フォーマットの場合。バイト数は {@link levelByteSize} または {@link rowByteSize} で求める。
     */
    static byteSize( format: TextureFormat.Format ): number
    {
        const entry = TextureFormat._entry( format );
        if ( entry.compressed !== null ) {
            throw new Error( `mapray: ${format} is compressed and has no size per texel` );
        }
        return entry.byte_size;
    }


    /**
     * パディングを除いた 1 ミップレベルのバイト数。2D テクスチャ配列と 3D テクスチャでは 1 レイヤー分
     *
     * @param format - フォーマット
     * @param width  - そのミップレベルの幅
     * @param height - そのミップレベルの高さ
     */
    static levelByteSize( format: TextureFormat.Format, width: number, height: number ): number
    {
        return TextureFormat.rowByteSize( format, width ) * TextureFormat.rowCount( format, height );
    }


    /**
     * パディングを除いた 1 行のバイト数。圧縮フォーマットではブロック 1 行分
     *
     * @param format - フォーマット
     * @param width  - 幅
     */
    static rowByteSize( format: TextureFormat.Format, width: number ): number
    {
        const entry = TextureFormat._entry( format );
        const block = entry.compressed?.block;
        return block !== undefined ? Math.ceil( width / block.width ) * block.byte_size
                                   : width * entry.byte_size;
    }


    /**
     * 行数。圧縮フォーマットではブロック行の数
     *
     * @param format - フォーマット
     * @param height - 高さ
     */
    static rowCount( format: TextureFormat.Format, height: number ): number
    {
        const block = TextureFormat._entry( format ).compressed?.block;
        return block !== undefined ? Math.ceil( height / block.height ) : height;
    }


    /**
     * 圧縮フォーマットの幅と高さをブロックの倍数に切り上げる
     *
     * @param format - フォーマット
     * @param width  - 幅
     * @param height - 高さ
     */
    static roundUpToBlock( format: TextureFormat.Format,
                           width:  number,
                           height: number ): [ width: number, height: number ]
    {
        const block = TextureFormat._entry( format ).compressed?.block;
        if ( block === undefined ) return [ width, height ];
        return [ Math.ceil( width  / block.width  ) * block.width,
                 Math.ceil( height / block.height ) * block.height ];
    }


    /** 圧縮の種類。非圧縮なら `null` */
    static compressionOf( format: TextureFormat.Format ): TextureCompression | null
    {
        return TextureFormat._entry( format ).compressed?.compression ?? null;
    }


    /**
     * 圧縮の種類・アルファの有無・sRGB かどうかから圧縮フォーマットを取得する
     *
     * @param compression - 圧縮の種類
     * @param alpha       - アルファを持つか
     * @param srgb        - sRGB として格納するか
     */
    static compressed( compression: TextureCompression,
                       alpha:       boolean,
                       srgb:        boolean ): TextureFormat.Format
    {
        for ( const [ format, entry ] of Object.entries( TABLE ) ) {
            const c = entry.compressed;
            if ( c !== null && c.srgb_format !== null && c.compression === compression && c.alpha === alpha ) {
                return ( srgb ? c.srgb_format : format ) as TextureFormat.Format;
            }
        }
        throw new Error( `mapray: no compressed format for ${compression} (alpha: ${alpha})` );
    }


    /** sRGB として格納するか */
    static isSrgb( format: TextureFormat.Format ): boolean
    {
        return TextureFormat._entry( format ).srgb;
    }


    /**
     * 描画先にできるか
     *
     * 圧縮フォーマットではミップマップを描画で生成できない。必要な全レベルを入力として渡す。
     */
    static isRenderable( format: TextureFormat.Format ): boolean
    {
        return TextureFormat._entry( format ).renderable;
    }


    /** ステンシルを持つか */
    static hasStencil( format: TextureFormat.Format ): boolean
    {
        return TextureFormat._entry( format ).stencil;
    }


    /**
     * コピー元にできるか
     *
     * WebGPU では `depth24plus` 系のフォーマットから深度をコピーできない。
     */
    static isCopyable( format: TextureFormat.Format ): boolean
    {
        return TextureFormat._entry( format ).copyable;
    }


    private static _entry( format: TextureFormat.Format ): Entry
    {
        const entry = TABLE[format];
        if ( entry === undefined ) {
            throw new Error( `mapray: unsupported texture format: ${format}` );
        }
        return entry;
    }

}


namespace TextureFormat {

/**
 * テクスチャのフォーマット
 *
 * WebGPU で対応するフォーマットがない場合、テキストの `ALPHA` と SDF アトラスの
 * `LUMINANCE` は {@link R8} に格納して赤成分から読み出す。ピッキングの `RGBA4` は {@link RGBA8} で代用する。
 */
export const enum Format {

    RGBA8              = "@@_TF_RGBA8",
    /** sRGB で格納し、サンプリング時に線形色空間に変換する */
    RGBA8_SRGB         = "@@_TF_RGBA8_SRGB",
    /** WebGPU だけ。`getPreferredCanvasFormat()` が返すキャンバスのフォーマットに使う。WebGL2 には無い */
    BGRA8              = "@@_TF_BGRA8",
    R8                 = "@@_TF_R8",
    RG8                = "@@_TF_RG8",
    /** 符号なし整数フォーマット。`textureLoad` または `texelFetch` で読み出す */
    R16UI              = "@@_TF_R16UI",
    /** 点光源グリッドに使う符号なし整数フォーマット */
    R32UI              = "@@_TF_R32UI",
    RGBA16F            = "@@_TF_RGBA16F",
    R32F               = "@@_TF_R32F",
    /** ジョイント行列やモーフデータを `textureLoad` または `texelFetch` で読み出す用途に使う */
    RGBA32F            = "@@_TF_RGBA32F",
    DEPTH24            = "@@_TF_DEPTH24",
    /** 比較サンプラで読むシャドウマップに使う */
    DEPTH32F           = "@@_TF_DEPTH32F",
    DEPTH24_STENCIL8   = "@@_TF_DEPTH24_STENCIL8",
    DEPTH32F_STENCIL8  = "@@_TF_DEPTH32F_STENCIL8",
    /** アルファなしの BC1。WebGPU では `bc1-rgba-unorm` に対応する */
    BC1_RGB            = "@@_TF_BC1_RGB",
    BC1_RGB_SRGB       = "@@_TF_BC1_RGB_SRGB",
    BC3                = "@@_TF_BC3",
    BC3_SRGB           = "@@_TF_BC3_SRGB",
    ETC2_RGB8          = "@@_TF_ETC2_RGB8",
    ETC2_RGB8_SRGB     = "@@_TF_ETC2_RGB8_SRGB",
    /** ETC2 RGBA8 EAC */
    ETC2_RGBA8         = "@@_TF_ETC2_RGBA8",
    ETC2_RGBA8_SRGB    = "@@_TF_ETC2_RGBA8_SRGB",

}

} // namespace TextureFormat


export default TextureFormat;
