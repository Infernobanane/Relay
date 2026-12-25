import { appPath } from './path';
import { computed, inject, Injectable, signal, effect } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { Router } from '@angular/router';
import * as z from 'zod/v4';
import {
  state,
  team,
  channel,
  project,
  type Role,
  type Project,
  type Channel,
} from '../../../../../libs/contracts/relay';
import { Api, failure } from './api';
import { agentProfile, type AgentProfile } from '../../../../../libs/contracts/agents';

export const roles: Record<Role, string> = {
  lead: 'Projektleitung',
  developer: 'Entwickler',
  guest: 'Gast',
};
@Injectable({ providedIn: 'root' })
export class Workspace {
  readonly api = inject(Api);
  private readonly router = inject(Router);
  readonly state = signal<z.infer<typeof state> | null>(null);
  readonly person = computed(() => this.state()?.user);
  readonly active = signal<Project | undefined>(undefined);
  readonly channels = signal<Channel[]>([]);
  readonly selected = signal<Channel | undefined>(undefined);
  readonly team = signal<z.infer<typeof team>>({ members: [], invitations: [] });
  readonly agents = signal<AgentProfile[]>([]);
  readonly activeAgents = computed(() => this.agents().filter((agent) => agent.active));
  readonly coordinator = computed(() => this.activeAgents().find((agent) => agent.lead));
  private agentsRequest = 0;
  readonly error = signal('');
  readonly lead = computed(() => this.active()?.role === 'lead');
  readonly writable = computed(() => this.active()?.role !== 'guest');
  private version = 0;
  readonly billingPaused = signal(false);
  constructor() {
    effect((onCleanup) => {
      if (!this.person()?.owner) {
        this.billingPaused.set(false);
        return;
      }
      const check = () => void this.checkBilling();
      check();
      const timer = window.setInterval(check, 30000);
      onCleanup(() => window.clearInterval(timer));
    });
  }
  async checkBilling() {
    if (!this.person()?.owner) return;
    const alerts = await this.api
      .request('billing/alerts', z.array(z.object({ book: z.string() })))
      .catch(() => null);
    if (alerts && this.person()?.owner) this.billingPaused.set(alerts.length > 0);
  }

  async attempt(work: () => Promise<unknown>) {
    this.error.set('');
    try {
      await work();
    } catch (error) {
      if (error instanceof HttpErrorResponse && error.status === 401 && this.person()) await this.load();
      this.error.set(failure(error));
    }
  }

  async load(preferred = localStorage.getItem('project')) {
    const ticket = ++this.version;
    try {
      this.error.set('');
      const data = await this.api.request('state', state);
      if (ticket !== this.version) return;
      const path = appPath();
      const invitation = path === '/invite' && data.ready;
      if (!data.user || data.user.id !== this.person()?.id) this.clear();
      this.state.set(data);
      if (!invitation) {
        const target = !data.ready
          ? '/setup'
          : !data.user
            ? '/login'
            : ['/login', '/setup'].includes(path)
              ? '/'
              : path;
        const link = new URLSearchParams(location.search).get('connect');
        if (target !== path) {
          const resume =
            link &&
            /^[a-f0-9-]{36}$/.test(link) &&
            ['/login', '/settings/mcp-clients'].includes(path) &&
            data.ready;
          await this.router.navigateByUrl(
            resume ? (data.user ? '/settings/mcp-clients' : '/login') + '?connect=' + link : target,
            { replaceUrl: true },
          );
        }
      }
      const current = data.projects.find((item) => item.id === preferred) ?? data.projects[0];
      if (current) await this.open(current);
      else this.clear();
    } catch (error) {
      this.error.set(failure(error));
    }
  }
  private clear() {
    this.agentsRequest++;
    this.agents.set([]);
    this.selected.set(undefined);
    this.channels.set([]);
    this.team.set({ members: [], invitations: [] });
    this.active.set(undefined);
  }
  async open(next: Project) {
    const ticket = ++this.version;
    if (this.active()?.id !== next.id) this.clear();
    const [channels, people] = await Promise.all([
      this.api.request('projects/' + next.id + '/channels', channel.array()),
      this.api.request('projects/' + next.id + '/team', team),
    ]);
    if (ticket !== this.version) return;
    localStorage.setItem('project', next.id);
    if (this.active()?.id !== next.id || this.active()?.role !== next.role) {
      this.active.set(next);
      this.agents.set([]);
      void this.attempt(() => this.refreshAgents());
    }
    this.team.set(people);
    this.channels.set(channels);
    this.pick(channels.find((c) => c.id === localStorage.getItem('channel:' + next.id)) ?? channels[0]);
  }
  async refreshAgents() {
    const project = this.active();
    const ticket = ++this.agentsRequest;
    if (!project || project.role === 'guest') return;
    const list = await this.api.request('projects/' + project.id + '/agents', agentProfile.array());
    if (ticket === this.agentsRequest) this.agents.set(list);
  }
  pick(item?: Channel) {
    this.selected.set(item);
    if (item) localStorage.setItem('channel:' + this.active()?.id, item.id);
  }
  async create(name: string) {
    const created = await this.api.request('projects', project, { name });
    await this.load(created.id);
  }
  async logout() {
    await this.api.action('auth/sign-out');
    this.clear();
    await this.load();
  }
}
