/**
 * Bygger lyssningssidan (fristående HTML, öppnas direkt från disk).
 * Klippen blandas per omgång så att leverantören inte går att gissa på ordningen.
 */

function hash(str) {
  let h = 2166136261
  for (const c of str) h = Math.imul(h ^ c.codePointAt(0), 16777619)
  return h >>> 0
}
function shuffle(arr, seed) {
  const a = [...arr]
  let s = seed
  for (let i = a.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    const j = s % (i + 1)
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

export function buildPage(manifest) {
  const clips = Object.values(manifest.clips)
  const rounds = []
  for (const lang of ['sv', 'en']) {
    for (const gender of ['f', 'm']) {
      for (const lineId of Object.keys(manifest.lines[lang])) {
        const set = clips.filter((c) => c.lang === lang && c.gender === gender && c.line === lineId)
        if (!set.length) continue
        rounds.push({
          id: `${lang}-${gender}-${lineId}`,
          title: `${lang === 'sv' ? 'Svenska' : 'Engelska'} · ${gender === 'f' ? 'kvinnlig' : 'manlig'} röst · ${manifest.lines[lang][lineId]}`,
          text: set[0].text,
          clips: shuffle(set, hash(lang + gender + lineId)),
        })
      }
    }
  }
  const data = { providers: manifest.providers, rounds }

  return `<!doctype html>
<html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Rösttest</title>
<style>
  :root { --bg:#f6f5f9; --card:#fff; --text:#1d1b22; --muted:#5f5a6b; --line:#e3e0ea; --accent:#6b4fa3; --ok:#1f7a4a; --warn:#9a5b00; }
  * { box-sizing:border-box }
  body { margin:0; font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Poppins,sans-serif; background:var(--bg); color:var(--text) }
  main { max-width:860px; margin:0 auto; padding:32px 16px 80px }
  h1 { font-size:26px; font-weight:600; margin:0 0 6px }
  .intro { color:var(--muted); margin:0 0 24px }
  .intro li { margin:2px 0 }
  .round { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:18px 20px; margin:0 0 14px }
  .round h2 { font-size:15px; font-weight:600; margin:0 0 4px }
  .text { color:var(--muted); font-size:13px; margin:0 0 12px }
  .clip { display:grid; grid-template-columns:34px 1fr auto; gap:12px; align-items:center; padding:8px 0; border-top:1px solid var(--line) }
  .letter { font-weight:700; font-size:17px; color:var(--accent); text-align:center }
  audio { width:100%; height:36px }
  label.pick { display:flex; gap:6px; align-items:center; cursor:pointer; font-size:14px; white-space:nowrap }
  label.pick input { width:18px; height:18px; accent-color:var(--accent) }
  .facit { display:none; grid-column:2 / 4; font-size:13px; color:var(--muted) }
  body.revealed .facit { display:block }
  .facit b { color:var(--text) }
  .ok { color:var(--ok) } .warn { color:var(--warn) }
  .bar { position:sticky; bottom:0; background:var(--card); border:1px solid var(--line); border-radius:12px; padding:14px 20px; display:flex; gap:16px; align-items:center; justify-content:space-between; box-shadow:0 4px 20px rgba(0,0,0,.06) }
  button { font:inherit; font-weight:600; border:0; border-radius:8px; padding:10px 18px; background:var(--accent); color:#fff; cursor:pointer }
  button.ghost { background:transparent; color:var(--accent); border:1px solid var(--accent) }
  #summary { display:none; background:var(--card); border:1px solid var(--line); border-radius:12px; padding:18px 20px; margin:0 0 20px }
  body.revealed #summary { display:block }
  table { border-collapse:collapse; width:100% } td,th { text-align:left; padding:6px 8px; border-top:1px solid var(--line); font-size:14px } th { color:var(--muted); font-weight:500 }
  @media (max-width:600px) { .clip { grid-template-columns:28px 1fr } label.pick { grid-column:2 } .facit { grid-column:1 / 3 } }
</style></head>
<body><main>
<h1>Rösttest – vilken röst ska ersätta dagens?</h1>
<div class="intro">
  <p>Samma repliker, uppläst av olika röstmotorer. Bokstäverna är blandade per omgång – du ska inte veta vem som är vem.</p>
  <ul>
    <li>Använd hörlurar. Lyssna på alla klipp i en omgång och välj den du helst vill höra i en intervju.</li>
    <li>Lyssna särskilt på: naturlighet, tempo, uttal av <b>Azure DevOps</b>, <b>CI/CD</b>, <b>24/7</b>, <b>REST/GraphQL</b> – och att texten läses <b>exakt</b> som den står.</li>
    <li>Ett av klippen i varje omgång är dagens röst. Dina val sparas i webbläsaren om du laddar om.</li>
  </ul>
</div>
<section id="summary"></section>
<div id="rounds"></div>
<div class="bar"><span id="progress"></span><span><button class="ghost" id="reset">Börja om</button> <button id="reveal">Visa facit</button></span></div>
</main>
<script>
const DATA = ${JSON.stringify(data).replace(/</g, '\\u003c')};
const KEY = 'rosttest-val-v1';
let picks = {};
try { picks = JSON.parse(localStorage.getItem(KEY) || '{}') } catch {}
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(picks)) } catch {} };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

const root = document.getElementById('rounds');
DATA.rounds.forEach((r) => {
  const el = document.createElement('section');
  el.className = 'round';
  el.innerHTML = '<h2>' + esc(r.title) + '</h2><p class="text">"' + esc(r.text) + '"</p>' +
    r.clips.map((c, i) => {
      const L = String.fromCharCode(65 + i);
      let f = '<b>' + L + ' = ' + esc(DATA.providers[c.provider]) + '</b> · röst ' + esc(c.voice) + ' · skapad på ' + (c.ms/1000).toFixed(1) + ' s';
      if (c.firstAudioMs != null) f += ' (första ljudet efter ' + (c.firstAudioMs/1000).toFixed(1) + ' s)';
      if (c.verbatim === true) f += ' · <span class="ok">läste ordagrant</span>';
      if (c.verbatim === false) f += '<br><span class="warn">Modellens egen utskrift avviker från texten:</span> "' + esc(c.transcript) + '"';
      return '<div class="clip"><div class="letter">' + L + '</div>' +
        '<audio controls preload="none" src="ljud/' + encodeURIComponent(c.file) + '"></audio>' +
        '<label class="pick"><input type="radio" name="' + r.id + '" value="' + c.provider + '"' + (picks[r.id] === c.provider ? ' checked' : '') + '> Bäst</label>' +
        '<div class="facit">' + f + '</div></div>';
    }).join('');
  root.appendChild(el);
});

// Bara ett klipp spelas åt gången.
document.addEventListener('play', (e) => document.querySelectorAll('audio').forEach((a) => { if (a !== e.target) a.pause() }), true);
root.addEventListener('change', (e) => { if (e.target.type === 'radio') { picks[e.target.name] = e.target.value; save(); progress(); summary(); } });

function progress() {
  document.getElementById('progress').textContent = 'Valt i ' + Object.keys(picks).filter((k) => DATA.rounds.some((r) => r.id === k)).length + ' av ' + DATA.rounds.length + ' omgångar';
}
function summary() {
  const rows = Object.keys(DATA.providers).map((p) => {
    const mine = DATA.rounds.flatMap((r) => r.clips).filter((c) => c.provider === p);
    if (!mine.length) return '';
    const wins = DATA.rounds.filter((r) => picks[r.id] === p).length;
    const avg = mine.reduce((s, c) => s + c.ms, 0) / mine.length / 1000;
    const off = mine.filter((c) => c.verbatim === false).length;
    return '<tr><td>' + esc(DATA.providers[p]) + '</td><td><b>' + wins + '</b></td><td>' + avg.toFixed(1) + ' s</td><td>' +
      (mine.some((c) => c.verbatim != null) ? (off ? '<span class="warn">' + off + ' av ' + mine.length + ' avvek</span>' : '<span class="ok">alla ordagranna</span>') : '–') + '</td></tr>';
  }).join('');
  document.getElementById('summary').innerHTML = '<h2 style="margin:0 0 8px;font-size:17px">Facit</h2><table><tr><th>Röstmotor</th><th>Dina val</th><th>Snittid att skapa ett klipp</th><th>Ordagrann uppläsning</th></tr>' + rows + '</table>' +
    '<p class="text" style="margin:10px 0 0">Tiden är hela klippet, mätt härifrån. Ordagrann-kontrollen finns bara för samtalsmodellen (den enda som kan avvika).</p>';
}
document.getElementById('reveal').onclick = () => { document.body.classList.toggle('revealed'); document.getElementById('reveal').textContent = document.body.classList.contains('revealed') ? 'Dölj facit' : 'Visa facit'; window.scrollTo({ top: 0, behavior: 'smooth' }); };
document.getElementById('reset').onclick = () => { if (confirm('Rensa alla dina val?')) { picks = {}; save(); location.reload(); } };
progress(); summary();
</script>
</body></html>`
}
