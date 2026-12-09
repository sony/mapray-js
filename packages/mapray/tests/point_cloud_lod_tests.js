// 点群の LOD の選択を検証する。
// 既定値 `AUTO` では、点密度が `points_per_pixel` を下回ると一段階詳細なレベルを選ぶ。
// WebGPU で `NEAREST_LEVEL` を指定した場合だけ、目標密度を挟む二つのレベルのうち近い方を選ぶ。
import PointCloud from "../dist/es/PointCloud";
import PointCloudBoxCollector from "../dist/es/PointCloudBoxCollector";


const TARGET = 0.7;

/** 目標との隔たり (1 以上の比)。降りるべきなのは子の隔たりが親の隔たり以下のとき */
function gap( ppp )
{
    return ppp < TARGET ? TARGET / ppp : ppp / TARGET;
}


/** 目標・親・子だけを渡して近い側の判定をさせる (traverse の外側は関係しない) */
function decide( box_ppp, child_ppp )
{
    const collector = Object.create( PointCloudBoxCollector.prototype );
    collector._points_per_pixel = TARGET;
    return collector._descendsToNextLevel( box_ppp, child_ppp );
}


// 親の不足と子の行き過ぎの組。生スキャンの最下層は 1 レベルで 7 倍を超える
const CASES = [
    { box_ppp: 0.60, child_ppp: 1.20 },
    { box_ppp: 0.69, child_ppp: 4.97 },
    { box_ppp: 0.35, child_ppp: 0.70 },
    { box_ppp: 0.10, child_ppp: 0.72 },
    { box_ppp: 0.45, child_ppp: 0.95 },
];


describe( "PointCloud.lod_mode", () => {

    test( "the default is AUTO", () => {
        expect( PointCloud.lod_mode ).toBe( PointCloud.LodMode.AUTO );
        // 静的初期化子は名前空間の enum を参照できず 0 を直接書いているので、値のずれも落とす
        expect( PointCloud.LodMode.AUTO ).toBe( 0 );
        expect( PointCloud.lod_debug ).toBe( false );
    } );

    test( "only 3 modes are selectable", () => {
        expect( Object.keys( PointCloud.LodMode ).filter( k => isNaN( Number( k ) ) ).sort() )
            .toEqual( [ "AUTO", "DESCEND_BELOW_TARGET", "NEAREST_LEVEL" ] );
    } );

    test( "only NEAREST_LEVEL on WebGPU picks the nearer side", () => {
        const { AUTO, NEAREST_LEVEL, DESCEND_BELOW_TARGET } = PointCloud.LodMode;
        expect( PointCloudBoxCollector.selectsNearestLevel( "webgpu", NEAREST_LEVEL ) ).toBe( true );
        expect( PointCloudBoxCollector.selectsNearestLevel( "webgpu", AUTO ) ).toBe( false );
        expect( PointCloudBoxCollector.selectsNearestLevel( "webgpu", DESCEND_BELOW_TARGET ) ).toBe( false );
    } );

    test( "WebGL2 descends like Base regardless of the setting", () => {
        for ( const mode of [ PointCloud.LodMode.AUTO, PointCloud.LodMode.NEAREST_LEVEL,
                              PointCloud.LodMode.DESCEND_BELOW_TARGET ] ) {
            expect( PointCloudBoxCollector.selectsNearestLevel( "webgl2", mode ) ).toBe( false );
        }
    } );

    test( "NEAREST_LEVEL picks the side nearer to the target", () => {
        for ( const { box_ppp, child_ppp } of CASES ) {
            expect( decide( box_ppp, child_ppp ) ).toBe( gap( child_ppp ) <= gap( box_ppp ) );
        }
    } );

    test( "NEAREST_LEVEL does not descend to the side that overshoots more", () => {
        expect( decide( 0.60, 1.20 ) ).toBe( false );
        expect( decide( 0.69, 4.97 ) ).toBe( false );
    } );

} );
