/**
 * ディスクリプタの内容が一致するリソースを再利用するキャッシュ。
 *
 * 同じディスクリプタオブジェクトが渡された場合は、文字列キーの生成を省く。
 *
 * @internal
 */
import { cfa_assert } from "../util/assertion";


/** 同じディスクリプタの再利用を何回に 1 回確かめるか */
const CHECK_INTERVAL = 16;


/** ディスクリプタが使った後に書き換えられていないかを確かめるための記録 */
interface DescriptorCheck {

    /** 最初に使ったときのキー */
    key: string;

    /** 再利用された回数 */
    num_hits: number;

}


class OptionKeyedCache<O extends object, V> extends Map<string, V> {

    /**
     * @param key_of - ディスクリプタの内容からキーを生成する関数
     * @param create - ディスクリプタから値を生成する関数
     */
    constructor( key_of: ( option: O ) => string,
                 create: ( option: O ) => V )
    {
        super();
        this._key_of = key_of;
        this._create = create;
    }


    /**
     * ディスクリプタに対応する値を取得する。キャッシュにない場合は生成して保存する。
     *
     * @param option - ディスクリプタ
     */
    resolve( option: O ): V
    {
        const known = this._by_option.get( option );
        if ( known !== undefined ) {
            // 使った後に書き換えたディスクリプタは、古い値を返してしまう。検査は production では無効になる
            cfa_assert( this._isUnchanged( option ),
                        "mapray: a descriptor was changed after it was used; make a new descriptor instead" );
            return known;
        }

        const key = this._key_of( option );
        let value = this.get( key );
        if ( value === undefined ) {
            value = this._create( option );
            this.set( key, value );
        }
        this._by_option.set( option, value );
        this._checks.set( option, { key, num_hits: 0 } );
        return value;
    }


    /**
     * 前に使ったディスクリプタの内容が、そのときから変わっていないかを確かめる
     *
     * キーの再生成は重く、毎回行うと devel ビルドの描画が 2 割ほど遅くなる。
     * ディスクリプタごとに、最初の再利用と、その後は {@link CHECK_INTERVAL} 回に 1 回だけ確かめる。
     */
    private _isUnchanged( option: O ): boolean
    {
        const check = this._checks.get( option );
        if ( check === undefined ) return true;
        if ( check.num_hits++ % CHECK_INTERVAL !== 0 ) return true;
        return this._key_of( option ) === check.key;
    }


    override clear(): void
    {
        super.clear();
        this._by_option = new WeakMap<O, V>();
        this._checks = new WeakMap<O, DescriptorCheck>();
    }


    private readonly _key_of: ( option: O ) => string;
    private readonly _create: ( option: O ) => V;
    private _by_option = new WeakMap<O, V>();
    private _checks = new WeakMap<O, DescriptorCheck>();

}


export default OptionKeyedCache;
