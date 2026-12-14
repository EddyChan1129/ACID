/*
 * 喺 project 根目錄跑 `docker compose up --build -d --wait app`。
 * Compose 會先啟動 MySQL，等戶口表可用先用 `node server/app.js` 啟動 Express。
 * Express 喺 port 3000 提供 React 網頁同 /api，MySQL 位址由 DB_HOST 等環境變數提供。
 * 用 `curl -fsS http://localhost:3000/api/accounts` 檢查 API，或者跑 `docker compose logs -f app` 睇 log。
 * 跑 `docker compose exec -T app npm run check` 可驗證 A、C、I，仲會重設示範餘額。
 */
import { fileURLToPath } from 'node:url';
import express from 'express';
import { BankError, listAccounts, resetBalances, transfer } from './bank.js';
import { pool } from './db.js';

const app = express();
app.disable('x-powered-by');
app.use('/api', express.json({ limit: '4kb' }), (_request, response, next) => {
  response.set('Cache-Control', 'no-store');
  next();
});

app.get('/api/accounts', async (_request, response) => {
  response.json(await listAccounts(pool));
});

app.post('/api/transfers', async (request, response) => {
  // 例如 {"sender":"alice","recipient":"bob","amountCents":2000} 會轉 HK$20。
  // transfer() 要等 MySQL 確認 COMMIT 先 resolve，所以 HTTP 200 代表已收到提交確認。
  await transfer(pool, request.body);
  response.json({ status: 'committed' });
});

app.post('/api/reset', async (_request, response) => {
  await resetBalances(pool);
  response.sendStatus(204);
});

app.use('/api', (_request, response) => {
  response.status(404).json({ code: 'NOT_FOUND', message: '搵唔到 API。' });
});

app.use(express.static(fileURLToPath(new URL('../web/dist/', import.meta.url))));

app.use((error, _request, response, next) => {
  // Express 5 會將 async route 拋出嘅 error 交畀呢度。
  // 例如 bank.js rollback 完拋出 BALANCE_LIMIT，呢度就回 HTTP 409 同可顯示嘅訊息。
  if (response.headersSent) return next(error);
  if (error instanceof BankError) {
    if (error.status >= 500) console.error(error);
    return response.status(error.status).json({ code: error.code, message: error.message });
  }
  if (error.type === 'entity.parse.failed' || error.type === 'entity.too.large') {
    return response.status(error.status).json({ code: 'INVALID_REQUEST', message: '請傳送有效嘅 JSON。' });
  }

  console.error(error);
  response.status(500).json({ code: 'SERVER_ERROR', message: '系統暫時未能完成操作。' });
});

app.listen(3000, '0.0.0.0', () => {
  console.log('ACID Lab listening on port 3000');
});
