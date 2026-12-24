// Loaded only in the isolated E2E child. No real network fallback.
globalThis.fetch = async (target, init) => {
  const url = String(target);
  const body = JSON.parse(init.body);
  const decoded = JSON.parse(body.input);
  const planning =
    decoded.task.startsWith('Entwirf das Inventar mit 30 Plätzen.\n\nPlanungsauftrag · ') &&
    decoded.sources.length === 0;
  if (
    body.instructions !== 'Prüfe die Anforderungen.' ||
    (!planning &&
      body.input !==
        JSON.stringify({
          task: 'Entwirf das Inventar mit 30 Plätzen.',
          sources: ['Gleiche Gegenstände stapeln.'],
        }))
  )
    throw new Error('Nicht freigegebene Eingabe');
  if (url === 'https://api.openai.com/v1/responses/input_tokens')
    return Response.json({ object: 'response.input_tokens', input_tokens: 100 });
  if (
    url !== 'https://api.openai.com/v1/responses' ||
    body.store !== false ||
    body.max_output_tokens !== 1024
  )
    throw new Error('Unerwartete Anfrage');
  return Response.json({
    id: 'resp_test',
    object: 'response',
    status: 'completed',
    output: [
      {
        type: 'message',
        role: 'assistant',
        content: [
          {
            type: 'output_text',
            text: planning
              ? '{"goal":"Unzulässig","steps":[]}'
              : 'Fasse gleiche Gegenstände in einem Platz zusammen.',
            annotations: [],
          },
        ],
      },
    ],
    usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 40 }, output_tokens: 20 },
  });
};
