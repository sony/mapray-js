import Globe from "../dist/es/Globe";
import GeoPoint from "../dist/es/GeoPoint";


const DEM_ELEVATION = 100;

// メルカトルの範囲 (緯度 ±85.05°) の外
const OUTSIDE = [
    [ "north of the Mercator range",  93.8,  86.56 ],
    [ "at the north pole",            93.8,  90.0  ],
    [ "south of the Mercator range",  93.8, -86.56 ],
];


function createGlobeStub( onRead )
{
    return {
        status: Globe.Status.READY,
        getTilePos: Globe.prototype.getTilePos,
        root_flake: { belt: { rho: 0 } },
        _belt: () => ({ root_flake: { binary_manager: { getElevation: pos => onRead( pos[0], pos[1] ) } } }),
    };
}


/**
 * 標高と、DEM を読んだタイル座標 (読まなかったら null) を返す
 */
const METHODS = [
    [ "Globe.getElevation", ( lon, lat ) => {
        let pos = null;
        const globe = createGlobeStub( ( xt, yt ) => { pos = [ xt, yt ]; return DEM_ELEVATION; } );
        const elevation = Globe.prototype.getElevation.call( globe, new GeoPoint( lon, lat ) );
        return { elevation, pos };
    } ],
    [ "FixedDemReader.getElevation", ( lon, lat ) => {
        let pos = null;
        const reader = new Globe.FixedDemReader( createGlobeStub() );
        reader._read = ( xt, yt ) => { pos = [ xt, yt ]; return DEM_ELEVATION; };
        const elevation = reader.getElevation( new GeoPoint( lon, lat ), 10 );
        return { elevation, pos };
    } ],
];


describe.each( METHODS )( "%s: range of the tile position", ( _name, read ) => {

    test( "reads the DEM inside the Mercator range", () => {
        expect( read( 139.7, 35.7 ).elevation ).toBe( DEM_ELEVATION );
    } );

    test( "reads the same position for a longitude out of [-180, 180) as for the wrapped one", () => {
        const wrapped   = read( -180, 10 );
        const unwrapped = read(  540, 10 );
        expect( unwrapped.elevation ).toBe( DEM_ELEVATION );
        expect( unwrapped.pos ).toEqual( wrapped.pos );
    } );

    test.each( OUTSIDE )( "returns 0 %s without reading the DEM", ( _case, lon, lat ) => {
        const { elevation, pos } = read( lon, lat );
        expect( elevation ).toBe( 0 );
        expect( pos ).toBeNull();
    } );

} );
