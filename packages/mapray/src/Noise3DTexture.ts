import type GLEnv from "./GLEnv";
import type GpuTexture from "./gpu/GpuTexture";
import TextureFormat from "./gpu/TextureFormat";
import SamplerState from "./gpu/SamplerState";

// These codes are developed by referencing the following URL.
// https://marina.sys.wakayama-u.ac.jp/~tokoi/?date=20060623



/********* ********* ********* ********* ********* ********* ********* *********
 Noise3
 ********* ********* ********* ********* ********* ********* ********* *********/


function catmull_rom( x0: number, x1: number, x2: number, x3: number, t: number ): number
{
    const v1 = ( x2 - x0 ) * 0.5;
    const v2 = ( x3 - x1 ) * 0.5;

    return ( ( ( 2.0 * x1 - 2.0 * x2 + v1 + v2 ) * t
        - 3.0 * x1 + 3.0 * x2 - 2.0 * v1 - v2 ) * t
        + v1 ) * t + x1;
}


/**
 * 乱数生成器
 */
interface RandomNumberGenerator {

    /**
     * 0 ≤ x < 1 の乱数を生成する
     */
    next(): number;
}


/**
 * Mulberry32 に基づいたシード付き乱数生成クラス
 *
 * Mulberry32 PRNG by bryc (public domain, CC0 1.0)
 */
class Mulberry32Random implements RandomNumberGenerator {

    private _x: number;

    /**
     * シード値を指定して初期化する。
     * シード値を省略した場合はランダムなシード値に設定される。
     *
     * @param seed シード値
     */
    constructor( seed?: number )
    {
        this._x = ( seed ?? Math.random() * 0x100000000 >>> 0 ) | 0;
    }

    next(): number
    {
        let t = this._x = ( this._x + 0x6D2B79F5 ) | 0;
        t = Math.imul( t ^ ( t >>> 15 ), t | 1 );
        t ^= t + Math.imul( t ^ ( t >>> 7 ), t | 61 );
        return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;
    }
}


/**
 * Math.random() を用いた乱数生成クラス
 */
class StandardRandom implements RandomNumberGenerator {

  next(): number
  {
    return Math.random()
  }

}


class Noise1 {

    private _xsize: number;
    private _p: number[];

    /**
     * 乱数生成器は呼び出し側から受け取る。
     *
     * ここで生成器を作ると、固定シードのとき全インスタンスが同一の格子値を持つ。
     * そうなると catmull_rom の 4 入力が同値になり catmull_rom(v,v,v,v) = v へ潰れ、
     * 上位の Noise2 / Noise3 が次元を失う。
     */
    constructor( xsize: number, random: RandomNumberGenerator ) {
        this._xsize = xsize;
        this._p = new Array<number>( xsize );

        for ( let i = 0; i < xsize; ++i ) {
            this._p[i] = random.next() - 0.5;
        }
    }


    noise( x: number ): number
    {
        const nx = this._xsize * ( x - Math.floor( x ) );
        const i = Math.floor( nx );
        const t = nx - i;

        if ( i == 0 ) {
            return catmull_rom(
                this._p[this._xsize - 1],
                this._p[0],                 // center
                this._p[1],
                this._p[2], t );
        }
        else if ( i < this._xsize - 2 ) {
            return catmull_rom(
                this._p[i - 1],
                this._p[i],                 // center
                this._p[i + 1],
                this._p[i + 2], t );
        }
        else if ( i == this._xsize - 2 ) {
            return catmull_rom(
                this._p[this._xsize - 3],
                this._p[this._xsize - 2],   // center
                this._p[this._xsize - 1],
                this._p[0], t );
        }
        else {  // i == this._xsize - 1
            return catmull_rom(
                this._p[this._xsize - 2],
                this._p[this._xsize - 1],   // center
                this._p[0],
                this._p[1], t );
        }
    }

}


class Noise2 {

    private _ysize: number;
    private _p: Noise1[];


    constructor( xsize: number, ysize: number, random: RandomNumberGenerator ) {
        this._ysize = ysize;
        this._p = new Array<Noise1>( ysize );

        for ( let i = 0; i < ysize; ++i ) {
            this._p[i] = new Noise1( xsize, random );
        }
    }


    noise( x: number, y: number ): number
    {
        const my = this._ysize * ( y - Math.floor( y ) );
        const i = Math.floor( my );
        const t = my - i;

        if ( i == 0 ) {
            return catmull_rom(
                this._p[this._ysize - 1].noise( x ),
                this._p[0].noise( x ),                // center
                this._p[1].noise( x ),
                this._p[2].noise( x ), t );
        }
        else if ( i < this._ysize - 2 ) {
            return catmull_rom(
                this._p[i - 1].noise( x ),
                this._p[i].noise( x ),                // center
                this._p[i + 1].noise( x ),
                this._p[i + 2].noise( x ), t );
        }
        else if ( i == this._ysize- 2 ) {
            return catmull_rom(
                this._p[this._ysize - 3].noise( x ),
                this._p[this._ysize - 2].noise( x ),  // center
                this._p[this._ysize - 1].noise( x ),
                this._p[0].noise( x ), t );
        }
        else {  // i == this._ysize - 1
            return catmull_rom(
                this._p[this._ysize - 2].noise( x ),
                this._p[this._ysize - 1].noise( x ),  // center
                this._p[0].noise(  x ),
                this._p[1].noise( x ), t );
        }
    }

}


class Noise3 {

    private _zsize: number;
    private _p: Noise2[];


    constructor( xsize: number, ysize: number, zsize: number, random: RandomNumberGenerator ) {
        // ( xsize, ysize, zsixe ) == ( 5, 5, 5 )
        this._zsize = zsize;
        this._p = new Array<Noise2>( zsize );

        for ( let i = 0; i < zsize; ++i ) {
            this._p[i] = new Noise2( xsize, ysize, random );
        }
    }


    /**
     * @param x : x coord \in [0, 1] or \in [0, 2] or \in [0, 4]...
     * @param y : y coord \in [0, 1] or \in [0, 2] or \in [0, 4]...
     * @param z : z coord \in [0, 1] or \in [0, 2] or \in [0, 4]...
     */
    noise( x: number, y: number, z: number ) {
        const lz = this._zsize * ( z - Math.floor( z ) ); // \in Z, [0, this._zsize] = [0, 5]
        const i = Math.floor( lz );                       // \in Z, [0, this._zsize] = [0, 5]
        const t = lz - i;                                 // \in R, [0, 1]

        if ( i == 0 ) {
            return catmull_rom(
                this._p[this._zsize - 1].noise( x, y ),
                this._p[0].noise( x, y ),     // center
                this._p[1].noise( x, y ),
                this._p[2].noise( x, y ), t );
        }
        else if ( i < this._zsize - 2 ) {
            return catmull_rom(
                this._p[i - 1].noise( x, y ),
                this._p[i].noise( x, y ),     // center
                this._p[i + 1].noise( x, y ),
                this._p[i + 2].noise( x, y ), t );
        }
        else if ( i == this._zsize - 2 ) {
            return catmull_rom(
                this._p[this._zsize - 3].noise( x, y ),
                this._p[this._zsize - 2].noise( x, y ),     // center
                this._p[this._zsize - 1].noise( x, y ),
                this._p[0].noise( x, y ), t );
        }
        else {  // i == this._zsize - 1
            return catmull_rom(
                this._p[this._zsize - 2].noise( x, y ),
                this._p[this._zsize - 1].noise( x, y ),     // center
                this._p[0].noise( x, y ),
                this._p[1].noise( x, y ), t );
        }
    }


    /**
     * @param x : u coord \in [0, 1]
     * @param y : v coord \in [0, 1]
     * @param z : w coord \in [0, 1]
     * @param o : octave num
     * @param a : octave scale
     */
    perlin( x: number, y: number, z: number, o: number, a: number ): number
    {
        let v = this.noise( x, y, z );
        let w = a;

        while ( --o > 0 ) {
            v += this.noise( x *= 2.0, y *= 2.0, z *= 2.0 ) * w;
            w *= a;
        }

        return v;
    }

}


/********* ********* ********* ********* ********* ********* ********* *********
 Noise3DTexture
 ********* ********* ********* ********* ********* ********* ********* *********/


enum  Noise3DTextureType {
    R8 = "R8",
    R16 = "R16",
    /** R = ノイズ値、GBA = ノイズの勾配 (水面の解析法線用)。 */
    RGBA8 = "RGBA8",
}


export class Noise3DTexture {

    private _xsize: number;
    private _ysize: number;
    private _zsize: number;
    private _type: Noise3DTextureType;
    private _pixel_data: Uint8Array;
    private _is_noise_created: boolean;
    private _grad_scale: number = 1.0;

    /** 固定の種で作ったか。 */
    private _fixed_random: boolean = false;


    constructor( xsize: number, ysize: number, zsize: number, type: Noise3DTextureType ) {
        this._xsize = xsize;
        this._ysize = ysize;
        this._zsize = zsize;
        this._type = type;
        this._is_noise_created = false;

        const element_size = (
            this._type == Noise3DTextureType.R8    ? 1 :
            this._type == Noise3DTextureType.RGBA8 ? 4 :
            2 );

        // https://github.com/ics-creative/web3d-maniacs/blob/master/samples/webgl2_TEXTURE_3D/js/script.js#LL109C1-L111C61
        // Number of elements in one texture
        // width * height * 4(RGBA)
        const tex_size = this._xsize * this._ysize * this._zsize * element_size;
        this._pixel_data = new Uint8Array( tex_size );
    }


    create3DNoise( options?: { fixed_random: boolean } ): void {
        if ( this._is_noise_created ) {
            return;
        }

        const fixed_random = options?.fixed_random ?? false;
        this._fixed_random = fixed_random;
        const random: RandomNumberGenerator = (
            fixed_random ? new Mulberry32Random( 123 ) : new StandardRandom() );
        const noise3: Noise3 = new Noise3( 5, 5, 5, random );

        const xsize = this._xsize;
        const ysize = this._ysize;
        const zsize = this._zsize;
        const xysize = xsize * ysize;

        // 勾配を隣接差分で求めるので、量子化前の値を一度すべて持つ。
        const field = new Float32Array( xsize * ysize * zsize );
        let vmin = Infinity;
        let vmax = -Infinity;
        for ( let z = 0; z < zsize; ++z ) {
            const p = z / zsize;
            for ( let y = 0; y < ysize; ++y ) {
                const q = y / ysize;
                for ( let x = 0; x < xsize; ++x ) {
                    const r = x / xsize;
                    const v = noise3.perlin( p, q, r, 2, 0.5 );
                    field[z * xysize + y * xsize + x] = v;
                    if ( v < vmin ) vmin = v;
                    if ( v > vmax ) vmax = v;
                }
            }
        }

        // [0,1] へ正規化する。実際の値域は [-1,1] より狭いので、[-1,1] を仮定した
        // 固定係数で写すと精度を捨てることになる。
        const vscale = vmax > vmin ? 1.0 / ( vmax - vmin ) : 0.0;
        for ( let i = 0; i < field.length; ++i ) {
            field[i] = ( field[i] - vmin ) * vscale;
        }

        if ( this._type !== Noise3DTextureType.RGBA8 ) {
            for ( let i = 0; i < field.length; ++i ) {
                this._pixel_data[i] = Math.min( 255, Math.round( field[i] * 255.0 ) );
            }
            this._is_noise_created = true;
            return;
        }

        // 勾配は中心差分。ノイズは各軸で周期 1 なので添字も巡回させる。
        // 格納するのはテクスチャ座標 [0,1] に対する微分なので、
        // 隣接テクセル間隔 1/size で割る = size/2 を掛ける。
        const grad = new Float32Array( field.length * 3 );
        let gmax = 0.0;
        const idx = ( x: number, y: number, z: number ) => z * xysize + y * xsize + x;
        for ( let z = 0; z < zsize; ++z ) {
            const zp = ( z + 1 ) % zsize;
            const zm = ( z + zsize - 1 ) % zsize;
            for ( let y = 0; y < ysize; ++y ) {
                const yp = ( y + 1 ) % ysize;
                const ym = ( y + ysize - 1 ) % ysize;
                for ( let x = 0; x < xsize; ++x ) {
                    const xp = ( x + 1 ) % xsize;
                    const xm = ( x + xsize - 1 ) % xsize;
                    const gx = ( field[idx( xp, y, z )] - field[idx( xm, y, z )] ) * ( 0.5 * xsize );
                    const gy = ( field[idx( x, yp, z )] - field[idx( x, ym, z )] ) * ( 0.5 * ysize );
                    const gz = ( field[idx( x, y, zp )] - field[idx( x, y, zm )] ) * ( 0.5 * zsize );
                    const o = idx( x, y, z ) * 3;
                    grad[o    ] = gx;
                    grad[o + 1] = gy;
                    grad[o + 2] = gz;
                    gmax = Math.max( gmax, Math.abs( gx ), Math.abs( gy ), Math.abs( gz ) );
                }
            }
        }

        // 8bit に収めるため実測の最大値で割る。復元係数はシェーダーへ uniform で渡す。
        this._grad_scale = gmax;
        const ginv = gmax > 0.0 ? 0.5 / gmax : 0.0;
        for ( let i = 0; i < field.length; ++i ) {
            const o = i * 3;
            this._pixel_data[i * 4    ] = Math.min( 255, Math.round( field[i] * 255.0 ) );
            this._pixel_data[i * 4 + 1] = Math.round( ( 0.5 + grad[o    ] * ginv ) * 255.0 );
            this._pixel_data[i * 4 + 2] = Math.round( ( 0.5 + grad[o + 1] * ginv ) * 255.0 );
            this._pixel_data[i * 4 + 3] = Math.round( ( 0.5 + grad[o + 2] * ginv ) * 255.0 );
        }

        this._is_noise_created = true;
    }


    /**
     * 勾配チャンネルの復元係数。
     *
     * シェーダーは `( texel * 2 - 1 ) * grad_scale` でテクスチャ座標に対する
     * ノイズの微分を復元する。
     */
    get grad_scale(): number { return this._grad_scale; }


    /**
     * ノイズを 3D テクスチャへアップロードする
     *
     * @param glenv - WebGL 環境
     *
     * @return テクスチャとサンプラ。ノイズが未生成なら `null`
     */
    createGLTexture( glenv: GLEnv ): Noise3DTexture.Noise3DGLTexture | null
    {
        if ( !this._is_noise_created ) {
            return null;
        }

        const texture = glenv.device.createTexture( {
            width:   this._xsize,
            height:  this._ysize,
            depth:   this._zsize,
            format:  this._type === Noise3DTextureType.RGBA8 ? TextureFormat.Format.RGBA8 : TextureFormat.Format.R8,
            sampler: SamplerState.LINEAR_REPEAT_3D,
        } );
        texture.writeData( this._pixel_data );

        return new Noise3DTexture.Noise3DGLTexture( texture );
    }


    /**
     * @summary Noise3DTexture を用いた 3D Texture Imge の生成
     * @param texture_image_sz Noise Image Size [px] 2のべき乗
     */
    public static createNoise3DTexture( texture_image_size?: number, options?: { fixed_random: boolean } ): boolean
    {
        if ( texture_image_size ) {
            Noise3DTexture._texture_image_size = texture_image_size;
        }

        // 画像は Viewer をまたいで使い回す。最初の Viewer が乱数で作った画像が残って
        // いると、後から固定時刻 (fixed_random) で作った Viewer もそれを引き、生成結果が
        // 実行ごとに変わる。固定を求められたのに固定でなければ作り直す。逆向き (固定の
        // 画像を乱数の要求に使う) は困らないので作り直さない。
        const fixed_random = options?.fixed_random === true;
        if ( fixed_random && Noise3DTexture._noise3DTexture && !Noise3DTexture._noise3DTexture._fixed_random ) {
            Noise3DTexture._noise3DTexture = null;
        }

        if ( !Noise3DTexture._noise3DTexture ) {
            Noise3DTexture._noise3DTexture = new Noise3DTexture(
                Noise3DTexture._texture_image_size,
                Noise3DTexture._texture_image_size,
                Noise3DTexture._texture_image_size,
                Noise3DTextureType.RGBA8 );
            Noise3DTexture._noise3DTexture.create3DNoise( options );
        }

        return Noise3DTexture._noise3DTexture ? true : false;
    }


    public static clearNoise3DTexture()
    {
        Noise3DTexture._noise3DTexture = null;
    }


    /**
     * @summary Noise3DTexture の Noise Image Size [px] の取得
     */
    public static getNoiseImageSize(): number
    {
        return Noise3DTexture._texture_image_size;
    }


    /**
     * @summary 勾配チャンネルの復元係数の取得
     *
     * 生成前は 1.0 を返す。
     */
    public static getNoiseGradientScale(): number
    {
        return Noise3DTexture._noise3DTexture?.grad_scale ?? 1.0;
    }


    /**
     * @summary Noise3DTexture を用いた 3DGLTexture の生成
     * @param glenv 3D GLTexture を作る GLEnv (WebGL2 以上が必要)
     */
    public static createNoise3DGLTexture( glenv: GLEnv ): Noise3DTexture.Noise3DGLTexture | null
    {
        if ( !Noise3DTexture._noise3DTexture ) {
            return null;
        }

        return Noise3DTexture._noise3DTexture.createGLTexture( glenv );
    }

    private static _texture_image_size: number = 64;    // Texture Image Size [px] power of 2
    private static _noise3DTexture: Noise3DTexture | null = null; // 3D Texture Image
}


export namespace Noise3DTexture {

/**
 * Noise 3D GLTexture
 */
export class Noise3DGLTexture {

    private _texture: GpuTexture | null;


    constructor( texture: GpuTexture ) {
        this._texture = texture;
    }


    /** テクスチャ。破棄済みなら `null` */
    getTexture(): GpuTexture | null
    {
        return this._texture;
    }


    dispose() {
        this._texture?.destroy();
        this._texture = null;
    }

}

} /* namespace Noise3DTexture */


export default Noise3DTexture;
