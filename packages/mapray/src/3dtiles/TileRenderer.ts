import RenderStage, { type PickTileScene, B3D_STATE, facedState } from "../RenderStage";
import RenderState from "../gpu/RenderState";
import type Viewer from "../Viewer";
import GeoMath, { Matrix, Vector3 } from "../GeoMath";
import Mesh, { MeshData } from "../Mesh";
import Texture from "../Texture";
import Tiles3DMaterial from "./Tiles3DMaterial";
import type Tiles3DNode from "./Tiles3DNode";
import type { Tiles3DEmptyNode } from "./Tiles3DNode";
import type Tiles3DNodeContent from "./Tiles3DNodeContent";
import type TileTree from "./TileTree";
import type StyleApplier from "./style/StyleApplier";
import type { Tiles3DLoadContext } from "./Tiles3DLoadContext";
import type MaterialHook from "../MaterialHook";
import ShadowCasterCulling from "../ShadowCasterCulling";
import LightShadow from "../LightShadow";
import * as AtmosphereLighting from "../AtmosphereLighting";
import { AtmosphereLightingMode } from "../AtmosphereLighting";
import { pbrShaderBits, type PrimitiveMaterialProps } from "./primitiveMaterial";
import { MaprayError, LogSource } from "../MaprayError";


// 描画のたびに行列を作らない
const TO_GOCS_SCRATCH = GeoMath.createMatrix();
const TO_VIEW_SCRATCH = GeoMath.createMatrix();
const TO_CLIP_SCRATCH = GeoMath.createMatrix();
const WORLD_MATRIX_SCRATCH = GeoMath.createMatrix();
const VERTICAL_OFFSET_SCRATCH = GeoMath.createVector3();
const FILL_OFFSET_SCRATCH = GeoMath.createVector3();


/** 箱のメッシュ ([-1, 1]^3) を画面全体へ広げる。深度は使わないので 0.5 */
const FULL_SCREEN_CLIP: Matrix = GeoMath.createMatrix( [ 1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 0, 0,  0, 0, 0.5, 1 ] );

const STENCIL_KEEP_EQUAL: RenderState.StencilFace = {
    compare: RenderState.CompareFunc.EQUAL, fail_op: RenderState.StencilOp.KEEP, depth_fail_op: RenderState.StencilOp.KEEP, pass_op: RenderState.StencilOp.KEEP,
};
const STENCIL_REPLACE_ALWAYS: RenderState.StencilFace = {
    compare: RenderState.CompareFunc.ALWAYS, fail_op: RenderState.StencilOp.KEEP, depth_fail_op: RenderState.StencilOp.KEEP, pass_op: RenderState.StencilOp.REPLACE,
};

/** フォールバックの箱の中 (ステンシルが 1 のピクセル) だけに描く */
const FILL_STENCIL: RenderState.Stencil = { front: STENCIL_KEEP_EQUAL, back: STENCIL_KEEP_EQUAL, reference: 1, read_mask: 0xFF };

const tile_states: RenderState[] = [];

/**
 * タイルのレンダーステート。表裏と両面は {@link facedState} で付ける
 *
 * `B3D_STATE` は RenderStage との循環 import で読み込み時には未定義なので、最初に使うときに作る。
 * 半透明は深度を書かない。style の alpha が 1 未満を普通に合成すると、フレームバッファの alpha が変わり、LDR と HDR で絵が変わる
 */
function tileState( translucent: boolean, in_fill: boolean ): RenderState
{
    const k = ( translucent ? 1 : 0 ) + ( in_fill ? 2 : 0 );
    return tile_states[k] ??= B3D_STATE.with( { blend:       translucent ? RenderState.ALPHA_BLEND : null,
                                                  depth_write: !translucent,
                                                  stencil:     in_fill ? FILL_STENCIL : null } );
}

/**
 * フォールバック描画のバウンディングボックスはステンシルだけに書き込む。
 * カメラがボックスの内側にあると外向きの面が裏面になるため、両面を描画する。
 * 外側から見る場合、奥の面は手前の面の内側に収まるため、ステンシルを更新するピクセルは増えない。
 */
const BOX_MARK_STATE = new RenderState( {
    depth_write: false, color_write: false, cull: RenderState.CullMode.NONE,
    stencil: { front: STENCIL_REPLACE_ALWAYS, back: STENCIL_REPLACE_ALWAYS, reference: 1, read_mask: 0xFF },
} );

/** 箱のピクセルのステンシルを 0 へ戻す。親が深度を書いた後なので深度テストも切る */
const BOX_UNMARK_STATE = BOX_MARK_STATE.with( {
    depth_test: false,
    stencil: { front: STENCIL_REPLACE_ALWAYS, back: STENCIL_REPLACE_ALWAYS, reference: 0, read_mask: 0xFF },
} );

/** 不透明パスで、PBR 以外のタイルを描く順。半透明はあとから、遠いものから描く */
const TILE_CATEGORY_DRAW_ORDER = [
    "basic", "texture", "textureUnlit", "textureVertexColor", "textureVertexColorUnlit", "vertexColor", "vertexColorUnlit", "unlit",
    "styled", "styledUnlit", "styledTexture", "styledTextureUnlit", "styledTextureVertexColor", "styledTextureVertexColorUnlit",
    "styledVertexColor", "styledVertexColorUnlit",
] as const;

type TileCategory = typeof TILE_CATEGORY_DRAW_ORDER[number];


/**
 * タイルを描く。マテリアルの使い分け、半透明、フック、影の深度、pick、
 * 読み込み中の穴埋め、境界箱を担当する。白テクスチャと箱メッシュはここで持つ。
 * @internal
 */
class TileRenderer {

    private _scene: TileRenderer.Scene;

    // material_hook の log_count のうち見た件数と、この Viewer の GLEnv の logsFor のうち出し終えた件数
    private _hook_logs_of: MaterialHook | null = null;
    private _hook_logs_seen: number = 0;
    private _hook_logs_logged: number = 0;

    private _viewer: Viewer;

    private _style_applier: TileRenderer.Style;

    private _shader_cache: object;

    private _basic_material!: Tiles3DMaterial;

    private _texture_material!: Tiles3DMaterial;

    private _texture_unlit_material!: Tiles3DMaterial;

    private _texture_vertex_color_material!: Tiles3DMaterial;

    private _texture_vertex_color_unlit_material!: Tiles3DMaterial;

    private _vertex_color_material!: Tiles3DMaterial;

    private _vertex_color_unlit_material!: Tiles3DMaterial;

    private _unlit_material!: Tiles3DMaterial;

    /** 穴埋めと境界箱用。大気の色は掛けない */
    private _box_material!: Tiles3DMaterial;

    private _styled_material!: Tiles3DMaterial;

    private _styled_unlit_material!: Tiles3DMaterial;

    // REPLACE 以外で使う。元の色が残るので、テクスチャと頂点色の有無でも分ける
    private _styled_texture_material?: Tiles3DMaterial;

    private _styled_texture_unlit_material?: Tiles3DMaterial;

    private _styled_texture_vertex_color_material?: Tiles3DMaterial;

    private _styled_texture_vertex_color_unlit_material?: Tiles3DMaterial;

    private _styled_vertex_color_material?: Tiles3DMaterial;

    private _styled_vertex_color_unlit_material?: Tiles3DMaterial;

    private _rid_material!: Tiles3DMaterial;

    private _rid_styled_material!: Tiles3DMaterial;

    private _box_mesh: Mesh;

    private _white_texture: Texture;

    private _atm_mode: AtmosphereLightingMode;

    // 影の深度パスはカスケードごと・タイルごとに呼ぶので、行列を使い回す
    private readonly _shadow_gocs_scratch: Matrix = GeoMath.createMatrix();

    private readonly _shadow_clip_scratch: Matrix = GeoMath.createMatrix();

    /** 不透明パスで見つけた半透明タイル。半透明パスで描いて空にする */
    private _deferred_tiles: Tiles3DNodeContent.TileMeshData[] = [];

    /** 未ロードの箱を埋める親のうち、半透明パスで描くもの。tiles は不透明パスで描かなかった半透明タイルだけ */
    private _deferred_fill_groups: TileRenderer.FillGroup[] = [];


    /**
     * @param scene  鉛直オフセットと、pick の登録に使うシーン
     * @param viewer  描画先
     * @param shader_cache  マテリアルをシーン間で共有するキャッシュ
     * @param style_applier  スタイルと style テクスチャ
     * @param atm_mode  大気ライティングの初期値
     */
    constructor( scene: TileRenderer.Scene, viewer: Viewer, shader_cache: object, style_applier: TileRenderer.Style,
                 atm_mode: AtmosphereLightingMode )
    {
        this._scene = scene;
        this._viewer = viewer;
        this._style_applier = style_applier;
        this._shader_cache = shader_cache;
        this._atm_mode = atm_mode;

        this._white_texture = new Texture( viewer.glenv, null, { usage: Texture.Usage.COLOR, color: [ 1.0, 1.0, 1.0, 1.0 ] } );

        this._ensureMaterialsForCurrentMode();

        this._box_mesh = this._createBoxMesh();
    }


    /**
     * 走査で決まったタイルを描く。未ロードの場所は、ステンシルで粗いタイルに差し替える
     * @param translucent  false は不透明だけを描き、半透明のタイルを覚える。true は覚えたタイルを描く。省略時は両方を描く
     */
    draw( stage: RenderStage, tiles: TileRenderer.Tiles, translucent?: boolean ): void
    {
        this._draw( stage, tiles, translucent );
    }


    private _draw( stage: RenderStage, tiles: TileRenderer.Tiles, translucent?: boolean ): void
    {
        if ( translucent === true ) {
            this._drawDeferredTranslucentTiles( stage );
            return;
        }

        const defer = translucent === false;
        this._deferred_tiles = [];
        this._deferred_fill_groups = [];

        const deferred = this._drawTile( stage, tiles.getRenderTileList(), defer, false );

        const fill_groups = groupEmptyNodesByParent( tiles.getEmptyNodes() );
        if ( fill_groups.length > 0 ) {
            this._deferred_fill_groups = this._drawFillGroups( stage, fill_groups, group => this._drawTile( stage, group.tiles, defer, true ) );
        }
        this._deferred_tiles = deferred;
    }


    /**
     * 1 つの描画をエンコーダへ積む
     *
     * @param send  マテリアルへ描画ごとの値を送る
     */
    private _emitDraw( stage: RenderStage, material: Tiles3DMaterial, mesh: Mesh, state: RenderState, send: () => void ): void
    {
        material.setMeshContents( mesh, this._scene.material_hook ?? undefined );
        stage.entity_pass.encodeMesh( material, mesh, state, send );
    }


    private _getTranslucentViewZ( stage: RenderStage, tile: Tiles3DNodeContent.TileMeshData ): number
    {
        const center = tile.node?.getBoundingBox().getCenter() ??
                       [ tile.gocs_matrix[12], tile.gocs_matrix[13], tile.gocs_matrix[14] ];
        const view = stage.gocs_to_view;
        return view[2] * center[0] + view[6] * center[1] + view[10] * center[2] + view[14];
    }


    /**
     * 不透明パスで覚えた半透明タイルを描く。無ければ何もしない (ステンシルも作らない)
     */
    private _drawDeferredTranslucentTiles( stage: RenderStage ): void
    {
        const deferred = this._deferred_tiles;
        const deferred_groups = this._deferred_fill_groups;
        this._deferred_tiles = [];
        this._deferred_fill_groups = [];
        // 不透明パスの _drawTile と同じ判定。マテリアルもそこで用意してある
        const use_grid = stage.punctual_grid?.enabled === true;

        const items = deferred.map( tile => ( { tile, fill_group: undefined as TileRenderer.FillGroup | undefined } ) );
        for ( const fill_group of deferred_groups ) {
            for ( const tile of fill_group.tiles ) {
                items.push( { tile, fill_group } );
            }
        }
        items.sort( ( a, b ) => this._getTranslucentViewZ( stage, a.tile ) - this._getTranslucentViewZ( stage, b.tile ) );

        let begin = 0;
        while ( begin < items.length ) {
            const fill_group = items[begin].fill_group;
            let end = begin + 1;
            while ( end < items.length && items[end].fill_group === fill_group ) {
                ++end;
            }
            const tiles = items.slice( begin, end ).map( item => item.tile );
            if ( fill_group ) {
                this._drawFillGroups( stage, [ { boxes: fill_group.boxes, tiles } ], group => {
                    this._drawTranslucentTiles( stage, group.tiles, use_grid, true );
                    return [];
                } );
            }
            else {
                this._drawTranslucentTiles( stage, tiles, use_grid, false );
            }
            begin = end;
        }
    }


    /**
     * ここで持っている GPU 資源を放す。シーンを破棄するときに呼ぶ
     */
    dispose(): void
    {
        this._deferred_tiles = [];
        this._deferred_fill_groups = [];
        // マテリアルはシーン間のキャッシュが持つので、ここでは消さない
        this._white_texture.dispose();
        this._box_mesh.dispose();
    }


    /** 設定中の大気ライティング。INHERIT と AUTO も含む */
    get atmosphere_lighting_mode(): AtmosphereLightingMode
    {
        return this._atm_mode;
    }


    setAtmosphereLightingMode( mode: AtmosphereLightingMode ): void
    {
        this._atm_mode = mode;
    }


    /**
     * 同じマテリアルのタイルをまとめて出す。ステージで不変な値は共有ブロック (StageBlocks の `SHARED_BLOCK_ENTRIES`) が受け持つ。
     *
     * @param translucent  半透明パスなら true。不透明パスでは半透明の feature を描かず、
     *                     半透明パスでは不透明パスで描いた feature を描かない
     * @param in_fill      フォールバックの箱の中 (ステンシルが 1 のピクセル) だけに描くか
     */
    private _drawTileGroup(
        stage: RenderStage,
        material: Tiles3DMaterial,
        tiles: Tiles3DNodeContent.TileMeshData[],
        is_styled: boolean,
        translucent: boolean,
        in_fill: boolean )
    {
        const base = tileState( translucent, in_fill );
        for ( const render_tile of tiles ) {
            const state = facedState( base, render_tile.front_face_reversed, !!render_tile.material?.double_sided );
            this._emitDraw( stage, material, render_tile.mesh, state, () => {
                // フックのユーザー uniform とテクスチャ (hook variant 以外は no-op)
                material.bindHookValues();

                const to_gocs = this._createGocsMatrix( render_tile, TO_GOCS_SCRATCH );
                const to_view = GeoMath.mul_AA( stage.gocs_to_view, to_gocs, TO_VIEW_SCRATCH );
                const to_clip = GeoMath.mul_PzA( stage._view_to_clip, to_view, TO_CLIP_SCRATCH );
                material.setParameters( to_view, to_clip, to_gocs, render_tile.tile_matrix );
                material.setTexture( render_tile.texture ?? this._white_texture );
                material.setPrimitiveMaterial( render_tile.material );

                if ( is_styled ) {
                    const style_tex = this._style_applier.ensureStyleTexture( render_tile );
                    if ( style_tex ) {
                        material.setFeatureStyleTexture( style_tex );
                    }
                    material.setStyleAlphaPass( this._styleAlphaPass( render_tile, translucent ) );
                    // ブレンドの比率を指定する uniform は `MIX` でだけ使う。
                    material.setStyleBlendAmount( this._style_applier.style_color_blend_amount );
                }
            } );
        }
    }


    /**
     * 不透明のあとに、深度を書かずに描くタイルか。
     * スタイルの半透明は feature ごとなので、alpha が 1 の feature は不透明パスでも描く。
     * style テクスチャを作ってから呼ぶ。半透明かどうかはそこで決まる。
     */
    private _isTranslucentTile( tile: Tiles3DNodeContent.TileMeshData, is_styled: boolean ): boolean
    {
        return tile.material?.alpha_mode === "BLEND" || ( is_styled && !!tile.style_has_translucent );
    }


    private _styleAlphaPass( tile: Tiles3DNodeContent.TileMeshData, translucent: boolean ): Tiles3DMaterial.StyleAlphaPass
    {
        // BLEND は alpha が 1 でも半透明なので、全部を半透明パスで描く
        if ( tile.material?.alpha_mode === "BLEND" || !tile.style_has_translucent ) {
            return Tiles3DMaterial.StyleAlphaPass.ALL;
        }
        return translucent ? Tiles3DMaterial.StyleAlphaPass.TRANSLUCENT : Tiles3DMaterial.StyleAlphaPass.OPAQUE;
    }


    /**
     * どのマテリアルで描くか。不透明の PBR 以外と PBR で、判定がずれないようにここだけで決める。
     * REPLACE は色をスタイルで置き換えるので、テクスチャや頂点色では分けない。
     */
    private _keepsBaseColor( styled: boolean ): boolean
    {
        return !styled || this._style_applier.style_color_blend_mode !== "replace";
    }


    private _tileCategory( tile: Tiles3DNodeContent.TileMeshData ): TileCategory
    {
        // KHR_materials_unlit は、法線があっても陰影を付けない
        const lit = !!tile.has_normals && !tile.material?.unlit;
        const styled = this._style_applier.isStyled( tile );
        const keeps_base_color = this._keepsBaseColor( styled );

        // テクスチャがあっても COLOR_0 は基本色に掛かる (glTF 2.0 の 3.7.2.1)
        if ( keeps_base_color && tile.texture && tile.has_vertex_color ) {
            if ( styled ) {
                return lit ? "styledTextureVertexColor" : "styledTextureVertexColorUnlit";
            }
            return lit ? "textureVertexColor" : "textureVertexColorUnlit";
        }
        if ( keeps_base_color && tile.texture ) {
            if ( styled ) {
                return lit ? "styledTexture" : "styledTextureUnlit";
            }
            return lit ? "texture" : "textureUnlit";
        }
        if ( keeps_base_color && tile.has_vertex_color ) {
            if ( styled ) {
                return lit ? "styledVertexColor" : "styledVertexColorUnlit";
            }
            return lit ? "vertexColor" : "vertexColorUnlit";
        }
        if ( styled ) {
            return lit ? "styled" : "styledUnlit";
        }
        return lit ? "basic" : "unlit";
    }


    /** PBR 以外のマテリアル。REPLACE のとき、テクスチャや頂点色つきの styled は作らない */
    private _categoryMaterial( category: TileCategory ): Tiles3DMaterial | undefined
    {
        switch ( category ) {
        case "basic":              return this._basic_material;
        case "texture":            return this._texture_material;
        case "textureUnlit":       return this._texture_unlit_material;
        case "textureVertexColor": return this._texture_vertex_color_material;
        case "textureVertexColorUnlit": return this._texture_vertex_color_unlit_material;
        case "vertexColor":        return this._vertex_color_material;
        case "vertexColorUnlit":   return this._vertex_color_unlit_material;
        case "unlit":              return this._unlit_material;
        case "styled":             return this._styled_material;
        case "styledUnlit":        return this._styled_unlit_material;
        case "styledTexture":      return this._styled_texture_material;
        case "styledTextureUnlit": return this._styled_texture_unlit_material;
        case "styledTextureVertexColor": return this._styled_texture_vertex_color_material;
        case "styledTextureVertexColorUnlit": return this._styled_texture_vertex_color_unlit_material;
        case "styledVertexColor":  return this._styled_vertex_color_material;
        case "styledVertexColorUnlit": return this._styled_vertex_color_unlit_material;
        }
    }


    /**
     * PBR のタイルを、カテゴリとマップの組み合わせごとに入れる。
     * カテゴリは {@link _tileCategory}、オプションは _ensureMaterialsForCurrentMode と揃える。片方だけ変えるとライティングが変わる。
     * マップが無くても UV は出る (tiles3d_basic.vert の TILES3D_TEXCOORD)。base color が無いタイルをテクスチャ用へ回さなくてよい。
     *
     * @returns グループ。最初の呼び出しで作る
     */
    private _pushPbrTile(
        groups: Map<string, TileRenderer.PbrDrawGroup> | undefined,
        tile: Tiles3DNodeContent.TileMeshData,
        pbr_bits: number,
        use_grid: boolean ): Map<string, TileRenderer.PbrDrawGroup>
    {
        const category = this._tileCategory( tile );
        const is_styled = category.startsWith( "styled" );
        const name = is_styled ? category + this._styledVariantSuffix() : category;

        const key = `${name}_${pbr_bits}`;
        const dict = groups ?? new Map<string, TileRenderer.PbrDrawGroup>();

        let group = dict.get( key );
        if ( !group ) {
            group = {
                material: this._pbrMaterial( tile, category, pbr_bits, use_grid ),
                is_styled: is_styled,
                tiles: [],
            };
            dict.set( key, group );
        }
        group.tiles.push( tile );

        return dict;
    }


    /** {@link _pushPbrTile} が使うマテリアル */
    private _pbrMaterial( tile: Tiles3DNodeContent.TileMeshData, category: TileCategory, pbr_bits: number,
                          use_grid: boolean ): Tiles3DMaterial
    {
        const is_styled = category.startsWith( "styled" );
        const use_texture = /^(texture|styledTexture)/.test( category );
        const use_vertex_color = /(^v|V)ertexColor/.test( category );
        // KHR_materials_unlit は、法線があっても陰影を付けない
        const has_normal = !!tile.has_normals && !tile.material?.unlit;
        const name = is_styled ? category + this._styledVariantSuffix() : category;

        const mode = AtmosphereLighting.resolveEffectiveMode( this._atm_mode, has_normal, this._viewer );
        return this._getOrCreateMaterial( `pbr${pbr_bits}_${name}`, mode, {
            use_texture: use_texture,
            use_vertex_color: use_vertex_color,
            use_feature_style: is_styled,
            style_color_blend: is_styled ? this._style_applier.style_color_blend_mode : undefined,
            has_normal: has_normal,
            pbr_bits: pbr_bits,
            // ライトグリッドを受けるのは陰影のあるものだけ (unlit は KHR_materials_unlit の意味)
            use_punctual_grid: use_grid && has_normal,
            hook: this._effectiveHook(),
        } );
    }


    /**
     * 半透明のタイルを、遠いものから深度を書かずに描く。Scene の半透明プリミティブと同じ。
     * 前後は境界箱の中心で見る。箱が重なると、前後は保証しない。
     */
    private _drawTranslucentTiles( stage: RenderStage, tiles: Tiles3DNodeContent.TileMeshData[], use_grid: boolean, in_fill: boolean ): void
    {
        if ( tiles.length === 0 ) {
            return;
        }

        const items = tiles.map( tile => {
            const category = this._tileCategory( tile );
            const pbr_bits = pbrShaderBits( tile.material );
            return {
                tile,
                is_styled: category.startsWith( "styled" ),
                material: pbr_bits !== 0 ? this._pbrMaterial( tile, category, pbr_bits, use_grid ) : this._categoryMaterial( category ),
                view_z: this._getTranslucentViewZ( stage, tile ),
            };
        } );
        // 視点の z は手前ほど大きい。昇順だと遠いものからになる
        items.sort( ( a, b ) => a.view_z - b.view_z );

        // 同じマテリアルが続くあいだは、bind をまとめる
        let begin = 0;
        while ( begin < items.length ) {
            const head = items[begin];
            let end = begin + 1;
            while ( end < items.length && items[end].material === head.material ) {
                ++end;
            }
            if ( head.material ) {
                this._drawTileGroup( stage, head.material, items.slice( begin, end ).map( item => item.tile ), head.is_styled, true, in_fill );
            }
            begin = end;
        }
    }


    /**
     * @param defer_translucent  true なら半透明のタイルを描かずに返す
     * @param in_fill  フォールバックの箱の中だけに描くか
     * @returns defer_translucent のとき、描かなかった半透明のタイル。それ以外は空
     */
    private _drawTile( stage: RenderStage, render_tile_list: Tiles3DNodeContent.TileMeshData[], defer_translucent: boolean, in_fill: boolean ): Tiles3DNodeContent.TileMeshData[]
    {
        // ライトグリッドが有効なフレームだけ受光の variant で描く。pick と structure の FBO では
        // stage.punctual_grid が null なので、グリッドなしになる。
        const use_grid = stage.punctual_grid?.enabled === true;

        // 今の設定から実効モードを決め、マテリアルを用意する。setQuality のあとにも付いてくる。
        this._ensureMaterialsForCurrentMode( use_grid );

        const render_target = stage.getRenderTarget();
        if ( render_target === RenderStage.RenderTarget.SCENE ) {
            // PBR はマップの組み合わせごとにマテリアルが違う。出てきたものだけ作る。
            let pbr_groups: Map<string, TileRenderer.PbrDrawGroup> | undefined = undefined;
            const buckets = new Map<TileCategory, Tiles3DNodeContent.TileMeshData[]>();
            const translucent_tiles: Tiles3DNodeContent.TileMeshData[] = [];

            for ( const tile of render_tile_list ) {
                // setStyle( null ) のあとも style テクスチャは残る。描くときに放す。
                if ( !this._style_applier.style && tile.style_texture ) {
                    this._style_applier.releaseStyleTexture( tile );
                }

                const category = this._tileCategory( tile );
                const is_styled = category.startsWith( "styled" );
                // 半透明かどうかは style テクスチャを作ったときに決まる。bind より先に作る。
                if ( is_styled ) {
                    this._style_applier.ensureStyleTexture( tile );
                }
                if ( this._isTranslucentTile( tile, is_styled ) ) {
                    translucent_tiles.push( tile );
                    if ( tile.material?.alpha_mode === "BLEND" ) {
                        continue;
                    }
                }

                const pbr_bits = pbrShaderBits( tile.material );
                if ( pbr_bits !== 0 ) {
                    pbr_groups = this._pushPbrTile( pbr_groups, tile, pbr_bits, use_grid );
                    continue;
                }

                const bucket = buckets.get( category );
                if ( bucket ) {
                    bucket.push( tile );
                }
                else {
                    buckets.set( category, [ tile ] );
                }
            }

            for ( const category of TILE_CATEGORY_DRAW_ORDER ) {
                const tiles = buckets.get( category );
                const material = this._categoryMaterial( category );
                if ( tiles && material ) {
                    this._drawTileGroup( stage, material, tiles, category.startsWith( "styled" ), false, in_fill );
                }
            }

            if ( pbr_groups ) {
                for ( const group of pbr_groups.values() ) {
                    this._drawTileGroup( stage, group.material, group.tiles, group.is_styled, false, in_fill );
                }
            }

            if ( defer_translucent ) {
                return translucent_tiles;
            }
            this._drawTranslucentTiles( stage, translucent_tiles, use_grid, in_fill );
        }
        else if ( render_target === RenderStage.RenderTarget.RID ) {
            const plain_tiles: Tiles3DNodeContent.TileMeshData[] = [];
            const styled_tiles: Tiles3DNodeContent.TileMeshData[] = [];
            for ( const tile of render_tile_list ) {
                ( this._style_applier.isStyled( tile ) ? styled_tiles : plain_tiles ).push( tile );
            }

            this._drawRidTiles( stage, this._rid_material, plain_tiles, false, in_fill );
            this._drawRidTiles( stage, this._rid_styled_material, styled_tiles, true, in_fill );
        }
        return [];
    }


    /**
     * RID でタイルを出す。スタイル付きは style テクスチャを読み、通常描画で出ない feature を pick でも当てない。
     *
     * @param stage  描画先
     * @param material  RID 用。スタイル付きなら feature style 付き
     * @param tiles  描くタイル
     * @param is_styled  スタイル付きのタイルか
     * @param in_fill  フォールバックの箱の中だけに描くか
     */
    private _drawRidTiles(
        stage: RenderStage,
        material: Tiles3DMaterial,
        tiles: Tiles3DNodeContent.TileMeshData[],
        is_styled: boolean,
        in_fill: boolean )
    {
        if ( tiles.length === 0 ) {
            return;
        }

        const base = tileState( false, in_fill );
        for ( const render_tile of tiles ) {
            this._emitDraw( stage, material, render_tile.mesh, facedState( base, render_tile.front_face_reversed, false ), () => {
                // 頂点フックの変位に pick を合わせる (RID の variant はフックの hash 込みで選んである)
                material.bindHookValues();

                const rid = stage.registerPickTile( this._scene, render_tile.content, !!render_tile.feature_count );
                material.setRenderId( rid );

                const to_gocs = this._createGocsMatrix( render_tile, TO_GOCS_SCRATCH );
                const to_view = GeoMath.mul_AA( stage.gocs_to_view, to_gocs, TO_VIEW_SCRATCH );
                const to_clip = GeoMath.mul_PzA( stage._view_to_clip, to_view, TO_CLIP_SCRATCH );
                material.setParameters( to_view, to_clip, to_gocs, render_tile.tile_matrix );

                if ( is_styled ) {
                    const style_tex = this._style_applier.ensureStyleTexture( render_tile );
                    if ( style_tex ) {
                        material.setFeatureStyleTexture( style_tex );
                    }
                }
            } );
        }
    }



    /**
     * タイルから GOCS への行列。view を掛ける前の形が、物理大気のライティングに要る。
     *
     * @param tile  対象のタイル
     * @param odst  結果の書き込み先
     */
    private _createGocsMatrix( tile: Tiles3DNodeContent.TileMeshData, odst: Matrix )
    {
        const to_gocs = GeoMath.copyMatrix( tile.gocs_matrix, odst );
        const offset = this._getVerticalOffset( tile.box_center, VERTICAL_OFFSET_SCRATCH );
        if ( offset ) {
            to_gocs[12] += offset[0];
            to_gocs[13] += offset[1];
            to_gocs[14] += offset[2];
        }
        return to_gocs;
    }


    /**
     * 描画行列の原点に適用する鉛直オフセット
     *
     * 箱の中心で、地球の中心から外へずらす。タイルの中では向きを一定とみなす。
     * gocs_matrix の平行移動は箱の角なので、上方向には使わない (箱の軸の向きで傾きが変わる)。
     *
     * @param center  タイルの箱の中心 (GOCS)
     */
    private _getVerticalOffset( center: Vector3, dst: Vector3 ): Vector3 | undefined
    {
        const vertical_offset = this._scene.vertical_offset;
        if ( vertical_offset === 0.0 ) {
            return undefined;
        }
        const x = center[0];
        const y = center[1];
        const z = center[2];
        const length = Math.sqrt( x * x + y * y + z * z );
        // 中心が原点から 1 mm 未満だと、上方向が決まらない。描画もオフセットを掛けない。
        if ( length <= 1e-3 ) {
            return undefined;
        }
        const scale = vertical_offset / length;
        dst[0] = x * scale;
        dst[1] = y * scale;
        dst[2] = z * scale;
        return dst;
    }

    /**
     * 読み込みが終わっていない子の場所を、1 段上の親で埋める
     *
     * 親ごとに「箱へステンシルを立てる → 親を描く → 箱のステンシルを戻す」を繰り返す。
     * 全部の箱を同じ値にすると、深い箱の中にも粗い祖先が描かれる。箱ごとに別の値を
     * 書くと、箱の重なりでは後から書いた親だけが残り、その親のメッシュが届かない所が
     * 穴 (背景の黒) になる。
     *
     * @param draw_parent  ステンシルの中で親を描く。戻り値は描かずに残した半透明タイル
     * @returns 半透明タイルを残した組 (箱はそのまま、tiles は残したものだけ)
     */
    private _drawFillGroups( stage: RenderStage, groups: TileRenderer.FillGroup[],
                             draw_parent: ( group: TileRenderer.FillGroup ) => Tiles3DNodeContent.TileMeshData[] ): TileRenderer.FillGroup[]
    {
        const deferred_groups: TileRenderer.FillGroup[] = [];

        // 前の描画が残したステンシルを 0 へ。消去の命令ではなく、画面全体に広げた箱を「戻す」状態で描く
        this._emitDraw( stage, this._box_material, this._box_mesh, BOX_UNMARK_STATE, () => {
            this._box_material.setParameters( GeoMath.setIdentity( TO_VIEW_SCRATCH ), FULL_SCREEN_CLIP );
        } );

        for ( const group of groups ) {
            const fill_offset = this._getVerticalOffset( group.tiles[0].box_center, FILL_OFFSET_SCRATCH );
            this._drawBoxes( stage, group.boxes, this._box_mesh, BOX_MARK_STATE, fill_offset );

            const deferred = draw_parent( group );
            if ( deferred.length > 0 ) {
                deferred_groups.push( { boxes: group.boxes, tiles: deferred } );
            }

            // 親が深度を書いたので、深度テストを切って箱のピクセルを確実に 0 へ戻す
            // (画面全体の消去を親ごとに繰り返すより安い)
            this._drawBoxes( stage, group.boxes, this._box_mesh, BOX_UNMARK_STATE, fill_offset );
        }
        return deferred_groups;
    }


    /** 境界箱の位置に、フォールバックの箱を出す */
    private _drawBoxes( stage: RenderStage, nodes: Tiles3DNode[], mesh: Mesh, state: RenderState, offset?: Vector3 )
    {
        const material = this._box_material;
        for ( const node of nodes ) {
            this._emitDraw( stage, material, mesh, state, () => {
                const world_matrix = node.getBoundingBox().getAxisMatrix( false, WORLD_MATRIX_SCRATCH );
                if ( offset ) {
                    world_matrix[12] += offset[0];
                    world_matrix[13] += offset[1];
                    world_matrix[14] += offset[2];
                }
                const to_view = GeoMath.mul_AA( stage.gocs_to_view, world_matrix, TO_VIEW_SCRATCH );
                const to_clip = GeoMath.mul_PzA( stage._view_to_clip, to_view, TO_CLIP_SCRATCH );
                material.setParameters( to_view, to_clip );
                material.setPrimitiveMaterial( undefined );
            } );
        }
    }


    /**
     * 描く直前に呼ぶ。設定と viewer.atmosphere から実効モードを決め、そのマテリアルを用意する。無ければ作ってキャッシュする。
     */
    private _ensureMaterialsForCurrentMode( use_grid: boolean = false ): void
    {
        const viewer = this._viewer;
        const hook = this._effectiveHook();
        this._logHookItems();

        // INHERIT は viewer.atmosphere の既定に付く。
        const effective_basic   = AtmosphereLighting.resolveEffectiveMode( this._atm_mode, true,  viewer );
        const effective_unlit_tex = AtmosphereLighting.resolveEffectiveMode( this._atm_mode, false, viewer );

        // ライトグリッドを受けるのは has_normal が true のものだけ (unlit は KHR_materials_unlit の意味)
        this._basic_material         = this._getOrCreateMaterial( "basic",        effective_basic,     { has_normal: true, use_punctual_grid: use_grid, hook } );
        this._texture_material       = this._getOrCreateMaterial( "texture",      effective_basic,     { use_texture: true, has_normal: true, use_punctual_grid: use_grid, hook } );
        this._texture_unlit_material = this._getOrCreateMaterial( "textureUnlit", effective_unlit_tex, { use_texture: true, has_normal: false, hook } );
        this._texture_vertex_color_material       = this._getOrCreateMaterial( "textureVertexColor",      effective_basic,     { use_texture: true, use_vertex_color: true, has_normal: true, use_punctual_grid: use_grid, hook } );
        this._texture_vertex_color_unlit_material = this._getOrCreateMaterial( "textureVertexColorUnlit", effective_unlit_tex, { use_texture: true, use_vertex_color: true, has_normal: false, hook } );
        this._vertex_color_material  = this._getOrCreateMaterial( "vertexColor",  effective_basic,     { use_vertex_color: true, has_normal: true, use_punctual_grid: use_grid, hook } );
        this._vertex_color_unlit_material = this._getOrCreateMaterial( "vertexColorUnlit", effective_unlit_tex, { use_vertex_color: true, has_normal: false, hook } );
        this._unlit_material         = this._getOrCreateMaterial( "unlit",        effective_unlit_tex, { has_normal: false, hook } );

        // setStyle 用。REPLACE は色を置き換えるので、法線の有無だけ分ける。
        // それ以外は元の色が残るので、テクスチャと頂点色でも分ける。
        const blend = this._style_applier.style_color_blend_mode;
        const suffix = this._styledVariantSuffix();
        this._styled_material       = this._getOrCreateMaterial( `styled${suffix}`,      effective_basic,     { use_feature_style: true, style_color_blend: blend, has_normal: true, use_punctual_grid: use_grid, hook } );
        this._styled_unlit_material = this._getOrCreateMaterial( `styledUnlit${suffix}`, effective_unlit_tex, { use_feature_style: true, style_color_blend: blend, has_normal: false, hook } );
        if ( blend === "replace" ) {
            this._styled_texture_material       = undefined;
            this._styled_texture_unlit_material = undefined;
            this._styled_texture_vertex_color_material       = undefined;
            this._styled_texture_vertex_color_unlit_material = undefined;
            this._styled_vertex_color_material  = undefined;
            this._styled_vertex_color_unlit_material = undefined;
        }
        else {
            this._styled_texture_material       = this._getOrCreateMaterial( `styledTexture${suffix}`,      effective_basic,     { use_feature_style: true, style_color_blend: blend, use_texture: true, has_normal: true, use_punctual_grid: use_grid, hook } );
            this._styled_texture_unlit_material = this._getOrCreateMaterial( `styledTextureUnlit${suffix}`, effective_unlit_tex, { use_feature_style: true, style_color_blend: blend, use_texture: true, has_normal: false, hook } );
            this._styled_texture_vertex_color_material       = this._getOrCreateMaterial( `styledTextureVertexColor${suffix}`,      effective_basic,     { use_feature_style: true, style_color_blend: blend, use_texture: true, use_vertex_color: true, has_normal: true, use_punctual_grid: use_grid, hook } );
            this._styled_texture_vertex_color_unlit_material = this._getOrCreateMaterial( `styledTextureVertexColorUnlit${suffix}`, effective_unlit_tex, { use_feature_style: true, style_color_blend: blend, use_texture: true, use_vertex_color: true, has_normal: false, hook } );
            this._styled_vertex_color_material  = this._getOrCreateMaterial( `styledVertexColor${suffix}`,  effective_basic,     { use_feature_style: true, style_color_blend: blend, use_vertex_color: true, has_normal: true, use_punctual_grid: use_grid, hook } );
            this._styled_vertex_color_unlit_material = this._getOrCreateMaterial( `styledVertexColorUnlit${suffix}`, effective_unlit_tex, { use_feature_style: true, style_color_blend: blend, use_vertex_color: true, has_normal: false, hook } );
        }

        // 境界箱のデバッグ表示には、大気もフックも掛けない。箱は u_obj_to_gocs を送らず影をサンプリングする位置が決まらないので、影も受けない
        this._box_material = this._getOrCreateMaterial( "box", AtmosphereLightingMode.OFF, { has_normal: false, shadow_stub: true } );

        // RID はモードによらない。変位を pick に合わせるため、頂点フックだけ掛ける
        const rid_hook = hook?.has_vertex ? hook : undefined;
        this._rid_material        = this._getOrCreateRidMaterial( "tiles3d_rid", { rid_material: true }, rid_hook );
        this._rid_styled_material = this._getOrCreateRidMaterial( "tiles3d_rid_styled", { rid_material: true, rid_feature_style: true }, rid_hook );
    }


    /** styled の名前の末尾。キャッシュはシーン間で共有するので、合成方法を名前に入れる。REPLACE は末尾なし */
    private _styledVariantSuffix(): string
    {
        const blend = this._style_applier.style_color_blend_mode;
        return blend === "replace" ? "" : `_${blend}`;
    }


    /** シーンのフックのログのうち、まだ出していないものを出す (シェーダーの問題なので source は RENDERING。ほかの GLEnv のものは出さない) */
    private _logHookItems(): void
    {
        const hook = this._scene.material_hook;
        if ( hook !== this._hook_logs_of ) {
            this._hook_logs_of = hook;
            this._hook_logs_seen = 0;
            this._hook_logs_logged = 0;
        }
        if ( hook === null || hook.log_count === this._hook_logs_seen ) return;
        this._hook_logs_seen = hook.log_count;
        const logs = hook.logsFor( this._viewer.glenv );
        for ( let i = this._hook_logs_logged; i < logs.length; ++i ) {
            const item = logs[i];
            this._scene.log( new MaprayError( item.code, item.message,
                { feature: item.feature, level: item.level, source: LogSource.RENDERING } ) );
        }
        this._hook_logs_logged = logs.length;
    }


    /** 描画に使うフック。コンパイルに失敗してフックなしに戻したあとは undefined */
    private _effectiveHook(): MaterialHook | undefined
    {
        const hook = this._scene.material_hook;
        return ( hook && !hook.isBrokenFor( this._viewer.glenv ) ) ? hook : undefined;
    }


    private _getOrCreateMaterial(
        name: string,
        effective_mode: AtmosphereLightingMode,
        options: Tiles3DMaterial.Option
    ): Tiles3DMaterial
    {
        const key = `tiles3d_${name}_${effective_mode}` + ( options.use_punctual_grid ? "_pg" : "" );
        return this._getOrCreateHookedMaterial( key, { ...options, atmosphere_lighting_mode: effective_mode } );
    }


    /** RID 用のマテリアル。頂点フックのコンパイルに失敗したら、フックなしに戻す */
    private _getOrCreateRidMaterial( base_key: string, options: Tiles3DMaterial.Option, hook: MaterialHook | undefined ): Tiles3DMaterial
    {
        return this._getOrCreateHookedMaterial( base_key, { ...options, hook } );
    }


    /** `options.hook` が使えなければ (前の描画でのコンパイル失敗を含む)、フックなしに戻す (ログは _logHookItems)。コンパイルの失敗は、描くときに分かる (`Material.isPipelineReady`) */
    private _getOrCreateHookedMaterial( base_key: string, options: Tiles3DMaterial.Option ): Tiles3DMaterial
    {
        const hook = options.hook;
        if ( hook?.isBrokenFor( this._viewer.glenv ) ) {
            return this._getOrCreateHookedMaterial( base_key, { ...options, hook: undefined } );
        }
        const cache = this._shader_cache as { [k: string]: Tiles3DMaterial | undefined };
        const key = base_key + ( hook ? `_H${hook.hashFor( this._viewer.glenv )}` : "" );
        if ( !cache[key] ) {
            try {
                cache[key] = new Tiles3DMaterial( this._viewer.glenv, options );
            }
            catch ( error ) {
                if ( !hook ) throw error;
                hook.markCompileFailed( this._viewer.glenv, error );
                return this._getOrCreateHookedMaterial( base_key, { ...options, hook: undefined } );
            }
        }
        return cache[key] as Tiles3DMaterial;
    }


    /**
     * 開いているカスケードの影のパスへ、タイルを深度だけで積む ({@link RenderStage.shadow_pass})
     *
     * バウンディングボックス (走査の視錐台カリングと同じ OBB) がカスケードのライト空間錐台 (光源側に開放) の外にある
     * タイルは、シャドウマップに寄与しないので描画しない ({@link ShadowCasterCulling.obbAffectsCascade})。
     * スタイル付きのタイルは style テクスチャを参照し、メインカラーパスとピックで描画しない feature は除外する。
     *
     * @param stage     影のパスを開いているレンダリングステージ
     * @param tiles     描画対象のタイル
     * @param counters  カリング件数の集計先 (省略可)
     * @returns 積んだタイル数
     */
    encodeShadowCasters( stage: RenderStage, tiles: readonly Tiles3DNodeContent.TileMeshData[],
                         counters?: ShadowCasterCulling.Counters ): number
    {
        if ( tiles.length === 0 ) {
            return 0;
        }
        const light_view_proj = stage.shadow_light_view_proj as Matrix;

        let drawn = 0;
        for ( const render_tile of tiles ) {
            const node = render_tile.node;
            if ( node ) {
                const box    = node.getBoundingBox();
                const center = box.getCenter();
                let cx = center[0], cy = center[1], cz = center[2];
                // 描画 ({@link _createGocsMatrix}) と同じく、箱の中心の上方向へずらす
                const offset = this._getVerticalOffset( render_tile.box_center, VERTICAL_OFFSET_SCRATCH );
                if ( offset ) {
                    cx += offset[0];
                    cy += offset[1];
                    cz += offset[2];
                }
                const hv = box.getHalfVec();
                if ( !ShadowCasterCulling.obbAffectsCascade( light_view_proj, cx, cy, cz, hv[0], hv[1], hv[2] ) ) {
                    if ( counters ) ++counters.culled;
                    continue;
                }
            }

            const is_styled = this._style_applier.isStyled( render_tile );
            const material = this._getOrCreateDepthMaterial( is_styled, render_tile );
            material.setMeshContents( render_tile.mesh );
            if ( stage.shadow_pass.encodeMesh( material, render_tile.mesh, LightShadow.CASTER_STATE, () => {
                // 受光側と同じ GOCS 行列を使い、影と受光面がずれないようにする
                const to_gocs = this._createGocsMatrix( render_tile, this._shadow_gocs_scratch );
                // light_view_proj (ortho) も to_gocs も affine なので mul_AA で連結できる
                const to_clip = GeoMath.mul_AA( light_view_proj, to_gocs, this._shadow_clip_scratch );
                // depth-only の variant が読むのは u_obj_to_clip (第 2 引数) だけ
                material.setParameters( to_clip, to_clip );
                // 切り抜きの無い variant では何もしないので、alphaMode は見ない
                if ( render_tile.material ) {
                    material.setShadowCutout( render_tile.material, render_tile.texture );
                }
                if ( is_styled ) {
                    const style_tex = this._style_applier.ensureStyleTexture( render_tile );
                    if ( style_tex ) {
                        material.setFeatureStyleTexture( style_tex );
                    }
                }
            } ) ) ++drawn;
        }
        return drawn;
    }


    /**
     * 影の深度パス用。モードによらず、スタイル付きのタイルかどうかと、alphaMode MASK の切り抜きで分ける。
     * 切り抜きの α に掛けるテクスチャと頂点色は、主描画のカテゴリ ({@link _tileCategory}) と同じ条件で選ぶ。
     */
    private _getOrCreateDepthMaterial( is_styled: boolean, tile: Tiles3DNodeContent.TileMeshData ): Tiles3DMaterial
    {
        const cache = this._shader_cache as { [k: string]: Tiles3DMaterial | undefined };
        let key = is_styled ? "tiles3D_shadow_depth_styled" : "tiles3D_shadow_depth";
        const options: Tiles3DMaterial.Option = { depth_only: true, depth_feature_style: is_styled };
        if ( tile.material?.alpha_mode === "MASK" ) {
            const keeps_base_color = this._keepsBaseColor( is_styled );
            options.depth_alpha_cutoff = true;
            options.use_texture = keeps_base_color && !!tile.texture;
            options.use_vertex_color = keeps_base_color && !!tile.has_vertex_color;
            options.pbr_bits = options.use_texture ? pbrShaderBits( tile.material ) & Tiles3DMaterial.DEPTH_CUTOUT_PBR_BITS : 0;
            key += `_mask${options.use_texture ? "T" : ""}${options.use_vertex_color ? "V" : ""}${options.pbr_bits}`;
        }
        if ( !cache[key] ) {
            cache[key] = new Tiles3DMaterial( this._viewer.glenv, options );
        }
        return cache[key] as Tiles3DMaterial;
    }


    /**
     * ライトグリッドを受ける variant を先にコンパイルする。
     * 描画のフレームで初回のコンパイルがまとめて起きないようにする。
     */
    precompilePunctualVariants(): void
    {
        this._ensureMaterialsForCurrentMode( true );
    }


    private _createBoxMesh()
    {
        const vertices = [
            -1, 1, -1,
            1, 1, -1,
            -1, -1, -1,
            1, -1, -1,
            -1, 1, 1,
            -1, -1, 1,
            1, 1, 1,
            1, -1, 1,
            -1, 1, 1,
            -1, 1, -1,
            -1, -1, 1,
            -1, -1, -1,
            1, 1, 1,
            1, -1, 1,
            1, 1, -1,
            1, -1, -1,
            -1, 1, 1,
            1, 1, 1,
            -1, 1, -1,
            1, 1, -1,
            -1, -1, 1,
            -1, -1, -1,
            1, -1, 1,
            1, -1, -1,
        ];

        const indices = [
            0, 1, 2, 3, 2, 1,
            4, 5, 6, 7, 6, 5,
            8, 9, 10, 11, 10,  9,
            12, 13, 14, 15, 14, 13,
            16, 17, 18, 19, 18, 17,
            20, 21, 22, 23, 22, 21,
        ];

        return this._createPositionMesh( vertices, indices );
    }


    private _createPositionMesh( vertices: number[], indices: number[] )
    {
        const mesh_data: MeshData = {
            vtype: [
                { name: "a_position", size: 3 }
            ],
            ptype:   "triangles",
            vertices: vertices,
            indices:  indices,
        };

        return new Mesh( this._viewer.glenv, mesh_data );
    }
}



/**
 * 空き箱を、それを埋める親ごとにまとめる
 *
 * データを持たない親 (キャッシュから外れた直後など) の箱は埋めようがないので落とす。
 * 走査は細かい側の親から積むので、粗い側から描くように順を逆にする
 * (箱の重なりでは両方の親を描き、同じ深度なら後に描く細かい側が残る)。
 * @internal
 */
export function groupEmptyNodesByParent( empty_nodes: Tiles3DEmptyNode[] ): TileRenderer.FillGroup[]
{
    const boxes_by_parent = new Map<Tiles3DNode, Tiles3DNode[]>();
    for ( const empty_node of empty_nodes ) {
        const boxes = boxes_by_parent.get( empty_node.post_render_node );
        if ( boxes ) {
            boxes.push( empty_node.node );
        }
        else {
            boxes_by_parent.set( empty_node.post_render_node, [ empty_node.node ] );
        }
    }

    const groups: TileRenderer.FillGroup[] = [];
    for ( const [ parent, boxes ] of [ ...boxes_by_parent ].reverse() ) {
        const tiles: Tiles3DNodeContent.TileMeshData[] = [];
        for ( const content of parent.contents ) {
            tiles.push( ...content.getLoadedMeshData() );
        }

        if ( tiles.length > 0 ) {
            groups.push( { boxes, tiles } );
        }
    }

    return groups;
}



namespace TileRenderer {


/** 描画がシーンから読むもの。実装は Tiles3DScene。pick の登録先でもある */
export type Scene = Pick<Tiles3DLoadContext, "vertical_offset" | "log"> & { readonly material_hook: MaterialHook | null }
    & PickTileScene;


/** 描画が読むスタイルの状態。実装は StyleApplier */
export type Style = Pick<StyleApplier, "style" | "style_color_blend_mode" | "style_color_blend_amount" | "isStyled" |
                                       "ensureStyleTexture" | "releaseStyleTexture">;


/** 走査で決まった描画対象。実装は TileTree */
export type Tiles = Pick<TileTree, "getRenderTileList" | "getEmptyNodes">;


/** 1 つの親と、その親で埋める空き箱の集まり */
export interface FillGroup {
    /** 埋める場所 (読み込みが終わっていない子の境界箱) */
    boxes: Tiles3DNode[];

    /** その場所に描く親のメッシュ */
    tiles: Tiles3DNodeContent.TileMeshData[];
}


/** マップ構成が同じ PBR タイルのまとまり */
export interface PbrDrawGroup {
    material: Tiles3DMaterial;

    /** style テクスチャを bind するか */
    is_styled: boolean;

    tiles: Tiles3DNodeContent.TileMeshData[];
}


} // namespace TileRenderer



export default TileRenderer;
