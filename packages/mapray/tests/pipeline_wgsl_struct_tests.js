import { RenderPass, RenderState, TextureFormat } from "../dist/es/gpu/index";
import TonemapPipeline from "../dist/es/TonemapPipeline";
import LdrPresentPipeline from "../dist/es/LdrPresentPipeline";
import BloomExtractPipeline from "../dist/es/BloomExtractPipeline";
import BloomBlurPipeline from "../dist/es/BloomBlurPipeline";
import BloomDownsamplePipeline from "../dist/es/BloomDownsamplePipeline";
import BloomUpsamplePipeline from "../dist/es/BloomUpsamplePipeline";
import SunShaftsPipeline from "../dist/es/SunShaftsPipeline";
import AeDownsamplePipeline from "../dist/es/AeDownsamplePipeline";
import AeAdaptPipeline from "../dist/es/AeAdaptPipeline";
import FxaaPipeline from "../dist/es/FxaaPipeline";
import DepthReadbackPipeline from "../dist/es/DepthReadbackPipeline";
import RidReadbackPipeline from "../dist/es/RidReadbackPipeline";
import FeatureIdReadbackPipeline from "../dist/es/FeatureIdReadbackPipeline";
import WireframePipeline from "../dist/es/WireframePipeline";
import FlakeBboxPipeline from "../dist/es/FlakeBboxPipeline";
import ContourSurfacePipeline from "../dist/es/ContourSurfacePipeline";
import SurfacePipeline from "../dist/es/SurfacePipeline";
import StarPipeline from "../dist/es/StarPipeline";
import MilkyWayPipeline from "../dist/es/MilkyWayPipeline";
import ConstellationPipeline from "../dist/es/ConstellationPipeline";
import SunPipeline from "../dist/es/SunPipeline";
import MoonPipeline from "../dist/es/MoonPipeline";
import CloudPipeline from "../dist/es/CloudPipeline";
import SkyPipeline from "../dist/es/SkyPipeline";
import PinPipeline from "../dist/es/PinPipeline";
import ImageIconPipeline from "../dist/es/ImageIconPipeline";
import TextPipeline from "../dist/es/TextPipeline";
import SimpleTextPipeline from "../dist/es/SimpleTextPipeline";
import LinePipeline from "../dist/es/LinePipeline";
import ShaderPreprocessor from "../dist/es/gpu/ShaderPreprocessor";
import { MAX_DASH_ELEMENTS } from "../dist/es/LineDash";
import PolygonPipeline from "../dist/es/PolygonPipeline";
import SymbolPipeline from "../dist/es/vectile/SymbolPipeline";
import RastermapTilesPolygonPipeline from "../dist/es/RastermapTilesPolygonPipeline";
import RastermapTilesPolygonMaterial from "../dist/es/RastermapTilesPolygonMaterial";
import RenderStage from "../dist/es/RenderStage";
import B3dPipeline from "../dist/es/B3dPipeline";
import B3dCubePipeline from "../dist/es/B3dCubePipeline";
import { insertShaderConstantsPreamble } from "../dist/es/ShaderConstants";
import ldr_output_glsl from "../dist/es/shader/LdrOutputGlsl";
import star_vs from "../dist/es/shader/star.vert";
import star_fs from "../dist/es/shader/star.frag";
import milkyway_vs from "../dist/es/shader/milkyway.vert";
import milkyway_fs from "../dist/es/shader/milkyway.frag";
import constellation_vs from "../dist/es/shader/constellation.vert";
import constellation_fs from "../dist/es/shader/constellation.frag";
import sun_vs from "../dist/es/shader/sun.vert";
import sun_fs from "../dist/es/shader/sun.frag";
import moon_vs from "../dist/es/shader/moon.vert";
import moon_fs from "../dist/es/shader/moon.frag";
import cloud_vs from "../dist/es/shader/cloud.vert";
import cloud_fs from "../dist/es/shader/cloud.frag";
import sky_vs from "../dist/es/shader/atmosphere_fullscreen.vert";
import sky_fs from "../dist/es/shader/atmosphere.frag";
import pin_vs from "../dist/es/shader/pin.vert";
import pin_fs from "../dist/es/shader/pin.frag";
import rid_fs from "../dist/es/shader/rid.frag";
import image_icon_vs from "../dist/es/shader/image_icon.vert";
import image_icon_fs from "../dist/es/shader/image_icon.frag";
import image_icon_rid_fs from "../dist/es/shader/image_icon_rid.frag";
import text_vs from "../dist/es/shader/text.vert";
import text_fs from "../dist/es/shader/text.frag";
import simple_text_vs from "../dist/es/shader/simple_text.vert";
import simple_text_fs from "../dist/es/shader/simple_text.frag";
import line_vs from "../dist/es/shader/line.vert";
import line_fs from "../dist/es/shader/line.frag";
import line_dash_vs from "../dist/es/shader/line_dash.vert.glsl";
import line_dash_fs from "../dist/es/shader/line_dash.frag.glsl";
import line2_vs from "../dist/es/shader/line2.vert";
import line2_fs from "../dist/es/shader/line2.frag";
import line_outline_glsl from "../dist/es/shader/line_outline.glsl";
import line_width_glsl from "../dist/es/shader/line_width.glsl";
import line2_arrow_vs from "../dist/es/shader/line2_arrow.vert.glsl";
import line2_arrow_fs from "../dist/es/shader/line2_arrow.frag.glsl";
import polygon_vs from "../dist/es/shader/polygon.vert";
import polygon_fs from "../dist/es/shader/polygon.frag";
import polygon2_vs from "../dist/es/shader/polygon2.vert";
import polygon2_fs from "../dist/es/shader/polygon2.frag";
import symbol_vs from "../dist/es/shader/vectile/symbol.vert";
import symbol_color_fs from "../dist/es/shader/vectile/symbol_color.frag";
import symbol_color_rid_fs from "../dist/es/shader/vectile/symbol_color_rid.frag";
import symbol_sdfield_fs from "../dist/es/shader/vectile/symbol_sdfield.frag";
import symbol_sdfield_rid_fs from "../dist/es/shader/vectile/symbol_sdfield_rid.frag";
import { DIST_FACTOR, DIST_LOWER } from "../dist/es/vectile/sdfield";
import b3d_vs from "../dist/es/shader/b3d_basic.vert";
import b3d_fs from "../dist/es/shader/b3d_basic.frag";
import b3d_rid_vs from "../dist/es/shader/b3d_rid.vert";
import b3d_rid_fs from "../dist/es/shader/b3d_rid.frag";
import csm_shadow_glsl from "../dist/es/shader/common/csm_shadow.glsl";
import atmosphere_ground_glsl from "../dist/es/shader/common/atmosphere_ground.glsl";
import punctual_glsl from "../dist/es/shader/common/punctual.glsl";
import { punctualShaderDefines } from "../dist/es/PunctualGrid";
import { FEATURE_ID_FS_PREAMBLE } from "../dist/es/PickFeatureId";
import { AtmosphereLightingMode } from "../dist/es/AtmosphereLighting";
import PMREMPipeline from "../dist/es/PMREMPipeline";
import WaterPipeline from "../dist/es/WaterPipeline";
import * as WaterFeatures from "../dist/es/WaterFeatures";
import Tiles3DPipeline from "../dist/es/3dtiles/Tiles3DPipeline";
import { PbrShaderBit } from "../dist/es/3dtiles/primitiveMaterial";
import ModelPipeline from "../dist/es/ModelPipeline";
import FlatColorPipeline from "../dist/es/FlatColorPipeline";
import PointCloudPipeline from "../dist/es/PointCloudPipeline";
import PointCloudDebugPipeline from "../dist/es/PointCloudDebugPipeline";
import { SHARED_BLOCK_ENTRIES } from "../dist/es/StageBlocks";
import { MODEL_VARIANTS, MODEL_WGSL_VARIANTS } from "./helpers/model_material_variants";
import PMREMGenerator from "../dist/es/PMREMGenerator";
import { PMREM_LOD_MIN, PMREM_EXTRA_LOD_SIGMA } from "../dist/es/ShaderConstants";


function surfaceVariants()
{
    const keys = [ "rid", "night_image", "atmosphere", "opacity_by_distance", "punctual", "smooth_normal" ];
    const variants = [];
    for ( let bits = 0; bits < ( 1 << keys.length ); ++bits ) {
        variants.push( Object.fromEntries( keys.map( ( key, i ) => [ key, ( bits & ( 1 << i ) ) !== 0 ] ) ) );
    }
    return variants;
}


/**
 * 線のバリアント。RID × パス × ベイク先 (ベイクしない平板を含む)。破線はピックでないものだけ
 *
 * 縁取りは、平板ではピックでないものだけで、破線の有無を組む。ボリュームではピックも含む
 * 矢じりはボリュームだけで、縁取りの有無とピックを組む
 * 接平面の深さは、平板の破線・縁取りの有無とピックを組む
 */
function lineVariants()
{
    const variants = [];
    for ( const rid of [ false, true ] ) {
        for ( const path of [ false, true ] ) {
            for ( const bake of [ undefined, "GROUND", "STRUCTURE", "GROUND_AND_STRUCTURE" ] ) {
                variants.push( { rid, path, bake } );
            }
        }
    }
    for ( const path of [ false, true ] ) {
        for ( const bake of [ undefined, "GROUND", "STRUCTURE", "GROUND_AND_STRUCTURE" ] ) {
            variants.push( { rid: false, path, bake, dash: true } );
        }
    }
    for ( const path of [ false, true ] ) {
        for ( const dash of [ false, true ] ) {
            variants.push( { rid: false, path, dash, outline: true } );
            for ( const bake of [ "GROUND", "STRUCTURE", "GROUND_AND_STRUCTURE" ] ) {
                variants.push( { rid: false, path, bake, dash, outline: true } );
            }
        }
        for ( const bake of [ "GROUND", "STRUCTURE", "GROUND_AND_STRUCTURE" ] ) {
            variants.push( { rid: true, path, bake, outline: true } );
        }
    }
    for ( const bake of [ "GROUND", "STRUCTURE", "GROUND_AND_STRUCTURE" ] ) {
        for ( const outline of [ false, true ] ) {
            variants.push( { rid: false, path: false, bake, outline, arrow: true } );
            variants.push( { rid: false, path: false, bake, dash: true, outline, arrow: true } );
            variants.push( { rid: true, path: true, bake, outline, arrow: true } );
        }
    }
    for ( const path of [ false, true ] ) {
        for ( const dash of [ false, true ] ) {
            for ( const outline of [ false, true ] ) {
                variants.push( { rid: false, path, dash, outline, ground_plane_depth: true } );
            }
        }
        variants.push( { rid: true, path, ground_plane_depth: true } );
    }
    return variants;
}


/** 多角形のバリアント。RID × ベイク先 (ベイクしない面を含む) × 押し出しの向きの有無 */
function polygonVariants()
{
    const variants = [];
    for ( const rid of [ false, true ] ) {
        for ( const bake of [ undefined, "GROUND", "STRUCTURE", "GROUND_AND_STRUCTURE" ] ) {
            for ( const prism of [ false, true ] ) variants.push( { rid, bake, prism } );
        }
    }
    return variants;
}


const SYMBOL_VARIANTS = [
    { stype: "color", rid: false }, { stype: "color", rid: true },
    { stype: "sdf", rid: false },   { stype: "sdf", rid: true },
];


/** B3D のバリアント。RID はパレットインデックスの有無、それ以外はクリップの着色 × 点光源 × 大気のモード × 法線 × テクスチャ座標 */
function b3dVariants()
{
    const variants = [ { rid: true, has_feature_index: true }, { rid: true, has_feature_index: false } ];
    for ( const clip_coloring of [ false, true ] ) {
        for ( const punctual of [ false, true ] ) {
            for ( const lighting of [ AtmosphereLightingMode.PHYSICAL, AtmosphereLightingMode.SIMPLE, AtmosphereLightingMode.OFF ] ) {
                for ( const has_normal of [ false, true ] ) {
                    for ( const has_texcoord of [ false, true ] ) {
                        variants.push( { rid: false, clip_coloring, punctual, lighting, has_normal, has_texcoord } );
                    }
                }
            }
        }
    }
    return variants;
}


const SKY_VARIANTS = [ {}, { mask: true }, { space: true }, { mask: true, space: true } ];


/**
 * ラスタマップのタイルのマテリアルの状態とプリミティブ
 *
 * 表示モード (COLOR・HEIGHTMAP・COLOR_AND_HEIGHTMAP・COLOR_REGION) × アニメーション (NONE・HEIGHT・HEAT・HEIGHT_AND_HEAT・COLOR・COLOR_AND_HEIGHT)
 * × 高さの対象 × 下地 × 標高の枚数 × グリッド × RID のうち、`getShaderId` が違うものだけを残す。
 * マテリアルが受け付けない組 (アニメーションの無い COLOR_REGION、色の無いアニメーションの COLOR) は除く。
 */
function rastermapVariants()
{
    const variants = [];
    const ids = new Set();
    for ( const rid of [ false, true ] )
    for ( let render = 0; render < 4; ++render )
    for ( let anim = 0; anim < 6; ++anim )
    for ( let target = 0; target < 6; ++target )
    for ( const base of [ false, true ] )
    for ( const heightmaps of [ 2, 3 ] )
    for ( const grid of [ false, true ] ) {
        if ( render === 3 && anim === 0 ) continue;
        if ( render === 0 && anim !== 0 && anim !== 4 && anim !== 5 ) continue;
        const variant = { rid, render, anim, target, base, heightmaps, grid };
        const id = RastermapTilesPolygonMaterial.prototype.getShaderId.call( ...rastermapArgs( variant ) );
        if ( ids.has( id ) ) continue;
        ids.add( id );
        variants.push( variant );
    }
    return variants;
}


// マテリアルのメソッドへ渡す this・ステージ・プリミティブ。シェーダを決める状態だけを持つ
function rastermapArgs( variant )
{
    const material = {
        _render_mode:    variant.render,
        _animation_mode: variant.anim,
        _height_target:  variant.target,
        _gridVisibility: variant.grid,
        _selectBaseColormap: () => variant.base ? {} : null,
    };
    const stage = { getRenderTarget: () => variant.rid ? RenderStage.RenderTarget.RID : RenderStage.RenderTarget.SCENE };
    const primitive = { properties: { heightmaps: new Array( variant.heightmaps ).fill( {} ) } };
    return [ material, stage, primitive ];
}


/** マテリアルの updateMaterial が組むのと同じソース */
function rastermapSources( variant )
{
    const proto = RastermapTilesPolygonMaterial.prototype;
    const [ material, stage, primitive ] = rastermapArgs( variant );
    const hooks = proto.populateShaderHooks.call( material, stage, primitive );
    const scene = !variant.rid;
    return {
        rid: variant.rid,
        vertex: {
            glsl: proto.createShader.call( material, "vertex_shader", hooks, scene ),
            wgsl: RastermapTilesPolygonPipeline.wgsl( "vertex_shader", hooks, scene ),
        },
        fragment: {
            glsl: proto.createShader.call( material, "fragment_shader", hooks, scene ),
            wgsl: RastermapTilesPolygonPipeline.wgsl( "fragment_shader", hooks, scene ),
        },
    };
}


const RASTERMAP_VARIANTS = rastermapVariants();


// ソースはマテリアルが組むので、表の形 (`option( pass, render_state, variant )`) に合わせる
// 環境マップの生成。寸法はジェネレータの atlas から取る (レベルの数はジェネレータの _createMesh と同じ数え方)
const PMREM_CONFIG = {
    atlas_width:  PMREMGenerator.ATLAS.width,
    atlas_height: PMREMGenerator.ATLAS.height,
    lod_max:      PMREMGenerator.ATLAS.lod_max,
    levels:       PMREMGenerator.ATLAS.lod_max - PMREM_LOD_MIN + 1 + PMREM_EXTRA_LOD_SIGMA.length,
    image_width:  PMREMGenerator.IMAGE_WIDTH,
    image_height: PMREMGenerator.IMAGE_HEIGHT,
};

const PMREMPipelines = {
    option: ( pass, _render_state, kind ) => PMREMPipeline.option( kind, PMREM_CONFIG, pass ),
};

const PMREM_KINDS = [ "render_rgbe", "render_linear", "atmosphere", "blur", "ggx", "irradiance_partial", "irradiance_resolve" ];


/** 水面のバリアント。RID、品質 × 反射・コースティクス・汀線マップの有無 */
function waterVariants()
{
    const variants = [ {}, { rid: true } ];
    for ( const quality of Object.values( WaterFeatures.QUALITY_VALUES ) ) {
        for ( let bits = 0; bits < 8; ++bits ) {
            const caps = { reflection: ( bits & 1 ) !== 0, caustics: ( bits & 2 ) !== 0, shore_map: ( bits & 4 ) !== 0, foam_size_max: 1 };
            variants.push( { features: WaterFeatures.shaderVariant( quality, caps ) } );
        }
    }
    return variants;
}


/**
 * 3D Tiles のバリアント。RID・深度と、テクスチャ × 頂点色 × スタイル × 法線 × 点光源 × 大気のモード、PBR の拡張を
 * 1 つずつと全部、タイルの箱、影の切り抜き。頂点属性が全部あるメッシュと位置だけのメッシュ
 */
function tiles3dVariants()
{
    const options = [ { rid_material: true }, { rid_material: true, rid_feature_style: true },
                      { depth_only: true }, { depth_only: true, depth_feature_style: true } ];
    for ( const use_texture of [ false, true ] ) for ( const use_vertex_color of [ false, true ] )
    for ( const style of [ null, "replace", "highlight", "mix" ] ) for ( const has_normal of [ false, true ] )
    for ( const use_punctual_grid of [ false, true ] )
    for ( const atmosphere_lighting_mode of [ AtmosphereLightingMode.PHYSICAL, AtmosphereLightingMode.SIMPLE, AtmosphereLightingMode.OFF ] ) {
        options.push( { use_texture, use_vertex_color, use_feature_style: style !== null, style_color_blend: style ?? undefined,
                        has_normal, use_punctual_grid, atmosphere_lighting_mode } );
    }
    const pbr_bits = Object.values( PbrShaderBit ).filter( v => typeof v === "number" );
    for ( const bits of [ ...pbr_bits, pbr_bits.reduce( ( a, b ) => a | b, 0 ) ] ) {
        options.push( { has_normal: true, use_texture: true, pbr_bits: bits } );
    }
    options.push( { has_normal: false, atmosphere_lighting_mode: AtmosphereLightingMode.OFF, shadow_stub: true } );
    for ( const use_texture of [ false, true ] ) for ( const use_vertex_color of [ false, true ] )
    for ( const bits of [ 0, PbrShaderBit.BASE_COLOR_UV1 | PbrShaderBit.TEXTURE_TRANSFORM ] ) {
        options.push( { depth_only: true, depth_feature_style: bits !== 0, depth_alpha_cutoff: true, use_texture, use_vertex_color, pbr_bits: bits } );
    }
    const meshes = [ { hasAttribute: () => true }, { hasAttribute: name => name === "a_position" } ];
    return options.flatMap( option => meshes.map( mesh => {
        const bits = Tiles3DPipeline.materialBitsOf( option );
        return Tiles3DPipeline.variantOf( bits | Tiles3DPipeline.meshBitsOf( Tiles3DPipeline.variantOf( bits ), mesh ) );
    } ) );
}


const RastermapTilesPipeline = {
    option: ( pass, render_state, variant ) => RastermapTilesPolygonPipeline.option( pass, render_state, rastermapSources( variant ) ),
};


// ディスクリプタは `index.ts` に出ていないので直に読む。バリアントの組み合わせを増やしたらここも足す
const PIPELINES = {
    // ポストプロセスの 10 パス。バリアントを持たないので引数は pass と render_state だけ
    TonemapPipeline:         [ TonemapPipeline,         [ undefined ] ],
    LdrPresentPipeline:      [ LdrPresentPipeline,      [ undefined ] ],
    BloomExtractPipeline:    [ BloomExtractPipeline,    [ undefined ] ],
    BloomBlurPipeline:       [ BloomBlurPipeline,       [ undefined ] ],
    BloomDownsamplePipeline: [ BloomDownsamplePipeline, [ undefined ] ],
    BloomUpsamplePipeline:   [ BloomUpsamplePipeline,   [ undefined ] ],
    SunShaftsPipeline:       [ SunShaftsPipeline,       [ undefined ] ],
    AeDownsamplePipeline:    [ AeDownsamplePipeline,    [ undefined ] ],
    AeAdaptPipeline:         [ AeAdaptPipeline,         [ undefined ] ],
    FxaaPipeline:            [ FxaaPipeline,            [ undefined ] ],
    // ピックのリパック 3 パス。バリアントを持たず、引数は pass と render_state
    DepthReadbackPipeline:   [ DepthReadbackPipeline,   [ undefined ] ],
    RidReadbackPipeline:     [ RidReadbackPipeline,     [ undefined ] ],
    FeatureIdReadbackPipeline: [ FeatureIdReadbackPipeline, [ undefined ] ],
    // 地表の断片を描くマテリアル。バリアントを持たない
    WireframePipeline:       [ WireframePipeline,       [ undefined ] ],
    FlakeBboxPipeline:       [ FlakeBboxPipeline,       [ undefined ] ],
    ContourSurfacePipeline:  [ ContourSurfacePipeline,  [ undefined ] ],
    // 空の天体。バリアントを持たない
    StarPipeline:            [ StarPipeline,            [ undefined ] ],
    MilkyWayPipeline:        [ MilkyWayPipeline,        [ undefined ] ],
    ConstellationPipeline:   [ ConstellationPipeline,   [ undefined ] ],
    SunPipeline:             [ SunPipeline,             [ undefined ] ],
    // 月。本体とマスク
    MoonPipeline:            [ MoonPipeline,            [ false, true ] ],
    // 雲。バリアントを持たない
    CloudPipeline:           [ CloudPipeline,           [ undefined ] ],
    // 空。マスク × 宇宙視点
    SkyPipeline:             [ SkyPipeline,             SKY_VARIANTS ],
    // 地表。6 つの切り替えの全組み合わせ
    SurfacePipeline:         [ SurfacePipeline,         surfaceVariants() ],
    // エンティティ。RID の有無
    PinPipeline:             [ PinPipeline,             [ { rid: false }, { rid: true } ] ],
    ImageIconPipeline:       [ ImageIconPipeline,       [ { rid: false }, { rid: true } ] ],
    TextPipeline:            [ TextPipeline,            [ { rid: false }, { rid: true } ] ],
    SimpleTextPipeline:      [ SimpleTextPipeline,      [ { rid: false }, { rid: true } ] ],
    LinePipeline:            [ LinePipeline,            lineVariants() ],
    PolygonPipeline:         [ PolygonPipeline,         polygonVariants() ],
    SymbolPipeline:          [ SymbolPipeline,          SYMBOL_VARIANTS ],
    RastermapTilesPipeline:  [ RastermapTilesPipeline,  RASTERMAP_VARIANTS ],
    // B3D の建物
    B3dPipeline:             [ B3dPipeline,             b3dVariants() ],
    B3dCubePipeline:         [ B3dCubePipeline,         [ undefined ] ],
    // Visualizer の無い水面。バリアントを持たない
    FlatColorPipeline:       [ FlatColorPipeline,       [ undefined ] ],
    // 環境マップの生成の 7 パス
    PMREMPipeline:           [ PMREMPipelines,          PMREM_KINDS ],
};


// WGSL の参照だけを見るディスクリプタ。GLSL はマテリアルがフックを組んでから完成するので、上の GLSL の検査には入れない。
// glTF は model_pipeline_wgsl_tests が見る
const WGSL_ONLY = {
    WaterPipeline:           [ WaterPipeline,           waterVariants() ],
    Tiles3DPipeline:         [ Tiles3DPipeline,         tiles3dVariants() ],
};


const PASS = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA8 } ] } );


/** 表のディスクリプタとバリアントを 1 つずつ回す。`wgsl_only` が真なら {@link WGSL_ONLY} も回す */
function forEachOption( visit, wgsl_only = false )
{
    const tables = wgsl_only ? [ PIPELINES, WGSL_ONLY ] : [ PIPELINES ];
    for ( const [ name, [ pipeline, variants ] ] of tables.flatMap( table => Object.entries( table ) ) ) {
        for ( const variant of variants ) visit( name, variant, pipeline.option( PASS, new RenderState( {} ), variant ) );
    }
}


// `var<uniform> u_draw : Draw;` の変数名から、その構造体のメンバ名の集合
function uniformMembers( wgsl )
{
    const structs = {};
    for ( const m of wgsl.matchAll( /struct\s+(\w+)\s*\{([^}]*)\}/g ) ) {
        structs[m[1]] = new Set(
            [ ...m[2].matchAll( /^\s*(?:@\w+\([^)]*\)\s*)*(\w+)\s*:/gm ) ].map( x => x[1] ) );
    }
    const vars = {};
    for ( const m of wgsl.matchAll( /var<uniform>\s+(\w+)\s*:\s*(\w+)\s*;/g ) ) {
        if ( structs[m[2]] !== undefined ) vars[m[1]] = structs[m[2]];
    }
    return vars;
}


// 構造体に無いメンバへの参照。`u_draw.u_atmo_...` のような取り違えが出る
function danglingMembers( wgsl )
{
    const vars = uniformMembers( wgsl );
    const bad  = [];
    for ( const [ name, members ] of Object.entries( vars ) ) {
        for ( const m of wgsl.matchAll( new RegExp( `\\b${name}\\.(\\w+)`, "g" ) ) ) {
            if ( !members.has( m[1] ) ) bad.push( `${name}.${m[1]}` );
        }
    }
    return [ ...new Set( bad ) ];
}


test( "uniform block references match the struct members", () => {
    const found = [];
    forEachOption( ( name, variant, option ) => {
        for ( const stage of [ "vertex_wgsl", "fragment_wgsl" ] ) {
            for ( const ref of danglingMembers( option.shader[stage] ) ) {
                found.push( `${name} ${JSON.stringify( variant )} ${stage}: ${ref}` );
            }
        }
    }, true );
    expect( found ).toEqual( [] );
} );


// バインディングとして未宣言の `u_` 識別子を集め、テクスチャとサンプラの宣言漏れを検出する。
// 構造体のメンバー名とメンバー参照は対象から除く。
function undeclaredBindings( wgsl )
{
    const source = wgsl
        .replace( /\/\*[\s\S]*?\*\//g, "" )
        .replace( /\/\/[^\n]*/g, "" );

    const declared = new Set( [
        ...[ ...source.matchAll( /var<uniform>\s+(\w+)\s*:/g ) ].map( m => m[1] ),
        ...[ ...source.matchAll( /@group\([^)]*\)\s*@binding\([^)]*\)\s*var(?:<[^>]*>)?\s+(\w+)\s*:/g ) ]
            .map( m => m[1] ),
    ] );

    const body = source
        .replace( /struct\s+\w+\s*\{[^}]*\}\s*;?/g, "" )
        .replace( /@group\([^)]*\)\s*@binding\([^)]*\)\s*var(?:<[^>]*>)?\s+\w+\s*:[^;]*;/g, "" )
        .replace( /\.\s*\w+/g, "" );

    return [ ...new Set(
        [ ...body.matchAll( /\bu_\w+/g ) ].map( m => m[0] ).filter( n => !declared.has( n ) ) ) ];
}


test( "every referenced binding is declared", () => {
    const found = [];
    forEachOption( ( name, variant, option ) => {
        for ( const stage of [ "vertex_wgsl", "fragment_wgsl" ] ) {
            for ( const ref of undeclaredBindings( option.shader[stage] ) ) {
                found.push( `${name} ${JSON.stringify( variant )} ${stage}: ${ref}` );
            }
        }
    }, true );
    expect( found ).toEqual( [] );
} );


test( "the checker finds a missing declaration", () => {
    const wgsl = `@group(1) @binding(0) var u_hdr_texture : texture_2d<f32>;
fn f() -> vec4<f32> {
    return textureSampleLevel( u_hdr_texture, u_hdr_texture_sampler, vec2<f32>( 0.0 ), 0.0 );
}`;
    expect( undeclaredBindings( wgsl ) ).toEqual( [ "u_hdr_texture_sampler" ] );
} );


test( "the checker finds a mismatched member", () => {
    const wgsl = `struct Draw {
    @align(16) u_color : vec4<f32>,
};
@group(0) @binding(0) var<uniform> u_draw : Draw;
fn f() -> f32 { return u_draw.u_missing; }`;
    expect( danglingMembers( wgsl ) ).toEqual( [ "u_draw.u_missing" ] );
} );


test( "GLSL has exactly one #version, on the first line", () => {
    const found = [];
    forEachOption( ( name, variant, option ) => {
        for ( const stage of [ "vertex_glsl", "fragment_glsl" ] ) {
            if ( option.shader[stage] === undefined ) continue;
            const lines = option.shader[stage].split( "\n" );
            const at = lines.flatMap( ( line, i ) => /^#version\b/.test( line ) ? [ i ] : [] );
            if ( at.length > 1 || ( at.length === 1 && at[0] !== 0 ) ) {
                found.push( `${name} ${JSON.stringify( variant )} ${stage}: line ${at}` );
            }
        }
    } );
    expect( found ).toEqual( [] );
} );


// `#version 300 es` を必要とする GLSL 構文を探す。コメントに書いた `in` と `out` は対象外。
function usesGlslEs3( source )
{
    const body = source
        .replace( /\/\*[\s\S]*?\*\//g, "" )
        .replace( /\/\/[^\n]*/g, "" );
    return /^\s*(?:in|out|flat|layout)\b/m.test( body );
}


test( "GLSL using ES 3.00 syntax starts with #version 300 es", () => {
    // `#version` はどのチャンクよりも前に要る。前置きを忘れると WebGL2 で
    // プログラムが作れず、絵が 1 枚も出ない
    const found = [];
    forEachOption( ( name, variant, option ) => {
        for ( const stage of [ "vertex_glsl", "fragment_glsl" ] ) {
            const source = option.shader[stage];
            if ( source === undefined ) continue;
            if ( !usesGlslEs3( source ) ) continue;
            if ( !/^#version 300 es\s*$/m.test( source.split( "\n" )[0] ) ) {
                found.push( `${name} ${JSON.stringify( variant )} ${stage}` );
            }
        }
    } );
    expect( found ).toEqual( [] );
} );


test( "WGSL has no unresolved preprocessor directive", () => {
    // ディスクリプタが `ShaderPreprocessor` を通し忘れると `#include` の行がそのまま残る。
    // WebGL2 のガードは WGSL を見ないので、WebGPU で動かすまで気付けない
    const found = [];
    forEachOption( ( name, variant, option ) => {
        for ( const stage of [ "vertex_wgsl", "fragment_wgsl" ] ) {
            const source = option.shader[stage];
            if ( source === undefined ) continue;
            for ( const m of source.matchAll( /^\s*#\s*(include|define|ifdef|ifndef|if|else|elif|endif)\b.*$/gm ) ) {
                found.push( `${name} ${JSON.stringify( variant )} ${stage}: ${m[0].trim()}` );
            }
        }
    } );
    expect( found ).toEqual( [] );
} );


test( "GLSL that uses MAPRAY_ constants has their #define", () => {
    // マテリアルの GL を直接呼ぶ経路では Shader がプリアンブルを差し込むが、パイプラインは GLSL をそのままコンパイルする
    const found = [];
    forEachOption( ( name, variant, option ) => {
        for ( const stage of [ "vertex_glsl", "fragment_glsl" ] ) {
            const source = option.shader[stage];
            if ( source === undefined ) continue;
            const defined = new Set( [ ...source.matchAll( /^\s*#define\s+(MAPRAY_\w+)/gm ) ].map( m => m[1] ) );
            const body = source.replace( /\/\*[\s\S]*?\*\//g, "" ).replace( /\/\/[^\n]*/g, "" ).replace( /^\s*#.*$/gm, "" );
            for ( const m of new Set( [ ...body.matchAll( /\bMAPRAY_\w+/g ) ].map( x => x[0] ) ) ) {
                if ( !defined.has( m ) ) found.push( `${name} ${JSON.stringify( variant )} ${stage}: ${m}` );
            }
        }
    } );
    expect( found ).toEqual( [] );
} );


test( "the sky object pipelines prepend the version and the LDR output chunk, then insert the shader constants", () => {
    const immediate = source => insertShaderConstantsPreamble( "#version 300 es\n" + source );
    const cases = [
        [ StarPipeline,          star_vs,          ldr_output_glsl + star_fs ],
        [ MilkyWayPipeline,      milkyway_vs,      ldr_output_glsl + milkyway_fs ],
        [ ConstellationPipeline, constellation_vs, constellation_fs ],
        [ SunPipeline,           sun_vs,           ldr_output_glsl + sun_fs ],
        [ CloudPipeline,         cloud_vs,         ldr_output_glsl + cloud_fs ],
    ];
    // 月はプリアンブル (`#define MASK_MOON`) を LDR 出力より前に置く
    for ( const mask of [ false, true ] ) {
        const preamble = mask ? "#define MASK_MOON\n" : "";
        cases.push( [ MoonPipeline, preamble + moon_vs, preamble + ldr_output_glsl + moon_fs, mask ] );
    }
    // 空もプリアンブル (`#define MASK_SKY` / `FROM_SPACE`) を LDR 出力より前に置く
    for ( const variant of SKY_VARIANTS ) {
        const preamble = ( variant.mask ? "#define MASK_SKY\n" : "" ) + ( variant.space ? "#define FROM_SPACE\n" : "" );
        cases.push( [ SkyPipeline, preamble + sky_vs, preamble + ldr_output_glsl + sky_fs, variant ] );
    }
    for ( const [ pipeline, vs, fs, variant ] of cases ) {
        const option = pipeline.option( PASS, new RenderState( {} ), variant );
        expect( option.shader.vertex_glsl ).toBe( immediate( vs ) );
        expect( option.shader.fragment_glsl ).toBe( immediate( fs ) );
    }
} );


test( "the entity pipelines prepend the version, then insert the shader constants", () => {
    const immediate = source => insertShaderConstantsPreamble( "#version 300 es\n" + source );
    const cases = [
        [ PinPipeline, pin_vs, pin_fs, { rid: false } ],
        [ PinPipeline, pin_vs, rid_fs, { rid: true } ],
        [ ImageIconPipeline, image_icon_vs, image_icon_fs, { rid: false } ],
        [ ImageIconPipeline, image_icon_vs, image_icon_rid_fs, { rid: true } ],
        [ TextPipeline, text_vs, text_fs, { rid: false } ],
        [ TextPipeline, text_vs, rid_fs, { rid: true } ],
        [ SimpleTextPipeline, simple_text_vs, simple_text_fs, { rid: false } ],
        [ SimpleTextPipeline, simple_text_vs, rid_fs, { rid: true } ],
    ];
    // 記号は距離場の 2 つの定数を前置する
    const dist = `#define _DIST_FACTOR_ (float(${DIST_FACTOR}))\n#define _DIST_LOWER_ (float(${DIST_LOWER}))\n`;
    const symbol_fs = {
        color: [ symbol_color_fs, symbol_color_rid_fs ], sdf: [ symbol_sdfield_fs, symbol_sdfield_rid_fs ],
    };
    for ( const variant of SYMBOL_VARIANTS ) {
        cases.push( [ SymbolPipeline, dist + symbol_vs, dist + symbol_fs[variant.stype][variant.rid ? 1 : 0], variant ] );
    }
    for ( const [ pipeline, vs, fs, variant ] of cases ) {
        const option = pipeline.option( PASS, new RenderState( {} ), variant );
        expect( option.shader.vertex_glsl ).toBe( immediate( vs ) );
        expect( option.shader.fragment_glsl ).toBe( immediate( fs ) );
    }
} );


test( "the line pipelines prepend the version and the variant macros, then insert the shader constants", () => {
    // `#version 300 es`、RID・PATH、ボリュームならベイク先、破線ならその要素数の上限、縁取り、矢じり、接平面の深さの順に前置する。
    // 破線の共通部分、線の太さ、縁取りの関数の順に本文の前に置き、矢印の部分 (line2_arrow) を本文の後に置く。
    // 頂点シェーダには縁取りの関数を置かず、平板の縁取りだけの頂点シェーダには線の太さも置かない
    for ( const variant of lineVariants() ) {
        let def = "#version 300 es\n" + ( variant.rid ? "#define RID\n" : "" ) + ( variant.path ? "#define PATH\n" : "" );
        if ( variant.bake !== undefined ) def += `#define ${variant.bake}\n`;
        if ( variant.dash ) def += `#define DASH\n#define DASH_MAX_ELEMENTS ${MAX_DASH_ELEMENTS}\n`;
        if ( variant.outline ) def += "#define LINE_OUTLINE\n";
        if ( variant.arrow ) def += "#define ARROW\n";
        if ( variant.ground_plane_depth ) def += "#define GROUND_PLANE_DEPTH\n";
        const vs_body = variant.bake !== undefined ? line2_vs : line_vs;
        const fs_body = variant.bake !== undefined ? line2_fs : line_fs;
        const width = !!variant.arrow || !!variant.outline;
        const vertex_width = !!variant.arrow || ( !!variant.outline && variant.bake !== undefined );
        const arrow_vs = variant.arrow ? line2_arrow_vs : "";
        const arrow_fs = variant.arrow ? line2_arrow_fs : "";
        const vs = def + ( variant.dash ? line_dash_vs : "" ) + ( vertex_width ? line_width_glsl : "" ) + vs_body + arrow_vs;
        const fs = def + ( variant.dash ? line_dash_fs : "" ) + ( width ? line_width_glsl : "" ) + ( variant.outline ? line_outline_glsl : "" ) + fs_body + arrow_fs;
        const option = LinePipeline.option( PASS, new RenderState( {} ), variant );
        expect( option.shader.vertex_glsl ).toBe( insertShaderConstantsPreamble( vs ) );
        expect( option.shader.fragment_glsl ).toBe( insertShaderConstantsPreamble( fs ) );
    }
} );


test( "the line pipelines read every fragment input from a vertex output at the same location", () => {
    // WebGPU はステージ間の location の不一致でパイプラインを作れない。WebGL2 は名前で結ぶので気付けない
    // 補間の指定もステージ間で一致しなければならないので、location と組にして比べる
    const locations = source => new Set( [ ...source.matchAll( /@location\((\d+)\)\s*(@interpolate\([^)]*\)\s*)?(\w+)\s*:/g ) ]
        .map( m => `@location(${m[1]}) ${( m[2] ?? "" ).trim()}` ) );
    const found = [];
    let checked = 0;
    for ( const variant of lineVariants() ) {
        const option = LinePipeline.option( PASS, new RenderState( {} ), variant );
        const vs = option.shader.vertex_wgsl;
        const fs = option.shader.fragment_wgsl;
        const outputs = locations( vs.match( /struct\s+Line2?Vertex\s*\{([^}]*)\}/ )?.[1] ?? "" );
        const inputs  = variant.bake !== undefined
            ? locations( fs.match( /struct\s+Line2Vertex\s*\{([^}]*)\}/ )?.[1] ?? "" )
            : locations( fs.match( /@fragment\s+fn\s+main\s*\(([\s\S]*?)\)\s*->/ )?.[1] ?? "" );
        checked += inputs.size;
        for ( const at of inputs ) {
            if ( !outputs.has( at ) ) found.push( `${JSON.stringify( variant )}: ${at}` );
        }
    }
    expect( checked ).toBeGreaterThan( 0 );
    expect( found ).toEqual( [] );
} );


test( "the volume lines keep their inter-stage variables within the WebGPU default limit", () => {
    // maxInterStageShaderVariables の既定は 16 で、フラグメントの入力ではビルトインの front_facing なども 1 個ずつ数える
    const LIMIT = 16;
    const found = [];
    let checked = 0;
    for ( const variant of lineVariants().filter( v => v.bake !== undefined ) ) {
        const option = LinePipeline.option( PASS, new RenderState( {} ), variant );
        const label  = JSON.stringify( variant );
        const vs_match  = option.shader.vertex_wgsl.match( /struct\s+Line2Vertex\s*\{([^}]*)\}/ );
        const fs_match  = option.shader.fragment_wgsl.match( /struct\s+Line2Vertex\s*\{([^}]*)\}/ );
        expect( [ label, vs_match !== null, fs_match !== null ] ).toEqual( [ label, true, true ] );
        const vs_struct = vs_match[1];
        const fs_struct = fs_match[1];
        const outputs  = [ ...vs_struct.matchAll( /@location\((\d+)\)/g ) ].map( m => Number( m[1] ) );
        const inputs   = new Set( [ ...fs_struct.matchAll( /@location\((\d+)\)/g ) ].map( m => m[1] ) );
        const builtins = [ ...fs_struct.matchAll( /@builtin\((front_facing|sample_index|sample_mask)\)/g ) ].length;
        checked += inputs.size;
        if ( Math.max( ...outputs ) > LIMIT - 1 ) found.push( `${label}: vertex output location ${Math.max( ...outputs )}` );
        if ( inputs.size > LIMIT - builtins ) found.push( `${label}: ${inputs.size} fragment inputs and ${builtins} builtins` );
    }
    expect( checked ).toBeGreaterThan( 0 );
    expect( found ).toEqual( [] );
} );


test( "the dashed line declares the dash attributes and flat piece values only in its variant", () => {
    const solid  = LinePipeline.option( PASS, new RenderState( {} ), { rid: false, path: true } );
    const dashed = LinePipeline.option( PASS, new RenderState( {} ), { rid: false, path: true, dash: true } );
    expect( dashed.vertex_buffers[0].attributes ).toEqual( expect.arrayContaining( [
        { name: "a_dash_start", location: 4, format: "float32x3" },
        { name: "a_dash_end",   location: 5, format: "float32x3" },
        { name: "a_dash_t",     location: 6, format: "float32" },
    ] ) );
    expect( dashed.shader.vertex_wgsl ).toMatch( /@location\(4\)\s*a_dash_start\s*:\s*vec3<f32>/ );
    // ピースの端と周期の数は、どの頂点の値を使っても同じになるよう補間しない
    for ( const name of [ "dash_start", "dash_end", "dash_cycles_dir" ] ) {
        expect( dashed.shader.vertex_wgsl ).toMatch( new RegExp( `@interpolate\\(flat\\)\\s*${name}\\s*:` ) );
        expect( dashed.shader.fragment_wgsl ).toMatch( new RegExp( `@interpolate\\(flat\\)\\s*v_${name}\\s*:` ) );
        expect( dashed.shader.vertex_glsl ).toMatch( new RegExp( `flat out highp \\w+\\s+v_${name};` ) );
        expect( dashed.shader.fragment_glsl ).toMatch( new RegExp( `flat in highp \\w+\\s+v_${name};` ) );
    }
    expect( dashed.bind_group_layouts ).toEqual( solid.bind_group_layouts );
    // 共通部分は本文の precision より前に入るので、自分の precision の後で uniform を 1 回だけ宣言する
    const fs = dashed.shader.fragment_glsl;
    expect( fs.indexOf( "precision highp float;" ) ).toBeGreaterThan( -1 );
    expect( fs.indexOf( "precision highp float;" ) ).toBeLessThan( fs.search( /\buniform\b[^;]*\bu_dash_cycle\b/ ) );
    for ( const name of [ "u_sparam", "u_dash_cycle", "u_dash_ends", "u_dash_count", "u_dash_gap_fill", "u_dash_gap_color" ] ) {
        expect( fs.match( new RegExp( `\\buniform\\b[^;]*\\b${name}\\b`, "g" ) ) ).toHaveLength( 1 );
    }
    expect( dashed.shader.vertex_wgsl ).toMatch( /fn dashCycles\(/ );
    expect( dashed.shader.fragment_wgsl ).toMatch( /fn dashPhase\(/ );
    // 破線の uniform は共有のブロックの構造体には現れるが、実線のシェーダは参照しない
    expect( solid.shader.vertex_wgsl ).not.toMatch( /u_draw\.u_dash_|a_dash_/ );
    expect( solid.shader.fragment_wgsl ).not.toMatch( /u_draw\.u_dash_/ );
    expect( solid.vertex_buffers[0].attributes.map( a => a.name ).filter( name => name.startsWith( "a_dash_" ) ) ).toEqual( [] );
} );


test( "only the lines with the outline or arrows read the outline uniforms", () => {
    const outline_uniforms = /u_draw\.u_(core_half|outline_width|outline_color|line_pass)\b/;
    for ( const variant of lineVariants() ) {
        const option = LinePipeline.option( PASS, new RenderState( {} ), variant );
        const wgsl = option.shader.vertex_wgsl + option.shader.fragment_wgsl;
        // 矢印の線は、縁取りが無くても矢じりの外形を求める関数が縁取りの幅を参照する
        expect( [ JSON.stringify( variant ), outline_uniforms.test( wgsl ) ] ).toEqual( [ JSON.stringify( variant ), !!variant.outline || !!variant.arrow ] );
    }
    // 縁取りは uniform だけで足し、頂点属性とバインディングは変えない
    for ( const bake of [ undefined, "GROUND", "STRUCTURE", "GROUND_AND_STRUCTURE" ] ) {
        const plain   = LinePipeline.option( PASS, new RenderState( {} ), { rid: false, path: false, bake } );
        const outline = LinePipeline.option( PASS, new RenderState( {} ), { rid: false, path: false, bake, outline: true } );
        expect( outline.bind_group_layouts ).toBe( plain.bind_group_layouts );
        expect( outline.vertex_buffers ).toEqual( plain.vertex_buffers );
    }
} );


test( "only the lines that take the depth of the ground plane read a_up and replace the depth of the widened vertices", () => {
    for ( const variant of lineVariants() ) {
        const option = LinePipeline.option( PASS, new RenderState( {} ), variant );
        const label = JSON.stringify( variant );
        const gpd = !!variant.ground_plane_depth;
        expect( [ label, /@location\(11\)\s*a_up\s*:\s*vec3<f32>/.test( option.shader.vertex_wgsl ) ] ).toEqual( [ label, gpd ] );
        // 宣言ではなく、押し出した頂点の z に入れる呼び出しを数える
        const wgsl_calls = option.shader.vertex_wgsl.match( /\bclip\.z\s*=\s*groundPlaneDepth\(/g ) ?? [];
        expect( [ label, wgsl_calls.length ] ).toEqual( [ label, gpd ? 1 : 0 ] );
        const glsl = new ShaderPreprocessor( { includes: {}, defines: {} } ).process( option.shader.vertex_glsl.replace( /^#version.*\n/, "" ), "line.vert" );
        const glsl_calls = glsl.match( /\bgl_Position\.z\s*=\s*groundPlaneDepth\(/g ) ?? [];
        expect( [ label, glsl_calls.length ] ).toEqual( [ label, gpd ? 1 : 0 ] );
        expect( [ label, option.vertex_buffers[0].attributes.filter( a => a.name === "a_up" ) ] )
            .toEqual( [ label, gpd ? [ { name: "a_up", location: 11, format: "float32x3" } ] : [] ] );
    }
} );


test.each( [ "GROUND", "STRUCTURE", "GROUND_AND_STRUCTURE" ] )( "the volume line baked to %s with arrows uses the layouts and attributes of the one without", bake => {
    const plain = LinePipeline.option( PASS, new RenderState( {} ), { rid: false, path: false, bake } );
    const arrow = LinePipeline.option( PASS, new RenderState( {} ), { rid: false, path: false, bake, arrow: true } );
    expect( arrow.bind_group_layouts ).toBe( plain.bind_group_layouts );
    expect( arrow.vertex_buffers ).toEqual( plain.vertex_buffers );
} );


test( "only the arrowed volume lines widen the volume and shape the arrowheads", () => {
    for ( const variant of lineVariants() ) {
        const option = LinePipeline.option( PASS, new RenderState( {} ), variant );
        const label = JSON.stringify( variant );
        const arrow = !!variant.arrow;
        // 定義ではなく呼び出しを探す
        expect( [ label, /\barrowWiden\(\s*&width/.test( option.shader.vertex_wgsl ) ] ).toEqual( [ label, arrow ] );
        // 縁取りのある矢印線は、矢じりの形を縁取りの断面と一緒に求める
        expect( [ label, /=\s*arrowCut\(/.test( option.shader.fragment_wgsl ) ] ).toEqual( [ label, arrow && !variant.outline ] );
        expect( [ label, /=\s*arrowOutlineSection\(/.test( option.shader.fragment_wgsl ) ] ).toEqual( [ label, arrow && !!variant.outline ] );
    }
} );


test.each( [ "GROUND", "STRUCTURE", "GROUND_AND_STRUCTURE" ] )( "the dashed volume line baked to %s uses the layouts of the solid one and its own dash attributes", bake => {
    const solid  = LinePipeline.option( PASS, new RenderState( {} ), { rid: false, path: true, bake } );
    const dashed = LinePipeline.option( PASS, new RenderState( {} ), { rid: false, path: true, bake, dash: true } );
    expect( dashed.bind_group_layouts ).toEqual( solid.bind_group_layouts );
    expect( dashed.vertex_buffers[0].attributes ).toEqual( [
        ...solid.vertex_buffers[0].attributes,
        { name: "a_dash_start", location: 9,  format: "float32x3" },
        { name: "a_dash_end",   location: 10, format: "float32x3" },
        { name: "a_dash_range", location: 11, format: "float32x2" },
    ] );
    expect( dashed.shader.vertex_wgsl ).toMatch( /@location\(9\)\s*a_dash_start\s*:\s*vec3<f32>/ );
    expect( dashed.shader.vertex_wgsl ).toMatch( /@location\(10\)\s*a_dash_end\s*:\s*vec3<f32>/ );
    expect( dashed.shader.vertex_wgsl ).toMatch( /@location\(11\)\s*a_dash_range\s*:\s*vec2<f32>/ );
    // プリズムのどの頂点の値を使っても同じになるよう補間しない
    for ( const name of [ "dash_start", "dash_end", "dash_param", "dash_center_start", "dash_center_end" ] ) {
        expect( dashed.shader.vertex_wgsl ).toMatch( new RegExp( `@interpolate\\(flat\\)\\s*${name}\\s*:` ) );
        expect( dashed.shader.fragment_wgsl ).toMatch( new RegExp( `@interpolate\\(flat\\)\\s*${name}\\s*:` ) );
        expect( dashed.shader.vertex_glsl ).toMatch( new RegExp( `flat out highp \\w+\\s+v_${name};` ) );
        expect( dashed.shader.fragment_glsl ).toMatch( new RegExp( `flat in highp \\w+\\s+v_${name};` ) );
    }
    const fs = dashed.shader.fragment_glsl;
    for ( const name of [ "u_sparam", "u_dash_cycle", "u_dash_ends", "u_dash_count", "u_dash_gap_fill", "u_dash_gap_color" ] ) {
        expect( fs.match( new RegExp( `\\buniform\\b[^;]*\\b${name}\\b`, "g" ) ) ).toHaveLength( 1 );
    }
    expect( dashed.shader.vertex_wgsl ).toMatch( /fn dashCycles\(/ );
    expect( dashed.shader.fragment_wgsl ).toMatch( /fn dashPhase\(/ );
    expect( solid.shader.vertex_wgsl ).not.toMatch( /u_draw\.u_dash_|a_dash_/ );
    expect( solid.shader.fragment_wgsl ).not.toMatch( /u_draw\.u_dash_|dash_param/ );
    expect( solid.vertex_buffers[0].attributes.map( a => a.name ).filter( name => name.startsWith( "a_dash_" ) ) ).toEqual( [] );
} );


test( "the polygon pipelines prepend the version and the variant macros, then insert the shader constants", () => {
    // `#version 300 es`、RID、ベイクするならベイク先の順に前置する。押し出しの向きは GLSL を変えない
    for ( const variant of polygonVariants() ) {
        let def = "#version 300 es\n" + ( variant.rid ? "#define RID\n" : "" );
        if ( variant.bake !== undefined ) def += `#define ${variant.bake}\n`;
        const vs = def + ( variant.bake !== undefined ? polygon2_vs : polygon_vs );
        const fs = def + ( variant.bake !== undefined ? polygon2_fs : polygon_fs );
        const option = PolygonPipeline.option( PASS, new RenderState( {} ), variant );
        expect( option.shader.vertex_glsl ).toBe( insertShaderConstantsPreamble( vs ) );
        expect( option.shader.fragment_glsl ).toBe( insertShaderConstantsPreamble( fs ) );
    }
} );


test( "the rastermap tiles pipelines insert the shader constants into the GLSL the material assembled", () => {
    // マテリアルの createShader が `#version 300 es` まで組み、ディスクリプタが定数のプリアンブルを差し込む
    for ( const variant of RASTERMAP_VARIANTS ) {
        const sources = rastermapSources( variant );
        const option = RastermapTilesPolygonPipeline.option( PASS, new RenderState( {} ), sources );
        expect( option.shader.vertex_glsl ).toBe( insertShaderConstantsPreamble( sources.vertex.glsl ) );
        expect( option.shader.fragment_glsl ).toBe( insertShaderConstantsPreamble( sources.fragment.glsl ) );
    }
} );


test( "every non-sampler uniform of the rastermap tiles GLSL is in a uniform block of its pipeline", () => {
    // エンコーダは uniform をブロック単位で送る。ブロックにない値は WebGL2 で 0 のままになるため、生成時に検出する。
    const found = [];
    for ( const variant of RASTERMAP_VARIANTS ) {
        const option = RastermapTilesPipeline.option( PASS, new RenderState( {} ), variant );
        const formats = option.bind_group_layouts.flatMap( layout => layout.entries ).flatMap( e => e.format ? [ e.format ] : [] );
        for ( const stage of [ "vertex_glsl", "fragment_glsl" ] ) {
            // 空の LUT の uniform は MAPRAY_USE_SKY_VIEW の中だけにあり、このマテリアルは立てない
            const source = option.shader[stage]
                .replace( /#ifdef MAPRAY_USE_SKY_VIEW[\s\S]*?#endif/g, "" )
                .replace( /\/\*[\s\S]*?\*\//g, "" ).replace( /\/\/[^\n]*/g, "" );
            for ( const m of source.matchAll( /^\s*uniform\s+(?:highp\s+|mediump\s+|lowp\s+)?(\w+)\s+(\w+)/gm ) ) {
                if ( /^sampler/.test( m[1] ) ) continue;
                if ( !formats.some( format => format.get( m[2] ) !== undefined ) ) {
                    found.push( `${JSON.stringify( variant )} ${stage}: ${m[2]}` );
                }
            }
        }
    }
    expect( [ ...new Set( found.map( f => f.replace( /^.*: /, "" ) ) ) ] ).toEqual( [] );
} );


test( "the rastermap tiles WGSL reads only the fields of RastermapVertex", () => {
    const found = new Set();
    for ( const variant of RASTERMAP_VARIANTS ) {
        const option = RastermapTilesPipeline.option( PASS, new RenderState( {} ), variant );
        for ( const stage of [ "vertex_wgsl", "fragment_wgsl" ] ) {
            const source = option.shader[stage];
            const struct = source.match( /struct RastermapVertex\s*\{([^}]*)\}/ );
            const fields = new Set( [ ...struct[1].matchAll( /(\w+)\s*:/g ) ].map( m => m[1] ) );
            for ( const m of source.matchAll( /\b(?:in|vout)\.(\w+)/g ) ) {
                if ( !fields.has( m[1] ) ) found.add( `${stage}: ${m[0]}` );
            }
        }
    }
    expect( [ ...found ] ).toEqual( [] );
} );


// 本体から、implicit な微分でサンプリングする関数 (`textureSample` を直に、または呼び出し先で使うもの) が
// 分岐の中で呼ばれている箇所。WGSL は一様でない制御の中でこれを呼ぶとパイプラインを作れない
function samplesInBranches( wgsl )
{
    const bodies = new Map();
    for ( const m of wgsl.matchAll( /fn\s+(\w+)\s*\([^{]*\{/g ) ) {
        let depth = 1, i = m.index + m[0].length;
        const start = i;
        for ( ; depth > 0; ++i ) depth += ( wgsl[i] === "{" ) - ( wgsl[i] === "}" );
        bodies.set( m[1], wgsl.slice( start, i - 1 ) );
    }
    const sampling = new Set( [ "textureSample" ] );
    for ( let grown = true; grown; ) {
        grown = false;
        for ( const [ name, body ] of bodies ) {
            if ( sampling.has( name ) ) continue;
            if ( [ ...sampling ].some( s => new RegExp( `\\b${s}\\s*\\(` ).test( body ) ) ) {
                sampling.add( name );
                grown = true;
            }
        }
    }
    const found = [];
    for ( const [ name, body ] of bodies ) {
        let depth = 0;
        for ( let i = 0; i < body.length; ++i ) {
            if ( body[i] === "{" ) ++depth;
            else if ( body[i] === "}" ) --depth;
            else if ( depth > 0 && /[A-Za-z_]/.test( body[i] ) && !/\w/.test( body[i - 1] ?? "" ) ) {
                const call = body.slice( i ).match( /^(\w+)\s*\(/ );
                if ( call !== null && sampling.has( call[1] ) ) found.push( `${name}: ${call[1]}` );
            }
        }
    }
    return found;
}


test( "the rastermap tiles WGSL samples with implicit derivatives only outside branches", () => {
    const found = new Set();
    for ( const variant of RASTERMAP_VARIANTS ) {
        const option = RastermapTilesPipeline.option( PASS, new RenderState( {} ), variant );
        for ( const f of samplesInBranches( option.shader.fragment_wgsl ) ) found.add( f );
    }
    expect( [ ...found ] ).toEqual( [] );
} );


test( "the branch detector finds a sample in a branch", () => {
    const wgsl = `fn base() -> vec4<f32> { return textureSample( u_t, u_t_sampler, vec2<f32>( 0.0 ) ); }
fn color( x : f32 ) -> vec4<f32> {
    let a = base();
    if ( 0.0 < x ) { return base(); }
    return a;
}`;
    expect( samplesInBranches( wgsl ) ).toEqual( [ "color: base" ] );
} );


test( "the B3D pipelines prepend the version and the variant preamble, then insert the shader constants", () => {
    // `#version 300 es` を前置し、RID はパレットインデックスの関数を、それ以外は
    // クリップの着色・点光源・大気のモード・法線の有無のプリアンブルと影・LDR 出力・大気・点光源の部品を前置する
    const atm = { [AtmosphereLightingMode.PHYSICAL]: "ATMOSPHERE_PHYSICAL",
                  [AtmosphereLightingMode.SIMPLE]: "ATMOSPHERE_SIMPLE", [AtmosphereLightingMode.OFF]: "ATMOSPHERE_OFF" };
    for ( const variant of b3dVariants() ) {
        let vs, fs;
        if ( variant.rid ) {
            vs = "#version 300 es\n" + b3d_rid_vs;
            fs = "#version 300 es\n" + FEATURE_ID_FS_PREAMBLE + b3d_rid_fs;
        }
        else {
            const lines = [ "#version 300 es" ];
            if ( variant.clip_coloring ) lines.push( "#define CLIP_COLORING" );
            if ( variant.punctual ) {
                lines.push( "#define HAS_PUNCTUAL", ...Object.entries( punctualShaderDefines() ).filter( ( [ name ] ) => name !== "HAS_PUNCTUAL" ).map( ( [ name, value ] ) => `#define ${name} ${value}` ) );
            }
            lines.push( `#define ${atm[variant.lighting]}`, "#define HAS_NORMAL" );
            if ( !( variant.has_normal ?? true ) ) lines.push( "#define B3D_NO_NORMAL" );
            const preamble = lines.join( "\n" ) + "\n";
            vs = preamble + b3d_vs;
            fs = preamble + csm_shadow_glsl + ldr_output_glsl + atmosphere_ground_glsl
               + ( variant.punctual ? punctual_glsl : "" ) + b3d_fs;
        }
        const option = B3dPipeline.option( PASS, new RenderState( {} ), variant );
        expect( option.shader.vertex_glsl ).toBe( insertShaderConstantsPreamble( vs ) );
        expect( option.shader.fragment_glsl ).toBe( insertShaderConstantsPreamble( fs ) );
    }
} );


test( "the B3D pipelines declare only the vertex attributes the tile has", () => {
    const names = variant => B3dPipeline.option( PASS, new RenderState( {} ), variant )
        .vertex_buffers.flatMap( buffer => buffer.attributes.map( a => a.name ) );
    expect( names( { has_normal: true, has_texcoord: true } ) ).toEqual( [ "a_position", "a_normal", "a_texcoord" ] );
    expect( names( { has_normal: false, has_texcoord: true } ) ).toEqual( [ "a_position", "a_texcoord" ] );
    expect( names( { has_normal: true, has_texcoord: false } ) ).toEqual( [ "a_position", "a_normal" ] );
    expect( names( { rid: true, has_feature_index: true } ) ).toEqual( [ "a_position", "a_feature_index" ] );
    expect( names( { rid: true, has_feature_index: false } ) ).toEqual( [ "a_position" ] );
} );


// --- ビューのブロック u_view ------------------------------------------------------

// 読まない側の表。glTF は WGSL の検査を model_pipeline_wgsl_tests がするので、ここではレイアウトだけを見る
const STUB_SHADERS = {
    vertex:   { glsl: "#version 300 es\nvoid main() { gl_Position = vec4( 0.0 ); }\n", wgsl: "@vertex fn main() -> @builtin(position) vec4<f32> { return vec4<f32>(); }\n" },
    fragment: { glsl: "#version 300 es\nprecision highp float;\nout vec4 c;\nvoid main() { c = vec4( 1.0 ); }\n", wgsl: "@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(); }\n" },
};
const LAYOUT_ONLY = {
    ModelPipeline:           [ v => ModelPipeline.option( PASS, new RenderState( {} ), v ), [ ...Object.values( MODEL_VARIANTS ), ...Object.values( MODEL_WGSL_VARIANTS ) ] ],
    PointCloudPipeline:      [ v => PointCloudPipeline.option( PASS, new RenderState( {} ), v, STUB_SHADERS ), [ { rid: false }, { rid: true } ] ],
    PointCloudDebugPipeline: [ v => PointCloudDebugPipeline.option( PASS, new RenderState( {} ), v ), [ {}, { face: true } ] ],
};


/** 表の全部のディスクリプタとバリアントの、グループ 0 のレイアウト */
function groupZeroLayouts()
{
    const out = [];
    forEachOption( ( name, variant, option ) => out.push( [ name, variant, option ] ), true );
    for ( const [ name, [ make, variants ] ] of Object.entries( LAYOUT_ONLY ) ) {
        for ( const variant of variants ) out.push( [ name, variant, make( variant ) ] );
    }
    return out.map( ( [ name, variant, option ] ) =>
        [ name, variant, option, option.bind_group_layouts.find( layout => layout.group === 0 ) ] );
}


const VIEW_READERS = [
    "B3dCubePipeline", "CloudPipeline", "ContourSurfacePipeline", "FlakeBboxPipeline", "FlatColorPipeline", "ImageIconPipeline", "LinePipeline",
    "ModelPipeline", "MoonPipeline", "PinPipeline", "PolygonPipeline", "RastermapTilesPipeline", "SimpleTextPipeline",
    "StarPipeline", "SunPipeline", "SurfacePipeline", "SymbolPipeline", "TextPipeline",
    "Tiles3DPipeline", "WaterPipeline", "WireframePipeline",
];


test( "the pipelines that read the view block put u_view right after u_draw in group 0, and the sky and point clouds have none", () => {
    const layouts = groupZeroLayouts();
    const readers = new Set();
    const misplaced = [];
    for ( const [ name, variant, , layout ] of layouts ) {
        const entries = layout?.entries ?? [];
        const at = entries.findIndex( entry => entry.name === "u_view" );
        if ( at < 0 ) continue;
        readers.add( name );
        if ( entries[at] !== SHARED_BLOCK_ENTRIES.view || at === 0 || entries[at - 1].name !== "u_draw" ) {
            misplaced.push( `${name} ${JSON.stringify( variant )}` );
        }
    }
    expect( misplaced ).toEqual( [] );
    expect( [ ...readers ].sort() ).toEqual( VIEW_READERS );
    for ( const name of [ "SkyPipeline", "PointCloudPipeline", "PointCloudDebugPipeline" ] ) {
        expect( layouts.some( ( [ n ] ) => n === name ) ).toBe( true );
        expect( readers.has( name ) ).toBe( false );
    }
} );


test( "every variant whose WGSL reads u_view has the u_view entry, and every scene variant of a reader has it", () => {
    const missing = [];
    for ( const [ name, variant, option, layout ] of groupZeroLayouts() ) {
        const has = ( layout?.entries ?? [] ).includes( SHARED_BLOCK_ENTRIES.view );
        const reads = /\bu_view\./.test( ( option.shader.vertex_wgsl ?? "" ) + ( option.shader.fragment_wgsl ?? "" ) );
        if ( reads && !has ) missing.push( `${name} ${JSON.stringify( variant )}: reads u_view` );
    }
    expect( missing ).toEqual( [] );
    // glTF の RID と深度だけのバリアントは u_draw だけを持つ。ほかのバリアントは全部持つ
    const model = groupZeroLayouts().filter( ( [ name ] ) => name === "ModelPipeline" );
    const without = model.filter( ( [ , , , layout ] ) => !layout.entries.includes( SHARED_BLOCK_ENTRIES.view ) );
    expect( without.length ).toBeGreaterThan( 0 );
    expect( without.filter( ( [ , variant ] ) => !variant.rid_material && !variant.depth_only ).map( ( [ , v ] ) => JSON.stringify( v ) ) ).toEqual( [] );
} );


test( "no other block of a pipeline that reads u_view holds a member named like a u_view member", () => {
    // GLSL では u_view の全部のメンバーがグローバルの名前になる。描画ごとのブロックに同じ名前があると、マテリアルが書いた値と
    // u_view の値のどちらを読むかが決まらず、リンクできない
    const view_names = SHARED_BLOCK_ENTRIES.view.format.uniforms.map( u => u.name );
    const clashes = new Set();
    for ( const [ name, , , layout ] of groupZeroLayouts() ) {
        const entries = layout?.entries ?? [];
        if ( !entries.includes( SHARED_BLOCK_ENTRIES.view ) ) continue;
        for ( const entry of entries ) {
            if ( entry === SHARED_BLOCK_ENTRIES.view || entry.format === undefined ) continue;
            for ( const member of view_names ) {
                if ( entry.format.get( member ) !== undefined ) clashes.add( `${name} ${entry.name}.${member}` );
            }
        }
    }
    expect( [ ...clashes ] ).toEqual( [] );
} );
