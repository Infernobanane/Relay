import { Component, input, signal } from '@angular/core';

@Component({
  selector: 'relay-avatar',
  host: { class: 'avatar', 'aria-hidden': 'true' },
  template: `
    @if (person().image && failed() !== person().image) {
      <img [src]="'api/v1/avatars/' + person().image" alt="" (error)="failed.set(person().image)" />
    } @else {
      {{ person().name.charAt(0).toUpperCase() }}
    }
  `,
})
export class Avatar {
  readonly person = input.required<{ name: string; image: string | null }>();
  protected readonly failed = signal<string | null>(null);
}
