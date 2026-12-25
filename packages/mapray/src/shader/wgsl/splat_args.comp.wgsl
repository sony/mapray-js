// 前処理は書き込み先のバッファの容量を超えても数えるので、ここで容量に切り詰め、以降のパスはその数を読む。
// u_args の並び: [0..2] ソートのディスパッチ、[4..7] 描画。

@compute @workgroup_size(1)
fn main()
{
    let count = min( u_counter[0], u_info.u_capacity );
    u_counter[0] = count;

    u_args[0] = ( count + 255u ) / 256u;
    u_args[1] = 1u;
    u_args[2] = 1u;
    u_args[3] = 0u;
    u_args[4] = 4u;
    u_args[5] = count;
    u_args[6] = 0u;
    u_args[7] = 0u;
}
