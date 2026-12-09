/**
 * Scene ファイル v2 のデータセットの公開 API
 * @module
 */
import type DataSet from "./DataSet";

/**
 * Scene の `data` と `Scene.addDataset` のデータセット。
 * `Scene.getDataset` で取得し、パケットの反映と表示を操作する。
 * removeDataset で外したあとの操作は、例外を投げる。
 */
class SceneDataset {
    private _removed = false;

    /** @internal */
    constructor(private readonly _dataset: DataSet) {}

    /** データセットの id。 */
    get id(): string { return this._dataset.id; }

    /** データセットを表示しているか。省略時の初期値は true。 */
    get visibility(): boolean { return this._dataset.visibility; }

    /**
     * 表示を切り替える。エンティティ自身の visibility は変えない。
     * 非表示のあいだもパケットと存在期間の判定は反映される。
     * @param visible 表示するなら true、隠すなら false。
     * @throws Error  データセットを外したあとに呼んだとき
     */
    setVisibility(visible: boolean): void {
        this._assertNotRemoved("setVisibility()");
        this._dataset.setVisibility(visible);
    }

    /**
     * このデータセットだけにパケットを反映する。
     * 呼び出した順に反映し、反映が終わると Promise が解決する。
     * パケットの不正な部分は警告して無視する。通信の開始はアプリが担当する。
     * @param packet models、entities、mode、interpolation、samples を持つパケット（{@link SceneDataset.Packet}）。
     * @throws Error  データセットを外したあとに呼んだとき（Promise を返す前に投げる）
     */
    applyData(packet: SceneDataset.Packet): Promise<void> {
        this._assertNotRemoved("applyData()");
        return this._dataset.apply(packet);
    }

    /** @internal */
    markRemoved(): void { this._removed = true; }

    private _assertNotRemoved(what: string): void {
        if (this._removed) throw new Error("dataset '" + this.id + "' has been removed; " + what + " cannot be used");
    }
}

namespace SceneDataset {
    /** Scene.addDataset の宣言。相対 URL は Scene ファイルが基点。 */
    export interface Source {
        /** データファイルの URL。packets と併記すると無視される。 */
        url?: string;
        /** 初期パケットの配列。アプリのパケットより先に反映する。 */
        packets?: Packet[];
        /** 表示の初期値。省略時 true。 */
        visibility?: boolean;
        [key: string]: unknown;
    }

    /**
     * {@link SceneDataset.applyData} と、データセットの宣言の packets に書くパケット。
     *
     * models、entities、mode による削除、interpolation、samples の順に反映される。
     * 知らないキーと不正な値は、警告して無視される。
     */
    export interface Packet {
        /** "snapshot" なら、entities に無いエンティティとそのサンプルを、データセットから消す。 */
        mode?: "snapshot";
        /** 登録する glTF モデル。キーはモデルの名前で、データセットに登録済みの名前は読み込み直さない。 */
        models?: { $comment?: string; [name: string]: PacketModel | string | undefined };
        /**
         * エンティティの定義。定義が変わったエンティティだけを作り直す。
         * `{ id, delete: true }` でエンティティとそのサンプルを消す。同じ id が複数あれば、後のものを使う。
         */
        entities?: Record<string, unknown>[];
        /** ターゲット（`"<エンティティ id>#/<パラメータ名>"`）ごとの補間。"linear" か "step"。 */
        interpolation?: Record<string, string>;
        /** 時系列のサンプル。同じターゲットのサンプルは、日時の順に並べて補間される。 */
        samples?: PacketSample[];
        /** コメント。読み込み時に無視される。 */
        $comment?: string;
        [key: string]: unknown;
    }

    /** パケットの models の要素 */
    export interface PacketModel {
        /** JSON 形式の glTF（.gltf）の URL。 */
        url: string;
        /** 読み込んだときに掛ける補正の変換（translate、orientation、scale）。 */
        offset_transform?: Record<string, unknown>;
        /** コメント。読み込み時に無視される。 */
        $comment?: string;
    }

    /** パケットの samples の要素 */
    export interface PacketSample {
        /** `"<エンティティ id>#/<パラメータ名>"`。エンティティ id は、データセットの中の id。 */
        target: string;
        /** RFC 3339 の日時（例: "2026-10-01T09:00:00Z"）。 */
        time: string;
        /** 値。数値、文字列、または 2〜4 個の数値の配列。 */
        value: number | string | number[];
        /** コメント。読み込み時に無視される。 */
        $comment?: string;
    }
}

export default SceneDataset;
