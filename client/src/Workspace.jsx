import { Icon, EmptyState, Loading } from "./Visuals.jsx";
import React, { useEffect, useRef, useState } from "react";
import { apiClient as api, jsonRequest } from "./services/apiClient.js";
import { money } from "./utils/formatters.js";
const date = (x) => (x ? new Date(x).toLocaleString("en-IN") : "—");
export function Theme() {
  const [mode, set] = useState(
    () => localStorage.getItem("mesh-theme") || "system",
  );
  useEffect(() => {
    const q = matchMedia("(prefers-color-scheme: dark)");
    const apply = () =>
      (document.documentElement.dataset.theme =
        mode === "system" ? (q.matches ? "dark" : "light") : mode);
    apply();
    q.addEventListener("change", apply);
    localStorage.setItem("mesh-theme", mode);
    return () => q.removeEventListener("change", apply);
  }, [mode]);
  return (
    <label className="theme-switch">
      <Icon name={mode} />
      <select
        aria-label="Appearance"
        value={mode}
        onChange={(e) => set(e.target.value)}
      >
        {["system", "light", "dark"].map((k) => (
          <option key={k}>{k}</option>
        ))}
      </select>
    </label>
  );
}
export function Brand() {
  return (
    <b className="wordmark">
      <span aria-hidden="true">≋</span> MeshPay
    </b>
  );
}
export function Entry({ view, setView, form, setForm, busy, submit, error }) {
  const [visible, show] = useState(false),
    signup = view === "signup";
  const field = (key, value) => setForm({ ...form, [key]: value });
  return (
    <main className="entry">
      <header>
        <Brand />
        <Theme />
      </header>
      <div className="entry-grid">
        <section className="pitch">
          <small>OFFLINE PAYMENT LAB</small>
          <h1>Payments beyond the signal.</h1>
          <p>
            Create an encrypted payment offline. Follow its journey through
            simulated relays, then confirm settlement when you reconnect.
          </p>
          <div
            className="signal"
            aria-label="Simulation flow: wallet to relay to bridge"
          >
            {["Wallet", "Relay", "Bridge"].map((x, i) => (
              <div key={x}>
                <i>{["↗", "⇄", "◎"][i]}</i>
                {x}
              </div>
            ))}
          </div>
          <button
            onClick={() => {
              setView("signup");
              document.querySelector("#identity")?.focus();
            }}
          >
            Get started ↗
          </button>
        </section>
        <form
          className="panel login"
          onSubmit={(e) => {
            e.preventDefault();
            submit(
              signup ? "/auth/register" : "/auth/login",
              signup
                ? {
                    fullName: form.holderName,
                    email: form.email,
                    password: form.password,
                    pin: form.pin,
                  }
                : { email: form.email, password: form.password },
            );
          }}
        >
          <h2>{signup ? "Create your wallet" : "Welcome back"}</h2>
          <p>
            {signup
              ? "Create a simulation account."
              : "Sign in to your demo wallet."}
          </p>
          {signup && (
            <label>
              Full name
              <input
                required
                minLength={2}
                value={form.holderName}
                onChange={(e) => field("holderName", e.target.value)}
              />
            </label>
          )}
          <label>
            Email address
            <input
              id="identity"
              type="email"
              required
              autoComplete="email"
              placeholder="you@example.com"
              value={form.email}
              onChange={(e) => field("email", e.target.value)}
            />
          </label>
          <label>
            Password
            <input
              type={visible ? "text" : "password"}
              required
              minLength={8}
              autoComplete={signup ? "new-password" : "current-password"}
              placeholder="At least 8 characters"
              value={form.password}
              onChange={(e) => field("password", e.target.value)}
            />
          </label>
          <button type="button" onClick={() => show(!visible)}>
            {visible ? "Hide" : "Show"} password
          </button>
          {signup && (
            <label>
              Wallet PIN
              <input
                required
                type="password"
                pattern="[0-9]{4,8}"
                inputMode="numeric"
                value={form.pin}
                onChange={(e) => field("pin", e.target.value)}
              />
            </label>
          )}
          {error && <p role="alert">{error}</p>}
          <button className="primary" disabled={busy}>
            {busy ? "Please wait…" : signup ? "Create account" : "Sign in"}
          </button>
          <button
            type="button"
            onClick={() => setView(signup ? "login" : "signup")}
          >
            {signup ? "Already registered? Sign in" : "Create an account"}
          </button>
        </form>
      </div>
      <footer>
        Educational payment and mesh-network simulation. All balances are
        simulated.
      </footer>
    </main>
  );
}
export function Queue({ rows }) {
  return (
    <section className="panel">
      <h2>Offline queue</h2>
      <p>Funds move only after the server confirms settlement.</p>
      {!rows.length && (
        <EmptyState icon="Offline queue">
          No payments stored on this device.
        </EmptyState>
      )}
      {rows.map((p) => (
        <details className="queue-item" key={p.localId}>
          <summary>
            {money(p.amount)} → {p.receiverVpa} ·{" "}
            {p.status.replaceAll("_", " ")}
          </summary>
          <dl>
            {Object.entries({
              Created: date(p.createdAt),
              Expires: date(p.expiresAt),
              "Last attempt": date(p.lastAttemptAt),
              Retries: p.retryCount,
              Reference: p.transactionId || p.clientTransactionId,
              Error: p.lastError || "—",
            }).map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </details>
      ))}
    </section>
  );
}
export function VolumeChart({ rows }) {
  const channels = ["ONLINE", "OFFLINE", "OFFLINE_MESH"];
  const volume = channels.map((channel) =>
    rows
      .filter((t) => t.status === "SETTLED" && t.channel === channel)
      .reduce((sum, t) => sum + Number(t.amount), 0),
  );
  const peak = Math.max(1, ...volume);
  return (
    <section className="panel volume">
      <h2>Transfer volume by channel</h2>
      <p>Settled transfers in your recent activity</p>
      {channels.map((channel, i) => (
        <div key={channel}>
          <span>{["Online", "Offline queue", "Offline mesh"][i]}</span>
          <meter
            aria-label={channel + " settled volume"}
            min="0"
            max={peak}
            value={volume[i]}
          />
          <strong>{money(volume[i])}</strong>
        </div>
      ))}
    </section>
  );
}
export function CopyValue({ value }) {
  const [message, set] = useState("");
  return (
    <span>
      <code>{value}</code>{" "}
      <button
        type="button"
        aria-label={"Copy " + value}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            set("Copied");
          } catch {
            set("Select the reference to copy it.");
          }
        }}
      >
        Copy
      </button>{" "}
      <small role="status">{message}</small>
    </span>
  );
}
export function History({ me, revision }) {
  const [page, setPage] = useState(1),
    [q, search] = useState(""),
    [status, filter] = useState(""),
    [data, set] = useState(null),
    [error, err] = useState("");
  const [direction, setDirection] = useState(""),
    [channel, setChannel] = useState(""),
    [from, setFrom] = useState(""),
    [until, setUntil] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => {
      setTerm(q.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [q]);
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({
      page,
      q: term,
      status,
      direction,
      channel,
      from,
      until,
    });
    set(null);
    err("");
    api("/transactions?" + params, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) set(result);
      })
      .catch((error) => {
        if (!controller.signal.aborted) err(error.message);
      });
    return () => controller.abort();
  }, [page, term, status, direction, channel, from, until, revision]);
  const rows = data?.items || [];
  return (
    <section className="panel history">
      <h2>Transaction history</h2>
      <label>
        Search all transactions
        <input
          type="search"
          value={q}
          maxLength={128}
          onChange={(e) => search(e.target.value)}
          placeholder="Reference, VPA or channel"
        />
      </label>
      <details>
        <summary>Filter transactions</summary>
        <label>
          Direction
          <select
            value={direction}
            onChange={(e) => {
              setDirection(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All</option>
            <option>Sent</option>
            <option>Received</option>
          </select>
        </label>
        <label>
          Channel
          <select
            value={channel}
            onChange={(e) => {
              setChannel(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All</option>
            {["ONLINE", "OFFLINE", "OFFLINE_MESH", "TOPUP"].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </label>
        <label>
          From
          <input
            type="date"
            value={from}
            onChange={(e) => {
              setFrom(e.target.value);
              setPage(1);
            }}
          />
        </label>
        <label>
          Through
          <input
            type="date"
            min={from}
            value={until}
            onChange={(e) => {
              setUntil(e.target.value);
              setPage(1);
            }}
          />
        </label>
      </details>
      <select
        aria-label="Transaction status"
        value={status}
        onChange={(e) => {
          filter(e.target.value);
          setPage(1);
        }}
      >
        <option value="">All statuses</option>
        {[
          "SETTLED",
          "FAILED",
          "REJECTED",
          "PENDING_SETTLEMENT",
          "DUPLICATE",
        ].map((k) => (
          <option key={k}>{k}</option>
        ))}
      </select>
      {error && <p role="alert">{error}</p>}
      {!rows.length &&
        (data ? <EmptyState>No matching activity.</EmptyState> : <Loading />)}
      {rows.map((t) => (
        <details key={t.id} className="ledger-row">
          <summary>
            <span className="ledger-icon">
              <Icon
                name={t.receiverVpa === me?.vpa ? "incoming" : "outgoing"}
              />
            </span>
            <span>
              <b>{t.receiverVpa === me?.vpa ? t.senderVpa : t.receiverVpa}</b>
              <small>{date(t.createdAt)}</small>
            </span>
            <span className="channel">{t.channel}</span>
            <strong>{money(t.amount)}</strong>
            <mark className="ledger-status">{t.status}</mark>
          </summary>
          <p>
            {t.channel} · Created {date(t.createdAt)} · Settled{" "}
            {date(t.settledAt)}
          </p>
          <p>
            {t.senderVpa} → {t.receiverVpa}
          </p>
          <CopyValue value={t.transactionId} />
          <p>{t.failureReason}</p>
        </details>
      ))}
      <button disabled={page === 1} onClick={() => setPage(page - 1)}>
        Previous
      </button>{" "}
      {page}{" "}
      <button
        disabled={page >= (data?.pagination.pages || 1)}
        onClick={() => setPage(page + 1)}
      >
        Next
      </button>
    </section>
  );
}
export function Contacts({ pay }) {
  const [rows, set] = useState([]),
    [vpa, input] = useState(""),
    [name, rename] = useState(""),
    [q, search] = useState(""),
    [err, error] = useState(""),
    [rev, bump] = useState(0);
  useEffect(() => {
    let live = true;
    api("/beneficiaries")
      .then((r) => live && set(r.items))
      .catch((e) => live && error(e.message));
    return () => {
      live = false;
    };
  }, [rev]);
  async function act(path, method, body) {
    try {
      await api("/beneficiaries" + path, { ...jsonRequest(body), method });
      input("");
      rename("");
      error("");
      bump((x) => x + 1);
    } catch (e) {
      error(e.message);
    }
  }
  return (
    <section className="panel">
      <h2>Beneficiaries</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          act("", "POST", { beneficiaryVpa: vpa, displayName: name });
        }}
      >
        <label>
          Wallet VPA
          <input required value={vpa} onChange={(e) => input(e.target.value)} />
        </label>
        <label>
          Display name
          <input value={name} onChange={(e) => rename(e.target.value)} />
        </label>
        <button>Add beneficiary</button>
      </form>
      <label>
        Search contacts
        <input
          type="search"
          value={q}
          onChange={(e) => search(e.target.value)}
        />
      </label>
      {err && <p role="alert">{err}</p>}
      {rows.length === 0 && (
        <EmptyState icon="Beneficiaries">No saved beneficiaries.</EmptyState>
      )}
      {rows
        .filter((r) =>
          (r.displayName + r.beneficiaryVpa)
            .toLowerCase()
            .includes(q.toLowerCase()),
        )
        .map((r) => (
          <article className="contact-card" key={r._id}>
            <span className="contact-avatar">
              {(r.displayName || r.beneficiaryVpa).slice(0, 2).toUpperCase()}
            </span>
            <h3>{r.displayName}</h3>
            <p>{r.beneficiaryVpa}</p>
            <button onClick={() => pay(r.beneficiaryVpa)}>Send money</button>
            <button
              onClick={() => {
                const n = prompt("Display name", r.displayName);
                if (n?.trim()) act("/" + r._id, "PATCH", { displayName: n });
              }}
            >
              Edit
            </button>
            <button
              onClick={() => {
                if (confirm("Remove " + r.displayName + " from beneficiaries?"))
                  act("/" + r._id, "DELETE");
              }}
            >
              Remove
            </button>
          </article>
        ))}
    </section>
  );
}
export function Profile({ user, wallet, refresh }) {
  const [message, set] = useState("");
  return (
    <section className="panel settings">
      <Icon name="Profile" size={32} />
      <h2>{user?.fullName}</h2>
      <p>
        {user?.email} · {wallet?.vpa}
      </p>
      {[
        ["profile", "Display name", ["fullName"]],
        [
          "change-password",
          "Change password",
          ["currentPassword", "newPassword"],
        ],
        ["change-pin", "Change wallet PIN", ["currentPin", "newPin"]],
      ].map(([path, title, fields]) => (
        <form
          key={path}
          onSubmit={async (e) => {
            e.preventDefault();
            const form = e.currentTarget;
            try {
              await api("/auth/" + path, {
                ...jsonRequest(Object.fromEntries(new FormData(form))),
                method: "PATCH",
              });
              form.reset();
              if (path === "profile") await refresh();
              set("Saved.");
            } catch (err) {
              set(err.message);
            }
          }}
        >
          <h3>{title}</h3>
          {fields.map((k) => (
            <label key={k}>
              {k.replace(/([A-Z])/g, " $1")}
              <input
                name={k}
                required
                type={k === "fullName" ? "text" : "password"}
              />
            </label>
          ))}
          <button>Save {title.toLowerCase()}</button>
        </form>
      ))}
      <p role="status">{message}</p>
    </section>
  );
}
