import { Component, computed, inject, signal, viewChild, type ElementRef } from '@angular/core';
import { DatePipe } from '@angular/common';
import { LucideBot, LucideX } from '@lucide/angular';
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
  imports: [DatePipe, LucideBot, LucideX],
})
export class AgentPreviewDialog {
  protected readonly ws = inject(Workspace);
  private readonly feed = inject(ChannelFeed);
  protected readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly task = signal<Entry | undefined>(undefined);
  protected readonly profileId = signal('');
  protected readonly confirmed = signal(false);
  protected readonly external = computed(
    () =>
      this.ws.activeAgents().find((agent) => agent.id === this.profileId())?.connection.key === 'openai',
  );
  protected readonly selection = signal<string[]>([]);
  protected readonly limit = maxSources;
  protected readonly preview = signal<AgentPreview | undefined>(undefined);
  protected readonly result = signal<z.infer<typeof simulationResult> | undefined>(undefined);
  protected readonly plan = signal<RunPlan | undefined>(undefined);
  protected readonly starting = signal(false);
  private startKey = '';
  private channelId = '';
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

  open(entry: Entry, channelId: string) {
    const profile = this.ws.coordinator();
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
    this.request++;
    this.plan.set(undefined);
    this.starting.set(false);
    this.task.set(undefined);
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
    if (!task || !profile) return;
    this.busy.set(true);
    try {
      const data = await this.ws.api.request(this.path, agentPreview, {
        revision: task.revision,
        profileId: profile.id,
        version: profile.version,
        sourceIds: this.selection(),
      });
      if (ticket === this.request) this.preview.set(data);
    } catch (error) {
      if (ticket === this.request) this.error.set(failure(error));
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
          ...(live ? { confirmOpenAI: true } : {}),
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
