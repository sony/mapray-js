import DemSampler, { DemBinarySampler, Quad } from "./DemSampler";
import { Area } from "./AreaUtil";
import GeoMath from "./GeoMath";
import DemUtil from "./DemUtil";


/**
 * 線形 DEM サンプラー
 */
class DemSamplerLinear<T = number> extends DemBinarySampler<T> {

    private _linear_interpolate_value_func: ( quad: Quad<T>, u: number, v: number, m?: number ) => T;

    constructor( area: Area, ρ: number,
                 cs: DemSampler.CoordinateSystem,
                 get_value_func: ( u: number, v: number ) => T,
                 linear_interpolate_value_func: ( quad: Quad<T>, u: number, v: number, m?: number ) => T )
    {
        super( area, ρ, cs, get_value_func );
        this._linear_interpolate_value_func = linear_interpolate_value_func;
    }


    // from DemSampler
    override sample( x: number, y: number ): T
    {
        const u  = this._sx * x + this._ox;
        const u0 = Math.floor( u );  // 右位置
        const u1 = u0 + 1;           // 左位置

        const v  = this._sy * y + this._oy;
        const v0 = Math.floor( v );  // 上位置
        const v1 = v0 + 1;           // 下位置

        const h00 = this.getValue( u0, v0 );  // 左上標高
        const h10 = this.getValue( u1, v0 );  // 右上標高
        const h01 = this.getValue( u0, v1 );  // 左下標高
        const h11 = this.getValue( u1, v1 );  // 右下標高

        // 標高値を補間
        const fu = u - u0;  // 水平小数部
        const fv = v - v0;  // 垂直小数部

        return this._linear_interpolate_value_func( [ h00, h10, h01, h11 ], fu, fv, 0.5 * this._max );
    }


    // from DemSampler
    override sampleQuad( x0: number, y0: number, w: number, h: number, dst: Quad<T> ): Quad<T>
    {
        const u = this._sx * x0 + this._ox;
        const v = this._sy * y0 + this._oy;
        const u0 = Math.floor( u );  // 左位置
        const v0 = Math.floor( v );  // 上位置
        const sw = this._sx * w;
        const sh = this._sy * h;
        const isSingleCell = u + sw <= u0 + 1 && v + sh <= v0 + 1;
        if ( isSingleCell ) {
            const heights: Quad<T> = [
                this.getValue( u0,     v0     ),  // 左上標高
                this.getValue( u0 + 1, v0     ),  // 右上標高
                this.getValue( u0,     v0 + 1 ),  // 左下標高
                this.getValue( u0 + 1, v0 + 1 ),  // 右下標高
            ];

            for ( let i=0; i<2; i++ ) {
                const y = y0 + ( i === 0 ? 0 : h );
                const v  = this._sy * y + this._oy;
                const fv = v - v0;  // 垂直小数部

                for ( let j=0; j<2; j++ ) {
                    const x = x0 + ( j === 0 ? 0 : w );
                    const u  = this._sx * x + this._ox;
                    const fu = u - u0;  // 水平小数部

                    dst[i * 2 + j] = this._linear_interpolate_value_func( heights, fu, fv, 0.5 * this._max );
                }
            }
        }
        else {
            for ( let i=0; i<2; i++ ) {
                const y = y0 + ( i === 0 ? 0 : h );
                const v  = this._sy * y + this._oy;
                const v0 = Math.floor( v );  // 上位置
                const v1 = v0 + 1;           // 下位置
                const fv = v - v0;  // 垂直小数部

                for ( let j=0; j<2; j++ ) {
                    const x = x0 + ( j === 0 ? 0 : w );
                    const u  = this._sx * x + this._ox;
                    const u0 = Math.floor( u );  // 左位置
                    const u1 = u0 + 1;           // 右位置
                    const fu = u - u0;  // 水平小数部

                    const heights: Quad<T> = [
                        this.getValue( u0, v0 ),  // 左上標高
                        this.getValue( u1, v0 ),  // 右上標高
                        this.getValue( u0, v1 ),  // 左下標高
                        this.getValue( u1, v1 ),  // 右下標高
                    ];

                    dst[i * 2 + j] = this._linear_interpolate_value_func( heights, fu, fv, 0.5 * this._max );
                }
            }
        }
        return dst;
    }


    protected getValue( u: number, v: number ): T
    {
        const cu = GeoMath.clamp( u, 0, this._max );
        const cv = GeoMath.clamp( v, 0, this._max );

        return super.getValue( cu, cv );
    }

}


export default DemSamplerLinear;
