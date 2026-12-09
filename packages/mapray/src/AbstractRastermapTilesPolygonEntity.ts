import AbstractPolygonEntity from "./AbstractPolygonEntity";
import GLEnv from "./GLEnv";
import Mesh from "./Mesh";
import GeoPoint from "./GeoPoint";
import GeoMath, { type Vector3, type Vector4 } from "./GeoMath";
import { Area } from "./AreaUtil";
import RenderStage from "./RenderStage";
import PolygonMaterial from "./PolygonMaterial";
import RastermapTilesPolygonMaterial from "./RastermapTilesPolygonMaterial";
import ImageProvider from "./ImageProvider";
import StandardImageProvider from "./StandardImageProvider";
import TileTextureCache from "./TileTextureCache";
import AltitudeMode from "./AltitudeMode";
import type DemSampler from "./DemSampler";
import type { DemSamplerProvider } from "./DemSampler";
import Scene from "./Scene";
import * as ViewerDefs from "./ViewerDefs";
import GeoRegion from "./GeoRegion";
import { cfa_assert } from "./util/assertion";
import Resource from "./Resource";
import { Enum, type EnumType } from "./util/type";



class AbstractRastermapTilesPolygonEntity extends AbstractPolygonEntity {

    private _glenv: GLEnv;

    private readonly _material: RastermapTilesPolygonMaterial;

    private _base_colormap?: AbstractRastermapTilesPolygonEntity.ColormapProp;

    private _colormaps?: AbstractRastermapTilesPolygonEntity.ColormapProp[];

    private _heightmaps?: AbstractRastermapTilesPolygonEntity.HeightmapProp[];

    private _max_level: number;

    private _ρ: number;

    private _height_min: number;

    private _height_max: number;

    private readonly _option_height_min?: number;

    private readonly _option_height_max?: number;

    private _roughness: number;

    private _high_quality_points: GeoPoint[];

    private _height_target: HeightTarget;

    private _animation_mode: AnimationMode;

    private _render_mode: RenderMode;

    private _annotationAreas: Map<string, Float64Array>;

    private _region: GeoRegion;

    private _info!: Required<ImageProvider.Info>;

    private _disposed = false;


    /**
     * @param scene        所属可能シーン
     * @param {object}       [opts]       オプション集合
     * @param {object}       [opts.json]  生成情報
     * @param {object}       [opts.refs]  参照辞書
     */
    constructor( scene: Scene, opts: AbstractRastermapTilesPolygonEntity.Option = {} )
    {
        super( scene, opts );

        this._altitude_mode = AltitudeMode.CLAMP;

        this._glenv = scene.glenv;
        this._material = new RastermapTilesPolygonMaterial( this._glenv );

        this._region = new GeoRegion();

        this._max_level = 0;
        this._ρ = 0;
        this._height_min = 0;
        this._height_max = 0;
        this._roughness = Math.max( opts.roughness ?? 2, 0 );
        this._high_quality_points = opts.high_quality_points ?? [];

        this._height_target = AbstractRastermapTilesPolygonEntity.HeightTarget.HEIGHTMAP1;
        this._animation_mode = AbstractRastermapTilesPolygonEntity.AnimationMode.NONE;
        this._render_mode = AbstractRastermapTilesPolygonEntity.RenderMode.COLOR;

        this._annotationAreas = new Map<string, Float64Array>();

        this._option_height_min = opts.height_min;
        this._option_height_max = opts.height_max;
    }


    /**
     * 高度モード。常に CLAMP
     */
    override get altitude_mode(): AltitudeMode
    {
        return AltitudeMode.CLAMP;
    }


    /**
     * 高度モードは CLAMP のみ。
     *
     * @throws Error  CLAMP 以外を指定した場合
     */
    override setAltitudeMode( value: AltitudeMode ): void
    {
        if ( value !== AltitudeMode.CLAMP ) {
            throw new Error( "altitude must be CLAMP" );
        }
    }


    /**
     * Heightmap で変位させた地表として描く。
     *
     * @internal
     */
    override get draws_as_ground_surface(): boolean { return true; }


    /**
     * AnnotationArea を Colormap と別の表示にするモード (`COLOR_AND_HEIGHTMAP` と `COLOR_REGION`) のとき true。
     *
     * @internal
     */
    override get needs_flake_mask(): boolean
    {
        return (
            this._render_mode === AbstractRastermapTilesPolygonEntity.RenderMode.COLOR_REGION ||
            this._render_mode === AbstractRastermapTilesPolygonEntity.RenderMode.COLOR_AND_HEIGHTMAP
        );
    }



    /** @internal */
    protected override createProducer(): { producer: AbstractPolygonEntity.FlakePrimitiveProducer | AbstractPolygonEntity.PrimitiveProducer, is_flake_mode: boolean }
    {
        return {
            producer: new AbstractRastermapTilesPolygonEntity.FlakePrimitiveProducer( this ),
            is_flake_mode: true,
        };
    }


    /**
     * Heatmap 表示に使うカラーテーブルを設定
     *
     * Heightmap の値が `min` のときに `colors` の先頭の色、`max` のときに末尾の色で塗る。
     * 範囲の外の値は端の色になる。
     *
     * @param colors  色の配列 (RGBA。各要素は 0.0〜1.0 の sRGB)。1 色以上
     * @param min     先頭の色に対応する Heightmap の値 (m)
     * @param max     末尾の色に対応する Heightmap の値 (m)
     * @param mode    色の間の補間方法
     *
     * @throws Error  `colors` が空のとき
     */
    setColorTable( colors: Vector4[], min: number, max: number, mode: AbstractRastermapTilesPolygonEntity.ColorTableMode ): void
    {
        this._material.setColorTable( colors, min, max, mode );
    }


    /**
     * Heightmap のタイルの境界線を表示するかを設定
     *
     * @param flag  表示するなら `true`
     *
     * @defaultValue `true`
     */
    setGridVisibility( flag: boolean ): void
    {
        this._material.gridVisibility = flag;
    }


    /**
     * Heightmap のタイルの境界線を表示するか
     *
     * @see {@link AbstractRastermapTilesPolygonEntity.setGridVisibility}
     * @readonly
     */
    get grid_visibility(): boolean
    {
        return this._material.gridVisibility;
    }


    /**
     * 半透明の合成を有効にするかを設定
     *
     * 有効にすると、Colormap やカラーテーブルの色のアルファ値で下の地表と合成する。
     *
     * @param flag  有効にするなら `true`
     *
     * @defaultValue `false`
     */
    setAlphaEnabled( flag: boolean ): void
    {
        this._material.setAlphaEnable( flag );
    }


    /**
     * 半透明の合成が有効か
     *
     * @see {@link AbstractRastermapTilesPolygonEntity.setAlphaEnabled}
     * @readonly
     */
    get alpha_enabled(): boolean
    {
        return this._material.alpha_enable;
    }


    /**
     * エンティティが持つ GPU の資源を解放する
     *
     * シェーダ、カラーテーブルのテクスチャ、Colormap と Heightmap のタイルのテクスチャを解放する。
     * {@link Scene.removeEntity} でシーンから外したエンティティを、もう使わないときに呼ぶ。
     * 呼んだ後のエンティティは使えない。
     */
    dispose(): void
    {
        this._disposed = true;
        this._material.dispose();
        const props = [ this._base_colormap, ...( this._colormaps ?? [] ), ...( this._heightmaps ?? [] ) ];
        for ( const prop of props ) {
            prop?.tile_cache.dispose();
        }
        this._base_colormap = undefined;
        this._colormaps = undefined;
        this._heightmaps = undefined;
    }


    /**
     * @internal
     */
    protected getMaterial( render_target: RenderStage.RenderTarget ): PolygonMaterial
    {
        return this._material;
    }


    async setBaseColormap( providerOrResource: ImageProvider | Resource ): Promise<void>
    {
        const prop = await this._createColormapProp( providerOrResource );
        if ( this._discardIfDisposed( [ prop ] ) ) return;
        this._base_colormap = prop;
    }

    clearBaseColormap(): void
    {
        this._base_colormap = undefined;
    }


    protected async setColormaps( providerOrResources: ( ImageProvider | Resource )[] ): Promise<void>
    {
        const props = await Promise.all( providerOrResources.map( providerOrResource => this._createColormapProp( providerOrResource ) ) );
        if ( this._discardIfDisposed( props ) ) return;
        this._colormaps = props;
        this._updateBoundary();
    }

    private async _createColormapProp( providerOrResource: ( ImageProvider | Resource ) ): Promise<AbstractRastermapTilesPolygonEntity.ColormapProp>
    {
        const provider = ( providerOrResource instanceof Resource ?
            new StandardImageProvider( providerOrResource ):
            providerOrResource
        );
        const tile_cache = new TileTextureCache( this._glenv, provider, { pole_info: new ViewerDefs.PoleInfo() } );
        await tile_cache.init();
        return { provider, tile_cache };
    }


    protected async setHeightmaps( providerOrResources: ( ImageProvider | Resource )[] ): Promise<void>
    {
        this._max_level = 0;
        this._ρ = 0;
        this._height_min = +Number.MAX_VALUE;
        this._height_max = -Number.MAX_VALUE;
        const props = await Promise.all( providerOrResources.map( async providerOrResource => this._createHeightmapProp( providerOrResource ) ) );
        if ( this._discardIfDisposed( props ) ) return;
        this._heightmaps = props;
        this._updateBoundary();
    }


    /**
     * 読み込みの途中で dispose() されていたら、読み込んだタイルのキャッシュを解放して true を返す
     */
    private _discardIfDisposed( props: { tile_cache: TileTextureCache }[] ): boolean
    {
        if ( !this._disposed ) return false;
        for ( const prop of props ) {
            prop.tile_cache.dispose();
        }
        return true;
    }


    private async _createHeightmapProp( providerOrResource: ( ImageProvider | Resource ) ): Promise<AbstractRastermapTilesPolygonEntity.HeightmapProp>
    {
        const provider = (providerOrResource instanceof Resource ?
            new StandardImageProvider( providerOrResource ):
            providerOrResource
        );
        const info = this._info = await provider.init();

        this._max_level = Math.max( info.zoom_level_range.max, this._max_level );

        this._ρ = Math.max( Math.round( Math.log2( info.image_size ) ), this._ρ );

        const pixel_format = info.pixel_format;
        cfa_assert( pixel_format.type === "height" );
        this._height_min = Math.min( ( pixel_format as ImageProvider.HeightmapPixelFormat ).min_value, this._height_min );
        this._height_max = Math.max( ( pixel_format as ImageProvider.HeightmapPixelFormat ).max_value, this._height_max );

        const tile_cache = new TileTextureCache( this._glenv, provider, { pole_info: new ViewerDefs.PoleInfo(), is_heightmap: true } );
        await tile_cache.init();
        return { provider, tile_cache };
    }


    /**
     * @internal
     */
    getPrimitiveProperties(): AbstractRastermapTilesPolygonEntity.PrimitiveProperties
    {
        // FlakePrimitiveProducer#createMesh() は heightmap が無いとメッシュを作らない
        const heightmaps = this._heightmaps;
        cfa_assert( heightmaps && heightmaps.length > 0 );
        return {
            base_colormap: this._base_colormap,
            colormaps:     this._colormaps,
            heightmaps,
            height_min:    this._option_height_min ?? this._height_min,
            height_max:    this._option_height_max ?? this._height_max,
            alpha:         this.getInterpolationAlpha(),
        };
    }


    /**
     * アニメーションの補間ファクター（0.0 〜 1.0）
     */
    protected getInterpolationAlpha(): number
    {
        return 0.0;
    }


    /**
     * Heightmap の解像度に合わせたメッシュの分割数 (2 の冪指数) を取得
     *
     * @internal
     */
    getMeshDpows( area: Area, dpows: [number, number] ): [number, number]
    {
        const pow = Math.pow( 2, area.z );
        const xt_min = area.x       / pow;
        const xt_max = (area.x + 1) / pow;
        const yt_min = area.y       / pow;
        const yt_max = (area.y + 1) / pow;

        let roughness = this._roughness;
        for ( const point of this._high_quality_points ) {
            const pos = getTilePos( point.longitude, point.latitude );
            if ( xt_min < pos.xt && pos.xt < xt_max &&
                yt_min < pos.yt && pos.yt < yt_max ) {
                roughness = 0;
                break;
            }
        }

        const zg = area.z;
        const ze = Math.min( this._max_level, area.z );
        const limit = this._ρ - roughness;

        const arg = Math.min( ze + this._ρ - zg, limit );

        return [
            Math.max( arg, dpows[0] ),
            Math.max( arg, dpows[1] ),
        ];
    }


    /**
     * @internal
     */
    hasHeightmaps(): boolean
    {
        return ( this._heightmaps?.length ?? 0 ) > 0;
    }


    /**
     * @internal
     */
    getAnnotationAreas(): Float64Array[]
    {
        return Array.from( this._annotationAreas.values() );
    }


    getBounds(): GeoRegion {
        const info = this._info;
        return info.bounds;
    }


    /**
     * Viewer load status aggregation
     * @internal
     */
    getPendingTileRequests(): number
    {
        let n = 0;
        if ( this._base_colormap ) n += this._base_colormap.tile_cache.getNumRequested();
        if ( this._colormaps ) {
            for ( const c of this._colormaps ) n += c.tile_cache.getNumRequested();
        }
        if ( this._heightmaps ) {
            for ( const h of this._heightmaps ) n += h.tile_cache.getNumRequested();
        }
        return n;
    }


    private _updateBoundary(): void
    {
        this.removeAllBoundaries();
        this._region.clear();
        const rastermaps = [];

        if ( this._heightmaps ) {
            rastermaps.push( ...this._heightmaps );
        }
        for ( const rastermap of rastermaps ) {
            this._region.merge( rastermap.provider.getInfo().bounds );
        }

        if ( !this._region.is_empty ) {
            const points = [];
            for ( const [u, v] of [ [0, 0], [0, 1], [1, 1], [1, 0] ] ) {
                const p = this._region.getPoint( u, v );
                if ( p ) points.push( p.longitude, p.latitude, p.altitude );
            }
            this.addOuterBoundary( points );
        }
    }


    /**
     * 指定idのAnnotation領域の削除
     * @param id 識別文字列
     */
    deleteAnnotationArea( id: string ): void
    {
        this._annotationAreas.delete( id );
        this.getFlakePrimitiveProducer()?.notifyForUpdate();
    }


    /**
     * Annotation領域の全削除
     */
    clearAnnotationArea(): void
    {
        this._annotationAreas.clear();
        this.getFlakePrimitiveProducer()?.notifyForUpdate();
    }


    /**
     * Annotation領域の追加または更新
     * @param id 識別文字列
     * @param points 経度, 緯度, 高さ... の配列
     */
    setAnnotationArea( id: string, points: number[] ): void
    {
        cfa_assert( points.length % 3 === 0 );
        const len = points.length / 3;
        const ps = new Float64Array( len * 2 );
        let pointsIndex = 0, psIndex = 0;
        for ( let i=0; i<len; i++ ) {
            const lon = points[pointsIndex++] * GeoMath.DEGREE;
            const lat = points[pointsIndex++] * GeoMath.DEGREE;
            pointsIndex++;
            ps[psIndex++] = lon;
            ps[psIndex++] = GeoMath.invGudermannian( lat );
        }
        this._annotationAreas.set( id, ps );
        this.getFlakePrimitiveProducer()?.notifyForUpdate();
    }


    /**
     * 表示するモードを設定
     *
     * @param render_mode 表示するモード
     * @param height_target 表示する対象のHeightmap
     * @param animation_mode　アニメーションのモード
     */
    protected setMode( render_mode: RenderMode, height_target: HeightTarget, animation_mode: AnimationMode ): void
    {
        this._height_target = height_target;
        this._animation_mode = animation_mode;
        this._render_mode = render_mode;
        this._material.setRenderMode( this._render_mode );
        this._material.setHeightTarget( this._height_target );
        this._material.setAnimationMode( this._animation_mode );
    }

}



namespace AbstractRastermapTilesPolygonEntity {



export interface Option extends AbstractPolygonEntity.Option {

    /**
     * Hightmapポリゴンの粗さ
     * 指定した数だけ解像度の指数を落として表示する
     * 0から解像度の指数(基本8)までの整数値
     * 0が高精細で大きくなるにつれ解像度が荒くなるが地表メッシュの解像度以下にはならない
     *
     * @defaultValue 2
     */
    roughness?: number;

    /**
     * 最高品質で表示する座標
     */
    high_quality_points?: GeoPoint[];

    /**
     * heightmapの最大標高
     */
    height_min?: number;

    /**
     * heightmapの最小標高
     */
    height_max?: number;
}



/**
 * RastermapTilesPolygonEntity の FlakePrimitiveProducer
 *
 * @internal
 */
export class FlakePrimitiveProducer extends AbstractPolygonEntity.FlakePrimitiveProducer {

    override getEntity(): AbstractRastermapTilesPolygonEntity {
        return super.getEntity() as AbstractRastermapTilesPolygonEntity;
    }

    protected override updatePrimitiveProperties()
    {
        super.updatePrimitiveProperties();
        const props = this._properties;
        cfa_assert( props );
        Object.assign( props, this.getEntity().getPrimitiveProperties() );
    }

    override createMesh( area: Area, dpows: [number, number], sampler_provider: DemSamplerProvider ): Mesh | null
    {
        const entity = this.getEntity();
        // 頂点の高さは heightmap から決めるので、heightmap が無ければ描画できない。
        // 境界は addOuterBoundary() で heightmap と無関係に追加されうる。
        if ( !entity.hasHeightmaps() ) {
            return null;
        }
        const mesh = super.createMesh( area, entity.getMeshDpows( area, dpows ), sampler_provider );
        if ( mesh ) {
            mesh.annotationAreas = entity.getAnnotationAreas();
        }
        return mesh;
    }


    override contributesToFlakeMask(): boolean
    {
        return true;
    }


    protected override _computeSlopeNormals( vertices: Float32Array,
                                            area: Area,
                                            dpows: [number, number],
                                            sampler_provider: DemSamplerProvider ): void
    {
        const msize = Math.PI * Math.pow( 2, 1 - area.z );
        const x_min = area.x * msize - Math.PI;
        const y_min = Math.PI - ( area.y + 1 ) * msize;
        const x_step = msize / ( 1 << dpows[0] );
        const y_step = msize / ( 1 << dpows[1] );
        const sampler = sampler_provider.newSampler( area.z + Math.max( dpows[0], dpows[1] ) );
        const west = GeoMath.createVector3();
        const east = GeoMath.createVector3();
        const south = GeoMath.createVector3();
        const north = GeoMath.createVector3();
        const tangent_e = GeoMath.createVector3();
        const tangent_n = GeoMath.createVector3();
        const normal = GeoMath.createVector3();

        for ( let i = 0; i < vertices.length; i += 9 ) {
            const mx = x_min + vertices[i + 6] * msize;
            const my = y_min + vertices[i + 7] * msize;
            this._mercatorToGocs( Math.max( x_min, mx - x_step ), my, sampler, west );
            this._mercatorToGocs( Math.min( x_min + msize, mx + x_step ), my, sampler, east );
            this._mercatorToGocs( mx, Math.max( y_min, my - y_step ), sampler, south );
            this._mercatorToGocs( mx, Math.min( y_min + msize, my + y_step ), sampler, north );
            GeoMath.sub3( east, west, tangent_e );
            GeoMath.sub3( north, south, tangent_n );
            GeoMath.cross3( tangent_e, tangent_n, normal );
            GeoMath.normalize3( normal, normal );
            vertices[i + 3] = normal[0];
            vertices[i + 4] = normal[1];
            vertices[i + 5] = normal[2];
        }
    }


    private _mercatorToGocs( mx: number, my: number, sampler: DemSampler, dst: Vector3 ): Vector3
    {
        const phi = GeoMath.gudermannian( my );
        const r = GeoMath.EARTH_RADIUS + sampler.sample( mx, my );
        const cos_phi = Math.cos( phi );
        dst[0] = r * cos_phi * Math.cos( mx );
        dst[1] = r * cos_phi * Math.sin( mx );
        dst[2] = r * Math.sin( phi );
        return dst;
    }

}



/**
 * @internal
 */
export interface ColormapProp {
    provider: ImageProvider;
    tile_cache: TileTextureCache;
}



/**
 * @internal
 */
export interface HeightmapProp {
    provider: ImageProvider;
    tile_cache: TileTextureCache;
}



/**
 * FlakePrimitiveProducer が primitive.properties に設定するプロパティ
 *
 * @internal
 */
export interface PrimitiveProperties {
    base_colormap?: ColormapProp;
    colormaps?: ColormapProp[];
    heightmaps: HeightmapProp[];
    height_min: number;
    height_max: number;
    alpha: number;
}



/**
 * カラーテーブルの色の間の補間方法
 *
 * @see {@link AbstractRastermapTilesPolygonEntity.setColorTable}
 */
export const ColorTableMode = Enum({

    /** 隣り合う色を線形に補間する */
    LINEAR: "linear",

    /** 補間せず、段階的に塗り分ける */
    STEP: "step",
});

/** @hidden */
export type ColorTableMode = EnumType<typeof ColorTableMode>;



/**
 * 表示モード
 */
export const enum RenderMode {

    /**
     * Colormapを表示
     */
    COLOR,

    /**
     * Heightmapの値でHeatmap表示
     */
    HEIGHTMAP,

    /**
     * Colormapを表示し、AnnotationAreaはHeightmapの値でHeatmap表示
     */
    COLOR_AND_HEIGHTMAP,

    /**
     * Colormapを表示し、AnnotationAreaはColormapのアニメーションを表示
     */
    COLOR_REGION,

}



/**
 * Heatmap値の計算方法
 */
export const enum HeightTarget {

    /**
     * Heightmap1の値をHeatmap処理対象とする
     */
    HEIGHTMAP1,

    /**
     * Heightmap2の値をHeatmap処理対象とする
     */
    HEIGHTMAP2,

     /**
     * Heightmap1 - Heightmap2 の値をHeatmap処理対象とする
     */
    HEIGHTMAP1_MINUS_HEIGHTMAP2,

    /**
     * Heightmap2 - Heightmap1 の値をHeatmap処理対象とする
     */
    HEIGHTMAP2_MINUS_HEIGHTMAP1,

    /**
     * Heightmap1 + Heightmap2 の値をHeatmap処理対象とする
     */
    HEIGHTMAP1_PLUS_HEIGHTMAP2,

    /**
     * Heightmap1 と Heightmap2 の平均値をHeatmap処理対象とする
     */
    HEIGHTMAP1_AVERAGE_HEIGHTMAP2,
}



export const enum AnimationMode {

     /** アニメーション無し */
    NONE,

    /** 高さのアニメーション */
    HEIGHT,

    /** Heatmapアニメーション */
    HEAT,

    /** 高さとHeatmapアニメーション */
    HEIGHT_AND_HEAT,

    /** Colormapアニメーション */
    COLOR,

    /** 高さとColormapアニメーション */
    COLOR_AND_HEIGHT,
}



} // AbstractRastermapTilesPolygonEntity



import HeightTarget = AbstractRastermapTilesPolygonEntity.HeightTarget;
import AnimationMode = AbstractRastermapTilesPolygonEntity.AnimationMode;
import RenderMode = AbstractRastermapTilesPolygonEntity.RenderMode;



/**
 * 基底タイル座標 (左上(0, 0)、右下(1, 1)) を取得
 * @param lon
 * @param lat
 * @returns xy,yt
 */
function getTilePos( lon: number, lat: number ): { xt: number, yt: number }
{
    // 正規化緯経度 (Degrees)
    const _lon = lon + 180 * Math.floor( (90 - lat) / 360 + Math.floor( (90 + lat) / 360 ) );
    const nlat = 90 - Math.abs( 90 - lat + 360 * Math.floor( (90 + lat) / 360 ) );  // 正規化緯度 [-90,90]
    const nlon = _lon - 360 - 360 * Math.floor( (_lon - 180) / 360 );               // 正規化緯度 [-180,180)

    // 単位球メルカトル座標
    const xm = nlon * GeoMath.DEGREE;
    const ym = GeoMath.invGudermannian( nlat * GeoMath.DEGREE );

    // 基底タイル座標 (左上(0, 0)、右下(1, 1))
    const dPI = 2 * Math.PI;
    const  xt = xm / dPI + 0.5;
    const  yt = 0.5 - ym / dPI;
    return { xt, yt };
}



export default AbstractRastermapTilesPolygonEntity;
