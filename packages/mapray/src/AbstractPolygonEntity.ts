import Entity from "./Entity";
import Primitive from "./Primitive";
import Mesh from "./Mesh";
import Scene from "./Scene";
import GeoMath, { Vector3, Matrix } from "./GeoMath";
import GeoPoint from "./GeoPoint";
import GeoRegion from "./GeoRegion";
import AltitudeMode from "./AltitudeMode";
import EntityRegion from "./EntityRegion";
import Triangulator from "./Triangulator";
import QAreaManager from "./QAreaManager";
import ConvexPolygon from "./ConvexPolygon";
import AreaUtil, { Area } from "./AreaUtil";
import RenderStage from "./RenderStage";
import DemSampler, { DemSamplerProvider } from "./DemSampler";

import EntityMaterial from "./EntityMaterial";
import { cfa_assert } from "./util/assertion";


/**
 * 多角形エンティティ
 */
abstract class AbstractPolygonEntity extends Entity {

    private _boundaries: AbstractPolygonEntity.Boundary[];

    private _position?: GeoPoint;

    /** @internal */
    protected _producer: AbstractPolygonEntity.PrimitiveProducer | AbstractPolygonEntity.FlakePrimitiveProducer;

    private _is_flake_mode: boolean;


    /**
     * @param scene  所属可能シーン
     * @param opts   オプション集合
     */
    constructor( scene: Scene, opts: AbstractPolygonEntity.Option = {} )
    {
        super( scene, opts );

        // 頂点管理
        this._boundaries = [];    // Boundary のリスト
        this._position   = undefined;  // 中央付近の GeoPoint

        this._stencil_flag = true;

        const { producer, is_flake_mode } = this.createProducer();
        this._producer = producer;
        this._is_flake_mode = is_flake_mode;

        this.setupAnimationBindingBlock();

        // 生成情報から設定
        if ( opts && opts.json ) {
            this._setupFieldByJson( opts.json );
        }
    }


    get boundaries(): AbstractPolygonEntity.Boundary[] {
        return this._boundaries;
    }

    override setRenderType( render_type: Entity.RenderType ): void
    {
        if( this._render_type !== render_type ){
            this._render_type = render_type;
            this._producer.onChangeExtruded();
        }
    }


    override setBakeTarget( bake_target: Entity.BakeTarget ): void
    {
        this._bake_target = bake_target;
        this._producer.onChangeProperty();
    }


    /** @internal */
    protected createProducer(): { producer: AbstractPolygonEntity.FlakePrimitiveProducer | AbstractPolygonEntity.PrimitiveProducer, is_flake_mode: boolean }
    {
        const is_flake_mode = this.altitude_mode === AltitudeMode.CLAMP;
        const producer = ( is_flake_mode ?
            new AbstractPolygonEntity.FlakePrimitiveProducer( this ):
            new AbstractPolygonEntity.PrimitiveProducer( this )
        );
        return { producer, is_flake_mode };
    }


    /** @internal */
    override getPrimitiveProducer()
    {
        return (!this._is_flake_mode) ? this._producer as AbstractPolygonEntity.PrimitiveProducer : undefined;
    }


    /** @internal */
    override getFlakePrimitiveProducer()
    {
        return (this._is_flake_mode) ? this._producer as AbstractPolygonEntity.FlakePrimitiveProducer : undefined;
    }



    /**
     */
    override onChangeAltitudeMode( _prev_mode: AltitudeMode )
    {
        const { producer, is_flake_mode } = this.createProducer();
        this._producer = producer;
        this._is_flake_mode = is_flake_mode;
        this._producer.onChangeBoundary();
    }


    /**
     * アニメーションの BindingBlock を初期化
     */
    protected setupAnimationBindingBlock()
    {
    }


    /**
     * 外側境界を追加
     *
     * points は [lon_0, lat_0, alt_0, lon_1, lat_1, alt_1, ...] のような形式で配列を与える。
     *
     * @param points  頂点の配列
     */
    addOuterBoundary( points: number[] ): AbstractPolygonEntity.Boundary
    {
        return this._addBoundary( points, false );
    }


    /**
     * 内側境界を追加
     *
     * points は [lon_0, lat_0, alt_0, lon_1, lat_1, alt_1, ...] のような形式で配列を与える。
     *
     * @param points  頂点の配列
     */
    addInnerBoundary( points: number[] ): AbstractPolygonEntity.Boundary
    {
        return this._addBoundary( points, true );
    }


    /**
     * 境界数を取得
     *
     * @experimental
     */
    getBoundaryCount(): number
    {
        return this._boundaries.length;
    }


    /**
     * 境界を取得
     *
     * @experimental
     */
    getBoundaryAt( index: number ): AbstractPolygonEntity.Boundary
    {
        return this._boundaries[index];
    }


    /**
     * 境界を削除
     *
     * @experimental
     */
    removeBoundary( boundary: AbstractPolygonEntity.Boundary ): boolean
    {
        const index = this._boundaries.indexOf( boundary );
        if ( index === -1 ) {
            return false;
        }
        this._boundaries.splice( index, 1 );

        // 境界の変更を通知
        this._producer.onChangeBoundary();
        return true;
    }


    /**
     * 境界を全て削除
     *
     * @experimental
     */
    removeAllBoundaries()
    {
        this._boundaries.length = 0;
        this._position = undefined;

        // 境界の変更を通知
        this._producer.onChangeBoundary();
    }


    /**
     * すべての頂点のバウンディングを算出
     *
     * @return バウンディング情報を持ったGeoRegion
     */
    override getBounds()
    {
        const region = new GeoRegion();
        for ( let bo of this._boundaries ) {
            region.addPointsAsArray( bo.points );
        }
        return region;
    }

    /**
     * 境界を追加
     *
     * addOuterBoundary(), addInnerBoundary() の実装である。
     *
     * @param points   頂点の配列
     * @param is_inner 内側の境界を示すかを示すフラグ
     *
     */
    private _addBoundary( points: number[], is_inner: boolean ): AbstractPolygonEntity.Boundary
    {
        const boundary = new AbstractPolygonEntity.Boundary( points, is_inner );
        this._boundaries.push( boundary );
        this._position = undefined;

        // 境界の変更を通知
        this._producer.onChangeBoundary();
        return boundary;
    }


    /**
     * 専用マテリアルを取得
     * @internal
     */
    protected abstract getMaterial( render_target: RenderStage.RenderTarget ): EntityMaterial;


    /**
     */
    private _setupFieldByJson( json: AbstractPolygonEntity.Json )
    {
        // json.boundaries
        for ( let boundary of json.boundaries ) {
            if ( boundary.type == "inner" ) {
                this.addInnerBoundary( boundary.points );
            }
            else {
                this.addOuterBoundary( boundary.points );
            }
        }
    }


    /**
     * 中央位置を取得
     *
     * 中央位置を計算して返す。多角形が存在しないときは null を返す。
     *
     * 中央位置が変化する可能性があるときは this._position にを null を設定すること。
     *
     * 入力: this._boundaries
     *
     * @return 中央位置 (高度は 0) または null
     */
    private _getPosition(): GeoPoint | undefined
    {
        if ( this._position !== undefined ) {
            // キャッシュさている値を返す
            return this._position;
        }

        if ( this._boundaries.length == 0 ) {
            // 多角形が存在しない
            return undefined;
        }

        var min_lon =  Number.MAX_VALUE;
        var max_lon = -Number.MAX_VALUE;
        var min_lat =  Number.MAX_VALUE;
        var max_lat = -Number.MAX_VALUE;

        for ( let bo of this._boundaries ) {
            let count  = bo.num_points;
            let points = bo.points;

            for ( let i = 0; i < count; ++i ) {
                var lon = points[3*i    ];
                var lat = points[3*i + 1];

                if ( lon < min_lon ) min_lon = lon;
                if ( lon > max_lon ) max_lon = lon;
                if ( lat < min_lat ) min_lat = lat;
                if ( lat > max_lat ) max_lat = lat;
            }
        }

        this._position = new GeoPoint( (min_lon + max_lon) / 2,
                                       (min_lat + max_lat) / 2 );

        return this._position;
    }


    /**
     * すべての境界の頂点数の合計を取得
     */
    private _countNumPointsOnBoundaries()
    {
        let num_points = 0;

        for ( let bo of this._boundaries ) {
            num_points += bo.num_points;
        }

        return num_points;
    }


    /**
     * 結合された境界点列を取得
     * @return 結合された境界点列
     */
    private _getCombinedBoundaryPoints(): Float64Array
    {
        let points = new Float64Array( 3 * this._countNumPointsOnBoundaries() );
        let offset = 0;

        for ( let bo of this._boundaries ) {
            points.set( bo.points, offset );
            offset += 3 * bo.num_points;
        }

        return points;
    }


    /**
     * 結合された 2D 境界点列を取得 (高度なし)
     *
     * @return 結合された 2D 境界点列
     */
    private _getCombinedBoundary2DPoints(): Float64Array
    {
        let dst_points = new Float64Array( 2 * this._countNumPointsOnBoundaries() );
        let di = 0;

        for ( let bo of this._boundaries ) {
            let src_size   = 3 * bo.num_points;
            let src_points = bo.points;
            for ( let si = 0; si < src_size; si += 3 ) {
                dst_points[di++] = src_points[si    ];
                dst_points[di++] = src_points[si + 1];
            }
        }

        return dst_points;
    }


    /**
     * 三角形リストを生成
     *
     * this.entity._boundaries を三角形に変換してリストを返す。ただし変換に失敗したときは null を返す。
     *
     * @return 三角形リストまたは null
     */
    private _createTriangles(): Uint32Array | undefined
    {
        let src_points     = this._getCombinedBoundary2DPoints();
        let num_src_points = this._countNumPointsOnBoundaries();
        if ( num_src_points < 3 ) return undefined;

        // 境界を登録
        let triangulator = new Triangulator( src_points, 0, 2, num_src_points );
        let index = 0;

        for ( let bo of this._boundaries ) {
            let num_indices = bo.num_points;
            let indices     = new Uint32Array( num_indices );
            for ( let i = 0; i < num_indices; ++i ) {
                indices[i] = index++;
            }
            triangulator.addBoundary( indices );
        }

        try {
            // 変換を実行
            return triangulator.run();
        }
        catch ( e ) {
            // 変換に失敗
            if ( e instanceof Error ) {
                console.error( e.message );
            }
            else {
                console.error( e );
            }
            return undefined;
        }
    }


    /**
     * 三角形リストを生成
     * @experimental
     */
    getTriangleIndices(): number[] | undefined {
        const arr = this._createTriangles();
        if ( !arr ) {
            return undefined;
        }
        return Array.from( arr );
    }

}



namespace AbstractPolygonEntity {



export interface Option extends Entity.Option {
    json?: AbstractPolygonEntity.Json;
}



export interface Json extends Entity.Json {
    color?: Vector3;

    opacity?: number;

    boundaries: BoundaryJson[];

    extruded_height?: number;
}


export interface BoundaryJson {
    type?: "inner";

    num_points: number;

    points: number[];
}


/**
 * Producer がプリミティブに設定するプロパティのうち、基底クラスが書き込むもの
 *
 * @internal
 */
export interface PrimitiveProperties {
    render_type: Entity.RenderType;
    bake_target: Entity.BakeTarget;
    /** 地表に貼る producer だけが設定する */
    clamp_mode?: boolean;
}


/**
 * AbstractPolygonEntity の PrimitiveProducer
 *
 * @internal
 */
export class PrimitiveProducer extends Entity.PrimitiveProducer {

    protected _status: Status;

    protected _triangles?: Uint32Array;  // 三角形リスト (Uint32Array)

    protected _transform: Matrix;

    protected _pivot: Vector3;

    protected _bbox: [ min: Vector3, max: Vector3 ];

    protected _primitive?: Primitive;

    protected _pickPrimitive?: Primitive;

    private _render_type: Entity.RenderType;

    protected _properties: AbstractPolygonEntity.PrimitiveProperties;


    /**
     * @param entity
     */
    constructor( entity: AbstractPolygonEntity )
    {
        super( entity );

        this._status    = Status.INVALID;

        // プリミティブの要素
        this._transform  = GeoMath.setIdentity( GeoMath.createMatrix() );
        this._pivot      = GeoMath.createVector3();
        this._bbox       = [GeoMath.createVector3(),
                            GeoMath.createVector3()];
        this._properties = {
            render_type: entity.render_type,
            bake_target: entity.bake_target,
        };

        this._render_type = entity.render_type;
    }


    getEntity(): AbstractPolygonEntity {
        return super.getEntity() as AbstractPolygonEntity;
    }


    /**
     */
    override createRegions()
    {
        let owner = this.getEntity();

        if ( this._status === Status.INVALID ) {
            // 多角形なし、または三角形に変換できなかったとき
            return [];
        }

        // 正常な多角形のとき

        var region = new EntityRegion();

        for ( let bo of owner.boundaries ) {
            region.addPoints( bo.points, 0, 3, bo.num_points );
        }

        // @ts-ignore
        region.addPoint( owner._getPosition() );

        return [region];
    }


    /**
     */
    override onChangeElevation( _regions: EntityRegion[] )
    {
        if ( this._status === Status.NORMAL ) {
            this._status = Status.MESH_DIRTY;
        }
    }


    private _createPrimitive(): Primitive {
        const entity = this.getEntity();
        // @ts-ignore for accessing protected method
        const material = entity.getMaterial( RenderStage.RenderTarget.SCENE );
        const primitive = new Primitive( entity.scene.glenv, null, material, this._transform );
        primitive.pivot      = this._pivot;
        primitive.bbox       = this._bbox;
        primitive.properties = this._properties;
        return this._primitive = primitive;
    }


    private _createPickPrimitive(): Primitive {
        const entity = this.getEntity();
        // @ts-ignore for accessing protected method
        const pickMaterial = entity.getMaterial( RenderStage.RenderTarget.RID );
        const pickPrimitive = new Primitive( entity.scene.glenv, null, pickMaterial, this._transform );
        pickPrimitive.pivot      = this._pivot;
        pickPrimitive.bbox       = this._bbox;
        pickPrimitive.properties = this._properties;
        return this._pickPrimitive = pickPrimitive;;
    }


    /**
     *
     */
    override getPrimitives( stage: RenderStage )
    {
        const primitive = this._primitive ?? this._createPrimitive();
        const pickPrimitive = this._pickPrimitive ?? this._createPickPrimitive();
        if ( this._status === Status.INVALID ) {
            // 多角形なし、または三角形に変換できなかったとき
            return [];
        }
        else if ( this._status === Status.TRIANGLE_DIRTY ) {
            // @ts-ignore
            this._triangles = this.getEntity()._createTriangles();
            if ( this._triangles === undefined ) {
                // 多角形の三角形化に失敗
                this._disposePrimitiveMesh( primitive, pickPrimitive );
                this._status = Status.INVALID;
                return [];
            }
            this._updatePrimitiveMesh( primitive, pickPrimitive );
        }
        else if ( this._status === Status.MESH_DIRTY ) {
            this._updatePrimitiveMesh( primitive, pickPrimitive );
        }
        // @TODO: 複数の状態が持てるように _status を修正する予定です。
        else if ( this._status === Status.MATERIAL_DIRTY ) {
            // @ts-ignore
            this._triangles = this.getEntity()._createTriangles();
            if ( this._triangles === undefined ) {
                // 多角形の三角形化に失敗
                this._disposePrimitiveMesh( primitive, pickPrimitive );
                this._status = Status.INVALID;
                return [];
            }
            const entity = this.getEntity();
            // @ts-ignore for accessing protected method
            const material = entity.getMaterial( RenderStage.RenderTarget.SCENE );
            // @ts-ignore for accessing protected method
            const pickMaterial = entity.getMaterial( RenderStage.RenderTarget.RID );
            primitive.material = material;
            pickPrimitive.material = pickMaterial;
            this._updatePrimitiveMesh( primitive, pickPrimitive );
        }
        // @TODO

        // updatePrimitiveProperties が onChangeMaterial で MATERIAL_DIRTY に戻すことがあるので、NORMAL はその前に設定する。
        this._status = Status.NORMAL;
        this.updatePrimitiveProperties();

        return stage.getRenderTarget() === RenderStage.RenderTarget.SCENE ? [primitive] : [pickPrimitive];
    }


    /**
     * 押し出しモードが変更されたことを通知
     */
    onChangeExtruded()
    {
        if ( this._status === Status.NORMAL ) {
            this._status = Status.MESH_DIRTY;
        }
    }


    /**
     * プロパティが変更されたことを通知
     */
    onChangeProperty()
    {
        // することなし
    }


    /**
     * 境界が変更されたことを通知
     */
    onChangeBoundary()
    {
        this._status    = Status.TRIANGLE_DIRTY;
        this._triangles = undefined;
        this.needToCreateRegions();
    }


    /**
     * マテリアルが変更されたことを通知
     */
    onChangeMaterial(): void
    {
        this._status = Status.MATERIAL_DIRTY;
    }


    /**
     * プリミティブの更新
     *
     * - 入力:
     *   - this.entity
     *   - this._triangles
     * - 出力:
     *   - this._transform
     *   - this._pivot
     *   - this._bbox
     *   - this._primitive.mesh
     */
    protected _updatePrimitiveMesh( primitive: Primitive, pickPrimitive: Primitive )
    {
        const entity = this.getEntity();
        // @ts-ignore
        let src_points = entity._getCombinedBoundaryPoints();
        // @ts-ignore
        let num_points = entity._countNumPointsOnBoundaries();
        let triangles = this._triangles as Uint32Array;
        // 側面は境界の点の並びから組むので、押し出したポリゴンでは上面を差し替えない。
        // @ts-ignore
        if ( ( entity._extruded_height ?? 0.0 ) === 0.0 ) {
            const surface = this.subdivideTopSurface( src_points, triangles );
            if ( surface ) {
                src_points = surface.points;
                num_points = surface.points.length / 3;
                triangles  = surface.triangles;
            }
        }
        // @ts-ignore
        const position = entity._getPosition() as GeoPoint;
        const origin = position.getAsGocs( GeoMath.createVector3() );
        const cb_data = new BoundaryConbiner( entity, src_points, num_points, origin );

        // プリミティブの更新
        //   primitive.transform
        //   primitive.pivot
        //   primitive.bbox
        this._updateTransformPivotBBox( cb_data );

        const vertices = this._createVertices( cb_data );
        const indices = this._createIndices( cb_data, triangles );

        // メッシュ生成
        var mesh_data = {
            vtype: [
                { name: "a_position", size: 3 },
                { name: "a_normal",   size: 3 },
                { name: "a_uv",       size: 2 },
            ],
            vertices: vertices,
            indices:  indices,
        };

        this.onUpdatePrimitiveMesh( vertices, indices, NORMAL_VERTEX_SIZE, cb_data.origin );

        var mesh = new Mesh( this.getEntity().scene.glenv, mesh_data );
        this._disposePrimitiveMesh( primitive, pickPrimitive );

        // メッシュ設定
        primitive.mesh = mesh;
        pickPrimitive.mesh = mesh;
    }


    private _disposePrimitiveMesh( primitive: Primitive, pickPrimitive: Primitive )
    {
        if ( primitive.mesh ) {
            primitive.mesh.dispose();
        }
        if ( pickPrimitive.mesh ) {
            pickPrimitive.mesh.dispose();
        }
    }


    /**
     * メッシュを作り直したときに呼ばれる口。既定では何もしない。
     *
     * @param _vertices  頂点配列。各頂点の先頭 3 要素が _origin を原点とする位置
     * @param _indices   三角形のインデックス配列
     * @param _stride    1 頂点あたりの要素数
     * @param _origin    _vertices の原点 (GOCS)
     */
    protected onUpdatePrimitiveMesh( _vertices: Float32Array, _indices: Uint32Array, _stride: number, _origin: Vector3 ): void
    {
    }


    /**
     * 押し出していない上面の三角形を差し替える口。
     *
     * 既定では差し替えない。返す頂点は、元の境界の点を先頭に同じ順で残すこと。
     *
     * @param _points     境界の点 [経度, 緯度, 高さ, ...]
     * @param _triangles  上面の三角形
     * @returns 差し替える頂点と三角形。差し替えないなら undefined
     */
    protected subdivideTopSurface( _points: Float64Array, _triangles: Uint32Array ): { points: Float64Array, triangles: Uint32Array } | undefined
    {
        return undefined;
    }


    /**
     * プリミティブの更新
     *
     * ```
     * 出力:
     *   this._transform
     *   this._pivot
     *   this._bbox
     * ```
     *
     * @param {BoundaryConbiner} cb_data  入力データ
     */
    protected _updateTransformPivotBBox( cb_data: BoundaryConbiner )
    {
        // 変換行列の更新
        let transform = this._transform;
        transform[12] = cb_data.origin[0];
        transform[13] = cb_data.origin[1];
        transform[14] = cb_data.origin[2];

        // 統計
        let xmin = Number.MAX_VALUE;
        let ymin = Number.MAX_VALUE;
        let zmin = Number.MAX_VALUE;

        let xmax = -Number.MAX_VALUE;
        let ymax = -Number.MAX_VALUE;
        let zmax = -Number.MAX_VALUE;

        // [cb_data.upper, cb_data.lower]
        let points_array = [cb_data.upper];
        if ( cb_data.lower ) {
            points_array.push( cb_data.lower );
        }

        for ( let j = 0; j < points_array.length; ++j ) {
            let points = points_array[j];
            for ( let i = 0; i < cb_data.num_points; ++i ) {
                let b = 3 * i;
                let x = points[b    ];
                let y = points[b + 1];
                let z = points[b + 2];

                if ( x < xmin ) { xmin = x; }
                if ( y < ymin ) { ymin = y; }
                if ( z < zmin ) { zmin = z; }

                if ( x > xmax ) { xmax = x; }
                if ( y > ymax ) { ymax = y; }
                if ( z > zmax ) { zmax = z; }
            }
        }

        // 中心点
        let pivot = this._pivot;
        pivot[0] = (xmin + xmax) / 2;
        pivot[1] = (ymin + ymax) / 2;
        pivot[2] = (zmin + zmax) / 2;

        // 境界箱
        let bbox  = this._bbox;
        let bmin = bbox[0];
        let bmax = bbox[1];
        bmin[0] = xmin;
        bmin[1] = ymin;
        bmin[2] = zmin;
        bmax[0] = xmax;
        bmax[1] = ymax;
        bmax[2] = zmax;
    }


    /**
     * 頂点配列の生成
     *
     * 生成される形式は [Px, Py, Pz, Nx, Ny, Nz, ...] のような形で、それぞれの座標はローカル座標系になる。
     * 配列の頂点データは 2 つの領域で分かれ、上面ポリゴンの頂点配列(S1) → 側面ポリゴンの頂点配列(S2) の順序で格納される。
     * ただし cb_data.lower == null のとき、配列は S1 部分しか設定されない。
     *
     * S1 は cb_data.upper に対応する頂点データが同じ順序で格納される。
     *
     * S2 は cb_data.num_points 個の四角形に対する頂点データが順番に並んでいる。
     * 各四角形の頂点データは 左下、右下、左上、右上 の順序で格納されている。
     *
     * 入力: this.entity._boundaries
     *
     * @param cb_data  入力データ
     *
     * @return Mesh 用の頂点配列
     */
    protected _createVertices( cb_data: BoundaryConbiner ): Float32Array
    {
        const fpv = NORMAL_VERTEX_SIZE;  // 1頂点データあたりの float 数

        const s1_num_floats = fpv * cb_data.num_points;                          // 上面のデータサイズ
        const s2_num_floats = cb_data.lower ? fpv * (4*cb_data.num_points) : 0;  // 側面のデータサイズ
        const s3_num_floats = cb_data.lower ? s1_num_floats : 0;                 // 底面のデータサイズ

        let vertices = new Float32Array( s1_num_floats + s2_num_floats + s3_num_floats );

        // 上面の法線を取得
        let unormal = GeoMath.normalize3( cb_data.origin, GeoMath.createVector3() );

        // 上面の頂点データ
        for ( let i = 0; i < cb_data.num_points; ++i ) {
            let b  = 3 * i;
            let px = cb_data.upper[b];
            let py = cb_data.upper[b + 1];
            let pz = cb_data.upper[b + 2];

            let vi = fpv * i;
            vertices[vi    ] = px;  // a_position.x
            vertices[vi + 1] = py;  // a_position.y
            vertices[vi + 2] = pz;  // a_position.z
            setVec3ToArray( unormal, vertices, vi + 3 );  // a_normal
        }

        // 側面の頂点データ
        if ( cb_data.lower ) {
            let p00 = GeoMath.createVector3();  // 左下位置
            let p10 = GeoMath.createVector3();  // 右下位置
            let p01 = GeoMath.createVector3();  // 左上位置
            let p11 = GeoMath.createVector3();  // 右上位置
            let snormal = GeoMath.createVector3();  // 側面の法線

            let beg_i = 0;  // bo の最初の頂点のインデックス

            for ( let bo of this.getEntity().boundaries ) {
                let end_i = beg_i + bo.num_points;  // bo の最後の頂点のインデックス + 1

                for ( let i = beg_i; i < end_i; ++i ) {
                    let i0 = i;
                    let i1 = (i + 1 < end_i) ? i + 1 : beg_i;

                    // 四隅の位置を取得
                    let b0 = 3 * i0;
                    let b1 = 3 * i1;
                    setArrayToVec3( cb_data.lower, b0, p00 );
                    setArrayToVec3( cb_data.lower, b1, p10 );
                    setArrayToVec3( cb_data.upper, b0, p01 );
                    setArrayToVec3( cb_data.upper, b1, p11 );

                    // 側面の法線を取得
                    setTriangleNormal( p00, p10, p01, snormal );

                    // 四隅の頂点データを設定
                    let vi = s1_num_floats + 4*fpv*i;
                    setVec3ToArray( p00,     vertices, vi     );  // a_position
                    setVec3ToArray( snormal, vertices, vi + 3 );  // a_normal
                    vi += fpv;
                    setVec3ToArray( p10,     vertices, vi     );  // a_position
                    setVec3ToArray( snormal, vertices, vi + 3 );  // a_normal
                    vi += fpv;
                    setVec3ToArray( p01,     vertices, vi     );  // a_position
                    setVec3ToArray( snormal, vertices, vi + 3 );  // a_normal
                    vi += fpv;
                    setVec3ToArray( p11,     vertices, vi     );  // a_position
                    setVec3ToArray( snormal, vertices, vi + 3 );  // a_normal
                }

                beg_i = end_i;
            }
        }

        if ( cb_data.lower ) {
            const bnormal = GeoMath.scale3( -1.0, unormal, GeoMath.createVector3() );

            // 底面の頂点データ
            for ( let i = 0; i < cb_data.num_points; ++i ) {
                let b  = 3 * i;
                let px = cb_data.lower[b];
                let py = cb_data.lower[b + 1];
                let pz = cb_data.lower[b + 2];

                let vi = s1_num_floats + s2_num_floats + fpv * i;
                vertices[vi    ] = px;  // a_position.x
                vertices[vi + 1] = py;  // a_position.y
                vertices[vi + 2] = pz;  // a_position.z
                setVec3ToArray( bnormal, vertices, vi + 3 );  // a_normal
            }
        }

        return vertices;
    }


    /**
     * インデックス配列の生成
     *
     * 入力: this._triangles
     *
     * @param cb_data  入力データ
     * @return インデックス配列
     */
    protected _createIndices( cb_data: BoundaryConbiner, triangles: Uint32Array = this._triangles as Uint32Array ): Uint32Array
    {
        // 頂点の並びは _createVertices() を参照

        let num_upper_triangles = triangles.length / 3;
        let num_side_triangles  = cb_data.lower ? 2 * cb_data.num_points : 0;
        let num_bottom_triangles  = cb_data.lower ? num_upper_triangles : 0;

        let indices = new Uint32Array( 3 * (num_upper_triangles + num_side_triangles + num_bottom_triangles) );

        // 前半に上面のポリゴンを設定
        indices.set( triangles );

        // 側面のポリゴンを設定
        if ( cb_data.lower ) {
            let num_quads = cb_data.num_points;
            let   ioffset = 3 * num_upper_triangles;  // indices 内の現在の四角形のオフセット
            let   voffset = cb_data.num_points;       // 頂点配列内の現在の四角形のオフセット

            for ( let i = 0; i < num_quads; ++i, ioffset += 6, voffset += 4 ) {
                // 左下三角形
                indices[ioffset    ] = voffset;
                indices[ioffset + 1] = voffset + 1;
                indices[ioffset + 2] = voffset + 2;
                // 右上三角形
                indices[ioffset + 3] = voffset + 2;
                indices[ioffset + 4] = voffset + 1;
                indices[ioffset + 5] = voffset + 3;
            }
        }

        // 底面のポリゴンを設定
        if ( cb_data.lower ) {
            const len =  triangles.length / 3;
            const voffset = cb_data.num_points + 4 * cb_data.num_points;
            for ( let i = 0; i < len; ++i ) {
                indices[ (num_upper_triangles + num_side_triangles + i) * 3 + 0 ] = triangles[ i * 3 + 0 ] + voffset;
                indices[ (num_upper_triangles + num_side_triangles + i) * 3 + 1 ] = triangles[ i * 3 + 2 ] + voffset;
                indices[ (num_upper_triangles + num_side_triangles + i) * 3 + 2 ] = triangles[ i * 3 + 1 ] + voffset;
            }
        }

        return indices;
    }


    /**
     * プリミティブのプロパティを更新
     *
     * 入力: this.entity
     * 出力: this._properties
     */
    protected updatePrimitiveProperties()
    {
        let owner = this.getEntity();
        let props = this._properties;

        props.render_type = owner.render_type
        props.bake_target = owner.bake_target;
    }

}


/**
 * AbstractPolygonEntity の FlakePrimitiveProducer
 *
 * @internal
 */
export class FlakePrimitiveProducer extends Entity.FlakePrimitiveProducer {

    protected _properties?: AbstractPolygonEntity.PrimitiveProperties;

    private _material_map: Map<RenderStage.RenderTarget, object>;

    private _area_manager: PolygonAreaManager;

    /**
     * @param entity
     */
    constructor( entity: AbstractPolygonEntity ) {
        super( entity );

        this._material_map = new Map<RenderStage.RenderTarget, object>();
        this._properties   = undefined;
        this._area_manager = new PolygonAreaManager( entity );
    }


    getEntity(): AbstractPolygonEntity {
        return super.getEntity() as AbstractPolygonEntity;
    }


    /**
     *
     */
    override getAreaStatus( area: Area ): Entity.AreaStatus
    {
        return this._area_manager.getAreaStatus( area );
    }


    /**
     */
    override createMesh( area: Area, dpows: [number, number], sampler_provider: DemSamplerProvider ): Mesh | null
    {
        // ConvexPolygon の配列、または Entity.AreaStatus.FULL
        let polygons = this._area_manager.getAreaContent( area );
        // createMesh() は PARTIAL か FULL の領域でしか呼ばれない
        cfa_assert( polygons !== Entity.AreaStatus.EMPTY );

        let msize = Math.PI * Math.pow( 2, 1 - area.z );
        let x_min = area.x * msize - Math.PI;
        let y_min = Math.PI - (area.y + 1) * msize;
        const x_max = x_min + msize;
        const y_max = y_min + msize;

        const is_prism = this.getEntity().render_type === Entity.RenderType.BAKE;

        let div_x, div_y;
        if ( is_prism ) {
            const div_value = area.z <= 6  ? 8 :
                              area.z <= 8  ? 4 :
                              area.z <= 12 ? 2 : 1;
            div_x = div_value;
            div_y = div_value;
        }
        else {
            div_x = 1 << dpows[0];
            div_y = 1 << dpows[1];
        }

        // サブメッシュの配列を生成
        let submeshes = this._createSubmeshes( x_min, y_min,
                                               x_max, y_max,
                                               div_x, div_y,
                                               polygons );

        const vertices = this._createVertices( submeshes, area, dpows, sampler_provider, x_min, y_min, x_min + msize, y_min + msize );
        this._computeSlopeNormals( vertices, area, dpows, sampler_provider );
        const indices =  this._createIndices( submeshes );

        // メッシュ生成
        let mesh_data = {
            vtype: [
                { name: "a_position", size: 3 },
                { name: "a_normal",   size: 3 },
                { name: "a_uv",       size: 2 },
                { name: "a_height",   size: 1 },
            ],
            vertices: vertices,
            indices:  indices
        };

        if ( is_prism ) {
            const lon_min = x_min / GeoMath.DEGREE;
            const lat_min = GeoMath.gudermannian( y_min ) / GeoMath.DEGREE;
            const lon_max = x_max / GeoMath.DEGREE;
            const lat_max = GeoMath.gudermannian( y_max ) / GeoMath.DEGREE;

            const northEast = new GeoPoint( lon_max, lat_max );
            const southWest = new GeoPoint( lon_min, lat_min );

            // @ToDo: fix this
            // const height_range = {
            //     min: dem.height_min,
            //     max: dem.height_max + Globe.getArcHeight( northEast, southWest ),
            // };
            const height_range = {
                min: 0.0,
                max: 1.0,
            };

            const prism_data = this.getPrismData( vertices, indices, area, height_range, submeshes );
            mesh_data.vtype.push( {name: "a_top_or_bottom", size: 1} )
            mesh_data.vertices = prism_data.prism_vert;
            mesh_data.indices = prism_data.prism_indices;
        }

        const mesh = new Mesh( this.getEntity().scene.glenv, mesh_data );
        mesh.polygons = polygons;
        mesh.bounds = [ x_min, y_min, msize, msize ];
        return mesh;
    }


    protected _computeSlopeNormals( vertices: Float32Array,
                                    area: Area,
                                    dpows: [number, number],
                                    sampler_provider: DemSamplerProvider ): void
    {
    }


    /**
     *
     */
    override getMaterialAndProperties( stage: RenderStage )
    {
        if ( this._material_map.size === 0 ) {
            RenderStage.ListOfRenderTarget.forEach( renderTarget => {
                // @ts-ignore
                this._material_map.set( renderTarget, this.getEntity().getMaterial( renderTarget ) );
            } );
        }
        this.updatePrimitiveProperties();
        return {
            material:     this._material_map.get( stage.getRenderTarget() ),
            properties:   this._properties,
        };
    }


    /**
     * プリミティブのプロパティを更新
     *
     * 入力: this.entity
     * 出力: this._properties
     */
    protected updatePrimitiveProperties()
    {
        const owner = this.getEntity();
        this._properties = Object.assign( this._properties ?? {}, {
            render_type: owner.render_type,
            bake_target: owner.bake_target,
            clamp_mode:  owner.altitude_mode === AltitudeMode.CLAMP,
        } );
    }


    /**
     * 押し出しモードが変更されたことを通知
     */
    onChangeExtruded()
    {
        // flake_mode なので押し出しモードは関係ない
        this._area_manager.notifyForUpdateContent();
        this.notifyForUpdate();
    }


    /**
     * プロパティが変更されたことを通知
     */
    onChangeProperty()
    {
        this._properties = undefined;
    }


    /**
     * 境界が変更されたことを通知
     */
    onChangeBoundary()
    {
        this._area_manager.notifyForUpdateContent();
        this.notifyForUpdate();
    }


    /**
     * マテリアルが変更されたことを通知
     */
    onChangeMaterial(): void
    {
        this._material_map.clear();
    }


    /**
     * 頂点配列を生成
     *
     * @param submeshes
     * @param area
     * @param dpows
     * @param sampler_provider
     */
    private _createVertices( submeshes: Submesh[], area: Area, dpows: [number, number], sampler_provider: DemSamplerProvider, x_min: number, y_min: number, x_max: number, y_max: number ): Float32Array
    {
        let  origin = AreaUtil.getCenter( area, GeoMath.createVector3() );
        let sampler = sampler_provider.newSampler( area.z + Math.max( dpows[0], dpows[1] ) );

        // 頂点配列を生成
        let num_vertices = 0;
        for ( let smesh of submeshes ) {
            num_vertices += smesh.getNumVertices();
        }
        const vertices = new Float32Array( FLAKE_NORMAL_VERTEX_SIZE * num_vertices );

        // 頂点配列に座標を書き込む
        let offset = 0;
        for ( let smesh of submeshes ) {
            offset = smesh.addVertices( origin, sampler, vertices, offset, x_min, y_min, x_max, y_max );
        }

        return vertices;
    }


    /**
     * インデックス配列を生成
     *
     * @param submeshes
     */
    private _createIndices( submeshes: Submesh[] ): Uint32Array
    {
        // インデックス配列を生成
        let num_triangles = 0;
        for ( let smesh of submeshes ) {
            num_triangles += smesh.getNumTriangles();
        }
        let indices = new Uint32Array( 3 * num_triangles );

        // インデックス配列にインデックスを書き込む
        let voffset = 0;
        let ioffset = 0;
        for ( let smesh of submeshes ) {
            ioffset = smesh.addIndices( voffset, indices, ioffset );
            voffset += smesh.getNumVertices();
        }

        return indices;
    }


    /**
     * サブメッシュの配列を生成
     *
     * polygons は領域と交差する ConvexPolygon の配列である。ただし領域が多角形で覆われているときは
     * Entity.AreaStatus.FULL になる場合がある。
     *
     * @param x_min  領域の最小 x 座標
     * @param y_min  領域の最小 y 座標
     * @param x_max  領域の最大 x 座標
     * @param y_max  領域の最大 y 座標
     * @param div_x  領域の x 方向の分割数
     * @param div_y  領域の y 方向の分割数
     * @param polygons
     *
     * @return サブメッシュの配列
     */
    private _createSubmeshes( x_min: number, y_min: number, x_max: number, y_max: number, div_x: number, div_y: number, polygons: ((ConvexPolygon[])|Entity.AreaStatus.FULL) ): Submesh[]
    {
        if ( polygons === Entity.AreaStatus.FULL ) {
            // 領域内は多角形に覆われている
            return [ new RectSubmesh( x_min, y_min, x_max, y_max, div_x, div_y ) ];
        }
        else if ( polygons.length == 0 ) {
            // 領域内に多角形は無い
            return [];
        }
        else if ( div_x == 1 && div_y == 1 ) {
            // これ以上分割できないので切り取り多角形を返す
            const t1 = [x_min, y_min, x_max, y_min, x_min, y_max];  // 左下三角形
            const t2 = [x_min, y_max, x_max, y_min, x_max, y_max];  // 右上三角形

            const m1 = this._create_clipped_polygons_submeshes( t1, polygons, x_min, y_min, x_max, y_max );
            const m2 = this._create_clipped_polygons_submeshes( t2, polygons, x_min, y_min, x_max, y_max );
            return m1.concat( m2 );
        }
        else if ( div_x >= div_y ) {
            // 左右分割
            const msize = (x_max - x_min) / 2;
            const div_w = div_x / 2;

            const m1 = this._create_submeshes_sp( x_min,         y_min, x_min + msize, y_max, div_w, div_y, polygons );
            const m2 = this._create_submeshes_sp( x_min + msize, y_min, x_max,         y_max, div_w, div_y, polygons );
            return m1.concat( m2 );
        }
        else {
            // 上下分割
            const msize = (y_max - y_min) / 2;
            const div_w = div_y / 2;

            const m1 = this._create_submeshes_sp( x_min, y_min,         x_max, y_min + msize, div_x, div_w, polygons );
            const m2 = this._create_submeshes_sp( x_min, y_min + msize, x_max, y_max,         div_x, div_w, polygons );
            return m1.concat( m2 );
        }
    }


    /**
     * サブメッシュの配列を生成
     *
     * _createSubmeshes() との違いは polygons に Entity.AreaStatus.FULL を指定できない。
     * また、polygons には領域の外側の多角形が含まれている可能性がある。
     *
     * @param x_min  領域の最小 x 座標
     * @param y_min  領域の最小 y 座標
     * @param x_max  領域の最大 x 座標
     * @param y_max  領域の最大 y 座標
     * @param div_x  領域の x 方向の分割数
     * @param div_y  領域の y 方向の分割数
     * @param polygons
     *
     * @return サブメッシュの配列
     */
    private _create_submeshes_sp( x_min: number, y_min: number, x_max: number, y_max: number, div_x: number, div_y: number, polygons: ConvexPolygon[] ): Submesh[]
    {
        // 領域を凸多角形に変換
        let area_rect = ConvexPolygon.createByRectangle( x_min, y_min, x_max, y_max );

        let selected_polygons: ConvexPolygon[] | Entity.AreaStatus = [];

        for ( let polygon of polygons ) {
            if ( polygon.includes( area_rect ) ) {
                // polygon は area_rect を覆う
                // つまり area_rect は全体の多角形に覆われている
                selected_polygons = Entity.AreaStatus.FULL;
                break;
            }

            try {
                if ( area_rect.hasIntersection( polygon ) ) {
                    // 領域と交差しているので polygon 追加
                    selected_polygons.push( polygon );
                }
            }
            catch ( e ) {
                // polygon の交差判定に失敗したときは polygon は無いことにする
            }
        }

        return this._createSubmeshes( x_min, y_min, x_max, y_max, div_x, div_y, selected_polygons );
    }


    /**
     * 凸多角形のサブメッシュの配列を生成
     *
     * area_triangle の三角形で src_polygons の凸多角形を切り取り、それらの切り取られた凸多角形に対応する
     * PolygonsSubmesh インスタンスの配列を生成する。
     *
     * arit = Area Right Isosceles Triangle (領域直角二等辺三角形)
     *
     * @param arit_coords   領域の三角形座標配列 (左下または右上の三角形)
     * @param src_polygons  切り取り対象の凸多角形の配列
     *
     * @return PolygonsSubmesh の配列
     */
    private _create_clipped_polygons_submeshes( arit_coords: number[], src_polygons: ConvexPolygon[], x_min: number, y_min: number, x_max: number, y_max: number ): PolygonsSubmesh[]
    {
        let area_polygon = new ConvexPolygon( arit_coords );

        let clipped_polygons = [];

        for ( let polygon of src_polygons ) {
            try {
                let clipped = area_polygon.getIntersection( polygon );
                if ( clipped !== null ) {
                    clipped_polygons.push( clipped );
                }
            }
            catch ( e ) {
                // polygon の切り抜きに失敗したときは polygon の切り抜きは返さない
            }
        }

        if ( clipped_polygons.length > 0 ) {
            const entity = this.getEntity();
            return [ new PolygonsSubmesh( arit_coords, clipped_polygons ) ];
        }
        else {
            return [];
        }
    }

    /**
     *
     * 作成されたsubmeshクラスが持つ情報を基に頂点配列とインデックス配列から三角形情報を取り出す
     * 取り出した情報を基に新たに三角柱にした頂点配列とインデックス配列を返す。
     *
     * @param vertices  上面のみの頂点配列
     * @param indices   上面のみのインデックス配列
     * @param area      エリア
     * @param flake_area flakeの四隅の情報を持つ配列
     * @param submeshes 上面のメッシュ情報のリスト
     *
     * @return 立体用の頂点配列とインデックス配列
     */
    private getPrismData(vertices: Float32Array, indices: Uint32Array, area: Area, height_range: { min: number, max: number }, submeshes: Submesh[] | RectSubmesh[] | PolygonsSubmesh[])
    {
        const num_triangles = indices.length / 3;
        const origin = AreaUtil.getCenter( area, GeoMath.createVector3() );
        const fpv = FLAKE_PRISM_VERTEX_SIZE;  // 1頂点データあたりの float 数

        const prism_vert = new Float32Array( indices.length * 6 * fpv );
        const prism_indices =  new Uint32Array( num_triangles * 24 ); //三角柱の頂点数 = 24;

        let num_prism_indices_offset = 0;
        let num_prism_vertices_offset = 0;

        let num_vertices_offset = 0;
        let num_indices_offset = 0;

        let i_offset = 0;

        for( const submesh of submeshes ) {
            const sub_num_triangles = submesh.getNumTriangles();
            const sub_num_vertices = submesh.getNumVertices();
            const sub_num_indices = sub_num_triangles * 3;

            //作成した頂点配列とインデックス配列から情報を取り出す
            const positions = this._getPositions( vertices, origin, sub_num_vertices, num_vertices_offset );
            const triangles = this._getTriangles( indices, sub_num_indices, num_indices_offset );

            //取り出した情報を基に立体形状にした頂点番号とインデックス配列を作成する
            for ( let i = 0; i < sub_num_triangles; i++ ) {
                const idx = i * 3;

                const triangle_pos = new Float64Array( 3 * 3 );

                const first  = triangles[idx  ] * 3;
                const second = triangles[idx+1] * 3;
                const third  = triangles[idx+2] * 3;

                //triangleの番号に合った頂点を取得
                triangle_pos[0] = positions[ first   ];
                triangle_pos[1] = positions[ first+1 ];
                triangle_pos[2] = positions[ first+2 ];

                triangle_pos[3] = positions[ second   ];
                triangle_pos[4] = positions[ second+1 ];
                triangle_pos[5] = positions[ second+2 ];

                triangle_pos[6] = positions[ third   ];
                triangle_pos[7] = positions[ third+1 ];
                triangle_pos[8] = positions[ third+2 ];

                //立体形状の情報を取得
                const cb_data = new BoundaryConbiner( this.getEntity(), triangle_pos, 3, origin, height_range );
                const prism_triangle_vert = this._createVerticesForPrism( cb_data );
                prism_vert.set( prism_triangle_vert, num_prism_vertices_offset );

                const triangle = new Uint32Array( 3 );
                triangle[0] = i_offset;
                triangle[1] = i_offset + 1;
                triangle[2] = i_offset + 2;

                const prism_triangle_indices = this._createIndicesForPrism( cb_data, triangle, i_offset );
                prism_indices.set( prism_triangle_indices, num_prism_indices_offset );

                num_prism_vertices_offset += prism_triangle_vert.length;
                num_prism_indices_offset += prism_triangle_indices.length;

                i_offset += prism_triangle_vert.length / fpv;
            }

            num_vertices_offset += sub_num_vertices;
            num_indices_offset += sub_num_indices;
        }

        return { prism_vert, prism_indices };
    }

    /**
     * 立体用の頂点配列を作成
     *
     * @param cb_data 立体の情報
     *
     * @return 頂点配列
     */
    protected _createVerticesForPrism( cb_data: BoundaryConbiner ): Float32Array
    {
        const fpv = FLAKE_PRISM_VERTEX_SIZE;  // 1頂点データあたりの float 数

        const s1_num_floats = fpv * cb_data.num_points;      // 上面のデータサイズ
        const s2_num_floats = fpv * (4*cb_data.num_points);  // 側面のデータサイズ
        const s3_num_floats = s1_num_floats;                 // 底面のデータサイズ

        const vertices = new Float32Array( s1_num_floats + s2_num_floats + s3_num_floats );

        // 上面の法線を取得
        const upper_normal = GeoMath.normalize3( cb_data.origin, GeoMath.createVector3() );

        // 上面の頂点データ
        for ( let i = 0; i < cb_data.num_points; ++i ) {
            const b  = 3 * i;
            const px = cb_data.upper[b];
            const py = cb_data.upper[b + 1];
            const pz = cb_data.upper[b + 2];

            const vi = fpv * i;
            vertices[vi    ] = px;  // a_position.x
            vertices[vi + 1] = py;  // a_position.y
            vertices[vi + 2] = pz;  // a_position.z
            setVec3ToArray( upper_normal, vertices, vi + 3 );  // a_normal
            vertices[vi + 9] = 0.0;                     // a_top_or_bottom
        }

        // 側面の頂点データ
        if ( cb_data.lower ) {
            const p00 = GeoMath.createVector3();  // 左下位置
            const p10 = GeoMath.createVector3();  // 右下位置
            const p01 = GeoMath.createVector3();  // 左上位置
            const p11 = GeoMath.createVector3();  // 右上位置
            const side_normal = GeoMath.createVector3();  // 側面の法線

            for ( let i = 0; i < cb_data.num_points; ++i ) {
                const i0 = i;
                const i1 = (i + 1 < cb_data.num_points ) ? i + 1 : 0;

                // 四隅の位置を取得
                const b0 = 3 * i0;
                const b1 = 3 * i1;
                setArrayToVec3( cb_data.lower, b0, p00 );
                setArrayToVec3( cb_data.lower, b1, p10 );
                setArrayToVec3( cb_data.upper, b0, p01 );
                setArrayToVec3( cb_data.upper, b1, p11 );

                // 側面の法線を取得
                setTriangleNormal( p00, p10, p01, side_normal );

                // 四隅の頂点データを設定
                let vi = s1_num_floats + 4*fpv*i;
                setVec3ToArray( p00,     vertices, vi     );  // a_position
                setVec3ToArray( side_normal, vertices, vi + 3 );  // a_normal
                vertices[ vi + 9 ] = 1.0;                     // a_top_or_bottom

                vi += fpv;
                setVec3ToArray( p10,     vertices, vi     );  // a_position
                setVec3ToArray( side_normal, vertices, vi + 3 );  // a_normal
                vertices[ vi + 9 ] = 1.0;                     // a_top_or_bottom

                vi += fpv;
                setVec3ToArray( p01,     vertices, vi     );  // a_position
                setVec3ToArray( side_normal, vertices, vi + 3 );  // a_normal
                vertices[ vi + 9 ] = 0.0;                     // a_top_or_bottom

                vi += fpv;
                setVec3ToArray( p11,     vertices, vi     );  // a_position
                setVec3ToArray( side_normal, vertices, vi + 3 );  // a_normal
                vertices[ vi + 9 ] = 0.0;                     // a_top_or_bottom
            }
        }

        if ( cb_data.lower ) {
            const bottom_normal = GeoMath.scale3( -1.0, upper_normal, GeoMath.createVector3() );

            // 底面の頂点データ
            for ( let i = 0; i < cb_data.num_points; ++i ) {
                const b  = 3 * i;
                const px = cb_data.lower[b];
                const py = cb_data.lower[b + 1];
                const pz = cb_data.lower[b + 2];

                const vi = s1_num_floats + s2_num_floats + fpv * i;
                vertices[vi    ] = px;  // a_position.x
                vertices[vi + 1] = py;  // a_position.y
                vertices[vi + 2] = pz;  // a_position.z
                setVec3ToArray( bottom_normal, vertices, vi + 3 );  // a_normal
                vertices[vi + 9] = 1.0;                     // a_top_or_bottom
            }
        }

        return vertices;
    }

    /**
     * 立体用のインデックスを作成
     *
     * @param cb_data 立体の情報
     * @param in_triangles 上面のインデックス配列
     * @param idx_offset 頂点番号のオフセット
     *
     * @return 頂点配列
     */
    protected _createIndicesForPrism( cb_data: BoundaryConbiner, in_triangles: Uint32Array, idx_offset: number ): Uint32Array
    {
        const triangles = in_triangles;

        const num_upper_triangles  = triangles.length / 3;
        const num_side_triangles   = 2 * cb_data.num_points;
        const num_bottom_triangles = num_upper_triangles;

        const indices = new Uint32Array( 3 * (num_upper_triangles + num_side_triangles + num_bottom_triangles )  );

        // 前半に上面のポリゴンを設定
        indices.set( triangles );

        // 側面のポリゴンを設定
        const num_quads = cb_data.num_points;
        let   i_offset =  num_upper_triangles * 3;        // indices 内の現在の四角形のオフセット
        let   v_offset = cb_data.num_points + idx_offset; // 頂点配列内の現在の四角形のオフセット

        for ( let i = 0; i < num_quads; ++i, i_offset += 6, v_offset += 4 ) {
            // 左下三角形
            indices[i_offset    ] = v_offset;
            indices[i_offset + 1] = v_offset + 1;
            indices[i_offset + 2] = v_offset + 2;
            // 右上三角形
            indices[i_offset + 3] = v_offset + 2;
            indices[i_offset + 4] = v_offset + 1;
            indices[i_offset + 5] = v_offset + 3;
        }

        // 底面のポリゴンを設定
        const triangle_len =  num_bottom_triangles;
        const v_offset2 = cb_data.num_points + 4 * cb_data.num_points;
        for ( let i = 0; i < triangle_len; ++i ) {
            indices[ (num_upper_triangles + num_side_triangles + i) * 3 + 0 ] = triangles[ i * 3 + 0 ] + v_offset2;
            indices[ (num_upper_triangles + num_side_triangles + i) * 3 + 1 ] = triangles[ i * 3 + 2 ] + v_offset2;
            indices[ (num_upper_triangles + num_side_triangles + i) * 3 + 2 ] = triangles[ i * 3 + 1 ] + v_offset2;
        }

        return indices;
    }

    /**
     * 頂点配列から位置情報を取り出す
     *
     * @param in_vertices 上面の頂点配列
     * @param origin flakeの原点
     * @param num_vertices 頂点数
     * @param offset 頂点のオフセット
     *
     * @return 上面の位置情報の配列
     */
    private _getPositions( in_vertices: Float32Array, origin: Vector3, num_vertices: number, offset: number ): number[]
    {
        const positions: number[] = [];

        let geo = new GeoPoint();
        for( let i = 0; i < num_vertices; i++ ) {
            const idx = ( offset + i ) * FLAKE_NORMAL_VERTEX_SIZE;
            const x = in_vertices[idx];
            const y = in_vertices[idx+1];
            const z = in_vertices[idx+2];

            geo.setFromGocs([x + origin[0], y + origin[1], z + origin[2] ]);
            positions.push( geo.longitude, geo.latitude, geo.altitude );
        }

        return positions;
    }

    /**
     * index配列から頂点番号を取り出す
     *
     * @param in_indices 上面の頂点配列
     * @param num_indices 頂点番号の数
     * @param offset 頂点番号のオフセット
     *
     * @return 上面のインデックス配列
     */
    private _getTriangles( in_indices: Uint32Array, num_indices: number, offset: number ): Uint32Array
    {
        const triangles: number[] = [];
        let min =  in_indices[ offset ];
        for( let i = 0; i < num_indices; i++ ) {
            if (  in_indices[ offset + i ] < min ) min = in_indices[ offset + i ];
        }

        for( let i = 0; i < num_indices; i++ ) {
            triangles.push( in_indices[ offset + i ] - min );
        }

        return new Uint32Array(triangles);
    }
}


/**
 * 多角形の境界
 *
 * 多角形の1つの境界を表現する。
 * 外側境界のときは反時計回り、内側境界のときは時計回りで格納される。
 */
export class Boundary {

    private _points: Float64Array;

    private _num_points: number;


    /**
     * points は addOuterBoundary(), addInnerBoundary() と同じ形式である。
     *
     * @param points    境界の頂点データ
     * @param is_inner  内側境界か？
     */
    constructor( points: number[], is_inner: boolean )
    {
        let num_points = Math.floor( points.length / 3 );

        this._points     = new Float64Array( 3 * num_points );
        this._num_points = num_points;

        let is_ccw = Boundary.isCCW( points, num_points );

        let si;
        let si_step;

        if ( (!is_inner && is_ccw) || (is_inner && !is_ccw) ) {
            // 順方向
            si      = 0;
            si_step = 3;
        }
        else {
            // 逆方向
            si      = 3 * (num_points - 1);
            si_step = -3;
        }

        // 内部の配列にコピー
        for ( let i = 0; i < num_points; ++i ) {
            this._points[3*i    ] = points[si    ];
            this._points[3*i + 1] = points[si + 1];
            this._points[3*i + 2] = points[si + 2];
            si += si_step;
        }
    }


    /**
     * 頂点座標の配列
     */
    get points(): Float64Array { return this._points; }


    /**
     * 頂点数
     */
    get num_points(): number { return this._num_points; }


    /**
     * 境界は反時計回りか？
     *
     * @param points  境界の頂点データ
     *
     * @return 反時計回りのとき true, それ以外のとき false
     */
    static isCCW( points: number[], num_points: number ): boolean
    {
        // 頂上の点、同じ高さなら左側優先
        let top_i = 0;
        let top_x = -Number.MAX_VALUE;
        let top_y = -Number.MAX_VALUE;

        for ( let i = 0; i < num_points; ++i ) {
            let x = points[3*i    ];
            let y = points[3*i + 1];
            if ( (y > top_y) || (y == top_y && x < top_x)) {
                top_i = i;
                top_x = x;
                top_y = y;
            }
        }

        // top の前方の点
        let next_i = (top_i == num_points - 1) ? 0 : top_i + 1;
        let next_x = points[3*next_i    ];
        let next_y = points[3*next_i + 1];

        // top の後方の点
        let prev_i = (top_i == 0) ? num_points - 1 : top_i - 1;
        let prev_x = points[3*prev_i    ];
        let prev_y = points[3*prev_i + 1];

        // prev と next は top より下または同じ高さだが、少なくともどちらか一方は top より下になる
        // またエッジは交差しないことが前提なので、2 つのエッジの内角は 0 度より大きく 180 度未満になる
        // したがって a, b の行列式が正のとき反時計回り、それ以外のとき時計回り
        let ax = next_x - top_x;
        let ay = next_y - top_y;
        let bx = prev_x - top_x;
        let by = prev_y - top_y;

        return ax*by - bx*ay > 0;
    }

}


/**
 * 境界線データを結合
 *
 * - pe._bounaries に対応する上頂点と底頂点の LOCS 平坦化配列を取得する。
 * - pe._extruded_height === 0 のときは lower に null を設定する。
 *
 * ```
 * プロパティ:
 *   origin: Vector3       // LOCS の原点位置 (GOCS)
 *   num_points: number    // upper の頂点数
 *   upper: Float64Array   // 上頂点 (LOCS, 順序は pe._bounaries.points の連結)
 *   lower: Float64Array   // 底頂点 (LOCS, 順序は upper と同じ, nullable)
 * ```
 *
 * @internal
 */
class BoundaryConbiner {

    origin: Vector3;

    upper: Float64Array;

    lower: Float64Array | null;

    num_points: number;


    /**
     * 入力:
     *   pe.viewer
     *   pe.altitude_mode
     *   pe._extruded_height
     *   pe._bounaries
     *
     * @param pe 呼び出し側のポリゴンエンティティ
     */
    constructor( pe: AbstractPolygonEntity, src_points: Float64Array, num_points: number, origin: Vector3, height_range?: { min: number, max: number } )
    {
        /*
        pe._extruded_height !== 0             == 0    
                                                      
                    ---  _.-*---*._        _.-*---*._ 
        upper_points    *-_      _-*      *-_      _-*
                    --- |  *----*  |         *----*   
                        |  |    |  |                  
                    --- |  |    |  |                  
        lower_points    *-_|    |_-*         (null)   
                    ---    *----*                     
        */
        let        viewer = pe.scene.viewer;
        let altitude_mode = pe.altitude_mode;
        let render_type = pe.render_type;

        let base_points = Float64Array.from( src_points );

        if ( altitude_mode === AltitudeMode.RELATIVE ) {
            // @ts-ignore
            let elevation = viewer.getElevation( pe._getPosition() );
            for ( let i = 0; i < num_points; ++i ) {
                let ai = 3 * i + 2;
                base_points[ai] +=  elevation;
            }
        }

        let upper_points = null;
        let lower_points = null;
        // @ts-ignore
        const extruded_height = pe._extruded_height ?? 0.0;

        if ( altitude_mode === AltitudeMode.CLAMP ) {
            upper_points = base_points;

            if ( !height_range ) {
                const globe = pe.scene.viewer.globe;
                height_range = globe.findRegionHeightsWithArcHeight( pe.getBounds() ) ?? { min: -1000.0, max: 10000.0 }; // @ToDo: check
            }

            lower_points = Float64Array.from( src_points );
            for ( let i = 0; i < num_points; ++i ) {
                let ai = 3 * i + 2;
                lower_points[ai] = height_range.min;
                upper_points[ai] = height_range.max + extruded_height;
            }
        }
        else { // altitude_mode === AltitudeMode.ABSOLUTE || altitude_mode === AltitudeMode.RELATIVE
            if ( extruded_height !== 0 ) {
                lower_points = base_points;
                upper_points = Float64Array.from( src_points );
                for ( let i = 0; i < num_points; ++i ) {
                    let ai = 3 * i + 2;
                    upper_points[ai] = lower_points[ai] + extruded_height;
                }
            }
            else {
                upper_points = base_points;
                if ( render_type === Entity.RenderType.BAKE ) {
                    lower_points = base_points;
                }
            }
        }

        // LOCS 平坦化配列
        let upper_ocs_points = GeoPoint.toGocsArray( upper_points, num_points,
                                                      new Float64Array( 3 * num_points ) );
        for ( let i = 0; i < num_points; ++i ) {
            let d = 3 * i;
            upper_ocs_points[d    ] -= origin[0];
            upper_ocs_points[d + 1] -= origin[1];
            upper_ocs_points[d + 2] -= origin[2];
        }

        let lower_ocs_points = null;
        if ( lower_points ) {
            // ASSERT: lower_points != null
            lower_ocs_points = GeoPoint.toGocsArray( lower_points, num_points,
                                                      new Float64Array( 3 * num_points ) );
            for ( let i = 0; i < num_points; ++i ) {
                let d = 3 * i;
                lower_ocs_points[d    ] -= origin[0];
                lower_ocs_points[d + 1] -= origin[1];
                lower_ocs_points[d + 2] -= origin[2];
            }
        }

        // プロパティを設定
        this.origin     = origin;
        this.num_points = num_points;
        this.upper      = upper_ocs_points;
        this.lower      = lower_ocs_points;
    }

}


/**
 * 多角形の領域管理
 *
 * @internal
 */
export class PolygonAreaManager extends QAreaManager<ConvexPolygon[]> {

    private _entity: AbstractPolygonEntity;

    /**
     * @param {mapray.} entity  管理対象のエンティティ
     */
    constructor( entity: AbstractPolygonEntity )
    {
        super();

        this._entity = entity;
    }


    /**
     */
    override getInitialContent()
    {
        // @ts-ignore
        let     src_indices = this._entity._createTriangles() || [];
        let num_src_indices = src_indices.length;

        // @ts-ignore
        let src_coords = this._entity._getCombinedBoundary2DPoints();
        let    content = [] as ConvexPolygon[];

        for ( let si = 0; si < num_src_indices; si += 3 ) {
            let i0 = src_indices[si    ];
            let i1 = src_indices[si + 1];
            let i2 = src_indices[si + 2];
            this._add_polygon_to_array( src_coords, i0, i1, i2, content );
        }

        return content;
    }


    /**
     */
    override createAreaContent( min_x: number, min_y: number, msize: number, parent_content: ConvexPolygon[] )
    {
        // 単位球メルカトルでの領域に変換
        const x_area_min = Math.PI * min_x;
        const y_area_min = Math.PI * min_y;
        const x_area_max = Math.PI * (min_x + msize);
        const y_area_max = Math.PI * (min_y + msize);

        // 領域を凸多角形に変換
        const area_rect = ConvexPolygon.createByRectangle( x_area_min, y_area_min,
                                                           x_area_max, y_area_max );

        let content = [];  // ConvexPolygon の配列

        for ( let polygon of parent_content ) {

            if ( polygon.includes( area_rect ) ) {
                // polygon は area_rect を覆う
                // つまり area_rect は全体の多角形に覆われている
                return Entity.AreaStatus.FULL;
            }

            try {
                if ( area_rect.hasIntersection( polygon ) ) {
                    // 領域と交差しているので polygon 追加
                    content.push( polygon );
                }
            }
            catch ( e ) {
                // polygon の交差判定に失敗したときは polygon は無いことにする
            }
        }

        return (content.length > 0) ? content : Entity.AreaStatus.EMPTY;
    }


    /**
     * 三角形を凸多角形として追加
     *
     * @param src_coords  入力頂点の座標配列 (経緯度)
     * @param si0         三角形の頂点 0
     * @param si1         三角形の頂点 1
     * @param si2         三角形の頂点 2
     * @param dst_polygons  出力先の ConvexPolygon 配列
     */
    private _add_polygon_to_array( src_coords: Float64Array, si0: number, si1: number, si2: number, dst_polygons: ConvexPolygon[] )
    {
        const Degree = GeoMath.DEGREE;
        const RAngle = Math.PI / 2;  // 直角
        const TwoPI  = 2 * Math.PI;  // 2π

        // 三角形の頂点座標配列 (単位球メルカトル座標系) を作成
        let vertices: number[] = [];
        let mx_min_1 = Number.MAX_VALUE;  // オフセット処理前の最小 mx 座標

        for ( let si of [si0, si1, si2] ) {
            let lon = src_coords[2*si    ] * Degree;
            let lat = src_coords[2*si + 1] * Degree;

            if ( Math.abs( lat ) >= RAngle ) {
                // 緯度の絶対値が RAngle 以上の頂点が存在する三角形は除外
                // ※ まだ検討していないので、とりあえずの処置
                return;
            }

            let mx = lon;
            let my = GeoMath.invGudermannian( lat );

            vertices.push( mx );
            vertices.push( my );

            mx_min_1 = Math.min( mx, mx_min_1 );
        }

        // mx_min_2: mx 座標が mx_min_1 だった頂点のオフセット後の mx 座標
        let mx_min_2 = mx_min_1 - TwoPI * (Math.floor( (mx_min_1 - Math.PI) / TwoPI ) + 1);
        if ( mx_min_2 < -Math.PI || mx_min_2 >= Math.PI ) {
            // 数値計算誤差により稀に区間からはみ出る可能性があるので
            mx_min_2 = -Math.PI;
        }
        // Assert: -Math.PI <= mx_min_2 < Math.PI

        // mx 座標にオフセットを適用
        let mx_max_2 = -Number.MAX_VALUE;  // オフセット後の最大 mx 座標

        for ( let i = 0; i < 3; ++i ) {
            let ix   = 2 * i;
            let mx_1 = vertices[ix];  // オフセット前の mx 座標

            // mx_2: オフセット後の mx 座標
            let dx_1 = mx_1 - mx_min_1;  // Assert: dx_1 >= 0
            let mx_2 = mx_min_2 + dx_1;  // Assert: mx_2 >= mx_min_2
            // Assert: (mx_1 == mx_min_1) ⇒ (mx_2 == mx_min_2)

            vertices[ix] = mx_2;

            mx_max_2 = Math.max( mx_2, mx_max_2 );
        }

        // オフセットを適用した三角形を加える
        dst_polygons.push( new ConvexPolygon( vertices ) );

        // 三角形が 180 度子午線をまたぐとき
        // 360 度左にずらした三角形をもう1つ加える
        if ( mx_max_2 > Math.PI ) {
            for ( let i = 0; i < 3; ++i ) {
                let ix   = 2 * i;
                let mx_2 = vertices[ix];  // オフセット後の mx 座標
                let mx_3 = mx_2 - TwoPI;  // 360 度左にずらした mx 座標
                vertices[ix] = mx_3;
            }

            dst_polygons.push( new ConvexPolygon( vertices ) );
        }
    }

}


/**
 * サブメッシュ
 */
abstract class Submesh {

    /**
     */
    constructor()
    {
    }


    /**
     * 頂点数を取得
     *
     * @return 頂点数
     */
    abstract getNumVertices(): number;


    /**
     * 三角形数を取得
     *
     * @return  三角形数
     */
    abstract getNumTriangles(): number;


    /**
     * 頂点配列に頂点データを書き込む
     *
     * @param {mapray.Vector3} origin    座標系の原点 (GOCS)
     * @param {mapray.Sampler} sampler   DEM サンプラー
     * @param {number[]}       vertices  書き込み先の配列
     * @param {number}         offset    書き込み開始インデックス
     *
     * @return offset + 書き込んだ要素数
     */
    abstract addVertices( origin: Vector3, sampler: DemSampler, vertices: Float32Array, offset: number, x_min: number, y_min: number, x_max: number, y_max: number ): number;


    /**
     * インデックス配列にインデックスを書き込む
     *
     * @param voffset  this 用頂点の先頭の頂点インデックス
     * @param indices  書き込み先の配列
     * @param ioffset  書き込み開始インデックス
     *
     * @return ioffset + 書き込んだ要素数
     */
    abstract addIndices( voffset: number, indices: Uint32Array, ioffset: number ): number;

}


/**
 * 矩形サブメッシュ
 *
 * @internal
 */
class RectSubmesh extends Submesh {

    private _x_min: number;

    private _y_min: number;

    private _x_max: number;

    private _y_max: number;

    private _div_x: number;

    private _div_y: number;


    /**
     * @param {number} x_min
     * @param {number} y_min
     * @param {number} x_max
     * @param {number} y_max
     * @param {number} div_x
     * @param {number} div_y
     */
    constructor( x_min: number, y_min: number, x_max: number, y_max: number, div_x: number, div_y: number )
    {
        super();

        this._x_min = x_min;
        this._y_min = y_min;
        this._x_max = x_max;
        this._y_max = y_max;
        this._div_x = div_x;
        this._div_y = div_y;
    }


    /**
     */
    override getNumVertices()
    {
        return (this._div_x + 1) * (this._div_y + 1);
    }


    /**
     */
    override getNumTriangles()
    {
        return 2 * this._div_x * this._div_y;
    }


    /**
     */
    override addVertices( origin: Vector3, sampler: DemSampler, vertices: Float32Array, offset: number, x_min: number, y_min: number, x_max: number, y_max: number ): number
    {
        // 刻み幅
        let mx_step = (this._x_max - this._x_min) / this._div_x;
        let my_step = (this._y_max - this._y_min) / this._div_y;

        let end_iu = this._div_x + 1;
        let end_iv = this._div_y + 1;

        let index = offset;

        for ( let iv = 0, my = this._y_min; iv < end_iv; ++iv, my += my_step ) {
            let ey    = Math.exp( my );
            let ey2   = ey * ey;
            let sinφ = (ey2 - 1) / (ey2 + 1);
            let cosφ =   2 * ey  / (ey2 + 1);
            for ( let iu = 0, mx = this._x_min; iu < end_iu; ++iu, mx += mx_step ) {
                let sinλ = Math.sin( mx );
                let cosλ = Math.cos( mx );

                let height = sampler.sample( mx, my );
                let radius = GeoMath.EARTH_RADIUS + height;

                // 法線 (GOCS)
                let nx = cosφ * cosλ;
                let ny = cosφ * sinλ;
                let nz = sinφ;

                // 位置 (GOCS)
                let gx = radius * nx;
                let gy = radius * ny;
                let gz = radius * nz;

                let u = (mx - x_min) / (x_max - x_min);
                let v = (my - y_min) / (y_max - y_min);

                vertices[index++] = gx - origin[0];  // x
                vertices[index++] = gy - origin[1];  // y
                vertices[index++] = gz - origin[2];  // z
                vertices[index++] = nx;              // nx
                vertices[index++] = ny;              // ny
                vertices[index++] = nz;              // nz
                vertices[index++] = u;               // u
                vertices[index++] = v;               // v
                vertices[index++] = height;          // height
            }
        }

        return index;
    }


    /**
     */
    override addIndices( voffset: number, indices: Uint32Array, ioffset: number ): number
    {
        let div_x = this._div_x;
        let div_y = this._div_y;

        let index = ioffset;

        for ( let y = 0; y < div_y; ++y ) {
            for ( let x = 0; x < div_x; ++x ) {
                var i00 = voffset + (div_x + 1) * y + x;  // 左下頂点
                var i10 = i00 + 1;                        // 右下頂点
                var i01 = i00 + div_x + 1;                // 左上頂点
                var i11 = i01 + 1;                        // 右上頂点

                // 左下三角形
                indices[index++] = i00;
                indices[index++] = i10;
                indices[index++] = i01;

                // 右上三角形
                indices[index++] = i01;
                indices[index++] = i10;
                indices[index++] = i11;
            }
        }

        return index;
    }

}


/**
 * 凸多角形集合サブメッシュ
 *
 * @internal
 */
class PolygonsSubmesh extends Submesh {

    private _arit_coords: number[];

    private _polygons: ConvexPolygon[];

    private _num_vertices: number;

    private _num_triangles: number;


    /**
     * this の生存中はパラメータのオブジェクトを変更しないこと。
     *
     * @param arit_coords  領域の三角形座標配列 (左下または右上の三角形)
     * @param polygons  arit_coords の上にある凸多角形集合
     */
    constructor( arit_coords: number[], polygons: ConvexPolygon[] )
    {
        super();

        this._arit_coords = arit_coords;
        this._polygons    = polygons;

        this._num_vertices  = 0;
        this._num_triangles = 0;

        for ( let polygon of polygons ) {
            this._num_vertices  += polygon.num_vertices;
            this._num_triangles += polygon.num_vertices - 2;
        }
    }


    /**
     */
    override getNumVertices()
    {
        return this._num_vertices;
    }


    /**
     */
    override getNumTriangles()
    {
        return this._num_triangles;
    }


    /**
     */
    override addVertices( origin: Vector3, sampler: DemSampler, vertices: Float32Array, offset: number, x_min: number, y_min: number, x_max: number, y_max: number ): number
    {
        let plane = this._get_elevation_plane( sampler );

        let index = offset;

        for ( let polygon of this._polygons ) {
            index = this._add_polygon_vertices( polygon, plane, origin, vertices, index, x_min, y_min, x_max, y_max );
        }

        return index;
    }


    /**
     */
    override addIndices( voffset: number, indices: Uint32Array, ioffset: number ): number
    {
        let iofs_next = ioffset;
        let vofs_next = voffset;

        for ( let polygon of this._polygons ) {
            iofs_next  = this._add_polygon_indices( polygon, vofs_next, indices, iofs_next );
            vofs_next += polygon.num_vertices;
        }

        return iofs_next;
    }


    /**
     * 凸多角形の頂点を追加
     *
     * @param polygon   凸多角形
     * @param plane     平面係数
     * @param origin    座標系の原点 (GOCS)
     * @param vertices  書き込み先の配列
     * @param offset    書き込み開始インデックス
     *
     * @return offset + 書き込んだ要素数
     */
    private _add_polygon_vertices( polygon: ConvexPolygon, plane: number[], origin: Vector3, vertices: Float32Array, offset: number, x_min: number, y_min: number, x_max: number, y_max: number ): number
    {
        let index = offset;

        let num_vertices = polygon.num_vertices;
        let src_vertices = polygon.vertices;

        for ( let vi = 0; vi < num_vertices; ++vi ) {
            let mx = src_vertices[2*vi    ];
            let my = src_vertices[2*vi + 1];

            let ey  = Math.exp( my );
            let ey2 = ey * ey;

            let sinλ = Math.sin( mx );
            let cosλ = Math.cos( mx );
            let sinφ = (ey2 - 1) / (ey2 + 1);
            let cosφ =   2 * ey  / (ey2 + 1);

            // mx*plane[0] + my*plane[1] + height*plane[2] + plane[3] == 0
            let height = -(mx*plane[0] + my*plane[1] + plane[3]) / plane[2];
            let radius = GeoMath.EARTH_RADIUS + height;

            // 法線 (GOCS)
            let nx = cosφ * cosλ;
            let ny = cosφ * sinλ;
            let nz = sinφ;

            // 位置 (GOCS)
            let gx = radius * nx;
            let gy = radius * ny;
            let gz = radius * nz;

            let u = (mx - x_min) / (x_max - x_min);
            let v = (my - y_min) / (y_max - y_min);

            vertices[index++] = gx - origin[0];  // x
            vertices[index++] = gy - origin[1];  // y
            vertices[index++] = gz - origin[2];  // z
            vertices[index++] = nx;              // nx
            vertices[index++] = ny;              // ny
            vertices[index++] = nz;              // nz
            vertices[index++] = u;               // u
            vertices[index++] = v;               // v
            vertices[index++] = height;          // height
        }

        return index;
    }


    /**
     * 凸多角形のインデックスを追加
     *
     * @param polygon  凸多角形
     * @param voffset  this 用頂点の先頭の頂点インデックス
     * @param indices  書き込み先の配列
     * @param ioffset  書き込み開始インデックス
     *
     * @return ioffset + 書き込んだ要素数
     */
    private _add_polygon_indices( polygon: ConvexPolygon, voffset: number, indices: Uint32Array, ioffset: number ): number
    {
        let index = ioffset;

        let num_triangles = polygon.num_vertices - 2;

        for ( let i = 1; i <= num_triangles; ++i ) {
            indices[index++] = voffset;
            indices[index++] = voffset + i;
            indices[index++] = voffset + i + 1;
        }

        return index;
    }


    /**
     * 平面ベースで標高を計算するための係数を取得
     *
     * @param sampler
     *
     * @return 平面係数 [x, y, z, w]
     */
    private _get_elevation_plane( sampler: DemSampler ): number[]
    {
        let coords = this._arit_coords;

        // 三角形の頂点の高さを取得
        let z_coords = new Array( 3 );

        for ( let i = 0; i < 3; ++i ) {
            let mx = coords[2*i    ];
            let my = coords[2*i + 1];
            z_coords[i] = sampler.sample( mx, my );
        }

        let ox =   coords[0];
        let oy =   coords[1];
        let oz = z_coords[0];

        let x1 =   coords[2] - ox;
        let y1 =   coords[3] - oy;
        let z1 = z_coords[1] - oz;

        let x2 =   coords[4] - ox;
        let y2 =   coords[5] - oy;
        let z2 = z_coords[2] - oz;

        // [nx, ny, nz] = [x1, y1, z1] x [x2, y2, z2]
        let nx = y1*z2 - z1*y2;
        let ny = z1*x2 - x1*z2;
        let nz = x1*y2 - y1*x2;

        return [nx, ny, nz, -ox*nx - oy*ny - oz*nz];
    }

}


/**
 * 配列からベクトルを設定
 *
 * array[index] から vec に設定する。
 */
function
setArrayToVec3( array: Float64Array, index: number, vec: Vector3 )
{
    vec[0] = array[index];
    vec[1] = array[index + 1];
    vec[2] = array[index + 2];
}


/**
 * 配列からベクトルを設定
 *
 * vec から array[index] に設定する。
 */
function
setVec3ToArray( vec: Vector3, array: [ x: number, y: number, z: number ] | Float32Array, index: number )
{
    array[index]     = vec[0];
    array[index + 1] = vec[1];
    array[index + 2] = vec[2];
}


/**
 * 3頂点から正規化法線ベクトルを設定
 */
function
setTriangleNormal( p0: Vector3, p1: Vector3, p2: Vector3, normal: Vector3 ): Vector3
{
    for ( let i = 0; i < 3; ++i ) {
        temp_normal_ax[i] = p1[i] - p0[i];
        temp_normal_ay[i] = p2[i] - p0[i];
    }

    GeoMath.cross3( temp_normal_ax, temp_normal_ay, normal );
    GeoMath.normalize3( normal, normal );

    return normal;
}


var temp_normal_ax = GeoMath.createVector3();
var temp_normal_ay = GeoMath.createVector3();


/**
 * 内部ステータス
 * @internal
 */
export enum Status {
    INVALID,
    NORMAL,
    TRIANGLE_DIRTY,
    MESH_DIRTY,
    MATERIAL_DIRTY,
};

export type BakeTarget = Entity.BakeTarget;


} // namespace AbstractPolygonEntity


/**
 * 1 頂点の float 数
 */
const NORMAL_VERTEX_SIZE = 8;
const FLAKE_NORMAL_VERTEX_SIZE = 9;
const FLAKE_PRISM_VERTEX_SIZE = 10;



export default AbstractPolygonEntity;
