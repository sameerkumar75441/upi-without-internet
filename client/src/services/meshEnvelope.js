const cacheKey = "meshpay.mesh.publicKey";
const encode = (bytes) => btoa(String.fromCharCode(...bytes));
export async function cacheMeshKey(api) {
  const key = await api("/simulation/public-key");
  localStorage.setItem(cacheKey, JSON.stringify(key));
}
export async function sealMeshIntent(intent) {
  const cached = localStorage.getItem(cacheKey);
  if (!cached) return null;
  const { keyId, publicKey } = JSON.parse(cached);
  const der = atob(publicKey).replace(/-----[^-]+-----|\s/g, "");
  const rsa = await crypto.subtle.importKey(
    "spki",
    Uint8Array.from(atob(der), (c) => c.charCodeAt(0)),
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["encrypt"],
  );
  const aes = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt"],
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrapped = await crypto.subtle.encrypt(
    { name: "RSA-OAEP" },
    rsa,
    await crypto.subtle.exportKey("raw", aes),
  );
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    aes,
    new TextEncoder().encode(JSON.stringify(intent)),
  );
  return {
    keyId,
    ciphertext: encode([
      ...new Uint8Array(wrapped),
      ...iv,
      ...new Uint8Array(data),
    ]),
  };
}
