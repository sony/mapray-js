import RenderStage from "./RenderStage";
import { Matrix } from "./GeoMath";
import PointCloud from "./PointCloud";
import Material from "./Material";
import RenderState from "./gpu/RenderState";
import Device from "./gpu/Device";
import { cfa_assert } from "./util/assertion";
import { MaprayError, LogCode, LogLevel } from "./MaprayError";
import type PointCloudMaterial from "./PointCloudMaterial";
import type PointCloudDebugPlugin from "./debug/PointCloudDebugPlugin";



/**
 * Boxをレンダリングするためのオブジェクト
 * @internal
 */
class PointCloudBoxRenderObject {

    private _box: PointCloud.Box;

    private _distance: number;

    private _target_children?: number[];

    private _points_per_pixel: number[];

    private _parent_points_per_pixel: number;


    /**
     * @param box 描画対象
     * @param distance 視点からBoxまでの距離
     * @param parent_points_per_pixel 親Boxの点の細かさ
     */
    constructor( box: PointCloud.Box, distance: number, parent_points_per_pixel: number )
    {
        this._box = box;
        this._distance = distance;
        this._target_children = [];
        this._points_per_pixel = [];
        this._parent_points_per_pixel = parent_points_per_pixel;
    }


    /**
     * 描画対象
     */
    get box(): PointCloud.Box
    {
        return this._box;
    }


    /**
     * カメラからの距離
     */
    get distance(): number
    {
        return this._distance;
    }


    /**
     * 
     */
    get target_children(): number[] | undefined {
        return this._target_children;
    }


    /**
     * Boxの点の解像度
     */
    get points_per_pixel(): number[]
    {
        return this._points_per_pixel;
    }


    /**
     * 親Boxの点の解像度
     */
    get parent_points_per_pixel(): number
    {
        return this._parent_points_per_pixel;
    }


    /**
     * 描画対象領域を追加する
     * @param child 領域
     * @param points_per_pixel 描画する点の細かさ
     */
    pushRegion( child: number, points_per_pixel: number ): void
    {
        if ( this._target_children ) {
            const index = this._target_children.indexOf( child );
            if ( index === -1) {
                this._target_children.push( child );
                this._points_per_pixel.push( points_per_pixel );
            }
            else {
                this._target_children[ index ] = child;
                this._points_per_pixel[ index ] = points_per_pixel;
            }
        }
    }


    /**
     * 描画対象を全領域にする
     * @param points_per_pixel 描画する点の細かさ
     */
    setWholeRegion( points_per_pixel: number ): void
    {
        this._target_children = undefined;
        this._points_per_pixel = [ points_per_pixel ];
    }



    /**
     * 描画ごとの uniform をマテリアルへ送る
     *
     * エンコーダでは描画ごとに動的 uniform が独立なので、まとまりごとにここを通る。
     * RID もここで送る。記録の外で `setRenderId` を呼ぶと動的バッファに届かず、ピックの色が出ない。
     */
    private _setPointParameters( render_stage: RenderStage,
                                 material:     PointCloudMaterial,
                                 box:          PointCloud.Box,
                                 obj_to_clip:  Matrix,
                                 point_cloud:  PointCloud,
                                 ppp:          number,
                                 point_count:  number,
                                 debug_plugin: PointCloudDebugPlugin | undefined ): void
    {
        material.setParameters( render_stage, box );
        // 量子化フォーマットは [0,1] の正規化値でバインドするので、箱の範囲への復元を行列へ畳む
        material.setDebugBoundsParameter( render_stage, obj_to_clip, box.vertex_origin, box.vertex_scale );

        // 点の大きさはまとまりごとに変わる。記録の外で送ると動的バッファに届かず、
        // `setParameters` が書いた既定値のままになって点が塗り潰される
        material.setPointSize(
            PointCloudBoxRenderObject.pointSize( render_stage, point_cloud, ppp ) );
        // ヒートマップの値と統計。描画ごとの uniform なので記録の中で送る
        debug_plugin?._beforeDrawPoints( material, ppp, point_count );

        const rid = point_cloud.getRenderId();
        if ( rid !== undefined ) {
            material.setRenderId( rid );
        }
    }


    /**
     * `u_point_size` に入れる値
     *
     * 正なら [px]、負なら `MILLIMETERS` の係数で、実際の px 幅は頂点ステージが `-値 / clip.w` で出す。
     * compute ラスタへ回すかの振り分けもこの値で決まる。
     *
     * @param render_stage - レンダリングステージ
     * @param point_cloud  - 点群
     * @param ppp          - まとまりの点の細かさ [points/pixel]
     *
     * @internal
     */
    static pointSize( render_stage: RenderStage, point_cloud: PointCloud, ppp: number ): number
    {
        const overlap_scale = 3;
        if ( render_stage.getRenderTarget() !== RenderStage.RenderTarget.SCENE ) {
            return Math.min( 10000, Math.max( 1.0, overlap_scale / ppp ) );
        }

        const type  = point_cloud.getPointSizeType();
        const size  = point_cloud.getPointSize();
        const limit = point_cloud.getPointSizeLimit();
        return (
            type === PointCloud.PointSizeType.PIXEL       ? size:
            type === PointCloud.PointSizeType.MILLIMETERS ? -0.001 * size / render_stage.pixel_step:
            Math.min( limit, Math.max( 1.0, overlap_scale / ppp ) )
        );
    }


    /**
     * セルの点を、構築中の描画範囲に追加する。
     * 現在の範囲の直後に点が並び、`u_point_size` が同じセルだけを追加する。デバッグ表示時は、
     * `u_debug` を決める点密度も一致する必要がある。
     *
     * @param range  - 描きかけのまとまり。`count` が 0 なら空
     * @param offset - セルの最初の点
     * @param length - セルの点の数
     * @param size   - セルの `u_point_size`
     * @param ppp    - セルの点の細かさ [points/pixel]
     * @param debug  - デバッグ表示が付いているか
     *
     * @return つなげたとき `true`。`false` なら呼び出し側がまとまりを描いてからセルで始め直す
     *
     * @internal
     */
    static extendRange( range:  PointCloudBoxRenderObject.Range,
                        offset: number,
                        length: number,
                        size:   number,
                        ppp:    number,
                        debug:  boolean ): boolean
    {
        if ( range.count === 0 || offset !== range.first + range.count || size !== range.size ) return false;
        if ( debug && ppp !== range.ppp ) return false;
        range.count += length;
        return true;
    }


    /** {@link draw} が連続するセルの描画範囲を組み立てるために再利用する。 */
    private static readonly _range: PointCloudBoxRenderObject.Range = { first: 0, count: 0, size: 0, ppp: 0 };


    /**
     * 点群のレンダーステート
     *
     * 点は不透明で互いを隠すので深度を書く。RID も、GL を直接呼ぶ描画も同じ状態で描く。
     */
    private static readonly _DRAW_STATE = new RenderState( {
        blend: null,
        depth_test: true,
        depth_write: true,
        depth_func: RenderState.CompareFunc.LESS_EQUAL,
        cull: RenderState.CullMode.BACK,
    } );


    /**
     * 点のまとまりを 1 回描く
     *
     * `u_point_size` と `u_debug` はまとまりごとに変わるので、エンコーダではまとまりごとに動的 uniform を積む
     * (`setParameters` を毎回呼ぶのはそのため)。
     */
    private _drawPoints( render_stage:  RenderStage,
                         material:      PointCloudMaterial,
                         box:           PointCloud.Box,
                         first_point:   number,
                         point_count:   number,
                         point_size:    number,
                         setParameters: () => void ): void
    {
        render_stage.viewer.point_cloud_point_count += point_count;

        const buffer = box.vertex_gpu_buffer;
        if ( buffer !== undefined ) {
            // compute ラスタが受け持てるまとまりはそちらへ (WebGPU のみ)
            if ( render_stage.viewer.point_cloud_compute_enabled
                 && render_stage.encodePointsCompute( material, box, buffer, first_point,
                                                      point_count, point_size, setParameters ) ) {
                return;
            }
            if ( render_stage.encodePoints( render_stage.point_cloud_pass, material, buffer, first_point, point_count,
                                            PointCloudBoxRenderObject._DRAW_STATE,
                                            setParameters ) ) {
                return;
            }
        }

        // ディスクリプタを持たなくなる設定 (継承したマテリアル・実行時の uniform と頂点バッファ) は、WebGPU では設定した時点で例外になる
        cfa_assert( render_stage.glenv.backend === Device.Backend.WEBGL2 );

        // 独自のマテリアルや、公開 API で実行時に uniform または頂点属性を追加したマテリアルにはディスクリプタがない。
        // WebGL の直接呼び出しで描画するため、統計にはマテリアル名を記録する。
        render_stage.noteSkippedTarget( "point_cloud:" + material.constructor.name );

        // パスを閉じると記録したパイプラインのプログラムがバインドされるので、マテリアルのプログラムは閉じた後でバインドする
        render_stage.withLegacyState( gl => {
            // コンパイルの失敗を、アプリのコールバックの例外と分けて知らせる
            try {
                material.useImmediateShader();
            }
            catch ( error ) {
                throw new MaprayError( LogCode.SHADER_ERROR, MaprayError.messageOf( error ) );
            }
            material.bindProgram();
            material.bindVertexAttribs( box.vertex_attribs );
            PointCloudBoxRenderObject._sendRuntimeParameters( material );
            // GL を直接呼ぶ描画も同じ uniform を要求する。省くと u_point_size が既定の 10 のままで点が塗り潰される
            setParameters();
            ++render_stage.viewer.point_cloud_draw_counts.immediate;
            gl.drawArrays( gl.POINTS, first_point, point_count );
            gl.bindBuffer( gl.ARRAY_BUFFER, null );
        }, PointCloudBoxRenderObject._DRAW_STATE );
    }


    /** 公開 API で実行時に足された uniform の値をマテリアルのプログラムへ送る */
    private static _sendRuntimeParameters( material: PointCloudMaterial ): void
    {
        // apply uniform values to the material
        // @ts-ignore
        for ( const [name, parameter] of material.parameters ) {
            if ( parameter instanceof Material.Uniform ) {
                if ( parameter.type === "float" ) {
                    material.setFloat( name, parameter.value );
                }
                else if ( parameter.type === "vec3" ) {
                    material.setVector3( name, parameter.value );
                }
                else if ( parameter.type === "ivec3" ) {
                    material.setIVector3( name, parameter.value );
                }
                else if ( parameter.type === "int" ) {
                    material.setInteger( name, parameter.value );
                }
                else {
                    console.log("unsupported type: " + parameter.type);
                }
            }
        }
    }


    /**
     * 描画
     * @param render_stage レンダリングステージ
     */
    draw( render_stage: RenderStage, obj_to_clip: Matrix ): void
    {
        const box = this._box;
        const point_cloud = box.owner;
        const material = point_cloud.getMaterial();

        const is_scene = render_stage.getRenderTarget() === RenderStage.RenderTarget.SCENE;

        // RID 描画でデバッグメッシュを描くとピック結果が汚染される。統計も SCENE
        // だけを対象にしないと描画数と点数が食い違う
        const debug_plugin = is_scene ? point_cloud.getDebugPlugin() : undefined;
        debug_plugin?._drawBox( box, obj_to_clip, render_stage );

        if ( box.status !== PointCloud.Box.Status.LOADED || point_cloud.material_failed ) {
            return;
        }

        // マテリアルはアプリのものでもよいので、使う範囲の前後で GL の状態のキャッシュを捨てる
        render_stage.glenv.invalidateStateCacheAround( material.is_builtin );
        try {
            this._drawLoaded( render_stage, obj_to_clip, material, debug_plugin );
        }
        catch ( error ) {
            if ( material.is_builtin ) throw error;
            // アプリのマテリアルの例外で、フレームの残りの描画を止めない。失敗したシェーダを毎フレーム作り直さないよう、マテリアルを替えるまで描かない
            const code = MaprayError.codeOf( error, LogCode.CALLBACK_ERROR );
            point_cloud.failMaterial( new MaprayError( code,
                "the point cloud material " + material.constructor.name +
                ( code === LogCode.SHADER_ERROR ? " cannot compile its GLSL: " : " threw an exception while drawing: " ) +
                MaprayError.messageOf( error ) + "; the point cloud is not drawn until another material is set",
                { level: LogLevel.ERROR, feature: "PointCloudMaterial" } ) );
        }
        finally {
            render_stage.glenv.invalidateStateCacheAround( material.is_builtin );
        }
    }


    /** 読み込み済みの箱を描く */
    private _drawLoaded( render_stage: RenderStage, obj_to_clip: Matrix, material: PointCloudMaterial,
                         debug_plugin: PointCloudDebugPlugin | undefined ): void
    {
        const box = this._box;
        if ( box.vertex_length === 0 ) return;
        const point_cloud = box.owner;
        const target_cells = this.target_children;
        const points_per_pixel = this.points_per_pixel;
        // @ts-ignore
        const metaInfo = box._metaInfo;

        material.updatePointCloudMaterial( render_stage, box );
        // 描画ごとの uniform は記録中に `_setPointParameters` が設定する。先に呼ぶと同じ値の再送が抑制され、
        // 大気の uniform と LUT が記録されず、バインドグループを作れない。

        if ( !target_cells ) {
            // draw whole points
            const ppp = points_per_pixel[ 0 ];
            this._drawPoints( render_stage, material, box, 0, box.vertex_length,
                              PointCloudBoxRenderObject.pointSize( render_stage, point_cloud, ppp ),
                              () => this._setPointParameters(
                                  render_stage, material, box, obj_to_clip, point_cloud, ppp,
                                  box.vertex_length, debug_plugin ) );
            return;
        }

        // draw only target regions。隣り合うセルは 1 回の描画にまとめる (点の並びは変えない)
        const range = PointCloudBoxRenderObject._range;
        range.count = 0;
        const flush = () => {
            if ( range.count === 0 ) return;
            const { first, count, size, ppp } = range;
            this._drawPoints( render_stage, material, box, first, count, size,
                              () => this._setPointParameters(
                                  render_stage, material, box, obj_to_clip, point_cloud, ppp,
                                  count, debug_plugin ) );
        };
        for ( let i=0; i<target_cells.length; i++ ) {
            const ppp = points_per_pixel[ i ];
            const childIndex = target_cells[ i ];
            const offset = childIndex > 0 ? metaInfo.indices[childIndex - 1] : 0;
            const length = metaInfo.indices[childIndex] - offset;
            if ( length > 0 ) {
                const size = PointCloudBoxRenderObject.pointSize( render_stage, point_cloud, ppp );
                if ( !PointCloudBoxRenderObject.extendRange( range, offset, length, size, ppp,
                                                             debug_plugin !== undefined ) ) {
                    flush();
                    range.first = offset;
                    range.count = length;
                    range.size  = size;
                    range.ppp   = ppp;
                }
            }
        }
        flush();
    }
}


namespace PointCloudBoxRenderObject {

/** 1 回で描く点の並び ({@link PointCloudBoxRenderObject.extendRange}) */
export interface Range {
    first: number;
    count: number;
    size:  number;
    ppp:   number;
}

}


export default PointCloudBoxRenderObject;
