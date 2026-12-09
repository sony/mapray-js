import Accessor from "./Accessor";
import Material from "./Material";
import { LogCode } from "../MaprayError";


/**
 * glTF の primitive に対応
 * @memberof mapray.gltf
 * @private
 */
class Primitive {

    /**
     * 初期化
     * @param {object}              jprimitive  glTF の primitive オブジェクト (specification/2.0/schema/mesh.primitive.schema.json)
     * @param {mapray.gltf.Context} ctx         読み込みコンテキスト
     */
    constructor( jprimitive, ctx )
    {
        this._mode = (jprimitive.mode !== undefined) ? jprimitive.mode : 4;
        this._attributes = {};
        this._indices    = null;
        this._material   = null;
        this._variant_materials = new Map();

        this._setupAttributes( jprimitive.attributes, ctx );
        this._setupIndices( jprimitive, ctx );
        this._setupMaterial( jprimitive, ctx );
        this._setupTargets( jprimitive, ctx );
    }


    /**
     * プリミティブモード
     *
     * @type {number}
     * @readonly
     */
    get mode() { return this._mode; }


    /**
     * @summary 頂点属性の辞書
     *
     * <p>頂点属性名から Accessor を引く辞書</p>
     *
     * @type {object}
     * @readonly
     */
    get attributes() { return this._attributes; }


    /**
     * モーフターゲット (属性名 → 差分の Accessor の配列)
     * @type {Object<string, mapray.gltf.Accessor>[]}
     * @readonly
     */
    get targets() { return this._targets; }


    /**
     * インデックス
     *
     * @type {?mapray.gltf.Accessor}
     * @readonly
     */
    get indices() { return this._indices; }


    /**
     * マテリアル
     *
     * @type {?mapray.gltf.Material}
     * @readonly
     */
    get material() { return this._material; }


    /**
     * KHR_materials_variants の variant 索引 -> マテリアル (拡張なしは空)
     *
     * @type {Map<number, mapray.gltf.Material>}
     * @readonly
     */
    get variant_materials() { return this._variant_materials; }


    /**
     * this._attributes を設定
     *
     * @param {object}              jattributes  glTF の primitive/attributes オブジェクト
     * @param {mapray.gltf.Context} ctx          読み込みコンテキスト
     * @private
     */
    _setupAttributes( jattributes, ctx )
    {
        for ( var name in jattributes ) {
            var accessor = new Accessor( ctx, jattributes[name] );
            this._attributes[name] = accessor;
            ctx.addAccessor( accessor, "ATTRIBUTE" );
        }
    }


    /**
     * this._targets を設定 (モーフターゲットの差分の accessor。bufferView も sparse も無い accessor は差分 0 なので持たない)
     *
     * @param {object}              jprimitive  glTF の primitive オブジェクト
     * @param {mapray.gltf.Context} ctx         読み込みコンテキスト
     * @private
     */
    _setupTargets( jprimitive, ctx )
    {
        this._targets = ( jprimitive.targets || [] ).map( jtarget => {
            const target = {};
            for ( const name in jtarget ) {
                // 差分は CPU で読んでテクスチャに詰めるので、頂点バッファとしては登録せず、バイトオーダーの書き換えだけ受ける
                // bufferView の無い sparse は 0 の上の差し替えで、Accessor が合成バッファに展開する
                const jaccessor = ctx.gjson.accessors[jtarget[name]];
                if ( jaccessor.bufferView !== undefined || jaccessor.sparse !== undefined ) {
                    target[name] = new Accessor( ctx, jtarget[name] );
                    ctx.addAccessor( target[name], "CPU" );
                }
            }
            return target;
        } );
    }


    /**
     * this._indices を設定
     *
     * @param {object}              jprimitive  glTF の primitive オブジェクト
     * @param {mapray.gltf.Context} ctx         読み込みコンテキスト
     * @private
     */
    _setupIndices( jprimitive, ctx )
    {
        if ( jprimitive.indices !== undefined ) {
            var accessor = new Accessor( ctx, jprimitive.indices );
            this._indices = accessor;
            ctx.addAccessor( accessor, "INDEX" );
        }
    }


    /**
     * this._material を設定
     *
     * @param {object}              jprimitive  glTF の primitive オブジェクト
     * @param {mapray.gltf.Context} ctx         読み込みコンテキスト
     * @private
     */
    _setupMaterial( jprimitive, ctx )
    {
        const num_materials = ( ctx.gjson.materials || [] ).length;
        const by_index = new Map();
        const material_at = ( index, feature, consequence ) => {
            if ( !( Number.isInteger( index ) && 0 <= index && index < num_materials ) ) {
                ctx.log( LogCode.MISSING_REFERENCE, `a glTF primitive refers to material ${index}, which does not exist; ${consequence}`, { feature, url: "#/materials/" + index } );
                return null;
            }
            let material = by_index.get( index );
            if ( material === undefined ) {
                material = new Material( ctx, index );
                by_index.set( index, material );
            }
            return material;
        };

        if ( jprimitive.material !== undefined ) {
            this._material = material_at( jprimitive.material, "material", "the default material is used" );
        }

        for ( const mapping of jprimitive.extensions?.KHR_materials_variants?.mappings ?? [] ) {
            const material = material_at( mapping.material, "KHR_materials_variants material", "the variant mapping is ignored" );
            if ( material === null ) continue;
            for ( const variant of mapping.variants ?? [] ) {
                this._variant_materials.set( variant, material );
            }
        }
    }

}


export default Primitive;
