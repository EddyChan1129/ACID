import assert from 'node:assert/strict';
import { listAccounts, moveBalance, resetBalances, transfer } from './bank.js';
import { pool } from './db.js';

const initial = { alice: 10000, bob: 5000, carol: 19000 };

async function assertBalances(expected) {
  const accounts = await listAccounts(pool);
  const balances = Object.fromEntries(accounts.map(({ name, balanceCents }) => [name, balanceCents]));
  assert.deepEqual(balances, expected);
}

try {
  await resetBalances(pool);

  await assert.rejects(moveBalance(pool, 'alice', 'carol', 2000), { code: 'ER_CHECK_CONSTRAINT_VIOLATED' });
  await assertBalances({ ...initial, alice: 8000 });
  console.log('A: Autocommit left the debit applied. Total fell from 34000 to 32000 cents.');

  await resetBalances(pool);
  await assert.rejects(
    transfer(pool, { sender: 'alice', recipient: 'carol', amountCents: 2000 }),
    { code: 'BALANCE_LIMIT' },
  );
  await assertBalances(initial);
  console.log('A: The transaction rolled back the debit. Total stayed at 34000 cents.');

  await assert.rejects(
    pool.execute('UPDATE accounts SET balance_cents = -1 WHERE name = ?', ['alice']),
    { code: 'ER_CHECK_CONSTRAINT_VIOLATED' },
  );
  await assertBalances(initial);
  await transfer(pool, { sender: 'alice', recipient: 'bob', amountCents: 2000 });
  await assertBalances({ ...initial, alice: 8000, bob: 7000 });
  console.log('C: CHECK rejected a negative balance. A valid transfer conserved 34000 cents.');

  await resetBalances(pool);
  const payment = { sender: 'alice', recipient: 'bob', amountCents: 8000 };
  const results = await Promise.allSettled([transfer(pool, payment), transfer(pool, payment)]);
  assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 1);
  assert.equal(results.find(({ status }) => status === 'rejected').reason.code, 'INSUFFICIENT_FUNDS');
  await assertBalances({ ...initial, alice: 2000, bob: 13000 });
  console.log('I: One concurrent transfer committed. The other saw insufficient funds.');

  await resetBalances(pool);
  console.log('A, C and I passed. Demo balances restored. See the README for the crash recovery check.');
} finally {
  await pool.end();
}
