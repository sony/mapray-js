import AbstractRastermapTilesPolygonEntity from "./AbstractRastermapTilesPolygonEntity";
import type ImageProvider from "./ImageProvider";
import Type from "./animation/Type";
import Scene from "./Scene";
import Resource from "./Resource";

import RenderMode = AbstractRastermapTilesPolygonEntity.RenderMode;
import HeightTarget = AbstractRastermapTilesPolygonEntity.HeightTarget;
import AnimationMode = AbstractRastermapTilesPolygonEntity.AnimationMode;


/**
 * RastermapTilesPolygonAnimationEntity
 *
 * @animationBinding
 *
 * | Name         | Type                      |
 * | ------------ | ------------------------- |
 * | alpha        | number                    |
 *
 */
class RastermapTilesPolygonAnimationEntity extends AbstractRastermapTilesPolygonEntity {

    private _view_mode: RastermapTilesPolygonAnimationEntity.ViewMode = RastermapTilesPolygonAnimationEntity.ViewMode.COLOR;
    private _animation_height: boolean = false;

    private _entity_render_mode: RenderMode = RenderMode.COLOR;
    private _entity_height_target: HeightTarget = HeightTarget.HEIGHTMAP1;
    private _entity_animation: AnimationMode = AnimationMode.NONE;

    /**
     * 補間ファクター（0.0 〜 1.0）
     */
    private _alpha: number;


    constructor( scene: Scene, opts: AbstractRastermapTilesPolygonEntity.Option = {} )
    {
        super( scene, opts );
        this._alpha = 0.0;

        this._updateMode();
        this._setupAnimationBindingBlock();
    }


    /**
     * Colormapを設定
     * @param from 表示するColormap
     * @param to アニメーション先のColormap
     */
    async setColormapFromTo( from: ImageProvider | Resource, to: ImageProvider | Resource ): Promise<void>
    {
        await this.setColormaps([ from, to ]);
    }


    /**
     * Heightmapを設定
     * @param from 表示するHeightmap
     * @param to アニメーション先のHeightmap
     */
    async setHeightmapFromTo( from: ImageProvider | Resource, to: ImageProvider | Resource, base?: ImageProvider | Resource ): Promise<void>
    {
        const heightmaps = [ from, to ];
        if ( base ) heightmaps.push( base );
        await this.setHeightmaps( heightmaps );
    }


    /**
     * view_modeを設定
     * @param view_mode 表示するモード
     */
    setViewMode( view_mode: RastermapTilesPolygonAnimationEntity.ViewMode ): void
    {
        this._view_mode = view_mode;
        switch ( this._view_mode ) {
            case RastermapTilesPolygonAnimationEntity.ViewMode.COLOR: this._entity_render_mode = RenderMode.COLOR; break;
            case RastermapTilesPolygonAnimationEntity.ViewMode.CONTOUR: this._entity_render_mode = RenderMode.HEIGHTMAP; break;
            case RastermapTilesPolygonAnimationEntity.ViewMode.REGION_COLOR: this._entity_render_mode = RenderMode.COLOR_REGION; break;
            case RastermapTilesPolygonAnimationEntity.ViewMode.REGION_CONTOUR: this._entity_render_mode = RenderMode.COLOR_AND_HEIGHTMAP; break;
        }
        this._updateMode();
    }


    /**
     * アニメーションの BindingBlock を初期化
     */
    private _setupAnimationBindingBlock()
    {
        // todo:
        const block = this.animation;  // 実体は EasyBindingBlock
        const numberType  = Type.find( "number" );

        block.addEntry( "alpha", [numberType], null, (value: number) => {
            this.setAlpha( value );
        } );
    }


    /**
     * 補間ファクター（0.0 〜 1.0）を設定。
     */
    setAlpha( value: number ): void
    {
        if ( value === this._alpha ) return;
        this._alpha = value;
    }


    /**
     * 補間ファクター（0.0 〜 1.0）を取得。
     */
    getAlpha(): number
    {
        return this._alpha;
    }


    protected override getInterpolationAlpha(): number
    {
        return this._alpha;
    }


    /**
     * animation_targetを設定
     * @param animation_height 高さをアニメーションをするか
     */
    setAnimationHeight( animation_height: boolean ): void
    {
        this._animation_height = animation_height;
        this._updateMode();
    }


    private _updateMode(): void
    {
        const animation_height = this._animation_height;
        if ( this._view_mode === RastermapTilesPolygonAnimationEntity.ViewMode.COLOR || this._view_mode === RastermapTilesPolygonAnimationEntity.ViewMode.REGION_COLOR ) {
            this._entity_animation = animation_height ? AnimationMode.COLOR_AND_HEIGHT : AnimationMode.COLOR;
        }
        else if ( this._view_mode === RastermapTilesPolygonAnimationEntity.ViewMode.CONTOUR || this._view_mode === RastermapTilesPolygonAnimationEntity.ViewMode.REGION_CONTOUR ) {
            this._entity_animation = animation_height ? AnimationMode.HEIGHT_AND_HEAT : AnimationMode.HEAT;
        }
        this.setMode( this._entity_render_mode , this._entity_height_target, this._entity_animation );
    }

}



namespace RastermapTilesPolygonAnimationEntity {



export const enum ViewMode {

    /**COLORMAPを表示 */
    COLOR,

    /**CONTOURを表示 */
    CONTOUR,

    /**領域内でCOLORMAPを表示 */
    REGION_COLOR,

    /**領域内でCONTOURを表示 */
    REGION_CONTOUR,
}



} // RastermapTilesPolygonAnimationEntity



export default RastermapTilesPolygonAnimationEntity;
