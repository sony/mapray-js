import Node from "./Node";
import CommonData from "./CommonData";


/**
 * @summary glTF scene
 *
 * @classdesc
 * <p>glTF の scene に対応するオブジェクトである。</p>
 *
 * @memberof mapray.gltf
 * @private
 * @see https://github.com/KhronosGroup/glTF/blob/main/specification/2.0/schema/scene.schema.json
 */
class Scene {

    /**
     * @param {mapray.gltf.Context} ctx    読み込みコンテキスト
     * @param {number}              index  シーン索引。-1 は scenes の無いファイルで、親を持たないノードを最上位にしたシーン (nodes も無ければ、メッシュごとに変換なしのノードを並べたシーン)
     */
    constructor( ctx, index )
    {
        const jnodes = ctx.gjson.nodes ?? [];

        // glTF の scene オブジェクト
        const jscene = index >= 0 ? ctx.gjson.scenes[index] : { nodes: Scene._parentlessNodes( jnodes ) };

        this._commonData = new CommonData( jscene, ctx );

        this._root_nodes = [];

        if ( index < 0 && jnodes.length === 0 ) {
            // nodes も無いファイルはメッシュごとに変換なしのノードを仮に置く。nodes が無いのでアニメーションやスキンが指すノードと索引は衝突しない
            ( ctx.gjson.meshes ?? [] ).forEach( ( _, mesh_index ) => {
                this._root_nodes.push( new Node( ctx, mesh_index, { mesh: mesh_index } ) );
            } );
            return;
        }

        for ( const node_index of jscene.nodes || [] ) {
            this._root_nodes.push( new Node( ctx, node_index ) );
        }
    }


    /**
     * glTF オブジェクトの共通データ
     *
     * @type {mapray.gltf.CommonData}
     * @readonly
     */
    get commonData() { return this._commonData; }


    /**
     * 最上位ノードの配列
     *
     * @type {mapray.gltf.Node[]}
     * @readonly
     */
    get root_nodes()
    {
        return this._root_nodes;
    }


    /**
     * @summary シーン名を取得
     *
     * <p>シーン名が存在すればシーン名の文字列を返し、存在しなければ null を返す。</p>
     *
     * @type {?string}
     * @readonly
     */
    get name() { return this._commonData.getName(); }


    /**
     * どのノードの children にも無いノードの索引
     *
     * @param  {object[]} jnodes  glTF の nodes 配列
     * @return {number[]}
     * @private
     */
    static _parentlessNodes( jnodes )
    {
        const children = new Set( jnodes.flatMap( jnode => jnode.children ?? [] ) );
        return jnodes.map( ( _, index ) => index ).filter( index => !children.has( index ) );
    }

}


export default Scene;
