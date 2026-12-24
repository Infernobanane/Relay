import Anthropic from '@anthropic-ai/sdk';
import { adapter, meter, tokens } from './generation.ts';

export const generateAnthropic = adapter(
  'anthropic',
  ({ apiKey, signal, model, instructions, input, maxOutput, transport }) => {
    const client = new Anthropic({
      apiKey,
      baseURL: 'https://api.anthropic.com',
      maxRetries: 0,
      timeout: 20000,
      logLevel: 'off',
      fetch: transport,
      fetchOptions: { redirect: 'error' },
    });
    const request = {
      model,
      system: instructions,
      messages: [{ role: 'user' as const, content: input }],
    };
    return {
      count: async () => (await client.messages.countTokens(request, { signal })).input_tokens,
      async generate() {
        const response = await client.messages.create(
          { ...request, max_tokens: maxOutput, service_tier: 'standard_only' },
          { signal },
        );
        const id = /^msg_[a-zA-Z0-9_-]{1,200}$/.test(response.id) ? response.id : undefined;
        const usage = response.usage;
        const cached = usage?.cache_read_input_tokens ?? 0;
        // Anthropic reports cache reads separately. We never request cache writes.
        const outcome =
          tokens(usage?.input_tokens) && tokens(cached) && (usage.cache_creation_input_tokens ?? 0) === 0
            ? meter(usage.input_tokens + cached, usage.output_tokens, cached, id)
            : 'unknown';
        const text =
          response.stop_reason === 'end_turn' &&
          response.content?.every((block) => block.type === 'text')
            ? response.content.map((block) => block.text).join('\n')
            : undefined;
        return { id, outcome, text, blocked: response.stop_reason === 'refusal' };
      },
    };
  },
);
