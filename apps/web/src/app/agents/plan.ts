import {
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
  type ElementRef,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  LucideX,
  LucideBot,
  LucideCheck,
  LucidePlus,
  LucidePencil,
  LucideRefreshCw,
  LucideArrowRight,
} from '@lucide/angular';
import {
  maxTaskCalls,
  maxCorrections,
  type AutomationState,
  type AutomationChange,
  planData,
  planDraft,
  stepLimit,
  type PlanData,
  type PlanDraft,
  type PlannedStep,
} from '../../../../../libs/contracts/plans';
import { catalog } from '../../../../../libs/contracts/providers';
import { decimal, money, units } from '../../../../../libs/contracts/billing';
import type { Entry } from '../../../../../libs/contracts/relay';
import { ChannelFeed } from '../chat/channel-feed';
import { Workspace } from '../shared/workspace';
import { failure } from '../shared/api';
import type { AgentPreviewDialog } from './preview';

@Component({
  selector: 'relay-task-plan',
  templateUrl: './plan.html',
  styleUrl: './plan.css',
  imports: [
    FormsModule,
    LucideX,
    LucideBot,
    LucideCheck,
    LucidePlus,
    LucidePencil,
    LucideRefreshCw,
    LucideArrowRight,
  ],
})
export class TaskPlanDialog {
  readonly preview = input.required<AgentPreviewDialog>();
  protected readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  protected readonly feed = inject(ChannelFeed);
  protected readonly ws = inject(Workspace);
  protected readonly task = signal<Entry | null>(null);
  protected readonly data = signal<PlanData | null>(null);
  protected readonly editing = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly money = money;
  protected readonly catalog = catalog;
  protected readonly limit = stepLimit;
  protected readonly maxCalls = maxTaskCalls;
  protected readonly maxCorrections = maxCorrections;
  protected readonly automationLabel: Record<AutomationState, string> = {
    off: 'Manueller Start',
    active: 'Automatik aktiv',
    stopped: 'Gestoppt',
    restart: 'Nach Neustart pausiert',
    limit: 'Aufruf- oder Korrekturlimit erreicht',
    costs: 'Offene Kosten prüfen',
    access: 'Zugriff, Profil oder Quellen prüfen',
    budget: 'Budget oder Tarif prüfen',
    failed: 'Fehlgeschlagenen Lauf prüfen',
    done: 'Plan abgeschlossen',
    changed: 'Plan geändert',
  };
  protected automate(action: AutomationChange['action'], info: PlanData) {
    return this.change(
      '/automation',
      action === 'enable' || action === 'disable'
        ? { action, confirm: true }
        : { action, planId: info.previous, expected: info.automation.id, confirm: true },
    );
  }
  protected readonly evidence = computed(() =>
    this.feed
      .messages()
      .filter((m) => m.origin === 'human' && !m.kind && m.body)
      .reverse(),
  );
  protected readonly agents = computed(() =>
    this.ws.activeAgents().filter((a) => this.data()?.allowed.includes(a.id)),
  );
  protected readonly done = computed(
    () => this.data()?.progress.filter((p) => p.releasedBy).length ?? 0,
  );
  protected readonly totals = computed(() => {
    const costs = this.data()?.costs ?? [];
    return (['simulation', 'live'] as const)
      .filter((book) => costs.some((c) => c.book === book))
      .map((book) => ({
        remaining: this.data()?.remaining.find((value) => value.book === book)?.amount,
        name: book === 'simulation' ? 'Testbudget' : 'Echte Kosten',
        amount: money(
          decimal(costs.filter((c) => c.book === book).reduce((sum, c) => sum + units(c.maximum), 0n)),
        ),
      }));
  });
  protected readonly obsolete = computed(() => {
    const entry = this.task();
    return (
      !!entry && !this.feed.entries().some((e) => e.id === entry.id && e.revision === entry.revision)
    );
  });
  protected draft: PlanDraft = { goal: '', steps: [] };
  protected proofs = new Map<string, string>();
  private path = '';
  private channel = '';
  private ticket = 0;

  constructor() {
    effect(() => {
      this.feed.runs();
      untracked(() => {
        if (this.task() && !this.busy() && !this.editing()) void this.load();
      });
    });
  }
  open(entry: Entry, channel: string) {
    this.task.set(entry);
    this.channel = channel;
    this.path = 'channels/' + channel + '/entries/' + entry.id + '/plan';
    this.proofs.clear();
    this.data.set(null);
    this.error.set('');
    this.editing.set(false);
    this.dialog().nativeElement.showModal();
    void this.load();
  }
  protected close() {
    this.ticket++;
    this.task.set(null);
    this.data.set(null);
    this.busy.set(false);
  }
  protected async load() {
    const n = ++this.ticket;
    try {
      const data = await this.ws.api.request(this.path, planData);
      if (this.ticket === n && !this.editing()) {
        if (this.data()?.previous !== data.previous) this.proofs.clear();
        this.data.set(data);
        this.error.set('');
      }
    } catch (error) {
      if (this.ticket === n) this.error.set(failure(error));
    }
  }
  protected edit(value: PlanDraft) {
    this.ticket++;
    this.error.set('');
    this.draft = structuredClone(value);
    this.editing.set(true);
    for (const step of this.draft.steps) {
      const agent = this.agent(step);
      if (!agent || agent.version !== step.version) step.profileId = null;
    }
  }
  protected agent(step: PlannedStep) {
    return this.agents().find((a) => a.id === step.profileId);
  }
  protected assign(step: PlannedStep, profileId: string) {
    const profile = this.agents().find((a) => a.id === profileId);
    step.profileId = profile?.id ?? null;
    step.version = profile?.version ?? 1;
    step.manual = true;
  }
  protected add() {
    const agent = this.ws.coordinator();
    this.draft.steps.push({
      key: 's' + crypto.randomUUID().slice(0, 8),
      profileId: agent?.id ?? null,
      version: agent?.version ?? 1,
      manual: true,
      title: '',
      criteria: '',
      result: '',
      test: false,
      requires: [],
    });
  }
  protected remove(key: string) {
    this.draft.steps = this.draft.steps.filter((s) => s.key !== key);
    for (const step of this.draft.steps) step.requires = step.requires.filter((k) => k !== key);
  }
  protected depend(step: PlannedStep, key: string, checked: boolean) {
    step.requires = checked ? [...step.requires, key] : step.requires.filter((k) => k !== key);
  }
  protected progress(key: string) {
    return this.data()?.progress.find((p) => p.key === key);
  }
  protected waiting(step: PlannedStep) {
    const data = this.data();
    return step.requires
      .filter((k) => !this.progress(k)?.releasedBy)
      .map((k) => data?.current?.steps.find((s) => s.key === k)?.title)
      .join(', ');
  }
  protected cost(key: string) {
    return this.data()?.costs.find((c) => c.key === key);
  }
  protected async save() {
    const data = this.data();
    if (!data) return;
    const valid = planDraft.safeParse(this.draft);
    if (!valid.success || this.draft.steps.some((s) => !this.agent(s))) {
      this.error.set(
        'Bitte fülle alle Felder aus, wähle aktive Profile und prüfe die Abhängigkeiten auf Kreise.',
      );
      return;
    }
    await this.change('', { draft: valid.data, previous: data.previous, revision: data.revision });
  }
  protected async change(action: string, body: object) {
    if (this.busy() || this.obsolete()) return;
    const n = ++this.ticket;
    this.busy.set(true);
    this.error.set('');
    try {
      await this.ws.api.action(this.path + action, body);
      if (n !== this.ticket) return;
      this.editing.set(false);
      await this.load();
    } catch (error) {
      if (n === this.ticket)
        this.error.set(failure(error) + ' Prüfe die aktuelle Planversion, Profile und Quellen.');
    } finally {
      this.busy.set(false);
    }
  }
  protected start(step?: PlannedStep) {
    const entry = this.task(),
      data = this.data();
    if (!entry || !data) return;
    if (step && data.previous && step.profileId)
      this.preview().open(entry, this.channel, {
        planId: data.previous,
        planKey: step.key,
        profileId: step.profileId,
      });
    else if (!step) this.preview().open(entry, this.channel, { propose: true });
  }
}
