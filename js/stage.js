// Renderer, camera, orbit controls, floor and the shadow-casting light.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { shared } from './toon.js';

export class Stage {

	constructor( canvas ) {

		this.canvas = canvas;
		this.renderer = new THREE.WebGLRenderer( { canvas, antialias: true, alpha: true, powerPreference: 'high-performance' } );
		this.renderer.setPixelRatio( Math.min( window.devicePixelRatio, 2 ) );
		this.renderer.outputColorSpace = THREE.SRGBColorSpace;
		this.renderer.setClearColor( 0x000000, 0 );
		this.renderer.shadowMap.enabled = true;
		this.renderer.shadowMap.type = THREE.PCFShadowMap;

		this.scene = new THREE.Scene();
		this.camera = new THREE.PerspectiveCamera( 30, 1, 0.03, 100 );
		this.camera.position.set( 0.9, 1.25, 3.6 );

		this.controls = new OrbitControls( this.camera, canvas );
		this.controls.target.set( 0, 0.9, 0 );
		this.controls.enableDamping = true;
		this.controls.dampingFactor = 0.12;
		this.controls.minDistance = 0.25;
		this.controls.maxDistance = 14;
		this.controls.screenSpacePanning = true;
		this.controls.autoRotateSpeed = 1.6;
		this.controls.update();

		// floor: soft grid and a shadow catcher; lit by one overhead light that only casts shadows
		this.floor = new THREE.Group();
		const grid = new THREE.GridHelper( 12, 48, 0x4a5163, 0x2c313d );
		grid.material.transparent = true;
		grid.material.opacity = 0.55;
		grid.material.depthWrite = false;
		// fade the grid out with distance from the centre
		grid.material.onBeforeCompile = ( shader ) => {

			shader.vertexShader = shader.vertexShader
				.replace( '#include <common>', '#include <common>\nvarying vec2 vGridPosition;' )
				.replace( '#include <begin_vertex>', '#include <begin_vertex>\nvGridPosition = position.xz;' );
			shader.fragmentShader = shader.fragmentShader
				.replace( '#include <common>', '#include <common>\nvarying vec2 vGridPosition;' )
				.replace( '#include <opaque_fragment>', '#include <opaque_fragment>\ngl_FragColor.a *= 1.0 - smoothstep( 1.2, 5.5, length( vGridPosition ) );' );

		};
		this.floor.add( grid );
		const catcher = new THREE.Mesh( new THREE.PlaneGeometry( 12, 12 ), new THREE.ShadowMaterial( { opacity: 0.32 } ) );
		catcher.rotation.x = - Math.PI / 2;
		catcher.position.y = 0.002;
		catcher.receiveShadow = true;
		catcher.renderOrder = 2;
		this.floor.add( catcher );
		this.scene.add( this.floor );

		this.sun = new THREE.DirectionalLight( 0xffffff, 1 );
		this.sun.position.set( 0.6, 6, 2.2 );
		this.sun.castShadow = true;
		this.sun.shadow.mapSize.set( 2048, 2048 );
		const s = this.sun.shadow.camera;
		s.left = - 2.5; s.right = 2.5; s.top = 2.5; s.bottom = - 2.5; s.near = 1; s.far = 12;
		this.sun.shadow.bias = - 0.0004;
		this.sun.shadow.radius = 3;
		this.scene.add( this.sun, this.sun.target );

		this.lightFollowsCamera = true;
		this.lightAngle = THREE.MathUtils.degToRad( 35 );
		this.lightElevation = THREE.MathUtils.degToRad( 30 );

		this._size = new THREE.Vector2();
		new ResizeObserver( () => this.resize() ).observe( canvas.parentElement );
		this.resize();

	}

	resize() {

		const el = this.canvas.parentElement;
		const w = Math.max( 1, el.clientWidth ), h = Math.max( 1, el.clientHeight );
		this.renderer.setSize( w, h, false );
		this.camera.aspect = w / h;
		this.camera.updateProjectionMatrix();
		this._updatePixelScale();

	}

	_updatePixelScale() {

		this.renderer.getSize( this._size );
		// world size of one CSS pixel at distance 1 from the camera
		shared.pixelScale.value = 2 * Math.tan( THREE.MathUtils.degToRad( this.camera.fov / 2 ) ) / this._size.y;

	}

	// Key light for the toon shading: from the camera's upper left (or fixed in the world).
	updateLight() {

		const dir = shared.lightDir.value;
		if ( this.lightFollowsCamera ) {

			const view = new THREE.Vector3().subVectors( this.camera.position, this.controls.target ).setY( 0 );
			const az = Math.atan2( view.x, view.z ) - this.lightAngle;
			dir.set( Math.sin( az ) * Math.cos( this.lightElevation ), Math.sin( this.lightElevation ), Math.cos( az ) * Math.cos( this.lightElevation ) );

		} else {

			const az = this.lightAngle;
			dir.set( Math.sin( az ) * Math.cos( this.lightElevation ), Math.sin( this.lightElevation ), Math.cos( az ) * Math.cos( this.lightElevation ) );

		}
		dir.normalize();

	}

	/**
	 * Camera presets around a character of the given height, facing +Z.
	 * @param {'full'|'upper'|'face'|'side'} view
	 */
	frame( view, { height = 1.6, center = new THREE.Vector3(), head = null } = {} ) {

		const fov = THREE.MathUtils.degToRad( this.camera.fov );
		const fit = ( h ) => ( h / 2 ) / Math.tan( fov / 2 ) * 1.12;
		let target, dist, dir;
		switch ( view ) {

			case 'face':
				target = head ? head.clone().sub( center ).add( new THREE.Vector3( 0, 0.07, 0 ) ) : new THREE.Vector3( 0, height * 0.9, 0 );
				dist = fit( 0.42 ); dir = new THREE.Vector3( 0.18, 0.04, 1 ); break;
			case 'upper':
				target = new THREE.Vector3( 0, height * 0.74, 0 ); dist = fit( 0.95 ); dir = new THREE.Vector3( 0.3, 0.08, 1 ); break;
			case 'side':
				target = new THREE.Vector3( 0, height * 0.52, 0 ); dist = fit( height * 1.15 ); dir = new THREE.Vector3( 1, 0.1, 0.02 ); break;
			default:
				target = new THREE.Vector3( 0, height * 0.52, 0 ); dist = fit( height * 1.15 ); dir = new THREE.Vector3( 0.28, 0.12, 1 );

		}
		target.add( center );
		this.controls.target.copy( target );
		this.camera.position.copy( target ).addScaledVector( dir.normalize(), dist );
		this.controls.update();

	}

	render() {

		this.controls.update();
		this.updateLight();
		this.renderer.render( this.scene, this.camera );

	}

}
