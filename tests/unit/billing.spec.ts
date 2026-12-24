import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { amount, cost, decimal, units } from '../../libs/contracts/billing.ts';
await test('USD bleiben exakt bis zur zwölften Nachkommastelle', () => {
  const price = { inputRate: '2.000000', outputRate: '8.000000' };
  assert.equal(cost(price, 8000, 2000), '0.032');
  assert.equal(cost(price, 6000, 1000), '0.02');
  assert.equal(cost({ inputRate: '0.000001', outputRate: '0' }, 1, 0), '0.000000000001');
  assert.equal(decimal(units('1') - units('0.95') - units('0.032')), '0.018');
  assert.throws(() => cost(price, -1, 1));
  assert.throws(() => cost(price, 1.1, 1));
  for (const invalid of [-1, 1, '-0.1', '1e2', '0.0000000000001', 'NaN', 'Infinity']) {
    assert.equal(amount.safeParse(invalid).success, false);
  }
});
