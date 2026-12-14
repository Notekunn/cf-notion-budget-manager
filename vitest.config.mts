import { defineWorkersConfig } from '@cloudflare/vitest-pool-workers/config';

export default defineWorkersConfig({
	test: {
		poolOptions: {
			workers: {
				wrangler: { configPath: './wrangler.toml' },
				// Tests mock the AI binding; never open a remote Workers AI session.
				remoteBindings: false,
			},
		},
	},
});
