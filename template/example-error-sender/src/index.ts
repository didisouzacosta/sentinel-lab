import { withSentinel } from "@didisouzacosta/sentinel/cloudflare";

// The DSN comes from a secret: npx wrangler secret put SENTINEL_DSN
// (copy it from the project's page in the Sentinel dashboard).
export type Env = {
	SENTINEL_DSN: string;
};

export default withSentinel(
	(env: Env) => ({ dsn: env.SENTINEL_DSN, release: "test-error-worker@0.0.0" }),
	{
		async fetch(): Promise<Response> {
			// Randomly throw an error to test the Sentinel integration
			if (Math.random() < 0.5) {
				throw new Error("Oops! Random failure occurred");
			}
			return new Response("Hello World!");
		},
	},
);
