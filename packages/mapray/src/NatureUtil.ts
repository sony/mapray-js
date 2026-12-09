import GeoMath, { Vector3, Matrix } from "./GeoMath";
import GeoPoint from "./GeoPoint";


/**
 * 自然表現用ユーティリティクラス
 */
class NatureUtil {
    private static readonly _epsilon: number = 0.000001;


    /**
     * epsilonを考慮したゼロ判定
     */
    private static _isZero( x: number ): boolean
    {
        return ( ( x < NatureUtil._epsilon ) && ( x > - NatureUtil._epsilon ) );
    }


    /**
     * Matrix 第 4 列から移動ベクトルを取得
     *
     *  (m00  m01  m02  m03)   (m[ 0]  m[ 4]  m[ 8]  m[12])
     *  (m10  m11  m12  m13) = (m[ 1]  m[ 5]  m[ 9]  m[13])
     *  (m20  m21  m22  m32)   (m[ 2]  m[ 6]  m[10]  m[14])
     *  (m30  m31  m32  m33)   (    0      0      0      1)
     */
    private static _getMoveFromMatrix( m: Matrix ): Vector3
    {
        const ret = GeoMath.createVector3();
        ret[0] = m[12];
        ret[1] = m[13];
        ret[2] = m[14];
        return ret;
    }


    /**
     * Matrix 第 4 列に移動ベクトルをセット
     *
     *  (m00  m01  m02  m03)   (m[ 0]  m[ 4]  m[ 8]  m[12])
     *  (m10  m11  m12  m13) = (m[ 1]  m[ 5]  m[ 9]  m[13])
     *  (m20  m21  m22  m32)   (m[ 2]  m[ 6]  m[10]  m[14])
     *  (m30  m31  m32  m33)   (    0      0      0      1)
     */
    private static _setMoveToMatrix( m: Matrix, mov: Vector3 ): Matrix
    {
        m[12] = mov[0];
        m[13] = mov[1];
        m[14] = mov[2];
        return m;
    }


    /**
     * 2 つの Matrix の全要素の差が epsilon 未満なら true
     */
    static isMatrixSame( m0: Matrix, m1: Matrix ): boolean
    {
        for ( let i = 0; i < 16; ++i ) {
            const d = m0[i] - m1[i];
            if ( !NatureUtil._isZero( d ) ) {
                return false;
            }
        }
        return true;
    }


    /**
     * AlignSize単位の格子点集合の中で入力座標の近傍の座標(floorで得られる格子点)を返す
     * @param align_size: 格子点の間隔幅 [m]
     * @param vec: 近傍点を求めるための位置ベクトル
     */
    private static _createAlignedNeighborGOCS( align_size: number, vec: Vector3 ): Vector3
    {
        const ret = GeoMath.createVector3();
        ret[0] = align_size * Math.floor( vec[0] / align_size );
        ret[1] = align_size * Math.floor( vec[1] / align_size );
        ret[2] = align_size * Math.floor( vec[2] / align_size );
        return ret;
    }


    /**
     * view_to_gocs と obj_to_gocs から obj 用 viwe_to_aligned_gocs を作成
     *
     * vx^g : GOCS成分で書かれたViewCSのx基底ベクトル
     * vy^g : GOCS成分で書かれたViewCSのy基底ベクトル
     * vz^g : GOCS成分で書かれたViewCSのz基底ベクトル
     * vo^g : GOCS成分で書かれたViewCSの原点ベクトル
     *
     *                (vx.x^g   vy.x^g   vz.x^g  vo.x^g)
     * view_to_gocs = (vx.y^g   vy.y^g   vz.y^g  vo.y^g)
     *                (vx.z^g   vy.z^g   vz.z^g  vo.z^g)
     *                (     0        0        0       1)
     *
     * gm^ag : モデル原点近傍のAlignGOCS格子点
     *       = _createAlignedNeighborGOCS( A, mo^g );
     *
     * (ret[0] ret[4] ret[ 8] ret[12]) = (vx.x^g   vy.x^g   vz.x^g  vo.x^g - gm^ag)
     * (ret[1] ret[5] ret[ 9] ret[13]) = (vx.y^g   vy.y^g   vz.y^g  vo.y^g - gm^ag)
     * (ret[2] ret[6] ret[10] ret[14]) = (vx.z^g   vy.z^g   vz.z^g  vo.z^g - gm^ag)
     * (ret[3] ret[7] ret[11] ret[15]) = (     0        0        0                1)
     * @param align_size: 格子点の間隔幅 [m]
     */
    static createViewToAlignGOCS( align_size: number, view_to_gocs: Matrix, model_to_gocs: Matrix, dst: Matrix ): Matrix
    {
        const vo_g = NatureUtil._getMoveFromMatrix( view_to_gocs ); // ViewCS origin
        const mo_g = NatureUtil._getMoveFromMatrix( model_to_gocs ); // ModelCS origin
        const gm_ag = NatureUtil._createAlignedNeighborGOCS( align_size, mo_g ); // AlignGOCS origin near ModelCS origin
        const new_move = GeoMath.sub3( vo_g, gm_ag, GeoMath.createVector3() );

        GeoMath.copyMatrix( view_to_gocs, dst );
        NatureUtil._setMoveToMatrix( dst, new_move );
        return dst;
    }


    /**
     * MLOCS座標系での波の方向からモデル座標系での波の方向を計算する
     * @param pos_model: [i ] 頂点座標 in モデル座標系
     * @param model_to_gocs: [i ] モデル座標系→GOCS変換Matrix
     * @param wave_mlocs: [i ] 波方向ベクトル in MLOCS
     * @param dst: [ o] 波方向ベクトル in モデル座標系
     */
    static getWaveVectorInModelCS( pos_model: Vector3, model_to_gocs: Matrix, wave_mlocs: Vector3, dst: Vector3 ): Vector3 {
        // 水面のプリミティブごと・フレームごとに呼ばれるので、作業領域は使い回す。
        const t = NatureUtil._wave_vec_tmp;
        const pos_gocs = GeoMath.transformPosition_A( model_to_gocs, pos_model, t.pos_gocs );

        t.geopt.setFromGocs( pos_gocs );
        const mlocs_to_gocs = t.geopt.getMlocsToGocsMatrix( t.mlocs_to_gocs );

        const wave_gocs = GeoMath.transformDirection_A( mlocs_to_gocs, wave_mlocs, t.wave_gocs );
        const gocs_to_model = GeoMath.inverse_A( model_to_gocs, t.gocs_to_model );
        GeoMath.transformDirection_A( gocs_to_model, wave_gocs, dst );
        return dst;
    }


    private static readonly _wave_vec_tmp = {
        pos_gocs:      GeoMath.createVector3(),
        geopt:         new GeoPoint(),
        mlocs_to_gocs: GeoMath.createMatrix(),
        wave_gocs:     GeoMath.createVector3(),
        gocs_to_model: GeoMath.createMatrix(),
    };


    /**
     * MLOCS座標系での波の方向をx軸からの角度で生成する
     * @param angle_degree: [i ] x軸からの角度
     * @param scale: [i ] ベクトルの大きさ
     * @param dst: [ o] 波方向ベクトル in MLOCS
     */
    static calcWaveVectorInMLOCS( angle_degree: number, scale: number, dst: Vector3 ): Vector3
    {
        // x 軸と y 軸の線形結合なので、単位ベクトルを組み立てる必要は無い。
        const angle_rad = angle_degree * GeoMath.DEGREE;
        dst[0] = Math.cos( angle_rad ) * scale;
        dst[1] = Math.sin( angle_rad ) * scale;
        dst[2] = 0;

        return dst;
    }


    /**
     * 三角板配列の中心、BBox、面積の計算
     * AbstractPolygonEntity.PrimitiveProducer.UpdatePrimitiveMesh() の vertices, indices 三角板配列から計算
     * @param vertices 三角板頂点配列
     * @param stride 三角板頂点配列の頂点ストライド
     * @param offset 三角板頂点配列の頂点オフセット
     * @param indices インデックス配列
     * @param stride 頂点データの幅
     * @param offset 何番目の頂点データが始まりか
     * @param origin vertices の原点座標
     * @return [center_x, center_y, center_z, min_x, min_y, min_z, max_x, max_y, max_z, area_sum]
     */
    static calcTrianglesCenterBBoxArea( vertices: Float32Array, indices: Uint32Array, stride: number, offset: number, origin: Vector3 ): number[]
    {
        const nb_tri = indices.length / 3;

        // Polygon center, BBox calculation
        let center_x = 0;
        let center_y = 0;
        let center_z = 0;
        let min_x = Number.MAX_VALUE;
        let min_y = Number.MAX_VALUE;
        let min_z = Number.MAX_VALUE;
        let max_x = -Number.MAX_VALUE;
        let max_y = -Number.MAX_VALUE;
        let max_z = -Number.MAX_VALUE;
        let area_sum = 0;

        const check_min_max = ( x: number, y: number, z: number ) => {
            if ( min_x > x ) {
                min_x = x;
            }
            if ( min_y > y ) {
                min_y = y;
            }
            if ( min_z > z ) {
                min_z = z;
            }
            if ( max_x < x ) {
                max_x = x;
            }
            if ( max_y < y ) {
                max_y = y;
            }
            if ( max_z < z ) {
                max_z = z;
            }
        };

        const originx = origin[0];
        const originy = origin[1];
        const originz = origin[2];

        // area calculation
        for ( let i = 0; i < nb_tri; ++i ) {
            const v0i = indices[3 * i];
            const v1i = indices[3 * i + 1];
            const v2i = indices[3 * i + 2];

            const v0p = offset + stride * v0i;
            const v1p = offset + stride * v1i;
            const v2p = offset + stride * v2i;

            const v0x_ = vertices[v0p];
            const v0y_ = vertices[v0p + 1];
            const v0z_ = vertices[v0p + 2];
            const v1x_ = vertices[v1p];
            const v1y_ = vertices[v1p + 1];
            const v1z_ = vertices[v1p + 2];
            const v2x_ = vertices[v2p];
            const v2y_ = vertices[v2p + 1];
            const v2z_ = vertices[v2p + 2];

            const v0x = v0x_ + originx;
            const v0y = v0y_ + originy;
            const v0z = v0z_ + originz;
            const v1x = v1x_ + originx;
            const v1y = v1y_ + originy;
            const v1z = v1z_ + originz;
            const v2x = v2x_ + originx;
            const v2y = v2y_ + originy;
            const v2z = v2z_ + originz;

            check_min_max( v0x, v0y, v0z );
            check_min_max( v1x, v1y, v1z );
            check_min_max( v2x, v2y, v2z );

            const x01 = v1x - v0x;
            const y01 = v1y - v0y;
            const z01 = v1z - v0z;
            const x02 = v2x - v0x;
            const y02 = v2y - v0y;
            const z02 = v2z - v0z;

            const xout = y01 * z02 - y02  * z01;
            const yout = z01 * x02 - z02  * x01;
            const zout = x01 * y02 - x02  * y01;

            const area = 0.5 * Math.sqrt( xout * xout + yout * yout + zout * zout );
            area_sum += area;

            const scale = area / 3;
            center_x += ( scale * ( v0x + v1x + v2x ) );
            center_y += ( scale * ( v0y + v1y + v2y ) );
            center_z += ( scale * ( v0z + v1z + v2z ) );
        }
        center_x /= area_sum;
        center_y /= area_sum;
        center_z /= area_sum;

        return [center_x, center_y, center_z, min_x, min_y, min_z, max_x, max_y, max_z, area_sum];
    }

}


export default NatureUtil;
