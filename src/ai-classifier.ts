import type { NotionOption } from './category-service';

/** Minimal shape of the Workers AI binding; keeps model ids free-form so any model can be configured. */
export interface AiRunner {
	run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

export interface ClassifierEnv {
	AI?: AiRunner;
	AI_CLASSIFIER_MODEL?: string;
}

export interface ClassificationInput {
	name: string;
	context?: string;
	categories: NotionOption[];
	jars: NotionOption[];
}

export interface Classification {
	category: NotionOption;
	jar: NotionOption;
}

export const DEFAULT_AI_CLASSIFIER_MODEL = '@cf/cloudflare/clef';

/** The webhook waits on the AI inline; past this the manual picker is faster for the user. */
export const AI_CLASSIFIER_TIMEOUT_MS = 8000;

/** Clef decision models take `{ model, state, questions }` instead of chat messages. */
const CLEF_MODEL_NAMES: Record<string, string> = {
	'@cf/cloudflare/clef': 'clef',
	'@cf/cloudflare/clef-flash': 'clef-flash',
};

const STANDARD_JAR_MEANINGS: Record<string, string> = {
	NEC: 'Necessities: food, groceries, rent, bills, transport, daily living costs',
	FFA: 'Financial freedom: investing, saving for passive income',
	LTSS: 'Long-term saving for spending: big purchases, emergencies, vacations',
	EDU: 'Education: books, courses, self-development',
	PLAY: 'Play: entertainment, treats, hobbies, fun spending',
	GIVE: 'Give: gifts, charity, donations, helping others',
};

const CATEGORY_INSTRUCTIONS = 'Which spending/income category best fits this personal finance transaction?';
const JAR_INSTRUCTIONS = 'Which budget jar (JARS money management method) should this transaction be assigned to?';

type OptionKeyMap = Map<string, NotionOption>;

function keyOptions(options: NotionOption[]): OptionKeyMap {
	return new Map(options.map((option, index) => [`o${index}`, option]));
}

function categoryLabel(option: NotionOption): string {
	return option.name;
}

function jarLabel(option: NotionOption): string {
	const meaning = STANDARD_JAR_MEANINGS[option.name.trim().toUpperCase()];
	return meaning ? `${option.name} (${meaning})` : option.name;
}

function criteria(keys: OptionKeyMap, label: (option: NotionOption) => string): Record<string, string> {
	return Object.fromEntries([...keys].map(([key, option]) => [key, label(option)]));
}

function describeTransaction(input: ClassificationInput): string {
	return [`Transaction name (typed by the user, often Vietnamese): ${input.name}`, input.context ? `Bank notification:\n${input.context}` : '']
		.filter(Boolean)
		.join('\n');
}

function asRecord(value: unknown): Record<string, any> | undefined {
	return typeof value === 'object' && value !== null ? (value as Record<string, any>) : undefined;
}

async function runClef(ai: AiRunner, model: string, input: ClassificationInput, categoryKeys: OptionKeyMap, jarKeys: OptionKeyMap) {
	const result = asRecord(
		await ai.run(model, {
			model: CLEF_MODEL_NAMES[model],
			state: describeTransaction(input),
			questions: {
				category: { type: 'choice', instructions: CATEGORY_INSTRUCTIONS, criteria: criteria(categoryKeys, categoryLabel) },
				jar: { type: 'choice', instructions: JAR_INSTRUCTIONS, criteria: criteria(jarKeys, jarLabel) },
			},
		}),
	);
	const answers = asRecord(result?.answers);
	const category = asRecord(answers?.category);
	const jar = asRecord(answers?.jar);
	console.log('AI classification confidence:', { category: category?.confidence, jar: jar?.confidence });
	return { categoryKey: category?.choice, jarKey: jar?.choice };
}

function parseChatResponse(result: unknown): Record<string, any> | undefined {
	const response = asRecord(result)?.response;
	if (typeof response === 'string') {
		try {
			return asRecord(JSON.parse(response));
		} catch {
			return undefined;
		}
	}
	return asRecord(response);
}

/** Any other Workers AI text model: chat messages plus JSON mode restricted to the option keys. */
async function runChatModel(ai: AiRunner, model: string, input: ClassificationInput, categoryKeys: OptionKeyMap, jarKeys: OptionKeyMap) {
	const listOptions = (keys: OptionKeyMap, label: (option: NotionOption) => string) =>
		[...keys].map(([key, option]) => `${key}: ${label(option)}`).join('\n');
	const result = await ai.run(model, {
		messages: [
			{
				role: 'system',
				content: 'You classify personal finance transactions. Answer only with JSON using the option keys given.',
			},
			{
				role: 'user',
				content: [
					describeTransaction(input),
					`${CATEGORY_INSTRUCTIONS}\n${listOptions(categoryKeys, categoryLabel)}`,
					`${JAR_INSTRUCTIONS}\n${listOptions(jarKeys, jarLabel)}`,
					'Reply as {"category": "<key>", "jar": "<key>"}.',
				].join('\n\n'),
			},
		],
		response_format: {
			type: 'json_schema',
			json_schema: {
				type: 'object',
				properties: {
					category: { type: 'string', enum: [...categoryKeys.keys()] },
					jar: { type: 'string', enum: [...jarKeys.keys()] },
				},
				required: ['category', 'jar'],
			},
		},
	});
	const parsed = parseChatResponse(result);
	return { categoryKey: parsed?.category, jarKey: parsed?.jar };
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error(`AI classification timed out after ${ms}ms`)), ms);
	});
	return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Suggests a category and JAR for a transaction name. Returns null whenever a suggestion
 * is unavailable (no binding, model error, quota, or an answer outside the given options)
 * so callers can fall back to manual selection.
 */
export async function suggestCategoryAndJar(env: ClassifierEnv, input: ClassificationInput): Promise<Classification | null> {
	// Clef choice questions need at least two options; with fewer the manual picker is just as fast.
	if (!env.AI || input.categories.length < 2 || input.jars.length < 2) {
		return null;
	}

	const model = env.AI_CLASSIFIER_MODEL?.trim() || DEFAULT_AI_CLASSIFIER_MODEL;
	const categoryKeys = keyOptions(input.categories);
	const jarKeys = keyOptions(input.jars);
	try {
		const run = Object.hasOwn(CLEF_MODEL_NAMES, model) ? runClef : runChatModel;
		const { categoryKey, jarKey } = await withTimeout(run(env.AI, model, input, categoryKeys, jarKeys), AI_CLASSIFIER_TIMEOUT_MS);
		const category = typeof categoryKey === 'string' ? categoryKeys.get(categoryKey) : undefined;
		const jar = typeof jarKey === 'string' ? jarKeys.get(jarKey) : undefined;
		if (!category || !jar) {
			console.warn('AI classification returned unknown options:', { model, categoryKey, jarKey });
			return null;
		}
		return { category, jar };
	} catch (error: unknown) {
		console.warn('AI classification failed:', error);
		return null;
	}
}
