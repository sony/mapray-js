import SamplerState from "../gpu/SamplerState";


/**
 * glTF の sampler の値
 *
 * glTF の列挙値は WebGL の定数と同じ値。WebGPU でも同じ値で読むので `gl` から取得しない。
 *
 * @internal
 */
export const GL_SAMPLER = {
    NEAREST:                0x2600,
    LINEAR:                 0x2601,
    NEAREST_MIPMAP_NEAREST: 0x2700,
    LINEAR_MIPMAP_NEAREST:  0x2701,
    NEAREST_MIPMAP_LINEAR:  0x2702,
    LINEAR_MIPMAP_LINEAR:   0x2703,
    CLAMP_TO_EDGE:          0x812F,
    REPEAT:                 0x2901,
    MIRRORED_REPEAT:        0x8370,
} as const;


const GL = GL_SAMPLER;

// JSON の文字列 "9729" などを通さないよう、オブジェクトのキーではなく Map でルックアップする
const MAG_FILTERS = new Map<unknown, SamplerState.Filter>( [
    [ GL.NEAREST, SamplerState.Filter.NEAREST ],
    [ GL.LINEAR,  SamplerState.Filter.LINEAR ],
] );

// GL は縮小フィルタとミップフィルタを 1 つの列挙値にまとめている
const MIN_FILTERS = new Map<unknown, [ SamplerState.Filter, SamplerState.MipFilter ]>( [
    [ GL.NEAREST,                [ SamplerState.Filter.NEAREST, SamplerState.MipFilter.NONE ] ],
    [ GL.LINEAR,                 [ SamplerState.Filter.LINEAR,  SamplerState.MipFilter.NONE ] ],
    [ GL.NEAREST_MIPMAP_NEAREST, [ SamplerState.Filter.NEAREST, SamplerState.MipFilter.NEAREST ] ],
    [ GL.LINEAR_MIPMAP_NEAREST,  [ SamplerState.Filter.LINEAR,  SamplerState.MipFilter.NEAREST ] ],
    [ GL.NEAREST_MIPMAP_LINEAR,  [ SamplerState.Filter.NEAREST, SamplerState.MipFilter.LINEAR ] ],
    [ GL.LINEAR_MIPMAP_LINEAR,   [ SamplerState.Filter.LINEAR,  SamplerState.MipFilter.LINEAR ] ],
] );

const WRAPS = new Map<unknown, SamplerState.AddressMode>( [
    [ GL.CLAMP_TO_EDGE,   SamplerState.AddressMode.CLAMP_TO_EDGE ],
    [ GL.REPEAT,          SamplerState.AddressMode.REPEAT ],
    [ GL.MIRRORED_REPEAT, SamplerState.AddressMode.MIRROR_REPEAT ],
] );


/**
 * glTF の sampler の値 (`magFilter`・`minFilter`・`wrapS`・`wrapT`)
 *
 * @internal
 */
export interface GltfSamplerValues {
    mag_filter?: number;
    min_filter?: number;
    wrap_s?: number;
    wrap_t?: number;
}


/**
 * glTF の sampler の値のうち、glTF が許さないものを `magFilter 12345` の形で返す
 *
 * 知らせるのは glTF を読む `gltf/Context.js` (sampler ごとに 1 回)。{@link gltfSamplerState} はこの値を捨てる。
 *
 * @internal
 */
export function invalidGltfSamplerValues( values: GltfSamplerValues ): string[]
{
    const bad: string[] = [];
    const check = ( table: Map<unknown, unknown>, value: number | undefined, name: string ) => {
        if ( value !== undefined && !table.has( value ) ) {
            bad.push( `${name} ${value}` );
        }
    };
    check( MAG_FILTERS, values.mag_filter, "magFilter" );
    check( MIN_FILTERS, values.min_filter, "minFilter" );
    check( WRAPS, values.wrap_s, "wrapS" );
    check( WRAPS, values.wrap_t, "wrapT" );
    return bad;
}


/**
 * glTF の sampler の値から {@link SamplerState} を作る
 *
 * 省略したエントリと、glTF が許さない値のエントリは `base` の値になる。glTF はフィルタの既定値を実装に任せているので、
 * 既定は呼び手がプリセットで渡す。
 *
 * @param base   - 省略したエントリと不正な値のエントリに使うサンプラ
 * @param values - glTF の sampler の値
 *
 * @internal
 */
export function gltfSamplerState( base: SamplerState, values: GltfSamplerValues | undefined ): SamplerState
{
    const lookup = <T>( table: Map<unknown, T>, value: number | undefined ): T | undefined =>
        value !== undefined ? table.get( value ) : undefined;

    const mag    = lookup( MAG_FILTERS, values?.mag_filter );
    const min    = lookup( MIN_FILTERS, values?.min_filter );
    const wrap_s = lookup( WRAPS, values?.wrap_s );
    const wrap_t = lookup( WRAPS, values?.wrap_t );

    return base.with( {
        mag_filter: mag,
        min_filter: min?.[0],
        mip_filter: min?.[1],
        address_u:  wrap_s,
        address_v:  wrap_t,
    } );
}
