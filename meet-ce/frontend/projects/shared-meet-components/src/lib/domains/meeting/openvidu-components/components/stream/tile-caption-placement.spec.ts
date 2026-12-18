import { boxAround, CAPTION_GAP, keepTileCaptionClear, placeTileCaption } from './tile-caption-placement';

describe('placeTileCaption', () => {
	// a tile filling a 1200 x 700 meeting; its subtitle rests 48 px above the tile's bottom
	const tile = { left: 0, right: 1200, top: 0, bottom: 700 };
	const resting = 652;
	const bar = (top: number, bottom: number, left = 300, right = 900) => ({ left, right, top, bottom });

	it('leaves the subtitle at the bottom of its tile while the meeting shows none at its bottom', () => {
		expect(placeTileCaption(tile, resting, null)).toEqual({ lift: 0, room: null });
	});

	it('raises the subtitle to end above the subtitles at the bottom of the meeting', () => {
		// what the screenshot showed: one line at the bottom of the meeting, over the subtitle of the large tile
		expect(placeTileCaption(tile, resting, bar(640, 676))).toEqual({ lift: 20, room: 624 });
		expect(placeTileCaption(tile, resting, bar(446, 676))).toEqual({ lift: 214, room: 430 });
	});

	it('never leaves the two overlapping, wherever the bottom subtitles are', () => {
		for (let top = -50; top <= 750; top += 7) {
			for (const height of [20, 36, 90, 230]) {
				const placement = placeTileCaption(tile, resting, bar(top, top + height));

				if (placement === 'no-room') continue;

				const bottom = resting - placement.lift;
				const highestTop = bottom - Math.min(100, placement.room ?? 100);

				expect(bottom <= top - CAPTION_GAP || highestTop >= top + height + CAPTION_GAP)
					.withContext(`bottom subtitles at ${top}..${top + height}`)
					.toBeTrue();
				expect(highestTop).toBeGreaterThanOrEqual(tile.top);
			}
		}
	});

	it('leaves a subtitle alone that the bottom subtitles do not reach', () => {
		expect(placeTileCaption(tile, resting, bar(660, 690))).toEqual({ lift: 0, room: null }); // below it
		expect(placeTileCaption(tile, resting, bar(100, 300))).toEqual({ lift: 0, room: null }); // far above it
		expect(placeTileCaption({ ...tile, right: 280 }, resting, bar(640, 676))).toEqual({ lift: 0, room: null });
		expect(placeTileCaption({ ...tile, left: 920 }, resting, bar(640, 676))).toEqual({ lift: 0, room: null });
	});

	it('shortens the subtitle when the tile has little room above the bottom subtitles', () => {
		const low = { left: 0, right: 1200, top: 500, bottom: 700 };

		expect(placeTileCaption(low, resting, bar(560, 676))).toEqual({ lift: 100, room: 44 });
	});

	it('gives up the tile when not even one line fits above the bottom subtitles', () => {
		const low = { left: 0, right: 1200, top: 500, bottom: 700 };

		expect(placeTileCaption(low, resting, bar(540, 676))).toBe('no-room');
		expect(placeTileCaption(low, resting, bar(446, 676))).toBe('no-room');
	});
});

describe('boxAround', () => {
	it('spans all boxes', () => {
		expect(boxAround([])).toBeNull();
		expect(
			boxAround([
				{ left: 10, right: 50, top: 5, bottom: 20 },
				{ left: 0, right: 30, top: 25, bottom: 40 }
			])
		).toEqual({ left: 0, right: 50, top: 5, bottom: 40 });
	});
});

describe('keepTileCaptionClear', () => {
	// The layout of the meeting, as far as it matters here: a tile with its subtitle at the bottom, and the
	// captions at the bottom of the meeting laid over it (the styles are those of the two components).
	const host = document.createElement('div');
	const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

	const overlap = (a: Element, b: Element) => {
		const [x, y] = [a.getBoundingClientRect(), b.getBoundingClientRect()];

		return x.left < y.right && y.left < x.right && x.top < y.bottom && y.top < x.bottom;
	};

	let tile: HTMLElement;
	let caption: HTMLElement;
	let bar: HTMLElement;
	let wrapper: HTMLElement;
	let stop: () => void;
	let noRoom: jasmine.Spy;

	const say = (speaker: string, text: string) => {
		const item = document.createElement('div');

		item.style.cssText = 'font: 500 20px/1.5 sans-serif; text-align: center; max-width: 100%';
		item.textContent = `${speaker}: ${text}`;
		wrapper.appendChild(item);

		return item;
	};

	beforeEach(() => {
		host.style.cssText = 'position: fixed; left: 0; top: 0; width: 1000px; height: 600px';
		host.innerHTML = `
			<div class="tile" style="position: absolute; inset: 0">
				<div class="tile-caption-layer" style="position: absolute; inset: 0; display: flex; align-items: flex-end;
					justify-content: center; padding: 8px">
					<p style="display: flex; flex-direction: column; justify-content: flex-end; overflow: hidden;
						max-width: min(100%, 720px); max-height: min(89px, var(--caption-room, 100vh));
						margin: 0 0 calc(40px + var(--caption-lift, 0px)); padding: 4px 12px;
						font: 500 20px/1.35 sans-serif; text-align: center">
						<span>So, yeah, but, like, after some time, like, it will just go, go out. Yeah.</span>
					</p>
				</div>
			</div>
			<div class="bar" style="position: absolute; left: 0; right: 0; bottom: 24px; display: flex;
				flex-direction: column; align-items: center; gap: 8px">
				<div data-caption-bar style="display: flex; flex-direction: column; align-items: center; gap: 8px;
					width: calc(100% - 40px); max-height: 230px; overflow: hidden; padding: 0 20px;
					box-sizing: border-box"></div>
			</div>`;
		document.body.appendChild(host);
		tile = host.querySelector('.tile')!;
		caption = host.querySelector('p')!;
		bar = host.querySelector('.bar')!;
		wrapper = host.querySelector('[data-caption-bar]')!;
		noRoom = jasmine.createSpy('noRoom');
		stop = keepTileCaptionClear(tile, bar, noRoom);
	});

	afterEach(() => {
		stop();
		host.remove();
	});

	it('leaves the tile subtitle where it is while the bottom of the meeting shows no captions', async () => {
		const resting = caption.getBoundingClientRect().bottom;

		await frame();
		expect(caption.getBoundingClientRect().bottom).toBe(resting);
		expect(resting).toBe(600 - 8 - 40);
	});

	it('moves the tile subtitle above a caption at the bottom of the meeting, and back once it is gone', async () => {
		const resting = caption.getBoundingClientRect().bottom;
		const own = say('Peter', 'Oh, yeah.');

		expect(overlap(caption, own)).withContext('what the screenshot showed').toBeTrue();
		await frame();
		expect(overlap(caption, own)).toBeFalse();
		expect(caption.getBoundingClientRect().bottom).toBe(wrapper.getBoundingClientRect().top - CAPTION_GAP);

		own.remove();
		await frame();
		expect(caption.getBoundingClientRect().bottom).toBe(resting);
		expect(noRoom).not.toHaveBeenCalled();
	});

	it('follows the captions at the bottom of the meeting as they grow', async () => {
		const items = [say('Peter', 'Oh, yeah.')];

		for (let n = 0; n < 6; n++) {
			items.push(say('Anna', 'One more line that the bottom of the meeting has to show as well. '.repeat(n + 1)));
			await frame();
			expect(items.some((item) => overlap(caption, item)))
				.withContext(`${items.length} captions`)
				.toBeFalse();
			expect(caption.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
		}

		expect(wrapper.getBoundingClientRect().height).toBe(230);
		expect(noRoom).not.toHaveBeenCalled();
	});

	it('follows the tile when it moves or gets lower, and gives the subtitle up when the tile has no room', async () => {
		const own = say('Peter', 'Oh, yeah.');

		tile.style.inset = '380px 0 0 0'; // a low tile at the bottom, as in a grid
		await frame();
		expect(overlap(caption, own)).toBeFalse();
		expect(caption.getBoundingClientRect().top).toBeGreaterThanOrEqual(380);
		expect(noRoom).not.toHaveBeenCalled();

		say('Anna', 'A long caption at the bottom of the meeting that takes several lines there. '.repeat(12));
		await frame();
		expect(noRoom).toHaveBeenCalled();
	});

	it('lets the subtitle back down when stopped', async () => {
		const resting = caption.getBoundingClientRect().bottom;

		say('Peter', 'Oh, yeah.');
		await frame();
		stop();
		expect(caption.getBoundingClientRect().bottom).toBe(resting);
	});
});
