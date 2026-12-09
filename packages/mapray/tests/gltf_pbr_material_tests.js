import Material from "../dist/es/gltf/Material";
import TextureInfo from "../dist/es/gltf/TextureInfo";
import GltfSampler from "../dist/es/gltf/Sampler";
import GltfContext from "../dist/es/gltf/Context";
import ModelContainer, { createPbrMaterialFromGltf } from "../dist/es/ModelContainer";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";
import ModelMaterial from "../dist/es/ModelMaterial";
import { fakeTexture } from "./helpers/texture";


/** ログを見ないテストの、ログの出力先 */
const NO_LOG = () => {};


// --- ヘルパー ---------------------------------------------------------

/**
 * gltf.Material / gltf.TextureInfo 構築用の最小 Context モック。
 * gjson の materials / textures / samplers を参照し、addTextureInfo で
 * 登録されたインスタンスを texture_infos に記録する。
 * extractUsedExtensions は実 Context と同じく extensionsUsed でフィルタする。
 */
function createContextMock( gjson, used_extensions = [] )
{
    const used = new Set( used_extensions );
    const texture_infos = [];
    const reports = [];
    return {
        gjson,
        texture_infos,
        reports,
        log( code, message, options ) { reports.push( { code, feature: options?.feature, url: options?.url } ); },
        addTextureInfo( info ) { texture_infos.push( info ); },
        findImage( index ) { return { index }; },
        findSampler( index ) { return new GltfSampler( this, index ); },
        extractUsedExtensions( extensions ) {
            const dict = {};
            for ( const key in extensions ) {
                if ( used.has( key ) ) dict[key] = extensions[key];
            }
            return dict;
        },
    };
}


/** jmaterial 1 つを持つ ctx を作り gltf.Material を構築 */
function loadMaterial( jmaterial, used_extensions = [], jsampler = {} )
{
    const gjson = {
        materials: [jmaterial],
        textures: [ { sampler: 0, source: 0 }, { sampler: 0, source: 1 } ],
        samplers: [ jsampler ],
    };
    const ctx = createContextMock( gjson, used_extensions );
    return { material: new Material( ctx, 0 ), ctx };
}


// --- 基本 PBR パラメータ ----------------------------------------------

test( "empty material resolves to glTF metallic-roughness defaults", () => {
    const { material } = loadMaterial( {} );
    const pbr = material.pbrMetallicRoughness;

    expect( pbr.baseColorFactor ).toEqual( [1.0, 1.0, 1.0, 1.0] );
    expect( pbr.baseColorTexture ).toBeNull();
    expect( pbr.metallicFactor ).toBe( 1.0 );
    expect( pbr.roughnessFactor ).toBe( 1.0 );
    expect( pbr.metallicRoughnessTexture ).toBeNull();

    expect( material.doubleSided ).toBe( false );
    expect( material.alphaMode ).toBe( "OPAQUE" );
    expect( material.alphaCutoff ).toBe( 0.5 );
    expect( material.emissiveFactor ).toEqual( [0.0, 0.0, 0.0] );
    expect( material.emissiveTexture ).toBeNull();
    expect( material.normalTexture ).toBeNull();
    expect( material.occlusionTexture ).toBeNull();
} );


test( "extension defaults when no extensions are present", () => {
    const { material } = loadMaterial( {} );

    expect( material.emissiveStrength ).toBe( 1.0 );
    expect( material.ior ).toBe( 1.5 );
    expect( material.specularFactor ).toBe( 1.0 );
    expect( material.specularColorFactor ).toEqual( [1.0, 1.0, 1.0] );
    expect( material.clearcoatFactor ).toBe( 0.0 );
    expect( material.clearcoatRoughnessFactor ).toBe( 0.0 );
    expect( material.clearcoatTexture ).toBeNull();
    expect( material.sheenColorFactor ).toEqual( [0.0, 0.0, 0.0] );
    expect( material.sheenRoughnessFactor ).toBe( 0.0 );
    expect( material.iridescenceFactor ).toBe( 0.0 );
    expect( material.iridescenceIor ).toBe( 1.3 );
    expect( material.iridescenceThicknessMinimum ).toBe( 100.0 );
    expect( material.iridescenceThicknessMaximum ).toBe( 400.0 );
} );


test( "pbrMetallicRoughness factors and textures are parsed", () => {
    const base_color = [0.8, 0.15, 0.1, 1.0];
    const { material, ctx } = loadMaterial( {
        pbrMetallicRoughness: {
            baseColorFactor: base_color,
            metallicFactor: 0.25,
            roughnessFactor: 0.75,
            baseColorTexture: { index: 0 },
            metallicRoughnessTexture: { index: 1, texCoord: 1 },
        },
    } );
    const pbr = material.pbrMetallicRoughness;

    expect( pbr.baseColorFactor ).toEqual( base_color );
    expect( pbr.baseColorFactor ).not.toBe( base_color );  // 複製される
    expect( pbr.metallicFactor ).toBe( 0.25 );
    expect( pbr.roughnessFactor ).toBe( 0.75 );
    expect( pbr.baseColorTexture.texCoord ).toBe( 0 );
    expect( pbr.metallicRoughnessTexture.texCoord ).toBe( 1 );
    expect( ctx.texture_infos ).toHaveLength( 2 );
} );


test( "generic parameters (doubleSided / alpha / emissive / normal / occlusion)", () => {
    const { material } = loadMaterial( {
        doubleSided: true,
        alphaMode: "MASK",
        alphaCutoff: 0.75,
        emissiveFactor: [0.0, 0.3, 1.0],
        emissiveTexture: { index: 0 },
        normalTexture: { index: 0, scale: 2.0 },
        occlusionTexture: { index: 1, strength: 0.5 },
    } );

    expect( material.doubleSided ).toBe( true );
    expect( material.alphaMode ).toBe( "MASK" );
    expect( material.alphaCutoff ).toBe( 0.75 );
    expect( material.emissiveFactor ).toEqual( [0.0, 0.3, 1.0] );
    expect( material.emissiveTexture ).not.toBeNull();
    expect( material.normalTexture.scale ).toBe( 2.0 );
    expect( material.occlusionTexture.strength ).toBe( 0.5 );
} );


// --- KHR_materials_* 拡張 --------------------------------------------

test.each( [ "blend", "MASKED" ] )( "an alphaMode %p outside the spec reaches PbrMaterial as OPAQUE and is logged as invalid_value", value => {
    const { material, ctx } = loadMaterial( { alphaMode: value } );
    expect( ctx.reports ).toEqual( [ { code: "invalid_value", feature: "alphaMode", url: "#/materials/0" } ] );
    expect( createPbrMaterialFromGltf( { context: {} }, new Map(), material, NO_LOG ).alpha_mode ).toBe( "OPAQUE" );
} );


test( "KHR_materials_emissive_strength", () => {
    const { material } = loadMaterial( {
        extensions: { KHR_materials_emissive_strength: { emissiveStrength: 4.0 } },
    } );
    expect( material.emissiveStrength ).toBe( 4.0 );
} );


test( "KHR_materials_ior", () => {
    const { material } = loadMaterial( {
        extensions: { KHR_materials_ior: { ior: 1.33 } },
    } );
    expect( material.ior ).toBe( 1.33 );
} );


test( "KHR_materials_dispersion parses the value and reaches PbrMaterial", () => {
    expect( loadMaterial( {} ).material.dispersion ).toBe( 0 );
    const { material } = loadMaterial( { extensions: { KHR_materials_dispersion: { dispersion: 0.4 } } }, [ "KHR_materials_dispersion" ] );
    expect( material.dispersion ).toBe( 0.4 );
    expect( createPbrMaterialFromGltf( { context: {} }, new Map(), material, NO_LOG ).dispersion ).toBe( 0.4 );
    expect( loadMaterial( { extensions: { KHR_materials_dispersion: { dispersion: "x" } } }, [ "KHR_materials_dispersion" ] ).material.dispersion ).toBe( 0 );
    expect( ModelContainer.getSupportedExtensions_glTF() ).toEqual( expect.arrayContaining( [ "KHR_materials_dispersion", "KHR_materials_volume", "KHR_materials_transmission" ] ) );
} );


test( "KHR_materials_volume parses thickness, attenuation and texture and reaches PbrMaterial only with a thickness", () => {
    const plain = loadMaterial( {} ).material;
    expect( plain.thicknessFactor ).toBe( 0.0 );
    expect( plain.attenuationDistance ).toBe( Infinity );
    expect( plain.attenuationColor ).toEqual( [ 1, 1, 1 ] );
    const { material } = loadMaterial( {
        extensions: { KHR_materials_volume: { thicknessFactor: 2.27, thicknessTexture: { index: 0, texCoord: 1 }, attenuationDistance: 0.155, attenuationColor: [ 0.921, 0.64, 0.064 ] } },
    }, [ "KHR_materials_volume" ] );
    expect( material.thicknessFactor ).toBe( 2.27 );
    expect( material.attenuationDistance ).toBe( 0.155 );
    const texture_map = new Map();
    material.thicknessTexture.texture.source.image = {};
    texture_map.set( material.thicknessTexture.texture, { linear: fakeTexture( { name: "th" } ), srgb: fakeTexture( { name: "th-srgb" } ) } );
    const pbr = createPbrMaterialFromGltf( { context: {} }, texture_map, material, NO_LOG );
    expect( pbr.volume.thickness ).toBe( 2.27 );
    expect( pbr.volume.attenuation_distance ).toBe( 0.155 );
    expect( Array.from( pbr.volume.attenuation_color ).map( v => Math.round( v * 1000 ) / 1000 ) ).toEqual( [ 0.921, 0.64, 0.064 ] );
    expect( pbr.volume.thickness_texture ).toEqual( { texture: { name: "th" }, tex_coord: 1 } );
    expect( createPbrMaterialFromGltf( { context: {} }, new Map(), plain, NO_LOG ).volume ).toBeUndefined();

    // 仕様外の値は既定のままにして warning を出す
    const odd = loadMaterial( { extensions: { KHR_materials_volume: { thicknessFactor: 1, attenuationDistance: 0, attenuationColor: [ 1, 2 ] } } }, [ "KHR_materials_volume" ] );
    expect( odd.material.attenuationDistance ).toBe( Infinity );
    expect( odd.material.attenuationColor ).toEqual( [ 1, 1, 1 ] );
    expect( odd.ctx.reports ).toEqual( [
        { code: "invalid_value", feature: "KHR_materials_volume attenuationDistance", url: "#/materials/0" },
        { code: "invalid_value", feature: "KHR_materials_volume attenuationColor", url: "#/materials/0" },
    ] );
    const bad = loadMaterial( { extensions: { KHR_materials_volume: { attenuationDistance: -1, attenuationColor: [ "a", 1, 2 ] } } }, [ "KHR_materials_volume" ] );
    expect( bad.material.attenuationDistance ).toBe( Infinity );
    expect( bad.material.attenuationColor ).toEqual( [ 1, 1, 1 ] );
    expect( bad.ctx.reports.map( r => r.feature ) ).toEqual( [ "KHR_materials_volume attenuationDistance", "KHR_materials_volume attenuationColor" ] );
} );


test( "KHR_materials_transmission parses the factor and texture and reaches PbrMaterial as a linear texture", () => {
    const plain = loadMaterial( {} ).material;
    expect( plain.transmissionFactor ).toBe( 0.0 );
    expect( plain.transmissionTexture ).toBeNull();
    const { material } = loadMaterial( {
        extensions: { KHR_materials_transmission: { transmissionFactor: 0.75, transmissionTexture: { index: 0, texCoord: 1 } } },
    }, [ "KHR_materials_transmission" ] );
    expect( material.transmissionFactor ).toBe( 0.75 );
    const texture_map = new Map();
    material.transmissionTexture.texture.source.image = {};
    texture_map.set( material.transmissionTexture.texture, { linear: fakeTexture( { name: "tr" } ), srgb: fakeTexture( { name: "tr-srgb" } ) } );
    const pbr = createPbrMaterialFromGltf( { context: {} }, texture_map, material, NO_LOG );
    expect( pbr.transmission ).toBe( 0.75 );
    expect( pbr.transmission_texture ).toEqual( { texture: { name: "tr" }, tex_coord: 1 } );
    expect( createPbrMaterialFromGltf( { context: {} }, new Map(), plain, NO_LOG ).transmission ).toBe( 0 );
} );


test( "KHR_materials_anisotropy parses strength, rotation and texture, defaulting to disabled", () => {
    const plain = loadMaterial( {} ).material;
    expect( plain.anisotropyStrength ).toBe( 0.0 );
    expect( plain.anisotropyRotation ).toBe( 0.0 );
    expect( plain.anisotropyTexture ).toBeNull();
    const { material } = loadMaterial( {
        extensions: { KHR_materials_anisotropy: { anisotropyStrength: 0.5, anisotropyRotation: 1.25, anisotropyTexture: { index: 1 } } },
    }, [ "KHR_materials_anisotropy" ] );
    expect( material.anisotropyStrength ).toBe( 0.5 );
    expect( material.anisotropyRotation ).toBe( 1.25 );
    expect( material.anisotropyTexture ).not.toBeNull();
} );


test( "KHR_materials_diffuse_roughness parses the factor and texture, defaulting to 0 (Lambert)", () => {
    expect( loadMaterial( {} ).material.diffuseRoughnessFactor ).toBe( 0.0 );
    expect( loadMaterial( {} ).material.diffuseRoughnessTexture ).toBeNull();
    const { material } = loadMaterial( {
        extensions: { KHR_materials_diffuse_roughness: { diffuseRoughnessFactor: 0.7, diffuseRoughnessTexture: { index: 0, texCoord: 1 } } },
    }, [ "KHR_materials_diffuse_roughness" ] );
    expect( material.diffuseRoughnessFactor ).toBe( 0.7 );
    expect( material.diffuseRoughnessTexture ).not.toBeNull();
    expect( material.diffuseRoughnessTexture.texCoord ).toBe( 1 );
} );


test( "KHR_materials_specular parses factor and color", () => {
    const { material } = loadMaterial( {
        extensions: {
            KHR_materials_specular: {
                specularFactor: 0.4,
                specularColorFactor: [1.0, 0.5, 0.25],
            },
        },
    } );
    expect( material.specularFactor ).toBe( 0.4 );
    expect( material.specularColorFactor ).toEqual( [1.0, 0.5, 0.25] );
} );


test( "KHR_materials_specular parses both textures with their TEXCOORD set", () => {
    const { material, ctx } = loadMaterial( {
        extensions: {
            KHR_materials_specular: {
                specularTexture:      { index: 0, texCoord: 1 },
                specularColorTexture: { index: 1 },
            },
        },
    } );
    expect( material.specularTexture.texCoord ).toBe( 1 );
    expect( material.specularColorTexture.texCoord ).toBe( 0 );
    expect( ctx.texture_infos ).toEqual( [ material.specularTexture, material.specularColorTexture ] );

    const { material: plain } = loadMaterial( { extensions: { KHR_materials_specular: { specularFactor: 0.5 } } } );
    expect( plain.specularTexture ).toBeNull();
    expect( plain.specularColorTexture ).toBeNull();
} );


test( "KHR_materials_anisotropy reaches PbrMaterial through createPbrMaterialFromGltf only when the strength is positive", () => {
    const { material } = loadMaterial( {
        extensions: { KHR_materials_anisotropy: { anisotropyStrength: 0.5, anisotropyRotation: 1.25, anisotropyTexture: { index: 0, texCoord: 1 } } },
    }, [ "KHR_materials_anisotropy" ] );
    const texture_map = new Map();
    material.anisotropyTexture.texture.source.image = {};
    texture_map.set( material.anisotropyTexture.texture, { linear: fakeTexture( { name: "an" } ), srgb: fakeTexture( { name: "an-srgb" } ) } );
    const pbr = createPbrMaterialFromGltf( { context: {} }, texture_map, material, NO_LOG );
    // glTF はラジアン、PbrMaterial は度
    expect( pbr.anisotropy ).toEqual( { strength: 0.5, rotation: expect.closeTo( 1.25 * 180 / Math.PI, 10 ), texture: { texture: { name: "an" }, tex_coord: 1 } } );

    const zero = loadMaterial( { extensions: { KHR_materials_anisotropy: { anisotropyStrength: 0, anisotropyRotation: 1 } } }, [ "KHR_materials_anisotropy" ] ).material;
    expect( createPbrMaterialFromGltf( { context: {} }, new Map(), zero, NO_LOG ).anisotropy ).toBeUndefined();
} );


test( "KHR_materials_diffuse_roughness reaches PbrMaterial through createPbrMaterialFromGltf as a linear texture", () => {
    const { material } = loadMaterial( {
        extensions: { KHR_materials_diffuse_roughness: { diffuseRoughnessFactor: 0.4, diffuseRoughnessTexture: { index: 0, texCoord: 1 } } },
    }, [ "KHR_materials_diffuse_roughness" ] );
    const texture_map = new Map();
    material.diffuseRoughnessTexture.texture.source.image = {};
    texture_map.set( material.diffuseRoughnessTexture.texture, { linear: fakeTexture( { name: "dr" } ), srgb: fakeTexture( { name: "dr-srgb" } ) } );

    const pbr = createPbrMaterialFromGltf( { context: {} }, texture_map, material, NO_LOG );
    expect( pbr.diffuse_roughness ).toBe( 0.4 );
    expect( pbr.diffuse_roughness_texture ).toEqual( { texture: { name: "dr" }, tex_coord: 1 } );
    expect( createPbrMaterialFromGltf( { context: {} }, new Map(), loadMaterial( {} ).material, NO_LOG ).diffuse_roughness ).toBe( 0 );
} );


test( "the KHR_materials_specular textures reach PbrMaterial through createPbrMaterialFromGltf", () => {
    const { material } = loadMaterial( {
        extensions: {
            KHR_materials_specular: {
                specularFactor: 0.25,
                specularTexture:      { index: 0, texCoord: 1 },
                specularColorTexture: { index: 1 },
            },
        },
    } );
    // 画像のある gltf.Texture を、生成済みの Texture として対応表に先に入れておく (GL を使わない)
    const texture_map = new Map();
    for ( const [ info, name ] of [ [ material.specularTexture, "specular" ], [ material.specularColorTexture, "color" ] ] ) {
        info.texture.source.image = {};
        texture_map.set( info.texture, { linear: fakeTexture( { name } ), srgb: fakeTexture( { name: name + "-srgb" } ) } );
    }

    const pbr = createPbrMaterialFromGltf( { context: {} }, texture_map, material, NO_LOG );
    expect( pbr.specular ).toBe( 0.25 );
    // specularTexture (A = 強度) は線形、specularColorTexture (RGB = 色) は sRGB
    expect( pbr.specular_texture ).toEqual( { texture: { name: "specular" }, tex_coord: 1 } );
    expect( pbr.specular_color_texture ).toEqual( { texture: { name: "color-srgb" }, tex_coord: 0 } );
} );


test.each( [
    [ 2,   "unsupported_feature", "TEXCOORD_2" ],
    [ 5,   "unsupported_feature", "TEXCOORD_5" ],
    [ -1,  "invalid_value",       "texCoord" ],
    [ 1.5, "invalid_value",       "texCoord" ],
] )( "a glTF texture with texCoord %s reaches PbrMaterial as TEXCOORD_0 and is logged as %s", ( tex_coord, code, feature ) => {
    const { material } = loadMaterial( {
        pbrMetallicRoughness: { baseColorTexture: { index: 0, texCoord: tex_coord } },
        emissiveTexture: { index: 1, texCoord: 1 },
    } );
    const texture_map = new Map();
    for ( const [ info, name ] of [ [ material.pbrMetallicRoughness.baseColorTexture, "base" ], [ material.emissiveTexture, "emissive" ] ] ) {
        info.texture.source.image = {};
        texture_map.set( info.texture, { linear: fakeTexture( { name } ), srgb: fakeTexture( { name: name + "-srgb" } ) } );
    }
    const log = jest.fn();

    const pbr = createPbrMaterialFromGltf( { context: {} }, texture_map, material, log );
    expect( pbr.base_color_texture.tex_coord ).toBe( 0 );
    expect( pbr.emissive_texture.tex_coord ).toBe( 1 );
    expect( log ).toHaveBeenCalledTimes( 1 );
    expect( log.mock.calls[0].slice( 0, 2 ) ).toEqual( [ code, feature ] );
    expect( log.mock.calls[0][2] ).toContain( "TEXCOORD_0" );
} );


test( "colour textures are uploaded as sRGB and data textures as linear, even when one glTF texture serves both", () => {
    const { material } = loadMaterial( {
        pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicRoughnessTexture: { index: 0 } },
        emissiveTexture: { index: 1 },
        normalTexture:   { index: 1 },
    } );
    // 実ローダは同じ index の TextureInfo に同じ gltf.Texture を配る (Context の共有) ので、ここでも揃える
    const pbrMR = material.pbrMetallicRoughness;
    pbrMR.metallicRoughnessTexture.texture = pbrMR.baseColorTexture.texture;
    material.normalTexture.texture = material.emissiveTexture.texture;
    const image = { data: new Uint8Array( 4 ), width: 1, height: 1 };
    for ( const info of [ pbrMR.baseColorTexture, material.emissiveTexture ] ) {
        info.texture.source.image = image;
    }
    const stub = createGLStub();
    const gl = stub.gl;

    const pbr = createPbrMaterialFromGltf( createGLEnvStub( stub ), new Map(), material, NO_LOG );
    const formats = stub.of( "texStorage2D" ).map( c => c.args[2] );
    expect( formats ).toEqual( [ gl.SRGB8_ALPHA8, gl.RGBA8, gl.RGBA8, gl.SRGB8_ALPHA8 ] );  // base, mr, normal, emissive の順
    // 同じ gltf.Texture でも色とデータは別の Texture
    expect( pbr.base_color_texture.texture ).not.toBe( pbr.metallic_roughness_texture.texture );
    expect( pbr.emissive_texture.texture ).not.toBe( pbr.normal_texture.texture );
} );


test( "a texture shared by a colour slot and an alpha slot is uploaded once as sRGB, so the sampler is still shared", () => {
    const { material } = loadMaterial( {
        extensions: {
            KHR_materials_specular: { specularTexture: { index: 0 }, specularColorTexture: { index: 0 } },
            KHR_materials_sheen:    { sheenColorFactor: [1, 1, 1], sheenColorTexture: { index: 1 }, sheenRoughnessTexture: { index: 1 } },
        },
    } );
    material.specularTexture.texture = material.specularColorTexture.texture;
    material.sheenRoughnessTexture.texture = material.sheenColorTexture.texture;
    const image = { data: new Uint8Array( 4 ), width: 1, height: 1 };
    material.specularColorTexture.texture.source.image = image;
    material.sheenColorTexture.texture.source.image = image;
    const stub = createGLStub();
    const gl = stub.gl;

    const pbr = createPbrMaterialFromGltf( createGLEnvStub( stub ), new Map(), material, NO_LOG );
    expect( stub.of( "texStorage2D" ).map( c => c.args[2] ) ).toEqual( [ gl.SRGB8_ALPHA8, gl.SRGB8_ALPHA8 ] );
    expect( pbr.specular_texture.texture ).toBe( pbr.specular_color_texture.texture );
    expect( pbr.sheen.roughness_texture.texture ).toBe( pbr.sheen.color_texture.texture );
    const o = ModelMaterial.optionsFor( { NORMAL: true }, pbr, "full" );
    expect( o.specular_color_from_specular_map ).toBe( true );
    expect( o.sheen_roughness_from_color_map ).toBe( true );
} );


test.each( [
    [ "no filter",
      {},
      [ "LINEAR", "LINEAR_MIPMAP_LINEAR", "REPEAT", "REPEAT" ] ],
    [ "every value",
      { magFilter: 9728, minFilter: 9985, wrapS: 33648, wrapT: 33071 },
      [ "NEAREST", "LINEAR_MIPMAP_NEAREST", "MIRRORED_REPEAT", "CLAMP_TO_EDGE" ] ],
    [ "values glTF does not allow",
      { magFilter: 12345, minFilter: 1, wrapS: -1, wrapT: 33071 },
      [ "LINEAR", "LINEAR_MIPMAP_LINEAR", "REPEAT", "CLAMP_TO_EDGE" ] ],
] )( "a model texture whose sampler has %s sends the model defaults for the rest to WebGL2", ( _name, jsampler, expected ) => {
    const { material } = loadMaterial( { pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }, [], jsampler );
    material.pbrMetallicRoughness.baseColorTexture.texture.source.image = { data: new Uint8Array( 4 ), width: 1, height: 1 };
    const stub = createGLStub();
    const gl = stub.gl;

    createPbrMaterialFromGltf( createGLEnvStub( stub ), new Map(), material, NO_LOG );

    const params = new Map( stub.of( "texParameteri" ).map( c => [ c.args[1], c.args[2] ] ) );
    const names = [ "NEAREST", "LINEAR", "LINEAR_MIPMAP_NEAREST", "LINEAR_MIPMAP_LINEAR", "REPEAT", "CLAMP_TO_EDGE", "MIRRORED_REPEAT" ];
    expect( [ gl.TEXTURE_MAG_FILTER, gl.TEXTURE_MIN_FILTER, gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T ]
        .map( pname => names.find( name => gl[name] === params.get( pname ) ) ) ).toEqual( expected );
} );


test( "a sampler with values glTF does not allow is logged once with its JSON pointer, even when its texture shares the GL texture of a valid sampler made first", () => {
    // sampler 1 の不正な値は既定になり、sampler 0 (省略) と同じ状態になる。先に作る sampler 0 のテクスチャを共有する
    const json = {
        asset: { version: "2.0" },
        materials: [ { pbrMetallicRoughness: { baseColorTexture: { index: 0 } }, emissiveTexture: { index: 1 }, occlusionTexture: { index: 2 } } ],
        textures: [ { sampler: 0, source: 0 }, { sampler: 1, source: 0 }, { sampler: 1, source: 0 } ],
        samplers: [ {}, { magFilter: 12345 } ],
        images: [ { uri: "a.png" } ],
    };
    const errors = [];
    const ctx = new GltfContext( json, { log: error => errors.push( error ) } );
    const material = new Material( ctx, 0 );
    material.pbrMetallicRoughness.baseColorTexture.texture.source._image = { data: new Uint8Array( 4 ), width: 1, height: 1 };
    const stub = createGLStub();
    const log = jest.fn();

    const pbr = createPbrMaterialFromGltf( createGLEnvStub( stub ), new Map(), material, log );

    expect( pbr.emissive_texture.texture ).toBe( pbr.base_color_texture.texture );
    const sampler_logs = [ ...errors.map( e => [ e.code, e.feature, e.url ] ), ...log.mock.calls.map( c => [ c[0], c[1] ] ) ]
        .filter( entry => entry[1] === "sampler" );
    expect( sampler_logs ).toEqual( [ [ "invalid_value", "sampler", "#/samplers/1" ] ] );
    expect( errors.find( e => e.feature === "sampler" ).message ).toContain( "glTF sampler 1" );
    expect( errors.find( e => e.feature === "sampler" ).message ).toContain( "magFilter 12345" );
} );


test( "KHR_materials_specular keeps the defaults for malformed values and reports each as invalid_value", () => {
    const { material, ctx } = loadMaterial( {
        extensions: {
            KHR_materials_specular: {
                specularFactor: "not-a-number",
                specularColorFactor: [1.0, 0.5],  // 長さ 3 でない
            },
        },
    } );
    expect( material.specularFactor ).toBe( 1.0 );
    expect( material.specularColorFactor ).toEqual( [1.0, 1.0, 1.0] );
    expect( ctx.reports ).toEqual( [
        { code: "invalid_value", feature: "KHR_materials_specular specularFactor", url: "#/materials/0" },
        { code: "invalid_value", feature: "KHR_materials_specular specularColorFactor", url: "#/materials/0" },
    ] );
} );


test( "valid KHR_materials_* values are read without any report", () => {
    const { ctx } = loadMaterial( {
        extensions: {
            KHR_materials_specular: { specularFactor: 0.5, specularColorFactor: [ 1, 0.5, 0.25 ] },
            KHR_materials_volume: { thicknessFactor: 1, attenuationDistance: 2, attenuationColor: [ 1, 1, 1 ] },
            KHR_materials_iridescence: { iridescenceFactor: 1, iridescenceIor: 1.4 },
        },
    } );
    expect( ctx.reports ).toEqual( [] );
} );


test( "KHR_materials_clearcoat parses factors and textures", () => {
    const { material, ctx } = loadMaterial( {
        extensions: {
            KHR_materials_clearcoat: {
                clearcoatFactor: 1.0,
                clearcoatRoughnessFactor: 0.1,
                clearcoatTexture: { index: 0 },
                clearcoatRoughnessTexture: { index: 1 },
                clearcoatNormalTexture: { index: 0, scale: 0.8 },
            },
        },
    } );
    expect( material.clearcoatFactor ).toBe( 1.0 );
    expect( material.clearcoatRoughnessFactor ).toBe( 0.1 );
    expect( material.clearcoatTexture ).not.toBeNull();
    expect( material.clearcoatRoughnessTexture ).not.toBeNull();
    expect( material.clearcoatNormalTexture.scale ).toBe( 0.8 );
    expect( ctx.texture_infos ).toHaveLength( 3 );
} );


test( "KHR_materials_sheen parses color and roughness", () => {
    const { material } = loadMaterial( {
        extensions: {
            KHR_materials_sheen: {
                sheenColorFactor: [0.9, 0.8, 0.7],
                sheenRoughnessFactor: 0.3,
                sheenColorTexture: { index: 0 },
                sheenRoughnessTexture: { index: 1 },
            },
        },
    } );
    expect( material.sheenColorFactor ).toEqual( [0.9, 0.8, 0.7] );
    expect( material.sheenRoughnessFactor ).toBe( 0.3 );
    expect( material.sheenColorTexture ).not.toBeNull();
    expect( material.sheenRoughnessTexture ).not.toBeNull();
} );


test( "KHR_materials_iridescence parses all parameters", () => {
    const { material } = loadMaterial( {
        extensions: {
            KHR_materials_iridescence: {
                iridescenceFactor: 1.0,
                iridescenceIor: 1.8,
                iridescenceThicknessMinimum: 200.0,
                iridescenceThicknessMaximum: 800.0,
                iridescenceTexture: { index: 0 },
                iridescenceThicknessTexture: { index: 1 },
            },
        },
    } );
    expect( material.iridescenceFactor ).toBe( 1.0 );
    expect( material.iridescenceIor ).toBe( 1.8 );
    expect( material.iridescenceThicknessMinimum ).toBe( 200.0 );
    expect( material.iridescenceThicknessMaximum ).toBe( 800.0 );
    expect( material.iridescenceTexture ).not.toBeNull();
    expect( material.iridescenceThicknessTexture ).not.toBeNull();
} );


test( "KHR_materials_unlit is exposed through commonData when declared in extensionsUsed", () => {
    const jmaterial = { extensions: { KHR_materials_unlit: {} } };

    const declared = loadMaterial( jmaterial, ["KHR_materials_unlit"] ).material;
    expect( declared.commonData.getExtensions( "KHR_materials_unlit" ) ).not.toBeNull();

    // extensionsUsed に無い拡張は commonData ではフィルタされる (実 Context と同じ挙動)
    const undeclared = loadMaterial( jmaterial ).material;
    expect( undeclared.commonData.getExtensions( "KHR_materials_unlit" ) ).toBeNull();
} );


// --- KHR_texture_transform -------------------------------------------

test( "TextureInfo without KHR_texture_transform keeps identity transform", () => {
    const ctx = createContextMock( { textures: [ { sampler: 0, source: 0 } ], samplers: [ {} ] } );
    const info = new TextureInfo( { index: 0, texCoord: 1 }, ctx );

    expect( info.hasUvTransform ).toBe( false );
    expect( info.uvOffset ).toEqual( [0.0, 0.0] );
    expect( info.uvRotation ).toBe( 0.0 );
    expect( info.uvScale ).toEqual( [1.0, 1.0] );
    expect( info.texCoord ).toBe( 1 );
} );


test( "KHR_texture_transform parses offset / rotation / scale", () => {
    const ctx = createContextMock( { textures: [ { sampler: 0, source: 0 } ], samplers: [ {} ] } );
    const info = new TextureInfo( {
        index: 0,
        extensions: {
            KHR_texture_transform: {
                offset: [0.25, 0.5],
                rotation: Math.PI / 4,
                scale: [2.0, 3.0],
            },
        },
    }, ctx );

    expect( info.hasUvTransform ).toBe( true );
    expect( info.uvOffset ).toEqual( [0.25, 0.5] );
    expect( info.uvRotation ).toBeCloseTo( Math.PI / 4 );
    expect( info.uvScale ).toEqual( [2.0, 3.0] );
} );


test( "KHR_texture_transform keeps the defaults for malformed values and reports each as invalid_value", () => {
    const ctx = createContextMock( { textures: [ { sampler: 0, source: 0 } ], samplers: [ {} ] } );
    const info = new TextureInfo( {
        index: 0,
        texCoord: 1,
        extensions: {
            KHR_texture_transform: { offset: [ 0.25 ], rotation: "1", scale: [ 2, "3" ], texCoord: null },
        },
    }, ctx );

    expect( info.uvOffset ).toEqual( [0.0, 0.0] );
    expect( info.uvRotation ).toBe( 0.0 );
    expect( info.uvScale ).toEqual( [1.0, 1.0] );
    expect( info.texCoord ).toBe( 1 );
    expect( ctx.reports.map( r => [ r.code, r.feature ] ) ).toEqual( [
        [ "invalid_value", "KHR_texture_transform offset" ],
        [ "invalid_value", "KHR_texture_transform rotation" ],
        [ "invalid_value", "KHR_texture_transform scale" ],
        [ "invalid_value", "KHR_texture_transform texCoord" ],
    ] );
} );


test.each( [
    [ "KHR_materials_emissive_strength", "emissiveStrength", -1, "emissiveStrength" ],
    [ "KHR_materials_ior", "ior", 0.5, "ior" ],
    [ "KHR_materials_specular", "specularFactor", -0.1, "specularFactor" ],
    [ "KHR_materials_specular", "specularColorFactor", [ 1, -1, 1 ], "specularColorFactor" ],
    [ "KHR_materials_diffuse_roughness", "diffuseRoughnessFactor", 2, "diffuseRoughnessFactor" ],
    [ "KHR_materials_clearcoat", "clearcoatFactor", 1.5, "clearcoatFactor" ],
    [ "KHR_materials_clearcoat", "clearcoatRoughnessFactor", -1, "clearcoatRoughnessFactor" ],
    [ "KHR_materials_sheen", "sheenColorFactor", [ 0, 2, 0 ], "sheenColorFactor" ],
    [ "KHR_materials_sheen", "sheenRoughnessFactor", 3, "sheenRoughnessFactor" ],
    [ "KHR_materials_transmission", "transmissionFactor", -1, "transmissionFactor" ],
    [ "KHR_materials_volume", "thicknessFactor", -1, "thicknessFactor" ],
    [ "KHR_materials_volume", "attenuationColor", [ 1, 1, 2 ], "attenuationColor" ],
    [ "KHR_materials_dispersion", "dispersion", -1, "dispersion" ],
    [ "KHR_materials_anisotropy", "anisotropyStrength", 2, "anisotropyStrength" ],
    [ "KHR_materials_iridescence", "iridescenceFactor", 2, "iridescenceFactor" ],
    [ "KHR_materials_iridescence", "iridescenceIor", 0, "iridescenceIor" ],
    [ "KHR_materials_iridescence", "iridescenceThicknessMinimum", -1, "iridescenceThicknessMinimum" ],
    [ "KHR_materials_iridescence", "iridescenceThicknessMaximum", -1, "iridescenceThicknessMaximum" ],
] )( "%s %s outside the schema range is logged as invalid_value and the default is kept", ( extension, key, value, property ) => {
    const { material, ctx } = loadMaterial( { extensions: { [extension]: { [key]: value } } }, [ extension ] );
    expect( ctx.reports ).toEqual( [ { code: "invalid_value", feature: `${extension} ${key}`, url: "#/materials/0" } ] );
    const fresh = loadMaterial( {} ).material;
    expect( material[property] ).toEqual( fresh[property] );
} );


test( "values on the schema range limits and a specularFactor above 1 are accepted without a log", () => {
    const { material, ctx } = loadMaterial( { extensions: {
        KHR_materials_specular: { specularFactor: 2, specularColorFactor: [ 3, 0, 1 ] },
        KHR_materials_ior: { ior: 1 },
        KHR_materials_clearcoat: { clearcoatFactor: 1, clearcoatRoughnessFactor: 0 },
    } }, [ "KHR_materials_specular", "KHR_materials_ior", "KHR_materials_clearcoat" ] );
    expect( ctx.reports ).toEqual( [] );
    expect( material.specularFactor ).toBe( 2 );
    expect( material.specularColorFactor ).toEqual( [ 3, 0, 1 ] );
    expect( material.ior ).toBe( 1 );
    expect( material.clearcoatFactor ).toBe( 1 );
} );


test.each( [ -1, 1.5, "1" ] )( "KHR_texture_transform texCoord %p that is not a non-negative integer is logged as invalid_value", value => {
    const ctx = createContextMock( { textures: [ { sampler: 0, source: 0 } ], samplers: [ {} ] } );
    const info = new TextureInfo( { index: 0, texCoord: 1, extensions: { KHR_texture_transform: { texCoord: value } } }, ctx );
    expect( info.texCoord ).toBe( 1 );
    expect( ctx.reports.map( r => [ r.code, r.feature ] ) ).toEqual( [ [ "invalid_value", "KHR_texture_transform texCoord" ] ] );
} );


test( "glTF rotations in radians become degrees in PbrMaterial and radians again in ModelMaterial", () => {
    const { material } = loadMaterial( {
        pbrMetallicRoughness: { baseColorTexture: { index: 0, extensions: { KHR_texture_transform: { rotation: 0.5 } } } },
        extensions: { KHR_materials_anisotropy: { anisotropyStrength: 1.0, anisotropyRotation: -2.0 } },
    }, [ "KHR_materials_anisotropy" ] );
    const texture_map = new Map();
    const base_color = material.pbrMetallicRoughness.baseColorTexture;
    base_color.texture.source.image = {};
    texture_map.set( base_color.texture, { linear: fakeTexture( { name: "linear" } ), srgb: fakeTexture( { name: "srgb" } ) } );

    const pbr = createPbrMaterialFromGltf( { context: {} }, texture_map, material, NO_LOG );
    expect( pbr.base_color_texture.transform.rotation ).toBeCloseTo( 0.5 * 180 / Math.PI, 10 );
    expect( pbr.anisotropy.rotation ).toBeCloseTo( -2.0 * 180 / Math.PI, 10 );

    const m = ModelMaterial._buildUvXform( pbr.base_color_texture );
    expect( m[0] ).toBeCloseTo( Math.cos( 0.5 ), 6 );
    expect( m[1] ).toBeCloseTo( -Math.sin( 0.5 ), 6 );
    expect( m[3] ).toBeCloseTo( Math.sin( 0.5 ), 6 );
    expect( m[4] ).toBeCloseTo( Math.cos( 0.5 ), 6 );

    let uploaded = null;
    const fake = { _options: { has_anisotropy: true }, _send: ( uniform, v ) => { uploaded = [ uniform.name, ...v ]; } };
    ModelMaterial.prototype._setAnisotropyParameters.call( fake, pbr );
    expect( uploaded[0] ).toBe( "u_anisotropy" );
    expect( uploaded[1] ).toBeCloseTo( Math.cos( -2.0 ), 6 );
    expect( uploaded[2] ).toBeCloseTo( Math.sin( -2.0 ), 6 );
    expect( uploaded[3] ).toBe( 1.0 );
} );


test( "KHR_texture_transform texCoord overrides the parent texCoord", () => {
    const ctx = createContextMock( { textures: [ { sampler: 0, source: 0 } ], samplers: [ {} ] } );
    const info = new TextureInfo( {
        index: 0,
        texCoord: 0,
        extensions: { KHR_texture_transform: { texCoord: 1 } },
    }, ctx );

    expect( info.hasUvTransform ).toBe( true );
    expect( info.texCoord ).toBe( 1 );
    // 指定のないプロパティは既定値のまま
    expect( info.uvOffset ).toEqual( [0.0, 0.0] );
    expect( info.uvScale ).toEqual( [1.0, 1.0] );
} );


// --- 画像とサンプラーの共有 ---------------------------------------------

// glTF ローダーは画像の共有を書かれたサンプラーの値で判定するので、サンプラーの省略と既定値の明示は
// 別の gltf.Texture のまま届く。モデルの側で既定値を埋めた値が同じなら、GL テクスチャを 1 つにする。
describe( "glTF textures that share an image", () => {

    /** baseColor と emissive が同じ画像を別のサンプラーで参照する材質を読み、作った GL テクスチャを返す */
    const build = ( samplersOf ) => {
        const stub = createGLStub();
        const gl = stub.gl;
        const gjson = {
            materials: [ { pbrMetallicRoughness: { baseColorTexture: { index: 0 } }, emissiveTexture: { index: 1 } } ],
            textures: [ { sampler: 0, source: 0 }, { sampler: 1, source: 0 } ],
            samplers: samplersOf( gl ),
        };
        const ctx = createContextMock( gjson );
        const image = { index: 0 };  // 実 Context と同じく、同じ添字には同じ画像を返す
        ctx.findImage = () => image;
        const material = new Material( ctx, 0 );
        material.pbrMetallicRoughness.baseColorTexture.texture.source.image = document.createElement( "canvas" );
        const pbr = createPbrMaterialFromGltf( createGLEnvStub( stub ), new Map(), material, NO_LOG );
        return { base: pbr.base_color_texture.texture, emissive: pbr.emissive_texture.texture, stub };
    };

    // wrap の既定はローダーが glTF の値 10497 (REPEAT) で埋める。フィルタの既定はモデルの側が gl の定数で埋める
    test( "omitting the sampler and writing the model defaults share one GL texture", () => {
        const { base, emissive, stub } = build( gl => [ {}, { magFilter: gl.LINEAR, minFilter: gl.LINEAR_MIPMAP_LINEAR, wrapS: 10497, wrapT: 10497 } ] );
        expect( emissive ).toBe( base );
        expect( stub.of( "createTexture" ).length ).toBe( 1 );
    } );

    test( "a sampler that differs from the defaults keeps its own GL texture", () => {
        const { base, emissive, stub } = build( gl => [ {}, { magFilter: gl.NEAREST } ] );
        expect( emissive ).not.toBe( base );
        expect( stub.of( "createTexture" ).length ).toBe( 2 );
    } );

} );


// 任意拡張の画像をデコードできず、core の source も無いテクスチャは、組み立てを失敗させず、そのスロットを空にする
describe( "a glTF texture without an available image", () => {

    test( "leaves its slot without a texture and creates no GL texture", () => {
        const stub = createGLStub();
        const gjson = {
            materials: [ { pbrMetallicRoughness: { baseColorTexture: { index: 0 } }, emissiveTexture: { index: 0 } } ],
            textures: [ { source: 0 } ],
            samplers: [],
        };
        const ctx = createContextMock( gjson );
        ctx.findImage = () => ( { index: 0 } );  // image は未設定のまま = 使える画像が無い
        const material = new Material( ctx, 0 );
        const log = jest.fn();

        const pbr = createPbrMaterialFromGltf( { context: stub.gl }, new Map(), material, log );

        expect( pbr.base_color_texture ).toBeNull();
        expect( pbr.emissive_texture ).toBeNull();
        expect( stub.of( "createTexture" ).length ).toBe( 0 );
        expect( log ).toHaveBeenCalled();
    } );

    // 画像を外したテクスチャは読み込み側 (gltf.Texture・gltf.Context) がログに出している
    test( "is not reported again when the loader has already taken the image away", () => {
        const gjson = {
            materials: [ { pbrMetallicRoughness: { baseColorTexture: { index: 0 } }, normalTexture: { index: 0 } } ],
            textures: [ { extensions: {} } ],
            samplers: [],
        };
        const material = new Material( createContextMock( gjson ), 0 );
        const log = jest.fn();

        const pbr = createPbrMaterialFromGltf( { context: createGLStub().gl }, new Map(), material, log );

        expect( [ pbr.base_color_texture, pbr.normal_texture ] ).toEqual( [ null, null ] );
        expect( log ).not.toHaveBeenCalled();
    } );

} );
