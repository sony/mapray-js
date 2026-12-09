// ModelMaterial の代表的なバリアントの options (シェーダの組み立てを確かめるテストが共有する)

import MaterialHook from "../../dist/es/MaterialHook";
import { AtmosphereLightingMode } from "../../dist/es/AtmosphereLighting";


const LAYERS = {
    has_clearcoat: true, has_clearcoat_map: true, has_clearcoat_roughness_map: true, has_clearcoat_normal_map: true,
    has_sheen: true, has_sheen_color_map: true, has_sheen_roughness_map: true,
    has_iridescence: true, has_iridescence_map: true, has_iridescence_thickness_map: true,
    has_anisotropy: true, has_anisotropy_map: true, has_tangent: true,
};

const VERTEX_HOOK = new MaterialHook( { vertex_glsl: "void materialVertexWorld( inout VertexInputs v ) { v.position.z += v.lod_blend; }" } );


/** 名前から options。大気は指定の無い限り OFF、法線あり */
export const MODEL_VARIANTS = Object.fromEntries( Object.entries( {
    base:         {},
    textured:     { has_texture: true, has_normal_map: true, has_tangent: true, has_metallic_roughness_map: true,
                    has_emissive_map: true, has_occlusion_map: true, has_texcoord_1: true, has_vertex_color: true },
    skin:         { has_skin: true },
    morph:        { morph_targets: 3, morph_normals: true },
    morph8:       { morph_targets: 8, morph_normals: true, morph_tangents: true, has_tangent: true },
    instancing:   { has_instancing: true },
    transmission: { has_transmission: true, has_transmission_map: true, has_volume: true, has_volume_map: true, has_dispersion: true },
    layers:       LAYERS,
    specular:     { has_specular_map: true, has_specular_color_map: true, has_diffuse_roughness: true, has_diffuse_roughness_map: true },
    punctual:     { has_punctual: true },
    unlit:        { is_unlit: true, has_texture: true },
    mask:         { alpha_mode: "MASK", has_texture: true, double_sided: true },
    shadow_stub:  { shadow_stub: true },
    physical:     { atmosphere_lighting_mode: AtmosphereLightingMode.PHYSICAL },
    physical_nomoon: { atmosphere_lighting_mode: AtmosphereLightingMode.PHYSICAL, no_moon_sky_view: true },
    simple:       { atmosphere_lighting_mode: AtmosphereLightingMode.SIMPLE },
    flat:         { has_normal: false, flat_normal: true },
    no_normal:    { has_normal: false },
    hook:         { hook: VERTEX_HOOK },
    rid:          { rid_material: true },
    rid_skin_instancing: { rid_material: true, has_skin: true, has_instancing: true },
    rid_hook:     { rid_material: true, hook: VERTEX_HOOK, has_normal: true },
    depth:        { depth_only: true },
    depth_skin_cutout: { depth_only: true, has_skin: true, alpha_mode: "MASK", has_texture: true, has_texcoord_1: true },
    depth_instancing:  { depth_only: true, has_instancing: true },
    depth_cutout: { depth_only: true, alpha_mode: "MASK", has_texture: true },
    depth_hook:   { depth_only: true, hook: VERTEX_HOOK, has_normal: true },
} ).map( ( [ name, options ] ) => [ name, { atmosphere_lighting_mode: AtmosphereLightingMode.OFF, has_normal: true, ...options } ] ) );


const TANGENT = { has_tangent: true };

/** 切り替えごとの部分。WGSL を持つバリアント (影の深度とフックを除く) をこれと大気の 3 経路の組で作る */
const WGSL_PARTS = {
    base:              {},
    texture:           { has_texture: true },
    mr_map:            { has_metallic_roughness_map: true },
    normal_map:        { has_normal_map: true },
    normal_map_tan:    { has_normal_map: true, ...TANGENT },
    emissive_map:      { has_emissive_map: true },
    occlusion_map:     { has_occlusion_map: true },
    occlusion_mr:      { has_occlusion_map: true, has_metallic_roughness_map: true, occlusion_from_mr_map: true },
    specular:          { has_specular_map: true, has_specular_color_map: true },
    specular_shared:   { has_specular_map: true, has_specular_color_map: true, specular_color_from_specular_map: true },
    diffuse_rough:     { has_diffuse_roughness: true, has_diffuse_roughness_map: true },
    diffuse_rough_mr:  { has_diffuse_roughness: true, has_diffuse_roughness_map: true, has_metallic_roughness_map: true,
                         diffuse_roughness_from_mr_map: true },
    clearcoat:         { has_clearcoat: true, has_clearcoat_map: true, has_clearcoat_roughness_map: true, has_clearcoat_normal_map: true },
    clearcoat_shared:  { has_clearcoat: true, has_clearcoat_map: true, has_clearcoat_roughness_map: true,
                         clearcoat_roughness_from_clearcoat_map: true, has_clearcoat_normal_map: true, ...TANGENT },
    sheen:             { has_sheen: true, has_sheen_color_map: true, has_sheen_roughness_map: true },
    sheen_shared:      { has_sheen: true, has_sheen_color_map: true, has_sheen_roughness_map: true, sheen_roughness_from_color_map: true },
    iridescence:       { has_iridescence: true, has_iridescence_map: true, has_iridescence_thickness_map: true },
    iridescence_shared: { has_iridescence: true, has_iridescence_map: true, has_iridescence_thickness_map: true,
                          iridescence_thickness_from_iridescence_map: true },
    anisotropy:        { has_anisotropy: true, has_anisotropy_map: true },
    anisotropy_tan:    { has_anisotropy: true, has_anisotropy_map: true, has_normal_map: true, ...TANGENT },
    transmission:      { has_transmission: true, has_transmission_map: true },
    volume:            { has_transmission: true, has_volume: true, has_volume_map: true },
    dispersion:        { has_transmission: true, has_volume: true, has_dispersion: true },
    flat:              { has_normal: false, flat_normal: true, has_normal_map: true, double_sided: true },
    no_normal:         { has_normal: false, has_texture: true },
    vertex_color:      { has_vertex_color: true },
    texcoord1:         { has_texture: true, has_texcoord_1: true, has_normal_map: true },
    skin:              { has_skin: true, has_normal_map: true, ...TANGENT },
    morph:             { morph_targets: 3 },
    morph8:            { morph_targets: 8, morph_normals: true, morph_tangents: true, ...TANGENT },
    morph_tangent:     { morph_targets: 5, morph_tangents: true, ...TANGENT },
    instancing:        { has_instancing: true, has_vertex_color: true, has_normal_map: true, ...TANGENT },
    unlit:             { is_unlit: true, has_texture: true, alpha_mode: "MASK", has_instancing: true },
    mask:              { alpha_mode: "MASK", has_texture: true },
    double_sided:      { double_sided: true, has_normal_map: true, has_anisotropy: true },
    no_moon:           { no_moon_sky_view: true },
    punctual:          { has_punctual: true, has_anisotropy: true, has_diffuse_roughness: true, has_transmission: true },
    shadow_stub:       { shadow_stub: true },
};

/** WGSL を持つバリアント。名前は `<部分>/<大気の経路>` と RID */
export const MODEL_WGSL_VARIANTS = Object.fromEntries( [
    ...Object.entries( WGSL_PARTS ).flatMap( ( [ name, part ] ) =>
        [ AtmosphereLightingMode.PHYSICAL, AtmosphereLightingMode.SIMPLE, AtmosphereLightingMode.OFF ]
            .map( mode => [ `${name}/${mode}`, { has_normal: true, ...part, atmosphere_lighting_mode: mode } ] ) ),
    [ "rid", { rid_material: true } ],
    [ "rid_normal", { rid_material: true, has_normal: true } ],
    [ "rid_skin_instancing", { rid_material: true, has_skin: true, has_instancing: true, has_normal: true } ],
] );
