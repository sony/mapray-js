// 既定値は glTF 2.0 の material / pbrMetallicRoughness / textureInfo / sampler と、KHR_materials_unlit・KHR_texture_transform の既定。
// sampler の不正値、冪等性、uv 回転は pbr_material_tests.js が見る。

import { ModelData } from "../dist/es/ModelData";
import GltfTool from "../dist/es/gltf/Tool";
import { GLTF_EXTENSIONS_SUPPORTED } from "../dist/es/3dtiles/Tiles3DSupport";
import { extractPrimitiveMaterial } from "../dist/es/3dtiles/primitiveMaterial";
import { createMinimalGlb } from "./helpers/tiles3d_bytes";
import { postToMeshWorker, FakeBlob, FakeImageData, createImageBitmapStub } from "./helpers/tiles3d_worker";
import { DIGITS_MATRIX } from "./helpers/numeric";


// glTF の列挙値 (WebGL 定数と同値)
const GL_NEAREST              = 9728;
const GL_LINEAR_MIPMAP_LINEAR = 9987;
const GL_REPEAT               = 10497;
const GL_CLAMP_TO_EDGE        = 33071;
const GL_MIRRORED_REPEAT      = 33648;

/** 画像の中身はデコードしない (bufferView の画像は gltf 側で読まない) ので signature だけ置く */
const IMAGE_BYTES = [ 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A ];
const IMAGE_1_BYTES = [ 0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46 ];

/**
 * textures[0] は images[0] + samplers[0]、textures[1] は images[1] で sampler 無し (仕様の既定: wrap は REPEAT、filter は未定義)。
 * 画像を分けるのは、gltf の読み込みが同じ画像を参照するテクスチャを最初の 1 つ (sampler を含む) にまとめるため。
 */
const SAMPLER_0 = { magFilter: GL_NEAREST, minFilter: GL_LINEAR_MIPMAP_LINEAR, wrapS: GL_CLAMP_TO_EDGE, wrapT: GL_MIRRORED_REPEAT };

const MODEL_SAMPLER_0       = { mag_filter: GL_NEAREST, min_filter: GL_LINEAR_MIPMAP_LINEAR, wrap_s: GL_CLAMP_TO_EDGE, wrap_t: GL_MIRRORED_REPEAT, flip_y: false };
const MODEL_DEFAULT_SAMPLER = { mag_filter: undefined, min_filter: undefined, wrap_s: GL_REPEAT, wrap_t: GL_REPEAT, flip_y: false };

const PROPS_SAMPLER_0       = { mag_filter: GL_NEAREST, min_filter: GL_LINEAR_MIPMAP_LINEAR, wrap_s: GL_CLAMP_TO_EDGE, wrap_t: GL_MIRRORED_REPEAT };
const PROPS_DEFAULT_SAMPLER = { wrap_s: GL_REPEAT, wrap_t: GL_REPEAT };


/**
 * 三角形 1 枚と、そのマテリアルだけを持つ glb。
 * `jmaterial` が undefined なら primitive は material を参照しない。
 */
function materialGlb( jmaterial, extensions_used = [] )
{
    const bin = new Uint8Array( 52 );
    new Float32Array( bin.buffer, 0, 9 ).set( [ 1, 2, 3,  4, 5, 6,  7, 8, 9 ] );
    bin.set( IMAGE_BYTES, 36 );
    bin.set( IMAGE_1_BYTES, 44 );

    const primitive = { attributes: { POSITION: 0 } };
    const json = {
        asset: { version: "2.0" },
        scene: 0, scenes: [ { nodes: [ 0 ] } ], nodes: [ { mesh: 0 } ],
        meshes: [ { primitives: [ primitive ] } ],
        buffers: [ { byteLength: bin.byteLength } ],
        bufferViews: [
            { buffer: 0, byteOffset: 0,  byteLength: 36 },
            { buffer: 0, byteOffset: 36, byteLength: 8 },
            { buffer: 0, byteOffset: 44, byteLength: 8 },
        ],
        accessors: [ { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" } ],
        images: [ { bufferView: 1, mimeType: "image/png" }, { bufferView: 2, mimeType: "image/jpeg" } ],
        samplers: [ SAMPLER_0 ],
        textures: [ { source: 0, sampler: 0 }, { source: 1 } ],
    };
    if ( extensions_used.length > 0 ) {
        json.extensionsUsed = extensions_used;
    }
    if ( jmaterial !== undefined ) {
        json.materials = [ jmaterial ];
        primitive.material = 0;
    }
    return createMinimalGlb( json, bin.buffer );
}


/** ワーカと同じ拡張の申告で読み、ModelData のマテリアルを返す */
async function modelMaterial( jmaterial, extensions_used )
{
    const content = await GltfTool.load( materialGlb( jmaterial, extensions_used ), { supported_extensions: GLTF_EXTENSIONS_SUPPORTED } );
    return content.convertModelData().scenes[0].root_nodes[0].meshes[0].primitives[0].material;
}


/** ModelData のテクスチャ記述子 (画像の中身は source のバイト列で別に見る) */
function modelTexture( { type = ModelData.TextureType.UNKNOWN, texcoord_index = 0, sampler, properties = {} } )
{
    return { type, source: expect.any( Object ), texcoord_index, sampler, properties };
}


/** PBR マテリアルとしての既定値 (Content は glTF の既定値を埋めて渡す)。参照の無いテクスチャスロットは持たない */
const MODEL_DEFAULTS = {
    type: ModelData.MaterialType.PBR,
    alpha_mode: "OPAQUE",
    alpha_cutoff: 0.5,
    double_sided: false,
    unlit: false,
    base_color: [ 1, 1, 1, 1 ],
    metallic: 1,
    roughness: 1,
    emissive: [ 0, 0, 0 ],
    pbr_factors_declared: false,
};

/** props も glTF の既定値を埋める (ModelData と同じ項目を同じ名前で持つ) */
const PROPS_DEFAULTS = {
    base_color: [ 1, 1, 1, 1 ],
    alpha_mode: "OPAQUE",
    alpha_cutoff: 0.5,
    double_sided: false,
    unlit: false,
    metallic: 1,
    roughness: 1,
    emissive: [ 0, 0, 0 ],
    pbr_factors_declared: false,
};


// --- マテリアルが無い / 係数だけ ------------------------------------------

describe( "a primitive without a material", () => {

    test( "converts to no ModelData material", async () => {
        expect( await modelMaterial( undefined ) ).toBeUndefined();
    } );

    test( "extracts to the glTF default props", async () => {
        expect( extractPrimitiveMaterial( await modelMaterial( undefined ) ) ).toEqual( PROPS_DEFAULTS );
    } );

} );


describe( "a material with only baseColorFactor", () => {

    const jmaterial = { pbrMetallicRoughness: { baseColorFactor: [ 0.2, 0.4, 0.6, 0.8 ] } };

    test( "converts to a PBR ModelData material that spells out every glTF default", async () => {
        expect( await modelMaterial( jmaterial ) ).toEqual( {
            ...MODEL_DEFAULTS,
            base_color: [ 0.2, 0.4, 0.6, 0.8 ],
        } );
    } );

    test( "extracts the base color and keeps every other field at the glTF default", async () => {
        expect( extractPrimitiveMaterial( await modelMaterial( jmaterial ) ) ).toEqual( {
            ...PROPS_DEFAULTS,
            base_color: [ 0.2, 0.4, 0.6, 0.8 ],
        } );
    } );

} );


// --- テクスチャ ------------------------------------------------------------

describe( "a material with a baseColorTexture", () => {

    const jmaterial = { pbrMetallicRoughness: { baseColorTexture: { index: 0 } } };

    test( "converts to a texture descriptor with the parsed sampler", async () => {
        const model = await modelMaterial( jmaterial );

        expect( model.base_color_texture ).toEqual( modelTexture( { sampler: MODEL_SAMPLER_0 } ) );
    } );

    test( "points the texture source at the image bytes of its bufferView", async () => {
        const source = ( await modelMaterial( jmaterial ) ).base_color_texture.source;

        expect( source.mime_type ).toBe( "image/png" );
        expect( source.byte_length ).toBe( IMAGE_BYTES.length );
        expect( Array.from( new Uint8Array( source.binary, source.byte_offset, source.byte_length ) ) ).toEqual( IMAGE_BYTES );
    } );

    test( "extracts the texcoord index and the sampler but not the image source", async () => {
        const props = extractPrimitiveMaterial( await modelMaterial( jmaterial ) );

        expect( props.base_color_texture ).toEqual( { texcoord_index: 0, sampler: PROPS_SAMPLER_0 } );
    } );

    test( "leaves pbr_factors_declared false: a texture is not a factor", async () => {
        const model = await modelMaterial( jmaterial );

        expect( model.pbr_factors_declared ).toBe( false );
        expect( extractPrimitiveMaterial( model ).pbr_factors_declared ).toBe( false );
    } );

} );


describe( "a material with every PBR texture", () => {

    const jmaterial = {
        pbrMetallicRoughness: {
            baseColorTexture: { index: 0 },
            metallicRoughnessTexture: { index: 1, texCoord: 1 },
        },
        normalTexture: { index: 1, scale: 0.5 },
        occlusionTexture: { index: 1, strength: 0.3 },
        emissiveTexture: { index: 0 },
        emissiveFactor: [ 1, 0.5, 0.25 ],
    };

    test.each( [
        [ "base_color_texture",         modelTexture( { sampler: MODEL_SAMPLER_0 } ) ],
        [ "metallic_roughness_texture", modelTexture( { texcoord_index: 1, sampler: MODEL_DEFAULT_SAMPLER } ) ],
        [ "normal_texture",             modelTexture( { type: ModelData.TextureType.NORMAL, sampler: MODEL_DEFAULT_SAMPLER, properties: { normal_scale: 0.5 } } ) ],
        [ "occlusion_texture",          modelTexture( { type: ModelData.TextureType.OCCLUSION, sampler: MODEL_DEFAULT_SAMPLER, properties: { occlusion_strength: 0.3 } } ) ],
        [ "emissive_texture",           modelTexture( { sampler: MODEL_SAMPLER_0 } ) ],
    ] )( "converts the %s slot", async ( slot, expected ) => {
        expect( ( await modelMaterial( jmaterial ) )[slot] ).toEqual( expected );
    } );

    test( "converts the emissive factor and marks the factors as declared", async () => {
        const model = await modelMaterial( jmaterial );

        expect( model.emissive ).toEqual( [ 1, 0.5, 0.25 ] );
        expect( model.pbr_factors_declared ).toBe( true );
    } );

    test( "extracts every slot, the normal scale and the occlusion strength", async () => {
        expect( extractPrimitiveMaterial( await modelMaterial( jmaterial ) ) ).toEqual( {
            ...PROPS_DEFAULTS,
            emissive: [ 1, 0.5, 0.25 ],
            pbr_factors_declared: true,
            normal_scale: 0.5,
            occlusion_strength: 0.3,
            base_color_texture:         { texcoord_index: 0, sampler: PROPS_SAMPLER_0 },
            metallic_roughness_texture: { texcoord_index: 1, sampler: PROPS_DEFAULT_SAMPLER },
            normal_texture:             { texcoord_index: 0, sampler: PROPS_DEFAULT_SAMPLER },
            occlusion_texture:          { texcoord_index: 0, sampler: PROPS_DEFAULT_SAMPLER },
            emissive_texture:           { texcoord_index: 0, sampler: PROPS_SAMPLER_0 },
        } );
    } );

    test( "fills the glTF default normal scale and occlusion strength of 1 when omitted", async () => {
        const model = await modelMaterial( { normalTexture: { index: 1 }, occlusionTexture: { index: 1 } } );
        const props = extractPrimitiveMaterial( model );

        expect( model.normal_texture.properties ).toEqual( { normal_scale: 1 } );
        expect( model.occlusion_texture.properties ).toEqual( { occlusion_strength: 1 } );
        expect( props.normal_scale ).toBe( 1 );
        expect( props.occlusion_strength ).toBe( 1 );
    } );

} );


// --- 拡張 ------------------------------------------------------------------

describe( "KHR_materials_unlit", () => {

    const jmaterial = {
        pbrMetallicRoughness: { baseColorFactor: [ 0.2, 0.4, 0.6, 1 ] },
        extensions: { KHR_materials_unlit: {} },
    };

    test( "converts to unlit true", async () => {
        expect( ( await modelMaterial( jmaterial, [ "KHR_materials_unlit" ] ) ).unlit ).toBe( true );
    } );

    test( "extracts to unlit true", async () => {
        expect( extractPrimitiveMaterial( await modelMaterial( jmaterial, [ "KHR_materials_unlit" ] ) ).unlit ).toBe( true );
    } );

    test( "extracts unlit false for a lit material", async () => {
        const model = await modelMaterial( { pbrMetallicRoughness: {} } );

        expect( model.unlit ).toBe( false );
        expect( extractPrimitiveMaterial( model ).unlit ).toBe( false );
    } );

} );


describe( "KHR_texture_transform", () => {

    const transformed = ( transform, texinfo = {} ) => ( {
        pbrMetallicRoughness: {
            baseColorTexture: { index: 0, ...texinfo, extensions: { KHR_texture_transform: transform } },
        },
    } );

    test( "converts the raw extension values into texture_transform", async () => {
        const model = await modelMaterial( transformed( { offset: [ 0.25, 0.5 ], scale: [ 2, 3 ], texCoord: 1 } ), [ "KHR_texture_transform" ] );

        expect( model.base_color_texture.texture_transform ).toEqual( {
            offset: [ 0.25, 0.5 ],
            rotation: 0,
            scale: [ 2, 3 ],
            texcoord_index: 1,
        } );
        // 拡張の texCoord は textureInfo の texCoord に優先する (gltf/TextureInfo が置き換える。シーングラフのモデルもこの値を読む)
        expect( model.base_color_texture.texcoord_index ).toBe( 1 );
    } );

    test( "fills the extension defaults and falls back to the textureInfo texCoord", async () => {
        const model = await modelMaterial( transformed( {}, { texCoord: 1 } ), [ "KHR_texture_transform" ] );

        expect( model.base_color_texture.texture_transform ).toEqual( {
            offset: [ 0, 0 ],
            rotation: 0,
            scale: [ 1, 1 ],
            texcoord_index: 1,
        } );
    } );

    test( "uses the defaults the loader chose for malformed extension values", async () => {
        const model = await modelMaterial(
            transformed( { offset: [ 0.25 ], rotation: "1", scale: [ 2, "3" ], texCoord: -1 }, { texCoord: 1 } ),
            [ "KHR_texture_transform" ]
        );

        expect( model.base_color_texture.texture_transform ).toEqual( {
            offset: [ 0, 0 ],
            rotation: 0,
            scale: [ 1, 1 ],
            texcoord_index: 1,
        } );
        expect( model.base_color_texture.texcoord_index ).toBe( 1 );
    } );

    // rotation 0 では M = T · S なので、matrix (row-major 2x2) は scale の対角だけになる
    test( "extracts a uv_transform matrix, offset and texcoord index", async () => {
        const model = await modelMaterial( transformed( { offset: [ 0.25, 0.5 ], scale: [ 2, 3 ], texCoord: 1 } ), [ "KHR_texture_transform" ] );
        const texture = extractPrimitiveMaterial( model ).base_color_texture;

        const expected_matrix = [ 2, 0, 0, 3 ];
        expect( texture.uv_transform.matrix ).toHaveLength( 4 );
        texture.uv_transform.matrix.forEach( ( m, i ) => expect( m ).toBeCloseTo( expected_matrix[i], DIGITS_MATRIX ) );
        expect( texture.uv_transform.offset ).toEqual( [ 0.25, 0.5 ] );
        expect( texture.uv_transform.texcoord_index ).toBe( 1 );
        expect( texture.texcoord_index ).toBe( 1 );
    } );

    test( "extracts no uv_transform for a texture without the extension", async () => {
        const model = await modelMaterial( { pbrMetallicRoughness: { baseColorTexture: { index: 0 } } } );

        expect( model.base_color_texture ).not.toHaveProperty( "texture_transform" );
        expect( extractPrimitiveMaterial( model ).base_color_texture ).not.toHaveProperty( "uv_transform" );
    } );

} );


// --- alphaMode / doubleSided -----------------------------------------------

describe( "alphaMode and alphaCutoff", () => {

    // alphaCutoff は MASK 以外では使われないが、値は変換されてそのまま残る
    test.each( [
        [ "an omitted alphaMode",              {},                                        "OPAQUE", 0.5 ],
        [ "OPAQUE",                            { alphaMode: "OPAQUE" },                   "OPAQUE", 0.5 ],
        [ "MASK with alphaCutoff 0.3",         { alphaMode: "MASK", alphaCutoff: 0.3 },   "MASK",   0.3 ],
        [ "MASK with the default alphaCutoff", { alphaMode: "MASK" },                     "MASK",   0.5 ],
        [ "BLEND",                             { alphaMode: "BLEND" },                    "BLEND",  0.5 ],
        [ "BLEND with alphaCutoff 0.3",        { alphaMode: "BLEND", alphaCutoff: 0.3 },  "BLEND",  0.3 ],
    ] )( "converts %s", async ( _label, jalpha, mode, cutoff ) => {
        const model = await modelMaterial( { pbrMetallicRoughness: {}, ...jalpha } );

        expect( [ model.alpha_mode, model.alpha_cutoff ] ).toEqual( [ mode, cutoff ] );
    } );

    test.each( [
        [ "MASK with alphaCutoff 0.3",  { alphaMode: "MASK", alphaCutoff: 0.3 },  "MASK",  0.3 ],
        [ "BLEND with alphaCutoff 0.3", { alphaMode: "BLEND", alphaCutoff: 0.3 }, "BLEND", 0.3 ],
    ] )( "extracts %s", async ( _label, jalpha, mode, cutoff ) => {
        const props = extractPrimitiveMaterial( await modelMaterial( { pbrMetallicRoughness: {}, ...jalpha } ) );

        expect( [ props.alpha_mode, props.alpha_cutoff ] ).toEqual( [ mode, cutoff ] );
    } );

    test.each( [ "blend", "MASKED" ] )( "draws alphaMode %p as OPAQUE and logs invalid_value", async ( value ) => {
        const errors = [];
        const content = await GltfTool.load( materialGlb( { pbrMetallicRoughness: {}, alphaMode: value } ),
                                             { supported_extensions: GLTF_EXTENSIONS_SUPPORTED, log: error => errors.push( error ) } );
        const model = content.convertModelData().scenes[0].root_nodes[0].meshes[0].primitives[0].material;

        expect( extractPrimitiveMaterial( model ).alpha_mode ).toBe( "OPAQUE" );
        expect( errors.map( e => [ e.code, e.feature, e.url ] ) ).toEqual( [ [ "invalid_value", "alphaMode", "#/materials/0" ] ] );
    } );

    test( "extracts a lowercase alpha_mode as OPAQUE", () => {
        expect( extractPrimitiveMaterial( { alpha_mode: "blend" } ).alpha_mode ).toBe( "OPAQUE" );
    } );

} );


describe( "doubleSided", () => {

    test( "converts doubleSided true", async () => {
        expect( ( await modelMaterial( { doubleSided: true } ) ).double_sided ).toBe( true );
    } );

    test( "extracts doubleSided true", async () => {
        expect( extractPrimitiveMaterial( await modelMaterial( { doubleSided: true } ) ).double_sided ).toBe( true );
    } );

} );


// --- 係数の宣言 ------------------------------------------------------------

describe( "pbr factors", () => {

    test( "treats factors spelled out at the glTF defaults as not declared", async () => {
        const model = await modelMaterial( {
            pbrMetallicRoughness: { metallicFactor: 1, roughnessFactor: 1 },
            emissiveFactor: [ 0, 0, 0 ],
        } );

        expect( model.pbr_factors_declared ).toBe( false );
        expect( extractPrimitiveMaterial( model ) ).toEqual( PROPS_DEFAULTS );
    } );

    test( "marks factors off the glTF defaults as declared and carries their values", async () => {
        const model = await modelMaterial( { pbrMetallicRoughness: { metallicFactor: 0.25, roughnessFactor: 0.75 } } );

        expect( [ model.metallic, model.roughness, model.pbr_factors_declared ] ).toEqual( [ 0.25, 0.75, true ] );
        expect( extractPrimitiveMaterial( model ) ).toEqual( {
            ...PROPS_DEFAULTS,
            metallic: 0.25,
            roughness: 0.75,
            pbr_factors_declared: true,
        } );
    } );

    test( "keeps a metallicFactor of 0 as a value", async () => {
        const model = await modelMaterial( { pbrMetallicRoughness: { metallicFactor: 0 } } );
        const props = extractPrimitiveMaterial( model );

        expect( [ props.metallic, props.pbr_factors_declared ] ).toEqual( [ 0, true ] );
    } );

} );


// --- ワーカの出力 -----------------------------------------------------------

// ワーカは ModelData のマテリアルを型の外で読んでから props にして送る。
// テクスチャは画像のデコード (createImageBitmap) が jsdom に無いので、ここでは係数と状態だけを見る。
test( "the mesh worker sends the extracted props of a factor-only material", async () => {
    const glb = materialGlb( {
        pbrMetallicRoughness: { baseColorFactor: [ 0.2, 0.4, 0.6, 0.8 ], metallicFactor: 0.25, roughnessFactor: 0.75 },
        emissiveFactor: [ 0.1, 0.2, 0.3 ],
        alphaMode: "MASK",
        alphaCutoff: 0.3,
        doubleSided: true,
        extensions: { KHR_materials_unlit: {} },
    }, [ "KHR_materials_unlit" ] );

    const reply = await postToMeshWorker( {
        box_center: [ 0, 0, 0 ],
        box_size: [ 1, 1, 1 ],
        // 東京付近の ECEF への平行移動。原点付近だと worker 側の itrfToGocs が退化する
        transform: [ 1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  -3959512.8, 3352520.8, 3697479.7, 1 ],
        mesh_type: "glb",
        max_texture_size: 4096,
        buffer: glb,
    } );

    expect( reply.error ).toBeUndefined();
    expect( reply.model_data[0].material ).toEqual( {
        base_color: [ 0.2, 0.4, 0.6, 0.8 ],
        alpha_mode: "MASK",
        alpha_cutoff: 0.3,
        double_sided: true,
        unlit: true,
        metallic: 0.25,
        roughness: 0.75,
        emissive: [ 0.1, 0.2, 0.3 ],
        pbr_factors_declared: true,
    } );
} );


// glTF 2.0 textureInfo.texCoord (KHR_texture_transform の texCoord が優先) が指す UV セットを運ぶ。
// TEXCOORD_1 は引くテクスチャがあるときだけ運ぶ (使わない primitive のメモリを増やさない)
describe( "TEXCOORD_1", () => {

    let saved;

    beforeEach( () => {
        saved = { createImageBitmap: global.createImageBitmap, ImageData: global.ImageData, Blob: global.Blob };
        global.createImageBitmap = createImageBitmapStub( { width: 1, height: 1 } );
        global.ImageData = FakeImageData;
        global.Blob = FakeBlob;
    } );

    afterEach( () => {
        Object.assign( global, saved );
    } );


    /** POSITION / TEXCOORD_0 / TEXCOORD_1 を持つ三角形に `jmaterial` を付けてワーカで読み、TEXCOORD_1 の値 (運ばなければ undefined) を返す */
    async function texcoord1For( jmaterial, extensions_used = [] )
    {
        const glb = materialGlb( jmaterial, extensions_used );
        const json = JSON.parse( new TextDecoder().decode( new Uint8Array( glb, 20, new DataView( glb ).getUint32( 12, true ) ) ) );
        const bin = new Uint8Array( glb, 20 + new DataView( glb ).getUint32( 12, true ) + 8, json.buffers[0].byteLength );
        const uv = new Float32Array( [ 0, 0, 1, 0, 0, 1,  0.5, 0.5, 0.25, 0.5, 0.5, 0.25 ] );
        const out = new Uint8Array( bin.byteLength + uv.byteLength );
        out.set( bin );
        out.set( new Uint8Array( uv.buffer ), bin.byteLength );
        json.buffers[0].byteLength = out.byteLength;
        json.bufferViews.push( { buffer: 0, byteOffset: bin.byteLength, byteLength: 24 }, { buffer: 0, byteOffset: bin.byteLength + 24, byteLength: 24 } );
        json.accessors.push( { bufferView: 3, componentType: 5126, count: 3, type: "VEC2" }, { bufferView: 4, componentType: 5126, count: 3, type: "VEC2" } );
        json.meshes[0].primitives[0].attributes.TEXCOORD_0 = 1;
        json.meshes[0].primitives[0].attributes.TEXCOORD_1 = 2;

        const reply = await postToMeshWorker( {
            box_center: [ 0, 0, 0 ],
            box_size: [ 1, 1, 1 ],
            transform: [ 1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  -3959512.8, 3352520.8, 3697479.7, 1 ],
            mesh_type: "glb",
            max_texture_size: 4096,
            buffer: createMinimalGlb( json, out.buffer ),
        } );
        expect( reply.error ).toBeUndefined();
        const texcoords1 = reply.model_data[0].vertices.texcoords1;
        return texcoords1 ? [ ...new Float32Array( texcoords1.buffer ) ] : undefined;
    }

    const TEXCOORD_1 = [ 0.5, 0.5, 0.25, 0.5, 0.5, 0.25 ];


    test.each( [
        [ "baseColorTexture",         { pbrMetallicRoughness: { baseColorTexture: { index: 0, texCoord: 1 } } } ],
        [ "metallicRoughnessTexture", { pbrMetallicRoughness: { metallicRoughnessTexture: { index: 0, texCoord: 1 } } } ],
        [ "normalTexture",            { normalTexture: { index: 0, texCoord: 1 } } ],
        [ "occlusionTexture",         { occlusionTexture: { index: 0, texCoord: 1 } } ],
        [ "emissiveTexture",          { emissiveTexture: { index: 0, texCoord: 1 } } ],
    ] )( "the mesh worker carries TEXCOORD_1 for a %s with texCoord 1", async ( _slot, jmaterial ) => {
        expect( await texcoord1For( jmaterial ) ).toEqual( TEXCOORD_1 );
    } );


    test( "the mesh worker carries TEXCOORD_1 when KHR_texture_transform overrides texCoord", async () => {
        const jmaterial = { pbrMetallicRoughness: { baseColorTexture: { index: 0, texCoord: 0, extensions: { KHR_texture_transform: { texCoord: 1 } } } } };
        expect( await texcoord1For( jmaterial, [ "KHR_texture_transform" ] ) ).toEqual( TEXCOORD_1 );
    } );


    test( "the mesh worker leaves TEXCOORD_1 behind when no texture uses it", async () => {
        expect( await texcoord1For( { pbrMetallicRoughness: { baseColorTexture: { index: 0 } } } ) ).toBeUndefined();
        expect( await texcoord1For( { pbrMetallicRoughness: { baseColorTexture: { index: 0, texCoord: 1, extensions: { KHR_texture_transform: { texCoord: 0 } } } } },
                                    [ "KHR_texture_transform" ] ) ).toBeUndefined();
    } );

} );
