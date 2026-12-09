import Primitive from "../Primitive";
import RenderStage from "../RenderStage";
import RenderState from "../gpu/RenderState";


/** 不透明プリミティブのレンダーステート */
const OPAQUE_STATE = new RenderState( { blend: null, depth_write: true } );

/** 半透明プリミティブ (SCENE) のレンダーステート。前乗算の式 (C = Cs + (1 - As) Cd、α は変えない) */
const TRANSLUCENT_STATE = new RenderState( { blend: RenderState.PREMULTIPLIED_BLEND, depth_write: false } );

/** 半透明プリミティブ (RID) のレンダーステート。半透明のマテリアルでもブレンドしない */
const TRANSLUCENT_RID_STATE = new RenderState( { blend: null, depth_write: false } );


/**
 * ベクトルタイルの描画処理
 */
export class Renderer {

    /**
     * @param stage      - 現行のレンダリングステージ
     * @param primitives - 描画対象の描画プリミティブ
    */
    constructor( stage:      RenderStage,
                 primitives: Iterable<Primitive> )
    {
        // プリミティブの振り分け
        const op_prims: Primitive[] = [];
        const tp_prims: Primitive[] = [];

        for ( const primitive of primitives ) {
            if ( !primitive.isVisible( stage ) ) {
                // 不可視なので描画を省略
                continue;
            }
            // ここで primitive.sort_z が設定されている

            if ( primitive.isTranslucent( stage ) ) {
                tp_prims.push( primitive );
            }
            else {
                op_prims.push( primitive );
            }
        }

        // プロパティを初期化
        this._op_primitives = op_prims;
        this._tp_primitives = tp_prims;
    }


    /**
     * ベクトルタイルの描画を実行
     */
    run( stage: RenderStage ): void
    {
        stage.encodeOpaquePrimitives( this._op_primitives, OPAQUE_STATE );
        this._draw_translucent_primitives( stage );
    }


    /**
     * 半透明プリミティブを整列してから描画
     */
    private _draw_translucent_primitives( stage: RenderStage ): void
    {
        const primitives = this._tp_primitives;

        // 半透明プリミティブの整列: 遠方 -> 近接 (Z 昇順)
        primitives.sort( function( a, b ) { return a.sort_z - b.sort_z; } );

        const scene = stage.getRenderTarget() === RenderStage.RenderTarget.SCENE;
        const state = scene ? TRANSLUCENT_STATE : TRANSLUCENT_RID_STATE;
        for ( const primitive of primitives ) {
            stage.encodeOrSkipPrimitive( primitive, state );
        }
    }


    // 不透明プリミティブ
    private readonly _op_primitives: Primitive[];

    // 半透明プリミティブ
    private readonly _tp_primitives: Primitive[];

}
