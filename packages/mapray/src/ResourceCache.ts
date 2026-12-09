import type PbrMaterial from "./PbrMaterial";


/**
 * シーン単位のレンダリング資源キャッシュ
 *
 * {@link Scene} が 1 個所有する。モデルの読み込みで生成される {@link PbrMaterial} と
 * shader variant 単位のマテリアル (プログラム) を intern し、同じキーに対して
 * 同一インスタンスを返す。
 *
 * @internal
 */
class ResourceCache {

    // container_key -> (material_index -> PbrMaterial)。
    // コンテナの解放と同時に回収されるよう WeakMap にする
    private readonly _pbr_materials: WeakMap<object, Map<number, PbrMaterial>>;

    private readonly _programs: Map<string, unknown>;

    // factory が投げた例外 (key ごと)。失敗した variant を毎フレーム link し直さないために記憶する
    private readonly _program_failures: Map<string, unknown>;


    constructor()
    {
        this._pbr_materials = new WeakMap();
        this._programs      = new Map();
        this._program_failures = new Map();
    }


    /**
     * (container_key, material_index) に対応する PbrMaterial を取得
     *
     * 初回は factory で生成して登録し、以降は同一インスタンスを返す。
     *
     * @param container_key   モデルコンテナを識別するオブジェクト
     * @param material_index  glTF の material 索引 (material 未指定の既定マテリアルは -1)
     * @param factory         初回登録時の生成関数
     */
    internPbrMaterial( container_key:  object,
                       material_index: number,
                       factory:        () => PbrMaterial ): PbrMaterial
    {
        let by_index = this._pbr_materials.get( container_key );
        if ( !by_index ) {
            by_index = new Map();
            this._pbr_materials.set( container_key, by_index );
        }

        let material = by_index.get( material_index );
        if ( !material ) {
            material = factory();
            by_index.set( material_index, material );
        }

        return material;
    }


    /**
     * key に対応するプログラム (shader variant 単位のマテリアル) を取得
     *
     * 初回は factory で生成して登録し、以降は同一インスタンスを返す。
     * キー文字列が variant を一意に表すことは呼び出し側が保証する。
     * factory が例外を投げた key は失敗として記憶し、再要求では factory を
     * 呼ばずに同じ例外を投げる。
     *
     * @param key      variant を一意に表すキー文字列
     * @param factory  初回登録時の生成関数
     */
    internProgram<T>( key: string, factory: () => T ): T
    {
        let program = this._programs.get( key );
        if ( program === undefined ) {
            if ( this._program_failures.has( key ) ) {
                throw this._program_failures.get( key );
            }
            try {
                program = factory();
            }
            catch ( error ) {
                this._program_failures.set( key, error );
                throw error;
            }
            this._programs.set( key, program );
        }

        return program as T;
    }


    /**
     * 登録済みプログラムを列挙する (variant の先行コンパイル用)
     *
     * fn の中で intern してはならない (走査中の Map に追加される)。
     */
    forEachProgram( fn: ( program: unknown ) => void ): void
    {
        this._programs.forEach( program => fn( program ) );
    }


    /**
     * 登録済みのプログラムを破棄して登録を空にする ({@link Scene.dispose} から呼ぶ)
     */
    dispose(): void
    {
        this._programs.forEach( program => ( program as { dispose?: () => void } ).dispose?.() );
        this._programs.clear();
        this._program_failures.clear();
    }

}


export default ResourceCache;
