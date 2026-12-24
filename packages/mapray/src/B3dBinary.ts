import type { Vector3 } from "./GeoMath";
import type GLEnv from "./GLEnv";
import type Ray from "./Ray";
import Mesh from "./Mesh";
import MeshBuffer from "./MeshBuffer";
import Texture from "./Texture";
import SamplerState from "./gpu/SamplerState";
import Device from "./gpu/Device";
import type RenderPipeline from "./gpu/RenderPipeline";
import VertexLayout from "./gpu/VertexLayout";
import B3dPipeline from "./B3dPipeline";
import { packVertexAttribute } from "./3dtiles/packVertexAttribute";
import type B3dNative from "./B3dNative";
import type B3dScene from "./B3dScene";
import { bakeProvokingFeatureIndex, BakeResult } from "./B3dFeatureIndexBaker";
import { MaprayError, LogCode, logOnce } from "./MaprayError";


/**
 * B3D バイナリーデータ
 *
 * B3D のタイルデータに対応するオブジェクトである。
 */
class B3dBinary {

    private static readonly OFFSET_VECDATA_SIZE  = 0;
    private static readonly OFFSET_TEXIMAGE_SIZE = 4;
    private static readonly OFFSET_JSON_SIZE     = 8;
    private static readonly OFFSET_VECDATA_PART  = 8;

    // vecdata part
    private static readonly OFFSET_DESCENDANTS     = 0;
    private static readonly CONTENTS_MASK_N_ARRAY  = 1;
    private static readonly CONTENTS_MASK_TC_ARRAY = 2;
    private static readonly CONTENTS_MASK_CA_ARRAY = 4;
    private static readonly CONTENTS_MASK_FID_DATA = 1 << 7;  // タイルに feature ID セクションがあるか (wasm Analyzer FID_DATA と一致)

    // teximage part
    private static readonly OFFSET_MIME_TYPE_SIZE = 0;
    private static readonly OFFSET_MIME_TYPE      = 4;


    private _glenv: GLEnv;
    private _native: B3dNative;
    private _handle: number;
    private _void_areas: number;
    private _is_leaf: boolean;
    private _contents: number;
    private _texture: Texture | null;

    // B3dScene の MeshNode が meshLoaded イベントに載せるため直接読む
    _custom_json_map: Map<string, string> | null;


    /**
     * 初期化は create() から呼び出される。直接呼び出すことはできない。
     *
     * @param glenv  WebGL 環境
     * @param native  シーンの B3dNative インスタンス
     * @param vecdata  タイルデータの VECDATA 部
     * @param teximage  テクスチャ画像 (テクスチャがないとき null)
     * @param json_map  カスタムJsonマップ (カスタムJson がないとき null)
     */
    private constructor( glenv: GLEnv,
                         native: B3dNative,
                         vecdata: Uint8Array,
                         teximage: HTMLImageElement | null,
                         json_map: Map<string, string> | null )
    {
        this._glenv  = glenv;
        this._native = native;
        this._handle = native.addBinary( vecdata );

        // ヘッダー情報を取得
        const dview = new DataView( vecdata.buffer, vecdata.byteOffset, vecdata.byteLength );

        // DESCENDANTS
        // 最上位の枝ノード
        const tree_size = dview.getUint16( B3dBinary.OFFSET_DESCENDANTS + 0, true );
        const children  = dview.getUint16( B3dBinary.OFFSET_DESCENDANTS + 2, true );

        this._void_areas = 0;
        this._is_leaf    = true;

        for ( let i = 0; i < 8; ++i ) {
            const shift = 2 * i;
            const  mask = 3 << shift;
            const ntype = (children & mask) >> shift;

            if ( ntype == 0 ) {
                // 子なし (VOID)
                this._void_areas += (1 << i);
            }
            else if ( this._is_leaf && ntype >= 2 ) {
                // 枝ノード(2) or 葉ノード(3)
                this._is_leaf = false;
            }
        }

        // CONTENTS
        this._contents = dview.getUint32( B3dBinary.OFFSET_DESCENDANTS + 4 * tree_size, true );

        // テクスチャ
        this._texture = null;

        if ( teximage !== null ) {
            this._texture = new Texture( glenv, teximage, { sampler: SamplerState.LINEAR_CLAMP } );
        }

        this._custom_json_map = json_map;
    }


    /**
     * B3dBinary インスタンスを生成
     *
     * @param glenv  WebGL 環境
     * @param native  シーンの B3dNative インスタンス
     * @param buffer  タイルのバイナリーデータ
     * @param format_version  フォーマットのバージョン
     */
    static async create( glenv: GLEnv,
                         native: B3dNative,
                         buffer: ArrayBuffer,
                         format_version: number ): Promise<B3dBinary>
    {
        const dview = new DataView( buffer );

        let cursor = B3dBinary.OFFSET_VECDATA_PART;
        if ( format_version === 3 ) {
            cursor += 4; // ver3の場合、json_size分オフセットする
        }

        const vecdata_size = dview.getUint32( B3dBinary.OFFSET_VECDATA_SIZE, true );  // VECDATA_SIZE
        const vecdata_part = new Uint8Array( buffer, cursor, vecdata_size );          // VECDATA_PART
        cursor += vecdata_size;

        let   teximage: HTMLImageElement | null = null;
        const teximage_size = dview.getUint32( B3dBinary.OFFSET_TEXIMAGE_SIZE, true );  // TEXIMAGE_SIZE

        if ( teximage_size > 0 ) {
            const teximage_part = new Uint8Array( buffer, cursor, teximage_size );  // TEXIMAGE_PART
            cursor += teximage_size;
            teximage = await B3dBinary._create_teximage( teximage_part );
        }

        let json_map: Map<string, string> | null = null;
        if ( format_version === 3 ) {
            const json_size = dview.getUint32( B3dBinary.OFFSET_JSON_SIZE, true );
            if ( json_size > 0 ) {
                json_map = new Map();

                const json_count = dview.getUint32( cursor, true );
                cursor += 4;
                for ( let i = 0; i < json_count; ++i ) {
                    const fid = [0, 0];
                    fid[0] = dview.getUint32( cursor, true );
                    cursor += 4;
                    fid[1] = dview.getUint32( cursor, true );
                    cursor += 4;

                    const json_len = dview.getUint32( cursor, true );
                    cursor += 4;

                    const json = new Uint8Array( buffer, cursor, json_len );
                    cursor += json_len;

                    const decoder = new TextDecoder();
                    const str = decoder.decode( json );

                    json_map.set( fid.toString(), str );
                }
            }
        }

        return new B3dBinary( glenv, native, vecdata_part, teximage, json_map );
    }


    /**
     * TEXIMAGE_PART から画像を生成
     *
     * @param binary  TEXIMAGE_PART のデータ
     */
    private static async _create_teximage( binary: Uint8Array<ArrayBuffer> ): Promise<HTMLImageElement>
    {
        const dview = new DataView( binary.buffer, binary.byteOffset, binary.byteLength );

        // MIME_TYPE_SIZE
        const mimetype_size = dview.getUint32( B3dBinary.OFFSET_MIME_TYPE_SIZE, true );

        let cursor = B3dBinary.OFFSET_MIME_TYPE;

        // MIME_TYPE
        const decoder = new TextDecoder();  // UTF-8 デコーダ
        const mimetype = decoder.decode( new Uint8Array( binary.buffer, binary.byteOffset + cursor, mimetype_size ) );
        cursor += align4( mimetype_size );

        // WIDTH
        const width = dview.getUint16( cursor, true );
        cursor += 2;

        // HEIGHT
        const height = dview.getUint16( cursor, true );
        cursor += 2;

        // IMAGE_DATA_SIZE
        const image_data_size = dview.getUint32( cursor, true );
        cursor += 4;

        // IMAGE_DATA
        const image_data = new Uint8Array( binary.buffer, binary.byteOffset + cursor, image_data_size );
        const image_blob = new Blob( [image_data], { type: mimetype } );

        return B3dBinary._create_image( image_blob );
    }


    /**
     * 画像データから Image を生成
     *
     * createImageBitmap() による実装のほうがよいが、Safari では対応していない。
     * また Firefox では imageOrientation オプションが使えないので諦めた。
     *
     * @param image_blob  画像データ
     */
    private static _create_image( image_blob: Blob ): Promise<HTMLImageElement>
    {
        return new Promise( ( resolve, reject ) => {
            const url = URL.createObjectURL( image_blob );
            const img = new Image();

            img.onload = function() {
                resolve( img );
                URL.revokeObjectURL( url );
            };

            img.onerror = function( e ) {
                reject( e );
                URL.revokeObjectURL( url );
            };

            img.src = url;
        } );
    }


    /**
     * 何も存在しない領域か？
     *
     * @param which  子供の位置 (0-7)
     *
     * @return 何も存在しないとき true, 不明のとき false
     */
    isVoidArea( which: number ): boolean
    {
        return (this._void_areas & (1 << which)) != 0;
    }


    /**
     * 子孫が存在しないタイルか？
     *
     * @return 子孫が存在しないとき true, それ以外のとき false
     */
    isLeaf(): boolean
    {
        return this._is_leaf;
    }


    /**
     * 子孫の最大深度を取得
     *
     * this の子孫に位置 position を包含するタイルが存在すれば、その (既知の)
     * 最大深度を返す。ただし position の位置に子孫が存在しないときは 0 を返す。
     *
     * position に limit より深い子孫タイルが存在しても limit を返す可能性がある。
     *
     * position の各要素 x は 0 <= x < 1 でなければならない。
     *
     * ※ 一般的に limit が小さいほうが速度的に有利な可能性がある
     *
     * @param position  確認する位置 (ALCS)
     * @param limit  最大の深さ (>= 1)
     *
     * @return 既知の最大深度
     */
    getDescendantDepth( position: Vector3, limit: number ): number
    {
        return this._native.getDescendantDepth( this._handle, position, limit );
    }


    /**
     * テクスチャを取得
     *
     * このタイルの描画に使うテクスチャを取得する。
     *
     * テクスチャが存在しないときは null を返す。
     *
     * ※ タイルにポリゴンが存在する場合は、必ずテクスチャが存在する。
     */
    getTexture(): Texture | null
    {
        return this._texture;
    }


    /**
     * 切り取ったメッシュを取得
     *
     * タイルを origin, size の領域で切り取ったメッシュを返す。
     *
     * 幾何が存在しないときは null を返す。
     *
     * @param origin  クリップ立方体の原点 (ALCS)
     * @param size  クリップ立方体の寸法 (ALCS)
     * @param scene  タイルを所有するシーン
     *
     * @return メッシュまたは null
     */
    clip( origin: Vector3, size: number, scene: B3dScene ): Mesh | null
    {
        let mesh: Mesh | null = null;

        this._native.clip( this._handle, origin, size, scene.options, (num_vertices, num_triangles, buffer, byte_offset) => {

            if ( num_triangles == 0 ) {
                // 幾何が存在しない
                return;
            }

            // NUM_VERTICES の値が 2^16 より大きいとき UINT32 型、それ以外のとき UINT16 型
            const triArrayType = (num_vertices > 65536) ? Uint32Array : Uint16Array;

            let pointer = byte_offset;

            const positions = new Uint16Array( buffer, pointer, 3 * num_vertices );
            pointer += align4( positions.byteLength );

            const triangles = new triArrayType( buffer, pointer, 3 * num_triangles );
            pointer += align4( triangles.byteLength );

            let n_array: Int8Array | null = null;
            if ( (this._contents & B3dBinary.CONTENTS_MASK_N_ARRAY) != 0 ) {
                n_array = new Int8Array( buffer, pointer, 3 * num_vertices );
                pointer += align4( n_array.byteLength );
            }

            let tc_array: Uint16Array | null = null;
            if ( (this._contents & B3dBinary.CONTENTS_MASK_TC_ARRAY) != 0 ) {
                tc_array = new Uint16Array( buffer, pointer, 2 * num_vertices );
                pointer += align4( tc_array.byteLength );
            }

            let ca_array: Uint8Array | null = null;
            let ca_stride_mismatch = false;
            if ( ( ( this._contents & B3dBinary.CONTENTS_MASK_CA_ARRAY ) != 0 ) ) {
                let stride = 0;
                for ( const info of scene.custom_attribute_info ) {
                    stride += info.stride;
                }

                // wasm はタイルの CA_STRIDE で並べる。メタデータの宣言と食い違うと属性を読み違えるので CA を捨てる。
                // stride が食い違うタイルは FID も捨てる。pick は CPU のレイで解決する。
                const tile_stride = new Uint32Array( buffer, pointer, 1 )[0];
                pointer += 4; // uint32

                if ( tile_stride !== stride ) {
                    ca_stride_mismatch = true;
                    // タイルごとに出すと読み込みのたびに大量に並ぶので、B3D シーンごとに 1 回だけ
                    logOnce( scene, new MaprayError( LogCode.INVALID_VALUE,
                        `the tile CA_STRIDE (${tile_stride}) does not match the custom_attributes stride (${stride}); custom attributes and feature ids of such tiles are dropped`,
                        { feature: "custom_attributes stride" } ), e => scene.log( e ) );
                }
                else if ( scene.options.load_custom_attribute ) {
                    ca_array = new Uint8Array( buffer, pointer, stride * num_vertices );
                }

                pointer += align4( tile_stride * num_vertices );
            }

            // feature_id: 三角形ごとの palette index を provoking-vertex ベイクで per-vertex 化する。
            // pick 時は GPU から index を読み戻し、palette (feature_palette) で [lo,hi] に復元する。
            let feature_index_array: Float32Array | null = null;  // per-vertex palette index (float)
            let feature_palette: Uint32Array | null      = null;  // [lo,hi] × num_fid_entries (Uint32Array コピー)
            let baked: BakeResult | null                 = null;
            // fid は FID_DATA があるときだけ。フラグ無しで読むと tc_array 直後を誤読してクラッシュする。
            const has_fid_data = ( this._contents & B3dBinary.CONTENTS_MASK_FID_DATA ) !== 0;
            if ( scene.options.load_feature_id_attribute && has_fid_data && !ca_stride_mismatch ) {
                // クリップ断片は三角形数より palette が多いことがあるので num_triangles と比較しない。
                const num_fid_entries = new Uint32Array( buffer, pointer, 1 )[0];
                pointer += 4;
                if ( num_fid_entries > 16777216 ) {
                    // palette index は float32 属性で運ぶ (整数厳密表現は 2^24 まで)。
                    // 超えるタイルは属性を焼かず予約 rid (B3D_SCENE、CPU レイ) にフォールバックする。
                    scene.log( new MaprayError( LogCode.EXCEEDED_LIMIT,
                        "num_fid_entries exceeds 2^24; GPU feature pick disabled for this tile",
                        { feature: "feature id palette" } ) );
                }
                else if ( num_fid_entries > 0 ) {
                    // buffer は clip コールバック外で再利用され得るのでコピーして保持する
                    feature_palette = new Uint32Array( buffer, pointer, num_fid_entries * 2 ).slice();
                    pointer += ( num_fid_entries * 2 ) * 4;
                    const fidArrayType = ( num_fid_entries > 65536 ) ? Uint32Array : Uint16Array;
                    const fid_indices = new fidArrayType( buffer, pointer, num_triangles );

                    baked = bakeProvokingFeatureIndex( triangles, fid_indices, num_vertices );
                    // float 属性。ANGLE Metal は整数属性で glDrawElements が type mismatch する。
                    feature_index_array = Float32Array.from( baked.vertex_index );
                }
            }

            // ベイクで頂点が複製されたら全属性とインデックスを拡張する (複製ゼロなら原配列のまま)。
            const dup_source = baked ? baked.dup_source : null;
            const render_num_vertices = num_vertices + ( dup_source ? dup_source.length : 0 );
            const render_positions = dup_source ? extendVertexArrayByDup( positions, 3, dup_source, num_vertices ) : positions;
            const render_n_array   = ( n_array  && dup_source ) ? extendVertexArrayByDup( n_array,  3, dup_source, num_vertices ) : n_array;
            const render_tc_array  = ( tc_array && dup_source ) ? extendVertexArrayByDup( tc_array, 2, dup_source, num_vertices ) : tc_array;

            //
            const mesh_init = new Mesh.Initializer( Mesh.DrawMode.TRIANGLES, render_num_vertices );
            // バッファは Mesh が解放する
            mesh_init.transferBuffers();

            // 頂点インデックス (ベイク時は Uint32 で来るので render_num_vertices に合わせて型を選ぶ)
            const need_uint32_index = render_num_vertices > 65536;
            const itype = need_uint32_index ? Mesh.ComponentType.UNSIGNED_INT : Mesh.ComponentType.UNSIGNED_SHORT;
            const index_data = baked
                ? ( need_uint32_index ? baked.indices : Uint16Array.from( baked.indices ) )
                : triangles;

            // ベイクは feature を三角形の最後の頂点に置く。flat の値を最初の頂点から取るデバイスでは、その頂点を先頭へ巡回させる
            const device = this._glenv.device;
            if ( baked && device.provoking_vertex === Device.ProvokingVertex.FIRST ) {
                rotateLastVertexToFirst( index_data );
            }
            const gpu_positions = gpuVertexAttribute( device, B3dPipeline.POSITION, render_positions as Uint16Array, Mesh.ComponentType.UNSIGNED_SHORT );
            const gpu_normals   = render_n_array !== null
                ? gpuVertexAttribute( device, B3dPipeline.NORMAL, render_n_array as Int8Array, Mesh.ComponentType.BYTE ) : null;

            mesh_init.addIndex(
                new MeshBuffer( this._glenv, index_data, { target: MeshBuffer.Target.INDEX } ),
                index_data.length, itype
            );

            // 頂点属性
            mesh_init.addAttribute(
                "a_position", new MeshBuffer( this._glenv, gpu_positions.data ),
                gpu_positions.num_components, Mesh.ComponentType.UNSIGNED_SHORT, { normalized: true }
            );

            if ( gpu_normals !== null ) {
                mesh_init.addAttribute(
                    "a_normal", new MeshBuffer( this._glenv, gpu_normals.data ),
                    gpu_normals.num_components, Mesh.ComponentType.BYTE, { normalized: true }
                );
            }

            if ( render_tc_array !== null ) {
                mesh_init.addAttribute(
                    "a_texcoord", new MeshBuffer( this._glenv, render_tc_array ),
                    2, Mesh.ComponentType.UNSIGNED_SHORT, { normalized: true }
                );
            }

            if ( ca_array !== null ) {
                let vertex_stride = 0;
                for ( const info of scene.custom_attribute_info ) {
                    vertex_stride += info.stride;
                }

                let v_offset = 0;
                for ( const info of scene.custom_attribute_info ) {
                    const stride = info.stride;
                    let num_elem = 0;
                    let array_type: Float32ArrayConstructor | Int32ArrayConstructor | Uint32ArrayConstructor;
                    let comp_type: Mesh.ComponentType;

                    // info.type: 0-3 = float 1〜4 成分、4-7 = int 1〜4 成分、8-11 = uint 1〜4 成分
                    if ( info.type < 4 ) { // float
                        num_elem = info.type + 1;
                        array_type = Float32Array;
                        comp_type = Mesh.ComponentType.FLOAT;
                    }
                    else if ( info.type < 8 ) { // int
                        num_elem = info.type - 3;
                        array_type = Int32Array;
                        comp_type = Mesh.ComponentType.INT;
                    }
                    else { // uint
                        num_elem = info.type - 7;
                        array_type = Uint32Array;
                        comp_type = Mesh.ComponentType.UNSIGNED_INT;
                    }

                    const buffer = new array_type( num_vertices * num_elem );
                    for ( let vid = 0; vid < num_vertices; ++vid ) {
                        for ( let eid = 0; eid < num_elem; ++eid ) {
                            const value_size = stride / num_elem;
                            let value = 0;
                            for ( let i = 0; i < value_size; ++i ) {
                                value |= ca_array[vertex_stride * vid + v_offset + eid * value_size + i] << i * 8;
                            }

                            if ( comp_type === Mesh.ComponentType.FLOAT ) {
                                value = new Float32Array( new Int32Array( [value] ).buffer )[0];
                            }
                            else if ( comp_type === Mesh.ComponentType.UNSIGNED_INT ) {
                                value = value >>> 0;
                            }
                            else if ( value_size < 4 ) {
                                // 1・2 バイトの int は最上位ビットを符号として広げる
                                const shift = 32 - 8 * value_size;
                                value = ( value << shift ) >> shift;
                            }

                            buffer[vid * num_elem + eid] = value;
                        }
                    }

                    // 頂点複製ぶんはカスタム属性も拡張する
                    const ca_render_buffer = dup_source
                        ? extendVertexArrayByDup( buffer, num_elem, dup_source, num_vertices )
                        : buffer;

                    mesh_init.addAttribute(
                        info.name, new MeshBuffer( this._glenv, ca_render_buffer ),
                        num_elem, comp_type
                    );

                    v_offset += stride;
                }
            }

            if ( feature_index_array !== null ) {
                // palette index を per-vertex float 属性で持つ。ES3 RID シェーダは flat float で
                // 読み、provoking 頂点の値 (= その三角形の palette index) を得る。
                mesh_init.addAttribute(
                    "a_feature_index", new MeshBuffer( this._glenv, feature_index_array ),
                    1, Mesh.ComponentType.FLOAT
                );
            }

            mesh = new Mesh( this._glenv, mesh_init );
            // pick 時に index → [lo,hi] を復元するため palette を mesh に添える
            if ( feature_palette !== null ) {
                mesh.b3d_feature_palette = feature_palette;
            }
        } );

        return mesh;
    }


    /**
     * タイル内の三角形とレイとの交点を探す
     *
     * 座標系が ALCS であること以外は B3dCube._getRayIntersectionByPath() と同じ
     * 仕様である。
     *
     * @param ray  半直線を表すレイ (ALCS)
     * @param limit  制限距離
     * @param rect_origin  制限立方体の原点 (ALCS)
     * @param rect_size  制限立方体の寸法 (ALCS)
     *
     * @return 交点の情報
     */
    getRayIntersection( ray: Ray,
                        limit: number,
                        rect_origin: Vector3,
                        rect_size: number ): B3dScene.RayIntersection | null
    {
        let result: B3dScene.RayIntersection | null = null;

        this._native.findRayDistance( this._handle, ray, limit, rect_origin, rect_size, (distance, id_0, id_1) => {
            if ( distance != limit ) {
                result = {
                    distance,
                    feature_id: [id_0, id_1]
                };
            }
        } );

        return result;
    }


    /**
     * インスタンスを破棄
     *
     * this のリソースを解放する。this のメソッドは呼び出せなくなる。
     */
    dispose(): void
    {
        this._native.removeBinary( this._handle );
        this._handle = 0;

        if ( this._texture !== null ) {
            this._texture.dispose();
            this._texture = null;
        }
    }

}


/**
 * 4 バイトアライン
 */
function
align4( bytes: number ): number
{
    // 4 の倍数に切り上げる
    return 4 * Math.ceil( bytes / 4 );
}


/**
 * {@link extendVertexArrayByDup} が扱う頂点属性配列
 */
type VertexArray = Int8Array | Uint16Array | Int32Array | Uint32Array | Float32Array;


/**
 * provoking-vertex ベイクで複製された頂点ぶん、頂点属性配列を末尾へ拡張する。
 * dup_source[k] の元頂点を新頂点 (num_vertices + k) にコピーする。
 *
 * @param arr  元の頂点属性 (view でも可)
 * @param comp  頂点あたりの要素数
 * @param dup_source  複製頂点の元 vid 一覧
 * @param num_vertices  元の頂点数
 *
 * @return 拡張済み (複製ゼロなら arr をそのまま)
 */
function
extendVertexArrayByDup( arr: VertexArray,
                        comp: number,
                        dup_source: Uint32Array,
                        num_vertices: number ): VertexArray
{
    if ( dup_source.length === 0 ) {
        return arr;
    }
    const out = new ( arr.constructor as new ( length: number ) => VertexArray )( ( num_vertices + dup_source.length ) * comp );
    out.set( arr.subarray( 0, num_vertices * comp ), 0 );
    for ( let k = 0; k < dup_source.length; ++k ) {
        const src = dup_source[k];
        const dst = num_vertices + k;
        for ( let e = 0; e < comp; ++e ) {
            out[dst * comp + e] = arr[src * comp + e];
        }
    }
    return out;
}


/**
 * 3 成分の頂点属性を、デバイスが読むフォーマット ({@link Device.vertexFormatOf}) の成分の数にする
 *
 * 4 成分で読むデバイスには、{@link packVertexAttribute} が 4 成分目を埋めた配列を返す。
 *
 * @param device         - 送り先のデバイス
 * @param declared       - パイプラインの頂点バッファの宣言 (属性 1 つ)
 * @param src            - 3 成分ずつ並んだ、正規化して読む頂点属性
 * @param component_type - `src` の要素型
 */
function
gpuVertexAttribute( device:         Device,
                    declared:       RenderPipeline.VertexBuffer,
                    src:            Uint16Array | Int8Array,
                    component_type: Mesh.ComponentType ): { data: ArrayBuffer | ArrayBufferView, num_components: number }
{
    const num_components = VertexLayout.formatComponentCount( device.vertexFormatOf( declared.attributes[0] ) );
    if ( num_components === 3 ) {
        return { data: src, num_components };
    }
    const packed = packVertexAttribute( {
        element_count: src.length / 3,
        normalized:    true,
        buffer: { binary: src.buffer as ArrayBuffer, byte_offset: src.byteOffset, byte_stride: 3 * src.BYTES_PER_ELEMENT,
                  num_components: 3, component_type },
    } );
    return { data: packed.buffer, num_components: packed.num_components };
}


/**
 * 三角形ごとに頂点を (a, b, c) から (c, a, b) へ巡回させる。巻き順は変わらない
 *
 * @param indices  三角形インデックス列 (その場で書き換える)
 */
function
rotateLastVertexToFirst( indices: Uint16Array | Uint32Array ): void
{
    for ( let i = 0; i + 2 < indices.length; i += 3 ) {
        const c = indices[i + 2];
        indices[i + 2] = indices[i + 1];
        indices[i + 1] = indices[i];
        indices[i] = c;
    }
}


export default B3dBinary;
