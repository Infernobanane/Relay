import { GoogleGenAI, FinishReason } from '@google/genai';
import { z } from 'zod';
import { adapter, meter, tokens } from './generation.ts';

const baseUrl = 'https://generativelanguage.googleapis.com';
export const generateGemini = adapter(
  'gemini',
  ({ apiKey, signal, model, instructions, input, maxOutput, transport }) => {
    const path = baseUrl + '/v1beta/models/' + model;
    const contents = [{ role: 'user', parts: [{ text: input }] }];
    const systemInstruction = { parts: [{ text: instructions }] };
    const client = new GoogleGenAI({
      apiKey,
      enterprise: false,
      apiVersion: 'v1beta',
      httpOptions: {
        baseUrl,
        timeout: 20000,
        retryOptions: { attempts: 1 },
        fetch: (url, options) => {
          if (url !== path + ':generateContent') throw new Error('Unexpected Gemini endpoint');
          return transport(url, { ...options, redirect: 'error' });
        },
      },
    });
    return {
      async count() {
        // The SDK countTokens helper for the Developer API omits systemInstruction.
        // Count the full generation request through Google's REST endpoint instead.
        const result = await transport(path + ':countTokens', {
          method: 'POST',
          signal,
          redirect: 'error',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            generateContentRequest: { model: 'models/' + model, contents, systemInstruction },
          }),
        });
        if (!result.ok)
          throw Object.assign(new Error('Token count rejected'), { status: result.status });
        return z.object({ totalTokens: z.number() }).parse(await result.json()).totalTokens;
      },
      async generate() {
        const response = await client.models.generateContent({
          model,
          contents,
          config: {
            systemInstruction,
            abortSignal: signal,
            maxOutputTokens: maxOutput,
            candidateCount: 1,
            automaticFunctionCalling: { disable: true },
            responseModalities: ['TEXT'],
          },
        });
        const id =
          response.responseId && /^[a-zA-Z0-9_-]{1,200}$/.test(response.responseId)
            ? response.responseId
            : undefined;
        const usage = response.usageMetadata;
        const thoughts = usage?.thoughtsTokenCount ?? 0;
        const visible = usage?.candidatesTokenCount ?? 0;
        const output = tokens(thoughts) && tokens(visible) ? thoughts + visible : undefined;
        const prompt = usage?.promptTokenCount;
        const outcome =
          tokens(prompt) &&
          tokens(output) &&
          usage?.totalTokenCount === prompt + output &&
          (usage.toolUsePromptTokenCount ?? 0) === 0
            ? meter(prompt, output, usage.cachedContentTokenCount ?? 0, id)
            : 'unknown';
        const candidate = response.candidates?.[0];
        const blocked =
          !!response.promptFeedback?.blockReason ||
          candidate?.finishReason === FinishReason.SAFETY ||
          !!candidate?.safetyRatings?.some((s) => s.blocked);
        const parts = candidate?.content?.parts;
        const text =
          !blocked &&
          response.candidates?.length === 1 &&
          candidate?.finishReason === FinishReason.STOP &&
          parts?.every(
            (p) => typeof p.text === 'string' && !p.functionCall && !p.executableCode && !p.inlineData,
          )
            ? parts
                .filter((p) => !p.thought)
                .map((p) => p.text)
                .join('')
            : undefined;
        return { id, text, outcome, blocked };
      },
    };
  },
);
