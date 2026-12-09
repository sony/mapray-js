import FlakeBboxPipeline from "../FlakeBboxPipeline";
import FlakeMaterial from "../FlakeMaterial";
import GeoMath, { Vector2, Vector3 } from "../GeoMath";
import GeoPoint from "../GeoPoint";
import Mesh, { MeshData } from "../Mesh";

import type { Area } from "../AreaUtil";
import type FlakeMesh from "../FlakeMesh";
import type Globe from "../Globe";
import type RenderFlake from "../RenderFlake";
import type RenderStage from "../RenderStage";
import type Viewer from "../Viewer";
import type RenderPass from "../gpu/RenderPass";
import type RenderPipeline from "../gpu/RenderPipeline";
import RenderState from "../gpu/RenderState";
import type UniformBufferFormat from "../gpu/UniformBufferFormat";
import { registerBuiltinMaterial } from "../Material";


/**
 * 地表断片のデバッグ表示プラグイン
 *
 * {@link Globe.setDebugPlugin} で装着すると、指定した位置や領域に対応する
 * 地表断片の境界箱が表示される。装着しない限り描画処理は実行されず、専用の
 * マテリアルとシェーダも生成されない。
 *
 * ```typescript
 * const debug_plugin = new GlobeDebugPlugin( { geo_bbox: true } );
 * globe.setDebugPlugin( debug_plugin );
 * debug_plugin.addTargetPoint( geo_point );
 * ```
 *
 * @internal
 */
class GlobeDebugPlugin {

    private _option: GlobeDebugPlugin.Option;

    private _globe?: Globe;

    private _area_id_max: number;

    private _point_id_max: number;

    /** 境界箱を表示する領域 */
    private readonly _area_targets: Map<number, Area>;

    /** 境界箱を表示する基底タイル座標 */
    private readonly _point_targets: Map<number, Vector2>;

    /** 基底メッシュごとの境界箱メッシュ。Map の反復順を LRU として使う */
    private readonly _meshes: Map<FlakeMesh, BboxMeshes>;

    private _material?: FlakeBboxMaterial;


    constructor( option: GlobeDebugPlugin.Option = {} )
    {
        this._option        = { ...option };
        this._area_id_max   = 0;
        this._point_id_max  = 0;
        this._area_targets  = new Map();
        this._point_targets = new Map();
        this._meshes        = new Map();
    }


    /**
     * 表示内容を設定する。指定したプロパティのみが上書きされる。
     */
    setOption( option: GlobeDebugPlugin.Option ): void
    {
        this._option = { ...this._option, ...option };
    }


    /**
     * 指定した位置を含む地表断片の境界箱を表示する
     *
     * @param point - 境界箱を表示させる位置
     * @returns {@link removeTargetPoint} に渡す id
     */
    addTargetPoint( point: GeoPoint ): number
    {
        const globe = this._globe;
        if ( !globe ) {
            throw new Error( "GlobeDebugPlugin is not attached to a Globe" );
        }

        const id = this._point_id_max++;
        this._point_targets.set( id, globe.getTilePos( point ) );
        return id;
    }


    /**
     * 指定した領域に一致する地表断片の境界箱を表示する
     *
     * @param area - 境界箱を表示させる領域
     * @returns {@link removeTargetArea} に渡す id
     */
    addTargetArea( area: Area ): number
    {
        const id = this._area_id_max++;
        this._area_targets.set( id, { z: area.z, x: area.x, y: area.y } );
        return id;
    }


    removeTargetPoint( id: number ): void
    {
        this._point_targets.delete( id );
    }


    removeTargetArea( id: number ): void
    {
        this._area_targets.delete( id );
    }


    removeAllTargets(): void
    {
        this._area_targets.clear();
        this._point_targets.clear();
    }


    /**
     * @internal
     */
    _attach( globe: Globe ): void
    {
        this._globe?.setDebugPlugin( undefined );
        this._globe = globe;
    }


    /**
     * @internal
     */
    _detach(): void
    {
        this._globe = undefined;

        this._disposeMeshes();

        this._material?.dispose();
        this._material = undefined;
    }


    /**
     * 地表断片の境界箱を描画する
     *
     * @internal
     */
    _drawFlakeBbox( stage: RenderStage, rflake: RenderFlake, base_mesh: FlakeMesh ): void
    {
        const { gocs_bbox = false, geo_bbox = false } = this._option;
        if ( !gocs_bbox && !geo_bbox ) return;

        const flake = rflake.flake;
        if ( !this._isTarget( flake ) ) return;

        const meshes = this._getMeshes( flake, base_mesh );
        const material = this._material ?? ( this._material = new FlakeBboxMaterial( stage.viewer ) );

        const setParameters = () => material.setFlakeParameter( stage, rflake, base_mesh, 0 );
        if ( gocs_bbox ) {
            stage.ground_pass.encodeMesh( material, meshes.gocs, FLAKE_BBOX_STATE, setParameters );
        }
        if ( geo_bbox ) {
            stage.ground_pass.encodeMesh( material, meshes.geo, FLAKE_BBOX_STATE, setParameters );
        }
    }


    /**
     * 境界箱を表示する地表断片か
     */
    private _isTarget( flake: Globe.Flake ): boolean
    {
        // 描画中の地表断片ごとに呼ばれるので、対象が無い通常時にイテレータ確保と
        // Math.pow を踏まないようにする
        if ( this._area_targets.size === 0 && this._point_targets.size === 0 ) {
            return false;
        }

        for ( const area of this._area_targets.values() ) {
            if ( area.z === flake.z && area.x === flake.x && area.y === flake.y ) {
                return true;
            }
        }

        const size = Math.pow( 2, flake.z );
        for ( const tile_pos of this._point_targets.values() ) {
            const x = Math.floor( tile_pos[0] * size );
            const y = Math.floor( tile_pos[1] * size );
            if ( x === flake.x && y === flake.y ) {
                return true;
            }
        }

        return false;
    }


    private _getMeshes( flake: Globe.Flake, base_mesh: FlakeMesh ): BboxMeshes
    {
        const cached = this._meshes.get( base_mesh );
        if ( cached ) {
            this._meshes.delete( base_mesh );
            this._meshes.set( base_mesh, cached );
            return cached;
        }

        const meshes: BboxMeshes = {
            gocs: this._createGocsBboxMesh( flake, base_mesh ),
            geo:  this._createGeoBboxMesh( flake, base_mesh ),
        };

        this._meshes.set( base_mesh, meshes );

        if ( this._meshes.size > BBOX_MESH_CACHE_SIZE ) {
            const oldest = this._meshes.entries().next();
            if ( !oldest.done ) {
                const [key, value] = oldest.value;
                this._disposeBboxMeshes( value );
                this._meshes.delete( key );
            }
        }

        return meshes;
    }


    /**
     * GOCS 座標系における境界箱メッシュを作成
     */
    private _createGocsBboxMesh( flake: Globe.Flake, base_mesh: FlakeMesh ): Mesh
    {
        const offset = base_mesh.center;
        const min = flake.bbox_min;
        const max = flake.bbox_max;

        const vertices = [];
        for ( const z of [min[2], max[2]] ) {
            for ( const x of [min[0], max[0]] ) {
                for ( const y of [min[1], max[1]] ) {
                    vertices.push( x - offset[0], y - offset[1], z - offset[2] );
                }
            }
        }

        const indices = [
            0, 1, 1, 3, 3, 2, 2, 0,
            4, 5, 5, 7, 7, 6, 6, 4,
            0, 4, 1, 5, 3, 7, 2, 6,
        ];

        return new Mesh( flake.globe.glenv, makeLineMeshData( vertices, indices ) );
    }


    /**
     * 緯度, 経度, 高度における境界箱メッシュを作成
     */
    private _createGeoBboxMesh( flake: Globe.Flake, base_mesh: FlakeMesh ): Mesh
    {
        const offset = base_mesh.center;

        const vertices: number[] = [];
        const geo = new GeoPoint();
        const gp: Vector3 = GeoMath.createVector3();
        let min_idx  =  0;    // 0 * 4 * 3
        let base_idx = 12;    // 1 * 4 * 3
        let max_idx  = 24;    // 2 * 4 * 3
        vertices.length = 36; // 3 * 4 * 3

        for ( let i=0; i<4; i++ ) {
            const min_pos = flake.geo_bbox_min[i];
            const max_pos = flake.geo_bbox_max[i];

            vertices[min_idx++] = min_pos[0] - offset[0];
            vertices[min_idx++] = min_pos[1] - offset[1];
            vertices[min_idx++] = min_pos[2] - offset[2];

            // Add base_height points
            geo.setFromGocs( min_pos );
            geo.altitude = flake.base_height;
            geo.getAsGocs( gp );
            vertices[base_idx++] = gp[0] - offset[0];
            vertices[base_idx++] = gp[1] - offset[1];
            vertices[base_idx++] = gp[2] - offset[2];

            vertices[max_idx++] = max_pos[0] - offset[0];
            vertices[max_idx++] = max_pos[1] - offset[1];
            vertices[max_idx++] = max_pos[2] - offset[2];
        }

        const indices = [
            0, 1, 1, 3, 3, 2, 2, 0,
            4, 5, 5, 7, 7, 6, 6, 4,
            8, 9, 9, 11, 11, 10, 10, 8,
            0, 8, 1, 9, 3, 11, 2, 10,
        ];

        return new Mesh( flake.globe.glenv, makeLineMeshData( vertices, indices ) );
    }


    private _disposeMeshes(): void
    {
        for ( const meshes of this._meshes.values() ) {
            this._disposeBboxMeshes( meshes );
        }
        this._meshes.clear();
    }


    private _disposeBboxMeshes( meshes: BboxMeshes ): void
    {
        meshes.gocs.dispose();
        meshes.geo.dispose();
    }

}



interface BboxMeshes {
    gocs: Mesh;
    geo:  Mesh;
}



const BBOX_MESH_CACHE_SIZE = 32;



/** 地表断片の BBOX のレンダーステート。バックフェースカリングを切って描く */
const FLAKE_BBOX_STATE = new RenderState( {
    blend: null,
    cull: RenderState.CullMode.NONE,
    depth_func: RenderState.CompareFunc.LESS_EQUAL,
} );



/**
 * 境界箱の線分を描画するマテリアル
 */
class FlakeBboxMaterial extends FlakeMaterial {

    constructor( viewer: Viewer )
    {
        super( viewer );
    }

    override setFlakeParameter( stage:  RenderStage,
                                _rflake: RenderFlake,
                                mesh:   FlakeMesh,
                                _index: number ): boolean
    {
        this.setCommonParameter( stage, mesh );
        return true;
    }


    /** @internal */
    override get draw_uniforms(): UniformBufferFormat { return FlakeBboxPipeline.DRAW_UNIFORMS; }


    /** @internal */
    protected override describePipeline( pass:         RenderPass,
                                         render_state: RenderState ): RenderPipeline.Option
    {
        return FlakeBboxPipeline.option( pass, render_state );
    }

}



function makeLineMeshData( vertices: number[], indices: number[] ): MeshData
{
    return {
        vtype: [
            { name: "a_position", size: 3 }
        ],
        ptype: "lines",
        vertices,
        indices,
    };
}



namespace GlobeDebugPlugin {


/**
 * 表示内容
 *
 * @internal
 */
export interface Option {

    /**
     * GOCS 座標系における境界箱を表示する
     *
     * @defaultValue `false`
     */
    gocs_bbox?: boolean;

    /**
     * 緯度, 経度, 高度における境界箱を表示する
     *
     * @defaultValue `false`
     */
    geo_bbox?: boolean;

}


} // namespace GlobeDebugPlugin



export default GlobeDebugPlugin;


registerBuiltinMaterial( FlakeBboxMaterial );
