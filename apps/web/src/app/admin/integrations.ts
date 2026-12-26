import { DesktopSettings } from './desktop';
import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { LucideSparkles, LucidePlug, LucideServer } from '@lucide/angular';
import {
  integrationStatus,
  toolChoice,
  type IntegrationStatus,
  type ToolChoice,
} from '../../../../../libs/contracts/integrations';
import { catalog, type LiveProvider } from '../../../../../libs/contracts/providers';
import { rate } from '../../../../../libs/contracts/billing';
import { Workspace } from '../shared/workspace';
import { failure } from '../shared/api';

@Component({
  selector: 'relay-integrations',
  imports: [DesktopSettings, RouterLink, FormsModule, LucideSparkles, LucidePlug, LucideServer],
  templateUrl: './integrations.html',
  styleUrls: ['./source-settings.css', './integrations.css'],
})
export class Integrations {
  protected readonly ws = inject(Workspace);
  private readonly projectId = this.ws.active()!.id;
  private readonly path = 'integrations/' + this.projectId;
  protected readonly info = signal<IntegrationStatus | undefined>(undefined);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly message = signal('');
  protected readonly catalog = catalog;
  protected readonly labels = {
    openai: 'ChatGPT · OpenAI',
    anthropic: 'Claude · Anthropic',
    gemini: 'Google Gemini',
    mcp: 'Eigener MCP-Server',
  };
  protected editing?: LiveProvider;
  protected removing?: LiveProvider;
  protected secret = '';
  protected url = '';
  protected token = '';
  protected tools: ToolChoice[] = [];
  protected choice?: ToolChoice;
  protected field = '';
  protected model = '';
  protected perCall = '';
  protected confirm = false;
  protected get fields() {
    return this.choice?.fields.filter((f) => f !== 'model') ?? [];
  }
  constructor() {
    void this.run(() => this.load());
  }
  private async load() {
    this.info.set(await this.ws.api.request(this.path, integrationStatus));
  }
  private async run(action: () => Promise<void>) {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    this.message.set('');
    try {
      await action();
    } catch (e) {
      this.error.set(failure(e));
    } finally {
      this.busy.set(false);
    }
  }
  protected edit(key?: LiveProvider, remove = false) {
    this.secret = this.token = this.perCall = '';
    this.url = this.info()?.target?.url ?? '';
    this.clearChoice();
    this.editing = remove ? undefined : key;
    this.removing = remove ? key : undefined;
    this.error.set('');
    this.message.set('');
  }
  protected clearChoice() {
    this.tools = [];
    this.choose(undefined);
  }
  protected choose(tool?: ToolChoice) {
    this.choice = tool;
    this.model = '';
    this.confirm = false;
    this.field =
      this.fields.find((f) => ['prompt', 'query', 'input', 'messages', 'text'].includes(f)) ??
      this.fields[0] ??
      '';
  }
  protected inspect() {
    return this.run(async () => {
      this.clearChoice();
      this.tools = await this.ws.api.request('integrations/discover', toolChoice.array(), {
        url: this.url.trim(),
        token: this.token.trim(),
      });
      this.choose(this.tools[0]);
      if (!this.choice)
        this.error.set(
          'Kein kompatibles Textwerkzeug gefunden. Prüfe, ob der Server ein Textfeld oder eine Nachrichtenliste und optional ein Modell unterstützt.',
        );
    });
  }
  protected test(key: LiveProvider) {
    return this.run(async () => {
      await this.ws.api.action('integrations/test/' + key);
      this.message.set(this.labels[key] + ' hat den Modellzugriff bestätigt.');
    });
  }
  protected save(key: LiveProvider, remove = false) {
    return this.run(async () => {
      const projectId = this.projectId;
      if (remove) await this.ws.api.action(this.path + '/' + key, {}, 'DELETE');
      else if (key !== 'mcp')
        await this.ws.api.action('integrations/key', {
          projectId,
          provider: key,
          secret: this.secret.trim(),
        });
      else {
        const tool = this.choice;
        const price = rate.safeParse(this.perCall.trim().replace(',', '.'));
        if (!tool || !this.confirm || !price.success) {
          this.error.set('Prüfe das Werkzeug und den Preis in USD mit bis zu sechs Nachkommastellen.');
          return;
        }
        await this.ws.api.action('integrations/mcp', {
          projectId,
          url: this.url.trim(),
          token: this.token.trim(),
          tool: tool.name,
          field: this.field,
          model: this.model.trim(),
          fingerprint: tool.fingerprint,
          perCall: price.data,
          confirm: true,
        });
      }
      this.edit();
      await this.load();
      await this.ws.refreshAgents();
      this.message.set(this.labels[key] + (remove ? ' wurde getrennt.' : ' wurde gespeichert.'));
    });
  }
}
