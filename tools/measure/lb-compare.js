// 使い方（1行の例。前の版と新しい版のアプリのフォルダーで、作る前の見込み（analyzeLowerBound）を同じ月で数えて比べる）:
//   node tools/measure/lb-compare.js --old ../app-v275 --new . tools/measure/months/v276_skill.json tools/suite/cases
//
// - 月のファイル（.json）か、月のファイルが入ったフォルダーを並べる。月はどれも作り物（本物の名前・希望は入れない）。
// - 出すもの: 月ごとに、最低件数（前 → 新）、新しい版だけにある「月の初め」の理由・お知らせ（kind が month-start）、
//   それ以外の理由・お知らせが1文字も同じか。終わりに、変わった月の数と、見込み1回の時間。
// - v276 の再現の月（months/v276_*.json。case01 から作ったもの）:
//   v276_clean 前の見込みが0件の月（責任者を担当できる人を増やした） / v276_skill 早番「S営業」最低2を6人、4人が前月末に遅番・1人が前月4連勤（上限4）
//   v276_role 早責を担当できるのは前月末が遅責の2人だけ / v276_band 10人が前月末に遅番・早を3人 / v276_cons ほぼ全員が前月4連勤
//   v276_cons3 全員が前月3連勤（1日と2日の両方には出られない） / v276_cast キャスト3人が前月4連勤 / v276_sh1 深夜（SH1）の担当2人が前月4連勤
'use strict';
const fs = require('fs'), vm = require('vm'), path = require('path');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i >= 0 ? process.argv[i + 1] : d; };
const OLD = arg('old'), NEW = arg('new', '.');
const files = [];
process.argv.slice(2).forEach((a, i, all) => {
  if (a.startsWith('--') || (i > 0 && all[i - 1].startsWith('--'))) return;
  const st = fs.statSync(a);
  if (st.isDirectory()) fs.readdirSync(a).filter(f => f.endsWith('.json')).forEach(f => files.push(path.join(a, f)));
  else files.push(a);
});
if (!OLD || !files.length) { console.error('--old と月のファイルを指定してください（いちばん上の使い方を見てください）'); process.exit(2); }
function ctxOf(root) {
  const c = { console: { log() {}, warn() {}, error() {} } }; c.globalThis = c; c.self = c; c.window = c; vm.createContext(c);
  ['data.js', 'optimizer.js'].forEach(f => vm.runInContext(fs.readFileSync(path.resolve(root, 'js', f), 'utf8'), c, { filename: f }));
  return c;
}
const C = { old: ctxOf(OLD), neu: ctxOf(NEW) };
const lb = (c, raw) => {
  c.__raw = raw;
  return vm.runInContext(`(() => { applyAppData(normalizeAppData(JSON.parse(JSON.stringify(__raw)), defaultAppDataBase())); _shiftKeysCache = null;
    const t0 = Date.now(); const r = analyzeLowerBound({ noFix: true }); const ms = Date.now() - t0;
    return JSON.parse(JSON.stringify({ min: r.minErrors, ms, reasons: r.reasons.map(x => ({ kind: x.kind, text: x.text, fix: x.fix })),
      notes: (r.notes || []).map(x => ({ kind: x.kind, text: x.text, fix: x.fix })) })); })()`, c);
};
let changed = 0, same = 0; const tOld = [], tNew = [];
const isMs = x => /^month-start/.test(x.kind);
files.forEach(f => {
  const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
  const a = lb(C.old, raw), b = lb(C.neu, raw);
  tOld.push(a.ms); tNew.push(b.ms);
  const strip = r => JSON.stringify([r.reasons.filter(x => !isMs(x)), r.notes.filter(x => !isMs(x))]);
  if (strip(a) === strip(b)) same++;
  if (a.min !== b.min) changed++;
  const ms = b.reasons.filter(isMs).map(x => '理由: ' + x.text).concat(b.notes.filter(isMs).map(x => 'お知らせ: ' + x.text));
  console.log(`${path.basename(f, '.json')}: 最低 ${a.min} → ${b.min}${strip(a) === strip(b) ? '' : '（ほかの理由・お知らせが違う）'}`);
  ms.forEach(t => console.log('   ' + t));
});
const avg = a => (a.reduce((x, y) => x + y, 0) / a.length).toFixed(1);
console.log(`月 ${files.length}・最低件数が変わった月 ${changed}・ほかの理由・お知らせが同じ月 ${same}・見込み1回 平均 ${avg(tOld)}ms → ${avg(tNew)}ms`);
