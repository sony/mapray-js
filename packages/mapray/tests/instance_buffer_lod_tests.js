// InstanceBuffer のレベルの選択と詰め直しのユニットテスト。
//
// インスタンスごとの画面誤差によるレベルの選択 (最も粗い許容内のレベル・同じ幾何誤差は先に登録したレベル・球の中は最も細かいレベル・
// ヒステリシス)、部品の無いレベルと非表示のインスタンスを詰めないこと、スケールによる世界距離への換算、
// レベル順の詰め直し (レベルの中は主カメラに入るもの、影だけのものの順) とレベル VBO への転送、
// 部品の無い最も粗いレベルに確実に入るインスタンスの近道、どのビューにも入らないインスタンスがレベルを選び直さないこと、
// 入力が変わらないフレームの skip、読み出し、上限の変更を GL スタブの呼び出し列で固定する。
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";
import InstanceBuffer, { encodeLevelFade, maxStretch, PLACEMENT_SIZE } from "../dist/es/InstanceBuffer";
import CullViews from "../dist/es/CullViews";
import GeoMath from "../dist/es/GeoMath";
import LodHistogram from "../dist/es/LodHistogram";


// --- ヘルパー ---------------------------------------------------------

const STRIDE = 64;
const FLOATS = 16;


function createGLEnv()
{
    const stub = createGLStub();
    const glenv = createGLEnvStub( stub );
    return { stub, glenv };
}


/** 平行移動だけの列優先 4×4 */
function translation( x, y = 0, z = 0 )
{
    return new Float32Array( [ 1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  x, y, z, 1 ] );
}


/** 一様スケール s の列優先 4×4 (ノードローカルから世界への変換) */
function scaling( s )
{
    return new Float64Array( [ s, 0, 0, 0,  0, s, 0, 0,  0, 0, s, 0,  0, 0, 0, 1 ] );
}


const IDENTITY = scaling( 1 );


/** インスタンスを x 軸上に並べ、レベルを 1 つ (幾何誤差 0) にした begin 済みのバッファを返す */
function createLinedBuffer( glenv, xs, capacity = xs.length )
{
    const buffer = new InstanceBuffer( capacity );
    xs.forEach( ( x, i ) => buffer.setTransform( i, translation( x ) ) );
    buffer.setCount( xs.length );
    buffer.setLevels( [ 0 ], [ 1 ] );
    buffer.beginFrame( glenv );
    return buffer;
}


/** レベル bucket に詰められたレコードの x 平行移動をレベル順に読む */
function packedXs( buffer, bucket )
{
    const f = new Float32Array( buffer._packed_u32.buffer );
    const offset = buffer._bucket_offsets[bucket];
    const count = buffer.bucketCount( bucket );
    const xs = [];
    for ( let i = 0; i < count; ++i ) {
        xs.push( f[( offset + i ) * FLOATS + 3] );
    }
    return xs;
}


/** bufferSubData を [ { buffer, dst, length } ] に整形する */
function subDataUploads( stub )
{
    const uploads = [];
    let bound = null;
    for ( const call of stub.calls ) {
        if ( call.name === "bindBuffer" && call.args[0] === stub.gl.ARRAY_BUFFER ) {
            bound = call.args[1];
        }
        else if ( call.name === "bufferSubData" ) {
            // GpuBuffer.write は転送する範囲を部分配列で渡す
            uploads.push( { buffer: bound, dst: call.args[1], length: call.args[2].byteLength } );
        }
    }
    return uploads;
}


// --- レベルの選択 -------------------------------------------------------------


// 平面で捨てない詰め直し (主カメラのビューだけ、平面なし。レベルだけを見る)
const NO_VIEWS = CullViews.create();
NO_VIEWS.count = 1;

// インスタンスの原点を中心とする半径 0.5 m の形の球
const HALF_METER = { center: [ 0, 0, 0 ], radius: 0.5 };

// 焦点距離 100 px、近面 1 m、許容値 1 px、ヒステリシス無し: 幾何誤差 δ のレベルは球の面までの距離 D ≥ 100 δ で選ばれる
const LOD = { focal_length: 100, near: 1, tolerance: 1, hysteresis: 0, keep_previous: true, fresh_lod: false, reselect: false, histogram: null, costs: [],
              frame: 0, fade_frames: 0 };


/** カメラ (cx, cy, cz)・スケール scale で、平面なし・形の球 HALF_METER の詰め直し。lod は LOD を上書きする */
function packAt( buffer, cx, cy = 0, cz = 0, scale = 1, lod = {}, shape = HALF_METER )
{
    return buffer.pack( cx, cy, cz, scaling( scale ), NO_VIEWS, 1, shape, true, 0, { ...LOD, ...lod } );
}


function readLevels( buffer, count = buffer.count )
{
    return Array.from( buffer.readLevels( 0, new Int8Array( count ) ) );
}


test( "setLevels registers the levels and count is validated", () => {
    const buffer = new InstanceBuffer( 4 );
    expect( buffer.num_levels ).toBe( 0 );
    expect( buffer.count ).toBe( 0 );

    buffer.setCount( 4 );
    expect( buffer.count ).toBe( 4 );
    expect( () => buffer.setCount( 5 ) ).toThrow();
    expect( () => buffer.setCount( -1 ) ).toThrow();
    expect( () => buffer.setCount( 1.5 ) ).toThrow();

    buffer.setLevels( [ 0.2, 0, 0.1 ], [ 1, 1, 0 ] );
    expect( buffer.num_levels ).toBe( 3 );
    expect( Array.from( buffer._level_order ) ).toEqual( [ 0, 2, 1 ] );
    expect( buffer._finest_level ).toBe( 1 );
    expect( InstanceBuffer.MAX_LEVELS ).toBe( 127 );
} );


// レベル 0 は δ = 0.2 (D ≥ 20)、レベル 1 は δ = 0 (最も細かい)、レベル 2 は δ = 0.1 (D ≥ 10)。D = x − 0.5
test( "pack chooses for each instance the coarsest level within the tolerance and packs the levels by registration index in index order", () => {
    const { glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, [ 25.5, 5.5, 15.5, 20.5, 10.5, 9.5 ] );
    buffer.setLevels( [ 0.2, 0, 0.1 ], [ 1, 1, 1 ] );

    expect( packAt( buffer, 0 ) ).toBe( true );
    // 境目ちょうど (ρ = τ) は粗いレベル
    expect( readLevels( buffer ) ).toEqual( [ 0, 1, 2, 0, 2, 1 ] );
    expect( [ 0, 1, 2 ].map( b => buffer.bucketCount( b ) ) ).toEqual( [ 2, 2, 2 ] );
    expect( packedXs( buffer, 0 ) ).toEqual( [ 25.5, 20.5 ] );
    expect( packedXs( buffer, 1 ) ).toEqual( [ 5.5, 9.5 ] );
    expect( packedXs( buffer, 2 ) ).toEqual( [ 15.5, 10.5 ] );
    expect( Array.from( buffer._bucket_offsets.subarray( 0, 3 ) ) ).toEqual( [ 0, 2, 4 ] );
    // 画面誤差は球の半径 0.5 m を幾何誤差とした値
    expect( Array.from( buffer.readScreenErrors( 0, new Float32Array( 6 ) ) ) ).toEqual(
        [ 25, 5, 15, 20, 10, 9 ].map( d => Math.fround( 0.5 * 100 / d ) ) );
} );


test( "the tolerance and the focal length scale the level boundaries", () => {
    const { glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, [ 15.5, 25.5 ] );
    buffer.setLevels( [ 0, 0.1, 0.2 ], [ 1, 1, 1 ] );

    packAt( buffer, 0 );
    expect( readLevels( buffer ) ).toEqual( [ 1, 2 ] );
    // 許容値 2 px では境目が半分の距離になる
    packAt( buffer, 0, 0, 0, 1, { tolerance: 2 } );
    expect( readLevels( buffer ) ).toEqual( [ 2, 2 ] );
    // 焦点距離が 2 倍なら境目は 2 倍の距離
    packAt( buffer, 0, 0, 0, 1, { focal_length: 200 } );
    expect( readLevels( buffer ) ).toEqual( [ 0, 1 ] );
} );


test( "the camera position is subtracted in node-local space before the distance is taken", () => {
    const { glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, [ 0, 10, 20, 30 ] );
    buffer.setLevels( [ 0, 0.12 ], [ 1, 1 ] );

    packAt( buffer, 20 );
    expect( packedXs( buffer, 0 ) ).toEqual( [ 10, 20, 30 ] );
    expect( packedXs( buffer, 1 ) ).toEqual( [ 0 ] );

    // y / z 方向のずれも距離に入る (6-8-10 で 10 と 30 は 14.1 離れる)
    packAt( buffer, 20, 6, 8 );
    expect( packedXs( buffer, 0 ) ).toEqual( [ 20 ] );
    expect( packedXs( buffer, 1 ) ).toEqual( [ 0, 10, 30 ] );
} );


// レベル 0 は最も細かいレベル、レベル 1 は δ = 0.1、レベル 2 は部品の無い δ = 0.16 (ノードの座標系の m)。倍率 1 では D ≥ 10 でレベル 1、D ≥ 16 でレベル 2
test( "the world scale converts the distances, the shape radius and the geometric errors to world metres alike", () => {
    const { glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, [ 4.5, 12.5, 18.5 ] );
    buffer.setLevels( [ 0, 0.1, 0.16 ], [ 1, 1, 0 ] );

    packAt( buffer, 0 );
    expect( readLevels( buffer ) ).toEqual( [ 0, 1, 2 ] );

    // ノードが 2 倍なら面まで 8・24・36 m、レベル 1 とレベル 2 の幾何誤差は 0.2・0.32 m で、境目は D ≥ 20 と D ≥ 32 になる
    packAt( buffer, 0, 0, 0, 2 );
    expect( readLevels( buffer ) ).toEqual( [ 0, 1, 2 ] );
    expect( packedXs( buffer, 0 ) ).toEqual( [ 4.5 ] );
    expect( packedXs( buffer, 1 ) ).toEqual( [ 12.5 ] );
    // 画面誤差は世界半径 1 m を幾何誤差とした値
    expect( Array.from( buffer.readScreenErrors( 0, new Float32Array( 3 ) ) ) ).toEqual( [ 8, 24, 36 ].map( d => Math.fround( 100 / d ) ) );
} );


// y だけ 4 倍のノード: 世界半径は 0.5 × 4 = 2 m、δ = 0.1 のレベル 1 の幾何誤差は 0.4 m (D ≥ 40 でレベル 1)
test( "a non-uniform node scale measures each instance's distance in the world along its own direction", () => {
    const { glenv } = createGLEnv();
    const buffer = new InstanceBuffer( 2 );
    buffer.setTransform( 0, translation( 30.5 ) );
    buffer.setTransform( 1, translation( 0, 12.5 ) );
    buffer.setCount( 2 );
    buffer.setLevels( [ 0, 0.1 ], [ 1, 1 ] );
    buffer.beginFrame( glenv );
    const world = scaling( 1 );
    world[5] = 4;

    // 0 番は x 方向に世界 30.5 m (面まで 28.5 m) でレベル 0、1 番は y 方向に世界 50 m (面まで 48 m) でレベル 1
    buffer.pack( 0, 0, 0, world, NO_VIEWS, 1, HALF_METER, true, 0, LOD );
    expect( readLevels( buffer ) ).toEqual( [ 0, 1 ] );
    expect( Array.from( buffer.readScreenErrors( 0, new Float32Array( 2 ) ) ) ).toEqual( [ 28.5, 48 ].map( d => Math.fround( 2 * 100 / d ) ) );
} );


// δ = 0.1 のレベル 1 は、インスタンスの倍率 s について D ≥ 10 s で選ばれる
test( "an instance scaled by 3 multiplies its geometric errors by 3", () => {
    const { glenv } = createGLEnv();
    const buffer = new InstanceBuffer( 2 );
    const scaled = translation( 40.5 );
    scaled[0] = scaled[5] = scaled[10] = 3;
    buffer.setTransform( 0, translation( 40.5 ) );
    buffer.setTransform( 1, scaled );
    buffer.setCount( 2 );
    buffer.setLevels( [ 0, 0.1 ], [ 1, 1 ] );
    buffer.beginFrame( glenv );

    // 0 番は面まで 40 m でレベル 1。3 倍の 1 番は半径 1.5 m で面まで 39 m、幾何誤差 0.3 m で ρ = 30 / 39 ≤ 1 のレベル 1
    packAt( buffer, 0 );
    expect( readLevels( buffer ) ).toEqual( [ 1, 1 ] );
    // 面まで 20 m と 19 m: 0 番は ρ = 0.5 でレベル 1、1 番は ρ = 30 / 19 > 1 でレベル 0
    packAt( buffer, 20 );
    expect( readLevels( buffer ) ).toEqual( [ 1, 0 ] );
} );


test( "the instance stretch and the margin enlarge the sphere that the distance is measured to", () => {
    const { glenv } = createGLEnv();
    const buffer = new InstanceBuffer( 2 );
    buffer.setTransform( 0, translation( 12 ) );
    const stretched = translation( 12 );
    stretched[0] = stretched[5] = stretched[10] = 6;
    buffer.setTransform( 1, stretched );
    buffer.setCount( 2 );
    buffer.beginFrame( glenv );
    buffer.setLevels( [ 0, 0.1 ], [ 1, 1 ] );

    // 半径 0.5 は面まで 11.5、6 倍の半径 3 は面まで 9
    packAt( buffer, 0 );
    expect( readLevels( buffer ) ).toEqual( [ 1, 0 ] );
    // 余白 2 m で面まで 9.5 と 7
    buffer.pack( 0, 0, 0, IDENTITY, NO_VIEWS, 1, HALF_METER, true, 2, LOD );
    expect( readLevels( buffer ) ).toEqual( [ 0, 0 ] );
} );


test( "a node matrix with shear widens the sphere by an upper bound of its stretch, so an ellipsoid that reaches the view is kept", () => {
    const { glenv } = createGLEnv();
    // world = S( 1, 1, 3 ) · Rx( 45° )。列の長さの最大は √5 だが、z 方向には 3 倍に伸ばす
    const h = Math.SQRT1_2;
    const world = new Float64Array( [ 1, 0, 0, 0,  0, h, 3 * h, 0,  0, -h, 3 * h, 0,  0, 0, 0, 1 ] );
    // 半径 1 の形の球は、世界で中心 z = -5、z ∈ [-8, -2] の楕円体になる
    const buffer = new InstanceBuffer( 1 );
    const t = -5 / ( 6 * h );
    buffer.setTransform( 0, translation( 0, t, t ) );
    buffer.setCount( 1 );
    buffer.setLevels( [ 0 ], [ 1 ] );
    buffer.beginFrame( glenv );
    // 世界の平面 z >= limit。ノードローカルの法線は world の 3 行目
    const pack = limit => {
        const views = CullViews.create();
        views.count = 1;
        views.planes.set( [ 0, 3 * h, 3 * h, -limit ], 0 );
        views.counts[0] = 1;
        return buffer.pack( 0, 0, 0, world, views, 1, { center: [ 0, 0, 0 ], radius: 1 }, true, 0, LOD );
    };
    pack( -2.5 );
    expect( [ buffer.levelOf( 0 ), buffer.bucketCount( 0 ) ] ).toEqual( [ 0, 1 ] );
    pack( -1.5 );
    expect( [ buffer.levelOf( 0 ), buffer.bucketCount( 0 ) ] ).toEqual( [ -1, 0 ] );

    // せん断の無い行列 (軸ごとの拡大縮小の後の回転) では、上限は真の倍率に等しい
    const c = Math.cos( 0.5 ), s = Math.sin( 0.5 );
    const rotated = new Float64Array( [ 2 * c, 2 * s, 0, 0,  -5 * s, 5 * c, 0, 0,  0, 0, 3, 0,  0, 0, 0, 1 ] );
    expect( GeoMath.maxAxisScale( rotated ) ).toBeCloseTo( 5, 12 );
} );


test( "maxStretch returns the same bound as GeoMath.maxAxisScale for a matrix with shear", () => {
    const c = Math.cos( 0.7 ), s = Math.sin( 0.7 );
    // 非一様スケールの後に回転した行列 (せん断を含む)
    const m = new Float64Array( [ 2 * c, 2 * s, 0, 0,  -5 * s + 1, 5 * c, 0, 0,  0.5, 0, 3, 0,  0, 0, 0, 1 ] );
    expect( maxStretch( m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10] ) ).toBe( GeoMath.maxAxisScale( m ) );
} );


test( "an instance whose sphere contains the camera takes the finest level with an infinite screen error", () => {
    const { glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, [ 0.3, 50.5 ] );
    buffer.setLevels( [ 0.5, 0, 0.1 ], [ 1, 1, 1 ] );

    packAt( buffer, 0 );
    expect( readLevels( buffer ) ).toEqual( [ 1, 0 ] );
    expect( Array.from( buffer.readScreenErrors( 0, new Float32Array( 2 ) ) ) ).toEqual( [ Infinity, 1 ] );
    // 近面より近い面は近面で測る: 0 番は面まで 0.2 m でも D = 1 m (ρ(0.1) = 10 > 1 で最も細かいレベル)。1 番は面まで 49 m でレベル 2
    packAt( buffer, 0.3 + 0.7, 0, 0, 1 );
    expect( readLevels( buffer ) ).toEqual( [ 1, 2 ] );
    expect( buffer.readScreenErrors( 0, new Float32Array( 1 ) )[0] ).toBeCloseTo( 0.5 * 100 / 1, 4 );
    // 形の球が無いときも最も細かいレベルで、画面誤差は求めない
    packAt( buffer, 0, 0, 0, 1, {}, null );
    expect( readLevels( buffer ) ).toEqual( [ 1, 1 ] );
    expect( Array.from( buffer.readScreenErrors( 0, new Float32Array( 2 ) ) ) ).toEqual( [ NaN, NaN ] );
} );


test( "levels with the same geometric error resolve to the first registered one", () => {
    const { glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, [ 2, 100 ] );

    buffer.setLevels( [ 0.1, 0.1, 0 ], [ 1, 1, 1 ] );
    packAt( buffer, 0 );
    expect( readLevels( buffer ) ).toEqual( [ 2, 0 ] );

    // カメラが球の中で選ぶ最も細かいレベルも先に登録した方
    buffer.setLevels( [ 0.5, 0, 0 ], [ 1, 1, 1 ] );
    packAt( buffer, 2 );
    expect( readLevels( buffer ) ).toEqual( [ 1, 0 ] );
    expect( buffer.readScreenErrors( 0, new Float32Array( 1 ) )[0] ).toBe( Infinity );
} );


// レベル 0 は最も細かいレベル、レベル 1 は δ = 0.1 で ρ_1 = 0.1 · 100 / D。ヒステリシス 0.1 の帯の端は τ · (1 + 0.1 / 2) = 1.05 と τ / 1.05 なので、
// レベル 1 を保つのは ρ_1 ≤ 1.05 (D ≥ 10 / 1.05 ≈ 9.52)、レベル 0 からレベル 1 へ移るのは ρ_1 ≤ 1 / 1.05 (D ≥ 10.5)
test( "each instance keeps its previous level within the hysteresis band, independently of the other instances", () => {
    const { glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, [ 0, 100 ] );
    buffer.setLevels( [ 0, 0.1 ], [ 1, 1 ] );
    const h = { hysteresis: 0.1 };
    // カメラを x = −(D + 0.5) に置くと、0 番は面まで D、1 番は面まで D + 100 (常にレベル 1)
    const levelsAt = ( d, lod = h ) => { packAt( buffer, -( d + 0.5 ), 0, 0, 1, lod ); return readLevels( buffer ); };

    expect( levelsAt( 10.6 ) ).toEqual( [ 1, 1 ] );
    expect( levelsAt( 9.6 ) ).toEqual( [ 1, 1 ] );
    expect( levelsAt( 9.4 ) ).toEqual( [ 0, 1 ] );
    expect( levelsAt( 10.4 ) ).toEqual( [ 0, 1 ] );
    expect( levelsAt( 10.6 ) ).toEqual( [ 1, 1 ] );

    // 直前のレベルを優先しないなら、帯の中でも許容値で選ぶ
    expect( levelsAt( 9.6 ) ).toEqual( [ 1, 1 ] );
    expect( levelsAt( 9.6, { ...h, keep_previous: false } ) ).toEqual( [ 0, 1 ] );
} );


test( "an empty level drops the instances that select it, and its read-back keeps the level index with no view bits", () => {
    const { glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, [ 5.5, 15.5, 25.5, 35.5 ] );
    buffer.setLevels( [ 0, 0.3 ], [ 1, 0 ] );

    packAt( buffer, 0 );
    expect( packedXs( buffer, 0 ) ).toEqual( [ 5.5, 15.5, 25.5 ] );
    expect( [ buffer.bucketCount( 1 ), buffer.bucketShadowCount( 1 ) ] ).toEqual( [ 0, 0 ] );
    expect( readLevels( buffer ) ).toEqual( [ 0, 0, 0, 1 ] );
    expect( Array.from( buffer.readViewMasks( 0, new Uint8Array( 4 ) ) ) ).toEqual( [ 1, 1, 1, 0 ] );
} );


test( "hidden instances are neither selected nor packed, read back as not drawn, and forget their level", () => {
    const { glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, [ 5.5, 15.5, 25.5 ] );
    buffer.setLevels( [ 0, 0.1 ], [ 1, 1 ] );
    const h = { hysteresis: 0.1 };

    // 1 番をレベル 1 にしてから隠す
    packAt( buffer, 0, 0, 0, 1, h );
    expect( readLevels( buffer ) ).toEqual( [ 0, 1, 1 ] );
    buffer.setVisible( 1, false );
    expect( buffer.isVisible( 1 ) ).toBe( false );
    packAt( buffer, 0, 0, 0, 1, h );
    expect( readLevels( buffer ) ).toEqual( [ 0, -1, 1 ] );
    expect( Array.from( buffer.readScreenErrors( 0, new Float32Array( 3 ) ) )[1] ).toBeNaN();
    expect( Array.from( buffer.readViewMasks( 0, new Uint8Array( 3 ) ) ) ).toEqual( [ 1, 0, 1 ] );
    expect( packedXs( buffer, 1 ) ).toEqual( [ 25.5 ] );

    // 隠していた間は選んでいないので、帯の中 (面まで 9.6) に戻してもレベル 1 を優先しない
    buffer.setVisibleFlags( 0, new Uint8Array( [ 1, 1, 0 ] ) );
    packAt( buffer, 15.5 - 9.6 - 0.5, 0, 0, 1, h );
    expect( readLevels( buffer ) ).toEqual( [ 0, 0, -1 ] );
} );


test( "only the first count instances are selected and read back, and count 0 empties every level", () => {
    const { glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, [ 1, 2, 3, 4 ] );
    buffer.setLevels( [ 0 ], [ 1 ] );
    buffer.setCount( 2 );
    // レベルが 1 つで全部を描くとマスタ VBO を使うので、1 つ目を平面で落とす詰め直しにする
    const views = twoViews();
    buffer.setTransform( 0, translation( 1, -20 ) );
    buffer.pack( 0, 0, 0, IDENTITY, views, 0b01, HALF_METER, true, 0, LOD );
    expect( packedXs( buffer, 0 ) ).toEqual( [ 2 ] );
    expect( readLevels( buffer, 4 ) ).toEqual( [ -1, 0, -1, -1 ] );

    buffer.setCount( 0 );
    packAt( buffer, 0 );
    expect( buffer.bucketCount( 0 ) ).toBe( 0 );
    expect( readLevels( buffer, 4 ) ).toEqual( [ -1, -1, -1, -1 ] );
} );


test( "a pack with no levels, or with nothing to draw, creates neither the packed array nor the level VBOs", () => {
    const { stub, glenv } = createGLEnv();
    const buffer = new InstanceBuffer( 2 );
    buffer.setTransform( 0, translation( 50.5 ) );
    buffer.setTransform( 1, translation( 60.5 ) );
    buffer.setCount( 2 );
    buffer.beginFrame( glenv );
    stub.clear();
    const bucketVbos = () => buffer._bucket_vbos.filter( vbo => vbo !== null ).length;

    expect( packAt( buffer, 0 ) ).toBe( true );
    expect( readLevels( buffer ) ).toEqual( [ -1, -1 ] );
    // 面まで 50 m 以上で、どちらも部品の無いレベル (δ = 0.1、D ≥ 10) を選ぶ
    buffer.setLevels( [ 0, 0.1 ], [ 1, 0 ] );
    expect( packAt( buffer, 0 ) ).toBe( true );
    expect( readLevels( buffer ) ).toEqual( [ 1, 1 ] );
    expect( buffer._packed_u32 ).toBeNull();
    expect( [ bucketVbos(), stub.of( "bufferData" ).length ] ).toEqual( [ 0, 0 ] );

    buffer.setLevels( [ 0, 0.1 ], [ 1, 1 ] );
    packAt( buffer, 0 );
    expect( buffer._packed_u32 ).not.toBeNull();
    expect( [ bucketVbos(), stub.of( "bufferData" ).length ] ).toEqual( [ 2, 2 ] );
} );


test( "the packed record copies the master record and writes the LOD values into the 12 bytes after the color", () => {
    const { glenv } = createGLEnv();
    const layout = InstanceBuffer.createLayout( [ { name: "value", size: 4, unorm8: false, default: [ 0, 0, 0, 0 ] } ] );
    const buffer = new InstanceBuffer( 2, layout );
    const floats = buffer.float_stride;
    buffer.setTransform( 1, Float32Array.from( { length: 16 }, ( _, k ) => k + 1 ) );
    buffer.setColor( 1, [1, 0, 0.5, 1] );
    buffer.setAttribute( layout.attributes.get( "value" ), 1, [7, 8, 9, 10] );
    buffer.setCount( 2 );
    buffer.beginFrame( glenv );
    // 原点の 0 番は部品の無いレベル (面まで 20 m 以上) を選んで描かれなくなる
    buffer.setLevels( [ 0, 0.2 ], [ 1, 0 ] );

    // カメラを 1 番の位置に置く (1 番は伸びた球の中で最も細かいレベル)
    packAt( buffer, 13, 14, 15 );
    expect( buffer.bucketCount( 0 ) ).toBe( 1 );

    // color [1, 0, 0.5, 1] の 4 バイトは float として NaN の並びなので bit で比べる
    const master = Array.from( new Uint32Array( buffer.data.buffer ).subarray( floats, 2 * floats ) );
    const packed = Array.from( buffer._packed_u32.subarray( 0, floats ) );
    expect( floats ).toBe( 20 );
    expect( packed.slice( 0, 13 ) ).toEqual( master.slice( 0, 13 ) );
    expect( packed.slice( 16 ) ).toEqual( master.slice( 16 ) );
    // カメラが球の中: screen_error は +Infinity の代わりの float の最大値、δ = 0 のレベルなので lod_blend は 0、レベル 0
    expect( Number.isFinite( buffer.readScreenErrors( 1, new Float32Array( 1 ) )[0] ) ).toBe( false );
    // 3 番目は 4 · level + 2 + fade (レベル 0、フェードの外)
    expect( Array.from( new Float32Array( buffer._packed_u32.buffer, 13 * 4, 3 ) ) ).toEqual( [ Math.fround( 3.4028234663852886e38 ), 0, 2 ] );
    // マスタのレコードの LOD の値は書かない
    expect( master.slice( 13, 16 ) ).toEqual( [ 0, 0, 0 ] );
} );


// float の区画 0 は speed (成分 0)・uv (成分 1, 2)、unorm8 の区画 1 は tint (バイト 0〜2)・k (バイト 3)。使わない成分とバイトは 0
const MIXED_DECLARATIONS = [
    { name: "speed", size: 1, unorm8: false, default: [ 7 ] },
    { name: "uv", size: 2, unorm8: false, default: [ 0.25, -1 ] },
    { name: "tint", size: 3, unorm8: true, default: [ 1, 0.5, 0 ] },
    { name: "k", size: 1, unorm8: true, default: [ 0.2 ] },
];


/** 宣言どおりの区画の 8 words (float の区画 4 words + unorm8 の区画 4 words) を、属性ごとの期待値 expected から組む */
function expectedSlots( expected, i )
{
    const words = new Uint32Array( 8 );
    const floats = new Float32Array( words.buffer );
    const bytes = new Uint8Array( words.buffer );
    floats[0] = expected.speed[i];
    floats[1] = expected.uv[2 * i];
    floats[2] = expected.uv[2 * i + 1];
    bytes.set( expected.tint.slice( 3 * i, 3 * i + 3 ), 16 );
    bytes[19] = expected.k[i];
    return Array.from( words );
}


test( "named attributes read back, fill the master record and the packed records at their declared slots through bulk and single writes and capacity growth", () => {
    const { stub, glenv } = createGLEnv();
    const layout = InstanceBuffer.createLayout( MIXED_DECLARATIONS );
    const entry = name => layout.attributes.get( name );
    const rand = random( 77 );
    let capacity = 40;
    const buffer = new InstanceBuffer( capacity, layout );
    expect( buffer.float_stride ).toBe( 24 );
    // 期待値は宣言の型で丸める (float は 32 bit、unorm8 は 0–1 にクランプして 1/255 刻み)
    const byte = v => Math.round( Math.min( Math.max( v, 0 ), 1 ) * 255 );
    const expected = { speed: [], uv: [], tint: [], k: [] };
    const fillDefaults = ( begin, end ) => {
        for ( let i = begin; i < end; ++i ) {
            expected.speed[i] = 7;
            expected.uv.splice( 2 * i, 2, 0.25, -1 );
            expected.tint.splice( 3 * i, 3, 255, 128, 0 );
            expected.k[i] = byte( 0.2 );
        }
    };
    fillDefaults( 0, capacity );
    for ( let i = 0; i < capacity; ++i ) buffer.setTransform( i, translation( 3 * i ) );
    buffer.setCount( capacity );
    buffer.setLevels( [ 0, 0.1, 0.3 ], [ 1, 1, 1 ] );
    buffer.beginFrame( glenv );

    const write = () => {
        const speeds = Float32Array.from( { length: 12 }, () => 100 * rand() - 50 );
        buffer.setAttributes( entry( "speed" ), 3, speeds );
        speeds.forEach( ( v, k ) => { expected.speed[3 + k] = v; } );
        const uvs = Array.from( { length: 2 * 9 }, () => 4 * rand() - 2 );
        buffer.setAttributes( entry( "uv" ), 20, uvs );
        uvs.forEach( ( v, k ) => { expected.uv[40 + k] = Math.fround( v ); } );
        const tints = new Float64Array( 3 * 6 ).map( () => 1.4 * rand() - 0.2 );
        buffer.setAttributes( entry( "tint" ), 30, tints );
        tints.forEach( ( v, k ) => { expected.tint[90 + k] = byte( v ); } );
        for ( const i of [ 0, 17, 33 ] ) {
            const v = 1.4 * rand() - 0.2;
            buffer.setAttribute( entry( "k" ), i, [ v ] );
            expected.k[i] = byte( v );
            const s = 10 * rand();
            buffer.setAttribute( entry( "speed" ), i, [ s ] );
            expected.speed[i] = Math.fround( s );
        }
    };
    const readBack = () => {
        for ( let i = 0; i < capacity; ++i ) {
            expect( Array.from( buffer.getAttribute( entry( "speed" ), i, new Float64Array( 1 ) ) ) ).toEqual( [ expected.speed[i] ] );
            expect( Array.from( buffer.getAttribute( entry( "uv" ), i, new Float32Array( 2 ) ) ) ).toEqual( expected.uv.slice( 2 * i, 2 * i + 2 ) );
            expect( Array.from( buffer.getAttribute( entry( "tint" ), i, new Float64Array( 3 ) ) ) ).toEqual( expected.tint.slice( 3 * i, 3 * i + 3 ).map( b => b / 255 ) );
            expect( Array.from( buffer.getAttribute( entry( "k" ), i, new Float64Array( 1 ) ) ) ).toEqual( [ expected.k[i] / 255 ] );
        }
    };
    const masterSlots = ( u32, i ) => Array.from( u32.subarray( i * 24 + 16, i * 24 + 24 ) );
    const checkPacked = () => {
        const packed = buffer._packed_u32;
        const f = new Float32Array( packed.buffer );
        let seen = 0;
        for ( let l = 0; l < 3; ++l ) {
            for ( let r = buffer._bucket_offsets[l], end = r + buffer.bucketShadowCount( l ); r < end; ++r ) {
                const i = f[r * 24 + 3] / 3;
                expect( Array.from( packed.subarray( r * 24 + 16, r * 24 + 24 ) ) ).toEqual( expectedSlots( expected, i ) );
                ++seen;
            }
        }
        expect( seen ).toBe( buffer.count );
    };

    // マスタ VBO へ流す範囲と作り直した VBO の中身は、流す時点の区画を写して確かめる
    // VBO は確保 (bufferData) の直後に全体を書き込む (GpuBuffer.write) ので、その書き込みを作り直した VBO の中身とする
    const uploads = [];
    const created = [];
    let allocated = false;
    stub.gl.bufferSubData = ( target, dst, src ) => {
        if ( target !== stub.gl.ARRAY_BUFFER ) return;
        const words = new Uint32Array( src.buffer.slice( src.byteOffset, src.byteOffset + src.byteLength ) );
        if ( allocated ) created.push( words );
        else uploads.push( { dst, words } );
        allocated = false;
    };
    stub.gl.bufferData = ( _target, src ) => { allocated = typeof src === "number"; };

    for ( let round = 0; round < 3; ++round ) {
        write();
        readBack();
        uploads.length = 0;
        buffer.vertexBinding();
        expect( uploads.length ).toBe( 1 );
        const first = uploads[0].dst / buffer.byte_stride;
        for ( let i = first; i < first + uploads[0].words.length / 24; ++i ) {
            expect( masterSlots( uploads[0].words, i - first ) ).toEqual( expectedSlots( expected, i ) );
        }
        packAt( buffer, 1.5 + 20 * round );
        expect( buffer.bucketCount( 0 ) * buffer.bucketCount( 1 ) * buffer.bucketCount( 2 ) ).toBeGreaterThan( 0 );
        checkPacked();
        const master = new Uint32Array( buffer.data.buffer );
        for ( let i = 0; i < capacity; ++i ) expect( masterSlots( master, i ) ).toEqual( expectedSlots( expected, i ) );

        // 増やした分は既定値、残した分は書いた値
        created.length = 0;
        buffer.setCapacity( capacity + 10 );
        fillDefaults( capacity, capacity + 10 );
        expect( created.length ).toBe( 2 );
        for ( const words of created ) {
            for ( let i = 0; i < capacity + 10; ++i ) expect( masterSlots( words, i ) ).toEqual( expectedSlots( expected, i ) );
        }
        for ( let i = capacity; i < capacity + 10; ++i ) buffer.setTransform( i, translation( 3 * i ) );
        capacity += 10;
        buffer.setCount( capacity );
        buffer.beginFrame( glenv );
        readBack();
    }
} );


// --- ビュー (主カメラと影のカスケード) ----------------------------------------

/** ビュー 0 が平面 y >= 0 (主カメラ)、ビュー 1 が平面 y >= cascade_y (カスケード) の組 */
function twoViews( cascade_y = -10 )
{
    const views = CullViews.create();
    views.count = 2;
    views.planes.set( [ 0, 1, 0, 0 ], 0 );
    views.counts[0] = 1;
    views.planes.set( [ 0, 1, 0, -cascade_y ], views.offsets[1] * 4 );
    views.counts[1] = 1;
    return views;
}


/** (x, y) にインスタンスを置き、レベルを 1 つ (幾何誤差 0) にした begin 済みのバッファ */
function createPlacedBuffer( glenv, points )
{
    const buffer = new InstanceBuffer( points.length );
    points.forEach( ( [ x, y ], i ) => buffer.setTransform( i, translation( x, y ) ) );
    buffer.setCount( points.length );
    buffer.setLevels( [ 0 ], [ 1 ] );
    buffer.beginFrame( glenv );
    return buffer;
}


/** レベル bucket に詰めた (影の分を含む) レコードの x 平行移動を詰めた順に読む */
function packedShadowXs( buffer, bucket )
{
    const f = new Float32Array( buffer._packed_u32.buffer );
    const offset = buffer._bucket_offsets[bucket];
    const xs = [];
    for ( let i = 0; i < buffer.bucketShadowCount( bucket ); ++i ) {
        xs.push( f[( offset + i ) * FLOATS + 3] );
    }
    return xs;
}


/** 平面 views・群のマスク group_mask・形の球 HALF_METER のカメラ原点の詰め直し */
function packViews( buffer, views, group_mask, lod = {} )
{
    return buffer.pack( 0, 0, 0, IDENTITY, views, group_mask, HALF_METER, true, 0, { ...LOD, ...lod } );
}


// 主カメラは y >= 0、カスケードは y >= -10。y = -12 の箱はどちらの外。レベルは D ≥ 10 でレベル 1、D ≥ 20 でレベル 2
test( "an instance outside the view with its previous level's margin is reselected when a level with a larger margin would reach the view", () => {
    const { glenv } = createGLEnv();
    // 主カメラは y >= 0。(0, -3) は余白 0 の半径 0.5 では外、レベル 0 の余白 5 m を足すと入る
    const make = () => {
        const buffer = createPlacedBuffer( glenv, [ [ 0, -3 ] ] );
        buffer.setLevels( [ 0, 0.1 ], [ 1, 1 ], [ 5, 0 ] );
        return buffer;
    };
    const pack = ( buffer, cx ) => buffer.pack( cx, 0, 0, IDENTITY, twoViews(), 0b01, HALF_METER, true, 0, LOD );
    const moved = make();
    // 遠くではレベル 1 (余白 0) を選び、主カメラの外なので描かない
    pack( moved, 15 );
    expect( [ moved.levelOf( 0 ), moved.bucketCount( 1 ) ] ).toEqual( [ -1, 0 ] );
    // 寄るとレベル 0 になり、その余白で主カメラに入る。直前のレベルによらず、初めから寄った位置で選んだ結果と同じ
    pack( moved, 3 );
    const fresh = make();
    pack( fresh, 3 );
    expect( [ moved.levelOf( 0 ), moved.bucketCount( 0 ) ] ).toEqual( [ 0, 1 ] );
    expect( [ fresh.levelOf( 0 ), fresh.bucketCount( 0 ) ] ).toEqual( [ 0, 1 ] );
} );


test( "each level packs the main view instances first, then the shadow-only ones, and drops instances outside every view", () => {
    const { glenv } = createGLEnv();
    const buffer = createPlacedBuffer( glenv, [ [5, 1], [6, -5], [15, -12], [16, 2], [25, -3], [35, 4], [36, -6] ] );
    buffer.setLevels( [ 0, 0.1, 0.2 ], [ 1, 1, 1 ] );
    expect( packViews( buffer, twoViews(), 0b11 ) ).toBe( true );

    expect( [0, 1, 2].map( b => buffer.bucketCount( b ) ) ).toEqual( [1, 1, 1] );
    expect( [0, 1, 2].map( b => buffer.bucketShadowCount( b ) ) ).toEqual( [2, 1, 3] );
    expect( [0, 1, 2].map( b => packedShadowXs( buffer, b ) ) ).toEqual( [ [5, 6], [16], [35, 25, 36] ] );
    expect( [0, 1, 2].map( b => buffer.bucketViewMask( b ) ) ).toEqual( [0b11, 0b11, 0b11] );
    expect( Array.from( buffer._bucket_offsets.subarray( 0, 3 ) ) ).toEqual( [0, 2, 3] );
    // どのビューにも入らない箱は描かないレベル (-1)
    expect( readLevels( buffer ) ).toEqual( [ 0, 0, -1, 1, 2, 2, 2 ] );

    // 群がカスケードの外なら、影だけの分は無い
    expect( packViews( buffer, twoViews(), 0b01 ) ).toBe( true );
    expect( [0, 1, 2].map( b => buffer.bucketShadowCount( b ) ) ).toEqual( [1, 1, 1] );
    expect( [0, 1, 2].map( b => buffer.bucketViewMask( b ) ) ).toEqual( [0b01, 0b01, 0b01] );
} );


test( "a level of shadow-only instances has no main view instances and only the cascade bit", () => {
    const { glenv } = createGLEnv();
    const buffer = createPlacedBuffer( glenv, [ [5, -3], [6, -4] ] );
    packViews( buffer, twoViews(), 0b11 );
    expect( [ buffer.bucketCount( 0 ), buffer.bucketShadowCount( 0 ), buffer.bucketViewMask( 0 ) ] ).toEqual( [ 0, 2, 0b10 ] );
    expect( Array.from( buffer.readViewMasks( 0, new Uint8Array( 2 ) ) ) ).toEqual( [ 0b10, 0b10 ] );
} );


test( "with a single level the master VBO is drawn only when no instance is shadow-only or dropped", () => {
    const { glenv } = createGLEnv();
    const all_main = createPlacedBuffer( glenv, [ [5, 1], [6, 2] ] );
    packViews( all_main, twoViews(), 0b11 );
    expect( [ all_main._pack_uses_master, all_main.bucketCount( 0 ), all_main.bucketShadowCount( 0 ) ] ).toEqual( [ true, 2, 2 ] );
    expect( all_main._packed_u32 ).toBeNull();

    const with_shadow = createPlacedBuffer( glenv, [ [5, 1], [6, -2] ] );
    packViews( with_shadow, twoViews(), 0b11 );
    expect( [ with_shadow._pack_uses_master, with_shadow.bucketCount( 0 ), with_shadow.bucketShadowCount( 0 ) ] ).toEqual( [ false, 1, 2 ] );
    expect( packedShadowXs( with_shadow, 0 ) ).toEqual( [5, 6] );

    // レベルが 2 つなら全部を主カメラで描いても詰め直す
    const two_levels = createPlacedBuffer( glenv, [ [5, 1], [6, 2] ] );
    two_levels.setLevels( [ 0, 10 ], [ 1, 1 ] );
    packViews( two_levels, twoViews(), 0b11 );
    expect( [ two_levels._pack_uses_master, two_levels.bucketCount( 0 ) ] ).toEqual( [ false, 2 ] );
} );


/** 詰め直したレコードの LOD の値 [x 平行移動, screen_error, lod_blend, level] を詰めた順に読む (level は 3 番目の値 4 · level + 2 + fade から戻す) */
function packedLodValues( buffer )
{
    const f = new Float32Array( buffer._packed_u32.buffer );
    const n = buffer.float_stride;
    const out = [];
    for ( let l = 0; l < buffer.num_levels; ++l ) {
        for ( let k = 0; k < buffer.bucketShadowCount( l ); ++k ) {
            const b = ( buffer._bucket_offsets[l] + k ) * n;
            out.push( [ f[b + 3], f[b + 13], f[b + 14], Math.floor( f[b + 15] / 4 ) ] );
        }
    }
    return out;
}


// レベル 0 は δ = 0.2、レベル 1 は δ = 0、レベル 2 は δ = 0.1。D = x − 0.5、ρ_i = δ_i · 100 / D、lod_blend = clamp( 2ρ − 1, 0, 1 )
test( "every packed record carries the read-back screen error and level of its instance and the blend of the chosen level", () => {
    const { glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, [ 25.5, 15.5, 5.5, 12.5 ] );
    buffer.setLevels( [ 0.2, 0, 0.1 ], [ 1, 1, 1 ] );
    packAt( buffer, 0 );

    const xs = [ 25.5, 15.5, 5.5, 12.5 ];
    const errors = buffer.readScreenErrors( 0, new Float32Array( 4 ) );
    const levels = buffer.readLevels( 0, new Int8Array( 4 ) );
    const by_x = new Map( packedLodValues( buffer ).map( v => [ v[0], v.slice( 1 ) ] ) );
    expect( by_x.size ).toBe( 4 );
    xs.forEach( ( x, i ) => {
        const [ rho, blend, level ] = by_x.get( x );
        expect( rho ).toBe( errors[i] );
        expect( level ).toBe( levels[i] );
    } );
    expect( Array.from( levels ) ).toEqual( [ 0, 2, 1, 2 ] );
    // 選んだレベルの ρ' = 0.8 (D 25)、0.1 · 100 / 15、0 (δ = 0)、0.1 · 100 / 12
    const blends = xs.map( x => by_x.get( x )[1] );
    const expected = [ 0.8, 10 / 15, 0, 10 / 12 ].map( rho => Math.fround( Math.min( Math.max( 2 * rho - 1, 0 ), 1 ) ) );
    expect( blends ).toEqual( expected );
    expect( blends.every( b => b >= 0 && b <= 1 ) ).toBe( true );
} );


test( "without a shape sphere the packed screen error and blend are 0 instead of NaN", () => {
    const { glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, [ 5, 6 ] );
    buffer.setLevels( [ 0.5, 1 ], [ 1, 1 ] );
    // 形の球があれば、どのレベルも許容値を超えて最も細かいレベル 0 (ρ' = 0.5 · 100 / 4.5 > 1 なので lod_blend は 1)
    packAt( buffer, 0 );
    expect( packedLodValues( buffer ).map( v => v[2] ) ).toEqual( [ 1, 1 ] );

    packAt( buffer, 0, 0, 0, 1, {}, null );
    expect( Array.from( buffer.readScreenErrors( 0, new Float32Array( 2 ) ) ).every( Number.isNaN ) ).toBe( true );
    expect( packedLodValues( buffer ) ).toEqual( [ [ 5, 0, 0, 0 ], [ 6, 0, 0, 0 ] ] );
} );


test( "a hook that reads the LOD values keeps a single all-main level off the master VBO", () => {
    const { glenv } = createGLEnv();
    const plain = createPlacedBuffer( glenv, [ [5, 1], [6, 2] ] );
    packViews( plain, twoViews(), 0b11 );
    expect( plain._pack_uses_master ).toBe( true );

    const fresh = createPlacedBuffer( glenv, [ [5, 1], [6, 2] ] );
    fresh.pack( 0, 0, 0, IDENTITY, twoViews(), 0b11, HALF_METER, true, 0, { ...LOD, fresh_lod: true } );
    expect( [ fresh._pack_uses_master, fresh.bucketCount( 0 ) ] ).toEqual( [ false, 2 ] );
    expect( packedLodValues( fresh ).map( v => v[3] ) ).toEqual( [ 0, 0 ] );
    expect( packedLodValues( fresh ).every( v => v[1] > 0 ) ).toBe( true );
} );


test( "pack repacks when a cascade plane or the group mask changes and skips while the views stay the same", () => {
    const { glenv } = createGLEnv();
    const buffer = createPlacedBuffer( glenv, [ [5, 1], [6, -5] ] );
    expect( packViews( buffer, twoViews(), 0b11 ) ).toBe( true );
    expect( packViews( buffer, twoViews(), 0b11 ) ).toBe( false );

    // カスケードが y >= -2 へ縮むと y = -5 の箱は影からも外れる
    expect( packViews( buffer, twoViews( -2 ), 0b11 ) ).toBe( true );
    expect( buffer.bucketShadowCount( 0 ) ).toBe( 1 );
    expect( packViews( buffer, twoViews( -10 ), 0b01 ) ).toBe( true );
    expect( buffer.bucketShadowCount( 0 ) ).toBe( 1 );
    expect( packViews( buffer, twoViews( -10 ), 0b11 ) ).toBe( true );
    expect( buffer.bucketShadowCount( 0 ) ).toBe( 2 );
} );


/** 種 seed から [0, 1) の擬似乱数を返す関数 (mulberry32) */
function random( seed )
{
    let t = seed >>> 0;
    return () => {
        t = ( t + 0x6D2B79F5 ) >>> 0;
        let r = Math.imul( t ^ ( t >>> 15 ), 1 | t );
        r = ( r + Math.imul( r ^ ( r >>> 7 ), 61 | r ) ) ^ r;
        return ( ( r ^ ( r >>> 14 ) ) >>> 0 ) / 4294967296;
    };
}


/** 主カメラ 6 枚、カスケード 4 つに 5 枚ずつの、原点の近くを通る乱数の平面の組 */
function randomViews( rand )
{
    const views = CullViews.create();
    views.count = CullViews.MAX_VIEWS;
    for ( let v = 0; v < views.count; ++v ) {
        views.counts[v] = ( v === 0 ) ? CullViews.MAIN_PLANES : CullViews.CASCADE_PLANES;
        for ( let k = 0; k < views.counts[v]; ++k ) {
            const n = [ rand() - 0.5, rand() - 0.5, rand() - 0.5 ];
            const len = Math.hypot( ...n );
            views.planes.set( [ n[0] / len, n[1] / len, n[2] / len, 20 + 30 * rand() ], ( views.offsets[v] + k ) * 4 );
        }
    }
    return views;
}


/** 伸縮と回転のある乱数の変換 (列優先 4×4) */
function randomTransform( rand )
{
    const m = new Float32Array( 16 );
    for ( let k = 0; k < 12; ++k ) {
        m[k] = ( k % 5 === 0 ? 1 : 0 ) + 0.6 * ( rand() - 0.5 );
    }
    m[3] = m[7] = m[11] = 0;
    m[12] = 120 * ( rand() - 0.5 );
    m[13] = 120 * ( rand() - 0.5 );
    m[14] = 120 * ( rand() - 0.5 );
    m[15] = 1;
    return m;
}


/** 伸縮と回転のある乱数の変換を count 個置いた begin 済みのバッファ */
function createRandomBuffer( glenv, rand, count )
{
    const buffer = new InstanceBuffer( count );
    for ( let i = 0; i < count; ++i ) {
        buffer.setTransform( i, randomTransform( rand ) );
    }
    buffer.setCount( count );
    buffer.beginFrame( glenv );
    return buffer;
}


/** インスタンス i で移した形の球が、ビュー v の全平面の内側にかかるかを定義どおりに調べたマスク */
function bruteForceMask( buffer, i, views, group_mask, shape, scale )
{
    const f = buffer.data;
    const b = i * FLOATS;
    const c = shape.center;
    const x = f[b    ] * c[0] + f[b + 1] * c[1] + f[b +  2] * c[2] + f[b +  3];
    const y = f[b + 4] * c[0] + f[b + 5] * c[1] + f[b +  6] * c[2] + f[b +  7];
    const z = f[b + 8] * c[0] + f[b + 9] * c[1] + f[b + 10] * c[2] + f[b + 11];
    const radius = shape.radius * scale * maxStretch( f[b], f[b + 1], f[b + 2], f[b + 4], f[b + 5], f[b + 6], f[b + 8], f[b + 9], f[b + 10] );
    let mask = 0;
    for ( let v = 0; v < views.count; ++v ) {
        if ( ( group_mask & ( 1 << v ) ) === 0 ) continue;
        let inside = true;
        for ( let k = 0; k < views.counts[v]; ++k ) {
            const o = ( views.offsets[v] + k ) * 4;
            if ( views.planes[o] * x + views.planes[o + 1] * y + views.planes[o + 2] * z + views.planes[o + 3] < -radius ) inside = false;
        }
        if ( inside ) mask |= 1 << v;
    }
    return mask;
}


/** インスタンス i のレベルを定義どおりに選ぶ (直前のレベルを優先しない。最も細かいレベルは幾何誤差 0 の 1 つ) */
function bruteForceLevel( buffer, i, shape, scale, errors )
{
    const f = buffer.data;
    const b = i * FLOATS;
    const c = shape.center;
    const x = f[b    ] * c[0] + f[b + 1] * c[1] + f[b +  2] * c[2] + f[b +  3];
    const y = f[b + 4] * c[0] + f[b + 5] * c[1] + f[b +  6] * c[2] + f[b +  7];
    const z = f[b + 8] * c[0] + f[b + 9] * c[1] + f[b + 10] * c[2] + f[b + 11];
    const s = scale * maxStretch( f[b], f[b + 1], f[b + 2], f[b + 4], f[b + 5], f[b + 6], f[b + 8], f[b + 9], f[b + 10] );
    const radius = shape.radius * s;
    const d = Math.hypot( x, y, z ) * scale - radius;
    const finest = errors.indexOf( 0 );
    if ( d <= 0 ) return finest;
    let best = finest;
    // 幾何誤差はインスタンスの座標系の m なので、インスタンスとノードの倍率 s を掛けて世界の m にする
    errors.forEach( ( error, l ) => {
        if ( error * s * LOD.focal_length / Math.max( d, LOD.near ) <= LOD.tolerance && error > errors[best] ) best = l;
    } );
    return best;
}


// レベルのマスクの和にすでにあるカスケードを調べない近道で、詰める集合・順序・レベルの和が変わらないこと
test( "pack gives the same levels, counts, packed order and level masks as testing every view of every instance", () => {
    const { glenv } = createGLEnv();
    const shape = { center: [ 0.3, -0.2, 0.1 ], radius: 4 };
    const scale = 1.5;
    // 登録順と幾何誤差の順をずらす。焦点距離 100 px でレベル 1 は D ≥ 40 s、レベル 0 は D ≥ 80 s (s はインスタンスとノードの倍率)
    const errors = [ 0.8, 0, 0.4 ];
    const kinds = new Set();
    const chosen = new Set();
    let shortcuts = 0;

    for ( let seed = 1; seed <= 20; ++seed ) {
        const rand = random( seed );
        const count = 150;
        const buffer = createRandomBuffer( glenv, rand, count );
        buffer.setLevels( errors, [ 1, 1, 1 ] );
        const views = randomViews( rand );
        const group_mask = ( seed % 4 === 0 ) ? 0b11110 : ( seed % 4 === 1 ) ? 0b10111 : 0b11111;
        buffer.pack( 0, 0, 0, scaling( scale ), views, group_mask, shape, true, 0, { ...LOD, keep_previous: false } );

        const expected = errors.map( () => ( { main: [], shadow: [], union: 0 } ) );
        const f = buffer.data;
        for ( let i = 0; i < count; ++i ) {
            const l = bruteForceLevel( buffer, i, shape, scale, errors );
            const mask = bruteForceMask( buffer, i, views, group_mask, shape, scale );
            expect( buffer.levelOf( i ) ).toBe( mask === 0 ? -1 : l );
            chosen.add( l );
            if ( mask === 0 ) continue;
            const kept = buffer._view_masks[i];
            expect( [ kept & 1, kept !== 0, kept & ~mask ] ).toEqual( [ mask & 1, true, 0 ] );
            if ( kept !== mask ) ++shortcuts;
            kinds.add( ( mask & 1 ) !== 0 ? ( mask === 1 ? "main only" : "main and shadow" ) : "shadow only" );
            ( ( mask & 1 ) !== 0 ? expected[l].main : expected[l].shadow ).push( i );
            expected[l].union |= mask;
        }

        const ids = new Map();
        for ( let i = 0; i < count; ++i ) ids.set( f[i * FLOATS + 3], i );
        const packed = new Float32Array( buffer._packed_u32.buffer );
        errors.forEach( ( _, l ) => {
            const order = [];
            for ( let k = 0; k < buffer.bucketShadowCount( l ); ++k ) {
                order.push( ids.get( packed[( buffer._bucket_offsets[l] + k ) * FLOATS + 3] ) );
            }
            expect( {
                count:  buffer.bucketCount( l ),
                order,
                union:  buffer.bucketViewMask( l ),
            } ).toEqual( {
                count:  expected[l].main.length,
                order:  [ ...expected[l].main, ...expected[l].shadow ],
                union:  expected[l].union,
            } );
        } );
    }
    // 判定の分かれ目をすべて踏み、どのレベルも選ばれ、近道で調べなかったカスケードがある
    expect( [ ...kinds ].sort() ).toEqual( [ "main and shadow", "main only", "shadow only" ] );
    expect( [ ...chosen ].sort() ).toEqual( [ 0, 1, 2 ] );
    expect( shortcuts ).toBeGreaterThan( 100 );
} );

// --- 区画ごとの平面の判定 -------------------------------------------------


/**
 * 同じインスタンスを置いた、区画で平面を判定するバッファ (cells) とインスタンスごとに判定するバッファ (reference) の組
 *
 * インスタンスは一辺 spread m の箱に置く (clusters > 0 なら半径 spread / 20 の塊に寄せる)。placements なら半分を配置で書き、
 * hidden 個おきに非表示にし、odd なら中心か伸縮の上限が有限でないものと伸縮の極端なものを混ぜる。レベルは 4 つで、all_drawn でなければ最も粗いものが部品を持たない。
 */
function createCellPair( glenv, rand, count, { capacity = count, spread = 120, clusters = 0, placements = false, hidden = 0, odd = false, all_drawn = false, margins = undefined } = {} )
{
    const centres = Array.from( { length: clusters }, () => [ spread * ( rand() - 0.5 ), spread * ( rand() - 0.5 ), spread * ( rand() - 0.5 ) ] );
    const items = [];
    for ( let i = 0; i < count; ++i ) {
        const item = ( placements && i % 2 === 0 ) ? { placement: randomPlacement( rand ).placement } : { matrix: randomTransform( rand ) };
        const position = item.placement ?? item.matrix.subarray( 12, 15 );
        for ( let k = 0; k < 3; ++k ) {
            position[k] = ( clusters > 0 ) ? centres[i % clusters][k] + spread / 20 * ( rand() - 0.5 ) : spread * ( rand() - 0.5 );
        }
        if ( odd && i % 37 === 5 ) {
            // 原点の近くの区画はどの平面の外にもならないので、場の端に置く
            const kinds = [ [ NaN, 0, 0 ], [ Infinity, 55, 0 ], [ 55, -Infinity, 0 ], [ -50, 52, NaN ], [ -Infinity, -55, 5 ] ];
            position.set( kinds[( i / 37 | 0 ) % kinds.length] );
        }
        if ( odd && item.matrix && i % 41 === 7 ) {
            // 伸縮の上限が 0・巨大・NaN
            const factor = [ 0, 1e6, NaN ][( i / 41 | 0 ) % 3];
            for ( let k = 0; k < 12; ++k ) item.matrix[k] *= factor;
        }
        items.push( item );
    }
    const make = cell_min_count => {
        const buffer = new InstanceBuffer( capacity );
        items.forEach( ( item, i ) => item.placement ? buffer.setPlacement( i, item.placement ) : buffer.setTransform( i, item.matrix ) );
        for ( let i = 0; hidden > 0 && i < count; i += hidden ) buffer.setVisible( i, false );
        buffer.setCount( count );
        buffer.setLevels( [ 0.3, 0, 0.15, 0.6 ], [ 1, 1, 1, all_drawn ? 1 : 0 ], margins );
        buffer.beginFrame( glenv );
        buffer._cell_min_count = cell_min_count;
        return buffer;
    };
    return { cells: make( 0 ), reference: make( Infinity ) };
}


/** 法線が座標軸の向き (ほかの成分は 0 か -0) の、原点の近くを通る乱数の平面の組 (主カメラ 6 枚、カスケード 4 つに 5 枚ずつ) */
function axisViews( rand )
{
    const views = randomViews( rand );
    for ( let k = 0; k < CullViews.MAX_PLANES; ++k ) {
        const axis = Math.floor( 3 * rand() );
        const sign = rand() < 0.5 ? -1 : 1;
        views.planes.set( [ 0, 1, 2 ].map( a => a === axis ? sign : ( rand() < 0.5 ? -0 : 0 ) ), 4 * k );
    }
    return views;
}


/** f64 の値の bit 列 (NaN と ±0 も区別する) */
function f64Bits( values )
{
    return Array.from( new Uint32Array( Float64Array.from( values ).buffer ) );
}


/** 直前の選択の読み出し・レベル・詰めたレコード・三角形数の表に使う値の全部 */
function selectionSnapshot( buffer )
{
    const count = buffer.count;
    const levels = buffer.num_levels;
    let total = 0;
    for ( let l = 0; l < levels; ++l ) total += buffer.bucketShadowCount( l );
    const main = Array.from( buffer._main.subarray( 0, count ) );
    return {
        levels:   Array.from( buffer.readLevels( 0, new Int8Array( count ) ) ),
        errors:   Array.from( new Uint32Array( buffer.readScreenErrors( 0, new Float32Array( count ) ).buffer ) ),
        masks:    Array.from( buffer.readViewMasks( 0, new Uint8Array( count ) ) ),
        selected: Array.from( buffer._selected.subarray( 0, count ) ),
        basis:    Array.from( buffer._basis.subarray( 0, count ) ),
        blends:   Array.from( new Uint32Array( buffer._blends.slice( 0, count ).buffer ) ).map( ( b, i ) => buffer._view_masks[i] !== 0 ? b : 0 ),
        main,
        units:    f64Bits( Array.from( buffer._units.subarray( 0, count ), ( u, i ) => main[i] !== 0 ? u : 0 ) ),
        buckets:  Array.from( { length: levels }, ( _, l ) => [ buffer.bucketCount( l ), buffer.bucketShadowCount( l ), buffer.bucketViewMask( l ), buffer._bucket_offsets[l] ] ),
        master:   buffer._pack_uses_master,
        packed:   ( total === 0 || buffer._pack_uses_master ) ? [] : Array.from( buffer._packed_u32.subarray( 0, total * buffer.float_stride ) ),
    };
}


/** 区画で判定したインスタンスを、区画が群のどのビューの外にもあるもの・どの平面も調べないもの・それ以外に数える */
function countCellKinds( buffer, group_mask, kinds )
{
    for ( let i = 0; i < buffer.count; ++i ) {
        const c = buffer._cell_of[i];
        if ( ( buffer._cell_out[c] & group_mask ) === group_mask ) ++kinds.outside;
        else if ( buffer._cell_planes[c] === 0 ) ++kinds.inside;
        else ++kinds.straddling;
    }
}


// 一様な場・塊の場・非表示・配置と行列の混在・有限でない中心と伸縮・座標軸向きの平面・カリング無し・平面の無いビュー・負の余白・
// 形の球の中心の変更・上限の変更・三角形数の表と予算の選び直しで、区画で判定しても読み出し・詰めたレコード・三角形数の表が bit で同じ
test( "testing the view planes per cell reads back, packs and measures exactly what testing every instance gives", () => {
    const { glenv } = createGLEnv();
    const shapes = [ { center: [ 0.3, -0.2, 0.1 ], radius: 1.5 }, { center: [ -0.4, 0.5, 0.2 ], radius: 2 } ];
    const costs = [ 40, 100, 70, 0 ];
    const unbounded = CullViews.create();
    unbounded.count = CullViews.MAX_VIEWS;
    const kinds = { outside: 0, inside: 0, straddling: 0 };
    let packs = 0, grid_packs = 0;
    const cases = [
        [ 1, {} ], [ 2, { clusters: 6 } ], [ 3, { hidden: 5 } ], [ 4, { placements: true, capacity: 2600 } ],
        [ 5, { odd: true } ], [ 6, { odd: true, clusters: 3, placements: true } ], [ 7, { spread: 4000 } ], [ 8, { odd: true, all_drawn: true } ],
    ];
    for ( const [ seed, options ] of cases ) {
        const rand = random( 500 + seed );
        const count = 2000;
        const { cells, reference } = createCellPair( glenv, rand, count, options );
        for ( let step = 0; step < 12; ++step ) {
            const views = ( step === 9 ) ? unbounded : ( step % 3 === 1 ) ? axisViews( rand ) : randomViews( rand );
            if ( options.spread === 4000 ) {
                for ( let k = 0; k < CullViews.MAX_PLANES; ++k ) views.planes[4 * k + 3] *= 40;
            }
            const group_mask = [ 0b11111, 0b11110, 0b00001, 0b10101 ][step % 4];
            const cull = step !== 7;
            const margin = ( step === 5 ) ? 3 : ( step === 10 ) ? -0.5 : 0;
            const shape = shapes[step === 11 ? 1 : 0];
            const world = ( step % 3 === 2 ) ? new Float64Array( [ 1.2, 0.3, 0, 0,  -0.2, 0.9, 0.1, 0,  0, 0, 1.5, 0,  0, 0, 0, 1 ] ) : scaling( 1.5 );
            const measured = step % 2 === 0;
            const histograms = [];
            const camera = [ 80 * ( rand() - 0.5 ), 80 * ( rand() - 0.5 ), 40 * ( rand() - 0.5 ) ];
            for ( const buffer of [ cells, reference ] ) {
                const histogram = measured ? new LodHistogram() : null;
                histogram?.begin( 0.5 );
                const lod = { ...LOD, hysteresis: 0.2, keep_previous: step > 0, reselect: step > 0 && !measured, histogram, costs };
                histograms.push( { result: buffer.pack( ...camera, world, views, group_mask, shape, cull, margin, lod ), histogram } );
            }
            expect( histograms[0].result ).toBe( histograms[1].result );
            expect( selectionSnapshot( cells ) ).toEqual( selectionSnapshot( reference ) );
            if ( measured ) expect( histogramBits( histograms[0].histogram ) ).toEqual( histogramBits( histograms[1].histogram ) );
            ++packs;
            if ( cull && step !== 9 && cells._cell_version === cells.transform_version ) {
                // 有限でない中心があっても場を XY の両方向に区画へ分ける
                expect( cells._cell_total ).toBeGreaterThanOrEqual( 10 );
                expect( Array.from( cells._cell_extent ).every( Number.isFinite ) ).toBe( true );
                ++grid_packs;
                countCellKinds( cells, group_mask, kinds );
            }

            // 変換の書き直し (区画を作り直す) と count の増減
            if ( step === 3 ) {
                for ( const buffer of [ cells, reference ] ) buffer.setTransforms( 100, new Float32Array( 16 * 300 ).map( ( _, k ) => [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 30, -20, ( k >> 4 ) % 50, 1 ][k % 16] ) );
            }
            if ( step === 6 ) {
                for ( const buffer of [ cells, reference ] ) {
                    if ( options.capacity !== undefined ) buffer.setCapacity( 2300 );
                    buffer.setCount( 1200 );
                }
            }
            if ( step === 8 ) {
                for ( const buffer of [ cells, reference ] ) buffer.setCount( 2000 );
            }
        }
    }
    expect( packs ).toBe( 96 );
    // 区画で判定したのは平面のある詰め直し全部で、外にある区画・平面を調べない区画・平面にかかる区画がどれも多い
    expect( grid_packs ).toBe( 80 );
    expect( Math.min( kinds.outside, kinds.inside ) ).toBeGreaterThan( 3000 );
    expect( kinds.straddling ).toBeGreaterThan( 100000 );
} );


// 外れの判定はレベルの余白の最大、描くビューは選んだレベルの余白で決まり、区画は余白の最小と最大で判定するので、直前のレベルがばらばらでも区画で判定した結果が bit で同じ
test( "with per-level margins, testing the view planes per cell gives exactly what testing every instance gives", () => {
    const { glenv } = createGLEnv();
    const shape = { center: [ 0.3, -0.2, 0.1 ], radius: 1.5 };
    const costs = [ 40, 100, 70, 0 ];
    let culled_by_margin = 0, packs = 0;
    for ( const [ seed, options ] of [ [ 1, {} ], [ 2, { clusters: 6, odd: true } ], [ 3, { placements: true, all_drawn: true } ] ] ) {
        const rand = random( 700 + seed );
        const { cells, reference } = createCellPair( glenv, rand, 2000, { ...options, margins: [ 0.5, 0, 2.5, 6 ] } );
        const plain = createCellPair( glenv, random( 700 + seed ), 2000, options ).reference;
        for ( let step = 0; step < 8; ++step ) {
            const views = ( step % 3 === 1 ) ? axisViews( rand ) : randomViews( rand );
            const group_mask = [ 0b11111, 0b00001 ][step % 2];
            const camera = [ 80 * ( rand() - 0.5 ), 80 * ( rand() - 0.5 ), 40 * ( rand() - 0.5 ) ];
            const world = scaling( 1.5 );
            for ( const buffer of [ cells, reference, plain ] ) {
                const lod = { ...LOD, hysteresis: 0.2, keep_previous: step > 0, costs };
                buffer.pack( ...camera, world, views, group_mask, shape, true, 0.25, lod );
            }
            expect( selectionSnapshot( cells ) ).toEqual( selectionSnapshot( reference ) );
            expect( cells._cell_version ).toBe( cells.transform_version );
            ++packs;
            // 余白が無ければ描かないのに、余白があると描くインスタンスがある (余白が判定に効いている)
            const masks = reference.readViewMasks( 0, new Uint8Array( 2000 ) );
            const plain_masks = plain.readViewMasks( 0, new Uint8Array( 2000 ) );
            for ( let i = 0; i < 2000; ++i ) if ( masks[i] !== 0 && plain_masks[i] === 0 ) ++culled_by_margin;
        }
    }
    expect( packs ).toBe( 24 );
    expect( culled_by_margin ).toBeGreaterThan( 100 );
} );


// 場を別の場所へ書き直しても、区画の箱と伸縮の範囲は入れたインスタンスのものちょうどで、群の外にある区画のインスタンスは平面を調べない
test( "each cell bounds exactly its instances after the field is rewritten elsewhere, and instances of cells outside every view skip the instance test", () => {
    const { glenv } = createGLEnv();
    const shape = { center: [ 0.3, -0.2, 0.1 ], radius: 1.5 };
    const count = 3000;
    const { cells, reference } = createCellPair( glenv, random( 610 ), count, { placements: true } );
    // 主カメラは x ≥ 50、カスケード 1 つは x ≥ 40 の半空間
    const views = CullViews.create();
    views.count = 2;
    views.counts[0] = views.counts[1] = 1;
    views.planes.set( [ 1, 0, 0, -50 ], 0 );
    views.planes.set( [ 1, 0, 0, -40 ], views.offsets[1] * 4 );
    const calls = [ 0, 0 ];
    [ cells, reference ].forEach( ( buffer, k ) => {
        buffer._viewHit = function ( ...args ) {
            ++calls[k];
            return InstanceBuffer.prototype._viewHit.apply( this, args );
        };
    } );

    const expectExactCells = () => {
        const n = cells._cell_total;
        const expected = Array.from( { length: n }, () => [ Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity, Infinity, -Infinity ] );
        for ( let i = 0; i < count; ++i ) {
            const c = cells._cell_of[i];
            expect( c ).toBeLessThan( n );
            const e = expected[c];
            const p = [ 0, 1, 2 ].map( k => cells._centers[3 * i + k] );
            const s = cells._stretches[i];
            for ( let k = 0; k < 3; ++k ) {
                e[k] = Math.min( e[k], p[k] );
                e[3 + k] = Math.max( e[3 + k], p[k] );
            }
            e[6] = Math.min( e[6], s );
            e[7] = Math.max( e[7], s );
        }
        expect( f64Bits( cells._cell_bounds.subarray( 0, 8 * n ) ) ).toEqual( f64Bits( expected.flat() ) );
        expect( expected.filter( e => e[0] <= e[3] ).length ).toBeGreaterThan( 0.9 * n );
    };
    const packAt = cx => {
        calls.fill( 0 );
        for ( const buffer of [ cells, reference ] ) {
            buffer.pack( cx, 0, 0, IDENTITY, views, 0b11, shape, true, 0, { ...LOD, keep_previous: false } );
        }
        expect( selectionSnapshot( cells ) ).toEqual( selectionSnapshot( reference ) );
        expectExactCells();
    };

    // 場は x ∈ [-60, 60]。x ≥ 40 にかからない区画は両方のビューの外。インスタンスごとの判定はレベルを選ぶ前に全インスタンスを調べる
    // (どのビューにも入らないものはレベルを選び直さないので、部品の無いレベルに確実に入るものも調べる)
    packAt( 0 );
    expect( calls[1] ).toBe( count );
    expect( calls[0] ).toBeLessThan( 0.35 * calls[1] );
    expect( cells._cell_total ).toBeGreaterThan( 30 );

    // 場を x ∈ [-1060, -940] へ移すと、全部の区画が両方のビューの外
    const moved = new Float32Array( 8 * count );
    for ( let i = 0; i < count; ++i ) {
        const item = randomPlacement( random( 620 + i ) ).placement;
        item[0] = -1000 + 120 * ( random( 700 + i )() - 0.5 );
        moved.set( item, 8 * i );
    }
    for ( const buffer of [ cells, reference ] ) buffer.setPlacements( 0, moved );
    packAt( -1000 );
    expect( calls ).toEqual( [ 0, count ] );
} );


// 座標軸向きの平面は軸の係数が 0 (か -0) で、0 × ±Infinity は NaN なので、中心のその軸が ±Infinity のインスタンスはその平面の外にならない
test( "an instance whose centre is infinite on an axis stays inside a plane with a zero coefficient on that axis, as the instance test finds", () => {
    const { glenv } = createGLEnv();
    const shape = { center: [ 0, 0, 0 ], radius: 1.5 };
    const count = 2000;
    // 一辺 120 m の場 (z = 0) に、x > 30 で y か z が ±Infinity のもの (種類ごとに別の x) と、x が +Infinity のものを混ぜる
    const odd = [ [ 50, -Infinity, 0 ], [ 44, Infinity, 0 ], [ 56, 10, -Infinity ], [ 38, 10, Infinity ], [ Infinity, 10, 0 ] ];
    const rand = random( 640 );
    const positions = Array.from( { length: count }, ( _, i ) => ( i % 50 === 3 ) ? odd[( i / 50 | 0 ) % odd.length] : [ 120 * ( rand() - 0.5 ), 120 * ( rand() - 0.5 ), 0 ] );
    // 主カメラは x ≤ 0 (y・z の係数は 0 と -0)、カスケードは y ≤ 0
    const views = CullViews.create();
    views.count = 2;
    views.counts[0] = views.counts[1] = 1;
    views.planes.set( [ -1, 0, -0, 0 ], 0 );
    views.planes.set( [ 0, -1, 0, 0 ], views.offsets[1] * 4 );
    for ( const [ drawn, measured ] of [ [ [ 1, 1 ], false ], [ [ 1, 0 ], true ] ] ) {
        const [ cells, reference ] = [ 0, Infinity ].map( cell_min_count => {
            const buffer = new InstanceBuffer( count );
            positions.forEach( ( p, i ) => buffer.setTransform( i, translation( ...p ) ) );
            buffer.setCount( count );
            buffer.setLevels( [ 0, 0.3 ], drawn );
            buffer.beginFrame( glenv );
            buffer._cell_min_count = cell_min_count;
            return buffer;
        } );
        const histograms = [ cells, reference ].map( buffer => {
            const histogram = measured ? new LodHistogram() : null;
            histogram?.begin( 0.5 );
            buffer.pack( 0, 0, 0, IDENTITY, views, 0b11, shape, true, 0, { ...LOD, keep_previous: false, histogram, costs: [ 100, 0 ] } );
            return histogram;
        } );
        expect( selectionSnapshot( cells ) ).toEqual( selectionSnapshot( reference ) );
        if ( measured ) expect( histogramBits( histograms[0] ) ).toEqual( histogramBits( histograms[1] ) );
        // y か z が ±Infinity のものは主カメラに入る (x が +Infinity のものはどちらのビューの外)
        const inside = positions.map( ( p, i ) => i ).filter( i => i % 50 === 3 );
        const main = measured ? Array.from( cells._main ) : Array.from( cells.readViewMasks( 0, new Uint8Array( count ) ), m => m & 1 );
        expect( inside.map( i => main[i] ) ).toEqual( inside.map( i => ( positions[i][0] < Infinity ) ? 1 : 0 ) );
        // x > 2 の有限の中心は主カメラの外 (区画で判定する)
        expect( positions.filter( ( p, i ) => p[0] > 2 && i % 50 !== 3 && main[i] !== 0 ) ).toEqual( [] );
    }
} );


// --- 形の球の中心と伸縮の上限の保持 -------------------------------------------


/**
 * pack の定義どおりにインスタンス i の画面誤差 (Pixels) とレベルを求める (カメラ (cx, 0, 0)、ノードの一様な倍率 scale、余白 0、直前のレベルを優先しない)
 *
 * 式と演算の順序は {@link InstanceBuffer.pack} の JSDoc の定義 (f64) どおりで、画面誤差は読み出しと同じく float に丸める。
 */
function definedSelection( buffer, i, shape, cx, scale, errors )
{
    const f = buffer.data;
    const b = i * FLOATS;
    const c = shape.center;
    const x = f[b    ] * c[0] + f[b + 1] * c[1] + f[b +  2] * c[2] + f[b +  3];
    const y = f[b + 4] * c[0] + f[b + 5] * c[1] + f[b +  6] * c[2] + f[b +  7];
    const z = f[b + 8] * c[0] + f[b + 9] * c[1] + f[b + 10] * c[2] + f[b + 11];
    const s = maxStretch( f[b], f[b + 1], f[b + 2], f[b + 4], f[b + 5], f[b + 6], f[b + 8], f[b + 9], f[b + 10] ) * scale;
    const radius = shape.radius * s + 0;
    const w = scaling( scale );
    const dx = x - cx, dy = y - 0, dz = z - 0;
    const ex = w[0] * dx + w[4] * dy + w[8] * dz;
    const ey = w[1] * dx + w[5] * dy + w[9] * dz;
    const ez = w[2] * dx + w[6] * dy + w[10] * dz;
    const d = Math.sqrt( ex * ex + ey * ey + ez * ez ) - radius;
    const per_meter = ( d <= 0 ) ? Infinity : LOD.focal_length / Math.max( d, LOD.near );
    const unit = per_meter * s;
    let level = errors.indexOf( 0 );
    if ( unit < Infinity ) {
        errors.forEach( ( error, l ) => {
            if ( error * unit <= LOD.tolerance && error > errors[level] ) level = l;
        } );
    }
    return { error: Math.fround( per_meter === Infinity ? Infinity : radius * per_meter ), level };
}


/** computeBoundingSphere の定義どおりに、先頭 count 個のインスタンスで球 (center, radius) を移した球を包む球を求める */
function definedGroupSphere( buffer, center, radius )
{
    const f = buffer.data;
    const moved = [];
    for ( let i = 0; i < buffer.count; ++i ) {
        const b = i * FLOATS;
        moved.push( {
            x: f[b    ] * center[0] + f[b + 1] * center[1] + f[b +  2] * center[2] + f[b +  3],
            y: f[b + 4] * center[0] + f[b + 5] * center[1] + f[b +  6] * center[2] + f[b +  7],
            z: f[b + 8] * center[0] + f[b + 9] * center[1] + f[b + 10] * center[2] + f[b + 11],
            r: radius * maxStretch( f[b], f[b + 1], f[b + 2], f[b + 4], f[b + 5], f[b + 6], f[b + 8], f[b + 9], f[b + 10] ),
        } );
    }
    const lo = k => Math.min( ...moved.map( m => m[k] - m.r ) );
    const hi = k => Math.max( ...moved.map( m => m[k] + m.r ) );
    const cx = ( lo( "x" ) + hi( "x" ) ) / 2, cy = ( lo( "y" ) + hi( "y" ) ) / 2, cz = ( lo( "z" ) + hi( "z" ) ) / 2;
    let extent = 0;
    for ( const m of moved ) {
        const x = m.x - cx, y = m.y - cy, z = m.z - cz;
        extent = Math.max( extent, Math.sqrt( x * x + y * y + z * z ) + m.r );
    }
    return { center: [ cx, cy, cz ], radius: extent };
}


// 変換の一部の書き換え・count の外への書き込み・count の増減・上限の変更を挟んでも、毎回行列から求めた値と bit で一致する
test( "the kept instance centres and stretches give bit-identical screen errors, levels and group spheres through rewrites, count and capacity changes", () => {
    const { glenv } = createGLEnv();
    const rand = random( 4242 );
    const shape = { center: [ 0.3, -0.2, 0.1 ], radius: 4 };
    const errors = [ 0.8, 0, 0.4 ];
    const scale = 1.5;
    const buffer = createRandomBuffer( glenv, rand, 200 );
    buffer.setLevels( errors, [ 1, 1, 1 ] );
    const transforms = n => {
        const data = new Float32Array( 16 * n );
        for ( let k = 0; k < n; ++k ) data.set( randomTransform( rand ), 16 * k );
        return data;
    };
    const levels = new Set();
    let checks = 0;
    const expectDefined = cx => {
        buffer.pack( cx, 0, 0, scaling( scale ), NO_VIEWS, 1, shape, true, 0, { ...LOD, keep_previous: false } );
        const count = buffer.count;
        const expected = Array.from( { length: count }, ( _, i ) => definedSelection( buffer, i, shape, cx, scale, errors ) );
        expect( Array.from( buffer.readScreenErrors( 0, new Float32Array( count ) ) ) ).toEqual( expected.map( e => e.error ) );
        expect( readLevels( buffer ) ).toEqual( expected.map( e => e.level ) );
        expected.forEach( e => levels.add( e.level ) );

        const sphere = { center: [ 0, 0, 0 ], radius: 0 };
        expect( buffer.computeBoundingSphere( shape.center, shape.radius, sphere ) ).toBe( true );
        expect( sphere ).toEqual( definedGroupSphere( buffer, shape.center, shape.radius ) );
        ++checks;
    };

    expectDefined( 0 );
    buffer.setTransforms( 37, transforms( 50 ) );
    expectDefined( 7 );
    buffer.setTransform( 5, randomTransform( rand ) );
    buffer.setTransform( 190, randomTransform( rand ) );
    expectDefined( 14 );

    // count の外 (120〜139) へも書いてから count を戻す
    buffer.setCount( 120 );
    buffer.setTransforms( 100, transforms( 40 ) );
    expectDefined( 21 );
    buffer.setCount( 200 );
    expectDefined( 28 );

    // 上限を増やし、増えた分の一部に書く (残りは単位行列)
    buffer.setCapacity( 260 );
    buffer.setCount( 260 );
    buffer.setTransforms( 230, transforms( 20 ) );
    expectDefined( 35 );
    buffer.setCapacity( 150 );
    expectDefined( 42 );

    expect( checks ).toBe( 7 );
    expect( [ ...levels ].sort() ).toEqual( [ 0, 1, 2 ] );
} );


// レベル 1 (δ = 0.1) は面まで D ≥ 10 m で選ばれる。8 個を面まで 20 m に置き、一部だけ面まで 5 m へ書き換える
test( "rewriting a range of transforms re-evaluates exactly the rewritten instances", () => {
    const { glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, new Array( 8 ).fill( 20.5 ) );
    buffer.setLevels( [ 0, 0.1 ], [ 1, 1 ] );
    packAt( buffer, 0 );
    expect( readLevels( buffer ) ).toEqual( [ 1, 1, 1, 1, 1, 1, 1, 1 ] );

    buffer.setTransforms( 2, new Float32Array( [ ...translation( 5.5 ), ...translation( 5.5 ), ...translation( 5.5 ) ] ) );
    packAt( buffer, 0 );
    expect( readLevels( buffer ) ).toEqual( [ 1, 1, 0, 0, 0, 1, 1, 1 ] );
    buffer.setTransform( 6, translation( 5.5 ) );
    packAt( buffer, 0 );
    expect( readLevels( buffer ) ).toEqual( [ 1, 1, 0, 0, 0, 1, 0, 1 ] );
    expect( Array.from( buffer.readScreenErrors( 0, new Float32Array( 8 ) ) ) ).toEqual(
        [ 20, 20, 5, 5, 5, 20, 5, 20 ].map( d => Math.fround( 0.5 * 100 / d ) ) );

    // 保持した値を壊しておくと、書き換えた 3・4 番だけが求め直されて有限の画面誤差になる
    buffer._centers.fill( NaN );
    buffer.setTransforms( 3, new Float32Array( [ ...translation( 20.5 ), ...translation( 20.5 ) ] ) );
    packAt( buffer, 0 );
    expect( Array.from( buffer.readScreenErrors( 0, new Float32Array( 8 ) ) ).map( e => Number.isNaN( e ) ) ).toEqual(
        [ true, true, true, false, false, true, true, true ] );
    expect( readLevels( buffer ).slice( 3, 5 ) ).toEqual( [ 1, 1 ] );
} );


// 8 個を面まで 20 m に置く。形の球の中心を x 方向へ −15 m ずらすと面まで 5 m、半径を 15 m にすると面まで 5.5 m で、どちらもレベル 0
test( "moving the shape sphere centre re-evaluates every instance, and so does changing its radius", () => {
    const { glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, [ 20.5, 20.5, 20.5, 20.5, 20.5, 20.5, 20.5, 20.5 ] );
    buffer.setLevels( [ 0, 0.1 ], [ 1, 1 ] );
    const moved = { center: [ -15, 0, 0 ], radius: 0.5 };
    const errorsOf = () => Array.from( buffer.readScreenErrors( 0, new Float32Array( 8 ) ) );

    packAt( buffer, 0 );
    expect( readLevels( buffer ) ).toEqual( new Array( 8 ).fill( 1 ) );
    packAt( buffer, 0, 0, 0, 1, {}, moved );
    expect( readLevels( buffer ) ).toEqual( new Array( 8 ).fill( 0 ) );
    expect( errorsOf() ).toEqual( new Array( 8 ).fill( Math.fround( 0.5 * 100 / 5 ) ) );
    const sphere = { center: [ 0, 0, 0 ], radius: 0 };
    buffer.computeBoundingSphere( moved.center, moved.radius, sphere );
    expect( sphere ).toEqual( { center: [ 5.5, 0, 0 ], radius: 0.5 } );

    packAt( buffer, 0 );
    expect( readLevels( buffer ) ).toEqual( new Array( 8 ).fill( 1 ) );
    packAt( buffer, 0, 0, 0, 1, {}, { center: [ 0, 0, 0 ], radius: 15 } );
    expect( readLevels( buffer ) ).toEqual( new Array( 8 ).fill( 0 ) );
    expect( errorsOf() ).toEqual( new Array( 8 ).fill( Math.fround( 15 * 100 / 5.5 ) ) );
} );


// --- 部品の無い最も粗いレベルに確実に入るインスタンスの近道 -----------------------------


// pack は画面誤差を求めなかったインスタンスの _errors に、読み出しで求める印 -Infinity を書く。近道で捨てたものと、
// どのビューにも入らずレベルを選び直さなかったものがそうなる (部品の無いレベルを持たないバッファでは後者だけ)
const LAZY = -Infinity;


function packMarked( buffer, cx, scale, views, lod, shape, cull = true, group_mask = 0b11111 )
{
    buffer.pack( cx, 0, 0, scaling( scale ), views, group_mask, shape, cull, 0, { ...LOD, ...lod } );
    return lazyMarks( buffer );
}


/** 直前の pack で画面誤差を求めなかったインスタンス */
function lazyMarks( buffer )
{
    return Array.from( buffer._errors, ( e, i ) => i < buffer.count && e === LAZY );
}


/** 近道を使うバッファで近道で捨てたもの (近道を使わないバッファで画面誤差を求めたもの) */
function shortcutMarks( early, full )
{
    const culled = lazyMarks( full );
    return lazyMarks( early ).map( ( lazy, i ) => lazy && !culled[i] );
}


/** 同じ乱数の変換を置いた、最も粗いレベルが部品を持たないバッファ (近道を使う) と持つバッファ (使わない) */
function createDropPair( glenv, seed, count, errors )
{
    const drawn = errors.map( ( _, l ) => l === errors.indexOf( Math.max( ...errors ) ) ? 0 : 1 );
    const pair = [ drawn, errors.map( () => 1 ) ].map( flags => {
        const buffer = createRandomBuffer( glenv, random( seed ), count );
        buffer.setLevels( errors, flags );
        return buffer;
    } );
    return { early: pair[0], full: pair[1], drop: drawn.indexOf( 0 ) };
}


/**
 * 近道を使うバッファの読み出しが、使わないバッファの読み出しと一致すること (捨てるレベルのマスクは 0) と、詰めた部品のあるレベルが同じこと。
 * 使わないバッファでレベルを選んで捨てるレベルを選んだ数を返す (どのビューにも入らずレベルを選び直さなかったものは数えない)
 */
function expectSameSelection( early, full, drop )
{
    const count = early.count;
    const levels = Array.from( full.readLevels( 0, new Int8Array( count ) ) );
    const selected = Array.from( full._selected.subarray( 0, count ) );
    expect( Array.from( early.readLevels( 0, new Int8Array( count ) ) ) ).toEqual( levels.map( ( l, i ) => selected[i] === drop ? drop : l ) );
    expect( Array.from( early.readScreenErrors( 0, new Float32Array( count ) ) ) ).toEqual( Array.from( full.readScreenErrors( 0, new Float32Array( count ) ) ) );
    const masks = Array.from( full.readViewMasks( 0, new Uint8Array( count ) ) );
    expect( Array.from( early.readViewMasks( 0, new Uint8Array( count ) ) ) ).toEqual( masks.map( ( m, i ) => selected[i] === drop ? 0 : m ) );
    for ( let l = 0; l < full.num_levels; ++l ) {
        if ( l === drop ) {
            expect( [ early.bucketCount( l ), early.bucketShadowCount( l ) ] ).toEqual( [ 0, 0 ] );
            continue;
        }
        expect( [ early.bucketCount( l ), early.bucketShadowCount( l ), early.bucketViewMask( l ) ] ).toEqual(
            [ full.bucketCount( l ), full.bucketShadowCount( l ), full.bucketViewMask( l ) ] );
        const range = b => Array.from( new Uint32Array( b._packed_u32.buffer, b._bucket_offsets[l] * STRIDE, b.bucketShadowCount( l ) * FLOATS ) );
        expect( range( early ) ).toEqual( range( full ) );
    }
    const culled = lazyMarks( full );
    return selected.filter( ( l, i ) => l === drop && !culled[i] ).length;
}


// 乱数の場で、捨てる割合が 3〜9 割になるカメラ位置ごとに、近道の有無で読み出しと詰めたレコードが bit で一致する。
// 平面で判定しない詰め直し (カリング無し・余白 0 の頂点フック) と非表示のインスタンスも同じ
test( "skipping the instances certain to take the empty coarsest level reads back and packs exactly what the full evaluation gives", () => {
    const { glenv } = createGLEnv();
    const shape = { center: [ 0.3, -0.2, 0.1 ], radius: 4 };
    const errors = [ 0.15, 0, 0.4 ];
    const count = 400;
    const fractions = [];
    for ( const [ seed, cull ] of [ [ 3, true ], [ 4, true ], [ 5, false ] ] ) {
        const { early, full, drop } = createDropPair( glenv, seed, count, errors );
        for ( const buffer of [ early, full ] ) {
            for ( let i = 0; i < count; i += 7 ) buffer.setVisible( i, false );
        }
        const views = randomViews( random( seed + 100 ) );
        for ( const [ cx, hysteresis ] of [ [ 0, 0 ], [ 40, 0.2 ], [ -70, 0.2 ], [ 10, 0.2 ], [ 75, 0.2 ] ] ) {
            const lod = { hysteresis, keep_previous: hysteresis > 0 };
            packMarked( early, cx, 1.5, views, lod, shape, cull );
            full.pack( cx, 0, 0, scaling( 1.5 ), views, 0b11111, shape, cull, 0, { ...LOD, ...lod } );
            const dropped = expectSameSelection( early, full, drop );
            const n = shortcutMarks( early, full ).filter( Boolean ).length;
            fractions.push( dropped / count );
            // 境目のごく近くのものだけが平方根を取る経路を通る
            expect( n ).toBeGreaterThan( 0.95 * dropped );
            expect( n ).toBeLessThanOrEqual( dropped );
        }
    }
    expect( Math.min( ...fractions ) ).toBeGreaterThanOrEqual( 0.3 );
    expect( Math.max( ...fractions ) ).toBeLessThanOrEqual( 0.9 );
} );


// レベル 1 (δ = 0.1) は面まで D ≥ 10 m、捨てるレベル 2 (δ = 1) は D ≥ 100 m で選ばれる。h = 0.4 で帯は τ · 1.2 と τ / 1.2:
// 直前がレベル 2 なら D ≥ 100 / 1.2 m、直前が無ければ D ≥ 100 m、直前がレベル 1 なら D ≥ 120 m でレベル 2 に入る
test( "the shortcut uses the hysteresis band of each instance's previous level and agrees with the full evaluation at the band edges", () => {
    const { glenv } = createGLEnv();
    // 面までの距離が 70.1 m から 0.25 m おき (帯の端 83.33・100・120 m を挟む)
    const xs = Array.from( { length: 260 }, ( _, k ) => 70.6 + 0.25 * k );
    const make = drawn => {
        const buffer = createLinedBuffer( glenv, xs );
        buffer.setLevels( [ 0, 0.1, 1 ], drawn );
        return buffer;
    };
    const early = make( [ 1, 1, 0 ] );
    const full = make( [ 1, 1, 1 ] );
    const h = 0.4, k = 1 + h / 2;
    let previous = xs.map( () => 255 );
    const kinds = new Set();

    for ( const [ cx, keep_previous ] of [ [ 0, false ], [ 10, true ], [ -30, true ], [ 20, true ], [ -12, true ], [ 3, false ] ] ) {
        const lod = { hysteresis: h, keep_previous };
        const skipped = packMarked( early, cx, 1, NO_VIEWS, lod, HALF_METER );
        full.pack( cx, 0, 0, IDENTITY, NO_VIEWS, 0b11111, HALF_METER, true, 0, { ...LOD, ...lod } );
        expectSameSelection( early, full, 2 );

        const expected = xs.map( ( x, i ) => {
            const D = x - cx - 0.5;
            const p = keep_previous ? previous[i] : 255;
            kinds.add( p + ( D >= 100 / k && D < 120 ? " in band" : "" ) );
            return D >= ( p === 2 ? 100 / k : p === 255 ? 100 : 100 * k );
        } );
        expect( skipped ).toEqual( expected );
        previous = Array.from( full._selected.subarray( 0, xs.length ) );
    }
    // 直前が無い・レベル 1・レベル 2 のどれもが帯の中を通る
    expect( [ ...kinds ].filter( kind => kind.endsWith( "in band" ) ).sort() ).toEqual( [ "1 in band", "2 in band", "255 in band" ] );
} );


/** 表の τ' によらない三角形数と桶の増減の bit 列 */
function histogramBits( histogram )
{
    return Array.from( new Uint32Array( Float64Array.from( [ histogram._base, ...histogram._deltas ] ).buffer ) );
}


/** 主カメラに入るインスタンスごとに、直前の選択の δ = 1 の画面誤差と優先したレベルで LodHistogram.addLevels を呼んだ表 */
function referenceHistogram( buffer, tau, costs, h )
{
    const histogram = new LodHistogram();
    histogram.begin( tau );
    for ( let i = 0; i < buffer.count; ++i ) {
        if ( buffer._main[i] !== 0 ) {
            histogram.addLevels( buffer._units[i], buffer._level_errors, buffer._level_order, costs, buffer._basis[i], h );
        }
    }
    return histogram;
}


// 予算の表は、部品の無いレベルを選ぶインスタンスも主カメラに入れば数える (許容値を下げると部品のあるレベルになる)。
// 基準の許容値 τ は選ぶ許容値 τ' 以下で、τ から τ' までの切り替えも数える。τ が小さいと近いものは +Infinity の手前の桶に入る。
// 平面で判定しない詰め直し・主カメラの無い群のマスク・非表示のインスタンスも同じ
test( "the shortcut is taken while the triangle-budget histogram is measured, and the histogram is bit-identical to adding every main view instance with addLevels", () => {
    const { glenv } = createGLEnv();
    const shape = { center: [ 0.3, -0.2, 0.1 ], radius: 4 };
    const errors = [ 0.15, 0, 0.4 ];
    const costs = [ 40, 100, 0 ];
    let overflow = 0;
    const cases = [
        [ 9, 1, 1, 0.2, true, 0b11111, false ], [ 10, 1, 2, 0.2, true, 0b11111, false ], [ 11, 0.01, 1.5, 0.1, true, 0b11111, false ],
        [ 12, 1e-5, 0.7, 0, true, 0b11111, false ], [ 13, 1, 1, 0.2, false, 0b11111, false ], [ 14, 1, 1, 0.2, true, 0b11110, false ],
        [ 15, 0.01, 1.5, 0.2, true, 0b11111, true ],
    ];
    for ( const [ seed, base, tolerance, h, cull, group_mask, hidden ] of cases ) {
        const { early, full, drop } = createDropPair( glenv, seed, 300, errors );
        if ( hidden ) {
            for ( const buffer of [ early, full ] ) {
                for ( let i = 0; i < 300; i += 3 ) buffer.setVisible( i, false );
            }
        }
        const views = randomViews( random( seed + 100 ) );
        for ( const [ cx, keep_previous, reselect ] of [ [ 0, false, false ], [ 15, true, false ], [ -25, true, true ] ] ) {
            const histograms = [ early, full ].map( buffer => {
                const histogram = new LodHistogram();
                histogram.begin( base );
                const lod = { tolerance, hysteresis: h, keep_previous, reselect, histogram, costs };
                return { histogram, lazy: packMarked( buffer, cx, 1.5, views, lod, shape, cull, group_mask ) };
            } );
            expectSameSelection( early, full, drop );
            // 近道を使わないバッファで画面誤差を求めなかったのは、どちらのバッファでもレベルを選び直さなかったもの
            expect( histograms[1].lazy.filter( ( lazy, i ) => lazy && !histograms[0].lazy[i] ) ).toEqual( [] );
            expect( shortcutMarks( early, full ).filter( Boolean ).length ).toBeGreaterThan( 0 );

            // 近道は主カメラに入るかと δ = 1 の画面誤差を、評価し尽くす経路と同じ値で残す
            const count = early.count;
            const main = Array.from( full._main.subarray( 0, count ) );
            expect( Array.from( early._main.subarray( 0, count ) ) ).toEqual( main );
            const unitsOf = buffer => Array.from( buffer._units.subarray( 0, count ), ( u, i ) => main[i] !== 0 ? u : 0 );
            expect( unitsOf( early ) ).toEqual( unitsOf( full ) );
            expect( Array.from( early._basis.subarray( 0, count ) ) ).toEqual( Array.from( full._basis.subarray( 0, count ) ) );

            const reference = referenceHistogram( full, base, costs, h );
            expect( histogramBits( histograms[0].histogram ) ).toEqual( histogramBits( reference ) );
            expect( histogramBits( histograms[1].histogram ) ).toEqual( histogramBits( reference ) );
            if ( reference._deltas[LodHistogram.BUCKETS] !== 0 ) ++overflow;
            const totals = Array.from( { length: LodHistogram.BUCKETS + 2 }, ( _, i ) => reference.trianglesAt( i - 1 ) );
            // 主カメラの無い群のマスクでは何も数えない
            const counted = main.filter( m => m !== 0 ).length;
            expect( counted > 0 ).toBe( ( group_mask & 1 ) !== 0 );
            if ( counted > 0 ) expect( totals[0] ).toBeGreaterThan( totals[LodHistogram.BUCKETS + 1] );
            if ( !cull ) expect( counted ).toBe( hidden ? 200 : 300 );
            for ( const budget of [ ...totals.map( t => t + 1 ), totals[LodHistogram.BUCKETS + 1] - 1 ] ) {
                for ( const previous of [ NaN, 3 ] ) {
                    expect( histograms[0].histogram.solve( budget, previous ) ).toBe( reference.solve( budget, previous ) );
                }
            }
        }
    }
    expect( overflow ).toBeGreaterThan( 0 );
} );


// 予算で上げた許容値で、直前に優先したレベルを優先して選び直す (表を求めない収集も近道を使う)
test( "the re-selection with the raised tolerance after a measured pack agrees with the full evaluation", () => {
    const { glenv } = createGLEnv();
    const shape = { center: [ 0.3, -0.2, 0.1 ], radius: 4 };
    const errors = [ 0.15, 0, 0.4 ];
    const costs = [ 40, 100, 0 ];
    const { early, full, drop } = createDropPair( glenv, 9, 300, errors );
    const views = randomViews( random( 109 ) );
    for ( const buffer of [ early, full ] ) {
        const histogram = new LodHistogram();
        histogram.begin( 1 );
        buffer.pack( 0, 0, 0, scaling( 1.5 ), views, 0b11111, shape, true, 0, { ...LOD, hysteresis: 0.2, histogram, costs } );
    }
    const dropped = expectSameSelection( early, full, drop );
    expect( dropped ).toBeGreaterThan( 0 );

    const lod = { tolerance: 2, hysteresis: 0.2, reselect: true, costs };
    packMarked( early, 0, 1.5, views, lod, shape );
    full.pack( 0, 0, 0, scaling( 1.5 ), views, 0b11111, shape, true, 0, { ...LOD, ...lod } );
    expect( expectSameSelection( early, full, drop ) ).toBeGreaterThan( dropped );
    expect( shortcutMarks( early, full ).filter( Boolean ).length ).toBeGreaterThan( 0 );
} );


// レベル 0 は最も細かいレベル、レベル 1 は δ = 0.1、レベル 2 は δ = 0.2。ヒステリシス 0.5 (帯は τ × 1.25)。面までの距離 10 m で δ = 1 の画面誤差は 10 px。
// 予算を求めた収集の pack を skip しても、その収集で優先したレベル (直前の選択) を、続く選び直しで優先する
test( "a re-selection after a skipped measured pack prefers the selection the skipped pack would have preferred", () => {
    const { glenv } = createGLEnv();
    const costs = [ 100, 40, 10 ];
    const measured = tolerance => {
        const histogram = new LodHistogram();
        histogram.begin( 1 );
        return { tolerance, hysteresis: 0.5, histogram, costs };
    };

    // 動いた後の静止したフレーム: 面まで 4 m でレベル 0、10 m でレベル 0 を優先してレベル 1 (許容値 2 px)。
    // 許容値 1 px の選び直しは、レベル 1 を優先すると帯の中 (10 ≤ 12.5) でレベル 1、レベル 0 を優先するとレベル 0
    const moved = [ false, true ].map( repacked => {
        const buffer = createLinedBuffer( glenv, [ 10.5 ] );
        buffer.setLevels( [ 0, 0.1, 0.2 ], [ 1, 1, 1 ] );
        packAt( buffer, 6, 0, 0, 1, { ...measured( 2 ), keep_previous: false } );
        expect( packAt( buffer, 0, 0, 0, 1, measured( 2 ) ) ).toBe( true );
        expect( readLevels( buffer ) ).toEqual( [ 1 ] );
        if ( repacked ) buffer.setTransform( 0, translation( 10.5 ) );
        const lod = measured( 2 );
        expect( packAt( buffer, 0, 0, 0, 1, lod ) ).toBe( repacked );
        packAt( buffer, 0, 0, 0, 1, { tolerance: 1, hysteresis: 0.5, reselect: true, costs } );
        return { levels: readLevels( buffer ), histogram: histogramBits( lod.histogram ) };
    } );
    expect( moved[0].levels ).toEqual( [ 1 ] );
    expect( moved[0] ).toEqual( moved[1] );

    // 選び直しの次のフレーム: 許容値 1 px でレベル 1、許容値 2 px の選び直しでレベル 2。
    // 許容値 1.8 px の選び直しは、レベル 2 を優先すると帯の中 (20 ≤ 22.5) でレベル 2、優先するレベルが無いとレベル 1
    const buffer = createLinedBuffer( glenv, [ 10.5 ] );
    buffer.setLevels( [ 0, 0.1, 0.2 ], [ 1, 1, 1 ] );
    packAt( buffer, 0, 0, 0, 1, { tolerance: 1, hysteresis: 0.5, keep_previous: false } );
    expect( readLevels( buffer ) ).toEqual( [ 1 ] );
    packAt( buffer, 0, 0, 0, 1, { tolerance: 2, hysteresis: 0.5, reselect: true } );
    expect( readLevels( buffer ) ).toEqual( [ 2 ] );
    expect( packAt( buffer, 0, 0, 0, 1, { tolerance: 2, hysteresis: 0.5 } ) ).toBe( false );
    packAt( buffer, 0, 0, 0, 1, { tolerance: 1.8, hysteresis: 0.5, reselect: true } );
    expect( readLevels( buffer ) ).toEqual( [ 2 ] );

    // skip を繰り返す: 静止したフレームの後の選び直し (許容値 0.5 px) でレベル 0、その次のフレームも静止。
    // 許容値 1 px の選び直しは、レベル 0 を優先するとレベル 0、レベル 1 を優先すると帯の中 (10 ≤ 12.5) でレベル 1
    const again = createLinedBuffer( glenv, [ 10.5 ] );
    again.setLevels( [ 0, 0.1, 0.2 ], [ 1, 1, 1 ] );
    packAt( again, 0, 0, 0, 1, { tolerance: 1, hysteresis: 0.5, keep_previous: false } );
    expect( packAt( again, 0, 0, 0, 1, { tolerance: 1, hysteresis: 0.5 } ) ).toBe( false );
    packAt( again, 0, 0, 0, 1, { tolerance: 0.5, hysteresis: 0.5, reselect: true } );
    expect( readLevels( again ) ).toEqual( [ 0 ] );
    expect( packAt( again, 0, 0, 0, 1, { tolerance: 0.5, hysteresis: 0.5 } ) ).toBe( false );
    packAt( again, 0, 0, 0, 1, { tolerance: 1, hysteresis: 0.5, reselect: true } );
    expect( readLevels( again ) ).toEqual( [ 0 ] );

    // skip した選び直しは優先するレベルを変えない: 優先するレベルが無いまま、許容値 1.8 px の選び直しでレベル 1
    const twice = createLinedBuffer( glenv, [ 10.5 ] );
    twice.setLevels( [ 0, 0.1, 0.2 ], [ 1, 1, 1 ] );
    packAt( twice, 0, 0, 0, 1, { tolerance: 1, hysteresis: 0.5, keep_previous: false } );
    packAt( twice, 0, 0, 0, 1, { tolerance: 2, hysteresis: 0.5, reselect: true } );
    expect( packAt( twice, 0, 0, 0, 1, { tolerance: 2, hysteresis: 0.5, reselect: true } ) ).toBe( false );
    packAt( twice, 0, 0, 0, 1, { tolerance: 1.8, hysteresis: 0.5, reselect: true } );
    expect( readLevels( twice ) ).toEqual( [ 1 ] );
} );


// 表を求めない収集の後に、同じ入力で表を求める収集が来ても選び直して数える (選び直さないと主カメラに入るものを数えない)
test( "a measured pack after an unmeasured pack with the same inputs counts every main view instance", () => {
    const { glenv } = createGLEnv();
    const shape = { center: [ 0.3, -0.2, 0.1 ], radius: 4 };
    const errors = [ 0.15, 0, 0.4 ];
    const costs = [ 40, 100, 0 ];
    const views = randomViews( random( 116 ) );
    const histograms = [ false, true ].map( unmeasured_first => {
        const { full } = createDropPair( glenv, 16, 300, errors );
        if ( unmeasured_first ) {
            full.pack( 0, 0, 0, scaling( 1.5 ), views, 0b11111, shape, true, 0, { ...LOD, costs } );
        }
        const histogram = new LodHistogram();
        histogram.begin( 1 );
        full.pack( 0, 0, 0, scaling( 1.5 ), views, 0b11111, shape, true, 0, { ...LOD, histogram, costs } );
        return histogram;
    } );
    expect( histograms[0].trianglesAt( -1 ) ).toBeGreaterThan( 0 );
    expect( histogramBits( histograms[1] ) ).toEqual( histogramBits( histograms[0] ) );
} );


// 読み出しで求める画面誤差は、詰めたときの中心で求める。中心を求め直す・捨てる前に、その値を残しておく
test( "the screen errors of skipped instances read back the packed values through transform rewrites, group spheres and capacity changes", () => {
    const { glenv } = createGLEnv();
    const shape = { center: [ 0.3, -0.2, 0.1 ], radius: 4 };
    const lod = { hysteresis: 0.2 };
    const sphere = { center: [ 0, 0, 0 ], radius: 0 };
    const disturbances = {
        // 選び直さない群の球 (LodNode の見積もり) が中心を求め直す
        "group sphere": buffer => buffer.computeBoundingSphere( shape.center, shape.radius, sphere ),
        "capacity": buffer => buffer.setCapacity( 260 ),
    };
    for ( const disturb of Object.values( disturbances ) ) {
        const { early, full, drop } = createDropPair( glenv, 21, 200, [ 0.15, 0, 0.4 ] );
        const skipped = packMarked( early, 0, 1.5, NO_VIEWS, lod, shape );
        full.pack( 0, 0, 0, scaling( 1.5 ), NO_VIEWS, 0b11111, shape, true, 0, { ...LOD, ...lod } );
        expectSameSelection( early, full, drop );
        const packed = Array.from( full.readScreenErrors( 0, new Float32Array( 200 ) ) );
        const target = skipped.indexOf( true );
        expect( target ).toBeGreaterThanOrEqual( 0 );
        const readBack = () => Array.from( early.readScreenErrors( 0, new Float32Array( 200 ) ) );

        early.setTransform( target, translation( 500 ) );
        disturb( early );
        expect( readBack() ).toEqual( packed );

        // 選び直すと新しい変換の値になる
        early.computeBoundingSphere( shape.center, shape.radius, sphere, true );
        early.pack( 0, 0, 0, scaling( 1.5 ), NO_VIEWS, 0b11111, shape, true, 0, { ...LOD, ...lod } );
        expect( readBack()[target] ).toBe( Math.fround( 6 * 100 / ( Math.hypot( 500.3, -0.2, 0.1 ) * 1.5 - 6 ) ) );
    }
} );


// --- どのビューにも入らないインスタンス ------------------------------------------


/** ビュー 0 (主カメラ) が平面 y >= main_y、ビュー 1 (カスケード) が平面 y >= cascade_y の組 */
function halfSpaces( main_y, cascade_y )
{
    const views = CullViews.create();
    views.count = 2;
    views.counts[0] = views.counts[1] = 1;
    views.planes.set( [ 0, 1, 0, -main_y ], 0 );
    views.planes.set( [ 0, 1, 0, -cascade_y ], views.offsets[1] * 4 );
    return views;
}


/**
 * x ∈ [10, 410) に 300 個を置いたバッファ。y は番号の 3 の剰余で 5 (主カメラ)・-5 (カスケードだけ)・-20 (どちらの外) で、
 * 偶数番は配置、奇数番は行列で書き、11 個おきに非表示。レベルは δ = 0, 0.5, 2 (面まで D ≥ 50 m で 1、D ≥ 200 m で 2)
 */
function createViewField( glenv, drawn, cell_min_count )
{
    const count = 300;
    const buffer = new InstanceBuffer( count );
    for ( let i = 0; i < count; ++i ) {
        const x = 10 + 400 * ( ( i * 37 ) % count ) / count, y = [ 5, -5, -20 ][i % 3];
        if ( i % 2 === 0 ) buffer.setPlacement( i, [ x, y, 0, 0, 0, 0, 1, 1 ] );
        else buffer.setTransform( i, translation( x, y ) );
        if ( i % 11 === 0 ) buffer.setVisible( i, false );
    }
    buffer.setCount( count );
    buffer.setLevels( [ 0, 0.5, 2 ], drawn );
    buffer.beginFrame( glenv );
    buffer._cell_min_count = cell_min_count;
    return buffer;
}


// 全部が入るビューで選んだ後、カメラを動かして y = -20 の列をどのビューにも入らなくする。その列はレベルを選び直さず (平方根も取らない)、
// ほかの列は、その列を非表示にしたバッファと同じに選び・詰め・数える。画面誤差の読み出しは全部を選んだときと同じ値
test( "instances outside every view keep their previous level without being evaluated, while the main view and shadow-only ones are re-selected", () => {
    const { glenv } = createGLEnv();
    const lod = { ...LOD, hysteresis: 0.2 };
    const costs = [ 300, 80, 12 ];
    const sqrt = jest.spyOn( Math, "sqrt" );
    let changed_shadow = 0, kept_empty = 0;
    for ( const [ drawn, cell_min_count ] of [ [ [ 1, 1, 1 ], 0 ], [ [ 1, 1, 1 ], Infinity ], [ [ 1, 0, 1 ], 0 ] ] ) {
        // field: 調べるバッファ、hidden: どのビューにも入らない列を非表示にしたもの、all: 全部が入るビューで選び直すもの、skipped: カメラを動かした収集を飛ばしたもの
        const [ field, hidden, all, skipped ] = [ 0, 1, 2, 3 ].map( () => createViewField( glenv, drawn, cell_min_count ) );
        const count = field.count;
        const outside = Array.from( { length: count }, ( _, i ) => i % 3 === 2 && field.isVisible( i ) );
        for ( const buffer of [ field, hidden, all, skipped ] ) buffer.pack( 0, 0, 0, IDENTITY, halfSpaces( -1000, -1000 ), 0b11, HALF_METER, true, 0, lod );
        const first = Array.from( field._selected.subarray( 0, count ) );
        outside.forEach( ( out, i ) => { if ( out ) hidden.setVisible( i, false ); } );

        const histograms = [];
        const calls = [ field, hidden ].map( buffer => {
            const histogram = new LodHistogram();
            histogram.begin( 1 );
            histograms.push( histogram );
            sqrt.mockClear();
            buffer.pack( 300, 0, 0, IDENTITY, halfSpaces( 0, -10 ), 0b11, HALF_METER, true, 0, { ...lod, histogram, costs } );
            return sqrt.mock.calls.length;
        } );
        all.pack( 300, 0, 0, IDENTITY, halfSpaces( -1000, -1000 ), 0b11, HALF_METER, true, 0, lod );

        // どのビューにも入らない列: レベルは前のまま、読み出しはそのレベルが部品の無いレベルならその番号、マスク 0、画面誤差は選び直したときと同じ
        const levels = Array.from( field.readLevels( 0, new Int8Array( count ) ) );
        const masks = Array.from( field.readViewMasks( 0, new Uint8Array( count ) ) );
        const errors = Array.from( new Uint32Array( field.readScreenErrors( 0, new Float32Array( count ) ).buffer ) );
        const all_errors = Array.from( new Uint32Array( all.readScreenErrors( 0, new Float32Array( count ) ).buffer ) );
        const out = outside.map( ( o, i ) => o ? i : -1 ).filter( i => i >= 0 );
        expect( out.map( i => field._selected[i] ) ).toEqual( out.map( i => first[i] ) );
        expect( out.map( i => levels[i] ) ).toEqual( out.map( i => drawn[first[i]] === 0 ? first[i] : -1 ) );
        expect( out.map( i => masks[i] ) ).toEqual( out.map( () => 0 ) );
        expect( out.map( i => field._main[i] ) ).toEqual( out.map( () => 0 ) );
        expect( out.map( i => errors[i] ) ).toEqual( out.map( i => all_errors[i] ) );
        // 選び直していればレベルが変わるものがある
        expect( out.filter( i => all._selected[i] !== first[i] ).length ).toBeGreaterThan( 20 );
        kept_empty += out.filter( i => levels[i] === 1 ).length;

        // ほかの列は、どのビューにも入らない列を非表示にしたバッファと同じに選び、詰め、三角形数の表に数える
        const rest = Array.from( { length: count }, ( _, i ) => i ).filter( i => !outside[i] );
        const pick = ( buffer, values ) => rest.map( i => values[i] );
        expect( pick( field, levels ) ).toEqual( pick( hidden, Array.from( hidden.readLevels( 0, new Int8Array( count ) ) ) ) );
        expect( pick( field, masks ) ).toEqual( pick( hidden, Array.from( hidden.readViewMasks( 0, new Uint8Array( count ) ) ) ) );
        expect( pick( field, errors ) ).toEqual( pick( hidden, Array.from( new Uint32Array( hidden.readScreenErrors( 0, new Float32Array( count ) ).buffer ) ) ) );
        const packed = buffer => {
            const snapshot = selectionSnapshot( buffer );
            return { buckets: snapshot.buckets, master: snapshot.master, packed: snapshot.packed };
        };
        expect( packed( field ) ).toEqual( packed( hidden ) );
        expect( histogramBits( histograms[0] ) ).toEqual( histogramBits( histograms[1] ) );
        // レベルを選んだ数だけ平方根を取る
        expect( calls[0] ).toBe( calls[1] );
        changed_shadow += rest.filter( i => i % 3 === 1 && field.isVisible( i ) && field._selected[i] !== first[i] ).length;

        // 選び直さない群の球が中心を求め直しても、どのビューにも入らない列の画面誤差は詰めたときの値を読み出す
        field.setTransform( out[0], translation( 5000, -20 ) );
        field.computeBoundingSphere( HALF_METER.center, HALF_METER.radius, { center: [ 0, 0, 0 ], radius: 0 } );
        expect( Array.from( new Uint32Array( field.readScreenErrors( 0, new Float32Array( count ) ).buffer ) ) ).toEqual( errors );
        field.setTransform( out[0], translation( 10 + 400 * ( ( out[0] * 37 ) % count ) / count, -20 ) );

        // ビューに戻ると、前のレベルを優先して選ぶ (カメラを動かした収集を飛ばしたバッファと同じ)
        for ( const buffer of [ field, skipped ] ) buffer.pack( 300, 0, 0, IDENTITY, halfSpaces( -1000, -1000 ), 0b11, HALF_METER, true, 0, lod );
        expect( out.map( i => field._selected[i] ) ).toEqual( out.map( i => skipped._selected[i] ) );

        // 直前のレベルを優先しない収集では、どのビューにも入らないものは選んでいないことになる
        field.pack( 0, 0, 0, IDENTITY, halfSpaces( 0, -10 ), 0b11, HALF_METER, true, 0, { ...lod, keep_previous: false } );
        expect( out.map( i => [ field._selected[i], field.levelOf( i ) ] ) ).toEqual( out.map( () => [ 255, -1 ] ) );
    }
    sqrt.mockRestore();
    // カスケードだけに入る列も選び直し、部品の無いレベルのまま残る読み出しがある
    expect( changed_shadow ).toBeGreaterThan( 20 );
    expect( kept_empty ).toBeGreaterThan( 5 );
} );


// --- 配置 (位置・四元数・一様スケール) ------------------------------------------


/** 乱数の配置 [x, y, z, qx, qy, qz, qw, s] と、同じ変換を GeoMath.rotation_matrix で組んだ列優先 4×4 */
function randomPlacement( rand )
{
    const axis = [ rand() - 0.5, rand() - 0.5, rand() - 0.5 ];
    const len = Math.hypot( ...axis );
    axis.forEach( ( a, k ) => { axis[k] = a / len; } );
    const angle = 360 * rand();
    const scale = 0.5 + 1.5 * rand();
    const position = [ 120 * ( rand() - 0.5 ), 120 * ( rand() - 0.5 ), 120 * ( rand() - 0.5 ) ];
    const half = angle * Math.PI / 360;
    const placement = new Float32Array( [ ...position, ...axis.map( a => a * Math.sin( half ) ), Math.cos( half ), scale ] );
    // 配置は float で持つので、行列も float に丸めた値から組む
    const q = placement.subarray( 3, 7 );
    const matrix = GeoMath.rotation_matrix( Array.from( q, v => v / Math.hypot( ...q.subarray( 0, 3 ) ) ), 2 * Math.atan2( Math.hypot( ...q.subarray( 0, 3 ) ), q[3] ) * 180 / Math.PI, GeoMath.createMatrix() );
    for ( let k = 0; k < 12; ++k ) matrix[k] *= placement[7];
    matrix[12] = placement[0]; matrix[13] = placement[1]; matrix[14] = placement[2];
    return { placement, matrix: new Float32Array( matrix ) };
}


/** a と b の要素が相対 1e-6 (大きさ 1 未満は絶対 1e-6) で一致すること */
function expectClose( a, b )
{
    expect( a.length ).toBe( b.length );
    const bad = [];
    for ( let i = 0; i < a.length; ++i ) {
        const x = a[i], y = b[i];
        if ( x === y || ( Number.isNaN( x ) && Number.isNaN( y ) ) ) continue;
        if ( !( Math.abs( x - y ) <= 1e-6 * Math.max( 1, Math.abs( x ), Math.abs( y ) ) ) ) bad.push( [ i, x, y ] );
    }
    expect( bad ).toEqual( [] );
}


/** レベル l に詰めたレコードを float で読む (color の 4 バイトは u32 で比べる) */
function packedRecords( buffer, l )
{
    const offset = buffer._bucket_offsets[l] * FLOATS;
    const length = buffer.bucketShadowCount( l ) * FLOATS;
    const f = Array.from( new Float32Array( buffer._packed_u32.buffer, offset * 4, length ) );
    const u = Array.from( new Uint32Array( buffer._packed_u32.buffer, offset * 4, length ) );
    return { floats: f.filter( ( _, k ) => k % FLOATS !== 12 ), colors: u.filter( ( _, k ) => k % FLOATS === 12 ) };
}


/** 配置で書いたバッファと行列で書いたバッファの、読み出し・詰めたレコード・群の球が相対 1e-6 で一致すること */
function expectPlacedLikeMatrix( placed, matrix, shape )
{
    const count = matrix.count;
    expect( placed.count ).toBe( count );
    expect( Array.from( placed.readLevels( 0, new Int8Array( count ) ) ) ).toEqual( Array.from( matrix.readLevels( 0, new Int8Array( count ) ) ) );
    expect( Array.from( placed.readViewMasks( 0, new Uint8Array( count ) ) ) ).toEqual( Array.from( matrix.readViewMasks( 0, new Uint8Array( count ) ) ) );
    expectClose( placed.readScreenErrors( 0, new Float32Array( count ) ), matrix.readScreenErrors( 0, new Float32Array( count ) ) );
    for ( let l = 0; l < matrix.num_levels; ++l ) {
        expect( [ placed.bucketCount( l ), placed.bucketShadowCount( l ) ] ).toEqual( [ matrix.bucketCount( l ), matrix.bucketShadowCount( l ) ] );
        if ( matrix.bucketShadowCount( l ) === 0 ) continue;
        const a = packedRecords( placed, l ), b = packedRecords( matrix, l );
        expectClose( a.floats, b.floats );
        expect( a.colors ).toEqual( b.colors );
    }
    const spheres = [ placed, matrix ].map( buffer => {
        const sphere = { center: [ 0, 0, 0 ], radius: 0 };
        buffer.computeBoundingSphere( shape.center, shape.radius, sphere, true );
        return [ ...sphere.center, sphere.radius ];
    } );
    expectClose( spheres[0], spheres[1] );
}


function packBoth( buffers, cx, views, shape, lod = {} )
{
    for ( const buffer of buffers ) {
        buffer.pack( cx, 0, 0, scaling( 1.5 ), views, 0b11111, shape, true, 0, { ...LOD, hysteresis: 0.2, ...lod } );
    }
}


test( "an instance written as a placement selects, reads back and packs like the same instance written as the equivalent matrix", () => {
    const { glenv } = createGLEnv();
    const shape = { center: [ 0.3, -0.2, 0.1 ], radius: 4 };
    const count = 300;
    const rand = random( 77 );
    const items = Array.from( { length: count }, () => randomPlacement( rand ) );
    const make = () => {
        const buffer = new InstanceBuffer( count );
        buffer.setCount( count );
        buffer.setLevels( [ 0.15, 0, 0.4 ], [ 1, 1, 0 ] );
        buffer.beginFrame( glenv );
        return buffer;
    };
    const placed = make(), matrix = make();
    // 前半は 1 つずつ、後半は一括で書く
    const half = count / 2;
    items.slice( 0, half ).forEach( ( item, i ) => placed.setPlacement( i, item.placement ) );
    const bulk = new Float32Array( 8 * ( count - half ) );
    items.slice( half ).forEach( ( item, i ) => bulk.set( item.placement, 8 * i ) );
    placed.setPlacements( half, bulk );
    items.forEach( ( item, i ) => matrix.setTransform( i, item.matrix ) );

    const views = randomViews( random( 78 ) );
    const levels = new Set();
    for ( const cx of [ 0, 50, -40, 90 ] ) {
        packBoth( [ placed, matrix ], cx, views, shape );
        expectPlacedLikeMatrix( placed, matrix, shape );
        matrix.readLevels( 0, new Int8Array( count ) ).forEach( l => levels.add( l ) );
    }
    // 部品のある 2 つのレベル・捨てるレベル・どのビューにも入らないものがある
    expect( [ ...levels ].sort() ).toEqual( [ -1, 0, 1, 2 ] );
    // 行の読み出し (ピックが使う) も行列と同じ
    expectClose( placed.data.slice( 0, count * FLOATS ).filter( ( _, k ) => k % FLOATS < 12 ), matrix.data.slice( 0, count * FLOATS ).filter( ( _, k ) => k % FLOATS < 12 ) );
} );


test( "placements and matrices mix on one buffer, the last write wins, and every write repacks and reaches the master VBO", () => {
    const { stub, glenv } = createGLEnv();
    const shape = { center: [ 0.3, -0.2, 0.1 ], radius: 4 };
    const rand = random( 91 );
    const count = 40;
    const items = Array.from( { length: count }, () => randomPlacement( rand ) );
    const others = Array.from( { length: count }, () => randomPlacement( rand ) );
    const make = () => {
        const buffer = new InstanceBuffer( count );
        buffer.setCount( count );
        buffer.setLevels( [ 0.15, 0 ], [ 1, 1 ] );
        buffer.beginFrame( glenv );
        return buffer;
    };
    const mixed = make(), matrix = make();
    items.forEach( ( item, i ) => {
        if ( i % 2 === 0 ) mixed.setPlacement( i, item.placement ); else mixed.setTransform( i, item.matrix );
        matrix.setTransform( i, item.matrix );
    } );
    packBoth( [ mixed, matrix ], 0, NO_VIEWS, shape );
    expectPlacedLikeMatrix( mixed, matrix, shape );

    // 書き方を入れ替えて書き直すと、次の詰め直しは新しい変換になる
    const rewrite = ( i, item, as_placement ) => {
        if ( as_placement ) mixed.setPlacement( i, item.placement ); else mixed.setTransform( i, item.matrix );
        matrix.setTransform( i, item.matrix );
    };
    for ( let i = 0; i < count; i += 3 ) rewrite( i, others[i], i % 2 !== 0 );
    packBoth( [ mixed, matrix ], 0, NO_VIEWS, shape );
    expectPlacedLikeMatrix( mixed, matrix, shape );
    rewrite( 5, items[5], true );
    rewrite( 6, items[6], false );
    packBoth( [ mixed, matrix ], 0, NO_VIEWS, shape );
    expectPlacedLikeMatrix( mixed, matrix, shape );

    // レベルが 1 つで全部を主カメラで描くとマスタ VBO から描く。流す範囲のマスタの行は配置から書いてある
    for ( const buffer of [ mixed, matrix ] ) buffer.setLevels( [ 0 ], [ 1 ] );
    const rowsOf = buffer => Array.from( buffer._f32.subarray( 0, count * FLOATS ) ).filter( ( _, k ) => k % FLOATS < 12 );
    // 両 VBO へ書いたものを流してから、7 番を書くと次の VBO へは 7 番だけ、8 番を書くとその次の VBO へは 7〜8 番を流す
    const steps = [ [ -1, null ], [ -1, null ], [ 7, [ [ 7 * STRIDE, STRIDE ] ] ], [ 8, [ [ 7 * STRIDE, 2 * STRIDE ] ] ] ];
    for ( const [ i, uploads ] of steps ) {
        if ( i >= 0 ) rewrite( i, others[i], true );
        for ( const buffer of [ mixed, matrix ] ) buffer.beginFrame( glenv );
        packBoth( [ mixed, matrix ], 0, NO_VIEWS, shape );
        expect( mixed._pack_uses_master ).toBe( true );
        stub.clear();
        mixed.vertexBinding();
        if ( uploads !== null ) {
            expect( subDataUploads( stub ).map( u => [ u.dst, u.length ] ) ).toEqual( uploads );
        }
        expectClose( rowsOf( mixed ), rowsOf( matrix ) );
    }
} );


/** buffer の先頭 count 個のインスタンスの形の球 (pack が使う中心と半径) */
function instanceSpheres( buffer, shape )
{
    buffer.computeBoundingSphere( shape.center, shape.radius, { center: [ 0, 0, 0 ], radius: 0 }, true, false );
    return Array.from( { length: buffer.count }, ( _, i ) => ( {
        center: Array.from( buffer._centers.subarray( 3 * i, 3 * i + 3 ) ), radius: shape.radius * buffer._stretches[i],
    } ) );
}


// 形の球の中心はインスタンスの原点から離し、配置の一様スケールには負の値と、単位から少し外れた四元数も混ぜる
test( "the loose group sphere encloses every instance's shape sphere for placement-written instances, alone and mixed with matrix-written ones", () => {
    const shape = { center: [ 3, -2, 1.5 ], radius: 0.75 };
    let looser = 0;
    for ( let seed = 1; seed <= 20; ++seed ) {
        const rand = random( seed );
        const count = 80;
        const buffer = new InstanceBuffer( count );
        for ( let i = 0; i < count; ++i ) {
            const { placement } = randomPlacement( rand );
            if ( i % 5 === 1 ) placement[7] *= -1;
            if ( i % 7 === 2 ) for ( let k = 3; k < 7; ++k ) placement[k] *= 1.01;
            buffer.setPlacement( i, placement );
            if ( seed % 2 === 0 && i % 3 === 0 ) buffer.setTransform( i, randomTransform( rand ) );
        }
        buffer.setCount( count );
        const loose = { center: [ 0, 0, 0 ], radius: 0 };
        expect( buffer.computeBoundingSphere( shape.center, shape.radius, loose, true, true ) ).toBe( true );
        const exact = { center: [ 0, 0, 0 ], radius: 0 };
        buffer.computeBoundingSphere( shape.center, shape.radius, exact, true, false );
        const outside = instanceSpheres( buffer, shape ).filter( ( { center, radius } ) =>
            !( Math.hypot( center[0] - loose.center[0], center[1] - loose.center[1], center[2] - loose.center[2] ) + radius <= loose.radius * ( 1 + 1e-12 ) ) );
        expect( outside ).toEqual( [] );
        if ( loose.radius > exact.radius * 1.01 ) ++looser;
    }
    // 位置の箱で包むぶん緩くなる
    expect( looser ).toBeGreaterThan( 10 );

    // 同じ位置の 2 つ。片方は center に垂直な軸まわりの半回転を q · q = 1.02 に伸ばした四元数とスケール −2 で、center を (2 q · q − 1) 倍の逆向きへ移すので、
    // 形の球の端が上限にちょうど届く
    const tight = new InstanceBuffer( 2 );
    const c = shape.center;
    const axis = [ -c[1], c[0], 0 ].map( v => v / Math.hypot( c[0], c[1] ) * Math.sqrt( 1.02 ) );
    tight.setPlacement( 0, [ 10, -4, 7, 0, 0, 0, 1, 1 ] );
    tight.setPlacement( 1, [ 10, -4, 7, ...axis, 0, -2 ] );
    tight.setCount( 2 );
    const sphere = { center: [ 0, 0, 0 ], radius: 0 };
    tight.computeBoundingSphere( shape.center, shape.radius, sphere, true, true );
    const reach = instanceSpheres( tight, shape ).map( ( { center, radius } ) =>
        Math.hypot( center[0] - sphere.center[0], center[1] - sphere.center[1], center[2] - sphere.center[2] ) + radius );
    expect( Math.max( ...reach ) ).toBeLessThanOrEqual( sphere.radius * ( 1 + 1e-12 ) );
    expect( Math.max( ...reach ) ).toBeGreaterThan( sphere.radius * ( 1 - 1e-9 ) );
} );


test( "the loose group sphere is the exact one when every instance is written as a matrix, including placements overwritten by matrices", () => {
    const shape = { center: [ 0.3, -0.2, 0.1 ], radius: 4 };
    const rand = random( 31 );
    const count = 50;
    const plain = new InstanceBuffer( count );
    const overwritten = new InstanceBuffer( count );
    const placements = new Float32Array( count * PLACEMENT_SIZE );
    for ( let i = 0; i < count; ++i ) placements.set( randomPlacement( rand ).placement, i * PLACEMENT_SIZE );
    overwritten.setPlacements( 0, placements );
    for ( let i = 0; i < count; ++i ) {
        const m = randomTransform( rand );
        plain.setTransform( i, m );
        overwritten.setTransform( i, m );
    }
    for ( const buffer of [ plain, overwritten ] ) {
        buffer.setCount( count );
        const spheres = [ true, false ].map( loose => {
            const sphere = { center: [ 0, 0, 0 ], radius: 0 };
            buffer.computeBoundingSphere( shape.center, shape.radius, sphere, true, loose );
            return [ ...sphere.center, sphere.radius ];
        } );
        expect( spheres[0] ).toEqual( spheres[1] );
    }
    expect( overwritten.has_placements ).toBe( true );
    expect( plain.has_placements ).toBe( false );
} );


test( "count and capacity changes keep the placements, and a recreated master VBO starts from rows written from them", () => {
    const { glenv } = createGLEnv();
    const shape = { center: [ 0.3, -0.2, 0.1 ], radius: 4 };
    const rand = random( 55 );
    const items = Array.from( { length: 120 }, () => randomPlacement( rand ) );
    const make = () => {
        const buffer = new InstanceBuffer( 80 );
        buffer.setCount( 80 );
        buffer.setLevels( [ 0.15, 0, 0.4 ], [ 1, 1, 0 ] );
        buffer.beginFrame( glenv );
        return buffer;
    };
    const placed = make(), matrix = make();
    const write = ( from, to ) => {
        const bulk = new Float32Array( 8 * ( to - from ) );
        items.slice( from, to ).forEach( ( item, i ) => bulk.set( item.placement, 8 * i ) );
        placed.setPlacements( from, bulk );
        items.slice( from, to ).forEach( ( item, i ) => matrix.setTransform( from + i, item.matrix ) );
    };
    write( 0, 80 );
    const check = cx => {
        packBoth( [ placed, matrix ], cx, NO_VIEWS, shape );
        expectPlacedLikeMatrix( placed, matrix, shape );
    };
    check( 0 );

    // 上限を増やすと GL のバッファを作り直す。作り直した VBO の中身はマスタの行全体
    const rowsOf = buffer => Array.from( buffer._f32.subarray( 0, buffer.capacity * FLOATS ) ).filter( ( _, k ) => k % FLOATS < 12 );
    for ( const buffer of [ placed, matrix ] ) buffer.setCapacity( 120 );
    expectClose( rowsOf( placed ), rowsOf( matrix ) );
    check( 20 );
    for ( const buffer of [ placed, matrix ] ) buffer.setCount( 120 );
    write( 80, 120 );
    check( -20 );
    for ( const buffer of [ placed, matrix ] ) buffer.setCount( 50 );
    check( 10 );
    for ( const buffer of [ placed, matrix ] ) buffer.setCapacity( 60 );
    expectClose( rowsOf( placed ), rowsOf( matrix ) );
    for ( const buffer of [ placed, matrix ] ) buffer.setCount( 60 );
    check( 0 );
    // 配置を書かないバッファは配置の配列を持たない
    expect( [ placed._placements.length, matrix._placements.length ] ).toEqual( [ 60 * 8, 0 ] );
} );


// --- skip 判定と転送 -------------------------------------------------------

test( "pack is skipped while data, count, visibility, levels and every input are unchanged", () => {
    const { stub, glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, [ 1, 2, 3 ] );
    buffer.setLevels( [ 0, 10 ], [ 1, 1 ] );
    stub.clear();

    expect( packAt( buffer, 0 ) ).toBe( true );
    expect( packAt( buffer, 0 ) ).toBe( false );
    expect( packAt( buffer, 0 ) ).toBe( false );
    expect( subDataUploads( stub ).length ).toBe( 1 );

    expect( packAt( buffer, 0, 0, 1 ) ).toBe( true );                                     // カメラ
    expect( packAt( buffer, 0, 0, 1, 2 ) ).toBe( true );                                  // スケール
    expect( packAt( buffer, 0, 0, 1, 2 ) ).toBe( false );
    expect( packAt( buffer, 0, 0, 1, 2, { focal_length: 50 } ) ).toBe( true );            // 焦点距離
    expect( packAt( buffer, 0, 0, 1, 2, { near: 2 } ) ).toBe( true );                     // 近面
    expect( packAt( buffer, 0, 0, 1, 2, { tolerance: 3 } ) ).toBe( true );                // 許容値
    expect( packAt( buffer, 0, 0, 1, 2, { hysteresis: 0.5 } ) ).toBe( true );             // ヒステリシス
    expect( packAt( buffer, 0, 0, 1, 2 ) ).toBe( true );
    // 直前のレベルを優先しない詰め直しは、入力が同じでもやり直す
    expect( packAt( buffer, 0, 0, 1, 2, { keep_previous: false } ) ).toBe( true );
    expect( packAt( buffer, 0, 0, 1, 2 ) ).toBe( false );
    // 形の球・余白・平面で判定するか
    expect( packAt( buffer, 0, 0, 1, 2, {}, { center: [ 0, 0, 0 ], radius: 0.6 } ) ).toBe( true );
    expect( packAt( buffer, 0, 0, 1, 2 ) ).toBe( true );
    expect( buffer.pack( 0, 0, 1, scaling( 2 ), NO_VIEWS, 1, HALF_METER, true, 1, LOD ) ).toBe( true );
    expect( packAt( buffer, 0, 0, 1, 2 ) ).toBe( true );

    buffer.setTransform( 2, translation( 4 ) );           // データ
    expect( packAt( buffer, 0, 0, 1, 2 ) ).toBe( true );
    buffer.setColor( 0, [1, 1, 1, 1] );
    expect( packAt( buffer, 0, 0, 1, 2 ) ).toBe( true );
    buffer.setColors( 0, new Float32Array( 4 ) );
    expect( packAt( buffer, 0, 0, 1, 2 ) ).toBe( true );
    // フックが LOD の値を読むか
    expect( packAt( buffer, 0, 0, 1, 2, { fresh_lod: true } ) ).toBe( true );
    expect( packAt( buffer, 0, 0, 1, 2, { fresh_lod: true } ) ).toBe( false );
    expect( packAt( buffer, 0, 0, 1, 2 ) ).toBe( true );
    buffer.setVisible( 1, false );                        // 表示
    expect( packAt( buffer, 0, 0, 1, 2 ) ).toBe( true );
    buffer.setVisible( 1, false );                        // 同じ値は変更でない
    expect( packAt( buffer, 0, 0, 1, 2 ) ).toBe( false );
    buffer.setVisibleFlags( 0, new Uint8Array( [ 1, 1 ] ) );
    expect( packAt( buffer, 0, 0, 1, 2 ) ).toBe( true );

    buffer.setCount( 2 );                                 // count
    expect( packAt( buffer, 0, 0, 1, 2 ) ).toBe( true );

    buffer.setLevels( [ 0, 5 ], [ 1, 0 ] );               // レベルの構成
    expect( packAt( buffer, 0, 0, 1, 2 ) ).toBe( true );
    expect( packAt( buffer, 0, 0, 1, 2 ) ).toBe( false );
} );


test( "pack does nothing before the first frame, and with a single level keeps the master VBO while nothing is culled", () => {
    const { stub, glenv } = createGLEnv();
    const buffer = new InstanceBuffer( 2 );
    buffer.setCount( 2 );
    buffer.setLevels( [ 0, 1 ], [ 1, 1 ] );
    expect( packAt( buffer, 0 ) ).toBe( false );
    expect( readLevels( buffer ) ).toEqual( [ -1, -1 ] );

    const plain = new InstanceBuffer( 2 );
    plain.setCount( 2 );
    plain.setLevels( [ 0 ], [ 1 ] );
    plain.beginFrame( glenv );
    stub.clear();
    expect( packAt( plain, 0 ) ).toBe( true );
    expect( plain.bucketCount( 0 ) ).toBe( 2 );
    expect( plain._packed_u32 ).toBeNull();
    expect( subDataUploads( stub ).length ).toBe( 0 );

    // レベルが無ければ何も描かない
    const empty = new InstanceBuffer( 2 );
    empty.setCount( 2 );
    empty.beginFrame( glenv );
    expect( packAt( empty, 0 ) ).toBe( true );
    expect( [ empty._pack_uses_master, empty.bucketShadowCount( 0 ) ] ).toEqual( [ false, 0 ] );
    expect( readLevels( empty ) ).toEqual( [ -1, -1 ] );
} );


test( "the level VBOs are allocated at capacity size and take the packed range in turn", () => {
    const { stub, glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, [ 1, 2, 3 ], 10 );
    // 2 つ目のレベルは部品が無い: 面まで 50 m 以上のインスタンスを描かない
    buffer.setLevels( [ 0, 0.5 ], [ 1, 0 ] );
    stub.clear();

    packAt( buffer, 0 );
    const allocations = stub.of( "bufferData" );
    expect( allocations.length ).toBe( 2 );
    for ( const call of allocations ) {
        expect( call.args[1] ).toBe( 10 * STRIDE );
        expect( call.args[2] ).toBe( stub.gl.DYNAMIC_DRAW );
    }
    let uploads = subDataUploads( stub );
    expect( uploads.length ).toBe( 1 );
    expect( uploads[0] ).toMatchObject( { dst: 0, length: 3 * STRIDE } );
    const first_vbo = uploads[0].buffer;

    packAt( buffer, 1 );
    uploads = subDataUploads( stub );
    expect( uploads.length ).toBe( 2 );
    expect( uploads[1].buffer ).not.toBe( first_vbo );

    packAt( buffer, 2 );
    uploads = subDataUploads( stub );
    expect( uploads[2].buffer ).toBe( first_vbo );
    expect( stub.of( "bufferData" ).length ).toBe( 2 );

    // 何も描かない詰め直しは転送しない
    packAt( buffer, 100 );
    expect( buffer.bucketShadowCount( 0 ) ).toBe( 0 );
    expect( subDataUploads( stub ).length ).toBe( 3 );
} );


test( "vertexBinding with a level gives the level VBO at the level's byte offset and without one the primary VBO", () => {
    const { glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, [ 5.5, 15.5, 25.5, 35.5 ] );
    buffer.setLevels( [ 0, 0.1, 0.2 ], [ 1, 1, 1 ] );
    packAt( buffer, 0 );
    expect( [0, 1, 2].map( b => buffer.bucketCount( b ) ) ).toEqual( [1, 1, 2] );

    const level = buffer.vertexBinding( 2 );
    expect( level.byte_offset ).toBe( 2 * STRIDE );
    const bucket_vbo = level.buffer;
    expect( bucket_vbo ).toBe( buffer._bucket_vbos[buffer._bucket_current] );

    expect( buffer.vertexBinding( 1 ).byte_offset ).toBe( 1 * STRIDE );

    const primary = buffer.vertexBinding();
    expect( primary.byte_offset ).toBe( 0 );
    expect( primary.buffer ).toBe( buffer._vbos[buffer._current] );
    expect( primary.buffer ).not.toBe( bucket_vbo );
} );


test( "vertexBinding gives the byte offset for a level, a level with lead records and the primary VBO", () => {
    const { glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, [ 5.5, 15.5, 25.5, 35.5 ] );
    buffer.setLevels( [ 0, 0.1, 0.2 ], [ 1, 1, 1 ] );
    packAt( buffer, 0 );

    // レベル 2 は 3 番目のレコードから。手前のフェード元 1 個を含めると 1 レコード前
    expect( buffer.vertexBinding( 2 ).byte_offset ).toBe( 2 * STRIDE );
    expect( buffer.vertexBinding( 2, 1 ).byte_offset ).toBe( 1 * STRIDE );
    expect( buffer.vertexBinding( undefined, 0, 3 ).byte_offset ).toBe( 3 * STRIDE );
    expect( buffer.vertexBinding( 2 ).buffer ).not.toBe( buffer.vertexBinding().buffer );

    buffer.dispose();
    expect( buffer.vertexBinding( 2 ) ).toBeNull();
} );


test( "dispose releases the level VBOs and the next frame repacks", () => {
    const { stub, glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, [ 1, 2 ] );
    buffer.setLevels( [ 0, 0.1 ], [ 1, 1 ] );
    packAt( buffer, 0 );
    expect( packAt( buffer, 0 ) ).toBe( false );

    stub.clear();
    buffer.dispose();
    expect( stub.of( "deleteBuffer" ).length ).toBe( 4 );
    expect( buffer._bucket_vbos ).toEqual( [null, null] );

    buffer.beginFrame( glenv );
    stub.clear();
    expect( packAt( buffer, 0 ) ).toBe( true );
    expect( stub.of( "bufferData" ).length ).toBe( 2 );
} );


// --- 上限の変更 -------------------------------------------------------------

test( "growing the capacity keeps every instance, its visibility and its previous level, and fills the rest with defaults", () => {
    const { stub, glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, [ 5.5, 15.5 ] );
    buffer.setLevels( [ 0, 0.1 ], [ 1, 1 ] );
    buffer.setColor( 1, [ 1, 0, 0, 1 ] );
    buffer.setVisible( 0, false );
    packAt( buffer, 0, 0, 0, 1, { hysteresis: 0.1 } );
    expect( readLevels( buffer ) ).toEqual( [ -1, 1 ] );
    const version = buffer.version, transform_version = buffer.transform_version;
    const before = Array.from( new Uint32Array( buffer.data.buffer ) );
    stub.clear();

    buffer.setCapacity( 5 );
    expect( [ buffer.capacity, buffer.count ] ).toEqual( [ 5, 2 ] );
    expect( buffer.version ).toBeGreaterThan( version );
    expect( buffer.transform_version ).toBeGreaterThan( transform_version );
    expect( Array.from( new Uint32Array( buffer.data.buffer ).subarray( 0, 2 * FLOATS ) ) ).toEqual( before );
    // 増えた分は単位行列・白・0
    const f = buffer.data;
    expect( Array.from( f.subarray( 4 * FLOATS, 4 * FLOATS + 12 ) ) ).toEqual( [ 1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0 ] );
    expect( Array.from( new Uint8Array( buffer.data.buffer, ( 4 * FLOATS + 12 ) * 4, 4 ) ) ).toEqual( [ 255, 255, 255, 255 ] );
    expect( Array.from( f.subarray( 4 * FLOATS + 13, 5 * FLOATS ) ) ).toEqual( [ 0, 0, 0 ] );
    expect( [ buffer.isVisible( 0 ), buffer.isVisible( 4 ) ] ).toEqual( [ false, true ] );
    expect( readLevels( buffer, 5 ) ).toEqual( [ -1, 1, -1, -1, -1 ] );
    // マスタ VBO は新しい大きさで作り直し、全データを持つ
    // 確保の直後に全データを書き込む (GpuBuffer.write)
    const allocations = stub.of( "bufferData" );
    expect( allocations.map( c => c.args[1] ) ).toEqual( [ 5 * STRIDE, 5 * STRIDE ] );
    expect( subDataUploads( stub ).map( u => [ u.dst, u.length ] ) ).toEqual( [ [ 0, 5 * STRIDE ], [ 0, 5 * STRIDE ] ] );

    // 1 番は直前のレベルを保つ: 面まで 9.6 m (帯の中) でもレベル 1 のまま
    buffer.setCount( 3 );
    packAt( buffer, 15.5 - 10.1, 0, 0, 1, { hysteresis: 0.1 } );
    expect( readLevels( buffer, 3 ) ).toEqual( [ -1, 1, 0 ] );
    // 詰め直しの配列とレベルの VBO も新しい大きさ
    expect( buffer._packed_u32.length ).toBe( 5 * FLOATS );
    expect( stub.of( "bufferData" ).slice( allocations.length ).map( c => c.args[1] ) ).toEqual( [ 5 * STRIDE, 5 * STRIDE ] );
} );


test( "shrinking the capacity truncates the count, the data and the read-backs", () => {
    const { glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, [ 1, 2, 3, 4 ] );
    buffer.setLevels( [ 0, 10 ], [ 1, 1 ] );
    packAt( buffer, 0 );
    buffer.setCapacity( 2 );
    expect( [ buffer.capacity, buffer.count, buffer.data.length ] ).toEqual( [ 2, 2, 2 * FLOATS ] );
    expect( readLevels( buffer, 2 ) ).toEqual( [ 0, 0 ] );
    expect( () => buffer.readLevels( 0, new Int8Array( 3 ) ) ).toThrow();
    expect( () => buffer.setTransform( 2, translation( 0 ) ) ).toThrow();
    expect( () => buffer.setCapacity( 0 ) ).toThrow( "capacity" );
    expect( () => buffer.setCapacity( 1.5 ) ).toThrow( "capacity" );
    packAt( buffer, 0 );
    expect( packedXs( buffer, 0 ) ).toEqual( [ 1, 2 ] );
} );


// --- 世代 -----------------------------------------------------------------

test( "the version advances on level configuration, visibility and every repack but not on a skipped pack", () => {
    const { glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, [ 1, 2, 3 ] );
    const v0 = buffer.version;

    buffer.setLevels( [ 0, 10 ], [ 1, 1 ] );
    expect( buffer.version ).toBe( v0 + 1 );
    buffer.setVisible( 0, false );
    expect( buffer.version ).toBe( v0 + 2 );
    // 今と同じ表示を書いても進まず、次の pack も詰め直さない
    buffer.setVisible( 0, false );
    buffer.setVisibleFlags( 0, new Uint8Array( [ 0, 1, 7 ] ) );
    expect( buffer.version ).toBe( v0 + 2 );

    expect( packAt( buffer, 0 ) ).toBe( true );
    expect( buffer.version ).toBe( v0 + 3 );
    buffer.setVisibleFlags( 1, new Uint8Array( [ 1, 1 ] ) );
    expect( packAt( buffer, 0 ) ).toBe( false );
    buffer.setVisibleFlags( 1, new Uint8Array( [ 0, 1 ] ) );
    expect( buffer.version ).toBe( v0 + 4 );
    expect( packAt( buffer, 0 ) ).toBe( true );
    expect( buffer.version ).toBe( v0 + 5 );

    // 静止: skip した pack とフレームの交代では変わらない
    expect( packAt( buffer, 0 ) ).toBe( false );
    buffer.beginFrame( glenv );
    expect( packAt( buffer, 0 ) ).toBe( false );
    expect( buffer.version ).toBe( v0 + 5 );

    // カメラが動いて詰め直したフレームは進む
    expect( packAt( buffer, 5 ) ).toBe( true );
    expect( buffer.version ).toBe( v0 + 6 );

    // GL 環境の無いバッファでは pack は何もせず世代も進まない
    const cold = new InstanceBuffer( 2 );
    cold.setCount( 2 );
    cold.setLevels( [ 0 ], [ 1 ] );
    const cold_version = cold.version;
    expect( packAt( cold, 0 ) ).toBe( false );
    expect( cold.version ).toBe( cold_version );
} );


test( "discardAll forgets the selection: read-backs empty and the next pack does not keep the previous level", () => {
    const { glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, [ 10.5 ] );
    buffer.setLevels( [ 0, 0.1 ], [ 1, 1 ] );
    packAt( buffer, 0, 0, 0, 1, { hysteresis: 0.1 } );
    expect( readLevels( buffer ) ).toEqual( [ 1 ] );

    expect( buffer.discardAll() ).toBe( true );
    expect( readLevels( buffer ) ).toEqual( [ -1 ] );
    expect( Array.from( buffer.readScreenErrors( 0, new Float32Array( 1 ) ) ) ).toEqual( [ NaN ] );
    expect( [ buffer.bucketCount( 1 ), buffer.bucketShadowCount( 1 ) ] ).toEqual( [ 0, 0 ] );
    // 面まで 9.6 m は帯の中だが、直前のレベルが無いので最も細かいレベル
    packAt( buffer, 0.4, 0, 0, 1, { hysteresis: 0.1 } );
    expect( readLevels( buffer ) ).toEqual( [ 0 ] );
} );

// --- レベルの切り替えのフェード -------------------------------------------------------

// レベル 0 は δ = 0 (D < 10)、レベル 1 は δ = 0.1 (10 ≤ D < 20)、レベル 2 は δ = 0.2 (D ≥ 20)。原点のインスタンスはカメラ x = 5.5 でレベル 0、15.5 でレベル 1、25.5 でレベル 2
const FADE_ERRORS = [ 0, 0.1, 0.2 ];


/** フレーム frame にカメラ (cx, 0, 0) で、フェードのフレーム数 fade_frames の詰め直し */
function packFade( buffer, cx, frame, fade_frames = 4, lod = {} )
{
    return packAt( buffer, cx, 0, 0, 1, { frame, fade_frames, ...lod } );
}


/**
 * 詰めた主カメラのレコードと、レベルの範囲の前に詰めた切り替える前のレベルのレコードをレベル順に読む
 *
 * out はレベルの範囲の前 (主描画だけで描く) にあるか、level と fade はレコードの LOD の 3 番目の値 4 · level + 2 + fade から戻した値
 */
function fadeRecords( buffer )
{
    const f = new Float32Array( buffer._packed_u32.buffer );
    const records = [];
    for ( let l = 0; l < buffer.num_levels; ++l ) {
        const offset = buffer._bucket_offsets[l];
        for ( let r = offset - buffer.bucketFadeCount( l ); r < offset + buffer.bucketCount( l ); ++r ) {
            const b = r * FLOATS;
            const code = f[b + 15];
            const level = Math.floor( code / 4 );
            records.push( { bucket: l, out: r < offset, x: f[b + 3], level, fade: code - 4 * level - 2, blend: f[b + 14], error: f[b + 13] } );
        }
    }
    return records;
}


test( "a level switch packs the instance into both levels with complementary fades for fade_frames frames, then into the new level only", () => {
    const { glenv } = createGLEnv();
    // x = 100 のインスタンスはどのカメラでもレベル 2 のまま
    const buffer = createLinedBuffer( glenv, [ 0, 100 ] );
    buffer.setLevels( FADE_ERRORS, [ 1, 1, 1 ] );
    expect( packFade( buffer, 5.5, 1 ) ).toBe( true );
    expect( fadeRecords( buffer ).map( r => [ r.bucket, r.x, r.fade ] ) ).toEqual( [ [ 0, 0, 0 ], [ 2, 100, 0 ] ] );

    for ( let frame = 2; frame <= 5; ++frame ) {
        // 入力が前のフレームと同じでも、フェードの途中はフレームが進むたびに詰め直す
        expect( packFade( buffer, 15.5, frame ) ).toBe( true );
        const t = Math.fround( ( frame - 1 ) / 4 );
        expect( fadeRecords( buffer ).map( r => [ r.bucket, r.out, r.x, r.level, r.fade ] ) ).toEqual( [
            [ 0, true,  0,   0, -t ],
            [ 1, false, 0,   1,  t ],
            [ 2, false, 100, 2,  0 ],
        ] );
        // 切り替える前のレベルのレコードは主描画だけのもので、レベル 0 の主カメラ・影の数には入らない
        expect( [ 0, 1, 2 ].map( l => [ buffer.bucketFadeCount( l ), buffer.bucketCount( l ), buffer.bucketShadowCount( l ) ] ) )
            .toEqual( [ [ 1, 0, 0 ], [ 0, 1, 1 ], [ 0, 1, 1 ] ] );
        expect( buffer.bucketViewMask( 0 ) & 1 ).toBe( 1 );
        expect( readLevels( buffer ) ).toEqual( [ 1, 2 ] );
    }

    // fade_frames フレームの後は切り替えた後のレベルだけ。もう 1 回詰め直した後は入力が同じなら詰め直さない
    expect( packFade( buffer, 15.5, 6 ) ).toBe( true );
    expect( fadeRecords( buffer ).map( r => [ r.bucket, r.out, r.x, r.fade ] ) ).toEqual( [ [ 1, false, 0, 0 ], [ 2, false, 100, 0 ] ] );
    expect( buffer.bucketFadeCount( 0 ) ).toBe( 0 );
    expect( packFade( buffer, 15.5, 7 ) ).toBe( false );
} );


test( "a switch during a fade restarts it from the current pair, and a same-frame reselection back to the level shown last frame ends it", () => {
    const { glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, [ 0 ] );
    buffer.setLevels( FADE_ERRORS, [ 1, 1, 1 ] );
    packFade( buffer, 5.5, 1 );
    packFade( buffer, 15.5, 2 );
    const quarter = Math.fround( 1 / 4 );

    // レベル 0 → 1 のフェードの途中でレベル 2 へ移ると、レベル 1 → 2 のフェードを初めからやり直し、レベル 0 は描かない
    packFade( buffer, 25.5, 3 );
    expect( fadeRecords( buffer ).map( r => [ r.bucket, r.out, r.level, r.fade ] ) ).toEqual( [ [ 1, true, 1, -quarter ], [ 2, false, 2, quarter ] ] );

    // レベル 2 → 1。切り替える前のレベル 2 のレコードの切り替えの進み具合はレベル 2 の ρ' = 0.2 · 100 / 15 から、レベル 1 は 0.1 · 100 / 15 から求める
    packFade( buffer, 15.5, 4 );
    expect( fadeRecords( buffer ).map( r => [ r.bucket, r.out, r.fade, r.blend ] ) ).toEqual( [
        [ 1, false, quarter, Math.fround( 2 * 10 / 15 - 1 ) ],
        [ 2, true, -quarter, 1 ],
    ] );
    // 同じフレームで選び直してレベル 0 になっても、前のフレームで描いていたレベル 2 からのフェードのまま
    packFade( buffer, 5.5, 4 );
    expect( fadeRecords( buffer ).map( r => [ r.bucket, r.out, r.fade ] ) ).toEqual( [ [ 0, false, quarter ], [ 2, true, -quarter ] ] );
    // 同じフレームでレベル 2 へ戻ると、前のフレームと同じレベルなのでフェードしない
    packFade( buffer, 25.5, 4 );
    expect( fadeRecords( buffer ).map( r => [ r.bucket, r.out, r.fade ] ) ).toEqual( [ [ 2, false, 0 ] ] );
    expect( packFade( buffer, 25.5, 5 ) ).toBe( false );
} );


test( "fade_frames 0 never fades, and setting it to 0 during a fade ends the fade", () => {
    const { glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, [ 0 ] );
    buffer.setLevels( FADE_ERRORS, [ 1, 1, 1 ] );
    packFade( buffer, 5.5, 1, 0 );
    packFade( buffer, 15.5, 2, 0 );
    expect( fadeRecords( buffer ).map( r => [ r.bucket, r.out, r.fade ] ) ).toEqual( [ [ 1, false, 0 ] ] );
    expect( packFade( buffer, 15.5, 3, 0 ) ).toBe( false );

    packFade( buffer, 25.5, 4, 4 );
    expect( fadeRecords( buffer ).map( r => [ r.bucket, r.out ] ) ).toEqual( [ [ 1, true ], [ 2, false ] ] );
    packFade( buffer, 25.5, 5, 0 );
    expect( fadeRecords( buffer ).map( r => [ r.bucket, r.out, r.fade ] ) ).toEqual( [ [ 2, false, 0 ] ] );
    // 0 に戻した後で同じレベルのままフレーム数を戻しても、切り替えていないのでフェードしない
    packFade( buffer, 25.5, 6, 4 );
    expect( fadeRecords( buffer ).map( r => [ r.bucket, r.out, r.fade ] ) ).toEqual( [ [ 2, false, 0 ] ] );
} );


test( "hiding the instance, resetting the levels, shrinking the count or discarding the group ends its fade", () => {
    const { glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, [ 0, 0 ] );
    buffer.setLevels( FADE_ERRORS, [ 1, 1, 1 ] );
    const restart = frame => {
        packFade( buffer, 5.5, frame );
        packFade( buffer, 15.5, frame + 1 );
        expect( buffer.bucketFadeCount( 0 ) ).toBe( 2 );
    };
    const fadesOf = () => fadeRecords( buffer ).filter( r => r.out || r.fade !== 0 ).length;

    restart( 1 );
    buffer.setVisible( 0, false );
    packFade( buffer, 15.5, 3 );
    expect( [ buffer.bucketFadeCount( 0 ), buffer.bucketCount( 1 ) ] ).toEqual( [ 1, 1 ] );
    buffer.setVisible( 0, true );
    packFade( buffer, 15.5, 4 );
    // 0 番は選び直したばかりなのでフェードせず、1 番はフェードの途中のまま
    expect( fadeRecords( buffer ).map( r => [ r.bucket, r.out, r.fade ] ) ).toEqual( [
        [ 0, true, -Math.fround( 3 / 4 ) ], [ 1, false, 0 ], [ 1, false, Math.fround( 3 / 4 ) ],
    ] );

    restart( 10 );
    buffer.setLevels( FADE_ERRORS, [ 1, 1, 1 ] );
    packFade( buffer, 15.5, 12 );
    expect( fadesOf() ).toBe( 0 );

    restart( 20 );
    buffer.setCount( 1 );
    packFade( buffer, 15.5, 22 );
    buffer.setCount( 2 );
    packFade( buffer, 15.5, 23 );
    expect( fadeRecords( buffer ).map( r => [ r.bucket, r.out ] ) ).toEqual( [ [ 0, true ], [ 1, false ], [ 1, false ] ] );

    restart( 30 );
    expect( buffer.discardAll() ).toBe( true );
    packFade( buffer, 15.5, 32 );
    expect( fadesOf() ).toBe( 0 );
} );


test( "the previous level's record is packed only when that level has parts and its sphere is in the main view, never for shadows", () => {
    const { stub, glenv } = createGLEnv();
    // 主カメラは y >= 0、カスケードは y >= -10。(0, 5) は主カメラに、(0, -5) は影にだけ入る
    const buffer = createPlacedBuffer( glenv, [ [ 0, 5 ], [ 0, -5 ] ] );
    buffer.setLevels( FADE_ERRORS, [ 1, 1, 1 ] );
    const pack = ( cx, frame ) => buffer.pack( cx, 0, 0, IDENTITY, twoViews(), 0b11, HALF_METER, true, 0, { ...LOD, frame, fade_frames: 4 } );
    pack( 5.5, 1 );
    expect( pack( 15.5, 2 ) ).toBe( true );
    expect( [ 0, 1 ].map( l => [ buffer.bucketFadeCount( l ), buffer.bucketCount( l ), buffer.bucketShadowCount( l ) ] ) )
        .toEqual( [ [ 1, 0, 0 ], [ 0, 1, 2 ] ] );
    expect( fadeRecords( buffer ).map( r => [ r.bucket, r.out, r.x ] ) ).toEqual( [ [ 0, true, 0 ], [ 1, false, 0 ] ] );
    const f = new Float32Array( buffer._packed_u32.buffer );
    expect( f[( buffer._bucket_offsets[0] - 1 ) * FLOATS + 7] ).toBe( 5 );

    // 主描画は lead 個前から描き、ピックと影はレベルの範囲の先頭から描く
    const rowOffset = ( bucket, lead ) => buffer.vertexBinding( bucket, lead ).byte_offset / STRIDE;
    expect( [ rowOffset( 0, 1 ), rowOffset( 1, 0 ) ] ).toEqual( [ buffer._bucket_offsets[0] - 1, buffer._bucket_offsets[1] ] );

    // 部品の無いレベルから切り替えたときも、部品の無いレベルへ切り替えたときも、部品のある側だけを描く
    const empty = createLinedBuffer( glenv, [ 0 ] );
    empty.setLevels( FADE_ERRORS, [ 1, 1, 0 ] );
    packFade( empty, 15.5, 1 );
    packFade( empty, 1000, 2 );
    // 部品の無い最も粗いレベルに確実に入るので、画面誤差を求めない近道で捨てた
    expect( [ readLevels( empty ), empty._errors[0] ] ).toEqual( [ [ 2 ], -Infinity ] );
    expect( fadeRecords( empty ).map( r => [ r.bucket, r.out, r.fade ] ) ).toEqual( [ [ 1, true, -Math.fround( 1 / 4 ) ] ] );
    // 近道で求めなかった画面誤差も、読み出しと同じ値を書く
    expect( fadeRecords( empty )[0].error ).toBe( empty.readScreenErrors( 0, new Float32Array( 1 ) )[0] );
    expect( Number.isFinite( fadeRecords( empty )[0].error ) ).toBe( true );
    packFade( empty, 15.5, 10 );
    expect( fadeRecords( empty ).map( r => [ r.bucket, r.out, r.fade ] ) ).toEqual( [ [ 1, false, Math.fround( 1 / 4 ) ] ] );
} );


test( "an instance drawn only into a shadow cascade does not fade from that level when it enters the main view", () => {
    const { glenv } = createGLEnv();
    // カスケードは y >= -10。主カメラは y >= main_y で、(0, 5) は主カメラに入り続け、(0, -5) は影だけから主カメラにも入る
    const views = main_y => {
        const v = twoViews();
        v.planes.set( [ 0, 1, 0, -main_y ], 0 );
        return v;
    };
    const buffer = createPlacedBuffer( glenv, [ [ 0, 5 ], [ 0, -5 ] ] );
    buffer.setLevels( FADE_ERRORS, [ 1, 1, 1 ] );
    const pack = ( cx, main_y, frame ) => buffer.pack( cx, 0, 0, IDENTITY, views( main_y ), 0b11, HALF_METER, true, 0, { ...LOD, frame, fade_frames: 4 } );
    pack( 5.5, 0, 1 );
    expect( Array.from( buffer.readViewMasks( 0, new Uint8Array( 2 ) ) ) ).toEqual( [ 0b11, 0b10 ] );
    expect( readLevels( buffer ) ).toEqual( [ 0, 0 ] );
    // 2 つともレベル 0 から 1 へ移る。主カメラに描いていた 0 番だけがレベル 0 からフェードする
    pack( 15.5, -10, 2 );
    const quarter = Math.fround( 1 / 4 );
    expect( buffer.bucketFadeCount( 0 ) ).toBe( 1 );
    expect( fadeRecords( buffer ).map( r => [ r.bucket, r.out, r.fade ] ) ).toEqual( [ [ 0, true, -quarter ], [ 1, false, quarter ], [ 1, false, 0 ] ] );
} );


test( "the packed storage and the level VBOs grow past the capacity while every instance fades", () => {
    const { stub, glenv } = createGLEnv();
    const buffer = createLinedBuffer( glenv, [ 0, 0, 0 ] );
    buffer.setLevels( FADE_ERRORS, [ 1, 1, 1 ] );
    packFade( buffer, 5.5, 1 );
    expect( buffer._packed_u32.length ).toBe( 3 * FLOATS );
    const old_vbos = buffer._bucket_vbos.map( vbo => vbo.handle );
    stub.clear();
    packFade( buffer, 15.5, 2 );
    expect( buffer._packed_u32.length ).toBe( 6 * FLOATS );
    expect( stub.of( "bufferData" ).map( c => c.args[1] ) ).toEqual( [ 6 * STRIDE, 6 * STRIDE ] );
    // 大きさは作り直すときに決まるので、前の 2 本は消してから作る
    expect( stub.of( "deleteBuffer" ).map( c => c.args[0] ) ).toEqual( old_vbos );
    expect( subDataUploads( stub ).map( u => u.length ) ).toEqual( [ 6 * STRIDE ] );
    expect( fadeRecords( buffer ).map( r => [ r.bucket, r.out ] ) ).toEqual( [ [ 0, true ], [ 0, true ], [ 0, true ], [ 1, false ], [ 1, false ], [ 1, false ] ] );
} );


test( "the triangle histogram counts a fading instance at its new level only", () => {
    const { glenv } = createGLEnv();
    const triangles = fade_frames => {
        const buffer = createLinedBuffer( glenv, [ 0, 3 ] );
        buffer.setLevels( FADE_ERRORS, [ 1, 1, 1 ] );
        const histogram = new LodHistogram();
        const at = ( cx, frame ) => {
            histogram.begin( 1 );
            packFade( buffer, cx, frame, fade_frames, { histogram, costs: [ 300, 80, 12 ] } );
            return Array.from( { length: 65 }, ( _, k ) => histogram.trianglesAt( k ) );
        };
        at( 5.5, 1 );
        return at( 15.5, 2 );
    };
    const faded = triangles( 4 );
    expect( faded ).toEqual( triangles( 0 ) );
    // 2 つともレベル 1 を選び、許容値を上げるとレベル 2 へ移る
    expect( faded[0] ).toBe( 160 );
} );



test( "the level and the fade share the third LOD float as 4 level + 2 + fade, with the fade on a 1/1024 grid so both sides decode to exact opposites", () => {
    for ( const level of [ 0, 1, 7, 126 ] ) {
        for ( const fade of [ 0, 1 / 12, 0.5, 11 / 12, 1, -1 / 12, -1, 1 / 3000 ] ) {
            const code = Math.fround( encodeLevelFade( level, fade ) );
            // model.vert の戻し方 (int( z ) / 4 と z − (4 · level + 2))
            const decoded_level = Math.trunc( Math.trunc( code ) / 4 );
            const decoded_fade = Math.fround( code - ( 4 * decoded_level + 2 ) );
            expect( decoded_level ).toBe( level );
            expect( Math.abs( decoded_fade - fade ) ).toBeLessThanOrEqual( 0.5 / 1024 + ( fade === 1 / 3000 ? 1 / 1024 : 0 ) );
            expect( Math.sign( decoded_fade ) ).toBe( Math.sign( fade ) );
            // 同じ |fade| の切り替えの前と後は符号だけが違う値に戻る
            const other = Math.fround( encodeLevelFade( 3, -fade ) );
            expect( Math.fround( other - ( 4 * Math.trunc( Math.trunc( other ) / 4 ) + 2 ) ) ).toBe( -decoded_fade + 0 );
        }
    }
} );



test( "an instance that was outside every view does not fade from the level it kept while it was outside", () => {
    const { glenv } = createGLEnv();
    // 主カメラもカスケードも y >= limit。(0, 5) は limit 0 で入り、limit 10 で外れる
    const views = limit => {
        const v = twoViews();
        v.planes.set( [ 0, 1, 0, -limit ], 0 );
        v.planes.set( [ 0, 1, 0, -limit ], v.offsets[1] * 4 );
        return v;
    };
    const buffer = createPlacedBuffer( glenv, [ [ 0, 5 ] ] );
    buffer.setLevels( FADE_ERRORS, [ 1, 1, 1 ] );
    const pack = ( cx, limit, frame ) => buffer.pack( cx, 0, 0, IDENTITY, views( limit ), 0b11, HALF_METER, true, 0, { ...LOD, frame, fade_frames: 4 } );
    pack( 5.5, 0, 1 );
    expect( readLevels( buffer ) ).toEqual( [ 0 ] );
    // 外れている間にカメラが遠ざかり、戻ったときはレベル 1 になる
    pack( 5.5, 10, 2 );
    expect( readLevels( buffer ) ).toEqual( [ -1 ] );
    pack( 15.5, 0, 3 );
    expect( readLevels( buffer ) ).toEqual( [ 1 ] );
    expect( fadeRecords( buffer ).map( r => [ r.bucket, r.out, r.fade ] ) ).toEqual( [ [ 1, false, 0 ] ] );

    // フェードの途中で外れるとフェードをやめる
    pack( 25.5, 0, 4 );
    expect( fadeRecords( buffer ).map( r => [ r.bucket, r.out ] ) ).toEqual( [ [ 1, true ], [ 2, false ] ] );
    pack( 25.5, 10, 5 );
    pack( 25.5, 0, 6 );
    expect( fadeRecords( buffer ).map( r => [ r.bucket, r.out, r.fade ] ) ).toEqual( [ [ 2, false, 0 ] ] );
} );
