// マウスピック用 ID 描画 (フラグメントシェーダ)

@fragment
fn main() -> @location(0) vec4<f32>
{
    return u_draw.u_rid;
}
