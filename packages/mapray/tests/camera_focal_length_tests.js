// Camera.getFocalLength() のユニットテスト。
// 対角線画角から求めた値が、Camera 自身の射影行列による 1 単位の画面上の大きさと一致することを検証する。
import GeoMath from "../dist/es/GeoMath";
import Camera from "../dist/es/Camera";


const VIEWPORTS = [ [ 1920, 1080 ], [ 1080, 1920 ], [ 800, 800 ], [ 2560, 1080 ], [ 1, 1000 ] ];
const FOVS = [ 10, 46, 60, 90, 120 ];


function createCamera( width, height, fov )
{
    const camera = new Camera( { width, height } );
    camera.fov = fov;
    return camera;
}


/** 射影行列で点を変換して w で割る */
function project( m, [ x, y, z ] )
{
    const w = m[3] * x + m[7] * y + m[11] * z + m[15];
    return [ ( m[0] * x + m[4] * y + m[8] * z + m[12] ) / w, ( m[1] * x + m[5] * y + m[9] * z + m[13] ) / w ];
}


test( "getFocalLength equals height over 2 tan(fov / 2) scaled from the diagonal to the height", () => {
    for ( const [ width, height ] of VIEWPORTS ) {
        const diagonal = Math.sqrt( width * width + height * height );
        for ( const fov of FOVS ) {
            // 2 tan(fov_v / 2): 縦の画角の正接は対角線の画角の正接を height / diagonal 倍したもの
            const vertical_tan2 = 2 * Math.tan( fov * GeoMath.DEGREE / 2 ) * height / diagonal;
            const k = createCamera( width, height, fov ).getFocalLength();
            expect( [ width, height, fov, k / (height / vertical_tan2) ] ).toEqual( [ width, height, fov, expect.closeTo( 1, 12 ) ] );
        }
    }
} );


test( "a unit offset at distance D moves getFocalLength() / D pixels under the camera projection", () => {
    for ( const [ width, height ] of VIEWPORTS ) {
        for ( const fov of FOVS ) {
            const camera = createCamera( width, height, fov );
            const to_canvas = camera.getViewToCanvas( GeoMath.createMatrix() );
            const distance = 250;
            // 視点空間は −Z が前、+Y が上。キャンバスは y が下向き
            const center = project( to_canvas, [ 0, 0, -distance ] );
            const up     = project( to_canvas, [ 0, 1, -distance ] );
            const right  = project( to_canvas, [ 1, 0, -distance ] );
            const expected = camera.getFocalLength() / distance;
            expect( (center[1] - up[1]) / expected ).toBeCloseTo( 1, 9 );
            expect( (right[0] - center[0]) / expected ).toBeCloseTo( 1, 9 );
        }
    }
} );


test( "getFocalLength treats fov as diagonal, not vertical", () => {
    const [ width, height, fov ] = [ 1920, 1080, 46 ];
    const vertical_reading = height / (2 * Math.tan( fov * GeoMath.DEGREE / 2 ));
    const k = createCamera( width, height, fov ).getFocalLength();
    expect( k / vertical_reading ).toBeCloseTo( Math.sqrt( width * width + height * height ) / height, 12 );
    expect( Math.abs( k - vertical_reading ) / k ).toBeGreaterThan( 0.5 );

    // 正方形では縦の画角 fov_v = 2 atan(tan(fov / 2) / √2) に対して height / (2 tan(fov_v / 2)) になる
    const square = createCamera( 800, 800, fov ).getFocalLength();
    const fov_v = 2 * Math.atan( Math.tan( fov * GeoMath.DEGREE / 2 ) / Math.SQRT2 );
    expect( square / (800 / (2 * Math.tan( fov_v / 2 ))) ).toBeCloseTo( 1, 12 );
    expect( square / (800 / (2 * Math.tan( fov * GeoMath.DEGREE / 2 ))) ).toBeCloseTo( Math.SQRT2, 12 );
} );


test( "getFocalLength scales linearly with height at a fixed fov and aspect", () => {
    const base = createCamera( 160, 90, 46 ).getFocalLength();
    for ( const scale of [ 2, 7.5, 12 ] ) {
        expect( createCamera( 160 * scale, 90 * scale, 46 ).getFocalLength() / base ).toBeCloseTo( scale, 12 );
    }
} );


test( "getFocalLength follows a resize of the canvas size object", () => {
    const size = { width: 400, height: 300 };
    const camera = new Camera( size );
    const before = camera.getFocalLength();
    size.width = 800;
    size.height = 600;
    expect( camera.getFocalLength() / before ).toBeCloseTo( 2, 12 );
} );
