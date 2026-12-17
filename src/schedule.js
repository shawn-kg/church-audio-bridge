// The Sunday after-service snapshot: once each Sunday, at a minute between 1:05 and 1:15 pm
// (Mac mini's local time), unless someone already took one by hand that day.

/**
 * @param {object} opts
 * @param {() => string[]} opts.snapshots   snapshot file names
 * @param {() => void} opts.take            take the after-service snapshot
 * @param {() => Date} [opts.now]
 * @param {number} [opts.fromMinute]        minutes past 13:00 the window opens
 * @param {number} [opts.toMinute]          minutes past 13:00 the window closes
 */
export function createServiceSchedule({ snapshots, take, now = () => new Date(), fromMinute = 5, toMinute = 15 }) {
  let targetDay = null;
  let targetMinute = null;

  const localDay = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  function tookToday(d) {
    // Snapshot names start with the UTC time; compare by local day using the file's time.
    return snapshots().some(n => {
      if (!n.endsWith('_after-service.json')) return false;
      const iso = n.slice(0, n.indexOf('_')).replace(/^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, '$1:$2:$3.$4Z');
      const t = new Date(iso);
      return !isNaN(t) && localDay(t) === localDay(d);
    });
  }

  /** Call once a minute. Returns true if it took the snapshot. */
  function tick() {
    const d = now();
    if (d.getDay() !== 0) return false; // Sunday only
    const day = localDay(d);
    if (targetDay !== day) {
      targetDay = day;
      targetMinute = fromMinute + Math.floor(Math.random() * (toMinute - fromMinute + 1));
    }
    const minutesPast1pm = (d.getHours() - 13) * 60 + d.getMinutes();
    if (minutesPast1pm < targetMinute || minutesPast1pm > toMinute + 30) return false;
    if (tookToday(d)) return false;
    take();
    return true;
  }

  return { tick };
}
