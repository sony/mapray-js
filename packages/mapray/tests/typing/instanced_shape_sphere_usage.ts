// InstancedMeshNode.shape_sphere が読めて、書き換えられない型であることを固定する。
//
// このファイルは実行されない。`api_typing_tests.js` が tsc に掛ける。
// 返す球はノードが持つものなので、書き換えがカリングの球を壊さないよう型で止める。

import mapray from "../../dist/es/@types/mapray";


/** 形の球の半径と中心を読む */
export function readShapeSphere( node: mapray.InstancedMeshNode ): number
{
    const sphere = node.shape_sphere;
    if ( sphere === undefined ) {
        return 0;
    }
    const radius: number = sphere.radius;
    const x: number = sphere.center[0];
    return radius + x;
}


export function writeShapeSphere( node: mapray.InstancedMeshNode ): void
{
    const sphere = node.shape_sphere;
    if ( sphere === undefined ) {
        return;
    }
    // @ts-expect-error  半径は読み出し専用
    sphere.radius = 1;
    // @ts-expect-error  中心の成分は読み出し専用
    sphere.center[0] = 1;
}
