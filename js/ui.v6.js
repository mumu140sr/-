/* ===========================================
   ui.js - UI描画とイベント管理 (v3 - 動的シフト種別対応)
   =========================================== */

// ===== トースト表示 =====
// 連勤の上限を6日以上にしたときの警告。6連勤以上はコンプライアンス違反なので、
// 上限を上げても生成・検査では必ず違反として扱う（上限の設定とは関係ない）。
function warnComplianceLimit(v, who) {
  const lim = (typeof COMPLIANCE_CONS_DAYS !== 'undefined') ? COMPLIANCE_CONS_DAYS : 6;
  if (!(parseInt(v) >= lim)) return;
  toast(`${who}の連勤上限が${v}日になっています。${lim}連勤以上はコンプライアンス違反です（5連勤まで）。`
      + `上限を${lim}日以上にしても、${lim}連勤以上は違反として表示・回避します。`, 'error', 9000);
}

// 前の知らせの消えるタイマーが、後から出した知らせを途中で消してしまっていた
// （手で直したときの警告が見えなかった原因の1つ）。タイマーは1つだけにする。
let _toastTimer = null;
function toast(message, type = 'info', duration = 3000) {
  const t = document.getElementById('toast');
  t.textContent = message;
  t.className = 'toast show ' + type;
  if (_toastTimer) clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => { t.className = 'toast ' + type; _toastTimer = null; }, duration);
}

// ===== 自動保存（デバウンス付き） =====
let _autoSaveTimer = null;
function autoSave() {
  if (typeof scheduleShortageRefresh === 'function') scheduleShortageRefresh();   // 帯の下の文・理由の枠を数え直す（v265）
  if (typeof scheduleCalendarMargins === 'function') scheduleCalendarMargins();   // ④の「あと何人休めるか」と知らせを数え直す（v270）
  if (typeof renderBandSwitchNote === 'function') renderBandSwitchNote();   // ①の切り替え回数の欄の下の文（ルールの強弱が変わったら出し直す。v275）
  if (typeof renderSetDiffNotes === 'function') renderSetDiffNotes();   // 表を作ったときと①の設定が違うか（v277。計算のしかたの入／切も）
  if (_autoSaveTimer) clearTimeout(_autoSaveTimer);
  _autoSaveTimer = setTimeout(() => {
    if (typeof saveToStorage === 'function') saveToStorage();
    _autoSaveTimer = null;
  }, 300);
}

// ===== HTML エスケープ =====
function escapeHtml(s) {
  if (s == null) return '';
  return String(s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

// ===== 画面のシフトの色（v250） =====
// 画面のマスは、シフト種別の区分で塗る（早番系=青・遅番系=橙・研修=紫・ほか=灰）。
// シフト種別の color は「Excel 出力の色」として残し、画面では使わない（ダークで読めない色を避けるため）。
// 責任者のシフト（記号に「責」を含む種類）は太字＋下線。色は css/style.css の変数（明暗の両方）。
function shiftTone(key) {
  const t = (typeof getShiftType === 'function') ? getShiftType(key) : null;
  if (!t) return '';
  return t.isTraining ? 'purple' : t.category === 'A' ? 'blue' : t.category === 'B' ? 'orange' : 'gray';
}
function shiftToneVar(key) { const n = shiftTone(key); return n ? `var(--sh-${n})` : 'var(--surface-3)'; }
function shiftToneClass(key) {
  const n = shiftTone(key);
  return n ? `c-${n}${String(key).indexOf('責') >= 0 ? ' c-resp' : ''}` : '';
}
// ===== ⑥の上の帯（v254）: 6連勤以上・絶対・できれば・余の件数 =====
// 分け方は⑤の一覧とマスの印と同じ（vioLevelOf: 6連勤以上 → isMustViolation → それ以外）。新しい計算はしない。
// scoreViolations は、利用者が「できれば」にしたルールも「絶対」に数えることがあり、一覧と食い違うので使わない。
function renderResultBand() {
  const el = document.getElementById('resultBand');
  if (!el) return;
  if (!AppState.generated) {
    el.innerHTML = '<span class="hint">シフトを生成すると、ここにエラーの件数が出ます。</span>';
    renderShortageNote();
    renderSetDiffNotes();
    if (_shortPanel) closeShortPanel();
    return;
  }
  const n = { crit: 0, must: 0, soft: 0 };
  (AppState.violations || []).forEach(v => { const lv = vioLevelOf([v]); if (lv) n[lv]++; });
  const sur = (typeof listSurplusCells === 'function') ? listSurplusCells().length : 0;
  const chip = (lv, label, k) => `<span class="lv-chip lv-chip-${lv}${k ? '' : ' is-zero'}">${uiIcon(lv)}${label}<b>${k}</b><span class="lv-unit">件</span></span>`;
  // 人手の不足（v263）: 人員不足の人数＋公休を削った出勤の日数＋有給を削った出勤の日数。画面で数え直さず、検査の違反の
  // 足りない数（short）を足す（公休はキャストを数えない・ルールを OFF にしたものは数えない＝検査と同じ）。0なら出さない
  const sh = shortageOfViolations(AppState.violations);
  const shortChip = sh.total > 0
    ? `<button type="button" class="lv-chip lv-chip-short lv-chip-btn calc-view-only" data-band-open="short" title="${escapeHtml(`人員不足 ${sh.under}人・公休を削った出勤 ${sh.off}日・有給を削った出勤 ${sh.paid}日`)}" aria-label="不足 ${sh.total}コマ。余り・不足の内訳を見る">`
      + `<span class="short-sw" aria-hidden="true"></span>不足<b>−${sh.total}</b><span class="lv-unit">コマ</span></button>`
    : '';
  el.innerHTML = chip('crit', '6連勤以上', n.crit) + chip('must', '絶対', n.must) + chip('soft', 'できれば', n.soft)
    // v267: 「余」「不足」は押すと、下の枠に余り・不足の内訳を出す（Tab で止まり Enter でも開く）
    + `<button type="button" class="lv-chip lv-chip-sur lv-chip-btn calc-view-only${sur ? '' : ' is-zero'}" data-band-open="sur" aria-label="余 ${sur}コマ。余り・不足の内訳を見る"><span class="sur-sw" aria-hidden="true"></span>余<b>${sur}</b><span class="lv-unit">コマ</span></button>`
    + shortChip;
  renderShortageNote();                 // 帯の下の文（v265）
  renderSetDiffNotes();                 // 表を作ったときと①の設定が違うか（v277）
  if (_shortPanel) scheduleShortageRefresh();   // 開いている理由の枠も数え直す
}
/** 違反の一覧から、人手の不足（人員不足の人数・公休を削った日数・有給を削った日数）を数える（v263。⑥の帯） */
function shortageOfViolations(vios) {
  const r = { under: 0, off: 0, paid: 0, total: 0 };
  (vios || []).forEach(v => {
    const k = Math.max(0, Number(v && v.short) || 0);
    if (v.type === 'understaff') r.under += k;
    else if (v.type === 'off-count') r.off += k;
    else if (v.type === 'paid') r.paid += k;
  });
  r.total = r.under + r.off + r.paid;
  return r;
}

// ===== 人手が足りない理由（v265） =====
// 帯の下の文（#shortageNote）と、⑥の足りないマスを押すと出る「理由の枠」（#shortPanel。画面の下・暗幕なし）。
// 数は帯の「不足」と同じ違反の short から出し、画面で数え直さない。理由は、その日のマス（表・固定・希望）と、
// 写しの表にその人を入れて検査（checkViolations）にかけた結果から決める（検査と同じ決まり）。表・データは書き換えない。
/** 文に出すシフトの名前:「記号」（名称）。名称が無い・記号と同じなら「記号」だけ */
function shiftNameText(k) {
  const t = (typeof getShiftType === 'function') ? getShiftType(k) : null;
  const sym = shiftSym(k);
  const label = t && t.label ? String(t.label).trim() : '';
  return label && label !== sym ? `「${sym}」（${label}）` : `「${sym}」`;
}
/** 帯の「不足」の中身を1件ずつ（人員不足＝日・シフト、公休・有給＝人）。多い順 */
function shortageItems(vios) {
  const groups = getDepartmentGroups(AppState.staff);
  const mainKey = (groups.find(g => g.key !== 'cast') || {}).key || 'employee';
  const staffOf = id => (AppState.staff || []).find(x => x.id === id);
  const out = [];
  (vios || []).forEach(v => {
    const n = Math.max(0, Number(v && v.short) || 0);
    if (!n) return;
    if (v.type === 'understaff') {
      // キャストの行の人員不足は、検査の文が「◯日 キャスト ◯◯ が」で始まる（違反に部門の項目は足さない）
      const cast = typeof v.message === 'string' && v.message.indexOf(`${v.day}日 キャスト ${shiftSym(v.role)} が`) >= 0;
      out.push({ kind: 'under', n, day: v.day, role: v.role, gkey: cast ? 'cast' : mainKey, cast });
    } else if (v.type === 'off-count' || v.type === 'paid') {
      const st = staffOf(v.staffId); if (!st) return;
      out.push({ kind: v.type === 'paid' ? 'paid' : 'off', n, staffId: st.id, name: st.name,
                 plan: v.type === 'paid' ? (parseInt(st.paidLeave) || 0) : (st.maxOff || 0) });
    }
  });
  const ord = { under: 0, off: 1, paid: 2 };
  out.sort((a, b) => (b.n - a.n) || (ord[a.kind] - ord[b.kind]) || ((a.day || 0) - (b.day || 0)));
  return out;
}
function shortageItemText(x) {
  if (x.kind === 'under') return `${x.day}日の${x.cast ? 'キャストの' : ''}${shiftNameText(x.role)}が${x.n}人足りません`;
  if (x.kind === 'off') return `${x.name}さんの公休を${x.n}日削って、出勤で埋めています（公休${x.plan - x.n}日／予定${x.plan}日）`;
  return `${x.name}さんの有給を${x.n}日削っています（有給${x.plan - x.n}日／設定${x.plan}日）。設定の日数がまちがっていないか、③で確かめてください`;
}
let _shortNoteAll = false;   // 「ほか◯件（すべて出す）」を押したか
function renderShortageNote() {
  const el = document.getElementById('shortageNote');
  if (!el) return;
  const sh = AppState.generated ? shortageOfViolations(AppState.violations) : { total: 0 };
  if (!(sh.total > 0)) { el.hidden = true; el.innerHTML = ''; return; }
  const items = shortageItems(AppState.violations);
  const show = _shortNoteAll ? items : items.slice(0, 6);
  const li = x => `<li><span>${escapeHtml(shortageItemText(x))}</span>` + (x.kind === 'under'
    ? `<button type="button" class="btn btn-ghost sn-why calc-view-only" data-sw-day="${x.day}" data-sw-key="${escapeHtml(x.role)}" data-sw-g="${escapeHtml(x.gkey)}" data-sw-go="1">理由を見る</button>` : '') + '</li>';
  el.hidden = false;
  el.innerHTML = `<p class="sn-head">予定どおり休みと有給を取らせると、<b>${sh.total}コマ</b>足りません。</p>`
    + `<ul class="sn-list">${show.map(li).join('')}</ul>`
    + (items.length > 6 ? `<button type="button" class="btn btn-ghost sn-more calc-view-only" id="snMore">${_shortNoteAll ? '6行だけ出す' : `ほか${items.length - 6}件（すべて出す）`}</button>` : '');
}

// ── 理由の枠 ──
let _shortPanel = null;   // { day, key, gkey, opener }
const _swKey = v => [v.type, v.staffId || '', v.day || 0, v.from || '', v.to || '', v.role || '', v.short || '',
  v.count || '', v.len || '', v.skill || ''].join('|');
function _swNew(before, after) {
  const cnt = {};
  before.forEach(v => { const k = _swKey(v); cnt[k] = (cnt[k] || 0) + 1; });
  return after.filter(v => { const k = _swKey(v); if (cnt[k] > 0) { cnt[k]--; return false; } return true; });
}
// 入れたことで新しく出る違反（v266）。同じ人（人のつかない違反は同じ日）で同じ種類の件数が増えていないものは、
// 出る日がずれただけなので除く。連勤・切り替え・公休・有給・人員不足・スキルは、件数が同じでも長さ・回数・
// 足りない数が変われば新しいものとして残す
const _SW_GRADED = new Set(['consecutive', 'band-switch', 'off-count', 'paid', 'understaff', 'skill-late', 'skill-short']);
function _swFresh(before, after) {
  const grp = v => v.type + '|' + (v.staffId ? 's' + v.staffId : 'd' + (v.day || 0));
  const tally = list => { const c = {}; list.forEach(v => { const k = grp(v); c[k] = (c[k] || 0) + 1; }); return c; };
  const b = tally(before), a = tally(after);
  return _swNew(before, after).filter(v => _SW_GRADED.has(v.type) || (a[grp(v)] || 0) > (b[grp(v)] || 0));
}
const _swIsMust = t => getRuleLevel(t) === 'must' || (typeof MUST_TYPES_OPT !== 'undefined' && MUST_TYPES_OPT.has(t));
/** 写しの表で、その人をその日そのシフトに入れて検査する（patch なら担当にも一時的に足す。表・データは変えない） */
function _swSimulate(p, key, day, patch) {
  const sh = Object.assign({}, AppState.shifts);
  sh[p.id] = Object.assign({}, sh[p.id] || {}, { [day]: key });
  let added = false;
  if (patch) {
    if (!Array.isArray(p.allowedShifts)) p.allowedShifts = [];
    if (!p.allowedShifts.includes(key)) { p.allowedShifts.push(key); added = true; }
  }
  try { return checkViolations(sh); }
  finally { if (added) { const i = p.allowedShifts.lastIndexOf(key); if (i >= 0) p.allowedShifts.splice(i, 1); } }
}
/** 新しく出る違反を、やさしい言葉に（その人のもの・その日のもの・ほかの人のもの）。検査の種類の名前を
 *  そのままつながず、何がどうなるかを書く（v266）。見つからない種類だけ「「◯◯」のエラーが出ます」 */
function _swReasons(p, key, day, fresh) {
  const must = [], soft = [], effects = [];
  const cellOf = (id, d) => ((AppState.shifts || {})[id] || {})[d] || '';
  const cellAt = (d) => cellOf(p.id, d);
  // 前の日のシフト。1日の前は前の月の最後の日（検査と同じく前月末の最後のシフト）
  const prevText = (lead) => day > 1 ? `${lead ? '前の日（' + (day - 1) + '日）' : (day - 1) + '日'}が${shiftNameText(cellAt(day - 1))}`
    : `前の月の最後の日が${shiftNameText(getPrevMonthEnd(p).lastShift)}`;
  const label = (t) => (typeof VIOLATION_LABEL !== 'undefined' && VIOLATION_LABEL[t]) || t;
  const bandOf = (k) => isLate(k) ? '遅番' : '早番';
  const group = getDepartmentGroups(AppState.staff).find(g => g.staff.some(s => s.id === p.id));
  // その人の違反
  const sayOwn = (v) => {
    switch (v.type) {
      case 'consecutive': return v.compliance ? `入れると6連勤以上になります（${v.len}連勤）`
        : `入れると連勤の上限（${getMaxConsFor(p)}日）を超えます（${v.len}連勤）`;
      case 'band-switch': return `早遅の切り替えが、月の上限を超えます（${v.count}回／月${v.count - v.over}回まで）`;
      case 'late-early': return v.day === day ? `${prevText(true)}なので、遅→早になります`
        : `次の日（${day + 1}日）が${shiftNameText(cellAt(day + 1))}なので、遅→早になります`;
      case 'night-after-work': return v.day === day ? `夜勤明けです（${prevText(false)}）`
        : `次の日（${day + 1}日）が出勤なので、夜勤明けに出勤になります`;
      case 'category-switch': return v.day === day
        ? `連勤の途中で早番と遅番が入れ替わります（${prevText(false)}）`
        : `連勤の途中で早番と遅番が入れ替わります（${day + 1}日が${shiftNameText(cellAt(day + 1))}）`;
      case 'bad-rest': return `遅番→休み1日→早番の並びになります（${v.day}日の休みをはさみます）`;
      case 'pair-rest': return `遅番→休み1日→早番の並びになります（この人は、時間帯が変わるときは2連休にする決まりです）`;
      case 'single-work': return '前の日と次の日が休みなので、1日だけの出勤（単発出勤）になります';
      case 'long-rest': return '続けて休む日数が、連休の上限を超えます';
      case 'day-skill': return `この日の${shiftNameText(key)}に要るスキル（${daySkillWords(daySkillsFor(key, day) || [])}）を持っていません`;
      case 'pref-mismatch': return `③で「${isLate(key) ? '遅可' : '早可'}」が付いていないので、${bandOf(key)}に入らない人です`;
      case 'off-count': return `公休が予定より少なくなります（公休${(p.maxOff || 0) - (v.short || 0)}日／予定${p.maxOff || 0}日）`;
      case 'paid': return '有給が設定の日数に届かなくなります';
      case 'pair-rest-count': return '2連休の回数が、目安に届かなくなります';
      case 'balance-diff': return '早番と遅番のかたよりが、③の「早遅バランス」の目安を超えます';
      case 'weekend-pref': return '土日は休みたい希望の人です（③の「土日休み」）';
      case 'rest-style': return (v.day === day || isWork(cellAt(v.day)))
        ? '休みをこまめに入れたい希望の人で、4連勤以上になります（③の「休み方」）'
        : `休みを連休で取りたい希望の人で、1日だけの休み（${v.day}日）ができます（③の「休み方」）`;
      case 'hierarchy': {
        // 同じ時間帯に、この人より順位が上で、このシフトを担当できる人がいる（検査と同じ決め方）
        const sameBand = (c) => isLate(key) ? isLate(c) : (isEarlyCategory(c) && !isTraining(c));
        const better = ((group && group.staff) || []).filter(s => s.id !== p.id && isWork(cellOf(s.id, day)) && sameBand(cellOf(s.id, day))
          && !isRespLikeShift(cellOf(s.id, day))   // v269: 「責任者として数える」シフトの人は数えない（検査と同じ）
          && (s.allowedShifts || []).includes(key) && getStaffPriority(s) < getStaffPriority(p))
          .sort((a, b) => getStaffPriority(a) - getStaffPriority(b))[0];
        return better ? `この日は順位が上の${better.name}さんが${bandOf(key)}にいるので、${shiftNameText(key)}は${better.name}さんが入る決まりです（責任者の順位）`
          : '同じ時間帯に順位が上の人がいるので、責任者の順位の決まりにかかります';
      }
      case 'role-mismatch': return `${shiftNameText(key)}の担当ではありません`;
      case 'event-absent': return '行事の日に休みになります';
      default: return `「${label(v.type)}」のエラーが出ます`;
    }
  };
  // その日の違反（人のつかないもの）
  const sayDay = (v) => {
    switch (v.type) {
      case 'understaff': return v.role && v.role !== key ? `${shiftNameText(v.role)}が1人減ります（${v.short || 1}人足りなくなります）` : '';
      case 'skill-late': case 'skill-short': {
        if (!v.skill) return `「${label(v.type)}」のエラーが出ます`;
        const want = v.type === 'skill-late' ? v.min : v.need;
        return `${v.band === 'early' ? '早番' : '遅番'}の「${v.skill}」が${Math.max(1, (want || 0) - (v.have || 0))}人足りなくなります`
          + `（できる人${v.have}人／${v.type === 'skill-late' ? '最低' : '目標'}${want}人）`;
      }
      case 'overstaff': return `${shiftNameText(v.role)}が必要人数より多くなります`;
      case 'resp-duplicate': return `${shiftNameText(v.role)}が、1日の人数（必要人数）より多くなります`;
      case 'vicemanager-absent': return `副店長がいない日なので、${shiftNameText('早責')}と${shiftNameText('遅責')}の両方をチーフ以上にする決まりにかかります`;
      case 'special-day': {
        const kind = (AppState.specialDays || {})[v.day];
        const role = kind === 'replacement' ? '遅責' : '早責';
        const alts = respLikeKeysFor(role);   // v269: 同じ時間帯の「責任者として数える」シフトでもよい
        const altText = alts.length ? `（または${alts.map(shiftNameText).join('・')}）` : '';
        return `${kind === 'replacement' ? '入れ替え日' : '新装日'}なので、副店長が${shiftNameText(role)}${altText}に入る決まりですが、入らなくなります`;
      }
      default: return `その日に「${label(v.type)}」のエラーが出ます`;
    }
  };
  // ほかの人の違反（その日の「絶対」のもの）
  const sayOther = (v, o) => {
    const who = o ? o.name + 'さん' : 'ほかの人';
    if (v.type === 'hierarchy' && o) {
      return `${who}が${shiftNameText(cellOf(o.id, day))}に入っていて、順位が上の${p.name}さんが同じ時間帯に入ると、責任者の順位の決まりにかかります（2人を入れ替えるとよい）`;
    }
    return `${who}に「${label(v.type)}」のエラーが出ます`;
  };
  const add = (list, t) => { if (t && list.indexOf(t) < 0) list.push(t); };
  fresh.forEach(v => {
    if (v.type === 'special-day') { if (v.day === day) add(_swIsMust(v.type) ? effects : soft, sayDay(v)); }
    else if (v.staffId === p.id) add(_swIsMust(v.type) ? must : soft, sayOwn(v));
    else if (!v.staffId && v.day === day) add(_swIsMust(v.type) ? effects : soft, sayDay(v));
    else if (v.staffId && v.day === day && _swIsMust(v.type)) add(effects, sayOther(v, (AppState.staff || []).find(x => x.id === v.staffId)));
  });
  return { must, soft, effects };
}
// 休みの希望・固定の言い方（有給・半休は「休み」とまとめない。v266）
const offWishText = (v) => v === '有' ? '有給の希望' : v === '半' ? '半休の希望' : `休みの希望（${shiftSym(v)}）`;
const offFixText = (v) => v === '有' ? '有給に固定しています' : v === '半' ? '半休に固定しています' : `休みに固定しています（${shiftSym(v)}）`;
/** その日そのシフトが足りない理由をまとめる（表・データは変えない） */
function explainShortage(day, key, gkey) {
  const groups = getDepartmentGroups(AppState.staff);
  const g = groups.find(x => x.key === gkey) || groups[0];
  if (!g) return null;
  const cast = g.key === 'cast';
  const need = Math.max(0, Math.ceil(Number(getDayReq(g.reqs, g.dailyReqs || {}, key, day))) || 0);
  const cellOf = (st) => ((AppState.shifts || {})[st.id] || {})[day] || '';
  const inNow = g.staff.filter(st => cellOf(st) === key);
  const capable = g.staff.filter(st => (st.allowedShifts || []).includes(key));
  const base = checkViolations(AppState.shifts);
  const people = [], wishOff = [], swaps = [], canNow = [];
  capable.forEach(st => {
    if (cellOf(st) === key) return;
    const cur = cellOf(st);
    const fx = ((AppState.fixedShifts || {})[st.id] || {})[day] || '';
    const rq = ((AppState.requests || {})[st.id] || {})[day] || '';
    const lines = [];
    let hard = false, swap = false;
    if (cur && isOff(cur)) {
      if (cur === '有') { lines.push(fx === '有' || rq === '有' ? '有給（希望・固定）' : '有給（設定の有給の日数を入れるため、生成がこの日にしました）'); hard = true; }
      else if (cur === '半') { lines.push('半休'); hard = true; }
      else if (isPublicOff(cur) && ((fx && isOff(fx)) || (rq && isOff(rq)))) {
        lines.push(fx && isOff(fx) && !(rq && isOff(rq)) ? offFixText(fx) : offWishText(rq || fx));
        hard = true; wishOff.push(st.name);
      } else if (isPublicOff(cur)) lines.push('公休（生成で休みにした日）');
      else if (cur === '余') lines.push('余（人が余った日の休み）');
      else { lines.push((OFF_TYPES[cur] && OFF_TYPES[cur].label) || cur); hard = true; }
    } else if (cur && isTraining(cur)) {
      // 名称に「研修」とあれば記号だけ（「研修に出ています（「研」（研修））」と重ねない）
      const tl = ((getShiftType(cur) || {}).label || '');
      lines.push(`研修に出ています（${tl.indexOf('研修') >= 0 ? `「${shiftSym(cur)}」` : shiftNameText(cur)}）`); hard = true; }
    else if (cur && isWork(cur)) {
      if (fx === cur || rq === cur) { lines.push(`${shiftNameText(cur)}に${fx === cur ? '固定しています' : '希望で決まっています'}`); hard = true; }
      else { lines.push(`${shiftNameText(cur)}に入っています。入れ替えれば空けられるかもしれません`); swap = true; swaps.push(st.name); }
    } else if (fx || rq) {
      const v = fx || rq;
      lines.push(isOff(v) ? (fx ? offFixText(v) : offWishText(v)) : `${shiftNameText(v)}に${fx ? '固定しています' : '希望で決まっています'}`);
      hard = true; if (isOff(v)) wishOff.push(st.name);
    } else lines.push('空いています');
    let r = { must: [], soft: [], effects: [] };
    if (!hard) r = _swReasons(st, key, day, _swFresh(base, _swSimulate(st, key, day, false)));
    const ok = !hard && !r.must.length;
    if (ok && !swap) canNow.push(st.name);
    people.push({ name: st.name, lines, must: r.must, soft: r.soft, effects: r.effects, hard, swap, ok });
  });
  // 担当を足せば入れられる人（その日に出勤していない・希望・固定・有給も無い人）
  const cands = [];
  let candNoSkill = 0;   // 空いているが、この日に要るスキル（v264）を持たない人（担当を足しても入れないので出さない）
  g.staff.forEach(st => {
    if ((st.allowedShifts || []).includes(key)) return;
    const cur = cellOf(st);
    if (cur && !(isPublicOff(cur) || cur === '余')) return;
    if (staffDayState(st, day) !== 'free') return;
    if (!hasDaySkill(st, key, day)) { candNoSkill++; return; }
    const r = _swReasons(st, key, day, _swFresh(base, _swSimulate(st, key, day, true)));
    cands.push({ name: st.name, cautions: r.must.concat(r.effects), soft: r.soft });
  });
  cands.sort((a, b) => a.cautions.length - b.cautions.length);
  const todo = [];
  if (cands.length) todo.push(`③で${shiftNameText(key)}を担当に足す（${cands.slice(0, 5).map(c => c.name + 'さん').join('・')}）`);
  if (wishOff.length) todo.push(`休みの希望を動かす（${wishOff.map(n => n + 'さん').join('・')}）`);
  if (swaps.length) todo.push(`ほかのシフトの人と入れ替える（${swaps.map(n => n + 'さん').join('・')}）`);
  if (canNow.length) todo.push(`手で入れるか、生成し直す（${canNow.map(n => n + 'さん').join('・')}）`);
  todo.push(`その日の必要人数を見直す（いま${need}人）`);
  return { day, key, gkey: g.key, cast, need, have: inNow.length, short: Math.max(0, need - inNow.length),
           inNow: inNow.map(st => st.name), capable: capable.length, people, cands: cands.slice(0, 5), candMore: Math.max(0, cands.length - 5),
           candNoSkill, daySkills: daySkillsFor(key, day), todo };
}
function _shortPanelEl() {
  let el = document.getElementById('shortPanel');
  if (el) return el;
  el = document.createElement('section');
  el.id = 'shortPanel';
  el.className = 'short-panel';
  el.setAttribute('role', 'region');
  el.setAttribute('aria-labelledby', 'shpTitle');
  el.hidden = true;
  el.innerHTML = `<div class="sp-head"><h3 id="shpTitle" tabindex="-1"></h3><button type="button" class="modal-close" id="shpClose" aria-label="理由の枠を閉じる">✕</button></div><div class="sp-body" id="shpBody"></div>`;
  document.body.appendChild(el);
  el.querySelector('#shpClose').addEventListener('click', () => closeShortPanel());
  return el;
}
function renderShortPanel() {
  if (!_shortPanel) return;
  if (_shortPanel.mode === 'band') { renderBandPanel(); return; }   // 帯の「余」「不足」から開いたとき（v267）
  const el = _shortPanelEl();
  const ex = AppState.generated ? explainShortage(_shortPanel.day, _shortPanel.key, _shortPanel.gkey) : null;
  const title = el.querySelector('#shpTitle'), body = el.querySelector('#shpBody');
  if (!ex) { title.textContent = '理由'; body.innerHTML = '<p>表がありません。</p>'; return; }
  const what = `${ex.day}日の${ex.cast ? 'キャストの' : ''}${shiftNameText(ex.key)}`;
  if (!ex.short) {
    title.textContent = `${what}は、いまは足りています。`;
    body.innerHTML = `<p class="hint">必要 ${ex.need}人・入っている人 ${ex.have}人です（表や設定が変わったので数え直しました）。</p>`;
    return;
  }
  title.textContent = `${what}が${ex.short}人足りません。`;
  const pl = ex.people.map(x => {
    const parts = x.lines.concat(x.must, x.effects);
    if (x.ok) parts.push(x.swap ? '入れ替えれば入れられます' : '入れられます（生成のときの都合で入っていません。手で入れるか、生成し直してください）');
    const softT = x.soft.length ? `<div class="hint">できれば避けたいこと：${escapeHtml(x.soft.join('・'))}</div>` : '';
    return `<li><b>${escapeHtml(x.name)}さん</b>：${escapeHtml(parts.join('。'))}${softT}</li>`;
  }).join('');
  const cl = ex.cands.map(c => `<li>${escapeHtml(`${c.name}さんは${ex.day}日が空いています。③で${shiftNameText(ex.key)}を担当に足せば入れられます`
      + (c.cautions.length ? `。ただし、${c.cautions.join('。')}` : ''))}</li>`).join('')
    + (ex.candMore ? `<li class="hint">ほか${ex.candMore}人</li>` : '')
    + (ex.candNoSkill ? `<li class="hint">${escapeHtml(`この日に要るスキル（${daySkillWords(ex.daySkills || [])}）を持たない人（${ex.candNoSkill}人）は、担当を足しても入れないので出していません`)}</li>` : '');
  body.innerHTML = `<p>${escapeHtml(`${shiftNameText(ex.key)}ができる人は${ex.capable}人います。`)}`
      + (ex.inNow.length ? `<span class="hint">（いま入っている人：${escapeHtml(ex.inNow.map(n => n + 'さん').join('・'))}）</span>` : '') + '</p>'
    + (pl ? `<ul class="sp-list">${pl}</ul>` : '<p class="hint">この日に入っていない、できる人はいません。</p>')
    + (cl ? `<h4>担当を足せば入れられる人</h4><ul class="sp-list">${cl}</ul>` : '')
    + `<h4>どうすれば</h4><ul class="sp-list">${ex.todo.map(t => `<li>${escapeHtml(t)}</li>`).join('')}</ul>`;
}
function openShortPanel(day, key, gkey, opener, goToCell) {
  _shortPanel = { day, key, gkey, opener: opener || null };
  const el = _shortPanelEl();
  el.hidden = false;
  document.body.classList.add('has-short-panel');
  renderShortPanel();
  if (goToCell) {
    const tab = document.querySelector('.tab[data-tab="result"]');
    if (tab && !tab.classList.contains('active')) tab.click();
    const inp = document.querySelector(`.summary-req-input[data-key="${CSS.escape(key)}"][data-day="${day}"][data-gkey="${CSS.escape(gkey)}"]`);
    const td = inp && inp.closest('td');
    if (td) {
      td.scrollIntoView({ block: 'center', inline: 'center' });
      const r = td.getBoundingClientRect(), limit = window.innerHeight - el.offsetHeight - 12;
      if (r.bottom > limit) window.scrollBy(0, r.bottom - limit);
      td.classList.remove('vio-flash'); void td.offsetWidth; td.classList.add('vio-flash');
      setTimeout(() => td.classList.remove('vio-flash'), 2400);
    }
  }
  const t = el.querySelector('#shpTitle'); if (t) t.focus({ preventScroll: true });
}
function closeShortPanel() {
  const el = document.getElementById('shortPanel');
  const op = _shortPanel && _shortPanel.opener;
  _shortPanel = null;
  if (el) el.hidden = true;
  document.body.classList.remove('has-short-panel');
  // 開いている間に帯や表が描き直されて押したボタンが作り直されたときは、同じボタンを探して戻す（v267）
  let back = op && op.isConnected ? op : null;
  if (!back && op && op.dataset) {
    const ds = op.dataset;
    back = ds.bandOpen ? document.querySelector(`[data-band-open="${CSS.escape(ds.bandOpen)}"]`)
      : (ds.swDay ? [...document.querySelectorAll(`[data-sw-day="${CSS.escape(ds.swDay)}"]`)].find(x => x.dataset.swKey === ds.swKey && x.dataset.swG === ds.swG && !!x.dataset.swGo === !!ds.swGo) : null);
  }
  if (back) back.focus({ preventScroll: true });
}
// ===== 余り・不足の内訳（v267） =====
// ⑥の帯の「余」「不足」を押すと、理由の枠と同じ下の枠に出す。いまの表の内訳は帯と同じ検査の違反から数え（画面で数え直さない）、
// 月の表（できることごとの余り・不足）は作る前の見込みと同じ部品で数える（optimizer の roleCapacityTable）。
const _rcOpen = new Set();   // 内訳を開いているまとめた行（部門:名前）。描き直しても開いたまま
function _rcDays(list, combined) {
  const f = x => combined && !x.union && x.keys && x.keys.length ? `${x.day}日（${x.keys.map(k => '「' + shiftSym(k) + '」').join('・')}）`
    : (x.union ? `${x.day}日（合わせて）` : (x.slot ? `${x.day}日（枠）` : `${x.day}日`));
  if (!list.length) return 'なし';
  const head = list.slice(0, 8).map(f).join('・');
  return list.length > 8 ? `${head} ほか${list.length - 8}日` : head;
}
const _rcDiff = (n) => n >= 0 ? `<span class="rc-plus">余り ${capNum(n)}</span>` : `<span class="rc-minus">不足 ${capNum(-n)}</span>`;
let _rcHelpOpen = false;   // 表の見方の折りたたみ。描き直しても開いたまま
let _rcDetailOpen = false;   // 「くわしい数を見る」の折りたたみ（v270）。描き直しても開いたまま
document.addEventListener('toggle', (e) => {
  if (!e.target || !e.target.matches) return;
  if (e.target.matches('details.rc-help')) _rcHelpOpen = e.target.open;
  if (e.target.matches('details.rc-detail')) _rcDetailOpen = e.target.open;
}, true);
/** 読みまちがえやすい行の一言。数の欄でなく行の名前の下に出す（v267 の直し: 数の欄では細く何行にも折り返していた） */
/** 削る日がある人の名前（2人まで。残りは「ほか◯人」） */
function _rcCutNames(who) {
  const l = (who || []).filter(w => w.name);
  if (!l.length) return '';
  return l.slice(0, 2).map(w => w.name + 'さん').join('・') + (l.length > 2 ? ` ほか${l.length - 2}人` : '');
}
function _rcWhy(x, total, skill) {
  const whys = [];
  // 削る日のある行は、だれの何を直せばよいかも書く（v267 の直し: 担当を増やす・休みの希望を動かす、の効かない案内しか出ていなかった）
  const fixCut = () => { const nm = _rcCutNames(x.cutWho); return `${nm ? nm + 'の' : ''}出勤の希望・固定を減らすか、公休数・有給を見直してください`; };
  if (skill && !x.need) {
    // 目標に届かない日のエラーの重さは、①の「ルールごとの強弱」の「スキル目標に不足」で決まる（v267 の直し: いつも「できれば」と書いていた）
    const lv = (typeof getRuleLevel === 'function') ? getRuleLevel('skill-short') : 'should';
    whys.push(lv === 'off' ? '最低ラインはありません。目標に届かなくてもエラーにはなりません'
      : `最低ラインはありません。目標に届かない日は「${lv === 'must' ? '絶対' : 'できれば'}」のエラーになります`);
  } else if (x.cut > 0) {
    whys.push(total
      ? `必要人数を超えている、または必要の無いシフトに決まっている出勤があり、希望・固定のとおりにすると、休み・有給を${capNum(x.cut)}日削ることになります。${fixCut()}`
      // スキルの行の削る日は、上の部門の表の行（役の行か全体の行）でも同じ日を数えている。足して倍に読まれないように添える（v268）
      : `希望・固定のとおりにすると、休み・有給を${capNum(x.cut)}日削って埋めることになります${skill ? '（上の部門の表の行と同じ日です）' : ''}。${fixCut()}`);
  }
  // ①で「スキル不足」を OFF にしていると、最低ラインに足りなくてもシフト表ではエラーにならない（表の数は変えない。v268）
  if (skill && x.need && typeof getRuleLevel === 'function' && getRuleLevel('skill-late') === 'off')
    whys.push(`①で「${getViolationLabel('skill-late')}」を OFF にしているので、最低人数に足りなくてもシフト表ではエラーになりません`);
  if (total && x.diff >= 0 && x.short.length) {
    const ds = x.short.map(y => y.day + '日');
    whys.push(`月の合計では足りますが、${ds.slice(0, 3).join('・')}${ds.length > 3 ? ` ほか${ds.length - 3}日` : ''}は足りません`);
  }
  return whys.map(w => `<span class="rc-why">${escapeHtml(w)}</span>`).join('');
}
/** まとめた行の名前: 責任者（「早責」・「遅責」）。まとめていない行: 「早」（早番） */
function _rcRowLabel(r) {
  return r.name ? `${r.name}（${r.keys.map(k => '「' + shiftSym(k) + '」').join('・')}）` : shiftNameText(r.keys[0]);
}
/** できることごとの余り・不足の表（この月の見込み）。⑤の実現性チェックと⑥の内訳の枠で使う */
function renderRoleCapacityHtml(pre) {
  if (typeof roleCapacityTable !== 'function') return '';
  const t = pre || roleCapacityTable();
  if (!t.groups.length) return '';
  const multi = t.groups.length > 1;
  const lb = (typeof analyzeLowerBound === 'function') ? analyzeLowerBound({ noFix: true }) : { reasons: [] };
  // 「余り・不足」は行の名前のすぐ右（v267 の直し: スマホの幅では画面の外から始まり、横に送ると名前の横で数が半分切れていた）
  const head = '<thead><tr><th rowspan="2" scope="col">できること</th><th colspan="4" scope="colgroup" class="rc-unit">数は、1人が1日入る分＝1</th><th rowspan="2" scope="col">足りない日</th></tr>'
    + '<tr><th scope="col">余り・不足</th><th scope="col">必要</th><th scope="col">出られる</th><th scope="col">埋められる</th></tr></thead>';
  const name = (label, btn, why) => `<th scope="row"><span class="rc-name">${label}</span>${btn || ''}${why}</th>`;
  const cells = (x) => `<td class="rc-diff">${_rcDiff(x.diff)}</td><td>${capNum(x.need)}</td><td>${capNum(x.avail)}</td><td>${capNum(x.fill)}</td>`;
  let html = '';
  t.groups.forEach(g => {
    const rows = [];
    const tot = g.total;
    rows.push(`<tr class="rc-total"${tot.forcedExcess > 0 ? ` title="${escapeHtml(`必要には、必要人数を超えて希望・固定で決まっている出勤 ${capNum(tot.forcedExcess)}コマ（${tot.forcedText}）を含みます`)}"` : ''}>`
      + name('全体（どのシフトでも）', '', _rcWhy(tot, true, false)) + `<td class="rc-diff">${_rcDiff(tot.diff)}</td><td>${capNum(tot.need)}</td><td>${capNum(tot.avail)}</td>`
      + `<td class="rc-na" title="全体の行は、人の数と日数の合計だけで比べます">―</td><td>${escapeHtml(_rcDays(tot.short, false))}</td></tr>`);
    g.rows.forEach(r => {
      const id = `${g.key}:${r.name || r.keys[0]}`;
      const open = _rcOpen.has(id);
      const btn = r.sub ? ` <button type="button" class="btn btn-ghost rc-more calc-view-only" data-rc-toggle="${escapeHtml(id)}" aria-expanded="${open}">${open ? '内訳を閉じる' : '内訳'}</button>` : '';
      rows.push(`<tr${r.sub ? ' class="rc-group"' : ''}>${name(escapeHtml(_rcRowLabel(r)), btn, _rcWhy(r, false, false))}${cells(r)}<td>${escapeHtml(_rcDays(r.short, !!r.sub))}</td></tr>`);
      (r.sub || []).forEach(u => rows.push(`<tr class="rc-sub" data-rc-of="${escapeHtml(id)}"${open ? '' : ' hidden'}>${name(escapeHtml(shiftNameText(u.keys[0])), '', _rcWhy(u, false, false))}${cells(u)}<td>${escapeHtml(_rcDays(u.short, false))}</td></tr>`));
    });
    html += (multi ? `<h5 class="rc-dept">${escapeHtml(g.label)}</h5>` : '') + `<div class="rc-scroll"><table class="rc-table">${head}<tbody>${rows.join('')}</tbody></table></div>`;
  });
  if (t.skills.length) {
    // 最低ラインが無い（目標だけの）スキルは、埋められる・余り不足の代わりに「最低ラインなし」（v267 の直し: 出られる0・余り0 で、
    // だれも持っていないように見えた）
    const rows = t.skills.map(k => `<tr>${name(escapeHtml(`${k.band === 'early' ? '早番' : '遅番'}の「${k.name}」`), '', _rcWhy(k, false, true))}`
      + (k.need ? `<td class="rc-diff">${_rcDiff(k.diff)}</td>` : '<td class="rc-diff"><span class="rc-plus">最低ラインなし</span></td>')
      + `<td>${capNum(k.need)}${k.target !== k.need ? `<span class="hint">（目標 ${capNum(k.target)}）</span>` : ''}</td><td>${capNum(k.avail)}</td>`
      + (k.need ? `<td>${capNum(k.fill)}</td>` : '<td class="rc-na">―</td>')
      + `<td>${escapeHtml(_rcDays(k.short, false))}</td></tr>`);
    html += `<h5 class="rc-dept">スキル${multi ? '（社員とキャストを合わせて数えます）' : ''}</h5><div class="rc-scroll"><table class="rc-table">${head}<tbody>${rows.join('')}</tbody></table></div>`;
  }
  // 作る前の見込みの「6連勤を避けると足りない期間」（役ごと）も、同じ文で添える
  const comp = (lb.reasons || []).filter(x => x.kind === 'comp-days');
  const roleShort = t.groups.some(g => g.rows.some(r => r.diff < 0 || (r.sub || []).some(u => u.diff < 0))) || t.skills.some(k => k.diff < 0);
  const shortTot = t.groups.filter(g => g.total.diff < 0);
  const forced = shortTot.filter(g => g.total.forcedExcess > 0).map(g => `${multi ? g.label + '：' : ''}${capNum(g.total.forcedExcess)}コマ（${g.total.forcedText}）`);
  const rule = '①基本設定の「詳しい設定」の中の「必要人数のルール」';
  // 休み・有給を削る日のある行（担当を増やしても、休みの希望を動かしても減らない。v267 の直し）
  const anyCut = t.groups.some(g => g.total.cut > 0 || g.rows.some(r => r.cut > 0)) || t.skills.some(k => k.cut > 0);
  // 役ごと・スキルごとの短い表で「足りません」と出る行か（下の status と同じ決め方）
  const isShortRow = (x) => !(x.need === 0 && x.target != null) && (x.short.length > 0 || x.diff < 0);
  const skillShort = t.skills.some(isShortRow);   // スキルは店全体で数えるので、どの部門の箱にも添える
  // v270: いちばん上に人手の合計（全体の行）を大きく、役ごと・スキルごとは「足りています／◯日に足りません」だけを出す。
  // 数（必要・出られる・埋められる・余り不足・削る日）は「くわしい数を見る」の中に、前の表のまま入れる（数そのものは変えない）
  const sumHtml = t.groups.map(g => {
    const x = g.total;
    const big = x.diff >= 0 ? `<span class="rc-plus">余り ${capNum(x.diff)}人日</span>` : `<span class="rc-minus">不足 ${capNum(-x.diff)}人日</span>`;
    // 余りの月でも、休み・有給を削る人がいる・足りない役がある月は「全員が予定どおり休んでも」と言わない（v270 の直し: 同じ箱の中で
    // 「休み・有給を3日削る」と食い違い、余っている人で足りない役を埋められるように読めた）。削る日数は、上の行（全体の行と
    // 部門の表の行）を足したもの（スキルの行の削る日は、上の行と同じ日なので足さない）
    const cutN = x.cut + g.rows.reduce((a, r) => a + (r.cut || 0), 0);
    const roleShortG = g.rows.some(isShortRow);
    const buts = [];
    if (x.diff >= 0 && cutN > 0) buts.push(`ただし、希望・固定のとおりにすると、休み・有給を合わせて${capNum(cutN)}日削ることになります（だれの何日かは、下に出ています）。`);
    if (x.diff >= 0 && (roleShortG || skillShort)) {
      const what = roleShortG && skillShort ? '役とスキル' : (roleShortG ? '役' : 'スキル');
      // 部門が2つの月は、下の表のどの見出しの行かも書く（スキルは店全体の見出し）
      const where = multi ? [roleShortG ? `「${g.label}」` : '', skillShort ? '「スキル」' : ''].filter(Boolean).join('と') + 'の' : '';
      buts.push(`${buts.length ? 'また' : 'ただし'}、足りない${what}があります（下の表の${where}「足りません」）。できる人を当てはめても埋まらないので、この余りでは埋められません（余っているのは、それができない人や、その日に出られない人の日です）。`);
    }
    const say = x.diff < 0 ? `全員が予定どおり休むと、月に${capNum(-x.diff)}人日足りません。（1人が1日出る分＝1人日。だれが何をできるかは見ずに、人の数と日数の合計で比べた数です）`
      : (buts.length ? `人の数と日数の合計では、月に${capNum(x.diff)}人日あまります。（1人が1日出る分＝1人日。だれが何をできるかは見ていません）`
        : `全員が予定どおり休んでも、月に${capNum(x.diff)}人日あまります。（1人が1日出る分＝1人日。だれが何をできるかは見ずに、人の数と日数の合計で比べた数です）`);
    return `<div class="rc-sum">${multi ? `<span class="rc-sum-dept">${escapeHtml(g.label)}</span>` : ''}<span class="rc-sum-big">${big}</span>`
      + `<span class="rc-sum-say">${escapeHtml(say)}</span>${buts.map(s => `<span class="rc-sum-but">${escapeHtml(s)}</span>`).join('')}${_rcWhy(x, true, false)}</div>`;
  }).join('');
  const status = (x) => {
    if (x.need === 0 && x.target != null) return '<span class="rc-ok">最低ラインなし</span>';
    if (x.short.length) return `<span class="rc-minus">${escapeHtml(_rcDays(x.short, !!x.sub))}に足りません</span>`;
    if (x.diff < 0) return `<span class="rc-minus">月の合計で${capNum(-x.diff)}人日足りません</span>`;
    return '<span class="rc-ok">足りています</span>';
  };
  const brief = [];
  t.groups.forEach(g => {
    if (multi) brief.push(`<tr class="rc-bdept"><th scope="rowgroup" colspan="3">${escapeHtml(g.label)}</th></tr>`);
    g.rows.forEach(r => brief.push(`<tr><th scope="row"><span class="rc-name">${escapeHtml(_rcRowLabel(r))}</span>${_rcWhy(r, false, false)}</th>`
      + `<td class="rc-st">${status(r)}</td><td class="rc-ppl">できる人 ${r.people}人</td></tr>`));
  });
  if (t.skills.length) {
    if (multi || t.groups.length) brief.push(`<tr class="rc-bdept"><th scope="rowgroup" colspan="3">スキル${multi ? '（社員とキャストを合わせて数えます）' : ''}</th></tr>`);
    t.skills.forEach(k => brief.push(`<tr><th scope="row"><span class="rc-name">${escapeHtml(`${k.band === 'early' ? '早番' : '遅番'}の「${k.name}」`)}</span>${_rcWhy(k, false, true)}</th>`
      + `<td class="rc-st">${status(k)}</td><td class="rc-ppl" title="その時間帯に入れる人">持っている人 ${k.people}人</td></tr>`));
  }
  return `<div class="rc-wrap"><h4>できることごとの余り・不足（この月の見込み）</h4>`
    + `<h5 class="rc-dept">人手の合計（人の数と日数で見た余り・不足）</h5>${sumHtml}`
    + `<h5 class="rc-dept">役ごと・スキルごとに足りるか</h5>`
    + `<div class="rc-scroll"><table class="rc-table rc-brief"><tbody>${brief.join('')}</tbody></table></div>`
    + `<p class="rc-note">同じ人がいくつもの役に入れるので、役ごとの数は足し算しません（人の数と日数の合計は、上の「人手の合計」で見ます。合計が余っていても、「足りません」の行は埋められません）。`
    + (t.groups.some(g => g.total.diff < 0) ? '人手の合計が足りないときは、役ごとに「足りています」と出ていても、全部の役を同時には埋められません。' : '') + '</p>'
    + (roleShort ? `<p class="rc-todo"><b>不足の行があるときは</b>、次のどれかをします：その役を担当できる人を増やす（③スタッフ管理の「担当シフト」。スキルの行は「スキル」）・足りない日の休みの希望や有給を動かす（④希望休入力）・必要人数を見直す（②シフト種別、${rule}）。</p>` : '')
    + (anyCut ? `<p class="rc-todo"><b>「休み・有給を◯日削って」と出ている行は</b>、その人の出勤の希望・固定が、その人の出られる日数（公休・有給の予定と研修の日を引いた日数）より多い分です。担当を増やしても、休みの希望を動かしても減りません。行の名前の下に出ている人の出勤の希望・固定を減らす（④希望休入力。固定は⑥シフト表）か、その人の公休数・有給の日数を見直します（③スタッフ管理の「公休数（月の休み数）」「有給（月の有給数）」）。</p>` : '')
    + (shortTot.length ? `<p class="rc-todo"><b>全体の行が不足のときは</b>、人の数と日数の合計が足りません。担当を増やしたり、休みの希望を別の日へ動かしたりしても、この数は変わりません。必要人数を見直す（②シフト種別、${rule}）か、公休数・有給の日数を見直します（③スタッフ管理の「公休数（月の休み数）」「有給（月の有給数）」）。`
      + (forced.length ? `必要には、必要人数を超えて希望・固定で決まっている出勤（${escapeHtml(forced.join('、'))}）が入っています。その希望・固定を見直すと、不足が減ります。` : '') + '</p>' : '')
    + `<details class="rc-detail"${_rcDetailOpen ? ' open' : ''}><summary class="calc-view-only">くわしい数を見る（必要・出られる・埋められる・余り・不足・足りない日）</summary>`
    + html
    + (comp.length ? `<p class="hint">6連勤を作らずに出せる日数で見ると、次の期間も足りません（作る前の見込みと同じ）：</p><ul class="sp-list rc-comp">${comp.slice(0, 8).map(x => `<li>${escapeHtml(x.text)}</li>`).join('')}${comp.length > 8 ? `<li class="hint">ほか${comp.length - 8}件</li>` : ''}</ul>` : '')
    + `<details class="rc-help"${_rcHelpOpen ? ' open' : ''}><summary class="calc-view-only">表の見方（数の意味と、不足が多く出るわけ）</summary>`
    + `<p class="hint">必要：その役に、この月に入る人の数の合計です（スキルは最低ラインの合計）。出られる：その役ができる人が、この月に出られる日数の合計です（公休の予定・有給・研修・休みの希望と、ほかの役や、その役が要らない日、必要人数より多く決まっている日の出勤を引き、その役が要る日に入れる日数までにしています）。スキルの行は、その時間帯に希望・固定で入っている保有者を、シフト表のエラーと同じく、必要人数を超えていても数えます。ただし、研修や人数に数えないシフトに入っている保有者は数えません（シフト表のエラー・生成と同じ数え方です）。目標だけの日も数えます。埋められる：その役が要る日に、できる人を1人1日1つずつ当てはめてみて、埋まる数です。1人が埋めるのは、その人の出られる日数までです（希望・固定で決まっている人は先に入れますが、その人の出られる日数の中でだけ数えます）。余り・不足：休み・有給を削らずに全部埋まれば「余り」（出られる − 必要。0より小さければ0）、埋まらない所があれば「不足」（必要 − 埋められる）です。</p>`
    + `<p class="hint">不足が「必要 − 出られる」より多くなるのは、足りない枠が、だれも入れない日にあったり、出られる人が同じ日に重なっていたりするときです。たとえば、ある1日にしか入れない人が2人いても、その日に要るのが1人なら、入れるのは1人だけです。希望・固定で、その人の出られる日数より多く出勤が決まっているときも、超えた分は埋められるに数えず、不足に残します（予定どおり休みと有給を取らせると足りないため。シフト表の帯の「不足」と同じ考え方です）。その行の名前の下に、休み・有給を何日削ることになるかと、だれの希望・固定かが出ます。</p>`
    + `<p class="hint">休み・有給を削る日数は、1人ずつ「決まった出勤の日数 − 出られる日数」です。どの日を削るかは、人員不足を防ぐ日（役の枠を埋める日。同じ日・同じシフトに必要人数より多く決まっているときは、出られる日数に余裕のある人の日を先に、枠を埋める日とします）を先に残し、次にスキルの最低ラインを埋める日（埋めるスキルが多い日から）を残し、同じなら日付の早い日を残して決めます。同じ日・同じシフトに必要人数より多く決まっているときは、削る日に当たらない人で先に枠を埋めます（スキルの最低ラインも同じ）。上の行（部門の表の行と全体の行。まとめた行の内訳の行と、スキルの表は入れません）の削る日を足すと、その部門で削る日数の合計になります（どの役の枠も埋めない日は、全体の行に出します。スキルの最低ラインだけを埋める日のときは、スキルの行にも同じ日が出ることがあります（その最低ラインを、ほかの削らない保有者が埋めるときは出ません））。スキルの行の削る日は、上の行でも同じ日を数えているので、足しません。</p>`
    + `<p class="hint">全体の行は、だれが何をできるかを見ずに、人の数と日数の合計だけで比べます（AI診断レポートの「人手が◯人日 足りません」と同じ数え方）。足りない日があるときは「月の合計では足りますが、…は足りません」と添えます。</p>`
    + `<p class="hint">足りない日：その日に出られる「できる人」が必要より少ない日です（「合わせて」は、まとめた役のどれにも1人ずつ入れきれない日、「枠」は、できる人はいても入れる枠が足りない日）。足りない日が「なし」でも、月全体で出られる日数が足りないときや、休み・有給を削る日があるときは不足になります。</p>`
    + `<p class="rc-note">同じ人がいくつもの役をできるので、出られる日数は役どうしで取り合いになります。行ごとに見て足りていても、全部の役を同時に埋められるとは限りません。</p>`
    + '</details></details></div>';
}
/** いまの表の「不足」の内訳（帯と同じ検査の違反から）。人員不足は役ごと、休み・有給は全体、スキルは別の行 */
function bandBreakdown(pre) {
  const vios = AppState.violations || [];
  const sh = shortageOfViolations(vios);
  const items = shortageItems(vios);
  const groups = getDepartmentGroups(AppState.staff);
  // 人員不足を役（まとめた行）ごとに
  const roles = new Map();
  items.filter(x => x.kind === 'under').forEach(x => {
    const nm = roleRowName(x.role);
    const id = (x.cast ? 'cast:' : 'main:') + (nm || x.role);
    if (!roles.has(id)) roles.set(id, { label: (x.cast ? 'キャストの' : '') + (nm || shiftNameText(x.role)), combined: !!nm, n: 0, days: [] });
    const r = roles.get(id); r.n += x.n; r.days.push(x);
  });
  // 同じ日の役（まとめた行の早責・遅責など）は1つにまとめ、「ほか◯日」は日の数で数える（v267 の直し。件の数を「日」と書いていた）
  const underList = [...roles.values()].sort((a, b) => b.n - a.n).map(r => {
    const byDay = new Map();
    r.days.forEach(x => { if (!byDay.has(x.day)) byDay.set(x.day, []); byDay.get(x.day).push(x); });
    const ds = [...byDay.keys()].sort((a, b) => a - b).map(d => {
      const xs = byDay.get(d);
      return r.combined ? `${d}日の${xs.map(x => `「${shiftSym(x.role)}」${x.n > 1 ? `（${x.n}人）` : ''}`).join('と')}`
        : `${d}日${xs[0].n > 1 ? `（${xs[0].n}人）` : ''}`;
    });
    return `${r.label} ${r.n}コマ（${ds.slice(0, 8).join('・')}${ds.length > 8 ? ` ほか${ds.length - 8}日` : ''}）`;
  });
  // スキル（不足の数には入れない）
  const sk = new Map();
  vios.filter(v => (v.type === 'skill-late' || v.type === 'skill-short') && v.skill).forEach(v => {
    const id = v.type + '|' + v.band + '|' + v.skill;
    if (!sk.has(id)) sk.set(id, { v, days: [] });
    const want = v.type === 'skill-late' ? v.min : v.need;
    sk.get(id).days.push({ day: v.day, n: Math.max(1, (want || 0) - (v.have || 0)), want: want || 0 });
  });
  const skillList = [...sk.values()].map(({ v, days }) => {
    const nm = `${v.band === 'early' ? '早番' : '遅番'}の「${v.skill}」`;
    days.sort((a, b) => a.day - b.day);
    const same = days.every(x => x.n === days[0].n);
    const ds = same ? days.map(x => `${x.day}日`) : days.map(x => `${x.day}日（${x.n}人）`);
    const dt = `${ds.slice(0, 8).join('・')}${ds.length > 8 ? ` ほか${ds.length - 8}日` : ''}`;
    // 最低・目標は日別の上書きで日ごとに違うことがある（v267 の直し: 最初の違反の数だけを出していた）
    const lo = Math.min(...days.map(x => x.want)), hi = Math.max(...days.map(x => x.want));
    const wt = lo === hi ? `${lo}人` : `${lo}〜${hi}人`;
    return v.type === 'skill-late'
      ? `${nm}が${dt}に${same ? `${days[0].n}人${days.length > 1 ? 'ずつ' : ''}` : ''}足りません（最低${wt}）`
      : `${nm}が${dt}に目標まで${same ? `${days[0].n}人${days.length > 1 ? 'ずつ' : ''}` : ''}足りません（目標${wt}。できれば）`;
  });
  // 余: 余のマスの人ができること（1人がいくつもできるので、足すと余の数より多くなる）
  const t = pre || ((typeof roleCapacityTable === 'function') ? roleCapacityTable() : { groups: [], skills: [] });
  const sur = (typeof listSurplusCells === 'function') ? listSurplusCells() : [];
  const surBy = new Map();
  const gOf = id => groups.find(g => g.staff.some(s => s.id === id));
  sur.forEach(c => {
    const s = (AppState.staff || []).find(x => x.id === c.id); if (!s) return;
    const g = gOf(s.id); const tg = g && t.groups.find(x => x.key === g.key);
    const pre = (g && g.key === 'cast' && groups.length > 1) ? 'キャストの' : '';
    ((tg && tg.rows) || []).forEach(r => {
      if (!(s.allowedShifts || []).some(k => r.keys.includes(k))) return;
      const lab = pre + (r.name || shiftNameText(r.keys[0]));
      surBy.set(lab, (surBy.get(lab) || 0) + 1);
    });
    t.skills.forEach(k => { if ((s.skills || []).includes(k.name)) { const lab = `${k.band === 'early' ? '早番' : '遅番'}の「${k.name}」`; surBy.set(lab, (surBy.get(lab) || 0) + 1); } });
  });
  return { sh, underList, skillList, sur: sur.length, surList: [...surBy.entries()].map(([k, n]) => `${k} ${n}`) };
}
function renderBandPanel() {
  const el = _shortPanelEl();
  const title = el.querySelector('#shpTitle'), body = el.querySelector('#shpBody');
  title.textContent = '余り・不足の内訳';
  if (!AppState.generated) { body.innerHTML = '<p>表がありません。</p>'; return; }
  const tbl = (typeof roleCapacityTable === 'function') ? roleCapacityTable() : null;   // 1回だけ数えて、内訳と表の両方で使う
  const b = bandBreakdown(tbl);
  const parts = [];
  if (b.sh.total > 0) {
    parts.push(`<h4>いまの表の不足 ${b.sh.total}コマの内訳</h4><ul class="sp-list">`
      + (b.sh.under > 0 ? `<li>${escapeHtml(`人員不足 ${b.sh.under}コマ：${b.underList.join('・')}`)}</li>` : '')
      + (b.sh.off + b.sh.paid > 0 ? `<li>${escapeHtml(`休み・有給を削った出勤 ${b.sh.off + b.sh.paid}コマ：全体の人手（${[b.sh.off ? `公休 ${b.sh.off}日` : '', b.sh.paid ? `有給 ${b.sh.paid}日` : ''].filter(Boolean).join('・')}）`)}</li>` : '')
      + '</ul>');
  } else parts.push('<h4>いまの表の不足</h4><p>いまの表に、人手の不足はありません。</p>');
  if (b.skillList.length) parts.push(`<h4>スキル（不足の数には入っていません）</h4><ul class="sp-list">${b.skillList.map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul>`);
  parts.push(b.sur > 0
    ? `<h4>いまの表の余 ${b.sur}コマ</h4><p>${escapeHtml(`余の人ができること：${b.surList.join('・') || 'なし'}`)}</p><p class="hint">1人がいくつもできるので、足すと余の数より多くなります。</p>`
    : '<h4>いまの表の余</h4><p>いまの表に、余はありません。</p>');
  // 描き直しても、キーボードで止まっていた「内訳」ボタン・表の見方の見出しへ戻す（v267 の直し: body に戻っていた）
  const ae = document.activeElement;
  const keep = ae && body.contains(ae)
    ? (ae.dataset && ae.dataset.rcToggle ? `[data-rc-toggle="${CSS.escape(ae.dataset.rcToggle)}"]` : (ae.matches('details.rc-help > summary') ? 'details.rc-help > summary' : null))
    : null;
  body.innerHTML = parts.join('') + renderRoleCapacityHtml(tbl);
  if (keep) { const x = body.querySelector(keep); if (x) x.focus({ preventScroll: true }); }
}
function openBandPanel(opener) {
  _shortPanel = { mode: 'band', opener: opener || null };
  const el = _shortPanelEl();
  el.hidden = false;
  document.body.classList.add('has-short-panel');
  renderShortPanel();
  const t = el.querySelector('#shpTitle'); if (t) t.focus({ preventScroll: true });
}
if (typeof document !== 'undefined') {
  document.addEventListener('click', (e) => {
    const bo = e.target.closest && e.target.closest('[data-band-open]');
    if (bo) { openBandPanel(bo); return; }
    const tg = e.target.closest && e.target.closest('[data-rc-toggle]');
    if (tg) {
      const id = tg.dataset.rcToggle, open = tg.getAttribute('aria-expanded') !== 'true';
      if (open) _rcOpen.add(id); else _rcOpen.delete(id);
      const tb = tg.closest('tbody');
      if (tb) tb.querySelectorAll('tr[data-rc-of]').forEach(r => { if (r.dataset.rcOf === id) r.hidden = !open; });
      tg.setAttribute('aria-expanded', String(open)); tg.textContent = open ? '内訳を閉じる' : '内訳';
    }
  });
}

// 表・希望・設定が変わったら、帯の下の文と、開いている理由の枠を数え直す（古い理由を出したままにしない）
let _shortRefreshTimer = null;
function scheduleShortageRefresh() {
  if (_shortRefreshTimer) clearTimeout(_shortRefreshTimer);
  _shortRefreshTimer = setTimeout(() => { _shortRefreshTimer = null; renderShortageNote(); if (_shortPanel) renderShortPanel(); }, 250);
}
if (typeof document !== 'undefined') {
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('[data-sw-day]');
    if (b) { openShortPanel(parseInt(b.dataset.swDay), b.dataset.swKey, b.dataset.swG, b, !!b.dataset.swGo); return; }
    if (e.target.closest && e.target.closest('#snMore')) { _shortNoteAll = !_shortNoteAll; renderShortageNote(); }
  });
  // Esc は、小窓（.modal.show・.modal-overlay）が上に開いているときはその小窓に任せ、理由の枠は閉じない
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !_shortPanel) return;
    const modalOpen = !!document.querySelector('.modal.show')
      || [...document.querySelectorAll('.modal-overlay')].some(m => getComputedStyle(m).display !== 'none' && !m.hidden);
    if (!modalOpen) closeShortPanel();
  });
}

// ===== 線画のアイコンと、絵文字を使わない言葉（v251） =====
// アイコンは index.html の #iconSprite。3段階は crit=6連勤以上（四角）・must=絶対（丸）・soft=できれば（三角）。
// HTML を組み立てる文字列の中だけで使う（トースト・確認の文・title は文字だけなので言葉にする）。
function uiIcon(name) { return `<svg class="ic ic-${name}" aria-hidden="true"><use href="#i-${name}"/></svg>`; }
// 変えてはいけないファイル（optimizer.v6.js）の scoreSummary の文の印（⛔🚨🟡）を、画面では言葉にする
function levelWords(s) {
  return String(s == null ? '' : s)
    .replace(/⛔\s*コンプラ違反\s*/g, '6連勤以上 ').replace(/⛔\s*/g, '6連勤以上 ')
    .replace(/(🚨|🔴)\s*/gu, '絶対 ').replace(/🟡\s*/gu, 'できれば ');
}
function scoreSummaryText(r) { return levelWords(scoreSummary(r)); }
// optimizer.v6.js の見出しの絵文字（⛔🚨⚠️✅🔍🔴🟡 など。部門名のあとに入るものも）を外す。
// 見出しの前には段階のアイコンを別に付ける。矢印と ☆（希望休の記号）は残す
// optimizer.v6.js（変えてはいけない）の検査の文の先頭の印（🚨・⚠️・⛔ など）を1つだけ外す（v253）。
// 画面では、その違反の段階のアイコン（vioLevelOf）を前に付ける
function stripLeadMark(s) { return String(s == null ? '' : s).replace(/^\s*(?![\u2190-\u21FF\u2605\u2606])\p{Extended_Pictographic}\uFE0F?\s*/u, ''); }
function stripMarks(s) { return String(s == null ? '' : s).replace(/(?![\u2190-\u21FF\u2605\u2606])\p{Extended_Pictographic}\uFE0F?\s*/gu, ''); }
/** マスにある違反の段階（いちばん重いもの）: crit=6連勤以上 / must=絶対 / soft=できれば */
function vioLevelOf(list) {
  if (!list || !list.length) return '';
  if (list.some(v => v.type === 'consecutive' && v.compliance)) return 'crit';
  const must = (typeof isMustViolation === 'function') ? isMustViolation : (t => getRuleLevel(t) === 'must');
  return list.some(v => must(v.type)) ? 'must' : 'soft';
}

// ===== 全UI再構築（ロード後・リセット後など） =====
function refreshAllUI() {
  const $month     = document.getElementById('targetMonth');
  const $maxCons   = document.getElementById('maxConsecutive');
  const $forbidLE  = document.getElementById('forbidLateEarly');
  const $penaltySO = document.getElementById('penaltySingleOff');
  const $maxAtt    = document.getElementById('maxAttempts');
  const $replDays  = document.getElementById('replacementDays');
  const $renwDays  = document.getElementById('renewalDays');
  const $delvDays  = document.getElementById('deliveryDays');

  if ($month)     $month.value       = AppState.settings.targetMonth || '';
  if ($maxCons)   $maxCons.value     = AppState.settings.maxConsecutive;
  if ($forbidLE)  $forbidLE.checked  = AppState.settings.forbidLateEarly;
  if ($penaltySO) $penaltySO.checked = AppState.settings.penaltySingleOff;
  const $tiered0 = document.getElementById('tieredOptimize');
  if ($tiered0) $tiered0.checked = AppState.settings.tieredOptimize !== false;
  const $par0 = document.getElementById('parallelSolve');
  if ($par0) $par0.checked = AppState.settings.parallelSolve !== false;
  const $somu0 = document.getElementById('somuAutoSwap');
  if ($somu0) $somu0.checked = AppState.settings.somuAutoSwap !== false;
  if ($maxAtt)    $maxAtt.value      = AppState.settings.maxAttempts;
  const $pairRestR = document.getElementById('pairRestTarget');
  if ($pairRestR) $pairRestR.value   = AppState.settings.pairRestTarget || 0;
  const $bswR = document.getElementById('maxBandSwitch');
  if ($bswR) $bswR.value = bandSwitchCap();
  const $bswMsgR = document.getElementById('maxBandSwitchMsg');
  if ($bswMsgR) $bswMsgR.hidden = true;
  renderBandSwitchNote();
  if ($replDays) {
    $replDays.value = Object.keys(AppState.specialDays)
      .filter(d => AppState.specialDays[d] === 'replacement').join(',');
  }
  if ($renwDays) {
    $renwDays.value = Object.keys(AppState.specialDays)
      .filter(d => AppState.specialDays[d] === 'renewal').join(',');
  }
  if ($delvDays) {
    $delvDays.value = Object.keys(AppState.specialDays)
      .filter(d => AppState.specialDays[d] === 'delivery').join(',');
  }
  if (typeof renderReqRules === 'function') renderReqRules();
  const rp = document.getElementById('ruleLevelsPanel');
  if (rp && rp.style.display !== 'none') renderRuleLevels();

  // 画面の固定の文に入っているシフトの名前（data-sym-key）を、表示用の記号にする（v258）
  document.querySelectorAll('[data-sym-key]').forEach(el => { el.textContent = shiftSym(el.dataset.symKey); });

  renderRoleTable();
  // C8: スキル欄と、開いている日別必要人数のパネルも描き直す（読込・取り込み・リセットのあとに古い行が残り、
  // その行の入力が別のスキルや消えたスキルを書き換えていた）
  if (typeof renderSkillsPanel === 'function') renderSkillsPanel();
  const $dp = document.getElementById('dailyReqPanel');
  if ($dp && $dp.style.display !== 'none' && typeof renderDailyReqPanel === 'function') renderDailyReqPanel();
  renderStaffTable();
  renderShiftChips();
  renderCalendar();
  renderShiftLegend();
  renderResultTable();
  renderEventList();
  syncGenerateResult();   // A6: renderNextStep もこの中で呼ぶ

  const $numCand = document.getElementById('numCandidates');
  if ($numCand) $numCand.value = AppState.settings.numCandidates || 3;
}

// ===== ⑤ 生成の結果の文とレポート（A6・C1） =====
// 性質の違う2つを分けて扱う（C1。A6 は2つを同じ「表の鍵」で出し入れしていた）。
//  ・生成の結果の文（進み具合の欄の「完了！違反N件」・中止・失敗の文、案内の箱）は、その生成の表についての文。
//    書いたときの鍵（genTextKey: 表の鍵＋違反の種類ごとの件数）を data-gen-key に控え、いまの鍵と違えば隠し、
//    同じに戻れば（↩・↪）また出す（A6）。文を書く出口（完了・中止・失敗・「良くなかった」）のすべてで控える。
//  ・AI診断レポートは、いまの表の検査の結果。隠さずに、出ている間は表か違反が変わるたびに描き直す（syncReport）。
function genResultKey() {
  const st = AppState.settings || {};
  return JSON.stringify([st.targetMonth || '', _fpClean(AppState.shifts || {}),
    parseInt(st.ignoreVioBeforeDay) || 0, _fpClean(st.ruleLevels || {})]);
}
// C1: 生成の結果の文（進み具合の欄の文・案内の箱）の鍵。表の鍵に、違反の種類ごとの件数を足したもの。
// 表は同じで違反の件数だけ変わる操作（連休の上限・日ごとの必要人数など）のあと、古い件数の文を隠すため
function _vioTypeCounts(vs) {
  const o = {};
  (vs || []).forEach(v => { if (v) o[v.type] = (o[v.type] || 0) + 1; });
  return Object.keys(o).sort().map(k => k + ':' + o[k]).join(',');
}
function genTextKey() { return genResultKey() + '|' + _vioTypeCounts(AppState.violations); }
function _genKeyStale(el, key) { return !!(el && el.dataset.genKey && el.dataset.genKey !== key); }
// 文を書いた出口（完了・中止・失敗・「良くなかった」）で、その文がいまの表のものだと控える
function stampGenerateText() {
  const $area = document.getElementById('progressArea');
  if (!$area) return;
  $area.dataset.genKey = genTextKey(); delete $area.dataset.genHid;
}
// C1: AI診断レポートは、いまの表の検査の結果。何で描いたか（表・設定・違反の全文・記号・名前）を変数に控え、
// 出ている間は、それが変わるたびに描き直す（DOM の属性には入れない。大きく、名前も入るため）
let _reportDrawnKey = null;
function _reportKey() {
  return JSON.stringify([_fpClean(AppState.shifts || {}), AppState.settings || {}, AppState.violations || [],
    (AppState.shiftTypes || []).map(t => [t.key, t.sym || '']), (AppState.staff || []).map(s => [s.id, s.name])]);
}
function syncReport() {
  const $rep = document.getElementById('reportCard');
  if (!$rep) return;
  const made = !!(AppState.generated && Object.keys(AppState.shifts || {}).length);
  if (!made) { if ($rep.style.display !== 'none') $rep.style.display = 'none'; return; }   // 表が無いときだけ隠す
  if ($rep.style.display === 'none' || typeof _lastReportResult === 'undefined' || !_lastReportResult) return;   // ひとりでには開かない
  if (_reportKey() === _reportDrawnKey) return;
  const vs = AppState.violations || [];
  const r = Object.assign({}, _lastReportResult, { violations: vs, success: vs.length === 0, score: vs.length });
  // 「複数案の比較」の文は、その生成の表のときだけ出す（違う表に、生成のときの件数を出さない）
  if (r.candidateKey !== genResultKey()) { delete r.candidateSummary; delete r.candidateKey; }
  renderReport(r);
}
// C1: データを入れ替えたあと（読込・取り込み・リセット・月の片付け）、合わなくなった生成の結果の文・案内・
// 妥協なしで再計算だけの箱・レポートを捨てる
function discardGenerateResult() {
  if (typeof document === 'undefined') return;
  const $area = document.getElementById('progressArea');
  if ($area) { $area.style.display = 'none'; delete $area.dataset.genKey; delete $area.dataset.genHid; }
  const $text = document.getElementById('progressText');
  if ($text) $text.textContent = '';
  ['optimalityNotice', 'genStaleDeep'].forEach(id => { const el = document.getElementById(id); if (el) el.remove(); });
  const $rep = document.getElementById('reportCard');
  if ($rep) $rep.style.display = 'none';
  if (typeof _lastReportResult !== 'undefined') _lastReportResult = null;
  _reportDrawnKey = null;
  if (typeof _fixPlanNote !== 'undefined') _fixPlanNote = null;
  if (typeof clearTightAlerts === 'function') clearTightAlerts();   // 人手がきつくなる日の知らせも捨てる（前のデータの変更の話のため。v272）
  if (typeof clearRuleLevelNotice === 'function') clearRuleLevelNotice();   // ルールの強弱を変えた知らせも（v277）
  if (typeof renderSetDiffNotes === 'function') renderSetDiffNotes();
}
function syncGenerateResult() {
  if (typeof document === 'undefined') return;
  const key = genTextKey();
  const toggle = (el) => {
    if (!el || !el.dataset.genKey) return;
    if (_genKeyStale(el, key)) {
      if (el.style.display !== 'none') { el.style.display = 'none'; el.dataset.genHid = '1'; }
    } else if (el.dataset.genHid === '1') { el.style.display = ''; delete el.dataset.genHid; }
  };
  const $rep = document.getElementById('reportCard');
  const $area = document.getElementById('progressArea');
  const $note = document.getElementById('optimalityNotice');
  if ($area && (typeof calcBusy !== 'function' || !calcBusy())) toggle($area);
  toggle($note);
  // レポートは隠さず、いまの表と違反で描き直す（表の描き直しの finally から呼ばれるので、ここで止めない）
  try { syncReport(); } catch (e) { console.warn('[report]', e); }
  // 表が変わっていても「⏳ 妥協なしで再計算」のボタンだけは残す（利用者の判断）
  let $stub = document.getElementById('genStaleDeep');
  const deep = $note && $note.querySelector('#btnDeepOptimize');
  const needStub = !!(deep && _genKeyStale($note, key));
  if (needStub && !$stub && $rep && $rep.parentNode) {
    $stub = document.createElement('div');
    $stub.id = 'genStaleDeep'; $stub.className = 'card';
    $stub.innerHTML = '<div class="hint">表が生成したときから変わっているので、生成の結果の文を隠しています。</div>'
      + '<button class="btn btn-primary" style="margin-top:8px">' + uiIcon('recalc') + '妥協なしで再計算（早期停止を無効・最大約11分）</button>';
    $stub.querySelector('button').addEventListener('click', () => {
      const b = document.getElementById('btnDeepOptimize'); if (b) b.click();
    });
    $rep.parentNode.insertBefore($stub, $rep);
  }
  if ($stub) $stub.style.display = needStub ? '' : 'none';
  if (typeof renderNextStep === 'function') renderNextStep();
}

// ===== タブ切り替え =====
function setupTabs() {
  // .nav-link（マニュアルなど外部ページへのリンク）はタブ切替の対象外
  document.querySelectorAll('.tab:not(.nav-link)').forEach(tab => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.tab;
      document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
      tab.classList.add('active');
      document.getElementById('panel-' + target).classList.add('active');

      if (target === 'roles')    renderRoleTable();
      if (target === 'staff')    renderStaffTable();
      if (target === 'calendar') { renderShiftChips(); renderCalendar(); }
      if (target === 'result')   { renderShiftLegend(); renderResultTable(); }
      if (target === 'generate') syncGenerateResult();
    });
  });
}

// 検査の決まり（①の設定・ルールの強弱・必要人数・スキル・シフト種別）を変えたあと、いまの表のエラーを数え直して
// 描き直す。表そのものは作り直さない（変えた決まりで表を作るには、生成し直す）。
// 以前は保存するだけで、⑥の帯・マスの印・⑤の一覧が前の決まりの文のまま残っていた（スキルを「早番」に
// 変えても「遅番に「営業」…」と出たまま。ルールチェックを押すまで直らなかった）。
function recheckAfterRuleChange(opts) {
  if (AppState.generated && AppState.shifts && Object.keys(AppState.shifts).length && typeof checkViolations === 'function') {
    try { AppState.violations = checkViolations(AppState.shifts); } catch (e) { console.warn('recheck', e); }
  }
  if (typeof renderResultTable === 'function') renderResultTable();
  // 開いている②の日別必要人数の表も描き直す（ルール・既定の人数で、出す数が変わるため）。
  // その表の欄から呼ばれたときは描き直さない（入力中の欄が作り直されて、次の欄へ移れなくなる）
  if (!(opts && opts.fromDailyPanel)) refreshDailyReqPanelIfOpen();
}
function refreshDailyReqPanelIfOpen() {
  const $dp = document.getElementById('dailyReqPanel');
  if ($dp && $dp.style.display !== 'none' && typeof renderDailyReqPanel === 'function') renderDailyReqPanel();
}

// ── ①「早遅の切り替え回数（上限）」（v275） ──
// 生成（milp-core）と検査（optimizer の band-switch）は前から settings.maxBandSwitch（既定2）を使っていたが、
// 画面に入れる欄が無く、利用者は上限を変えられなかった。生成・検査の数え方はそのまま。
// 出す数は、生成・検査と同じ読み方（parseInt。だめなら0）
function bandSwitchCap() {
  const v = AppState.settings.maxBandSwitch;
  return Math.max(0, parseInt(v != null ? v : 2, 10) || 0);
}
// 「ルールごとの強弱」で「早遅の切り替え回数」が OFF のとき、欄だけ変えても何も変わらないことを、欄の下に出す
function renderBandSwitchNote() {
  const el = document.getElementById('maxBandSwitchNote');
  if (!el || typeof getRuleLevel !== 'function') return;
  const off = getRuleLevel('band-switch') === 'off';
  if (el.hidden === !off) return;
  el.hidden = !off;
  el.textContent = off ? 'いまは「詳しい設定」→「ルールごとの強弱（ON/OFF）」で「早遅の切り替え回数」が「OFF（使わない）」なので、' +
    'この回数は、表を作るときにも、エラーを数えるときにも使われません。使うときは、そこで「できれば」か「絶対」にしてください。' : '';
}
function setupBandSwitchField() {
  const $el = document.getElementById('maxBandSwitch');
  if (!$el) return;
  const $msg = document.getElementById('maxBandSwitchMsg');
  $el.value = bandSwitchCap();
  renderBandSwitchNote();
  $el.addEventListener('change', () => {
    const cur = bandSwitchCap();
    if (typeof calcBusy === 'function' && calcBusy()) { $el.value = cur; calcBusyToast(); return; }
    const raw = String($el.value == null ? '' : $el.value).trim();
    // 0〜10 の整数だけ。だめな値は理由を出して、元の値に戻す
    let why = '';
    if ($el.validity && $el.validity.badInput) why = '数でない字が入っています';
    else if (raw === '') why = '空のままにはできません';
    else if (!/^-?\d+(\.0+)?$/.test(raw)) why = '回数は、0、1、2…のような整数で入れてください';   // 「2.0」は2として使う
    else if (+raw < 0 || +raw > 10) why = '0〜10回の間で入れてください';
    if (why) {
      $el.value = cur;
      if ($msg) {
        $msg.textContent = `入れた数は使えません（${why}）。もとの ${cur}回 に戻しました。`;
        $msg.hidden = false;
      }
      return;
    }
    const v = parseInt(raw, 10);
    $el.value = v;
    if ($msg) $msg.hidden = true;
    if (v === cur) return;
    AppState.settings.maxBandSwitch = v;
    autoSave(); recheckAfterRuleChange();
    // 「ルールごとの強弱」の説明にも、いまの回数を出している
    const rp = document.getElementById('ruleLevelsPanel');
    if (rp && rp.style.display !== 'none') renderRuleLevels();
    toast(`「早遅の切り替え回数（上限）」を ${v}回 にしました。` + (getRuleLevel('band-switch') === 'off'
      ? 'いまは「早遅の切り替え回数」が「OFF（使わない）」なので、表にもエラーにも使われません。'
      : `1人・1か月に ${v}回 を超える切り替えは「早遅の切り替え回数」のエラーになります。`), 'info', 6000);
  });
}

// ===== ① 基本設定 =====
function setupSettingsPanel() {
  const $month     = document.getElementById('targetMonth');
  const $maxCons   = document.getElementById('maxConsecutive');
  const $forbidLE  = document.getElementById('forbidLateEarly');
  const $penaltySO = document.getElementById('penaltySingleOff');
  const $maxAtt    = document.getElementById('maxAttempts');
  const $replDays  = document.getElementById('replacementDays');
  const $renwDays  = document.getElementById('renewalDays');
  const $delvDays  = document.getElementById('deliveryDays');

  // 初期値
  if (!AppState.settings.targetMonth) {
    const now = new Date();
    AppState.settings.targetMonth =
      `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  }
  $month.value       = AppState.settings.targetMonth;
  $maxCons.value     = AppState.settings.maxConsecutive;
  $forbidLE.checked  = AppState.settings.forbidLateEarly;
  $penaltySO.checked = AppState.settings.penaltySingleOff;
  if ($maxAtt) $maxAtt.value = AppState.settings.maxAttempts; // 焼きなまし廃止でUIから削除済み（後方互換で保護）
  const $pairRest = document.getElementById('pairRestTarget');
  if ($pairRest) {
    $pairRest.value = AppState.settings.pairRestTarget || 0;
    $pairRest.addEventListener('change', () => {
      AppState.settings.pairRestTarget = parseInt($pairRest.value) || 0;
      autoSave(); recheckAfterRuleChange();
    });
  }
  setupBandSwitchField();

  $replDays.value = Object.keys(AppState.specialDays)
    .filter(d => AppState.specialDays[d] === 'replacement').join(',');
  $renwDays.value = Object.keys(AppState.specialDays)
    .filter(d => AppState.specialDays[d] === 'renewal').join(',');

  // ── 対象年月を変える ─────────────────────────────
  // キーボードで打ち替えると、途中の値（「11」を打つ途中の「1月」など）でも change が来る。
  // その都度確認画面を出すと画面が重なり、下に残った画面の操作で、やめたつもりの片付けが
  // 実行されていた。確認画面は1枚だけにし（開いていれば中身を最新の値に差し替える）、
  // 打ち終わって少し待ったとき・入力欄から離れたときの最後の値だけで判断する。
  const validYM = (ym) => { const m = /^(\d{4})-(\d{2})$/.exec(ym || ''); if (!m) return false;
    const y = +m[1], mo = +m[2]; return y >= 2000 && y <= 2100 && mo >= 1 && mo <= 12; };
  const nextOf = (ym) => { const m = /^(\d{4})-(\d{2})$/.exec(ym || ''); if (!m) return '';
    const y = +m[1], mo = +m[2]; return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`; };
  let monthModal = null, monthTarget = '', monthTimer = null;
  const closeMonthModal = () => { if (monthModal) monthModal.remove(); monthModal = null; monthTarget = ''; };
  const revertMonth = () => { $month.value = AppState.settings.targetMonth || ''; };
  // 月を変える（clean=片付ける, carry=前月末を引き継ぐ）
  const doMonthChange = (newMonth, clean, carry) => {
    const prevMonth = AppState.settings.targetMonth;
    if (calcBusy()) { revertMonth(); calcBusyToast(); return; }
    // 引き継ぎ → 片付け の順。片付けたあとでは前の月の表が読めない。
    const info = carry ? calcPrevMonthEndFromShifts(AppState.shifts, getDaysInMonth(prevMonth)) : null;
    AppState.settings.targetMonth = newMonth;
    // 月が変わったら「◯日以前は確定済み」の扱いは意味を失うので解除する
    AppState.settings.ignoreVioBeforeDay = 0;
    if (info) { applyPrevMonthEnd(info); renderStaffTable(); }
    if (clean) {
      // 片付けるのは、日付に結びついたものだけ。スタッフ・設定・ルールの強弱・
      // 必要人数のルールは、次の月もそのまま使うので残す。
      AppState.shifts = {}; AppState.requests = {}; AppState.fixedShifts = {};
      AppState.specialDays = {}; AppState.events = [];
      AppState.dailyRequirements = {}; AppState.dailyRequirementsCast = {};
      // 日ごとのスキル指定も日付つきなので片付ける。スキルの種類と目標人数（skills）は残す。
      const ds = {}; Object.keys(AppState.dailySkills || {}).forEach(k => { ds[k] = {}; }); AppState.dailySkills = ds;
      AppState.dailyShiftSkills = {};   // 日ごとに要るスキル（v264）も日付つき
      AppState.violations = []; AppState.generated = false;
      AppState.genBase = null; AppState.editLog = [];   // 生成直後の控えと記録も前の月のもの
      if (typeof resetShiftHistory === 'function') resetShiftHistory();   // 前の月の表へ戻せないように
      AppState._needsRegen = false;   // A6: 前の月の「作り直してください」を残さない
      discardGenerateResult();        // C1: 前の月の生成の結果の文・案内・レポートを捨てる
    }
    refreshAllUI();
    autoSave();
    toast(`${newMonth} に切り替えました` + (clean ? '（前の月の表・希望・固定などを片付けました）' : '') +
          (info ? '。前月末の連勤日数・シフトを引き継ぎました' : ''), 'success', 5000);
  };
  const decideMonth = () => {
    clearTimeout(monthTimer); monthTimer = null;
    const prevMonth = AppState.settings.targetMonth;
    const newMonth = $month.value;
    if (newMonth === prevMonth) { closeMonthModal(); return; }
    // ありえない年月（打っている途中の 0002年 など）では聞かない。入力欄を離れたら元に戻す。
    if (!validYM(newMonth)) { closeMonthModal(); if (document.activeElement !== $month) revertMonth(); return; }
    // 計算中は月を変えない（終わった答えが新しい月の表に入って保存されてしまう）
    if (calcBusy()) { closeMonthModal(); revertMonth(); calcBusyToast(); return; }
    if (monthModal && monthTarget === newMonth) return;   // 同じ値で開いている（ボタンを押す途中など）
    const cnt = (o) => Object.values(o || {}).reduce((a, r) => a + Object.keys(r || {}).length, 0);
    const has = { 表: cnt(AppState.shifts), 希望休: cnt(AppState.requests), 固定: cnt(AppState.fixedShifts),
                  特別日: Object.keys(AppState.specialDays || {}).length, 行事: (AppState.events || []).length,
                  日ごとの必要人数: cnt(AppState.dailyRequirements) + cnt(AppState.dailyRequirementsCast),
                  日ごとのスキル指定: cnt(AppState.dailySkills), 日ごとに要るスキル: cnt(AppState.dailyShiftSkills) };
    const list = Object.keys(has).filter(k => has[k] > 0);
    // 前の月の日付つきデータが無ければ、聞かずにそのまま変える
    if (!list.length) { closeMonthModal(); doMonthChange(newMonth, false, false); return; }
    // ちょうど翌月に進めたときだけ、前月末（連勤日数・最後のシフト）を引き継げる。
    const canCarry = !!prevMonth && newMonth === nextOf(prevMonth) && AppState.generated;
    if (!monthModal) {
      monthModal = document.createElement('div');
      monthModal.className = 'modal-overlay';
      monthModal.style.zIndex = 10050;
      document.body.appendChild(monthModal);
    }
    monthTarget = newMonth;
    monthModal.innerHTML = `
      <div class="modal-content" style="max-width:560px">
        <div class="modal-header"><h3 style="margin:0">${escapeHtml(newMonth)} に切り替えます</h3></div>
        <div class="modal-body" style="line-height:1.8">
          <p>${escapeHtml(prevMonth || '前の月')} の次のデータが残っています。そのまま残すと、
             <b>同じ日付のまま ${escapeHtml(newMonth)} の生成に使われてしまいます</b>。</p>
          <p style="margin:6px 0 10px">${list.map(k => `・${k}（${has[k]}件）`).join('<br>')}</p>
          <p class="hint">片付けるのは上のものだけです。スタッフ・設定・ルールの強弱・必要人数のルール・スキルの種類と目標人数はそのまま残ります。</p>
          ${canCarry ? `<label style="display:block;margin-top:8px"><input type="checkbox" id="mcCarry" checked>
             ${escapeHtml(prevMonth)} の表から「前月末の連勤日数・最後のシフト」を引き継ぐ（片付ける前に読み取ります）</label>` : ''}
        </div>
        <div class="modal-footer" style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end">
          <button class="btn" id="mcCancel">やめる（月も変えない）</button>
          <button class="btn" id="mcExport">${uiIcon('export')}先に書き出してから片付ける</button>
          <button class="btn btn-primary" id="mcClean">片付けて切り替える</button>
        </div>
      </div>`;
    const m = monthModal;
    const carry = () => { const c = m.querySelector('#mcCarry'); return !!(c && c.checked); };
    m.querySelector('#mcCancel').addEventListener('click', () => { closeMonthModal(); revertMonth(); });
    m.querySelector('#mcExport').addEventListener('click', async (ev) => {
      // 書き出しは、月を変える前（前の月の名前・中身のまま）に行う。
      // 保存できたと分からないとき（失敗・取り消し）は片付けない（画面は開いたまま）。
      const t = monthTarget, c = carry(), btn = ev.currentTarget;
      btn.disabled = true;
      const ok = (typeof exportAppDataSure === 'function') && await exportAppDataSure();
      if (!m.isConnected || monthTarget !== t) return;   // 待っている間に閉じられた・変えられた
      btn.disabled = false;
      if (!ok) { toast('書き出しができていないので、片付けずに止めました。「やめる」か、もう一度お試しください', 'error', 8000); return; }
      closeMonthModal(); doMonthChange(t, true, c);
    });
    m.querySelector('#mcClean').addEventListener('click', () => {
      const t = monthTarget, c = carry(); closeMonthModal(); doMonthChange(t, true, c);
    });
  };
  $month.addEventListener('change', () => {
    // 計算中は、打った時点で元に戻して知らせる
    if (calcBusy() && $month.value !== AppState.settings.targetMonth) { revertMonth(); calcBusyToast(); return; }
    clearTimeout(monthTimer);
    monthTimer = setTimeout(decideMonth, 800);   // 打ち終わるのを少し待つ
  });
  $month.addEventListener('blur', () => decideMonth());
  $maxCons.addEventListener('change', () => {
    AppState.settings.maxConsecutive = parseInt($maxCons.value) || 4;
    warnComplianceLimit(AppState.settings.maxConsecutive, '全体');
    autoSave(); recheckAfterRuleChange();
  });
  $forbidLE.addEventListener('change', () => {
    AppState.settings.forbidLateEarly = $forbidLE.checked;
    autoSave(); recheckAfterRuleChange();
  });
  $penaltySO.addEventListener('change', () => {
    AppState.settings.penaltySingleOff = $penaltySO.checked;
    autoSave(); recheckAfterRuleChange();
  });
  // v269: 表を作ったあとに総務の順番に入れ替えるか（項目が無ければ入れ替える。切ったときだけ false を持つ）
  const $somu = document.getElementById('somuAutoSwap');
  if ($somu) {
    $somu.checked = AppState.settings.somuAutoSwap !== false;
    $somu.addEventListener('change', () => {
      if ($somu.checked) delete AppState.settings.somuAutoSwap; else AppState.settings.somuAutoSwap = false;
      autoSave();
    });
  }
  const $par = document.getElementById('parallelSolve');
  if ($par) {
    $par.checked = AppState.settings.parallelSolve !== false;
    $par.addEventListener('change', () => {
      AppState.settings.parallelSolve = $par.checked;
      autoSave();
    });
  }
  const $tiered = document.getElementById('tieredOptimize');
  if ($tiered) {
    $tiered.checked = AppState.settings.tieredOptimize !== false;
    $tiered.addEventListener('change', () => {
      AppState.settings.tieredOptimize = $tiered.checked;
      autoSave();
    });
  }
  if ($maxAtt) $maxAtt.addEventListener('change', () => {
    AppState.settings.maxAttempts = parseInt($maxAtt.value) || 200000;
    autoSave();
  });
  $replDays.addEventListener('change', () => {
    for (const d in AppState.specialDays) {
      if (AppState.specialDays[d] === 'replacement') delete AppState.specialDays[d];
    }
    $replDays.value.split(',')
      .map(d => parseInt(d.trim())).filter(d => d > 0 && d <= 31)
      .forEach(d => { AppState.specialDays[d] = 'replacement'; });
    autoSave(); recheckAfterRuleChange();
  });
  $renwDays.addEventListener('change', () => {
    for (const d in AppState.specialDays) {
      if (AppState.specialDays[d] === 'renewal') delete AppState.specialDays[d];
    }
    $renwDays.value.split(',')
      .map(d => parseInt(d.trim())).filter(d => d > 0 && d <= 31)
      .forEach(d => { AppState.specialDays[d] = 'renewal'; });
    autoSave(); recheckAfterRuleChange();
  });
  if ($delvDays) $delvDays.addEventListener('change', () => {
    for (const d in AppState.specialDays) {
      if (AppState.specialDays[d] === 'delivery') delete AppState.specialDays[d];
    }
    $delvDays.value.split(',')
      .map(d => parseInt(d.trim())).filter(d => d > 0 && d <= 31)
      .forEach(d => { AppState.specialDays[d] = 'delivery'; });
    autoSave();
    if (typeof renderReqRules === 'function') renderReqRules();
    recheckAfterRuleChange();
  });
}

// ===== 行事・イベント設定 =====
function setupEventsPanel() {
  const btn = document.getElementById('btnAddEvent');
  if (!btn) return;
  btn.addEventListener('click', () => {
    AppState.events.push({ day: 1, name: '', staffIds: [] });
    renderEventList();
    autoSave();
  });
  renderEventList();
}

function renderEventList() {
  const container = document.getElementById('eventList');
  if (!container) return;
  container.innerHTML = '';

  if (!AppState.events.length) {
    container.innerHTML = '<p class="hint">行事は登録されていません。</p>';
    return;
  }

  AppState.events.forEach((ev, idx) => {
    const div = document.createElement('div');
    div.className = 'event-item';
    div.style.cssText = 'border:1px solid var(--border);border-radius:8px;padding:10px;margin-bottom:8px';

    const staffChips = AppState.staff.map(s => {
      const checked = (ev.staffIds || []).includes(s.id);
      return `<label class="allowed-label" style="background:${checked ? 'var(--accent-soft)' : 'var(--surface-3)'}">
        <input type="checkbox" data-ev-idx="${idx}" data-ev-staff="${s.id}"
               ${checked ? 'checked' : ''} style="margin:0 2px 0 0"/>${escapeHtml(s.name)}
      </label>`;
    }).join('');

    div.innerHTML = `
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:6px">
        <label>日付</label>
        <input type="number" min="1" max="31" value="${escapeHtml(ev.day || 1)}"
               data-ev-idx="${idx}" data-ev-field="day" style="width:60px"/>
        <label>行事名</label>
        <input type="text" value="${escapeHtml(ev.name || '')}" placeholder="例: 健康診断"
               data-ev-idx="${idx}" data-ev-field="name" style="width:180px"/>
        <button class="btn-icon" data-ev-del="${idx}" title="削除" aria-label="削除">${uiIcon('trash')}</button>
      </div>
      <div class="allowed-shifts-wrap">対象: ${staffChips}</div>
    `;
    container.appendChild(div);
  });

  // フィールド変更
  container.querySelectorAll('[data-ev-field]').forEach(el => {
    el.addEventListener('change', e => {
      const idx   = parseInt(e.target.dataset.evIdx);
      const field = e.target.dataset.evField;
      const ev    = AppState.events[idx];
      if (!ev) return;
      ev[field] = field === 'day' ? (parseInt(e.target.value) || 1) : e.target.value;
      autoSave();
    });
  });

  // 対象スタッフ
  container.querySelectorAll('input[data-ev-staff]').forEach(el => {
    el.addEventListener('change', e => {
      const idx = parseInt(e.target.dataset.evIdx);
      const sid = e.target.dataset.evStaff;
      const ev  = AppState.events[idx];
      if (!ev) return;
      if (!Array.isArray(ev.staffIds)) ev.staffIds = [];
      if (e.target.checked) {
        if (!ev.staffIds.includes(sid)) ev.staffIds.push(sid);
      } else {
        ev.staffIds = ev.staffIds.filter(x => x !== sid);
      }
      const label = e.target.closest('.allowed-label');
      if (label) label.style.background = e.target.checked ? 'var(--accent-soft)' : 'var(--surface-3)';
      autoSave();
    });
  });

  // 削除
  container.querySelectorAll('[data-ev-del]').forEach(btn => {
    btn.addEventListener('click', e => {
      const idx = parseInt(e.target.closest('[data-ev-del]').dataset.evDel);
      AppState.events.splice(idx, 1);
      renderEventList();
      autoSave();
    });
  });
}

// ルールごとの強弱設定 UI ------------------------------------------------
// t=違反type, d=名前の下に出す短い説明, g=グループ, def=既定レベル, locked=変更不可。
// 名前は VIOLATION_LABEL（getViolationLabel）から引く（v268。1つのルールに1つの名前。前は l に別の名前を書いていて、
// エラーの名前と15組が違い、エラーを見ても①で同じルールを探せなかった）。
// def は getRuleLevel の既定（MUST_TYPES_OPT にあれば 'must'、無ければ 'should'）と同じにする。画面と保存は
// _ruleDefault（本当の既定）を使い、def が食い違っていれば起動のときに知らせる（checkRuleLevelMeta。v268: 特別日の副店長の
// def が 'must' で、実際の既定は 'should' だった。画面は「絶対」と出し、「絶対」を選んでも既定と同じとして消され、だれも「絶対」に
// できなかった）。
const RULE_LEVEL_META = [
  { g: '人員・役職', t: 'understaff',        def: 'must', locked: true },
  { g: '人員・役職', t: 'off-count',         def: 'must', locked: true },
  { g: '人員・役職', t: 'consecutive',       def: 'must', locked: true },
  { g: '人員・役職', t: 'role-mismatch',     def: 'must', locked: true },
  { g: '人員・役職', t: 'day-skill',         def: 'must', locked: true },
  { g: '人員・役職', t: 'overstaff',         d: '必要人数より多く入っている', def: 'should' },
  // d に記号（早責など）を入れるときは関数にして shiftSym を通す（記号を変えた店でも、その記号で出す。v258）
  { g: '人員・役職', t: 'vicemanager-absent', d: () => `副店長が2人以上いる店で、副店長がだれも出勤せず、「${shiftSym('早責')}」と「${shiftSym('遅責')}」もチーフ以上でそろっていない日（副店長が1人の店では数えません）`, def: 'must' },
  { g: '人員・役職', t: 'resp-duplicate',    def: 'must' },
  { g: '人員・役職', t: 'hierarchy',         d: '同じ時間帯に、責任者を担当できる役職が上の人がいるのに、下の人が責任者に入っている（②で「責任者として数える」にしたシフトに入っている人は数えません）', def: 'must' },
  { g: 'スキル',     t: 'skill-late',        d: '最低人数に足りない', def: 'must' },
  { g: 'スキル',     t: 'skill-short',       d: '最低人数はいるが、目標人数に届かない', def: 'should' },
  { g: 'リズム',     t: 'late-early',        d: '遅番の次の日に早番', def: 'must' },
  { g: 'リズム',     t: 'night-after-work',  d: '夜勤の次の日に、夜勤でないシフトで出勤している（夜勤が続くのはよい）', def: 'must' },
  { g: 'リズム',     t: 'single-work',       def: 'must' },
  { g: 'リズム',     t: 'category-switch',   def: 'should' },
  { g: 'リズム',     t: 'band-switch',       d: () => `1人の、早番と遅番の切り替えが月の上限を超える（上限の回数は、①の「早遅の切り替え回数（上限）」で決めます。いまは${bandSwitchCap()}回）`, def: 'should' },
  { g: 'リズム',     t: 'bad-rest',          d: '遅番→休み1日→早番の並び', def: 'should' },
  { g: 'リズム',     t: 'long-rest',         def: 'should',
    num: { key: 'maxConsecutiveOff', min: 1, max: 14, def: 3,
           before: '上限', after: '日まで（これを超えるとエラー）',
           msg: v => `「${getViolationLabel('long-rest')}」の上限を ${v}日 に変更しました（${v + 1}連休以上でエラー）` } },
  { g: '個人希望',   t: 'pref-mismatch',     d: '③の「早可／遅可」で外した時間帯に入っている', def: 'must' },
  { g: '個人希望',   t: 'balance-diff',      d: '③の「早遅バランス」（早番多めなど）からずれている', def: 'should',
    num: { key: 'balanceTolerance', min: 0, max: 15, def: 2,
           before: '許容', after: '日までのずれは許す',
           msg: v => `「${getViolationLabel('balance-diff')}」の許容を ${v}日 に変更しました（${v}日までのずれはエラーにしません）` } },
  { g: '個人希望',   t: 'weekend-pref',      def: 'should' },
  { g: '個人希望',   t: 'rest-style',        d: '③の「休み方」（連休／分散）に合っていない', def: 'should' },
  { g: '個人希望',   t: 'pair-rest',         d: '③で「遅→早は連休必須」にした人の、遅番→休み1日→早番', def: 'should' },
  { g: '個人希望',   t: 'pair-rest-count',   d: '2連休の回数が、目安に届かない', def: 'should' },
  { g: '行事',       t: 'special-day',       d: () => `入れ替え日に副店長のだれも「${shiftSym('遅責')}」に入っていない日と、新装日に副店長のだれも「${shiftSym('早責')}」に入っていない日（入れ替え日に「${shiftSym('早責')}」へ入っていてもエラーです。②で「責任者として数える」にした同じ時間帯のシフトに入っていれば、エラーになりません）`, def: 'should' },
  { g: '行事',       t: 'event-absent',      def: 'must' },
];
// そのルールの本当の既定（getRuleLevel が未設定のときに返すもの）
function _ruleDefault(t) { return (typeof MUST_TYPES_OPT !== 'undefined' && MUST_TYPES_OPT.has(t)) ? 'must' : 'should'; }
// RULE_LEVEL_META の def・locked と、本当の既定・RULE_LOCKED が食い違っていないか（食い違いの一覧を返し、あれば console.warn）
function checkRuleLevelMeta() {
  const bad = RULE_LEVEL_META.filter(r => r.def !== _ruleDefault(r.t)
    || (typeof RULE_LOCKED !== 'undefined' && !!r.locked !== RULE_LOCKED.has(r.t))
    || (typeof VIOLATION_LABEL !== 'undefined' && !VIOLATION_LABEL[r.t]))
    .map(r => `${r.t}: def=${r.def}・本当の既定=${_ruleDefault(r.t)}${r.locked ? '・固定' : ''}`);
  if (bad.length) console.warn('ルールごとの強弱（RULE_LEVEL_META）が、検査・生成の既定と食い違っています:', bad.join(' ／ '));
  return bad;
}

function toggleRuleLevelsPanel() {
  const panel  = document.getElementById('ruleLevelsPanel');
  const toggle = document.getElementById('ruleLevelsToggle');
  if (!panel) return;
  const isHidden = panel.style.display === 'none' || panel.style.display === '';
  panel.style.display = isHidden ? 'block' : 'none';
  if (toggle) toggle.textContent = isHidden ? '▼ 閉じる' : '▶ 展開';
  if (isHidden) renderRuleLevels();
}

// ===== v277: ルールの強弱を変えたら、その欄のすぐ下に知らせる =====
// 選んだあとに入力の場所が欄に残ったまま ↓ を押すと、知らせもなく次の値に変わって保存されていた（利用者の1月の
// 「連勤中の時間帯切替」が「絶対」から「できれば」になっていた件）。マウス・指で選んだあとは欄から外す（下の guardSettingSelects）。
// キーボードで変えたときも、マウスで変えたときも、ここで知らせる。「元に戻す」で前の値に戻す（保存も戻し、表があれば数え直す）。
const RULE_LEVEL_WORD = { must: '絶対', should: 'できれば', off: 'OFF（使わない）' };
let _rlNotice = null;   // { t, from, to, undone }
/** いまの強弱（未設定なら本当の既定） */
function ruleLevelNow(t) {
  const cfg = AppState.settings.ruleLevels || {};
  return cfg[t] || _ruleDefault(t);
}
/** 強弱を入れる（既定と同じなら未設定に戻す＝前の版と同じ形）。保存して、表があれば数え直す */
function setRuleLevel(t, v) {
  const cfg = AppState.settings.ruleLevels || (AppState.settings.ruleLevels = {});
  if (v === _ruleDefault(t)) delete cfg[t]; else cfg[t] = v;
  autoSave();
  recheckAfterRuleChange(); // OFF にしたルールは検査で数えないので数え直す（表示中の分類も即反映）
}
/** 知らせを、そのルールの欄のすぐ下に置く（描き直しても置き直す）。いまの値が知らせと違えば出さない */
function placeRuleLevelNotice() {
  const container = document.getElementById('ruleLevelsInputs');
  if (!container) return;
  container.querySelectorAll('.rl-notice').forEach(n => n.remove());
  const n = _rlNotice;
  if (!n) return;
  const now = ruleLevelNow(n.t);
  if (now !== (n.undone ? n.from : n.to)) { _rlNotice = null; return; }   // ほかの所（エラー解消プランなど）で変わった
  const sel = container.querySelector(`select[data-rule="${CSS.escape(n.t)}"]`);
  const row = sel && sel.closest('.form-row');
  if (!row) return;
  const name = getViolationLabel(n.t);
  const box = document.createElement('div');
  box.className = 'rl-notice' + (n.undone ? ' is-undone' : '');
  box.setAttribute('role', 'status');
  box.tabIndex = -1;
  if (n.undone) {
    box.innerHTML = `<span>「${escapeHtml(name)}」を「${escapeHtml(RULE_LEVEL_WORD[n.from] || n.from)}」に戻しました。</span>`;
  } else {
    box.innerHTML = `<span>「${escapeHtml(name)}」を「${escapeHtml(RULE_LEVEL_WORD[n.from] || n.from)}」から「${escapeHtml(RULE_LEVEL_WORD[n.to] || n.to)}」にしました。</span>`
      + `<button type="button" class="btn rl-undo">元に戻す</button>`;
    box.querySelector('.rl-undo').addEventListener('click', () => {
      const cur = _rlNotice;
      if (!cur || cur.undone || ruleLevelNow(cur.t) !== cur.to) { placeRuleLevelNotice(); return; }
      setRuleLevel(cur.t, cur.from);
      cur.undone = true;
      const s = container.querySelector(`select[data-rule="${CSS.escape(cur.t)}"]`);
      if (s) s.value = cur.from;
      const bs = document.getElementById('bsConflictNote');
      if (bs) bs.style.display = (getRuleLevel('balance-diff') === 'must' && getRuleLevel('band-switch') === 'must') ? '' : 'none';
      placeRuleLevelNotice();
      // 入力の場所は知らせに置く（選ぶ欄に置くと、↓ でまた変わってしまう）
      const nb = container.querySelector('.rl-notice'); if (nb) nb.focus({ preventScroll: true });
    });
  }
  row.after(box);
}
/** 読込・取り込み・リセットのあとは、前のデータの知らせを捨てる */
function clearRuleLevelNotice() { _rlNotice = null; placeRuleLevelNotice(); }

// ===== v277: 選ぶとすぐ保存される選ぶ欄を、知らないうちに変えない =====
// マウス・指で選んだあとは、入力の場所を欄から外す。選ばずに閉じた（同じ値を選んだ・Esc）ときも、続けて押した
// ↑↓・PageUp/PageDown・Home/End・文字のキーでは値を変えず、欄から外して画面を送る（文字は欄の頭文字選びになるため止めるだけ）。
// 開いている選ぶ欄の中のキーはページに届かないので、開いて選ぶのは今までどおり。
// Tab で欄に入ったときは、今までどおりキーボードで変えられる（①のルールの強弱は上の知らせが出る）。
const GUARD_SELECT_SEL = '#ruleLevelsInputs select[data-rule], select[data-rr], #panel-roles select[data-field="category"], '
  + '#staffTableBody select[data-field], #skillsList select[data-skill-field]';
function _guardSelectOf(t) { return (t && t.matches && t.matches(GUARD_SELECT_SEL)) ? t : null; }
function guardSettingSelects() {
  if (typeof document === 'undefined' || guardSettingSelects.done) return;
  guardSettingSelects.done = true;
  document.addEventListener('pointerdown', e => { const s = _guardSelectOf(e.target); if (s) s._ssPtr = true; }, true);
  document.addEventListener('focusout', e => { const s = _guardSelectOf(e.target); if (s) s._ssPtr = false; }, true);
  document.addEventListener('change', e => {
    const s = _guardSelectOf(e.target);
    if (s && s._ssPtr) setTimeout(() => { if (document.activeElement === s) s.blur(); }, 0);
  });
  document.addEventListener('keydown', e => {
    const s = _guardSelectOf(e.target);
    if (!s || !s._ssPtr || e.altKey || e.ctrlKey || e.metaKey) return;
    const k = e.key;
    const step = { ArrowDown: 40, ArrowUp: -40, PageDown: 'pd', PageUp: 'pu', Home: 'top', End: 'end' }[k];
    const letter = k && k.length === 1 && k !== ' ';
    if (step == null && !letter) return;
    e.preventDefault();
    s.blur();
    if (step == null) return;
    const h = window.innerHeight || 600;
    if (step === 'top') window.scrollTo(0, 0);
    else if (step === 'end') window.scrollTo(0, document.documentElement.scrollHeight);
    else window.scrollBy(0, step === 'pd' ? h * 0.85 : step === 'pu' ? -h * 0.85 : step);
  }, true);
}
guardSettingSelects();

function renderRuleLevels() {
  const container = document.getElementById('ruleLevelsInputs');
  if (!container) return;
  const cfg = AppState.settings.ruleLevels || (AppState.settings.ruleLevels = {});
  let html = '';
  let lastG = null;
  RULE_LEVEL_META.forEach(r => {
    if (r.g !== lastG) { html += `<h4 style="margin:12px 0 4px">${r.g}</h4>`; lastG = r.g; }
    const cur = cfg[r.t] || _ruleDefault(r.t);
    const desc = typeof r.d === 'function' ? r.d() : r.d;
    const name = `<span class="rl-name">${escapeHtml(getViolationLabel(r.t))}</span>${desc ? `<small class="rl-desc">${escapeHtml(desc)}</small>` : ''}`;
    if (r.locked) {
      html += `<div class="form-row"><label>${name}</label>
        <span class="hint"><span class="lv-word lv-must">${uiIcon('must')}絶対</span>（固定・変更不可）</span></div>`;
    } else {
      const opt = (v, lbl) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${lbl}</option>`;
      // 数値設定を持つルール（例: 連休の上限日数）はスピナーも一緒に出す
      let numHtml = '';
      if (r.num) {
        const nv = parseInt(AppState.settings[r.num.key]) || r.num.def;
        numHtml = `<span class="hint" style="display:inline-flex;align-items:center;gap:6px">
          ${r.num.before}
          <input type="number" data-rulenum="${r.num.key}" data-numdef="${r.num.def}"
                 min="${r.num.min}" max="${r.num.max}" value="${nv}" style="width:60px" />
          ${r.num.after}</span>`;
      }
      html += `<div class="form-row"><label>${name}</label>
        <select data-rule="${r.t}" data-def="${_ruleDefault(r.t)}" style="min-width:130px">
          ${opt('must', '絶対')}${opt('should', 'できれば')}${opt('off', 'OFF（使わない）')}
        </select>${numHtml}</div>`;
    }
  });
  // 早遅バランスと切り替えを両方「絶対」にすると、ぶつかることがある（oct11 の実測:
  // 切り替えを先に解くとバランスのずれ最大10日、バランスを先にすると切り替え最大4回）。
  // 両方を絶対にしない使い方にしたので、そうなっているときは知らせる。
  html += '<div id="bsConflictNote" class="hint" style="display:none;margin-top:8px;padding:8px 10px;border-radius:8px;' +
    'background:color-mix(in srgb, var(--warning) 16%, var(--surface));border:1px solid color-mix(in srgb, var(--warning) 40%, transparent)">' +
    uiIcon('soft') + ' 「早遅バランスのずれ」と「早遅の切り替え回数」が両方とも「絶対」です。この2つはぶつかることがあります。' +
    'どちらか一方を「できれば」にしてください。</div>';
  container.innerHTML = html;
  const bsBoth = () => getRuleLevel('balance-diff') === 'must' && getRuleLevel('band-switch') === 'must';
  const showBsNote = () => { const n = document.getElementById('bsConflictNote'); if (n) n.style.display = bsBoth() ? '' : 'none'; };
  showBsNote();
  container.querySelectorAll('select[data-rule]').forEach(el => {
    el.addEventListener('change', e => {
      const t = e.target.dataset.rule, v = e.target.value;
      const from = ruleLevelNow(t);
      setRuleLevel(t, v);
      // v277: 変えたら、その欄のすぐ下に知らせと「元に戻す」（続けて変えたら、最後の変更に置き換える）
      if (from !== v) { _rlNotice = { t, from, to: v, undone: false }; placeRuleLevelNotice(); }
      showBsNote();
      if ((t === 'balance-diff' || t === 'band-switch') && v === 'must' && bsBoth())
        toast('「早遅バランスのずれ」と「早遅の切り替え回数」が両方「絶対」です。ぶつかることがあるので、どちらか一方を「できれば」にしてください。', 'warning', 8000);
    });
  });
  placeRuleLevelNotice();
  container.querySelectorAll('input[data-rulenum]').forEach(el => {
    el.addEventListener('change', e => {
      const key = e.target.dataset.rulenum;
      const min = parseInt(e.target.min), max = parseInt(e.target.max);
      const def = parseInt(e.target.dataset.numdef);
      let v = parseInt(e.target.value);
      if (!(v > 0)) v = def;
      v = Math.max(min, Math.min(max, v));
      e.target.value = v;
      AppState.settings[key] = v;
      autoSave();
      // 判定基準が変わるので違反を取り直して表示を更新
      if (AppState.generated && typeof checkViolations === 'function') {
        AppState.violations = checkViolations(AppState.shifts);
      }
      renderResultTable();
      // 知らせは、変えた欄のルールの言葉で出す（前は早遅バランスの許容を変えても「連休の上限を…」と出ていた）
      const meta = RULE_LEVEL_META.find(r => r.num && r.num.key === key);
      toast(meta && meta.num.msg ? meta.num.msg(v) : `${v}日 に変更しました`, 'info');
    });
  });
}

// ===== ② シフト種別マスター =====
// ── 表示用の記号（v258） ──
// 新しいシフト種別の中の名前（key）。足したときに1回だけ決め、あとは変えない。
// 「SH1」「SH2」…のうち、どこにも残っていない最初の番号にする（消した種類の key が、表・希望・🔒・担当・必要人数・
// ルール・前月末・生成直後の控え・変えたマスの記録・元に戻すの履歴などに残っていると、新しい種類がそれを受け継ぐため）。
// AppState のすべて（保存するもの全部）と、元に戻す・やり直すの履歴・エラー解消プランの「戻す」の控えを文字にして探す。
function newShiftKey() {
  const hay = JSON.stringify({ a: AppState, u: _undoStack, r: _redoStack, x: (typeof _relaxUndo !== 'undefined' ? _relaxUndo : null) });
  const used = new Set((AppState.shiftTypes || []).flatMap(t => [t.key, shiftSymOf(t)]));
  for (let n = 1; ; n++) {
    const k = 'SH' + n;
    if (!used.has(k) && !OFF_TYPES[k] && hay.indexOf(JSON.stringify(k)) < 0) return k;
  }
}
// 新しいシフト種別の最初の記号（「新1」「新2」…のうち、ほかの種類がいま出している字と重ならないもの）
function newShiftSym() {
  for (let n = 1; ; n++) { const s = '新' + n; if (!shiftSymProblem(s, null, AppState.shiftTypes)) return s; }
}
// 記号を変えたあと: 計算・表・🔒・元に戻すの履歴・生成直後の控え・変えたマスの記録には触らず、
// エラーの文を新しい記号で数え直して、画面を描き直す（⑤の結果も新しい記号で出し直す）。
// 「古い表」の判定（genInputFp）と⑤の結果の鍵（genResultKey）にはシフト種別を入れていないので、古い表とは出ない。
function afterShiftSymChange() {
  if (AppState.generated && typeof checkViolations === 'function') {
    try { AppState.violations = checkViolations(AppState.shifts); } catch (e) { console.warn('recheck', e); }
  }
  autoSave();
  refreshAllUI();   // 開いている日別必要人数のパネルも、この中で描き直す（C8）
  if (typeof rerenderReportIfCurrent === 'function') rerenderReportIfCurrent();
  try { window.dispatchEvent(new Event('shiftsymchange')); } catch (_) {}   // 開いている「余の解消」などが描き直す
}

function setupRolePanel() {
  document.getElementById('btnAddShiftType').addEventListener('click', () => showAddShiftModal());
}

// ②「シフト追加」（v263）: 足す前に、決めることを小窓で聞く。「やめる」・✕・外側を押したら何も足さない。
// 以前は「新シフト・早番の仲間・必要1人・だれも担当しない」でそのまま足していたため、足したあとに何を決めれば
// よいかが分からず、必要人数1人のまま毎日の人員不足が出ていた。新しいシフトは、ふだんの人数0人で足す。
// 中の名前（key）は newShiftKey、最初の記号は newShiftSym（v258 のまま）。
function showAddShiftModal() {
  const old = document.getElementById('addShiftModal');
  if (old) old.remove();
  const sym0 = newShiftSym();
  const staff = AppState.staff || [];
  const posL = s => (POSITION_TYPES[s.positionType] || {}).label || '';
  const staffRows = staff.length
    ? staff.map(s => `<label class="as-staff-item"><input type="checkbox" data-asstaff="${escapeHtml(s.id)}"> ${escapeHtml(s.name)}` +
        `<span class="hint">（${getStaffDepartment(s) === 'cast' ? 'キャスト' : '社員'}${posL(s) ? '・' + escapeHtml(posL(s)) : ''}）</span></label>`).join('')
    : '<p class="hint" style="margin:0">スタッフがまだいません。あとで③スタッフ管理の「担当シフト」で選べます。</p>';
  const modal = document.createElement('div');
  modal.id = 'addShiftModal';
  modal.className = 'modal-overlay';
  modal.style.zIndex = 10050;
  modal.innerHTML = `
    <div class="modal-content" style="max-width:640px" role="dialog" aria-modal="true" aria-labelledby="asTitle">
      <div class="modal-header"><h3 id="asTitle" style="margin:0">新しいシフトを足す</h3><button class="modal-close" id="asClose" aria-label="やめる">✕</button></div>
      <div class="modal-body as-body">
        <p class="hint" style="margin:0 0 12px">6つの質問に答えて「このシフトを足す」を押します。足したあとも、②の表と各行の「詳細」でいつでも直せます。</p>
        <section class="as-q">
          <h4>1. 記号と名称</h4>
          <div class="as-row">
            <label>記号 <input type="text" id="asSym" maxlength="4" value="${escapeHtml(sym0)}" style="width:80px;font-weight:700"></label>
            <label>名称 <input type="text" id="asLabel" placeholder="例：深夜" style="width:180px"></label>
          </div>
          <p class="hint">記号は、表のマスに出る字です（4文字まで。例：深）。名称は、一覧で見分けるための名前です（例：深夜）。</p>
        </section>
        <section class="as-q">
          <h4>2. 早番の仲間ですか、遅番の仲間ですか</h4>
          <div class="as-row">
            <label><input type="radio" name="asCat" value="A"> 早番の仲間</label>
            <label><input type="radio" name="asCat" value="B"> 遅番の仲間</label>
          </div>
          <p class="hint">朝から昼に入るなら早番の仲間、昼から夜に入るなら遅番の仲間です。遅番の次の日に早番を入れない決まりや、早番・遅番の偏りを見るときに使います。例：朝の品出し → 早番の仲間、深夜 → 遅番の仲間。</p>
        </section>
        <section class="as-q">
          <h4>3. 夜勤ですか</h4>
          <div class="as-row">
            <label><input type="radio" name="asNight" value="0" checked> いいえ（ふつうのシフト）</label>
            <label><input type="radio" name="asNight" value="1"> はい、夜勤です</label>
          </div>
          <p class="hint">夜勤にすると、夜勤の次の日（夜勤明け）は休みになるように作ります。次の日も夜勤なら続けてかまいません。手で出勤を入れたときは、エラーで知らせます。</p>
        </section>
        <section class="as-q">
          <h4>4. 人数に数えますか</h4>
          <div class="as-row">
            <label><input type="radio" name="asCount" value="1" checked> はい、数える（ふつうはこちら）</label>
            <label><input type="radio" name="asCount" value="0"> いいえ、数えない</label>
          </div>
          <p class="hint">数えると、必要人数をこのシフトで満たし、生成でこのシフトに人を入れます。数えないと、研修のように店の人数に入らない出勤になり、生成では入れません（希望・固定で入れた日だけ入ります）。</p>
        </section>
        <section class="as-q">
          <h4>5. ふだんの必要人数</h4>
          <div class="as-row">
            <label>社員 <input type="number" id="asReq" min="0" max="99" value="0" style="width:64px"> 人</label>
            <label>キャスト <input type="number" id="asReqCast" min="0" max="99" value="0" style="width:64px"> 人</label>
          </div>
          <p class="hint">はじめは0人です。月に数回しか使わないなら0のままにして、使う日だけ②の「日別必要人数」で人数を入れます（例：深夜は7日と21日だけ1人）。毎日使うなら、毎日の人数を入れます。</p>
        </section>
        <section class="as-q">
          <h4>6. 担当する人</h4>
          <p class="hint" style="margin:0 0 6px">このシフトに入れる人にチェックを付けます。だれも選ばないと、生成ではこのシフトに人が入りません。あとから③スタッフ管理の「担当シフト」でも直せます。</p>
          ${staff.length ? `<div class="as-row" style="margin-bottom:6px"><button type="button" class="btn btn-ghost" id="asAll">全員を選ぶ</button>
            <button type="button" class="btn btn-ghost" id="asNone">チェックを外す</button></div>` : ''}
          <div class="as-staff">${staffRows}</div>
        </section>
        <p class="hint" style="margin:4px 0 0">労働時間（はじめは8時間）・Excel出力の色・合算（社員＋キャスト）は、足したあと②の表と「詳細」で直せます。</p>
        <div id="asMsg" class="as-msg" role="alert" style="display:none"></div>
      </div>
      <div class="modal-footer as-foot">
        <button class="btn" id="asCancel">やめる</button>
        <button class="btn btn-primary" id="asOk">${uiIcon('plus')}このシフトを足す</button>
      </div>
    </div>`;
  document.body.appendChild(modal);
  const $ = id => modal.querySelector('#' + id);
  const close = () => { modal.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = e => { if (e.key === 'Escape' && modal.isConnected) { e.preventDefault(); close(); } };
  document.addEventListener('keydown', onKey, true);
  const say = msg => { const m = $('asMsg'); m.textContent = msg; m.style.display = msg ? 'block' : 'none'; };
  const radio = name => { const r = modal.querySelector(`input[name="${name}"]:checked`); return r ? r.value : null; };
  // 人数に数えないシフトは必要人数を使わないので、欄を押せなくする
  const syncCount = () => {
    const counted = radio('asCount') !== '0';
    ['asReq', 'asReqCast'].forEach(id => { $(id).disabled = !counted; });
  };
  modal.querySelectorAll('input[name="asCount"]').forEach(r => r.addEventListener('change', syncCount));
  if ($('asAll')) $('asAll').addEventListener('click', () => modal.querySelectorAll('[data-asstaff]').forEach(c => { c.checked = true; }));
  if ($('asNone')) $('asNone').addEventListener('click', () => modal.querySelectorAll('[data-asstaff]').forEach(c => { c.checked = false; }));
  $('asCancel').addEventListener('click', close);
  $('asClose').addEventListener('click', close);
  modal.addEventListener('click', e => { if (e.target === modal) close(); });
  $('asOk').addEventListener('click', () => {
    // ②は計算中の鍵の中（#panel-roles）。小窓を開いたあとで計算が始まっていたら足さない
    if (typeof calcBusy === 'function' && calcBusy()) { say('いまは計算中なので足せません。計算が終わってから、もう一度押してください。'); return; }
    const sym = String($('asSym').value || '').trim();
    const label = String($('asLabel').value || '').trim();
    const cat = radio('asCat');
    const key = newShiftKey();
    const prob = shiftSymProblem(sym, key, AppState.shiftTypes);
    if (prob) { say(`1. 記号: ${prob}`); $('asSym').focus(); return; }
    if (!label) { say('1. 名称を入れてください（例：深夜）'); $('asLabel').focus(); return; }
    if (cat !== 'A' && cat !== 'B') { say('2. 早番の仲間か、遅番の仲間かを選んでください'); return; }
    const counted = radio('asCount') !== '0';
    const num = id => { const n = parseInt($(id).value); return isNaN(n) ? 0 : Math.max(0, Math.min(99, n)); };
    const req = counted ? num('asReq') : 0, reqCast = counted ? num('asReqCast') : 0;
    const who = Array.from(modal.querySelectorAll('[data-asstaff]:checked')).map(c => c.dataset.asstaff);
    const t = { key, label, color: '#e2e8f0', category: cat, countForStaff: counted, isTraining: false,
                isNight: radio('asNight') === '1', workHours: 8 };
    if (sym !== key) t.sym = sym;
    AppState.shiftTypes.push(t);
    AppState.roleRequirements[key] = req;
    if (!AppState.roleRequirementsCast) AppState.roleRequirementsCast = {};
    AppState.roleRequirementsCast[key] = reqCast;
    who.forEach(id => {
      const s = staff.find(x => x.id === id); if (!s) return;
      if (!Array.isArray(s.allowedShifts)) s.allowedShifts = [];
      if (!s.allowedShifts.includes(key)) s.allowedShifts.push(key);
    });
    if (typeof _shiftKeysCache !== 'undefined') _shiftKeysCache = null;   // 人数に数える種類の一覧を作り直す
    close();
    autoSave();
    refreshAllUI();               // ②の表・③の担当シフト・開いている日別必要人数の表
    recheckAfterRuleChange();     // 人数を入れたときは、いまの表のエラーを数え直す
    toast(`シフト「${sym}」（${label}）を足しました。担当 ${who.length}人・ふだんの必要人数 社員${req}人・キャスト${reqCast}人。` +
          `直すときは②の表と「詳細」で直せます`, 'success', 6000);
  });
  syncCount();
  setTimeout(() => { try { $('asLabel').focus(); } catch (_) {} }, 0);
}

function renderRoleTable() {
  const tbody = document.getElementById('roleTableBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  AppState.shiftTypes.forEach((type, idx) => {
    const req = AppState.roleRequirements[type.key] != null
      ? AppState.roleRequirements[type.key] : 0;
    const reqCast = (AppState.roleRequirementsCast || {})[type.key] != null
      ? AppState.roleRequirementsCast[type.key] : 0;
    const hours = type.workHours != null ? type.workHours : 8;
    const tr = document.createElement('tr');
    // v252: 表の列を絞り、残り（集計対象・研修扱い・夜勤・合算・Excel出力の色・削除）は2段目の「詳細」に出す。
    // 同じ行（tr）のままにする（記号・色を変えたとき、同じ行の見本 .shift-preview を書き換えるため）。
    // 「詳細」の開け閉めは js/ui-shell.v6.js。
    tr.innerHTML = `
      <td class="rc-key">
        <input type="text" value="${escapeHtml(shiftSymOf(type))}" maxlength="4"
               data-idx="${idx}" data-field="sym"
               class="role-key-input" style="width:72px;font-weight:700" aria-label="記号"
               title="画面と Excel・CSV に出す記号です（4文字まで）。中の名前は変わらないので、決まりやデータは壊れません"/>
      </td>
      <td class="rc-label">
        <input type="text" value="${escapeHtml(type.label)}"
               data-idx="${idx}" data-field="label" style="width:130px" aria-label="名称"/>
      </td>
      <td>
        <select data-idx="${idx}" data-field="category" style="width:90px" aria-label="カテゴリ">
          <option value="A" ${type.category === 'A' ? 'selected' : ''}>A（早番）</option>
          <option value="B" ${type.category === 'B' ? 'selected' : ''}>B（遅番）</option>
        </select>
      </td>
      <td class="rc-num">
        <input type="number" min="0" max="24" step="0.5" value="${escapeHtml(hours)}"
               data-idx="${idx}" class="role-hours-input" style="width:60px" aria-label="労働時間"/><span class="unit">h</span>
      </td>
      <td class="rc-num">
        <input type="number" min="0" max="99" value="${escapeHtml(req)}"
               data-idx="${idx}" class="role-req-input" style="width:60px" aria-label="必要人数（社員）"/>
      </td>
      <td class="rc-num">
        <input type="number" min="0" max="99" value="${reqCast}"
               data-idx="${idx}" class="role-req-cast-input" style="width:60px" aria-label="必要人数（キャスト）"
               ${isCombinedShift(type.key) ? 'disabled title="合算モードでは社員側の数を合計値として使います"' : ''}/>
      </td>
      <td class="rc-more">
        <button type="button" class="btn btn-ghost role-more-btn calc-view-only" data-more="${idx}" aria-expanded="false">詳細${uiIcon('down')}</button>
      </td>
      <td class="role-more">
        <label class="rm-item"><span class="switch">
          <input type="checkbox" data-idx="${idx}" data-field="countForStaff"
                 ${type.countForStaff ? 'checked' : ''}/>
          <span></span></span>集計対象</label>
        <label class="rm-item"><span class="switch">
          <input type="checkbox" data-idx="${idx}" data-field="isTraining"
                 ${type.isTraining ? 'checked' : ''}/>
          <span></span></span>研修扱い</label>
        <label class="rm-item"><span class="switch">
          <input type="checkbox" data-idx="${idx}" data-field="isNight"
                 ${type.isNight ? 'checked' : ''}/>
          <span></span></span>夜勤</label>
        <label class="rm-item" title="入れ替え日・新装日の副店長と、責任者の順位で、このシフトに入っている人をこの時間帯の責任者として数えます（深夜の副店長など）"><span class="switch">
          <input type="checkbox" data-idx="${idx}" data-field="respLike"
                 ${type.respLike === true ? 'checked' : ''}/>
          <span></span></span>責任者として数える（特別日の副店長・責任者の順位）</label>
        <label class="rm-item" title="表を作ったあと、③の「総務の順番」で、このシフトに入る人を入れ替えます"><span class="switch">
          <input type="checkbox" data-idx="${idx}" data-field="somu"
                 ${isSomuShift(type.key) ? 'checked' : ''}/>
          <span></span></span>総務のシフト（総務の順番で入れ替える）</label>
        <label class="rm-item" title="社員＋キャストを合算した合計人数で判定（社員側の数を合計値として使用）"><span class="switch">
          <input type="checkbox" data-idx="${idx}" data-field="combined"
                 class="role-combined-input" ${isCombinedShift(type.key) ? 'checked' : ''}/>
          <span></span></span>合算（社員＋キャスト）</label>
        <span class="rm-item" title="画面のマスはカテゴリ（早番系・遅番系）で塗ります。この色は Excel に出力するときの色です">Excel出力の色
          <input type="color" value="${safeColor(type.color, '#e2e8f0')}" data-idx="${idx}" data-field="color"
                 style="width:46px;height:28px;border:none;cursor:pointer;border-radius:4px;vertical-align:middle" aria-label="Excel出力の色"/>
          <span class="shift-preview" style="background-color:${safeColor(type.color, '#e2e8f0')}">
            ${escapeHtml(shiftSymOf(type))}
          </span>
        </span>
        <span class="rm-item rm-key hint" title="計算・保存で使う名前です。記号を変えても、この名前は変わりません">中の名前：${escapeHtml(type.key)}（変わりません）</span>
        <span class="grow"></span>
        <button class="btn btn-ghost rm-del" data-del-idx="${idx}" title="削除">${uiIcon('trash')}削除</button>
      </td>
    `;
    tbody.appendChild(tr);
  });

  // フィールド変更
  tbody.querySelectorAll('input[data-field], select[data-field]').forEach(el => {
    el.addEventListener('change', e => {
      const idx   = parseInt(e.target.dataset.idx);
      const field = e.target.dataset.field;
      const type  = AppState.shiftTypes[idx];
      if (!type) return;

      if (field === 'sym') {
        // 表示用の記号（v258）。中の名前（key）は変えない。だめなら理由を出して元に戻す
        const sym = String(e.target.value || '').trim();
        const prob = shiftSymProblem(sym, type.key, AppState.shiftTypes);
        if (prob) { toast(prob, 'error', 6000); e.target.value = shiftSymOf(type); return; }
        if (sym === shiftSymOf(type)) { e.target.value = sym; return; }
        if (sym === type.key) delete type.sym; else type.sym = sym;
        e.target.value = sym;
        afterShiftSymChange();
        toast(`記号を「${sym}」にしました（中の名前は変わりません）`, 'success', 3000);
        return;
      } else if (field === 'countForStaff' || field === 'isTraining' || field === 'isNight') {
        type[field] = e.target.checked;
      } else if (field === 'respLike') {
        // v269: 付いていないときは項目を消す（印が1つも無い月は、Worker へ渡す中身・検査が前の版と同じ）
        if (e.target.checked) type.respLike = true; else delete type.respLike;
      } else if (field === 'somu') {
        ensureSomuFlags();   // 前の版のデータの既定（早総務・遅総務）を先に入れてから変える
        type.somu = e.target.checked;
        autoSave();
        return;              // 総務の順番の入れ替えだけに使う（検査・生成には効かない）
      } else if (field === 'color') {
        type.color = e.target.value;
        const prev = e.target.closest('tr').querySelector('.shift-preview');
        if (prev) prev.style.backgroundColor = e.target.value;
      } else {
        type[field] = e.target.value;
      }
      autoSave();
      if (field !== 'color') recheckAfterRuleChange();   // 集計対象・研修・夜勤・カテゴリは検査に効く（色は Excel だけ）
    });
  });

  // 必要人数（社員）
  tbody.querySelectorAll('.role-req-input').forEach(el => {
    el.addEventListener('change', e => {
      const idx  = parseInt(e.target.dataset.idx);
      const type = AppState.shiftTypes[idx];
      if (!type) return;
      AppState.roleRequirements[type.key] = parseInt(e.target.value) || 0;
      autoSave(); recheckAfterRuleChange();
    });
  });

  // 必要人数（キャスト）
  tbody.querySelectorAll('.role-req-cast-input').forEach(el => {
    el.addEventListener('change', e => {
      const idx  = parseInt(e.target.dataset.idx);
      const type = AppState.shiftTypes[idx];
      if (!type) return;
      if (!AppState.roleRequirementsCast) AppState.roleRequirementsCast = {};
      AppState.roleRequirementsCast[type.key] = parseInt(e.target.value) || 0;
      autoSave(); recheckAfterRuleChange();
    });
  });

  // 合算（社員＋キャスト）切替
  tbody.querySelectorAll('.role-combined-input').forEach(el => {
    el.addEventListener('change', e => {
      const idx  = parseInt(e.target.dataset.idx);
      const type = AppState.shiftTypes[idx];
      if (!type) return;
      if (!AppState.settings.combinedShifts) AppState.settings.combinedShifts = {};
      if (e.target.checked) AppState.settings.combinedShifts[type.key] = true;
      else delete AppState.settings.combinedShifts[type.key];
      renderRoleTable(); // キャスト欄の有効/無効表示を更新
      autoSave(); recheckAfterRuleChange();
    });
  });

  // 労働時間（h/コマ）
  tbody.querySelectorAll('.role-hours-input').forEach(el => {
    el.addEventListener('change', e => {
      const idx  = parseInt(e.target.dataset.idx);
      const type = AppState.shiftTypes[idx];
      if (!type) return;
      type.workHours = parseFloat(e.target.value) || 0;
      autoSave();
    });
  });

  // 削除
  tbody.querySelectorAll('[data-del-idx]').forEach(btn => {
    btn.addEventListener('click', e => {
      const b    = e.target.closest('[data-del-idx]');
      const idx  = parseInt(b.dataset.delIdx);
      const type = AppState.shiftTypes[idx];
      if (!type) return;
      if (confirm(`シフト「${shiftSymOf(type)}」を削除しますか？`)) {
        delete AppState.roleRequirements[type.key];
        if (AppState.roleRequirementsCast) delete AppState.roleRequirementsCast[type.key];
        if (AppState.dailyRequirements) delete AppState.dailyRequirements[type.key];
        if (AppState.dailyRequirementsCast) delete AppState.dailyRequirementsCast[type.key];
        if (AppState.dailyShiftSkills) delete AppState.dailyShiftSkills[type.key];   // 日ごとに要るスキル（v264）
        AppState.shiftTypes.splice(idx, 1);
        renderRoleTable();
        autoSave(); recheckAfterRuleChange();
        toast(`「${shiftSymOf(type)}」を削除しました`, 'info');
      }
    });
  });
}

// ===== 日別必要人数パネル =====

function toggleDailyReqPanel() {
  const panel  = document.getElementById('dailyReqPanel');
  const toggle = document.getElementById('dailyReqToggle');
  if (!panel) return;
  const open = panel.style.display === 'none';
  panel.style.display = open ? '' : 'none';
  if (toggle) toggle.textContent = open ? '▼ 折りたたむ' : '▶ 展開';
  if (open) renderDailyReqPanel();
}

// その日の必要人数の「上書きが無いときの数」（必要人数のルールが当たればルールの数、無ければ既定）と、当たったルール。
// ⑥のシフト表の必要人数の行と②の日別必要人数の表は、入れた数がこの数と同じときだけ上書きを消す。
// 以前は既定と比べていたため、ルールが当たる日に既定と同じ数を入れると上書きが消えて、ルールの数に戻っていた。
// getDayReq（その日の手入力 → ルール → 既定）はそのまま使う。
function dayReqBase(reqs, key, day) {
  const base = Number(getDayReq(reqs || {}, null, key, day)) || 0;
  const ruleTo = (typeof getRuleReq === 'function') ? getRuleReq(key, day) : null;
  if (ruleTo == null) return { base, rule: null };
  const names = ((typeof rulesForDay === 'function') ? rulesForDay(key, day) : [])
    .filter(r => parseInt(r.to) === ruleTo).map(r => String(r.name || '').trim() || '名前なし');
  return { base, rule: { to: ruleTo, names } };
}
/** ルールで決まっている日の説明（title に出す）。def はふだん（既定）の人数 */
function dayReqRuleText(info, def) {
  if (!info || !info.rule) return '';
  return `必要人数のルール${info.rule.names.map(n => `「${n}」`).join('')}で${info.rule.to}人（ふだんは${def}人）`;
}

// ②の日別必要人数の欄の見た目と説明（上書き=黒太字＋黄背景 / ルールの日=点線の下線 / ふだん=薄字）
function _dailyReqStyle(isOv, isRule) {
  return 'width:42px;text-align:center;border:none;background:transparent;font-size:13px;' +
    (isOv ? 'font-weight:700;color:var(--text)'
          : isRule ? 'font-weight:700;color:var(--text-soft);text-decoration:underline dotted'
                   : 'font-weight:400;color:var(--text-muted)');
}
function _dailyReqTitle(isOv, override, base, ruleText) {
  if (isOv) return `この日だけ ${override}人（上書きを消すと ${base}人${ruleText ? '・ルールの数' : ''}）`;
  return ruleText || `ふだんの数（${base}人）`;
}

// ===== 日ごとに要るスキル（v264）の画面 =====
// ②の「日別必要人数（上書き設定）」の中に置く。ふだんは折りたたみの中で目立たず、使う日だけ選ぶ。
/** いまの月の指定の一覧（日 → シフトの並び順）。[{ d, k, skills }] */
function listDayShiftSkills() {
  const days = getDaysInMonth(AppState.settings.targetMonth) || 31;
  const order = (AppState.shiftTypes || []).map(t => t.key);
  const m = AppState.dailyShiftSkills || {};
  const out = [];
  Object.keys(m).forEach(k => Object.keys(m[k] || {}).forEach(ds => {
    const d = parseInt(ds, 10), sk = m[k][ds];
    if (d >= 1 && d <= days && Array.isArray(sk) && sk.length) out.push({ d, k, skills: sk });
  }));
  return out.sort((a, b) => (a.d - b.d) || (order.indexOf(a.k) - order.indexOf(b.k)));
}
/** 「S営業」「P営業」のどれか（1つなら「S営業」） */
function daySkillWords(skills) {
  return skills.map(n => `「${n}」`).join('') + (skills.length > 1 ? 'のどれか' : '');
}
/** マスの title に足す文。指定が無ければ '' */
function daySkillTitle(key, d) {
  const sk = daySkillsFor(key, d);
  return sk ? `要るスキル：${daySkillWords(sk)}を持つ人だけ` : '';
}
/** その日そのシフトに入れる人（担当していて、要るスキルを持つ人）の数。部門をまたいで数える */
function daySkillCapable(key, d) {
  return (AppState.staff || []).filter(s => (s.allowedShifts || []).includes(key) && hasDaySkill(s, key, d)).length;
}
function dayShiftSkillsSectionHtml(days, types) {
  const names = [];
  (AppState.skills || []).forEach(sk => { if (sk && sk.name && names.indexOf(sk.name) < 0) names.push(sk.name); });
  const list = listDayShiftSkills();
  const wd = d => getWeekdayLabel(getWeekday(AppState.settings.targetMonth, d));
  const rows = list.map(x => {
    const n = daySkillCapable(x.k, x.d);
    return `<li class="dss-row"><span><b>${x.d}日（${wd(x.d)}）</b> ${escapeHtml(shiftSym(x.k))}：${escapeHtml(daySkillWords(x.skills))}を持つ人だけ`
      + `<span class="hint">（入れる人 ${n}人${n === 0 ? '・だれも入れません' : ''}）</span></span>`
      + `<button type="button" class="btn btn-ghost" data-dss-del="${escapeHtml(x.k)}|${x.d}">外す</button></li>`;
  }).join('');
  const dayOpts = Array.from({ length: days }, (_, i) => i + 1).map(d => `<option value="${d}">${d}日（${wd(d)}）</option>`).join('');
  const shiftOpts = types.map(t => `<option value="${escapeHtml(t.key)}">${escapeHtml(shiftSymOf(t))}（${escapeHtml(t.label || '')}）</option>`).join('');
  const skillChecks = names.map(n => `<label class="dss-skill"><input type="checkbox" data-dss-skill="${escapeHtml(n)}"> ${escapeHtml(n)}</label>`).join('');
  return `<div class="dss-box" id="dssBox">
    <h4 style="margin:14px 0 4px">日ごとに要るスキル</h4>
    <p class="hint" style="margin:0 0 6px">その日のそのシフトに入れる人を、スキルで絞ります（例：入れ替えの日の深夜は「S営業」か「P営業」を持つ人だけ）。いくつか選ぶと「どれか1つを持っていればよい」になります。選んでいない日・シフトは今までどおりです。社員・キャストの両方に当てます。</p>
    ${list.length ? `<ul class="dss-list" id="dssList">${rows}</ul>` : '<p class="hint" id="dssList" style="margin:0 0 6px">いまは指定がありません。</p>'}
    ${names.length ? `<div class="dss-add">
      <label>日 <select id="dssDay">${dayOpts}</select></label>
      <label>シフト <select id="dssShift">${shiftOpts}</select></label>
      <span class="dss-skills">要るスキル ${skillChecks}</span>
      <button type="button" class="btn" id="dssAdd">${uiIcon('plus')}この日に指定する</button>
    </div>
    <div id="dssMsg" class="dss-msg" role="status" style="display:none"></div>`
    : '<p class="hint" style="margin:0">スキルがまだありません。先に「スタッフ管理」の「スキル設定」でスキルを作ってください。</p>'}
  </div>`;
}
function wireDayShiftSkillsSection(container) {
  const box = container.querySelector('#dssBox');
  if (!box) return;
  const say = (msg, bad) => {
    const m = box.querySelector('#dssMsg'); if (!m) return;
    m.textContent = msg; m.style.display = msg ? 'block' : 'none'; m.classList.toggle('bad', !!bad);
  };
  const after = (msg) => {
    autoSave();
    renderDailyReqPanel();                         // 一覧とマスの印を描き直す
    recheckAfterRuleChange({ fromDailyPanel: true });   // いまの表のエラーを数え直す（⑥の印も描き直す）
    const m2 = document.querySelector('#dssBox #dssMsg');
    if (m2 && msg) { m2.textContent = msg; m2.style.display = 'block'; }
  };
  const add = box.querySelector('#dssAdd');
  if (add) add.addEventListener('click', () => {
    const d = parseInt(box.querySelector('#dssDay').value, 10);
    const k = box.querySelector('#dssShift').value;
    const sk = Array.from(box.querySelectorAll('[data-dss-skill]:checked')).map(c => c.dataset.dssSkill);
    if (!(d >= 1) || !k) return;
    if (!sk.length) { say('要るスキルを1つ以上選んでください', true); return; }
    if (!AppState.dailyShiftSkills) AppState.dailyShiftSkills = {};
    const had = !!daySkillsFor(k, d);
    (AppState.dailyShiftSkills[k] = AppState.dailyShiftSkills[k] || {})[d] = sk;
    const n = daySkillCapable(k, d);
    after(`${d}日の${shiftSym(k)}は、${daySkillWords(sk)}を持つ人だけにしました${had ? '（前の指定を置き換えました）' : ''}。入れる人 ${n}人` +
          (n === 0 ? '。だれも入れないので、その日は人員不足になります' : ''));
  });
  box.querySelectorAll('[data-dss-del]').forEach(b => b.addEventListener('click', () => {
    const [k, ds] = b.dataset.dssDel.split('|');
    const m = AppState.dailyShiftSkills || {};
    if (!m[k] || !m[k][ds]) return;
    delete m[k][ds];
    if (!Object.keys(m[k]).length) delete m[k];
    after(`${ds}日の${shiftSym(k)}の指定を外しました（だれでも入れるようになります）`);
  }));
}

function renderDailyReqPanel() {
  // 描き直しても、入れていたマスに入力の場所を戻す（v273）
  const keep = _rqSaveFocus();
  try { _renderDailyReqPanelInner(); } finally { _rqRestoreFocus(keep); _rqPaint(); }
}
function _renderDailyReqPanelInner() {
  const container = document.getElementById('dailyReqContent');
  if (!container) return;
  const days = getDaysInMonth(AppState.settings.targetMonth);
  if (!days) { container.innerHTML = '<p class="hint">先に対象年月を設定してください。</p>'; return; }

  const countableTypes = AppState.shiftTypes.filter(t => t.countForStaff && !t.isTraining);
  if (!countableTypes.length) { container.innerHTML = '<p class="hint">集計対象のシフト種別がありません。</p>'; return; }

  let html = '<div style="overflow-x:auto">';
  // クリアボタン
  html += `<div style="margin-bottom:8px">
    <button id="btnClearDailyReq" class="btn" style="font-size:13px">${uiIcon('trash')}上書き設定を全てクリア</button>
    <span class="hint" style="margin-left:8px">上書きしたセルだけ削除し、ルールか通常の人数に戻します（点線の下線は、必要人数のルールで決まっている日）</span>
  </div>`;
  html += '<table class="dailyreq-table" style="border-collapse:collapse;font-size:12px">';
  // ヘッダー1段目: 日付（曜日で色分け）
  html += '<thead><tr><th style="padding:4px 6px;border:1px solid var(--border);background:var(--surface-3);position:sticky;left:0;z-index:1">シフト / 部門</th>';
  for (let d = 1; d <= days; d++) {
    const w = getWeekday(AppState.settings.targetMonth, d);
    const bg = 'var(--surface-3)';
    const fg = w === 0 ? 'var(--sun)' : (w === 6 ? 'var(--sat)' : 'var(--text-soft)');
    html += `<th style="padding:2px 4px;border:1px solid var(--border);background:${bg};color:${fg};text-align:center">${d}</th>`;
  }
  html += '</tr>';
  // ヘッダー2段目: 曜日
  html += '<tr><th style="padding:2px 6px;border:1px solid var(--border);background:var(--surface-2);position:sticky;left:0;z-index:1"></th>';
  for (let d = 1; d <= days; d++) {
    const w = getWeekday(AppState.settings.targetMonth, d);
    const color = w === 0 ? 'var(--sun)' : (w === 6 ? 'var(--sat)' : 'var(--text-soft)');
    const bg = 'var(--surface-2)';
    html += `<th style="padding:2px 4px;border:1px solid var(--border);background:${bg};text-align:center;color:${color};font-weight:700">${getWeekdayLabel(w)}</th>`;
  }
  html += '</tr></thead><tbody>';

  ['employee','cast'].forEach(dept => {
    const baseReqs = dept === 'employee' ? AppState.roleRequirements : (AppState.roleRequirementsCast || {});
    const dailyMap = dept === 'employee' ? (AppState.dailyRequirements || {}) : (AppState.dailyRequirementsCast || {});
    const deptLabel = dept === 'employee' ? '社員' : 'キャスト';
    countableTypes.forEach(type => {
      const defaultVal = baseReqs[type.key] || 0;
      if (!defaultVal && dept === 'cast') return;
      html += `<tr><td style="padding:4px 6px;border:1px solid var(--border);white-space:nowrap;position:sticky;left:0;background:var(--surface);z-index:1">${escapeHtml(shiftSymOf(type))}（${deptLabel}・通常: ${escapeHtml(defaultVal)}）</td>`;
      for (let d = 1; d <= days; d++) {
        const w = getWeekday(AppState.settings.targetMonth, d);
        const override = (dailyMap[type.key] || {})[d];
        const isOv = override != null;
        // 上書きが無いときの数（ルールが当たればルールの数。⑥の数と同じ）
        const bInfo = dayReqBase(baseReqs, type.key, d);
        const ruleText = dayReqRuleText(bInfo, defaultVal);
        // 全セルに数字を表示（通常=グレー / ルールの日=点線の下線 / 上書き=黒太字＋黄背景）
        const cellBg = isOv ? 'var(--accent-soft)' : ((w === 0 || w === 6) ? 'var(--surface-2)' : 'var(--surface)');
        // 日ごとに要るスキル（v264）の日は、マスを点線の枠で囲み、title に要るスキルを書く
        const dsT = daySkillTitle(type.key, d);
        html += `<td style="padding:1px;border:1px solid var(--border);background:${cellBg}"${dsT ? ' class="ds-mark"' : ''}>
          <input type="number" min="0" max="99" enterkeyhint="next" autocomplete="off"
            value="${escapeHtml(isOv ? override : bInfo.base)}"
            data-shift="${escapeHtml(type.key)}" data-day="${d}" data-dept="${dept}" data-default="${escapeHtml(defaultVal)}"
            data-base="${escapeHtml(bInfo.base)}" data-rule-text="${escapeHtml(ruleText)}"
            title="${escapeHtml(_dailyReqTitle(isOv, override, bInfo.base, ruleText) + (dsT ? '／' + dsT : ''))}"
            class="daily-req-input" style="${_dailyReqStyle(isOv, !!ruleText)}"/>
        </td>`;
      }
      html += '</tr>';
    });
  });

  // ── スキル要件の日別上書き（目標人数 / 最低ライン）──
  (AppState.skills || []).forEach(sk => {
    const bandLabel = (sk.target || 'late') === 'early' ? '早番' : '遅番';
    [['req', '目標人数'], ['min', '最低ライン']].forEach(([field, fLabel]) => {
      const baseNeed = (sk.req != null ? sk.req : sk.lateReq) || 0;
      const baseVal  = field === 'req' ? baseNeed
                     : ((sk.min != null && sk.min >= 0) ? sk.min : baseNeed);
      html += `<tr><td style="padding:4px 6px;border:1px solid var(--border);white-space:nowrap;position:sticky;left:0;background:var(--surface-2);z-index:1">`
            + `スキル：${escapeHtml(sk.name)}（${bandLabel}・${fLabel}・通常: ${escapeHtml(baseVal)}）</td>`;
      for (let d = 1; d <= days; d++) {
        const w  = getWeekday(AppState.settings.targetMonth, d);
        const ov = ((AppState.dailySkills || {})[sk.name] || {})[d] || {};
        const override = ov[field];
        const isOv = override != null;
        const cellBg = isOv ? 'var(--accent-soft)' : ((w === 0 || w === 6) ? 'var(--surface-2)' : 'var(--surface)');
        html += `<td style="padding:1px;border:1px solid var(--border);background:${cellBg}">
          <input type="number" min="0" max="99" enterkeyhint="next" autocomplete="off"
            value="${escapeHtml(isOv ? override : baseVal)}"
            data-skill="${escapeHtml(sk.name)}" data-sfield="${field}" data-day="${d}" data-default="${escapeHtml(baseVal)}"
            class="daily-skill-input" style="width:42px;text-align:center;border:none;background:transparent;font-size:13px;font-weight:${isOv ? '700' : '400'};color:${isOv ? 'var(--text)' : 'var(--text-muted)'}"/>
        </td>`;
      }
      html += '</tr>';
    });
  });

  html += '</tbody></table></div>';
  if ((AppState.skills || []).length) {
    html += `<p class="hint" style="margin-top:6px">「スキル：」の行はスキル要件です。忙しい日だけ「目標人数」を増やす、閑散日は下げる、といった調整ができます（最低ラインは目標を超えません）。</p>`;
  }
  html += dayShiftSkillsSectionHtml(days, countableTypes);   // 日ごとに要るスキル（v264）
  container.innerHTML = html;
  wireDayShiftSkillsSection(container);

  // スキル要件の日別上書き（決める処理は _dailySkillCommit。まとめて入れるときも同じ処理を使う。v273）
  container.querySelectorAll('.daily-skill-input').forEach(el => {
    el.addEventListener('change', e => {
      const dl = _dailySkillCommit(e.target);
      if (dl) recordDeltaHistory([dl]);   // 元に戻すで戻せるように（v273）
      autoSave(); recheckAfterRuleChange({ fromDailyPanel: true });
    });
  });

  // 全クリアボタン
  const btnClear = container.querySelector('#btnClearDailyReq');
  if (btnClear) {
    btnClear.addEventListener('click', () => {
      const emp  = Object.keys(AppState.dailyRequirements || {}).some(k => Object.keys(AppState.dailyRequirements[k] || {}).length > 0);
      const cast = Object.keys(AppState.dailyRequirementsCast || {}).some(k => Object.keys(AppState.dailyRequirementsCast[k] || {}).length > 0);
      const skl  = Object.keys(AppState.dailySkills || {}).some(k => Object.keys(AppState.dailySkills[k] || {}).length > 0);
      if (!emp && !cast && !skl) { toast('上書き設定はありません', 'info'); return; }
      if (!confirm('日別の上書き設定を全てクリアしますか？（スキル要件の日別設定も含みます）\nデフォルト必要人数には影響しません。')) return;
      AppState.dailyRequirements     = {};
      AppState.dailyRequirementsCast = {};
      AppState.dailySkills           = {};
      autoSave();
      renderDailyReqPanel();
      recheckAfterRuleChange();
      toast('日別上書き設定をクリアしました', 'success');
    });
  }

  container.querySelectorAll('.daily-req-input').forEach(el => {
    el.addEventListener('change', e => {
      const dl = _dailyReqCommit(e.target);
      if (dl) recordDeltaHistory([dl]);   // 元に戻すで戻せるように（v273）
      autoSave(); recheckAfterRuleChange({ fromDailyPanel: true });
    });
  });
}
/**
 * ②の日別必要人数の欄の数を決める（v273 で change の処理から分けた。決め方は前と同じ）。
 * 空欄・「-」・上書きが無いときの数と同じ → 上書き解除。それ以外 → 上書き保存（v262）。
 * 変えた所を元に戻すの履歴の形 [種類, シフト, 日, 前, 後] で返す（変わらなければ null）
 */
function _dailyReqCommit(el) {
  const sh   = el.dataset.shift;
  const day  = parseInt(el.dataset.day);
  const dept = el.dataset.dept;
  const def  = parseInt(el.dataset.default) || 0;
  const b0   = parseInt(el.dataset.base);
  const base = isNaN(b0) ? def : b0;   // 上書きが無いときの数（ルールが当たればルールの数）
  const ruleText = el.dataset.ruleText || '';
  const val  = el.value.trim();
  const kind = dept === 'employee' ? 'dailyRequirements' : 'dailyRequirementsCast';
  const map  = dept === 'employee' ? AppState.dailyRequirements : AppState.dailyRequirementsCast;
  if (!map[sh]) map[sh] = {};
  const before = map[sh][day];
  // （既定と比べると、ルールの日に既定の数を入れられなかった。⑥の行と同じ決め方）
  const num = parseInt(val);
  const hasOverride = !(val === '' || val === '-' || isNaN(num) || num === base);
  if (!hasOverride) {
    delete map[sh][day];
    if (val === '' || val === '-' || isNaN(num)) el.value = base; // 空なら上書きが無いときの数を表示に戻す
  } else {
    map[sh][day] = num;
  }
  // 見た目を即反映（上書きあり=黒太字＋黄背景 / ルールの日=点線の下線 / ふだん=薄字）
  const w = getWeekday(AppState.settings.targetMonth, day);
  el.style.cssText = _dailyReqStyle(hasOverride, !!ruleText);
  el.title = _dailyReqTitle(hasOverride, num, base, ruleText);
  const cell = el.closest('td');
  if (cell) cell.style.background = hasOverride ? 'var(--accent-soft)'
    : ((w === 0 || w === 6) ? 'var(--surface-2)' : 'var(--surface)');
  const after = map[sh][day];
  return before === after ? null : [kind, sh, String(day), before, after];
}
/** ②のスキル要件の日別上書き（目標人数・最低ライン）の欄の数を決める。変えた所を ['dailySkills', [スキル, 欄], 日, 前, 後] で返す */
function _dailySkillCommit(el) {
  const name  = el.dataset.skill;
  const field = el.dataset.sfield;
  const day   = parseInt(el.dataset.day);
  const def   = parseInt(el.dataset.default) || 0;
  const val   = el.value.trim();
  if (!AppState.dailySkills) AppState.dailySkills = {};
  if (!AppState.dailySkills[name]) AppState.dailySkills[name] = {};
  const map = AppState.dailySkills[name];
  const before = (map[day] || {})[field];
  const num = parseInt(val);
  const hasOverride = !(val === '' || val === '-' || isNaN(num) || num === def);
  if (!hasOverride) {
    if (map[day]) { delete map[day][field]; if (!Object.keys(map[day]).length) delete map[day]; }
    if (val === '' || val === '-') el.value = def;
  } else {
    if (!map[day]) map[day] = {};
    map[day][field] = num;
  }
  const w = getWeekday(AppState.settings.targetMonth, day);
  el.style.fontWeight = hasOverride ? '700' : '400';
  el.style.color      = hasOverride ? 'var(--text)' : 'var(--text-muted)';
  const cell = el.closest('td');
  if (cell) cell.style.background = hasOverride ? 'var(--accent-soft)'
    : ((w === 0 || w === 6) ? 'var(--surface-2)' : 'var(--surface)');
  const after = (map[day] || {})[field];
  return before === after ? null : ['dailySkills', [name, field], String(day), before, after];
}

// ===== 日別の必要人数を、キーボードで続けて入れる（v273） =====
// ②の日別必要人数の表（.daily-req-input・.daily-skill-input）と、⑥の必要人数の行（.summary-req-input）で同じ動き。
//  ・クリック・Tab で入ると数字を全部選ぶ（打つと置き換わる。前はクリックだと後ろにつながり「1」に「2」で「21」になった）
//  ・Enter で決めて同じ行の次の日、Shift+Enter で前の日。月の最初・最後の日では、その日にとどまる（決めるのは同じ）
//  ・↑↓ で同じ日の上・下の行へ（数字は変えない）。いちばん上・下の行ではとどまる。ホイールでも数字を変えない（ページを送る）
//  ・同じ行の何日かを選ぶ: Shift を押しながら日をクリック・なぞる・Shift+←→。数字を打って Enter で選んだ日すべてに入れる。Esc でやめる
// 決め方（上書きが無いときの数と同じなら上書きを消す。v262）は、各欄の決める処理（_dailyReqCommit・_dailySkillCommit・_summaryReqCommit）のまま。
// ⑥は決めると表を描き直すので、描き直したあとも同じマスに入力の場所を戻す（renderResultTable の _rqSaveFocus・_rqRestoreFocus）。
// 計算中は今までどおり欄の入力を止める（milp.v6.js の鍵。Enter・↑↓で場所を移るのは通す）。
const RQ_SEL = '.daily-req-input, .daily-skill-input, .summary-req-input';
const RQ_SEP = '\u0001';
let _rqRange = null;     // まとめて入れる日: { g: 'r'（⑥）／'d'（②）, row: 行, a: 選び始めた日, b: いまの日 }
let _rqDrag = null;      // なぞって選んでいる間: { g, row, a }
let _rqPointer = '';     // 直前に押したもの（mouse／touch／pen）
let _rqRestoring = false;
const _rqStart = new WeakMap();   // 欄に入ったときの値（Esc で戻す・打った途中の数字を運ぶ）

const _rqIs = (el) => !!(el && el.matches && el.matches(RQ_SEL));
function _rqG(el) { return el.classList.contains('summary-req-input') ? 'r' : 'd'; }
function _rqRowId(el) {
  const d = el.dataset;
  if (el.classList.contains('summary-req-input')) return ['s', d.gkey, d.key].join(RQ_SEP);
  if (el.classList.contains('daily-req-input')) return ['d', d.dept, d.shift].join(RQ_SEP);
  return ['k', d.skill, d.sfield].join(RQ_SEP);
}
function _rqGridEl(g) { return g === 'r' ? document.getElementById('resultTable') : document.querySelector('#dailyReqContent .dailyreq-table'); }
/** 表の欄を行ごとに: 行 → { 日: 欄 }（並びは画面の上から） */
function _rqRows(g) {
  const rows = new Map(), grid = _rqGridEl(g);
  if (!grid) return rows;
  grid.querySelectorAll(RQ_SEL).forEach(el => {
    const r = _rqRowId(el);
    if (!rows.has(r)) rows.set(r, {});
    rows.get(r)[parseInt(el.dataset.day, 10)] = el;
  });
  return rows;
}
function _rqFind(g, row, day) { const r = _rqRows(g).get(row); return r ? (r[day] || null) : null; }
function _rqSelectAll(el) { try { el.select(); } catch (_) {} }
const _rqDirty = (el) => { const s = _rqStart.get(el); return s != null && el.value !== s; };

/** その欄へ入力の場所を移し、数字を全部選ぶ。前の欄の決める処理（change）は、離れたときに今までどおり走る */
function _rqFocus(el) {
  if (!el) return;
  const g = _rqG(el), row = _rqRowId(el), day = parseInt(el.dataset.day, 10);
  el.focus({ preventScroll: true });
  if (!el.isConnected || document.activeElement !== el) {   // 前の欄の処理で表が描き直されていたら、同じマスを探し直す
    el = _rqFind(g, row, day);
    if (!el) return;
    el.focus({ preventScroll: true });
  }
  _rqSelectAll(el);
  _rqKeepVisible(el);
}
/** 打った途中の数字を、別の日の欄へ運ぶ（まとめて選ぶ日を広げたとき。前の欄には入れない） */
function _rqFocusCarry(from, to) {
  const typed = _rqIs(from) && _rqDirty(from) ? from.value : null;
  if (typed != null) from.value = _rqStart.get(from);   // 前の欄は入ったときの数に戻す（離れても決める処理が走らない）
  _rqFocus(to);
  const cur = document.activeElement;
  if (typed != null && _rqIs(cur)) { cur.value = typed; _rqSelectAll(cur); }
}
/** 今の欄を決めて、上下（dRow）・前後（dDay）の欄へ。行の端・月の端では、その欄にとどまる */
function _rqStep(el, dRow, dDay) {
  const g = _rqG(el), row = _rqRowId(el), day = parseInt(el.dataset.day, 10);
  const rows = _rqRows(g), ids = [...rows.keys()];
  const i = ids.indexOf(row) + dRow, d = day + dDay;
  const t = i >= 0 && i < ids.length ? rows.get(ids[i])[d] : null;
  if (t && t !== el) { _rqFocus(t); return; }
  // とどまるときも、打った数字は決める（離れて戻ると、決める処理が走る）
  if (_rqDirty(el)) { el.blur(); _rqFocus(_rqFind(g, row, day) || el); }
  else { _rqSelectAll(el); _rqKeepVisible(el); }
}
/** まとめて入れる日の色を付け直す（描き直したあとも） */
function _rqPaint() {
  document.querySelectorAll('td.rq-sel').forEach(td => td.classList.remove('rq-sel'));
  const r = _rqRange;
  if (!r) return;
  const cells = _rqRows(r.g).get(r.row);
  if (!cells) { _rqRange = null; return; }
  for (let d = Math.min(r.a, r.b); d <= Math.max(r.a, r.b); d++) { const td = cells[d] && cells[d].closest('td'); if (td) td.classList.add('rq-sel'); }
}
function _rqClearRange() { if (_rqRange) { _rqRange = null; _rqPaint(); } }
function _rqInRange(el) {
  const r = _rqRange;
  if (!r || !_rqIs(el) || _rqG(el) !== r.g || _rqRowId(el) !== r.row) return false;
  const d = parseInt(el.dataset.day, 10);
  return d >= Math.min(r.a, r.b) && d <= Math.max(r.a, r.b);
}
/** 選んだ日すべてに、今の欄の数字を入れる（Enter）。決め方は1日ずつのときと同じ。元に戻すの履歴には1回分で積む */
function _rqApplyRange(el) {
  const r = _rqRange;
  if (!r) return;
  if (typeof calcBusy === 'function' && calcBusy()) { calcBusyToast(); return; }
  const g = r.g, row = r.row, lo = Math.min(r.a, r.b), hi = Math.max(r.a, r.b);
  const cellsOf = _rqRows(g).get(row) || {};
  const cells = [];
  for (let d = lo; d <= hi; d++) if (cellsOf[d]) cells.push(cellsOf[d]);
  const val = el.value;
  // v272 の「きつい日の知らせ」: 変える前の数を控える（各欄の change を通らないため）
  if (typeof _tightOnEvent === 'function') _tightOnEvent({ type: 'change', target: el });
  // 今の欄は入ったときの数に戻してから離れる（離れたときに1日分だけ決める処理が走らないように）
  if (_rqStart.has(el)) el.value = _rqStart.get(el);
  el.blur();
  _rqRange = null; _rqPaint();
  const kind = el.classList.contains('summary-req-input') ? 's' : el.classList.contains('daily-req-input') ? 'd' : 'k';
  const res = cells.map(c => {
    c.value = val;
    if (kind === 's') return _summaryReqCommit(c);
    return { delta: kind === 'd' ? _dailyReqCommit(c) : _dailySkillCommit(c) };
  });
  const deltas = res.map(x => x.delta).filter(Boolean);
  if (deltas.length) recordDeltaHistory(deltas);
  if (kind === 's') _summaryReqAfter(res, true);
  else {
    autoSave(); recheckAfterRuleChange({ fromDailyPanel: true });
    _rqNoteRoles(cells, val, deltas);
  }
  // 選んだ日の次の日へ（月の最後の日まで選んだときは、最後の日にとどまる）
  _rqFocus(_rqFind(g, row, hi + 1) || _rqFind(g, row, hi));
}
/** ②でまとめて入れたあとの知らせ（表の上の文。元に戻すのボタンつき） */
let _rqRolesDelta = null;
function _rqNoteRoles(cells, val, deltas) {
  const box = document.getElementById('rqMsgRoles');
  if (!box) return;
  const c0 = cells[0], cz = cells[cells.length - 1];
  const rowName = (c0.closest('tr') && c0.closest('tr').firstElementChild) ? c0.closest('tr').firstElementChild.textContent.trim() : '';
  const days = `${c0.dataset.day}〜${cz.dataset.day}日（${cells.length}日分）`;
  const num = parseInt(String(val).trim());
  const what = isNaN(num) ? '上書きを消しました（ふだんの数・必要人数のルールの数に戻ります）' : `を ${num}人 にしました`;
  _rqRolesDelta = deltas.length ? deltas : null;
  box.hidden = false;
  box.innerHTML = `<span>${escapeHtml(`${days}の「${rowName}」${isNaN(num) ? 'の' : ''}${what}。`)}</span>`
    + (deltas.length ? '<button type="button" class="btn btn-ghost" data-rq-undo="1">元に戻す</button>' : '<span class="hint">（数は変わりませんでした）</span>');
}
if (typeof document !== 'undefined') {
  document.addEventListener('click', (e) => {
    const b = e.target && e.target.closest && e.target.closest('[data-rq-undo]');
    if (!b) return;
    const box = document.getElementById('rqMsgRoles');
    // いちばん新しい履歴が、そのまとめて入れた分のときだけ戻す（あとでほかの変更をしていたら、⑥の「元に戻す」で順に戻す）
    const top = _undoStack[_undoStack.length - 1];
    if (!_rqRolesDelta || !top || top.delta !== _rqRolesDelta) {
      if (box) box.innerHTML = '<span>そのあとにほかの変更があるので、ここでは戻せません。<b>シフト表</b>の「元に戻す」で、新しい順に戻してください。</span>';
      return;
    }
    undoShiftEdit();
    _rqRolesDelta = null;
    if (box) box.innerHTML = '<span>まとめて入れた分を元に戻しました（「やり直す」で、もう一度入れられます）。</span>';
  });
  // 押したものの種類を覚える（指で押したときは、キーボードを出すため、ふだんどおりに欄へ入れる）
  document.addEventListener('pointerdown', (e) => { _rqPointer = e.pointerType || ''; }, true);
  document.addEventListener('mousedown', (e) => {
    const el = _rqIs(e.target) ? e.target : null;
    if (!el || e.button !== 0 || (_rqPointer && _rqPointer !== 'mouse')) return;
    e.preventDefault();   // 数字の間に入らず、数字を全部選ぶ（打つと置き換わる）
    const g = _rqG(el), row = _rqRowId(el), day = parseInt(el.dataset.day, 10);
    const cur = document.activeElement;
    if (e.shiftKey) {
      const anchor = (_rqRange && _rqRange.g === g && _rqRange.row === row) ? _rqRange.a
        : (_rqIs(cur) && _rqG(cur) === g && _rqRowId(cur) === row ? parseInt(cur.dataset.day, 10) : null);
      if (anchor != null && anchor !== day) {
        _rqRange = { g, row, a: anchor, b: day };
        _rqPaint();
        _rqFocusCarry(cur, el);
        return;
      }
    }
    _rqClearRange();
    _rqDrag = { g, row, a: day };
    if (cur === el) { _rqSelectAll(el); return; }
    _rqFocus(el);
  });
  // なぞって選ぶ（同じ行の中だけ）
  document.addEventListener('mousemove', (e) => {
    if (!_rqDrag) return;
    if (!(e.buttons & 1)) { _rqDragEnd(); return; }
    const t = document.elementFromPoint(e.clientX, e.clientY);
    const el = _rqIs(t) ? t : (t && t.closest && t.closest('td') ? t.closest('td').querySelector(RQ_SEL) : null);
    if (!el || _rqG(el) !== _rqDrag.g || _rqRowId(el) !== _rqDrag.row) return;
    const d = parseInt(el.dataset.day, 10);
    if (!_rqRange && d === _rqDrag.a) return;
    if (_rqRange && _rqRange.b === d) return;
    _rqRange = { g: _rqDrag.g, row: _rqDrag.row, a: _rqDrag.a, b: d };
    _rqPaint();
  });
  document.addEventListener('mouseup', () => { if (_rqDrag) _rqDragEnd(); });
  // ホイールでは数字を変えない（ページを送る）。読み取りだけにしている間は、数字の欄がホイールで数を変えない
  document.addEventListener('wheel', (e) => {
    const el = _rqIs(e.target) ? e.target : null;
    if (!el || document.activeElement !== el || el.readOnly) return;
    el.readOnly = true;
    setTimeout(() => { el.readOnly = false; }, 0);
  }, { capture: true, passive: true });
  document.addEventListener('focusin', (e) => {
    const el = e.target;
    if (!_rqIs(el)) { if (_rqRange && !_rqDrag) _rqClearRange(); return; }
    if (_rqRange && !_rqInRange(el)) _rqClearRange();
    if (_rqRestoring) return;
    _rqStart.set(el, el.value);
    _rqSelectAll(el);
    // 指で押したときは、押したあとに字の間へ入ることがあるので、もう一度全部選ぶ
    if (_rqPointer && _rqPointer !== 'mouse') setTimeout(() => { if (document.activeElement === el && !_rqDirty(el)) _rqSelectAll(el); }, 60);
  });
  document.addEventListener('keydown', (e) => {
    const el = _rqIs(e.target) ? e.target : null;
    if (!el) return;
    if (e.isComposing || e.keyCode === 229) return;   // 日本語入力の確定中は、入力に任せる
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const g = _rqG(el), row = _rqRowId(el), day = parseInt(el.dataset.day, 10);
    if (e.key === 'Enter') {
      e.preventDefault();
      if (_rqRange && _rqInRange(el) && _rqRange.a !== _rqRange.b) { _rqApplyRange(el); return; }
      _rqClearRange();
      _rqStep(el, 0, e.shiftKey ? -1 : 1);
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();   // 数字を1つ増やす・減らすのはやめ、行を移る
      _rqClearRange();
      _rqStep(el, e.key === 'ArrowUp' ? -1 : 1, 0);
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && e.shiftKey) {
      e.preventDefault();
      const to = _rqFind(g, row, day + (e.key === 'ArrowLeft' ? -1 : 1));
      if (!to) return;
      const a = (_rqRange && _rqInRange(el)) ? _rqRange.a : day;
      _rqRange = { g, row, a, b: parseInt(to.dataset.day, 10) };
      if (_rqRange.a === _rqRange.b) _rqRange = null;
      _rqPaint();
      _rqFocusCarry(el, to);
    } else if (e.key === 'Escape') {
      const had = !!_rqRange, dirty = _rqDirty(el);
      if (!had && !dirty) return;
      e.preventDefault(); e.stopPropagation();   // 理由の枠を閉じる Esc とは分ける（もう一度押すと閉じる）
      _rqClearRange();
      if (dirty) el.value = _rqStart.get(el);
      _rqSelectAll(el);
    }
  });
}
function _rqDragEnd() {
  const dr = _rqDrag; _rqDrag = null;
  const r = _rqRange;
  if (!dr || !r || r.g !== dr.g || r.row !== dr.row) return;
  const end = _rqFind(r.g, r.row, r.b);
  if (end && document.activeElement !== end) _rqFocusCarry(document.activeElement, end);
}
/** 描き直す前に、入れている欄（と、⑥の「理由を見る」の数のボタン）を覚える */
function _rqSaveFocus() {
  const a = document.activeElement;
  if (_rqIs(a)) return { g: _rqG(a), row: _rqRowId(a), day: parseInt(a.dataset.day, 10), value: a.value, start: _rqStart.get(a) };
  if (a && a.matches && a.matches('[data-sw-day]')) return { sw: [a.dataset.swDay, a.dataset.swKey, a.dataset.swG] };
  return null;
}
/** 描き直したあとに、同じマスへ入力の場所を戻す（その間にほかの所へ移っていたら、何もしない） */
function _rqRestoreFocus(s) {
  if (!s) return;
  const a = document.activeElement;
  if (a && a !== document.body && a.isConnected) return;
  if (s.sw) {
    const b = Array.from(document.querySelectorAll('[data-sw-day]')).find(x => x.dataset.swDay === s.sw[0] && x.dataset.swKey === s.sw[1] && x.dataset.swG === s.sw[2]);
    if (b) b.focus({ preventScroll: true });
    return;
  }
  const el = _rqFind(s.g, s.row, s.day);
  if (!el) return;
  _rqRestoring = true;
  try { el.focus({ preventScroll: true }); } finally { _rqRestoring = false; }
  const start = s.start != null ? s.start : el.value;
  // まだ決めていない打った途中の数字は、そのまま残す
  if (s.value !== start) el.value = s.value;
  _rqStart.set(el, s.value !== start ? start : el.value);
  _rqSelectAll(el);
}
/**
 * 入れている欄が、画面の上のヘッダー・下に貼り付いた知らせ（v272）・理由の枠・左の名前の列に隠れないように送る。
 * 知らせは入れている途中に出ることがあるので、出したとき（renderTightAlert）にも呼ぶ
 */
function _rqKeepVisible(el) {
  el = el || document.activeElement;
  if (!_rqIs(el) || !el.isConnected) return;
  const r = el.getBoundingClientRect();
  if (!r.height) return;
  const head = document.querySelector('.app-header');
  const top = head ? Math.max(0, head.getBoundingClientRect().bottom) : 0;
  let bottom = window.innerHeight;
  document.querySelectorAll('.req-margin-alert:not([hidden]), #shortPanel:not([hidden])').forEach(b => {
    const br = b.getBoundingClientRect();
    if (br.height && br.top < bottom && br.bottom > r.top && br.left < r.right && br.right > r.left) bottom = Math.min(bottom, br.top);
  });
  if (r.bottom > bottom - 6) window.scrollBy(0, r.bottom - bottom + 12);
  else if (r.top < top + 6) window.scrollBy(0, r.top - top - 12);
  // 横: 表の枠の中で、左に貼り付いた名前の列の右へ
  const sc = el.closest('.table-wrap, #dailyReqContent > div');
  if (sc) {
    const sr = sc.getBoundingClientRect(), tr = el.closest('tr');
    const first = tr && tr.firstElementChild;
    const left = sr.left + (first && first !== el.closest('td') ? first.getBoundingClientRect().width : 0);
    const r2 = el.getBoundingClientRect();
    if (r2.left < left + 2) sc.scrollLeft -= (left - r2.left + 8);
    else if (r2.right > sr.right - 2) sc.scrollLeft += (r2.right - sr.right + 8);
  }
}


// ===== ③ スタッフ管理 =====
function setupStaffPanel() {
  // 前月末情報の取り込み（表示中のシフト表の末尾から算出）
  const $carry = document.getElementById('btnCarryOver');
  if ($carry) $carry.addEventListener('click', () => {
    if (!AppState.generated || !Object.keys(AppState.shifts || {}).length) {
      toast('先にシフト表を作成（または読込）してください', 'error');
      return;
    }
    const days = getDaysInMonth(AppState.settings.targetMonth);
    const info = calcPrevMonthEndFromShifts(AppState.shifts, days);
    const n = Object.keys(info).filter(id => info[id].cons > 0).length;
    if (!confirm(`表示中のシフト表の末尾から「前月末連勤日数／前月末シフト」を取り込みます。\n（${n}人が月末に連勤中）\n\n現在の入力値は上書きされます。よろしいですか？`)) return;
    applyPrevMonthEnd(info);
    renderStaffTable();
    recheckAfterRuleChange();   // 前月末の連勤は、月初の連勤の数え方に効く
    toast(`前月末情報を取り込みました（${n}人が連勤中）`, 'success', 4000);
  });

  document.getElementById('btnAddStaff').addEventListener('click', () => {
    AppState.staff.push({
      id:              newStaffId(),
      name:            '新規スタッフ',
      department:      'employee',
      positionType:    'staff',
      allowedShifts:   ['早', '遅'],
      maxOff:          9,
      paidLeave:       0,
      prefs:           ['早可', '遅可'],
      balance:         'balanced',
      prevConsecutive: 0,
      prevLastShift:   '',
      note:            '',
      skills:          [],
      personalMaxCons: 0,
      personalMaxOff: 0,
      needPairRest:    false,
      weekendPref:     '',
      restStyle:       '',
      pairRestTarget:  0,
    });
    renderStaffTable();
    autoSave();
  });

  setupSkillsPanel();
}

// ===== スキル設定（営業など、遅番に必要なスキル保有人数を管理） =====
// スキルの行に目標人数があるか（C8。目標0の行は、v245 までの「スキル追加」が足した写しのことが多い）
function _skillHasTarget(k) {
  return !!k && (parseInt(k.req != null ? k.req : k.lateReq) || 0) > 0;
}
// そのスキル名の日別指定が何日分あるか（中身の無い日・入れ物は数えない）
function _dailySkillDays(name) {
  const m = (AppState.dailySkills || {})[name];
  if (!m || typeof m !== 'object') return 0;
  return Object.keys(m).filter(d => { const o = m[d]; return o && typeof o === 'object' && (o.req != null || o.min != null); }).length;
}
function setupSkillsPanel() {
  const btn = document.getElementById('btnAddSkill');
  if (btn && !btn._wired) {
    btn._wired = true;
    btn.addEventListener('click', () => {
      if (!Array.isArray(AppState.skills)) AppState.skills = [];
      // A7: いつも「営業」にしていたので同じ名前が2つでき、改名・削除で元のスキルの保有者まで動いた。
      // 一覧・スタッフの持つスキル・日別指定のどれとも重ならない名前にする
      const used = new Set(AppState.skills.map(k => k.name));
      (AppState.staff || []).forEach(st => (st.skills || []).forEach(n => used.add(n)));
      Object.keys(AppState.dailySkills || {}).forEach(n => used.add(n));
      let name = '営業';
      for (let i = 2; used.has(name); i++) name = 'スキル' + i;
      ensureSkillSomuFlags();   // v269: 前の版のデータの既定（「営業」）を先に入れる。新しいスキルには「なるべく総務に入れない」を付けない
      AppState.skills.push({ name, target: 'late', req: 0, noSomu: false });
      renderSkillsPanel();
      renderStaffTable();
      autoSave(); recheckAfterRuleChange();
    });
  }
  renderSkillsPanel();
}

function renderSkillsPanel() {
  const container = document.getElementById('skillsList');
  if (!container) return;
  const skills = AppState.skills || [];
  if (skills.length === 0) {
    container.innerHTML = '<p class="hint">スキル未登録です。「＋スキル追加」で登録すると、各スタッフにチェック欄が増えます。</p>';
    return;
  }
  container.innerHTML = skills.map((sk, i) => {
    const target = sk.target || 'late';
    const req    = (sk.req != null ? sk.req : (sk.lateReq || 0));
    const min    = (sk.min != null ? sk.min : req);
    return `
    <div class="skill-row" style="display:flex;align-items:center;gap:8px;margin-bottom:6px;flex-wrap:wrap">
      <input type="text" value="${escapeHtml(sk.name)}" data-skill-idx="${i}" data-skill-field="name"
             style="width:140px" placeholder="スキル名（例: 営業）"/>
      <select data-skill-idx="${i}" data-skill-field="target" style="width:72px">
        <option value="late"  ${target === 'late'  ? 'selected' : ''}>遅番</option>
        <option value="early" ${target === 'early' ? 'selected' : ''}>早番</option>
      </select>
      <span class="hint">目標人数:</span>
      <input type="number" min="0" max="20" value="${escapeHtml(req)}" data-skill-idx="${i}" data-skill-field="req"
             style="width:56px"/>
      <span class="hint" title="この人数を下回ると「絶対」の違反。目標に届かなくても最低ライン以上なら「できれば」の違反どまり。">最低ライン:</span>
      <input type="number" min="0" max="20" value="${escapeHtml(min)}" data-skill-idx="${i}" data-skill-field="min"
             style="width:56px"/>
      <label class="hint" style="display:inline-flex;align-items:center;gap:4px;white-space:nowrap"
             title="表を作ったあとに総務の順番で入れ替えるとき、このスキルを持つ人を、この時間帯（${target === 'early' ? '早番' : '遅番'}）の総務に、あとから入れます（③の「総務の順番」が同じ人どうしのとき）">
        <input type="checkbox" data-skill-idx="${i}" data-skill-field="noSomu" ${isNoSomuSkill(sk) ? 'checked' : ''} style="margin:0"/>なるべく総務に入れない</label>
      <button class="btn-icon" data-skill-del="${i}" title="削除" aria-label="削除">${uiIcon('trash')}</button>
    </div>`;
  }).join('');

  // 早番/遅番の切替は <select> なので、input だけでなく select も拾う。
  // （ここが input だけだったため、時間帯を変えても保存されていなかった）
  container.querySelectorAll('input[data-skill-field], select[data-skill-field]').forEach(el => {
    el.addEventListener('change', e => {
      const idx   = parseInt(e.target.dataset.skillIdx);
      const field = e.target.dataset.skillField;
      if (!AppState.skills[idx]) return;
      const oldName = AppState.skills[idx].name;
      if (field === 'noSomu') {
        // v269: 総務の順番の入れ替えだけに使う（検査・生成には効かない）。前の版のデータの既定（「営業」）を先に入れてから変える
        ensureSkillSomuFlags();
        AppState.skills[idx].noSomu = e.target.checked;
        autoSave();
        return;
      }
      if (field === 'req') {
        AppState.skills[idx].req = parseInt(e.target.value) || 0;
        delete AppState.skills[idx].lateReq; // 旧フィールドを掃除
        // 目標を下げたら最低ラインが目標を超えないよう丸める
        if (AppState.skills[idx].min != null && AppState.skills[idx].min > AppState.skills[idx].req) {
          AppState.skills[idx].min = AppState.skills[idx].req;
        }
        renderSkillsPanel();
        if (typeof renderDailyReqPanel === 'function') renderDailyReqPanel();
      } else if (field === 'min') {
        let m = parseInt(e.target.value);
        if (isNaN(m) || m < 0) m = 0;
        const req = (AppState.skills[idx].req != null ? AppState.skills[idx].req : 0);
        AppState.skills[idx].min = Math.min(m, req); // 最低ライン ≤ 目標
        if (typeof renderDailyReqPanel === 'function') renderDailyReqPanel();
      } else if (field === 'target') {
        AppState.skills[idx].target = e.target.value;
        renderSkillsPanel();   // 「なるべく総務に入れない」の説明に時間帯を書いているので描き直す
        // 日別必要人数の表にも「早番/遅番」を出しているので、そちらも描き直す
        if (typeof renderDailyReqPanel === 'function') renderDailyReqPanel();
      } else {
        const newName = e.target.value.trim() || '無名';
        if (newName === oldName) { e.target.value = oldName; return; }
        // A7: 一覧のほかのスキルと同じ名前にはしない（保有者と日別指定が混ざる）
        if (AppState.skills.some((k, j) => j !== idx && k.name === newName)) {
          e.target.value = oldName;
          toast(`「${newName}」は、ほかのスキルの名前です。別の名前にしてください`, 'warning', 5000);
          return;
        }
        // 同じ名前のスキルがほかに残っているときは、保有者と日別指定はそちらのものとして動かさない（A7）。
        // C8: ただし、改名した行に目標があり、残る同じ名前の行がどれも目標0なら、改名した行が元のスキル
        // （v245 までの「スキル追加」は必ず「営業・目標0」を足していた）。保有者と日別指定を一緒に移す。
        const others = AppState.skills.filter((k, j) => j !== idx && k.name === oldName);
        const move = !others.length || (_skillHasTarget(AppState.skills[idx]) && others.every(k => !_skillHasTarget(k)));
        const oldHolders = AppState.staff.filter(s => Array.isArray(s.skills) && s.skills.includes(oldName)).length;
        const oldDays = _dailySkillDays(oldName);
        // 一覧に無いのに、スタッフや日別指定に残っている名前なら知らせる（空の入れ物だけなら聞かない）
        const holders = AppState.staff.filter(s => Array.isArray(s.skills) && s.skills.includes(newName)).length;
        const leftDays = _dailySkillDays(newName);
        if (holders || leftDays) {
          const lines = [`「${newName}」は、前に使っていた名前が残っています。`];
          if (holders) lines.push(`・「${newName}」を持つ人が ${holders}人 います。この人たちも、このスキルを持つことになります（拾います）。`);
          if (leftDays) lines.push((move && oldDays)
            ? `・「${newName}」の日別指定が ${leftDays}日分 残っています。「${oldName}」の日別指定（${oldDays}日分）で置き換えて、残っていた分は消します。`
            : `・「${newName}」の日別指定が ${leftDays}日分 残っています。このスキルの日別指定として使います（拾います）。`);
          if (!confirm(lines.join('\n') + '\nよいですか？')) {
            e.target.value = oldName;
            return;
          }
        }
        AppState.skills[idx].name = newName;
        if (move) {
        // スタッフが持つスキル名も追従させる（残っていた名前を前から持つ人は、重ねて持たせない）
        AppState.staff.forEach(s => {
          if (Array.isArray(s.skills)) {
            const j = s.skills.indexOf(oldName);
            if (j >= 0) { if (s.skills.includes(newName)) s.skills.splice(j, 1); else s.skills[j] = newName; }
          }
        });
        // 日別の上書き設定はスキル名で記録しているので、一緒に引っ越す（中身の無い入れ物は、残っていた分を消さない）
        if (AppState.dailySkills && oldName !== newName && AppState.dailySkills[oldName]) {
          if (oldDays || !AppState.dailySkills[newName]) AppState.dailySkills[newName] = AppState.dailySkills[oldName];
          delete AppState.dailySkills[oldName];
        }
        // 日ごとに要るスキル（v264）の名前も一緒に直す（移さないときは、元の名前のままにする）
        renameDayShiftSkill(oldName, newName);
        if (others.length) toast(`保有者（${oldHolders}人）と日別指定を「${newName}」に移しました。` +
          `同じ名前の「${oldName}」（目標0）は一覧に残っています。いらなければ削除してください`, 'info', 8000);
        } else {
          toast(`同じ名前の「${oldName}」がほかにもあるため（${_skillHasTarget(AppState.skills[idx])
                  ? 'どちらにも目標があります' : 'そちらが元のスキルです'}）、保有者（${oldHolders}人）と日別指定は「${oldName}」に残しました。` +
                `「${newName}」を持つ人は、スタッフ管理で選んでください`, 'info', 9000);
        }
        renderStaffTable();
        if (typeof renderDailyReqPanel === 'function') renderDailyReqPanel();
      }
      autoSave();
      recheckAfterRuleChange();   // 時間帯・目標人数・最低ライン・名前で、スキルのエラーの文と件数が変わる
    });
  });

  container.querySelectorAll('button[data-skill-del]').forEach(btn => {
    btn.addEventListener('click', e => {
      const idx = parseInt(e.target.closest('button[data-skill-del]').dataset.skillDel);
      const sk = AppState.skills[idx];
      if (!sk) return;
      if (!confirm(`スキル「${sk.name}」を削除しますか？`)) return;
      // A7: 同じ名前のスキルがほかに残るなら、一覧から外すだけ（保有者と日別指定はそちらのもの）
      const dup = AppState.skills.some((k, j) => j !== idx && k.name === sk.name);
      // スタッフからも除去
      if (!dup) AppState.staff.forEach(s => {
        if (Array.isArray(s.skills)) s.skills = s.skills.filter(n => n !== sk.name);
      });
      AppState.skills.splice(idx, 1);
      if (AppState.dailySkills && !dup) delete AppState.dailySkills[sk.name];   // 日別の上書きも消す
      // 日ごとに要るスキル（v264）からも外す（空になった指定は消す。その日そのシフトは、だれでも入れるようになる）
      const dsN = dup ? 0 : renameDayShiftSkill(sk.name, null);
      if (dsN) toast(`「日ごとに要るスキル」の ${dsN}か所 からも「${sk.name}」を外しました`, 'info', 6000);
      renderSkillsPanel();
      renderStaffTable();
      if (typeof renderDailyReqPanel === 'function') renderDailyReqPanel();
      autoSave(); recheckAfterRuleChange();
    });
  });
}

// 早遅バランスの選択肢ラベル。「早番多め（7：3）」のように割合を添えて分かりやすくする。
function balanceOptionLabel(v) {
  if (v.only) return v.label;   // 「早番のみ／遅番のみ」は比率ではないのでそのまま
  const e = Math.round(v.earlyRatio * 10), l = Math.round(v.lateRatio * 10);
  return `${v.label}（${e}：${l}）`;
}

function renderStaffTable() {
  const tbody = document.getElementById('staffTableBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  AppState.staff.forEach(s => {
    // allowedShifts チェックボックス群
    const checkboxes = AppState.shiftTypes.map(t => {
      const checked = (s.allowedShifts || []).includes(t.key);
      const bg = checked ? shiftToneVar(t.key) : 'var(--surface-3)';
      return `<label class="allowed-label" style="background:${bg}"
                     data-id="${s.id}" data-key="${escapeHtml(t.key)}">
        <input type="checkbox" data-allowed="${escapeHtml(t.key)}" data-id="${s.id}"
               ${checked ? 'checked' : ''} style="margin:0 2px 0 0"/>
        ${escapeHtml(shiftSymOf(t))}
      </label>`;
    }).join('');

    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>
        <input type="text" value="${escapeHtml(s.name)}"
               data-field="name" data-id="${s.id}" style="width:100%;min-width:80px"/>
      </td>
      <td>
        <select data-field="department" data-id="${s.id}" style="width:100%;min-width:80px">
          ${Object.entries(DEPARTMENTS).map(([k, v]) =>
            `<option value="${k}" ${getStaffDepartment(s) === k ? 'selected' : ''}>${v.label}</option>`
          ).join('')}
        </select>
      </td>
      <td>
        <select data-field="positionType" data-id="${s.id}" style="width:100%;min-width:72px">
          ${Object.entries(POSITION_TYPES).map(([k, v]) =>
            `<option value="${k}" ${s.positionType === k ? 'selected' : ''}>${v.label}</option>`
          ).join('')}
        </select>
      </td>
      <td>
        <div class="allowed-shifts-wrap">${checkboxes}</div>
      </td>
      <td>
        <div class="skill-checks" style="display:flex;flex-direction:column;gap:2px;min-width:70px">
          ${(AppState.skills || []).length === 0
            ? '<span class="hint" style="white-space:nowrap">—</span>'
            : (AppState.skills || []).map(sk =>
                `<label style="white-space:nowrap"><input type="checkbox" data-skill="${escapeHtml(sk.name)}" data-id="${s.id}"
                   ${(s.skills || []).includes(sk.name) ? 'checked' : ''}/>${escapeHtml(sk.name)}</label>`
              ).join('')}
        </div>
      </td>
      <td>
        <input type="number" min="0" max="31" value="${s.maxOff}"
               data-field="maxOff" data-id="${s.id}" style="width:50px"/>
      </td>
      <td>
        <input type="number" min="0" max="31" value="${s.paidLeave || 0}"
               data-field="paidLeave" data-id="${s.id}" style="width:50px"/>
      </td>
      <td>
        <div class="shift-pref">
          ${SHIFT_PREFS.map(p =>
            `<label><input type="checkbox" data-pref="${p}" data-id="${s.id}"
             ${(s.prefs || []).includes(p) ? 'checked' : ''}/>${p}</label>`
          ).join('')}
        </div>
      </td>
      <td>
        <select data-field="balance" data-id="${s.id}" style="min-width:168px"
                title="出勤日のうち 早番:遅番 をどの割合にするか（指定なし＝この人はバランスを気にしない）">
          <option value="off" ${(s.balance || 'balanced') === 'off' ? 'selected' : ''}>指定なし（OFF）</option>
          ${Object.entries(SHIFT_BALANCE).map(([k, v]) =>
            `<option value="${k}" ${(s.balance || 'balanced') === k ? 'selected' : ''}>${balanceOptionLabel(v)}</option>`
          ).join('')}
        </select>
      </td>
      <td>
        <input type="number" min="0" max="10" value="${s.personalMaxCons > 0 ? s.personalMaxCons : ''}"
               placeholder="全体" title="この人だけの連勤上限。空欄なら全体設定を使用"
               data-field="personalMaxCons" data-id="${s.id}" style="width:54px"/>
      </td>
      <td>
        <input type="number" min="0" max="15" value="${s.personalMaxOff > 0 ? s.personalMaxOff : ''}"
               placeholder="全体" title="この人だけの連休上限。有給が多い人は長めにしておくと、毎月同じ警告が出なくなります。空欄なら全体設定を使用"
               data-field="personalMaxOff" data-id="${s.id}" style="width:54px"/>
      </td>
      <td style="text-align:center">
        <input type="checkbox" data-prule="needPairRest" data-id="${s.id}"
               title="遅番→早番へ移るときは休み1日ではなく2連休以上を挟む"
               ${s.needPairRest ? 'checked' : ''}/>
      </td>
      <td>
        <select data-field="weekendPref" data-id="${s.id}" style="min-width:78px"
                title="土日をなるべく休みにする">
          <option value=""     ${!s.weekendPref            ? 'selected' : ''}>なし</option>
          <option value="soft" ${s.weekendPref === 'soft'  ? 'selected' : ''}>なるべく</option>
          <option value="hard" ${s.weekendPref === 'hard'  ? 'selected' : ''}>絶対</option>
        </select>
      </td>
      <td>
        <select data-field="restStyle" data-id="${s.id}" style="min-width:110px"
                title="連休派=休みをまとめる／分散派=3連勤前後でこまめに休む">
          <option value=""            ${!s.restStyle                    ? 'selected' : ''}>おまかせ</option>
          <option value="pair-soft"   ${s.restStyle === 'pair-soft'    ? 'selected' : ''}>なるべく連休</option>
          <option value="pair-hard"   ${s.restStyle === 'pair-hard'    ? 'selected' : ''}>必ず連休</option>
          <option value="spread-soft" ${s.restStyle === 'spread-soft'  ? 'selected' : ''}>なるべく分散</option>
          <option value="spread-hard" ${s.restStyle === 'spread-hard'  ? 'selected' : ''}>必ず分散(3連勤まで)</option>
        </select>
      </td>
      <td>
        <input type="number" min="0" max="10" value="${s.pairRestTarget > 0 ? s.pairRestTarget : ''}"
               placeholder="全体" title="この人だけの月の連休（2連休以上）目安回数。空欄なら全体設定"
               data-field="pairRestTarget" data-id="${s.id}" style="width:54px"/>
      </td>
      <td>
        <input type="number" min="0" max="6" value="${s.prevConsecutive || 0}"
               data-field="prevConsecutive" data-id="${s.id}" style="width:50px"/>
      </td>
      <td>
        <select data-field="prevLastShift" data-id="${s.id}"
                ${(s.prevConsecutive || 0) < 1 ? 'disabled title="前月末連勤日数が0（＝前月末は休み）のため選択できません"' : ''}>
          <option value=""  ${(s.prevLastShift || '') === ''  ? 'selected' : ''}>―</option>
          <option value="早" ${(s.prevLastShift || '') === '早' ? 'selected' : ''}>早</option>
          <option value="遅" ${(s.prevLastShift || '') === '遅' ? 'selected' : ''}>遅</option>
        </select>
      </td>
      <td>
        <input type="text" value="${escapeHtml(s.note || '')}"
               data-field="note" data-id="${s.id}" style="width:100%;min-width:80px"/>
      </td>
      <td>
        <select data-field="somuPref" data-id="${s.id}" style="min-width:128px"
                title="表を作ったあと、総務のシフトにだれを先に入れるか（同じ順番の人どうしは、スキル設定で「なるべく総務に入れない」にしたスキル（その時間帯のもの）を持たない人→職位が下の人→その月の総務の日が少ない人の順）">
          <option value="first" ${s.somuPref === 'first' ? 'selected' : ''}>総務に先に入れる</option>
          <option value=""      ${!s.somuPref || (s.somuPref !== 'first' && s.somuPref !== 'avoid') ? 'selected' : ''}>ふつう</option>
          <option value="avoid" ${s.somuPref === 'avoid' ? 'selected' : ''}>なるべく入れない</option>
        </select>
      </td>
      <td>
        <button class="btn-icon" data-del="${s.id}" title="削除" aria-label="削除">${uiIcon('trash')}</button>
      </td>
    `;
    tbody.appendChild(tr);
  });

  // 通常フィールド変更
  tbody.querySelectorAll('input[data-field], select[data-field]').forEach(el => {
    el.addEventListener('change', e => {
      const id    = e.target.dataset.id;
      const field = e.target.dataset.field;
      const staff = AppState.staff.find(s => s.id === id);
      if (!staff) return;
      let val = e.target.value;
      if (field === 'somuPref') {
        // v269: 総務の順番。「ふつう」は項目を持たない（前の版と同じ形。検査・生成には効かない）
        if (val === 'first' || val === 'avoid') staff.somuPref = val; else delete staff.somuPref;
        autoSave();
        return;
      }
      if (['maxOff', 'prevConsecutive', 'paidLeave', 'personalMaxCons', 'personalMaxOff', 'pairRestTarget'].includes(field)) val = parseInt(val) || 0;
      staff[field] = val;
      if (field === 'personalMaxCons') warnComplianceLimit(val, `${staff.name}さん（個人）`);
      // 「前月末連勤日数」と「前月末シフト」は必ず整合させる。
      // 矛盾していると月初の判定を誤り、単発出勤などを見逃す原因になる。
      if (field === 'prevConsecutive') {
        if (val < 1) staff.prevLastShift = '';   // 0＝前月末は休み → シフト指定は無効
        renderStaffTable();                       // 選択欄の有効／無効を反映
      }
      autoSave();
      recheckAfterRuleChange();   // 公休数・個人の連勤上限・前月末・早遅バランス・名前などで、エラーの文と件数が変わる
    });
  });

  // 希望（早可/遅可）チェックボックス
  tbody.querySelectorAll('input[data-pref]').forEach(el => {
    el.addEventListener('change', e => {
      const id   = e.target.dataset.id;
      const pref = e.target.dataset.pref;
      const staff = AppState.staff.find(s => s.id === id);
      if (!staff) return;
      if (!Array.isArray(staff.prefs)) staff.prefs = [];
      if (e.target.checked) {
        if (!staff.prefs.includes(pref)) staff.prefs.push(pref);
      } else {
        staff.prefs = staff.prefs.filter(p => p !== pref);
      }
      autoSave(); recheckAfterRuleChange();
    });
  });

  // allowedShifts チェックボックス
  tbody.querySelectorAll('input[data-allowed]').forEach(el => {
    el.addEventListener('change', e => {
      const id       = e.target.dataset.id;
      const shiftKey = e.target.dataset.allowed;
      const staff    = AppState.staff.find(s => s.id === id);
      if (!staff) return;
      if (!Array.isArray(staff.allowedShifts)) staff.allowedShifts = [];
      // 変える直前のいまの表を数えておく（担当以外の変更の差を混ぜない）
      const bSc = (AppState.generated && AppState.shifts) ? scoreViolations(checkViolations(AppState.shifts)) : null;
      const label = e.target.closest('.allowed-label');
      if (e.target.checked) {
        if (!staff.allowedShifts.includes(shiftKey)) staff.allowedShifts.push(shiftKey);
        const t = AppState.shiftTypes.find(t => t.key === shiftKey);
        if (label) label.style.background = t ? shiftToneVar(t.key) : 'var(--surface-3)';
      } else {
        staff.allowedShifts = staff.allowedShifts.filter(k => k !== shiftKey);
        if (label) label.style.background = 'var(--surface-3)';
      }
      autoSave();
      // いまの表のエラーの一覧を数え直す（担当外シフトなどの判定が変わるため）
      if (typeof recheckAfterStaffChange === 'function') recheckAfterStaffChange(bSc);
    });
  });

  // 個人ルールのチェックボックス（遅→早は連休必須 など）
  tbody.querySelectorAll('input[data-prule]').forEach(el => {
    el.addEventListener('change', e => {
      const id    = e.target.dataset.id;
      const rule  = e.target.dataset.prule;
      const staff = AppState.staff.find(s => s.id === id);
      if (!staff) return;
      staff[rule] = e.target.checked;
      autoSave(); recheckAfterRuleChange();
    });
  });

  // スキルチェックボックス
  tbody.querySelectorAll('input[data-skill]').forEach(el => {
    el.addEventListener('change', e => {
      const id    = e.target.dataset.id;
      const skill = e.target.dataset.skill;
      const staff = AppState.staff.find(s => s.id === id);
      if (!staff) return;
      if (!Array.isArray(staff.skills)) staff.skills = [];
      if (e.target.checked) {
        if (!staff.skills.includes(skill)) staff.skills.push(skill);
      } else {
        staff.skills = staff.skills.filter(n => n !== skill);
      }
      autoSave(); recheckAfterRuleChange();   // スキルのある人の数が変わる
    });
  });

  // 削除
  tbody.querySelectorAll('button[data-del]').forEach(btn => {
    btn.addEventListener('click', e => {
      const id = e.target.closest('button[data-del]').dataset.del;
      if (confirm('このスタッフを削除しますか？')) {
        // A8: 消す直前のいまの表を数えておき、消したあと数え直す（人員不足が出ず、古い一覧が残っていた）
        const bSc = (AppState.generated && AppState.shifts) ? scoreViolations(checkViolations(AppState.shifts)) : null;
        AppState.staff = AppState.staff.filter(s => s.id !== id);
        delete AppState.requests[id];
        delete AppState.shifts[id];
        if (AppState.fixedShifts) delete AppState.fixedShifts[id];   // 消した人の🔒も残さない
        // 🔒を消すと newStaffId の守りが外れるので、同じIDを次の人に付けないよう通し番号を進める
        const m = /^S(\d{1,9})$/.exec(id || '');   // 9桁まで（C10。newStaffId と同じ読み方）
        if (m) _staffIdCounter = Math.max(_staffIdCounter, parseInt(m[1], 10) + 1);
        renderStaffTable();
        autoSave();
        const re = (typeof recheckAfterStaffChange === 'function') ? recheckAfterStaffChange(bSc) : null;
        if (re) {
          const up = re.a.comp > re.b.comp || re.a.must > re.b.must;
          toast(`スタッフを削除しました。いまの表のエラーを数え直しました（削除する前 ${scoreSummaryText(re.b)} → 削除したあと ${scoreSummaryText(re.a)}）。表は作り直していません`,
                up ? 'warning' : 'info', 8000);
        }
      }
    });
  });
}

// ===== ④ カレンダー（希望休入力） =====
let selectedMark = '休';

/** 動的シフト種別チップを #shiftChipContainer に生成 */
function renderShiftChips() {
  const container = document.getElementById('shiftChipContainer');
  if (!container) return;
  container.innerHTML = '';
  AppState.shiftTypes.forEach(t => {
    const btn = document.createElement('button');
    btn.className = 'chip-btn calc-view-only';   // 入れる記号の選び替えは見るだけの操作（C3）
    btn.dataset.mark = t.key;
    btn.textContent  = shiftSymOf(t);   // 表示用の記号（data-mark は key のまま）
    btn.style.background = shiftToneVar(t.key);
    // 現在選択中なら outline でアクティブを表現（inline bg が CSS .active を上書きするため）
    if (t.key === selectedMark) {
      btn.classList.add('active');
      btn.style.outline = '3px solid var(--focus)';
    }
    btn.addEventListener('click', () => selectChip(btn, t.key));
    container.appendChild(btn);
  });
}

/** チップ選択（固定・動的共通） */
function selectChip(btn, mark) {
  document.querySelectorAll('.chip-btn').forEach(b => {
    b.classList.remove('active');
    b.style.outline = '';
  });
  selectedMark = mark;
  if (!btn) return;
  btn.classList.add('active');
  // 出勤シフトチップはアウトラインで選択状態を示す
  if (isWork(mark)) btn.style.outline = '3px solid var(--focus)';
}

function setupCalendarPanel() {
  // 固定チップ（休系・クリア）—— HTML に data-mark 属性付きで存在する
  document.querySelectorAll('.chip-btn[data-mark]').forEach(btn => {
    btn.addEventListener('click', () => selectChip(btn, btn.dataset.mark));
  });
  // 動的チップ（出勤シフト）を生成
  renderShiftChips();
  // 初期選択: 「休」
  const firstBtn = document.querySelector('.chip-btn[data-mark="休"]');
  if (firstBtn) { firstBtn.classList.add('active'); selectedMark = '休'; }
}

function renderCalendar() {
  const table = document.getElementById('calendarTable');
  if (!table) return;
  table.innerHTML = '';
  const days = getDaysInMonth(AppState.settings.targetMonth);

  // ヘッダー
  const thead = document.createElement('thead');
  let headRow = '<tr><th>名前</th>';
  for (let d = 1; d <= days; d++) {
    const w   = getWeekday(AppState.settings.targetMonth, d);
    const cls = w === 0 ? 'weekend-sun' : w === 6 ? 'weekend-sat' : '';
    headRow += `<th class="${cls}">${d}<br><small>${getWeekdayLabel(w)}</small></th>`;
  }
  headRow += '</tr>';
  thead.innerHTML = headRow;
  table.appendChild(thead);

  // ボディ（部門ごとにグループ表示）
  const tbody = document.createElement('tbody');
  const calGroups = getDepartmentGroups();
  calGroups.forEach(g => {
    if (calGroups.length > 1) {
      const sep = document.createElement('tr');
      sep.className = 'dept-separator';
      sep.innerHTML = `<td colspan="${days + 1}" style="background:var(--surface-3);color:var(--text);font-weight:700;padding:4px 8px">${g.label}</td>`;
      tbody.appendChild(sep);
    }
    g.staff.forEach(s => {
      const tr = document.createElement('tr');
      let html = `<td>${escapeHtml(s.name)}</td>`;
      for (let d = 1; d <= days; d++) {
        const w     = getWeekday(AppState.settings.targetMonth, d);
        const cls   = w === 0 ? 'weekend-sun' : w === 6 ? 'weekend-sat' : '';
        // ④で入力した内容のみを表示する（⑥シフト表の手動固定とは連動させない）
        const cur   = (AppState.requests[s.id] || {})[d] || '';
        const shCls = getShiftClass(cur) + (isWork(cur) ? ' ' + shiftToneClass(cur) + ' c-lock' : '');
        html += `<td class="${cls}" data-sid="${s.id}" data-day="${d}">
          <span class="shift-cell ${shCls}">${escapeHtml(shiftSym(cur))}</span>
        </td>`;
      }
      tr.innerHTML = html;
      tbody.appendChild(tr);
    });
  });
  table.appendChild(tbody);
  // いちばん下に、日ごとの「あと何人休めるか」（v270）
  const tfoot = document.createElement('tfoot');
  tfoot.className = 'cal-margin';
  table.appendChild(tfoot);
  updateCalendarMargins();

  // クリック（記号入力）
  tbody.querySelectorAll('td[data-sid]').forEach(td => {
    td.addEventListener('click', () => {
      const sid = td.dataset.sid;
      const d   = parseInt(td.dataset.day);
      // ④の入力は requests に保存する（⑥の手動固定 fixedShifts とは別管理）。
      // 出勤系シフト（早責/遅責/研 など）も requests に入れるが、生成側は
      // getFixedShiftAt() 経由で「固定」として扱うので指定どおりに配置される。
      if (!AppState.requests[sid]) AppState.requests[sid] = {};
      // 入れる前の「あと何人休めるか」は、このクリックを先に受けた _tightOnEvent が控える（v272。下回る日・0人の日・きつい期間なら知らせる）
      if (selectedMark === '') {
        delete AppState.requests[sid][d];
      } else {
        AppState.requests[sid][d] = selectedMark;
      }
      const span = td.querySelector('.shift-cell');
      span.textContent   = shiftSym(selectedMark);   // 表示用の記号（v258。requests は key のまま）
      span.className     = 'shift-cell ' + getShiftClass(selectedMark) + (isWork(selectedMark) ? ' ' + shiftToneClass(selectedMark) + ' c-lock' : '');
      span.style.cssText = '';
      updateCalendarMargins();
      autoSave();
      scheduleRequestAlerts();
    });
    // ダブルクリック（削除）
    td.addEventListener('dblclick', () => {
      const sid = td.dataset.sid;
      const d   = parseInt(td.dataset.day);
      if (AppState.requests[sid]) delete AppState.requests[sid][d];
      const span = td.querySelector('.shift-cell');
      span.textContent   = '';
      span.className     = 'shift-cell s-empty';
      span.style.cssText = '';
      updateCalendarMargins();
      autoSave();
      scheduleRequestAlerts();
    });
  });
  scheduleRequestAlerts();
}

// ===== ④の「あと何人休めるか」（v270） =====
// 数は⑤の実現性チェックの「日ごとの人数の余裕」と同じ analyzeDayMargins（新しい数え方は作らない）。
// 全体・早番・遅番は「出られる人 − 必要人数」（その日・その時間帯の必要人数が0の日は出さない）。
// スキルは「その時間帯に入れる、持っている人 − 最低ライン」（スキル設定の最低ライン＝下回ると「絶対」のエラーになる数）。
// 最低ラインの無い日（目標人数だけの日）は出さない（目標は「できれば」で、守れなくても「絶対」のエラーにはならないため）。
function calendarMarginModel() {
  const groups = (typeof analyzeDayMargins === 'function') ? analyzeDayMargins() : [];
  const rows = [];
  if (!groups.length) return { rows, days: 0 };
  const multi = groups.length > 1;
  const days = groups[0].days.length;
  groups.forEach(g => {
    const pre = multi ? g.label + 'の' : '';
    [['total', '全体'], ['early', '早番'], ['late', '遅番']].forEach(([k, lab]) => {
      const cells = g.days.map(r => { const c = r[k]; return c && c.need > 0 ? { v: c.margin, avail: c.avail, need: c.need, excl: c.excl, soft: c.soft } : null; });
      if (cells.some(Boolean)) rows.push({ id: g.label + '|' + k, kind: k, label: pre + lab, cells });
    });
  });
  const skills = [];
  groups[0].days.forEach(r => (r.skills || []).forEach(k => { const id = k.name + '|' + k.band; if (!skills.includes(id)) skills.push(id); }));
  skills.forEach(id => {
    const [name, band] = id.split('|');
    const cells = groups[0].days.map(r => {
      const c = (r.skills || []).find(x => x.name + '|' + x.band === id);
      return c && c.min > 0 ? { v: c.avail - c.min, avail: c.avail, need: c.min, excl: c.excl, soft: c.soft } : null;
    });
    if (cells.some(Boolean)) rows.push({ id: 'skill|' + id, kind: 'skill', skill: name, band,
      label: `${band === 'early' ? '早番' : '遅番'}の「${name}」`, cells });
  });
  return { rows, days };
}
function _cmCellText(c) { return c.v < 0 ? '−' + (-c.v) : String(c.v); }
function _cmCellTitle(row, d, c) {
  const who = row.kind === 'skill' ? `その時間帯に入れる、「${row.skill}」を持っている人 ${c.avail}人 ／ 最低 ${c.need}人`
    : `${row.kind === 'total' ? '出られる人' : (row.kind === 'early' ? '早番に入れる人' : '遅番に入れる人')} ${c.avail}人 ／ 必要 ${c.need}人`;
  const how = c.v > 0 ? `あと${c.v}人まで休めます` : c.v === 0 ? 'これ以上休めません（出られる人が全員出勤になります）' : `${-c.v}人足りません`;
  const ex = dayMarginExclText(c, row.kind === 'skill' ? 'skill' : row.kind, row.kind === 'skill' ? row.band : null, row.skill);
  return `${d}日 ${row.label}：${who}。${how}` + (ex ? '\n' + ex : '');
}
/**
 * v278: 1日（月の最初の日）に、前の月の続きで「出られる人」から外した人（excl）と、数えているが入ると「できれば」のエラーに
 * なる人（soft）の文。④の「あと何人休めるか」と⑤の「日ごとの人数の余裕」の1日のマスの説明に出す（analyzeDayMargins が付けた印）。
 * kind: 'total'|'early'|'late'|'skill'。skill のときは band（'early'|'late'）とスキル名
 */
function dayMarginExclText(c, kind, band, skill) {
  if (!c || (!(c.excl && c.excl.length) && !(c.soft && c.soft.length))) return '';
  const nm = (id) => ((AppState.staff || []).find(x => x.id === id) || {}).name || '';
  const names = (xs) => { const n = xs.map(x => nm(x.id)).filter(Boolean);
    return n.slice(0, 2).map(x => x + 'さん').join('・') + (n.length > 2 ? `ほか${n.length - 2}人` : ''); };
  const what = kind === 'skill' ? `「${skill}」を持っている人` : kind === 'total' ? '出られる人' : kind === 'early' ? '早番に入れる人' : '遅番に入れる人';
  const where = kind === 'skill' ? `1日の${band === 'early' ? '早番' : '遅番'}の「${skill}」には` : kind === 'total' ? '1日は' : `1日の${kind === 'early' ? '早番' : '遅番'}には`;
  const out = [];
  if (c.excl && c.excl.length) {
    const parts = [];
    const le = c.excl.filter(x => x.why === 'le');
    if (le.length) parts.push(`${names(le)}は前の月の最後の日が遅番（1日に早番に入ると「遅→早（休みなし）」になります）`);
    // 連勤の人は、前の月からの日数と上限が同じ人をまとめる（上限が6日以上の人は、5日までで6連勤以上になる）
    const grp = new Map();
    c.excl.filter(x => x.why === 'cons').forEach(x => {
      const lim = x.cap <= x.L ? `連勤の上限（${x.cap}日）を超えます` : '6連勤以上になります';
      const key = x.p + '|' + lim;
      if (!grp.has(key)) grp.set(key, { p: x.p, lim, xs: [] });
      grp.get(key).xs.push(x);
    });
    grp.forEach(({ p, lim, xs }) => parts.push(`${names(xs)}は前の月から${p}連勤（1日に出ると${lim}）`));
    out.push(`${what} ${c.avail + c.excl.length}人のうち、${parts.join('、')}なので、${where}数えていません。`);
  }
  if (c.soft && c.soft.length) out.push(`${names(c.soft)}は前の月の最後の日が遅番です。1日に早番に入ると「遅→早（休みなし）」（できれば）のエラーになります（数には入れています）。`);
  return out.join('');
}
let _cmTimer = null;
function scheduleCalendarMargins() {
  clearTimeout(_cmTimer);
  _cmTimer = setTimeout(() => {
    const p = document.getElementById('panel-calendar');
    if (p && p.classList.contains('active')) updateCalendarMargins();
    refreshTightAlerts();   // ①②③⑥の知らせも、いまの数で確かめ直す（v272）
  }, 200);
}
/** ④の表のいちばん下の行と、その下の説明を描き直す（希望・固定・必要人数・スキル・担当などが変わったら、その場で数え直す） */
function updateCalendarMargins() {
  const table = document.getElementById('calendarTable');
  const tfoot = table && table.querySelector('tfoot.cal-margin');
  if (!tfoot) return;
  let m;
  try { m = calendarMarginModel(); } catch (e) { m = { rows: [], days: 0 }; }
  const note = document.getElementById('calMarginNote');
  if (!m.rows.length) { tfoot.innerHTML = ''; if (note) note.innerHTML = ''; renderTightAlert('calendar', m); return; }
  const wcls = (d) => { const w = getWeekday(AppState.settings.targetMonth, d); return w === 0 ? ' weekend-sun' : w === 6 ? ' weekend-sat' : ''; };
  let html = `<tr class="cm-head"><td class="cm-title">あと何人休めるか<small>その日だけを見た目安</small></td>`;
  for (let d = 1; d <= m.days; d++) html += `<td class="cm-day${wcls(d)}">${d}</td>`;
  html += '</tr>';
  m.rows.forEach(r => {
    // v272: マイナス＝いちばん強い色、0＝赤系、1＝黄系。1以下が2日以上続く所（きつい期間）は囲む
    const runs = _tightRuns(r.cells);
    html += `<tr class="cm-row" data-cm="${escapeHtml(r.id)}"><td class="cm-label">${escapeHtml(r.label)}</td>`;
    r.cells.forEach((c, i) => {
      const d = i + 1;
      if (!c) { html += `<td class="cm-cell cm-none" title="${escapeHtml(`${d}日 ${r.label}：${r.kind === 'skill' ? 'この日は最低ラインがありません' : 'この日は必要人数が0人です'}`)}"></td>`; return; }
      const run = runs.find(([a, z]) => d >= a && d <= z);
      let cls = c.v < 0 ? ' cm-neg' : c.v === 0 ? ' cm-zero' : c.v === 1 ? ' cm-one' : '';
      if (run) cls += ' cm-run' + (d === run[0] ? ' cm-run-s' : '') + (d === run[1] ? ' cm-run-e' : '');
      const title = _cmCellTitle(r, d, c) + (run ? `\n${run[0]}〜${run[1]}日：${_tightSubj(r)}休める人があと1人以下の日が続きます（きつい期間）` : '');
      html += `<td class="cm-cell${cls}" data-day="${d}" title="${escapeHtml(title)}">${_cmCellText(c)}</td>`;
    });
    html += '</tr>';
  });
  tfoot.innerHTML = html;
  if (note) note.innerHTML = '表のいちばん下の<b>「あと何人休めるか」</b>は、その日、あと何人まで休んでも最低人数を守れるかの目安です（その日だけを見た数）。'
    + '<span class="cm-key cm-neg">−1</span> のようにマイナスの日は、もう足りません。<span class="cm-key cm-zero">0</span> の日は、これ以上休めません（出られる人が全員出勤）。'
    + '<span class="cm-key cm-one">1</span> の日は、あと1人だけ休めます。<span class="cm-key cm-one cm-run-key">1以下が2日以上続く所</span>は囲んで出します（きつい期間）。'
    + 'きつい期間や0の日の前後では、連勤や遅→休→早などのエラーが増えやすくなります。'
    + '全体・早番・遅番は「出られる人 − 必要人数」、スキルは「その時間帯に入れる、持っている人 − 最低ライン（③スタッフ管理の「スキル設定」）」です。'
    + '休み・有給・半休・研修の希望と、シフトを決めた希望・固定を数に入れています。スキルは最低ラインのある日だけ出します（目標人数は「できれば」なので数えません）。'
    + 'スキルの数には、研修や人数に数えないシフトに入る人を数えません（シフト表のエラー・生成と同じ数え方です）。'
    + '1日は、前の月の最後の日が遅番の人（早番の行と早番のスキルの行）と、前の月から連勤の上限まで出ている人（どの行も）を数えません'
    + '（1日に入ると「遅→早（休みなし）」や連勤超過になるため。だれを外したかは、マスにマウスを置くと出ます）。2日からは、前の日に休むかどうかで変わるので外しません。'
    + '0 が無くても、ある日に休むと、その人はほかの日に出る分が増えるので、連勤などのエラーが出ることがあります。'
    + '希望・必要人数・必要人数のルール・スタッフの担当やスキルを変えて、マイナスや0の日・きつい期間が新しくできると、変えた画面の下に知らせが出ます。';
  renderTightAlert('calendar', m);
}

// ===== 人手がきつくなる日を、変えたその場で知らせる（v272。v270 の「希望を入れた瞬間の知らせ」を広げたもの） =====
// ①の必要人数のルール（と特別日）・②のシフトと必要人数（ふだん・日ごと。シフト追加の小窓も）・③のスタッフとスキル設定・
// ④の希望・⑥の日ごとの必要人数の欄で何かを変えたら、変える前と後の「あと何人休めるか」（calendarMarginModel。数え方は
// ⑤の「日ごとの人数の余裕」と同じ analyzeDayMargins。新しい数え方は作らない）を行ごとに比べ、新しく起きた次のことを、
// 変えた画面の下に貼り付けて知らせる。
//   ・マイナスになった（もとからマイナスなら、もっと下がった）日 … v270 と同じ
//   ・0 になった日（1以上だった日・数えていなかった日が 0）
//   ・1以下の日が2日以上続く所（きつい期間）が新しくできた・伸びた・つながった（新しく0・マイナスになった日を含む期間も）
// 変更は止めない（決めるのは使う人）。表が無い月でも出す。計算中は出さない（どの画面も計算中の鍵で変えられない）。
// 変える前の数は、入力・クリックを各画面の処理より先に（document の capture で）受けて控える。各画面の処理には手を入れない。
// 何も新しく起きなければ、前の知らせは残す（v270 と同じ。いまも当てはまるかは、描き直すたびに確かめる）。
const TIGHT_AREAS = '#panel-settings, #panel-roles, #panel-staff, #panel-calendar, .summary-req-input, #addShiftModal';
const TIGHT_BOX = { calendar: 'reqMarginAlert', settings: 'tightAlertSettings', roles: 'tightAlertRoles', staff: 'tightAlertStaff', result: 'tightAlertResult' };
let _tightPending = null;   // 変える前: { panel, model, state }
let _tightTimer = null;
const _tightAlerts = {};    // 画面 → { cause, req, items, month }

function _tightPanelOf(el) {
  if (!el || !el.closest || !el.closest(TIGHT_AREAS)) return null;
  if (el.closest('.summary-req-input')) return 'result';
  if (el.closest('#addShiftModal')) return 'roles';
  const p = el.closest('.tab-panel');
  return p && TIGHT_BOX[p.id.replace('panel-', '')] ? p.id.replace('panel-', '') : null;
}
// 変えた中身（何を変えたからかの文に使う）。数え方に効くものだけを写す
function _tightState() {
  const S = AppState, st = S.settings || {};
  return JSON.parse(JSON.stringify({
    month: st.targetMonth, requests: S.requests || {}, fixed: S.fixedShifts || {}, staff: S.staff || [], shiftTypes: S.shiftTypes || [],
    rr: S.roleRequirements || {}, rrc: S.roleRequirementsCast || {}, dr: S.dailyRequirements || {}, drc: S.dailyRequirementsCast || {},
    rules: st.reqRules || [], combined: st.combinedShifts || {}, special: S.specialDays || {}, skills: S.skills || [], dskills: S.dailySkills || {},
  }));
}
function _tightOnEvent(e) {
  const t = e.target;
  if (t && t.closest && t.closest('.req-margin-alert')) return;   // 知らせの中のボタン（取り消す・閉じる・見る）は数えない
  const panel = _tightPanelOf(t);
  if (!panel) return;
  if (typeof calcBusy === 'function' && calcBusy()) return;
  if (!_tightPending) {
    let model; try { model = calendarMarginModel(); } catch (_) { return; }
    _tightPending = { panel, model, state: _tightState() };
  }
  clearTimeout(_tightTimer);
  // 文字を打っている間（input）は確定（change）を待つ。change が来ない欄のために、打ち終わって少ししたら比べる
  _tightTimer = setTimeout(_tightEval, e.type === 'input' ? 1500 : 30);
}
['click', 'dblclick', 'input', 'change'].forEach(ev => document.addEventListener(ev, _tightOnEvent, true));

/** 1以下の日が2日以上続く所（きつい期間）。[[始めの日, 終わりの日], …]（数えていない日＝必要人数0の日で切れる） */
function _tightRuns(cells) {
  const runs = []; let s = -1;
  for (let i = 0; i <= cells.length; i++) {
    const c = cells[i];
    if (c && c.v <= 1) { if (s < 0) s = i; continue; }
    if (s >= 0 && i - s >= 2) runs.push([s + 1, i]);
    s = -1;
  }
  return runs;
}
/** 変える前（before）と後（after）の「あと何人休めるか」を比べ、新しく起きたことを行ごとに返す */
function tightNewIssues(before, after) {
  const items = [];
  // 行の id は「部門|種類」（スキルは店全体で「skill|…」）。合算を切り替える・部門ができる／なくなると部門の名前が変わり、
  // 前の行が見つからない。そのとき前からある0人の日・きつい期間を「新しく」と言わないよう、前に無かった部門の行は比べない（v272）
  const grp = id => id.indexOf('skill|') === 0 ? null : id.split('|')[0];
  const bGroups = new Set(before.rows.map(r => grp(r.id)).filter(Boolean));
  after.rows.forEach(r => {
    const br = before.rows.find(x => x.id === r.id);
    if (!br && grp(r.id) && !bGroups.has(grp(r.id))) return;
    const neg = [], zero = [], was = {};
    r.cells.forEach((c, i) => {
      if (!c || c.v > 0) return;
      const b = br ? br.cells[i] : null;
      if (b && c.v >= b.v) return;   // 前と同じか、よくなった
      (c.v < 0 ? neg : zero).push(i + 1);
      if (b) was[i + 1] = b.v;
    });
    const bDays = new Set();
    if (br) _tightRuns(br.cells).forEach(([a, z]) => { for (let d = a; d <= z; d++) bDays.add(d); });
    // 新しくできた・伸びた・つながった期間と、新しくマイナス・0になった日を含む期間（前からの期間でも、その日がどこに入るかを出す）
    const hot = new Set(neg.concat(zero)), runs = [];
    _tightRuns(r.cells).forEach(([a, z]) => {
      const nd = []; for (let d = a; d <= z; d++) if (!bDays.has(d) || hot.has(d)) nd.push(d);
      if (nd.length) runs.push({ a, z, nd });
    });
    if (neg.length || zero.length || runs.length) items.push({ id: r.id, neg, zero, runs, was, bRun: Array.from(bDays) });
  });
  return items;
}

// 日の並び → 「21〜23日・25日」（多いときは「ほか◯か所」）
function _tightDayRanges(days) {
  const s = Array.from(new Set(days)).sort((x, y) => x - y), out = [];
  s.forEach(d => { const l = out[out.length - 1]; if (l && d === l[1] + 1) l[1] = d; else out.push([d, d]); });
  return out;
}
function _tightRangeText(ranges, max) {
  max = max || 4;
  const t = ranges.slice(0, max).map(([a, z]) => a === z ? `${a}日` : `${a}〜${z}日`).join('・');
  return ranges.length > max ? `${t}（ほか${ranges.length - max}か所）` : t;
}
// 「休める人」の前に付ける言葉（全体の行は、部門が1つなら付けない）
function _tightSubj(r) {
  if (r.kind === 'skill') return `${r.label}を持つ人で`;
  if (r.kind === 'total') return r.label === '全体' ? '' : `${r.label.replace(/の全体$/, '')}で`;
  return `${r.label}で`;
}
// 0人の日の（ ）の中: だれが全員出ることになるか
function _tightZeroNote(r) {
  const band = r.kind === 'skill' ? (r.band === 'early' ? '早番' : '遅番') : (r.kind === 'early' ? '早番' : '遅番');
  if (r.kind === 'skill') return `その時間帯に入れる「${r.skill}」を持つ人が全員、${band}に出ることになります`;
  if (r.kind === 'total') return (r.label === '全体' ? '出られる人' : `${r.label.replace(/の全体$/, '')}で出られる人`) + 'が全員出勤になります';
  return `${r.label}に入れる人が全員、${band}に出ることになります`;
}
// v270 のマイナスの文（1日ぶん）
function _tightNegText(r, c, more) {
  const now = r.kind === 'early' || r.kind === 'late' ? `いま${r.label.replace(/^.*の/, '')}に入れるのは${c.avail}人` : `いま出られるのは${c.avail}人`;
  return r.kind === 'skill'
    ? (more ? `${r.label}が、さらに足りなくなります（最低${c.need}人・${now}）` : `${r.label}が最低${c.need}人を下回ります（${now}）`)
    : (more ? `${r.label}が、さらに足りなくなります（必要${c.need}人・${now}）` : `${r.label}で必要な${c.need}人を下回ります（${now}）`);
}
/** 知らせの文（いまの数で、まだ当てはまるものだけ）。oneDay: 見出しに日が入っている（④で1つの希望を入れた）とき、その日 */
function _tightLines(a, model) {
  const lines = [], negIds = [];
  let anyNeg = false, anyTight = false;
  const oneDay = a.req ? a.req.d : 0;
  const pre = (days) => (oneDay && days.every(d => d === oneDay)) ? '' : `${_tightRangeText(_tightDayRanges(days))}は、`;
  a.items.forEach(it => {
    const r = model.rows.find(x => x.id === it.id); if (!r) return;
    const cur = d => r.cells[d - 1];
    // 変える前より悪いままの日だけ（元に戻して前と同じになった日は外す）
    const worse = d => cur(d) && cur(d).v <= 0 && (it.was[d] == null || cur(d).v < it.was[d]);
    const marked = it.neg.concat(it.zero).filter(worse);
    const neg = marked.filter(d => cur(d).v < 0), zero = marked.filter(d => cur(d).v === 0);
    if (neg.length) {
      anyNeg = true; negIds.push(r.id);
      const more = d => it.was[d] != null && it.was[d] < 0;
      if (neg.length === 1) lines.push(pre(neg) + _tightNegText(r, cur(neg[0]), more(neg[0])));
      else {
        const per = neg.slice(0, 4).map(d => `${d}日 ${-cur(d).v}人`).join('・') + (neg.length > 4 ? ` ほか${neg.length - 4}日` : '');
        lines.push(`${pre(neg)}${r.label}${r.kind === 'skill' ? 'が最低ライン' : 'で必要な人数'}を下回ります（足りない人数：${per}）`);
      }
    }
    if (zero.length) { anyTight = true; lines.push(`${pre(zero)}${_tightSubj(r)}休める人が0人になります（${_tightZeroNote(r)}）`); }
    // 期間の日がすべて上でマイナス・0と言った日なら、同じ日を2回言わない
    // 期間は、変える前は期間でなかった日か、いまもマイナス・0のままの日を含むものだけ
    const said = new Set(marked), bRun = new Set(it.bRun || []);
    const runs = _tightRuns(r.cells).filter(([x, z]) => {
      const ds = Array.from({ length: z - x + 1 }, (_, i) => x + i);
      return it.runs.some(o => o.nd.some(d => d >= x && d <= z && (!bRun.has(d) || said.has(d))))
        && ds.some(d => !said.has(d));
    });
    if (runs.length) { anyTight = true; lines.push(`${_tightRangeText(runs)}は、${_tightSubj(r)}休める人があと1人以下の日が続きます`); }
  });
  return { lines, negIds, anyNeg, anyTight };
}

/** 何を変えたからか（見出しの文）。④で希望を1つだけ変えたときは、取り消すための req も返す */
function tightCause(b, a) {
  const parts = []; let req = null;
  const keysOf = (x, y) => Array.from(new Set([...Object.keys(x || {}), ...Object.keys(y || {})]));
  const same = (x, y) => JSON.stringify(x === undefined ? null : x) === JSON.stringify(y === undefined ? null : y);
  const rangeOf = days => _tightRangeText(_tightDayRanges(days));
  // ③ スタッフ（足した・消した・担当シフト・スキル・部門）
  const sB = b.staff || [], sA = a.staff || [];
  const delS = sB.filter(s => !sA.some(x => x.id === s.id)), addS = sA.filter(s => !sB.some(x => x.id === s.id));
  delS.forEach(s => parts.push({ t: `${s.name}さんを消した` }));
  addS.forEach(s => parts.push({ t: `${s.name}さんを足した` }));
  sA.forEach(s => {
    const o = sB.find(x => x.id === s.id); if (!o || same(o, s)) return;
    const nm = `${s.name || o.name}さん`;
    const lostSh = (o.allowedShifts || []).filter(k => !(s.allowedShifts || []).includes(k));
    const lostSk = (o.skills || []).filter(k => !(s.skills || []).includes(k));
    if (lostSh.length) parts.push({ t: `${nm}の担当シフトから${lostSh.map(k => `「${shiftSym(k)}」`).join('')}を外した` });
    else if (lostSk.length) parts.push({ t: `${nm}のスキルから${lostSk.map(k => `「${k}」`).join('')}を外した` });
    else if (o.department !== s.department) parts.push({ t: `${nm}の部門を変えた` });
    else parts.push({ t: `${nm}の設定を変えた` });
  });
  // ④ 希望（消した人の希望は数えない）
  const gone = new Set(delS.map(s => s.id));
  const rq = [];
  keysOf(b.requests, a.requests).forEach(id => {
    if (gone.has(id)) return;
    const x = b.requests[id] || {}, y = a.requests[id] || {};
    keysOf(x, y).forEach(d => { if ((x[d] || '') !== (y[d] || '')) rq.push({ sid: id, d: +d, prev: x[d], cur: y[d] }); });
  });
  if (rq.length === 1) {
    req = rq[0];
    const s = sA.find(x => x.id === req.sid);
    parts.push({ t: `${s ? s.name : ''}さんが${req.d}日に${_reqMarginVerb(req.cur)}`, to: true });
  } else if (rq.length) parts.push({ t: `希望を${rq.length}か所変えた` });
  // ② シフト（足した・消した・設定）
  const tB = b.shiftTypes || [], tA = a.shiftTypes || [];
  const newKeys = new Set(), oldKeys = new Set();
  tA.forEach(t => { if (!tB.some(x => x.key === t.key)) { newKeys.add(t.key); parts.push({ t: `「${t.sym || t.key}」${t.label ? `（${t.label}）` : ''}を足した` }); } });
  tB.forEach(t => { if (!tA.some(x => x.key === t.key)) { oldKeys.add(t.key); parts.push({ t: `「${t.sym || t.key}」を消した` }); } });
  tA.forEach(t => { const o = tB.find(x => x.key === t.key); if (o && !same(o, t)) parts.push({ t: `「${shiftSym(t.key)}」の設定を変えた` }); });
  const skipKey = k => newKeys.has(k) || oldKeys.has(k);
  // ②・⑥ 日ごとの必要人数（入れた数そのもの。無ければ、ルール・ふだんの数）
  const dd = [];
  [['dr', false], ['drc', true]].forEach(([k, cast]) => {
    const X = b[k] || {}, Y = a[k] || {};
    keysOf(X, Y).forEach(key => { if (skipKey(key)) return; const x = X[key] || {}, y = Y[key] || {};
      keysOf(x, y).forEach(d => { if (!same(x[d], y[d])) dd.push({ key, d: +d, cast }); }); });
  });
  if (dd.length) {
    const k0 = dd[0].key, c0 = dd[0].cast;
    if (dd.every(x => x.key === k0 && x.cast === c0)) {
      const who = `${rangeOf(dd.map(x => x.d))}の${c0 ? 'キャストの' : ''}「${shiftSym(k0)}」の必要人数を`;
      if (dd.length === 1) {
        const n = getDayReq(c0 ? (AppState.roleRequirementsCast || {}) : (AppState.roleRequirements || {}),
          c0 ? (AppState.dailyRequirementsCast || {}) : (AppState.dailyRequirements || {}), k0, dd[0].d);
        parts.push({ t: `${who}${n}人にした` });
      } else parts.push({ t: `${who}変えた` });
    } else parts.push({ t: `日ごとの必要人数を${dd.length}か所変えた` });
  }
  // ② ふだんの必要人数
  const rr = [];
  [['rr', false], ['rrc', true]].forEach(([k, cast]) => {
    const X = b[k] || {}, Y = a[k] || {};
    keysOf(X, Y).forEach(key => { if (!skipKey(key) && !same(X[key], Y[key])) rr.push({ key, cast, v: Y[key] || 0 }); });
  });
  if (rr.length === 1) parts.push({ t: `${rr[0].cast ? 'キャストの' : ''}「${shiftSym(rr[0].key)}」のふだんの必要人数を${rr[0].v}人にした` });
  else if (rr.length) parts.push({ t: 'ふだんの必要人数を変えた' });
  if (!same(b.combined, a.combined)) parts.push({ t: '社員とキャストの合算を変えた' });
  // ① 必要人数のルール・特別日
  const rB = b.rules || [], rA = a.rules || [];
  const rnm = r => r && r.name ? `「${r.name}」` : (r ? `（「${shiftSym(r.key)}」を${r.to}人）` : '');
  if (rA.length > rB.length) parts.push({ t: rA.length - rB.length === 1 ? `必要人数のルール${rnm(rA[rA.length - 1])}を足した` : `必要人数のルールを${rA.length - rB.length}つ足した` });
  else if (rA.length < rB.length) { const i = rB.findIndex((r, j) => !same(r, rA[j])); parts.push({ t: `必要人数のルール${rnm(rB[i < 0 ? rB.length - 1 : i])}を消した` }); }
  else {
    const ch = []; rA.forEach((r, j) => { if (!same(r, rB[j])) ch.push(j); });
    if (ch.length === 1) { const r = rA[ch[0]], o = rB[ch[0]];
      parts.push({ t: (o.enabled === false && r.enabled !== false) ? `必要人数のルール${rnm(r)}を使うようにした` : `必要人数のルール${rnm(r)}を変えた` }); }
    else if (ch.length) parts.push({ t: '必要人数のルールを変えた' });
  }
  const sd = keysOf(b.special, a.special).filter(d => (b.special || {})[d] !== (a.special || {})[d]).map(Number);
  if (sd.length) parts.push({ t: `${rangeOf(sd)}の特別日を変えた` });
  // ③ スキル設定
  const kB = b.skills || [], kA = a.skills || [];
  const mn = x => (x.min != null && x.min >= 0) ? x.min : ((x.req != null ? x.req : x.lateReq) || 0);
  kA.forEach(k => {
    const o = kB.find(x => x.name === k.name);
    if (!o) { parts.push({ t: `スキル「${k.name}」を足した` }); return; }
    if (same(o, k)) return;
    if (mn(o) !== mn(k)) parts.push({ t: `スキル「${k.name}」の最低ラインを${mn(k)}人にした` });
    else if ((o.target || 'late') !== (k.target || 'late')) parts.push({ t: `スキル「${k.name}」を${(k.target || 'late') === 'early' ? '早番' : '遅番'}のスキルにした` });
    else parts.push({ t: `スキル「${k.name}」の設定を変えた` });
  });
  const ds = [];
  keysOf(b.dskills, a.dskills).forEach(n => { const x = (b.dskills || {})[n] || {}, y = (a.dskills || {})[n] || {};
    keysOf(x, y).forEach(d => { if (!same(x[d], y[d])) ds.push({ n, d: +d }); }); });
  if (ds.length) parts.push({ t: ds.every(x => x.n === ds[0].n) ? `${rangeOf(ds.map(x => x.d))}の「${ds[0].n}」の人数を変えた` : 'スキルの日ごとの人数を変えた' });
  if (!parts.length && !same(b.fixed, a.fixed)) parts.push({ t: '固定を変えた' });
  if (!parts.length) parts.push({ t: '設定を変えた' });
  const p0 = parts[0];
  const text = parts.length === 1 ? p0.t + (p0.to ? 'と、' : 'ので、') : `${p0.t}など、${parts.length}か所を変えたので、`;
  return { text, req: parts.length === 1 ? req : null };
}

function _tightEval() {
  clearTimeout(_tightTimer); _tightTimer = null;
  const p = _tightPending; _tightPending = null;
  if (!p || (typeof calcBusy === 'function' && calcBusy())) return;
  let after; try { after = calendarMarginModel(); } catch (_) { return; }
  const st = _tightState();
  // 月を変えた・前は数える行が無かった（はじめて人を入れた など）ときは比べない。何も新しく起きなかったときも、
  // 出ている知らせはいまの数で確かめ直す（元に戻して足りるようになったら消える。⑥の欄は autoSave を通らないため、ここで確かめる）
  if (st.month !== p.state.month || after.days !== p.model.days || !p.model.rows.length) { refreshTightAlerts(after, true); return; }
  const items = tightNewIssues(p.model, after);
  if (!items.length) { refreshTightAlerts(after, true); return; }
  const cause = tightCause(p.state, st);
  _tightAlerts[p.panel] = { cause: cause.text, req: cause.req, items, month: st.month };
  if (p.panel === 'calendar') updateCalendarMargins(); else renderTightAlert(p.panel, after);
}
/** 知らせを全部捨てる（読込・取り込み・リセット・月の片付け。discardGenerateResult から呼ぶ） */
function clearTightAlerts() {
  _tightPending = null; clearTimeout(_tightTimer);
  Object.keys(TIGHT_BOX).forEach(panel => {
    delete _tightAlerts[panel];
    const box = document.getElementById(TIGHT_BOX[panel]);
    if (box) { box.innerHTML = ''; box.hidden = true; }
  });
}
/** 出ている知らせを、いまの数で確かめ直す（足りるようになった・月が変わった → 消す）。
 *  ④の知らせは、ふだんは④の表を描き直すとき（updateCalendarMargins）に確かめるので、withCal のときだけ */
function refreshTightAlerts(model, withCal) {
  let m = model || null;
  Object.keys(_tightAlerts).forEach(panel => {
    if (panel === 'calendar' && !withCal) return;
    if (!m) { try { m = calendarMarginModel(); } catch (_) { m = { rows: [], days: 0 }; } }
    renderTightAlert(panel, m);
  });
}

function _reqMarginVerb(mark) {
  if (!mark) return '希望を外す';
  if (mark === '休' || mark === '☆') return '休む';
  if (mark === '有') return '有給にする';
  if (mark === '半') return '半休にする';
  if (typeof isTraining === 'function' && isTraining(mark)) return `研修（「${shiftSym(mark)}」）に入れる`;
  return `「${shiftSym(mark)}」に決める`;
}
function renderTightAlert(panel, m) {
  const box = document.getElementById(TIGHT_BOX[panel]);
  if (!box) return;
  const a = _tightAlerts[panel];
  const hide = () => { delete _tightAlerts[panel]; box.innerHTML = ''; box.hidden = true; };
  if (!a || a.month !== AppState.settings.targetMonth) return hide();
  // ④で入れた希望が変わった・消えた・人がいない → 消す（v270）
  if (a.req && (!(AppState.staff || []).some(x => x.id === a.req.sid) || (AppState.requests[a.req.sid] || {})[a.req.d] !== a.req.cur)) return hide();
  let model = m;
  if (!model) { try { model = calendarMarginModel(); } catch (_) { return hide(); } }
  const L = _tightLines(a, model);
  a.negIds = L.negIds;
  if (!L.lines.length) return hide();
  const cal = panel === 'calendar';
  const MAX = 6;
  const shown = L.lines.slice(0, MAX), rest = L.lines.length - shown.length;
  const hint = (cal ? '希望は入れたままです。別の日にするか、このまま進めるかを決めてください' : '変更はそのままです。このまま進めるか、変えた所を見直すかを決めてください')
    + (L.anyNeg ? '（このままだと、その日は人員不足やスキル不足のエラーになります）' : '') + '。'
    + (L.anyTight ? '休める人が0人の日や、1人以下の日が続く所の前後では、連勤や遅→休→早などのエラーが増えやすくなります（その日だけを見た目安です）。' : '');
  box.hidden = false;
  box.innerHTML = `<div class="rma-body${L.anyNeg ? '' : ' rma-warn'}">${uiIcon(L.anyNeg ? 'must' : 'soft')}<div class="grow"><b>${escapeHtml(a.cause)}</b>`
    + `<ul>${shown.map(t => `<li>${escapeHtml(t)}</li>`).join('')}${rest > 0 ? `<li>ほか${rest}件</li>` : ''}</ul>`
    + `<div class="hint">${escapeHtml(hint)}</div></div>`
    + `<div class="rma-btns">${cal && a.req ? '<button type="button" class="btn" id="rmaUndo">この希望を取り消す</button>' : ''}`
    + `<button type="button" class="btn calc-view-only" data-tight-go="1">${cal ? '日ごとの数を見る' : '④で日ごとの数を見る'}</button>`
    + `<button type="button" class="btn btn-ghost calc-view-only" ${cal ? 'id="rmaClose"' : 'data-tight-close="1"'}>閉じる</button></div></div>`;
  const undo = box.querySelector('#rmaUndo');
  if (undo) undo.addEventListener('click', () => {
    if (typeof calcBusy === 'function' && calcBusy()) { calcBusyToast(); return; }
    const x = _tightAlerts.calendar; if (!x || !x.req) return;
    AppState.requests[x.req.sid] = AppState.requests[x.req.sid] || {};
    if (x.req.prev === undefined || x.req.prev === '') delete AppState.requests[x.req.sid][x.req.d]; else AppState.requests[x.req.sid][x.req.d] = x.req.prev;
    delete _tightAlerts.calendar;
    autoSave(); renderCalendar();
  });
  box.querySelector('[data-tight-go]').addEventListener('click', () => tightShowCalendar(panel));
  box.querySelector(cal ? '#rmaClose' : '[data-tight-close]').addEventListener('click', () => { hide(); if (cal) scheduleRequestAlerts(); });
  // ②・⑥で必要人数を続けて入れている欄が、画面の下に出た知らせに隠れないように送る（v273。入力の場所は取らない）
  _rqKeepVisible();
}
/** 「④で日ごとの数を見る」: ④を開いて、表のいちばん下の行の、知らせた日のマスを光らせる */
function tightShowCalendar(panel) {
  const a = _tightAlerts[panel];
  const go = () => {
    const tf = document.querySelector('#calendarTable tfoot.cal-margin');
    if (!tf) return;
    const cells = [];
    if (a) a.items.forEach(it => {
      const days = new Set(it.neg.concat(it.zero));
      it.runs.forEach(o => { for (let d = o.a; d <= o.z; d++) days.add(d); });
      days.forEach(d => { const td = tf.querySelector(`tr[data-cm="${CSS.escape(it.id)}"] td[data-day="${d}"]`); if (td) cells.push(td); });
    });
    (cells[0] || tf).scrollIntoView({ block: 'center', inline: 'center' });
    cells.forEach(td => { td.classList.add('cm-flash'); setTimeout(() => td.classList.remove('cm-flash'), 2600); });
  };
  if (panel === 'calendar') { go(); return; }
  const tab = document.querySelector('.tab[data-tab="calendar"]');
  if (tab) tab.click();
  setTimeout(go, 120);
}
/** いま知らせている日（#reqAlerts で同じ日の人員不足・スキル不足を二重に言わないため）。④で1つの希望を入れた知らせのマイナスの行だけ */
function requestMarginAlertDay() {
  const a = _tightAlerts.calendar;
  if (!a || !a.req || (AppState.requests[a.req.sid] || {})[a.req.d] !== a.req.cur || !(a.negIds || []).length) return null;
  return { d: a.req.d, ids: a.negIds };
}

// ===== 希望だけで必ず🚨になるもの（④で希望を入れたその場で知らせる） =====
// 生成前チェック（analyzeLowerBound）の理由のうち、希望・固定だけで決まり、必ず🚨になるもの
// だけを出す。計算はしない（すぐ分かるものだけ）。直し方の提案で変えるのは、シフトの種類の
// 希望と希望休（休）だけ。半休・有給・🔒固定は動かさない。提案は、その変更で理由が消え、
// 最低エラー数が増えないことを確かめてから出す。
const REQ_ALERT_TYPE = {
  'req-le': 'late-early', 'fixed-cons': 'consecutive', 'req-role': 'role-mismatch', 'req-over': 'overstaff',
  'req-solo': 'resp-duplicate', 'event-req': 'event-absent', 'special-req': 'special-day',
  'req-offcount': 'off-count', 'paid-short': 'paid', 'day': 'understaff', 'role': 'understaff',
  'comp-days': 'understaff',   // 6連勤を避けると出られない日の人員不足（v246）
  'req-day-skill': 'day-skill',   // 日ごとに要るスキルを持たない人の希望・固定（v264）
};
function _reqIsMust(kind) {
  const t = REQ_ALERT_TYPE[kind];
  return !!t && (getRuleLevel(t) === 'must' || (typeof MUST_TYPES_OPT !== 'undefined' && MUST_TYPES_OPT.has(t)));
}
const _reqKey = (r) => [r.kind, r.staffId || '', r.day || 0, r.role || '', r.from || ''].join('|');
// 希望だけを変えて試す（試したあとは必ず元に戻す）
function _tryRequestChange(changes, lb0, reason) {
  const bk = changes.map(c => (AppState.requests[c.id] || {})[c.day]);
  try {
    changes.forEach(c => {
      AppState.requests[c.id] = AppState.requests[c.id] || {};
      if (c.to === '') delete AppState.requests[c.id][c.day]; else AppState.requests[c.id][c.day] = c.to;
    });
    const lb = analyzeLowerBound({ noFix: true });
    const gone = !lb.reasons.some(r => _reqKey(r) === _reqKey(reason));
    return gone && lb.minErrors < lb0.minErrors;
  } finally {
    changes.forEach((c, i) => { if (bk[i] === undefined) delete AppState.requests[c.id][c.day]; else AppState.requests[c.id][c.day] = bk[i]; });
  }
}
// 1つの理由について、変えてよい希望（シフトの種類・休）だけで直せる案を最大3つ
function requestFixOptions(reason, lb0) {
  const s = (AppState.staff || []).find(x => x.id === reason.staffId);
  const req = (id, d) => (AppState.requests[id] || {})[d] || '';
  const fixed = (id, d) => (typeof getFixedShiftAt === 'function') ? getFixedShiftAt(id, d) : null;
  const movable = (v) => v && v !== '半' && v !== '有';                 // 半休・有給は動かさない
  const name = (id) => ((AppState.staff || []).find(x => x.id === id) || {}).name || '';
  const cands = [];
  const add = (changes) => { if (changes.length) cands.push(changes); };
  if (reason.kind === 'req-le' && s) {
    (reason.cells || []).forEach(d => {
      const v = req(s.id, d);
      if (!movable(v) || fixed(s.id, d) && !req(s.id, d)) return;
      if (isWork(v)) {
        // 反対の時間帯の、担当できるシフトに変える（例: 遅責→早責）
        const wantEarly = isLate(v);
        const same = v.replace(/^遅/, '早').replace(/^早/, wantEarly ? '早' : '遅');
        const alts = (s.allowedShifts || []).filter(k => !isTraining(k) && (wantEarly ? isEarlyCategory(k) : isLate(k)));
        const to = alts.includes(same) ? same : alts[0];
        if (to) add([{ id: s.id, day: d, from: v, to }]);
      }
      add([{ id: s.id, day: d, from: v, to: '休' }]);
    });
  } else if (reason.kind === 'fixed-cons' && s) {
    const m = /(\d+)日〜(\d+)日/.exec(reason.fix || reason.text || '');
    if (m) {
      const from = +m[1], to = +m[2], mid = (from + to) / 2;
      const days = [];
      for (let d = from; d <= to; d++) { const v = req(s.id, d); if (movable(v) && isWork(v)) days.push(d); }
      days.sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid));
      days.forEach(d => add([{ id: s.id, day: d, from: req(s.id, d), to: '休' }]));
    }
  } else if ((reason.kind === 'day' || reason.kind === 'role') && reason.day) {
    // その日に休み希望を出している人の、希望休を外す
    (AppState.staff || []).forEach(x => { if (req(x.id, reason.day) === '休') add([{ id: x.id, day: reason.day, from: '休', to: '' }]); });
  } else if (reason.kind === 'comp-days' && reason.from) {
    // C9: 6連勤を避けると出られない日の不足（区間）。区間の中で休み希望を出している人（その役割を担当できる人）の
    // 希望休を外す（希望を1つ外せば消える不足にも「直せません」と出ていた）。外して理由が消え、最低件数が減る案だけを出す
    const keys = reason.role ? String(reason.role).split('・') : null;
    for (let d = reason.from; d <= (reason.to || reason.from); d++) {
      (AppState.staff || []).forEach(x => {
        if (req(x.id, d) !== '休' || fixed(x.id, d)) return;
        if (keys && !(x.allowedShifts || []).some(k => keys.includes(k))) return;
        add([{ id: x.id, day: d, from: '休', to: '' }]);
      });
    }
  }
  const out = [];
  for (const ch of cands) {
    if (out.length >= 3) break;
    if (out.some(o => JSON.stringify(o) === JSON.stringify(ch))) continue;
    if (_tryRequestChange(ch, lb0, reason)) out.push(ch);
  }
  return out.map(ch => ({ changes: ch,
    text: ch.map(c => `${name(c.id)}さん ${c.day}日「${shiftSym(c.from)}」→ ${c.to ? '「' + shiftSym(c.to) + '」' : '希望なし'}`).join('、') }));
}
/** 希望だけで必ず🚨になるものの一覧（理由だけ。直し方の案はあとから1件ずつ足す） */
function requestCertainMusts() {
  const lb = analyzeLowerBound({ noFix: true });
  return { lb, items: lb.reasons.filter(r => _reqIsMust(r.kind)).map(r => ({ reason: r, options: null })) };
}
let _reqAlertSeq = 0;
let _reqAlertTimer = null;
function scheduleRequestAlerts() { clearTimeout(_reqAlertTimer); _reqAlertTimer = setTimeout(renderRequestAlerts, 150); }
function renderRequestAlerts() {
  const box = document.getElementById('reqAlerts');
  if (!box || !AppState.staff || !AppState.staff.length) return;
  let res;
  try { res = requestCertainMusts(); } catch (e) { box.innerHTML = ''; return; }
  // v270: 下の「希望を入れた瞬間の知らせ」に出ている日の、その日の人数・スキルの不足は、ここでは出さない（同じことを二重に言わない）
  const ma = (typeof requestMarginAlertDay === 'function') ? requestMarginAlertDay() : null;
  if (ma) {
    const skillIds = ma.ids.filter(id => id.indexOf('skill|') === 0).map(id => id.split('|')[1]);
    const hasTotal = ma.ids.some(id => /\|total$/.test(id));
    res.items = res.items.filter(it => !(it.reason.day === ma.d
      && ((it.reason.kind === 'day' && hasTotal) || (it.reason.kind === 'skill' && skillIds.includes(it.reason.skill)))));
  }
  // 表のマスに印を付ける
  document.querySelectorAll('#calendarTable td.req-alert').forEach(td => { td.classList.remove('req-alert'); td.style.outline = ''; });
  res.items.forEach(it => {
    const r = it.reason; if (!r.staffId) return;
    const cells = r.cells || (r.day ? [r.day] : []);
    cells.forEach(d => { const td = document.querySelector(`#calendarTable td[data-sid="${r.staffId}"][data-day="${d}"]`);
      if (td) { td.classList.add('req-alert'); td.style.outline = '2px solid var(--danger)'; } });
  });
  if (!res.items.length) { box.innerHTML = ''; return; }
  box.innerHTML = `<div style="border:1px solid color-mix(in srgb, var(--danger) 45%, transparent);background:color-mix(in srgb, var(--danger) 10%, var(--surface));border-radius:10px;padding:10px 14px">
      <div style="font-weight:700;margin-bottom:6px">${uiIcon('must')} 希望だけで、必ずエラーになるものが ${res.items.length}件 あります</div>
      <div class="hint" style="margin-bottom:6px">生成しても消えません。下の案のどれかに変えるか、そのまま生成してください（半休・有給・固定は動かしていません）。</div>
      ${res.items.map((it, i) => `<div style="padding:6px 0;${i ? 'border-top:1px solid var(--border)' : ''}">
          <div>${uiIcon('must')} ${escapeHtml(it.reason.text)}</div>
          <div data-reqopts="${i}"><div class="hint" style="margin:4px 0 0 16px">直し方を調べています…</div></div>
        </div>`).join('')}
    </div>`;
  // 直し方の案は、1件ずつ少しあとで調べて足す（🚨の一覧はすぐに出すため）。
  // 途中でまた希望が変わったら、古い調べものは捨てる。
  const seq = ++_reqAlertSeq;
  res.items.forEach((it, i) => setTimeout(() => {
    if (seq !== _reqAlertSeq) return;
    it.options = requestFixOptions(it.reason, res.lb);
    const slot = box.querySelector(`[data-reqopts="${i}"]`); if (!slot) return;
    slot.innerHTML = it.options.length
      ? it.options.map((o, j) => `<div style="margin:4px 0 0 16px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <span class="hint">案${j + 1}:</span><span>${escapeHtml(o.text)}</span>
          <button class="btn" data-reqfix="${i}:${j}" style="padding:2px 10px">この案にする</button></div>`).join('')
      : `<div class="hint" style="margin:4px 0 0 16px">${escapeHtml(it.reason.fix || '希望の入れ方を見直してください')}（変えてよい希望だけでは直せません）</div>`;
    slot.querySelectorAll('[data-reqfix]').forEach(bindFix);
  }, 30 * (i + 1)));
  function bindFix(btn) { btn.addEventListener('click', () => {
    if (typeof calcBusy === 'function' && calcBusy()) { calcBusyToast(); return; }
    const [i, j] = btn.dataset.reqfix.split(':').map(Number);
    const o = ((res.items[i] || {}).options || [])[j]; if (!o) return;
    o.changes.forEach(c => {
      AppState.requests[c.id] = AppState.requests[c.id] || {};
      if (c.to === '') delete AppState.requests[c.id][c.day]; else AppState.requests[c.id][c.day] = c.to;
    });
    autoSave(); renderCalendar();
    toast('希望を変えました: ' + o.text, 'success', 5000);
  }); }
}

// ===== ⑥ シフト表 =====

/** 凡例を動的生成 */
function renderShiftLegend() {
  const el = document.getElementById('shiftLegend');
  if (!el) return;
  let html = AppState.shiftTypes.map(t =>
    `<div class="legend-item">
      <span class="legend-color" style="background-color:${shiftToneVar(t.key)}"></span>
      <span>${escapeHtml(shiftSymOf(t))}: ${escapeHtml(t.label)}</span>
    </div>`
  ).join('');
  html += `<div class="legend-item">
    <span class="legend-color" style="background:transparent;border-color:var(--border-control)"></span>
    <span>休/公/☆: 公休系</span>
  </div>`;
  html += `<div class="legend-item">
    <span class="legend-color" style="background:transparent;box-shadow:inset 0 0 0 1px var(--border-control)"></span>
    <span>有: 有給</span>
  </div>`;
  html += `<div class="legend-item">
    <span class="legend-color" style="background:repeating-linear-gradient(135deg, var(--sur) 0 4px, var(--sur-2) 4px 8px)"></span>
    <span>余: 余剰（人員余り）</span>
  </div>`;
  el.innerHTML = html;
}

// 表を描き直すたびに、⑤の生成の結果の文がいまの表のものかを見直す（手直し・入れ替え・自動修正など。A6）
function renderResultTable() {
  // 必要人数の行で入れている途中に描き直しても、同じマスに入力の場所を戻す（v273。前は body に戻り、1つ入れるたびにクリックが要った）
  const keep = _rqSaveFocus();
  try { _renderResultTableInner(); } finally {
    syncGenerateResult(); try { renderResultBand(); } catch (_) {}
    _rqRestoreFocus(keep); _rqPaint();
  }
}
/**
 * ⑥の必要人数の行の欄の数を決める（v273 で change の処理から分けた。決め方は前と同じ）。
 * 上書きが無いときの数と同じなら上書き解除（既定と比べると、ルールの日に既定の数を入れられなかった。v262）。
 * 返り値: { delta: 元に戻すの履歴の形（変わらなければ null）, key, day, gkey, cleared, num, noOv }
 */
function _summaryReqCommit(el) {
  const key  = el.dataset.key;
  const day  = parseInt(el.dataset.day);
  const dept = el.dataset.dept;
  const def  = parseInt(el.dataset.default) || 0;
  const base = parseInt(el.dataset.base);
  const noOv = isNaN(base) ? def : base;   // 上書きが無いときの数（ルールが当たればルールの数）
  const kind = dept === 'cast' ? 'dailyRequirementsCast' : 'dailyRequirements';
  const map  = dept === 'cast' ? AppState.dailyRequirementsCast : AppState.dailyRequirements;
  if (!map[key]) map[key] = {};
  const before = map[key][day];
  const num = parseInt(el.value);
  const cleared = isNaN(num) || num === noOv;
  if (cleared) delete map[key][day];
  else map[key][day] = num;
  const after = map[key][day];
  return { delta: before === after ? null : [kind, key, String(day), before, after], key, day, gkey: el.dataset.gkey, cleared, num, noOv };
}
/** ⑥の必要人数を決めたあと: 保存・数え直し・表の描き直し（入力の場所を移したあとに描き直す）・②の表・知らせ */
function _summaryReqAfter(list, bulk) {
  if (typeof saveToStorage === 'function') saveToStorage();
  AppState.violations = checkViolations(AppState.shifts);
  // 色（過不足）を描き直す。次の欄へ移ってから描き直し、移った先に入力の場所を戻す（Tab・Enter・↑↓のどれでも）
  _rqRenderResultSoon();
  refreshDailyReqPanelIfOpen();   // ②の日別必要人数の表にも同じ数を出す
  _summaryReqNote(list.filter(r => r.delta), bulk);
}
let _rqRenderTimer = null;
function _rqRenderResultSoon() {
  clearTimeout(_rqRenderTimer);
  _rqRenderTimer = setTimeout(() => { _rqRenderTimer = null; renderResultTable(); }, 0);
}
// 知らせは、続けて入れている間はまとめて1回にする（v273。前は1つ入れるたびに出て、次の欄に重なっていた）
let _sqNotes = [], _sqNoteTimer = null;
function _summaryReqNote(list, bulk) {
  if (!list.length) return;
  const groups = getDepartmentGroups(AppState.staff);
  const items = list.map(r => {
    const g2 = groups.find(x => x.key === r.gkey);
    // 知らせには、実際に決まった数を出す
    const now = g2 ? getDayReq(g2.reqs, g2.dailyReqs || {}, r.key, r.day) : (r.cleared ? r.noOv : r.num);
    const bInfo = g2 ? dayReqBase(g2.reqs, r.key, r.day) : null;
    const why = (r.cleared && bInfo && bInfo.rule) ? `（必要人数のルール${bInfo.rule.names.map(n => `「${n}」`).join('')}の数です）` : '';
    return { key: r.key, day: r.day, now, why };
  });
  if (bulk && items.length > 1) {
    const a = items[0], z = items[items.length - 1];
    const what = `${shiftSym(a.key)} ${a.day}〜${z.day}日（${items.length}日分）の必要人数`;
    const same = items.every(x => x.now === a.now);
    _sqNotes.push({ text: list.every(r => r.cleared) && !same ? `${what}の上書きを消しました（ふだんの数・必要人数のルールの数に戻ります）`
      : `${what}を ${a.now} に設定` + (items.some(x => x.why) ? '（必要人数のルールの数と同じ日は、上書きを消しました）' : ''), long: true });
  } else {
    items.forEach(x => _sqNotes.push({ text: `${shiftSym(x.key)} ${x.day}日 の必要人数を ${x.now} に設定${x.why}`, short: `${shiftSym(x.key)} ${x.day}日→${x.now}`, long: !!x.why }));
  }
  clearTimeout(_sqNoteTimer);
  _sqNoteTimer = setTimeout(() => {
    const n = _sqNotes; _sqNotes = []; _sqNoteTimer = null;
    if (!n.length) return;
    if (n.length === 1) { toast(n[0].text, 'info', n[0].long ? 3000 : 1500); return; }
    const sh = n.map(x => x.short || x.text);
    toast(`必要人数を ${n.length}か所 変えました（${sh.slice(0, 4).join('、')}${n.length > 4 ? ` ほか${n.length - 4}か所` : ''}）。戻すときは「元に戻す」`, 'info', 3500);
  }, 1200);
}
function _renderResultTableInner() {
  try { renderPartialIgnoreBanner(); } catch (_) {}
  const table = document.getElementById('resultTable');
  if (!table) return;
  table.innerHTML = '';
  const days = getDaysInMonth(AppState.settings.targetMonth);

  if (!AppState.generated || AppState.staff.length === 0) {
    table.innerHTML =
      '<tr><td style="padding:30px;text-align:center;color:var(--text-muted)">' +
      'まだシフトが生成されていません。「⑤ 自動生成」タブから実行してください。</td></tr>';
    const sa = document.getElementById('summaryArea');
    if (sa) sa.innerHTML = '';
    return;
  }

  // 違反マップ（すべての違反がシフト表のどこかで見えるように3種類に振り分ける）
  //  cellVio : スタッフ×日が特定できる違反 → そのコマを赤枠に
  //  dayVio  : その日全体の違反（人員不足・スキル不足・副店長不在など） → 日付の見出しに
  //  staffVio: 日付を持たない違反（公休不足 day=0） → 名前セルに
  const cellVio = {}, dayVio = {}, staffVio = {};
  (AppState.violations || []).forEach(v => {
    if (v.staffId && v.day >= 1) {
      (cellVio[v.staffId] = cellVio[v.staffId] || {});
      (cellVio[v.staffId][v.day] = cellVio[v.staffId][v.day] || []).push(v);
    } else if (v.day >= 1) {
      (dayVio[v.day] = dayVio[v.day] || []).push(v);
    } else if (v.staffId) {
      (staffVio[v.staffId] = staffVio[v.staffId] || []).push(v);
    }
  });
  // ふきだしの文は、optimizer.v6.js の検査の文の先頭の印（🚨・⚠️ など）を外して出す（v254。マスの印の形で段階が分かるため）
  const msgsOf = arr => (arr || []).map(x => stripLeadMark(x.message || x.type)).join('\n');

  // ヘッダー
  const STAT_COLS = 7; // 名前列1 + 統計列6（公休/有給他/余/出勤/差/労働時間）
  const thead = document.createElement('thead');
  let headRow = '<tr><th>名前</th>';
  for (let d = 1; d <= days; d++) {
    const w   = getWeekday(AppState.settings.targetMonth, d);
    const cls = w === 0 ? 'weekend-sun' : w === 6 ? 'weekend-sat' : '';
    const dv  = dayVio[d];
    const dLv  = dv ? vioLevelOf(dv) : '';
    const dCls = dv ? ' day-violation lv-' + dLv : '';
    const dTtl = dv ? ` title="${escapeHtml(msgsOf(dv))}"` : '';
    const mark = dv ? `<span class="vio-badge lv-${dLv}">!</span>` : '';
    headRow += `<th class="${cls}${dCls}" data-dayhead="${d}"${dTtl}>${d}${mark}<br><small>${getWeekdayLabel(w)}</small></th>`;
  }
  headRow += '<th>公休</th><th>有給他</th><th>余<br><small>余剰</small></th><th>出勤</th><th>差</th><th>労働<br><small>時間</small></th></tr>';
  thead.innerHTML = headRow;
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  const resGroups = getDepartmentGroups();

  resGroups.forEach(g => {
    if (resGroups.length > 1) {
      const sep = document.createElement('tr');
      sep.className = 'dept-separator';
      sep.innerHTML = `<td colspan="${days + STAT_COLS}" style="background:var(--surface-3);color:var(--text);font-weight:700;padding:4px 8px">${g.label}</td>`;
      tbody.appendChild(sep);
    }

    // スタッフ行
    g.staff.forEach(s => {
      const tr = document.createElement('tr');
      let workCount = 0, publicOffCount = 0, otherOffCount = 0, surplusCount = 0, totalHours = 0;
      const sv = staffVio[s.id];
      const sLv = sv ? vioLevelOf(sv) : '';
      let cells = `<td data-staffhead="${s.id}"${sv ? ` class="row-violation lv-${sLv}" title="${escapeHtml(msgsOf(sv))}"` : ''}>` +
                  `${escapeHtml(s.name)}${sv ? `<span class="vio-badge lv-${sLv}">!</span>` : ''}</td>`;
      for (let d = 1; d <= days; d++) {
        const w     = getWeekday(AppState.settings.targetMonth, d);
        const wcls  = w === 0 ? 'weekend-sun' : w === 6 ? 'weekend-sat' : '';
        const shift = (AppState.shifts[s.id] || {})[d] || '';
        const cls   = getShiftClass(shift) + (isWork(shift) ? ' ' + shiftToneClass(shift) : '');
        const vList   = (cellVio[s.id] || {})[d];
        const vio     = vList ? ' violation e-' + vioLevelOf(vList) : '';
        const vMsg    = vio ? escapeHtml(msgsOf(vList)) : '';
        const isFixed = !!((AppState.fixedShifts[s.id] || {})[d]);
        const fixCls  = isFixed ? ' cell-fixed' : '';
        const titleAttr = isFixed
          ? `title="固定済み${vMsg ? ' / ' + vMsg : ''}"`
          : (vio ? `title="${vMsg}"` : '');
        if (isWork(shift)) { workCount++; totalHours += getShiftHours(shift); }
        else if (isPublicOff(shift)) publicOffCount++;
        else if (shift === '余') surplusCount++;
        else if (isOff(shift)) otherOffCount++;
        cells += `<td class="${wcls}${fixCls}" data-sid="${s.id}" data-day="${d}">
          <span class="shift-cell ${cls}${vio}" draggable="true" ${titleAttr}>${escapeHtml(shiftSym(shift))}</span>
        </td>`;
      }
      // 差 = 公休 - 目標公休（+は余剰、-は不足）
      const offDiff = publicOffCount - (s.maxOff || 0);
      const diffStr = offDiff === 0 ? '0' : (offDiff > 0 ? `+${offDiff}` : `${offDiff}`);
      const diffSty = offDiff < 0 ? 'color:var(--lv-must);font-weight:700'
                    : offDiff > 0 ? 'color:var(--link);font-weight:700' : '';
      const surplusStr = surplusCount > 0 ? `<span style="color:var(--sur-fg);font-weight:700">${surplusCount}</span>` : '';
      cells += `<td>${publicOffCount}</td><td>${otherOffCount || ''}</td><td>${surplusStr}</td>` +
               `<td>${workCount}</td><td style="${diffSty}">${diffStr}</td>` +
               `<td>${totalHours % 1 === 0 ? totalHours : totalHours.toFixed(1)}</td>`;
      tr.innerHTML = cells;
      tbody.appendChild(tr);
    });

    // 集計行 — 定数は各日セルで直接編集可能。出すのは、部門のふだんの必要人数 > 0 のシフト種別と、
    // ふだんは0人でも、この月に日別の人数（手入力・必要人数のルール）があるか、この部門の誰かが表で入っている種類（v263。
    // 深夜など、使う日だけ日別で入れるシフトの行が出ず、⑥で人数を見られなかった）
    const workKeys = AppState.shiftTypes.filter(t => t.countForStaff && !t.isTraining).map(t => t.key);
    const deptKey = g.key === 'cast' ? 'cast' : 'employee';
    const usedIn = key => g.staff.some(s => { const row = AppState.shifts[s.id] || {}; for (let d = 1; d <= days; d++) if (row[d] === key) return true; return false; });
    const anyDayReq = key => { for (let d = 1; d <= days; d++) if ((Number(getDayReq(g.reqs, g.dailyReqs || {}, key, d)) || 0) > 0) return true; return false; };
    // 日ごとに要るスキル（v264）の指定があるシフトも出す（印を見られるように）。その部門にそのシフトを担当する人がいるときだけ
    const anyDaySkill = key => {
      if (!g.staff.some(s => (s.allowedShifts || []).includes(key))) return false;
      for (let d = 1; d <= days; d++) if (daySkillsFor(key, d)) return true;
      return false;
    };
    workKeys.forEach(key => {
      const defaultReq = g.reqs[key] || 0;
      if (defaultReq === 0 && !anyDayReq(key) && !usedIn(key) && !anyDaySkill(key)) return;
      const tr = document.createElement('tr');
      tr.className = 'summary-row';
      let cells = `<td>${escapeHtml(shiftSym(key))} (必要${escapeHtml(defaultReq)})</td>`;
      for (let d = 1; d <= days; d++) {
        let count = 0;
        g.staff.forEach(s => {
          if ((AppState.shifts[s.id] || {})[d] === key) count++;
        });
        const dayReq = getDayReq(g.reqs, g.dailyReqs || {}, key, d);
        const cls = count < dayReq ? 'under' : (count > dayReq ? 'over' : '');
        // 上書きが無いときの数（ルールが当たればルールの数）。入れた数がこれと同じときだけ上書きを消す
        const bInfo = dayReqBase(g.reqs, key, d);
        const ovr = ((g.dailyReqs || {})[key] || {})[d];
        const ruleNote = (ovr == null && bInfo.rule) ? ` / ${dayReqRuleText(bInfo, defaultReq)}` : '';
        // 日ごとに要るスキル（v264）の日は点線の枠と title
        const dsT = daySkillTitle(key, d);
        // 配置人数(count)を上に小さく、その下に編集できる定数(必要人数)入力
        // 足りないマスは、上の小さな数（入っている人数）を「理由を見る」ボタンにする（v265。Tab で止まり Enter でも開く）
        const countHtml = count < dayReq
          ? `<button type="button" class="short-why calc-view-only" data-sw-day="${d}" data-sw-key="${escapeHtml(key)}" data-sw-g="${escapeHtml(g.key)}"
               aria-label="${escapeHtml(`${d}日の${g.key === 'cast' ? 'キャストの' : ''}${shiftNameText(key)}が${dayReq - count}人足りない理由を見る`)}" title="足りない理由を見る">${count}</button>`
          : `<div style="font-size:10px;color:var(--text-muted);line-height:1">${count}</div>`;
        cells += `<td class="${cls}${dsT ? ' ds-mark' : ''}" style="padding:0">
          ${countHtml}
          <input type="number" min="0" max="99" value="${escapeHtml(dayReq)}" enterkeyhint="next" autocomplete="off"
            class="summary-req-input" data-key="${escapeHtml(key)}" data-day="${d}"
            data-dept="${deptKey}" data-gkey="${escapeHtml(g.key)}" data-default="${escapeHtml(defaultReq)}" data-base="${escapeHtml(bInfo.base)}"
            title="配置 ${count}人 / 必要 ${escapeHtml(dayReq)}人（この数字が定数。変更できます）${escapeHtml(ruleNote)}${dsT ? escapeHtml(' / ' + dsT) : ''}"
            style="width:100%;height:20px;border:none;background:transparent;text-align:center;font-size:11px;font-weight:700"/>
        </td>`;
      }
      cells += '<td></td><td></td><td></td><td></td><td></td><td></td>';
      tr.innerHTML = cells;
      tbody.appendChild(tr);
    });
  });

  table.appendChild(tbody);

  // 集計行の定数（必要人数）をシフト表から直接編集
  table.querySelectorAll('.summary-req-input').forEach(el => {
    // 入力欄クリックでセル編集モーダルが開かないように伝播を止める
    el.addEventListener('click', e => e.stopPropagation());
    el.addEventListener('change', e => {
      const r = _summaryReqCommit(e.target);
      if (r.delta) recordDeltaHistory([r.delta]);   // 元に戻すで戻せるように（v273）
      _summaryReqAfter([r]);
    });
  });

  setupDragAndDrop();
  setupManualEdit();
  renderSummary();
}

function renderSummary() {
  const area = document.getElementById('summaryArea');
  if (!area) return;
  const days = getDaysInMonth(AppState.settings.targetMonth);
  const groups = getDepartmentGroups();

  let html = '';
  groups.forEach(g => {
    if (groups.length > 1) html += `<h4 style="margin:8px 0 4px">${g.label}</h4>`;
    html += '<table style="width:auto"><thead><tr><th>スタッフ</th>';
    AppState.shiftTypes.forEach(t => html += `<th>${escapeHtml(shiftSymOf(t))}</th>`);
    html += '<th>公休</th><th>有給他</th><th>出勤日数</th><th>差</th><th>総労働時間</th></tr></thead><tbody>';

    g.staff.forEach(s => {
      const counts = {};
      AppState.shiftTypes.forEach(t => { counts[t.key] = 0; });
      let publicOff = 0, otherOff = 0, workCount = 0, totalHours = 0;
      for (let d = 1; d <= days; d++) {
        const sh = (AppState.shifts[s.id] || {})[d] || '';
        if (counts[sh] !== undefined) {
          counts[sh]++;
          workCount++;
          totalHours += getShiftHours(sh);
        } else if (isPublicOff(sh)) {
          publicOff++;
        } else if (isOff(sh)) {
          otherOff++;
        }
      }
      const offDiff = publicOff - (s.maxOff || 0);
      const diffStr = offDiff === 0 ? '0' : (offDiff > 0 ? `+${offDiff}` : `${offDiff}`);
      html += `<tr><td>${escapeHtml(s.name)}</td>`;
      AppState.shiftTypes.forEach(t => html += `<td>${counts[t.key]}</td>`);
      html += `<td>${publicOff}</td><td>${otherOff || ''}</td><td>${workCount}</td>` +
              `<td>${diffStr}</td><td>${totalHours % 1 === 0 ? totalHours : totalHours.toFixed(1)}</td></tr>`;
    });
    html += '</tbody></table>';
  });
  area.innerHTML = html;
}

// ===== ドラッグ＆ドロップ =====
let dragSource = null;

function setupDragAndDrop() {
  document.querySelectorAll('.result-table .shift-cell[draggable="true"]').forEach(cell => {
    cell.addEventListener('dragstart', e => {
      dragSource = e.target.closest('td');
      e.target.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
    });
    cell.addEventListener('dragend', e => {
      e.target.classList.remove('dragging');
      document.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));
      dragSource = null;
    });
  });
  document.querySelectorAll('.result-table td[data-sid]').forEach(td => {
    td.addEventListener('dragover', e => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const span = td.querySelector('.shift-cell');
      if (span) span.classList.add('drag-over');
    });
    td.addEventListener('dragleave', () => {
      const span = td.querySelector('.shift-cell');
      if (span) span.classList.remove('drag-over');
    });
    td.addEventListener('drop', e => {
      e.preventDefault();
      if (!dragSource || dragSource === td) return;
      // 計算中は手で変えない（終わった答えで上書きされる）
      if (typeof calcBusy === 'function' && calcBusy()) { calcBusyToast(); return; }
      recordShiftHistory();
      const sid1 = dragSource.dataset.sid, d1 = parseInt(dragSource.dataset.day);
      const sid2 = td.dataset.sid,         d2 = parseInt(td.dataset.day);
      const v1 = (AppState.shifts[sid1] || {})[d1] || '';
      const v2 = (AppState.shifts[sid2] || {})[d2] || '';
      const beforeEdit = { shifts: JSON.parse(JSON.stringify(AppState.shifts)),        // 警告の比べる元
                           fixed:  JSON.parse(JSON.stringify(AppState.fixedShifts || {})) };
      if (!AppState.shifts[sid1]) AppState.shifts[sid1] = {};
      if (!AppState.shifts[sid2]) AppState.shifts[sid2] = {};
      AppState.shifts[sid1][d1] = v2;
      AppState.shifts[sid2][d2] = v1;
      // 固定(🔒)も値と一緒に移動させる（取り残しによる誤固定を防ぐ）
      if (!AppState.fixedShifts[sid1]) AppState.fixedShifts[sid1] = {};
      if (!AppState.fixedShifts[sid2]) AppState.fixedShifts[sid2] = {};
      const f1 = AppState.fixedShifts[sid1][d1];
      const f2 = AppState.fixedShifts[sid2][d2];
      if (f2 != null) AppState.fixedShifts[sid1][d1] = f2; else delete AppState.fixedShifts[sid1][d1];
      if (f1 != null) AppState.fixedShifts[sid2][d2] = f1; else delete AppState.fixedShifts[sid2][d2];
      dragSource = null;
      refreshAfterManualEdit('シフトを交換しました', beforeEdit);
    });
  });
}

// ===== 手動シフト編集（モーダル） =====
let editingCell = null;
let modalListenersInstalled = false;

/** モーダル内のシフト選択肢を動的生成 */
function renderModalOptions() {
  const container = document.getElementById('shiftOptionContainer');
  if (!container) return;
  container.innerHTML = '';

  // 出勤シフト（動的）
  AppState.shiftTypes.forEach(t => {
    const btn = document.createElement('button');
    btn.className = 'shift-option';
    btn.dataset.shift = t.key;
    btn.textContent   = shiftSymOf(t);   // 表示用の記号（data-shift は key のまま）
    btn.title         = t.label;
    btn.style.cssText = `background:${shiftToneVar(t.key)};border-color:${shiftToneVar(t.key)};color:var(--text)${String(t.key).indexOf('責') >= 0 ? ';text-decoration:underline 2px' : ''}`;
    container.appendChild(btn);
  });

  // 休み系（固定）
  [
    { shift: '休', label: '公休',       bg: 'var(--surface)', color: 'var(--text-muted)' },
    { shift: '公', label: '公休扱い',   bg: 'var(--surface)', color: 'var(--text-muted)' },
    { shift: '有', label: '有給',       bg: 'var(--surface)', color: 'var(--text-soft)' },
    { shift: '半', label: '半休',       bg: 'linear-gradient(135deg, var(--surface-3) 0 50%, var(--surface) 50%)', color: 'var(--text-soft)' },
    { shift: '余', label: '余剰（人員余り）', bg: 'repeating-linear-gradient(135deg, var(--sur) 0 4px, var(--sur-2) 4px 8px)', color: 'var(--sur-fg)' },
    { shift: '☆', label: '希望休',     bg: 'var(--surface)', color: 'var(--text-muted)' },
    { shift: '季', label: '季節休暇',   bg: 'var(--surface)', color: 'var(--text-muted)' },
    { shift: '引', label: '引継',       bg: 'var(--surface)', color: 'var(--text-muted)' },
    { shift: '慶', label: '慶弔休',     bg: 'var(--surface)', color: 'var(--text-muted)' },
    { shift: '',   label: '空白（消去）', bg: 'var(--surface)', color: 'var(--text-muted)' },
  ].forEach(o => {
    const btn = document.createElement('button');
    btn.className = 'shift-option';
    btn.dataset.shift = o.shift;
    btn.textContent   = o.shift || '―';
    btn.title         = o.label;
    btn.style.cssText = `background:${o.bg};color:${o.color}`;
    container.appendChild(btn);
  });
}

function setupManualEdit() {
  const modal       = document.getElementById('shiftEditModal');
  const modalTarget = document.getElementById('modalTarget');
  const modalCancel = document.getElementById('modalCancel');

  // セルクリック → モーダル表示（テーブル再描画ごとに登録）
  document.querySelectorAll('.result-table td[data-sid]').forEach(td => {
    td.style.cursor = 'pointer';
    td.addEventListener('click', e => {
      if (dragSource) return;
      editingCell = td;
      const sid   = td.dataset.sid;
      const d     = parseInt(td.dataset.day);
      const staff = AppState.staff.find(s => s.id === sid);
      if (modalTarget) modalTarget.textContent = `${staff ? staff.name : ''} - ${d}日`;
      renderModalOptions();
      modal.classList.add('show');
      e.stopPropagation();
    });
  });

  // モーダル固定リスナーは1度だけ登録
  if (modalListenersInstalled) return;
  modalListenersInstalled = true;

  // シフト選択（イベント委譲）
  const optContainer = document.getElementById('shiftOptionContainer');
  optContainer.addEventListener('click', e => {
    e.stopPropagation();
    const btn = e.target.closest('.shift-option');
    if (!btn || !editingCell) return;
    if (typeof calcBusy === 'function' && calcBusy()) { calcBusyToast(); return; }
    recordShiftHistory();
    const sid      = editingCell.dataset.sid;
    const d        = parseInt(editingCell.dataset.day);
    const newShift = btn.dataset.shift;
    const beforeEdit = { shifts: JSON.parse(JSON.stringify(AppState.shifts)),          // 警告の比べる元
                         fixed:  JSON.parse(JSON.stringify(AppState.fixedShifts || {})) };
    if (!AppState.shifts[sid]) AppState.shifts[sid] = {};
    AppState.shifts[sid][d] = newShift;
    // 手動編集は fixedShifts にも保存 → 再最適化でも固定される
    if (!AppState.fixedShifts[sid]) AppState.fixedShifts[sid] = {};
    if (newShift) {
      AppState.fixedShifts[sid][d] = newShift;
    } else {
      delete AppState.fixedShifts[sid][d]; // 空白（消去）で固定解除
    }
    const staffName = (AppState.staff.find(s => s.id === sid) || {}).name || '';
    modal.classList.remove('show');
    editingCell = null;
    const fixedMark = newShift ? '（固定）' : '';
    refreshAfterManualEdit(`${staffName} ${d}日 →「${newShift ? shiftSym(newShift) : '空'}」に変更${fixedMark}`, beforeEdit);
  });

  // キャンセル
  modalCancel.addEventListener('click', e => {
    e.stopPropagation();
    modal.classList.remove('show');
    editingCell = null;
  });

  // 背景クリックで閉じる
  modal.addEventListener('click', e => {
    if (e.target === modal) {
      modal.classList.remove('show');
      editingCell = null;
    }
  });
}

/* ===== 編集履歴（Excel ライクな 元に戻す／やり直し） ===== */
let _undoStack = [];
let _redoStack = [];

function _snapshotShiftState() {
  return {
    shifts: JSON.parse(JSON.stringify(AppState.shifts || {})),
    fixed:  JSON.parse(JSON.stringify(AppState.fixedShifts || {})),
    // A1: 「◯日以前は数えない」も一緒に控える（途中から作り直すを ↩ しても残り、前半の🚨・⛔が隠れていた）
    cut:    parseInt(AppState.settings.ignoreVioBeforeDay) || 0,
  };
}

// 余の解消などの「変えた所だけ」の履歴。[種類, 行, 列, 前の値, 後の値] の並び。
// 表まるごと（希望・必要人数・有給日数まで）を戻すと、あとで④などで入れた値まで消えるので、
// 変えたマスと項目だけを、いまもその値のままのときに戻す。
// 種類: 'shifts' 'requests' 'fixedShifts' 'dailyRequirements' 'dailyRequirementsCast' 'paid'（有給日数）
// T: 当てる先（既定は AppState。🧭・🩹の控えにも当てる）。kinds: 当てる種類（無ければ全部）
function _applyChangeList(list, dir, T, kinds) {
  T = T || AppState;
  (list || []).forEach(([k, id, d, from, to]) => {
    if (kinds && !kinds.includes(k)) return;
    const want = dir === 'undo' ? to : from, set = dir === 'undo' ? from : to;
    if (k === 'paid') {
      const s = (T.staff || []).find(x => x.id === id);
      if (s && s.paidLeave === want) s.paidLeave = set;
      return;
    }
    if (k === 'dailySkills') {                   // ②のスキル要件の日別上書き（v273）: id は [スキル名, 'req'／'min']
      const [name, field] = id;
      const M = T.dailySkills || (T.dailySkills = {});
      if (((M[name] || {})[d] || {})[field] !== want) return;
      if (set === undefined) { if (M[name] && M[name][d]) { delete M[name][d][field]; if (!Object.keys(M[name][d]).length) delete M[name][d]; } }
      else { M[name] = M[name] || {}; M[name][d] = M[name][d] || {}; M[name][d][field] = set; }
      return;
    }
    const M = T[k] || (T[k] = {});
    const row = M[id] || {};
    if (row[d] !== want) return;                 // あとから変えられた所は触らない
    if (set === undefined) { delete row[d]; if (M[id] && !Object.keys(M[id]).length) delete M[id]; }
    else { M[id] = row; row[d] = set; }
  });
}
// 変えた所を調べるための控え（表・希望・🔒固定・日ごとの必要人数・有給日数）
const _DELTA_MAPS = ['shifts', 'requests', 'fixedShifts', 'dailyRequirements', 'dailyRequirementsCast'];
function captureChangeBase() {
  const o = {};
  _DELTA_MAPS.forEach(k => { o[k] = JSON.parse(JSON.stringify(AppState[k] || {})); });
  o.paid = {}; (AppState.staff || []).forEach(s => { o.paid[s.id] = s.paidLeave; });
  return o;
}
/** 控えと今を比べて、変えた所の一覧を返す（_applyChangeList の形） */
function changesSince(base) { return changesBetween(base, captureChangeBase()); }
/** 2つの控えの間で変わった所の一覧 */
function changesBetween(base, now) {
  const out = [];
  _DELTA_MAPS.forEach(k => {
    const A = base[k], B = now[k];
    new Set([...Object.keys(A), ...Object.keys(B)]).forEach(id => {
      const a = A[id] || {}, b = B[id] || {};
      new Set([...Object.keys(a), ...Object.keys(b)]).forEach(d => { if (a[d] !== b[d]) out.push([k, id, d, a[d], b[d]]); });
    });
  });
  Object.keys(now.paid).forEach(id => { if (base.paid[id] !== now.paid[id]) out.push(['paid', id, null, base.paid[id], now.paid[id]]); });
  return out;
}

/**
 * 変更そのもの（base0→mid の全部）と、そのあとの計算で動いた表のマス（mid→今 の shifts だけ）を
 * 合わせた一覧。計算中に利用者が入れた希望・必要人数・有給日数・スタッフは含めない
 * （含めると、元に戻す・やめるで一緒に消えていた）。
 */
function changesOfChangeAndCalc(base0, mid) {
  if (!mid) return changesSince(base0);
  const list = changesBetween(base0, mid);
  changesSince(mid).filter(c => c[0] === 'shifts').forEach(c => {
    const same = list.find(x => x[0] === c[0] && x[1] === c[1] && x[2] === c[2]);
    if (same) same[4] = c[4]; else list.push([c[0], c[1], c[2], c[3], c[4]]);
  });
  return list.filter(x => x[3] !== x[4]);
}
/**
 * 表などの「指紋」。空の入れ物（空の希望・空の日ごとの必要人数など）は無視する。
 * 見積もりで仮に書いて戻すと空の入れ物が残り、中身は同じなのに「表が変わった」と
 * 取り違えていた（おすすめが止まる・🎓の候補が作り直されて選び直しが消える）。
 */
function contentFingerprint() {
  const clean = _fpClean;
  return JSON.stringify([AppState.settings.targetMonth, clean(AppState.shifts), clean(AppState.requests),
    clean(AppState.fixedShifts), clean(AppState.dailyRequirements), clean(AppState.dailyRequirementsCast),
    (AppState.staff || []).map(s => [s.id, s.paidLeave])]);
}
/** 空の入れ物を無視して並べ直したもの（指紋用） */
function _fpClean(o) {
  const clean = (o) => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return o;
    const r = {};
    Object.keys(o).sort().forEach(k => {
      const v = clean(o[k]);
      if (v === undefined || v === null || v === '') return;
      if (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length) return;
      r[k] = v;
    });
    return r;
  };
  return clean(o);
}
/**
 * 表を作るもとになる入力（希望・必要人数・担当など）の指紋。生成した直後に控え（genBase.inputFp）、
 * いまと違えば「表が古い（希望や設定を変えたあと）」とみなす。🔒固定と表そのものは入れない
 * （手で直したマスや途中から作り直すの🔒で、古いと言わないように）。
 */
function genInputFp() {
  const c = _fpClean;
  return JSON.stringify([AppState.settings.targetMonth, c(AppState.requests),
    c(AppState.dailyRequirements), c(AppState.dailyRequirementsCast),
    c(AppState.roleRequirements), c(AppState.roleRequirementsCast),
    // スキル設定の「なるべく総務に入れない」（v269）は表の作り方に効かないので入れない（前の版と同じ指紋。印を変えても「古い表」と言わない）
    c(Array.isArray(AppState.skills) ? AppState.skills.map(k => { if (!k || typeof k !== 'object' || !('noSomu' in k)) return k; const o = Object.assign({}, k); delete o.noSomu; return o; }) : AppState.skills),
    c(AppState.dailySkills),
    (AppState.staff || []).map(s => [s.id, s.allowedShifts, s.paidLeave, s.maxOff, s.positionType, s.department])]
    // 日ごとに要るスキル（v264）は、指定があるときだけ足す（無い月は前の版と同じ指紋。保存してある表を「古い」と言わない）
    .concat(hasAnyDayShiftSkills() ? [c(AppState.dailyShiftSkills)] : [])
    // v269: 「責任者として数える」シフトも、印があるときだけ足す（無い月は前の版と同じ指紋）
    .concat(hasAnyRespLike() ? [['respLike', (AppState.shiftTypes || []).filter(t => isRespLikeShift(t.key)).map(t => t.key)]] : []));
}
/**
 * 日ごとに要るスキル（v264）の中のスキル名を from → to に直す。to が null なら外す（空になった指定は消す）。
 * スキルの改名・削除で使う。直した指定（日・シフト）の数を返す
 */
function renameDayShiftSkill(from, to) {
  const m = AppState.dailyShiftSkills || {};
  let n = 0;
  Object.keys(m).forEach(k => {
    Object.keys(m[k] || {}).forEach(d => {
      const arr = m[k][d];
      if (!Array.isArray(arr) || !arr.includes(from)) return;
      n++;
      const next = Array.from(new Set(arr.map(x => x === from ? to : x).filter(x => x != null)));
      if (next.length) m[k][d] = next; else delete m[k][d];
    });
    if (!Object.keys(m[k] || {}).length) delete m[k];
  });
  return n;
}
/** いまの表の状態: 'none'（まだ作っていない・別の月）/ 'stale'（作ったあとに希望・設定を変えた）/ 'ok' */
function genTableState() {
  const made = !!(AppState.generated && Object.keys(AppState.shifts || {}).length);
  if (!made) return 'none';
  const gb = AppState.genBase;
  if (gb && gb.month && gb.month !== AppState.settings.targetMonth) return 'none';
  if (AppState._needsRegen) return 'stale';
  if (gb && gb.inputFp && gb.inputFp !== genInputFp()) return 'stale';
  return 'ok';
}

// A3: 🧭・🩹が開いている間に積まれた「変えた所だけ」の変更を、その画面の「戻す」の控えにも当てる
// （控えを丸ごと戻すと、その間に⚖️余の解消などで入れた変更まで消えていた）
const _snapRebasers = new Set();
// 組は写さない: 控えに当てるときも履歴に積むときも、変更の一覧（[種類, 行, 列, 前, 後] の組）は同じ配列のまま渡す。
// 控えを丸ごと戻したあとに、履歴の組そのものを書き換えて付け替えるため（C12）
function _rebaseSnaps(list, dir) {
  _snapRebasers.forEach(f => { try { f(list, dir); } catch (e) { console.warn('rebase', e); } });
}
/** C12: 控えに当てた記録（組 → 控えの元の値と当てた値）。画面の控えごとに1つ持つ */
function _newSnapRec() { return { m: new Map(), lists: new Set() }; }
/**
 * C12: 「変えた所だけ」の変更を、🧭・🩹の「戻す」の控え（T）に当てる（控え専用。AppState には _applyChangeList）。
 * その画面が同じ項目を先に変えていて、控えの値が変更の前の値と違うときも飛ばさない:
 * 数（日ごとの必要人数・有給日数）は「控えの値＋変更で増えた分」、希望・🔒は「変更の後の値」を控えに入れる。
 * 当てた値と控えの元の値を rec に覚え、元に戻す（'undo'）では控えを元の値に戻す。
 */
function _rebaseSnapWith(list, dir, T, kinds, rec) {
  if (!list || !T) return;
  const num = (k) => k === 'paid' || k === 'dailyRequirements' || k === 'dailyRequirementsCast';
  (list || []).forEach(c => {
    const [k, id, d, from, to] = c;
    if (kinds && !kinds.includes(k)) return;
    if (k === 'dailySkills') return;   // 控え（🧭・🩹）はスキル要件の日別上書きを持たない（v273）
    let get, put;
    if (k === 'paid') {
      const s = (T.staff || []).find(x => x.id === id);
      if (!s) return;
      get = () => s.paidLeave; put = (v) => { s.paidLeave = v; };
    } else {
      const M = T[k] || (T[k] = {});
      get = () => (M[id] || {})[d];
      put = (v) => {
        if (v === undefined) { if (M[id]) { delete M[id][d]; if (!Object.keys(M[id]).length) delete M[id]; } }
        else { M[id] = M[id] || {}; M[id][d] = v; }
      };
    }
    // 数の欄が空（日ごとの必要人数が既定のまま）のときは、画面に出ている人数として数える
    const eff = (v) => {
      if (v != null && v !== '') return Number(v) || 0;
      if (k === 'paid') return 0;
      const reqs = k === 'dailyRequirementsCast' ? (T.roleRequirementsCast || AppState.roleRequirementsCast || {})
                                                 : (T.roleRequirements || AppState.roleRequirements || {});
      return Number(getDayReq(reqs, null, id, parseInt(d))) || 0;
    };
    const sv = get();
    if (dir === 'undo') {
      const r = rec && rec.m.get(c);
      if (r) { if (sv === r.val) put(r.orig); return; }     // 当てたままなら、控えの元の値に戻す
      if (sv === to) put(from);                             // 控えを取る前の変更は、いつもの決まりで戻す
      return;
    }
    let v;
    if (sv === from) v = to;
    else if (num(k)) v = Math.max(0, eff(sv) + (eff(to) - eff(from)));
    else v = to;
    if (rec) rec.m.set(c, { orig: sv, val: v });
    put(v);
  });
  if (rec) { if (dir === 'undo') rec.lists.delete(list); else rec.lists.add(list); }
}
/**
 * C12: 控えで丸ごと戻したあと、その控え（rec）に当てた変更の履歴の組を、戻したあとの値に付け替える
 * （組は写さず、その配列をそのまま書き換える）。付け替えないと、あとの元に戻す・やり直すが、
 * 「いまもその値のままの所だけ」の決まりで飛ばされるか、その画面が変えた途中の値へ戻していた。
 * 返り値: 余の解消・余の使い道の変更を控えに残したか（知らせるため）
 */
function _retargetSnapHistory(kinds, rec) {
  if (!rec) return false;
  const kept = rec.lists.size > 0;
  // 記録はどれも「控えに当てる前の値 → 当てた値」の順につながっている（元に戻す・やり直すは後ろから順に
  // 当たるため）ので、控えの値を見ずに全部付け替える（同じ項目に、取り消したあとの別の変更が重なっていても
  // つながりが切れない）
  rec.m.forEach((r, c) => {
    if (kinds && !kinds.includes(c[0])) return;
    c[3] = r.orig; c[4] = r.val;
  });
  return kept;
}
const SNAP_KEPT_MSG = '余の解消・余の使い道で入れた変更は残しています。戻すときは「元に戻す」を押してください';
/** 変えた所だけの履歴を積む（余の解消が実行されたとき）。組は写さない（上の _rebaseSnaps の注意） */
function recordDeltaHistory(list, opts) {
  if (!list || !list.length) return;
  const noRebase = !!(opts && opts.noRebase);   // 開いている画面の「戻す」の控えには当てない（元に戻す・やり直すでも当てない）
  if (!noRebase) _rebaseSnaps(list, 'redo');
  _undoStack.push(noRebase ? { delta: list, noRebase } : { delta: list });
  if (_undoStack.length > 100) _undoStack.shift();
  _redoStack = []; _redoBeforeRecord = null;
  updateHistoryButtons();
}
/**
 * 画面の控えで丸ごと戻した変更の組を、元に戻す・やり直すの履歴から外す（戻したあとに ↩・↪ が何もしない・取り消した変更をもう一度入れる、
 * にならないように）。redo: その画面で最初に組を積む前の「やり直す」の履歴（_redoSaveForSnap）。外したあと、そのあとにほかの変更が
 * 履歴に積まれていなければ（元に戻すの履歴が積む前と同じ）、やり直すの履歴を戻す（v267 の直し: 直してから取り消すと ↪ が消えていた）
 */
function _dropHistoryDeltas(lists, redo) {
  if (!lists || !lists.size) return;
  _undoStack = _undoStack.filter(st => !(st.delta && lists.has(st.delta)));
  _redoStack = _redoStack.filter(st => !(st.delta && lists.has(st.delta)));
  if (redo && !_redoStack.length && _undoStack.length === redo.undoLen && (!redo.undoLen || _undoStack[_undoStack.length - 1] === redo.undoTop)) {
    _redoStack = redo.redo; _redoBeforeRecord = null;
  }
  updateHistoryButtons();
}
/** 画面の中で最初に組を積んだときに、積む前の「やり直す」の履歴と、元に戻すの履歴の形を控える（_dropHistoryDeltas の redo） */
function _redoSaveForSnap(redoBefore) {
  const n = _undoStack.length - 1;   // 積んだ組（いちばん上）を除いた数
  return { redo: redoBefore || [], undoLen: n, undoTop: n > 0 ? _undoStack[n - 1] : null };
}
function _afterHistoryApply(touchedStaff, delta) {
  try { _afterHistoryApplyInner(touchedStaff); } finally { syncGenerateResult(); }
  // 日ごとの必要人数・スキル要件を戻した・やり直したとき（v273）: ②の表、④の「あと何人休めるか」ときつい日の知らせも数え直す
  if (delta && delta.some(c => /^daily/.test(c[0]))) {
    refreshDailyReqPanelIfOpen();
    if (typeof scheduleCalendarMargins === 'function') scheduleCalendarMargins();
  }
}
function _afterHistoryApplyInner(touchedStaff) {
  AppState.violations  = checkViolations(AppState.shifts);
  renderResultTable();   // レポートの描き直しは、この中の syncGenerateResult に任せる（C1）
  if (touchedStaff && typeof renderStaffTable === 'function') renderStaffTable();
  if (typeof saveToStorage === 'function') saveToStorage();
  updateHistoryButtons();
}

/** 編集を加える「直前」の状態を履歴に積む（手動編集ハンドラの先頭で呼ぶ） */
// 積む前のやり直す履歴。積んだ履歴を捨てる（自動修正が改善しなかった・中止した、
// 途中から作り直すを中止した）ときに元に戻す。捨てたのに、やり直すの履歴だけ消えていた。
let _redoBeforeRecord = null;
function recordShiftHistory() {
  _undoStack.push(_snapshotShiftState());
  if (_undoStack.length > 100) _undoStack.shift();
  _redoBeforeRecord = _redoStack;
  _redoStack = []; // 新しい編集をしたら やり直し履歴は破棄
  updateHistoryButtons();
}

/**
 * 生成する直前の表の控え（v243）。生成し直したあとも ↩ で前の表へ戻れるように、元に戻すの履歴に積む。
 * 表と🔒に加えて、生成直後の控え（genBase）と変えたマスの記録（editLog）も持つ（戻したあと、前の表から
 * 変えたマスを「生成から変えたマス」として数え直さないように）。まだ表が無い・別の月のときは null
 * （初めて作ったときは空の表には戻さない）。
 */
function genHistorySnapshot() {
  if (typeof genTableState === 'function' && genTableState() === 'none') return null;
  const st = _snapshotShiftState();
  st.gen = { genBase: JSON.parse(JSON.stringify(AppState.genBase || null)),
             editLog: JSON.parse(JSON.stringify(AppState.editLog || [])) };
  return st;
}
/** 生成のあとに呼ぶ。生成する前の表があれば履歴に積み、無ければ今までどおり履歴を空にする */
function pushGenHistory(snap) {
  if (!snap) { resetShiftHistory(); return; }
  _undoStack.push(snap);
  if (_undoStack.length > 100) _undoStack.shift();
  _redoStack = []; _redoBeforeRecord = null;
  updateHistoryButtons();
}
// 生成をまたいで戻す・やり直すとき: 控えと記録も入れ替え、条件が違う表なら知らせる
function _swapGenState(st) {
  const cur = _snapshotShiftState();
  cur.gen = { genBase: JSON.parse(JSON.stringify(AppState.genBase || null)),
              editLog: JSON.parse(JSON.stringify(AppState.editLog || [])) };
  AppState.genBase = st.gen.genBase;
  AppState.editLog = st.gen.editLog || [];
  _applyShiftState(st);
  if (typeof renderEditSummary === 'function') renderEditSummary();
  return cur;
}
function _genSwapNote(what) {
  const stale = typeof genTableState === 'function' && genTableState() === 'stale';
  toast(`${what}。` + (stale ? 'この表は、いまの希望・設定とは違う条件で作った古い表です（エラーはいまの設定で数え直しています）' : ''),
        stale ? 'warning' : 'info', stale ? 7000 : 2500);
}

/** 生成直後などに履歴をリセット（この状態が一番最初の戻り先になる） */
function resetShiftHistory() {
  _undoStack = [];
  _redoStack = []; _redoBeforeRecord = null;
  updateHistoryButtons();
  // ②の「まとめて入れました（元に戻す）」の知らせも消す（v273。戻す先の履歴が無くなるため）
  const m = typeof document !== 'undefined' && document.getElementById('rqMsgRoles');
  if (m && !m.hidden) { m.hidden = true; m.innerHTML = ''; }
}

function _applyShiftState(st) {
  AppState.shifts      = JSON.parse(JSON.stringify(st.shifts));
  AppState.fixedShifts = JSON.parse(JSON.stringify(st.fixed));
  if ('cut' in st) AppState.settings.ignoreVioBeforeDay = st.cut;   // 古い控えに無ければ触らない
  _afterHistoryApply(false);
}

function undoShiftEdit() {
  // 計算中は戻さない（終わった答えで上書きされ、戻した表が消える）
  if (typeof calcBusy === 'function' && calcBusy()) { calcBusyToast(); return; }
  if (_undoStack.length === 0) { toast('これ以上 戻せません', 'info', 1200); return; }
  const st = _undoStack.pop();
  if (st.delta) {                               // 変えた所だけを戻す
    _applyChangeList(st.delta, 'undo');
    if (!st.noRebase) _rebaseSnaps(st.delta, 'undo');
    _redoStack.push(st);
    _afterHistoryApply(st.delta.some(c => c[0] === 'paid'), st.delta);
  } else if (st.gen) {                          // 生成する前の表へ戻す
    _redoStack.push(_swapGenState(st));
    updateHistoryButtons();
    _genSwapNote('生成する前の表に戻しました（「やり直す」で、生成した表に戻れます）');
    return;
  } else {
    _redoStack.push(_snapshotShiftState());
    _applyShiftState(st);
  }
  toast('元に戻しました', 'info', 1200);
}

function redoShiftEdit() {
  if (typeof calcBusy === 'function' && calcBusy()) { calcBusyToast(); return; }
  if (_redoStack.length === 0) { toast('やり直す操作がありません', 'info', 1200); return; }
  const st = _redoStack.pop();
  if (st.delta) {
    _applyChangeList(st.delta, 'redo');
    if (!st.noRebase) _rebaseSnaps(st.delta, 'redo');
    _undoStack.push(st);
    _afterHistoryApply(st.delta.some(c => c[0] === 'paid'), st.delta);
  } else if (st.gen) {                          // 生成した表へ進める
    _undoStack.push(_swapGenState(st));
    updateHistoryButtons();
    _genSwapNote('生成した表に戻しました');
    return;
  } else {
    _undoStack.push(_snapshotShiftState());
    _applyShiftState(st);
  }
  toast('やり直しました', 'info', 1200);
}

/** 直前に積んだ履歴を取り消す（修復が改善しなかった場合などに使う） */
function discardLastShiftHistory() {
  if (_undoStack.length > 0) _undoStack.pop();
  if (_redoBeforeRecord) { _redoStack = _redoBeforeRecord; _redoBeforeRecord = null; }
  updateHistoryButtons();
}

function updateHistoryButtons() {
  const u = document.getElementById('btnUndo');
  const r = document.getElementById('btnRedo');
  if (u) u.disabled = _undoStack.length === 0;
  if (r) r.disabled = _redoStack.length === 0;
}

/**
 * 手動編集後の一括更新
 * - 違反再チェック
 * - 結果テーブル全体を再描画
 * - 診断レポートを更新
 * - localStorage に保存
 */
// 手で直した後の数え直し。悪くなったときの警告は、呼び出し側の「交換しました」
// などの知らせと1つにまとめて出す（別々に出すと、後の知らせで警告が上書きされて
// 見えなかった）。doneMsg を渡すとまとめて表示し、渡さなければ警告だけを出す。
// before: 手直しの直前の {shifts, fixed}。これをいまの設定で数え直して比べる。
// 保存されていた一覧や、設定を変える前の一覧と比べると、誤って警告が出ていた。
// 固定マス（🔒）も手直し前のものを使う（入れ替えで🔒も動くため、手直し後の🔒で
// 数えると、良くなったのに「悪くなりました」と出ることがあった）。
function refreshAfterManualEdit(doneMsg, before) {
  if (before && before.shifts && typeof noteEdits === 'function') noteEdits('手', before.shifts);
  let prevV = AppState.violations || [];
  if (before && before.shifts) {
    const nowFixed = AppState.fixedShifts;
    try { AppState.fixedShifts = before.fixed || nowFixed; prevV = checkViolations(before.shifts); }
    finally { AppState.fixedShifts = nowFixed; }
  }
  const prevSc = scoreViolations(prevV);
  AppState.violations = checkViolations(AppState.shifts);
  const nowSc = scoreViolations(AppState.violations);
  const warns = [];
  // 6連勤以上（コンプラ違反）が新しくできた、または伸びたときだけ、誰の何日かを出す。
  // 手直し前の同じ人の6連勤以上と日が重なり、その長さ以下なら（縮めた・変わらない）出さない。
  compWorsened(prevV, AppState.violations).forEach(v => {
    const nm = (AppState.staff.find(s => s.id === v.staffId) || {}).name || '';
    warns.push(`6連勤以上：${nm}さん ${v.from >= 1 ? v.from + '日' : '前月'}〜${v.to}日が${v.len}連勤になりました`);
  });
  // そのほか悪くなったもの（件数と連勤の超過日数を分けて出す）
  const up = scoreWorsened(nowSc, prevSc).filter(x => x.key !== 'comp');
  if (up.length) {
    const lab = (k) => k === 'over' ? '連勤の超過' : k === 'bsOver' ? '切り替えの超過' : k === 'soft' ? 'できれば'
      : ((typeof VIOLATION_LABEL !== 'undefined' && VIOLATION_LABEL[k]) || k);
    warns.push('悪くなりました：' + up.map(x => `${lab(x.key)} ${x.from}→${x.to}${(x.key === 'over' || x.key === 'offShort') ? '日' : x.key === 'bsOver' ? '回' : '件'}`).join('・'));
  }
  if (warns.length) {
    toast((doneMsg ? doneMsg + '。' : '') + warns.join(' ／ '), warns.some(w => w.startsWith('6連勤以上：')) ? 'error' : 'warning', 8000);
  } else if (doneMsg) {
    toast(doneMsg, 'info', 1500);
  }
  renderResultTable();   // レポートの描き直しは、この中の syncGenerateResult に任せる（C1）
  if (typeof saveToStorage === 'function') saveToStorage();
}

/* ===========================================
   違反 → シフト表のコマへジャンプ
   レポートの違反項目クリックで、⑥シフト表の該当セル（または該当日の見出し／
   該当スタッフの名前セル）までスクロールして点滅表示する。
   =========================================== */
function jumpToViolation(sid, day) {
  const tab = document.querySelector('.tab[data-tab="result"]');
  if (tab && !tab.classList.contains('active')) tab.click();
  setTimeout(() => {
    const table = document.getElementById('resultTable');
    if (!table) return;
    let el = null;
    if (sid && day >= 1)      el = table.querySelector(`td[data-sid="${CSS.escape(sid)}"][data-day="${day}"]`);
    else if (day >= 1)        el = table.querySelector(`th[data-dayhead="${day}"]`);
    else if (sid)             el = table.querySelector(`td[data-staffhead="${CSS.escape(sid)}"]`);
    if (!el) return;
    if (el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
    el.classList.remove('vio-flash');
    void el.offsetWidth;       // アニメーションを再実行させる
    el.classList.add('vio-flash');
    setTimeout(() => el.classList.remove('vio-flash'), 2400);
  }, 60);
}

document.addEventListener('click', (e) => {
  const item = e.target.closest && e.target.closest('.violation-item.is-jumpable');
  if (!item) return;
  const sid = item.dataset.jumpSid || '';
  const day = parseInt(item.dataset.jumpDay) || 0;
  if (!sid && !day) return;
  jumpToViolation(sid, day);
});

/* ===========================================
   列幅のドラッグ調整（②シフト種別 / ③スタッフ管理 / ⑥シフト表）
   見出しの右端をドラッグすると列幅を変更でき、localStorage に保存される。
   =========================================== */
const COLW_KEY = 'shiftapp-colwidths';
function _loadColW() {
  try { return JSON.parse(localStorage.getItem(COLW_KEY) || '{}'); } catch (_) { return {}; }
}
function _saveColW(map) {
  try { localStorage.setItem(COLW_KEY, JSON.stringify(map)); } catch (_) {}
}
// 保存済みの幅を適用（テーブル種別＋列番号をキーにする）
function applyColumnWidths(table) {
  if (!table) return;
  const key = table.dataset.colwKey;
  if (!key) return;
  const saved = _loadColW()[key] || {};
  const ths = table.querySelectorAll('thead tr:first-child > th');
  ths.forEach((th, i) => {
    const w = saved[i];
    if (w) { th.style.width = w + 'px'; th.style.minWidth = w + 'px'; th.style.maxWidth = w + 'px'; }
  });
}
// 見出しにドラッグ用のつまみを付ける
function enableColumnResize(table, key) {
  if (!table) return;
  table.dataset.colwKey = key;
  table.classList.add('resizable-cols');
  // 見出しが再描画されるテーブルもあるため、つまみが無い見出しだけ毎回付け直す
  const ths = table.querySelectorAll('thead tr:first-child > th');
  ths.forEach((th, idx) => {
    if (th.querySelector('.col-resizer')) return;
    const grip = document.createElement('span');
    grip.className = 'col-resizer calc-view-only';   // 列幅は見るだけの操作（計算中も変えられる。C3）
    grip.title = 'ドラッグで列幅を変更（ダブルクリックで既定に戻す）';
    th.appendChild(grip);

    let startX = 0, startW = 0;
    const onMove = (ev) => {
      const w = Math.max(28, startW + (ev.clientX - startX));
      th.style.width = w + 'px'; th.style.minWidth = w + 'px'; th.style.maxWidth = w + 'px';
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.classList.remove('col-resizing');
      const all = _loadColW();
      all[key] = all[key] || {};
      all[key][idx] = parseInt(th.style.width) || th.offsetWidth;
      _saveColW(all);
    };
    grip.addEventListener('mousedown', (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      startX = ev.clientX; startW = th.offsetWidth;
      document.body.classList.add('col-resizing');
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
    // ダブルクリックで既定幅に戻す
    grip.addEventListener('dblclick', (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      th.style.width = ''; th.style.minWidth = ''; th.style.maxWidth = '';
      const all = _loadColW();
      if (all[key]) { delete all[key][idx]; _saveColW(all); }
    });
  });
  applyColumnWidths(table);
}

// 各表に列幅調整を有効化（描画のたびに呼ばれても安全）
function setupAllColumnResizers() {
  // v252: ②の列の並びを変えたので、前に保存した列幅（列の番号で覚えている）が別の列に当たらないよう名前を変える
  enableColumnResize(document.querySelector('.role-table'),  'role2');
  enableColumnResize(document.querySelector('.staff-table'), 'staff2');   // v269: 列を足したので名前を変えた（前の幅が別の列に当たらないように）
  enableColumnResize(document.getElementById('resultTable'), 'result');
}

// ===== 生成から変えたマス =====
// 生成した直後の表を控え（genBase）、そのあとに変えたマスを記録する（editLog）。
// 物差しは「生成直後の表」との正味の違い（元に戻したマスは数えない）。記録には、
// 何で変えたか（手・自動修正・余の解消・修正案）を残し、手直しと分けて数える。
// 控えと記録は保存データと書き出しに入る（生成直後と手直し後を1つのファイルで比べられる）。
const _IKI_TYPES = new Set(['category-switch', 'bad-rest', 'band-switch']);   // 早番と遅番の行き来
function _editVsum(vs) {
  const o = { must: 0, soft: 0, iki: 0, byType: {} };
  (vs || []).forEach(v => {
    const m = getRuleLevel(v.type) === 'must' || MUST_TYPES_OPT.has(v.type);
    if (m) o.must++; else { o.soft++; if (_IKI_TYPES.has(v.type)) o.iki++; }
    o.byType[v.type] = (o.byType[v.type] || 0) + 1;
  });
  let sur = 0; for (const id in (AppState.shifts || {})) for (const d in AppState.shifts[id]) if (AppState.shifts[id][d] === '余') sur++;
  o.sur = sur;
  return o;
}
// ===== 答えの案を並べて、反映するかを選ぶ（自動修正・余の解消のつじつま合わせ） =====
// 変わるマス・⛔・🚨（種類ごと）・早番と遅番の行き来・ほかの🟡を、反映する前に見せる。
const _IKI3 = new Set(['category-switch', 'bad-rest', 'band-switch']);
/** 2つの表の違うマス。休み↔余・公休の書き替え（どちらも休み）は数えない */
function candCellChanges(a, b) {
  const out = [];
  const offish = (v) => !v || v === '休' || v === '公' || v === '余';
  (AppState.staff || []).forEach(s => {
    const x = (a || {})[s.id] || {}, y = (b || {})[s.id] || {};
    new Set([...Object.keys(x), ...Object.keys(y)]).forEach(d => {
      const f = x[d] || '', t = y[d] || '';
      if (f === t || (offish(f) && offish(t))) return;
      out.push({ id: s.id, name: s.name, day: +d, from: f, to: t });
    });
  });
  return out.sort((p, q) => p.day - q.day || String(p.name).localeCompare(String(q.name)));
}
/** 反映する前と後を比べる数 */
function candStats(beforeShifts, afterShifts, beforeV, afterV) {
  const bV = beforeV || checkViolations(beforeShifts), aV = afterV || checkViolations(afterShifts);
  const cnt = (vs) => { let iki = 0, oth = 0; vs.forEach(v => { const m = getRuleLevel(v.type) === 'must' || MUST_TYPES_OPT.has(v.type);
    if (m) return; if (_IKI3.has(v.type)) iki++; else oth++; }); return { iki, oth }; };
  const b = scoreViolations(bV), a = scoreViolations(aV), cb = cnt(bV), ca = cnt(aV);
  return { b, a, ikiB: cb.iki, ikiA: ca.iki, othB: cb.oth, othA: ca.oth,
           compUp: compWorsened(bV, aV).length > 0, cells: candCellChanges(beforeShifts, afterShifts), aV };
}
/** 🚨の種類ごとの増減（増えた種類は赤く） */
function candMustText(st) {
  const lab = (k) => (typeof VIOLATION_LABEL !== 'undefined' && VIOLATION_LABEL[k]) || k;
  const keys = new Set([...Object.keys(st.b.byMust || {}), ...Object.keys(st.a.byMust || {})]);
  const parts = [];
  keys.forEach(k => { const f = (st.b.byMust || {})[k] || 0, t = (st.a.byMust || {})[k] || 0;
    if (f !== t) parts.push(`<span style="${t > f ? 'color:var(--danger);font-weight:700' : ''}">${escapeHtml(lab(k))} ${f}→${t}</span>`); });
  return parts.join('、');
}
function candCellsText(cells, max) {
  const n = max || 12;
  const t = cells.slice(0, n).map(c => `${escapeHtml(c.name)} ${c.day}日 ${escapeHtml(c.from ? shiftSym(c.from) : '空')}→${escapeHtml(c.to ? shiftSym(c.to) : '空')}`).join('、');
  return t + (cells.length > n ? ` ほか${cells.length - n}件` : '');
}
/** 案の1行（表の行）。btnHtml: 反映などのボタン */
function candRowHtml(label, st, sec, btnHtml) {
  const arrow = (a, b, bad, unit) => `${a}→${b}${unit || ''}` + (b > a && bad ? ' ' + uiIcon('soft') : '');
  return `<tr>
    <td style="padding:6px 8px;border-top:1px solid var(--border)"><b>${escapeHtml(label)}</b>${sec != null ? `<div class="hint">${sec}秒</div>` : ''}</td>
    <td style="padding:6px 8px;border-top:1px solid var(--border);white-space:nowrap">${st.a.comp > st.b.comp || st.compUp ? '<b style="color:var(--danger)">' : ''}${uiIcon('crit')} ${st.b.comp}→${st.a.comp}${st.compUp ? '（伸びる・つながるため選べません）' : ''}${st.a.comp > st.b.comp || st.compUp ? '</b>' : ''}</td>
    <td style="padding:6px 8px;border-top:1px solid var(--border)"><b>${uiIcon('must')} ${st.b.must - st.b.comp}→${st.a.must - st.a.comp}件</b><div class="hint">${candMustText(st)}</div></td>
    <td style="padding:6px 8px;border-top:1px solid var(--border);white-space:nowrap">${arrow(st.b.over, st.a.over, true, '日')}</td>
    <td style="padding:6px 8px;border-top:1px solid var(--border);white-space:nowrap">${arrow(st.b.offShort || 0, st.a.offShort || 0, true, '日')}</td>${CAND_BS() ? `
    <td style="padding:6px 8px;border-top:1px solid var(--border);white-space:nowrap">${arrow(st.b.bsOver || 0, st.a.bsOver || 0, true, '回')}</td>` : ''}
    <td style="padding:6px 8px;border-top:1px solid var(--border);text-align:center"><b>${st.cells.length}</b>マス</td>
    <td style="padding:6px 8px;border-top:1px solid var(--border);white-space:nowrap">行き来 ${arrow(st.ikiB, st.ikiA, true)}</td>
    <td style="padding:6px 8px;border-top:1px solid var(--border);white-space:nowrap">ほかの${uiIcon('soft')} ${arrow(st.othB, st.othA, false)}</td>
    <td style="padding:6px 8px;border-top:1px solid var(--border)">${btnHtml || ''}</td>
  </tr>
  <tr><td colspan="${CAND_COLS()}" class="hint" style="padding:0 8px 6px">${st.cells.length ? '変わるマス: ' + candCellsText(st.cells) : '変わるマスはありません'}</td></tr>`;
}
// 連勤の超過日数・公休の足りない日数（切り替えの超過回数は「絶対」のときだけ）も欄に出す。件数だけでは、
// 日数だけが違う案が同じ数字に見えていた。
const CAND_BS = () => getRuleLevel('band-switch') === 'must';
const CAND_COLS = () => CAND_BS() ? 10 : 9;
const _cth = (t, left) => `<th style="${left ? 'text-align:left;' : ''}padding:4px 8px">${t}</th>`;
const candHead = () => '<tr>' + _cth('案', 1) + _cth(uiIcon('crit') + '6連勤以上', 1) + _cth(uiIcon('must') + '絶対', 1)
  + _cth('連勤の超過', 1) + _cth('公休の不足', 1) + (CAND_BS() ? _cth('切り替えの超過', 1) : '')
  + _cth('変わるマス') + _cth('早番と遅番の行き来', 1) + _cth('ほかの' + uiIcon('soft') + 'できれば', 1) + '<th></th></tr>';

/**
 * v269: 表を作ったあとに、総務の順番に入れ替える（①の「表を作ったあとに、総務の順番に入れ替える」が入のとき）。
 * 1分生成・じっくり生成・途中から作り直す（runGenerate）から、genBaseTake の前に呼ぶ。入れ替えた数を返す
 */
function applySomuReorderAfterGenerate() {
  if (AppState.settings.somuAutoSwap === false || typeof somuReorder !== 'function') return 0;
  if (!Object.keys(AppState.shifts || {}).length) return 0;
  const r = somuReorder(AppState.shifts);
  if (!r.swaps.length) return 0;
  AppState.shifts = r.shifts;
  AppState.violations = r.violations;
  return r.swaps.length;
}
/**
 * 生成した直後の表を控える（生成・途中から作り直しのあと）。
 * setSnap（v277）: 表を作り始めたときの①の設定（genSettingsSnap）。無ければ、いまの設定を控える
 */
function genBaseTake(setSnap) {
  AppState.genBase = {
    at: new Date().toISOString(),
    version: ((document.getElementById('appVersion') || {}).textContent || '').trim(),
    month: AppState.settings.targetMonth,
    shifts: JSON.parse(JSON.stringify(AppState.shifts || {})),
    fixed: JSON.parse(JSON.stringify(AppState.fixedShifts || {})),
    vsum: _editVsum(AppState.violations || checkViolations(AppState.shifts)),
    inputFp: genInputFp(),   // 表が古くなったか（余の使い道で使う）
    setSnap: setSnap || genSettingsSnap(),   // v277: 表を作ったときの①の設定（あとで違えば知らせる）
  };
  AppState.editLog = [];
  renderEditSummary();
  renderSetDiffNotes();
}

// ===== v277: 表を作ったときと①の設定が違うことを出す =====
// 「古い表」の判定（genInputFp）とは別。genInputFp は変えない（余の使い道などの動きを変えないため）。
// 控え（genBase.setSnap）が無い前の版のデータでは、何も出さない。
// 項目: [設定の名前, 画面の名前, 種類（'n'=数・'b'=入／切）, 'calc'=エラーの数え方には効かないもの]
const GEN_SET_FIELDS = [
  ['maxConsecutive',    () => '連勤上限',                                       'n', '日'],
  ['forbidLateEarly',   () => '遅→早の禁止',                                    'b'],
  ['penaltySingleOff',  () => '単発休みのペナルティ',                            'b'],
  ['pairRestTarget',    () => '連休の目安回数',                                  'n', '回'],
  ['maxBandSwitch',     () => '早遅の切り替え回数（上限）',                       'n', '回'],
  ['maxConsecutiveOff', () => `「${getViolationLabel('long-rest')}」の上限`,      'n', '日'],
  ['balanceTolerance',  () => `「${getViolationLabel('balance-diff')}」の許容`,   'n', '日'],
  ['somuAutoSwap',      () => '表を作ったあとに、総務の順番に入れ替える',        'b', null, 'calc'],
  ['tieredOptimize',    () => '段階的に仕上げる',                                'b', null, 'calc'],
  ['parallelSolve',     () => '複数パターンを同時に試す',                        'b', null, 'calc'],
];
const GEN_SET_SPECIAL = [['replacement', '入れ替え日', 'replacementDays'], ['renewal', '新装日', 'renewalDays'], ['delivery', '搬入日', 'deliveryDays']];
/** 設定の値を、アプリが読むときと同じ意味にそろえる（"4" と 4 を同じに。未設定の入／切は既定に） */
function _genSetVal(key) {
  const s = AppState.settings || {};
  const v = s[key];
  switch (key) {
    case 'forbidLateEarly': case 'penaltySingleOff': return !!v;
    case 'somuAutoSwap': case 'tieredOptimize': case 'parallelSolve': return v !== false;
    case 'pairRestTarget': return parseInt(v) || 0;
    case 'maxBandSwitch': { const n = parseInt(v != null ? v : 2, 10); return Number.isFinite(n) ? n : 2; }
    case 'maxConsecutiveOff': { const n = parseInt(v); return n > 0 ? n : 3; }
    default: { const n = Number(v); return (v === '' || v == null || !Number.isFinite(n)) ? (v == null ? null : String(v)) : n; }
  }
}
/** いまの①の設定の控え（ルールの強弱・数・入／切・特別日・必要人数のルール） */
function genSettingsSnap() {
  const levels = {};
  RULE_LEVEL_META.forEach(r => { if (!r.locked) levels[r.t] = ruleLevelNow(r.t); });
  const nums = {};
  GEN_SET_FIELDS.forEach(f => { nums[f[0]] = _genSetVal(f[0]); });
  const special = {};
  GEN_SET_SPECIAL.forEach(([k]) => {
    special[k] = Object.keys(AppState.specialDays || {}).filter(d => AppState.specialDays[d] === k)
      .map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  });
  // 必要人数のルールは、番号（id）を除いた中身で比べる（同じルールを消して入れ直しても同じ）
  const rules = ((AppState.settings || {}).reqRules || []).map(r => { const o = Object.assign({}, r); delete o.id; return o; });
  return { v: 1, levels, nums, special, reqRules: JSON.stringify(rules) };
}
/** 表を作ったときの控えと、いまの設定の違い。[{ name, from, to, calc }]（控えが無い・別の月・表が無いときは []） */
function genSettingsDiff() {
  const gb = AppState.genBase;
  if (!gb || !gb.setSnap || typeof genTableState !== 'function' || genTableState() === 'none') return [];
  // 取り込んだファイルの控えの形がおかしくても止まらないように、入れ物の形を確かめてから読む
  const obj = o => !!o && typeof o === 'object' && !Array.isArray(o);
  if (!obj(gb.setSnap)) return [];
  const a = gb.setSnap, b = genSettingsSnap(), out = [];
  RULE_LEVEL_META.forEach(r => {
    if (r.locked || !obj(a.levels) || !(r.t in a.levels)) return;
    const x = a.levels[r.t], y = b.levels[r.t];
    if (x !== y) out.push({ name: getViolationLabel(r.t), from: RULE_LEVEL_WORD[x] || x, to: RULE_LEVEL_WORD[y] || y, calc: false,
                            go: { more: true, levels: true, sel: `#ruleLevelsInputs select[data-rule="${CSS.escape(r.t)}"]` } });
  });
  GEN_SET_FIELDS.forEach(([key, nm, kind, unit, calc]) => {
    if (!obj(a.nums) || !(key in a.nums)) return;
    const x = a.nums[key], y = b.nums[key];
    if (x === y) return;
    const w = v => kind === 'b' ? (v ? '入' : '切') : (v == null ? 'なし' : `${v}${unit || ''}`);
    // 連休の上限・早遅バランスの許容は「ルールごとの強弱」の中、計算のしかたは「詳しい設定」の中、ほかは①の上の欄
    const inLevels = key === 'maxConsecutiveOff' || key === 'balanceTolerance';
    out.push({ name: nm(), from: w(x), to: w(y), calc: calc === 'calc',
               go: inLevels ? { more: true, levels: true, sel: `#ruleLevelsInputs input[data-rulenum="${key}"]` }
                            : { more: key === 'tieredOptimize' || key === 'parallelSolve', sel: '#' + key } });
  });
  GEN_SET_SPECIAL.forEach(([k, nm, id]) => {
    if (!obj(a.special) || !Array.isArray(a.special[k])) return;
    const x = a.special[k].join('・'), y = (b.special[k] || []).join('・');
    if (x !== y) out.push({ name: nm, from: x ? x + '日' : 'なし', to: y ? y + '日' : 'なし', calc: false, go: { sel: '#' + id } });
  });
  if (typeof a.reqRules === 'string' && a.reqRules !== b.reqRules)
    out.push({ name: '必要人数のルール', from: '', to: '', calc: false, changed: true, go: { more: true, sel: '#reqRuleList' } });
  return out;
}
/** 違いの文（無ければ ''）。⑥の帯の下と⑤に同じ文を出す */
function genSettingsDiffText(diff) {
  if (!diff || !diff.length) return '';
  const shown = diff.slice(0, 4).map(d => d.changed ? `${d.name}：変わっています` : `${d.name}：${d.from} → ${d.to}`);
  const more = diff.length > 4 ? `、ほか${diff.length - 4}件` : '';
  const counts = diff.some(d => !d.calc);
  return `表を作ったときと設定が違います（${shown.join('、')}${more}）。`
    + (counts ? 'いまの表のエラーは、新しい設定で数えています。' : 'エラーの数え方は変わりません。')
    + '新しい設定で作るには、作り直してください。';
}
/** ⑥の帯の下（#setDiffNote6）と⑤（#setDiffNote5）に出す・消す */
function renderSetDiffNotes() {
  if (typeof document === 'undefined') return;
  const text = genSettingsDiffText(genSettingsDiff());
  ['setDiffNote6', 'setDiffNote5'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    if (!text) { if (!el.hidden) { el.hidden = true; el.innerHTML = ''; el.dataset.text = ''; } return; }
    if (el.dataset.text === text && !el.hidden) return;   // 同じ文なら描き直さない（入力の場所を動かさない）
    el.dataset.text = text;
    el.innerHTML = `<p>${uiIcon('soft')}<span>${escapeHtml(text)}</span></p>`
      + `<div class="sdn-btns"><button type="button" class="btn calc-view-only" data-sdn-go="1">①で設定を見る</button></div>`;
    el.hidden = false;
  });
}
/** 「①で設定を見る」: ①を開き、要るなら「詳しい設定」と「ルールごとの強弱」も開いて、違う所（最初の1つ）へ送る。何も変えない */
function openSettingsForDiff() {
  const first = genSettingsDiff()[0];
  const tab = document.querySelector('.tab[data-tab="settings"]');
  if (tab) tab.click();
  if (!first || !first.go) return;
  const more = document.getElementById('settingsMore');
  if (first.go.more && more && !more.open) more.open = true;
  const panel = document.getElementById('ruleLevelsPanel');
  if (first.go.levels && panel && (panel.style.display === 'none' || panel.style.display === '')) toggleRuleLevelsPanel();
  setTimeout(() => {
    const target = document.querySelector(first.go.sel);
    const row = target && (target.closest('.form-row, .set-row') || target);
    if (!row) return;
    row.scrollIntoView({ block: 'center' });
    row.classList.add('cm-flash'); setTimeout(() => row.classList.remove('cm-flash'), 2400);
  }, 60);
}
if (typeof document !== 'undefined') {
  document.addEventListener('click', e => {
    const b = e.target && e.target.closest && e.target.closest('[data-sdn-go]');
    if (b) openSettingsForDiff();
  });
}
/** 操作の前後の表を比べて、変わったマスを記録する（src: 手・自動修正・余の解消・修正案） */
function noteEdits(src, beforeShifts) {
  if (!AppState.genBase || !beforeShifts) return;
  const at = new Date().toISOString(), log = AppState.editLog || (AppState.editLog = []);
  const ids = new Set([...Object.keys(beforeShifts), ...Object.keys(AppState.shifts || {})]);
  ids.forEach(id => {
    const a = beforeShifts[id] || {}, b = (AppState.shifts || {})[id] || {};
    new Set([...Object.keys(a), ...Object.keys(b)]).forEach(d => {
      if ((a[d] || '') !== (b[d] || '')) log.push({ sid: id, day: +d, from: a[d] || '', to: b[d] || '', src, at });
    });
  });
  if (log.length > 3000) log.splice(0, log.length - 3000);
  renderEditSummary();
}
/** 変えた所の一覧（_applyChangeList の形）から、表のマスだけを記録する */
function noteEditList(src, list) {
  if (!AppState.genBase) return;
  const at = new Date().toISOString(), log = AppState.editLog || (AppState.editLog = []);
  (list || []).filter(c => c[0] === 'shifts').forEach(c => log.push({ sid: c[1], day: +c[2], from: c[3] || '', to: c[4] || '', src, at }));
  renderEditSummary();
}
/** 生成直後の表と今の表の正味の違い。何で変えたかは、そのマスを最後に変えた記録から取る */
function editDiff() {
  const base = (AppState.genBase || {}).shifts; if (!base) return [];
  const last = {};
  (AppState.editLog || []).forEach(e => { last[e.sid + '|' + e.day] = e.src; });
  const out = [];
  (AppState.staff || []).forEach(s => {
    const a = base[s.id] || {}, b = (AppState.shifts || {})[s.id] || {};
    new Set([...Object.keys(a), ...Object.keys(b)]).forEach(d => {
      if ((a[d] || '') !== (b[d] || '')) out.push({ sid: s.id, name: s.name, day: +d, from: a[d] || '', to: b[d] || '', src: last[s.id + '|' + d] || '手' });
    });
  });
  return out.sort((x, y) => x.day - y.day || String(x.sid).localeCompare(String(y.sid)));
}
let _editMarks = false;
function renderEditSummary() {
  const box = document.getElementById('editSummary');
  if (!box) return;
  const g = AppState.genBase;
  if (!g || g.month !== AppState.settings.targetMonth) { box.innerHTML = ''; return; }
  const diff = editDiff();
  const by = {}; diff.forEach(x => { by[x.src] = (by[x.src] || 0) + 1; });
  const now = _editVsum(AppState.violations || []), was = g.vsum || {};
  const arrow = (a, b) => `${a ?? '-'}→${b}`;
  box.innerHTML = `<div class="hint" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
      <span>生成から変えたマス：<b>${diff.length}件</b>${diff.length ? '（' + Object.keys(by).map(k => `${escapeHtml(k)} ${by[k]}`).join('・') + '）' : ''}</span>
      <span>${uiIcon('must')}絶対 ${arrow(was.must, now.must)} ／ ${uiIcon('soft')}できれば ${arrow(was.soft, now.soft)}（うち早番と遅番の行き来 ${arrow(was.iki, now.iki)}）／ 余 ${arrow(was.sur, now.sur)}</span>
      ${diff.length ? '<button class="btn" id="editListBtn" style="padding:2px 10px">一覧</button>' : ''}
      ${diff.length ? `<label style="display:inline-flex;gap:4px;align-items:center"><input type="checkbox" id="editMarkCb" ${_editMarks ? 'checked' : ''}>表に印</label>` : ''}
    </div>`;
  const lb = document.getElementById('editListBtn');
  if (lb) lb.addEventListener('click', showEditList);
  const cb = document.getElementById('editMarkCb');
  if (cb) cb.addEventListener('change', () => { _editMarks = cb.checked; applyEditMarks(); });
  applyEditMarks();
}
function applyEditMarks() {
  document.querySelectorAll('.result-table td.edit-mark').forEach(td => { td.classList.remove('edit-mark'); td.style.boxShadow = ''; });
  if (!_editMarks) return;
  editDiff().forEach(x => {
    const td = document.querySelector(`.result-table td[data-sid="${x.sid}"][data-day="${x.day}"]`);
    if (td) { td.classList.add('edit-mark'); }
  });
}
function showEditList() {
  const diff = editDiff();
  const modal = document.createElement('div');
  modal.className = 'modal-overlay';
  modal.style.zIndex = 10050;
  modal.innerHTML = `<div class="modal-content" style="max-width:640px">
      <div class="modal-header"><h3 style="margin:0">生成から変えたマス（${diff.length}件）</h3><button class="modal-close" id="elClose">✕</button></div>
      <div class="modal-body" style="max-height:60vh;overflow:auto">
        <table class="calendar-table" style="width:100%"><thead><tr><th>日</th><th>人</th><th>生成したとき</th><th>今</th><th>何で変えたか</th></tr></thead>
        <tbody>${diff.map(x => `<tr><td>${x.day}日</td><td>${escapeHtml(x.name)}</td><td>${escapeHtml(x.from ? shiftSym(x.from) : '（空）')}</td><td>${escapeHtml(x.to ? shiftSym(x.to) : '（空）')}</td><td>${escapeHtml(x.src)}</td></tr>`).join('')}</tbody></table>
      </div></div>`;
  document.body.appendChild(modal);
  const close = () => modal.remove();
  modal.querySelector('#elClose').addEventListener('click', close);
  modal.addEventListener('click', e => { if (e.target === modal) close(); });
}

// 各テーブルの描画後に列幅調整を有効化する（描画関数をラップして自動適用）
['renderRoleTable', 'renderStaffTable', 'renderResultTable'].forEach((fn) => {
  const orig = window[fn];
  if (typeof orig !== 'function') return;
  window[fn] = function (...args) {
    const r = orig.apply(this, args);
    try { setupAllColumnResizers(); } catch (_) {}
    if (fn === 'renderResultTable') { try { renderEditSummary(); } catch (_) {} }
    return r;
  };
});

/* ===========================================
   前月末情報（連勤日数・シフト）の引き継ぎ
   月が替わったとき、前の月のシフト表の末尾から各スタッフの
   「月末時点で何連勤していたか」「最後は早番系か遅番系か」を求める。
   =========================================== */
function calcPrevMonthEndFromShifts(shifts, days) {
  const out = {};
  (AppState.staff || []).forEach(s => {
    const row = (shifts || {})[s.id] || {};
    let cons = 0, lastBand = '';
    for (let d = days; d >= 1; d--) {
      const v = row[d] || '';
      // 半休も出勤として数える（検査の連勤と同じ）。数えないと「早早早早半」が0連勤になっていた。
      const half = typeof isHalfWork === 'function' && isHalfWork(v);
      if (!isWork(v) && !half) break;        // 休みが出たら連勤は途切れる
      // 月末に一番近い勤務の時間帯。半休は「―」（どちらでもない）にする。検査では、半休の翌日は
      // 遅→早にも時間帯切替にもならないので、「早」として引き継ぐと翌月1日の遅番が切替に数えられていた。
      if (!lastBand) lastBand = half ? '半' : (isLate(v) ? '遅' : '早');
      cons++;
    }
    out[s.id] = { cons, lastShift: cons > 0 && lastBand !== '半' ? lastBand : '' };
  });
  return out;
}

function applyPrevMonthEnd(info) {
  (AppState.staff || []).forEach(s => {
    const v = info[s.id];
    if (!v) return;
    s.prevConsecutive = v.cons;
    s.prevLastShift   = v.lastShift;
  });
  autoSave();
}

/* ===========================================
   エラー解消プランの画面（提案の表示とワンクリック適用）
   =========================================== */
let _relaxUndo = null;   // 直前の適用を取り消すためのスナップショット

// 設定まわりだけを丸ごと控えておく（適用を1手だけ元に戻せるように）
function snapshotForRelax() {
  return JSON.stringify({
    settings:              AppState.settings,
    roleRequirements:      AppState.roleRequirements,
    roleRequirementsCast:  AppState.roleRequirementsCast,
    dailyRequirements:     AppState.dailyRequirements,
    dailyRequirementsCast: AppState.dailyRequirementsCast,
    skills:                AppState.skills,
    staff:                 AppState.staff,
  });
}
function restoreFromRelax(snap) {
  const d = JSON.parse(snap);
  AppState.settings              = d.settings;
  AppState.roleRequirements      = d.roleRequirements;
  AppState.roleRequirementsCast  = d.roleRequirementsCast;
  AppState.dailyRequirements     = d.dailyRequirements;
  AppState.dailyRequirementsCast = d.dailyRequirementsCast;
  AppState.skills                = d.skills;
  AppState.staff                 = d.staff;
}

// 部門キーから、書き換える対象の設定を選ぶ
function _reqStoreFor(dept) {
  return (dept === 'cast')
    ? { req: AppState.roleRequirementsCast || (AppState.roleRequirementsCast = {}),
        daily: AppState.dailyRequirementsCast || (AppState.dailyRequirementsCast = {}) }
    : { req: AppState.roleRequirements,
        daily: AppState.dailyRequirements || (AppState.dailyRequirements = {}) };
}
function _staffOf(dept) {
  if (dept === 'cast')     return AppState.staff.filter(s => getStaffDepartment(s) === 'cast');
  if (dept === 'employee') return AppState.staff.filter(s => getStaffDepartment(s) !== 'cast');
  return AppState.staff;   // 合算モード
}

/**
 * プランを実際の設定に反映する。戻り値は画面に出す変更内容の説明。
 */
function applyRelaxPlan(plan) {
  const p = plan.params || {};
  const days = getDaysInMonth(AppState.settings.targetMonth);
  const changes = [];

  if (plan.id === 'daily-req-reset') {
    const st = _reqStoreFor(p.dept);
    // 合算モードでは社員・キャスト両方の上乗せを戻す
    const stores = (p.dept === 'all')
      ? [{ req: AppState.roleRequirements, daily: AppState.dailyRequirements || {} },
         { req: AppState.roleRequirementsCast || {}, daily: AppState.dailyRequirementsCast || {} }]
      : [st];
    stores.forEach(({ req, daily }) => {
      Object.keys(daily).forEach(k => {
        const base = req[k] || 0;
        Object.keys(daily[k]).forEach(d => {
          if (daily[k][d] > base) { changes.push(`${shiftSym(k)} ${d}日: ${daily[k][d]}人 → ${base}人`); delete daily[k][d]; }
        });
      });
    });
  } else if (plan.id === 'paid-reduce') {
    // 有給日数の多い人から1日ずつ削る（偏らないように順番に回す）
    let rest = p.reduce || 0;
    const list = _staffOf(p.dept).filter(s => (parseInt(s.paidLeave) || 0) > 0);
    while (rest > 0 && list.some(s => (parseInt(s.paidLeave) || 0) > 0)) {
      list.sort((a, b) => (parseInt(b.paidLeave) || 0) - (parseInt(a.paidLeave) || 0));
      const s = list[0];
      const before = parseInt(s.paidLeave) || 0;
      if (before <= 0) break;
      s.paidLeave = before - 1; rest--;
      changes.push(`${s.name}: 有給 ${before}日 → ${s.paidLeave}日`);
    }
  } else if (plan.id === 'maxoff-reduce') {
    _staffOf(p.dept).forEach(s => {
      const before = s.maxOff || 0;
      s.maxOff = Math.max(0, before - (p.days || 1));
      if (s.maxOff !== before) changes.push(`${s.name}: 公休 ${before}日 → ${s.maxOff}日`);
    });
  } else if (plan.id === 'req-reduce') {
    const st = _reqStoreFor(p.dept);
    const before = st.req[p.key] || 0;
    st.req[p.key] = Math.max(0, before - 1);
    changes.push(`${shiftSym(p.key)}: ${before}人 → ${st.req[p.key]}人`);
  } else if (plan.id === 'rule-soften') {
    if (!AppState.settings.ruleLevels) AppState.settings.ruleLevels = {};
    const before = getRuleLevel(p.type);
    AppState.settings.ruleLevels[p.type] = p.to;
    const LV = { must: '絶対', should: 'できれば', off: 'OFF' };
    const nm = (typeof getViolationLabel === 'function') ? getViolationLabel(p.type) : p.type;
    changes.push(`ルール「${nm}」: ${LV[before] || before} → ${LV[p.to] || p.to}`);
  } else if (plan.id === 'balance-tol') {
    const before = parseInt(AppState.settings.balanceTolerance) || 0;
    AppState.settings.balanceTolerance = p.to;
    changes.push(`早遅バランスの許容幅: ${before}日 → ${p.to}日`);
  } else if (plan.id === 'maxoffrun') {
    const before = getMaxOffRun();
    AppState.settings.maxConsecutiveOff = p.to;
    changes.push(`連休の上限: ${before}日 → ${p.to}日`);
  } else if (plan.id === 'maxcons') {
    // 6連勤以上はコンプライアンス違反。上限を6日以上にする設定はしない（念のための守り）
    if (!(p.to < COMPLIANCE_CONS_DAYS)) {
      toast(`連勤の上限を${p.to}日にはできません（${COMPLIANCE_CONS_DAYS}連勤以上はコンプラ違反）`, 'error', 7000);
      return changes;   // 何も変えない（呼び出し側は空の一覧を「変更なし」として扱う）
    }
    const before = parseInt(AppState.settings.maxConsecutive) || 0;
    AppState.settings.maxConsecutive = p.to;
    changes.push(`連勤の上限: ${before}日 → ${p.to}日`);
  } else if (plan.id === 'skill-min') {
    const sk = (AppState.skills || [])[p.index];
    if (sk) {
      const base = (sk.req != null ? sk.req : sk.lateReq) || 0;
      const before = (sk.min != null && sk.min >= 0) ? sk.min : base;
      sk.min = p.to;
      changes.push(`スキル「${sk.name}」の最低人数: ${before}人 → ${p.to}人`);
    }
  }
  void days;
  return changes;
}

// 痛みの表示
const _RELAX_PAIN = {
  small: { label: '影響 小', color: 'var(--ok)', bg: 'var(--ok-bg)' },
  mid:   { label: '影響 中', color: 'var(--lv-soft)', bg: 'var(--lv-soft-bg)' },
  large: { label: '影響 大', color: 'var(--lv-must)', bg: 'var(--lv-must-bg)' },
};

function showRelaxModal() {
  if (calcBusy()) { calcBusyToast(); return; }
  if (!AppState.staff.length || !AppState.settings.targetMonth) {
    toast('スタッフと対象年月を設定してください', 'error');
    return;
  }
  const plans = buildRelaxPlans(AppState.violations);
  // 人日の収支を最初に見せる（何人日足りないのかが分かれば、あとは引き算）
  const _days = getDaysInMonth(AppState.settings.targetMonth);
  const capLines = getDepartmentGroups(AppState.staff).map(g => {
    const c = calcCapacity(g, _days);
    const label = (getDepartmentGroups(AppState.staff).length > 1) ? `【${g.label}】` : '';
    // 必要人数を超えて希望・固定で決まっている出勤も、必要人日に入れている（v263）
    const fx = (typeof forcedExcessText === 'function') ? forcedExcessText(c) : '';
    const fxNote = fx ? `<br><span class="hint">${label}必要人日には、必要人数を超えて希望・固定で決まっている出勤 ${escapeHtml(c.forcedExcess)}人日（${escapeHtml(fx)}）を含みます</span>` : '';
    // 数は保存データの値から作るので、出口でもエスケープする（C10）
    return (c.surplus < 0
      ? `${label}必要 ${escapeHtml(c.required)}人日 ／ 出せる ${escapeHtml(c.avail)}人日 → <b style="color:var(--danger)">${escapeHtml(-c.surplus)}人日 足りません</b>`
      : `${label}必要 ${escapeHtml(c.required)}人日 ／ 出せる ${escapeHtml(c.avail)}人日 → <b style="color:var(--success)">余裕 ${escapeHtml(c.surplus)}人日</b>`) + fxNote;
  }).join('<br>');
  const vioN = (AppState.violations || []).length;

  const modal = document.createElement('div');
  modal.style.cssText = 'position:fixed;inset:0;background:var(--scrim);display:flex;align-items:center;justify-content:center;z-index:9999;padding:16px';
  modal.classList.add('calc-lock-area');   // A2

  let lastGroup = null;
  const body = plans.length ? plans.map((pl, i) => {
    const pain = _RELAX_PAIN[pl.pain] || _RELAX_PAIN.mid;
    let head = '';
    if (pl.group !== lastGroup) {
      lastGroup = pl.group;
      head = (pl.group === 'capacity')
        ? `<h4 style="margin:18px 0 2px">① 人手を増やす<span class="hint" style="font-weight:400"> — 人員不足・公休不足の根本原因はここです</span></h4>`
        : `<h4 style="margin:18px 0 2px">② ルールを緩める<span class="hint" style="font-weight:400"> — 人手は増減しません。並び方のエラーに効きます</span></h4>`;
    }
    // 実際に測って「減らない」と分かった案は、はっきりそう見せる。
    // 押しても何も起きない案が、効く案と同じ見た目で並んでいると混乱するため。
    // 件数は同じでも超過日数が減る（軽くなる）案は「効果なし」にしない
    const dud = !!(pl.measured && pl.measured.gain <= 0 && !pl.measured.lighter);
    const good = !!(pl.measured && pl.measured.gain > 0);
    const lighter = !!(pl.measured && pl.measured.gain <= 0 && pl.measured.lighter);
    return head + `<div class="relax-item" style="border:1px solid ${dud ? 'var(--border)' : good ? 'color-mix(in srgb, var(--success) 45%, transparent)' : 'var(--border)'};border-radius:10px;padding:14px 16px;margin:10px 0;background:var(--surface-2);${dud ? 'opacity:.62' : ''}">
      <div style="display:flex;gap:10px;align-items:baseline;flex-wrap:wrap;margin-bottom:6px">
        <span style="font-weight:700;color:var(--link)">案${i + 1}</span>
        <span style="font-weight:700;flex:1;min-width:200px">${escapeHtml(levelWords(pl.title))}</span>
        ${dud ? `<span style="font-size:12px;font-weight:700;padding:2px 9px;border-radius:20px;color:var(--text-soft);background:var(--surface)">効果なし</span>` : ''}
        ${good ? `<span style="font-size:12px;font-weight:700;padding:2px 9px;border-radius:20px;color:var(--ok);background:var(--ok-bg)">−${pl.measured.gain}件</span>` : ''}
        ${lighter ? `<span style="font-size:12px;font-weight:700;padding:2px 9px;border-radius:20px;color:var(--ok);background:var(--ok-bg)">軽くなる</span>` : ''}
        <span style="font-size:12px;font-weight:700;padding:2px 9px;border-radius:20px;color:${pain.color};background:${pain.bg}">${pain.label}</span>
        <span style="font-size:13px;font-weight:700;color:var(--text)">${escapeHtml(pl.effect)}</span>
      </div>
      <div style="font-size:13px;line-height:1.75;color:var(--text-soft);white-space:pre-wrap">${escapeHtml(pl.detail)}</div>
      <div style="font-size:13px;line-height:1.7;color:var(--text-soft);margin-top:4px">→ ${escapeHtml(pl.after || '')}</div>
      ${pl.manual
        ? `<div class="hint" style="margin-top:8px">${pl.id === 'balance-tol-max'
            ? '※ これはお知らせです。設定は変更しません'
            : '※ この案は自動では変更しません（希望休は必ず尊重するため）'}</div>`
        : `<button class="btn ${dud ? '' : 'btn-primary'}" data-relax="${i}" style="margin-top:10px">${dud ? 'それでもこの設定にする' : 'この設定にする'}</button>`}
    </div>`;
  }).join('') : `<div class="hint" style="padding:12px 0">いま提案できる緩和はありません。まず <b>シフト自動生成</b> を実行するか、<b>実現性チェック</b> で人手の過不足を確認してください。</div>`;

  modal.innerHTML = `<div style="background:var(--surface);color:var(--text);border-radius:12px;max-width:780px;width:100%;max-height:85vh;overflow:auto;padding:20px">
    <h3 style="margin:0 0 4px">エラー解消プラン</h3>
    <p class="hint" style="margin:0 0 8px">
      いまのエラーを消すために「どの設定をいくつ動かせばよいか」を並べています。
      <b>上にあるものほど現場への影響が小さい案</b>です。上から順に1つずつ試し、そのつど生成し直すのがおすすめです。
    </p>
    <div style="margin:10px 0;padding:12px 14px;border-radius:10px;background:var(--surface-2);
         border:1px solid var(--border);font-size:13px;line-height:1.8">
      ${capLines}${vioN ? `<br>直近の生成で残っているエラー: <b>${vioN}件</b>` : '<br><span class="hint">まだ生成していないため、エラー件数は反映されていません</span>'}
    </div>
    <div id="relaxDone" style="display:none;margin:10px 0;padding:12px 14px;border-radius:10px;
         background:color-mix(in srgb, var(--success) 14%, var(--surface));
         border:1px solid color-mix(in srgb, var(--success) 35%, transparent);font-size:13px;line-height:1.7"></div>
    ${body}
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px">
      <button id="relaxUndo" class="btn" style="display:none">${uiIcon('undo')}変更を元に戻す</button>
      <button id="relaxClose" class="btn btn-primary">閉じる</button>
    </div>
  </div>`;
  document.body.appendChild(modal);

  const RELAX_KINDS = ['dailyRequirements', 'dailyRequirementsCast', 'paid'];
  let relaxRec = _newSnapRec();   // C12: 控えに当てた変更の記録（「変更を元に戻す」で履歴の組を付け替える）
  const relaxRebase = (list, dir) => {
    if (!modal.isConnected) { _snapRebasers.delete(relaxRebase); return; }
    if (!_relaxUndo) return;
    const d = JSON.parse(_relaxUndo);
    _rebaseSnapWith(list, dir, d, RELAX_KINDS, relaxRec);
    _relaxUndo = JSON.stringify(d);
  };
  _snapRebasers.add(relaxRebase);
  const close = () => { _snapRebasers.delete(relaxRebase); modal.remove(); };
  modal.querySelector('#relaxClose').addEventListener('click', close);
  modal.addEventListener('click', e => { if (e.target === modal) close(); });

  const $done = modal.querySelector('#relaxDone');
  const $undo = modal.querySelector('#relaxUndo');

  modal.querySelectorAll('[data-relax]').forEach(btn => {
    btn.addEventListener('click', () => {
      const pl = plans[parseInt(btn.dataset.relax)];
      if (!pl) return;
      _relaxUndo = snapshotForRelax();
      relaxRec = _newSnapRec();
      const changes = applyRelaxPlan(pl);
      autoSave();
      refreshAllUI();
      $done.style.display = 'block';
      $done.innerHTML = `${uiIcon('ok')} <b>設定を変更しました：${escapeHtml(levelWords(pl.title))}</b><br>` +
        (changes.length
          ? changes.slice(0, 12).map(escapeHtml).join('<br>') + (changes.length > 12 ? `<br>…ほか ${changes.length - 12}件` : '')
          : '（変更対象はありませんでした）') +
        `<br><br>このあと <b>シフト自動生成</b> を実行してください。`;
      $undo.style.display = 'inline-flex';
      modal.querySelectorAll('[data-relax]').forEach(b => { b.disabled = true; b.textContent = '（他の案を試すには一度閉じてください）'; });
      toast('設定を変更しました。生成し直してください', 'success', 4000);
      $done.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  });

  $undo.addEventListener('click', () => {
    if (!_relaxUndo) return;
    const kept = _retargetSnapHistory(RELAX_KINDS, relaxRec);
    restoreFromRelax(_relaxUndo);
    _relaxUndo = null; relaxRec = _newSnapRec();
    if (AppState.shifts && Object.keys(AppState.shifts).length) AppState.violations = checkViolations(AppState.shifts);
    autoSave();
    refreshAllUI();
    $done.innerHTML = uiIcon('undo') + ' <b>変更を元に戻しました。</b>' + (kept ? `<br>${escapeHtml(SNAP_KEPT_MSG)}` : '');
    $undo.style.display = 'none';
    toast(kept ? `元に戻しました。${SNAP_KEPT_MSG}` : '元に戻しました', 'info', kept ? 8000 : undefined);
  });
}


/* ===========================================
   余の解消（余ったコマを 有給 or 出勤 に振り替える）
   最終的にコマ数をぴったりにするための画面。
   「誰を・どの日に・どのシフトへ」は人が指定する。
   アプリはエラーの増減を計算して知らせ、実行するかは人が決める。
   =========================================== */

// いま表に出ている「余」を一覧にする
function listSurplusCells() {
  const days = getDaysInMonth(AppState.settings.targetMonth);
  const out = [];
  (AppState.staff || []).forEach(s => {
    for (let d = 1; d <= days; d++) {
      if (((AppState.shifts[s.id] || {})[d] || '') === '余') out.push({ id: s.id, name: s.name, day: d });
    }
  });
  return out;
}

// その人がその日に入れるシフト（担当シフト・早可/遅可の範囲）
// 責任者・総務（1日1人だけの役割）は除く。定数を増やすと必ず「重複」エラーになるため。
// day を渡したときは、その日そのシフトに要るスキル（v264）を持たないシフトも除く（0 なら日で絞らない）。
function candidateShiftsFor(staff, day) {
  const solo = (typeof SOLO_SHIFT_KEYS !== 'undefined') ? SOLO_SHIFT_KEYS : [];
  const roles = getWorkShiftKeys().filter(k => {
    const t = AppState.shiftTypes.find(x => x.key === k);
    return t && !t.isTraining;
  });
  return (staff.allowedShifts || []).filter(k => {
    if (!roles.includes(k)) return false;
    if (solo.indexOf(k) >= 0) return false;   // 早責/遅責/早総務/遅総務 は増やせない
    if (day && !hasDaySkill(staff, k, day)) return false;   // 日ごとに要るスキル（v264）
    const p = staff.prefs || [];
    if (p.length) {
      if (isEarlyCategory(k) && !p.includes('早可')) return false;
      if (isLate(k) && !p.includes('遅可')) return false;
    }
    return true;
  });
}

// 変更を試して、前後を比べる（scoreViolations / scoreBetter / scoreWorsened）。
// 6連勤以上になる変更は止める。どれかが増えるときは confirm で「それでも実行するか」を聞く。
// @returns {ok:boolean, before:number, after:number, sd, message:string}
// 作り直し（adjust）を伴うときは計算なので、ほかの計算と同時に走らないようにする
// 確認（実行しますか？）を待つあいだも鍵を掛ける。掛けないと、答えないまま生成・月の切り替え・
// 取り込みができ、あとで「やめる」になったときに質問の前の状態へ丸ごと戻って、その間の
// 生成や片付けまで消えていた。
async function trySurplusChange(apply, opts) {
  const o = opts || {};
  if (!o.adjust && typeof o.confirm !== 'function') return _trySurplusChange(apply, o);
  if (!calcBegin(o.adjust ? '余の解消' : '余の解消（確認待ち）')) return { ok: false, busy: true, before: 0, after: 0, sd: null,
                                       message: 'ほかの計算中のため、実行しませんでした' };
  try { return await _trySurplusChange(apply, o); } finally { calcEnd(); }
}
async function _trySurplusChange(apply, opts) {
  const o = opts || {};
  // 取り消すときは、この変更で変えた所だけを戻す（まるごと戻すと、確認を待つ間にした
  // 希望の入力・必要人数・スタッフの追加などまで消えていた）。
  // 変えた所 = 変更（apply）で変えた所 ＋ つじつま合わせが動かした表のマス。
  // つじつま合わせの間に利用者が入れた希望・必要人数などは含めない（「やめる」で消えていた）。
  // 戻すのは、いまもその値のままの所だけ（あとから別の編集をした所は触らない）。
  const base0 = captureChangeBase();
  let changes = null, mid = null;
  const collectChanges = () => changesOfChangeAndCalc(base0, mid);
  // 取り消すときは、変えた所を戻すだけで、元に戻す／やり直すの履歴には触らない
  const restore = () => {
    _applyChangeList(changes || collectChanges(), 'undo');
    AppState.violations = checkViolations(AppState.shifts);
    saveToStorage();   // 計算中に自動保存された変更が、保存データに残らないように
  };
  const beforeV = checkViolations(AppState.shifts);
  const before = beforeV.length;
  const bSc = scoreViolations(beforeV);
  apply();
  mid = captureChangeBase();          // ここまでが、この変更そのもので変えた所
  // 周りのつじつまを、最小限の変更で合わせる。変更そのもので🚨・⛔・連勤の超過日数・公休の足りない日数・
  // 切り替えの超過回数（絶対のとき）が悪くならないときは
  // 合わせない（合わせる必要が無いのに、計算の上の数だけを減らそうとして、ほかの人のマスを
  // 20マス近く動かし、早番と遅番の行き来を増やしていた）。
  const midV = checkViolations(AppState.shifts);
  const needAdjust = scoreWorsened(scoreViolations(midV), bSc).some(x => x.key !== 'soft') || compWorsened(beforeV, midV).length > 0;
  if (o.adjust && needAdjust && typeof optimizeScheduleMILP === 'function') {
    // 最大25秒ほどかかるので、経過秒数と ⏹ 中止を出す（o.onAdjustTick）。中止したら変更ごと取り消す。
    const t0 = Date.now();
    const tick = setInterval(() => { if (typeof o.onAdjustTick === 'function') o.onAdjustTick(Math.round((Date.now() - t0) / 1000)); }, 1000);
    if (typeof o.onAdjustTick === 'function') o.onAdjustTick(0);
    try { await optimizeScheduleMILP(() => {}, { adjustMode: true, adjustK: (o.k || 24), fastMode: true }); }
    catch (e) {
      if (/^cancel/.test((e && e.message) || '')) {
        clearInterval(tick); restore();
        return { ok: false, cancelled: true, before, after: before, sd: null, message: 'つじつま合わせを中止しました' };
      }
      /* 調整できなくてもそのまま検証する */
    } finally { clearInterval(tick); }
  }
  // つじつま合わせでほかのマスも動いたときは、反映する前に「つじつま合わせあり」と
  // 「変更だけ（つじつま合わせなし）」を並べて見せ、選んでもらう（以前はつじつま合わせが
  // 解けずに何もしていなかったので、ほかの人のマスが動くのは新しい動きになる）。
  let chosen = false;
  if (o.adjust && typeof o.chooseAdjust === 'function') {
    const adjCells = changesBetween(mid, captureChangeBase()).filter(c => c[0] === 'shifts' && c[3] !== c[4]);
    if (adjCells.length) {
      const withShifts = JSON.parse(JSON.stringify(AppState.shifts));
      _applyChangeList(adjCells, 'undo');
      const woShifts = JSON.parse(JSON.stringify(AppState.shifts));
      _applyChangeList(adjCells, 'redo');
      const withSt = candStats(base0.shifts, withShifts, beforeV);
      const woSt = candStats(base0.shifts, woShifts, beforeV);
      const adjList = candCellChanges(mid.shifts, withShifts);
      // つじつま合わせで🚨・⛔が「変更だけ」より良くならないなら、合わせない（マスが動くだけ）
      // 役に立つ: ⛔にならず、並べ方で「変更だけ」より良く、⛔・人員不足・🚨・連勤の超過日数・公休の足りない日数・
      // 切り替えの超過回数（「絶対」のときだけ数える）のどれかが減る。
      // 「変更だけ」は⛔が伸び、つじつま合わせは伸びないときも役に立つ（以前は「役に立たない」として、⛔で止めていた）。
      const helps = !withSt.compUp && (woSt.compUp || (scoreCompare(withSt.a, woSt.a) < 0 &&
                    (withSt.a.comp < woSt.a.comp || withSt.a.under < woSt.a.under || withSt.a.must < woSt.a.must ||
                     withSt.a.over < woSt.a.over || (withSt.a.offShort || 0) < (woSt.a.offShort || 0) ||
                     (withSt.a.bsOver || 0) < (woSt.a.bsOver || 0))));
      if (helps) {
        if (typeof calcRelabel === 'function') calcRelabel('余の解消（確認待ち）');
        const pick = await o.chooseAdjust({ withSt, woSt, adjList });
        if (!pick) { restore(); return { ok: false, before, after: before, sd: null, cancelled: true, message: '実行しませんでした' }; }
        if (pick === 'without') _applyChangeList(adjCells, 'undo');
        chosen = true;   // 並べた案を見て選んだので、🚨の件数ではあらためて聞かない（日数・回数が増えるときは下で聞く）
      } else {
        // 選ぶ画面を出していないときは「変更だけ」にして、下の確認（悪くなりますが、よいですか）を通す。
        // chosen を真にしていたため、🚨が増える変更（遅番の翌日を早番にする など）が確認なしで入っていた。
        _applyChangeList(adjCells, 'undo');
      }
    }
  }
  changes = collectChanges();         // 確認を待つ前に、この変更で変えた所を覚えておく
  AppState.violations = checkViolations(AppState.shifts);
  const after = AppState.violations.length;
  const aSc = scoreViolations(AppState.violations);
  const sd = _scoreDiff(bSc, aSc, compWorsened(beforeV, AppState.violations).length > 0);
  const words = _diffWords(sd);
  // 6連勤以上（コンプラ違反）ができる・伸びる・つながる変更は、確認せずに止める
  if (sd.compUp) {
    restore();
    return { ok: false, blocked: true, before, after, sd,
             message: `6連勤以上（コンプラ違反）になるため取り消しました（${words}）` };
  }
  // どれかが増える（🚨の種類・連勤の超過日数・🟡）ときは、取り消さずに本人へ確認する。
  // 合計件数では判断しない（合計が減っても🚨が増えることがある）。
  const up = scoreWorsened(aSc, bSc);
  // 並べた案を見て選んだときは、🚨の件数（表で見えている）ではあらためて聞かない。ただし連勤の超過日数・
  // 公休の足りない日数・切り替えの超過回数が増えるときは聞く（件数が同じだと見落としやすく、以前は
  // 「変更だけ」で公休の不足が1日→2日に増えたまま確認なしで入っていた）。
  const upDays = up.filter(x => x.key === 'over' || x.key === 'offShort' || x.key === 'bsOver');
  if (up.length && chosen && !upDays.length) {
    recordDeltaHistory(changes);
    noteEditList('余の解消', changes);
    autoSave();
    return { ok: true, before, after, sd, worsened: true, hadCritical: up.some(x => x.key !== 'soft'), message: words };
  }
  if (up.length) {
    const hadCritical = up.some(x => x.key !== 'soft');
    if (typeof calcRelabel === 'function') calcRelabel('余の解消（確認待ち）');
    const go = (typeof o.confirm === 'function')
      ? await o.confirm(sd, up)
      : confirm(`この変更で ${words}。\nそれでも実行しますか？`);
    if (!go) { restore(); return { ok: false, before, after, sd, cancelled: true, message: `${words}ため取り消しました` }; }
    recordDeltaHistory(changes);   // 元に戻すで、この変更だけを戻せるように
    noteEditList('余の解消', changes);
    autoSave();
    return { ok: true, before, after, sd, worsened: true, hadCritical, message: words };
  }
  recordDeltaHistory(changes);
  noteEditList('余の解消', changes);
  autoSave();
  return { ok: true, before, after, sd, message: words };
}

/**
 * 余の解消の「有給にする」の変更（C5）。おすすめの見積もり・プレビュー・実行の3か所で同じものを使う。
 * 希望と表を「有」にし、有給日数を+1する。その日に🔒があるときだけ、🔒も「有」に置き換える
 * （🔒が無いマスには🔒を足さない）。B1 で生成・検査は🔒を先に読むので、🔒余のままだと
 * 次の生成でその日は余に戻り、有給が別の日へ移っていた。
 */
function applyPaidSurplusChange(st, d) {
  const id = st.id;
  AppState.requests[id] = AppState.requests[id] || {};
  AppState.requests[id][d] = '有';
  AppState.shifts[id] = AppState.shifts[id] || {};
  AppState.shifts[id][d] = '有';
  const fx = (AppState.fixedShifts || {})[id];
  if (fx && fx[d]) fx[d] = '有';
  st.paidLeave = (parseInt(st.paidLeave) || 0) + 1;
}

function showSurplusResolveModal() {
  // 暗幕を張らない「動かせるパネル」にする。裏のシフト表を見ながら、
  // どこをどう直すか考えられるようにするため。
  // 開き直すときは、古いパネルの答えていない確認を「やめる」にしてから閉じる。
  // そのまま消すと、確認が残ったまま計算の鍵が外れなくなっていた。
  // 確認を「やめる」にしたときは、元に戻す処理が終わってから開き直す。
  const old = document.getElementById('surplusPanel');
  if (old) {
    const hadPending = typeof old._closePanel === 'function' ? old._closePanel() : (old.remove(), false);
    if (hadPending) { setTimeout(showSurplusResolveModal, 0); return; }
  }
  const modal = document.createElement('div');
  modal.id = 'surplusPanel';
  modal.style.cssText = 'position:fixed;right:24px;top:80px;width:min(820px,calc(100vw - 48px));z-index:10050';

  const days = getDaysInMonth(AppState.settings.targetMonth);
  const WD = ['日', '月', '火', '水', '木', '金', '土'];
  const dayLabel = (d) => {
    const dt = new Date(AppState.settings.targetMonth + '-' + String(d).padStart(2, '0') + 'T00:00:00');
    return `${d}日(${WD[dt.getDay()] || ''})`;
  };
  // その人のその日の状態を一言で（余 / 公休 / 出勤中 など）
  const cellOf = (id, d) => (AppState.shifts[id] || {})[d] || '';

  let lastMsg = null;      // 直近の結果メッセージ（再描画で消えないように覚えておく）
  let selPaid = { id: '', day: '' };
  let selWork = { id: '', day: '', key: '' };
  let selPair = { tutors: null, b: '', band: 'e' };   // 教育：指導役は複数候補／band: e=早番帯 l=遅番帯
  let pairRows = null;       // 探した候補日（再描画でも残す）
  let pairFp = '', pairArgs = null;   // 候補を探したときの表の指紋と条件（表が変わったら探し直す）
  let pos = null;            // 動かした位置（再描画で戻らないように覚えておく）
  let minimized = false;     // 小さくした状態かどうか

  const say = (text, ok, keep) => {
    if (!keep) lastMsg = { text, ok };
    const $m = modal.querySelector('#resolveMsg');
    if (!$m) return;
    $m.style.display = 'block';
    $m.style.background = ok ? 'color-mix(in srgb, var(--success) 14%, var(--surface))' : 'color-mix(in srgb, var(--danger) 12%, var(--surface))';
    $m.style.border = '1px solid ' + (ok ? 'color-mix(in srgb, var(--success) 35%, transparent)' : 'color-mix(in srgb, var(--danger) 35%, transparent)');
    $m.innerHTML = text;
  };

  // 「エラーが増えますが実行しますか？」をモーダル内で聞く。
  // 公休不足・連勤超過などの重要ルールが増える場合は、個人の希望と分けて表示する。
  // 答えを待っている確認。パネルを ✕ で閉じたら「やめる」として答え、変更を元に戻す。
  // 答えないまま閉じると、計算の鍵が外れずアプリが固まり、答えていない変更も表に残っていた。
  let pendingAsk = null, panelClosed = false;
  // 開いている間に表が変わったら（手で直す・月を変える・元に戻すなど）、おすすめを数え直す。
  // 確認待ち・計算中は数え直さない（変更の途中の表で数えてしまうため）。
  // マウスがパネルの上にある間は入れ替えない（読んでいる最中に中身が変わらないように）。
  // 入れ替えたときは「おすすめが変わりました」と知らせ、2秒間ボタンを押せなくする。
  modal.addEventListener('mouseenter', () => { mouseOnPanel = true; });
  modal.addEventListener('mouseleave', () => { mouseOnPanel = false; });
  const RECO_HOLD_MS = 2000;
  const fpTimer = setInterval(() => {
    if (!modal.isConnected) { clearInterval(fpTimer); return; }
    const canSwap = !pendingAsk && !mouseOnPanel && !(typeof calcBusy === 'function' && calcBusy());
    // パネルの外で変わったときだけここに来る（パネル自身の実行は render で黙って数え直す）
    let pairNew = false;
    if (canSwap && pairRows && pairArgs && stateFp() !== pairFp) {
      pairRows = findPairDays(pairArgs[0], pairArgs[1], pairArgs[2]); pairFp = stateFp(); renderPairRows();
      pairNew = true;
    }
    if (canSwap && recoCache !== null && stateFp() !== recoFp) {
      recoCache = null; recoHoldUntil = Date.now() + RECO_HOLD_MS; render();
      say(`${uiIcon('info')} 表が変わったので、おすすめ${pairNew ? 'とそばで教える日' : ''}が変わりました。新しい一覧を確かめてから押してください。`, false);
    } else if (pairNew) say(uiIcon('info') + ' 表が変わったので、そばで教える日を探し直しました。', false);
    // 押せない理由が無くなったら押せるようにする（2秒たった・確認に答えた・計算が終わった）
    const blocked = recoBlocked();
    modal.querySelectorAll('[data-reco]').forEach(b => { b.disabled = blocked; });
  }, 500);
  // 表示用の記号を変えたら（v258）、パネルの文を新しい記号で描き直す（おすすめの中身は変えない）。
  // 確認待ち・計算中は②の入力が止まるので、ここに来るのはそれ以外のとき
  const onSymChange = () => {
    if (!modal.isConnected) { window.removeEventListener('shiftsymchange', onSymChange); return; }
    render(); if (pairRows) renderPairRows();
  };
  window.addEventListener('shiftsymchange', onSymChange);
  // パネルを閉じる（✕・開き直し）。答えていない確認は「やめる」にする。確認があれば true
  modal._closePanel = () => {
    panelClosed = true;
    // このパネルの計算中（つじつま合わせ・組み直して比べる・この通りに作り直す）に閉じたら、計算も止める
    // （止めずに閉じると、終わるまでほかの計算ができなかった）。作り直しは中止のときと同じく、変えた所を戻す
    const own = typeof calcOwner === 'function' ? calcOwner() : null;
    if (['余の解消', '余の使い道の候補さがし', '余の使い道の作り直し'].includes(own) && typeof cancelMILP === 'function') cancelMILP();
    const had = !!pendingAsk;
    if (pendingAsk) pendingAsk(false);
    modal.remove();
    // 元に戻す処理（答えを受け取った側）が終わってから画面を描き直す
    setTimeout(() => refreshAllUI(), 0);
    return had;
  };
  const askWorsen = (sd, up) => new Promise(resolve0 => {
    if (panelClosed) return resolve0(false);     // 計算中に閉じられていたら、聞かずにやめる
    const resolve = (v) => { pendingAsk = null; resolve0(v); };
    pendingAsk = resolve;
    const $m = modal.querySelector('#resolveMsg');
    const words = _diffWords(sd);
    if (!$m) return resolve(confirm(`${words}。実行しますか？`));
    const lab = (k) => k === 'over' ? '連勤の超過（日）' : k === 'bsOver' ? '切り替えの超過（回）' : k === 'soft' ? 'できれば'
      : ((typeof VIOLATION_LABEL !== 'undefined' && VIOLATION_LABEL[k]) || k);
    const crit = up.filter(x => x.key !== 'soft'), soft = up.filter(x => x.key === 'soft');
    const danger = crit.length > 0;
    const chips = (rows, color) => rows.map(r =>
      `<span style="display:inline-block;margin:3px 6px 0 0;padding:2px 9px;border-radius:999px;font-size:12px;
        background:color-mix(in srgb, ${color} 20%, var(--surface));border:1px solid color-mix(in srgb, ${color} 45%, transparent)">
        ${escapeHtml(lab(r.key))} ${r.from}→${r.to}</span>`).join('');
    $m.style.display = 'block';
    $m.style.background = danger ? 'color-mix(in srgb, var(--danger) 14%, var(--surface))'
                                 : 'color-mix(in srgb, var(--warning) 16%, var(--surface))';
    $m.style.border = '1px solid ' + (danger ? 'color-mix(in srgb, var(--danger) 50%, transparent)'
                                             : 'color-mix(in srgb, var(--warning) 45%, transparent)');
    $m.innerHTML = `
      ${danger
        ? `<div style="font-size:14px"><b>${uiIcon('must')} 増える「絶対」の違反があります</b></div>
           <div style="margin:4px 0 8px">${chips(crit, 'var(--danger)')}</div>`
        : `<div style="font-size:14px"><b>${uiIcon('soft')} 「できれば」の違反だけが増えます</b></div>
           <div class="hint" style="margin:2px 0 6px">「絶対」の違反（公休・連勤・人員など）は増えません。</div>`}
      ${soft.length && danger ? `<div style="margin:2px 0 8px">${chips(soft, 'var(--warning)')}</div>` : ''}
      <div style="margin-top:6px">${escapeHtml(words)}</div>
      <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">
        <button id="worsenYes" class="btn ${danger ? '' : 'btn-primary'}">${danger ? '「絶対」の違反が増えても実行する' : '実行する'}</button>
        <button id="worsenNo" class="btn ${danger ? 'btn-primary' : ''}">やめる</button>
      </div>`;
    $m.querySelector('#worsenYes').addEventListener('click', () => resolve(true));
    $m.querySelector('#worsenNo').addEventListener('click', () => resolve(false));
  });

  // つじつま合わせの計算中の表示（経過秒数と ⏹ 中止）。⏹ はパネルの中のどこで押されても効くように、パネルで受ける。
  // ⏹ は1回だけ作り、秒数の文字だけを書き換える（毎秒作り直すと、押している最中に作り直されて効かなかった）
  const adjustTick = (sec) => {
    const $s = modal.querySelector('#adjSec');
    if (sec > 0 && $s) { $s.textContent = String(sec); return; }
    say(`周りのつじつまを合わせています…（<span id="adjSec">${sec}</span>秒・最大25秒ほど）
      <button class="btn" data-adjstop="1" style="margin-left:8px;padding:1px 10px;background:var(--surface);color:var(--lv-crit);border-color:var(--lv-crit)">${uiIcon('stop')}中止</button>`, true, true);
  };
  modal.addEventListener('click', (e) => {
    if (e.target && e.target.closest && e.target.closest('[data-adjstop]') && typeof cancelMILP === 'function') cancelMILP();
  });
  // つじつま合わせでほかのマスも動いたとき、「あり」と「変更だけ」を並べて選んでもらう
  const askAdjust = ({ withSt, woSt, adjList }) => new Promise(resolve0 => {
    if (panelClosed) return resolve0(false);
    const resolve = (v) => { pendingAsk = null; resolve0(v); };
    pendingAsk = resolve;
    const $m = modal.querySelector('#resolveMsg');
    if (!$m) return resolve(confirm(`つじつま合わせで ${adjList.length}マス 変わります。実行しますか？`) ? 'with' : false);
    $m.style.display = 'block';
    $m.style.background = 'var(--surface)';
    $m.style.border = '1px solid var(--border)';
    $m.innerHTML = `<div style="font-size:14px;margin-bottom:4px"><b>つじつま合わせで変わるマス：${adjList.length}件</b></div>
      <div class="hint" style="margin-bottom:6px">${candCellsText(adjList, 20)}</div>
      <div style="overflow-x:auto"><table style="border-collapse:collapse;width:100%;font-size:12px"><thead>${candHead()}</thead><tbody>
        ${candRowHtml('つじつま合わせあり', withSt, null, `<button class="btn btn-primary" id="adjWith" ${withSt.compUp ? 'disabled title="6連勤以上になるため選べません"' : ''}>これで実行</button>`)}
        ${candRowHtml('変更だけ（つじつま合わせなし）', woSt, null, `<button class="btn" id="adjWithout" ${woSt.compUp ? 'disabled title="6連勤以上になるため選べません"' : ''}>これで実行</button>`)}
      </tbody></table></div>
      <div style="margin-top:8px"><button id="adjNo" class="btn">やめる</button></div>`;
    const bw = $m.querySelector('#adjWith'), bo = $m.querySelector('#adjWithout');
    if (bw) bw.addEventListener('click', () => resolve('with'));
    if (bo) bo.addEventListener('click', () => resolve('without'));
    $m.querySelector('#adjNo').addEventListener('click', () => resolve(false));
  });

  // 誰を選ぶかの判断材料として、今月の有給数と余の数を名前の横に出す
  const staffOptions = (selId) => {
    const sur = {};
    listSurplusCells().forEach(c => { sur[c.id] = (sur[c.id] || 0) + 1; });
    return (AppState.staff || []).map(s => {
      const tag = `有給${s.paidLeave || 0}日` + (sur[s.id] ? `・余${sur[s.id]}` : '');
      return `<option value="${s.id}" ${selId === s.id ? 'selected' : ''}>${escapeHtml(s.name)}（${tag}）</option>`;
    }).join('');
  };

  // その日に何人出勤しているか（どの日に人を足すか決める材料）
  const workersOn = (d) => (AppState.staff || []).reduce((a, s) =>
    a + (isWork((AppState.shifts[s.id] || {})[d] || '') ? 1 : 0), 0);

  // 日付の選択肢。いまの状態（余・公休・出勤中）を併記して選びやすくする
  const dayOptions = (id, selDay) => {
    let out = '';
    for (let d = 1; d <= days; d++) {
      const cur = cellOf(id, d);
      const tag = cur === '余' ? '・余' : cur === '公' ? '・公休' : cur === '有' ? '・有給' : cur ? '・' + escapeHtml(shiftSym(cur)) : '';
      out += `<option value="${d}" ${String(selDay) === String(d) ? 'selected' : ''}>${dayLabel(d)}${tag}｜出勤${workersOn(d)}人</option>`;
    }
    return out;
  };

  // 余のマスごとに「有給にする／定数+1で出勤にする」を全部試し、
  // エラーが何件増えるかを測って良い順に返す。3つの方法が並んでいるだけでは
  // どれを使えばよいか分からない、という声への対応。
  let recoCache = null, recoDirty = false, recoFp = '';
  // 一覧が自動で入れ替わった直後は、少しの間ボタンを押せなくする（読んだ案と違う案を押さないように）
  let recoHoldUntil = 0, mouseOnPanel = false;
  // 👑を押せないとき: 入れ替わった直後・確認待ち・計算中
  const recoBlocked = () => Date.now() < recoHoldUntil || !!pendingAsk ||
    (typeof calcBusy === 'function' && calcBusy());
  // 表などの中身の「指紋」。おすすめを作ったときと違えば、一覧は古い
  // （パネルを開いたまま手で直す・月を変える・元に戻す、など）。
  const stateFp = () => contentFingerprint();
  const buildReco = () => {
    recoFp = stateFp();
    const cells = listSurplusCells();
    if (!cells.length) return [];
    // 見積もりは、押したときと同じ変更で数える（有給なら希望「有」と有給日数+1、研修なら🔒固定も）。
    // 表だけを変えて数えていたため、「悪くなります」と出たのに押すと「変わりません」になっていた。
    const bk = {
      shifts: JSON.parse(JSON.stringify(AppState.shifts)),
      daily:  JSON.parse(JSON.stringify(AppState.dailyRequirements || {})),
      dailyC: JSON.parse(JSON.stringify(AppState.dailyRequirementsCast || {})),
      req:    JSON.parse(JSON.stringify(AppState.requests || {})),
      fixed:  JSON.parse(JSON.stringify(AppState.fixedShifts || {})),
      paid:   (AppState.staff || []).map(s => s.paidLeave),
    };
    const before = checkViolations(AppState.shifts).length;
    const beforeV0 = checkViolations(AppState.shifts);
    const restore = () => {
      AppState.shifts = JSON.parse(JSON.stringify(bk.shifts));
      AppState.dailyRequirements = JSON.parse(JSON.stringify(bk.daily));
      AppState.dailyRequirementsCast = JSON.parse(JSON.stringify(bk.dailyC));
      AppState.requests = JSON.parse(JSON.stringify(bk.req));
      AppState.fixedShifts = JSON.parse(JSON.stringify(bk.fixed));
      (AppState.staff || []).forEach((s, i) => { s.paidLeave = bk.paid[i]; });
    };
    const out = [];
    // 件数(n)は表示用、sd は比べ方（scoreBetter / scoreCompare。並べ替え・良し悪しに使う）
    const measure = (fn) => { let n; try { fn(); n = checkViolations(AppState.shifts); } catch (e) { n = null; } restore(); return n; };
    const entry = (o, aV) => Object.assign(o, { delta: aV.length - before, before, after: aV.length, sd: _diffOfLists(beforeV0, aV) });
    cells.forEach(c => {
      const st = AppState.staff.find(x => x.id === c.id); if (!st) return;
      // ㋐ その人のその日を有給にする
      {
        const n = measure(() => applyPaidSurplusChange(st, c.day));   // 「有給にする」を押したときと同じ変更
        if (n != null) out.push(entry({ kind: 'paid', id: c.id, name: c.name, day: c.day }, n));
      }
      // ㋐' 指導役のそばで研修に入れる（研修は人員にカウントしないので定数を動かさない）
      {
        const pri2 = s2 => (POSITION_TYPES[s2.positionType] || {}).priority || 9;
        const bandOf2 = (k) => isEarlyCategory(k) ? 'e' : (isLate(k) ? 'l' : null);
        (AppState.shiftTypes || []).filter(t => t.isTraining).forEach(t => {
          const bd = bandOf2(t.key); if (!bd) return;
          const T = (AppState.staff || []).find(x => {
            if (x.id === c.id || pri2(x) >= pri2(st)) return false;
            const v = (AppState.shifts[x.id] || {})[c.day] || '';
            // 研修中の人は、そばにいる人（教える側）にしない（🔒・④の有無にかかわらず。利用者の判断）
            return v && isWork(v) && !isTraining(v) && bandOf2(v) === bd;
          });
          if (!T) return;
          const n = measure(() => {   // 「研修で入れる」を押したときと同じ変更（🔒固定も）
            AppState.fixedShifts[c.id] = AppState.fixedShifts[c.id] || {};
            AppState.fixedShifts[c.id][c.day] = t.key;
            AppState.shifts[c.id][c.day] = t.key;
          });
          if (n != null) out.push(entry({ kind: 'train', id: c.id, name: c.name, day: c.day, key: t.key,
                                          tutor: T.name }, n));
        });
      }
      // ㋑ その日の必要人数を1人増やして出勤にする（入れるシフトぶん全部）
      candidateShiftsFor(st, c.day).forEach(k => {
        const cast = getStaffDepartment(st) === 'cast';
        const n = measure(() => {
          const store = cast ? (AppState.dailyRequirementsCast || (AppState.dailyRequirementsCast = {}))
                             : (AppState.dailyRequirements     || (AppState.dailyRequirements     = {}));
          const base = (cast ? (AppState.roleRequirementsCast || {}) : AppState.roleRequirements)[k] || 0;
          store[k] = store[k] || {};
          store[k][c.day] = (store[k][c.day] != null ? store[k][c.day] : base) + 1;
          AppState.fixedShifts[c.id] = AppState.fixedShifts[c.id] || {};   // 押したときと同じく固定も
          AppState.fixedShifts[c.id][c.day] = k;
          AppState.shifts[c.id][c.day] = k;
        });
        if (n != null) out.push(entry({ kind: 'work', id: c.id, name: c.name, day: c.day, key: k }, n));
      });
    });
    // 有給は日数に限りがあるので、同じ結果なら「研修 → 出勤 → 有給」の順にすすめる
    const rank = { train: 0, work: 1, paid: 2 };
    out.sort((a, b) => _diffCmp(a.sd, b.sd) || (rank[a.kind] - rank[b.kind]));
    // 6連勤以上ができる・伸びる案は、実行しても必ず止められるので、おすすめに出さない
    return out.filter(x => !(x.sd && x.sd.compUp));
  };

  const recoHtml = () => {
    if (recoCache === null) recoCache = buildReco();
    const r = recoCache;
    if (!r.length) return '';
    const best = r[0];
    const tag = (x) => `<b style="color:var(${_diffSign(x.sd) > 0 ? '--danger' : '--success'})">${_diffWords(x.sd)}</b>`;
    const line = (x, i) => `<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:6px 0${i ? ';border-top:1px solid var(--border)' : ''}">
        <span style="flex:1;min-width:230px">${i === 0 ? '<span class="tag-reco">おすすめ</span> ' : ''}<b>${escapeHtml(x.name)}さん ${x.day}日</b> を
          ${x.kind === 'paid' ? '<b>有給</b>にする'
            : x.kind === 'train' ? `<b>${escapeHtml(shiftSym(x.key))}</b> で ${escapeHtml(x.tutor)}さんのそばに入れる（人数は増えません）`
            : `<b>${escapeHtml(shiftSym(x.key))}</b> で出勤にする（その日の必要人数+1）`}
          　→ ${tag(x)}<span class="hint">（${x.before}件 → ${x.after}件）</span></span>
        <button class="btn ${i === 0 ? 'btn-primary' : ''}" data-reco="${i}"
          data-rid="${escapeHtml(x.id)}" data-rday="${x.day}" data-rkind="${x.kind}" data-rkey="${escapeHtml(x.key || '')}"
          ${recoBlocked() ? 'disabled' : ''}>この通りにする</button>
      </div>`;
    const rest = r.slice(1, 4);
    return `<div style="border:2px solid var(--accent);border-radius:10px;padding:12px 14px;margin:10px 0;background:color-mix(in srgb, var(--accent) 7%, var(--surface))">
      <div style="font-weight:700;margin-bottom:4px">おすすめ（迷ったらこれを押すだけで終わります）</div>
      <p class="hint" style="margin:0 0 6px">余のマスごとに、有給にした場合と出勤にした場合を全部試し、エラーの増減を数えて良い順に並べました。</p>
      ${line(best, 0)}
      ${rest.length ? `<details style="margin-top:6px"><summary class="hint" style="cursor:pointer">ほかの案も見る（${rest.length}件）</summary>${rest.map((x, i) => line(x, i + 1)).join('')}</details>` : ''}
      ${planHtml()}
    </div>`;
  };

  // 組み直して比べた結果
  const planHtml = () => {
    const allBad = recoCache && recoCache.length && recoCache.every(x => _diffSign(x.sd) > 0 || x.kind === 'paid');
    if (!planRows) {
      return `<div style="margin-top:10px;padding-top:10px;border-top:1px dashed var(--border)">
        <div class="hint" style="margin-bottom:6px">
          ${allBad ? '<b>上の案がどれもエラーを増やす場合は、こちらをお試しください。</b><br>' : ''}
          上の案は<b>いまの表を動かさずに1マスだけ差し替えた場合</b>の数字です。
          前後が埋まっている人は必ず連勤超過になるため、良い案が出ないことがあります。<br>
          <b>入れる日を決めてから表全体を組み直す</b>と、余の位置ごと動かせます。
          定数を1人増やして早番・遅番に入れる案を中心に、研修の案もあわせて比べます。
        </div>
        <button id="planSearch" class="btn btn-primary">${uiIcon('plan')}組み直して比べる（約90秒）</button>
        <span class="hint" style="margin-left:8px">3通りを同時に計算します</span>
        <div id="planProg" style="margin-top:8px"></div>
      </div>`;
    }
    const b = planRows.base;
    const rows = planRows.rows;
    const tag = (x) => {
      const d = (x.sc && b.sc) ? _scoreDiff(b.sc, x.sc, x.compUp) : null;
      const sg = _diffSign(d);
      return `<b style="color:var(${sg !== null && sg <= 0 ? '--success' : '--danger'})">${_diffWords(d)}</b>`;
    };
    return `<div style="margin-top:10px;padding-top:10px;border-top:1px dashed var(--border)">
      <div style="font-weight:700;margin-bottom:4px">組み直して比べた結果</div>
      <p class="hint" style="margin:0 0 6px">入れる日を決めてから表全体を作り直し、実際の結果で比べました。
        何も足さずに組み直すと <b>${b.n}件・余${b.sur}コマ</b> です。</p>
      ${rows.map((x, i) => `<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:6px 0${i ? ';border-top:1px solid var(--border)' : ''}">
        <span style="flex:1;min-width:230px">${i === 0 ? '<span class="tag-reco">おすすめ</span> ' : ''}<b>${escapeHtml(x.name)}さん ${x.day}日</b> を
          <b>${escapeHtml(shiftSym(x.key))}</b> で ${escapeHtml(x.tutor)}さんのそばに
          <span class="hint">（${x.kind === 'work' ? 'その日の必要人数+1' : '人数は増やさない'}）</span>　→ ${tag(x)}
          <span class="hint">・余 ${x.sur}コマ</span></span>
        ${(x.compUp || (x.sc && b.sc && x.sc.comp > b.sc.comp))
          ? '<span class="hint">' + uiIcon('crit') + ' 6連勤以上になるため選べません</span>'
          : `<button class="btn ${i === 0 ? 'btn-primary' : ''}" data-plan="${i}">この通りに作り直す</button>`}
      </div>`).join('')}
      <div style="margin-top:8px">
        ${planRows.left ? `<button id="planMore" class="btn btn-primary">${uiIcon('plus')}さらに候補を探す（残り${planRows.left}件・約90秒）</button>` : '<span class="hint">ほかに候補はありません。</span>'}
        <button id="planSearch" class="btn" style="margin-left:6px">最初から探し直す</button>
        <div id="planProg" style="margin-top:8px"></div></div>
    </div>`;
  };

  const render = () => {
    const list = listSurplusCells();
    if (recoDirty) {
      recoCache = null; recoDirty = false;
      // パネル自身が表を変えたあとは、🎓の候補も👑と同じく黙って探し直す
      // （見張りの「表が変わったので探し直しました」が、実行した結果の知らせを上書きしていた）
      if (pairRows && pairArgs && stateFp() !== pairFp) {
        pairRows = findPairDays(pairArgs[0], pairArgs[1], pairArgs[2]); pairFp = stateFp();
      }
    }
    const total = list.length;
    // 余の内訳（誰に何コマ）
    const byStaff = {};
    list.forEach(c => { (byStaff[c.id] || (byStaff[c.id] = { name: c.name, days: [] })).days.push(c.day); });
    const breakdown = total
      ? Object.keys(byStaff).map(id => `<span style="display:inline-block;margin:2px 6px 2px 0;padding:2px 8px;border-radius:999px;background:var(--surface-3);font-size:12px">
          ${escapeHtml(byStaff[id].name)} ${byStaff[id].days.length}コマ（${byStaff[id].days.join('・')}日）</span>`).join('')
      : '<span class="hint">余はありません。コマ数はぴったりです。</span>';

    // 初期値は「余が出ている本人・その日」にする。全員の先頭を出していたため、
    // 余と無関係な人が選ばれ、「この人が入れるシフトがありません」という
    // 行き止まりが最初に表示されていた。
    if (!selPaid.id) selPaid.id = list.length ? list[0].id : (AppState.staff[0] || {}).id || '';
    if (!selWork.id) selWork.id = list.length ? list[0].id : (AppState.staff[0] || {}).id || '';
    if (!selPaid.day && list.length) selPaid.day = list[0].day;
    if (!selWork.day && list.length) selWork.day = list[0].day;

    const wStaff = AppState.staff.find(x => x.id === selWork.id) || {};
    const cands = candidateShiftsFor(wStaff, parseInt(selWork.day) || 1);
    if (cands.length && !cands.includes(selWork.key)) selWork.key = cands[0];

    const pStaff = AppState.staff.find(x => x.id === selPaid.id) || {};

    // 教育: 既定は「副店長・チーフ」を指導役の候補に、いちばん下の役職を教わる人に
    const pri = s2 => (POSITION_TYPES[s2.positionType] || {}).priority || 9;
    if (!selPair.tutors) {
      const list = (AppState.staff || []);
      selPair.tutors = list.filter(x => pri(x) <= 2).map(x => x.id);
      if (!selPair.tutors.length) {
        const sorted = list.slice().sort((x, y) => pri(x) - pri(y));
        selPair.tutors = sorted.slice(0, 2).map(x => x.id);
      }
    }
    if (!selPair.b) {
      // 余が出ている本人を既定にする。無関係な人が既定だと、そのままでは
      // 余が減らない候補ばかり並んでしまう。
      const owner = list[0];
      if (owner) {
        selPair.b = owner.id;
        selPair.tutors = selPair.tutors.filter(t => t !== owner.id);
      } else {
        const sorted = (AppState.staff || []).slice().sort((x, y) => pri(x) - pri(y));
        const cand = sorted.filter(x => !selPair.tutors.includes(x.id));
        if (cand.length) selPair.b = cand[cand.length - 1].id;
        else if (sorted.length) selPair.b = sorted[sorted.length - 1].id;
      }
    }

    modal.innerHTML = `<div style="background:var(--surface);color:var(--text);border-radius:12px;width:100%;max-height:82vh;display:flex;flex-direction:column;box-shadow:var(--shadow);border:1px solid var(--border)">
      <div id="surplusDrag" style="display:flex;align-items:center;gap:8px;padding:12px 16px;border-bottom:1px solid var(--border);cursor:move;user-select:none;background:var(--surface-2);border-radius:12px 12px 0 0">
        <h3 style="margin:0;flex:1;font-size:16px">余の解消</h3>
        <span class="hint" style="font-size:11px">ここをつかんで動かせます</span>
        <button id="surplusMin" class="btn" style="padding:2px 10px" title="小さくして表を見る">▁</button>
        <button id="surplusX" class="btn" style="padding:2px 10px" title="閉じる">✕</button>
      </div>
      <div id="surplusBody" style="overflow:auto;padding:16px 20px 20px">
      <p class="hint" style="margin:0 0 10px">
        余（人員余り）を、<b>有給</b>にするか、<b>その日の必要人数を1人増やして出勤</b>にするかで埋めます。
        <b>誰を・どの日に入れるかは、あなたが自由に指定できます。</b>
        エラーが増える指定は警告しますが、実行するかはご自身で選べます。
      </p>

      <div style="border:1px solid var(--border);border-radius:10px;padding:12px 14px;margin:10px 0;background:var(--surface-2)">
        <div style="font-weight:700;margin-bottom:6px">残りの余：<span style="font-size:18px">${total}</span> コマ</div>
        <div>${breakdown}</div>
      </div>

      <div id="resolveMsg" style="display:none;margin:10px 0;padding:10px 12px;border-radius:8px;font-size:13px;line-height:1.7"></div>

      ${recoHtml()}

      <details style="margin:10px 0"><summary style="cursor:pointer;font-weight:700">自分で指定する（上級者向け）</summary>

      <div style="border:1px solid var(--border);border-radius:10px;padding:12px 14px;margin:10px 0">
        <div style="font-weight:700;margin-bottom:8px">有給を入れる</div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <select id="paidStaff" style="min-width:150px">${staffOptions(selPaid.id)}</select>
          <select id="paidDay" style="min-width:130px">${dayOptions(selPaid.id, selPaid.day)}</select>
          <button id="paidGo" class="btn btn-primary">有給にする</button>
          <span class="hint">現在の有給日数：${pStaff.paidLeave || 0}日 → 実行すると +1日</span>
        </div>
        <div id="previewPaid" style="margin-top:8px;font-size:13px"></div>
      </div>

      <div style="border:1px solid var(--border);border-radius:10px;padding:12px 14px;margin:10px 0">
        <div style="font-weight:700;margin-bottom:8px">出勤を増やす（その日の必要人数を+1）</div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <select id="workStaff" style="min-width:150px">${staffOptions(selWork.id)}</select>
          <select id="workDay" style="min-width:130px">${dayOptions(selWork.id, selWork.day)}</select>
          ${cands.length
            ? `<select id="workKey" style="min-width:100px">${cands.map(k => `<option value="${escapeHtml(k)}" ${selWork.key === k ? 'selected' : ''}>${escapeHtml(shiftSym(k))}</option>`).join('')}</select>
               <button id="workGo" class="btn btn-primary">出勤にする（定数+1）</button>`
            : '<span class="hint">この人が入れるシフトがありません（責任者・総務は1日1人のため増やせません）</span>'}
        </div>
        <div id="previewWork" style="margin-top:8px;font-size:13px"></div>
      </div>

      </details>

      <div style="border:1px solid var(--border);border-radius:10px;padding:12px 14px;margin:10px 0">
        <div style="font-weight:700;margin-bottom:4px">そばで教える日を探す（教育・トレーニング用）</div>
        <p class="hint" style="margin:0 0 8px">
          余った人手を教育に使うとき用です。<b>指導役と同じ時間帯</b>に教わる人を入れられる日を探します。<br>
          指導役がすでにその時間帯に出勤している日なら、<b>予定を動かさずに教わる人を足すだけ</b>で済みます。
        </p>
        <div style="margin-bottom:8px">
          <div class="hint" style="margin-bottom:4px">指導役の候補（この中の<b>誰か1人でも</b>いる日を探します）</div>
          <div style="display:flex;gap:10px;flex-wrap:wrap;padding:6px 8px;border:1px solid var(--border);border-radius:8px;background:var(--surface-2)">
            ${(AppState.staff || []).map(x => `<label style="white-space:nowrap;font-size:13px">
              <input type="checkbox" data-tutor="${x.id}" ${selPair.tutors.includes(x.id) ? 'checked' : ''}/>
              ${escapeHtml(x.name)}<span class="hint">（${escapeHtml((POSITION_TYPES[x.positionType] || {}).label || '－')}）</span></label>`).join('')}
          </div>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <span class="hint">のそばに</span>
          <select id="pairB" style="min-width:150px">${staffOptions(selPair.b)}</select>
          <select id="pairBand" style="min-width:100px">
            <option value="e" ${selPair.band === 'e' ? 'selected' : ''}>早番帯</option>
            <option value="l" ${selPair.band === 'l' ? 'selected' : ''}>遅番帯</option>
          </select>
          <button id="pairFind" class="btn btn-primary">入れられる日を探す</button>
        </div>
        <div id="pairResult" style="margin-top:10px;font-size:13px"></div>
      </div>

      </div>
    </div>`;
    bind();
    refreshPreview();
    if (lastMsg) say(lastMsg.text, lastMsg.ok, true);   // 再描画後もメッセージを残す
  };

  // 押す前に「この指定だと何がどうなるか」を先に計算する。
  // 実際には変えず、調べたあとで必ず元に戻す。
  // 見積もり。押したときと同じ変更（希望・🔒固定・有給日数も）で数え、変えた所だけを戻す。
  const preview = (apply) => {
    const base = captureChangeBase();
    const bV = checkViolations(AppState.shifts);
    let after, sd;
    try {
      apply();
      const aV = checkViolations(AppState.shifts);
      after = aV.length;
      sd = _diffOfLists(bV, aV);
    } finally {
      _applyChangeList(changesSince(base), 'undo');
    }
    return { before: bV.length, after, sd };
  };

  // プレビューの結果を1行で表す
  // 判定は scoreBetter / scoreWorsened（合計件数では決めない）。6連勤以上になるなら ⛔。
  const previewLine = (r) => {
    if (!r || !r.sd) return '';
    const sg = _diffSign(r.sd);
    const comp = r.sd.compUp;
    const icon = comp ? 'crit' : sg <= 0 ? 'ok' : scoreWorsened(r.sd.a, r.sd.b).some(x => x.key !== 'soft') ? 'must' : 'soft';
    const col = comp ? 'var(--lv-crit)' : icon === 'must' ? 'var(--danger)' : icon === 'soft' ? 'var(--lv-soft)' : 'var(--success)';
    return `<span style="color:${col};font-weight:700">${uiIcon(icon)} ${escapeHtml(_diffWords(r.sd))}</span>`
         + (comp ? '<span class="hint">（この指定は実行できません）</span>' : '');
  };

  // いまの選択内容でプレビューを出しなおす
  const refreshPreview = () => {
    const $p = modal.querySelector('#previewPaid');
    if ($p) {
      const id = selPaid.id, d = parseInt(selPaid.day);
      const st = AppState.staff.find(x => x.id === id);
      $p.innerHTML = (st && d)
        ? previewLine(preview(() => applyPaidSurplusChange(st, d)))   // 「有給にする」を押したときと同じ変更（👑の見積もりと同じ数え方）
        : '';
    }
    const $w = modal.querySelector('#previewWork');
    if ($w) {
      const id = selWork.id, d = parseInt(selWork.day), key = selWork.key;
      const st = AppState.staff.find(x => x.id === id);
      $w.innerHTML = (st && d && key)
        ? previewLine(preview(() => {
            const cast = getStaffDepartment(st) === 'cast';
            const store = cast ? (AppState.dailyRequirementsCast || (AppState.dailyRequirementsCast = {}))
                               : (AppState.dailyRequirements     || (AppState.dailyRequirements     = {}));
            const base = (cast ? (AppState.roleRequirementsCast || {}) : AppState.roleRequirements)[key] || 0;
            store[key] = store[key] || {};
            store[key][d] = (store[key][d] != null ? store[key][d] : base) + 1;
            AppState.fixedShifts[id] = AppState.fixedShifts[id] || {};   // 押したときと同じく固定も
            AppState.fixedShifts[id][d] = key;
            AppState.shifts[id] = AppState.shifts[id] || {};
            AppState.shifts[id][d] = key;
          })) + '<span class="hint"> ※つじつま合わせ前の目安です</span>'
        : '';
    }
  };

  // 教育ペア: 指導役と同じ時間帯（早番帯／遅番帯）に、教わる人を入れられる日を探す。
  // 指導役がすでにその時間帯に入っている日なら、教わる人を足すだけで済む。
  const bandOf = (k) => isEarlyCategory(k) ? 'e' : (isLate(k) ? 'l' : null);
  const bandLabel = (b) => b === 'e' ? '早番帯' : '遅番帯';

  // 教わる人が、その時間帯で入れるシフト。
  // ① 担当できる通常シフト（1日1人の役は増やせないので除く）
  // ② 研修シフト（人員にカウントされないので、定数を変えずに横につけられる）
  //    ＝ 担当シフトが「1日1人の役」だけの人でも、教育に入れられる
  const trainingKeys = (band) => (AppState.shiftTypes || [])
    .filter(t => t.isTraining && bandOf(t.key) === band)
    .map(t => t.key);
  const learnerKeys = (st, band) =>
    candidateShiftsFor(st, 0).filter(k => bandOf(k) === band).concat(trainingKeys(band));   // 日ごとに要るスキルは日の中で絞る
  const isTrainKey = (k) => (AppState.shiftTypes || []).some(t => t.key === k && t.isTraining);

  const findPairDays = (tutorIds, idL, band) => {
    const L = AppState.staff.find(x => x.id === idL);
    const tutors = (tutorIds || []).map(id => AppState.staff.find(x => x.id === id)).filter(Boolean)
                    .filter(x => x.id !== idL);
    if (!L || !tutors.length || !band) return [];
    const lkeys = learnerKeys(L, band);
    if (!lkeys.length) return [];
    const castL = getStaffDepartment(L) === 'cast';
    // 希望休・④の希望（「遅」の指定など）・🔒固定がある日は、空いていても入れない（本人の希望・固定を
    // 🔒で上書きしていた）。教わる人も指導役も、余の使い道の🎓と同じく staffDayState が 'free' の日だけ
    const keepOff = (id, d) => {
      const st = AppState.staff.find(x => x.id === id);
      return !st || staffDayState(st, d) !== 'free' || cellOf(id, d) === '☆';
    };
    const rows = [];
    for (let d = 1; d <= days; d++) {
      const vl = cellOf(idL, d);
      // 教わる人が空いている日だけが対象
      const freeL = !vl || vl === '余' || isPublicOff(vl);
      if (!freeL || keepOff(idL, d)) continue;
      // 候補のうち、その日その時間帯にいる人を探す（いなければ入れられる人を探す）
      let T = null, vt = '', mode = null, tkeysFree = [];
      for (const t of tutors) {                       // ① すでにその時間帯にいる人を優先
        const v = cellOf(t.id, d);
        // 出勤済みの指導役は、🔒・④の指定が表と同じシフトなら残す（押しても同じシフトを🔒し直すだけで、
        // 何も上書きしない）。1人目を🎓で入れると指導役に🔒が付くので、2人目を探すときに消えていた。
        // あとから入れた希望休の日と、④・🔒と表でシフトが違う日は外す。
        const stT = staffDayState(t, d);
        // 研修中の人は指導役にしない（利用者の判断）。表で研修シフトの日は、🔒・④の有無にかかわらず外す
        // （1人目を入れると指導役に🔒研が付き、2人目のときだけ消えるずれがあった）。
        const tutorOk = !isTrainKey(v) && (stT === 'free' || stT === 'fixed:' + v);
        if (v && isWork(v) && bandOf(v) === band && tutorOk && cellOf(t.id, d) !== '☆') { T = t; vt = v; mode = 'already'; break; }
      }
      if (!T) for (const t of tutors) {               // ② いなければ、その時間帯に入れる人
        const v = cellOf(t.id, d);
        const kf = candidateShiftsFor(t, d).filter(k => bandOf(k) === band);   // その日に要るスキル（v264）も見る
        if ((!v || v === '余' || isPublicOff(v)) && !keepOff(t.id, d) && kf.length) { T = t; vt = v; mode = 'both'; tkeysFree = kf; break; }
      }
      if (!mode) continue;
      const idT = T.id;
      // 教わる人のシフトは、いちばんエラーが増えないものを選ぶ
      let best = null;
      lkeys.forEach(lk => {
        if (!hasDaySkill(L, lk, d)) return;   // その日そのシフトに要るスキル（v264）を持っていない
        const r = preview(() => {
          if (!isTrainKey(lk)) {   // 研修は人員にカウントされないので定数はそのまま
            const store = castL ? (AppState.dailyRequirementsCast || (AppState.dailyRequirementsCast = {}))
                                : (AppState.dailyRequirements     || (AppState.dailyRequirements     = {}));
            const base = (castL ? (AppState.roleRequirementsCast || {}) : AppState.roleRequirements)[lk] || 0;
            store[lk] = store[lk] || {};
            store[lk][d] = (store[lk][d] != null ? store[lk][d] : base) + 1;
          }
          AppState.shifts[idL] = AppState.shifts[idL] || {}; AppState.shifts[idL][d] = lk;
          if (mode === 'both') {
            const tk = tkeysFree[0];
            const st2 = getStaffDepartment(T) === 'cast'
              ? (AppState.dailyRequirementsCast || (AppState.dailyRequirementsCast = {}))
              : (AppState.dailyRequirements     || (AppState.dailyRequirements     = {}));
            const b2 = (getStaffDepartment(T) === 'cast' ? (AppState.roleRequirementsCast || {}) : AppState.roleRequirements)[tk] || 0;
            st2[tk] = st2[tk] || {};
            st2[tk][d] = (st2[tk][d] != null ? st2[tk][d] : b2) + 1;
            AppState.shifts[idT] = AppState.shifts[idT] || {}; AppState.shifts[idT][d] = tk;
          }
        });
        if (!best || _diffCmp(r.sd, best.sd) < 0) best = Object.assign({ lk }, r);
      });
      if (!best) continue;
      rows.push({ d, mode, tutorId: idT, tutorName: T.name, lk: best.lk, tk: mode === 'both' ? tkeysFree[0] : vt,
                  add: best.after - best.before, before: best.before, after: best.after, sd: best.sd,
                  wasSurplus: (vl === '余' ? 1 : 0) + (vt === '余' ? 1 : 0) });
    }
    // 6連勤以上になる日は出さない。並べ方は scoreCompare（① 6連勤以上 ② 人員不足 ③ 🚨 ④ 連勤の超過日数
    // ⑤ 公休の足りない日数 ⑥ 切り替えの超過回数（絶対のとき） ⑦ 🟡）、同じなら指導役がすでにいる日、次に余を消せる日
    for (let i = rows.length - 1; i >= 0; i--) if (rows[i].sd && rows[i].sd.compUp) rows.splice(i, 1);
    rows.sort((x, y) => _diffCmp(x.sd, y.sd)
                     || (x.mode === 'already' ? 0 : 1) - (y.mode === 'already' ? 0 : 1)
                     || y.wasSurplus - x.wasSurplus || x.d - y.d);
    return rows;
  };

  // 候補日の一覧を描く
  const renderPairRows = () => {
    const $r = modal.querySelector('#pairResult');
    if (!$r) return;
    if (!pairRows) { $r.innerHTML = ''; return; }
    const L = AppState.staff.find(x => x.id === selPair.b) || {};
    if (!pairRows.length) {
      $r.innerHTML = `<span class="hint">指導役の候補と同じ${bandLabel(selPair.band)}に
        ${escapeHtml(L.name || '')}を入れられる日がありませんでした。
        指導役の候補を増やす、時間帯を変える、${escapeHtml(L.name || '')}の休みを空ける、などをお試しください。</span>`;
      return;
    }
    const top = pairRows.slice(0, 8);
    $r.innerHTML = `<div class="hint" style="margin-bottom:6px">
        ${escapeHtml(L.name || '')}を<b>${bandLabel(selPair.band)}</b>に入れられる日（エラーが増えにくい順。希望休・固定の日は出しません）</div>`
      + top.map(r => {
          const tag = previewLine(r);
          const note = isTrainKey(r.lk) ? '<span class="hint">（研修なので人員にはカウントされず、定数も増えません）</span>' : '';
          const how = r.mode === 'already'
            ? `指導役 <b>${escapeHtml(r.tutorName)}</b> が<b>${escapeHtml(shiftSym(r.tk))}</b>で出勤済 ／ ${escapeHtml(L.name)}を<b>${escapeHtml(shiftSym(r.lk))}</b>で追加${note}`
            : `指導役 <b>${escapeHtml(r.tutorName)}</b> を<b>${escapeHtml(shiftSym(r.tk))}</b>・${escapeHtml(L.name)}を<b>${escapeHtml(shiftSym(r.lk))}</b>で2人とも追加${note}`;
          return `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:6px 0;border-top:1px dashed var(--border)">
            <b style="min-width:78px">${dayLabel(r.d)}</b>
            <span style="flex:1;min-width:260px">${tag}
              <span class="hint">${r.wasSurplus ? '・余を' + r.wasSurplus + 'コマ消せます' : ''}</span>
              <br><span class="hint">${how}</span></span>
            <button class="btn" data-pairgo="${r.d}">この日に入れる</button>
          </div>`;
        }).join('')
      + (pairRows.length > top.length ? `<div class="hint" style="margin-top:6px">※ 他に ${pairRows.length - top.length} 日あります（エラーが多いため省略）</div>` : '')
      + '<div class="hint" style="margin-top:6px">※ つじつま合わせ前の目安です</div>';
    $r.querySelectorAll('[data-pairgo]').forEach(btn => btn.addEventListener('click', () => applyPair(parseInt(btn.dataset.pairgo))));
  };

  // 選んだ日に配置する
  const applyPair = async (d) => {
    // 候補を探したあとに表が変わっていたら、古い候補のまま入れない（探し直して知らせる）
    if (pairRows && pairArgs && stateFp() !== pairFp) {
      pairRows = findPairDays(pairArgs[0], pairArgs[1], pairArgs[2]); pairFp = stateFp(); renderPairRows();
      // 👑も同じときに数え直す（見張りがあとから別の知らせで上書きしないように）
      const recoToo = recoCache !== null && stateFp() !== recoFp;
      if (recoToo) { recoCache = null; recoHoldUntil = Date.now() + RECO_HOLD_MS; render(); }
      say(`${uiIcon('info')} 表が変わっていたので、入れられる日${recoToo ? 'とおすすめ' : ''}を探し直しました。もう一度お選びください。`, false);
      return;
    }
    const row = (pairRows || []).find(x => x.d === d);
    const T = row && AppState.staff.find(x => x.id === row.tutorId);
    const L = AppState.staff.find(x => x.id === selPair.b);
    if (!row || !T || !L) return;
    busy(true);
    say('周りのつじつまを合わせています…', true, true);
    const bump = (st, key) => {
      if (!isTrainKey(key)) {   // 研修は人員にカウントされないので定数はそのまま
        const cast = getStaffDepartment(st) === 'cast';
        const store = cast ? (AppState.dailyRequirementsCast || (AppState.dailyRequirementsCast = {}))
                           : (AppState.dailyRequirements     || (AppState.dailyRequirements     = {}));
        const base = (cast ? (AppState.roleRequirementsCast || {}) : AppState.roleRequirements)[key] || 0;
        store[key] = store[key] || {};
        store[key][d] = (store[key][d] != null ? store[key][d] : base) + 1;
      }
      AppState.fixedShifts[st.id] = AppState.fixedShifts[st.id] || {};
      AppState.fixedShifts[st.id][d] = key;
      AppState.shifts[st.id] = AppState.shifts[st.id] || {};
      AppState.shifts[st.id][d] = key;
    };
    const r = await trySurplusChange(() => {
      bump(L, row.lk);
      if (row.mode === 'both') bump(T, row.tk);
      else {  // 指導役はすでに出勤済み。動かされないよう固定だけしておく
        AppState.fixedShifts[T.id] = AppState.fixedShifts[T.id] || {};
        AppState.fixedShifts[T.id][d] = row.tk;
      }
    }, { adjust: true, k: 32, confirm: askWorsen, chooseAdjust: askAdjust, onAdjustTick: adjustTick });
    busy(false);
    say(r.ok ? `${uiIcon(r.hadCritical ? 'must' : r.worsened ? 'soft' : 'ok')} ${d}日 ${escapeHtml(T.name)}（${escapeHtml(shiftSym(row.tk))}）のそばに ${escapeHtml(L.name)}（${escapeHtml(shiftSym(row.lk))}）を入れました（${r.message}）。${diffText(r)}`
             : `${uiIcon('undo')} ${d}日の指定を取り消しました。${r.message}`, r.ok && !r.worsened);
    pairRows = null; recoDirty = true;
    renderResultTable(); render();
  };

  // 実行後の結果に「何が増えたか」を添える
  const diffText = (r) => {
    const sd = r && r.sd; if (!sd) return '';
    const up = scoreWorsened(sd.a, sd.b);
    if (!up.length) return '';
    const lab = (k) => k === 'comp' ? '6連勤以上' : k === 'over' ? '連勤の超過' : k === 'bsOver' ? '切り替えの超過' : k === 'soft' ? 'できれば'
      : ((typeof VIOLATION_LABEL !== 'undefined' && VIOLATION_LABEL[k]) || k);
    return `<br><span class="hint">増えたもの：${up.map(x => escapeHtml(lab(x.key)) + ` ${x.from}→${x.to}${(x.key === 'over' || x.key === 'offShort') ? '日' : x.key === 'bsOver' ? '回' : '件'}`).join('、')}</span>`;
  };

  const busy = (on) => modal.querySelectorAll('button, select').forEach(el => {
    if (['surplusX', 'surplusMin'].indexOf(el.id) >= 0) return;   // 閉じる・最小化は常に押せる
    el.disabled = on;
  });

  // ===== 組み直して比べる =====
  // いまの表を固定したまま1マスだけ差し替えて数える方法では、その人の前後が
  // 埋まっていると必ず連勤超過になり、良い案が1つも出ないことがある。
  // 研修日を決めてから表全体を組み直すと、余の位置ごと動かせる。
  // 全部組み直すと時間がかかるので、まず今の表で見込みを測って上位だけ組み直す。
  let planRows = null, planBusy = false;

  // 余の使い道の候補を作る。
  //  ㋐ 定数+1で早番/遅番などに入れる（人手として数える。基本はこちら）
  //  ㋑ 研修で入れる（人数には数えない。定数を動かしたくないとき用）
  // いずれも「上位者が同じ時間帯に出勤している日」に限る＝そばで教えられる日。
  const planCandidates = () => {
    const pri2 = x => (POSITION_TYPES[x.positionType] || {}).priority || 9;
    const bandOf2 = (k) => isEarlyCategory(k) ? 'e' : (isLate(k) ? 'l' : null);
    const trainKeys = (AppState.shiftTypes || []).filter(t => t.isTraining).map(t => t.key);
    const base = checkViolations(AppState.shifts).length;
    const baseV = checkViolations(AppState.shifts);
    const bkS = JSON.parse(JSON.stringify(AppState.shifts));
    const bkD = JSON.parse(JSON.stringify(AppState.dailyRequirements || {}));
    const bkC = JSON.parse(JSON.stringify(AppState.dailyRequirementsCast || {}));
    const undo = () => {
      AppState.shifts = JSON.parse(JSON.stringify(bkS));
      AppState.dailyRequirements = JSON.parse(JSON.stringify(bkD));
      AppState.dailyRequirementsCast = JSON.parse(JSON.stringify(bkC));
    };
    const out = [];
    (AppState.staff || []).forEach(L => {
      const cast = getStaffDepartment(L) === 'cast';
      for (let d = 1; d <= days; d++) {
        if ((AppState.requests[L.id] || {})[d]) continue;                       // 希望は動かさない
        if (typeof getFixedShiftAt === 'function' && getFixedShiftAt(L.id, d)) continue;
        const v = cellOf(L.id, d);
        if (!(v === '余' || isPublicOff(v) || v === '有')) continue;            // 空いている日だけ
        // その日その時間帯に出勤している上位者
        const tutorAt = (bd) => (AppState.staff || []).find(x => {
          if (x.id === L.id || pri2(x) >= pri2(L)) return false;
          const vt = cellOf(x.id, d);
          // 研修中の人は、そばにいる人（教える側）にしない（🔒・④の有無にかかわらず。利用者の判断）
          return vt && isWork(vt) && !isTraining(vt) && bandOf2(vt) === bd;
        });
        // ㋐ 定数+1で入れる
        candidateShiftsFor(L, d).forEach(k => {
          const bd = bandOf2(k); if (!bd) return;
          const T = tutorAt(bd); if (!T) return;
          const store = cast ? (AppState.dailyRequirementsCast || (AppState.dailyRequirementsCast = {}))
                             : (AppState.dailyRequirements     || (AppState.dailyRequirements     = {}));
          const b0 = (cast ? (AppState.roleRequirementsCast || {}) : AppState.roleRequirements)[k] || 0;
          store[k] = store[k] || {};
          store[k][d] = (store[k][d] != null ? store[k][d] : b0) + 1;
          AppState.shifts[L.id][d] = k;
          const aV = checkViolations(AppState.shifts);
          undo();
          out.push({ kind: 'work', id: L.id, name: L.name, day: d, key: k, tutor: T.name, cast, guess: aV.length - base, sd: _diffOfLists(baseV, aV) });
        });
        // ㋑ 研修で入れる
        trainKeys.forEach(tk => {
          const bd = bandOf2(tk); if (!bd) return;
          const T = tutorAt(bd); if (!T) return;
          AppState.shifts[L.id][d] = tk;
          const aV = checkViolations(AppState.shifts);
          undo();
          out.push({ kind: 'train', id: L.id, name: L.name, day: d, key: tk, tutor: T.name, cast, guess: aV.length - base, sd: _diffOfLists(baseV, aV) });
        });
      }
    });
    out.sort((a, b) => _diffCmp(a.sd, b.sd) || (a.day - b.day));
    return out;
  };

  // 上位の候補を実際に組み直して、本当の結果で比べる。
  // 実測（同じデータを同じ条件で解いて結果が揃うか）で決めた設定:
  //   1本ずつ 12件/61秒、2本同時 12件/62秒、3本同時+90秒 11件/87秒、
  //   5本同時+120秒 18件/101秒（揃うが品質が大幅低下）。
  // → 3本同時・90秒が最良。1回90秒で3本ぶん終わるので、まず基準＋候補2件を
  //   出して、足りなければ「さらに探す」で3件ずつ足していく。
  const PLAN_PAR = 3, PLAN_TL = 90;
  let planQueue = null;

  const runPlanSearch = async (more) => {
    if (planBusy) return;
    if (!more || !planQueue) {
      const cands = planCandidates();
      if (!cands.length) { say('入れられる日が見つかりませんでした。指導役が同じ時間帯に出勤している日が必要です。', false); return; }
      // 基本は「定数+1で早番/遅番に入れる」。研修は定数を動かしたくないとき用。
      // 同じ人ばかりにならないよう1人2件までにする。
      const perPerson = {}, picked = [];
      const take = (arr, max) => {
        for (const c of arr) {
          if (picked.length >= max) break;
          if ((perPerson[c.id] || 0) >= 2) continue;
          if (picked.some(t => t.id === c.id && t.day === c.day)) continue;
          perPerson[c.id] = (perPerson[c.id] || 0) + 1;
          picked.push(c);
        }
      };
      take(cands.filter(c => c.kind === 'work'), 8);
      take(cands.filter(c => c.kind === 'train'), 11);
      take(cands, 11);
      planQueue = picked;
      planRows = null;
    }
    // 1回で回す本数。初回は基準を1本使うので候補は2件、以降は3件。
    const first = !planRows;
    const batch = planQueue.splice(0, first ? PLAN_PAR - 1 : PLAN_PAR);
    if (!batch.length) { say('これ以上の候補はありません。', true); render(); return; }

    if (!calcBegin('余の使い道の候補さがし')) { planQueue.unshift(...batch); return; }
    planBusy = true; busy(true);
    planProg = { done: 0, total: batch.length + (first ? 1 : 0), t0: Date.now() };
    const timer = setInterval(drawPlanProgress, 500);
    const baseFx   = JSON.parse(JSON.stringify(AppState.fixedShifts || {}));
    const baseDaily  = JSON.parse(JSON.stringify(AppState.dailyRequirements || {}));
    const baseDailyC = JSON.parse(JSON.stringify(AppState.dailyRequirementsCast || {}));
    const payload = (fx) => Object.assign(_milpPayload(), { fixedShifts: fx });
    const jobs = [];
    if (first) jobs.push({ kind: 'base', pl: payload(baseFx) });
    batch.forEach(c => {
      const fx = JSON.parse(JSON.stringify(baseFx));
      fx[c.id] = fx[c.id] || {}; fx[c.id][c.day] = c.key;
      const pl = payload(fx);
      if (c.kind === 'work') {   // 定数+1もいっしょに送る（研修は人数に数えないので不要）
        const store = JSON.parse(JSON.stringify(c.cast ? baseDailyC : baseDaily));
        const b0 = (c.cast ? (AppState.roleRequirementsCast || {}) : AppState.roleRequirements)[c.key] || 0;
        store[c.key] = store[c.key] || {};
        store[c.key][c.day] = (store[c.key][c.day] != null ? store[c.key][c.day] : b0) + 1;
        if (c.cast) pl.dailyRequirementsCast = store; else pl.dailyRequirements = store;
      }
      jobs.push({ kind: 'cand', c, pl });
    });
    const countSurIn = (sh) => {
      let n = 0; for (const id in (sh || {})) { const row = sh[id]; for (const d in row) if (row[d] === '余') n++; }
      return n;
    };
    try {
      const rs = await Promise.all(jobs.map(j =>
        milpTrial(j.pl, 0, PLAN_TL)
          .then(r => { planProg.done++; drawPlanProgress(); return { j, r }; })
          .catch(() => { planProg.done++; drawPlanProgress(); return null; })));
      const got = rs.filter(Boolean);
      const bRow = got.find(x => x.j.kind === 'base');
      if (bRow) planRows = { base: { n: bRow.r.violations.length, sc: scoreViolations(bRow.r.violations), v: bRow.r.violations, sur: countSurIn(bRow.r.shifts) }, rows: [] };
      if (!planRows) { const v0 = checkViolations(AppState.shifts);
        planRows = { base: { n: v0.length, sc: scoreViolations(v0), v: v0, sur: listSurplusCells().length }, rows: [] }; }
      got.filter(x => x.j.kind === 'cand').forEach(x =>
        planRows.rows.push(Object.assign({}, x.j.c, { n: x.r.violations.length, sc: scoreViolations(x.r.violations),
          compUp: compWorsened(planRows.base.v, x.r.violations).length > 0, sur: countSurIn(x.r.shifts) })));
      planRows.rows.sort((a, b2) => scoreCompare(a.sc, b2.sc) || (a.sur - b2.sur));
      planRows.left = planQueue.length;
      say(planRows.rows.length ? uiIcon('ok') + ' 比べ終わりました。下の一覧からお選びください。' : '組み直せる候補がありませんでした。', true);
    } catch (e) {
      say('計算に失敗しました: ' + escapeHtml(e.message), false);
    } finally {
      clearInterval(timer);
      calcEnd();
      planBusy = false; planProg = null; busy(false); render();
    }
  };

  // 進み具合のバー。計算中に画面が止まって見えるので、本数と経過秒を出す。
  let planProg = null;
  const drawPlanProgress = () => {
    const $b = modal.querySelector('#planProg');
    if (!$b || !planProg) return;
    const pct = Math.round(planProg.done / planProg.total * 100);
    const sec = Math.floor((Date.now() - planProg.t0) / 1000);
    $b.innerHTML = `<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
        <div style="flex:1;min-width:180px;height:10px;border-radius:999px;background:var(--surface-3);overflow:hidden">
          <div style="width:${pct}%;height:100%;background:var(--accent);transition:width .3s"></div>
        </div>
        <span class="hint">${planProg.done} / ${planProg.total} 本　経過 ${sec}秒</span>
      </div>
      <div class="hint" style="margin-top:4px">同時に計算しています。画面が止まって見えても動いています。</div>`;
  };

  // 研修で入れる: 人員にカウントされないので定数は動かさず、その人をその日に固定する
  const applyTrainReco = async (x) => {
    const st = AppState.staff.find(y => y.id === x.id); if (!st) return;
    busy(true);
    const r = await trySurplusChange(() => {
      AppState.fixedShifts[x.id] = AppState.fixedShifts[x.id] || {};
      AppState.fixedShifts[x.id][x.day] = x.key;
      AppState.shifts[x.id] = AppState.shifts[x.id] || {};
      AppState.shifts[x.id][x.day] = x.key;
    }, { adjust: false, confirm: askWorsen });
    busy(false);
    say(r.ok ? `${uiIcon(r.worsened ? 'soft' : 'ok')} ${escapeHtml(st.name)} ${x.day}日 を「${escapeHtml(shiftSym(x.key))}」で ${escapeHtml(x.tutor)}さんのそばに入れました（${r.message}）。${diffText(r)}`
             : `${uiIcon('undo')} ${escapeHtml(st.name)} ${x.day}日 の指定を取り消しました。${r.message}`, r.ok && !r.worsened);
    recoDirty = true; renderResultTable(); render();
  };

  const bind = () => {
    const $ = (id) => modal.querySelector('#' + id);
    $('surplusX').addEventListener('click', () => { modal._closePanel(); });

    if ($('planSearch')) $('planSearch').addEventListener('click', () => { planQueue = null; planRows = null; runPlanSearch(false); });
    if ($('planMore'))   $('planMore').addEventListener('click',   () => { runPlanSearch(true); });
    modal.querySelectorAll('[data-plan]').forEach(btn => btn.addEventListener('click', async () => {
      const x = planRows && planRows.rows[parseInt(btn.dataset.plan)];
      if (!x) return;
      if (!calcBegin('余の使い道の作り直し')) return;
      const histBase = captureChangeBase();   // 作り直しで変えた所を、元に戻すの履歴に積むため
      busy(true);
      say(`${escapeHtml(x.name)}さん ${x.day}日 を ${escapeHtml(shiftSym(x.key))} に固定して作り直しています…`, true, true);
      const bV0 = checkViolations(AppState.shifts);
      const bSc = scoreViolations(bV0);
      AppState.fixedShifts[x.id] = AppState.fixedShifts[x.id] || {};
      AppState.fixedShifts[x.id][x.day] = x.key;
      if (x.kind === 'work') {   // その日の必要人数を1人増やす
        const store = x.cast ? (AppState.dailyRequirementsCast || (AppState.dailyRequirementsCast = {}))
                             : (AppState.dailyRequirements     || (AppState.dailyRequirements     = {}));
        const b0 = (x.cast ? (AppState.roleRequirementsCast || {}) : AppState.roleRequirements)[x.key] || 0;
        store[x.key] = store[x.key] || {};
        store[x.key][x.day] = (store[x.key][x.day] != null ? store[x.key][x.day] : b0) + 1;
      }
      // 変更そのもの（固定と必要人数+1）を入れた直後の控え。計算中に利用者が入れた希望・
      // 必要人数・有給日数・スタッフは履歴に入れない（↩ で一緒に消えていた）
      const histMid = captureChangeBase();
      try {
        await optimizeScheduleMILP(null, { fastMode: true });
        // v269: 生成と同じく、作り直した表を総務の順番に入れ替える（①の設定が「入」のとき。エラーが1件でも増える入れ替えはしない）
        applySomuReorderAfterGenerate();
        AppState.violations = checkViolations(AppState.shifts);
        const aSc = scoreViolations(AppState.violations);
        // 作り直した結果が6連勤以上を増やすなら、元に戻す（⛔ で止める。戻すのは下の catch）。
        // ほかの所と同じ判定（新しくできた・伸びた・つながった、または本数が増えた）
        if (_diffOfLists(bV0, AppState.violations).compUp)
          throw new Error('作り直すと6連勤以上（コンプラ違反）になるため、元に戻しました');
        const sgn = _diffSign(_scoreDiff(bSc, aSc));
        // 元に戻すで、作り直し（表・🔒固定・必要人数+1）を一緒に戻せるようにする
        { const ch = changesOfChangeAndCalc(histBase, histMid); recordDeltaHistory(ch); noteEditList('余の解消', ch); }
        say(`${uiIcon(sgn <= 0 ? 'ok' : 'soft')} ${escapeHtml(_diffWords(_scoreDiff(bSc, aSc)))}。${escapeHtml(x.name)}さん ${x.day}日 を ${escapeHtml(x.tutor)}さんのそばに入れて作り直しました（余 ${listSurplusCells().length}コマ）。`, true);
      } catch (e) {
        // ⛔・中止・失敗のときは、作り直しで変えた所（固定・必要人数+1・計算で動いた表のマス）だけを戻す。
        // 丸ごと戻していたため、計算中に利用者が入れた日ごとの必要人数なども消えていた
        _applyChangeList(changesOfChangeAndCalc(histBase, histMid), 'undo');
        AppState.violations = checkViolations(AppState.shifts);
        say((/^cancel/.test(e.message || '') ? '中止しました。元に戻しました。' : '作り直しに失敗しました: ' + escapeHtml(e.message)), false);
      } finally { calcEnd(); }
      // 戻したあとも保存し直す（画面では🔒と必要人数+1が戻っても、保存データに残って読み直すと戻ってきた）
      saveToStorage();
      planRows = null; recoDirty = true;
      busy(false); renderResultTable(); render();
    }));

    // 👑 おすすめ: 選択欄にその内容を入れてから、同じ実行処理を呼ぶ
    modal.querySelectorAll('[data-reco]').forEach(btn => btn.addEventListener('click', () => {
      const x = (recoCache || [])[parseInt(btn.dataset.reco)];
      if (!x) return;
      // 入れ替わった直後・確認待ち・計算中は押しても何もしない（描き直すと「実行する／やめる」が消えていた）
      if (Date.now() < recoHoldUntil) return;
      if (pendingAsk) { say('先に「実行しますか？」に答えてください。', false); return; }
      if (typeof calcBusy === 'function' && calcBusy()) { calcBusyToast(); return; }
      // ボタンに書いてある人・日・内容と、実行する中身が同じかを確かめる
      const same = btn.dataset.rid === String(x.id) && btn.dataset.rday === String(x.day) &&
                   btn.dataset.rkind === x.kind && btn.dataset.rkey === String(x.key || '');
      // 一覧を作ったあとに表が変わっていたら、古い一覧のまま実行しない（手で直したマスを上書きしていた）
      if (!same || stateFp() !== recoFp || cellOf(x.id, x.day) !== '余') {
        // 🎓も古ければ、ここで一緒に探し直す（見張りがあとから別の知らせで上書きしないように）
        const pairToo = !!(pairRows && pairArgs && stateFp() !== pairFp);
        if (pairToo) { pairRows = findPairDays(pairArgs[0], pairArgs[1], pairArgs[2]); pairFp = stateFp(); }
        recoCache = null; recoHoldUntil = Date.now() + 2000; render();
        say(`${uiIcon('info')} 表が変わっていたので、おすすめ${pairToo ? 'とそばで教える日' : ''}を数え直しました。新しい一覧を確かめてから、もう一度お選びください。`, false);

        return;
      }
      if (x.kind === 'paid') { selPaid = { id: x.id, day: x.day }; render(); modal.querySelector('#paidGo').click(); }
      else if (x.kind === 'train') { applyTrainReco(x); }
      else { selWork = { id: x.id, day: x.day, key: x.key }; render(); const g = modal.querySelector('#workGo'); if (g) g.click(); }
    }));

    // 小さくして、裏のシフト表をしっかり見られるようにする
    $('surplusMin').addEventListener('click', () => {
      const body = $('surplusBody');
      const min = body.style.display !== 'none';
      body.style.display = min ? 'none' : '';
      $('surplusMin').textContent = min ? '▲' : '▁';
      $('surplusMin').title = min ? '元の大きさに戻す' : '小さくして表を見る';
      minimized = min;
    });

    // ヘッダーをつかんで動かす
    const head = $('surplusDrag');
    head.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) return;
      const r = modal.getBoundingClientRect();
      const ox = e.clientX - r.left, oy = e.clientY - r.top;
      const move = (ev) => {
        // 画面の外に出て、つかめなくなるのを防ぐ
        const x = Math.min(Math.max(0, ev.clientX - ox), window.innerWidth  - 120);
        const y = Math.min(Math.max(0, ev.clientY - oy), window.innerHeight - 60);
        modal.style.left = x + 'px'; modal.style.top = y + 'px';
        modal.style.right = 'auto';
        pos = { x, y };
      };
      const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });

    // 動かした位置・小さくした状態を、再描画のあとも保つ
    if (pos) { modal.style.left = pos.x + 'px'; modal.style.top = pos.y + 'px'; modal.style.right = 'auto'; }
    if (minimized) {
      $('surplusBody').style.display = 'none';
      $('surplusMin').textContent = '▲';
    }

    $('paidStaff').addEventListener('change', e => { selPaid.id = e.target.value; render(); });
    $('paidDay').addEventListener('change', e => { selPaid.day = e.target.value; refreshPreview(); });
    $('workStaff').addEventListener('change', e => { selWork.id = e.target.value; selWork.key = ''; render(); });
    $('workDay').addEventListener('change', e => { selWork.day = e.target.value; selWork.key = ''; render(); });
    if ($('workKey')) $('workKey').addEventListener('change', e => { selWork.key = e.target.value; refreshPreview(); });

    // 🎓 2人を一緒に入れる
    modal.querySelectorAll('input[data-tutor]').forEach(cb => cb.addEventListener('change', () => {
      const id = cb.dataset.tutor;
      if (cb.checked) { if (!selPair.tutors.includes(id)) selPair.tutors.push(id); }
      else selPair.tutors = selPair.tutors.filter(x => x !== id);
      pairRows = null; renderPairRows();
    }));
    if ($('pairB')) $('pairB').addEventListener('change', e => { selPair.b = e.target.value; pairRows = null; render(); });
    if ($('pairBand')) $('pairBand').addEventListener('change', e => { selPair.band = e.target.value; pairRows = null; renderPairRows(); });
    if ($('pairFind')) $('pairFind').addEventListener('click', () => {
      const t = selPair.tutors.filter(x => x !== selPair.b);
      if (!t.length) { say(uiIcon('soft') + ' 指導役の候補を1人以上えらんでください。', false); return; }
      const $r = modal.querySelector('#pairResult');
      if ($r) $r.innerHTML = '<span class="hint">入れられる日を調べています…</span>';
      setTimeout(() => { pairRows = findPairDays(t, selPair.b, selPair.band); pairFp = stateFp(); pairArgs = [t, selPair.b, selPair.band]; renderPairRows(); }, 30);
    });
    renderPairRows();

    $('paidGo').addEventListener('click', async () => {
      const id = selPaid.id, d = parseInt(selPaid.day);
      const s = AppState.staff.find(x => x.id === id); if (!s || !d) return;
      const cur = cellOf(id, d);
      if (cur === '有') { say(`${uiIcon('soft')} ${escapeHtml(s.name)} ${d}日 はすでに有給です。`, false); return; }
      busy(true);
      const r = await trySurplusChange(() => applyPaidSurplusChange(s, d),   // 有給の消化日数も1日増やす
        { adjust: false, confirm: askWorsen });
      busy(false);
      say(r.ok ? `${uiIcon(r.hadCritical ? 'must' : r.worsened ? 'soft' : 'ok')} ${escapeHtml(s.name)} ${d}日 を有給にしました（${r.message}）。有給日数は ${s.paidLeave}日 になりました。${diffText(r)}`
               : `${uiIcon('undo')} ${escapeHtml(s.name)} ${d}日 の有給を取り消しました。${r.message}`, r.ok && !r.worsened);
      recoDirty = true; renderResultTable(); render();
    });

    if (!$('workGo')) return;
    $('workGo').addEventListener('click', async () => {
      const id = selWork.id, d = parseInt(selWork.day), key = selWork.key;
      const s = AppState.staff.find(x => x.id === id); if (!s || !d || !key) return;
      busy(true);
      say('周りのつじつまを合わせています…', true, true);
      const cast = getStaffDepartment(s) === 'cast';
      const r = await trySurplusChange(() => {
        const store = cast ? (AppState.dailyRequirementsCast || (AppState.dailyRequirementsCast = {}))
                           : (AppState.dailyRequirements     || (AppState.dailyRequirements     = {}));
        const base = (cast ? (AppState.roleRequirementsCast || {}) : AppState.roleRequirements)[key] || 0;
        store[key] = store[key] || {};
        store[key][d] = (store[key][d] != null ? store[key][d] : base) + 1;   // その日だけ定数を+1
        AppState.fixedShifts[id] = AppState.fixedShifts[id] || {};
        AppState.fixedShifts[id][d] = key;                                     // その人をその日に固定
        AppState.shifts[id] = AppState.shifts[id] || {};
        AppState.shifts[id][d] = key;
      }, { adjust: true, k: 24, confirm: askWorsen, chooseAdjust: askAdjust, onAdjustTick: adjustTick });
      busy(false);
      say(r.ok ? `${uiIcon(r.hadCritical ? 'must' : r.worsened ? 'soft' : 'ok')} ${escapeHtml(s.name)} ${d}日 を「${escapeHtml(shiftSym(key))}」で出勤にしました（${r.message}）。その日の「${escapeHtml(shiftSym(key))}」の必要人数を1人増やしています。${diffText(r)}`
               : `${uiIcon('undo')} ${escapeHtml(s.name)} ${d}日 の「${escapeHtml(shiftSym(key))}」を取り消しました。${r.message}`, r.ok && !r.worsened);
      recoDirty = true; renderResultTable(); render();
    });
  };

  const pop = document.getElementById('surplusPopup');
  if (pop) pop.remove();          // 生成直後のポップアップが残っていたら閉じる
  document.body.appendChild(modal);
  render();
}

/* ===========================================
   まとめて固定（ドラッグで範囲選択して 固定 / 解除）
   Excel のように表の上をなぞって四角い範囲を選び、
   その中のマスをまとめて固定・解除する。
   =========================================== */

const RangeLock = {
  on: false,          // 範囲選択モードかどうか
  action: 'lock',     // 'lock' = 固定する / 'unlock' = 解除する
  dragging: false,
  anchor: null,       // ドラッグ開始位置 {row, day}

  // 表の中の「スタッフ行」を上から順に並べ、行番号を引けるようにする
  rowsOf() {
    const tbl = document.getElementById('resultTable') || document.querySelector('#panel-result table');
    if (!tbl) return [];
    return [...tbl.querySelectorAll('tbody tr')].filter(tr => tr.querySelector('td[data-sid]'));
  },
  posOf(td) {
    const tr = td.closest('tr');
    const rows = this.rowsOf();
    return { row: rows.indexOf(tr), day: parseInt(td.dataset.day) };
  },

  // いま選ばれている四角い範囲に印を付ける
  paint(cur) {
    const tbl = document.getElementById('resultTable') || document.querySelector('#panel-result table');
    if (!tbl) return;
    tbl.querySelectorAll('td.range-sel').forEach(td => td.classList.remove('range-sel'));
    if (!this.anchor || !cur) return;
    const r0 = Math.min(this.anchor.row, cur.row), r1 = Math.max(this.anchor.row, cur.row);
    const d0 = Math.min(this.anchor.day, cur.day), d1 = Math.max(this.anchor.day, cur.day);
    const rows = this.rowsOf();
    let n = 0;
    for (let r = r0; r <= r1; r++) {
      const tr = rows[r]; if (!tr) continue;
      tr.querySelectorAll('td[data-sid]').forEach(td => {
        const d = parseInt(td.dataset.day);
        if (d >= d0 && d <= d1) { td.classList.add('range-sel'); n++; }
      });
    }
    const $c = document.getElementById('rangeLockCount');
    if ($c) $c.textContent = `${n}マス選択中`;
  },

  // 選んだ範囲に固定／解除を適用する
  apply() {
    const tbl = document.getElementById('resultTable') || document.querySelector('#panel-result table');
    if (!tbl) return;
    const sel = [...tbl.querySelectorAll('td.range-sel')];
    if (!sel.length) return;
    if (typeof calcBusy === 'function' && calcBusy()) { calcBusyToast(); return; }
    if (typeof recordShiftHistory === 'function') recordShiftHistory();
    let n = 0;
    sel.forEach(td => {
      const sid = td.dataset.sid, d = parseInt(td.dataset.day);
      const val = (AppState.shifts[sid] || {})[d] || '';
      AppState.fixedShifts[sid] = AppState.fixedShifts[sid] || {};
      if (this.action === 'lock') {
        if (!val) return;                       // 中身が空のマスは固定しない
        AppState.fixedShifts[sid][d] = val;     // 中身に関係なく、いまの値をそのまま固定
        n++;
      } else {
        if (AppState.fixedShifts[sid][d] == null) return;
        delete AppState.fixedShifts[sid][d];
        n++;
      }
    });
    saveToStorage();
    const keep = this.on;
    renderResultTable();
    if (keep) this.enable(true);                // 再描画で消えたモードを戻す
    toast(this.action === 'lock' ? `${n}マスを固定しました（Ctrl+Zで戻せます）`
                                 : `${n}マスの固定を解除しました（Ctrl+Zで戻せます）`, 'success', 3000);
  },

  bar() {
    const old = document.getElementById('rangeLockBar');
    if (old) old.remove();
    const bar = document.createElement('div');
    bar.id = 'rangeLockBar';
    bar.innerHTML = `
      <b style="font-size:13px">まとめて固定</b>
      <button class="btn rl-mode ${this.action === 'lock' ? 'active' : ''}" data-rl="lock">${uiIcon('lock')}固定する</button>
      <button class="btn rl-mode ${this.action === 'unlock' ? 'active' : ''}" data-rl="unlock">${uiIcon('unlock')}解除する</button>
      <span class="hint" id="rangeLockCount">表の上をドラッグして範囲を選んでください</span>
      <button class="btn btn-primary" data-rl="close">終了</button>`;
    document.body.appendChild(bar);
    bar.querySelectorAll('[data-rl]').forEach(b => b.addEventListener('click', () => {
      const v = b.dataset.rl;
      if (v === 'close') { RangeLock.disable(); return; }
      RangeLock.action = v;
      bar.querySelectorAll('.rl-mode').forEach(x => x.classList.toggle('active', x.dataset.rl === v));
    }));
  },

  enable(silent) {
    const tbl = document.getElementById('resultTable') || document.querySelector('#panel-result table');
    if (!tbl) { toast('シフト表がありません', 'error'); return; }
    this.on = true;
    tbl.classList.add('range-select-mode');
    this.bar();
    const btn = document.getElementById('btnRangeLock');
    if (btn) { btn.textContent = 'まとめて固定を終了'; btn.classList.add('btn-primary'); }
    if (!silent) toast('表の上をドラッグして範囲を選んでください', 'info', 3500);
  },

  disable() {
    this.on = false; this.dragging = false; this.anchor = null;
    document.querySelectorAll('.range-select-mode').forEach(t => t.classList.remove('range-select-mode'));
    document.querySelectorAll('td.range-sel').forEach(td => td.classList.remove('range-sel'));
    const bar = document.getElementById('rangeLockBar'); if (bar) bar.remove();
    const btn = document.getElementById('btnRangeLock');
    if (btn) { btn.textContent = 'まとめて固定'; btn.classList.remove('btn-primary'); }
  },

  toggle() { this.on ? this.disable() : this.enable(); },
};

// マウス操作は document 側で1回だけ拾う（表は再描画されるため）
document.addEventListener('mousedown', (e) => {
  if (!RangeLock.on) return;
  const td = e.target.closest && e.target.closest('td[data-sid]');
  if (!td || !td.closest('.range-select-mode')) return;
  e.preventDefault();
  RangeLock.dragging = true;
  RangeLock.anchor = RangeLock.posOf(td);
  RangeLock.paint(RangeLock.anchor);
});
document.addEventListener('mouseover', (e) => {
  if (!RangeLock.on || !RangeLock.dragging) return;
  const td = e.target.closest && e.target.closest('td[data-sid]');
  if (!td || !td.closest('.range-select-mode')) return;
  RangeLock.paint(RangeLock.posOf(td));
});
document.addEventListener('mouseup', () => {
  if (!RangeLock.on || !RangeLock.dragging) return;
  RangeLock.dragging = false;
  RangeLock.apply();
});

/* ===========================================
   途中から作り直す（◯日以降だけ再生成）
   月の途中で予定が変わったとき、すでに配ったぶん（前半）は
   1マスも動かさず、指定日以降だけを作り直す。
   仕組みは「前日までを固定してから生成し直す」だけ。
   =========================================== */

function showPartialRegenModal() {
  if (!AppState.generated) { toast('シフトを生成してから実行してください', 'error'); return; }
  const days = getDaysInMonth(AppState.settings.targetMonth);
  const WD = ['日', '月', '火', '水', '木', '金', '土'];
  const wd = (d) => WD[getWeekday(AppState.settings.targetMonth, d)] || '';

  // 既定値: 今日が対象月なら今日、そうでなければ月の真ん中あたり
  const now = new Date();
  const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  let cut = (ym === AppState.settings.targetMonth) ? now.getDate() : Math.ceil(days / 2);
  cut = Math.min(Math.max(2, cut), days);

  // 固定される対象マスを数える（中身が空のマスは対象外）
  const countCells = (c) => {
    let n = 0;
    (AppState.staff || []).forEach(s => {
      for (let d = 1; d < c; d++) if (((AppState.shifts[s.id] || {})[d] || '')) n++;
    });
    return n;
  };

  const modal = document.createElement('div');
  modal.className = 'modal-overlay';
  modal.style.zIndex = 10050;

  const render = () => {
    modal.innerHTML = `
      <div class="modal-content" style="max-width:560px">
        <div class="modal-header">
          <h3 style="margin:0">途中から作り直す</h3>
          <button class="modal-close" id="prClose">✕</button>
        </div>
        <div class="modal-body" style="padding:18px 20px">
          <p class="hint" style="margin:0 0 14px">
            指定した日より前は<b>1マスも変えずにそのまま残し</b>、その日以降だけを作り直します。<br>
            月の途中で予定が変わったときに使ってください。
          </p>

          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px">
            <b style="font-size:15px">
              <input type="number" id="prDay" min="2" max="${days}" value="${cut}"
                     style="width:64px;font-size:18px;text-align:center;font-weight:700"/> 日
            </b>
            <span style="font-size:15px">（${wd(cut)}）<b>以降</b>を作り直す</span>
          </div>

          <div style="background:var(--surface-2);border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:14px;font-size:13px;line-height:1.8">
            ${uiIcon('lock')} <b>1日 〜 ${cut - 1}日</b>（${wd(cut - 1)}まで）の <b>${countCells(cut)}マス</b> をそのまま固定します<br>
            ${uiIcon('partial')} <b>${cut}日 〜 ${days}日</b> を作り直します
          </div>

          <p class="hint" style="margin:0 0 14px">
            月の公休数・有給日数・連勤は、<b>前半で消化したぶんを差し引いて計算</b>されます。
            前半で3日休んでいれば、後半は残り6日分で組み立てます。
          </p>

          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button id="prGoDeep" class="btn btn-primary">${uiIcon('gen-deep')}じっくり生成で作り直す（最大10分）</button>
            <button id="prGoFast" class="btn">${uiIcon('gen-fast')}1分生成で作り直す（最大60秒）</button>
            <button id="prCancel" class="btn">やめる</button>
          </div>
        </div>
      </div>`;
    bind();
    const _rc = modal.querySelector('#spApply');
    if (_rc) { const ev = new Event('change'); void ev; }
  };

  const bind = () => {
    const $ = (id) => modal.querySelector('#' + id);
    const close = () => modal.remove();
    $('prClose').addEventListener('click', close);
    $('prCancel').addEventListener('click', close);
    $('prDay').addEventListener('change', e => {
      let v = parseInt(e.target.value) || 2;
      cut = Math.min(Math.max(2, v), days);
      render();
    });
    const run = (opts) => {
      // 生成の入口と同じ条件（ここで止めないと、🔒をかけたあと生成が始まらずに戻すだけになる）
      if (!AppState.staff.length) { toast('スタッフを登録してください', 'error'); return; }
      if (!AppState.settings.targetMonth) { toast('対象年月を設定してください', 'error'); return; }
      // C11: 🔒をかける前に計算の鍵を取る。鍵を持たずに🔒と「◯日以前は数えない」を書いていたため、
      // 下の 300ms の間に1分生成・じっくり生成を押すと、前半の違反を隠したまま別の生成が走った。
      if (!calcBegin('生成')) return;
      // 中止・失敗したときは、前半の固定と「◯日以前は数えない」を元に戻す（固定だけ残っていた）
      const bkFixed = JSON.parse(JSON.stringify(AppState.fixedShifts || {}));
      const bkCut = AppState.settings.ignoreVioBeforeDay || 0;
      // A1: 作り直す前の表・🔒・「◯日以前は数えない」を1つの控えにし、生成のあと ↩ 1回で戻れるようにする
      const preGen = genHistorySnapshot();
      opts = Object.assign({}, opts, { preGen, onAbort: () => {
        AppState.fixedShifts = bkFixed;
        AppState.settings.ignoreVioBeforeDay = bkCut;
        AppState.violations = checkViolations(AppState.shifts);
        saveToStorage(); refreshAllUI();
        toast('作り直しをやめたので、前半の固定と「◯日以前は数えない」を元に戻しました', 'info', 6000);
      } });
      let handed = false;   // 生成へ渡せたか（渡せなければ鍵を返して元に戻す）
      try {
        const n = applyPartialLock(cut);
        close();
        toast(`1〜${cut - 1}日の ${n}マス を固定しました。${cut}日以降を作り直します…`, 'info', 4000);
        // 自動生成タブへ移動してから実行（進捗バーが見えるように）
        const gt = document.querySelector('.tab[data-tab="generate"]');
        if (gt) gt.click();
        setTimeout(() => {
          // 鍵を返してすぐに生成を呼ぶ（間に await を入れない）。runGenerate は最初の await より前で
          // calcBegin するので、鍵の空く間にほかの操作が入ることはない。
          calcEnd();
          if (typeof window._runGenerate === 'function') window._runGenerate(opts);
          else {
            toast('生成処理が見つかりません。ページを再読み込みしてください', 'error');
            try { opts.onAbort(); } catch (_) {}
          }
        }, 300);
        handed = true;
      } finally {
        if (!handed) { calcEnd(); try { opts.onAbort(); } catch (_) {} }
      }
    };
    $('prGoDeep').addEventListener('click', () => run({}));
    $('prGoFast').addEventListener('click', () => run({ fastMode: true }));
  };

  document.body.appendChild(modal);
  render();
  modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });
}

/** 1日〜(cut-1)日を、いまの表のとおりに固定する。戻り値=固定したマス数 */
// 履歴には積まない（作り直しの生成のあとに、作り直す前の控えを1つだけ積む。A1）
function applyPartialLock(cut) {
  let n = 0;
  (AppState.staff || []).forEach(s => {
    AppState.fixedShifts[s.id] = AppState.fixedShifts[s.id] || {};
    for (let d = 1; d < cut; d++) {
      const v = (AppState.shifts[s.id] || {})[d] || '';
      if (!v) continue;                       // 空のマスは固定しない
      AppState.fixedShifts[s.id][d] = v;      // 公休・有給・余・出勤すべてそのまま固定
      n++;
    }
  });
  // 確定済みの前半は、もう直せないのでエラーに数えない
  AppState.settings.ignoreVioBeforeDay = cut;
  AppState.violations = checkViolations(AppState.shifts);
  saveToStorage();
  return n;
}

/** 確定済み扱いをやめて、月全体をエラー集計に戻す */
function clearPartialIgnore() {
  AppState.settings.ignoreVioBeforeDay = 0;
  AppState.violations = checkViolations(AppState.shifts);
  saveToStorage();
  refreshAllUI();
  toast('月全体をエラー集計の対象に戻しました', 'info', 3000);
}

/** 「◯日以前は集計から除外中」の帯を、シフト表の上に出す */
function renderPartialIgnoreBanner() {
  const host = document.getElementById('partialIgnoreBar');
  if (!host) return;
  const cut = parseInt(AppState.settings.ignoreVioBeforeDay) || 0;
  if (!(cut > 1)) { host.style.display = 'none'; host.innerHTML = ''; return; }
  // 隠している件数を数える（除外しない状態で数え直して差を取る）
  const save = AppState.settings.ignoreVioBeforeDay;
  AppState.settings.ignoreVioBeforeDay = 0;
  let all = [];
  try { all = checkViolations(AppState.shifts); } catch (_) {}
  AppState.settings.ignoreVioBeforeDay = save;
  const hidden = all.filter(v => v.day > 0 && v.day < cut).length;
  host.style.display = 'block';
  host.style.cssText = 'display:block;margin:0 0 10px;padding:8px 12px;border-radius:8px;font-size:13px;line-height:1.7;'
    + 'background:color-mix(in srgb, var(--accent) 12%, var(--surface));border:1px solid color-mix(in srgb, var(--accent) 35%, transparent)';
  host.innerHTML = `${uiIcon('calendar')} <b>1日〜${cut - 1}日は確定済み</b>として、エラー集計から<b>${hidden}件</b>を除外しています`
    + `（もう直せないため）。<a href="#" id="pibClear" style="margin-left:6px">月全体を集計に戻す</a>`;
  const a = host.querySelector('#pibClear');
  if (a) a.addEventListener('click', e => { e.preventDefault(); if (calcBusy()) { calcBusyToast(); return; } clearPartialIgnore(); });
}

// ===== 必要人数のルール =====
// 日付を1つずつ入れる代わりに「条件」で必要人数を決める。
// 月が変わっても日付が自動で決まるので、毎月の手入力と入れ違いが無くなる。
const _WD_LABEL = ['日', '月', '火', '水', '木', '金', '土'];
const _SPECIAL_LABEL = { '': '指定なし', replacement: '入れ替え日', renewal: '新装日', delivery: '搬入日' };

function _reqRules() {
  if (!Array.isArray(AppState.settings.reqRules)) AppState.settings.reqRules = [];
  return AppState.settings.reqRules;
}

// そのルールが今月どの日に当たるかを、実際に計算して見せる
function _ruleHitDays(rule) {
  const days = getDaysInMonth(AppState.settings.targetMonth);
  const out = [];
  for (let d = 1; d <= days; d++) if (dayMatchesRule(rule, d)) out.push(d);
  return out;
}

function renderReqRules(hostId) {
  const $list = document.getElementById(hostId || 'reqRuleList');
  if (!$list) return;
  const rules = _reqRules();
  const keys = (typeof getWorkShiftKeys === 'function') ? getWorkShiftKeys() : [];
  if (!rules.length) {
    $list.innerHTML = '<p class="hint">まだルールがありません。「よく使うルールを入れる」を押すと、入れ替え日・搬入日・土日の分をまとめて作れます。</p>';
    return;
  }
  $list.innerHTML = rules.map((r, i) => {
    const w = r.when || {};
    const hit = _ruleHitDays(r);
    const hitTxt = hit.length
      ? hit.map(d => `${d}日`).join('・')
      : '<span style="color:var(--danger)">今月は当てはまる日がありません</span>';
    const wdBoxes = _WD_LABEL.map((lb, wd) =>
      `<label style="margin-right:8px;white-space:nowrap"><input type="checkbox" data-rr="wd" data-i="${i}" value="${wd}"
        ${(w.weekday || []).indexOf(wd) >= 0 ? 'checked' : ''}/> ${lb}</label>`).join('');
    const endBoxes = [0,1,2,3,4,5,6,7,8,9].map(n =>
      `<label style="margin-right:6px;white-space:nowrap"><input type="checkbox" data-rr="end" data-i="${i}" value="${n}"
        ${(w.dayEnds || []).indexOf(n) >= 0 ? 'checked' : ''}/> ${n}</label>`).join('');
    return `<div style="border:1px solid var(--border);border-radius:10px;padding:12px 14px;margin:10px 0;background:var(--surface-2)">
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px">
        <label style="white-space:nowrap"><input type="checkbox" data-rr="on" data-i="${i}" ${r.enabled === false ? '' : 'checked'}/> 使う</label>
        <input type="text" data-rr="name" data-i="${i}" value="${escapeHtml(r.name || '')}"
               placeholder="ルールの名前（例: 入れ替え日は遅番2人）" style="flex:1;min-width:220px"/>
        <button class="btn" data-rr="del" data-i="${i}" style="padding:4px 10px">削除</button>
      </div>
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:13px">
        <span>条件：</span>
        <select data-rr="sp" data-i="${i}">
          ${Object.keys(_SPECIAL_LABEL).map(k => `<option value="${k}" ${(w.special || '') === k ? 'selected' : ''}>${_SPECIAL_LABEL[k]}</option>`).join('')}
        </select>
        <span style="margin-left:6px">曜日:</span><span>${wdBoxes}</span>
      </div>
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:13px;margin-top:6px">
        <span>◯のつく日:</span><span>${endBoxes}</span>
        <span style="margin-left:6px">日付を直接:</span>
        <input type="text" data-rr="days" data-i="${i}" value="${escapeHtml((w.days || []).join(','))}" placeholder="例: 3,17" style="width:110px"/>
      </div>
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:13px;margin-top:8px">
        <span><b>その日の</b></span>
        <select data-rr="key" data-i="${i}">
          ${keys.map(k => `<option value="${escapeHtml(k)}" ${r.key === k ? 'selected' : ''}>${escapeHtml(shiftSym(k))}</option>`).join('')}
        </select>
        <span>を</span>
        <input type="number" data-rr="to" data-i="${i}" value="${escapeHtml(r.to != null ? r.to : 1)}" min="0" max="20" style="width:70px"/>
        <span>人にする</span>
      </div>
      <div class="hint" style="margin-top:8px">今月あてはまる日：${hitTxt}</div>
    </div>`;
  }).join('');

  // C4: 順番に確認して生成するの1ページ目（wzRules）で変えたら、①の欄も描き直す（古い値のまま残っていた）
  const rerender = () => { autoSave(); renderReqRules(hostId); if (hostId && hostId !== 'reqRuleList') renderReqRules(); recheckAfterRuleChange(); };
  $list.querySelectorAll('[data-rr]').forEach(el => {
    const i = parseInt(el.dataset.i), kind = el.dataset.rr, r = rules[i];
    if (!r) return;
    if (kind === 'del') { el.addEventListener('click', () => { rules.splice(i, 1); rerender(); }); return; }
    const ev = (el.tagName === 'SELECT' || el.type === 'checkbox') ? 'change' : 'change';
    el.addEventListener(ev, () => {
      r.when = r.when || {};
      if (kind === 'on')   r.enabled = el.checked;
      if (kind === 'name') r.name = el.value;
      if (kind === 'key')  r.key = el.value;
      if (kind === 'to')   r.to = Math.max(0, parseInt(el.value) || 0);
      if (kind === 'sp')   { if (el.value) r.when.special = el.value; else delete r.when.special; }
      if (kind === 'days') r.when.days = el.value.split(',').map(x => parseInt(x.trim())).filter(x => x > 0 && x <= 31);
      if (kind === 'wd' || kind === 'end') {
        const field = kind === 'wd' ? 'weekday' : 'dayEnds';
        const box = $list.querySelectorAll(`[data-rr="${kind}"][data-i="${i}"]`);
        r.when[field] = Array.from(box).filter(b => b.checked).map(b => parseInt(b.value));
      }
      rerender();
    });
  });
}

function setupReqRules() {
  const $add = document.getElementById('btnAddReqRule');
  const $pre = document.getElementById('btnReqRulePreset');
  if ($add) $add.addEventListener('click', () => {
    const keys = (typeof getWorkShiftKeys === 'function') ? getWorkShiftKeys() : ['早'];
    _reqRules().push({ id: 'r' + Date.now(), name: '', key: keys[0], to: 2, enabled: true, when: {} });
    autoSave(); renderReqRules(); recheckAfterRuleChange();
  });
  if ($pre) $pre.addEventListener('click', () => {
    const keys = (typeof getWorkShiftKeys === 'function') ? getWorkShiftKeys() : [];
    const late  = keys.find(k => k === '遅') || keys.find(k => isLate(k)) || keys[0];
    const early = keys.find(k => k === '早') || keys.find(k => isEarlyCategory(k)) || keys[0];
    const rules = _reqRules();
    const add = (name, key, to, when) => {
      if (rules.some(r => r.name === name)) return;
      rules.push({ id: 'r' + Date.now() + Math.random().toString(36).slice(2, 6), name, key, to, enabled: true, when });
    };
    add('入れ替え日は遅番を2人', late, 2, { special: 'replacement' });
    add('搬入日は遅番を2人',     late, 2, { special: 'delivery' });
    add('土日かつ2・8のつく日は早番を2人', early, 2, { weekday: [0, 6], dayEnds: [2, 8] });
    autoSave(); renderReqRules(); recheckAfterRuleChange();
    toast('よく使うルールを3つ追加しました。中身は自由に変えられます', 'info', 5000);
  });
  renderReqRules();
}

// ===== 余（あまり）の使い道を決める =====
// 出せる人日が必要人日より多いと、その差は「余」として捨てられる。
// 「余は全部使い切る」という現場の要望に応えるため、
//   ① 最適化に「どこに1人足すのが一番傷が浅いか」を選ばせ
//   ② その案を、指導役が同じ時間帯にいるかと一緒に並べ
//   ③ 人が選んだ分だけを必要人数に反映する
// 完全自動にしないのは、キャスト出勤日など「機械が知らない事情」があるため。
function _surplusOf() {
  const days = getDaysInMonth(AppState.settings.targetMonth);
  return getDepartmentGroups(AppState.staff).map(g => {
    const c = calcCapacity(g, days);
    return { key: g.key, label: g.label || g.key, surplus: c.surplus, required: c.required, avail: c.avail,
             forcedExcess: c.forcedExcess || 0, fxText: (typeof forcedExcessText === 'function') ? forcedExcessText(c) : '' };
  });
}

// その日その時間帯にいる指導役（副店長を先に、次にチーフ）
// shifts: どの表で見るか（省略時は本物の表）。余の使い道の試し計算では、試し計算の表を渡す
// （本物の表を見ていたため、まだ生成していないと指導役が誰もいないことになり、日付順になっていた）。
function _tutorsOn(day, band, shifts) {
  const rank = { viceManager: 0, chief: 1 };
  const SH = shifts || AppState.shifts;
  return (AppState.staff || [])
    .filter(s => rank[s.positionType] != null)
    .map(s => {
      const v = (SH[s.id] || {})[day] || '';
      const here = v && isWork(v) && (band === 'e' ? isEarlyCategory(v) : isLate(v));
      const canBe = (s.allowedShifts || []).some(k => (band === 'e' ? isEarlyCategory(k) : isLate(k)));
      return { s, v, here, canBe };
    })
    .filter(x => x.here)
    .sort((a, b) => rank[a.s.positionType] - rank[b.s.positionType]);
}

// 教わる人を決めて「指導役のいる日に、その人のぶん必要人数を1人増やす」候補を探す。
// いまの表で、その日の教わる人のマスによって3つに分ける（v242）。
//   (a) 'work' 出勤日に足す: その時間帯にもう出勤している日。必要人数を+1して、生成し直すと
//       余のある人がもう1人入る（＝余を使う）。教わる人の公休は変わらない。
//   (c) 'yo'   自分の余の日に足す: 教わる人がその日「余」。余は公休に数えないので公休は減らない。
//   (b) 'off'  休みの日に足す: 休み・空きの日。教わる人の出勤が増え、公休が減る。
// 1日1人の役（責任者・総務）を+1すると同じ時間帯に2人になるので、その日は同じ時間帯の
// ふつうのシフト（担当できるもの）で入れる。研修（研）は人数に数えないので使わない。
// 表が無い・別の月のときは (a) が分からないので、呼ぶ側で「まず一度生成して」と案内する。
const _isSoloKey = (k) => (typeof SOLO_SHIFT_KEYS !== 'undefined' && SOLO_SHIFT_KEYS.includes(k)) || /責|総務/.test(k || '');
function _trainingCandidates(learnerId, band, tutorIds) {
  const days = getDaysInMonth(AppState.settings.targetMonth);
  const L = AppState.staff.find(x => x.id === learnerId);
  if (!L) return [];
  const cast = getStaffDepartment(L) === 'cast';
  const store = cast ? (AppState.dailyRequirementsCast || {}) : (AppState.dailyRequirements || {});
  const g = getDepartmentGroups(AppState.staff).find(x => x.staff.some(y => y.id === L.id))
            || { reqs: AppState.roleRequirements, dailyReqs: AppState.dailyRequirements };
  const inBand = (k) => band === 'any' ? (isEarlyCategory(k) || isLate(k)) : (band === 'e' ? isEarlyCategory(k) : isLate(k));
  const myKeys = (L.allowedShifts || []).filter(k => inBand(k) && !isTraining(k) && isWork(k));
  const normKeys = myKeys.filter(k => !_isSoloKey(k));   // 1日1人の役でない、ふつうのシフト
  if (!myKeys.length) return [];
  const tutorSet = new Set((tutorIds || []).filter(id => id !== L.id));
  const maxC  = (typeof getMaxConsFor === 'function') ? getMaxConsFor(L) : (parseInt(AppState.settings.maxConsecutive) || 0);
  const prevC = (typeof getPrevMonthEnd === 'function') ? (getPrevMonthEnd(L).cons || 0) : 0;
  const bandKeysAll = (typeof getWorkShiftKeys === 'function' ? getWorkShiftKeys() : []).filter(k => inBand(k));
  const fixedOf = (d) => (AppState.fixedShifts[L.id] || {})[d] || '';
  const row0 = (AppState.shifts || {})[L.id] || {};
  const bandOf = (k) => isEarlyCategory(k) ? 'e' : 'l';
  const sameCat = (a, b) => (isEarlyCategory(a) && isEarlyCategory(b)) || (isLate(a) && isLate(b));

  const out = [];
  for (let d = 1; d <= days; d++) {
    const st = staffDayState(L, d);
    const already = fixedOf(d);
    const cur = row0[d] || '';
    // 分ける: いまの表のマスで決める
    let kind;
    if (cur && isWork(cur) && !isTraining(cur)) {
      if (!inBand(cur)) continue;                 // 別の時間帯に出勤している日は対象外
      kind = 'work';
    } else if (cur && isTraining(cur)) continue;  // 研修の日は外す
    else if (cur === '余') kind = 'yo';
    else if (!cur || isPublicOff(cur)) kind = 'off';
    else continue;                                // 有給など公休でない休みの日は外す（有給を消してしまうため）
    // 希望休・有給・🔒の日は外す。ただし、出勤日で🔒・希望が表と同じシフトの日（前に反映した分など）は残す
    if (st !== 'free') {
      const fixedSame = kind === 'work' && /^fixed:/.test(st) && st.slice(6) === cur;
      if (!fixedSame && !(already && kind === 'work')) continue;
    }
    const warn = [];
    if (d === 1 && prevC >= maxC && maxC > 0 && kind !== 'work') warn.push(`前月末から${prevC}連勤中のため、1日に入れると連勤超過になります`);
    const reduced = bandKeysAll.some(k2 => {
      const v = (store[k2] || {})[d];
      return v != null && v < ((g.reqs || {})[k2] || 0);
    });
    if (reduced) warn.push('この日は人数を減らす設定にしています（キャスト出勤日など）');
    // どのシフトで入れるか。出勤日は、いまのシフトがふつうのシフトならそのまま。
    // 1日1人の役なら、同じ時間帯のふつうのシフトにする（+1すると責任者・総務が2人になるため）。
    let keys, k, roleNote = '', blocked = '';
    // 日ごとに要るスキル（v264）: その日そのシフトに要るスキルを持たないシフトでは入れない
    const dayKeys = normKeys.filter(x => hasDaySkill(L, x, d));
    if (kind === 'work') {
      if (!_isSoloKey(cur)) { keys = dayKeys.indexOf(cur) >= 0 ? dayKeys : [cur].concat(dayKeys); k = cur; }
      else {
        keys = dayKeys.filter(x => sameCat(x, cur));
        if (!keys.length) keys = dayKeys.slice();
        k = keys[0] || '';
        if (!k) blocked = normKeys.length && !dayKeys.length
          ? `いまは「${shiftSym(cur)}」（1日1人の役）です。この日の同じ時間帯のシフトに要るスキルを持っていないので、この日には足せません`
          : `いまは「${shiftSym(cur)}」（1日1人の役）です。同じ時間帯のふつうのシフトを担当していないので、この日には足せません`;
      }
    } else {
      keys = dayKeys.slice();
      if (!keys.length) continue;                 // ふつうのシフトを担当していない（その日に要るスキルが無いときも）
      k = (already && keys.indexOf(already) >= 0) ? already : keys[0];
    }
    const confAt = (dd) => {
      if (dd < 1 || dd > days) return '';
      const fx = (typeof getFixedShiftAt === 'function') ? getFixedShiftAt(L.id, dd) : null;
      return fx || (AppState.requests[L.id] || {})[dd] || '';
    };
    const nm = (v) => isTraining(v) ? '研修' : v;
    const neighborWarn = (kk) => {
      if (kind === 'work' && sameCat(kk, cur)) return [];   // 時間帯が変わらないので前後のつながりも変わらない
      const w = [], pv = confAt(d - 1), nx = confAt(d + 1), n2 = confAt(d + 2), p2 = confAt(d - 2);
      if (AppState.settings.forbidLateEarly !== false) {
        if (isLate(kk) && nx && isWork(nx) && isEarlyCategory(nx))
          w.push(`翌日 ${d + 1}日 が「${nm(nx)}」の予定です。休みを挟まずに遅番→${isTraining(nx) ? '研修' : '早番'}になります`);
        if (isEarlyCategory(kk) && pv && isWork(pv) && isLate(pv))
          w.push(`前日 ${d - 1}日 が「${nm(pv)}」の予定です。休みを挟まずに遅番→早番になります`);
      }
      if (isLate(kk) && nx && isOff(nx) && n2 && isWork(n2) && isEarlyCategory(n2))
        w.push(`${d + 1}日が休みで ${d + 2}日 が「${nm(n2)}」のため、遅→休→早になります`);
      if (isEarlyCategory(kk) && pv && isOff(pv) && p2 && isWork(p2) && isLate(p2))
        w.push(`${d - 1}日が休みで ${d - 2}日 が「${nm(p2)}」のため、遅→休→早になります`);
      return w;
    };
    if (k && kind !== 'work') { const ok = keys.filter(kk => !neighborWarn(kk).length); if (ok.length && !already) k = ok[0]; }
    const w2 = k ? warn.concat(neighborWarn(k)) : warn;
    const okKeys = keys.filter(kk => neighborWarn(kk).length === 0);
    const need = k ? getDayReq(g.reqs, g.dailyReqs || {}, k, d) : 0;
    if (kind === 'work' && k && k !== cur)
      roleNote = `いまは「${shiftSym(cur)}」（1日1人の役）なので、「${shiftSym(k)}」にして「${shiftSym(k)}」を${need}→${need + 1}人にします。「${shiftSym(cur)}」には生成し直すと別の人が入ります`;
    out.push({
      d, k, keys, okKeys, from: need, to: need + 1, cast, kind, cur, roleNote, blocked,
      learnerId: L.id, learnerName: L.name, band: k ? bandOf(k) : bandOf(cur),
      tutorIds: Array.from(tutorSet),
      warn: w2, zeroed: reduced, already: !!(already && kind === 'work' ? already === k : already), neighborWarn,
      checked: !!already && !blocked,
    });
  }
  out.forEach(r => { r.tutorsHere = _tutorsHere(r); r.delta = r.blocked ? null : _measureSurplusPick(r); });
  return out;
}
// その日その時間帯に、いまの表で出勤している指導役（選んだ候補の中から）
function _tutorsHere(r, shifts) {
  const set = new Set(r.tutorIds || []);
  return _tutorsOn(r.d, r.band, shifts).filter(x => set.has(x.s.id));
}
// 3つの種類の見出し（並べる順もこの順）
const SP_KINDS = [
  { kind: 'work', head: '(a) 出勤日に足す（トレーニング・余を使う）',
    note: 'もう出勤している日に、その時間帯の必要人数を1人増やします。生成し直すと、余のある人がもう1人入ります。教わる人の公休は変わりません。' },
  { kind: 'yo', head: '(c) 自分の余の日に足す（公休は減りません）',
    note: '教わる人がその日「余」の日です。余は公休に数えないので、入れても公休は減りません。' },
  { kind: 'off', head: '(b) 休みの日に足す（公休が減ります）',
    note: '教わる人の休みの日に出勤を入れます。選んだ日数だけ、教わる人の公休が減ります。' },
];

// 「入れてみた前後」を比べる共通の物差し（optimizer.js の scoreViolations と同じ）。
// 良し悪しは scoreBetter（どの🚨も増えず、どれかが減る）、並べ替えは scoreCompare
// （① 6連勤以上 ② 人員不足 ③ 🚨 ④ 連勤の超過日数 ⑤ 公休の足りない日数 ⑥ 切り替えの超過回数（絶対のとき）⑦ 🟡）。
// 表示は件数と日数を分けて出す。
// compUp: 6連勤以上が新しくできた・伸びた・つながったか（compWorsened）。回数だけで
// 判定すると、6連勤を7連勤に伸ばす変更などを見逃すため、分かるときは渡す。
function _scoreDiff(before, after, compUp) {
  return { b: before, a: after, dn: after.count - before.count, before: before.count, after: after.count,
           compUp: !!compUp || after.comp > before.comp };
}
// 違反の一覧どうしから _scoreDiff を作る（⛔の判定まで含めて）
function _diffOfLists(bV, aV) {
  return _scoreDiff(scoreViolations(bV), scoreViolations(aV), compWorsened(bV, aV).length > 0);
}
// 良くなる: -1 / 変わらない: 0 / 悪くなる: 1 / 減るものと増えるものがある: 2
function _diffSign(d) {
  if (!d) return null;
  if (scoreBetter(d.a, d.b)) return -1;
  const up = scoreWorsened(d.a, d.b);
  if (!up.length) return 0;
  return scoreBetter(d.b, d.a) ? 1 : 2;
}
// 並べ替え用（良い順）。測れなかったもの(null)は最後
function _diffCmp(x, y) {
  if (!x || !y) return (x ? -1 : 0) + (y ? 1 : 0);
  // 6連勤以上ができる・伸びる案（必ず止められる案）は、いつも一番後ろ
  return ((x.compUp ? 1 : 0) - (y.compUp ? 1 : 0)) || scoreCompare(x.a, y.a);
}
// 画面に出す言い方。件数と連勤の超過日数を分けて出し、判定と食い違わないようにする
function _diffWords(d) {
  if (!d) return '';
  const b = d.b, a = d.a, ch = [];
  if (a.comp !== b.comp) ch.push(`6連勤以上 ${b.comp}→${a.comp}件`);
  // 🚨は⛔（6連勤以上）を除いた件数で出す（⛔は別に出す）
  if (a.must - a.comp !== b.must - b.comp) ch.push(`絶対 ${b.must - b.comp}→${a.must - a.comp}件`);
  if (a.over !== b.over) ch.push(`連勤の超過 ${b.over}→${a.over}日`);
  if ((a.offShort || 0) !== (b.offShort || 0)) ch.push(`公休の不足 ${b.offShort || 0}→${a.offShort || 0}日`);
  if ((a.bsOver || 0) !== (b.bsOver || 0)) ch.push(`切り替えの超過 ${b.bsOver || 0}→${a.bsOver || 0}回`);
  if (a.soft !== b.soft) ch.push(`できれば ${b.soft}→${a.soft}件`);
  const sg = _diffSign(d);
  const head = d.compUp ? 'コンプラ違反（6連勤以上）になります・伸びます'
             : sg < 0 ? '良くなります' : sg === 0 ? '変わりません'
             : sg === 1 ? '悪くなります' : '減るものと増えるものがあります';
  // 🚨の種類が入れ替わっただけ（件数は同じ）のときも分かるように、増えた種類を出す
  const up = scoreWorsened(a, b).filter(x => x.key !== 'comp' && x.key !== 'over' && x.key !== 'bsOver' && x.key !== 'offShort' && x.key !== 'soft')
    .map(x => `${(typeof VIOLATION_LABEL !== 'undefined' && VIOLATION_LABEL[x.key]) || x.key} +${x.to - x.from}`);
  if (sg === 2 && up.length) ch.push('増える「絶対」の違反: ' + up.join('・'));
  return ch.length ? `${head}（${ch.join('・')}）` : head;
}

function _spMark(r) {
  if (r.sd && r.sd.compUp) return uiIcon('crit');   // 6連勤以上になる・伸びる（コンプラ違反）
  const sg = _diffSign(r.sd);
  if (sg === 0) return uiIcon('check');
  if (sg > 0)   return uiIcon('soft');
  if (sg < 0)   return uiIcon('ok');
  return (r.warn && r.warn.length) ? uiIcon('soft') : uiIcon('check');
}
function _spDeltaTag(r) {
  if (!r.sd) return '';
  const sg = _diffSign(r.sd);
  const col = sg > 0 ? 'var(--danger)' : (sg < 0 ? 'var(--success)' : 'var(--text-dim)');
  return `<span style="margin-left:8px;font-size:12px;color:${col}">（${_diffWords(r.sd)}）</span>`;
}

// 出勤日（kind 'work'）は、必要人数を+1した枠が作り直す前は空いているのが当たり前なので、
// その日のその枠（足すシフトと、1日1人の役から外したシフト）の人員不足は前後とも数えない
// （数えると、どの出勤日も「悪くなります（🚨 +1）」に見えていた）。生成し直すと余のある人が入る。
function _spDropOwnSlot(r, list) {
  if (r.kind !== 'work') return list;
  const esc = (k) => String(k).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const own = [r.k, r.cur].filter(Boolean);
  const pats = own.map(k => new RegExp(`日 (キャスト )?${esc(k)} が`));
  // v258: 文には表示用の記号が入るので、違反の role（key）で見分ける。role が無い（前の版の）違反だけ文で見る
  return list.filter(v => !(v.type === 'understaff' && v.day === r.d &&
    (v.role != null ? own.indexOf(v.role) >= 0 : pats.some(p => p.test(v.message || '')))));
}
function _measureSurplusPick(r) {
  if (typeof checkViolations !== 'function' || !AppState.shifts) return null;
  try {
    const baseV = checkViolations(AppState.shifts);
    const row  = AppState.shifts[r.learnerId];
    if (!row) return null;
    const store = r.cast ? (AppState.dailyRequirementsCast || (AppState.dailyRequirementsCast = {}))
                         : (AppState.dailyRequirements || (AppState.dailyRequirements = {}));
    const hadKey = Object.prototype.hasOwnProperty.call(store, r.k);
    store[r.k] = store[r.k] || {};
    const hadShift = row[r.d], hadReq = store[r.k][r.d];
    row[r.d] = r.k; store[r.k][r.d] = r.to;
    let nowV;
    try { nowV = checkViolations(AppState.shifts); }
    finally {
      row[r.d] = hadShift;
      if (hadReq === undefined) delete store[r.k][r.d]; else store[r.k][r.d] = hadReq;
      if (!hadKey && !Object.keys(store[r.k]).length) delete store[r.k];
    }
    r.sd = _diffOfLists(_spDropOwnSlot(r, baseV), _spDropOwnSlot(r, nowV));
    return r.sd.dn;
  } catch (e) { r.sd = null; return null; }
}

// 選んだ日を入れたら連勤がどうなるかを、その場で数える。
// 「確実に出勤」と決まっている日（固定・出勤希望）＋いま選んでいる日 だけを並べ、
// 休み希望と未定の日は連勤を切るものとして扱う（＝いちばん甘く見積もる）。
// それでも上限を超えるなら、生成しても必ず連勤超過になる。
function _consCheckForPick(learnerId, pickedDays) {
  const s = AppState.staff.find(x => x.id === learnerId);
  if (!s) return null;
  const mc = (typeof getMaxConsFor === 'function') ? getMaxConsFor(s) : (parseInt(AppState.settings.maxConsecutive) || 0);
  if (!(mc >= 1)) return null;
  const prev = (typeof getPrevMonthEnd === 'function') ? (getPrevMonthEnd(s).cons || 0) : 0;
  const days = getDaysInMonth(AppState.settings.targetMonth);
  const pick = new Set(pickedDays);
  const out = [];
  let run = 0, from = 0;
  for (let d = 1; d <= days + 1; d++) {
    let working = false;
    if (d <= days) {
      if (pick.has(d)) working = true;
      else {
        const rq = (AppState.requests[s.id] || {})[d];
        const fx = (typeof getFixedShiftAt === 'function') ? getFixedShiftAt(s.id, d) : null;
        const v = fx || rq || '';
        working = !!(v && isWork(v) && !isTraining(v));
      }
    }
    if (working) { if (!run) from = d; run++; continue; }
    if (run) {
      const total = (from === 1) ? run + prev : run;
      if (total > mc) out.push({ from, to: d - 1, total, over: total - mc, withPrev: from === 1 && prev > 0, prev });
      run = 0;
    }
  }
  return { max: mc, runs: out };
}

function showSurplusPlanModal() {
  if (!AppState.staff.length || !AppState.settings.targetMonth) {
    toast('スタッフと対象年月を設定してください', 'error'); return;
  }
  const days = getDaysInMonth(AppState.settings.targetMonth);
  const WD = ['日', '月', '火', '水', '木', '金', '土'];
  const [_y, _m] = String(AppState.settings.targetMonth).split('-').map(Number);
  const wdOf = (d) => WD[new Date(_y, _m - 1, d).getDay()];
  const caps = _surplusOf();
  let rows = null;
  // 教育モードの選択内容
  const rank = { viceManager: 0, chief: 1 };
  let sel = {
    learner: '',
    band: 'l',
    tutors: (AppState.staff || []).filter(x => rank[x.positionType] != null).map(x => x.id),
    pinTutor: false,
  };
  // 試し計算（🧪 試しに作って確かめる）の結果と、計算中かどうか
  let trial = null, trialRunning = false, trialStopped = false, noTable = false;

  const modal = document.createElement('div');
  modal.style.cssText = 'position:fixed;inset:0;background:var(--scrim);display:flex;align-items:center;justify-content:center;z-index:9999;padding:16px';
  // 🎓「この日に入れる」の候補は、いまの表から作る。開いたまま表が変わったら数え直し、
  // 古い候補のまま反映しない（候補の日がもう入れられない日になっていることがある）。
  let rowsFp = '', rowsLearner = false;
  const fpNow = () => contentFingerprint();
  const kindOrder = { work: 0, yo: 1, off: 2 };
  const learnerGroup = () => getDepartmentGroups(AppState.staff).find(g => g.staff.some(s => s.id === sel.learner));
  const learnerCap = () => { const g = learnerGroup(); return g ? caps.find(c => c.key === g.key) : null; };
  const recountLearner = (why) => {
    noTable = genTableState() === 'none';
    rows = noTable ? [] : _trainingCandidates(sel.learner, sel.band, sel.tutors);
    // (a) 出勤日 → (c) 自分の余の日 → (b) 休みの日。その中では、指導役のいる日・結果の良い日・日付の順
    rows.sort((a, b) => (kindOrder[a.kind] - kindOrder[b.kind])
      || ((b.tutorsHere.length ? 1 : 0) - (a.tutorsHere.length ? 1 : 0))
      || (a.blocked ? 1 : 0) - (b.blocked ? 1 : 0)
      || _diffCmp(a.sd, b.sd) || (a.d - b.d));
    rowsFp = fpNow(); rowsLearner = true;
    render();
    if (why) toast('表が変わったので、入れられる日を数え直しました。選び直してください', 'warning', 6000);
  };
  const fpTimer2 = setInterval(() => {
    if (!modal.isConnected) { clearInterval(fpTimer2); return; }
    if (typeof calcBusy === 'function' && calcBusy()) return;
    if (rowsLearner && rows && sel.learner && fpNow() !== rowsFp) recountLearner(true);
  }, 800);

  // 選んだ日を、渡した入れ物（本物の AppState か、試し計算用の写し）に書き込む。
  // 必要人数を+1し、教わる人をその日そのシフトに🔒。指導役も🔒するなら、その日その時間帯に
  // いまの表で出勤している指導役（🔒が無い人の先頭）を、いまのシフトのまま🔒する。
  const writePicks = (pick, T) => {
    pick.forEach(r => {
      const key = r.cast ? 'dailyRequirementsCast' : 'dailyRequirements';
      T[key] = T[key] || {};
      T[key][r.k] = T[key][r.k] || {};
      T[key][r.k][r.d] = r.to;
      T.fixedShifts[r.learnerId] = T.fixedShifts[r.learnerId] || {};
      T.fixedShifts[r.learnerId][r.d] = r.k;
      const t = sel.pinTutor ? _pinTutorOf(r, T.fixedShifts) : null;
      if (t) { T.fixedShifts[t.s.id] = T.fixedShifts[t.s.id] || {}; T.fixedShifts[t.s.id][r.d] = t.v; }
    });
  };
  const _pinTutorOf = (r, FX) => (r.tutorsHere || []).find(t => {
    const f = ((FX || AppState.fixedShifts)[t.s.id] || {})[r.d];
    return !f || f === t.v;
  }) || null;
  const pickedRows = () => rows ? rows.filter(r => r.checked && !r.blocked) : [];
  const pickKey = () => JSON.stringify([pickedRows().map(r => [r.d, r.k]), sel.pinTutor, sel.learner]);

  const kindTag = (r) => {
    if (r.kind !== 'work' || !r.sd) return _spDeltaTag(r);
    const sg = _diffSign(r.sd);
    const regen = '生成し直すと、余のある人が入ります';
    if (sg === 0) return `<span style="margin-left:8px;font-size:12px;color:var(--success)">（${regen}）</span>`;
    const col = sg > 0 ? 'var(--danger)' : (sg < 0 ? 'var(--success)' : 'var(--text-dim)');
    return `<span style="margin-left:8px;font-size:12px;color:var(--success)">（${regen}）</span>`
         + `<div style="font-size:12px;color:${col}">ほかに: ${_diffWords(r.sd)}</div>`;
  };
  const rowHtml = (r, i) => {
    const tu = r.tutorsHere || [];
    const pinT = sel.pinTutor ? _pinTutorOf(r) : null;
    const curTxt = r.kind === 'work' ? `いま「${escapeHtml(shiftSym(r.cur))}」` : r.kind === 'yo' ? 'いま「余」' : `いま「${escapeHtml(r.cur ? shiftSym(r.cur) : '空き')}」`;
    return `
      <div style="border-bottom:1px solid var(--border);padding:8px 10px;${r.checked && !r.blocked ? 'background:color-mix(in srgb, var(--accent) 8%, transparent)' : ''}" data-sprow="${i}">
        <label style="display:flex;gap:10px;align-items:flex-start;cursor:${r.blocked ? 'not-allowed' : 'pointer'}">
          <input type="checkbox" data-sp="${i}" ${r.checked && !r.blocked ? 'checked' : ''} ${r.blocked ? 'disabled' : ''} style="margin-top:3px"/>
          <span style="flex:1">
            <b>${r.blocked ? uiIcon('close') : _spMark(r)} ${r.d}日(${wdOf(r.d)})</b>
            <span class="hint" style="margin-left:6px">${curTxt}</span>
            ${r.blocked ? '' : kindTag(r)}
            ${r.blocked ? '' : `<div style="margin-top:2px">${r.keys && r.keys.length > 1
                ? `<select data-spk="${i}">${r.keys.map(k => `<option value="${escapeHtml(k)}" ${r.k === k ? 'selected' : ''}>${escapeHtml(shiftSym(k))}${(r.okKeys && r.okKeys.indexOf(k) >= 0) ? ' ◯' : ''}</option>`).join('')}</select>`
                : `<b>${escapeHtml(shiftSym(r.k))}</b>`}
              <span style="margin-left:6px">で入れ、「${escapeHtml(shiftSym(r.k))}」を ${r.from}人 → ${r.to}人</span>
              ${r.already ? '<span class="hint" style="margin-left:6px">（設定済み）</span>' : ''}</div>`}
            <div class="hint" style="margin-top:2px">
              ${r.blocked ? `<span style="color:var(--danger)">${escapeHtml(r.blocked)}</span><br>` : ''}
              ${r.roleNote ? `${escapeHtml(r.roleNote)}<br>` : ''}
              ${tu.length
                ? '指導役（いまの表で同じ時間帯）: ' + tu.map(t => `${escapeHtml(t.s.name)}（${escapeHtml(shiftSym(t.v))}）`).join('・')
                : '<span style="color:var(--danger)">' + uiIcon('soft') + ' この時間帯に指導役がいません（いまの表）</span>'}
              ${pinT ? `<br>${uiIcon('lock')} ${escapeHtml(pinT.s.name)}さんを「${escapeHtml(shiftSym(pinT.v))}」で固定します` : ''}
              ${(r.warn || []).map(w => `<br><span style="color:var(--danger)">${uiIcon('soft')} ${escapeHtml(w)}</span>`).join('')}
            </div>
          </span>
        </label>
      </div>`;
  };

  // 選んだ日数と余のつり合い（教わる人を選んだとき）
  const restText = () => {
    const P = pickedRows();
    const n = P.length, na = P.filter(r => r.kind === 'work').length, nc = P.filter(r => r.kind === 'yo').length, nb = P.filter(r => r.kind === 'off').length;
    const c = learnerCap(); const t = c ? Math.max(0, c.surplus) : 0;
    let h = `余り ${t}人日 ／ 選んだ日 <b>${n}日</b>（出勤日 ${na}・自分の余 ${nc}・休みの日 ${nb}）`
          + ` → 生成し直したあとの余の見込み <b>${Math.max(0, t - n)}人日</b>`;
    if (nb) h += `<br><span style="color:var(--danger)">${uiIcon('soft')} 休みの日を ${nb}日 選んでいます。教わる人の公休が ${nb}日 減ります。</span>`;
    if (n > t) h += `<br><span style="color:var(--danger)"><b>${uiIcon('soft')} 余りより ${n - t}日 多く選んでいます。</b>人が足りない日が出るか、ほかの人の公休が減ります。</span>`;
    return h;
  };
  const trialHtml = () => {
    if (trialRunning) return `<div class="hint">試しに作っています（1分生成と同じ計算。本物の表は変えません）…
      <button id="spTrialStop" class="btn" style="margin-left:8px">${uiIcon('stop')}中止</button></div>`;
    if (!trial) return '';
    const stale = trial.fp !== fpNow() || trial.key !== pickKey();
    const d = trial.diff, sg = _diffSign(d);
    const mustUp = scoreWorsened(d.a, d.b).filter(x => x.key !== 'soft');
    const td = (a, b) => `<td style="padding:3px 8px">${a}</td><td style="padding:3px 8px">${b}</td>`;
    return `<div style="border:1px solid var(--border);border-radius:8px;padding:8px 10px">
      <div style="font-weight:700;margin-bottom:4px">試しに作った結果（${trial.n}日を選んだ場合・本物の表は変えていません）</div>
      ${stale ? '<div style="color:var(--danger)">' + uiIcon('soft') + ' 選び方か表が変わったので、この結果は古くなっています。もう一度押してください。</div>' : ''}
      <table style="border-collapse:collapse;font-size:13px">
        <tr><th></th><th style="padding:3px 8px">いまの表</th><th style="padding:3px 8px">試しに作った表</th></tr>
        <tr><td style="padding:3px 8px">表の「余」のマス（この部門）</td>${td(trial.yo0 + '人日', '<b>' + trial.yo1 + '人日</b>')}</tr>
        <tr><td style="padding:3px 8px">${escapeHtml(trial.name)}さんの公休</td>${td(trial.off0 + '日', '<b>' + trial.off1 + '日</b>')}</tr>
        <tr><td style="padding:3px 8px">選んだ日に入った</td>${td('―', trial.placed + '/' + trial.n + '日')}</tr>
        <tr><td style="padding:3px 8px">選んだ日に指導役がいた</td>${td(trial.tut0 + '/' + trial.n + '日', trial.tut1 + '/' + trial.n + '日')}</tr>
        <tr><td style="padding:3px 8px">${uiIcon('crit')} 6連勤以上</td>${td(d.b.comp + '件', d.a.comp + '件')}</tr>
        <tr><td style="padding:3px 8px">${uiIcon('must')} 絶対（6連勤以上を除く）</td>${td((d.b.must - d.b.comp) + '件', (d.a.must - d.a.comp) + '件')}</tr>
        <tr><td style="padding:3px 8px">${uiIcon('soft')} できれば</td>${td(d.b.soft + '件', d.a.soft + '件')}</tr>
      </table>
      <div style="margin-top:4px;color:${mustUp.length || d.compUp ? 'var(--danger)' : 'inherit'}">${_diffWords(d)}</div>
      ${mustUp.length || d.compUp ? '<div style="color:var(--danger)"><b>' + uiIcon('must') + ' 「絶対」の違反が増えます。</b>選ぶ日を減らすか、別の日にしてください。</div>' : ''}
      <div class="hint">生成は1回ごとに少し変わります。実際に生成し直した結果とは少し違うことがあります。</div>
    </div>`;
  };

  const render = () => {
    const capTxt = caps.map(c => c.surplus > 0
      ? `${caps.length > 1 ? '【' + c.label + '】' : ''}必要 ${c.required}人日 ／ 出せる ${c.avail}人日 → <b style="color:var(--link)">余り ${c.surplus}人日</b>`
      : `${caps.length > 1 ? '【' + c.label + '】' : ''}余りはありません（${c.surplus < 0 ? (-c.surplus) + '人日 不足' : 'ちょうど'}）`).join('<br>')
      // 必要人数を超えて希望・固定で決まっている出勤も、必要人日に入れている（v263）
      + caps.filter(c => c.forcedExcess > 0).map(c => `<br><span class="hint">${caps.length > 1 ? '【' + escapeHtml(c.label) + '】' : ''}必要人日には、必要人数を超えて希望・固定で決まっている出勤 ${c.forcedExcess}人日（${escapeHtml(c.fxText)}）を含みます</span>`).join('');
    const staffOpt = (AppState.staff || []).map(x =>
      `<option value="${x.id}" ${sel.learner === x.id ? 'selected' : ''}>${escapeHtml(x.name)}</option>`).join('');
    const tutorBox = (AppState.staff || []).filter(x => rank[x.positionType] != null)
      .sort((a, b) => rank[a.positionType] - rank[b.positionType])
      .map(x => `<label style="margin-right:10px;white-space:nowrap">
          <input type="checkbox" data-tu="${x.id}" ${sel.tutors.indexOf(x.id) >= 0 ? 'checked' : ''}/>
          ${escapeHtml(x.name)}<span class="hint">(${x.positionType === 'viceManager' ? '副店長' : 'チーフ'})</span></label>`).join('');
    const tst = genTableState();
    const tableNote = !sel.learner ? ''
      : tst === 'none' ? `<div id="spNoTable" style="margin-top:8px;padding:8px 10px;border-radius:8px;background:color-mix(in srgb, var(--danger) 12%, var(--surface))">
          ${uiIcon('soft')} この月の表をまだ作っていないので、教わる人がどの日に出勤するか（(a) 出勤日）が分かりません。<b>まず一度生成してから使ってください。</b></div>`
      : tst === 'stale' ? `<div id="spStale" style="margin-top:8px;padding:8px 10px;border-radius:8px;background:color-mix(in srgb, var(--warning) 16%, var(--surface))">
          ${uiIcon('soft')} 表を作ったあとに、希望や設定（必要人数・担当など）を変えています。いまの表で出勤日・休みの日を分けていますが、
          古い表なので、<b>生成し直してから使うと確かです。</b></div>` : '';
    const picker = `<div style="border:1px solid var(--border);border-radius:10px;padding:12px 14px;margin-bottom:10px">
      <div style="font-weight:700;margin-bottom:6px">教える相手を決めて入れる（トレーニング）</div>
      <div class="hint" style="margin-bottom:8px">
        余った人日を使って、<b>教わる人を指導役のいる日に入れます</b>。いまの表で、教わる人が
        <b>(a) もう出勤している日</b>・<b>(c) 自分の余の日</b>・<b>(b) 休みの日</b> に分けて出します。
        (a) は必要人数を1人増やすので、生成し直すと余のある人がもう1人入ります（教わる人の公休は変わりません）。
        研修（研）ではなく、人数に数えるふつうのシフトで入れます。
      </div>
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:13px">
        <span>教わる人:</span>
        <select id="spLearner"><option value="">（選ばない＝機械に任せる）</option>${staffOpt}</select>
        <span style="margin-left:6px">時間帯:</span>
        <select id="spBand">
          <option value="l" ${sel.band === 'l' ? 'selected' : ''}>遅番帯</option>
          <option value="e" ${sel.band === 'e' ? 'selected' : ''}>早番帯</option>
          <option value="any" ${sel.band === 'any' ? 'selected' : ''}>どちらでも</option>
        </select>
      </div>
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;font-size:13px;margin-top:8px">
        <span>指導役の候補:</span>${tutorBox || '<span class="hint">副店長・チーフが登録されていません</span>'}
      </div>
      <label style="display:block;font-size:13px;margin-top:6px">
        <input type="checkbox" id="spPinTutor" ${sel.pinTutor ? 'checked' : ''}/>
        その日の指導役も固定する（生成し直すと指導役が動いて、いなくなることがあるため）</label>
      ${tableNote}
    </div>`;
    let list;
    if (rows === null) {
      list = `${picker}<div class="hint" style="padding:10px 0">
           <b>教わる人を選んで「候補を出す」</b>を押すと、入れられる日が全部出ます（すぐ出ます）。<br>
           選ばずに押した場合は、最適化に一番傷が浅い場所を計算させます（1分ほどかかります）。</div>`;
    } else if (rows.length === 0) {
      list = `${picker}<div class="hint" style="padding:10px 0">${noTable
        ? '表が無いので、候補を出せません。まず一度生成してください。'
        : '入れられる日が見つかりませんでした。時間帯や担当シフトをご確認ください。'}</div>`;
    } else if (rowsLearner) {
      list = picker + `<div style="max-height:44vh;overflow:auto;border:1px solid var(--border);border-radius:8px;padding:6px">`
        + SP_KINDS.map(K => {
            const idx = rows.map((r, i) => r.kind === K.kind ? i : -1).filter(i => i >= 0);
            if (!idx.length) return '';
            return `<div data-spkind="${K.kind}" style="margin:6px 0 2px;padding:6px 8px;border-radius:6px;background:var(--surface-2)">
                <b style="${K.kind === 'off' ? 'color:var(--danger)' : ''}">${K.head}</b>（${idx.length}日）
                <div class="hint">${K.note}</div></div>` + idx.map(i => rowHtml(rows[i], i)).join('');
          }).join('') + '</div>';
    } else {
      list = `${picker}<div style="max-height:44vh;overflow:auto;border:1px solid var(--border);border-radius:8px;padding:6px">` + rows.map((r, i) => `
          <div style="border-bottom:1px solid var(--border);padding:8px 10px;${r.checked ? 'background:color-mix(in srgb, var(--accent) 8%, transparent)' : ''}">
            <label style="display:flex;gap:10px;align-items:flex-start;cursor:pointer">
              <input type="checkbox" data-sp="${i}" ${r.checked ? 'checked' : ''} style="margin-top:3px"/>
              <span style="flex:1">
                <b>${_spMark(r)} ${r.d}日(${wdOf(r.d)})</b>${_spDeltaTag(r)}
                <span style="margin-left:8px">${r.from}人 → ${r.to}人</span>
                <span style="margin-left:8px"><b>${escapeHtml(shiftSym(r.k))}</b></span>
                <div class="hint" style="margin-top:2px">
                  ${(r.tutors && r.tutors.length) ? '指導役: ' + r.tutors.map(t => escapeHtml(t.s.name)).join('・') : ''}
                </div>
              </span>
            </label>
          </div>`).join('') + '</div>';
    }
    const picked = rows ? rows.filter(r => r.checked && !r.blocked).length : 0;
    const total = caps.reduce((a, c) => a + Math.max(0, c.surplus), 0);
    const found = rows ? rows.reduce((a, r) => a + (r.to - r.from), 0) : 0;
    const isTrain = !!(rows && rows.length && rowsLearner);
    const restTxt = (rows && rows.length)
      ? (isTrain
          ? `<div id="spRest" style="margin-top:8px;line-height:1.7">${restText()}</div>`
          : (found >= total
              ? `<div class="hint" style="margin-top:8px">全部チェックすると余はゼロになります。</div>`
              : `<div class="hint" style="margin-top:8px">見つかった置き場所は ${found}人日ぶんです。
                   残り ${total - found}人日 は、どこに入れても他のルールが崩れるため休み（余）のまま残ります。
                   <b>「教わる人」を選んで出し直すと、もっと多くの候補が出ます。</b></div>`))
      : '';
    modal.innerHTML = `<div style="background:var(--surface);color:var(--text);border-radius:12px;max-width:720px;width:100%;max-height:88vh;overflow:auto;padding:20px">
      <h3 style="margin:0 0 4px">余の使い道を決める</h3>
      <p class="hint" style="margin:0 0 10px">
        出せる人日が必要人日より多いと、その差は「余（あまり）」として休みになります。
        <b>どこかの必要人数を増やして出勤に回すと、余がなくなります。</b>
        <b>教える相手を決めれば、その人を指導役のいる日に入れられます。</b>
        決めない場合は、機械が「一番傷が浅い場所」だけを計算して並べます。どちらも最後に選ぶのは社長です。
      </p>
      <div style="padding:10px 12px;border-radius:8px;background:var(--surface-2);margin-bottom:10px;line-height:1.8">${capTxt}</div>
      ${list}
      <div id="spConsWarn" style="display:none;margin-top:10px;padding:10px 12px;border-radius:8px;line-height:1.8;
           background:color-mix(in srgb, var(--danger) 14%, var(--surface));
           border:1px solid color-mix(in srgb, var(--danger) 45%, transparent)"></div>
      ${restTxt}
      <div id="spTrial" style="margin-top:8px">${isTrain ? trialHtml() : ''}</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px;align-items:center">
        <button id="spCalc" class="btn ${rows === null ? 'btn-primary' : ''}" ${trialRunning ? 'disabled' : ''}>${rows === null ? '候補を出す' : '出し直す'}</button>
        ${isTrain ? `<button id="spTrialGo" class="btn" ${trialRunning || !picked ? 'disabled' : ''}>${uiIcon('test')}試しに作って確かめる（1分ほど）</button>` : ''}
        ${rows && rows.length ? `<button id="spApply" class="btn btn-primary" ${trialRunning ? 'disabled' : ''}>選んだ ${picked}件 を必要人数に反映する</button>` : ''}
        <span style="flex:1"></span>
        <span class="hint" id="spCount2">余り ${total}人日 / 選択 ${picked}件</span>
        <button id="spClose" class="btn">閉じる</button>
      </div>
    </div>`;
    bind();
  };

  const close = () => {
    if (trialRunning) { trialStopped = true; if (typeof cancelMILP === 'function') cancelMILP(); }
    modal.remove();
  };

  const bind = () => {
    const $c = modal.querySelector('#spCalc'), $a = modal.querySelector('#spApply'), $x = modal.querySelector('#spClose');
    if ($x) $x.addEventListener('click', close);
    const $stop = modal.querySelector('#spTrialStop');
    if ($stop) $stop.addEventListener('click', () => { trialStopped = true; if (typeof cancelMILP === 'function') cancelMILP(); });
    // チェックのたびに全部描き直すと、長い一覧でスクロール位置が飛んでしまう。
    // 選んだ数と行の色だけをその場で更新する。
    const refreshCounts = () => {
      const n = rows ? rows.filter(r => r.checked && !r.blocked).length : 0;
      const $w = modal.querySelector('#spConsWarn');
      if ($w) {
        const lid = rowsLearner && rows && rows.length && rows[0].learnerId;
        // 出勤日はもう出勤しているので、連勤の見通しは (b)(c) の日だけを足して数える
        const cc = lid ? _consCheckForPick(lid, rows.filter(r => r.checked && !r.blocked && r.kind !== 'work').map(r => r.d)) : null;
        if (cc && cc.runs.length) {
          const name = rows[0].learnerName;
          $w.style.display = 'block';
          $w.innerHTML = '<b>' + uiIcon('must') + ' このまま進めると連勤超過になります</b><br>'
            + cc.runs.map(r => `${escapeHtml(name)}さん：${r.from}日〜${r.to}日 が続けて出勤`
                + (r.withPrev ? `（前月末の${r.prev}連勤と合わせて${r.total}連勤）` : `（${r.total}連勤）`)
                + ` → 上限${cc.max}日を ${r.over}日 超過。この中から ${r.over}日 ぶんチェックを外してください`).join('<br>');
        } else { $w.style.display = 'none'; $w.innerHTML = ''; }
      }
      const t = caps.reduce((a, c) => a + Math.max(0, c.surplus), 0);
      const $ap = modal.querySelector('#spApply');
      if ($ap) $ap.textContent = `選んだ ${n}件 を必要人数に反映する`;
      const $tg = modal.querySelector('#spTrialGo');
      if ($tg) $tg.disabled = trialRunning || !n;
      const $ct = modal.querySelector('#spCount2');
      if ($ct) $ct.textContent = `余り ${t}人日 / 選択 ${n}件`;
      const $rest = modal.querySelector('#spRest');
      if ($rest) {
        if (rowsLearner) $rest.innerHTML = restText();
        else $rest.textContent = n > t
          ? `余りより ${n - t}日 多く選んでいます。その分は他の人の出勤が減るか、エラーになります。`
          : n === t ? '全部使い切ります。' : `余り ${t}人日 のうち ${n}日 を選んでいます。`;
      }
      const $tr = modal.querySelector('#spTrial');
      if ($tr && rowsLearner && trial && !trialRunning) $tr.innerHTML = trialHtml();
    };
    modal.querySelectorAll('[data-sp]').forEach(cb => cb.addEventListener('change', () => {
      const r = rows[parseInt(cb.dataset.sp)];
      r.checked = cb.checked;
      const row = cb.closest('[data-sprow]') || cb.closest('div');
      if (row) row.style.background = cb.checked ? 'color-mix(in srgb, var(--accent) 8%, transparent)' : '';
      refreshCounts();
    }));
    refreshCounts();   // 開いた直後・描き直した直後にも一度出す
    modal.querySelectorAll('[data-spk]').forEach(sl => sl.addEventListener('change', () => {
      const r = rows[parseInt(sl.dataset.spk)];
      r.k = sl.value;
      if (typeof r.neighborWarn === 'function') {
        const base = (r.warn || []).filter(w => !/翌日|前日|遅→休→早/.test(w));
        r.warn = base.concat(r.neighborWarn(r.k));
      }
      const g2 = getDepartmentGroups(AppState.staff).find(x => x.staff.some(y => y.id === r.learnerId));
      const need = getDayReq((g2 || {}).reqs || AppState.roleRequirements, (g2 || {}).dailyReqs || AppState.dailyRequirements, r.k, r.d);
      r.from = need; r.to = need + 1;
      if (r.kind === 'work' && r.roleNote) r.roleNote = `いまは「${shiftSym(r.cur)}」（1日1人の役）なので、「${shiftSym(r.k)}」にして「${shiftSym(r.k)}」を${need}→${need + 1}人にします。「${shiftSym(r.cur)}」には生成し直すと別の人が入ります`;
      r.band = isEarlyCategory(r.k) ? 'e' : 'l';
      r.tutorsHere = _tutorsHere(r);
      r.delta = _measureSurplusPick(r);
      render();
    }));
    const $le = modal.querySelector('#spLearner'), $bd = modal.querySelector('#spBand');
    if ($le) $le.addEventListener('change', () => { sel.learner = $le.value; rows = null; trial = null; render(); });
    if ($bd) $bd.addEventListener('change', () => { sel.band = $bd.value; rows = null; trial = null; render(); });
    const $pt = modal.querySelector('#spPinTutor');
    if ($pt) $pt.addEventListener('change', () => { sel.pinTutor = $pt.checked; render(); });
    modal.querySelectorAll('[data-tu]').forEach(cb => cb.addEventListener('change', () => {
      sel.tutors = Array.from(modal.querySelectorAll('[data-tu]')).filter(x => x.checked).map(x => x.dataset.tu);
      rows = null; trial = null; render();
    }));
    if ($c) $c.addEventListener('click', async () => {
      // 教わる人を選んでいる場合は、その人を入れられる日をすぐ探す（生成は不要）
      if (sel.learner) {
        trial = null;
        recountLearner(false);
        if (noTable) toast('まず一度生成してから使ってください（出勤日が分かりません）', 'warning', 6000);
        else if (!rows.length) toast('入れられる日が見つかりませんでした。時間帯や担当シフトをご確認ください', 'error', 6000);
        return;
      }
      rowsLearner = false;
      if (!calcBegin('余の使い道の試し計算')) return;
      $c.disabled = true; $c.textContent = '計算中…';
      try {
        // 「余を残すな」と指示して解かせる。押し出しの強さは、実測では 8000 だと半分しか出ず、
        // 20000 で余ゼロまで届いた。設定は書き換えず、この計算にだけ渡す。
        // 試し計算なので、結果は本物の表に反映しない（noApply）。候補を拾うのにだけ使う。
        const res = await optimizeScheduleMILP(
          (pct, msg) => { $c.textContent = levelWords(String(msg || '')).slice(0, 22); },
          { fastMode: true, pickBy: 'surplus', noApply: true,
            settingsPatch: { useUpSurplus: true, penalties: { offSurplusUnused: 20000 } } });
        rows = _collectSurplusRows(res._shifts);
      } catch (e) {
        if (/^cancel/.test(e.message || '')) toast('試し計算を中止しました', 'info');
        else toast('計算に失敗しました: ' + e.message, 'error');
      } finally { calcEnd(); }
      render();
    });
    // 🧪 選んだ日で試しに作る（1分生成と同じ計算。必要人数+1・🔒は写しにだけ入れる。本物の表は変えない）
    const $tg = modal.querySelector('#spTrialGo');
    if ($tg) $tg.addEventListener('click', async () => {
      const pick = pickedRows();
      if (!pick.length) return;
      if (typeof calcBusy === 'function' && calcBusy()) { calcBusyToast(); return; }
      if (rowsLearner && sel.learner && fpNow() !== rowsFp) { recountLearner(true); return; }
      const T = {
        fixedShifts: JSON.parse(JSON.stringify(AppState.fixedShifts || {})),
        dailyRequirements: JSON.parse(JSON.stringify(AppState.dailyRequirements || {})),
        dailyRequirementsCast: JSON.parse(JSON.stringify(AppState.dailyRequirementsCast || {})),
      };
      writePicks(pick, T);
      if (!calcBegin('余の使い道を確かめる')) return;
      trialRunning = true; trialStopped = false; trial = null;
      const fp0 = fpNow(), key0 = pickKey();
      render();
      try {
        const res = await optimizeScheduleMILP(null, { fastMode: true, noApply: true, inputPatch: T });
        if (trialStopped) throw new Error(MILP_CANCEL_MSG);
        const SH = res._shifts || res.shifts || {};
        const g = learnerGroup();
        const ids = g ? g.staff.map(s => s.id) : [];
        const yoOf = (X) => ids.reduce((a, id) => a + Object.values(X[id] || {}).filter(v => v === '余').length, 0);
        const offOf = (X) => Object.values(X[sel.learner] || {}).filter(v => isPublicOff(v)).length;
        const L = AppState.staff.find(s => s.id === sel.learner) || {};
        trial = {
          fp: fp0, key: key0, n: pick.length, name: L.name || '',
          yo0: yoOf(AppState.shifts || {}), yo1: yoOf(SH),
          off0: offOf(AppState.shifts || {}), off1: offOf(SH),
          placed: pick.filter(r => (SH[r.learnerId] || {})[r.d] === r.k).length,
          tut0: pick.filter(r => _tutorsHere(r).length).length,
          tut1: pick.filter(r => _tutorsHere(r, SH).length).length,
          diff: _diffOfLists(checkViolations(AppState.shifts), res.violations || []),
        };
      } catch (e) {
        if (/^cancel/.test(e.message || '') || trialStopped) toast('試し計算を中止しました', 'info');
        else toast('試し計算に失敗しました: ' + e.message, 'error');
      } finally { trialRunning = false; calcEnd(); }
      if (modal.isConnected) render();
    });
    if ($a) $a.addEventListener('click', () => {
      const pick = rows.filter(r => r.checked && !r.blocked);
      if (!pick.length) { toast('反映する場所が選ばれていません', 'error'); return; }
      if (typeof calcBusy === 'function' && calcBusy()) { calcBusyToast(); return; }
      // 🎓の候補を出したあとに表が変わっていたら、古い候補のまま反映しない
      if (rowsLearner && sel.learner && fpNow() !== rowsFp) { recountLearner(true); return; }
      const histBase = captureChangeBase();   // 反映で変えた所を、元に戻すの履歴に積むため
      if (rowsLearner) writePicks(pick, AppState);
      else pick.forEach(r => {
        const store = r.cast ? (AppState.dailyRequirementsCast || (AppState.dailyRequirementsCast = {}))
                             : (AppState.dailyRequirements || (AppState.dailyRequirements = {}));
        store[r.k] = store[r.k] || {};
        store[r.k][r.d] = r.to;
      });
      recordDeltaHistory(changesSince(histBase));
      autoSave(); refreshAllUI();
      const who = rowsLearner && pick[0] && pick[0].learnerName;
      const nb = pick.filter(r => r.kind === 'off').length;
      toast(`${pick.length}件を反映しました${who ? '（' + who + 'さんをその日そのシフトに固定しました' + (sel.pinTutor ? '。指導役も固定しました' : '') + '）' : ''}。`
        + (nb ? `休みの日 ${nb}日 ぶん公休が減ります。` : '') + '続けて生成し直してください（「元に戻す」で戻せます）', 'success', 8000);
      modal.remove();
    });
  };

  // 試し計算の表から「必要人数より多く入っている場所」を拾う＝最適化が足したかった場所
  function _collectSurplusRows(trialShifts) {
    const SH = trialShifts || AppState.shifts;
    const out = [];
    const keys = getWorkShiftKeys().filter(k => { const t = AppState.shiftTypes.find(x => x.key === k); return t && !t.isTraining; });
    getDepartmentGroups(AppState.staff).forEach(g => {
      const cast = g.key === 'cast';
      const store = cast ? (AppState.dailyRequirementsCast || {}) : (AppState.dailyRequirements || {});
      for (let d = 1; d <= days; d++) {
        const cnt = {}; keys.forEach(k => cnt[k] = 0);
        g.staff.forEach(s => { const v = (SH[s.id] || {})[d]; if (cnt[v] != null) cnt[v]++; });
        keys.forEach(k => {
          const need = getDayReq(g.reqs, g.dailyReqs || {}, k, d);
          if (cnt[k] <= need) return;
          out.push({ d, k, from: need, to: cnt[k], cast, checked: !((store[k] || {})[d] === 0),
                     zeroed: (store[k] || {})[d] === 0,
                     tutors: _tutorsOn(d, isEarlyCategory(k) ? 'e' : 'l', SH) });
        });
      }
    });
    // 指導役がいる日を上に、次に日付順
    out.sort((a, b) => (b.tutors.length ? 1 : 0) - (a.tutors.length ? 1 : 0) || a.d - b.d);
    return out;
  }

  document.body.appendChild(modal);
  modal.addEventListener('click', e => { if (e.target === modal) close(); });
  render();
}

// ===== 次にやること（一本道の案内） =====
// ボタンがたくさん並んでいると、初めての人はどれを押せばいいか分からない。
// いまの状態から「次にやるべきこと」を1つだけ決めて、その場で直せるボタンを出す。
// 指示どおりに押していけば、誰でも同じ手順で完成にたどり着けるようにする。

// 「確認しました」を押したかどうか（この画面を開いている間だけ覚える）
let _nextStepAcked = false;

// 指摘に付いている「ボタン1つで直せる操作」を実行する。変えた所だけを元に戻すの履歴に積む（v267 の直し: 積んでいなかったので
// ↩ で戻せなかった）。順番に確認して生成するの中から押したとき（opts.inWizard）は、その画面の「戻す」の控えには当てない
// （ページの「このページの変更を取り消す」で、これまでどおり戻せるように）。積んだ組と、積む前の「やり直す」の履歴を
// opts.onRecord に渡す（その画面が控えで戻したら、履歴からも外し、やり直すの履歴を戻すため）
function applyNextAct(act, opts) {
  if (!act) return false;
  const hb = (typeof captureChangeBase === 'function') ? captureChangeBase() : null;
  let done = false;
  if (act.type === 'request') {
    // C6: 固定（🔒）のあるマスは、④の希望を書いても生成・検査は🔒を先に読むので何も直らない（B1）
    if (((AppState.fixedShifts || {})[act.staffId] || {})[act.day]) {
      const hasTable = !!(AppState.generated && Object.keys(AppState.shifts || {}).length);
      toast('この日は固定されているので、ボタンでは直せません。' + (hasTable ? '「シフト表」でこのマスを直してください'
            : '「シフト表」の「その他の操作」にある「固定をすべて解除」で固定を外してから直してください'), 'warning', 7000);
      return false;
    }
    AppState.requests[act.staffId] = AppState.requests[act.staffId] || {};
    // 希望を外すときは消す（空の文字を残すと、「希望休が1件も入っていない人」から外れるなど、入っている扱いになっていた）
    if (act.to) AppState.requests[act.staffId][act.day] = act.to;
    else delete AppState.requests[act.staffId][act.day];
    done = true;
  } else if (act.type === 'dailyReq') {
    AppState.dailyRequirements = AppState.dailyRequirements || {};
    AppState.dailyRequirements[act.key] = AppState.dailyRequirements[act.key] || {};
    AppState.dailyRequirements[act.key][act.day] = act.to;
    done = true;
  } else if (act.type === 'dailyReqDelete') {
    const st = (AppState.dailyRequirements || {})[act.key];
    if (st) delete st[act.day];
    done = true;
  }
  if (done && hb && typeof changesSince === 'function') {
    const list = changesSince(hb);
    const redoBefore = _redoStack;   // 積むと「やり直す」の履歴が空になるので、積む前のものを画面に渡す（控えで戻したときに戻せるように）
    recordDeltaHistory(list, opts && opts.inWizard ? { noRebase: true } : null);
    if (list && list.length && opts && opts.onRecord) opts.onRecord(list, redoBefore);
  }
  return done;
}

// いまの状態から「次の一手」を決める
function computeNextStep() {
  const S = (t, d, opt) => Object.assign({ title: t, detail: d }, opt || {});
  if (!AppState.staff.length) {
    return S('スタッフを登録してください',
             'まず「スタッフ管理」で、シフトに入る方を登録します。', { goTab: 'staff', btn: 'スタッフ管理をひらく' });
  }
  if (!AppState.settings.targetMonth) {
    return S('対象の月を決めてください',
             '「基本設定」で、何月のシフトを作るかを選びます。', { goTab: 'settings', btn: '基本設定をひらく' });
  }
  const lb = (typeof analyzeLowerBound === 'function') ? analyzeLowerBound() : null;
  const hard = (lb && lb.reasons) || [];
  const made = !!(AppState.generated && Object.keys(AppState.shifts || {}).length);

  // ① ボタン1つで直せる問題は、作る前でも後でも最優先で出す
  const fixable = hard.find(r => r.act);
  if (fixable) {
    // スキルの枠は、なぜそのボタンで直るか（だれが何を持っていないか）を文の下に1回だけ添える（理由の文には直し方を入れていない）
    return S('先に直すところがあります', fixable.text + (fixable.kind === 'skill-slot' && fixable.fix ? '\n' + fixable.fix : ''),
             { danger: true, act: fixable.act, btn: fixable.act.label,
               more: hard.length - 1,
               why: 'このままだと、どう並べても必ずエラーが残ります。' });
  }

  // ② まだ作っていないときは、案内をウィザードに一本化する
  if (!made) {
    const d0 = getDaysInMonth(AppState.settings.targetMonth);
    let sur0 = 0;
    getDepartmentGroups(AppState.staff).forEach(g => { const c = calcCapacity(g, d0); if (c.surplus > 0) sur0 += c.surplus; });
    const lines = [];
    lines.push(hard.length ? `・先に直すところが ${hard.length}件 あります` : '・先に直すところはありません');
    lines.push(sur0 > 0 ? `・余（あまり）が ${sur0}人日 あります` : '・余（あまり）はありません');
    return S('シフトを作ります', 'いまの状態はこちらです。\n' + lines.join('\n'),
             { why: '下の「順番に確認して生成する」を押すと、確認しながら順番に進められます。' });
  }

  // ③ 設定を変えた直後は、まず作り直してもらう
  if (AppState._needsRegen) {
    return S('設定を変えました。作り直してください',
             '変えた設定は、シフトを作り直して初めて反映されます。いまの表はまだ前の設定のままです。',
             { btn: 'じっくり生成で作り直す', run: 'generate',
               skip: '1分生成で様子を見る', skipRun: 'generateFast',
               why: '作り直すと、いま見えているエラーの数も変わります。' });
  }

  // ③ 作ったあと
  const vios = AppState.violations || [];
  if (!vios.length) {
    return S('完成です', 'エラーはありません。「シフト表」から Excel や CSV に書き出せます。',
             { ok: true, goTab: 'result', btn: 'シフト表をひらく' });
  }
  // 6連勤以上（コンプラ違反）が残っているときは、ほかより先にそれを直してもらう。
  // 設定を緩めても消えないので「このまま運用」とは言わない。
  const comps = vios.filter(v => v.type === 'consecutive' && v.compliance);
  if (comps.length) {
    const nm = (id) => (AppState.staff.find(s => s.id === id) || {}).name || '';
    const lines = comps.slice(0, 5).map(v => `・${nm(v.staffId)}さん ${v.from >= 1 ? v.from + '日' : '前月'}〜${v.to}日（${v.len}連勤）`);
    return S(`コンプラ違反（6連勤以上）が ${comps.length}件 あります。先に直してください`,
             lines.join('\n') + (comps.length > 5 ? `\n・ほか ${comps.length - 5}件` : '')
             + '\n\n連勤の途中に休みを入れてください（ほかの人と休みを入れ替える、または作り直す）。'
             + '連勤の上限を上げても消えません。',
             { danger: true, goTab: 'result', btn: 'シフト表をひらく',
               why: '6連勤以上はコンプライアンス違反のため、このままでは使えません。' });
  }
  const plans = (typeof buildRelaxPlans === 'function') ? buildRelaxPlans(vios) : [];
  const best = plans.find(p => p.measured && p.measured.gain > 0 && !p.manual);
  if (best) {
    return S(`エラーが ${vios.length}件 残っています`,
             `いちばん効くのはこれです：\n「${levelWords(best.title)}」\n→ いまの表で ${best.measured.gain}件 消えます。`,
             { btn: 'この設定にする', run: 'relax', plan: best,
               skip: '残りは手で直す', skipRun: 'result',
               why: '効き目は、実際に計算して確かめた数字です。' });
  }
  // ボタンでは直せない、設定そのものを見直さないと減らない問題が残っている場合
  if (hard.length) {
    const r = hard[0];
    return S(`エラー ${vios.length}件 のうち、設定を見直さないと減らないものがあります`,
             r.text + (r.fix ? '\n\n→ ' + r.fix : ''),
             { danger: true, more: hard.length - 1,
               btn: '設定を見直す（ウィザード）', run: 'wizard',
               skip: 'このまま使う（シフト表をひらく）', skipRun: 'result',
               why: '配置をどう変えても消えないので、希望休か必要人数のどちらかを動かす必要があります。' });
  }
  // 「ここまで」とは言わない（もう一度じっくり生成すると減ることがあるため。v268）
  return S(`エラー ${vios.length}件 が残っています`,
           'エラー解消プランの案に、試し計算でいまの表のエラーが減ると分かったものはありませんでした。\n'
           + '減らすには、「シフト表」で手直しするか、もう一度じっくり生成します（計算のあいだは、ほかのアプリや重いページを閉じてください）。'
           + 'どうしても減らないときは、希望休や必要人数の見直しが必要です。このままでよければ、そのまま使えます。',
           { goTab: 'result', btn: 'シフト表をひらく',
             skip: 'じっくり生成で作り直す', skipRun: 'generate',
             why: 'ボタン1つで変えられる設定では、減らす案が見つかりませんでした。作り直したあとも、「元に戻す」でいまの表に戻せます。' });
}

function renderNextStep() {
  const $c = document.getElementById('nextStepCard');
  if (!$c) return;
  let st;
  try { st = computeNextStep(); } catch (e) { $c.innerHTML = ''; return; }
  const tone = st.ok ? 'var(--success)' : st.danger ? 'var(--danger)' : 'var(--link)';
  $c.innerHTML = `<div class="card" style="border-left:5px solid ${tone}">
    <div style="font-size:12px;font-weight:700;letter-spacing:.06em;color:${tone};margin-bottom:4px">つぎにやること</div>
    <h3 style="margin:0 0 6px">${escapeHtml(st.title)}</h3>
    <div style="font-size:14px;line-height:1.8;white-space:pre-wrap">${escapeHtml(st.detail)}</div>
    ${st.why ? `<div class="hint" style="margin-top:6px">${escapeHtml(st.why)}</div>` : ''}
    ${st.more > 0 ? `<div class="hint" style="margin-top:4px">ほかにも ${st.more}件あります。1つ直すたびに、次のものが出ます。</div>` : ''}
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">
      ${st.btn ? `<button id="nsGo" class="btn btn-primary btn-large">${escapeHtml(st.btn)}</button>` : ''}
      ${st.skip ? `<button id="nsSkip" class="btn">${escapeHtml(st.skip)}</button>` : ''}
    </div>
  </div>`;
  const go = (what) => {
    if (what === 'surplus') { showSurplusPlanModal(); return; }
    if (what === 'generate') { const b = document.getElementById('btnGenerate'); if (b) b.click(); return; }
    if (what === 'generateFast') { const b = document.getElementById('btnGenerateFast'); if (b) b.click(); return; }
    if (what === 'result') { const t = document.querySelector('.tab[data-tab="result"]'); if (t) t.click(); return; }
    if (what === 'wizard') { showGenerateWizard(); return; }
    if (what === 'ack') { _nextStepAcked = true; renderNextStep(); return; }
    if (what === 'settings') { const t = document.querySelector('.tab[data-tab="settings"]'); if (t) t.click(); return; }
  };
  const $go = document.getElementById('nsGo');
  if ($go) $go.addEventListener('click', () => {
    if (calcBusy()) { calcBusyToast(); return; }
    if (st.act) {
      if (applyNextAct(st.act)) { autoSave(); refreshAllUI(); toast('直しました', 'success'); renderNextStep(); }
      return;
    }
    if (st.run === 'relax' && st.plan) {
      const ch = applyRelaxPlan(st.plan);
      AppState._needsRegen = true;          // 設定を変えたので作り直しが必要
      autoSave(); refreshAllUI();
      toast('設定を変えました：' + (ch || []).join(' / ') + '　もう一度生成してください', 'success', 7000);
      renderNextStep();
      return;
    }
    if (st.run) { go(st.run); return; }
    if (st.goTab) { const t = document.querySelector(`.tab[data-tab="${st.goTab}"]`); if (t) t.click(); }
  });
  const $sk = document.getElementById('nsSkip');
  if ($sk) $sk.addEventListener('click', () => go(st.skipRun));
}

// ===== 生成ウィザード =====
// 生成の前に確認すべきことを、順番に1つずつ見せて進む。
// 初めて触る人でも、書いてあるとおりに［次へ］を押していけば同じ手順で作れる。
// 途中で直すべきことがあれば、その場で直せるボタンを出す。
function showGenerateWizard() {
  if (calcBusy()) { calcBusyToast(); return; }
  if (!AppState.staff.length || !AppState.settings.targetMonth) {
    toast('スタッフと対象年月を設定してください', 'error'); return;
  }
  const STEPS = ['ルール', '必要人数', '希望の噛み合わせ', '余（あまり）', '生成'];
  let step = 1;
  // ── 取り消しのしくみ ────────────────────────────────
  // 「次へ」で進むとその内容が確定、「戻る」はそのページでやったことを取り消す。
  // ウィザードを開いた時点の状態も覚えておき、まるごと元に戻せるようにする。
  const SNAP_KEYS = ['settings', 'dailyRequirements', 'dailyRequirementsCast',
                     'specialDays', 'requests', 'fixedShifts', 'staff', 'skills'];
  const snap = () => { const o = {}; SNAP_KEYS.forEach(k => { o[k] = JSON.parse(JSON.stringify(AppState[k] || (Array.isArray(AppState[k]) ? [] : {}))); }); return o; };
  // A3: 開いている間に⚖️余の解消などで入れた「変えた所だけ」の変更は、戻すの控えにも当てる（戻しても消さない）
  const WZ_KINDS = ['requests', 'fixedShifts', 'dailyRequirements', 'dailyRequirementsCast', 'paid'];
  // 控えで丸ごと戻す。C12: 控えに当てた変更の履歴の組を戻したあとの値に付け替え、表があれば違反を数え直す。
  // 返り値: 余の解消・余の使い道の変更を残したか
  const restore = (o, rec, own, redo) => {
    if (!o) return false;
    SNAP_KEYS.forEach(k => { AppState[k] = JSON.parse(JSON.stringify(o[k])); });
    const kept = _retargetSnapHistory(WZ_KINDS, rec);
    // この画面の直すボタン（applyNextAct）で積んだ組は、控えで戻したので履歴から外す。ほかの変更が無ければ「やり直す」の履歴も戻す
    _dropHistoryDeltas(own, redo);
    if (AppState.shifts && Object.keys(AppState.shifts).length) AppState.violations = checkViolations(AppState.shifts);
    autoSave(); refreshAllUI();
    return kept;
  };
  const restoredMsg = (msg, kept) => toast(kept ? `${msg}。${SNAP_KEPT_MSG}` : msg, 'info', kept ? 8000 : 5000);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const openSnap = snap();          // 開いた時点
  const openRec = _newSnapRec();
  let stepSnap = snap();            // いまのページに入った時点
  let stepRec = _newSnapRec();
  const openOwn = new Set();        // この画面の直すボタンで積んだ履歴の組（開いてから・いまのページに入ってから）
  let stepOwn = new Set();
  let openRedo = null, stepRedo = null;   // そのとき最初に組を積む前の「やり直す」の履歴（_redoSaveForSnap）
  const newStepSnap = () => { stepSnap = snap(); stepRec = _newSnapRec(); stepOwn = new Set(); stepRedo = null; };
  const wzRebase = (list, dir) => {
    if (!modal.isConnected) { _snapRebasers.delete(wzRebase); return; }
    _rebaseSnapWith(list, dir, openSnap, WZ_KINDS, openRec);
    _rebaseSnapWith(list, dir, stepSnap, WZ_KINDS, stepRec);
  };
  const modal = document.createElement('div');
  modal.style.cssText = 'position:fixed;inset:0;background:var(--scrim);display:flex;align-items:center;justify-content:center;z-index:9980;padding:16px';
  modal.classList.add('calc-lock-area');   // A2: 計算中は入力を受け付けない
  _snapRebasers.add(wzRebase);
  const days = () => getDaysInMonth(AppState.settings.targetMonth);
  const WD = ['日', '月', '火', '水', '木', '金', '土'];
  const wdOf = (d) => { const [y, m] = String(AppState.settings.targetMonth).split('-').map(Number); return WD[new Date(y, m - 1, d).getDay()]; };
  const gotoTab = (t) => { const el = document.querySelector(`.tab[data-tab="${t}"]`); if (el) el.click(); modal.remove(); };

  // ── 各ステップの中身 ──────────────────────────────
  const body1 = () => {
    const spDays = (kind) => Object.keys(AppState.specialDays || {})
      .filter(d => AppState.specialDays[d] === kind).map(Number).sort((a, b) => a - b).join(',');
    return {
      html: `<p>必要人数を「条件」で決めておくと、<b>月が変わっても日付が自動で決まります</b>。
             毎月カレンダーに入れ直す必要がなくなり、入れ違いも起きません。</p>
        <div style="border:1px solid var(--border);border-radius:10px;padding:10px 12px;margin-bottom:10px">
          <div style="font-weight:700;margin-bottom:6px">特別日（今月の日付）</div>
          <div style="display:grid;grid-template-columns:auto 1fr;gap:6px 10px;align-items:center;font-size:13px">
            <span>入れ替え日</span><input type="text" id="wzRepl" value="${spDays('replacement')}" placeholder="例: 4,18,25" style="width:100%"/>
            <span>新装日</span><input type="text" id="wzRenw" value="${spDays('renewal')}" placeholder="例: 5,19,26" style="width:100%"/>
            <span>搬入日</span><input type="text" id="wzDelv" value="${spDays('delivery')}" placeholder="例: 3" style="width:100%"/>
          </div>
          <div class="hint" style="margin-top:6px">カンマ区切りで日付を入れてください。入れるとすぐ下のルールに反映されます。</div>
        </div>
        <div style="font-weight:700;margin-bottom:6px">必要人数のルール</div>
        <div id="wzRules" style="max-height:38vh;overflow:auto"></div>
        <div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap">
          <button id="wzAddRule" class="btn">＋ ルールを追加</button>
          <button id="wzPreRule" class="btn">よく使うルールを入れる</button>
        </div>`,
      after: () => {
        renderReqRules('wzRules');
        const bindSp = (id, kind) => {
          const el = modal.querySelector('#' + id);
          if (!el) return;
          el.addEventListener('change', () => {
            for (const d in AppState.specialDays) if (AppState.specialDays[d] === kind) delete AppState.specialDays[d];
            el.value.split(',').map(x => parseInt(x.trim())).filter(x => x > 0 && x <= 31)
              .forEach(x => { AppState.specialDays[x] = kind; });
            autoSave(); recheckAfterRuleChange(); reRender();
          });
        };
        bindSp('wzRepl', 'replacement'); bindSp('wzRenw', 'renewal'); bindSp('wzDelv', 'delivery');
        const add = modal.querySelector('#wzAddRule'), pre = modal.querySelector('#wzPreRule');
        if (add) add.addEventListener('click', () => { document.getElementById('btnAddReqRule').click(); reRender(); });
        if (pre) pre.addEventListener('click', () => { document.getElementById('btnReqRulePreset').click(); reRender(); });
      },
    };
  };

  const body2 = () => {
    const g = getDepartmentGroups(AppState.staff)[0] || { reqs: AppState.roleRequirements, dailyReqs: AppState.dailyRequirements };
    const keys = getWorkShiftKeys().filter(k => { const t = AppState.shiftTypes.find(x => x.key === k); return t && !t.isTraining; });
    const rowsOut = [];
    for (let d = 1; d <= days(); d++) {
      const diff = [];
      keys.forEach(k => {
        const base = (g.reqs || {})[k] || 0;
        const now = getDayReq(g.reqs, g.dailyReqs || {}, k, d);
        const manual = ((AppState.dailyRequirements || {})[k] || {})[d];
        // 既定と同じ数でも、手入力がある日は出す（ルールの日に既定の数を入れると、一覧から消えて「手入力を消す」が押せなかった）
        if (now === base && manual == null) return;
        const src = manual != null ? '手入力' : 'ルール';
        diff.push(`<span style="display:inline-flex;align-items:center;gap:4px;margin-right:12px">
          ${escapeHtml(shiftSym(k))} ${base}→
          <input type="number" data-wzq="${escapeHtml(k)}|${d}" value="${now}" min="0" max="20" style="width:58px"/>人
          <span class="hint">(${src})</span>
          ${manual != null ? `<button class="btn" data-wzdel="${escapeHtml(k)}|${d}" style="padding:1px 7px;font-size:11px">手入力を消す</button>` : ''}
        </span>`);
      });
      if (diff.length) rowsOut.push(`<div style="padding:6px 10px;border-bottom:1px solid var(--border)"><b>${d}日(${wdOf(d)})</b> ${diff.join('')}</div>`);
    }
    const lb = (typeof analyzeLowerBound === 'function') ? analyzeLowerBound({ noFix: true }) : null;
    const notes = (lb && lb.notes || []).map(n =>
      `<div style="margin-top:8px;padding:8px 10px;border-radius:8px;background:color-mix(in srgb, var(--accent) 10%, var(--surface))">
         ${uiIcon('info')} ${escapeHtml(n.text)}<div class="hint">${escapeHtml(n.fix || '')}</div></div>`).join('');
    return {
      html: `<p>既定の人数と違う日だけを並べています。<b>「ルール」は自動、「手入力」は直接入れた分</b>です。
             <b>この場で直せます。</b>「手入力を消す」を押すと、ルールどおりの人数に戻ります。</p>
        ${rowsOut.length ? `<div style="border:1px solid var(--border);border-radius:8px;max-height:36vh;overflow:auto">${rowsOut.join('')}</div>`
                         : '<p class="hint">すべて既定の人数です。</p>'}
        ${notes}
        ${(() => {   // 日ごとに要るスキル（v264）。ここでは見るだけ（直すときは②の日別必要人数の中で）
          const ds = listDayShiftSkills();
          return ds.length ? `<div style="margin-top:10px"><b>日ごとに要るスキル</b>
            <span class="hint">（見るだけです。直すときは「シフト種別」の「日別必要人数（上書き設定）」の中で直します）</span>
            <ul style="margin:4px 0 0;padding-left:18px">${ds.map(x => `<li>${x.d}日(${wdOf(x.d)}) ${escapeHtml(shiftSym(x.k))}：${escapeHtml(daySkillWords(x.skills))}を持つ人だけ（入れる人 ${daySkillCapable(x.k, x.d)}人）</li>`).join('')}</ul></div>` : '';
        })()}
        <div style="margin-top:10px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:13px">
          <span>別の日を足す:</span>
          <select id="wzAddKey">${keys.map(k => `<option value="${escapeHtml(k)}">${escapeHtml(shiftSym(k))}</option>`).join('')}</select>
          <input type="number" id="wzAddDay" placeholder="日" min="1" max="31" style="width:64px"/>
          <input type="number" id="wzAddNum" placeholder="人数" min="0" max="20" style="width:74px"/>
          <button id="wzAddReq" class="btn">追加</button>
        </div>`,
      after: () => {
        modal.querySelectorAll('[data-wzq]').forEach(el => el.addEventListener('change', () => {
          const [k, d] = el.dataset.wzq.split('|');
          AppState.dailyRequirements = AppState.dailyRequirements || {};
          AppState.dailyRequirements[k] = AppState.dailyRequirements[k] || {};
          AppState.dailyRequirements[k][d] = Math.max(0, parseInt(el.value) || 0);
          autoSave(); recheckAfterRuleChange(); reRender();
        }));
        modal.querySelectorAll('[data-wzdel]').forEach(el => el.addEventListener('click', () => {
          const [k, d] = el.dataset.wzdel.split('|');
          if ((AppState.dailyRequirements || {})[k]) delete AppState.dailyRequirements[k][d];
          autoSave(); recheckAfterRuleChange(); reRender();
        }));
        const ad = modal.querySelector('#wzAddReq');
        if (ad) ad.addEventListener('click', () => {
          const k = modal.querySelector('#wzAddKey').value;
          const d = parseInt(modal.querySelector('#wzAddDay').value);
          const n = parseInt(modal.querySelector('#wzAddNum').value);
          if (!(d >= 1 && d <= days()) || isNaN(n)) { toast('日付と人数を入れてください', 'error'); return; }
          AppState.dailyRequirements = AppState.dailyRequirements || {};
          AppState.dailyRequirements[k] = AppState.dailyRequirements[k] || {};
          AppState.dailyRequirements[k][d] = Math.max(0, n);
          autoSave(); recheckAfterRuleChange(); reRender();
        });
      },
    };
  };

  const body3 = () => {
    const lb = (typeof analyzeLowerBound === 'function') ? analyzeLowerBound() : null;
    const hard = (lb && lb.reasons) || [];
    if (!hard.length) {
      return { html: `<p>${uiIcon('ok')} <b>噛み合わせの問題はありません。</b></p>
        <p class="hint">希望休・スキル・役割・連勤のどれにも、「どう並べても必ずエラーになる」組み合わせは見つかりませんでした。</p>` };
    }
    const html = hard.map((r, i) => `
      <div style="padding:10px 12px;border:1px solid color-mix(in srgb, var(--danger) 35%, transparent);border-radius:8px;margin:8px 0">
        <div>${escapeHtml(r.text)}</div>
        ${r.act ? (r.kind === 'skill-slot' && r.fix ? `<div class="hint" style="margin-top:4px">${escapeHtml(r.fix)}</div>` : '')
                  + `<button class="btn btn-primary" data-wzfix="${i}" style="margin-top:8px">${escapeHtml(r.act.label)}</button>`
                : `<div class="hint" style="margin-top:4px">${escapeHtml(r.fix || '手で直してください')}</div>`}
      </div>`).join('');
    return { html: `<p>${uiIcon('must')} <b>直すところが ${hard.length}件 あります。</b>
        ${lb.minErrors > 0 ? `このままだと、どう並べても ${lb.minErrors}件 のエラーが残ります。` : ''}</p>
      <p class="hint">ボタンがあるものは、押すだけで直ります。無いものは書いてある場所を直してください。</p>
      <div style="max-height:44vh;overflow:auto">${html}</div>`,
      fixes: hard };
  };

  const body4 = () => {
    let sur = 0;
    getDepartmentGroups(AppState.staff).forEach(g => { const c = calcCapacity(g, days()); if (c.surplus > 0) sur += c.surplus; });
    if (sur <= 0) return { html: `<p>${uiIcon('ok')} 余り（使われずに休みになる人日）はありません。</p>` };
    const tutors = (AppState.staff || []).filter(s => s.positionType === 'viceManager' || s.positionType === 'chief');
    return { html: `<p><b>余りが ${sur}人日 あります。</b>このままだと、その分は休みになります。</p>
      <p class="hint">トレーニングに使う場合は、<b>教わる人</b>を決めて、指導役がいる日に追加で出勤させます。
      指導役の候補は ${tutors.length ? tutors.map(t => escapeHtml(t.name)).join('・') : '（副店長・チーフが未登録）'} です。<br>
      使わない場合はそのまま［次へ］に進んでください。休みとして残ります。</p>`,
      sub: [{ label: '余の使い道を決める', run: () => { showSurplusPlanModal(); } }] };
  };

  // 生成する前の確認リスト。短く・毎回同じ順番で・右側に現状を自動で出す。
  // 「入れたつもり」を潰すのが目的なので、全部チェックしないと生成へ進めない。
  let checkState = {};
  const body5 = () => {
    const lb = (typeof analyzeLowerBound === 'function') ? analyzeLowerBound({ noFix: true }) : null;
    const floor = lb ? lb.minErrors : 0;
    const hard = (lb && lb.reasons) || [];
    const d = days();

    // ① 希望休が1件も入っていない人
    const noReq = AppState.staff.filter(s => {
      const r = AppState.requests[s.id] || {}, f = AppState.fixedShifts[s.id] || {};
      return Object.keys(r).length === 0 && Object.keys(f).length === 0;
    });
    // ② 特別日
    const sp = { replacement: 0, renewal: 0, delivery: 0 };
    Object.keys(AppState.specialDays || {}).forEach(k => { if (sp[AppState.specialDays[k]] != null) sp[AppState.specialDays[k]]++; });
    const spTotal = sp.replacement + sp.renewal + sp.delivery;
    // ③ 余
    let sur = 0;
    getDepartmentGroups(AppState.staff).forEach(g => { const c = calcCapacity(g, d); if (c.surplus > 0) sur += c.surplus; });

    const items = [
      { id: 'c1', label: '希望休は入力しましたか？',
        // 希望休が無い人がいるのは普通のことなので、警告にはしない
        ok: true, info: noReq.length > 0,
        now: noReq.length === AppState.staff.length
               ? 'まだ1件も入っていません（希望休が無い月なら、このままで大丈夫です）'
               : noReq.length
                 ? `${AppState.staff.length - noReq.length}名ぶん入っています（希望休なし: ${noReq.map(x => x.name).join('・')}）`
                 : `${AppState.staff.length}名ぶん入っています`, go: 'calendar' },
      { id: 'c2', label: '今月の特別日を入れましたか？',
        ok: spTotal > 0,
        now: spTotal ? `入れ替え日${sp.replacement}件・新装日${sp.renewal}件・搬入日${sp.delivery}件`
                     : 'まだ1件も入っていません', step: 1 },
      { id: 'c3', label: '余（あまり）の使い道は決めましたか？',
        ok: sur === 0,
        now: sur > 0 ? `${sur}人日 が未使用です（休みになります）` : '余りはありません', step: 4 },
      { id: 'c4', label: '赤いエラーは全部直しましたか？',
        ok: hard.length === 0,
        now: hard.length ? `残り ${hard.length}件` : '残っていません', step: 3 },
    ];
    const allChecked = items.every(x => checkState[x.id]);

    const rows = items.map(x => `
      <label style="display:flex;gap:10px;align-items:flex-start;padding:9px 10px;border-bottom:1px solid var(--border);cursor:pointer">
        <input type="checkbox" data-ck="${x.id}" ${checkState[x.id] ? 'checked' : ''} style="margin-top:3px"/>
        <span style="flex:1">
          <b>${escapeHtml(x.label)}</b>
          <div class="hint" style="margin-top:2px;color:${x.ok ? 'var(--text-soft)' : 'var(--danger)'}">
            ${uiIcon(x.ok ? (x.info ? 'info' : 'ok') : 'soft')} ${escapeHtml(x.now)}
          </div>
        </span>
        ${(x.go || x.step) ? `<button class="btn" data-ckgo="${x.id}" style="padding:2px 10px;font-size:12px;align-self:center">見に行く</button>` : ''}
      </label>`).join('');

    const vios = AppState.violations || [];
    const plans = (vios.length && typeof buildRelaxPlans === 'function') ? buildRelaxPlans(vios) : [];
    const best = plans.find(pl => pl.measured && pl.measured.gain > 0 && !pl.manual);

    return {
      html: `<p><b>生成する前の確認（4つだけ）</b><br>
             <span class="hint">右側に今の状態を出しています。「入れたつもり」を防ぐためのものです。</span></p>
        <div style="border:1px solid var(--border);border-radius:8px">${rows}</div>
        <div style="margin-top:12px;padding:10px 12px;border-radius:8px;background:var(--surface-2);line-height:1.9">
          ${floor > 0
            ? `${uiIcon('soft')} <b>どう並べても ${floor}件 のエラーは残ります</b>（作る前の見込みで確かめたもの）。それ以外は並べ方しだいで消せます。`
            : `${uiIcon('ok')} <b>「どう並べても残るエラー」はありません。</b>並び方のルール（連休の長さ・時間帯の切替など）によるエラーは出ることがあります。`}
          ${best ? `<br>${uiIcon('info')} 前回の表では「${escapeHtml(levelWords(best.title))}」で ${best.measured.gain}件 減りました。` : ''}
        </div>
        ${allChecked ? '' : '<p class="hint" style="margin-top:8px;color:var(--danger)">4つ全部にチェックを入れると、生成できるようになります。</p>'}`,
      sub: [{ label: '1分生成で様子を見る', run: () => { modal.remove(); const b = document.getElementById('btnGenerateFast'); if (b) b.click(); } }],
      after: () => {
        modal.querySelectorAll('[data-ck]').forEach(cb => cb.addEventListener('change', () => {
          checkState[cb.dataset.ck] = cb.checked; reRender();
        }));
        modal.querySelectorAll('[data-ckgo]').forEach(btn => btn.addEventListener('click', (e) => {
          e.preventDefault(); e.stopPropagation();
          const it = items.find(x => x.id === btn.dataset.ckgo);
          if (!it) return;
          if (it.step) { step = it.step; newStepSnap(); render(); return; }
          if (it.go) gotoTab(it.go);
        }));
        const g = modal.querySelector('#wzNext');
        if (g) { g.disabled = !allChecked; g.style.opacity = allChecked ? '' : '.5'; }
      },
    };
  };

  const BODIES = [body1, body2, body3, body4, body5];

  // 入力欄の操作中に描き直すと、ブラウザが「消えた要素を触ろうとした」と怒るので一拍おく
  const reRender = () => setTimeout(() => { try { render(); } catch (e) { /* 閉じた後は何もしない */ } }, 0);
  const render = () => {
    const b = BODIES[step - 1]();
    const now = snap();
    const changedStep = !same(stepSnap, now);
    const changedAll  = !same(openSnap, now);
    const nav = STEPS.map((s, i) => {
      const n = i + 1, cur = n === step;
      return `<span style="padding:3px 9px;border-radius:999px;font-size:12px;white-space:nowrap;
        ${cur ? 'background:var(--accent);color:var(--accent-text);font-weight:700' : 'background:var(--surface-2);color:var(--text-soft)'}">${n}. ${s}</span>`;
    }).join('<span style="color:var(--text-soft)">›</span>');
    modal.innerHTML = `<div style="background:var(--surface);color:var(--text);border-radius:12px;max-width:720px;width:100%;max-height:88vh;overflow:auto;padding:20px">
      <h3 style="margin:0 0 8px">順番に確認して生成する</h3>
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:14px">${nav}</div>
      <div style="font-size:14px;line-height:1.8">${b.html}</div>
      ${changedStep ? `<div style="margin-top:10px;padding:8px 12px;border-radius:8px;font-size:13px;
             background:color-mix(in srgb, var(--accent) 10%, var(--surface));
             border:1px solid color-mix(in srgb, var(--accent) 30%, transparent)">
          このページで設定を変えました。<b>［次へ］で確定</b>、<b>［戻る］か［このページの変更を取り消す］で元に戻ります。</b>
        </div>` : ''}
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:16px;align-items:center">
        ${step > 1 ? '<button id="wzPrev" class="btn">← 戻る</button>' : ''}
        ${changedStep ? '<button id="wzUndo" class="btn">このページの変更を取り消す</button>' : ''}
        ${(b.sub || []).map((x, i) => `<button class="btn" data-wzsub="${i}">${escapeHtml(x.label)}</button>`).join('')}
        <span style="flex:1"></span>
        ${changedAll ? '<button id="wzReset" class="btn">最初の状態に戻す</button>' : ''}
        <button id="wzClose" class="btn">閉じる</button>
        <button id="wzNext" class="btn btn-primary btn-large">${step < 5 ? '次へ →' : 'じっくり生成をはじめる'}</button>
      </div>
    </div>`;
    const $ = (id) => modal.querySelector('#' + id);
    if ($('wzPrev')) $('wzPrev').addEventListener('click', () => {
      // このページでやったことは取り消してから戻る
      if (!same(stepSnap, snap())) restoredMsg('このページでの変更を取り消しました', restore(stepSnap, stepRec, stepOwn, stepRedo));
      step--; newStepSnap(); render();
    });
    if ($('wzUndo')) $('wzUndo').addEventListener('click', () => {
      restoredMsg('このページでの変更を取り消しました', restore(stepSnap, stepRec, stepOwn, stepRedo)); stepOwn = new Set(); stepRedo = null; render();
    });
    if ($('wzReset')) $('wzReset').addEventListener('click', () => {
      const kept = restore(openSnap, openRec, openOwn, openRedo); openOwn.clear(); openRedo = null; newStepSnap();
      restoredMsg('ウィザードを開く前の状態に戻しました', kept); render();
    });
    if ($('wzClose')) $('wzClose').addEventListener('click', () => {
      if (!same(openSnap, snap())) {
        if (!confirm('ここで変えた設定は残ります。\n\n［OK］変更を残して閉じる\n［キャンセル］閉じずに続ける')) return;
      }
      modal.remove();
    });
    if ($('wzNext')) $('wzNext').addEventListener('click', () => {
      if (step < 5) { step++; newStepSnap(); render(); return; }
      modal.remove();
      const g = document.getElementById('btnGenerate'); if (g) g.click();
    });
    modal.querySelectorAll('[data-wzsub]').forEach(btn => btn.addEventListener('click', () => {
      const x = (b.sub || [])[parseInt(btn.dataset.wzsub)];
      if (!x) return;
      if (x.go) { gotoTab(x.go); return; }
      if (x.run) { x.run(); }
    }));
    modal.querySelectorAll('[data-wzfix]').forEach(btn => btn.addEventListener('click', () => {
      const r = (b.fixes || [])[parseInt(btn.dataset.wzfix)];
      if (r && r.act && applyNextAct(r.act, { inWizard: true, onRecord: (l, redoBefore) => {
        if (!stepOwn.size) stepRedo = _redoSaveForSnap(redoBefore);
        if (!openOwn.size) openRedo = _redoSaveForSnap(redoBefore);
        stepOwn.add(l); openOwn.add(l);
      } })) { autoSave(); refreshAllUI(); toast('直しました', 'success'); render(); }
    }));
    if (b.after) b.after();
  };
  document.body.appendChild(modal);
  modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });
  render();
}
