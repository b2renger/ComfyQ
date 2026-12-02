#!/usr/bin/env node
/**
 * The quality audit's judging page: every test, the cards side by side, blind first.
 *
 *   node tools/test-suite/quality-audit/build_page.cjs <measurements.json> <ComfyUI output folder>
 *   (exactly two arguments)
 *
 * Writes <output folder>/quality-audit-<date>.html and copies each test's input beside it
 * (quality-audit-inputs/<date>/). The page refers to the results by their path in the output
 * folder, so it opens from disk on the machine that ran the audit, with no server.
 *
 * Blind: per test the cards are shown as A, B, C... in a fixed shuffled order; card names,
 * times and the measured numbers stay hidden until "Reveal". Verdicts (best + good/ok/poor +
 * a note) are kept in the browser and exported as JSON with the real card names.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
if (args.length !== 2 || args.some(a => a.startsWith('-'))) {
    console.error('usage: node build_page.cjs <measurements.json> <ComfyUI output folder>');
    process.exit(1);
}
const [measFile, outDir] = args;
const meas = JSON.parse(fs.readFileSync(measFile, 'utf8'));
const date = String(meas.finishedAt || new Date().toISOString()).slice(0, 10);
const inputsRel = `quality-audit-inputs/${date}`;
fs.mkdirSync(path.join(outDir, inputsRel), { recursive: true });

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const rel = (p) => path.relative(outDir, p).split(path.sep).map(encodeURIComponent).join('/');
const copied = new Map();
function inputRef(p) {
    if (!p || !fs.existsSync(p)) return null;
    if (!copied.has(p)) {
        const name = `${copied.size}_${path.basename(p)}`;
        fs.copyFileSync(p, path.join(outDir, inputsRel, name));
        copied.set(p, `${inputsRel}/${encodeURIComponent(name)}`);
    }
    return copied.get(p);
}
// a stable shuffle per test, so the letters do not move between visits
function order(keys, seed) {
    let h = 2166136261;
    for (const ch of seed) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
    const a = keys.slice();
    for (let i = a.length - 1; i > 0; i--) { h = Math.imul(h ^ (h >>> 13), 1103515245) >>> 0; const j = h % (i + 1); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
}
const isVideo = (p) => /\.(mp4|webm|mov)$/i.test(p);
function media(m, matte) {
    const src = rel(m.path);
    if (m.kind === 'video') return `<video src="${src}" controls loop preload="metadata"></video>`;
    if (m.kind === 'audio') return `<audio src="${src}" controls></audio>`;
    return `<a href="${src}" target="_blank" title="Open full size"><img src="${src}" loading="lazy" class="${matte ? 'checker' : ''}"></a>`;
}

// What each measure means, shown under a revealed test.
const HOW = {
    count: 'Gemma 4 counted the objects (checked by eye on 2026-12-01: its counts matched). Ranked by questions right, out of 4.',
    text: 'Gemma 4 copied the text; ranked by similarity to the three lines asked. A shorter dash than the em dash asked for costs the line its "exact".',
    preserve: 'Gemma 4 says whether the edit was done; the number is how much the rest of the picture changed (0-255, lower is better). Ranked by both.',
    structure: 'Not ranked: "layout kept" is highest for a card that barely restyles. Read it with "picture changed" and judge the look yourself.',
    reference: 'The input was a sharp 2048 px crop shrunk 4x and JPEG-damaged; PSNR and SSIM compare the result with that sharp crop (faithfulness, ranked by SSIM). Detail above 1 means sharper than the original: texture the card invented.',
    matte: 'Against the TRUE matte of the chair (keyed from a studio photo): IoU of the cut-out (ranked) and the mean alpha error.',
    restyle: 'Not ranked: layout kept per frame, how close the colours are to the style picture, and flicker against the source clip (1 = as steady as the source).',
    cuts: 'Hard cuts detected in the frames, against the cuts asked at 2.0 and 3.5 s; extra detected cuts (or a dissolve read as several) cost points.',
    sign: 'Gemma 4 read the sign in the video (ARCHIVES); the sound level shows whether there is sound at all, not whether the line is right.',
};

const groups = [];
for (const t of meas.tests) {
    let g = groups.find(x => x.name === t.group);
    if (!g) groups.push(g = { name: t.group, tests: [] });
    g.tests.push(t);
}

let body = '';
for (const g of groups) {
    body += `<section class="group"><h2>${esc(g.name)}</h2>`;
    for (const t of g.tests) {
        const tid = t.id;
        const cards = order(Object.keys(t.cards), tid);
        const ins = [];
        const firstInput = Object.values(t.cards).map(c => c.input).find(Boolean);
        const inp = inputRef(firstInput);
        if (inp) ins.push(isVideo(firstInput) ? `<video src="${inp}" controls loop muted preload="metadata"></video>` : `<a href="${inp}" target="_blank"><img src="${inp}"></a>`);
        const matte = t.measure === 'matte' || g.name === 'Remove the background';
        body += `<article class="test" data-test="${esc(tid)}">
<header><h3><span class="tid">${esc(tid)}</span> ${esc(t.title)}</h3>
<p class="look"><b>Look for:</b> ${esc(t.look)}</p>
${t.prompt ? `<details><summary>Prompt</summary><pre>${esc(t.prompt)}</pre></details>` : ''}
${ins.length ? `<div class="inputs"><span>Input</span>${ins.join('')}</div>` : ''}
<button class="reveal" data-test="${esc(tid)}">Reveal names and measures</button></header>
<div class="grid">`;
        cards.forEach((card, i) => {
            const c = t.cards[card];
            const letter = String.fromCharCode(65 + i);
            const m = c.metrics || {};
            const shown = c.media.slice(0, matte ? 3 : 2);
            body += `<div class="card" data-card="${esc(card)}" data-letter="${letter}">
<div class="label"><span class="letter">${letter}</span><span class="name hidden">${esc(card)}</span></div>
<div class="media">${c.ok ? shown.map(x => media(x, matte)).join('') : `<p class="fail">Failed: ${esc(c.error || 'no output')}</p>`}</div>
<div class="measure hidden">${esc(m.score || '—')}<br><small>${c.seconds ? Math.round(c.seconds) + ' s' : ''}${c.vram_gb ? ', ' + c.vram_gb + ' GB VRAM' : ''}${m.gemma ? '<br>Gemma: ' + esc(String(m.gemma).slice(0, 160)) : ''}</small></div>
<div class="verdict">
<label class="best"><input type="radio" name="best-${esc(tid)}" value="${esc(card)}"> best</label>
<select data-rate="${esc(card)}"><option value="">rate…</option><option>good</option><option>ok</option><option>poor</option></select>
<input class="note" data-note="${esc(card)}" placeholder="note">
</div></div>`;
        });
        const ranked = cards.filter(c => t.cards[c].metrics && t.cards[c].metrics.value != null)
            .sort((a, b) => t.cards[b].metrics.value - t.cards[a].metrics.value);
        body += `</div><ol class="ranking hidden">${ranked.map(c => `<li>${esc(c)} — ${esc(t.cards[c].metrics.score)}</li>`).join('')}</ol>
<p class="hidden how">${esc(HOW[t.measure] || 'No automatic measure for this test: your eye is the measure.')}</p>
</article>`;
    }
    body += '</section>';
}

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Quality audit ${date}</title>
<style>
:root{--bg:#15171a;--panel:#1f2226;--text:#e8e8e8;--muted:#9aa0a6;--accent:#f2b84b;--line:#33373d}
@media (prefers-color-scheme: light){:root{--bg:#f6f5f2;--panel:#fff;--text:#1c1c1c;--muted:#666;--accent:#b5761a;--line:#ddd}}
body{margin:0;background:var(--bg);color:var(--text);font:15px/1.45 system-ui,Segoe UI,sans-serif}
.top{position:sticky;top:0;z-index:5;background:var(--panel);border-bottom:1px solid var(--line);padding:10px 16px;display:flex;gap:12px;flex-wrap:wrap;align-items:center}
.top h1{font-size:18px;margin:0 12px 0 0}.top button{padding:6px 12px}
main{padding:12px 16px;max-width:1800px;margin:auto}
.group h2{border-bottom:2px solid var(--accent);padding-bottom:4px;margin-top:32px}
.test{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:12px 14px;margin:16px 0}
.test h3{margin:0 0 4px}.tid{color:var(--accent);font-family:monospace;margin-right:6px}
.look{margin:4px 0;color:var(--muted)}pre{white-space:pre-wrap;font-size:13px;background:var(--bg);padding:8px;border-radius:6px}
.inputs{display:flex;gap:8px;align-items:flex-start;margin:6px 0}.inputs span{color:var(--muted);font-size:13px}
.inputs img,.inputs video{max-height:180px;max-width:320px;border-radius:6px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:12px;margin-top:10px}
.card{border:1px solid var(--line);border-radius:8px;padding:8px;background:var(--bg)}
.card.picked{outline:3px solid var(--accent)}
.label{display:flex;gap:8px;align-items:baseline;margin-bottom:6px}.letter{font-weight:700;font-size:20px;color:var(--accent)}
.name{font-family:monospace;font-size:12px;word-break:break-all}
.media img,.media video{width:100%;border-radius:6px;display:block;margin-bottom:4px}
.checker{background-image:conic-gradient(#c8c 25%,#fff 0 50%,#c8c 0 75%,#fff 0);background-size:24px 24px}
.measure{font-size:13px;margin:6px 0;color:var(--text)}.measure small{color:var(--muted)}
.verdict{display:flex;gap:6px;align-items:center;flex-wrap:wrap}.note{flex:1;min-width:80px}
.ranking{color:var(--muted);font-size:13px}.how{color:var(--muted);font-size:12px}
.hidden{display:none}.fail{color:#e66}
</style></head><body>
<div class="top"><h1>Quality audit — ${date}</h1>
<span>Judge each test blind: pick the best, rate each card, then reveal.</span>
<button id="revealAll">Reveal all</button><button id="export">Export verdicts</button><span id="count"></span></div>
<main>${body}</main>
<script>
const KEY='comfyq-quality-audit-${date}';
let state={};try{state=JSON.parse(localStorage.getItem(KEY)||'{}')}catch(e){}
const save=()=>{try{localStorage.setItem(KEY,JSON.stringify(state))}catch(e){};count()};
const t=(id)=>state[id]||(state[id]={best:null,rate:{},note:{},revealed:false});
function reveal(test){test.querySelectorAll('.hidden').forEach(e=>e.classList.remove('hidden'));t(test.dataset.test).revealed=true}
document.querySelectorAll('.test').forEach(test=>{
  const s=t(test.dataset.test);
  if(s.revealed)reveal(test);
  test.querySelectorAll('input[type=radio]').forEach(r=>{if(r.value===s.best){r.checked=true;r.closest('.card').classList.add('picked')}
    r.addEventListener('change',()=>{s.best=r.value;test.querySelectorAll('.card').forEach(c=>c.classList.toggle('picked',c.dataset.card===r.value));save()})});
  test.querySelectorAll('select[data-rate]').forEach(sel=>{sel.value=s.rate[sel.dataset.rate]||'';sel.addEventListener('change',()=>{s.rate[sel.dataset.rate]=sel.value;save()})});
  test.querySelectorAll('input[data-note]').forEach(n=>{n.value=s.note[n.dataset.note]||'';n.addEventListener('input',()=>{s.note[n.dataset.note]=n.value;save()})});
  test.querySelector('.reveal').addEventListener('click',()=>{reveal(test);save()});
});
document.getElementById('revealAll').onclick=()=>{document.querySelectorAll('.test').forEach(reveal);save()};
function count(){const n=document.querySelectorAll('.test').length;const d=Object.values(state).filter(s=>s.best).length;document.getElementById('count').textContent=d+' / '+n+' tests judged'}
document.getElementById('export').onclick=()=>{const blob=new Blob([JSON.stringify({audit:'${date}',exportedAt:new Date().toISOString(),verdicts:state},null,1)],{type:'application/json'});
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='quality-audit-verdicts-${date}.json';a.click()};
count();
</script></body></html>`;
const out = path.join(outDir, `quality-audit-${date}.html`);
fs.writeFileSync(out, html);
console.log(`wrote ${out} (${meas.tests.length} tests, ${copied.size} inputs copied to ${inputsRel})`);
