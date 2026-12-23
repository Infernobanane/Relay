import { Component, inject, input, output } from '@angular/core';
import { LucideCornerUpLeft, LucideLink } from '@lucide/angular';
import type { Message } from '../../../../../libs/contracts/relay';
import { ChannelFeed } from '../chat/channel-feed';

@Component({
  selector: 'relay-agent-reply',
  imports: [LucideCornerUpLeft, LucideLink],
  templateUrl: './agent-reply.html',
  styleUrl: './agent-reply.css',
})
export class AgentReply {
  readonly reply = input.required<NonNullable<Message['agent']>>();
  readonly body = input.required<string>();
  readonly currentRevision = input.required<number | undefined>();
  readonly goToMessage = output<string>();
  protected readonly messages = inject(ChannelFeed).byId;
}
