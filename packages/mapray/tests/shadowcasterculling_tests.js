/**
 * Unit tests for ShadowCasterCulling (CSM 影キャスタのカスケード錐台カリング)
 *
 * light clip (NDC) 空間での AABB / OBB 判定を検証する。
 * カスケード箱は NDC [-1,1]^3、光線は NDC +Z 方向に進む
 * (near=-1 が光源側、far=+1 が受光側)。判定は X/Y は箱範囲そのまま、
 * Z は光源側に開放した錐台で行う。
 *
 * WebGL 非依存の純粋な数値処理なのでモックは不要。
 * 実コンパイル後 (build-devel) の dist/es/ShadowCasterCulling.js を import すること。
 */
import ShadowCasterCulling from "../dist/es/ShadowCasterCulling";
import GeoMath from "../dist/es/GeoMath";

const { aabbAffectsCascade, obbAffectsCascade } = ShadowCasterCulling;


/**
 * LightShadow._setOrtho と同じ glOrtho 形式 (列優先, z_ndc ∈ [-1,1]) の
 * 正射影行列を構築する。
 */
function makeOrtho( left, right, bottom, top, nearVal, farVal ) {
    const dst = GeoMath.createMatrix();
    const inv_rl = 1.0 / ( right - left );
    const inv_tb = 1.0 / ( top - bottom );
    const inv_fn = 1.0 / ( farVal - nearVal );
    dst[ 0] = 2.0 * inv_rl; dst[ 1] = 0;            dst[ 2] = 0;             dst[ 3] = 0;
    dst[ 4] = 0;            dst[ 5] = 2.0 * inv_tb; dst[ 6] = 0;             dst[ 7] = 0;
    dst[ 8] = 0;            dst[ 9] = 0;            dst[10] = -2.0 * inv_fn; dst[11] = 0;
    dst[12] = -(right + left) * inv_rl;
    dst[13] = -(top + bottom) * inv_tb;
    dst[14] = -(farVal + nearVal) * inv_fn;
    dst[15] = 1;
    return dst;
}


/**
 * テスト用の代表的な to_clip:
 *   ライトは真下向き (GOCS -Z 方向)、光カメラは原点で -Z を向く (view = identity)。
 *   ortho 箱は X ∈ [-100,100], Y ∈ [-100,100], カメラ距離 (= -z) ∈ [10, 200]。
 *   つまりカスケード箱はワールドで z ∈ [-200, -10]、
 *   光源側 (上方, z > -10) が NDC z < -1、受光側 (下方, z < -200) が NDC z > +1。
 */
function makeDownwardToClip() {
    return makeOrtho( -100, 100, -100, 100, 10, 200 );
}


// ──────────────────────────────────────────────
// 1. AABB: 基本の内外判定
// ──────────────────────────────────────────────

test( "aabbAffectsCascade keeps an AABB inside the cascade box", () => {
    const m = makeDownwardToClip();
    expect( aabbAffectsCascade( m, 0, 0, -100, 5, 5, 5 ) ).toBe( true );
} );


test( "aabbAffectsCascade culls an AABB outside the box in X", () => {
    const m = makeDownwardToClip();
    expect( aabbAffectsCascade( m,  200, 0, -100, 5, 5, 5 ) ).toBe( false );
    expect( aabbAffectsCascade( m, -200, 0, -100, 5, 5, 5 ) ).toBe( false );
} );


test( "aabbAffectsCascade culls an AABB outside the box in Y", () => {
    const m = makeDownwardToClip();
    expect( aabbAffectsCascade( m, 0,  150, -100, 5, 5, 5 ) ).toBe( false );
    expect( aabbAffectsCascade( m, 0, -150, -100, 5, 5, 5 ) ).toBe( false );
} );


test( "aabbAffectsCascade keeps an AABB straddling an X or Y edge of the box", () => {
    const m = makeDownwardToClip();
    // 箱の X 端 (world x=100) をまたぐ
    expect( aabbAffectsCascade( m, 100, 0, -100, 5, 5, 5 ) ).toBe( true );
    // 端の外側でも extent が届けば残す
    expect( aabbAffectsCascade( m, 104, 0, -100, 5, 5, 5 ) ).toBe( true );
    // extent が届かなければカリング
    expect( aabbAffectsCascade( m, 106, 0, -100, 5, 5, 5 ) ).toBe( false );
} );


// ──────────────────────────────────────────────
// 2. AABB: Z (光方向) の開放と受光側カリング
// ──────────────────────────────────────────────

test( "aabbAffectsCascade keeps an AABB on the light side of the box", () => {
    const m = makeDownwardToClip();
    // 箱の上方 (光源側, world z=0 > -10)。NDC z < -1 だが箱内に影を落とすので残す
    expect( aabbAffectsCascade( m, 0, 0, 0, 5, 5, 5 ) ).toBe( true );
    // はるか光源側 (world z=+10000) でも残す (Z は光源側に無限開放)
    expect( aabbAffectsCascade( m, 0, 0, 10000, 5, 5, 5 ) ).toBe( true );
} );


test( "aabbAffectsCascade culls an AABB beyond the receiver side of the box", () => {
    const m = makeDownwardToClip();
    // 箱の下方 (受光側, world z=-300 < -200)。影は箱に届かないのでカリング
    expect( aabbAffectsCascade( m, 0, 0, -300, 5, 5, 5 ) ).toBe( false );
} );


test( "aabbAffectsCascade keeps an AABB straddling the far plane", () => {
    const m = makeDownwardToClip();
    // 受光側の境界 (world z=-200) をまたぐものは残す
    expect( aabbAffectsCascade( m, 0, 0, -200, 5, 5, 20 ) ).toBe( true );
} );


test( "aabbAffectsCascade culls an AABB on the light side but outside the box in X or Y", () => {
    const m = makeDownwardToClip();
    // 光源側でも X/Y が箱範囲外なら影は箱に入らない (平行光)
    expect( aabbAffectsCascade( m, 300, 0, 0, 5, 5, 5 ) ).toBe( false );
} );


// ──────────────────────────────────────────────
// 3. AABB: 斜めライト (lookat による実形の view) との合成
// ──────────────────────────────────────────────

/**
 * LightShadow._buildCascade と同様に lookat → inverse_A で光 view を作り、
 * ortho と合成した to_clip を返す。ライト方向は (1,0,-1)/√2 (斜め 45°)。
 * 光カメラは原点、箱はカメラ距離 [10, 200] × XY [-100,100]。
 */
function makeObliqueToClip() {
    const eye    = GeoMath.createVector3( [ 0, 0, 0 ] );
    const dirlen = Math.sqrt( 2 );
    const center = GeoMath.createVector3( [ 1 / dirlen, 0, -1 / dirlen ] );
    const up     = GeoMath.createVector3( [ 0, 1, 0 ] );
    const cam_to_world = GeoMath.lookat_matrix( eye, center, up, GeoMath.createMatrix() );
    const view   = GeoMath.inverse_A( cam_to_world, GeoMath.createMatrix() );
    const proj   = makeOrtho( -100, 100, -100, 100, 10, 200 );
    return GeoMath.mul_GA( proj, view, GeoMath.createMatrix() );
}


test( "aabbAffectsCascade keeps an AABB upstream along an oblique light ray", () => {
    const m = makeObliqueToClip();
    const s = 100 / Math.sqrt( 2 );
    // 光線上 (カメラ距離 100) の点は箱内
    expect( aabbAffectsCascade( m, s, 0, -s, 1, 1, 1 ) ).toBe( true );
    // 同じ光線の上流 (光源側, カメラ距離 -100)。箱外だが影を落とすので残す
    expect( aabbAffectsCascade( m, -s, 0, s, 1, 1, 1 ) ).toBe( true );
} );


test( "aabbAffectsCascade culls an AABB downstream along an oblique light ray", () => {
    const m = makeObliqueToClip();
    const s = 300 / Math.sqrt( 2 );
    // 同じ光線の下流 (受光側, カメラ距離 300 > 200)。影は箱に届かない
    expect( aabbAffectsCascade( m, s, 0, -s, 1, 1, 1 ) ).toBe( false );
} );


test( "aabbAffectsCascade culls an AABB offset perpendicular to an oblique light ray", () => {
    const m = makeObliqueToClip();
    // 光線に垂直な方向 (光 view の X 軸 ≒ (1,0,1)/√2) に箱幅 100 を超えて外す
    const t = 150 / Math.sqrt( 2 );
    expect( aabbAffectsCascade( m, 100 / Math.sqrt( 2 ) + t, 0, -100 / Math.sqrt( 2 ) + t, 1, 1, 1 ) ).toBe( false );
} );


// ──────────────────────────────────────────────
// 4. OBB 判定
// ──────────────────────────────────────────────

test( "obbAffectsCascade keeps an OBB inside the cascade box", () => {
    const m = makeDownwardToClip();
    const h0 = [ 5, 0, 0 ];
    const h1 = [ 0, 5, 0 ];
    const h2 = [ 0, 0, 5 ];
    expect( obbAffectsCascade( m, 0, 0, -100, h0, h1, h2 ) ).toBe( true );
} );


test( "obbAffectsCascade keeps an OBB only while its half vector reaches into the box", () => {
    const m = makeDownwardToClip();
    // 中心 x=150: 半分ベクトルが x に 60 届けば残る (150-60=90 < 100)
    expect( obbAffectsCascade( m, 150, 0, -100, [ 60, 0, 0 ], [ 0, 1, 0 ], [ 0, 0, 1 ] ) ).toBe( true );
    // 30 しか届かなければカリング (150-30=120 > 100)
    expect( obbAffectsCascade( m, 150, 0, -100, [ 30, 0, 0 ], [ 0, 1, 0 ], [ 0, 0, 1 ] ) ).toBe( false );
} );


test( "obbAffectsCascade projects the half vectors of a rotated OBB conservatively", () => {
    const m = makeDownwardToClip();
    // XY 平面内 45° 回転した箱: 対角半径は 40/√2 × 2 方向 → x 投影は 40√2 ≈ 56.6
    const c = 40 / Math.sqrt( 2 );
    const h0 = [ c,  c, 0 ];
    const h1 = [ -c, c, 0 ];
    const h2 = [ 0, 0, 5 ];
    // 中心 x=150 → 150 - 56.6 = 93.4 < 100 なので残す
    expect( obbAffectsCascade( m, 150, 0, -100, h0, h1, h2 ) ).toBe( true );
    // 中心 x=160 → 160 - 56.6 = 103.4 > 100 なのでカリング
    expect( obbAffectsCascade( m, 160, 0, -100, h0, h1, h2 ) ).toBe( false );
} );


test( "obbAffectsCascade keeps an OBB on the light side and culls one beyond the receiver side", () => {
    const m = makeDownwardToClip();
    const h0 = [ 5, 0, 0 ];
    const h1 = [ 0, 5, 0 ];
    const h2 = [ 0, 0, 5 ];
    // 光源側 (上方) は開放
    expect( obbAffectsCascade( m, 0, 0, 5000, h0, h1, h2 ) ).toBe( true );
    // 受光側 (下方) はカリング
    expect( obbAffectsCascade( m, 0, 0, -300, h0, h1, h2 ) ).toBe( false );
} );


// ---- expandCasterVolume: 画面外のキャスタまで拾う体積 ----

const { expandCasterVolume } = ShadowCasterCulling;
const R2 = Math.SQRT1_2;

/** 対角 90° の視錐台 (near 1, far 100)。平面は [near, far, left, right, bottom, top]、内向き法線 */
function makeFrustumPlanes() {
    return [
        [ 0, 0, -1, -1 ],
        [ 0, 0,  1, 100 ],
        [  R2, 0, -R2, 0 ],
        [ -R2, 0, -R2, 0 ],
        [ 0,  R2, -R2, 0 ],
        [ 0, -R2, -R2, 0 ],
    ];
}

const makeDst = () => Array.from( { length: 6 }, () => GeoMath.createVector4() );

const inside = ( planes, p ) => planes.every( q => q[0]*p[0] + q[1]*p[1] + q[2]*p[2] + q[3] >= 0 );


test( "expandCasterVolume extends only the faces facing away from the light", () => {
    const src = makeFrustumPlanes();
    // 光源は +X 側、高度 45° → 押し出し = 高さ 100 m
    const dst = expandCasterVolume( src, 1000, [ 1, 0, 0 ], Math.sin( Math.PI / 4 ), 100, makeDst() );
    // 右面 (光源の反対側へ押し出される) の外にあった点が入る
    expect( inside( src, [ 50, 0, -10 ] ) ).toBe( false );
    expect( inside( dst, [ 50, 0, -10 ] ) ).toBe( true );
    expect( inside( dst, [ 120, 0, -10 ] ) ).toBe( false );
    // 左面 (光源側) は動かない
    expect( inside( dst, [ -20, 0, -10 ] ) ).toBe( false );
    expect( Array.from( dst[2] ) ).toEqual( src[2] );
    // 近面は光に直交するので動かない
    expect( Array.from( dst[0] ) ).toEqual( src[0] );
} );


test( "expandCasterVolume moves the far face out by the shadow distance", () => {
    const src = makeFrustumPlanes();
    const dst = expandCasterVolume( src, 1000, [ 0, 0, 1 ], 1, 100, makeDst() );
    expect( inside( src, [ 0, 0, -500 ] ) ).toBe( false );
    expect( inside( dst, [ 0, 0, -500 ] ) ).toBe( true );
    expect( inside( dst, [ 0, 0, -1100 ] ) ).toBe( false );
} );


test( "expandCasterVolume clamps the sweep to the shadow distance for a low or set sun", () => {
    const src = makeFrustumPlanes();
    // 高度 1° → 100 / tan(1°) ≈ 5,729 m だが上限 1000 m
    const low = expandCasterVolume( src, 1000, [ 1, 0, 0 ], Math.sin( Math.PI / 180 ), 100, makeDst() );
    expect( low[3][3] ).toBeCloseTo( 1000 * R2, 6 );
    // 沈んだ太陽も上限
    const set = expandCasterVolume( src, 1000, [ 1, 0, 0 ], -0.1, 100, makeDst() );
    expect( set[3][3] ).toBeCloseTo( 1000 * R2, 6 );
} );


test( "expandCasterVolume writes dst and leaves the source planes untouched", () => {
    const src = makeFrustumPlanes();
    const copy = src.map( p => [ ...p ] );
    const dst = makeDst();
    expect( expandCasterVolume( src, 1000, [ 0, 1, 0 ], 0.5, 100, dst ) ).toBe( dst );
    expect( src ).toEqual( copy );
} );
