import React, { useEffect, useState } from "react";
import { Topology } from "./Topology.jsx";
import { apiClient as api, jsonRequest } from "./services/apiClient.js";
export function MeshDashboard({ payments, online, refresh, revision }) {
  const [graph, setGraph] = useState({
    nodes: [],
    packets: [],
    deliveries: [],
  });
  const [selected, select] = useState(""),
    [type, setType] = useState("RELAY"),
    [name, setName] = useState(""),
    [pin, setPin] = useState("");
  const [message, report] = useState(""),
    [busy, setBusy] = useState(false);
  const load = () => api("/simulation/topology").then(setGraph);
  useEffect(() => {
    if (online) load().catch((e) => report(e.message));
  }, [online, revision]);
  async function post(path, body) {
    setBusy(true);
    try {
      const limit = Math.min(
        8,
        Math.max(1, Number(import.meta.env.VITE_BRIDGE_MAX_ATTEMPTS) || 4),
      );
      for (let attempt = 1; ; attempt++) {
        try {
          await api("/simulation/" + path, {
            ...jsonRequest(body),
            signal: AbortSignal.timeout(10000),
          });
          break;
        } catch (error) {
          const temporary =
            error.isNetworkError ||
            [408, 429, 502, 503, 504].includes(error.status);
          const expires = graph.packets.find(
            (p) => p.packetId === body.packetId,
          )?.expiresAt;
          const delay = 1000 * 2 ** (attempt - 1);
          if (
            path !== "bridge/upload" ||
            !temporary ||
            attempt >= limit ||
            Date.parse(expires) <= Date.now() + delay
          )
            throw error;
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
      await load();
      await refresh();
      report("Simulation updated.");
    } catch (e) {
      report(e.message);
    } finally {
      setBusy(false);
      setPin("");
    }
  }
  const node = graph.nodes.find((n) => n.nodeId === selected);
  const label = (id) => graph.nodes.find((n) => n.nodeId === id)?.name || id;
  return (
    <section className="panel">
      <h2>Mesh Network Simulation</h2>
      <Topology
        deliveries={graph.deliveries}
        nodes={graph.nodes}
        selected={selected}
        select={select}
      />
      <p>
        Browser {online ? "online" : "offline"}. Each node below is simulated. A
        disconnected browser keeps payments on this device until it reconnects.
      </p>
      <fieldset disabled={!online || busy}>
        <label>
          Node name
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <select
          aria-label="Simulated node type"
          value={type}
          onChange={(e) => setType(e.target.value)}
        >
          {["SENDER", "RELAY", "BRIDGE"].map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
        <button onClick={() => post("nodes", { name, type })}>
          Create node
        </button>
        {graph.nodes.map((n) => (
          <div key={n.nodeId}>
            <button onClick={() => select(n.nodeId)}>
              {n.name} · {n.type} · {n.active ? "active" : "inactive"}
            </button>{" "}
            → {n.neighbors.map(label).join(", ") || "No connections"}
            {node && node !== n && (
              <button
                onClick={() =>
                  post(
                    "nodes/" +
                      selected +
                      "/" +
                      (node.neighbors.includes(n.nodeId)
                        ? "disconnect"
                        : "connect"),
                    { target: n.nodeId },
                  )
                }
              >
                Toggle connection from {node.name}
              </button>
            )}
          </div>
        ))}
        {node && (
          <>
            <h3>{node.name}</h3>
            <button
              onClick={() =>
                post("nodes/" + selected + "/status", { active: !node.active })
              }
            >
              Toggle active
            </button>
            <button
              onClick={() =>
                post("nodes/" + selected + "/status", {
                  internet: !node.internet,
                })
              }
            >
              Simulated internet {node.internet ? "on" : "off"}
            </button>
          </>
        )}
        {node?.type === "SENDER" &&
          payments
            .filter(
              (p) => !p.transactionId && Date.parse(p.expiresAt) > Date.now(),
            )
            .map((p) => (
              <button
                key={p.localId}
                onClick={() =>
                  post("packets", {
                    origin: selected,
                    packetId: p.localId,
                    clientTransactionId: p.clientTransactionId,
                    amount: p.amount,
                    receiverVpa: p.receiverVpa,
                    expiresAt: p.expiresAt,
                    envelope: p.envelope,
                  })
                }
              >
                Route ₹{p.amount} to {p.receiverVpa}
              </button>
            ))}
        {graph.packets.map((p) => (
          <article className="packet-card" key={p.packetId}>
            <h3>{p.packetId}</h3>
            <p>
              <strong>{p.status}</strong> {p.transactionId}
            </p>
            <p>
              Created {new Date(p.createdAt).toLocaleString()} · Expires{" "}
              {new Date(p.expiresAt).toLocaleString()}
            </p>
            <ol
              className="packet-timeline"
              aria-label="Recorded packet deliveries"
            >
              {graph.deliveries
                .filter((d) => d.packetId === p.packetId)
                .sort(
                  (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
                )
                .map((d) => (
                  <li key={d.nodeId}>
                    {d.path.map(label).join(" → ")} · {d.path.length - 1} hops ·
                    Received {new Date(d.createdAt).toLocaleString()}
                  </li>
                ))}
            </ol>
            <button
              onClick={() => post("packets/" + p.packetId + "/forward", {})}
            >
              Forward one round
            </button>
            {node?.type === "BRIDGE" && (
              <button
                onClick={() =>
                  post("bridge/upload", {
                    bridge: selected,
                    packetId: p.packetId,
                  })
                }
              >
                Upload from {node.name}
              </button>
            )}
            {p.status === "PENDING_AUTHORIZATION" && (
              <>
                <input
                  aria-label="Confirm wallet PIN"
                  type="password"
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                />
                <button
                  onClick={() =>
                    post("packets/" + p.packetId + "/confirm", { pin })
                  }
                >
                  Authorize settlement
                </button>
              </>
            )}
          </article>
        ))}
      </fieldset>
      <p role="status">{message}</p>
    </section>
  );
}
