// 幅のある線分 (フラグメントシェーダ)
//
// line.frag の WGSL 実装。ピッキング時は RID を出力する。

@fragment
fn main(
#ifdef PATH
         @location(0) v_length : f32
#endif // PATH
       ) -> @location(0) vec4<f32>
{
#ifdef PATH
    if ( v_length < u_draw.u_lower_length || u_draw.u_upper_length < v_length ) {
        discard;
    }
#endif

#ifdef RID
    return u_draw.u_rid;
#else
    return vec4<f32>( u_draw.u_color.xyz * u_view.u_display_to_scene, u_draw.u_color.w * u_draw.u_trans_factor );
#endif
}
