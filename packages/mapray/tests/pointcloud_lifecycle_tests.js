import PointCloud from "../dist/es/PointCloud";
import PointCloudCollection from "../dist/es/PointCloudCollection";
import PointCloudMaterial from "../dist/es/PointCloudMaterial";
import PointCloudProvider from "../dist/es/PointCloudProvider";
import { createDeferred, flushMicrotasks } from "./helpers/async";
import { createGLEnvStub } from "./mocks/glenv-stub.js";


// PointCloudMaterial は実 GL コンテキストが無いと構築できないため自動モック化し、
// どのマテリアルが dispose されたかを検証する。自動モックのメソッドはプロトタイプ上の
// 1 つの jest.fn を全インスタンスで共有するため、呼ばれたインスタンスは mock.contexts で区別する。

jest.mock( "../dist/es/PointCloudMaterial" );


beforeEach( () => {
    jest.clearAllMocks();
    PointCloudMaterial.prototype._attach.mockResolvedValue( undefined );
    PointCloudMaterial.prototype._detach.mockResolvedValue( undefined );
} );


function countDisposeCalls( material )
{
    return PointCloudMaterial.prototype.dispose.mock.contexts.filter( m => m === material ).length;
}


// options が {} で生成されたマテリアル
function defaultConstructions()
{
    return PointCloudMaterial.mock.calls
        .map( ( args, i ) => ( { args, instance: PointCloudMaterial.mock.instances[i] } ) )
        .filter( c => c.args[1] !== undefined && Object.keys( c.args[1] ).length === 0 );
}


function createScene()
{
    // WebGL2 では継承したマテリアルも設定できる (自動モックのマテリアルは内蔵と見なされない)
    return {
        glenv: { context: {}, assertWebGL2Only: () => {} },
        viewer: {},
    };
}


function createProvider()
{
    return new PointCloudProvider( {} );
}


function createCallerMaterial()
{
    return new PointCloudMaterial( {}, {} );
}


describe( "PointCloud collection insertion", () => {

    test( "a rejected provider init removes the point cloud and disposes its material", async () => {
        const collection = new PointCloudCollection( createScene() );
        const init = createDeferred();
        const error = new Error( "metadata unavailable" );
        const provider = new PointCloudProvider( { init: () => init.promise } );

        const adding = collection.add( provider );
        const material = collection.get( 0 ).getMaterial();
        const rejection = expect( adding ).rejects.toBe( error );
        init.reject( error );
        await rejection;

        expect( collection.length ).toBe( 0 );
        expect( countDisposeCalls( material ) ).toBe( 1 );
    } );


    test( "a rejected provider init preserves another point cloud inserted into its former slot", async () => {
        const collection = new PointCloudCollection( createScene() );
        const first_init = createDeferred();
        const first_error = new Error( "first metadata unavailable" );
        const first = collection.add( new PointCloudProvider( { init: () => first_init.promise } ) );
        collection.removeByIndex( 0 );

        const second_init = createDeferred();
        const second_error = new Error( "second metadata unavailable" );
        const second = collection.add( new PointCloudProvider( { init: () => second_init.promise } ) );
        const second_item = collection.get( 0 );

        const first_rejection = expect( first ).rejects.toBe( first_error );
        first_init.reject( first_error );
        await first_rejection;
        expect( collection.length ).toBe( 1 );
        expect( collection.get( 0 ) ).toBe( second_item );

        const second_rejection = expect( second ).rejects.toBe( second_error );
        second_init.reject( second_error );
        await second_rejection;
        expect( collection.length ).toBe( 0 );
    } );

} );


describe( "PointCloud lifecycle", () => {

    describe( "default material", () => {

        describe( "PointCloud constructed with a provider", () => {

            test( "each PointCloud constructed with a provider creates its own default material", () => {
                const scene = createScene();
                const a = new PointCloud( scene, createProvider() );
                const b = new PointCloud( scene, createProvider() );
                expect( a.getMaterial() ).toBeInstanceOf( PointCloudMaterial );
                expect( a.getMaterial() ).not.toBe( b.getMaterial() );

                const constructions = defaultConstructions();
                expect( constructions.map( c => c.instance ) ).toEqual( [ a.getMaterial(), b.getMaterial() ] );
                for ( const c of constructions ) {
                    expect( c.args[0] ).toBe( scene.viewer );
                }
            } );

            test( "destroy disposes the default material", async () => {
                const point_cloud = new PointCloud( createScene(), createProvider() );
                const material = point_cloud.getMaterial();
                await point_cloud.destroy();
                expect( countDisposeCalls( material ) ).toBe( 1 );
            } );

            test( "destroy twice disposes the default material once", async () => {
                const point_cloud = new PointCloud( createScene(), createProvider() );
                const material = point_cloud.getMaterial();
                await point_cloud.destroy();
                await point_cloud.destroy();
                expect( countDisposeCalls( material ) ).toBe( 1 );
            } );

            test( "destroying one PointCloud does not dispose the default material of another", async () => {
                const scene = createScene();
                const a = new PointCloud( scene, createProvider() );
                const b = new PointCloud( scene, createProvider() );
                await a.destroy();
                expect( countDisposeCalls( b.getMaterial() ) ).toBe( 0 );
            } );

            test( "setMaterial disposes the default material it replaces but not the caller material", () => {
                const point_cloud = new PointCloud( createScene(), createProvider() );
                const default_material = point_cloud.getMaterial();
                const caller_material = createCallerMaterial();
                point_cloud.setMaterial( caller_material );
                expect( point_cloud.getMaterial() ).toBe( caller_material );
                expect( countDisposeCalls( default_material ) ).toBe( 1 );
                expect( countDisposeCalls( caller_material ) ).toBe( 0 );
            } );

            test( "destroy after setMaterial disposes neither material again", async () => {
                const point_cloud = new PointCloud( createScene(), createProvider() );
                const default_material = point_cloud.getMaterial();
                const caller_material = createCallerMaterial();
                point_cloud.setMaterial( caller_material );
                await point_cloud.destroy();
                expect( countDisposeCalls( default_material ) ).toBe( 1 );
                expect( countDisposeCalls( caller_material ) ).toBe( 0 );
            } );

            test( "setMaterial with its own default material keeps it until destroy", async () => {
                const point_cloud = new PointCloud( createScene(), createProvider() );
                const material = point_cloud.getMaterial();
                point_cloud.setMaterial( material );
                expect( countDisposeCalls( material ) ).toBe( 0 );
                await point_cloud.destroy();
                expect( countDisposeCalls( material ) ).toBe( 1 );
            } );

        } );


        describe( "PointCloud constructed with an option", () => {

            test( "an option material is used as given and no default material is created", () => {
                const caller_material = createCallerMaterial();
                jest.clearAllMocks();
                const point_cloud = new PointCloud( createScene(), { provider: createProvider(), material: caller_material } );
                expect( point_cloud.getMaterial() ).toBe( caller_material );
                expect( defaultConstructions() ).toEqual( [] );
            } );

            test( "destroy does not dispose an option material", async () => {
                const caller_material = createCallerMaterial();
                const point_cloud = new PointCloud( createScene(), { provider: createProvider(), material: caller_material } );
                await point_cloud.destroy();
                expect( countDisposeCalls( caller_material ) ).toBe( 0 );
            } );

            test( "setMaterial does not dispose option materials it replaces", async () => {
                const first  = createCallerMaterial();
                const second = createCallerMaterial();
                const point_cloud = new PointCloud( createScene(), { provider: createProvider(), material: first } );
                point_cloud.setMaterial( second );
                expect( countDisposeCalls( first ) ).toBe( 0 );
                await point_cloud.destroy();
                expect( countDisposeCalls( first ) ).toBe( 0 );
                expect( countDisposeCalls( second ) ).toBe( 0 );
            } );

        } );


        describe( "PointCloud with a real PointCloudMaterial", () => {

            // GL プログラムが実際に削除されるかは本物の Material.dispose でしか確かめられないため、
            // ここでは自動モックを外したモジュールを読み込む。
            function setup()
            {
                const { createGLStub, StubTexture, StubRenderbuffer, StubFramebuffer } = require( "./mocks/webgl2-stub.cjs" );
                global.WebGLTexture      = StubTexture;
                global.WebGLRenderbuffer = StubRenderbuffer;
                global.WebGLFramebuffer  = StubFramebuffer;

                let modules;
                jest.isolateModules( () => {
                    jest.dontMock( "../dist/es/PointCloudMaterial" );
                    modules = {
                        PointCloud:         require( "../dist/es/PointCloud" ).default,
                        PointCloudMaterial: require( "../dist/es/PointCloudMaterial" ).default,
                        PointCloudProvider: require( "../dist/es/PointCloudProvider" ).default,
                    };
                } );

                const stub = createGLStub();
                const glenv = createGLEnvStub( stub );
                const scene = { glenv, viewer: { glenv } };
                const deletedPrograms = () => stub.calls.filter( c => c.name === "deleteProgram" ).map( c => c.args[0] );
                const createPointCloud = () => new modules.PointCloud( scene, new modules.PointCloudProvider( {} ) );
                // 内蔵のマテリアルは、GL を直接呼んで描く箱が来たときに初めてプログラムを作る
                const linkProgram = material => {
                    material.registerShader( "immediate", "void main(){}", "void main(){}" );
                    material.useShader( "immediate" );
                    return material._program;
                };
                return { ...modules, scene, deletedPrograms, createPointCloud, linkProgram };
            }

            test( "destroy deletes the GL program of the default material", async () => {
                const { deletedPrograms, createPointCloud, linkProgram } = setup();
                const point_cloud = createPointCloud();
                const program = linkProgram( point_cloud.getMaterial() );
                expect( program ).toBeTruthy();

                await point_cloud.destroy();
                expect( deletedPrograms() ).toContain( program );
            } );

            test( "setMaterial deletes the GL program of the replaced default material and keeps the caller's", () => {
                const { PointCloudMaterial, scene, deletedPrograms, createPointCloud, linkProgram } = setup();
                const point_cloud = createPointCloud();
                const default_program = linkProgram( point_cloud.getMaterial() );
                const caller_material = new PointCloudMaterial( scene.viewer, {} );
                const caller_program = linkProgram( caller_material );
                // 本物の _attach はプロバイダの初期化を待つため、この検証では呼ばせない
                caller_material._attach = () => Promise.resolve();

                point_cloud.setMaterial( caller_material );
                expect( deletedPrograms() ).toContain( default_program );
                expect( deletedPrograms() ).not.toContain( caller_program );
            } );

            test( "destroy after the caller disposed the default material does not throw", async () => {
                const { createPointCloud } = setup();
                const point_cloud = createPointCloud();
                point_cloud.getMaterial().dispose();
                await expect( point_cloud.destroy() ).resolves.toBeUndefined();
            } );

        } );

    } );

    describe( "after destroy", () => {

        test( "destroy twice notifies unload only once", async () => {
            const point_cloud = new PointCloud( createScene(), createProvider() );
            const listener = jest.fn();
            point_cloud.addEventListener( "unload", listener );
            await point_cloud.destroy();
            await point_cloud.destroy();
            expect( listener ).toHaveBeenCalledTimes( 1 );
        } );

        test( "init completing after destroy keeps the root disposed by destroy", async () => {
            const init = createDeferred();
            const provider = {
                init: () => init.promise,
                getContentRoot: () => [ 1, 0, 0, 0 ],
                destroy: () => {},
            };
            const point_cloud = new PointCloud( createScene(), { provider, material: createCallerMaterial() } );
            const pending_init = point_cloud.init();
            const root = point_cloud.root;
            await point_cloud.destroy();

            init.resolve();
            await pending_init;
            await flushMicrotasks();
            expect( point_cloud.root ).toBe( root );
        } );

    } );

} );
