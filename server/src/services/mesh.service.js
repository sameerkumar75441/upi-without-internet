import crypto from "node:crypto";

const devices = new Map();

export function resetMesh() {
  devices.clear();
  ["phone-alice", "phone-stranger1", "phone-stranger2", "phone-stranger3"].forEach(deviceId => devices.set(deviceId, { deviceId, hasInternet: false, packets: new Map() }));
  devices.set("phone-bridge", { deviceId: "phone-bridge", hasInternet: true, packets: new Map() });
}

resetMesh();

export function createPacket(senderVpa, receiverVpa, amount, pin, ttl, encrypt) {
  return {
    packetId: crypto.randomUUID(),
    ttl,
    createdAt: Date.now(),
    ciphertext: encrypt({ senderVpa, receiverVpa, amount: Number(amount), pinHash: crypto.createHash("sha256").update(String(pin)).digest("hex"), nonce: crypto.randomUUID(), signedAt: Date.now() }),
  };
}

export function inject(deviceId, packet) {
  const device = devices.get(deviceId);
  if (!device) throw new Error(`Unknown device: ${deviceId}`);
  device.packets.set(packet.packetId, packet);
}

export function state(cacheSize) {
  const bridge = devices.get("phone-bridge");
  return {
    pendingPackets: bridge?.packets.size || 0,
    devices: [...devices.values()].map(device => ({ deviceId: device.deviceId, hasInternet: device.hasInternet, packetCount: device.packets.size, packetIds: [...device.packets.keys()].map(id => id.slice(0, 8)) })),
    idempotencyCacheSize: cacheSize,
  };
}

export function gossipOnce() {
  const snapshot = [...devices.values()].map(device => [device, [...device.packets.values()]]);
  let transfers = 0;
  for (const [source, packets] of snapshot) for (const packet of packets) if (packet.ttl > 0) for (const destination of devices.values()) if (destination !== source && !destination.packets.has(packet.packetId)) {
    destination.packets.set(packet.packetId, { ...packet, ttl: packet.ttl - 1 });
    transfers++;
  }
  return { transfers, deviceCounts: Object.fromEntries([...devices.values()].map(device => [device.deviceId, device.packets.size])) };
}

export function bridgeUploads() {
  return [...devices.values()].filter(device => device.hasInternet).flatMap(device => [...device.packets.values()].map(packet => ({ bridgeNodeId: device.deviceId, packet })));
}
