import Mesh from "./Mesh";
import GeoMath, { Vector4, Matrix } from "./GeoMath";
import CloudMaterial from "./CloudMaterial";
import Resource, { URLResource } from "./Resource";
import * as ParameterRouting from "./ParameterRouting";

import Viewer from "./Viewer";
import GLEnv from "./GLEnv";
import RenderStage from "./RenderStage";

import Dom from "./util/Dom";
import { SKY_PLANET_RADIUS } from "./ShaderConstants";



/**
 * 雲を表現するクラス
 *
 * 同時に使えるのは 1 つの Viewer だけ。破棄されていない別の Viewer に渡すと、その Viewer の constructor が
 * 何も作らずに `Error` を throw する。Viewer を作り直して使い回すときは、前の Viewer の {@link Viewer.destroy} を先に呼ぶ
 * (新しい Viewer では constructor の `from_image`・`to_image` から読み直す)。複数の Viewer を並べるときは Viewer ごとに作る。
 */
class CloudVisualizer {

    static readonly CLOUD_WIDTH: number = 720 * 2;
    static readonly CLOUD_HEIGHT: number = 361 * 2;

    private _viewer!: Viewer;
    /** 使っている Viewer。init() より前の Viewer の constructor から、destroy() まで持つ */
    private _owner?: Viewer;
    private _glenv!: GLEnv;
    private _mesh!: Mesh;
    private _material?: CloudMaterial;

    private _visibility!: boolean;

    private _intensity!: number;

    private _height: number;
    private _fade: number;

    private _image_width!: number;
    private _image_height!: number;
    private _context!: CanvasRenderingContext2D;

    private _initial_from_image_src: CloudVisualizer.ImageResource;

    private _initial_to_image_src: CloudVisualizer.ImageResource;

    private _loaded_image_src: CloudVisualizer.ImageResource[];

    private _imageArray: number[][];

    private _gradient_array: Vector4[];

    private _gradient_mode: CloudVisualizer.GradientMode;

    private _vertices: Array<number>;

    private _indices: Array<number>;


    /**
     * constructor
     *
     * @param image_src image source
     * @param gradient_array gradient生成のためのcolor配列(RGBA)
     * @param gradient_mode  gradientの表現方法
     */
    constructor( option: CloudVisualizer.Option = {} )
    {
        this._loaded_image_src = [undefined, undefined];
        this._initial_from_image_src = option.from_image;
        this._initial_to_image_src = option.to_image;

        this._vertices = [];
        this._indices  = [];

        this._height = option.height || 10000;
        this._fade = 0;

        this._imageArray = [];
        this._imageArray[CloudVisualizer.ImageTarget.FROM] = [];
        this._imageArray[CloudVisualizer.ImageTarget.TO]   = [];

        this._gradient_array = option.gradient_array || [
            GeoMath.createVector4([1, 1, 1, 0]),
            GeoMath.createVector4([1, 1, 1, 1])
        ];

        this._gradient_mode = option.gradient_mode || CloudVisualizer.GradientMode.LINEAR;

        this._visibility = true;
        this._intensity = 1.0;

        this._image_width = CloudVisualizer.CLOUD_WIDTH;
        this._image_height = CloudVisualizer.CLOUD_HEIGHT;
    }


    /**
     * 初期化
     * Viewerのコンストラクタで呼び出されます。
     *
     * @param viewer 所属するViewer
     * @throws Error 別の Viewer に接続中のとき
     */
    init( viewer: Viewer )
    {
        this.attach( viewer );
        this._viewer = viewer;
        this._glenv = viewer.glenv;

        this._context = Dom.createCanvasContext( this._image_width, this._image_height, {
            "willReadFrequently": true,
        } );

        this._imageArray[CloudVisualizer.ImageTarget.FROM].length = this._image_width * this._image_height;
        this._imageArray[CloudVisualizer.ImageTarget.FROM].fill(0);
        this._imageArray[CloudVisualizer.ImageTarget.TO].length = this._image_width * this._image_height;
        this._imageArray[CloudVisualizer.ImageTarget.TO].fill(0);
        // 前の Viewer で読んだ画像の記録が残ると、loadData() が同じ画像とみなして読まず、0 の雲量を描く。
        this._loaded_image_src = [undefined, undefined];

        this._createMaterials();
        this._createMesh();

        this.loadData( this._initial_from_image_src, this._initial_to_image_src );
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
        ParameterRouting.checkOwner( this._owner, viewer, "CloudVisualizer" );
    }


    /**
     * Viewer に接続する。Viewer の constructor が同期的に呼ぶ。
     *
     * @param viewer  接続する Viewer
     * @throws Error 別の Viewer に接続中のとき。接続は変えない
     * @internal
     */
    attach( viewer: Viewer ): void
    {
        this.checkAttachable( viewer );
        this._owner = viewer;
    }


    /**
     * 破棄
     *
     * メッシュとマテリアルを解放し、Viewer との接続を切る。{@link Viewer.destroy} が呼ぶ。
     * destroy() の後は別の Viewer に渡して再利用できる。
     */
    destroy()
    {
        this._owner = undefined;
        this._deleteMaterials();
        if (this._mesh) this._mesh.dispose();
    }


    /**
     * 可視性フラグを取得
     */
    get visibility(): Boolean { return this._visibility; }


    /**
     * 可視性フラグを設定
     *
     * @param visibility  可視性フラグ
     */
    setVisibility( flag: boolean ) { this._visibility = flag; }


    /**
     * 品質のプリセットを設定する。
     *
     * 雲には品質による描き分けが無いので、`"off"` で非表示、それ以外で表示にするだけ。
     * {@link setVisibility} で決めた表示の有無を上書きする。
     *
     * @internal
     */
    setQualityPreset( v: "off" | "low" | "medium" | "high" ): void
    {
        this._visibility = ( v !== "off" );
    }


    /**
     * フェード係数を設定
     *
     * @param value  フェード係数 (0 - 1) 1でfromの画像
     */
    setFade( value: number ) {
        this._fade = value;
    }


    /**
     * 輝度係数を設定
     *
     * @param value  輝度係数 (0, 1) 1で陰部分の影響を受けない
     */
    setIntensity( value: number ) {
        this._intensity = value;
    }


    /**
     * メッシュを生成
     */
    private _createMesh() {
        let ai, si, ci;
        let aj, sj, cj;
        let p1, p2;

        const radius = SKY_PLANET_RADIUS * (1.0 + this._height / GeoMath.EARTH_RADIUS);

        let count = 0;

        this._vertices = [];
        this._indices = [];

        // Vertices
        for (let j = 0; j < this._image_height; j++) {
            aj = j * 0.25 * GeoMath.DEGREE;
            sj = Math.sin(aj);
            cj = Math.cos(aj);
            for (let i = 0; i < this._image_width; i++) {
                ai = ( i * 0.25 - 180 ) * GeoMath.DEGREE;
                si = Math.sin(ai);
                ci = Math.cos(ai);

                this._vertices.push(ci * sj * radius); //z
                this._vertices.push(si * sj * radius); //x
                this._vertices.push(cj * radius);      //y

                this._vertices.push(this._imageArray[CloudVisualizer.ImageTarget.FROM][count]);
                this._vertices.push(this._imageArray[CloudVisualizer.ImageTarget.TO][count]);

                count++;
            }
        }

        // Indices
        for (let j = 0; j < this._image_height - 1; j++) {
            for (let i = 0; i < this._image_width; i++) {
                p1 = j * this._image_width + i;
                p2 = p1 + this._image_width;

                this._indices.push(p1);
                this._indices.push(p2);
                this._indices.push(p1 + 1);

                this._indices.push(p1 + 1);
                this._indices.push(p2);
                if ((j === this._image_height - 2) && (i === this._image_width - 1)) {
                    this._indices.push(p2 - (this._image_width - 1));
                }
                else {
                    this._indices.push(p2 + 1);
                }
            }
        }

        const mesh_data = {
            vtype: [
                { name: "a_position", size: 3 },
                { name: "a_cloud", size: 2 },
            ],
            vertices: this._vertices,
            indices:  this._indices
        };

        if ( this._mesh ) {
            this._mesh.dispose();
        }
        this._mesh = new Mesh( this._glenv, mesh_data );
    }


    /**
     * メッシュの雲量値を更新
     */
    private _updateMesh() {
        if ( !this._mesh ) {
            throw new Error("Illegal State: mesh was not created.");
        }

        const fromImageArray = this._imageArray[CloudVisualizer.ImageTarget.FROM];
        const toImageArray   = this._imageArray[CloudVisualizer.ImageTarget.TO];

        // Vertices
        let count = 0;
        let ptr = 3;
        for (let j = 0; j < this._image_height; j++) {
            for (let i = 0; i < this._image_width; i++) {
                this._vertices[ptr++] = fromImageArray[count];
                this._vertices[ptr]   = toImageArray[count++];
                ptr += 4;
            }
        }

        const mesh_data = {
            vtype: [
                { name: "a_position", size: 3 },
                { name: "a_cloud", size: 2 },
            ],
            vertices: this._vertices,
            indices:  this._indices
        };

        if ( this._mesh ) {
            this._mesh.dispose();
        }
        this._mesh = new Mesh( this._glenv, mesh_data );
    }


    /**
     * マテリアルを生成
     */
    private _createMaterials() {
        this._material = new CloudMaterial( this._viewer, this._gradient_array, this._gradient_mode === CloudVisualizer.GradientMode.STEP );
    }


    /**
     * 現在のグラデーションでマテリアルを作り直す
     */
    private _updateMaterials() {
        if ( !this._viewer ) return;
        this._material?.dispose();
        this._createMaterials();
    }


    /**
     * マテリアルを削除
     */
    private _deleteMaterials() {
        this._material?.dispose();
        this._material = undefined;
    }


    /**
     * 雲を描画
     *
     * @param render_stage レンダリングステージ
     * @param gocs_to_clip gocs_to_clip
     * @param view_to_gocs view_to_gocs
     */
    draw( render_stage: RenderStage, gocs_to_clip: Matrix, view_to_gocs: Matrix )
    {
        // 別の Viewer が init() でリソースを作り直した後は、そのリソースを描画中の Viewer のデバイスで使えない
        if ( !this._mesh || render_stage.viewer !== this._viewer ) return;

        const material = this._material!;

        render_stage.extras_pass.encodeMesh( material, this._mesh, render_stage.sky_layer_state, () =>
            material.setParameter( render_stage, gocs_to_clip, view_to_gocs, this._fade, this._intensity ) );
    }


    /**
     * コンターを変更
     * @param gradient_array gradient生成のためのcolor配列(RGBA)
     * @param gradient_mode  gradientの表現方法
     */
    setGradient( gradient_array: Vector4[], gradient_mode: CloudVisualizer.GradientMode = CloudVisualizer.GradientMode.LINEAR )
    {
        this._gradient_array = gradient_array;
        this._gradient_mode = gradient_mode;
        this._updateMaterials();
    }


    /**
     * Fromにテクスチャ画像を設定
     * @param image_src  画像のパス
     * @param fade       fade係数
     */
    public async loadFrom( image_src: CloudVisualizer.ImageResource, fade: number = -1 )
    {
        const old_to_src = this._loaded_image_src[CloudVisualizer.ImageTarget.TO];
        return await this._loadImages( image_src, old_to_src, fade );
    }


    /**
     * Toにテクスチャ画像を設定
     * @param image_src  画像のパス
     * @param fade       fade係数
     */
    public async loadTo( image_src: CloudVisualizer.ImageResource, fade: number = -1 )
    {
        const old_from_src = this._loaded_image_src[CloudVisualizer.ImageTarget.FROM];
        return await this._loadImages( old_from_src, image_src, fade );
    }


    /**
     * From,Toにテクスチャ画像を設定
     * @param image_from  From画像のパス
     * @param image_to    To画像のパス
     * @param fade       fade係数
     */
    public async loadData( image_from: CloudVisualizer.ImageResource, image_to: CloudVisualizer.ImageResource = undefined, fade: number = -1 )
    {
        return this._loadImages( image_from, image_to || image_from, fade ); // to 指定無しの時は Fromと同じにする
    }


    /**
     * Fromにテクスチャ画像を設定
     * @param image_src  画像のパス
     * @param fade       fade係数
     */
    public async pushFront( image_src: CloudVisualizer.ImageResource, fade: number = -1 )
    {
        const old_from_src = this._loaded_image_src[CloudVisualizer.ImageTarget.FROM];
        return await this._loadImages( image_src, old_from_src, fade );
    }


    /**
     * Toにテクスチャ画像を設定
     * @param image_src  画像のパス
     * @param fade       fade係数
     */
    public async pushBack( image_src: CloudVisualizer.ImageResource, fade: number = -1 )
    {
        const old_to_src = this._loaded_image_src[CloudVisualizer.ImageTarget.TO];
        return await this._loadImages( old_to_src, image_src, fade );
    }


    /**
     * 2つのテクスチャ画像を設定
     * @param from_src  from画像のパス
     * @param to_src    to画像のパス
     * @param fade      fade値(2画像ロード後に適用)
     */
    private async _loadImages( from_src: CloudVisualizer.ImageResource, to_src: CloudVisualizer.ImageResource, fade: number = -1 )
    {
        const owner = this._owner;
        let old_to_src   = this._loaded_image_src[CloudVisualizer.ImageTarget.TO];
        let old_from_src = this._loaded_image_src[CloudVisualizer.ImageTarget.FROM];

        if ( ( old_to_src === to_src ) && ( old_from_src === from_src ) ) {
            // no need to update mesh
        }
        else {
            let needUpdateMesh = false;

            const tasks: any[] = [];
            if ( (old_to_src === from_src) || (old_from_src === to_src) ) {
                if (from_src === to_src) { // copy
                    if (old_from_src !== from_src) {
                        this._imageArray[CloudVisualizer.ImageTarget.FROM] = this._imageArray[CloudVisualizer.ImageTarget.TO].concat();
                    }
                    else { // (old_to_src !== to_src)
                        this._imageArray[CloudVisualizer.ImageTarget.TO] = this._imageArray[CloudVisualizer.ImageTarget.FROM].concat();
                    }
                }
                else { // swap
                    const tmp = this._imageArray[CloudVisualizer.ImageTarget.TO];
                    this._imageArray[CloudVisualizer.ImageTarget.TO]   = this._imageArray[CloudVisualizer.ImageTarget.FROM];
                    this._imageArray[CloudVisualizer.ImageTarget.FROM] = tmp;
                    this._loaded_image_src[CloudVisualizer.ImageTarget.FROM] = old_to_src;
                    this._loaded_image_src[CloudVisualizer.ImageTarget.TO]   = old_from_src;
                    old_from_src = this._loaded_image_src[CloudVisualizer.ImageTarget.FROM];
                    old_to_src   = this._loaded_image_src[CloudVisualizer.ImageTarget.TO]
                }
                needUpdateMesh = true;
            }

            if ( old_from_src !== from_src ) {
                tasks.push( this._loadImageData( from_src, this._imageArray[CloudVisualizer.ImageTarget.FROM], owner ) );
                this._loaded_image_src[CloudVisualizer.ImageTarget.FROM] = from_src;
                needUpdateMesh = true;
            }

            if ( old_to_src !== to_src ) {
                tasks.push( this._loadImageData( to_src, this._imageArray[CloudVisualizer.ImageTarget.TO], owner ) );
                this._loaded_image_src[CloudVisualizer.ImageTarget.TO] = to_src;
                needUpdateMesh = true;
            }

            if ( tasks.length > 0 ) {
                await Promise.all( tasks );
                // 読込み中に destroy() されたら、破棄済みの glenv や次の Viewer のメッシュを作り直さない
                if ( this._owner !== owner ) return;
            }

            if ( needUpdateMesh ) {
                this._updateMesh();
            }
        }

        if ( fade !== -1 ) { 
            this._fade = fade;
        }
    }


    /**
     * 画像情報からピクセルを読み込む
     * @param image_src 画像
     * @param buf 結果を格納する配列
     * @param owner 読込みを始めたときの Viewer。読込み中に変わったら buf に書かない
     */
    private async _loadImageData( image_src: CloudVisualizer.ImageResource, buf: number[], owner: Viewer | undefined ): Promise<number[]>
    {
        if ( image_src ) {
            let drawable_image: CanvasImageSource;
            if ( image_src instanceof HTMLImageElement || image_src instanceof HTMLCanvasElement ) {
                drawable_image = image_src;
            }
            else {
                const resource = image_src instanceof Resource ? image_src : new URLResource( image_src.toString(), { });
                drawable_image = await resource.loadAsImage();
                // buf は次の Viewer の init() が使う配列と同じ
                if ( this._owner !== owner ) return buf;
            }

            this._context.drawImage( drawable_image, 0, 0, this._image_width, this._image_height );
            const image_data = this._context.getImageData( 0, 0, this._image_width, this._image_height ).data;
            for ( let i=0; i < buf.length; i++ ) {
                buf[i] = image_data[i * 4];
            }
        }
        else {
            for ( let i=0; i < buf.length; i++ ) {
                buf[i] = 0;
            }
        }
        return buf;
    }
}



namespace CloudVisualizer {



export type ImageResource = undefined | string | URLResource | CanvasImageSource;



export interface Option {
    from_image?: ImageResource,
    to_image?: ImageResource,
    height?: number;
    gradient_array?: Vector4[];
    gradient_mode?: GradientMode;
}



export enum ImageTarget {
    FROM = 0,
    TO = 1,
};



export enum GradientMode {
    LINEAR,
    STEP
};



} // namespace CloudVisualizer



export default CloudVisualizer;
