/**
 * ランナー本人の GPS ログ (GPX) と大会のコースファイル (GPX) から、例が読む軽い GPX を作る
 *
 * 使い方:
 *   node examples/data/trail-run/make-trail-run.mjs <out.gpx> <course.gpx> <record.gpx> [<record.gpx> ...]
 *   例:
 *     node examples/data/trail-run/make-trail-run.mjs examples/data/trail-run/fuji100.gpx \
 *         raw/26FUJI100mi_ver.1.5.gpx raw/Mt_FUJI100.gpx
 *     node examples/data/trail-run/make-trail-run.mjs examples/data/trail-run/volcano60.gpx \
 *         "raw/【VOLCANO60(2026)】CP gpx(本番用).gpx" raw/VOLCANO60_Part1.gpx raw/VOLCANO_60_part2.gpx
 *
 * 入力: course.gpx は大会のコースファイル。<wpt> の名前と位置だけを使い、記録の軌跡から WPT_RADIUS 以内のものを残す。
 *       record.gpx は時計の記録 (Strava の書き出し)。複数あれば時刻順につなぎ、ファイルごとに <trkseg> を分ける。
 * 出力: GPX 1.1。各点は lat, lon, ele, time と、記録にあれば心拍 (gpxtpx:hr) だけ。
 *       名前・説明・作成アプリ・metadata・気温・ケイデンス・パワーは書かない。標準出力に点の数とバイト数を出す。
 */
import fs from "fs";

// 前に残した点から MIN_DISTANCE 以上動くか MIN_INTERVAL 以上たったら残す
const MIN_DISTANCE = 60;      // m
const MIN_INTERVAL = 300;     // s
// 隣の点との間がこれより空いたら止まっていたとみなし、前後の点を両方残す
const STOP_GAP = 60;          // s
const WPT_RADIUS = 300;       // m
const DEG = Math.PI / 180;
const EARTH_RADIUS = 6378137;

const [ out_path, course_path, ...record_paths ] = process.argv.slice( 2 );
if ( !out_path || !course_path || record_paths.length === 0 ) {
    console.error( "usage: node make-trail-run.mjs <out.gpx> <course.gpx> <record.gpx> [<record.gpx> ...]" );
    process.exit( 1 );
}

function distance( a, b )
{
    const x = ( b.lon - a.lon ) * DEG * Math.cos( ( a.lat + b.lat ) / 2 * DEG );
    const y = ( b.lat - a.lat ) * DEG;
    return Math.hypot( x, y ) * EARTH_RADIUS;
}

function readPoints( path )
{
    const text = fs.readFileSync( path, "utf8" );
    const points = [];
    for ( const [ , attrs, body ] of text.matchAll( /<trkpt([^>]*)>([\s\S]*?)<\/trkpt>/g ) ) {
        const lat = Number( /lat="([^"]+)"/.exec( attrs )[1] );
        const lon = Number( /lon="([^"]+)"/.exec( attrs )[1] );
        const ele = Number( /<ele>([^<]+)<\/ele>/.exec( body )[1] );
        const time = Date.parse( /<time>([^<]+)<\/time>/.exec( body )[1] );
        const hr = /<gpxtpx:hr>(\d+)<\/gpxtpx:hr>/.exec( body );
        points.push( { lat, lon, ele, time, hr: hr ? Number( hr[1] ) : undefined } );
    }
    return points;
}

function downsample( points )
{
    const kept = new Set( [ 0, points.length - 1 ] );
    let last = points[0];
    for ( let i = 1; i < points.length; ++i ) {
        const p = points[i];
        if ( ( p.time - points[i - 1].time ) / 1000 > STOP_GAP ) {
            kept.add( i - 1 );
            kept.add( i );
        }
        if ( distance( last, p ) >= MIN_DISTANCE || ( p.time - last.time ) / 1000 >= MIN_INTERVAL ) {
            kept.add( i );
        }
        if ( kept.has( i ) ) last = p;
    }
    return [ ...kept ].sort( ( a, b ) => a - b ).map( i => points[i] );
}

const escapeXml = s => s.replace( /&/g, "&amp;" ).replace( /</g, "&lt;" ).replace( />/g, "&gt;" ).replace( /"/g, "&quot;" );

const records = record_paths.map( readPoints ).sort( ( a, b ) => a[0].time - b[0].time );
const all_points = records.flat();
const segments = records.map( downsample );

// コースファイルの地点のうち、記録の軌跡の近くを通ったものを、通った順に並べる
const course = fs.readFileSync( course_path, "utf8" );
const waypoints = [];
for ( const [ , attrs, body ] of course.matchAll( /<wpt([^>]*)>([\s\S]*?)<\/wpt>/g ) ) {
    const name = /<name>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/name>/.exec( body )[1].trim();
    const wpt = { lat: Number( /lat="([^"]+)"/.exec( attrs )[1] ), lon: Number( /lon="([^"]+)"/.exec( attrs )[1] ), name };
    let best = Infinity, best_time = 0;
    for ( const p of all_points ) {
        const d = distance( wpt, p );
        if ( d < best ) { best = d; best_time = p.time; }
    }
    if ( best <= WPT_RADIUS ) waypoints.push( { ...wpt, time: best_time } );
}
waypoints.sort( ( a, b ) => a.time - b.time || a.name.localeCompare( b.name ) );

const has_hr = all_points.some( p => p.hr !== undefined );
const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="mapray examples" xmlns="http://www.topografix.com/GPX/1/1"'
        + ( has_hr ? ' xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1"' : "" ) + '>',
];
for ( const w of waypoints ) {
    lines.push( `<wpt lat="${w.lat.toFixed( 6 )}" lon="${w.lon.toFixed( 6 )}"><name>${escapeXml( w.name )}</name></wpt>` );
}
lines.push( "<trk>" );
for ( const segment of segments ) {
    lines.push( "<trkseg>" );
    for ( const p of segment ) {
        const ext = p.hr === undefined ? ""
            : `<extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>${p.hr}</gpxtpx:hr></gpxtpx:TrackPointExtension></extensions>`;
        const time = new Date( p.time ).toISOString().replace( ".000Z", "Z" );
        lines.push( `<trkpt lat="${p.lat.toFixed( 6 )}" lon="${p.lon.toFixed( 6 )}"><ele>${p.ele.toFixed( 1 )}</ele><time>${time}</time>${ext}</trkpt>` );
    }
    lines.push( "</trkseg>" );
}
lines.push( "</trk>", "</gpx>", "" );
const output = lines.join( "\n" );
fs.writeFileSync( out_path, output );

const kept = segments.reduce( ( sum, s ) => sum + s.length, 0 );
console.log( `${out_path}: ${all_points.length} -> ${kept} points in ${segments.length} segment(s), `
    + `${waypoints.length} waypoints, ${Buffer.byteLength( output )} bytes` );
