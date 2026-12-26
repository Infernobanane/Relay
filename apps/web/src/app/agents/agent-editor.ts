import { Component, inject, signal, viewChild, type ElementRef } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucideCrown, LucideX } from '@lucide/angular';
import { agentProfile, testConnection, type AgentProfile } from '../../../../../libs/contracts/agents';
import {
  catalog,
  liveProvider,
  providerStatus,
  type Provider,
} from '../../../../../libs/contracts/providers';
import { Dropdown } from '../shared/dropdown';
import { Workspace } from '../shared/workspace';
import { failure } from '../shared/api';

@Component({
  selector: 'relay-agent-editor',
  imports: [Dropdown, FormsModule, LucideCrown, LucideX],
  templateUrl: './agent-editor.html',
})
export class AgentEditor {
  protected readonly ws = inject(Workspace);
  protected readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  protected readonly original = signal<AgentProfile | undefined>(undefined);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly model = testConnection.model;
  protected readonly providers = liveProvider.options;
  protected readonly catalog = catalog;
  protected readonly provider = signal<AgentProfile['connection']['key']>('simulation');
  protected readonly ready = signal<Provider[]>([]);
  protected readonly openaiModel = signal<string>(catalog.openai.model);
  protected readonly models = signal<{ id: string; name: string }[]>([]);
  private ticket = 0;
  protected readonly name = signal('');
  protected readonly instructions = signal('');
  protected readonly lead = signal(false);
  protected readonly active = signal(true);

  open(agent?: AgentProfile) {
    const first = !this.ws.agents().length;
    this.original.set(agent);
    this.provider.set(agent?.connection.key ?? 'simulation');
    this.ready.set([]);
    const current = agent?.connection.key === 'openai' ? agent.connection.model : undefined;
    this.models.set([]);
    this.openaiModel.set(current ?? catalog.openai.model);
    const ticket = ++this.ticket;
    const project = this.ws.active();
    if (project)
      for (const key of this.providers) {
        void this.ws.api
          .request('projects/' + project.id + '/providers/' + key, providerStatus)
          .then((s) => {
            if (ticket !== this.ticket || !s.enabled || !s.priced || !s.configured) return;
            if (key === 'openai') {
              const ids = s.models ?? [catalog.openai.model];
              this.openaiModel.set(current ?? ids[0] ?? catalog.openai.model);
              this.models.set(
                [...new Set([...ids, ...(current ? [current] : [])])].map((id) => ({
                  id,
                  name: ids.includes(id) ? id : id + ' · Tarif fehlt',
                })),
              );
            }
            this.ready.update((keys) => [...keys, key]);
          })
          .catch(() => undefined);
      }
    this.name.set(agent?.name ?? (first ? 'Atlas' : ''));
    this.instructions.set(
      agent?.instructions ??
        (first ? 'Plane die nächsten Schritte und benenne offene Fragen zum Auftrag.' : ''),
    );
    this.lead.set(false);
    this.active.set(agent?.active ?? true);
    this.error.set('');
    this.dialog().nativeElement.showModal();
  }

  protected async save() {
    const project = this.ws.active();
    if (!project || this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      const current = this.original();
      const path = 'projects/' + project.id + '/agents';
      const draft = {
        name: this.name(),
        provider: this.provider(),
        ...(this.provider() === 'openai' ? { openaiModel: this.openaiModel() } : {}),
        instructions: this.instructions(),
        lead: this.active() && this.lead(),
      };
      if (current) {
        await this.ws.api.request(
          path + '/' + current.id,
          agentProfile,
          { ...draft, version: current.version, active: this.active() },
          'PATCH',
        );
      } else {
        await this.ws.api.request(path, agentProfile, draft);
      }
      this.dialog().nativeElement.close();
      await this.ws.attempt(() => this.ws.refreshAgents());
    } catch (error) {
      this.error.set(failure(error));
    } finally {
      this.busy.set(false);
    }
  }
}
