/**
 * 位置と `u_obj_to_clip` だけを読む影のキャスタのシェーダ
 *
 * 頂点の式 (`u_obj_to_clip * a_position` と近面への潰し) が同じ地表と B3D のキャスタが共有する。
 *
 * @internal
 */

import vs_code from "./shadow_depth_flake.vert";
import fs_code from "./shadow_depth_flake.frag";

import vs_wgsl from "./wgsl/shadow_depth_flake.vert.wgsl";
import depth_only_fs_wgsl from "./wgsl/common/depth_only.frag.wgsl";


namespace ShadowCasterShader {


/** GLSL の頂点ステージとフラグメントステージ。どちらのファイルも自前の `#version` を持つ */
export const GLSL = Object.freeze( {
    vertex:           vs_code,
    fragment:         fs_code,
    vertex_version:   null,
    fragment_version: null,
} );


/** WGSL の頂点ステージと、深度だけのパスの共通のフラグメントステージ */
export const WGSL = Object.freeze( {
    vertex:          vs_wgsl,
    fragment:        depth_only_fs_wgsl,
    vertex_origin:   "shadow_depth_flake.vert.wgsl",
    fragment_origin: "common/depth_only.frag.wgsl",
} );


} // namespace ShadowCasterShader


export default ShadowCasterShader;
