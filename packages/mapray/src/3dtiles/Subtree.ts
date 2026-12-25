import { TileJson } from "./Tiles3DTypes";
import Tiles3DProvider from "./Tiles3DProvider";
import { isAllowedContentUri, expandTemplateUri, normalizeContentUri, resolveContentUri } from "./ContentUri";
import { MaprayError, LogCode } from "../MaprayError";


/** subtree バイナリ先頭 4 バイト "subt" (little endian) */
const SUBTREE_MAGIC = 0x74627573;

/** subtree バイナリのヘッダの version (Implicit Tiling「Subtree Binary Format」は常に 1) */
const SUBTREE_VERSION = 1;

/** subtree バイナリのヘッダ長 (magic + version + json 長 + binary 長) */
const SUBTREE_HEADER_SIZE = 24;


/**
 * 3D Tiles 1.1 subtree データクラス
 */
class Subtree {

    private _provider: Tiles3DProvider;

    private _level: number;

    private _coords: Subtree.Coords;

    private _content_uri: string;

    private _subtree_levels: number;

    private _subtree_level_offset: number;

    private _available_levels: number;

    private _subdivision_scheme: TileJson.SubdivisionScheme;

    private _tile_availability!: Subtree.Availability;

    private _child_subtree_availability!: Subtree.Availability;

    private _content_availability?: Subtree.Availability;

    private _child_subtrees: Subtree[];

    /** subtree バイナリ取得の中断信号 (シーン破棄で発火する) */
    private _signal?: AbortSignal;

    /** 直前の {@link requestSubtree} が false を返した理由 (成功していれば undefined) */
    private _last_error: unknown;


    constructor( provider: Tiles3DProvider,
        implicit_tiling_json: TileJson.ImplicitTiling,
        level: number, coords: Subtree.Coords,
        subtree_level_offset: number = 0,
        signal?: AbortSignal )
    {
        this._provider = provider;
        this._signal = signal;
        this._content_uri = implicit_tiling_json.subtrees.uri;
        this._subtree_levels = implicit_tiling_json.subtreeLevels;
        this._available_levels = implicit_tiling_json.availableLevels;
        this._subdivision_scheme = implicit_tiling_json.subdivisionScheme;
        this._subtree_level_offset = subtree_level_offset;
        this._child_subtrees = [];
        this._level = level;
        this._coords = coords;
    }


    /**
     * subtree バイナリを取得して読み込む。
     *
     * @returns 読み込めたら true。取得失敗・壊れたバイナリなら false
     *          (false のとき availability は未初期化のままなので、
     *          この subtree を木に組み込んではならない)
     */
    requestSubtree( level: number, coords: Subtree.Coords ): Promise<boolean>
    {
        const expanded_uri = expandTemplateUri( this._content_uri, level, coords );

        if ( !isAllowedContentUri( expanded_uri ) ) {
            this._last_error = new MaprayError( LogCode.REJECTED_URL, "subtree uri has a disallowed scheme: " + expanded_uri );
            return Promise.resolve( false );
        }

        // implicit tiling は root tileset のものだけを読む (TileTree) ので、テンプレートは root tileset が基準
        const content_uri = normalizeContentUri( expanded_uri );

        return this._provider.requestContent( content_uri, "ARRAYBUFFER", { signal: this._signal } )
        .then( ( data ) => {
            // null は中断か、返すデータが無いとき。失敗は reject で届き、下の catch が原因を覚える
            if ( !data ) {
                this._last_error = undefined;
                return false;
            }

            return this._loadSubtree( new DataView( data as ArrayBuffer ), content_uri ).then( () => {
                this._last_error = undefined;
                return true;
            } );
        } )
        .catch( ( error ) => {
            // 取得失敗 (fetch) か壊れたバイナリ (parse) かは呼び出し側が
            // {@link getLastError} の理由コード ({@link MaprayError.code}) で区別する
            this._last_error = error ?? new Error( "subtree request rejected without a reason" );
            return false;
        } );
    }


    /** 直前の {@link requestSubtree} が false を返した理由。成功していれば undefined。@internal */
    getLastError(): unknown
    {
        return this._last_error;
    }


    /**
     * 子サブツリーを追加
     *
     * @returns `LOADED` は `subtree` 付き。`DUPLICATED` は要求済みで、読み込み済みなら `subtree` 付き。取り直さずに木を作り直せる。
     *          `EMPTY` は provider が null を返した (返すデータが無い)。`FAILED` は取得・解析の失敗で、呼び出し側がログに出す。
     */
    addChildSubtree( level: number, coords: Subtree.Coords ): Promise<Subtree.AddChildResult>
    {
        const existing = this._findChildSubtree( level, coords );
        if ( existing ) {
            // 読み込み中の重複は availability が未初期化なので、subtree を渡さない
            return Promise.resolve( existing._isLoaded()
                ? { status: "DUPLICATED" as const, subtree: existing }
                : { status: "DUPLICATED" as const } );
        }

        // offset は子 subtree の root level (深さに応じて増える)
        const child = new Subtree( this._provider, {
            subtrees: { uri: this._content_uri },
            availableLevels: this._available_levels,
            subdivisionScheme: this._subdivision_scheme,
            subtreeLevels: this._subtree_levels
        }, level, coords, level, this._signal );

        this._child_subtrees.push( child );

        return child.requestSubtree( level, coords ).then( ( loaded ) => {
            if ( !loaded ) {
                const error = child.getLastError();
                this._dropChildSubtree( child );
                return error === undefined ? { status: "EMPTY" as const } : { status: "FAILED" as const, error };
            }
            return { status: "LOADED" as const, subtree: child };
        } )
        .catch( ( error ) => {
            this._dropChildSubtree( child );
            return { status: "FAILED" as const, error };
        } );
    }


    /**
     * このサブツリーと配下の子サブツリーを解放する。
     * `_child_subtrees` は eviction では縮まないので、{@link ImplicitTileTree.dispose} から呼ぶ。解放後は使えない。
     */
    dispose(): void
    {
        for ( const child of this._child_subtrees ) {
            child.dispose();
        }
        this._child_subtrees.length = 0;

        const empty = { availability: new Uint8Array( 0 ), available_count: 0 };
        this._tile_availability = empty;
        this._child_subtree_availability = empty;
        this._content_availability = undefined;
    }


    /**
     * 取得に失敗した子サブツリーをキャッシュから外す。
     * 残すと未初期化の subtree が木に入り、同じ位置を再要求できなくなる。
     */
    private _dropChildSubtree( child: Subtree ): void
    {
        const index = this._child_subtrees.indexOf( child );
        if ( index >= 0 ) {
            this._child_subtrees.splice( index, 1 );
        }
    }


    getTileAvailability( level: number, index: Subtree.Coords | number )
    {
        const array_index = this._getAvailabilityArrayIndex( level, index );
        return Subtree._readAvailabilityBit( this._tile_availability, array_index );
    }


    getContentAvailability( level: number, index: Subtree.Coords | number )
    {
        if ( !this._content_availability ) {
            return false;
        }

        const array_index = this._getAvailabilityArrayIndex( level, index );
        return Subtree._readAvailabilityBit( this._content_availability, array_index );
    }


    getChildSubtreeAvailability( index: Subtree.Coords | number )
    {
        // childSubtreeAvailability は本 subtree 局所の morton。グローバル座標を畳む
        let coords: Subtree.Coords;
        if ( typeof index === "number" ) {
            coords = this.getTileCoords( index );
        }
        else {
            coords = { x: index.x, y: index.y, z: index.z };
        }

        const span = 1 << this._subtree_levels;
        coords.x %= span;
        coords.y %= span;
        if ( coords.z !== undefined ) {
            coords.z %= span;
        }

        return Subtree._readAvailabilityBit(
            this._child_subtree_availability,
            this.getMortonIndex( coords )
        );
    }


    getLevelOffset( level: number, child_count: number ): number
    {
        return ( Math.pow( child_count, level ) - 1 ) / ( child_count - 1 );
    }


    getTileCoords( morton_index: number ): Subtree.Coords
    {
        if ( this._subdivision_scheme === "QUADTREE" ) {
            return {
                x: this._gatherBits( morton_index, 2 ),
                y: this._gatherBits( morton_index >>> 1, 2 ),
            };
        }

        return {
            x: this._gatherBits( morton_index, 3 ),
            y: this._gatherBits( morton_index >>> 1, 3 ),
            z: this._gatherBits( morton_index >>> 2, 3 )
        };
    }


    getMortonIndex( coords: Subtree.Coords ): number
    {
        if ( this._subdivision_scheme === "QUADTREE" ) {
            return ( this._spreadBits( coords.x, 2 ) |
                     this._spreadBits( coords.y, 2 ) << 1 ) >>> 0;
        }

        if ( coords.z === undefined ) {
            return -1;
        }

        return this._spreadBits( coords.x, 3 ) |
             ( this._spreadBits( coords.y, 3 ) << 1 ) |
             ( this._spreadBits( coords.z, 3 ) << 2 );
    }


    getSubtreeLevels()
    {
        return this._subtree_levels;
    }


    getSubdivisionScheme()
    {
        return this._subdivision_scheme;
    }


    getSubtreeLevelOffset()
    {
        return this._subtree_level_offset;
    }


    getRootLevel()
    {
        return this._level;
    }


    getRootCoords()
    {
        return this._coords;
    }


    getChildTrees()
    {
        return this._child_subtrees;
    }


    getChildNodeMaxCount()
    {
        return this._subdivision_scheme === "QUADTREE" ? 4 : 8;
    }


    getMortonIndexBitShiftNum()
    {
        return this._subdivision_scheme === "QUADTREE" ? 2 : 3;
    }


    /** availability を読み込み済みか (読み込み中・未着手は false) */
    private _isLoaded(): boolean
    {
        return this._tile_availability !== undefined;
    }


    /**
     * 指定した番号のサブツリーが要求中・ロード済みなら、その子を返す
     */
    private _findChildSubtree( level: number, coords: Subtree.Coords ): Subtree | undefined
    {
        for ( const child of this._child_subtrees ) {
            const child_level = child.getRootLevel();
            const child_coords = child.getRootCoords();
            if ( child_level === level &&
                 coords.x === child_coords.x &&
                 coords.y === child_coords.y &&
                 coords.z === child_coords.z ) {
                return child;
            }
        }

        return undefined;
    }


    /**
     * @returns TileAvailabilityの配列インデックス
     */
    private _getAvailabilityArrayIndex( level: number, index: Subtree.Coords | number )
    {
        let coords: Subtree.Coords;
        if ( typeof index === "number" ) {
            coords = this.getTileCoords( index );
        }
        else {
            coords = { x: index.x, y: index.y, z: index.z };
        }

        const offset_level = level - this._subtree_level_offset;
        const coords_offset = 1 << offset_level;

        coords.x %= coords_offset;
        coords.y %= coords_offset;
        if ( coords.z !== undefined ) {
            coords.z %= coords_offset;
        }

        return this.getLevelOffset( offset_level, this.getChildNodeMaxCount() ) + this.getMortonIndex( coords );
    }


    /**
     * subtree ファイルを読み込む
     *
     * @param content_uri  外部 uri バッファを解決する基準 (subtree ファイル自身のパス)
     */
    private async _loadSubtree( data_view: DataView, content_uri: string ): Promise<void>
    {
        const file = Subtree._parseSubtreeFile( data_view );
        const json = file.json;

        const buffers = await this._resolveBuffers( json, file.internal_binary, content_uri );

        if ( !json.tileAvailability || !json.childSubtreeAvailability ) {
            throw new MaprayError( LogCode.PARSE_ERROR, "subtree is missing tileAvailability or childSubtreeAvailability" );
        }

        this._tile_availability = Subtree._loadSubtreeAvailability( json, json.tileAvailability, buffers );
        this._child_subtree_availability = Subtree._loadSubtreeAvailability( json, json.childSubtreeAvailability, buffers );

        if ( json.contentAvailability && json.contentAvailability.length > 0 ) {
            this._content_availability = Subtree._loadSubtreeAvailability( json, json.contentAvailability[0], buffers );
        }
    }


    /**
     * subtree ファイルを JSON 部とバイナリチャンクに分ける。
     *
     * 3D Tiles 1.1 は subtree を「"subt" ヘッダ付きバイナリ」と「素の JSON」の
     * どちらでも置ける。JSON 形式は内部バイナリチャンクを持たないため、
     * bitstream は必ず外部 uri バッファか constant になる。
     */
    private static _parseSubtreeFile( data_view: DataView ): Subtree.SubtreeFile
    {
        const base = data_view.byteOffset;
        const decoder = new TextDecoder();

        const is_binary = data_view.byteLength >= SUBTREE_HEADER_SIZE &&
                          data_view.getUint32( 0, true ) === SUBTREE_MAGIC;

        if ( !is_binary ) {
            const str = decoder.decode( new Uint8Array( data_view.buffer, base, data_view.byteLength ) );
            return { json: JSON.parse( str ) as Subtree.SubtreeJson, internal_binary: new ArrayBuffer( 0 ) };
        }

        const version = data_view.getUint32( 4, true );
        if ( version !== SUBTREE_VERSION ) {
            throw new MaprayError( LogCode.PARSE_ERROR, `subtree version ${version} is not ${SUBTREE_VERSION}` );
        }

        const json_size = Number( data_view.getBigUint64( 8, true ) );
        const binary_size = Number( data_view.getBigUint64( 16, true ) );

        if ( SUBTREE_HEADER_SIZE + json_size + binary_size > data_view.byteLength ) {
            throw new MaprayError( LogCode.PARSE_ERROR, "subtree declares more bytes than the file contains" );
        }

        const str = decoder.decode( new Uint8Array( data_view.buffer, base + SUBTREE_HEADER_SIZE, json_size ) );
        const buffer_start = base + SUBTREE_HEADER_SIZE + json_size;

        return {
            json: JSON.parse( str ) as Subtree.SubtreeJson,
            internal_binary: data_view.buffer.slice( buffer_start, buffer_start + binary_size ) as ArrayBuffer,
        };
    }


    /**
     * bufferView が参照する buffer を解決する。
     *
     * uri を持つ buffer は subtree ファイルと同じディレクトリからの相対で取得する。
     * uri の無い buffer は subtree ファイル内部のバイナリチャンク。
     * `buffers` を書かない実装があるので、空なら内部チャンクを唯一の buffer とみなす。
     */
    private async _resolveBuffers( json: Subtree.SubtreeJson, internal_binary: ArrayBuffer, content_uri: string ): Promise<Array<ArrayBuffer | undefined>>
    {
        const buffers_json = json.buffers;
        if ( !buffers_json || buffers_json.length === 0 ) {
            return [ internal_binary ];
        }

        const buffers: Array<ArrayBuffer | undefined> = [];

        for ( const buffer_json of buffers_json ) {
            if ( !buffer_json.uri ) {
                buffers.push( internal_binary );
                continue;
            }

            if ( !isAllowedContentUri( buffer_json.uri ) ) {
                throw new MaprayError( LogCode.REJECTED_URL, "subtree buffer uri has a disallowed scheme: " + buffer_json.uri );
            }
            const uri = resolveContentUri( content_uri, buffer_json.uri );

            // 失敗は reject がそのまま上へ届く。null は中断か、返すデータが無いとき
            const data = await this._provider.requestContent( uri, "ARRAYBUFFER", { signal: this._signal } );
            buffers.push( data ? data as ArrayBuffer : undefined );
        }

        return buffers;
    }


    private static _loadSubtreeAvailability( json: Subtree.SubtreeJson, availability_json: Subtree.AvailabilityJson, buffers: Array<ArrayBuffer | undefined> ): Subtree.Availability
    {
        if ( availability_json.constant !== undefined ) {
            return {
                constant: availability_json.constant,
                availability: new Uint8Array( 0 ),
                available_count: 0
            };
        }

        const buffer_view = json.bufferViews?.[ availability_json.bitstream as number ];
        if ( !buffer_view ) {
            throw new MaprayError( LogCode.PARSE_ERROR, "subtree bufferView " + availability_json.bitstream + " is missing" );
        }

        const buffer_index = buffer_view.buffer ?? 0;
        if ( !Number.isInteger( buffer_index ) || buffer_index < 0 || buffer_index >= buffers.length ) {
            throw new MaprayError( LogCode.PARSE_ERROR, "subtree buffer " + buffer_index + " is out of range" );
        }
        const buffer = buffers[buffer_index];
        if ( !buffer ) {
            throw new MaprayError( LogCode.FETCH_ERROR, "subtree buffer " + buffer_index + " was not fetched" );
        }

        const byte_offset = buffer_view.byteOffset ?? 0;
        if ( byte_offset + buffer_view.byteLength > buffer.byteLength ) {
            throw new MaprayError( LogCode.PARSE_ERROR, "subtree bufferView is out of range of buffer " + buffer_index );
        }

        return {
            // 元バイナリへのビューを切るためコピーする
            availability: new Uint8Array( buffer, byte_offset, buffer_view.byteLength ).slice(),
            available_count: availability_json.availableCount ?? 0
        };
    }


    /**
     * value の各ビット bit_i を bit_(i*dim) へ広げる (QUADTREE は dim=2、OCTREE は dim=3)。
     * 解析時にしか呼ばないので 1 ビットずつ置く。
     */
    private _spreadBits( value: number, dim: number ): number
    {
        let result = 0;
        for ( let i = 0; value !== 0; ++i, value >>>= 1 ) {
            result |= ( value & 1 ) << ( i * dim );
        }
        return result >>> 0;
    }


    /**
     * mortonIndex -> coord 用のビット収集 ({@link _spreadBits} の逆)。
     *
     * dim ビットおきに置かれたビット bit_(i*dim) を bit_i へ詰め直す。
     */
    private _gatherBits( morton: number, dim: number ): number
    {
        let result = 0;
        // JS のシフト量は 32 の剰余になるため、i * dim が 32 に達すると
        // morton >>> 32 が morton そのものに戻り、条件式が永久に真になる。
        for ( let i = 0; i * dim < 32 && ( morton >>> ( i * dim ) ) !== 0; ++i ) {
            result |= ( ( morton >>> ( i * dim ) ) & 1 ) << i;
        }
        return result >>> 0;
    }

}



namespace Subtree {



/** {@link Subtree.addChildSubtree} の結果 */
export interface AddChildResult {
    status: "LOADED" | "DUPLICATED" | "EMPTY" | "FAILED";

    subtree?: Subtree;

    /** status が "FAILED" のときの原因。理由コードは {@link MaprayError.codeOf} で取る */
    error?: unknown;
}



/** subtree ファイルの JSON 部 (3D Tiles 1.1 subtree schema の使う分だけ) */
export interface SubtreeJson {
    buffers?: Array<{ uri?: string, byteLength?: number }>;

    bufferViews?: Array<{ buffer?: number, byteOffset?: number, byteLength: number }>;

    tileAvailability?: AvailabilityJson;

    contentAvailability?: AvailabilityJson[];

    childSubtreeAvailability?: AvailabilityJson;
}



export interface AvailabilityJson {
    constant?: number;

    bitstream?: number;

    availableCount?: number;
}



export interface SubtreeFile {
    json: SubtreeJson;

    /** subtree ファイル内部のバイナリチャンク (JSON 形式なら長さ 0) */
    internal_binary: ArrayBuffer;
}



export interface Availability {
    constant?: number;

    /**
     * LSB-first bitstream (3D Tiles subtree 仕様)。
     * `Array<boolean>` へ展開しない (メモリ ~1/64)。
     */
    availability: Uint8Array;

    available_count: number;
}


/**
 * availability の 1 bit を読む。
 * constant が定義されていればそれを優先 (0 も有効値)。
 */
export function _readAvailabilityBit( availability: Availability, bit_index: number ): boolean
{
    if ( availability.constant !== undefined ) {
        return availability.constant === 1;
    }

    const byte_index = bit_index >> 3;
    if ( byte_index < 0 || byte_index >= availability.availability.length ) {
        return false;
    }

    const bit = bit_index & 7;
    return ( ( availability.availability[byte_index] >> bit ) & 1 ) === 1;
}



export interface Coords {
    x: number;

    y: number;

    z?: number;
}



} // namespace Subtree



export default Subtree;
