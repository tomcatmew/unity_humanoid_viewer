#!/usr/bin/env node
// Minimal static file server for trying the viewer locally: node tools/serve.mjs [port]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), '..' );
const port = Number( process.argv[ 2 ] || process.env.PORT || 8473 );
const types = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.glb': 'model/gltf-binary',
	'.webp': 'image/webp',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.svg': 'image/svg+xml',
	'.uha': 'application/octet-stream',
};

http.createServer( ( req, res ) => {

	const url = new URL( req.url, 'http://localhost' );
	let file = path.normalize( path.join( root, decodeURIComponent( url.pathname ) ) );
	if ( ! file.startsWith( root ) ) {

		res.writeHead( 403 ).end();
		return;

	}
	if ( fs.existsSync( file ) && fs.statSync( file ).isDirectory() ) file = path.join( file, 'index.html' );
	fs.stat( file, ( error, stat ) => {

		if ( error || ! stat.isFile() ) {

			res.writeHead( 404, { 'content-type': 'text/plain' } ).end( 'Not found' );
			return;

		}
		res.writeHead( 200, {
			'content-type': types[ path.extname( file ).toLowerCase() ] || 'application/octet-stream',
			'content-length': stat.size,
			'cache-control': 'no-cache',
		} );
		fs.createReadStream( file ).pipe( res );

	} );

} ).listen( port, '127.0.0.1', () => console.log( `Viewer at http://localhost:${port}/` ) );
