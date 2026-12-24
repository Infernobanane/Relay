import {
  Component,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
  type ElementRef,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucideColumns2, LucideX, LucideArrowUpRight } from '@lucide/angular';
import { modelName } from '../../../../../libs/contracts/providers';
import { money } from '../../../../../libs/contracts/billing';
import type { RunRecord, Review } from '../../../../../libs/contracts/runs';
import { Workspace } from '../shared/workspace';
import { ChannelFeed } from '../chat/channel-feed';
import { failure } from '../shared/api';

type Rating = { quality: number; evidence: Review['evidence'] | ''; saved: boolean };
@Component({
  selector: 'relay-comparison',
  imports: [FormsModule, LucideColumns2, LucideX, LucideArrowUpRight],
  templateUrl: './comparison.html',
  styleUrl: './comparison.css',
})
export class Comparison {
  readonly records = input.required<RunRecord[]>();
  readonly jump = output<string>();
  private readonly ws = inject(Workspace);
  protected readonly feed = inject(ChannelFeed);
  protected readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  protected readonly modelName = modelName;
  protected readonly money = money;
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly hint = computed(
    () =>
      this.ws.activeAgents().some((a) => a.connection.key !== 'simulation') &&
      this.records().some((r) => r.comparisonId),
  );
  protected readonly groups = computed(() => {
    const groups = new Map<string, RunRecord[]>();
    // Records arrive newest first. Show one successful result per model and input.
    for (const run of this.records()) {
      if (!run.comparisonId || !run.messageId || !run.result) continue;
      const group = groups.get(run.comparisonId) ?? [];
      if (!group.some((r) => r.model === run.model)) group.push(run);
      groups.set(run.comparisonId, group);
    }
    return [...groups.values()].filter((items) => items.length > 1);
  });
  protected readonly answers = signal<RunRecord[]>([]);
  protected readonly ratings = new Map<string, Rating>();
  protected readonly duration = new Intl.NumberFormat('de-DE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  protected open(items: RunRecord[]) {
    this.answers.set(items);
    this.ratings.clear();
    for (const item of items) {
      this.ratings.set(item.jobId, {
        quality: item.review?.quality ?? 0,
        evidence:
          item.review?.evidence ??
          (item.sourceIds.length || item.githubCount || item.hasTool ? '' : 'none'),
        saved: !!item.review,
      });
    }
    this.error.set('');
    this.dialog().nativeElement.showModal();
  }
  protected go(id: string) {
    this.dialog().nativeElement.close();
    this.jump.emit(id);
  }
  protected async save(run: RunRecord, rating: Rating) {
    const channel = this.ws.selected()?.id;
    if (!channel || this.busy() || !rating.quality || !rating.evidence) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await this.ws.api.action(
        'channels/' + channel + '/runs/' + run.jobId + '/review',
        { quality: rating.quality, evidence: rating.evidence },
        'PATCH',
      );
      rating.saved = true;
      await this.feed.refreshRuns();
    } catch (error) {
      this.error.set(failure(error));
    } finally {
      this.busy.set(false);
    }
  }
}
