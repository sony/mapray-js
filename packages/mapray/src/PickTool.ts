import { Vector3, Matrix } from "./GeoMath";
import GLEnv from "./GLEnv";
import FrameBuffer from "./FrameBuffer";
import TextureFormat from "./gpu/TextureFormat";
import Device from "./gpu/Device";
import GpuTexture from "./gpu/GpuTexture";
import RenderPipeline from "./gpu/RenderPipeline";
import RenderState from "./gpu/RenderState";
import PipelineOptionCache from "./gpu/PipelineOptionCache";
import type RenderPass from "./gpu/RenderPass";
import type RenderPassEncoder from "./gpu/RenderPassEncoder";
import type BindGroup from "./gpu/BindGroup";
import Camera from "./Camera";
import DepthReadbackPipeline from "./DepthReadbackPipeline";
import RidReadbackPipeline from "./RidReadbackPipeline";
import DrawPass from "./DrawPass";
import type { DirectDrawSource } from "./DrawRecorder";
import PostProcessQuad from "./PostProcessQuad";
import FeatureIdReadbackPipeline from "./FeatureIdReadbackPipeline";
import GeoMath from "./GeoMath";

import { decodeFeatureId } from "./PickFeatureId";


/**
 * 深度をコピーするときのレンダーステート
 *
 * コピー先に深度のアタッチメントが無いので `depthFunc( ALWAYS )` と同じ意味になる
 */
const DEPTH_READ_STATE = new RenderState( {
    depth_test: false, depth_write: false, cull: RenderState.CullMode.NONE } );


/**
 * リパックのパイプラインのディスクリプタ
 *
 * @param build - `*ReadbackPipeline.option`。これ自身がバリアントのキーになる
 * @param pass  - 描画先
 */
function readbackOption( build: ( pass: RenderPass, render_state: RenderState ) => RenderPipeline.Option,
                         pass:  RenderPass ): RenderPipeline.Option
{
    return PipelineOptionCache.get( build, pass, DEPTH_READ_STATE, build );
}


/** リパックの 1 描画。uniform を持たず、読むテクスチャを {@link resources} でバインドする */
class ReadbackDrawSource implements DirectDrawSource {

    /**
     * @param quad - 頂点を出す矩形
     */
    constructor( quad: PostProcessQuad.QuadGeometry )
    {
        this._quad = quad;
    }

    readonly draw_format = null;
    readonly draw_values = {};

    resources: BindGroup.Resources = {};

    emit( encoder: RenderPassEncoder ): void { this._quad.emit( encoder ); }

    private readonly _quad: PostProcessQuad.QuadGeometry;

}


/**
 * マウスピック処理に関連する処理を行う
 * @internal
 */
class PickTool {

    private _glenv: GLEnv;

    /** width of pick canvas */
    private _width: number;

    /** height of pick canvas */
    private _height: number;

    private _camera: Camera;

    private _frame_buffer: FrameBuffer;

    private _depth_to_color_frame_buffer: FrameBuffer;

    /** 読み戻しのリパックに描くフルスクリーンクアッド */
    private readonly _quad: PostProcessQuad.QuadGeometry;

    /** リパックの描画の中身 */
    private readonly _readback_draw: ReadbackDrawSource;

    /** リパックのパス */
    private readonly _readback_pass: DrawPass;

    // texture作成用のフレームバッファオブジェクト
    private _frame_buffer_for_ground_texture: FrameBuffer;
    private _frame_buffer_for_structure_texture: FrameBuffer;
    private _frame_buffer_for_ground_and_structure_texture: FrameBuffer;


    /**
     * @param glenv     WebGL 環境
     */
    constructor( glenv: GLEnv, option: PickTool.Option = {} ) {
        this._glenv = glenv;
        const direct_read = this._readsDirectly();

        this._width  = option.width  || 11;
        this._height = option.height || 11;

        this._camera = new Camera({ width: this._width, height: this._height });

        // COLOR_ATTACHMENT0: RID (4 bit x4 のニブル 16bit を RGBA8 に格納)
        // COLOR_ATTACHMENT1: feature ID (b3dtile はパレットインデックス、3D Tiles は feature_id。RGBA8 = 32bit、MRT で同時出力)
        // ここで作る描画先へのパスはどれもディザリングをしない。値が 1 でもずれると別のオブジェクトを返す
        this._frame_buffer = new FrameBuffer( this._glenv, this._width, this._height, {
            color_containers: [ this._createRidColorContainer(), this._createRGBA8ColorContainer() ],
            depth_container: this._createDepthContainer(),
            dither: false,
        } as FrameBuffer.Option );

        // WebGL2 の depth.frag は中央の 1 texel しかサンプリングしないので 1x1 で足りる。
        // WebGPU は RID のリパック (ピクセル位置でルックアップする) にも使うので窓と同じ大きさにする
        this._depth_to_color_frame_buffer = direct_read
            ? new FrameBuffer( this._glenv, 1, 1, {
                color_containers: [ this._createR32FColorContainer() ],
                dither: false,
            } )
            : new FrameBuffer( this._glenv, this._width, this._height, {
                color_containers: [ this._createReadbackColorContainer() ],
                dither: false,
            } );

        this._quad          = new PostProcessQuad.QuadGeometry( this._glenv.device );
        this._readback_draw = new ReadbackDrawSource( this._quad );
        this._readback_pass = new DrawPass( this._glenv );

        // BAKE エンティティの種別判定が読むのは深度だけ。
        const depth_only = () => new FrameBuffer( this._glenv, this._width, this._height, {
            depth_container: this._createDepthContainer(),
            dither: false,
        } );
        this._frame_buffer_for_ground_texture = depth_only();
        this._frame_buffer_for_structure_texture = depth_only();
        this._frame_buffer_for_ground_and_structure_texture = depth_only();
    }

    get frame_buffer_for_ground_texture(): FrameBuffer
    {
        return this._frame_buffer_for_ground_texture;
    }

    get frame_buffer_for_structure_texture(): FrameBuffer
    {
        return this._frame_buffer_for_structure_texture;
    }

    get frame_buffer_for_ground_and_structure_texture(): FrameBuffer
    {
        return this._frame_buffer_for_ground_and_structure_texture;
    }


    /**
     * RID を描くアタッチメント
     *
     * RID は 4 bit 刻みで符号化され、読み出し側は 8 bit 値を `/ 17` で戻す。`k / 15 * 255 = k * 17`
     * と整数に乗るので、RGBA8 でも値は変わらない (WebGPU に rgba4unorm が無い)。
     */
    private _createRidColorContainer() /* auto-type */
    {
        if ( !this._readsDirectly() ) {
            // リパックパス (`RidReadbackPipeline`) が読むのでサンプリングできる形で確保する
            return {
                type: FrameBuffer.ContainerType.TEXTURE,
                option: {
                    format: TextureFormat.Format.RGBA8,
                },
            };
        }
        return {
            type: FrameBuffer.ContainerType.RENDER_BUFFER,
            option: {
                format: TextureFormat.Format.RGBA8,
            },
        };
    }

    /** feature ID (b3dtile のパレットインデックス / 3D Tiles の feature_id) 用の RGBA8 レンダーバッファ (COLOR_ATTACHMENT1) */
    private _createRGBA8ColorContainer() /* auto-type */
    {
        if ( !this._readsDirectly() ) {
            // リパックパス (`FeatureIdReadbackPipeline`) が読むのでサンプリングできる形で確保する
            return {
                type: FrameBuffer.ContainerType.TEXTURE,
                option: {
                    format: TextureFormat.Format.RGBA8,
                },
            };
        }
        return {
            type: FrameBuffer.ContainerType.RENDER_BUFFER,
            option: {
                format: TextureFormat.Format.RGBA8,
            },
        };
    }

    /** WebGL2 で深度をコピーするアタッチメント。`R32F` へ float を書いて float のまま読む */
    private _createR32FColorContainer() /* auto-type */
    {
        return {
            type: FrameBuffer.ContainerType.RENDER_BUFFER,
            option: {
                format: TextureFormat.Format.R32F,
            },
        };
    }


    /**
     * WebGPU で深度と RID をリパックするアタッチメント
     *
     * 同期読み出しはキャンバス経由の 8bit しか無いので `RGBA8` へ詰め、コピー元にする
     */
    private _createReadbackColorContainer() /* auto-type */
    {
        return {
            type: FrameBuffer.ContainerType.RENDER_BUFFER,
            option: {
                format: TextureFormat.Format.RGBA8,
                copy_src: true,
            },
        };
    }


    /**
     * 深度コンテナを作成します
     */
    private _createDepthContainer() /* auto-type */
    {
        return {
            type: FrameBuffer.ContainerType.TEXTURE,
            option: {
                format: TextureFormat.Format.DEPTH24_STENCIL8,
            },
        };
    }


    /**
     * ピック用カメラを返却する。同じインスタンスが返却される。
     * @param viewer_camera Viewreのカメラ
     */
    pickCamera( viewer_camera: Camera ): Camera
    {
        const cw = viewer_camera.canvas_size.width;
        const ch = viewer_camera.canvas_size.height;
        this._camera.copyViewParameters( viewer_camera );
        const hfov_rad = viewer_camera.fov * GeoMath.DEGREE / 2;
        const cw2 = this._camera.canvas_size.width;
        const ch2 = this._camera.canvas_size.height;
        const hfov_rad2 = Math.atan( Math.sqrt( cw2*cw2 + ch2*ch2 ) * Math.tan( hfov_rad ) / Math.sqrt( cw*cw + ch*ch ) );
        this._camera.fov  = 2 * hfov_rad2 / GeoMath.DEGREE;
        return this._camera;
    }

    getFrameBuffer()
    {
        return this._frame_buffer;
    }


    /**
     * Scene描画処理直前に呼ばれる
     */
    beforeRender(): void
    {
        this._frame_buffer.bind();
    }


    /**
     * Scene描画処理直後に呼ばれる
     */
    afterRender(): void
    {
        this._frame_buffer.unbind();
    }


    /**
     * Scene描画処理がキャンセルされたときに呼ばれる
     */
    renderCanceled(): void
    {
        this._frame_buffer.unbind();
    }


    /**
     * ridを、描画済みテクスチャから読む（1ステップ前の値が返却される）
     */
    readRid(): number
    {
        let startRid = 0;
        DEBUG: {
            startRid = Date.now();
        }

        let rid: number;
        if ( this._readsDirectly() ) {
            // 4bit x4 の値が 8bit x4 に格納されている。
            const pixel = this._readCenter( this._frame_buffer );
            rid = (
                Math.round( pixel[0] / 17 ) << 12 |
                Math.round( pixel[1] / 17 ) <<  8 |
                Math.round( pixel[2] / 17 ) <<  4 |
                Math.round( pixel[3] / 17 )
            );
        }
        else {
            // キャンバス経由の読み出しは α を失うので、16bit を R (上位) と G (下位) へ置き直してから読む (`rid_readback.frag.wgsl`)
            const pixel = this._readRepacked( RidReadbackPipeline.option, this._frame_buffer.colorAttachment( 0 )! );
            rid = pixel[0] * 256 + pixel[1];
        }

        DEBUG: {
            const endRid = Date.now();
            if ( endRid - startRid > 7 ) {
                console.log("Render and Read Index: " + (endRid - startRid) + "ms");
            }
        }

        return rid;
    }


    /**
     * feature ID を 2 枚目カラーアタッチメント (COLOR_ATTACHMENT1) から読む。
     *
     * RID (COLOR_ATTACHMENT0) が b3dtile か 3D Tiles のタイルを指すときだけ意味を持つ。
     * 値は b3dtile ではパレットインデックス、3D Tiles では feature_id。RID パスの
     * シェーダが RGBA8 (下位バイトから) で焼いているので 32bit へ復元する。
     * float 経由なので厳密表現は 2^24 まで (3D Tiles のスタイルテクスチャと同じ制約)。
     */
    readFeatureId(): number
    {
        let pixel: Uint8Array;
        if ( this._readsDirectly() ) {
            pixel = this._readCenter( this._frame_buffer, 1 );
        }
        else {
            // キャンバス経由の読み出しは α を失うので、下位 3 バイトをリパックしてから読む (`feature_id_readback.frag.wgsl`)
            pixel = this._readRepacked( FeatureIdReadbackPipeline.option, this._frame_buffer.colorAttachment( 1 )! );
            pixel[3] = 0;
        }

        // 符号化と対になる復元は PickFeatureId.decodeFeatureId() が持つ。
        return decodeFeatureId( pixel, 0 );
    }


    /**
     * 深度値を、描画済みテクスチャから読み（1ステップ前の値が返却される）、Gocs座標系に変換する
     * @param view_to_clip View座標系からクリップ座標系への変換マトリックス
     * @param view_to_gocs View座標系からView座標系への変換マトリックス
     */
    readDepth( view_to_clip: Matrix, view_to_gocs: Matrix ): Vector3
    {
        let startDepth = 0;
        DEBUG: {
            startDepth = Date.now();
        }

        const point = this._unprojectDepth( this._readDepthValue(), view_to_clip, view_to_gocs );

        DEBUG: {
            const endDepth = Date.now();
            if ( endDepth - startDepth > 7 ) {
                console.log("Render and Read Depth: " + (endDepth - startDepth) + "ms");
            }
        }

        return point;
    }


    /**
     * 深度バッファの値から GOCS の位置を復元する
     *
     * @param depth        - 深度バッファの値 [0..1]
     * @param view_to_clip - View座標系からクリップ座標系への変換マトリックス
     * @param view_to_gocs - View座標系からGOCS座標系への変換マトリックス
     */
    private _unprojectDepth( depth: number, view_to_clip: Matrix, view_to_gocs: Matrix ): Vector3
    {
        const depth_clip = 2.0 * depth - 1.0; // [0.0 〜 1.0] => [-1.0 〜 1.0]

        const vtc = view_to_clip;

        // クリップ座標 (0, 0, depth_clip) を view_to_clip の逆変換で View 座標系に戻した同次座標
        const v = [
            vtc[8] / vtc[0],
            vtc[9] / vtc[5],
            -1.0,
            (depth_clip + vtc[10]) / vtc[14]
        ];

        const m = view_to_gocs;
        const w = m[3]*v[0] + m[7]*v[1] + m[11]*v[2] + m[15]*v[3];
        return GeoMath.createVector3([
                ( m[0]*v[0] + m[4]*v[1] + m[ 8]*v[2] + m[12]*v[3] ) / w,
                ( m[1]*v[0] + m[5]*v[1] + m[ 9]*v[2] + m[13]*v[3] ) / w,
                ( m[2]*v[0] + m[6]*v[1] + m[10]*v[2] + m[14]*v[3] ) / w
        ]);
    }


    private _depthReadbackOption(): RenderPipeline.Option
    {
        return readbackOption( DepthReadbackPipeline.option, this._depth_to_color_frame_buffer.render_pass );
    }


    /**
     * フルスクリーンクアッドで 1 枚を `_depth_to_color_frame_buffer` へコピーする
     *
     * @param option - コピーするパイプラインのディスクリプタ。読むテクスチャは `u_sampler`
     * @param source - 読むテクスチャ
     */
    private _drawQuad( option: RenderPipeline.Option,
                       source: GpuTexture ): void
    {
        const fb   = this._depth_to_color_frame_buffer;
        const draw = this._readback_draw;
        // WebGL2 はテクスチャ側にサンプリングの設定を持たせている。サンプラを渡さなければ、WebGPU だけ
        // fillBindGroupResources がテクスチャの sampler_state で埋める
        draw.resources = { "u_sampler": source };

        this._readback_pass.run( fb.render_pass, fb.targets, encoder => {
            this._readback_pass.recorder.encodeDirect( encoder, option, draw );
        } );
    }


    /**
     * 深度バッファの中央の値を読む
     *
     * 深度のアタッチメントはどちらのバックエンドでも直接読めないので、フルスクリーンクアッドで色の描画先へコピーしてから読む。
     *
     * @return 深度バッファの値 [0..1]
     */
    private _readDepthValue(): number
    {
        this._drawQuad( this._depthReadbackOption(), this._frame_buffer.depthTexture()! );

        const fb = this._depth_to_color_frame_buffer;
        if ( this._readsDirectly() ) {
            // 1x1 の R32F なので、中央は (0, 0)
            return this._glenv.device.readTargetSync( fb.render_pass, fb.targets, 1, 1, { float: true } )[0];
        }
        // WebGPU は同期の float 読み出しが無いので、RGBA8 へ 24bit 固定小数で入れてある
        const pixel = this._readCenter( fb );
        return ( pixel[0] * 65536 + pixel[1] * 256 + pixel[2] ) / 16777215;
    }


    /**
     * 描画先の値をそのまま読めるか ({@link Device.Feature.DIRECT_READ})
     *
     * 読めなければ、α と float を RGBA8 の色へリパックしてから読む。
     */
    private _readsDirectly(): boolean
    {
        return this._glenv.device.features.has( Device.Feature.DIRECT_READ );
    }


    /**
     * 1 枚をリパックして `_depth_to_color_frame_buffer` へ描き、その中央の 1 ピクセルを読む (描画先を直接読めないとき)
     *
     * @param build  - リパックするパイプラインのディスクリプタを作る関数
     * @param source - 読むテクスチャ
     */
    private _readRepacked( build:  ( pass: RenderPass, render_state: RenderState ) => RenderPipeline.Option,
                           source: GpuTexture ): Uint8Array
    {
        const fb = this._depth_to_color_frame_buffer;
        this._drawQuad( readbackOption( build, fb.render_pass ), source );
        return this._readCenter( fb );
    }


    /**
     * 描画先の中央の 1 ピクセルを RGBA の 8bit で読む
     *
     * 中央は、下端を原点とする座標で `( width >> 1, height >> 1 )` のピクセル。幅や高さが偶数なら、中央の 4 ピクセルのうち右上になる。
     * {@link Device.readTargetSync} は上端が原点なので、y を変換して渡す。
     *
     * @param fb          - 読む描画先
     * @param color_index - 色のアタッチメントの番号
     */
    private _readCenter( fb: FrameBuffer, color_index: number = 0 ): Uint8Array
    {
        return this._glenv.device.readTargetSync( fb.render_pass, fb.targets, 1, 1, {
            x: fb.width >> 1,
            y: fb.height - 1 - ( fb.height >> 1 ),
            color_index,
        } );
    }


    dispose()
    {
        this._frame_buffer.dispose();
        this._depth_to_color_frame_buffer.dispose();
        this._frame_buffer_for_ground_texture.dispose();
        this._frame_buffer_for_structure_texture.dispose();
        this._frame_buffer_for_ground_and_structure_texture.dispose();

        this._quad.destroy();
    }


    get width(): number { return this._width; }


    get height(): number { return this._height; }

}



namespace PickTool {



export interface Option {
    width?: number;
    height?: number;
}



} // PickTool



export default PickTool;
