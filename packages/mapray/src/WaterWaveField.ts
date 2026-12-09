import { Vector2, Vector3 } from "./GeoMath";
import type UniformBufferFormat from "./gpu/UniformBufferFormat";


/**
 * 共有の波の場 (`shader/common/water_wave.glsl`) が要る値と、その渡し方。
 *
 * 可視の水面と書き込みパスが同じ場を評価しないと、書き込んだ模様が見えている波と
 * ずれる。渡す値の一覧を場のすぐ隣に 1 つだけ置き、パスごとに書き写さない。
 *
 * 非公開の印は関数側に付ける。namespace に付けると宣言ごと落ちて、ここの型を
 * 再輸出しているマテリアルの .d.ts が宙に浮く。コメントの中に書くだけでも
 * タグとして読まれるので、この文章では印そのものを書かない。
 */
namespace WaterWaveField {


/** 波の場を決める値。可視の水面と書き込みパスで同じでなければならない。 */
export interface WaveParameter {
    time: number;
    noise_grad_scale: number;
    align_size: number;
    wave_speed: number;
    wave_cycle_sec: number;
    wave_sharpness: number;
    wave_height: number;
    wave_steepness: number;
    /** 評価する波の本数と Gerstner 自己変位の有無。描画品質が決める。 */
    wave_count: number;
    wave_self_disp: boolean;
    /** 表層の流れ [m/s] (波平面座標)。 */
    current: Vector2;
}


/** 波平面の基底。書き込み先のパッチが載る面を決める。 */
export interface BasisParameter {
    f_ag: Vector3;
    s_ag: Vector3;
    n_ag: Vector3;
    /** dot( 水面上の点, n_ag ) */
    plane_offset: number;
}


/**
 * 波の場の uniform の値を、uniform ブロックの値として `out` へまとめて書く。
 *
 * 1 つでも書き忘れると未設定の 0 が入る。0 は「warp 近似の経路・Gerstner なし・
 * 波 0 本」を意味するので、見えている波と違う場で書き込むことになる。
 *
 * @internal
 */
export function writeWaveValues( wave: WaveParameter, out: UniformBufferFormat.Values ): void
{
    out.u_time             = wave.time;
    out.u_noise_grad_scale = wave.noise_grad_scale;
    out.u_align_size0      = wave.align_size;
    out.u_wave_speed       = wave.wave_speed;
    out.u_wave_cycle_sec   = wave.wave_cycle_sec;
    out.u_wave_sharpness   = wave.wave_sharpness;
    out.u_wave_height      = wave.wave_height;
    out.u_wave_steepness   = wave.wave_steepness;
    out.u_wave_count       = wave.wave_count;
    out.u_wave_self_disp   = wave.wave_self_disp ? 1 : 0;
    out.u_current          = wave.current;
}


/**
 * 波平面の基底を、uniform ブロックの値として `out` へ書く。
 *
 * @internal
 */
export function writeBasisValues( basis: BasisParameter, out: UniformBufferFormat.Values ): void
{
    out.u_f_ag         = basis.f_ag;
    out.u_s_ag         = basis.s_ag;
    out.u_n_ag         = basis.n_ag;
    out.u_plane_offset = basis.plane_offset;
}


/**
 * 共有 glsl の汀線経路 (打ち寄せる波の位相) を畳む値を、uniform ブロックの値として `out` へ書く。
 *
 * 書き込みパスはこの経路を使わない。未設定の既定値に頼らず明示する。
 *
 * @internal
 */
export function writeDisabledShoreValues( out: UniformBufferFormat.Values ): void
{
    out.u_use_shore_map = 0;
    out.u_shore_waves   = 0.0;
}


} // namespace WaterWaveField


export default WaterWaveField;
