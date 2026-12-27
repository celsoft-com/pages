// File sizes as people read them, exactly as @celsoft/platform's own upload messages say them. The package
// does not export its functions, so size.test.ts holds these to them.
const UNITS = ["KB", "MB", "GB"];
const rounded = (n: number) => Number(n.toFixed(2));

export function size(bytes: number): string {
  if (bytes < 1024) return bytes === 1 ? "1 byte" : `${bytes} bytes`;
  let n = bytes / 1024;
  let unit = 0;
  while (rounded(n) >= 1024 && unit < UNITS.length - 1) {
    n /= 1024;
    unit++;
  }
  return `${rounded(n)} ${UNITS[unit]}`;
}

// A size beside the limit it is over: where both would read the same, by how much it is over.
export function sizeOver(bytes: number, limit: number): string {
  return size(bytes) === size(limit) ? `${size(limit)} and ${size(bytes - limit)}` : size(bytes);
}

// What the drop page says of a file over the limit, and nothing for one within it.
export function tooBig(bytes: number, limit: number): string {
  return bytes > limit ? `It is ${sizeOver(bytes, limit)}; this site takes files up to ${size(limit)}.` : "";
}
