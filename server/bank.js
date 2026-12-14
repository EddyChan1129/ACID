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

  // MySQL transaction 屬於一條 connection。由 pool 借一條，整筆轉帳都用返佢。
  // 直接用 pool.execute() 逐句寫入會各自 autocommit，check.js 有實際對照。
  const connection = await pool.getConnection();
  let commitRequested = false;
  let reusable = true;

  try {
    await connection.beginTransaction();

    const balances = await lockAccounts(connection, sender, recipient);
    if (balances[sender] < amountCents) {
      throw new BankError('INSUFFICIENT_FUNDS', '扣款戶口餘額不足，轉帳已取消。', 409);
    }

    // A · Atomicity（原子性）。Alice 轉 HK$20 俾 Carol 時，第一句先將 Alice 由 HK$100 扣到 HK$80。
    // 第二句會令 Carol 由 HK$190 升到 HK$210，超過 CHECK 上限，MySQL 會拋錯。
    // 下方 ROLLBACK 撤銷先前扣款，Alice 回到 HK$100。兩個 UPDATE 喺同一筆 transaction。
    await moveBalance(connection, sender, recipient, amountCents);

    // D · Durability（持久性）。Compose 設定 innodb_flush_log_at_trx_commit=1，InnoDB
    // 每次 COMMIT 都將 redo log 寫入並 flush 到磁碟。MySQL 資料目錄掛喺 mysql_data volume。
    // 例如 Alice → Bob HK$20 已提交，強制停止再重建 MySQL 之後仍會讀到 HK$80 同 HK$70。
    commitRequested = true;
    await connection.commit();
  } catch (error) {
    // CHECK 失敗同預設嘅 lock wait timeout 都可以只撤銷出錯嗰句 SQL。
    // 呢度 rollback 整筆 transaction，撤銷同一條 connection 之前做過嘅寫入。
    try {
      await connection.rollback();
    } catch (rollbackError) {
      // 未能清理交易狀態時銷毀 connection，避免 pool 將佢借畀下一個 request。
      reusable = false;
      connection.destroy();
      console.error('Could not roll back the database connection', rollbackError);
    }

    if (commitRequested) {
      // 例如 MySQL 已提交，但回應途中斷線。應用程式要回報結果未確認，盲目重試可能扣兩次。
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
  // I · Isolation（隔離性）。FOR UPDATE 先鎖住戶口，再用讀到嘅餘額判斷可唔可以扣款。
  // 例如兩筆同時由 Alice 轉 HK$80 俾 Bob。第一筆將 Alice 由 HK$100 扣到 HK$20 再提交。
  // 第二筆要等鎖釋放，之後讀到最新嘅 HK$20，所以會因餘額不足而回滾。
  // 同一對戶口一律按名排序鎖。即使一筆 Alice → Bob，另一筆 Bob → Alice，都先鎖 Alice，減少 deadlock。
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
  // C · Consistency（一致性）。例如 Alice 轉 HK$20 俾 Bob，兩邊用同一個整數金額 2000 仙。
  // Alice 由 10000 減到 8000，Bob 由 5000 加到 7000，兩戶合計仍然係 15000 仙。
  // schema.sql 嘅 CHECK 另外守住每戶 0 至 20000 仙嘅範圍，直接寫 SQL 都要遵守。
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
