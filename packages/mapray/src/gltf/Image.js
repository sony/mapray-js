import BufferView from "./BufferView";


// bufferView 参照時は仕様上 mimeType が必須だが、省略された実データが存在するためマジックバイトから推定する
const IMAGE_SIGNATURES = [
    { mime_type: "image/png",  offset: 0, signature: [0x89, 0x50, 0x4E, 0x47] },
    { mime_type: "image/jpeg", offset: 0, signature: [0xFF, 0xD8, 0xFF] },
    { mime_type: "image/webp", offset: 8, signature: [0x57, 0x45, 0x42, 0x50] },
    { mime_type: "image/avif", offset: 4, signature: [0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69] },
    { mime_type: "image/ktx2", offset: 0, signature: [0xAB, 0x4B, 0x54, 0x58, 0x20, 0x32, 0x30, 0xBB, 0x0D, 0x0A, 0x1A, 0x0A] },
];


/**
 * glTF の image に対応
 * @memberof mapray.gltf
 * @private
 */
class Image {

    /**
     * 初期化
     * @param {mapray.gltf.Context} ctx    読み込みコンテキスト
     * @param {number}              index  images 索引
     */
    constructor( ctx, index )
    {
        this._index = index;

        // glTF の image オブジェクト (specification/2.0/schema/image.schema.json)
        var jimage = ctx.gjson.images[index];

        // mimeType は "image/jpeg" または "image/png" で bufferView のときは必須
        // uri のときは任意であるが mimeType が指定されているとき、タイプは mimeType と解釈する
        this._mimeType = jimage.mimeType;

        this._image    = null;

        if ( jimage.uri !== undefined ) {
            ctx.onStartLoadImage();
            ctx.loadImage( jimage.uri, this._mimeType )
            .then( image => {
                    this._image = image;
                    ctx.onFinishLoadImage();
            } )
            .catch( error => {
                    ctx.onFinishLoadImage( error, this );
            } );
        }
        else if ( jimage.bufferView !== undefined ) {
            this._bufferView = new BufferView( ctx, jimage.bufferView );

            if ( ctx.decode_buffer_view_image ) {
                ctx.onStartLoadImage();
                this._decodeBufferViewImage( ctx )
                .then( image => {
                        this._image = image;
                        ctx.onFinishLoadImage();
                } )
                .catch( error => {
                        ctx.onFinishLoadImage( error, this );
                } );
            }
        }
    }


    /**
     * bufferView の画像データをデコード
     *
     * @param  {mapray.gltf.Context} ctx  読み込みコンテキスト
     * @return {Promise}  デコード Promise (ImageBitmap)
     * @private
     */
    async _decodeBufferViewImage( ctx )
    {
        const bufferView = this._bufferView;

        // 外部バッファを指すときはバイナリの到着を待つ (glb では即座に解決する)
        await bufferView.buffer.binaryPromise;

        const binary = bufferView.buffer.binary;
        if ( !binary ) {
            throw new Error( "glTF image buffer is not available: images[" + this._index + "]" );
        }

        const bytes = new Uint8Array( binary, bufferView.byteOffset, bufferView.byteLength );

        const mime_type = this._mimeType || Image._detectMimeType( bytes );
        if ( mime_type === undefined ) {
            throw new Error( "glTF image mimeType is missing and unrecognizable: images[" + this._index + "]" );
        }

        return ctx.decodeImage( bytes, mime_type );
    }


    /**
     * 画像データのマジックバイトから mimeType を推定
     *
     * @param  {Uint8Array} bytes  画像データ
     * @return {string|undefined}  推定した mimeType (判定できないとき undefined)
     * @private
     */
    static _detectMimeType( bytes )
    {
        for ( const { mime_type, offset, signature } of IMAGE_SIGNATURES ) {
            if ( signature.every( ( byte, i ) => bytes[offset + i] === byte ) ) {
                return mime_type;
            }
        }

        return undefined;
    }


    /**
     * 対応する glTF オブジェクトでの索引を取得
     * @type {number}
     * @readonly
     */
    get index() { return this._index; }


    /**
     * 画像データ (KTX2 の場合はトランスコード済みの圧縮テクスチャデータまたはピクセルデータ)
     * @type {ImageBitmap|HTMLImageElement|mapray.Texture.CompressedData|mapray.Texture.PixelData}
     * @readonly
     */
    get image() { return this._image; }


    /**
     * mimeタイプ
     * @type {string}
     * @readonly
     */
    get mimeType() { return this._mimeType; }


    /**
     * バッファビュー
     * @type {mapray.gltf.BufferView}
     * @readonly
     */
    get bufferView() { return this._bufferView; }
}


export default Image;
