import DemSampler from "./DemSampler";


/**
 * 複数のサンプラーから値を選択する DEM サンプラー
 *
 * 現在の選択方法について、上のサンプラーから順に値を取得し NaN 値でないが見つかったら即座に値をリターンします。
 * 配列の後方ほど上のサンプラーと解釈されます。
 * @internal
 */
class DemSamplerMixer implements DemSampler {

    private _samplers: DemSampler[];


    constructor( samplers: DemSampler[] ) {
        this._samplers = samplers;
    }


    // from DemSampler
    sample( x: number, y: number ): number
    {
        let value = 0.0;
        for ( let i = this._samplers.length - 1; i >= 0; i-- ) {
            const sampler = this._samplers[i];
            value = sampler.sample( x, y );
            if ( !isNaN( value ) ) break;
        }

        return value;
    }


    // from DemSampler
    sampleQuad( x0: number, y0: number, w: number, h: number, dst: [number, number, number, number] ): [number, number, number, number]
    {
        dst.fill( NaN );
        let nonNanBitFlag = 0x00;
        for ( let i = this._samplers.length - 1; i >= 0; i-- ) {
            const sampler = this._samplers[i];
            sampler.sampleQuad( x0, y0, w, h, HEIGHTS_BUF );
            let bit = 1;
            for ( let j=0; j<4; j++ ) {
                if ( ( nonNanBitFlag & bit ) === 0 && !isNaN( HEIGHTS_BUF[j] ) ) {
                    dst[j] = HEIGHTS_BUF[j];
                    nonNanBitFlag |= bit;
                }
                if ( nonNanBitFlag === 0xf ) {
                    return dst;
                }
                bit <<= 1;
            }
        }

        return dst;
    }
}


const HEIGHTS_BUF: [number, number, number, number] = [0, 0, 0, 0];



export default DemSamplerMixer;
