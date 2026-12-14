# ACID Lab 轉帳實驗室

用 **React + Express + MySQL 8.4 InnoDB** 做一個本機轉帳實驗。Alice 有 HK$100，Bob 有 HK$50，Carol 有 HK$190，總額 HK$340。每個戶口最多可存 HK$200。API 同資料庫都用整數仙，所以 HK$20 會以 `2000` 傳入。

## 用 Docker 開網頁

喺 project 目錄執行，需要 Docker 同 Docker Compose v2。

```bash
docker compose up --build -d --wait
```

開 [http://localhost:3000](http://localhost:3000)。Express 會提供 React 網頁同 `/api`，MySQL 喺 Compose 內部網絡。若 3000 已被佔用，可以用 `APP_PORT=3001 docker compose up --build -d --wait`，再開 3001。以下指令用預設 3000。

| 想試咩 | 網頁操作 | 預期結果 |
| --- | --- | --- |
| 成功轉帳 | 載入成功例子，再撳「確認轉帳」 | Alice 轉 HK$20 俾 Bob。Alice HK$80、Bob HK$70、Carol HK$190 |
| 入帳失敗 | 先重設，再載入回滾例子並確認 | Carol 入帳後會變 HK$210，MySQL 拒絕入帳。Alice 仍有 HK$100，Carol 仍有 HK$190 |
| 兩筆同時扣款 | 先重設，再撳「同時轉兩筆 HK$80」 | 一筆成功，另一筆餘額不足。Alice HK$20、Bob HK$130、Carol HK$190 |

全部例子都可以用「重設餘額」重做。停止示範用 `docker compose down`，下次啟動會沿用 named volume 裏面嘅資料。

## 邊段 code 係精華

- [server/bank.js](server/bank.js) 嘅 `transfer()` 由 pool 借出一條 connection，用 `beginTransaction()` 開 transaction。按戶口名排序逐行 `SELECT ... FOR UPDATE`，兩邊鎖齊先檢查餘額，再經 `moveBalance()` 執行扣款同入帳。兩個 `UPDATE` 用同一條 connection，同一個 transaction。
- `await connection.commit()` 成功先由 [server/app.js](server/app.js) 回傳 `{"status":"committed"}`。一有 exception 就入 `catch` 執行 `rollback()`。`finally` 將可重用嘅 connection 交返 pool。如果 `ROLLBACK` 失敗，會銷毀嗰條 connection。
- [schema.sql](schema.sql) 用 `ENGINE=InnoDB` 同 `CHECK (balance_cents BETWEEN 0 AND 20000)`。任何寫入，包括直接執行 SQL，都要遵守餘額範圍。轉帳總額守恆由 `moveBalance()` 對兩邊使用同一個金額，再以 transaction 一次提交保證。[MySQL CHECK constraints](https://dev.mysql.com/doc/refman/8.4/en/create-table-check-constraints.html)
- [web/src/App.jsx](web/src/App.jsx) 將表單金額轉成整數仙，再呼叫 `POST /api/transfers`。成功或被拒絕之後都向 `GET /api/accounts` 重新讀取資料庫餘額。

### Transaction 點樣行

```text
借出一條 connection
  BEGIN
    SELECT sender / recipient FOR UPDATE（固定順序）
    檢查戶口同餘額
    UPDATE 付款戶口，扣款
    UPDATE 收款戶口，入帳
  COMMIT → HTTP 200
  有錯 → ROLLBACK → 交畀 Express error middleware
釋放 connection
```

用 `pool.execute()` 逐句執行時，每個呼叫都可以借到唔同 connection，而且 autocommit 會令成功嘅 statement 各自提交。交易中跟住 `beginTransaction()` 嘅查詢要用嗰條 `connection`。用 `FOR UPDATE` 讀取時，第二筆轉帳會等相同戶口嘅鎖，攞到鎖之後按最新餘額判斷可唔可以扣款。[MySQL autocommit](https://dev.mysql.com/doc/refman/8.4/en/innodb-autocommit-commit-rollback.html) · [MySQL locking reads](https://dev.mysql.com/doc/refman/8.4/en/innodb-locking-reads.html)

### Error 點樣處理

| 發生咩事 | 後端處理 |
| --- | --- |
| 金額或戶口格式有問題 | 開 transaction 前拒絕，回 `400` |
| 戶口不存在 | 拋 `ACCOUNT_NOT_FOUND`，rollback 後回 `404` |
| 餘額不足 | 拋 `INSUFFICIENT_FUNDS`，rollback 後回 `409` |
| 扣款成功後，入帳違反 `CHECK` | MySQL 拒絕入帳。`catch` 執行完整 rollback，撤銷前一個扣款，再回 `409 BALANCE_LIMIT` |
| Deadlock 或 lock wait timeout | 執行完整 rollback，回 `409 TRANSACTION_ABORTED`。重試嘅單位係整筆轉帳。MySQL 預設喺 lock wait timeout 只撤銷等鎖嘅 statement，所以應用程式要處理其餘已執行嘅 statement。[InnoDB error handling](https://dev.mysql.com/doc/refman/8.4/en/innodb-error-handling.html) |
| 已送出 `COMMIT`，但收唔到確認 | 回 `503 OUTCOME_UNKNOWN`。伺服器可能已經提交，要先查核交易結果。真實付款系統可用交易 ID 同 idempotency key 查核同安全重試。 |

## 驗證 A、C、I

```bash
docker compose exec -T app npm run check
```

`check` 會用實際 MySQL 驗證結果，並重設三個示範戶口。執行時請暫停網頁轉帳。

| 驗證 | 實際做法 | 通過條件 |
| --- | --- | --- |
| **A · Atomicity** | 用完全相同嘅兩個 `UPDATE`，先以 autocommit 執行，再用 transaction 執行。兩次都由 Alice 轉 HK$20 俾 Carol，第二個 `UPDATE` 都撞上限。 | Autocommit 留低扣款，總額跌到 HK$320。Transaction 撤銷扣款，總額維持 HK$340。 |
| **C · Consistency** | 直接嘗試將 Alice 改成負數，再執行一筆合法轉帳。 | `CHECK` 拒絕負數。合法轉帳後總額維持 HK$340。 |
| **I · Isolation** | 用 `Promise.allSettled()` 同時發出兩筆 Alice → Bob HK$80。 | 只收到一筆成功，另一筆因餘額不足而被拒絕。Alice 最後有 HK$20。 |

## 驗證 D · Durability

先收到 `committed`，再用 `SIGKILL` 強制停止 MySQL，保留 volume 重建 container。可以用以下指令完整重做一次。

```bash
curl -fsS -X POST http://localhost:3000/api/reset
curl -fsS -X POST http://localhost:3000/api/transfers \
  -H 'Content-Type: application/json' \
  -d '{"sender":"alice","recipient":"bob","amountCents":2000}'
docker compose kill db
docker compose up -d --force-recreate --wait db
curl -fsS http://localhost:3000/api/accounts
```

重建後仍然讀到 Alice `8000`、Bob `7000`、Carol `19000`。`compose.yaml` 將 `/var/lib/mysql` 掛到 `mysql_data` volume，並設定 `innodb_flush_log_at_trx_commit=1`，讓 InnoDB 喺每次提交時寫入並 flush redo log。 [MySQL flush 設定](https://dev.mysql.com/doc/refman/8.4/en/innodb-parameters.html#sysvar_innodb_flush_log_at_trx_commit) · [Docker volumes](https://docs.docker.com/engine/storage/volumes/)
