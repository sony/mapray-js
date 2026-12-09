// フレームのテクスチャ (FrameTextures) が、受光するマテリアルのフレームのグループをバインドの名前ごとの 1 つの定義で埋めることを固定する。
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createDeviceStub, createGLEnvStub } from "./mocks/glenv-stub.js";
import FrameTextures from "../dist/es/FrameTextures";
import ReceiverLighting from "../dist/es/ReceiverLighting";
import WaterPipeline from "../dist/es/WaterPipeline";
import PointCloudPipeline from "../dist/es/PointCloudPipeline";
import PointCloudComputePipeline from "../dist/es/PointCloudComputePipeline";
import RastermapTilesPolygonPipeline from "../dist/es/RastermapTilesPolygonPipeline";
import ModelPipeline from "../dist/es/ModelPipeline";
import ModelMaterial from "../dist/es/ModelMaterial";
import { PUNCTUAL_LIGHTS_FORMAT } from "../dist/es/PunctualGrid";
import { AtmosphereLightingMode } from "../dist/es/AtmosphereLighting";
import { BindGroupLayout, GpuBuffer, TextureFormat } from "../dist/es/gpu/index";


const LUTS = [ "u_aerial_perspective_lut", "u_transmittance_lut", "u_multi_scattering_lut" ];


/** 受光するマテリアルのフレームのレイアウト */
function receiverLayouts()
{
    const gltf = new ModelMaterial( createGLEnvStub( createGLStub() ),
                                    { atmosphere_lighting_mode: AtmosphereLightingMode.PHYSICAL, has_normal: true, has_punctual: true } );
    return {
        "ReceiverLighting.SHADOW_FRAME_BINDINGS":       ReceiverLighting.SHADOW_FRAME_BINDINGS,
        "ReceiverLighting.PUNCTUAL_FRAME_BINDINGS":     ReceiverLighting.PUNCTUAL_FRAME_BINDINGS,
        "WaterPipeline.FRAME_BINDINGS":                 WaterPipeline.FRAME_BINDINGS,
        "WaterPipeline.RID_IMAGE_BINDINGS":             WaterPipeline.RID_IMAGE_BINDINGS,
        "PointCloudPipeline.IMAGE_BINDINGS":            PointCloudPipeline.IMAGE_BINDINGS,
        "PointCloudComputePipeline.IMAGE_BINDINGS":     PointCloudComputePipeline.IMAGE_BINDINGS,
        "RastermapTilesPolygonPipeline.LUT_BINDINGS":   RastermapTilesPolygonPipeline.LUT_BINDINGS,
        "ModelPipeline (ATMOSPHERE_PHYSICAL) group 2":  ModelPipeline.bindGroupLayouts( gltf.options )[ModelPipeline.FRAME_GROUP],
    };
}


/** バインドの名前ごとの定義 (テクスチャの種類・対のサンプラの種類・フォールバック)。可視性と番号は呼ぶ側ごとに違う */
function definitionOf( layout, entry )
{
    const sampler = layout.pairedSampler( entry );
    return { kind: entry.kind, texture: entry.texture, sampler: sampler?.sampler ?? null, fallback: entry.fallback, format: entry.format };
}


test( "a frame without atmosphere LUTs binds the declared fallback for every receiver", () => {
    const device = createDeviceStub( createGLStub().gl );
    const fill = jest.spyOn( device, "fillBindGroupResources" );
    const frame = new FrameTextures();
    // 点光源のバリアントは格子が有効なときだけ使い、そのときライトの値は必ず登録されている
    frame.setBuffer( "punctual_lights", device.createBuffer( PUNCTUAL_LIGHTS_FORMAT.byte_size, GpuBuffer.Usage.UNIFORM ) );

    const definitions = new Map();
    for ( const [ label, layout ] of Object.entries( receiverLayouts() ) ) {
        expect( [ label, FrameTextures.isFrameLayout( layout ) ] ).toEqual( [ label, true ] );
        fill.mockClear();
        frame.groupFor( device, layout );
        expect( fill ).toHaveBeenCalledTimes( 1 );
        const resources = fill.mock.calls[0][1];

        const luts = layout.entries.filter( entry => LUTS.includes( entry.name ) );
        expect( [ label, luts.length > 0 ] ).toEqual( [ label, true ] );
        for ( const entry of luts ) {
            expect( [ label, entry.name, entry.fallback ] ).toEqual( [ label, entry.name, BindGroupLayout.Fallback.BLACK ] );
            expect( resources[entry.name] ).toBe( device.fallbackTexture( BindGroupLayout.Fallback.BLACK, entry.texture ) );
        }

        for ( const entry of layout.entries ) {
            if ( entry.kind === BindGroupLayout.Kind.SAMPLER ) continue;
            const known = definitions.get( entry.name );
            if ( known === undefined ) {
                definitions.set( entry.name, { label, definition: definitionOf( layout, entry ) } );
            }
            else {
                expect( [ label, entry.name, definitionOf( layout, entry ) ] ).toEqual( [ label, entry.name, known.definition ] );
            }
        }
    }
    // 地表・B3D・3D Tiles のグループは 3 枚とも持つ
    for ( const name of LUTS ) expect( ReceiverLighting.SHADOW_FRAME_BINDINGS.get( name ) ).toBeDefined();
} );


test( "registering the same texture again keeps the version and the frame group", () => {
    const device = createDeviceStub( createGLStub().gl );
    const frame = new FrameTextures();
    const transmittance = device.createTexture( { width: 1, height: 1, format: TextureFormat.Format.RGBA16F } );
    const lights = device.createBuffer( PUNCTUAL_LIGHTS_FORMAT.byte_size, GpuBuffer.Usage.UNIFORM );
    frame.set( "atmo_transmittance", transmittance );
    frame.setBuffer( "punctual_lights", lights );
    const layout = PointCloudPipeline.IMAGE_BINDINGS;
    const group = frame.groupFor( device, layout );
    const version = frame.version;

    frame.set( "atmo_transmittance", transmittance );
    frame.setBuffer( "punctual_lights", lights );
    frame.delete( "atmo_aerial" );
    frame.setBuffer( "no_such_buffer", null );

    expect( frame.version ).toBe( version );
    expect( frame.groupFor( device, layout ) ).toBe( group );

    frame.set( "atmo_transmittance", device.createTexture( { width: 1, height: 1, format: TextureFormat.Format.RGBA16F } ) );
    expect( frame.version ).toBe( version + 1 );
    expect( frame.groupFor( device, layout ) ).not.toBe( group );
} );


test( "bindImmediate gives every texture of a frame layout a material unit and binds the registered texture or the declared fallback", () => {
    const device = createDeviceStub( createGLStub().gl );
    const frame = new FrameTextures();
    const transmittance = { name: "transmittance" };
    frame.set( "atmo_transmittance", transmittance );
    const integers = {}, bound = {};
    const material = {
        setInteger: ( name, value ) => { integers[name] = value; },
        bindGpuTexture: ( unit, texture ) => { bound[unit] = texture; },
    };
    const units = { u_aerial_perspective_lut: 3, u_transmittance_lut: 4, u_multi_scattering_lut: 5 };

    frame.bindImmediate( device, material, PointCloudPipeline.IMAGE_BINDINGS, new Map( Object.entries( units ) ) );

    // 型の違うサンプラが同じユニットを指すと描画が止まるので、登録の無い名前もユニットを割り当てる
    expect( integers ).toEqual( units );
    expect( bound[4] ).toBe( transmittance );
    expect( bound[3] ).toBe( device.fallbackTexture( BindGroupLayout.Fallback.BLACK, PointCloudPipeline.IMAGE_BINDINGS.get( "u_aerial_perspective_lut" ).texture ) );
    expect( bound[5] ).toBe( device.fallbackTexture( BindGroupLayout.Fallback.BLACK, PointCloudPipeline.IMAGE_BINDINGS.get( "u_multi_scattering_lut" ).texture ) );
} );
