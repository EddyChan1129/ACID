import React, { useEffect, useState } from 'react';

const successExample = { sender: 'alice', recipient: 'bob', amount: '20.00' };
const rollbackExample = { ...successExample, recipient: 'carol' };
const formatNumber = new Intl.NumberFormat('en-HK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const properties = [
  ['A', 'Atomicity', '原子性', '扣款同入帳一齊提交。入帳超過上限，扣款亦會回滾。'],
  ['C', 'Consistency', '一致性', 'MySQL CHECK 守住戶口餘額範圍。成功轉帳後，總額維持不變。'],
  ['I', 'Isolation', '隔離性', '同一戶口嘅並發轉帳會等資料列鎖，攞到鎖之後再讀最新餘額。'],
  ['D', 'Durability', '持久性', '已提交嘅轉帳會留喺 MySQL volume。可按 README 強制停止再起服務驗證。'],
];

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
    <>
      <header className="topbar">
        <div className="layout topbar-content">
          <a className="brand" href="#top"><span aria-hidden="true" className="brand-icon">⟷</span> ACID Lab</a>
          <a className="header-link" href="#acid">ACID 原理 <span aria-hidden="true">↓</span></a>
        </div>
      </header>

      <main id="top" className="layout">
        <section className="intro">
          <span className="database"><span aria-hidden="true" /> MySQL 8.4 · InnoDB</span>
          <h1>轉帳實驗室</h1>
          <p>試一次正常轉帳、回滾同並發，睇 MySQL 點樣保住每一仙。</p>
        </section>

        <div className="workspace">
          <section className="panel balances" aria-labelledby="balances-heading">
            <header className="panel-header">
              <h2 id="balances-heading">戶口餘額</h2>
              <button type="button" className="text-button" onClick={reset} disabled={Boolean(busy)}>重設餘額</button>
            </header>
            <div className="total">
              <span>三個戶口總額</span>
              <strong>{accounts ? money(accounts.reduce((sum, account) => sum + account.balanceCents, 0)) : '—'}</strong>
            </div>
            {balanceError && <p className="balance-note" role="alert">{balanceError}</p>}
            {!accounts && !balanceError && <p className="balance-note" role="status">讀取餘額中…</p>}
            <ul className="account-list" aria-label="各戶口餘額" aria-live="polite">
              {accounts?.map(({ name, balanceCents }) => (
                <li key={name}>
                  <span className={`avatar avatar-${name}`} aria-hidden="true">{name[0].toUpperCase()}</span>
                  <span className="account-name">{name}</span>
                  <strong>{money(balanceCents)}</strong>
                </li>
              ))}
            </ul>
          </section>

          <section className="panel transfer" aria-labelledby="transfer-heading">
            <header className="panel-header"><h2 id="transfer-heading">建立轉帳</h2></header>
            <div className="examples" aria-label="載入轉帳情境">
              <button type="button" onClick={() => loadExample(successExample)} disabled={Boolean(busy)}>載入成功例子</button>
              <button type="button" onClick={() => loadExample(rollbackExample)} disabled={Boolean(busy)}>載入回滾例子</button>
            </div>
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
                </div>
                <label className="amount-label">轉帳金額
                  <span className="amount-field"><span>HK$</span><input required type="text" inputMode="decimal" pattern="[0-9]{1,3}([.][0-9]{1,2})?" title="輸入最多兩個小數位嘅金額" value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} /></span>
                </label>
                <button type="submit" className="primary">確認轉帳 <span aria-hidden="true">→</span></button>
              </fieldset>
            </form>

            <div className="concurrent">
              <button type="button" className="text-button" onClick={runConcurrentTransfers} disabled={Boolean(busy) || !accounts}>同時轉兩筆 HK$80 <span aria-hidden="true">↗</span></button>
              <small>由 Alice 轉俾 Bob。重設餘額後試，一筆會成功。</small>
            </div>
            <div className="feedback" role="status" aria-live="polite">
              {notice && <p className={notice.tone}>{notice.message}</p>}
              {!notice && busy && <p className="pending">{busy}…</p>}
            </div>
          </section>
        </div>

        <section id="acid" className="acid" aria-labelledby="acid-heading">
          <h2 id="acid-heading">ACID 原理</h2>
          <div className="properties">
            {properties.map(([letter, english, chinese, detail]) => (
              <article key={letter} className="property">
                <span className="letter" aria-hidden="true">{letter}</span>
                <h3>{english} <span>{chinese}</span></h3>
                <p>{detail}</p>
              </article>
            ))}
          </div>
        </section>
      </main>
    </>
  );
}
