// LDR 直描画の出力 GLSL (ldr_output.glsl) は、トーンマップカーブ (tonemap_curve.glsl) を前提とする。
// 各マテリアルは両者をこの順で連結したものを使用し、tonemap_composite.frag はカーブのみを使用する。
import tonemap_curve_glsl from "./common/tonemap_curve.glsl";
import ldr_output_only_glsl from "./common/ldr_output.glsl";

const ldr_output_glsl: string = tonemap_curve_glsl + "\n" + ldr_output_only_glsl;

export default ldr_output_glsl;
