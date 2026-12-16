import { ComeetCaptionUpload } from './comeet-caption-upload';

describe('ComeetCaptionUpload', () => {
	let requests: { url: string; headers: Record<string, string>; body: any }[];
	let answers: (() => Promise<Response>)[];
	let upload: ComeetCaptionUpload;
	const ok = () => Promise.resolve(new Response('{}'));
	const utterance = (segmentId: string, text: string, startedAt = 1000, endedAt = 2500.4) => ({
		segmentId,
		text,
		isFinal: true,
		startedAt,
		endedAt
	});

	beforeEach(() => {
		jasmine.clock().install();
		jasmine.clock().mockDate(new Date(50_000));
		requests = [];
		answers = [];
		upload = new ComeetCaptionUpload('standup', () => 'the-token', ((url: string, init: RequestInit) => {
			requests.push({
				url,
				headers: init.headers as Record<string, string>,
				body: JSON.parse(init.body as string)
			});
			return (answers.shift() ?? ok)();
		}) as typeof fetch);
	});

	afterEach(() => {
		upload.stop();
		jasmine.clock().uninstall();
	});

	/** Lets a request that was answered finish. */
	const settle = async () => {
		for (let turn = 0; turn < 5; turn++) await Promise.resolve();
	};

	it('sends the finished utterances every few seconds, with when they were spoken and when they are sent', () => {
		upload.add(utterance('a-1', 'Did the invoice fix land?'), 'TR_1');
		upload.add(utterance('a-2', '', 4000, 4300), 'TR_1');
		expect(requests).toEqual([]);

		jasmine.clock().tick(5000);

		expect(requests).toEqual([
			{
				url: '/api/captions',
				headers: { Authorization: 'Bearer the-token', 'Content-Type': 'application/json' },
				body: {
					room: 'standup',
					sentMs: 55_000,
					captions: [
						{ id: 'a-1', trackId: 'TR_1', startMs: 1000, endMs: 2500, text: 'Did the invoice fix land?' },
						{ id: 'a-2', trackId: 'TR_1', startMs: 4000, endMs: 4300, text: '' }
					]
				}
			}
		]);
	});

	it('sends nothing while nothing was said, and no text that is still changing', () => {
		upload.add({ segmentId: 'a-1', text: 'Did the', isFinal: false }, 'TR_1');

		jasmine.clock().tick(20_000);

		expect(requests).toEqual([]);
	});

	it('sends an utterance again after a request failed', async () => {
		answers = [
			() => Promise.reject(new Error('offline')),
			() => Promise.resolve(new Response('', { status: 502 }))
		];
		upload.add(utterance('a-1', 'Hello.'), 'TR_1');

		jasmine.clock().tick(5000);
		await settle();
		upload.add(utterance('a-2', 'Anyone?'), 'TR_1');
		jasmine.clock().tick(5000);
		await settle();
		jasmine.clock().tick(5000);
		await settle();
		jasmine.clock().tick(5000);

		expect(requests.map(({ body }) => body.captions.map(({ id }: { id: string }) => id))).toEqual([
			['a-1'],
			['a-1', 'a-2'],
			['a-1', 'a-2']
		]);
	});

	it('sends what is left when the captions stop', () => {
		upload.add(utterance('a-1', 'Bye.'), 'TR_1');

		upload.stop();

		expect(requests.length).toBe(1);
		jasmine.clock().tick(20_000);
		expect(requests.length).toBe(1);
	});
});
