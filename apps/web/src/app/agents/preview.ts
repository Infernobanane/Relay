import { McpPicker } from './mcp-picker';
import { topics } from '../../../../../libs/contracts/mcp';
import { GithubPicker } from './github-picker';
import type { FileSelection } from '../../../../../libs/contracts/github';
import { Component, computed, inject, signal, viewChild, type ElementRef } from '@angular/core';
import { DatePipe } from '@angular/common';
import { LucideBot, LucideX } from '@lucide/angular';
import { catalog } from '../../../../../libs/contracts/providers';
import { knowledgeHits } from '../../../../../libs/contracts/plans';
import { type Entry } from '../../../../../libs/contracts/relay';
import {
  agentPreview,
  maxSources,
  simulationResult,
  type AgentPreview,
} from '../../../../../libs/contracts/agents';
import { type z } from 'zod/v4';
import { Workspace } from '../shared/workspace';
import { failure } from '../shared/api';
import { ChannelFeed } from '../chat/channel-feed';
import { isPending, receipt, runPlan, type RunPlan } from '../../../../../libs/contracts/runs';

@Component({
  selector: 'relay-agent-preview',
  templateUrl: './preview.html',
  styleUrl: './preview.css',
  imports: [McpPicker, GithubPicker, DatePipe, LucideBot, LucideX],
})
export class AgentPreviewDialog {
  protected readonly ws = inject(Workspace);
  private readonly feed = inject(ChannelFeed);
  protected readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  protected readonly task = signal<Entry | undefined>(undefined);
  protected readonly profileId = signal('');
  protected readonly confirmed = signal(false);
  protected readonly provider = computed(
    () =>
      this.preview()?.profile.connection.key ??
      this.ws.activeAgents().find((agent) => agent.id === this.profileId())?.connection.key ??
      'simulation',
  );
  protected readonly external = computed(() => this.provider() !== 'simulation');
  protected readonly providerName = computed(() => catalog[this.provider()].name);
  protected readonly purpose = signal<{
    propose?: boolean;
    planId?: string;
    planKey?: string;
    profileId?: string;
  }>({});
  protected readonly hits = signal<string[] | null>(null);
  protected readonly searchError = signal('');
  private searchTicket = 0;
  protected readonly selection = signal<string[]>([]);
  protected readonly limit = maxSources;
  protected readonly preview = signal<AgentPreview | undefined>(undefined);
  protected readonly result = signal<z.infer<typeof simulationResult> | undefined>(undefined);
  protected readonly plan = signal<RunPlan | undefined>(undefined);
  protected readonly starting = signal(false);
  private startKey = '';
  protected channelId = '';
  protected readonly mcp = signal<string | null | undefined>(undefined);
  protected readonly topics = topics;
  protected readonly github = signal<FileSelection | null | undefined>(undefined);
  protected readonly count = computed(
    () => this.selection().length + (this.github()?.files.length ?? 0) + (this.mcp() ? 1 : 0),
  );
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly sources = computed(() => {
    if (!this.task()) return [];
    const confirmed = new Map(
      this.feed
        .entries()
        .filter((entry) => entry.kind === 'knowledge' && entry.approvedBy)
        .map((entry) => [entry.id, entry.revision]),
    );
    return this.feed
      .messages()
      .filter(
        (message) =>
          message.origin === 'human' &&
          message.body &&
          (!message.kind || (message.entryId && confirmed.get(message.entryId) === message.revision)),
      )
      .reverse();
  });
  protected readonly stale = computed(() => {
    const task = this.task();
    const profile = this.ws.activeAgents().find((agent) => agent.id === this.profileId());
    const preview = this.preview();
    return (
      !task ||
      !profile ||
      (preview && preview.profile.version !== profile.version) ||
      !this.feed.entries().some((entry) => entry.id === task.id && entry.revision === task.revision) ||
      this.selection().some((id) => !this.sources().some((source) => id === source.id))
    );
  });
  private path = '';
  private request = 0;

  protected async search(raw: string) {
    const query = raw.trim();
    const ticket = ++this.searchTicket;
    this.searchError.set('');
    if (!query) {
      this.hits.set(null);
      return;
    }
    try {
      const data = await this.ws.api.request(
        'channels/' + this.channelId + '/knowledge?q=' + encodeURIComponent(query),
        knowledgeHits,
      );
      if (ticket === this.searchTicket) this.hits.set(data.map((d) => d.id));
    } catch (error) {
      if (ticket === this.searchTicket) this.searchError.set(failure(error));
    }
  }

  open(
    entry: Entry,
    channelId: string,
    purpose: { propose?: boolean; planId?: string; planKey?: string; profileId?: string } = {},
  ) {
    const profile = purpose.profileId
      ? this.ws.activeAgents().find((a) => a.id === purpose.profileId)
      : (this.ws.coordinator() ?? (purpose.propose ? undefined : this.ws.activeAgents()[0]));
    this.purpose.set(purpose);
    this.confirmed.set(false);
    this.hits.set(null);
    this.searchError.set('');
    if (!profile) return;
    this.task.set(entry);
    this.channelId = channelId;
    this.path = 'channels/' + channelId + '/entries/' + entry.id + '/preview';
    this.profileId.set(profile.id);
    this.selection.set([]);
    this.dialog().nativeElement.showModal();
    void this.load();
  }

  protected reset() {
    this.searchTicket++;
    this.request++;
    this.plan.set(undefined);
    this.starting.set(false);
    this.task.set(undefined);
    this.github.set(undefined);
    this.mcp.set(undefined);
    this.preview.set(undefined);
    this.result.set(undefined);
    this.selection.set([]);
    this.error.set('');
    this.busy.set(false);
  }

  protected select(id: string, checked: boolean) {
    this.selection.update((ids) => (checked ? [...ids, id] : ids.filter((value) => value !== id)));
    void this.load();
  }

  protected async load() {
    const ticket = ++this.request;
    this.confirmed.set(false);
    this.startKey = crypto.randomUUID();
    this.plan.set(undefined);
    this.preview.set(undefined);
    this.result.set(undefined);
    this.error.set('');
    const task = this.task();
    const profile = this.ws.activeAgents().find((agent) => agent.id === this.profileId());
    if (!task || !profile || this.mcp() === null || this.github() === null) {
      this.busy.set(false);
      return;
    }
    this.busy.set(true);
    try {
      const data = await this.ws.api.request(this.path, agentPreview, {
        revision: task.revision,
        profileId: profile.id,
        version: profile.version,
        sourceIds: this.selection(),
        github: this.github(),
        mcpCallId: this.mcp(),
        ...this.purpose(),
      });
      if (ticket === this.request) this.preview.set(data);
    } catch (error) {
      if (ticket === this.request)
        this.error.set(
          failure(error) + (this.github() ? ' Prüfe die Dateifreigabe und den Zeilenbereich.' : ''),
        );
    } finally {
      if (ticket === this.request) this.busy.set(false);
    }
  }

  protected async start() {
    const preview = this.preview();
    if (!preview || this.stale() || this.busy()) return;
    const live = preview.quote.book === 'live';
    if (live && !this.confirmed()) return;
    const ticket = ++this.request;
    this.busy.set(true);
    this.starting.set(true);
    this.error.set('');
    try {
      const previewId = preview.id;
      let plan = this.plan();
      if (!plan) {
        plan = await this.ws.api.request('channels/' + this.channelId + '/runs', runPlan, { previewId });
        if (ticket !== this.request || this.stale()) return;
        this.plan.set(plan);
        if (plan.latest) {
          if (isPending(plan.latest.state)) {
            this.dialog().nativeElement.close();
            await this.feed.refreshRuns();
          }
          this.confirmed.set(false);
          // A finished attempt requires a second, explicit confirmation.
          return;
        }
      }
      await this.ws.api.request(
        'runs/' + plan.runId + '/steps/' + plan.stepId + '/start',
        receipt,
        {
          previewId,
          planVersion: plan.planVersion,
          attempt: (plan.latest?.attempt ?? 0) + 1,
          publishToChannel: true,
          ...(live ? { confirmProvider: preview.profile.connection.key } : {}),
        },
        'POST',
        { 'Idempotency-Key': this.startKey },
      );
      if (ticket === this.request) this.dialog().nativeElement.close();
      await this.feed.refreshRuns();
    } catch (error) {
      if (ticket === this.request) this.error.set(failure(error));
    } finally {
      if (ticket === this.request) {
        this.busy.set(false);
        this.starting.set(false);
      }
    }
  }

  protected async simulate() {
    const preview = this.preview();
    if (!preview || this.stale() || this.busy()) return;
    const ticket = ++this.request;
    this.busy.set(true);
    this.error.set('');
    try {
      const data = await this.ws.api.request(
        this.path + '/' + preview.id + '/simulate',
        simulationResult,
        {},
      );
      if (ticket === this.request) this.result.set(data);
    } catch (error) {
      if (ticket === this.request) this.error.set(failure(error) + ' Bitte erneuere die Vorschau.');
    } finally {
      if (ticket === this.request) this.busy.set(false);
    }
  }
}
