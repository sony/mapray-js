import Texture from "../Texture";
import Mesh from "../Mesh";
import MeshBuffer from "../MeshBuffer";
import { TileJson } from "./Tiles3DTypes";
import Tiles3DContent from "./Tiles3DContent";
import { SUPPORTED_MESH_FILE, MeshFileType, isKnownContentFileType } from "./Tiles3DValidator";
import { Matrix, Vector3 } from "../GeoMath";
import Tiles3DNode from "./Tiles3DNode";
import Tiles3DMetadata from "./Tiles3DMetadata";
import StructuralMetadata from "./StructuralMetadata";
import BatchTable from "./BatchTable";
import type { FeaturePropertySource } from "./FeaturePropertySource";
import type Tiles3DStyle from "./style/Tiles3DStyle";
import type { PrimitiveMaterialProps } from "./primitiveMaterial";
import { componentArrayType } from "../MeshComponentType";
import type TileSplat from "./TileSplat";


class Tiles3DNodeContent implements Tiles3DContent {

    private _uri: string;

    /** @see {@link setRequestUrl} */
    private _request_url?: string;

    private _status: Tiles3DNodeContent.Status;

    private _type: Tiles3DNodeContent.Type;

    /** 取得したバイト列の magic で決めた形式。拡張子より優先する ({@link resolveType}) */
    private _mesh_file_type?: MeshFileType;

    private _loaded_mesh_data: Tiles3DNodeContent.TileMeshData[];

    /** 中身が splat の glb なら、その splat。メッシュとは両方を持たない */
    private _loaded_splat: TileSplat | null;

    private _requested_mesh_buffer?: ArrayBuffer;

    private _node: Tiles3DNode;

    private _attribution: string;

    private _group_metadata?: Tiles3DMetadata;

    private _batch_table?: object;

    private _batch_table_binary?: ArrayBuffer;

    /** BATCH_LENGTH */
    private _batch_table_length?: number;

    private _structural_metadata?: StructuralMetadata;

    private _default_property_table_index: number;

    /** {@link getFeatureProperties} が引く属性源。{@link _updateFeaturePropertySource} が選ぶ */
    private _feature_properties?: FeaturePropertySource;

    private _metadata?: Tiles3DMetadata;

    /** ロード済みメッシュが使う GPU リソースのバイト数 */
    private _mesh_bytes: number;

    /**
     * 未消費の fetch バッファのバイト数
     *
     * バッファはワーカへ転送すると detached になり byteLength が 0 になるため、
     * 加算したときの値をここに覚えておく (再測定では減算できない)。
     */
    private _requested_buffer_bytes: number;


    constructor( node: Tiles3DNode, tile_content: TileJson.Content )
    {
        this._node = node;
        this._uri = tile_content.uri;
        this._status = "NONE";
        this._type = "NONE";
        this._loaded_mesh_data = [];
        this._loaded_splat = null;
        this._attribution = "";
        this._default_property_table_index = 0;
        this._mesh_bytes = 0;
        this._requested_buffer_bytes = 0;

        this._setContentType();

        const metadata = tile_content.metadata;
        if ( metadata ) {
            this._metadata = node.tileset.createMetadata( metadata );
        }
    }


    get tile(): Tiles3DNode
    {
        return this._node;
    }


    getNode()
    {
        return this._node;
    }


    get uri(): string
    {
        return this._uri;
    }


    /**
     * provider へ渡した解決済みの URL (TILE は循環検出、MESH は gltf 外部参照の解決基準にも使う)
     * @internal
     */
    getRequestUrl(): string | undefined
    {
        return this._request_url;
    }


    /**
     * provider へ渡す解決済みの URL を記録する
     * @internal
     */
    setRequestUrl( url: string )
    {
        this._request_url = url;
    }


    getType()
    {
        return this._type;
    }


    /**
     * 拡張子で決まらなかった ("UNKNOWN") content の種別を、取得した中身から確定する
     * @internal
     */
    resolveType( type: "NONE" | "TILE" | "MESH", mesh_file_type?: MeshFileType )
    {
        this._type = type;
        this._mesh_file_type = mesh_file_type;
    }


    getStatus()
    {
        return this._status;
    }


    setStatus( status: Tiles3DNodeContent.Status )
    {
        this._status = status;
    }


    /** ロード済みのメッシュデータ (feature-state の部分更新でシーンが走査する)。 */
    getLoadedMeshData()
    {
        return this._loaded_mesh_data;
    }


    setLoadedMeshData( loaded_mesh_data: Tiles3DNodeContent.TileMeshData[] )
    {
        // 上書きされる旧データの GPU 資源を先に解放する
        if ( this._loaded_mesh_data.length > 0 ) {
            this.unloadMeshData();
        }

        this._loaded_mesh_data = loaded_mesh_data;

        for ( const data of this._loaded_mesh_data ) {
            data.node ??= this._node;
        }

        this._setMeshBytes( _sumMeshBytes( this._loaded_mesh_data ) );
    }


    /**
     * ロード済みの splat。中身が splat でなければ `null`
     * @internal
     */
    getLoadedSplat(): TileSplat | null
    {
        return this._loaded_splat;
    }


    /** @internal */
    setLoadedSplat( splat: TileSplat )
    {
        if ( this._loaded_mesh_data.length > 0 || this._loaded_splat !== null ) {
            this.unloadMeshData();
        }

        this._loaded_splat = splat;
        this._setMeshBytes( splat.bytes );
    }


    /**
     * このコンテンツが保持しているデータのバイト数
     *
     * メッシュまたは splat の GPU リソースと、まだワーカへ渡していない fetch バッファの合計。
     * キャッシュ上限 ({@link Tiles3DScene.setMaxCacheBytes}) の会計に使う。
     * @internal
     */
    getResidentBytes(): number
    {
        return this._mesh_bytes + this._requested_buffer_bytes;
    }


    /**
     * メッシュのバイト数を更新し、差分をシーンの会計へ通知する
     */
    private _setMeshBytes( bytes: number )
    {
        const delta = bytes - this._mesh_bytes;
        this._mesh_bytes = bytes;
        this._notifyResidentBytesDelta( delta );
    }

    /**
     * メッシュデータを破棄し、GPU リソースを実際に解放する。JS の参照を切るだけでは WebGL のテクスチャと頂点バッファが GC まで残り、GPU メモリの圧迫では GC が走らないので、読み進めるほど増えて context lost に至る。
     * "meshUnloaded" は、リスナーが生きたメッシュに触れるよう破棄前に発火する。
     */
    unloadMeshData()
    {
        if ( this._loaded_splat !== null ) {
            this._loaded_splat.dispose();
            this._loaded_splat = null;
            this._setMeshBytes( 0 );
        }

        if ( this._loaded_mesh_data.length <= 0 ) {
            return;
        }

        const meshes = [];
        for ( const loaded_mesh of this._loaded_mesh_data ) {
            meshes.push( loaded_mesh.mesh );
        }

        this._node.getScene().removeLoadMesh( meshes );

        // テクスチャは content 内で共有されることがあるため、
        // 同一性で重複排除してから破棄する
        const textures = new Set<Texture>();
        for ( const data of this._loaded_mesh_data ) {
            collectMeshTextures( data, textures );
        }
        for ( const texture of textures ) {
            texture.dispose();
        }

        for ( const data of this._loaded_mesh_data ) {
            for ( const buffer of data.mesh_buffers ) {
                buffer.dispose();
            }
            data.mesh.dispose();
            // feature style テクスチャ (setStyle 由来) も解放する。
            if ( data.style_texture ) {
                data.style_texture.dispose();
                data.style_texture = undefined;
                data.style_texel_data = undefined;
            }
        }

        this._loaded_mesh_data = [];
        this._setMeshBytes( 0 );
    }


    /**
     * キャッシュ上限の超過で解放する。メッシュと、そのために展開した CPU 側のデータ (Batch Table / StructuralMetadata)、未消費の fetch バッファを手放し、状態を "NONE" に戻す (失敗ではないので FAILED にしない)。再訪時は通常の初回ロードと同じ経路で読み直す。
     * @internal
     */
    evictLoadedData()
    {
        this.unloadMeshData();
        this.setRequestedMeshBuffer( undefined );

        this._batch_table = undefined;
        this._batch_table_binary = undefined;
        this._batch_table_length = undefined;
        this.setStructuralMetadata( undefined );

        this._status = "NONE";
    }

    /**
     * {@link unloadMeshData} の別名
     * @internal
     */
    disposeMeshData()
    {
        this.unloadMeshData();
    }


    setRequestedMeshBuffer( buffer: ArrayBuffer | undefined )
    {
        this._requested_mesh_buffer = buffer;

        const bytes = buffer ? buffer.byteLength : 0;
        const delta = bytes - this._requested_buffer_bytes;
        this._requested_buffer_bytes = bytes;
        this._notifyResidentBytesDelta( delta );
    }


    private _notifyResidentBytesDelta( delta: number )
    {
        if ( delta !== 0 ) {
            this._node.getScene().addCacheBytes( delta );
        }
    }


    getRequestedMeshBuffer()
    {
        return this._requested_mesh_buffer;
    }


    /**
     * コンテンツが持つメッシュファイルのタイプを取得
     * メッシュファイルをもっていない場合は undefined を返す
     */
    getMeshFileType()
    {
        if ( this._type != "MESH" ) {
            return undefined;
        }

        return this._mesh_file_type ?? _meshFileTypeOf( _stripQueryAndHash( this._uri ) );
    }


    get attribution(): string
    {
        return this._attribution;
    }


    setAttribution( attribution: string )
    {
        this._attribution = attribution;
    }


    get group_metadata(): Tiles3DMetadata | undefined
    {
        return this._group_metadata;
    }


    setGroupMetadata( metadata: Tiles3DMetadata | undefined )
    {
        this._group_metadata = metadata;
    }


    get batch_table(): object | undefined
    {
        return this._batch_table;
    }


    setBatchTable( batch_table: object )
    {
        this._batch_table = batch_table;
        this._updateFeaturePropertySource();
    }


    get batch_table_binary(): ArrayBuffer | undefined
    {
        return this._batch_table_binary;
    }


    /**
     * @param binary  Batch Table の binary body
     * @param batch_length  feature 数 (BATCH_LENGTH)。省略時は binary body 側の列を読めない
     */
    setBatchTableBinary( binary: ArrayBuffer, batch_length?: number )
    {
        this._batch_table_binary = binary;
        this._batch_table_length = batch_length;
        this._updateFeaturePropertySource();
    }


    setStructuralMetadata( metadata: StructuralMetadata | undefined, property_table_index: number = 0 )
    {
        this._structural_metadata = metadata;
        this._default_property_table_index = property_table_index;
        this._updateFeaturePropertySource();
    }


    getStructuralMetadata()
    {
        return this._structural_metadata;
    }


    /**
     * feature ID からプロパティを取得する。
     * 0 以上 feature 数未満の整数でない ID は undefined。
     */
    getFeatureProperties( feature_id: number ): Record<string, Tiles3DStyle.Value> | undefined
    {
        // デコード結果の型は unknown だが、値は JSON で表せる値と noData の undefined に限られる (VEC は数値の配列)
        return this._feature_properties?.getFeatureProperties( feature_id ) as Record<string, Tiles3DStyle.Value> | undefined;
    }


    /**
     * structural metadata があればその propertyTable だけを使い、Batch Table には戻らない
     * (propertyTable の添字が範囲外でも同じ)。
     */
    private _updateFeaturePropertySource()
    {
        if ( this._structural_metadata ) {
            this._feature_properties = this._structural_metadata.getPropertyTable( this._default_property_table_index );
        }
        else {
            this._feature_properties = this._batch_table
                ? new BatchTable( this._batch_table, this._batch_table_binary, this._batch_table_length )
                : undefined;
        }
    }


    get metadata(): Tiles3DMetadata | undefined
    {
        return this._metadata;
    }


    /**
     * 仕様では拡張子は必須ではなく、形式は中身の magic か JSON かで決まる。
     * 拡張子で決まらない URI は "UNKNOWN" にして、取得後に {@link resolveType} で確定する。
     */
    private _setContentType()
    {
        if ( this._uri.length === 0 ) {
            return;
        }

        // クエリ/ハッシュを除いてから拡張子で判定する ("model.glb?v=2" 対策)
        const path = _stripQueryAndHash( this._uri );

        if ( path.toLowerCase().endsWith( ".json" ) ) {
            this._type = "TILE";
        }
        else if ( _meshFileTypeOf( path ) ) {
            this._type = "MESH";
        }
        else if ( !isKnownContentFileType( path ) ) {
            this._type = "UNKNOWN";
        }
    }


}



function _stripQueryAndHash( uri: string ): string
{
    return uri.split( "?" )[0].split( "#" )[0];
}


/** 拡張子 (大文字小文字は区別しない) が対応するメッシュ形式ならその形式 */
function _meshFileTypeOf( path: string ): MeshFileType | undefined
{
    const lower = path.toLowerCase();
    return SUPPORTED_MESH_FILE.find( mesh_type => lower.endsWith( "." + mesh_type ) );
}


/**
 * メッシュデータが使う GPU リソースのバイト数を合計する
 *
 * テクスチャはコンテンツ内の複数メッシュで共有されることがあるため、
 * 同一のものは 1 枚として数える ({@link TileTree.collectGpuResourceInfo} と同じ規則)。
 */
function _sumMeshBytes( mesh_data: Tiles3DNodeContent.TileMeshData[] ): number
{
    let bytes = 0;
    const counted_textures = new Set<Texture>();

    for ( const data of mesh_data ) {
        for ( const buffer of data.mesh_buffers ) {
            bytes += buffer.byte_size;
        }

        collectMeshTextures( data, counted_textures );
    }

    for ( const texture of counted_textures ) {
        bytes += texture.byte_size;
    }

    return bytes;
}



/**
 * メッシュ 1 個が参照するテクスチャを `out` に集める
 *
 * baseColor だけでなく PBR マップ (metallicRoughness / normal / occlusion /
 * emissive) も {@link TileMeshBuilder} が同じテクスチャキャッシュから作るため、
 * 解放・バイト計上・GPU 統計で同一の集合を使う。集合なので共有分は 1 枚に潰れる。
 * @internal
 */
export function collectMeshTextures( data: Tiles3DNodeContent.TileMeshData, out: Set<Texture> ): void
{
    if ( data.texture ) {
        out.add( data.texture );
    }

    const maps = data.material?.maps;
    if ( !maps ) {
        return;
    }

    if ( maps.metallic_roughness ) {
        out.add( maps.metallic_roughness );
    }
    if ( maps.normal ) {
        out.add( maps.normal );
    }
    if ( maps.occlusion ) {
        out.add( maps.occlusion );
    }
    if ( maps.emissive ) {
        out.add( maps.emissive );
    }
}



namespace Tiles3DNodeContent {



export type Status = "NONE" | "LOADING" | "LOADED" | "FAILED";


/**
 * 読込が終わった状態か。失敗した content は再要求しないので、走査はこれを読込済みと同じに扱い、中身の無いタイルとして先へ進む
 */
export function isSettled( status: Status ): boolean
{
    return status === "LOADED" || status === "FAILED";
}

/** UNKNOWN: 拡張子で形式が決まらず、取得した中身で決める前 */
export type Type = "NONE" | "TILE" | "MESH" | "UNKNOWN";



export interface MeshAttributeArray {
    buffer: ArrayBuffer;

    component_type: Mesh.ComponentType;

    /**
     * buffer 先頭からのバイトオフセット (省略時 0)
     *
     * GLB チャンク全体を共有する場合に bufferView.byteOffset を残す。
     */
    byte_offset?: number;

    /**
     * 要素数 (インデックス個数やスカラー個数)。省略時はバッファ末尾まで。
     */
    length?: number;

    /**
     * {@link createTypedArray} が生成したビューのキャッシュ
     * @internal
     */
    typed_array?: MeshAttributeTypedArray;
}



/**
 * メッシュ属性の型付き配列ビュー
 */
export type MeshAttributeTypedArray = Mesh.ComponentArray;



export interface TileMeshData {

    node?: Tiles3DNode;

    mesh: Mesh;

    /** 変換後の三角形 winding が既定の CCW と逆か */
    front_face_reversed: boolean;

    positions: MeshAttributeArray;

    feature_ids?: MeshAttributeArray;

    triangle_indices?: MeshAttributeArray;

    /**
     * メッシュが使用する GPU バッファ (頂点属性とインデックス)
     *
     * バイト数の集計に使用する。
     */
    mesh_buffers: MeshBuffer[];

    texture?: Texture;

    gocs_matrix: Matrix;

    /** 頂点 (正規化した座標) から、タイルの箱の空間 (原点は箱の中心、軸は箱の 3 軸、m) への行列。頂点フックの `materialVertexMesh` と `materialVertex` が使う */
    tile_matrix: Matrix;

    /** タイルの箱の中心 (GOCS)。vertical_offset で動かす上方向を、ここで決める */
    box_center: Vector3;

    has_vertex_color: boolean;

    has_normals: boolean;

    /** worker から伝搬した glTF マテリアル props */
    material?: PrimitiveMaterialProps;

    /** feature 数 (feature style テクスチャの texel 数)。feature_id が無ければ undefined */
    feature_count?: number;

    /** feature_id → プロパティ解決 (feature style 評価用)。content 由来 */
    get_feature_properties?: ( feature_id: number ) => Record<string, unknown> | undefined;

    /** 所属 content への逆参照 (feature-state を content 単位で引くため) @internal */
    content?: Tiles3DNodeContent;

    /**
     * setStyle 時に生成される feature style テクスチャ (feature_id → 色)。
     * style 変更・アンロードで dispose して undefined に戻す。
     * @internal
     */
    style_texture?: Texture;

    /** style_texture に載せた texel (RGBA8)。CPU のピックが描画と同じ表示可否を読む @internal */
    style_texel_data?: Uint8ClampedArray;

    /** style_texture を生成したときの style 版番号 (再生成判定用) @internal */
    style_texture_version?: number;

    /**
     * style_texture に 0 < alpha < 255 の texel が 1 つ以上あるか。
     * 半透明合成を有効にするかの判定に使う。
     * @internal
     */
    style_has_translucent?: boolean;
}



/**
 * メッシュ属性の型付き配列ビューを取得
 *
 * 初回呼び出し時に component_type に応じたビューを生成し、attr_data にキャッシュする。
 *
 * @throws component_type が {@link Mesh.ComponentType} に無いとき
 */
export function createTypedArray( attr_data: Tiles3DNodeContent.MeshAttributeArray ): MeshAttributeTypedArray
{
    if ( attr_data.typed_array ) {
        return attr_data.typed_array;
    }

    const TypedArray = componentArrayType( attr_data.component_type );
    // byte_offset / length を渡さないと GLB チャンク先頭や後続データを誤読する
    const typed_array = new TypedArray( attr_data.buffer, attr_data.byte_offset ?? 0, attr_data.length );

    attr_data.typed_array = typed_array;

    return typed_array;
}



} // namespace Tiles3DNodeContent



export default Tiles3DNodeContent;
