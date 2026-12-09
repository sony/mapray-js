import { Request, Headers, Response } from "whatwg-fetch";
import fs from "fs";
import path from "path";

global.Request = Request;
global.Headers = Headers;
global.Response = Response;

/** 外ファイルのダミーデータ（文字列・数値ベースで追記しやすい JSON） */
const MOCK_DATA_PATH = path.join( __dirname, "cloudapi_mock_data.json" );
const mockData = JSON.parse( fs.readFileSync( MOCK_DATA_PATH, "utf8" ) );

/**
 * Cloud API の fetch をモック。cloudapi_mock_data.json とメモリ状態で CRUD を再現（実ネットワークなし）。
 * ルーティングとハンドラを分離して可読性を上げている。
 */
function createMockFetch( data ) {
    const d = data || mockData;
    const state = {
        datasets: new Map(),
        features: new Map(),
        threeDDatasets: new Map(),
        tilesetDatasets: new Map(),
        uploadedBodies: new Map(),
        nextId: typeof d.nextId === "number" ? d.nextId : 1,
        nextFeatureId: d.datasets2d?.nextFeatureId ?? 1,
    };
    ( d.datasets2d?.datasets ?? [] ).forEach( doc => {
        const id = doc._id ?? doc.id;
        if ( id != null ) {
            state.datasets.set( id, {
                _id: id,
                id,
                _name: doc._name ?? "",
                name: doc.name,
                features: doc.features ?? [],
                attributions: doc.attributions ?? [],
            } );
        }
    } );
    ( d.datasets2d?.features ?? [] ).forEach( f => {
        const id = f.id;
        if ( id != null ) {
            state.features.set( id, f );
        }
    } );
    ( d["3ddatasets"]?.list ?? [] ).forEach( rec => {
        const id = rec._id ?? rec.id;
        if ( id != null ) {
            state.threeDDatasets.set( id, rec );
        }
    } );
    ( d.tilesetdatasets?.list ?? [] ).forEach( rec => {
        const id = rec._id ?? rec.id;
        if ( id != null ) {
            state.tilesetDatasets.set( id, rec );
        }
    } );
    const cfg = {
        pcList: d.pcdatasets?.list ?? [],
        pcCount: typeof d.pcdatasets?.count === "number" ? d.pcdatasets.count : 1,
        b3dList: d.b3ddatasets?.list ?? [],
        def3d: d["3ddatasets"]?.default ?? {},
        scene3d: d["3ddatasets"]?.scene ?? { position: [ 0, 0, 0 ], model_register: {}, entity_list: [] },
        defTileset: d.tilesetdatasets?.default ?? {},
        sceneList: d.scenes?.list ?? [],
    };

    function jsonResponse( body ) {
        return Promise.resolve(
            new Response( JSON.stringify( body ), {
                status: 200,
                headers: { "Content-Type": "application/json" },
            } )
        );
    }

    function build3DRecord( id, overrides = {} ) {
        const def = { ...cfg.def3d, ...overrides };
        return {
            _id: id,
            id,
            name: def.name ?? "test3d name",
            description: def.description ?? "test3d desc",
            path: def.path ?? "/test.gltf",
            srid: def.srid ?? 4326,
            src_format: def.src_file_type ?? "glTF",
            format: def.dst_file_type ?? "glTF",
            extensions: def.extensions ?? null,
            created_at: def.created_at ?? "2020-01-01T00:00:00Z",
            updated_at: def.updated_at ?? "2020-01-01T00:00:00Z",
            url: "https://mock.mapray.local/3d/" + id + ".gltf",
            scene_id: def.scene_id ?? "mock-scene-1",
            attributions: def.attributions ?? [],
            transform: { position: [ def.x ?? 1, def.y ?? 2, def.z ?? 3 ], scale: [ 1, 1, 1 ], heading: 0, tilt: 0, roll: 0 },
        };
    }

    const handlers = {
        datasets2d( req ) {
            const { pathStr, pathParts, method, body } = req;
            const { datasets, features, nextId, nextFeatureId } = state;
            const id = ( parts ) => parts[ parts.length - 1 ];

            if ( pathStr.includes( "datasets/v2/count" ) ) {
                return { count: datasets.size };
            }
            if ( pathStr.includes( "/datasets/v2/features/" ) && method !== "GET" ) {
                const fid = id( pathParts );
                if ( method === "PATCH" ) {
                    const f = { ...( features.get( fid ) || {} ), ...body };
                    features.set( fid, f );
                    return f;
                }
                if ( method === "DELETE" ) {
                    features.delete( fid );
                    for ( const x of datasets.values() ) {
                        const idx = ( x.features || [] ).indexOf( fid );
                        if ( idx !== -1 ) x.features.splice( idx, 1 );
                    }
                    return {};
                }
                return {};
            }
            if ( /datasets\/v2\/[^/]+\/features$/.test( pathStr ) && method === "GET" ) {
                const dsId = pathParts[ pathParts.length - 2 ];
                const doc = datasets.get( dsId );
                const fids = doc?.features || [];
                const featureList = fids.map( fid => features.get( fid ) ).filter( Boolean );
                return { features: featureList };
            }
            if ( /datasets\/v2\/[^/]+\/features$/.test( pathStr ) && method === "POST" ) {
                const dsId = pathParts[ pathParts.length - 2 ];
                const fid = "mock-feature-" + ( state.nextFeatureId++ );
                const f = { ...body, id: fid };
                features.set( fid, f );
                const doc = datasets.get( dsId );
                if ( doc ) {
                    doc.features = doc.features || [];
                    doc.features.push( fid );
                }
                return f;
            }
            if ( /datasets\/v2\/[^/]+$/.test( pathStr ) && !pathStr.includes( "features" ) ) {
                const dsId = id( pathParts );
                if ( method === "GET" ) {
                    return datasets.get( dsId ) || { _id: dsId, id: dsId, _name: "", features: [], attributions: [] };
                }
                if ( method === "DELETE" ) {
                    datasets.delete( dsId );
                    return {};
                }
                return {};
            }
            if ( /datasets\/v2(\?|$)/.test( pathStr ) || pathStr.endsWith( "datasets/v2" ) ) {
                if ( method === "GET" ) {
                    return Array.from( datasets.values() );
                }
                if ( method === "POST" && body ) {
                    const newId = "mock-ds-" + ( state.nextId++ );
                    const doc = {
                        _id: newId,
                        id: newId,
                        _name: body.name || "",
                        name: body.name,
                        features: [],
                        attributions: [],
                    };
                    datasets.set( newId, doc );
                    return doc;
                }
                return method === "GET" ? [] : {};
            }
            return {};
        },

        "3ddatasets"( req ) {
            const { pathStr, pathParts, query, method, body } = req;
            const store = state.threeDDatasets;
            const id = pathParts[ pathParts.length - 1 ];

            if ( pathStr.includes( "uploads" ) && method === "POST" && Array.isArray( body ) ) {
                const base = "https://mock.mapray.local/upload/3d/" + id;
                return body.map( fi => {
                    const url = base + "/" + ( fi.filename || "file" );
                    return { filename: fi.filename, url, headers: {} };
                } );
            }
            if ( pathStr.includes( "convert/status" ) && method === "GET" ) {
                return { status: "ready" };
            }
            if ( pathStr.includes( "convert" ) && method === "POST" ) {
                return store.get( id ) || build3DRecord( id );
            }
            if ( pathStr.includes( "scene" ) && method === "GET" ) {
                const idsStr = query["3ddatasets_ids"] || "";
                const ids = idsStr.split( "," ).filter( Boolean );
                let entityList;
                if ( ids.length ) {
                    entityList = ids.map( ( sceneId, i ) => ( { ref_model: sceneId, index: String( i ) } ) );
                } else {
                    const defaultList = cfg.scene3d.entity_list || [];
                    entityList = defaultList.map( ( e, i ) => ( {
                        ...e,
                        index: e.index != null ? String( e.index ) : String( i ),
                    } ) );
                }
                return { ...cfg.scene3d, entity_list: entityList };
            }
            if ( pathStr.includes( "/count" ) ) {
                return { count: store.size };
            }
            if ( /3ddatasets\/v2\/[^/]+$/.test( pathStr ) && !pathStr.includes( "convert" ) && !pathStr.includes( "uploads" ) ) {
                if ( method === "GET" ) {
                    return store.get( id ) || build3DRecord( id );
                }
                if ( method === "PATCH" && body ) {
                    const cur = store.get( id ) || build3DRecord( id );
                    const cur_pos = cur.transform?.position ?? [ 0, 0, 0 ];
                    const pos = [
                        body.x ?? cur_pos[0],
                        body.y ?? cur_pos[1],
                        body.z ?? cur_pos[2],
                    ];
                    const updated = {
                        ...cur,
                        updated_at: "2020-06-01T00:00:00Z",
                        name: body.name ?? cur.name,
                        description: body.description ?? cur.description,
                        transform: {
                            ...cur.transform,
                            position: pos,
                            scale: cur.transform?.scale ?? [ 1, 1, 1 ],
                            heading: cur.transform?.heading ?? 0,
                            tilt: cur.transform?.tilt ?? 0,
                            roll: cur.transform?.roll ?? 0,
                        },
                    };
                    store.set( id, updated );
                    return updated;
                }
                if ( method === "DELETE" ) {
                    store.delete( id );
                    return {};
                }
                return store.get( id ) || build3DRecord( id );
            }
            if ( ( pathStr.endsWith( "3ddatasets/v2" ) || /3ddatasets\/v2(\?|$)/.test( pathStr ) ) && method === "GET" ) {
                return Array.from( store.values() );
            }
            if ( method === "POST" && body && pathStr.endsWith( "3ddatasets/v2" ) ) {
                const newId = "mock-3d-" + ( state.nextId++ );
                const rec = build3DRecord( newId, body );
                store.set( newId, rec );
                return rec;
            }
            if ( pathStr.includes( "count" ) ) {
                return { count: store.size };
            }
            return method === "GET" ? [] : {};
        },

        scenes( req ) {
            const { pathParts, method } = req;
            if ( method !== "GET" ) return {};
            const id = pathParts[ pathParts.length - 1 ];
            return cfg.sceneList.find( scene => scene.id === id ) ?? cfg.sceneList[ 0 ] ?? {};
        },

        b3ddatasets( req ) {
            const { pathStr, pathParts, method } = req;
            const list = cfg.b3dList;
            if ( pathStr.includes( "count" ) ) return { count: list.length };
            if ( /b3ddatasets\/v2\/[^/]+$/.test( pathStr ) && method === "GET" ) {
                const reqId = pathParts[ pathParts.length - 1 ];
                return list.find( x => x.id === reqId ) || list[ 0 ] || {};
            }
            if ( ( pathStr.endsWith( "b3ddatasets/v2" ) || /b3ddatasets\/v2(\?|$)/.test( pathStr ) ) && method === "GET" ) {
                return list;
            }
            return method === "GET" ? [] : {};
        },

        pcdatasets( req ) {
            const { pathStr, pathParts, method } = req;
            const pc = cfg.pcList[ 0 ];
            if ( pathStr.includes( "count" ) ) {
                return { count: cfg.pcCount };
            }
            if ( /pcdatasets\/v2\/[^/]+$/.test( pathStr ) && method === "GET" ) {
                return pc || {};
            }
            if ( ( pathStr.endsWith( "pcdatasets/v2" ) || /pcdatasets\/v2(\?|$)/.test( pathStr ) ) && method === "GET" ) {
                return cfg.pcList.length ? cfg.pcList : [];
            }
            return method === "GET" ? [] : {};
        },

        tilesetdatasets( req ) {
            const { pathStr, pathParts, method } = req;
            const store = state.tilesetDatasets;
            const id = pathParts[ pathParts.length - 1 ];
            function defaultDoc( i ) {
                return { _id: i, id: i, ...cfg.defTileset };
            }

            if ( pathStr.includes( "count" ) ) {
                return { count: store.size };
            }
            if ( /tilesetdatasets\/v2\/[^/]+$/.test( pathStr ) && method === "GET" ) {
                return store.get( id ) || defaultDoc( id );
            }
            if ( ( pathStr.endsWith( "tilesetdatasets/v2" ) || /tilesetdatasets\/v2(\?|$)/.test( pathStr ) ) && method === "GET" ) {
                return Array.from( store.values() );
            }
            return method === "GET" ? [] : {};
        },
    };

    const requestedUrls = [];

    function mockFetch( url, options = {} ) {
        const urlStr = typeof url === "string" ? url : String( url );
        requestedUrls.push( urlStr );
        const method = ( options.method || "GET" ).toUpperCase();
        const bodyStr = options.body;
        const body = bodyStr && ( typeof bodyStr === "string" ? JSON.parse( bodyStr ) : bodyStr );
        const pathStr = urlStr.replace( /\?.*$/, "" );
        const pathParts = pathStr.split( "/" ).filter( Boolean );
        let query = {};
        if ( urlStr.includes( "?" ) ) {
            const qs = urlStr.split( "?" )[ 1 ];
            query = Object.fromEntries( new URLSearchParams( qs ) );
        }
        const req = { urlStr, pathStr, pathParts, query, method, body, bodyStr };

        if ( urlStr.includes( "mock.mapray.local/upload/3d/" ) && method === "PUT" ) {
            const m = urlStr.match( /upload\/3d\/([^/]+)/ );
            if ( m ) {
                const datasetId = m[ 1 ];
                const toStore = bodyStr != null ? bodyStr : ( body && JSON.stringify( body ) );
                state.uploadedBodies.set( datasetId, toStore );
            }
            return jsonResponse( {} );
        }
        if ( urlStr.includes( "mock.mapray.local/3d/" ) && method === "GET" ) {
            const m = urlStr.match( /3d\/([^.]+)\.gltf/ );
            const stored = m ? state.uploadedBodies.get( m[ 1 ] ) : null;
            if ( stored != null ) {
                const out = typeof stored === "string" ? stored : JSON.stringify( stored );
                const headers = { "Content-Type": "application/json" };
                const response = new Response( out, { status: 200, headers } );
                return Promise.resolve( response );
            }
            return jsonResponse( { buffers: [ { byteLength: 840 } ] } );
        }
        if ( urlStr.includes( "opentiles.mapray.com/3d/plane/scene.gltf" ) && method === "GET" ) {
            return jsonResponse( { buffers: [ { byteLength: 1374396 } ] } );
        }

        let resBody;
        if ( pathStr.includes( "pcdatasets" ) && pathStr.includes( "count" ) ) {
            resBody = { count: cfg.pcCount };
        } else if ( pathStr.includes( "datasets/v2" ) && !pathStr.includes( "3d" ) && !pathStr.includes( "tileset" ) && !pathStr.includes( "b3d" ) ) {
            resBody = handlers.datasets2d( req );
        } else if ( pathStr.includes( "3ddatasets/v2" ) ) {
            resBody = handlers["3ddatasets"]( req );
        } else if ( pathStr.includes( "b3ddatasets" ) ) {
            resBody = handlers.b3ddatasets( req );
        } else if ( pathStr.includes( "pcdatasets/v2" ) ) {
            resBody = handlers.pcdatasets( req );
        } else if ( pathStr.includes( "tilesetdatasets" ) ) {
            resBody = handlers.tilesetdatasets( req );
        } else if ( pathStr.includes( "scenes/v2" ) ) {
            resBody = handlers.scenes( req );
        } else {
            resBody = {};
        }
        return jsonResponse( resBody );
    }

    mockFetch.requestedUrls = requestedUrls;
    return mockFetch;
}

global.fetch = createMockFetch( mockData );

// 各テストが自分自身のリクエストだけを見るようにする。
// 共有したままだと、同じ URL を叩く前のテストの記録でアサーションが通ってしまう。
beforeEach( () => {
    global.fetch.requestedUrls.length = 0;
} );

/** このテスト内で fetch された URL のうち、substring を含むものを返す。 */
function findRequestedUrl( substring ) {
    const urls = global.fetch.requestedUrls;
    for ( let i = urls.length - 1; i >= 0; --i ) {
        if ( urls[i].includes( substring ) ) return urls[i];
    }
    return undefined;
}

import CloudApi from "../dist/es/cloud/CloudApi";
// import CloudApiV1 from "../dist/es/cloud/CloudApiV1";
import CloudApiV2 from "../dist/es/cloud/CloudApiV2";
import Resource, { URLResource } from "../dist/es/Resource";
import HTTP from "../dist/es/HTTP";



/** createUpdatedAtQuery() が生成するクエリ文字列（ISO へ正規化・URLエンコード済み）。 */
function expectedUpdatedAtQuery( updated_at ) {
    return "updated_at=" + encodeURIComponent( new Date( updated_at ).toISOString() );
}

// 連続作業用
let target_id = 0;
let feature_id = 0;

// テスト用（モック用ダミー）
const basePath = process.env.MAPRAY_API_BASE_PATH || "https://cloud.mapray.com";

// テストに使用する api リスト（モック用 1 件のみ。実 API は使わない）
const api_list = [
    new CloudApiV2( {
        basePath: basePath,
        token: "mock-api-key",
        tokenType: CloudApi.TokenType.API_KEY,
    } ),
];

// 2D / 3D / PointCloud / Tileset シーケンスはモックで実行（cloudapi_mock_data.json 参照）
const describeSequence = describe;
const describeSequenceSkip = describe.skip;

// 2D一覧の取得
describe.each( api_list ) ( '2D list', ( api )=> {
    test( 'loadDatasets', async () => {
        expect( await api.loadDatasets() ).toEqual( expect.anything() );
    });
});

// 3D一覧の取得
describe.each( api_list ) ( '3D list', ( api )=> {
    test( 'load3DDatasets', async () => {
        expect( await api.load3DDatasets() ).toEqual( expect.anything() );
    });
});

// Pointcloud一覧の取得
describe.each( api_list ) ( 'PointCloud list', ( api )=> {
    test( 'loadPointCloudDatasets', async () => {
        expect( await api.loadPointCloudDatasets() ).toEqual( expect.anything() );
    });
});


// 2D All（モック時はスキップ）
describeSequence.each( api_list )( '2D Sequence Test', ( api )=> {
    // console.log( 'api: ', api._option.version );

    test( '2D Test createDataset', async () => {
        // create
        const result = await api.createDataset('test name','test desc');
        expect( result ).toEqual( expect.anything() );
        target_id = result.id;
        // check
        const datasets_list = await api.loadDatasets( 1, 100 );
        const found_id = datasets_list.findIndex( el => el._id == target_id );
        expect( found_id ).toBeGreaterThan( -1 );
    }, 30000 );

    test( '2D Test count', async () => {
        // countDatasets
        const result = await api.countDatasets();
        expect( result.count ).toBeGreaterThan( 0 );
    });

    test( '2D Test insertFeature', async () => {
        // feature
        const data = {
            type: "Feature",
            geometry: {
                type: "MultiPoint",
                coordinates: [
                    [138.7309, 35.3628],
                    [138.8079, 35.1983],
                    [139.0248, 35.2248]
                ]
            },
            properties: {},
            id: "1",
        };
        // insertFeature
        const result = await api.insertFeature( target_id, data );
    });

    test( '2D Test loadDataset', async () => {
        // loadDataset( getDataset )
        const dataset = await api.loadDataset( target_id );
        // check
        expect( dataset._name ).toBe( 'test name' ) ;
    });

    test( '2D Test getDatasetAsResource', async () => {
        // getDatasetAsResource
        const resource = await api.getDatasetAsResource( target_id );
        // check
        expect( resource._datasetId ).toBe( target_id ) ;
    });

    test( '2D Test getFeatures', async () => {
        // getFeatures
        const result_features = await api.getFeatures( target_id );
        expect( result_features.features[0].geometry.coordinates[0][0] ).toBe( 138.7309 );
        expect( result_features.features[0].geometry.coordinates[0][1] ).toBe( 35.3628 );
    });
    
    test( '2D Test updateFeature', async () => {
        //get feature id
        const dataset = await api.getDataset( target_id );
        feature_id = dataset.features[0];
        // feature
        const data = {
            type: "Feature",
            geometry: {
                type: "MultiPoint",
                coordinates: [
                    [0.7309, 0.3628],
                    [138.8079, 35.1983],
                    [139.0248, 35.2248]
                ]
            },
            properties: {},
            id: "1",
        };
        // updateFeature
        const result = await api.updateFeature( feature_id, data );
        // check
        const result_features = await api.getFeatures( target_id );
        expect( result_features.features[0].geometry.coordinates[0][0] ).toBe( 0.7309 );
        expect( result_features.features[0].geometry.coordinates[0][1] ).toBe( 0.3628 );
    });

    test( '2D Test deleteFeature', async () => {
        // deleteFeature
        const result = await api.deleteFeature( feature_id );
        // check
        const result_features = await api.getFeatures( target_id );
        expect( result_features.features.length ).toBe( 0 );
    });

    test( '2D Test deleteDataset', async () => {
        // deleteDataset
        await api.deleteDataset( target_id );
        // check deleted
        const datasets_list = await api.loadDatasets( 1, 100 );
        const found_id = datasets_list.findIndex( el => el._id == target_id );
        expect( found_id ).toBe( -1 );
    }, 30000 );

});


// 3D All（モック。ダミーは cloudapi_mock_data.json の 3ddatasets）
describeSequence.each( api_list ) ( '3D Sequence Test', ( api )=> {
    // console.log( 'api: ', api._option.version );

    // 3D
    test( '3D Test create3DDataset', async () => {
        // create3DDataset
        const result = await api.create3DDataset( 'test3d name','test3d desc', {
            path: '/test.gltf',
            srid: 4326,
            x: 1,
            y: 2,
            z: 3,
            src_file_type: 'glTF',
            dst_file_type: 'glTF',
            extensions: {"shadeless": true}
        });
        expect( result ).toEqual( expect.anything() );
        target_id = result.id;
        // check
        const datasets_list = await api.load3DDatasets( 1, 100 );
        const found_id = datasets_list.findIndex( el => el._id == target_id );
        expect( found_id ).toBeGreaterThan( -1 );
    });

    test( '3D Test count', async () => {
        // count3DDatasets
        const result = await api.count3DDatasets();
        expect( result.count ).toBeGreaterThan( 0 );
    });

    test( '3D Test create3DDatasetUploadUrl', async () => {
        const body = JSON.stringify( GLTF_DATA );

        const fileInfo = {
          filename: 'test.gltf',
          size: body.length,
        };

        // create3DDatasetUploadUrl
        const uploadUrls = await api.create3DDatasetUploadUrl( target_id, [fileInfo] );

        // check
        expect( uploadUrls.length ).toBe( 1 );

        const uploadUrl = uploadUrls[0];
        expect( uploadUrl.filename ).toBe( fileInfo.filename );
        expect( uploadUrl.url ).toMatch( new RegExp( "https://.+" ) );
        expect( typeof uploadUrl.headers ).toBe( "object" );

        await fetch( uploadUrl.url, {
            method: "PUT",
            body: body,
            headers: uploadUrl.headers,
        });

        await new Promise((r) => setTimeout(r, 2000));
    });

    test( '3D Test convert', async () => {
        const result = await api.convert3DDataset( target_id );
    });

    test( '3D Test convert status', async () => {
        while( true ) {
            const result = await api.retrieve3DDatasetConvertStatus( target_id );
            if ( result.status == "ready" ) break;
            await new Promise((r) => setTimeout(r, 2000));
        }
    });

    test( '3D Test load3DDataset', async () => {
        // load3DDataset( get3DDataset )
        const dataset = await api.load3DDataset( target_id );
        // check
        expect( dataset._id ).toBe( target_id );
        expect( dataset.getSRID() ).toBe( "4326" );
        expect( dataset.getSrcFileType() ).toBe( "glTF" );
        expect( dataset.getDstFileType() ).toBe( "glTF" );
        const origin = dataset.getOrigin();
        expect( [ origin.longitude, origin.latitude, origin.altitude ] ).toEqual( [ 1, 2, 3 ] );
    });

    test( '3D Test get3DDatasetAsResource (Normal)', async () => {
        // Loading test for dataset
        const resource = await api.get3DDatasetAsResource( target_id );
        const dataset = await resource.load();
        expect( dataset.id ).toBe( target_id );
    });

    test( '3D Test get3DDatasetAsResource (GLTF)', async () => {
        const resource = await api.get3DDatasetAsResource( target_id );
        const dataset = await resource.load();
        const gltfResource = resource.resolveResource( dataset.url );
        const gltf = await gltfResource.loadAsJson();
        expect( gltf.buffers[0].byteLength ).toBe( GLTF_DATA.buffers[0].byteLength );
    });

    test( '3D Test get3DDatasetAsResource (updated_at query)', async () => {
        const resource = await api.get3DDatasetAsResource( target_id );
        const dataset = await resource.load();

        const gltfResource = resource.resolveResource( dataset.url );
        await gltfResource.loadAsJson();
        expect( findRequestedUrl( dataset.url ) )
            .toBe( dataset.url + "?" + expectedUpdatedAtQuery( dataset.updated_at ) );

        // resolveResource() で派生させた Resource からのサブリソース取得にも引き継がれる
        await gltfResource.loadSubResourceAsJson( "mock-3d-1.gltf" );
        expect( findRequestedUrl( "/3d/mock-3d-1.gltf" ) )
            .toContain( "?" + expectedUpdatedAtQuery( dataset.updated_at ) );
    });

    test( '3D Test resolveSceneResource (updated_at query)', async () => {
        const resource = await api.get3DDatasetAsResource( target_id );
        const dataset = await resource.load();

        const sceneResource = resource.resolveSceneResource();
        await sceneResource.load();
        const gltfResource = sceneResource.resolveResource( dataset.url );
        await gltfResource.loadAsJson();

        expect( findRequestedUrl( dataset.url ) )
            .toBe( dataset.url + "?" + expectedUpdatedAtQuery( dataset.updated_at ) );
    });

    test( '3D Test get3DDatasetsSceneAsResource (updated_at query)', async () => {
        const sceneResource = await api.get3DDatasetsSceneAsResource( [ target_id ] );
        await sceneResource.load();

        const dataset = await api.get3DDataset( target_id );
        const gltfResource = sceneResource.resolveResource( dataset.url );
        await gltfResource.loadAsJson();

        expect( findRequestedUrl( dataset.url ) )
            .toBe( dataset.url + "?" + expectedUpdatedAtQuery( dataset.updated_at ) );
    });

    test( '3D Test get3DDatasetAsResource (Outer Resource without fallback resource)', async () => {
        const resource = await api.get3DDatasetAsResource( target_id );
        // This test must fail. Because the resource is only for loading resources related to the dataset.
        expect( () => {
                const outerResource = resource.safeResolveResource( "https://opentiles.mapray.com/3d/plane/scene.gltf" );
        }).toThrow();
    });

    test( '3D Test get3DDatasetAsResource (Outer Resource with fallback resource)', async () => {
        const resource = await api.get3DDatasetAsResource( target_id );
        resource.setFallbackResource( URLResource.getBaseResource() );
        const outerResource = resource.safeResolveResource( "https://opentiles.mapray.com/3d/plane/scene.gltf" );
        const outerGLTF = await outerResource.loadAsJson();
        expect( outerGLTF.buffers[0].byteLength ).toBe( 1374396 );
    });

    test( '3D Test get3DDatasetScene', async () => {
        // get3DDatasetScene
        const scene = await api.get3DDatasetScene( target_id );
        // check
        expect( scene.entity_list[0].ref_model ).toBe( target_id );
    });

    test( '3D Test update3DDataset', async () => {
        // update3DDataset
        const dataset = await api.update3DDataset( target_id, 'test3d update', 'test3d desc update', { 
            path: '/test.gltf',
            x: 10,
            y: 20,
            z: 30,
            extensions: {"shadeless": true}
        });
        // check
        expect( dataset.name ).toBe( 'test3d update' );
        expect( dataset.transform.position[0] ).toBe( 10 );
    });

    test( '3D Test updated_at query follows dataset update', async () => {
        const resource = await api.get3DDatasetAsResource( target_id );
        const dataset = await resource.load();
        // 直前の update3DDataset で updated_at が進んでいること
        expect( new Date( dataset.updated_at ).getTime() )
            .toBeGreaterThan( new Date( "2020-01-01T00:00:00Z" ).getTime() );

        await resource.resolveResource( dataset.url ).loadAsJson();
        expect( findRequestedUrl( dataset.url ) )
            .toBe( dataset.url + "?" + expectedUpdatedAtQuery( dataset.updated_at ) );
    });

    test( '3D Test get3DDataset', async () => {
        // load3DDataset( get3DDataset )
        const dataset = await api.get3DDataset( target_id );
        // check
        expect( dataset.name ).toBe( 'test3d update' );
    });

    test( '3D Test delete3DDataset', async () => {
        // delete3DDataset
        const dataset = await api.delete3DDataset( target_id );
        // check deleted
        const datasets_list = await api.load3DDatasets( 1, 100 );
        const found_id = datasets_list.findIndex( el => el._id == target_id );
        expect( found_id ).toBe( -1 );
    });
});


// PointCloud All（ダミー JSON でモック。実バイナリは使わない）
describeSequence.each( api_list ) ( 'PointCloud Sequence Test', ( api )=> {
    // console.log( 'api: ', api._option.version );

    // PointCloud
    test( 'PointCloud Test loadPointCloudDatasets', async () => {
        // loadPointCloudDatasets( getPointCloudDatasets )
        const datasets_list = await api.getPointCloudDatasets( 1, 10 );

        target_id = -1;
        if ( datasets_list.length > 0 ) {
            target_id = datasets_list[0].id;
        }
    });

    test( 'PointCloud Test count', async () => {
        // countPointCloudDatasets
        const result = await api.countPointCloudDatasets();
        // check
        expect( result.count ).toBeGreaterThan( 0 );
    });

    test( 'PointCloud Test loadPointCloudDataset', async () => {
        if ( target_id === -1 ) return;
        // loadPointCloudDataset(getPointCloudDataset)
        const dataset = await api.getPointCloudDataset( target_id );
        // check
        expect( dataset.id ).toBe( target_id );
    });

    test( 'PointCloud Test getPointCloudDatasetAsResource', async () => {
        if ( target_id === -1 ) return;
        // getPointCloudDatasetAsResource
        const resource = await api.getPointCloudDatasetAsResource( target_id );
        // check
        expect( resource._datasetId ).toBe( target_id ) ;
    });

});


// Scene（モック。ダミーは cloudapi_mock_data.json の scenes）
describe.each( api_list )( 'Scene', ( api ) => {

    test( 'Scene Test getSceneAsResource (scene_file)', async () => {
        const resource = api.getSceneAsResource( 'mock-scene-1' );
        const scene = await resource.load();
        // シーンのメタデータではなくシーンファイルが返り、position が反映されている
        expect( scene.model_register ).toBeDefined();
        expect( scene.position ).toEqual( [ 1, 2, 3 ] );
    });

    test( 'Scene Test getSceneAsResource (updated_at query)', async () => {
        const resource = api.getSceneAsResource( 'mock-scene-1' );
        const scene = await resource.load();

        const link = scene.model_register[ 'model-1' ].link;
        await resource.resolveResource( link ).loadAsJson();

        expect( findRequestedUrl( link ) )
            .toBe( link + "?" + expectedUpdatedAtQuery( '2020-03-01T00:00:00Z' ) );
    });

});


// クエリ文字列の組み立て
describe( 'HTTP query', () => {

    const target_url = "https://mock.mapray.local/3d/mock-3d-1.gltf";

    test( 'no query', async () => {
        await HTTP.get( target_url );
        expect( findRequestedUrl( "mock-3d-1.gltf" ) ).toBe( target_url );
    });

    test( 'query values are percent encoded', async () => {
        await HTTP.get( target_url, { updated_at: "2020-01-01T00:00:00.000Z" } );
        expect( findRequestedUrl( "mock-3d-1.gltf" ) )
            .toBe( target_url + "?updated_at=2020-01-01T00%3A00%3A00.000Z" );
    });

    test( 'query is appended with & when the url already has one', async () => {
        await HTTP.get( target_url + "?v=1", { updated_at: "2020 01 01" } );
        expect( findRequestedUrl( "?v=1" ) )
            .toBe( target_url + "?v=1&updated_at=2020%2001%2001" );
    });

    test( 'query is inserted before the fragment', async () => {
        await HTTP.get( target_url + "#frag", { updated_at: "2020-01-01T00:00:00.000Z" } );
        expect( findRequestedUrl( "#frag" ) )
            .toBe( target_url + "?updated_at=2020-01-01T00%3A00%3A00.000Z#frag" );
    });

    test( 'a ? inside the fragment is not mistaken for an existing query', async () => {
        await HTTP.get( target_url + "#frag?v=1", { updated_at: "x" } );
        expect( findRequestedUrl( "#frag?v=1" ) )
            .toBe( target_url + "?updated_at=x#frag?v=1" );
    });

});


// Tileset（モック。ダミーは cloudapi_mock_data.json の tilesetdatasets）
describeSequence.each( api_list ) ( 'Tileset Sequence Test', ( api )=> {
    const tileset_id = "mock-tileset-1";

    test( 'Tileset Test loadTilesetDatasets', async () => {
        const promise = () => api.loadTilesetDatasets( 1, 100 );
        if( api.version === 'v1' ) {
            await expect( promise() ).rejects.toThrow();
        }
        else {
            const datasets_list = await promise();
            expect( datasets_list.findIndex( el => el._id == tileset_id ) ).toBeGreaterThan(-1);
        }
    });

    test( 'Tileset Test count', async () => {
        const promise = () => api.countTilesetDatasets();
        if( api.version === 'v1' ) {
            await expect( promise() ).rejects.toThrow();
        }
        else {
            const result = await promise();
            expect( result.count ).toBeGreaterThan( 0 );
        }
    });

    test( 'Tileset Test loadTilesetDataset', async () => {
        // loadTilesetDataset( getTilesetDataset )
        const promise = () => api.loadTilesetDataset( tileset_id );
        if( api.version === 'v1' ) {
            await expect( promise() ).rejects.toThrow();
        }
        else {
            const dataset = await promise();
            expect( dataset._id ).toBe( tileset_id );
            expect( dataset.getCsMap() ).toBeDefined();
        }
    });

    test( 'Tileset Test getTilesetDatasetAsResource', async () => {
        const promise = () => api.getTilesetDatasetAsResource( tileset_id );
        const resource = await promise();
        expect( resource._datasetId ).toBe( tileset_id ) ;
    });

    test( 'Tileset Test getTilesetDataset', async () => {
        const promise = () => api.getTilesetDataset( tileset_id );
        if( api.version === 'v1' ) {
            await expect( promise() ).rejects.toThrow();
        }
        else {
            // check
            const dataset = await promise();
            expect( dataset.name ).toBe( 'test tileset name' );
        }
    });

});


const GLTF_DATA = {
    "asset":{
        "generator":"Khronos glTF Blender I/O v3.5.30",
        "version":"2.0"
    },
    "scene":0,
    "scenes":[
        {
            "name":"Scene",
            "nodes":[
                0
            ]
        }
    ],
    "nodes":[
        {
            "mesh":0,
            "name":"Cube"
        }
    ],
    "materials":[
        {
            "doubleSided":true,
            "name":"Material",
            "pbrMetallicRoughness":{
                "baseColorFactor":[
                    0.800000011920929,
                    0.800000011920929,
                    0.800000011920929,
                    1
                ],
                "metallicFactor":0,
                "roughnessFactor":0.5
            }
        }
    ],
    "meshes":[
        {
            "name":"Cube",
            "primitives":[
                {
                    "attributes":{
                        "POSITION":0,
                        "TEXCOORD_0":1,
                        "NORMAL":2
                    },
                    "indices":3,
                    "material":0
                }
            ]
        }
    ],
    "accessors":[
        {
            "bufferView":0,
            "componentType":5126,
            "count":24,
            "max":[
                1,
                1,
                1
            ],
            "min":[
                -1,
                -1,
                -1
            ],
            "type":"VEC3"
        },
        {
            "bufferView":1,
            "componentType":5126,
            "count":24,
            "type":"VEC2"
        },
        {
            "bufferView":2,
            "componentType":5126,
            "count":24,
            "type":"VEC3"
        },
        {
            "bufferView":3,
            "componentType":5123,
            "count":36,
            "type":"SCALAR"
        }
    ],
    "bufferViews":[
        {
            "buffer":0,
            "byteLength":288,
            "byteOffset":0,
            "target":34962
        },
        {
            "buffer":0,
            "byteLength":192,
            "byteOffset":288,
            "target":34962
        },
        {
            "buffer":0,
            "byteLength":288,
            "byteOffset":480,
            "target":34962
        },
        {
            "buffer":0,
            "byteLength":72,
            "byteOffset":768,
            "target":34963
        }
    ],
    "buffers":[
        {
            "byteLength":840,
            "uri":"data:application/octet-stream;base64,AACAPwAAgD8AAIC/AACAPwAAgD8AAIC/AACAPwAAgD8AAIC/AACAPwAAgL8AAIC/AACAPwAAgL8AAIC/AACAPwAAgL8AAIC/AACAPwAAgD8AAIA/AACAPwAAgD8AAIA/AACAPwAAgD8AAIA/AACAPwAAgL8AAIA/AACAPwAAgL8AAIA/AACAPwAAgL8AAIA/AACAvwAAgD8AAIC/AACAvwAAgD8AAIC/AACAvwAAgD8AAIC/AACAvwAAgL8AAIC/AACAvwAAgL8AAIC/AACAvwAAgL8AAIC/AACAvwAAgD8AAIA/AACAvwAAgD8AAIA/AACAvwAAgD8AAIA/AACAvwAAgL8AAIA/AACAvwAAgL8AAIA/AACAvwAAgL8AAIA/AAAgPwAAAD8AACA/AAAAPwAAID8AAAA/AADAPgAAAD8AAMA+AAAAPwAAwD4AAAA/AAAgPwAAgD4AACA/AACAPgAAID8AAIA+AADAPgAAgD4AAMA+AACAPgAAwD4AAIA+AAAgPwAAQD8AACA/AABAPwAAYD8AAAA/AAAAPgAAAD8AAMA+AABAPwAAwD4AAEA/AAAgPwAAAAAAACA/AACAPwAAYD8AAIA+AAAAPgAAgD4AAMA+AAAAAAAAwD4AAIA/AAAAAAAAAAAAAIC/AAAAAAAAgD8AAACAAACAPwAAAAAAAACAAAAAAAAAgL8AAACAAAAAAAAAAAAAAIC/AACAPwAAAAAAAACAAAAAAAAAAAAAAIA/AAAAAAAAgD8AAACAAACAPwAAAAAAAACAAAAAAAAAgL8AAACAAAAAAAAAAAAAAIA/AACAPwAAAAAAAACAAACAvwAAAAAAAACAAAAAAAAAAAAAAIC/AAAAAAAAgD8AAACAAAAAAAAAgL8AAACAAACAvwAAAAAAAACAAAAAAAAAAAAAAIC/AAAAAAAAAAAAAIA/AACAvwAAAAAAAACAAAAAAAAAgD8AAACAAAAAAAAAgL8AAACAAAAAAAAAAAAAAIA/AACAvwAAAAAAAACAAQAOABQAAQAUAAcACgAGABIACgASABYAFwATAAwAFwAMABAADwADAAkADwAJABUABQACAAgABQAIAAsAEQANAAAAEQAAAAQA"
        }
    ]
};


describe( 'Trusted URL', () => {
    const api = new CloudApiV2( { token: "mock-api-key", tokenType: CloudApi.TokenType.API_KEY } );

    test.each( [
        "https://cloud.mapray.com/a",
        "https://api.mapray.com/3d/a.gltf",
        "https://tiles.mapray.com/dem/info.json",
    ] )( 'accepts %s', url => {
        expect( api.isTrustedUrl( url ) ).toBe( true );
        expect( api.getSceneAsResource( "mock-scene-1" ).resolveResourceSupported( url ) ).toBe( true );
    } );

    test.each( [
        "https://cloud.mapray.com.attacker.example/a",
        "https://cloud.mapray.com@attacker.example/a",
        "http://cloud.mapray.com/a",
        "https://attacker.example/?https://cloud.mapray.com",
        "relative/a.gltf",
    ] )( 'rejects %s', url => {
        expect( api.isTrustedUrl( url ) ).toBe( false );
        expect( api.getSceneAsResource( "mock-scene-1" ).resolveResourceSupported( url ) ).toBe( false );
    } );

    test( 'allowedPaths are matched by origin and directory', () => {
        const custom = new CloudApiV2( {
            basePath: "https://cloud.dev.example",
            token: "mock-api-key",
            tokenType: CloudApi.TokenType.API_KEY,
            allowedPaths: [ "https://api.dev.example", "https://tiles.dev.example/dem/" ],
        } );
        expect( custom.isTrustedUrl( "https://cloud.dev.example/datasets/v2" ) ).toBe( true );
        expect( custom.isTrustedUrl( "https://api.dev.example/3d/a.gltf" ) ).toBe( true );
        expect( custom.isTrustedUrl( "https://tiles.dev.example/dem/0/0/0.bin" ) ).toBe( true );
        expect( custom.isTrustedUrl( "https://api.dev.example.attacker.example/a" ) ).toBe( false );
        expect( custom.isTrustedUrl( "https://tiles.dev.example/dem-other/a" ) ).toBe( false );
        expect( custom.isTrustedUrl( "https://tiles.dev.example/image/a" ) ).toBe( false );
        expect( custom.isTrustedUrl( "https://cloud.mapray.com/a" ) ).toBe( false );
    } );

    test( 'token is sent only to trusted URLs without following redirects', async () => {
        const calls = [];
        const orig = global.fetch;
        global.fetch = ( url, options ) => {
            calls.push( options );
            return orig( url, options );
        };
        try {
            const resource = api.getSceneAsResource( "mock-scene-1" );
            await resource.resolveResource( "https://api.mapray.com/3d/a.gltf" ).load();
            await resource.resolveResource( "https://cloud.mapray.com.attacker.example/a.gltf" ).load();
        }
        finally {
            global.fetch = orig;
        }
        expect( calls[0].headers.get( "x-api-key" ) ).toBe( "mock-api-key" );
        expect( calls[0].redirect ).toBe( "error" );
        expect( calls[1].headers.get( "x-api-key" ) ).toBeNull();
        expect( calls[1].headers.get( "x-mapray-js-version" ) ).toBeNull();
        expect( calls[1].redirect ).toBeUndefined();
    } );
} );


describe( 'ApiUrlResource sub-resource URL filter', () => {
    const api = new CloudApiV2( { token: "mock-api-key", tokenType: CloudApi.TokenType.API_KEY } );
    const TRUSTED = "https://api.mapray.com/3d/a.json";
    const UNTRUSTED = "https://attacker.example/a.json";

    const LOADERS = [
        [ "loadSubResource", ( resource, url ) => resource.loadSubResource( url, { type: Resource.Type.JSON } ) ],
        [ "loadSubResourceAsJson", ( resource, url ) => resource.loadSubResourceAsJson( url ) ],
        [ "loadSubResourceAsBinary", ( resource, url ) => resource.loadSubResourceAsBinary( url ) ],
        [ "loadSubResourceAsText", ( resource, url ) => resource.loadSubResourceAsText( url ) ],
    ];

    /** SceneResource.resolveResource() が返す ApiUrlResource (フィルタは isTrustedUrl) */
    function createApiUrlResource() {
        return api.getSceneAsResource( "mock-scene-1" ).resolveResource( "https://api.mapray.com/3d/scene.gltf" );
    }

    async function withFetchSpy( body ) {
        const orig = global.fetch;
        const spy = jest.fn( async () => new Response( "{}", { status: 200 } ) );
        global.fetch = spy;
        try {
            await body();
        }
        finally {
            global.fetch = orig;
        }
        return spy.mock.calls.map( call => call[0] );
    }

    test.each( LOADERS )( '%s rejects an untrusted URL without requesting it', async ( _name, load ) => {
        const resource = createApiUrlResource();
        const urls = await withFetchSpy( async () => {
            await expect( load( resource, UNTRUSTED ) ).rejects.toThrow();
        } );
        expect( urls ).toEqual( [] );
    } );

    test.each( LOADERS )( '%s requests a trusted URL', async ( _name, load ) => {
        const resource = createApiUrlResource();
        const urls = await withFetchSpy( async () => {
            await load( resource, TRUSTED );
        } );
        expect( urls ).toEqual( [ TRUSTED ] );
    } );

    // glTF の buffer / image の URI と同じ形。基準は SceneLoader が glTF を読むときの base_resource と同じ深さに置く
    const MODEL_URL = "https://api.mapray.com/3d/scene/model/model.gltf";
    const DATA_URI = "data:application/octet-stream;base64,AAEC";

    test.each( [
        [ "a plain relative path", "buffer.bin", "https://api.mapray.com/3d/scene/model/buffer.bin" ],
        [ "a dot relative path", "./buffer.bin", "https://api.mapray.com/3d/scene/model/./buffer.bin" ],
        [ "a parent relative path that stays on the trusted host", "../buffer.bin", "https://api.mapray.com/3d/scene/model/../buffer.bin" ],
        [ "a host relative path on the trusted host", "/3d/buffer.bin", "https://api.mapray.com/3d/buffer.bin" ],
        [ "a data URI", DATA_URI, DATA_URI ],
        [ "an absolute URL on the trusted host", "https://api.mapray.com/3d/other/x.bin", "https://api.mapray.com/3d/other/x.bin" ],
    ] )( 'loadSubResource requests %s', async ( _label, uri, expected ) => {
        const resource = api.getSceneAsResource( "mock-scene-1" ).resolveResource( MODEL_URL );
        const urls = await withFetchSpy( async () => {
            await resource.loadSubResource( uri, { type: Resource.Type.BINARY } );
        } );
        expect( urls ).toEqual( [ expected ] );
    } );

    test( 'loadSubResource rejects an absolute URL on another host without requesting it', async () => {
        const resource = api.getSceneAsResource( "mock-scene-1" ).resolveResource( MODEL_URL );
        const urls = await withFetchSpy( async () => {
            await expect( resource.loadSubResource( "https://attacker.example/x.bin", { type: Resource.Type.BINARY } ) ).rejects.toThrow();
        } );
        expect( urls ).toEqual( [] );
    } );

    test( 'setFilter replaces the trusted URL check', async () => {
        const resource = createApiUrlResource();
        resource.setFilter( () => false );
        const urls = await withFetchSpy( async () => {
            await expect( resource.loadSubResourceAsJson( TRUSTED ) ).rejects.toThrow();
            await resource.loadSubResourceAsJson( "sub/a.json" );
        } );
        expect( urls ).toEqual( [ "https://api.mapray.com/3d/sub/a.json" ] );
    } );
} );


describe( 'DefaultDemResource', () => {
    const api = new CloudApiV2( { token: "mock-api-key", tokenType: CloudApi.TokenType.API_KEY } );

    async function loadWith( createResponse ) {
        const orig = global.fetch;
        global.fetch = () => Promise.resolve( createResponse() );
        try {
            return await api.getDefaultDemAsResource().load();
        }
        finally {
            global.fetch = orig;
        }
    }

    const jsonError = ( status, body ) => () => new Response( JSON.stringify( body ), {
        status,
        headers: { "Content-Type": "application/json" },
    } );
    const htmlError = status => () => new Response( "<html></html>", {
        status,
        headers: { "Content-Type": "text/html" },
    } );

    test( 'returns info.json', async () => {
        const info = await loadWith( () => new Response( JSON.stringify( { version: "1.0" } ), { status: 200 } ) );
        expect( info ).toEqual( { version: "1.0" } );
    } );

    test.each( [
        [ "JSON", jsonError( 404, { code: 106, error: "not found" } ) ],
        [ "HTML", htmlError( 404 ) ],
    ] )( 'falls back to the built-in info on 404 with a %s body', async ( _, createResponse ) => {
        const info = await loadWith( createResponse );
        expect( info.version ).toBe( "0.0" );
    } );

    test( 'propagates errors other than 404', async () => {
        await expect( loadWith( jsonError( 401, { code: 109, error: "invalid api key" } ) ) )
            .rejects.toMatchObject( { code: 109 } );
    } );

    test( 'keeps the response of an error whose body is not JSON', async () => {
        await expect( loadWith( htmlError( 503 ) ) )
            .rejects.toMatchObject( { response: { status: 503 } } );
    } );
} );
