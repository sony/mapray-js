import DemSampler, { DemBinarySampler, Quad } from "./DemSampler";
import { Area } from "./AreaUtil";


/**
 * 256 × 256 の pixel に含まれる情報を取得するサンプラー
 */
class DemSamplerPixelInfo<T> extends DemBinarySampler<T> {

    constructor( area: Area,
                 ρ: number,
                 cs: DemSampler.CoordinateSystem,
                 sample_func: ( u: number, v: number ) => T )
    {
        super( area, ρ, cs, sample_func  );
    }


    // from DemSampler
    override sample( x: number, y: number ): T
    {
        const u  = Math.floor( this._sx * x + this._ox );
        const v  = Math.floor( this._sy * y + this._oy );

        return this.getValue( u, v );
    }


    // from DemSampler
    sampleQuad( x0: number, y0: number, w: number, h: number, dst: Quad<T> ): Quad<T>
    {
        for ( let i=0; i<2; i++ ) {
            const y = y0 + ( i === 0 ? 0 : h );
            const v  = Math.floor( this._sy * y + this._oy );
            for ( let j=0; j<2; j++ ) {
                const x = x0 + ( j === 0 ? 0 : w );
                const u  = Math.floor( this._sx * x + this._ox );
                dst[i * 2 + j] = this.getValue( u, v );
            }
        }
        return dst;
    }
}


export default DemSamplerPixelInfo;
