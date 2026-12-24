// ブロックの中の順位は、同じ桁の値を持つスレッドのビットマスクで数えるので、元の順が保たれる (安定)。
// 書き込み先の先頭は、桁の値の数を排他的に累積した u_hist。
// 値は前処理の書き込み先の番号で、1 回目は鍵の位置そのものなので読まずに作る。最後の回の鍵は誰も読まないので書かない。

var<workgroup> masks : array<atomic<u32>, 128>;


@compute @workgroup_size(256)
fn main( @builtin(local_invocation_id) lid : vec3<u32>,
         @builtin(workgroup_id)        wid : vec3<u32> )
{
    if ( lid.x < 128u ) {
        atomicStore( &masks[lid.x], 0u );
    }
    workgroupBarrier();

    let count = u_counter[0];
    let index = wid.x * 256u + lid.x;
    var key   = 0u;
    var digit = 0u;
    if ( index < count ) {
        key   = u_keys_in[index];
        digit = ( key >> u_sort.u_shift ) & 15u;
        atomicOr( &masks[digit * 8u + ( lid.x >> 5u )], 1u << ( lid.x & 31u ) );
    }
    workgroupBarrier();

    if ( index < count ) {
        let word = lid.x >> 5u;
        var rank = countOneBits( atomicLoad( &masks[digit * 8u + word] ) & ( ( 1u << ( lid.x & 31u ) ) - 1u ) );
        for ( var w = 0u; w < word; w = w + 1u ) {
            rank += countOneBits( atomicLoad( &masks[digit * 8u + w] ) );
        }
        let blocks = ( count + 255u ) / 256u;
        let at = u_hist[digit * blocks + wid.x] + rank;
        if ( u_sort.u_last == 0u ) {
            u_keys_out[at] = key;
        }
        var value = index;
        if ( u_sort.u_first == 0u ) {
            value = u_values_in[index];
        }
        u_values_out[at] = value;
    }
}
