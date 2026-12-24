import OpenAI from 'openai';
import { adapter, meter } from './generation.ts';

export const generateOpenAI = adapter(
  'openai',
  ({ apiKey, signal, model, instructions, input, maxOutput, transport }) => {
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
    const request = { model, instructions, input };
    return {
      count: async () => (await client.responses.inputTokens.count(request, { signal })).input_tokens,
      async generate() {
        const response = await client.responses.create(
          {
            ...request,
            store: false,
            truncation: 'disabled',
            service_tier: 'default',
            max_output_tokens: maxOutput,
          },
          { signal },
        );
        const id = /^resp_[a-zA-Z0-9_-]{1,200}$/.test(response.id) ? response.id : undefined;
        const usage = response.usage;
        return {
          id,
          text: response.status === 'completed' ? response.output_text : undefined,
          outcome: meter(
            usage?.input_tokens,
            usage?.output_tokens,
            usage?.input_tokens_details?.cached_tokens ?? 0,
            id,
          ),
        };
      },
    };
  },
);
