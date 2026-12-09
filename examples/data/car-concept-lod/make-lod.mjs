/**
 * Khronos glTF Sample Assets の Car Concept から、遠くで描くための簡略版 (LOD) の glb を作る
 *
 * 使い方:
 *   1. Car Concept の glTF 一式 (CarConcept.gltf、CarConcept.data.bin、テクスチャ画像) を 1 つのフォルダに置く
 *      https://github.com/KhronosGroup/glTF-Sample-Assets/tree/8f492390ddc7a2ae221a1369ef560589cf8c70fb/Models/CarConcept/glTF
 *   2. mapray-js-internal の根で `yarn install` 済みにしておく (packages/mapray の devDependencies の meshoptimizer を使う)
 *   3. node examples/data/car-concept-lod/make-lod.mjs <glTF のフォルダ> examples/data/car-concept-lod
 *
 * 出力 (出力フォルダに 4 つの glb):
 *   car_concept_lod1.glb, car_concept_lod2.glb, car_concept_lod3.glb
 *     車の外側に見える部品だけを、マテリアルごとに 1 つのプリミティブへまとめて簡略化したもの。番号が大きいほど粗い。
 *     テクスチャは使わず、基本色のテクスチャを持つマテリアルは画像の平均色を基本色にする (平均色は macOS の sips で求める)。
 *   car_concept_point.glb
 *     箱 (12 三角形)。最も遠いレベルで車を点として描くのに使う。箱の正面・側面・上面の面積は、最も細かい簡略版を
 *     それぞれの向きから見た輪郭の面積に合わせ、色はその向きから見える面積で重み付けした基本色の平均にする。
 *     外接箱のままだと、車より大きく、車体の色一色で写り、遠い車の方が大きく明るく見える。
 * 座標系と寸法は元のモデルのモデル座標系 (m、+Y 上・+Z 前) のままなので、元のモデルと同じ変換で重なる。
 * 標準出力に、ファイルごとの三角形数・簡略化の誤差 (m、meshoptimizer の見積もり)・バイト数と、外接箱の寸法と中心を出す。
 * 例: car_concept_lod1.glb: 3916 triangles, 12 primitives, error 0.070 m, 121512 bytes
 */
import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";
import { fileURLToPath } from "url";

const here = path.dirname( fileURLToPath( import.meta.url ) );
const { MeshoptSimplifier } = await import( path.join( here, "../../../node_modules/meshoptimizer/index.js" ) );

// 遠くから見えない部品 (glTF のノード名の先頭)
const HIDDEN_PARTS = /^(Interior|Engine|Axles|Wheel.*Brake(Pad|Disc)|BodyWindshieldWipers|BodyHoodInterior|BodyHoodUnder|BodyUnderside|License)/;
// ratio は元の三角形数に対する目標の比、error は簡略化で許す誤差 (マテリアルごとの部品の大きさに対する比)
const LEVELS = [
    { file: "car_concept_lod1.glb", ratio: 0.03,  error: 0.02 },
    { file: "car_concept_lod2.glb", ratio: 0.008, error: 0.05 },
    { file: "car_concept_lod3.glb", ratio: 0.003, error: 0.15 },
];
const POINT_FILE = "car_concept_point.glb";

const [ src_dir, out_dir ] = process.argv.slice( 2 );
if ( !src_dir || !out_dir ) {
    console.error( "usage: node make-lod.mjs <CarConcept glTF folder> <output folder>" );
    process.exit( 1 );
}

const gltf = JSON.parse( fs.readFileSync( path.join( src_dir, "CarConcept.gltf" ), "utf8" ) );
const bin = fs.readFileSync( path.join( src_dir, gltf.buffers[0].uri ) );
await MeshoptSimplifier.ready;


function readAccessor( index, components )
{
    const accessor = gltf.accessors[index];
    const view = gltf.bufferViews[accessor.bufferView];
    const type = { 5126: Float32Array, 5125: Uint32Array, 5123: Uint16Array, 5121: Uint8Array }[accessor.componentType];
    const stride = view.byteStride ?? type.BYTES_PER_ELEMENT * components;
    const out = new type( accessor.count * components );
    const base = bin.byteOffset + ( view.byteOffset ?? 0 ) + ( accessor.byteOffset ?? 0 );
    const data = new DataView( bin.buffer );
    for ( let i = 0; i < accessor.count; ++i ) {
        for ( let c = 0; c < components; ++c ) {
            const at = base + i * stride + c * type.BYTES_PER_ELEMENT;
            out[i * components + c] = type === Float32Array ? data.getFloat32( at, true ) :
                                      type === Uint32Array  ? data.getUint32( at, true ) :
                                      type === Uint16Array  ? data.getUint16( at, true ) : data.getUint8( at );
        }
    }
    return out;
}


function localMatrix( node )
{
    if ( node.matrix ) return node.matrix;
    const [ x, y, z, w ] = node.rotation ?? [ 0, 0, 0, 1 ];
    const [ sx, sy, sz ] = node.scale ?? [ 1, 1, 1 ];
    const [ tx, ty, tz ] = node.translation ?? [ 0, 0, 0 ];
    return [ ( 1 - 2 * ( y * y + z * z ) ) * sx, 2 * ( x * y + z * w ) * sx, 2 * ( x * z - y * w ) * sx, 0,
             2 * ( x * y - z * w ) * sy, ( 1 - 2 * ( x * x + z * z ) ) * sy, 2 * ( y * z + x * w ) * sy, 0,
             2 * ( x * z + y * w ) * sz, 2 * ( y * z - x * w ) * sz, ( 1 - 2 * ( x * x + y * y ) ) * sz, 0,
             tx, ty, tz, 1 ];
}


function multiply( a, b )
{
    const out = new Array( 16 ).fill( 0 );
    for ( let c = 0; c < 4; ++c ) for ( let r = 0; r < 4; ++r ) for ( let k = 0; k < 4; ++k ) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
    return out;
}


/** sRGB の画像の平均色 (線形、0〜1)。sips で 1×1 の BMP に縮めて読む */
function averageColor( uri )
{
    const tmp = path.join( os.tmpdir(), "car-concept-lod-" + process.pid + ".bmp" );
    execFileSync( "sips", [ "-s", "format", "bmp", "-z", "1", "1", path.join( src_dir, uri ), "--out", tmp ], { stdio: "ignore" } );
    const bmp = fs.readFileSync( tmp );
    fs.unlinkSync( tmp );
    const pixel = bmp.readUInt32LE( 10 );   // 画素データの位置。BMP は BGR(A) の順
    const toLinear = c => ( c <= 0.04045 ? c / 12.92 : Math.pow( ( c + 0.055 ) / 1.055, 2.4 ) );
    return [ bmp[pixel + 2], bmp[pixel + 1], bmp[pixel] ].map( v => toLinear( v / 255 ) );
}


// マテリアルごとに、モデル座標系へ変換した頂点 (位置・法線) と三角形を集める
const groups = new Map();
let source_triangles = 0;

function collect( node_index, parent )
{
    const node = gltf.nodes[node_index];
    const matrix = multiply( parent, localMatrix( node ) );
    if ( node.mesh !== undefined && !HIDDEN_PARTS.test( node.name ?? "" ) ) {
        for ( const primitive of gltf.meshes[node.mesh].primitives ) {
            const positions = readAccessor( primitive.attributes.POSITION, 3 );
            const normals = readAccessor( primitive.attributes.NORMAL, 3 );
            const indices = readAccessor( primitive.indices, 1 );
            source_triangles += indices.length / 3;
            let group = groups.get( primitive.material );
            if ( !group ) {
                group = { positions: [], normals: [], indices: [] };
                groups.set( primitive.material, group );
            }
            const offset = group.positions.length / 3;
            for ( let v = 0; v < positions.length / 3; ++v ) {
                const [ x, y, z ] = [ positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2] ];
                const [ nx, ny, nz ] = [ normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2] ];
                for ( let r = 0; r < 3; ++r ) {
                    group.positions.push( matrix[r] * x + matrix[4 + r] * y + matrix[8 + r] * z + matrix[12 + r] );
                    // 拡大縮小を含まない変換なので、回転部分をそのまま法線に掛ける
                    group.normals.push( matrix[r] * nx + matrix[4 + r] * ny + matrix[8 + r] * nz );
                }
            }
            for ( const index of indices ) group.indices.push( index + offset );
        }
    }
    for ( const child of node.children ?? [] ) collect( child, matrix );
}

for ( const root of gltf.scenes[gltf.scene ?? 0].nodes ) {
    collect( root, [ 1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  0, 0, 0, 1 ] );
}


/** primitives ({ positions, normals, indices, material }) を 1 つのメッシュにまとめた glb を書く */
function writeGlb( out_path, name, primitives )
{
    const chunks = [];
    let byte_length = 0;
    const out = { asset: { version: "2.0", generator: "make-lod.mjs" },
                  scene: 0, scenes: [ { nodes: [ 0 ] } ], nodes: [ { name, mesh: 0 } ],
                  meshes: [ { primitives: [] } ], materials: [], accessors: [], bufferViews: [], buffers: [] };

    const addView = ( typed, target ) => {
        const padding = ( 4 - byte_length % 4 ) % 4;
        if ( padding ) { chunks.push( Buffer.alloc( padding ) ); byte_length += padding; }
        out.bufferViews.push( { buffer: 0, byteOffset: byte_length, byteLength: typed.byteLength, target } );
        chunks.push( Buffer.from( typed.buffer, typed.byteOffset, typed.byteLength ) );
        byte_length += typed.byteLength;
        return out.bufferViews.length - 1;
    };

    for ( const { positions, normals, indices, material } of primitives ) {
        const vertex_count = positions.length / 3;
        const min = [ Infinity, Infinity, Infinity ], max = [ -Infinity, -Infinity, -Infinity ];
        for ( let v = 0; v < vertex_count; ++v ) for ( let c = 0; c < 3; ++c ) {
            min[c] = Math.min( min[c], positions[v * 3 + c] );
            max[c] = Math.max( max[c], positions[v * 3 + c] );
        }
        const index_data = vertex_count <= 0xFFFF ? Uint16Array.from( indices ) : Uint32Array.from( indices );
        out.accessors.push( { bufferView: addView( positions, 34962 ), componentType: 5126, count: vertex_count, type: "VEC3", min, max } );
        out.accessors.push( { bufferView: addView( normals, 34962 ), componentType: 5126, count: vertex_count, type: "VEC3" } );
        out.accessors.push( { bufferView: addView( index_data, 34963 ), componentType: index_data instanceof Uint16Array ? 5123 : 5125,
                              count: index_data.length, type: "SCALAR" } );
        const a = out.accessors.length;
        out.meshes[0].primitives.push( { attributes: { POSITION: a - 3, NORMAL: a - 2 }, indices: a - 1, material: out.materials.length } );
        out.materials.push( material );
    }

    const used_extensions = new Set();
    for ( const material of out.materials ) for ( const ext of Object.keys( material.extensions ?? {} ) ) used_extensions.add( ext );
    if ( used_extensions.size > 0 ) out.extensionsUsed = [ ...used_extensions ];
    out.asset.copyright = gltf.asset.copyright + " Simplified for distant views with meshoptimizer.";
    out.buffers.push( { byteLength: byte_length } );

    const json = Buffer.from( JSON.stringify( out ) );
    const json_chunk = Buffer.concat( [ json, Buffer.alloc( ( 4 - json.length % 4 ) % 4, 0x20 ) ] );
    const bin_chunk = Buffer.concat( [ ...chunks, Buffer.alloc( ( 4 - byte_length % 4 ) % 4 ) ] );
    const header = Buffer.alloc( 12 );
    header.writeUInt32LE( 0x46546C67, 0 );
    header.writeUInt32LE( 2, 4 );
    header.writeUInt32LE( 12 + 8 + json_chunk.length + 8 + bin_chunk.length, 8 );
    const chunkHeader = ( length, type ) => { const h = Buffer.alloc( 8 ); h.writeUInt32LE( length, 0 ); h.writeUInt32LE( type, 4 ); return h; };
    fs.writeFileSync( out_path, Buffer.concat( [ header, chunkHeader( json_chunk.length, 0x4E4F534A ), json_chunk,
                                                chunkHeader( bin_chunk.length, 0x004E4942 ), bin_chunk ] ) );
    return fs.statSync( out_path ).size;
}


/** マテリアルごとに簡略化して、使う頂点だけに詰め直す。誤差はモデル座標系の m で返す */
function simplifyGroups( ratio, target_error )
{
    const primitives = [];
    let error = 0;
    for ( const [ material_index, group ] of groups ) {
        const positions = Float32Array.from( group.positions );
        const indices = Uint32Array.from( group.indices );
        const target = Math.max( 3, Math.floor( indices.length * ratio / 3 ) * 3 );
        const [ simplified, relative_error ] = MeshoptSimplifier.simplify( indices, positions, 3, target, target_error, [ "Prune", "Permissive" ] );
        if ( simplified.length === 0 ) continue;
        error = Math.max( error, relative_error * MeshoptSimplifier.getScale( positions, 3 ) );
        const [ remap, vertex_count ] = MeshoptSimplifier.compactMesh( simplified );
        const new_positions = new Float32Array( vertex_count * 3 );
        const new_normals = new Float32Array( vertex_count * 3 );
        for ( let old = 0; old < remap.length; ++old ) {
            const v = remap[old];
            if ( v === 0xFFFFFFFF ) continue;
            for ( let c = 0; c < 3; ++c ) {
                new_positions[v * 3 + c] = positions[old * 3 + c];
                new_normals[v * 3 + c] = group.normals[old * 3 + c];
            }
        }
        primitives.push( { positions: new_positions, normals: new_normals, indices: simplified, material: simplifyMaterial( gltf.materials[material_index] ) } );
    }
    return { primitives, error };
}


// 輪郭を求める格子の間隔 (m)
const SILHOUETTE_CELL = 0.01;

/**
 * primitives を dir (単位ベクトル) の向きの遠くから見たときの、輪郭の面積 (m²) と、マテリアルごとに見えている面積 (m²)。
 * dir に垂直な平面の格子へ三角形を塗り、各格子で dir の側に最も近い三角形のマテリアルを数える。
 */
function silhouette( source, dir )
{
    // dir を第 3 軸にした正規直交基底へ頂点を移す
    const helper = Math.abs( dir[1] ) < 0.9 ? [ 0, 1, 0 ] : [ 1, 0, 0 ];
    const cross = ( a, b ) => [ a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0] ];
    const unit = a => { const l = Math.hypot( ...a ); return a.map( x => x / l ); };
    const e0 = unit( cross( helper, dir ) ), e1 = cross( dir, e0 );
    const primitives = source.map( p => {
        const positions = new Float32Array( p.positions.length );
        for ( let v = 0; v < positions.length; v += 3 ) {
            const x = p.positions[v], y = p.positions[v + 1], z = p.positions[v + 2];
            positions[v]     = e0[0] * x + e0[1] * y + e0[2] * z;
            positions[v + 1] = e1[0] * x + e1[1] * y + e1[2] * z;
            positions[v + 2] = dir[0] * x + dir[1] * y + dir[2] * z;
        }
        return { ...p, positions };
    } );
    const axis = 2, u = 0, w = 1;
    const min = [ Infinity, Infinity, Infinity ], max = [ -Infinity, -Infinity, -Infinity ];
    for ( const { positions } of primitives ) for ( let v = 0; v < positions.length; v += 3 ) for ( let c = 0; c < 3; ++c ) {
        min[c] = Math.min( min[c], positions[v + c] );
        max[c] = Math.max( max[c], positions[v + c] );
    }
    const nu = Math.ceil( ( max[u] - min[u] ) / SILHOUETTE_CELL ) + 1;
    const nw = Math.ceil( ( max[w] - min[w] ) / SILHOUETTE_CELL ) + 1;
    const depth = new Float32Array( nu * nw ).fill( -Infinity );
    const owner = new Int32Array( nu * nw ).fill( -1 );
    primitives.forEach( ( { positions, indices }, owner_index ) => {
        for ( let t = 0; t < indices.length; t += 3 ) {
            const p = [ 0, 1, 2 ].map( k => {
                const v = indices[t + k] * 3;
                return [ ( positions[v + u] - min[u] ) / SILHOUETTE_CELL, ( positions[v + w] - min[w] ) / SILHOUETTE_CELL, positions[v + axis] ];
            } );
            const area = ( p[1][0] - p[0][0] ) * ( p[2][1] - p[0][1] ) - ( p[2][0] - p[0][0] ) * ( p[1][1] - p[0][1] );
            if ( area === 0 ) continue;
            const i0 = Math.max( 0, Math.floor( Math.min( p[0][0], p[1][0], p[2][0] ) ) ), i1 = Math.min( nu - 1, Math.ceil( Math.max( p[0][0], p[1][0], p[2][0] ) ) );
            const j0 = Math.max( 0, Math.floor( Math.min( p[0][1], p[1][1], p[2][1] ) ) ), j1 = Math.min( nw - 1, Math.ceil( Math.max( p[0][1], p[1][1], p[2][1] ) ) );
            for ( let j = j0; j <= j1; ++j ) for ( let i = i0; i <= i1; ++i ) {
                const x = i + 0.5, y = j + 0.5;
                const b1 = ( ( x - p[0][0] ) * ( p[2][1] - p[0][1] ) - ( p[2][0] - p[0][0] ) * ( y - p[0][1] ) ) / area;
                const b2 = ( ( p[1][0] - p[0][0] ) * ( y - p[0][1] ) - ( x - p[0][0] ) * ( p[1][1] - p[0][1] ) ) / area;
                const b0 = 1 - b1 - b2;
                if ( b0 < 0 || b1 < 0 || b2 < 0 ) continue;
                const d = b0 * p[0][2] + b1 * p[1][2] + b2 * p[2][2];
                const cell = j * nu + i;
                if ( d > depth[cell] ) { depth[cell] = d; owner[cell] = owner_index; }
            }
        }
    } );
    const cell_area = SILHOUETTE_CELL * SILHOUETTE_CELL;
    const per_primitive = new Array( primitives.length ).fill( 0 );
    let total = 0;
    for ( const o of owner ) if ( o >= 0 ) { per_primitive[o] += cell_area; total += cell_area; }
    return { area: total, per_primitive };
}


// 箱の大きさと色を合わせる向き。地上の車は上半球から見るので、仰角 0°・30°・60°・90° と方位 45° おき
const VIEW_DIRECTIONS = [ 0, 30, 60, 90 ].flatMap( elevation => ( elevation === 90 ? [ 0 ] : [ 0, 45, 90, 135, 180, 225, 270, 315 ] ).map( azimuth => {
    const el = elevation * Math.PI / 180, az = azimuth * Math.PI / 180;
    return [ Math.cos( el ) * Math.sin( az ), Math.sin( el ), Math.cos( el ) * Math.cos( az ) ];
} ) );

/**
 * 最も遠いレベルで点の代わりに描く箱 (12 三角形)。底は fine の下端に置く。
 * 縦横比は正面 (Z)・側面 (X)・上面 (Y) の輪郭の面積から決め、大きさは VIEW_DIRECTIONS から見た輪郭の面積の合計が fine と同じになるよう全体を拡大縮小する
 * (箱は角が尖っているので、軸の向きの面積だけを合わせると、斜めから見たときに車より大きく写る)。
 * 色・metallic・roughness は、VIEW_DIRECTIONS から見えている面積で重み付けした fine のマテリアルの平均。
 */
function boxPrimitive( fine )
{
    const min = [ Infinity, Infinity, Infinity ], max = [ -Infinity, -Infinity, -Infinity ];
    for ( const { positions } of fine ) for ( let v = 0; v < positions.length; v += 3 ) for ( let c = 0; c < 3; ++c ) {
        min[c] = Math.min( min[c], positions[v + c] );
        max[c] = Math.max( max[c], positions[v + c] );
    }
    const side = silhouette( fine, [ 1, 0, 0 ] ).area, top = silhouette( fine, [ 0, 1, 0 ] ).area, front = silhouette( fine, [ 0, 0, 1 ] ).area;
    // 側面 = Y·Z、上面 = X·Z、正面 = X·Y
    const size = [ Math.sqrt( top * front / side ), Math.sqrt( side * front / top ), Math.sqrt( top * side / front ) ];
    const views = VIEW_DIRECTIONS.map( dir => silhouette( fine, dir ) );
    // 箱を d の向きから見た輪郭の面積は、面積 × |d の成分| の和
    const box_area = VIEW_DIRECTIONS.reduce( ( sum, d ) => sum + size[1] * size[2] * Math.abs( d[0] ) + size[0] * size[2] * Math.abs( d[1] ) + size[0] * size[1] * Math.abs( d[2] ), 0 );
    const scale = Math.sqrt( views.reduce( ( sum, view ) => sum + view.area, 0 ) / box_area );
    for ( let c = 0; c < 3; ++c ) size[c] *= scale;
    const center = [ 0, 2 ].map( c => ( min[c] + max[c] ) / 2 );
    min[0] = center[0] - size[0] / 2;  max[0] = center[0] + size[0] / 2;
    max[1] = min[1] + size[1];
    min[2] = center[1] - size[2] / 2;  max[2] = center[1] + size[2] / 2;

    const weights = fine.map( ( _, i ) => views.reduce( ( sum, view ) => sum + view.per_primitive[i], 0 ) );
    const weight_sum = weights.reduce( ( a, b ) => a + b, 0 );
    const mean = read => weights.reduce( ( sum, weight, i ) => sum + weight * read( fine[i].material ), 0 ) / weight_sum;
    const pbr = m => m.pbrMetallicRoughness ?? {};
    const material = {
        name: "CarConceptPoint",
        pbrMetallicRoughness: {
            baseColorFactor: [ 0, 1, 2 ].map( c => mean( m => ( pbr( m ).baseColorFactor ?? [ 1, 1, 1, 1 ] )[c] ) ).concat( 1 ),
            metallicFactor:  mean( m => pbr( m ).metallicFactor ?? 1 ),
            roughnessFactor: mean( m => pbr( m ).roughnessFactor ?? 1 ),
        },
    };
    const positions = [], normals = [], indices = [];
    for ( let axis = 0; axis < 3; ++axis ) for ( const side of [ -1, 1 ] ) {
        const u = ( axis + 1 ) % 3, w = ( axis + 2 ) % 3;
        const base = positions.length / 3;
        for ( const [ a, b ] of [ [ 0, 0 ], [ 1, 0 ], [ 1, 1 ], [ 0, 1 ] ] ) {
            const p = [];
            p[axis] = side > 0 ? max[axis] : min[axis];
            p[u] = a ? max[u] : min[u];
            p[w] = b ? max[w] : min[w];
            const n = [ 0, 0, 0 ];
            n[axis] = side;
            positions.push( ...p );
            normals.push( ...n );
        }
        // (u, w) の順に回ると +axis 向きが表なので、-axis の面は逆順に張る
        indices.push( ...( side > 0 ? [ 0, 1, 2, 0, 2, 3 ] : [ 0, 2, 1, 0, 3, 2 ] ).map( i => base + i ) );
    }
    return { positions: Float32Array.from( positions ), normals: Float32Array.from( normals ), indices, material, min, max,
             areas: { side, top, front } };
}


/** テクスチャを外したマテリアル。係数と、テクスチャを使わない拡張だけを残す */
function simplifyMaterial( source )
{
    const material = JSON.parse( JSON.stringify( source ) );
    const pbr = material.pbrMetallicRoughness ??= {};
    if ( pbr.baseColorTexture ) {
        const image = gltf.images[gltf.textures[pbr.baseColorTexture.index].source];
        const [ r, g, b ] = averageColor( image.uri );
        const [ fr, fg, fb, fa ] = pbr.baseColorFactor ?? [ 1, 1, 1, 1 ];
        pbr.baseColorFactor = [ r * fr, g * fg, b * fb, fa ];
    }
    const strip = object => {
        for ( const key of Object.keys( object ) ) {
            if ( /Texture$/.test( key ) ) delete object[key];
            else if ( object[key] && typeof object[key] === "object" ) strip( object[key] );
        }
    };
    strip( material );
    // 簡略版は車内を描かないので、透過するガラスは中が空に見える。不透明の暗いガラスにする
    if ( material.extensions?.KHR_materials_transmission ) {
        delete material.extensions.KHR_materials_transmission;
        pbr.baseColorFactor = [ 0.01, 0.012, 0.015, 1 ];
        pbr.metallicFactor = 0;
        pbr.roughnessFactor = 0.05;
    }
    return material;
}


fs.mkdirSync( out_dir, { recursive: true } );
let fine;
for ( const level of LEVELS ) {
    const { primitives, error } = simplifyGroups( level.ratio, level.error );
    fine ??= primitives;
    const triangles = primitives.reduce( ( sum, p ) => sum + p.indices.length / 3, 0 );
    const bytes = writeGlb( path.join( out_dir, level.file ), "CarConceptLod", primitives );
    console.log( `${level.file}: ${triangles} triangles, ${primitives.length} primitives, error ${error.toFixed( 3 )} m, ${bytes} bytes` );
}
const box = boxPrimitive( fine );
const bytes = writeGlb( path.join( out_dir, POINT_FILE ), "CarConceptPoint", [ box ] );
const size = [ 0, 1, 2 ].map( c => ( box.max[c] - box.min[c] ).toFixed( 3 ) ).join( " x " );
const center = [ 0, 1, 2 ].map( c => ( ( box.max[c] + box.min[c] ) / 2 ).toFixed( 3 ) ).join( ", " );
const areas = [ "side", "top", "front" ].map( k => `${k} ${box.areas[k].toFixed( 2 )}` ).join( ", " );
const color = box.material.pbrMetallicRoughness.baseColorFactor.slice( 0, 3 ).map( c => c.toFixed( 3 ) ).join( ", " );
console.log( `${POINT_FILE}: 12 triangles, box ${size} m (X x Y x Z), center ${center}, lod1 silhouette m² ${areas}, base color ${color}, ${bytes} bytes` );
console.log( `source ${source_triangles} triangles` );
