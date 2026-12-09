import GeoMath, { type Matrix } from "./GeoMath";
import InstanceBuffer from "./InstanceBuffer";
import ModelMaterial from "./ModelMaterial";
import type Scene from "./Scene";
import type { Renderable } from "./MeshNode";
import { MaprayError, LogCode } from "./MaprayError";


/**
 * 独立した MeshNode の Renderable のうち、variant・マテリアル・メッシュ・フック・頂点のワインディング順序と、位置のセルが同じものを 1 回のインスタンス描画にまとめる
 *
 * セルは GOCS を一辺 {@link MERGE_CELL_SIZE} (2048 m) の立方体に区切ったもので、Renderable の world 行列の位置 t が入るセルの番号
 * c = floor( t / L ) で決める。グループの座標系 T0 はセルの中心 p = ( c + 0.5 )·L への平行移動 (鏡像のグループは x を反転した平行移動) とする。
 * p はノード自身の位置だけで決まるので、カメラ・カリング・LodNode のレベルの選択・ノードを作った順で描く集合が変わっても T0 とレコードの値は変わらない。
 * |t − p| ≤ √3 · 1024 ≈ 1774 m で、[1024, 2048) m の float の刻みは 2^-13 m ≈ 0.12 mm なので、レコードの平行移動を丸める誤差は 0.06 mm 以下
 * (カメラから 3 m で 1 画素 ≈ 3.5 mm の 1/50 未満)。2048 m は 2 の冪で、c と p は double で厳密。
 * 代わりに、何 km にも広がった同じ組はセルごとに別のグループになる。
 * 描画順で 1 個だけになった Renderable も、同じグループに入れてよいものが現在の収集全体 (カリングで描かないものも含む) に 2 個以上あれば
 * インスタンス描画にする。1 つずつ描くときとインスタンス描画とでは丸めが異なるため、どちらで描くかをカリングで変えない。
 * カメラに依存して変わるのは、LodNode のレベルの切り替えでその数が 2 と 1 をまたぐときだけ (残った 1 個の描画経路が変わり、三角形の境界ピクセルの丸めが変わる)。
 * 鏡像のグループを純粋な平行移動にすると det T0 > 0 になり、ModelMaterial が T0 から決める u_winding_sign (従法線の向き) が 1 つずつ描くときと逆になる。
 * 要素 i のインスタンス行列は T0⁻¹ · Wi (double で求めて float に丸める)。
 * インスタンシング variant は位置と方向を T0 · (T0⁻¹ · Wi) = Wi で変換するので、1 つずつ描くときと同じ変換になる (非一様スケールも含む)。
 * インスタンス行列は Scene が持つ 1 つの {@link InstanceBuffer} のマスタ VBO へパスごとに書き直し、そのパスの最初の描画で 1 回転送する。
 *
 * まとめるのはメインカラーパスの不透明リストとシャドウ深度パスだけ。ピック (RID) は 1 回の描画で 1 つの rid しか書けないので、まとめない。
 * スキン・モーフ・インスタンス描画・頂点フック・LOD の入力を読むフック (頂点はノード空間で変位し、LOD の入力はノードごとに異なる)・
 * LodNode のクロスフェード中の旧レベル・半透明・透過・面の向きを位置の偏微分で求める variant・world 行列に非有限値を持つものはまとめない。
 *
 * @internal
 */
class RenderableMerger {

    private readonly _scene: Scene;

    // まとめたグループのインスタンス行列 (マスタ VBO だけを使う)
    private readonly _buffer: InstanceBuffer;

    // 書き込むインスタンス行列 (列優先 16 要素ずつ) と、このパスで書いたインスタンスの数
    private _transforms: Float32Array;
    private _count: number = 0;

    // メインカラーパスの variant → 同じ構成のインスタンシング variant (生成できなかったものは null)
    private readonly _instanced = new WeakMap<ModelMaterial, ModelMaterial | null>();

    // 群の Renderable (パスごとに先頭から使い回す) と、このパスで使った数、ノードなどを指したままのものの数
    private readonly _groups: Renderable[] = [];
    private _num_groups: number = 0;
    private _num_holding: number = 0;

    // まとめた結果の描画の並び
    private readonly _out: Renderable[] = [];

    // 影のパスで受け取った、まとめない Renderable と、まとめうる Renderable とそのカスケードでの群の番号
    private readonly _singles: Renderable[] = [];
    private readonly _keyed: Renderable[] = [];
    private readonly _keyed_groups: number[] = [];
    // カスケードでの群ごとの要素数と、収集の群 (Renderable.merge_group) → カスケードでの群 (_cascade_stamp が今のカスケードのものだけ有効)
    private readonly _cascade_counts: number[] = [];
    private _cascade_of: Int32Array = new Int32Array( 0 );
    private _cascade_stamp: Int32Array = new Int32Array( 0 );
    private _cascade_serial: number = 0;
    private readonly _sorted: Renderable[] = [];

    // 収集の群 (今の収集の Renderable 全部で、同じ群に入れてよいものの組) の先頭と要素数、鍵 ({@link keyOf}) の開番地法の表 (群の番号 + 1)。
    // collect_serial の収集のもの
    private readonly _collect_heads: Renderable[] = [];
    private readonly _collect_counts: number[] = [];
    private _slots: Int32Array = new Int32Array( 0 );
    private _collect_serial: number = -1;

    // 直前の mergeRuns でまとめた群の数と、群に入れた Renderable の数
    private _merged_draws: number = 0;
    private _merged_renderables: number = 0;


    /**
     * @param scene  インスタンシング variant を intern し、GL 環境を持つ Scene
     */
    constructor( scene: Scene )
    {
        this._scene = scene;
        this._buffer = new InstanceBuffer( INITIAL_CAPACITY );
        this._transforms = new Float32Array( 16 * INITIAL_CAPACITY );
    }


    /**
     * 直前の {@link mergeRuns} でまとめた群の数 (インスタンス描画の数)
     * @internal
     */
    get merged_draws(): number { return this._merged_draws; }


    /**
     * 直前の {@link mergeRuns} で群に入れた Renderable の数
     * @internal
     */
    get merged_renderables(): number { return this._merged_renderables; }


    /**
     * 整列済みの不透明のリストで続けて並ぶ、同じ群に入れてよい Renderable をまとめた描画の並びを返す
     *
     * 並び順は変えない (群は先頭の要素の位置に入る)。返す配列は次の呼び出しまで有効。
     */
    mergeRuns( renderables: readonly Renderable[] ): readonly Renderable[]
    {
        this.prepare();
        const out = this._out;
        out.length = 0;
        this._count = 0;
        this._num_groups = 0;
        const n = renderables.length;
        for ( let i = 0; i < n; ) {
            const first = renderables[i];
            let end = i + 1;
            const group = first.merge_group;
            if ( group >= 0 ) {
                while ( end < n && renderables[end].merge_group === group ) ++end;
            }
            this._emit( renderables, i, end, out );
            i = end;
        }
        this._upload();
        this._releaseUnused();
        this._merged_draws = this._num_groups;
        this._merged_renderables = this._count;
        return out;
    }


    /**
     * 影のパスで 1 つのカスケードに描く Renderable を受け取り始める
     */
    beginShadow(): void
    {
        this.prepare();
        this._singles.length = 0;
        this._keyed.length = 0;
        this._keyed_groups.length = 0;
        this._cascade_counts.length = 0;
        ++this._cascade_serial;
    }


    /**
     * 影のパスで描く Renderable を受け取る
     *
     * 深度だけを描くので、描く順は結果を変えない。並びで離れていても同じ群に入れてよいものはまとめる。
     */
    addShadow( renderable: Renderable ): void
    {
        const collected = renderable.merge_group;
        if ( collected < 0 ) {
            this._singles.push( renderable );
            return;
        }
        let group: number;
        if ( this._cascade_stamp[collected] === this._cascade_serial ) {
            group = this._cascade_of[collected];
        }
        else {
            group = this._cascade_counts.length;
            this._cascade_counts.push( 0 );
            this._cascade_of[collected] = group;
            this._cascade_stamp[collected] = this._cascade_serial;
        }
        ++this._cascade_counts[group];
        this._keyed.push( renderable );
        this._keyed_groups.push( group );
    }


    /**
     * {@link addShadow} で受け取った Renderable の描画の並び (まとめないもの、まとめた群の順。返す配列は次の呼び出しまで有効)
     *
     * 群のインスタンシング variant はここで作る。作るときに program を結ぶので、並びを受け取ってから描き始めること。
     */
    endShadow(): readonly Renderable[]
    {
        const counts = this._cascade_counts;
        const num_groups = counts.length;
        // 群の範囲の先頭を counts に置き換えて、群ごとに受け取った順に並べる
        let start = 0;
        for ( let g = 0; g < num_groups; ++g ) {
            const c = counts[g];
            counts[g] = start;
            start += c;
        }
        const keyed = this._keyed;
        const sorted = this._sorted;
        sorted.length = keyed.length;
        for ( let i = 0; i < keyed.length; ++i ) {
            sorted[counts[this._keyed_groups[i]]++] = keyed[i];
        }

        const out = this._out;
        out.length = 0;
        for ( const renderable of this._singles ) out.push( renderable );
        this._count = 0;
        this._num_groups = 0;
        let begin = 0;
        for ( let g = 0; g < num_groups; ++g ) {
            this._emit( sorted, begin, counts[g], out );
            begin = counts[g];
        }
        this._upload();
        this._releaseUnused();
        this._singles.length = 0;
        keyed.length = 0;
        sorted.length = 0;
        return out;
    }


    /**
     * GL リソースを破棄する
     */
    dispose(): void
    {
        this._buffer.dispose();
    }


    /**
     * 今の収集の Renderable 全部に、位置のセル (cell_x, cell_y, cell_z) と、同じ群に入れてよいものの組の番号 (merge_group。まとめないものは -1) を書く
     *
     * 組ごとの要素数も数える。カリングで描かないものも数えるので、組と数はカリングに依らない。収集ごとに 1 回だけ行い、同じ収集では何もしない。
     * @internal
     */
    prepare(): void
    {
        const scene = this._scene;
        if ( this._collect_serial === scene.collect_serial ) return;
        this._collect_serial = scene.collect_serial;
        const renderables = scene.node_renderables;
        const heads = this._collect_heads;
        const counts = this._collect_counts;
        heads.length = 0;
        counts.length = 0;
        let size = this._slots.length;
        if ( size < 2 * renderables.length ) {
            size = 16;
            while ( size < 2 * renderables.length ) size *= 2;
            this._slots = new Int32Array( size );
        }
        else {
            this._slots.fill( 0 );
        }
        const slots = this._slots;
        const mask = size - 1;
        for ( const renderable of renderables ) {
            const w = renderable.world_matrix;
            renderable.cell_x = mergeCell( w, 0 );
            renderable.cell_y = mergeCell( w, 1 );
            renderable.cell_z = mergeCell( w, 2 );
            if ( !mergeable( renderable ) ) {
                renderable.merge_group = -1;
                continue;
            }
            let slot = keyOf( renderable ) & mask;
            for ( ;; ) {
                const entry = slots[slot];
                if ( entry === 0 ) {
                    slots[slot] = heads.length + 1;
                    renderable.merge_group = heads.length;
                    heads.push( renderable );
                    counts.push( 1 );
                    break;
                }
                if ( sameGroup( heads[entry - 1], renderable ) ) {
                    renderable.merge_group = entry - 1;
                    ++counts[entry - 1];
                    break;
                }
                slot = ( slot + 1 ) & mask;
            }
        }
        if ( this._cascade_of.length < heads.length ) {
            this._cascade_of = new Int32Array( 2 * heads.length );
            this._cascade_stamp = new Int32Array( 2 * heads.length );
        }
        // 前の収集の先頭を持ち続けない
        heads.length = 0;
    }


    /** items[begin, end) (同じ群に入れてよい並び) を、2 つ以上か、1 つでも今の収集に同じ群に入れてよいものが 2 つ以上あれば 1 回のインスタンス描画として、それ以外は 1 つずつ out へ足す */
    private _emit( items: readonly Renderable[], begin: number, end: number, out: Renderable[] ): void
    {
        const first = items[begin];
        const n_run = end - begin;
        const collected = first.merge_group;
        const variant = ( collected >= 0 && ( n_run >= 2 || this._collect_counts[collected] >= 2 ) ) ? this._instancedVariant( first.model_material ) : null;
        if ( variant === null ) {
            for ( let i = begin; i < end; ++i ) out.push( items[i] );
            return;
        }

        const offset = this._count;
        const n = end - begin;
        this._reserve( offset + n );
        const w0 = first.world_matrix;
        const px = ( mergeCell( w0, 0 ) + 0.5 ) * MERGE_CELL_SIZE;
        const py = ( mergeCell( w0, 1 ) + 0.5 ) * MERGE_CELL_SIZE;
        const pz = ( mergeCell( w0, 2 ) + 0.5 ) * MERGE_CELL_SIZE;
        // 鏡像の群は T0 も鏡像にして、u_winding_sign (det T0 の符号) を 1 つずつ描くときと揃える
        const sx = first.mirrored ? -1 : 1;
        const dst = this._transforms;
        for ( let i = 0; i < n; ++i ) {
            const w = items[begin + i].world_matrix;
            const o = 16 * ( offset + i );
            dst[o     ] = sx * w[ 0]; dst[o +  1] = w[ 1]; dst[o +  2] = w[ 2]; dst[o +  3] = 0;
            dst[o +  4] = sx * w[ 4]; dst[o +  5] = w[ 5]; dst[o +  6] = w[ 6]; dst[o +  7] = 0;
            dst[o +  8] = sx * w[ 8]; dst[o +  9] = w[ 9]; dst[o + 10] = w[10]; dst[o + 11] = 0;
            dst[o + 12] = sx * ( w[12] - px ); dst[o + 13] = w[13] - py; dst[o + 14] = w[14] - pz; dst[o + 15] = 1;
        }
        this._count = offset + n;

        let group = this._groups[this._num_groups];
        if ( group === undefined ) {
            group = createGroup( first, this._buffer );
            this._groups.push( group );
        }
        ++this._num_groups;
        const frame = group.world_matrix;
        GeoMath.setIdentity( frame );
        frame[0] = sx;
        frame[12] = px; frame[13] = py; frame[14] = pz;
        group.mesh = first.mesh;
        group.material = first.material;
        group.mirrored = first.mirrored;
        group.node = first.node;
        group.model_material = variant;
        group.rid_material = first.rid_material;
        group.hook = first.hook;
        group.light_receive_mask = first.light_receive_mask;
        group.sort_z = first.sort_z;
        group.draw_group = first.draw_group;
        group.view_mask = first.view_mask;
        group.cast_shadows = first.cast_shadows;
        group.instance_count = n;
        group.instance_shadow_count = n;
        group.instance_first = offset;
        out.push( group );
    }


    /** このパスで使わなかった群の Renderable が、前のパスのノード・メッシュ・マテリアルを指したまま残らないようにする */
    private _releaseUnused(): void
    {
        const groups = this._groups;
        for ( let i = this._num_groups; i < this._num_holding; ++i ) {
            releaseGroup( groups[i] );
        }
        this._num_holding = this._num_groups;
    }


    /** 書き込み先を count 個以上のインスタンス分にする (1.5 倍ずつ増やし、書いた分は保つ) */
    private _reserve( count: number ): void
    {
        const capacity = this._transforms.length / 16;
        if ( count <= capacity ) return;
        const grown = new Float32Array( 16 * Math.max( count, Math.ceil( capacity * 1.5 ) ) );
        grown.set( this._transforms.subarray( 0, 16 * this._count ) );
        this._transforms = grown;
    }


    /** このパスで書いたインスタンス行列をバッファへ写し、パスの最初の描画でマスタ VBO へ流させる */
    private _upload(): void
    {
        const count = this._count;
        if ( count === 0 ) return;
        const buffer = this._buffer;
        if ( buffer.capacity < count ) {
            buffer.setCapacity( this._transforms.length / 16 );
        }
        buffer.setTransforms( 0, this._transforms.subarray( 0, 16 * count ) );
        buffer.beginFrame( this._scene.glenv );
    }


    /**
     * メインカラーパスの variant と同じ構成のインスタンシング variant (生成できなければログに出力して null。結果は元の variant ごとにキャッシュする)
     *
     * 位置の偏微分で面の向きを求める variant ({@link derivesFrameFromPosition}) は null (まとめない)。
     */
    private _instancedVariant( base: ModelMaterial ): ModelMaterial | null
    {
        let variant = this._instanced.get( base );
        if ( variant === undefined && derivesFrameFromPosition( base.options ) ) {
            variant = null;
            this._instanced.set( base, variant );
        }
        if ( variant === undefined ) {
            try {
                variant = ModelMaterial.internVariant( this._scene, { ...base.options, has_instancing: true, instance_layout: this._buffer.layout } );
            }
            catch ( error ) {
                // まとめる群は複数のノードから成るので、対象を 1 つに決められない
                this._scene.log( new MaprayError( LogCode.SHADER_ERROR,
                    "mesh nodes sharing a mesh and a material are drawn one by one: "
                    + MaprayError.messageOf( error ), { feature: "instanced merging" } ) );
                variant = null;
            }
            this._instanced.set( base, variant );
        }
        return variant;
    }

}


/** 群のインスタンス行列の書き込み先の最初の大きさ (インスタンス数) */
const INITIAL_CAPACITY = 256;



/**
 * まとめる群を分けるセルの一辺 (m)
 *
 * 群の座標系の原点 (セルの中心) からのずれの上限を決める。2 の冪なので、セルの番号と中心の座標は double で厳密に求まる。
 * @internal
 */
export const MERGE_CELL_SIZE = 2048;


/**
 * world 行列 m の位置が入るセルの番号 (軸 axis。0 = x, 1 = y, 2 = z)
 * @internal
 */
export function mergeCell( m: Matrix, axis: number ): number
{
    return Math.floor( m[12 + axis] / MERGE_CELL_SIZE );
}


/** まとめてよい Renderable か */
function mergeable( renderable: Renderable ): boolean
{
    const hook = renderable.hook;
    return renderable.instance_buffer === undefined && renderable.skin === undefined && renderable.morph === undefined
        && !renderable.blend && !renderable.transmission && ( renderable.lod_fade ?? 0 ) === 0
        && ( hook === undefined || ( !hook.has_vertex && !hook.reads_lod ) )
        && finiteAffine( renderable.world_matrix );
}


/** affine 行列の上 3 行がどれも有限か (有限でない位置はセルが決まらない) */
function finiteAffine( m: Matrix ): boolean
{
    for ( let r = 0; r < 3; ++r ) {
        if ( !Number.isFinite( m[r] ) || !Number.isFinite( m[4 + r] ) || !Number.isFinite( m[8 + r] ) || !Number.isFinite( m[12 + r] ) ) return false;
    }
    return true;
}


/**
 * 面の法線・接線を v_local_gocs (model.vert) の画素の間の微分で求める variant か
 *
 * インスタンス描画では v_local_gocs が群の座標系の原点 (セルの中心) からのずれ (最大 1774 m) を含むので、float の微分の精度が落ちる。
 * 1 つずつ描くときはノードの原点からの相対で小さい。
 */
function derivesFrameFromPosition( options: Readonly<ModelMaterial.Option> ): boolean
{
    return options.flat_normal === true
        || ( options.has_tangent !== true && ( options.has_normal_map === true || options.has_clearcoat_normal_map === true || options.has_anisotropy === true ) );
}


/**
 * グループを引くハッシュキー (メッシュとマテリアルの生成シリアル番号・ワインディング順序・セル座標を混合した 32 bit 値。衝突時は {@link sameGroup} で判別する)
 */
function keyOf( renderable: Renderable ): number
{
    let h = Math.imul( renderable.mesh.creation_serial | 0, 0x9e3779b1 ) ^ ( renderable.material.creation_serial | 0 );
    h = Math.imul( h ^ renderable.cell_x, 0x85ebca6b );
    h = Math.imul( h ^ renderable.cell_y, 0xc2b2ae35 );
    h = Math.imul( h ^ renderable.cell_z, 0x27d4eb2f );
    return ( h ^ ( renderable.mirrored ? 1 : 0 ) ) >>> 0;
}


/** 2 つの Renderable を同じ群に入れてよいか (どちらもセルを書いたあと) */
function sameGroup( a: Renderable, b: Renderable ): boolean
{
    return a.model_material === b.model_material && a.material === b.material && a.mesh === b.mesh
        && a.hook === b.hook && a.mirrored === b.mirrored && a.cast_shadows === b.cast_shadows
        && a.light_receive_mask === b.light_receive_mask
        && a.cell_x === b.cell_x && a.cell_y === b.cell_y && a.cell_z === b.cell_z;
}


/** 使わない群の Renderable の参照を外す (型の上では必須のフィールドだが、次に使うときに {@link RenderableMerger._emit} が書く) */
function releaseGroup( group: Renderable ): void
{
    const none = null as unknown;
    group.mesh = none as Renderable["mesh"];
    group.material = none as Renderable["material"];
    group.node = none as Renderable["node"];
    group.model_material = none as Renderable["model_material"];
    group.rid_material = none as Renderable["rid_material"];
    group.hook = undefined;
}


/** 群の Renderable を作る (描画ごとに変わる値は {@link RenderableMerger._emit} が書く) */
function createGroup( first: Renderable, buffer: InstanceBuffer ): Renderable
{
    return {
        mesh: first.mesh,
        material: first.material,
        world_matrix: GeoMath.createMatrix(),
        mirrored: first.mirrored,
        bounds_margin: 0,
        blend: false,
        transmission: false,
        node: first.node,
        light_receive_mask: first.light_receive_mask,
        model_material: first.model_material,
        rid_material: first.rid_material,
        sort_z: 0,
        draw_group: 0,
        cell_x: 0,
        cell_y: 0,
        cell_z: 0,
        merge_group: -1,
        view_sphere: GeoMath.createVector4(),
        screen_error: NaN,
        view_mask: 0,
        instance_buffer: buffer,
        instance_count: 0,
        instance_shadow_count: 0,
        instance_fade_count: 0,
        instance_first: 0,
    };
}


export default RenderableMerger;
