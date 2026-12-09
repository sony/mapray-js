import FrameTextures from "./FrameTextures";
import BindGroupLayout from "./gpu/BindGroupLayout";
import RenderPipeline from "./gpu/RenderPipeline";


/**
 * 受光するマテリアルのバインドの定義
 *
 * 影のブロック `u_shadow` と点光源のブロック `u_punctual` のエントリと値は `StageBlocks` が持つ。
 *
 * @internal
 */
class ReceiverLighting {

    /**
     * 受光するマテリアルのフレームのグループのエントリ
     *
     * 大気 LUT の 3 枚と、受ける光に応じて影のマップ・ライトグリッドとライトの値・Sky-View LUT を、この順に続いた番号で並べる。
     * 定義は {@link FrameTextures.entriesOf} が持つ。
     *
     * @param option        - 受ける光
     * @param first_binding - 最初のエントリのバインディング番号
     * @param visibility    - {@link FrameTextures.entriesOf} と同じ
     */
    static frameEntries( option:        ReceiverLighting.Frame,
                         first_binding: number,
                         visibility:    BindGroupLayout.Visibility = BindGroupLayout.Visibility.BOTH ): BindGroupLayout.Entry[]
    {
        const names: FrameTextures.Name[] = [ "u_aerial_perspective_lut", "u_transmittance_lut", "u_multi_scattering_lut" ];
        if ( option.shadow )   names.push( "u_shadowMapArray" );
        if ( option.punctual ) names.push( "u_punctual_cells", "u_punctual_list", "MaprayPunctualLights" );
        if ( option.sky_view ) names.push( "u_sky_view_lut", "u_moon_sky_view_lut" );
        return FrameTextures.entriesOfAll( names, first_binding, visibility );
    }

}


namespace ReceiverLighting {


export interface Frame {

    /** CSM 影を受ける */
    shadow: boolean;

    /** ライトグリッドを受ける */
    punctual: boolean;

    /** Sky-View LUT と月の Sky-View LUT をサンプリングする */
    sky_view: boolean;

}


/** 地表・B3D・3D Tiles がグループ 2 に置くフレームのバインディング。大気の LUT と影のマップ */
export const SHADOW_FRAME_BINDINGS = new BindGroupLayout( 2, ReceiverLighting.frameEntries( { shadow: true, punctual: false, sky_view: false }, 0 ) );


/** {@link SHADOW_FRAME_BINDINGS} の点光源を受けるバリアント。格子の 2 枚とライトの値のブロックを足す */
export const PUNCTUAL_FRAME_BINDINGS = new BindGroupLayout( 2, ReceiverLighting.frameEntries( { shadow: true, punctual: true, sky_view: false }, 0 ) );


/** バリアントのバインドグループレイアウトの並びと、そのテクスチャのユニット番号 */
export interface Bindings {
    readonly layouts: readonly BindGroupLayout[];
    readonly units:   RenderPipeline.TextureUnits;
}


/** {@link Bindings} を作る。並びは凍結する */
export function makeBindings( layouts: BindGroupLayout[] ): Bindings
{
    return Object.freeze( { layouts: Object.freeze( layouts ), units: RenderPipeline.textureUnits( layouts ) } );
}


/**
 * 地表・B3D・3D Tiles のバリアントの {@link Bindings} を選ぶ関数を作る
 *
 * フレームのグループを持つバリアントは `[ draw, image, フレーム ]` の並びで、フレームは点光源を受けるかで
 * {@link PUNCTUAL_FRAME_BINDINGS} と {@link SHADOW_FRAME_BINDINGS} を使い分ける。
 *
 * @param no_frame - フレームのグループを持たないバリアント (RID・影のキャスタ) の並び
 * @param draw     - 描画ごとの uniform のグループ
 * @param image    - 画像のグループ
 */
export function frameVariantBindings( no_frame: BindGroupLayout[],
                                      draw:     BindGroupLayout,
                                      image:    BindGroupLayout ): ( frame: boolean, punctual?: boolean ) => Bindings
{
    const without_frame = makeBindings( no_frame );
    const shadow        = makeBindings( [ draw, image, SHADOW_FRAME_BINDINGS ] );
    const punctual      = makeBindings( [ draw, image, PUNCTUAL_FRAME_BINDINGS ] );
    return ( frame, has_punctual ) => !frame ? without_frame : has_punctual ? punctual : shadow;
}


} // namespace ReceiverLighting


export default ReceiverLighting;
