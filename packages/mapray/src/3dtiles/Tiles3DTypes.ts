
import type Tiles3DMetadata from "./Tiles3DMetadata";


export type TileJson = {
    asset: TileJson.Asset;

    extensionsRequired?: string[];

    extensionsUsed?: string[];

    schema?: TileJson.TilesetSchema;

    /** 外部スキーマ文書の URI (3D Tiles 1.1) */
    schemaUri?: string;

    properties?: Record<string, unknown>;

    groups?: Array<TileJson.Metadata>;

    metadata?: TileJson.Metadata;

    geometricError: number;

    root: TileJson.Node;
};


export namespace TileJson
{



export type Node = {
    boundingVolume: BoundingVolume;

    children?: Node[];

    content?: Content;

    contents?: Content[];

    extras?: Extras;

    geometricError?: number;

    refine?: string;

    transform?: number[];

    implicitTiling?: ImplicitTiling;

    viewerRequestVolume?: BoundingVolume;

    metadata?: Metadata;

    extensions?: Record<string, unknown>;
}



export type BoundingVolume = {
    box?: number[];

    region?: number[];

    sphere?: number[];
}



export type Asset = {
    version: string;
}



export type Extras = {
    comment: string;
}



export type Content = {
    uri: string;

    /** 3D Tiles 1.0 の content.url。読み込み時に uri へ正規化する */
    url?: string;

    group?: number;

    metadata?: Metadata;
}



export type ImplicitTiling = {
    availableLevels: number;

    subtreeLevels: number;

    subdivisionScheme: SubdivisionScheme;

    subtrees: Content;
}



/** tileset.json 直下の `metadata` と `groups` の要素 */
export type Metadata = {
    class: string;

    properties?: Record<string, unknown>;
}



export type TilesetSchema = {
    id?: string;

    name?: string;

    classes?: Record<string, Tiles3DMetadata.Class>;

    enums?: object;
}



export type SubdivisionScheme = "QUADTREE" | "OCTREE";



} // namespace TileJson
