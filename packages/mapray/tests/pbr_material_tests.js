import { DIELECTRIC_F0, FRESNEL_HEMISPHERE_AVERAGE, ENV_BRDF_APPROX_NDOTV_EXP, ENV_BRDF_APPROX_AB_SCALE } from "../dist/es/ShaderConstants";
import { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

global.WebGLTexture      = StubTexture;
global.WebGLRenderbuffer = StubRenderbuffer;
global.WebGLFramebuffer  = StubFramebuffer;

import fs from "node:fs";
import path from "node:path";
import GeoMath from "../dist/es/GeoMath";
import Content from "../dist/es/gltf/Content";
import Context from "../dist/es/gltf/Context";
import NormalTextureInfo from "../dist/es/gltf/NormalTextureInfo";
import OcclusionTextureInfo from "../dist/es/gltf/OcclusionTextureInfo";
import MeshLoader from "../dist/es/3dtiles/MeshLoader";
import Tiles3DMaterial from "../dist/es/3dtiles/Tiles3DMaterial";
import Tiles3DPipeline from "../dist/es/3dtiles/Tiles3DPipeline";
import StyleApplier from "../dist/es/3dtiles/style/StyleApplier";
import TileRenderer from "../dist/es/3dtiles/TileRenderer";
import { AtmosphereLightingMode } from "../dist/es/AtmosphereLighting";
import {
    extractPrimitiveMaterial,
    pbrShaderBits,
    uvTransformFromKhr,
    PbrShaderBit,
    PBR_MAP_BIT_MASK,
} from "../dist/es/3dtiles/primitiveMaterial";
import { createSceneMock } from "./helpers/tiles3d";
import { pipelineGlslOf } from "./helpers/pipeline_glsl";
import MaterialHook from "../dist/es/MaterialHook";


// glTF の列挙値 (WebGL 定数と同値)
const GL_NEAREST              = 9728;
const GL_LINEAR               = 9729;
const GL_LINEAR_MIPMAP_LINEAR = 9987;
const GL_CLAMP_TO_EDGE        = 33071;
const GL_REPEAT               = 10497;

// createGLEnvMock() の GL スタブが返す GL 定数
const MOCK_GL_LINEAR         = 0x2601;
const MOCK_GL_CLAMP_TO_EDGE  = 0x812F;


// --- ヘルパー ---------------------------------------------------------

/** 生成したテクスチャの設定を記録する GLEnv モック */
function createGLEnvMock()
{
    const textures = [];
    let current = undefined;

    const stub = createGLStub();
    stub.gl.createTexture = () => {
        current = { params: {}, mipmapped: false };
        textures.push( current );
        return current;
    };
    stub.gl.texParameteri = ( _target, pname, value ) => { current.params[pname] = value; };
    stub.gl.generateMipmap = () => { current.mipmapped = true; };

    return { glenv: createGLEnvStub( stub ), textures };
}


const created_loaders = [];

afterEach( () => {
    for ( const dispose of created_loaders.splice( 0 ) ) {
        dispose();
    }
} );

/** MeshLoader を Worker / Blob URL のスタブ入りで作る */
function createLoader( glenv )
{
    class FakeWorker {
        postMessage() {}
        terminate() {}
    }
    const saved = {
        Worker: global.Worker,
        createObjectURL: global.URL.createObjectURL,
        revokeObjectURL: global.URL.revokeObjectURL,
        cancelAnimationFrame: global.cancelAnimationFrame,
    };
    global.Worker = FakeWorker;
    global.URL.createObjectURL = () => "blob:fake";
    global.URL.revokeObjectURL = () => {};
    if ( typeof global.cancelAnimationFrame !== "function" ) {
        global.cancelAnimationFrame = () => {};
    }
    try {
        const loader = new MeshLoader( glenv, 1 );
        created_loaders.push( () => loader.dispose() );
        return loader;
    }
    finally {
        global.Worker = saved.Worker;
        global.URL.createObjectURL = saved.createObjectURL;
        global.URL.revokeObjectURL = saved.revokeObjectURL;
        global.cancelAnimationFrame = saved.cancelAnimationFrame;
    }
}


/** TileMeshBuilder.createMesh が読む Tiles3DNodeContent の最小モック */
function createContentMock()
{
    const identity = GeoMath.setIdentity( GeoMath.createMatrix() );
    return {
        getNode: () => ( { getBoundingBox: () => ( { getGOCSMatrix: () => identity, getTileMatrix: dst => dst, getCenter: () => [ 0, 0, 0 ] } ) } ),
        uri: "tile.b3dm",
        getFeatureProperties: () => undefined,
    };
}


function createBinary( { material, maps = [], with_normals = true, with_texcoords = true, with_texcoords1 = false } = {} )
{
    const binary = {
        draw_mode: "@@_TRIANGLES",
        num_vertices: 3,
        vertices: {
            positions: { buffer: new Float32Array( [0, 0, 0, 1, 0, 0, 0, 1, 0] ).buffer },
        },
        material,
    };

    if ( with_normals ) {
        binary.vertices.normals = {
            buffer: new Float32Array( [0, 0, 1, 0, 0, 1, 0, 0, 1] ).buffer,
            num_components: 3, byte_stride: 12, byte_offset: 0, component_type: "@@_FLOAT",
        };
    }

    if ( with_texcoords ) {
        binary.vertices.texcoords = {
            buffer: new Float32Array( [0, 0, 1, 0, 0, 1] ).buffer,
            num_components: 2, byte_stride: 8, byte_offset: 0, component_type: "@@_FLOAT",
        };
    }

    if ( with_texcoords1 ) {
        binary.vertices.texcoords1 = {
            buffer: new Float32Array( [0.5, 0.5, 1, 0.5, 0.5, 1] ).buffer,
            num_components: 2, byte_stride: 8, byte_offset: 0, component_type: "@@_FLOAT",
        };
    }

    // ImageBitmap の代用。Texture は width / height しか読まない
    for ( const name of maps ) {
        binary[name] = { width: 2, height: 2, name };
    }

    return binary;
}


/** ワーカ相当の props (worker は extractPrimitiveMaterial の結果を送る) */
function workerMaterial( model_material )
{
    return extractPrimitiveMaterial( model_material );
}


/** gltf.TextureInfo の最小モック (sampler と KHR_texture_transform の運搬を見る) */
function textureInfoMock( { sampler, tex_coord = 0, transform } = {} )
{
    return {
        texCoord: tex_coord,
        hasUvTransform: transform !== undefined,
        uvOffset: transform?.offset ?? [0, 0],
        uvRotation: transform?.rotation ?? 0,
        uvScale: transform?.scale ?? [1, 1],
        texture: {
            sampler: sampler ?? { magFilter: undefined, minFilter: undefined, wrapS: GL_REPEAT, wrapT: GL_REPEAT },
            source: { image: { width: 2, height: 2 } },
        },
    };
}


function normalTextureInfoMock( scale, sampler )
{
    const info = textureInfoMock( { sampler } );
    return Object.assign( Object.create( NormalTextureInfo.prototype ), {
        _texture: info.texture, _texCoord: info.texCoord, _scale: scale,
    } );
}


function occlusionTextureInfoMock( strength, sampler )
{
    const info = textureInfoMock( { sampler } );
    return Object.assign( Object.create( OcclusionTextureInfo.prototype ), {
        _texture: info.texture, _texCoord: info.texCoord, _strength: strength,
    } );
}


/** gltf.Material の最小モック (Content._convertModelMaterial が読む分だけ) */
function gltfMaterialMock( overrides = {} )
{
    return {
        commonData: { getExtensions: () => null },
        pbrMetallicRoughness: {
            baseColorFactor: [1, 1, 1, 1],
            baseColorTexture: null,
            metallicFactor: 1.0,
            roughnessFactor: 1.0,
            metallicRoughnessTexture: null,
            ...( overrides.pbr ?? {} ),
        },
        alphaMode: "OPAQUE",
        alphaCutoff: 0.5,
        doubleSided: false,
        emissiveFactor: [0, 0, 0],
        emissiveTexture: null,
        normalTexture: null,
        occlusionTexture: null,
        ...( overrides.material ?? {} ),
    };
}


/** Content を生 JSON つきで組む (Context を通さずに変換部分だけ動かす) */
function createContent( gjson )
{
    const content = Object.create( Content.prototype );
    content._ctx = { gjson };
    content._commonData = { extensions: {} };
    content._asset = {};
    content._scenes = [];
    content._default_scene_index = 0;
    return content;
}


/** Tiles3DMaterial を作る。`source` はパイプラインのディスクリプタが持つ fragment shader のソース */
function createTileMaterial( options )
{
    const stub = createGLStub();
    const glenv = createGLEnvStub( stub );
    const material = new Tiles3DMaterial( glenv, {
        atmosphere_lighting_mode: AtmosphereLightingMode.OFF,
        ...options,
    } );
    return { stub, material, source: pipelineGlslOf( material ).fragment };
}


/** {@link createTileMaterial} と同じオプションのマテリアルのテクスチャユニット */
function tileTextureUnits( options )
{
    return Tiles3DPipeline.textureUnitsOf( Tiles3DPipeline.variantOf( Tiles3DPipeline.materialBitsOf( {
        atmosphere_lighting_mode: AtmosphereLightingMode.OFF,
        ...options,
    } ) ) );
}


/** マテリアルが描画ごとのブロックへ送る値を、uniform 名で `values` に、送った順に `names` に残す */
function captureDrawUniforms( material )
{
    const values = {};
    const names = [];
    material.sendUniform = ( _format, uniform, value ) => {
        values[uniform.name] = value;
        names.push( uniform.name );
    };
    return { values, names };
}


/** リンクした fragment shader のソース (最後に shaderSource した分) */
function fragmentSource( stub )
{
    const sources = stub.of( "shaderSource" ).map( c => c.args[1] );
    return sources[sources.length - 1];
}


// --- 1. gltf/Content.js -----------------------------------------------

test( "Content forwards the parsed glTF sampler for every texture slot", () => {
    const content = createContent( {} );
    const sampler = { magFilter: GL_NEAREST, minFilter: GL_LINEAR_MIPMAP_LINEAR, wrapS: GL_REPEAT, wrapT: GL_CLAMP_TO_EDGE };

    const model = content._convertModelMaterial( gltfMaterialMock( {
        pbr: {
            baseColorTexture: textureInfoMock( { sampler } ),
            metallicRoughnessTexture: textureInfoMock( { sampler } ),
        },
        material: {
            emissiveTexture: textureInfoMock( { sampler } ),
            normalTexture: normalTextureInfoMock( 2, sampler ),
            occlusionTexture: occlusionTextureInfoMock( 0.25, sampler ),
        },
    } ), undefined );

    for ( const slot of ["base_color_texture", "metallic_roughness_texture", "emissive_texture"] ) {
        expect( model[slot].sampler ).toEqual( {
            mag_filter: GL_NEAREST,
            min_filter: GL_LINEAR_MIPMAP_LINEAR,
            wrap_s: GL_REPEAT,
            wrap_t: GL_CLAMP_TO_EDGE,
            flip_y: false,
        } );
    }

    expect( model.normal_texture.properties.normal_scale ).toBe( 2 );
    expect( model.occlusion_texture.properties.occlusion_strength ).toBe( 0.25 );
} );


test( "Content reads KHR_texture_transform per texture reference from the parsed texture info", () => {
    const content = createContent( {} );

    const model = content._convertModelMaterial( gltfMaterialMock( {
        pbr: { baseColorTexture: textureInfoMock( { tex_coord: 1, transform: { offset: [0.25, 0.5], rotation: 1.5, scale: [2, 4] } } ) },
        material: { normalTexture: normalTextureInfoMock( 1 ) },
    } ), undefined );

    expect( model.base_color_texture.texture_transform ).toEqual( {
        offset: [0.25, 0.5],
        rotation: 1.5,
        scale: [2, 4],
        texcoord_index: 1,
    } );

    // 拡張を持たないスロットには付けない (variant が無駄に増える)
    expect( model.normal_texture.texture_transform ).toBeUndefined();
} );


test( "Content marks pbr factors as declared only for values that differ from the glTF default", () => {
    const content = createContent( {} );

    // 生 JSON と解析済みの値を一致させる (gltf/Material.js は生 JSON をそのまま写す)
    const convert = ( jpbr, jmaterial = {} ) => content._convertModelMaterial(
        gltfMaterialMock( { pbr: jpbr, material: jmaterial } ),
        { pbrMetallicRoughness: jpbr, ...jmaterial } );

    expect( convert( {} ).pbr_factors_declared ).toBe( false );

    // 既定値をそのまま書いた宣言は「宣言なし」と同じ扱い
    expect( convert( { metallicFactor: 1.0, roughnessFactor: 1.0 }, { emissiveFactor: [0, 0, 0] } )
        .pbr_factors_declared ).toBe( false );

    expect( convert( { metallicFactor: 0.0 } ).pbr_factors_declared ).toBe( true );
    expect( convert( { roughnessFactor: 0.2 } ).pbr_factors_declared ).toBe( true );
    expect( convert( {}, { emissiveFactor: [1, 0, 0] } ).pbr_factors_declared ).toBe( true );

    // 既定値の宣言に混ざった逸脱値は拾う
    expect( convert( { metallicFactor: 1.0, roughnessFactor: 0.2 } ).pbr_factors_declared ).toBe( true );
    expect( convert( { metallicFactor: 1.0, roughnessFactor: 1.0 }, { emissiveFactor: [0, 0.5, 0] } )
        .pbr_factors_declared ).toBe( true );
} );


test( "Content threads the raw glTF JSON through scene, node, mesh and primitive", () => {
    // 生 JSON の並走が途中で切れていると、pbr_factors_declared が
    // primitive まで届かない。索引の付け替え (node 7 → mesh 3 → material 2) で確かめる。
    const gjson = {
        scenes: [ { nodes: [7] } ],
        nodes: [ {}, {}, {}, {}, {}, {}, {}, { mesh: 3, children: [] } ],
        meshes: [ {}, {}, {}, { primitives: [ { material: 2 } ] } ],
        materials: [
            {}, {},
            {
                pbrMetallicRoughness: {
                    metallicFactor: 0.5,
                    baseColorTexture: { index: 0 },
                },
            },
        ],
    };

    const content = createContent( gjson );
    const accessor = {
        byteOffset: 0, componentType: 5126, type: "VEC3", count: 3,
        bufferView: { byteOffset: 0, byteStride: 12, buffer: { binary: new ArrayBuffer( 36 ) } },
    };
    content._scenes = [ {
        name: "s",
        root_nodes: [ {
            matrix: undefined,
            children: [],
            mesh: { primitives: [ {
                mode: 4,
                attributes: { POSITION: accessor },
                indices: null,
                material: gltfMaterialMock( { pbr: { baseColorTexture: textureInfoMock() } } ),
            } ] },
        } ],
    } ];

    const model_data = content.convertModelData();
    const material = model_data.scenes[0].root_nodes[0].meshes[0].primitives[0].material;

    expect( material.pbr_factors_declared ).toBe( true );
} );


// --- 2. primitiveMaterial --------------------------------------------

test( "extractPrimitiveMaterial carries metallic, roughness, emissive, normal scale and occlusion strength", () => {
    const props = workerMaterial( {
        base_color: [1, 1, 1, 1],
        metallic: 0.25,
        roughness: 0.75,
        emissive: [0.1, 0.2, 0.3],
        pbr_factors_declared: true,
        normal_texture: { texcoord_index: 0, properties: { normal_scale: 3 } },
        occlusion_texture: { texcoord_index: 0, properties: { occlusion_strength: 0.4 } },
    } );

    expect( props.metallic ).toBe( 0.25 );
    expect( props.roughness ).toBe( 0.75 );
    expect( props.emissive ).toEqual( [0.1, 0.2, 0.3] );
    expect( props.normal_scale ).toBe( 3 );
    expect( props.occlusion_strength ).toBe( 0.4 );
    expect( props.pbr_factors_declared ).toBe( true );
} );


test( "extractPrimitiveMaterial is idempotent so the main thread can re-normalize", () => {
    const once = workerMaterial( {
        metallic: 0.25,
        roughness: 0.75,
        emissive: [0.1, 0.2, 0.3],
        pbr_factors_declared: true,
        normal_texture: {
            texcoord_index: 0,
            properties: { normal_scale: 3 },
            sampler: { mag_filter: GL_NEAREST, min_filter: GL_LINEAR, wrap_s: GL_REPEAT, wrap_t: GL_REPEAT },
            texture_transform: { offset: [0.5, 0], rotation: 0, scale: [2, 2] },
        },
    } );

    expect( extractPrimitiveMaterial( once ) ).toEqual( once );
} );


test( "extractPrimitiveMaterial passes the sampler numbers through and drops the values that are not numbers", () => {
    // 許す値かは、ログを出せるメインスレッドが確かめる
    const props = workerMaterial( {
        base_color_texture: {
            texcoord_index: 0,
            sampler: { mag_filter: 12345, min_filter: "9987", wrap_s: -1, wrap_t: GL_REPEAT },
        },
    } );

    expect( props.base_color_texture.sampler ).toStrictEqual( {
        mag_filter: 12345,
        min_filter: undefined,
        wrap_s: -1,
        wrap_t: GL_REPEAT,
    } );
} );


test( "uvTransformFromKhr matches the KHR_texture_transform matrix definition", () => {
    // 恒等
    const identity = uvTransformFromKhr( {} );
    expectVector( identity.matrix, [1, 0, 0, 1] );
    expectVector( identity.offset, [0, 0] );
    expect( identity.texcoord_index ).toBe( 0 );

    // 平行移動と拡大は素通し
    const scaled = uvTransformFromKhr( { offset: [0.25, -0.5], scale: [2, 4] } );
    expectVector( scaled.matrix, [2, 0, 0, 4] );
    expectVector( scaled.offset, [0.25, -0.5] );

    // 符号の根拠は Khronos TextureTransformTest の描画と three.js の Matrix3.setUvTransform (README の GLSL 字面ではない)。
    // 90 度では (1, 0) が (0, -1) へ写る (UV 空間で時計回りに見える)
    const rotated = uvTransformFromKhr( { rotation: Math.PI / 2 } );
    expectVector( applyUvTransform( rotated, [1, 0] ), [0, -1] );

    // T · R · S の順 (offset は回転を受けない)
    const composed = uvTransformFromKhr( { offset: [10, 20], rotation: Math.PI / 2, scale: [2, 3] } );
    expectVector( applyUvTransform( composed, [1, 1] ), [10 + 3, 20 - 2] );

    // three.js Matrix3.setUvTransform( 0, 0, 1, 1, 30deg, 0, 0 ) の手計算: u' = c u + s v, v' = -s u + c v
    const r30 = uvTransformFromKhr( { rotation: Math.PI / 6 } );
    expectVector( applyUvTransform( r30, [1, 0] ), [Math.sqrt( 3 ) / 2, -0.5] );
    expectVector( applyUvTransform( r30, [0, 1] ), [0.5, Math.sqrt( 3 ) / 2] );

    // 拡張の texCoord は記録する (worker は TEXCOORD_0 しか運ばないので参照は変わらない)
    expect( uvTransformFromKhr( { texcoord_index: 1 } ).texcoord_index ).toBe( 1 );
} );


/** uv' = matrix * uv + offset (シェーダーの tiles3d_transformUV と同じ式) */
function applyUvTransform( transform, uv )
{
    const m = transform.matrix;
    return [
        m[0] * uv[0] + m[1] * uv[1] + transform.offset[0],
        m[2] * uv[0] + m[3] * uv[1] + transform.offset[1],
    ];
}


/** 要素ごとに比較する (三角関数の丸めと -0 を無視する) */
function expectVector( actual, expected )
{
    expect( actual ).toHaveLength( expected.length );
    for ( let i = 0; i < expected.length; ++i ) {
        expect( actual[i] ).toBeCloseTo( expected[i], 12 );
    }
}


// --- 3. 3dtiles/MeshLoader -------------------------------------------

test( "MeshLoader creates one Texture per PBR map and records the shader bits", () => {
    const { glenv, textures } = createGLEnvMock();
    const loader = createLoader( glenv );

    const material = workerMaterial( {
        base_color: [1, 1, 1, 1],
        base_color_texture: { texcoord_index: 0 },
        metallic_roughness_texture: { texcoord_index: 0 },
        normal_texture: { texcoord_index: 0, properties: { normal_scale: 2 } },
        occlusion_texture: { texcoord_index: 0, properties: { occlusion_strength: 0.5 } },
        emissive_texture: { texcoord_index: 0 },
    } );
    const binary = createBinary( {
        material,
        maps: ["image", "metallic_roughness_image", "normal_image", "occlusion_image", "emissive_image"],
    } );

    const mesh_data = loader._builder.createMesh( createContentMock(), binary, new Map() );

    // 画像 5 枚 → テクスチャ 5 枚
    expect( textures ).toHaveLength( 5 );
    expect( mesh_data.texture ).toBeDefined();

    const maps = mesh_data.material.maps;
    expect( maps.metallic_roughness ).toBeDefined();
    expect( maps.normal ).toBeDefined();
    expect( maps.occlusion ).toBeDefined();
    expect( maps.emissive ).toBeDefined();

    // 別のマップが同じテクスチャを共有していない (bind 先が混ざる)
    const handles = [ mesh_data.texture, maps.metallic_roughness, maps.normal, maps.occlusion, maps.emissive ]
        .map( t => t.handle );
    expect( new Set( handles ).size ).toBe( 5 );

    expect( maps.shader_bits & PBR_MAP_BIT_MASK ).toBe( PBR_MAP_BIT_MASK );
    // マップがあれば係数も効かせる
    expect( maps.shader_bits & PbrShaderBit.FACTORS ).toBe( PbrShaderBit.FACTORS );

    loader.dispose();
} );


test( "MeshLoader honours the glTF sampler and falls back to the 3D Tiles defaults", () => {
    const { glenv, textures } = createGLEnvMock();
    const loader = createLoader( glenv );

    const material = workerMaterial( {
        base_color_texture: {
            texcoord_index: 0,
            sampler: {
                mag_filter: GL_NEAREST,
                min_filter: GL_LINEAR_MIPMAP_LINEAR,
                wrap_s: GL_REPEAT,
                wrap_t: GL_REPEAT,
            },
        },
        // sampler 無し → 3D Tiles の既定 (LINEAR / CLAMP_TO_EDGE)
        occlusion_texture: { texcoord_index: 0 },
    } );
    const binary = createBinary( { material, maps: ["image", "occlusion_image"] } );

    loader._builder.createMesh( createContentMock(), binary, new Map() );

    const gl = glenv.context;
    const base = textures[0];
    expect( base.params[gl.TEXTURE_MAG_FILTER] ).toBe( GL_NEAREST );
    expect( base.params[gl.TEXTURE_MIN_FILTER] ).toBe( GL_LINEAR_MIPMAP_LINEAR );
    expect( base.params[gl.TEXTURE_WRAP_S] ).toBe( GL_REPEAT );
    expect( base.params[gl.TEXTURE_WRAP_T] ).toBe( GL_REPEAT );
    // ミップ付き min_filter を指定したらミップマップも生成される
    expect( base.mipmapped ).toBe( true );

    const occlusion = textures[1];
    expect( occlusion.params[gl.TEXTURE_MAG_FILTER] ).toBe( MOCK_GL_LINEAR );
    expect( occlusion.params[gl.TEXTURE_MIN_FILTER] ).toBe( MOCK_GL_LINEAR );
    expect( occlusion.params[gl.TEXTURE_WRAP_S] ).toBe( MOCK_GL_CLAMP_TO_EDGE );
    expect( occlusion.params[gl.TEXTURE_WRAP_T] ).toBe( MOCK_GL_CLAMP_TO_EDGE );
    expect( occlusion.mipmapped ).toBe( false );

    loader.dispose();
} );


test( "MeshLoader uses the 3D Tiles defaults for sampler values glTF does not allow", () => {
    const { glenv, textures } = createGLEnvMock();
    const loader = createLoader( glenv );
    const scene = createSceneMock();
    const gl = glenv.context;

    for ( let i = 0; i < 2; ++i ) {
        const material = workerMaterial( {
            base_color_texture: {
                texcoord_index: 0,
                sampler: { mag_filter: 12345, min_filter: 1, wrap_s: -1, wrap_t: gl.MIRRORED_REPEAT },
            },
        } );
        loader._builder.createMesh( createContentMock(), createBinary( { material, maps: ["image"] } ), new Map(), scene );
    }

    expect( textures ).toHaveLength( 2 );
    for ( const texture of textures ) {
        expect( texture.params[gl.TEXTURE_MAG_FILTER] ).toBe( MOCK_GL_LINEAR );
        expect( texture.params[gl.TEXTURE_MIN_FILTER] ).toBe( MOCK_GL_LINEAR );
        expect( texture.params[gl.TEXTURE_WRAP_S] ).toBe( MOCK_GL_CLAMP_TO_EDGE );
        expect( texture.params[gl.TEXTURE_WRAP_T] ).toBe( gl.MIRRORED_REPEAT );
        expect( texture.mipmapped ).toBe( false );
    }
    loader.dispose();
} );


test( "MeshLoader keeps one texture per sampler when two slots share an image", () => {
    const { glenv, textures } = createGLEnvMock();
    const loader = createLoader( glenv );

    const material = workerMaterial( {
        base_color_texture: { texcoord_index: 0, sampler: { wrap_s: GL_REPEAT, wrap_t: GL_REPEAT } },
        occlusion_texture: { texcoord_index: 0 },   // 同じ画像を CLAMP で参照
    } );
    const shared = { width: 2, height: 2 };
    const binary = createBinary( { material } );
    binary.image = shared;
    binary.occlusion_image = shared;

    const mesh_data = loader._builder.createMesh( createContentMock(), binary, new Map() );

    // 画像は 1 枚だが sampler が違うのでテクスチャは 2 枚
    expect( textures ).toHaveLength( 2 );
    expect( mesh_data.texture.handle ).not.toBe( mesh_data.material.maps.occlusion.handle );

    loader.dispose();
} );


test( "MeshLoader shares one texture across slots and primitives that use the same image and sampler", () => {
    const { glenv, textures } = createGLEnvMock();
    const loader = createLoader( glenv );

    const material = workerMaterial( {
        base_color_texture: { texcoord_index: 0 },
        occlusion_texture: { texcoord_index: 0 },
    } );
    const shared = { width: 2, height: 2 };
    const createSharedBinary = () => {
        const binary = createBinary( { material } );
        binary.image = shared;
        binary.occlusion_image = shared;
        return binary;
    };

    // 同じ content の primitive はキャッシュを共有する
    const texture_cache = new Map();
    const first = loader._builder.createMesh( createContentMock(), createSharedBinary(), texture_cache );
    const second = loader._builder.createMesh( createContentMock(), createSharedBinary(), texture_cache );

    expect( textures ).toHaveLength( 1 );
    expect( first.material.maps.occlusion ).toBe( first.texture );
    expect( second.texture ).toBe( first.texture );

    loader.dispose();
} );


test( "MeshLoader drops the normal map when the mesh has no NORMAL attribute", () => {
    const { glenv } = createGLEnvMock();
    const loader = createLoader( glenv );

    const material = workerMaterial( { normal_texture: { texcoord_index: 0 } } );
    const binary = createBinary( { material, maps: ["normal_image"], with_normals: false } );

    const mesh_data = loader._builder.createMesh( createContentMock(), binary, new Map() );

    // 接空間は法線が無いと作れない (シェーダーが v_gocs_normal を持たない)
    expect( pbrShaderBits( mesh_data.material ) & PbrShaderBit.NORMAL_MAP ).toBe( 0 );
    expect( mesh_data.material.maps?.normal ).toBeUndefined();

    loader.dispose();
} );


test( "MeshLoader sets TEXTURE_TRANSFORM only when a used map carries the extension", () => {
    const { glenv } = createGLEnvMock();
    const loader = createLoader( glenv );

    const with_transform = workerMaterial( {
        base_color_texture: { texcoord_index: 0, texture_transform: { offset: [0.5, 0] } },
    } );
    const a = loader._builder.createMesh( createContentMock(),
        createBinary( { material: with_transform, maps: ["image"] } ), new Map() );
    expect( pbrShaderBits( a.material ) & PbrShaderBit.TEXTURE_TRANSFORM ).toBe( PbrShaderBit.TEXTURE_TRANSFORM );

    // 参照していないスロットの拡張では variant を増やさない
    const unused_slot = workerMaterial( {
        base_color_texture: { texcoord_index: 0 },
        emissive_texture: { texcoord_index: 0, texture_transform: { offset: [0.5, 0] } },
    } );
    const b = loader._builder.createMesh( createContentMock(),
        createBinary( { material: unused_slot, maps: ["image"] } ), new Map() );
    expect( pbrShaderBits( b.material ) & PbrShaderBit.TEXTURE_TRANSFORM ).toBe( 0 );

    loader.dispose();
} );


test( "MeshLoader applies the PBR factor bit without any map when the glTF declares them", () => {
    const { glenv, textures } = createGLEnvMock();
    const loader = createLoader( glenv );

    const material = workerMaterial( { metallic: 0, roughness: 0.2, pbr_factors_declared: true } );
    const binary = createBinary( { material, with_texcoords: false } );

    const mesh_data = loader._builder.createMesh( createContentMock(), binary, new Map() );

    expect( textures ).toHaveLength( 0 );
    expect( pbrShaderBits( mesh_data.material ) ).toBe( PbrShaderBit.FACTORS );

    loader.dispose();
} );


// 実データ (PLATEAU LOD3) が metallic=1 / roughness=1 を書き出しており、金属として解釈するとテクスチャだけの建物が真っ黒になる
test( "MeshLoader keeps a tile that spells out the default factors on the non-PBR shader variant", () => {
    const { glenv } = createGLEnvMock();
    const loader = createLoader( glenv );
    const content = createContent( {} );

    // glTF (生 JSON + 解析済み) → worker props → MeshLoader まで通した shader bits
    const bitsFor = ( jpbr, jmaterial = {} ) => {
        const model_material = content._convertModelMaterial(
            gltfMaterialMock( { pbr: { baseColorTexture: textureInfoMock(), ...jpbr }, material: jmaterial } ),
            { pbrMetallicRoughness: { baseColorTexture: { index: 0 }, ...jpbr }, ...jmaterial } );
        const binary = createBinary( { material: workerMaterial( model_material ), maps: ["image"] } );
        return pbrShaderBits( loader._builder.createMesh( createContentMock(), binary, new Map() ).material );
    };

    const default_bits = bitsFor( { metallicFactor: 1.0, roughnessFactor: 1.0 }, { emissiveFactor: [0, 0, 0] } );
    expect( default_bits ).toBe( 0 );

    // 既定値から外れた宣言は係数を適用する variant へ入れる
    expect( bitsFor( { metallicFactor: 0.2 } ) ).toBe( PbrShaderBit.FACTORS );

    loader.dispose();

    // 前者はシェーダーに PBR の #define が 1 つも増えない (PBR 拡張なしのプログラムと同一)
    const no_pbr = createTileMaterial( {
        use_texture: true, has_normal: true, pbr_bits: default_bits } ).source;
    expect( no_pbr ).not.toContain( "#define PBR_FACTORS" );

    const pbr = createTileMaterial( {
        use_texture: true, has_normal: true, pbr_bits: PbrShaderBit.FACTORS } ).source;
    expect( pbr ).toContain( "#define PBR_FACTORS" );
} );


// base color だけのタイルは PBR 経路へ入らない
test( "MeshLoader leaves a base-color-only tile on the non-PBR shader variant", () => {
    const { glenv, textures } = createGLEnvMock();
    const loader = createLoader( glenv );

    const material = workerMaterial( {
        base_color: [0.5, 0.5, 0.5, 1],
        metallic: 1,        // glTF 既定。明示されていないので効かせない
        roughness: 1,
        base_color_texture: { texcoord_index: 0 },
    } );
    const binary = createBinary( { material, maps: ["image"] } );

    const mesh_data = loader._builder.createMesh( createContentMock(), binary, new Map() );

    expect( textures ).toHaveLength( 1 );
    expect( mesh_data.material.maps ).toBeUndefined();
    expect( pbrShaderBits( mesh_data.material ) ).toBe( 0 );

    loader.dispose();
} );


// glTF 2.0 textureInfo.texCoord: テクスチャはそれが指す TEXCOORD_n を引く。KHR_texture_transform の texCoord が優先する
const UV1_SLOTS = [
    [ "base color",         "base_color_texture",         "image",                    PbrShaderBit.BASE_COLOR_UV1 ],
    [ "metallic-roughness", "metallic_roughness_texture", "metallic_roughness_image", PbrShaderBit.METALLIC_ROUGHNESS_UV1 ],
    [ "normal",             "normal_texture",             "normal_image",             PbrShaderBit.NORMAL_UV1 ],
    [ "occlusion",          "occlusion_texture",          "occlusion_image",          PbrShaderBit.OCCLUSION_UV1 ],
    [ "emissive",           "emissive_texture",           "emissive_image",           PbrShaderBit.EMISSIVE_UV1 ],
];


test.each( UV1_SLOTS )( "MeshLoader samples the %s texture from TEXCOORD_1 when its texCoord is 1", ( _name, slot, image, uv1_bit ) => {
    const { glenv, textures } = createGLEnvMock();
    const loader = createLoader( glenv );

    for ( const texture_props of [ { texcoord_index: 1 }, { texcoord_index: 0, texture_transform: { texcoord_index: 1 } } ] ) {
        const binary = createBinary( { material: workerMaterial( { [slot]: texture_props } ), maps: [ image ], with_texcoords1: true } );
        const mesh_data = loader._builder.createMesh( createContentMock(), binary, new Map() );

        expect( pbrShaderBits( mesh_data.material ) & uv1_bit ).toBe( uv1_bit );
        expect( mesh_data.mesh._attrib_data["a_texcoord1"] ).toBeDefined();
    }
    expect( textures ).toHaveLength( 2 );

    // TEXCOORD_0 を指すテクスチャはビットを立てない (TEXCOORD_1 は運ばれていても使わない)
    const binary = createBinary( { material: workerMaterial( { [slot]: { texcoord_index: 0 } } ), maps: [ image ], with_texcoords1: true } );
    expect( pbrShaderBits( loader._builder.createMesh( createContentMock(), binary, new Map() ).material ) & uv1_bit ).toBe( 0 );

    loader.dispose();
} );


test( "MeshLoader drops a texture whose TEXCOORD set the primitive does not have", () => {
    const { glenv, textures } = createGLEnvMock();
    const loader = createLoader( glenv );

    const material = workerMaterial( { base_color_texture: { texcoord_index: 1 }, occlusion_texture: { texcoord_index: 1 } } );
    const mesh_data = loader._builder.createMesh( createContentMock(), createBinary( { material, maps: [ "image", "occlusion_image" ] } ), new Map() );

    expect( textures ).toHaveLength( 0 );
    expect( mesh_data.texture ).toBeUndefined();
    expect( mesh_data.material.maps ).toBeUndefined();

    loader.dispose();
} );


test.each( UV1_SLOTS )( "MeshLoader draws a %s texture on TEXCOORD_2 with TEXCOORD_0 and logs it once per tileset", ( _name, slot, image, uv1_bit ) => {
    const { glenv, textures } = createGLEnvMock();
    const loader = createLoader( glenv );
    const scene = createSceneMock();
    const other_scene = createSceneMock();
    const content = createContentMock();

    // 同じ tileset の 2 つ目のメッシュでは出さず、別の tileset では出す
    for ( const target of [ scene, scene, other_scene ] ) {
        const binary = createBinary( { material: workerMaterial( { [slot]: { texcoord_index: 2 } } ), maps: [ image ], with_texcoords1: true } );
        const mesh_data = loader._builder.createMesh( content, binary, new Map(), target );
        expect( pbrShaderBits( mesh_data.material ) & uv1_bit ).toBe( 0 );
    }

    expect( textures ).toHaveLength( 3 );
    const entry = [ "unsupported_feature", "TEXCOORD_2", "tile.b3dm", "warning", "gltf" ];
    expect( scene.load_errors.map( e => [ e.code, e.feature, e.url, e.level, e.source ] ) ).toEqual( [ entry ] );
    expect( other_scene.load_errors.map( e => [ e.code, e.feature, e.url, e.level, e.source ] ) ).toEqual( [ entry ] );

    loader.dispose();
} );


// --- 4. Tiles3DMaterial -----------------------------------------

test( "Tiles3DMaterial emits no PBR define when the tile has no PBR bits", () => {
    const { source } = createTileMaterial( { use_texture: true, has_normal: true } );

    for ( const name of ["METALLIC_ROUGHNESS_MAP", "NORMAL_MAP", "OCCLUSION_MAP",
                         "EMISSIVE_MAP", "TEXTURE_TRANSFORM", "PBR_FACTORS"] ) {
        expect( source ).not.toContain( `#define ${name}` );
    }
} );


test.each( [
    [ "replace",   [] ],
    [ "highlight", [ "FEATURE_STYLE_HIGHLIGHT" ] ],
    [ "mix",       [ "FEATURE_STYLE_MIX" ] ],
] )( "Tiles3DMaterial defines the style color blend %s", ( blend, expected ) => {
    const { source } = createTileMaterial( { use_feature_style: true, style_color_blend: blend, use_texture: true, has_normal: true } );

    const defined = [ "FEATURE_STYLE_HIGHLIGHT", "FEATURE_STYLE_MIX" ].filter( name => source.includes( `#define ${name}` ) );
    expect( defined ).toEqual( expected );
} );


test( "Tiles3DMaterial ignores the style color blend without a feature style", () => {
    const { source } = createTileMaterial( { style_color_blend: "highlight", use_texture: true, has_normal: true } );

    expect( source ).not.toContain( "#define FEATURE_STYLE" );
} );


test( "Tiles3DMaterial defines exactly the maps the tile carries", () => {
    const bits = PbrShaderBit.NORMAL_MAP | PbrShaderBit.OCCLUSION_MAP | PbrShaderBit.FACTORS;
    const { source } = createTileMaterial( { use_texture: true, has_normal: true, pbr_bits: bits } );

    expect( source ).toContain( "#define NORMAL_MAP" );
    expect( source ).toContain( "#define OCCLUSION_MAP" );
    expect( source ).toContain( "#define PBR_FACTORS" );
    expect( source ).not.toContain( "#define METALLIC_ROUGHNESS_MAP" );
    expect( source ).not.toContain( "#define EMISSIVE_MAP" );
    expect( source ).not.toContain( "#define TEXTURE_TRANSFORM" );
} );


test( "Tiles3DMaterial binds each PBR map to its own texture unit", () => {
    const bits = PBR_MAP_BIT_MASK | PbrShaderBit.FACTORS;
    const options = { use_texture: true, has_normal: true, pbr_bits: bits };
    const { material } = createTileMaterial( options );
    const table = tileTextureUnits( options );

    const bound = [];
    material.bindGpuTexture = ( unit, handle ) => bound.push( { unit, handle } );
    captureDrawUniforms( material );

    const maps = {
        shader_bits: bits,
        metallic_roughness: { handle: "mr" },
        normal: { handle: "n" },
        occlusion: { handle: "ao" },
        emissive: { handle: "e" },
    };
    material.setPrimitiveMaterial( { base_color: [1, 1, 1, 1], alpha_mode: "OPAQUE", alpha_cutoff: 0.5,
                                     double_sided: false, maps } );

    expect( bound ).toEqual( [
        { unit: table.require( "u_metallic_roughness_map" ), handle: "mr" },
        { unit: table.require( "u_normal_map" ),             handle: "n" },
        { unit: table.require( "u_occlusion_map" ),          handle: "ao" },
        { unit: table.require( "u_emissive_map" ),           handle: "e" },
    ] );

    // ユニットは teximage / LUT / feature style と衝突しない
    const units = bound.map( b => b.unit ).concat( [
        table.require( "u_teximage" ),
        table.require( "u_aerial_perspective_lut" ),
        table.require( "u_transmittance_lut" ),
        table.require( "u_multi_scattering_lut" ),
        table.require( "u_feature_style" ),
    ] );
    expect( new Set( units ).size ).toBe( units.length );
} );


test( "Tiles3DMaterial sends every PBR scalar to its uniform", () => {
    const bits = PbrShaderBit.NORMAL_MAP | PbrShaderBit.OCCLUSION_MAP
               | PbrShaderBit.EMISSIVE_MAP | PbrShaderBit.FACTORS;
    const { material } = createTileMaterial( { use_texture: true, has_normal: true, pbr_bits: bits } );

    const { values: floats } = captureDrawUniforms( material );
    const vec3s = floats;
    material.bindGpuTexture = () => {};

    material.setPrimitiveMaterial( {
        base_color: [1, 1, 1, 1], alpha_mode: "OPAQUE", alpha_cutoff: 0.5, double_sided: false,
        metallic: 0.25, roughness: 0.75, emissive: [0.1, 0.2, 0.3],
        normal_scale: 3, occlusion_strength: 0.4,
        maps: { shader_bits: bits, normal: { handle: "n" }, occlusion: { handle: "ao" }, emissive: { handle: "e" } },
    } );

    expect( floats.u_metallic ).toBe( 0.25 );
    expect( floats.u_roughness ).toBe( 0.75 );
    expect( vec3s.u_emissive ).toEqual( [0.1, 0.2, 0.3] );
    expect( floats.u_normal_scale ).toBe( 3 );
    expect( floats.u_occlusion_strength ).toBe( 0.4 );
} );


test( "Tiles3DMaterial falls back to the glTF defaults for absent scalars", () => {
    const bits = PbrShaderBit.NORMAL_MAP | PbrShaderBit.OCCLUSION_MAP | PbrShaderBit.FACTORS;
    const { material } = createTileMaterial( { use_texture: true, has_normal: true, pbr_bits: bits } );

    const { values: floats } = captureDrawUniforms( material );
    const vec3s = floats;
    material.bindGpuTexture = () => {};

    material.setPrimitiveMaterial( {
        base_color: [1, 1, 1, 1], alpha_mode: "OPAQUE", alpha_cutoff: 0.5, double_sided: false,
        maps: { shader_bits: bits, normal: { handle: "n" }, occlusion: { handle: "ao" } },
    } );

    expect( floats.u_metallic ).toBe( 1 );
    expect( floats.u_roughness ).toBe( 1 );
    expect( vec3s.u_emissive ).toEqual( [0, 0, 0] );
    expect( floats.u_normal_scale ).toBe( 1 );
    expect( floats.u_occlusion_strength ).toBe( 1 );
} );


test( "Tiles3DMaterial sends the UV transform per slot and identity where absent", () => {
    const bits = PbrShaderBit.NORMAL_MAP | PbrShaderBit.TEXTURE_TRANSFORM | PbrShaderBit.FACTORS;
    const { material } = createTileMaterial( { use_texture: true, has_normal: true, pbr_bits: bits } );

    const { values: vec4s } = captureDrawUniforms( material );
    const vec2s = vec4s;
    material.bindGpuTexture = () => {};

    material.setPrimitiveMaterial( {
        base_color: [1, 1, 1, 1], alpha_mode: "OPAQUE", alpha_cutoff: 0.5, double_sided: false,
        base_color_texture: {
            texcoord_index: 0,
            uv_transform: { matrix: [2, 0, 0, 4], offset: [0.25, 0.5], texcoord_index: 0 },
        },
        normal_texture: { texcoord_index: 0 },
        maps: { shader_bits: bits, normal: { handle: "n" } },
    } );

    expect( vec4s.u_base_color_uv_xform ).toEqual( [2, 0, 0, 4] );
    expect( vec2s.u_base_color_uv_offset ).toEqual( [0.25, 0.5] );
    // 拡張の無いスロットには恒等変換を送る (前のタイルの値が残らない)
    expect( vec4s.u_normal_uv_xform ).toEqual( [1, 0, 0, 1] );
    expect( vec2s.u_normal_uv_offset ).toEqual( [0, 0] );
    // variant に無いマップの uniform は触らない
    expect( vec4s.u_emissive_uv_xform ).toBeUndefined();
} );


// bits 0 の material は PBR uniform を 1 つも送らない
test( "Tiles3DMaterial touches no PBR uniform for a base-color-only tile", () => {
    const { material } = createTileMaterial( { use_texture: true, has_normal: true } );

    const { names } = captureDrawUniforms( material );
    material.bindGpuTexture = ( unit ) => names.push( `unit${unit}` );

    material.setPrimitiveMaterial( {
        base_color: [0.5, 0.5, 0.5, 1], alpha_mode: "OPAQUE", alpha_cutoff: 0.5, double_sided: false,
        // maps 無し = PBR 経路に入らない。係数が入っていても無視する
        metallic: 0.25, roughness: 0.75, emissive: [1, 1, 1],
    } );

    // u_ignore_texture_alpha は PBR ではなく alphaMode の uniform (OPAQUE はテクスチャのアルファを無視する)
    expect( names ).toEqual( [ "u_base_color", "u_ignore_texture_alpha", "u_alpha_cutoff" ] );
} );


// --- 4b. TileRenderer の variant 振り分け ------------------------

/** _pushPbrTile だけを動かす TileRenderer (構築はせず必要な場を差し込む) */
function createRendererForRouting( style )
{
    const stub = createGLStub();
    const renderer = Object.create( TileRenderer.prototype );
    renderer._style_applier = new StyleApplier( {} );
    renderer._style_applier._style = style;
    renderer._style_applier._style_color_blend = "replace";
    renderer._style_applier._style_color_blend_amount = 0.5;
    renderer._atm_mode = AtmosphereLightingMode.OFF;
    renderer._shader_cache = {};
    renderer._viewer = { glenv: createGLEnvStub( stub ) };
    renderer._scene = { material_hook: null };
    return renderer;
}


test.each( [
    ["texture",     { texture: {}, has_normals: true },                        { use_texture: true,  has_normal: true } ],
    ["textureUnlit", { texture: {}, has_normals: false },                       { use_texture: true,  has_normal: false } ],
    ["textureVertexColor", { texture: {}, has_vertex_color: true, has_normals: true }, { use_texture: true, use_vertex_color: true, has_normal: true } ],
    ["textureVertexColorUnlit", { texture: {}, has_vertex_color: true, has_normals: false }, { use_texture: true, use_vertex_color: true, has_normal: false } ],
    ["vertexColor", { has_vertex_color: true, has_normals: true },              { use_vertex_color: true, has_normal: true } ],
    ["vertexColorUnlit", { has_vertex_color: true, has_normals: false },        { use_vertex_color: true, has_normal: false } ],
    ["basic",       { has_normals: true },                                      { use_texture: false, has_normal: true } ],
    ["unlit",       { has_normals: false },                                     { use_texture: false, has_normal: false } ],
] )( "Tiles3DScene routes a PBR tile to the %s variant", ( name, tile, expected ) => {
    const renderer = createRendererForRouting( undefined );
    const bits = PbrShaderBit.FACTORS;

    const groups = renderer._pushPbrTile( undefined, { ...tile, material: {} }, bits );
    const group = groups.get( `${name}_${bits}` );

    expect( group ).toBeDefined();
    expect( group.is_styled ).toBe( false );
    expect( group.material._options.use_texture ?? false ).toBe( expected.use_texture ?? false );
    expect( group.material._options.use_vertex_color ?? false ).toBe( expected.use_vertex_color ?? false );
    expect( group.material._options.has_normal ).toBe( expected.has_normal );
    expect( group.material._options.pbr_bits ).toBe( bits );
} );


// material.unlit は NORMAL の有無で決まる既定の variant 選びを上書きする。
// feature ID を持たないタイルもスタイルがあれば styled へ入る (Styling: implicit single feature)
test.each( [
    [ "textureUnlit", { texture: {} },                                               undefined ],
    [ "unlit",         {},                                                           undefined ],
    [ "vertexColorUnlit", { has_vertex_color: true },                                undefined ],
    [ "styledUnlit",   { feature_count: 2, get_feature_properties: () => ( {} ) },   {} ],
    [ "styledUnlit",   { texture: {} },                                              {} ],
] )( "Tiles3DScene routes a tile with NORMAL but an explicit unlit material to %s", ( name, tile, style ) => {
    const renderer = createRendererForRouting( style );
    const bits = PbrShaderBit.FACTORS;

    const groups = renderer._pushPbrTile( undefined, { ...tile, has_normals: true, material: { unlit: true } }, bits );
    const group = groups.get( `${name}_${bits}` );

    expect( group ).toBeDefined();
    expect( group.material._options.has_normal ).toBe( false );
} );


// glTF 2.0 は NORMAL の無い primitive も描くことを求め、KHR_materials_unlit は陰影を付けないことを求める。
// HAS_NORMAL の variant は a_normal を読むので、NORMAL の無いメッシュに使うと法線が 0 になり何も描かれない。
test.each( [
    [ "vertex color without NORMAL",              { has_vertex_color: true, has_normals: false },                    undefined,   "replace",   false ],
    [ "vertex color with NORMAL",                 { has_vertex_color: true, has_normals: true },                     undefined,   "replace",   true ],
    [ "vertex color with NORMAL but unlit",       { has_vertex_color: true, has_normals: true, material: { unlit: true } }, undefined, "replace", false ],
    [ "styled vertex color without NORMAL",       { has_vertex_color: true, has_normals: false },                    {},          "highlight", false ],
    [ "styled vertex color with NORMAL",          { has_vertex_color: true, has_normals: true },                     {},          "mix",       true ],
    [ "styled vertex color with NORMAL but unlit", { has_vertex_color: true, has_normals: true, material: { unlit: true } }, {}, "highlight", false ],
    [ "texture without NORMAL",                   { texture: {}, has_normals: false },                               undefined,   "replace",   false ],
    [ "plain color without NORMAL",               { has_normals: false },                                            undefined,   "replace",   false ],
] )( "Tiles3DScene draws a tile without PBR maps (%s) with a variant that matches its NORMAL", ( _label, tile, style, blend, has_normal ) => {
    const renderer = createRendererForRouting( style );
    renderer._style_applier._style_color_blend = blend;
    renderer._ensureMaterialsForCurrentMode();

    const material = renderer._categoryMaterial( renderer._tileCategory( tile ) );

    expect( material ).toBeDefined();
    expect( material._options.has_normal ).toBe( has_normal );
    expect( material._options.use_vertex_color ?? false ).toBe( !!tile.has_vertex_color );
} );


// glTF 2.0 3.7.2.1: COLOR_0 は基本色に掛かる線形の乗数で、baseColorTexture があっても効く。
// bits==0 のタイルは TILE_CATEGORY_DRAW_ORDER に載ったカテゴリだけが描かれるので、_drawTile を通して確かめる
test.each( [
    [ "lit",           { has_normals: true },  undefined, "replace",   true ],
    [ "unlit",         { has_normals: false }, undefined, "replace",   false ],
    [ "styled lit",    { has_normals: true },  {},        "highlight", true ],
    [ "styled unlit",  { has_normals: false }, {},        "mix",       false ],
] )( "Tiles3DScene draws a %s textured tile with COLOR_0 with a variant that samples both", ( _label, tile_normals, style, blend, has_normal ) => {
    const renderer = createRendererForRouting( style );
    renderer._style_applier._style_color_blend = blend;
    const drawn = [];
    renderer._drawTileGroup = ( _stage, material, tiles ) => drawn.push( { material, tiles } );
    renderer._style_applier.ensureStyleTexture = () => undefined;
    const tile = { texture: {}, has_vertex_color: true, ...tile_normals, material: {} };

    renderer._drawTile( { getRenderTarget: () => "SCENE" }, [ tile ] );

    expect( drawn ).toHaveLength( 1 );
    expect( drawn[0].tiles ).toEqual( [ tile ] );
    const options = drawn[0].material._options;
    expect( [ options.use_texture, options.use_vertex_color, options.has_normal, !!options.use_feature_style ] )
        .toEqual( [ true, true, has_normal, !!style ] );
} );


test( "the textured vertex color variant multiplies the texture, the factor and COLOR_0 in RGB and alpha", () => {
    const code = stripComments( preprocess( FRAG_SOURCE, [ "TEXTURE", "VERTEX_COLOR", "HAS_NORMAL", "ATMOSPHERE_OFF" ] ) );
    const order = [
        "vec4 color = u_base_color;",
        "color.rgb *= pow( base_tex.rgb, vec3( 2.2 ) );",
        "color.a   *= u_ignore_texture_alpha > 0.5 ? 1.0 : base_tex.a;",
        "color.rgb *= v_vertex_color.rgb;",
        "color.a   *= u_ignore_texture_alpha > 0.5 ? 1.0 : v_vertex_color.a;",
    ].map( line => code.indexOf( line ) );
    expect( order.every( i => i >= 0 ) ).toBe( true );
    expect( [ ...order ].sort( ( a, b ) => a - b ) ).toEqual( order );
} );


// NORMAL の無い primitive は、テクスチャ・頂点色の有無によらず同じ規則でライティングモードに従う (AUTO なら SIMPLE)。
// KHR_materials_unlit の primitive も、テクスチャ付きと同じく NORMAL の無い primitive として扱う。境界箱の表示だけは OFF
test.each( [
    [ AtmosphereLightingMode.AUTO,     AtmosphereLightingMode.SIMPLE ],
    [ AtmosphereLightingMode.SIMPLE,   AtmosphereLightingMode.SIMPLE ],
    [ AtmosphereLightingMode.PHYSICAL, AtmosphereLightingMode.SIMPLE ],
    [ AtmosphereLightingMode.OFF,      AtmosphereLightingMode.OFF ],
] )( "Tiles3DScene lights a plain tile without NORMAL like a textured one under mode %s", ( atm_mode, expected ) => {
    const renderer = createRendererForRouting( undefined );
    renderer._atm_mode = atm_mode;
    renderer._ensureMaterialsForCurrentMode();

    const modeOf = ( tile ) => renderer._categoryMaterial( renderer._tileCategory( tile ) )._options.atmosphere_lighting_mode;
    const pbrModeOf = ( tile ) => [ ...renderer._pushPbrTile( undefined, tile, PbrShaderBit.FACTORS ).values() ][0].material._options.atmosphere_lighting_mode;

    const textured = { texture: {}, has_normals: false, material: {} };
    expect( modeOf( textured ) ).toBe( expected );
    for ( const tile of [ { has_normals: false, material: {} }, { has_normals: true, material: { unlit: true } } ] ) {
        expect( modeOf( tile ) ).toBe( modeOf( textured ) );
        expect( pbrModeOf( tile ) ).toBe( pbrModeOf( textured ) );
    }

    expect( renderer._box_material._options.atmosphere_lighting_mode ).toBe( AtmosphereLightingMode.OFF );
} );


test( "Tiles3DScene keeps a styled PBR tile on the feature style variant", () => {
    const renderer = createRendererForRouting( {} );
    const bits = PbrShaderBit.NORMAL_MAP | PbrShaderBit.FACTORS;
    const tile = { texture: {}, has_normals: true, feature_count: 2, get_feature_properties: () => ( {} ), material: {} };

    const groups = renderer._pushPbrTile( undefined, tile, bits );
    const group = groups.get( `styled_${bits}` );

    expect( group.is_styled ).toBe( true );
    expect( group.material._options.use_feature_style ).toBe( true );
    expect( group.material._options.use_texture ).toBe( false );
} );


// 元の色を残す合成方法では、styled でもテクスチャ・頂点色を引く variant に入る。
// variant の選び方は描画の直前に決まる内部状態で、公開 API からは観測できないので private を見る
test.each( [
    [ "styledTexture_highlight",      "highlight", { texture: {}, has_normals: true },  { use_texture: true } ],
    [ "styledTextureUnlit_highlight", "highlight", { texture: {}, has_normals: false }, { use_texture: true } ],
    [ "styledTextureVertexColor_mix", "mix",       { texture: {}, has_vertex_color: true, has_normals: true }, { use_texture: true, use_vertex_color: true } ],
    [ "styledTextureVertexColorUnlit_highlight", "highlight", { texture: {}, has_vertex_color: true, has_normals: false }, { use_texture: true, use_vertex_color: true } ],
    [ "styledVertexColor_highlight",  "highlight", { has_vertex_color: true, has_normals: true }, { use_vertex_color: true } ],
    [ "styledTexture_mix",            "mix",       { texture: {}, has_normals: true },  { use_texture: true } ],
    [ "styled_highlight",             "highlight", { has_normals: true },               {} ],
] )( "Tiles3DScene routes a styled PBR tile to %s when the style keeps the base color", ( name, blend, tile, expected ) => {
    const renderer = createRendererForRouting( {} );
    renderer._style_applier._style_color_blend = blend;
    const bits = PbrShaderBit.FACTORS;

    const groups = renderer._pushPbrTile( undefined, { ...tile, feature_count: 2, get_feature_properties: () => ( {} ), material: {} }, bits );
    const options = groups.get( `${name}_${bits}` ).material._options;

    expect( [ options.use_feature_style, options.style_color_blend,
              options.use_texture ?? false, options.use_vertex_color ?? false ] )
        .toEqual( [ true, blend, expected.use_texture ?? false, expected.use_vertex_color ?? false ] );
} );


test( "Tiles3DScene reuses one material per map configuration", () => {
    const renderer = createRendererForRouting( undefined );
    const bits = PbrShaderBit.NORMAL_MAP | PbrShaderBit.FACTORS;
    const tile = () => ( { texture: {}, has_normals: true, material: {} } );

    let groups = renderer._pushPbrTile( undefined, tile(), bits );
    groups = renderer._pushPbrTile( groups, tile(), bits );
    groups = renderer._pushPbrTile( groups, tile(), bits | PbrShaderBit.OCCLUSION_MAP );

    expect( groups.size ).toBe( 2 );
    expect( groups.get( `texture_${bits}` ).tiles ).toHaveLength( 2 );
} );


// --- 5. シェーダーの前処理結果 ----------------------------------------
// PBR 拡張を持たないタイルで有効になるトークン列に PBR のものが無いことを、前処理結果で確かめる。

const FRAG_SOURCE = fs.readFileSync(
    path.resolve( __dirname, "../src/shader/tiles3d_basic.frag" ), "utf8" );
// 鏡面 BRDF の共有部品 (D / V / Fresnel / split-sum の近似)。式の検査はこちらを見る
const BRDF_SOURCE = fs.readFileSync( path.join( __dirname, "..", "src", "shader", "common", "pbr_brdf.glsl" ), "utf8" );

const VERT_SOURCE = fs.readFileSync(
    path.resolve( __dirname, "../src/shader/tiles3d_basic.vert" ), "utf8" );


/** GLSL の #ifdef / #if / #elif / #else / #endif / #define (オブジェクト形式) を評価する */
function preprocess( source, define_names )
{
    const defines = new Map( define_names.map( name => [name, ""] ) );
    const stack = [];
    const out = [];
    const active = () => stack.every( frame => frame.on );

    for ( const line of source.split( "\n" ) ) {
        const directive = line.match( /^\s*#\s*(ifdef|ifndef|if|elif|else|endif|define)\b\s*(.*)$/ );
        if ( !directive ) {
            if ( active() ) out.push( expandMacros( line, defines ) );
            continue;
        }

        const [ , kind, rest ] = directive;
        if ( kind === "ifdef" || kind === "ifndef" || kind === "if" ) {
            const on = kind === "ifdef"  ? defines.has( rest.trim() )
                     : kind === "ifndef" ? !defines.has( rest.trim() )
                     : evalCondition( rest, defines );
            stack.push( { on, taken: on } );
        }
        else if ( kind === "elif" ) {
            const frame = stack[stack.length - 1];
            frame.on = !frame.taken && evalCondition( rest, defines );
            frame.taken = frame.taken || frame.on;
        }
        else if ( kind === "else" ) {
            const frame = stack[stack.length - 1];
            frame.on = !frame.taken;
            frame.taken = true;
        }
        else if ( kind === "endif" ) {
            stack.pop();
        }
        else if ( active() ) {
            const [ , name, body ] = rest.match( /^(\w+)\s*(.*)$/ );
            defines.set( name, body );
        }
    }

    expect( stack ).toHaveLength( 0 );   // #endif の対応漏れ
    return out.join( "\n" );
}


/** 本体を持つマクロだけ展開する (値なしの機能フラグは置換しない) */
function expandMacros( line, defines )
{
    let text = line;
    for ( let i = 0; i < 4; ++i ) {
        let changed = false;
        for ( const [name, body] of defines ) {
            if ( body === "" ) continue;
            const re = new RegExp( `\\b${name}\\b`, "g" );
            if ( re.test( text ) ) {
                text = text.replace( re, body );
                changed = true;
            }
        }
        if ( !changed ) break;
    }
    return text;
}


function evalCondition( expression, defines )
{
    const replaced = expression
        .replace( /defined\s*\(\s*(\w+)\s*\)/g, ( _m, name ) => ( defines.has( name ) ? "true" : "false" ) )
        .replace( /defined\s+(\w+)/g, ( _m, name ) => ( defines.has( name ) ? "true" : "false" ) );

    expect( replaced ).toMatch( /^[\s()!&|truefals]*$/ );   // 対応していない式を黙って通さない
    // eslint-disable-next-line no-new-func
    return new Function( `return ( ${replaced} );` )();
}


function stripComments( source )
{
    return source.replace( /\/\/.*$/gm, "" );
}


// PBR 拡張を持たないタイルで PBR のコードが 1 行も残らないこと
test.each( [
    ["OFF",      ["TEXTURE", "HAS_NORMAL", "ATMOSPHERE_OFF"]],
    ["SIMPLE",   ["TEXTURE", "HAS_NORMAL", "ATMOSPHERE_SIMPLE"]],
    ["PHYSICAL", ["TEXTURE", "HAS_NORMAL"]],
    ["unlit",    ["TEXTURE", "ATMOSPHERE_SIMPLE"]],
] )( "the %s variant without PBR bits preprocesses to code with no PBR tokens", ( _name, defines ) => {
    const code = stripComments( preprocess( FRAG_SOURCE, defines ) );

    for ( const name of [
        "u_metallic", "u_roughness", "u_emissive", "u_normal_scale", "u_occlusion_strength",
        "u_metallic_roughness_map", "u_normal_map", "u_occlusion_map", "u_emissive_map",
        "_uv_xform", "_uv_offset",
        "tiles3d_transformUV", "tiles3d_shadingNormal", "tiles3d_shading_normal",
        "tiles3d_occlusion", "tiles3d_metallicRoughness", "tiles3d_pbrAlbedo",
        "tiles3d_envBRDF", "tiles3d_iblGGXFresnel",
        "tiles3d_emissive", "TILES3D_",
        "pbr_ambient_albedo", "pbr_direct_albedo", "tiles3d_direct_excess",
    ] ) {
        expect( code ).not.toContain( name );
    }

    // テクスチャの取り込みはマクロ経由でも展開後は同じ字面。
    // baseColorTexture だけを sRGB として decode する (glTF 2.0: factor と COLOR_0 は線形)。
    expect( code ).toContain( "vec4 base_tex = texture( u_teximage, v_texcoord );" );
    expect( code ).toContain( "color.rgb *= pow( base_tex.rgb, vec3( 2.2 ) );" );
    if ( defines.includes( "HAS_NORMAL" ) ) {
        // 固定ライティングは b3d_basic.frag と同じ定数光源の式
        expect( code ).toContain( "vec3 normal = normalize( u_gocs_to_view_rot * tiles3d_facingNormal( normalize( v_gocs_normal ) ) );" );
        expect( code ).toContain( "float dlit = normal.z * MAPRAY_OFF_LIGHT_SHARE * shadow_vis + MAPRAY_OFF_AMBIENT_SHARE;" );
    }
    if ( !defines.includes( "ATMOSPHERE_OFF" ) ) {
        // 大気の経路はマクロ展開後に頂点法線 (裏面では反転)、法線が無ければ天頂の字面になる。
        expect( code ).toContain( defines.includes( "HAS_NORMAL" )
            ? "vec3 normal_gocs = tiles3d_facingNormal( normalize( v_gocs_normal ) );"
            : "vec3 normal_gocs = normalize( v_gocs_position );" );
    }
} );


test( "the PBR variants actually sample every map and use every factor", () => {
    const code = stripComments( preprocess( FRAG_SOURCE, [
        "TEXTURE", "HAS_NORMAL", "ATMOSPHERE_OFF",
        "METALLIC_ROUGHNESS_MAP", "NORMAL_MAP", "OCCLUSION_MAP", "EMISSIVE_MAP", "PBR_FACTORS",
    ] ) );

    // マップの fetch
    expect( code ).toContain( "texture( u_metallic_roughness_map, v_texcoord )" );
    expect( code ).toContain( "texture( u_normal_map, v_texcoord )" );
    expect( code ).toContain( "texture( u_occlusion_map, v_texcoord )" );
    expect( code ).toContain( "texture( u_emissive_map, v_texcoord )" );

    // 係数
    expect( code ).toContain( "vec2 mr = vec2( u_metallic, u_roughness );" );
    expect( code ).toContain( "sampled.xy *= u_normal_scale;" );
    expect( code ).toContain( "u_occlusion_strength" );
    expect( code ).toContain( "vec3 emissive = u_emissive;" );

    // 消費側: 法線は 1 度だけ計算して共有し、遮蔽と自己発光は結果へ反映する
    expect( code ).toContain( "tiles3d_shading_normal = tiles3d_shadingNormal();" );
    expect( code ).toContain( "dlit *= tiles3d_occlusion();" );
    expect( code ).toContain( "vec3 emissive = tiles3d_emissive();" );
    expect( code ).toContain( "return mapray_display_to_scene( display * dlit, albedo_linear * dlit, u_inv_ldr_exposure ) + additive;" );
    expect( code ).toContain( "vec3 additive = emissive;" );
    expect( code ).toContain( "tiles3d_pbrAlbedo( albedo_linear, tiles3d_shading_normal, metallic_roughness," );
} );


test( "a texture with a UV1 define samples TEXCOORD_1, with or without the UV transform", () => {
    const code = stripComments( preprocess( FRAG_SOURCE, [
        "TEXTURE", "HAS_NORMAL", "ATMOSPHERE_OFF", "PBR_FACTORS",
        "METALLIC_ROUGHNESS_MAP", "NORMAL_MAP", "OCCLUSION_MAP", "EMISSIVE_MAP",
        "BASE_COLOR_UV1", "OCCLUSION_UV1",
    ] ) );
    expect( code ).toContain( "in vec2 v_texcoord1;" );
    expect( code ).toContain( "texture( u_teximage, v_texcoord1 )" );
    expect( code ).toContain( "texture( u_occlusion_map, v_texcoord1 )" );
    expect( code ).toContain( "texture( u_metallic_roughness_map, v_texcoord )" );
    expect( code ).toContain( "texture( u_normal_map, v_texcoord )" );
    expect( code ).toContain( "texture( u_emissive_map, v_texcoord )" );

    const transformed = stripComments( preprocess( FRAG_SOURCE, [
        "TEXTURE", "HAS_NORMAL", "ATMOSPHERE_OFF", "PBR_FACTORS",
        "NORMAL_MAP", "EMISSIVE_MAP", "TEXTURE_TRANSFORM", "NORMAL_UV1", "EMISSIVE_UV1",
    ] ) );
    expect( transformed ).toContain( "texture( u_teximage, tiles3d_transformUV( v_texcoord, u_base_color_uv_xform, u_base_color_uv_offset ) )" );
    expect( transformed ).toContain( "dFdx( tiles3d_transformUV( v_texcoord1, u_normal_uv_xform, u_normal_uv_offset ) )" );
    expect( transformed ).toContain( "texture( u_emissive_map, tiles3d_transformUV( v_texcoord1, u_emissive_uv_xform, u_emissive_uv_offset ) )" );

    const vert = stripComments( preprocess( VERT_SOURCE, [ "TEXTURE", "OCCLUSION_MAP", "OCCLUSION_UV1" ] ) );
    expect( vert ).toContain( "in vec2 a_texcoord1;" );
    expect( vert ).toContain( "v_texcoord1 = a_texcoord1;" );
    expect( stripComments( preprocess( VERT_SOURCE, [ "TEXTURE" ] ) ) ).not.toContain( "texcoord1" );
} );


test.each( [
    [ PbrShaderBit.BASE_COLOR_UV1,         "BASE_COLOR_UV1" ],
    [ PbrShaderBit.METALLIC_ROUGHNESS_MAP | PbrShaderBit.METALLIC_ROUGHNESS_UV1, "METALLIC_ROUGHNESS_UV1" ],
    [ PbrShaderBit.NORMAL_MAP | PbrShaderBit.NORMAL_UV1,                         "NORMAL_UV1" ],
    [ PbrShaderBit.OCCLUSION_MAP | PbrShaderBit.OCCLUSION_UV1,                   "OCCLUSION_UV1" ],
    [ PbrShaderBit.EMISSIVE_MAP | PbrShaderBit.EMISSIVE_UV1,                     "EMISSIVE_UV1" ],
] )( "Tiles3DMaterial defines the UV1 flag for shader bits %i", ( bits, define ) => {
    const source = createTileMaterial( { use_texture: true, has_normal: true, pbr_bits: bits } ).source;
    expect( source ).toContain( `#define ${define}\n` );
    expect( source.match( /#define \w+_UV1\n/g ) ).toEqual( [ `#define ${define}\n` ] );
} );


test( "TEXTURE_TRANSFORM routes every map through the UV transform", () => {
    const code = stripComments( preprocess( FRAG_SOURCE, [
        "TEXTURE", "HAS_NORMAL", "ATMOSPHERE_OFF",
        "NORMAL_MAP", "EMISSIVE_MAP", "TEXTURE_TRANSFORM", "PBR_FACTORS",
    ] ) );

    expect( code ).toContain( "texture( u_teximage, tiles3d_transformUV( v_texcoord, u_base_color_uv_xform, u_base_color_uv_offset ) )" );
    expect( code ).toContain( "texture( u_normal_map, tiles3d_transformUV( v_texcoord, u_normal_uv_xform, u_normal_uv_offset ) )" );
    expect( code ).toContain( "texture( u_emissive_map, tiles3d_transformUV( v_texcoord, u_emissive_uv_xform, u_emissive_uv_offset ) )" );

    // variant に無いマップの uniform は宣言しない
    expect( code ).not.toContain( "u_occlusion_uv_xform" );
    expect( code ).not.toContain( "u_metallic_roughness_uv_xform" );
} );


// 鏡面 BRDF は glTF 2.0 Appendix B "Sample Implementation (Informative)" の式そのままであること。
// 参照実装の出典は third_party/LICENSES.md に記載。
test( "the specular BRDF is the Appendix B GGX + Smith + Schlick formulation", () => {
    const code = stripComments( preprocess( FRAG_SOURCE, [
        "TEXTURE", "HAS_NORMAL", "ATMOSPHERE_OFF", "PBR_FACTORS",
    ] ) );

    // α = roughness²  ("Microfacet Surfaces": The mapping α = roughness^2)
    expect( code ).toContain( "float alpha = max( roughness * roughness, TILES3D_MIN_ALPHA );" );
    expect( code ).toContain( "float specular_brdf = mapray_V_GGX( alpha, NdotL, NdotV ) * mapray_D_GGX( alpha, NdotH );" );

    // D = α² / (π ((N·H)²(α²-1) + 1)²)、χ⁺(N·H): N·H <= 0 で D = 0  ("Specular BRDF")
    expect( BRDF_SOURCE ).toContain( "float denom = NdotH * NdotH * ( a2 - 1.0 ) + 1.0;" );
    expect( BRDF_SOURCE ).toContain( "return NdotH > 0.0 ? a2 / ( MAPRAY_PI * denom * denom ) : 0.0;" );

    // ν = 1 / (2 (|N·V|√(α²+(1-α²)(N·L)²) + |N·L|√(α²+(1-α²)(N·V)²)))  ("Specular BRDF")
    expect( BRDF_SOURCE ).toContain( "float gv  = NdotL * sqrt( NdotV * NdotV * ( 1.0 - a2 ) + a2 );" );
    expect( BRDF_SOURCE ).toContain( "float gl  = NdotV * sqrt( NdotL * NdotL * ( 1.0 - a2 ) + a2 );" );
    expect( BRDF_SOURCE ).toContain( "return sum > 0.0 ? 0.5 / sum : 0.0;" );

    // F = f0 + (1 - f0)(1 - |V·H|)^5、f90 = 1  ("Fresnel")
    expect( BRDF_SOURCE ).toContain( "float m  = 1.0 - VdotH;" );
    expect( BRDF_SOURCE ).toContain( "return f0 + ( vec3( f90 ) - f0 ) * ( m2 * m2 * m );" );
    expect( code ).toContain( "vec3  f_dielectric = mapray_F_schlick( vec3( TILES3D_DIELECTRIC_F0 ), 1.0, VdotH );" );
    expect( code ).toContain( "vec3  f_metal      = mapray_F_schlick( albedo_linear, 1.0, VdotH );" );
    // ior = 1.5 → f0 = 0.04  ("Metal BRDF and Dielectric BRDF")
    expect( code ).toContain( "const float TILES3D_DIELECTRIC_F0 = MAPRAY_DIELECTRIC_F0;" );
    expect( DIELECTRIC_F0 ).toBeCloseTo( 0.04, 12 );

    // diffuse_brdf = baseColor / π。実効 albedo は π 倍なので拡散側の 1/π は打ち消え、係数は (1-metallic)·(1-F) だけが残る。
    // 直射光を拡散項と鏡面項へ分けて返す (環境光は下の定環境 IBL のテスト)。
    expect( code ).toContain( "direct_albedo  = ( 1.0 - metallic ) * ( 1.0 - f_dielectric ) * albedo_linear" );
    expect( code ).toContain( "+ MAPRAY_PI * specular_brdf * mix( f_dielectric, f_metal, metallic );" );

    // (1 - roughness) による鏡面ゲートと Blinn-Phong の指数は glTF 2.0 の式に無いので出さない。
    // 環境光側の max( vec3( 1.0 - roughness ), f0 ) だけは環境光の Fresnel の式なので除く
    const punctual = code.replace( "max( vec3( 1.0 - roughness ), f0 )", "" );
    expect( punctual ).not.toContain( "( 1.0 - roughness )" );
    expect( code ).not.toContain( "pow( NdotH" );
    expect( code ).not.toContain( "2.0 / ( alpha * alpha ) - 2.0" );

    // 係数だけの variant では法線マップ由来の texture fetch を出さない
    expect( code ).not.toContain( "u_normal_map" );
} );


// 環境光は定数環境へ縮約した split-sum IBL であること (多重散乱項と環境 BRDF の解析フィットを含む)。
// 一様放射輝度 L の環境では getDiffuseLight = getIBLRadianceGGX = L に縮退し、合成が実効 albedo の式そのものになる。
test( "the environment term is the reference IBL reduced to a constant environment", () => {
    const code = stripComments( preprocess( FRAG_SOURCE, [
        "TEXTURE", "HAS_NORMAL", "ATMOSPHERE_OFF", "PBR_FACTORS",
    ] ) );

    // 合成: color = mix( mix( f_diffuse, f_specular, F_env(0.04) ), F_env(baseColor), metallic )
    // 定数環境では f_diffuse = baseColor·L、f_specular = L なので L を括り出せる。
    expect( code ).toContain( "vec3 f_env_dielectric = tiles3d_iblGGXFresnel( vec3( TILES3D_DIELECTRIC_F0 ), f_ab, NdotV, roughness );" );
    expect( code ).toContain( "vec3 f_env_metal      = tiles3d_iblGGXFresnel( albedo_linear, f_ab, NdotV, roughness );" );
    expect( code ).toContain( "ambient_albedo = mix( mix( albedo_linear, vec3( 1.0 ), f_env_dielectric ),\n                          f_env_metal, metallic );" );

    // getIBLGGXFresnel (specularWeight = 1) の各行
    expect( code ).toContain( "vec3  Fr     = max( vec3( 1.0 - roughness ), f0 ) - f0;" );
    expect( code ).toContain( "vec3  k_S    = f0 + Fr * pow( 1.0 - NdotV, MAPRAY_SCHLICK_EXPONENT );" );
    expect( code ).toContain( "vec3  FssEss = k_S * f_ab.x + f_ab.y;" );
    expect( code ).toContain( "float Ems    = 1.0 - ( f_ab.x + f_ab.y );" );
    expect( code ).toContain( "vec3  F_avg  = f0 + ( 1.0 - f0 ) * MAPRAY_FRESNEL_HEMISPHERE_AVERAGE;" );
    expect( FRESNEL_HEMISPHERE_AVERAGE * 21 ).toBeCloseTo( 1, 12 );
    expect( code ).toContain( "vec3  FmsEms = Ems * FssEss * F_avg / ( 1.0 - F_avg * Ems );" );
    expect( code ).toContain( "return FssEss + FmsEms;" );

    // LUT テクスチャの代わりに解析フィット (共有部品) を引き、grazing の A<0 / B>1 を丸める
    expect( BRDF_SOURCE ).toContain( "float a004 = min( r.x * r.x, exp2( MAPRAY_ENV_BRDF_APPROX_NDOTV_EXP * NdotV ) ) * r.x + r.y;" );
    expect( ENV_BRDF_APPROX_NDOTV_EXP ).toBe( -9.28 );
    expect( BRDF_SOURCE ).toContain( "return clamp( MAPRAY_ENV_BRDF_APPROX_AB_SCALE * a004 + r.zw, 0.0, 1.0 );" );
    expect( code ).toContain( "return clamp( mapray_env_brdf_approx( NdotV, roughness ), 0.0, 1.0 );" );
    expect( ENV_BRDF_APPROX_AB_SCALE ).toEqual( [ -1.04, 1.04 ] );
} );


// 縮約の条件 F_env(f0=1) = 1 は、解析フィットが A + B = 1 - 0.55·roughness を満たすことから従う
test( "the environment BRDF fit keeps A + B independent of NdotV so a white metal reflects all of it", () => {
    const fit = BRDF_SOURCE.slice( BRDF_SOURCE.indexOf( "vec2 mapray_env_brdf_approx" ) );
    // 係数は ShaderConstants の 1 箇所 (シェーダへは MAPRAY_ENV_BRDF_APPROX_C0 / C1 で入る)。
    expect( fit ).toMatch( /roughness \* MAPRAY_ENV_BRDF_APPROX_C0 \+ MAPRAY_ENV_BRDF_APPROX_C1/ );
    const LC = ( () => {
        const ts = require( "typescript" );
        const src = fs.readFileSync( path.join( __dirname, "..", "src", "ShaderConstants.ts" ), "utf8" );
        const js = ts.transpileModule( src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } } ).outputText;
        const module = { exports: {} };
        new Function( "module", "exports", js )( module, module.exports );
        return module.exports;
    } )();
    const c0 = [ ...LC.ENV_BRDF_APPROX_C0 ];
    const c1 = [ ...LC.ENV_BRDF_APPROX_C1 ];
    // (A, B) へ写す係数も ShaderConstants から
    expect( fit ).toMatch( /MAPRAY_ENV_BRDF_APPROX_AB_SCALE \* a004/ );
    const [ scale_a, scale_b ] = LC.ENV_BRDF_APPROX_AB_SCALE;

    // A + B から a004 (= NdotV 依存の全部) が消える
    expect( scale_a + scale_b ).toBeCloseTo( 0, 12 );
    // A + B = (c1.z + c1.w) + (c0.z + c0.w)·roughness = 1 - 0.55·roughness
    expect( c1[2] + c1[3] ).toBeCloseTo( 1.0, 12 );
    expect( c0[2] + c0[3] ).toBeCloseTo( -0.55, 12 );

    // f0 = 1 では Fr = 0 → k_S = 1 → FssEss = A + B、F_avg = 1、
    // FmsEms = (1-(A+B))·(A+B)/(A+B) = 1-(A+B) となり和は恒等に 1。
    const fEnv = ( f0, NdotV, roughness ) => {
        const r = c0.map( ( v, i ) => roughness * v + c1[i] );
        const a004 = Math.min( r[0] * r[0], 2 ** ( -9.28 * NdotV ) ) * r[0] + r[1];
        const ab = [ scale_a * a004 + r[2], scale_b * a004 + r[3] ]
            .map( v => Math.min( Math.max( v, 0 ), 1 ) );
        const k_S = f0 + ( Math.max( 1 - roughness, f0 ) - f0 ) * ( 1 - NdotV ) ** 5;
        const FssEss = k_S * ab[0] + ab[1];
        const Ems = 1 - ( ab[0] + ab[1] );
        const F_avg = f0 + ( 1 - f0 ) / 21;
        return FssEss + Ems * FssEss * F_avg / ( 1 - F_avg * Ems );
    };

    for ( const roughness of [0, 0.3, 0.5, 1] ) {
        for ( const NdotV of [0.05, 0.3, 0.5, 0.7, 1] ) {
            expect( fEnv( 1, NdotV, roughness ) ).toBeCloseTo( 1.0, 6 );
            // 誘電体も入射エネルギーは超えない
            expect( fEnv( 0.04, NdotV, roughness ) ).toBeGreaterThan( 0.0 );
            expect( fEnv( 0.04, NdotV, roughness ) ).toBeLessThanOrEqual( 1.0 );
            // 正面付近の誘電体は環境光の 2 割未満しか鏡面で返さない
            // (= 拡散が支配的。ここが大きいと誘電体の絵が環境光で白む)
            if ( NdotV >= 0.5 ) {
                expect( fEnv( 0.04, NdotV, roughness ) ).toBeLessThan( 0.2 );
            }
        }
    }

    // grazing 側では Fresnel が 1 へ漸近する (鏡面に近い面のリム反射)
    expect( fEnv( 0.04, 0.05, 0.0 ) ).toBeGreaterThan( 0.8 );
} );


// 鏡面ローブと Fresnel による拡散の減衰は直射 (太陽と月) の項だけに掛ける。環境光へ掛けると太陽の当たらない面に鏡面が乗り、grazing 角で白く飛ぶ。
// OFF (固定ライティング) は太陽の項を持たないので、鏡面も Fresnel も掛けない (B3D と同じ)。
test.each( [
    ["SIMPLE",   ["TEXTURE", "HAS_NORMAL", "ATMOSPHERE_SIMPLE", "PBR_FACTORS"],
     "out_color += mapray_lambert( tiles3d_direct_excess, e_direct );"],
    ["PHYSICAL", ["TEXTURE", "HAS_NORMAL", "PBR_FACTORS"],
     "out_color += mapray_lambert( tiles3d_direct_excess, e_direct );"],
] )( "the %s path applies the direct-light-only albedo to the direct irradiance", ( _name, defines, expected ) => {
    const code = stripComments( preprocess( FRAG_SOURCE, defines ) );
    expect( code ).toContain( expected );
    // 拡散側は変調項の全体 (直射 + 環境光) に掛かる
    expect( code ).toContain( "tiles3d_pbrAlbedo( albedo_linear, tiles3d_shading_normal, metallic_roughness,\n                            pbr_ambient_albedo, pbr_direct_albedo );" );
    expect( code ).toContain( "albedo_linear              = pbr_ambient_albedo;" );
    expect( code ).toContain( "tiles3d_direct_excess = pbr_direct_albedo - pbr_ambient_albedo;" );
} );


// SIMPLE と PHYSICAL の差は空気遠近の合成だけ (明るさの尺度は共通の mapray_irradiance / mapray_lambert)。
test.each( [
    ["SIMPLE",              ["TEXTURE", "HAS_NORMAL", "ATMOSPHERE_SIMPLE"], false],
    ["SIMPLE without NORMAL", ["TEXTURE", "ATMOSPHERE_SIMPLE"],             false],
    ["PHYSICAL",            ["TEXTURE", "HAS_NORMAL"],                      true],
] )( "the %s path lights with the shared irradiance and composes the aerial perspective only in PHYSICAL", ( _name, defines, with_ap ) => {
    const code = stripComments( preprocess( FRAG_SOURCE, defines ) );
    expect( code ).toContain( "MaprayIrradiance E = mapray_irradiance( normal_gocs, v_gocs_position );" );
    expect( code ).toContain( "out_color = mapray_lambert( albedo_linear, e_direct + e_sky );" );
    expect( code.includes( "out_color = mapray_atmosphere_compose_AP_linear( out_color, v_gocs_position );" ) ).toBe( with_ap );
    expect( code ).not.toContain( "midday" );
} );


// スタイルの色の合成方法。HIGHLIGHT / MIX はテクスチャ等を掛けた元の色を残し、REPLACE は置き換える
test.each( [
    [ "replace",   [],                            "color = vec4( style_rgb, feature_style.a );" ],
    [ "highlight", [ "FEATURE_STYLE_HIGHLIGHT" ], "color = vec4( color.rgb * style_rgb, color.a * feature_style.a );" ],
    [ "mix",       [ "FEATURE_STYLE_MIX" ],       "color = vec4( mix( color.rgb, style_rgb, u_style_blend_amount ), color.a * feature_style.a );" ],
] )( "the %s style color blend writes the expected color expression", ( _name, blend_defines, expected ) => {
    const code = stripComments( preprocess( FRAG_SOURCE, [ "TEXTURE", "HAS_NORMAL", "FEATURE_STYLE", ...blend_defines ] ) );

    const assignments = code.split( "\n" ).filter( line => /^\s*color = vec4\(/.test( line ) ).map( line => line.trim() );
    expect( assignments ).toEqual( [ expected ] );
} );


test( "the style color blend keeps the texture sampled before the style is applied", () => {
    const code = stripComments( preprocess( FRAG_SOURCE, [ "TEXTURE", "HAS_NORMAL", "FEATURE_STYLE", "FEATURE_STYLE_HIGHLIGHT" ] ) );

    const sample = code.indexOf( "color.rgb *= pow( base_tex.rgb, vec3( 2.2 ) );" );
    const blend  = code.indexOf( "color = vec4( color.rgb * style_rgb" );
    expect( sample ).toBeGreaterThanOrEqual( 0 );
    expect( blend ).toBeGreaterThan( sample );
} );


// PHYSICAL の直射項は共通の照度の部品から空の項を外して作る (V_sky = 0)。影は焼いた光源の直射にだけ掛かり、
// 遮蔽 (occlusion) は空の光にだけ掛かる。透過率の再取得は無い (mapray_irradiance の 1 回だけ)。
test( "the PHYSICAL direct term is the sun and moon irradiance with the sky term removed, each with its own visibility", () => {
    const code = stripComments( preprocess( FRAG_SOURCE, [ "TEXTURE", "HAS_NORMAL", "PBR_FACTORS", "OCCLUSION_MAP" ] ) );
    expect( code ).toContain( "vec3 e_direct = mapray_shadowed_irradiance( E, csm_vis, 0.0 );" );
    expect( code ).toContain( "float sky_vis = tiles3d_occlusion();" );
    expect( code ).toContain( "vec3 e_sky    = E.sky * sky_vis;" );
    expect( code ).not.toContain( "mapray_atmosphere_T_to_top" );
    expect( code ).not.toContain( "mapray_atmosphere_ambient(" );

    const source = fs.readFileSync(
        path.resolve( __dirname, "../src/shader/common/atmosphere_ground.glsl" ), "utf8" );
    expect( source ).toContain( "    return E.sun  * mix( 1.0, V_shadow, u_shadow_light_select.x )\n"
                              + "         + E.moon * mix( 1.0, V_shadow, u_shadow_light_select.y )\n"
                              + "         + E.sky  * V_sky;" );
    expect( source ).toContain( "return ( albedo_linear / MAPRAY_PI ) * irradiance * u_ground_exposure;" );
} );


// 法線を持たないメッシュ (Google PRT 等) では微小面の向きが決まらず鏡面ローブが落ちる
test( "a mesh without normals reduces to the diffuse lobe scaled by 1 - metallic", () => {
    const code = stripComments( preprocess( FRAG_SOURCE, [
        "TEXTURE", "ATMOSPHERE_SIMPLE", "PBR_FACTORS",
    ] ) );

    expect( code ).toContain( "albedo_linear *= 1.0 - metallic_roughness.x;" );
    // 鏡面側は 1 行も残らない。環境光の split-sum も N·V を要求するので出ない
    expect( code ).not.toContain( "tiles3d_pbrAlbedo" );
    expect( code ).not.toContain( "tiles3d_iblGGXFresnel" );
    expect( code ).not.toContain( "tiles3d_envBRDF" );
    expect( code ).not.toContain( "u_lut_camera_position" );
} );


// base color テクスチャが無くてもマップがあれば TEXCOORD_0 の varying が要る。
// ここが抜けると法線マップだけのマテリアルでシェーダーがリンクできない。
test( "a map without a base color texture still declares the texcoord varying", () => {
    const defines = ["HAS_NORMAL", "ATMOSPHERE_OFF", "NORMAL_MAP", "PBR_FACTORS"];

    const frag = stripComments( preprocess( FRAG_SOURCE, defines ) );
    expect( frag ).toContain( "in vec2 v_texcoord;" );
    expect( frag ).toContain( "texture( u_normal_map, v_texcoord )" );
    // base color テクスチャは無いので sampler も fetch も出さない
    expect( frag ).not.toContain( "uniform sampler2D u_teximage;" );
    expect( frag ).not.toContain( "u_teximage," );

    const vert = stripComments( preprocess( VERT_SOURCE, defines ) );
    expect( vert ).toContain( "out vec2 v_texcoord;" );
    expect( vert ).toContain( "v_texcoord = a_texcoord;" );
} );


test( "the vertex shader without PBR bits emits only the base color texcoord varying", () => {
    const with_texture = stripComments( preprocess( VERT_SOURCE, ["TEXTURE", "HAS_NORMAL"] ) );
    expect( with_texture ).toContain( "out vec2 v_texcoord;" );
    expect( with_texture ).toContain( "v_texcoord = a_texcoord;" );
    expect( with_texture ).not.toContain( "TILES3D_" );

    const without = stripComments( preprocess( VERT_SOURCE, ["HAS_NORMAL"] ) );
    expect( without ).not.toContain( "v_texcoord" );
} );


// --- 6. draco の非インデックスジオメトリ --------------------

// wasm は jest で動かないため decoder はモック
function createDracoContext( gjson, decoded_indices = new Uint32Array( [0, 1, 2] ) )
{
    const ctx = Object.create( Context.prototype );
    ctx._gjson = gjson;
    ctx._binaries = [ new ArrayBuffer( 64 ) ];
    ctx._draco_decoder = {
        createGeometry: () => ( {} ),
        numPoints: () => 1,
        decodeVertexAttribute: () => new Float32Array( [0, 0, 0] ).buffer,
        decodeIndices: () => decoded_indices.buffer,
        destroyResource: () => { ctx.destroyed = ( ctx.destroyed ?? 0 ) + 1; },
    };
    return ctx;
}


test( "Context._decompressDracoBuffer skips the index rewrite for non-indexed draco geometry", () => {
    // draco は非インデックスジオメトリも表現できる。primitive.indices が無い場合に
    // accessors[undefined] へ代入すると TypeError になり、タイル 1 個で読み込みが止まる。
    const gjson = {
        bufferViews: [ { buffer: 0, byteLength: 16 } ],
        accessors: [ { componentType: 5126, type: "VEC3", count: 1 } ],
        meshes: [ {
            primitives: [ {
                mode: 4,
                attributes: { POSITION: 0 },
                extensions: { KHR_draco_mesh_compression: { bufferView: 0, attributes: { POSITION: 0 } } },
            } ],
        } ],
    };
    const ctx = createDracoContext( gjson );

    expect( () => ctx._decompressDracoBuffer() ).not.toThrow();

    // 頂点属性は書き換わる。インデックス用の bufferView は増えない
    expect( gjson.accessors[0].bufferView ).toBe( 1 );
    expect( gjson.bufferViews ).toHaveLength( 2 );
    // geometry は必ず解放する (飛ばしても wasm リソースを漏らさない)
    expect( ctx.destroyed ).toBe( 1 );
} );


test( "Context._decompressDracoBuffer rewrites the index accessor when indices exist", () => {
    const gjson = {
        bufferViews: [ { buffer: 0, byteLength: 16 } ],
        accessors: [
            { componentType: 5126, type: "VEC3", count: 1 },
            { componentType: 5123, type: "SCALAR", count: 3 },
        ],
        meshes: [ {
            primitives: [ {
                mode: 4,
                indices: 1,
                attributes: { POSITION: 0 },
                extensions: { KHR_draco_mesh_compression: { bufferView: 0, attributes: { POSITION: 0 } } },
            } ],
        } ],
    };
    const ctx = createDracoContext( gjson );

    ctx._decompressDracoBuffer();

    expect( gjson.accessors[1].componentType ).toBe( 5125 );
    expect( gjson.accessors[1].bufferView ).toBe( 2 );
    expect( gjson.bufferViews ).toHaveLength( 3 );
} );


// KHR_texture_transform を読むのは 3D Tiles の消費側だけなので、ローダー既定に入れるとモデルエンティティの経路が
// 必須拡張を拒否しなくなる (glTF 2.0 の extensionsRequired)。消費側が supported_extensions で申告する
test( "Context does not claim KHR_texture_transform by default; the caller declares it", () => {
    const ctx = Object.create( Context.prototype );
    ctx._supported_extensions = [];
    expect( ctx._getSupportedExtensionNames().has( "KHR_texture_transform" ) ).toBe( false );
    expect( ctx._getSupportedExtensionNames().has( "KHR_draco_mesh_compression" ) ).toBe( true );

    ctx._supported_extensions = [ "KHR_texture_transform" ];
    expect( ctx._getSupportedExtensionNames().has( "KHR_texture_transform" ) ).toBe( true );
} );


// glTF 2.0 は baseColorFactor と COLOR_0 を線形、baseColorTexture を sRGB と定める。一括で pow(2.2) を掛けると PLATEAU の頂点色 0.8 が 0.61 に沈む。
test( "3D Tiles decodes only the base color texture from sRGB", () => {
    const code = stripComments( preprocess( FRAG_SOURCE, [ "TEXTURE", "VERTEX_COLOR", "HAS_NORMAL" ] ) );

    // テクスチャだけを decode する
    expect( code ).toContain( "color.rgb *= pow( base_tex.rgb, vec3( 2.2 ) );" );
    // 線形値はそのまま掛ける
    expect( code ).toContain( "color.rgb *= v_vertex_color.rgb;" );
    // 積にまとめて decode しない
    expect( code ).not.toMatch( /albedo_linear\s*=\s*pow\(\s*color\.rgb/ );
    expect( code ).toContain( "vec3 albedo_linear = color.rgb;" );
} );


// glTF の OPAQUE は描画結果を完全に不透明にし、アルファを無視する。MASK と BLEND はテクスチャのアルファを使う
test.each( [
    [ "OPAQUE", 1 ],
    [ "MASK",   0 ],
    [ "BLEND",  0 ],
] )( "Tiles3DMaterial ignores the texture alpha only for alphaMode %s = %d", ( alpha_mode, expected ) => {
    const { material } = createTileMaterial( { use_texture: true, has_normal: true } );

    const { values: floats } = captureDrawUniforms( material );

    material.setPrimitiveMaterial( { base_color: [1, 1, 1, 1], alpha_mode, alpha_cutoff: 0.5, double_sided: false } );

    expect( floats.u_ignore_texture_alpha ).toBe( expected );
} );


// 構築子のコンパイルの例外でフックの失敗を知るので、構築子のプログラムは描くプログラムと同じ GLSL でなければならない
// フックのコンパイルは描くときのパイプラインの検証 (Material.isPipelineReady) で走る。構築子でも作ると、同じフックを 2 度コンパイルする
test( "a 3D Tiles material with a hook compiles and links no GL program, and its pipeline descriptor carries the hook", () => {
    const stub = createGLStub();
    const hook = new MaterialHook( { fragment_glsl: "void material( inout MaterialInputs m ) { m.baseColor.rgb = vec3( 1.0 ); }",
                                     vertex_glsl:   "void materialVertex( inout VertexInputs v ) { v.position.z += 1.0; }" } );
    const material = new Tiles3DMaterial( createGLEnvStub( stub ), { has_normal: true, hook } );

    expect( stub.of( "shaderSource" ) ).toHaveLength( 0 );
    expect( stub.of( "linkProgram" ) ).toHaveLength( 0 );
    const { vertex, fragment } = pipelineGlslOf( material );
    expect( vertex ).toContain( "v.position.z += 1.0;" );
    expect( vertex ).toContain( "materialVertex( mapray_hook_vertex );" );
    expect( fragment ).toContain( "m.baseColor.rgb = vec3( 1.0 );" );
    expect( fragment ).toContain( "material( mapray_hook_inputs );" );
} );


// フックの無いマテリアルを描くプログラムはパイプラインが作る。構築子でも作ると、描画に使わないプログラムをリンクすることになる
test.each( [
    { has_normal: true },
    { has_normal: true, use_texture: true, use_vertex_color: true, use_punctual_grid: true, pbr_bits: PBR_MAP_BIT_MASK },
    { has_normal: false, use_feature_style: true, style_color_blend: "mix", atmosphere_lighting_mode: AtmosphereLightingMode.OFF },
    { rid_material: true, rid_feature_style: true },
    { depth_only: true, depth_feature_style: true },
] )( "a 3D Tiles material without a hook compiles and links no GL program (%o)", options => {
    const stub = createGLStub();
    new Tiles3DMaterial( createGLEnvStub( stub ), options );

    expect( stub.of( "shaderSource" ) ).toHaveLength( 0 );
    expect( stub.of( "linkProgram" ) ).toHaveLength( 0 );
} );
