import MaterialCache from "../dist/es/MaterialCache";


function createFilledCache() {
    const cache = new MaterialCache();
    cache.surface_material = { dispose: jest.fn() };
    cache.pin_pick_material = { dispose: jest.fn() };
    return cache;
}


test( "dispose() disposes every material that was created", () => {
    const cache = createFilledCache();
    const { surface_material, pin_pick_material } = cache;

    cache.dispose();

    expect( surface_material.dispose ).toHaveBeenCalledTimes( 1 );
    expect( pin_pick_material.dispose ).toHaveBeenCalledTimes( 1 );
} );


test( "dispose() leaves no material in the cache", () => {
    const cache = createFilledCache();

    cache.dispose();

    expect( cache.surface_material ).toBeUndefined();
    expect( cache.pin_pick_material ).toBeUndefined();
} );


test( "a second dispose() does not dispose the materials again", () => {
    const cache = createFilledCache();
    const { surface_material } = cache;

    cache.dispose();
    cache.dispose();

    expect( surface_material.dispose ).toHaveBeenCalledTimes( 1 );
} );
