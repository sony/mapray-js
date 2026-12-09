import GeoMath, { Vector3, Vector4, Matrix } from "./GeoMath";
import GeoPoint from "./GeoPoint";
import Orientation from "./Orientation";
import AltitudeMode from "./AltitudeMode";
import Node from "./Node";
import Type from "./animation/Type";
import type EasyBindingBlock from "./animation/EasyBindingBlock";
import type Scene from "./Scene";
import type Viewer from "./Viewer";


/**
 * 地理座標のアンカーノード
 *
 * シーングラフの部分木を地理座標 (経緯度・高度) に固定するノードである。
 * world 行列は position を絶対高度化した点の MLOCS から GOCS への変換に
 * orientation の回転と scale を合成したもので、親ノードの変換に依存しない。
 * 配下のノードはこの点を原点とするローカル直交座標系 (単位メートル) に配置する。
 *
 * world 行列の式に局所変換の項が無いため、Node から継承する setLocal 系の
 * メソッドはすべて Error をスローする。また、アンカーの子孫に別のアンカーを
 * 入れることはできない。
 *
 * アニメーション可能パラメータ ({@link mapray.ModelEntity} と同じ読み方)
 *
 * | Name        | Type    | 値 |
 * | ----------- | ------- | -- |
 * | position    | vector3 | 経度・緯度 (度)・高度 (m)。{@link setPosition} に渡す |
 * | orientation | vector3 | heading・tilt・roll (度)。{@link setOrientation} に渡す |
 * | scale       | vector3 | XYZ 各軸の倍率。{@link setScale} に渡す |
 * | visible     | boolean | {@link mapray.Node.setVisible} に渡す |
 */
class GeospatialAnchor extends Node {

    /** @internal */
    static override readonly CLASS_NAME: string = "GeospatialAnchor";


    private readonly _position: GeoPoint;

    private readonly _orientation: Orientation;

    private readonly _scale: Vector3;

    private _altitude_mode: AltitudeMode;

    // 高度モードが CLAMP / RELATIVE のときの position 直下の標高 (単位メートル)
    private _elevation: number;


    /**
     * 経緯度 (0, 0)・高度 0・方向とスケールが単位・高度モード ABSOLUTE の
     * アンカーを生成する。
     */
    constructor()
    {
        super();
        this._position = new GeoPoint( 0, 0, 0 );
        this._orientation = new Orientation( 0, 0, 0 );
        this._scale = GeoMath.createVector3( [1, 1, 1] );
        this._altitude_mode = AltitudeMode.ABSOLUTE;
        this._elevation = 0;
    }


    /** @internal */
    protected override _addPlacementAnimationEntries( block: EasyBindingBlock ): void
    {
        const vector3 = Type.find( "vector3" );

        const position_temp = new GeoPoint();
        block.addEntry( "position", [vector3], null, ( value: any ) => {
            position_temp.setFromArray( value );
            this.setPosition( position_temp );
        } );

        const orientation_temp = new Orientation();
        block.addEntry( "orientation", [vector3], null, ( value: any ) => {
            orientation_temp.heading = value[0];
            orientation_temp.tilt    = value[1];
            orientation_temp.roll    = value[2];
            this.setOrientation( orientation_temp );
        } );

        block.addEntry( "scale", [vector3], null, ( value: any ) => {
            this.setScale( value );
        } );
    }


    /**
     * 位置 (経緯度・高度) を取得する
     *
     * 内部の値のコピーを `dst` に書き込む (`dst` を変更してもアンカーの位置は変化しない。位置の変更には {@link setPosition} を使用する)。
     *
     * @param dst  結果を格納するオブジェクト
     * @return     `dst`
     */
    getPosition( dst: GeoPoint ): GeoPoint { return dst.assign( this._position ); }


    /**
     * 位置を設定する
     *
     * @param position  位置 (経緯度・高度)
     */
    setPosition( position: GeoPoint ): void
    {
        this._position.assign( position );
        this._markWorldDirty();
    }


    /**
     * 方向 (heading / tilt / roll、単位: 度) を取得する
     *
     * 内部の値のコピーを `dst` に書き込む (`dst` を変更してもアンカーの方向は変化しない。方向の変更には {@link setOrientation} を使用する)。
     *
     * @param dst  結果を格納するオブジェクト
     * @return     `dst`
     */
    getOrientation( dst: Orientation ): Orientation { return dst.assign( this._orientation ); }


    /**
     * 方向を設定する
     *
     * @param orientation  方向 (heading / tilt / roll、単位: 度)
     */
    setOrientation( orientation: Orientation ): void
    {
        this._orientation.assign( orientation );
        this._markWorldDirty();
    }


    /**
     * スケール (XYZ 各軸の倍率) を取得する
     *
     * 内部の値のコピーを `dst` に書き込む (`dst` を変更してもアンカーのスケールは変化しない。スケールの変更には {@link setScale} を使用する)。
     *
     * @param dst  結果を格納するベクトル
     * @return     `dst`
     */
    getScale( dst: Vector3 ): Vector3 { return GeoMath.copyVector3( this._scale, dst ); }


    /**
     * スケールを設定
     *
     * @param scale  XYZ 各軸の倍率
     */
    setScale( scale: Vector3 ): void
    {
        GeoMath.copyVector3( scale, this._scale );
        this._markWorldDirty();
    }


    /**
     * 高度モード
     */
    get altitude_mode(): AltitudeMode { return this._altitude_mode; }


    /**
     * 高度モードを設定
     *
     * @param mode  高度モード
     * @throws Error  `mode` が {@link AltitudeMode} の値でない場合 (高度モードは変わらない)
     */
    setAltitudeMode( mode: AltitudeMode ): void
    {
        if ( mode !== AltitudeMode.ABSOLUTE && mode !== AltitudeMode.RELATIVE && mode !== AltitudeMode.CLAMP ) {
            throw new Error( `[GeospatialAnchor] unknown altitude mode: ${mode}` );
        }
        if ( this._altitude_mode !== mode ) {
            this._altitude_mode = mode;
            this._markWorldDirty();
        }
    }


    /**
     * 未対応 (アンカーの world 行列は position / orientation / scale だけから
     * 決まり、局所変換の項を持たない)
     *
     * @throws Error  常にスローする
     */
    override setLocalPosition( _position: Vector3 ): void
    {
        throw new Error( "GeospatialAnchor does not support setLocalPosition" );
    }


    /**
     * 未対応 (アンカーの world 行列は position / orientation / scale だけから
     * 決まり、局所変換の項を持たない)
     *
     * @throws Error  常にスローする
     */
    override setLocalQuaternion( _quaternion: Vector4 ): void
    {
        throw new Error( "GeospatialAnchor does not support setLocalQuaternion" );
    }


    /**
     * 未対応 (アンカーの world 行列は position / orientation / scale だけから
     * 決まり、局所変換の項を持たない)
     *
     * @throws Error  常にスローする
     */
    override setLocalScale( _scale: Vector3 ): void
    {
        throw new Error( "GeospatialAnchor does not support setLocalScale" );
    }


    /**
     * 未対応 (アンカーの world 行列は position / orientation / scale だけから
     * 決まり、局所変換の項を持たない)
     *
     * @throws Error  常にスローする
     */
    override setLocalOrientation( _orientation: Orientation ): void
    {
        throw new Error( "GeospatialAnchor does not support setLocalOrientation" );
    }


    /**
     * 未対応 (アンカーの world 行列は position / orientation / scale だけから
     * 決まり、局所変換の項を持たない)
     *
     * @throws Error  常にスローする
     */
    override setLocalMatrix( _matrix: Matrix ): void
    {
        throw new Error( "GeospatialAnchor does not support setLocalMatrix" );
    }


    /**
     * clamp / relative の標高を再評価する
     *
     * 高度モードが CLAMP または RELATIVE のとき position 直下の標高を viewer
     * から取得し、前回の値と異なるときだけ world 行列を再計算対象にする。
     * ABSOLUTE のときは何もしない。
     *
     * @param viewer  標高の取得先
     * @internal
     */
    updateElevation( viewer: Viewer ): void
    {
        if ( this._altitude_mode === AltitudeMode.ABSOLUTE ) {
            return;
        }
        const elevation = viewer.getElevation( this._position );
        if ( elevation !== this._elevation ) {
            this._elevation = elevation;
            this._markWorldDirty();
        }
    }


    /** @internal */
    protected override _isGeospatialAnchor(): boolean
    {
        return true;
    }


    /** シーンのアンカー一覧に登録する (毎フレームの標高再評価用) @internal */
    override _setScene( scene: Scene | null ): void
    {
        if ( this._scene !== null ) {
            this._scene._removeAnchor( this );
        }
        super._setScene( scene );
        if ( scene !== null ) {
            scene._addAnchor( this );
        }
    }


    /**
     * アンカーの world 行列は親の変換に依存しない
     * @internal
     */
    protected override _needsWorldUpdate( _parent: Node | null ): boolean
    {
        return this._world_dirty;
    }


    /** @internal */
    protected override _computeWorldMatrix( _parent: Node | null ): void
    {
        ABSOLUTE_POSITION.assign( this._position );
        ABSOLUTE_POSITION.altitude = this._absoluteAltitude();
        ABSOLUTE_POSITION.getMlocsToGocsMatrix( MLOCS_TO_GOCS );
        this._orientation.getTransformMatrix( this._scale, ROTATION_SCALE );
        GeoMath.mul_AA( MLOCS_TO_GOCS, ROTATION_SCALE, this._world_matrix );
    }


    /** 高度モードを適用した絶対高度 */
    private _absoluteAltitude(): number
    {
        switch ( this._altitude_mode ) {
        case AltitudeMode.CLAMP:    return this._elevation;
        case AltitudeMode.RELATIVE: return this._elevation + this._position.altitude;
        default:                    return this._position.altitude;
        }
    }

}


// _computeWorldMatrix 用の一時領域 (同期処理間で共有できる)
const ABSOLUTE_POSITION = new GeoPoint();

const MLOCS_TO_GOCS = GeoMath.createMatrix();

const ROTATION_SCALE = GeoMath.createMatrix();


export default GeospatialAnchor;
