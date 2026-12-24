import * as z from 'zod/v4';
import { id } from './relay.ts';

export const book = z.enum(['simulation', 'live']);
export type Book = z.infer<typeof book>;
export const amount = z.string().regex(/^(0|[1-9]\d{0,19})(\.\d{1,12})?$/);
export const limit = z.string().regex(/^(0|[1-9]\d{0,8})(\.\d{1,12})?$/);
export const rate = z.string().regex(/^(0|[1-9]\d{0,5})(\.\d{1,6})?$/);
export const month = z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/);
export const tariff = z.strictObject({
  inputRate: rate,
  outputRate: rate,
  validUntil: z.iso.datetime(),
});
export const liveTariff = tariff
  .extend({ cachedRate: rate })
  .refine(
    (data) =>
      units(data.cachedRate) > 0n &&
      units(data.cachedRate) <= units(data.inputRate) &&
      units(data.outputRate) > 0n,
  );
export const priceInfo = z.object({
  priceId: id,
  book,
  provider: z.string(),
  model: z.string(),
  currency: z.literal('USD'),
  source: z.string(),
  cachedRate: amount,
  inputRate: amount,
  outputRate: amount,
  validUntil: z.iso.datetime().nullable(),
  maxOutput: z.int().positive(),
});
export type PriceInfo = z.infer<typeof priceInfo>;
export const quote = priceInfo.extend({
  grantId: id.optional(),
  maximumCost: amount,
  maxInput: z.int().positive(),
});
export type Quote = z.infer<typeof quote>;
export const balance = z.strictObject({
  limit: amount.nullable(),
  perCall: amount.nullable(),
  reserved: amount,
  spent: amount,
  available: amount.nullable(),
  warning: z.boolean(),
  exhausted: z.boolean(),
});
export type Balance = z.infer<typeof balance>;
export const budgetEdit = z
  .strictObject({
    book,
    month,
    scope: z.enum(['instance', 'project', 'task']),
    entryId: id.optional(),
    limit: limit.nullable(),
    perCall: limit.nullable(),
  })
  .refine(
    (data) =>
      (data.scope === 'task') === !!data.entryId && (data.scope === 'task' || data.limit !== null),
  );
export type BudgetEdit = z.infer<typeof budgetEdit>;
export const adjustment = z.strictObject({
  jobId: id,
  requestId: id,
  kind: z.enum(['resolve', 'surcharge']),
  amount: limit,
  reason: z.string().trim().min(4).max(240),
});
export const bookingState = z.enum(['held', 'unknown', 'settled', 'released']);
export const usage = z.object({
  book,
  month,
  current: month,
  paused: z.boolean(),
  price: priceInfo.nullable(),
  instance: balance.nullable(),
  project: balance.nullable(),
  tasks: z.array(
    z.object({
      id,
      title: z.string(),
      balance: balance.nullable(),
      available: amount.nullable(),
      own: amount,
    }),
  ),
  providers: z.array(
    z.object({
      provider: z.string(),
      model: z.string(),
      spent: amount,
      reserved: amount,
      calls: z.int(),
      unknown: z.int(),
    }),
  ),
  calls: z.array(
    z.object({
      jobId: id,
      model: z.string(),
      state: bookingState,
      maximum: amount,
      actual: amount.nullable(),
      cachedTokens: z.int().nullable(),
      inputTokens: z.int().nullable(),
      outputTokens: z.int().nullable(),
      createdAt: z.iso.datetime(),
      providerId: z.string().nullable(),
    }),
  ),
});
export type Usage = z.infer<typeof usage>;

// Monetary amounts use trillionths of a dollar. Tariffs have six decimal
// places per million units, so no fractional unit is rounded during booking.
export function units(value: string) {
  const [whole, fraction = ''] = amount.parse(value).split('.');
  return BigInt(whole + fraction.padEnd(12, '0'));
}
export function decimal(value: bigint) {
  if (value < 0n) throw new RangeError('Negative amount');
  const raw = value.toString().padStart(13, '0');
  return (
    raw.slice(0, -12) +
    '.' +
    raw
      .slice(-12)
      .replace(/0{1,10}$/, '')
      .padEnd(2, '0')
  );
}
export function money(value: string) {
  return decimal(units(value)).replace('.', ',') + ' USD';
}
export function cost(
  price: { inputRate: string; outputRate: string; cachedRate?: string },
  input: number,
  output: number,
  cached = 0,
) {
  if (cached > input || ![input, output, cached].every((n) => Number.isSafeInteger(n) && n >= 0))
    throw new RangeError('Invalid usage');
  return decimal(
    (units(rate.parse(price.inputRate)) * BigInt(input - cached) +
      units(rate.parse(price.cachedRate ?? price.inputRate)) * BigInt(cached) +
      units(rate.parse(price.outputRate)) * BigInt(output)) /
      1000000n,
  );
}
