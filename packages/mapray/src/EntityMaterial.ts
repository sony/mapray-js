import Material, { registerBuiltinMaterial } from "./Material";
import GeoMath, { Matrix } from "./GeoMath";
import RenderStage from "./RenderStage";
import GLEnv from "./GLEnv";
import type Primitive from "./Primitive";
import type GpuTexture from "./gpu/GpuTexture";
import { cfa_assert } from "./util/assertion";


/**
 * エンティティ・マテリアル
 *
 * このクラスは、{@link RenderStage.getRenderTarget()} の値により異なる動作をする。
 *
 * - {@link RenderStage.RenderTarget.SCENE} の場合は、通常通り描画を行う。
 *   {@link setParameters} は、描画に必要な全てのパラメータを設定します。
 * - {@link RenderStage.RenderTarget.RID} の場合は、
 *   {@link setParameters} は、RID描画に必要なパラメータのみ設定します（一般にテクスチャや色情報は除外される）。
 *   このクラスでの実装は、{@link setParameters} により、`u_rid` が設定されるようになっています。
 *
 * @internal
 */
abstract class EntityMaterial extends Material {

    /**
     * @param glenv   - WebGL 環境
     * @param vs_code - 頂点シェーダのソースコード。渡したときだけ GL のプログラムを作る ({@link Material} の構築子)
     * @param fs_code - フラグメントシェーダのソースコード
     */
    protected constructor( glenv: GLEnv, vs_code?: string, fs_code?: string )
    {
        super( glenv, vs_code, fs_code );
    }


    /**
     * 背景との混合が必要か？
     *
     * @param stage     - レンダリングステージ
     * @param primitive - プリミティブ
     *
     * @return 背景との混合が必要なとき `true`, それ以外のとき `false`
     *
     * @defaultValue `false`
     *
     * @virtual
     */
    isTranslucent( stage:     RenderStage,
                   primitive: Primitive ): boolean
    {
        return false;
    }


    /**
     * 裏面も描画するか (描画中だけ CULL_FACE を無効にする)
     *
     * @param primitive - プリミティブ
     * @defaultValue `false`
     * @virtual
     * @internal
     */
    isDoubleSided( primitive: Primitive ): boolean
    {
        return false;
    }


    /**
     * この draw で実際にバインドするマテリアルを返す
     *
     * ステージの状態で shader variant を差し替えるための hook。既定は自分自身。
     *
     * @param stage - レンダリングステージ
     * @virtual
     * @internal
     */
    selectDrawMaterial( stage: RenderStage ): EntityMaterial
    {
        return this;
    }


    /**
     * マテリアルパラメータを設定
     *
     * @param stage     - レンダリングステージ
     * @param primitive - プリミティブ
     *
     * @virtual
     */
    setParameters( stage:     RenderStage,
                   primitive: Primitive ): void
    {
        if (stage.getRenderTarget() === RenderStage.RenderTarget.RID) {
            cfa_assert( primitive.rid !== undefined );
            const format = this.draw_uniforms;
            if ( format !== null ) {
                this.sendUniforms( format, { u_rid: this._ridVector( primitive.rid ) } );
            }
        }
    }


    /**
     * `u_obj_to_clip` 変数を設定
     *
     * @param stage     - レンダリングステージ
     * @param primitive - プリミティブ
     */
    protected setObjToClip( stage:     RenderStage,
                            primitive: Primitive ): void
    {
        const obj_to_gocs = primitive.transform;
        const obj_to_clip = EntityMaterial._obj_to_clip;

        // obj_to_clip = gocs_to_clip * obj_to_gocs
        GeoMath.mul_GA( stage.gocs_to_clip, obj_to_gocs, obj_to_clip );

        const format = this.draw_uniforms;
        if ( format !== null ) {
            this.sendUniforms( format, { u_obj_to_clip: obj_to_clip } );
        }
    }


    /**
     * `u_obj_to_view` 変数を設定
     *
     * @param stage     - レンダリングステージ
     * @param primitive - プリミティブ
     */
    protected setObjToView( stage:     RenderStage,
                            primitive: Primitive ): void
    {
        const obj_to_view = this.objToView( stage, primitive );

        const format = this.draw_uniforms;
        if ( format !== null ) {
            this.sendUniforms( format, { u_obj_to_view: obj_to_view } );
        }
    }


    /**
     * `u_obj_to_view` の値を計算する
     *
     * 返す行列は使い回しの一時領域なので、次の呼び出しまでに使い切ること。
     *
     * @param stage     - レンダリングステージ
     * @param primitive - プリミティブ
     *
     * @internal
     */
    protected objToView( stage:     RenderStage,
                         primitive: Primitive ): Matrix
    {
        const obj_to_view = EntityMaterial._obj_to_view;

        // obj_to_view = gocs_to_view * obj_to_gocs
        GeoMath.mul_AA( stage.gocs_to_view, primitive.transform, obj_to_view );

        return obj_to_view;
    }

    /**
     * 深度テクスチャをバインドする
     *
     * 描画先が深度を持たないフレームは何もしない。ユニットはレイアウトの既定で埋まる。
     *
     * @param unit    - テクスチャユニット番号
     * @param texture - 深度テクスチャ、無いときは `null`
     * @internal
     */
    protected bindDepthTexture( unit: number, texture: GpuTexture | null ): void
    {
        if ( texture !== null ) this.bindGpuTexture( unit, texture );
    }


    private static readonly _obj_to_clip = GeoMath.createMatrixf();  // 計算用一時領域
    private static readonly _obj_to_view = GeoMath.createMatrixf();  // 計算用一時領域

}


export default EntityMaterial;


registerBuiltinMaterial( EntityMaterial );
