import fs from "fs";
import path from "path";
import * as AtmosphereQuality from "../dist/es/AtmosphereQuality";
import Atmosphere from "../dist/es/Atmosphere";


const SRC_DIR = path.join( __dirname, "../src" );

const sourceFiles = dir => fs.readdirSync( dir, { withFileTypes: true } ).flatMap( e =>
    e.isDirectory() ? sourceFiles( path.join( dir, e.name ) )
                    : /\.(ts|js)$/.test( e.name ) ? [ path.join( dir, e.name ) ] : [] );


// 品質の判定が読み手ごとに書かれると、1 箇所だけ minimal や low の扱いが食い違う。
// 表 (AtmosphereQuality.FEATURES) を唯一の出どころにしておく。
test( "no code outside the table decides by comparing quality names", () => {
    // 文字列でも列挙子でも、左右どちらに書いても捕まえる。
    const NAME = `(?:["'](?:minimal|low|medium|high)["']|(?:\\w+\\.)*Quality\\.(?:MINIMAL|LOW|MEDIUM|HIGH)\\b)`;
    const pattern = new RegExp( `[qQ]uality\\w*\\s*[!=]==?\\s*${ NAME }|${ NAME }\\s*[!=]==?\\s*\\(?\\s*[\\w.]*[qQ]uality|case\\s+${ NAME }` );
    const offenders = sourceFiles( SRC_DIR )
        .filter( f => !f.endsWith( "AtmosphereQuality.ts" ) )
        // 影のプリセット (DeviceProfile.ShadowQuality) は大気の品質とは別の値域
        .filter( f => !f.endsWith( "LightShadow.ts" ) )
        .filter( f => pattern.test( fs.readFileSync( f, "utf8" ) ) )
        .map( f => path.relative( SRC_DIR, f ) );
    expect( offenders ).toEqual( [] );
} );


test( "the table has every quality", () => {
    expect( Object.keys( AtmosphereQuality.FEATURES ).sort() )
        .toEqual( Object.values( Atmosphere.Quality ).sort() );
} );


test( "a quality missing from the table is treated as low", () => {
    expect( AtmosphereQuality.featuresOf( "ultra" ) ).toBe( AtmosphereQuality.FEATURES.low );
} );
