import { Component, inject, signal, viewChild, type ElementRef } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucideCrown, LucideX } from '@lucide/angular';
import {
  agentProfile,
  openAIConnection,
  openAIStatus,
  testConnection,
  type AgentProfile,
} from '../../../../../libs/contracts/agents';
import { Workspace } from '../shared/workspace';
import { failure } from '../shared/api';

@Component({
  selector: 'relay-agent-editor',
  imports: [FormsModule, LucideCrown, LucideX],
  templateUrl: './agent-editor.html',
})
export class AgentEditor {
  protected readonly ws = inject(Workspace);
  protected readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  protected readonly original = signal<AgentProfile | undefined>(undefined);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly model = testConnection.model;
  protected readonly liveModel = openAIConnection.model;
  protected readonly provider = signal<AgentProfile['connection']['key']>('simulation');
  protected readonly ready = signal(false);
  protected readonly name = signal('');
  protected readonly instructions = signal('');
  protected readonly lead = signal(false);
  protected readonly active = signal(true);

  open(agent?: AgentProfile) {
    const first = !this.ws.agents().length;
    this.original.set(agent);
    this.provider.set(agent?.connection.key ?? 'simulation');
    this.ready.set(false);
    const project = this.ws.active();
    if (project)
      void this.ws.api
        .request('projects/' + project.id + '/openai', openAIStatus)
        .then((s) => this.ready.set(s.enabled && s.priced && s.configured))
        .catch(() => this.ready.set(false));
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
