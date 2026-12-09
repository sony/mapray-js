


namespace Text {



/**
 * ソースコードのインデントを0レベルに調整します。
 *
 */
export function indent0( code: string, option: FormatOption = {} ): string {
    option.indent = 0;
    return indent(code, option);
}


/**
 * ソースコードのインデントを1レベルに調整します。
 *
 */
export function indent1( code: string, option: FormatOption = {} ): string {
    option.indent = 1;
    return indent(code, option);
}



/**
 * ソースコードのインデントを調整します。
 *
 */
export function indent(code: string, option: FormatOption = {}): string {
    const indent      = option.indent      !== undefined ? option.indent      : 0;
    const indentWidth = option.indentWidth !== undefined ? option.indentWidth : 4;
    const trimLines   = option.trimLines   !== undefined ? option.trimLines   : true;
    /*
    |     code = indent(`     <= 最初の行が空行なら削除
    |         line 1          ---
    |         line 2           ^ 
    |         line 3           | 指定したインデントに調節
    |          :               v 
    |         line N          ---
    |     `)                  <= 最後の行が空行なら削除
    |<--->|　入力側ソースコードのインデントは出力に影響しない
    */

    let cs = code.split("\n");
    if ( cs.length > 1 && cs[0].match( WHOLE_EMPTY_REGEXP ) ) cs.splice(0, 1);
    if ( cs.length > 1 && cs[cs.length - 1].match( WHOLE_EMPTY_REGEXP ) ) cs.splice( cs.length - 1, 1 );
    let m = cs[0].match( FIRST_EMPTY_REGEXP );
    const codeIndent = m ? m[1].length : 0;
    const newIndent = indent * indentWidth;
    const diffIndent = newIndent - codeIndent;
    if ( diffIndent > 0 ) {
        const SPACE = getSpace( diffIndent );
        for ( let i=0; i<cs.length; i++) {
            cs[i] = SPACE + cs[i];
        }
    }
    else if ( diffIndent < 0 ) {
        for ( let i=0; i<cs.length; i++) {
            m = cs[i].match( FIRST_EMPTY_REGEXP );
            if ( m ) {
                const lineIndent = m[1].length;
                cs[i] = cs[i].substring( Math.min( -diffIndent, lineIndent ) );
            }
        }
    }
    return cs.join("\n");
}



/**
 * スペース文字列を生成します。
 * @param len 長さ
 */
export function getSpace( len: number ) {
    if ( len === 0 ) return "";
    let space = "";
    for ( let s=" "; ; s+=s ) {
        if ( len % 2 === 1 ) space += s;
        if ( len === 1 ) break;
        len = len >> 1;
    }
    return space;
}



export const LINE_BREAK = "\n";



export interface FormatOption {
    indent?: number;
    indentWidth?: number;
    trimLines?: boolean;
}



} // namespace Text



const EMPTY_REGEXP = new RegExp("\\s*");
const WHOLE_EMPTY_REGEXP = new RegExp("^(\\s*)$");
const FIRST_EMPTY_REGEXP = new RegExp("^(\\s*)");
const LAST_EMPTY_REGEXP = new RegExp("(\\s*)$");



export default Text;
