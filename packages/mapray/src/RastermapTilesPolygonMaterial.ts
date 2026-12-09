import type GpuTexture from "./gpu/GpuTexture";
import EntityMaterial from "./EntityMaterial";
import GLEnv from "./GLEnv";
import GeoMath from "./GeoMath";
import * as ViewerDefs from "./ViewerDefs";
import Primitive from "./Primitive";
import Material, { registerBuiltinMaterial } from "./Material";
import { Vector4 } from "./GeoMath";
import RenderStage from "./RenderStage";
import Texture from "./Texture";
import SamplerState from "./gpu/SamplerState";
import type TileTexture from "./TileTexture";
import ImageProvider from "./ImageProvider";
import AbstractRastermapTilesPolygonEntity from "./AbstractRastermapTilesPolygonEntity";
import Dom from "./util/Dom";
import { cfa_assert } from "./util/assertion";
import atmosphere_ground_glsl from "./shader/common/atmosphere_ground.glsl";
import ldr_output_glsl from "./shader/LdrOutputGlsl";
import RastermapTilesPolygonPipeline from "./RastermapTilesPolygonPipeline";
import RenderState from "./gpu/RenderState";
import type RenderPass from "./gpu/RenderPass";
import type RenderPipeline from "./gpu/RenderPipeline";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";

import RenderMode = AbstractRastermapTilesPolygonEntity.RenderMode;
import HeightTarget = AbstractRastermapTilesPolygonEntity.HeightTarget;
import AnimationMode = AbstractRastermapTilesPolygonEntity.AnimationMode;
import PrimitiveProperties = AbstractRastermapTilesPolygonEntity.PrimitiveProperties;


/**
 * Heightmap エンティティのマテリアル
 * @internal
 */
class RastermapTilesPolygonMaterial extends EntityMaterial {

    private _color_table_image: Texture;
    private _color_table_mode: AbstractRastermapTilesPolygonEntity.ColorTableMode;
    private _color_table_colors : Vector4[];

    private _color_table_min: number;
    private _color_table_max: number;

    private _render_mode: RenderMode;
    private _height_target: HeightTarget;
    private _animation_mode: AbstractRastermapTilesPolygonEntity.AnimationMode;

    private _alpha_enable: boolean;
    private _gridVisibility: boolean;

    // バリアントごとに組んだソース。ディスクリプタのバリアントはソースそのものと、同じソースをαブレンドで描くバリアント (`alpha`) の 2 つ
    private readonly _sources = new Map<string, { sources: RastermapTilesPolygonPipeline.Sources, alpha: object }>();
    private _current_sources: RastermapTilesPolygonPipeline.Sources | null = null;
    private _current_alpha_variant: object | null = null;
    private readonly _up_buf = GeoMath.createVector3();


    /**
     * @param glenv
     */
    constructor( glenv: GLEnv )
    {
        super( glenv );

        const empty_image = Dom.createCanvasContext( 1, 1 ).canvas;

        this._color_table_image = new Texture( this.glenv, empty_image, { } );
        this._color_table_colors = [
            [0.0, 0.0, 0.0, 1.0],
            [1.0, 1.0, 1.0, 1.0],
        ];
        this._color_table_min = 0;
        this._color_table_max = 100;
        this._color_table_mode = "linear";

        this._height_target = AbstractRastermapTilesPolygonEntity.HeightTarget.HEIGHTMAP1;
        this._animation_mode = AbstractRastermapTilesPolygonEntity.AnimationMode.NONE;
        this._render_mode = AbstractRastermapTilesPolygonEntity.RenderMode.COLOR;

        this._alpha_enable = false;
        this._gridVisibility = true;
    }


    /**
     * グリッド表示状態を設定します
     * @value 表示する場合 true
     */
    set gridVisibility( value: boolean ) {
        this._gridVisibility = value;
    }


    /**
     * グリッド表示状態を取得します
     * @return 表示する場合 true
     */
    get gridVisibility(): boolean
    {
        return this._gridVisibility;
    }


    /**
    * gl.BLENDの切り替え
    */
    setAlphaEnable( enable: boolean ): void
    {
        this._alpha_enable = enable;
    }


    get alpha_enable(): boolean
    {
        return this._alpha_enable;
    }


    override updateMaterial( stage: RenderStage, primitive: Primitive ): void
    {
        super.updateMaterial( stage, primitive );

        const id = this.getShaderId( stage, primitive );

        let entry = this._sources.get( id );
        if ( entry === undefined ) {
            const shader_hooks = this.populateShaderHooks( stage, primitive ) as RastermapTilesPolygonPipeline.Hook[];
            const use_atmosphere = stage.getRenderTarget() === RenderStage.RenderTarget.SCENE;
            const sources = {
                rid: !use_atmosphere,
                vertex: {
                    glsl: this.createShader( "vertex_shader", shader_hooks, use_atmosphere ),
                    wgsl: RastermapTilesPolygonPipeline.wgsl( "vertex_shader", shader_hooks, use_atmosphere ),
                },
                fragment: {
                    glsl: this.createShader( "fragment_shader", shader_hooks, use_atmosphere ),
                    wgsl: RastermapTilesPolygonPipeline.wgsl( "fragment_shader", shader_hooks, use_atmosphere ),
                },
            };
            entry = { sources, alpha: {} };
            this._sources.set( id, entry );
        }

        this._current_sources       = entry.sources;
        this._current_alpha_variant = entry.alpha;
    }


    /** @internal */
    override get draw_uniforms(): UniformBufferFormat { return RastermapTilesPolygonPipeline.DRAW_UNIFORMS; }


    /**
     * バリアントは {@link getShaderId} がプリミティブごとに決めるので、バリアントにしないと別のバリアントのディスクリプタが返る
     *
     * @internal
     */
    override get pipeline_variant(): object
    {
        const sources = this._current_sources;
        if ( sources === null ) return this;
        return this._alpha_enable ? this._current_alpha_variant! : sources;
    }


    /** @internal */
    protected override describePipeline( pass:         RenderPass,
                                         render_state: RenderState ): RenderPipeline.Option | null
    {
        const sources = this._current_sources;
        if ( sources === null ) return null;

        // 半透明の描画はブレンドを足す。RID の描画先はもとから上書きのブレンドなので変えない
        const state = ( this._alpha_enable && !sources.rid && render_state.blend === null )
            ? render_state.with( { blend: RenderState.ALPHA_BLEND } ) : render_state;
        return RastermapTilesPolygonPipeline.option( pass, state, sources );
    }


    getShaderId( stage: RenderStage, primitive: Primitive ): string
    {
        let id = stage.getRenderTarget() === RenderStage.RenderTarget.RID ? "RID" : "SCENE";
        const props = primitive.properties as PrimitiveProperties;
        const use_colormap0 = this._selectBaseColormap( stage, props ) !== null;

        // render mode
        id += "-" + (
            this._render_mode === RenderMode.COLOR ? "COLOR":
            this._render_mode === RenderMode.HEIGHTMAP ? "HEIGHTMAP":
            this._render_mode === RenderMode.COLOR_REGION ? "COLOR_REGION":
            "COLOR_AND_HEIGHTMAP"
        );

        id += "_" + (
            use_colormap0 ? "WITH_BASE" :
            "NO_BASE"
        );

        // animation mode
        id += "-" + (
            this._animation_mode === AnimationMode.NONE ? "ANIMATION_NONE" :
            this._animation_mode === AnimationMode.COLOR ? "ANIMATION_COLOR" :
            this._animation_mode === AnimationMode.COLOR_AND_HEIGHT ? "ANIMATION_COLOR_AND_HEIGHT" :
            this._animation_mode === AnimationMode.HEIGHT ? "ANIMATION_HEIGHT" :
            this._animation_mode === AnimationMode.HEAT ? "ANIMATION_HEAT" :
            "ANIMATION_HEIGHT_AND_HEAT"
        );

        id += "-" + (props.heightmaps.length === 3 ? "WITH_BASE" : "WITHOUT_BASE");

        // height target
        if ( stage.getRenderTarget() === RenderStage.RenderTarget.SCENE ) {
            if ( this._height_target !== HeightTarget.HEIGHTMAP1 ) {
                id += "-" + (
                    this._height_target === HeightTarget.HEIGHTMAP2 ? "DIFF2" :
                    this._height_target === HeightTarget.HEIGHTMAP1_MINUS_HEIGHTMAP2 ? "DIFF1_2" :
                    this._height_target === HeightTarget.HEIGHTMAP2_MINUS_HEIGHTMAP1 ? "DIFF2_1" :
                    this._height_target === HeightTarget.HEIGHTMAP1_PLUS_HEIGHTMAP2 ? "DIFF1+2" :
                    "DIFF_AVG"
                );
            }
        }

        id += "-" + ( this._gridVisibility ? "GRID" : "NOGRID" );
        return id;
    }


    setRenderMode( render_mode: AbstractRastermapTilesPolygonEntity.RenderMode ): void
    {
        this._render_mode = render_mode;
    }


    setHeightTarget( height_target: AbstractRastermapTilesPolygonEntity.HeightTarget ): void
    {
        this._height_target = height_target;
    }


    setAnimationMode( animation_mode: AbstractRastermapTilesPolygonEntity.AnimationMode ): void
    {
        this._animation_mode = animation_mode;
    }


    /**
     * コンターを変更
     * @param array
     * @param mode
     */
    setColorTable( colors: Vector4[], min: number, max: number, color_table_mode: AbstractRastermapTilesPolygonEntity.ColorTableMode ): void
    {
        if ( colors.length === 0 ) throw new Error( "setColorTable: colors must contain at least one color" );
        this._color_table_mode = color_table_mode;
        this._color_table_colors = colors;
        this._color_table_min = min;
        this._color_table_max = max;
        this._updateLegendTexture();
    }


    /**
     * color_table 凡例テクスチャ画像を生成
     * @param interpolation_array interpolation生成のためのcolor配列(RGBA)
     * @param render_mode  interpolationの表現方法
     */
    private _updateLegendTexture(): void
    {
        const color_table_colors = this._color_table_colors;

        const width = color_table_colors.length;
        const height = 1;

        const context = Dom.createCanvasContext( width, height );

        const image_data = context.createImageData( width, height );
        let index = 0;
        for ( let i=0; i < color_table_colors.length; i++ ) {
            const rgba = color_table_colors[i];
            image_data.data[index++] = rgba[0] * 255;
            image_data.data[index++] = rgba[1] * 255;
            image_data.data[index++] = rgba[2] * 255;
            image_data.data[index++] = rgba[3] * 255;
        }
        context.putImageData( image_data, 0, 0 );

        const isStep = (
            this._color_table_mode === "step"
        );

        this._color_table_image.dispose();
        this._color_table_image = new Texture( this.glenv, context.canvas, {
                sampler: isStep ? SamplerState.NEAREST_CLAMP : SamplerState.LINEAR_CLAMP,
        });
    }


    override dispose(): void
    {
        this._color_table_image.dispose();
        super.dispose();
    }


    populateShaderHooks( render_stage: RenderStage, primitive: Primitive ): Material.ShaderHookOption[]
    {
        const hooks: RastermapTilesPolygonPipeline.Hook[] = [];
        const isScene = render_stage.getRenderTarget() === RenderStage.RenderTarget.SCENE;
        const isRID   = render_stage.getRenderTarget() === RenderStage.RenderTarget.RID;

        const props = primitive.properties as PrimitiveProperties;


        hooks.push({
                name: "precision-definition",
                vs_decl: (`
                    precision highp float;
                `),
        });


        hooks.push({
                name: "texcoord",
                vs_decl: (`
                    in vec2 a_uv;               // uv 座標
                    out vec2 v_uv;                 // uv 座標
                `),
                vs_injects: {
                    main: {
                        postamble: (`
                            v_uv = a_uv;
                        `)
                    },
                },
                fs_decl: (`
                    in vec2 v_uv;                 // uv 座標
                `),
                vs_injects_wgsl: {
                    main: {
                        postamble: "vout.uv = a_uv;",
                    },
                },
        });


        hooks.push({
                /*
                 * オーバーレイを適用すべきであるかを判定するフラグ。
                 * 1.0 はオーバーレイを適用すべきであることを意味する。
                 * 断面部分にオーバーレイを適用すると描画が乱れるため、これらを抑制するために使用する。
                 */
                name: "overray-opacity",
                fs_funcs: [
                    `float getOverrayOpacity() {
                        return 1.0;
                    }`
                ],
                fs_funcs_wgsl: [
                    `fn mapray_rm_overray_opacity( in : RastermapVertex ) -> f32 {
                        return 1.0;
                    }`,
                ],
        });


        hooks.push({
                name: "basic-logic",
                vs_decl: (`
                    in vec4 a_position;        // 位置 (地表断片座標系)
                    in float a_height;         // 高さ
                    ${isScene ? "in vec3 a_normal;" : ""}

                    uniform mat4 u_obj_to_clip;       // 地表断片座標系からクリップ座標系への変換
                    uniform vec3 u_up;
                    ${isScene ? "uniform mat4 u_obj_to_gocs;" : ""}

                    out float v_no_data;
                    ${isScene ? "out vec3 v_gocs_position;" : ""}
                    ${isScene ? "out vec3 v_gocs_normal;" : ""}
                `),
                vs_funcs: [
                    `float getValueForHeight( inout float no_data ) {
                        return getHeightmapValue1( no_data );
                    }`,
                ],
                vs_injects: {
                    main: {
                        postamble: (`
                            vec4 position = a_position;
                            float no_data = 0.0;
                            float height = getValueForHeight( no_data ); // @ToDo: remove
                            position.xyz += u_up * mix( height - a_height, 0.0, no_data );
                            gl_Position = u_obj_to_clip * position;
                            v_no_data = no_data;
                            ${isScene ? "v_gocs_position = vec3( u_obj_to_gocs * position );" : ""}
                            ${isScene ? "v_gocs_normal = normalize( vec3( u_obj_to_gocs * vec4( a_normal, 0.0 ) ) );" : ""}
                        `)
                    },
                },
                fs_decl: (` 
                    in float v_no_data;
                    uniform vec4 u_invalid_color;
                    ${isScene ? "in vec3 v_gocs_position;" : ""}
                    ${isScene ? "in vec3 v_gocs_normal;" : ""}
                    ${isScene ? "uniform bool u_physical_lighting_enabled;" : ""}
                    const float DISCARD_LIMIT = 0.000001;
                    out vec4 o_color;
                `),
                fs_funcs: [
                    `vec4 getBaseImage0() {
                        return vec4( 0.0 );
                    }`,
                    `void getColor( out vec4 color ) {
                        color = (v_uv.x-0.5) * (v_uv.y-0.5) < 0.0 ? vec4(0.8, 0.0, 0.0, 1.0) : vec4(1.0, 0.0, 0.0, 1.0);
                    }`,
                    ...( isScene ? [
                        `vec4 applyAtmosphereToColor( vec4 color ) {
                            if ( u_ldr_output ) return color;

                            vec3 normal_gocs = normalize( v_gocs_normal );
                            if ( dot( normal_gocs, v_gocs_position ) < 0.0 ) {
                                normal_gocs = -normal_gocs;
                            }

                            vec3 color_linear = pow( max( color.rgb, vec3( 0.0 ) ), vec3( 2.2 ) );
                            if ( u_physical_lighting_enabled ) {
                                color_linear = mapray_atmosphere_physical_light(
                                    color_linear, normal_gocs, v_gocs_position );
                            }
                            else {
                                // 素の表示輝度なのでシーン単位へ写す (surface.frag と同じ)。
                                color_linear = mapray_display_to_scene( max( color.rgb, vec3( 0.0 ) ), color_linear, u_display_to_scene );
                            }
                            return vec4(
                                mapray_atmosphere_compose_AP_linear( color_linear, v_gocs_position ),
                                color.a );
                        }`,
                    ] : [] ),
                ],
                fs_injects: {
                    main: {
                        postamble: (`
                            vec4 color;
                            getColor( color );
                            if ( color.a < DISCARD_LIMIT ) {
                                discard;
                            }
                            else {
                                o_color = color;
                            }
                        `)
                    },
                },
                // no_data は main の局所変数で、後のフックも同じ変数を読む (GLSL と同じ)
                vs_funcs_wgsl: [
                    `fn mapray_rm_value_for_height( a_uv : vec2<f32>, no_data : ptr<function, f32> ) -> f32 {
                        return mapray_rm_height1( a_uv, no_data );
                    }`,
                ],
                vs_injects_wgsl: {
                    main: {
                        postamble: (`
                            var position = a_position;
                            var no_data : f32 = 0.0;
                            let height = mapray_rm_value_for_height( a_uv, &no_data );
                            position = vec4<f32>( position.xyz + u_draw.u_up * mix( height - a_height, 0.0, no_data ), position.w );
                            vout.position = mapray_clip_space( u_draw.u_obj_to_clip * position );
                            vout.no_data = no_data;
                            ${isScene ? "vout.gocs_position = ( u_draw.u_obj_to_gocs * position ).xyz;" : ""}
                            ${isScene ? "vout.gocs_normal = normalize( ( u_draw.u_obj_to_gocs * vec4<f32>( a_normal, 0.0 ) ).xyz );" : ""}
                        `),
                    },
                },
                fs_funcs_wgsl: [
                    `fn mapray_rm_base_image0( in : RastermapVertex ) -> vec4<f32> {
                        return vec4<f32>( 0.0 );
                    }`,
                    `fn mapray_rm_color( in : RastermapVertex, color : ptr<function, vec4<f32>> ) {
                        (*color) = select( vec4<f32>( 1.0, 0.0, 0.0, 1.0 ), vec4<f32>( 0.8, 0.0, 0.0, 1.0 ), ( in.uv.x - 0.5 ) * ( in.uv.y - 0.5 ) < 0.0 );
                    }`,
                ],
                fs_injects_wgsl: {
                    main: {
                        postamble: (`
                            var color : vec4<f32>;
                            mapray_rm_color( in, &color );
                            if ( color.a < DISCARD_LIMIT ) {
                                discard;
                            }
                            o_color = color;
                        `),
                    },
                },
        });


        if ( isRID ) {
            hooks.push({
                    name: "rid",
                    fs_decl: (`
                        uniform vec4 u_rid; // rid
                    `),
                    fs_injects: {
                        main: {
                            override: (`
                                vec4 color;
                                getColor( color );
                                if ( color.a < DISCARD_LIMIT ) {
                                    discard;
                                }
                                else {
                                    o_color = u_rid;
                                }
                            `),
                        },
                    },
                    fs_injects_wgsl: {
                        main: {
                            override: (`
                                var color : vec4<f32>;
                                mapray_rm_color( in, &color );
                                if ( color.a < DISCARD_LIMIT ) {
                                    discard;
                                }
                                o_color = u_draw.u_rid;
                            `),
                        },
                    },
            });
        }


        hooks.push({
                name: "heightmap1",
                vs_decl: (`
                    uniform vec4 u_heightmap1_texcoord_rect_hi;  // 高レベル画像 左下座標: (x, y), 座標サイズ: (z, w)
                    uniform sampler2D u_heightmap1_image_hi;     // 高レベル画像
                    uniform float u_heightmap1_offset;
                    uniform float u_heightmap1_resolution;
                    uniform float u_heightmap1_no_data;
                `),
                vs_funcs: [
                    `float getHeightmapValue1( inout float no_data ) {
                        vec2 heightmap_texcoord_hi = u_heightmap1_texcoord_rect_hi.xy + u_heightmap1_texcoord_rect_hi.zw * a_uv;
                        vec4 tex_value = texture( u_heightmap1_image_hi, heightmap_texcoord_hi );
                        float value = (
                            tex_value.r * 65536.0 +
                            tex_value.g *   256.0 +
                            tex_value.b
                        ) * 255.0 * u_heightmap1_resolution + u_heightmap1_offset;
                        no_data = max( no_data, step( abs( value - u_heightmap1_no_data ), 0.0001 ) );
                        return value;
                    }`,
                ],
                vs_funcs_wgsl: [
                    `fn mapray_rm_height1( a_uv : vec2<f32>, no_data : ptr<function, f32> ) -> f32 {
                        let heightmap_texcoord_hi = u_draw.u_heightmap1_texcoord_rect_hi.xy + u_draw.u_heightmap1_texcoord_rect_hi.zw * a_uv;
                        let tex_value = textureSampleLevel( u_heightmap1_image_hi, u_heightmap1_image_hi_sampler, heightmap_texcoord_hi, 0.0 );
                        let value = (
                            tex_value.r * 65536.0 +
                            tex_value.g *   256.0 +
                            tex_value.b
                        ) * 255.0 * u_draw.u_heightmap1_resolution + u_draw.u_heightmap1_offset;
                        (*no_data) = max( (*no_data), step( abs( value - u_draw.u_heightmap1_no_data ), 0.0001 ) );
                        return value;
                    }`,
                ],
        });


        hooks.push({
                name: "heightmap3",
                vs_decl: (`
                    uniform vec4 u_heightmap3_texcoord_rect_hi;  // 高レベル画像 左下座標: (x, y), 座標サイズ: (z, w)
                    uniform sampler2D u_heightmap3_image_hi;     // 高レベル画像
                    uniform float u_heightmap3_offset;
                    uniform float u_heightmap3_resolution;
                    uniform float u_heightmap3_no_data;
                `),
                vs_funcs: [
                    `float getHeightmapValue3( inout float no_data ) {
                        vec2 heightmap_texcoord_hi = u_heightmap3_texcoord_rect_hi.xy + u_heightmap3_texcoord_rect_hi.zw * a_uv;
                        vec4 tex_value = texture( u_heightmap3_image_hi, heightmap_texcoord_hi );
                        float value = (
                            tex_value.r * 65536.0 +
                            tex_value.g *   256.0 +
                            tex_value.b
                        ) * 255.0 * u_heightmap3_resolution + u_heightmap3_offset;
                        no_data = max( no_data, step( abs( value - u_heightmap3_no_data ), 0.0001 ) );
                        return value;
                    }`,
                ],
                vs_funcs_wgsl: [
                    `fn mapray_rm_height3( a_uv : vec2<f32>, no_data : ptr<function, f32> ) -> f32 {
                        let heightmap_texcoord_hi = u_draw.u_heightmap3_texcoord_rect_hi.xy + u_draw.u_heightmap3_texcoord_rect_hi.zw * a_uv;
                        let tex_value = textureSampleLevel( u_heightmap3_image_hi, u_heightmap3_image_hi_sampler, heightmap_texcoord_hi, 0.0 );
                        let value = (
                            tex_value.r * 65536.0 +
                            tex_value.g *   256.0 +
                            tex_value.b
                        ) * 255.0 * u_draw.u_heightmap3_resolution + u_draw.u_heightmap3_offset;
                        (*no_data) = max( (*no_data), step( abs( value - u_draw.u_heightmap3_no_data ), 0.0001 ) );
                        return value;
                    }`,
                ],
        });


        const use_heightmap = (
            this._render_mode === RenderMode.HEIGHTMAP ||
            this._render_mode === RenderMode.COLOR_AND_HEIGHTMAP
        );

        const use_colormap0 = this._selectBaseColormap( render_stage, props ) !== null;

        const use_colormap1 = (
            this._render_mode === RenderMode.COLOR ||
            this._render_mode === RenderMode.COLOR_REGION ||
            this._render_mode === RenderMode.COLOR_AND_HEIGHTMAP
        );

        const use_animation = this._animation_mode !== AnimationMode.NONE;

        const use_region = (
            use_animation ?
            (
                this._render_mode === RenderMode.COLOR_AND_HEIGHTMAP ||
                this._render_mode === RenderMode.COLOR_REGION
            ):
            (
                this._render_mode === RenderMode.COLOR_AND_HEIGHTMAP
            )
        );

        const animation_height = (
            this._animation_mode === AnimationMode.COLOR_AND_HEIGHT ||
            this._animation_mode === AnimationMode.HEIGHT_AND_HEAT ||
            this._animation_mode === AnimationMode.HEIGHT
        );

        const use_heightmap2 = (
            animation_height ||
            (
                this._animation_mode !== AnimationMode.NONE
            ) ||
            (
                this._animation_mode === AnimationMode.NONE &&
                this._height_target !== HeightTarget.HEIGHTMAP1
            )
        );


        if ( use_heightmap2 ) {
            hooks.push({
                    name: "heightmap2",
                    vs_decl: (`
                        uniform vec4 u_heightmap2_texcoord_rect_hi;  // 高レベル画像 左下座標: (x, y), 座標サイズ: (z, w)
                        uniform sampler2D u_heightmap2_image_hi;     // 高レベル画像
                        uniform float u_heightmap2_offset;
                        uniform float u_heightmap2_resolution;
                        uniform float u_heightmap2_no_data;
                    `),
                    vs_funcs: [
                        `float getHeightmapValue2( inout float no_data ) {
                            vec2 heightmap_texcoord_hi = u_heightmap2_texcoord_rect_hi.xy + u_heightmap2_texcoord_rect_hi.zw * a_uv;
                            vec4 tex_value = texture( u_heightmap2_image_hi, heightmap_texcoord_hi );
                            float value = (
                                tex_value.r * 65536.0 +
                                tex_value.g *   256.0 +
                                tex_value.b
                            ) * 255.0 * u_heightmap2_resolution + u_heightmap2_offset;
                            float nd = step( abs( value - u_heightmap2_no_data ), 0.0001 );
                            no_data = max( no_data, nd);
                            return value;
                        }`,
                    ],
                    vs_funcs_wgsl: [
                        `fn mapray_rm_height2( a_uv : vec2<f32>, no_data : ptr<function, f32> ) -> f32 {
                            let heightmap_texcoord_hi = u_draw.u_heightmap2_texcoord_rect_hi.xy + u_draw.u_heightmap2_texcoord_rect_hi.zw * a_uv;
                            let tex_value = textureSampleLevel( u_heightmap2_image_hi, u_heightmap2_image_hi_sampler, heightmap_texcoord_hi, 0.0 );
                            let value = (
                                tex_value.r * 65536.0 +
                                tex_value.g *   256.0 +
                                tex_value.b
                            ) * 255.0 * u_draw.u_heightmap2_resolution + u_draw.u_heightmap2_offset;
                            let nd = step( abs( value - u_draw.u_heightmap2_no_data ), 0.0001 );
                            (*no_data) = max( (*no_data), nd );
                            return value;
                        }`,
                    ],
            });
        }


        if ( use_region ) {
            hooks.push({
                    name: "region", // require(texcoord, overray-opacity)
                    vs_decl: (`
                        uniform sampler2D u_region_image;     // 領域画像
                        out float v_region_type;
                    `),
                    vs_funcs: [
                        `float getRegionType() {
                            return texture( u_region_image, a_uv ).r;
                        }`,
                    ],
                    vs_injects: {
                        main: {
                            postamble: (`
                                v_region_type = getRegionType();
                            `),
                        },
                    },
                    fs_decl: (`
                        in float v_region_type;
                    `),
                    fs_funcs: [
                        // 0.0: Outside
                        // 0.3: border (outside)
                        // 0.5: border (inside2)
                        // 0.7: border (inside1)
                        // 1.0: Inside a region
                        `float getRegionType() {
                            return v_region_type;
                        }`,
                    ],
                    fs_injects: {
                        getOverrayOpacity: {
                            override: (`
                                return step( 0.3, abs( getRegionType() - 0.5 ) );
                            `),
                        },
                    },
                    vs_funcs_wgsl: [
                        `fn mapray_rm_region_type_vs( a_uv : vec2<f32> ) -> f32 {
                            return textureSampleLevel( u_region_image, u_region_image_sampler, a_uv, 0.0 ).r;
                        }`,
                    ],
                    vs_injects_wgsl: {
                        main: {
                            postamble: "vout.region_type = mapray_rm_region_type_vs( a_uv );",
                        },
                    },
                    fs_funcs_wgsl: [
                        `fn mapray_rm_region_type( in : RastermapVertex ) -> f32 {
                            return in.region_type;
                        }`,
                    ],
                    fs_injects_wgsl: {
                        mapray_rm_overray_opacity: {
                            override: "return step( 0.3, abs( mapray_rm_region_type( in ) - 0.5 ) );",
                        },
                    },
            });
            hooks.push({
                    name: "section-color",
                    fs_funcs: [
                        `vec4 getSectionColor() {
                            return vec4( 1.0, 0.0, 0.0, 1.0 );
                        }`,
                    ],
                    fs_funcs_wgsl: [
                        `fn mapray_rm_section_color() -> vec4<f32> {
                            return vec4<f32>( 1.0, 0.0, 0.0, 1.0 );
                        }`,
                    ],
            });
        }


        if ( use_colormap0 ) {
            hooks.push({
                name: "colormap0",
                vs_decl: (`
                    out vec2 v_colormap0_texcoord_hi;       // 高レベル画像のテクスチャ座標
                    uniform vec4 u_colormap0_texcoord_rect_hi;  // 高レベル画像 左下座標: (x, y), 座標サイズ: (z, w)
                `),
                vs_injects: {
                    main: {
                        postamble: (`
                            // uv 座標をテクスチャ座標に変換
                            v_colormap0_texcoord_hi = u_colormap0_texcoord_rect_hi.xy + u_colormap0_texcoord_rect_hi.zw * a_uv;
                        `)
                    },
                },
                fs_decl: (`
                    uniform sampler2D u_colormap0_image_hi;     // 高レベル画像
                    in vec2 v_colormap0_texcoord_hi;    // 高レベル画像のテクスチャ座標
                `),
                fs_injects: {
                    getBaseImage0: {
                        override: (`
                            return texture( u_colormap0_image_hi, v_colormap0_texcoord_hi );
                        `),
                    },
                },
                vs_injects_wgsl: {
                    main: {
                        postamble: "vout.colormap0_texcoord_hi = u_draw.u_colormap0_texcoord_rect_hi.xy + u_draw.u_colormap0_texcoord_rect_hi.zw * a_uv;",
                    },
                },
                fs_injects_wgsl: {
                    mapray_rm_base_image0: {
                        override: "return textureSample( u_colormap0_image_hi, u_colormap0_image_hi_sampler, in.colormap0_texcoord_hi );",
                    },
                },
            });
        }


        if ( use_colormap1 ) {
            hooks.push({
                    name: "colormap1",
                    vs_decl: (`
                        out vec2 v_colormap1_texcoord_hi;       // 高レベル画像のテクスチャ座標
                        uniform vec4 u_colormap1_texcoord_rect_hi;  // 高レベル画像 左下座標: (x, y), 座標サイズ: (z, w)
                    `),
                    vs_injects: {
                        main: {
                            postamble: (`
                                // uv 座標をテクスチャ座標に変換
                                v_colormap1_texcoord_hi = u_colormap1_texcoord_rect_hi.xy + u_colormap1_texcoord_rect_hi.zw * a_uv;
                            `)
                        },
                    },
                    fs_decl: (`
                        uniform sampler2D u_colormap1_image_hi;     // 高レベル画像
                        in vec2 v_colormap1_texcoord_hi;    // 高レベル画像のテクスチャ座標
                    `),
                    fs_funcs: [
                        `vec4 getBaseImage1() {
                            return texture( u_colormap1_image_hi, v_colormap1_texcoord_hi );
                        }`,
                    ],
                    vs_injects_wgsl: {
                        main: {
                            postamble: "vout.colormap1_texcoord_hi = u_draw.u_colormap1_texcoord_rect_hi.xy + u_draw.u_colormap1_texcoord_rect_hi.zw * a_uv;",
                        },
                    },
                    fs_funcs_wgsl: [
                        `fn mapray_rm_base_image1( in : RastermapVertex ) -> vec4<f32> {
                            return textureSample( u_colormap1_image_hi, u_colormap1_image_hi_sampler, in.colormap1_texcoord_hi );
                        }`,
                    ],
            });
        }


        const use_colormap2 = use_animation && (
            this._render_mode === RenderMode.COLOR ||
            this._render_mode === RenderMode.COLOR_REGION
        );
        if ( use_colormap2 ) {
            hooks.push({
                    name: "colormap2",
                    vs_decl: (`
                        out vec2 v_colormap2_texcoord_hi;       // 高レベル画像のテクスチャ座標
                        uniform vec4 u_colormap2_texcoord_rect_hi;  // 高レベル画像 左下座標: (x, y), 座標サイズ: (z, w)
                    `),
                    vs_injects: {
                        main: {
                            postamble: (`
                                // uv 座標をテクスチャ座標に変換
                                v_colormap2_texcoord_hi = u_colormap2_texcoord_rect_hi.xy + u_colormap2_texcoord_rect_hi.zw * a_uv;
                            `)
                        },
                    },
                    fs_decl: (`
                        uniform sampler2D u_colormap2_image_hi;     // 高レベル画像
                        in vec2 v_colormap2_texcoord_hi;    // 高レベル画像のテクスチャ座標
                    `),
                    fs_funcs: [
                        `vec4 getBaseImage2() {
                            return texture( u_colormap2_image_hi, v_colormap2_texcoord_hi );
                        }`,
                    ],
                    vs_injects_wgsl: {
                        main: {
                            postamble: "vout.colormap2_texcoord_hi = u_draw.u_colormap2_texcoord_rect_hi.xy + u_draw.u_colormap2_texcoord_rect_hi.zw * a_uv;",
                        },
                    },
                    fs_funcs_wgsl: [
                        `fn mapray_rm_base_image2( in : RastermapVertex ) -> vec4<f32> {
                            return textureSample( u_colormap2_image_hi, u_colormap2_image_hi_sampler, in.colormap2_texcoord_hi );
                        }`,
                    ],
            });
        }


        if ( use_heightmap ) {
            hooks.push({
                    name: "color-table",
                    vs_decl: (`
                        uniform float u_color_table_min;  // Color Table 最低標高
                        uniform float u_color_table_max;  // Color Table 最高標高
                        out float v_color_table_value;      // 高さ情報
                    `),
                    vs_funcs: [
                        `float getColorTableValue( float value ) {
                            return clamp(( value - u_color_table_min ) / ( u_color_table_max - u_color_table_min ), 0.0, 1.0 );
                        }`,
                        `float getValueForColorTable( inout float no_data ) {
                            return 0.0;
                        }`,
                    ],
                    vs_injects: {
                        main: {
                            postamble: (`
                                v_color_table_value = getColorTableValue( getValueForColorTable( no_data ) );
                                v_no_data = max( v_no_data, no_data );
                            `),
                        },
                    },
                    fs_decl: (`
                        uniform sampler2D u_color_table_image;  // ColorTable画像
                        in float v_color_table_value;      // 高さ情報
                    `),
                    fs_funcs: [
                        `vec4 getColorTableColor() {
                            return texture( u_color_table_image, vec2( v_color_table_value, 0.5 ) );
                        }`,
                    ],
                    vs_funcs_wgsl: [
                        `fn mapray_rm_color_table_value( value : f32 ) -> f32 {
                            return clamp( ( value - u_draw.u_color_table_min ) / ( u_draw.u_color_table_max - u_draw.u_color_table_min ), 0.0, 1.0 );
                        }`,
                        `fn mapray_rm_value_for_color_table( a_uv : vec2<f32>, no_data : ptr<function, f32> ) -> f32 {
                            return 0.0;
                        }`,
                    ],
                    vs_injects_wgsl: {
                        main: {
                            postamble: (`
                                vout.color_table_value = mapray_rm_color_table_value( mapray_rm_value_for_color_table( a_uv, &no_data ) );
                                vout.no_data = max( vout.no_data, no_data );
                            `),
                        },
                    },
                    fs_funcs_wgsl: [
                        `fn mapray_rm_color_table_color( in : RastermapVertex ) -> vec4<f32> {
                            return textureSample( u_color_table_image, u_color_table_image_sampler, vec2<f32>( in.color_table_value, 0.5 ) );
                        }`,
                    ],
            });


            const is_single = (
                this._height_target === AbstractRastermapTilesPolygonEntity.HeightTarget.HEIGHTMAP1 ||
                this._height_target === AbstractRastermapTilesPolygonEntity.HeightTarget.HEIGHTMAP2
            );
            if ( is_single ) {
                const calculation = (
                    this._height_target === AbstractRastermapTilesPolygonEntity.HeightTarget.HEIGHTMAP1 ?
                    `return getHeightmapValue1( no_data );` :
                    `return getHeightmapValue2( no_data );`
                );
                const calculation_wgsl = (
                    this._height_target === AbstractRastermapTilesPolygonEntity.HeightTarget.HEIGHTMAP1 ?
                    `return mapray_rm_height1( a_uv, no_data );` :
                    `return mapray_rm_height2( a_uv, no_data );`
                );
                hooks.push({
                        name: "heightmap",
                        vs_injects: {
                            getValueForColorTable: {
                                override: calculation,
                            },
                        },
                        vs_injects_wgsl: {
                            mapray_rm_value_for_color_table: {
                                override: calculation_wgsl,
                            },
                        },
                });
            }
            else {
                const calculation = (
                    this._height_target === HeightTarget.HEIGHTMAP1_MINUS_HEIGHTMAP2   ? "value1 - value2":
                    this._height_target === HeightTarget.HEIGHTMAP2_MINUS_HEIGHTMAP1   ? "value2 - value1":
                    this._height_target === HeightTarget.HEIGHTMAP1_PLUS_HEIGHTMAP2    ? "value1 + value2":
                    this._height_target === HeightTarget.HEIGHTMAP1_AVERAGE_HEIGHTMAP2 ? "0.5 * ( value1 + value2 )":
                    "0.0"
                );
                hooks.push({
                        name: "heightmap-calc",
                        vs_injects: {
                            getValueForColorTable: {
                                override: (`
                                    float value1 = getHeightmapValue1( no_data );
                                    float value2 = getHeightmapValue2( no_data );
                                    return ${calculation};
                                `),
                            },
                        },
                        vs_injects_wgsl: {
                            mapray_rm_value_for_color_table: {
                                override: (`
                                    let value1 = mapray_rm_height1( a_uv, no_data );
                                    let value2 = mapray_rm_height2( a_uv, no_data );
                                    return ${calculation};
                                `),
                            },
                        },
                });
            }
        }

        if ( use_animation ) {
            hooks.push({
                    name: "animation-core",
                    vs_decl: (`
                        uniform float u_interpolation_alpha;
                    `),
                    fs_decl: (`
                        uniform float u_interpolation_alpha;
                    `),
            });

            if ( animation_height ) {
                hooks.push({
                        name: "height-animation",
                        vs_injects: {
                            getValueForHeight: {
                                override: (`
                                    float value1 = getHeightmapValue1( no_data );
                                    float value2 = getHeightmapValue2( no_data );
                                    return mix( value1, value2, u_interpolation_alpha );
                                `),
                            },
                        },
                        vs_injects_wgsl: {
                            mapray_rm_value_for_height: {
                                override: (`
                                    let value1 = mapray_rm_height1( a_uv, no_data );
                                    let value2 = mapray_rm_height2( a_uv, no_data );
                                    return mix( value1, value2, u_draw.u_interpolation_alpha );
                                `),
                            },
                        },
                });
            }

            if ( this._render_mode === RenderMode.COLOR ) {
                cfa_assert(
                    this._animation_mode === AnimationMode.COLOR ||
                    this._animation_mode === AnimationMode.COLOR_AND_HEIGHT
                );
                hooks.push({
                        name: "color",
                        fs_injects: {
                            getColor: {
                                override: (`
                                    if ( 0.000001 < v_no_data ) {
                                        color = getBaseImage0();
                                    }
                                    else {
                                        vec4 base = getBaseImage0();
                                        vec4 color1 = getBaseImage1();
                                        vec4 color2 = getBaseImage2();
                                        color1 = mix( color1, color2, u_interpolation_alpha );
                                        color = mix( base, color1, color1.a );
                                    }
                                `),
                            },
                        },
                        // WGSL は一様でない分岐の中で textureSample を呼べないので、サンプリングを分岐の前へ出す
                        fs_injects_wgsl: {
                            mapray_rm_color: {
                                override: (`
                                    let base = mapray_rm_base_image0( in );
                                    var color1 = mapray_rm_base_image1( in );
                                    let color2 = mapray_rm_base_image2( in );
                                    if ( 0.000001 < in.no_data ) {
                                        (*color) = base;
                                    }
                                    else {
                                        color1 = mix( color1, color2, u_draw.u_interpolation_alpha );
                                        (*color) = mix( base, color1, color1.a );
                                    }
                                `),
                            },
                        },
                });
            }
            else if ( this._render_mode === RenderMode.HEIGHTMAP ) {
                const useBase = props.heightmaps.length === 3;
                const base = useBase ? " - getHeightmapValue3( no_data )" : "";
                const base_wgsl = useBase ? " - mapray_rm_height3( a_uv, no_data )" : "";
                hooks.push({
                        name: "color",
                        vs_injects: {
                            getValueForColorTable: {
                                override: (`
                                    float value1 = getHeightmapValue1( no_data );
                                    float value2 = getHeightmapValue2( no_data );
                                    return mix( value1, value2, u_interpolation_alpha )${base};
                                `),
                            },
                        },
                        fs_injects: {
                            getColor: {
                                override: (`
                                    if ( 0.000001 < v_no_data ) {
                                        color = getBaseImage0();
                                    }
                                    else {
                                        color = getColorTableColor();
                                    }
                                `),
                            },
                        },
                        vs_injects_wgsl: {
                            mapray_rm_value_for_color_table: {
                                override: (`
                                    let value1 = mapray_rm_height1( a_uv, no_data );
                                    let value2 = mapray_rm_height2( a_uv, no_data );
                                    return mix( value1, value2, u_draw.u_interpolation_alpha )${base_wgsl};
                                `),
                            },
                        },
                        fs_injects_wgsl: {
                            mapray_rm_color: {
                                override: (`
                                    let base = mapray_rm_base_image0( in );
                                    let table = mapray_rm_color_table_color( in );
                                    if ( 0.000001 < in.no_data ) {
                                        (*color) = base;
                                    }
                                    else {
                                        (*color) = table;
                                    }
                                `),
                            },
                        },
                });
            }
            else if ( this._render_mode === RenderMode.COLOR_AND_HEIGHTMAP ) {
                const useBase = props.heightmaps.length === 3;
                const base = useBase ? " - getHeightmapValue3( no_data )" : "";
                const base_wgsl = useBase ? " - mapray_rm_height3( a_uv, no_data )" : "";
                if ( animation_height ) {
                    hooks.push({
                            name: "height-animation",
                            vs_injects: {
                                getValueForHeight: {
                                    override: (`
                                        float value1 = getHeightmapValue1( no_data );
                                        float value2 = getHeightmapValue2( no_data );
                                        float type = getRegionType();
                                        return mix(
                                            value1,
                                            mix( value1, value2, u_interpolation_alpha ),
                                            step( 0.6, type )
                                        );
                                    `),
                                },
                            },
                            vs_injects_wgsl: {
                                mapray_rm_value_for_height: {
                                    override: (`
                                        let value1 = mapray_rm_height1( a_uv, no_data );
                                        let value2 = mapray_rm_height2( a_uv, no_data );
                                        let rtype = mapray_rm_region_type_vs( a_uv );
                                        return mix(
                                            value1,
                                            mix( value1, value2, u_draw.u_interpolation_alpha ),
                                            step( 0.6, rtype )
                                        );
                                    `),
                                },
                            },
                    });
                }
                hooks.push({
                        name: "color", // require(region)
                        vs_injects: {
                            getValueForColorTable: {
                                override: (`
                                    float value1 = getHeightmapValue1( no_data );
                                    float value2 = getHeightmapValue2( no_data );
                                    return mix( value1, value2, u_interpolation_alpha )${base};
                                `),
                            },
                        },
                        fs_injects: {
                            getColor: {
                                override: (`
                                    if ( 0.000001 < v_no_data ) {
                                        color = getBaseImage0();
                                    }
                                    else {
                                        float type = getRegionType();
                                        vec4 base =  getBaseImage0();
                                        vec4 color1 = getBaseImage1();
                                        color1 = mix( base, color1, color1.a );
                                        color = mix(
                                            mix(
                                                color1,
                                                getSectionColor(),
                                                step( 0.2, type )
                                            ),
                                            getColorTableColor(),
                                            step( 0.8, type )
                                        );
                                    }
                                `),
                            },
                        },
                        vs_injects_wgsl: {
                            mapray_rm_value_for_color_table: {
                                override: (`
                                    let value1 = mapray_rm_height1( a_uv, no_data );
                                    let value2 = mapray_rm_height2( a_uv, no_data );
                                    return mix( value1, value2, u_draw.u_interpolation_alpha )${base_wgsl};
                                `),
                            },
                        },
                        fs_injects_wgsl: {
                            mapray_rm_color: {
                                override: SWITCH_COLOR_WGSL,
                            },
                        },
                });
            }
            else if ( this._render_mode === RenderMode.COLOR_REGION ) {
                if ( animation_height ) {
                    hooks.push({
                            name: "height-animation",
                            vs_injects: {
                                getValueForHeight: {
                                    override: (`
                                        float value1 = getHeightmapValue1( no_data );
                                        float value2 = getHeightmapValue2( no_data );
                                        float type = getRegionType();
                                        return mix(
                                            mix( value1, value2, u_interpolation_alpha ),
                                            value1,
                                            1.0 - step( 0.6, type )
                                        );
                                    `),
                                },
                            },
                            vs_injects_wgsl: {
                                mapray_rm_value_for_height: {
                                    override: (`
                                        let value1 = mapray_rm_height1( a_uv, no_data );
                                        let value2 = mapray_rm_height2( a_uv, no_data );
                                        let rtype = mapray_rm_region_type_vs( a_uv );
                                        return mix(
                                            mix( value1, value2, u_draw.u_interpolation_alpha ),
                                            value1,
                                            1.0 - step( 0.6, rtype )
                                        );
                                    `),
                                },
                            },
                    });
                }
                hooks.push({
                        name: "color", // require(region)
                        fs_injects: {
                            getColor: {
                                override: (`
                                    if ( 0.000001 < v_no_data ) {
                                        color = getBaseImage0();
                                    }
                                    else {
                                        float type = getRegionType();
                                        vec4 base =  getBaseImage0();
                                        vec4 color1 = getBaseImage1();
                                        vec4 color2 = getBaseImage2();
                                        color = mix(
                                            mix(
                                                color1,
                                                getSectionColor(),
                                                step( 0.2, type )
                                            ),
                                            mix( color1, color2, u_interpolation_alpha ),
                                            step( 0.8, type )
                                        );
                                        color = vec4( mix( base.rgb, color.rgb, color.a ), 1.0 );
                                    }
                                `),
                            },
                        },
                        fs_injects_wgsl: {
                            mapray_rm_color: {
                                override: (`
                                    let base = mapray_rm_base_image0( in );
                                    let color1 = mapray_rm_base_image1( in );
                                    let color2 = mapray_rm_base_image2( in );
                                    if ( 0.000001 < in.no_data ) {
                                        (*color) = base;
                                    }
                                    else {
                                        let rtype = mapray_rm_region_type( in );
                                        (*color) = mix(
                                            mix(
                                                color1,
                                                mapray_rm_section_color(),
                                                step( 0.2, rtype )
                                            ),
                                            mix( color1, color2, u_draw.u_interpolation_alpha ),
                                            step( 0.8, rtype )
                                        );
                                        (*color) = vec4<f32>( mix( base.rgb, (*color).rgb, (*color).a ), 1.0 );
                                    }
                                `),
                            },
                        },
                });
            }
            else { // error
                console.warn("unsupported render mode: " + this._render_mode);
            }
        }
        else {
            if ( this._render_mode === RenderMode.COLOR ) {
                hooks.push({
                        name: "color",
                        fs_injects: {
                            getColor: {
                                override: (`
                                    if ( 0.000001 < v_no_data ) {
                                        color = getBaseImage0();
                                    }
                                    else {
                                        vec4 color1 = getBaseImage1();
                                        vec4 base = getBaseImage0();
                                        color = mix( base, color1, color1.a );
                                    }
                                `),
                            },
                        },
                        fs_injects_wgsl: {
                            mapray_rm_color: {
                                override: (`
                                    let color1 = mapray_rm_base_image1( in );
                                    let base = mapray_rm_base_image0( in );
                                    if ( 0.000001 < in.no_data ) {
                                        (*color) = base;
                                    }
                                    else {
                                        (*color) = mix( base, color1, color1.a );
                                    }
                                `),
                            },
                        },
                });
            }
            else if ( this._render_mode === RenderMode.HEIGHTMAP ) {
                hooks.push({
                        name: "heightmap",
                        fs_injects: {
                            getColor: {
                                override: (`
                                    if ( 0.000001 < v_no_data ) {
                                        color = getBaseImage0();
                                    }
                                    else {
                                        color = getColorTableColor();
                                    }
                                `),
                            },
                        },
                        fs_injects_wgsl: {
                            mapray_rm_color: {
                                override: (`
                                    let base = mapray_rm_base_image0( in );
                                    let table = mapray_rm_color_table_color( in );
                                    if ( 0.000001 < in.no_data ) {
                                        (*color) = base;
                                    }
                                    else {
                                        (*color) = table;
                                    }
                                `),
                            },
                        },
                });
            }
            else if ( this._render_mode === RenderMode.COLOR_AND_HEIGHTMAP ) {
                hooks.push({
                        name: "color-switch", // require(region)
                        fs_injects: {
                            getColor: {
                                override: (`
                                    if ( 0.000001 < v_no_data ) {
                                        color = getBaseImage0();
                                    }
                                    else {
                                        float type = getRegionType();
                                        vec4 base = getBaseImage0();
                                        vec4 color1 = getBaseImage1();
                                        color1 = mix( base, color1, color1.a );
                                        color = mix(
                                            mix(
                                                color1,
                                                getSectionColor(),
                                                step( 0.2, type )
                                            ),
                                            getColorTableColor(),
                                            step( 0.8, type )
                                        );
                                    }
                                `),
                            },
                        },
                        fs_injects_wgsl: {
                            mapray_rm_color: {
                                override: SWITCH_COLOR_WGSL,
                            },
                        },
                });
            }
            else { // error
                console.warn("unsupported render mode: " + this._render_mode);
            }
        }

        if ( this._gridVisibility ) {
            hooks.push({
                name: "grid",
                fs_decl: (`
                    uniform vec2 u_unit_size;  // テクスチャ座標で1m
                `),
                fs_funcs: [
                    `vec4 getGridLine( vec4 color ) {
                            return vec4(
                                mix(
                                    mix(
                                        color.rgb,
                                        vec3(0.0, 0.0, 0.0),
                                        0.2 * float(any(lessThan(
                                                    mod( v_uv, 1.0 ),
                                                    vec2( 0.01 )
                                        )))
                                    ),
                                    vec3(0.0, 0.0, 0.0),
                                    0.2 * float(any(lessThan(
                                                mod( v_uv, 0.5 ),
                                                vec2( 0.007 )
                                    )))
                                ),
                            color.a);
                    }`,
                ],
                fs_injects: {
                    getColor: {
                        postamble: (`
                            if ( 0.5 < getOverrayOpacity() ) {
                                color = getGridLine( color );
                            }
                        `),
                    },
                },
                // mod( x, y ) は x - y * floor( x / y )
                fs_funcs_wgsl: [
                    `fn mapray_rm_grid_line( in : RastermapVertex, color : vec4<f32> ) -> vec4<f32> {
                        let mod1 = in.uv - floor( in.uv );
                        let mod2 = in.uv - 0.5 * floor( in.uv / 0.5 );
                        return vec4<f32>(
                            mix(
                                mix(
                                    color.rgb,
                                    vec3<f32>( 0.0, 0.0, 0.0 ),
                                    0.2 * f32( any( mod1 < vec2<f32>( 0.01 ) ) )
                                ),
                                vec3<f32>( 0.0, 0.0, 0.0 ),
                                0.2 * f32( any( mod2 < vec2<f32>( 0.007 ) ) )
                            ),
                            color.a );
                    }`,
                ],
                fs_injects_wgsl: {
                    mapray_rm_color: {
                        postamble: (`
                            if ( 0.5 < mapray_rm_overray_opacity( in ) ) {
                                (*color) = mapray_rm_grid_line( in, (*color) );
                            }
                        `),
                    },
                },
            });
        }

        if ( isScene ) {
            hooks.push({
                name: "atmosphere-output",
                fs_injects: {
                    main: {
                        postamble: "o_color = applyAtmosphereToColor( o_color );",
                    },
                },
                fs_injects_wgsl: {
                    main: {
                        postamble: "o_color = mapray_rm_apply_atmosphere( in, o_color );",
                    },
                },
            });
        }

        return hooks;
    }


    override setParameters( stage: RenderStage, primitive: Primitive )
    {
        super.setParameters( stage, primitive );
        this.setObjToClip( stage, primitive );

        const draw = RastermapTilesPolygonPipeline.DRAW_UNIFORMS;

        if ( stage.getRenderTarget() === RenderStage.RenderTarget.SCENE ) {
            this.sendUniform( draw, U_OBJ_TO_GOCS, primitive.transform );
        }

        if ( primitive.properties ) {
            const properties = primitive.properties as PrimitiveProperties;

            // @ts-ignore
            const rflake = stage.current_render_object;
            const { x, y, z } = rflake.flake;

            this.sendUniform( draw, U_INVALID_COLOR, this._alpha_enable ? TRANSPARENT : GRAY );

            const use_animation = this._animation_mode !== AnimationMode.NONE;

            const use_region = (
                use_animation ?
                (
                    this._render_mode === RenderMode.COLOR_AND_HEIGHTMAP ||
                    this._render_mode === RenderMode.COLOR_REGION
                ):
                (
                    this._render_mode === RenderMode.COLOR_AND_HEIGHTMAP
                )
            );

            const colormap0 = this._selectBaseColormap( stage, properties );
            if ( colormap0 !== null ) {
                const { tile_cache } = colormap0;

                let zi = Math.ceil( rflake.lod + tile_cache.getImageZBias() );
                if ( zi > z ) zi = z;

                const tiles = tile_cache.findNearestAncestors( z, x, y, zi );

                if ( tiles[0] !== null ) {
                    const image_hi = this._getImageParameter( tiles[0], z, x, y, tile_cache.getImageZBias() );
                    this.sendUniform( draw, U_COLORMAP0_RECT_HI, image_hi.texcoord_rect );
                    this._bindImage( COLORMAP0_IMAGE, image_hi.texture );
                }

                // @ts-ignore
                if ( stage._tmp_tile_cache1.indexOf( tile_cache ) === -1 ) {
                    // @ts-ignore
                    stage._tmp_tile_cache1.push( tile_cache ); // @ToDo: fix this
                }
            }

            if ( properties.colormaps ) {
                const colormaps = properties.colormaps;
                for ( let i = 0; i < Math.min( colormaps.length, COLORMAP_IMAGES.length ); i++ ) {
                    const colormap = colormaps[i];
                    const { tile_cache } = colormap;

                    let zi = Math.ceil( rflake.lod + tile_cache.getImageZBias() );
                    if ( zi > z ) zi = z;

                    const tiles = tile_cache.findNearestAncestors( z, x, y, zi );

                    if ( tiles[0] !== null ) {
                        const image_hi = this._getImageParameter( tiles[0], z, x, y, tile_cache.getImageZBias() );
                        this.sendUniform( draw, U_COLORMAP_RECTS_HI[i], image_hi.texcoord_rect );
                        this._bindImage( COLORMAP_IMAGES[i], image_hi.texture );
                    }

                    if ( use_region ) {
                        if ( rflake.flake.mask ) {
                            this._bindImage( REGION_IMAGE, rflake.flake.mask.texture );
                        }
                    }
                    // @ts-ignore
                    if ( stage._tmp_tile_cache1.indexOf( tile_cache ) === -1 ) {
                        // @ts-ignore
                        stage._tmp_tile_cache1.push( tile_cache ); // @ToDo: fix this
                    }
                }
            }

            if ( properties.heightmaps ) {
                const heightmaps = properties.heightmaps;
                this.sendUniform( draw, U_UP, rflake.flake.getUpperDirection( this._up_buf ) );

                for ( let i = 0; i < Math.min( heightmaps.length, HEIGHTMAP_IMAGES.length ); i++ ) {
                    const heightmap = heightmaps[i]
                    const { tile_cache } = heightmap;

                    let zi = Math.ceil( rflake.lod + tile_cache.getImageZBias() );
                    if ( zi > z ) zi = z;
                    const tiles = tile_cache.findNearestAncestors( z, x, y, zi );

                    if ( tiles[0] !== null ) {
                        const image_hi = this._getImageParameter( tiles[0], z, x, y, tile_cache.getImageZBias() );
                        const u_hm = U_HEIGHTMAPS[i];
                        this.sendUniform( draw, u_hm.rect_hi, image_hi.texcoord_rect );
                        this._bindImage( HEIGHTMAP_IMAGES[i], image_hi.texture );
                        const info = heightmap.provider.getInfo();
                        if ( info.pixel_format && info.pixel_format.type === "height" ) {
                            const pixelFormat = info.pixel_format as ImageProvider.HeightmapPixelFormat;
                            this.sendUniform( draw, u_hm.offset,     pixelFormat.offset );
                            this.sendUniform( draw, u_hm.resolution, pixelFormat.resolution );
                            this.sendUniform( draw, u_hm.no_data,    pixelFormat.no_data );
                        }
                    }
                    // @ts-ignore
                    if ( stage._tmp_tile_cache2.indexOf( tile_cache ) === -1 ) {
                        // @ts-ignore
                        stage._tmp_tile_cache2.push( tile_cache ); // @ToDo: fix this
                    }
                }
            }

            if ( stage.getRenderTarget() === RenderStage.RenderTarget.SCENE ) {
                this.sendUniform( draw, U_COLOR_TABLE_MIN, this._color_table_min );
                this.sendUniform( draw, U_COLOR_TABLE_MAX, this._color_table_max );
                this._bindImage( COLOR_TABLE_IMAGE, this._color_table_image.handle );
            }

            if ( use_animation ) {
                this.sendUniform( draw, U_INTERPOLATION_ALPHA, properties.alpha );
            }
        }
    }


    /** タイルの画像をバインドする */
    private _bindImage( { unit }: ImageUnit, texture: GpuTexture ): void
    {
        this.bindGpuTexture( unit, texture );
    }


    /**
     * 下地に使う画像を選ぶ。null のときは下地を透明にする。
     */
    private _selectBaseColormap( stage: RenderStage, props: PrimitiveProperties ): AbstractRastermapTilesPolygonEntity.ColormapProp | null
    {
        if ( props.base_colormap ) {
            return props.base_colormap;
        }
        const viewer = stage.viewer;
        if ( viewer.getVisibility( ViewerDefs.Category.GROUND ) && viewer.render_mode === ViewerDefs.RenderMode.SURFACE ) {
            return { provider: viewer.image_provider, tile_cache: viewer.tile_texture_cache };
        }
        return null;
    }


    /**
     * 画像パラメータを取得
     */
    private _getImageParameter( tile: TileTexture,
                                zg: number,
                                x:  number,
                                y:  number,
                                image_zbias: number ): ImageParameter
    {
        if ( tile !== null ) {
            const pow = Math.pow( 2, tile.z - zg );
            return {
                lod:           tile.z - image_zbias,
                texture:       tile.texture,
                texcoord_rect: [x*pow - tile.x, 1 - (y + 1)*pow + tile.y, pow, pow]
            };
        }
        else {
            throw new Error("?");
        }
    }


    protected createShader( shader_type: "vertex_shader" | "fragment_shader",
                            shader_hooks: Material.ShaderHookOption[],
                            use_atmosphere: boolean ): string {
        const shader = new Material.ShaderSourceBuilder();

        const main = Material.Func.fromOption([ "void main", [], `` ]);
        shader.addFunc( main, { defInfo: "core" } );

        for ( const shaderHook of shader_hooks ) {
            const name = shaderHook.name;

            const decl = shader_type === "vertex_shader" ? shaderHook.vs_decl : shaderHook.fs_decl;
            if ( decl ) {
                shader.addDeclaration( decl, { defInfo: name });
            }

            const funcs = shader_type === "vertex_shader" ? shaderHook.vs_funcs : shaderHook.fs_funcs;
            if ( funcs ) {
                for ( const funcOption of funcs ) {
                    const func = Material.Func.fromOption( funcOption );
                    shader.addFunc( func, { defInfo: name } );
                }
            }

            const injects = shader_type === "vertex_shader" ? shaderHook.vs_injects : shaderHook.fs_injects;
            if ( injects ) {
                for ( const key of Object.keys( injects ) ) {
                    const injectOption = injects[key];
                    shader.injectFunc( key, injectOption, { defInfo: name } );
                }
            }
        }

        const source = (shader_type === "fragment_shader" ? "precision highp float;\n" : "") + shader.createSource();
        if ( shader_type !== "fragment_shader" || !use_atmosphere ) {
            return "#version 300 es\n" + source;
        }
        return "#version 300 es\n"
             + ldr_output_glsl
             + atmosphere_ground_glsl
             + source;
    }
}



const TRANSPARENT = GeoMath.createVector4f([ 0.0, 0.0, 0.0, 0.0 ]);
const GRAY        = GeoMath.createVector4f([ 0.8, 0.8, 0.8, 1.0 ]);


/** サンプラの名前とテクスチャユニット番号の対 */
interface ImageUnit {
    readonly name: string;
    readonly unit: number;
}

function imageUnit( name: string ): ImageUnit
{
    return Object.freeze( { name, unit: RastermapTilesPolygonPipeline.TEXTURE_UNITS.require( name ) } );
}

const COLORMAP0_IMAGE    = imageUnit( "u_colormap0_image_hi" );
const COLORMAP_IMAGES    = Object.freeze( [ imageUnit( "u_colormap1_image_hi" ), imageUnit( "u_colormap2_image_hi" ) ] );
const HEIGHTMAP_IMAGES   = Object.freeze( [ imageUnit( "u_heightmap1_image_hi" ), imageUnit( "u_heightmap2_image_hi" ), imageUnit( "u_heightmap3_image_hi" ) ] );
const COLOR_TABLE_IMAGE  = imageUnit( "u_color_table_image" );
const REGION_IMAGE       = imageUnit( "u_region_image" );

const DRAW_U                 = RastermapTilesPolygonPipeline.DRAW_UNIFORMS;
const U_OBJ_TO_GOCS          = DRAW_U.require( "u_obj_to_gocs" );
const U_INVALID_COLOR        = DRAW_U.require( "u_invalid_color" );
const U_COLORMAP0_RECT_HI    = DRAW_U.require( "u_colormap0_texcoord_rect_hi" );
const U_COLORMAP_RECTS_HI    = Object.freeze( [
    DRAW_U.require( "u_colormap1_texcoord_rect_hi" ),
    DRAW_U.require( "u_colormap2_texcoord_rect_hi" ),
] );
const U_UP                   = DRAW_U.require( "u_up" );
const U_HEIGHTMAPS           = Object.freeze( [ 1, 2, 3 ].map( n => Object.freeze( {
    rect_hi:    DRAW_U.require( `u_heightmap${n}_texcoord_rect_hi` ),
    offset:     DRAW_U.require( `u_heightmap${n}_offset` ),
    resolution: DRAW_U.require( `u_heightmap${n}_resolution` ),
    no_data:    DRAW_U.require( `u_heightmap${n}_no_data` ),
} ) ) );
const U_COLOR_TABLE_MIN      = DRAW_U.require( "u_color_table_min" );
const U_COLOR_TABLE_MAX      = DRAW_U.require( "u_color_table_max" );
const U_INTERPOLATION_ALPHA  = DRAW_U.require( "u_interpolation_alpha" );


/** COLOR_AND_HEIGHTMAP の `getColor` の WGSL。アニメーションの有無で同じ。サンプリングは分岐の前に置く */
const SWITCH_COLOR_WGSL = `
    let base = mapray_rm_base_image0( in );
    var color1 = mapray_rm_base_image1( in );
    let table = mapray_rm_color_table_color( in );
    if ( 0.000001 < in.no_data ) {
        (*color) = base;
    }
    else {
        let rtype = mapray_rm_region_type( in );
        color1 = mix( base, color1, color1.a );
        (*color) = mix(
            mix(
                color1,
                mapray_rm_section_color(),
                step( 0.2, rtype )
            ),
            table,
            step( 0.8, rtype )
        );
    }
`;



/**
 * 画像の情報
 */
interface ImageParameter {

    /**
     * 詳細レベル
     */
    lod: number;

    /**
     * テクスチャ
     */
    texture: GpuTexture;

    /**
     * 切り取り矩形
     */
    texcoord_rect: [s: number, t: number, w: number, h: number];

}



export default RastermapTilesPolygonMaterial;


registerBuiltinMaterial( RastermapTilesPolygonMaterial );
