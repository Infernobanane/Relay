import type * as z from 'zod/v4';
import type { desktopFeed } from '../../../../../libs/contracts/desktop';
import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { type Entry, type Message, feed } from '../../../../../libs/contracts/relay';
import { Workspace } from '../shared/workspace';
import { failure } from '../shared/api';
import { runRecord, type RunRecord } from '../../../../../libs/contracts/runs';

@Injectable()
export class ChannelFeed {
  private readonly ws = inject(Workspace);
  private readonly life = inject(DestroyRef);
  readonly messages = signal<Message[]>([]);
  readonly byId = computed(() => new Map(this.messages().map((item) => [item.id, item])));
  readonly chatPeers = signal<string[]>([]);
  private peerExpiry?: number;
  readonly desktop = signal<z.infer<typeof desktopFeed> | null>(null);
  readonly respond = signal(true);
  private checked = 0;
  readonly entries = signal<Entry[]>([]);
  readonly runs = signal<RunRecord[]>([]);
  private runRequest = 0;
  readonly online = signal(false);
  readonly loaded = signal(false);
  private loading = false;
  private pending = false;
  private socket?: WebSocket;
  private reconnect?: number;
  private path = '';
  private id = '';

  start(id: string) {
    this.id = id;
    this.path = 'channels/' + id;
    this.connect();
    void this.refresh();
    const fallback = window.setInterval(() => {
      if (this.online() && this.desktop() && Date.now() - this.checked > 12000) void this.refresh();
      if (!this.online()) {
        void this.refresh();
        void this.refreshRuns();
        void this.ws.attempt(() => this.ws.refreshAgents());
      }
    }, 8000);
    this.life.onDestroy(() => {
      window.clearTimeout(this.reconnect);
      window.clearTimeout(this.peerExpiry);
      window.clearInterval(fallback);
      this.socket?.close();
    });
  }
  private connect() {
    const url = new URL('api/v1/live/' + this.id, document.baseURI);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(url);
    this.socket = socket;
    socket.onopen = () => {
      this.online.set(true);
      void this.refreshRuns();
      void this.ws.attempt(() => this.ws.refreshAgents());
    };
    socket.onmessage = (event) => {
      if (event.data === 'team') void this.ws.load(this.ws.active()?.id);
      else if (event.data === 'agents') void this.ws.attempt(() => this.ws.refreshAgents());
      else if (event.data === 'runs') void this.refreshRuns();
      else void this.refresh();
    };
    socket.onclose = (event) => {
      if (this.life.destroyed) return;
      this.online.set(false);
      if (event.code === 4003) {
        this.runRequest++;
        this.runs.set([]);
        this.desktop.set(null);
        this.chatPeers.set([]);
        this.messages.set([]);
        this.entries.set([]);
        void this.ws.load();
      }
      this.reconnect = window.setTimeout(() => this.connect(), 2500);
    };
  }

  async refreshRuns() {
    const ticket = ++this.runRequest;
    if (!this.ws.writable()) {
      this.runs.set([]);
      return;
    }
    try {
      const runs = await this.ws.api.request(this.path + '/runs', runRecord.array());
      if (ticket === this.runRequest && !this.life.destroyed && this.ws.writable()) this.runs.set(runs);
    } catch (error) {
      if (ticket !== this.runRequest || this.life.destroyed) return;
      if (error instanceof HttpErrorResponse && [401, 403, 404].includes(error.status)) {
        this.runs.set([]);
        await this.ws.load();
      } else this.ws.error.set(failure(error));
    }
  }

  async refresh() {
    if (this.loading) {
      this.pending = true;
      return;
    }
    this.loading = true;
    try {
      do {
        this.pending = false;
        const cursor = this.messages().at(-1)?.position ?? 0;
        const page = await this.ws.api.request(this.path + '/messages?after=' + cursor, feed);
        if (this.life.destroyed) return;
        if (page.messages.length) this.messages.update((items) => [...items, ...page.messages]);
        this.entries.set(page.entries);
        this.checked = Date.now();
        this.desktop.set(page.desktop);
        const peers = page.chatPeers.filter((c) => Date.parse(c.expiresAt) > Date.now());
        this.chatPeers.set(peers.map((c) => c.name));
        window.clearTimeout(this.peerExpiry);
        if (peers.length) {
          const end = Math.min(...peers.map((c) => Date.parse(c.expiresAt)));
          this.peerExpiry = window.setTimeout(
            () => void this.refresh(),
            Math.min(2147483647, Math.max(1000, end - Date.now())),
          );
        }
        if (page.more) this.pending = true;
      } while (this.pending);
      this.loaded.set(true);
    } catch (error) {
      if (error instanceof HttpErrorResponse && [401, 403, 404].includes(error.status)) {
        this.desktop.set(null);
        this.chatPeers.set([]);
        this.messages.set([]);
        this.entries.set([]);
        await this.ws.load();
      } else this.ws.error.set(failure(error));
    } finally {
      this.loading = false;
    }
  }
}
