// ModelMaterial を描く手順を再生し、描画の時点の uniform とテクスチャを取り出す道具
//
// エンティティの経路 (setParameters) も Renderable の経路 (bindDraw) も、エンコーダと同じく記録の中で呼んで記録先から読む。
// 描画の時点の値だけを見る。同じ値を送り直すかどうか (GL 呼び出しの数) は見ない。
// 値は GPU が受け取る形 (float は f32、整数は int32) にそろえる。

import { createGLStub, StubTexture } from "../mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "../mocks/glenv-stub.js";
import GL_CONSTANTS from "../mocks/webgl2-constants.cjs";

import GeoMath from "../../dist/es/GeoMath";
import ModelMaterial from "../../dist/es/ModelMaterial";
import ModelPipeline from "../../dist/es/ModelPipeline";
import StageUniforms from "../../dist/es/StageUniforms";
import { attachStageUniforms } from "./stage_uniforms";
import FrameTextures from "../../dist/es/FrameTextures";
import PbrMaterial from "../../dist/es/PbrMaterial";
import PunctualGrid from "../../dist/es/PunctualGrid";
import MaterialHook from "../../dist/es/MaterialHook";
import { AtmosphereLightingMode } from "../../dist/es/AtmosphereLighting";
import { fakeTexture } from "./texture";


const GL_TARGET = { "2d": GL_CONSTANTS.TEXTURE_2D, "3d": GL_CONSTANTS.TEXTURE_3D, "2d_array": GL_CONSTANTS.TEXTURE_2D_ARRAY };


/** ラベル付きの GL テクスチャ (描画の記録にこの名前で出る) */
export function labeled( label )
{
    const texture = new StubTexture();
    texture.label = label;
    return texture;
}


/** ラベル付きの PbrMaterial のテクスチャ参照 */
export function textureRef( label, tex_coord = 0, transform = undefined )
{
    const ref = { texture: fakeTexture( { handle: labeled( label ) } ), tex_coord };
    if ( transform ) ref.transform = transform;
    return ref;
}


/** フレームのリソース表 (名前は FrameTextures の登録名) */
function frameTextures( names )
{
    const frame = new FrameTextures();
    for ( const [ name, target ] of names ) {
        frame.set( name, { handle: labeled( "frame:" + name ), target: GL_TARGET[target] } );
    }
    return frame;
}


/** 平行移動と回転を持つ view → GOCS (単位行列だと転置や取り違えが見えない) */
function viewToGocs()
{
    const m = GeoMath.createMatrix();
    const c = Math.cos( 0.3 ), s = Math.sin( 0.3 );
    m[0] = c;  m[1] = 0; m[2] = -s; m[3] = 0;
    m[4] = 0;  m[5] = 1; m[6] = 0;  m[7] = 0;
    m[8] = s;  m[9] = 0; m[10] = c; m[11] = 0;
    m[12] = 3875123.25; m[13] = 332211.5; m[14] = 5012345.75; m[15] = 1;
    return m;
}


/** 開いているカスケードの光源の行列 (GOCS → light clip)。軸ごとに縮尺が違い、回転を持つ (単位行列だと掛ける順が見えない) */
export const SHADOW_LIGHT_VIEW_PROJ = GeoMath.createMatrix( [
    1e-3,  1e-4, 0,     0,
    -2e-4, 2e-3, 0,     0,
    0,     0,    -5e-4, 0,
    -3875, -664, 0.25,  1,
] );


function createLightShadowMock()
{
    return {
        active: true,
        light_select: new Float32Array( [ 1, 0 ] ),
        computeViewToShadowMatrices: ( _v2g, dst ) => { for ( let i = 0; i < dst.length; ++i ) dst[i] = 0.01 * i - 0.2; return dst; },
        cascade_split_distances:   new Float32Array( [ 10, 40, 160, 640 ] ),
        cascade_texel_world_sizes: new Float32Array( [ 0.1, 0.4, 1.6, 6.4 ] ),
        cascade_depth_world_sizes: new Float32Array( [ 100, 200, 400, 800 ] ),
        light_direction: new Float32Array( [ 0.3, -0.8, 0.5 ] ),
        texel_size: 1 / 2048,
        depth_bias: 0.05,
        normal_bias: 1.5,
        shader_depth_bias: 0.05,
        shader_normal_bias: 1.5,
        shadow_far: 3000,
        normal_offset_max: 0.75,
        shader_normal_offset_max: 0.75,
        pcf_kernel: 3,
        cascade_fade_start: 0.85,
        shadow_debug_index: 0,
    };
}


function createGridMock()
{
    const grid = Object.create( PunctualGrid.prototype );
    const values = {
        u_punctual_inv_log_range: 0.125,
        u_punctual_dir_dir:       new Float32Array( [ 0, -1, 0 ] ),
        u_punctual_dir_color:     new Float32Array( [ 1, 0.9, 0.8 ] ),
        u_punctual_dir_lux:       12.5,
        u_punctual_dir_exclude:   ~3,
    };
    Object.defineProperty( grid, "enabled", { value: true } );
    Object.defineProperty( grid, "lights_gpu_buffer", { value: { label: "punctual lights" } } );
    grid.uniformValues = () => values;
    grid.ensureTextures = () => {};
    return grid;
}


/**
 * 1 つの場面の環境
 *
 * @param o.ldr_output     - 表示色のバッファへ描くステージか
 * @param o.shadow         - 影を落とす光源があるか
 * @param o.grid           - ライトグリッドを持つか
 * @param o.snapshot       - 不透明シーンのコピーがあるか
 * @param o.frame          - リソース表へ登録する [名前, ターゲット]
 */
export function createWorld( o = {} )
{
    const stub = createGLStub( { resolve_uniforms: true } );
    const glenv = createGLEnvStub( stub );
    const view_to_gocs = viewToGocs();
    const gocs_to_view = GeoMath.inverse_A( view_to_gocs, GeoMath.createMatrix() );
    const view_to_clip = GeoMath.createMatrix();
    for ( let i = 0; i < 16; ++i ) view_to_clip[i] = ( i % 5 === 0 ) ? 1.25 : 0.01 * i;
    const gocs_to_clip = GeoMath.mul_GA( view_to_clip, gocs_to_view, GeoMath.createMatrix() );

    const frame_textures = frameTextures( o.frame ?? [] );
    const viewer = {
        atmosphere: undefined,
        canvas_element: { width: 640, height: 480 },
        sun: { sun_direction: new Float32Array( [ 0.6, 0.0, 0.8 ] ), angular_diameter_degree: 0.5334, illuminance: 1.0 },
        // model_material_uniform_values.json は月の円盤が無い状態で記録したので、視直径 0 の月にする
        moon: { moon_direction: new Float32Array( [ 0.0, 0.0, 1.0 ] ), angular_diameter_degree: 0.0 },
        light_shadow: o.shadow ? createLightShadowMock() : null,
        render_effects: { tonemap_exposure: 2.0, tonemap_mode: undefined, apply_gamma: true },
        frame_number: 5,
        debug_stats: undefined,
        // 環境マップのテクスチャを、フレームのテクスチャの登録と同じものにする (Scene.registerEnvironmentTextureTo と同じ)
        scene: { environmentTexture: () => frame_textures.get( "env_cubemap" ) },
        getGroundOpacity: () => 1.0,
    };
    const stage = {
        target: "SCENE",
        getRenderTarget() { return this.target; },
        gocs_to_clip, gocs_to_view, view_to_gocs,
        _view_to_clip: view_to_clip,
        translucent_alpha: 1.0,
        translucent_mode: false,
        getTranslucentAlpha() { return this.translucent_alpha; },
        getTranslucentMode() { return this.translucent_mode; },
        ldr_output: o.ldr_output === true,
        ldr_exposure: 2.0,
        get display_to_scene() { return this.ldr_output ? 1.0 : 1.0 / this.ldr_exposure; },
        has_scene_snapshot: o.snapshot === true,
        punctual_grid: o.grid ? createGridMock() : null,
        frame_textures,
        shadow_light_view_proj: SHADOW_LIGHT_VIEW_PROJ,
        viewer,
    };
    attachStageUniforms( stage );
    return { stub, glenv, stage, draws: [] };
}


function material( world, options )
{
    return new ModelMaterial( world.glenv, { atmosphere_lighting_mode: AtmosphereLightingMode.OFF, has_normal: true, ...options } );
}


/** Renderable をマテリアルへ記録する */
function bindDraw( world, mat, item )
{
    record( world, mat, () => mat.bindDraw( world.stage, item ) );
}


/** エンティティのプリミティブをマテリアルへ記録する */
function setParameters( world, mat, prim )
{
    record( world, mat, () => mat.setParameters( world.stage, prim ) );
}


/**
 * エンコーダと同じく記録の中で `draw` を呼ぶ (本番でマテリアルへ値を渡すのは記録中だけ)
 *
 * 描画ごとの領域を 0 で始まる新しいものにして記録し、描画ごとのブロックと、グループ 0 のレイアウトが読むステージごとのブロック
 * (ステージの値の表が作る) の値を名前でコピーして `world.recorded` へ残す。
 */
function record( world, mat, draw )
{
    const buffer  = new ArrayBuffer( mat.draw_uniforms.byte_size );
    const regions = new Map( [ [ mat.draw_uniforms, { f32: new Float32Array( buffer ), i32: new Int32Array( buffer ), generation: 0 } ] ] );
    const stage_entries = StageUniforms.entriesOf( ModelPipeline.bindGroupLayouts( mat._options )[0] );
    const formats = [ mat.draw_uniforms, ...stage_entries.map( entry => entry.format ) ];
    mat.beginRecording( regions );
    let textures;
    try {
        draw();
    }
    finally {
        textures = new Map( mat.endRecording() );
    }
    const values = {};
    for ( const format of formats ) {
        const region = regions.get( format ) ?? world.stage.stage_uniforms.blockOf( stage_entries.find( entry => entry.format === format ) );
        for ( const { name, type, byte_offset, byte_size } of format.uniforms ) {
            const view = /INT|BOOL/.test( type ) ? region.i32 : region.f32;
            let data = Array.from( view.subarray( byte_offset >> 2, ( byte_offset + byte_size ) >> 2 ) );
            // mat3 の列は vec4 に詰める
            if ( /MAT3/.test( type ) ) data = [ 0, 1, 2, 4, 5, 6, 8, 9, 10 ].map( i => data[i] );
            values[name] = data.map( v => Object.is( v, -0 ) ? "-0" : v );
        }
    }
    world.recorded = { values, textures };
}


/** 描画の時点の記録。名前の無いテクスチャは GL で作った順の `gl#<番号>` で呼ぶ */
function snap( world, label, mat )
{
    const { values, textures } = world.recorded;
    world.recorded = null;
    const created = world.stub.calls.filter( c => c.name === "createTexture" ).map( c => c.result );
    const nameOf = texture => texture.label ?? texture.handle?.label ?? "gl#" + created.indexOf( texture.handle );
    const named = {};
    mat._samplers.forEach( ( name, i ) => {
        const texture = textures.get( mat._units[i] );
        named[name] = texture === undefined || texture === null ? null : nameOf( texture );
    } );
    world.draws.push( { label, uniforms: Object.fromEntries( Object.keys( values ).sort().map( key => [ key, values[key] ] ) ), textures: named } );
}


export function transformed( offset )
{
    const m = GeoMath.setIdentity( GeoMath.createMatrix() );
    m[0] = 2; m[5] = 0.5; m[10] = 1.5;
    m[12] = 3875000 + offset; m[13] = 332000 - offset; m[14] = 5012000 + 0.5 * offset;
    return m;
}


function mirrored( offset )
{
    const m = transformed( offset );
    m[0] = -m[0];
    return m;
}


function primitive( pbr, transform, rid )
{
    return { transform, properties: pbr, rid };
}


export function renderable( pbr, world_matrix, fields = {} )
{
    return { world_matrix, material: pbr, rid: undefined, mirrored: false, light_receive_mask: undefined, ...fields };
}


export const XFORM = { offset: [ 0.25, -0.5 ], rotation: 30, scale: [ 2, 0.5 ] };


/** depth の場面の描画ごとの変換 (Renderable の world_matrix・プリミティブの transform) */
export const DEPTH_TRANSFORMS = { plain: transformed( 0 ), skinned: transformed( 1 ), instanced: transformed( 2 ), entity: transformed( 3 ) };


/** 場面ごとの描画手順。名前は記録のキー */
const SCENES = {

    // エンティティの経路で、PbrMaterial の違う 2 つを続けて描く
    base( world ) {
        const mat = material( world, {} );
        const a = new PbrMaterial( { base_color: [ 0.8, 0.4, 0.2, 1 ], metallic: 0.3, roughness: 0.6, emissive: [ 0.1, 0.2, 0.3 ], emissive_strength: 2 } );
        const b = new PbrMaterial( { base_color: [ 0.1, 0.9, 0.5, 0.5 ], alpha_mode: "BLEND", ior: 1.8 } );
        mat.bindProgram();
        setParameters( world, mat, primitive( a, transformed( 0 ) ) );
        snap( world, "a", mat );
        setParameters( world, mat, primitive( b, mirrored( 7 ) ) );
        snap( world, "b", mat );
    },

    // Renderable の経路で、同じリストの中の送り直しの省略とマテリアルの切り替えを通す
    textured( world ) {
        const options = { has_texture: true, has_normal_map: true, has_metallic_roughness_map: true, has_emissive_map: true,
                          has_occlusion_map: true, has_texcoord_1: true, has_tangent: true, has_vertex_color: true };
        const mat = material( world, options );
        const pbr = tag => new PbrMaterial( {
            base_color_texture: textureRef( tag + ":base", 1, XFORM ),
            metallic_roughness_texture: textureRef( tag + ":mr" ),
            normal_texture: { ...textureRef( tag + ":normal", 0, { rotation: 90 } ), scale: 0.7 },
            emissive_texture: textureRef( tag + ":emissive", 1 ),
            occlusion_texture: { ...textureRef( tag + ":occlusion", 1, { offset: [ 0.5, 0.5 ] } ), strength: 0.4 },
            emissive: [ 1, 1, 1 ],
        } );
        const a = pbr( "a" ), b = pbr( "b" );
        mat.bindProgram();
        bindDraw( world, mat, renderable( a, transformed( 1 ) ) );
        snap( world, "a1", mat );
        bindDraw( world, mat, renderable( a, mirrored( 2 ), { mirrored: true } ) );
        snap( world, "a2", mat );
        bindDraw( world, mat, renderable( b, transformed( 3 ) ) );
        snap( world, "b", mat );
        bindDraw( world, mat, renderable( a, transformed( 4 ) ) );
        snap( world, "a3", mat );
    },

    skin( world ) {
        const mat = material( world, { has_skin: true } );
        const skin = { gpu_texture: { handle: labeled( "joints" ) } };
        mat.bindProgram();
        bindDraw( world, mat, renderable( new PbrMaterial(), transformed( 0 ), { skin } ) );
        snap( world, "skin", mat );
        bindDraw( world, mat, renderable( new PbrMaterial(), transformed( 1 ), { skin: { gpu_texture: { handle: labeled( "joints2" ) } } } ) );
        snap( world, "skin2", mat );
    },

    morph( world ) {
        const mat = material( world, { morph_targets: 3, morph_normals: true } );
        const morph1 = { gpu_texture: { handle: labeled( "morph1" ) }, width: 64, rows_per_target: 3 };
        const morph2 = { gpu_texture: { handle: labeled( "morph2" ) }, width: 128, rows_per_target: 5 };
        const pbr = new PbrMaterial();
        mat.bindProgram();
        bindDraw( world, mat, renderable( pbr, transformed( 0 ), { morph: morph1, morph_weights: new Float32Array( [ 0.25, 0, 0.75 ] ) } ) );
        snap( world, "m1", mat );
        bindDraw( world, mat, renderable( pbr, transformed( 1 ), { morph: morph1, morph_weights: new Float32Array( [ 1, 0.5, 0 ] ) } ) );
        snap( world, "m1b", mat );
        bindDraw( world, mat, renderable( pbr, transformed( 2 ), { morph: morph2, morph_weights: new Float32Array( [ 0, 0, 0.125 ] ) } ) );
        snap( world, "m2", mat );
    },

    // 8 個のターゲット (上限) は vec4 2 つを使い切る
    morph8( world ) {
        const mat = material( world, { morph_targets: 8, morph_tangents: true } );
        mat.bindProgram();
        bindDraw( world, mat, renderable( new PbrMaterial(), transformed( 0 ), {
            morph: { gpu_texture: { handle: labeled( "morph8" ) }, width: 32, rows_per_target: 2 },
            morph_weights: new Float32Array( [ 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8 ] ) } ) );
        snap( world, "m8", mat );
    },

    instancing( world ) {
        const mat = material( world, { has_instancing: true } );
        const pre = transformed( 9 );
        mat.bindProgram();
        bindDraw( world, mat, renderable( new PbrMaterial(), transformed( 0 ), { instance_pre: pre } ) );
        snap( world, "pre", mat );
        bindDraw( world, mat, renderable( new PbrMaterial(), transformed( 1 ), { instance_pre: undefined } ) );
        snap( world, "identity", mat );
    },

    transmission( world ) {
        const options = { has_transmission: true, has_transmission_map: true, has_volume: true, has_volume_map: true, has_dispersion: true };
        const mat = material( world, options );
        const glass = new PbrMaterial( {
            transmission: 0.9, transmission_texture: textureRef( "transmission", 0, XFORM ), ior: 1.5, dispersion: 0.3,
            volume: { thickness: 0.2, thickness_texture: textureRef( "thickness" ), attenuation_color: [ 0.9, 0.5, 0.1 ], attenuation_distance: 3 },
        } );
        const infinite = new PbrMaterial( { transmission: 0.5, volume: { thickness: 0.1 } } );
        mat.bindProgram();
        setParameters( world, mat, primitive( glass, transformed( 0 ) ) );
        snap( world, "glass", mat );
        setParameters( world, mat, primitive( infinite, transformed( 1 ) ) );
        snap( world, "infinite", mat );
    },

    layers( world ) {
        const options = {
            has_clearcoat: true, has_clearcoat_map: true, has_clearcoat_roughness_map: true, has_clearcoat_normal_map: true,
            has_sheen: true, has_sheen_color_map: true, has_sheen_roughness_map: true,
            has_iridescence: true, has_iridescence_map: true, has_iridescence_thickness_map: true,
            has_anisotropy: true, has_anisotropy_map: true, has_tangent: true,
            has_specular_map: true, has_specular_color_map: true,
            has_diffuse_roughness: true, has_diffuse_roughness_map: true,
        };
        const mat = material( world, options );
        const pbr = new PbrMaterial( {
            clearcoat: { factor: 0.7, roughness: 0.2, texture: textureRef( "cc" ), roughness_texture: textureRef( "ccr", 0, XFORM ),
                         normal_texture: { ...textureRef( "ccn", 0, { rotation: 45 } ), scale: 0.3 } },
            sheen: { color: [ 0.2, 0.3, 0.4 ], roughness: 0.6, color_texture: textureRef( "sheen" ), roughness_texture: textureRef( "sheenr" ) },
            iridescence: { factor: 0.8, ior: 1.4, thickness_minimum: 120, thickness_maximum: 380,
                           texture: textureRef( "irid" ), thickness_texture: textureRef( "iridt", 0, XFORM ) },
            anisotropy: { strength: 0.6, rotation: 33, texture: textureRef( "aniso" ) },
            specular: 0.7, specular_color: [ 0.9, 0.8, 0.7 ],
            specular_texture: textureRef( "spec" ), specular_color_texture: textureRef( "specc", 0, XFORM ),
            diffuse_roughness: 0.4, diffuse_roughness_texture: textureRef( "dr" ),
        } );
        mat.bindProgram();
        setParameters( world, mat, primitive( pbr, transformed( 0 ) ) );
        snap( world, "layers", mat );
    },

    punctual( world ) {
        const mat = material( world, { has_punctual: true } );
        mat.bindProgram();
        bindDraw( world, mat, renderable( new PbrMaterial(), transformed( 0 ), { light_receive_mask: 5 } ) );
        snap( world, "mask5", mat );
        bindDraw( world, mat, renderable( new PbrMaterial(), transformed( 1 ), { light_receive_mask: undefined } ) );
        snap( world, "all", mat );
        setParameters( world, mat, primitive( new PbrMaterial(), transformed( 2 ) ) );
        snap( world, "entity", mat );
    },

    unlit( world ) {
        const mat = material( world, { is_unlit: true, has_texture: true } );
        mat.bindProgram();
        setParameters( world, mat, primitive( new PbrMaterial( { unlit: true, base_color: [ 0.3, 0.6, 0.9, 1 ],
                                                                      base_color_texture: textureRef( "base" ) } ), transformed( 0 ) ) );
        snap( world, "unlit", mat );
    },

    mask( world ) {
        const mat = material( world, { alpha_mode: "MASK", has_texture: true } );
        mat.bindProgram();
        setParameters( world, mat, primitive( new PbrMaterial( { alpha_mode: "MASK", alpha_cutoff: 0.3,
                                                                      base_color_texture: textureRef( "base" ) } ), transformed( 0 ) ) );
        snap( world, "mask", mat );
    },

    translucent( world ) {
        const mat = material( world, { alpha_mode: "BLEND" } );
        world.stage.translucent_alpha = 0.4;
        world.stage.translucent_mode = true;
        mat.bindProgram();
        bindDraw( world, mat, renderable( new PbrMaterial( { alpha_mode: "BLEND", base_color: [ 1, 1, 1, 0.5 ] } ), transformed( 0 ) ) );
        snap( world, "blend", mat );
    },

    // 表示色のバッファへ描くステージ。同じリストの 2 個目以降は露出の逆数を送り直さない
    ldr( world ) {
        const mat = material( world, {} );
        mat.bindProgram();
        bindDraw( world, mat, renderable( new PbrMaterial(), transformed( 0 ) ) );
        snap( world, "first", mat );
        bindDraw( world, mat, renderable( new PbrMaterial(), transformed( 1 ) ) );
        snap( world, "second", mat );
    },

    shadow_stub( world ) {
        const mat = material( world, { shadow_stub: true } );
        mat.bindProgram();
        setParameters( world, mat, primitive( new PbrMaterial(), transformed( 0 ) ) );
        snap( world, "stub", mat );
    },

    physical( world ) {
        const mat = material( world, { atmosphere_lighting_mode: AtmosphereLightingMode.PHYSICAL } );
        mat.bindProgram();
        setParameters( world, mat, primitive( new PbrMaterial(), transformed( 0 ) ) );
        snap( world, "physical", mat );
    },

    // 頂点フックが LOD の入力とワールドの位置を読む variant
    hook( world ) {
        const hook = new MaterialHook( { vertex_glsl: "void materialVertexWorld( inout VertexInputs v ) { v.position.z += v.lod_blend + v.screen_error; }" } );
        const mat = material( world, { hook } );
        mat.bindProgram();
        bindDraw( world, mat, renderable( new PbrMaterial(), transformed( 0 ), {
            hook, screen_error: 3.5, lod_blend: 0.25, lod_level: 2, lod_fade: -0.5 } ) );
        snap( world, "lod", mat );
        bindDraw( world, mat, renderable( new PbrMaterial(), transformed( 1 ), { hook, screen_error: NaN } ) );
        snap( world, "nan", mat );
    },

    rid( world ) {
        world.stage.target = "RID";
        const mat = material( world, { rid_material: true } );
        mat.bindProgram();
        setParameters( world, mat, primitive( new PbrMaterial(), transformed( 0 ), 0x1234 ) );
        snap( world, "entity", mat );
        bindDraw( world, mat, renderable( new PbrMaterial(), transformed( 1 ), { rid: 0x0abc } ) );
        snap( world, "renderable", mat );
        const skinned = material( world, { rid_material: true, has_skin: true, has_instancing: true } );
        skinned.bindProgram();
        bindDraw( world, skinned, renderable( new PbrMaterial(), transformed( 2 ), {
            rid: 0x0def, skin: { gpu_texture: { handle: labeled( "joints" ) } }, instance_pre: transformed( 3 ) } ) );
        snap( world, "skinned", skinned );
    },

    // 木の Renderable は bindDraw、ModelEntity のプリミティブは setParameters で深度の variant へ送る
    depth( world ) {
        const cutout = new PbrMaterial( { alpha_mode: "MASK", alpha_cutoff: 0.6, base_color: [ 1, 1, 1, 0.7 ],
                                          base_color_texture: textureRef( "cutout", 1, XFORM ) } );
        const plain = material( world, { depth_only: true } );
        plain.bindProgram();
        bindDraw( world, plain, renderable( new PbrMaterial(), DEPTH_TRANSFORMS.plain ) );
        snap( world, "plain", plain );
        const skinned = material( world, { depth_only: true, has_skin: true, alpha_mode: "MASK", has_texture: true, has_texcoord_1: true } );
        skinned.bindProgram();
        bindDraw( world, skinned, renderable( cutout, DEPTH_TRANSFORMS.skinned, { skin: { gpu_texture: { handle: labeled( "joints" ) } } } ) );
        snap( world, "skinned", skinned );
        const instanced = material( world, { depth_only: true, has_instancing: true } );
        instanced.bindProgram();
        bindDraw( world, instanced, renderable( new PbrMaterial(), DEPTH_TRANSFORMS.instanced, { instance_pre: transformed( 4 ) } ) );
        snap( world, "instanced", instanced );
        const entity = material( world, { depth_only: true, alpha_mode: "MASK", has_texture: true } );
        entity.bindProgram();
        setParameters( world, entity, primitive( cutout, DEPTH_TRANSFORMS.entity ) );
        snap( world, "entity", entity );
    },

};


/** 場面の環境。リソース表の登録は Viewer・Scene がするものと同じ名前 */
const WORLDS = {
    base:         { shadow: true, frame: [ [ "shadow_map", "2d_array" ], [ "atmo_transmittance", "2d" ] ] },
    textured:     { shadow: true },
    skin:         {},
    morph:        {},
    morph8:       {},
    instancing:   {},
    transmission: { snapshot: true, frame: [ [ "scene_snapshot", "2d" ] ] },
    layers:       { shadow: true },
    punctual:     { grid: true, frame: [ [ "punctual_cells", "3d" ], [ "punctual_list", "2d" ] ] },
    unlit:        {},
    mask:         {},
    translucent:  {},
    ldr:          { ldr_output: true },
    shadow_stub:  { shadow: true },
    physical:     { frame: [ [ "env_cubemap", "2d" ], [ "atmo_sky_view", "2d" ], [ "atmo_moon_sky_view", "2d" ], [ "atmo_aerial", "2d" ] ] },
    hook:         {},
    rid:          {},
    depth:        {},
};


/**
 * 全場面を描いて、描画の時点の uniform とテクスチャを返す
 *
 * @returns 場面名から描画の記録の並び
 */
export function recordModelMaterialDraws()
{
    const out = {};
    for ( const [ name, run ] of Object.entries( SCENES ) ) {
        const world = createWorld( WORLDS[name] );
        run( world );
        out[name] = world.draws;
    }
    return out;
}
