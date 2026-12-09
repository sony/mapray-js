import GeoMath, { Matrix } from "./GeoMath";
import Node from "./Node";
import Type from "./animation/Type";
import type BindingBlock from "./animation/BindingBlock";


/**
 * 透視投影カメラを配置するノード
 *
 * glTF の camera (perspective) に対応する。カメラはローカル空間の原点から −Z 方向を向き、+Y が上方向、+X が右方向となる。
 * このノード自体は描画対象にならない。{@link getViewToGocs} および {@link getFov} の値を
 * {@link mapray.Camera} に設定することで、このノードの視点からレンダリングできる。
 *
 * ```ts
 * camera_node.getViewToGocs( viewer.camera.view_to_gocs );
 * viewer.camera.fov  = camera_node.getFov( canvas.width / canvas.height );
 * viewer.camera.near = camera_node.near;
 * viewer.camera.far  = Math.min( camera_node.far, far_limit );  // far は Infinity の場合がある
 * ```
 */
class CameraNode extends Node {

    /** @internal */
    static override readonly CLASS_NAME: string = "CameraNode";


    private _vertical_fov: number;

    private _aspect_ratio: number | undefined;

    private _near: number;

    private _far: number;


    /**
     * 既定値 (`vertical_fov`: 46 度、`aspect_ratio`: `undefined`、`near`: 1、`far`: `Infinity`) のカメラノードを生成する。
     */
    constructor()
    {
        super();
        this._vertical_fov = 46;
        this._aspect_ratio = undefined;
        this._near = 1;
        this._far = Infinity;
        const number = Type.find( "number" );
        // 公開の setter と同じく、範囲外の値もそのまま保持する。near と far は別チャネルで更新されるので個別に設定する
        this._animation.addEntry( "vertical_fov", [number], null, ( value: any ) => { this._vertical_fov = value; } );
        this._animation.addEntry( "aspect_ratio", [number], null, ( value: any ) => { this._aspect_ratio = value; } );
        this._animation.addEntry( "near",         [number], null, ( value: any ) => { this._near = value; } );
        this._animation.addEntry( "far",          [number], null, ( value: any ) => { this._far = value; } );
    }


    /**
     * アニメーションパラメータ設定
     *
     * {@link mapray.Node.animation} の `position` / `orientation` / `scale` / `visible` に加え、
     * `vertical_fov` (number、度)、`aspect_ratio` (number)、`near` (number、メートル)、`far` (number、メートル) を公開する。
     * 公開の setter と同じく、範囲外の値も検査せずにそのまま保持する。
     * `near` と `far` はアニメーションチャネルごとに個別に設定される。
     */
    override get animation(): BindingBlock { return this._animation; }


    /**
     * 垂直画角 (単位: 度、既定値: 46)
     */
    get vertical_fov(): number { return this._vertical_fov; }


    /**
     * 垂直画角を設定する
     *
     * @param degree  垂直画角 (単位: 度、0 より大きく 180 未満。範囲外の値も検査せず、そのまま保持する)
     */
    setVerticalFov( degree: number ): void
    {
        this._vertical_fov = degree;
    }


    /**
     * glTF カメラに記録された想定アスペクト比 (幅 / 高さ、既定値: `undefined`)
     *
     * glTF の `camera.perspective.aspectRatio` を保持する (未指定時は `undefined`)。
     * {@link mapray.Camera} は常に描画先キャンバスの実寸比 (`canvas.width / canvas.height`) で正方画素投影を行うため、
     * {@link getFov} はこのプロパティではなく引数 `aspect` の描画先アスペクト比を用いて垂直画角 {@link vertical_fov} を維持する対角画角へ換算する。
     * アプリケーション側でビューポートを `aspect_ratio` に合わせてレターボックス表示・リサイズする場合などにこの値を参照できる。
     */
    get aspect_ratio(): number | undefined { return this._aspect_ratio; }


    /**
     * 想定する画面のアスペクト比を設定する
     *
     * @param ratio  アスペクト比 (幅 / 高さ。0 より大きい値、または `undefined`。範囲外の値も検査せず、そのまま保持する)
     */
    setAspectRatio( ratio: number | undefined ): void
    {
        this._aspect_ratio = ratio;
    }


    /**
     * ニアクリップ平面までの距離 (単位: メートル、既定値: 1。ノードのスケールは適用されない)
     */
    get near(): number { return this._near; }


    /**
     * ファークリップ平面までの距離 (単位: メートル、既定値: `Infinity`。ノードのスケールは適用されない)
     *
     * `Infinity` の場合は無限遠透視投影を表す。{@link mapray.Camera.far} には有限値が必要なため、設定時に適切な上限値でクランプすること。
     */
    get far(): number { return this._far; }


    /**
     * ニア・ファークリップ平面までの距離を設定する
     *
     * 範囲外の値も検査せず、そのまま保持する。
     *
     * @param near  ニアクリップ平面までの距離 (単位: メートル、0 より大きい値)
     * @param far   ファークリップ平面までの距離 (単位: メートル、`near` より大きい値、または `Infinity`)
     */
    setClipDistances( near: number, far: number ): void
    {
        this._near = near;
        this._far = far;
    }


    /**
     * 視点空間から GOCS への変換行列を取得する
     *
     * ワールド行列からスケール成分を除去した回転・平行移動行列を算出し、{@link mapray.Camera.view_to_gocs} にそのまま設定できる形式で返す。
     * 視線方向 (−Z) はワールド行列の向きを維持し、上方向 (+Y) と右方向 (+X) は直交化される。
     * シーンに接続されたノードツリーでのみ使用できる。ワールド行列が反転変換 (負のスケールが奇数軸) を含む場合は glTF 仕様上も未定義であり、右手系の回転行列を返す。
     *
     * @param dst  結果を格納する行列
     * @return     `dst`
     *
     * @throws Error  シーンに接続されていない場合
     */
    getViewToGocs( dst: Matrix ): Matrix
    {
        this.getWorldMatrix( dst );

        // 親の非一様スケールと子の回転が重なると列が直交しないので、列の正規化だけでは回転にならない
        const lz = Math.hypot( dst[8], dst[9], dst[10] ) || 1;
        const zx = dst[8] / lz, zy = dst[9] / lz, zz = dst[10] / lz;
        const dot = dst[4] * zx + dst[5] * zy + dst[6] * zz;
        let yx = dst[4] - dot * zx, yy = dst[5] - dot * zy, yz = dst[6] - dot * zz;
        const ly = Math.hypot( yx, yy, yz ) || 1;
        yx /= ly; yy /= ly; yz /= ly;
        dst[0] = yy * zz - yz * zy;  dst[1] = yz * zx - yx * zz;  dst[2] = yx * zy - yy * zx;
        dst[4] = yx;  dst[5] = yy;  dst[6] = yz;
        dst[8] = zx;  dst[9] = zy;  dst[10] = zz;
        return dst;
    }


    /**
     * {@link mapray.Camera.fov} に設定する対角画角 (単位: 度) を取得する
     *
     * {@link mapray.Camera} は対角画角 `fov` と描画先キャンバスの実寸比 `aspect` (`canvas.width / canvas.height`) から
     * 垂直半画角を `atan(tan(fov / 2) / sqrt(1 + aspect^2))` として算出する。
     * そのため、描画先で垂直画角 {@link vertical_fov} を正確に一致させるには、{@link aspect_ratio} ではなく
     * 実際の描画先アスペクト比 `aspect` を渡して対角画角へ逆算する必要がある。
     *
     * @param aspect  描画先キャンバスのアスペクト比 (幅 / 高さ)
     * @return        対角画角 (単位: 度)
     */
    getFov( aspect: number ): number
    {
        const half = this._vertical_fov * GeoMath.DEGREE / 2;
        return 2 * Math.atan( Math.tan( half ) * Math.sqrt( 1 + aspect * aspect ) ) / GeoMath.DEGREE;
    }

}


export default CameraNode;
