import GLEnv from "./GLEnv";
import Mesh from "./Mesh";
import type Scene from "./Scene";


/**
 * プリミティブメッシュ生成ファクトリ
 *
 * {@link Scene.createBoxMesh} などの実装。頂点フォーマットは位置 + 法線 + テクスチャ座標 (`PNT`)、
 * 単位はメートル。ジオメトリ形状および既定値は Three.js の同名 Geometry に準拠する。
 * UV マッピングおよびシームの配置も Three.js と同一であり、`v = 1` が画像の上端に対応する
 * ({@link Scene.createTexture} の `flip_y` 既定値 `true` を前提とする)。
 *
 * @internal
 */


/**
 * 直方体メッシュを生成 (Three.js の BoxGeometry 相当)
 */
export function createBoxMesh( glenv: GLEnv, options: Scene.BoxMeshOption = {} ): Mesh
{
    const width  = options.width  ?? 1.0;
    const height = options.height ?? 1.0;
    const depth  = options.depth  ?? 1.0;

    // [法線, 接線, 従法線, [u 軸, u 符号, v 軸, v 符号]]。接線 × 従法線 = 法線 (外向き CCW)
    // テクスチャ座標は面ごとの向きを Three.js の BoxGeometry に合わせる
    const faces: [number[], number[], number[], number[]][] = [
        [[ 1, 0, 0], [0, 1, 0], [0, 0, 1], [2, -1, 1,  1]],
        [[-1, 0, 0], [0, 0, 1], [0, 1, 0], [2,  1, 1,  1]],
        [[ 0, 1, 0], [0, 0, 1], [1, 0, 0], [0,  1, 2, -1]],
        [[ 0,-1, 0], [1, 0, 0], [0, 0, 1], [0,  1, 2,  1]],
        [[ 0, 0, 1], [1, 0, 0], [0, 1, 0], [0,  1, 1,  1]],
        [[ 0, 0,-1], [0, 1, 0], [1, 0, 0], [0, -1, 1,  1]],
    ];
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    const half = [width / 2, height / 2, depth / 2];

    const vertices: number[] = [];
    const indices:  number[] = [];

    for ( const [n, t, b, [ua, us, va, vs]] of faces ) {
        const base = vertices.length / 8;
        for ( const [s, r] of corners ) {
            const c = [0, 1, 2].map( k => n[k] + s * t[k] + r * b[k] );
            vertices.push( c[0] * half[0], c[1] * half[1], c[2] * half[2], n[0], n[1], n[2],
                           0.5 + 0.5 * us * c[ua], 0.5 + 0.5 * vs * c[va] );
        }
        indices.push( base, base + 1, base + 2, base, base + 2, base + 3 );
    }

    return createPNTMesh( glenv, vertices, indices );
}


/**
 * 平面メッシュを生成 (Three.js の PlaneGeometry 相当。XY 平面、法線 +Z)
 */
export function createPlaneMesh( glenv: GLEnv, options: Scene.PlaneMeshOption = {} ): Mesh
{
    const width  = options.width  ?? 1.0;
    const height = options.height ?? 1.0;

    const hw = width / 2;
    const hh = height / 2;

    const vertices = [
        -hw, -hh, 0,  0, 0, 1,  0, 0,
         hw, -hh, 0,  0, 0, 1,  1, 0,
         hw,  hh, 0,  0, 0, 1,  1, 1,
        -hw,  hh, 0,  0, 0, 1,  0, 1,
    ];
    const indices = [0, 1, 2, 0, 2, 3];

    return createPNTMesh( glenv, vertices, indices );
}


/**
 * 球メッシュを生成 (Three.js の SphereGeometry 相当。Y 軸が極)
 */
export function createSphereMesh( glenv: GLEnv, options: Scene.SphereMeshOption = {} ): Mesh
{
    const radius = options.radius ?? 1.0;
    const ws     = options.width_segments  ?? 32;
    const hs     = options.height_segments ?? 16;

    const vertices: number[] = [];
    const indices:  number[] = [];

    for ( let iy = 0; iy <= hs; ++iy ) {
        // 極の頂点は三角形の中心に u をずらす (Three.js と同じ)
        const u_offset = iy === 0 ? 0.5 / ws : iy === hs ? -0.5 / ws : 0;
        const theta = ( iy / hs ) * Math.PI;
        const sin_t = Math.sin( theta );
        const cos_t = Math.cos( theta );
        for ( let ix = 0; ix <= ws; ++ix ) {
            const phi = ( ix / ws ) * 2 * Math.PI;
            const nx = -Math.cos( phi ) * sin_t;
            const ny = cos_t;
            const nz = Math.sin( phi ) * sin_t;
            vertices.push( radius * nx, radius * ny, radius * nz, nx, ny, nz,
                           ix / ws + u_offset, 1 - iy / hs );
        }
    }

    for ( let iy = 0; iy < hs; ++iy ) {
        for ( let ix = 0; ix < ws; ++ix ) {
            const a = iy * ( ws + 1 ) + ix + 1;
            const b = iy * ( ws + 1 ) + ix;
            const c = ( iy + 1 ) * ( ws + 1 ) + ix;
            const d = ( iy + 1 ) * ( ws + 1 ) + ix + 1;
            if ( iy !== 0 )      indices.push( a, b, d );
            if ( iy !== hs - 1 ) indices.push( b, c, d );
        }
    }

    return createPNTMesh( glenv, vertices, indices );
}


/**
 * 円柱メッシュを生成 (Three.js の CylinderGeometry 相当。軸は Y 軸)
 */
export function createCylinderMesh( glenv: GLEnv, options: Scene.CylinderMeshOption = {} ): Mesh
{
    const radius_top    = options.radius_top    ?? 1.0;
    const radius_bottom = options.radius_bottom ?? 1.0;
    const height        = options.height        ?? 1.0;
    const rs            = options.radial_segments ?? 32;

    return createCylindricalMesh( glenv, radius_top, radius_bottom, height, rs );
}


/**
 * 円錐メッシュを生成 (Three.js の ConeGeometry 相当。軸は Y 軸、頂点が +Y)
 */
export function createConeMesh( glenv: GLEnv, options: Scene.ConeMeshOption = {} ): Mesh
{
    const radius = options.radius ?? 1.0;
    const height = options.height ?? 1.0;
    const rs     = options.radial_segments ?? 32;

    return createCylindricalMesh( glenv, 0.0, radius, height, rs );
}


/**
 * トーラスメッシュを生成 (Three.js の TorusGeometry 相当。XY 平面、穴は Z 軸)
 */
export function createTorusMesh( glenv: GLEnv, options: Scene.TorusMeshOption = {} ): Mesh
{
    const radius = options.radius ?? 1.0;
    const tube   = options.tube   ?? 0.4;
    const rs     = options.radial_segments  ?? 12;
    const ts     = options.tubular_segments ?? 48;

    const vertices: number[] = [];
    const indices:  number[] = [];

    for ( let j = 0; j <= rs; ++j ) {
        const v = ( j / rs ) * 2 * Math.PI;
        for ( let i = 0; i <= ts; ++i ) {
            const u = ( i / ts ) * 2 * Math.PI;
            const cx = radius * Math.cos( u );
            const cy = radius * Math.sin( u );
            const x = ( radius + tube * Math.cos( v ) ) * Math.cos( u );
            const y = ( radius + tube * Math.cos( v ) ) * Math.sin( u );
            const z = tube * Math.sin( v );
            const nx = ( x - cx ) / tube;
            const ny = ( y - cy ) / tube;
            const nz = z / tube;
            vertices.push( x, y, z, nx, ny, nz, i / ts, j / rs );
        }
    }

    for ( let j = 1; j <= rs; ++j ) {
        for ( let i = 1; i <= ts; ++i ) {
            const a = ( ts + 1 ) * j + i - 1;
            const b = ( ts + 1 ) * ( j - 1 ) + i - 1;
            const c = ( ts + 1 ) * ( j - 1 ) + i;
            const d = ( ts + 1 ) * j + i;
            indices.push( a, b, d, b, c, d );
        }
    }

    return createPNTMesh( glenv, vertices, indices );
}


/**
 * 円柱状メッシュ (胴体 + 半径が正の側の蓋) を生成
 */
function createCylindricalMesh( glenv: GLEnv, radius_top: number, radius_bottom: number,
                                height: number, rs: number ): Mesh
{
    const vertices: number[] = [];
    const indices:  number[] = [];
    const half_height = height / 2;

    // 胴体 (iy = 0 が上端、1 が下端)
    const slope = ( radius_bottom - radius_top ) / height;
    for ( let iy = 0; iy <= 1; ++iy ) {
        const radius = iy * ( radius_bottom - radius_top ) + radius_top;
        const y = -iy * height + half_height;
        for ( let ix = 0; ix <= rs; ++ix ) {
            const theta = ( ix / rs ) * 2 * Math.PI;
            const sin_t = Math.sin( theta );
            const cos_t = Math.cos( theta );
            const nlen = Math.hypot( 1.0, slope );
            vertices.push( radius * sin_t, y, radius * cos_t,
                           sin_t / nlen, slope / nlen, cos_t / nlen,
                           ix / rs, 1 - iy );
        }
    }
    for ( let ix = 0; ix < rs; ++ix ) {
        const a = ix;
        const b = ix + rs + 1;
        const c = ix + rs + 2;
        const d = ix + 1;
        indices.push( a, b, d, b, c, d );
    }

    // 蓋 (半径 0 の側には作らない)
    addCap( vertices, indices, radius_top,     half_height, rs, true );
    addCap( vertices, indices, radius_bottom, -half_height, rs, false );

    return createPNTMesh( glenv, vertices, indices );
}


/**
 * 円柱状メッシュの蓋を追加 (radius が 0 なら何もしない)
 */
function addCap( vertices: number[], indices: number[],
                 radius: number, y: number, rs: number, top: boolean ): void
{
    if ( radius <= 0.0 ) {
        return;
    }

    const ny = top ? 1 : -1;
    const center = vertices.length / 8;
    vertices.push( 0, y, 0, 0, ny, 0, 0.5, 0.5 );

    const ring = vertices.length / 8;
    for ( let ix = 0; ix <= rs; ++ix ) {
        const theta = ( ix / rs ) * 2 * Math.PI;
        vertices.push( radius * Math.sin( theta ), y, radius * Math.cos( theta ), 0, ny, 0,
                       0.5 + 0.5 * Math.cos( theta ), 0.5 + 0.5 * ny * Math.sin( theta ) );
    }
    for ( let ix = 0; ix < rs; ++ix ) {
        if ( top ) {
            indices.push( ring + ix, ring + ix + 1, center );
        }
        else {
            indices.push( ring + ix + 1, ring + ix, center );
        }
    }
}


/**
 * PNT 頂点配列から Mesh を生成
 */
function createPNTMesh( glenv: GLEnv, vertices: number[], indices: number[] ): Mesh
{
    return new Mesh( glenv, { vtype: "PNT", vertices, indices, compute_bounding_sphere: true } );
}
