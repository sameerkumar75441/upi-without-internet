import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { apiClient as api, jsonRequest as json } from './services/apiClient.js';
import { createSocketClient } from './services/socketClient.js';
import { money } from './utils/formatters.js';
import { getAccessToken, setAccessToken } from './services/authSession.js';
import { addOfflinePayment, encryptOfflinePayload, getOfflinePayments, markExpiredPayments, sha256Hex } from './services/offlinePaymentStore.js';
import { syncQueuedPayments } from './services/offlineSyncService.js';
import { useNetworkStatus } from './hooks/useNetworkStatus.js';
import { registerServiceWorker } from './services/serviceWorker.js';


function App() {
  const [accounts, setAccounts] = useState([]), [transactions, setTransactions] = useState([]), [mesh, setMesh] = useState(null);
  const [offlinePayments, setOfflinePayments] = useState([]), [currentUser, setCurrentUser] = useState(null), [offlineSyncPin, setOfflineSyncPin] = useState('');
  const [authReady, setAuthReady] = useState(false), [authView, setAuthView] = useState('login'), [authBusy, setAuthBusy] = useState(false);
  const [authForm, setAuthForm] = useState({ holderName:'', email:'', password:'', vpa:'alice@demo', pin:'' });
  const [connected, setConnected] = useState(false), [busy, setBusy] = useState(false), [tab, setTab] = useState('Overview');
  const [selected, setSelected] = useState('alice@demo'), [notice, setNotice] = useState('Welcome to MeshPay. Demo mode is active.'), [noticeType, setNoticeType] = useState('info');
  const [amount, setAmount] = useState('250'), [to, setTo] = useState('bob@demo'), [pin, setPin] = useState(''), [addAmount, setAddAmount] = useState('1000');
  const [newContact, setNewContact] = useState('');
  const isOnline = useNetworkStatus();
  const refresh = async () => {
    if (!getAccessToken()) return;
    const [wallet, transactions, m, profile] = await Promise.all([api('/wallets/me'), api('/transactions'), api('/mesh/state'), api('/auth/me')]);
    const a = [{ _id: wallet.wallet.id, vpa: wallet.wallet.vpa, holderName: wallet.wallet.vpa.split('@')[0], balance: wallet.wallet.balance }];
    setAccounts(a); setTransactions(transactions.items || []); setMesh(m); setCurrentUser(profile.user);
    if (!a.some(x => x.vpa === selected) && a[0]) setSelected(a[0].vpa);
  };
  const authenticate = async (path, body) => {
    setAuthBusy(true);
    try { const result = await api(path, json(body)); setAccessToken(result.accessToken); setCurrentUser(result.user); const account = { vpa: result.wallet.vpa, holderName: result.user.fullName, balance: result.wallet.balance }; setSelected(account.vpa); setAccounts(current => current.some(a=>a.vpa===account.vpa)?current:[...current,account]); setAuthReady(true); await refresh(); }
    catch(e) { setNotice(e.message); setNoticeType('error'); }
    finally { setAuthBusy(false); }
  };
  useEffect(() => {
    api('/auth/refresh', { method: 'POST' }).then(async result => { setAccessToken(result.accessToken); setCurrentUser(result.user); setSelected(result.wallet.vpa); setAuthReady(true); await refresh(); }).catch(() => {});
    const socket = createSocketClient();
    socket.on('connect', () => setConnected(true)); socket.on('disconnect', () => setConnected(false));
    socket.on('mesh:update', update => { refresh().catch(() => {}); if (update.type === 'transaction:settled') { setNotice('A demo payment was settled successfully.'); setNoticeType('success'); } });
    socket.on('wallet:update', () => refresh().catch(() => {}));
    return () => socket.close();
  }, []);
  const me = accounts.find(a => a.vpa === selected) || accounts[0];
  const myTransactions = transactions.filter(t => t.senderVpa === me?.vpa || t.receiverVpa === me?.vpa);
  const totals = useMemo(() => ({ settled: transactions.filter(t => t.status === 'SETTLED').length, pending: mesh?.pendingPackets || 0, volume: transactions.filter(t => t.status === 'SETTLED').reduce((s,t) => s + Number(t.amount),0) }), [transactions, mesh]);
  const refreshOfflinePayments = async ownerUserId => {
    if (!ownerUserId) return;
    setOfflinePayments(await markExpiredPayments(ownerUserId));
  };
  useEffect(() => { refreshOfflinePayments(currentUser?.id).catch(() => {}); }, [currentUser?.id]);
  useEffect(() => {
    if (!isOnline || !currentUser?.id || !getAccessToken()) return;
    syncQueuedPayments({ ownerUserId: currentUser.id, api, onChange: setOfflinePayments }).then(async ({ attempted }) => {
      if (attempted) { await refresh(); setNotice('Queued offline payments were synchronized.'); setNoticeType('success'); }
    }).catch(() => {});
  }, [isOnline, currentUser?.id]);
  const confirmOfflineSync = async () => {
    if (!currentUser?.id || !isOnline) return;
    const result = await syncQueuedPayments({ ownerUserId: currentUser.id, api, authorizationPin: offlineSyncPin, onChange: setOfflinePayments });
    if (result.authorizationRequired) { setNotice('Enter your wallet PIN to synchronize queued payments.'); setNoticeType('error'); return; }
    setOfflineSyncPin(''); await refresh(); setNotice(result.attempted ? 'Queued payments were synchronized.' : 'No queued payments are ready to sync.'); setNoticeType('success');
  };
  const action = async (fn, success) => { setBusy(true); try { await fn(); if (success) { setNotice(success); setNoticeType('success'); } await refresh(); } catch(e) { setNotice(e.message); setNoticeType('error'); } finally { setBusy(false); } };
  const queueOfflinePayment = async ({ receiverVpa, numericAmount, clientTransactionId = crypto.randomUUID() }) => {
      const createdAt = new Date().toISOString(), expiresAt = new Date(Date.now() + Number(import.meta.env.VITE_OFFLINE_PAYMENT_TTL_MS || 86400000)).toISOString();
      const canonicalIntent = JSON.stringify({ amount: numericAmount, clientTransactionId, createdAt, currency: 'INR', expiresAt, receiverVpa });
      if (!currentUser?.id) throw new Error('Sign in again before queuing a payment.');
      const encryptedPayload = await encryptOfflinePayload({ receiverVpa, amount: numericAmount, currency: 'INR', clientTransactionId, createdAt, expiresAt });
      const payment = { localId: crypto.randomUUID(), clientTransactionId, ownerUserId: currentUser.id, ownerVpa: me.vpa, senderVpa: me.vpa, receiverVpa, amount: numericAmount, currency: 'INR', createdAt, expiresAt, status: 'QUEUED_OFFLINE', retryCount: 0, lastAttemptAt: null, lastError: null, syncAttemptId: null, transactionId: null, encryptedPayload, payloadHash: await sha256Hex(canonicalIntent) };
      await addOfflinePayment(payment); await refreshOfflinePayments(currentUser.id); setNotice('Payment queued offline. Confirm your PIN after reconnection to process it.'); setNoticeType('info');
  };
  const sendOnline = async () => {
    if (!me) { setNotice('Wallet is still loading.'); setNoticeType('error'); return; }
    const receiverVpa = to.trim().toLowerCase(), numericAmount = Number(amount);
    if (!/^[a-z0-9][a-z0-9._-]{1,30}@[a-z][a-z0-9-]{1,30}$/.test(receiverVpa)) { setNotice('Enter a valid receiver VPA.'); setNoticeType('error'); return; }
    if (me.vpa === receiverVpa || !Number.isFinite(numericAmount) || numericAmount <= 0 || !/^\d{4,8}$/.test(pin)) { setNotice('Choose another receiver, a valid amount, and a 4–8 digit wallet PIN.'); setNoticeType('error'); return; }
    if (!isOnline) {
      try { await queueOfflinePayment({ receiverVpa, numericAmount }); } catch (error) { setNotice(error.message || 'Could not save this offline payment.'); setNoticeType('error'); }
      return;
    }
    const clientTransactionId = crypto.randomUUID();
    setBusy(true);
    try { const result = await api('/transactions/online', json({ receiverVpa, amount: numericAmount, pin, clientTransactionId })); setNotice(`Transaction ${result.transaction.transactionId} settled successfully.`); setNoticeType('success'); await refresh(); }
    catch (error) { if (error.isNetworkError) { try { await queueOfflinePayment({ receiverVpa, numericAmount, clientTransactionId }); } catch (queueError) { setNotice(queueError.message || 'Could not save this offline payment.'); setNoticeType('error'); } } else { setNotice(error.message); setNoticeType('error'); } }
    finally { setBusy(false); }
  };
  const addDemo = () => action(async () => api('/wallets/demo-topup', json({ amount: Number(addAmount) })), `${money(addAmount)} demo funds added.`);
  const meshSend = () => action(async () => { await api('/demo/send', json({ senderVpa: me.vpa, receiverVpa: to, amount: Number(amount), pin })); }, 'Encrypted packet injected. Run gossip, then bridge upload to settle.');
  const meshAction = path => action(async () => { const result = await api(path, { method: 'POST' }); if (path.endsWith('flush')) setNotice(`${result.uploadsAttempted} bridge upload(s) processed. Check transaction status below.`); }, 'Mesh updated.');
  const addBeneficiary = () => action(async () => { await api('/beneficiaries', json({ ownerVpa: me.vpa, beneficiaryVpa: newContact.trim() })); setNewContact(''); }, 'Beneficiary saved.');

  return !authReady ? <div className="auth-screen"><div className="auth-card"><a className="brand auth-brand" href="#home"><span className="brand-icon">M</span><span>meshpay<small>DEMO WALLET</small></span></a><div className="overline">A SMARTER WAY TO MOVE DEMO MONEY</div><h1>{authView==='signup'?'Create your wallet':'Welcome back'}</h1><p>Sign in to your secure MeshPay simulation wallet.</p>{authView==='signup'&&<label>FULL NAME<input value={authForm.holderName} onChange={e=>setAuthForm({...authForm,holderName:e.target.value})} placeholder="Your name"/></label>}<label>EMAIL ADDRESS<input type="email" value={authForm.email} onChange={e=>setAuthForm({...authForm,email:e.target.value})} placeholder="you@example.com"/></label><label>PASSWORD<input type="password" value={authForm.password} onChange={e=>setAuthForm({...authForm,password:e.target.value})} placeholder="At least 8 characters"/></label>{authView==='signup'&&<label>4 DIGIT WALLET PIN<input type="password" maxLength="8" value={authForm.pin} onChange={e=>setAuthForm({...authForm,pin:e.target.value})}/></label>}<button className="primary full" disabled={authBusy} onClick={()=>authView==='signup'?authenticate('/auth/register',authForm):authenticate('/auth/login',{email:authForm.email,password:authForm.password})}>{authBusy?'Please wait…':authView==='signup'?'Create account':'Sign in'} <span>→</span></button><div className="auth-switch">{authView==='signup'?'Already have a wallet?':'New to MeshPay?'} <button onClick={()=>setAuthView(authView==='signup'?'login':'signup')}>{authView==='signup'?'Sign in':'Create account'}</button></div><small className="auth-foot">Simulation only · no real UPI or banking access</small></div></div> : <div className="app-shell">
    <aside className="sidebar"><a className="brand" href="#home"><span className="brand-icon">M</span><span>meshpay<small>DEMO WALLET</small></span></a>
      <div className="workspace-label">WORKSPACE</div><nav>{['Overview','Send money','Transactions','Beneficiaries','Offline mesh','Admin'].map((item,i)=><button key={item} className={tab===item?'nav-item active':'nav-item'} onClick={()=>setTab(item)}><span>{['⌂','↗','▤','♧','⌁','⚙'][i]}</span>{item}{item==='Transactions'&&<small>{myTransactions.length}</small>}</button>)}</nav>
      <div className="side-bottom"><div className="security-note"><span>◈</span><b>Safe demo environment</b><p>All balances are simulated. No real money moves.</p></div><div className="profile-mini"><div className="avatar">{me?.holderName?.[0]||'U'}</div><div><b>{me?.holderName||'Loading wallet'}</b><small>{me?.vpa||'demo account'}</small></div><button className="dots" onClick={()=>{api('/auth/logout',{method:'POST'}).catch(()=>{});setAccessToken(null);setCurrentUser(null);setAuthReady(false)}}>Sign out</button></div></div>
    </aside>
    <main className="main-area"><header className="topbar"><div className="breadcrumb">Workspace <span>/</span> <b>{tab}</b></div><div className="top-actions"><span className={`connection ${connected?'connected':''}`}><i/>{connected?'Live':'Connecting'}</span><button className="icon-button" aria-label="Notifications" onClick={()=>setTab('Transactions')}>♧<em/></button><button className="user-chip" onClick={()=>setSelected(me?.vpa==='alice@demo'?'bob@demo':'alice@demo')}><span className="avatar small">{me?.holderName?.[0]||'U'}</span><span>{me?.holderName||'Wallet'}</span><span>⌄</span></button></div></header>
      <div className="content"><div className="welcome-row"><div><div className="overline">SATURDAY, YOUR DEMO WALLET</div><h1>{tab==='Overview'?`Good day, ${me?.holderName||'there'}`:tab}</h1><p>Here’s what’s happening with your MeshPay wallet today.</p></div><button className="primary" onClick={()=>setTab('Send money')}>＋ Send money</button></div>
        <div className={`notice ${noticeType}`}><span>{noticeType==='error'?'!':noticeType==='success'?'✓':'✦'}</span>{notice}<button onClick={()=>setNotice('')}>×</button></div>
        <div className="notice info"><span>{isOnline?'●':'○'}</span><b>{isOnline?'ONLINE':'OFFLINE'}</b> · {offlinePayments.filter(p=>['QUEUED_OFFLINE','SYNCING','SYNC_RECEIVED','PENDING_SETTLEMENT','AUTHORIZATION_REQUIRED'].includes(p.status)).length} payment(s) waiting to sync</div>
        {isOnline&&offlinePayments.some(p=>p.status==='AUTHORIZATION_REQUIRED')&&<div className="notice info"><span>◈</span><b>PIN confirmation required</b><input type="password" inputMode="numeric" maxLength="8" value={offlineSyncPin} onChange={e=>setOfflineSyncPin(e.target.value)} placeholder="Wallet PIN"/><button className="secondary" onClick={confirmOfflineSync}>Sync queued payments</button></div>}
        <section className="balance-layout"><article className="balance-card"><div className="balance-top"><div><span>AVAILABLE DEMO BALANCE</span><button className="eye" title="Select demo account">◉</button></div><select value={me?.vpa||''} onChange={e=>setSelected(e.target.value)}>{accounts.map(a=><option key={a.vpa} value={a.vpa}>{a.holderName} · {a.vpa}</option>)}</select></div><strong>{money(me?.balance)}</strong><div className="balance-foot"><span><i/>Simulated wallet</span><span>•••• {String(me?._id||'').slice(-4)||'0000'}</span></div></article>
          <article className="quick-card"><div className="quick-title"><b>Quick actions</b><span>Manage your demo wallet</span></div><div className="quick-actions"><button onClick={()=>setTab('Send money')}><i className="qa blue">↗</i><span>Send<br/>money</span></button><button onClick={()=>document.getElementById('topup')?.focus()}><i className="qa green">＋</i><span>Add demo<br/>money</span></button><button onClick={()=>setTab('Offline mesh')}><i className="qa purple">⌁</i><span>Offline<br/>mode</span></button><button onClick={()=>setTab('Beneficiaries')}><i className="qa amber">♧</i><span>Contacts</span></button></div></article></section>
        <section className="stat-grid"><article><span>Settled transfers</span><div><b>{totals.settled}</b><i className="stat-icon green">✓</i></div><small>Across demo wallets</small></article><article><span>Pending mesh packets</span><div><b>{totals.pending}</b><i className="stat-icon purple">⌁</i></div><small>Awaiting bridge upload</small></article><article><span>Demo volume</span><div><b>{money(totals.volume)}</b><i className="stat-icon blue">₹</i></div><small>Successfully settled</small></article></section>
        {(tab==='Overview'||tab==='Send money')&&<section className="columns"><article className="panel transfer-panel"><div className="panel-head"><div><h2>{tab==='Send money'?'Send money':'Quick transfer'}</h2><p>Instant demo transfer between wallets</p></div><span className="secure-tag">◈ Secure</span></div><label>FROM WALLET<select value={me?.vpa||''} onChange={e=>setSelected(e.target.value)}>{accounts.map(a=><option key={a.vpa} value={a.vpa}>{a.holderName} ({a.vpa}) · {money(a.balance)}</option>)}</select></label><label>RECIPIENT VPA<input value={to} onChange={e=>setTo(e.target.value)} placeholder="bob@demo" autoCapitalize="none"/></label><div className="amount-row"><label>AMOUNT<input type="number" min="1" value={amount} onChange={e=>setAmount(e.target.value)}/></label><label>DEMO PIN<input type="password" maxLength="8" value={pin} onChange={e=>setPin(e.target.value)}/></label></div><button className="primary full" disabled={busy} onClick={sendOnline}>Send {money(amount)} <span>→</span></button><p className="microcopy">Demo PIN: 1234 · Transfers use simulated wallet funds.</p></article>
          <article className="panel topup-panel"><div className="panel-head"><div><h2>Add demo money</h2><p>Top up your simulated balance</p></div><span className="secure-tag green-tag">＋ Wallet</span></div><div className="topup-art"><div className="coin">₹</div><div><b>Practice without risk</b><span>Funds are for this demo only</span></div></div><label>AMOUNT TO ADD<input id="topup" type="number" min="1" value={addAmount} onChange={e=>setAddAmount(e.target.value)}/></label><div className="preset-row">{[500,1000,5000].map(n=><button key={n} className={Number(addAmount)===n?'preset chosen':'preset'} onClick={()=>setAddAmount(String(n))}>+{money(n)}</button>)}</div><button className="secondary full" disabled={busy} onClick={addDemo}>Add demo funds <span>＋</span></button></article></section>}
        {(tab==='Overview'||tab==='Transactions')&&<section className="panel table-panel"><div className="panel-head"><div><h2>Recent activity</h2><p>Your latest wallet and offline mesh transactions</p></div><button className="link-button" onClick={()=>setTab('Transactions')}>View all <span>→</span></button></div><TransactionTable rows={tab==='Transactions'?transactions:myTransactions.slice(0,5)} me={me} /></section>}
        {(tab==='Overview'||tab==='Beneficiaries')&&<section className="panel contacts-panel"><div className="panel-head"><div><h2>People</h2><p>Your demo wallet directory</p></div><button className="link-button" onClick={()=>setTab('Beneficiaries')}>Manage <span>→</span></button></div><div className="contact-list">{accounts.filter(a=>a.vpa!==me?.vpa).slice(0,4).map((a,i)=><button key={a.vpa} className="contact" onClick={()=>{setTo(a.vpa);setTab('Send money')}}><span className={`avatar contact-avatar color-${i}`}>{a.holderName[0]}</span><span><b>{a.holderName}</b><small>{a.vpa}</small></span><span className="contact-arrow">↗</span></button>)}</div>{tab==='Beneficiaries'&&<div className="inline-add"><input placeholder="Add VPA, e.g. alice@demo" value={newContact} onChange={e=>setNewContact(e.target.value)}/><button className="secondary" disabled={busy||!newContact.trim()} onClick={addBeneficiary}>Add contact</button></div>}</section>}
        {(tab==='Overview'||tab==='Offline mesh')&&<section className="panel mesh-panel"><div className="panel-head"><div><h2>Offline mesh mode</h2><p>Encrypted packet routing with deferred demo settlement</p></div><span className="offline-label"><i/> SIMULATION</span></div><div className="mesh-explainer"><div className="mesh-step"><i>1</i><b>Encrypt</b><small>Create secure packet</small></div><span>→</span><div className="mesh-step"><i>2</i><b>Gossip</b><small>Relay across devices</small></div><span>→</span><div className="mesh-step"><i>3</i><b>Bridge</b><small>Upload when online</small></div><span>→</span><div className="mesh-step"><i>4</i><b>Settle</b><small>Update demo ledger</small></div></div><div className="mesh-compose"><label>PAY TO<select value={to} onChange={e=>setTo(e.target.value)}>{accounts.filter(a=>a.vpa!==me?.vpa).map(a=><option key={a.vpa} value={a.vpa}>{a.holderName} · {a.vpa}</option>)}</select></label><label>AMOUNT<input type="number" min="1" value={amount} onChange={e=>setAmount(e.target.value)}/></label><button className="primary" disabled={busy} onClick={meshSend}>🔒 Inject encrypted packet</button></div><div className="mesh-buttons"><button className="secondary" disabled={busy} onClick={()=>meshAction('/mesh/gossip')}>📶 Run gossip round</button><button className="secondary" disabled={busy} onClick={()=>meshAction('/mesh/flush')}>📡 Bridge upload</button><span>{mesh?.devices?.length||0} virtual nodes · {connected?'live updates on':'connecting…'}</span></div></section>}
        {tab==='Admin'&&<section className="panel table-panel"><div className="panel-head"><div><h2>Demo admin</h2><p>Overview of simulated accounts, activity and mesh nodes</p></div></div><div className="admin-stats"><div><span>Demo users</span><b>{accounts.length}</b></div><div><span>Transactions</span><b>{transactions.length}</b></div><div><span>Virtual mesh nodes</span><b>{mesh?.devices?.length||0}</b></div></div><TransactionTable rows={transactions} me={me}/><div className="admin-note">Admin view is open for this local demonstration. Account balances and payments are simulated.</div></section>}
        <footer><span>© 2026 MeshPay Demo</span><span>Secure wallet experience · Simulation only</span><button onClick={()=>action(async()=>api('/demo/reset-all',{method:'POST'}),'Demo environment reset.')}>Reset demo data</button></footer>
      </div>
    </main>
  </div>;
}

function TransactionTable({rows,me}) { return <div className="table-wrap"><table><thead><tr><th>TRANSACTION</th><th>DATE</th><th>AMOUNT</th><th>STATUS</th></tr></thead><tbody>{rows.map(t=>{const incoming=t.receiverVpa===me?.vpa;return <tr key={t.id||t._id||t.clientTransactionId}><td><span className={`tx-avatar ${incoming?'incoming':''}`}>{incoming?'↙':'↗'}</span><span className="tx-title">{incoming?'Received from':'Sent to'}<small>{incoming?t.senderVpa:t.receiverVpa}</small></span></td><td>{new Date(t.settledAt||t.createdAt||Date.now()).toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'})}</td><td className={incoming?'positive':'negative'}>{incoming?'+':'−'}{money(t.amount)}</td><td><mark className={`status ${String(t.status).toLowerCase()}`}>{t.status==='REJECTED'?'FAILED':t.status}</mark></td></tr>})}{!rows.length&&<tr><td colSpan="4" className="empty">No activity yet. Make a demo transfer to see it here.</td></tr>}</tbody></table></div> }
createRoot(document.getElementById('root')).render(<App/>);
registerServiceWorker();
