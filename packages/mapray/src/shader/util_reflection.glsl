// Portions derived from three.js CubeUV reflection shader utilities.
// See third_party/LICENSES.md for the MIT license notice.


#define cubeUV_minMipLevel MAPRAY_PMREM_LOD_MIN
#define cubeUV_minTileSize MAPRAY_PMREM_MIN_TILE_SIZE


vec2 bilinearCubeUV( vec3 direction, float mipInt ) {

    float face = getFace( direction );

    float filterInt = max( cubeUV_minMipLevel - mipInt, 0.0 );

    mipInt = max( mipInt, cubeUV_minMipLevel );

    float faceSize = exp2( mipInt );

    // 各面の外周 1 テクセルは隣の面の続きを描いた余白 (_createMesh)。uv の 0〜1 をその内側 [1, faceSize − 1] へ写す
    highp vec2 uv = getUV( direction, face ) * ( faceSize - 2.0 ) + 1.0;

    if ( face > 2.0 ) {

        uv.y += faceSize;

        face -= 3.0;

    }

    uv.x += face * faceSize;

    uv.x += filterInt * 3.0 * cubeUV_minTileSize;

    uv.y += 4.0 * ( exp2( CUBEUV_MAX_MIP ) - faceSize );

    uv.x *= CUBEUV_TEXEL_WIDTH;
    uv.y *= CUBEUV_TEXEL_HEIGHT;

    return uv;
}
