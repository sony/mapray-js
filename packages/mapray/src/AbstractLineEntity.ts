import Entity from "./Entity";
import Primitive from "./Primitive";
import Mesh from "./Mesh";
import Scene from "./Scene";
import EntityMaterial from "./EntityMaterial";
import GeoMath, { Vector3, Matrix, Vector2 } from "./GeoMath";
import GeoPoint from "./GeoPoint";
import GeoRegion from "./GeoRegion";
import Globe from "./Globe";
import type FlakeMesh from "./FlakeMesh";
import AltitudeMode from "./AltitudeMode";
import EntityRegion from "./EntityRegion";
import AreaUtil, { Area } from "./AreaUtil";
import QAreaManager from "./QAreaManager";
import RenderStage from "./RenderStage";
import DemSampler, { DemSamplerProvider } from "./DemSampler";
import { cfa_assert } from "./util/assertion";



/**
 * 線エンティティ
 *
 * {@link mapray.MarkerLineEntity} と {@link mapray.PathEntity} の共通機能を提供するクラスである。
 *
 * 高度モードが {@link mapray.AltitudeMode.CLAMP | CLAMP} のとき、線エンティティは
 * 頂点の間をメルカトル図法の地図上の直線で結び、経度の差が 180° 以下の側を通る。経度の差がちょうど 180° のときは東へ向かう。
 */
abstract class AbstractLineEntity extends Entity {

    /** @internal */
    protected _producer: AbstractLineEntity.FlakePrimitiveProducer | AbstractLineEntity.PrimitiveProducer;

    private _is_flake_mode: boolean;

    protected _width!: number;

    protected _color!: Vector3;

    protected _opacity!: number;

    protected _point_array: Float64Array;

    protected _num_points: number;

    /** @internal */
    readonly attribute_info: AbstractLineEntity.AttributeInfo[];


    protected _extrude: number;

    protected _start_arrow: boolean;
    protected _end_arrow: boolean;


    /**
     * @param scene        所属可能シーン
     * @param opts       オプション集合
     */
    constructor( scene: Scene, option: AbstractLineEntity.Option = {} )
    {
        super( scene, option );

        this._point_array    = new Float64Array( 0 );
        this._num_points     = 0;
        this.attribute_info = option.attribute_info || [];

        const { producer, is_flake_mode } = this.createProducer();
        this._producer = producer;
        this._is_flake_mode = is_flake_mode;
        this._extrude = 0.0;
        this._start_arrow = false;
        this._end_arrow = false;
    }

    /** @internal */
    protected createProducer(): { producer: AbstractLineEntity.PrimitiveProducer | AbstractLineEntity.FlakePrimitiveProducer, is_flake_mode: boolean }
    {
        const is_flake_mode = this.altitude_mode === AltitudeMode.CLAMP;
        const producer = ( is_flake_mode ? new AbstractLineEntity.FlakePrimitiveProducer( this ) :
                           new AbstractLineEntity.PrimitiveProducer( this )
        );
        // producer.onChangeBoundary();
        return { producer, is_flake_mode };
    }



    /** @internal */
    override getPrimitiveProducer()
    {
        const is_primitive = this.altitude_mode !== AltitudeMode.CLAMP;
        return  is_primitive ? this._producer as AbstractLineEntity.PrimitiveProducer : undefined;
    }


    /** @internal */
    override getFlakePrimitiveProducer()
    {
        const is_flake_mode = this.altitude_mode === AltitudeMode.CLAMP;
        return is_flake_mode ? this._producer as AbstractLineEntity.FlakePrimitiveProducer : undefined;
    }


    override get render_type(): Entity.RenderType
    {
        let render_type = this._render_type;

        //未対応(通常線の押し出し)
        if ( this.altitude_mode !== AltitudeMode.CLAMP ) {
            render_type = Entity.RenderType.NORMAL;
        };
        return render_type;
    }

    setExtrudedHeight( extrude: number )
    {
        this._extrude = extrude;
        this._producer.onChangePoints();
        this._producer.onChangeProperty();
    }

    getExtrudedHeight()
    {
        return this._extrude;
    }

    override setRenderType( render_type: Entity.RenderType ): void
    {
        if( this._render_type !== render_type ){
            this._render_type = render_type;
            this._producer.onChangePoints();
            this._producer.onChangeProperty();
        }
    }

    override setBakeTarget( bake_target: Entity.BakeTarget ): void
    {
        this._bake_target = bake_target;
        this._producer.onChangeProperty();
    }

    get start_arrow():boolean { return this._start_arrow; }

    get end_arrow():boolean { return this._end_arrow; }

    /**
     * 始点に矢印を付けるかを設定。
     *
     * @param arrow  矢印を付けるとき true
     */
    setStartArrow( arrow: boolean ): void
    {
        this._start_arrow = arrow;
        this._producer.onChangeProperty();
    }

    /**
     * 終点に矢印を付けるかを設定。
     *
     * @param arrow  矢印を付けるとき true
     */
    setEndArrow( arrow: boolean ): void
    {
        this._end_arrow = arrow;
        this._producer.onChangeProperty();
    }


    /**
     */
    override onChangeAltitudeMode( _prev_mode: AltitudeMode )
    {
        const { producer, is_flake_mode } = this.createProducer();
        this._producer = producer;
        this._is_flake_mode = is_flake_mode;
     }


    /**
     * 線の太さを取得
     * @internal
     */
    getLineWidth(): number
    {
        return this._width;
    }


    /**
     * 線の太さを設定
     *
     * @param width  線の太さ (画素単位)
     */
    setLineWidth( width: number )
    {
        if ( this._width !== width ) {
            this._width = width;
            this._producer.onChangeProperty();
        }
    }


    /**
     * 基本色を取得
     * @internal
     */
    getColor(): Vector3
    {
        return this._color;
    }


    /**
     * 基本色を設定
     *
     * @param color  基本色
     */
    setColor( color: Vector3 )
    {
        if ( this._color[0] !== color[0] ||
             this._color[1] !== color[1] ||
             this._color[2] !== color[2] ) {
            // 位置が変更された
            GeoMath.copyVector3( color, this._color );
            this._producer.onChangeProperty();
        }
    }


    /**
     * 不透明度を設定
     *
     * @param opacity  不透明度
     */
    setOpacity( opacity: number )
    {
        if ( this._opacity !== opacity ) {
            this._opacity = opacity;
            this._producer.onChangeProperty();
        }
    }


    /**
     * @internal
     */
    getPointArray() {
        return this._point_array;
    }


    /**
     * すべての頂点を削除する
     * @experimental
     */
    removeAllPoints() {
        this._num_points = 0;
        // 形状が変化した可能性がある
        this._producer.onChangePoints();
    }


    /**
     * 指定された頂点を削除する
     * @experimental
     * @param index 対象頂点のindex
     */
    removePointAt( index: number ) {
        // 負の値は後ろから数える
        const idx = (index >= 0 ? index : this._num_points + index );

        if ( idx < 0 || idx >= this._num_points ) {
            throw new Error( `index out of bounds: ${index} (${this._num_points})` );
        }

        this._num_points--;

        // 最後の要素でない場合
        if ( idx !== this._num_points ) {
            // それ以外の場合
            let j = idx * 3;
            let k = j + 3;
            for ( let i=idx; i < this._num_points; ++i ) {
                this._point_array[j++] = this._point_array[k++];
                this._point_array[j++] = this._point_array[k++];
                this._point_array[j++] = this._point_array[k++];
            }
        }

        // 形状が変化した可能性がある
        this._producer.onChangePoints();
    }


    /**
     * 指定された頂点座標を返す
     * @experimental
     * @param index
     */
    getPointAt( index: number ): Vector3 | undefined {
        // 負の値は後ろから数える
        const idx = (index >= 0 ? index : this._num_points + index );

        if ( idx < 0 || idx >= this._num_points ) {
            throw new Error( `index out of bounds: ${index} (${this._num_points})` );
        }

        let p = idx * 3;
        return [
            this._point_array[ p++ ],
            this._point_array[ p++ ],
            this._point_array[ p++ ],
        ];
    }


    /**
     * 頂点数
     * @experimental
     */
    get num_points(): number
    {
        return this._num_points;
    }


    /**
     * @internal
     */
    getAttributeArray(): Float64Array | undefined
    {
        return undefined;
    }




    /**
     * すべての頂点のバウンディングを算出
     *
     * @return バウンディング情報を持ったGeoRegion
     */
    override getBounds(): GeoRegion
    {
        const region = new GeoRegion();
        region.addPointsAsArray( this._point_array, 0, this._num_points * 3 );
        return region;
    }


    /**
     * 専用マテリアルを取得
     * @internal
     */
    protected abstract getLineMaterial( render_target: RenderStage.RenderTarget ): EntityMaterial;

}



namespace AbstractLineEntity {


export interface Option extends Entity.Option {
    /** @internal */
    attribute_info?: AttributeInfo[];
}


/** @internal */
export interface AttributeInfo {
    name: string;
    size: number;
}


export interface Json extends Entity.Json {
    color: Vector3;

    opacity: number;

    line_width: number;
}


/**
 * MarkerLineEntity の PrimitiveProducer
 *
 * @internal
 */
export class PrimitiveProducer extends Entity.PrimitiveProducer {

    protected _transform: Matrix;

    protected _pivot: Vector3;

    protected _bbox: [ Vector3, Vector3 ];

    protected _properties: {
        width: number;
        color: Vector3;
        opacity: number;
        lower_length?: number;
        upper_length?: number;
    };

    protected _geom_dirty: boolean;

    protected _primitive!: Primitive;

    protected _pickPrimitive!: Primitive;

    protected _primitives!: Primitive[];

    protected _pickPrimitives!: Primitive[];


    /**
     * @param entity
     */
    constructor( entity: AbstractLineEntity )
    {
        super( entity );

        // プリミティブの要素
        this._transform = GeoMath.setIdentity( GeoMath.createMatrix() );
        this._pivot     = GeoMath.createVector3();
        this._bbox      = [GeoMath.createVector3(),
                            GeoMath.createVector3()];

        this._properties = {
            width:   1.0,
            color:   GeoMath.createVector3f(),
            opacity: 1.0,
        };

        const { primitives, pickPrimitives } = this.createPrimitives();
        this._primitive = primitives[0];
        this._pickPrimitive = pickPrimitives[0];
        this._primitives = primitives;
        this._pickPrimitives = pickPrimitives;

        this._geom_dirty = true;
    }


    getEntity(): AbstractLineEntity
    {
        return super.getEntity() as AbstractLineEntity;
    }


    /**
     */
    override createRegions()
    {
        const region = new EntityRegion();

        region.addPoints( this.getEntity().getPointArray(), 0, 3, this.getEntity().num_points );

        return [region];
    }


    /**
     */
    override onChangeElevation( _regions: EntityRegion[] )
    {
        this._geom_dirty = true;
    }


    /**
     */
    override getPrimitives( stage: RenderStage ): Primitive[]
    {
        if ( this.getEntity().num_points < 2 ) {
            // 2頂点未満は表示しない
            return [];
        }
        else {
            this._updatePrimitive();
            return stage.getRenderTarget() === RenderStage.RenderTarget.SCENE ? this._primitives : this._pickPrimitives;
        }
    }


    /**
     * プリミティブを生成します。
     */
    private createPrimitives() {
        const entity = this.getEntity();
        // プリミティブ
        // @ts-ignore
        const      material = entity.getLineMaterial( RenderStage.RenderTarget.SCENE );
        const     primitive = new Primitive( entity.scene.glenv, null, material, this._transform );
        primitive.pivot      = this._pivot;
        primitive.bbox       = this._bbox;
        primitive.properties = this._properties;

        // @ts-ignore
        const pick_material = entity.getLineMaterial( RenderStage.RenderTarget.RID );
        const pickPrimitive = new Primitive( entity.scene.glenv, null, pick_material, this._transform );
        pickPrimitive.pivot      = this._pivot;
        pickPrimitive.bbox       = this._bbox;
        pickPrimitive.properties = this._properties;

        return {
            primitives: [primitive],
            pickPrimitives: [pickPrimitive],
        };
    }


    /**
     * 頂点が変更されたことを通知
     */
    onChangePoints()
    {
        this.needToCreateRegions();
        this._geom_dirty = true;
    }


    /**
     * プロパティが変更されたことを通知
     */
    onChangeProperty()
    {
    }


    /**
     * プリミティブの更新
     *
     * 条件: this._num_points >= 2
     *
     * 入力:
     * - this._geom_dirty
     * - this.entity._point_array
     * - this.entity._num_points
     * - this.entity._width
     * - this.entity._color
     * - this.entity._opacity
     * - this.entity._attribute_array
     * 出力:
     * - this._transform
     * - this._pivot
     * - this._bbox
     * - this._properties
     * - this._primitive.mesh
     * - this._geom_dirty
     *
     */
    protected _updatePrimitive()
    {
        this._updateProperties();

        if ( !this._geom_dirty ) {
            // メッシュは更新する必要がない
            return;
        }

        const entity = this.getEntity();

        // GeoPoint 平坦化配列を GOCS 平坦化配列に変換
        const  num_points = entity.num_points;
        const gocs_buffer = GeoPoint.toGocsArray( this._getFlatGeoPoints_with_Absolute(), num_points,
                                                  new Float64Array( num_points * 3 ) );

        // プリミティブの更新
        //   primitive.transform
        //   primitive.pivot
        //   primitive.bbox
        this._updateTransformPivotBBox( gocs_buffer, num_points );

        const attribute_info = entity.attribute_info;
        const attribute_array = entity.getAttributeArray();

        // メッシュ生成
        const mesh_data = {
            vtype: [
                { name: "a_position",  size: 3 },
                { name: "a_direction", size: 3 },
                { name: "a_up",        size: 3 },
                { name: "a_where",     size: 2 }
            ],
            vertices: this._createVertices( gocs_buffer, num_points, attribute_info, attribute_array ),
            indices:  this._createIndices()
        };

        for ( const info of entity.attribute_info ) {
            mesh_data.vtype.push( info );
        }

        const mesh = new Mesh( entity.scene.glenv, mesh_data );

        // メッシュ設定
        //   primitive.mesh
        const primitive = this._primitive;
        if ( primitive.mesh ) {
            primitive.mesh.dispose();
        }
        primitive.mesh = mesh;

        const pickPrimitive = this._pickPrimitive;
        if ( pickPrimitive.mesh ) {
            pickPrimitive.mesh.dispose();
        }
        pickPrimitive.mesh = mesh;

        // 更新終了
        this._geom_dirty = false;
    }


    /**
     * @summary プロパティを更新
     *
     * @desc
     * <pre>
     * 入力:
     *   this.entity._width
     *   this.entity._color
     *   this.entity._opacity
     *   this.entity._lower_length
     *   this.entity._upper_length
     * 出力:
     *   this._properties
     * </pre>
     *
     * @private
     */
    protected _updateProperties()
    {
        const entity = this.getEntity();
        const props  = this._properties;

        props.width = entity.getLineWidth();
        GeoMath.copyVector3( entity.getColor(), props.color );
        // @ts-ignore
        props.opacity = entity._opacity;
    }


    /**
     * GeoPoint 平坦化配列を取得 (絶対高度)
     *
     * @return GeoPoint 平坦化配列
     */
    protected _getFlatGeoPoints_with_Absolute(): Float64Array
    {
        const entity      = this.getEntity();
        const point_array = entity.getPointArray();
        const num_points  = entity.num_points;

        let abs_buffer = null;

        switch ( entity.altitude_mode ) {
        case AltitudeMode.RELATIVE: {
            abs_buffer = new Float64Array( num_points * 3 );
            // abs_buffer[] の高度要素に現在の標高を設定
            entity.scene.viewer.getElevations( num_points, point_array, 0, 3, abs_buffer, 2, 3 );
            // abs_buffer[] に経度要素と緯度要素を設定し、高度要素に絶対高度を設定
            let p = 0;
            for ( let i = 0; i < num_points; i++ ) {
                abs_buffer[p]  = point_array[p++];  // 経度
                abs_buffer[p]  = point_array[p++];  // 緯度
                abs_buffer[p] += point_array[p++];  // 絶対高度
            }
            break;
        }

        default: // AltitudeMode.ABSOLUTE
            abs_buffer = point_array;
            break;
        }

        return abs_buffer;
    }


    /**
     * プリミティブの更新
     *
     * 出力:
     * - this._transform
     * - this._pivot
     * - this._bbox
     *
     * @param gocs_buffer  入力頂点配列 (GOCS)
     * @param num_points   入力頂点数
     */
    protected _updateTransformPivotBBox( gocs_buffer: Float64Array, num_points: number )
    {
        // モデル座標系の原点 (GOCS)
        var ox = gocs_buffer[0];
        var oy = gocs_buffer[1];
        var oz = gocs_buffer[2];

        // 変換行列の更新
        var transform = this._transform;
        transform[12] = ox;
        transform[13] = oy;
        transform[14] = oz;

        // 統計
        var xsum = 0;
        var ysum = 0;
        var zsum = 0;

        var xmin = Number.MAX_VALUE;
        var ymin = Number.MAX_VALUE;
        var zmin = Number.MAX_VALUE;

        var xmax = -Number.MAX_VALUE;
        var ymax = -Number.MAX_VALUE;
        var zmax = -Number.MAX_VALUE;

        for ( var i = 0; i < num_points; ++i ) {
            var b = 3 * i;
            var x = gocs_buffer[b]     - ox;
            var y = gocs_buffer[b + 1] - oy;
            var z = gocs_buffer[b + 2] - oz;

            xsum += x;
            ysum += y;
            zsum += z;

            if ( x < xmin ) { xmin = x; }
            if ( y < ymin ) { ymin = y; }
            if ( z < zmin ) { zmin = z; }

            if ( x > xmax ) { xmax = x; }
            if ( y > ymax ) { ymax = y; }
            if ( z > zmax ) { zmax = z; }
        }

        // 中心点
        var pivot = this._pivot;
        pivot[0] = xsum / num_points;
        pivot[1] = ysum / num_points;
        pivot[2] = zsum / num_points;

        // 境界箱
        var bbox  = this._bbox;
        var bmin = bbox[0];
        var bmax = bbox[1];
        bmin[0] = xmin;
        bmin[1] = ymin;
        bmin[2] = zmin;
        bmax[0] = xmax;
        bmax[1] = ymax;
        bmax[2] = zmax;
    }


    /**
     * @summary 頂点配列の生成
     *
     * @param  {Float64Array} gocs_buffer  入力頂点配列 (GOCS)
     * @param  {number}       num_points   入力頂点数
     * @return {Float32Array}              Mesh 用の頂点配列
     *
     * @protected
     */
    _createVertices( gocs_buffer: Float64Array, num_points: number, attributeInfo: AttributeInfo[], attribute_array?: Float64Array )
    {
        // 頂点の距離を追加するか
        const add_length = (attribute_array !== undefined);

        // モデル座標系の原点 (GOCS)
        const ox = gocs_buffer[0];
        const oy = gocs_buffer[1];
        const oz = gocs_buffer[2];

        const num_segments = num_points - 1;
        const num_vertices = 4 * num_segments;
        const vertices     = new Float32Array( (add_length ? 12 : 11) * num_vertices );
        const geo_point    = new GeoPoint();
        const upward_vec    = GeoMath.createVector3();

        for ( let i = 0; i < num_segments; ++i ) {
            const  b = 3 * i;
            const sx = gocs_buffer[b]     - ox;
            const sy = gocs_buffer[b + 1] - oy;
            const sz = gocs_buffer[b + 2] - oz;
            const ex = gocs_buffer[b + 3] - ox;
            const ey = gocs_buffer[b + 4] - oy;
            const ez = gocs_buffer[b + 5] - oz;
            const dx = gocs_buffer[b + 3] - gocs_buffer[b];
            const dy = gocs_buffer[b + 4] - gocs_buffer[b + 1];
            const dz = gocs_buffer[b + 5] - gocs_buffer[b + 2];
            const  v = (add_length ? 12 : 11) * 4 * i;
            geo_point.setFromGocs([
                    gocs_buffer[b],
                    gocs_buffer[b + 1],
                    gocs_buffer[b + 2],
            ]);
            geo_point.getUpwardVector( upward_vec );

            // 始左、始右、終左、終右のループ
            for ( let j = 0; j < 4; ++j ) {
                const start = j < 2;
                const idx = v + j * ( add_length ? 12 : 11 );

                vertices[idx]      = start ? sx : ex;  // a_position.x
                vertices[idx +  1] = start ? sy : ey;  // a_position.y
                vertices[idx +  2] = start ? sz : ez;  // a_position.z
                vertices[idx +  3] = dx;  // a_direction.x
                vertices[idx +  4] = dy;  // a_direction.y
                vertices[idx +  5] = dz;  // a_direction.z
                vertices[idx +  6] = upward_vec[0];  // a_up.x
                vertices[idx +  7] = upward_vec[1];  // a_up.y
                vertices[idx +  8] = upward_vec[2];  // a_up.z

                switch ( j ) {
                    case 0:
                        vertices[idx +  9] = -1;  // a_where.x
                        vertices[idx + 10] =  1;  // a_where.y
                        break;
                    case 1:
                        vertices[idx +  9] = -1;  // a_where.x
                        vertices[idx + 10] = -1;  // a_where.y
                        break;
                    case 2:
                        vertices[idx +  9] =  1;  // a_where.x
                        vertices[idx + 10] =  1;  // a_where.y
                        break;
                    case 3:
                        vertices[idx +  9] =  1;  // a_where.x
                        vertices[idx + 10] = -1;  // a_where.y
                        break;
                }

                if ( add_length ) {
                    vertices[idx + 11] = attribute_array[start ? i : i + 1];
                }
            }
        }
        return vertices;
    }


    /**
     * @summary 頂点インデックスの生成
     *
     * @desc
     * <pre>
     * 条件: this.entity._num_points >= 2
     * 入力: this.entity._num_points
     * </pre>
     *
     * @return {Uint32Array}  インデックス配列
     *
     * @protected
     */
    _createIndices()
    {
        const num_points   = this.getEntity().num_points;
        const num_segments = num_points - 1;
        const num_indices = 6 * num_segments;
        const indices     = new Uint32Array( num_indices );

        for ( let i = 0; i < num_segments; ++i ) {
            const base_d = 6 * i;
            const base_s = 4 * i;
            indices[base_d]     = base_s;
            indices[base_d + 1] = base_s + 1;
            indices[base_d + 2] = base_s + 2;
            indices[base_d + 3] = base_s + 2;
            indices[base_d + 4] = base_s + 1;
            indices[base_d + 5] = base_s + 3;
        }
        return indices;
    }

}


/**
 * @summary MarkerLineEntity の FlakePrimitiveProducer
 *
 * @private
 * @internal
 */
export class FlakePrimitiveProducer extends Entity.FlakePrimitiveProducer {

    private _material_map: Map<RenderStage.RenderTarget, object>;

    private _area_manager: LineAreaManager;

    private _properties?: {};

    private _render_type: Entity.RenderType;

    /**
     * @param entity
     */
    constructor( entity: AbstractLineEntity )
    {
        super( entity );

        this._material_map = new Map<RenderStage.RenderTarget, object>();
        RenderStage.ListOfRenderTarget.forEach(renderTarget => {
                // @ts-ignore
                this._material_map.set( renderTarget, entity.getLineMaterial( renderTarget ) );
        });

        this._properties   = undefined;
        this._area_manager = new LineAreaManager( entity );

        this._render_type = entity.render_type;
    }


    getEntity(): AbstractLineEntity
    {
        return super.getEntity() as AbstractLineEntity;
    }


    override getAreaStatus( area: Area ): Entity.AreaStatus
    {
        return this._area_manager.getAreaStatus( area );
    }


    /** @internal */
    override createMesh( area: Area, dpows: number[], sampler_provider: DemSamplerProvider, height_range: FlakeMesh.HeightRange ): Mesh | null
    {
        const entity = this.getEntity();

        const is_extruded = entity.render_type === Entity.RenderType.BAKE;

        const msize = 2 / Math.round( Math.pow( 2, area.z ) );
        let segmen_data_list = this._area_manager.getAreaContent( area );
        // createMesh() は PARTIAL か FULL の領域でしか呼ばれず、線分は領域を覆わないので FULL にもならない
        cfa_assert( segmen_data_list !== Entity.AreaStatus.EMPTY && segmen_data_list !== Entity.AreaStatus.FULL );

        let trim_line_list: TrimLine[] = [];
        for( const data of segmen_data_list ) {
            trim_line_list.push({
                segment_data: data,
                start_trim: false,
                end_trim: false,
            })
        }

        trim_line_list = this._divideXOnFlake( area, msize, dpows[0], trim_line_list, is_extruded );
        trim_line_list = this._divideYOnFlake( area, msize, dpows[1], trim_line_list, is_extruded );

        if ( trim_line_list.length == 0 ) {
            return null;
        }

        let mesh_data;
        if ( is_extruded ) {
            const line_info_list = this.createLineInfoList( trim_line_list );
            if ( line_info_list === null ) return null;

            const cb_data = new LinePrismer( line_info_list, entity, area, sampler_provider, height_range );

            // メッシュ生成
            mesh_data = {
                vtype: [
                    { name: "a_position",  size: 3 },
                    { name: "a_start_center", size: 3},
                    { name: "a_end_center", size: 3},
                    { name: "a_start_normal",  size: 3 },
                    { name: "a_end_normal",  size: 3 },
                    { name: "a_right_normal",  size: 3 },
                    { name: "a_progress", size: 2},
                    { name: "a_line_side",  size: 1 },
                ],
                vertices: this._createVerticesForPrism( area, sampler_provider, cb_data, entity.attribute_info ),
                indices:  this._createIndicesForPrism( cb_data )
            };

            for ( const info of entity.attribute_info ) {
                if ( info.name === "a_length" ){
                    mesh_data.vtype.push( { name: "a_length", size: 2 }) ;
                }
            }
        } else {
            const segments: LineSegment[] = [];
            for(const trim_line of trim_line_list ){
                segments.push(trim_line.segment_data.segment);
            }

            mesh_data = {
                vtype: [
                    { name: "a_position",  size: 3 },
                    { name: "a_direction", size: 3 },
                    { name: "a_up",        size: 3 },
                    { name: "a_where",     size: 2 }
                ],
                vertices: this._createVertices( area, sampler_provider, segments, entity.attribute_info ),
                indices:  this._createIndices( segments.length )
            };

            for ( const info of entity.attribute_info ) {
                mesh_data.vtype.push( info );
            }
        }

        return new Mesh( entity.scene.glenv, mesh_data );
    }


    /**
     */
    override getMaterialAndProperties( stage: RenderStage )
    {
        if ( !this._properties ) {
            const entity = this.getEntity();
            this._properties = {
                // @ts-ignore
                width:   entity._width,
                // @ts-ignore
                color:   GeoMath.createVector3f( entity._color ),
                // @ts-ignore
                opacity: entity._opacity,

                start_arrow: entity.start_arrow,
                end_arrow: entity.end_arrow,
                all_distance: this._area_manager.all_length,
                volume: entity.render_type === Entity.RenderType.BAKE,
                render_type: entity.render_type,
                bake_target: entity.bake_target
            };
        }

        return {
            material:   this._material_map.get( stage.getRenderTarget() ),
            properties: this._properties,
        };
    }


    /**
     * @summary 頂点が変更されたことを通知
     */
    onChangePoints()
    {
        this._area_manager.notifyForUpdateContent();
        this.notifyForUpdate();
    }


    /**
     * @summary プロパティが変更されたことを通知
     */
    onChangeProperty()
    {
        this._properties = undefined;
    }


    private _divideXOnFlake( area: Area, msize: number, dpow: number, in_trim_line_list: TrimLine[], is_extruded: boolean ): TrimLine[]
    {
        const x_min = Math.PI * (area.x * msize - 1);
        const x_max = Math.PI * ((area.x + 1) * msize - 1);

        const  div_x = 1 << dpow;                // 横分割数: 2^dpow
        const step_x = (x_max - x_min) / div_x;  // 横分割間隔

        const trim_line_list: TrimLine[] = [];
        // 垂直グリッド線で分割
        for ( const data of in_trim_line_list ) {
            const [px, py, pl, pp, qx, qy, ql, qp] = data.segment_data.segment;
            const [x0, y0, l0, p0, x1, y1, l1, p1] = (px <= qx) ? [px, py, pl, pp, qx, qy, ql, qp] : [qx, qy, ql, qp, px, py, pl, pp];
            // assert: x0 <= x1

            if ( x1 < x_min || x0 >= x_max ) {
                // 線分の x 座標が area の範囲外
                continue;
            }

            if ( x0 == x1 ) {
                // 垂直線分なので、垂直グリッド線で分割しない
                trim_line_list.push( {
                    segment_data: {
                        segment: [px, py, pl, pp, qx, qy, ql, qp],
                        line_number: data.segment_data.line_number,
                        x_offset: data.segment_data.x_offset,
                    },
                    start_trim: data.start_trim,
                    end_trim: data.end_trim,
                })
                continue;
            }

            // 左端でトリミング
            let left_trim = false;
            let tx0 = x0;
            let ty0 = y0;
            let tl0 = l0;
            let tp0 = p0;

            if ( x0 <= x_min ) {
                left_trim = true;
                const mu1 = (x_min - x0) / (x1 - x0);
                const mu0 = 1 - mu1;
                tx0 = x_min;
                ty0 = mu0*y0 + mu1*y1;  // 左端線と線分の交点の y 座標
                tl0 = mu0*l0 + mu1*l1;
                tp0 = mu0*p0 + mu1*p1;
            }


            // 右端でトリミング
            let right_trim = false;
            let tx1 = x1;
            let ty1 = y1;
            let tl1 = l1;
            let tp1 = p1;
            if ( x1 > x_max ) {
                right_trim = true;
                const mu1 = (x_max - x0) / (x1 - x0);
                const mu0 = 1 - mu1;
                tx1 = x_max;
                ty1 = mu0*y0 + mu1*y1;  // 右端線と線分の交点の y 座標
                tl1 = mu0*l0 + mu1*l1;
                tp1 = mu0*p0 + mu1*p1;
            }


            if ( !is_extruded ) {

                // グリッド線の範囲
                const i_min = Math.max( Math.ceil(  (x0 - x_min) / step_x ), 1         );
                const i_max = Math.min( Math.floor( (x1 - x_min) / step_x ), div_x - 1 );

                let prev_x = tx0;
                let prev_y = ty0;
                let prev_l = tl0;
                let prev_p = tp0;

                for ( let i = i_min; i <= i_max; ++i ) {
                    const next_x = x_min + step_x * i;  // 垂直グリッド線の x 座標

                    const mu1 = (next_x - x0) / (x1 - x0);
                    const mu0 = 1 - mu1;

                    const next_y = mu0*y0 + mu1*y1;  // 垂直グリッド線と線分の交点の y 座標
                    const next_l = mu0*l0 + mu1*l1;
                    const next_p = mu0*p0 + mu1*p1;

                    if ( prev_x != next_x || prev_y != next_y ) {
                        const seg = (px <= qx) ?  [prev_x, prev_y, prev_l, prev_p, next_x, next_y, next_l, next_p] : [next_x, next_y, next_l, next_p, prev_x, prev_y, prev_l, prev_p];
                        const trim_line: TrimLine = {
                            segment_data: {
                                segment: seg as LineSegment,
                                line_number: data.segment_data.line_number,
                                x_offset: data.segment_data.x_offset,
                            },
                            start_trim: false,
                            end_trim: false,
                        };
                        trim_line_list.push( trim_line );
                    }

                    prev_x = next_x;
                    prev_y = next_y;
                    prev_l = next_l;
                    prev_p = next_p;
                }

                if ( prev_x != tx1 || prev_y != ty1 ) {
                    const seg = (px <= qx) ?  [prev_x, prev_y, prev_l, prev_p, tx1, ty1, tl1, tp1] : [tx1, ty1, tl1, tp1, prev_x, prev_y, prev_l, prev_p];
                    const trim_line: TrimLine = {
                        segment_data: {
                            segment: seg as LineSegment,
                            line_number: data.segment_data.line_number,
                            x_offset: data.segment_data.x_offset,
                        },
                        start_trim: false,
                        end_trim: false,
                    };
                    trim_line_list.push( trim_line );
                }
            }
            else {
                if ( tx0 != tx1 || ty0 != ty1 ) {

                    const seg = (px <= qx) ?  [tx0, ty0, tl0, tp0, tx1, ty1, tl1, tp1 ] : [ tx1, ty1, tl1, tp1, tx0, ty0, tl0, tp0 ];
                    let [ s_trim, e_trim ] = (px <= qx) ? [ left_trim, right_trim ] : [ right_trim, left_trim ];
                    const trim_line: TrimLine = {
                        segment_data: {
                            segment: seg as LineSegment,
                            line_number: data.segment_data.line_number,
                            x_offset: data.segment_data.x_offset,
                        },
                        start_trim: ( s_trim || data.start_trim ),
                        end_trim: ( e_trim || data.end_trim ),
                    };

                    const line_info = this._area_manager.getLineInfo( data.segment_data.line_number );
                    cfa_assert( line_info );
                    const [sx, sy, sl, sp, ex, ey, el, ep] = line_info.segment;
                    const x_offset = data.segment_data.x_offset;
                    if ( Math.abs( sx + x_offset - seg[0] ) < Number.EPSILON * 10  && Math.abs( sy - seg[1] ) < Number.EPSILON  *10 ) {
                        trim_line.start_trim = false;
                    }

                    if ( Math.abs( ex + x_offset - seg[4] ) < Number.EPSILON * 10 && Math.abs( ey - seg[5] ) < Number.EPSILON* 10 ) {
                        trim_line.end_trim = false;
                    }

                    trim_line_list.push(trim_line);
                }
            }
        }

        return trim_line_list;
    }

    private _divideYOnFlake( area: Area, msize: number, dpow: number, in_trim_line_list: TrimLine[], is_extruded: boolean ): TrimLine[]
    {
        // area の y 座標の範囲
        const y_min = Math.PI * (1 - (area.y + 1) * msize);
        const y_max = Math.PI * (1 - area.y * msize);

        const  div_y = 1 << dpow;                // 縦分割数: 2^dpow
        const step_y = (y_max - y_min) / div_y;  // 縦分割間隔

        const trim_line_list: TrimLine[] = [];

        // 水平グリッド線で分割
        for ( const data of in_trim_line_list ) {
            const [px, py, pl, pp, qx, qy, ql, qp] = data.segment_data.segment;

            const [x0, y0, l0, p0, x1, y1, l1, p1] = (py <= qy) ? [px, py, pl, pp, qx, qy, ql, qp] : [qx, qy, ql, qp, px, py, pl, pp];
            // assert: y0 <= y1

            if ( y1 < y_min || y0 >= y_max ) {
                // 線分の y 座標が area の範囲外
                continue;
            }

            if ( y0 == y1 ) {
                // 水平線分なので、水平グリッド線で分割しない
                trim_line_list.push( {
                    segment_data: {
                        segment: [px, py, pl, pp, qx, qy, ql, qp],
                        line_number: data.segment_data.line_number,
                        x_offset: data.segment_data.x_offset,
                    },
                    start_trim: data.start_trim,
                    end_trim: data.end_trim,
                })
                continue;
            }

            // 下端でトリミング
            let bottom_trim = false;
            let tx0 = x0;
            let ty0 = y0;
            let tl0 = l0;
            let tp0 = p0;
            if ( y0 <= y_min ) {
                bottom_trim = true;
                const mu1 = (y_min - y0) / (y1 - y0);
                const mu0 = 1 - mu1;
                tx0 = mu0*x0 + mu1*x1;  // 下端線と線分の交点の x 座標
                ty0 = y_min;
                tl0 = mu0*l0 + mu1*l1;
                tp0 = mu0*p0 + mu1*p1;
            }

            // 上端でトリミング
            let top_trim = false;
            let tx1 = x1;
            let ty1 = y1;
            let tl1 = l1;
            let tp1 = p1;
            if ( y1 > y_max ) {
                top_trim = true;
                const mu1 = (y_max - y0) / (y1 - y0);
                const mu0 = 1 - mu1;
                tx1 = mu0*x0 + mu1*x1;  // 上端線と線分の交点の x 座標
                ty1 = y_max;
                tl1 = mu0*l0 + mu1*l1;
                tp1 = mu0*p0 + mu1*p1;
            }


            if ( !is_extruded ) {
                // グリッド線の範囲
                const i_min = Math.max( Math.ceil(  (y0 - y_min) / step_y ), 1         );
                const i_max = Math.min( Math.floor( (y1 - y_min) / step_y ), div_y - 1 );

                let prev_x = tx0;
                let prev_y = ty0;
                let prev_l = tl0;
                let prev_p = tp0;

                for ( let i = i_min; i <= i_max; ++i ) {
                    const next_y = y_min + step_y * i;  // 水平グリッド線の y 座標

                    const mu1 = (next_y - y0) / (y1 - y0);
                    const mu0 = 1 - mu1;

                    const next_x = mu0*x0 + mu1*x1;  // 水平グリッド線と線分の交点の x 座標
                    const next_l = mu0*l0 + mu1*l1;
                    const next_p = mu0*p0 + mu1*p1;

                    if ( prev_x != next_x || prev_y != next_y ) {
                        const seg = (py <= qy) ? [prev_x, prev_y, prev_l, prev_p, next_x, next_y, next_l, next_p] : [next_x, next_y, next_l, next_p, prev_x, prev_y, prev_l, prev_p];
                        const trim_line: TrimLine = {
                            segment_data: {
                                segment: seg as LineSegment,
                                line_number: data.segment_data.line_number,
                                x_offset: data.segment_data.x_offset,
                            },
                            start_trim: false,
                            end_trim: false,
                        };
                        trim_line_list.push(trim_line);
                    }

                    prev_x = next_x;
                    prev_y = next_y;
                    prev_l = next_l;
                    prev_p = next_p;
                }

                if ( prev_x != tx1 || prev_y != ty1 ) {

                    const seg = (py <= qy) ? [prev_x, prev_y, prev_l, prev_p,  tx1, ty1, tl1, tp1] : [tx1, ty1, tl1, tp1, prev_x, prev_y, prev_l, prev_p ];
                    const trim_line: TrimLine = {
                        segment_data: {
                            segment: seg as LineSegment,
                            line_number: data.segment_data.line_number,
                            x_offset: data.segment_data.x_offset,
                        },
                        start_trim: false,
                        end_trim: false,
                    };
                    trim_line_list.push( trim_line );
                }
            }
            else {
                if ( tx0 != tx1 || ty0 != ty1 ) {
                    const seg = (py <= qy) ? [ tx0, ty0, tl0, tp0, tx1, ty1, tl1, tp1 ] : [ tx1, ty1, tl1, tp1, tx0, ty0, tl0, tp0 ];
                    let [ s_trim, e_trim ] = (py <= qy) ? [ bottom_trim, top_trim ] : [ top_trim, bottom_trim ];

                    const trim_line: TrimLine = {
                        segment_data: {
                            segment: seg as LineSegment,
                            line_number: data.segment_data.line_number,
                            x_offset: data.segment_data.x_offset,
                        },
                        start_trim: ( s_trim || data.start_trim ),
                        end_trim: ( e_trim || data.end_trim ),
                    };

                    const line_info = this._area_manager.getLineInfo( data.segment_data.line_number );
                    cfa_assert( line_info );
                    const [sx, sy, sl, sp, ex, ey, el, ep] = line_info.segment;
                    const x_offset = data.segment_data.x_offset;

                    //float計算による誤差の許容。 Number.EPSILON * 10が妥当な誤差値
                    if ( Math.abs( sx + x_offset - seg[0] ) < Number.EPSILON * 10 && Math.abs( sy - seg[1] ) <  Number.EPSILON * 10 ) trim_line.start_trim = false;
                    if ( Math.abs( ex + x_offset - seg[4] ) <  Number.EPSILON * 10 && Math.abs( ey - seg[5] ) <  Number.EPSILON * 10)  trim_line.end_trim = false;

                    trim_line_list.push( trim_line );
                }
            }
        }

        return trim_line_list;
    }



    /**
     * 頂点配列の生成
     *
     * @param area  地表断片の領域
     * @param sampler_provider   DEM Sampler Provider
     *
     * @return Mesh 用の頂点配列
     */
    private _createVertices( area: Area, sampler_provider: DemSamplerProvider, segments: LineSegment[], attribute_info: AttributeInfo[] ): Float32Array
    {
        const sampler = sampler_provider.newLinearSampler();
        const attribute_length = attribute_info.reduce((size,info) => size + info.size, 0);
        const [ox, oy, oz] = AreaUtil.getCenter( area, GeoMath.createVector3() );

        const num_segments = segments.length;
        const num_vertices = 4 * num_segments;
        const vertices     = new Float32Array( ( 11 + attribute_length ) * num_vertices );
        const geo_point    = new GeoPoint();
        const upward_vec    = GeoMath.createVector3();

        for ( let i = 0; i < num_segments; ++i ) {
            const [smx, smy, prev_length, prev_progress, emx, emy, next_length, next_progress] = segments[i];

            const [sgx, sgy, sgz] = toGocs( smx, smy, sampler );
            const [egx, egy, egz] = toGocs( emx, emy, sampler );

            const sx = sgx - ox;
            const sy = sgy - oy;
            const sz = sgz - oz;

            const ex = egx - ox;
            const ey = egy - oy;
            const ez = egz - oz;

            const dx = egx - sgx;
            const dy = egy - sgy;
            const dz = egz - sgz;

            const v = (11 + attribute_length) * 4 * i;

            geo_point.setFromGocs([sgx, sgy, sgz]);
            geo_point.getUpwardVector( upward_vec );

            // 始左、始右、終左、終右のループ
            for ( let j = 0; j < 4; ++j ) {
                const start = j < 2;
                const idx = v + j * ( 11 + attribute_length );

                vertices[idx]      = start ? sx : ex;  // a_position.x
                vertices[idx +  1] = start ? sy : ey;  // a_position.y
                vertices[idx +  2] = start ? sz : ez;  // a_position.z
                vertices[idx +  3] = dx;  // a_direction.x
                vertices[idx +  4] = dy;  // a_direction.y
                vertices[idx +  5] = dz;  // a_direction.z
                vertices[idx +  6] = upward_vec[0];  // a_up.x
                vertices[idx +  7] = upward_vec[1];  // a_up.y
                vertices[idx +  8] = upward_vec[2];  // a_up.z

                switch ( j ) {
                    case 0:
                        vertices[idx +  9] = -1;  // a_where.x
                        vertices[idx + 10] =  1;  // a_where.y
                        break;
                    case 1:
                        vertices[idx +  9] = -1;  // a_where.x
                        vertices[idx + 10] = -1;  // a_where.y
                        break;
                    case 2:
                        vertices[idx +  9] =  1;  // a_where.x
                        vertices[idx + 10] =  1;  // a_where.y
                        break;
                    case 3:
                        vertices[idx +  9] =  1;  // a_where.x
                        vertices[idx + 10] = -1;  // a_where.y
                        break;
                }

                if ( attribute_info.length > 0 ) {
                    vertices[idx +  11] = start ? prev_length : next_length;
                }
            }
        }

        return vertices;
    }


    /**
     * 頂点インデックスの生成
     *
     * @param num_segments  線分の数
     *
     * @return Mesh 用の頂点インデックス
     */
    private _createIndices( num_segments: number ): Uint32Array
    {
        const num_indices = 6 * num_segments;
        const indices     = new Uint32Array( num_indices );

        for ( let i = 0; i < num_segments; ++i ) {
            const base_d = 6 * i;
            const base_s = 4 * i;
            indices[base_d    ] = base_s;
            indices[base_d + 1] = base_s + 1;
            indices[base_d + 2] = base_s + 2;
            indices[base_d + 3] = base_s + 2;
            indices[base_d + 4] = base_s + 1;
            indices[base_d + 5] = base_s + 3;
        }

        return indices;
    }


    private createLineInfoList( trim_line_list: TrimLine[] ) : LineInfo[] | null
    {
        const line_info_list: LineInfo[] = [];
        for ( const trim_line of trim_line_list ) {
            const data = trim_line.segment_data;

            const line_num = data.line_number;
            const pre_line_num = line_num - 1;
            const next_line_num = line_num + 1;

            const non_trim_line = this._area_manager.getLineInfo( line_num );
            if ( !non_trim_line ) return null;


            const pre_line = this._area_manager.getLineInfo( pre_line_num );
            const next_line = this._area_manager.getLineInfo( next_line_num );


            const [ sx, sy, sl, sp, ex, ey, el, ep ] = data.segment;
            let dir = GeoMath.createVector2( [ ex - sx, ey - sy ]);
            let length = GeoMath.length2( dir );

            // length = length > 0.1 ? length : 0.1;

            let pre_data: SegmentData = {
                segment: [sx - dir[0], sy - dir[1], sl, sp, sx, sy, sl, sp ],
                // segment: segm,
                line_number: pre_line_num,
                x_offset: data.x_offset,
            };

            let next_data: SegmentData = {
                segment: [ ex, ey, el, ep,  ex + dir[0] , ey + dir[1], el, ep ],
                // segment: segm,
                line_number: next_line_num,
                x_offset: data.x_offset,
            };

            if ( !trim_line.start_trim  && pre_line) {
                const [ psx, psy, psl, psp, pex, pey, pel, pep ] = pre_line.segment;
                dir = GeoMath.createVector2( [ pex - psx, pey - psy ]);
                GeoMath.normalize2( dir, dir );
                pre_data = {
                    segment: [sx - dir[0] * length, sy - dir[1] * length, psl, psp, sx, sy, pel, pep],
                    line_number: pre_line_num,
                    x_offset: data.x_offset,
                };
            }

            if ( !trim_line.end_trim && next_line ) {
                const [ nsx, nsy, nsl, nsp, nex, ney, nel, nep ] = next_line.segment;
                dir = GeoMath.createVector2( [ nex - nsx, ney - nsy ]);
                GeoMath.normalize2( dir, dir );
                next_data = {
                    segment: [ ex, ey, nsl, nsp, ex + dir[0] * length, ey + dir[1] * length, nel, nep],
                    line_number: next_line_num,
                    x_offset: data.x_offset,
                };
            }

            line_info_list.push({
                line_data: data.segment,
                pre_line_data: pre_data.segment,
                next_line_data: next_data.segment,
            })

        }

        return line_info_list;
    }


    private _createVerticesForPrism( area: Area, sampler_provider: DemSamplerProvider, cb_data: LinePrismer, attribute_info: AttributeInfo[] ): Float32Array
    {
        const add_length = ( attribute_info.length > 0 );

        // モデル座標系の原点 (GOCS)
        // const origin = cb_data.origin;

        const origin = AreaUtil.getCenter( area, GeoMath.createVector3() );

        const num_segments = cb_data.num_points - 1;

        const num_vertices_box = 4 * 2 + 4 * 4; // 1本の線あたりの 上面底面 + 側面　の頂点数

        const pos_size = 3; //a_position
        const start_end_size = 3 + 3; //a_start_pos, a_end_pos
        const normal_size = 3 + 3 + 3; //a_start_normal, a_end_normal, a_right_normal
        const right_or_left = 1;

        const progress = 2; //a_progress
        const add_length_size = add_length ? 2 : 0;

        const vertex_size = pos_size + start_end_size + normal_size  + progress + right_or_left + add_length_size;

        const num_vertices_floats = vertex_size * ( num_vertices_box ) * num_segments;
        const vertices = new Float32Array( num_vertices_floats );

        const vert_data = cb_data.vert_data;

        // let index = 0;
        for ( let i = 0, index = 0; i < num_segments; i++, index += vertex_size ) {
            const vert_info = vert_data[i];

            const start_top = GeoMath.sub3( vert_info.start_top, origin, GeoMath.createVector3()) ;
            const end_top = GeoMath.sub3( vert_info.end_top, origin, GeoMath.createVector3()) ;
            const start_bottom = GeoMath.sub3( vert_info.start_bottom, origin, GeoMath.createVector3()) ;
            const end_bottom = GeoMath.sub3( vert_info.end_bottom, origin, GeoMath.createVector3()) ;

            const start_center = GeoMath.sub3( vert_info.start_center, origin, GeoMath.createVector3()) ;
            const end_center = GeoMath.sub3( vert_info.end_center, origin, GeoMath.createVector3()) ;

            const progress = GeoMath.createVector2([vert_info.start_dist, vert_info.end_dist]);

            const start_normal = vert_info.start_normal;
            const end_normal = vert_info.end_normal;
            const right_normal = vert_info.right_normal;

            let vertex_data: LineVertexData = {
                pos: start_top,

                s_center: start_center,
                e_center: end_center,

                s_normal: start_normal,
                e_normal: end_normal, 
                r_normal: right_normal,


                progress: progress,
                side: -1,

                length: [1,1]
            }

            if ( add_length ) vertex_data.length = [ vert_info.start_length, vert_info.end_length ];
            //上面
            {
                this._setVertexValueForPrism( vertices, vertex_data, index );
                vertex_data.side = 1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = end_top;
                vertex_data.side = -1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.side = 1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
            }

            //側面
            {
                vertex_data.pos = start_top;
                vertex_data.side = 1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = start_top;
                vertex_data.side = -1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = start_bottom;
                vertex_data.side = 1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = start_bottom;
                vertex_data.side = -1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );

                vertex_data.pos = start_top;
                vertex_data.side = -1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = end_top;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = start_bottom;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = end_bottom;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );

                vertex_data.pos = end_top;
                vertex_data.side = -1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.side = 1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = end_bottom;
                vertex_data.side = -1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.side = 1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );

                vertex_data.pos = end_top;
                vertex_data.side = 1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = start_top;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = end_bottom;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = start_bottom;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
            }

            //底面
            {
                vertex_data.pos = start_bottom;
                vertex_data.side = -1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = start_bottom;
                vertex_data.side = 1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = end_bottom;
                vertex_data.side = -1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
                vertex_data.pos = end_bottom;
                vertex_data.side = 1;
                this._setVertexValueForPrism( vertices, vertex_data, index += vertex_size );
            }
        }
        return vertices;
    }



    private _setVertexValueForPrism( vertices: Float32Array, data: LineVertexData, offset: number )
    {
        let index = offset;
        setVec3ToArray(data.pos, vertices, index ); //a_position
        setVec3ToArray(data.s_center, vertices, index + 3 ); //a_start_center
        setVec3ToArray(data.e_center, vertices, index + 6 ); //a_end_center
        setVec3ToArray(data.s_normal, vertices, index + 9 ); //a_start_normal
        setVec3ToArray(data.e_normal, vertices, index + 12 ); //a_end_normal
        setVec3ToArray(data.r_normal, vertices, index + 15 ); //a_right_normal
        setVec2ToArray( data.progress, vertices,index + 18 ); //a_progress
        vertices[index + 20] = data.side //a_side
        if ( data.length ) setVec2ToArray( data.length, vertices, index + 21);
    }

    private _createIndicesForPrism( cb_data: LinePrismer ): Uint32Array
    {

        const num_segments = cb_data.num_points - 1;


        let num_upper_triangles = 2;
        let num_side_triangles = 8;
        let num_bottom_triangles  = 2;


        let indices = new Uint32Array( 3 * ( num_upper_triangles + num_side_triangles + num_bottom_triangles ) * num_segments );
        // let indices = new Uint32Array( 3 * ( num_upper_triangles + num_side_triangles ) );
        // 前半に上面のポリゴンを設定

        let pointer = 0;
        let i_index = 0;
        let num_triangles = 0;

        for (let i = 0; i < num_segments; ++i) {

            const triangles = new Uint32Array( [pointer + 0, pointer + 1, pointer + 2, pointer + 2, pointer + 1, pointer + 3] );
            indices.set( triangles, i_index );

            // 側面のポリゴンを設定

            let num_quads = 4;
            let   ioffset = i_index + 3 * num_upper_triangles;  // indices 内の現在の四角形のオフセット
            let   voffset = pointer + 4;       // 頂点配列内の現在の四角形のオフセット

            for ( let j = 0; j < num_quads; ++j, ioffset += 6, voffset += 4 ) {
                // 左下三角形
                indices[ioffset    ] = voffset;
                indices[ioffset + 1] = voffset + 1;
                indices[ioffset + 2] = voffset + 2;
                // 右上三角形
                indices[ioffset + 3] = voffset + 2;
                indices[ioffset + 4] = voffset + 1;
                indices[ioffset + 5] = voffset + 3;
            }

            // // 底面のポリゴンを設定

            const voffset2 = 20;
            for ( let j = 0; j < num_bottom_triangles; ++j ) {
                indices[ i_index + (num_upper_triangles + num_side_triangles + j) * 3 + 0 ] = triangles[ j * 3 + 0 ] + voffset2;
                indices[ i_index + (num_upper_triangles + num_side_triangles + j) * 3 + 1 ] = triangles[ j * 3 + 2 ] + voffset2;
                indices[ i_index + (num_upper_triangles + num_side_triangles + j) * 3 + 2 ] = triangles[ j * 3 + 1 ] + voffset2;
            }

            num_triangles += ( num_upper_triangles + num_side_triangles + num_bottom_triangles );
            i_index += ( num_upper_triangles + num_side_triangles + num_bottom_triangles ) * 3;
            pointer += 4 * 6;
        }
        return indices;
    }

}



/**
 * @private
 */
function
toGocs( x: number, y: number, sampler: DemSampler )
{
    const λ = x;
    const φ = GeoMath.gudermannian( y );
    const r = GeoMath.EARTH_RADIUS + sampler.sample( x, y );

    const cosφ = Math.cos( φ );

    return [r * cosφ * Math.cos( λ ),
            r * cosφ * Math.sin( λ ),
            r * Math.sin( φ )];
}


/**
 * 経度の差を (-180, 180] に畳む (Degrees)
 */
function wrapLongitudeDifference( d: number ): number
{
    // % は剰余を正確に求めるので、巨大な差でも範囲内に収まる
    const r = d % 360;
    return (r > 180) ? r - 360 : (r <= -180) ? r + 360 : r;
}


/**
 * @summary 線分の領域管理
 *
 * @private
 */
export class LineAreaManager extends QAreaManager<SegmentData[]> {

    // 正規化の丸めで xR が π をわずかに超えたときに、x と y のどちらにもほとんど伸びない複製を作らない
    private static readonly WRAP_EPSILON = 1e-12;

    private _entity: AbstractLineEntity;

    private _segmentDataList: SegmentData[];

    all_length: number;

    /**
     * @param entity  管理対象のエンティティ
     */
    constructor( entity: AbstractLineEntity )
    {
        super();

        this._entity = entity;
        this._segmentDataList = [];
        this.all_length = 0;
    }


    /**
     * @override
     */
    getInitialContent(): SegmentData[]
    {
        const Degree = GeoMath.DEGREE;
        const RAngle = Math.PI / 2;  // 直角
        const TwoPI  = 2 * Math.PI;  // 2π

        const segment_data_list: SegmentData[] = [];

        // 頂点データ
        const points    = this._entity.getPointArray();
        // @ts-ignore
        const end_index = this._entity._num_points * 3;

        if ( end_index < 6 ) {
            // 線分なし
            return segment_data_list;
        }

        let dist_list = [0];
        let dist = 0;
        for ( let i = 0; i < end_index - 3; i+=3 ) {
            const d = GeoMath.length2([ wrapLongitudeDifference( points[i+3] - points[i] ), points[i+4] - points[i+1] ]);
            dist += GeoMath.EARTH_RADIUS * d * Degree;
            dist_list.push(dist);
        }

        const attribute_array = this._entity.getAttributeArray();

        // 線分の始点 (ラジアン)
        let lon0 = points[0] * Degree;
        let lat0 = points[1] * Degree;
        let attribute0 = (attribute_array ? attribute_array[0] : 0);
        let progress0 = 0;

        let lon1;
        let lat1;
        let attribute1;
        let progress1;

        let num_invalid_segments = 0;

        for ( let i = 3; i < end_index; i += 3, lon0 = lon1, lat0 = lat1, attribute0 = attribute1, progress0 = progress1 ) {
            // 線分の終点 (ラジアン)
            lon1 = points[i    ] * Degree;
            lat1 = points[i + 1] * Degree;
            attribute1 = (attribute_array ? attribute_array[i / 3] : 0);
            progress1 = dist_list[ i / 3 ] / dist;

            // 有限の経度どうしでも、差は Infinity に溢れることがある
            const dlon = points[i] - points[i - 3];

            if ( !Number.isFinite( lon0 ) || !Number.isFinite( lat0 ) ||
                 !Number.isFinite( lon1 ) || !Number.isFinite( lat1 ) || !Number.isFinite( dlon ) ) {
                ++num_invalid_segments;
                continue;
            }

            if ( lat0 <= -RAngle || lat0 >= RAngle ||
                 lat1 <= -RAngle || lat1 >= RAngle ) {
                // 端点の緯度の絶対値が RAngle 以上の線分は除外
                // ※ まだ検討していないので、とりあえずの処置
                continue;
            }

            // 単位球メルカトル座標系に変換
            const x0 = lon0;
            const y0 = GeoMath.invGudermannian( lat0 );
            const l0 = attribute0;
            const p0 = progress0;

            // 畳まない線分は入力の経度をそのまま使い、隣の線分と共有する頂点の x を一致させる
            const wrapped_dlon = wrapLongitudeDifference( dlon );
            const x1 = (wrapped_dlon === dlon) ? lon1 : lon0 + wrapped_dlon * Degree;
            const y1 = GeoMath.invGudermannian( lat1 );
            const l1 = attribute1;
            const p1 = progress1;

            // 西→東となるようにソート
            let [xL, yL, lL, pL, xR, yR, lR, pR] = (x0 < x1) ? [x0, y0, l0, p0, x1, y1, l1, p1] : [x1, y1, l1, p1 , x0, y0, l0, p0 ];

            // -π <= xL < π になるように xL を正規化
            if ( xL < -Math.PI || xL >= Math.PI ) {
                const dx = xR - xL;
                xL -= TwoPI * (Math.floor( (xL - Math.PI) / TwoPI ) + 1);
                if ( xL < -Math.PI || xL >= Math.PI ) {
                    // 誤差対策
                    xL = -Math.PI;
                }
                xR = xL + dx;
            }

            if ( xL == xR && yL == yR ) {
                // 長さ 0 の線分は除外
                continue;
            }

            const segment_data: SegmentData = {
                segment: (x0 < x1) ? [xL, yL, lL, pL, xR, yR, lR, pR] : [xR, yR, lR, pR, xL, yL, lL, pL],
                line_number: i / 3,
                x_offset: 0,
            };
            segment_data_list.push( segment_data );

            // xL を [-π, π) に正規化し、経度の差を π 以下に畳んだので、地表断片の範囲からはみ出すのは xR > π 側だけ。
            // はみ出した部分は 2π 西にずらした複製で描く
            const x_offset = -TwoPI;
            const over_x   = xR + x_offset + Math.PI;  // 複製のうち x > -π にある幅
            const is_tiny  = over_x < LineAreaManager.WRAP_EPSILON &&
                             over_x / (xR - xL) * Math.abs( yR - yL ) < LineAreaManager.WRAP_EPSILON;
            if ( over_x > 0 && !is_tiny ) {
                const wrapped_data: SegmentData = {
                    segment: (x0 < x1) ? [xL + x_offset, yL, lL, pL, xR + x_offset, yR, lR, pR] : [xR + x_offset, yR, lR, pR, xL + x_offset, yL, lL, pL],
                    line_number: i / 3,
                    x_offset,
                };
                segment_data_list.push( wrapped_data );
            }
        }

        if ( num_invalid_segments > 0 ) {
            console.warn( `mapray: ${num_invalid_segments} line segment(s) with non-finite coordinates are not drawn.` );
        }

        this._segmentDataList = segment_data_list;
        this.all_length = dist;

        return segment_data_list;
    }


    /**
     */
    override createAreaContent( min_x: number, min_y: number, msize: number, parent_content: SegmentData[] )
    {
        // 単位球メルカトルでの領域に変換
        const x_area_min = Math.PI * min_x;
        const x_area_max = Math.PI * (min_x + msize);
        const y_area_min = Math.PI * min_y;
        const y_area_max = Math.PI * (min_y + msize);

        const segmen_data_list = [];

        for ( const segment_data of parent_content ) {
            const [xP, yP, lP, dP, xQ, yQ, lQ, dQ] = segment_data.segment;
            if ( this._intersect( x_area_min, x_area_max, y_area_min, y_area_max, xP, yP, xQ, yQ ) ) {
                segmen_data_list.push( segment_data );
            }
        }

        return ( segmen_data_list.length > 0 ) ? segmen_data_list : Entity.AreaStatus.EMPTY;
    }


    /**
     * 矩形と線分の交差判定
     *
     * 矩形領域と線分が交差するかどうかを返す。
     * 矩形領域には x 座標が x_area_max の点と、y 座標が y_area_max の点は含まれないものとする。
     *
     * 事前条件:
     * - x_area_min < x_area_max
     * - y_area_min < y_area_max
     *
     * @param x_area_min  矩形領域の最小 x 座標
     * @param x_area_max  矩形領域の最大 x 座標
     * @param y_area_min  矩形領域の最小 y 座標
     * @param y_area_max  矩形領域の最大 y 座標
     * @param xP          線分端点 P の x 座標
     * @param yP          線分端点 P の y 座標
     * @param xQ          線分端点 Q の x 座標
     * @param yQ          線分端点 Q の y 座標
     *
     * @return {boolean}  交差するとき true, それ以外のとき false
     */
    private _intersect( x_area_min: number, x_area_max: number, y_area_min: number, y_area_max: number, xP: number, yP: number, xQ: number, yQ: number )
    {
        if ( Math.abs( xP - xQ ) < Math.abs( yP - yQ ) ) {
            // 線分が垂直に近いとき
            return this._nhorz_intersect( x_area_min, x_area_max, y_area_min, y_area_max, xP, yP, xQ, yQ );
        }
        else {
            // 線分が水平に近いとき
            return this._nhorz_intersect( y_area_min, y_area_max, x_area_min, x_area_max, yP, xP, yQ, xQ );
        }
    }


    /**
     * 矩形と非水平線分の交差判定
     *
     * 矩形領域と線分が交差するかどうかを返す。
     * 矩形領域には x 座標が x_area_max の点と、y 座標が y_area_max の点は含まれないものとする。
     *
     * 事前条件:
     * - x_area_min < x_area_max
     * - y_area_min < y_area_max
     * - yP != yQ
     *
     *
     * 注意: |yP - yQ| が小さいと精度が悪くなる。
     *
     * @param x_area_min  矩形領域の最小 x 座標
     * @param x_area_max  矩形領域の最大 x 座標
     * @param y_area_min  矩形領域の最小 y 座標
     * @param y_area_max  矩形領域の最大 y 座標
     * @param xP          線分端点 P の x 座標
     * @param yP          線分端点 P の y 座標
     * @param xQ          線分端点 Q の x 座標
     * @param yQ          線分端点 Q の y 座標
     *
     * @return 交差するとき true, それ以外のとき false
     */
    private _nhorz_intersect( x_area_min: number, x_area_max: number, y_area_min: number, y_area_max: number, xP: number, yP: number, xQ: number, yQ: number ): boolean
    {
        // 線分の y 座標の範囲
        const [y_line_min, y_line_max] = (yP < yQ) ? [yP, yQ] : [yQ, yP];

        if ( y_line_min >= y_area_max || y_line_max < y_area_min ) {
            // 線分の y 範囲が矩形領域の y 範囲の外側なので交差しない
            return false;
        }

        // 矩形領域と線分の y 座標が重なる範囲 (順不同)
        const y_range_0 = (y_area_min >= y_line_min) ? y_area_min : y_line_min;
        const y_range_1 = (y_area_max <= y_line_max) ? y_area_max : y_line_max;

        // y が {y_range_0, y_range_1} 範囲での線分の x 範囲 (順不同)
        const x_range_0 = xP + (xQ - xP) * (y_range_0 - yP) / (yQ - yP);
        const x_range_1 = xP + (xQ - xP) * (y_range_1 - yP) / (yQ - yP);

        // y が {y_range_0, y_range_1} 範囲での線分の x 範囲
        const [x_range_min, x_range_max] = (x_range_0 < x_range_1) ? [x_range_0, x_range_1] : [x_range_1, x_range_0];

        // [x_range_min, x_range_max] 範囲は矩形領域の x の範囲と重なるか？
        return (x_range_min < x_area_max) && (x_range_max >= x_area_min);
    }


    getLineInfo( line_number: number ): SegmentData | null
    {
        let target_line_info = null;
        for( const line_info of this._segmentDataList ) {
            if( line_info.line_number === line_number && line_info.x_offset === 0 ){
                target_line_info = line_info;
                break;
            }
        }
        return target_line_info;
    }

}



/**
 * @internal
 */
class LinePrismer {

    num_points: number;

    origin: Vector3;

    all_distance: number;

    vert_data: LinePrismInfo2[];

    constructor( line_info_list: LineInfo[], entity: AbstractLineEntity, area: Area, sampler_provider: DemSamplerProvider, terrain: FlakeMesh.HeightRange )
    {
        // let clamp_points = new Float64Array( points );

        const sampler = sampler_provider.newLinearSampler();

        const num_points = line_info_list.length + 1; // 頂点数
        const num_lines = line_info_list.length; // 線の本数


        const [ fsx, fsy, fsl, fsp, fex, fey, fel, fep ] = line_info_list[0].line_data;
        const [ fsgx, fsgy, fsgz ] = toGocs( fsx, fsy, sampler );
        const [ fegx, fegy, fegz ] = toGocs( fex, fey, sampler );

        this.all_distance = GeoMath.length3([fegx - fsgx, fegy - fsgy, fegz - fsgz ]) / Math.abs( fep - fsp );

        this.vert_data = [];

        // 線の幅の分も含めるため、線上の点ではなく Flake 全体の範囲を使う。
        const has_height = terrain.height_min <= terrain.height_max;
        const extrude_height = entity.getExtrudedHeight();
        const region = new GeoRegion();
        const start_geo = new GeoPoint();
        const end_geo = new GeoPoint();

        // 原点を設定
        this.origin = AreaUtil.getCenter( area, GeoMath.createVector3() );

        for ( let i = 0; i < num_lines; i++ ) {
            const  [sx, sy, l0, p0, ex, ey, l1, p1] = line_info_list[i].line_data;

            const [sgx, sgy, sgz ] = toGocs( sx, sy, sampler );
            const [egx, egy, egz ] = toGocs( ex, ey, sampler );

            const gocs_start_center = GeoMath.createVector3( [ sgx, sgy, sgz ] );
            const gocs_end_center = GeoMath.createVector3( [ egx, egy, egz ] );

            start_geo.setFromGocs( gocs_start_center );
            end_geo.setFromGocs( gocs_end_center );

            region.clear();
            region.addPoints( start_geo, end_geo );
            const height_range = has_height ?
                { min: terrain.height_min, max: terrain.height_max + Globe.getArcHeight( region.getNorthEast(), region.getSouthWest() ) } :
                { min: -1000.0, max: 10000.0 };

            start_geo.altitude = end_geo.altitude = height_range.min;

            const gocs_start_bottom = start_geo.getAsGocs( GeoMath.createVector3() );
            const gocs_end_bottom = end_geo.getAsGocs( GeoMath.createVector3() );

            start_geo.altitude = end_geo.altitude = height_range.max + extrude_height;

            const gocs_start_top = start_geo.getAsGocs( GeoMath.createVector3() );
            const gocs_end_top = end_geo.getAsGocs( GeoMath.createVector3() );

            const start_extrude_dir = GeoMath.sub3( gocs_start_top, gocs_start_bottom, GeoMath.createVector3() );
            const end_extrude_dir = GeoMath.sub3( gocs_end_top, gocs_end_bottom, GeoMath.createVector3() );

            let line_dir = GeoMath.sub3( gocs_end_center, gocs_start_center,  GeoMath.createVector3() );
            GeoMath.normalize3( line_dir, line_dir );

            const right_dir = GeoMath.cross3( line_dir, start_extrude_dir, GeoMath.createVector3() );

            let pre_line_dir =  GeoMath.copyVector3( line_dir, GeoMath.createVector3() );
            let next_line_dir = GeoMath.copyVector3( line_dir, GeoMath.createVector3() );

            const start_line_dir = GeoMath.copyVector3( line_dir, GeoMath.createVector3() );
            const end_line_dir = GeoMath.scale3( -1.0, line_dir, GeoMath.createVector3() );

            const [ pre_sx, pre_sy, pre_l0, pre_p0, pre_ex, pre_ey, pre_l1, pre_p1 ] = line_info_list[i].pre_line_data;
            const [ pre_sgx, pre_sgy, pre_sgz ] = toGocs( pre_sx, pre_sy, sampler );
            const [ pre_egx, pre_egy, pre_egz ] = toGocs( pre_ex, pre_ey, sampler );
            pre_line_dir = GeoMath.createVector3( [ pre_egx - pre_sgx, pre_egy - pre_sgy, pre_egz - pre_sgz ] );
            GeoMath.normalize3( pre_line_dir, pre_line_dir );

            const [ next_sx, next_sy, next_l0, next_p0, next_ex, next_ey, next_l1, next_p1 ] = line_info_list[i].next_line_data;
            const [ next_sgx, next_sgy, next_sgz ] = toGocs( next_sx, next_sy, sampler );
            const [ next_egx, next_egy, next_egz ] = toGocs( next_ex, next_ey, sampler );
            next_line_dir = GeoMath.createVector3( [ next_egx - next_sgx, next_egy - next_sgy, next_egz - next_sgz ] );
            GeoMath.normalize3( next_line_dir, next_line_dir );

            const pre_dot = GeoMath.dot3( pre_line_dir, start_line_dir );
            const next_dot = GeoMath.dot3( next_line_dir, end_line_dir );

            const start_sign = pre_dot <= 0.0 && pre_dot < 1.0 ? -1.0 : 1.0;
            const end_sign = next_dot <= 0.0 && next_dot < 1.0 ? -1.0 : 1.0;

            let s_dir = GeoMath.scale3( start_sign, pre_line_dir, GeoMath.createVector3() );
            let e_dir = GeoMath.scale3( end_sign, next_line_dir, GeoMath.createVector3() );
            GeoMath.add3( start_line_dir, s_dir, s_dir );
            GeoMath.add3( end_line_dir, e_dir, e_dir );

            const s_right = GeoMath.cross3( s_dir, start_extrude_dir, GeoMath.createVector3() );
            const e_right = GeoMath.cross3( e_dir, end_extrude_dir,  GeoMath.createVector3() );

            GeoMath.cross3( start_extrude_dir, s_right, s_dir );
            GeoMath.cross3( end_extrude_dir, e_right, e_dir );

            // 始点/終点の面の方向ベクトル
            const start_normal = GeoMath.normalize3( s_dir, GeoMath.createVector3() );
            const end_normal =   GeoMath.normalize3( e_dir, GeoMath.createVector3() );

            // 線の右方向ベクトル
            const normalized_right_dir =  GeoMath.normalize3( right_dir, GeoMath.createVector3() );

            // 下の2点を取得
            const start_bottom = gocs_start_bottom;
            const end_bottom = gocs_end_bottom;

            const start_top = gocs_start_top;
            const end_top = gocs_end_top;

            // bbox計算用
            const vert_x = [ start_top[0], end_top[0], start_bottom[0], end_bottom[0] ];
            const vert_y = [ start_top[1], end_top[1], start_bottom[1], end_bottom[1] ];
            const vert_z = [ start_top[2], end_top[2], start_bottom[2], end_bottom[2] ];

            // 1本の線のbbox
            const box_min_x = Math.min(...vert_x);
            const box_min_y = Math.min(...vert_y);
            const box_min_z = Math.min(...vert_z);

            const box_max_x = Math.max(...vert_x);
            const box_max_y = Math.max(...vert_y);
            const box_max_z = Math.max(...vert_z);

            // 1本の線のpivot
            const box_center_x = ( box_min_x + box_max_x) / 2;
            const box_center_y = ( box_min_y + box_max_y) / 2;
            const box_center_z = ( box_min_z + box_max_z) / 2;

            // 始点/終点の位置における線の進行度
            const start_dist = p0;
            const end_dist = p1;

            const prism_info :LinePrismInfo2 = {
                start_top: start_top,
                start_bottom: start_bottom,

                end_top: end_top,
                end_bottom: end_bottom,

                start_center: gocs_start_center,
                end_center: gocs_end_center,

                start_dist: start_dist,
                end_dist: end_dist,

                start_normal: start_normal,
                end_normal: end_normal,
                right_normal: normalized_right_dir,

                start_length: l0,
                end_length: l1,

                pivot: [ box_center_x, box_center_y, box_center_z],
                bbox: [ [box_min_x, box_min_y, box_min_z], [box_max_x, box_max_y, box_max_z] ]
            };

            this.vert_data.push( prism_info );
        }

        this.num_points = num_points;
    }
}



} // namespace AbstractLineEntity


const dst = GeoMath.createVector3();

//vector3の値をセットする
function
setVec3ToArray( vec: Vector3, array: [ x: number, y: number, z: number ] | Float32Array, index: number )
{
    array[index]     = vec[0];
    array[index + 1] = vec[1];
    array[index + 2] = vec[2];
}


//vector2の値をセットする
function
setVec2ToArray( vec: Vector2, array: [ x: number, y: number ] | Float32Array, index: number )
{
    array[index]     = vec[0];
    array[index + 1] = vec[1];
}



type LineSegment = [
    x0: number, y0: number, l0: number, p0: number,
    x1: number, y1: number, l1: number, p1: number
];

type SegmentData = {
    segment : LineSegment,
    line_number: number,
    // segment の x は元の線分の x にこの値を足したもの。BAKE のトリム解除判定で元の線分と比べるために使う
    x_offset: number,
}

type TrimLine = {
    segment_data: SegmentData;
    start_trim: boolean;
    end_trim: boolean;
}


type LineInfo = {
    line_data: LineSegment;
    pre_line_data: LineSegment
    next_line_data: LineSegment;
}




//1頂点の情報
type LineVertexData = {
    pos: Vector3,

    s_center: Vector3,
    e_center: Vector3,

    s_normal: Vector3,
    e_normal: Vector3, 
    r_normal: Vector3,

    progress: Vector2,
    side: number,

    length: Vector2,
}

//1本の線辺りの情報リスト
type LinePrismInfo = {
    start_top_right: Vector3,
    start_top_left: Vector3,
    start_bottom_right: Vector3,
    start_bottom_left: Vector3,

    end_top_right: Vector3,
    end_top_left: Vector3,
    end_bottom_right: Vector3,
    end_bottom_left: Vector3,

    start_center: Vector3,
    end_center: Vector3,

    start_dist: number,
    end_dist: number,

    right_normal: Vector3,
    start_normal: Vector3,
    end_normal: Vector3,

    pivot: Vector3,
    bbox: Vector3[]
}



type LinePrismInfo2 = {

    start_top: Vector3,
    start_bottom: Vector3,
    end_top: Vector3,
    end_bottom: Vector3,

    start_center: Vector3,
    end_center: Vector3,

    start_dist: number,
    end_dist: number,

    right_normal: Vector3,
    start_normal: Vector3,
    end_normal: Vector3,

    start_length: number,
    end_length: number,

    pivot: Vector3,
    bbox: Vector3[]
}




export default AbstractLineEntity;
