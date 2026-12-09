import GeoMath from "../GeoMath";
import Mesh from "./Mesh";
import Accessor from "./Accessor";
import CommonData from "./CommonData";


/**
 * glTF の node に対応
 * @memberof mapray.gltf
 * @private
 */
class Node {

    /**
     * 初期化
     * @param {mapray.gltf.Context} ctx    読み込みコンテキスト
     * @param {number}              index  ノード索引
     * @param {object}              [jnode]  glTF の node オブジェクト (specification/2.0/schema/node.schema.json)。省略すると nodes[index]
     */
    constructor( ctx, index, jnode = ctx.gjson.nodes[index] )
    {

        this._commonData = new CommonData( jnode, ctx );
        this._index      = index;

        this._children = [];
        this._matrix   = null;
        this._mesh     = null;

        // TRS 指定のノードはアニメーションが成分単位で駆動するため生の値も保持する
        this._translation = jnode.translation ? jnode.translation.slice() : null;
        this._rotation    = jnode.rotation    ? jnode.rotation.slice()    : null;
        this._scale       = jnode.scale       ? jnode.scale.slice()       : null;

        this._skin = (jnode.skin !== undefined) ? jnode.skin : -1;
        this._light = jnode.extensions?.KHR_lights_punctual?.light ?? -1;
        this._camera = jnode.camera ?? -1;
        this._visible = jnode.extensions?.KHR_node_visibility?.visible !== false;
        this._weights = jnode.weights ? jnode.weights.slice() : null;
        this._instancing = null;

        this._setupChildren( jnode, ctx );
        this._setupMatrix( jnode );
        this._setupMesh( jnode, ctx );
        this._setupInstancing( jnode, ctx );
    }


    /**
     * gltf node index を取得 (animation channel との対応に使用)
     * @type {number}
     * @readonly
     */
    get index() { return this._index; }


    /**
     * 平行移動成分を取得 (未指定は null)
     * @type {?number[]}
     * @readonly
     */
    get translation() { return this._translation; }


    /**
     * 回転成分 (四元数 [x, y, z, w]) を取得 (未指定は null)
     * @type {?number[]}
     * @readonly
     */
    get rotation() { return this._rotation; }


    /**
     * スケール成分を取得 (未指定は null)
     * @type {?number[]}
     * @readonly
     */
    get scale() { return this._scale; }


    /**
     * skins 配列の索引を取得 (skin なしは -1)
     * @type {number}
     * @readonly
     */
    get skin() { return this._skin; }


    /**
     * KHR_lights_punctual の lights 配列の索引を取得 (光源なしは -1)
     * @type {number}
     * @readonly
     */
    get light() { return this._light; }


    /**
     * cameras 配列の索引を取得 (カメラなしは -1)
     * @type {number}
     * @readonly
     */
    get camera() { return this._camera; }


    /**
     * KHR_node_visibility の可視性 (親が非表示なら子孫も非表示。既定は true)
     * @type {boolean}
     * @readonly
     */
    get visible() { return this._visible; }


    /**
     * モーフターゲットの重み (mesh の既定を上書きする。無ければ null)
     * @type {number[]|null}
     * @readonly
     */
    get weights() { return this._weights; }


    /**
     * EXT_mesh_gpu_instancing の属性 (属性名 -> Accessor) を取得 (拡張なしは null)
     * @type {?Object<string, mapray.gltf.Accessor>}
     * @readonly
     */
    get instancing() { return this._instancing; }


    /**
     * glTF オブジェクトの共通データ
     *
     * @type {mapray.gltf.CommonData}
     * @readonly
     */
    get commonData() { return this._commonData; }


    /**
     * 子ノードの配列を取得
     * @type {mapray.gltf.Node[]}
     * @readonly
     */
    get children() { return this._children; }


    /**
     * 変換行列を取得
     * @type {?mapray.Matrix}
     * @readonly
     */
    get matrix() { return this._matrix; }


    /**
     * メッシュを取得
     * @type {?mapray.gltf.Mesh}
     * @readonly
     */
    get mesh() { return this._mesh; }


    /**
     * this._children を設定
     *
     * @param {object}              jnode  glTF の node オブジェクト
     * @param {mapray.gltf.Context} ctx    読み込みコンテキスト
     * @private
     */
    _setupChildren( jnode, ctx )
    {
        var children = jnode.children;
        if ( children === undefined ) return;

        for ( var i = 0; i < children.length; ++i ) {
            var index = children[i];
            this._children.push( new Node( ctx, index ) );
        }
    }


    /**
     * this._matrix を設定
     *
     * @param {object} jnode  glTF の node オブジェクト
     * @private
     */
    _setupMatrix( jnode )
    {
        if ( jnode.matrix ) {
            // 行列指定
            this._matrix = GeoMath.createMatrix( jnode.matrix );
        }
        else if ( jnode.scale || jnode.rotation || jnode.translation ) {
            // SQT 指定
            var [sx, sy, sz]     = jnode.scale       || [1, 1, 1];
            var [qx, qy, qz, qw] = jnode.rotation    || [0, 0, 0, 1];
            var [tx, ty, tz]     = jnode.translation || [0, 0, 0];

            //                        [ 1 - 2y^2 - 2z^2,      2x y - 2w z,      2x z + 2w y ]
            // rotation[x, y, z, w] = [     2x y + 2w z,  1 - 2x^2 - 2z^2,      2y z - 2w x ]
            //                        [     2x z - 2w y,      2y z + 2w x,  1 - 2x^2 - 2y^2 ]

            this._matrix = GeoMath.createMatrix( [
                (1 - 2*(qy*qy + qz*qz))*sx,
                2*(qx*qy + qz*qw)*sx,
                2*(qx*qz - qy*qw)*sx,
                0,
                2*(qx*qy - qz*qw)*sy,
                (1 - 2*(qx*qx + qz*qz))*sy,
                2*(qx*qw + qy*qz)*sy,
                0,
                2*(qy*qw + qx*qz)*sz,
                2*(qy*qz - qx*qw)*sz,
                (1 - 2*(qx*qx + qy*qy))*sz,
                0,
                tx,
                ty,
                tz,
                1
            ] );
        }
    }


    /**
     * this._mesh を設定
     *
     * @param {object}              jnode  glTF の node オブジェクト
     * @param {mapray.gltf.Context} ctx    読み込みコンテキスト
     * @private
     */
    _setupMesh( jnode, ctx )
    {
        var index = jnode.mesh;
        if ( index === undefined ) return;  // メッシュなしのノード

        this._mesh = new Mesh( ctx, index );
    }


    /**
     * this._instancing を設定
     *
     * @param {object}              jnode  glTF の node オブジェクト
     * @param {mapray.gltf.Context} ctx    読み込みコンテキスト
     * @private
     */
    _setupInstancing( jnode, ctx )
    {
        const attributes = jnode.extensions?.EXT_mesh_gpu_instancing?.attributes;
        if ( !attributes || this._mesh === null ) return;  // メッシュの無いノードの挙動は仕様で未定義

        this._instancing = {};
        for ( const name of Object.keys( attributes ) ) {
            const accessor = new Accessor( ctx, attributes[name] );
            this._instancing[name] = accessor;
            ctx.addAccessor( accessor, "ATTRIBUTE" );
        }
    }

}


export default Node;
