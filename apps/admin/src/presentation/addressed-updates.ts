import {addressedCursorStart,parseAddressedCursor} from '@helpy/contracts';
import type { AddressedCursor, Models } from '@helpy/contracts';
import type { AdminApi } from '../application/catalog-workspace.ts';

type ApplyChanges = (events: readonly Models['AddressedUpdate'][], reconcile: boolean, replaced: boolean) => Promise<boolean>;

/** One cursor for recipient-addressed change signals. Preferences and sound
 * filters are intentionally not applied: this cursor only decides whether a
 * visible page needs an authorized re-read. */
export class AddressedUpdates {
  private after: string | null = null;
  private active = false;
  private accessScope = '';
  private epoch = 0;
  private polling = false;
  private generationPending = false;
  private observed: AddressedCursor | null = null;
  get reconcilingGeneration(): boolean { return this.generationPending; }
  private readonly document: Document;
  private readonly api: AdminApi;

  constructor(document: Document, api: AdminApi) {
    this.document = document;
    this.api = api;
  }

  setActive(value: boolean, accessScope = ''): void {
    if (!value) accessScope = '';
    if (value === this.active && accessScope === this.accessScope) return;
    this.active = value;
    this.accessScope = accessScope;
    this.epoch++;
    this.after = null;
    this.generationPending = false;
    this.observed = null;
    this.polling = false;
  }

  async poll(apply: ApplyChanges): Promise<string | null> {
    if (!this.active || this.polling || this.document.hidden) return null;
    const epoch = this.epoch, requested = this.after;
    this.polling = true;
    try {
      const value = await this.api.query({ type: 'addressed_updates', after: requested ?? addressedCursorStart });
      const current = () => epoch === this.epoch && this.active && !this.document.hidden;
      if (!current() || value.type !== 'addressed_updates' || value.after === null) return null;
      const next = parseAddressedCursor(value.after), previous = parseAddressedCursor(requested);
      if (!next) return null;
      // A restored database can have precisely the same event sequence. The
      // generation, not merely the sequence, owns the applied projection.
      const observed = this.observed;
      const replaced = observed !== null && (observed.generation !== next.generation || next.sequence < observed.sequence);
      this.observed = next;
      if (replaced) this.generationPending = true;
      const reconcile = previous === null || this.generationPending;
      if (!await apply(reconcile ? [] : value.events, reconcile, replaced) || !current()) return null;
      this.after = value.after;
      this.generationPending = false;
      // The sound API still uses a numerical cursor. Never suppress its first
      // read across a generation boundary or an unsuccessful reconciliation.
      return !reconcile&&requested===value.after&&value.events.length===0?String(next.sequence):null;
    } catch {
      // Retain the last applied cursor on transport or projection failure.
      return null;
    } finally {
      if (epoch === this.epoch) this.polling = false;
    }
  }
}
