export function networkLogUpdate(previous: string | undefined, snapshot: string) {
  if (previous === undefined || snapshot.startsWith(previous)) {
    return { text: snapshot.slice(previous?.length ?? 0), lost: false };
  }
  if (!snapshot) return { text: '', lost: true };

  // dmesg returns a rolling snapshot. Match the longest suffix of the old
  // snapshot against the new prefix, even if the ring wrapped within a line.
  const prefixLengths = new Uint32Array(snapshot.length);
  for (let index = 1, matched = 0; index < snapshot.length; index++) {
    while (matched > 0 && snapshot[index] !== snapshot[matched]) {
      matched = prefixLengths[matched - 1];
    }
    if (snapshot[index] === snapshot[matched]) matched++;
    prefixLengths[index] = matched;
  }

  let overlap = 0;
  for (let index = Math.max(0, previous.length - snapshot.length); index < previous.length; index++) {
    while (overlap > 0 && previous[index] !== snapshot[overlap]) {
      overlap = prefixLengths[overlap - 1];
    }
    if (previous[index] === snapshot[overlap]) overlap++;
  }
  return { text: snapshot.slice(overlap), lost: overlap === 0 };
}
