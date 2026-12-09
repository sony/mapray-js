// PBR の視線ベクトルを組む座標系のユニットテスト。
//
// GOCS 座標は magnitude ~6.4e6 で float32 の ulp が 0.5 m あり、カメラ位置との
// 引き算は近接時に方向が画素ごとにジッタする (金属面の specular IBL に点描ノイズ)。
// 視線はカメラが原点の view 空間で作り、回転だけを掛けて GOCS へ戻す。
import model_fs_code from "../dist/es/shader/model.frag";
import tiles3d_fs_code from "../dist/es/shader/tiles3d_basic.frag";


test( "model.frag builds the view vector in view space and rotates it into GOCS", () => {
    expect( model_fs_code ).toContain( "vec3 V_view = normalize( -v_view_position );" );
    expect( model_fs_code ).toContain( "vec3 V = normalize( u_view_to_gocs_rot * V_view );" );
    expect( model_fs_code ).not.toContain( "u_lut_camera_position - v_gocs_position" );
} );


test( "tiles3d_basic.frag builds the view vector in view space and rotates it into GOCS", () => {
    expect( tiles3d_fs_code ).toContain( "normalize( u_view_to_gocs_rot * normalize( -v_view_position ) )" );
    expect( tiles3d_fs_code ).not.toContain( "u_lut_camera_position - v_gocs_position" );
} );
