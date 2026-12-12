// Lets three.js's FBXLoader and GLTFExporter run under Node for the offline data build.
// FBXLoader asks for <img> elements for textures and GLTFExporter uses FileReader; neither
// exists in Node, so they get small stand-ins. Textures are converted separately with sharp.
import fs from 'node:fs';
import path from 'node:path';

class StubImage {
	addEventListener() {}
	removeEventListener() {}
	set src( _ ) {}
}

globalThis.self ??= globalThis;
globalThis.document ??= {
	createElementNS: () => new StubImage(),
	createElement: () => new StubImage(),
};
globalThis.FileReader ??= class FileReader {

	_finish( result ) {

		this.result = result;
		this.onload?.( { target: this } );
		this.onloadend?.( { target: this } );

	}

	readAsArrayBuffer( blob ) {

		blob.arrayBuffer().then( ( buffer ) => this._finish( buffer ) );

	}

	readAsDataURL( blob ) {

		blob.arrayBuffer().then( ( buffer ) => this._finish(
			`data:${blob.type || 'application/octet-stream'};base64,${Buffer.from( buffer ).toString( 'base64' )}`
		) );

	}

};

const THREE = await import( 'three' );
const { FBXLoader } = await import( 'three/addons/loaders/FBXLoader.js' );
const { GLTFExporter } = await import( 'three/addons/exporters/GLTFExporter.js' );
const BufferGeometryUtils = await import( 'three/addons/utils/BufferGeometryUtils.js' );

// FBXLoader logs a warning for every texture it cannot fetch; those textures are not used here.
const quietLoader = new FBXLoader( new THREE.LoadingManager() );

export function readFbx( file ) {

	const buffer = fs.readFileSync( file );
	const arrayBuffer = buffer.buffer.slice( buffer.byteOffset, buffer.byteOffset + buffer.byteLength );
	const warn = console.warn;
	console.warn = () => {};
	try {

		return quietLoader.parse( arrayBuffer, path.dirname( file ) + '/' );

	} finally {

		console.warn = warn;

	}

}

export async function exportGlb( object ) {

	const exporter = new GLTFExporter();
	const result = await exporter.parseAsync( object, { binary: true, onlyVisible: false } );
	return Buffer.from( result );

}

export { THREE, BufferGeometryUtils };
