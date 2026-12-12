// Loads a character (model, textures, weapons) and prepares it for playback: toon materials,
// outline meshes, a node lookup for animation binding and the head frame for face shadows.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createToonMaterial, createOutlineMaterial } from './toon.js';

const gltfLoader = new GLTFLoader();

class TextureSet {

	constructor( baseUrl, anisotropy ) {

		this.baseUrl = baseUrl;
		this.anisotropy = anisotropy;
		this.cache = new Map();
		this.pending = [];
		this.loader = new THREE.TextureLoader();

	}

	get( path, { color = true } = {} ) {

		if ( ! path ) return null;
		const url = this.baseUrl + path;
		let texture = this.cache.get( url );
		if ( texture ) return texture;
		texture = new THREE.Texture();
		this.pending.push( new Promise( ( resolve ) => {

			this.loader.load( url, ( loaded ) => {

				texture.image = loaded.image;
				texture.needsUpdate = true;
				resolve();

			}, undefined, () => {

				console.warn( 'Texture failed to load:', url );
				resolve();

			} );

		} ) );
		texture.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
		texture.anisotropy = color ? this.anisotropy : 1;
		texture.wrapS = texture.wrapT = color ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
		this.cache.set( url, texture );
		return texture;

	}

	ready() {

		return Promise.all( this.pending );

	}

}

// Converts the materials of a loaded model to toon materials and adds outline meshes.
export function prepareModel( root, materialSpecs, textures, options = {} ) {

	const materials = new Map();
	const outlines = [];
	const meshes = [];
	const toonFor = ( name ) => {

		let m = materials.get( name );
		if ( m ) return m;
		const spec = materialSpecs[ name ] || options.defaultSpec || { kind: 'cloth' };
		const custom = options.materialFor ? options.materialFor( name ) : null;
		m = createToonMaterial( name, spec, custom || {
			map: textures.get( spec.map ),
			faceShadowMap: spec.faceShadowMap ? textures.get( spec.faceShadowMap, { color: false } ) : null,
		} );
		m.userData.spec = spec;
		materials.set( name, m );
		return m;

	};

	root.traverse( ( o ) => {

		if ( o.isMesh ) meshes.push( o );

	} );

	for ( const mesh of meshes ) {

		const geometry = mesh.geometry;
		if ( geometry.attributes._smoothnormal ) geometry.setAttribute( 'smoothNormal', geometry.attributes._smoothnormal );
		else if ( ! geometry.attributes.smoothNormal ) geometry.setAttribute( 'smoothNormal', geometry.attributes.normal );
		if ( geometry.attributes.uv1 ) geometry.setAttribute( 'faceUv', geometry.attributes.uv1 );
		if ( ! geometry.attributes.uv ) {

			geometry.setAttribute( 'uv', new THREE.BufferAttribute( new Float32Array( geometry.attributes.position.count * 2 ), 2 ) );

		}

		const source = Array.isArray( mesh.material ) ? mesh.material : [ mesh.material ];
		const toon = source.map( ( m ) => toonFor( m.name ) );
		mesh.material = Array.isArray( mesh.material ) ? toon : toon[ 0 ];
		mesh.frustumCulled = false;
		mesh.castShadow = true;

		if ( mesh.isSkinnedMesh ) {

			const outlineMaterials = toon.map( ( m ) => createOutlineMaterial( m.name, m.userData.spec, m ) );
			const outline = new THREE.SkinnedMesh( geometry, Array.isArray( mesh.material ) ? outlineMaterials : outlineMaterials[ 0 ] );
			outline.name = mesh.name + ' (outline)';
			outline.bind( mesh.skeleton, mesh.bindMatrix );
			outline.bindMode = mesh.bindMode;
			if ( mesh.morphTargetInfluences ) {

				outline.morphTargetInfluences = mesh.morphTargetInfluences; // shared: animation drives both
				outline.morphTargetDictionary = mesh.morphTargetDictionary;

			}
			outline.frustumCulled = false;
			outline.userData.isOutline = true;
			mesh.add( outline );
			outlines.push( outline );

		}

	}

	return { materials: [ ...materials.values() ], outlines };

}

// Name lookup for animation binding, plus the rest pose (call before anything is animated).
export function collectNodes( root ) {

	const nodes = new Map();
	const rest = new Map();
	const morphMeshes = [];
	root.traverse( ( o ) => {

		if ( o.userData.isOutline ) return;
		if ( o.name && ! nodes.has( o.name ) ) {

			nodes.set( o.name, o );
			rest.set( o.name, { position: o.position.clone(), quaternion: o.quaternion.clone(), scale: o.scale.clone() } );

		}
		if ( o.isMesh && o.morphTargetDictionary && Object.keys( o.morphTargetDictionary ).length ) morphMeshes.push( o );

	} );
	return { nodes, rest, morphMeshes };

}

/**
 * A loaded character with its weapons.
 */
export class Character {

	constructor( { id, info, root, model, nodes, weapons, materials, outlines } ) {

		this.id = id;
		this.info = info;
		this.root = root; // add this to the scene
		this.model = model;
		this.weapons = weapons; // [{ name, root, target, mixer, socket }]
		this.materials = materials;
		this.outlines = outlines;
		// nodes of the character itself (collected before the weapons are attached to its sockets)
		Object.assign( this, nodes || collectNodes( model ) );
		this.mixer = new THREE.AnimationMixer( model );
		this.target = { nodes: this.nodes, rest: this.rest, morphMeshes: this.morphMeshes };

		this.head = this.nodes.get( 'Bip001_Head' ) || null;
		this.faceMaterials = materials.filter( ( m ) => m.userData.faceShadow );
		this._setupHeadFrame();

		this.blinkShapes = [];
		for ( const mesh of this.morphMeshes ) {

			for ( const shape of [ 'Eye_L_Close', 'Eye_R_Close' ] ) {

				const index = mesh.morphTargetDictionary[ shape ];
				if ( index !== undefined ) this.blinkShapes.push( { mesh, index } );

			}

		}

	}

	// The head's forward/right/up axes in head-bone space, from the rest pose: characters face +Z.
	_setupHeadFrame() {

		if ( ! this.head ) return;
		this.root.updateMatrixWorld( true );
		const q = this.head.getWorldQuaternion( new THREE.Quaternion() ).invert();
		this._headAxes = {
			forward: new THREE.Vector3( 0, 0, 1 ).applyQuaternion( q ),
			right: new THREE.Vector3( - 1, 0, 0 ).applyQuaternion( q ),
			up: new THREE.Vector3( 0, 1, 0 ).applyQuaternion( q ),
		};
		this._q = new THREE.Quaternion();

	}

	get hipsHeight() {

		return this.info.hipsHeight;

	}

	// Call after the pose is updated, before rendering.
	updateFace() {

		if ( ! this.head || this.faceMaterials.length === 0 ) return;
		this.head.updateWorldMatrix( true, false );
		this.head.getWorldQuaternion( this._q );
		for ( const m of this.faceMaterials ) {

			m.uniforms.headForward.value.copy( this._headAxes.forward ).applyQuaternion( this._q );
			m.uniforms.headRight.value.copy( this._headAxes.right ).applyQuaternion( this._q );
			m.uniforms.headUp.value.copy( this._headAxes.up ).applyQuaternion( this._q );

		}

	}

	setBlink( weight ) {

		for ( const { mesh, index } of this.blinkShapes ) mesh.morphTargetInfluences[ index ] = weight;

	}

	setWeaponsVisible( visible ) {

		for ( const w of this.weapons ) w.root.visible = visible;

	}

	setOutlinesVisible( visible ) {

		for ( const o of this.outlines ) o.visible = visible;
		for ( const w of this.weapons ) for ( const o of w.outlines ) o.visible = visible;

	}

	dispose() {

		this.mixer.stopAllAction();
		for ( const w of this.weapons ) w.mixer.stopAllAction();
		const textures = new Set();
		this.root.traverse( ( o ) => {

			if ( o.isMesh ) {

				if ( ! o.userData.isOutline ) o.geometry.dispose();
				for ( const m of Array.isArray( o.material ) ? o.material : [ o.material ] ) {

					for ( const u of Object.values( m.uniforms || {} ) ) if ( u.value?.isTexture ) textures.add( u.value );
					m.dispose();

				}

			}

		} );
		for ( const t of textures ) t.dispose();
		this.root.removeFromParent();

	}

}

/**
 * @param {string} baseUrl folder of the character (ends with '/')
 * @param {object} info character.json
 * @param {{ anisotropy?: number }} options
 */
export async function loadCharacter( baseUrl, info, { anisotropy = 4 } = {} ) {

	const textures = new TextureSet( baseUrl, anisotropy );
	const [ gltf, ...weaponGltfs ] = await Promise.all( [
		gltfLoader.loadAsync( baseUrl + info.model ),
		...info.weapons.map( ( w ) => gltfLoader.loadAsync( baseUrl + w.model ) ),
	] );

	const model = gltf.scene;
	model.name = info.id;
	const prepared = prepareModel( model, info.materials, textures );
	const nodes = collectNodes( model );
	const root = new THREE.Group();
	root.name = info.id + ' (root)';
	root.add( model );

	const weapons = info.weapons.map( ( w, i ) => {

		const weaponRoot = weaponGltfs[ i ].scene;
		weaponRoot.name = w.name;
		const prep = prepareModel( weaponRoot, w.materials, textures, { defaultSpec: { kind: 'weapon' } } );
		const socket = model.getObjectByName( w.socket );
		( socket || model ).add( weaponRoot );
		const nodes = collectNodes( weaponRoot );
		return {
			name: w.name,
			root: weaponRoot,
			socket: w.socket,
			outlines: prep.outlines,
			materials: prep.materials,
			mixer: new THREE.AnimationMixer( weaponRoot ),
			target: nodes,
		};

	} );

	await textures.ready();
	return new Character( {
		id: info.id,
		info,
		root,
		model,
		nodes,
		weapons,
		materials: [ ...prepared.materials, ...weapons.flatMap( ( w ) => w.materials ) ],
		outlines: prepared.outlines,
	} );

}
