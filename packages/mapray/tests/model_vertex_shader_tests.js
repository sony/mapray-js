// 頂点シェーダが gl_PointSize を書かないと点の大きさは未定義で (GLSL ES 7.1 節)、Direct3D の ANGLE では点が 1 つも描かれない
import model_vs_code from "../dist/es/shader/model.vert";


test( "the model vertex shader writes gl_PointSize so that point meshes are drawn on every backend", () => {
    expect( model_vs_code ).toMatch( /\bgl_PointSize\s*=/ );
} );
