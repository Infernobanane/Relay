import { catalog, type LiveProvider } from '../../../../libs/contracts/providers.ts';
import { planBytes } from '../../../../libs/contracts/plans.ts';
import { grant, keyVersion } from '../providers/connection.ts';
import { HttpException } from '@nestjs/common';
import { and, desc, eq, gt, isNull, lte, or, sql } from 'drizzle-orm';
import type { z } from 'zod/v4';
import {
  priceVersions as prices,
  billingControls as controls,
  budgetPeriods as periods,
  reservations,
  usageEvents,
} from '../../../../libs/db/schema.ts';
import {
  cost,
  units,
  decimal,
  priceInfo,
  type adjustment,
  type Book,
  type Balance,
  type Quote,
} from '../../../../libs/contracts/billing.ts';
import type { AgentContext } from '../../../../libs/contracts/agents.ts';
import type { Transaction } from '../database.ts';
import { one, conflict } from '../access/permissions.ts';
import type { Job } from '../orchestration/job-state.ts';

export const utcMonth = (now = new Date()) => now.toISOString().slice(0, 7);
export const projectScope = (id: string) => 'project:' + id;
export const clientScope = (id: string) => 'mcp:' + id;
export const taskScope = (id: string) => 'task:' + id;
type Period = typeof periods.$inferSelect;
type Reservation = typeof reservations.$inferSelect;
export type Meter = { input: number; output: number; cached?: number; providerId?: string };
export type Outcome = Meter | 'unknown' | 'release';

export class BillingError extends HttpException {
  constructor(
    readonly code:
      | 'PRICE_UNKNOWN'
      | 'PRICE_CHANGED'
      | 'BUDGET_EXCEEDED'
      | 'BILLING_PAUSED'
      | 'PERIOD_CLOSED'
      | 'INPUT_TOO_LONG',
  ) {
    super(
      {
        INPUT_TOO_LONG: 'Die Texte sind zu lang. Kürze den Auftrag oder wähle weniger Quellen.',
        PRICE_UNKNOWN: 'Kein gültiger, begrenzter Tarif. Bitte prüfe die Kostenverwaltung.',
        PRICE_CHANGED: 'Der Tarif hat sich geändert. Bitte öffne eine neue Vorschau.',
        BUDGET_EXCEEDED: 'Das verfügbare Budget oder das Limit pro Aufruf reicht nicht aus.',
        BILLING_PAUSED:
          'Aufrufe sind nach einer Kostenabweichung pausiert. Bitte kontaktiere den Owner.',
        PERIOD_CLOSED: 'Der Abrechnungsmonat hat gewechselt. Bitte starte erneut.',
      }[code],
      code === 'PRICE_CHANGED' ? 409 : 422,
    );
  }
}

export function asPrice(row: typeof prices.$inferSelect) {
  return priceInfo.parse({ ...row, priceId: row.id, validUntil: row.validUntil?.toISOString() ?? null });
}
export async function activePrice(
  tx: Transaction,
  book: Book,
  provider: LiveProvider = 'openai',
  model?: string,
) {
  const version = book === 'live' ? await keyVersion(tx, provider) : null;
  if (book === 'live' && !version) return undefined;
  const [row] = await tx
    .select()
    .from(prices)
    .where(
      and(
        eq(prices.book, book),
        model ? eq(prices.model, model) : undefined,
        version ? eq(prices.keyVersion, version) : undefined,
        eq(prices.provider, book === 'live' ? provider : 'simulation'),
        isNull(prices.retiredAt),
        lte(prices.validFrom, sql`clock_timestamp()`),
        or(isNull(prices.validUntil), gt(prices.validUntil, sql`clock_timestamp()`)),
      ),
    )
    .orderBy(desc(prices.validFrom))
    .limit(1);
  return row;
}
export function inputBytes(input: AgentContext) {
  return Buffer.byteLength(
    JSON.stringify([input.profile.instructions, input.task, ...input.sources.map((s) => s.body)]),
    'utf8',
  );
}
export async function calculate(
  tx: Transaction,
  input: AgentContext,
  projectId: string,
): Promise<Quote> {
  const { key, model } = input.profile.connection;
  const live = key !== 'simulation';
  const grantId = live ? await grant(tx, projectId, key) : undefined;
  const price = await activePrice(tx, live ? 'live' : 'simulation', live ? key : undefined, model);
  if (
    !price ||
    price.provider !== key ||
    price.model !== model ||
    price.currency !== 'USD' ||
    price.maxOutput !== catalog[key].maxOutput ||
    (live &&
      (!grantId ||
        !price.validUntil ||
        (key !== 'mcp' &&
          (units(price.cachedRate) <= 0n ||
            units(price.cachedRate) > units(price.inputRate) ||
            units(price.outputRate) <= 0n))))
  )
    throw new BillingError('PRICE_UNKNOWN');
  // Bound UTF-8 bytes plus framing. The provider verifies the count before generation.
  const maxInput = live ? inputBytes(input) + 512 : Math.max(8000, inputBytes(input));
  if ((input.stepTitle || input.propose) && inputBytes(input) > planBytes)
    throw new BillingError('INPUT_TOO_LONG');
  if (live && maxInput > 64000) throw new BillingError('INPUT_TOO_LONG');
  return {
    ...asPrice(price),
    grantId,
    maxInput,
    maximumCost:
      key === 'mcp' ? decimal(units(price.inputRate)) : cost(price, maxInput, price.maxOutput),
  };
}

export function empty(scope: string) {
  return { limit: scope.startsWith('task:') ? null : '0', perCall: null, spent: '0', reserved: '0' };
}
export function balance(row: Pick<Period, 'limit' | 'perCall' | 'spent' | 'reserved'>): Balance {
  const sum = units(row.spent) + units(row.reserved);
  const limit = row.limit === null ? null : units(row.limit);
  return {
    limit: row.limit,
    perCall: row.perCall,
    spent: row.spent,
    reserved: row.reserved,
    available: limit === null ? null : decimal(limit > sum ? limit - sum : 0n),
    exhausted: limit !== null && sum >= limit,
    warning: limit !== null && limit > 0n && sum * 5n >= limit * 4n,
  };
}

export async function lockBook(tx: Transaction, book: Book) {
  return one(await tx.select().from(controls).where(eq(controls.book, book)).for('update'));
}
export function at(book: Book, month: string, scope: string) {
  return and(eq(periods.book, book), eq(periods.month, month), eq(periods.scope, scope));
}
export async function lockPeriod(tx: Transaction, book: Book, month: string, scope: string) {
  await tx
    .insert(periods)
    .values({ book, month, scope, ...empty(scope) })
    .onConflictDoNothing();
  return one(
    await tx
      .select()
      .from(periods)
      .where(at(book, month, scope))
      .for('update'),
  );
}
async function lockBudgets(
  tx: Transaction,
  ref: Pick<Reservation, 'book' | 'month' | 'projectId' | 'entryId' | 'clientGrantId'>,
) {
  const rows: Period[] = [];
  const target = ref.clientGrantId ? clientScope(ref.clientGrantId) : taskScope(ref.entryId!);
  for (const scope of ['instance', projectScope(ref.projectId), target]) {
    rows.push(await lockPeriod(tx, ref.book, ref.month, scope));
  }
  return rows;
}
function ensureCapacity(row: Period, maximum: string, held: boolean) {
  const required = units(row.spent) + units(row.reserved) + (held ? 0n : units(maximum));
  if (
    (row.limit !== null && required > units(row.limit)) ||
    (row.perCall !== null && units(maximum) > units(row.perCall))
  )
    throw new BillingError('BUDGET_EXCEEDED');
}

export async function reserve(
  tx: Transaction,
  job: Job,
  input: AgentContext,
  approved: Quote | null,
  clientGrantId: string | null = null,
) {
  if (!!clientGrantId !== !!job.clientRequestId) conflict();
  if (!approved) throw new BillingError('PRICE_CHANGED');
  const { book } = approved;
  if ((await lockBook(tx, book)).paused) throw new BillingError('BILLING_PAUSED');
  const q = await calculate(tx, input, job.projectId);
  if (
    q.grantId !== approved.grantId ||
    q.priceId !== approved.priceId ||
    q.maximumCost !== approved.maximumCost ||
    q.maxInput !== approved.maxInput ||
    q.maxOutput !== approved.maxOutput ||
    q.book !== book
  )
    throw new BillingError('PRICE_CHANGED');
  const month = utcMonth();
  const ref = {
    book,
    month,
    projectId: job.projectId,
    entryId: clientGrantId ? null : input.entryId,
    clientGrantId,
  };
  const rows = await lockBudgets(tx, ref);
  for (const row of rows) ensureCapacity(row, q.maximumCost, false);
  for (const row of rows)
    await tx
      .update(periods)
      .set({ reserved: sql`${periods.reserved}+${q.maximumCost}` })
      .where(at(book, month, row.scope));
  await tx.insert(reservations).values({
    ...ref,
    jobId: job.id,
    priceId: q.priceId,
    grantId: q.grantId,
    maximum: q.maximumCost,
    maxInput: q.maxInput,
    state: 'held',
  });
}

export async function checkDispatch(tx: Transaction, job: Job, input: AgentContext) {
  const [r] = await tx.select().from(reservations).where(eq(reservations.jobId, job.id)).for('update');
  if (!r || r.state !== 'held') throw new BillingError('PRICE_UNKNOWN');
  if ((await lockBook(tx, r.book)).paused) throw new BillingError('BILLING_PAUSED');
  if (r.month !== utcMonth()) throw new BillingError('PERIOD_CLOSED');
  const q = await calculate(tx, input, job.projectId);
  if (
    (r.grantId ?? undefined) !== q.grantId ||
    r.priceId !== q.priceId ||
    r.maxInput !== q.maxInput ||
    units(r.maximum) !== units(q.maximumCost)
  )
    throw new BillingError('PRICE_CHANGED');
  for (const row of await lockBudgets(tx, r)) ensureCapacity(row, r.maximum, true);
  return q;
}

async function apply(
  tx: Transaction,
  r: Reservation,
  kind: 'release' | 'usage' | 'resolve' | 'surcharge',
  amount: string,
  eventKey: string,
  meter?: Meter,
  actorId?: string,
  reason?: string,
) {
  const { book, month } = r;
  await lockBook(tx, book);
  const surcharge = kind === 'surcharge';
  const total = decimal(units(r.actual ?? '0') + units(amount));
  for (const row of await lockBudgets(tx, r)) {
    await tx
      .update(periods)
      .set({
        reserved: sql`${periods.reserved}-${surcharge ? '0' : r.maximum}`,
        spent: sql`${periods.spent}+${amount}`,
      })
      .where(at(book, month, row.scope));
  }
  await tx.insert(usageEvents).values({ jobId: r.jobId, kind, amount, eventKey, actorId, reason });
  await tx
    .update(reservations)
    .set({
      state: kind === 'release' ? 'released' : 'settled',
      actual: total,
      inputTokens: meter?.input,
      cachedTokens: meter?.cached,
      outputTokens: meter?.output,
      providerId: meter?.providerId,
    })
    .where(eq(reservations.jobId, r.jobId));
  if (units(total) > units(r.maximum)) {
    await tx
      .update(controls)
      .set({ paused: true, updatedAt: new Date() })
      .where(eq(controls.book, book));
  }
}

// The reservation row serializes provider responses and manual reconciliation.
// Late charges use the original price and UTC month, even after a tariff change.
export async function settle(tx: Transaction, jobId: string, outcome: Outcome) {
  const [r] = await tx.select().from(reservations).where(eq(reservations.jobId, jobId)).for('update');
  if (!r || !['held', 'unknown'].includes(r.state)) return;
  if (outcome === 'unknown') {
    await tx.update(reservations).set({ state: 'unknown' }).where(eq(reservations.jobId, jobId));
    return;
  }
  if (outcome === 'release') return apply(tx, r, 'release', '0', 'final');
  const price = one(await tx.select().from(prices).where(eq(prices.id, r.priceId)));
  await apply(
    tx,
    r,
    'usage',
    price.provider === 'mcp' ? r.maximum : cost(price, outcome.input, outcome.output, outcome.cached),
    'final',
    price.provider === 'mcp' ? undefined : outcome,
  );
}

export async function reconcile(tx: Transaction, data: z.infer<typeof adjustment>, actorId: string) {
  const r = one(
    await tx.select().from(reservations).where(eq(reservations.jobId, data.jobId)).for('update'),
  );
  const [prior] = await tx
    .select()
    .from(usageEvents)
    .where(and(eq(usageEvents.jobId, r.jobId), eq(usageEvents.eventKey, data.requestId)));
  if (prior) {
    if (
      prior.kind !== data.kind ||
      units(prior.amount) !== units(data.amount) ||
      prior.reason !== data.reason
    )
      conflict();
    return;
  }
  if (
    data.kind === 'resolve' ? r.state !== 'unknown' : r.state !== 'settled' || units(data.amount) === 0n
  )
    conflict();
  await apply(tx, r, data.kind, data.amount, data.requestId, undefined, actorId, data.reason);
}
