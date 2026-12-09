import PolygonEntity from "../dist/es/PolygonEntity";
import Entity from "../dist/es/Entity";


function newScene()
{
    // The producers only mark themselves dirty during construction;
    // triangulation is deferred to rendering, and `glenv` is dereferenced
    // solely when a mesh or material is created for rendering.
    return {
        glenv: {},
    };
}


// PolygonEntity exposes no public getter for color and opacity.
function colorOf( entity )
{
    return Array.from( entity._color );
}


test( "PolygonEntity without JSON has default properties", () => {
    const entity = new PolygonEntity( newScene() );

    expect( colorOf( entity ) ).toEqual( [ 1, 1, 1 ] );
    expect( entity._opacity ).toBe( 1.0 );
    expect( entity.extruded_height ).toBe( 0.0 );
    expect( entity.boundaries.length ).toBe( 0 );
} );


test( "PolygonEntity applies color given in JSON", () => {
    const entity = new PolygonEntity( newScene(), {
        json: { boundaries: [], color: [ 0.2, 0.4, 0.6 ] },
    } );

    expect( colorOf( entity ) ).toEqual( [ 0.2, 0.4, 0.6 ] );
} );


test( "PolygonEntity applies opacity and extruded_height given in JSON", () => {
    const entity = new PolygonEntity( newScene(), {
        json: { boundaries: [], opacity: 0.3, extruded_height: 50 },
    } );

    expect( entity._opacity ).toBe( 0.3 );
    expect( entity.extruded_height ).toBe( 50 );
    expect( colorOf( entity ) ).toEqual( [ 1, 1, 1 ] );
} );


test( "PolygonEntity applies boundaries given in JSON", () => {
    const entity = new PolygonEntity( newScene(), {
        json: {
            boundaries: [
                {
                    num_points: 3,
                    points: [
                        139.70, 35.60, 0,
                        139.80, 35.60, 0,
                        139.75, 35.70, 0,
                    ],
                },
            ],
            color: [ 0.2, 0.4, 0.6 ],
        },
    } );

    expect( entity.boundaries.length ).toBe( 1 );
    expect( colorOf( entity ) ).toEqual( [ 0.2, 0.4, 0.6 ] );
} );


test( "PolygonEntity in clamp mode applies properties given in JSON", () => {
    const entity = new PolygonEntity( newScene(), {
        json: {
            altitude_mode: "clamp",
            boundaries: [
                {
                    num_points: 3,
                    points: [
                        139.70, 35.60, 0,
                        139.80, 35.60, 0,
                        139.75, 35.70, 0,
                    ],
                },
            ],
            color: [ 0.2, 0.4, 0.6 ],
            opacity: 0.3,
            extruded_height: 50,
        },
    } );

    expect( entity.getFlakePrimitiveProducer() ).toBeDefined();
    expect( entity.getPrimitiveProducer() ).toBeUndefined();
    expect( colorOf( entity ) ).toEqual( [ 0.2, 0.4, 0.6 ] );
    expect( entity._opacity ).toBe( 0.3 );
    expect( entity.extruded_height ).toBe( 50 );
    expect( entity.boundaries.length ).toBe( 1 );
} );


test( "PolygonEntity.setExtrudedHeight does not notify the producer when the height is unchanged", () => {
    const entity = new PolygonEntity( newScene() );
    const spy = jest.spyOn( entity._producer, "onChangeExtruded" );

    entity.setExtrudedHeight( 0.0 );

    expect( spy ).not.toHaveBeenCalled();
} );


test( "PolygonEntity.setExtrudedHeight notifies the producer once when the height changes", () => {
    const entity = new PolygonEntity( newScene() );
    const spy = jest.spyOn( entity._producer, "onChangeExtruded" );

    entity.setExtrudedHeight( 50.0 );

    expect( entity.extruded_height ).toBe( 50.0 );
    expect( spy ).toHaveBeenCalledTimes( 1 );
} );


test( "PolygonEntity.setRenderType does not notify the producer when the type is unchanged", () => {
    const entity = new PolygonEntity( newScene() );
    const spy = jest.spyOn( entity._producer, "onChangeExtruded" );

    entity.setRenderType( Entity.RenderType.NORMAL );

    expect( spy ).not.toHaveBeenCalled();
} );


test( "PolygonEntity.setRenderType notifies the producer once when the type changes", () => {
    const entity = new PolygonEntity( newScene() );
    const spy = jest.spyOn( entity._producer, "onChangeExtruded" );

    entity.setRenderType( Entity.RenderType.BAKE );

    expect( spy ).toHaveBeenCalledTimes( 1 );
} );


test( "PolygonEntity.setBakeTarget notifies the producer", () => {
    const entity = new PolygonEntity( newScene() );
    const spy = jest.spyOn( entity._producer, "onChangeProperty" );

    entity.setBakeTarget( Entity.BakeTarget.STRUCTURE );

    expect( entity.bake_target ).toBe( Entity.BakeTarget.STRUCTURE );
    expect( spy ).toHaveBeenCalledTimes( 1 );
} );


test( "PolygonEntity applies extruded_height in JSON without calling an overridden setExtrudedHeight", () => {
    class SubPolygonEntity extends PolygonEntity {
        #calls = [];
        setExtrudedHeight( height ) {
            this.#calls.push( height );
            super.setExtrudedHeight( height );
        }
        get calls() { return this.#calls; }
    }

    const entity = new SubPolygonEntity( newScene(), {
        json: { boundaries: [], extruded_height: 50 },
    } );

    expect( entity.extruded_height ).toBe( 50 );
    expect( entity.calls ).toEqual( [] );

    entity.setExtrudedHeight( 70 );

    expect( entity.extruded_height ).toBe( 70 );
    expect( entity.calls ).toEqual( [ 70 ] );
} );
