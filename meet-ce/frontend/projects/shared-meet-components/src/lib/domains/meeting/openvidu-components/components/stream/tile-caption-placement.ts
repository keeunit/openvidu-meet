/** A box on screen, as `getBoundingClientRect()` gives it. */
export interface Box {
	left: number;
	right: number;
	top: number;
	bottom: number;
}

/** Space kept between a tile's subtitle and the subtitles at the bottom of the meeting (px). */
export const CAPTION_GAP = 8;
/** The tile's padding around its subtitle (px), which the subtitle keeps to the tile's top edge too. */
const TILE_PADDING = 8;
/** One line of the smallest subtitle with its padding (px): with less room, the subtitle cannot be read. */
const MIN_ROOM = 28;
/** No tile subtitle is taller than this (px): three lines of the largest text with their padding. */
const MAX_CAPTION_HEIGHT = 100;

/** Where a tile's subtitle goes: raised by `lift` px and at most `room` px tall, or not on the tile at all. */
export type CaptionPlacement = { lift: number; room: number | null } | 'no-room';

/**
 * comeet: keeps a video tile's subtitle clear of the subtitles at the bottom of the meeting, which lie over the
 * tiles. The tile's subtitle sits at the bottom of its tile; where the bottom ones would cover it, it moves up to
 * end above them, and gets shorter if the tile has less room than it needs there. Without room for a single line,
 * the subtitle cannot be shown on the tile ('no-room').
 *
 * @param tile the video tile
 * @param restingBottom the bottom edge of the tile's subtitle when it is not raised
 * @param bar the subtitles at the bottom of the meeting, `null` when there are none
 */
export function placeTileCaption(tile: Box, restingBottom: number, bar: Box | null): CaptionPlacement {
	const clear = { lift: 0, room: null };

	if (!bar || bar.right <= tile.left || bar.left >= tile.right) return clear;

	const ceiling = bar.top - CAPTION_GAP;

	// below the subtitle, or above anywhere it could reach
	if (ceiling >= restingBottom || bar.bottom + CAPTION_GAP <= restingBottom - MAX_CAPTION_HEIGHT) return clear;

	const room = ceiling - (tile.top + TILE_PADDING);

	return room < MIN_ROOM ? 'no-room' : { lift: restingBottom - ceiling, room };
}

/** The box around several boxes, `null` for none. */
export function boxAround(boxes: Box[]): Box | null {
	if (!boxes.length) return null;

	return {
		left: Math.min(...boxes.map((box) => box.left)),
		right: Math.max(...boxes.map((box) => box.right)),
		top: Math.min(...boxes.map((box) => box.top)),
		bottom: Math.max(...boxes.map((box) => box.bottom))
	};
}

/**
 * comeet: keeps the subtitle of a video tile clear of the captions at the bottom of the meeting for as long as
 * those are shown: on every frame, since they grow with each word and the tiles move and resize.
 *
 * @param tile the tile's element, with its subtitle in a `.tile-caption-layer` child while it shows one
 * @param bar the element around the captions at the bottom of the meeting, its parts marked `data-caption-bar`
 * @param onNoRoom called when the tile has no room left for its subtitle
 * @returns a function that stops it and lets the subtitle back down
 */
export function keepTileCaptionClear(tile: HTMLElement, bar: HTMLElement, onNoRoom: () => void): () => void {
	let layer: HTMLElement | null = null;
	let lift = 0;

	const update = () => {
		const shown = tile.querySelector<HTMLElement>(':scope > .tile-caption-layer');

		if (shown !== layer) {
			layer = shown;
			lift = 0;
		}

		const caption = layer?.firstElementChild;

		if (!layer || !caption) return;

		const parts = Array.from(bar.querySelectorAll('[data-caption-bar]:not(:empty)'), (part) =>
			part.getBoundingClientRect()
		);
		const placement = placeTileCaption(
			tile.getBoundingClientRect(),
			caption.getBoundingClientRect().bottom + lift,
			boxAround(parts)
		);

		if (placement === 'no-room') {
			onNoRoom();

			return;
		}

		if (placement.lift !== lift) {
			lift = placement.lift;
			layer.style.setProperty('--caption-lift', `${lift}px`);
		}

		layer.style.setProperty('--caption-room', placement.room === null ? '100vh' : `${placement.room}px`);
	};

	let frame = requestAnimationFrame(function next() {
		frame = requestAnimationFrame(next);
		update();
	});

	update();

	return () => {
		cancelAnimationFrame(frame);
		layer?.style.removeProperty('--caption-lift');
		layer?.style.removeProperty('--caption-room');
	};
}
