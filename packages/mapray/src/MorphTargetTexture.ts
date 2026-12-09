import type GLEnv from "./GLEnv";
import type GpuTexture from "./gpu/GpuTexture";
import SamplerState from "./gpu/SamplerState";
import TextureFormat from "./gpu/TextureFormat";


/** 1 ターゲットの頂点ごとの差分 (無い属性は null) */
export interface MorphTargetData {
    position: Float32Array | null;
    normal:   Float32Array | null;
    tangent:  Float32Array | null;
}


/**
 * モーフターゲットの差分を詰めた RGBA32F テクスチャ
 *
 * 1 頂点あたり位置 (+ 法線 + 接線) の順に 1 テクセルずつ、ターゲットごとに行を分けて並べる。
 * 頂点シェーダが gl_VertexID で引く (属性にすると頂点属性の上限 16 を超えるため)。
 */
class MorphTargetTexture {

    readonly target_count: number;
    readonly has_normals: boolean;
    readonly has_tangents: boolean;
    /** 1 頂点のテクセル数 (1〜3) */
    readonly stride: number;
    /** テクスチャの幅 (テクセル) と 1 ターゲットの行数 */
    readonly width: number;
    readonly rows_per_target: number;
    /** ターゲットの名前 (ターゲットの順、名前の無いものは null) */
    readonly names: readonly ( string | null )[];

    private _texture: GpuTexture | null;


    /**
     * @param names  ターゲットの名前 (ターゲットの順、名前の無いものは null。足りない分も null)
     */
    constructor( glenv: GLEnv, num_vertices: number, targets: MorphTargetData[], names: readonly ( string | null )[] )
    {
        const layout = MorphTargetTexture._layout( glenv, num_vertices, targets );
        if ( layout.height > layout.max_size ) {
            throw new Error( "morph targets do not fit in a texture: " + num_vertices + " vertices x " + targets.length + " targets" );
        }
        this.target_count = targets.length;
        this.names = Object.freeze( targets.map( ( _target, i ) => names[i] ?? null ) );
        this.has_normals  = layout.has_normals;
        this.has_tangents = layout.has_tangents;
        this.stride = layout.stride;
        this.width = layout.width;
        this.rows_per_target = layout.rows_per_target;
        const height = layout.height;

        const data = new Float32Array( this.width * height * 4 );
        targets.forEach( ( target, t ) => {
            const base = t * this.rows_per_target * this.width * 4;
            for ( let v = 0; v < num_vertices; ++v ) {
                let texel = base + v * this.stride * 4;
                if ( target.position ) {
                    data[texel] = target.position[v * 3]; data[texel + 1] = target.position[v * 3 + 1]; data[texel + 2] = target.position[v * 3 + 2];
                }
                texel += 4;
                if ( this.has_normals ) {
                    if ( target.normal ) { data[texel] = target.normal[v * 3]; data[texel + 1] = target.normal[v * 3 + 1]; data[texel + 2] = target.normal[v * 3 + 2]; }
                    texel += 4;
                }
                if ( this.has_tangents && target.tangent ) {
                    data[texel] = target.tangent[v * 3]; data[texel + 1] = target.tangent[v * 3 + 1]; data[texel + 2] = target.tangent[v * 3 + 2];
                }
            }
        } );

        const texture = glenv.device.createTexture( {
            width: this.width, height, format: TextureFormat.Format.RGBA32F, sampler: SamplerState.NEAREST_CLAMP } );
        texture.writeData( data );
        this._texture = texture;
    }


    /** GPU 上のテクスチャ (破棄後は null)。エンコーダのバインドグループへ渡す */
    get gpu_texture(): GpuTexture | null { return this._texture; }


    /** テクスチャに収まるか (幅も行数 × ターゲット数もテクスチャの 1 辺の上限まで) */
    static fits( glenv: GLEnv, num_vertices: number, targets: MorphTargetData[] ): boolean
    {
        const layout = MorphTargetTexture._layout( glenv, num_vertices, targets );
        return layout.height <= layout.max_size;
    }


    private static _layout( glenv: GLEnv, num_vertices: number, targets: MorphTargetData[] )
    {
        const has_normals  = targets.some( t => t.normal !== null );
        const has_tangents = targets.some( t => t.tangent !== null );
        const stride = 1 + ( has_normals ? 1 : 0 ) + ( has_tangents ? 1 : 0 );
        const texels = num_vertices * stride;
        const max_size = glenv.device.limits.max_texture_dimension_2d;
        const width = Math.min( texels, max_size );
        const rows_per_target = Math.ceil( texels / width );
        return { has_normals, has_tangents, stride, width, rows_per_target, height: rows_per_target * targets.length, max_size };
    }


    dispose(): void
    {
        if ( this._texture === null ) return;
        this._texture.destroy();
        this._texture = null;
    }

}


/** 頂点シェーダが同時に扱えるターゲット数 (uniform 配列の大きさ) */
export const MAX_MORPH_TARGETS = 8;


export default MorphTargetTexture;
