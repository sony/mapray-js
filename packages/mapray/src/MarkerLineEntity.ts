import GeoMath, { Vector3 } from "./GeoMath";
import RenderStage from "./RenderStage";
import Scene from "./Scene";
import Entity from "./Entity";
import Type from "./animation/Type";
import EasyBindingBlock from "./animation/EasyBindingBlock";
import AbstractLineEntity from "./AbstractLineEntity";
import LineMaterial from "./LineMaterial";



/**
 * 太さ付き連続線エンティティ
 *
 * @animationBinding
 *
 * | Name             | Type                      |
 * | ---------------- | ------------------------- |
 * | width            | number                    |
 * | color            | vector3                   |
 * | opacity          | number                    |
 * | dash_gap_color   | vector3                   |
 * | dash_gap_opacity | number                    |
 * | outline_color    | vector3                   |
 * | outline_width    | number                    |
 *
 */
class MarkerLineEntity extends AbstractLineEntity {

    /**
     * @param scene 所属可能シーン
     * @param opts  オプション集合
     */
    constructor( scene: Scene, opts: MarkerLineEntity.Option = {} )
    {
        super( scene, opts );

        this._width   = 1.0;
        this._color   = GeoMath.createVector3( [1.0, 1.0, 1.0] );
        this._opacity = 1.0;

        this._setupAnimationBindingBlock();

        // 生成情報から設定
        if ( opts && opts.json ) {
            this._setupByJson( opts.json );
        }
    }


    /**
     * アニメーションの BindingBlock を初期化
     */
    private _setupAnimationBindingBlock()
    {
        const block = this._animation as EasyBindingBlock;

        const number  = Type.find( "number"  );
        const vector3 = Type.find( "vector3" );

        // パラメータ名: width
        // パラメータ型: number
        //   線の太さ
        block.addEntry( "width", [number], null, (value: number) => {
            this.setLineWidth( value );
        } );
        
        // パラメータ名: color
        // パラメータ型: vector3
        //   色
        block.addEntry( "color", [vector3], null, (value: Vector3) => {
            this.setColor( value );
        } );
        
        // パラメータ名: opacity
        // パラメータ型: number
        //   不透明度
        block.addEntry( "opacity", [number], null, (value: number) => {
            this.setOpacity( value );
        } );

        // パラメータ名: dash_gap_color
        // パラメータ型: vector3
        //   破線の隙間の色
        block.addEntry( "dash_gap_color", [vector3], null, (value: Vector3) => {
            this.setDashGapColor( value );
        } );

        // パラメータ名: dash_gap_opacity
        // パラメータ型: number
        //   破線の隙間の不透明度
        block.addEntry( "dash_gap_opacity", [number], null, (value: number) => {
            this.setDashGapOpacity( value );
        } );

        // パラメータ名: outline_color
        // パラメータ型: vector3
        //   縁取りの色
        block.addEntry( "outline_color", [vector3], null, (value: Vector3) => {
            this.setOutlineColor( value );
        } );

        // パラメータ名: outline_width
        // パラメータ型: number
        //   縁取りの幅
        block.addEntry( "outline_width", [number], null, (value: number) => {
            this.setOutlineWidth( value );
        } );
    }


    /**
     * 複数の頂点を追加
     *
     * points は [lon_0, lat_0, alt_0, lon_1, lat_1, alt_1, ...] のような形式の配列を与える。
     *
     * @param points 頂点の配列
     */
    addPoints( points: number[] | Vector3 )
    {
        const add_size = points.length;
        if ( add_size == 0 ) {
            // 追加頂点が無いので変化なし
            return;
        }

        // バッファを拡張
        const target_size = this._num_points * 3 + add_size;
        const buffer_size = this._point_array.length;
        if ( target_size > buffer_size ) {
            const new_buffer = new Float64Array( Math.max( target_size, 2 * buffer_size ) );
            const old_buffer = this._point_array;
            const  copy_size = this._num_points * 3;
            for ( let i = 0; i < copy_size; ++i ) {
                new_buffer[i] = old_buffer[i];
            }
            this._point_array = new_buffer;
        }

        // 頂点追加処理
        const buffer = this._point_array;
        const   base = this._num_points * 3;
        for ( let j = 0; j < add_size; ++j ) {
            buffer[base + j] = points[j];
        }
        this._num_points = target_size / 3;

        // 形状が変化した可能性がある
        this._producer.onChangePoints();
    }


    /**
     * 指定された頂点座標を変更する
     * @experimental
     * @param index 変更対象の頂点の index。負の値は末尾から数える(-1 が最後の頂点)
     * @param point 変更後の座標
     * @throws Error index が範囲外のとき
     */
    replacePointAt( index: number, point: Vector3 ) {
        // 負の値は後ろから数える
        const idx = (index >= 0 ? index : this._num_points + index );

        if ( idx < 0 || idx >= this._num_points ) {
            throw new Error( `index out of bounds: ${index} (${this._num_points})` );
        }

        let p = idx * 3;
        for ( let i = 0; i < 3; ++i ) {
          this._point_array[p++] = point[i];
        }

        // 形状が変化した可能性がある
        this._producer.onChangePoints();
    }


    /**
     */
    private _setupByJson( json: MarkerLineEntity.Json )
    {
        // json.points
        this.addPoints( json.points );

        // json.line_width
        //     .color
        //     .opacity
        if ( json.line_width !== undefined ) this.setLineWidth( json.line_width );
        if ( json.color      !== undefined ) this.setColor( json.color );
        if ( json.opacity    !== undefined ) this.setOpacity( json.opacity );
    }


    /** @internal */
    protected override supportsLineStyles(): boolean
    {
        return true;
    }


    /**
     * 専用マテリアルを取得
     * @internal
     */
    protected override getLineMaterial( render_target: RenderStage.RenderTarget ): LineMaterial
    {
        const scene    = this.scene;
        const cache_id = (
            "_AbstractLineEntity_material_markerline" +
            (render_target === RenderStage.RenderTarget.RID ? "_pick" : "")
        );

        // @ts-ignore
        const material = scene[cache_id];
        if ( material ) {
            return material;
        }
        else {
            // scene にマテリアルをキャッシュ
            const opt = { ridMaterial: render_target === RenderStage.RenderTarget.RID };
            // @ts-ignore
            return scene[cache_id] = new LineMaterial( scene.glenv, false, opt );
        }
    }
}




namespace MarkerLineEntity {



export interface Option extends AbstractLineEntity.Option {
    /**
     * 生成情報
     */
    json?: Json;
}



export interface Json extends AbstractLineEntity.Json {
    points: number[];
}



} // namespace MarkerLineEntity




export default MarkerLineEntity;
