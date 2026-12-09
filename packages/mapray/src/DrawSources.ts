/**
 * 機能ごとの 1 描画の中身
 *
 * {@link DrawRecorder} の手順に、地表・エンティティ・シーングラフ・点群の描画が渡す中身。
 *
 * @internal
 */

import BindGroupSlots from "./BindGroupSlots";
import type { DrawSource } from "./DrawRecorder";
import type EntityMaterial from "./EntityMaterial";
import type FlakeMaterial from "./FlakeMaterial";
import type FlakeMesh from "./FlakeMesh";
import type Mesh from "./Mesh";
import type { Renderable } from "./MeshNode";
import type ModelMaterial from "./ModelMaterial";
import type Primitive from "./Primitive";
import type RenderFlake from "./RenderFlake";
import type RenderStage from "./RenderStage";
import type GpuBuffer from "./gpu/GpuBuffer";
import type RenderPassEncoder from "./gpu/RenderPassEncoder";
import type RenderPipeline from "./gpu/RenderPipeline";


/**
 * 地表断片の 1 描画
 *
 * @internal
 */
export class FlakeDrawSource implements DrawSource {
    stage!:    RenderStage;
    material!: FlakeMaterial;
    rflake!:   RenderFlake;
    mesh!:     FlakeMesh;
    index    = 0;
    no_edge  = false;

    get bind_groups(): BindGroupSlots { return this.mesh.bind_groups; }

    record(): boolean { return this.material.setFlakeParameter( this.stage, this.rflake, this.mesh, this.index ); }

    emit( encoder: RenderPassEncoder ): void { this.mesh.encode( encoder, this.material.isWireframe(), this.no_edge ); }
}


/**
 * エンティティのプリミティブの 1 描画
 *
 * @internal
 */
export class PrimitiveDrawSource implements DrawSource {
    stage!:     RenderStage;
    primitive!: Primitive;
    /** `selectDrawMaterial` が選んだマテリアル */
    material!:  EntityMaterial;
    option!:    RenderPipeline.Option;

    readonly bind_groups = null;

    record(): void { this.material.setParameters( this.stage, this.primitive ); }

    emit( encoder: RenderPassEncoder ): void { this.primitive.mesh.encode( encoder, this.option ); }
}


/**
 * シーングラフの Renderable の 1 描画
 *
 * @internal
 */
export class RenderableDrawSource implements DrawSource {
    stage!:      RenderStage;
    material!:   ModelMaterial;
    renderable!: Renderable;
    option!:     RenderPipeline.Option;
    /** インスタンス描画のときのレコード。そうでなければ `undefined` */
    instances:   Mesh.Instances | undefined = undefined;

    readonly bind_groups = null;

    /**
     * インスタンス描画にする
     *
     * @param buffer      - インスタンスのレコードのバッファ
     * @param byte_offset - 最初に描くレコードの位置 (バイト)
     * @param count       - 描くインスタンス数
     */
    useInstances( buffer: GpuBuffer, byte_offset: number, count: number ): void
    {
        // 描画ごとに作らず、入れ物を使い回す
        const records = ( this._instance_records ??= { buffer, byte_offset, count } );
        records.buffer      = buffer;
        records.byte_offset = byte_offset;
        records.count       = count;
        this.instances = records;
    }

    record(): void { this.material.bindDraw( this.stage, this.renderable ); }

    emit( encoder: RenderPassEncoder ): void { this.renderable.mesh.encode( encoder, this.option, this.instances ); }

    private _instance_records: Mesh.Instances | null = null;
}


/**
 * マテリアルとメッシュだけで決まる 1 描画 (`DrawPass.encodeMesh`)
 *
 * @internal
 */
export class MeshDrawSource implements DrawSource {
    mesh!:   Mesh;
    option!: RenderPipeline.Option;
    send!:   () => boolean | void;

    get bind_groups(): BindGroupSlots { return this.mesh.bind_groups; }

    record(): boolean | void { return this.send(); }

    emit( encoder: RenderPassEncoder ): void { this.mesh.encode( encoder, this.option ); }
}


/**
 * 点群の点のまとまりの 1 描画
 *
 * @internal
 */
export class PointsDrawSource implements DrawSource {
    buffer!:      GpuBuffer;
    first_point = 0;
    point_count = 0;
    send!:        () => void;

    // 箱が変わってもマテリアルとテクスチャは同じなので、直前の描画のグループを使い回せる
    readonly bind_groups = new BindGroupSlots();

    record(): void { this.send(); }

    emit( encoder: RenderPassEncoder ): void
    {
        encoder.setVertexBuffer( 0, this.buffer );
        encoder.drawPoints( this.point_count, this.first_point );
    }
}
