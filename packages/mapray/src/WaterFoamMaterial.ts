import Material, { registerBuiltinMaterial } from "./Material";
import WaterWaveField from "./WaterWaveField";
import { Vector2, Vector3 } from "./GeoMath";
import GLEnv from "./GLEnv";
import WaterShoreMap from "./WaterShoreMap";
import WaterFoamPipeline from "./WaterFoamPipeline";
import type GpuTexture from "./gpu/GpuTexture";
import type RenderPass from "./gpu/RenderPass";
import type RenderPipeline from "./gpu/RenderPipeline";
import type RenderState from "./gpu/RenderState";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";



/**
 * 泡マップ更新用マテリアル。
 *
 * 波の場は `common/water_wave.glsl` を可視の水面と共有する。見えている波と
 * 泡の出る場所がずれてはならないため、ここで別実装にはしない。
 *
 * @internal
 */
class WaterFoamMaterial extends Material {

    constructor( glenv: GLEnv )
    {
        super( glenv );
        this._empty_shore = WaterShoreMap.getEmptyTextures( glenv.device );
    }


    /** 汀線マップを使わないときに束縛する空のマップ (整数サンプラの型合わせ)。 */
    private _empty_shore: WaterShoreMap.Textures;

    /** {@link setParameters} が毎回組む uniform の値。描画ごとに確保しない */
    private readonly _values: UniformBufferFormat.Values = {};


    override get draw_uniforms(): UniformBufferFormat { return WaterFoamPipeline.DRAW_UNIFORMS; }


    protected override describePipeline( pass:         RenderPass,
                                         render_state: RenderState ): RenderPipeline.Option
    {
        return WaterFoamPipeline.option( pass, render_state );
    }


    setParameters( wave: WaterFoamMaterial.WaveParameter,
                   patch: WaterFoamMaterial.PatchParameter,
                   basis: WaterFoamMaterial.BasisParameter,
                   foam: WaterFoamMaterial.FoamParameter,
                   shore: WaterFoamMaterial.ShoreParameter | undefined ): void
    {
        const v = this._values;

        WaterWaveField.writeWaveValues( wave, v );
        // 浅水砕波は下の汀線マップから水深だけを引いて自前で判定するので、
        // 共有 glsl の汀線経路 (打ち寄せる波の位相) は使わない。
        WaterWaveField.writeDisabledShoreValues( v );

        v.u_patch_origin = patch.origin;
        v.u_patch_size   = patch.size;
        v.u_prev_origin  = patch.prev_origin;
        v.u_prev_size    = patch.prev_size;
        v.u_has_prev     = patch.has_prev ? 1 : 0;
        v.u_texel        = patch.texel;

        WaterWaveField.writeBasisValues( basis, v );

        v.u_dt         = foam.dt;
        v.u_flow       = foam.flow;
        v.u_foam_slope = foam.slope;
        v.u_foam_crest = foam.crest;
        v.u_foam_group = foam.group;
        v.u_foam_life  = foam.life;
        v.u_foam_rise  = foam.rise;

        if ( shore ) {
            v.u_foam_use_shore       = 1;
            v.u_shore_tiles_per_side = shore.textures.tiles_per_side;
            v.u_shore_tile_cells     = shore.textures.tile_cells;
            v.u_shore_rel_origin     = shore.rel_origin;
            v.u_shore_east_gocs      = shore.east;
            v.u_shore_north_gocs     = shore.north;
            v.u_shore_inv_extent     = 1.0 / shore.extent;
            v.u_shore_depth_scale    = shore.depth_scale;
            v.u_foam_break_ratio     = shore.break_ratio;
            v.u_foam_seabed_real     = shore.seabed_real ? 1 : 0;
            this.bindGpuTexture( UNIT_SHORE_INDEX, shore.textures.index );
            this.bindGpuTexture( UNIT_SHORE_TILES, shore.textures.tiles );
        }
        else {
            v.u_foam_use_shore = 0;
            // 読まれない値でも明示する (未設定の 0 に頼ると、読む位置が条件の外へ動いた
            // 瞬間に「全域が砕波水深」になる)。
            v.u_foam_break_ratio = 1.0;
            v.u_foam_seabed_real = 0;
            this.bindGpuTexture( UNIT_SHORE_INDEX, this._empty_shore.index );
            this.bindGpuTexture( UNIT_SHORE_TILES, this._empty_shore.tiles );
        }

        this.sendUniforms( WaterFoamPipeline.DRAW_UNIFORMS, v );
    }


    bindNoise( texture: GpuTexture ): void
    {
        this.bindGpuTexture( UNIT_TEXTURE3D, texture );
    }


    bindPrev( texture: GpuTexture ): void
    {
        this.bindGpuTexture( UNIT_PREV, texture );
    }
}


namespace WaterFoamMaterial {

export import WaveParameter = WaterWaveField.WaveParameter;

export interface PatchParameter {
    /** パッチの原点 (波平面座標 [m]) */
    origin: Vector2;
    /** パッチの一辺 [m] */
    size: number;
    /** 前フレームのパッチ原点 */
    prev_origin: Vector2;
    /** 前フレームのパッチの一辺 [m] */
    prev_size: number;
    /** 前フレームの結果が使えるか */
    has_prev: boolean;
    /** テクセル 1 個が覆う距離 [m] */
    texel: number;
}

export interface ShoreParameter {
    textures: WaterShoreMap.Textures;
    /** 汀線マップ原点 - align 原点 (align 座標)。GOCS のままだと float32 の刻みが粗すぎる。 */
    rel_origin: Vector3;
    east: Vector3;
    north: Vector3;
    /** マップの一辺 [m] */
    extent: number;
    /** 水深を 8bit に詰めるときの上限 [m] */
    depth_scale: number;
    break_ratio: number;
    /** 海底が実測 (実 DEM) か。可視の水面と同じ範囲で砕波させるために要る。 */
    seabed_real: boolean;
}

export import BasisParameter = WaterWaveField.BasisParameter;

export interface FoamParameter {
    /** 前フレームからの経過 [sec] */
    dt: number;
    /** 表層の流れ [m/s] (波平面座標) */
    flow: Vector2;
    slope: number;
    crest: number;
    group: number;
    /** 泡が消えるまでの時定数 [sec] */
    life: number;
    /** 砕け続けたときに飽和するまでの時間 [sec] */
    rise: number;
}

} // namespace WaterFoamMaterial


const UNIT_TEXTURE3D   = WaterFoamPipeline.TEXTURE_UNITS.require( "u_texture3D" );
const UNIT_PREV        = WaterFoamPipeline.TEXTURE_UNITS.require( "u_prev" );
const UNIT_SHORE_INDEX = WaterFoamPipeline.TEXTURE_UNITS.require( "u_shore_index" );
const UNIT_SHORE_TILES = WaterFoamPipeline.TEXTURE_UNITS.require( "u_shore_tiles" );


export default WaterFoamMaterial;


registerBuiltinMaterial( WaterFoamMaterial );
