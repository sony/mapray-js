import GeoMath, { GeoPoint } from "../dist/es/GeoMath";
import { moonDirection, sunDirection } from "../dist/es/scenev2/astronomy";

function subPoint(direction) {
    const point = new GeoPoint().setFromGocs(GeoMath.scale3(6378137, direction, GeoMath.createVector3()));
    return [point.longitude, point.latitude];
}

function expectWithin(actual, expected, tolerance) {
    expect(Math.abs(actual - expected)).toBeLessThan(tolerance);
}

test("the sun is overhead near the Tropic of Cancer at the June solstice", () => {
    // 太陽直下点は 2026-06-21 03:00 UTC の低精度太陽式の値を 0.05° / 0.3° に丸めたもの。
    const [longitude, latitude] = subPoint(sunDirection(new Date("2026-06-21T03:00:00Z")));
    expectWithin(latitude, 23.43, 0.05);
    expectWithin(longitude, 135.4, 0.3);
});

test("the sun is overhead near the equator at the March equinox", () => {
    // 14:46 UTC と経度 15°/時、均時差約 -7.4 分から求めた経度 -39.7°。
    const [longitude, latitude] = subPoint(sunDirection(new Date("2026-03-20T14:46:00Z")));
    expectWithin(latitude, 0, 0.05);
    expectWithin(longitude, -39.7, 0.3);
});

test("the moon direction matches the Meeus example within the documented accuracy", () => {
    // Meeus, Astronomical Algorithms, Example 47.a: 1992-04-12 00:00 TD, declination +13.77°.
    const direction = moonDirection(new Date("1992-04-12T00:00:00Z"));
    // 同例の赤経 134.6885° と 00:00 UTC の Greenwich 恒星時 200.4422° から経度 -65.7537°。
    expectWithin(Math.atan2(direction[1], direction[0]) / GeoMath.DEGREE, -65.76, 0.3);
    expectWithin(Math.asin(direction[2]) / GeoMath.DEGREE, 13.768, 0.5);
    expectWithin(GeoMath.length3(direction), 1, 1e-9);
});
