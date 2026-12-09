import Texture from "./Texture";
import { LogCode } from "../MaprayError";


/**
 * glTF の textureInfo に対応
 * @memberof mapray.gltf
 * @private
 */
class TextureInfo {

    /**
     * 初期化
     * @param {object}              jtexinfo  テクスチャ情報
     * @param {mapray.gltf.Context} ctx       読み込みコンテキスト
     */
    constructor( jtexinfo, ctx )
    {
        // specification/2.0/schema/textureInfo.schema.json

        this._texture  = new Texture( ctx, jtexinfo.index );
        this._texCoord = (jtexinfo.texCoord !== undefined) ? jtexinfo.texCoord : 0;

        // KHR_texture_transform: テクスチャごとの UV の変換
        this._uvOffset   = [0.0, 0.0];
        this._uvRotation = 0.0;
        this._uvScale    = [1.0, 1.0];
        this._hasUvTransform = false;
        const tt = jtexinfo.extensions && jtexinfo.extensions.KHR_texture_transform;
        if ( tt ) {
            this._hasUvTransform = true;
            // 値が仕様の形式・値域を満たさない場合は、該当プロパティを既定値のままにして warning を出力する
            const invalid = key => {
                const feature = "KHR_texture_transform " + key;
                ctx.log( LogCode.INVALID_VALUE, `${feature} of a textureInfo for textures[${jtexinfo.index}] is invalid (${JSON.stringify( tt[key] )}); the default is used`, { feature } );
            };
            const isVec2 = v => Array.isArray( v ) && v.length === 2 && v.every( e => typeof e === "number" );
            if ( isVec2( tt.offset ) ) {
                this._uvOffset = tt.offset.slice();
            }
            else if ( tt.offset !== undefined ) {
                invalid( "offset" );
            }
            if ( typeof tt.rotation === "number" ) {
                this._uvRotation = tt.rotation;
            }
            else if ( tt.rotation !== undefined ) {
                invalid( "rotation" );
            }
            if ( isVec2( tt.scale ) ) {
                this._uvScale = tt.scale.slice();
            }
            else if ( tt.scale !== undefined ) {
                invalid( "scale" );
            }
            // 拡張の texCoord は textureInfo の texCoord に優先する
            if ( Number.isInteger( tt.texCoord ) && tt.texCoord >= 0 ) {
                this._texCoord = tt.texCoord;
            }
            else if ( tt.texCoord !== undefined ) {
                invalid( "texCoord" );
            }
        }
    }


    /** KHR_texture_transform.offset (default [0,0]) */
    get uvOffset() { return this._uvOffset; }
    /** KHR_texture_transform.rotation (default 0, radians) */
    get uvRotation() { return this._uvRotation; }
    /** KHR_texture_transform.scale (default [1,1]) */
    get uvScale() { return this._uvScale; }
    /** transform 拡張が指定されているか */
    get hasUvTransform() { return this._hasUvTransform; }


    /**
     * 参照するテクスチャを取得
     * @type {mapray.gltf.Texture}
     */
    get texture() { return this._texture; }


    /**
     * 参照するテクスチャを設定
     * @type {mapray.gltf.Texture}
     */
    set texture( value ) { this._texture = value; }


    /**
     * テクスチャ座標のインデックス
     * @type {number}
     * @readonly
     */
    get texCoord() { return this._texCoord; }

}


export default TextureInfo;
