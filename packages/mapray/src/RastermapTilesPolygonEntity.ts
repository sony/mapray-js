import AbstractRastermapTilesPolygonEntity from "./AbstractRastermapTilesPolygonEntity";
import type ImageProvider from "./ImageProvider";
import Scene from "./Scene";
import Resource from "./Resource";

import RenderMode = AbstractRastermapTilesPolygonEntity.RenderMode;
import HeightTarget = AbstractRastermapTilesPolygonEntity.HeightTarget;
import AnimationMode = AbstractRastermapTilesPolygonEntity.AnimationMode;


class RastermapTilesPolygonEntity extends AbstractRastermapTilesPolygonEntity {

    private _view_mode: RastermapTilesPolygonEntity.ViewMode = RastermapTilesPolygonEntity.ViewMode.COLOR;

    private _target: RastermapTilesPolygonEntity.Target = RastermapTilesPolygonEntity.Target.MAIN;


    /**
     * @param scene  所属可能シーン
     * @param opts   オプション集合
     *
     * @throws Error
     */
    constructor( scene: Scene, opts: AbstractRastermapTilesPolygonEntity.Option = {} )
    {
        super( scene, opts );
        this._updateMode();
    }


    async setColormap( provider: ImageProvider | Resource ): Promise<void>
    {
        await this.setColormaps([ provider ]);
    }


    /**
     * Heightmapを設定
     * @param main メインのHeightmap
     * @param sub サブのHeightmap
     */
    async setHeightmapMainSub( main: ImageProvider | Resource, sub?: ImageProvider | Resource ): Promise<void>
    {
        const providers = [ main ];
        if ( sub ) {
            providers.push( sub );
        }
        await super.setHeightmaps( providers );
    }


    /**
     * viewmodeを設定
     * @param viewmode 表示するモード
     */
    setViewMode( view_mode: RastermapTilesPolygonEntity.ViewMode ): void
    {
        this._view_mode = view_mode;
        this._updateMode();
    }


    setTarget( target: RastermapTilesPolygonEntity.Target ): void
    {
        this._target = target;
        this._updateMode();
    }


    private _updateMode(): void
    {
        this.setMode(
            this._getRenderMode(),
            this._getHeightTarget(),
            AnimationMode.NONE
        );
    }


    private _getRenderMode(): RenderMode
    {
        switch ( this._view_mode ) {
            case RastermapTilesPolygonEntity.ViewMode.COLOR:          return RenderMode.COLOR;
            case RastermapTilesPolygonEntity.ViewMode.CONTOUR:        return RenderMode.HEIGHTMAP;
            case RastermapTilesPolygonEntity.ViewMode.REGION_CONTOUR: return RenderMode.COLOR_AND_HEIGHTMAP;
            default: throw new Error("?");
        }
    }


    private _getHeightTarget(): HeightTarget
    {
        if ( this._view_mode === RastermapTilesPolygonEntity.ViewMode.COLOR ) return HeightTarget.HEIGHTMAP1;
        switch ( this._target ) {
            case RastermapTilesPolygonEntity.Target.MAIN:           return HeightTarget.HEIGHTMAP1;
            case RastermapTilesPolygonEntity.Target.SUB:            return HeightTarget.HEIGHTMAP2;
            case RastermapTilesPolygonEntity.Target.MAIN_MINUS_SUB: return HeightTarget.HEIGHTMAP1_MINUS_HEIGHTMAP2;
            case RastermapTilesPolygonEntity.Target.SUB_MINUS_MAIN: return HeightTarget.HEIGHTMAP2_MINUS_HEIGHTMAP1;
            case RastermapTilesPolygonEntity.Target.MAIN_PLUS_SUB:  return HeightTarget.HEIGHTMAP1_PLUS_HEIGHTMAP2;
            case RastermapTilesPolygonEntity.Target.AVERAGE:        return HeightTarget.HEIGHTMAP1_AVERAGE_HEIGHTMAP2;
            default: throw new Error("?");
        }
    }

}



namespace RastermapTilesPolygonEntity {



export const enum ViewMode {
    COLOR,
    CONTOUR,
    REGION_CONTOUR,
}



export const enum Target {
    MAIN,
    SUB,
    MAIN_MINUS_SUB,
    SUB_MINUS_MAIN,
    MAIN_PLUS_SUB,
    AVERAGE,
}



} // RastermapTilesPolygonEntity



export default RastermapTilesPolygonEntity;
