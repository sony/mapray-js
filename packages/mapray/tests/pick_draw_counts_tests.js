// Viewer の描画数の診断値は直近のフレームの値。ピックのステージも RenderStage._render を通るので、
// ピックの数で上書きしないことを確かめる (skipped_draw_targets だけはピックの分も載せる)。
import RenderStage from "../dist/es/RenderStage";


function createPickStage( viewer )
{
    const stage = Object.create( RenderStage.PickRenderStage.prototype );
    stage._viewer = viewer;
    stage._pick_tool = { beforeRender() {}, renderCanceled() {}, afterRender() {} };
    stage._render = function () {
        viewer.skipped_draw_targets = [ "pick" ];
        viewer.entity_draw_counts = { encoded: 1, immediate: 0 };
        viewer.b3d_draw_counts = { encoded: 2, immediate: 0 };
        viewer.point_cloud_point_count = 3;
        this._rendering_cancel = true;
    };
    return stage;
}


test( "a pick keeps the draw counts of the last frame and reports its own skipped targets", () => {
    const entity = { encoded: 10, immediate: 1 };
    const b3d = { encoded: 20, immediate: 0 };
    const viewer = { skipped_draw_targets: [], entity_draw_counts: entity, b3d_draw_counts: b3d, point_cloud_point_count: 30 };

    createPickStage( viewer ).render();

    expect( viewer.entity_draw_counts ).toBe( entity );
    expect( viewer.b3d_draw_counts ).toBe( b3d );
    expect( viewer.point_cloud_point_count ).toBe( 30 );
    expect( viewer.skipped_draw_targets ).toEqual( [ "pick" ] );
} );


test( "the draw counts are restored even when the pick rendering throws", () => {
    const entity = { encoded: 10, immediate: 1 };
    const viewer = { entity_draw_counts: entity };
    const stage = createPickStage( viewer );
    stage._render = () => {
        viewer.entity_draw_counts = { encoded: 1, immediate: 0 };
        throw new Error( "draw failed" );
    };
    expect( () => stage.render() ).toThrow( "draw failed" );
    expect( viewer.entity_draw_counts ).toBe( entity );
} );
