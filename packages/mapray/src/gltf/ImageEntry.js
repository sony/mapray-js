/**
 * コンテキストでの Image 管理アイテム
 *
 * @memberof mapray.gltf
 * @private
 */
class ImageEntry {

    /**
     * @param {mapray.gltf.Image} image  イメージ
     */
    constructor( image )
    {
        this._image           = image;
        this._texinfo_objects = [];
        this._failed          = false;
    }


    /**
     * 画像を読めなかったか
     * @type {boolean}
     */
    get failed() { return this._failed; }


    /**
     * 画像を読めなかったことを記録する
     */
    markFailed()
    {
        this._failed = true;
    }


    /**
     * イメージを取得
     * @type {mapray.gltf.Texture}
     * @readonly
     */
    get image() { return this._image; }


    /**
     * TextureInfo インスタンスを追加
     *
     * @param {mapray.gltf.TextureInfo} info  追加する TextureInfo インスタンス
     */
    addTextureInfo( info )
    {
        this._texinfo_objects.push( info );
    }


    /**
     * 登録した TextureInfo を取り出し、この画像から外す
     *
     * @return {mapray.gltf.TextureInfo[]}
     */
    takeTextureInfos()
    {
        const infos = this._texinfo_objects;
        this._texinfo_objects = [];
        return infos;
    }


    /**
     * テクスチャ情報を再構築
     */
    rebuildTextureInfo()
    {
        var texinfo_objects = this._texinfo_objects;

        if ( texinfo_objects.length <= 1 ) {
            // イメージが複数の TextureInfo から参照されないので
            // 何も変更しない
            return;
        }

        // 同じ画像でもサンプラーが違えば別テクスチャ (wrap / filter は GL テクスチャ自身が持つ)
        var representatives = new Map();

        for ( var i = 0; i < texinfo_objects.length; ++i ) {
            var texture = texinfo_objects[i].texture;
            var sampler = texture.sampler;
            var key     = [sampler.magFilter, sampler.minFilter, sampler.wrapS, sampler.wrapT].join( "," );
            var rep     = representatives.get( key );

            if ( rep === undefined ) {
                representatives.set( key, texture );
            }
            else {
                texinfo_objects[i].texture = rep;
            }
        }
    }

}


export default ImageEntry;
