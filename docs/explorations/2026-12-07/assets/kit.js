// Shared helpers for the exploration frames. Plain DOM, no build step.
const R = window.RUN;
const nf = (d = 1) => new Intl.NumberFormat("en-GB", { minimumFractionDigits: d, maximumFractionDigits: d });
const J = (v, d = 1) => `${nf(d).format(v)} J`;
const S = (v) => `${nf(2).format(v)} s`;
const robot = (id) => R.robots.find((r) => r.id === id);
const color = (id) => `var(--r${robot(id).n})`;
const placeLabel = (p) => R.places[p].label;
const objLabel = (o) => R.objects[o].label;
const round1 = R.rounds[0];
const commit = round1.commit;
const group4 = (hex) => hex.match(/.{4}/g);

/** The robot's shape marker (plan §5.2): R1 circle, R2 triangle, R3 square. */
function shape(id, size = 10, fill = color(id), stroke = "none") {
  const n = robot(id).n, s = size, h = s / 2;
  const body = n === 1 ? `<circle cx="${h}" cy="${h}" r="${h - 0.5}"/>`
    : n === 2 ? `<path d="M${h} 0.6 L${s - 0.4} ${s - 0.8} L0.4 ${s - 0.8}Z"/>`
    : `<rect x="0.8" y="0.8" width="${s - 1.6}" height="${s - 1.6}" rx="1"/>`;
  return `<svg width="${s}" height="${s}" viewBox="0 0 ${s} ${s}" aria-hidden="true" style="display:inline-block;flex:none"><g fill="${fill}" stroke="${stroke}">${body}</g></svg>`;
}

/** Task spans from start/done events. */
function spans() {
  return R.events.filter((e) => e.event === "start").map((s) => {
    const end = R.events.find((e) => e.task === s.task && e.event !== "start");
    return { robot: s.robot, task: s.task, t0: s.t, t1: end ? end.t : R.duration_s };
  });
}
/** Message counts per recorded instant. */
function ticks() {
  return Object.entries(R.message_ticks).map(([t, by]) => ({ t: +t, by, n: Object.values(by).reduce((a, b) => a + b, 0) }));
}
const $ = (sel) => document.querySelector(sel);
const html = (el, s) => { (typeof el === "string" ? $(el) : el).innerHTML = s; };
const pts = (arr) => arr.map((p) => p.join(",")).join(" ");
