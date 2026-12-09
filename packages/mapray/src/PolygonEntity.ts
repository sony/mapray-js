import AbstractPolygonEntity from "./AbstractPolygonEntity";
import RenderStage from "./RenderStage";
import PolygonMaterial from "./PolygonMaterial";
import GeoMath, { Vector3 } from "./GeoMath";
import Scene from "./Scene";
import AltitudeMode from "./AltitudeMode";
import Type from "./animation/Type";
import { cfa_assert } from "./util/assertion";


/**
 * 多角形エンティティ
 *
 * @animationBinding
 *
 * | Name         | Type                      |
 * | ------------ | ------------------------- |
 * | color        | vector3                   |
 * | opacity      | number                    |
 * | height       | number                    |
 *
 */
class PolygonEntity extends AbstractPolygonEntity {

    private _opacity: number;

    private _color: Vector3;

    private _extruded_height: number;

    /** @internal */
    protected _producer: AbstractPolygonEntity.PrimitiveProducer | AbstractPolygonEntity.FlakePrimitiveProducer;


    /**
     * @param scene  所属可能シーン
     * @param opts   オプション集合
     */
    constructor( scene: Scene, opts: PolygonEntity.Option = {} )
    {
        super( scene, opts );
        this._opacity  = 1.0;
        this._color    = GeoMath.createVector3( [1, 1, 1] );
        this._extruded_height = 0.0;

        const { producer } = this.createProducer();
        this._producer = producer;

        // 生成情報から設定
        if ( opts && opts.json ) {
            this._setupByJson( opts.json );
        }
    }


    /** @internal */
    protected override createProducer(): { producer: AbstractPolygonEntity.PrimitiveProducer | AbstractPolygonEntity.FlakePrimitiveProducer, is_flake_mode: boolean }
    {
        const is_flake_mode = this.altitude_mode === AltitudeMode.CLAMP;
        const producer = (
            is_flake_mode ? new PolygonEntity.FlakePrimitiveProducer( this ) :
            new PolygonEntity.PrimitiveProducer( this )
        );
        producer.onChangeBoundary();
        return { producer, is_flake_mode };
    }


    /** @internal */
    override getPrimitiveProducer()
    {
        const is_primitive = this.altitude_mode !== AltitudeMode.CLAMP;
        return  is_primitive ? this._producer as AbstractPolygonEntity.PrimitiveProducer : undefined;
    }


    /** @internal */
    override getFlakePrimitiveProducer()
    {
        const is_flake_mode = this.altitude_mode === AltitudeMode.CLAMP;
        return is_flake_mode ? this._producer as AbstractPolygonEntity.FlakePrimitiveProducer : undefined;
    }


    override use_stencil(): boolean
    {
        return true;
    }


    /**
     * 押し出し量 (m)
     */
    get extruded_height(): number { return this._extruded_height; }


    /**
     * 基本色
     *
     * @internal
     */
    get color(): Vector3 { return this._color; }


    /**
     * 不透明度
     *
     * @internal
     */
    get opacity(): number { return this._opacity; }



    /**
     * アニメーションの BindingBlock を初期化
     */
    protected override setupAnimationBindingBlock()
    {
        const block = this.animation;  // 実体は EasyBindingBlock
        const vector3Type = Type.find( "vector3" );
        const numberType  = Type.find( "number" );

        // パラメータ名: color
        // パラメータ型: vector3
        //   色
        block.addEntry( "color", [vector3Type], null, (value: Vector3) => {
            this.setColor( value );
        } );

        // パラメータ名: opacity
        // パラメータ型: number
        //   不透明度
        block.addEntry( "opacity", [numberType], null, (value: number) => {
            this.setOpacity( value );
        } );

        // パラメータ名: height
        // パラメータ型: number
        //   押し出し量
        block.addEntry( "height", [numberType], null, (value: number) => {
            this.setExtrudedHeight( value );
        } );
    }


    /**
     * 基本色を設定
     * @param color  基本色
     */
    setColor( color: Vector3 )
    {
        if ( this._color[0] !== color[0] ||
             this._color[1] !== color[1] ||
             this._color[2] !== color[2] ) {
            GeoMath.copyVector3( color, this._color );
            this._producer.onChangeProperty();
        }
    }


    /**
     * 不透明度を設定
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
     * 専用マテリアルを取得
     * @internal
     */
    protected override getMaterial( render_target: RenderStage.RenderTarget ): PolygonMaterial
    {
        const scene = this.scene;
        const material_cache = scene.viewer.material_cache;
        if ( render_target === RenderStage.RenderTarget.SCENE ) {
            return material_cache.polygon_material ??= new PolygonMaterial( scene.glenv );
        }
        else if (render_target === RenderStage.RenderTarget.RID) {
            return material_cache.polygon_pick_material ??= new PolygonMaterial( scene.glenv, { ridMaterial: true } );
        }
        else {
            throw new Error("unknown render target: " + render_target);
        }
    }


    private _setupByJson( json: PolygonEntity.Json )
    {
        // json.extruded_height
        if ( json.extruded_height !== undefined ) {
            this._setExtrudedHeight( json.extruded_height );
        }

        // json.color
        //     .opacity
        if ( json.color   !== undefined ) GeoMath.copyVector3( json.color, this._color );
        if ( json.opacity !== undefined ) this._opacity = json.opacity;
    }


    /**
     * 押し出し量 (m) を設定
     * @param height  押し出し量 (m)
     */
    setExtrudedHeight( height: number ): void
    {
        this._setExtrudedHeight( height );
    }


    /**
     * コンストラクタから呼ぶので、サブクラスが上書きしうる {@link setExtrudedHeight} とは分ける。
     */
    private _setExtrudedHeight( height: number ): void
    {
        if ( this._extruded_height !== height ) {
            this._extruded_height = height;
            this._producer.onChangeExtruded();
        }
    }

}



namespace PolygonEntity {



export interface Option extends AbstractPolygonEntity.Option {
    json?: PolygonEntity.Json;
}



export interface Json extends AbstractPolygonEntity.Json {

}



/**
 * PolygonEntity の PrimitiveProducer
 *
 * @internal
 */
export class PrimitiveProducer extends AbstractPolygonEntity.PrimitiveProducer {

    protected declare _properties: PolygonMaterial.Property;

    override getEntity(): PolygonEntity {
        return super.getEntity() as PolygonEntity;
    }

    protected override updatePrimitiveProperties()
    {
        super.updatePrimitiveProperties();
        const owner = this.getEntity();
        const props = this._properties;
        GeoMath.copyVector3( owner.color, props.color ?? (props.color = GeoMath.createVector3()) );

        props.opacity  = owner.opacity;
        props.lighting = owner.extruded_height !== 0.0;
    }
}


/**
 * PolygonEntity の FlakePrimitiveProducer
 *
 * @internal
 */
export class FlakePrimitiveProducer extends AbstractPolygonEntity.FlakePrimitiveProducer {

    protected declare _properties?: PolygonMaterial.Property;

    override getEntity(): PolygonEntity {
        return super.getEntity() as PolygonEntity;
    }

    protected override updatePrimitiveProperties()
    {
        super.updatePrimitiveProperties();
        const owner = this.getEntity();
        const props = this._properties;
        cfa_assert( props );
        GeoMath.copyVector3( owner.color, props.color ?? (props.color = GeoMath.createVector3()) );

        props.opacity  = owner.opacity;
        props.lighting = false;
    }
}


} // namespace PolygonEntity



export default PolygonEntity;
