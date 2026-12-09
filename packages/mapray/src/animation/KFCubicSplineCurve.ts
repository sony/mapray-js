import Curve from "./Curve";
import Type from "./Type";
import Time from "./Time";
import Interval from "./Interval";
import Invariance from "./Invariance";
import AnimUtil from "./AnimUtil";
import AnimationError from "./AnimationError";


/**
 * キーフレームによる 3 次エルミートスプライン関数 (glTF の CUBICSPLINE)
 *
 * 各キーは入接線・値・出接線を持ち、キー間を glTF 2.0 仕様 Appendix C の式で補間する。
 * 最初のキーより前と最後のキーより後はそのキーの値で一定。回転の正規化は Node が行う。
 *
 * @internal
 */
class KFCubicSplineCurve extends Curve
{
    private _value_type: Type;

    private _dimension: number;

    private _num_keyframes!: number;

    private _key_times!: Time[];

    /** キーごとに [入接線, 値, 出接線] (各 dimension 要素) */
    private _key_triples!: Float64Array;


    /**
     * @param type  値の型 (number / vector3 / vector4)
     */
    constructor( type: Type )
    {
        super();

        const dimension = AnimUtil.getDimension( type );
        if ( dimension == 0 ) {
            throw new AnimationError( "unsupported type" );
        }

        this._value_type = type;
        this._dimension  = dimension;
    }


    /**
     * キーフレーム設定
     *
     * @param times    キーの時刻 (昇順、1 個以上)
     * @param triples  キーごとに入接線・値・出接線を並べた数値列 (長さ times.length × 3 × 次元)
     */
    setKeyFrames( times: Time[], triples: ArrayLike<number> )
    {
        this._num_keyframes = times.length;
        this._key_times     = times.slice();
        this._key_triples   = Float64Array.from( { length: times.length * 3 * this._dimension }, ( _, i ) => triples[i] );

        this.notifyValueChange( Interval.UNIVERSAL );
    }


    override isTypeSupported( type: Type )
    {
        return type.isConvertible( this._value_type );
    }


    override getValue( time: Time, type: Type )
    {
        return type.convertValue( this._value_type, this._getInterpolatedValue( time ) );
    }


    override getInvariance( interval: Interval ): Invariance
    {
        const first_time = this._key_times[0];
        const  last_time = this._key_times[this._num_keyframes - 1];
        const ival_inner = new Interval( first_time, last_time, true, true );

        const invr_full = new Invariance();
        invr_full.write( ival_inner.getPrecedings() );
        invr_full.write( ival_inner.getFollowings() );

        return invr_full.getNarrowed( interval );
    }


    private _getInterpolatedValue( time: Time ): any
    {
        const index = AnimUtil.findKeyFrameIndex( time, this._key_times, 0, this._num_keyframes );

        if ( index == 0 ) {
            return this._createKeyFrameValue( 0 );
        }
        else if ( index == this._num_keyframes ) {
            return this._createKeyFrameValue( index - 1 );
        }
        else {
            const t0 = this._key_times[index - 1].toNumber();
            const t1 = this._key_times[index].toNumber();
            return this._createValue( index - 1, index, ( time.toNumber() - t0 ) / ( t1 - t0 ), t1 - t0 );
        }
    }


    /** キー k の値 (端の外側の接線は仕様上使わない) */
    private _createKeyFrameValue( k: number ): any
    {
        const dimension = this._dimension;
        const i = ( 3 * k + 1 ) * dimension;
        return dimension == 1 ? this._key_triples[i] : this._key_triples.slice( i, i + dimension );
    }


    /** キー k0 と k1 の間の s ∈ [0, 1) での値 (td はキー間の秒数) */
    private _createValue( k0: number, k1: number, s: number, td: number ): any
    {
        const dimension = this._dimension;
        const triples   = this._key_triples;

        const s2 = s * s, s3 = s2 * s;
        const h_v0 = 2*s3 - 3*s2 + 1;
        const h_b0 = td * ( s3 - 2*s2 + s );
        const h_v1 = -2*s3 + 3*s2;
        const h_a1 = td * ( s3 - s2 );

        const i0 = 3 * dimension * k0;
        const i1 = 3 * dimension * k1;
        if ( dimension == 1 ) {
            return h_v0 * triples[i0 + 1] + h_b0 * triples[i0 + 2] + h_v1 * triples[i1 + 1] + h_a1 * triples[i1];
        }
        const vec = new Float64Array( dimension );
        for ( let j = 0; j < dimension; ++j ) {
            vec[j] = h_v0 * triples[i0 + dimension + j] + h_b0 * triples[i0 + 2*dimension + j]
                   + h_v1 * triples[i1 + dimension + j] + h_a1 * triples[i1 + j];
        }
        return vec;
    }

}


export default KFCubicSplineCurve;
