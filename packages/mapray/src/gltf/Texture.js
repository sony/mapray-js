import { LogCode, MaprayError } from "../MaprayError";


/**
 * glTF の texture に対応
 * @memberof mapray.gltf
 * @private
 */
class Texture {

    /**
     * 初期化
     * @param {mapray.gltf.Context} ctx    読み込みコンテキスト
     * @param {object}              index  テクスチャ索引
     */
    constructor( ctx, index )
    {
        // specification/2.0/schema/texture.schema.json

        var jtexture = ctx.gjson.textures[index];

        this._sampler = ctx.findSampler( jtexture.sampler );

        // GPU 圧縮テクスチャとして直接転送できる KTX2 を最優先し、次にブラウザ対応の広い WebP、AVIF の順で選択する
        let source = jtexture.source;
        const skipped = [];  // サポート対象だが現在の実行環境ではデコードできない拡張
        for ( const name of [ "KHR_texture_basisu", "EXT_texture_webp", "EXT_texture_avif" ] ) {
            const ext = jtexture.extensions?.[name];
            if ( !ext || ext.source == undefined ) {
                continue;
            }
            if ( ctx.canUseTextureExtension( name ) ) {
                source = ext.source;
                // 拡張の画像が個々に壊れていることもあるので、core の画像を戻り先に残す
                if ( jtexture.source !== undefined && jtexture.source !== ext.source ) {
                    this._fallback_source = jtexture.source;
                    this._fallback_extension = name;
                }
                break;
            }
            // 対応表に無い拡張は Context が extensionsUsed でログにする
            if ( !ctx.isUnsupportedExtension( name ) ) {
                skipped.push( name );
            }
        }
        if ( source != undefined ) {
            this._source = ctx.findImage( source );
            for ( const name of skipped ) {
                ctx.log( LogCode.MISSING_CAPABILITY, `textures[${index}]: ${name} cannot be decoded in this environment; another image is used`, { feature: name, url: "#/textures/" + index } );
            }
        }
        else {
            // 必須拡張の画像をデコードできない場合のみエラーとする。任意拡張でフォールバック用の標準 source が無い (仕様違反) 場合はテクスチャなしで描画する
            const required = ctx.gjson.extensionsRequired || [];
            const name = Object.keys( jtexture.extensions || {} ).find( key => required.includes( key ) );
            if ( name !== undefined ) {
                throw new MaprayError( LogCode.UNSUPPORTED_EXTENSION, "glTF texture has no decodable image source: textures[" + index + "]", {
                    feature: name,
                } );
            }
            ctx.log( LogCode.MISSING_REFERENCE, `glTF textures[${index}] has no image that can be decoded; it is drawn without the image`, {
                feature: "texture image",
                url: "#/textures/" + index,
            } );
        }
    }


    /**
     * イメージを取得
     * @type {mapray.gltf.Image}
     * @readonly
     */
    get source() { return this._source; }


    /**
     * サンプラを取得
     * @type {mapray.gltf.Sampler}
     * @readonly
     */
    get sampler() { return this._sampler; }


    /**
     * 拡張 (KHR_texture_basisu・EXT_texture_webp・EXT_texture_avif) の画像が読めなかったときに使う core の画像の索引 (無ければ undefined)
     * @type {number|undefined}
     * @readonly
     */
    get fallback_source() { return this._fallback_source; }


    /**
     * {@link fallback_source} があるときに、source に選んだ拡張の名前
     * @type {string|undefined}
     * @readonly
     */
    get fallback_extension() { return this._fallback_extension; }


    /**
     * 画像を core の画像へ切り替える
     * @param {mapray.gltf.Context} ctx  読み込みコンテキスト
     */
    fallBackToCoreImage( ctx )
    {
        this._source = ctx.findImage( this._fallback_source );
        this._fallback_source = undefined;
        this._fallback_extension = undefined;
    }


    /**
     * 読めなかった画像を外し、テクスチャなしで描かせる
     */
    dropImage()
    {
        this._source = undefined;
        this._fallback_source = undefined;
        this._fallback_extension = undefined;
    }

}


export default Texture;
