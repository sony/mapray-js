// 不変条件: 各三角形 t の provoking 頂点 (最後の頂点) の palette index が fid_indices[t] に一致する。
// 共有頂点で fid が衝突しても、巡回回転 (巻き順保持) か頂点複製で満たす
import { bakeProvokingFeatureIndex } from "../dist/es/B3dFeatureIndexBaker";

/** 全三角形で provoking 頂点が正しい fid を持つか */
function checkProvoking( res, fid_indices ) {
    const num_tri = res.indices.length / 3;
    for ( let t = 0; t < num_tri; ++t ) {
        const prov = res.indices[t * 3 + 2];
        expect( res.vertex_index[prov] ).toBe( fid_indices[t] );
    }
}

/** dup を元頂点へ写像。 */
function mapBack( vid, num_vertices, dup_source ) {
    return vid < num_vertices ? vid : dup_source[vid - num_vertices];
}

/** [x,y,z] が [a,b,c] の巡回回転か (巻き順保持の確認)。 */
function isCyclicRotation( out3, in3 ) {
    const rots = [
        [ in3[0], in3[1], in3[2] ],
        [ in3[1], in3[2], in3[0] ],
        [ in3[2], in3[0], in3[1] ],
    ];
    return rots.some( r => r[0] === out3[0] && r[1] === out3[1] && r[2] === out3[2] );
}

/** 出力三角形が (dup を元へ戻すと) 入力三角形の巡回回転であること。 */
function checkWinding( res, triangles, num_vertices ) {
    const num_tri = triangles.length / 3;
    for ( let t = 0; t < num_tri; ++t ) {
        const out3 = [
            mapBack( res.indices[t * 3],     num_vertices, res.dup_source ),
            mapBack( res.indices[t * 3 + 1], num_vertices, res.dup_source ),
            mapBack( res.indices[t * 3 + 2], num_vertices, res.dup_source ),
        ];
        const in3 = [ triangles[t * 3], triangles[t * 3 + 1], triangles[t * 3 + 2] ];
        expect( isCyclicRotation( out3, in3 ) ).toBe( true );
    }
}


test( "the baker puts each triangle's fid on its provoking vertex without rotation or duplication when no vertex is shared", () => {
    const triangles = [ 0, 1, 2,  3, 4, 5 ];
    const fids = [ 0, 1 ];
    const res = bakeProvokingFeatureIndex( triangles, fids, 6 );
    checkProvoking( res, fids );
    checkWinding( res, triangles, 6 );
    expect( res.dup_source.length ).toBe( 0 );
    expect( res.vertex_index.length ).toBe( 6 );
} );


test( "the baker resolves shared vertices with the same fid without duplication", () => {
    // 辺 (1,2) を共有する 2 三角形、両方 fid 0
    const triangles = [ 0, 1, 2,  2, 1, 3 ];
    const fids = [ 0, 0 ];
    const res = bakeProvokingFeatureIndex( triangles, fids, 4 );
    checkProvoking( res, fids );
    checkWinding( res, triangles, 4 );
    expect( res.dup_source.length ).toBe( 0 );
} );


test( "the baker resolves a provoking vertex conflict by rotating the triangle without duplication", () => {
    // 両三角形とも元は頂点 2 が provoking だが fid が異なる → 回転で別頂点を provoking に
    const triangles = [ 0, 1, 2,  3, 4, 2 ];
    const fids = [ 0, 1 ];
    const res = bakeProvokingFeatureIndex( triangles, fids, 5 );
    checkProvoking( res, fids );
    checkWinding( res, triangles, 5 );
    expect( res.dup_source.length ).toBe( 0 );
} );


test( "the baker duplicates a vertex when all three vertices are taken by other fids", () => {
    // 3 頂点 [0,1,2] を共有する 4 三角形、fid 全て異なる → 4 個目は複製が要る
    const triangles = [ 0, 1, 2,  1, 2, 0,  2, 0, 1,  0, 1, 2 ];
    const fids = [ 0, 1, 2, 3 ];
    const num_vertices = 3;
    const res = bakeProvokingFeatureIndex( triangles, fids, num_vertices );
    checkProvoking( res, fids );
    checkWinding( res, triangles, num_vertices );
    expect( res.dup_source.length ).toBeGreaterThanOrEqual( 1 );
    for ( const src of res.dup_source ) {
        expect( src ).toBeGreaterThanOrEqual( 0 );
        expect( src ).toBeLessThan( num_vertices );
    }
    expect( res.vertex_index.length ).toBe( num_vertices + res.dup_source.length );
} );


test( "the baker keeps its invariants on random shared meshes", () => {
    // 決定的な擬似乱数には xorshift32 を使う。乗算 LCG は 2^53 を超えると頂点抽出が止まらなくなる。
    let seed = 12345 >>> 0;
    const rnd = ( n ) => {
        seed ^= seed << 13; seed >>>= 0;
        seed ^= seed >>> 17;
        seed ^= seed << 5;  seed >>>= 0;
        return seed % n;
    };

    for ( let iter = 0; iter < 200; ++iter ) {
        const num_vertices = 4 + rnd( 8 );      // 4..11 頂点を共有
        const num_tri = 3 + rnd( 20 );
        const triangles = [];
        const fids = [];
        for ( let t = 0; t < num_tri; ++t ) {
            // 3 つの異なる頂点を選ぶ
            let a = rnd( num_vertices ), b = rnd( num_vertices ), c = rnd( num_vertices );
            while ( b === a ) b = rnd( num_vertices );
            while ( c === a || c === b ) c = rnd( num_vertices );
            triangles.push( a, b, c );
            fids.push( rnd( 5 ) );               // fid は 0..4
        }
        const res = bakeProvokingFeatureIndex( triangles, fids, num_vertices );
        checkProvoking( res, fids );
        checkWinding( res, triangles, num_vertices );
    }
} );
