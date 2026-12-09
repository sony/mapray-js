# Kenney "Animated Characters Protagonists" (CC0、https://kenney.nl/assets/animated-characters-protagonists) から、
# 走者のモデルを 1 つの glb にまとめる。アニメーションは "run" と "idle"、見た目は skaterMaleA のスキン。
#
#   Blender -b --factory-startup --python make-runner.py -- <パックのフォルダ> runner.glb
#
# 出力: runner.glb (+Y 上、身長 約 3.8 の元の寸法のまま。ページ側で縮める)
import bpy, sys, os

src, out = sys.argv[sys.argv.index( "--" ) + 1:][:2]
bpy.ops.wm.read_factory_settings( use_empty=True )

bpy.ops.import_scene.fbx( filepath=os.path.join( src, "Model", "characterMedium.fbx" ) )
rig = bpy.data.objects["Root"]

# アニメーションの FBX はそれぞれ自分の骨格ごと読み込まれる。その骨格の初期姿勢はモデルと違う (腕の角度など) ので、
# 骨の回転の値をそのまま移すと T ポーズ寄りに崩れる。骨ごとに姿勢を写す拘束を付けて、見た目の姿勢をモデルの骨格へ焼き込む
rig.animation_data_create()
for name in [ "run", "idle" ]:
    before = set( bpy.data.objects.keys() )
    bpy.ops.import_scene.fbx( filepath=os.path.join( src, "Animations", name + ".fbx" ) )
    source = next( bpy.data.objects[n] for n in set( bpy.data.objects.keys() ) - before if bpy.data.objects[n].type == "ARMATURE" )
    source.animation_data.action = next( a for a in bpy.data.actions if a.name.endswith( "|" + name.capitalize() ) )
    # Blender 4.4 の action はスロットを選ばないと動かない
    source.animation_data.action_slot = source.animation_data.action.slots[0]
    # 各 FBX の最初のフレームは T ポーズ (骨格の初期姿勢) なので、ループに入れない
    start, end = int( source.animation_data.action.frame_range[0] ) + 1, int( source.animation_data.action.frame_range[1] )
    for bone in rig.pose.bones:
        if bone.name in source.pose.bones:
            constraint = bone.constraints.new( "COPY_TRANSFORMS" )
            constraint.target, constraint.subtarget = source, bone.name
    bpy.context.view_layer.objects.active = rig
    rig.select_set( True )
    bpy.ops.object.mode_set( mode="POSE" )
    bpy.ops.pose.select_all( action="SELECT" )
    bpy.ops.nla.bake( frame_start=start, frame_end=end, visual_keying=True, clear_constraints=True, bake_types={ "POSE" } )
    bpy.ops.object.mode_set( mode="OBJECT" )
    action = rig.animation_data.action
    action.name = name
    rig.animation_data.action = None
    track = rig.animation_data.nla_tracks.new()
    track.name = name
    track.strips.new( name, start, action )
    for obj_name in set( bpy.data.objects.keys() ) - before:
        bpy.data.objects.remove( bpy.data.objects[obj_name], do_unlink=True )

material = bpy.data.materials["skin"]
material.use_nodes = True
nodes = material.node_tree.nodes
bsdf = next( n for n in nodes if n.type == "BSDF_PRINCIPLED" )
tex = nodes.new( "ShaderNodeTexImage" )
tex.image = bpy.data.images.load( os.path.join( src, "Skins", "skaterMaleA.png" ) )
material.node_tree.links.new( tex.outputs["Color"], bsdf.inputs["Base Color"] )
# FBX の材質はアルファ 0 で読み込まれ、そのままだと glTF の MASK で全部切り抜かれて見えなくなる
bsdf.inputs["Alpha"].default_value = 1.0
material.blend_method = "OPAQUE"
# FBX の頂点色 (白) は 2 組あり、glTF に COLOR_1 として出ると読み手が警告を出すので消す
mesh = bpy.data.objects["characterMedium"].data
for attribute in list( mesh.color_attributes ):
    mesh.color_attributes.remove( attribute )

bpy.ops.export_scene.gltf( filepath=out, export_format="GLB", export_animation_mode="NLA_TRACKS", export_extras=False )
print( "wrote", out )
