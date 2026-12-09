/**
 * USGS の地震カタログから、例が読む地震の一覧 (earthquakes.json) を作る
 *
 * 使い方:
 *   node examples/data/earthquakes/fetch-usgs.mjs 2025-11-01 2026-11-01 4.5 examples/data/earthquakes/earthquakes.json
 *   (引数は 開始日・終了日 (終了日は含まない)・最小マグニチュード・出力先)
 *
 * 出力: { source, query, fields, events }。events は fields の順の配列
 * [ 経度 (度), 緯度 (度), 震源の深さ (km), マグニチュード, 発生時刻 (UNIX ミリ秒), 場所の説明 ] を発生順に並べたもの。
 * 標準出力に件数を出す。
 */
import fs from "fs";

const [ start, end, min_magnitude, out_path ] = process.argv.slice( 2 );
if ( !start || !end || !min_magnitude || !out_path ) {
    console.error( "usage: node fetch-usgs.mjs <start YYYY-MM-DD> <end YYYY-MM-DD> <min magnitude> <output .json>" );
    process.exit( 1 );
}

const query = `https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&orderby=time-asc`
            + `&starttime=${start}&endtime=${end}&minmagnitude=${min_magnitude}`;
const response = await fetch( query );
if ( !response.ok ) {
    throw new Error( "USGS query failed: " + response.status );
}
const geojson = await response.json();

const events = geojson.features.map( feature => {
    const [ lon, lat, depth ] = feature.geometry.coordinates;
    const p = feature.properties;
    return [ +lon.toFixed( 3 ), +lat.toFixed( 3 ), +depth.toFixed( 1 ), p.mag, p.time, p.place ?? "" ];
} );

fs.writeFileSync( out_path, JSON.stringify( {
    source: "U.S. Geological Survey, Earthquake Hazards Program (public domain)",
    query,
    fields: [ "longitude", "latitude", "depth_km", "magnitude", "time_ms", "place" ],
    events,
} ) );
console.log( `${events.length} events -> ${out_path}` );
