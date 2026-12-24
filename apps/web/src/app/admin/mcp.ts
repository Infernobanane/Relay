import { Component, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { LucidePlug, LucideRefreshCw, LucideShieldCheck } from '@lucide/angular';
import {
  mcpStatus,
  states,
  schemaVersion,
  toolName,
  type McpStatus,
} from '../../../../../libs/contracts/mcp';
import { Workspace } from '../shared/workspace';
import { failure } from '../shared/api';

@Component({
  selector: 'relay-mcp-settings',
  imports: [DatePipe, FormsModule, LucidePlug, LucideRefreshCw, LucideShieldCheck],
  templateUrl: './mcp.html',
  styleUrls: ['./source-settings.css', './mcp.css'],
})
export class McpSettings {
  protected readonly ws = inject(Workspace);
  private readonly url = 'channels/' + this.ws.selected()!.id + '/mcp';
  protected readonly info = signal<McpStatus | undefined>(undefined);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly confirm = signal('');
  protected readonly tool = toolName;
  protected readonly schema = schemaVersion;
  protected readonly states = states;
  protected readonly available = computed(() =>
    this.ws.activeAgents().filter((a) => !this.info()?.grants.some((g) => g.profileId === a.id)),
  );
  protected readonly selected = signal('');
  protected readonly agent = computed(
    () => this.available().find((a) => a.id === this.selected()) ?? this.available()[0],
  );
  protected limit = 5;
  protected timeout = 5000;
  protected free = false;
  protected external = false;
  constructor() {
    void this.load();
  }
  protected pick(id: string) {
    const channel = this.ws.channels().find((c) => c.id === id);
    if (channel) this.ws.pick(channel);
  }
  protected async load() {
    this.busy.set(true);
    this.error.set('');
    this.confirm.set('');
    this.free = false;
    this.external = false;
    this.selected.set('');
    try {
      this.info.set(await this.ws.api.request(this.url, mcpStatus));
    } catch (error) {
      this.info.set(undefined);
      this.error.set(failure(error));
    } finally {
      this.busy.set(false);
    }
  }
  protected async save() {
    const agent = this.agent(),
      server = this.info()?.server;
    if (!agent || !server || !this.free || this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await this.ws.api.action(this.url + '/grants', {
        serverKey: server.key,
        profileId: agent.id,
        version: agent.version,
        timeoutMs: this.timeout,
        dailyLimit: this.limit,
        external: this.external,
        confirmFree: this.free,
      });
      await this.load();
    } catch (error) {
      this.error.set(failure(error));
    } finally {
      this.busy.set(false);
    }
  }
  protected async revoke(id: string) {
    this.busy.set(true);
    try {
      await this.ws.api.action(this.url + '/grants/' + id, { revoke: true }, 'PATCH');
      await this.load();
    } catch (error) {
      this.error.set(failure(error));
    } finally {
      this.busy.set(false);
    }
  }
}
