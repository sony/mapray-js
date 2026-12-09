import GeoMath, { Vector3, Vector4, Matrix } from "../GeoMath";
import Material, { registerBuiltinMaterial } from "../Material";
import Mesh, { MeshData } from "../Mesh";
import PointCloud from "../PointCloud";
import PointCloudDebugPipeline from "../PointCloudDebugPipeline";
import PointCloudMaterial, { mul_local_to_gocs } from "../PointCloudMaterial";
import RenderState from "../gpu/RenderState";
import Text from "../util/Text";
import Viewer from "../Viewer";

import type RenderStage from "../RenderStage";
import type RenderPass from "../gpu/RenderPass";
import type RenderPipeline from "../gpu/RenderPipeline";
import type UniformBufferFormat from "../gpu/UniformBufferFormat";


/**
 * 点群のデバッグ表示プラグイン
 *
 * {@link PointCloud.setDebugPlugin} で装着するとデバッグ表示と統計情報の収集が有効になる。
 * 装着しない限りデバッグ用の処理は一切実行されず、デバッグ用のマテリアルとシェーダも
 * 生成されない。
 *
 * ```typescript
 * const debug_plugin = new mapray.PointCloudDebugPlugin({ render_box: true });
 * point_cloud.setDebugPlugin( debug_plugin );
 * ```
 *
 * @experimental
 */
class PointCloudDebugPlugin {

    private _option: PointCloudDebugPlugin.Option;

    private _point_cloud?: PointCloud;

    private _statistics?: PointCloudDebugPlugin.Statistics;

    /** Box ごとのデバッグメッシュ。可視 Box の描画時に遅延生成される */
    private _meshes: WeakMap<PointCloud.Box, BoxMesh>;

    /** 一括破棄のために生存中のメッシュを保持する。`_meshes` は列挙できないため必要 */
    private _live_meshes: Set<Mesh>;

    /** 装着ごとに増える。ポストプロセスが自分の登録分かを判定するために使う */
    private _attach_seq: number;

    private _wire_material?: PointCloudDebugMaterial;

    private _face_material?: PointCloudDebugMaterial;


    constructor( option: PointCloudDebugPlugin.Option = {} )
    {
        this._option = { ...option };
        this._meshes = new WeakMap();
        this._live_meshes = new Set();
        this._attach_seq = 0;
        this._syncStatistics();
    }


    /**
     * 表示内容を設定する。指定したプロパティのみが上書きされる。
     */
    setOption( option: PointCloudDebugPlugin.Option ): void
    {
        this._option = { ...this._option, ...option };
        this._syncStatistics();
        this._disposeMeshes();
    }


    /**
     * 統計情報。{@link PointCloudDebugPlugin.Option.statistics_handler} が
     * 未設定の場合は `undefined`
     */
    get statistics(): PointCloudDebugPlugin.Statistics | undefined
    {
        return this._statistics;
    }


    /**
     * @internal
     */
    _attach( point_cloud: PointCloud ): void
    {
        // 1 つのプラグインが保持できる点群は 1 つ。別の点群へ付け替えられたときに
        // 旧所有元を残すと、旧点群の detach が新点群側のリスナーと統計を止める。
        this._point_cloud?.setDebugPlugin( undefined );

        this._point_cloud = point_cloud;
        point_cloud.addEventListener( "unload", this._onUnload );

        // 統計情報のフレーム境界。RenderStage をデバッグから独立させるため、
        // 描画ループではなく Viewer のポストプロセスで区切る。
        const seq = ++this._attach_seq;
        point_cloud.scene.viewer.addPostProcess( () => {
            if ( this._attach_seq !== seq ) return false;
            this._flushStatistics();
            return true;
        } );
    }


    /**
     * @internal
     */
    _detach(): void
    {
        this._point_cloud?.removeEventListener( "unload", this._onUnload );
        this._point_cloud = undefined;
        this._attach_seq++;

        this._disposeMeshes();

        this._wire_material?.dispose();
        this._wire_material = undefined;
        this._face_material?.dispose();
        this._face_material = undefined;
    }


    /**
     * デバッグメッシュを描画する
     *
     * マテリアルはディスクリプタを持つのでエンコーダに含まれる (WebGL2 / WebGPU とも)。点群のパスの
     * 中で呼ばれ、`RenderStage.point_cloud_pass` へ積む。
     *
     * @internal
     */
    _drawBox( box: PointCloud.Box, obj_to_clip: Matrix, render_stage: RenderStage ): void
    {
        if ( this._statistics ) {
            this._statistics.render_boxes++;
        }

        let mesh = this._meshes.get( box );
        // 点の分布は読み込み完了時に確定するため、その前後で作り直す
        if ( !mesh || mesh.loaded !== box.is_loaded ) {
            mesh = this._buildBoxMesh( box );
        }
        if ( !mesh.wire && !mesh.face ) return;

        const viewer = box.owner.scene.viewer;
        const color = STATUS_COLOR_TABLE.get( box.status ) as Vector4;
        const display_to_scene = render_stage.display_to_scene;

        if ( mesh.wire ) {
            const material = ( this._wire_material ??= new PointCloudDebugMaterial( viewer, false ) );
            render_stage.point_cloud_pass.encodeMesh( material, mesh.wire, DEBUG_MESH_STATE, () => {
                material.setParameters( obj_to_clip, box.gocs_center, color, display_to_scene, render_stage.height );
                return true;
            } );
        }
        if ( mesh.face ) {
            const material = ( this._face_material ??= new PointCloudDebugMaterial( viewer, true ) );
            render_stage.point_cloud_pass.encodeMesh( material, mesh.face, DEBUG_MESH_STATE, () => {
                material.setParameters( obj_to_clip, box.gocs_center, color, display_to_scene, render_stage.height );
                return true;
            } );
        }
    }


    /**
     * 点群のまとまり 1 つを描く直前に呼ばれる (描画ごとの uniform の記録の中)
     * @internal
     */
    _beforeDrawPoints( material: PointCloudMaterial, points_per_pixel: number, point_count: number ): void
    {
        if ( this._option.shader ) {
            // 記録中は `setFloat` が使えないので、マテリアルの uniform ブロック経由で送る
            material.setDebug( 0.5 / points_per_pixel );
        }
        if ( this._statistics ) {
            this._statistics.render_point_count += point_count;
        }
    }


    /**
     * デバッグシェーダを識別する接尾辞。シェーダプログラムのキャッシュキーに使われる。
     * @internal
     */
    _getShaderIdSuffix( is_scene: boolean ): string
    {
        return ( this._option.shader && is_scene ) ? "-DEBUG" : "";
    }


    /**
     * デバッグシェーダのフック (点の細かさのヒートマップ)
     *
     * 対応する WGSLも持つ。GLSL だけのフックは WebGPU でシェーダの合成が
     * 名前を挙げて落とす (`PointCloudMaterial.createWgslShader`)。
     *
     * @internal
     */
    _getShaderHooks( is_scene: boolean ): Material.ShaderHookOption[]
    {
        if ( !this._option.shader || !is_scene ) return [];

        return [{
            name: "point-cloud-debug",
            vs_decl: `uniform float u_debug;           // デバッグ用パラメータ(正の場合のみ有効)`,
            vs_injects: {
                getColor: {
                    transform: ( code: string ) => (`
                        if ( u_debug < 0.0 ) {
                            ${Text.indent1(code)}
                        }
                        else {
                            float alpha = min( 1.0, u_debug );
                            return vec3( alpha, 0.0, 1.0 - alpha );
                        }
                    `),
                },
            },
            vs_funcs_wgsl: [
                `fn mapray_pc_debug_color( a_color : vec3<f32> ) -> vec3<f32> {
                     if ( u_draw.u_debug < 0.0 ) {
                         return a_color;
                     }
                     let alpha = min( 1.0, u_draw.u_debug );
                     return vec3<f32>( alpha, 0.0, 1.0 - alpha );
                 }`,
            ],
            vs_injects_wgsl: {
                mapray_pc_color: {
                    override: `return mapray_pc_debug_color( a_color );`,
                },
            },
        }];
    }


    private _onUnload = ( event: PointCloud.Event ): void =>
    {
        this._disposeBoxMesh( event.box );
        if ( this._statistics ) {
            this._statistics.disposed_boxes++;
        }
    };


    private _syncStatistics(): void
    {
        const enabled = !!this._option.statistics_handler;
        if ( enabled === !!this._statistics ) return;
        this._statistics = enabled ? new PointCloudDebugPlugin.Statistics() : undefined;
    }


    /**
     * ツリー全体の統計を数え直してハンドラへ渡し、フレーム単位の値をリセットする
     */
    private _flushStatistics(): void
    {
        const statistics = this._statistics;
        const handler = this._option.statistics_handler;
        if ( !statistics || !handler || !this._point_cloud ) return;

        statistics.total_boxes = 0;
        statistics.total_point_count = 0;
        statistics.loading_boxes = 0;
        forEachBox( this._point_cloud.root, box => {
            statistics.total_boxes++;
            if ( box.vertex_length ) {
                statistics.total_point_count += box.vertex_length;
            }
            if ( box.status === PointCloud.Status.LOADING ) {
                statistics.loading_boxes++;
            }
        } );

        handler( statistics );

        statistics.render_boxes = 0;
        statistics.render_point_count = 0;
        statistics.disposed_boxes = 0;
    }


    private _disposeMeshes(): void
    {
        for ( const mesh of this._live_meshes ) {
            mesh.dispose();
        }
        this._live_meshes.clear();
        this._meshes = new WeakMap();
    }


    private _disposeBoxMesh( box: PointCloud.Box ): void
    {
        const mesh = this._meshes.get( box );
        if ( !mesh ) return;
        for ( const m of [ mesh.wire, mesh.face ] ) {
            if ( m ) {
                m.dispose();
                this._live_meshes.delete( m );
            }
        }
        this._meshes.delete( box );
    }


    /**
     * デバッグ表示用のメッシュを生成する
     */
    private _buildBoxMesh( box: PointCloud.Box ): BoxMesh
    {
        this._disposeBoxMesh( box );

        const mesh: BoxMesh = { loaded: box.is_loaded };
        const vertices: number[] = [];
        const indices:  number[] = [];
        const tindices: number[] = [];

        if ( this._option.render_box ) {
            /*
            *         4----------5
            *       .´:        .´|
            *     .´  :      .´  |
            *    0----------1    |
            *    |    6 - - |----7
            *    |  .´      |  .´
            *    |.´        |.´
            *    2----------3
            */
            for ( let i=0; i<PointCloud.CHILDREN_INDICES.length; i++) {
                vertices.push(
                    box.size * (2 * PointCloud.CHILDREN_INDICES[i][2] - 1),
                    box.size * (2 * PointCloud.CHILDREN_INDICES[i][1] - 1),
                    box.size * (2 * PointCloud.CHILDREN_INDICES[i][0] - 1)
                );
            }

            indices.push(
                0, 1, 1, 3, 3, 2, 2, 0,
                4, 5, 5, 7, 7, 6, 6, 4,
                0, 4, 1, 5, 3, 7, 2, 6,
            );

            tindices.push(
                0, 2, 1, 1, 2, 3,
                4, 5, 6, 7, 6, 5,
                0, 1, 4, 1, 5, 4,
                1, 3, 5, 3, 7, 5,
                3, 6, 7, 3, 2, 6,
                6, 2, 4, 2, 0, 4,
            );
        }

        if ( box.average && !isNaN( box.eigenVector[0][0] ) ) {
            if ( this._option.render_axis ) { // Render Normal
                let offset = vertices.length / 3;
                for ( let i=0; i<3; i++) {
                    const len = Math.max(0.2, box.eigenVectorLength[i]);
                    const ev = box.eigenVector[i];
                    for ( let j=0; j<3; j++ ) vertices.push( box.average[j] - len * ev[j] );
                    for ( let j=0; j<3; j++ ) vertices.push( box.average[j] + len * ev[j] );
                    indices.push( offset++, offset++ );
                }
            }

            if ( this._option.render_section ) {
                if ( box.level > 20 && box.vertex_length > 5000 && box.eigenVectorLength[0] < box.size * 0.2 ) { // = 10% = (2 * s) / 10
                    putSectionShapePoints( box, vertices, indices, tindices ); // Render Cross Section
                }
            }
            if ( this._option.render_ellipsoid ) {
                putVariancePoints( box, vertices, indices, tindices ); // Render Normal Ring
            }
        }

        const glenv = box.owner.glenv;
        if ( indices.length > 0 ) {
            mesh.wire = new Mesh( glenv, buildMeshData( "lines", vertices, indices ) );
            this._live_meshes.add( mesh.wire );
        }
        if ( tindices.length > 0 ) {
            mesh.face = new Mesh( glenv, buildMeshData( "triangles", vertices, tindices ) );
            this._live_meshes.add( mesh.face );
        }

        this._meshes.set( box, mesh );
        return mesh;
    }

}



namespace PointCloudDebugPlugin {



export interface Option {

    /** 点の解像度をヒートマップ表示する */
    shader?: boolean;

    /** Box の境界を表示する */
    render_box?: boolean;

    /** 点の分布の固有ベクトルを表示する */
    render_axis?: boolean;

    /** 点の分布を楕円体で表示する */
    render_ellipsoid?: boolean;

    /** 点の分布の断面を表示する */
    render_section?: boolean;

    /** 統計情報を受け取るハンドラ。装着中は毎フレーム呼ばれる */
    statistics_handler?: StatisticsHandler;

}



/**
 * 点群の統計情報。すべてフレーム単位の値。
 *
 * `render_` で始まる値は 1 フレーム内の全レンダリングステージ(ミラー描画を含む)の合計。
 */
export class Statistics {

    /** 描画された Box 数 */
    render_boxes: number = 0;

    /** 描画された点数 */
    render_point_count: number = 0;

    /** ツリー上に存在する Box 数 */
    total_boxes: number = 0;

    /** ツリー上に存在する点数 */
    total_point_count: number = 0;

    /** 読み込み中の Box 数 */
    loading_boxes: number = 0;

    /** 破棄された Box 数 */
    disposed_boxes: number = 0;

    /**
     * 描画した箱の内訳 (レベルごと)。`PointCloud.lod_debug` が真のときだけ
     * コレクタ (`PointCloudBoxCollector`) が埋める
     * @internal
     */
    lod?: { [level: number]: PointCloud.LodLevelStats };

}



export type StatisticsHandler = ( statistics: Statistics ) => void;



} // namespace PointCloudDebugPlugin



interface BoxMesh {
    wire?: Mesh;
    face?: Mesh;
    /** 生成時点の {@link PointCloud.Box.is_loaded} */
    loaded: boolean;
}



/**
 * Box の状態ごとのデバッグ表示色
 */
const STATUS_COLOR_TABLE = new Map<PointCloud.Status, Vector4>([
    [ PointCloud.Status.LOADED,     [0.0, 0.8, 1.0, 1.0] ],
    [ PointCloud.Status.DESTROYED,  [1.0, 0.0, 0.0, 1.0] ],
    [ PointCloud.Status.LOADING,    [1.0, 1.0, 0.0, 1.0] ],
    [ PointCloud.Status.NOT_LOADED, [0.0, 1.0, 0.0, 1.0] ],
]);



function buildMeshData( ptype: "lines" | "triangles", vertices: number[], indices: number[] ): MeshData
{
    return {
        vtype: [
            { name: "a_position", size: 3 }
        ],
        ptype,
        vertices,
        indices,
    };
}



function forEachBox( box: PointCloud.Box | undefined, callback: ( box: PointCloud.Box ) => void ): void
{
    if ( !box ) return;
    callback( box );
    for ( let i=0; i<8; i++ ) {
        forEachBox( box.getChild( i ), callback );
    }
}



const VARIANCE_POINTS_CACHE = (() => {
        const G = 6;
        const N = 12;
        const cos_ro: number[] = [];
        const sin_ro: number[] = [];
        const cos_th: number[] = [];
        const sin_th: number[] = [];
        for ( let j=0; j<=G; ++j ) {
            const ro = Math.PI * j / G;
            cos_ro[j] = Math.cos(ro);
            sin_ro[j] = Math.sin(ro);
        }
        for ( let i=0; i<=N; ++i ) {
            const th = 2 * Math.PI * i/N;
            cos_th[i] = Math.cos(th);
            sin_th[i] = Math.sin(th);
        }
        return {
            cos_ro, sin_ro,
            cos_th, sin_th,
            G, N,
        };
})();



function putVariancePoints( box: PointCloud.Box, vertices: number[], indices: number[], tindices: number[] ): void
{
    const offset = vertices.length / 3;
    const [ e1, e2, e3 ]  = box.eigenVector;
    const [ e1l, e2l, e3l ] = box.eigenVectorLength;
    const cache = VARIANCE_POINTS_CACHE;
    const G = cache.G;
    const N = cache.N;
    const putPoint = (ro: number, th: number, vs: number[]) => {
        const cos_ro = cache.cos_ro[ro];
        const sin_ro = cache.sin_ro[ro];
        const cos_th = cache.cos_th[th];
        const sin_th = cache.sin_th[th];
        vs.push(
            box.average[0] + sin_ro * (e2l * cos_th * e2[0] + e3l * sin_th * e3[0]) + e1l * cos_ro * e1[0],
            box.average[1] + sin_ro * (e2l * cos_th * e2[1] + e3l * sin_th * e3[1]) + e1l * cos_ro * e1[1],
            box.average[2] + sin_ro * (e2l * cos_th * e2[2] + e3l * sin_th * e3[2]) + e1l * cos_ro * e1[2]
        );
    };
    for ( let j=0; j<=G; ++j ) {
        for ( let i=0; i<=N; ++i ) {
            putPoint(j, i, vertices);
        }
    }
    for ( let j=0; j<G; ++j ) {
        for ( let i=0; i<N; ++i ) {
            const p = offset + j * (N+1) + i;
            indices.push( p, p+1, p, p+N+1 );
            tindices.push( p, p+1, p+N+1, p+N+1, p+1, p+N+2 );
        }
    }
}



function putSectionShapePoints( box: PointCloud.Box, vertices: number[], indices: number[], tindices: number[] ): void
{
    const offset = vertices.length / 3;
    const a = box.average;
    const e = box.eigenVector[0];
    const s = box.size;
    const l = Math.sqrt( e[0] * e[0] + e[1] * e[1] + e[2] * e[2] );
    const ue = [ e[0] / l, e[1] / l, e[2] / l ];
    const ps: number[][] = [];
    /*
      Compute Intersection(c) of Plane(a, ue) and Line(p, v)
            \             a: average point
             \   ue      ue: eigenVector (normal vector)
              a-¯¯        p: point
               \          v: vector
      p---> . . c         c = p + alpha v
          v      \
                  \               (a - p) ue
      |-------->|  \     alpha = ------------
        alpha v     \                v ue
    */
    const q = [];
    for ( let i=0; i<2; ++i ) {
        for ( let j=0; j<2; ++j ) {
            q.push(
                { p: [i>0?s:-s, j>0?s:-s,        0], v: [0, 0, s] },
                { p: [j>0?s:-s,        0, i>0?s:-s], v: [0, s, 0] },
                { p: [       0, i>0?s:-s, j>0?s:-s], v: [s, 0, 0] }
            );
        }
    }

    let isFirst = true;
    const n = [0, 0, 0];
    const t = [0, 0, 0];
    for ( let i=0; i<q.length; i++ ) {
        const p = q[i].p;
        const v = q[i].v;
        const alpha = ((a[0]-p[0])*ue[0] + (a[1]-p[1])*ue[1] + (a[2]-p[2])*ue[2]) / (v[0]*ue[0] + v[1]*ue[1] + v[2]*ue[2]);
        if (Math.abs(alpha) <= 1.0) {
            const c  = [p[0]+alpha*v[0], p[1]+alpha*v[1], p[2]+alpha*v[2]];
            const lp = [c[0]-a[0], c[1]-a[1], c[2]-a[2]];
            let angle;
            if ( isFirst ) {
                angle = 0;
                t[0] = ue[1]*lp[2]-ue[2]*lp[1];
                t[1] = ue[2]*lp[0]-ue[0]*lp[2];
                t[2] = ue[0]*lp[1]-ue[1]*lp[0];
                n[0] = t[1]*ue[2]-t[2]*ue[1];
                n[1] = t[2]*ue[0]-t[0]*ue[2];
                n[2] = t[0]*ue[1]-t[1]*ue[0];
                isFirst = false;
            }
            else {
                angle = Math.atan2(t[0]*lp[0]+t[1]*lp[1]+t[2]*lp[2], n[0]*lp[0]+n[1]*lp[1]+n[2]*lp[2]);
            }
            ps.push([...c, angle, lp[0],lp[1],lp[2], n[0]*lp[0]+n[1]*lp[1]+n[2]*lp[2], t[0]*lp[0]+t[1]*lp[1]+t[2]*lp[2]]);
        }
    }
    ps.sort((a, b) => a[3] - b[3]);
    for ( let i=0; i<ps.length; ++i ) {
        vertices.push(ps[i][0], ps[i][1], ps[i][2]);
        indices.push( offset + i );
        if (i==ps.length-1) indices.push( offset );
        else indices.push( offset + i + 1 );
        tindices.push( offset, offset + i );
        if ( i == ps.length - 1 ) tindices.push( offset );
        else tindices.push( offset+i + 1 );
    }
}



/**
 * デバッグメッシュのレンダーステート。点群と同じく深度を書き、バックフェースカリングは切る
 */
const DEBUG_MESH_STATE = new RenderState( {
    blend: null,
    depth_test: true,
    depth_write: true,
    depth_func: RenderState.CompareFunc.LESS_EQUAL,
    cull: RenderState.CullMode.NONE,
} );



/**
 * デバッグ表示用マテリアル
 *
 * ディスクリプタ ({@link PointCloudDebugPipeline}) を持つのでエンコーダに含まれる。
 */
class PointCloudDebugMaterial extends Material {

    private readonly _face: boolean;

    private readonly _color: Vector4;

    private readonly _local_to_clip: Matrix;


    /**
     * @param viewer - 所有者
     * @param face   - 面 (楕円体・断面) か。無ければ線 (箱・固有軸)
     */
    constructor( viewer: Viewer, face: boolean )
    {
        super( viewer.glenv );

        this._face = face;
        this._color = GeoMath.createVector4();
        this._local_to_clip = GeoMath.createMatrixf();
    }

    setParameters( obj_to_clip: Matrix, center: Vector3, color: Vector4, display_to_scene: number, viewport_height: number ): void
    {
        mul_local_to_gocs( obj_to_clip, center, this._local_to_clip );
        GeoMath.copyVector4( color, this._color );
        // シェーダが表示色をシーン値へ写す。送らないと既定値 0 で真っ黒になる
        this.sendUniforms( PointCloudDebugPipeline.DRAW_UNIFORMS, {
            u_obj_to_clip:      this._local_to_clip,
            u_color:            this._color,
            u_display_to_scene: display_to_scene,
            u_viewport_height:  viewport_height,
        } );
    }


    /** @internal */
    override get draw_uniforms(): UniformBufferFormat { return PointCloudDebugPipeline.DRAW_UNIFORMS; }


    /** @internal */
    protected override describePipeline( pass:         RenderPass,
                                         render_state: RenderState ): RenderPipeline.Option
    {
        return PointCloudDebugPipeline.option( pass, render_state, { face: this._face } );
    }
}



export default PointCloudDebugPlugin;


registerBuiltinMaterial( PointCloudDebugMaterial );
