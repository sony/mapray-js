import PathEntity from "../dist/es/PathEntity";


function newScene()
{
    return {
        glenv: {},
    };
}


test( "PathEntity.num_points starts at zero", () => {
    const entity = new PathEntity( newScene() );
    expect( entity.num_points ).toBe( 0 );
} );


test( "PathEntity.addPoints stores points and lengths in parallel", () => {
    const entity = new PathEntity( newScene() );
    entity.addPoints(
        [
            139.7, 35.6, 0,
            139.8, 35.7, 10,
            139.9, 35.8, 20,
        ],
        [ 0, 1000, 2000 ]
    );
    expect( entity.num_points ).toBe( 3 );
    expect( entity.getPointAt( 0 ) ).toEqual( [ 139.7, 35.6, 0 ] );
    expect( entity.getPointAt( 2 ) ).toEqual( [ 139.9, 35.8, 20 ] );
    expect( entity.getLengthAt( 0 ) ).toBe( 0 );
    expect( entity.getLengthAt( 1 ) ).toBe( 1000 );
    expect( entity.getLengthAt( 2 ) ).toBe( 2000 );
} );


test( "PathEntity.addPoints rejects mismatched lengths", () => {
    const entity = new PathEntity( newScene() );
    // 3 positions but 4 length entries → must throw.
    expect( () => entity.addPoints(
        [ 139.7, 35.6, 0,  139.8, 35.7, 10,  139.9, 35.8, 20 ],
        [ 0, 1000, 2000, 3000 ]
    ) ).toThrow();
} );


test( "PathEntity.getLengthAt supports negative indices", () => {
    const entity = new PathEntity( newScene() );
    entity.addPoints(
        [ 139.7, 35.6, 0,  139.8, 35.7, 10,  139.9, 35.8, 20 ],
        [ 0, 1000, 2000 ]
    );
    expect( entity.getLengthAt( -1 ) ).toBe( 2000 );
    expect( entity.getLengthAt( -3 ) ).toBe( 0 );
} );


test( "PathEntity.removePointAt removes both position and length entries", () => {
    const entity = new PathEntity( newScene() );
    entity.addPoints(
        [ 139.7, 35.6, 0,  139.8, 35.7, 10,  139.9, 35.8, 20 ],
        [ 0, 1000, 2000 ]
    );
    entity.removePointAt( 1 );
    expect( entity.num_points ).toBe( 2 );
    expect( entity.getPointAt( 0 ) ).toEqual( [ 139.7, 35.6, 0 ] );
    expect( entity.getPointAt( 1 ) ).toEqual( [ 139.9, 35.8, 20 ] );
    expect( entity.getLengthAt( 0 ) ).toBe( 0 );
    expect( entity.getLengthAt( 1 ) ).toBe( 2000 );
} );


test( "PathEntity.removeAllPoints empties both buffers", () => {
    const entity = new PathEntity( newScene() );
    entity.addPoints(
        [ 139.7, 35.6, 0,  139.8, 35.7, 10 ],
        [ 0, 1000 ]
    );
    entity.removeAllPoints();
    expect( entity.num_points ).toBe( 0 );
} );


test( "PathEntity.getLengthAt throws on out-of-range index", () => {
    const entity = new PathEntity( newScene() );
    entity.addPoints(
        [ 139.7, 35.6, 0 ],
        [ 0 ]
    );
    expect( () => entity.getLengthAt( 5 ) ).toThrow();
    expect( () => entity.getLengthAt( -5 ) ).toThrow();
} );
