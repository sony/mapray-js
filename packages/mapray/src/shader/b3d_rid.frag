// pick 専用 ES 3.0。rid.frag (ES 1.0) は流用不可。#version と encode は B3dMaterial が前置。

uniform vec4 u_rid;

flat in float v_feature_index;

layout(location = 0) out vec4 frag_rid;
layout(location = 1) out vec4 frag_index;

void
main()
{
    frag_rid = u_rid;

    // パレットインデックス。解決側は復元した i で palette[2i]/[2i+1] を引く。
    frag_index = mapray_encodeFeatureId( v_feature_index );
}
