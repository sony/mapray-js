// Portions derived from three.js PMREMGenerator environment shader.
// See third_party/LICENSES.md for the MIT license notice.


#include "cube_face_direction.wgsl"

struct EnvironmentVertex {
    @builtin(position) position         : vec4<f32>,
    @location(0)       vOutputDirection : vec3<f32>,
};

@vertex
fn main( @location(0) position  : vec3<f32>,
         @location(1) uv        : vec2<f32>,
         @location(2) faceIndex : f32 ) -> EnvironmentVertex
{
    var out : EnvironmentVertex;
    out.vOutputDirection = getDirection( uv, faceIndex );
    // WebGPU の NDC は y が下向きの行へ写る。反転して atlas を GL と同じ行の並び (同じ uv に同じ値) にする
    out.position = vec4<f32>( position.x, - position.y, position.z, 1.0 );
    return out;
}
