// Portions derived from three.js CubeUV reflection shader utilities.
// See third_party/LICENSES.md for the MIT license notice.

// util_reflection.glsl の WGSL 実装。CUBEUV_* は ModelPipeline が前処理の定義で入れる。


#define cubeUV_minMipLevel MAPRAY_PMREM_LOD_MIN
#define cubeUV_minTileSize MAPRAY_PMREM_MIN_TILE_SIZE


fn bilinearCubeUV( direction : vec3<f32>, mipInt_in : f32 ) -> vec2<f32> {

    var mipInt = mipInt_in;

    var face = getFace( direction );

    let filterInt = max( cubeUV_minMipLevel - mipInt, 0.0 );

    mipInt = max( mipInt, cubeUV_minMipLevel );

    let faceSize = exp2( mipInt );

    // 各面の外周 1 テクセルは隣の面の続きを描いた余白 (_createMesh)。uv の 0〜1 をその内側 [1, faceSize − 1] へ変換する
    var uv = getUV( direction, face ) * ( faceSize - 2.0 ) + 1.0;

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
