// Scene・Tiles3DScene などを偽の viewer で作るテストが、ログを集めるために共有する道具

import Viewer from "../../dist/es/Viewer";
import Logger from "../../dist/es/Logger";


/**
 * 偽の viewer に本物の Logger を持たせ、Viewer の log・runLogBuffered・addEventListenerForLog・
 * removeEventListenerForLog を付ける (配信の順序・console への出力は本物と同じになる)。
 *
 * @param viewer  偽の viewer。省略すると空のオブジェクト
 * @returns viewer
 */
export function withLogger( viewer = {} )
{
    viewer._logger = new Logger();
    for ( const name of [ "log", "runLogBuffered", "addEventListenerForLog", "removeEventListenerForLog" ] ) {
        viewer[name] = Viewer.prototype[name];
    }
    return viewer;
}


/** viewer に届いたログを集める配列を返す */
export function collectLogs( viewer )
{
    const received = [];
    viewer.addEventListenerForLog( item => { received.push( item ); } );
    return received;
}
