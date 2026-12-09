import Mesh, { MeshData } from "./Mesh";
import GeoMath, { Matrix, Vector3 } from "./GeoMath";
import { URLResource } from "./Resource";
import * as ParameterRouting from "./ParameterRouting";
import StarMaterial from "./StarMaterial";
import ConstellationMaterial from "./ConstellationMaterial";
import MilkyWayMaterial from "./MilkyWayMaterial";

import Viewer from "./Viewer";
import GLEnv from "./GLEnv";
import RenderStage from "./RenderStage";
import { PARSEC_M } from "./ShaderConstants";
import ExtrasState from "./ExtrasState";



type Constellation = [ string, number, number, number, number, number[] ];
type Star = [ number, number, number, number, number, number, number, number, string ];



interface StarJSON {
    stars: Star[];
    constellations: Constellation[];
}


interface HipMap {
    [ id: number ]: Star;
}


interface NameMap {
    [ id: string ]: Star;
}


interface ConstellationCodeMap {
    [ id: string ]: Constellation;
}


const OFFSET_ANGLE: number = 180;  // offset angle at J2000
const LONGITUDE_AXIS: Vector3 = [ 0, 0, 1 ];




/**
 * 星、星座、天の川を表現するクラス
 *
 * 同時に使えるのは 1 つの Viewer だけ。破棄されていない別の Viewer に渡すと、その Viewer の constructor が
 * 何も作らずに `Error` を throw する。Viewer を作り直して使い回すときは、前の Viewer の {@link Viewer.destroy} を先に呼ぶ。
 * 複数の Viewer を並べるときは Viewer ごとに作る。
 */
class StarVisualizer {

    private _viewer!: Viewer;
    /** 使っている Viewer。init() より前の Viewer の constructor から、destroy() まで持つ */
    private _owner?: Viewer;
    private _glenv!: GLEnv;
    private _mesh!: Mesh;
    private _constellationMesh!: Mesh;  // 星座
    private _milkyWayMesh!: Mesh;       // 天の川
    private _material?: StarMaterial;
    private _constellationMaterial?: ConstellationMaterial;
    private _milkyWayMaterial?: MilkyWayMaterial;
    private _matrix_cache: Matrix;

    private _visibility: boolean = true;
    private _constellation_visibility: boolean = false;
    private _milkyway_visibility: boolean = true;

    private _intensity: number = -2.0;

    private readonly _longitude_matrix = GeoMath.rotation_matrix( LONGITUDE_AXIS, OFFSET_ANGLE, GeoMath.createMatrix() );

    private _line_color: Vector3 = GeoMath.createVector3( [ 0, 0.5, 1 ] );

    private _milkyway_intensity: number = 1.0;

    private _stars!: Star[];
    private _starHipMap!: HipMap;        // Hip to star
    private _starNameMap!: NameMap;      // Name to star
    private _constellations!: Constellation[];
    private _constellationCodeMap!: ConstellationCodeMap;      // Code to constellation

    private _json_url: string;
    private _loaded: boolean;

    private _milkyWayImage!: string | URLResource;


    /**
     * constructor
     *
     * @param json_url 星データJSONのURL
     * @param milkyway_image_src 天の川image
     */
    constructor( json_url: string, milkyway_image_src: (string | URLResource) = '' )
    {
        this._json_url = json_url;
        this._loaded = false;

        this._milkyWayImage = milkyway_image_src;

        this._matrix_cache = GeoMath.createMatrix();
    }


    /**
     * 初期化
     * Viewerのコンストラクタで呼び出されます。
     *
     * @param viewer 所属するViewer
     * @throws Error 別の Viewer に接続中のとき
     */
    async init( viewer: Viewer )
    {
        this.attach( viewer );
        this._viewer = viewer;
        this._glenv = viewer.glenv;

        // load JSON
        const starData = await this._loadJSON( this._json_url );
        // 取得中に destroy() されたら、破棄済みの glenv でリソースを作らない。別の Viewer に移っていれば、その init() に任せる
        if ( this._owner !== viewer ) return;

        this._stars = starData.stars;
        this._constellations = starData.constellations;
        this._starHipMap = {};
        this._starNameMap = {};
        this._constellationCodeMap = {};

        for ( let i = 0; i < this._stars.length; i++ ) {
            const star = this._stars[i];
            const id = star[0];
            const name = star[8];
            this._starHipMap[ id ] = star;
            this._starNameMap[ name ] = star;
        }

        for ( let i = 0; i < this._constellations.length; i++ ) {
            const constellation = this._constellations[ i ];
            const code = constellation[ 0 ];
            this._constellationCodeMap[ code ] = constellation;
        }

        this._createMesh();
        this._createConstellationMesh();
        this._createMilkyWayMesh();

        this._createMaterials();

        this._loaded = true;
    }


    /**
     * JSONを取得
     * @param url jsonのURL
     * @return json object
     */
    private async _loadJSON( url: string ): Promise<StarJSON>
    {
        const res: Response = await fetch( url );
        if ( !res.ok ) {
            throw new Error("JSON load error");
        }
        return await res.json() as StarJSON;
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
        ParameterRouting.checkOwner( this._owner, viewer, "StarVisualizer" );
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
    destroy(): void
    {
        this._owner = undefined;
        this._loaded = false;
        this._deleteMaterials();
        if ( this._mesh ) this._mesh.dispose();
        if ( this._constellationMesh ) this._constellationMesh.dispose();
        if ( this._milkyWayMesh ) this._milkyWayMesh.dispose();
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
    setVisibility( flag: boolean ): void { this._visibility = flag; }


    /**
     * 可視性フラグを取得
     * @readonly
     */
    get constellationVisibility(): boolean { return this._constellation_visibility; }


    /**
     * 可視性フラグを設定
     *
     * @param visibility  可視性フラグ
     */
    setConstellationVisibility( flag: boolean ): void { this._constellation_visibility = flag; }


    /**
     * 可視性フラグを取得
     * @readonly
     */
    get milkywayVisibility(): boolean { return this._milkyway_visibility; }


    /**
     * 可視性フラグを設定
     *
     * @param visibility  可視性フラグ
     */
    setMilkyWayVisibility( flag: boolean ): void { this._milkyway_visibility = flag; }


    /**
     * 輝度係数を設定
     *
     * @param value  輝度係数
     */
    setIntensity( value: number ): void
    {
        this._intensity = value;
    }


    /**
     * 基準経度を設定
     *
     * @param value  経度
     */
    setLongitude( value: number ): void
    {
        GeoMath.rotation_matrix( LONGITUDE_AXIS, value + OFFSET_ANGLE, this._longitude_matrix );
    }


    /**
     * 線色を設定
     *
     * @param value  輝度係数
     */
    setLineColor( color: Vector3 ): void
    {
        this._line_color = color;
    }


    /**
     * 天の川の輝度係数を設定
     *
     * @param value  輝度係数
     */
    setMilkyWayIntensity( value: number ): void
    {
        this._milkyway_intensity = value;
    }


    /**
     * Hip番号から、星名を取得
     *
     * @param hip  hip番号
     * @return 星名
     */
    getStarName( hip: number ): string | undefined
    {
        if ( !this._loaded ) return undefined;

        const star = this._starHipMap[ hip ];
        if ( !star ) return undefined;

        return star[ 8 ];
    }


    /**
     * 星名から、星座標(パーセク単位)を取得
     *
     * @param name  星名
     * @return 星座標(パーセク単位)
     */
    getStarPoint( name: string ): Vector3 | undefined
    {
        if ( !this._loaded ) return undefined;

        const star = this._starNameMap[ name ];
        if ( !star ) return undefined;

        return this._rotatePointByLongitude( star[ 5 ], star[ 6 ], star[ 7 ] );
    }


    /**
     * 星座コードから、星座中心座標へのベクトルを取得
     *
     * @param code  星座コード
     * @return 星座中心座標へのベクトル
     */
    getConstellationPoint( code: string ): Vector3 | undefined
    {
        if ( !this._loaded ) return undefined;

        const constellation = this._constellationCodeMap[ code ];
        if ( !constellation ) return undefined;

        return this._rotatePointByLongitude( constellation[ 1 ], constellation[ 2 ], constellation[ 3 ] );
    }


    private _rotatePointByLongitude( x: number, y: number, z: number ): Vector3
    {
        const point = GeoMath.createVector3( [ x, y, z ] );
        return GeoMath.transformDirection_A( this._longitude_matrix, point, point );
    }


    /**
     * 星座コードから、星座の視野の角度を取得(radian)
     *
     * @param code  星座コード
     * @return 星座の視野の角度(radian)
     */
    getConstellationAngle( code: string ): number | undefined
    {
        if ( !this._loaded ) return undefined;

        const constellation = this._constellationCodeMap[ code ];
        if ( !constellation ) return undefined;
        return constellation[ 4 ];
    }


    /**
     * 星座コードから、星座を構成する星のHIP番号を取得
     *
     * @param code  星座コード
     * @return 星座HIPコード配列
     */
    getConstellationStars( code: string ): number[] | undefined
    {
        if ( !this._loaded ) return undefined;

        const constellation = this._constellationCodeMap[ code ];
        if ( !constellation ) return undefined;

        const stars = constellation[ 5 ];
        const set = new Set( stars );
        return Array.from( set );
    }


    /**
     * メッシュを生成
     */
    private _createMesh(): void
    {
        const vertices = [];
        for ( let i = 0; i < this._stars.length; i++ ) {
            const star = this._stars[i];
            vertices.push( star[5] );  // z
            vertices.push( star[6] );  // x
            vertices.push( star[7] );  // y

            const rank = star[1] / 10.0;
            const brightness = rank > 2 ? (( 13.0 - rank ) / 10.0) : 1.0;
            vertices.push( star[2] / 255 * brightness );   // r
            vertices.push( star[3] / 255 * brightness );   // g
            vertices.push( star[4] / 255 * brightness );   // b
            const size = ( 9 - rank ) * 6; // ( ( 3 - rank ) + 6 ) * 6
            vertices.push( GeoMath.clamp( size, 3.0, 30.0 ) );   //rank
        }

        const mesh_data: MeshData = {
            vtype: [
                { name: "a_position", size: 3 },
                { name: "a_color", size: 3 },
                { name: "a_rank", size: 1 },
            ],
            ptype: "points",
            vertices: vertices,
        };

        this._mesh = new Mesh( this._glenv, mesh_data );
    }


    /**
     * 星座メッシュを生成
     */
    private _createConstellationMesh(): void
    {
        const vertices: Array<number> = [];
        const indices: Array<number> = [];

        // make data
        const indexMap = new Array();

        for ( let i = 0; i < this._constellations.length; i++ ) {
            const constellation = this._constellations[ i ];
            const constellationHip: number[] = constellation[ 5 ];
            for ( let j = 0; j < constellationHip.length; j += 2 ) {
                const h1 = constellationHip[ j ];
                const h2 = constellationHip[ j + 1 ];

                let i1 = indexMap.indexOf( h1 );
                let i2 = indexMap.indexOf( h2 );

                if ( i1 === -1 ) {
                    i1 = indexMap.length;
                    indexMap.push( h1 );
                }
                if ( i2 === -1 ) {
                    i2 = indexMap.length;
                    indexMap.push( h2 );
                }

                indices.push( i1 );
                indices.push( i2 );
            }
        }

        // make vertices
        for ( let i = 0; i < indexMap.length; i++ ) {
            const star = this._starHipMap[ indexMap[ i ] ];
            vertices.push( star[ 5 ] ); // x
            vertices.push( star[ 6 ] ); // y
            vertices.push( star[ 7 ] ); // z
        }

        const mesh_data: MeshData = {
            vtype: [
                { name: "a_position", size: 3 },
            ],
            ptype: "lines",
            vertices: vertices,
            indices:  indices,
        };

        this._constellationMesh = new Mesh( this._glenv, mesh_data );
    }


    /**
     * メッシュを生成
     */
    private _createMilkyWayMesh(): void
    {
        const SPHERE_DIV = 32;
        const radius = 1.0;

        // Vertices
        const vertices = [], indices = [];
        for ( let j = 0; j <= SPHERE_DIV; j++ ) {
            const angle_j = j * Math.PI / SPHERE_DIV;
            const sin_j = Math.sin( angle_j );
            const cos_j = Math.cos( angle_j );
            for ( let i = 0; i <= SPHERE_DIV; i++ ) {
                const angle_i = i * 2 * Math.PI / SPHERE_DIV;
                const sin_i = Math.sin( angle_i );
                const cos_i = Math.cos( angle_i );

                vertices.push( cos_i * sin_j * radius );
                vertices.push( sin_i * sin_j * radius );
                vertices.push( cos_j * radius );

                vertices.push( i / SPHERE_DIV + 0.5 );
                vertices.push( 1 - j / SPHERE_DIV );
            }
        }

        // Indices
        for ( let j = 0; j < SPHERE_DIV; j++ ) {
            for ( let i = 0; i < SPHERE_DIV; i++ ) {
                const p1 = j * ( SPHERE_DIV + 1 ) + i;
                const p2 = p1 + ( SPHERE_DIV + 1 );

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
            indices:  indices,
        };

        this._milkyWayMesh = new Mesh( this._glenv, mesh_data );
    }


    /**
     * マテリアルを生成
     */
    private _createMaterials(): void
    {
        this._material              = new StarMaterial( this._viewer );
        this._constellationMaterial = new ConstellationMaterial( this._viewer );
        this._milkyWayMaterial      = new MilkyWayMaterial( this._viewer, this._milkyWayImage );
    }


    /**
     * マテリアルを削除
     */
    private _deleteMaterials(): void
    {
        this._material?.dispose();
        this._constellationMaterial?.dispose();
        this._milkyWayMaterial?.dispose();
        this._material              = undefined;
        this._constellationMaterial = undefined;
        this._milkyWayMaterial      = undefined;
    }


    /**
     * 星、星座を描画
     *
     * @param render_stage レンダーステージ
     * @param width        canvasのwidth
     * @param height       canvasのheight 
     * @param gocs_to_view gocs_to_view
     */
    draw( render_stage: RenderStage, width: number, height: number, gocs_to_view: Matrix ): void
    {
        if ( !this._loaded ) {
            return;
        }

        const near = 0.5 * PARSEC_M;
        const far = 55000 * PARSEC_M;

        // キャンバスの横幅に対する高さの比
        const aspect = height / width;

        // fov を対角線画角と解釈して単位サイズを求める
        // (単位空間の水平方向 1 に対する近接平面上での寸法)
        const hfov = render_stage.viewer.camera.fov * GeoMath.DEGREE / 2;  // 半画角 (radians)
        const unit = near * Math.tan( hfov ) / Math.sqrt( 1 + aspect * aspect );

        // 近接平面上での平面位置
        const   left = -unit;
        const  right = +unit;
        const bottom = -unit * aspect;
        const    top = +unit * aspect;

        const view_to_clip = GeoMath.frustum_matrix( left, right, bottom, top, near, far, this._matrix_cache );

        const gocs_to_clip_parsec = GeoMath.mul_PzA( view_to_clip, gocs_to_view, this._matrix_cache );

        const scale = Math.sqrt( width * width + height * height ) / render_stage.viewer.camera.fov / ( 48.0 - this._intensity * 40.0 );

        const points_state = ExtrasState.brighten( render_stage.ldr_output );

        if ( this._milkyway_visibility ) {
            const milkyWayMaterial = this._milkyWayMaterial!;
            render_stage.extras_pass.encodeMesh( milkyWayMaterial, this._milkyWayMesh, ExtrasState.ALPHA_INSIDE, () => {
                milkyWayMaterial.setParameter( render_stage, gocs_to_clip_parsec, this._longitude_matrix, this._milkyway_intensity );
            } );
        }

        if ( this._constellation_visibility ) {
            const constellationMaterial = this._constellationMaterial!;
            render_stage.extras_pass.encodeMesh( constellationMaterial, this._constellationMesh, points_state, () => {
                constellationMaterial.setParameter( render_stage, gocs_to_clip_parsec, this._longitude_matrix, this._line_color );
            } );
        }

        if ( this._visibility ) {
            const material = this._material!;
            render_stage.extras_pass.encodeMesh( material, this._mesh, points_state, () => {
                material.setParameter( render_stage, gocs_to_clip_parsec, this._longitude_matrix, scale );
            } );
        }
    }
}



export default StarVisualizer;
