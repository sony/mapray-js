// テスト用の SPZ を作る。出力はリポジトリに入れる
//
//   node scripts/generate-splat-test-data.mjs
//
// jest からは @adobe/spz を読めない (import.meta.url を使う ESM) ので、書き出したファイルを読ませる。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import createSpzModule from "@adobe/spz";


const HERE = path.dirname( fileURLToPath( import.meta.url ) );
const OUT = path.resolve( HERE, "../tests/splat_loader_tests/tiny.spz" );


function normalized( q )
{
    const n = Math.hypot( ...q );
    return q.map( v => v / n );
}


// 元データの座標系 (x 右・y 下・z 前)。scale は log、alpha はシグモイドを通す前、rotation は (x, y, z, w)
const SPLATS = [
    { position: [ 1.5, -2, 3 ],   scale: [ -2, -1, 0.5 ], alpha: 2,  color: [ 0.5, -1, 1.5 ],
      rotation: [ 0, 0, 0, 1 ],          sh: [ 0.25, -0.5, 0.125,   0, 0.5, -0.25,   -0.125, 0, 0.75 ] },
    { position: [ -4, 0.25, 0.5 ], scale: [ 0, 0, 0 ],      alpha: -1, color: [ 0, 0, 0 ],
      rotation: normalized( [ 0.5, -0.7, 0.4, 0.3 ] ), sh: [ 0, 0, 0,   0, 0, 0,   0, 0, 0 ] },
];


const spz = await createSpzModule();
const cloud = {
    numPoints:   SPLATS.length,
    shDegree:    1,
    antialiased: true,
    extensions:  [],
    positions:   new Float32Array( SPLATS.flatMap( s => s.position ) ),
    scales:      new Float32Array( SPLATS.flatMap( s => s.scale ) ),
    rotations:   new Float32Array( SPLATS.flatMap( s => s.rotation ) ),
    alphas:      new Float32Array( SPLATS.map( s => s.alpha ) ),
    colors:      new Float32Array( SPLATS.flatMap( s => s.color ) ),
    // splat ごとに係数番号が外側・色の成分が内側
    sh:          new Float32Array( SPLATS.flatMap( s => s.sh ) ),
};
// SH を 8 bit で持たせ、量子化の誤差を内部表現 (u8) と同じ程度に抑える
const bytes = spz.saveSpzToBuffer( cloud, {
    version:    spz.LATEST_SPZ_HEADER_VERSION,
    from:       spz.CoordinateSystem.RDF,
    sh1Bits:    8,
    shRestBits: 8,
} );

fs.mkdirSync( path.dirname( OUT ), { recursive: true } );
fs.writeFileSync( OUT, bytes );
console.log( `${path.relative( process.cwd(), OUT )}: ${bytes.length} bytes` );
