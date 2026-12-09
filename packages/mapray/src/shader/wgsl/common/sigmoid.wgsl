// 昼夜の境界を滑らかにするシグモイド関数。GLSL の sigmoid と式を揃える。
fn sigmoid( a : f32, x : f32 ) -> f32
{
    return 1.0 / ( 1.0 + exp( -( a * x ) ) );
}
