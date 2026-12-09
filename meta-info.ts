/**
 * ## Mapray Core Library
 *
 * ```js
 * import mapray from "@mapray/mapray-js";
 *
 * const point = new mapray.GeoPoint();
 * // ...
 * ```
 *
 */
export { default as mapray } from "./packages/mapray/src/mapray";


/**
 * ## Mapray UI Library
 *
 * ```js
 * import mapray from "@mapray/mapray-js";
 * import maprayui from "@mapray/ui";
 *
 * const point = new mapray.GeoPoint();
 * const stdViewer = new maprayui.StandardUIViewer( node, ACCESS_TOKEN );
 * // ...
 * ```
 *
 */
export { default as maprayui } from "./packages/ui/src/maprayui";
