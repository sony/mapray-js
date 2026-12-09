#ifndef MAPRAY_CLIP_SPACE_WGSL
#define MAPRAY_CLIP_SPACE_WGSL

// WebGL のクリップ空間の Z を [-1, 1] から WebGPU の [0, 1] に変換する。
// GeoMath.frustum_matrix は視錐台平面の抽出にも使うため、WebGL のクリップ空間を前提とする。

fn mapray_clip_space( clip : vec4<f32> ) -> vec4<f32>
{
    return vec4<f32>( clip.xy, ( clip.z + clip.w ) * 0.5, clip.w );
}

#endif
