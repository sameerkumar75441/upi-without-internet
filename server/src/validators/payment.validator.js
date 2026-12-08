export function isPositiveAmount(value) {
  return (
    Number.isFinite(Number(value)) &&
    Number(value) > 0 &&
    Number(value) <= 1000000
  );
}

export function isWalletPin(value) {
  return /^\d{4,8}$/.test(String(value || ""));
}
