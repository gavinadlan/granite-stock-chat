// Environment is read and validated once per cold start. A missing required
// variable fails the Lambda init instead of surfacing later as a confusing error.
import { z } from 'zod';

// Secrets are injected only into the functions that use them, so they are optional
// here; the code that needs one returns 503 when it is absent.
const optionalSecret = z
  .string()
  .optional()
  .transform((v) => v || undefined);

const EnvSchema = z.object({
  STAGE: z.string().min(1),
  // Chat LLM backend, chosen per stage in SSM (/stockai/{stage}/llm-provider). Replicate is the fallback adapter.
  LLM_PROVIDER: z.enum(['watsonx', 'replicate']).default('watsonx'),
  // Replicate model id (projection endpoint and the Replicate chat adapter).
  LLM_MODEL: z.string().min(1).default('ibm-granite/granite-3.3-8b-instruct'),
  REPLICATE_API_KEY: optionalSecret,
  WATSONX_API_KEY: optionalSecret,
  WATSONX_PROJECT_ID: optionalSecret,
  // Regional endpoint, e.g. https://us-south.ml.cloud.ibm.com
  WATSONX_URL: z.string().url().optional().or(z.literal('').transform(() => undefined)),
  // watsonx models in order of preference (SSM /stockai/{stage}/llm-models, comma separated). On 429/5xx the
  // chat moves on to the next one: Granite on the free plan shares a small concurrency pool.
  LLM_MODELS: z
    .string()
    .optional()
    .transform((v) => (v ?? '').split(',').map((m) => m.trim()).filter(Boolean))
    .transform((list) => (list.length ? list : ['ibm/granite-4-h-small'])),
  NEWS_API_KEY: optionalSecret,
  // Chat messages per user per day (WIB day), see services/quota.ts.
  FREE_CHAT_DAILY: z.coerce.number().int().positive().default(30),
  // DynamoDB table (serverless.yml). Unset in unit tests: the cache is then skipped.
  TABLE_NAME: z.string().optional().transform((v) => v || undefined),
});

export type Config = z.infer<typeof EnvSchema>;

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    // Name the variables only; never echo their values.
    const keys = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
    throw new Error(`Invalid environment configuration: ${keys}`);
  }
  return parsed.data;
}

export const config = loadConfig(process.env);
