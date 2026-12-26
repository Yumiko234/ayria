const TZ = 'Europe/Paris';

const fmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ, hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

const wall = ts => {
  const p = Object.fromEntries(fmt.formatToParts(ts).map(x => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
};

/** "JJ/MM/AAAA" + "HH:MM" (heure de Paris) → Date, ou null si invalide / inexistante. */
function parseParis(date, time) {
  const d = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(date.trim());
  const t = /^(\d{1,2})[:h](\d{2})$/.exec(time.trim());
  if (!d || !t) return null;
  const [day, month, year] = d.slice(1).map(Number);
  const [hour, min] = t.slice(1).map(Number);
  const target = Date.UTC(year, month - 1, day, hour, min);
  const c = new Date(target);
  if (c.getUTCDate() !== day || c.getUTCMonth() !== month - 1 || hour > 23 || min > 59) return null;
  // Paris est à UTC+1 ou UTC+2
  for (const offset of [2, 1]) {
    const ts = target - offset * 3_600_000;
    if (wall(ts) === target) return new Date(ts);
  }
  return null; // heure sautée au passage à l'heure d'été
}

module.exports = { parseParis };
