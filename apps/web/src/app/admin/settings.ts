import { RouterLink } from '@angular/router';
import { Integrations } from './integrations';
import { ClientSettings } from './clients';
import { McpSettings } from './mcp';
import { GithubSettings } from './github';
import { Billing } from './billing';
import { Account } from './account';
import { Avatar } from '../shared/avatar';
import { appPath } from '../shared/path';
import { Component, computed, effect, inject, signal, DestroyRef } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
  LucideSparkles,
  LucideUserRound,
  LucidePalette,
  LucideMonitor,
  LucideUsers,
  LucidePlug,
  LucideServer,
  LucideGitBranch,
  LucideWallet,
  LucideChevronRight,
  LucideArrowLeft,
  LucideCopy,
  LucideCrown,
  LucideUserPlus,
} from '@lucide/angular';
import * as z from 'zod/v4';
import { sessions, role, type Role } from '../../../../../libs/contracts/relay';
import { Workspace, roles } from '../shared/workspace';
import { Appearance } from '../shared/appearance';

@Component({
  selector: 'relay-settings',
  templateUrl: './settings.html',
  imports: [
    RouterLink,
    Account,
    Avatar,
    Integrations,
    ClientSettings,
    McpSettings,
    GithubSettings,
    Billing,
    LucideSparkles,
    LucideUserRound,
    LucidePalette,
    LucideMonitor,
    LucideUsers,
    LucidePlug,
    LucideServer,
    LucideGitBranch,
    LucideWallet,
    LucideChevronRight,
    LucideArrowLeft,
    DatePipe,
    FormsModule,
    LucideCopy,
    LucideCrown,
    LucideUserPlus,
    Appearance,
  ],
  styleUrl: './settings.css',
})
export class Settings {
  protected readonly ws = inject(Workspace);
  protected readonly page = appPath();
  protected readonly membersPage = this.page === '/settings/members';
  protected readonly roles = roles;
  protected readonly options = role.options;
  protected readonly sessions = signal<z.infer<typeof sessions>>([]);
  protected readonly base = computed(() => 'projects/' + this.ws.active()?.id);
  protected readonly url = signal('');
  protected readonly copied = signal(false);
  protected readonly busy = signal(false);
  protected email = '';
  protected role: Role = 'developer';
  constructor() {
    if (this.page === '/settings/sessions') void this.ws.attempt(() => this.loadSessions());
    effect(() => {
      this.base();
      this.url.set('');
    });
    if (this.membersPage) {
      const timer = window.setInterval(() => {
        if (!document.hidden && !this.busy()) void this.ws.load();
      }, 15000);
      inject(DestroyRef).onDestroy(() => window.clearInterval(timer));
    }
  }

  private async loadSessions() {
    this.sessions.set(await this.ws.api.request('sessions', sessions));
  }
  protected async invite() {
    if (this.busy()) return;
    this.busy.set(true);
    const project = this.ws.active();
    await this.ws.attempt(async () => {
      const { url } = await this.ws.api.request(
        this.base() + '/invitations',
        z.object({ url: z.url() }),
        { email: this.email, role: this.role },
      );
      if (!project || project.id !== this.ws.active()?.id) return;
      this.url.set(url);
      this.copied.set(false);
      this.email = '';
      await this.ws.open(project);
    });
    this.busy.set(false);
  }
  protected copy() {
    void this.ws.attempt(async () => {
      await navigator.clipboard.writeText(this.url());
      this.copied.set(true);
    });
  }
  protected change(path: string, body?: object, prompt?: string) {
    if (prompt && !confirm(prompt)) return;
    void this.ws.attempt(async () => {
      await this.ws.api.action(path, body ?? {}, body ? 'PATCH' : 'DELETE');
      this.url.set('');
      await this.ws.load();
    });
  }
  protected revoke(id: string, current: boolean) {
    void this.ws.attempt(async () => {
      await this.ws.api.action('sessions/' + id, {}, 'DELETE');
      if (current) await this.ws.load();
      else await this.loadSessions();
    });
  }
}
