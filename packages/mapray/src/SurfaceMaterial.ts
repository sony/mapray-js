import FlakeMaterial from "./FlakeMaterial";
import GeoMath from "./GeoMath";
import type { Matrix, Vector4 } from "./GeoMath";
import TileTextureCache from "./TileTextureCache";
import type GLEnv from "./GLEnv";
import type Viewer from "./Viewer";
import type RenderStage from "./RenderStage";
import type RenderFlake from "./RenderFlake";
import type FlakeMesh from "./FlakeMesh";
import type TileTexture from "./TileTexture";
import SurfacePipeline from "./SurfacePipeline";
import type ImageLayer from "./ImageLayer";
import Entity from "./Entity";
import Dom from "./util/Dom";
import Color from "./util/Color";
import type GpuTexture from "./gpu/GpuTexture";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";
import type RenderPass from "./gpu/RenderPass";
import type RenderPipeline from "./gpu/RenderPipeline";
import type RenderState from "./gpu/RenderState";
import SamplerState from "./gpu/SamplerState";
import TextureFormat from "./gpu/TextureFormat";
import type MaterialCache from "./MaterialCache";
import { registerBuiltinMaterial } from "./Material";


/**
 * 地表面マテリアル
 */
class SurfaceMaterial extends FlakeMaterial {

    /**
     * @param viewer  - 所有者である Viewer
     * @param options - 生成オプション
     */
    constructor( viewer: Viewer,
                 options: SurfaceMaterial.Option = {} )
    {
        const variant = SurfacePipeline.fromMaterialOption( options );
        super( viewer );
        this._variant = variant;
        const units = SurfacePipeline.textureUnitsOf( variant );
        this._unit_image_hi   = units.require( "u_image_hi" );
        this._unit_image_lo   = units.require( "u_image_lo" );
        this._unit_image_mask = units.require( "u_image_mask" );

        this._options = options;
        this._use_punctual = SurfaceMaterial._usesPunctual( options );

        this._viewer             = viewer;
        this._is_night           = options.nightMaterial === true;
        this._tile_texture_cache = viewer.tile_texture_cache;
        this._dummy_tile_texture = this._createDummyTileTexture( viewer.glenv, [128, 128, 128, 255] );

        this._image_zbias = 0;

        this._flake_to_gocs = GeoMath.createMatrixf();
        this._flake_to_view = GeoMath.createMatrixf();

        this._tmp_texture = this._createMaskTileTexture( viewer.glenv, false ).texture;

    }

    /**
     * 基底クラスはシェーダーしか解放しない。ここで作ったテクスチャと受光 variant は自分で消す。
     */
    override dispose(): void
    {
        this._punctual_variant?.dispose();
        this._punctual_variant = undefined;
        this._dummy_tile_texture.destroy();
        this._tmp_texture.destroy();
        super.dispose();
    }

    /**
     * ライトグリッドを受光する variant にするか。RID と NIGHTIMAGE は照明しないので対象外
     */
    private static _usesPunctual( options: SurfaceMaterial.Option ): boolean
    {
        return options.punctualMaterial === true && !options.ridMaterial && !options.nightMaterial;
    }


    /**
     * 同じ構成で局所光源を受光する variant を返す。初回に生成して保持する。
     * 受光できない構成 (RID・NIGHTIMAGE) と、受光 variant 自身はこのインスタンスを返す。
     * @internal
     */
    getPunctualVariant(): SurfaceMaterial
    {
        if ( this._use_punctual || this._options.ridMaterial || this._options.nightMaterial ) {
            return this;
        }
        return this._punctual_variant ??= new SurfaceMaterial( this._viewer, { ...this._options, punctualMaterial: true } );
    }


    /**
     * キャッシュ済みの地表マテリアルの受光 variant を先に生成する (最初のライトが来たフレームでの一斉コンパイル回避)。
     * @internal
     */
    static precompilePunctualVariants( material_cache: MaterialCache ): void
    {
        material_cache.surface_material?.getPunctualVariant();
        material_cache.surface_ground_space_material?.getPunctualVariant();
        material_cache.surface_ground_atmosphere_material?.getPunctualVariant();
        material_cache.translucent_surface_material?.getPunctualVariant();
    }


    // from FlakeMaterial
    override numDrawings(): number
    {
        return 1 + this._viewer.layers.num_drawing_layers;
    }


    /** @internal */
    override get draw_uniforms(): UniformBufferFormat { return SurfacePipeline.DRAW_UNIFORMS; }


    /** @internal */
    override get pipeline_variant(): object { return this._variant; }


    /** @internal */
    protected override describePipeline( pass:         RenderPass,
                                         render_state: RenderState ): RenderPipeline.Option
    {
        return SurfacePipeline.option( pass, render_state, this._variant );
    }


    // from FlakeMaterial
    override setFlakeParameter( stage:  RenderStage,
                                rflake: RenderFlake,
                                mesh:   FlakeMesh,
                                index:  number ): boolean
    {
        this.setCommonParameter( stage, mesh );

        if ( this._options.ridMaterial ) {
            this.sendUniform( SurfacePipeline.DRAW_UNIFORMS, U_RID, this._ridVector( 1 ) );
        }

        const param = this._getMaterialParameter( stage, rflake, index ); // @ToDo: stage => glenv

        if ( !param ) {
            return false;
        }

        if ( this._use_punctual ) {
            if ( stage.punctual_grid?.enabled ) {
                // 未設定の uniform (0) が「全チャンネル」になるよう補数で送る
                this._punctual_light_exclude = ~this._viewer.scene.ground_light_receive_mask;
            }
            this.sendUniform( SurfacePipeline.DRAW_UNIFORMS, U_PUNCTUAL_LIGHT_EXCLUDE, this._punctual_light_exclude );
        }

        const layer = this._viewer.layers.getDrawingLayer( index - 1 );

        mesh.mul_flake_to_gocs( identity_matrix, this._flake_to_gocs );
        // AP LUT は全パスで v_gocs_position を必要とするため常時設定する (u_obj_to_gocs は特定マクロのみ)
        this.sendUniform( SurfacePipeline.DRAW_UNIFORMS, U_LUT_OBJ_TO_GOCS, this._flake_to_gocs );
        // CSM 影のサンプル位置は view 空間 (GOCS 位置では fp32 精度が足りない)
        mesh.mul_flake_to_gocs( stage.gocs_to_view, this._flake_to_view );
        this.sendUniform( SurfacePipeline.DRAW_UNIFORMS, U_OBJ_TO_VIEW, this._flake_to_view );

        this.sendUniform( SurfacePipeline.DRAW_UNIFORMS, U_CORNER_LOD,       param.corner_lod );
        this.sendUniform( SurfacePipeline.DRAW_UNIFORMS, U_TEXCOORD_RECT_HI, param.image_hi.texcoord_rect );
        this.sendUniform( SurfacePipeline.DRAW_UNIFORMS, U_TEXCOORD_RECT_LO, param.image_lo.texcoord_rect );
        const image_param = SurfaceMaterial._tmp_image_param;
        image_param[0] = param.image_lo.lod;
        image_param[1] = ( param.image_hi.lod === param.image_lo.lod ) ? 0 : 1 / ( param.image_hi.lod - param.image_lo.lod );
        this.sendUniform( SurfacePipeline.DRAW_UNIFORMS, U_IMAGE_PARAM, image_param );

        // u_opacity は per-(frame, index) — index ごとに違う layer の不透明度を引くため
        // per-flake で設定 (同一 index pass 内では実質定数)。
        const ground_opacity = this._viewer.getGroundOpacity();
        const flat_opacity = typeof ground_opacity === "number" ? ground_opacity : 1.0;
        this.sendUniform( SurfacePipeline.DRAW_UNIFORMS, U_OPACITY, ( index === 0 ) ? flat_opacity : layer.getOpacity() );

        // u_obj_to_gocs は Flake ごとに値が異なるため per-flake のまま。
        // OPACITY_BY_DISTANCE / NIGHTIMAGE シェーダーが頂点シェーダーで使う。
        if ( index === 0 && typeof ground_opacity !== "number" ) {
            this.sendUniform( SurfacePipeline.DRAW_UNIFORMS, U_OBJ_TO_GOCS, this._flake_to_gocs );
        }
        if ( index > 0 && this._is_night ) {
            this.sendUniform( SurfacePipeline.DRAW_UNIFORMS, U_OBJ_TO_GOCS, this._flake_to_gocs );
        }

        this.bindGpuTexture( this._unit_image_hi, param.image_hi.texture );
        this.bindGpuTexture( this._unit_image_lo, param.image_lo.texture );
        this.bindGpuTexture( this._unit_image_mask, param.image_mask ?? this._tmp_texture );

        return true;
    }


    /**
     * {@link SurfaceMaterial} のパラメータを取得
     *
     * @remarks
     * `_image_zbias` を更新する。
     */
    private _getMaterialParameter( stage:  RenderStage,
                                   rflake: RenderFlake,
                                   index:  number ): MaterialParameter | null
    {
        const tex_cache = ( index === 0 ) ? this._tile_texture_cache : ( this._viewer.layers.getDrawingLayer( index - 1 ) as ImageLayer ).getTileCache();
        this._image_zbias = tex_cache.getImageZBias();

        const flake = rflake.flake;
        const zg = flake.z;

        if ( zg < tex_cache.getZoomLevelRange().min ) {
            return null;
        }

        const  x = flake.x;
        const  y = flake.y;
        let zi = Math.ceil( rflake.lod + this._image_zbias );

        if ( zg < zi ) {
            zi = zg;
        }

        const tiles = tex_cache.findNearestAncestors( zg, x, y, zi );
        if ( index >= 1 && tiles[0] === null ) {
            return null;
        }

        return {
            corner_lod: [rflake.lod_00, rflake.lod_10, rflake.lod_01, rflake.lod_11],
            image_hi: this._getImageParameter( tiles[0], zg, x, y, zi     ),
            image_lo: this._getImageParameter( tiles[1], zg, x, y, zi - 1 ),
            image_mask: this._getMaskImageParameter( stage, rflake ),
        };
    }


    /**
     * 画像パラメータを取得
     */
    private _getImageParameter( tile: TileTexture | null,
                                zg: number,
                                x:  number,
                                y:  number,
                                zi: number ): ImageParameter
    {
        if ( tile ) {
            const pow = Math.pow( 2, tile.z - zg );
            return {
                lod:           tile.z - this._image_zbias,
                texture:       tile.texture,
                texcoord_rect: [x*pow - tile.x, 1 - ( y + 1 )*pow + tile.y, pow, pow]
            };
        }
        else {
            const pow = Math.pow( 2, -zg );
            return {
                lod:           -this._image_zbias,
                texture:       this._dummy_tile_texture,
                texcoord_rect: [x*pow - Math.floor( pow * ( x + 0.5 ) ), 1 - ( y + 1 )*pow + Math.floor( pow * ( y + 0.5 ) ), pow, pow]
            };
        }
    }


    // @Todo Need to refactor for masks later
    public setupMaskImageParameter( stage: RenderStage, rflake: RenderFlake ): void
    {
        this._getMaskImageParameter( stage, rflake );
    }

    // @Todo Need to refactor for masks later
    private _getMaskImageParameter( stage: RenderStage, rflake: RenderFlake ): GpuTexture | null
    {
        const mask = rflake.flake.mask;
        if ( mask ) {
            if ( mask.isDirty ) {
                if ( !mask.isCommonData ) {
                    mask.texture?.destroy();
                }
                rflake.flake.mask = null;
            }
            else {
                return mask.texture;
            }
        }
        const fro = rflake.getRenderObject();
        if ( fro.num_entities > 0 ) {
            // const { ctx, texture } = rflake.flake.mask = this._createMaskTileTexture( stage.glenv, true );
            let ctx: CanvasRenderingContext2D | undefined = undefined;
            let rastermap: any;

            for ( let i=0; i<fro.num_entities; i++ ) {
                // @ts-ignore
                const { mesh, producer } = fro._edata_list[i];
                if ( !mesh.polygons || !mesh.bounds || !producer.contributesToFlakeMask() ) {
                    continue;
                }

                const [ x_min, y_min, x_size, y_size ] = mesh.bounds;
                const sx = MASK_SIZE / x_size;
                const sy = MASK_SIZE / y_size;

                // @ts-ignore @ToDo: check
                const areas = mesh.annotationAreas;
                if ( areas && areas.length > 0 ) {
                    if ( !ctx ) {
                        ctx = getMaskContext();
                    }
                    this._renderAnnotationAreaOfMesh( ctx, areas, x_min, y_min, sx, sy );
                }

                const maskColor = Color.toRGBString([0.01, 0, 0]);
                if (mesh.polygons === Entity.AreaStatus.EMPTY) {
                }
                else if (mesh.polygons === Entity.AreaStatus.FULL) {
                    if ( !ctx ) {
                        ctx = getMaskContext();
                    }
                    ctx.globalCompositeOperation = "destination-over";
                    ctx.fillStyle = maskColor;
                    ctx.fillRect( 0, 0, MASK_SIZE, MASK_SIZE );
                }
                else { // mesh.polygons === Entity.AreaStatus.PARTIAL
                    if ( !ctx ) ctx = getMaskContext();
                    ctx.globalCompositeOperation = "destination-atop";
                    this._renderPolygonsOfMesh( ctx, mesh.polygons, maskColor, x_min, y_min, sx, sy );
                }
            }

            if ( ctx ) {
                ctx.globalCompositeOperation = "destination-over";
                ctx.fillStyle = "#000"; // 0.0
                ctx.fillRect( 0, 0, MASK_SIZE, MASK_SIZE );
                const texture = this._createCanvasTexture( stage.glenv, ctx );
                rflake.flake.mask = { texture, isDirty: false };
                return texture;
            }
            else {
                // @ts-ignore
                const cache = this._viewer.globe.cache;
                // @ts-ignore
                const texture = cache["SURFACE_MATERIAL_EMPTY_TEXTURE"] ?? (cache["SURFACE_MATERIAL_EMPTY_TEXTURE"] = this._createCanvasTexture( stage.glenv, getMaskContext() ));
                rflake.flake.mask = { texture, isDirty: false, isCommonData: true };
                return texture;
            }
        }
        else {
            // @ts-ignore
            const cache = this._viewer.globe.cache;
            // @ts-ignore
            const texture = cache["SURFACE_MATERIAL_EMPTY_TEXTURE"] ?? (cache["SURFACE_MATERIAL_EMPTY_TEXTURE"] = this._createCanvasTexture( stage.glenv, getMaskContext() ));
            rflake.flake.mask = { texture, isDirty: false, isCommonData: true };
            return texture;
        }
    }


    private _renderAnnotationAreaOfMesh( ctx: CanvasRenderingContext2D, areas: Float64Array[], x_min: number, y_min: number, sx: number, sy: number ): void
    {
        ctx.beginPath();
        for ( const area of areas ) {
            const len = area.length / 2;
            for ( let j=0; j<len; j++ ) {
                const mx = area[j * 2];
                const my = area[j * 2 + 1];
                const x = sx * (mx - x_min);
                const y = sy * (my - y_min);
                if ( j == 0 ) ctx.moveTo( x, y );
                else ctx.lineTo( x, y );
            }
            ctx.closePath();
        }
        ctx.fillStyle = Color.toRGBString( [1.0, 0, 0] );
        ctx.fill();
        {
            //                  .- actual border
            //                  v
            //                  |
            //          |<----->|<----->|<----->|
            //          |  w px |  w px |  w px |
            //          |       |       |       |
            //     0.0  |  0.3  |  0.5  |  0.7  |  1.0
            // (outside)|       |       |       | (inside)
            //          |       |       |       |
            //          |       |       |       |
            // Crossing |       |       |       |
            //          |-------+-------+-------|
            //          |  0.7  |  0.7  |  0.7  |
            //   -------+-------+-------+-------+-------
            //     0.3  |  0.5  |  0.5  |  0.5  |  0.3
            // ---------+-------+-------+-------+--------- <-- actual border
            //     0.5  |  0.5  |  0.5  |  0.5  |  0.5
            //   -------+-------+-------+-------+-------
            //     0.7  |  0.7  |  0.7  |  0.7  |  0.7
            //   -------+-------+-------+-------+-------
            //          |       |       |       |
            //                  |
            //
            //          |< red >|< red >|< red >|
            //          :                 .--------------
            //          :                /
            //          :               /
            //          :              /
            // -----------------------'
            //
            // w = 4
            ctx.globalCompositeOperation = "source-atop";
            ctx.lineWidth = 16.0;
            ctx.strokeStyle = "#BBB"; // 0.7
            ctx.stroke();
            ctx.lineWidth = 8.0;
            ctx.strokeStyle = "#888"; // 0.5
            ctx.stroke();

            ctx.globalCompositeOperation = "destination-over";
            ctx.lineWidth = 4.0;
            ctx.strokeStyle = "#444"; // 0.3
            ctx.stroke();

            ctx.globalCompositeOperation = "source-over";
        }
    }


    private _renderPolygonsOfMesh( ctx: CanvasRenderingContext2D, polygons: any, color: string, x_min: number, y_min: number, sx: number, sy: number ): void
    {
        ctx.beginPath();
        for ( const { num_vertices, vertices } of polygons ) {
            for ( let i=0; i < num_vertices; ) {
                const x0 = sx * (vertices[i++] - x_min);
                const y0 = sy * (vertices[i++] - y_min);
                const x1 = sx * (vertices[i++] - x_min);
                const y1 = sy * (vertices[i++] - y_min);
                const x2 = sx * (vertices[i++] - x_min);
                const y2 = sy * (vertices[i++] - y_min);
                ctx.moveTo(x0, y0);
                ctx.lineTo(x1, y1);
                ctx.lineTo(x2, y2);
                ctx.closePath();
            }
        }
        ctx.fillStyle = color;
        ctx.fill();
    }


    /**
     * ダミーテクスチャを作成
     */
    private _createDummyTileTexture( glenv:  GLEnv,
                                     pixels: ArrayLike<number> ): GpuTexture
    {
        const texture = glenv.device.createTexture( {
            width: 1, height: 1, format: TextureFormat.Format.RGBA8, sampler: SamplerState.LINEAR_CLAMP } );
        texture.writeData( new Uint8Array( pixels ) );
        return texture;
    }


    private _createCanvasTexture( glenv: GLEnv, ctx: CanvasRenderingContext2D ): GpuTexture
    {
        const device  = glenv.device;
        const texture = device.createTexture( {
            width:   MASK_SIZE,
            height:  MASK_SIZE,
            format:  TextureFormat.Format.RGBA8,
            sampler: SamplerState.LINEAR_CLAMP } );
        texture.writeImage( ctx.canvas );

        return texture;
    }

    private _createMaskTileTexture( glenv: GLEnv, isRandom: boolean ): { ctx: CanvasRenderingContext2D, texture: GpuTexture }
    {
        const ctx = Dom.createCanvasContext( MASK_SIZE, MASK_SIZE );
        ctx.fillStyle = "green";
        ctx.fillRect( 0, 0, MASK_SIZE, MASK_SIZE );
        ctx.fillStyle = "red";
        if ( isRandom ) {
            /*
            ctx.fillRect(
                Math.random() * MASK_SIZE / 2,
                Math.random() * MASK_SIZE / 2,
                Math.random() * MASK_SIZE / 2,
                Math.random() * MASK_SIZE / 2
            );
            */
        }
        else {
            ctx.fillRect( 0, 0, MASK_SIZE, MASK_SIZE );
            // ctx.fillRect( 0, MASK_SIZE/2, MASK_SIZE/2, MASK_SIZE/2 );
            // ctx.fillRect( MASK_SIZE/2, 0, MASK_SIZE/2, MASK_SIZE/2 );
        }

        const texture = this._createCanvasTexture( glenv, ctx );
        return { ctx, texture };
    }


    private readonly _viewer: Viewer;
    private readonly _is_night: boolean;
    private readonly _tile_texture_cache: TileTextureCache;
    private readonly _dummy_tile_texture: GpuTexture;
    private          _image_zbias: number;
    private readonly _flake_to_gocs: Matrix;
    private readonly _flake_to_view: Matrix;
    private          _tmp_texture: GpuTexture;
    private readonly _options: SurfaceMaterial.Option;
    private readonly _use_punctual: boolean;
    private _punctual_variant?: SurfaceMaterial;
    private readonly _variant: SurfacePipeline.Variant;
    /** {@link _variant} の画像のテクスチャユニット番号 */
    private readonly _unit_image_hi: number;
    private readonly _unit_image_lo: number;
    private readonly _unit_image_mask: number;
    /** 点光源の受光チャンネルの補数。格子が有効な描画で決め、描画ごとに `u_draw` へ送る */
    private _punctual_light_exclude = 0;

    private static readonly _tmp_image_param = new Float32Array( 2 );

}


const MASK_SIZE = 256;
const MASK_CTX = Dom.createCanvasContext( MASK_SIZE, MASK_SIZE, { willReadFrequently : true } as CanvasRenderingContext2DSettings )


function getMaskContext( color?: string ) {
    const ctx = MASK_CTX;
    ctx.globalCompositeOperation = "source-over";
    if ( color ) {
        ctx.fillStyle = color;
        ctx.fillRect( 0, 0, MASK_SIZE, MASK_SIZE );
    }
    else {
        ctx.clearRect( 0, 0, MASK_SIZE, MASK_SIZE );
    }
    return ctx;
}



namespace SurfaceMaterial {


/**
 * 構築オプション
 */
export interface Option {

    /**
     * @defaultValue `false`
     */
    ridMaterial?: boolean;

    /**
     * @defaultValue `false`
     */
    nightMaterial?: boolean;

    /**
     * @defaultValue `false`
     */
    atmosphereFromSpaceMaterial?: boolean;

    /**
     * @defaultValue `false`
     */
    atmosphereMaterial?: boolean;

    /**
     * @defaultValue `false`
     */
    groundOpacityByDistanceMaterial?: boolean;

    /**
     * 局所光源のライトグリッドを受光する (ridMaterial / nightMaterial では無視)
     * @defaultValue `false`
     * @internal
     */
    punctualMaterial?: boolean;

}


} // namespace SurfaceMaterial


/**
 * 恒等行列
 */
const identity_matrix = GeoMath.setIdentity( GeoMath.createMatrix() );


// 描画ごとの uniform の位置。断片ごとに名前でルックアップしないよう読み込み時に取得する
const U_RID              = SurfacePipeline.DRAW_UNIFORMS.require( "u_rid" );
const U_LUT_OBJ_TO_GOCS  = SurfacePipeline.DRAW_UNIFORMS.require( "u_lut_obj_to_gocs" );
const U_OBJ_TO_VIEW      = SurfacePipeline.DRAW_UNIFORMS.require( "u_obj_to_view" );
const U_CORNER_LOD       = SurfacePipeline.DRAW_UNIFORMS.require( "u_corner_lod" );
const U_TEXCOORD_RECT_HI = SurfacePipeline.DRAW_UNIFORMS.require( "u_texcoord_rect_hi" );
const U_TEXCOORD_RECT_LO = SurfacePipeline.DRAW_UNIFORMS.require( "u_texcoord_rect_lo" );
const U_IMAGE_PARAM      = SurfacePipeline.DRAW_UNIFORMS.require( "u_image_param" );
const U_OPACITY          = SurfacePipeline.DRAW_UNIFORMS.require( "u_opacity" );
const U_OBJ_TO_GOCS      = SurfacePipeline.DRAW_UNIFORMS.require( "u_obj_to_gocs" );
const U_PUNCTUAL_LIGHT_EXCLUDE = SurfacePipeline.DRAW_UNIFORMS.require( "u_punctual_light_exclude" );


/**
 * マテリアルのパラメータ
 */
interface MaterialParameter {

    /**
     * 四隅の地表詳細レベル
     */
    corner_lod: [lod_00: number, lod_10: number, lod_01: number, lod_11: number];

    /**
     * 高レベル画像の情報
     */
    image_hi: ImageParameter;

    /**
     * 低レベル画像の情報
     */
    image_lo: ImageParameter;

    /**
     * ラベル画像の情報
     */
    image_mask: GpuTexture | null;

}


/**
 * 画像の情報
 */
interface ImageParameter {

    /**
     * 詳細レベル
     */
    lod: number;

    /**
     * テクスチャ
     */
    texture: GpuTexture;

    /**
     * 切り取り矩形
     */
    texcoord_rect: [s: number, t: number, w: number, h: number];

}


export default SurfaceMaterial;


registerBuiltinMaterial( SurfaceMaterial );
