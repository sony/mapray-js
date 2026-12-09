import Content from "../../gltf/Content";
import { encodeBc1 } from "./Bc1Encoder";
import { encodeEtc2 } from "./Etc2Encoder";
import type TextureCompression from "../../gpu/TextureCompression";
import type { CompressedTextureData } from "../../gpu/TextureCompression";
import { itrfToGocs } from "../../3dtiles/TileGeometry";
import { sliceIndexAccessor, widenIndexBuffer } from "../../3dtiles/sliceIndexAccessor";
import { extractPrimitiveMaterial, textureUvSet, type PrimitiveMaterialProps } from "../../3dtiles/primitiveMaterial";
import { packVertexAttribute } from "../../3dtiles/packVertexAttribute";
import { componentTypeByteSize } from "../../MeshComponentType";
// Mesh からは const enum の値しか使わない (worker バンドルに Mesh の GL 依存を入れないため)
import Mesh from "../../Mesh";
import GeoMath, { Matrix } from "../../GeoMath";
import Tool from "../../gltf/Tool";
import b3dm from "./B3dmLoader";
import { ModelData } from "../../ModelData";
import { featureIdAttributeName, resolveFeatureIdBinding } from "../../3dtiles/StructuralMetadata";
import { extractStructuralMetadata } from "./GltfStructuralMetadata";
import { MAX_IMAGE_DECODE_SIDE, isDangerousImageSize, peekImageSize, IMAGE_HEADER_PEEK_BYTES } from "./ImageDimensionLimit";
import { GLTF_EXTENSIONS_SUPPORTED, MAX_GLTF_ACCESSOR_COUNT } from "../../3dtiles/Tiles3DSupport";
import { LogCode, LogSource, MaprayError } from "../../MaprayError";


/** gltf/Context に渡す base_resource.loadSubResource の type 判定用 (gltf/Resource.Type とは無関係の worker 内だけの値) */
const _GLTF_BINARY_TYPE = "binary";
const _GLTF_IMAGE_TYPE = "image";


/** 警告を出す寸法の種類数の上限。寸法を変えて並べた glb で、警告が際限なく増えるのを防ぐ */
const MAX_WARNED_IMAGE_SIZES = 16;
const _warned_image_sizes = new Set<string>();

function _warnImageSizeOnce( width: number, height: number ): void
{
    const key = `${width}x${height}`;
    if ( _warned_image_sizes.has( key ) || _warned_image_sizes.size >= MAX_WARNED_IMAGE_SIZES ) {
        return;
    }
    _warned_image_sizes.add( key );
    // eslint-disable-next-line no-console
    console.warn( `mapray: embedded image ${width}x${height} exceeds the decode limit (${MAX_IMAGE_DECODE_SIDE}) and was dropped` );
}


/** buffer ごとの番号。ArrayBuffer は文字列の鍵にできないので振る */
function _binaryId( ctx: _BakeContext, binary: ArrayBuffer ): number
{
    let id = ctx.binary_ids.get( binary );
    if ( id === undefined ) {
        id = ctx.binary_ids.size;
        ctx.binary_ids.set( binary, id );
    }
    return id;
}


/**
 * glTF 側でデコードした ImageBitmap の、縮小前の寸法。
 * Context には ImageBitmap しか返せないので、_decodeSlotImage が texture_info を作るときにここから引く。
 */
const _gltf_image_source_sizes = new WeakMap<ImageBitmap, { width: number, height: number }>();


/** 外部画像と data: URI の画像を、埋め込み画像と同じ寸法の検査と縮小に通す */
async function _decodeGltfImage( blob: Blob, max_texture_size: number ): Promise<ImageBitmap>
{
    const decoded = await _decodeImage( blob, max_texture_size );
    _gltf_image_source_sizes.set( decoded.image, { width: decoded.source_width, height: decoded.source_height } );
    return decoded.image;
}


/**
 * gltf/Context の base_resource。fetch はメインスレッドが済ませており、ここは引くだけ。
 * 画像は _decodeSlotImage が扱える ImageBitmap で返す (寸法は _decodeImage と同じ上限で絞る)。
 */
function _createExternalResourceAdapter( resources: Record<string, ArrayBuffer>, max_texture_size: number )
{
    return {
        async loadSubResource( uri: string, options: { type?: string } ): Promise<ArrayBuffer | ImageBitmap> {
            const bytes = resources[uri];
            if ( !bytes ) {
                throw new Error( `external glTF resource was not prefetched: ${uri}` );
            }
            if ( options.type !== _GLTF_IMAGE_TYPE ) {
                return bytes;
            }
            return _decodeGltfImage( new Blob( [ bytes ] ), max_texture_size );
        },
    };
}


/**
 * gltf・glb・b3dm に共通の Tool.load のオプション。glb と b3dm の glb も外部 uri を持てる
 *
 * @param errors  読み込みを続けられた問題を積む (応答の gltf_errors としてメインスレッドへ返す)
 */
function _gltfLoadOptions( resources: Record<string, ArrayBuffer>, max_texture_size: number, errors: MaprayError.Plain[] ): Record<string, unknown>
{
    // 同じ問題が primitive や accessor の数だけ積まれる。メイン側は 1 件ずつ MaprayError にするので、同じ code・feature・message のものは送る前に 1 件にする
    const seen = new Set<string>();
    return {
        log: ( error: MaprayError ) => {
            const key = JSON.stringify( [ error.code, error.feature, error.message ] );
            if ( !seen.has( key ) ) {
                seen.add( key );
                errors.push( { code: error.code, level: error.level, feature: error.feature, url: error.url, message: error.message } );
            }
        },
        supported_extensions: GLTF_EXTENSIONS_SUPPORTED,
        max_accessor_count: MAX_GLTF_ACCESSOR_COUNT,
        base_resource: _createExternalResourceAdapter( resources, max_texture_size ),
        binary_type: _GLTF_BINARY_TYPE,
        image_type: _GLTF_IMAGE_TYPE,
        decode_data_image: ( blob: Blob ) => _decodeGltfImage( blob, max_texture_size ),
    };
}


// Promise 連鎖の外で起きた失敗にもエラー応答を返し、スロットを漏らさない。
self.addEventListener( "unhandledrejection", ( event ) => {
    // eslint-disable-next-line
    _postError( ( event as PromiseRejectionEvent ).reason );
} );
self.addEventListener( "error", ( event ) => {
    // 既定だと worker.onerror とエラー応答が二重にスロットを解放し、後続応答の帰属がずれる。
    event.preventDefault();
    // eslint-disable-next-line
    _postError( ( event as ErrorEvent ).message ?? "unknown worker error" );
} );


self.addEventListener( "message", ( event ) => {
    // 同期例外も返信する。返さないとスロットが LOADING のまま漏れる。
    try {
        _handleMessage( event );
    }
    catch ( error ) {
        _postError( error );
    }
}, false );


function _handleMessage( event: MessageEvent ): void
{
    /* eslint-disable */
    const msg_data = event.data;

    const mesh_type = msg_data.mesh_type;

    // 1 辺の上限。0 はアプリ側の上限なしで、MAX_IMAGE_DECODE_SIDE だけが効く
    const max_texture_size: number = msg_data.max_texture_size ?? 0;
    // メインが GPU の対応と設定から決める。null 以外ならアルファの無い画像をその形式に圧縮して返す
    const compress_format: TextureCompression | null = msg_data.compress_format ?? null;

    // _createMessage の失敗も呼び出し側の 1 つの catch へ流す
    const reply = ( model_data: ModelData, extra: object, transferable?: ArrayBuffer ) =>
        _createMessage( model_data, msg_data.box_center, msg_data.box_size, msg_data.transform, max_texture_size, compress_format ).then( ( result ) => {
            if ( transferable ) {
                result.transferable_objects.add( transferable );
            }
            // @ts-ignore: postMessage の transfer 引数 (Transferable[]) に unknown[] を渡す
            self.postMessage( { model_data: result.msg, texture_info: result.texture_info, ...extra }, result.transferable_objects );
        } );

    const gltf_errors: MaprayError.Plain[] = [];
    const load_options = _gltfLoadOptions( msg_data.external_resources ?? {}, max_texture_size, gltf_errors );

    if ( mesh_type === "gltf" || mesh_type === "glb" ) {
        let buffer = msg_data.buffer;
        if ( mesh_type === "gltf" ) {
            const decoder = new TextDecoder();
            buffer = JSON.parse( decoder.decode( buffer ) );
        }

        Tool.load( buffer, load_options ).then( async ( content: Content ) => {
            const model_data = content.convertModelData();
            const binding = resolveFeatureIdBinding( content.gjson );
            const structural = await extractStructuralMetadata( content, binding.property_table_index );
            return reply( model_data, {
                copyright: model_data.data_info.copyright, structural_metadata: structural, unsupported_features: binding.unsupported, gltf_errors,
            } );
        } )
        .catch( ( error ) => {
            _postError( error, gltf_errors );
        } );
    }
    else if ( msg_data.mesh_type === "b3dm" ) {
        b3dm.load( msg_data.buffer, load_options ).then( ( file_info: b3dm.FileInfo | undefined ) => {
            if ( !file_info?.model_data ) {
                throw new Error( "b3dm has no model data" );
            }
            // Batch Table binary は b3dm 専用の ArrayBuffer (他で参照しない) なのでコピーせず転送する
            return reply( file_info.model_data, {
                copyright: file_info.model_data.data_info.copyright,
                properties: { json: file_info.batch_table_json, binary: file_info.batch_table_binary, batch_length: file_info.batch_length },
                structural_metadata: file_info.structural_metadata,
                unsupported_features: file_info.unsupported_features,
                gltf_errors,
            }, file_info.batch_table_binary );
        } )
        .catch( ( error ) => {
            _postError( error, gltf_errors, LogSource.TILES_3D );
        } );
    }
    /* eslint-enable */
}


/**
 * 失敗をメインへ返す。返さないとワーカスロットが LOADING のまま漏れる。理由コードの無い失敗は壊れたデータとみなす。
 *
 * @param gltf_errors  失敗の前に積んだ、読み込みを続けられた問題
 */
function _postError( error: unknown, gltf_errors?: MaprayError.Plain[], source: LogSource = LogSource.GLTF )
{
    const plain = MaprayError.toPlain( error, LogCode.PARSE_ERROR );
    self.postMessage( { error: { ...plain, source: plain.source ?? source }, gltf_errors } );
}


/** 宣言寸法を先に見て、危険なら実寸でデコードせず捨てる */
async function _decodeImage( blob: Blob, max_texture_size: number ): Promise<_DecodedImage>
{
    const effective_cap = ( max_texture_size > 0 ) ? Math.min( max_texture_size, MAX_IMAGE_DECODE_SIDE ) : MAX_IMAGE_DECODE_SIDE;

    const header = new Uint8Array( await blob.slice( 0, IMAGE_HEADER_PEEK_BYTES ).arrayBuffer() );
    let declared = peekImageSize( header, blob.size <= header.length );
    if ( !declared && blob.size > header.length ) {
        // 寸法が先頭より後ろにある (JPEG の大きな EXIF/ICC、AVIF など)。全体を読んでも、増えるのは圧縮されたバイト列の写し 1 つで、デコード後の大きさにはならない
        declared = peekImageSize( new Uint8Array( await blob.arrayBuffer() ), true );
    }

    if ( declared ) {
        if ( isDangerousImageSize( declared.width, declared.height ) ) {
            _warnImageSizeOnce( declared.width, declared.height );
            return { image: await _blankImageBitmap(), source_width: declared.width, source_height: declared.height };
        }

        // 縦横比が実物と違う寸法で縮小すると絵が歪むので、デコードしてから実寸で縮小する
        if ( !declared.upper_bound && Math.max( declared.width, declared.height ) > effective_cap ) {
            const scale = effective_cap / Math.max( declared.width, declared.height );
            const w = Math.max( 1, Math.round( declared.width  * scale ) );
            const h = Math.max( 1, Math.round( declared.height * scale ) );
            try {
                // 既定の premultiply は texImage2D では戻らず、乗算済みの値がそのままテクスチャに載る
                const image = await createImageBitmap( blob, { premultiplyAlpha: "none",
                                                                resizeWidth: w, resizeHeight: h, resizeQuality: "high" } );
                return { image, source_width: declared.width, source_height: declared.height };
            }
            catch ( _error ) {
                // resize 付き createImageBitmap に未対応な環境では、下の通常デコードへ fall back する
            }
        }
    }

    const image = await createImageBitmap( blob, { premultiplyAlpha: "none" } );
    if ( isDangerousImageSize( image.width, image.height ) ) {
        const width = image.width, height = image.height;
        image.close();
        _warnImageSizeOnce( width, height );
        return { image: await _blankImageBitmap(), source_width: width, source_height: height };
    }

    return _fitImage( image, max_texture_size, true );
}


/** 寸法上限を超えて捨てた画像の代わりに使う 1x1 透明画像 */
async function _blankImageBitmap(): Promise<ImageBitmap>
{
    return createImageBitmap( new ImageData( 1, 1 ) );
}


/**
 * `max_texture_size` (0 は無制限) を超える辺があれば、縦横比を保って縮小する。
 * `close_source` が真なら縮小後に元の ImageBitmap を破棄する。glTF 側でデコードした画像には偽を渡す。
 */
async function _fitImage( image: ImageBitmap, max_texture_size: number, close_source: boolean ): Promise<_DecodedImage>
{
    const source_width = image.width;
    const source_height = image.height;

    const longer = Math.max( source_width, source_height );
    if ( max_texture_size <= 0 || longer <= max_texture_size ) {
        return { image, source_width, source_height };
    }

    const scale = max_texture_size / longer;
    const w = Math.max( 1, Math.round( source_width  * scale ) );
    const h = Math.max( 1, Math.round( source_height * scale ) );
    try {
        // premultiplyAlpha 既定だと非乗算の入力を二重に乗算するため、ここでも抑止する
        const resized = await createImageBitmap( image, { resizeWidth: w, resizeHeight: h, resizeQuality: "high",
                                                          premultiplyAlpha: "none" } );
        if ( close_source ) {
            image.close();
        }
        return { image: resized, source_width, source_height };
    }
    catch ( error ) {
        // resize 付き createImageBitmap に未対応な環境では原寸のまま使う
        return { image, source_width, source_height };
    }
}


/** デコード結果。`source_*` は縮小前 (データに入っていた) の寸法 */
interface _DecodedImage {
    image: ImageBitmap;
    source_width: number;
    source_height: number;
    /** GPU 圧縮の結果。undefined は未試行、null はアルファがあって圧縮しなかった */
    compressed?: CompressedTextureData | null;

    /** アルファを無視した GPU 圧縮の結果。同じ画像を OPAQUE と BLEND のマテリアルが共有しうるので別に持つ */
    compressed_ignoring_alpha?: CompressedTextureData | null;
}


async function _createMessage( model_data: ModelData, box_center: number[], box_size: number[], transform: Matrix, max_texture_size: number, compress_format: TextureCompression | null )
{
    const ctx: _BakeContext = {
        box_center, box_size, max_texture_size, compress_format,
        image_cache: new Map(),
        binary_ids: new Map(),
        texture_info: [],
        result_msg: [],
        transferable_objects: new Set(),
    };

    const yup_to_zup = GeoMath.createMatrix();
    yup_to_zup[0] = 1;
    yup_to_zup[6] = 1;
    yup_to_zup[9] = -1;
    yup_to_zup[15] = 1;

    const tile_transform = GeoMath.copyMatrix( transform, GeoMath.createMatrix() );

    // RTC_CENTER はコンテンツ内の ECEF オフセットなので、tile transform (回転を含む) 経由で適用する
    const ext = model_data.extensions;
    // @ts-ignore: glTF の extensions は生 JSON
    if ( ext.CESIUM_RTC ) {
        // @ts-ignore: 同上
        // eslint-disable-next-line
        const center: number[] = ext.CESIUM_RTC.center;
        const rtc_mat = GeoMath.setIdentity( GeoMath.createMatrix() );
        rtc_mat[12] = center[0];
        rtc_mat[13] = center[1];
        rtc_mat[14] = center[2];
        GeoMath.mul_AA( tile_transform, rtc_mat, tile_transform );
    }

    const root_transform = GeoMath.mul_AA( tile_transform, yup_to_zup, GeoMath.createMatrix() );

    for ( const scene_node of _drawnScene( model_data )?.root_nodes ?? [] ) {
        await _walkNode( scene_node, root_transform, ctx );
    }

    return { msg: ctx.result_msg, transferable_objects: ctx.transferable_objects, texture_info: ctx.texture_info };
}


/**
 * 描くシーン。glTF の `scene` が指すもの、未定義なら `scenes[0]`。シーンが無ければ undefined。
 */
function _drawnScene( model_data: ModelData ): ModelData.Scene | undefined
{
    const index = model_data.default_scene_index;
    if ( index < 0 ) {
        return model_data.scenes[0];
    }
    const scene = model_data.scenes[index];
    if ( !scene ) {
        throw new Error( `glTF scene ${index} is out of range (${model_data.scenes.length} scenes)` );
    }
    return scene;
}


/** 1 つのモデルを焼き込む間に共有する入力と出力 */
interface _BakeContext {
    box_center: number[];
    box_size: number[];
    max_texture_size: number;
    compress_format: TextureCompression | null;

    /** primitive 間で画像を共有する。埋め込み画像は material ごとに別オブジェクトになるので、buffer と offset・length を鍵にする */
    image_cache: Map<string | object, _DecodedImage>;

    /** 埋め込み画像の鍵に使う、buffer ごとの番号 ({@link _binaryId}) */
    binary_ids: Map<ArrayBuffer, number>;

    /** データに入っていたテクスチャの寸法。呼び出し側が実データの解像度を知るために返す */
    texture_info: { source_width: number, source_height: number, width: number, height: number }[];

    result_msg: object[];
    transferable_objects: Set<unknown>;
}


/**
 * 親の変換行列を適用しながら、ノード配下のメッシュを再帰的に焼き込む。
 */
async function _walkNode( node: ModelData.Node, parent_mat: Matrix, ctx: _BakeContext )
{
    const world_mat = node.transform
        ? GeoMath.mul_AA( parent_mat, node.transform, GeoMath.createMatrix() )
        : GeoMath.copyMatrix( parent_mat, GeoMath.createMatrix() );

    for ( const mesh of node.meshes ) {
        for ( const primitive of mesh.primitives ) {
            const draw_mode: string = primitive.draw_mode;

            const material_props = extractPrimitiveMaterial( primitive.material );
            const vertices = _createVertices( primitive, world_mat, _needsTexcoord1( primitive.material, material_props ), ctx );

            let indices = undefined;
            const prim_indices = primitive.indices;
            if ( prim_indices ) {
                // BIN チャンク全体 (埋め込み JPEG 含む) を転送・GPU 化しない
                const { buffer, component_type } = widenIndexBuffer( sliceIndexAccessor(
                    prim_indices.binary,
                    prim_indices.byte_offset,
                    primitive.num_indices,
                    prim_indices.component_type
                ), prim_indices.component_type );
                indices = {
                    buffer,
                    byte_offset: 0,
                    num_indices: primitive.num_indices,
                    component_type,
                };

                ctx.transferable_objects.add( indices.buffer );
            }

            /* eslint-disable */

            const material = primitive.material;
            // 圧縮するのは色のテクスチャだけ。PBR のマップはチャンネルの意味が独立していて
            // (metallic/roughness/AO/法線)、BC1 の色空間近似が値を崩す
            const opaque = material?.alpha_mode === undefined || material.alpha_mode === "OPAQUE";
            const image                    = await _decodeSlotImage( material?.base_color_texture,         ctx.compress_format, opaque, ctx );
            const metallic_roughness_image = await _decodeSlotImage( material?.metallic_roughness_texture, null, false, ctx );
            const normal_image             = await _decodeSlotImage( material?.normal_texture,             null, false, ctx );
            const occlusion_image          = await _decodeSlotImage( material?.occlusion_texture,          null, false, ctx );
            // glTF の自己発光は RGB だけを使う
            const emissive_image           = await _decodeSlotImage( material?.emissive_texture,           ctx.compress_format, true, ctx );

            /* eslint-enable */

            ctx.result_msg.push( {
                draw_mode: draw_mode,
                vertices: vertices,
                indices: indices,
                num_vertices: primitive.num_vertices,
                front_face_reversed: _linearDeterminant( world_mat ) < 0,
                image: image,
                metallic_roughness_image: metallic_roughness_image,
                normal_image: normal_image,
                occlusion_image: occlusion_image,
                emissive_image: emissive_image,
                // テクスチャ以外のマテリアル情報 (係数・alphaMode・sampler・UV 変換)
                material: material_props,
            } );
        }
    }

    if ( node.children ) {
        for ( const child of node.children ) {
            await _walkNode( child, world_mat, ctx );
        }
    }
}


/**
 * ModelData のテクスチャ記述子 1 個をデコードして転送対象に加える。
 * 参照が無ければ何もしない (undefined を返す)。
 *
 * デコード結果は `image_cache` を通じて primitive 間・スロット間で共有する。
 * 同じ画像を baseColor と occlusion が参照する glTF は珍しくない。
 */
async function _decodeSlotImage(
    // eslint-disable-next-line
    model_texture: any,
    compress_format: TextureCompression | null,
    ignore_alpha: boolean,
    ctx: _BakeContext
): Promise<ImageBitmap | CompressedTextureData | undefined>
{
    /* eslint-disable */
    if ( !model_texture || !model_texture.source ) {
        return undefined;
    }

    const img_src = model_texture.source;
    // 同じ buffer 内の同じ範囲だけを共有する (別の buffer で offset・長さ・MIME が揃っても別の画像)
    const key = img_src.binary
        ? `${_binaryId( ctx, img_src.binary )}:${img_src.byte_offset}:${img_src.byte_length}:${img_src.mime_type}`
        : img_src;

    let decoded = ctx.image_cache.get( key );
    if ( !decoded ) {
        if ( img_src.binary ) {
            const img_buffer = img_src.binary.slice( img_src.byte_offset, img_src.byte_offset + img_src.byte_length );
            const blob = new Blob( [img_buffer], { type: img_src.mime_type } );
            decoded = await _decodeImage( blob, ctx.max_texture_size );
        }
        else {
            // glTF 側でデコード済みの ImageBitmap。所有者が他にいるので破棄しない。
            decoded = await _fitImage( img_src, ctx.max_texture_size, false );
            // _decodeGltfImage で縮小済みなら、ここで見える寸法は縮小後なので元の寸法に戻す
            const source_size = _gltf_image_source_sizes.get( img_src );
            if ( source_size ) {
                decoded.source_width = source_size.width;
                decoded.source_height = source_size.height;
            }
        }
        ctx.image_cache.set( key, decoded );
        ctx.texture_info.push( { source_width: decoded.source_width, source_height: decoded.source_height,
                             width: decoded.image.width, height: decoded.image.height } );
    }

    if ( compress_format ) {
        // 同じ画像を複数のスロットが共有していても、アルファの扱いごとに圧縮は 1 回
        const slot = ignore_alpha ? "compressed_ignoring_alpha" : "compressed";
        if ( decoded[slot] === undefined ) {
            decoded[slot] = compress_format === "bc" ? await encodeBc1( decoded.image, ignore_alpha ) : await encodeEtc2( decoded.image, ignore_alpha );
        }
        const compressed = decoded[slot];
        if ( compressed ) {
            // Set なので同一画像を複数 primitive で共有しても転送は 1 回
            ctx.transferable_objects.add( compressed.data );
            return compressed;
        }
    }

    ctx.transferable_objects.add( decoded.image );

    return decoded.image;
    /* eslint-enable */
}


/** 3D Tiles のシェーダが引くテクスチャ */
const _TEXTURE_SLOTS = [ "base_color_texture", "metallic_roughness_texture", "normal_texture", "occlusion_texture", "emissive_texture" ] as const;


/** 画像のあるテクスチャのどれかが TEXCOORD_1 を引くか。引かない primitive には TEXCOORD_1 を運ばない (メモリ) */
function _needsTexcoord1( model_material: ModelData.Primitive["material"], props: PrimitiveMaterialProps ): boolean
{
    return _TEXTURE_SLOTS.some( slot => !!model_material?.[slot]?.source && textureUvSet( props[slot] ) === 1 );
}


function _createVertices( primitive: ModelData.Primitive, world_matrix: Matrix, needs_texcoord1: boolean, ctx: _BakeContext )
{
    const { box_center, box_size, transferable_objects } = ctx;
    /* eslint-disable */
    // @ts-ignore: gltf の Primitive (JS) の attributes は型を持たない
    const pos_attribute = primitive.attributes["POSITION"];
    // インターリーブ (byteStride > 要素サイズ) でも POSITION だけを密に取り出す
    const pos_array = _readFloatAttributePacked( pos_attribute, 3 );

    for ( let i = 0; i < pos_array.length; i += 3 ) {
        let pos = GeoMath.createVector3( [pos_array[i], pos_array[i + 1], pos_array[i + 2]] );
        GeoMath.transformPosition_A( world_matrix, pos, pos );
        pos = itrfToGocs( pos );

        for ( let j = 0; j < 3; ++j ) {
            pos_array[i + j] = ( pos[j] - box_center[j] ) / box_size[j];
        }
    }

    const positions = {
        buffer: pos_array.buffer
    };

    transferable_objects.add( positions.buffer );

    let normals = undefined;
    // @ts-ignore: 同上
    const normal_attribute = primitive.attributes["NORMAL"];
    if ( normal_attribute ) {
        const normal_array = _readFloatAttributePacked( normal_attribute, 3 );

        const matrix = _normalMatrix( world_matrix );

        for ( let i = 0; i < normal_array.length; i += 3 ) {
            const normal = GeoMath.createVector3( [normal_array[i], normal_array[i + 1], normal_array[i + 2]] );
            GeoMath.transformDirection_A( matrix, normal, normal );
            GeoMath.normalize3( normal, normal );

            for ( let j = 0; j < 3; ++j ) {
                normal_array[i + j] = normal[j];
            }
        }

        normals = {
            buffer: normal_array.buffer,
            num_components: 3,
            byte_stride: 12,
            byte_offset: 0,
            component_type: Mesh.ComponentType.FLOAT,
        };

        transferable_objects.add( normals.buffer );
    }

    let vertex_colors = undefined;
    // @ts-ignore: 同上
    const vc_attribute = primitive.attributes["COLOR_0"];
    if ( vc_attribute ) {
        // 色もインターリーブされ得るため密バッファへ。normalized を落とすと白飛びする
        vertex_colors = packVertexAttribute( vc_attribute );
        transferable_objects.add( vertex_colors.buffer );
    }

    let texcoords = undefined;
    // @ts-ignore: 同上
    const tc_attribute = primitive.attributes["TEXCOORD_0"];
    if ( tc_attribute ) {
        texcoords = packVertexAttribute( tc_attribute );
        transferable_objects.add( texcoords.buffer );
    }

    let texcoords1 = undefined;
    // @ts-ignore: 同上
    const tc1_attribute = needs_texcoord1 ? primitive.attributes["TEXCOORD_1"] : undefined;
    if ( tc1_attribute ) {
        texcoords1 = packVertexAttribute( tc1_attribute );
        transferable_objects.add( texcoords1.buffer );
    }

    let feature_ids = undefined;
    // feature ID は b3dm の Batch ID、次に EXT_mesh_features の属性 (_FEATURE_ID_0 等) の順に選ぶ。
    // propertyTable の対応付けが選んだ属性を前提にするので、規則は resolveFeatureIdBinding と共有する。
    const feature_id_name = featureIdAttributeName( Object.keys( primitive.attributes ) );
    // @ts-ignore: 同上
    const feature_id_attribute = feature_id_name ? primitive.attributes[feature_id_name] : undefined;
    if ( feature_id_attribute ) {
        // メインスレッド側は stride 無しの密バッファを前提に slice するためここで詰める
        feature_ids = packVertexAttribute( feature_id_attribute );
        transferable_objects.add( feature_ids.buffer );
    }

    /* eslint-enable */

    return {
        positions,
        normals,
        vertex_colors,
        texcoords,
        texcoords1,
        feature_ids
    };
}


/**
 * 法線の変換行列 (`world_matrix` 左上 3x3 の逆転置) を返す。長さは揃えないので、変換後に正規化する。
 * 余因子行列 = det × 逆転置なので、det の符号だけを掛ける (det が 0 に近い退化した変換でも割らずに済む)。
 */
function _normalMatrix( world_matrix: Matrix ): Matrix
{
    const m = world_matrix;
    const c0 = [ m[0], m[1], m[2] ];
    const c1 = [ m[4], m[5], m[6] ];
    const c2 = [ m[8], m[9], m[10] ];
    const cross = ( a: number[], b: number[] ) => [ a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0] ];

    const k0 = cross( c1, c2 );
    const k1 = cross( c2, c0 );
    const k2 = cross( c0, c1 );
    const sign = ( c0[0] * k0[0] + c0[1] * k0[1] + c0[2] * k0[2] ) < 0 ? -1 : 1;

    const out = GeoMath.setIdentity( GeoMath.createMatrix() );
    for ( let i = 0; i < 3; ++i ) {
        out[i]     = sign * k0[i];
        out[4 + i] = sign * k1[i];
        out[8 + i] = sign * k2[i];
    }
    return out;
}


/** 変換行列の左上 3x3 の行列式 */
function _linearDeterminant( matrix: Matrix ): number
{
    const c0 = [ matrix[0], matrix[1], matrix[2] ];
    const c1 = [ matrix[4], matrix[5], matrix[6] ];
    const c2 = [ matrix[8], matrix[9], matrix[10] ];
    return c0[0] * ( c1[1] * c2[2] - c1[2] * c2[1] )
        + c0[1] * ( c1[2] * c2[0] - c1[0] * c2[2] )
        + c0[2] * ( c1[0] * c2[1] - c1[1] * c2[0] );
}


/**
 * 頂点属性を stride を尊重して密な Float32Array に読み出す。
 * インターリーブされた glb (POSITION / NORMAL / _FEATURE_ID が 1 つの bufferView を共有) 向け。
 * KHR_mesh_quantization の BYTE/SHORT も componentType に応じて復元する。
 */
function _readFloatAttributePacked( attribute: { element_count: number, normalized?: boolean, buffer: {
    binary: ArrayBuffer,
    byte_offset: number,
    byte_stride: number,
    num_components: number,
    component_type: string,
} }, expected_components: number ): Float32Array
{
    const buf = attribute.buffer;
    const count = attribute.element_count;
    const comps = buf.num_components;
    if ( comps !== expected_components ) {
        throw new Error( `unexpected attribute components: ${comps} (expected ${expected_components})` );
    }

    const component_type = buf.component_type;
    const normalized = attribute.normalized ?? false;
    const comp_bytes = componentTypeByteSize( component_type );

    const out = new Float32Array( count * comps );
    const view = new DataView( buf.binary );
    const stride = buf.byte_stride;
    const base = buf.byte_offset;

    for ( let i = 0; i < count; ++i ) {
        const src = base + i * stride;
        const dst = i * comps;
        for ( let c = 0; c < comps; ++c ) {
            out[dst + c] = _readNormalizedComponent( view, src + c * comp_bytes, component_type, normalized );
        }
    }

    return out;
}


/**
 * glTF accessor 1 要素を float へ変換する (normalized は vertexAttribPointer と同じ式)。
 */
function _readNormalizedComponent( view: DataView, byte_offset: number, component_type: string, normalized: boolean ): number
{
    switch ( component_type ) {
        case Mesh.ComponentType.FLOAT:
            return view.getFloat32( byte_offset, true );
        case Mesh.ComponentType.BYTE: {
            const v = view.getInt8( byte_offset );
            return normalized ? Math.max( v / 127, -1 ) : v;
        }
        case Mesh.ComponentType.UNSIGNED_BYTE: {
            const v = view.getUint8( byte_offset );
            return normalized ? v / 255 : v;
        }
        case Mesh.ComponentType.SHORT: {
            const v = view.getInt16( byte_offset, true );
            return normalized ? Math.max( v / 32767, -1 ) : v;
        }
        case Mesh.ComponentType.UNSIGNED_SHORT: {
            const v = view.getUint16( byte_offset, true );
            return normalized ? v / 65535 : v;
        }
        default:
            throw new Error( `unsupported component type for POSITION/NORMAL: ${component_type}` );
    }
}
