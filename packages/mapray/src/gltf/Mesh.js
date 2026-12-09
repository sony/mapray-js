import Primitive from "./Primitive";


/**
 * glTF の mesh に対応
 * @memberof mapray.gltf
 * @private
 */
class Mesh {

    /**
     * 初期化
     * @param {mapray.gltf.Context} ctx    読み込みコンテキスト
     * @param {number}              index  メッシュ索引
     */
    constructor( ctx, index )
    {
        this._index      = index;
        this._primitives = [];

        // glTF の mesh オブジェクト (specification/2.0/schema/mesh.schema.json)
        var jmesh = ctx.gjson.meshes[index];

        var jprimitives = jmesh.primitives;
        for ( var i = 0; i < jprimitives.length; ++i ) {
            // glTF の primitive オブジェクト (specification/2.0/schema/mesh.primitive.schema.json)
            var jprimitive = jprimitives[i];
            this._primitives.push( new Primitive( jprimitive, ctx ) );
        }
        this._weights = jmesh.weights ? jmesh.weights.slice() : null;

        // targetNames は glTF の仕様に無く、Blender などが mesh.extras に書き出す慣習
        const names = jmesh.extras ? jmesh.extras.targetNames : undefined;
        this._target_names = Array.isArray( names ) ? names.map( name => typeof name === "string" ? name : null ) : null;
    }


    /**
     * モーフターゲットの既定の重み (無ければ null)
     * @type {number[]|null}
     * @readonly
     */
    get weights() { return this._weights; }


    /**
     * モーフターゲットの名前 (mesh.extras.targetNames。無ければ null、文字列でない要素は null)
     * @type {Array<string|null>|null}
     * @readonly
     */
    get target_names() { return this._target_names; }


    /**
     * 対応する glTF オブジェクトでの索引を取得 (Mesh 実体の共有キーに使用)
     * @type {number}
     * @readonly
     */
    get index() { return this._index; }


    /**
     * プリミティブの配列を取得
     *
     * @type {mapray.gltf.Primitive[]}
     * @readonly
     */
    get primitives() { return this._primitives; }

}


export default Mesh;
