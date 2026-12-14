import React, { useEffect, useState } from 'react';

const successExample = { sender: 'alice', recipient: 'bob', amount: '20.00' };
const rollbackExample = { ...successExample, recipient: 'carol' };
const formatNumber = new Intl.NumberFormat('en-HK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function money(cents) {
  return `HK$${formatNumber.format(cents / 100)}`;
}

async function request(path, options) {
  let response;
  try {
    response = await fetch(`/api${path}`, options);
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error('連線中斷，未能確認操作結果。請先查核餘額，再決定是否重試。');
  }
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.message ?? '未能確認操作結果。請先查核餘額。');
  }
  if (response.status !== 204) return response.json();
}

function submitTransfer(sender, recipient, amountCents) {
  return request('/transfers', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sender, recipient, amountCents }),
  });
}

export default function App() {
  const [accounts, setAccounts] = useState(null);
  const [balanceError, setBalanceError] = useState('');
  const [form, setForm] = useState(successExample);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    request('/accounts', { signal: controller.signal }).then(setAccounts).catch((error) => {
      if (error.name !== 'AbortError') setBalanceError('暫時讀取唔到戶口餘額。');
    });
    return () => controller.abort();
  }, []);

  async function runAction(label, action) {
    setBusy(label);
    setNotice(null);
    try {
      setNotice({ tone: 'success', message: await action() });
    } catch (error) {
      setNotice({ tone: 'error', message: error.message });
    }
    try {
      setAccounts(await request('/accounts'));
      setBalanceError('');
    } catch {
      setBalanceError('未能更新餘額。頁面顯示上次讀取嘅數值。');
    } finally {
      setBusy('');
    }
  }

  function handleSubmit(event) {
    event.preventDefault();
    const [dollars, cents = ''] = form.amount.split('.');
    const amountCents = Number(dollars) * 100 + Number(cents.padEnd(2, '0'));
    runAction('轉帳中', async () => {
      await submitTransfer(form.sender, form.recipient, amountCents);
      return `已提交 ${money(amountCents)}。扣款同入帳已生效。`;
    });
  }

  function runConcurrentTransfers() {
    runAction('測試並發中', async () => {
      const results = await Promise.allSettled([
        submitTransfer('alice', 'bob', 8000),
        submitTransfer('alice', 'bob', 8000),
      ]);
      const committed = results.filter(({ status }) => status === 'fulfilled').length;
      const firstRejection = results.find(({ status }) => status === 'rejected');
      const summary = `兩筆並發請求，${committed} 筆收到提交確認。${firstRejection?.reason.message ?? ''}`;
      if (committed === 0) throw new Error(summary);
      return summary;
    });
  }

  function reset() {
    runAction('重設中', async () => {
      await request('/reset', { method: 'POST' });
      return '三個示範戶口已回復初始餘額。';
    });
  }

  function loadExample(example) {
    setForm(example);
    setNotice(null);
  }

  return (
    <main>
      <h1>ACID 轉帳示範</h1>

      <section aria-labelledby="balances-heading">
        <header className="section-heading">
          <h2 id="balances-heading">戶口餘額</h2>
          <button type="button" onClick={reset} disabled={Boolean(busy)}>重設餘額</button>
        </header>
        {balanceError && <p className="error" role="alert">{balanceError}</p>}
        {!accounts && !balanceError && <p role="status">讀取餘額中…</p>}
        {accounts && (
          <table aria-labelledby="balances-heading">
            <thead>
              <tr><th scope="col">戶口</th><th scope="col">餘額</th></tr>
            </thead>
            <tbody>
              {accounts.map(({ name, balanceCents }) => (
                <tr key={name}>
                  <th scope="row" className="account-name">{name}</th>
                  <td>{money(balanceCents)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">總額</th>
                <td>{money(accounts.reduce((sum, account) => sum + account.balanceCents, 0))}</td>
              </tr>
            </tfoot>
          </table>
        )}
      </section>

      <section aria-labelledby="transfer-heading">
        <h2 id="transfer-heading">轉帳</h2>
        <form onSubmit={handleSubmit}>
          <fieldset disabled={Boolean(busy) || !accounts}>
            <div className="fields">
              <label>付款戶口
                <select value={form.sender} onChange={(event) => setForm({ ...form, sender: event.target.value })}>
                  {accounts?.map(({ name }) => <option key={name} value={name}>{name}</option>)}
                </select>
              </label>
              <label>收款戶口
                <select value={form.recipient} onChange={(event) => setForm({ ...form, recipient: event.target.value })}>
                  {accounts?.map(({ name }) => <option key={name} value={name}>{name}</option>)}
                </select>
              </label>
              <label>轉帳金額（HK$）
                <input
                  required
                  type="text"
                  inputMode="decimal"
                  pattern="[0-9]{1,3}([.][0-9]{1,2})?"
                  title="輸入最多兩個小數位嘅金額"
                  value={form.amount}
                  onChange={(event) => setForm({ ...form, amount: event.target.value })}
                />
              </label>
            </div>
            <button type="submit" className="primary">確認轉帳</button>
          </fieldset>
        </form>

        <div className="examples" role="group" aria-label="示範操作">
          <button type="button" onClick={() => loadExample(successExample)} disabled={Boolean(busy)}>載入成功例子</button>
          <button type="button" onClick={() => loadExample(rollbackExample)} disabled={Boolean(busy)}>載入回滾例子</button>
          <button type="button" onClick={runConcurrentTransfers} disabled={Boolean(busy) || !accounts}>同時轉兩筆 HK$80</button>
        </div>
        <p className="note">並發例子由 Alice 轉俾 Bob。重設餘額後試，一筆會成功。</p>
        <div className="feedback" role="status">
          {notice && <p className={notice.tone}>{notice.message}</p>}
          {!notice && busy && <p>{busy}…</p>}
        </div>
      </section>
    </main>
  );
}
