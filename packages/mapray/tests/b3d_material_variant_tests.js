// B3D のマテリアルが、描くメッシュの属性ごとに別のディスクリプタを返すことを固定する。
//
// 法線・テクスチャ座標を持たないタイルがあり、WebGPU は宣言した頂点属性が配置に全部要る。
// バリアントが属性を区別しないと、法線の無いタイルを法線ありの配置で描く (またはその逆)。
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";

import { RenderPass, RenderState, TextureFormat } from "../dist/es/gpu/index";
import B3dMaterial from "../dist/es/B3dMaterial";
import B3dPipeline from "../dist/es/B3dPipeline";
import LightShadow from "../dist/es/LightShadow";
import { AtmosphereLightingMode } from "../dist/es/AtmosphereLighting";


const PASS  = new RenderPass( { color: [ { format: TextureFormat.Format.RGBA16F } ],
                                depth: { format: TextureFormat.Format.DEPTH24_STENCIL8 } } );
const STATE = new RenderState( {} );


/** 指定した属性だけを持つメッシュ */
function meshWith( ...names )
{
    return { hasAttribute: name => names.includes( name ) };
}


/** ディスクリプタの頂点属性の名前 */
function attributeNamesOf( option )
{
    return option.vertex_buffers.flatMap( buffer => buffer.attributes.map( a => a.name ) );
}


test( "draw B3D meshes with and without normals alternately and check each gets its own description", () => {
    const glenv = createGLEnvStub( createGLStub() );
    const material = new B3dMaterial( glenv, { ridMaterial: false, clip_coloring: false,
                                               atmosphere_lighting_mode: AtmosphereLightingMode.PHYSICAL } );
    const with_normal    = meshWith( "a_position", "a_normal", "a_texcoord" );
    const without_normal = meshWith( "a_position", "a_texcoord" );

    const options = [];
    for ( const mesh of [ with_normal, without_normal, with_normal, without_normal ] ) {
        material.setMeshContents( mesh );
        options.push( material.pipelineOption( PASS, STATE ) );
    }

    expect( attributeNamesOf( options[0] ) ).toContain( "a_normal" );
    expect( attributeNamesOf( options[1] ) ).not.toContain( "a_normal" );
    expect( attributeNamesOf( options[1] ) ).toContain( "a_texcoord" );
    expect( options[1] ).not.toBe( options[0] );

    // 同じ属性の 2 回目は 1 回目のディスクリプタをそのまま返す
    expect( options[2] ).toBe( options[0] );
    expect( options[3] ).toBe( options[1] );

    // 同じ生成オプションの別のマテリアルも同じディスクリプタを返す
    const other = new B3dMaterial( glenv, { ridMaterial: false, clip_coloring: false,
                                            atmosphere_lighting_mode: AtmosphereLightingMode.PHYSICAL } );
    other.setMeshContents( without_normal );
    expect( other.pipelineOption( PASS, STATE ) ).toBe( options[1] );
} );


test( "a B3D mesh without normals gets a fixed normal in both shading languages instead of normalizing zero", () => {
    const material = new B3dMaterial( createGLEnvStub( createGLStub() ), { ridMaterial: false, clip_coloring: false,
                                                                            atmosphere_lighting_mode: AtmosphereLightingMode.PHYSICAL } );
    material.setMeshContents( meshWith( "a_position", "a_texcoord" ) );
    const shader = material.pipelineOption( PASS, STATE ).shader;

    expect( shader.vertex_glsl ).toContain( "#define B3D_NO_NORMAL" );
    expect( shader.vertex_wgsl ).toContain( "out.gocs_normal = normalize( out.gocs_position );" );
    expect( shader.vertex_wgsl ).not.toContain( "a_normal" );

    material.setMeshContents( meshWith( "a_position", "a_normal", "a_texcoord" ) );
    const with_normal = material.pipelineOption( PASS, STATE ).shader;
    expect( with_normal.vertex_glsl ).not.toContain( "#define B3D_NO_NORMAL" );
    expect( with_normal.vertex_wgsl ).toContain( "vec4<f32>( a_normal, 0.0 )" );
} );


test( "create B3D materials whose lighting modes resolve to the same mode and check they share one description", () => {
    const glenv = createGLEnvStub( createGLStub() );
    const mesh  = meshWith( "a_position", "a_normal", "a_texcoord" );
    const optionOf = mode => {
        const material = new B3dMaterial( glenv, { ridMaterial: false, clip_coloring: false, atmosphere_lighting_mode: mode } );
        material.setMeshContents( mesh );
        return material.pipelineOption( PASS, STATE );
    };

    // 法線のあるメッシュでは INHERIT (viewer なし) と AUTO はどちらも PHYSICAL に解ける
    const physical = optionOf( AtmosphereLightingMode.PHYSICAL );
    expect( optionOf( AtmosphereLightingMode.AUTO ) ).toBe( physical );
    expect( optionOf( AtmosphereLightingMode.INHERIT ) ).toBe( physical );
    expect( optionOf( AtmosphereLightingMode.OFF ) ).not.toBe( physical );
} );


test( "the B3D shadow caster description has no color target, reads only the position, keeps the caster state and clamps through mapray_shadow_caster_clip", () => {
    const glenv = createGLEnvStub( createGLStub() );
    const material = new B3dMaterial( glenv, { ridMaterial: false, clip_coloring: true, depth_only: true } );

    const options = [];
    for ( const mesh of [ meshWith( "a_position", "a_normal", "a_texcoord" ), meshWith( "a_position" ) ] ) {
        material.setMeshContents( mesh );
        options.push( material.pipelineOption( LightShadow.CASTER_PASS, LightShadow.CASTER_STATE ) );
    }
    const option = options[0];

    // 位置しか読まないので、メッシュの属性によらずディスクリプタは 1 つ
    expect( options[1] ).toBe( option );
    expect( option.pass.color ).toHaveLength( 0 );
    expect( option.render_state ).toBe( LightShadow.CASTER_STATE );
    expect( attributeNamesOf( option ) ).toEqual( [ "a_position" ] );
    expect( option.bind_group_layouts ).toEqual( [ B3dPipeline.RID_DRAW_BINDINGS ] );
    expect( material.draw_uniforms ).toBe( B3dPipeline.DRAW_UNIFORMS );
    expect( option.shader.fragment_wgsl ).not.toMatch( /@location/ );
    expect( option.shader.vertex_wgsl ).toMatch( /mapray_shadow_caster_clip\( u_draw\.u_obj_to_clip \* a_position \)/ );
    expect( option.shader.vertex_glsl ).toMatch( /gl_Position\.z = max\( gl_Position\.z, -gl_Position\.w \)/ );
} );
