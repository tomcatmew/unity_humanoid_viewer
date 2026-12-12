// Humanoid animation viewer: pick a character, pick an animation, watch it play.
import * as THREE from 'three';
import { Stage } from './stage.js';
import { shared } from './toon.js';
import { loadCharacter } from './character.js';
import { decodeClip } from './clip-format.js';
import { buildClip, makeRetarget, clipDataFromThree } from './animation.js';
import { Player } from './player.js';
import { readFbxFiles, characterFromFbx, startsWithRestPose } from './fbx-import.js';

const DATA_URL = new URL( 'data/', document.baseURI ).href;
const GROUP_ORDER = [ 'Battle', 'Lobby', 'Shared', 'Opened files' ];
const DEFAULT_CLIPS = [ 'Lobby_Pose_Idle', 'Idle', 'Lobby_Idle01' ];

const $ = ( id ) => document.getElementById( id );
const ui = {
	canvas: $( 'view' ),
	characterList: $( 'character-list' ),
	characterCount: $( 'character-count' ),
	clipList: $( 'clip-list' ),
	clipCount: $( 'clip-count' ),
	clipSearch: $( 'clip-search' ),
	clipSource: $( 'clip-source' ),
	retargetNote: $( 'retarget-note' ),
	hudCharacter: $( 'hud-character' ),
	hudClip: $( 'hud-clip' ),
	overlay: $( 'overlay' ),
	overlayText: $( 'overlay-text' ),
	dropHint: $( 'drop-hint' ),
	toast: $( 'toast' ),
	play: $( 'play' ),
	timeline: $( 'timeline' ),
	frameReadout: $( 'frame-readout' ),
	timeReadout: $( 'time-readout' ),
	speed: $( 'speed' ),
	loop: $( 'loop' ),
	fbxInput: $( 'fbx-input' ),
};

const stage = new Stage( ui.canvas );
const player = new Player();

const state = {
	manifest: null,
	infos: new Map(), // character id -> Promise<character.json>
	character: null,
	characterId: null,
	source: null, // character whose animations are listed
	items: [],
	visibleItems: [],
	current: null,
	hasFace: false,
	fileClips: [],
	charToken: 0,
	clipToken: 0,
	framed: false,
	skeletonHelper: null,
	scrubbing: false,
	wasPlaying: false,
};

// ---------------------------------------------------------------- options

const OPTIONS_KEY = 'uhv-options';
const defaults = {
	weapon: true, outline: true, faceShadow: true, blink: true, skeleton: false, floor: true,
	turntable: false, lightFollow: true, lightAngle: 35, brightness: 1,
};
const options = { ...defaults, ...( () => {

	try {

		return JSON.parse( localStorage.getItem( OPTIONS_KEY ) ) || {};

	} catch {

		return {};

	}

} )() };

function saveOptions() {

	try {

		localStorage.setItem( OPTIONS_KEY, JSON.stringify( options ) );

	} catch { /* private mode */ }

}

function applyOptions() {

	const c = state.character;
	if ( c ) {

		c.setWeaponsVisible( options.weapon );
		c.setOutlinesVisible( options.outline );

	}
	shared.faceShadowOn.value = options.faceShadow ? 1 : 0;
	shared.brightness.value = options.brightness;
	stage.floor.visible = options.floor;
	stage.controls.autoRotate = options.turntable;
	stage.lightFollowsCamera = options.lightFollow;
	stage.lightAngle = THREE.MathUtils.degToRad( options.lightAngle );
	updateSkeletonHelper();

}

function bindOption( id, key, { type = 'checkbox' } = {} ) {

	const el = $( id );
	if ( type === 'checkbox' ) el.checked = options[ key ];
	else el.value = options[ key ];
	el.addEventListener( 'input', () => {

		options[ key ] = type === 'checkbox' ? el.checked : Number( el.value );
		applyOptions();
		saveOptions();

	} );

}

bindOption( 'opt-weapon', 'weapon' );
bindOption( 'opt-outline', 'outline' );
bindOption( 'opt-face-shadow', 'faceShadow' );
bindOption( 'opt-blink', 'blink' );
bindOption( 'opt-skeleton', 'skeleton' );
bindOption( 'opt-floor', 'floor' );
bindOption( 'opt-turntable', 'turntable' );
bindOption( 'opt-light-follow', 'lightFollow' );
bindOption( 'opt-light-angle', 'lightAngle', { type: 'range' } );
bindOption( 'opt-brightness', 'brightness', { type: 'range' } );

function updateSkeletonHelper() {

	if ( state.skeletonHelper ) {

		state.skeletonHelper.removeFromParent();
		state.skeletonHelper.dispose();
		state.skeletonHelper = null;

	}
	if ( options.skeleton && state.character ) {

		const helper = new THREE.SkeletonHelper( state.character.model );
		helper.material.depthTest = false;
		helper.material.transparent = true;
		helper.renderOrder = 10;
		stage.scene.add( helper );
		state.skeletonHelper = helper;

	}

}

// ---------------------------------------------------------------- feedback

let toastTimer = 0;
function toast( message, { error = false, ms = 3500 } = {} ) {

	ui.toast.textContent = message;
	ui.toast.classList.toggle( 'error', error );
	ui.toast.classList.add( 'show' );
	clearTimeout( toastTimer );
	toastTimer = setTimeout( () => ui.toast.classList.remove( 'show' ), ms );

}

function showOverlay( html, { error = false } = {} ) {

	ui.overlayText.innerHTML = html;
	ui.overlay.classList.toggle( 'error', error );
	ui.overlay.hidden = false;

}

function hideOverlay() {

	ui.overlay.hidden = true;

}

const escapeHtml = ( s ) => String( s ).replace( /[&<>"']/g, ( c ) => ( { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } )[ c ] );

// ---------------------------------------------------------------- data

async function fetchJson( url ) {

	const response = await fetch( url );
	if ( ! response.ok ) throw new Error( `${response.status} ${response.statusText} (${url})` );
	return response.json();

}

function characterEntry( id ) {

	return state.manifest?.characters.find( ( c ) => c.id === id ) || null;

}

function getInfo( id ) {

	let p = state.infos.get( id );
	if ( ! p ) {

		p = fetchJson( DATA_URL + characterEntry( id ).path + 'character.json' );
		p.catch( () => state.infos.delete( id ) );
		state.infos.set( id, p );

	}
	return p;

}

const clipCache = new Map();
function loadClipData( url ) {

	let p = clipCache.get( url );
	if ( p ) {

		clipCache.delete( url ); // keep recently used entries last
		clipCache.set( url, p );
		return p;

	}
	p = fetch( url ).then( ( r ) => {

		if ( ! r.ok ) throw new Error( `${r.status} ${r.statusText} (${url})` );
		return r.arrayBuffer();

	} ).then( decodeClip );
	p.catch( () => clipCache.delete( url ) );
	clipCache.set( url, p );
	while ( clipCache.size > 96 ) clipCache.delete( clipCache.keys().next().value );
	return p;

}

function makeItem( sourceId, clip, baseUrl, group = clip.group ) {

	return {
		key: `${sourceId}/${group}/${clip.name}`,
		sourceId,
		name: clip.name,
		group,
		duration: clip.duration,
		frames: clip.frames,
		loop: clip.loop,
		face: clip.face,
		skeleton: clip.skeleton,
		url: baseUrl + clip.file,
		weapons: clip.weapons ? Object.fromEntries( Object.entries( clip.weapons ).map( ( [ k, v ] ) => [ k, baseUrl + v ] ) ) : null,
	};

}

// ---------------------------------------------------------------- character list

function renderCharacterList() {

	const list = ui.characterList;
	list.textContent = '';
	for ( const c of state.manifest.characters ) {

		const li = document.createElement( 'li' );
		li.className = 'character';
		li.setAttribute( 'role', 'option' );
		li.dataset.id = c.id;
		li.tabIndex = 0;
		li.innerHTML = `<span class="badge">${escapeHtml( c.class || '' )}</span>
			<span><span class="name">${escapeHtml( c.name )}</span><br><span class="sub">${escapeHtml( c.gameId || '' )} · ${c.clips} clips</span></span>`;
		li.addEventListener( 'click', () => selectCharacter( c.id ) );
		li.addEventListener( 'keydown', ( e ) => {

			if ( e.key === 'Enter' ) selectCharacter( c.id );

		} );
		list.append( li );

	}
	ui.characterCount.textContent = state.manifest.characters.length;
	const select = ui.clipSource;
	select.textContent = '';
	for ( const c of state.manifest.characters ) select.append( new Option( c.name, c.id ) );

}

function updateCharacterSelection() {

	for ( const li of ui.characterList.children ) li.setAttribute( 'aria-selected', String( li.dataset.id === state.characterId ) );
	if ( state.source && characterEntry( state.source ) ) ui.clipSource.value = state.source;
	ui.clipSource.disabled = ! state.manifest?.characters.length;

}

// ---------------------------------------------------------------- clip list

async function refreshClipList() {

	const items = [];
	const source = characterEntry( state.source );
	if ( source ) {

		const info = await getInfo( source.id );
		const base = DATA_URL + source.path;
		for ( const clip of info.clips ) items.push( makeItem( source.id, clip, base ) );

	}
	const sharedClips = state.manifest?.shared;
	if ( sharedClips ) for ( const clip of sharedClips.clips ) items.push( makeItem( sharedClips.id, clip, DATA_URL + sharedClips.path, 'Shared' ) );
	items.push( ...state.fileClips );
	state.items = items;
	renderClipList();
	updateRetargetNote();

}

const groupState = new Map(); // group -> collapsed

function renderClipList() {

	const filter = ui.clipSearch.value.trim().toLowerCase();
	const list = ui.clipList;
	list.textContent = '';
	const groups = new Map();
	for ( const item of state.items ) {

		if ( filter && ! item.name.toLowerCase().includes( filter ) ) continue;
		if ( ! groups.has( item.group ) ) groups.set( item.group, [] );
		groups.get( item.group ).push( item );

	}
	const ordered = [ ...groups.keys() ].sort( ( a, b ) => ( GROUP_ORDER.indexOf( a ) + 99 ) % 99 - ( GROUP_ORDER.indexOf( b ) + 99 ) % 99 );
	state.visibleItems = [];
	for ( const group of ordered ) {

		const items = groups.get( group );
		const section = document.createElement( 'section' );
		section.className = 'clip-group' + ( groupState.get( group ) && ! filter ? ' collapsed' : '' );
		const head = document.createElement( 'button' );
		head.innerHTML = `<svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>${escapeHtml( group )}<span class="group-count">${items.length}</span>`;
		head.addEventListener( 'click', () => {

			const collapsed = ! section.classList.contains( 'collapsed' );
			section.classList.toggle( 'collapsed', collapsed );
			groupState.set( group, collapsed );

		} );
		const body = document.createElement( 'div' );
		body.className = 'clips';
		for ( const item of items ) {

			const row = document.createElement( 'div' );
			row.className = 'clip';
			row.setAttribute( 'role', 'option' );
			row.dataset.key = item.key;
			const tags = [];
			if ( item.loop ) tags.push( '<span class="tag loop" title="Loops in game">loop</span>' );
			if ( item.face ) tags.push( '<span class="tag face" title="Facial animation">face</span>' );
			if ( item.weapons && item.skeleton === state.characterId ) tags.push( '<span class="tag gun" title="Has a weapon clip">gun</span>' );
			row.innerHTML = `<span class="clip-name" title="${escapeHtml( item.name )}">${escapeHtml( item.name )}</span>
				<span class="tags">${tags.join( '' )}</span>
				<span class="clip-meta">${item.duration.toFixed( 2 )}s</span>`;
			row.addEventListener( 'click', () => playItem( item ) );
			body.append( row );
			if ( ! section.classList.contains( 'collapsed' ) ) state.visibleItems.push( item );

		}
		section.append( head, body );
		list.append( section );

	}
	if ( ! list.children.length ) {

		const empty = document.createElement( 'p' );
		empty.className = 'empty';
		empty.textContent = state.items.length ? 'No animation matches the filter.' : 'No animations.';
		list.append( empty );

	}
	ui.clipCount.textContent = state.items.length;
	updateClipSelection();

}

function updateClipSelection( scroll = false ) {

	for ( const row of ui.clipList.querySelectorAll( '.clip' ) ) {

		const selected = row.dataset.key === state.current?.key;
		row.setAttribute( 'aria-selected', String( selected ) );
		if ( selected && scroll ) row.scrollIntoView( { block: 'nearest' } );

	}

}

function updateRetargetNote() {

	const c = state.character;
	const borrowed = c && state.source && state.source !== c.id && ! ( c.info.custom && c.info.name === state.source );
	ui.retargetNote.hidden = ! borrowed;
	if ( borrowed ) ui.retargetNote.textContent = `Showing ${characterEntry( state.source )?.name}'s animations, retargeted to ${c.info.name || c.id} (body only).`;

}

// ---------------------------------------------------------------- playback

function pickDefault( preferName ) {

	const own = state.items;
	return ( preferName && own.find( ( i ) => i.name === preferName && i.sourceId === state.source ) ) ||
		( preferName && own.find( ( i ) => i.name === preferName ) ) ||
		DEFAULT_CLIPS.map( ( n ) => own.find( ( i ) => i.name === n && i.sourceId === state.source ) ).find( Boolean ) ||
		own[ 0 ] || null;

}

function fileClipBindings( item, character ) {

	const candidates = [
		{ target: character.target, mixer: character.mixer, label: character.info.name || character.id },
		...character.weapons.map( ( w ) => ( { target: w.target, mixer: w.mixer, label: w.name } ) ),
	];
	const bind = ( fileItem ) => {

		let best = null;
		for ( const c of candidates ) {

			const trim = startsWithRestPose( fileItem.fbx.clip, c.target );
			const data = clipDataFromThree( fileItem.fbx.clip, fileItem.fbx.root, { trimFirstFrame: trim } );
			const built = buildClip( data, c.target );
			if ( ! best || built.bound > best.built.bound ) best = { c, data, built };

		}
		return best;

	};
	const main = bind( item );
	const bindings = [ { mixer: main.c.mixer, clip: main.built.clip } ];
	// "<Name>_Weapon@<Clip>" opened together with "<Name>@<Clip>" plays on the weapon at the same time
	const suffix = item.name.includes( '@' ) ? item.name.split( '@' ).pop() : null;
	if ( suffix && main.c.target === character.target ) {

		for ( const other of state.fileClips ) {

			if ( other === item || other.name.split( '@' ).pop() !== suffix ) continue;
			const b = bind( other );
			if ( b.c.target !== character.target && b.built.bound > 0 && ! bindings.some( ( x ) => x.mixer === b.c.mixer ) ) {

				bindings.push( { mixer: b.c.mixer, clip: b.built.clip } );

			}

		}

	}
	const total = item.fbx.clip.tracks.length;
	return {
		bindings,
		data: main.data,
		note: main.built.bound === 0 ? 'No bone in this file matches the character.' : `${main.c.label}: ${main.built.bound} of ${main.data.tracks.length} tracks bound`,
		empty: main.built.bound === 0 && total > 0,
	};

}

async function playItem( item, { autoplay = true } = {} ) {

	const character = state.character;
	if ( ! item || ! character ) return;
	const token = ++ state.clipToken;
	try {

		let bindings, data, note = '';
		if ( item.fbx ) {

			const r = fileClipBindings( item, character );
			( { bindings, data, note } = r );
			if ( r.empty ) toast( r.note, { error: true } );

		} else {

			// a model opened from disk that is one of these characters (e.g. AK-12.fbx) plays its clips exactly
			const own = item.skeleton === character.id || ( character.info.custom && character.info.name === item.skeleton );
			const weaponJobs = own && item.weapons ? character.weapons.filter( ( w ) => item.weapons[ w.name ] ) : [];
			const [ clipData, ...weaponData ] = await Promise.all( [
				loadClipData( item.url ),
				...weaponJobs.map( ( w ) => loadClipData( item.weapons[ w.name ] ) ),
			] );
			if ( token !== state.clipToken || character !== state.character ) return;
			data = clipData;
			const retarget = own ? null : makeRetarget( state.manifest?.skeletons?.[ item.skeleton ] ?? character.hipsHeight, character.hipsHeight );
			bindings = [ { mixer: character.mixer, clip: buildClip( data, character.target, { retarget } ).clip } ];
			weaponJobs.forEach( ( w, i ) => bindings.push( { mixer: w.mixer, clip: buildClip( weaponData[ i ], w.target ).clip } ) );
			if ( ! own ) note = item.sourceId === 'Common' ? 'shared skeleton, retargeted' : `from ${characterEntry( item.sourceId )?.name}, retargeted`;

		}

		character.setBlink( 0 );
		player.set( bindings, { duration: data.duration, fps: data.fps, frames: data.frames } );
		if ( autoplay ) player.setPlaying( true );
		state.current = item;
		state.currentNote = note;
		state.hasFace = data.tracks.some( ( t ) => t.property === 'morph' );
		updateTimelineRange();
		updateClipSelection( true );
		updateHud();
		writeHash();

	} catch ( error ) {

		console.error( error );
		toast( `Could not load ${item.name}: ${error.message}`, { error: true } );

	}

}

function step( direction ) {

	const items = state.visibleItems;
	if ( ! items.length ) return;
	const i = items.findIndex( ( x ) => x.key === state.current?.key );
	const next = items[ ( i + direction + items.length ) % items.length ];
	playItem( next );

}

// ---------------------------------------------------------------- characters

function swapCharacter( character, id ) {

	player.clear();
	if ( state.character ) state.character.dispose();
	state.character = character;
	state.characterId = id;
	stage.scene.add( character.root );
	applyOptions();
	if ( ! state.framed ) {

		frameView( 'full' );
		state.framed = true;

	}
	updateCharacterSelection();
	updateHud();

}

function characterHeight() {

	const b = state.character?.info.bounds;
	return b ? Math.max( 0.8, b.max[ 1 ] ) : 1.6;

}

// Camera presets aim at where the character is now: hips for the body views, head for the face.
function frameView( view ) {

	const c = state.character;
	const center = new THREE.Vector3();
	let head = null;
	if ( c ) {

		c.root.updateMatrixWorld( true );
		c.nodes.get( 'Bip001' )?.getWorldPosition( center );
		center.y = 0;
		const h = c.nodes.get( 'Bip001_Head' ) || c.nodes.get( 'Head' ) || c.nodes.get( 'mixamorigHead' );
		if ( h ) head = h.getWorldPosition( new THREE.Vector3() );

	}
	stage.frame( view, { height: characterHeight(), center, head } );

}

async function selectCharacter( id, { clipName, clipGroup, source } = {} ) {

	const entry = characterEntry( id );
	if ( ! entry ) return;
	if ( id === state.characterId && ! clipName ) return;
	const token = ++ state.charToken;
	const previousClip = state.current;
	showOverlay( `Loading ${escapeHtml( entry.name )}…` );
	try {

		const info = await getInfo( id );
		const character = await loadCharacter( DATA_URL + entry.path, info, {
			anisotropy: Math.min( 8, stage.renderer.capabilities.getMaxAnisotropy() ),
		} );
		if ( token !== state.charToken ) {

			character.dispose();
			return;

		}
		const followed = ! state.source || state.source === state.characterId ||
			! characterEntry( state.source ) || ! characterEntry( state.characterId );
		swapCharacter( character, id );
		if ( source && characterEntry( source ) ) state.source = source;
		else if ( followed ) state.source = id;
		await refreshClipList();
		updateCharacterSelection();
		let item = null;
		if ( clipName ) item = state.items.find( ( i ) => i.name === clipName && ( ! clipGroup || i.group === clipGroup ) );
		if ( ! item && previousClip ) {

			item = previousClip.fbx ? state.items.find( ( i ) => i.key === previousClip.key )
				: state.items.find( ( i ) => i.name === previousClip.name && i.group === previousClip.group );

		}
		await playItem( item || pickDefault() );
		hideOverlay();

	} catch ( error ) {

		console.error( error );
		if ( token === state.charToken ) showOverlay( `Could not load ${escapeHtml( entry.name )}.<br><small>${escapeHtml( error.message )}</small>`, { error: true } );

	}

}

// ---------------------------------------------------------------- HUD, timeline, URL

function updateHud() {

	const c = state.character;
	if ( ! c ) {

		ui.hudCharacter.textContent = '';
		ui.hudClip.textContent = '';
		return;

	}
	const entry = characterEntry( c.id );
	ui.hudCharacter.innerHTML = `${escapeHtml( entry?.name || c.info.name || c.id )}${entry ? `<small>${escapeHtml( entry.class )} · ${escapeHtml( entry.gameId )}</small>` : '<small>FBX</small>'}`;
	const item = state.current;
	ui.hudClip.textContent = item
		? `${item.group} / ${item.name} · ${player.frames} frames · ${player.duration.toFixed( 2 )} s${state.currentNote ? ' · ' + state.currentNote : ''}`
		: 'Rest pose';

}

function updateTimelineRange() {

	ui.timeline.max = String( Math.max( player.duration, 0.001 ) );
	ui.timeline.step = String( 1 / ( player.fps * 4 ) );
	updateTimeline( true );

}

let lastReadout = '';
function updateTimeline( force = false ) {

	if ( ! state.scrubbing ) ui.timeline.value = String( player.time );
	const last = Math.max( 0, player.frames - 1 );
	const readout = `${Math.min( player.frame, last )} / ${last}|${player.time.toFixed( 2 )} / ${player.duration.toFixed( 2 )} s`;
	if ( force || readout !== lastReadout ) {

		lastReadout = readout;
		const [ f, t ] = readout.split( '|' );
		ui.frameReadout.textContent = `Frame ${f}`;
		ui.timeReadout.textContent = t;

	}
	ui.play.classList.toggle( 'playing', player.playing );
	ui.play.setAttribute( 'aria-label', player.playing ? 'Pause' : 'Play' );

}

function writeHash() {

	if ( ! state.characterId || ! characterEntry( state.characterId ) ) return;
	const params = new URLSearchParams();
	params.set( 'c', state.characterId );
	if ( state.current && ! state.current.fbx ) params.set( 'a', `${state.current.group}/${state.current.name}` );
	if ( state.source && state.source !== state.characterId ) params.set( 'from', state.source );
	const hash = '#' + params.toString();
	if ( location.hash !== hash ) history.replaceState( null, '', hash );

}

function readHash() {

	const params = new URLSearchParams( location.hash.slice( 1 ) );
	const a = params.get( 'a' ) || '';
	const slash = a.indexOf( '/' );
	return {
		character: params.get( 'c' ),
		clipGroup: slash > 0 ? a.slice( 0, slash ) : null,
		clipName: slash > 0 ? a.slice( slash + 1 ) : ( a || null ),
		source: params.get( 'from' ),
	};

}

// ---------------------------------------------------------------- opened FBX files

async function openFiles( fileList ) {

	const files = [ ...fileList ];
	if ( ! files.some( ( f ) => /\.fbx$/i.test( f.name ) ) ) {

		toast( 'Choose .fbx files (textures can be added alongside a model).', { error: true } );
		return;

	}
	showOverlay( 'Reading FBX…' );
	try {

		const results = await readFbxFiles( files );
		const isModel = ( r ) => {

			let meshes = 0;
			r.root.traverse( ( o ) => {

				if ( o.isMesh ) meshes ++;

			} );
			return meshes > 0 && ( r.root.animations.length === 0 || meshes >= 2 );

		};
		const model = results.find( isModel );
		if ( model ) {

			state.charToken ++;
			const character = characterFromFbx( model );
			swapCharacter( character, character.id );
			frameView( 'full' );

		}
		const added = [];
		for ( const r of results ) {

			for ( const clip of r.root.animations ) {

				if ( ! clip.tracks.length ) continue;
				const name = r.root.animations.length > 1 ? `${r.name} · ${clip.name}` : r.name;
				const item = {
					key: `file/${name}/${state.fileClips.length}`,
					sourceId: 'file',
					name,
					group: 'Opened files',
					duration: clip.duration,
					frames: Math.round( clip.duration * 30 ) + 1,
					loop: false,
					face: clip.tracks.some( ( t ) => t.name.includes( 'morphTargetInfluences' ) ),
					skeleton: null,
					fbx: { clip, root: r.root },
				};
				state.fileClips = state.fileClips.filter( ( x ) => x.name !== name );
				state.fileClips.push( item );
				added.push( item );

			}

		}
		await refreshClipList();
		updateCharacterSelection();
		if ( added.length ) {

			// play a character clip rather than its weapon clip when both were opened
			const first = added.find( ( i ) => ! /_Weapon(_L)?@/.test( i.name ) ) || added[ 0 ];
			await playItem( first );
			toast( `Opened ${added.length} animation${added.length > 1 ? 's' : ''}${model ? ' and a model' : ''}.` );

		} else if ( model ) {

			player.clear();
			state.current = null;
			updateHud();
			toast( `Opened ${model.name}. Pick an animation to play on it.` );

		} else {

			toast( 'No model or animation found in these files.', { error: true } );

		}
		hideOverlay();

	} catch ( error ) {

		console.error( error );
		hideOverlay();
		toast( `Could not read the FBX file: ${error.message}`, { error: true, ms: 6000 } );

	}

}

// ---------------------------------------------------------------- events

ui.clipSearch.addEventListener( 'input', renderClipList );
ui.clipSource.addEventListener( 'change', async () => {

	state.source = ui.clipSource.value;
	const name = state.current?.name;
	const group = state.current?.group;
	await refreshClipList();
	const item = state.items.find( ( i ) => i.sourceId === state.source && i.name === name && i.group === group ) || pickDefault( name );
	await playItem( item );

} );

ui.play.addEventListener( 'click', () => player.setPlaying( ! player.playing ) );
$( 'step-back' ).addEventListener( 'click', () => player.step( - 1 ) );
$( 'step-forward' ).addEventListener( 'click', () => player.step( 1 ) );
$( 'prev-clip' ).addEventListener( 'click', () => step( - 1 ) );
$( 'next-clip' ).addEventListener( 'click', () => step( 1 ) );
ui.timeline.addEventListener( 'pointerdown', () => {

	state.scrubbing = true;
	state.wasPlaying = player.playing;
	player.setPlaying( false );

} );
ui.timeline.addEventListener( 'input', () => player.seek( Number( ui.timeline.value ) ) );
const endScrub = () => {

	if ( ! state.scrubbing ) return;
	state.scrubbing = false;
	if ( state.wasPlaying ) player.setPlaying( true );

};
ui.timeline.addEventListener( 'pointerup', endScrub );
ui.timeline.addEventListener( 'change', endScrub );
ui.speed.addEventListener( 'change', () => {

	player.speed = Number( ui.speed.value );

} );
ui.loop.addEventListener( 'change', () => {

	player.loop = ui.loop.checked;

} );
player.addEventListener( 'change', () => updateTimeline( true ) );

for ( const button of document.querySelectorAll( '#camera-buttons button' ) ) {

	button.addEventListener( 'click', () => frameView( button.dataset.view ) );

}

const optionsToggle = $( 'toggle-options' );
optionsToggle.addEventListener( 'click', () => {

	const body = document.querySelector( '#view-options .options-body' );
	body.hidden = ! body.hidden;
	optionsToggle.setAttribute( 'aria-expanded', String( ! body.hidden ) );

} );

$( 'show-help' ).addEventListener( 'click', () => $( 'help' ).showModal() );
$( 'open-fbx' ).addEventListener( 'click', () => ui.fbxInput.click() );
ui.fbxInput.addEventListener( 'change', () => {

	if ( ui.fbxInput.files.length ) openFiles( ui.fbxInput.files );
	ui.fbxInput.value = '';

} );

for ( const [ button, panel ] of [ [ 'toggle-characters', 'characters-panel' ], [ 'toggle-clips', 'clips-panel' ] ] ) {

	$( button ).addEventListener( 'click', () => {

		const el = $( panel );
		const open = ! el.classList.contains( 'open' );
		document.querySelectorAll( '.panel.open' ).forEach( ( p ) => p.classList.remove( 'open' ) );
		el.classList.toggle( 'open', open );

	} );

}
ui.canvas.addEventListener( 'pointerdown', () => document.querySelectorAll( '.panel.open' ).forEach( ( p ) => p.classList.remove( 'open' ) ) );

let dragDepth = 0;
window.addEventListener( 'dragenter', ( e ) => {

	if ( ! e.dataTransfer?.types.includes( 'Files' ) ) return;
	e.preventDefault();
	dragDepth ++;
	ui.dropHint.hidden = false;

} );
window.addEventListener( 'dragleave', () => {

	dragDepth = Math.max( 0, dragDepth - 1 );
	if ( ! dragDepth ) ui.dropHint.hidden = true;

} );
window.addEventListener( 'dragover', ( e ) => e.preventDefault() );
window.addEventListener( 'drop', ( e ) => {

	e.preventDefault();
	dragDepth = 0;
	ui.dropHint.hidden = true;
	if ( e.dataTransfer?.files.length ) openFiles( e.dataTransfer.files );

} );

window.addEventListener( 'keydown', ( e ) => {

	const tag = e.target?.tagName;
	if ( e.target?.isContentEditable || tag === 'SELECT' || ( tag === 'INPUT' && e.target.type !== 'range' && e.target.type !== 'checkbox' ) ) return;
	if ( e.ctrlKey || e.metaKey || e.altKey ) return;
	if ( $( 'help' ).open ) return;
	switch ( e.key ) {

		case ' ':
			player.setPlaying( ! player.playing );
			break;
		case 'ArrowLeft':
			player.step( e.shiftKey ? - 10 : - 1 );
			break;
		case 'ArrowRight':
			player.step( e.shiftKey ? 10 : 1 );
			break;
		case 'ArrowUp':
			step( - 1 );
			break;
		case 'ArrowDown':
			step( 1 );
			break;
		case 'l': case 'L':
			ui.loop.checked = ! ui.loop.checked;
			player.loop = ui.loop.checked;
			break;
		case '1': frameView( 'full' ); break;
		case '2': frameView( 'upper' ); break;
		case '3': frameView( 'face' ); break;
		case '4': frameView( 'side' ); break;
		default: return;

	}
	e.preventDefault();
	if ( tag === 'INPUT' ) e.target.blur();

} );

// ---------------------------------------------------------------- render loop

const blink = { next: 2, t: - 1, active: false };
function updateBlink( dt ) {

	const c = state.character;
	if ( ! c ) return;
	const enabled = options.blink && ! state.hasFace && player.playing;
	if ( ! enabled ) {

		if ( blink.active ) {

			c.setBlink( 0 );
			blink.active = false;
			blink.t = - 1;

		}
		return;

	}
	blink.next -= dt;
	if ( blink.next <= 0 && blink.t < 0 ) {

		blink.t = 0;
		blink.next = 2.2 + Math.random() * 3.5;

	}
	if ( blink.t >= 0 ) {

		blink.t += dt;
		const x = blink.t / 0.17;
		const w = x < 0.4 ? x / 0.4 : x < 0.55 ? 1 : Math.max( 0, 1 - ( x - 0.55 ) / 0.45 );
		c.setBlink( w );
		blink.active = true;
		if ( x >= 1 ) blink.t = - 1;

	}

}

const timer = new THREE.Timer();
timer.connect( document ); // no time jump after the tab was in the background
function frame( timestamp ) {

	timer.update( timestamp );
	const dt = Math.min( timer.getDelta(), 0.1 );
	player.update( dt );
	updateBlink( dt );
	state.character?.updateFace();
	stage.render();
	if ( player.playing || state.scrubbing ) updateTimeline();
	requestAnimationFrame( frame );

}

// ---------------------------------------------------------------- start

async function start() {

	applyOptions();
	ui.speed.value = '1';
	ui.loop.checked = true;
	requestAnimationFrame( frame );

	try {

		state.manifest = await fetchJson( DATA_URL + 'manifest.json' );

	} catch ( error ) {

		console.warn( error );
		const fileProtocol = location.protocol === 'file:';
		showOverlay( fileProtocol
			? 'This page has to be served over HTTP to load its data.<br>Run <code>npx serve</code> or <code>python -m http.server</code> in this folder and open the address it prints.'
			: 'No character data found in <code>data/</code>.<br>Build it with <code>node tools/build-data.mjs --models &lt;folder&gt; --anims &lt;folder&gt;</code>,<br>or use <b>Open FBX…</b> to view your own FBX files.', { error: true } );
		return;

	}
	if ( state.manifest.title ) $( 'collection-title' ).textContent = state.manifest.title;
	renderCharacterList();
	const fromHash = readHash();
	const first = characterEntry( fromHash.character ) ? fromHash.character : state.manifest.characters[ 0 ]?.id;
	if ( ! first ) {

		showOverlay( 'The manifest lists no characters.', { error: true } );
		return;

	}
	await selectCharacter( first, { clipName: fromHash.clipName, clipGroup: fromHash.clipGroup, source: fromHash.source } );

}

// ?debug exposes the viewer's state in the console
if ( new URLSearchParams( location.search ).has( 'debug' ) ) Object.assign( window, { viewer: { state, stage, player, shared, options } } );

start();
