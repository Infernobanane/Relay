import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { localProposal, parseSuggestion, assign } from '../../apps/api/src/providers/planner.ts';
import { testConnection, previewRequest } from '../../libs/contracts/agents.ts';
import { planDraft, suggestion } from '../../libs/contracts/plans.ts';
const team = ['Atlas', 'Nova', 'Iris'].map((name, i) => ({
  id: randomUUID(),
  name,
  version: 1,
  lead: i === 0,
  active: true,
  instructions: 'Plane.',
  connection: testConnection,
}));
await test('Plan · Zyklen, Doppelungen, unbekannte Vorgänger und externe Anweisungen zurückweisen', () => {
  const base = localProposal('Inventar mit 30 Plätzen');
  const build = base.steps[0]!;
  assert.ok(suggestion.safeParse(base).success);
  for (const steps of [
    [],
    [build, build],
    [{ ...build, requires: ['unknown'] }],
    [{ ...build, requires: ['build'] }],
    [{ ...build, requires: ['verify'] }, ...base.steps.slice(1)],
    [build, { ...build, key: 'other', requires: ['build', 'build'] }],
    [{ ...build, tool: 'execute' }],
    Array.from({ length: 9 }, (_, i) => ({ ...build, key: 's' + i })),
  ]) {
    assert.equal(parseSuggestion(JSON.stringify({ ...base, steps })), undefined);
  }
  assert.equal(parseSuggestion('kein JSON'), undefined);
  assert.equal(
    previewRequest.safeParse({
      profileId: randomUUID(),
      revision: 1,
      version: 1,
      sourceIds: [],
      planKey: 'build',
    }).success,
    false,
  );
});
await test('Plan · manuelle Zuordnung übernehmen, entzogene Profile neu wählen', () => {
  const first = assign(localProposal('30 Plätze im Inventar'), team);
  assert.ok(planDraft.safeParse(first).success);
  assert.deepEqual(
    first.steps.map((s) => s.profileId),
    team.map((p) => p.id),
  );
  const next = localProposal('40 Plätze im Inventar');
  first.steps[0]!.profileId = team[1]!.id;
  first.steps[0]!.manual = true;
  const changed = assign(next, team, first);
  assert.equal(changed.steps[0]?.profileId, team[1]?.id);
  assert.equal(
    assign(
      next,
      team.filter((p) => p.name !== 'Nova'),
      first,
    ).steps[0]?.profileId,
    null,
  );
  assert.match(changed.steps[2]!.criteria, /39, 40 und 41/);
  assert.equal(
    planDraft.safeParse({
      ...first,
      steps: [{ ...first.steps[0], requires: ['verify'] }, ...first.steps.slice(1)],
    }).success,
    false,
  );
});
