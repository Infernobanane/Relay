import { citation, topics, type Citation } from '../../../../../libs/contracts/mcp';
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
  protected readonly tool = signal<Citation | null | undefined>(undefined);
  protected readonly topics = topics;
  protected async inspectTool() {
    this.busy.set(true);
    this.tool.set(undefined);
    try {
      this.tool.set(
        await this.ws.api.request(
          'channels/' + this.ws.selected()?.id + '/mcp/references/' + this.reply().jobId,
          citation,
        ),
      );
    } catch {
      this.tool.set(null);
    } finally {
      this.busy.set(false);
    }
  }
  protected readonly messages = inject(ChannelFeed).byId;
}
