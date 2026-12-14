import { describe, expect, it, vi } from 'vitest';
import { AI_CLASSIFIER_TIMEOUT_MS, suggestCategoryAndJar, type AiRunner } from '../src/ai-classifier';

const categories = [
	{ id: 'cat-food', name: 'Dining Out', icon: '🍜' },
	{ id: 'cat-transport', name: 'Transport' },
];
const jars = [
	{ id: 'jar-nec', name: 'NEC' },
	{ id: 'jar-play', name: 'PLAY' },
];
const input = { name: 'phở bò', context: '💵 Amount: 50,000\n🔁 Type: OUT', categories, jars };

function aiReturning(result: unknown) {
	const run = vi.fn(async () => result);
	return { ai: { run } as AiRunner, run };
}

function clefAnswers(category: string, jar: string) {
	return {
		model: 'clef',
		answers: {
			category: { type: 'choice', choice: category, probabilities: {}, confidence: 0.9 },
			jar: { type: 'choice', choice: jar, probabilities: {}, confidence: 0.9 },
		},
		usage: { input_tokens: 10, output_tokens: 0 },
	};
}

describe('suggestCategoryAndJar', () => {
	it('defaults to Clef and sends choice questions keyed by option index', async () => {
		const { ai, run } = aiReturning(clefAnswers('o0', 'o0'));

		const result = await suggestCategoryAndJar({ AI: ai }, input);

		expect(result).toEqual({ category: categories[0], jar: jars[0] });
		expect(run).toHaveBeenCalledWith('@cf/cloudflare/clef', {
			model: 'clef',
			state: expect.stringContaining('phở bò'),
			questions: {
				category: {
					type: 'choice',
					instructions: expect.any(String),
					criteria: { o0: 'Dining Out', o1: 'Transport' },
				},
				jar: {
					type: 'choice',
					instructions: expect.any(String),
					criteria: { o0: expect.stringContaining('NEC (Necessities'), o1: expect.stringContaining('PLAY (Play') },
				},
			},
		});
		expect((run.mock.calls[0] as unknown[])[1]).toEqual(expect.objectContaining({ state: expect.stringContaining('Type: OUT') }));
	});

	it('uses the clef-flash selector when configured', async () => {
		const { ai, run } = aiReturning(clefAnswers('o1', 'o1'));

		const result = await suggestCategoryAndJar({ AI: ai, AI_CLASSIFIER_MODEL: '@cf/cloudflare/clef-flash' }, input);

		expect(result).toEqual({ category: categories[1], jar: jars[1] });
		expect(run).toHaveBeenCalledWith('@cf/cloudflare/clef-flash', expect.objectContaining({ model: 'clef-flash' }));
	});

	it('uses chat messages with JSON mode for non-Clef models', async () => {
		const { ai, run } = aiReturning({ response: '{"category":"o1","jar":"o0"}' });
		const model = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';

		const result = await suggestCategoryAndJar({ AI: ai, AI_CLASSIFIER_MODEL: model }, input);

		expect(result).toEqual({ category: categories[1], jar: jars[0] });
		expect(run).toHaveBeenCalledWith(
			model,
			expect.objectContaining({
				messages: expect.any(Array),
				response_format: expect.objectContaining({
					type: 'json_schema',
					json_schema: expect.objectContaining({
						properties: {
							category: { type: 'string', enum: ['o0', 'o1'] },
							jar: { type: 'string', enum: ['o0', 'o1'] },
						},
					}),
				}),
			}),
		);
	});

	it('accepts an already-parsed chat response object', async () => {
		const { ai } = aiReturning({ response: { category: 'o0', jar: 'o1' } });

		const result = await suggestCategoryAndJar({ AI: ai, AI_CLASSIFIER_MODEL: '@cf/some/other-model' }, input);

		expect(result).toEqual({ category: categories[0], jar: jars[1] });
	});

	it('returns null when the model picks an option that does not exist', async () => {
		const { ai } = aiReturning(clefAnswers('o9', 'o0'));

		await expect(suggestCategoryAndJar({ AI: ai }, input)).resolves.toBeNull();
	});

	it('returns null when the chat model replies with invalid JSON', async () => {
		const { ai } = aiReturning({ response: 'Dining Out / NEC' });

		await expect(suggestCategoryAndJar({ AI: ai, AI_CLASSIFIER_MODEL: '@cf/some/other-model' }, input)).resolves.toBeNull();
	});

	it('returns null when the AI call throws (quota, plan, network)', async () => {
		const ai = { run: vi.fn(async () => Promise.reject(new Error('429 daily free allocation used'))) } as AiRunner;

		await expect(suggestCategoryAndJar({ AI: ai }, input)).resolves.toBeNull();
	});

	it('returns null when the AI does not answer in time', async () => {
		vi.useFakeTimers();
		try {
			const ai = { run: vi.fn(() => new Promise<unknown>(() => {})) } as AiRunner;
			const pending = suggestCategoryAndJar({ AI: ai }, input);
			await vi.advanceTimersByTimeAsync(AI_CLASSIFIER_TIMEOUT_MS);
			await expect(pending).resolves.toBeNull();
		} finally {
			vi.useRealTimers();
		}
	});

	it('treats prototype keys as chat models, not Clef', async () => {
		const { ai, run } = aiReturning({ response: '{"category":"o0","jar":"o0"}' });

		await suggestCategoryAndJar({ AI: ai, AI_CLASSIFIER_MODEL: 'toString' }, input);

		expect(run).toHaveBeenCalledWith('toString', expect.objectContaining({ messages: expect.any(Array) }));
	});

	it('skips the AI without a binding or with fewer than two options', async () => {
		const { ai, run } = aiReturning(clefAnswers('o0', 'o0'));

		await expect(suggestCategoryAndJar({}, input)).resolves.toBeNull();
		await expect(suggestCategoryAndJar({ AI: ai }, { ...input, jars: [jars[0]!] })).resolves.toBeNull();
		expect(run).not.toHaveBeenCalled();
	});
});
