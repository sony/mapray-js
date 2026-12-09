import Accessor from "./Accessor";

/**
 * glTF の skin に対応
 * @memberof mapray.gltf
 * @private
 */

class Skin {

    /**
     * 初期化
     * @param {mapray.gltf.Context} ctx    読み込みコンテキスト
     * @param {number}              index  skins 配列の索引
     */
    constructor( ctx, index ) {
        const jnode = ctx.gjson.skins[index];
        // 省いたときは単位行列 (glTF の規定)。使う側が null を単位行列として扱う
        this._inverse_bind_matrices = jnode.inverseBindMatrices !== undefined ? new Accessor( ctx, jnode.inverseBindMatrices ) : null;
        if ( this._inverse_bind_matrices !== null ) {
            ctx.addAccessor( this._inverse_bind_matrices, "CPU" );
        }
        this._skeleton = jnode.skeleton !== undefined ? jnode.skeleton : -1;
        this._joints = [];

        for ( const joint of jnode.joints ) {
            this._joints.push( joint );
        }
    }

    get inverse_bind_matrices() { return this._inverse_bind_matrices; }

    get joints() { return this._joints; }

    /** スケルトンのルートのノード索引 (指定なしは -1) */
    get skeleton() { return this._skeleton; }
}

export default Skin;
