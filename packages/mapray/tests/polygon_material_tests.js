import { createGLStub } from "./mocks/webgl2-stub.cjs";
import { createGLEnvStub } from "./mocks/glenv-stub.js";
import PolygonMaterial from "../dist/es/PolygonMaterial";
import RenderStage from "../dist/es/RenderStage";
import Entity from "../dist/es/Entity";
import GeoMath from "../dist/es/GeoMath";


test.each( [
    [ "scene", RenderStage.RenderTarget.SCENE ],
    [ "pick",  RenderStage.RenderTarget.RID ],
] )( "a baked polygon in the %s stage sends the stage's pixel step, the one lines send", ( _name, target ) => {
    const material = new PolygonMaterial( createGLEnvStub( createGLStub() ) );
    const sent = {};
    material.sendUniforms = ( _format, values ) => Object.assign( sent, values );
    material.setObjToClip = () => {};
    material.setObjToView = () => {};
    material.bindDepthTexture = () => {};
    const stage = {
        pixel_step: 0.00123,
        getRenderTarget: () => target,
        viewer: { camera: { createRenderInfo: () => ( { pixel_step: 0.00456 } ) } },
    };
    const primitive = {
        rid: 1,
        transform: GeoMath.setIdentity( GeoMath.createMatrix() ),
        properties: { render_type: Entity.RenderType.BAKE },
    };

    material.setParameters( stage, primitive );

    expect( sent.u_pixel_step ).toBe( 0.00123 );
} );
