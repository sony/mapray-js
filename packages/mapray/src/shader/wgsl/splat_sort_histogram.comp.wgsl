// 数は桁の値が外側・ブロックが内側に並ぶ (hist[digit × ブロック数 + block])。この並びを排他的に累積すると、
// 桁の値ごと・ブロックごとの書き込み先の先頭になる。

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
    if ( index < count ) {
        let digit = ( u_keys_in[index] >> u_sort.u_shift ) & 15u;
        atomicOr( &masks[digit * 8u + ( lid.x >> 5u )], 1u << ( lid.x & 31u ) );
    }
    workgroupBarrier();

    if ( lid.x < 16u ) {
        var n = 0u;
        for ( var w = 0u; w < 8u; w = w + 1u ) {
            n += countOneBits( atomicLoad( &masks[lid.x * 8u + w] ) );
        }
        let blocks = ( count + 255u ) / 256u;
        u_hist[lid.x * blocks + wid.x] = n;
    }
}
