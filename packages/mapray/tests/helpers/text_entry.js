// TextEntity の entry の値を、テストで使う名前 (color など) で読むための対応表

/** 名前 → TextEntity.TextEntry のメソッド名 */
export const TEXT_ENTRY_GETTERS = {
    text:              "getText",
    position:          "getPosition",
    size:              "getSize",
    color:             "getColor",
    font:              "getFont",
    stroke_color:      "getStrokeColor",
    stroke_width:      "getStrokeWidth",
    enable_stroke:     "getEnableStroke",
    bg_color:          "getBgColor",
    enable_background: "getEnableBackground",
    pixel_offset:      "getPixelOffset",
};
