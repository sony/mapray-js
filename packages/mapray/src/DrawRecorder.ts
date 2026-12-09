/**
 * エンコーダへ積む 1 描画の固定の手順
 *
 * 描画ごとの uniform ブロックの確保 → マテリアルの記録 → ステージごとのブロックの領域 → パイプライン →
 * uniform のグループ → テクスチャのグループ → 頂点、の順。描画ごとに変わる中身は {@link DrawSource} が持つ。
 *
 * @internal
 */

import type BindGroupSlots from "./BindGroupSlots";
import FrameTextures from "./FrameTextures";
import type Material from "./Material";
import type BindGroup from "./gpu/BindGroup";
import BindGroupLayout from "./gpu/BindGroupLayout";
import type ComputePassEncoder from "./gpu/ComputePassEncoder";
import type Device from "./gpu/Device";
import type DynamicBuffers from "./gpu/DynamicBuffers";
import type RenderPassEncoder from "./gpu/RenderPassEncoder";
import RenderPipeline from "./gpu/RenderPipeline";
import StageUniforms from "./StageUniforms";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";
import UniformGroupCache from "./gpu/UniformGroupCache";


/**
 * マテリアルに渡す描画の記録先。
 * 描画ごとにクロージャーを生成しないよう、描画方法ごとに同じオブジェクトを再利用する。
 *
 * @internal
 */
export interface RecordSource {

    /** 描画するものが持つバインドグループ。持たないものは描画ごとにデバイスのキャッシュから取得する */
    readonly bind_groups: BindGroupSlots | null;

    /** マテリアルへパラメータを送る。`false` を返したら描かない */
    record(): boolean | void;

}


/**
 * エンコーダへ積む 1 描画の中身
 *
 * @internal
 */
export interface DrawSource extends RecordSource {

    /** 頂点を出す */
    emit( encoder: RenderPassEncoder ): void;

}


/**
 * マテリアルを持たない 1 回の記録の中身 (点群のリプロジェクション・resolve、読み戻し)
 *
 * @internal
 */
export interface DirectRecordSource {

    /** 描画ごとの uniform ブロック。持たない記録は `null` で、グループ 0 からリソースのグループになる */
    readonly draw_format: UniformBufferFormat | null;

    /** {@link draw_format} へ書く値 */
    readonly draw_values: UniformBufferFormat.Values;

    /** バインドの名前からリソース。無い名前はレイアウトの fallback で埋まる */
    readonly resources: BindGroup.Resources;

}


/**
 * マテリアルを持たない 1 描画の中身
 *
 * @internal
 */
export interface DirectDrawSource extends DirectRecordSource {

    /** 頂点を出す */
    emit( encoder: RenderPassEncoder ): void;

}


/**
 * レイアウト 1 つ分の、マテリアルがバインドするエントリの名前と、{@link Material.endRecording} の表をルックアップするキー。
 * フレームのグループ ({@link FrameTextures.isFrameLayout}) は {@link FRAME_PLAN}
 */
type BindPlan = readonly { readonly name: string, readonly key: Material.RecordedKey }[];

/** マテリアルを問わず {@link FrameTextures.groupFor} から取得するレイアウトの計画 */
const FRAME_PLAN: BindPlan = Object.freeze( [] );

const bind_plans = new WeakMap<readonly BindGroupLayout[], readonly BindPlan[]>();

const NO_STAGE_VALUES: DrawRecorder.StageValuesSource = Object.freeze( { stage_uniforms: null } );


/** レイアウトの並びのグループごとの {@link BindPlan}。番号は並びだけで決まるので、並びごとに 1 度だけ作る */
function bindPlansOf( layouts: readonly BindGroupLayout[] ): readonly BindPlan[]
{
    let plans = bind_plans.get( layouts );
    if ( plans === undefined ) {
        const units = RenderPipeline.textureUnits( layouts );
        plans = layouts.map( layout => {
            if ( FrameTextures.isFrameLayout( layout ) ) return FRAME_PLAN;
            return layout.entries.filter( entry => entry.kind === BindGroupLayout.Kind.TEXTURE || BindGroupLayout.takesUniformBuffer( entry ) )
                                 .map( entry => ( { name: entry.name,
                                                    key: entry.kind === BindGroupLayout.Kind.TEXTURE ? units.require( entry.name ) : entry.name } ) );
        } );
        bind_plans.set( layouts, plans );
    }
    return plans;
}


/** パスで確保した、値の表とフォーマットごとのステージのブロックの領域 */
type StageBlockCache = Map<StageUniforms, Map<UniformBufferFormat, DynamicBuffers.Allocation>>;


/**
 * @internal
 */
class DrawRecorder {

    /**
     * @param device         - 描画するデバイス
     * @param frame_textures - フレームのグループを組む表
     * @param stage_values   - 記録の時点の、ステージごとの uniform ブロックの値の表を持つもの (`DrawPass`)。省くと表を持たない
     */
    constructor( device:         Device,
                 frame_textures: FrameTextures,
                 stage_values:   DrawRecorder.StageValuesSource = NO_STAGE_VALUES )
    {
        this._device         = device;
        this._frame_textures = frame_textures;
        this._stage_values   = stage_values;
        this._stage_blocks   = new Map();
        this._draw_targets   = new Map();
        this._draw_groups    = new UniformGroupCache( device );
        this._bind_values    = [];
        this._bind_resources = {};
        this._recorded       = DrawRecorder.createRecorded();
    }


    /**
     * パスを閉じたときに呼ぶ。描画パスは {@link DynamicBuffers.flush} で領域を回収した直後 (`DrawPass.close`)、
     * compute パスは `end` の後 (`DrawPass.runCompute`)。
     * パス固有の領域とそのバインドグループを破棄する。ページだけを参照するグループは再利用する。
     */
    reset(): void
    {
        this._stage_blocks.clear();
        this._draw_groups.clearPassGroups();
    }


    /**
     * 記録してエンコーダへ積む
     *
     * @param encoder     - 積む先
     * @param material    - マテリアル
     * @param option      - 未設定のフィールドを埋め終えたディスクリプタ
     * @param draw_format - 描画ごとの uniform ブロック。持たないディスクリプタは `null` (テクスチャのグループが 0 番)
     * @param source      - 描画の中身
     *
     * @return 積んだとき `true`。`source.record()` が `false` を返したら何も積まずに `false`
     */
    encode( encoder:     RenderPassEncoder,
            material:    Material,
            option:      RenderPipeline.Option,
            draw_format: UniformBufferFormat | null,
            source:      DrawSource ): boolean
    {
        const recorded = this._recorded;
        if ( !this.record( material, option.bind_group_layouts, draw_format, source, recorded ) ) return false;

        this.emit( encoder, option, recorded, source );
        return true;
    }


    /**
     * 記録だけ行い、グループと動的オフセットを `out` へ入れる
     *
     * `draw_format` を持つ記録では `layouts[0]` が uniform のグループ。
     *
     * @param material    - マテリアル
     * @param layouts     - ディスクリプタのバインドグループレイアウト
     * @param draw_format - 描画ごとの uniform ブロック。持たないディスクリプタは `null` (テクスチャのグループが 0 番)
     * @param source      - 記録の中身
     * @param out         - 記録の結果を入れる先
     *
     * @return 記録したとき `true`。`source.record()` が `false` を返したら `false` (`out` は不定)
     */
    record( material:    Material,
            layouts:     readonly BindGroupLayout[],
            draw_format: UniformBufferFormat | null,
            source:      RecordSource,
            out:         DrawRecorder.Recorded ): boolean
    {
        const allocation = draw_format !== null ? this._device.dynamic_buffers.alloc( draw_format.byte_size ) : null;

        material.beginRecording( this._drawTargets( material, draw_format, allocation ) );
        let resources: Map<Material.RecordedKey, Material.RecordedResource>;
        let drawable: boolean | void;
        try {
            drawable = source.record();
        }
        finally {
            resources = material.endRecording();
        }
        if ( drawable === false ) return false;

        const groups = out.groups;
        groups.length = layouts.length;
        let first = 0;
        out.allocation = null;
        if ( allocation !== null ) {
            this._setDrawGroup( out, layouts[0], allocation );
            first = 1;
        }
        const plans = bindPlansOf( layouts );
        for ( let g = first; g < layouts.length; ++g ) {
            const layout = layouts[g];
            const plan   = plans[g];
            groups[g] = ( plan === FRAME_PLAN ) ? this._frame_textures.groupFor( this._device, layout )
                                                : this._materialGroup( material, layout, plan, resources, source.bind_groups );
        }
        return true;
    }


    /**
     * マテリアルを持たない描画を記録してエンコーダへ積む
     *
     * @param encoder - 積む先
     * @param option  - 未設定のフィールドを埋め終えたディスクリプタ
     * @param source  - 描画の中身
     */
    encodeDirect( encoder: RenderPassEncoder,
                  option:  RenderPipeline.Option,
                  source:  DirectDrawSource ): void
    {
        const recorded = this._recorded;
        this.recordDirect( option.bind_group_layouts, source, recorded );

        this.emit( encoder, option, recorded, source );
    }


    /**
     * マテリアルを持たない記録だけを行い、グループと動的オフセットを `out` へ入れる
     *
     * @param layouts - ディスクリプタのバインドグループレイアウト
     * @param source  - 記録の中身
     * @param out     - 記録の結果を入れる先
     */
    recordDirect( layouts: readonly BindGroupLayout[],
                  source:  DirectRecordSource,
                  out:     DrawRecorder.Recorded ): void
    {
        const format = source.draw_format;
        const groups = out.groups;
        groups.length = layouts.length;
        let first = 0;
        out.allocation = null;
        if ( format !== null ) {
            const allocation = this._device.dynamic_buffers.alloc( format.byte_size );
            format.writeValues( allocation.f32, allocation.i32, source.draw_values );
            this._setDrawGroup( out, layouts[0], allocation );
            first = 1;
        }
        for ( let g = first; g < layouts.length; ++g ) {
            groups[g] = this._directGroup( layouts[g], source );
        }
    }


    /**
     * 記録した描画をエンコーダへ積む
     *
     * パイプラインを設定し、記録したグループをバインドして頂点を出す。パスを開く前に記録した描画もこれで積む。
     *
     * @param encoder  - 積む先
     * @param option   - 記録に使ったディスクリプタ
     * @param recorded - {@link record} か {@link recordDirect} の結果
     * @param source   - 頂点を出す描画の中身
     */
    emit( encoder:  RenderPassEncoder,
          option:   RenderPipeline.Option,
          recorded: DrawRecorder.Recorded,
          source:   DrawSource | DirectDrawSource ): void
    {
        encoder.setPipeline( this._device.getPipeline( option ) );
        DrawRecorder.bindRecorded( encoder, recorded );
        source.emit( encoder );
    }


    /**
     * マテリアルの記録先の領域
     *
     * マテリアルが書くのは描画ごとのブロックだけで、その領域を描画ごとに差し替える。
     *
     * @param material    - マテリアル
     * @param draw_format - 描画ごとの uniform ブロック。持たないなら `null`
     * @param allocation  - この描画の `draw_format` の領域。持たないなら `null`
     */
    private _drawTargets( material:    Material,
                          draw_format: UniformBufferFormat | null,
                          allocation:  DynamicBuffers.Allocation | null ): Map<UniformBufferFormat, DynamicBuffers.Allocation>
    {
        const targets = this._draw_targets;
        targets.clear();
        if ( draw_format === null || allocation === null ) return targets;
        targets.set( draw_format, allocation );
        // compute の描画ごとのブロックはマテリアルの描画ごとのブロックを先頭に含み、同じ領域へ重ねて書く
        const own_format = material.draw_uniforms;
        if ( own_format !== null && own_format !== draw_format ) targets.set( own_format, allocation );
        return targets;
    }


    /**
     * 描画ごとの領域を `out` へ入れ、それを動的オフセットで参照する uniform のグループを 0 番に置く
     *
     * レイアウトがステージごとのブロックを読むなら、そのブロックの領域を参照するグループで、持ち主は値の表。
     *
     * @param out        - 記録の結果を入れる先
     * @param layout     - グループ 0 のレイアウト
     * @param allocation - 描画ごとの uniform ブロックの領域
     */
    private _setDrawGroup( out:        DrawRecorder.Recorded,
                           layout:     BindGroupLayout,
                           allocation: DynamicBuffers.Allocation ): void
    {
        out.allocation = allocation;
        out.dynamic_offsets[0] = allocation.byte_offset;
        const entries = StageUniforms.entriesOf( layout );
        if ( entries.length === 0 ) {
            out.groups[0] = this._draw_groups.get( layout, allocation, null, null );
            return;
        }
        const values = this._stage_values.stage_uniforms;
        out.groups[0] = this._draw_groups.get( layout, allocation, this._stageBlocks( values, entries ), values );
    }


    /**
     * レイアウトが読むステージごとのブロックの領域
     *
     * 値の表とフォーマットの組ごとに、パスで最初に読む記録が領域を 1 つ確保して値をコピーする。パスを閉じると失効する。
     *
     * @param values  - 値の表。持たないパスは `null`
     * @param entries - {@link StageUniforms.entriesOf} のエントリ
     */
    private _stageBlocks( values:  StageUniforms | null,
                          entries: readonly StageUniforms.Entry[] ): ReadonlyMap<UniformBufferFormat, DynamicBuffers.Allocation>
    {
        let blocks = values !== null ? this._stage_blocks.get( values ) : undefined;
        if ( blocks === undefined ) {
            blocks = new Map();
            if ( values !== null ) this._stage_blocks.set( values, blocks );
        }
        for ( const entry of entries ) {
            const format = entry.format;
            if ( blocks.has( format ) ) continue;
            if ( values === null ) {
                throw new Error( `mapray: no uniform block was allocated for '${entry.name}'` );
            }
            const block = values.blockOf( entry );
            const allocation = this._device.dynamic_buffers.alloc( format.byte_size );
            // int ビューでコピーするのは、NaN のビット列を float 経由で通すと処理系が正規化しうるため
            allocation.i32.set( block.i32 );
            ++allocation.generation;
            blocks.set( format, allocation );
        }
        return blocks;
    }


    /**
     * マテリアルが記録したリソースで組む、レイアウト 1 つ分のグループ
     *
     * @param material - マテリアル
     * @param layout   - レイアウト
     * @param plan     - マテリアルとレイアウトの組の計画
     * @param recorded - {@link Material.endRecording} が返したリソース
     * @param slots    - 描画するものが持つ前回のグループ。持たないなら `null`
     */
    private _materialGroup( material: Material,
                            layout:   BindGroupLayout,
                            plan:     BindPlan,
                            recorded: Map<Material.RecordedKey, Material.RecordedResource>,
                            slots:    BindGroupSlots | null ): BindGroup
    {
        const values = this._bind_values;
        values.length = 0;
        for ( const item of plan ) {
            values.push( recorded.get( item.key ) ?? null );
        }

        // 前回と同じリソースの組なら、そのときのグループを使う
        const kept = slots?.find( material, layout, values ) ?? null;
        if ( kept !== null ) return kept;

        const resources = this._bind_resources;
        try {
            for ( let i = 0; i < plan.length; ++i ) {
                const value = values[i];
                if ( value !== null ) {
                    resources[plan[i].name] = value as BindGroup.Resource;
                }
            }
            // マテリアルがバインドしなかった宣言は既定で埋め、既定を持たない宣言はマテリアル名を添えて例外にする
            const device = this._device;
            device.fillBindGroupResources( layout, resources, material.constructor.name );
            const group = device.getBindGroup( layout, resources );
            slots?.keep( material, layout, values, group );
            return group;
        }
        finally {
            for ( const entry of layout.entries ) {
                resources[entry.name] = undefined;
            }
        }
    }


    /**
     * マテリアルを持たない記録のリソースで組む、レイアウト 1 つ分のグループ
     *
     * @param layout - レイアウト
     * @param source - 記録の中身
     */
    private _directGroup( layout: BindGroupLayout,
                          source: DirectRecordSource ): BindGroup
    {
        // フォールバックはコピーへ書く。呼び出し側は同じ辞書を記録のたびに使い回す
        const resources = this._bind_resources;
        try {
            for ( const entry of layout.entries ) {
                const resource = source.resources[entry.name];
                if ( resource !== undefined ) resources[entry.name] = resource;
            }
            const device = this._device;
            device.fillBindGroupResources( layout, resources, source.constructor.name );
            return device.getBindGroup( layout, resources );
        }
        finally {
            for ( const entry of layout.entries ) {
                resources[entry.name] = undefined;
            }
        }
    }


    /**
     * 描画命令の記録先を作る。中身は描画ごとに上書きするため、描画方法ごとに一つを再利用できる。
     */
    static createRecorded(): DrawRecorder.Recorded
    {
        return { allocation: null, groups: [], dynamic_offsets: [ 0 ] };
    }


    /**
     * 記録したグループをバインドする
     *
     * 描画ごとの uniform ブロックを持つ記録は、グループ 0 に動的オフセットを添える。
     *
     * @param encoder  - render か compute のパス
     * @param recorded - {@link record} の結果
     */
    static bindRecorded( encoder:  RenderPassEncoder | ComputePassEncoder,
                         recorded: DrawRecorder.Recorded ): void
    {
        const groups = recorded.groups;
        encoder.setBindGroup( 0, groups[0], recorded.allocation !== null ? recorded.dynamic_offsets : undefined );
        for ( let g = 1; g < groups.length; ++g ) {
            encoder.setBindGroup( g, groups[g] );
        }
    }


    private readonly _device: Device;

    private readonly _frame_textures: FrameTextures;

    private readonly _stage_values: DrawRecorder.StageValuesSource;

    private readonly _stage_blocks: StageBlockCache;

    /** {@link _drawTargets} が返す表。描画ごとに使い回す */
    private readonly _draw_targets: Map<UniformBufferFormat, DynamicBuffers.Allocation>;

    private readonly _draw_groups: UniformGroupCache;

    /** {@link _materialGroup} がバインドグループのリソースを組み立てるための一時領域。 */
    private readonly _bind_values: BindGroupSlots.Resource[];

    /** Scratch resource map reused across bind group builds. */
    private readonly _bind_resources: BindGroup.Resources;

    /** {@link encode} が使い回す記録の結果 */
    private readonly _recorded: DrawRecorder.Recorded;

}


namespace DrawRecorder {

/**
 * 記録の時点の、ステージごとの uniform ブロックの値の表を持つもの
 *
 * @internal
 */
export interface StageValuesSource {

    /** 値の表。持たないなら `null` */
    readonly stage_uniforms: StageUniforms | null;

}

/**
 * 記録の結果
 *
 * 呼び出し側が持ち回す。
 *
 * @internal
 */
export interface Recorded {

    /** 描画ごとの uniform ブロックの領域 */
    allocation: DynamicBuffers.Allocation | null;

    /** インデックスがグループ番号 */
    readonly groups: BindGroup[];

    /** グループ 0 の動的オフセット。長さ 1 の配列を使い回す */
    readonly dynamic_offsets: number[];

}

} // namespace DrawRecorder


export default DrawRecorder;
