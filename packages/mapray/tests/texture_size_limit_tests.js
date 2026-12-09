// テクスチャの 1 辺の上限は Device.limits.max_texture_dimension_2d の 1 か所から読む。
// GL の MAX_TEXTURE_SIZE (16384) とデバイスの値 (4096) をわざと食い違わせ、デバイスの値が使われることを見る。
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";
import Material from "../dist/es/gltf/Material";
import GltfSampler from "../dist/es/gltf/Sampler";
import { createPbrMaterialFromGltf } from "../dist/es/ModelContainer";
import ModelMaterial from "../dist/es/ModelMaterial";
import MorphTargetTexture from "../dist/es/MorphTargetTexture";


const DEVICE_LIMIT = 4096;


function createGLEnvWithDeviceLimit( limit )
{
    const glenv = createGLEnvStub( createGLStub( { max_texture_size: 16384 } ) );
    Object.defineProperty( glenv.device, "limits", { value: Object.freeze( { max_texture_dimension_2d: limit } ) } );
    return glenv;
}


test( "maxSkinJoints follows Device.limits.max_texture_dimension_2d", () => {
    expect( ModelMaterial.maxSkinJoints( createGLEnvWithDeviceLimit( DEVICE_LIMIT ) ) ).toBe( DEVICE_LIMIT );
} );


test( "MorphTargetTexture.fits compares the height with Device.limits.max_texture_dimension_2d", () => {
    const glenv = createGLEnvWithDeviceLimit( DEVICE_LIMIT );
    const target = { position: new Float32Array( 3 ), normal: null, tangent: null };

    // 1 ターゲットは 1 行 (幅 4096 以下) なので、ターゲット数が上限と同じ 4096 まで収まる
    const targets = n => Array.from( { length: n }, () => target );
    expect( MorphTargetTexture.fits( glenv, 1, targets( DEVICE_LIMIT ) ) ).toBe( true );
    expect( MorphTargetTexture.fits( glenv, 1, targets( DEVICE_LIMIT + 1 ) ) ).toBe( false );
} );


test( "a glTF image larger than Device.limits.max_texture_dimension_2d is logged with that limit", () => {
    const glenv = createGLEnvWithDeviceLimit( DEVICE_LIMIT );
    const ctx = {
        gjson: {
            materials: [ { pbrMetallicRoughness: { baseColorTexture: { index: 0 } } } ],
            textures: [ { sampler: 0, source: 0 } ],
            samplers: [ {} ],
        },
        log() {},
        addTextureInfo() {},
        findImage: index => ( { index } ),
        findSampler( index ) { return new GltfSampler( this, index ); },
        extractUsedExtensions: () => ( {} ),
    };
    const material = new Material( ctx, 0 );
    const image = document.createElement( "canvas" );
    image.width  = DEVICE_LIMIT + 1;
    image.height = 8;
    material.pbrMetallicRoughness.baseColorTexture.texture.source.image = image;

    const logs = [];
    createPbrMaterialFromGltf( glenv, new Map(), material, ( code, feature, message ) => logs.push( { code, feature, message } ) );

    expect( logs.length ).toBe( 1 );
    expect( logs[0].code ).toBe( "exceeded_limit" );
    expect( logs[0].message ).toContain( "larger than MAX_TEXTURE_SIZE " + DEVICE_LIMIT );
} );
