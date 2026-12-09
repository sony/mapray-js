import Mesh from "./Mesh";
import { Matrix } from "./GeoMath";
import ExtrasState from "./ExtrasState";
import SunMaterial from "./SunMaterial";
import * as ParameterRouting from "./ParameterRouting";

import Viewer from "./Viewer";
import GLEnv from "./GLEnv";
import RenderStage from "./RenderStage";


/**
 * 太陽を表現するクラス
 *
 * 同時に使えるのは 1 つの Viewer だけ。破棄されていない別の Viewer に渡すと、その Viewer の constructor が
 * 何も作らずに `Error` を throw する。Viewer を作り直して使い回すときは、前の Viewer の {@link Viewer.destroy} を先に呼ぶ
 * (設定した値は次の Viewer へ引き継がれる)。複数の Viewer を並べるときは Viewer ごとに作る。
 */
class SunVisualizer {

    private _divide: number;
    private _viewer!: Viewer;
    private _glenv!: GLEnv;
    private _mesh!: Mesh;
    private _material?: SunMaterial;

    private _visibility: boolean = true;

    /**
     * 太陽の円光を持ち主 (Viewer の Sun) へ書く口。Viewer に渡す前の
     * 書き込みはここに保留され、Viewer の constructor が流す。
     */
    private readonly _routing = new ParameterRouting.PendingWrites();

    /**
     * constructor
     *
     * @param divide 円分割数 (3以上)
     */
    constructor( divide: number = 32 )
    {
        if ( divide < 3 ) throw new Error( "divide must be greater than 2" );
        this._divide = divide;
    }


    /**
     * 初期化
     * Viewerのコンストラクタで呼び出されます。
     *
     * @param {mapray.Viewer} viewer 所属するViewer
     */
    init( viewer: Viewer )
    {
        if ( this._routing.owners !== viewer ) {
            // attach() を経ない呼び出し (Viewer 以外から直接 init した場合)
            ParameterRouting.connect( viewer, [ this.attach( viewer ) ] );
        }
        this._viewer = viewer;
        this._glenv = viewer.glenv;

        this._createMesh();
        this._createMaterials();
    }


    /**
     * {@link attach} が受け付けるかを、状態を変えずに確かめる。Viewer の constructor が資源を作る前に呼ぶ
     * ({@link ParameterRouting.checkViewer})。
     *
     * @param viewer  接続する Viewer
     * @throws Error 別の Viewer に接続中のとき
     * @internal
     */
    checkAttachable( viewer: Viewer ): void
    {
        ParameterRouting.checkOwner( this._routing.owners, viewer, "SunVisualizer" );
    }


    /**
     * Viewer に接続する。Viewer の constructor が同期的に呼ぶ ({@link ParameterRouting.connectViewer})。
     *
     * @param viewer  接続する Viewer
     * @returns 保留を流す口。この Viewer に接続済みなら null
     * @throws Error 別の Viewer に接続中のとき。接続は変えない
     * @internal
     */
    attach( viewer: Viewer ): ParameterRouting.PendingWrites | null
    {
        this.checkAttachable( viewer );
        return this._routing.owners === viewer ? null : this._routing;
    }


    /**
     * 破棄
     */
    destroy( )
    {
        this._deleteMaterials();
        if (this._mesh) this._mesh.dispose();
        this.detach();
    }


    /**
     * Viewer から切り離す。設定した値は持ち越し、次に接続した Viewer へ流す。
     * Viewer の destroy() が呼ぶ。
     *
     * @param viewer  切り離す Viewer。接続先が別の Viewer なら何もしない。省略すると接続先を問わない
     *
     * @internal
     */
    detach( viewer?: Viewer ): void
    {
        if ( viewer && this._routing.owners !== viewer ) return;
        this._routing.detach( true );
    }


    /**
     * 可視性フラグを取得
     * @readonly
     */
    get visibility(): Boolean { return this._visibility; }


    /**
     * 可視性フラグを設定
     *
     * @param visibility  可視性フラグ
     */
    setVisibility( flag: boolean ) { this._visibility = flag; }


    /**
     * 太陽の周囲の円光 (明るい暈) の強さを設定する。
     *
     * 円光の強さは大気のもや量 ({@link Atmosphere.setGroundMie}) が主に駆動するが、
     * それだけでは実写ほど目立たないため、これは実写 (低い太陽の周りに見える暖色の暈) の
     * 見え方に合わせて円光だけを底上げする演出上の増幅である。0 で円光を無効化できる。
     *
     * 効き方は太陽の高度に強く依存する: 地平線に近いほど効果が薄く、高く昇るほど
     * 効果が大きくなる (目安として地平線付近と高い太陽とで 8 倍程度の差がある)。
     *
     * {@link SunVisualizer.setVisibility} で太陽を隠している間は円光も描かれない
     * (値は保たれ、表示を戻すとそのまま反映される)。プリセット
     * ({@link Atmosphere.applyPreset}) の `aureole_intensity` もここへ書き込まれ、
     * 後から書いたほうが残る。
     *
     * @param value  円光の強さ (無次元の倍率)。0.0 以上 (負の値は 0.0)。2〜3 が快晴を保てる上限の目安
     *
     * @defaultValue `0.3` (`filmic-physical` プリセットの値)
     */
    setGlowIntensity( value: number ): void
    {
        this._routing.write( "sun_glow_intensity", value );
    }


    /**
     * 太陽の周囲の円光の強さ (無次元の倍率。0.0 以上)。
     *
     * 置かれた値を返す。太陽を隠している間も値は変わらない。
     *
     * @see {@link SunVisualizer.setGlowIntensity}
     * @readonly
     */
    get glow_intensity(): number { return this._routing.read( "sun_glow_intensity" ); }



    /**
     * メッシュを生成
     * 
     * @internal
     */
    _createMesh() {

        const SPHERE_DIV = this._divide;
        const circle_layer = 15;

        // Vertices
        const vertices = [], indices = [];

        // center
        vertices.push( 0.0, 0.0, 0.0 );
        vertices.push( 1.0 );

        for ( let j = 0; j < circle_layer; j++ ) {
          const layer_radius = LAYER_RADIUS_TABLE[j];
          const layer_color = LAYER_COLOR_TABLE[j];
          for ( let i = 0; i < SPHERE_DIV; i++ ) {
            const th = i * 2.0 * Math.PI / SPHERE_DIV;
            vertices.push(
              Math.sin( th ) * layer_radius,
              Math.cos( th ) * layer_radius,
              0.0
            );
            vertices.push( layer_color / 255.0 );
          }
        }

        for ( let i = 0; i < SPHERE_DIV; i++ ) {
            indices.push(
              0,
              1 + (i + 1) % SPHERE_DIV,
              1 + i
            );
        }

        //    |                //
        //  -21---____     /   //
        //    |       """-22_  //
        //    |          /     //
        //    |         /      //
        //    |        /       //
        //  -11--__   /        //
        //    |    ""12-_      //
        //    |     /          //
        //    |    /           //
        //    |   /            //

        let r2 = 1;
        let th2 = 0;
        for ( let j = 0; j < circle_layer - 1; j++ ) {
          const r1 = r2;
          r2 += SPHERE_DIV;
          for ( let i = 0; i < SPHERE_DIV; i++ ) {
            const th1 = th2;
            th2 = (th2 + 1) % SPHERE_DIV;
            const idx11 = r1 + th1;
            const idx12 = r1 + th2;
            const idx21 = r2 + th1;
            const idx22 = r2 + th2;
            indices.push( idx11, idx12, idx22 );
            indices.push( idx11, idx22, idx21 );
          }
        }

        const mesh_data = {
            vtype: [
                { name: "a_position", size: 3 },
                { name: "a_glow",     size: 1 },
            ],
            vertices: vertices,
            indices:  indices
        };

        this._mesh = new Mesh( this._glenv, mesh_data );
    }


    /**
     * マテリアルを生成
     */
    private _createMaterials() {
        this._material = new SunMaterial( this._viewer );
    }


    /**
     * マテリアルを削除
     */
    private _deleteMaterials() {
        this._material?.dispose();
        this._material = undefined;
    }


    /**
     * 太陽を描画する。
     *
     * @param render_stage レンダリングステージ
     * @param gocs_to_clip gocs_to_clip
     * @param view_to_gocs view_to_gocs
     */
    draw( render_stage: RenderStage, gocs_to_clip: Matrix, view_to_gocs: Matrix )
    {
        const  material = this._material!;

        render_stage.extras_pass.encodeMesh( material, this._mesh, ExtrasState.brighten( render_stage.ldr_output ), () =>
            material.setParameter( render_stage, gocs_to_clip, view_to_gocs, this._viewer.sun ) );
    }


}



const LAYER_RADIUS_TABLE = [
    0.0128,
    0.0176,
    0.0264,
    0.0312,
    0.0344,
    0.0408,
    0.0456,
    0.052,
    0.064,
    0.0792,
    0.1,
    0.1176,
    0.148,
    0.18,
    1
];

const LAYER_COLOR_TABLE = [
    255,
    247,
    200,
    172,
    157,
    131,
    115,
    99,
    76,
    58,
    43,
    35,
    26,
    20,
    0
];



export default SunVisualizer;
