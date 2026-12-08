import { Icon, Loading, EmptyState } from "./Visuals.jsx";
import React, { useEffect, useState, useRef } from "react";
import { apiClient as api, jsonRequest } from "./services/apiClient.js";
const label = (key) =>
  key.replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll("_", " ");
function notificationTime(value) {
  const minutes = Math.max(
    0,
    Math.floor((Date.now() - new Date(value).getTime()) / 60000),
  );
  if (minutes < 1) return "Just now";
  if (minutes < 60) return minutes + " min ago";
  if (minutes < 1440) return Math.floor(minutes / 60) + " h ago";
  return new Date(value).toLocaleDateString();
}
function Metrics({ data }) {
  if (!Array.isArray(data))
    return (
      <dl className="metric-cards">
        {Object.entries(data).map(([key, value]) => (
          <div key={key}>
            <dt>{label(key)}</dt>
            <dd>
              {key === "settledVolume" ? "₹" : ""}
              {Number(value).toLocaleString("en-IN")}
            </dd>
          </div>
        ))}
      </dl>
    );
  if (!data.length) return <p>No activity in this period.</p>;
  return (
    <div
      className="table-wrap"
      tabIndex={0}
      role="region"
      aria-label="Activity table"
    >
      <h3>Activity by reporting group</h3>
      {data.map((row) => (
        <div className="activity-bar" key={JSON.stringify(row._id)}>
          <span>
            {[row._id.day, row._id.status, row._id.channel]
              .filter(Boolean)
              .join(" · ")}
          </span>
          <meter
            aria-label="Record count"
            max={Math.max(1, ...data.map((r) => r.count))}
            value={row.count}
          />
          <b>{row.count}</b>
        </div>
      ))}
      <table>
        <thead>
          <tr>
            {["Day", "Status", "Channel", "Count", "Settled volume"].map(
              (x) => (
                <th key={x}>{x}</th>
              ),
            )}
          </tr>
        </thead>
        <tbody>
          {data.map((row) => (
            <tr key={JSON.stringify(row._id)}>
              <td>{row._id.day}</td>
              <td>{row._id.status || "—"}</td>
              <td>{row._id.channel || "—"}</td>
              <td>{row.count}</td>
              <td>₹{row.volume}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function ActivityPanel({ admin = false, revision }) {
  const [section, setSection] = useState(admin ? "dashboard" : "notifications"),
    [page, setPage] = useState(1),
    [data, setData] = useState(null),
    [error, setError] = useState(""),
    [version, reload] = useState(0),
    [reason, setReason] = useState("");
  const [filter, setFilter] = useState(""),
    [field, setField] = useState("transactionId");
  const [notificationType, setNotificationType] = useState("");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const confirm = useRef(null),
    [target, setTarget] = useState(null);
  const base = admin ? "/admin/" + section : "/notifications";
  const search =
    (!admin && notificationType
      ? "&type=" + encodeURIComponent(notificationType)
      : "") +
    (filter
      ? "&" + encodeURIComponent(field) + "=" + encodeURIComponent(filter)
      : "") +
    (!admin && unreadOnly ? "&unread=true" : "");
  useEffect(() => {
    let live = true;
    setError("");
    api(base + "?page=" + page + search)
      .then((x) => live && setData(x))
      .catch((e) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [base, page, revision, version, search]);
  async function change(path, body) {
    try {
      await api(path, { ...jsonRequest(body), method: "PATCH" });
      reload((x) => x + 1);
    } catch (e) {
      setError(e.message);
    }
  }
  return (
    <section className="panel">
      <dialog
        ref={confirm}
        className="payment-review"
        aria-label="Confirm account access change"
      >
        <form method="dialog">
          <Icon name="Admin" />
          <h2>Change account access?</h2>
          <p>{target?.label}</p>
          <p>Reason: {reason}</p>
          <footer>
            <button autoFocus>Cancel</button>
            <button
              className="primary"
              onClick={() => change(target.path, target.body)}
            >
              Apply change
            </button>
          </footer>
        </form>
      </dialog>
      <h2>{admin ? "Admin monitoring" : "Notifications"}</h2>
      {!admin && (
        <label>
          Notification type
          <select
            value={notificationType}
            onChange={(e) => {
              setNotificationType(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All types</option>
            {[
              "PAYMENT_SENT",
              "PAYMENT_RECEIVED",
              "PAYMENT_FAILED",
              "ACCOUNT_STATUS_CHANGED",
              "SYSTEM_NOTIFICATION",
            ].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </label>
      )}
      {!admin && (
        <label>
          <input
            type="checkbox"
            checked={unreadOnly}
            onChange={(e) => {
              setUnreadOnly(e.target.checked);
              setPage(1);
            }}
          />
          Unread only
        </label>
      )}
      {admin ? (
        <>
          <select
            aria-label="Monitoring section"
            value={section}
            onChange={(e) => {
              setSection(e.target.value);
              setPage(1);
              setData(null);
              setReason("");
              setFilter("");
            }}
          >
            {[
              "dashboard",
              "users",
              "wallets",
              "transactions",
              "mesh/nodes",
              "mesh/packets",
              "mesh/deliveries",
              "analytics/transactions",
              "analytics/users",
              "analytics/mesh",
              "audit-logs",
            ].map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
          {["users", "wallets"].includes(section) && (
            <input
              placeholder="Reason for status change"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          )}
        </>
      ) : (
        <button onClick={() => change(base + "/read-all", {})}>
          Mark all read
        </button>
      )}
      {admin && ["users", "wallets", "transactions"].includes(section) && (
        <label>
          Filter by{" "}
          <select
            value={field}
            onChange={(e) => {
              setField(e.target.value);
              setFilter("");
            }}
          >
            {[
              "transactionId",
              "clientTransactionId",
              "email",
              "isActive",
              "senderVpa",
              "receiverVpa",
              "status",
              "channel",
              "from",
              "to",
            ].map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
          <input
            value={filter}
            placeholder="Exact value"
            onChange={(e) => {
              setFilter(e.target.value);
              setPage(1);
            }}
          />
        </label>
      )}
      {error && <p role="alert">{error}</p>}
      {!data ? (
        <Loading />
      ) : data.items ? (
        <>
          {!data.items.length && (
            <EmptyState icon={admin ? "Admin" : "Notifications"}>
              No records yet.
            </EmptyState>
          )}
          {data.items.map((n) => (
            <article
              className={
                admin
                  ? "admin-record"
                  : "notification-card " + (n.readAt ? "" : "unread")
              }
              key={n._id}
            >
              {admin ? (
                <>
                  <dl>
                    {Object.entries(n)
                      .filter(([k]) => !["_id", "__v"].includes(k))
                      .map(([k, v]) => (
                        <div key={k}>
                          <dt>{k}</dt>
                          <dd>
                            {typeof v === "object"
                              ? JSON.stringify(v)
                              : String(v)}
                          </dd>
                        </div>
                      ))}
                  </dl>
                  {["users", "wallets"].includes(section) && (
                    <button
                      disabled={!reason.trim()}
                      onClick={() => {
                        const body =
                          section === "users"
                            ? { isActive: !n.isActive, reason }
                            : {
                                status:
                                  n.status === "ACTIVE" ? "BLOCKED" : "ACTIVE",
                                reason,
                              };
                        setTarget({
                          path: base + "/" + n._id + "/status",
                          body,
                          label:
                            (n.email || n.vpa || n._id) +
                            " · " +
                            (body.status ||
                              (body.isActive ? "Reactivate" : "Block")),
                        });
                        confirm.current.showModal();
                      }}
                    >
                      Change status
                    </button>
                  )}
                </>
              ) : (
                <>
                  <Icon
                    name={
                      n.type === "PAYMENT_RECEIVED"
                        ? "incoming"
                        : n.type === "PAYMENT_SENT"
                          ? "outgoing"
                          : "Notifications"
                    }
                  />
                  <strong>{n.message}</strong>{" "}
                  <time
                    dateTime={n.createdAt}
                    title={new Date(n.createdAt).toLocaleString()}
                  >
                    {notificationTime(n.createdAt)}
                  </time>{" "}
                  {!n.readAt && (
                    <button
                      onClick={() => change(base + "/" + n._id + "/read", {})}
                    >
                      Mark read
                    </button>
                  )}
                </>
              )}
            </article>
          ))}
          <button disabled={page <= 1} onClick={() => setPage(page - 1)}>
            Previous
          </button>{" "}
          {page}{" "}
          <button
            disabled={page * 25 >= data.total}
            onClick={() => setPage(page + 1)}
          >
            Next
          </button>
        </>
      ) : (
        <Metrics data={data} />
      )}
    </section>
  );
}
