import { inject, Service } from '@angular/core';
import { AssetsService } from './assets.service';

/**
 * Service responsible for managing sound effects within the application.
 */
@Service()
export class SoundService {
	private readonly assets = inject(AssetsService);

	private participantJoinedAudio?: HTMLAudioElement;
	private roleUpgradedAudio?: HTMLAudioElement;
	private roleDowngradedAudio?: HTMLAudioElement;
	private meetingEndingSoonAudio?: HTMLAudioElement;
	private handRaisedAudio?: HTMLAudioElement;
	private audioContext?: AudioContext;
	private lastChime = 0;

	/**
	 * comeet: a soft two-note chime when someone else joins the meeting. Synthesised (two sine tones with
	 * a gentle attack and a long decay, rising a fourth), quiet enough not to interrupt the conversation.
	 * Several joins within a second chime once.
	 */
	playOtherParticipantJoinedChime(): void {
		const now = Date.now();

		if (now - this.lastChime < 1000) return;

		this.lastChime = now;

		try {
			const ctx = (this.audioContext ??= new AudioContext());

			if (ctx.state === 'suspended') void ctx.resume();

			const out = ctx.createGain();
			out.gain.value = 0.12;
			out.connect(ctx.destination);
			const t0 = ctx.currentTime + 0.02;
			// E5 then A5, each with a quiet octave partial for a bell-like tone
			[
				{ freq: 659.25, at: 0 },
				{ freq: 880, at: 0.16 }
			].forEach(({ freq, at }) => {
				[
					{ mult: 1, level: 1 },
					{ mult: 2, level: 0.18 }
				].forEach(({ mult, level }) => {
					const osc = ctx.createOscillator();
					const env = ctx.createGain();
					osc.type = 'sine';
					osc.frequency.value = freq * mult;
					const start = t0 + at;
					env.gain.setValueAtTime(0, start);
					env.gain.linearRampToValueAtTime(level, start + 0.015);
					env.gain.exponentialRampToValueAtTime(0.0001, start + 0.9);
					osc.connect(env).connect(out);
					osc.start(start);
					osc.stop(start + 0.95);
				});
			});
		} catch (error) {
			console.warn('Could not play the join chime', error);
		}
	}

	/**
	 * Plays a sound to indicate that a participant has joined the meeting.
	 */
	playParticipantJoinedSound(): void {
		this.participantJoinedAudio ??= this.createAudio(this.assets.participantJoinedSound);
		this.play(this.participantJoinedAudio);
	}

	/**
	 * Plays a sound to indicate that a participant's role has been upgraded.
	 */
	playParticipantRoleUpgradedSound(): void {
		this.roleUpgradedAudio ??= this.createAudio(this.assets.roleUpgradedSound);
		this.play(this.roleUpgradedAudio);
	}

	/**
	 * Plays a sound to indicate that a participant's role has been downgraded.
	 */
	playParticipantRoleDowngradedSound(): void {
		this.roleDowngradedAudio ??= this.createAudio(this.assets.roleDowngradedSound);
		this.play(this.roleDowngradedAudio);
	}

	/**
	 * Plays a sound to indicate that a duration-limited meeting is about to end.
	 */
	playMeetingEndingSoonSound(): void {
		this.meetingEndingSoonAudio ??= this.createAudio(this.assets.meetingEndingSoonSound);
		this.play(this.meetingEndingSoonAudio);
	}

	/**
	 * Plays a sound to indicate that a participant has raised their hand.
	 */
	playHandRaisedSound(): void {
		this.handRaisedAudio ??= this.createAudio(this.assets.handRaisedSound);
		this.play(this.handRaisedAudio);
	}

	private createAudio(src: string): HTMLAudioElement {
		const audio = new Audio(src);
		audio.volume = 0.4;
		return audio;
	}

	private play(audio: HTMLAudioElement): void {
		audio.currentTime = 0;
		audio.play().catch(() => {});
	}
}
