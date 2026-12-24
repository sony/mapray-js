import BindGroupSlots from "./BindGroupSlots";
import GLEnv from "./GLEnv";
import MeshBuffer from "./MeshBuffer";
import type GpuBuffer from "./gpu/GpuBuffer";
import RenderPassEncoder from "./gpu/RenderPassEncoder";
import RenderPipeline from "./gpu/RenderPipeline";
import VertexLayout from "./gpu/VertexLayout";
import type ModelMesh from "./ModelMesh";
import GeoMath, { type Vector3 } from "./GeoMath";
import MorphTargetTexture, { MAX_MORPH_TARGETS, type MorphTargetData } from "./MorphTargetTexture";
import { componentArrayType } from "./MeshComponentType";


// Mesh.creation_serial の次の値
let next_mesh_serial = 0;


/**
 * GPU メッシュリソース
 *
 * 公開 API では {@link ModelMesh} インターフェースとして扱われる。
 *
 * @internal
 */
class Mesh implements ModelMesh {

    /**
     * メッシュの通し番号 (インスタンスごとに一意で、生成順に単調増加する)
     * @internal
     */
    readonly creation_serial: number = next_mesh_serial++;

    /**
     * `data` が {@link MeshData} のときは内部で生成したバッファを `this` が所有し、
     * {@link dispose} で解放する。{@link Mesh.Initializer} に渡したバッファは複数の
     * メッシュで共有されうるため、呼び出し側が所有する
     * ({@link Mesh.Initializer.transferBuffers} を呼んだ場合を除く)。
     *
     * @param glenv - WebGL 環境
     * @param data  - メッシュデータ
     * @param compute_bounding_sphere - `data` が {@link MeshData} で {@link MeshData.compute_bounding_sphere} が省略された場合の既定値
     *
     * @internal
     */
    constructor( glenv: GLEnv,
                 data:  Mesh.Initializer | MeshData,
                 compute_bounding_sphere = false )
    {
        this._glenv = glenv;

        let init: Mesh.Initializer;

        if ( data instanceof Mesh.Initializer ) {
            init = data;
            this._owned_buffers = init.buffers_transferred ? uniqueBuffers( init ) : [];
        }
        else {
            // エラー時に GPU バッファを残さないために、バッファを作る前に検査する
            const morph_targets = checkMorphTargets( data );
            if ( morph_targets !== null && !MorphTargetTexture.fits( glenv, morph_targets.num_vertices, morph_targets.targets ) ) {
                throw new Error( "MeshData.morph_targets do not fit in a texture of this GPU: "
                                 + morph_targets.num_vertices + " vertices x " + morph_targets.targets.length + " targets" );
            }
            const json_init = new JsonInit( glenv, data, data.compute_bounding_sphere ?? compute_bounding_sphere );
            init = json_init.initializer;
            this._owned_buffers = json_init.buffers;
            if ( morph_targets !== null ) {
                this._morph = new MorphTargetTexture( glenv, init.num_vertices, morph_targets.targets, morph_targets.names );
                this._owns_morph = true;
            }
        }

        const {
            num_vertices,
            attrib_data,
        } = this._initByInitializer( init );
        const { draw_mode, index_data, buffer } = toEncodableTopology( glenv, init );
        if ( buffer !== null ) {
            this._owned_buffers.push( buffer );
        }

        this._draw_mode    = draw_mode;
        this._num_vertices = num_vertices;
        this._attrib_data  = attrib_data;
        this._index_data   = index_data;
        this._triangle_count = triangleCount( draw_mode, index_data !== null ? index_data.num_indices : num_vertices );

        this.bounding_sphere = positionSphere( init );
    }


    /**
     * Initializer による初期化
     *
     * @param init - 初期化データ
     */
    private _initByInitializer( init: Mesh.Initializer )
    {
        const num_vertices = init.num_vertices;

        const attrib_data: AttribData = {};

        const src_attrib_data = init.attribute_data;  // Mesh.Initializer#addAttribute() を参照
        for ( const sad of src_attrib_data ) {
            attrib_data[sad.id] = {
                mesh_buffer:    sad.buffer,
                num_components: sad.num_components,
                component_type: sad.component_type,
                normalized:     sad.normalized,
                byte_stride:    sad.byte_stride,
                byte_offset:    sad.byte_offset
            };
        }

        return {
            num_vertices,
            attrib_data,
        };
    }


    /**
     * リソースを破棄
     */
    dispose(): void
    {
        this._disposed = true;
        for ( const buffer of this._owned_buffers ) {
            buffer.dispose();
        }
        this._owned_buffers = [];

        if ( this._owns_morph ) {
            this._morph?.dispose();
        }
        this._morph = null;

        // @ts-ignore
        this._attrib_data = {};
        // @ts-ignore
        this._index_data = null;
        // キャッシュを無効にし、破棄済みの頂点バッファを参照するディスクリプタを再利用しない。
        this._encode_plans = new WeakMap<RenderPipeline.Option, EncodePlan>();
    }


    /**
     * 三角形 (TRIANGLES・TRIANGLE_STRIP・TRIANGLE_FAN) を描くか
     * @internal
     */
    get draws_triangles(): boolean
    {
        const mode = this._draw_mode;
        return mode === Mesh.DrawMode.TRIANGLES || mode === Mesh.DrawMode.TRIANGLE_STRIP;
    }


    /**
     * 指定した頂点属性を持つか
     *
     * ディスクリプタのバリアントを選ぶために使う。B3D のように条件付きの属性があるメッシュは、
     * 持っていない属性を宣言すると {@link resolveOption} が止まる。
     *
     * @param name - 属性名
     */
    hasAttribute( name: string ): boolean
    {
        return this._attrib_data[name] !== undefined;
    }


    /**
     * ディスクリプタの宣言をこのメッシュの実値で解く
     *
     * 解いた結果はディスクリプタごとに覚える。合わない宣言は名前を挙げて例外にする。
     *
     * @param option - パイプラインのディスクリプタ
     *
     * @return 頂点バッファと描画モードを埋めたディスクリプタ
     *
     * @throws Error
     * 宣言がこのメッシュの実値と合わないとき。点スプライトを宣言したディスクリプタで、インデックスを持つ点のメッシュを描くときを含む
     */
    resolveOption( option: RenderPipeline.Option ): RenderPipeline.Option
    {
        const cached = this._resolved.get( option );
        if ( cached !== undefined ) return cached;

        const device = this._glenv.device;
        const vertex_buffers = option.vertex_buffers.map( ( declared, slot ) => {
            // インスタンスのレコードはメッシュの外のバッファ。並びはその持ち主 (InstanceBuffer.resolveOption) が埋める
            if ( declared.instanced ) return declared;
            let byte_stride: number | undefined;
            let mesh_buffer: MeshBuffer | undefined;
            const attributes: RenderPipeline.Attribute[] = [];

            for ( const attribute of declared.attributes ) {
                const actual = this._attrib_data[attribute.name];
                if ( actual === undefined ) continue;

                if ( mesh_buffer !== undefined && mesh_buffer !== actual.mesh_buffer ) {
                    // 属性ごとにバッファが分かれるメッシュ (B3D) は 1 スロットに
                    // 収まらない。ディスクリプタをスロットごとに分ける必要がある
                    throw new Error(
                        `mapray: vertex buffer ${slot} declares '${attribute.name}' but the mesh`
                        + " keeps it in another buffer. Declare one slot per mesh buffer." );
                }
                mesh_buffer = actual.mesh_buffer;

                if ( attribute.byte_offset !== undefined && attribute.byte_offset !== actual.byte_offset ) {
                    throw new Error(
                        `mapray: '${attribute.name}' is declared at offset ${attribute.byte_offset}`
                        + ` but the mesh has ${actual.byte_offset}` );
                }
                if ( declared.byte_stride !== undefined && declared.byte_stride !== actual.byte_stride ) {
                    throw new Error(
                        `mapray: '${attribute.name}' is declared at stride ${declared.byte_stride}`
                        + ` but the mesh has ${actual.byte_stride}` );
                }
                if ( byte_stride !== undefined && byte_stride !== actual.byte_stride ) {
                    throw new Error(
                        `mapray: vertex buffer ${slot} mixes strides`
                        + ` ${byte_stride} and ${actual.byte_stride}` );
                }

                byte_stride = actual.byte_stride;
                // **`format` も省略できる。** glTF のようにモデルごとに要素型が
                // 変わるディスクリプタは静的に書けないので、メッシュの実値から導く
                const declared_format = attribute.format
                            ?? VertexLayout.toFormat( actual.component_type,
                                                      actual.num_components,
                                                      actual.normalized );
                // 解決済みのフォーマットはこのバックエンドが実際に読むもので語る。下流が
                // `format` と `gl_format` のどちらで測るかを判断せずに済む
                const format = device.vertexFormatOf( { ...attribute, format: declared_format } );
                attributes.push( { ...attribute, format, byte_offset: actual.byte_offset } );
            }

            // `byte_stride === 0` は GL の「タイトパック」だが WebGPU の `arrayStride: 0` は
            // 「全頂点が同じデータ」。属性が 2 つ以上あるスロットはマッピングできないので止める
            if ( byte_stride === 0 ) {
                if ( attributes.length !== 1 ) {
                    const names = attributes.map( a => a.name ).join( ", " );
                    throw new Error(
                        `mapray: vertex buffer ${slot} (${names}) is tightly packed per`
                        + " attribute (stride 0). Declare one slot per attribute." );
                }
                byte_stride = VertexLayout.formatByteSize( device.vertexFormatOf( attributes[0] ) );
            }

            if ( byte_stride === undefined ) {
                // 何を持っているかを並べる。持っていない属性名だけでは、ディスクリプタを
                // 直すべきか実データが想定と違うのかが切り分けられない
                const has = Object.entries( this._attrib_data )
                    .map( ( [ name, a ] ) => `${name}@${a!.byte_offset}/${a!.byte_stride}` )
                    .join( ", " );
                const names = declared.attributes.map( a => a.name ).join( ", " );
                throw new Error(
                    `mapray: vertex buffer ${slot} declares ${names} but the mesh has ${has}` );
            }
            // WebGPU の属性の `offset` は要素の中の位置なので、GL の絶対 `offset` が
            // ストライドを越える形は指せない — スロットの基準へ持ち上げる
            const overruns = attributes.some( a => a.byte_offset! +
                VertexLayout.formatByteSize( device.vertexFormatOf( a ) ) > byte_stride! );
            const byte_base = overruns
                ? Math.min( ...attributes.map( a => a.byte_offset! ) ) : 0;
            if ( byte_base !== 0 ) {
                for ( let i = 0; i < attributes.length; ++i ) {
                    attributes[i] = { ...attributes[i],
                                      byte_offset: attributes[i].byte_offset! - byte_base };
                }
            }

            // ストライドとオフセットが一致していても、頂点属性の宣言がバッファの範囲を超える場合は読み出せない。
            // 描画前に検出し、対象の属性名を含む例外を投げる。
            const required = attributes.reduce( ( max, a ) => Math.max(
                max, a.byte_offset! + VertexLayout.formatByteSize( device.vertexFormatOf( a ) ) ), 0 );
            const needed = byte_base + byte_stride * ( this._num_vertices - 1 ) + required;
            const held   = mesh_buffer!.buffer.byte_size;
            if ( needed > held ) {
                const names = attributes.map( a => a.name ).join( ", " );
                throw new Error(
                    `mapray: vertex buffer ${slot} (${names}) needs ${needed} bytes for`
                    + ` ${this._num_vertices} vertices at stride ${byte_stride}`
                    + ` but the mesh buffer holds ${held}` );
            }

            return { ...declared, byte_stride, byte_base, attributes };
        } );

        // ディスクリプタのトポロジはメッシュのトポロジと一致している必要がある。
        // 点の場合は、点スプライトの指定も検証する。
        const draw_mode = this._pipelineDrawMode( option.draw_mode );
        if ( RenderPipeline.isPointSprite( draw_mode ) && this._index_data !== null ) {
            // `drawPoints` にインデックス付きの形が無く、WebGPU では描く呼び出しの検証でパスごと無効になる
            throw new Error( `mapray: ${option.label ?? "a pipeline"} draws point sprites, which cannot use the index data of this mesh` );
        }

        const resolved = { ...option, vertex_buffers, draw_mode,
                           index_format: this._stripIndexFormat( draw_mode ) };
        this._resolved.set( option, resolved );
        return resolved;
    }


    /**
     * メッシュの描画モードをディスクリプタの描画モードへ直す
     *
     * `LINE_LOOP` と `TRIANGLE_FAN` は構築のときに {@link toEncodableTopology} が直してある。
     * 点は、宣言が点スプライトなら点スプライト、それ以外は大きさ 1 ピクセルの点にする。
     *
     * @param declared - ディスクリプタが宣言した描画モード
     */
    private _pipelineDrawMode( declared: RenderPipeline.DrawMode | undefined ): RenderPipeline.DrawMode
    {
        if ( this._draw_mode === Mesh.DrawMode.POINTS ) {
            return ( declared !== undefined && RenderPipeline.isPointSprite( declared ) )
                ? RenderPipeline.DrawMode.POINTS : RenderPipeline.DrawMode.POINT_LIST;
        }
        switch ( this._draw_mode ) {
        case Mesh.DrawMode.LINES:          return RenderPipeline.DrawMode.LINES;
        case Mesh.DrawMode.LINE_STRIP:     return RenderPipeline.DrawMode.LINE_STRIP;
        case Mesh.DrawMode.TRIANGLES:      return RenderPipeline.DrawMode.TRIANGLES;
        case Mesh.DrawMode.TRIANGLE_STRIP: return RenderPipeline.DrawMode.TRIANGLE_STRIP;
        }
    }


    /**
     * ストリップの切り離しに使うインデックスの型
     *
     * WebGPU はインデックス付きのストリップにだけ `stripIndexFormat` を要求する。
     *
     * @param draw_mode - ディスクリプタの描画モード
     */
    private _stripIndexFormat( draw_mode: RenderPipeline.DrawMode ): RenderPassEncoder.IndexFormat | undefined
    {
        const index_data = this._index_data;
        if ( index_data === null || !RenderPipeline.isStrip( draw_mode ) ) return undefined;

        return toIndexFormat( index_data.type );
    }


    /**
     * エンコーダへ頂点バッファと描画コマンドを積む
     *
     * @param encoder   - パスのエンコーダ
     * @param option    - パイプラインのディスクリプタ
     * @param instances - ディスクリプタがインスタンスのスロットを持つときの、そのバッファと描くインスタンス数
     *
     * @internal
     */
    encode( encoder: RenderPassEncoder, option: RenderPipeline.Option, instances?: Mesh.Instances ): void
    {
        let plan = this._encode_plans.get( option );
        if ( plan === undefined ) {
            plan = this._buildEncodePlan( option );
            this._encode_plans.set( option, plan );
        }

        const buffers = plan.buffers;
        for ( let slot = 0; slot < buffers.length; ++slot ) {
            const buffer = buffers[slot];
            if ( buffer !== null ) {
                encoder.setVertexBuffer( slot, buffer );
            }
            else if ( instances !== undefined ) {
                encoder.setVertexBuffer( slot, instances.buffer, instances.byte_offset );
            }
            else {
                throw new Error( `mapray: vertex buffer ${slot} holds instances but none were given` );
            }
        }

        const index = plan.index;
        if ( index === null ) {
            if ( plan.points ) {
                encoder.drawPoints( this._num_vertices );
            }
            else {
                encoder.draw( this._num_vertices, instances?.count );
            }
            return;
        }

        encoder.setIndexBuffer( index.buffer, index.format );
        encoder.drawIndexed( index.num_indices, instances?.count, index.first_index );
    }


    /**
     * ディスクリプタと実際の並びを突き合わせて、積むものを決める
     *
     * ディスクリプタは (メッシュ, マテリアルのバリアント) ごとに同じものが来て、メッシュの中身は構築後に
     * 変わらないので、検査はディスクリプタごとに 1 回で足りる。
     *
     * @param option - このメッシュを描くパイプラインのディスクリプタ
     *
     * @throws Error
     * ディスクリプタにある属性がメッシュに無いとき、並びが食い違うとき、またはインデックスがバッファの先頭から始まらないとき
     */
    private _buildEncodePlan( option: RenderPipeline.Option ): EncodePlan
    {
        const buffers: ( GpuBuffer | null )[] = [];
        const device = this._glenv.device;

        const slots = option.vertex_buffers;
        for ( let slot = 0; slot < slots.length; ++slot ) {
            const declared = slots[slot];
            if ( declared.instanced ) {
                buffers.push( null );
                continue;
            }
            // {@link resolveOption} が入れた 2 つの変換を解く。GL の「タイトパック」(stride 0) は詰めた
            // 大きさへ、属性ごとの連続ブロックの開始はスロットの基準へ持ち上がっている
            const base = declared.byte_base ?? 0;
            let buffer: MeshBuffer | undefined;

            for ( const attribute of declared.attributes ) {
                const actual = this._attrib_data[attribute.name];
                if ( actual === undefined ) {
                    throw new Error( `mapray: this mesh has no '${attribute.name}'` );
                }
                const stride = actual.byte_stride === 0
                    ? VertexLayout.formatByteSize( device.vertexFormatOf( attribute ) ) : actual.byte_stride;
                if ( stride !== declared.byte_stride
                  || actual.byte_offset - base !== attribute.byte_offset ) {
                    throw new Error(
                        `mapray: '${attribute.name}' is declared at stride ${declared.byte_stride}`
                        + ` offset ${attribute.byte_offset} (base ${base}) but the mesh has`
                        + ` stride ${actual.byte_stride} offset ${actual.byte_offset}` );
                }
                buffer ??= actual.mesh_buffer;
            }

            if ( buffer === undefined ) {
                throw new Error( `mapray: vertex buffer ${slot} declares no attribute` );
            }
            buffers.push( buffer.buffer );
        }

        const index_data = this._index_data;
        if ( index_data === null ) {
            return { buffers, index: null,
                     points: option.draw_mode !== undefined && RenderPipeline.isPointSprite( option.draw_mode ) };
        }
        // glTF のインデックスはバッファの途中 (アクセサの byteOffset) から始まりうる。`setIndexBuffer` は位置を取らないので、
        // 描くときの最初のインデックスの番号で指す
        const format      = toIndexFormat( index_data.type );
        const index_bytes = format === RenderPassEncoder.IndexFormat.UINT32 ? 4 : 2;
        if ( index_data.byte_offset % index_bytes !== 0 ) {
            throw new Error( `mapray: the index data starts at byte ${index_data.byte_offset}, not a multiple of the index size ${index_bytes}` );
        }

        return { buffers, points: false, index: {
            buffer:      index_data.mesh_buffer.buffer,
            format,
            num_indices: index_data.num_indices,
            first_index: index_data.byte_offset / index_bytes,
        } };
    }


    /** @internal */
    get attribute_data()
    {
        return this._attrib_data;
    }


    /** @internal */
    get num_vertices()
    {
        return this._num_vertices;
    }


    /**
     * 1 回の描画で描く三角形の数。TRIANGLES は (インデックス数、無ければ頂点数) / 3 の切り捨て、TRIANGLE_STRIP と TRIANGLE_FAN はその数 − 2 (最小 0)、点と線は 0
     * @internal
     */
    get triangle_count(): number
    {
        return this._triangle_count;
    }


    /**
     * インデックスデータ (インデックスを持たないメッシュは null)
     * @internal
     */
    get index_data(): IndexData | null
    {
        return this._index_data;
    }


    /**
     * バッファを置いた WebGL 環境
     * @internal
     */
    get glenv(): GLEnv
    {
        return this._glenv;
    }


    /**
     * モーフターゲットを取得する。バインドされていなければ null
     * @internal
     */
    get morph(): MorphTargetTexture | null
    {
        return this._morph;
    }


    /**
     * モーフターゲットをアタッチする。解放はアタッチした側で行う必要がある
     * @internal
     */
    attachMorph( morph: MorphTargetTexture ): void
    {
        this._morph = morph;
        this._owns_morph = false;
    }


    private readonly _glenv:        GLEnv;
    private readonly _draw_mode:    EncodableDrawMode;
    private readonly _num_vertices: number;
    private readonly _index_data:   IndexData | null;
    /** {@link resolveOption} の結果。ディスクリプタはパスと状態ごとに同じものが来る */
    private readonly _resolved = new Map<RenderPipeline.Option, RenderPipeline.Option>();
    /** {@link _buildEncodePlan} の結果。ディスクリプタごとに 1 回だけ検査する */
    private _encode_plans = new WeakMap<RenderPipeline.Option, EncodePlan>();
    private readonly _triangle_count: number;
    /** @internal */
    public polygons?: any;
    /** @internal */
    public bounds?: [ x_min: number, y_min: number, x_size: number, y_size: number ];
    /** @internal */
    public annotationAreas?: Float64Array[];
    /** @internal */
    public b3d_feature_palette?: Uint32Array | null;
    private _owned_buffers: MeshBuffer[];
    private _morph: MorphTargetTexture | null = null;
    private _owns_morph = false;
    private _disposed = false;

    /**
     * {@link dispose} を呼んだか
     * @internal
     */
    get disposed(): boolean { return this._disposed; }

    /**
     * このメッシュを描いたバインドグループ。テクスチャの組が変わらなければ次の描画も使う
     *
     * @internal
     */
    get bind_groups(): BindGroupSlots { return ( this._bind_groups ??= new BindGroupSlots() ); }

    private _bind_groups: BindGroupSlots | null = null;

    /**
     * 頂点位置の最小包含球
     *
     * `positions` から `offset + i * stride` (0 <= i < count) を先頭とする 3 要素を頂点位置として読み、
     * それらを包む最小の球 (positions と同じ座標系・単位) を返す。positions の値をそのまま座標として
     * 読む (正規化整数のデコードは行わない)。有限でない頂点は除く。有効な頂点が無ければ `undefined` を返す。
     *
     * @param positions - 頂点位置を含む配列
     * @param stride    - 頂点間の要素数 (1 以上)
     * @param offset    - 最初の頂点位置の要素位置
     * @param count     - 頂点数 (既定は配列に収まる最大数)
     *
     * @throws Error  stride が 1 未満のとき
     *
     * @internal
     */
    static computeBoundingSphere( positions: ArrayLike<number>,
                                  stride = 3,
                                  offset = 0,
                                  count?: number ): Mesh.BoundingSphere | undefined
    {
        if ( !( stride >= 1 ) ) {
            throw new Error( "stride must be 1 or more" );
        }
        return minimalEnclosingSphere( positions, stride, offset,
                                       count ?? Math.floor( ( positions.length - offset - 3 ) / stride ) + 1 );
    }


    /**
     * バウンディングスフィア (モデル座標系, 単位 m)。undefined の場合はカリング対象外となる。
     *
     * 生成時に a_position の元データ ({@link Mesh.Initializer.setPositionSource}) があれば、その頂点位置
     * (正規化整数はデコード後の浮動小数点値に変換し、非有限値の頂点は除外する) の最小包含球になる。
     * 視錐台カリング・シャドウカスケードのカリング・インスタンスのピック判定 (bounding_box が無いとき) で使用される。
     * @internal
     */
    public bounding_sphere?: Mesh.BoundingSphere;

    /**
     * バウンディングボックス [min, max] (モデル座標系)。glTF 読み込み時に設定され、インスタンスのピック判定に使用される。
     * @internal
     */
    public bounding_box?: [ Vector3, Vector3 ];

    private _attrib_data:  AttribData;

}


interface EncodePlan {

    /** スロット順の頂点バッファ。インスタンスのスロットは `null` (描くときに渡される) */
    buffers: ( GpuBuffer | null )[];

    /** インデックスを持たないメッシュのときだけ意味を持つ */
    points: boolean;

    index: {
        buffer:      GpuBuffer;
        format:      RenderPassEncoder.IndexFormat;
        num_indices: number;
        /** インデックスバッファの先頭から数えた最初のインデックスの番号 */
        first_index: number;
    } | null;

}


interface AttribDataEntry {

    mesh_buffer:    MeshBuffer;
    num_components: number;
    component_type: Mesh.ComponentType;
    normalized:     boolean;
    byte_stride:    number;
    byte_offset:    number;

}


interface AttribData {

    [id: string]: AttribDataEntry | undefined;

}


interface IndexData {

    mesh_buffer: MeshBuffer;
    num_indices: number;
    type:        Mesh.ComponentType;
    byte_offset: number;

}


/**
 * {@link Mesh.Initializer.addIndex} のオプション型
 *
 * @internal
 */
export interface IndexOption {

    /**
     * バッファ先頭からのバイトオフセット
     *
     * @defaultValue 0
     */
    byte_offset?: number;

    /**
     * インデックスの {@link MeshBuffer} を作ったのと同じバイト列 (`byte_offset` はこの先頭から数える)
     *
     * `LINE_LOOP` と `TRIANGLE_FAN` のインデックスを並べ直すのに使う。GPU のバッファは読み戻せないので、
     * この 2 つの描画モードでインデックスを持つメッシュには必須 ({@link Mesh.Initializer.needs_index_source})。
     */
    source?: ArrayBuffer | ArrayBufferView;

}


/**
 * {@link Mesh.Initializer.addAttribute} のオプション型
 *
 * @internal
 */
export interface AttributeOption {

    /**
     * 正規化整数座標か？
     *
     * @defaultValue `false`
     */
    normalized?: boolean;


    /**
     * 頂点間のバイトストライド
     *
     * @defaultValue 0
     */
    byte_stride?: number;


    /**
     * バッファ先頭からのバイトオフセット
     *
     * @defaultValue 0
     */
    byte_offset?: number;

}


interface IndexInitData {

    buffer:      MeshBuffer;
    num_indices: number;
    type:        Mesh.ComponentType;
    byte_offset: number;
    source:      ArrayBuffer | ArrayBufferView | null;

}


interface AttribInitEntry {

    id:             string;
    buffer:         MeshBuffer;
    num_components: number;
    component_type: Mesh.ComponentType;
    normalized:     boolean;
    byte_stride:    number;
    byte_offset:    number;

}


namespace Mesh {


/**
 * {@link Mesh.encode} がインスタンスのスロットへバインドするもの
 *
 * @internal
 */
export interface Instances {

    /** インスタンスのレコードのバッファ */
    buffer: GpuBuffer;

    /** 最初に描くレコードの位置 (バイト) */
    byte_offset: number;

    /** 描くインスタンス数 */
    count: number;

}

/**
 * 境界球
 * @internal
 */
export interface BoundingSphere {

    /** 中心 (モデル座標系) */
    center: Vector3;

    /** 半径 (単位メートル) */
    radius: number;

}


/**
 * メッシュの初期化オブジェクト
 *
 * @internal
 */
export class Initializer {

    readonly draw_mode:      Mesh.DrawMode;
    readonly num_vertices:   number;
    readonly attribute_data: AttribInitEntry[];
    get index_data():        IndexInitData | null { return this._index_data; };


    /**
     * {@link addIndex} に {@link IndexOption.source} が要るか
     *
     * `LINE_LOOP` と `TRIANGLE_FAN` だけが、構築のときにインデックスを並べ直す。
     */
    get needs_index_source(): boolean { return !isEncodableDrawMode( this.draw_mode ); }


    /**
     * @param draw_mode    - 描画モード
     * @param num_vertices - 頂点数
     */
    constructor( draw_mode:    Mesh.DrawMode,
                 num_vertices: number )
    {
        this.draw_mode      = draw_mode;
        this.num_vertices   = num_vertices;
        this.attribute_data = [];
        this._index_data    = null;
    }


    /**
     * インデックスデータを追加
     *
     * @param buffer      - バッファ
     * @param num_indices - インデックス数
     * @param type        - インデックス型 (UNSIGNED_SHORT | UNSIGNED_INT)。8 bit のインデックスは 16 bit へ広げてから渡す
     * @param options     - オプション
     *
     * @throws `type` が UNSIGNED_SHORT でも UNSIGNED_INT でもないとき
     */
    addIndex( buffer:      MeshBuffer,
              num_indices: number,
              type:        Mesh.ComponentType,
              options?:    IndexOption )
    {
        // 受け付けない型は、描くときではなくここで例外にする
        toIndexFormat( type );
        this._index_data = {
            buffer:      buffer,
            num_indices: num_indices,
            type:        type,
            byte_offset: options?.byte_offset ?? 0,
            source:      options?.source ?? null,
        };
    }


    /**
     * 頂点属性データを追加
     *
     * @param id             - 属性名
     * @param buffer         - バッファ
     * @param num_components - 要素数
     * @param component_type - 要素型
     * @param options        - オプション
     */
    addAttribute( id:             string,
                  buffer:         MeshBuffer,
                  num_components: number,
                  component_type: Mesh.ComponentType,
                  options?:       AttributeOption )
    {
        const entry: AttribInitEntry = {
            id:             id,
            buffer:         buffer,
            num_components: num_components,
            component_type: component_type,
            normalized:     options?.normalized ?? false,
            byte_stride:    options?.byte_stride ?? 0,
            byte_offset:    options?.byte_offset ?? 0,
        };

        this.attribute_data.push( entry );
    }


    /**
     * a_position の MeshBuffer に与えたバイト列を設定する
     *
     * Mesh の生成時にこれから境界球を求める。a_position の byte_offset と byte_stride はこのデータの先頭
     * (ArrayBufferView なら byteOffset) から数える。正規化整数は GPU が読む値へ戻して包む。
     * a_position が 3 要素でない、または範囲外のときは境界球を求めない。Mesh を生成するまで source を
     * 書き換えてはならない。
     *
     * @param source - a_position の MeshBuffer を作ったのと同じバイト列
     *
     * @internal
     */
    setPositionSource( source: ArrayBuffer | ArrayBufferView ): void
    {
        this._position_source = source;
    }


    /** @internal */
    get position_source(): ArrayBuffer | ArrayBufferView | null { return this._position_source; }


    /**
     * バッファの所有権を Mesh に移す
     *
     * 呼んだ後は、this から作る Mesh を 1 つだけにする。追加したバッファを他のメッシュと共有している場合は呼ばない。
     */
    transferBuffers(): void
    {
        this._buffers_transferred = true;
    }


    /** {@link transferBuffers} が呼ばれたか */
    get buffers_transferred(): boolean { return this._buffers_transferred; }


    private _buffers_transferred = false;

    private _index_data: IndexInitData | null;
    private _position_source: ArrayBuffer | ArrayBufferView | null = null;

}


/**
 * 描画モードの列挙型
 *
 * @internal
 */
export const enum DrawMode {

    /**
     * 点リスト
     */
    POINTS = "@@_POINTS",

    /**
     * 線分リスト
     */
    LINES = "@@_LINES",

    /**
     * 三角形リスト
     */
    TRIANGLES = "@@_TRIANGLES",

    /**
     * 線分ループ
     */
    LINE_LOOP = "@@_LINE_LOOP",

    /**
     * 線分ストリップ
     */
    LINE_STRIP = "@@_LINE_STRIP",

    /**
     * 三角形ストリップ
     */
    TRIANGLE_STRIP = "@@_TRIANGLE_STRIP",

    /**
     * 三角形ファン
     */
    TRIANGLE_FAN = "@@_TRIANGLE_FAN",

}


/**
 * {@link ComponentType} に対応する型配列
 *
 * @internal
 */
export type ComponentArray = Int8Array | Uint8Array | Int16Array | Uint16Array |
                             Int32Array | Uint32Array | Float32Array;


/**
 * 要素型の列挙型
 *
 * @internal
 */
export const enum ComponentType {

    /**
     * 符号付き 8 ビット整数型
     */
    BYTE = "@@_BYTE",

    /**
     * 符号なし 8 ビット整数型
     */
    UNSIGNED_BYTE = "@@_UNSIGNED_BYTE",

    /**
     * 符号付き 16 ビット整数型
     */
    SHORT = "@@_SHORT",

    /**
     * 符号なし 16 ビット整数型
     */
    UNSIGNED_SHORT = "@@_UNSIGNED_SHORT",

    /**
     * 符号付き 32 ビット整数型
     */
    INT = "@@_INT",

    /**
     * 符号なし 32 ビット整数型
     */
    UNSIGNED_INT = "@@_UNSIGNED_INT",

    /**
     * 32 ビット浮動小数点数型
     */
    FLOAT = "@@_FLOAT",

}

} // namespace Mesh


/**
 * メッシュの頂点情報の型
 */
export interface VertexInfo {

    /**
     * 頂点属性名
     */
    name: string;


    /**
     * 要素数
     */
    size: number;

}


/**
 * 簡易的なメッシュ生成のためのデータ型
 */
export interface MeshData {

    /**
     * 頂点情報
     */
    vtype: VertexInfo[] | "P" | "PN" | "PT" | "PNT" | number;


    /**
     * プリミティブ型
     *
     * @defaultValue "triangles"
     */
    ptype?: "triangles" | "lines" | "points";


    /**
     * 頂点データ
     */
    vertices: ArrayLike<number>;


    /**
     * インデックスデータ
     */
    indices?: ArrayLike<number>;


    /**
     * 頂点座標からバウンディングスフィアを計算するかどうか
     *
     * `true` の場合、生成時に頂点座標から最小包含球を 1 回計算し、視錐台カリング・シャドウカリング・インスタンスのピック判定に使用する。
     * 省略した場合、{@link Scene.createMesh} は `true` として扱い、SDK の内部で作るメッシュは `false` として扱う。
     */
    compute_bounding_sphere?: boolean;


    /**
     * モーフターゲット (未指定または空配列の場合はモーフターゲットなし)
     *
     * 各ターゲットは頂点ごとの差分を保持する。描画時の頂点位置・法線・接線は、元の値に対し、
     * 各ターゲットの差分にそれぞれの重みを乗じた値の総和を加算したものになる。
     * 重みはノードごとに {@link mapray.MeshNode.setMorphWeights} で設定する (初期値は 0)。
     * 同一のメッシュを複数のノードで共有する場合、差分データは共有され、重みはノードごとに独立して保持される。
     *
     * 配列の値はメッシュ生成時に複製されるため、生成後に元の配列を変更しても描画結果には影響しない。
     *
     * モーフターゲットによる変形は、スキニングや頂点フック ({@link mapray.MaterialHook} の vertex) よりも前に適用される。
     * 頂点フックが受け取る位置と法線は、変形後の値となる (シャドウおよびピック判定の描画では、変形前の値となる)。
     *
     * 【制限事項】
     * - ターゲット数は最大 8 個である。9 個以上を指定すると {@link mapray.Scene.createMesh} が例外を送出する。
     * - 差分データは浮動小数点テクスチャ 1 枚に格納される。1 頂点あたりのテクセル数 `s` は、位置データに加えて、
     *   いずれかのターゲットが法線差分を持つ場合は +1、接線差分を持つ場合は +1 した値 (1〜3) となる。
     *   GPU の `MAX_TEXTURE_SIZE` を M、ターゲット数を n としたとき、`頂点数 × s` が `floor( M / n ) × M` 以下で
     *   なければならない。条件を超える場合、{@link mapray.Scene.createMesh} が例外を送出する。
     *   (例: M = 4096、n = 8 の場合、位置のみなら 2,097,152 頂点、位置と法線なら 1,048,576 頂点まで。
     *   WebGL2 の保証値 M = 2048 では、n = 8 で位置のみなら 524,288 頂点までとなる)
     * - シャドウの描画およびピック判定 ({@link mapray.Viewer.pick}) は、変形前の形状をベースに計算される。
     *   重みを変更しても、落ちる影の形状やピックの判定結果は変わらない。
     * - モーフターゲットを持つメッシュを描画するノードは視錐台カリングを行わない (画面外であっても毎フレーム描画される)。
     * - このメッシュを {@link mapray.InstancedMeshNode} のパーツに使用した場合、モーフターゲットは無視され、変形は適用されない。
     */
    morph_targets?: MeshData.MorphTarget[];

}


export namespace MeshData {

    /**
     * {@link MeshData.morph_targets} の 1 つのターゲット定義
     *
     * 差分配列は、頂点ごとの `x, y, z` を頂点順に並べたもので、配列の長さは `頂点数 × 3` とする。
     * 座標系はメッシュ自体の頂点座標系と同一である。値は 32 ビット浮動小数点数に変換されて保持される。
     *
     * 法線や接線の差分が変化しない (寄与しない) 場合は、該当する配列を省略すること。
     * すべて 0 の配列を渡しても描画結果は同一だが、不要なテクスチャ領域が消費され、作成可能な頂点数の上限が低下する
     * (上限の詳細は {@link MeshData.morph_targets} を参照)。
     */
    export interface MorphTarget {

        /**
         * ターゲットの名前 (省略時は名前なし)
         *
         * {@link mapray.MeshNode.morph_target_names} の対応する要素に格納される。
         * 省略した場合は `null` が設定される (空文字列 `""` を指定した場合は空文字列のまま保持される)。
         */
        name?: string;


        /**
         * 頂点位置の差分 (m)
         */
        position: ArrayLike<number>;


        /**
         * 頂点法線の差分 (省略時は法線に寄与しない)
         *
         * 頂点情報 ({@link MeshData.vtype}) が法線を持つメッシュ (`"PN"`・`"PNT"`、または頂点情報の配列に `{ name: "a_normal", size: 3 }` を含むもの)
         * でのみ指定できる。法線を持たないメッシュで指定すると {@link mapray.Scene.createMesh} が例外を送出する。
         * 描画時は差分を加算した法線を正規化して使用する (頂点フックの `materialVertexMesh` と `materialVertex` には正規化前の法線が渡される)。
         */
        normal?: ArrayLike<number>;


        /**
         * 頂点接線の差分 (省略時は接線に寄与しない)
         *
         * 頂点情報の配列に `{ name: "a_tangent", size: 4 }` を含むメッシュでのみ指定可能である
         * (文字列形式の {@link MeshData.vtype} では接線を持たせることができない)。
         * 接線を持たないメッシュで指定した場合、{@link mapray.Scene.createMesh} が例外を送出する。
         * 差分は接線の `xyz` 成分に加算され、`w` 成分 (従法線の向き) は変更されない。
         */
        tangent?: ArrayLike<number>;

    }

}


/**
 * `morph_targets` を検証し、GPUテクスチャ用データに変換する（未指定または空配列の場合は `null` を返す）。
 *
 * @throws {TypeError}  `morph_targets` が配列でない場合、または `position` が欠損している場合
 * @throws {RangeError} ターゲット数が 9 個以上、頂点数が 0、頂点データの長さが要素数で割り切れない、または差分配列の長さが `頂点数 × 3` でない場合
 * @throws {Error}      メッシュの頂点情報に存在しない法線・接線の差分が指定されている場合
 */
function checkMorphTargets( data: MeshData ): { num_vertices: number, targets: MorphTargetData[], names: ( string | null )[] } | null
{
    const morph_targets = data.morph_targets;
    if ( morph_targets === undefined ) {
        return null;
    }
    if ( !Array.isArray( morph_targets ) ) {
        throw new TypeError( "MeshData.morph_targets must be an array" );
    }
    if ( morph_targets.length > MAX_MORPH_TARGETS ) {
        throw new RangeError( "MeshData.morph_targets has " + morph_targets.length + " targets, more than " + MAX_MORPH_TARGETS );
    }
    if ( morph_targets.length === 0 ) {
        return null;
    }
    const vinfo = InitHelper.createVertexInfo( data.vtype );
    const num_vertices = data.vertices.length / InitHelper.numVertexComponents( vinfo );
    if ( !( num_vertices >= 1 ) || !Number.isInteger( num_vertices ) ) {
        throw new RangeError( "MeshData.morph_targets needs a mesh with whole vertices (the vertices have " + data.vertices.length + " elements)" );
    }
    const has = ( name: string ) => vinfo.some( item => item.name === name );
    const targets: MorphTargetData[] = [];
    const names: ( string | null )[] = [];
    morph_targets.forEach( ( target, i ) => {
        if ( target.position === undefined ) {
            throw new TypeError( "MeshData.morph_targets[" + i + "].position is required" );
        }
        const read = ( key: "position" | "normal" | "tangent", attribute: string ): Float32Array | null => {
            const values = target[key];
            if ( values === undefined ) {
                return null;
            }
            if ( key !== "position" && !has( attribute ) ) {
                throw new Error( "MeshData.morph_targets[" + i + "]." + key + " needs the vertex attribute " + attribute );
            }
            if ( values.length !== num_vertices * 3 ) {
                throw new RangeError( "MeshData.morph_targets[" + i + "]." + key + " must have " + num_vertices * 3 + " elements (3 per vertex)" );
            }
            return Float32Array.from( values );
        };
        targets.push( { position: read( "position", "a_position" ), normal: read( "normal", "a_normal" ), tangent: read( "tangent", "a_tangent" ) } );
        names.push( target.name ?? null );
    } );
    return { num_vertices, targets, names };
}


/**
 * JSON オブジェクトを {@link Mesh.Initializer} インスタンスに変換
 */
class JsonInit {

    /**
     * @param glenv - WebGL 環境
     * @param data  - メッシュデータ
     * @param compute_bounding_sphere - 境界球を求めるか
     */
    constructor( glenv: GLEnv,
                 data:  MeshData,
                 compute_bounding_sphere: boolean )
    {
        const        vinfo = InitHelper.createVertexInfo( data.vtype );
        const  num_vcompos = InitHelper.numVertexComponents( vinfo );
        const num_vertices = data.vertices.length / num_vcompos;

        this._initializer = new Mesh.Initializer( JsonInit._toDrawMode( data ), num_vertices );
        this._buffers     = [];

        if ( data.indices ) {
            this._addIndex( glenv, data.indices, num_vertices );
        }

        const  FLT_BYTES = 4;
        const   vertices = InitHelper.toTypedArray( data.vertices, Mesh.ComponentType.FLOAT );
        const     buffer = new MeshBuffer( glenv, vertices );
        this._buffers.push( buffer );
        if ( compute_bounding_sphere ) {
            this._initializer.setPositionSource( vertices );
        }
        const byteStride = num_vcompos * FLT_BYTES;
        let   byteOffset = 0;

        for ( let i = 0; i < vinfo.length; ++i ) {
            const num_compos = vinfo[i].size;
            this._initializer.addAttribute( vinfo[i].name, buffer, num_compos, Mesh.ComponentType.FLOAT,
                                            { byte_stride: byteStride, byte_offset: byteOffset } );
            byteOffset += num_compos * FLT_BYTES;
        }
    }


    /**
     * Mesh.Initializer インスタンスを取得
     */
    get initializer(): Mesh.Initializer { return this._initializer; }


    /**
     * 生成したバッファ
     */
    get buffers(): MeshBuffer[] { return this._buffers; }


    /**
     * インデックスデータを追加
     *
     * @param glenv        - WebGL 環境
     * @param indices      - インデックス配列
     * @param num_vertices - 頂点数
     */
    private _addIndex( glenv:   GLEnv,
                       indices: ArrayLike<number>,
                       num_vertices: number )
    {
        const ctype = indexTypeFor( num_vertices );

        const buffer = new MeshBuffer( glenv, InitHelper.toTypedArray( indices, ctype ),
                                       { target: MeshBuffer.Target.INDEX } );
        this._buffers.push( buffer );

        this._initializer.addIndex( buffer, indices.length, ctype );
    }


    /**
     * Mesh.DrawMode に変換
     *
     * @param data - メッシュデータ
     *
     * @return 描画モード
     */
    private static _toDrawMode( data: MeshData ): Mesh.DrawMode
    {
        switch ( data.ptype ) {
        case "triangles": return Mesh.DrawMode.TRIANGLES;
        case "lines":     return Mesh.DrawMode.LINES;
        case "points":    return Mesh.DrawMode.POINTS;
        default:          return Mesh.DrawMode.TRIANGLES;
        }
    }


    private readonly _initializer: Mesh.Initializer;
    private readonly _buffers:     MeshBuffer[];

}


/**
 * 初期化ヘルパー
 *
 * {@link JsonInit} で使用される。
 *
 * `stripInternal` で d.ts から消えるので公開面は増えない。
 * @internal
 */
export class InitHelper {

    // インスタンスは生成できない
    private constructor() {}


    /**
     * 頂点情報を生成
     *
     * `vtype` を頂点情報の配列に変換して返す。ただし `vtype` が頂点情
     * 報の配列なら `vtype` を返す。
     *
     * @param vtype - 頂点タイプまたは頂点情報
     *
     * @return 頂点情報
     */
    static createVertexInfo( vtype: string | number | VertexInfo[] ): VertexInfo[]
    {
        if ( Array.isArray( vtype ) ) {
            // vtype は最初から頂点情報
            return vtype;
        }

        let vinfo = null;

        // vtype: ("P" | "PN" | "PT" | "PNT")
        switch ( vtype ) {
        case "P":
        case InitHelper.ENUM_VTYPE_P:
            vinfo = [
                { name: InitHelper.ANAME_P, size: InitHelper.FSIZE_P }
            ];
            break;
        case "PN":
        case InitHelper.ENUM_VTYPE_PN:
            vinfo = [
                { name: InitHelper.ANAME_P, size: InitHelper.FSIZE_P },
                { name: InitHelper.ANAME_N, size: InitHelper.FSIZE_N }
            ];
            break;
        case "PT":
        case InitHelper.ENUM_VTYPE_PT:
            vinfo = [
                { name: InitHelper.ANAME_P, size: InitHelper.FSIZE_P },
                { name: InitHelper.ANAME_T, size: InitHelper.FSIZE_T }
            ];
            break;
        case "PNT":
        case InitHelper.ENUM_VTYPE_PNT:
            vinfo = [
                { name: InitHelper.ANAME_P, size: InitHelper.FSIZE_P },
                { name: InitHelper.ANAME_N, size: InitHelper.FSIZE_N },
                { name: InitHelper.ANAME_T, size: InitHelper.FSIZE_T }
            ];
            break;
        default:
            throw new Error( "mapray: unknown vtype: " + vtype );
        }

        return vinfo;
    }


    /**
     * 頂点データの要素数を取得
     *
     * @param vinfo - 頂点情報
     *
     * @return 頂点データの要素数
     */
    static numVertexComponents( vinfo: VertexInfo[] ): number
    {
        let num_compos = 0;

        for ( const item of vinfo ) {
            num_compos += item.size;
        }

        return num_compos;
    }


    /**
     * 型配列に変換
     *
     * {@link Mesh.ComponentType} の全要素型を扱う。
     *
     * @param array - 入力配列
     * @param ctype - 変換先の要素型
     *
     * @return 変換された配列
     */
    static toTypedArray( array: ArrayLike<number>,
                         ctype: Mesh.ComponentType ): Mesh.ComponentArray
    {
        switch ( ctype ) {
        case Mesh.ComponentType.BYTE:
            return (array instanceof Int8Array) ? array : new Int8Array( array );
        case Mesh.ComponentType.UNSIGNED_BYTE:
            return (array instanceof Uint8Array) ? array : new Uint8Array( array );
        case Mesh.ComponentType.SHORT:
            return (array instanceof Int16Array) ? array : new Int16Array( array );
        case Mesh.ComponentType.UNSIGNED_SHORT:
            return (array instanceof Uint16Array) ? array : new Uint16Array( array );
        case Mesh.ComponentType.INT:
            return (array instanceof Int32Array) ? array : new Int32Array( array );
        case Mesh.ComponentType.UNSIGNED_INT:
            return (array instanceof Uint32Array) ? array : new Uint32Array( array );
        case Mesh.ComponentType.FLOAT:
            return (array instanceof Float32Array) ? array : new Float32Array( array );
        default:
            throw new Error( "mapray: invalid component type: " + ctype );
        }
    }


    // VTYPE 列挙値
    private static readonly ENUM_VTYPE_P   = 0;
    private static readonly ENUM_VTYPE_PN  = 1;
    private static readonly ENUM_VTYPE_PT  = 2;
    private static readonly ENUM_VTYPE_PNT = 3;

    // 頂点属性名
    private static readonly ANAME_P = "a_position";
    private static readonly ANAME_N = "a_normal";
    private static readonly ANAME_T = "a_texcoord";

    // 要素のサイズ (要素数)
    private static readonly FSIZE_P = 3;
    private static readonly FSIZE_N = 3;
    private static readonly FSIZE_T = 2;

}


/**
 * インデックスの要素型からフォーマットを求める
 *
 * `UNSIGNED_INT` は 32 bit、`UNSIGNED_SHORT` は 16 bit。8 bit のインデックスは読み込む側が 16 bit へ広げてから渡す。
 *
 * @throws それ以外の型
 */
function toIndexFormat( type: Mesh.ComponentType ): RenderPassEncoder.IndexFormat
{
    switch ( type ) {
    case Mesh.ComponentType.UNSIGNED_INT:   return RenderPassEncoder.IndexFormat.UINT32;
    case Mesh.ComponentType.UNSIGNED_SHORT: return RenderPassEncoder.IndexFormat.UINT16;
    default:
        // 16 bit として読むと、壊れたインデックスのまま例外も無く描かれる
        throw new Error( `mapray: the index type ${type} is not supported; widen 8-bit indices to UNSIGNED_SHORT` );
    }
}


/** 描画モード mode で count 個のインデックス (または頂点) を描いたときの三角形の数 */
function triangleCount( mode: EncodableDrawMode, count: number ): number
{
    switch ( mode ) {
    case Mesh.DrawMode.TRIANGLES:      return Math.floor( count / 3 );
    case Mesh.DrawMode.TRIANGLE_STRIP: return Math.max( count - 2, 0 );
    default:                           return 0;
    }
}


/** 両方のバックエンドが描ける描画モード */
type EncodableDrawMode = Exclude<Mesh.DrawMode, Mesh.DrawMode.LINE_LOOP | Mesh.DrawMode.TRIANGLE_FAN>;


/** mode を {@link toEncodableTopology} が直さずに描けるか */
function isEncodableDrawMode( mode: Mesh.DrawMode ): mode is EncodableDrawMode
{
    return mode !== Mesh.DrawMode.LINE_LOOP && mode !== Mesh.DrawMode.TRIANGLE_FAN;
}


/** {@link toEncodableTopology} の結果 */
interface EncodableTopology {

    draw_mode:  EncodableDrawMode;
    index_data: IndexData | null;

    /** 作ったインデックスのバッファ。作らなかったときは null。呼び出し側が所有する */
    buffer: MeshBuffer | null;

}


/** 頂点数 num_vertices のメッシュのインデックスの型 */
function indexTypeFor( num_vertices: number ): Mesh.ComponentType
{
    return ( num_vertices < 65536 ) ? Mesh.ComponentType.UNSIGNED_SHORT : Mesh.ComponentType.UNSIGNED_INT;
}


/**
 * WebGPU に無い `LINE_LOOP`・`TRIANGLE_FAN` を、同じ線分・三角形を描くインデックス付きの `LINE_STRIP`・`TRIANGLES` へ直す
 *
 * `LINE_LOOP` は最初の頂点を最後にもう 1 回たどる。`TRIANGLE_FAN` の i 番目の三角形は GL と同じく頂点 0・i+1・i+2 で、
 * 表裏と最後の頂点 (GL のフラットシェーディングの基準) は変わらない。頂点は複製せず、インデックスだけを作る。
 * ほかの描画モードは `init` のまま返す。
 *
 * @throws Error
 * インデックスを持つ `LINE_LOOP`・`TRIANGLE_FAN` に {@link IndexOption.source} が無いとき
 */
function toEncodableTopology( glenv: GLEnv, init: Mesh.Initializer ): EncodableTopology
{
    const draw_mode = init.draw_mode;
    const    source = init.index_data;

    if ( isEncodableDrawMode( draw_mode ) ) {
        const index_data = source === null ? null : { mesh_buffer: source.buffer,
                                                      num_indices: source.num_indices,
                                                      type:        source.type,
                                                      byte_offset: source.byte_offset };
        return { draw_mode, index_data, buffer: null };
    }

    let vertices: ArrayLike<number>;
    if ( source === null ) {
        vertices = Array.from( { length: init.num_vertices }, ( _, i ) => i );
    }
    else if ( source.source === null ) {
        throw new Error( `mapray: the indices of a ${draw_mode} mesh need IndexOption.source to be rebuilt` );
    }
    else {
        vertices = readIndices( source.source, source.byte_offset, source.num_indices, source.type );
    }

    const n = vertices.length;
    const indices: number[] = [];
    if ( draw_mode === Mesh.DrawMode.LINE_LOOP ) {
        // GL は 1 頂点のループを描かない。0-0 の線分にすると点が出うる
        if ( n >= 2 ) {
            for ( let i = 0; i < n; ++i ) indices.push( vertices[i] );
            indices.push( vertices[0] );
        }
    }
    else {
        for ( let i = 0; i + 2 < n; ++i ) {
            indices.push( vertices[0], vertices[i + 1], vertices[i + 2] );
        }
    }

    const  type = indexTypeFor( init.num_vertices );
    const buffer = new MeshBuffer( glenv, InitHelper.toTypedArray( indices, type ), { target: MeshBuffer.Target.INDEX } );
    return {
        draw_mode: draw_mode === Mesh.DrawMode.LINE_LOOP ? Mesh.DrawMode.LINE_STRIP : Mesh.DrawMode.TRIANGLES,
        index_data: { mesh_buffer: buffer, num_indices: indices.length, type, byte_offset: 0 },
        buffer,
    };
}


/** `init` のバッファ (重複なし) */
function uniqueBuffers( init: Mesh.Initializer ): MeshBuffer[]
{
    const buffers = new Set<MeshBuffer>();
    if ( init.index_data !== null ) {
        buffers.add( init.index_data.buffer );
    }
    for ( const sad of init.attribute_data ) {
        buffers.add( sad.buffer );
    }
    return Array.from( buffers );
}


/** `source` の先頭から byte_offset バイトの位置にある、要素型 type のインデックス count 個 */
function readIndices( source: ArrayBuffer | ArrayBufferView, byte_offset: number, count: number, type: Mesh.ComponentType ): ArrayLike<number>
{
    const array = componentArrayType( type );
    const is_view = ArrayBuffer.isView( source );
    const  buffer = is_view ? source.buffer as ArrayBuffer : source;
    const   start = ( is_view ? source.byteOffset : 0 ) + byte_offset;
    // 型付き配列は要素の大きさに揃った位置からしか作れないので、複製して読む
    return new array( buffer.slice( start, start + count * array.BYTES_PER_ELEMENT ) );
}


/**
 * Initializer の a_position から境界球を計算
 *
 * 4 要素の a_position は先頭 3 要素を位置として読む。元データが無い、または a_position が 3・4 要素でない・範囲外・頂点数が 0 の配置なら undefined
 * (境界球を持たないメッシュはカリングされない)。
 */
function positionSphere( init: Mesh.Initializer ): Mesh.BoundingSphere | undefined
{
    const source = init.position_source;
    const  entry = init.attribute_data.find( e => e.id === "a_position" );
    const  count = init.num_vertices;
    if ( source === null || entry === undefined || !( entry.num_components === 3 || entry.num_components === 4 ) || !( count > 0 ) ) {
        return undefined;
    }

    const       reader = POSITION_READERS[entry.component_type];
    const        bytes = reader.array.BYTES_PER_ELEMENT;
    // glTF の正規化 SHORT の VEC3 は 4 成分に詰め直されて来る (先頭 3 成分が位置)
    const  byte_stride = entry.byte_stride || entry.num_components * bytes;
    // WebGL は属性の offset と stride が要素の大きさの倍数でないと描かない
    if ( entry.byte_offset % bytes !== 0 || byte_stride % bytes !== 0 ) {
        return undefined;
    }
    const      is_view = ArrayBuffer.isView( source );
    const       buffer = is_view ? source.buffer : source;
    const  byte_offset = ( is_view ? source.byteOffset : 0 ) + entry.byte_offset;
    const     byte_end = is_view ? source.byteOffset + source.byteLength : source.byteLength;
    const stride = byte_stride / bytes;
    const length = ( count - 1 ) * stride + 3;
    if ( byte_offset + length * bytes > byte_end ) {
        return undefined;
    }

    // 型付き配列は要素の大きさに揃った位置からしか作れないので、揃っていない view は複製して読む
    const raw = ( byte_offset % bytes === 0 ) ?
        new reader.array( buffer, byte_offset, length ) :
        new reader.array( new Uint8Array( buffer, byte_offset, length * bytes ).slice().buffer, 0, length );
    if ( !entry.normalized || reader.scale === 1 ) {
        return Mesh.computeBoundingSphere( raw, stride, 0, count );
    }

    // GPU が読む値 (符号付きは -1 で飽和する) に戻してから包む
    const decoded = new Float64Array( 3 * count );
    for ( let i = 0; i < count; ++i ) {
        for ( let c = 0; c < 3; ++c ) {
            const value = raw[i * stride + c] * reader.scale;
            decoded[3 * i + c] = reader.signed ? Math.max( value, -1 ) : value;
        }
    }
    return Mesh.computeBoundingSphere( decoded, 3, 0, count );
}


interface PositionReader {

    array: { new ( buffer: ArrayBufferLike, byte_offset: number, length: number ): ArrayLike<number>;
             readonly BYTES_PER_ELEMENT: number };

    /** 正規化整数を [-1, 1] / [0, 1] へ戻す係数 */
    scale: number;

    signed: boolean;

}


const POSITION_READERS: Record<Mesh.ComponentType, PositionReader> = {
    [Mesh.ComponentType.BYTE]:           { array: Int8Array,    scale: 1 / 127,        signed: true  },
    [Mesh.ComponentType.UNSIGNED_BYTE]:  { array: Uint8Array,   scale: 1 / 255,        signed: false },
    [Mesh.ComponentType.SHORT]:          { array: Int16Array,   scale: 1 / 32767,      signed: true  },
    [Mesh.ComponentType.UNSIGNED_SHORT]: { array: Uint16Array,  scale: 1 / 65535,      signed: false },
    [Mesh.ComponentType.INT]:            { array: Int32Array,   scale: 1 / 2147483647, signed: true  },
    [Mesh.ComponentType.UNSIGNED_INT]:   { array: Uint32Array,  scale: 1 / 4294967295, signed: false },
    [Mesh.ComponentType.FLOAT]:          { array: Float32Array, scale: 1,              signed: false },
};


/**
 * 点群の最小包含球 (Welzl の move-to-front 版)
 *
 * 再帰の深さは支持点の数 (最大 4) で抑えられる。
 * 丸めで支持点がわずかに外れても全点を含むよう、半径は最後に中心からの最遠距離で決め直す。
 */
function minimalEnclosingSphere( positions: ArrayLike<number>,
                                 stride: number,
                                 offset: number,
                                 count: number ): Mesh.BoundingSphere | undefined
{
    const pts = new Float64Array( 3 * Math.max( count, 0 ) );
    let n = 0;
    for ( let i = 0; i < count; ++i ) {
        const k = offset + i * stride;
        const x = positions[k], y = positions[k + 1], z = positions[k + 2];
        if ( Number.isFinite( x ) && Number.isFinite( y ) && Number.isFinite( z ) ) {
            pts[3 * n] = x; pts[3 * n + 1] = y; pts[3 * n + 2] = z;
            ++n;
        }
    }
    if ( n === 0 ) {
        return undefined;
    }

    // 入力順に依らず期待線形時間にするため乱順にする。同じ入力で同じ球になるよう種は固定する
    let seed = 0x2545f491;
    for ( let i = n - 1; i > 0; --i ) {
        seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
        const j = ( seed >>> 0 ) % ( i + 1 );
        for ( let c = 0; c < 3; ++c ) {
            const t = pts[3 * i + c]; pts[3 * i + c] = pts[3 * j + c]; pts[3 * j + c] = t;
        }
    }

    const next = new Int32Array( n );
    const prev = new Int32Array( n );
    for ( let i = 0; i < n; ++i ) {
        next[i] = i + 1;
        prev[i] = i - 1;
    }
    next[n - 1] = -1;

    const state: WelzlState = {
        pts, next, prev,
        head:    0,
        support: new Int32Array( 4 ),
        sp:      new Float64Array( 12 ),
        ball:    new Float64Array( 4 ),
        tmp:     new Float64Array( 3 ),
    };
    moveToFrontBall( state, -1, 0 );

    const [cx, cy, cz] = state.ball;
    let max_d2 = 0;
    for ( let i = 0; i < n; ++i ) {
        const dx = pts[3 * i] - cx, dy = pts[3 * i + 1] - cy, dz = pts[3 * i + 2] - cz;
        max_d2 = Math.max( max_d2, dx * dx + dy * dy + dz * dz );
    }

    return { center: GeoMath.createVector3( [cx, cy, cz] ), radius: Math.sqrt( max_d2 ) };
}


interface WelzlState {

    pts: Float64Array;

    /** 点の連結リスト (-1 が終端) */
    next: Int32Array;
    prev: Int32Array;
    head: number;

    support: Int32Array;
    sp: Float64Array;

    /** 現在の球 [cx, cy, cz, 半径の 2 乗]。空の球は半径の 2 乗が負 */
    ball: Float64Array;

    tmp: Float64Array;

}


/**
 * リスト先頭から end の手前までの点と支持点 ns 個を包み、支持点を境界に持つ最小球を state.ball に求める
 */
function moveToFrontBall( state: WelzlState, end: number, ns: number ): void
{
    setSupportBall( state, ns );
    if ( ns === 4 ) {
        return;
    }

    const { pts, ball } = state;
    let i = state.head;
    while ( i !== end ) {
        const following = state.next[i];
        const dx = pts[3 * i] - ball[0], dy = pts[3 * i + 1] - ball[1], dz = pts[3 * i + 2] - ball[2];
        if ( dx * dx + dy * dy + dz * dz > ball[3] * ( 1 + INSIDE_EPSILON ) ) {
            state.support[ns] = i;
            moveToFrontBall( state, i, ns + 1 );
            moveToFront( state, i );
        }
        i = following;
    }
}


function moveToFront( state: WelzlState, i: number ): void
{
    if ( state.head === i ) {
        return;
    }
    const { next, prev } = state;
    const p = prev[i], q = next[i];
    next[p] = q;
    if ( q !== -1 ) {
        prev[q] = p;
    }
    prev[i] = -1;
    next[i] = state.head;
    prev[state.head] = i;
    state.head = i;
}


/**
 * 支持点 ns 個を境界に持つ最小球を state.ball に設定
 *
 * 支持点がほぼ一直線 (3 点) またはほぼ同一平面 (4 点) で退化とみなしたときは、より少ない支持点の
 * 候補から全支持点を含む最小のものを選ぶ。丸めと許容誤差の境目で起きる。
 */
function setSupportBall( state: WelzlState, ns: number ): void
{
    const { pts, support, sp, ball, tmp } = state;

    if ( ns === 0 ) {
        ball[0] = ball[1] = ball[2] = 0;
        ball[3] = -1;
        return;
    }

    for ( let k = 0; k < ns; ++k ) {
        const i = support[k];
        sp[3 * k] = pts[3 * i]; sp[3 * k + 1] = pts[3 * i + 1]; sp[3 * k + 2] = pts[3 * i + 2];
    }

    let found: boolean;
    switch ( ns ) {
    case 1:  found = midpoint( sp, 0, 0, tmp ); break;
    case 2:  found = midpoint( sp, 0, 1, tmp ); break;
    case 3:  found = circumcircle( sp, 0, 1, 2, tmp ); break;
    default: found = circumsphere( sp, tmp ); break;
    }

    if ( found ) {
        ball[0] = tmp[0]; ball[1] = tmp[1]; ball[2] = tmp[2];
        ball[3] = maxSupportDistance2( sp, ns, tmp );
        return;
    }

    ball[3] = Infinity;
    for ( let a = 0; a < ns; ++a ) {
        for ( let b = a + 1; b < ns; ++b ) {
            midpoint( sp, a, b, tmp );
            takeSmaller( sp, ns, tmp, ball );
            if ( ns === 4 ) {
                for ( let c = b + 1; c < ns; ++c ) {
                    if ( circumcircle( sp, a, b, c, tmp ) ) {
                        takeSmaller( sp, ns, tmp, ball );
                    }
                }
            }
        }
    }
}


function takeSmaller( sp: Float64Array, ns: number, center: Float64Array, ball: Float64Array ): void
{
    const r2 = maxSupportDistance2( sp, ns, center );
    if ( r2 < ball[3] ) {
        ball[0] = center[0]; ball[1] = center[1]; ball[2] = center[2];
        ball[3] = r2;
    }
}


function maxSupportDistance2( sp: Float64Array, ns: number, center: Float64Array ): number
{
    let r2 = 0;
    for ( let k = 0; k < ns; ++k ) {
        const dx = sp[3 * k] - center[0], dy = sp[3 * k + 1] - center[1], dz = sp[3 * k + 2] - center[2];
        r2 = Math.max( r2, dx * dx + dy * dy + dz * dz );
    }
    return r2;
}


function midpoint( sp: Float64Array, a: number, b: number, out: Float64Array ): boolean
{
    for ( let c = 0; c < 3; ++c ) {
        out[c] = ( sp[3 * a + c] + sp[3 * b + c] ) / 2;
    }
    return true;
}


/**
 * 3 点 a, b, c を通る最小球 (外接円) の中心。3 点が一直線に近ければ false
 */
function circumcircle( sp: Float64Array, a: number, b: number, c: number, out: Float64Array ): boolean
{
    const ax = sp[3 * a], ay = sp[3 * a + 1], az = sp[3 * a + 2];
    const ux = sp[3 * b] - ax, uy = sp[3 * b + 1] - ay, uz = sp[3 * b + 2] - az;
    const vx = sp[3 * c] - ax, vy = sp[3 * c + 1] - ay, vz = sp[3 * c + 2] - az;
    const wx = uy * vz - uz * vy, wy = uz * vx - ux * vz, wz = ux * vy - uy * vx;

    const uu = ux * ux + uy * uy + uz * uz;
    const vv = vx * vx + vy * vy + vz * vz;
    const ww = wx * wx + wy * wy + wz * wz;
    if ( !( ww > DEGENERATE_EPSILON * uu * vv ) ) {
        return false;
    }

    // a からの中心 = (|u|² (v × w) + |v|² (w × u)) / (2 |w|²)
    const s = 1 / ( 2 * ww );
    out[0] = ax + s * ( uu * ( vy * wz - vz * wy ) + vv * ( wy * uz - wz * uy ) );
    out[1] = ay + s * ( uu * ( vz * wx - vx * wz ) + vv * ( wz * ux - wx * uz ) );
    out[2] = az + s * ( uu * ( vx * wy - vy * wx ) + vv * ( wx * uy - wy * ux ) );
    return true;
}


/**
 * 4 点を通る球の中心。4 点が同一平面に近ければ false
 */
function circumsphere( sp: Float64Array, out: Float64Array ): boolean
{
    const ax = sp[0], ay = sp[1], az = sp[2];
    const ux = sp[3] - ax, uy = sp[4]  - ay, uz = sp[5]  - az;
    const vx = sp[6] - ax, vy = sp[7]  - ay, vz = sp[8]  - az;
    const tx = sp[9] - ax, ty = sp[10] - ay, tz = sp[11] - az;

    const px = vy * tz - vz * ty, py = vz * tx - vx * tz, pz = vx * ty - vy * tx;
    const qx = ty * uz - tz * uy, qy = tz * ux - tx * uz, qz = tx * uy - ty * ux;
    const rx = uy * vz - uz * vy, ry = uz * vx - ux * vz, rz = ux * vy - uy * vx;

    const uu = ux * ux + uy * uy + uz * uz;
    const vv = vx * vx + vy * vy + vz * vz;
    const tt = tx * tx + ty * ty + tz * tz;
    const det = ux * px + uy * py + uz * pz;
    if ( !( det * det > DEGENERATE_EPSILON * uu * vv * tt ) ) {
        return false;
    }

    // a からの中心 = (|u|² (v × t) + |v|² (t × u) + |t|² (u × v)) / (2 u・(v × t))
    const s = 1 / ( 2 * det );
    out[0] = ax + s * ( uu * px + vv * qx + tt * rx );
    out[1] = ay + s * ( uu * py + vv * qy + tt * ry );
    out[2] = az + s * ( uu * pz + vv * qz + tt * rz );
    return true;
}


/** 球の内側とみなす半径の 2 乗の相対許容 (丸めで境界上の点を外と判定し、余計な支持点を積まないため) */
const INSIDE_EPSILON = 1e-12;

/** 支持点が退化しているとみなす、なす角の sin² (または体積比の 2 乗) */
const DEGENERATE_EPSILON = 1e-12;


export default Mesh;
