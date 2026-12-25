// 固定ユニットで描くレガシー経路 (B3D / 3D Tiles) のテクスチャユニット割り当てを固定する。
// パイプラインのレイアウトの並びから決めるユニット (RenderPipeline.textureUnits) は、GL のサンプラとマテリアルの記録の両方で同じ番号になることを確かめる。
import WaterPipeline from "../dist/es/WaterPipeline";
import ModelMaterial from "../dist/es/ModelMaterial";
import { AtmosphereLightingMode } from "../dist/es/AtmosphereLighting";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";
import { createWorld, textureRef, transformed, renderable } from "./helpers/model_material_draws";
import { RenderPass, RenderPipeline, RenderState, TextureFormat } from "../dist/es/gpu/index";
import { WebGL2BindGroupCache, WebGL2RenderPipeline } from "../dist/es/gpu/webgl2/index";
import PbrMaterial from "../dist/es/PbrMaterial";
import ModelPipeline from "../dist/es/ModelPipeline";
import WaterFoamMaterial from "../dist/es/WaterFoamMaterial";
import WaterFoamPipeline from "../dist/es/WaterFoamPipeline";
import PointCloudMaterial from "../dist/es/PointCloudMaterial";
import PointCloudPipeline from "../dist/es/PointCloudPipeline";
import SurfacePipeline from "../dist/es/SurfacePipeline";
import B3dPipeline from "../dist/es/B3dPipeline";
import SkyPipeline from "../dist/es/SkyPipeline";
import SunPipeline from "../dist/es/SunPipeline";
import MoonPipeline from "../dist/es/MoonPipeline";
import CloudPipeline from "../dist/es/CloudPipeline";
import MilkyWayPipeline from "../dist/es/MilkyWayPipeline";
import PinPipeline from "../dist/es/PinPipeline";
import TextPipeline from "../dist/es/TextPipeline";
import SimpleTextPipeline from "../dist/es/SimpleTextPipeline";
import ImageIconPipeline from "../dist/es/ImageIconPipeline";
import LinePipeline from "../dist/es/LinePipeline";
import PolygonPipeline from "../dist/es/PolygonPipeline";
import TonemapPipeline from "../dist/es/TonemapPipeline";
import AeAdaptPipeline from "../dist/es/AeAdaptPipeline";
import SkyViewLutPipeline from "../dist/es/SkyViewLutPipeline";
import { textureUnitNames } from "./helpers/texture";

// ModelMaterial は宣言のインデックスをユニット番号にする。1 つのユニットを指す sampler は 1 つだけなので、型の違う sampler が同じユニットを共有しない
test( "the largest ModelMaterial variant gives every sampler its own unit", () => {
    const options = {
        has_normal: true, has_punctual: true, atmosphere_lighting_mode: AtmosphereLightingMode.PHYSICAL,
        has_texture: true, has_metallic_roughness_map: true, has_normal_map: true, has_emissive_map: true, has_occlusion_map: true,
        has_specular_map: true, has_specular_color_map: true, has_diffuse_roughness: true, has_diffuse_roughness_map: true,
        has_clearcoat: true, has_clearcoat_map: true, has_clearcoat_roughness_map: true, has_clearcoat_normal_map: true,
        has_sheen: true, has_sheen_color_map: true, has_sheen_roughness_map: true,
        has_iridescence: true, has_iridescence_map: true, has_iridescence_thickness_map: true,
        has_anisotropy: true, has_anisotropy_map: true,
        has_transmission: true, has_transmission_map: true, has_volume: true, has_volume_map: true,
    };
    const names = ModelMaterial.samplerListFor( options );

    expect( new Set( names ).size ).toBe( names.length );
    expect( names ).toEqual( expect.arrayContaining( [ "u_punctual_cells", "u_punctual_list" ] ) );
} );


// --- 名前からユニット番号の表 (RenderPipeline.textureUnits) --------------------------------

const PASS  = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA16F } ], depth: { format: TextureFormat.Format.DEPTH24_STENCIL8 } } );
const STATE = new RenderState( {} );
const OFF   = AtmosphereLightingMode.OFF;


/** スタブの GL で WebGL2RenderPipeline を作り、リンク時にサンプラへ送ったユニットを名前ごとに集める */
function linkedUnits( option )
{
    // 頂点の並びはメッシュが埋める未設定のフィールドなので、ユニットに関係しない値で埋める
    const vertex_buffers = option.vertex_buffers.map( buffer => ( {
        ...buffer,
        byte_stride: buffer.byte_stride ?? 16,
        attributes:  buffer.attributes.map( a => ( { ...a, byte_offset: a.byte_offset ?? 0, format: a.format ?? "float32x4" } ) ),
    } ) );
    const stub = createGLStub( { resolve_uniforms: true } );
    // スタブは `#ifdef` で外れた宣言も返すので、どの uniform もブロックの中にあると答える
    const gl = new Proxy( stub.gl, { get: ( target, key ) => key !== "getActiveUniforms" ? target[key]
        : ( program, indices, pname ) => pname === target.UNIFORM_BLOCK_INDEX ? indices.map( () => 0 ) : target.getActiveUniforms( program, indices, pname ) } );
    new WebGL2RenderPipeline( gl, new WebGL2BindGroupCache( gl ), { ...option, vertex_buffers } );
    return new Map( stub.of( "uniform1i" ).map( call => [ call.args[0].name, call.args[1] ] ) );
}


/** マテリアルの 1 回の記録でバインドしたテクスチャ。キーはユニット番号 */
function recorded( material, formats, draw )
{
    const alloc = format => {
        const buffer = new ArrayBuffer( format.byte_size );
        return { f32: new Float32Array( buffer ), i32: new Int32Array( buffer ), generation: 0 };
    };
    material.beginRecording( new Map( formats.map( format => [ format, alloc( format ) ] ) ) );
    try {
        draw();
    }
    finally {
        var textures = new Map( material.endRecording() );
    }
    return textures;
}


const PIPELINES = {
    "sky":               () => SkyPipeline.option( PASS, STATE ),
    "sun":               () => SunPipeline.option( PASS, STATE ),
    "moon":              () => MoonPipeline.option( PASS, STATE ),
    "cloud":             () => CloudPipeline.option( PASS, STATE ),
    "milky way":         () => MilkyWayPipeline.option( PASS, STATE ),
    "pin":               () => PinPipeline.option( PASS, STATE, { rid: false } ),
    "text":              () => TextPipeline.option( PASS, STATE, { rid: false } ),
    "simple text":       () => SimpleTextPipeline.option( PASS, STATE, { rid: false } ),
    "image icon":        () => ImageIconPipeline.option( PASS, STATE, { rid: false } ),
    "volume line":       () => LinePipeline.option( PASS, STATE, { rid: false, path: false, bake: "GROUND" } ),
    "combined line":     () => LinePipeline.option( PASS, STATE, { rid: false, path: false, bake: "GROUND_AND_STRUCTURE" } ),
    "dashed volume line":   () => LinePipeline.option( PASS, STATE, { rid: false, path: false, bake: "GROUND", dash: true } ),
    "dashed combined line": () => LinePipeline.option( PASS, STATE, { rid: false, path: true, bake: "GROUND_AND_STRUCTURE", dash: true } ),
    "outline volume line":   () => LinePipeline.option( PASS, STATE, { rid: false, path: true, bake: "GROUND", dash: true, outline: true } ),
    "outline combined pick line": () => LinePipeline.option( PASS, STATE, { rid: true, path: false, bake: "GROUND_AND_STRUCTURE", outline: true } ),
    "baked polygon":     () => PolygonPipeline.option( PASS, STATE, { rid: false, bake: "GROUND", prism: false } ),
    "surface":           () => SurfacePipeline.option( PASS, STATE, {} ),
    "punctual surface":  () => SurfacePipeline.option( PASS, STATE, { punctual: true } ),
    "b3d":               () => B3dPipeline.option( PASS, STATE, {} ),
    "punctual b3d":      () => B3dPipeline.option( PASS, STATE, { punctual: true } ),
    "water foam":        () => WaterFoamPipeline.option( PASS, STATE ),
    "glTF":              () => ModelPipeline.option( PASS, STATE, { atmosphere_lighting_mode: OFF, has_normal: true, has_texture: true, has_skin: true } ),
    "tonemap":           () => TonemapPipeline.option( PASS, STATE ),
    "auto exposure":     () => AeAdaptPipeline.option( PASS, STATE ),
    "sky view LUT":      () => SkyViewLutPipeline.option( PASS ),
};


test.each( Object.keys( PIPELINES ) )( "for every pipeline, the unit WebGL2RenderPipeline assigns to each texture equals textureUnits( layouts ) and the material binds that texture at that unit (%s)", key => {
    const option = PIPELINES[key]();
    const units  = RenderPipeline.textureUnits( option.bind_group_layouts );
    const linked = linkedUnits( option );

    expect( textureUnitNames( units ).length ).toBeGreaterThan( 0 );
    expect( textureUnitNames( units ).filter( name => !linked.has( name ) ) ).toEqual( [] );
    expect( textureUnitNames( units ).filter( name => linked.get( name ) !== units.require( name ) ) ).toEqual( [] );
} );


test( "the units of a variant with images and frame textures follow the group order, counted by hand", () => {
    // 地表: グループ 1 の画像 3 枚が 0〜2、グループ 2 のフレームのテクスチャが 3 から (大気 LUT 3 枚、影)
    const surface = SurfacePipeline.textureUnitsOf( {} );
    expect( [ "u_image_hi", "u_image_lo", "u_image_mask" ].map( name => surface.get( name ) ) ).toEqual( [ 0, 1, 2 ] );
    expect( [ "u_aerial_perspective_lut", "u_transmittance_lut", "u_multi_scattering_lut", "u_shadowMapArray" ].map( name => surface.get( name ) ) )
        .toEqual( [ 3, 4, 5, 6 ] );
} );


test( "require throws for a texture name that no layout declares, and get returns undefined for it", () => {
    const surface = SurfacePipeline.textureUnitsOf( {} );
    expect( surface.require( "u_image_hi" ) ).toBe( 0 );
    expect( () => surface.require( "u_no_such_texture" ) ).toThrow( /'u_no_such_texture' is not a texture of this pipeline/ );
    expect( surface.get( "u_no_such_texture" ) ).toBeUndefined();
} );


test( "the material binds that texture at that unit: water foam, glTF and the point cloud LUTs", () => {
    // 泡
    const foam = new WaterFoamMaterial( createGLEnvStub( createGLStub() ) );
    const noise = { name: "noise" };
    const prev  = { name: "prev" };
    const foam_units = RenderPipeline.textureUnits( WaterFoamPipeline.option( PASS, STATE ).bind_group_layouts );
    const foam_textures = recorded( foam, [ WaterFoamPipeline.DRAW_UNIFORMS ], () => { foam.bindNoise( noise ); foam.bindPrev( prev ); } );
    expect( foam_textures.get( foam_units.get( "u_texture3D" ) ) ).toBe( noise );
    expect( foam_textures.get( foam_units.get( "u_prev" ) ) ).toBe( prev );

    // glTF: マテリアルのグループの画像と、頂点ステージのグループのジョイント行列
    const world = createWorld();
    const options = { atmosphere_lighting_mode: OFF, has_normal: true, has_texture: true, has_skin: true };
    const model = new ModelMaterial( world.glenv, options );
    const pbr = new PbrMaterial( { base_color_texture: textureRef( "base" ) } );
    const skin = { handle: { name: "joints" }, gpu_texture: { name: "joints gpu" } };
    model.bindProgram();
    const model_units = RenderPipeline.textureUnits( ModelPipeline.option( PASS, STATE, model.options ).bind_group_layouts );
    const model_textures = recorded( model, [ ModelPipeline.DRAW_UNIFORMS ],
                                     () => model.bindDraw( world.stage, renderable( pbr, transformed( 0 ), { skin } ) ) );
    expect( model_textures.get( model_units.get( "u_base_image" ) ) ).toBe( pbr.base_color_texture.texture.handle );
    expect( model_textures.get( model_units.get( "u_joint_matrices" ) ) ).toBe( skin.gpu_texture );

    // 点群: GL を直接呼ぶ経路が LUT をバインドするユニットは、ディスクリプタのレイアウトの番号と同じ
    const cloud_units = RenderPipeline.textureUnits( PointCloudPipeline.LAYOUTS );
    expect( [ ...PointCloudMaterial.IMAGE_UNITS ].filter( ( [ name, unit ] ) => cloud_units.get( name ) !== unit ) ).toEqual( [] );
} );
