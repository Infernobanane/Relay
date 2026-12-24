import { Component, inject, input, output, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { LucideCircleStop, LucideActivity } from '@lucide/angular';
import { isPending, receipt, type JobState, type RunRecord } from '../../../../../libs/contracts/runs';
import { ChannelFeed } from '../chat/channel-feed';
import { Workspace } from '../shared/workspace';
import { money } from '../../../../../libs/contracts/billing';

@Component({
  selector: 'relay-run-history',
  imports: [DatePipe, LucideCircleStop, LucideActivity],
  templateUrl: './run-history.html',
  styleUrl: './run-history.css',
})
export class RunHistory {
  readonly records = input.required<RunRecord[]>();
  readonly showReply = output<string>();
  protected readonly pending = isPending;
  protected readonly money = money;
  protected readonly bookings = {
    held: 'Reserviert',
    unknown: 'Ungeklärt',
    released: 'Freigegeben',
    settled: 'Gebucht',
  };
  protected readonly labels: Record<JobState, string> = {
    queued: 'Wartet',
    claimed: 'Wird geprüft',
    dispatching: 'Läuft',
    stopping: 'Stopp angefordert',
    succeeded: 'Abgeschlossen',
    cancelled: 'Gestoppt',
    blocked: 'Start gesperrt',
    failed: 'Fehlgeschlagen',
    uncertain: 'Klärung nötig',
  };
  private readonly ws = inject(Workspace);
  private readonly feed = inject(ChannelFeed);
  protected readonly stopping = signal<string | null>(null);
  protected async stop(item: RunRecord) {
    if (this.stopping()) return;
    this.stopping.set(item.jobId);
    await this.ws.attempt(async () => {
      await this.ws.api.request('runs/' + item.runId + '/stop', receipt, { jobId: item.jobId });
      await this.feed.refreshRuns();
    });
    this.stopping.set(null);
  }
}
