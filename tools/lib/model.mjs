// Converts an exported character or weapon FBX into a compact GLB for the viewer:
// one clean skeleton, indexed geometry, only the vertex data the viewer uses, plus smoothed
// normals for the outline pass. Materials are written by name only; the viewer builds its own
// toon materials from the game's material settings.
import { THREE, readFbx, exportGlb } from './three-node.mjs';

// FBXLoader creates one copy of every bone per skinned mesh and nests the copies under the
// first one. Rebind every mesh to the first copy (same world transform) and drop the rest.
function dedupeBones( root ) {

	const canonical = new Map();
	root.traverse( ( o ) => {

		if ( o.isBone && ! canonical.has( o.name ) ) canonical.set( o.name, o );

	} );
	root.updateMatrixWorld( true );

	let maxError = 0;
	root.traverse( ( o ) => {

		if ( ! o.isSkinnedMesh ) return;
		const old = o.skeleton;
		const bones = old.bones.map( ( b ) => {

			const c = canonical.get( b.name );
			const e1 = b.matrixWorld.elements, e2 = c.matrixWorld.elements;
			for ( let i = 0; i < 16; i ++ ) maxError = Math.max( maxError, Math.abs( e1[ i ] - e2[ i ] ) );
			return c;

		} );
		o.bind( new THREE.Skeleton( bones, old.boneInverses.map( ( m ) => m.clone() ) ), o.bindMatrix.clone() );

	} );

	const duplicates = [];
	root.traverse( ( o ) => {

		if ( o.isBone && canonical.get( o.name ) !== o ) duplicates.push( o );

	} );
	for ( const d of duplicates ) d.removeFromParent();
	if ( maxError > 1e-5 ) throw new Error( `bone copies differ by ${maxError}` );
	return canonical;

}

// Like BufferGeometryUtils.mergeVertices, but morph target deltas are part of the vertex key,
// so vertices that only differ in a blend shape are never merged.
function mergeVertices( geometry ) {

	const attrs = Object.entries( geometry.attributes );
	const morphs = Object.entries( geometry.morphAttributes ).flatMap( ( [ , list ] ) => list );
	const all = [ ...attrs.map( ( [ , a ] ) => a ), ...morphs ];
	const count = geometry.attributes.position.count;
	const key = new Map();
	const source = [];
	const index = new Uint32Array( count );
	for ( let i = 0; i < count; i ++ ) {

		let h = '';
		for ( const a of all ) {

			for ( let k = 0; k < a.itemSize; k ++ ) h += Math.round( a.array[ i * a.itemSize + k ] * 1e6 ) + ',';

		}
		let v = key.get( h );
		if ( v === undefined ) {

			v = source.length;
			key.set( h, v );
			source.push( i );

		}
		index[ i ] = v;

	}

	const remap = ( a ) => {

		const Ctor = a.array.constructor;
		const out = new Ctor( source.length * a.itemSize );
		for ( let j = 0; j < source.length; j ++ ) {

			for ( let k = 0; k < a.itemSize; k ++ ) out[ j * a.itemSize + k ] = a.array[ source[ j ] * a.itemSize + k ];

		}
		return new THREE.BufferAttribute( out, a.itemSize, a.normalized );

	};

	const result = new THREE.BufferGeometry();
	for ( const [ name, a ] of attrs ) result.setAttribute( name, remap( a ) );
	for ( const [ name, list ] of Object.entries( geometry.morphAttributes ) ) result.morphAttributes[ name ] = list.map( ( a ) => {

		const r = remap( a );
		r.name = a.name;
		return r;

	} );
	result.morphTargetsRelative = geometry.morphTargetsRelative;
	result.setIndex( new THREE.BufferAttribute( source.length > 65535 ? index : new Uint16Array( index ), 1 ) );
	for ( const g of geometry.groups ) result.addGroup( g.start, g.count, g.materialIndex );
	return result;

}

// Average the normals of all vertices at the same position: the outline pass pushes vertices
// along these, so split (hard-edge) normals do not open gaps in the outline.
function smoothNormals( geometry ) {

	const pos = geometry.attributes.position, nrm = geometry.attributes.normal;
	const groups = new Map();
	const keys = new Array( pos.count );
	for ( let i = 0; i < pos.count; i ++ ) {

		const k = `${Math.round( pos.getX( i ) * 1e5 )},${Math.round( pos.getY( i ) * 1e5 )},${Math.round( pos.getZ( i ) * 1e5 )}`;
		keys[ i ] = k;
		let s = groups.get( k );
		if ( ! s ) groups.set( k, s = [ 0, 0, 0 ] );
		s[ 0 ] += nrm.getX( i );
		s[ 1 ] += nrm.getY( i );
		s[ 2 ] += nrm.getZ( i );

	}
	const out = new Int8Array( pos.count * 3 );
	for ( let i = 0; i < pos.count; i ++ ) {

		const s = groups.get( keys[ i ] );
		let len = Math.hypot( s[ 0 ], s[ 1 ], s[ 2 ] );
		let x = s[ 0 ], y = s[ 1 ], z = s[ 2 ];
		if ( len < 1e-6 ) {

			x = nrm.getX( i ); y = nrm.getY( i ); z = nrm.getZ( i ); len = Math.hypot( x, y, z ) || 1;

		}
		out[ i * 3 ] = Math.round( x / len * 127 );
		out[ i * 3 + 1 ] = Math.round( y / len * 127 );
		out[ i * 3 + 2 ] = Math.round( z / len * 127 );

	}
	geometry.setAttribute( 'smoothNormal', new THREE.BufferAttribute( out, 3, true ) );

}

function toUnorm8( attribute ) {

	const out = new Uint8Array( attribute.count * attribute.itemSize );
	for ( let i = 0; i < out.length; i ++ ) out[ i ] = Math.round( Math.min( 1, Math.max( 0, attribute.array[ i ] ) ) * 255 );
	return new THREE.BufferAttribute( out, attribute.itemSize, true );

}

// Skin weights as normalized bytes that still sum to exactly 255 per vertex.
function toWeights8( attribute ) {

	const out = new Uint8Array( attribute.count * 4 );
	for ( let i = 0; i < attribute.count; i ++ ) {

		const w = [ 0, 1, 2, 3 ].map( ( k ) => Math.max( 0, attribute.array[ i * 4 + k ] ) );
		const sum = w[ 0 ] + w[ 1 ] + w[ 2 ] + w[ 3 ] || 1;
		const q = w.map( ( v ) => Math.floor( v / sum * 255 ) );
		let rest = 255 - ( q[ 0 ] + q[ 1 ] + q[ 2 ] + q[ 3 ] );
		// hand the rounding remainder to the largest fractional parts
		const order = [ 0, 1, 2, 3 ].sort( ( a, b ) => ( w[ b ] / sum * 255 - q[ b ] ) - ( w[ a ] / sum * 255 - q[ a ] ) );
		for ( let k = 0; rest > 0; k = ( k + 1 ) % 4, rest -- ) q[ order[ k ] ] ++;
		for ( let k = 0; k < 4; k ++ ) out[ i * 4 + k ] = q[ k ];

	}
	return new THREE.BufferAttribute( out, 4, true );

}

const KEEP = new Set( [ 'position', 'normal', 'uv', 'uv1', 'color', 'skinIndex', 'skinWeight' ] );

/**
 * @param {string} file FBX path
 * @param {object} opts
 * @param {(materialName:string)=>boolean} [opts.keepUv1] keep the second UV set for meshes using this material
 * @returns {{ glb: Buffer, info: object }}
 */
export async function convertModel( file, { name, keepUv1 = () => false } = {} ) {

	const root = readFbx( file );
	root.name = name || root.name;
	const bones = dedupeBones( root );

	const meshes = [];
	root.traverse( ( o ) => {

		if ( o.isMesh ) meshes.push( o );

	} );

	const meshInfo = [];
	for ( const mesh of meshes ) {

		const materials = Array.isArray( mesh.material ) ? mesh.material : [ mesh.material ];
		const wantUv1 = materials.some( ( m ) => keepUv1( m.name ) );
		let g = mesh.geometry;
		for ( const attr of Object.keys( g.attributes ) ) {

			if ( ! KEEP.has( attr ) || ( attr === 'uv1' && ! wantUv1 ) ) g.deleteAttribute( attr );

		}
		const before = g.attributes.position.count;
		g = mergeVertices( g );
		if ( g.attributes.color ) g.setAttribute( 'color', toUnorm8( g.attributes.color ) );
		if ( g.attributes.skinWeight ) g.setAttribute( 'skinWeight', toWeights8( g.attributes.skinWeight ) );
		smoothNormals( g );
		mesh.geometry = g;

		const newMaterials = materials.map( ( m ) => new THREE.MeshStandardMaterial( { name: m.name } ) );
		mesh.material = Array.isArray( mesh.material ) ? newMaterials : newMaterials[ 0 ];
		meshInfo.push( {
			name: mesh.name,
			materials: materials.map( ( m ) => m.name ),
			vertices: g.attributes.position.count,
			verticesBefore: before,
			triangles: g.index.count / 3,
			morphTargets: mesh.morphTargetDictionary ? Object.keys( mesh.morphTargetDictionary ).length : 0,
		} );

	}

	root.updateMatrixWorld( true );
	const box = new THREE.Box3().setFromObject( root );
	const hips = bones.get( 'Bip001' );
	const info = {
		meshes: meshInfo,
		bones: bones.size,
		bounds: { min: box.min.toArray(), max: box.max.toArray() },
		hipsHeight: hips ? hips.getWorldPosition( new THREE.Vector3() ).y : null,
	};
	const glb = await exportGlb( root );
	return { glb, info };

}
