// Opens FBX files from the user's computer: a file with skinned meshes becomes the character
// on stage, and every animation found is added to the clip list. Textures dropped together with
// a model are matched by file name.
import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { Character, prepareModel, collectNodes } from './character.js';

const BLANK_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/58BAwAI/AL+hc2rNAAAAABJRU5ErkJggg==';

/**
 * @param {File[]} files FBX files plus any textures they reference
 * @returns {Promise<{ name: string, root: THREE.Group, hasMesh: boolean, objectUrls: string[] }[]>}
 */
export async function readFbxFiles( files ) {

	const byName = new Map( files.map( ( f ) => [ f.name.toLowerCase(), f ] ) );
	const results = [];
	for ( const file of files.filter( ( f ) => /\.fbx$/i.test( f.name ) ) ) {

		const objectUrls = [];
		const manager = new THREE.LoadingManager();
		manager.setURLModifier( ( url ) => {

			if ( url.startsWith( 'data:' ) || url.startsWith( 'blob:' ) ) return url;
			const base = decodeURIComponent( url.split( /[\\/]/ ).pop() || '' ).toLowerCase();
			const match = byName.get( base );
			if ( ! match ) return BLANK_PNG;
			const objectUrl = URL.createObjectURL( match );
			objectUrls.push( objectUrl );
			return objectUrl;

		} );
		let requested = false;
		manager.onStart = () => {

			requested = true;

		};
		const loaded = new Promise( ( resolve ) => {

			manager.onLoad = resolve;

		} );
		const buffer = await file.arrayBuffer();
		const root = new FBXLoader( manager ).parse( buffer, '' );
		// textures load asynchronously; wait so materials can tell real textures from placeholders
		if ( requested ) await Promise.race( [ loaded, new Promise( ( resolve ) => setTimeout( resolve, 15000 ) ) ] );
		let hasMesh = false;
		root.traverse( ( o ) => {

			if ( o.isSkinnedMesh || o.isMesh ) hasMesh = true;

		} );
		results.push( { name: file.name.replace( /\.fbx$/i, '' ), root, hasMesh, objectUrls } );

	}
	return results;

}

// FBXLoader makes one copy of each bone per skinned mesh; keep the first and rebind.
function dedupeBones( root ) {

	const canonical = new Map();
	root.traverse( ( o ) => {

		if ( o.isBone && ! canonical.has( o.name ) ) canonical.set( o.name, o );

	} );
	root.traverse( ( o ) => {

		if ( ! o.isSkinnedMesh ) return;
		const s = o.skeleton;
		o.bind( new THREE.Skeleton( s.bones.map( ( b ) => canonical.get( b.name ) || b ), s.boneInverses ), o.bindMatrix );

	} );
	const duplicates = [];
	root.traverse( ( o ) => {

		if ( o.isBone && canonical.get( o.name ) !== o && o.parent?.isBone && o.parent.name === o.name ) duplicates.push( o );

	} );
	for ( const d of duplicates ) d.removeFromParent();

}

function addSmoothNormals( geometry ) {

	const pos = geometry.attributes.position, nrm = geometry.attributes.normal;
	if ( ! nrm ) return;
	const sums = new Map(), keys = new Array( pos.count );
	for ( let i = 0; i < pos.count; i ++ ) {

		const k = `${Math.round( pos.getX( i ) * 1e4 )},${Math.round( pos.getY( i ) * 1e4 )},${Math.round( pos.getZ( i ) * 1e4 )}`;
		keys[ i ] = k;
		const s = sums.get( k ) || [ 0, 0, 0 ];
		s[ 0 ] += nrm.getX( i ); s[ 1 ] += nrm.getY( i ); s[ 2 ] += nrm.getZ( i );
		sums.set( k, s );

	}
	const out = new Float32Array( pos.count * 3 );
	for ( let i = 0; i < pos.count; i ++ ) {

		const s = sums.get( keys[ i ] );
		const len = Math.hypot( s[ 0 ], s[ 1 ], s[ 2 ] ) || 1;
		out[ i * 3 ] = s[ 0 ] / len; out[ i * 3 + 1 ] = s[ 1 ] / len; out[ i * 3 + 2 ] = s[ 2 ] / len;

	}
	geometry.setAttribute( 'smoothNormal', new THREE.BufferAttribute( out, 3 ) );

}

/**
 * Builds a viewer character from an FBX model read by readFbxFiles.
 */
export function characterFromFbx( result ) {

	const model = result.root;
	model.name = result.name;
	dedupeBones( model );

	const originals = new Map();
	model.traverse( ( o ) => {

		if ( ! o.isMesh ) return;
		for ( const m of Array.isArray( o.material ) ? o.material : [ o.material ] ) if ( ! originals.has( m.name ) ) originals.set( m.name, m );
		addSmoothNormals( o.geometry );

	} );

	// models authored in centimetres
	model.updateMatrixWorld( true );
	const box = new THREE.Box3().setFromObject( model );
	const height = box.max.y - box.min.y;
	if ( height > 20 ) model.scale.setScalar( 0.01 );

	const prepared = prepareModel( model, {}, null, {
		materialFor: ( name ) => {

			const m = originals.get( name );
			const map = m?.map && m.map.image && m.map.image.width > 1 ? m.map : null;
			if ( map ) map.colorSpace = THREE.SRGBColorSpace;
			return { map, color: map ? null : m?.color };

		},
	} );

	model.updateMatrixWorld( true );
	const hips = model.getObjectByName( 'Bip001' ) || model.getObjectByName( 'Hips' ) || model.getObjectByName( 'mixamorigHips' );
	const scaledBox = new THREE.Box3().setFromObject( model );
	const root = new THREE.Group();
	root.add( model );
	return new Character( {
		id: 'file:' + result.name,
		info: {
			id: 'file:' + result.name,
			name: result.name,
			hipsHeight: hips ? hips.getWorldPosition( new THREE.Vector3() ).y : ( scaledBox.max.y - scaledBox.min.y ) * 0.53,
			bounds: { min: scaledBox.min.toArray(), max: scaledBox.max.toArray() },
			custom: true,
		},
		root,
		model,
		nodes: collectNodes( model ),
		weapons: [],
		materials: prepared.materials,
		outlines: prepared.outlines,
	} );

}

/**
 * Whether the first key of a clip is exactly the target's rest pose. The Unity FBX files made for
 * these models keep the rest pose on frame 0 and start the clip on frame 1.
 */
export function startsWithRestPose( clip, target ) {

	let matched = 0, compared = 0;
	const q = new THREE.Quaternion();
	for ( const track of clip.tracks ) {

		const parsed = THREE.PropertyBinding.parseTrackName( track.name );
		const rest = target.rest?.get( parsed.nodeName );
		if ( ! rest || track.times.length < 3 ) continue;
		if ( parsed.propertyName === 'quaternion' ) {

			q.fromArray( track.values, 0 );
			compared ++;
			if ( 1 - Math.abs( q.dot( rest.quaternion ) ) < 1e-7 ) matched ++;

		} else if ( parsed.propertyName === 'position' ) {

			compared ++;
			const d = Math.hypot( track.values[ 0 ] - rest.position.x, track.values[ 1 ] - rest.position.y, track.values[ 2 ] - rest.position.z );
			if ( d < 1e-4 ) matched ++;

		}

	}
	return compared >= 6 && matched / compared > 0.97;

}
