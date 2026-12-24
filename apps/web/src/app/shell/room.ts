import { appPath } from '../shared/path';
import { Component, inject, signal, viewChild, type ElementRef } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
  LucidePlus,
  LucideMenu,
  LucideX,
  LucideHash,
  LucideLock,
  LucideUsers,
  LucideMonitor,
  LucideLogOut,
  LucideFolderClosed,
  LucideArrowLeft,
  LucideSettings,
  LucideCrown,
  LucideBot,
  LucideWallet,
  LucideGitBranch,
  LucidePlug,
  LucideServer,
} from '@lucide/angular';
import { catalog } from '../../../../../libs/contracts/providers';
import { ClientSettings } from '../admin/clients';
import { McpSettings } from '../admin/mcp';
import { GithubSettings } from '../admin/github';
import { Billing } from '../admin/billing';
import { channel, type Channel } from '../../../../../libs/contracts/relay';
import { Workspace, roles } from '../shared/workspace';
import { Chat } from '../chat/chat';
import { Settings } from '../admin/settings';
import { AgentEditor } from '../agents/agent-editor';
import { failure } from '../shared/api';

@Component({
  selector: 'relay-room',
  imports: [
    NgTemplateOutlet,
    RouterLink,
    FormsModule,
    LucideWallet,
    LucideGitBranch,
    LucidePlug,
    LucideServer,
    Billing,
    GithubSettings,
    McpSettings,
    ClientSettings,
    Settings,
    AgentEditor,
    LucideCrown,
    LucideBot,
    Chat,
    LucidePlus,
    LucideMenu,
    LucideX,
    LucideHash,
    LucideLock,
    LucideUsers,
    LucideMonitor,
    LucideLogOut,
    LucideFolderClosed,
    LucideArrowLeft,
    LucideSettings,
  ],
  templateUrl: './room.html',
  styleUrl: './room.css',
})
export class Room {
  protected readonly catalog = catalog;
  protected readonly ws = inject(Workspace);
  private readonly router = inject(Router);
  protected readonly settings = appPath().startsWith('/settings/');
  protected readonly clients = appPath() === '/settings/mcp-clients';
  protected readonly mcp = appPath() === '/settings/mcp';
  protected readonly github = appPath() === '/settings/github';
  protected readonly billing = appPath() === '/settings/billing';
  protected readonly roles = roles;
  protected readonly drawer = viewChild.required<ElementRef<HTMLDialogElement>>('drawer');
  protected readonly modal = viewChild.required<ElementRef<HTMLDialogElement>>('modal');
  protected readonly mode = signal<'project' | 'channel'>('project');
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected name = '';
  protected restricted = false;
  protected readonly selected = new Set<string>();

  protected open(mode: 'project' | 'channel') {
    this.drawer().nativeElement.close();
    this.mode.set(mode);
    this.name = '';
    this.restricted = false;
    this.selected.clear();
    this.error.set('');
    this.modal().nativeElement.showModal();
  }
  protected pick(item: Channel) {
    this.ws.pick(item);
    this.drawer().nativeElement.close();
    void this.router.navigateByUrl('/');
  }
  protected switchProject(id: string) {
    const next = this.ws.state()?.projects.find((p) => p.id === id);
    if (next) void this.ws.attempt(() => this.ws.open(next));
  }
  protected async save() {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      const active = this.ws.active();
      if (this.mode() === 'project') {
        await this.ws.create(this.name);
      } else if (active) {
        const next = await this.ws.api.request('projects/' + active.id + '/channels', channel, {
          name: this.name,
          private: this.restricted,
          members: [...this.selected],
        });
        await this.ws.open(active);
        this.ws.pick(next);
      }
      this.modal().nativeElement.close();
      await this.router.navigateByUrl('/');
    } catch (error) {
      this.error.set(failure(error));
    } finally {
      this.busy.set(false);
    }
  }
  protected logout() {
    void this.ws.attempt(() => this.ws.logout());
  }
}
