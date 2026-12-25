// u_hist の排他的な累積和。段 l + 1 は段 l の 256 個ごとの合計で、scan_local が段の中を累積して合計を u_sums へ書き、
// 上の段を累積した後で scan_add が足し戻す。
// 長さはソートする数で変わるので、段ごとの長さを u_counter から求める。

var<workgroup> partial : array<u32, 256>;


fn level_length( level : u32 ) -> u32
{
    var length = 16u * ( ( u_counter[0] + 255u ) / 256u );
    for ( var l = 0u; l < level; l = l + 1u ) {
        length = ( length + 255u ) / 256u;
    }
    return length;
}


@compute @workgroup_size(256)
fn scan_local( @builtin(local_invocation_id) lid : vec3<u32>,
               @builtin(workgroup_id)        wid : vec3<u32> )
{
    let length = level_length( u_scan.u_level );
    let index  = wid.x * 256u + lid.x;
    var value  = 0u;
    if ( index < length ) {
        value = u_data[index];
    }
    partial[lid.x] = value;
    workgroupBarrier();

    for ( var offset = 1u; offset < 256u; offset = offset * 2u ) {
        var add = 0u;
        if ( lid.x >= offset ) {
            add = partial[lid.x - offset];
        }
        workgroupBarrier();
        partial[lid.x] += add;
        workgroupBarrier();
    }

    if ( index < length ) {
        u_data[index] = partial[lid.x] - value;
    }
    if ( lid.x == 255u ) {
        u_sums[wid.x] = partial[255];
    }
}


@compute @workgroup_size(256)
fn scan_add( @builtin(local_invocation_id) lid : vec3<u32>,
             @builtin(workgroup_id)        wid : vec3<u32> )
{
    let length = level_length( u_scan.u_level );
    let index  = wid.x * 256u + lid.x;
    if ( index < length ) {
        u_data[index] += u_sums[wid.x];
    }
}
