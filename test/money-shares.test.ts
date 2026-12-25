import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { hundredthsToText, textToHundredths } from '../src/money.ts';
import { checkShares, equalShares, exactShares } from '../src/shares.ts';

const code = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return 'no error';
};

describe('money', () => {
  test('text and hundredths', () => {
    for (const [hundredths, text] of [[0, '0.00'], [5, '0.05'], [1250, '12.50'], [50_000, '500.00'], [Number.MAX_SAFE_INTEGER, '90071992547409.91']] as const) {
      assert.equal(hundredthsToText(hundredths), text);
      assert.equal(textToHundredths(text), hundredths);
    }
    assert.equal(textToHundredths('12.5'), 1250);
    assert.equal(textToHundredths('25'), 2500);
    assert.equal(textToHundredths('0.29'), 29);
  });

  test('refuses what is not an exact amount', () => {
    for (const bad of [-1, 1.5, Number.NaN, Infinity, 2 ** 53, '5' as never]) assert.equal(code(() => hundredthsToText(bad)), 'badAmount');
    for (const bad of ['', '-1', '+1', '1.234', '1,000', '1e3', '.5', '5.', ' 5', 'NaN', '90071992547409.92', 5 as never]) {
      assert.equal(code(() => textToHundredths(bad)), 'badAmount', String(bad));
    }
  });
});

describe('shares', () => {
  const owedOf = (shares: { owedInHundredths: number }[]) => shares.map((share) => share.owedInHundredths);

  test('leftovers go to the first people', () => {
    const shares = equalShares({ costInHundredths: 100, userIds: [1, 2, 3], paidByUserId: 2 });
    assert.deepEqual(owedOf(shares), [34, 33, 33]);
    assert.deepEqual(shares.map((share) => share.paidInHundredths), [0, 100, 0]);
  });

  test('yen are split in whole units', () => {
    const shares = equalShares({ costInHundredths: 50_000, userIds: [1, 2, 3], paidByUserId: 1, smallestUnitInHundredths: 100 });
    assert.deepEqual(owedOf(shares), [16_700, 16_700, 16_600]);
    assert.equal(code(() => equalShares({ costInHundredths: 150, userIds: [1], paidByUserId: 1, smallestUnitInHundredths: 100 })), 'badAmount');
    assert.equal(code(() => equalShares({ costInHundredths: 100, userIds: [1], paidByUserId: 1, smallestUnitInHundredths: 0 })), 'badAmount');
  });

  test('a payer outside the split owes nothing', () => {
    const shares = exactShares({ costInHundredths: 300, paidByUserId: 9, owed: [{ userId: 1, owedInHundredths: 300 }] });
    assert.deepEqual(shares, [
      { person: { userId: 1 }, paidInHundredths: 0, owedInHundredths: 300 },
      { person: { userId: 9 }, paidInHundredths: 300, owedInHundredths: 0 },
    ]);
  });

  test('refuses shares Splitwise would refuse or record wrongly', () => {
    assert.equal(code(() => exactShares({ costInHundredths: 300, paidByUserId: 1, owed: [{ userId: 1, owedInHundredths: 299 }] })), 'badShares');
    assert.equal(code(() => equalShares({ costInHundredths: 300, paidByUserId: 1, userIds: [] })), 'badShares');
    assert.equal(code(() => equalShares({ costInHundredths: 300, paidByUserId: 1, userIds: [1, 1] })), 'duplicatePerson');
    const byEmail = (email: string, owed: number, paid: number) => ({
      person: { email, firstName: 'Ravi', lastName: 'Rao' },
      paidInHundredths: paid,
      owedInHundredths: owed,
    });
    const twice = [byEmail('ravi@example.com', 1, 2), byEmail('RAVI@example.com', 1, 0)];
    assert.equal(code(() => checkShares({ costInHundredths: 2, shares: twice })), 'duplicatePerson');
    const one = [byEmail('ravi@example.com', 2, 2)];
    assert.equal(code(() => checkShares({ costInHundredths: 2, shares: one })), 'no error');
    assert.equal(code(() => checkShares({ costInHundredths: 2, shares: one, description: ' ' })), 'badText');
    assert.equal(code(() => checkShares({ costInHundredths: 2, shares: one, date: 'tomorrow' })), 'badDate');
    assert.equal(code(() => checkShares({ costInHundredths: 3, shares: one })), 'badShares');
    assert.equal(code(() => checkShares({ costInHundredths: 0, shares: [] })), 'badShares');
  });

  test('equal shares always add up and differ by at most one unit', () => {
    for (const unit of [1, 100]) {
      for (let units = 0; units <= 400; units += 7) {
        for (let size = 1; size <= 23; size += 1) {
          const cost = units * unit;
          const userIds = Array.from({ length: size }, (_, index) => index + 1);
          const owed = owedOf(equalShares({ costInHundredths: cost, userIds, paidByUserId: 1, smallestUnitInHundredths: unit }));
          assert.equal(owed.reduce((sum, value) => sum + value, 0), cost);
          assert.ok(Math.max(...owed) - Math.min(...owed) <= unit);
          assert.ok(owed.every((value) => value % unit === 0));
        }
      }
    }
  });
});
