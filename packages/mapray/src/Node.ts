import GeoMath, { Vector3, Vector4, Matrix } from "./GeoMath";
import Orientation from "./Orientation";
import BindingBlock from "./animation/BindingBlock";
import EasyBindingBlock from "./animation/EasyBindingBlock";
import Type from "./animation/Type";
import AnimUtil from "./animation/AnimUtil";
import Curve from "./animation/Curve";
import type Scene from "./Scene";
import type GLEnv from "./GLEnv";
import type Mesh from "./Mesh";
import type { Renderable, PipelineCheckPart } from "./MeshNode";
import type Light from "./Light";
import { MaprayError, LogCode, LogLevel, LogSource, markOnce, forgetOnce } from "./MaprayError";


/**
 * シーングラフのノード
 *
 * 平行移動 (position)・回転 (quaternion)・スケール (scale) の TRS で局所変換を
 * 保持し、親子関係で木を構成する。ノードの world 行列は根から局所変換を合成した
 * GOCS への変換である。{@link mapray.Scene.addNode} でシーンに接続した木でのみ
 * {@link getWorldMatrix} を使用できる。
 *
 * アニメーション可能パラメータ
 *
 * | Name        | Type              |
 * | ----------- | ----------------- |
 * | position    | vector3           |
 * | orientation | vector3, vector4  |
 * | scale       | vector3           |
 * | visible     | boolean           |
 */
class Node {

    private _name: string;

    private _visible: boolean;

    private _parent: Node | null;

    private readonly _children: Node[];

    /**
     * 接続先のシーン (未接続は null)
     * @internal
     */
    _scene: Scene | null;

    /**
     * 部分木 (自身を含む) に含まれる Light の数 (ライトグリッドの dirty 判定用)
     * @internal
     */
    _light_count: number;

    private readonly _local_position: Vector3;

    private readonly _local_quaternion: Vector4;

    private readonly _local_scale: Vector3;

    private readonly _local_matrix: Matrix;

    private _local_dirty: boolean;

    /**
     * world 行列のキャッシュ (dirty でないとき有効)
     * @internal
     */
    protected readonly _world_matrix: Matrix;
    private _world_mirrored: boolean = false;

    /** @internal */
    protected _world_dirty: boolean;

    // 子が「親の world が変わったか」を判定するための世代番号
    private _world_version: number;

    private _parent_world_version: number;

    /** @internal */
    protected readonly _animation: EasyBindingBlock;

    private _bounds_margin: number;

    /**
     * 境界球に足すマージン (m)。{@link bounds_margin} が 0 以上の有限値でなければ 0
     * @internal
     */
    _bounds_margin_used: number;

    // 収集で求めた読み出し用の値。_record_scene_id と _record_serial が接続先のシーンの scene_id・collect_serial と同じときだけ有効
    private _record_scene_id: number;
    private _record_serial: number;
    private _record_bounds: Mesh.BoundingSphere | null;
    private _record_has_bounds: boolean;
    private _record_screen_error: number;

    /**
     * 直前の収集でのビューのマスク (`view_mask`)。収集で書く
     * @internal
     */
    _record_view_mask: number;


    /**
     * 無名 (name が空文字列)・単位変換・可視のノードを生成する。
     */
    constructor()
    {
        this._name = "";
        this._visible = true;
        this._parent = null;
        this._children = [];
        this._scene = null;
        this._light_count = 0;

        this._local_position = GeoMath.createVector3();
        this._local_quaternion = GeoMath.createVector4( [0, 0, 0, 1] );
        this._local_scale = GeoMath.createVector3( [1, 1, 1] );

        this._local_matrix = GeoMath.setIdentity( GeoMath.createMatrix() );
        this._local_dirty = false;

        this._world_matrix = GeoMath.createMatrix();
        this._world_dirty = true;
        this._world_version = 0;
        this._parent_world_version = -1;

        this._animation = new EasyBindingBlock();
        this._animation.addDescendantUnbinder( () => { this._unbindDescendantAnimations(); } );
        this._setupAnimationBindingBlock();

        this._bounds_margin = 0;
        this._bounds_margin_used = 0;
        this._record_scene_id = -1;
        this._record_serial = -1;
        this._record_bounds = null;
        this._record_has_bounds = false;
        this._record_screen_error = NaN;
        this._record_view_mask = 0;
    }


    /**
     * クラス名 ({@link class_name} と {@link isClass} が引く)
     * @internal
     */
    static readonly CLASS_NAME: string = "Node";


    /**
     * クラス名
     *
     * `"Node"`・`"MeshNode"`・`"SpotLight"` など、このノードのクラス名。アプリケーションが派生させたサブクラスでは、
     * 最も近い mapray 組み込みクラスの名前になる。文字列比較のため、複数の mapray インスタンスが読み込まれている環境でも比較できる。
     */
    get class_name(): string { return ( this.constructor as typeof Node ).CLASS_NAME; }


    /**
     * 指定したクラスまたはその派生クラスであるかを判定する
     *
     * 例えば {@link SkinnedMeshNode} は `"SkinnedMeshNode"`・`"MeshNode"`・`"Node"` のいずれに対しても `true` を返す。
     * アプリケーションが独自に派生させたサブクラス名に対しては `false` を返す ({@link class_name} と同様に mapray 組み込みクラスのみを判定対象とする)。
     *
     * @param name  クラス名 ({@link class_name} と同じ形式)
     */
    isClass( name: string ): boolean
    {
        for ( let proto = Object.getPrototypeOf( this ); proto !== Node.prototype; proto = Object.getPrototypeOf( proto ) ) {
            if ( proto.constructor.CLASS_NAME === name ) return true;
        }
        return name === Node.CLASS_NAME;
    }


    /**
     * ノード名
     */
    get name(): string { return this._name; }


    /**
     * 子ノードの配列
     */
    get children(): ReadonlyArray<Node> { return this._children; }


    /**
     * 親ノード (ツリーのルートノードでは `null`)
     */
    get parent(): Node | null { return this._parent; }


    /**
     * 可視性フラグ
     *
     * `false` のとき、このノードおよびその子孫ノードは描画されない。
     */
    get visible(): boolean { return this._visible; }


    /**
     * ツリー全体での実効可視性を取得する
     *
     * ルートからこのノードまでのすべての {@link visible} の論理積である。祖先をたどって計算する。
     */
    getWorldVisible(): boolean
    {
        return this._visible && ( this._parent === null || this._parent.getWorldVisible() );
    }


    /**
     * アニメーションパラメータ設定
     */
    get animation(): BindingBlock { return this._animation; }


    /**
     * 直前のフレーム収集時点におけるワールド座標系 (GOCS) でのバウンディングスフィア
     *
     * {@link MeshNode} はメッシュのバウンディングスフィアをワールド行列で変換した球に {@link bounds_margin} を加算したもの、
     * {@link InstancedMeshNode} は全インスタンスを包含する球にマージン (各レベルの {@link InstancedMeshNode.Level.bounds_margin} の最大値を含む) を加算したもの
     * (配置データで指定したインスタンスは位置のバウンディングボックスから算出するため、変換行列で指定した場合より大きくなることがある)、
     * {@link LodNode} は全レベルの可視サブツリー内のメッシュを包含する球 (自身および子孫のマージンを含む) を返す。
     * バウンディングスフィアを持たないノード (それ以外のノード、バウンディングスフィアのないメッシュ、{@link SkinnedMeshNode} やモーフターゲット付き MeshNode など
     * 視錐台カリングを行わない MeshNode、インスタンス数が 0・バウンディングスフィアのないメッシュを持つパーツ・マージン 0 で頂点フックを持つパーツを含む InstancedMeshNode) および
     * 直前のフレーム収集でトラバースされなかったノード (非表示のサブツリー、選択されなかった {@link LodNode} のレベル) では `undefined` となる。
     *
     * @internal
     */
    get bounds(): Readonly<Node.BoundingSphere> | undefined
    {
        return ( this._isRecorded() && this._record_has_bounds ) ? this._record_bounds as Mesh.BoundingSphere : undefined;
    }


    /**
     * 直前のフレーム収集時点におけるスクリーン空間誤差 ρ (Pixels、描画バッファのピクセル単位)
     *
     * バウンディングスフィア中心までの距離から半径を引いた距離を D (m)、幾何誤差を δ (m)、カメラの焦点距離を K (Pixels) として
     * `ρ = δ · K / max( D, near )` で算出される (カメラがバウンディングスフィアの内部にある場合は `+Infinity`)。
     * {@link LodNode} は選択されたレベルの幾何誤差 δ にワールド行列の最大軸スケールを乗じた値を、それ以外のノードはバウンディングスフィアの半径を δ とする (投影半径のピクセル数に相当)。
     * `bounds` が `undefined` の場合 ({@link SkinnedMeshNode} など) は `NaN` を返す。
     *
     * @internal
     */
    get screen_error(): number
    {
        return ( this._isRecorded() && this._record_has_bounds ) ? this._record_screen_error : NaN;
    }


    /**
     * 直前のフレーム収集時点で可視判定されたビューのビットマスク
     *
     * bit 0 はメインカメラ、bit `1 + i` はシャドウカスケード `i` を表す ({@link SkinnedMeshNode} など視錐台カリングを行わないノードは全ビットが 1 になる)。
     * {@link MeshNode} は描画対象のビューマスク ({@link LodNode} の管理外であり、かつ投影半径が {@link Scene.lod_factor} のカリング閾値以下の場合は 0)、
     * {@link InstancedMeshNode} は描画対象インスタンスのビューマスクのビット論理和 (シャドウを落とさないパーツの分は bit 0 のみ)、{@link LodNode} は `bounds` のビューマスクとなる。
     * それ以外のノード、バウンディングスフィアを持たない {@link LodNode}、描画対象を生成しなかったノード、および直前のフレーム収集でトラバースされなかったノードは 0 を返す。
     *
     * @internal
     */
    get view_mask(): number
    {
        return this._isRecorded() ? this._record_view_mask : 0;
    }


    /**
     * バウンディングスフィアの半径に加算するマージン (単位: メートル、0 以上、既定値: 0)
     *
     * 自身のマージンが直接適用されるのは {@link MeshNode}・{@link InstancedMeshNode}・{@link LodNode} であり、単体の `Node` に設定したマージンは効果を持たない。
     * {@link setBoundsMargin} に渡した値をそのまま返す (0 以上の有限値でないときはマージン 0 として扱う)。
     *
     * @see {@link setBoundsMargin}
     */
    get bounds_margin(): number { return this._bounds_margin; }


    /**
     * ノード名を設定する
     *
     * @param name  ノード名
     */
    setName( name: string ): void
    {
        this._name = name;
    }


    /**
     * 可視性フラグを設定する
     *
     * @param visible  可視性フラグ
     */
    setVisible( visible: boolean ): void
    {
        if ( this._visible !== visible && this._light_count > 0 && this._scene !== null ) {
            // 可視性はライトの実効的な追加/削除 (収集対象の変化)
            this._scene._bumpLightVersion();
        }
        if ( this._visible !== visible ) this._markTreeChanged();
        this._visible = visible;
    }


    /**
     * バウンディングスフィアの半径に加算するマージンを設定する
     *
     * 視錐台カリング・`bounds`・`view_mask`・`screen_error` に使用するバウンディングスフィアの半径を `meters` だけ拡張する。
     * 頂点変位を行う {@link MaterialHook} を持つ {@link MeshNode} や {@link InstancedMeshNode} (いずれかのパーツが頂点フックを持つ場合) は、マージンが 0 のときは
     * 頂点変位の範囲が不明なため視錐台カリングを行わず常に描画し、正の値を設定したときはその値を頂点の最大変位量とみなして
     * マージンを加算したバウンディングスフィアで視錐台カリングを行う。{@link InstancedMeshNode} ではグループ全体のバウンディングスフィアと各インスタンスの球 (LOD 選択用の球を含む) の双方にマージンを加算し、
     * {@link LodNode} では LOD 判定用のバウンディングスフィアに自身のマージンを加算する。
     * モーフターゲットを持つメッシュおよび {@link SkinnedMeshNode} はマージンの値にかかわらず視錐台カリングを行わない。単体の `Node` やライトノードには影響しない。
     * 次回のフレーム収集から反映される。値はそのまま保持し、0 以上の有限値でない値はマージン 0 として扱う。
     *
     * @param meters  マージン (単位: メートル、0 以上の有限値)
     *
     * @throws TypeError  `meters` が数値でない場合
     */
    setBoundsMargin( meters: number ): void
    {
        if ( typeof meters !== "number" ) {
            throw new TypeError( "Node.setBoundsMargin: meters must be a number" );
        }
        this._bounds_margin = meters;
        this._bounds_margin_used = ( Number.isFinite( meters ) && meters >= 0 ) ? meters : 0;
    }


    /**
     * 局所変換の平行移動成分を設定
     *
     * 渡された値をそのまま保持する ({@link getLocalPosition} はその値を返す)。NaN・無限大の成分は
     * 局所変換の計算では 0 として扱い、{@link Viewer.addEventListenerForLog} に `invalid_value` の warning を 1 回出す。
     *
     * @param position  親ノードの座標系での平行移動 (単位メートル、有限の値)
     */
    setLocalPosition( position: Vector3 ): void
    {
        GeoMath.copyVector3( position, this._local_position );
        this._markLocalDirty();
    }


    /**
     * 局所変換の回転成分を設定
     *
     * 渡された値をそのまま保持し ({@link getLocalQuaternion} はその値を返す)、局所変換の計算では
     * 正規化して使う。長さが 0 か、成分に NaN・無限大を含む四元数は回転にできないので、
     * 計算では回転なしとして扱い、{@link Viewer.addEventListenerForLog} に `invalid_value` の warning を 1 回出す。
     *
     * @param quaternion  回転を表す四元数 (長さが 0 でない有限の値)
     */
    setLocalQuaternion( quaternion: Vector4 ): void
    {
        GeoMath.copyVector4( quaternion, this._local_quaternion );
        this._markLocalDirty();
    }


    /**
     * 局所変換のスケール成分を設定
     *
     * 渡された値をそのまま保持する ({@link getLocalScale} はその値を返す)。NaN・無限大の成分は
     * 局所変換の計算では 1 として扱い、{@link Viewer.addEventListenerForLog} に `invalid_value` の warning を 1 回出す。
     * 0 (潰れる) と負の値 (鏡像) はそのまま使う。
     *
     * 軸ごとに倍率の違う非一様スケールでは、法線も同じ行列で変換するためライティングの法線が歪み、陰影が形に合わなくなる
     * (たとえば八面体を `[ 1, 2, 1 ]` に引き伸ばすと、斜めの面が、同じ形を正しい法線で作ったメッシュより暗く描かれる)。
     * 陰影を正しく出すには、形自体を作り直したメッシュを使う。一様スケールではこの影響はない。
     *
     * @param scale  XYZ 各軸の倍率 (有限の値)
     */
    setLocalScale( scale: Vector3 ): void
    {
        GeoMath.copyVector3( scale, this._local_scale );
        this._markLocalDirty();
    }


    /**
     * 局所変換の回転成分を方向表現で設定
     *
     * {@link setLocalQuaternion} の設定専用の便宜メソッドであり、orientation と
     * 同じ回転の四元数に変換して保持する。
     *
     * @param orientation  方向 (heading / tilt / roll、単位度)
     */
    setLocalOrientation( orientation: Orientation ): void
    {
        orientation.getTransformMatrix( UNIT_SCALE, TEMP_MATRIX );
        GeoMath.matrix_to_quat( TEMP_MATRIX, this._local_quaternion );
        this._markLocalDirty();
    }


    /**
     * 局所変換を行列で設定
     *
     * matrix を平行移動・回転・スケールに分解して保持する。glTF 2.0 の node.matrix
     * と同じく TRS に分解可能な行列だけを受け付け、せん断 (shear) を含む行列は
     * 拒否する。
     *
     * @param matrix  局所変換行列 (TRS に分解可能であること)
     *
     * @throws Error  matrix が TRS に分解できないとき (せん断を含むなど)
     */
    setLocalMatrix( matrix: Matrix ): void
    {
        // 最下行が [0, 0, 0, 1] でない行列は TRS で表せない
        if ( Math.abs( matrix[ 3] ) >= 1e-9 ||
             Math.abs( matrix[ 7] ) >= 1e-9 ||
             Math.abs( matrix[11] ) >= 1e-9 ||
             Math.abs( matrix[15] - 1 ) >= 1e-9 ) {
            throw new Error( "matrix is not a TRS transform" );
        }

        let    sx = Math.hypot( matrix[0], matrix[1], matrix[ 2] );
        const  sy = Math.hypot( matrix[4], matrix[5], matrix[ 6] );
        const  sz = Math.hypot( matrix[8], matrix[9], matrix[10] );
        if ( sx === 0 || sy === 0 || sz === 0 ) {
            throw new Error( "matrix has a zero scale axis" );
        }

        // 鏡映 (行列式が負) は X 軸の負スケールとして分解する
        if ( determinant3( matrix ) < 0 ) {
            sx = -sx;
        }

        const rot = TEMP_MATRIX;
        GeoMath.setIdentity( rot );
        for ( let i = 0; i < 3; ++i ) {
            rot[i]     = matrix[i]     / sx;
            rot[4 + i] = matrix[4 + i] / sy;
            rot[8 + i] = matrix[8 + i] / sz;
        }
        if ( !isOrthogonalRotation( rot ) ) {
            throw new Error( "matrix contains shear" );
        }

        this._local_position[0] = matrix[12];
        this._local_position[1] = matrix[13];
        this._local_position[2] = matrix[14];
        this._local_scale[0] = sx;
        this._local_scale[1] = sy;
        this._local_scale[2] = sz;
        GeoMath.matrix_to_quat( rot, this._local_quaternion );
        this._markLocalDirty();
    }


    /**
     * 局所変換の平行移動成分を取得
     *
     * @param dst  結果を代入するオブジェクト
     * @return     dst
     */
    getLocalPosition( dst: Vector3 ): Vector3
    {
        return GeoMath.copyVector3( this._local_position, dst );
    }


    /**
     * 局所変換の回転成分を取得
     *
     * @param dst  結果を代入する四元数
     * @return     dst
     */
    getLocalQuaternion( dst: Vector4 ): Vector4
    {
        return GeoMath.copyVector4( this._local_quaternion, dst );
    }


    /**
     * 局所変換のスケール成分を取得
     *
     * @param dst  結果を代入するオブジェクト
     * @return     dst
     */
    getLocalScale( dst: Vector3 ): Vector3
    {
        return GeoMath.copyVector3( this._local_scale, dst );
    }


    /**
     * 局所変換行列を取得
     *
     * @param dst  結果を代入する行列
     * @return     dst
     */
    getLocalMatrix( dst: Matrix ): Matrix
    {
        return GeoMath.copyMatrix( this._updateLocalMatrix(), dst );
    }


    /**
     * world 行列を取得 (このノードの座標系から GOCS への変換)
     *
     * シーンに接続された木でのみ使用できる。
     *
     * @param dst  結果を代入する行列
     * @return     dst
     *
     * @throws Error  シーンに接続されていないとき
     */
    getWorldMatrix( dst: Matrix ): Matrix
    {
        if ( this._scene === null ) {
            throw new Error( "node is not connected to a Scene" );
        }
        this._resolveWorld();
        return GeoMath.copyMatrix( this._world_matrix, dst );
    }


    /**
     * 子ノードを追加
     *
     * node がすでに親を持つ場合は、その親から取り除いてから追加する。
     * 自分自身とその祖先、別のシーンに接続されたノード、別の Viewer の Scene が生成したメッシュを持つノード、
     * および描画するバックエンドの言語のソースが無い {@link mapray.MaterialHook} を持つノードを含む部分木は追加できない。
     * また {@link GeospatialAnchor} の子孫に別のアンカーを入れることはできない。
     *
     * @param node  追加するノード
     *
     * @throws Error  追加できないノードを与えたとき
     */
    addChild( node: Node ): void
    {
        // 祖先 (自分自身を含む) を子にすると木が循環する
        for ( let ancestor: Node | null = this; ancestor !== null; ancestor = ancestor._parent ) {
            if ( ancestor === node ) {
                throw new Error( "cannot add an ancestor of this node as a child" );
            }
        }
        if ( node._parent === null && node._scene !== null ) {
            throw new Error( "cannot reparent the root node of a Scene" );
        }
        if ( node._scene !== null && this._scene !== null && node._scene !== this._scene ) {
            throw new Error( "node belongs to another Scene" );
        }
        if ( this._scene !== null && node._scene !== this._scene ) {
            node._checkGLEnv( this._scene.glenv );
        }
        // アンカーの world 行列は地理座標だけで決まり、入れ子は意味を持たない
        if ( this._hasAnchorInPath() && node._containsAnchor() ) {
            throw new Error( "GeospatialAnchor cannot be placed under another GeospatialAnchor" );
        }

        if ( node._parent !== null ) {
            node._parent.removeChild( node );
        }
        node._parent = this;
        this._children.push( node );
        if ( node._light_count > 0 ) {
            for ( let a: Node | null = this; a !== null; a = a._parent ) {
                a._light_count += node._light_count;
            }
        }
        node._setScene( this._scene );
        node._world_dirty = true;
        this._markTreeChanged();
    }


    /**
     * 子ノードを削除
     *
     * 取り除かれた部分木はシーンから切り離される。
     *
     * node がこのノードの子でないときは何もしない。
     *
     * @param node  削除する子ノード
     */
    removeChild( node: Node ): void
    {
        const index = this._children.indexOf( node );
        if ( index === -1 ) {
            return;
        }
        this._children.splice( index, 1 );
        node._parent = null;
        if ( node._light_count > 0 ) {
            for ( let a: Node | null = this; a !== null; a = a._parent ) {
                a._light_count -= node._light_count;
            }
        }
        this._markTreeChanged();
        node._setScene( null );
        node._world_dirty = true;
    }


    /**
     * 部分木の world 行列を top-down に確定する (フレーム処理用)
     * @internal
     */
    updateWorldMatrices(): void
    {
        this._updateWorldRecur( this._parent );
    }


    /**
     * 可視の部分木から Renderable と Light を収集する (フレーム処理用)
     *
     * {@link visible} が false の部分木には入らない。lights が null のとき
     * ライトは収集しない (punctual "off")。
     * @internal
     */
    _collectRenderables( out: Renderable[], lights: Light[] | null ): void
    {
        if ( !this._visible ) {
            return;
        }
        for ( const child of this._children ) {
            child._collectRenderables( out, lights );
        }
    }


    /**
     * 今の収集で辿ったことを記録し、読み出し用の値を境界なし・マスク 0 に戻す
     * @internal
     */
    _beginRecord( scene: Scene ): void
    {
        this._record_scene_id = scene.scene_id;
        this._record_serial = scene.collect_serial;
        this._record_has_bounds = false;
        this._record_screen_error = NaN;
        this._record_view_mask = 0;
    }


    /**
     * 読み出し用の境界球 (GOCS、半径は余白込み) と画面誤差を記録する
     * @internal
     */
    _recordBounds( x: number, y: number, z: number, radius: number, screen_error: number ): void
    {
        let bounds = this._record_bounds;
        if ( bounds === null ) {
            bounds = this._record_bounds = { center: GeoMath.createVector3(), radius: 0 };
        }
        bounds.center[0] = x;
        bounds.center[1] = y;
        bounds.center[2] = z;
        bounds.radius = radius;
        this._record_has_bounds = true;
        this._record_screen_error = screen_error;
    }


    /**
     * 直前の収集で辿られたか (接続先のシーンの最後の収集で {@link _beginRecord} を呼ばれた)
     * @internal
     */
    _isRecorded(): boolean
    {
        return this._scene !== null && this._record_scene_id === this._scene.scene_id && this._record_serial === this._scene.collect_serial;
    }


    /**
     * 接続先のシーンで最後に辿られた収集の番号が serial ({@link Scene.collect_serial}) か (今の収集の {@link _beginRecord} 以降は今の番号しか持たないので、それより前に呼ぶ)
     * @internal
     */
    _isRecordedIn( serial: number ): boolean
    {
        return this._scene !== null && this._record_scene_id === this._scene.scene_id && this._record_serial === serial;
    }


    /**
     * world 行列 (GOCS への変換、参照)。{@link updateWorldMatrices} の後に有効
     * @internal
     */
    get world_matrix(): Matrix { return this._world_matrix; }


    /**
     * 部分木が glenv の Scene で描けるかを確かめる。描けないノードがあれば例外を投げる
     *
     * @throws Error  別の Viewer の Scene が生成したメッシュを持つノード、または glenv のバックエンドの言語のソースが無いマテリアルフックを持つノードがあるとき
     * @internal
     */
    _checkGLEnv( glenv: GLEnv ): void
    {
        for ( const child of this._children ) {
            child._checkGLEnv( glenv );
        }
    }


    /**
     * 主描画のディスクリプタを確かめる、フックを付けた描画物を out へ出す ({@link Scene.requestPipelineCheck})。子は辿らない
     * @internal
     */
    _pipelineCheckParts( _scene: Scene, _out: PipelineCheckPart[] ): void
    {
    }


    /**
     * 部分木に scene 参照を配る
     * @internal
     */
    _setScene( scene: Scene | null ): void
    {
        this._scene = scene;
        for ( const child of this._children ) {
            child._setScene( scene );
        }
    }


    private _markLocalDirty(): void
    {
        this._local_dirty = true;
        this._markWorldDirty();
    }


    /**
     * world 行列の再計算を予約する (子孫への伝播は解決時に世代番号で行う)
     * @internal
     */
    protected _markWorldDirty(): void
    {
        this._world_dirty = true;
        this._markTreeChanged();
        if ( this._light_count > 0 && this._scene !== null ) {
            // 部分木のライトが動くのでライトグリッドの再構築を要求する
            this._scene._bumpLightVersion();
        }
    }


    /**
     * 木の形・位置・描く物が変わったことを接続先のシーンに知らせる ({@link Scene.updateNodeFrame} が同じフレームでも収集し直す)
     * @internal
     */
    protected _markTreeChanged(): void
    {
        if ( this._scene !== null ) this._scene._bumpTreeVersion();
    }


    private _updateLocalMatrix(): Matrix
    {
        if ( this._local_dirty ) {
            const dst = this._local_matrix;
            const scale = this._finiteLocalVector( this._local_scale, 1, false );
            GeoMath.quat_to_matrix( scale, this._normalizedLocalQuaternion(), dst );
            const position = this._finiteLocalVector( this._local_position, 0, true );
            dst[12] = position[0];
            dst[13] = position[1];
            dst[14] = position[2];
            this._local_dirty = false;
        }
        return this._local_matrix;
    }


    /** 局所変換の計算に使う単位四元数。保持した値は正規化せずに残す (setLocalQuaternion の JSDoc) */
    private _normalizedLocalQuaternion(): Vector4
    {
        const q = this._local_quaternion;
        // length4 は 1e155 を超える成分の 2 乗で溢れるので hypot
        const len = Math.hypot( q[0], q[1], q[2], q[3] );
        if ( len > 0 && len < Infinity ) {
            // 回転に使える値に戻ったら、無効な値として通知済みの記録を消す。
            forgetOnce( this, QUATERNION_FEATURE );
            return GeoMath.scale4( 1 / len, q, TEMP_QUATERNION );
        }
        // 長さ 0 では 0 除算、NaN・無限大では成分が NaN になり、行列が NaN になって描かれない
        const scene = this._scene;
        if ( scene !== null && markOnce( this, QUATERNION_FEATURE ) ) {
            scene.log( new MaprayError( LogCode.INVALID_VALUE,
                "the local quaternion [" + Array.from( q ).join( ", " ) + "] of node '" + this._name
                + "' cannot be normalized into a rotation; no rotation is used instead",
                { level: LogLevel.WARNING, source: LogSource.RENDERING, feature: QUATERNION_FEATURE, target: this } ) );
        }
        return GeoMath.copyVector4( IDENTITY_QUATERNION, TEMP_QUATERNION );
    }


    /**
     * 局所変換の計算に使う平行移動・スケール。有限でない成分は行列を NaN にして描かれなくするので
     * fallback に置き換える (setLocalPosition / setLocalScale の JSDoc)
     */
    private _finiteLocalVector( v: Vector3, fallback: number, is_position: boolean ): Vector3
    {
        const feature = is_position ? "Node.setLocalPosition()" : "Node.setLocalScale()";
        if ( Number.isFinite( v[0] ) && Number.isFinite( v[1] ) && Number.isFinite( v[2] ) ) {
            // 全成分が有限に戻ったら、無効な値として通知済みの記録を消す。
            forgetOnce( this, feature );
            return v;
        }
        const scene = this._scene;
        if ( scene !== null && markOnce( this, feature ) ) {
            const what = is_position ? "position" : "scale";
            scene.log( new MaprayError( LogCode.INVALID_VALUE,
                "the local " + what + " [" + Array.from( v ).join( ", " ) + "] of node '" + this._name
                + "' is not finite; the non-finite components are replaced with " + fallback,
                { level: LogLevel.WARNING, source: LogSource.RENDERING, feature, target: this } ) );
        }
        const dst = is_position ? TEMP_POSITION : TEMP_SCALE;
        for ( let i = 0; i < 3; ++i ) {
            dst[i] = Number.isFinite( v[i] ) ? v[i] : fallback;
        }
        return dst;
    }


    /** 祖先を根まで解決してから自分の world 行列を確定する */
    private _resolveWorld(): void
    {
        if ( this._parent !== null ) {
            this._parent._resolveWorld();
        }
        this._refreshWorld( this._parent );
    }


    private _updateWorldRecur( parent: Node | null ): void
    {
        this._refreshWorld( parent );
        for ( const child of this._children ) {
            child._updateWorldRecur( this );
        }
    }


    /** 自分の world 行列が古ければ再計算する (parent の world は確定済みであること) */
    private _refreshWorld( parent: Node | null ): void
    {
        if ( !this._needsWorldUpdate( parent ) ) {
            return;
        }
        this._computeWorldMatrix( parent );
        this._world_mirrored = GeoMath.isMirrored( this._world_matrix );
        this._world_dirty = false;
        this._parent_world_version = ( parent !== null ) ? parent._world_version : -1;
        ++this._world_version;
    }


    /**
     * world 行列の再計算が必要か (アンカーは親に依存しないため上書きする)
     * @internal
     */
    protected _needsWorldUpdate( parent: Node | null ): boolean
    {
        return this._world_dirty ||
               ( parent !== null && this._parent_world_version !== parent._world_version );
    }


    /**
     * world 行列を計算して {@link _world_matrix} に書き込む
     * @internal
     */
    protected _computeWorldMatrix( parent: Node | null ): void
    {
        const local = this._updateLocalMatrix();
        if ( parent !== null ) {
            GeoMath.mul_AA( parent._world_matrix, local, this._world_matrix );
        }
        else {
            GeoMath.copyMatrix( local, this._world_matrix );
        }
    }


    /**
     * world 行列が鏡像か (負のスケールが奇数回)
     * @internal
     */
    get world_mirrored(): boolean { return this._world_mirrored; }


    /**
     * world 行列を求め直すたびに増える番号 (値が同じなら world 行列は変わっていない)
     * @internal
     */
    get world_version(): number { return this._world_version; }


    /**
     * {@link GeospatialAnchor} の入れ子禁止の判定用 (アンカーだけが true を返す)
     * @internal
     */
    protected _isGeospatialAnchor(): boolean
    {
        return false;
    }


    /**
     * ピック位置 (GOCS) に対応するインスタンス番号 (InstancedMeshNode だけが値を返す)
     * @internal
     */
    _pickInstance( _position: Vector3 ): number | undefined
    {
        return undefined;
    }


    private _hasAnchorInPath(): boolean
    {
        for ( let node: Node | null = this; node !== null; node = node._parent ) {
            if ( node._isGeospatialAnchor() ) {
                return true;
            }
        }
        return false;
    }


    private _containsAnchor(): boolean
    {
        if ( this._isGeospatialAnchor() ) {
            return true;
        }
        return this._children.some( child => child._containsAnchor() );
    }


    /**
     * アニメーションの BindingBlock を初期化
     */
    private _setupAnimationBindingBlock(): void
    {
        const block = this._animation;

        this._addPlacementAnimationEntries( block );

        // パラメータ名: visible
        // パラメータ型: boolean
        block.addEntry( "visible", [Type.find( "boolean" )], null, ( value: any ) => {
            this.setVisible( value );
        } );
    }


    /**
     * アニメーションのパラメータ position・orientation・scale を登録する。コンストラクタから呼ぶ
     * @internal
     */
    protected _addPlacementAnimationEntries( block: EasyBindingBlock ): void
    {
        const vector3 = Type.find( "vector3" );
        const vector4 = Type.find( "vector4" );

        // パラメータ名: position
        // パラメータ型: vector3
        //   局所変換の平行移動 (単位メートル)
        block.addEntry( "position", [vector3], null, ( value: any ) => {
            this.setLocalPosition( value );
        } );

        // パラメータ名: orientation
        // パラメータ型: vector3 | vector4
        //   型が vector3 のとき、要素が heading, tilt, roll (度) 順であると解釈
        //   型が vector4 のとき四元数
        const orientation_temp = new Orientation();
        let   orientation_type: Type | null;

        const orientation_tsolver = ( curve: Curve ) => {
            orientation_type = AnimUtil.findFirstTypeSupported( curve, [vector3, vector4] );
            if ( !orientation_type ) {
                throw new Error( "could not find type of orientation." );
            }
            return orientation_type;
        };

        block.addEntry( "orientation", [vector3, vector4], orientation_tsolver, ( value: any ) => {
            if ( orientation_type === vector4 ) {
                this.setLocalQuaternion( value );
            }
            else { // orientation_type === vector3
                orientation_temp.heading = value[0];
                orientation_temp.tilt    = value[1];
                orientation_temp.roll    = value[2];
                this.setLocalOrientation( orientation_temp );
            }
        } );

        // パラメータ名: scale
        // パラメータ型: vector3
        block.addEntry( "scale", [vector3], null, ( value: any ) => {
            this.setLocalScale( value );
        } );
    }


    private _unbindDescendantAnimations(): void
    {
        for ( const child of this._children ) {
            child.animation.unbindAllRecursively();
        }
    }

}


// setLocalOrientation / setLocalMatrix / 局所行列の計算用の一時領域 (同期処理間で共有できる)
const TEMP_MATRIX = GeoMath.createMatrix();
const TEMP_QUATERNION = GeoMath.createVector4();
const TEMP_POSITION = GeoMath.createVector3();
const TEMP_SCALE = GeoMath.createVector3();
const IDENTITY_QUATERNION = GeoMath.createVector4( [0, 0, 0, 1] );

const UNIT_SCALE: Vector3 = GeoMath.createVector3( [1, 1, 1] );

const QUATERNION_FEATURE = "Node.setLocalQuaternion()";


/** 3x3 部分の行列式 */
function determinant3( m: Matrix ): number
{
    return m[0] * ( m[5] * m[10] - m[6] * m[9] )
         - m[4] * ( m[1] * m[10] - m[2] * m[9] )
         + m[8] * ( m[1] * m[6]  - m[2] * m[5] );
}


/** 正規化した各列が直交するか (直交しなければ、せん断を含む) */
function isOrthogonalRotation( m: Matrix ): boolean
{
    const d01 = m[0] * m[4] + m[1] * m[5] + m[2] * m[6];
    const d12 = m[4] * m[8] + m[5] * m[9] + m[6] * m[10];
    const d20 = m[8] * m[0] + m[9] * m[1] + m[10] * m[2];
    const eps = 1e-5;
    return Math.abs( d01 ) < eps && Math.abs( d12 ) < eps && Math.abs( d20 ) < eps;
}


namespace Node {


/**
 * `Node.bounds` が返すバウンディングスフィア
 *
 * 値は次回のフレーム収集まで有効であり、シーンの収集ごとに更新される。
 *
 * @internal
 */
export interface BoundingSphere {

    /** 中心座標 (GOCS、単位: メートル) */
    readonly center: Readonly<Vector3>;

    /** 半径 (単位: メートル) */
    readonly radius: number;

}


} // namespace Node


export default Node;
