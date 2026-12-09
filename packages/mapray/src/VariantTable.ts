import type PipelineOptionCache from "./gpu/PipelineOptionCache";


/**
 * ビットの組に対応するバリアントのキャッシュ
 *
 * 同じビットの組には同じオブジェクトを返すため、{@link PipelineOptionCache} のキーに使える。
 * 描画ごとにバリアントが変わる場合は、描画時に {@link of} で取得する。
 *
 * @internal
 */
class VariantTable<V extends object> {

    /**
     * @param make - ビットの組からバリアントを作る。組ごとに 1 回だけ呼ぶ
     */
    constructor( make: ( bits: number ) => V )
    {
        this._make     = make;
        this._variants = [];
    }


    /**
     * 同じビットの組には、直下のプロパティを凍結した同じバリアントを返す
     *
     * @param bits - 0 以上の整数
     */
    of( bits: number ): Readonly<V>
    {
        return this._variants[bits] ??= Object.freeze( this._make( bits ) );
    }


    private readonly _make: ( bits: number ) => V;
    private readonly _variants: Readonly<V>[];

}


/** @internal */
export default VariantTable;
