import Content from "../../gltf/Content";
import StructuralMetadata, { StructuralMetadataTransferable } from "../../3dtiles/StructuralMetadata";


/**
 * EXT_structural_metadata を postMessage で渡せる行データへデコードする (glTF・glb・b3dm 共通)。
 *
 * @param property_table_index  EXT_mesh_features の `featureIds[].propertyTable` が指す表 ({@link resolveFeatureIdBinding})
 */
export async function extractStructuralMetadata( content: Content, property_table_index: number ): Promise<StructuralMetadataTransferable | undefined>
{
    // メタデータだけが参照する外部 buffer は Tool.load の完了時点で未読なので、先に読んでおく
    const indices = [ ..._metadataBufferIndices( content.gjson ) ];
    const binaries = new Map<number, ArrayBuffer | null>();
    await Promise.all( indices.map( async ( index ) => {
        binaries.set( index, await content.loadBufferBinary( index ) );
    } ) );

    const metadata = StructuralMetadata.fromGltfJson(
        content.gjson,
        ( index ) => binaries.get( index ) ?? content.getBufferBinary( index )
    );
    if ( !metadata ) {
        return undefined;
    }
    return metadata.toTransferable( property_table_index );
}


/** propertyTables の values / arrayOffsets / stringOffsets が指す bufferView の buffer 索引 */
function _metadataBufferIndices( gjson: object ): Set<number>
{
    const root = gjson as {
        extensions?: { EXT_structural_metadata?: { propertyTables?: { properties?: Record<string, Record<string, unknown>> }[] } },
        bufferViews?: { buffer?: number }[],
    };
    const indices = new Set<number>();
    for ( const table of root.extensions?.EXT_structural_metadata?.propertyTables ?? [] ) {
        for ( const property of Object.values( table.properties ?? {} ) ) {
            for ( const view_index of [ property.values, property.arrayOffsets, property.stringOffsets ] ) {
                const view = Number.isInteger( view_index ) ? root.bufferViews?.[view_index as number] : undefined;
                if ( view ) {
                    indices.add( view.buffer ?? 0 );
                }
            }
        }
    }
    return indices;
}
