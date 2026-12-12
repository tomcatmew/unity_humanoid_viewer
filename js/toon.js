// Toon and outline materials, an approximation of the game's character shader:
// two-tone lighting with a tinted shadow, a rim light, signed-distance-field face shadows
// (the game's A_face_b map) and inverted-hull outlines along smoothed normals.
import * as THREE from 'three';

// Uniforms shared by every material, so lighting and outline settings change in one place.
export const shared = {
	lightDir: { value: new THREE.Vector3( 0.4, 0.55, 0.75 ).normalize() },
	lightColor: { value: new THREE.Color( 1, 0.98, 0.96 ) },
	brightness: { value: 1 },
	rimStrength: { value: 0.25 },
	faceShadowOn: { value: 1 },
	pixelScale: { value: 0.001 },
	debugView: { value: 0 },
};

const SHADOW_TINT = {
	face: [ 0.93, 0.76, 0.74 ],
	skin: [ 0.91, 0.72, 0.70 ],
	hair: [ 0.70, 0.68, 0.80 ],
	cloth: [ 0.70, 0.70, 0.80 ],
	stocking: [ 0.62, 0.60, 0.70 ],
	weapon: [ 0.55, 0.56, 0.64 ],
};

const commonVertex = /* glsl */ `
	#include <morphinstance_vertex>
	#include <beginnormal_vertex>
	#include <morphnormal_vertex>
	#include <skinbase_vertex>
	#include <skinnormal_vertex>
	#include <begin_vertex>
	#include <morphtarget_vertex>
	#include <skinning_vertex>
`;

const toonVertex = /* glsl */ `
	#include <common>
	#include <morphtarget_pars_vertex>
	#include <skinning_pars_vertex>

	#ifdef FACE_SHADOW
		attribute vec2 faceUv;
		varying vec2 vFaceUv;
	#endif
	varying vec2 vUv;
	varying vec3 vWorldNormal;
	varying vec3 vWorldPosition;

	void main() {

		vUv = uv;
		#ifdef FACE_SHADOW
			vFaceUv = faceUv;
		#endif
		${commonVertex}
		vec4 worldPosition = modelMatrix * vec4( transformed, 1.0 );
		vWorldPosition = worldPosition.xyz;
		vWorldNormal = normalize( mat3( modelMatrix ) * objectNormal );
		gl_Position = projectionMatrix * viewMatrix * worldPosition;

	}
`;

const toonFragment = /* glsl */ `
	uniform sampler2D map;
	uniform vec3 baseColor;
	uniform vec3 lightDir;
	uniform vec3 lightColor;
	uniform vec3 shadowTint;
	uniform float brightness;
	uniform float rimStrength;
	uniform float shadeThreshold;
	uniform float shadeSoftness;
	uniform int debugView;

	#ifdef FACE_SHADOW
		uniform sampler2D faceShadowMap;
		uniform float faceShadowOn;
		uniform vec3 headForward;
		uniform vec3 headRight;
		uniform vec3 headUp;
		varying vec2 vFaceUv;
	#endif

	varying vec2 vUv;
	varying vec3 vWorldNormal;
	varying vec3 vWorldPosition;

	void main() {

		vec3 albedo = texture2D( map, vUv ).rgb * baseColor;
		vec3 N = normalize( vWorldNormal );
		vec3 V = normalize( cameraPosition - vWorldPosition );
		float halfLambert = dot( N, lightDir ) * 0.5 + 0.5;

		#ifdef FACE
			// the game keeps the face lit (_FIXEDSHADOW); its shadow comes from the SDF map below
			float lit = 1.0;
		#else
			float lit = smoothstep( shadeThreshold - shadeSoftness, shadeThreshold + shadeSoftness, halfLambert );
		#endif

		#ifdef FACE_SHADOW
			// Light direction in the head's horizontal plane. The map stores, per texel, how far the
			// light may turn away from the front before that texel falls into shadow. It is drawn for
			// light from the character's left (U grows toward her left); mirror U for light from her right.
			vec3 Lh = lightDir - headUp * dot( lightDir, headUp );
			float lh = length( Lh );
			if ( lh > 1e-4 && faceShadowOn > 0.5 ) {

				Lh /= lh;
				float front = dot( headForward, Lh );
				float side = dot( headRight, Lh );
				vec2 suv = vec2( side > 0.0 ? 1.0 - vFaceUv.x : vFaceUv.x, vFaceUv.y );
				vec4 sdf = texture2D( faceShadowMap, suv );
				float threshold = 0.5 - 0.5 * front;
				float faceLit = smoothstep( threshold - 0.01, threshold + 0.01, sdf.r );
				lit = mix( lit, faceLit, step( 0.5, sdf.a ) );

			}
		#endif

		vec3 shade = mix( shadowTint, vec3( 1.0 ), lit ) * lightColor;
		float rim = pow( 1.0 - clamp( dot( N, V ), 0.0, 1.0 ), 4.0 ) * rimStrength * ( 0.35 + 0.65 * lit );
		vec3 color = albedo * shade * brightness + albedo * rim;

		if ( debugView == 1 ) color = albedo;
		#ifdef FACE_SHADOW
			if ( debugView == 2 ) color = texture2D( faceShadowMap, vFaceUv ).rgb;
		#endif

		gl_FragColor = vec4( color, 1.0 );
		#include <tonemapping_fragment>
		#include <colorspace_fragment>

	}
`;

const outlineVertex = /* glsl */ `
	#include <common>
	#include <morphtarget_pars_vertex>
	#include <skinning_pars_vertex>

	attribute vec3 smoothNormal;
	uniform float outlineWidth;
	uniform float pixelScale;
	varying vec2 vUv;

	void main() {

		vUv = uv;
		#include <morphinstance_vertex>
		vec3 objectNormal = smoothNormal;
		#include <morphnormal_vertex>
		#include <skinbase_vertex>
		#include <skinnormal_vertex>
		#include <begin_vertex>
		#include <morphtarget_vertex>
		#include <skinning_vertex>
		vec4 mvPosition = modelViewMatrix * vec4( transformed, 1.0 );
		vec3 n = normalize( normalMatrix * objectNormal );
		float depth = max( - mvPosition.z, 0.05 );
		// about constant on screen, thinner when the camera is far away
		float pixels = outlineWidth * clamp( 3.0 / depth, 0.4, 1.0 );
		mvPosition.xyz += n * pixels * pixelScale * depth;
		gl_Position = projectionMatrix * mvPosition;

	}
`;

const outlineFragment = /* glsl */ `
	uniform sampler2D map;
	uniform vec3 outlineColor;
	uniform float outlineMix;
	varying vec2 vUv;

	void main() {

		vec3 albedo = texture2D( map, vUv ).rgb;
		gl_FragColor = vec4( mix( albedo * albedo * 0.45, outlineColor, outlineMix ), 1.0 );
		#include <tonemapping_fragment>
		#include <colorspace_fragment>

	}
`;

const white = new THREE.DataTexture( new Uint8Array( [ 255, 255, 255, 255 ] ), 1, 1 );
white.colorSpace = THREE.SRGBColorSpace;
white.needsUpdate = true;

/**
 * @param {object} spec material settings from character.json ({ kind, outlineWidth, outlineColor, ... })
 * @param {{ map?: THREE.Texture, color?: THREE.Color, faceShadowMap?: THREE.Texture }} textures
 */
export function createToonMaterial( name, spec, textures ) {

	const kind = spec.kind || 'cloth';
	const uniforms = {
		...shared,
		map: { value: textures.map || white },
		baseColor: { value: textures.color ? textures.color.clone() : new THREE.Color( 1, 1, 1 ) },
		shadowTint: { value: new THREE.Color().fromArray( SHADOW_TINT[ kind ] || SHADOW_TINT.cloth ) },
		shadeThreshold: { value: kind === 'hair' ? 0.47 : 0.5 },
		shadeSoftness: { value: kind === 'weapon' ? 0.06 : 0.035 },
	};
	const defines = {};
	if ( kind === 'face' ) {

		defines.FACE = '';
		if ( textures.faceShadowMap ) {

			defines.FACE_SHADOW = '';
			Object.assign( uniforms, {
				faceShadowMap: { value: textures.faceShadowMap },
				headForward: { value: new THREE.Vector3( 0, 0, 1 ) },
				headRight: { value: new THREE.Vector3( - 1, 0, 0 ) },
				headUp: { value: new THREE.Vector3( 0, 1, 0 ) },
			} );

		}

	}
	const material = new THREE.ShaderMaterial( {
		name,
		uniforms,
		defines,
		vertexShader: toonVertex,
		fragmentShader: toonFragment,
	} );
	material.userData.kind = kind;
	material.userData.faceShadow = 'FACE_SHADOW' in defines;
	return material;

}

export function createOutlineMaterial( name, spec, toonMaterial ) {

	const color = spec.outlineColor || [ 0, 0, 0, 1 ];
	return new THREE.ShaderMaterial( {
		name: name + ' (outline)',
		uniforms: {
			pixelScale: shared.pixelScale,
			map: toonMaterial.uniforms.map,
			outlineWidth: { value: ( spec.outlineWidth ?? 3 ) * 0.42 },
			outlineColor: { value: new THREE.Color( color[ 0 ], color[ 1 ], color[ 2 ] ) },
			outlineMix: { value: color[ 3 ] ?? 1 },
		},
		vertexShader: outlineVertex,
		fragmentShader: outlineFragment,
		side: THREE.BackSide,
	} );

}
