import { setTimeout as wait } from 'node:timers/promises';
import { type AgentContext, simulationResult } from '../../../../libs/contracts/agents.ts';

type Scenario = 'success' | 'failure' | 'delay' | 'missing-usage' | 'queued';

// The server chooses the scenario. No transport, credentials or tools.
export async function simulate(
  context: AgentContext,
  scenario: Scenario = 'success',
  signal?: AbortSignal,
) {
  // Give the user a chance to stop a running local simulation.
  if (scenario === 'queued') await wait(2500, undefined, { signal });
  if (scenario === 'failure') throw new Error('Simulierter Anbieterfehler');
  if (scenario === 'delay') await wait(100);
  const { task, profile, sources, revision } = context;
  const extra =
    sources.length === 1 ? 'eine zusätzliche Quelle' : sources.length + ' zusätzliche Quellen';
  const contents = sources.length
    ? 'den Auftrag, die Profilanweisungen und ' + extra
    : 'den Auftrag und die Profilanweisungen';
  const inputCharacters = [profile.instructions, task, ...sources.map((source) => source.body)].reduce(
    (sum, value) => sum + Array.from(value).length,
    0,
  );
  return simulationResult.parse({
    text: `Testantwort von ${profile.name} für Revision ${revision}. Ich habe ${contents} erhalten.`,
    usage: scenario === 'missing-usage' ? null : { inputCharacters },
  });
}
