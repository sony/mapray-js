import PointCloud from "../dist/es/PointCloud";
import PointCloudProvider from "../dist/es/PointCloudProvider";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub, createWebGPUDeviceStub, withWebGPUGlobals } from "./mocks/glenv-stub.js";
import { withLogger, collectLogs } from "./helpers/logs";


// PointCloudMaterial は実 GL コンテキストが無いと構築できない。既定のマテリアルは箱の読み込みで使わない
jest.mock( "../dist/es/PointCloudMaterial" );


const METADATA = { entries: [ { name: "intensity", type: "float32", size: 1 } ] };


function createProvider()
{
    const number_of_points = 2;
    return new PointCloudProvider( {
        init: async () => ( {
            format: "raw",
            metadata: METADATA,
            content_root: [ 0, 0, 0, 0 ],
            bbox: [ 0, 0, 0, 1, 1, 1 ],
            attributions: [],
        } ),
        requestTile: async () => ( {
            header: {
                childFlags: 0, debug1: 0, numMeta: 1, numPoints: number_of_points,
                indices: new Int32Array( 8 ).fill( number_of_points ),
                average: new Float32Array( 3 ),
                eigenVector: [ new Float32Array( 3 ), new Float32Array( 3 ), new Float32Array( 3 ) ],
                eigenVectorLength: [ 1, 1, 1 ],
            },
            body: new Float32Array( 6 * number_of_points ),
            metadata: new Float32Array( [ 0.25, 0.75 ] ),
        } ),
    } );
}


function webgpuScene()
{
    const glenv = createGLEnvStub( createGLStub(), { backend: "webgpu", _device: createWebGPUDeviceStub() } );
    return { glenv, viewer: withLogger() };
}


function webgl2Scene()
{
    return { glenv: createGLEnvStub( createGLStub() ), viewer: withLogger() };
}


async function createPointCloud( scene )
{
    const provider = createProvider();
    await provider.init();
    return new PointCloud( scene, provider );
}


async function loadBox( point_cloud )
{
    const box = PointCloud.Box.createRoot( point_cloud );
    await withWebGPUGlobals( () => box.load() );
    return box;
}


test( "on WebGPU a box with metadata loads its points without registering the metadata vertex buffer", async () => {
    const point_cloud = await createPointCloud( webgpuScene() );
    const box = await loadBox( point_cloud );

    expect( box.status ).toBe( PointCloud.Box.Status.LOADED );
    expect( box.isFloatVertexBufferAvailable( "intensity" ) ).toBe( false );
} );


test( "on WebGPU the metadata is reported once per point cloud as an unsupported_feature warning on that point cloud", async () => {
    const scene = webgpuScene();
    const logs  = collectLogs( scene.viewer );
    const first  = await createPointCloud( scene );
    const second = await createPointCloud( scene );

    await loadBox( first );
    await loadBox( first );
    await loadBox( second );

    // 点群は Map を継承したものを持ち、jest の差分の表示が例外になるので、名前に置き換えて比べる
    const name = target => target === first ? "first" : target === second ? "second" : String( target );
    expect( logs.map( item => [ item.code, item.level, item.feature, name( item.target ), item.source ] ) ).toEqual( [
        [ "unsupported_feature", "warning", "point cloud metadata", "first",  "point_cloud" ],
        [ "unsupported_feature", "warning", "point cloud metadata", "second", "point_cloud" ],
    ] );
} );


test( "on WebGL2 a box with metadata registers the metadata vertex buffer and logs nothing", async () => {
    const scene = webgl2Scene();
    const logs  = collectLogs( scene.viewer );
    const box   = await loadBox( await createPointCloud( scene ) );

    expect( box.status ).toBe( PointCloud.Box.Status.LOADED );
    expect( box.isFloatVertexBufferAvailable( "intensity" ) ).toBe( true );
    expect( logs ).toEqual( [] );
} );
