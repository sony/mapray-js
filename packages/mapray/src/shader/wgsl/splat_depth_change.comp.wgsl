@compute @workgroup_size(8, 8)
fn main( @builtin(global_invocation_id) id : vec3<u32> )
{
    let size = textureDimensions( u_depth );
    if ( id.x >= size.x || id.y >= size.y ) {
        return;
    }
    let i = id.y * size.x + id.x;
    let depth = textureLoad( u_depth, vec2<i32>( id.xy ), 0 );
    if ( depth != u_last_depth[i] ) {
        u_last_depth[i] = depth;
        atomicStore( &u_changed[0], 1u );
    }
}
