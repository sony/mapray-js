import { cfa_assert } from "./util/assertion";


/**
 * 多角形を三角形に分割
 *
 * 入力した多角形を三角形に分割して結果を返す。
 *
 * 構築子と addBoundary() で多角形を入力して、run() メソッドでそれを三角形に分割して返す。
 *
 * 実装のアルゴリズムと用語は基本的にコンピュータ・ジオメトリ (近代科学社) の第３章「多角形の三角形分割」を参考にしている。
 *
 * @internal
 */
class Triangulator {

    private _points: Float64Array;
    private _polygons: Set<Polygon>;

    /**
     * points は多角形の頂点の xy 座標の配列である。
     *
     * 座標系は x 軸が右方向、y 軸が上方向を想定している。
     *
     * @param points  頂点配列
     * @param offset  最初の頂点のインデックス (>= 0)
     * @param stride  頂点の間隔 (>= 2)
     * @param count   頂点数
     */
    constructor( points: ArrayLike<number>, offset: number, stride: number, count: number )
    {
        this._points   = new Float64Array( 2 * count );
        this._polygons = new Set<Polygon>();

        // 頂点座標を複製
        let src = offset;
        let dst = 0;
        for ( let i = 0; i < count; ++i ) {
            this._points[dst]     = points[src];
            this._points[dst + 1] = points[src + 1];
            src += stride;
            dst += 2;
        }
    }


    /**
     * 多角形の境界を追加
     *
     * インデックスの順序は外側境界のときは反時計回り、内側境界のときは時計回りでなければならない。
     *
     * 内側境界を追加するときは、その外側の境界も追加しなければならない。追加の順序はどちらが先でも良い。
     *
     * 境界内または複数の境界間でエッジが交差してはならない。同じように頂点が他の頂点またはエッジの上に乗ってはならない。
     *
     * @param indices  多角形の境界を表す 3 個以上の頂点インデックス
     */
    addBoundary( indices: ArrayLike<number> )
    {
        this._polygons.add( Polygon.create( this._points, indices ) );
    }


    /**
     * 多角形を三角形に分割して結果を取得
     *
     * 各々の三角形は 3 つの整数インデックスが反時計回りに並べて表現される。
     * すべての三角形に対して、その表現を連結した配列を出力する。
     *
     * インデックスは入力頂点の最初の頂点を 0 とする。
     *
     * @throws Error  想定外の多角形
     *
     * @return 三角形の頂点インデックスの配列
     */
    run(): Uint32Array
    {
        // 多角形を y 単調多角形に分割
        this._makeYMonotonePolygons();

        const triangles = new Uint32Array( 3 * this._numTriangles() );
        let    offset = 0;

        // 各 y 単調多角形を三角形に分割
        for ( const polygon of this._polygons ) {
            const temp = this._makeTriangleArray( polygon );
            triangles.set( temp, offset );
            offset += temp.length;
        }

        if ( offset !== triangles.length ) {    // 重なり頂点によって生じた面積 0 三角板の除去
            return triangles.slice( 0, offset );
        }

        return triangles;
    }


    /**
     * 三角形の数を取得
     *
     * @return 三角形の数
     */
    private _numTriangles(): number
    {
        let count = 0;

        for ( const polygon of this._polygons ) {
            count += polygon.numVertices() - 2;
        }

        return count;
    }


    /**
     * 多角形を y 単調多角形に分割
     *
     * this._polygons を y 軸単調な部分多角形に分割する。
     */
    private _makeYMonotonePolygons()
    {
        const vertices = this._getYOrderedVertices();
        const edge_mgr = new EdgeManager();
        const diag_mgr = new DiagonalManager( this._polygons );

        for ( let i = 0; i < vertices.length; ++i ) {
            const vertex = vertices[i];

            switch ( vertex.getVertexType() ) {
                case "start": {
                    const ledge = vertex.getFrontEdge();
                    edge_mgr.addEdge( ledge, vertex );
                } break;

                case "end": {
                    const ledge = vertex.getBackEdge();
                    const lhelp = edge_mgr.getHelper( ledge );
                    if ( lhelp && lhelp.getVertexType() === "merge" ) {
                        diag_mgr.addDiagonal( vertex, lhelp );
                    }
                    edge_mgr.removeEdge( ledge );
                } break;

                case "split": {
                    const nedge = edge_mgr.findNearestLeftEdge( vertex );
                    const helper = edge_mgr.getHelper( nedge );
                    if ( helper ) {
                        diag_mgr.addDiagonal( vertex, helper );
                        edge_mgr.setHelper( nedge, vertex );

                        const redge = vertex.getFrontEdge();
                        edge_mgr.addEdge( redge, vertex );
                    }
                } break;

                case "merge": {
                    const redge = vertex.getBackEdge();
                    const rhelp = edge_mgr.getHelper( redge );
                    if ( rhelp && rhelp.getVertexType() === "merge" ) {
                        diag_mgr.addDiagonal( vertex, rhelp );
                    }
                    edge_mgr.removeEdge( redge );

                    const nedge = edge_mgr.findNearestLeftEdge( vertex );
                    const nhelp = edge_mgr.getHelper( nedge );
                    if ( nhelp && nhelp.getVertexType() === "merge" ) {
                        diag_mgr.addDiagonal( vertex, nhelp );
                    }
                    edge_mgr.setHelper( nedge, vertex );
                } break;

                case "regular": {
                    if ( vertex.isRightInner() ) {
                        // vertex の局所右は多角形の内側
                        const uedge = vertex.getBackEdge();
                        const uhelp = edge_mgr.getHelper( uedge );
                        if ( uhelp && uhelp.getVertexType() === "merge" ) {
                            diag_mgr.addDiagonal( vertex, uhelp );
                        }
                        edge_mgr.removeEdge( uedge );

                        const dedge = vertex.getFrontEdge();
                        edge_mgr.addEdge( dedge, vertex );
                    }
                    else {
                        // vertex の局所右は多角形の外側
                        const nedge = edge_mgr.findNearestLeftEdge( vertex );
                        const nhelp = edge_mgr.getHelper( nedge );
                        if ( nhelp && nhelp.getVertexType() === "merge" ) {
                            diag_mgr.addDiagonal( vertex, nhelp );
                        }
                        edge_mgr.setHelper( nedge, vertex );
                    }
                } break;
            }
        }

        // this._polygons を対角線により分割
        diag_mgr.splitPolygons();
    }


    /**
     * 上から順の頂点配列を取得
     *
     * @return Y 位置降順の頂点配列
     */
    private _getYOrderedVertices(): Vertex[]
    {
        const vertices: Vertex[] = [];

        for ( const polygon of this._polygons ) {
            Array.prototype.push.apply( vertices, polygon.getVertices() );
        }

        vertices.sort( ( a, b ) => Vertex.comparePositionY( b, a ) );
        // 頂点の重なりをチェック
        if ( this._checkSameCoordVertex( vertices ) ) {
            // 頂点の重なりがあったのでもう一度ソート
            return vertices.sort( ( a, b ) => Vertex.comparePositionY( b, a ) );
        }

        return vertices;
    }


    /**
     * 重なり頂点の検出と重なり頂点の法線の計算
     *
     * 重なり頂点をソートするためにポリゴンの外側へ向かう法線を計算する。
     *
     * @param vertices 共有頂点が隣接している必要があるためソート済みの頂点配列
     *
     * @return 重なり頂点の検出時 true
     */
    private _checkSameCoordVertex( vertices: Vertex[] ): boolean
    {
        let ret = false;

        let prev: Vertex | null = null;
        for ( const vertex of vertices ) {
            if ( prev ) {
                if ( prev.x === vertex.x && prev.y === vertex.y ) {
                    vertex.calcNormal();
                    if ( prev.nrmx === 0 && prev.nrmy === 0 ) {
                        prev.calcNormal();
                    }
                    ret = true;
                }
            }

            prev = vertex;
        }

        return ret;
    }


    /**
     * 多角形を三角形に分割
     *
     * y 単調多角形 polygon を 1 つ以上の三角形に分割して返す。
     *
     * 1 つの三角形は 3 つの整数インデックスで表現され、三角形数の3倍の長さの整数配列を返す。
     * このインデックスは入力頂点配列に対するもので、3 頂点は反時計回りで格納される。
     *
     * @param polygon  y 単調多角形
     *
     * @return 三角形の配列
     */
    private _makeTriangleArray( polygon: Polygon ): Uint32Array
    {
        let ti = 0;
        const triangles = new Uint32Array( 3 * ( polygon.numVertices() - 2 ) );

        const stack = new Stack();

        let vi = 0;
        const vertices = polygon.getVertices().sort( ( a, b ) => Vertex.comparePositionY( b, a ) );
        let is_right = ( vertices[0].prev === vertices[1] );  // スタックのチェインが右側か？

        // upper はスタック上で lower の 1 つ上の頂点。
        // 面積 0 の場合は呼び出し側で共有頂点か一直線かを見分けるので、出力の有無にかかわらず面積を返す
        const add_triangle = ( vertex: Vertex, upper: Vertex, lower: Vertex ): number => {
            const a = is_right ? upper : lower;
            const b = is_right ? lower : upper;
            const area = Vertex.calcArea( vertex, a, b );
            if ( area > 0 ) {
                triangles[ti++] = vertex.id;
                triangles[ti++] = a.id;
                triangles[ti++] = b.id;
            }
            return area;
        };

        const add_fan = ( vertex: Vertex ): void => {
            let v2 = stack.pop();
            while ( stack.size > 0 ) {
                const v3 = stack.pop();
                add_triangle( vertex, v2, v3 );
                v2 = v3;
            }
        };

        stack.push( vertices[vi++] );
        stack.push( vertices[vi++] );

        while ( vi < vertices.length - 1 ) {
            const vertex = vertices[vi];

            const is_same_chain = ( vertex === ( is_right ? stack.top.prev : stack.top.next ) );

            if ( is_same_chain ) {
                let v2 = stack.pop();
                while ( stack.size > 0 ) {
                    const v3 = stack.top;
                    const area = add_triangle( vertex, v2, v3 );
                    if ( area > 0 ) {
                        // 対角線が多角形の内部 -> 三角形を取り出した
                        v2 = stack.pop();
                    }
                    else if ( area === 0 ) {
                        // 共有頂点による面積 0 の三角板は除去する
                        if ( Vertex.hasSamePosition( vertex, v2, v3 ) ) {
                            v2 = stack.pop();
                        }
                        // 3 点が一列に並んで面積 0 となった場合
                        else {
                            // 3 点とも別座標の場合は共有頂点による面積 0 ではない
                            // 反対側の頂点列から対角線を引いてもらうべきなので stack を変更しない
                            break;
                        }
                    }
                    else {
                        break;
                    }
                }
                stack.push( v2 );  // 最後にポップした頂点をスタックに戻す
                stack.push( vertex );
            }
            else {
                add_fan( vertex );
                stack.push( vertices[vi - 1] );
                stack.push( vertex );

                // スタックのチェインが左右反転
                is_right = !is_right;
            }

            ++vi;
        }

        // スタックの最初と最後の頂点を除いて、最下点から
        // スタック上のすべての頂点への対角線を加える
        add_fan( vertices[vi] );

        if ( ti !== triangles.length ) {    // 重なり頂点によって生じた面積 0 三角板の除去
            return triangles.slice( 0, ti );
        }

        return triangles;
    }

}


/**
 * 多角形の頂点
 */
class Vertex {

    public id: number;                  // 頂点インデックス
    public x: number;                   // x 座標
    public y: number;                   // y 座標
    public polygon: Polygon | null;     // 所属する多角形
    public next: Vertex;                // 反時計回りで先方の頂点
    public prev: Vertex;                // 反時計回りで後方の頂点
    public nrmx: number;                // 法線(重なり発見時のみ計算)
    public nrmy: number;                // 法線(重なり発見時のみ計算)


    /**
     * @param id  頂点 ID
     * @param x   x 座標
     * @param y   y 座標
     */
    constructor( id: number, x: number, y: number )
    {
        this.id      = id;
        this.x       = x;
        this.y       = y;
        this.polygon = null;
        this.next    = this;
        this.prev    = this;
        this.nrmx    = 0;
        this.nrmy    = 0;
    }


    /**
     * 複製
     *
     * ただし this.polygon には null が設定され、this.next, this.prev は複製自身を指す。
     *
     * @return this の複製
     */
    clone(): Vertex
    {
        const ret = new Vertex( this.id, this.x, this.y );
        ret.nrmx = this.nrmx;
        ret.nrmy = this.nrmy;
        return ret;
    }


    /**
     * 頂点のポリゴンの外側へ向かう法線を計算
     *
     * 結果を this.nrmx, this.nrmy に設定する。
     */
    calcNormal()
    {
        const v0 = this.prev;
        const v2 = this.next;

        const nrm = calc_vertex_normal( v0.x, v0.y, this.x, this.y, v2.x, v2.y );
        this.nrmx = nrm[0];
        this.nrmy = nrm[1];
    }


    /**
     * 頂点タイプを取得
     *
     * 以下のタイプの何れかを返す。
     *
     * - `"start"`    出発点 (□)
     * - `"end"`      最終点 (■)
     * - `"split"`    分離点 (▲)
     * - `"merge"`    統合点 (▼)
     * - `"regular"`  普通点 (●)
     *
     * @return 頂点タイプ
     */
    getVertexType(): VertexType
    {
        const  prev = this.prev;
        const  next = this.next;
        const cprev = Vertex.comparePositionY( prev, this );
        const cnext = Vertex.comparePositionY( next, this );

        if ( ( cprev > 0 && cnext > 0 ) || ( cprev < 0 && cnext < 0 ) ) {
            // 両側の点が上、または両側の点が下にある

            // r: (prev -> this) ベクトルに対して左 (反時計回り) に直角なベクトル
            const rx = prev.y - this.y;
            const ry = this.x - prev.x;

            // v: (this -> next) ベクトル
            const vx = next.x - this.x;
            const vy = next.y - this.y;

            // dot( r, v ): 負数なら内角が 180 度より大きい
            const dot = rx*vx + ry*vy;

            if ( cprev > 0 && cnext > 0 ) {
                // 両側の点が上にある
                return ( dot < 0 ) ? "merge" : "end";
            }
            else {
                // 両側の点が下にある
                return ( dot < 0 ) ? "split" : "start";
            }
        }
        else {
            // 片方の点が上で片方の点が下
            return "regular";
        }
    }


    /**
     * 前方エッジ
     *
     * @return 前方エッジの始点
     */
    getFrontEdge(): Vertex
    {
        return this;
    }


    /**
     * 後方エッジ
     *
     * @return 後方エッジの始点
     */
    getBackEdge(): Vertex
    {
        return this.prev;
    }


    /**
     * 頂点の局所右は多角形の内側か？
     *
     * 頂点の局所的な右側は多角形の内側かどうかを返す。
     *
     * this は regular タイプの頂点でなければならない。
     *
     * @return 内側のとき true, そうでなければ false
     */
    isRightInner(): boolean
    {
        // 次の点のほうが下のとき、vertex の右が内側
        return Vertex.comparePositionY( this.next, this ) < 0;
    }


    /**
     * 点の高さを比較
     *
     * v1 の点が v2 の点より低いとき -1, v1 の点が v2 の点より高いとき +1, 同じとき 0 を返す。
     *
     * y 座標が同じときは x 座標が小さい方を高いとみなす。位置も同じときは法線 (nrmy, nrmx) で同じように比べる。
     *
     * @param v1  頂点 1
     * @param v2  頂点 2
     *
     * @return 比較結果
     */
    static
    comparePositionY( v1: Vertex, v2: Vertex ): number
    {
        if ( v1.y < v2.y ) return -1;
        if ( v1.y > v2.y ) return 1;

        if ( v1.x > v2.x ) return -1;
        if ( v1.x < v2.x ) return 1;

        if ( v1.nrmy < v2.nrmy ) return -1;
        if ( v1.nrmy > v2.nrmy ) return 1;

        if ( v1.nrmx > v2.nrmx ) return -1;
        if ( v1.nrmx < v2.nrmx ) return 1;

        return 0;
    }


    /**
     * 3 頂点のうち同じ位置にある 2 頂点があるか？
     *
     * @param v1  頂点 1
     * @param v2  頂点 2
     * @param v3  頂点 3
     *
     * @return 同じ位置にある 2 頂点があるとき true, そうでなければ false
     */
    static
    hasSamePosition( v1: Vertex, v2: Vertex, v3: Vertex ): boolean
    {
        return ( v1.x === v2.x && v1.y === v2.y )
            || ( v2.x === v3.x && v2.y === v3.y )
            || ( v3.x === v1.x && v3.y === v1.y );
    }


    /**
     * 三角形の面積の計算
     *
     * @param v1  頂点 1
     * @param v2  頂点 2
     * @param v3  頂点 3
     *
     * 面積の 2 倍を符号付きで返す。
     *
     * @return 反時計回りのとき正の値, 時計回りのとき負の値, 3 点が一直線上にあるとき 0
     */
    static
    calcArea( v1: Vertex, v2: Vertex, v3: Vertex ): number
    {
        // a = v2 - v1
        const ax = v2.x - v1.x;
        const ay = v2.y - v1.y;

        // b = v3 - v1
        const bx = v3.x - v1.x;
        const by = v3.y - v1.y;

        // det( |a b| )
        return ax * by - ay * bx;
    }

}


type VertexType = "start" | "end" | "split" | "merge" | "regular";


/**
 * 多角形
 */
class Polygon {

    private _first: Vertex;


    private constructor( first: Vertex )
    {
        this._first = first;
        this._updateVertices();
    }


    /**
     * 多角形を生成
     *
     * coords は多角形の頂点の xy 座標の配列である。
     *
     * 座標系は x 軸が右方向、y 軸が上方向を想定している。
     *
     * indices での頂点の順序は反時計回りである。
     *
     * @param coords   座標配列
     * @param indices  多角形の頂点インデックス配列 (indices.length >= 3)
     *
     * @return Polygon インスタンス
     */
    static
    create( coords: Float64Array, indices: ArrayLike<number> ): Polygon
    {
        let id     = indices[0];
        let base   = 2*id;
        let vertex = new Vertex( id, coords[base], coords[base + 1] );

        const first = vertex;

        for ( let i = 1; i < indices.length; ++i ) {
            const before = vertex;

            id     = indices[i];
            base   = 2*id;
            vertex = new Vertex( id, coords[base], coords[base + 1] );

            before.next = vertex;
            vertex.prev = before;
        }

        // ここで vertex は最後の頂点
        first.prev = vertex;
        vertex.next = first;

        return new Polygon( first );
    }


    /**
     * 多角形を生成
     *
     * @param first  最初の頂点
     *
     * @return Polygon インスタンス
     */
    static
    createByVertex( first: Vertex ): Polygon
    {
        return new Polygon( first );
    }


    /**
     * 頂点数を取得
     *
     * @return 頂点数
     */
    numVertices(): number
    {
        let count = 0;

        let vertex = this._first;
        ++count;

        const end = this._first;
        for ( vertex = vertex.next; vertex !== end; vertex = vertex.next ) {
            ++count;
        }

        return count;
    }


    /**
     * すべての頂点の配列を取得
     *
     * @return すべての頂点の配列
     */
    getVertices(): Vertex[]
    {
        const array: Vertex[] = [];

        let vertex = this._first;
        array.push( vertex );

        const end = this._first;
        for ( vertex = vertex.next; vertex !== end; vertex = vertex.next ) {
            array.push( vertex );
        }

        return array;
    }


    /**
     * 頂点を更新
     */
    private _updateVertices()
    {
        let vertex = this._first;
        vertex.polygon = this;

        const end = this._first;
        for ( vertex = vertex.next; vertex !== end; vertex = vertex.next ) {
            vertex.polygon = this;
        }
    }

}


/**
 * 単調多角形に分割するためのエッジ管理
 *
 * 追加されるエッジの局所右は常に多角形の内側になる。
 */
class EdgeManager {

    // key: エッジ, value: そのエッジのヘルパー頂点
    private _edges: Map<Vertex, Vertex>;


    constructor()
    {
        this._edges = new Map<Vertex, Vertex>();
    }


    /**
     * エッジを追加
     *
     * @param edge    追加するエッジ
     * @param helper  初期ヘルパー頂点
     */
    addEdge( edge: Vertex, helper: Vertex )
    {
        this._edges.set( edge, helper );
    }


    /**
     * エッジを削除
     *
     * @param edge  削除するエッジ
     */
    removeEdge( edge: Vertex )
    {
        this._edges.delete( edge );
    }


    /**
     * エッジにヘルパーを設定
     *
     * @param edge    対象エッジ
     * @param helper  ヘルパー頂点
     */
    setHelper( edge: Vertex, helper: Vertex )
    {
        if ( this._edges.has( edge ) ) {
            this._edges.set( edge, helper );
        }
    }


    /**
     * エッジのヘルパーを取得
     *
     * @param edge  対象エッジ
     *
     * @return ヘルパー頂点
     */
    getHelper( edge: Vertex ): Vertex | null
    {
        return this._edges.get( edge ) ?? null;
    }


    /**
     * 頂点の左側で最も近いエッジを検索
     *
     * vertex を左に (多角形の内側を) 移動しながら最初に突き当たるエッジを取得する。
     * そのようなエッジが常に存在することが前提になっている。
     *
     * vertex の局所左は常に多角形の内側になる。
     *
     * @param vertex  対象頂点
     *
     * @return エッジ
     */
    findNearestLeftEdge( vertex: Vertex ): Vertex
    {
        // このメソッドが呼び出された時点での前提状態:
        //   - どちらかの端点が vertex のエッジは存在しない
        //   - 両端の y 座標が同じエッジは存在しない
        //   - すべてのエッジは vertex を通る水平線と交差する

        // TODO:
        //   このメソッドは多角形の頂点数 n に対して計算量は最悪 O(n), 平均は不明
        //   最悪の場合、ポリゴン分割全体の計算量が O(n^2) になってしまう
        //   そのため、このメソッド単体で最悪 O(log n) または平均 O(log n) 以下にしたい

        let nearest_edge: Vertex | undefined;
        let min_distance = Number.MAX_VALUE;

        const vx = vertex.x;
        const vy = vertex.y;

        for ( const [edge,] of this._edges ) {
            // エッジ始点 p
            const px = edge.x;
            const py = edge.y;

            // エッジ終点 q
            const qx = edge.next.x;
            const qy = edge.next.y;

            // エッジの x 座標勾配
            const gx = ( qx - px ) / ( qy - py );

            // 水平線とエッジの交点の x 座標
            const rx = px + ( vy - py ) * gx;

            // vertex と交点 r との符号付き距離 (正のとき r は vertex の左側)
            let distance = vx - rx;

            // 水平エッジ対応
            if ( py === qy ) {  // gx: Infinity, rx: NaN, distance:NaN
                // 水平エッジが
                // 1. vertex より上にある : 水平エッジ右頂点イベント時に既にエッジは消去済み
                // 2. vertex と同じ高さ :
                // 3. vertex より下にある : 水平エッジの登録はまだされていない
                // 2. の場合のみ考えればよい。
                // 2-1. 水平エッジの左より vertex が左 : v - l - r => 3. と同じ状態
                // 2-2. 水平エッジの間に有る場合: l - v - r
                // 2-3. 水平エッジの右より vertex が右 : l - r - v => 1. と同じ状態
                // 2-2. 場合のみ考えればよい。
                // 水平線(走査線)とエッジとの距離は px <= vx <= qx なので正の値となる vx - px を距離とします。
                distance = vx - px;
            }

            if ( distance >= 0 ) {  // 頂点が重なる場合を考慮して 0 以上とする。
                if ( distance < min_distance ) {
                    // 近いエッジを更新
                    min_distance = distance;
                    nearest_edge = edge;
                }
                else if ( distance === min_distance && nearest_edge !== undefined ) {
                    // 統合点の左側に同じ y 座標の共有頂点が有る場合
                    // そのエッジが近ければ nearest として採用する。
                    const nearest_x = nearest_edge.next.x - nearest_edge.x;
                    const nearest_y = nearest_edge.next.y - nearest_edge.y;
                    const edge_x = edge.next.x - edge.x;
                    const edge_y = edge.next.y - edge.y;
                    const nearest_len = Math.sqrt( nearest_x * nearest_x + nearest_y * nearest_y );
                    const edge_len = Math.sqrt( edge_x * edge_x + edge_y * edge_y );
                    if ( nearest_len > 0 && edge_len > 0 ) {
                        const nearest_cos = nearest_x / nearest_len;
                        const edge_cos = edge_x / edge_len;
                        if ( nearest_cos < edge_cos ) {
                            nearest_edge = edge;
                        }
                    }
                }
            }
        }

        if ( nearest_edge === undefined ) {
            // 想定に反して左のエッジが見つからなかった
            throw new Error( "Probably a degenerate polygon" );
        }

        return nearest_edge;
    }

}


/**
 * 対角線
 */
class Diagonal {

    public v1: Vertex;
    public v2: Vertex;


    /**
     * @param v1  対角線の端点1
     * @param v2  対角線の端点2
     */
    constructor( v1: Vertex, v2: Vertex )
    {
        this.v1 = v1;
        this.v2 = v2;
    }

}


/**
 * 対角線管理
 */
class DiagonalManager {

    private _polygons: Set<Polygon>;
    private _diagonals: Diagonal[];
    private _dmap: DiagonalMap;

    /**
     * @param polygons  多角形集合
     */
    constructor( polygons: Set<Polygon> )
    {
        this._polygons  = polygons;
        this._diagonals = [];
        this._dmap      = new DiagonalMap();
    }


    /**
     * 対角線を追加
     *
     * @param v1  対角線の端点1
     * @param v2  対角線の端点2
     */
    addDiagonal( v1: Vertex, v2: Vertex )
    {
        const diagonal = new Diagonal( v1, v2 );

        this._diagonals.push( diagonal );
        this._dmap.addDiagonal( diagonal );
    }


    /**
     * すべての多角形を対角線で分割
     */
    splitPolygons()
    {
        // 対角線の順序をランダムにして、分割方向が偏らないようにする
        // これにより頂点数 n に対して計算量 O(n log n) が期待できる
        this._shuffleArray( this._diagonals );

        // 個々の対角線で多角形を分割
        while ( this._diagonals.length > 0 ) {
            const diagonal = this._diagonals.pop();
            if ( !diagonal ) {
                throw new Error( "Unexpected diagonal stack error" );
            }
            this._dmap.removeDiagonal( diagonal );

            const v1 = diagonal.v1;
            const v2 = diagonal.v2;
            const [v1a, v2a] = this._splitPolygonHalf( v1, v2 );
            const [v2b, v1b] = this._splitPolygonHalf( v2, v1 );

            const p1 = v1.polygon;
            const p2 = v2.polygon;

            if ( p1 && p2 ) {
                if ( p1 === p2 ) {
                    // diagonal は多角形 p1 内の対角線
                    this._polygons.delete( p1 );
                    this._polygons.add( Polygon.createByVertex( v1a ) );
                    this._polygons.add( Polygon.createByVertex( v1b ) );
                }
                else {
                    // diagonal は多角形 p1, p2 間の対角線
                    this._polygons.delete( p1 );
                    this._polygons.delete( p2 );
                    this._polygons.add( Polygon.createByVertex( v1a ) );
                }
            }

            // 対角線の端点を新しく生成された端点に置き換える
            this._replaceVertexInDiagonals( v1, v1a, v1b );
            this._replaceVertexInDiagonals( v2, v2a, v2b );
        }
    }


    /**
     * 多角形分割の半分の処理
     *
     * @param sv  開始点
     * @param ev  終了点
     *
     * @return [新 sv, 新 ev]
     */
    private _splitPolygonHalf( sv: Vertex, ev: Vertex ): [Vertex, Vertex]
    {
        const sc = sv.clone();
        const ec = ev.clone();

        sc.prev = sv.prev;
        sc.next = ec;
        sv.prev.next = sc;

        ec.prev = sc;
        ec.next = ev.next;
        ev.next.prev = ec;

        return [sc, ec];
    }


    /**
     * 対角線の端点の置き換え
     *
     * 端点の1つが vo の対角線のその端点を va または vb に置き換える。
     *
     * 候補端点 va, vb のうち、置き換えると対角線が多角形の内側になる方を選ぶ。
     *
     * 一方が内側で、一方が外側になるはず。
     *
     * @param vo  元の端点
     * @param va  候補端点 a
     * @param vb  候補端点 b
     */
    private _replaceVertexInDiagonals( vo: Vertex, va: Vertex, vb: Vertex )
    {
        // 一旦 this._dmap から対角線を抜き取って、端点を書き換えてから戻す
        for ( const diagonal of this._dmap.removeDiagonals( vo ) ) {
            // vo の反対側の端点
            const vo_oppo = ( diagonal.v1 === vo ) ? diagonal.v2 : diagonal.v1;
            // 対角線の端点の書き換え
            diagonal.v1 = this._testDiagonal( va, vo_oppo ) ? va : vb;
            diagonal.v2 = vo_oppo;
            // 対角線を戻す
            this._dmap.addDiagonal( diagonal );
        }
    }


    /**
     * 対角線テスト
     *
     * 端点が v1, v2 の線分は多角形の (v1 の) 内側に入るか？
     *
     * @param v1  端点1
     * @param v2  端点2
     *
     * @return 内側に入るとき true, それ以外のとき false
     */
    private _testDiagonal( v1: Vertex, v2: Vertex ): boolean
    {
        // a: v1 から順方向のベクトル
        let ax = v1.next.x - v1.x;
        let ay = v1.next.y - v1.y;
        if ( ax === 0 && ay === 0 ) {
            ax = v1.next.nrmx;
            ay = v1.next.nrmy;
        }

        // b: v1 から逆方向のベクトル
        let bx = v1.prev.x - v1.x;
        let by = v1.prev.y - v1.y;
        if ( bx === 0 && by === 0 ) {
            bx = v1.prev.nrmx;
            by = v1.prev.nrmy;
        }

        // c: v1 から v2 のベクトル
        let cx = v2.x - v1.x;
        let cy = v2.y - v1.y;
        if ( cx === 0 && cy === 0 ) {
            cx = v2.nrmx;
            cy = v2.nrmy;
        }

        // v1.next と v2 が重なる場合と v1.prev と v2 が重なる場合は
        // v1 - v1.next - v2 の面積、 v1 - v2 - v1.prev の面積が 0 になる
        // この場合は対角線は常に多角形内部に引かれることを前提にして
        // 常に内角側の対角線とする。
        if ( ( v1.next.x === v2.x && v1.next.y === v2.y ) ||
            ( v1.prev.x === v2.x && v1.prev.y === v2.y ) ) {
            return true;
        }

        // cross(a) . c > 0
        const aflag = ( ax*cy - cx*ay > 0 );

        // cross(b) . c < 0
        const bflag = ( bx*cy - cx*by < 0 );

        // |ax bx|
        // |ay by|
        const det = ax*by - bx*ay;

        return ( det >= 0 ) ? ( aflag && bflag ) : ( aflag || bflag );
    }


    /**
     * 配列の並びをランダム化
     *
     * @param array  処理対象の配列
     */
    private _shuffleArray( array: Diagonal[] )
    {
        // Fisher-Yates のシャッフル
        // TODO: 用途上、再現性のある乱数を使ってもよいし、そのほうが何かあった時に原因をつかみやすい

        for ( let i = array.length - 1; i > 0; --i ) {
            const j = Math.floor( Math.random() * ( i + 1 ) );  // 0 <= j <= i

            // array[i] と array[j] を交換
            const temp = array[i];
            array[i] = array[j];
            array[j] = temp;
        }
    }

}


/**
 * 辞書: 対角線頂点 → 対角線リスト
 *
 * 対角線の頂点から、その頂点を端点とする対角線の配列を取得する。
 *
 * 1 つの頂点に対して対角線は最大 3 本なので、追加、削除、検索の計算量は多角形の頂点数 n に対して O(1) である。
 */
class DiagonalMap {

    private _map: Map<Vertex, Diagonal[]>;


    constructor()
    {
        // 辞書を生成
        // key:   Vertex
        // value: Diagonal[]
        this._map = new Map<Vertex, Diagonal[]>();
    }


    /**
     * 対角線を登録
     *
     * @param diagonal  追加する対角線
     */
    addDiagonal( diagonal: Diagonal )
    {
        this._addDiagonalByVertex( diagonal.v1, diagonal );
        this._addDiagonalByVertex( diagonal.v2, diagonal );
    }


    /**
     * 対角線の登録を解除
     *
     * @param diagonal  削除する対角線
     */
    removeDiagonal( diagonal: Diagonal )
    {
        this._removeDiagonalByVertex( diagonal.v1, diagonal );
        this._removeDiagonalByVertex( diagonal.v2, diagonal );
    }


    /**
     * vertex を端点とする、すべての対角線の登録を解除
     *
     * @param vertex  対角線の端点
     *
     * @return 登録を解除された対角線の配列
     */
    removeDiagonals( vertex: Vertex ): Diagonal[]
    {
        const diagonals = this._map.get( vertex );

        if ( diagonals !== undefined ) {
            // 辞書から対角線を削除
            const cloned = diagonals.slice();
            for ( const diag of cloned ) {
                this.removeDiagonal( diag );
            }
            return cloned;
        }
        else {
            // 存在しなかった
            return [];
        }
    }


    /**
     * 対角線を登録
     *
     * @param vertex    どちらかの端点
     * @param diagonal  追加する対角線
     */
    private _addDiagonalByVertex( vertex: Vertex, diagonal: Diagonal )
    {
        const array = this._map.get( vertex );

        if ( array === undefined ) {
            // vertex に対する最初の対角線
            this._map.set( vertex, [diagonal] );
        }
        else {
            // vertex に対する2つ目以降の対角線

            if ( array.indexOf( diagonal ) !== -1 ) {
                // 対角線は二重登録されないはずが...
                throw new Error( "Unexpected double edge error" );
            }
            if ( array.length < 1 || array.length > 2 ) {
                // 同一頂点の対角線は最大3本のはずが...
                throw new Error( "Unexpected diagonal length error" );
            }

            array.push( diagonal );
        }
    }


    /**
     * 対角線を削除
     *
     * @param vertex    どちらかの端点
     * @param diagonal  削除する対角線
     */
    private _removeDiagonalByVertex( vertex: Vertex, diagonal: Diagonal )
    {
        const array = this._map.get( vertex );
        if ( array === undefined ) {
            // 存在するはずが...
            throw new Error( "Unexpected diagonal map error" );
        }

        const index = array.indexOf( diagonal );
        if ( index === -1 ) {
            // 存在するはずが...
            throw new Error( "Unexpected diagonal index error" );
        }

        // 配列から diagonal を削除
        array.splice( index, 1 );

        // 配列が空になったら配列を削除
        if ( array.length === 0 ) {
            this._map.delete( vertex );
        }
    }

}


/**
 * スタック
 */
class Stack {

    private _array: Array<Vertex>;

    constructor()
    {
        this._array = new Array<Vertex>();
    }

    get size() { return this._array.length; }

    push( item: Vertex )
    {
        this._array.push( item );
    }

    pop(): Vertex
    {
        const item = this._array.pop();
        cfa_assert( item !== undefined );
        return item;
    }

    get top(): Vertex
    {
        const a = this._array;
        cfa_assert( a.length > 0 );
        return a[a.length - 1];
    }

}


/**
 * 頂点の法線を計算
 *
 * ポリゴンの外側へ向かう法線を計算する。
 *
 * ```
 *          p0
 *          |
 * outside  |  inside
 *          v
 *          p1---->p2
 *         /
 *        nrm
 * ```
 *
 * @param p0x  頂点1 の前の頂点 x 座標
 * @param p0y  頂点1 の前の頂点 y 座標
 * @param p1x  頂点1 x 座標
 * @param p1y  頂点1 y 座標
 * @param p2x  頂点1 の次の頂点 x 座標
 * @param p2y  頂点1 の次の頂点 y 座標
 *
 * @return [nrmx, nrmy] 頂点 1 の法線
 */
function calc_vertex_normal(
    p0x: number, p0y: number, p1x: number, p1y: number, p2x: number, p2y: number ): [number, number]
{
    const calc_len = ( v: number[] ): number => {
        return Math.sqrt( v[0] * v[0] + v[1] * v[1] );
    };

    const calc_right = ( v: number[] ): [number, number] => {
        return [v[1], -v[0]];
    };

    const calc_rotation = ( v0: number[], v1: number[] ): [number, number] => {
        // v0, v1 は正規化済み, v0 を v1 へ 回転させる cosθ と sinθ を計算
        return [v0[0] * v1[0] + v0[1] * v1[1], v0[0] * v1[1] - v1[0] * v0[1]];
    };

    const calc_half_rotation = ( rot: number[] ): [number, number] => {
        // [cosθ, sinθ] => [cos(θ/2), sin(θ/2)]
        const cos2 = 0.5 * ( rot[0] + 1 );
        const cos = Math.sqrt( cos2 );
        let sin = Math.sqrt( 1 - cos2 );
        if ( rot[1] < 0 ) {
            sin = -sin;
        }
        return [cos, sin];
    };

    const rot_v = ( rot: number[], v: number[] ): [number, number] => {
        // rot : [cosθ, sinθ] による v の回転
        return [rot[0] * v[0] - rot[1] * v[1], rot[1] * v[0] + rot[0] * v[1]];
    };

    const p01 = [p1x - p0x, p1y - p0y];
    const p12 = [p2x - p1x, p2y - p1y];
    const p01_len = calc_len( p01 );
    const p12_len = calc_len( p12 );
    p01[0] /= p01_len;
    p01[1] /= p01_len;
    p12[0] /= p12_len;
    p12[1] /= p12_len;
    if ( !isFinite( p01[0] ) || !isFinite( p01[1] ) ) {
        return calc_right( p12 );
    }
    if ( !isFinite( p12[0] ) || !isFinite( p12[1] ) ) {
        return calc_right( p01 );
    }

    const rot = calc_rotation( p01, p12 );      // p01 -> p12 の回転
    const half_rot = calc_half_rotation( rot ); // p01 -> p12 の半分の量の回転
    const p01_right = calc_right( p01 );        // p01 エッジの法線ベクトル
    return rot_v( half_rot, p01_right );        // p1 の法線ベクトル
}


export default Triangulator;
