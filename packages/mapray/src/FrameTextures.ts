import type Material from "./Material";
import { PUNCTUAL_LIGHTS_FORMAT } from "./PunctualGrid";
import type BindGroup from "./gpu/BindGroup";
import BindGroupLayout from "./gpu/BindGroupLayout";
import type Device from "./gpu/Device";
import type GpuBuffer from "./gpu/GpuBuffer";
import type GpuTexture from "./gpu/GpuTexture";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";
import SamplerState from "./gpu/SamplerState";


/**
 * フレーム内で共有するテクスチャを論理名で管理するテーブル
 *
 * シャドウマップや大気 LUT などの管理クラスが論理名で登録する。バインドの定義 (種類・サンプラ・フォールバック) は
 * バインドの名前ごとに {@link entriesOf} が 1 つだけ持ち、フレームのグループは {@link groupFor} が組む。
 * マテリアルはどの名前を持つかだけを宣言する。
 *
 * @internal
 */
class FrameTextures {

    private readonly _entries = new Map<string, GpuTexture>();

    private readonly _buffers = new Map<string, GpuBuffer>();

    private readonly _groups = new WeakMap<BindGroupLayout, { version: number, group: BindGroup }>();

    private _version = 0;


    /**
     * 登録が変わるたびに増える
     *
     * {@link set}・{@link delete}・{@link setBuffer} で登録の中身が変わったときだけ増える。
     * {@link groupFor} はこれでグループを組み直す。
     */
    get version(): number { return this._version; }


    /**
     * テクスチャを登録する。同名のエントリが存在する場合は上書きする。
     */
    set( name: string, texture: GpuTexture ): void
    {
        if ( this._entries.get( name ) === texture ) return;
        this._entries.set( name, texture );
        ++this._version;
    }


    /**
     * 登録されたテクスチャを取得する
     *
     * @return 未登録の場合は `undefined`
     */
    get( name: string ): GpuTexture | undefined
    {
        return this._entries.get( name );
    }


    /**
     * 登録を解除する
     */
    delete( name: string ): void
    {
        if ( this._entries.delete( name ) ) ++this._version;
    }


    /**
     * バッファを登録する
     *
     * @param name   - 登録の名前
     * @param buffer - 丸ごとバインドするバッファ。`null` なら解除する
     */
    setBuffer( name: string, buffer: GpuBuffer | null ): void
    {
        if ( buffer === ( this._buffers.get( name ) ?? null ) ) return;
        if ( buffer !== null ) this._buffers.set( name, buffer );
        else                   this._buffers.delete( name );
        ++this._version;
    }


    /**
     * フレームのグループ
     *
     * レイアウトと {@link version} の組ごとに 1 つ作る。登録の無い名前は定義のフォールバックで埋める。
     *
     * @param device - 描画するデバイス
     * @param layout - {@link isFrameLayout} が真のレイアウト
     */
    groupFor( device: Device, layout: BindGroupLayout ): BindGroup
    {
        const known = this._groups.get( layout );
        if ( known !== undefined && known.version === this._version ) return known.group;

        const resources: BindGroup.Resources = {};
        for ( const entry of layout.entries ) {
            const name = defined_names.get( entry )!;
            if ( entry.kind === BindGroupLayout.Kind.TEXTURE ) {
                const texture = this._entries.get( FRAME_NAMES[name] );
                if ( texture !== undefined ) resources[entry.name] = texture;
            }
            else if ( entry.kind === BindGroupLayout.Kind.SAMPLER ) {
                const sampler = DEFINITIONS[name].sampler_state;
                if ( sampler !== undefined ) resources[entry.name] = sampler;
            }
            else {
                const buffer = this._buffers.get( FRAME_NAMES[name] );
                if ( buffer === undefined ) throw new Error( `mapray: no buffer is registered for '${entry.name}'` );
                resources[entry.name] = buffer;
            }
        }
        device.fillBindGroupResources( layout, resources, "FrameTextures" );
        const group = device.getBindGroup( layout, resources );
        this._groups.set( layout, { version: this._version, group } );
        return group;
    }


    /**
     * GL を直接呼ぶ描画で、フレームのレイアウトのテクスチャをマテリアルのユニットへバインドする
     *
     * 登録の無い名前は {@link groupFor} と同じフォールバックをバインドする。sampler uniform のユニットもここで決める。
     *
     * @param device   - 描画するデバイス
     * @param material - GL を直接呼ぶ描画で描くマテリアル (`bindProgram()` 済み)
     * @param layout   - {@link isFrameLayout} が真のレイアウト
     * @param units    - バインドの名前からマテリアルのテクスチャユニット。無い名前はバインドしない
     */
    bindImmediate( device:   Device,
                   material: Material,
                   layout:   BindGroupLayout,
                   units:    { get( name: string ): number | undefined } ): void
    {
        for ( const entry of layout.entries ) {
            if ( entry.kind !== BindGroupLayout.Kind.TEXTURE ) continue;
            const unit = units.get( entry.name );
            if ( unit === undefined ) continue;
            const texture = this._entries.get( FRAME_NAMES[defined_names.get( entry )!] )
                         ?? device.fallbackTexture( entry.fallback!, entry.texture );
            material.setInteger( entry.name, unit );
            material.bindGpuTexture( unit, texture );
        }
    }


    /**
     * バインドの名前ごとの定義から、レイアウトのエントリを作る
     *
     * テクスチャはサンプラと対にする (整数テクスチャは `textureLoad` で読むので対を持たない)。フォールバックはすべて黒。
     *
     * @param name       - バインドの名前
     * @param binding    - 最初のエントリのバインディング番号。続くエントリは 1 つずつ増やす
     * @param visibility - どのステージから見えるか。描画のパイプラインは既定の `BOTH`、compute は `COMPUTE`
     */
    static entriesOf( name:       FrameTextures.Name,
                      binding:    number,
                      visibility: BindGroupLayout.Visibility = BindGroupLayout.Visibility.BOTH ): BindGroupLayout.Entry[]
    {
        const definition = DEFINITIONS[name];
        let entries: BindGroupLayout.Entry[];
        if ( definition.buffer !== undefined ) {
            entries = [ { name, binding, kind: BindGroupLayout.Kind.UNIFORM_BUFFER, visibility,
                          whole_buffer: true, format: definition.buffer } ];
        }
        else if ( definition.sampler === null ) {
            entries = [ { name, binding, kind: BindGroupLayout.Kind.TEXTURE, visibility,
                          texture: definition.texture, fallback: BindGroupLayout.Fallback.BLACK } ];
        }
        else {
            entries = BindGroupLayout.texturePair( name, binding, { visibility, texture: definition.texture,
                                                                    sampler: definition.sampler,
                                                                    fallback: BindGroupLayout.Fallback.BLACK } );
        }
        for ( const entry of entries ) defined_names.set( entry, name );
        return entries;
    }


    /**
     * 名前の並びを、続いたバインディング番号でレイアウトのエントリにする
     *
     * @param names      - バインドの名前の並び
     * @param binding    - 最初のエントリのバインディング番号
     * @param visibility - {@link entriesOf} と同じ
     */
    static entriesOfAll( names:      readonly FrameTextures.Name[],
                         binding:    number,
                         visibility: BindGroupLayout.Visibility = BindGroupLayout.Visibility.BOTH ): BindGroupLayout.Entry[]
    {
        const entries: BindGroupLayout.Entry[] = [];
        for ( const name of names ) {
            entries.push( ...FrameTextures.entriesOf( name, binding + entries.length, visibility ) );
        }
        return entries;
    }


    /**
     * このレイアウトがフレームのグループか
     *
     * {@link entriesOf} で作ったエントリだけからなるレイアウトが真。
     */
    static isFrameLayout( layout: BindGroupLayout ): boolean
    {
        return layout.entries.length > 0 && layout.entries.every( entry => defined_names.has( entry ) );
    }

}


/** glTF の透過はコピーを粗さに応じたミップで読む (GL を直接呼ぶ描画の `RenderStage.beginSnapshotMipmaps` がコピーに当てる値と同じ)。水面はコピー自身のサンプラで読む */
const SNAPSHOT_MIP_SAMPLER = new SamplerState( { mip_filter: SamplerState.MipFilter.LINEAR } );


const FRAME_NAMES = Object.freeze( {
    u_aerial_perspective_lut: "atmo_aerial",
    u_transmittance_lut:      "atmo_transmittance",
    u_multi_scattering_lut:   "atmo_multi_scattering",
    u_sky_view_lut:           "atmo_sky_view",
    u_moon_sky_view_lut:      "atmo_moon_sky_view",
    u_shadowMapArray:         "shadow_map",
    u_punctual_cells:         "punctual_cells",
    u_punctual_list:          "punctual_list",
    MaprayPunctualLights:     "punctual_lights",
    u_env_cubemap:            "env_cubemap",
    u_scene_snapshot:         "scene_snapshot",
    u_scene_color_texture:    "scene_snapshot",
    u_depth_texture:          "scene_snapshot_depth",
    u_texture3D:              "noise_3d",
} as const );


interface Definition {

    /** テクスチャの種類。既定は `FLOAT_2D` */
    readonly texture?: BindGroupLayout.TextureKind;

    /** 対のサンプラの種類。`null` は対を持たない。既定は `FILTERING` */
    readonly sampler?: BindGroupLayout.SamplerKind | null;

    /** 対のサンプラに入れる状態。無ければテクスチャの `sampler_state` でサンプリングする */
    readonly sampler_state?: SamplerState;

    /** 丸ごとバインドするバッファの並び。持てばテクスチャではない */
    readonly buffer?: UniformBufferFormat;

}


const DEFINITIONS: Readonly<Record<FrameTextures.Name, Definition>> = Object.freeze( {
    u_aerial_perspective_lut: {},
    u_transmittance_lut:      {},
    u_multi_scattering_lut:   {},
    u_sky_view_lut:           {},
    u_moon_sky_view_lut:      {},
    // 影が無効なフレームはシェーダがサンプリングしないので、フォールバックの中身は問わない
    u_shadowMapArray:         { texture: BindGroupLayout.TextureKind.DEPTH_2D_ARRAY, sampler: BindGroupLayout.SamplerKind.COMPARISON },
    // フォールバックの黒はセルが 0 で、光源の無い格子になる
    u_punctual_cells:         { texture: BindGroupLayout.TextureKind.UINT_3D, sampler: null },
    u_punctual_list:          { texture: BindGroupLayout.TextureKind.UINT_2D, sampler: null },
    MaprayPunctualLights:     { buffer: PUNCTUAL_LIGHTS_FORMAT },
    u_env_cubemap:            {},
    u_scene_snapshot:         { sampler_state: SNAPSHOT_MIP_SAMPLER },
    u_scene_color_texture:    {},
    u_depth_texture:          { texture: BindGroupLayout.TextureKind.DEPTH_2D, sampler: BindGroupLayout.SamplerKind.NON_FILTERING },
    u_texture3D:              { texture: BindGroupLayout.TextureKind.FLOAT_3D },
} );


/** {@link FrameTextures.entriesOf} が作ったエントリと、そのバインドの名前 */
const defined_names = new WeakMap<BindGroupLayout.Entry, FrameTextures.Name>();


namespace FrameTextures {


/** バインドの名前から登録の名前 */
export const NAMES: Readonly<Record<Name, string>> = FRAME_NAMES;


/** フレームのバインドの名前 */
export type Name = keyof typeof FRAME_NAMES;


} // namespace FrameTextures


export default FrameTextures;
