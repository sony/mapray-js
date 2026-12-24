import * as animation from "../dist/es/animation/animation";
import GeoMath from "../dist/es/GeoMath";
import AnimUtil from "../dist/es/animation/AnimUtil";
import { DIGITS_LINEAR_INTERPOLATION } from "./helpers/numeric";

const Time             = animation.Time;
const Interval         = animation.Interval;
const Invariance       = animation.Invariance;
const Type             = animation.Type;
const Updater          = animation.Updater;
const Binder           = animation.Binder;
const Curve            = animation.Curve;
const ConstantCurve    = animation.ConstantCurve;
const KFLinearCurve    = animation.KFLinearCurve;
const KFStepCurve      = animation.KFStepCurve;
const ComboVectorCurve = animation.ComboVectorCurve;


// lessThan, lessEqual
test('compare_times', () => {
    let t1 = Time.fromNumber( 123 );
    let t2 = Time.fromNumber( 567 );
    
    expect(t1.lessThan(t2)).toBeTruthy();
    expect(t2.lessThan(t2)).toBeFalsy();
    expect(t1.lessEqual(t2)).toBeTruthy();
    expect(t2.lessEqual(t1)).toBeFalsy();
    expect(t1.lessEqual(t1)).toBeTruthy();
});


test('interval_intersection', () => {
    let t1 = Time.fromNumber( 123 );
    let t2 = Time.fromNumber( 234 );
    let t3 = Time.fromNumber( 345 );
    let t4 = Time.fromNumber( 456 );

    let i1 = new Interval( t1, t3 );
    let i2 = new Interval( t2, t4 );

    let x12 = i1.getIntersection( i2 );

    expect(x12.isEmpty()).toBeFalsy();
});


test('invariance_tests', () => {
    let invr = new Invariance();

    invr.write( Interval.UNIVERSAL );
    invr.remove( Interval.UNIVERSAL );

    for ( let i = 0; i < 100; ++i ) {
        let n1 = Math.random();
        let n2 = Math.random();

        let t1 = Time.fromNumber( n1 );
        let t2 = Time.fromNumber( n1 + n2 );

        let o1 = Math.random() >= 0.5;
        let o2 = Math.random() >= 0.5;

        let ival = new Interval( t1, t2, o1, o2 );
        invr.write( ival );
    }

    invr.remove( Interval.UNIVERSAL );
});

describe('invariance single tests', () => {

    test('test1', () => {
        let invr = new Invariance();

        let time = Time.fromNumber( 0 );
        let ival = new Interval( time, time );

        invr.write( ival );
    });


    test('test2', () => {
        let invr = new Invariance();
        invr.write( Interval.UNIVERSAL );

        let time = Time.fromNumber( 0 );
        let ival = new Interval( time, time );

        invr.remove( ival );
    });


    test('test3', () => {
        let invr = new Invariance();
        invr.write( Interval.UNIVERSAL );

        let ival = new Interval( Time.MIN_TIME, Time.MIN_TIME );

        invr.remove( ival );
    });


    test('test4', () => {
        let invr = new Invariance();
        invr.write( Interval.UNIVERSAL );

        let ival = new Interval( Time.MAX_TIME, Time.MAX_TIME );

        invr.remove( ival );
    });
});

describe('invariance single tests', () => {

    test('test1', () => {
        for ( let c = 0; c < 10; ++c ) {
            let invrs = [];

            for ( let i = 0; i < c; ++i ) {
                let invr = new Invariance();

                let n1 = Math.random();
                let n2 = Math.random();

                let ival = createClosedInterval( n1, n1 + n2 );

                invr.write( ival );

                invrs.push( invr );
            }

            let merged = Invariance.merge( invrs );
        }
    });


    test('test2', () => {
        let invr1 = new Invariance();
        let ival1 = createClosedInterval( 1, 3 );
        invr1.write( ival1 );

        let invr2 = new Invariance();
        let ival2 = createClosedInterval( 2, 4 );
        invr2.write( ival2 );

        let merged = Invariance.merge( [invr1, invr2] );
    });


    const createClosedInterval = ( nlower, nupper ) => {
        let lower = Time.fromNumber( nlower );
        let upper = Time.fromNumber( nupper );

        return new Interval( lower, upper );
    };
});

test('binder_tests', () => {
    const const_value = 123;

    let parameter;

    let updater = new Updater();

    let type = Type.find( "number" );

    let curve = new ConstantCurve( type );
    curve.setConstantValue( const_value );

    let binder = new Binder( updater, curve, type, v => { parameter = v; } );

    updater.update( Time.fromNumber( 0 ) );

    if ( parameter != const_value ) {
        console.error( "update error" );
    }

    binder.unbind();
});


describe( "EasyBindingBlock tests", () => {

    const EasyBindingBlock  = animation.EasyBindingBlock;
    const AnimationError    = animation.AnimationError;
    const TypeMismatchError = animation.TypeMismatchError;

    test( "empty binding block", () => {
        const bb = new EasyBindingBlock();

        expect( bb.enumSupportedParameters() ).toHaveLength( 0 );
        expect( bb.isBound( "a" ) ).toBe( false );
        expect( bb.getBoundUpdater( "a" ) ).toBeUndefined();
        expect( bb.getBoundCurve( "a" ) ).toBeUndefined();

        const updater = new Updater();
        const   curve = new ConstantCurve( Type.find( "number" ) );

        expect( () => bb.bind( "a", updater, curve ) ).toThrow( AnimationError );
        expect( () => bb.unbind( "a" ) ).not.toThrow();
        expect( () => bb.unbindAll() ).not.toThrow();
        expect( () => bb.unbindAllRecursively() ).not.toThrow();
    } );

    test( "one parameter", () => {
        let param;

        const number = Type.find( "number" );
        const  types = [number];

        const bb = new EasyBindingBlock();

        bb.addEntry( "param", types, null, value => { param = value; } );

        expect( bb.enumSupportedParameters() ).toHaveLength( 1 );
        expect( bb.enumSupportedParameters()[0].id ).toBe( "param" );
        expect( bb.enumSupportedParameters()[0].types ).toHaveLength( types.length );
        expect( bb.enumSupportedParameters()[0].types ).toContain( number );
        expect( bb.isBound( "param" ) ).toBe( false );
        expect( bb.getBoundUpdater( "param" ) ).toBeUndefined();
        expect( bb.getBoundCurve( "param" ) ).toBeUndefined();

        const updater = new Updater();
        const   curve = new ConstantCurve( number );

        expect( () => bb.bind( "param", updater, curve ) ).not.toThrow();
        expect( bb.isBound( "param" ) ).toBe( true );
        expect( bb.getBoundUpdater( "param" ) ).toBe( updater );
        expect( bb.getBoundCurve( "param" ) ).toBe( curve );

        expect( () => bb.unbind( "param" ) ).not.toThrow();
        expect( bb.isBound( "param" ) ).toBe( false );
        expect( bb.getBoundUpdater( "param" ) ).toBeUndefined();
        expect( bb.getBoundCurve( "param" ) ).toBeUndefined();

        expect( () => bb.unbindAll() ).not.toThrow();
        expect( () => bb.unbindAllRecursively() ).not.toThrow();
    } );

    test( "two parameters", () => {
        let p1;
        let p2;

        const number = Type.find( "number" );
        const  types = [number];

        const bb = new EasyBindingBlock();

        bb.addEntry( "p1", types, null, value => { p1 = value; } );
        bb.addEntry( "p2", types, null, value => { p2 = value; } );

        expect( bb.enumSupportedParameters() ).toHaveLength( 2 );

        const updater = new Updater();
        const   curve = new ConstantCurve( number );

        expect( () => bb.bind( "p1", updater, curve ) ).not.toThrow();
        expect( () => bb.bind( "p2", updater, curve ) ).not.toThrow();

        expect( bb.isBound( "p1" ) ).toBe( true );
        expect( bb.isBound( "p2" ) ).toBe( true );

        expect( () => bb.unbind( "p2" ) ).not.toThrow();
        expect( bb.isBound( "p2" ) ).toBe( false );

        expect( () => bb.unbindAll() ).not.toThrow();
        expect( bb.isBound( "p1" ) ).toBe( false );
    } );

    test( "type mismatch", () => {
        let p1;

        const bb = new EasyBindingBlock();

        bb.addEntry( "p1", [Type.find( "number" )], null, value => { p1 = value; } );

        const updater = new Updater();
        const   curve = new ConstantCurve( Type.find( "vector3" ) );

        expect( () => bb.bind( "p1", updater, curve ) ).toThrow( TypeMismatchError );

        expect( bb.isBound( "p1" ) ).toBe( false );
    } );

    test( "bind and update", () => {
        let p1;

        const number = Type.find( "number" );
        const const_value = 100;

        const bb = new EasyBindingBlock();

        bb.addEntry( "p1", [number], null, value => { p1 = value; } );

        const updater = new Updater();
        const   curve = new ConstantCurve( number );
        curve.setConstantValue( const_value );

        bb.bind( "p1", updater, curve );

        updater.update( Time.fromNumber( 0 ) );

        expect( p1 ).toBeCloseTo( const_value );
    } );

    test( "unbind and update", () => {
        let p1 = undefined;

        const number = Type.find( "number" );
        const const_value = 100;

        const bb = new EasyBindingBlock();

        bb.addEntry( "p1", [number], null, value => { p1 = value; } );

        const updater = new Updater();
        const   curve = new ConstantCurve( number );
        curve.setConstantValue( const_value );

        bb.bind( "p1", updater, curve );
        bb.unbind( "p1" );

        updater.update( Time.fromNumber( 0 ) );

        expect( p1 ).toBeUndefined();
    } );

    test( "unbind and addEntry", () => {
        let p1;

        const number = Type.find( "number" );
        const  types = [number];
        const setter = value => { p1 = value; };

        const bb = new EasyBindingBlock();

        bb.addEntry( "p1", types, null, setter );

        const updater = new Updater();
        const   curve = new ConstantCurve( number );

        bb.bind( "p1", updater, curve );

        // unbind() してから、同じ id で addEntry()
        bb.unbind( "p1" );
        expect( () => bb.addEntry( "p1", types, null, setter ) ).not.toThrow();
    } );

} );


test('kflinear_curve_tests', () => {
    let parameter;

    let updater = new Updater();

    let type = Type.find( "vector3" );

    let curve = new KFLinearCurve( type );

    let keyframes = [];
    for ( let t = 0; t <= 100; ++t ) {
        keyframes.push( Time.fromNumber( t ) );
        keyframes.push( GeoMath.createVector3( [t, 2*t, 3*t] ) );
    }
    curve.setKeyFrames( keyframes );

    let binder = new Binder( updater, curve, type, v => { parameter = v; } );

    updater.update( Time.fromNumber( 50 ) );

    expect(parameter).not.toBeNull();

    binder.unbind();
});


test('kfstep_curve_tests', () => {
    let parameter;

    let updater = new Updater();

    let type = Type.find( "vector3" );

    let keyframes = [];
    for ( let t = 0; t <= 100; ++t ) {
        keyframes.push( Time.fromNumber( t ) );
        keyframes.push( GeoMath.createVector3( [t, 2*t, 3*t] ) );
    }

    let curve = new KFStepCurve( type, keyframes );

    let binder = new Binder( updater, curve, type, v => { parameter = v; } );

    updater.update( Time.fromNumber( 200 ) );

    expect(parameter).not.toBeNull();

    binder.unbind();
});


test( "a two-key step curve updates the parameter when the time lands exactly on the second key", () => {
    const type = Type.find( "number" );
    const curve = new KFStepCurve( type, [ Time.fromNumber( 1 ), 3, Time.fromNumber( 4 ), 7 ] );
    const updater = new Updater();
    const setter = jest.fn();
    const binder = new Binder( updater, curve, type, setter );

    updater.update( Time.fromNumber( 2 ) );
    // The step curve holds the first key's value until the second key.
    expect( setter ).toHaveBeenCalledTimes( 1 );
    expect( setter ).toHaveBeenLastCalledWith( 3 );

    updater.update( Time.fromNumber( 4 ) );
    // At the second key, its value replaces the first key's value.
    expect( setter ).toHaveBeenCalledTimes( 2 );
    expect( setter ).toHaveBeenLastCalledWith( 7 );

    updater.update( Time.fromNumber( 4 ) );
    expect( setter ).toHaveBeenCalledTimes( 2 );
    expect( setter ).toHaveBeenLastCalledWith( 7 );

    binder.unbind();
} );


describe( "Updater.update after unbinding a curve", () => {

    const type = Type.find( "number" );

    const createLinearCurve = ( t0, t1 ) => {
        const curve = new KFLinearCurve( type );
        curve.setKeyFrames( [ Time.fromNumber( t0 ), 0, Time.fromNumber( t1 ), 1 ] );
        return curve;
    };

    test( "Updater.update does not throw after unbinding a linear curve whose interval overlaps those of other curves", () => {
        const updater = new Updater();
        const binders = [ [0, 2], [1, 3], [2, 5] ].map( ( [t0, t1] ) => {
            const binder = new Binder( updater, createLinearCurve( t0, t1 ), type, () => {} );
            updater.update( Time.fromNumber( 0 ) );
            return binder;
        } );

        binders[1].unbind();

        expect( () => updater.update( Time.fromNumber( 10 ) ) ).not.toThrow();
    } );

    test( "Updater.update continues when a parameter setter unbinds a parameter of a later curve", () => {
        const bb = new animation.EasyBindingBlock();
        const types = [ type ];
        let p1;
        let p2;
        let unbind_p2 = false;
        bb.addEntry( "p1", types, null, value => {
            p1 = value;
            if ( unbind_p2 ) {
                bb.unbind( "p2" );
            }
        } );
        bb.addEntry( "p2", types, null, value => { p2 = value; } );

        // curve1 だけが (0, 5) で変化するので、getVaryCurves は curve1 を curve2 より先に返す
        const curve1 = new KFLinearCurve( type );
        curve1.setKeyFrames( [ Time.fromNumber( 0 ), 0, Time.fromNumber( 10 ), 10 ] );
        const curve2 = new KFLinearCurve( type );
        curve2.setKeyFrames( [ Time.fromNumber( 5 ), 100, Time.fromNumber( 10 ), 200 ] );

        const updater = new Updater();
        bb.bind( "p1", updater, curve1 );
        bb.bind( "p2", updater, curve2 );

        updater.update( Time.fromNumber( 0 ) );
        expect( p1 ).toBe( 0 );
        expect( p2 ).toBe( 100 );

        unbind_p2 = true;
        expect( () => updater.update( Time.fromNumber( 7 ) ) ).not.toThrow();
        expect( bb.isBound( "p2" ) ).toBe( false );
        expect( p1 ).toBeCloseTo( 7, DIGITS_LINEAR_INTERPOLATION );
        expect( p2 ).toBe( 100 );

        unbind_p2 = false;
        updater.update( Time.fromNumber( 8 ) );
        expect( p1 ).toBeCloseTo( 8, DIGITS_LINEAR_INTERPOLATION );
        expect( p2 ).toBe( 100 );

        bb.unbindAll();
    } );

    test( "Updater.update applies a constant curve that a parameter setter binds to a parameter of a later curve by the next update", () => {
        const bb = new animation.EasyBindingBlock();
        const types = [ type ];
        let p1;
        let p2;
        let rebind_p2 = false;

        const constant = new ConstantCurve( type );
        constant.setConstantValue( 999 );

        const updater = new Updater();
        bb.addEntry( "p1", types, null, value => {
            p1 = value;
            if ( rebind_p2 ) {
                rebind_p2 = false;
                bb.bind( "p2", updater, constant );
            }
        } );
        bb.addEntry( "p2", types, null, value => { p2 = value; } );

        const curve1 = new KFLinearCurve( type );
        curve1.setKeyFrames( [ Time.fromNumber( 0 ), 0, Time.fromNumber( 10 ), 10 ] );
        const curve2 = new KFLinearCurve( type );
        curve2.setKeyFrames( [ Time.fromNumber( 5 ), 100, Time.fromNumber( 10 ), 200 ] );

        bb.bind( "p1", updater, curve1 );
        bb.bind( "p2", updater, curve2 );

        updater.update( Time.fromNumber( 0 ) );
        expect( p2 ).toBe( 100 );

        rebind_p2 = true;
        updater.update( Time.fromNumber( 7 ) );
        expect( p1 ).toBeCloseTo( 7, DIGITS_LINEAR_INTERPOLATION );
        expect( p2 ).toBe( 100 );

        updater.update( Time.fromNumber( 8 ) );
        expect( p2 ).toBe( 999 );

        updater.update( Time.fromNumber( 9 ) );
        expect( p2 ).toBe( 999 );

        bb.unbindAll();
    } );

    test( "Updater.update does not throw after unbinding a two-key step curve that shares a key time with other curves", () => {
        const updater = new Updater();
        for ( const [t0, t1] of [ [0, 3], [1, 5], [3, 6] ] ) {
            new Binder( updater, createLinearCurve( t0, t1 ), type, () => {} );
        }
        const step = new KFStepCurve( type, [ Time.fromNumber( 0 ), 0, Time.fromNumber( 3 ), 1 ] );
        const binder = new Binder( updater, step, type, () => {} );
        updater.update( Time.fromNumber( 0 ) );

        binder.unbind();

        expect( () => updater.update( Time.fromNumber( 10 ) ) ).not.toThrow();
    } );

} );


test('compovec_curve_tests', () => {
    let parameter;

    let updater = new Updater();

    let type = Type.find( "vector3" );

    let curve = new ComboVectorCurve( type );

    for ( let i = 0; i < 3; ++i ) {
        let child = new ConstantCurve( Type.find( "number" ) );
        child.setConstantValue( i + 1 );
        curve.setChild( i, child );
    }

    let binder = new Binder( updater, curve, type, v => { parameter = v; } );

    updater.update( Time.fromNumber( 50 ) );

    expect(parameter).not.toBeNull();

    binder.unbind();
});


describe( "ComboVectorCurve constructor type validation", () => {

    const TypeMismatchError = animation.TypeMismatchError;

    // 子関数の定数値 (要素ごとに異なる非ゼロ値)
    const compo_values = [3, 5, 7, 11];

    /**
     * compo_values を定数値とする number 型の子関数を dimension 個生成
     */
    const createChildren = ( dimension ) => {
        const number = Type.find( "number" );

        let children = [];
        for ( let i = 0; i < dimension; ++i ) {
            children.push( new ConstantCurve( number, compo_values[i] ) );
        }

        return children;
    };

    /**
     * type_name のベクトル型が受理され、各要素が子関数の値になることを確認
     */
    const expectAccepted = ( type_name, dimension ) => {
        const type = Type.find( type_name );

        const curve = new ComboVectorCurve( type, createChildren( dimension ) );
        const value = curve.getValue( Time.fromNumber( 13 ), type );

        expect( value ).toHaveLength( dimension );
        for ( let i = 0; i < dimension; ++i ) {
            expect( value[i] ).toBeCloseTo( compo_values[i] );
        }
    };

    test( "accepts vector2", () => {
        expectAccepted( "vector2", 2 );
    } );

    test( "accepts vector3", () => {
        expectAccepted( "vector3", 3 );
    } );

    test( "accepts vector4", () => {
        expectAccepted( "vector4", 4 );
    } );

    test( "rejects number", () => {
        expect( () => new ComboVectorCurve( Type.find( "number" ) ) ).toThrow( TypeMismatchError );
    } );

    test( "rejects number with children", () => {
        // 子関数が妥当でも、型の検証は構築子で先に失敗する
        expect( () => new ComboVectorCurve( Type.find( "number" ), createChildren( 1 ) ) ).toThrow( TypeMismatchError );
    } );

    test( "rejects boolean", () => {
        expect( () => new ComboVectorCurve( Type.find( "boolean" ) ) ).toThrow( TypeMismatchError );
    } );

    test( "rejects string", () => {
        expect( () => new ComboVectorCurve( Type.find( "string" ) ) ).toThrow( TypeMismatchError );
    } );

    test( "rejects matrix", () => {
        expect( () => new ComboVectorCurve( Type.find( "matrix" ) ) ).toThrow( TypeMismatchError );
    } );

} );


test('value_change_test', () => {
    let parameter;

    let type = Type.find( "number" );

    let invr  = new Invariance();
    invr.write( new Interval( Time.fromNumber( 0 ), Time.fromNumber( 1 ), true, true ).getPrecedings() );
    invr.write( new Interval( Time.fromNumber( 0 ), Time.fromNumber( 1 ), true, true ).getFollowings() );

    let updater = new Updater();
    let   curve = new ValueChangeCurve( invr );
    let  binder = new Binder( updater, curve, type, v => { parameter = v; } );

    updater.update( Time.fromNumber( -1 ) );

    curve.changeValue( new Interval( Time.fromNumber( -0.1 ), Time.fromNumber( 1.1 ), false, false ),
                       invr );

    binder.unbind();
});


// 検索対象は AnimUtil の実装そのもの。テスト側に同じ二分探索を写すと、
// 実装が壊れてもテストが一緒に壊れるだけで検出できない。
test('find_keyframe_tests', () => {
    for ( let j = 1; j <= 50; ++j ) {
        let array = new Array( j );
        for ( let i = 0; i < j; ++i ) {
            array[i] = Time.fromNumber( i );
        }

        const find = t => AnimUtil.findKeyFrameIndex( Time.fromNumber( t ), array, 0, array.length );

        // キー時刻に一致するとき、返るのはその次の索引
        for ( let i = 0; i < array.length; ++i ) {
            expect( find( i ) ).toBe( i + 1 );
        }

        for ( let i = 0; i < array.length - 1; ++i ) {
            expect( find( i + 0.5 ) ).toBe( i + 1 );
        }

        expect( find( -1 ) ).toBe( 0 );
        expect( find( -0.5 ) ).toBe( 0 );
        expect( find( array.length ) ).toBe( array.length );
    }
});




/**
 * テスト用関数
 */
class ValueChangeCurve extends Curve
{
    /**
     */
    constructor( invariance )
    {
        super();
        this._invariance = invariance.clone();
    }

    /**
     */
    changeValue( interval, invariance )
    {
        this._invariance = invariance.clone();
        this.notifyValueChange( interval );
    }

    /**
     * @override
     */
    isTypeSupported( type )
    {
        return true;
    }

    /**
     * @override
     */
    getValue( time, type )
    {
        return type.getDefaultValue();
    }

    /**
     * @override
     */
    getInvariance( interval )
    {
        return this._invariance.getNarrowed( interval );
    }

}



// KFStepCurve の値はキー時刻の一点で変わる。Updater がその点をまたぐ更新で値を届けることを、
// 2 キーと 3 キーで、前進・後退・キー時刻ちょうどの更新について固定する。
test.each( [
    [ "two keys",   [ 0, 10, 1, 20 ],        [ [ 0.5, 10 ], [ 1, 20 ], [ 2, 20 ], [ 0.5, 10 ], [ 1, 20 ], [ -1, 10 ] ] ],
    [ "three keys", [ 0, 10, 1, 20, 2, 30 ], [ [ 0.5, 10 ], [ 1, 20 ], [ 1.5, 20 ], [ 2, 30 ], [ 3, 30 ], [ 0.5, 10 ], [ 1.5, 20 ], [ -1, 10 ] ] ],
] )( 'a step curve with %s changes its value at each key time through the updater', ( _name, keys, steps ) => {
    const number = Type.find( "number" );
    const curve = new KFStepCurve( number );
    curve.setKeyFrames( keys.map( ( v, i ) => i % 2 === 0 ? Time.fromNumber( v ) : v ) );

    let latest = null;
    const block = new animation.EasyBindingBlock();
    block.addEntry( "p", [ number ], null, value => { latest = value; } );
    const updater = new Updater();
    block.bind( "p", updater, curve );
    for ( const [ t, expected ] of steps ) {
        updater.update( Time.fromNumber( t ) );
        expect( latest ).toBe( expected );
    }

    // 不変区間はキー時刻を含まない
    const key_times = keys.filter( ( _, i ) => i % 2 === 0 );
    const covers = time => curve.getInvariance( Interval.UNIVERSAL )._$getArray().some( ival => ival.includesTime( Time.fromNumber( time ) ) );
    expect( key_times.slice( 1 ).map( covers ) ).toEqual( key_times.slice( 1 ).map( () => false ) );
    expect( covers( 0.5 ) ).toBe( true );
} );


// Updater は変化点 (一点の非不変区間) を端の開閉で 4 種に分けて持つ。左閉右開の区間に続く点 (oneshot_L) は、
// 左からその時刻へ進む更新で拾われなければならない。
test( 'the updater collects a change point at the start of a left-closed interval', () => {
    const number = Type.find( "number" );
    // (-∞, 1) で 10、[1, ∞) で 20 と申告する曲線 (変化点 1 は右側の区間の端に含まれる)
    class LeftClosedStep extends animation.Curve {
        isTypeSupported( type ) { return type === number; }
        getValue( time, type ) { return time.lessThan( Time.fromNumber( 1 ) ) ? 10 : 20; }
        getInvariance( interval ) {
            const one = Time.fromNumber( 1 );
            return new animation.Invariance()
                .write( new Interval( Time.MIN_TIME, one, false, true ) )
                .write( new Interval( one, Time.MAX_TIME, false, false ) )
                .getNarrowed( interval );
        }
    }
    let latest = null;
    const block = new animation.EasyBindingBlock();
    block.addEntry( "p", [ number ], null, value => { latest = value; } );
    const updater = new Updater();
    block.bind( "p", updater, new LeftClosedStep() );
    for ( const [ t, expected ] of [ [ 0.5, 10 ], [ 1, 20 ], [ 0.5, 10 ], [ 3, 20 ] ] ) {
        updater.update( Time.fromNumber( t ) );
        expect( latest ).toBe( expected );
    }
} );
