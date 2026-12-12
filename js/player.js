// Plays one clip on the character and the matching clips on its weapons, on a shared clock,
// so the timeline can be scrubbed and stepped frame by frame.
import * as THREE from 'three';

export class Player extends EventTarget {

	constructor() {

		super();
		this.time = 0;
		this.duration = 0;
		this.fps = 30;
		this.frames = 0;
		this.playing = true;
		this.speed = 1;
		this.loop = true;
		this.bindings = [];

	}

	/**
	 * @param {{ mixer: THREE.AnimationMixer, clip: THREE.AnimationClip }[]} bindings
	 * @param {{ duration: number, fps: number, frames: number, keepTime?: boolean }} timing
	 */
	set( bindings, { duration, fps, frames, keepTime = false } ) {

		this.clear();
		for ( const { mixer, clip } of bindings ) {

			const action = mixer.clipAction( clip );
			action.setLoop( THREE.LoopOnce, 1 );
			action.clampWhenFinished = true;
			action.play();
			this.bindings.push( { mixer, clip, action } );

		}
		this.duration = duration;
		this.fps = fps;
		this.frames = frames;
		this.time = keepTime ? Math.min( this.time, duration ) : 0;
		this.apply();
		this._emit();

	}

	clear() {

		for ( const { mixer, clip, action } of this.bindings ) {

			action.stop();
			mixer.uncacheAction( clip );
			mixer.uncacheClip( clip );

		}
		this.bindings = [];

	}

	update( delta ) {

		if ( this.playing && this.duration > 0 ) {

			this.time += delta * this.speed;
			if ( this.time > this.duration ) {

				if ( this.loop ) this.time %= this.duration;
				else {

					this.time = this.duration;
					this.playing = false;
					this._emit();

				}

			}

		}
		this.apply();

	}

	// Evaluate every action at the current time (mixer.update(0) evaluates without advancing).
	apply() {

		const mixers = new Set();
		for ( const { mixer, clip, action } of this.bindings ) {

			action.enabled = true;
			action.paused = false;
			action.time = Math.min( this.time, clip.duration );
			mixers.add( mixer );

		}
		for ( const mixer of mixers ) mixer.update( 0 );

	}

	get frame() {

		return Math.round( this.time * this.fps );

	}

	seek( time ) {

		this.time = Math.min( Math.max( 0, time ), this.duration );
		this.apply();
		this._emit();

	}

	step( frames ) {

		this.playing = false;
		const last = Math.max( 0, this.frames - 1 );
		let f = Math.round( this.time * this.fps ) + frames;
		if ( this.loop ) f = ( ( f % ( last + 1 ) ) + ( last + 1 ) ) % ( last + 1 );
		else f = Math.min( Math.max( 0, f ), last );
		this.seek( f / this.fps );

	}

	setPlaying( playing ) {

		if ( playing && ! this.loop && this.time >= this.duration ) this.time = 0;
		this.playing = playing;
		this._emit();

	}

	_emit() {

		this.dispatchEvent( new Event( 'change' ) );

	}

}
