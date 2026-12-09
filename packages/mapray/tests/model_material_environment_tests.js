// glTF が読むビューのブロック (u_view) のうち、環境の入力 (太陽・月の視半径) のユニットテスト。
import { SHARED_BLOCK_ENTRIES } from "../dist/es/StageBlocks";
import { createViewStage, stageValuesOf } from "./helpers/stage_uniforms";


/** 新しいステージでビューのブロックの値を作り、名前でルックアップできるようにする */
function recordUniforms( viewer )
{
    return new Map( Object.entries( stageValuesOf( createViewStage( { viewer } ), SHARED_BLOCK_ENTRIES.view ) ) );
}


// --- 太陽・月の視半径 --------------------------------------------------------

test( "the sun and moon reach the shader as the sine of their angular radius", () => {
    const sun  = { sun_direction: [ 0, 0, 1 ], angular_diameter_degree: 0.5334 };
    const moon = { moon_direction: [ 0, 1, 0 ], angular_diameter_degree: 0.5181 };
    const values = recordUniforms( { sun, moon } );

    expect( values.get( "u_sun_sin_radius" ) ).toBeCloseTo( Math.sin( 0.2667 * Math.PI / 180 ), 12 );
    expect( values.get( "u_moon_sin_radius" ) ).toBeCloseTo( Math.sin( 0.25905 * Math.PI / 180 ), 12 );
} );


test( "the disc radius uniforms follow the sun and moon angular diameters in each stage", () => {
    const sun  = { sun_direction: [ 0, 0, 1 ], angular_diameter_degree: 0.5334 };
    const moon = { moon_direction: [ 0, 1, 0 ], angular_diameter_degree: 0.5181 };
    const sinRadius = degree => Math.sin( 0.5 * degree * Math.PI / 180 );

    const first = recordUniforms( { sun, moon } );
    expect( first.get( "u_sun_sin_radius" ) ).toBeCloseTo( sinRadius( 0.5334 ), 6 );
    expect( first.get( "u_moon_sin_radius" ) ).toBeCloseTo( sinRadius( 0.5181 ), 6 );

    sun.angular_diameter_degree = 1.0;
    expect( recordUniforms( { sun, moon } ).get( "u_sun_sin_radius" ) ).toBeCloseTo( sinRadius( 1.0 ), 6 );
} );
