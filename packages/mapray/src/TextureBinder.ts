/**
 * テクスチャユニットのバインド状態を取得する。
 *
 * 実体は WebGL コンテキストの {@link WebGL2Device} が持つ {@link WebGL2TextureBinder} である。
 * `TextureBinder.of( gl )` はその実体を返す。
 *
 * @internal
 */
import WebGL2TextureBinder from "./gpu/webgl2/WebGL2TextureBinder";


export default WebGL2TextureBinder;
