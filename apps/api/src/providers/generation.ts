import type { AgentContext } from '../../../../libs/contracts/agents.ts';
import { catalog, openAiModel, type LiveProvider } from '../../../../libs/contracts/providers.ts';
import type { Quote } from '../../../../libs/contracts/billing.ts';
import type { Meter, Outcome } from '../billing/ledger.ts';
import type { simulate } from './simulation.ts';

export interface Generation {
  output?: Awaited<ReturnType<typeof simulate>>;
  outcome: Outcome;
  reason: string;
  unresolvedId?: string;
}
interface Reply {
  text?: string;
  blocked?: boolean;
  outcome: Meter | 'unknown';
  id?: string;
}
interface Request {
  model: string;
  instructions: string;
  input: string;
  signal: AbortSignal;
  apiKey: string;
  maxOutput: number;
  transport: typeof fetch;
}
interface Adapter {
  count(): Promise<number | undefined>;
  generate(): Promise<Reply>;
}
export function tokens(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 2147483647;
}
export function meter(
  input: unknown,
  output: unknown,
  cached: unknown,
  providerId?: string,
): Meter | 'unknown' {
  return tokens(input) && input > 0 && tokens(output) && tokens(cached) && cached <= input
    ? { input, output, cached, providerId }
    : 'unknown';
}

// All external adapters share the same two-stage consent and settlement rules.
// Only the reviewed text fields enter the provider-specific request builder.
export function adapter(provider: LiveProvider, build: (req: Request) => Adapter) {
  return async (
    apiKey: string,
    context: AgentContext,
    quote: Quote,
    stop: AbortSignal,
    authorize: () => Promise<boolean>,
    transport: typeof fetch = globalThis.fetch,
  ): Promise<Generation> => {
    const reject = (code: string, outcome: Outcome = 'release'): Generation => ({
      reason: provider + '_' + code,
      outcome,
    });
    if (
      !apiKey ||
      stop.aborted ||
      context.profile.connection.key !== provider ||
      quote.provider !== provider ||
      quote.book !== 'live' ||
      quote.model !== context.profile.connection.model ||
      (provider === 'openai'
        ? !openAiModel.safeParse(quote.model).success
        : quote.model !== catalog[provider].model) ||
      quote.maxOutput !== catalog[provider].maxOutput
    )
      return reject('unavailable');
    const signal = AbortSignal.any([stop, AbortSignal.timeout(20000)]);
    let sent = false;
    try {
      const client = build({
        model: quote.model,
        apiKey,
        signal,
        transport,
        maxOutput: quote.maxOutput,
        instructions: context.profile.instructions,
        input: JSON.stringify({ task: context.task, sources: context.sources.map((s) => s.body) }),
      });
      const count = await client.count();
      if (!tokens(count) || count === 0 || count > quote.maxInput) return reject('input_limit');
      if (signal.aborted || !(await authorize()) || signal.aborted) return reject('revoked');
      sent = true;
      const { text: content, outcome, id, blocked } = await client.generate();
      const unresolvedId = outcome === 'unknown' ? id : undefined;
      const text = content?.trim();
      if (blocked || !text || text.includes('\0') || text.length > 10000)
        return { ...reject(blocked ? 'safety' : 'incomplete', outcome), unresolvedId };
      const inputCharacters = [
        context.profile.instructions,
        context.task,
        ...context.sources.map((s) => s.body),
      ].reduce((n, value) => n + Array.from(value).length, 0);
      return {
        output: { text, usage: { inputCharacters } },
        outcome,
        unresolvedId,
        reason: provider + '_completed',
      };
    } catch (error) {
      // Never log provider error messages or infer zero cost after a lost response.
      const status = error instanceof Error && 'status' in error ? error.status : undefined;
      if (status === 401 || status === 403) return reject('credentials');
      if (status === 429) return reject('throttled');
      if (status === 400 || status === 404 || status === 422) return reject('rejected');
      return reject(signal.aborted ? 'aborted' : 'unavailable', sent ? 'unknown' : 'release');
    }
  };
}
