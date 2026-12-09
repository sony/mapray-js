// 実行はされず、api_typing_tests.js が tsc で型定義だけからコンパイルが通ることを確認する。
// WebGL2 でアプリが PointCloudMaterial を継承する書き方 (browser-test の point-cloud/app-material と同じ上書き) が型定義だけで書ける。

import mapray from "../../dist/es/@types/mapray";


/** 上書きするメソッドと、その中で使う protected のメンバ・値を送るメソッド。 */
export class AppPointCloudMaterial extends mapray.PointCloudMaterial {

    private readonly _texture: WebGLTexture | null;

    constructor( viewer: mapray.Viewer )
    {
        super( viewer, {} );
        this.registerUniform( { name: "u_strength", type: "float", initialValue: 0.5 } );
        this._texture = this.glenv.context.createTexture();
    }

    override getShaderId( stage: mapray.RenderStage, box: mapray.PointCloud.Box ): string
    {
        return `${super.getShaderId( stage, box )}-app`;
    }

    override populateShaderHooks( stage: mapray.RenderStage, box: mapray.PointCloud.Box ): mapray.Material.ShaderHookOption[]
    {
        const hooks = super.populateShaderHooks( stage, box );
        if ( stage.getRenderTarget() === mapray.RenderStage.RenderTarget.SCENE ) {
            hooks.push( { name: "app", fs_decl: "uniform float u_strength;" } );
        }
        return hooks;
    }

    override setParameters( stage: mapray.RenderStage, box: mapray.PointCloud.Box ): void
    {
        super.setParameters( stage, box );
        this.setFloat( "u_strength", 0.5 );
        if ( this._texture ) {
            this.bindTexture2D( 3, this._texture );
        }
    }

    override setDebugBoundsParameter( stage: mapray.RenderStage, obj_to_clip: mapray.Matrix, center: mapray.Vector3, scale?: number ): boolean
    {
        return super.setDebugBoundsParameter( stage, obj_to_clip, center, scale );
    }

    override updatePointCloudMaterial( stage: mapray.RenderStage, box: mapray.PointCloud.Box ): void
    {
        const id = this.getShaderId( stage, box );
        if ( !this.isShaderAvailable( id ) ) {
            super.updatePointCloudMaterial( stage, box );
            return;
        }
        this.useShader( id );
    }

}


/** 継承したマテリアルを点群に設定し、受け取る。 */
export function attach( viewer: mapray.Viewer, point_cloud: mapray.PointCloud ): mapray.PointCloudMaterial
{
    point_cloud.setMaterial( new AppPointCloudMaterial( viewer ) );
    return point_cloud.getMaterial();
}
