// Reader for the viewer's compact animation clips (.uha), written by tools/lib/anim.mjs.
//
// Layout (little-endian):
//    0  char[4]  "UHVA"
//    4  uint32   format version (1)
//    8  uint32   header length in bytes (UTF-8 JSON, padded with spaces to a multiple of 4)
//   12  header   { name, fps, frames, duration, tracks: [{ n, p, e, k, o, min?, max? }] }
//    …  data     each track at byte offset `o` after the header, 4-byte aligned
//
// A track animates property p of node n: "position", "quaternion" or "scale" of a bone, or
// "morph" for the blend shape named n. It has k keys: 1 (constant) or `frames`, sampled at i / fps.
// Encodings e:
//   f32  float32 values
//   i16  quaternion components as int16 (value / 32767, renormalized)
//   u16  uint16 per component, mapped to [min, max] of that component
// Bones that hold their rest pose for the whole clip have no track.

const SIZES = { position: 3, scale: 3, quaternion: 4, morph: 1 };

export function decodeClip( buffer ) {

	const view = new DataView( buffer );
	const magic = String.fromCharCode( view.getUint8( 0 ), view.getUint8( 1 ), view.getUint8( 2 ), view.getUint8( 3 ) );
	if ( magic !== 'UHVA' ) throw new Error( 'Not a .uha animation clip' );
	const version = view.getUint32( 4, true );
	if ( version !== 1 ) throw new Error( `Unsupported clip format version ${version}` );
	const headerLength = view.getUint32( 8, true );
	const header = JSON.parse( new TextDecoder().decode( new Uint8Array( buffer, 12, headerLength ) ) );
	const base = 12 + headerLength;

	const tracks = header.tracks.map( ( t ) => {

		const size = SIZES[ t.p ];
		if ( ! size ) throw new Error( `Unknown track property ${t.p}` );
		const count = t.k * size;
		const offset = base + t.o;
		const values = new Float32Array( count );
		if ( t.e === 'f32' ) {

			values.set( new Float32Array( buffer, offset, count ) );

		} else if ( t.e === 'i16' ) {

			const q = new Int16Array( buffer, offset, count );
			for ( let i = 0; i < count; i += 4 ) {

				const x = q[ i ], y = q[ i + 1 ], z = q[ i + 2 ], w = q[ i + 3 ];
				const s = 1 / ( Math.sqrt( x * x + y * y + z * z + w * w ) || 1 );
				values[ i ] = x * s;
				values[ i + 1 ] = y * s;
				values[ i + 2 ] = z * s;
				values[ i + 3 ] = w * s;

			}

		} else if ( t.e === 'u16' ) {

			const u = new Uint16Array( buffer, offset, count );
			for ( let i = 0; i < count; i ++ ) {

				const c = i % size;
				values[ i ] = t.min[ c ] + ( t.max[ c ] - t.min[ c ] ) * ( u[ i ] / 65535 );

			}

		} else {

			throw new Error( `Unknown track encoding ${t.e}` );

		}
		return { node: t.n, property: t.p, keys: t.k, values };

	} );

	return { name: header.name, fps: header.fps, frames: header.frames, duration: header.duration, tracks };

}
