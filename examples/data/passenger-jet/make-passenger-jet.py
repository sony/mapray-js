# 旅客機の .blend (CC0、https://opengameart.org/content/jet-airplane) から、航空会社の塗装を外して PBR の材質を付けた glb を書き出す。
# 車輪と車輪の扉は別のノード ("Front Gear", "Rear Gear", "Front Gear Panel", "Rear Rear Panels") のまま残す。
#
#   Blender -b --disable-autoexec passengerjet_gear_down.blend --python make-passenger-jet.py -- passenger_jet.glb
#
# 出力: passenger_jet.glb (全長 約 40 m、+Y 上、+X 機首)
import bpy, sys

out = sys.argv[sys.argv.index( "--" ) + 1]

# 元のモデルは実機 (全長 39.5 m) の約半分の寸法
SCALE = 2.0


def pbr( name, color, metallic, roughness, coat=0.0, coat_roughness=0.03 ):
    m = bpy.data.materials.get( name ) or bpy.data.materials.new( name )
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    bsdf = nt.nodes.new( "ShaderNodeBsdfPrincipled" )
    nt.links.new( bsdf.outputs["BSDF"], nt.nodes.new( "ShaderNodeOutputMaterial" ).inputs["Surface"] )
    bsdf.inputs["Base Color"].default_value = ( *color, 1.0 )
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    # Blender の Coat は glTF の KHR_materials_clearcoat として書き出される
    bsdf.inputs["Coat Weight"].default_value = coat
    bsdf.inputs["Coat Roughness"].default_value = coat_roughness
    return m


# 塗装は白、エンジンのカバーは明るい灰色。どちらもクリアコートで空を映す。内側と光る部分は金属
pbr( "Livery", ( 0.85, 0.86, 0.88 ), 0.0, 0.12, coat=1.0 )
pbr( "Engine", ( 0.75, 0.76, 0.78 ), 0.0, 0.15, coat=1.0 )
pbr( "EngineInterior", ( 0.05, 0.05, 0.06 ), 0.6, 0.5 )
pbr( "EngineShiny", ( 0.9, 0.9, 0.92 ), 1.0, 0.08 )
for image in list( bpy.data.images ):
    bpy.data.images.remove( image )

for obj in bpy.data.objects:
    if obj.parent is None:
        obj.location = obj.location * SCALE
        obj.scale = obj.scale * SCALE

bpy.ops.export_scene.gltf( filepath=out, export_format="GLB", export_apply=True, export_extras=False )
print( "wrote", out )
