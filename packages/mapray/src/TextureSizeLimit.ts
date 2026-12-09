import type GLEnv from "./GLEnv";
import type Entity from "./Entity";
import { LogCode, LogLevel } from "./MaprayError";


/**
 * テクスチャの大きさ (画素)
 *
 * @internal
 */
export interface TextureSize {
    width: number;
    height: number;
}


/**
 * 点エンティティが作るテクスチャの大きさを、デバイスが作れるテクスチャの 1 辺の上限と比べる
 *
 * @internal
 */
export class TextureSizeLimit {

    private readonly _glenv: GLEnv;

    private _max?: number;


    /**
     * @param glenv  テクスチャを作る描画環境
     */
    constructor( glenv: GLEnv )
    {
        this._glenv = glenv;
    }


    /**
     * デバイスが作れるテクスチャの 1 辺の上限
     */
    get max(): number
    {
        return this._max ??= this._glenv.device.limits.max_texture_dimension_2d;
    }


    /**
     * 幅か高さが上限を超えるか
     */
    exceeds( size: Readonly<TextureSize> ): boolean
    {
        const max = this.max;
        return size.width > max || size.height > max;
    }


    /**
     * 上限を超えるテクスチャを作らずにエンティティを描かないことを、`exceeded_limit` の error で記録する
     *
     * 同じ `subject` は {@link Entity.__clearRenderValueLog} を呼ぶまで 1 回だけ出す。
     *
     * @param entity   描かないエンティティ
     * @param feature  ログの `feature`
     * @param subject  ログの文でテクスチャの大きさを指す英語の名詞句。印の鍵も兼ねる
     * @param size     作ろうとしたテクスチャの大きさ
     */
    logExceeded( entity: Entity, feature: string, subject: string, size: Readonly<TextureSize> ): void
    {
        const message = subject + " is " + size.width + "x" + size.height + " pixels, more than the device limit " + this.max + "; the entity is not drawn";
        entity.__logRenderValueOnce( feature, subject, LogLevel.ERROR, LogCode.EXCEEDED_LIMIT, message );
    }

}
