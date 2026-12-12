// Turns decoded clip data into THREE.AnimationClips bound to a loaded model.
import * as THREE from 'three';

const BODY_BONE = /^Bip001/;

/**
 * Settings for playing a clip made for another skeleton: only body (Bip001) rotations and the
 * hips position (scaled by the hip height ratio) are applied, so the target keeps its own
 * proportions, hair and accessories.
 */
export function makeRetarget( sourceHips, targetHips ) {

	const scale = sourceHips > 0 && targetHips > 0 ? targetHips / sourceHips : 1;
	return { scale, root: 'Bip001', filter: ( name ) => BODY_BONE.test( name ) };

}

/**
 * @param {{name:string, fps:number, frames:number, duration:number, tracks:Array}} data decoded clip
 * @param {{nodes: Map<string, THREE.Object3D>, morphMeshes: THREE.Mesh[]}} target loaded model
 * @param {{retarget?: ReturnType<typeof makeRetarget>}} [options]
 */
export function buildClip( data, target, { retarget = null } = {} ) {

	const frameTimes = new Float32Array( data.frames );
	for ( let i = 0; i < data.frames; i ++ ) frameTimes[ i ] = i / data.fps;
	const single = new Float32Array( [ 0 ] );

	const tracks = [];
	let bound = 0, skipped = 0;
	for ( const t of data.tracks ) {

		const times = t.times || ( t.keys === 1 ? single : frameTimes );

		if ( t.property === 'morph' ) {

			let used = false;
			for ( const mesh of target.morphMeshes ) {

				if ( mesh.morphTargetDictionary[ t.node ] === undefined ) continue;
				tracks.push( new THREE.NumberKeyframeTrack( `${mesh.uuid}.morphTargetInfluences[${t.node}]`, times, t.values ) );
				used = true;

			}
			if ( used ) bound ++;
			else skipped ++;
			continue;

		}

		const node = target.nodes.get( t.node );
		if ( ! node ) {

			skipped ++;
			continue;

		}

		let values = t.values;
		if ( retarget ) {

			const keep = retarget.filter( t.node ) && (
				t.property === 'quaternion' || ( t.property === 'position' && t.node === retarget.root ) );
			if ( ! keep ) {

				skipped ++;
				continue;

			}
			if ( t.property === 'position' && retarget.scale !== 1 ) values = values.map( ( v ) => v * retarget.scale );

		}

		const name = `${node.uuid}.${t.property}`;
		tracks.push( t.property === 'quaternion'
			? new THREE.QuaternionKeyframeTrack( name, times, values )
			: new THREE.VectorKeyframeTrack( name, times, values ) );
		bound ++;

	}

	return { clip: new THREE.AnimationClip( data.name, data.duration, tracks ), bound, skipped };

}

/**
 * Converts a THREE.AnimationClip read from a user's FBX file into the same form as a decoded
 * .uha clip, so it can be bound and retargeted the same way. Morph tracks that FBXLoader names
 * by index are renamed to their blend shape names.
 */
export function clipDataFromThree( clip, sourceRoot, { trimFirstFrame = false, fps = 30 } = {} ) {

	const morphNames = new Map();
	sourceRoot.traverse( ( o ) => {

		if ( o.morphTargetDictionary ) {

			const inv = [];
			for ( const [ k, v ] of Object.entries( o.morphTargetDictionary ) ) inv[ v ] = k;
			morphNames.set( o.name, inv );

		}

	} );

	const offset = trimFirstFrame ? 1 / fps : 0;
	const tracks = [];
	for ( const track of clip.tracks ) {

		const parsed = THREE.PropertyBinding.parseTrackName( track.name );
		let node = parsed.nodeName, property = parsed.propertyName;
		if ( property === 'morphTargetInfluences' ) {

			const shape = morphNames.get( node )?.[ Number( parsed.propertyIndex ) ] ?? parsed.propertyIndex;
			node = shape;
			property = 'morph';

		} else if ( ! [ 'position', 'quaternion', 'scale' ].includes( property ) ) {

			continue;

		}

		let times = track.times, values = track.values;
		if ( offset > 0 ) {

			// drop keys before the first clip frame and shift the rest to start at 0
			const size = track.getValueSize();
			const interpolant = track.createInterpolant();
			const kept = [], keptValues = [];
			const first = interpolant.evaluate( offset ).slice();
			kept.push( 0 );
			keptValues.push( ...first );
			for ( let i = 0; i < times.length; i ++ ) {

				if ( times[ i ] <= offset + 1e-6 ) continue;
				kept.push( times[ i ] - offset );
				for ( let k = 0; k < size; k ++ ) keptValues.push( values[ i * size + k ] );

			}
			times = new Float32Array( kept );
			values = new Float32Array( keptValues );

		}
		tracks.push( { node, property, keys: times.length, times, values } );

	}

	const duration = Math.max( 0, clip.duration - offset );
	return { name: clip.name, fps, frames: Math.round( duration * fps ) + 1, duration, tracks };

}
