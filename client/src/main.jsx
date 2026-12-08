import { Icon, ReviewPayment, BeneficiaryOptions } from "./Visuals.jsx";
import React, { useEffect, useMemo, useState } from "react";
import { ActivityPanel } from "./ActivityPanel.jsx";
import { cacheMeshKey, sealMeshIntent } from "./services/meshEnvelope.js";
import { MeshDashboard } from "./MeshDashboard.jsx";
import { createRoot } from "react-dom/client";
import "./styles.css";
import "./design.css";
import {
  Brand,
  Theme,
  Entry,
  Contacts,
  Profile,
  History,
  Queue,
  VolumeChart,
  CopyValue,
} from "./Workspace.jsx";
import { apiClient as api, jsonRequest as json } from "./services/apiClient.js";
import { createSocketClient } from "./services/socketClient.js";
import { money } from "./utils/formatters.js";
import { getAccessToken, setAccessToken } from "./services/authSession.js";
import {
  addOfflinePayment,
  encryptOfflinePayload,
  markExpiredPayments,
  sha256Hex,
} from "./services/offlinePaymentStore.js";
import { syncQueuedPayments } from "./services/offlineSyncService.js";
import { useNetworkStatus } from "./hooks/useNetworkStatus.js";
import { registerServiceWorker } from "./services/serviceWorker.js";

function App() {
  const [accounts, setAccounts] = useState([]),
    [transactions, setTransactions] = useState([]),
    [mesh, setMesh] = useState(null);
  const [offlinePayments, setOfflinePayments] = useState([]),
    [currentUser, setCurrentUser] = useState(null),
    [offlineSyncPin, setOfflineSyncPin] = useState("");
  const [authReady, setAuthReady] = useState(false),
    [authView, setAuthView] = useState("login"),
    [authBusy, setAuthBusy] = useState(false);
  const [authForm, setAuthForm] = useState({
    holderName: "",
    email: "",
    password: "",
    vpa: "alice@demo",
    pin: "",
  });
  const [connected, setConnected] = useState(false),
    [busy, setBusy] = useState(false),
    [tab, setTab] = useState("Overview");
  const [socketState, setSocketState] = useState("DISCONNECTED");
  const [selected, setSelected] = useState("alice@demo"),
    [notice, setNotice] = useState("Welcome to MeshPay. Demo mode is active."),
    [noticeType, setNoticeType] = useState("info");
  const [amount, setAmount] = useState("250"),
    [to, setTo] = useState("bob@demo"),
    [pin, setPin] = useState(""),
    [addAmount, setAddAmount] = useState("1000");
  const [collapsed, collapse] = useState(false),
    [hidden, hide] = useState(false),
    [more, openMore] = useState(false);
  const destinations = [
    "Overview",
    "Send money",
    "Wallet",
    "Transactions",
    "Beneficiaries",
    "Offline queue",
    "Offline mesh",
    "Notifications",
    "Profile",
    ...(currentUser?.role === "admin" ? ["Admin"] : []),
  ];
  const [alertsOpen, showAlerts] = useState(false);
  useEffect(() => {
    if (noticeType !== "success" || !notice) return;
    const id = setTimeout(() => setNotice(""), 8000);
    return () => clearTimeout(id);
  }, [noticeType, notice]);
  const navigate = (item) => {
    if (noticeType === "success") setNotice("");
    showAlerts(false);
    setTab(item);
    openMore(false);
    window.scrollTo(0, 0);
  };
  const [revision, bump] = useState(0),
    [unread, setUnread] = useState(0);
  useEffect(() => {
    if (currentUser?.id && navigator.onLine) cacheMeshKey(api).catch(() => {});
  }, [currentUser?.id]);
  const isOnline = useNetworkStatus();
  function applySession(result) {
    setAccessToken(result.accessToken);
    setCurrentUser(result.user);
    setAccounts([
      {
        _id: result.wallet.id,
        vpa: result.wallet.vpa,
        holderName: result.user.fullName,
        status: result.wallet.status,
        balance: result.wallet.balance,
      },
    ]);
    setSelected(result.wallet.vpa);
    setAuthReady(true);
  }
  const refresh = async () => {
    if (!getAccessToken()) return;
    const [transactions, m, profile] = await Promise.all([
      api("/transactions"),
      api("/simulation/topology"),
      api("/auth/me"),
    ]);
    const wallet = profile;
    const a = [
      {
        _id: wallet.wallet.id,
        vpa: wallet.wallet.vpa,
        holderName: profile.user.fullName,
        status: wallet.wallet.status,
        balance: wallet.wallet.balance,
      },
    ];
    setAccounts(a);
    setTransactions(transactions.items || []);
    setMesh({
      devices: m.nodes,
      pendingPackets: m.packets.filter((p) => p.status !== "SETTLED").length,
    });
    setCurrentUser(profile.user);
    if (!a.some((x) => x.vpa === selected) && a[0]) setSelected(a[0].vpa);
  };
  const authenticate = async (path, body) => {
    setAuthBusy(true);
    try {
      const result = await api(path, json(body));
      applySession(result);
      setAuthForm((form) => ({ ...form, password: "", pin: "" }));
    } catch (e) {
      setNotice(e.message);
      setNoticeType("error");
    } finally {
      setAuthBusy(false);
    }
  };
  useEffect(() => {
    const restore = () =>
      !getAccessToken() &&
      api("/auth/refresh", { method: "POST" })
        .then(applySession)
        .catch(() => {});
    restore();
    window.addEventListener("online", restore);
    return () => window.removeEventListener("online", restore);
  }, []);
  useEffect(() => {
    if (!authReady || !currentUser?.id) return;
    let live = true,
      timer;
    setSocketState("CONNECTING");
    const socket = createSocketClient();
    socket.io.on("reconnect_attempt", () => setSocketState("RECONNECTING"));
    const recover = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!live) return;
        refresh().catch(() => {});
        refreshOfflinePayments(currentUser.id).catch(() => {});
        api("/notifications/unread-count")
          .then((x) => live && setUnread(x.count))
          .catch(() => {});
        bump((v) => v + 1);
      }, 100);
    };
    socket.on("connect", () => {
      setConnected(true);
      setSocketState("CONNECTED");
      recover();
    });
    socket.on("disconnect", (reason) => {
      setConnected(false);
      setSocketState("DISCONNECTED");
      if (reason === "io server disconnect") renew();
    });
    async function renew() {
      try {
        const r = await api("/auth/refresh", { method: "POST" });
        if (live && r.user.id === currentUser.id) {
          setAccessToken(r.accessToken);
          socket.connect();
        }
      } catch {
        if (live) {
          setAccessToken(null);
          setAuthReady(false);
          setCurrentUser(null);
        }
      }
    }
    socket.on("connect_error", (e) => {
      if (e.message === "Authentication required") renew();
    });
    const seen = new Set();
    socket.onAny((event, payload) => {
      if (payload?.eventId) {
        if (seen.has(payload.eventId)) return;
        seen.add(payload.eventId);
        if (seen.size > 256) seen.delete(seen.values().next().value);
      }
      if (event === "payment:received" || event === "payment:settled") {
        setNotice(
          event === "payment:received"
            ? "Demo payment received."
            : "Demo payment settled.",
        );
        setNoticeType("success");
      }
      recover();
    });
    window.addEventListener("online", recover);
    recover();
    return () => {
      live = false;
      window.removeEventListener("online", recover);
      setConnected(false);
      clearTimeout(timer);
      socket.removeAllListeners();
      socket.offAny();
      socket.close();
    };
  }, [currentUser?.id, authReady]);
  const me = accounts.find((a) => a.vpa === selected) || accounts[0];
  const myTransactions = transactions.filter(
    (t) => t.senderVpa === me?.vpa || t.receiverVpa === me?.vpa,
  );
  const totals = useMemo(
    () => ({
      settled: transactions.filter((t) => t.status === "SETTLED").length,
      pending: mesh?.pendingPackets || 0,
      volume: transactions
        .filter((t) => t.status === "SETTLED")
        .reduce((s, t) => s + Number(t.amount), 0),
    }),
    [transactions, mesh],
  );
  const refreshOfflinePayments = async (ownerUserId) => {
    if (!ownerUserId) return;
    setOfflinePayments(await markExpiredPayments(ownerUserId));
  };
  useEffect(() => {
    refreshOfflinePayments(currentUser?.id).catch(() => {});
  }, [currentUser?.id]);
  useEffect(() => {
    if (!isOnline || !currentUser?.id || !getAccessToken()) return;
    syncQueuedPayments({
      ownerUserId: currentUser.id,
      api,
      onChange: setOfflinePayments,
    })
      .then(async ({ attempted }) => {
        if (attempted) {
          await refresh();
          setNotice("Queued offline payments were synchronized.");
          setNoticeType("success");
        }
      })
      .catch(() => {});
  }, [isOnline, currentUser?.id]);
  const confirmOfflineSync = async () => {
    if (!currentUser?.id || !isOnline) return;
    const result = await syncQueuedPayments({
      ownerUserId: currentUser.id,
      api,
      authorizationPin: offlineSyncPin,
      onChange: setOfflinePayments,
    });
    if (result.authorizationRequired) {
      setNotice("Enter your wallet PIN to synchronize queued payments.");
      setNoticeType("error");
      return;
    }
    setOfflineSyncPin("");
    await refresh();
    setNotice(
      result.attempted
        ? "Queued payments were synchronized."
        : "No queued payments are ready to sync.",
    );
    setNoticeType("success");
  };
  const action = async (fn, success) => {
    setBusy(true);
    try {
      await fn();
      if (success) {
        setNotice(success);
        setNoticeType("success");
      }
      await refresh();
    } catch (e) {
      setNotice(e.message);
      setNoticeType("error");
    } finally {
      setBusy(false);
    }
  };
  const queueOfflinePayment = async ({
    receiverVpa,
    numericAmount,
    clientTransactionId = crypto.randomUUID(),
  }) => {
    const createdAt = new Date().toISOString(),
      expiresAt = new Date(
        Date.now() +
          Number(import.meta.env.VITE_OFFLINE_PAYMENT_TTL_MS || 86400000),
      ).toISOString();
    const canonicalIntent = JSON.stringify({
      amount: numericAmount,
      clientTransactionId,
      createdAt,
      currency: "INR",
      expiresAt,
      receiverVpa,
    });
    if (!currentUser?.id)
      throw new Error("Sign in again before queuing a payment.");
    const encryptedPayload = await encryptOfflinePayload({
      receiverVpa,
      amount: numericAmount,
      currency: "INR",
      clientTransactionId,
      createdAt,
      expiresAt,
    });
    const payment = {
      localId: crypto.randomUUID(),
      clientTransactionId,
      ownerUserId: currentUser.id,
      ownerVpa: me.vpa,
      senderVpa: me.vpa,
      receiverVpa,
      amount: numericAmount,
      currency: "INR",
      createdAt,
      expiresAt,
      status: "QUEUED_OFFLINE",
      retryCount: 0,
      lastAttemptAt: null,
      lastError: null,
      syncAttemptId: null,
      transactionId: null,
      encryptedPayload,
      payloadHash: await sha256Hex(canonicalIntent),
    };
    payment.envelope = await sealMeshIntent({
      owner: currentUser.id,
      senderVpa: me.vpa,
      receiverVpa,
      amount: numericAmount,
      currency: "INR",
      clientTransactionId,
      packetId: payment.localId,
      expiresAt,
    });
    await addOfflinePayment(payment);
    setPin("");
    await refreshOfflinePayments(currentUser.id);
    setNotice(
      "Payment queued offline. Confirm your PIN after reconnection to process it.",
    );
    setNoticeType("info");
  };
  const sendOnline = async () => {
    if (!me) {
      setNotice("Wallet is still loading.");
      setNoticeType("error");
      return;
    }
    const receiverVpa = to.trim().toLowerCase(),
      numericAmount = Number(amount);
    if (!/^[a-z0-9][a-z0-9._-]{1,30}@[a-z][a-z0-9-]{1,30}$/.test(receiverVpa)) {
      setNotice("Enter a valid receiver VPA.");
      setNoticeType("error");
      return;
    }
    if (
      me.vpa === receiverVpa ||
      !Number.isFinite(numericAmount) ||
      numericAmount <= 0 ||
      !/^\d{4,8}$/.test(pin)
    ) {
      setNotice(
        "Choose another receiver, a valid amount, and a 4–8 digit wallet PIN.",
      );
      setNoticeType("error");
      return;
    }
    if (!isOnline) {
      setBusy(true);
      try {
        await queueOfflinePayment({ receiverVpa, numericAmount });
      } catch (error) {
        setNotice(error.message || "Could not save this offline payment.");
        setNoticeType("error");
      } finally {
        setBusy(false);
      }
      return;
    }
    const clientTransactionId = crypto.randomUUID();
    setBusy(true);
    try {
      const result = await api(
        "/transactions/online",
        json({ receiverVpa, amount: numericAmount, pin, clientTransactionId }),
      );
      setReceipt(result.transaction);
      setPin("");
      setTab("Payment receipt");
      setNotice(
        `Transaction ${result.transaction.transactionId} settled successfully.`,
      );
      setNoticeType("success");
      await refresh();
    } catch (error) {
      if (error.isNetworkError) {
        try {
          await queueOfflinePayment({
            receiverVpa,
            numericAmount,
            clientTransactionId,
          });
        } catch (queueError) {
          setNotice(
            queueError.message || "Could not save this offline payment.",
          );
          setNoticeType("error");
        }
      } else {
        setNotice(error.message);
        setNoticeType("error");
      }
    } finally {
      setBusy(false);
    }
  };
  const [receipt, setReceipt] = useState(null);
  async function logout() {
    try {
      await api("/auth/logout", { method: "POST" });
    } catch (error) {
      setNotice(error.message);
      setNoticeType("error");
      return;
    }
    setAccessToken(null);
    setAuthReady(false);
    setCurrentUser(null);
    setAccounts([]);
    setTransactions([]);
    setReceipt(null);
    setOfflinePayments([]);
    setOfflineSyncPin("");
    setPin("");
    setUnread(0);
    setMesh(null);
    setAuthForm({ holderName: "", email: "", password: "", pin: "" });
    setNotice("");
    setAuthView("login");
    navigate("Overview");
  }
  const addDemo = () =>
    action(
      async () =>
        api("/wallets/demo-topup", json({ amount: Number(addAmount) })),
      `${money(addAmount)} demo funds added.`,
    );

  return !authReady ? (
    <Entry
      view={authView}
      setView={setAuthView}
      form={authForm}
      setForm={setAuthForm}
      busy={authBusy}
      submit={authenticate}
      error={noticeType === "error" ? notice : ""}
    />
  ) : (
    <div className={"app-shell " + (collapsed ? "compact" : "")}>
      <aside className="sidebar">
        <div className="side-brand">
          <Brand />
          <button
            onClick={() => collapse(!collapsed)}
            aria-expanded={!collapsed}
            aria-label="Toggle sidebar"
          >
            <Icon name={collapsed ? "expand" : "collapse"} />
          </button>
        </div>
        <nav aria-label="Workspace">
          {destinations.map((item) => (
            <button
              key={item}
              title={item}
              aria-current={tab === item ? "page" : undefined}
              className={"nav-item " + (tab === item ? "active" : "")}
              onClick={() => navigate(item)}
            >
              <Icon name={item} />
              <span>{item}</span>
            </button>
          ))}
        </nav>
        <div className="side-bottom">
          <div className="security-note">
            <span>◈</span>
            <b>Safe demo environment</b>
            <p>All balances are simulated. No real money moves.</p>
          </div>
          <div className="profile-mini">
            <div className="avatar">{me?.holderName?.[0] || "U"}</div>
            <div>
              <b>{me?.holderName || "Loading wallet"}</b>
              <small>{me?.vpa || "demo account"}</small>
            </div>
            <button className="dots" onClick={logout}>
              Sign out
            </button>
          </div>
        </div>
      </aside>
      <main className="main-area">
        <header className="topbar">
          <div className="breadcrumb">
            Workspace <span>/</span> <b>{tab}</b>
          </div>
          <div className="top-actions">
            <Theme />
            <span className={`connection ${connected ? "connected" : ""}`}>
              <i />
              {connected ? "Live" : socketState}
            </span>
            <button
              className="icon-button"
              aria-label="Notifications"
              aria-expanded={alertsOpen}
              onClick={() => {
                if (tab === "Notifications") navigate("Notifications");
                else showAlerts(!alertsOpen);
              }}
            >
              <Icon name="Notifications" />
              {unread > 0 && <b className="bell-count">{unread}</b>}
            </button>
            {alertsOpen && (
              <aside
                className="notification-popover"
                aria-label="Recent notifications"
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    showAlerts(false);
                    document
                      .querySelector('[aria-label="Notifications"]')
                      ?.focus();
                  }
                }}
              >
                <button onClick={() => showAlerts(false)}>Close</button>
                <ActivityPanel revision={revision} />
                <button onClick={() => navigate("Notifications")}>
                  Open notification history
                </button>
              </aside>
            )}
            <button className="user-chip" onClick={() => navigate("Profile")}>
              <span className="avatar small">{me?.holderName?.[0] || "U"}</span>
              <span>{me?.holderName || "Wallet"}</span>
              <span>⌄</span>
            </button>
          </div>
        </header>
        <div className="content">
          <div className="welcome-row">
            <div>
              <small>PERSONAL WORKSPACE</small>
              <h1>{tab === "Overview" ? "Wallet overview" : tab}</h1>
            </div>
            <button className="primary" onClick={() => navigate("Send money")}>
              Send money ↗
            </button>
          </div>
          {notice && (
            <div role="status" className={`notice ${noticeType}`}>
              <span>
                {noticeType === "error"
                  ? "!"
                  : noticeType === "success"
                    ? "✓"
                    : "✦"}
              </span>
              {notice}
              {notice.startsWith("Payment queued offline") && (
                <button onClick={() => navigate("Offline queue")}>
                  View queued payment
                </button>
              )}
              <button
                aria-label="Dismiss message"
                onClick={() => setNotice("")}
              >
                ×
              </button>
            </div>
          )}
          <div className="notice info">
            <span>{isOnline ? "●" : "○"}</span>
            <b>{isOnline ? "ONLINE" : "OFFLINE"}</b> ·{" "}
            {
              offlinePayments.filter((p) =>
                [
                  "QUEUED_OFFLINE",
                  "SYNCING",
                  "SYNC_RECEIVED",
                  "PENDING_SETTLEMENT",
                  "AUTHORIZATION_REQUIRED",
                ].includes(p.status),
              ).length
            }{" "}
            payment(s) waiting to sync
          </div>
          {isOnline &&
            offlinePayments.some(
              (p) =>
                p.ownerUserId === currentUser?.id &&
                ["AUTHORIZATION_REQUIRED", "QUEUED_OFFLINE"].includes(p.status),
            ) && (
              <div className="notice info">
                <span>◈</span>
                <b>PIN confirmation required</b>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength="8"
                  value={offlineSyncPin}
                  onChange={(e) => setOfflineSyncPin(e.target.value)}
                  placeholder="Wallet PIN"
                />
                <button className="secondary" onClick={confirmOfflineSync}>
                  Sync queued payments
                </button>
              </div>
            )}
          {["Overview", "Wallet"].includes(tab) && (
            <section className="balance-layout">
              <article className="balance-card">
                <div className="balance-top">
                  <div>
                    <span>AVAILABLE DEMO BALANCE</span>
                    <button
                      className="eye"
                      aria-label="Hide or show balance"
                      onClick={() => hide(!hidden)}
                    >
                      <Icon name={hidden ? "hidden" : "eye"} />
                    </button>
                  </div>
                  <select
                    aria-label="Balance wallet"
                    value={me?.vpa || ""}
                    onChange={(e) => setSelected(e.target.value)}
                  >
                    {accounts.map((a) => (
                      <option key={a.vpa} value={a.vpa}>
                        {a.holderName} · {a.vpa}
                      </option>
                    ))}
                  </select>
                </div>
                <strong>{hidden ? "••••" : money(me?.balance)}</strong>
                <div className="balance-foot">
                  <span>
                    <i />
                    Simulated wallet
                  </span>
                  <span>•••• {String(me?._id || "").slice(-4) || "0000"}</span>
                </div>
              </article>
              <article className="quick-card">
                <div className="quick-title">
                  <b>Quick actions</b>
                  <span>Manage your demo wallet</span>
                </div>
                <div className="quick-actions">
                  <button onClick={() => setTab("Send money")}>
                    <i className="qa blue">
                      <Icon name="Send money" />
                    </i>
                    <span>
                      Send
                      <br />
                      money
                    </span>
                  </button>
                  <button onClick={() => navigate("Wallet")}>
                    <i className="qa green">
                      <Icon name="plus" />
                    </i>
                    <span>
                      Add demo
                      <br />
                      money
                    </span>
                  </button>
                  <button onClick={() => setTab("Offline mesh")}>
                    <i className="qa purple">
                      <Icon name="Offline mesh" />
                    </i>
                    <span>
                      Offline
                      <br />
                      mode
                    </span>
                  </button>
                  <button onClick={() => setTab("Beneficiaries")}>
                    <i className="qa amber">
                      <Icon name="Beneficiaries" />
                    </i>
                    <span>Contacts</span>
                  </button>
                </div>
              </article>
            </section>
          )}
          {tab === "Overview" && (
            <section className="stat-grid">
              <article>
                <span>Settled transfers</span>
                <div>
                  <b>{totals.settled}</b>
                  <i className="stat-icon green">✓</i>
                </div>
                <small>Recent wallet activity</small>
              </article>
              <article>
                <span>Pending mesh packets</span>
                <div>
                  <b>{totals.pending}</b>
                  <i className="stat-icon purple">⌁</i>
                </div>
                <small>Awaiting bridge upload</small>
              </article>
              <article>
                <span>Demo volume</span>
                <div>
                  <b>{money(totals.volume)}</b>
                  <i className="stat-icon blue">₹</i>
                </div>
                <small>Successfully settled</small>
              </article>
            </section>
          )}
          {tab === "Overview" && <VolumeChart rows={myTransactions} />}
          {(tab === "Overview" || tab === "Send money" || tab === "Wallet") && (
            <section className="columns">
              <article className="panel transfer-panel">
                <div className="panel-head">
                  <div>
                    <h2>
                      {tab === "Send money" ? "Send money" : "Quick transfer"}
                    </h2>
                    <p>
                      {tab === "Send money"
                        ? "Select a saved beneficiary or enter a VPA."
                        : "Transfer between demo wallets."}
                    </p>
                  </div>
                  <span className="secure-tag">◈ Secure</span>
                </div>
                <label>
                  FROM WALLET
                  <select
                    value={me?.vpa || ""}
                    onChange={(e) => setSelected(e.target.value)}
                  >
                    {accounts.map((a) => (
                      <option key={a.vpa} value={a.vpa}>
                        {a.holderName} ({a.vpa}) · {money(a.balance)}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span className="step-label">1 · Recipient VPA</span>
                  <input
                    list="saved-recipients"
                    value={to}
                    onChange={(e) => setTo(e.target.value)}
                    placeholder="bob@demo"
                    autoCapitalize="none"
                  />
                </label>
                <BeneficiaryOptions owner={currentUser?.id} />
                <div className="amount-row">
                  <label>
                    <span className="step-label">2 · Amount</span>
                    <input
                      type="number"
                      min="1"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                    />
                  </label>
                  <label>
                    DEMO PIN
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength="8"
                      value={pin}
                      onChange={(e) => setPin(e.target.value)}
                    />
                  </label>
                </div>
                <ReviewPayment
                  to={to}
                  from={me?.vpa}
                  amount={amount}
                  online={isOnline}
                  busy={busy}
                  approve={sendOnline}
                />
                <p className="microcopy">
                  Demo PIN: 1234 · Transfers use simulated wallet funds.
                </p>
              </article>
              {tab === "Send money" ? (
                <aside className="panel transfer-summary">
                  <Icon name="Wallet" size={26} />
                  <h2>Transfer details</h2>
                  <dl>
                    <div>
                      <dt>From</dt>
                      <dd>{me?.vpa}</dd>
                    </div>
                    <div>
                      <dt>To</dt>
                      <dd>{to || "Choose a recipient"}</dd>
                    </div>
                    <div>
                      <dt>Amount</dt>
                      <dd>{money(amount)}</dd>
                    </div>
                    <div>
                      <dt>Available</dt>
                      <dd>{money(me?.balance)}</dd>
                    </div>
                  </dl>
                  <p>
                    {isOnline
                      ? "Your wallet balance updates after settlement."
                      : "This payment will wait for reconnection and PIN confirmation."}
                  </p>
                </aside>
              ) : (
                <article className="panel topup-panel">
                  <div className="panel-head">
                    <div>
                      <h2>Add demo money</h2>
                      <p>Top up your simulated balance</p>
                    </div>
                    <span className="secure-tag green-tag">＋ Wallet</span>
                  </div>
                  <div className="topup-art">
                    <div className="coin">₹</div>
                    <div>
                      <b>Practice without risk</b>
                      <span>Funds are for this demo only</span>
                    </div>
                  </div>
                  <label>
                    AMOUNT TO ADD
                    <input
                      id="topup"
                      type="number"
                      min="1"
                      value={addAmount}
                      onChange={(e) => setAddAmount(e.target.value)}
                    />
                  </label>
                  <div className="preset-row">
                    {[500, 1000, 5000].map((n) => (
                      <button
                        key={n}
                        className={
                          Number(addAmount) === n ? "preset chosen" : "preset"
                        }
                        onClick={() => setAddAmount(String(n))}
                      >
                        +{money(n)}
                      </button>
                    ))}
                  </div>
                  <button
                    className="secondary full"
                    disabled={busy}
                    onClick={addDemo}
                  >
                    Add demo funds <span>＋</span>
                  </button>
                </article>
              )}
            </section>
          )}
          {tab === "Wallet" && me && (
            <section className="panel">
              <h2>Wallet details</h2>
              <p>
                {currentUser?.fullName} · {me.status}
              </p>
              <CopyValue value={me.vpa} />
              <p>
                Recent settled activity · Sent{" "}
                {money(
                  myTransactions
                    .filter(
                      (t) => t.senderVpa === me.vpa && t.status === "SETTLED",
                    )
                    .reduce((sum, t) => sum + t.amount, 0),
                )}{" "}
                · Received{" "}
                {money(
                  myTransactions
                    .filter(
                      (t) =>
                        t.receiverVpa === me.vpa &&
                        t.status === "SETTLED" &&
                        t.channel !== "TOPUP",
                    )
                    .reduce((sum, t) => sum + t.amount, 0),
                )}
              </p>
            </section>
          )}

          {(tab === "Overview" || tab === "Wallet") && (
            <section className="panel table-panel">
              <div className="panel-head">
                <div>
                  <h2>Recent activity</h2>
                  <p>Your latest wallet and offline mesh transactions</p>
                </div>
                <button
                  className="link-button"
                  onClick={() => setTab("Transactions")}
                >
                  View all <span>→</span>
                </button>
              </div>
              <TransactionTable
                rows={
                  tab === "Transactions"
                    ? transactions
                    : myTransactions.slice(0, 5)
                }
                me={me}
              />
            </section>
          )}
          {tab === "Beneficiaries" && (
            <Contacts
              pay={(v) => {
                setTo(v);
                navigate("Send money");
              }}
            />
          )}
          {tab === "Transactions" && <History me={me} revision={revision} />}
          {tab === "Payment receipt" && receipt?.status === "SETTLED" && (
            <section className="panel receipt">
              <span className="receipt-seal">
                <Icon name="check" size={30} />
              </span>
              <small>
                {receipt.status} · {receipt.channel}
              </small>
              <h2>{money(receipt.amount)}</h2>
              <p>
                {receipt.senderVpa} → {receipt.receiverVpa}
              </p>
              <p>{new Date(receipt.settledAt).toLocaleString()}</p>
              <CopyValue value={receipt.transactionId} />
              <p>
                <button onClick={() => navigate("Transactions")}>
                  View transactions
                </button>
                <button onClick={() => navigate("Overview")}>
                  Back to overview
                </button>
              </p>
            </section>
          )}
          {tab === "Profile" && (
            <>
              <Profile user={currentUser} wallet={me} refresh={refresh} />
              <button onClick={logout}>Sign out</button>
            </>
          )}
          {tab === "Offline queue" && (
            <Queue
              rows={offlinePayments.filter(
                (p) => p.ownerUserId === currentUser?.id,
              )}
            />
          )}
          {tab === "Offline mesh" && currentUser && (
            <MeshDashboard
              revision={revision}
              key={currentUser.id}
              payments={offlinePayments.filter(
                (p) => p.ownerUserId === currentUser.id,
              )}
              online={isOnline}
              refresh={refresh}
            />
          )}
          {tab === "Admin" && currentUser?.role === "admin" && (
            <ActivityPanel key="admin" admin revision={revision} />
          )}
          {tab === "Notifications" && (
            <ActivityPanel key={currentUser?.id} revision={revision} />
          )}
          <footer>MeshPay · Educational wallet simulation</footer>
          <nav className="bottom" aria-label="Mobile navigation">
            {["Overview", "Send money", "Transactions"].map((d) => (
              <button
                key={d}
                aria-current={tab === d ? "page" : undefined}
                onClick={() => navigate(d)}
              >
                <Icon name={d} />
                {d}
              </button>
            ))}
            <button aria-expanded={more} onClick={() => openMore(!more)}>
              <Icon name="more" />
              More
            </button>
          </nav>
          {more && (
            <nav className="more" aria-label="More destinations">
              {destinations.map((d) => (
                <button
                  key={d}
                  aria-current={tab === d ? "page" : undefined}
                  onClick={() => navigate(d)}
                >
                  <Icon name={d} />
                  {d}
                </button>
              ))}
            </nav>
          )}
        </div>
      </main>
    </div>
  );
}

function TransactionTable({ rows, me }) {
  return (
    <div
      className="table-wrap"
      tabIndex={0}
      role="region"
      aria-label="Activity table"
    >
      <table>
        <thead>
          <tr>
            <th>TRANSACTION</th>
            <th>DATE</th>
            <th>AMOUNT</th>
            <th>STATUS</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => {
            const incoming = t.receiverVpa === me?.vpa;
            return (
              <tr key={t.id || t._id || t.clientTransactionId}>
                <td>
                  <span className={`tx-avatar ${incoming ? "incoming" : ""}`}>
                    {incoming ? "↙" : "↗"}
                  </span>
                  <span className="tx-title">
                    {incoming ? "Received from" : "Sent to"}
                    <small>{incoming ? t.senderVpa : t.receiverVpa}</small>
                  </span>
                </td>
                <td>
                  {new Date(
                    t.settledAt || t.createdAt || Date.now(),
                  ).toLocaleDateString("en-IN", {
                    day: "2-digit",
                    month: "short",
                    year: "numeric",
                  })}
                </td>
                <td className={incoming ? "positive" : "negative"}>
                  {incoming ? "+" : "−"}
                  {money(t.amount)}
                </td>
                <td>
                  <mark className={`status ${String(t.status).toLowerCase()}`}>
                    {t.status === "REJECTED" ? "FAILED" : t.status}
                  </mark>
                </td>
              </tr>
            );
          })}
          {!rows.length && (
            <tr>
              <td colSpan="4" className="empty">
                No activity yet. Make a demo transfer to see it here.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
createRoot(document.getElementById("root")).render(<App />);
registerServiceWorker();
