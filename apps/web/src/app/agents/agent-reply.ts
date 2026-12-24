import { Component, inject, input, output, signal } from '@angular/core';
import { LucideCornerUpLeft, LucideLink } from '@lucide/angular';
import type { Message } from '../../../../../libs/contracts/relay';
import { modelName } from '../../../../../libs/contracts/providers';
import { DatePipe } from '@angular/common';
import { Workspace } from '../shared/workspace';
import { references, type References } from '../../../../../libs/contracts/github';
import { ChannelFeed } from '../chat/channel-feed';

@Component({
  selector: 'relay-agent-reply',
  imports: [DatePipe, LucideCornerUpLeft, LucideLink],
  templateUrl: './agent-reply.html',
  styleUrl: './agent-reply.css',
})
export class AgentReply {
  protected readonly modelName = modelName;
  readonly reply = input.required<NonNullable<Message['agent']>>();
  readonly body = input.required<string>();
  readonly currentRevision = input.required<number | undefined>();
  readonly goToMessage = output<string>();
  protected readonly ws = inject(Workspace);
  protected readonly busy = signal(false);
  protected readonly refs = signal<References | undefined>(undefined);
  protected readonly last = signal<string | null>(null);
  protected async check() {
    this.busy.set(true);
    this.refs.set(undefined);
    try {
      const refs = await this.ws.api.request(
        'channels/' + this.ws.selected()?.id + '/github/references/' + this.reply().jobId,
        references,
      );
      this.refs.set(refs);
      this.last.set(refs.checkedAt);
    } catch {
      this.refs.set({ state: 'unknown', checkedAt: null, files: [] });
    } finally {
      this.busy.set(false);
    }
  }
  protected readonly messages = inject(ChannelFeed).byId;
}
