import DracoModuleLoader from "./DracoModuleLoader";

class DracoDecoder
{
    constructor()
    {
        this._draco_module = undefined;
        this._draco_decoder = {};
        this._last_failure = null;
    }


    /**
     * 直前の {@link createGeometry} が undefined を返した理由
     *
     * `unsupported` は対応していない形式かどうか。`console_text` は、呼び出し側がログの出力先を持たないときに console.error へ出す文。
     * @type {?{ unsupported: boolean, message: string, console_text: (string|undefined) }}
     * @readonly
     */
    get last_failure() { return this._last_failure; }

    async init()
    {
        const loader = new DracoModuleLoader();
        this._draco_module = await loader.load();
        this._draco_decoder = new this._draco_module.Decoder();
    }

    /**
     * draco geometry を作成
     * @param {ArrayBuffer} buffer
     */
    createGeometry( buffer )
    {
        const draco = this._draco_module;
        const decoder = this._draco_decoder;

        const decode_buffer = new Int8Array( buffer );
        const geometryType = decoder.GetEncodedGeometryType( decode_buffer );

        let geometry = undefined;
        let status = undefined;
        let has_decode_error = false;
        if ( geometryType == draco.TRIANGULAR_MESH ) {
            geometry = new draco.Mesh();
            status = decoder.DecodeArrayToMesh(decode_buffer, decode_buffer.length, geometry);

            has_decode_error = !status.ok();
            draco.destroy( status );
        }
        else if ( geometryType == draco.POINT_CLOUD ) {
            this._last_failure = { unsupported: true, message: "Draco point clouds are not supported", console_text: undefined };
        }
        else {
            this._last_failure = { unsupported: false, message: "draco::GetEncodedGeometryType failed", console_text: "error: draco::GetEncodedGeometryType" };
            return undefined;
        }

        if ( has_decode_error ) {
            this._last_failure = { unsupported: false, message: "draco::DecodeArrayToMesh failed", console_text: "error: draco::DecodeArrayToMesh" };
            // 失敗時も Mesh を破棄しないと wasm ヒープがタイル毎に残る
            if ( geometry ) {
                draco.destroy( geometry );
            }
            return undefined;
        }

        return geometry;
    }


    /**
     * Decoder インスタンスを破棄する
     *
     * Context 破棄時などに呼び、wasm 側 Decoder の常駐を防ぐ。
     */
    dispose()
    {
        if ( this._draco_module && this._draco_decoder ) {
            this._draco_module.destroy( this._draco_decoder );
        }

        this._draco_decoder = undefined;
        this._draco_module = undefined;
    }


    /**
     * 頂点属性をデコード
     * @param {object} geometry
     * @param {number} attribute_id
     */
    decodeVertexAttribute( geometry, attribute_id )
    {
        const draco = this._draco_module;
        const decoder = this._draco_decoder;

        const attribute = decoder.GetAttributeByUniqueId( geometry, attribute_id );

        let data_type;
        let ArrayType;

        switch ( attribute.data_type() ) {
            case 1:  // DT_INT8
            case 11: // DT_BOOL
                data_type = draco.DT_INT8;
                ArrayType = Int8Array;
                break;
            case 2:  // DT_UINT8
                data_type = draco.DT_UINT8;
                ArrayType = Uint8Array;
                break;
            case 3:  // DT_INT16
                data_type = draco.DT_INT16;
                ArrayType = Int16Array;
                break;
            case 4:  // DT_UINT16
                data_type = draco.DT_UINT16;
                ArrayType = Uint16Array;
                break;
            case 5:  // DT_INT32
            case 7:  // DT_INT64
                data_type = draco.DT_INT32;
                ArrayType = Int32Array;
                break;
            case 6:  // DT_UINT32
            case 8:  // DT_UINT64
                data_type = draco.DT_UINT32;
                ArrayType = Uint32Array;
                break;
            case 9:  // DT_FLOAT32
            case 10: // DT_FLOAT64
                data_type = draco.DT_FLOAT32;
                ArrayType = Float32Array;
                break;
            default:
                throw new Error( `Draco attribute ${attribute_id} has an unsupported data type ${attribute.data_type()}` );
        }

        const num_values = geometry.num_points() * attribute.num_components();
        const byte_length = num_values * ArrayType.BYTES_PER_ELEMENT;

        const ptr = draco._malloc( byte_length );
        try {
            if ( !decoder.GetAttributeDataArrayForAllPoints( geometry, attribute, data_type, byte_length, ptr ) ) {
                throw new Error( `draco::GetAttributeDataArrayForAllPoints failed for attribute ${attribute_id}` );
            }
            // 取り出し中に wasm のメモリが伸びると HEAP のビューは作り直されるので、取り出しの後で参照する
            return new ArrayType( draco.HEAPU8.buffer, ptr, num_values ).slice().buffer;
        }
        finally {
            draco._free( ptr );
        }
    }

    /**
     * geometry の実点数 (展開結果。accessor.count とは食い違うことがある)
     * @param {object} geometry
     */
    numPoints( geometry )
    {
        return geometry.num_points();
    }

    /**
     * インデックスをデコード
     * @param {object} geometry
     * @param {number} primitive_mode
     */
    decodeIndices( geometry, primitive_mode )
    {
        const draco = this._draco_module;
        const decoder = this._draco_decoder;

        const triangle_strip_mode = 5;

        // インデックスは UInt32 で取得する。Int32 だと頂点数 ≥ 2^31 のメッシュ (Google 3D Tiles で出現) で
        // 負値になり頂点配列の範囲外アクセスになる。
        let indices;
        if ( primitive_mode == triangle_strip_mode ) {
            const index_buffer = new draco.DracoUInt32Array();
            decoder.GetTriangleStripsFromMesh( geometry, index_buffer );

            indices = new Uint32Array( index_buffer.size() );
            for ( let i = 0; i < index_buffer.size(); ++i ) {
                indices[i] = index_buffer.GetValue(i);
            }

            draco.destroy( index_buffer );
        }
        else {
            const num_indices = geometry.num_faces() * 3;
            const byte_length = num_indices * 4;

            const ptr = draco._malloc( byte_length );
            try {
                if ( !decoder.GetTrianglesUInt32Array( geometry, byte_length, ptr ) ) {
                    throw new Error( "draco::GetTrianglesUInt32Array failed" );
                }
                indices = new Uint32Array( draco.HEAPU8.buffer, ptr, num_indices ).slice();
            }
            finally {
                draco._free( ptr );
            }
        }

        return indices.buffer;
    }


    /**
     * dracoが作成したリソースを破棄する
     * @param {object} resource
     */
    destroyResource( resource )
    {
        this._draco_module.destroy( resource );
    }
}

export default DracoDecoder;
