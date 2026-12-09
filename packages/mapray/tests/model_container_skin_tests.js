import fs from "node:fs";
import path from "node:path";
import ModelContainer from "../dist/es/ModelContainer";
import ResourceCache from "../dist/es/ResourceCache";
import Context from "../dist/es/gltf/Context";
import { readInverseBindMatrices } from "../dist/es/gltf/readFloatAccessor";
import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";


test( "ModelContainer uses the closest joint below a non-joint skeleton root", async () => {
    const filename = path.resolve( __dirname, "../../../test-data/scene-graph/skin-strip.gltf" );
    const gltf = JSON.parse( fs.readFileSync( filename, "utf8" ) );
    gltf.nodes[1].translation = [2, 0, 0];
    gltf.nodes.push( { translation: [30, 0, 0], children: [1] } );
    gltf.scenes[0].nodes = [0, 3];
    gltf.skins[0] = { skeleton: 3, joints: [2, 1] };

    const content = await new Context( gltf, {} ).load();
    const scene = {
        glenv: createGLEnvStub( createGLStub() ),
        viewer: {},
        pbr_quality: "full",
        resource_cache: new ResourceCache(),
        log: () => {},
    };
    const [primitive] = new ModelContainer( scene, content ).createPrimitives();

    expect( Array.from( primitive.transform ).slice( 12, 15 ) ).toEqual( [32, 0, 0] );
} );


test( "inverse bind matrix loading rejects a non-packed stride", () => {
    const skin = {
        joints: [0, 1],
        inverse_bind_matrices: {
            componentType: 5126,
            count: 2,
            byteOffset: 0,
            bufferView: {
                byteOffset: 0,
                byteStride: 68,
                buffer: { binary: new ArrayBuffer( 132 ) },
            },
        },
    };

    expect( readInverseBindMatrices( skin ) ).toBeNull();
} );
