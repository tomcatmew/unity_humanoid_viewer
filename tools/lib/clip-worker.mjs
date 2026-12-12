// Worker thread for build-data.mjs: converts animation FBX files to .uha clips.
import fs from 'node:fs';
import path from 'node:path';
import { parentPort } from 'node:worker_threads';
import { convertClip } from './anim.mjs';

parentPort.on( 'message', ( job ) => {

	try {

		const { buffer, info } = convertClip( job.source, job.clip );
		fs.mkdirSync( path.dirname( job.out ), { recursive: true } );
		fs.writeFileSync( job.out, buffer );
		parentPort.postMessage( { id: job.id, info } );

	} catch ( error ) {

		parentPort.postMessage( { id: job.id, error: String( error?.stack || error ) } );

	}

} );
