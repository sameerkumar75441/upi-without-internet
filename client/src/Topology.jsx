import React, { useEffect, useRef, useState } from "react";
import { Icon } from "./Visuals.jsx";

const colors = {
  SENDER: "#dafa87",
  RELAY: "#bad9ff",
  BRIDGE: "#ffdaab",
  BACKEND: "#cde9da",
};

export function Topology({ nodes, select, selected, deliveries }) {
  const [zoom, setZoom] = useState(1);
  const [pulse, setPulse] = useState([]);
  const area = useRef(null);
  const previous = useRef(null);

  useEffect(() => {
    const ids = new Set(deliveries.map((delivery) => delivery._id));
    const fresh = previous.current
      ? deliveries.filter(
          (delivery) =>
            !previous.current.has(delivery._id) && delivery.path.length > 1,
        )
      : [];

    previous.current = ids;

    if (!fresh.length) return;

    setPulse(fresh.map((delivery) => delivery.path.slice(-2).join(":")));

    const timer = setTimeout(() => setPulse([]), 1200);

    return () => {
      clearTimeout(timer);
      setPulse([]);
    };
  }, [deliveries]);

  const backend = {
    nodeId: "backend",
    name: "Backend",
    type: "BACKEND",
    active: true,
  };

  const items = nodes.length ? [...nodes, backend] : [];
  const width = Math.max(440, items.length * 125);
  const height = 190;

  const positions = new Map(
    items.map((node, index) => [
      node.nodeId,
      [65 + 125 * index, index % 2 ? 111 : 52],
    ]),
  );

  const edges = nodes.flatMap((node) => {
    const neighbors = [
      ...node.neighbors,
      ...(node.type === "BRIDGE" && node.internet ? ["backend"] : []),
    ];

    return neighbors
      .filter((id) => positions.has(id))
      .map((id) => [node.nodeId, id]);
  });

  return (
    <section className="network-map" aria-label="Simulated network topology">
      <header>
        <strong>Network topology</strong>

        <div>
          {[
            ["Zoom in", 0.25],
            ["Zoom out", -0.25],
            ["Fit graph", 0],
          ].map(([title, delta]) => (
            <button
              key={title}
              onClick={() => {
                setZoom(delta ? Math.max(0.5, Math.min(3, zoom + delta)) : 1);

                if (!delta) area.current.scrollLeft = 0;
              }}
            >
              {title}
            </button>
          ))}
        </div>
      </header>

      <div
        className="mesh-canvas"
        ref={area}
        tabIndex={0}
        role="region"
        aria-label="Scrollable network graph"
      >
        {!items.length ? (
          <p>Create a simulated node to start a network.</p>
        ) : (
          <svg
            viewBox={`0 0 ${width} ${height}`}
            style={{ width: `${zoom * 100}%` }}
          >
            <defs>
              <marker
                id="forward-tip"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto"
              >
                <path d="M0 0L10 5L0 10z" fill="var(--muted)" />
              </marker>
            </defs>

            {edges.map(([from, to]) => {
              const [x, y] = positions.get(from);
              const [endX, endY] = positions.get(to);
              const dx = endX - x;
              const dy = endY - y;
              const length = Math.hypot(dx, dy) || 1;
              const edgeId = `${from}:${to}`;

              return (
                <line
                  key={edgeId}
                  className={pulse.includes(edgeId) ? "forwarding" : ""}
                  x1={x + (dx * 25) / length}
                  y1={y + (dy * 25) / length}
                  x2={endX - (dx * 27) / length}
                  y2={endY - (dy * 27) / length}
                  stroke="var(--muted)"
                  strokeDasharray={to === "backend" ? "3 4" : undefined}
                  markerEnd="url(#forward-tip)"
                />
              );
            })}

            {items.map((node) => {
              const isBackend = node === backend;
              const [x, y] = positions.get(node.nodeId);

              return (
                <g
                  key={node.nodeId}
                  role={isBackend ? "img" : "button"}
                  tabIndex={isBackend ? undefined : 0}
                  aria-label={
                    isBackend ? "Settlement endpoint" : `Select ${node.name}`
                  }
                  onKeyDown={(event) => {
                    if (!isBackend && ["Enter", " "].includes(event.key)) {
                      event.preventDefault();
                      select(node.nodeId);
                    }
                  }}
                  onClick={() => {
                    if (!isBackend) select(node.nodeId);
                  }}
                  transform={`translate(${x} ${y})`}
                >
                  <rect
                    x="-23"
                    y="-23"
                    width="46"
                    height="46"
                    rx="13"
                    fill={colors[node.type]}
                    stroke={selected === node.nodeId ? "var(--ink)" : "none"}
                    strokeWidth="3"
                  />

                  <Icon
                    name={node.type}
                    x="-10"
                    y="-10"
                    size={20}
                    color="#173c30"
                  />

                  {!isBackend && (
                    <circle
                      cx="19"
                      cy="-18"
                      r="5"
                      fill={node.active ? "#18734b" : "#737373"}
                      stroke="white"
                    />
                  )}

                  <text
                    textAnchor="middle"
                    y="41"
                    fill="var(--ink)"
                    fontSize="12"
                  >
                    {node.name.slice(0, 16)}
                  </text>
                </g>
              );
            })}
          </svg>
        )}
      </div>

      <div className="map-legend">
        <button
          aria-label="Pan left"
          onClick={() => area.current.scrollBy({ left: -120 })}
        >
          ←
        </button>

        <button
          aria-label="Pan right"
          onClick={() => area.current.scrollBy({ left: 120 })}
        >
          →
        </button>

        {Object.entries(colors).map(([type, color]) => (
          <span key={type}>
            <i style={{ background: color }} />
            {type.toLowerCase()}
          </span>
        ))}
      </div>
    </section>
  );
}
