// マテリアルのシェーダのソースを読む単体テストが共有する関数

import { RenderPass, RenderState, TextureFormat } from "../../dist/es/gpu/index";


/**
 * マテリアルのパイプラインのディスクリプタが持つ GLSL (メッシュを渡す前のバリアント)
 *
 * 内蔵のマテリアルは GL のプログラムを作らないので、シェーダのソースはディスクリプタから読む。
 */
export function pipelineGlslOf( material )
{
    const pass = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA16F } ], depth: { format: TextureFormat.Format.DEPTH24_STENCIL8 } } );
    const shader = material.describePipeline( pass, new RenderState( {} ) ).shader;
    return { vertex: shader.vertex_glsl, fragment: shader.fragment_glsl };
}
