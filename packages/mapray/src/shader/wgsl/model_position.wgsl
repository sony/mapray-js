// glTF の位置の頂点位置にスキニングとインスタンス変換を適用する。自己影がずれないよう、通常描画とシャドウマップ生成で同じ関数を使う。
//
// u_draw とジョイント行列のテクスチャの宣言は ModelPipeline がプリアンブルに置く。

#ifdef HAS_SKIN
// ジョイント行列 (bind 空間 -> メッシュノード局所空間) の RGBA32F テクスチャ。1 行 = 1 ジョイント・4 テクセル = 列優先の 4 列
fn mapray_joint_matrix( i : i32 ) -> mat4x4<f32>
{
    return mat4x4<f32>( textureLoad( u_joint_matrices, vec2<i32>( 0, i ), 0 ),
                        textureLoad( u_joint_matrices, vec2<i32>( 1, i ), 0 ),
                        textureLoad( u_joint_matrices, vec2<i32>( 2, i ), 0 ),
                        textureLoad( u_joint_matrices, vec2<i32>( 3, i ), 0 ) );
}

fn mapray_skin_matrix( joint : vec4<u32>, weight : vec4<f32> ) -> mat4x4<f32>
{
    return weight.x * mapray_joint_matrix( i32( joint.x ) )
         + weight.y * mapray_joint_matrix( i32( joint.y ) )
         + weight.z * mapray_joint_matrix( i32( joint.z ) )
         + weight.w * mapray_joint_matrix( i32( joint.w ) );
}
#endif

#ifdef HAS_INSTANCING
// インスタンス行列 (ノードローカル) は u_obj_to_* を掛ける前に適用する
fn mapray_instance_position( obj_pos : vec4<f32>, row0 : vec4<f32>, row1 : vec4<f32>, row2 : vec4<f32> ) -> vec4<f32>
{
    let pre = u_draw.u_instance_pre * obj_pos;
    return vec4<f32>( dot( row0, pre ), dot( row1, pre ), dot( row2, pre ), 1.0 );
}
#endif
