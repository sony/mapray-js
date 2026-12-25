// 描き直さないときは数を 0 にし、splat の描画先に前のフレームの絵を残す。
// u_gated の並び: [0..3] splat の描画 (頂点数, splat 数, 0, 0)、[4..7] クリア (頂点数, 1, 0, 0)。

fn write_args( redraw : bool )
{
    u_gated[0] = 4u;
    u_gated[1] = select( 0u, u_args[5], redraw );
    u_gated[2] = 0u;
    u_gated[3] = 0u;
    u_gated[4] = select( 0u, 3u, redraw );
    u_gated[5] = 1u;
    u_gated[6] = 0u;
    u_gated[7] = 0u;
    u_changed[0] = 0u;
}

@compute @workgroup_size(1)
fn gate()
{
    write_args( u_changed[0] != 0u );
}

@compute @workgroup_size(1)
fn force()
{
    write_args( true );
}
