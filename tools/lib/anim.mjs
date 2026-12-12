// Converts one animation FBX into the viewer's compact clip format (.uha, see js/clip-format.js).
//
// The FBX files have the rest pose on frame 0 and the game's clip on frames firstFrame..lastFrame,
// so the clip is resampled on exactly those frames. Tracks that hold the rest pose for the whole
// clip are dropped (the viewer leaves those bones at their rest pose), constant tracks keep one key,
// and the rest are quantized: rotations to int16 per component, positions, scales and blend shape
// weights to uint16 within the track's own range. At 30 fps that is well under 0.01 degree and
// 0.05 mm of error.
import { THREE, readFbx } from './three-node.mjs';

const MAGIC = 'UHVA';
const VERSION = 1;

function sample( track, times ) {

	const interpolant = track.createInterpolant();
	const size = track.getValueSize();
	const out = new Float64Array( times.length * size );
	for ( let i = 0; i < times.length; i ++ ) {

		const v = interpolant.evaluate( times[ i ] );
		for ( let k = 0; k < size; k ++ ) out[ i * size + k ] = v[ k ];

	}
	return out;

}

function maxDeviation( values, size, ref ) {

	let m = 0;
	for ( let i = 0; i < values.length; i ++ ) m = Math.max( m, Math.abs( values[ i ] - ref[ i % size ] ) );
	return m;

}

function quaternionDeviation( values, ref ) {

	// 1 - |dot| is sign independent (q and -q are the same rotation)
	let m = 0;
	for ( let i = 0; i < values.length; i += 4 ) {

		const d = Math.abs( values[ i ] * ref[ 0 ] + values[ i + 1 ] * ref[ 1 ] + values[ i + 2 ] * ref[ 2 ] + values[ i + 3 ] * ref[ 3 ] );
		m = Math.max( m, 1 - Math.min( 1, d ) );

	}
	return m;

}

// A track counts as constant (or as the rest pose) when it stays within these limits.
const EPS = {
	quaternion: 1e-9, // 1 - |dot|; 1e-9 is about 0.005 degrees
	position: 5e-5, // metres (0.05 mm)
	scale: 1e-4,
	morph: 1e-4, // weight 0..1
};

/**
 * @param {string} file animation FBX
 * @param {{ name: string, fps: number, firstFrame: number, lastFrame: number }} clipInfo
 * @returns {{ buffer: Buffer, info: object }}
 */
export function convertClip( file, { name, fps, firstFrame, lastFrame } ) {

	const root = readFbx( file );
	const clip = root.animations[ 0 ];
	if ( ! clip ) throw new Error( 'no animation in ' + file );

	const morphNames = new Map(); // mesh name -> index -> shape name
	root.traverse( ( o ) => {

		if ( o.morphTargetDictionary ) {

			const inv = [];
			for ( const [ k, v ] of Object.entries( o.morphTargetDictionary ) ) inv[ v ] = k;
			morphNames.set( o.name, inv );

		}

	} );

	const frames = lastFrame - firstFrame + 1;
	const times = Array.from( { length: frames }, ( _, i ) => ( firstFrame + i ) / fps );

	const tracks = [];
	let dropped = 0;
	for ( const track of clip.tracks ) {

		const parsed = THREE.PropertyBinding.parseTrackName( track.name );
		let node = parsed.nodeName, prop = parsed.propertyName;
		let rest;
		if ( prop === 'morphTargetInfluences' ) {

			const names = morphNames.get( node );
			const shape = names?.[ Number( parsed.propertyIndex ) ];
			if ( ! shape ) throw new Error( `unknown blend shape ${track.name}` );
			node = shape;
			prop = 'morph';
			rest = [ 0 ];

		} else {

			const obj = root.getObjectByName( node );
			if ( ! obj ) throw new Error( `unknown node ${node}` );
			if ( prop === 'quaternion' ) rest = obj.quaternion.toArray();
			else if ( prop === 'position' ) rest = obj.position.toArray();
			else if ( prop === 'scale' ) rest = obj.scale.toArray();
			else throw new Error( 'unsupported property ' + track.name );

		}

		const size = track.getValueSize();
		const values = sample( track, times );

		if ( prop === 'quaternion' ) {

			// keep consecutive keys in the same hemisphere so the quantized data interpolates cleanly
			for ( let i = 4; i < values.length; i += 4 ) {

				const d = values[ i ] * values[ i - 4 ] + values[ i + 1 ] * values[ i - 3 ] + values[ i + 2 ] * values[ i - 2 ] + values[ i + 3 ] * values[ i - 1 ];
				if ( d < 0 ) for ( let k = 0; k < 4; k ++ ) values[ i + k ] = - values[ i + k ];

			}

		}

		const first = Array.from( values.subarray( 0, size ) );
		const deviation = ( ref ) => prop === 'quaternion' ? quaternionDeviation( values, ref ) : maxDeviation( values, size, ref );
		const eps = EPS[ prop ];
		if ( deviation( rest ) <= eps ) {

			dropped ++;
			continue;

		}
		if ( deviation( first ) <= eps ) {

			tracks.push( { node, prop, constant: first } );
			continue;

		}
		tracks.push( { node, prop, values, size } );

	}

	// ---- encode
	const header = { name, fps, frames, duration: ( frames - 1 ) / fps, tracks: [] };
	const chunks = [];
	let offset = 0;
	const push = ( typed ) => {

		const bytes = Buffer.from( typed.buffer, typed.byteOffset, typed.byteLength );
		chunks.push( bytes );
		const at = offset;
		offset += bytes.length;
		const pad = ( 4 - ( offset % 4 ) ) % 4;
		if ( pad ) {

			chunks.push( Buffer.alloc( pad ) );
			offset += pad;

		}
		return at;

	};

	for ( const t of tracks ) {

		if ( t.constant ) {

			header.tracks.push( { n: t.node, p: t.prop, e: 'f32', k: 1, o: push( new Float32Array( t.constant ) ) } );
			continue;

		}
		const { values, size } = t;
		if ( t.prop === 'quaternion' ) {

			const q = new Int16Array( values.length );
			for ( let i = 0; i < values.length; i ++ ) q[ i ] = Math.round( Math.max( - 1, Math.min( 1, values[ i ] ) ) * 32767 );
			header.tracks.push( { n: t.node, p: t.prop, e: 'i16', k: frames, o: push( q ) } );

		} else {

			const min = new Array( size ).fill( Infinity ), max = new Array( size ).fill( - Infinity );
			for ( let i = 0; i < values.length; i ++ ) {

				const c = i % size;
				min[ c ] = Math.min( min[ c ], values[ i ] );
				max[ c ] = Math.max( max[ c ], values[ i ] );

			}
			// round the range to float32 so encoder and decoder agree exactly
			const fmin = Array.from( new Float32Array( min ) ), fmax = Array.from( new Float32Array( max ) );
			const u = new Uint16Array( values.length );
			for ( let i = 0; i < values.length; i ++ ) {

				const c = i % size, range = fmax[ c ] - fmin[ c ];
				u[ i ] = range > 0 ? Math.round( Math.max( 0, Math.min( 1, ( values[ i ] - fmin[ c ] ) / range ) ) * 65535 ) : 0;

			}
			header.tracks.push( { n: t.node, p: t.prop, e: 'u16', k: frames, o: push( u ), min: fmin, max: fmax } );

		}

	}

	let json = Buffer.from( JSON.stringify( header ), 'utf8' );
	const pad = ( 4 - ( json.length % 4 ) ) % 4;
	if ( pad ) json = Buffer.concat( [ json, Buffer.from( ' '.repeat( pad ) ) ] );
	const head = Buffer.alloc( 12 );
	head.write( MAGIC, 0, 'ascii' );
	head.writeUInt32LE( VERSION, 4 );
	head.writeUInt32LE( json.length, 8 );
	const buffer = Buffer.concat( [ head, json, ...chunks ] );

	return {
		buffer,
		info: {
			frames,
			tracks: tracks.length,
			dropped,
			animated: tracks.filter( ( t ) => ! t.constant ).length,
			morph: tracks.some( ( t ) => t.prop === 'morph' ),
			bytes: buffer.length,
		},
	};

}

// Rest pose of a skeleton as stored in an animation file (frame 0 of every exported clip).
export function readRest( file ) {

	const root = readFbx( file );
	root.updateMatrixWorld( true );
	const hips = root.getObjectByName( 'Bip001' );
	return { hipsHeight: hips ? hips.getWorldPosition( new THREE.Vector3() ).y : null };

}
