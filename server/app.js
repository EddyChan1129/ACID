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
