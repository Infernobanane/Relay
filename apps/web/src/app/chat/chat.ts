import {
  Component,
  computed,
  inject,
  input,
  signal,
  viewChild,
  afterRenderEffect,
  type ElementRef,
  type OnInit,
  DestroyRef,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import {
  LucideHash,
  LucideLock,
  LucideCrown,
  LucidePanelRight,
  LucideSearch,
  LucideMessageSquare,
  LucideBookOpen,
  LucideListTodo,
  LucideImages,
  LucideX,
  LucideUserPlus,
  LucidePencil,
  LucideBot,
} from '@lucide/angular';
import type { Channel, Entry } from '../../../../../libs/contracts/relay';
import { modelName } from '../../../../../libs/contracts/providers';
import { Workspace, roles } from '../shared/workspace';
import { Avatar } from '../shared/avatar';
import { notices } from '../../../../../libs/contracts/desktop';
import { Composer } from './composer';
import { ChannelFeed } from './channel-feed';
import { TaskPlanDialog } from '../agents/plan';
import { AgentPreviewDialog } from '../agents/preview';
import { RunHistory } from '../agents/run-history';
import { AgentReply } from '../agents/agent-reply';
import type { RunRecord } from '../../../../../libs/contracts/runs';

@Component({
  selector: 'relay-chat',
  templateUrl: './chat.html',
  styleUrl: './chat.css',
  providers: [ChannelFeed],
  imports: [
    Avatar,
    Composer,
    AgentPreviewDialog,
    TaskPlanDialog,
    RunHistory,
    AgentReply,
    LucideBot,
    DatePipe,
    FormsModule,
    RouterLink,
    LucideHash,
    LucideLock,
    LucideCrown,
    LucidePanelRight,
    LucideSearch,
    LucideMessageSquare,
    LucideBookOpen,
    LucideListTodo,
    LucideImages,
    LucideX,
    LucideUserPlus,
    LucidePencil,
  ],
})
export class Chat implements OnInit {
  protected readonly notices = notices;
  protected readonly deciding = signal(false);
  protected async desktopAction(action: 'accept' | 'deny' | 'stop') {
    const device = this.feed.desktop();
    const turn = device?.turn;
    if (!device?.control || !turn || this.deciding()) return;
    this.deciding.set(true);
    await this.ws.attempt(async () => {
      const ref = { id: device.id, turn: turn.id };
      await this.ws.api.action(
        'channels/' + this.channel().id + '/desktop',
        action === 'stop'
          ? { ...ref, type: 'stop' }
          : { ...ref, type: 'decide', request: turn.pending?.id, decision: action },
      );
      await this.feed.refresh();
    });
    this.deciding.set(false);
  }
  protected readonly modelName = modelName;
  readonly channel = input.required<Channel>();
  protected readonly ws = inject(Workspace);
  protected readonly feed = inject(ChannelFeed);
  protected readonly roles = roles;
  protected readonly tab = signal<'chat' | 'task' | 'knowledge' | 'media'>('chat');
  private readonly wide = window.matchMedia('(min-width:1190px)');
  protected readonly details = signal(this.wide.matches);
  protected readonly searching = signal(false);
  protected readonly query = signal('');
  protected readonly media = signal('');
  protected readonly editing = signal<Entry | undefined>(undefined);
  protected readonly people = computed(
    () => new Map(this.ws.team().members.map((person) => [person.id, person])),
  );
  protected readonly cards = computed(() => new Map(this.feed.entries().map((item) => [item.id, item])));
  protected readonly tasks = computed(() => this.feed.entries().filter((item) => item.kind === 'task'));
  protected readonly runs = computed(() => {
    const groups = new Map<string, RunRecord[]>();
    for (const item of this.feed.runs()) {
      const key = item.entryId + '/' + item.revision;
      const group = groups.get(key);
      if (group) group.push(item);
      else groups.set(key, [item]);
    }
    return groups;
  });
  protected readonly completed = computed(() => this.tasks().filter((item) => item.done).length);
  protected readonly items = computed(() => {
    const term = this.query().toLocaleLowerCase();
    const people = this.people();
    return this.feed
      .messages()
      .map((item) => {
        const person = item.authorId ? people.get(item.authorId) : undefined;
        return { ...item, author: person?.name ?? item.author, person };
      })
      .filter((item) => {
        if (
          term &&
          ![item.author, item.body, ...item.files.map((file) => file.name)].some((part) =>
            part.toLocaleLowerCase().includes(term),
          )
        )
          return false;
        if (this.tab() === 'chat') return true;
        if (this.tab() === 'media') return item.files.some((file) => file.mime.startsWith(this.media()));
        return (
          item.kind === this.tab() &&
          item.entryId &&
          this.cards().get(item.entryId)?.revision === item.revision
        );
      });
  });
  protected readonly timeline = viewChild.required<ElementRef<HTMLElement>>('timeline');
  private readonly destination = signal<string | null>(null);
  private follow = true;
  constructor() {
    const resize = () => this.details.set(this.wide.matches);
    this.wide.addEventListener('change', resize);
    inject(DestroyRef).onDestroy(() => this.wide.removeEventListener('change', resize));
    afterRenderEffect(() => {
      this.items();
      this.feed.desktop();
      this.feed.runs();
      const list = this.timeline().nativeElement;
      const id = this.destination();
      if (id) {
        const target = document.getElementById(id);
        if (!target) return;
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: 'center' });
        this.destination.set(null);
      } else if (this.tab() === 'chat' && this.follow && !this.query())
        list.scrollTop = list.scrollHeight;
    });
  }
  ngOnInit() {
    this.feed.start(this.channel().id);
  }
  protected onScroll() {
    const element = this.timeline().nativeElement;
    this.follow = element.scrollHeight - element.clientHeight - element.scrollTop < 70;
  }
  protected toggleSearch() {
    this.query.set('');
    this.searching.update((v) => !v);
  }
  protected jump(id: string) {
    this.follow = false;
    this.destination.set('m-' + id);
    this.query.set('');
    this.tab.set('chat');
    if (!this.feed.byId().has(id)) void this.feed.refresh();
  }
  protected changeTab(tab: 'task' | 'chat' | 'knowledge' | 'media') {
    this.tab.set(tab);
    this.follow = true;
    this.timeline().nativeElement.scrollTop = 0;
  }
  protected sent() {
    this.editing.set(undefined);
    this.follow = true;
    this.query.set('');
    this.tab.set('chat');
  }
  protected change(item: Entry, body: object) {
    void this.ws.attempt(async () => {
      await this.ws.api.action(
        'channels/' + this.channel().id + '/entries/' + item.id,
        { revision: item.revision, ...body },
        'PATCH',
      );
      await this.feed.refresh();
    });
  }
}
