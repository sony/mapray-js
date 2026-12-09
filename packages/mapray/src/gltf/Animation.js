import Accessor from "./Accessor";

/**
 * glTF の animation に対応
 * @memberof mapray.gltf
 * @private
 */
class Animation {

    /**
     * 初期化
     * @param {mapray.gltf.Context} ctx    読み込みコンテキスト
     * @param {number}              index  animations 配列の索引
     */
    constructor( ctx, index ) {
        const jnode = ctx.gjson.animations[index];
        this._name = jnode.name;
        this._channels = [];

        for ( const channel of jnode.channels ) {
            let anim_channel = {};
            anim_channel.target = channel.target.node;
            anim_channel.transform = channel.target.path;
            anim_channel.pointer = channel.target.path === "pointer" ? ( channel.target.extensions?.KHR_animation_pointer?.pointer ?? null ) : null;

            let sampler = jnode.samplers[channel.sampler];
            anim_channel.interpolation = sampler.interpolation;
            anim_channel.time = new Accessor( ctx, sampler.input );
            anim_channel.value_data = new Accessor( ctx, sampler.output );
            ctx.addAccessor( anim_channel.time, "CPU" );
            ctx.addAccessor( anim_channel.value_data, "CPU" );

            this._channels.push( anim_channel );
        }
    }

    /**
     * チャンネル配列を取得
     * @type {object}  チャンネルオブジェクト配列
     * @readonly
     */
    get channels() { return this._channels; }

    /**
     * 名前を取得
     * @type {string}  アニメーション名前
     * @readonly
     */
    get name() { return this._name; }
}

export default Animation;
