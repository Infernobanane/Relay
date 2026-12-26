// Loaded only in the isolated E2E child. No real network fallback.
globalThis.fetch = async (target, init) => {
  const url = String(target);
  if (!init.body && init.headers instanceof Headers && init.redirect === 'error') {
    const h = init.headers;
    if (
      url === 'https://api.openai.com/v1/models' &&
      h.get('authorization') === 'Bearer ' + process.env.RELAY_OPENAI_API_KEY
    )
      return Response.json({
        data: [
          'gpt-4.1-mini-2025-04-14',
          'gpt-fixture',
          'gpt-fixture',
          'gpt-image-1',
          'gpt-realtime',
          'tts-1',
          'bad/value',
        ].map((id) => ({ id })),
      });
    const valid =
      (url === 'https://api.anthropic.com/v1/models/claude-haiku-4-5-20251001' &&
        h.get('x-api-key') === process.env.RELAY_ANTHROPIC_API_KEY &&
        h.get('anthropic-version') === '2023-06-01') ||
      (url === 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash' &&
        h.get('x-goog-api-key') === process.env.RELAY_GEMINI_API_KEY);
    return new Response(null, { status: valid ? 200 : 401 });
  }
  const body = JSON.parse(init.body);
  if (url.startsWith('https://api.anthropic.com/v1/messages')) {
    if (
      body.system !== 'Prüfe die Anforderungen.' ||
      body.messages.length !== 1 ||
      !body.messages[0].content.includes('Gleiche Gegenstände stapeln.')
    )
      throw new Error('Ungeprüfte Quelle');
    if (url.endsWith('/count_tokens')) return Response.json({ input_tokens: 100 });
    return Response.json({
      id: 'msg_test',
      stop_reason: 'end_turn',
      content: [
        {
          type: 'text',
          text: 'Speichere pro Stapel die Gegenstands-ID und die Anzahl. Beim Laden wird der Bestand rekonstruiert.',
        },
      ],
      usage: {
        input_tokens: 60,
        cache_read_input_tokens: 40,
        cache_creation_input_tokens: 0,
        output_tokens: 20,
      },
    });
  }
  if (url.startsWith('https://generativelanguage.googleapis.com/v1beta/models/')) {
    const request = body.generateContentRequest ?? body;
    if (
      request.systemInstruction.parts[0].text !== 'Prüfe die Anforderungen.' ||
      !request.contents[0].parts[0].text.includes('Gleiche Gegenstände stapeln.')
    )
      throw new Error('Ungeprüfte Quelle');
    if (url.endsWith(':countTokens')) return Response.json({ totalTokens: 100 });
    return Response.json({
      responseId: 'gemini_test',
      candidates: [
        {
          finishReason: 'STOP',
          content: {
            parts: [
              {
                text: 'Prüfe bei 30 belegten Plätzen, ob sich ein vorhandener Stapel noch vergrößern lässt.',
              },
            ],
          },
        },
      ],
      usageMetadata: {
        promptTokenCount: 100,
        cachedContentTokenCount: 40,
        candidatesTokenCount: 18,
        thoughtsTokenCount: 2,
        totalTokenCount: 120,
      },
    });
  }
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
          sources: process.env.RELAY_MCP_ISSUER
            ? []
            : process.env.RELAY_GITHUB_APP_ID
              ? ['local slots = 30']
              : process.env.RELAY_MCP_DEMO === 'true'
                ? ['Speichere pro Stapel die Gegenstands-ID und die Anzahl. Prüfe beides beim Laden.']
                : ['Gleiche Gegenstände stapeln.'],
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
