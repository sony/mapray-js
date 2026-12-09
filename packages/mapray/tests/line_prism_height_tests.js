// createMesh は new Mesh( glenv ) を呼ぶので GL なしでは最後まで通せない。
// そのため、手前で作られる prism の頂点配列を _createVerticesForPrism から受け取って比べる。

import MarkerLineEntity from "../dist/es/MarkerLineEntity";
import Entity from "../dist/es/Entity";
import AltitudeMode from "../dist/es/AltitudeMode";
import FlakeMesh from "../dist/es/FlakeMesh";


function newScene( globe )
{
    return {
        glenv: {},
        viewer: { globe },
    };
}


// 地球全体のキャッシュの状態を表す。読み込みが進むと高さが変わる。
function newGlobe()
{
    return {
        height_range: { min: 0, max: 8.71 },
        findRegionHeightsWithArcHeight() { return this.height_range; },
    };
}


function newSamplerProvider( grid_height_of )
{
    return {
        newSampler: () => ( { sample: grid_height_of } ),
        newLinearSampler: () => ( { sample: () => 0 } ),
    };
}


function prismVerticesOf( entity, area, dpows, sampler_provider, height_range )
{
    const producer = entity._producer;
    const original = producer._createVerticesForPrism;
    let vertices;
    const spy = jest.spyOn( producer, "_createVerticesForPrism" ).mockImplementation( function( ...args ) {
        vertices = original.apply( this, args );
        return vertices;
    } );
    try {
        producer.createMesh( area, dpows, sampler_provider, height_range );
    }
    catch ( _e ) {
        // new Mesh( glenv ) が GL なしで失敗する
    }
    spy.mockRestore();
    return vertices;
}


function newBakeLine( globe )
{
    const entity = new MarkerLineEntity( newScene( globe ) );
    entity.setAltitudeMode( AltitudeMode.CLAMP );
    entity.setRenderType( Entity.RenderType.BAKE );
    entity.addPoints( [139.70, 35.60, 0, 139.72, 35.61, 0, 139.73, 35.63, 0] );
    return entity;
}


const AREA = { z: 0, x: 0, y: 0 };
const DPOWS = [3, 3];


test( "the flake height range includes the rounded grid values", () => {
    const height = 0.1;
    const grid = FlakeMesh.sampleHeightGrid( AREA, DPOWS, newSamplerProvider( () => height ) );
    const stored_height = grid.heights[grid.grid_w + 1];

    expect( stored_height ).not.toBe( height );
    expect( grid.height_min ).toBe( stored_height );
    expect( grid.height_max ).toBe( stored_height );
} );


test( "the prism vertices of a BAKE line do not change when the globe cache changes", () => {
    const globe = newGlobe();
    const entity = newBakeLine( globe );
    const sampler_provider = newSamplerProvider( ( x, y ) => 5 + x - y );

    const height_range = FlakeMesh.sampleHeightGrid( AREA, DPOWS, sampler_provider );
    const new_sampler = jest.spyOn( sampler_provider, "newSampler" );
    const before = prismVerticesOf( entity, AREA, DPOWS, sampler_provider, height_range );
    globe.height_range = { min: -3, max: 7.43 };
    const after = prismVerticesOf( entity, AREA, DPOWS, sampler_provider, height_range );

    expect( new_sampler ).not.toHaveBeenCalled();

    expect( before ).toBeInstanceOf( Float32Array );
    expect( before.length ).toBeGreaterThan( 0 );
    expect( Array.from( after ) ).toEqual( Array.from( before ) );
} );


test( "the prism vertices of a BAKE line change when only the terrain mesh height range changes", () => {
    const entity = newBakeLine( newGlobe() );

    const provider = newSamplerProvider( () => 0 );
    const low  = prismVerticesOf( entity, AREA, DPOWS, provider, { height_min: 0, height_max: 0 } );
    const high = prismVerticesOf( entity, AREA, DPOWS, provider, { height_min: 0, height_max: 2000 } );

    expect( Array.from( high ) ).not.toEqual( Array.from( low ) );
} );
