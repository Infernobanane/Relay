import { suggestion, type Suggestion, type PlanDraft } from '../../../../libs/contracts/plans.ts';
import type { AgentProfile } from '../../../../libs/contracts/agents.ts';

function capacity(task: string) {
  const n = task.match(/\b(\d{1,5})\s*(?:Plätz|Platz|Slots?)/iu)?.[1];
  return n ? Number(n) : null;
}
export function checks(task: string) {
  const n = capacity(task);
  return n
    ? `Prüfe ${n - 1}, ${n} und ${n + 1} verschiedene Gegenstände sowie Speichern und Wiederbeitritt.`
    : 'Prüfe einen regulären Fall, einen Grenzfall und eine fehlerhafte Eingabe.';
}
export function localProposal(task: string): Suggestion {
  const inventory = /inventar|gegenständ|plätze|slots/iu.test(task);
  const n = capacity(task);
  return {
    goal: inventory
      ? 'Inventar' + (n ? ' mit ' + n + ' Plätzen' : '') + ' umsetzen und prüfen'
      : task.slice(0, 320),
    steps: [
      {
        key: 'build',
        title: inventory ? 'Stapellogik' : 'Umsetzung',
        role: 'lead',
        test: false,
        requires: [],
        result: inventory
          ? 'Luau-Funktion zum Einfügen und Stapeln von Gegenständen'
          : 'Lösung mit nachvollziehbaren Arbeitsschritten',
        criteria: inventory
          ? 'Gleiche Gegenstände stapeln. Bei vollem Inventar bleibt der Bestand erhalten.'
          : 'Die Lösung deckt die Anforderungen der aktuellen Revision ab.',
      },
      {
        key: 'store',
        title: inventory ? 'Speicherung' : 'Randbedingungen',
        role: 'specialist',
        test: false,
        requires: [],
        result: inventory
          ? 'Speicherformat und Ladeablauf für den Wiedereinstieg'
          : 'Liste der Risiken und offenen Fragen',
        criteria: inventory
          ? 'Anzahl und Zuordnung der Gegenstände bleiben nach dem Laden erhalten.'
          : 'Für jedes Risiko ist eine Gegenmaßnahme benannt.',
      },
      {
        key: 'verify',
        title: inventory ? 'Inventar prüfen' : 'Ergebnis prüfen',
        role: 'review',
        test: true,
        requires: ['build', 'store'],
        result: 'Prüfplan mit Eingaben und Sollwerten',
        criteria: checks(task),
      },
    ],
  };
}

export function parseSuggestion(text: string) {
  try {
    return suggestion.safeParse(JSON.parse(text) as unknown).data;
  } catch {
    return undefined;
  }
}
export function describePlan(value: Suggestion) {
  return [
    'Planvorschlag · ' + value.goal,
    ...value.steps.map((s, i) => `${i + 1}. ${s.title} · ${s.result}\nAbnahme · ${s.criteria}`),
  ].join('\n\n');
}

// Role aliases keep profile names and identifiers out of external planning prompts.
export function assign(value: Suggestion, profiles: AgentProfile[], previous?: PlanDraft): PlanDraft {
  const lead = profiles.find((p) => p.lead);
  const others = profiles.filter((p) => !p.lead);
  const find = (name: string) => others.find((p) => p.name.toLowerCase() === name);
  const specialist = find('nova') ?? others[0] ?? lead;
  const review = find('iris') ?? others.find((p) => p.id !== specialist?.id) ?? lead;
  return {
    goal: value.goal,
    steps: value.steps.map(({ role, ...step }) => {
      const manual = previous?.steps.find((s) => s.key === step.key && s.manual);
      const chosen = manual
        ? profiles.find((p) => p.id === manual.profileId)
        : { lead, specialist, review }[role];
      return { ...step, manual: !!manual, profileId: chosen?.id ?? null, version: chosen?.version ?? 1 };
    }),
  };
}
