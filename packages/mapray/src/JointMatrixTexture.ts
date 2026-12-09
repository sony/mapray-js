import type GLEnv from "./GLEnv";
import type GpuTexture from "./gpu/GpuTexture";
import SamplerState from "./gpu/SamplerState";
import TextureFormat from "./gpu/TextureFormat";


/** 1 ジョイント (mat4) が占めるテクセル数 = 列の数 */
const TEXELS_PER_JOINT = 4;


/**
 * スキニングのジョイント行列テクスチャ (SkinnedMeshNode の描画データ)
 *
 * CPU 側の配列を真とし、{@link matrices} へ書いてから {@link upload} で転送する。
 * テクスチャは RGBA32F の 4 × ジョイント数で、1 行が 1 つのジョイント行列、
 * その 4 テクセルが列優先の 4 列に対応する (頂点シェーダは texelFetch で読む)。
 *
 * uniform mat4 配列は動的添字のため全長が頂点 uniform 予算を消費し、ジョイント数が
 * 100 程度で頭打ちになる。テクスチャ経由にすると上限は MAX_TEXTURE_SIZE になる。
 *
 * @internal
 */
class JointMatrixTexture {

    private readonly _joint_count: number;

    private readonly _matrices: Float32Array;

    private _glenv: GLEnv | null;

    private _texture: GpuTexture | null;


    /**
     * @param joint_count  ジョイント数 (テクスチャの高さ)
     */
    constructor( joint_count: number )
    {
        this._joint_count = joint_count;
        this._matrices = new Float32Array( 16 * joint_count );
        this._glenv = null;
        this._texture = null;
    }


    /** ジョイント数 */
    get joint_count(): number { return this._joint_count; }


    /** 転送元のジョイント行列 (列優先 16 × ジョイント数) */
    get matrices(): Float32Array { return this._matrices; }


    /** GPU 上のテクスチャ ({@link upload} 前は null)。エンコーダのバインドグループへ渡す */
    get gpu_texture(): GpuTexture | null { return this._texture; }


    /**
     * {@link matrices} の現在値を転送する (初回はテクスチャを確保する)
     */
    upload( glenv: GLEnv ): void
    {
        if ( this._texture === null || this._glenv !== glenv ) {
            this.dispose();
            this._create( glenv );
        }
        if ( this._joint_count > 0 ) this._texture!.writeData( this._matrices );
    }


    /**
     * テクスチャを破棄する
     */
    dispose(): void
    {
        if ( this._texture === null ) {
            return;
        }
        this._texture.destroy();
        this._texture = null;
        this._glenv = null;
    }


    private _create( glenv: GLEnv ): void
    {
        const texture = glenv.device.createTexture( {
            // ジョイントが空の glTF でもテクスチャを作れるよう、0 で埋めた 1 行を確保する。
            width: TEXELS_PER_JOINT, height: Math.max( this._joint_count, 1 ),
            format: TextureFormat.Format.RGBA32F, sampler: SamplerState.NEAREST_CLAMP } );
        this._glenv = glenv;
        this._texture = texture;
    }

}


export default JointMatrixTexture;
