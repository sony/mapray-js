// ステージのモックに、RenderStage と同じ形のステージごとの uniform ブロックの値の表を持たせる。
//
// 値を作る関数の登録は StageBlocks が読み込まれたときに入る。マテリアルだけを読み込むテストでも
// 登録が揃うように、ここで読み込んでおく。
import StageUniforms from "../../dist/es/StageUniforms";
import RenderStage from "../../dist/es/RenderStage";
import GeoMath from "../../dist/es/GeoMath";
import "../../dist/es/StageBlocks";


/**
 * `stage` に `stage_uniforms` (いまの `ldr_output` の表) と `owned_punctual_grid` を持たせる
 *
 * 表は `RenderStage` と同じく `_stage_uniforms` に置く。
 *
 * `ldr_output` を持たないモックは偽にする。`frame_textures_ready` が真なら、フレームのテクスチャを読む関数の計算も許す
 * (`RenderStage._registerFrameTextures` の後と同じ)。
 *
 * @return `{ stage, tables }`。`tables` は `ldr_output` が偽・真の 2 つの表
 */
export function attachStageUniforms( stage, { frame_textures_ready = true } = {} )
{
    if ( stage.ldr_output === undefined ) stage.ldr_output = false;
    if ( stage.owned_punctual_grid === undefined ) stage.owned_punctual_grid = stage.punctual_grid ?? null;
    const tables = [ false, true ].map( ldr_output => new StageUniforms( stage, ldr_output ) );
    if ( frame_textures_ready ) {
        for ( const table of tables ) table.allowFrameTextureValues();
    }
    // いまの ldr_output の表を選ぶのは RenderStage と同じ getter
    stage._stage_uniforms = tables;
    Object.defineProperty( stage, "stage_uniforms", {
        configurable: true,
        get: STAGE_UNIFORMS_GETTER,
    } );
    return { stage, tables };
}


const STAGE_UNIFORMS_GETTER = Object.getOwnPropertyDescriptor( RenderStage.prototype, "stage_uniforms" ).get;


/**
 * `stage` の表 (無ければ持たせる) が `entry` のブロックについて作った値
 *
 * 値を作る関数が返したそのものの表で、BOOL は 0 か 1。
 *
 * @param entry - `StageBlocks.SHARED_BLOCK_ENTRIES` のエントリ
 */
export function stageValuesOf( stage, entry )
{
    if ( !Object.getOwnPropertyDescriptor( stage, "stage_uniforms" ) ) attachStageUniforms( stage );
    return stage.stage_uniforms.blockOf( entry ).values;
}


/**
 * `viewValues` が読む分だけを持つ RenderStage のモック
 *
 * 単位行列のカメラ、画面 800x600、露出 8、太陽は +Z・月は +Y (視直径 0.5 度)、地表の不透明度は数、環境マップは無し。
 * `display_to_scene` は RenderStage と同じ getter。`overrides` の同じ名前の値で置き換える (`viewer` は浅く合わせる)。
 */
export function createViewStage( overrides = {} )
{
    const { viewer: viewer_overrides, ...stage_overrides } = overrides;
    const viewer = {
        sun:        { sun_direction: GeoMath.createVector3( [ 0, 0, 1 ] ), angular_diameter_degree: 0.5 },
        moon:       { moon_direction: GeoMath.createVector3( [ 0, 1, 0 ] ), angular_diameter_degree: 0.5 },
        atmosphere: null,
        scene:      { environmentTexture: () => undefined },
        getGroundOpacity: () => 1.0,
        ...viewer_overrides,
    };
    const stage = {
        viewer,
        ldr_output:    false,
        _view_to_clip: GeoMath.setIdentity( GeoMath.createMatrix() ),
        gocs_to_view:  GeoMath.setIdentity( GeoMath.createMatrix() ),
        view_to_gocs:  GeoMath.setIdentity( GeoMath.createMatrix() ),
        _width:        800,
        _height:       600,
        ldr_exposure:  8,
        ...stage_overrides,
    };
    Object.defineProperty( stage, "display_to_scene", { configurable: true, get: DISPLAY_TO_SCENE_GETTER } );
    return stage;
}


const DISPLAY_TO_SCENE_GETTER = Object.getOwnPropertyDescriptor( RenderStage.prototype, "display_to_scene" ).get;
