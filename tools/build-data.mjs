#!/usr/bin/env node
// Builds the viewer's data folder from the Fire Control models and animations exported for Unity.
//
//   node tools/build-data.mjs --models <models folder> --anims <animations folder> [options]
//
// --models   folder with <Name>/<Name>.fbx, <Name>_materials.json, Textures/ and Weapon/
// --anims    folder with clip_list.csv, clip_settings.json, <Name>/{Battle,Lobby,Weapon}/ and Common/
// --out      output folder (default: data, next to index.html)
// --only     comma-separated character folders to build (default: all)
// --jobs     worker threads for the clip conversion (default: CPU count - 1)
// --force    rebuild files that are already up to date
//
// Output: data/manifest.json, data/characters/<Name>/{character.json, model.glb, textures/,
// weapons/, clips/}, data/common/clips/. See README.md for the file formats.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import sharp from 'sharp';
import { convertModel } from './lib/model.mjs';
import { readRest } from './lib/anim.mjs';

const repoRoot = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), '..' );

// ---------------------------------------------------------------- arguments

function parseArgs( argv ) {

	const args = { out: path.join( repoRoot, 'data' ), jobs: Math.max( 1, os.cpus().length - 1 ), force: false };
	for ( let i = 0; i < argv.length; i ++ ) {

		const a = argv[ i ];
		const next = () => argv[ ++ i ];
		if ( a === '--models' ) args.models = next();
		else if ( a === '--anims' ) args.anims = next();
		else if ( a === '--out' ) args.out = path.resolve( next() );
		else if ( a === '--only' ) args.only = next().split( ',' ).map( ( s ) => s.trim() ).filter( Boolean );
		else if ( a === '--jobs' ) args.jobs = Math.max( 1, Number( next() ) || 1 );
		else if ( a === '--force' ) args.force = true;
		else if ( a === '--help' || a === '-h' ) args.help = true;
		else throw new Error( `unknown argument ${a}` );

	}
	return args;

}

const args = parseArgs( process.argv.slice( 2 ) );
if ( args.help || ! args.models || ! args.anims ) {

	console.log( 'usage: node tools/build-data.mjs --models <folder> --anims <folder> [--out data] [--only A,B] [--jobs N] [--force]' );
	process.exit( args.help ? 0 : 1 );

}

// ---------------------------------------------------------------- helpers

const readJson = ( f ) => JSON.parse( fs.readFileSync( f, 'utf8' ) );
const writeJson = ( f, data ) => {

	fs.mkdirSync( path.dirname( f ), { recursive: true } );
	fs.writeFileSync( f, JSON.stringify( data, null, '\t' ) + '\n' );

};
const safeName = ( s ) => s.replace( /[^A-Za-z0-9_.@-]/g, '_' );
const upToDate = ( out, ...sources ) => {

	if ( args.force || ! fs.existsSync( out ) ) return false;
	const t = fs.statSync( out ).mtimeMs;
	return sources.every( ( s ) => fs.statSync( s ).mtimeMs <= t );

};
const posix = ( p ) => p.split( path.sep ).join( '/' );

function readCsv( file ) {

	const [ head, ...rows ] = fs.readFileSync( file, 'utf8' ).split( /\r?\n/ ).filter( Boolean );
	const keys = head.split( ',' );
	return rows.map( ( line ) => {

		const cells = line.split( ',' );
		return Object.fromEntries( keys.map( ( k, i ) => [ k, cells[ i ] ?? '' ] ) );

	} );

}

// ---------------------------------------------------------------- textures

const textureCache = new Map();

// Converts a game texture to WebP (at most 1024 px). Lossless for the face shadow map, whose
// smooth gradient is used as a threshold map.
async function convertTexture( source, outDir, { lossless = false } = {} ) {

	if ( ! source || ! fs.existsSync( source ) ) return null;
	const name = path.basename( source, path.extname( source ) ) + '.webp';
	const out = path.join( outDir, name );
	const key = source + '|' + out;
	if ( textureCache.has( key ) ) return textureCache.get( key );
	const job = ( async () => {

		if ( ! upToDate( out, source ) ) {

			fs.mkdirSync( outDir, { recursive: true } );
			let img = sharp( source );
			const meta = await img.metadata();
			if ( meta.width > 1024 || meta.height > 1024 ) img = img.resize( 1024, 1024, { fit: 'inside' } );
			img = lossless ? img.webp( { lossless: true, effort: 6 } ) : img.removeAlpha().webp( { quality: 90, effort: 6 } );
			await img.toFile( out );

		}
		return name;

	} )();
	textureCache.set( key, job );
	return job;

}

// ---------------------------------------------------------------- materials

function materialKind( name, isWeapon ) {

	const n = name.toLowerCase();
	if ( isWeapon ) return 'weapon';
	if ( n.includes( 'face' ) ) return 'face';
	if ( n.includes( 'hair' ) || n.includes( 'fringe' ) ) return 'hair';
	if ( n.includes( 'stocking' ) ) return 'stocking';
	if ( /(^|_)b\d*_skin/.test( n ) || n.includes( 'skinuber' ) ) return 'skin';
	return 'cloth';

}

async function buildMaterials( materialsFile, textureDir, outDir, isWeapon ) {

	const src = readJson( materialsFile );
	const result = {};
	for ( const m of src.materials ) {

		const kind = materialKind( m.name, isWeapon );
		const tex = m.textures || {};
		const spec = {
			kind,
			map: tex._BaseMap ? await convertTexture( path.join( textureDir, tex._BaseMap ), outDir ) : null,
			color: ( m.colors?._BaseColor || [ 1, 1, 1 ] ).slice( 0, 3 ).map( ( v ) => +v.toFixed( 4 ) ),
			outlineWidth: +( m.floats?._OutlineWidth ?? 3 ).toFixed( 3 ),
			outlineColor: ( m.colors?._OutlineColor || [ 0, 0, 0, 1 ] ).map( ( v ) => +v.toFixed( 4 ) ),
		};
		if ( kind === 'face' && tex._BlendTex && ( m.keywords || [] ).includes( '_USE_BLEND_TEX' ) ) {

			spec.faceShadowMap = await convertTexture( path.join( textureDir, tex._BlendTex ), outDir, { lossless: true } );

		}
		result[ m.name ] = spec;

	}
	return { materials: result, sourceAsset: src.source_asset };

}

// ---------------------------------------------------------------- clips (worker pool)

function runClipJobs( jobs ) {

	if ( jobs.length === 0 ) return Promise.resolve( [] );
	return new Promise( ( resolve, reject ) => {

		const results = new Array( jobs.length );
		let next = 0, done = 0, failed = 0;
		const workers = [];
		const started = Date.now();
		const feed = ( w ) => {

			if ( next >= jobs.length ) return;
			const id = next ++;
			w.postMessage( { ...jobs[ id ], id } );

		};
		const count = Math.min( args.jobs, jobs.length );
		for ( let i = 0; i < count; i ++ ) {

			const w = new Worker( new URL( './lib/clip-worker.mjs', import.meta.url ) );
			w.on( 'message', ( msg ) => {

				results[ msg.id ] = msg;
				if ( msg.error ) {

					failed ++;
					console.error( `\n  failed: ${jobs[ msg.id ].source}\n  ${msg.error}` );

				}
				done ++;
				if ( done % 25 === 0 || done === jobs.length ) {

					process.stdout.write( `\r  clips ${done}/${jobs.length} (${( ( Date.now() - started ) / 1000 ).toFixed( 0 )} s)   ` );

				}
				if ( done === jobs.length ) {

					process.stdout.write( '\n' );
					workers.forEach( ( x ) => x.terminate() );
					if ( failed ) reject( new Error( `${failed} clip(s) failed` ) );
					else resolve( results );

				} else feed( w );

			} );
			w.on( 'error', reject );
			workers.push( w );
			feed( w );

		}

	} );

}

// ---------------------------------------------------------------- main

const MODELS = path.resolve( args.models );
const ANIMS = path.resolve( args.anims );
const OUT = args.out;

const settings = readJson( path.join( ANIMS, 'clip_settings.json' ) );
const settingsByFile = new Map( settings.clips.map( ( c ) => [ c.file, c ] ) );
const clipRows = readCsv( path.join( ANIMS, 'clip_list.csv' ) );

const characterIds = fs.readdirSync( MODELS, { withFileTypes: true } )
	.filter( ( d ) => d.isDirectory() && fs.existsSync( path.join( MODELS, d.name, d.name + '.fbx' ) ) )
	.map( ( d ) => d.name )
	.filter( ( id ) => ! args.only || args.only.includes( id ) )
	.sort( ( a, b ) => a.localeCompare( b ) );

console.log( `models: ${MODELS}\nanims:  ${ANIMS}\nout:    ${OUT}\ncharacters: ${characterIds.join( ', ' )}` );

const clipJobs = [];
const manifest = {
	format: 1,
	title: "Girls' Frontline: Fire Control",
	fps: 30,
	characters: [],
	shared: null,
};

function clipEntry( row, outBase ) {

	const s = settingsByFile.get( row.file );
	if ( ! s ) throw new Error( `no clip settings for ${row.file}` );
	const rel = posix( path.join( 'clips', safeName( row.group ), safeName( row.clip ) + '.uha' ) );
	const source = path.join( ANIMS, row.file );
	const out = path.join( outBase, rel );
	if ( ! upToDate( out, source ) ) clipJobs.push( { source, out, clip: { name: row.clip, fps: s.fps, firstFrame: s.firstFrame, lastFrame: s.lastFrame } } );
	return {
		name: row.clip,
		group: row.group,
		file: rel,
		frames: s.lastFrame - s.firstFrame + 1,
		duration: +( ( s.lastFrame - s.firstFrame ) / s.fps ).toFixed( 4 ),
		loop: !! s.loop,
		face: row.facial_curves === 'True',
		skeleton: s.skeleton,
	};

}

for ( const id of characterIds ) {

	const t0 = Date.now();
	const srcDir = path.join( MODELS, id );
	const outDir = path.join( OUT, 'characters', id );
	fs.mkdirSync( outDir, { recursive: true } );

	// model
	const modelSrc = path.join( srcDir, id + '.fbx' );
	const modelOut = path.join( outDir, 'model.glb' );
	const infoOut = path.join( outDir, '.model-info.json' );
	let info;
	if ( upToDate( modelOut, modelSrc ) && fs.existsSync( infoOut ) ) info = readJson( infoOut );
	else {

		const r = await convertModel( modelSrc, { name: id, keepUv1: ( name ) => /face/i.test( name ) } );
		fs.writeFileSync( modelOut, r.glb );
		writeJson( infoOut, r.info );
		info = r.info;

	}

	const { materials, sourceAsset } = await buildMaterials(
		path.join( srcDir, id + '_materials.json' ), path.join( srcDir, 'Textures' ), path.join( outDir, 'textures' ), false );
	const gameId = /\/player\/([^/]+)\//.exec( sourceAsset || '' )?.[ 1 ] || '';

	// weapons
	const weapons = [];
	const weaponDir = path.join( srcDir, 'Weapon' );
	if ( fs.existsSync( weaponDir ) ) {

		for ( const f of fs.readdirSync( weaponDir ).filter( ( f ) => f.toLowerCase().endsWith( '.fbx' ) ).sort() ) {

			const name = path.basename( f, '.fbx' );
			const src = path.join( weaponDir, f );
			const out = path.join( outDir, 'weapons', name + '.glb' );
			if ( ! upToDate( out, src ) ) {

				fs.mkdirSync( path.dirname( out ), { recursive: true } );
				fs.writeFileSync( out, ( await convertModel( src, { name } ) ).glb );

			}
			const matFile = path.join( weaponDir, name + '_materials.json' );
			const mats = fs.existsSync( matFile )
				? ( await buildMaterials( matFile, path.join( weaponDir, 'Textures' ), path.join( outDir, 'weapons', 'textures' ), true ) ).materials
				: {};
			weapons.push( {
				name,
				model: posix( path.join( 'weapons', name + '.glb' ) ),
				socket: /_L$/.test( name ) ? 'Weapon_Socket_L' : 'Weapon_Socket_R',
				materials: Object.fromEntries( Object.entries( mats ).map( ( [ k, v ] ) => [ k, { ...v, map: v.map && 'weapons/textures/' + v.map } ] ) ),
			} );

		}

	}

	// clips
	const clips = [];
	for ( const row of clipRows.filter( ( r ) => r.character === id ) ) {

		const entry = clipEntry( row, outDir );
		const weaponClips = {};
		// weapon clips share the character file's suffix ("<Name>@Skill_Release_end.fbx"), which
		// can differ from the clip name ("Skill_Release end")
		const suffix = path.basename( row.file, '.fbx' ).split( '@' ).slice( 1 ).join( '@' );
		for ( const w of weapons ) {

			const file = `${id}/Weapon/${w.name}@${suffix}.fbx`;
			const s = settingsByFile.get( file );
			if ( ! s ) continue;
			const rel = posix( path.join( 'clips', 'Weapon', safeName( `${w.name}@${suffix}` ) + '.uha' ) );
			const source = path.join( ANIMS, file );
			const out = path.join( outDir, rel );
			if ( ! upToDate( out, source ) ) clipJobs.push( { source, out, clip: { name: `${w.name}@${row.clip}`, fps: s.fps, firstFrame: s.firstFrame, lastFrame: s.lastFrame } } );
			weaponClips[ w.name ] = rel;

		}
		if ( Object.keys( weaponClips ).length ) entry.weapons = weaponClips;
		clips.push( entry );

	}

	const character = {
		id,
		name: id.replace( /_/g, ' ' ),
		gameId,
		class: gameId.split( '_' )[ 0 ].toUpperCase(),
		model: 'model.glb',
		hipsHeight: +info.hipsHeight.toFixed( 5 ),
		bounds: { min: info.bounds.min.map( ( v ) => +v.toFixed( 4 ) ), max: info.bounds.max.map( ( v ) => +v.toFixed( 4 ) ) },
		materials: Object.fromEntries( Object.entries( materials ).map( ( [ k, v ] ) => [ k, {
			...v,
			map: v.map && 'textures/' + v.map,
			...( v.faceShadowMap ? { faceShadowMap: 'textures/' + v.faceShadowMap } : {} ),
		} ] ) ),
		weapons,
		clips,
	};
	writeJson( path.join( outDir, 'character.json' ), character );
	manifest.characters.push( {
		id,
		name: character.name,
		gameId,
		class: character.class,
		path: `characters/${id}/`,
		clips: clips.length,
	} );
	console.log( `  ${id}: ${clips.length} clips, ${weapons.length} weapon(s), ${info.meshes.reduce( ( a, m ) => a + m.triangles, 0 )} triangles (${Date.now() - t0} ms)` );

}

// shared clips (game-wide body skeleton)
const commonRows = clipRows.filter( ( r ) => r.character === 'Common' );
if ( commonRows.length ) {

	const outDir = path.join( OUT, 'common' );
	const clips = commonRows.map( ( row ) => clipEntry( row, outDir ) );
	const rest = readRest( path.join( ANIMS, commonRows[ 0 ].file ) );
	manifest.shared = {
		id: 'Common',
		name: 'Shared',
		skeleton: 'CommonBoneRoot',
		hipsHeight: +rest.hipsHeight.toFixed( 5 ),
		path: 'common/',
		clips,
	};

}

// rest pose hip height of every character skeleton, used when a clip is played on another character
manifest.skeletons = Object.fromEntries( manifest.characters.map( ( c ) => [ c.id, readJson( path.join( OUT, c.path, 'character.json' ) ).hipsHeight ] ) );
if ( manifest.shared ) manifest.skeletons[ manifest.shared.skeleton ] = manifest.shared.hipsHeight;

console.log( `converting ${clipJobs.length} clip(s) with ${Math.min( args.jobs, clipJobs.length )} worker(s)...` );
await runClipJobs( clipJobs );

// keep characters built earlier when --only rebuilt a subset
const manifestFile = path.join( OUT, 'manifest.json' );
if ( args.only && fs.existsSync( manifestFile ) ) {

	const old = readJson( manifestFile );
	for ( const c of old.characters || [] ) {

		if ( ! manifest.characters.some( ( x ) => x.id === c.id ) ) {

			manifest.characters.push( c );
			manifest.skeletons[ c.id ] = old.skeletons?.[ c.id ];

		}

	}
	manifest.characters.sort( ( a, b ) => a.id.localeCompare( b.id ) );

}
writeJson( manifestFile, manifest );

const total = ( dir ) => fs.readdirSync( dir, { withFileTypes: true } ).reduce( ( s, d ) => {

	const p = path.join( dir, d.name );
	return s + ( d.isDirectory() ? total( p ) : fs.statSync( p ).size );

}, 0 );
console.log( `done: ${( total( OUT ) / 1048576 ).toFixed( 1 )} MB in ${OUT}` );
