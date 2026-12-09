/**
 * 都営バスの GTFS-JP から、例が読む 1 日分の運行 (toei-bus.json) を作る
 *
 * 使い方:
 *   curl -sSfL -o ToeiBus-GTFS.zip https://api-public.odpt.org/api/v4/files/Toei/data/ToeiBus-GTFS.zip
 *   unzip -q ToeiBus-GTFS.zip -d ToeiBus-GTFS
 *   node examples/data/toei-bus/make-toei-bus.mjs ToeiBus-GTFS 20261109 examples/data/toei-bus/toei-bus.json
 *   (引数は 展開したディレクトリ・運行日 (YYYYMMDD)・出力先)
 *
 * 運行日に走る便のうち、港区の範囲 (AREA) の停留所に止まる便を、始発から終点まで残す。
 * 経路の形状 (shapes.txt) の無い便は除く。
 *
 * 出力: { source, license, feed_version, date, routes, stops, shapes, patterns, trips }
 *   routes   [ 系統名, 色 (RRGGBB) ]
 *   stops    [ 停留所名, 経度 (度), 緯度 (度) ]
 *   shapes   経路の形状。[ 経度, 緯度, 経度, 緯度, ... ] (度)
 *   patterns [ shapes の番号, [ 停留所の番号, 形状の先頭からの距離 (m), ... ] ]。同じ形状を同じ停留所の並びで走る便で共有する
 *   trips    [ routes の番号, patterns の番号, 行き先, 始発の時刻 (0 時からの秒), [ 次の停留所までの秒, ... ] ]
 * 標準出力に件数を出す。
 */
import fs from "fs";
import path from "path";

const AREA = { west: 139.705, east: 139.795, south: 35.625, north: 35.685 };
const DEG = Math.PI / 180;
const EARTH_RADIUS = 6378137;

const [ dir, date, out_path ] = process.argv.slice( 2 );
if ( !dir || !/^\d{8}$/.test( date ?? "" ) || !out_path ) {
    console.error( "usage: node make-toei-bus.mjs <extracted GTFS directory> <service date YYYYMMDD> <output .json>" );
    process.exit( 1 );
}

// 都営バスの GTFS-JP は引用符を使っていないので、カンマで分けるだけで読める
function readCsv( name )
{
    const [ header, ...lines ] = fs.readFileSync( path.join( dir, name ), "utf8" ).replace( /^﻿/, "" ).split( /\r?\n/ );
    if ( header.includes( '"' ) || lines.some( line => line.includes( '"' ) ) ) {
        throw new Error( name + " has quoted fields" );
    }
    const keys = header.split( "," );
    return lines.filter( line => line.length > 0 ).map( line => {
        const values = line.split( "," );
        const row = {};
        keys.forEach( ( key, i ) => { row[key] = values[i] ?? ""; } );
        return row;
    } );
}

const toSeconds = hms => { const [ h, m, s ] = hms.split( ":" ).map( Number ); return h * 3600 + m * 60 + s; };
const halfWidth = text => text.normalize( "NFKC" );

// 運行日に有効なダイヤ
const weekday = [ "sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday" ][
    new Date( Date.UTC( +date.slice( 0, 4 ), +date.slice( 4, 6 ) - 1, +date.slice( 6, 8 ) ) ).getUTCDay() ];
const services = new Set( readCsv( "calendar.txt" )
    .filter( c => c[weekday] === "1" && c.start_date <= date && c.end_date >= date ).map( c => c.service_id ) );
for ( const e of readCsv( "calendar_dates.txt" ) ) {
    if ( e.date !== date ) continue;
    if ( e.exception_type === "1" ) services.add( e.service_id ); else services.delete( e.service_id );
}
if ( services.size === 0 ) throw new Error( "no service runs on " + date );

const all_stops = new Map( readCsv( "stops.txt" ).map( s => [ s.stop_id, s ] ) );
const inArea = s => +s.stop_lon > AREA.west && +s.stop_lon < AREA.east && +s.stop_lat > AREA.south && +s.stop_lat < AREA.north;

const all_trips = new Map( readCsv( "trips.txt" ).filter( t => services.has( t.service_id ) ).map( t => [ t.trip_id, t ] ) );
const stop_times = new Map();
for ( const row of readCsv( "stop_times.txt" ) ) {
    if ( !all_trips.has( row.trip_id ) ) continue;
    let list = stop_times.get( row.trip_id );
    if ( list === undefined ) stop_times.set( row.trip_id, list = [] );
    list.push( { seq: +row.stop_sequence, arrival: toSeconds( row.arrival_time ), departure: toSeconds( row.departure_time ), stop: row.stop_id } );
}

const all_shapes = new Map();
for ( const row of readCsv( "shapes.txt" ) ) {
    let list = all_shapes.get( row.shape_id );
    if ( list === undefined ) all_shapes.set( row.shape_id, list = [] );
    list.push( [ +row.shape_pt_sequence, +row.shape_pt_lon, +row.shape_pt_lat ] );
}
for ( const list of all_shapes.values() ) list.sort( ( a, b ) => a[0] - b[0] );

/** 形状の各点の、先頭からの距離 (m) */
function cumulative( points )
{
    const dist = [ 0 ];
    for ( let i = 1; i < points.length; ++i ) {
        const dx = ( points[i][1] - points[i - 1][1] ) * DEG * EARTH_RADIUS * Math.cos( points[i][2] * DEG );
        const dy = ( points[i][2] - points[i - 1][2] ) * DEG * EARTH_RADIUS;
        dist.push( dist[i - 1] + Math.hypot( dx, dy ) );
    }
    return dist;
}

/**
 * 停留所を形状に投影した、先頭からの距離 (m)。from 番目の区間より前には戻らない
 * (環状の系統で、同じ道を往復で通るときに逆向きの区間へ投影しないため)
 */
function project( points, dist, lon, lat, from )
{
    const kx = DEG * EARTH_RADIUS * Math.cos( lat * DEG ), ky = DEG * EARTH_RADIUS;
    let best = { d2: Infinity, segment: from, s: dist[from] };
    for ( let i = from; i + 1 < points.length; ++i ) {
        const ax = ( points[i][1] - lon ) * kx, ay = ( points[i][2] - lat ) * ky;
        const bx = ( points[i + 1][1] - lon ) * kx, by = ( points[i + 1][2] - lat ) * ky;
        const ex = bx - ax, ey = by - ay;
        const t = Math.min( 1, Math.max( 0, -( ax * ex + ay * ey ) / Math.max( 1e-9, ex * ex + ey * ey ) ) );
        const px = ax + ex * t, py = ay + ey * t;
        const d2 = px * px + py * py;
        if ( d2 < best.d2 ) best = { d2, segment: i, s: dist[i] + ( dist[i + 1] - dist[i] ) * t };
        // 近い候補が見つかったあとで 2 km 離れたら、それより先は見ない
        if ( best.d2 < 50 * 50 && d2 > 2000 * 2000 ) break;
    }
    return best;
}

const routes = [], route_index = new Map();
const route_rows = new Map( readCsv( "routes.txt" ).map( r => [ r.route_id, r ] ) );
const stops = [], stop_index = new Map();
const shapes = [], shape_index = new Map();
const patterns = [], pattern_index = new Map();
const trips = [];
let skipped_no_shape = 0, max_offset = 0;

const indexOf = ( map, list, key, make ) => {
    let i = map.get( key );
    if ( i === undefined ) { i = list.length; list.push( make() ); map.set( key, i ); }
    return i;
};

for ( const [ trip_id, times ] of stop_times ) {
    if ( !times.some( t => inArea( all_stops.get( t.stop ) ) ) ) continue;
    const trip = all_trips.get( trip_id );
    const shape = all_shapes.get( trip.shape_id );
    if ( shape === undefined ) { ++skipped_no_shape; continue; }
    times.sort( ( a, b ) => a.seq - b.seq );

    const route = route_rows.get( trip.route_id );
    const r = indexOf( route_index, routes, trip.route_id, () => [ halfWidth( route.route_short_name ), route.route_color || "808080" ] );
    const sh = indexOf( shape_index, shapes, trip.shape_id, () => shape.flatMap( p => [ +p[1].toFixed( 6 ), +p[2].toFixed( 6 ) ] ) );
    const key = trip.shape_id + "/" + times.map( t => t.stop ).join( " " );
    const p = indexOf( pattern_index, patterns, key, () => {
        const dist = cumulative( shape );
        const list = [];
        let from = 0;
        for ( const t of times ) {
            const s = all_stops.get( t.stop );
            const hit = project( shape, dist, +s.stop_lon, +s.stop_lat, from );
            max_offset = Math.max( max_offset, Math.sqrt( hit.d2 ) );
            from = hit.segment;
            const si = indexOf( stop_index, stops, t.stop, () => [ halfWidth( s.stop_name ), +s.stop_lon, +s.stop_lat ] );
            list.push( si, Math.round( hit.s ) );
        }
        return [ sh, list ];
    } );
    // 各停留所の発車時刻の差。停車時間は GTFS-JP では 0 なので、到着と発車は区別しない
    const deltas = [];
    for ( let i = 1; i < times.length; ++i ) deltas.push( times[i].arrival - times[i - 1].departure );
    trips.push( [ r, p, halfWidth( trip.trip_headsign ), times[0].departure, deltas ] );
}
trips.sort( ( a, b ) => a[3] - b[3] );

const feed = readCsv( "feed_info.txt" )[0];
fs.writeFileSync( out_path, JSON.stringify( {
    source: "Bureau of Transportation, Tokyo Metropolitan Government / Association for Open Data of Public Transportation",
    license: "CC BY 4.0",
    feed_version: feed.feed_version,
    date,
    routes, stops, shapes, patterns, trips,
} ) );
console.log( `${trips.length} trips, ${routes.length} routes, ${stops.length} stops, ${shapes.length} shapes, ${patterns.length} patterns -> ${out_path}` );
console.log( `skipped ${skipped_no_shape} trips without a shape, farthest stop from its shape ${max_offset.toFixed( 0 )} m` );
