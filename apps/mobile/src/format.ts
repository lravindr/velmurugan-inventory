/**
 * Indian digit grouping (1,23,45,678.50), done by hand so it doesn't depend on the
 * phone's locale data.
 */
function group(intPart: string): string {
  if (intPart.length <= 3) return intPart;
  const last3 = intPart.slice(-3);
  const rest = intPart.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${rest},${last3}`;
}

function format(n: number, minDecimals: number, maxDecimals: number): string {
  const sign = n < 0 ? '-' : '';
  let [i, d = ''] = Math.abs(n).toFixed(maxDecimals).split('.');
  d = d.replace(/0+$/, '');
  if (d.length < minDecimals) d = d.padEnd(minDecimals, '0');
  return sign + group(i) + (d ? '.' + d : '');
}

/** Amounts and rates: always two decimals. */
export const money = (n: number | null | undefined) => (n === null || n === undefined ? '' : format(n, 2, 2));

/** Quantities, MRP, counts: decimals only when present. */
export const num = (n: number | null | undefined) => (n === null || n === undefined ? '' : format(n, 0, 2));

export const fmtDate = (iso: string | null | undefined) => {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
};
