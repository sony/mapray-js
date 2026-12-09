import Mesh from "./Mesh";
import { Matrix } from "./GeoMath";
import ExtrasState from "./ExtrasState";
import MoonMaterial from "./MoonMaterial";
import type RenderState from "./gpu/RenderState";
import * as ParameterRouting from "./ParameterRouting";
import Resource, { URLResource } from "./Resource";

import Viewer from "./Viewer";
import GLEnv from "./GLEnv";
import RenderStage from "./RenderStage";
import { SKY_ATMOSPHERE_TOP_RADIUS } from "./ShaderConstants";


/**
 * 月を表現するクラス
 *
 * 同時に使えるのは 1 つの Viewer だけ。破棄されていない別の Viewer に渡すと、その Viewer の constructor が
 * 何も作らずに `Error` を throw する。Viewer を作り直して使い回すときは、前の Viewer の {@link Viewer.destroy} を先に呼ぶ
 * (設定した値は次の Viewer へ引き継がれる)。複数の Viewer を並べるときは Viewer ごとに作る。
 */
class MoonVisualizer {

    private _image!: (string | URLResource);
    private _viewer!: Viewer;
    private _glenv!: GLEnv;
    private _mesh!: Mesh;
    private _material?: MoonMaterial;
    private _mask_material?: MoonMaterial;

    private _visibility: boolean = true;

    /**
     * 月の円光を持ち主 (Viewer の Moon) へ書く口。Viewer に渡す前の
     * 書き込みはここに保留され、Viewer の constructor が流す。
     */
    private readonly _routing = new ParameterRouting.PendingWrites();

    /**
     * constructor
     *
     * @param {string|URLResource} image_src image source
     */
    constructor( image_src: (string | URLResource) )
    {
        this._image = image_src;
    }


    /**
     * 初期化
     * Viewerのコンストラクタで呼び出されます。
     *
     * @param viewer 所属するViewer
     */
    init( viewer: Viewer ): void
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
        ParameterRouting.checkOwner( this._routing.owners, viewer, "MoonVisualizer" );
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
    destroy(): void
    {
        this._deleteMaterials();
        if ( this._mesh ) this._mesh.dispose();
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
     get visibility(): boolean { return this._visibility; }


     /**
      * 可視性フラグを設定
      *
      * @param visibility  可視性フラグ
      */
     setVisibility( flag: boolean ) { this._visibility = flag; }

     
    /**
     * 月の周囲の円光 (明るい暈) の強さを設定する。
     *
     * 太陽の {@link SunVisualizer.setGlowIntensity} と同じ意味で、月光の照度
     * ({@link Moon.illuminance}) と大気のもや量に掛かる演出上の増幅。0 で円光を無効化できる。
     *
     * {@link MoonVisualizer.setVisibility} で月を隠している間は円光も描かれない
     * (値は保たれ、表示を戻すとそのまま反映される)。プリセット
     * ({@link Atmosphere.applyPreset}) の `aureole_intensity` もここへ書き込まれ、
     * 後から書いたほうが残る。
     *
     * @param value  円光の強さ (無次元の倍率)。0.0 以上 (負の値は 0.0)
     *
     * @defaultValue `0.3` (`filmic-physical` プリセットの値)
     */
    setGlowIntensity( value: number ): void
    {
        this._routing.write( "moon_glow_intensity", value );
    }


    /**
     * 月の周囲の円光の強さ (無次元の倍率。0.0 以上)。
     *
     * 置かれた値を返す。月を隠している間も値は変わらない。
     *
     * @see {@link MoonVisualizer.setGlowIntensity}
     * @readonly
     */
    get glow_intensity(): number { return this._routing.read( "moon_glow_intensity" ); }


    /**
     * メッシュを生成
     */
    private _createMesh(): void
    {
        const SPHERE_DIV = 32;
        let ai, si, ci;
        let aj, sj, cj;
        let p1, p2;

        const radius = SKY_ATMOSPHERE_TOP_RADIUS;

        // Vertices
        const vertices = [], indices = [];
        for ( let j = 0; j <= SPHERE_DIV; j++ ) {
            aj = j * Math.PI / SPHERE_DIV;
            sj = Math.sin( aj );
            cj = Math.cos( aj );
            for ( let i = 0; i <= SPHERE_DIV; i++ ) {
                ai = i * 2 * Math.PI / SPHERE_DIV;
                si = Math.sin( ai );
                ci = Math.cos( ai );

                vertices.push( ci * sj * radius );
                vertices.push( si * sj * radius );
                vertices.push( cj * radius );

                vertices.push( i / SPHERE_DIV + 0.5 );
                vertices.push( 1 - j / SPHERE_DIV );
            }
        }

        // Indices
        for ( let j = 0; j < SPHERE_DIV; j++ ) {
            for ( let i = 0; i < SPHERE_DIV; i++ ) {
                p1 = j * (SPHERE_DIV + 1) + i;
                p2 = p1 + (SPHERE_DIV + 1);

                indices.push( p1 );
                indices.push( p2 );
                indices.push( p1 + 1 );

                indices.push( p1 + 1 );
                indices.push( p2 );
                indices.push( p2 + 1 );
            }
        }

        const mesh_data = {
            vtype: [
                { name: "a_position", size: 3 },
                { name: "a_texcoord", size: 2 },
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
        this._material      = new MoonMaterial( this._viewer, this._image );
        this._mask_material = new MoonMaterial( this._viewer, this._image, { mask: true } );
    }


    /**
     * マテリアルを削除
     */
    private _deleteMaterials() {
        this._material?.dispose();
        this._mask_material?.dispose();
        this._material      = undefined;
        this._mask_material = undefined;
    }


    /**
     * 月を描画
     *
     * @param render_stage レンダリングステージ
     * @param gocs_to_clip gocs_to_clip
     * @param view_to_gocs view_to_gocs
     */
    draw( render_stage: RenderStage, gocs_to_clip: Matrix, view_to_gocs: Matrix )
    {
        const  material = this._material!;
        this._draw( render_stage, gocs_to_clip, view_to_gocs, material, ExtrasState.brighten( render_stage.ldr_output ) );
    }


    /**
     * 月マスクを描画
     *
     * @param render_stage レンダリングステージ
     * @param gocs_to_clip gocs_to_clip
     * @param view_to_gocs view_to_gocs
     */
    drawMask( render_stage: RenderStage, gocs_to_clip: Matrix, view_to_gocs: Matrix )
    {
        const material = this._mask_material!;
        this._draw( render_stage, gocs_to_clip, view_to_gocs, material, ExtrasState.ALPHA );
    }


    private _draw( render_stage: RenderStage, gocs_to_clip: Matrix, view_to_gocs: Matrix, material: MoonMaterial,
                   render_state: RenderState )
    {
        render_stage.extras_pass.encodeMesh( material, this._mesh, render_state, () =>
            material.setParameter( render_stage, gocs_to_clip, view_to_gocs, this._viewer.sun, this._viewer.moon ) );
    }

}
export default MoonVisualizer;
