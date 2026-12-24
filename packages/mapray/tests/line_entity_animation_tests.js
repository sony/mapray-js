// MarkerLineEntity と PathEntity のアニメーションの結合が、各パラメータの setter に曲線の値を渡すことを検証する。
import MarkerLineEntity from "../dist/es/MarkerLineEntity";
import PathEntity from "../dist/es/PathEntity";
import * as animation from "../dist/es/animation/animation";


const { Type, Time, Updater, KFLinearCurve, TypeMismatchError } = animation;


function newScene()
{
    return {
        glenv: {},
    };
}


function linearCurve( type_name, values )
{
    const keyframes = [];
    values.forEach( ( value, index ) => { keyframes.push( Time.fromNumber( index ), value ); } );
    return new KFLinearCurve( Type.find( type_name ), keyframes );
}


// [結合の名前, 型, 時刻 0 と 1 のキーフレームの値, 時刻 0.5 の値, getter]
const PARAMETERS = [
    [ "dash_gap_color",   "vector3", [ [ 0, 0.25, 1 ], [ 1, 0.75, 0 ] ], [ 0.5, 0.5, 0.5 ], entity => Array.from( entity.dash_gap_color ) ],
    [ "dash_gap_opacity", "number",  [ 1, 0 ],                       0.5,               entity => entity.dash_gap_opacity ],
    [ "outline_color",    "vector3", [ [ 0, 0.25, 1 ], [ 1, 0.75, 0 ] ], [ 0.5, 0.5, 0.5 ], entity => Array.from( entity.outline_color ) ],
    [ "outline_width",    "number",  [ 0, 4 ],                       2,                 entity => entity.outline_width ],
];


describe.each( [
    [ "MarkerLineEntity", MarkerLineEntity ],
    [ "PathEntity",       PathEntity ],
] )( "%s animation", ( _name, EntityClass ) => {

    test.each( PARAMETERS )( "%s is listed as a %s parameter", ( id, type_name ) => {
        const parameter = new EntityClass( newScene() ).animation.enumSupportedParameters().find( item => item.id === id );
        expect( parameter.types ).toEqual( [ Type.find( type_name ) ] );
    } );


    test.each( PARAMETERS )( "%s follows the bound %s curve", ( id, type_name, values, middle, getter ) => {
        const entity = new EntityClass( newScene() );
        const updater = new Updater();
        entity.animation.bind( id, updater, linearCurve( type_name, values ) );

        updater.update( Time.fromNumber( 0.5 ) );
        expect( getter( entity ) ).toEqual( middle );

        updater.update( Time.fromNumber( 1 ) );
        expect( getter( entity ) ).toEqual( values[1] );
    } );


    test.each( PARAMETERS )( "%s rejects a curve of another type than %s", ( id, type_name ) => {
        const other = type_name === "number" ? linearCurve( "vector3", [ [ 0, 0, 0 ], [ 1, 1, 1 ] ] ) : linearCurve( "number", [ 0, 1 ] );
        expect( () => new EntityClass( newScene() ).animation.bind( id, new Updater(), other ) ).toThrow( TypeMismatchError );
    } );

} );
