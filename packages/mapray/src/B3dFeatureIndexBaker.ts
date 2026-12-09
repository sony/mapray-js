/** {@link bakeProvokingFeatureIndex} の戻り値。 */
export interface BakeResult {
    /** 巻き順保持のまま回転・複製した新しい三角形インデックス列 (長さ = 元と同じ)。
     *  複製頂点は `num_vertices` 以降を指す。 */
    indices: Uint32Array;

    /** per-vertex の palette index (長さ = num_vertices + 複製数)。
     *  provoking 頂点以外の値は使われない (flat なので)。 */
    vertex_index: Uint32Array;

    /** 複製頂点の元頂点 ID。`dup_source[k]` = 頂点 `num_vertices + k` が複製した元の vid。
     *  呼び出し側が position 等をこの元頂点からコピーする。 */
    dup_source: Uint32Array;
}


/**
 * b3dtile の三角形ごとの feature パレットインデックスを、GPU の flat 補間で正しく引ける
 * per-vertex 属性へ焼き込む (provoking-vertex ベイク)。
 *
 * WebGL2 の flat 補間は三角形の**最後の頂点** (provoking vertex, LAST_VERTEX 規約) の値を
 * 使う。よって各三角形の最後の頂点にその三角形の palette index を載せる必要がある。
 * 頂点は複数三角形で共有されるため、単純に 3 頂点へ書くと共有頂点で「後勝ち上書き」が
 * 起き境界で誤る。ここでは:
 *
 *   1. 三角形の巻き順を保つ巡回回転で provoking 頂点を選び直し、
 *      「未割当 or 既に同じ index」の頂点を最後に置く。
 *   2. 3 頂点とも別 index で埋まっていて回転で解決できない三角形のみ、
 *      最後の頂点を複製して専用の provoking 頂点にする。
 *
 * 純粋関数 (配列 in → 配列 out)。頂点属性 (position/normal/texcoord) の複製は呼び出し側が
 * `dup_source` を見て行う。
 *
 * @param triangles  フラットな三角形インデックス列 (長さ = num_triangles * 3)
 * @param fid_indices  三角形ごとの palette index (長さ = num_triangles)
 * @param num_vertices  元の頂点数
 * @internal
 */
export function bakeProvokingFeatureIndex(
    triangles: ArrayLike<number>,
    fid_indices: ArrayLike<number>,
    num_vertices: number,
): BakeResult
{
    const num_tri = ( triangles.length / 3 ) | 0;
    const out_indices = new Uint32Array( num_tri * 3 );

    // 頂点 ID → 割り当て済み palette index (-1 = 未割当)。複製ぶんも伸ばせるよう配列で持つ。
    const assigned: number[] = new Array( num_vertices );
    for ( let i = 0; i < num_vertices; ++i ) {
        assigned[i] = -1;
    }
    const dup_source: number[] = [];

    for ( let t = 0; t < num_tri; ++t ) {
        const a = triangles[t * 3];
        const b = triangles[t * 3 + 1];
        const c = triangles[t * 3 + 2];
        const fid = fid_indices[t];

        // 巻き順を保つ巡回回転。provoking = 各回転の最後の頂点。
        //   [a,b,c] → prov c / [b,c,a] → prov a / [c,a,b] → prov b
        const rots: [ number, number, number ][] = [ [ a, b, c ], [ b, c, a ], [ c, a, b ] ];

        let chosen = -1;
        for ( let r = 0; r < 3; ++r ) {
            if ( assigned[ rots[r][2] ] === fid ) { chosen = r; break; }
        }
        if ( chosen < 0 ) {
            for ( let r = 0; r < 3; ++r ) {
                if ( assigned[ rots[r][2] ] === -1 ) { chosen = r; break; }
            }
            if ( chosen >= 0 ) {
                assigned[ rots[chosen][2] ] = fid;
            }
        }

        if ( chosen >= 0 ) {
            out_indices[t * 3]     = rots[chosen][0];
            out_indices[t * 3 + 1] = rots[chosen][1];
            out_indices[t * 3 + 2] = rots[chosen][2];
        }
        else {
            const nv = num_vertices + dup_source.length;
            dup_source.push( c );
            assigned[ nv ] = fid;
            out_indices[t * 3]     = a;
            out_indices[t * 3 + 1] = b;
            out_indices[t * 3 + 2] = nv;
        }
    }

    const total_vertices = num_vertices + dup_source.length;
    const vertex_index = new Uint32Array( total_vertices );
    for ( let i = 0; i < total_vertices; ++i ) {
        vertex_index[i] = assigned[i] < 0 ? 0 : assigned[i];
    }

    return {
        indices: out_indices,
        vertex_index,
        dup_source: Uint32Array.from( dup_source ),
    };
}
