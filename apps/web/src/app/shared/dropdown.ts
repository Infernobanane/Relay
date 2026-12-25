import {
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  output,
  signal,
  afterRenderEffect,
  viewChild,
} from '@angular/core';
import { LucideCheck, LucideChevronDown } from '@lucide/angular';

let nextId = 0;
@Component({
  selector: 'relay-dropdown',
  imports: [LucideCheck, LucideChevronDown],
  host: {
    '[class.compact]': 'compact()',
    '(document:pointerdown)': 'outside($event)',
  },
  template: `
    <button
      #trigger
      type="button"
      class="trigger"
      role="combobox"
      aria-haspopup="listbox"
      [attr.aria-label]="label()"
      [attr.aria-expanded]="open()"
      [attr.aria-controls]="open() ? listId : null"
      [attr.aria-activedescendant]="open() ? listId + '-' + index() : null"
      [disabled]="disabled() || !items().length"
      (click)="toggle()"
      (keydown)="navigate($event)"
      (blur)="close()"
    >
      <span class="truncate" [class.placeholder]="!selected()">{{ selected()?.name ?? label() }}</span>
      <svg lucideChevronDown aria-hidden="true" />
    </button>
    @if (open()) {
      <ul [id]="listId" role="listbox" [attr.aria-label]="label()" (mousedown)="$event.preventDefault()">
        @for (item of items(); track item.id; let i = $index) {
          <li
            role="option"
            [id]="listId + '-' + i"
            [attr.aria-selected]="item.id === value()"
            [class.highlight]="i === index()"
            (pointermove)="index.set(i)"
            (click)="choose(item.id)"
          >
            <span>{{ item.name }}</span>
            @if (item.id === value()) {
              <svg lucideCheck aria-hidden="true" />
            }
          </li>
        }
      </ul>
    }
  `,
  styleUrl: './dropdown.css',
})
export class Dropdown<T extends string> {
  readonly label = input.required<string>();
  readonly items = input.required<readonly { id: T; name: string }[]>();
  readonly value = input<T>();
  readonly disabled = input(false);
  readonly compact = input(false);
  readonly changed = output<T>();
  protected readonly listId = 'choices-' + nextId++;
  protected readonly open = signal(false);
  protected readonly index = signal(0);
  protected readonly selected = computed(() => this.items().find((item) => item.id === this.value()));
  private readonly trigger = viewChild.required<ElementRef<HTMLButtonElement>>('trigger');
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private prefix = '';
  private lastKey = 0;

  constructor() {
    effect(() => {
      if (this.disabled() || !this.items()[this.index()]) this.close();
    });
    afterRenderEffect(() => {
      if (this.open())
        document.getElementById(this.listId + '-' + this.index())?.scrollIntoView({ block: 'nearest' });
    });
  }
  protected outside(event: PointerEvent) {
    if (this.open() && !event.composedPath().includes(this.host.nativeElement)) this.close();
  }
  protected close() {
    this.open.set(false);
    this.prefix = '';
  }
  protected toggle() {
    if (this.open()) return this.close();
    this.trigger().nativeElement.focus({ preventScroll: true });
    this.index.set(
      Math.max(
        0,
        this.items().findIndex((item) => item.id === this.value()),
      ),
    );
    this.open.set(true);
  }
  protected choose(id: T) {
    this.close();
    if (id !== this.value()) this.changed.emit(id);
  }
  protected navigate(event: KeyboardEvent) {
    const key = event.key;
    if (event.ctrlKey || event.metaKey || event.isComposing) return;
    if (key === 'Tab') return this.close();
    if (key === 'Escape') {
      if (this.open()) {
        event.preventDefault();
        event.stopPropagation();
        this.close();
      }
      return;
    }
    const items = this.items();
    if (
      !items.length ||
      (key.length !== 1 && !['Enter', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key))
    )
      return;
    event.preventDefault();
    const wasOpen = this.open();
    if (!wasOpen) this.toggle();
    switch (key) {
      case 'Enter':
      case ' ':
        if (wasOpen) this.choose(items[this.index()]!.id);
        break;
      case 'Home':
        this.index.set(0);
        break;
      case 'End':
        this.index.set(items.length - 1);
        break;
      case 'ArrowDown':
      case 'ArrowUp':
        if (wasOpen)
          this.index.update((i) => (i + (key === 'ArrowDown' ? 1 : -1) + items.length) % items.length);
        break;
      default: {
        const now = Date.now();
        this.prefix = (now - this.lastKey > 650 ? '' : this.prefix) + key.toLocaleLowerCase();
        this.lastKey = now;
        const match = items.findIndex((item) => item.name.toLocaleLowerCase().startsWith(this.prefix));
        if (match >= 0) this.index.set(match);
      }
    }
  }
}
