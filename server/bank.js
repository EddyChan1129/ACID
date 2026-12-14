import { readFileSync } from 'node:fs';

const seedSql = readFileSync(new URL('../seed.sql', import.meta.url), 'utf8');

export class BankError extends Error {
  constructor(code, message, status, options) {
    super(message, options);
    this.code = code;
    this.status = status;
  }
}

export async function transfer(pool, { sender, recipient, amountCents } = {}) {
  if (!isAccountName(sender) || !isAccountName(recipient) || sender === recipient) {
    throw new BankError('INVALID_ACCOUNTS', '請選擇兩個不同嘅戶口。', 400);
  }
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    throw new BankError('INVALID_AMOUNT', '金額必須係正整數仙。', 400);
  }

  const connection = await pool.getConnection();
  let commitRequested = false;
  let reusable = true;

  try {
    await connection.beginTransaction();

    const balances = await lockAccounts(connection, sender, recipient);
    if (balances[sender] < amountCents) {
      throw new BankError('INSUFFICIENT_FUNDS', '扣款戶口餘額不足，轉帳已取消。', 409);
    }

    await moveBalance(connection, sender, recipient, amountCents);

    commitRequested = true;
    await connection.commit();
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      reusable = false;
      connection.destroy();
      console.error('Could not roll back the database connection', rollbackError);
    }

    if (commitRequested) {
      throw new BankError('OUTCOME_UNKNOWN', '未收到提交確認。請先查核交易結果，再決定是否重試。', 503, { cause: error });
    }
    if (error.code === 'ER_CHECK_CONSTRAINT_VIOLATED') {
      throw new BankError('BALANCE_LIMIT', '入帳超過 HK$200 上限，扣款已回滾。', 409, { cause: error });
    }
    if (error.code === 'ER_LOCK_DEADLOCK' || error.code === 'ER_LOCK_WAIT_TIMEOUT') {
      throw new BankError('TRANSACTION_ABORTED', '資料庫鎖定衝突，交易已取消。可以重試整筆轉帳。', 409, { cause: error });
    }
    throw error;
  } finally {
    if (reusable) connection.release();
  }
}

function isAccountName(value) {
  return typeof value === 'string' && /^[a-z]{1,16}$/.test(value);
}

async function lockAccounts(connection, sender, recipient) {
  const balances = Object.create(null);
  // Every transfer acquires the same two account locks in the same order.
  for (const name of [sender, recipient].sort()) {
    const [[account]] = await connection.execute(
      'SELECT balance_cents FROM accounts WHERE name = ? FOR UPDATE',
      [name],
    );
    if (!account) {
      throw new BankError('ACCOUNT_NOT_FOUND', `搵唔到戶口 ${name}。`, 404);
    }
    balances[name] = account.balance_cents;
  }
  return balances;
}

export async function moveBalance(connection, sender, recipient, amountCents) {
  await connection.execute(
    'UPDATE accounts SET balance_cents = balance_cents - ? WHERE name = ?',
    [amountCents, sender],
  );
  await connection.execute(
    'UPDATE accounts SET balance_cents = balance_cents + ? WHERE name = ?',
    [amountCents, recipient],
  );
}

export async function listAccounts(connection) {
  const [accounts] = await connection.execute(
    'SELECT name, balance_cents AS balanceCents FROM accounts ORDER BY name',
  );
  return accounts;
}

export async function resetBalances(connection) {
  await connection.query(seedSql);
}
