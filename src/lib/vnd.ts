const formatter = new Intl.NumberFormat("vi-VN", {
  maximumFractionDigits: 0,
});

/** Renders a VND amount with Vietnamese thousands separators and the ₫ suffix. */
export function formatVnd(value: number): string {
  const safe = Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
  return `${formatter.format(safe)}₫`;
}
