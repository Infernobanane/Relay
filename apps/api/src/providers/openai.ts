import OpenAI from 'openai';
import { openAIConnection, type AgentContext } from '../../../../libs/contracts/agents.ts';
import type { Quote } from '../../../../libs/contracts/billing.ts';
import type { Outcome } from '../billing/ledger.ts';
import type { simulate } from './simulation.ts';

export interface Generation {
  output?: Awaited<ReturnType<typeof simulate>>;
  outcome: Outcome;
  reason: string;
  unresolvedId?: string;
}

export async function generateOpenAI(
  apiKey: string,
  context: AgentContext,
  quote: Quote,
  stop: AbortSignal,
  authorize: () => Promise<boolean>,
  transport: typeof fetch = globalThis.fetch,
): Promise<Generation> {
  if (
    !apiKey ||
    stop.aborted ||
    context.profile.connection.key !== 'openai' ||
    quote.book !== 'live' ||
    quote.model !== openAIConnection.model
  )
    return { reason: 'openai_unavailable', outcome: 'release' };

  const signal = AbortSignal.any([stop, AbortSignal.timeout(20000)]);
  let sent = false;
  try {
    const client = new OpenAI({
      apiKey,
      baseURL: 'https://api.openai.com/v1',
      organization: null,
      project: null,
      maxRetries: 0,
      timeout: 20000,
      logLevel: 'off',
      fetch: transport,
      fetchOptions: { redirect: 'error' },
    });
    // Only user-reviewed text crosses the boundary. Never spread a DB record here.
    const request = {
      model: quote.model,
      instructions: context.profile.instructions,
      input: JSON.stringify({
        task: context.task,
        sources: context.sources.map((source) => source.body),
      }),
    };
    const count = await client.responses.inputTokens.count(request, { signal });
    if (
      !Number.isSafeInteger(count.input_tokens) ||
      count.input_tokens <= 0 ||
      count.input_tokens > quote.maxInput
    )
      return { reason: 'openai_input_limit', outcome: 'release' };
    if (signal.aborted || !(await authorize()) || signal.aborted)
      return { reason: 'openai_revoked', outcome: 'release' };

    sent = true;
    const response = await client.responses.create(
      {
        ...request,
        store: false,
        truncation: 'disabled',
        service_tier: 'default',
        max_output_tokens: quote.maxOutput,
      },
      { signal },
    );
    const providerId = /^resp_[a-zA-Z0-9_-]{1,200}$/.test(response.id) ? response.id : undefined;
    const usage = response.usage;
    const cached = usage?.input_tokens_details?.cached_tokens ?? 0;
    const valid = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 2147483647;
    const outcome: Outcome =
      usage &&
      valid(usage.input_tokens) &&
      usage.input_tokens > 0 &&
      valid(usage.output_tokens) &&
      valid(cached) &&
      cached <= usage.input_tokens
        ? {
            input: usage.input_tokens,
            output: usage.output_tokens,
            cached,
            providerId,
          }
        : 'unknown';
    const unresolvedId = outcome === 'unknown' ? providerId : undefined;
    const text = response.output_text?.trim();
    if (response.status !== 'completed' || !text || text.includes('\0') || text.length > 10000)
      return { reason: 'openai_incomplete', outcome, unresolvedId };
    const inputCharacters = [
      context.profile.instructions,
      context.task,
      ...context.sources.map((s) => s.body),
    ].reduce((n, value) => n + Array.from(value).length, 0);
    return {
      output: { text, usage: { inputCharacters } },
      outcome,
      unresolvedId,
      reason: 'openai_completed',
    };
  } catch (error) {
    const status: unknown = error instanceof OpenAI.APIError ? error.status : undefined;
    if (status === 401 || status === 403) return { reason: 'openai_credentials', outcome: 'release' };
    if (status === 429) return { reason: 'openai_throttled', outcome: 'release' };
    if (status === 400 || status === 404 || status === 422)
      return { reason: 'openai_rejected', outcome: 'release' };
    // Never log provider error messages or infer zero cost after a lost response.
    return {
      reason: signal.aborted ? 'openai_aborted' : 'openai_unavailable',
      outcome: sent ? 'unknown' : 'release',
    };
  }
}
