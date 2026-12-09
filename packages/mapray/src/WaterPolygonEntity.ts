import AltitudeMode from "./AltitudeMode";
import RenderStage from "./RenderStage";
import AbstractPolygonEntity from "./AbstractPolygonEntity";
import Entity from "./Entity";
import PolygonEntity from "./PolygonEntity";
import EntityMaterial from "./EntityMaterial";
import PolygonMaterial from "./PolygonMaterial";
import FlatColorMaterial from "./FlatColorMaterial";
import Scene from "./Scene";
import Resource from "./Resource";
import Loader from "./Loader";
import GeoJSONLoader from "./GeoJSONLoader";
import type WaterPolygonEntityVisualizer from "./WaterPolygonEntityVisualizer";
import SphericalSubdivider from "./SphericalSubdivider";
import GeoMath, { Vector3 } from "./GeoMath";


class WaterPolygonEntity extends AbstractPolygonEntity {

    private _visualizer?: WaterPolygonEntityVisualizer;


    /**
     * @param scene    所属可能シーン
     * @param options  生成オプション。json の高度モードは ABSOLUTE のみ受け付ける
     *
     * @throws Error  json が ABSOLUTE 以外の高度モードを指定した場合
     */
    constructor( scene: Scene, options: WaterPolygonEntity.Option = {} )
    {
        super( scene, options );

        // 基底のコンストラクタは生成情報の高度モードを setAltitudeMode を通さず入れるので、ここで弾く。
        if ( this.altitude_mode !== AltitudeMode.ABSOLUTE ) {
            throw new Error( "WaterPolygonEntity supports AltitudeMode.ABSOLUTE only" );
        }

        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { producer, is_flake_mode } = this.createProducer();
        this._producer = producer;
    }


    /** @internal */
    protected override createProducer(): { producer: AbstractPolygonEntity.PrimitiveProducer | AbstractPolygonEntity.FlakePrimitiveProducer, is_flake_mode: boolean }
    {
        const producer = new WaterPolygonEntity.PrimitiveProducer( this );
        producer.onChangeBoundary();
        return { producer, is_flake_mode: false };
    }


    /**
     * 水面の高度モードは ABSOLUTE のみ。
     *
     * 水面は自分と水底の高さの差から水深を求め、それで水の色・屈折・集光・打ち寄せ波の
     * 砕け方を決める。CLAMP は水面を地形へ貼るので差が 0 になり、RELATIVE は地形由来の
     * 汀線と DEM 水底が要る絶対水位を持たない。どちらも成立しないので受け付けない。
     *
     * @throws Error  ABSOLUTE 以外を指定した場合
     */
    override setAltitudeMode( value: AltitudeMode ): void
    {
        if ( value !== AltitudeMode.ABSOLUTE ) {
            throw new Error( "WaterPolygonEntity supports AltitudeMode.ABSOLUTE only" );
        }
    }


    /**
     * 水面の陰影は物理輝度で計算する。
     *
     * @internal
     */
    override get scene_referred(): boolean { return true; }


    /**
     * 描き終えた不透明シーンを読むか (画面空間反射と実 DEM の水深)。
     *
     * @internal
     */
    override get needs_scene_snapshot(): boolean
    {
        return this._visualizer?.needsSceneSnapshot() ?? false;
    }


    /**
     * 水面の見た目を決める Visualizer を設定する。
     *
     * 1 つの Visualizer を複数の水面で共有できる。
     */
    setVisualizer( visualizer: WaterPolygonEntityVisualizer )
    {
        if ( visualizer === this._visualizer ) {
            return;
        }

        if ( this.isAttached() ) {
            this._visualizer?.onDetach( this );
            this._visualizer = visualizer;
            visualizer.onAttach( this );
        }
        else {
            this._visualizer = visualizer;
        }
    }


    /**
     * 設定した Visualizer。設定していなければ undefined。
     */
    getVisualizer(): WaterPolygonEntityVisualizer | undefined
    {
        return this._visualizer;
    }


    /**
     * Visualizer を外す。外した水面は白一色で描く。
     */
    clearVisualizer()
    {
        if ( this.isAttached() ) {
            this._visualizer?.onDetach( this );
        }
        this._visualizer = undefined;
    }


    /**
     * @internal
     */
    override onAttach()
    {
        super.onAttach();
        this._visualizer?.onAttach( this );
    }


    /**
     * @internal
     */
    override onDetach()
    {
        // Visualizer は isAttached() が真の水面しか後始末しないので、外れる前に伝える。
        this._visualizer?.onDetach( this );
        super.onDetach();
    }


    changeHeight( height: number )
    {
        for ( const boundary of this.boundaries ) {
            for ( let j = 2; j < boundary.num_points*3; j+=3 ) {
                boundary.points[j] = height;
            }
        }

        this.getPrimitiveProducer()?.onChangeBoundary();
    }


    getHeight(): number | undefined
    {
        if ( this.boundaries.length === 0 ) return undefined;
        if ( this.boundaries[0].points.length === 0 ) return undefined;
        return this.boundaries[0].points[2];
    }


    /**
     * @internal
     */
    protected override getMaterial( render_target: RenderStage.RenderTarget ): EntityMaterial
    {
        const scene = this.scene;
        if ( render_target === RenderStage.RenderTarget.SCENE ) {
            if ( this._visualizer ) {
                return this._visualizer.getMaterial( scene.viewer );
            }
            return scene.viewer.material_cache.flat_color_material ??= new FlatColorMaterial( scene.glenv );
        }
        else if ( render_target === RenderStage.RenderTarget.RID ) {
            return scene.viewer.material_cache.polygon_pick_material ??= new PolygonMaterial( scene.glenv, { ridMaterial: true } );
        }
        else {
            throw new Error( "unknown render target: " + render_target );
        }
    }


    /**
     * WaterPolygonEntity をシーンにロードします。
     * @param scene シーン
     * @param resources WaterPolygonEntity 読み込み URL
     * @param options WaterPolygonEntity 生成オプション
     * @return WaterPolygonEntity[]
     */
    static async loadWaterPolygonGeoJSON( scene: Scene, resources: Resource[] | string[], options?: WaterPolygonEntity.LoadOption ): Promise<WaterPolygonEntity[]>
    {
        const ret: WaterPolygonEntity[] = [];

        for ( const resource of resources ) {
            const loader = new GeoJSONLoader( scene, resource, {
                transform: options?.transform,
                onEntity: ( loader: Loader, entity: Entity, prop: object ) => { // eslint-disable-line
                    if ( entity instanceof PolygonEntity ) {
                        const water_polygon_entity = WaterPolygonEntity.convertFromPolygonEntity(
                            entity, options );
                        ret.push( water_polygon_entity );
                        loader.scene.addEntity( water_polygon_entity );
                    }
                },
            } );

            await loader.load();
        }

        return Promise.resolve( ret );
    }


    /**
     * PolygonEntity を WaterPolygonEntity に変換します。
     * @param polygon_entity 変換元 PolygonEntity
     * @param options WaterPolygonEntity 生成オプション
     * @return WaterPolygonEntity
     */
    static convertFromPolygonEntity( polygon_entity: PolygonEntity, options?: WaterPolygonEntity.LoadOption ): WaterPolygonEntity
    {
        const water_polygon_entity = new WaterPolygonEntity( polygon_entity.scene );

        const points_converter = ( points: Float64Array ) => {
            const ret = new Array<number>( points.length );

            for ( let i = 0; i < points.length; ++i ) {
                ret[i] = points[i];
            }

            return ret;
        };

        const boundary_count = polygon_entity.getBoundaryCount();
        for ( let i = 0; i < boundary_count; ++i ) {
            const boundary = polygon_entity.getBoundaryAt( i );
            if ( i === 0 ) {
                water_polygon_entity.addOuterBoundary(
                    points_converter( boundary.points ) );
            }
            else {
                water_polygon_entity.addInnerBoundary(
                    points_converter( boundary.points ) );
            }
        }

        // 0 は「海抜 0 m」という有効な指定なので、真偽値で見ない。
        if ( options?.height !== undefined ) {
            water_polygon_entity.changeHeight( options.height );
        }

        if ( options?.visualizer ) {
            water_polygon_entity.setVisualizer( options.visualizer );
        }

        return water_polygon_entity;
    }

}


namespace WaterPolygonEntity {

/**
 * PolygonEntity の PrimitiveProducer
 *
 * @internal
 */
export class PrimitiveProducer extends AbstractPolygonEntity.PrimitiveProducer {

    override getEntity(): WaterPolygonEntity {
        return super.getEntity() as WaterPolygonEntity;
    }

    /**
     * 水面を球面に沿わせる。
     *
     * 境界の点だけで三角形に分けると、湾を横切る辺 (東京湾で 13 km) の真ん中が設定した高さより
     * 数 m 沈み、地形に潜り、汀線と水深もその分ずれる。
     */
    protected override subdivideTopSurface( points: Float64Array, triangles: Uint32Array ): { points: Float64Array, triangles: Uint32Array }
    {
        return PrimitiveProducer._subdivider.subdivide( points, triangles );
    }


    /** 弦の沈み込みの上限 [m]。辺 L の沈み込みは L²/(8R) なので、辺の上限はここから決まる。 */
    private static readonly MAX_SAG = 0.05;

    private static readonly _subdivider = new SphericalSubdivider(
        Math.sqrt( 8.0 * GeoMath.EARTH_RADIUS * PrimitiveProducer.MAX_SAG ) );


    protected override onUpdatePrimitiveMesh( vertices: Float32Array, indices: Uint32Array, stride: number, origin: Vector3 ): void
    {
        const owner = this.getEntity();
        owner.getVisualizer()?.onUpdateEntityMesh( owner, vertices, indices, stride, origin );
    }


    protected override updatePrimitiveProperties()
    {
        super.updatePrimitiveProperties();
        const owner = this.getEntity();
        // @ts-ignore
        const props = this._properties;
        owner.getVisualizer()?.setPrimitiveProperties( owner.scene.viewer, props, owner );
    }
}


/**
 * {@link WaterPolygonEntity} の生成オプション
 */
export interface Option extends AbstractPolygonEntity.Option {
    /** 生成情報。高度モードは ABSOLUTE のみ。 */
    json?: WaterPolygonEntity.Json;
}


export interface Json extends AbstractPolygonEntity.Json {

}


/**
 * {@link WaterPolygonEntity.loadWaterPolygonGeoJSON} と
 * {@link WaterPolygonEntity.convertFromPolygonEntity} のオプション
 */
export interface LoadOption {

    /** リソース要求変換関数 */
    transform?: Resource.TransformCallback;

    /** 水面の高さ (m)。絶対高さ。0 は海抜 0 m。省略時は元のポリゴンの高さのまま */
    height?: number,

    /** 変換した水面に付ける Visualizer */
    visualizer?: WaterPolygonEntityVisualizer,

}

}   // namespace WaterPolygonEntity


export default WaterPolygonEntity;
