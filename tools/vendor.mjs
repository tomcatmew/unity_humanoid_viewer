#!/usr/bin/env node
// Copies the parts of three.js the viewer uses from node_modules into vendor/three, so the site
// runs from any static host (GitHub Pages included) without a bundler or CDN.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), '..' );
const require = createRequire( import.meta.url );
const threeRoot = path.dirname( path.dirname( require.resolve( 'three' ) ) );
const version = JSON.parse( fs.readFileSync( path.join( threeRoot, 'package.json' ), 'utf8' ) ).version;

const files = [
	'LICENSE',
	'build/three.module.js',
	'build/three.core.js',
	'examples/jsm/controls/OrbitControls.js',
	'examples/jsm/loaders/GLTFLoader.js',
	'examples/jsm/loaders/FBXLoader.js',
	'examples/jsm/utils/BufferGeometryUtils.js',
	'examples/jsm/utils/SkeletonUtils.js',
	'examples/jsm/curves/NURBSCurve.js',
	'examples/jsm/curves/NURBSUtils.js',
	'examples/jsm/libs/fflate.module.js',
];

const out = path.join( repoRoot, 'vendor', 'three' );
fs.rmSync( out, { recursive: true, force: true } );
for ( const f of files ) {

	const dst = path.join( out, f );
	fs.mkdirSync( path.dirname( dst ), { recursive: true } );
	fs.copyFileSync( path.join( threeRoot, f ), dst );

}
fs.writeFileSync( path.join( out, 'VERSION' ), version + '\n' );
console.log( `copied three.js ${version} (${files.length} files) to ${path.relative( repoRoot, out )}` );
