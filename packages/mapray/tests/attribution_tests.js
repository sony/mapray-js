import AttributionController from "../dist/es/AttributionController";
import ContainerController from "../dist/es/ContainerController";
import ImageLayer from "../dist/es/ImageLayer";
import DemLayer from "../dist/es/DemLayer";
import PointCloud from "../dist/es/PointCloud";
import B3dScene from "../dist/es/B3dScene";
import Tiles3DScene from "../dist/es/3dtiles/Tiles3DScene";
import { Attribution, Attributions } from "../dist/es/Attribution";
import { flushMicrotasks } from "./helpers/async";


function newController( options ) {
    return new AttributionController( options ?? {} );
}


test( "AttributionController.getAttributions returns empty by default", () => {
    const ctrl = newController();
    expect( ctrl.getAttributions() ).toEqual( [] );
} );


test( "AttributionController.addAttribution stores a single string", () => {
    const ctrl = newController();
    ctrl.addAttribution( "©Test" );
    expect( ctrl.getAttributions() ).toEqual( [ "©Test" ] );
} );


test( "AttributionController.addAttribution stores an array of strings in order", () => {
    const ctrl = newController();
    ctrl.addAttribution( [ "©A", "©B", "©C" ] );
    expect( ctrl.getAttributions() ).toEqual( [ "©A", "©B", "©C" ] );
} );


test( "AttributionController.addAttribution dedupes identical strings", () => {
    const ctrl = newController();
    ctrl.addAttribution( "©X" );
    ctrl.addAttribution( "©X" );
    expect( ctrl.getAttributions() ).toEqual( [ "©X" ] );
} );


test( "AttributionController.addAttribution does not dedupe against the default Mapray attribution", () => {
    const ctrl = newController( { is_default: true } );
    // The default Mapray attribution is kept separate from user attributions and must not appear in getAttributions().
    expect( ctrl.getAttributions() ).toEqual( [] );
    ctrl.addAttribution( "©User" );
    expect( ctrl.getAttributions() ).toEqual( [ "©User" ] );
} );


test( "AttributionController.removeAttribution removes a known attribution", () => {
    const ctrl = newController();
    ctrl.addAttribution( [ "©A", "©B", "©C" ] );
    ctrl.removeAttribution( "©B" );
    expect( ctrl.getAttributions() ).toEqual( [ "©A", "©C" ] );
} );


test( "AttributionController.removeAttribution is a no-op for an unknown attribution", () => {
    const ctrl = newController();
    ctrl.addAttribution( [ "©A", "©B" ] );
    ctrl.removeAttribution( "©Z" );
    expect( ctrl.getAttributions() ).toEqual( [ "©A", "©B" ] );
} );


test( "AttributionController.clearAttribution drops user attributions but keeps the default attribution", () => {
    const ctrl = newController( { is_default: true } );
    ctrl.addAttribution( [ "©A", "©B" ] );
    expect( ctrl.getAttributions() ).toEqual( [ "©A", "©B" ] );
    ctrl.clearAttribution();
    expect( ctrl.getAttributions() ).toEqual( [] );
    // The default Mapray attribution must still live in the sub-container after clearAttribution().
    const sub = ctrl._sub_container;
    expect( sub.children.length ).toBeGreaterThanOrEqual( 1 );
} );


test( "AttributionController constructor accepts initial attributions via options", () => {
    const ctrl = newController( { attributions: [ "©A", "©B" ] } );
    expect( ctrl.getAttributions() ).toEqual( [ "©A", "©B" ] );
} );


// アプリが足した出典の文字 (データの出典の入れ物は除く)
function displayedTexts( ctrl ) {
    return Array.from( ctrl._sub_container.children )
        .filter( e => e !== ctrl._data_container )
        .map( e => e.textContent );
}


// addAttribution は回数を数えない。何度足しても 1 回の removeAttribution で消える
test( "AttributionController.removeAttribution removes a string added twice by the application", () => {
    const ctrl = newController();
    ctrl.addAttribution( "©X" );
    ctrl.addAttribution( "©X" );
    ctrl.removeAttribution( "©X" );
    expect( ctrl.getAttributions() ).toEqual( [] );
    expect( displayedTexts( ctrl ) ).toEqual( [] );
} );


const Position = ContainerController.ContainerPosition;


function attributionsOf( ...jsons ) {
    return Attributions.createFromJson( jsons );
}


/**
 * 出典欄が読む Viewer の模擬。各データの getDisplayedAttributions() は返り値を書き換えて切り替える
 */
function createViewer( { layers = [], dem_layers = [], point_clouds = [], scenes = [] } = {} ) {
    const container_element = document.createElement( "div" );
    for ( const position of Object.values( Position ) ) {
        const corner = document.createElement( "div" );
        corner.classList.add( "control-" + position );
        container_element.appendChild( corner );
    }
    return {
        container_element,
        layers:                 { num_layers: layers.length, getLayer: i => layers[i] },
        dem_layers:             { num_layers: dem_layers.length, getLayer: i => dem_layers[i] },
        point_cloud_collection: { length: point_clouds.length, get: i => point_clouds[i] },
        b3d_collection: {
            getIterator() {
                let i = 0;
                return { get value() { return scenes[i] ?? null; }, next() { ++i; } };
            }
        },
    };
}


function source( attributions ) {
    return { attributions, getDisplayedAttributions() { return this.attributions; } };
}


function imageLayer( attributions ) {
    const layer = Object.create( ImageLayer.prototype );
    layer.attributions = attributions;
    layer.getDisplayedAttributions = function() { return this.attributions; };
    return layer;
}


function initController( viewer, options ) {
    const ctrl = newController( options );
    ctrl.init( viewer );
    return ctrl;
}


function dataTexts( ctrl ) {
    return Array.from( ctrl._data_container.children ).map( e => e.textContent );
}


function corner( viewer, position ) {
    return viewer.container_element.getElementsByClassName( "control-" + position )[0];
}


test( "AttributionController.updateDataAttributions shows the attributions of displayed data after those the application added", () => {
    const scene = source( attributionsOf( { display: "©Scene" } ) );
    const viewer = createViewer( {
        layers: [ imageLayer( attributionsOf( { display: "©Image" } ) ) ],
        dem_layers: [ source( attributionsOf( { display: "©Dem" } ) ) ],
        point_clouds: [ source( attributionsOf( { display: "©Points" } ) ) ],
        scenes: [ scene ],
    } );
    const ctrl = initController( viewer );
    ctrl.addAttribution( "©App" );
    ctrl.updateDataAttributions();

    expect( dataTexts( ctrl ) ).toEqual( [ "©Image", "©Dem", "©Points", "©Scene" ] );

    // データの出典は、後からアプリが足した出典よりも後ろに並ぶ
    ctrl.addAttribution( "©Later" );
    expect( Array.from( ctrl._sub_container.children ).map( e => e.textContent ) )
        .toEqual( [ "©App", "©Later", "©Image©Dem©Points©Scene" ] );
    expect( ctrl.getAttributions() ).toEqual( [ "©App", "©Later" ] );
} );


test( "AttributionController.updateDataAttributions shows the display text as text with its link", () => {
    const viewer = createViewer( { scenes: [ source( attributionsOf( { display: "<b>©Data</b>", link: "https://example.com/" } ) ) ] } );
    const ctrl = initController( viewer );
    ctrl.updateDataAttributions();

    const [ element ] = ctrl._data_container.children;
    expect( element.textContent ).toBe( "<b>©Data</b>" );
    expect( element.querySelector( "b" ) ).toBeNull();
    expect( element.getAttribute( "href" ) ).toBe( "https://example.com/" );
    expect( element.getAttribute( "target" ) ).toBe( "_blank" );
    expect( element.getAttribute( "rel" ) ).toBe( "noopener" );
} );


test( "AttributionController.updateDataAttributions shows an attribution shared by two data sources once", () => {
    const viewer = createViewer( {
        scenes: [ source( attributionsOf( { display: "©Same" } ) ), source( attributionsOf( { display: "©Same" }, { display: "©Other" } ) ) ],
    } );
    const ctrl = initController( viewer );
    ctrl.updateDataAttributions();
    expect( dataTexts( ctrl ) ).toEqual( [ "©Same", "©Other" ] );
} );


test( "AttributionController.updateDataAttributions removes the attributions of data that is no longer displayed", () => {
    const scene = source( attributionsOf( { display: "©Data", logo: "logo.svg", logo_display: { show_text: true } } ) );
    const viewer = createViewer( { scenes: [ scene ] } );
    const ctrl = initController( viewer );
    ctrl.updateDataAttributions();
    expect( dataTexts( ctrl ) ).toEqual( [ "©Data" ] );

    scene.attributions = undefined;
    ctrl.updateDataAttributions();
    expect( dataTexts( ctrl ) ).toEqual( [] );
    expect( ctrl._logo_container.childElementCount ).toBe( 0 );
    expect( ctrl._logo_container.style.display ).toBe( "none" );
} );


// アプリの出典の操作は「次の更新で必ず書き換える」印を付ける。出典が 0 件の判定の値と取り違えると、古い出典が残る
test.each( [
    [ "addAttribution", ctrl => ctrl.addAttribution( "©New" ) ],
    [ "removeAttribution", ctrl => ctrl.removeAttribution( "©App" ) ],
    [ "clearAttribution", ctrl => ctrl.clearAttribution() ],
] )( "AttributionController removes the data attributions and logos after the data is hidden and the application calls %s", ( _name, operate ) => {
    const scene = source( attributionsOf( { display: "©Data" }, { display: "Logo", logo: "logo.svg", logo_display: {} } ) );
    const viewer = createViewer( { scenes: [ scene ] } );
    const ctrl = initController( viewer );
    ctrl.addAttribution( "©App" );
    ctrl.updateDataAttributions();
    expect( dataTexts( ctrl ) ).toEqual( [ "©Data" ] );

    scene.attributions = undefined;
    operate( ctrl );
    ctrl.updateDataAttributions();

    expect( dataTexts( ctrl ) ).toEqual( [] );
    expect( ctrl._logo_container.querySelectorAll( "img" ) ).toHaveLength( 0 );
} );


test( "AttributionController.updateDataAttributions keeps the elements while the displayed attributions stay the same", () => {
    const viewer = createViewer( { scenes: [ source( attributionsOf( { display: "©Data" } ) ) ] } );
    const ctrl = initController( viewer );
    ctrl.updateDataAttributions();
    const [ element ] = ctrl._data_container.children;

    viewer.b3d_collection = createViewer( { scenes: [ source( attributionsOf( { display: "©Data" } ) ) ] } ).b3d_collection;
    ctrl.updateDataAttributions();
    expect( ctrl._data_container.children[0] ).toBe( element );
} );


test( "AttributionController.clearAttribution keeps the attributions of displayed data", () => {
    const viewer = createViewer( { scenes: [ source( attributionsOf( { display: "©Data" } ) ) ] } );
    const ctrl = initController( viewer );
    ctrl.addAttribution( "©App" );
    ctrl.updateDataAttributions();
    ctrl.clearAttribution();
    expect( displayedTexts( ctrl ) ).toEqual( [] );
    expect( dataTexts( ctrl ) ).toEqual( [ "©Data" ] );
} );


// 出典欄の並びは、既定の出典・アプリが足した出典 (足した順)・データの出典の順
function allTexts( ctrl ) {
    return [
        ...Array.from( ctrl._sub_container.children ).filter( e => e !== ctrl._data_container ).map( e => e.textContent ),
        ...dataTexts( ctrl ),
    ];
}


test( "AttributionController orders the default attribution, the application's attributions and the data attributions", () => {
    const viewer = createViewer( { scenes: [ source( attributionsOf( { display: "©Data" } ) ) ] } );
    const ctrl = initController( viewer, { is_default: true } );
    ctrl.addAttribution( "©A" );
    ctrl.updateDataAttributions();
    ctrl.addAttribution( "©B" );

    expect( allTexts( ctrl ) ).toEqual( [ "©Mapray", "©A", "©B", "©Data" ] );
    expect( ctrl.getAttributions() ).toEqual( [ "©A", "©B" ] );
} );


test( "AttributionController.removeAttribution removes the right application attribution while data attributions are shown", () => {
    const viewer = createViewer( { scenes: [ source( attributionsOf( { display: "©Data" } ) ) ] } );
    const ctrl = initController( viewer, { is_default: true } );
    const default_text = allTexts( ctrl )[0];
    ctrl.addAttribution( [ "©A", "©B", "©C" ] );
    ctrl.updateDataAttributions();

    ctrl.removeAttribution( "©B" );
    expect( allTexts( ctrl ) ).toEqual( [ default_text, "©A", "©C", "©Data" ] );

    ctrl.removeAttribution( "©C" );
    ctrl.removeAttribution( "©A" );
    expect( allTexts( ctrl ) ).toEqual( [ default_text, "©Data" ] );

    // 消した後に足しても、データの出典より前に入る
    ctrl.addAttribution( "©D" );
    expect( allTexts( ctrl ) ).toEqual( [ default_text, "©D", "©Data" ] );
} );


test( "AttributionController.removeAttribution does not remove a data attribution", () => {
    const viewer = createViewer( { scenes: [ source( attributionsOf( { display: "©Data" } ) ) ] } );
    const ctrl = initController( viewer );
    ctrl.updateDataAttributions();

    ctrl.removeAttribution( "©Data" );
    ctrl.updateDataAttributions();
    expect( dataTexts( ctrl ) ).toEqual( [ "©Data" ] );
} );


test( "AttributionController.clearAttribution keeps the default attribution first and the data attributions last", () => {
    const viewer = createViewer( { scenes: [ source( attributionsOf( { display: "©Data" } ) ) ] } );
    const ctrl = initController( viewer, { is_default: true } );
    const default_text = allTexts( ctrl )[0];
    ctrl.addAttribution( [ "©A", "©B" ] );
    ctrl.updateDataAttributions();

    ctrl.clearAttribution();
    expect( allTexts( ctrl ) ).toEqual( [ default_text, "©Data" ] );

    ctrl.addAttribution( "©C" );
    expect( allTexts( ctrl ) ).toEqual( [ default_text, "©C", "©Data" ] );
} );


// アプリが自分で同じ出典を足していても二重に出さない。アプリが外したら、データの出典として出し直す
test( "AttributionController does not show a data attribution twice when the application adds the same text", () => {
    const viewer = createViewer( { scenes: [ source( attributionsOf( { display: "©Same", logo: "logo.svg", logo_display: { show_text: true } } ) ) ] } );
    const ctrl = initController( viewer );
    ctrl.addAttribution( "©Same" );
    ctrl.updateDataAttributions();
    expect( allTexts( ctrl ) ).toEqual( [ "©Same" ] );
    // 文字は 1 つにまとめても、ロゴは出す
    expect( ctrl._logo_container.querySelectorAll( "img" ) ).toHaveLength( 1 );

    ctrl.removeAttribution( "©Same" );
    ctrl.updateDataAttributions();
    expect( allTexts( ctrl ) ).toEqual( [ "©Same" ] );
    expect( dataTexts( ctrl ) ).toEqual( [ "©Same" ] );
} );


test( "AttributionController hides a shown data attribution once the application adds the same text", () => {
    const viewer = createViewer( { scenes: [ source( attributionsOf( { display: "©Same" } ) ) ] } );
    const ctrl = initController( viewer );
    ctrl.updateDataAttributions();
    expect( dataTexts( ctrl ) ).toEqual( [ "©Same" ] );

    ctrl.addAttribution( "©Same" );
    ctrl.updateDataAttributions();
    expect( allTexts( ctrl ) ).toEqual( [ "©Same" ] );
    expect( dataTexts( ctrl ) ).toEqual( [] );

    // clearAttribution で外したときも出し直す
    ctrl.clearAttribution();
    ctrl.updateDataAttributions();
    expect( dataTexts( ctrl ) ).toEqual( [ "©Same" ] );
} );


// 既定の出典やアプリの出典は HTML なので、表示される文字で比べる
test( "AttributionController does not show a data attribution whose text the default or an HTML attribution already shows", () => {
    const viewer = createViewer( { scenes: [ source( attributionsOf( { display: "©Mapray" }, { display: "©PLATEAU" }, { display: "©Other" } ) ) ] } );
    const ctrl = initController( viewer, { is_default: true } );
    ctrl.addAttribution( `<a href="https://example.com/">©PLATEAU</a>` );
    ctrl.updateDataAttributions();
    expect( dataTexts( ctrl ) ).toEqual( [ "©Other" ] );
} );


// hash は項目をカンマでつなぐので、別の出典と同じ値になることがある。重複排除は全項目で比べる
test( "AttributionController.updateDataAttributions shows a logo of an attribution whose hash equals that of another attribution", () => {
    const same_hash_without_display = { display: "©Data", logo: "logo.svg,{}" };
    const same_hash_with_display = { display: "©Data", logo: "logo.svg", logo_display: {} };
    expect( attributionsOf( same_hash_with_display ).asArray()[0].hash ).toBe( attributionsOf( same_hash_without_display ).asArray()[0].hash );

    const viewer = createViewer( { scenes: [
        source( attributionsOf( same_hash_without_display ) ),
        source( attributionsOf( same_hash_with_display ) ),
    ] } );
    const ctrl = initController( viewer );
    ctrl.updateDataAttributions();

    expect( ctrl._logo_container.querySelectorAll( "img" ) ).toHaveLength( 1 );
} );


// 重複した文字は、画像・DEM・点群・b3d の順で先に集めた側のリンクを残す
test( "AttributionController.updateDataAttributions keeps the link of the image layer over that of a scene for the same text", () => {
    const viewer = createViewer( {
        layers: [ imageLayer( attributionsOf( { display: "©Same", link: "https://image.example/" } ) ) ],
        scenes: [ source( attributionsOf( { display: "©Same", link: "https://scene.example/" } ) ) ],
    } );
    const ctrl = initController( viewer );
    ctrl.updateDataAttributions();

    expect( ctrl._data_container.firstElementChild.getAttribute( "href" ) ).toBe( "https://image.example/" );
} );


// 形の壊れたデータの出典があっても、ほかの出典の表示は止まらない
test( "AttributionController.updateDataAttributions shows the other attributions when an attribution of the data has no display", () => {
    const viewer = createViewer( { scenes: [ source( attributionsOf( { link: "https://example.com/" }, { display: "©Data" } ) ) ] } );
    const ctrl = initController( viewer );
    ctrl.updateDataAttributions();

    expect( dataTexts( ctrl ) ).toEqual( [ "©Data" ] );
} );


// 表示の途中で例外になっても、次の呼び出しでやり直す
test( "AttributionController.updateDataAttributions shows the attributions again after a failed update", () => {
    const scene = source( attributionsOf( { display: "©Data" } ) );
    const viewer = createViewer( { scenes: [ scene ] } );
    const ctrl = initController( viewer );
    const show = ctrl._showDataAttributions;
    ctrl._showDataAttributions = () => { throw new Error( "failed" ); };
    expect( () => ctrl.updateDataAttributions() ).toThrow( "failed" );

    ctrl._showDataAttributions = show;
    ctrl.updateDataAttributions();

    expect( dataTexts( ctrl ) ).toEqual( [ "©Data" ] );
} );


test( "AttributionController.updateDataAttributions does nothing before it is attached to a viewer", () => {
    const ctrl = newController();
    expect( () => ctrl.updateDataAttributions() ).not.toThrow();
    expect( dataTexts( ctrl ) ).toEqual( [] );
} );


// データの出典どうしも、表示される文字が同じなら 1 つにまとめ、最初に出てきたもの (のリンク) を残す
test( "AttributionController shows data attributions with the same text once, keeping the first link", () => {
    const viewer = createViewer( {
        layers: [ imageLayer( attributionsOf( { display: "©GSI", link: "https://a.example/" } ) ) ],
        dem_layers: [ source( attributionsOf( { display: "©GSI" } ) ) ],
    } );
    const ctrl = initController( viewer );
    ctrl.updateDataAttributions();

    expect( dataTexts( ctrl ) ).toEqual( [ "©GSI" ] );
    expect( ctrl._data_container.children[0].getAttribute( "href" ) ).toBe( "https://a.example/" );
} );


test( "AttributionController does not show an empty data attribution", () => {
    const viewer = createViewer( { scenes: [ source( attributionsOf( { display: "" }, { display: "©A" } ) ) ] } );
    const ctrl = initController( viewer );
    ctrl.updateDataAttributions();
    expect( dataTexts( ctrl ) ).toEqual( [ "©A" ] );
} );


// データ由来のリンクなので、http と https 以外 (javascript: など) はリンクにしない
test.each( [
    [ "javascript:alert(1)", null ],
    [ "data:text/html,<script>alert(1)</script>", null ],
    [ "mailto:a@example.com", null ],
    [ "ftp://example.com/a", null ],
    [ "/relative/page", "http://localhost/relative/page" ],
    [ "https://example.com/a", "https://example.com/a" ],
    [ "http://example.com/a", "http://example.com/a" ],
] )( "AttributionController links the data attribution text and logo only to http and https (link %s)", ( link, expected ) => {
    const viewer = createViewer( { scenes: [ source( attributionsOf(
        { display: "Text", link },
        { display: "Logo", link, logo: "logo.svg", logo_display: {} },
    ) ) ] } );
    const ctrl = initController( viewer );
    ctrl.updateDataAttributions();

    expect( ctrl._data_container.children[0].getAttribute( "href" ) ).toBe( expected );
    const logo = ctrl._logo_container.firstElementChild;
    if ( expected === null ) {
        expect( logo.tagName ).toBe( "IMG" );
    }
    else {
        expect( logo.tagName ).toBe( "A" );
        expect( logo.getAttribute( "href" ) ).toBe( expected );
    }
} );


// 出典一覧のダイアログも、データ由来のリンクは http と https だけをリンクにする
test.each( [
    [ "javascript:alert(1)", null ],
    [ "mailto:a@example.com", null ],
    [ "https://example.com/a", "https://example.com/a" ],
] )( "AttributionController.showAttributionDialog links the data attribution only to http and https (link %s)", ( link, expected ) => {
    const scene = { getAttributions: () => attributionsOf( { display: "Text", link } ) };
    const viewer = createViewer( { scenes: [ scene ] } );
    const ctrl = initController( viewer );
    // 建物以外の出典は、この模擬の Viewer では集めない
    for ( const name of [ "collectImageLayerAttributions", "collectDemLayerAttributions", "collectEntityAttributions",
                          "collectPointCloudAttributions", "collectVectileAttributions" ] ) {
        ctrl[name] = () => new Attributions();
    }
    ctrl.showAttributionDialog();

    const title = viewer.container_element.querySelector( ".mapray-attribution-dialog .mapray-cell-title" );
    expect( title.textContent ).toBe( "Text" );
    const anchor = title.querySelector( "a" );
    expect( anchor?.getAttribute( "href" ) ?? null ).toBe( expected );
} );


// 3D Tiles のタイルの出典は並びがよく入れ替わる。ロゴは読み込み直しでちらつかないよう、同じ要素を使い回す
test( "AttributionController keeps the same logo elements when the order of the data attributions changes", () => {
    const scene = source( attributionsOf(
        { display: "Provider", logo: "logo.svg", logo_display: {} },
        { display: "Corner", logo: "corner.svg", logo_display: { position: Position.TOP_LEFT } },
        { display: "©A" }, { display: "©B" },
    ) );
    const viewer = createViewer( { scenes: [ scene ] } );
    const ctrl = initController( viewer );
    ctrl.updateDataAttributions();
    const beside = ctrl._logo_container.firstElementChild;
    const corner_logo = corner( viewer, Position.TOP_LEFT ).querySelector( "img" );

    scene.attributions = attributionsOf(
        { display: "©B" }, { display: "©A" },
        { display: "Corner", logo: "corner.svg", logo_display: { position: Position.TOP_LEFT } },
        { display: "Provider", logo: "logo.svg", logo_display: {} },
    );
    ctrl.updateDataAttributions();

    expect( dataTexts( ctrl ) ).toEqual( [ "©B", "©A" ] );
    expect( ctrl._logo_container.firstElementChild ).toBe( beside );
    expect( corner( viewer, Position.TOP_LEFT ).querySelector( "img" ) ).toBe( corner_logo );
} );


test( "AttributionController removes the logo element of an attribution that is no longer shown", () => {
    const scene = source( attributionsOf( { display: "A", logo: "a.svg", logo_display: {} }, { display: "B", logo: "b.svg", logo_display: {} } ) );
    const viewer = createViewer( { scenes: [ scene ] } );
    const ctrl = initController( viewer );
    ctrl.updateDataAttributions();

    scene.attributions = attributionsOf( { display: "B", logo: "b.svg", logo_display: {} } );
    ctrl.updateDataAttributions();
    expect( Array.from( ctrl._logo_container.querySelectorAll( "img" ) ).map( img => img.getAttribute( "src" ) ) ).toEqual( [ "b.svg" ] );
    expect( ctrl._logo_elements.size ).toBe( 1 );
} );


// 出典欄を隠すとデータのロゴも消えるが、Mapray のロゴ (LogoController) には触れない
test( "AttributionController.setVisibility does not touch the Mapray logo in the same corner", () => {
    const viewer = createViewer( { scenes: [ source( attributionsOf( { display: "P", logo: "logo.svg", logo_display: { position: Position.BOTTOM_LEFT } } ) ) ] } );
    const mapray_logo = document.createElement( "a" );
    mapray_logo.classList.add( "mapray-logo" );
    corner( viewer, Position.BOTTOM_LEFT ).appendChild( mapray_logo );
    const ctrl = initController( viewer );
    ctrl.updateDataAttributions();

    ctrl.setVisibility( false );
    expect( corner( viewer, Position.BOTTOM_LEFT ).querySelector( ".mapray-attribution-logos" ).style.display ).toBe( "none" );
    expect( corner( viewer, Position.BOTTOM_LEFT ).contains( mapray_logo ) ).toBe( true );
    expect( mapray_logo.style.display ).toBe( "" );
} );


// ロゴの大きさ・余白・位置は出典を渡す側が決める。省略時は画像の本来の大きさで余白なし
test( "AttributionController shows a logo on screen only for attributions with logo_display", () => {
    const viewer = createViewer( { scenes: [ source( attributionsOf(
        { display: "©Dialog only", logo: "dialog.svg" },
        { display: "©On screen", logo: "screen.svg", logo_display: {} },
    ) ) ] } );
    const ctrl = initController( viewer );
    ctrl.updateDataAttributions();

    const imgs = Array.from( ctrl._logo_container.querySelectorAll( "img" ) );
    expect( imgs.map( img => img.getAttribute( "src" ) ) ).toEqual( [ "screen.svg" ] );
    expect( imgs[0].alt ).toBe( "©On screen" );
    expect( imgs[0].getAttribute( "aria-label" ) ).toBe( "©On screen" );
    expect( imgs[0].style.height ).toBe( "" );
    expect( imgs[0].style.margin ).toBe( "" );
    expect( ctrl._logo_container.style.display ).toBe( "block" );
} );


// ロゴを出す出典は、既定ではロゴだけを出す。文字も出すかは show_text で選ぶ
test( "AttributionController shows only the logo of an attribution with logo_display by default", () => {
    const viewer = createViewer( { scenes: [ source( attributionsOf(
        { display: "Logo only", logo: "logo.svg", logo_display: {} },
        { display: "Text only" },
    ) ) ] } );
    const ctrl = initController( viewer );
    ctrl.updateDataAttributions();

    expect( dataTexts( ctrl ) ).toEqual( [ "Text only" ] );
    expect( ctrl._logo_container.querySelectorAll( "img" ) ).toHaveLength( 1 );
} );


test( "AttributionController shows both the logo and the text with show_text", () => {
    const viewer = createViewer( { scenes: [ source( attributionsOf(
        { display: "Logo and text", logo: "logo.svg", logo_display: { show_text: true } },
    ) ) ] } );
    const ctrl = initController( viewer );
    ctrl.updateDataAttributions();

    expect( dataTexts( ctrl ) ).toEqual( [ "Logo and text" ] );
    expect( ctrl._logo_container.querySelectorAll( "img" ) ).toHaveLength( 1 );
} );


// logo が無ければ画面に出すものが無いので、logo_display があっても文字を出す
test( "AttributionController shows the text of an attribution that has logo_display but no logo", () => {
    const viewer = createViewer( { scenes: [ source( attributionsOf( { display: "No logo", logo_display: {} } ) ) ] } );
    const ctrl = initController( viewer );
    ctrl.updateDataAttributions();

    expect( dataTexts( ctrl ) ).toEqual( [ "No logo" ] );
    expect( ctrl._logo_container.querySelectorAll( "img" ) ).toHaveLength( 0 );
} );


test( "AttributionController shows a logo at the height and margin given in logo_display", () => {
    const viewer = createViewer( { scenes: [ source( attributionsOf(
        { display: "Provider", logo: "logo.svg", logo_display: { height: 24, margin: [ 1, 2, 3, 4 ] } },
    ) ) ] } );
    const ctrl = initController( viewer );
    ctrl.updateDataAttributions();

    const img = ctrl._logo_container.querySelector( "img" );
    expect( img.style.height ).toBe( "24px" );
    expect( [ img.style.marginTop, img.style.marginRight, img.style.marginBottom, img.style.marginLeft ] )
        .toEqual( [ "1px", "2px", "3px", "4px" ] );
} );


describe( "Attribution keeps logo_display height and margin as given", () => {

    test.each( [ 0, -5, NaN, Infinity ] )( "height %p is kept", ( height ) => {
        expect( new Attribution( "P", undefined, undefined, "logo.svg", { height } ).logo_display.height ).toBe( height );
    } );

    test.each( [
        [ [ -9999, 2, -1, 4 ] ],
        [ [ 1, 2, 3 ] ],
        [ [ 1, 2, 3, NaN ] ],
        [ [ 1, 2, 3, 4, 5 ] ],
    ] )( "margin %p is kept", ( margin ) => {
        const logo_display = new Attribution( "P", undefined, undefined, "logo.svg", { margin } ).logo_display;
        expect( logo_display.margin ).toEqual( margin );
        expect( logo_display.margin ).not.toBe( margin );
        expect( Object.isFrozen( logo_display.margin ) ).toBe( true );
    } );

    test( "setLogoDisplay keeps them too", () => {
        const attribution = new Attribution( "P" );
        attribution.setLogoDisplay( { height: -1, margin: [ -1, 0, 0, 0 ] } );
        expect( attribution.logo_display ).toEqual( { height: -1, margin: [ -1, 0, 0, 0 ] } );
    } );

    test( "the screen does not throw for them and passes only valid CSS lengths", () => {
        const viewer = createViewer( { scenes: [ source( attributionsOf(
            { display: "Provider", logo: "logo.svg", logo_display: { height: NaN, margin: [ -3, NaN, 3 ] } },
        ) ) ] } );
        const ctrl = initController( viewer );
        expect( () => ctrl.updateDataAttributions() ).not.toThrow();
        const img = ctrl._logo_container.querySelector( "img" );
        expect( img.style.height ).toBe( "" );
        expect( img.style.margin ).toBe( "" );
    } );

} );


test( "AttributionController opens the attribution link from its logo", () => {
    const viewer = createViewer( { scenes: [ source( attributionsOf(
        { display: "Provider", link: "https://example.com/", logo: "logo.svg", logo_display: { margin: [ 1, 2, 3, 4 ] } },
    ) ) ] } );
    const ctrl = initController( viewer );
    ctrl.updateDataAttributions();

    const anchor = ctrl._logo_container.firstElementChild;
    expect( anchor.tagName ).toBe( "A" );
    expect( anchor.getAttribute( "href" ) ).toBe( "https://example.com/" );
    expect( anchor.getAttribute( "target" ) ).toBe( "_blank" );
    expect( anchor.style.pointerEvents ).toBe( "auto" );
    expect( anchor.style.margin ).toBe( "1px 2px 3px 4px" );
    expect( anchor.querySelector( "img" ).getAttribute( "src" ) ).toBe( "logo.svg" );
} );


test( "AttributionController places a logo with a position in that corner of the viewer", () => {
    const viewer = createViewer( { scenes: [ source( attributionsOf(
        { display: "Left", logo: "left.svg", logo_display: { position: Position.TOP_LEFT } },
        { display: "Beside", logo: "beside.svg", logo_display: {} },
    ) ) ] } );
    const ctrl = initController( viewer );
    ctrl.updateDataAttributions();

    const top_left = corner( viewer, Position.TOP_LEFT );
    expect( Array.from( top_left.querySelectorAll( "img" ) ).map( img => img.getAttribute( "src" ) ) ).toEqual( [ "left.svg" ] );
    expect( top_left.firstElementChild.style.float ).toBe( "left" );
    expect( Array.from( ctrl._logo_container.querySelectorAll( "img" ) ).map( img => img.getAttribute( "src" ) ) ).toEqual( [ "beside.svg" ] );
} );


test( "AttributionController keeps the logos out of the container that the compact view hides", () => {
    const viewer = createViewer( { scenes: [ source( attributionsOf( { display: "P", logo: "logo.svg", logo_display: {} } ) ) ] } );
    const ctrl = initController( viewer );
    ctrl.updateDataAttributions();
    expect( ctrl._sub_container.contains( ctrl._logo_container ) ).toBe( false );
    expect( ctrl._container.contains( ctrl._logo_container ) ).toBe( false );
} );


test( "AttributionController hides the logos together with the attributions", () => {
    const viewer = createViewer( { scenes: [ source( attributionsOf(
        { display: "Beside", logo: "beside.svg", logo_display: {} },
        { display: "Left", logo: "left.svg", logo_display: { position: Position.TOP_LEFT } },
    ) ) ] } );
    const ctrl = initController( viewer );
    ctrl.updateDataAttributions();
    const top_left = corner( viewer, Position.TOP_LEFT ).firstElementChild;

    ctrl.setVisibility( false );
    expect( ctrl._logo_container.style.display ).toBe( "none" );
    expect( top_left.style.display ).toBe( "none" );
    ctrl.setVisibility( true );
    expect( ctrl._logo_container.style.display ).toBe( "block" );
    expect( top_left.style.display ).toBe( "block" );
} );


test( "AttributionController places the logos without a position right before the attribution bar", () => {
    const viewer = createViewer();
    const ctrl = initController( viewer );
    expect( ctrl._container.previousSibling ).toBe( ctrl._logo_container );

    ctrl.setPosition( Position.TOP_LEFT );
    expect( corner( viewer, Position.TOP_LEFT ).contains( ctrl._logo_container ) ).toBe( true );
} );


test( "AttributionController.destroy removes every logo from the page", () => {
    const viewer = createViewer( { scenes: [ source( attributionsOf(
        { display: "Beside", logo: "beside.svg", logo_display: {} },
        { display: "Left", logo: "left.svg", logo_display: { position: Position.TOP_LEFT } },
    ) ) ] } );
    const ctrl = initController( viewer );
    ctrl.updateDataAttributions();

    ctrl.destroy();
    expect( viewer.container_element.querySelectorAll( "img" ) ).toHaveLength( 0 );
} );


test( "Attribution copies logo_display so that later changes to the given object do not change it", () => {
    const logo_display = { height: 10, margin: [ 1, 2, 3, 4 ], show_text: true };
    const attribution = Attribution.createFromJson( { display: "P", logo: "logo.svg", logo_display } );
    const hash = attribution.hash;

    logo_display.height = 20;
    logo_display.margin[0] = 9;
    logo_display.show_text = false;
    expect( attribution.logo_display ).toEqual( { height: 10, margin: [ 1, 2, 3, 4 ], show_text: true } );
    expect( attribution.hash ).toBe( hash );
} );


test( "Attribution keeps the hash of an attribution without logo_display as before", () => {
    // logo_display を足す前の版の、出典のハッシュの作り方
    const legacyHash = str => {
        let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
        for ( let i = 0, ch; i < str.length; i++ ) {
            ch = str.charCodeAt( i );
            h1 = Math.imul( h1 ^ ch, 2654435761 );
            h2 = Math.imul( h2 ^ ch, 1597334677 );
        }
        h1  = Math.imul( h1 ^ ( h1 >>> 16 ), 2246822507 );
        h1 ^= Math.imul( h2 ^ ( h2 >>> 13 ), 3266489909 );
        h2  = Math.imul( h2 ^ ( h2 >>> 16 ), 2246822507 );
        h2 ^= Math.imul( h1 ^ ( h1 >>> 13 ), 3266489909 );
        return 4294967296 * ( 2097151 & h2 ) + ( h1 >>> 0 );
    };
    const attribution = new Attribution( "©P", "https://example.com/", "desc", "logo.svg" );
    expect( attribution.hash ).toBe( legacyHash( "©P,https://example.com/,desc,logo.svg" ) );
} );


test( "Attribution includes logo_display in its hash", () => {
    const plain = new Attribution( "P", undefined, undefined, "logo.svg" );
    const shown = new Attribution( "P", undefined, undefined, "logo.svg", {} );
    expect( shown.hash ).not.toBe( plain.hash );
} );


// 各データが出典欄に渡すのは、show_attributions を指定し、表示している間だけ
const PROVIDER_ATTRIBUTIONS = attributionsOf( { display: "©Provider" } );

function viewerShowing( ...categories ) {
    return { getVisibility: category => categories.includes( category ) };
}


describe.each( [
    {
        name: "ImageLayer",
        method: ImageLayer.prototype.getDisplayedAttributions,
        category: "ground",
        create: ( { show, visible, ready, viewer, opacity = 1 } ) => ( {
            _show_attributions: show, getVisibility: () => visible, getOpacity: () => opacity, isReady: () => ready, _viewer: viewer,
            _provider: { getAttributions: () => PROVIDER_ATTRIBUTIONS },
        } ),
    },
    {
        name: "DemLayer",
        method: DemLayer.prototype.getDisplayedAttributions,
        category: "ground",
        create: ( { show, visible, ready, viewer } ) => ( {
            _show_attributions: show, _visibility: visible, isReady: () => ready, _owner: { viewer },
            _provider: { getAttributions: () => PROVIDER_ATTRIBUTIONS },
        } ),
    },
    {
        name: "PointCloud",
        method: PointCloud.prototype.getDisplayedAttributions,
        category: "point-cloud",
        create: ( { show, visible, viewer } ) => ( {
            _show_attributions: show, _visibility: visible, _scene: { viewer },
            _provider: { getAttributions: () => PROVIDER_ATTRIBUTIONS },
        } ),
    },
    {
        name: "B3dScene",
        method: B3dScene.prototype.getDisplayedAttributions,
        category: "b3d-scene",
        create: ( { show, visible, viewer } ) => ( {
            _options: { show_attributions: show }, _visibility: visible, _owner: { viewer },
            _provider: { getAttributions: () => PROVIDER_ATTRIBUTIONS },
        } ),
    },
] )( "$name.getDisplayedAttributions", ( { method, category, create } ) => {

    const shown = { show: true, visible: true, ready: true, viewer: viewerShowing( category ) };

    test( "returns the provider attributions while show_attributions is set and the data is displayed", () => {
        expect( method.call( create( shown ) ) ).toBe( PROVIDER_ATTRIBUTIONS );
    } );

    test( "returns undefined without show_attributions", () => {
        expect( method.call( create( { ...shown, show: false } ) ) ).toBeUndefined();
    } );

    test( "returns undefined while the data is hidden", () => {
        expect( method.call( create( { ...shown, visible: false } ) ) ).toBeUndefined();
    } );

    test( "returns undefined while the viewer hides its category", () => {
        expect( method.call( create( { ...shown, viewer: viewerShowing() } ) ) ).toBeUndefined();
    } );

} );


test.each( [
    [ "ImageLayer", ImageLayer.prototype.getDisplayedAttributions, { getVisibility: () => true, getOpacity: () => 1, _viewer: viewerShowing( "ground" ) } ],
    [ "DemLayer", DemLayer.prototype.getDisplayedAttributions, { _visibility: true, _owner: { viewer: viewerShowing( "ground" ) } } ],
] )( "%s.getDisplayedAttributions returns undefined before the provider is loaded", ( _name, method, layer ) => {
    const provider = { getAttributions: () => PROVIDER_ATTRIBUTIONS };
    expect( method.call( { ...layer, _show_attributions: true, isReady: () => false, _provider: provider } ) ).toBeUndefined();
    expect( method.call( { ...layer, _show_attributions: true, isReady: () => true, _provider: provider } ) ).toBe( PROVIDER_ATTRIBUTIONS );
} );


// 見えていないレイヤの出典は出さない
test( "ImageLayer.getDisplayedAttributions returns undefined while the layer is fully transparent", () => {
    const layer = {
        _show_attributions: true, getVisibility: () => true, isReady: () => true, _viewer: viewerShowing( "ground" ),
        _provider: { getAttributions: () => PROVIDER_ATTRIBUTIONS },
    };
    expect( ImageLayer.prototype.getDisplayedAttributions.call( { ...layer, getOpacity: () => 0 } ) ).toBeUndefined();
    expect( ImageLayer.prototype.getDisplayedAttributions.call( { ...layer, getOpacity: () => 0.1 } ) ).toBe( PROVIDER_ATTRIBUTIONS );
} );


test( "Tiles3DScene.getDisplayedAttributions returns the drawn tile attributions only with show_attributions", () => {
    const tracker = { getAttributions: () => PROVIDER_ATTRIBUTIONS };
    const method = Tiles3DScene.prototype.getDisplayedAttributions;
    expect( method.call( { _show_attributions: true, _attribution: tracker } ) ).toBe( PROVIDER_ATTRIBUTIONS );
    expect( method.call( { _show_attributions: false, _attribution: tracker } ) ).toBeUndefined();
} );


// 初期化に失敗した B3dScene は何も描かないので、出典欄にも出さない
test( "B3dScene.getDisplayedAttributions returns undefined after the initialization fails", async () => {
    const owner = {
        viewer: { glenv: {}, getVisibility: () => true, scene: { punctual_ready: false }, log: () => {} },
        // truthy を返すとコンストラクタが _startInitialization に入る
        getWasmModule: () => ( {} ),
    };
    const provider = {
        init: () => Promise.reject( new Error( "network" ) ),
        getAttributions: () => PROVIDER_ATTRIBUTIONS,
    };
    const error_spy = jest.spyOn( console, "error" ).mockImplementation( () => {} );
    try {
        const scene = new B3dScene( owner, provider, { show_attributions: true } );
        expect( scene.getDisplayedAttributions() ).toBe( PROVIDER_ATTRIBUTIONS );
        await flushMicrotasks();
        expect( scene.getDisplayedAttributions() ).toBeUndefined();
    }
    finally {
        error_spy.mockRestore();
    }
} );


test( "AttributionController follows window resizes on the next viewer after destroy()", () => {
    const ctrl = initController( createViewer() );
    ctrl.destroy();

    const viewer = createViewer();
    let width = ContainerController.COMPACT_SIZE * 2;
    Object.defineProperty( viewer.container_element, "clientWidth", { get: () => width } );
    ctrl.init( viewer );
    width = ContainerController.COMPACT_SIZE / 2;
    window.dispatchEvent( new Event( "resize" ) );

    expect( ctrl._container.classList.contains( "compact" ) ).toBe( true );
    ctrl.destroy();
} );


describe( "Attribution with an unknown logo_display.position", () => {

    test.each( [ "middle", "TOP_LEFT", "", null, 0 ] )( "the constructor throws for %p", ( position ) => {
        expect( () => new Attribution( "P", undefined, undefined, "logo.svg", { position } ) ).toThrow( Error );
    } );

    test.each( Object.values( Position ) )( "the constructor accepts the defined position %p", ( position ) => {
        expect( new Attribution( "P", undefined, undefined, "logo.svg", { position } ).logo_display.position ).toBe( position );
    } );

    test( "the constructor accepts an omitted position", () => {
        expect( new Attribution( "P", undefined, undefined, "logo.svg", {} ).logo_display ).toEqual( {} );
    } );

    test( "the constructor accepts an explicitly undefined position", () => {
        expect( new Attribution( "P", undefined, undefined, "logo.svg", { position: undefined } ).logo_display ).toEqual( {} );
    } );

    test( "setLogoDisplay throws and keeps the logo_display and the hash", () => {
        const attribution = new Attribution( "P", undefined, undefined, "logo.svg", { position: Position.TOP_LEFT, height: 10 } );
        const logo_display = attribution.logo_display;
        const hash = attribution.hash;
        expect( () => attribution.setLogoDisplay( { position: "middle", height: 99 } ) ).toThrow( Error );
        expect( attribution.logo_display ).toBe( logo_display );
        expect( attribution.logo_display ).toEqual( { position: Position.TOP_LEFT, height: 10 } );
        expect( attribution.hash ).toBe( hash );
    } );

    test( "createFromJson keeps dropping it so that bad data does not stop loading", () => {
        const attribution = Attribution.createFromJson( { display: "P", logo: "logo.svg", logo_display: { position: "middle", height: 10 } } );
        expect( attribution.logo_display ).toEqual( { height: 10 } );
    } );

    test( "createFromJson keeps an inherited height while dropping the position", () => {
        const logo_display = Object.create( { height: 10 } );
        logo_display.position = "middle";
        const attribution = Attribution.createFromJson( { display: "P", logo: "logo.svg", logo_display } );
        expect( attribution.logo_display ).toEqual( { height: 10 } );
    } );

    test( "the constructor names the field for a position that cannot be converted to a string", () => {
        const position = Object.create( null );
        expect( () => new Attribution( "P", undefined, undefined, "logo.svg", { position } ) ).toThrow( "invalid logo_display.position" );
    } );

} );
