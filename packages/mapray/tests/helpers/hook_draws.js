// フックのコンパイル失敗を描画のときに起こす単体テストが共有する関数
//
// フックの GLSL は、描くときにパイプラインの検証 (Material.isPipelineReady → Device.checkPipeline) でコンパイルされる。
// 失敗は MaterialHook.markCompileFailed に記録され、次の解決からフック無しのバリアントになる。

import RenderStage from "../../dist/es/RenderStage";
import { RenderableDrawSource } from "../../dist/es/DrawSources";
import { RenderState } from "../../dist/es/gpu/index";
import { openDrawPass } from "./shadow_stage";


/** 積んだ描画を `encoded` に残し、GL へは送らないレコーダ */
function collectingRecorder()
{
    const encoded = [];
    const recorder = {
        encode( _encoder, material, option, _draw_format, source ) {
            encoded.push( { material, option, renderable: source.renderable, mesh: source.mesh } );
            return true;
        },
    };
    return { recorder, encoded };
}


/**
 * シーンが収集した不透明の Renderable を、本物の主描画の経路 (`Scene._draw_opaque_renderables` → `RenderStage.encodeRenderable` → `DrawPass.encode`) で積む
 *
 * パイプラインの検証はシーンの GLEnv の device が行うので、GL スタブのコンパイル結果がそのまま効く。
 * 描画命令は記録するだけで、uniform も送らない。
 *
 * @return 積んだ描画 `encoded` と、検証が通らず積まなかった描画の数 `unready`
 */
export function drawCollected( scene )
{
    const { recorder, encoded } = collectingRecorder();
    const stage = Object.assign( Object.create( RenderStage.prototype ), {
        _glenv:           scene.glenv,
        _renderable_draw: new RenderableDrawSource(),
        num_unready_draws: 0,
        getRenderTarget:  () => RenderStage.RenderTarget.SCENE,
    } );
    stage._entity_pass = openDrawPass( recorder, stage );
    scene._draw_opaque_renderables( stage, scene._renderables.filter( r => !r.blend && !r.transmission ) );
    return { encoded, unready: stage.num_unready_draws };
}


/**
 * タイルのメッシュを 1 つ、`TileRenderer` の主描画の入口 (`_emitDraw` → `DrawPass.encodeMesh` → `DrawPass.encode`) で積む
 *
 * パイプラインの検証は `material` の GLEnv の device が行う。描画命令は記録するだけで、uniform も送らない。
 *
 * @return 積んだ描画 `encoded` と、検証が通らず積まなかった描画の数 `unready`
 */
export function emitTileDraw( renderer, material, mesh, render_state = new RenderState( {} ) )
{
    const { recorder, encoded } = collectingRecorder();
    const stage = { render_pass: material.glenv.device.canvas_render_pass, num_unready_draws: 0 };
    stage.entity_pass = openDrawPass( recorder, stage );
    renderer._emitDraw( stage, material, mesh, render_state, () => {} );
    return { encoded, unready: stage.num_unready_draws };
}
