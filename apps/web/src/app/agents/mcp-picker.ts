import { Component, computed, inject, input, output, signal } from '@angular/core';
import { LucidePlug } from '@lucide/angular';
import {
  mcpStatus,
  topic,
  topics,
  toolName,
  toolSource,
  type McpStatus,
  type ToolSource,
  type Topic,
} from '../../../../../libs/contracts/mcp';
import { Workspace } from '../shared/workspace';
import { failure } from '../shared/api';
import type { Entry } from '../../../../../libs/contracts/relay';

@Component({
  selector: 'relay-mcp-picker',
  imports: [LucidePlug],
  templateUrl: './mcp-picker.html',
  styles: [
    `
      :host {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: 0.65rem;
        overflow-wrap: anywhere;
      }
      .pick {
        color: var(--accent);
        justify-content: flex-start;
        padding-inline: 0;
      }
      .between {
        margin: 0;
      }
      .response {
        background: var(--surface);
        padding: 0.9rem;
        border: 1px solid var(--line);
        border-radius: 0.7rem;
      }
      .response p {
        white-space: pre-wrap;
        line-height: 1.55;
        margin: 0.4rem 0;
        font-size: 0.9rem;
      }
    `,
  ],
})
export class McpPicker {
  private readonly ws = inject(Workspace);
  readonly task = input.required<Entry>();
  readonly channelId = input.required<string>();
  readonly profileId = input.required<string>();
  readonly disabled = input.required<boolean>();
  readonly remaining = input.required<number>();
  readonly picked = output<string | null | undefined>();
  protected readonly result = signal<ToolSource | undefined>(undefined);
  protected readonly data = signal<McpStatus | undefined>(undefined);
  protected readonly applied = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly entries = topic.options;
  protected readonly names = topics;
  protected readonly tool = toolName;
  protected readonly subject = signal<Topic>('inventory');
  protected readonly grant = computed(() =>
    this.data()?.grants.find((g) => g.active && g.profileId === this.profileId()),
  );
  private path() {
    return 'channels/' + this.channelId() + '/mcp';
  }
  protected async open() {
    this.busy.set(true);
    this.error.set('');
    try {
      this.data.set(await this.ws.api.request(this.path(), mcpStatus));
    } catch (e) {
      this.error.set(failure(e));
    } finally {
      this.busy.set(false);
    }
  }
  protected clear() {
    this.result.set(undefined);
    this.data.set(undefined);
    this.applied.set(false);
    this.error.set('');
    this.picked.emit(undefined);
  }
  protected change(raw: string) {
    this.subject.set(topic.parse(raw));
    this.result.set(undefined);
    this.applied.set(false);
    this.error.set('');
    this.picked.emit(null);
  }
  protected apply() {
    const value = this.result();
    if (value && this.remaining() > 0) {
      this.applied.set(true);
      this.picked.emit(value.id);
    }
  }
  protected async call() {
    const grant = this.grant();
    if (!grant || this.busy() || this.remaining() < 1) return;
    this.busy.set(true);
    this.error.set('');
    this.picked.emit(null);
    this.result.set(undefined);
    try {
      const output = await this.ws.api.request(this.path() + '/calls', toolSource, {
        grantId: grant.id,
        requestId: crypto.randomUUID(),
        entryId: this.task().id,
        revision: this.task().revision,
        topic: this.subject(),
        confirm: true,
      });
      this.result.set(output);
      this.data.update(
        (d) =>
          d && {
            ...d,
            grants: d.grants.map((g) => (g.id === grant.id ? { ...g, used: g.used + 1 } : g)),
          },
      );
    } catch (e) {
      this.error.set(failure(e));
    } finally {
      this.busy.set(false);
    }
  }
}
