import { AtmosphereLightingMode } from "../AtmosphereLighting";
import GeoMath, { type Matrix, type Vector3 } from "../GeoMath";
import type Device from "../gpu/Device";
import GaussianSplat from "../splat/GaussianSplat";
import type { SplatData } from "../splat/SplatData";
import { createSplatGpuResources, destroySplatGpuResources,
         type SplatGpuResources, type SplatRenderParameters, type SplatSource } from "../splat/SplatSource";
import type Tiles3DNodeContent from "./Tiles3DNodeContent";
import { itrfToGocs } from "./TileGeometry";


/**
 * 3D Tiles のタイル 1 つ分の splat (glb の `KHR_gaussian_splatting`)
 *
 * 読み込んだときに GPU へ送り、content が解放されるときに破棄する。
 *
 * @internal
 */
class TileSplat implements SplatSource {

    /**
     * @param device         - GPU デバイス。compute を持つこと
     * @param content        - このタイルの content
     * @param data           - 読み込んだデータ。splat と SH の配列はここで使い終わる
     * @param tile_transform - タイルの座標系 (glTF を z 上に回した後) から ITRF への行列
     */
    constructor( device: Device, content: Tiles3DNodeContent, data: SplatData, tile_transform: Matrix )
    {
        this.content = content;
        this.count   = data.count;
        this._data_sh_degree = data.sh_degree;
        this._gpu    = createSplatGpuResources( device, data );
        this._render_parameters = {
            opacity_scale:    1,
            sh_degree:        data.sh_degree,
            antialiased:      data.antialiased,
            linear_color:     data.linear_color,
            clip_box:         null,
            point_size:       0,
            atmosphere_lighting_mode: AtmosphereLightingMode.INHERIT,
            min_contribution: GaussianSplat.DEFAULT_MIN_CONTRIBUTION,
            // 3D Tiles の詳細度はタイルの選び方で決まるので、タイルの中では間引かない
            lod_density:      Infinity,
        };
        const object_to_itrf = splatToItrf( tile_transform, data.transform, GeoMath.createMatrix() );
        const min = data.bounds_min;
        const max = data.bounds_max;
        const data_center = GeoMath.createVector3( [ ( min[0] + max[0] ) / 2, ( min[1] + max[1] ) / 2, ( min[2] + max[2] ) / 2 ] );
        const center = GeoMath.transformPosition_A( object_to_itrf, data_center, GeoMath.createVector3() );
        this._object_to_tile_gocs = GeoMath.mul_AA( localItrfToGocs( center, GeoMath.createMatrix() ), object_to_itrf, GeoMath.createMatrix() );
        this._object_to_gocs = GeoMath.copyMatrix( this._object_to_tile_gocs, GeoMath.createMatrix() );
        this._gocs_to_object = GeoMath.inverse_A( this._object_to_gocs, GeoMath.createMatrix() );
        this._vertical_offset = 0;
    }


    readonly content: Tiles3DNodeContent;

    readonly count: number;


    get bytes(): number { return this._gpu?.bytes ?? 0; }


    getObjectToGocsMatrix( dst: Matrix ): Matrix
    {
        this._updateMatrix();
        return GeoMath.copyMatrix( this._object_to_gocs, dst );
    }


    gocsToObject( position: Vector3, dst: Vector3 ): Vector3
    {
        this._updateMatrix();
        return GeoMath.transformPosition_A( this._gocs_to_object, position, dst );
    }


    gpuResources( _device: Device ): SplatGpuResources | null { return this._gpu; }


    get render_parameters(): SplatRenderParameters
    {
        const scene = this.content.getNode().getScene();
        this._render_parameters.sh_degree = Math.min( scene.splatShDegreeToDraw(), this._data_sh_degree );
        this._render_parameters.atmosphere_lighting_mode = scene.atmosphere_lighting_mode;
        return this._render_parameters;
    }


    dispose(): void
    {
        if ( this._gpu === null ) return;
        destroySplatGpuResources( this._gpu );
        this._gpu = null;
    }


    /**
     * シーンの鉛直オフセットを、タイルの箱の中心で地球の中心から外へ向けて掛ける
     */
    private _updateMatrix(): void
    {
        const offset = this.content.getNode().getScene().vertical_offset;
        if ( offset === this._vertical_offset ) return;
        this._vertical_offset = offset;

        GeoMath.copyMatrix( this._object_to_tile_gocs, this._object_to_gocs );
        const center = this.content.getNode().getBoundingBox().getCenter();
        const length = Math.hypot( center[0], center[1], center[2] );
        // 中心が原点から 1 mm 未満だと、上方向が決まらない
        if ( offset !== 0 && length > 1e-3 ) {
            const scale = offset / length;
            this._object_to_gocs[12] += center[0] * scale;
            this._object_to_gocs[13] += center[1] * scale;
            this._object_to_gocs[14] += center[2] * scale;
        }
        GeoMath.inverse_A( this._object_to_gocs, this._gocs_to_object );
    }


    private _gpu: SplatGpuResources | null;
    private readonly _data_sh_degree: number;
    private readonly _render_parameters: SplatRenderParameters;
    private readonly _object_to_tile_gocs: Matrix;
    private readonly _object_to_gocs: Matrix;
    private readonly _gocs_to_object: Matrix;
    private _vertical_offset: number;

}


/**
 * splat の位置の座標系から ITRF への行列
 *
 * splat のデータは glTF の座標系を元データの座標系 (x 右・y 下・z 前) へ反転したものとして置かれている。
 * 反転を戻して glTF の座標系にし、3D Tiles が glTF を置くとおり y 上を z 上へ回す。
 *
 * @param tile_transform - タイルの座標系から ITRF への行列
 * @param transform      - {@link SplatData.transform}
 * @param dst            - 結果を代入する行列
 */
export function splatToItrf( tile_transform: Matrix, transform: Float64Array | null, dst: Matrix ): Matrix
{
    // glTF (x, y, z) → タイル (x, −z, y) と、元データの座標系 → glTF (x, −y, −z) を合わせた (x, y, z) → (x, z, −y)
    const file_to_tile = GeoMath.createMatrix();
    GeoMath.setIdentity( file_to_tile );
    file_to_tile[5]  = 0;
    file_to_tile[6]  = -1;
    file_to_tile[9]  = 1;
    file_to_tile[10] = 0;
    const file_to_itrf = GeoMath.mul_AA( tile_transform, file_to_tile, GeoMath.createMatrix() );
    return transform !== null ? GeoMath.mul_AA( file_to_itrf, transform, dst ) : GeoMath.copyMatrix( file_to_itrf, dst );
}


/**
 * ITRF (楕円体) から GOCS (球) への写像を、center の近くでアフィンに近似した行列
 *
 * splat は位置と共分散を行列でまとめて置くので、写像を 1 次で近似する。離れるほど 2 次の誤差 (距離² / 地球の半径) が出る。
 *
 * @param center - 近似する点 (ITRF)
 * @param dst    - 結果を代入する行列
 */
export function localItrfToGocs( center: Vector3, dst: Matrix ): Matrix
{
    // itrfToGocs の反復の打ち切りは 1 mm。差分の幅を広く取り、その誤差を微分へ持ち込まない
    const step = 100;
    GeoMath.setIdentity( dst );
    for ( let i = 0; i < 3; ++i ) {
        const plus  = GeoMath.createVector3( center );
        const minus = GeoMath.createVector3( center );
        plus[i]  += step;
        minus[i] -= step;
        const g_plus  = itrfToGocs( plus );
        const g_minus = itrfToGocs( minus );
        for ( let r = 0; r < 3; ++r ) dst[i * 4 + r] = ( g_plus[r] - g_minus[r] ) / ( 2 * step );
    }
    const g = itrfToGocs( center );
    for ( let r = 0; r < 3; ++r ) {
        dst[12 + r] = g[r] - ( dst[r] * center[0] + dst[4 + r] * center[1] + dst[8 + r] * center[2] );
    }
    return dst;
}


export default TileSplat;
