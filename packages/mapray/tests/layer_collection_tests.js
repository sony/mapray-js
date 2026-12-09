import Globe from "../dist/es/Globe";
import LayerCollection from "../dist/es/LayerCollection";
import Viewer from "../dist/es/Viewer";


function newPendingLayer()
{
    let resolve, reject;
    const promise = new Promise( ( res, rej ) => { resolve = res; reject = rej; } );
    return {
        layer: { init: () => promise, isInitializing: () => false },
        resolve,
        reject,
    };
}


test( "Viewer stays busy while a layer insertion is pending", async () => {
    const viewer = Object.create( Viewer.prototype );
    viewer._load_status = { total_loading: 0 };
    viewer._dem_layers = { isInitializing: () => false };
    viewer._globe = { status: Globe.Status.READY };
    viewer._tile_texture_cache = { isInitializing: () => false };
    viewer._b3d_collection = { getIterator: () => ( { value: null } ) };
    viewer._point_cloud_collection = [];
    const collection = new LayerCollection( viewer );
    viewer._layers = collection;

    const successful = newPendingLayer();
    const failing = newPendingLayer();
    const create_layer = jest.spyOn( collection, "_createLayer" )
        .mockReturnValueOnce( successful.layer )
        .mockReturnValueOnce( failing.layer );

    try {
        expect( viewer.isIdle ).toBe( true );
        const added = collection.add( {} );
        const rejected = collection.insert( 0, {} );
        const failure = expect( rejected ).rejects.toThrow( "init failed" );

        expect( viewer.isIdle ).toBe( false );
        expect( collection.num_layers ).toBe( 0 );

        successful.resolve();
        await expect( added ).resolves.toBe( successful.layer );
        expect( viewer.isIdle ).toBe( false );
        expect( collection.num_layers ).toBe( 1 );

        failing.reject( new Error( "init failed" ) );
        await failure;
        expect( viewer.isIdle ).toBe( true );
        expect( collection.num_layers ).toBe( 1 );
    }
    finally {
        create_layer.mockRestore();
    }
} );
