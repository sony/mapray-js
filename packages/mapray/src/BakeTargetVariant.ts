import Entity from "./Entity";


/**
 * ベイク先をバリアントに格納するための変換
 *
 * 線と多角形のバリアントで同じ 2 ビットを使う。0 はベイクしないことを表す。
 *
 * @internal
 */
namespace BakeTargetVariant {


/** バリアントが持つベイク先の名前 */
export type Name = "GROUND" | "STRUCTURE" | "GROUND_AND_STRUCTURE";


/** ベイク先を格納するビット数 */
export const BITS = 2;


/** 名前から符号への対応。符号と名前の対応をここだけで決める */
const CODES: { readonly [name in Name]: number } = {
    GROUND:               1,
    STRUCTURE:            2,
    GROUND_AND_STRUCTURE: 3,
};


/** {@link CODES} の逆引き。名前を足したときに書き足す所を 1 か所にするため、表から作る */
const NAMES = new Array<Name | undefined>( 1 << BITS ).fill( undefined );
for ( const name of Object.keys( CODES ) as Name[] ) {
    NAMES[CODES[name]] = name;
}


/**
 * ベイク先の符号 (1〜3)
 *
 * ベイク先を指定しなければ地表と構造物の両方を対象にする。
 *
 * @param bake_target - ベイク先。未指定は両方
 */
export function codeOf( bake_target: Entity.BakeTarget | undefined ): number
{
    switch ( bake_target ) {
    case undefined:
    case Entity.BakeTarget.GROUND_AND_STRUCTURE: return CODES.GROUND_AND_STRUCTURE;
    case Entity.BakeTarget.GROUND:               return CODES.GROUND;
    case Entity.BakeTarget.STRUCTURE:            return CODES.STRUCTURE;
    }
    // ベイク先を足したときに、ここで型エラーにする
    const unmapped: never = bake_target;
    throw new Error( `mapray: unmapped bake target: ${unmapped}` );
}


/**
 * 地表と構造物を合成した深度テクスチャを読むか
 *
 * 両方へベイクするときだけ合成した 1 枚を読み、片方だけなら、その片方の深度テクスチャを読む。
 *
 * @param bake - バリアントのベイク先
 */
export function readsCombinedDepth( bake: Name ): boolean
{
    switch ( bake ) {
    case "GROUND_AND_STRUCTURE": return true;
    case "GROUND":
    case "STRUCTURE":            return false;
    }
    // ベイク先を足したときに、ここで型エラーにする
    const unmapped: never = bake;
    throw new Error( `mapray: unmapped bake target: ${unmapped}` );
}


/**
 * 符号の名前。0 はベイクしないので `undefined`
 *
 * @param bits - 下位 {@link BITS} ビットにベイク先を格納した値
 */
export function nameOf( bits: number ): Name | undefined
{
    return NAMES[bits & ( ( 1 << BITS ) - 1 )];
}


} // namespace BakeTargetVariant


/** @internal */
export default BakeTargetVariant;
