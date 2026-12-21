/* ===========================================
   optimizer.js - 焼きなまし法による最適化エンジン
   =========================================== */

/**
 * スタッフの責任者優先度を返す（数値が小さいほど優先）
 * viceManager=1, chief=2, leader=3, staff=4
 */
function getStaffPriority(s) {
  const p = { viceManager: 1, chief: 2, leader: 3, staff: 4 };
  return p[s.positionType] !== undefined ? p[s.positionType] : 4;
}

/**
 * countForStaff なシフトキー一覧（研修除く）を動的に取得
 * 最適化ループ中は shiftTypes が変わらないためメモ化して 250k 回のアロケーションを回避する。
 * optimizeSchedule の先頭で _shiftKeysCache = null してリセットすること。
 */
let _shiftKeysCache = null;
function getWorkShiftKeys() {
  if (!_shiftKeysCache) {
    _shiftKeysCache = AppState.shiftTypes.filter(t => t.countForStaff && !t.isTraining).map(t => t.key);
  }
  return _shiftKeysCache;
}

// 同じ時間帯に必要人数を超えて配置してはいけないシフト（責任者・総務）
const SOLO_SHIFT_KEYS = ['早責', '遅責', '早総務', '遅総務'];

// 部門別最適化中のスタッフ・必要人数（AppState を書き換えると実行中の保存で
// データが破損するため、optimizer 内部変数で切り替える）
let _optStaff = null, _optReqs = null, _optDailyReqs = null;
function optStaff()      { return _optStaff      || AppState.staff; }
function optReqs()       { return _optReqs       || AppState.roleRequirements; }
function optDailyReqs()  { return _optDailyReqs  || AppState.dailyRequirements || {}; }
// 日別必要人数（per-day override → デフォルト req の順で参照）
function optDayReq(sh, d) { return getDayReq(optReqs(), optDailyReqs(), sh, d); }

/**
 * シフト最適化のメインエントリ
 * 部門（社員/キャスト）ごとに独立して最適化し、結果をマージする
 */
async function optimizeSchedule(progressCallback) {
  const groups = getDepartmentGroups(AppState.staff);

  const mergedShifts = {};
  let totalScore = 0;
  const allViolations = [];

  try {
    for (let gi = 0; gi < groups.length; gi++) {
      const g = groups[gi];
      // 部門のスタッフ・必要人数を optimizer 内部変数に設定して既存パイプラインを実行
      _optStaff     = g.staff;
      _optReqs      = g.reqs;
      _optDailyReqs = g.dailyReqs;
      const groupProgress = (pct, msg) => {
        const mapped = Math.floor((gi * 100 + pct) / groups.length);
        const label  = groups.length > 1 ? `【${g.label}】${msg}` : msg;
        progressCallback && progressCallback(mapped, label);
      };
      const res = await optimizeGroupSchedule(groupProgress);
      Object.assign(mergedShifts, res.shifts);
      totalScore += res.score;
    }
  } finally {
    _optStaff     = null;
    _optReqs      = null;
    _optDailyReqs = null;
  }

  AppState.shifts     = mergedShifts;
  markSurplusRest(AppState.shifts); // 公休を目標数ちょうどにし、余った休みを「余」に振り分ける
  // 最終保証: 部門ごとに人員不足を全体盤面で潰す（実ロックのみ尊重）
  groups.forEach(g => forceFillUnderstaffingReal(AppState.shifts, g.staff, g.reqs, g.dailyReqs));
  // 強制フィルが生んだ単発出勤・切替を掃除（違反件数が減る手だけ採用＝人員不足は増えない）
  violationPolish(AppState.shifts, 4);
  groups.forEach(g => forceFillUnderstaffingReal(AppState.shifts, g.staff, g.reqs, g.dailyReqs));
  // なお残る不足は二部マッチングで確実に埋める（多段の玉突きも解く）
  groups.forEach(g => guaranteeDayStaffingReal(AppState.shifts, g.staff, g.reqs, g.dailyReqs));
  // 総合仕上げ: 🔴も🟡も含めて総数を減らす（人員不足は毎回再保証・悪化なし）
  AppState.violations = finalPolishLoop(AppState.shifts, groups, 6);
  AppState.generated  = true;

  // restPairBonus でスコアが負になり得るため、成功判定は違反件数で行う
  return { score: totalScore, violations: AppState.violations, success: AppState.violations.length === 0 };
}

/**
 * 公休を目標数（maxOff）ちょうどに整え、超過分の休みを「余」（余剰）に振り替える。
 * - 希望休・固定で入れた公休は必ず公休のまま残す（意図した休みのため）
 * - 有給（有）はそのまま（別枠）
 * これにより「公休は設定数を全部消化」「余った人員は余で可視化」を実現する。
 */
function markSurplusRest(shifts) {
  const staff = AppState.staff || [];
  const days  = getDaysInMonth(AppState.settings.targetMonth);
  staff.forEach(s => {
    if (!shifts[s.id]) return;
    const quota = s.maxOff || 0;
    let lockedPublic = 0;
    const freePublicDays = [];
    for (let d = 1; d <= days; d++) {
      const sh = shifts[s.id][d] || '';
      if (!isPublicOff(sh)) continue; // 公休系のみ対象（有給・余は対象外）
      const locked = isPublicOff((AppState.requests[s.id]    || {})[d]) ||
                     isPublicOff((AppState.fixedShifts[s.id] || {})[d]);
      if (locked) lockedPublic++;
      else freePublicDays.push(d);
    }
    // 目標公休数のうち、固定分を除いた残りだけを公休として残し、超過分は「余」にする。
    // 「余」は月末に固まらないよう、対象日を月内に均等に散らす。
    const N       = freePublicDays.length;
    const keep    = Math.max(0, quota - lockedPublic);
    const convert = Math.max(0, N - keep); // 余にする日数
    if (convert > 0) {
      const surplusIdx = new Set();
      for (let i = 0; i < convert; i++) {
        surplusIdx.add(Math.min(N - 1, Math.floor((i + 0.5) * N / convert)));
      }
      // 端数で重複したら前から補充してちょうど convert 個にする
      let j = 0;
      while (surplusIdx.size < convert && j < N) { surplusIdx.add(j); j++; }
      freePublicDays.forEach((d, idx) => {
        if (surplusIdx.has(idx)) shifts[s.id][d] = '余';
      });
    }
  });
}

/**
 * エラー箇所だけを再最適化する「修復」エントリ
 * - 現在の AppState.shifts を種（seed）にする
 * - 違反に関係するセル（＋前後日）だけロックを外し、それ以外は固定して動かさない
 * - 違反件数が減った時だけ採用し、悪化した場合は元に戻す（絶対に悪くしない）
 */
async function repairSchedule(progressCallback) {
  const origShifts     = deepCopyShifts(AppState.shifts || {});
  const origViolations = checkViolations(origShifts);
  if (origViolations.length === 0) {
    AppState.violations = origViolations;
    return { score: 0, violations: [], success: true, improved: false, before: 0, after: 0 };
  }

  const days     = getDaysInMonth(AppState.settings.targetMonth);
  const groups   = getDepartmentGroups(AppState.staff);
  const MAX_PASS = 8;          // 改善が止まるまで最大8回
  const RADIUS   = [1, 2, 3];  // 段階レベルごとの前後日ウィンドウ
  const FULL_LEVEL = 3;        // レベル3以上は部門全体を解放して全面再最適化

  // 現在の最良（seed）から1パス修復する内部関数。level が上がるほど動かす範囲を広げる。
  const onePass = async (seedShifts, seedViolations, level, passLabel) => {
    const merged = deepCopyShifts(seedShifts);
    const radius = RADIUS[Math.min(level, RADIUS.length - 1)];
    const full   = level >= FULL_LEVEL;
    try {
      for (let gi = 0; gi < groups.length; gi++) {
        const g        = groups[gi];
        const groupIds = new Set(g.staff.map(s => s.id));
        const cells    = new Set();
        const staffAll = new Set();
        const addCell  = (sid, d) => {
          for (let dd = d - radius; dd <= d + radius; dd++) {
            if (dd >= 1 && dd <= days) cells.add(sid + ':' + dd);
          }
        };
        if (full) {
          // 全面再最適化: 部門の全スタッフを解放（希望休・固定は optimizeGroupSchedule 側で保持）
          g.staff.forEach(s => staffAll.add(s.id));
        } else {
          seedViolations.forEach(v => {
            if (v.staffId && groupIds.has(v.staffId)) {
              if (v.day === 0) staffAll.add(v.staffId);
              else addCell(v.staffId, v.day);
            } else if (!v.staffId && v.day >= 1) {
              g.staff.forEach(s => addCell(s.id, v.day));
            }
          });
        }
        if (cells.size === 0 && staffAll.size === 0) continue;

        _optStaff = g.staff; _optReqs = g.reqs; _optDailyReqs = g.dailyReqs;
        const groupProgress = (pct, msg) => {
          const mapped = Math.floor((gi * 100 + pct) / groups.length);
          progressCallback && progressCallback(mapped, `${passLabel} ` + msg);
        };
        const res = await optimizeGroupSchedule(groupProgress, { seedShifts, cells, staffAll });
        Object.assign(merged, res.shifts);
      }
    } finally {
      _optStaff = null; _optReqs = null; _optDailyReqs = null;
    }
    markSurplusRest(merged); // 修復後も公休ちょうど＋余に整える
    // 最終保証: 修復後も人員不足を全体盤面で潰す（実ロックのみ尊重）
    groups.forEach(g => forceFillUnderstaffingReal(merged, g.staff, g.reqs, g.dailyReqs));
    groups.forEach(g => guaranteeDayStaffingReal(merged, g.staff, g.reqs, g.dailyReqs));
    return { shifts: merged, violations: checkViolations(merged) };
  };

  // 「焼きなまし修復 ⇄ 違反狙い撃ち仕上げ」を最大2周まで往復して粘る
  let bestShifts     = origShifts;
  let bestViolations = origViolations;
  const scope = ['狭い範囲', 'やや広い範囲', '広い範囲', '全面見直し'];
  for (let cycle = 0; cycle < 2 && bestViolations.length > 0; cycle++) {
    // フェーズ1: 焼きなまし修復（停滞したら範囲を段階的に拡大）
    let level = 0;
    for (let pass = 0; pass < MAX_PASS && bestViolations.length > 0; pass++) {
      const label = `修復中 ${pass + 1}回目（${scope[Math.min(level, 3)]}）｜ 残りエラー ${bestViolations.length}件 →`;
      const r = await onePass(bestShifts, bestViolations, level, label);
      if (better3(key3Of(r.violations), key3Of(bestViolations))) {
        bestShifts = r.shifts; bestViolations = r.violations;
        level = 0; // 改善したら再び狭い範囲（安く速い）に戻す
      } else {
        level++;                    // 停滞 → 範囲を広げて再挑戦
        if (level > FULL_LEVEL) break; // 全面再最適化でも減らなければ終了
      }
      progressCallback && progressCallback(
        Math.min(99, Math.floor(((pass + 1) / MAX_PASS) * 100)),
        `修復中… 残りエラー ${bestViolations.length}件（${pass + 1}回目まで完了）`);
    }

    // フェーズ2: 違反狙い撃ち仕上げ（1マス置換・2日交換・同日2人交換）
    if (bestViolations.length > 0) {
      progressCallback && progressCallback(99, `最終仕上げ（違反狙い撃ち）… 残り ${bestViolations.length}件`);
      await sleep(0);
      const beforePolish = bestViolations.length;
      bestViolations = violationPolish(bestShifts, 4);
      // 仕上げで公休が目標超過になった分を「余」に整える（悪化したら戻す）
      const preSurplus = deepCopyShifts(bestShifts);
      markSurplusRest(bestShifts);
      const nv = checkViolations(bestShifts);
      if (!better3(key3Of(bestViolations), key3Of(nv))) bestViolations = nv; // 悪化しなければ採用
      else { for (const sid in preSurplus) bestShifts[sid] = preSurplus[sid]; }
      // 仕上げで改善がなければ、もう1周しても同じなので終了
      if (bestViolations.length >= beforePolish) break;
    }
  }
  progressCallback && progressCallback(100, `修復完了 — 残りエラー ${bestViolations.length}件`);

  AppState.generated = true;
  const improved   = better3(key3Of(bestViolations), key3Of(origViolations));
  const finalShifts = improved ? bestShifts : origShifts;
  // 最後の一手（無条件）: 採用する盤面の人員不足を必ず潰す。修復の採否が
  // 「違反総数」基準のため、総数が少ない代わりに不足の残る案を選びうるのを補償する。
  groups.forEach(g => guaranteeDayStaffingReal(finalShifts, g.staff, g.reqs, g.dailyReqs));
  // 総合仕上げ: 🔴も🟡も含めて総数を減らす（人員不足は毎回再保証・悪化なし）
  const finalViolations = finalPolishLoop(finalShifts, groups, 6);
  AppState.shifts     = finalShifts;
  AppState.violations = finalViolations;
  return { score: finalViolations.length, violations: finalViolations,
           success: finalViolations.length === 0, improved: finalViolations.length < origViolations.length,
           before: origViolations.length, after: finalViolations.length };
}

/** 修復仕上げ用: そのセルが動かせるか（希望休・固定・有給は不可） */
function _polishMovable(shifts, sid, d) {
  const req = (AppState.requests[sid] || {})[d];
  if (req && (isOff(req) || isWork(req))) return false;
  if ((AppState.fixedShifts[sid] || {})[d]) return false;
  if ((shifts[sid] || {})[d] === '有') return false; // 有給は消さない
  return true;
}

/**
 * 違反件数そのものを目的関数にした狙い撃ち探索。
 * 各違反の周辺で ①1マス置換 ②同一人物の2日交換 ③同日2人交換 を試し、
 * checkViolations の件数が減る手だけ採用する（悪化ゼロ保証）。
 * スコア関数では拾いきれない「2手で直る」違反を確実に削る。
 * @returns {Array} 仕上げ後の violations
 */
/**
 * 人数を一切変えずにリズム違反だけを削る仕上げ。
 * 「同じ日に働く2人の役割を入れ替える」手だけを使うため、各役職の人数は
 * 常に不変 ＝ 人員不足・スキル不足を絶対に増やさない。人員不足の最終保証の
 * 後に安全に走らせて、切替（連勤中の時間帯切替）・遅→休→早 などを掃除する。
 * @returns {Array} 掃除後の violations
 */
// 🔴絶対NG扱いの違反タイプ（表示側の分類と揃える）。単発出勤も含む。
// 6連勤以上はコンプライアンス違反（5連勤までは可）。連勤上限の設定とは関係なく、
// 6日以上続いたら必ず違反として扱う。前月末からの連勤と、半休の日も出勤に数える。
const COMPLIANCE_CONS_DAYS = 6;

const MUST_TYPES_OPT = new Set([
  'understaff', 'skill-late', 'consecutive', 'resp-duplicate', 'hierarchy',
  'vicemanager-absent', 'single-work', 'pref-mismatch', 'role-mismatch',
  'event-absent', 'night-after-work',
  'off-count', 'late-early', // ユーザー要望: 公休不足・遅→早(休みなし) も絶対NG
  'day-skill',               // 日ごとに要るスキル（v264）
]);
// 設定不可（安全のため常に既定）のルール: 人員不足・公休不足・連勤超過・担当外シフト・日ごとに要るスキル（v264）。
const RULE_LOCKED = new Set(['understaff', 'off-count', 'consecutive', 'role-mismatch', 'day-skill']);
// ルールの強弱レベルを取得: 'off' | 'should' | 'must'。
// 固定ルールと未設定は既定分類（MUST_TYPES_OPT にあれば must、無ければ should）。
function getRuleLevel(type) {
  if (!RULE_LOCKED.has(type)) {
    const cfg = (AppState.settings && AppState.settings.ruleLevels) || {};
    const v = cfg[type];
    if (v === 'off' || v === 'should' || v === 'must') return v;
  }
  return MUST_TYPES_OPT.has(type) ? 'must' : 'should';
}
// エラーの種類 → 画面に出す日本語名。内部名（balance-diff など）を
// そのまま表示してしまうことがあったので、一か所にまとめて引けるようにする。
// 1つのルールに1つの名前（v268）: ①の「ルールごとの強弱」・エラーの原因まとめ・エラー解消プラン・AI診断も、
// この表から名前を引く（前は①とエラーで15組の名前が違い、エラーを見ても①で同じルールを探せなかった）。
const VIOLATION_LABEL = {
  'understaff':        '人員不足',
  'overstaff':         '定数オーバー',
  'off-count':         '公休数不足',
  'offShort':          '公休の不足日数',
  'paid':              '有給の日数のずれ',   // v268: 少ないときも多いときも出る（前は「有給が消化できない」）
  'consecutive':       '連勤超過',
  'band-switch':       '早遅の切り替え回数',
  'late-early':        '遅→早（休みなし）',
  'category-switch':   '連勤中の時間帯切替',
  'bad-rest':          '遅→休→早',
  'long-rest':         '連休が長すぎる',
  'pair-rest':         '遅→早は2連休（個人ルール）',
  'pair-rest-count':   '連休の回数不足',
  'single-work':       '単発出勤',
  'single-off':        '単発休み',
  'balance-diff':      '早遅バランスのずれ',
  'hierarchy':         '責任者の順位',
  'skill-late':        'スキル不足',
  'skill-short':       'スキル目標に不足',
  'role-mismatch':     '担当外シフト',
  'pref-mismatch':     '早遅希望と不一致',
  'resp-duplicate':    '責任者・総務の重複',
  'vicemanager-absent': '副店長不在',
  'special-day':       '特別日の副店長',
  'event-absent':      '行事日に対象者が休み',
  'night-after-work':  '夜勤明けの出勤',
  'day-skill':         '日ごとに要るスキル',
  'rest-style':        '休み方の希望',
  'weekend-pref':      '土日休み希望',
};
function getViolationLabel(type) { return VIOLATION_LABEL[type] || 'その他のルール'; }

// そのルールが有効か（off でない）。スコアのペナルティ抑制に使う。
function ruleOn(type) { return getRuleLevel(type) !== 'off'; }
// 🔴（must）扱いの違反数。設定でmustにした/した分を動的に数える。
function countMustVios(vios) { return vios.filter(v => getRuleLevel(v.type) === 'must').length; }

// 最優先3項目（ユーザー要望で絶対0）: 人員不足・公休不足・連勤超過。
// 仕上げ・揺さぶりの採否はこの3項目を最優先し、次に🔴総数、最後に総違反数で比較する
// （🟡は残ってよいので、🟡を増やしてでも最優先3項目を消す判断ができるようにする）。
const P3_TYPES_OPT = new Set(['understaff', 'off-count', 'consecutive']);
function countP3Vios(vios) { return vios.filter(v => P3_TYPES_OPT.has(v.type)).length; }
// 辞書式キー [最優先3, 🔴総数, 総違反数]。小さいほど良い
function key3Of(vios) { return [countP3Vios(vios), countMustVios(vios), vios.length]; }
function better3(a, b) { for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) return a[i] < b[i]; } return false; }

/**
 * 🔴リズム違反（単発出勤・連勤超過）を、人数を変えずに解消する専用処理。
 * 違反者 X をある1日休ませ、その枠を「同じ日に休んでいて前後どちらかで働いている」
 * 同僚 Y に渡す。役職の人数は不変なので人員不足は増えない。
 *  - 単発出勤: 孤立した勤務日(その日)で X を休ませる
 *  - 連勤超過: 連勤ブロックの途中の日で X を休ませて連勤を断ち切る
 * 🔴違反が減る入替だけを採用する。
 * @returns {Array} 処理後の violations
 */
function eliminateSingleWork(shifts, staffList, reqs, dailyReqs) {
  const days = getDaysInMonth(AppState.settings.targetMonth);
  const allowedOf = {};
  staffList.forEach(s => {
    let base = (s.allowedShifts || []).filter(sh => {
      const t = AppState.shiftTypes.find(t => t.key === sh);
      return t && !t.isTraining;
    });
    if (s.prefs && s.prefs.length > 0) {
      const f = base.filter(sh => {
        if (isEarly(sh) && !s.prefs.includes('早可')) return false;
        if (isLate(sh)  && !s.prefs.includes('遅可')) return false;
        return true;
      });
      if (f.length) base = f;
    }
    allowedOf[s.id] = base;
  });
  const idset = new Set(staffList.map(s => s.id));
  // その日に X を休ませ、枠を休んでいる同僚 Y に渡す（人数不変で🔴が減れば採用）
  const tryRestAndHandoff = (X, d, curMust) => {
    if (!_polishMovable(shifts, X, d) || !isWork(shifts[X][d])) return null;
    const role = shifts[X][d];
    // 優先順: ①休みが余っている人（余セル or 公休が目標超過 → 渡しても公休不足にならない）
    //         ②前後どちらかで働いている人（渡した先が新たな単発出勤にならない）
    const cands = staffList
      .filter(Y => Y.id !== X && _polishMovable(shifts, Y.id, d) &&
                   !isWork(shifts[Y.id][d]) && (allowedOf[Y.id] || []).includes(role))
      .sort((a, b) => {
        const surplus = s => (shifts[s.id][d] === '余' ||
                              countOff(shifts, s, days) > (s.maxOff || 0)) ? 0 : 1;
        const adj = s => ((d > 1 && isWork(shifts[s.id][d - 1])) ||
                          (d < days && isWork(shifts[s.id][d + 1]))) ? 0 : 1;
        return (surplus(a) - surplus(b)) || (adj(a) - adj(b));
      });
    for (const Y of cands) {
      const bx = shifts[X][d], by = shifts[Y.id][d];
      shifts[X][d] = '休'; shifts[Y.id][d] = role;
      const nv = checkViolations(shifts), nm = countMustVios(nv);
      if (nm < curMust.must) return { nv, nm }; // 🔴が確実に減る手だけ採用
      shifts[X][d] = bx; shifts[Y.id][d] = by;                     // 改善しなければ戻す
    }
    return null;
  };
  // 玉突き再配置: 休ませる同僚が直接いなくても、X を休ませて空いた枠を
  // 二部マッチングで連鎖的に埋め直す（働いている人が役を移り、最終的に余の人が入る）。
  // guaranteeDayStaffingReal は不足日だけを対象にし、余から先に埋めるので、
  // 人員不足0を保ったまま連鎖の受け渡しで X を休ませられる。辞書式で改善時のみ採用。
  const tryRestViaCascade = (X, d, curMust) => {
    if (!_polishMovable(shifts, X, d) || !isWork(shifts[X][d])) return null;
    const snap = deepCopyShifts(shifts);
    shifts[X][d] = '休';
    guaranteeDayStaffingReal(shifts, staffList, reqs, dailyReqs); // 空いた枠を連鎖で再充足
    const nv = checkViolations(shifts), nm = countMustVios(nv);
    // 🔴総数が「確実に減る」ときだけ採用。連勤を1つ消す代わりに副店長不在などの
    // 別の🔴を作る（🔴総数が変わらない）トレードは禁止 ＝ 玉突きで悪化させない。
    if (nm < curMust) return { nv, nm };
    for (const sid in snap) shifts[sid] = snap[sid]; // 改善しなければ全面復帰
    return null;
  };
  let vios = checkViolations(shifts);
  let must = countMustVios(vios);
  for (let guard = 0; guard < 16; guard++) {
    let changed = false;
    const targets = vios.filter(v =>
      (v.type === 'single-work' || v.type === 'consecutive' || v.type === 'off-count') &&
      v.staffId && idset.has(v.staffId));
    // 最優先3項目（人員不足はguaranteeが担当）: 連勤超過・公休不足を単発より先に処理
    const TP = { 'consecutive': 0, 'off-count': 0, 'single-work': 1 };
    targets.sort((a, b) => (TP[a.type] ?? 2) - (TP[b.type] ?? 2));
    for (const v of targets) {
      const X = v.staffId;
      // 休ませる候補日: 単発はその日、連勤はブロック途中、公休不足は全出勤日
      let candDays;
      if (v.type === 'single-work') {
        candDays = [v.day];
      } else if (v.type === 'consecutive') {
        let a = v.day; while (a > 1 && isWork(shifts[X][a - 1])) a--;
        let b = v.day; while (b < days && isWork(shifts[X][b + 1])) b++;
        candDays = [];
        for (let d = a + 1; d <= b; d++) candDays.push(d); // 先頭は避け、途中で断つ
      } else if (v.type === 'off-count') {
        // 公休不足: 出勤している全日を候補に、余裕のある同僚へ枠を渡して X を休ませる
        candDays = [];
        for (let d = 1; d <= days; d++) if (isWork(shifts[X][d])) candDays.push(d);
      } else {
        candDays = [v.day - 1, v.day].filter(d => d >= 1);
      }
      for (const d of candDays) {
        const r = tryRestAndHandoff(X, d, { must, total: vios.length });
        if (r) { vios = r.nv; must = r.nm; changed = true; break; }
      }
      // 直接の受け渡しで無理な連勤超過・公休不足は、玉突き再配置（多段の受け渡し）で断つ。
      // X を休ませ、空いた枠を二部マッチングで連鎖的に埋め直す。余から充足するので
      // 新たな公休不足を作りにくく、人員不足0も保たれる。
      if (!changed && (v.type === 'consecutive' || v.type === 'off-count')) {
        let tries = 0;
        for (const d of candDays) {
          if (tries++ >= 8) break; // 1違反あたり最大8日まで（総当たりの暴走防止）
          const r = tryRestViaCascade(X, d, must); // 現在の🔴総数より確実に減る手だけ採用
          if (r) { vios = r.nv; must = r.nm; changed = true; break; }
        }
      }
      // 単発出勤は逆方向も試す: 隣の日に X の出勤を伸ばして連勤化する
      // （X がその日働く代わりに、働いていた Y を休ませる。人数は不変）
      if (!changed && v.type === 'single-work') {
        for (const d of [v.day - 1, v.day + 1]) {
          if (d < 1 || d > days) continue;
          if (!_polishMovable(shifts, X, d) || isWork(shifts[X][d])) continue;
          for (const Y of staffList) {
            if (Y.id === X || !_polishMovable(shifts, Y.id, d)) continue;
            const role = shifts[Y.id][d];
            if (!isWork(role) || !(allowedOf[X] || []).includes(role)) continue;
            const bx = shifts[X][d], by = shifts[Y.id][d];
            shifts[X][d] = role; shifts[Y.id][d] = '休';
            const nv = checkViolations(shifts), nm = countMustVios(nv);
            if (nm < must) { vios = nv; must = nm; changed = true; break; }
            shifts[X][d] = bx; shifts[Y.id][d] = by;
          }
          if (changed) break;
        }
      }
      if (changed) break;
    }
    if (!changed) break;
  }
  return vios;
}

/**
 * 固定セル境界の遅番を直す専用パス。
 * 「翌日が固定の研修/早番系」なのに当日が遅番だと、遅→研/遅→早のエラーが
 * 必ず出る。当日の遅番を、同じ日に早番系で働く人と役割交換して解消する。
 * 同日の勤務者同士の交換なので各役職の人数は不変（🔴に影響しない）。
 * 各境界は1回だけ処理するためループしない。
 * @returns {Array} 処理後の violations
 */
function fixLockedBoundaryLates(shifts) {
  const staff = AppState.staff || [];
  const days  = getDaysInMonth(AppState.settings.targetMonth);
  const candsOf = {};
  staff.forEach(s => {
    let base = (s.allowedShifts || []).filter(sh => {
      const t = AppState.shiftTypes.find(t => t.key === sh);
      return t && !t.isTraining;
    });
    if (s.prefs && s.prefs.length > 0) {
      const f = base.filter(sh => {
        if (isEarly(sh) && !s.prefs.includes('早可')) return false;
        if (isLate(sh)  && !s.prefs.includes('遅可')) return false;
        return true;
      });
      if (f.length) base = f;
    }
    candsOf[s.id] = base;
  });
  const isLockedCell = (sid, d) =>
    !!(AppState.fixedShifts[sid] || {})[d] ||
    (() => { const rq = (AppState.requests[sid] || {})[d]; return rq && (isOff(rq) || isWork(rq)); })();

  let vios = checkViolations(shifts);
  for (const s of staff) {
    for (let d = 1; d < days; d++) {
      const nx = shifts[s.id][d + 1];
      // 翌日が「固定の早番系（研修含む）」で、当日が動かせる遅番のとき
      if (!isLockedCell(s.id, d + 1) || !isWork(nx) || !isEarlyCategory(nx)) continue;
      const cur = shifts[s.id][d];
      if (!isLate(cur) || !_polishMovable(shifts, s.id, d)) continue;
      // 同じ日に早番系で働く人と役割交換
      for (const p of staff) {
        if (p.id === s.id || !_polishMovable(shifts, p.id, d)) continue;
        const pv = shifts[p.id][d];
        if (!isWork(pv) || !isEarlyCategory(pv) || isTraining(pv)) continue;
        if (!candsOf[s.id].includes(pv) || !candsOf[p.id].includes(cur)) continue;
        shifts[s.id][d] = pv; shifts[p.id][d] = cur;
        const nv = checkViolations(shifts);
        if (nv.length < vios.length) { vios = nv; break; }
        shifts[s.id][d] = cur; shifts[p.id][d] = pv; // 減らなければ戻す
      }
    }
  }
  return vios;
}

/**
 * 🔴絶対NGを最優先で消す同日役割交換パス。
 * 同じ日に働く2人の役割を交換する（人数不変）。🔴が1件でも減るなら、
 * 代わりに🟡（切替・リズム）が増えても採用する。
 * 例: 営業スキルが遅番に足りない日、早番にいる営業持ちと遅番の非保有者を交換。
 * @returns {Array} 処理後の violations
 */
function mustFirstSwapPolish(shifts, maxRounds) {
  const staff = AppState.staff || [];
  const days  = getDaysInMonth(AppState.settings.targetMonth);
  const candsOf = {};
  staff.forEach(s => {
    let base = (s.allowedShifts || []).filter(sh => {
      const t = AppState.shiftTypes.find(t => t.key === sh);
      return t && !t.isTraining;
    });
    if (s.prefs && s.prefs.length > 0) {
      const f = base.filter(sh => {
        if (isEarly(sh) && !s.prefs.includes('早可')) return false;
        if (isLate(sh)  && !s.prefs.includes('遅可')) return false;
        return true;
      });
      if (f.length) base = f;
    }
    candsOf[s.id] = base;
  });
  let vios = checkViolations(shifts);
  let must = countMustVios(vios);
  for (let round = 0; round < (maxRounds || 10) && must > 0; round++) {
    let changed = false;
    const mustVios = vios.filter(v => MUST_TYPES_OPT.has(v.type) && v.day >= 1);
    for (const v of mustVios) {
      for (let d = Math.max(1, v.day - 1); d <= Math.min(days, v.day + 1) && !changed; d++) {
        for (let i = 0; i < staff.length && !changed; i++) {
          const A = staff[i];
          if (!_polishMovable(shifts, A.id, d)) continue;
          const va = shifts[A.id][d];
          if (!isWork(va)) continue;
          for (let j = i + 1; j < staff.length; j++) {
            const B = staff[j];
            if (!_polishMovable(shifts, B.id, d)) continue;
            const vb = shifts[B.id][d];
            if (!isWork(vb) || va === vb) continue;
            if (!candsOf[A.id].includes(vb) || !candsOf[B.id].includes(va)) continue;
            shifts[A.id][d] = vb; shifts[B.id][d] = va;
            const nv = checkViolations(shifts), nm = countMustVios(nv);
            if (nm < must) { vios = nv; must = nm; changed = true; break; }
            shifts[A.id][d] = va; shifts[B.id][d] = vb;
          }
        }
      }
      // スキル不足: 保有者が全員働いていても足りない日は、休んでいる保有者に
      // 非保有者の枠を引き継がせ、非保有者を休ませる（人数不変）
      if (!changed && v.type === 'skill-late') {
        const d = v.day;
        // v271 で文の後ろに「研修（「研」）に入っている…」を足したので、その前の部分だけでスキルを探す（足す前の文と同じ探し方）
        const head = (v.message || '').split('）。')[0];
        const sk = (AppState.skills || []).find(k => head && head.includes(k.name));
        const skName = sk ? sk.name : null;
        const target = (sk && sk.target) === 'early' ? 'early' : 'late';
        // スキルの人数に数えるシフト（v271。研修・人数に数えないシフトは除く。検査と同じ）
        const inBand = sh => isSkillCountShift(sh) && (target === 'early' ? isEarlyCategory(sh) : isLate(sh));
        if (skName) {
          const holders = staff.filter(s => (s.skills || []).includes(skName) &&
            _polishMovable(shifts, s.id, d) && !isWork(shifts[s.id][d]));
          const nonHolders = staff.filter(s => !(s.skills || []).includes(skName) &&
            _polishMovable(shifts, s.id, d) && isWork(shifts[s.id][d]) && inBand(shifts[s.id][d]));
          for (const H of holders) {
            for (const N of nonHolders) {
              const role = shifts[N.id][d];
              if (!candsOf[H.id].includes(role)) continue;
              const bh = shifts[H.id][d], bn = shifts[N.id][d];
              shifts[H.id][d] = role; shifts[N.id][d] = '休';
              const nv = checkViolations(shifts), nm = countMustVios(nv);
              if (nm < must) { vios = nv; must = nm; changed = true; break; }
              shifts[H.id][d] = bh; shifts[N.id][d] = bn;
            }
            if (changed) break;
          }
        }
      }
      if (changed) break;
    }
    if (!changed) break;
  }
  return vios;
}

/**
 * 総合仕上げ: 🔴も🟡も含めて違反総数を減らすことを目指し、各種の掃除を
 * 収束するまで反復する。各パスは「違反が減る手だけ」採用し、人員不足は
 * 毎回 guaranteeDayStaffingReal で再保証するため増えない。最良盤面を保持し、
 * 改善が止まったら最良に戻して終了する（悪化しない）。
 * @returns {Array} 最終 violations
 */
function finalPolishLoop(shifts, groups, maxRounds) {
  const staff = AppState.staff || [];
  const days  = getDaysInMonth(AppState.settings.targetMonth);
  const guard = () => groups.forEach(g =>
    guaranteeDayStaffingReal(shifts, g.staff, g.reqs, g.dailyReqs));
  const single = () => groups.forEach(g =>
    eliminateSingleWork(shifts, g.staff, g.reqs, g.dailyReqs));

  // 各スタッフの担当可能シフト（研修除外・prefs適合）
  const candsOf = {};
  staff.forEach(s => {
    let base = (s.allowedShifts || []).filter(sh => {
      const t = AppState.shiftTypes.find(t => t.key === sh); return t && !t.isTraining;
    });
    if (s.prefs && s.prefs.length > 0) {
      const f = base.filter(sh => {
        if (isEarly(sh) && !s.prefs.includes('早可')) return false;
        if (isLate(sh)  && !s.prefs.includes('遅可')) return false;
        return true;
      });
      if (f.length) base = f;
    }
    candsOf[s.id] = base;
  });

  // 磨きひとまとめ（各パスは違反が減る手だけ採用。人員不足は毎回再保証）
  const polishOnce = () => {
    violationPolish(shifts, 4);
    guard();
    single();
    fixLockedBoundaryLates(shifts);
    mustFirstSwapPolish(shifts, 8);
    return sameDaySwapPolish(shifts, 12); // 掃除後の violations 配列を返す
  };

  // 揺さぶり: 同じ日に働く2人の役割をランダムに入れ替える（人数不変＝人員不足を作らない）。
  // 違反日周辺を優先的に狙って、局所最適から抜け出しやすくする。
  const perturb = (n, vios) => {
    const vdays = vios.filter(v => v.day >= 1).map(v => v.day);
    for (let k = 0; k < n; k++) {
      const d = (vdays.length && Math.random() < 0.7)
        ? vdays[Math.floor(Math.random() * vdays.length)]
        : Math.floor(Math.random() * days) + 1;
      const workers = staff.filter(s => _polishMovable(shifts, s.id, d) && isWork(shifts[s.id][d]));
      if (workers.length < 2) continue;
      const A = workers[Math.floor(Math.random() * workers.length)];
      const B = workers[Math.floor(Math.random() * workers.length)];
      if (A.id === B.id) continue;
      const va = shifts[A.id][d], vb = shifts[B.id][d];
      if (va === vb || !candsOf[A.id].includes(vb) || !candsOf[B.id].includes(va)) continue;
      shifts[A.id][d] = vb; shifts[B.id][d] = va;
    }
  };

  // まず磨いて基準を作る
  let bestVios  = polishOnce();
  let bestKey   = key3Of(bestVios);            // [最優先3, 🔴総数, 総違反数]
  let bestBoard = deepCopyShifts(shifts);

  // 軽い basin hopping: 揺さぶり→再磨き。辞書式キーで改善したら採用、しなければ最良へ
  // 戻す（絶対に悪化しない）。最優先3項目(不足/公休/連勤)を最優先で消し、そのためなら
  // 🟡が増えてもよい。連続で改善が無ければ打ち切る（時間対効果のバランス）。
  const rounds = (maxRounds || 8);
  let stale = 0;
  for (let round = 0; round < rounds && bestKey[2] > 0; round++) {
    const strength = 2 + Math.min(4, stale); // 停滞するほど少し大きく揺さぶる
    perturb(strength, bestVios);
    const nv = polishOnce();
    const nk = key3Of(nv);
    if (better3(nk, bestKey)) {
      bestKey = nk; bestBoard = deepCopyShifts(shifts); bestVios = nv; stale = 0;
    } else {
      for (const sid in bestBoard) shifts[sid] = Object.assign({}, bestBoard[sid]); // 最良へ復帰
      if (++stale >= 4) break; // 4回連続で改善なし → 打ち切り
    }
  }
  for (const sid in bestBoard) shifts[sid] = Object.assign({}, bestBoard[sid]);
  return checkViolations(shifts);
}

function sameDaySwapPolish(shifts, maxRounds) {
  const staff = AppState.staff || [];
  const days  = getDaysInMonth(AppState.settings.targetMonth);
  const candsOf = {};
  staff.forEach(s => {
    let base = (s.allowedShifts || []).filter(sh => {
      const t = AppState.shiftTypes.find(t => t.key === sh);
      return t && !t.isTraining;
    });
    if (s.prefs && s.prefs.length > 0) {
      const f = base.filter(sh => {
        if (isEarly(sh) && !s.prefs.includes('早可')) return false;
        if (isLate(sh)  && !s.prefs.includes('遅可')) return false;
        return true;
      });
      if (f.length) base = f;
    }
    candsOf[s.id] = base;
  });
  let vios = checkViolations(shifts);
  for (let round = 0; round < maxRounds && vios.length > 0; round++) {
    let improved = false;
    // 違反日の周辺で、働く2人の役割を交換して違反件数が減るなら採用
    const daysToScan = new Set();
    vios.forEach(v => { for (let dd = v.day - 1; dd <= v.day + 1; dd++) if (dd >= 1 && dd <= days) daysToScan.add(dd); });
    for (const d of daysToScan) {
      for (let i = 0; i < staff.length && !improved; i++) {
        const A = staff[i];
        if (!_polishMovable(shifts, A.id, d)) continue;
        const va = shifts[A.id][d];
        if (!isWork(va)) continue;
        for (let j = i + 1; j < staff.length; j++) {
          const B = staff[j];
          if (!_polishMovable(shifts, B.id, d)) continue;
          const vb = shifts[B.id][d];
          if (!isWork(vb) || va === vb) continue;
          if (!candsOf[A.id].includes(vb) || !candsOf[B.id].includes(va)) continue;
          shifts[A.id][d] = vb; shifts[B.id][d] = va;
          const nv = checkViolations(shifts);
          // 最優先3(不足/公休/連勤)→🔴総数→総数の辞書式で改善する入替だけ採用。
          // 🔴を増やして🟡を減らす（総数だけ下げる）手は採らない。
          if (better3(key3Of(nv), key3Of(vios))) { vios = nv; improved = true; break; }
          shifts[A.id][d] = va; shifts[B.id][d] = vb; // 戻す
        }
      }
      if (improved) break;
    }
    if (!improved) break;
  }
  return vios;
}

function violationPolish(shifts, maxRounds) {
  const staff = AppState.staff || [];
  const days  = getDaysInMonth(AppState.settings.targetMonth);

  // 各スタッフの置換候補（研修除外・prefs適合＋休）
  const candsOf = {};
  staff.forEach(s => {
    let base = (s.allowedShifts || []).filter(sh => {
      const t = AppState.shiftTypes.find(t => t.key === sh);
      return t && !t.isTraining;
    });
    if (s.prefs && s.prefs.length > 0) {
      const f = base.filter(sh => {
        if (isEarly(sh) && !s.prefs.includes('早可')) return false;
        if (isLate(sh)  && !s.prefs.includes('遅可')) return false;
        return true;
      });
      if (f.length) base = f;
    }
    candsOf[s.id] = base.concat(['休']);
  });
  // スコア計算用の allowedShifts（休を除く）
  const allowedMap = {};
  staff.forEach(s => { allowedMap[s.id] = candsOf[s.id].filter(c => c !== '休'); });
  const P = AppState.settings.penalties || {};

  let vios     = checkViolations(shifts);
  let curMust  = countMustVios(vios);
  let curScore = calculateScore(shifts, allowedMap, days, P);
  // 受理条件（辞書式）: ①🔴(MUST)件数は絶対に増やさない → ②総違反件数が減る →
  // ③同数ならスコア改善。これにより「リズムを直す代わりに人員不足を作る」等の
  // 🔴を増やす手は決して採用しない（自動調整で定数不足が出る問題の根治）。
  const tryMove = (apply, undo) => {
    apply();
    const nv = checkViolations(shifts);
    const nm = countMustVios(nv);
    if (nm > curMust) { undo(); return false; }        // 🔴が増える手は却下
    if (nm < curMust) {                                // 🔴が減るなら即採用
      vios = nv; curMust = nm; curScore = calculateScore(shifts, allowedMap, days, P); return true;
    }
    if (nv.length < vios.length) {                     // 🔴同数で総数が減る
      vios = nv; curScore = calculateScore(shifts, allowedMap, days, P); return true;
    }
    if (nv.length === vios.length) {                   // 同点はスコアで前進
      const sc = calculateScore(shifts, allowedMap, days, P);
      if (sc < curScore - 1e-9) { vios = nv; curScore = sc; return true; }
    }
    undo();
    return false;
  };

  // 絶対に残したくない違反（人員不足・単発出勤・連勤超過）を最優先で処理する
  const VPRI = { 'understaff': 0, 'skill-late': 1, 'consecutive': 2, 'single-work': 3, 'hierarchy': 4, 'resp-duplicate': 4 };
  for (let round = 0; round < maxRounds && vios.length > 0; round++) {
    let improved = false;

    const ordered = vios.slice().sort((a, b) => ((VPRI[a.type] ?? 9) - (VPRI[b.type] ?? 9)));
    for (const v of ordered) {
      if (v.day < 1) continue; // 公休不足(day0)は全日対象で高コストのため対象外
      const targets = v.staffId
        ? staff.filter(s => s.id === v.staffId)
        : staff;

      for (const s of targets) {
        // ① 1マス置換（違反日と前後2日 — 切替・リズムは前後の日が原因のことが多い）
        for (let d = Math.max(1, v.day - 2); d <= Math.min(days, v.day + 2); d++) {
          if (!_polishMovable(shifts, s.id, d)) continue;
          const cur = shifts[s.id][d];
          for (const c of candsOf[s.id]) {
            if (c === cur) continue;
            if (tryMove(() => { shifts[s.id][d] = c; },
                        () => { shifts[s.id][d] = cur; })) { improved = true; break; }
          }
        }

        // ② 同一人物の2日交換（違反日±1 ↔ 月内の別日）
        for (let d1 = Math.max(1, v.day - 1); d1 <= Math.min(days, v.day + 1); d1++) {
          if (!_polishMovable(shifts, s.id, d1)) continue;
          for (let d2 = 1; d2 <= days; d2++) {
            if (d2 === d1 || !_polishMovable(shifts, s.id, d2)) continue;
            const a = shifts[s.id][d1], b = shifts[s.id][d2];
            if (a === b) continue;
            if (tryMove(() => { shifts[s.id][d1] = b; shifts[s.id][d2] = a; },
                        () => { shifts[s.id][d1] = a; shifts[s.id][d2] = b; })) { improved = true; break; }
          }
        }
      }

      // ③ 同日2人交換（担当可能な組のみ）。連勤違反は「連勤の途中の日」を
      //    誰かに肩代わりさせないと直らないため、走査範囲を連勤ブロック全体に広げる
      const swapFrom = v.type === 'consecutive' ? Math.max(1, v.day - 5) : Math.max(1, v.day - 1);
      for (let d = swapFrom; d <= Math.min(days, v.day + 1); d++) {
        for (let i = 0; i < staff.length; i++) {
          const A = staff[i];
          if (!_polishMovable(shifts, A.id, d)) continue;
          for (let j = i + 1; j < staff.length; j++) {
            const B = staff[j];
            if (!_polishMovable(shifts, B.id, d)) continue;
            const va = shifts[A.id][d], vb = shifts[B.id][d];
            if (va === vb) continue;
            const aOk = !isWork(vb) || candsOf[A.id].includes(vb);
            const bOk = !isWork(va) || candsOf[B.id].includes(va);
            if (!aOk || !bOk) continue;
            if (tryMove(() => { shifts[A.id][d] = vb; shifts[B.id][d] = va; },
                        () => { shifts[A.id][d] = va; shifts[B.id][d] = vb; })) { improved = true; break; }
          }
        }
      }

      // ④ 2日同時の2人交換: 同じ違反が2日連続で絡み合っていると（例: ヒエラルキー違反が
      //    25日と26日）、1日だけ直しても件数が減らず①〜③では採用されない。
      //    2日まとめて入れ替えれば両方同時に消えるケースを拾う。
      for (const d0 of [v.day - 1, v.day]) {
        if (d0 < 1 || d0 + 1 > days) continue;
        for (let i = 0; i < staff.length; i++) {
          const A = staff[i];
          if (!_polishMovable(shifts, A.id, d0) || !_polishMovable(shifts, A.id, d0 + 1)) continue;
          for (let j = i + 1; j < staff.length; j++) {
            const B = staff[j];
            if (!_polishMovable(shifts, B.id, d0) || !_polishMovable(shifts, B.id, d0 + 1)) continue;
            const a1 = shifts[A.id][d0],     b1 = shifts[B.id][d0];
            const a2 = shifts[A.id][d0 + 1], b2 = shifts[B.id][d0 + 1];
            if (a1 === b1 && a2 === b2) continue;
            const ok = (!isWork(b1) || candsOf[A.id].includes(b1)) &&
                       (!isWork(a1) || candsOf[B.id].includes(a1)) &&
                       (!isWork(b2) || candsOf[A.id].includes(b2)) &&
                       (!isWork(a2) || candsOf[B.id].includes(a2));
            if (!ok) continue;
            if (tryMove(
              () => { shifts[A.id][d0] = b1; shifts[B.id][d0] = a1;
                      shifts[A.id][d0 + 1] = b2; shifts[B.id][d0 + 1] = a2; },
              () => { shifts[A.id][d0] = a1; shifts[B.id][d0] = b1;
                      shifts[A.id][d0 + 1] = a2; shifts[B.id][d0 + 1] = b2; })) { improved = true; break; }
          }
        }
      }
    }

    if (!improved) break;
  }
  return vios;
}

// ===== 自動チーム分け（早の軸 / 遅の軸） =====
// 早遅バランスが「均等」の人が多いと、「片寄せしたい」と「半々にしたい」が綱引きになり
// 切替エラーが残りやすい。そこで生成前に必要コマ数と各自の出勤余力から
// 「誰を早番の軸に、誰を遅番の軸にするか」をアプリ側で自動決定する。
// ユーザーが明示的に早寄り/遅寄りを設定している人はその設定を尊重して対象外。
let _autoBandMap = {};
let _noLateDayMap = {}; // { staffId: Set<day> } その日は遅番禁止（翌日が固定早番系のため）

function _bandOfShift(sh) {
  if (isLate(sh)) return 'late';
  if (isEarlyCategory(sh) && !isTraining(sh)) return 'early';
  return null;
}

function computeAutoBands(staff, allowedShifts, days) {
  const map  = {};
  const keys = getWorkShiftKeys();

  // 月間の必要コマ数（時間帯別）
  const demand = { early: 0, late: 0 };
  for (let d = 1; d <= days; d++) {
    keys.forEach(sh => {
      const b = _bandOfShift(sh);
      if (b) demand[b] += optDayReq(sh, d) || 0;
    });
  }

  const cap = s => Math.max(0, days - (s.maxOff || 0) - (s.paidLeave || 0));
  const assigned = { early: 0, late: 0 };
  const flexible = [];

  staff.forEach(s => {
    const shs  = allowedShifts[s.id] || s.allowedShifts || [];
    const canE = shs.some(sh => _bandOfShift(sh) === 'early');
    const canL = shs.some(sh => _bandOfShift(sh) === 'late');
    const bal  = s.balance || 'balanced';
    if (!canE || !canL) {
      // 片方の時間帯しか入れない人は、その時間帯の供給として先にカウント
      const b = canE ? 'early' : (canL ? 'late' : null);
      if (b) assigned[b] += cap(s);
      return;
    }
    if (bal !== 'balanced' && SHIFT_BALANCE[bal]) {
      // 明示設定済みの人は設定比率で供給をカウント（軸の自動決定はしない）
      assigned.early += cap(s) * SHIFT_BALANCE[bal].earlyRatio;
      assigned.late  += cap(s) * SHIFT_BALANCE[bal].lateRatio;
      return;
    }
    flexible.push(s);
  });

  // 上位役職から順に、不足が大きい時間帯へ軸を割り当てる
  // （責任者になれる人が早番・遅番の両方に行き渡るようにする狙い）
  flexible.sort((a, b) => getStaffPriority(a) - getStaffPriority(b));

  // スキル要件を先に満たす: 「営業は遅番に2人」のようなスキルは、その時間帯に
  // 保有者が毎日いないと必ずエラーになる。軸割り当てを役職順の前に行い、
  // 必要なスキル保有者を該当時間帯の軸へ優先的に寄せる（スキルブラインドを解消）。
  const skillReqs = [];
  (AppState.skills || []).forEach(sk => {
    const need = (sk.req != null ? sk.req : (sk.lateReq || 0));
    if (!need) return;
    const band = (sk.target || 'late') === 'early' ? 'early' : 'late';
    skillReqs.push({ name: sk.name, need, band });
  });
  const taken = new Set();
  const assignBand = (s, band) => {
    map[s.id] = band;
    taken.add(s.id);
    const c = cap(s);
    assigned[band] += c * 0.7;
    assigned[band === 'early' ? 'late' : 'early'] += c * 0.3;
  };
  skillReqs.forEach(req => {
    // その時間帯に「毎日 need 人」を確保するのに必要な軸保有者数を見積もる。
    // 1人あたりの供給 ≒ (出勤率) × 0.7（軸でも3割は反対帯に入るため）
    let coverage = 0;
    const holders = flexible
      .filter(s => !taken.has(s.id) && (s.skills || []).includes(req.name))
      .sort((a, b) => cap(b) - cap(a)); // 出勤日数が多い（＝頼れる）人から
    for (const s of holders) {
      if (coverage >= req.need) break;
      assignBand(s, req.band);
      coverage += (cap(s) / days) * 0.7;
    }
  });

  flexible.forEach(s => {
    if (taken.has(s.id)) return;
    const needE = demand.early - assigned.early;
    const needL = demand.late  - assigned.late;
    const band  = needE >= needL ? 'early' : 'late';
    assignBand(s, band);
  });
  return map;
}

/**
 * 1部門分の最適化（_optStaff / _optReqs に部門のスタッフ・必要人数が設定済みの前提）
 * @param {object} [repairCtx] 修復モード時のコンテキスト { seedShifts, cells, staffAll }
 */
async function optimizeGroupSchedule(progressCallback, repairCtx) {
  _shiftKeysCache = null; // 最適化開始時にリセット
  const days     = getDaysInMonth(AppState.settings.targetMonth);
  const staff    = optStaff();
  const settings = AppState.settings;
  const P        = settings.penalties;

  // 1. 各スタッフが入れるシフト種別を確定（allowedShifts から直接、prefs でフィルタ）
  const allowedShifts = {};
  staff.forEach(s => {
    let base = (s.allowedShifts || []).filter(sh => {
      // 研修は希望休カレンダーからのみ入る（optimizerは自動配置しない）
      const t = AppState.shiftTypes.find(t => t.key === sh);
      return t && !t.isTraining;
    });

    // prefs（早可/遅可）によるフィルタ
    if (s.prefs && s.prefs.length > 0) {
      const filtered = base.filter(sh => {
        if (isEarly(sh) && !s.prefs.includes('早可')) return false;
        if (isLate(sh)  && !s.prefs.includes('遅可')) return false;
        return true;
      });
      if (filtered.length > 0) base = filtered;
    }
    allowedShifts[s.id] = base;
  });

  // 自動チーム分け: 「均等」設定で両時間帯に入れる人に、早の軸/遅の軸を自動割り当て
  _autoBandMap = computeAutoBands(staff, allowedShifts, days);

  // 固定セル境界の遅番禁止マップ: 翌日が「固定の早番系（研修含む）出勤」なら
  // 当日に遅番を置くと必ず 遅→研/遅→早 エラーになるため、生成段階から禁止する
  _noLateDayMap = {};
  staff.forEach(s => {
    _noLateDayMap[s.id] = new Set();
    for (let d = 1; d < days; d++) {
      const fx = (AppState.fixedShifts[s.id] || {})[d + 1];
      const rq = (AppState.requests[s.id]    || {})[d + 1];
      const nxFixed = fx || (rq && isWork(rq) ? rq : null);
      if (nxFixed && isWork(nxFixed) && isEarlyCategory(nxFixed)) _noLateDayMap[s.id].add(d);
    }
  });

  // 2. 希望休と固定シフトをロックして初期化
  let shifts = {};
  const locked = {};
  staff.forEach(s => {
    shifts[s.id] = {};
    locked[s.id] = {};
    for (let d = 1; d <= days; d++) {
      const fixed = (AppState.fixedShifts[s.id] || {})[d];
      if (fixed) {
        shifts[s.id][d] = fixed;
        locked[s.id][d] = true;
        continue;
      }
      const req = (AppState.requests[s.id] || {})[d];
      if (req && (isOff(req) || isWork(req))) {
        shifts[s.id][d] = req;
        locked[s.id][d] = true;
      } else {
        shifts[s.id][d] = '';
        locked[s.id][d] = false;
      }
    }
  });

  if (repairCtx) {
    // 修復モード: 現在のシフトを種にして、エラー箇所だけロックを外す
    staff.forEach(s => {
      for (let d = 1; d <= days; d++) {
        const seedVal = (repairCtx.seedShifts[s.id] || {})[d] || '';
        shifts[s.id][d] = seedVal;
        if (locked[s.id][d]) continue; // 固定シフト・希望休はそのまま動かさない
        if (seedVal === '有') { locked[s.id][d] = true; continue; } // 有給は消さない（動かさない）
        const inError = repairCtx.cells.has(s.id + ':' + d) || repairCtx.staffAll.has(s.id);
        locked[s.id][d] = !inError;
      }
    });
  } else {
    // 2.5. 特別日の副店長固定
    applySpecialDaysLogic(shifts, locked, staff, days);

    // 3. 初期解生成
    generateInitialSolution(shifts, locked, allowedShifts, days);
  }

  // 4. 焼きなまし法
  let currentScore = calculateScore(shifts, allowedShifts, days, P);
  let bestShifts   = deepCopyShifts(shifts);
  let bestScore    = currentScore;

  // 修復モードでは動かせるマス数に応じて反復回数を自動縮小（探索空間が小さいため
  // フル回数は不要 — 品質を保ったまま大幅に高速化）
  let maxAttempts = settings.maxAttempts;
  if (repairCtx) {
    let unlockedCells = 0;
    staff.forEach(s => {
      for (let d = 1; d <= days; d++) if (!locked[s.id][d]) unlockedCells++;
    });
    maxAttempts = Math.min(settings.maxAttempts, Math.max(20000, unlockedCells * 2500));
  }
  let T              = 500.0;
  const coolingRate  = Math.pow(0.01 / T, 1.0 / maxAttempts);
  const reportInterval = Math.max(500, Math.floor(maxAttempts / 200));
  const lastBestUpdate = { attempt: 0 };
  let genuineLastImprove = 0; // リヒートに影響されない「本当の最良更新」時刻（早期終了用）

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    T *= coolingRate;
    if (T < 0.01) T = 0.01;

    // 局所最適に長く留まったらリヒート
    if (attempt - lastBestUpdate.attempt > maxAttempts / 10) {
      T = Math.min(100, T * 5);
      lastBestUpdate.attempt = attempt;
    }

    // 近傍操作の選択
    const op = Math.random();
    let undoFn = null;

    if (op < 0.07) {
      undoFn = tryFixUnderstaffing(shifts, locked, staff, days, allowedShifts);
    } else if (op < 0.14) {
      undoFn = tryFixLateEarlyViolation(shifts, locked, staff, days);
    } else if (op < 0.21) {
      undoFn = tryFixHierarchyViolation(shifts, locked, staff, days);
    } else if (op < 0.28) {
      undoFn = tryFixOffShortage(shifts, locked, staff, days);
    } else if (op < 0.35) {
      undoFn = tryFixBadRest(shifts, locked, staff, days);
    } else if (op < 0.42) {
      undoFn = trySwapRestForWork(shifts, locked, staff, days, allowedShifts);
    } else if (op < 0.49) {
      undoFn = tryConvertSurplusRest(shifts, locked, staff, days, allowedShifts);
    } else if (op < 0.56) {
      undoFn = tryCompoundFixBadRest(shifts, locked, staff, days, allowedShifts);
    } else if (op < 0.61) {
      undoFn = tryCascadeSwapForRest(shifts, locked, staff, days, allowedShifts);
    } else if (op < 0.66) {
      undoFn = tryFixCategorySwitch(shifts, locked, staff, days, allowedShifts);
    } else if (op < 0.71) {
      undoFn = tryFixSingleWork(shifts, locked, staff, days, allowedShifts);
    } else if (op < 0.80) {
      undoFn = trySwapInOneStaff(shifts, locked, staff, days);
    } else if (op < 0.89) {
      undoFn = trySwapBetweenStaff(shifts, locked, staff, days);
    } else if (op < 0.95) {
      undoFn = tryChangeShift(shifts, locked, staff, days, allowedShifts);
    } else {
      undoFn = trySwapDayBetweenStaff(shifts, locked, staff, days);
    }

    if (!undoFn) continue;

    const newScore = calculateScore(shifts, allowedShifts, days, P);
    const delta    = newScore - currentScore;

    if (delta <= 0 || Math.random() < Math.exp(-delta / T)) {
      currentScore = newScore;
      if (newScore < bestScore) {
        bestScore = newScore;
        bestShifts = deepCopyShifts(shifts);
        lastBestUpdate.attempt = attempt;
        genuineLastImprove = attempt;
      }
    } else {
      undoFn();
    }

    // 早期終了: 予算の4割を過ぎ、かつ2割の区間ずっと最良が更新されなければ
    // 収束とみなして打ち切る（品質はほぼ変えずに無駄な反復を削る）。
    // 修復モードは範囲が狭く収束が速いので対象外にしない。
    if (attempt > maxAttempts * 0.4 && attempt - genuineLastImprove > maxAttempts * 0.2) break;

    if (attempt % reportInterval === 0) {
      const pct = Math.floor((attempt / maxAttempts) * 100);
      progressCallback && progressCallback(pct,
        `最適化中... 現在スコア: ${currentScore.toFixed(0)} / 最良: ${bestScore.toFixed(0)} (試行 ${attempt}/${maxAttempts})`);
      await sleep(0);
    }

  }

  // 仕上げ: 総当たり微調整（山登り）＋難所の同日入れ替え（A・D）。
  // 修復モードでは毎パス重くなるためスキップ（修復自体が局所探索のため）。
  if (!repairCtx) {
    progressCallback && progressCallback(99, '仕上げ中（総当たり微調整）...');
    await sleep(0);
    bestScore = hillClimbPolish(bestShifts, locked, staff, allowedShifts, days, P, 2);
  }

  // 最終保証: 人員不足は絶対に残さない。埋められる日は必ず埋める（強制フィル）。
  // 希望休・固定・有給で動かせず物理的に人が足りない日だけが残る。
  forceFillUnderstaffing(bestShifts, locked, staff, allowedShifts, days);

  return { shifts: bestShifts, score: bestScore };
}

/**
 * 人員不足を絶対に残さないための最終強制フィル。
 * 不足しているシフトに、①休み ②「余」 ③同日の過剰シフトの人 の順で
 * 担当可能な人を移して埋める。ロック（希望休・固定・有給）は動かさない。
 * ソフト制約（連勤・リズム・公休数）より人員確保を優先する。
 * @returns {number} 埋めきれず残った不足コマ数（0 なら完全充足）
 */
/**
 * 最終保証（実ロック版）: 生成・修復の最終段で、部門ごとの必要人数に対し
 * 人員不足を全体盤面で潰す。ロック判定は「希望休・固定・有給」の実ロックのみ
 * （修復モードの一時ロックに縛られない）ため、埋められる限り必ず埋める。
 * @returns {number} 埋めきれなかった不足コマ数
 */
function forceFillUnderstaffingReal(shifts, staffList, reqs, dailyReqs) {
  const days = getDaysInMonth(AppState.settings.targetMonth);
  const locked = {};
  const allowed = {};
  staffList.forEach(s => {
    locked[s.id] = {};
    for (let d = 1; d <= days; d++) {
      const fx = (AppState.fixedShifts[s.id] || {})[d];
      const rq = (AppState.requests[s.id]    || {})[d];
      locked[s.id][d] = !!fx || (rq && (isOff(rq) || isWork(rq)));
    }
    let base = (s.allowedShifts || []).filter(sh => {
      const t = AppState.shiftTypes.find(t => t.key === sh);
      return t && !t.isTraining;
    });
    if (s.prefs && s.prefs.length > 0) {
      const f = base.filter(sh => {
        if (isEarly(sh) && !s.prefs.includes('早可')) return false;
        if (isLate(sh)  && !s.prefs.includes('遅可')) return false;
        return true;
      });
      if (f.length) base = f;
    }
    allowed[s.id] = base;
  });
  const dayReq = (sh, d) => getDayReq(reqs || AppState.roleRequirements, dailyReqs || {}, sh, d);
  return forceFillUnderstaffing(shifts, locked, staffList, allowed, days, dayReq);
}

function forceFillUnderstaffing(shifts, locked, staff, allowedShifts, days, dayReqFn) {
  const shiftKeys = getWorkShiftKeys();
  const reqOf = dayReqFn || optDayReq;
  const movable = (s, d) => {
    if (locked[s.id][d]) return false;
    if (shifts[s.id][d] === '有') return false; // 有給は動かさない
    return true;
  };
  let remaining = 0;
  for (let d = 1; d <= days; d++) {
    const countOf = sh => staff.filter(s => shifts[s.id][d] === sh).length;
    shiftKeys.forEach(sh => {
      const req = reqOf(sh, d);
      if (!req) return;
      let count = countOf(sh);
      if (count >= req) return;

      const canDo = s => (allowedShifts[s.id] || []).includes(sh);
      // d 日に出勤させたときの連勤の長さ（前後の連続勤務）。小さいほど連勤になりにくい
      const consLenIfWork = s => {
        let n = 1, dd = d - 1;
        while (dd >= 1  && isWork(shifts[s.id][dd])) { n++; dd--; }
        dd = d + 1;
        while (dd <= days && isWork(shifts[s.id][dd])) { n++; dd++; }
        return n;
      };
      // ① 休み（余含む）から補充。
      //    まず「余（余剰休み）」を先に消費し、目標公休（公休）は極力崩さない
      //    ＝人員不足を埋めても公休不足を新たに作らない。同カテゴリ内では
      //    連勤になりにくい人（前後が休みの人）を優先する。
      const isSurplus = s => shifts[s.id][d] === '余';
      const resting = staff
        .filter(s => movable(s, d) && canDo(s) && !isWork(shifts[s.id][d]))
        .sort((a, b) => {
          const sa = isSurplus(a) ? 0 : 1, sb = isSurplus(b) ? 0 : 1;
          if (sa !== sb) return sa - sb;               // 余を先に使う
          return consLenIfWork(a) - consLenIfWork(b);  // 次に連勤になりにくい人
        });
      for (const s of resting) {
        if (count >= req) break;
        shifts[s.id][d] = sh; count++;
      }
      // ② 同日の「過剰な」シフトから玉突きで移す（移動元が req 超過のときだけ）
      if (count < req) {
        for (const s of staff) {
          if (count >= req) break;
          const cur = shifts[s.id][d];
          if (!isWork(cur) || cur === sh) continue;
          if (!movable(s, d) || !canDo(s)) continue;
          if (countOf(cur) <= reqOf(cur, d)) continue; // 移すと今度は元が不足するので不可
          shifts[s.id][d] = sh; count++;
        }
      }
      if (count < req) remaining += (req - count); // 物理的に不可能な分
    });
  }
  return remaining;
}

/**
 * 人員不足の最終保証（二部マッチング版）。
 * まだ不足が残る日について、その日に出られる（＝希望休・有給でない）全員を
 * 対象に、担当可能な役職スロットへ二部マッチング（Kuhn法）で割り当て直す。
 * 多段の玉突きも自動で解けるため、その日に物理的に人がいる限り必ず埋まる。
 * 不足が残っている日だけを対象にするので、問題ない日のリズムは崩さない。
 * @returns {number} それでも埋まらなかった不足コマ数（＝物理的に不可能）
 */
function guaranteeDayStaffingReal(shifts, staffList, reqs, dailyReqs) {
  const days = getDaysInMonth(AppState.settings.targetMonth);
  const shiftKeys = getWorkShiftKeys();
  const allowedOf = {};
  staffList.forEach(s => {
    let base = (s.allowedShifts || []).filter(sh => {
      const t = AppState.shiftTypes.find(t => t.key === sh);
      return t && !t.isTraining;
    });
    if (s.prefs && s.prefs.length > 0) {
      const f = base.filter(sh => {
        if (isEarly(sh) && !s.prefs.includes('早可')) return false;
        if (isLate(sh)  && !s.prefs.includes('遅可')) return false;
        return true;
      });
      if (f.length) base = f;
    }
    allowedOf[s.id] = base;
  });
  const dayReq = (sh, d) => getDayReq(reqs || AppState.roleRequirements, dailyReqs || {}, sh, d);
  let stillShort = 0;

  for (let d = 1; d <= days; d++) {
    // この日が不足しているか（不足していなければ触らない）
    const isShort = shiftKeys.some(k => {
      const req = dayReq(k, d); if (!req) return false;
      return staffList.filter(s => shifts[s.id][d] === k).length < req;
    });
    if (!isShort) continue;

    // 必要スロットを展開（固定・希望出勤で既に埋まっている分は差し引く）
    const lockedRole = {};
    const avail = [];
    staffList.forEach(s => {
      const fx = (AppState.fixedShifts[s.id] || {})[d];
      const rq = (AppState.requests[s.id]    || {})[d];
      if ((rq && isOff(rq)) || shifts[s.id][d] === '有') return; // その日は出られない
      if (fx || (rq && isWork(rq))) { lockedRole[shifts[s.id][d]] = (lockedRole[shifts[s.id][d]] || 0) + 1; return; }
      avail.push(s);
    });
    // マッチングで休みの人を引き込む際の優先順位: 既に出勤中(0) → 余剰休み「余」(1)
    // → 目標公休など(2)。これで不足を埋めるとき「余」を先に消費し、目標公休を
    // 崩して公休不足を新たに作ることを避ける（最大マッチングの充足性は不変）。
    avail.sort((a, b) => {
      const rank = s => isWork(shifts[s.id][d]) ? 0 : (shifts[s.id][d] === '余' ? 1 : 2);
      return rank(a) - rank(b);
    });
    const occ = Object.assign({}, lockedRole);
    const slots = []; // 割り当て対象の空きスロット（役職名の配列）
    shiftKeys.forEach(k => {
      let need = dayReq(k, d); if (!need) return;
      while (need-- > 0) { if (occ[k] > 0) occ[k]--; else slots.push(k); }
    });
    if (!slots.length) continue;

    // Kuhn法: 左=スロット, 右=avail の人。現在の割当を種にして無駄な入替を避ける
    const matchSlot   = new Array(slots.length).fill(null); // slotIdx -> personId
    const matchPerson = {};                                 // personId -> slotIdx
    avail.forEach(s => {
      const cur = shifts[s.id][d];
      if (!isWork(cur)) return;
      const si = slots.findIndex((r, i) => r === cur && matchSlot[i] === null);
      if (si >= 0 && allowedOf[s.id].includes(cur)) { matchSlot[si] = s.id; matchPerson[s.id] = si; }
    });
    const personById = {}; avail.forEach(s => personById[s.id] = s);
    const tryAug = (si, seen) => {
      for (const s of avail) {
        if (seen.has(s.id)) continue;
        if (!allowedOf[s.id].includes(slots[si])) continue;
        seen.add(s.id);
        if (matchPerson[s.id] == null || tryAug(matchPerson[s.id], seen)) {
          matchPerson[s.id] = si; matchSlot[si] = s.id; return true;
        }
      }
      return false;
    };
    for (let si = 0; si < slots.length; si++) {
      if (matchSlot[si] === null) tryAug(si, new Set());
    }

    // 全スロット埋まったら適用（埋まらないスロットがあれば物理的に不可能なので現状維持）
    const filled = matchSlot.every(m => m !== null);
    if (filled) {
      avail.forEach(s => {
        const si = matchPerson[s.id];
        const to = (si != null) ? slots[si] : '休'; // 割当なしの人は休み
        if (shifts[s.id][d] !== to) shifts[s.id][d] = to;
      });
    } else {
      stillShort += matchSlot.filter(m => m === null).length;
    }
  }
  return stillShort;
}

/**
 * 山登り法による仕上げ（A: 総当たり微調整 / D: 難所の同日入れ替え集中）。
 * ロックされていない各マスについて、より良いシフトへ置き換える／同じ日の2人を
 * 入れ替える、を改善がなくなるまで繰り返す。焼きなましの取りこぼしを削る。
 * @returns {number} 仕上げ後のスコア
 */
function hillClimbPolish(shifts, locked, staff, allowedShifts, days, P, maxSweeps) {
  let cur = calculateScore(shifts, allowedShifts, days, P);
  for (let sweep = 0; sweep < maxSweeps; sweep++) {
    let improved = false;

    // (A) 1マスずつ、より良いシフト（担当シフト＋休）に置き換える
    for (const s of staff) {
      for (let d = 1; d <= days; d++) {
        if (locked[s.id][d]) continue;
        const orig  = shifts[s.id][d];
        const cands = allowedShifts[s.id].concat(['休']);
        let bestVal = orig, bestScore = cur;
        for (const c of cands) {
          if (c === orig) continue;
          shifts[s.id][d] = c;
          const sc = calculateScore(shifts, allowedShifts, days, P);
          if (sc < bestScore - 1e-9) { bestScore = sc; bestVal = c; }
        }
        shifts[s.id][d] = bestVal;
        if (bestVal !== orig) { cur = bestScore; improved = true; }
      }
    }

    // (D) 難所対策: 同じ日の2人のシフトを入れ替えて良くなるなら採用（重いので初回のみ）
    if (sweep === 0)
    for (let d = 1; d <= days; d++) {
      for (let i = 0; i < staff.length; i++) {
        const a = staff[i];
        if (locked[a.id][d]) continue;
        for (let j = i + 1; j < staff.length; j++) {
          const b = staff[j];
          if (locked[b.id][d]) continue;
          const va = shifts[a.id][d], vb = shifts[b.id][d];
          if (va === vb) continue;
          // 入れ替え後も担当可能なもの同士のみ（休は誰でも可）
          const aOk = vb === '休' || (allowedShifts[a.id] || []).includes(vb);
          const bOk = va === '休' || (allowedShifts[b.id] || []).includes(va);
          if (!aOk || !bOk) continue;
          shifts[a.id][d] = vb; shifts[b.id][d] = va;
          const sc = calculateScore(shifts, allowedShifts, days, P);
          if (sc < cur - 1e-9) { cur = sc; improved = true; }
          else { shifts[a.id][d] = va; shifts[b.id][d] = vb; } // 戻す
        }
      }
    }

    if (!improved) break;
  }
  return cur;
}

function deepCopyShifts(shifts) {
  const copy = {};
  for (const sid in shifts) copy[sid] = Object.assign({}, shifts[sid]);
  return copy;
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ===== 初期解生成 =====

function generateInitialSolution(shifts, locked, allowedShifts, days) {
  const staff     = optStaff();
  const reqs      = optReqs();
  const shiftKeys = getWorkShiftKeys();

  // 行事の対象スタッフ → 出勤必須日のマップ
  const eventDays = {};
  (AppState.events || []).forEach(ev => {
    if (!ev || !ev.day) return;
    (ev.staffIds || []).forEach(sid => {
      if (!eventDays[sid]) eventDays[sid] = new Set();
      eventDays[sid].add(ev.day);
    });
  });

  // 副店長の「出勤しない日」(公休・有給を含む) は「毎日1人は出勤」制約を守るため
  // 全員同日に重ならないよう配置する
  const vmList = staff.filter(s => s.positionType === 'viceManager');
  const vmOffByDay = {};
  vmList.forEach(s => {
    for (let d = 1; d <= days; d++) {
      if (locked[s.id][d] && isOff(shifts[s.id][d])) vmOffByDay[d] = (vmOffByDay[d] || 0) + 1;
    }
  });
  // 副店長2人以上: 1日に休めるのは（人数-1）まで（毎日1人は出勤）
  // 副店長1人: ルール自体がオフなので制限なし（maxOff通り休める）
  const maxVmOffPerDay = vmList.length >= 2 ? vmList.length - 1 : vmList.length;

  // 一般の「1日あたり休み上限」: 自動配置の休みでその日の必要総コマ数を割り込ませない。
  // これにより、有給・公休が同じ日に偏って物理的に埋まらなくなるのを未然に防ぐ。
  const totalReqOf = d => shiftKeys.reduce((a, k) => a + (optDayReq(k, d) || 0), 0);
  const offByDay = {};
  staff.forEach(s => {
    for (let d = 1; d <= days; d++) {
      if (locked[s.id][d] && isOff(shifts[s.id][d])) offByDay[d] = (offByDay[d] || 0) + 1;
    }
  });
  const dayOffFull = d => (offByDay[d] || 0) >= Math.max(0, staff.length - totalReqOf(d));

  // スキル保有者の休み集中ガード:
  // 「営業は遅番に2人」等のスキルは、保有者が同じ日に休みすぎると物理的に
  // 満たせなくなる。自動配置の有給・公休では、その日の残り保有者が
  // 必要数を割り込むような日を避ける（buffer=1: 1人余裕を残す → 0: ちょうど → 無効）。
  // ガードは「最低ライン(min)」基準: 目標(need)ではなく絶対に割ってはいけない
  // 人数を守る。これで目標2・最低1なら、保有者の休みが1人残る日までは許容される。
  const skillList = (AppState.skills || [])
    .map(sk => {
      const need = (sk.req != null ? sk.req : (sk.lateReq || 0));
      const min  = (sk.min != null && sk.min >= 0 && sk.min <= need) ? sk.min : need;
      return { name: sk.name, need: min };
    })
    .filter(k => k.need > 0);
  const holderRest = {}, holderTotal = {};
  skillList.forEach(k => {
    holderRest[k.name] = {}; holderTotal[k.name] = 0;
    staff.forEach(s => {
      if (!(s.skills || []).includes(k.name)) return;
      holderTotal[k.name]++;
      for (let d = 1; d <= days; d++) {
        if (locked[s.id][d] && isOff(shifts[s.id][d])) {
          holderRest[k.name][d] = (holderRest[k.name][d] || 0) + 1;
        }
      }
    });
  });
  const skillBlocked = (s, d, buffer) => skillList.some(k => {
    if (!(s.skills || []).includes(k.name)) return false;
    return holderTotal[k.name] - ((holderRest[k.name][d] || 0) + 1) < k.need + buffer;
  });
  const noteSkillRest = (s, d) => skillList.forEach(k => {
    if ((s.skills || []).includes(k.name)) holderRest[k.name][d] = (holderRest[k.name][d] || 0) + 1;
  });

  // Step0: 有給を目標日数まで自動配置（日付未指定分をアプリが割り当てロックする）
  // カレンダーで個別指定済みの有給はロック済みなので差し引く
  staff.forEach(s => {
    const target = s.paidLeave || 0;
    if (target <= 0) return;
    const isVm = s.positionType === 'viceManager';
    let alreadyPaid = 0;
    const cands = [];
    for (let d = 1; d <= days; d++) {
      if (locked[s.id][d]) { if (shifts[s.id][d] === '有') alreadyPaid++; continue; }
      if (eventDays[s.id] && eventDays[s.id].has(d)) continue;
      if (isVm && (vmOffByDay[d] || 0) >= maxVmOffPerDay) continue;
      if (dayOffFull(d)) continue; // その日はこれ以上休ませると人員不足になる
      cands.push(d);
    }
    const need = Math.max(0, target - alreadyPaid);
    shuffleArray(cands);
    let placed = 0;
    // buffer=1: 保有者に1人余裕を残す日を優先 → 0: ちょうどの日も許可 → -9: ガード無効
    for (const buffer of [1, 0, -9]) {
      for (const d of cands) {
        if (placed >= need) break;
        if (shifts[s.id][d] === '有') continue; // 前のパスで配置済み
        if (dayOffFull(d)) continue; // 混んでいる日には積まない（人員不足を防ぐ）
        if (buffer > -9 && skillBlocked(s, d, buffer)) continue;
        shifts[s.id][d] = '有';
        locked[s.id][d] = true;
        offByDay[d] = (offByDay[d] || 0) + 1;
        noteSkillRest(s, d);
        if (isVm) vmOffByDay[d] = (vmOffByDay[d] || 0) + 1;
        placed++;
      }
      if (placed >= need) break;
    }
  });

  // Step1: 各スタッフに公休を配置（ロック済みの公休のみ目標から差し引く。有給は別枠）
  staff.forEach(s => {
    const isVm = s.positionType === 'viceManager';
    let alreadyOff = 0;
    const unlockedDays = [];
    for (let d = 1; d <= days; d++) {
      if (locked[s.id][d] && isPublicOff(shifts[s.id][d])) alreadyOff++;
      // 行事の対象日・ロック済み日は初期解では休みを置かない
      if (locked[s.id][d] || (eventDays[s.id] && eventDays[s.id].has(d))) continue;
      // 副店長は、既に上限人数が休む予定の日は候補から除外（全員休みを防ぐ）
      if (isVm && (vmOffByDay[d] || 0) >= maxVmOffPerDay) continue;
      if (dayOffFull(d)) continue; // その日はこれ以上休ませると人員不足になる
      unlockedDays.push(d);
    }
    const needMoreOff = Math.max(0, (s.maxOff || 0) - alreadyOff);
    shuffleArray(unlockedDays);
    let placedOff = 0;
    // 有給と同様、スキル保有者の休みが同じ日に集中しないよう段階的に緩めながら配置
    for (const buffer of [1, 0, -9]) {
      for (const d of unlockedDays) {
        if (placedOff >= needMoreOff) break;
        if (shifts[s.id][d] === '休') continue; // 前のパスで配置済み
        if (dayOffFull(d)) continue; // 混んでいる日には積まない（人員不足を防ぐ）
        if (buffer > -9 && skillBlocked(s, d, buffer)) continue;
        shifts[s.id][d] = '休';
        offByDay[d] = (offByDay[d] || 0) + 1;
        noteSkillRest(s, d);
        if (isVm) vmOffByDay[d] = (vmOffByDay[d] || 0) + 1;
        placedOff++;
      }
      if (placedOff >= needMoreOff) break;
    }
  });

  // Step2: 各日にシフトを割り当て
  for (let d = 1; d <= days; d++) {
    const avail = staff.filter(s => !locked[s.id][d] && shifts[s.id][d] === '');
    shuffleArray(avail);

    shiftKeys.forEach(sh => {
      const req = optDayReq(sh, d);
      let placed = 0;
      // 早責・遅責は役職優先度順（上位者を優先的に責任者に据える）
      const isRespShift = sh === '早責' || sh === '遅責';
      const candidates = avail.filter(s => shifts[s.id][d] === '' && allowedShifts[s.id].includes(sh) &&
        !(isLate(sh) && _noLateDayMap[s.id] && _noLateDayMap[s.id].has(d)));
      // 自動チーム分けの軸に合う人を優先（早番コマには早の軸の人から入れる）
      const shBand = _bandOfShift(sh);
      const bandRank = s => {
        if (!shBand || !_autoBandMap[s.id]) return 1;
        return _autoBandMap[s.id] === shBand ? 0 : 2;
      };
      if (shBand) candidates.sort((a, b) => bandRank(a) - bandRank(b));
      if (isRespShift) candidates.sort((a, b) =>
        (getStaffPriority(a) - getStaffPriority(b)) || (bandRank(a) - bandRank(b)));
      for (const s of candidates) {
        if (placed >= req) break;
        if (shifts[s.id][d] !== '') continue;
        shifts[s.id][d] = sh;
        placed++;
        // 夜勤翌日は必ず休み（未ロックの場合のみ）
        if (isNight(sh) && d < days && !locked[s.id][d + 1]) {
          shifts[s.id][d + 1] = '休';
        }
      }
    });

    staff.forEach(s => {
      if (!locked[s.id][d] && shifts[s.id][d] === '') shifts[s.id][d] = '休';
    });
  }

  // Step3: 人員不足を修復
  for (let d = 1; d <= days; d++) {
    shiftKeys.forEach(sh => {
      const req = optDayReq(sh, d);
      if (!req) return;
      let count = staff.filter(s => shifts[s.id][d] === sh).length;
      if (count >= req) return;
      const candidates = staff.filter(s =>
        !locked[s.id][d] && shifts[s.id][d] === '休' && allowedShifts[s.id].includes(sh));
      shuffleArray(candidates);
      for (const s of candidates) {
        if (count >= req) break;
        shifts[s.id][d] = sh;
        count++;
      }
    });
  }
}

function shuffleArray(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

/**
 * スタッフ s の公休日数をカウント
 */
// 公休数（maxOff 目標と比較する数）。有給・季節休暇などはカウントしない
function countOff(shifts, s, days) {
  let c = 0;
  for (let d = 1; d <= days; d++) { if (isPublicOff(shifts[s.id][d])) c++; }
  return c;
}

/**
 * A が shiftKey（早責/遅責）を day d で担当したとき階層違反が起きるか確認
 * excludeIds: その日に「いないこととして扱う」スタッフ ID の配列（休む人など）
 * @returns true = 違反が発生する（この A は使えない）
 */
function wouldCauseHierarchyViolation(shifts, staff, allowedShifts, A, d, shiftKey, excludeIds) {
  if (shiftKey !== '早責' && shiftKey !== '遅責') return false;
  const isEarlyResp = shiftKey === '早責';
  return staff.some(other => {
    if (other.id === A.id) return false;
    if (excludeIds && excludeIds.includes(other.id)) return false;
    const sh = shifts[other.id][d] || '';
    if (!isWork(sh)) return false;
    const sameCat = isEarlyResp
      ? (isEarlyCategory(sh) && !isTraining(sh))
      : isLate(sh);
    if (!sameCat) return false;
    if (!(allowedShifts[other.id] || other.allowedShifts || []).includes(shiftKey)) return false;
    return getStaffPriority(other) < getStaffPriority(A);
  });
}

function wouldExceedConsWork(shifts, s, d, days) {
  const maxCons = getMaxConsFor(s); // 個人の連勤上限（未設定なら全体設定）
  let count = 1; // 当該日自体
  let dd = d - 1;
  while (dd >= 1  && isWork(shifts[s.id][dd])) { count++; dd--; }
  dd = d + 1;
  while (dd <= days && isWork(shifts[s.id][dd])) { count++; dd++; }
  return count > maxCons;
}

// ===== 近傍操作 =====

function trySwapInOneStaff(shifts, locked, staff, days) {
  const s = staff[Math.floor(Math.random() * staff.length)];
  if (!s) return null;
  const d1 = Math.floor(Math.random() * days) + 1;
  const d2 = Math.floor(Math.random() * days) + 1;
  if (d1 === d2 || locked[s.id][d1] || locked[s.id][d2]) return null;
  const v1 = shifts[s.id][d1], v2 = shifts[s.id][d2];
  if (v1 === v2) return null;
  shifts[s.id][d1] = v2; shifts[s.id][d2] = v1;
  return () => { shifts[s.id][d1] = v1; shifts[s.id][d2] = v2; };
}

function trySwapBetweenStaff(shifts, locked, staff, days) {
  if (staff.length < 2) return null;
  const i1 = Math.floor(Math.random() * staff.length);
  let i2   = Math.floor(Math.random() * staff.length);
  if (i1 === i2) i2 = (i2 + 1) % staff.length;
  const s1 = staff[i1], s2 = staff[i2];
  const d  = Math.floor(Math.random() * days) + 1;
  if (locked[s1.id][d] || locked[s2.id][d]) return null;
  const v1 = shifts[s1.id][d], v2 = shifts[s2.id][d];
  if (v1 === v2) return null;
  shifts[s1.id][d] = v2; shifts[s2.id][d] = v1;
  return () => { shifts[s1.id][d] = v1; shifts[s2.id][d] = v2; };
}

function tryChangeShift(shifts, locked, staff, days, allowedShifts) {
  const s = staff[Math.floor(Math.random() * staff.length)];
  if (!s) return null;
  const d = Math.floor(Math.random() * days) + 1;
  if (locked[s.id][d]) return null;
  const cur        = shifts[s.id][d];
  const candidates = allowedShifts[s.id].concat(['休']);
  const next       = candidates[Math.floor(Math.random() * candidates.length)];
  if (cur === next) return null;
  shifts[s.id][d] = next;
  return () => { shifts[s.id][d] = cur; };
}

/** s1のd1日目 ↔ s2のd2日目 の対角交換 */
function trySwapDayBetweenStaff(shifts, locked, staff, days) {
  if (staff.length < 2) return null;
  const i1 = Math.floor(Math.random() * staff.length);
  let i2   = Math.floor(Math.random() * staff.length);
  if (i1 === i2) i2 = (i2 + 1) % staff.length;
  const s1 = staff[i1], s2 = staff[i2];
  const d1 = Math.floor(Math.random() * days) + 1;
  const d2 = Math.floor(Math.random() * days) + 1;
  if (d1 === d2 || locked[s1.id][d1] || locked[s2.id][d2]) return null;
  const v1 = shifts[s1.id][d1], v2 = shifts[s2.id][d2];
  if (v1 === v2) return null;
  shifts[s1.id][d1] = v2; shifts[s2.id][d2] = v1;
  return () => { shifts[s1.id][d1] = v1; shifts[s2.id][d2] = v2; };
}

/**
 * 責任者ヒエラルキー違反を狙い撃ちして修正
 * より上位者が早/遅で働いているのに下位者が早責/遅責に就いている場合、シフトを交換
 */
function tryFixHierarchyViolation(shifts, locked, staff, days) {
  for (let d = 1; d <= days; d++) {
    // 早責チェック
    const respEarly = staff.find(s => shifts[s.id][d] === '早責');
    if (respEarly && !locked[respEarly.id][d]) {
      const moreCapable = staff.filter(s => {
        const sh = shifts[s.id][d] || '';
        return s.id !== respEarly.id && !locked[s.id][d] &&
          isWork(sh) && isEarlyCategory(sh) && !isTraining(sh) &&
          (s.allowedShifts || []).includes('早責') &&
          getStaffPriority(s) < getStaffPriority(respEarly);
      });
      if (moreCapable.length > 0) {
        moreCapable.sort((a, b) => getStaffPriority(a) - getStaffPriority(b));
        const better = moreCapable[0];
        const v1 = shifts[respEarly.id][d], v2 = shifts[better.id][d];
        shifts[respEarly.id][d] = v2; shifts[better.id][d] = v1;
        return () => { shifts[respEarly.id][d] = v1; shifts[better.id][d] = v2; };
      }
    }
    // 遅責チェック
    const respLate = staff.find(s => shifts[s.id][d] === '遅責');
    if (respLate && !locked[respLate.id][d]) {
      const moreCapable = staff.filter(s => {
        const sh = shifts[s.id][d] || '';
        return s.id !== respLate.id && !locked[s.id][d] &&
          isWork(sh) && isLate(sh) &&
          (s.allowedShifts || []).includes('遅責') &&
          getStaffPriority(s) < getStaffPriority(respLate);
      });
      if (moreCapable.length > 0) {
        moreCapable.sort((a, b) => getStaffPriority(a) - getStaffPriority(b));
        const better = moreCapable[0];
        const v1 = shifts[respLate.id][d], v2 = shifts[better.id][d];
        shifts[respLate.id][d] = v2; shifts[better.id][d] = v1;
        return () => { shifts[respLate.id][d] = v1; shifts[better.id][d] = v2; };
      }
    }
  }
  return null;
}

/** 公休不足のスタッフを狙い撃ちして休みを挿入（遅→休→早パターンを避けて挿入） */
function tryFixOffShortage(shifts, locked, staff, days) {
  const shuffled = [...staff];
  shuffleArray(shuffled);
  for (const s of shuffled) {
    const deficit = (s.maxOff || 0) - countOff(shifts, s, days);
    if (deficit <= 0) continue;

    // 挿入候補を「安全日」と「危険日」に分類
    // 危険: 遅→[d]→早 になるパターン（badRest を新たに作る）
    const goodDays = [], badDays = [];
    for (let d = 1; d <= days; d++) {
      if (locked[s.id][d] || !isWork(shifts[s.id][d])) continue;
      const prev = d > 1    ? shifts[s.id][d - 1] : '';
      const next = d < days ? shifts[s.id][d + 1] : '';
      if (isLate(prev) && isEarlyCategory(next)) badDays.push(d);
      else goodDays.push(d);
    }
    // 安全な日を優先。なければ仕方なく危険日から
    const candidates = goodDays.length > 0 ? goodDays : badDays;
    if (!candidates.length) continue;
    const d   = candidates[Math.floor(Math.random() * candidates.length)];
    const old = shifts[s.id][d];
    shifts[s.id][d] = '休';
    return () => { shifts[s.id][d] = old; };
  }
  return null;
}

/**
 * 遅→休→早 パターンを狙い撃ちして修正（ランダム選択・優先度付き）
 * 方法1: 休み日(d) ↔ 遠い出勤日 を交換
 * 方法2: 翌日の早系(d+1) ↔ 休み日（優先）or 遅系の日 と交換 → 遅→休→休 になる
 * 方法3: 前日の遅番(d-1) ↔ 早系 or 休み日 と交換
 */
function tryFixBadRest(shifts, locked, staff, days) {
  // スタッフ順をシャッフルして偏りを防ぐ
  const shuffledStaff = [...staff];
  shuffleArray(shuffledStaff);

  for (const s of shuffledStaff) {
    // 違反パターンを収集してランダムに選択
    const violations = [];
    for (let d = 2; d < days; d++) {
      const prev = shifts[s.id][d - 1];
      const cur  = shifts[s.id][d];
      const next = shifts[s.id][d + 1];
      if (isLate(prev) && isOff(cur) && isEarlyCategory(next)) violations.push(d);
    }
    if (!violations.length) continue;
    shuffleArray(violations);

    for (const d of violations) {
      // 方法1: 休み日(d) ↔ 遠い出勤日 を交換（休みを別の安全な位置へ）
      if (!locked[s.id][d]) {
        const cands = [];
        for (let d3 = 1; d3 <= days; d3++) {
          if (d3 >= d - 1 && d3 <= d + 1) continue;
          if (locked[s.id][d3]) continue;
          if (isWork(shifts[s.id][d3])) cands.push(d3);
        }
        shuffleArray(cands);
        if (cands.length) {
          const d3 = cands[0];
          const v1 = shifts[s.id][d], v3 = shifts[s.id][d3];
          shifts[s.id][d] = v3; shifts[s.id][d3] = v1;
          return () => { shifts[s.id][d] = v1; shifts[s.id][d3] = v3; };
        }
      }

      // 方法2: 翌日の早系(d+1) ↔ 休み日(優先) or 遅系の日 と交換 → 遅→休→休 になる
      if (!locked[s.id][d + 1]) {
        const restCands = [], lateCands = [];
        for (let d3 = 1; d3 <= days; d3++) {
          if (d3 >= d - 1 && d3 <= d + 1) continue;
          if (locked[s.id][d3]) continue;
          if (isOff(shifts[s.id][d3])) restCands.push(d3);
          else if (isLate(shifts[s.id][d3])) lateCands.push(d3);
        }
        shuffleArray(restCands);
        shuffleArray(lateCands);
        // 休み日との交換を優先（遅→休→休 は安全）、なければ遅系と交換
        const d3m2 = restCands.length > 0 ? restCands[0] : lateCands[0];
        if (d3m2 !== undefined) {
          const d3 = d3m2;
          const v1 = shifts[s.id][d + 1], v3 = shifts[s.id][d3];
          shifts[s.id][d + 1] = v3; shifts[s.id][d3] = v1;
          return () => { shifts[s.id][d + 1] = v1; shifts[s.id][d3] = v3; };
        }
      }

      // 方法3: 前日の遅番(d-1) ↔ 早系 or 休み日 と交換
      if (!locked[s.id][d - 1]) {
        const restCands = [], earlyCands = [];
        for (let d3 = 1; d3 <= days; d3++) {
          if (d3 >= d - 1 && d3 <= d + 1) continue;
          if (locked[s.id][d3]) continue;
          if (isOff(shifts[s.id][d3])) restCands.push(d3);
          else if (isEarlyCategory(shifts[s.id][d3])) earlyCands.push(d3);
        }
        shuffleArray(restCands);
        shuffleArray(earlyCands);
        // 休み日との交換を優先（休→休→早 は安全）、なければ早系と交換
        const d3m3 = restCands.length > 0 ? restCands[0] : earlyCands[0];
        if (d3m3 !== undefined) {
          const d3 = d3m3;
          const v1 = shifts[s.id][d - 1], v3 = shifts[s.id][d3];
          shifts[s.id][d - 1] = v3; shifts[s.id][d3] = v1;
          return () => { shifts[s.id][d - 1] = v1; shifts[s.id][d3] = v3; };
        }
      }
    }
  }
  return null;
}

/**
 * 公休余剰スタッフ ↔ 公休不足スタッフ のシフトを交換
 * 公休不足者の出勤日に、公休余剰者が同じシフトをこなせる場合にスワップ
 * allowedShifts: prefs 適用済みの担当可能シフトマップ
 */
function trySwapRestForWork(shifts, locked, staff, days, allowedShifts) {
  // 全スタッフの公休数を一度だけ集計（filter/sort 内での再計算を排除）
  const offCache = {};
  staff.forEach(s => { offCache[s.id] = countOff(shifts, s, days); });

  const shuffled = [...staff];
  shuffleArray(shuffled);

  for (const defStaff of shuffled) {
    if (offCache[defStaff.id] >= (defStaff.maxOff || 0)) continue;

    const workDays = [];
    for (let d = 1; d <= days; d++) {
      if (!locked[defStaff.id][d] && isWork(shifts[defStaff.id][d])) workDays.push(d);
    }
    shuffleArray(workDays);

    for (const d of workDays) {
      const defShift = shifts[defStaff.id][d];

      const reps = staff.filter(rep => {
        if (rep.id === defStaff.id) return false;
        if (locked[rep.id][d]) return false;
        if (!isOff(shifts[rep.id][d])) return false;
        if (offCache[rep.id] <= (rep.maxOff || 0)) return false;
        if (wouldExceedConsWork(shifts, rep, d, days)) return false;
        return (allowedShifts[rep.id] || []).includes(defShift);
      });
      if (!reps.length) continue;

      // 余剰が最大の人を優先（キャッシュ済みカウントを使用）
      reps.sort((a, b) =>
        (offCache[b.id] - (b.maxOff || 0)) - (offCache[a.id] - (a.maxOff || 0)));
      const rep = reps[0];

      const v1 = shifts[defStaff.id][d];
      const v2 = shifts[rep.id][d];
      shifts[defStaff.id][d] = v2;
      shifts[rep.id][d] = v1;
      return () => { shifts[defStaff.id][d] = v1; shifts[rep.id][d] = v2; };
    }
  }
  return null;
}

/**
 * 公休余剰のスタッフの休み日を早番/遅番に変換（余ったら早か遅に入れる）
 * 人員不足の日を優先して埋める
 * allowedShifts: prefs 適用済みの担当可能シフトマップ
 */
function tryConvertSurplusRest(shifts, locked, staff, days, allowedShifts) {
  const shuffled = [...staff];
  shuffleArray(shuffled);

  for (const s of shuffled) {
    const surplus = countOff(shifts, s, days) - (s.maxOff || 0);
    if (surplus <= 0) continue;

    // prefs 適用済みリストから早/遅シフトのみ抽出
    const earlyLateShifts = (allowedShifts[s.id] || []).filter(sh => {
      return (isEarlyCategory(sh) || isLate(sh)) && !isTraining(sh);
    });
    if (!earlyLateShifts.length) continue;

    // 休み日をランダム順で探索
    const restDays = [];
    for (let d = 1; d <= days; d++) {
      if (!locked[s.id][d] && isOff(shifts[s.id][d])) restDays.push(d);
    }
    shuffleArray(restDays);

    for (const d of restDays) {
      // 連勤超過チェック: この休みを出勤に変えると上限を超えるなら除外
      if (wouldExceedConsWork(shifts, s, d, days)) continue;

      // 人員不足のシフトを優先、なければ担当可能な早/遅から選ぶ
      const needyShifts = earlyLateShifts.filter(sh => {
        const req = optDayReq(sh, d);
        if (!req) return false;
        const count = staff.filter(st => shifts[st.id][d] === sh).length;
        return count < req;
      });
      const targetList = needyShifts.length > 0 ? needyShifts : earlyLateShifts;
      shuffleArray(targetList);

      const old = shifts[s.id][d];
      shifts[s.id][d] = targetList[0];
      return () => { shifts[s.id][d] = old; };
    }
  }
  return null;
}

/**
 * 連鎖スワップ（3段 or 4段）: 公休不足者を休ませるための連鎖代替
 *
 * 3段:  defStaff(X)→休 / A(Y→X) / B(余剰休→Y)
 * 4段:  defStaff(X)→休 / A(Y→X) / C(Z→Y) / B(余剰休→Z)
 *
 * 例（4段）:
 *   A(早責)→休
 *   C(早)→早責
 *   E(早総務)→早
 *   F(余剰休)→早総務  ← これでFの余剰を活用できる！
 */
function tryCascadeSwapForRest(shifts, locked, staff, days, allowedShifts) {
  const shuffled = [...staff];
  shuffleArray(shuffled);

  // 余剰休日カウントをキャッシュ（パフォーマンス改善）
  const offCountCache = {};
  staff.forEach(s => {
    let c = 0;
    for (let d = 1; d <= days; d++) { if (isPublicOff(shifts[s.id][d])) c++; }
    offCountCache[s.id] = c;
  });

  for (const defStaff of shuffled) {
    if (offCountCache[defStaff.id] >= (defStaff.maxOff || 0)) continue;

    const workDays = [];
    for (let d = 1; d <= days; d++) {
      if (!locked[defStaff.id][d] && isWork(shifts[defStaff.id][d])) workDays.push(d);
    }
    shuffleArray(workDays);

    for (const d of workDays) {
      const shiftX = shifts[defStaff.id][d]; // defStaff のシフト

      // A: shiftX をこなせる、別シフトで出勤中の人
      // ※ defStaff が休むため A が shiftX を担う。階層違反にならない A のみ選ぶ
      const candidatesA = staff.filter(A => {
        if (A.id === defStaff.id) return false;
        if (locked[A.id][d] || !isWork(shifts[A.id][d])) return false;
        if (shifts[A.id][d] === shiftX) return false;
        if (!(allowedShifts[A.id] || []).includes(shiftX)) return false;
        // A が shiftX に就いたとき、defStaff（休む）を除いて階層違反が起きないか
        if (wouldCauseHierarchyViolation(shifts, staff, allowedShifts, A, d, shiftX, [defStaff.id])) return false;
        return true;
      });
      shuffleArray(candidatesA);

      for (const A of candidatesA) {
        const shiftY = shifts[A.id][d]; // A のシフト

        // ───── 3段連鎖を先に試す ─────
        const surplus3 = staff.filter(B => {
          if (B.id === defStaff.id || B.id === A.id) return false;
          if (locked[B.id][d] || !isOff(shifts[B.id][d])) return false;
          if (offCountCache[B.id] <= (B.maxOff || 0)) return false;
          if (wouldExceedConsWork(shifts, B, d, days)) return false;
          return (allowedShifts[B.id] || []).includes(shiftY);
        });
        if (surplus3.length) {
          shuffleArray(surplus3);
          const B = surplus3[0];
          const oD = shifts[defStaff.id][d], oA = shifts[A.id][d], oB = shifts[B.id][d];
          shifts[defStaff.id][d] = oB; shifts[A.id][d] = oD; shifts[B.id][d] = oA;
          return () => { shifts[defStaff.id][d] = oD; shifts[A.id][d] = oA; shifts[B.id][d] = oB; };
        }

        // ───── 4段連鎖にフォールバック ─────
        // C: shiftY をこなせる、別シフトで出勤中の人
        const candidatesC = staff.filter(C => {
          if (C.id === defStaff.id || C.id === A.id) return false;
          if (locked[C.id][d] || !isWork(shifts[C.id][d])) return false;
          const cShift = shifts[C.id][d];
          if (cShift === shiftX || cShift === shiftY) return false;
          return (allowedShifts[C.id] || []).includes(shiftY);
        });
        shuffleArray(candidatesC);

        for (const C of candidatesC) {
          const shiftZ = shifts[C.id][d]; // C のシフト

          // B: 余剰休日を持ち shiftZ をこなせる人
          const surplus4 = staff.filter(B => {
            if ([defStaff.id, A.id, C.id].includes(B.id)) return false;
            if (locked[B.id][d] || !isOff(shifts[B.id][d])) return false;
            if (offCountCache[B.id] <= (B.maxOff || 0)) return false;
            if (wouldExceedConsWork(shifts, B, d, days)) return false;
            return (allowedShifts[B.id] || []).includes(shiftZ);
          });
          if (!surplus4.length) continue;

          shuffleArray(surplus4);
          const B = surplus4[0];
          // 4段実行: defStaff→休, A→X, C→Y, B→Z
          const oD = shifts[defStaff.id][d], oA = shifts[A.id][d];
          const oC = shifts[C.id][d],        oB = shifts[B.id][d];
          shifts[defStaff.id][d] = oB;  // 休
          shifts[A.id][d]        = oD;  // shiftX（昇格）
          shifts[C.id][d]        = oA;  // shiftY
          shifts[B.id][d]        = oC;  // shiftZ（余剰人材が担う）
          return () => {
            shifts[defStaff.id][d] = oD; shifts[A.id][d] = oA;
            shifts[C.id][d]        = oC; shifts[B.id][d] = oB;
          };
        }
      }
    }
  }
  return null;
}

/** 人員不足の日・シフトを狙い撃ちして修正 */
function tryFixUnderstaffing(shifts, locked, staff, days, allowedShifts) {
  const shiftKeys = getWorkShiftKeys();
  for (let d = 1; d <= days; d++) {
    for (const sh of shiftKeys) {
      const req   = optDayReq(sh, d);
      if (!req) continue;
      const count = staff.filter(s => shifts[s.id][d] === sh).length;
      if (count >= req) continue;
      const cands = staff.filter(s =>
        !locked[s.id][d] && shifts[s.id][d] === '休' && allowedShifts[s.id].includes(sh));
      if (!cands.length) continue;
      const s = cands[Math.floor(Math.random() * cands.length)];
      const old = shifts[s.id][d];
      shifts[s.id][d] = sh;
      return () => { shifts[s.id][d] = old; };
    }
  }
  return null;
}

/**
 * 遅→休→早 を2人連携で修正（複合ムーブ）
 * バッドレストのスタッフが「早系」に入っている日を、余剰休日を持つ別スタッフと交換
 * → badRest解消 + 公休不足解消 + 余剰休日削減 を同時に行う
 */
function tryCompoundFixBadRest(shifts, locked, staff, days, allowedShifts) {
  const shuffledStaff = [...staff];
  shuffleArray(shuffledStaff);

  for (const s of shuffledStaff) {
    // badRest パターンを収集
    const violations = [];
    for (let d = 2; d < days; d++) {
      if (isLate(shifts[s.id][d - 1]) && isOff(shifts[s.id][d]) && isEarlyCategory(shifts[s.id][d + 1])) {
        violations.push(d);
      }
    }
    if (!violations.length) continue;
    shuffleArray(violations);

    for (const d of violations) {
      const earlyDay = d + 1;
      if (locked[s.id][earlyDay]) continue;
      const earlyShift = shifts[s.id][earlyDay];

      // 早系シフトを代わりに担当できる、かつ休日余剰があるスタッフを探す
      // ※ s が休む（earlyDay に休みを取る）ため、rep が earlyShift を担う
      const reps = staff.filter(rep => {
        if (rep.id === s.id) return false;
        if (locked[rep.id][earlyDay]) return false;
        if (!isOff(shifts[rep.id][earlyDay])) return false;
        if (countOff(shifts, rep, days) <= (rep.maxOff || 0)) return false;
        if (wouldExceedConsWork(shifts, rep, earlyDay, days)) return false;
        if (!(allowedShifts[rep.id] || []).includes(earlyShift)) return false;
        if (wouldCauseHierarchyViolation(shifts, staff, allowedShifts, rep, earlyDay, earlyShift, [s.id])) return false;
        return true;
      });
      if (!reps.length) continue;

      shuffleArray(reps);
      const rep = reps[0];

      // 交換: s は休み、rep が早系シフトを担当
      const sv = shifts[s.id][earlyDay];   // 早系シフト
      const rv = shifts[rep.id][earlyDay]; // 休み
      shifts[s.id][earlyDay]   = rv;  // s → 休み
      shifts[rep.id][earlyDay] = sv;  // rep → 早系シフト
      return () => {
        shifts[s.id][earlyDay]   = sv;
        shifts[rep.id][earlyDay] = rv;
      };
    }
  }
  return null;
}

/**
 * 連勤中の時間帯切替（早↔遅）を狙い撃ちして修正
 * 方法1: 切替日(d) ↔ 同日の別スタッフ(prevCatシフト) を交換 → その場でカテゴリ入れ替え
 *         例: A(遅責)↔B(早責) → Aが前日と同カテゴリになる
 * 方法2: 切替日(d) ↔ 同人の「前日と同カテゴリの出勤日(d3)」を交換 → 時系列を整列
 * 方法3: 切替日(d) ↔ 同人の休み日(d3) を交換 → 連続ブロック分断
 */
function tryFixCategorySwitch(shifts, locked, staff, days, allowedShifts) {
  const shuffledStaff = [...staff];
  shuffleArray(shuffledStaff);

  for (const s of shuffledStaff) {
    // カテゴリ切替違反を収集
    const violations = [];
    const _pme    = getPrevMonthEnd(s);   // 前月末シフト単独でも有効にする
    let consWork  = _pme.cons;
    let prevShift = _pme.lastShift;
    const prevWorked = _pme.cons > 0;     // 前月末が出勤で終わっていたか（バンド不明でも真）
    for (let d = 1; d <= days; d++) {
      const cur = shifts[s.id][d];
      if (isWork(cur)) {
        if (consWork >= 1 && isWork(prevShift)) {
          const pc = getShiftCategory(prevShift), cc = getShiftCategory(cur);
          if (pc && cc && pc !== cc) violations.push(d);
        }
        consWork++;
        prevShift = cur;
      } else {
        consWork = 0;
        prevShift = cur;
      }
    }
    if (!violations.length) continue;
    shuffleArray(violations);

    for (const d of violations) {
      if (locked[s.id][d]) continue;
      const curShift = shifts[s.id][d];
      const curCat   = getShiftCategory(curShift);
      const prevCat  = d > 1 ? getShiftCategory(shifts[s.id][d - 1]) : null;
      if (!prevCat || !curCat) continue;

      // 方法1: 同日の別スタッフ(prevCatシフト) と交換 → その場でカテゴリ入れ替え
      // 副店長どうしの 早責↔遅責 スワップなど
      {
        const interCands = staff.filter(rep => {
          if (rep.id === s.id) return false;
          if (locked[rep.id][d]) return false;
          const rsh = shifts[rep.id][d];
          if (!isWork(rsh)) return false;
          if (getShiftCategory(rsh) !== prevCat) return false; // repは prevCat 系
          // 互いに相手のシフトに入れるか
          if (!(allowedShifts[s.id]   || []).includes(rsh))     return false;
          if (!(allowedShifts[rep.id] || []).includes(curShift)) return false;
          return true;
        });
        if (interCands.length) {
          shuffleArray(interCands);
          const rep = interCands[0];
          const v1 = shifts[s.id][d], v2 = shifts[rep.id][d];
          shifts[s.id][d] = v2; shifts[rep.id][d] = v1;
          return () => { shifts[s.id][d] = v1; shifts[rep.id][d] = v2; };
        }
      }

      // 方法2: 切替日(d) ↔ 同人の「prevCatと同じカテゴリの出勤日(d3)」を交換
      // → day d が prevCat になり前日との切替が解消される
      {
        const matchCands = [];
        for (let d3 = 1; d3 <= days; d3++) {
          if (Math.abs(d3 - d) <= 1) continue; // 隣接日は交換しても意味がない
          if (locked[s.id][d3]) continue;
          if (!isWork(shifts[s.id][d3])) continue;
          if (getShiftCategory(shifts[s.id][d3]) === prevCat) matchCands.push(d3);
        }
        if (matchCands.length) {
          shuffleArray(matchCands);
          const d3 = matchCands[0];
          const v1 = shifts[s.id][d], v3 = shifts[s.id][d3];
          shifts[s.id][d] = v3; shifts[s.id][d3] = v1;
          return () => { shifts[s.id][d] = v1; shifts[s.id][d3] = v3; };
        }
      }

      // 方法3: 切替日(d) ↔ 休み日(d3) を交換 → 連続ブロックを分断して切替を解消
      {
        const restCands = [];
        for (let d3 = 1; d3 <= days; d3++) {
          if (Math.abs(d3 - d) <= 1) continue;
          if (locked[s.id][d3]) continue;
          if (isOff(shifts[s.id][d3])) restCands.push(d3);
        }
        if (restCands.length) {
          shuffleArray(restCands);
          const d3 = restCands[0];
          const v1 = shifts[s.id][d], v3 = shifts[s.id][d3];
          shifts[s.id][d] = v3; shifts[s.id][d3] = v1;
          return () => { shifts[s.id][d] = v1; shifts[s.id][d3] = v3; };
        }
      }
    }
  }
  return null;
}

/**
 * 単発出勤（前後が両方休み）を解消
 * 方法1(スタッフ間): A の単発シフトを、隣日が出勤のスタッフ B に譲渡（A は休み）
 *   → 日別カバレッジ不変。A の公休+1（公休不足の A/B に有効）
 * 方法2(スタッフ間): A が隣日(d±1) の B のシフトを引き取り、B は休み
 *   → 日別カバレッジ不変。A の単発がクラスタ化（公休余剰スタッフに有効）
 * 方法3(個人内): 単発出勤日 ↔ クラスタ隣接の休み日 を交換
 * ※ 全方法で 遅→早 / 遅→休→早 / 連勤超過 / ヒエラルキー違反 をチェック
 */
function tryFixSingleWork(shifts, locked, staff, days, allowedShifts) {
  const shuffledStaff = [...staff];
  shuffleArray(shuffledStaff);
  const checkLE = AppState.settings.forbidLateEarly;

  for (const A of shuffledStaff) {
    const singles = [];
    for (let d = 2; d < days; d++) {
      if (!isWork(shifts[A.id][d])) continue;
      if (!isWork(shifts[A.id][d - 1]) && !isWork(shifts[A.id][d + 1])) singles.push(d);
    }
    if (!singles.length) continue;
    shuffleArray(singles);

    for (const d of singles) {
      const w = shifts[A.id][d];

      // 方法1: A の単発シフト w を B が引き取り、A は休む
      // 条件: B はその日休み（unlocked）、w を担当可、d±1 のどちらかが出勤（クラスタ拡張）
      if (!locked[A.id][d]) {
        const cands = staff.filter(B => {
          if (B.id === A.id) return false;
          if (locked[B.id][d]) return false;
          if (!isOff(shifts[B.id][d])) return false;
          if (!(allowedShifts[B.id] || B.allowedShifts || []).includes(w)) return false;
          const pv = d > 1    ? shifts[B.id][d - 1] : '';
          const nx = d < days ? shifts[B.id][d + 1] : '';
          if (!isWork(pv) && !isWork(nx)) return false; // B も単発になるなら不可
          if (checkLE) {
            if (isLate(pv) && isEarlyCategory(w)) return false;
            if (isLate(w) && isEarlyCategory(nx)) return false;
          }
          // B の連勤超過チェック（d を出勤とした場合）
          const saved = shifts[B.id][d];
          shifts[B.id][d] = w;
          const exceed = wouldExceedConsWork(shifts, B, d, days);
          shifts[B.id][d] = saved;
          if (exceed) return false;
          // 責任者シフトならヒエラルキーチェック（A はその日休む前提）
          if (wouldCauseHierarchyViolation(shifts, staff, allowedShifts, B, d, w, [A.id])) return false;
          return true;
        });
        shuffleArray(cands);
        if (cands.length) {
          const B = cands[0];
          const vB = shifts[B.id][d];
          shifts[A.id][d] = '休'; shifts[B.id][d] = w;
          return () => { shifts[A.id][d] = w; shifts[B.id][d] = vB; };
        }
      }

      // 方法2: 隣日 e(d±1) で働いている B のシフトを A が引き取り、B は休む
      for (const e of [d - 1, d + 1]) {
        if (e < 1 || e > days) continue;
        if (locked[A.id][e]) continue;
        const candsB = staff.filter(B => {
          if (B.id === A.id) return false;
          if (locked[B.id][e]) return false;
          const wB = shifts[B.id][e];
          if (!isWork(wB)) return false;
          if (!(allowedShifts[A.id] || A.allowedShifts || []).includes(wB)) return false;
          if (checkLE) {
            // A: d と e が連続出勤になる
            if (e === d + 1 && isLate(w) && isEarlyCategory(wB)) return false;
            if (e === d - 1 && isLate(wB) && isEarlyCategory(w)) return false;
            // A の e のさらに外側
            const outer = e === d + 1 ? (e < days ? shifts[A.id][e + 1] : '') : (e > 1 ? shifts[A.id][e - 1] : '');
            if (e === d + 1 && isLate(wB) && isEarlyCategory(outer)) return false;
            if (e === d - 1 && isLate(outer) && isEarlyCategory(wB)) return false;
          }
          // B が e で休んだとき bad-rest にならないか
          const pB = e > 1    ? shifts[B.id][e - 1] : '';
          const nB = e < days ? shifts[B.id][e + 1] : '';
          if (isLate(pB) && isEarlyCategory(nB)) return false;
          // B が単発出勤にならないか（e の両隣が非出勤になる場合）
          // → e-1 と e+1 のどちらかで B が働いていれば B のクラスタは保たれる
          // A の連勤超過チェック
          const saved = shifts[A.id][e];
          shifts[A.id][e] = wB;
          const exceed = wouldExceedConsWork(shifts, A, e, days);
          shifts[A.id][e] = saved;
          if (exceed) return false;
          // 責任者シフトならヒエラルキーチェック（B はその日休む前提）
          if (wouldCauseHierarchyViolation(shifts, staff, allowedShifts, A, e, wB, [B.id])) return false;
          return true;
        });
        shuffleArray(candsB);
        if (candsB.length) {
          const B  = candsB[0];
          const wB = shifts[B.id][e];
          const vA = shifts[A.id][e];
          shifts[A.id][e] = wB; shifts[B.id][e] = '休';
          return () => { shifts[A.id][e] = vA; shifts[B.id][e] = wB; };
        }
      }

      // 方法3(個人内): d(単発出勤) ↔ d3(クラスタ隣接の休み) を交換
      if (!locked[A.id][d]) {
        const cands = [];
        for (let d3 = 1; d3 <= days; d3++) {
          if (Math.abs(d3 - d) <= 1) continue;
          if (locked[A.id][d3]) continue;
          if (!isOff(shifts[A.id][d3])) continue;
          const prevD3 = d3 > 1    ? shifts[A.id][d3 - 1] : '';
          const nextD3 = d3 < days ? shifts[A.id][d3 + 1] : '';
          if (!isWork(prevD3) && !isWork(nextD3)) continue; // クラスタ隣接でない
          if (checkLE) {
            if (isLate(prevD3) && isEarlyCategory(w)) continue;
            if (isLate(w) && isEarlyCategory(nextD3)) continue;
          }
          cands.push(d3);
        }
        shuffleArray(cands);
        if (cands.length) {
          const d3 = cands[0];
          const v3 = shifts[A.id][d3];
          shifts[A.id][d] = v3; shifts[A.id][d3] = w;
          return () => { shifts[A.id][d] = w; shifts[A.id][d3] = v3; };
        }
      }
    }
  }
  return null;
}

/** 遅→早違反を狙い撃ちして修正（前後の休みと入れ替え） */
function tryFixLateEarlyViolation(shifts, locked, staff, days) {
  for (const s of staff) {
    for (let d = 2; d <= days; d++) {
      if (!AppState.settings.forbidLateEarly) break;
      const prev = shifts[s.id][d - 1];
      const cur  = shifts[s.id][d];
      if (!isLate(prev) || !isEarlyCategory(cur)) continue;
      // d-1 を別の休みと交換
      if (!locked[s.id][d - 1]) {
        for (let d3 = 1; d3 <= days; d3++) {
          if (d3 === d - 1 || d3 === d || locked[s.id][d3]) continue;
          if (shifts[s.id][d3] === '休') {
            const v1 = shifts[s.id][d - 1], v3 = shifts[s.id][d3];
            shifts[s.id][d - 1] = v3; shifts[s.id][d3] = v1;
            return () => { shifts[s.id][d - 1] = v1; shifts[s.id][d3] = v3; };
          }
        }
      }
      // d を別の休みと交換
      if (!locked[s.id][d]) {
        for (let d3 = 1; d3 <= days; d3++) {
          if (d3 === d - 1 || d3 === d || locked[s.id][d3]) continue;
          if (shifts[s.id][d3] === '休') {
            const v2 = shifts[s.id][d], v3 = shifts[s.id][d3];
            shifts[s.id][d] = v3; shifts[s.id][d3] = v2;
            return () => { shifts[s.id][d] = v2; shifts[s.id][d3] = v3; };
          }
        }
      }
    }
  }
  return null;
}

// ===== スコア計算 =====

function calculateScore(shifts, allowedShifts, days, P) {
  let score    = 0;
  const staff  = optStaff();
  const reqs   = optReqs();
  const maxCons = AppState.settings.maxConsecutive;
  const shiftKeys = getWorkShiftKeys();

  // 毎日1人出勤ルール: 副店長が2人以上いる場合のみ有効
  // 1人の場合は公休目標と数学的に矛盾するため自動オフ
  const vmCount = staff.filter(s => s.positionType === 'viceManager').length;
  const hasVice = vmCount >= 2;

  // 縦: 各日の必要人数 + 責任者ヒエラルキー
  // staff を1回だけ走査してカウント・責任者特定・ヒエラルキー確認をまとめて行う
  for (let d = 1; d <= days; d++) {
    const counts = {};
    shiftKeys.forEach(k => counts[k] = 0);
    let respEarlyPerson = null, respLatePerson = null;
    let viceWorking = 0;
    staff.forEach(s => {
      const sh = shifts[s.id][d];
      if (counts[sh] !== undefined) counts[sh]++;
      if (sh === '早責') respEarlyPerson = s;
      if (sh === '遅責') respLatePerson  = s;
      if (s.positionType === 'viceManager' && isWork(sh)) viceWorking++;
    });

    // 毎日、副店長が出勤 or 早責・遅責の両方がチーフ以上で埋まっていること
    const chiefCovered = respEarlyPerson && respLatePerson &&
      getStaffPriority(respEarlyPerson) <= 2 && getStaffPriority(respLatePerson) <= 2;
    if (hasVice && viceWorking === 0 && !chiefCovered && ruleOn('vicemanager-absent')) score += (P.viceManagerDailyAbsent || 9000);
    shiftKeys.forEach(k => {
      const req = optDayReq(k, d);
      if (!req) return;
      const diff = req - counts[k];
      if (diff > 0) score += diff * P.understaff;
      // 責任者・総務（早責/遅責/早総/遅総）は同じ時間帯に2人いてはいけないため重罰
      else if (diff < 0) score += (-diff) * ((SOLO_SHIFT_KEYS.includes(k) && ruleOn('resp-duplicate')) ? P.respDuplicate : P.overstaff);
    });

    // スキル別: 指定時間帯（早番/遅番）に必要なスキル保有者数を満たすか
    const skills = AppState.skills || [];
    if (skills.length) {
      skills.forEach(sk => {
        const need = (sk.req != null ? sk.req : (sk.lateReq || 0));
        if (!need) return;
        // 最低ライン min: これを下回ると🔴（強）、min〜need未満は🟡（弱）。
        // 未設定なら min=need（従来どおり不足はすべて強ペナルティ）。
        const min = (sk.min != null && sk.min >= 0 && sk.min <= need) ? sk.min : need;
        const early = (sk.target || 'late') === 'early';
        let have = 0;
        staff.forEach(s => {
          const sh = shifts[s.id][d];
          const inTarget = early ? isEarlyCategory(sh) : isLate(sh);
          // v271: 研修・人数に数えないシフトの保有者は数えない（検査と同じ。この点数はいまどこからも使っていない）
          if (isSkillCountShift(sh) && inTarget && (s.skills || []).includes(sk.name)) have++;
        });
        if (have < min) {
          if (ruleOn('skill-late'))  score += (min - have) * (P.skillLateShortage || 9000); // 最低ライン割れ（強）
          if (ruleOn('skill-short')) score += (need - min) * (P.skillSoftShortage || 1500);
        } else if (have < need) {
          if (ruleOn('skill-short')) score += (need - have) * (P.skillSoftShortage || 1500); // 目標には届かない（弱）
        }
      });
    }

    // 責任者ヒエラルキー違反（pref フィルタ済み allowedShifts で判定）
    if (respEarlyPerson && staff.some(s =>
          s.id !== respEarlyPerson.id &&
          isWork(shifts[s.id][d]) && isEarlyCategory(shifts[s.id][d]) && !isTraining(shifts[s.id][d]) &&
          (allowedShifts[s.id] || s.allowedShifts || []).includes('早責') &&
          getStaffPriority(s) < getStaffPriority(respEarlyPerson))) {
      if (ruleOn('hierarchy')) score += P.hierarchyViolation;
    }
    if (respLatePerson && staff.some(s =>
          s.id !== respLatePerson.id &&
          isWork(shifts[s.id][d]) && isLate(shifts[s.id][d]) &&
          (allowedShifts[s.id] || s.allowedShifts || []).includes('遅責') &&
          getStaffPriority(s) < getStaffPriority(respLatePerson))) {
      if (ruleOn('hierarchy')) score += P.hierarchyViolation;
    }
  }

  // イベント日: 対象スタッフが休んでいたら重罰
  (AppState.events || []).forEach(ev => {
    if (!ev || !ev.day || ev.day < 1 || ev.day > days) return;
    (ev.staffIds || []).forEach(sid => {
      if (!shifts[sid]) return; // 他部門のスタッフは対象外
      if (!isWork(shifts[sid][ev.day]) && ruleOn('event-absent')) score += (P.eventAbsent || 20000);
    });
  });

  // 曜日を事前計算（個人希望: 土日休み判定用）
  const _wd = [0];
  for (let d = 1; d <= days; d++) _wd[d] = getWeekday(AppState.settings.targetMonth, d);

  // 横: 各スタッフのルール
  staff.forEach(s => {
    const _pme    = getPrevMonthEnd(s);   // 前月末シフト単独でも有効にする
    let consWork  = _pme.cons;
    let prevShift = _pme.lastShift;
    const prevWorked = _pme.cons > 0;     // 前月末が出勤で終わっていたか（バンド不明でも真）
    let offCount  = 0, earlyCount = 0, lateCount = 0;
    let lockedOff = 0, unlockedOff = 0; // viceManager 用（既存ループ内で同時集計）
    let offRun    = 0, pairRestRuns = 0; // 連休（2連休以上）の検出用
    let pubRun    = 0; // 公休のみの連続数（連休最大3日ルール用。余・有給は数えない）
    // 個人希望（土日休み・休み方）の重み: 定数(6000)・公休(4000)より下に置き優先順位を守る
    const wkW = s.weekendPref === 'hard' ? 3500 : (s.weekendPref === 'soft' ? 600 : 0);
    const styleSpread = (s.restStyle || '').startsWith('spread');
    const stylePair   = (s.restStyle || '').startsWith('pair');
    const styleW = (s.restStyle || '').endsWith('hard') ? 3000 : 500;

    for (let d = 1; d <= days; d++) {
      const cur = shifts[s.id][d];

      if (isWork(cur)) {
        if (offRun >= 2) pairRestRuns++;
        offRun = 0;
        pubRun = 0;

        if (!isTraining(cur)) {
          // 担当外シフト
          if (!allowedShifts[s.id].includes(cur)) score += P.disallowedShift;
        }

        consWork++;
        const myMaxCons = getMaxConsFor(s); // 個人の連勤上限（超えたら絶対NG）
        if (consWork > myMaxCons) {
          // 連勤上限超過は🔴（絶対NG）。個人設定で5勤OKにした人だけ5まで許容。
          const over = consWork - myMaxCons;
          score += P.consBase * over + P.consSq * over * over;
        }

        // 個人希望: 土日休み（土日に出勤したら減点）
        if (wkW && (_wd[d] === 0 || _wd[d] === 6) && ruleOn('weekend-pref')) score += wkW;
        // 個人希望: 分散派（勤務は3連勤前後まで。4日目以降に減点）
        if (styleSpread && consWork > 3 && ruleOn('rest-style')) score += styleW;

        // 遅→早禁止
        if (AppState.settings.forbidLateEarly && isLate(prevShift) && isEarlyCategory(cur) && ruleOn('late-early')) {
          score += P.lateEarly;
        }

        // prefs（早遅希望）違反: checkViolations と整合させてスコアに反映
        if (s.prefs && s.prefs.length > 0 && ruleOn('pref-mismatch')) {
          if (isEarlyCategory(cur) && !s.prefs.includes('早可')) score += (P.prefMismatch || 12000);
          if (isLate(cur)          && !s.prefs.includes('遅可')) score += (P.prefMismatch || 12000);
        }

        // 夜勤翌日は必ず休み
        if (isNight(prevShift) && ruleOn('night-after-work')) score += (P.nightAfterWork || 8000);

        // 連勤中の時間帯切替
        if (consWork >= 2 && isWork(prevShift)) {
          const pc = getShiftCategory(prevShift), cc = getShiftCategory(cur);
          if (pc && cc && pc !== cc && ruleOn('category-switch')) score += P.categorySwitch;
        }

        if (isEarly(cur)) earlyCount++;
        else if (isLate(cur)) lateCount++;

        // 翌日が固定の早番系（研修含む）の日に遅番はほぼ禁止（遅→研/遅→早が確定するため）
        if (isLate(cur) && _noLateDayMap[s.id] && _noLateDayMap[s.id].has(d)) {
          score += (P.prefMismatch || 12000);
        }
        prevShift = cur;

      } else {
        if (isOff(cur)) {
          // 公休のみ maxOff 目標にカウント（有給・季節休暇などは別枠）
          if (isPublicOff(cur)) {
            offCount++;
            if (s.positionType === 'viceManager') {
              const isLockedOff =
                isPublicOff((AppState.requests[s.id]    || {})[d]) ||
                isPublicOff((AppState.fixedShifts[s.id] || {})[d]);
              if (isLockedOff) lockedOff++;
              else unlockedOff++;
            }
          }
          offRun++;
          // 連休は設定した上限日数まで（有給も連休に数える。「余」は人員余りの都合なので除外）
          if (cur !== '余') {
            pubRun++;
            if (pubRun > getMaxOffRunFor(s)) {
              const restLocked =
                isOff((AppState.requests[s.id]    || {})[d]) ||
                isOff((AppState.fixedShifts[s.id] || {})[d]);
              if (!restLocked && ruleOn('long-rest')) score += (P.longRest || 2000);
            }
          } else {
            pubRun = 0; // 「余」は連休を分断
          }
        }
        consWork = 0;

        // 個人希望: 連休派（ポツンと1日だけの休みに減点 → 連休にまとまる方向へ）
        if (stylePair && cur !== '余' && d > 1 && d < days) {
          const pvP = shifts[s.id][d - 1], nxP = shifts[s.id][d + 1];
          if (isWork(pvP) && isWork(nxP) && ruleOn('rest-style')) score += styleW;
        }

        // 個人ルール: 遅→早の切替時は2連休以上必須（遅→休1日→早 を強く禁止）
        if (s.needPairRest && d > 1 && d < days) {
          const pv2 = shifts[s.id][d - 1], nx2 = shifts[s.id][d + 1];
          if (isWork(pv2) && isWork(nx2) && isLate(pv2) && isEarlyCategory(nx2) && ruleOn('pair-rest')) {
            score += (P.lateEarly || 2500) * 2;
          }
        }

        // 単発休みペナルティ
        if (AppState.settings.penaltySingleOff && d > 1 && d < days) {
          const pv = shifts[s.id][d - 1], nx = shifts[s.id][d + 1];
          if (isWork(pv) && isWork(nx)) {
            if (isLate(pv) && isEarlyCategory(nx)) { if (ruleOn('bad-rest')) score += P.badRest; }
            else score += P.singleOff;
          }
        }
        prevShift = cur;
      }
    }

    // 早遅バランス（「均等」の人は自動チーム分けで決めた軸の比率に置き換える。
    // 均等目標のままだと「片寄せ」ペナルティと綱引きになり切替が残るため）
    const balKey  = s.balance || 'balanced';
    let balance   = SHIFT_BALANCE[balKey];
    if (balKey === 'balanced' && _autoBandMap[s.id]) {
      balance = _autoBandMap[s.id] === 'early' ? SHIFT_BALANCE.earlyHeavy : SHIFT_BALANCE.lateHeavy;
    }
    const totalWork = earlyCount + lateCount;
    if (balance && totalWork > 0) {
      score += (Math.abs(earlyCount - totalWork * balance.earlyRatio) +
                Math.abs(lateCount  - totalWork * balance.lateRatio)) * P.balanceDiff;
    }

    // 早番・遅番の片寄せ: 1人がどちらかの時間帯に集中するほど「連勤中の切替」「遅→休→早」が
    // 起きにくくなる。少ない方の時間帯の日数にペナルティを与え、自動的にチーム分けへ寄せる。
    if (earlyCount > 0 && lateCount > 0) {
      score += Math.min(earlyCount, lateCount) * (P.bandConcentration || 700);
    }

    // 単発出勤
    if (AppState.settings.penaltySingleOff) {
      for (let d = 2; d < days; d++) {
        if (!isWork(shifts[s.id][d])) continue;
        if (!isWork(shifts[s.id][d - 1]) && !isWork(shifts[s.id][d + 1]) && ruleOn('single-work')) score += P.singleWork;
      }
    }

    // 連休（2連休以上のまとまり）ボーナス: 細切れの休みより連休を優先
    if (offRun >= 2) pairRestRuns++;
    score -= pairRestRuns * (P.restPairBonus || 0);

    // 連休回数の目標: 個人設定 > 全体設定 の優先で、足りない回数分を回避（なるべく）
    const pairTarget = (s.pairRestTarget > 0)
      ? s.pairRestTarget
      : (AppState.settings.pairRestTarget || 0);
    if (pairTarget > 0 && pairRestRuns < pairTarget) {
      score += (pairTarget - pairRestRuns) * 800;
    }

    // 公休不足のみペナルティ（余剰は余力として許容、targetedムーブで自然に削減）。
    // 二次項を足して「一人に不足が集中」を強く罰する＝負担を全員に分散させる
    // （例: 1人が-5 は、5人が-1 よりずっと高コストになる）。
    const offDiff = offCount - (s.maxOff || 0);
    if (offDiff < 0) {
      const short = -offDiff;
      score += short * P.offShortage + short * short * (P.offShortageSq || 1500);
    }

    // 副店長: 目標を超えた unlocked 休日にのみペナルティ（offShortage との矛盾を排除）
    // lockedOff / unlockedOff は上のループ内で既に集計済み
    if (s.positionType === 'viceManager') {
      const targetUnlocked = Math.max(0, (s.maxOff || 0) - lockedOff);
      const excess = unlockedOff - targetUnlocked;
      if (excess > 0) score += excess * P.viceManagerRest;
    }
  });

  return score;
}

// ===== 違反チェック =====

// 研修のシフトを文に書くときの字（v258）。研修の種類に表示用の記号が付いていればその記号、
// 無ければ前の版と同じ「研」（前の版は、研修の key にかかわらず「研」と書いていた）
// 文の中で key を略して書いていた所（早総務→早総）: 表示用の記号が付いていればその記号、無ければ前の版と同じ略し方
function _abbrSym(k, abbr) { const t = getShiftType(k); return t && t.sym ? t.sym : abbr; }
function _trainSym(k) { const t = getShiftType(k); return t && t.sym ? t.sym : '研'; }

function checkViolations(shifts) {
  _shiftKeysCache = null; // キャッシュを毎回リセットして最新の shiftTypes を使う
  const violations = [];
  const staff      = AppState.staff;
  const settings   = AppState.settings;
  const days       = getDaysInMonth(settings.targetMonth);
  const maxCons    = settings.maxConsecutive;
  const shiftKeys  = getWorkShiftKeys();

  // 曜日を事前計算（個人希望: 土日休み判定用）
  const _wdv = [0];
  for (let d = 1; d <= days; d++) _wdv[d] = getWeekday(settings.targetMonth, d);

  staff.forEach(s => {
    const _pme    = getPrevMonthEnd(s);   // 前月末シフト単独でも有効にする
    let consWork  = _pme.cons;
    let prevShift = _pme.lastShift;
    const prevWorked = _pme.cons > 0;     // 前月末が出勤で終わっていたか（バンド不明でも真）
    let offCount  = 0;
    let offRun    = 0;
    let earlyBand = 0, lateBand = 0;   // 早遅バランス判定用（研修は早番帯として数える）
    let surplusN  = 0;                 // 「余」の日数（余剰休みの希望どおりか見るため）
    // キャスト（パート的な少日数勤務）は、単発出勤・長期連休・切替などの
    // リズム系ルールを適用しない（部分勤務では自然に起きるためノイズになる）。
    // 人員不足・スキル・担当外などの構造ルールは通常どおり適用される。
    const isCast = getStaffDepartment(s) === 'cast';
    const effectiveAllowed = (s.allowedShifts || []).concat(['研']); // 研は全員許容
    const reportedDays = new Set();
    // 連勤超過は、1回の連勤につき1件のまま、連勤が続くあいだ中身を更新する。
    // これまでは上限を超えた日に「5連勤」と出して終わりだったため、10連勤でも
    // 「5連勤・1件」と数えられ、5連勤2回を10連勤1回にまとめると🚨が減った
    // ように見えていた。表示は実際の日数にし、答えを比べるときの重み(weight)は
    // 上限を超えた日数にする（早遅バランスと同じ考え方）。
    let openCons = null;
    let consHalf = false;   // いまの連勤に半休が入っているか（注記を連勤の最後まで残すため）
    // 1回の連勤につき1件。len=実際の日数、over=上限を超えた日数、
    // compliance=6連勤以上（上限の設定に関係なくコンプラ違反）。
    const noteCons = (d, lim) => {
      const extra = consHalf ? '　※半休も出勤に数えます' : '';
      const over = Math.max(0, consWork - lim);
      const comp = consWork >= COMPLIANCE_CONS_DAYS;
      const pers = s.personalMaxCons > 0 ? '・個人設定' : '';
      const msg = comp
        ? `⛔ コンプラ違反：${consWork}連勤（6連勤以上は不可。上限${lim}日${over > 0 ? `を${over}日超過` : ''}${pers}）${extra}`
        : `🚨 ${consWork}連勤（上限${lim}日を${over}日超過${pers}）${extra}`;
      const o = openCons || { staffId: s.id, day: d, type: 'consecutive',
                              action: '他の日と入れ替えて休みを挟んでください' };
      // from が 1 より小さいときは前月から続いている
      Object.assign(o, { len: consWork, over, compliance: comp, weight: over, message: msg,
                         from: d - consWork + 1, to: d });
      if (!openCons) { openCons = o; violations.push(o); }
    };
    const wkHard     = s.weekendPref === 'hard';
    const wkSoft     = s.weekendPref === 'soft';
    const pairHard   = s.restStyle === 'pair-hard';
    const pairSoft   = s.restStyle === 'pair-soft';
    const spreadHard = s.restStyle === 'spread-hard';
    const spreadSoft = s.restStyle === 'spread-soft';
    let pairRestBlocks = 0;   // 2連休以上のかたまりの数（連休の目安回数の判定用）

    // 半休は「半分は働いている日」。連勤は切れず、休みとしても数えない。
    const workedOn = (v) => isWork(v) || isHalfWork(v);
    // 半休の時間帯は早番扱い（遅→半、遅→休→半 を通常の遅→早と同じく避ける）。
    // 早番・遅番の割合を数えるときは除くので、ここでは並びの判定にだけ使う。
    const earlySide = (v) => isEarlyCategory(v) || isHalfWork(v);
    for (let d = 1; d <= days; d++) {
      const cur = (shifts[s.id] || {})[d] || '';
      const halfW = isHalfWork(cur);

      if (halfW) {
        // 連勤を数え、時間帯は早番扱いで「遅→早」だけ見る（割合には数えない）
        consWork++;
        if (!isCast && settings.forbidLateEarly && isLate(prevShift)) {
          violations.push({
            staffId: s.id, day: d, type: 'late-early',
            message: `🚨 遅→半休（休みなし・半休は早番扱い）`,
            action:  '順序を入れ替えてください',
          });
        }
        const myMaxConsH = getMaxConsFor(s);
        consHalf = true;
        if (consWork > myMaxConsH || consWork >= COMPLIANCE_CONS_DAYS) noteCons(d, myMaxConsH);
        if (!workedOn((shifts[s.id] || {})[d + 1] || '')) { openCons = null; consHalf = false; }
        offRun = 0;          // 休みの連続を切る
        prevShift = '';      // 時間帯は引き継がない（遅→早の誤判定を防ぐ）
        continue;
      }

      if (isWork(cur)) {
        consWork++;
        if (isLate(cur)) lateBand++; else if (isEarlyCategory(cur)) earlyBand++;
        const myMaxCons = getMaxConsFor(s); // 連勤上限（4 or 個人設定。超えたら🔴絶対NG）
        if (consWork > myMaxCons || consWork >= COMPLIANCE_CONS_DAYS) noteCons(d, myMaxCons);
        if (!workedOn((shifts[s.id] || {})[d + 1] || '')) { openCons = null; consHalf = false; } // 連勤が切れたら次は別の1件

        // 個人希望: 土日休み（絶対＝🚨 / なるべく＝⚠️）
        if ((wkHard || wkSoft) && (_wdv[d] === 0 || _wdv[d] === 6) && ruleOn('weekend-pref')) {
          violations.push({
            staffId: s.id, day: d, type: 'weekend-pref',
            message: `${wkHard ? '🚨' : '⚠️'} ${_wdv[d] === 0 ? '日曜' : '土曜'}に出勤（個人希望: 土日休み・${wkHard ? '絶対' : 'なるべく'}）`,
            action:  'この日を休みにして平日の休みと入れ替えてください',
          });
        }
        // 個人希望: 分散派（勤務は3連勤まで）
        if ((spreadHard || spreadSoft) && consWork === 4 && !reportedDays.has('sp' + d) && ruleOn('rest-style')) {
          violations.push({
            staffId: s.id, day: d, type: 'rest-style',
            message: `${spreadHard ? '🚨' : '⚠️'} 4連勤以上（個人希望: こまめに分散・${spreadHard ? '絶対' : 'なるべく'}）`,
            action:  '3連勤以内になるよう休みを挟んでください',
          });
          reportedDays.add('sp' + d);
        }

        if (!isCast && settings.forbidLateEarly && isLate(prevShift) && isEarlyCategory(cur)) {
          violations.push({
            staffId: s.id, day: d, type: 'late-early',
            message: `🚨 ${isTraining(cur) ? '遅→' + _trainSym(cur) : '遅→早'}（休みなし）`,
            action:  '順序を入れ替えてください',
          });
        }

        // 夜勤翌日は必ず休み（v269: 次の日も夜勤なら続けてよい。最後の夜勤の翌日は休み）
        if (isNight(prevShift) && !isNight(cur)) {
          violations.push({
            staffId: s.id, day: d, type: 'night-after-work',
            message: `🚨 夜勤翌日に出勤（夜勤明けは休み必須）`,
            action:  '夜勤翌日を休みに変更してください',
          });
        }

        if (!isCast && consWork >= 2 && isWork(prevShift)) {
          const pc = getShiftCategory(prevShift), cc = getShiftCategory(cur);
          if (pc && cc && pc !== cc) {
            violations.push({
              staffId: s.id, day: d, type: 'category-switch',
              message: `⚠️ 連勤中の時間帯切替（${shiftSym(prevShift)}→${shiftSym(cur)}）`,
              action:  '連続勤務は同じ時間帯で揃えてください',
            });
          }
        }

        if (!effectiveAllowed.includes(cur)) {
          violations.push({
            staffId: s.id, day: d, type: 'role-mismatch',
            message: `🚨 担当外のシフト（${shiftSym(cur)}）`,
            action:  '担当シフトに変更するかスタッフを変えてください',
          });
        }

        // 日ごとに要るスキル（v264）: その日そのシフトに要るスキルを1つも持たない人が入っている。いつも「絶対」
        // （生成は空いているマスに入れない。🔒・希望・手直しで入ったときにここで出る。社員・キャストとも）
        if (!hasDaySkill(s, cur, d)) {
          const needSk = daySkillsFor(cur, d);
          violations.push({
            staffId: s.id, day: d, type: 'day-skill', role: cur,
            message: `${shiftSym(cur)}に要るスキルがありません（この日は${needSk.map(n => `「${n}」`).join('')}${needSk.length > 1 ? 'のどれか' : ''}を持つ人だけ）`,
            action:  'スキルを持つ人と入れ替えるか、この日の要るスキルを見直してください',
          });
        }

        // prefs チェック
        if (s.prefs && s.prefs.length > 0) {
          if (isEarly(cur) && !s.prefs.includes('早可')) {
            violations.push({ staffId: s.id, day: d, type: 'pref-mismatch',
              message: `⚠️ 早番不可なのに早番（${shiftSym(cur)}）`, action: '希望に合うシフトに変更してください' });
          }
          if (isLate(cur) && !s.prefs.includes('遅可')) {
            violations.push({ staffId: s.id, day: d, type: 'pref-mismatch',
              message: `⚠️ 遅番不可なのに遅番（${shiftSym(cur)}）`, action: '希望に合うシフトに変更してください' });
          }
        }

        // 単発出勤チェック（前後が両方とも非出勤）
        // 1日目は前月末の状態で判定する（前月末が休みなら1日目の孤立出勤も単発）
        if (!isCast && settings.penaltySingleOff && d < days) {
          const nx = (shifts[s.id] || {})[d + 1] || '';
          const prevIsWork = (d === 1) ? prevWorked : workedOn((shifts[s.id] || {})[d - 1] || '');
          if (!prevIsWork && !workedOn(nx)) {
            violations.push({
              staffId: s.id, day: d, type: 'single-work',
              message: `⚠️ 単発出勤（${shiftSym(cur)}）`,
              action:  '前後の休みをずらして出勤日を連続させてください',
            });
          }
        }

        prevShift = cur;
        offRun = 0;
      } else {
        if (cur === '余') surplusN++;
        if (isPublicOff(cur)) offCount++; // 公休のみカウント（有給・季節休暇は別枠）
        // 2連休以上のかたまりの数（前日が出勤で、当日と翌日が休みなら1回）
        if (cur !== '余' && !isWork((shifts[s.id] || {})[d + 1] || '') && d < days) {
          const _pv = (d > 1) ? ((shifts[s.id] || {})[d - 1] || '') : prevShift;
          const _nx = (shifts[s.id] || {})[d + 1] || '';
          if (_nx && _nx !== '余' && (d === 1 ? !prevWorked : isWork(_pv))) pairRestBlocks++;
        }
        consWork = 0;

        // 連休は設定した上限日数まで（有給も連休に数える。「余」は除外）
        if (isOff(cur) && cur !== '余') {
          offRun++;
          const restLocked =
            isOff((AppState.requests[s.id]    || {})[d]) ||
            isOff((AppState.fixedShifts[s.id] || {})[d]);
          const _maxRun = getMaxOffRunFor(s);
          if (!isCast && offRun === _maxRun + 1 && !restLocked && !reportedDays.has('rest' + d)) {
            violations.push({
              staffId: s.id, day: d, type: 'long-rest',
              message: `⚠️ ${offRun}連休以上（連休は最大${_maxRun}日まで${s.personalMaxOff > 0 ? '・個人設定' : ''}）`,
              action:  `${_maxRun + 1}日以上の連休は、必要なら希望休として手動で入れてください`,
            });
            reportedDays.add('rest' + d);
          }
        } else {
          offRun = 0;
        }

        // 個人希望: 連休派（ポツンと1日だけの休みはNG）
        if ((pairHard || pairSoft) && ruleOn('rest-style') && cur !== '余' && d > 1 && d < days) {
          const pvP = (shifts[s.id] || {})[d - 1] || '';
          const nxP = (shifts[s.id] || {})[d + 1] || '';
          if (isWork(pvP) && isWork(nxP)) {
            violations.push({
              staffId: s.id, day: d, type: 'rest-style',
              message: `${pairHard ? '🚨' : '⚠️'} 単独の1日休み（個人希望: 連休・${pairHard ? '絶対' : 'なるべく'}）`,
              action:  '前後どちらかの日も休みにして連休にしてください',
            });
          }
        }

        // 1日目は前月末シフトを「前日」として judge する（月をまたぐ孤立休みを検出するため）
        const prevOf = (dd) => (dd > 1) ? ((shifts[s.id] || {})[dd - 1] || '') : prevShift;
        // 個人ルール: 遅→早の切替時は2連休以上必須
        if (s.needPairRest && d >= 1 && d < days) {
          const pv = prevOf(d);
          const nx = (shifts[s.id] || {})[d + 1] || '';
          if (workedOn(pv) && workedOn(nx) && isLate(pv) && earlySide(nx)) {
            violations.push({
              staffId: s.id, day: d, type: 'pair-rest',
              message: `🚨 遅→休1日→早（個人ルール: 遅→早は2連休）${d === 1 ? '・前月末から継続' : ''}`,
              action:  '休みを2連休以上にするか、時間帯を揃えてください',
            });
          }
        } else if (!isCast && settings.penaltySingleOff && d >= 1 && d < days) {
          const pv = prevOf(d);
          const nx = (shifts[s.id] || {})[d + 1] || '';
          if (isLate(pv) && earlySide(nx)) {
            violations.push({
              staffId: s.id, day: d, type: 'bad-rest',
              message: `⚠️ ${isHalfWork(nx) ? '遅→休→半休' : isTraining(nx) ? '遅→休→' + _trainSym(nx) : '遅→休→早'}（リズムが悪い）${d === 1 ? '・前月末から継続' : ''}`,
              action:  '時間帯を揃えてください',
            });
          }
        }
        prevShift = cur;
      }
    }

    // 早番⇔遅番の切り替え回数（1人・月 maxBandSwitch 回まで）。生成の計算（'band-switch'）と
    // 同じ数え方にする: 休みの日は直前の時間帯を引き継ぐ、半休は早番扱い、研修もその時間帯で数える。
    // 対象も生成と同じく、早番・遅番の両方を担当でき、「早番のみ／遅番のみ」でない人だけ。
    // これまで生成の中だけで数えていて、検査・画面・4通りから選ぶ所では見ていなかった。
    if (ruleOn('band-switch')) {
      const keys = s.allowedShifts || [];
      const both = keys.some(k => isEarlyCategory(k)) && keys.some(k => isLate(k));
      const rOnly = (typeof getBalanceRatio === 'function') ? getBalanceRatio(s) : null;
      if (both && !(rOnly && rOnly.only)) {
        const cap = Math.max(0, parseInt(settings.maxBandSwitch != null ? settings.maxBandSwitch : 2, 10) || 0);
        let prevB = null, n = 0; const swDays = [];
        for (let d = 1; d <= days; d++) {
          const v = (shifts[s.id] || {})[d] || '';
          const b = isHalfWork(v) ? 'e' : (isWork(v) ? (isEarlyCategory(v) ? 'e' : (isLate(v) ? 'l' : null)) : null);
          if (!b) continue;
          if (prevB && b !== prevB) { n++; swDays.push(d); }
          prevB = b;
        }
        if (n > cap) {
          const must = getRuleLevel('band-switch') === 'must';
          violations.push({
            staffId: s.id, day: swDays[cap], to: swDays[swDays.length - 1], type: 'band-switch', over: n - cap, weight: n - cap, count: n,
            message: `${must ? '🚨' : '⚠️'} 早遅の切り替え ${n}回（月${cap}回まで・${n - cap}回超過）　切り替えた日: ${swDays.join('・')}日`,
            action: '早番・遅番の時間帯をまとめてください（切り替える日を減らす）',
          });
        }
      }
    }

    // 公休不足のみ報告（超過は余剰人員のため許容）。
    // キャストは勤務が固定契約ベースのため公休数は目安扱い（エラーにしない）。
    const diff = offCount - (s.maxOff || 0);
    if (!isCast && diff < 0) {
      violations.push({
        staffId: s.id, day: 0, type: 'off-count', short: -diff,   // 足りない日数（比べ方・⑥の帯の「不足」で使う）
        message: `🚨 公休数 ${offCount}日（目標${s.maxOff}日, 差${diff}）`,
        action:  '公休数を増やしてください',
      });
    }

    // 有給の日数。これまで検査していなかったため、手で直したり入れ替え案を
    // 使ったりして有給が別の人へ移っても、エラーにならなかった。
    // 少ないとき: 設定の日数に届いていない。
    // 多いとき:   設定の日数も、本人が希望で入れた日数も超えている
    //             （本人の希望で設定より多く取るのは正しいので数えない）。
    if (!isCast) {
      const want = parseInt(s.paidLeave) || 0;
      let got = 0, asked = 0;
      for (let d = 1; d <= days; d++) {
        if (((shifts[s.id] || {})[d]) === '有') got++;
        // B1: 🔒を先に読む（表・生成と同じ）
        const lk = (AppState.fixedShifts[s.id] || {})[d] || (AppState.requests[s.id] || {})[d] ||
                   (typeof getFixedShiftAt === 'function' ? getFixedShiftAt(s.id, d) : null);
        if (lk === '有') asked++;
      }
      if (got < want) {
        violations.push({
          staffId: s.id, day: 0, type: 'paid', short: want - got,   // 足りない日数（⑥の帯の「不足」。v263）
          message: `⚠️ 有給 ${got}日（設定${want}日, 差${got - want}）`,
          action:  '有給を設定の日数まで入れてください',
        });
      } else if (got > Math.max(want, asked)) {
        violations.push({
          staffId: s.id, day: 0, type: 'paid',
          message: `⚠️ 有給 ${got}日（設定${want}日より多い）`,
          action:  '有給を設定の日数に戻してください',
        });
      }
    }

    // 連休（2連休以上）の回数が目安に届いているか
    if (!isCast && ruleOn('pair-rest-count')) {
      const prTarget = (parseInt(s.pairRestTarget) > 0)
        ? parseInt(s.pairRestTarget)
        : (parseInt(settings.pairRestTarget) || 0);
      if (prTarget > 0 && pairRestBlocks < prTarget) {
        violations.push({
          staffId: s.id, day: 0, type: 'pair-rest-count',
          message: `⚠️ 連休（2連休以上）が ${pairRestBlocks}回（目安 ${prTarget}回）`,
          action:  '休みをまとめて2連休にすると回数が増えます',
        });
      }
    }

    // 早遅バランス（早番多め/遅番多め など）のずれ。
    // 早番帯・遅番帯の両方に入れる人だけが対象（片方しか入れない人は判定しない）。
    if (ruleOn('balance-diff')) {
      const ratio = getBalanceRatio(s);   // 「指定なし(OFF)」の人は null → 判定しない
      // 研は全員が入れるので判定から除く（担当シフトで早遅どちらも選べる人だけが対象）
      const myShifts = (s.allowedShifts || []);
      const canE  = myShifts.some(sh => isEarlyCategory(sh));
      const canL  = myShifts.some(sh => isLate(sh));
      const total = earlyBand + lateBand;
      if (ratio && canE && canL && total > 0) {
        const tol  = Math.max(0, parseInt(settings.balanceTolerance) || 0);
        const want = total * ratio.earlyRatio;
        const gap  = earlyBand - want;                 // ＋なら早番が多すぎ
        // 「早番多め／遅番多め」は“その側が多ければよい”指定なので、寄りすぎた側は数えない（生成の計算と同じ。
        // milp-core の ball_/balh_ は片側だけ）。両側で数えていたため、遅番多めの人が遅番に寄りきると、
        // 計算では0なのに画面では「早遅バランスのずれ」になっていた（v244）。「均等」だけは両側。
        const wantE = ratio.earlyRatio > ratio.lateRatio, wantL = ratio.lateRatio > ratio.earlyRatio;
        const counted = (gap > 0 && !wantE) || (gap < 0 && !wantL);
        if (counted && Math.abs(gap) > tol + 1e-9) {
          const over = gap > 0 ? '早番' : '遅番';
          // 許容幅を超えた「日数ぶん」を件数として数える。
          // 1件固定だと、2日のずれも13日のずれも同じ重さになり、
          // 複数の解を比べるときに大きく崩れた表が選ばれてしまう。
          const excess = Math.max(1, Math.round(Math.abs(gap) - tol));
          // 1人のずれは「1件」として出す。同じ文面を何度も並べると、
          // 直すところが1か所なのに大量のエラーが出たように見えてしまう。
          // ずれの大きさは weight に持たせ、複数の表を比べるときに使う。
          violations.push({
            staffId: s.id, day: 0, type: 'balance-diff', weight: excess,
            message: `⚠️ 早遅バランスのずれ（${ratio.label}: 早${earlyBand}/遅${lateBand}、目標 早${want.toFixed(1)}）`
                   + (excess > 1 ? `　※許容${tol}日を${excess}日ぶん超過` : ''),
            action:  `${over}を${Math.abs(gap).toFixed(1)}日ぶん減らすと目標比率に近づきます`,
          });
        }
      }
    }
  });

  // 特別日（入れ替え日＝副店長が遅責 / 新装日＝副店長が早責）に入っているか
  if (ruleOn('special-day')) {
    const vmsAll = staff.filter(s => s.positionType === 'viceManager');
    Object.keys(AppState.specialDays || {}).forEach(k => {
      const d = parseInt(k); if (!(d >= 1 && d <= days)) return;
      const kind = AppState.specialDays[k];
      if (kind !== 'replacement' && kind !== 'renewal') return;
      const role = (kind === 'replacement') ? '遅責' : '早責';
      // v269: 同じ時間帯の「責任者として数える」シフト（②の印。深夜など）に副店長が入っていてもよい
      const alts = respLikeKeysFor(role);
      const okKeys = [role].concat(alts);
      const ok = vmsAll.some(vm => okKeys.includes(((shifts[vm.id] || {})[d] || '')));
      if (!ok && vmsAll.length) {
        const altText = alts.length ? `（または${alts.map(k => '「' + shiftSym(k) + '」').join('・')}）` : '';
        violations.push({
          staffId: (vmsAll[0] || {}).id || '', day: d, type: 'special-day',
          message: `⚠️ ${kind === 'replacement' ? '入れ替え日' : '新装日'}に副店長が「${shiftSym(role)}」${altText}に入っていません`,
          action:  `副店長のいずれかをこの日の${shiftSym(role)}${altText}にしてください`,
        });
      }
    });
  }

  // 毎日、次の①②のどちらかを満たすこと（副店長2人以上のときのみ有効）
  //  ① 副店長が早番か遅番に出勤している
  //  ② 早責と遅責の両方が「チーフ以上（チーフ or 副店長）」で埋まっている
  // 1人の場合は公休目標と数学的に矛盾するためチェックしない
  const viceManagers = staff.filter(s => s.positionType === 'viceManager');
  if (viceManagers.length >= 2) {
    for (let d = 1; d <= days; d++) {
      const working = viceManagers.some(vm => isWork((shifts[vm.id] || {})[d] || ''));
      const respEarly = staff.find(s => (shifts[s.id] || {})[d] === '早責');
      const respLate  = staff.find(s => (shifts[s.id] || {})[d] === '遅責');
      const chiefCovered = respEarly && respLate &&
        getStaffPriority(respEarly) <= 2 && getStaffPriority(respLate) <= 2;
      if (!working && !chiefCovered) {
        violations.push({
          staffId: null, day: d, type: 'vicemanager-absent',
          message: `🚨 ${d}日 副店長が不在で、${shiftSym('早責')}・${shiftSym('遅責')}もチーフ以上で揃っていない`,
          action:  `副店長を出勤させるか、${shiftSym('早責')}・${shiftSym('遅責')}の両方をチーフ以上にしてください`,
        });
      }
    }
  }

  // スキル別: 指定の時間帯（早番/遅番）に必要なスキル保有者が足りているか。
  // 最低ライン min を下回る＝🔴(skill-late)、min〜目標未満＝🟡(skill-short)。
  // 数えるのは、その時間帯の人数に数える・研修でないシフトに入っている保有者だけ（v271。生成の計算と同じ。isSkillCountShift）。
  // 研修・人数に数えないシフトに入っている保有者は数えず、文に「…に入っている◯人は数えていません」と添える
  (AppState.skills || []).forEach(sk => {
    const baseNeed = (sk.req != null ? sk.req : (sk.lateReq || 0));
    // 既定が0でも日別上書きがあれば判定する
    if (!baseNeed && !hasDailySkillOverride(sk.name)) return;
    const target = sk.target || 'late';
    const label  = target === 'early' ? '早番' : '遅番';
    const inTarget = (sh) => target === 'early' ? isEarlyCategory(sh) : isLate(sh);
    for (let d = 1; d <= days; d++) {
      // 目標人数・最低ラインは日別上書きを反映
      const { need, min } = getDaySkillReq(sk, d);
      if (!need && !min) continue;
      let have = 0;
      const notCounted = {};   // その時間帯の研修・人数に数えないシフト → 入っている保有者の数
      staff.forEach(s => {
        const sh = (shifts[s.id] || {})[d] || '';
        if (!isWork(sh) || !inTarget(sh) || !(s.skills || []).includes(sk.name)) return;
        if (isSkillCountShift(sh)) have++; else notCounted[sh] = (notCounted[sh] || 0) + 1;
      });
      const ncText = Object.keys(notCounted).length ? '。' + skillNotCountedText(notCounted, '入っている') : '';
      if (have < min) {
        violations.push({
          staffId: null, day: d, type: 'skill-late', skill: sk.name, band: target, have, min, need,   // どのスキル・時間帯か（理由の枠の文。v266）
          message: `🚨 ${d}日 ${label}に「${sk.name}」できる人が${have}人（最低${min}人必要）${ncText}`,
          action:  `「${sk.name}」スキルのある人を${label}に配置してください`,
        });
      } else if (have < need) {
        violations.push({
          staffId: null, day: d, type: 'skill-short', skill: sk.name, band: target, have, min, need,   // 同上（v266）
          message: `⚠️ ${d}日 ${label}に「${sk.name}」できる人が${have}人（目標${need}人・最低${min}人はOK）${ncText}`,
          action:  `可能なら「${sk.name}」スキルのある人をもう1人${label}に配置してください`,
        });
      }
    }
  });

  // イベント日: 対象スタッフが休んでいないか
  (AppState.events || []).forEach(ev => {
    if (!ev || !ev.day || ev.day < 1 || ev.day > days) return;
    (ev.staffIds || []).forEach(sid => {
      const s = staff.find(m => m.id === sid);
      if (!s) return;
      const sh = (shifts[sid] || {})[ev.day] || '';
      if (!isWork(sh)) {
        violations.push({
          staffId: sid, day: ev.day, type: 'event-absent',
          message: `🚨 行事「${ev.name || '行事'}」の日に休み`,
          action:  'この日は出勤に変更してください',
        });
      }
    });
  });

  // 各日の人員不足・重複・ヒエラルキー（部門ごとに判定）
  getDepartmentGroups(staff).forEach(g => {
    const gLabel = g.key === 'cast' ? 'キャスト ' : '';
    for (let d = 1; d <= days; d++) {
      const counts = {};
      shiftKeys.forEach(k => counts[k] = 0);
      g.staff.forEach(s => {
        const sh = (shifts[s.id] || {})[d] || '';
        if (counts[sh] !== undefined) counts[sh]++;
      });
      shiftKeys.forEach(k => {
        const req = getDayReq(g.reqs, g.dailyReqs || {}, k, d);
        if (req && counts[k] < req) {
          violations.push({
            staffId: null, day: d, type: 'understaff', short: req - counts[k],   // 足りない人数（⑥の帯の「不足」。v263）
            message: `🚨 ${d}日 ${gLabel}${shiftSym(k)} が${counts[k]}人（必要${req}人）`, role: k,
            action:  '他の日のシフトを移動してください',
          });
        }
        // 責任者・総務は同じ時間帯に必要人数を超えて配置してはいけない
        if (SOLO_SHIFT_KEYS.includes(k) && req && counts[k] > req) {
          violations.push({
            staffId: null, day: d, type: 'resp-duplicate',
            message: `🚨 ${d}日 ${gLabel}${shiftSym(k)} が${counts[k]}人（同じ時間帯に${shiftSym(k)}は${req}人まで）`, role: k,
            action:  `どちらかを通常シフト（${shiftSym('早')}/${shiftSym('遅')}など）に変更してください`,
          });
        }
        // 必要人数より多く配置されている（定数オーバー）。
        // 責任者・総務は上の resp-duplicate で扱うので、ここでは通常シフトのみ。
        // ※ 必要人数を0にした日も対象（req が 0 でも超過は超過）
        if (!SOLO_SHIFT_KEYS.includes(k) && counts[k] > req && ruleOn('overstaff')) {
          violations.push({
            staffId: null, day: d, type: 'overstaff',
            message: `⚠️ ${d}日 ${gLabel}${shiftSym(k)} が${counts[k]}人（必要${req}人・${counts[k] - req}人多い）`, role: k,
            action:  req === 0
              ? 'この日は0人の設定です。余った人は休み・有給に回すか、必要人数を見直してください'
              : '余った人は他の日へ移すか、この日の必要人数を見直してください',
          });
        }
      });

      // 責任者ヒエラルキー違反
      const respEarlyPerson = g.staff.find(s => (shifts[s.id] || {})[d] === '早責');
      if (respEarlyPerson) {
        const moreCapable = g.staff.filter(s => {
          const sh = (shifts[s.id] || {})[d] || '';
          return s.id !== respEarlyPerson.id &&
            isWork(sh) && isEarlyCategory(sh) && !isTraining(sh) &&
            !isRespLikeShift(sh) &&   // v269: 「責任者として数える」シフトの人は、責任者に入るべき上の人に数えない
            (s.allowedShifts || []).includes('早責') &&
            getStaffPriority(s) < getStaffPriority(respEarlyPerson);
        });
        if (moreCapable.length > 0) {
          moreCapable.sort((a, b) => getStaffPriority(a) - getStaffPriority(b));
          const shouldBe = moreCapable[0];
          violations.push({
            staffId: respEarlyPerson.id, day: d, type: 'hierarchy',
            message: `👑 ${d}日 責任者の順位（${shiftSym('早責')}）: ${shouldBe.name}が${shiftSym('早責')}であるべき`,
            action:  `${shouldBe.name}（${POSITION_TYPES[shouldBe.positionType]?.label || shouldBe.positionType}）と${respEarlyPerson.name}のシフトを入れ替えてください`,
          });
        }
      }
      const respLatePerson = g.staff.find(s => (shifts[s.id] || {})[d] === '遅責');
      if (respLatePerson) {
        const moreCapable = g.staff.filter(s => {
          const sh = (shifts[s.id] || {})[d] || '';
          return s.id !== respLatePerson.id &&
            isWork(sh) && isLate(sh) &&
            !isRespLikeShift(sh) &&   // v269: 同上（深夜の副店長など）
            (s.allowedShifts || []).includes('遅責') &&
            getStaffPriority(s) < getStaffPriority(respLatePerson);
        });
        if (moreCapable.length > 0) {
          moreCapable.sort((a, b) => getStaffPriority(a) - getStaffPriority(b));
          const shouldBe = moreCapable[0];
          violations.push({
            staffId: respLatePerson.id, day: d, type: 'hierarchy',
            message: `👑 ${d}日 責任者の順位（${shiftSym('遅責')}）: ${shouldBe.name}が${shiftSym('遅責')}であるべき`,
            action:  `${shouldBe.name}（${POSITION_TYPES[shouldBe.positionType]?.label || shouldBe.positionType}）と${respLatePerson.name}のシフトを入れ替えてください`,
          });
        }
      }
    }
  });

  // ルール設定が off の違反タイプは報告しない（既定では off は無いので従来どおり）
  // 「途中から作り直す」で確定済みにした前半は、もう直せないのでエラーに数えない。
  // ただし月単位の違反（公休数・早遅バランスなど・day=0）は後半で調整できるため残す。
  // 連勤は、終わった日（to）で前半か後半かを決める。上限を超えた日（day）で決めると、
  // 確定した前半から後半へ続いて6連勤以上になった連勤が数えられなかった。
  // 早遅の切り替えも同じく、最後に切り替えた日（to）で決める。上限を超えた日で決めると、
  // 前半だけで上限を超えた人は、後半の切り替えも検査から消えていた。
  const cut = parseInt(AppState.settings.ignoreVioBeforeDay) || 0;
  const dayOf = (v) => ((v.type === 'consecutive' || v.type === 'band-switch') && v.to) ? v.to : v.day;
  return violations.filter(v => getRuleLevel(v.type) !== 'off')
                   .filter(v => !(cut > 1 && dayOf(v) > 0 && dayOf(v) < cut));
}

// ===== 特別日ロジック =====

function applySpecialDaysLogic(shifts, locked, staff, days) {
  const viceManagers = staff.filter(s => s.positionType === 'viceManager');
  for (let d = 1; d <= days; d++) {
    const specialType = AppState.specialDays[d];
    if (!specialType) continue;
    viceManagers.forEach(vm => {
      if (locked[vm.id][d]) return;
      shifts[vm.id][d] = specialType === 'replacement' ? '遅責' : '早責';
      locked[vm.id][d] = true;
    });
  }
}

// ===== AI 診断エンジン =====

/**
 * スタッフ構成・制約・違反を分析して診断レポートを返す
 * @returns {Array<{level:'error'|'warning'|'info'|'ok', title:string, detail:string, suggestion:string|null}>}
 */
/**
 * 「その担当ができる人が少なく、負担が偏っている」ボトルネックを検出する。
 * 例: 早責・遅責をできる人が2人しかいない → その人が休めず公休不足、他の人が余になる。
 * @returns {Array<{dept,key,capable:string[],needPerDay,surplusCandidates:string[]}>}
 */
function findCapabilityBottlenecks() {
  const staff  = AppState.staff || [];
  const days   = getDaysInMonth(AppState.settings.targetMonth);
  const groups = getDepartmentGroups(staff);
  const workKeys = AppState.shiftTypes.filter(t => t.countForStaff && !t.isTraining).map(t => t.key);

  // 現在「余」がついている人（＝担当を広げれば戦力になる候補）
  const surplusNames = [];
  staff.forEach(s => {
    let yo = 0;
    for (let d = 1; d <= days; d++) if ((AppState.shifts[s.id] || {})[d] === '余') yo++;
    if (yo > 0) surplusNames.push({ name: s.name, id: s.id, yo });
  });

  const out = [];
  groups.forEach(g => {
    workKeys.forEach(key => {
      const baseReq = g.reqs[key] || 0;
      if (!baseReq) return;
      const capable = g.staff.filter(s => (s.allowedShifts || []).includes(key));
      // できる人が「必要人数+1」以下しかいない → 休みを回しにくいボトルネック
      if (capable.length > 0 && capable.length <= baseReq + 1) {
        // その担当を今できない余剰スタッフ＝広げる候補
        const cands = surplusNames
          .filter(sn => {
            const s = g.staff.find(m => m.id === sn.id);
            return s && !(s.allowedShifts || []).includes(key);
          })
          .map(sn => sn.name);
        out.push({
          dept: g.label, key, needPerDay: baseReq,
          capable: capable.map(s => s.name),
          surplusCandidates: cands,
        });
      }
    });
  });
  return out;
}

/**
 * 症状（個々の違反）の裏にある「根本原因」を推定してランキングで返す。
 * @returns {Array<{title,detail,fix}>}
 */
/**
 * いまの表を「定数を崩さずに」直す具体案を探す。
 *
 * 使う操作は「同じ日の2人のシフトを入れ替える」だけ。この操作なら、その日に
 * 何人が何の役割に入っているかが変わらないので、必要人数は絶対に崩れない。
 * 希望・固定で決まっているマスは動かさない。担当できないシフトにも入れない。
 *
 * 「再実行するか手動で直してください」では誰の何日を直すのか分からない、
 * という声への対応。1手で減る案を全部出し、足りなければ2手の組合せも探す。
 *
 * @param {Object} [opt] {maxResults:件数, deep:2手も探すか, onProgress:fn}
 * @returns {Array<{steps:Array, before:number, after:number, gain:number}>}
 */
/**
 * 答えの良し悪しを比べる共通の物差し。どこで比べるときも必ずこれを使う
 * （4通りから選ぶ所・仕上げ・入れ替え案・エラー自動修正・余の解消・手で直したときの警告）。
 *
 * 考え方（利用者と決めたこと）:
 *  ・🚨は種類をまたいで交換しない。どの種類の🚨も増やさない。
 *  ・連勤は「回数」と「上限を超えた日数」の両方で見る。10連勤1回と5連勤2回は
 *    同じくらい悪いので、どちらかへ組み替えることを改善とみなさない。
 *  ・6連勤以上はコンプライアンス違反（上限の設定に関係なく）。
 *
 * 返す値:
 *   comp  … 6連勤以上の回数（コンプラ違反）
 *   under … 人員不足の件数
 *   must  … 🚨の件数（連勤は回数で数える。6連勤以上も含む）
 *   over  … 連勤の、上限を超えた日数の合計
 *   offShort … 公休の足りない日数の合計（件数 byMust['off-count'] は足りない人数。連勤の回数と超過日数と同じく、
 *              人数と日数の両方を見る）
 *   bsOver … 早遅の切り替えの超過回数（「絶対」のときだけ数える）
 *   soft  … 🟡の件数
 *   byMust… 🚨の種類ごとの件数
 *   count / total … 全部の件数（表示用） / mustCount … must と同じ（表示用）
 */
function scoreViolations(vs) {
  const r = { comp: 0, under: 0, must: 0, over: 0, bsOver: 0, offShort: 0, soft: 0, count: 0, byMust: {} };
  (vs || []).forEach(v => {
    if (!v) return;
    r.count++;
    if (getRuleLevel(v.type) === 'must' || MUST_TYPES_OPT.has(v.type)) {
      r.must++;
      r.byMust[v.type] = (r.byMust[v.type] || 0) + 1;
    } else {
      r.soft++;
    }
    if (v.type === 'consecutive') { r.over += (v.over || 0); if (v.compliance) r.comp++; }
    if (v.type === 'understaff') r.under++;
    // 公休の足りない日数の合計（offShort）。件数は「足りない人数」なので、連勤（回数と超過日数）と同じく日数も見る
    if (v.type === 'off-count' && (getRuleLevel(v.type) === 'must' || MUST_TYPES_OPT.has(v.type))) r.offShort += (v.short || 0);
    // 早遅の切り替えを「絶対」にしているときは、超えた回数も連勤の超過日数と同じように見る
    if (v.type === 'band-switch' && getRuleLevel('band-switch') === 'must') r.bsOver += (v.over || 0);
  });
  r.total = r.count;
  r.mustCount = r.must;
  return r;
}
// a は b より「改善」か（基本の判定）。
//   どの🚨の種類の件数も、連勤の超過日数も、6連勤以上の回数も増えず、
//   そのどれかが減ること。🚨がすべて同じときだけ、🟡の件数が減れば改善。
//   どこかが減ってどこかが増えた（交換した）ものは改善ではない。
function scoreBetter(a, b) {
  let less = false;
  const keys = new Set(Object.keys(a.byMust).concat(Object.keys(b.byMust)));
  for (const k of keys) {
    const x = a.byMust[k] || 0, y = b.byMust[k] || 0;
    if (x > y) return false;
    if (x < y) less = true;
  }
  // 公休の足りない日数の合計も、連勤の超過日数と同じく増やさない（利用者の判断 2026年9月26日）。
  // はじくのは「足りない日数の合計が増える案」。合計が同じまま足りない人数が減る案（1人に寄せる案を含む）は、
  // 連勤（回数が減り超過日数が同じ）と同じく改善のまま。
  if (a.over > b.over || a.comp > b.comp || (a.bsOver || 0) > (b.bsOver || 0) || (a.offShort || 0) > (b.offShort || 0)) return false;
  if (a.over < b.over || a.comp < b.comp || (a.bsOver || 0) < (b.bsOver || 0) || (a.offShort || 0) < (b.offShort || 0)) less = true;
  if (less) return true;
  return a.soft < b.soft;
}
// b から a への変化で、増えたもの（悪くなったもの）の一覧。表示と警告に使う。
function scoreWorsened(a, b) {
  const out = [];
  if (a.comp > b.comp) out.push({ key: 'comp', from: b.comp, to: a.comp });
  const keys = new Set(Object.keys(a.byMust).concat(Object.keys(b.byMust)));
  keys.forEach(k => { const x = a.byMust[k] || 0, y = b.byMust[k] || 0; if (x > y) out.push({ key: k, from: y, to: x }); });
  if (a.over > b.over) out.push({ key: 'over', from: b.over, to: a.over });
  if ((a.bsOver || 0) > (b.bsOver || 0)) out.push({ key: 'bsOver', from: b.bsOver || 0, to: a.bsOver });
  if ((a.offShort || 0) > (b.offShort || 0)) out.push({ key: 'offShort', from: b.offShort || 0, to: a.offShort });
  if (a.soft > b.soft) out.push({ key: 'soft', from: b.soft, to: a.soft });
  return out;
}
// 6連勤以上（コンプラ違反）が「新しくできた・伸びた・つながった」連勤の一覧。
// 回数だけ見ると、6連勤を7連勤に伸ばす変更や、2本をつなぐ変更（回数は減る）を
// 見逃すので、連勤ごとに比べる。手直し前の同じ人の6連勤以上と日が重なり、
// その長さ以下なら（縮めた・変わらない）悪化とはしない。
function compWorsened(beforeVs, afterVs) {
  const isC = v => v && v.type === 'consecutive' && v.compliance;
  const prev = (beforeVs || []).filter(isC);
  return (afterVs || []).filter(isC).filter(v => !prev.some(p => p.staffId === v.staffId
    && p.from <= v.to && v.from <= p.to && v.len <= p.len));
}

// 順番を付ける必要がある所（4通りから選ぶ、候補を並べる）の並べ方。小さいほど良い。
//   ① 6連勤以上の回数 ② 人員不足 ③ 🚨の件数（連勤は回数） ④ 連勤の超過日数
//   ⑤ 公休の足りない日数の合計（利用者の判断 2026年9月26日。連勤の超過日数のすぐあと）
//   ⑥ 早遅の切り替えの超過回数（「絶対」のときだけ。「なるべく」なら⑦の🟡に1人1件で入る） ⑦ 🟡の件数
function scoreCompare(a, b) {
  return (a.comp - b.comp) || (a.under - b.under) || (a.must - b.must) || (a.over - b.over)
      || ((a.offShort || 0) - (b.offShort || 0))
      || ((a.bsOver || 0) - (b.bsOver || 0)) || (a.soft - b.soft);
}
// 画面に出す要約（件数と超過日数を分けて出す）
// ⛔（6連勤以上）は🚨と別に数えて出す（結果の一覧と同じ数え方）。
function scoreSummary(r) {
  const parts = [];
  if (r.comp) parts.push(`⛔コンプラ違反 ${r.comp}件`);
  parts.push(`🚨${r.must - r.comp}件`);
  if (r.over) parts.push(`連勤の超過 ${r.over}日`);
  if (r.offShort) parts.push(`公休の不足 ${r.offShort}日`);
  if (r.bsOver) parts.push(`切り替えの超過 ${r.bsOver}回`);
  parts.push(`🟡${r.soft}件`);
  return parts.join('・');
}

// ── 総務の順番（v269）──
// 表を作ったあとに、総務のシフト（②の「詳細」の印）に入る人を、総務の順番に入れ替える。ルール（エラー）にはしない。
// 先に総務に入れる順（小さいほう）: ① ③の「総務の順番」（先に入れる→ふつう→なるべく入れない）② その時間帯の、スキル設定で
// 「なるべく総務に入れない」にしたスキル（isNoSomuSkill。前の版のデータは名前に「営業」を含むスキル）を1つも持たない人
// ③ 職位が下の人（getStaffPriority が大きいほう）④ その月の総務の日が少ない人（2日以上少ないときだけ入れ替える。1日の差で
// 行ったり来たりしないように）。①〜④が同じなら入れ替えない（候補を試す順だけ、番号の順）。
// 入れ替えは、同じ日・同じ時間帯の、総務のシフトの人と、ふつうの出勤（人数に数えるシフトで、総務・1日1人の役（責任者を含む）・
// 「責任者として数える」シフトでないもの）の人だけ。2人ともその日のマスが希望・🔒で決まっておらず、相手のシフトを担当できること。
// 総務に入るべき人がふつうの出勤にいるときだけ入れ替える。入れ替えるたびに画面と同じ検査で比べ、エラーの種類ごとの件数・
// 「絶対」の種類（scoreWorsened）・6連勤以上（compWorsened）のどれも悪くならず、並べ方（scoreCompare）で同じか良いときだけ残す。
// 止まること: ①〜③で入れ替えるたびに、総務の人の順位の合計が下がり、④で入れ替えるたびに、総務の日数の2乗の合計が下がる
// （a 日の人から b 日の人へ1日移すと a−b≥2 なので 2(b−a)+2 ≤ −2）。念のため回す回数にも上限を付ける。
function somuRankOf(s, band) {
  const pref = s.somuPref === 'first' ? 0 : s.somuPref === 'avoid' ? 2 : 1;
  const marked = (AppState.skills || []).filter(k => k && (k.target || 'late') === band && isNoSomuSkill(k)).map(k => k.name);
  const has = (s.skills || []).some(n => marked.includes(n)) ? 1 : 0;
  return [pref, has, -getStaffPriority(s)];
}
/** ①〜③の比べ（同じなら0。番号では比べない） */
function somuRankCompare(a, b, band) {
  const x = somuRankOf(a, band), y = somuRankOf(b, band);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}
function somuReorder(shiftsIn) {
  const days = getDaysInMonth(AppState.settings.targetMonth);
  const sh = JSON.parse(JSON.stringify(shiftsIn || {}));
  const staff = AppState.staff || [];
  const keys = (AppState.shiftTypes || []).map(t => t.key);
  const somuKeys = keys.filter(k => isSomuShift(k) && isWork(k) && !isTraining(k));
  const swaps = [];
  if (!somuKeys.length) return { shifts: sh, swaps, violations: checkViolations(sh) };
  const SOLO = new Set(typeof SOLO_SHIFT_KEYS !== 'undefined' ? SOLO_SHIFT_KEYS : []);
  const bandOf = k => isLate(k) ? 'late' : 'early';
  const sameBand = (k, band) => band === 'late' ? isLate(k) : (isEarlyCategory(k) && !isTraining(k));
  const isPlain = k => { const t = getShiftType(k); return !!(t && t.countForStaff && !t.isTraining && !isSomuShift(k) && !SOLO.has(k)
    && !isRespLikeShift(k)); };
  const locked = (s, d) => !!(((AppState.requests || {})[s.id] || {})[d] || ((AppState.fixedShifts || {})[s.id] || {})[d]);
  const can = (s, k, d) => (s.allowedShifts || []).includes(k) && (typeof hasDaySkill !== 'function' || hasDaySkill(s, k, d));
  const cnt = vs => { const o = {}; vs.forEach(v => { o[v.type] = (o[v.type] || 0) + 1; }); return o; };
  // その月の総務の日数（どの総務のシフトでも1日）。入れ替えるたびに数え直す
  const somuSet = new Set(somuKeys), somuDays = {};
  staff.forEach(s => { let n = 0; for (let d = 1; d <= days; d++) if (somuSet.has((sh[s.id] || {})[d] || '')) n++; somuDays[s.id] = n; });
  const byId = (a, b) => String(a.id).localeCompare(String(b.id), 'ja', { numeric: true });
  // Q（ふつうの出勤）を P（総務）の代わりに総務へ入れるべきか: ①〜③で先、または同じで総務の日が2日以上少ない
  const shouldTake = (Q, P, band) => { const r = somuRankCompare(Q, P, band); return r < 0 || (r === 0 && somuDays[P.id] - somuDays[Q.id] >= 2); };
  let base = checkViolations(sh), baseSc = scoreViolations(base), baseCnt = cnt(base);
  const notWorse = (v) => {
    const sc = scoreViolations(v), c = cnt(v);
    if (Object.keys(c).some(t => c[t] > (baseCnt[t] || 0))) return null;
    if (scoreWorsened(sc, baseSc).length || compWorsened(base, v).length || scoreCompare(sc, baseSc) > 0) return null;
    return { sc, c };
  };
  for (let pass = 0; pass < 10; pass++) {
    let changed = false;
    for (let d = 1; d <= days; d++) {
      somuKeys.forEach(S => {
        const band = bandOf(S);
        staff.forEach(P => {
          if (((sh[P.id] || {})[d] || '') !== S || locked(P, d)) return;
          const cands = staff.filter(Q => {
            if (Q.id === P.id || locked(Q, d)) return false;
            const K = (sh[Q.id] || {})[d] || '';
            return K && isPlain(K) && sameBand(K, band) && can(Q, S, d) && can(P, K, d) && shouldTake(Q, P, band);
          }).sort((a, b) => somuRankCompare(a, b, band) || somuDays[a.id] - somuDays[b.id] || byId(a, b));
          for (const Q of cands) {
            const K = sh[Q.id][d];
            sh[P.id][d] = K; sh[Q.id][d] = S;
            const v = checkViolations(sh);
            const ok = notWorse(v);
            if (ok) {
              base = v; baseSc = ok.sc; baseCnt = ok.c; somuDays[P.id]--; somuDays[Q.id]++;
              swaps.push({ day: d, somu: S, toSomu: Q.id, fromSomu: P.id, plain: K }); changed = true; return;
            }
            sh[P.id][d] = S; sh[Q.id][d] = K;
          }
        });
      });
    }
    if (!changed) break;
  }
  return { shifts: sh, swaps, violations: base };
}

function findConcreteFixes(opt) {
  const o = opt || {};
  const maxResults = o.maxResults || 12;
  const days = getDaysInMonth(AppState.settings.targetMonth);
  // C2: 表に1マスも入っていない人（行が無い・中身が無い）は相手にしない（行が無いと入れ替えで例外になり、
  // 案が1つも出なかった）。あとから足した人の、まだ入れていない日（空のマス）は相手にしてよい
  const staff = (AppState.staff || []).filter(s => {
    const row = (AppState.shifts || {})[s.id];
    return row && Object.keys(row).some(d => row[d]);
  });
  if (!days || !staff.length || !AppState.shifts) return [];

  // 件数だけで比べると、🟡が2件減って🚨が1件増えても「1件減った」になってしまう。
  // 実際にそれで連勤超過を出してしまったため、🚨と🟡を分けて数える。
  const isMust = (t) => (typeof getRuleLevel === 'function')
    ? (getRuleLevel(t) === 'must' || MUST_TYPES_OPT.has(t))
    : MUST_TYPES_OPT.has(t);
  // 改善かどうかは scoreBetter（どの🚨も増えず、どれかが減る）、並べ方は scoreCompare。
  const score = (vs) => scoreViolations(vs);
  const baseVs = checkViolations(AppState.shifts);
  const baseScore = score(baseVs);
  const base = baseScore.count;
  if (!base) return [];
  // 採用してよいか: scoreBetter（どの🚨の種類・連勤の超過日数・6連勤以上も増えず、どれかが減る）。
  // C2: ⛔（6連勤以上）を新しく作る・伸ばす・別の人へ移す案も出さない（件数が同じでも。押すと断っていた）
  const ok = (vs, n) => scoreBetter(n, baseScore) && !compWorsened(baseVs, vs).length;

  const locked = (id, d) =>
    !!((AppState.requests[id] || {})[d] ||
       (typeof getFixedShiftAt === 'function' ? getFixedShiftAt(id, d) : null));
  const canDo = (s, v) => !v || !isWork(v) || isTraining(v) || (s.allowedShifts || []).includes(v);
  // 空のマス（undefined）は、入れ替えたあとも undefined のまま（マスを消す）。'' などはそのまま入れ替える
  const swap = (aId, bId, d) => {
    const ra = AppState.shifts[aId], rb = AppState.shifts[bId];
    const t = ra[d], u = rb[d];
    if (u === undefined) delete ra[d]; else ra[d] = u;
    if (t === undefined) delete rb[d]; else rb[d] = t;
  };
  // 入れ替えてよい組み合わせを列挙する
  const movesOn = (d) => {
    const out = [];
    for (let i = 0; i < staff.length; i++) {
      for (let j = i + 1; j < staff.length; j++) {
        const A = staff[i], B = staff[j];
        if (getStaffDepartment(A) !== getStaffDepartment(B)) continue;  // 部門をまたがない
        if (locked(A.id, d) || locked(B.id, d)) continue;
        const va = (AppState.shifts[A.id] || {})[d] || '';
        const vb = (AppState.shifts[B.id] || {})[d] || '';
        if (va === vb) continue;
        if (!canDo(A, vb) || !canDo(B, va)) continue;
        out.push({ day: d, aId: A.id, aName: A.name, aVal: va, bId: B.id, bName: B.name, bVal: vb });
      }
    }
    return out;
  };

  // エラーの近くの日を優先して調べる（全部調べると時間がかかるため）
  const vios = checkViolations(AppState.shifts);
  const hot = new Set();
  vios.forEach(v => { for (let k = (v.day || 1) - 2; k <= (v.day || 1) + 2; k++) if (k >= 1 && k <= days) hot.add(k); });
  const hotDays = Array.from(hot).sort((a, b) => a - b);

  const found = [];
  // ① 1手で減る案
  const first = [];
  hotDays.forEach(d => movesOn(d).forEach(m => first.push(m)));
  first.forEach(m => {
    swap(m.aId, m.bId, m.day);
    const vs = checkViolations(AppState.shifts), n = score(vs);
    swap(m.aId, m.bId, m.day);
    if (ok(vs, n)) {
      found.push({ steps: [m], before: base, after: n.count, gain: baseScore.total - n.total,
                   mustBefore: baseScore.mustCount, mustAfter: n.mustCount, _sc: n, _base: baseScore });
    } else {
      // 悪くならない手だけを2手目の土台に使う（🚨を増やす手は土台にもしない）
      m._same = (n.must === baseScore.must && n.total === baseScore.total);
    }
  });
  // 並べ方は scoreCompare（① 6連勤以上 ② 人員不足 ③ 🚨 ④ 連勤の超過日数 ⑤ 公休の足りない日数
  // ⑥ 切り替えの超過回数（絶対のとき）⑦ 🟡）
  found.sort((a, b) => scoreCompare(a._sc, b._sc));
  if (found.length >= maxResults || !o.deep) return _dedupeFixes(found, maxResults);

  // ② 2手の組合せ（1手目は「悪くならない手」だけを土台にする）
  const bases = first.filter(m => m._same);
  let seen = 0;
  for (const m1 of bases) {
    if (found.length >= maxResults) break;
    swap(m1.aId, m1.bId, m1.day);
    const near = new Set(hotDays);
    for (let k = m1.day - 2; k <= m1.day + 2; k++) if (k >= 1 && k <= days) near.add(k);
    for (const d of near) {
      for (const m2 of movesOn(d)) {
        if (m2.day === m1.day && m2.aId === m1.aId && m2.bId === m1.bId) continue;
        swap(m2.aId, m2.bId, m2.day);
        const vs = checkViolations(AppState.shifts), n = score(vs);
        swap(m2.aId, m2.bId, m2.day);
        seen++;
        if (ok(vs, n)) {
          found.push({ steps: [m1, JSON.parse(JSON.stringify(m2))], before: base, after: n.count,
                       gain: baseScore.total - n.total, mustBefore: baseScore.mustCount, mustAfter: n.mustCount,
                       _sc: n, _base: baseScore });
          if (found.length >= maxResults) break;
        }
      }
      if (found.length >= maxResults) break;
    }
    swap(m1.aId, m1.bId, m1.day);
    if (o.onProgress && seen % 2000 === 0) o.onProgress(seen);
  }
  found.sort((a, b) => scoreCompare(a._sc, b._sc) || a.steps.length - b.steps.length);
  return _dedupeFixes(found, maxResults);
}

/**
 * 生成した表を、実際の検査（checkViolations）で確かめながら磨く。
 *
 * ソルバーは段ごとに予算を固定しながら解くので、「あと1マス入れ替えれば
 * 減る」ところを取りこぼすことがある。ここでは次の2つの操作だけを使う。
 * どちらも、その日の人数・役割と、各人の出勤日数・公休・有給の数を変えない。
 *
 *  ・同日入れ替え: 同じ日の2人の「出勤シフトどうし」を入れ替える
 *                  （出勤と休みは入れ替えない。入れ替えると各人の日数が変わる）
 *  ・たすき掛け:   Aが d1=X・d2=Y、Bが d1=Y・d2=X のとき、両方を入れ替える
 *                  （連勤・単発出勤・遅→休→早など、並びのエラーに効く）
 *
 * 採用するのは scoreBetter で「改善」になる手だけ（どの🚨の種類も、連勤の超過日数も、
 * 6連勤以上の回数も増えず、どれかが減る。🚨が同じなら🟡が減る）。改善になる手のうち、
 * scoreCompare でいちばん良い手を選ぶ。6連勤以上を新しく作る手は使わない。
 * 希望・固定のマスは動かさない。
 *
 * @param {Object} shifts  直接書き換える
 * @param {Object} [opt]   {timeMs: 持ち時間(既定8000)}
 * @returns {{before:{must,total}, after:{must,total}, moves:number}}
 */
function polishShifts(shifts, opt) {
  const o = opt || {};
  const limit = Date.now() + (o.timeMs || 8000);
  const days = getDaysInMonth(AppState.settings.targetMonth);
  const staff = AppState.staff || [];
  // 改善かどうかは scoreBetter で決める。件数だけで比べると、5連勤2回を10連勤1回に
  // まとめる手を「🚨が1件減った」と選んでしまっていた（連勤は回数と超過日数の両方で見る）。
  const evalS = () => {
    const vs = checkViolations(shifts);
    return Object.assign(scoreViolations(vs), { vs });
  };
  const better = (n, b) => scoreBetter(n, b);
  const locked = (id, d) =>
    !!((AppState.requests[id] || {})[d] || (typeof getFixedShiftAt === 'function' ? getFixedShiftAt(id, d) : null));
  const canDo = (s, v) => !v || !isWork(v) || isTraining(v) || (s.allowedShifts || []).includes(v);
  const cell = (id, d) => (shifts[id] || {})[d] || '';
  const put = (id, d, v) => { (shifts[id] || (shifts[id] = {}))[d] = v; };
  const dept = {}; staff.forEach(s => dept[s.id] = getStaffDepartment(s));

  let cur = evalS();
  const start = { must: cur.must, total: cur.total };
  let moves = 0;
  // 1手ずつ、いちばん良くなる手を探して採用し、良くならなくなるまで繰り返す
  while (cur.total > 0 && Date.now() < limit) {
    // エラーに関わる人と、その前後2日を調べる（全部調べると時間がかかる）
    // 人のつかないエラー（スキル不足など）の日は、誰と誰の入れ替えでも調べる
    const hotDays = new Set(), hotStaff = new Set(), openDays = new Set();
    cur.vs.forEach(v => {
      for (let k = (v.day || 1) - 2; k <= (v.day || 1) + 2; k++) if (k >= 1 && k <= days) hotDays.add(k);
      if (v.staffId) hotStaff.add(v.staffId); else if (v.day) openDays.add(v.day);
    });
    let best = null;
    // いまの答えより「改善」になる手（どの🚨も増えない・6連勤以上を作らない）の
    // うち、並べ方（scoreCompare）でいちばん良い手を選ぶ
    const tryMove = (apply, undo, desc) => {
      apply();
      const n = evalS();
      undo();
      if (better(n, cur) && (!best || scoreCompare(n, best.n) < 0)) best = { n, apply, desc };
    };
    // ① 同日入れ替え
    for (const d of hotDays) {
      if (Date.now() >= limit) break;
      for (let i = 0; i < staff.length; i++) {
        for (let j = i + 1; j < staff.length; j++) {
          const A = staff[i], B = staff[j];
          if (dept[A.id] !== dept[B.id]) continue;
          if (!openDays.has(d) && !hotStaff.has(A.id) && !hotStaff.has(B.id)) continue;
          if (locked(A.id, d) || locked(B.id, d)) continue;
          const va = cell(A.id, d), vb = cell(B.id, d);
          if (va === vb || !canDo(A, vb) || !canDo(B, va)) continue;
          // 出勤どうしの入れ替えだけにする。出勤と休み（有給・公休）を入れ替えると
          // 2人の出勤日数・有給の数が変わってしまう。実際に、有給を別の人へ
          // 移して「2件減った」ことにしてしまったため（検査が有給の数を見ていない）。
          if (!isWork(va) || !isWork(vb)) continue;
          tryMove(() => { put(A.id, d, vb); put(B.id, d, va); },
                  () => { put(A.id, d, va); put(B.id, d, vb); }, 'swap');
        }
      }
    }
    // ② たすき掛け（エラーに関わる人 × その前後の日 × 別の日）
    const hs = hotStaff.size ? staff.filter(s => hotStaff.has(s.id)) : staff;
    for (const A of hs) {
      if (Date.now() >= limit) break;
      for (const d1 of hotDays) {
        if (locked(A.id, d1)) continue;
        const x = cell(A.id, d1);
        for (let d2 = 1; d2 <= days; d2++) {
          if (d2 === d1 || locked(A.id, d2)) continue;
          const y = cell(A.id, d2);
          if (x === y) continue;
          for (const B of staff) {
            if (B.id === A.id || dept[B.id] !== dept[A.id]) continue;
            if (cell(B.id, d1) !== y || cell(B.id, d2) !== x) continue;
            if (locked(B.id, d1) || locked(B.id, d2)) continue;
            tryMove(() => { put(A.id, d1, y); put(A.id, d2, x); put(B.id, d1, x); put(B.id, d2, y); },
                    () => { put(A.id, d1, x); put(A.id, d2, y); put(B.id, d1, y); put(B.id, d2, x); }, 'cross');
          }
        }
      }
    }
    if (!best) break;
    best.apply();
    cur = evalS();
    moves++;
  }
  return { before: start, after: { must: cur.must, total: cur.total }, moves };
}

/**
 * 具体案の重複を取り除く。
 * 2手の案には「1手目が何もしていない（無駄な手）」ものが大量に混ざる。
 * 実測では10案中9案が、同じ1手案に無関係な手を足しただけだった。
 * ・すでに出した案をそのまま含む案は捨てる（余計な手が付いているだけ）
 * ・同じ人・同じ日をもう扱った案も捨てる（似た案が並ぶのを防ぐ）
 */
function _dedupeFixes(list, max) {
  const key = (m) => `${m.day}:${[m.aId, m.bId].sort().join('-')}`;
  const out = [], usedStep = new Set(), usedCell = new Set();
  list.forEach(x => {
    if (out.length >= max) return;
    const keys = x.steps.map(key);
    if (keys.some(k => usedStep.has(k))) return;              // 既出の手を含む
    const cells = x.steps.flatMap(m => [`${m.day}:${m.aId}`, `${m.day}:${m.bId}`]);
    if (cells.some(cc => usedCell.has(cc))) return;           // 同じマスを扱う案
    keys.forEach(k => usedStep.add(k));
    cells.forEach(cc => usedCell.add(cc));
    out.push(x);
  });
  return out;
}

function analyzeRootCauses() {
  const vios  = AppState.violations || [];
  const staff = AppState.staff || [];
  const days  = getDaysInMonth(AppState.settings.targetMonth);
  const causes = [];

  // (1) 担当できる人が少ない（公休不足・時間帯切替・順位違反・余 の根本原因）
  const bn = findCapabilityBottlenecks();
  const relatedTypes = ['off-count', 'understaff', 'hierarchy', 'category-switch', 'skill-late', 'resp-duplicate'];
  const relatedCount = vios.filter(v => relatedTypes.includes(v.type)).length;
  if (bn.length > 0 && (relatedCount > 0 || bn.some(b => b.surplusCandidates.length))) {
    const keys  = [...new Set(bn.map(b => b.key))].map(shiftSym).join('・');   // 文に出すだけ（v258: 表示用の記号）
    const cands = [...new Set(bn.flatMap(b => b.surplusCandidates))].slice(0, 5);
    causes.push({
      weight: relatedCount + 10,
      title: `「${keys}」を担当できる人が少なすぎる`,
      detail: `${keys} をこなせる人が限られているため、その人に仕事が集中して「公休不足」「連勤中の時間帯切替」「責任者の順位」などが発生し、担当できない人は「余」になります。これが多くのエラーの共通原因です。`,
      fix: cands.length
        ? `③スタッフ管理で ${cands.join('・')} に「${keys}」の担当チェックを追加して再生成`
        : `「${keys}」を担当できる人を増やす（育成・役職追加）`,
    });
  }

  // (2) 早番と遅番を両方こなす人に、切替・リズム崩れが集中
  const switchVios = vios.filter(v => ['category-switch', 'bad-rest'].includes(v.type));
  if (switchVios.length > 0) {
    const both = [...new Set(switchVios.map(v => v.staffId))]
      .map(id => staff.find(s => s.id === id)).filter(Boolean)
      .filter(s => {
        const a = s.allowedShifts || [];
        return a.some(k => isEarlyCategory(k)) && a.some(k => isLate(k));
      }).map(s => s.name);
    if (both.length) {
      causes.push({
        weight: switchVios.length + 3,
        title: `早番と遅番を両方こなす人に切替が集中`,
        detail: `${both.slice(0, 5).join('・')} は早番・遅番の両方を担当できるため、日によって時間帯が変わり「連勤中の切替」「遅→休→早」が起きやすくなります。`,
        fix: `③スタッフ管理で対象者の「早遅バランス」を早寄り/遅寄りにする、または担当を片方の時間帯に絞ると切替が減ります。`,
      });
    }
  }

  // (3) 人手の過不足（必要コマ vs 出られるコマ）。⑤の表の「全体」の行・人手の余裕と同じ数え方（calcCapacity。部門ごとの不足を足す。
  // v267 の直し: 各人の 月日数 − 公休 − 有給 で数えていて、同じ画面の「全体」の行と違う数が出ていた）。
  // 部門が2つのときは本文も部門ごとに出す（社員とキャストは互いの枠を埋められない。合計を出すと、題名は不足なのに
  // 出られるほうが多く見えた）
  const cap = capacityByDept(days);
  if (cap.short > 0) {
    causes.push({
      cap: true,   // 生成のあとの知らせで、下の段落に同じ数をくり返さないための印
      weight: cap.short + 8,
      title: `そもそも人手が足りない（${cap.titleText}）`,
      detail: `${cap.detailText}数え方は、⑤「実現性チェック（生成前）」の表の「全体」の行と同じです。物理的に足りないため、公休不足や人員不足が必ず発生します。`,
      fix: `必要人数（定数）を下げる／公休・有給を減らす／スタッフを増やす のいずれかが必要です。`,
    });
  }

  causes.sort((a, b) => b.weight - a.weight);
  return causes;
}

function runAIDiagnosis() {
  const days      = getDaysInMonth(AppState.settings.targetMonth);
  const staff     = AppState.staff;
  const shiftKeys = getWorkShiftKeys();
  const results   = [];

  if (!staff.length || !days) {
    return [{ level: 'info', title: 'データ未入力', detail: 'スタッフまたは対象月が設定されていません。', suggestion: null }];
  }

  // ── 0. 根本原因（症状の裏にある本当の原因）を最優先で表示 ─────────
  if (AppState.generated && (AppState.violations || []).length > 0) {
    const roots = analyzeRootCauses();
    roots.slice(0, 3).forEach((r, i) => {
      results.push({
        level: i === 0 ? 'error' : 'warning',
        title: `🔍 根本原因${roots.length > 1 ? ` ${i + 1}` : ''}：${r.title}`,
        detail: r.detail,
        suggestion: r.fix,
      });
    });
  }

  // ── 入力チェック: 希望休（公休系のロック）が公休目標を超えている人 ──
  // 希望休は必ず尊重（動かさない）ため、目標より多く入れると公休が目標を超える。
  // これは「公休不足」エラーにはならないが、入力しすぎの可能性が高いので注意を出す。
  const overReq = [];
  staff.forEach(s => {
    const quota = s.maxOff || 0;
    let lockedPub = 0;
    for (let d = 1; d <= days; d++) {
      const rq = (AppState.requests[s.id]    || {})[d];
      const fx = (AppState.fixedShifts[s.id] || {})[d];
      if (isPublicOff(rq) || isPublicOff(fx)) lockedPub++;
    }
    if (lockedPub > quota) overReq.push({ name: s.name, lockedPub, quota });
  });
  if (overReq.length) {
    results.push({
      level: 'warning',
      title: `⚠️ 希望休が公休目標より多い ${overReq.length}件（入力しすぎの可能性）`,
      detail:
        overReq.map(o => `${o.name}: 希望休(公休系) ${o.lockedPub}日 ＞ 公休目標 ${o.quota}日（+${o.lockedPub - o.quota}）`).join('\n') +
        `\n希望休は必ず尊重して動かさないため、公休が目標を超えます。「公休不足」エラーにはなりませんが、入力ミスの可能性があります。`,
      suggestion: `意図的でなければ、④希望休入力で対象スタッフの「休」を目標日数まで減らしてください（意図的に多く休ませる場合はそのままでOK）。`,
    });
  }

  // ── 1〜3. 部門ごとの実現可能性・カバレッジ・個別制約 ─────────
  const groups = getDepartmentGroups(staff);
  let surplus = Infinity; // 全部門の中で最も厳しい余裕（違反傾向の原因判定に使用）

  groups.forEach(g => {
    const pfx    = groups.length > 1 ? `【${g.label}】` : '';
    const gStaff = g.staff;

    // ── 1. 公休数の数学的実現可能性 ──
    // 人日の収支は calcCapacity（エラー解消プラン・作る前の見込み・余の使い道と同じ数え方。v263）。
    // 必要人日は「日別必要人数の上書き」も含めて日ごとに合計し、必要人数を超えて決まっている出勤
    // （必要人数0のシフトへの希望・🔒など）も足す。有給・研修・公休以外の休みも差し引く。
    const cap = calcCapacity(g, days);
    const totalRequired   = cap.baseRequired;
    const dailyRequired   = Math.round((totalRequired / days) * 10) / 10; // 1日平均
    const baseDaily       = shiftKeys.reduce((sum, k) => sum + (g.reqs[k] || 0), 0);
    const totalPersonDays = gStaff.length * days;
    const totalMaxOff     = cap.totalMaxOff;
    const totalPaid = cap.totalPaid, totalTrain = cap.totalTrain, totalOtherOff = cap.totalOtherOff;
    const availWork = cap.avail;
    const gSurplus  = cap.surplus;
    surplus = Math.min(surplus, gSurplus);
    const fxText = forcedExcessText(cap);
    // 内訳の説明文（過大評価を防ぐため必ず明示する）
    const capLines =
      `スタッフ数: ${gStaff.length}人 × ${days}日 = ${totalPersonDays}人日\n` +
      `− 公休目標 ${totalMaxOff}日` +
      (totalPaid ? ` − 有給 ${totalPaid}日` : '') +
      (totalTrain ? ` − 研修 ${totalTrain}日` : '') +
      (totalOtherOff ? ` − その他の休み ${totalOtherOff}日` : '') +
      `\n＝ 出勤できる合計: ${availWork}人日\n` +
      `必要出勤: ${totalRequired}人日（1日平均 ${dailyRequired}人` +
      (dailyRequired !== baseDaily ? `・日別上書きを反映済み` : '') + `）` +
      (fxText ? `\n＋ 必要人数を超えて決まっている出勤: ${cap.forcedExcess}人日（${fxText}。希望・固定で、人数に数えない出勤）` : '');
    if (gSurplus < 0) {
      const shortage    = -gSurplus;
      const cutOffDays  = Math.ceil(shortage / gStaff.length);   // 1人あたり公休を何日減らせば足りるか
      const feasibleDaily = Math.floor(availWork / days);
      results.push({
        level: 'error',
        title: `${pfx}🚨 人手が ${shortage}人日 足りません（このままではエラーが必ず出ます）`,
        detail:
          capLines + `\n` +
          `不足: ${shortage}人日 → 全員に目標どおり休みを与えつつ必要人数を満たすことは、人数と日数の合計の上でできません。\n` +
          `※ 公休不足・連勤超過・リズム違反（遅→早など）は、この不足が原因で必ず発生します。`,
        suggestion:
          `次のいずれかで解消できます（数字は必要量の目安）：` +
          `　①有給日数を合計 ${shortage}日ぶん減らす（設定した有給は必ず消化されます）` +
          `　②「日別必要人数」の上書きを ${shortage}コマぶん減らす（土日の増員を戻す）` +
          `　③公休数を1人あたり ${cutOffDays}日 減らす` +
          `　④1日の必要人数を平均 ${feasibleDaily}人以下にする` +
          `　⑤スタッフを ${Math.ceil(shortage / Math.max(1, days - Math.round(totalMaxOff / gStaff.length)))}人以上増やす` +
          (fxText ? `　⑥必要人数を超えて決まっている出勤（${fxText}）の希望・固定を見直すか、その日のそのシフトの必要人数に入れる` : ''),
      });
    } else if (dailyRequired > 0 && gSurplus < gStaff.length) {
      // 足りてはいるが余裕が薄い（1人日/人 未満）→ エラーが出やすい
      results.push({
        level: 'warning',
        title: `${pfx}⚠️ 人手の余裕がわずかです（余裕 +${gSurplus}人日）`,
        detail:
          capLines + `\n` +
          `余裕: +${gSurplus}人日 → 足りてはいますが、休みの並べ方の自由度がほとんどありません。\n` +
          `連勤超過・遅→早・単発出勤などのエラーが残りやすい状態です。`,
        suggestion: `エラーを0に近づけたい場合は、有給日数・日別必要人数の上書き・公休数のいずれかを少し緩めてください。`,
      });
    } else if (dailyRequired > 0) {
      results.push({
        level: 'ok',
        title: `${pfx}公休数は人数と日数の合計の上では足ります`,
        detail:
          capLines + `\n` +
          `余裕: +${gSurplus}人日/月 → スタッフ ${gStaff.length}人 で目標どおりの休みを全員に与えられます。`,
        suggestion: null,
      });
    } else if (g.key === 'cast') {
      results.push({
        level: 'warning',
        title: `${pfx}必要人数が未設定`,
        detail: `キャストの1日あたり必要人数が設定されていません。\n「② シフト種別」タブのキャスト列で設定してください。`,
        suggestion: 'キャスト必要人数を設定すると自動生成の対象になります。',
      });
    }

    // ── 1.5. 副店長の毎日カバレッジ実現可能性 ──
    const vms = gStaff.filter(s => s.positionType === 'viceManager');
    if (vms.length > 0) {
      // 副店長全員の公休合計が (副店長人数−1)×日数 を超えると、必ず全員休みの日が出る
      const vmTotalOff = vms.reduce((sum, s) => sum + (s.maxOff || 0), 0);
      const maxAllowableOff = (vms.length - 1) * days;
      if (vmTotalOff > maxAllowableOff) {
        results.push({
          level: 'error',
          title: `${pfx}副店長が毎日出勤するのは、人数と日数の合計の上でできません`,
          detail:
            `副店長 ${vms.length}人 の公休合計 ${vmTotalOff}日 が上限 ${maxAllowableOff}日 を超えています。\n` +
            `（毎日1人出勤させるには、公休合計を (人数−1)×${days}日 = ${maxAllowableOff}日 以内にする必要があります）`,
          suggestion: vms.length === 1
            ? `副店長が1人だけだと公休0日でないと毎日出勤を満たせません。副店長をもう1人増やすことを推奨します。`
            : `副店長の公休日数を見直すか、副店長を増員してください。`,
        });
      } else {
        results.push({
          level: 'ok',
          title: `${pfx}副店長の毎日出勤は実現可能`,
          detail: `副店長 ${vms.length}人 で毎日1人以上の出勤を確保できます（公休合計 ${vmTotalOff}日 ≤ 上限 ${maxAllowableOff}日）。`,
          suggestion: null,
        });
      }
    }

    // ── 2. シフト種別カバレッジ ──
    shiftKeys.forEach(k => {
      const req     = g.reqs[k] || 0;
      if (!req) return;
      const capable = gStaff.filter(s => (s.allowedShifts || []).includes(k));
      if (capable.length < req) {
        results.push({
          level: 'error',
          title: `${pfx}「${shiftSym(k)}」担当者が不足（${capable.length}人 / 必要${req}人）`,
          detail: `担当できるスタッフ: ${capable.map(s => s.name).join('、') || 'なし'}\n1日${req}人必要ですが担当者が足りません。`,
          suggestion: `「${shiftSym(k)}」を担当できるスタッフを ${req - capable.length} 人以上増やしてください。`,
        });
      } else if (capable.length === req) {
        results.push({
          level: 'warning',
          title: `${pfx}「${shiftSym(k)}」カバレッジが最小限（${capable.length}人 = 必要人数ちょうど）`,
          detail: `担当: ${capable.map(s => s.name).join('、')}\n誰か1人でも休むと必ず人員不足になります。`,
          suggestion: `「${shiftSym(k)}」担当者をあと1人以上追加することを強く推奨します。`,
        });
      }
    });

    // ── 3. 個別スタッフの公休制限 ──
    gStaff.forEach(s => {
      // このスタッフがいないと必要人数を満たせないシフト
      const criticalShifts = shiftKeys.filter(k => {
        const req    = g.reqs[k] || 0;
        if (!req || !(s.allowedShifts || []).includes(k)) return false;
        const others = gStaff.filter(o => o.id !== s.id && (o.allowedShifts || []).includes(k)).length;
        return others < req;
      });
      if (!criticalShifts.length) return;

      const maxFeasibleOff = criticalShifts.reduce((min, k) => {
        const req    = g.reqs[k] || 0;
        const others = gStaff.filter(o => o.id !== s.id && (o.allowedShifts || []).includes(k)).length;
        return Math.min(min, others >= req ? days : 0);
      }, days);

      if (maxFeasibleOff < (s.maxOff || 0)) {
        const posLabel = POSITION_TYPES[s.positionType]?.label || s.positionType;
        results.push({
          level: 'warning',
          title: `${pfx}${s.name}（${posLabel}）の公休が理論上 0〜${maxFeasibleOff}日に制限`,
          detail:
            `シフト「${criticalShifts.map(shiftSym).join('・')}」の担当者が ${s.name} のみです。\n` +
            `代替者がいないため、これらのシフトが必要な日は必ず出勤が必要です。`,
          suggestion:
            `「${criticalShifts.map(shiftSym).join('・')}」を担当できるスタッフを追加するか、` +
            `${s.name} の最大公休を ${maxFeasibleOff} 日以下に変更してください。`,
        });
      }
    });
  });
  if (surplus === Infinity) surplus = 0;

  // ── 3.6. スキル（営業など）の日別“物理的”実現可能性（避けられる/避けられない判定）──
  //   各日、そのスキルを持ち対象帯（早/遅）で働ける人が何人いるか（希望休・有給・固定・早遅可を考慮）。
  //   利用可能人数が最低ラインを割る日=🔴、目標を割る日=🟡は、どう配置しても避けられない（人員構成の限界）。
  (AppState.skills || []).forEach(sk => {
    const need = (sk.req != null ? sk.req : (sk.lateReq || 0));
    if (!need) return;
    const min   = (sk.min != null && sk.min >= 0 && sk.min <= need) ? sk.min : need;
    const early = (sk.target || 'late') === 'early';
    const bandLabel = early ? '早番' : '遅番';
    const holders = staff.filter(s => (s.skills || []).includes(sk.name));
    // スキルの人数に数えるシフト（v271。研修・人数に数えないシフトは除く。検査・生成と同じ）
    const inBand = k => isSkillCountShift(k) && (early ? isEarlyCategory(k) : isLate(k));
    const belowMin = [], belowTarget = [];
    for (let d = 1; d <= days; d++) {
      let avail = 0;
      holders.forEach(s => {
        const rq = (AppState.requests[s.id] || {})[d];
        if (rq && isOff(rq)) return;                                   // 希望休・有給などで不在
        const fx = (AppState.fixedShifts[s.id] || {})[d];
        if (fx) { if (inBand(fx)) avail++; return; } // 固定シフト
        // 希望で研修・人数に数えないシフトに決まっている日は、スキルの人数に数えない（v271。前は担当シフトで「入れる」と数えていた）
        if (rq && isWork(rq) && !isSkillCountShift(rq)) return;
        const canBand = (s.allowedShifts || []).some(k => inBand(k));
        const prefOk  = early ? (!s.prefs || s.prefs.includes('早可')) : (!s.prefs || s.prefs.includes('遅可'));
        if (canBand && prefOk) avail++;
      });
      if (avail < min) belowMin.push(d);
      else if (avail < need) belowTarget.push(d);
    }
    const daysStr = arr => (arr.length > 12 ? arr.slice(0, 12).join('・') + `…（計${arr.length}日）` : arr.join('・')) + '日';
    if (belowMin.length) {
      results.push({
        level: 'error',
        title: `🔴【避けられない】${sk.name}が最低${min}人に届かない日 ${belowMin.length}日`,
        detail: `${bandLabel}に「${sk.name}」できる人が最低${min}人必要ですが、次の日は出られる保有者が${min}人未満です` +
          `（希望休・有給・固定を除いた実数／保有者は全${holders.length}人）:\n${daysStr(belowMin)}\n` +
          `→ これらの日はどう配置しても不足します（生成では消せません）。`,
        suggestion: `該当日の希望休・有給をずらす、または「${sk.name}」ができる人を増やすと解消します。`,
      });
    }
    if (belowTarget.length) {
      results.push({
        level: 'warning',
        title: `🟡【避けられない】${sk.name}が目標${need}人に届かない日 ${belowTarget.length}日`,
        detail: `${bandLabel}に「${sk.name}」を${need}人置きたい日のうち、出られる保有者が${need}人未満なのは:\n${daysStr(belowTarget)}\n` +
          `→ 最低ライン（${min}人）は満たせるので「できれば」のエラーです。人員的な限界なので、残っても問題ありません。`,
        suggestion: `完全に無くすには保有者を増やすか、該当日だけ「日別必要人数」で目標を${Math.max(min, need - 1)}人に下げてください。`,
      });
    }
    if (!belowMin.length && !belowTarget.length && holders.length) {
      results.push({
        level: 'ok',
        title: `✅ ${sk.name} は人員的には毎日 目標${need}人を出せます`,
        detail: `全${days}日で、${bandLabel}に出られる「${sk.name}」保有者は常に${need}人以上います（＝${sk.name}だけを見れば可能）。\n` +
          `→ それでもスキル不足が出る場合は、保有者が同じ日に他の役割（${shiftSym('早責')}など）や公休と取り合いになるのが原因で、\n` +
          `　“避けられる”タイプです。案数を増やす・再生成・「エラーを自動修正」で減らせる可能性が高いです。`,
        suggestion: null,
      });
    }
  });

  // ── 3.5. イベント整合性（希望休との衝突） ──────────────────
  (AppState.events || []).forEach(ev => {
    if (!ev || !ev.day) return;
    (ev.staffIds || []).forEach(sid => {
      const s = staff.find(m => m.id === sid);
      if (!s) return;
      const req = (AppState.requests[sid] || {})[ev.day];
      if (req && isOff(req)) {
        results.push({
          level: 'error',
          title: `行事「${ev.name || '行事'}」(${ev.day}日) と ${s.name} の希望休が衝突`,
          detail: `${s.name} は ${ev.day}日 に希望休（${req}）を入れていますが、行事の出勤対象です。`,
          suggestion: '希望休を別の日に移すか、行事の対象スタッフから外してください。',
        });
      }
    });
  });

  // ── 4. 現在の違反傾向分析 ─────────────────────────────────
  const violations = AppState.violations || [];
  if (violations.length === 0 && AppState.generated) {
    results.push({ level: 'ok', title: '違反ゼロ ✨', detail: 'すべての制約を満たすシフトが生成されました。', suggestion: null });
  } else if (violations.length > 0) {
    const cnt = {};
    violations.forEach(v => { cnt[v.type] = (cnt[v.type] || 0) + 1; });

    // どのエラーも「誰の何日か」を並べる。件数だけでは直しようがない。
    const whoWhen = (type) => violations.filter(v => v.type === type).map(v => {
      const s = staff.find(m => m.id === v.staffId);
      return s ? `${s.name} ${v.day}日` : '';
    }).filter(Boolean).join('、');

    // 遅→休→早
    if (cnt['bad-rest']) {
      const cause = surplus < 0
        ? '人数と日数の合計が足りないため、休みを良い位置に置けない日が出る'
        : 'シフトの並びの最適化が収束しきれていない';
      results.push({
        level: 'info',
        title: `遅→休→早 が ${cnt['bad-rest']} 件（${cause}）`,
        detail:
          `遅番の翌日に公休を挟んで早番が配置されると、生体リズム上好ましくありません。\n` +
          `対象: ${whoWhen('bad-rest')}\n原因: ${cause}。`,
        suggestion: '上の「🔧 具体的な直し方を探す」で、入れ替えで消せるかを確かめられます。'
                  + '消せない場合は、その人の休みをもう1日隣に足すか、前後の時間帯を揃えてください。',
      });
    }

    // 単発出勤
    if (cnt['single-work']) {
      const swVios  = violations.filter(v => v.type === 'single-work');
      const detail  = swVios.map(v => {
        const s = staff.find(m => m.id === v.staffId);
        return s ? `${s.name} ${v.day}日目` : '';
      }).filter(Boolean).join('、');
      results.push({
        level: 'warning',
        title: `単発出勤 ${cnt['single-work']} 件`,
        detail: `前後が両方休みの孤立した1日出勤があります。\n${detail}`,
        suggestion: '「シフト作成」を再実行するか、対象日の前後どちらかの休みを別の日に移動して出勤日を連続させてください。',
      });
    }

    // 公休数不足
    if (cnt['off-count']) {
      const offVios = violations.filter(v => v.type === 'off-count');
      const detail  = offVios.map(v => {
        const s = staff.find(m => m.id === v.staffId);
        return s ? `${s.name}: ${v.message.replace(/🚨\s*/, '')}` : '';
      }).filter(Boolean).join('\n');
      results.push({
        level: surplus < 0 ? 'error' : 'warning',
        title: `公休数不足 ${cnt['off-count']} 件`,
        detail: detail + (surplus < 0 ? '\n\n→ 人数と日数の合計が足りないこと（上を参照）が主な原因です。' : ''),
        suggestion: surplus < 0
          ? 'スタッフ増員・必要人数削減・最大公休日数の見直しが根本的な解決策です。'
          : '再度「シフト作成」を実行するか、対象スタッフの出勤シフトを1〜2日休みに変更してください。',
      });
    }

    // 人員不足
    if (cnt['understaff']) {
      results.push({
        level: 'warning',
        title: `人員不足 ${cnt['understaff']} 件`,
        detail: '特定のシフト種別で必要人数を確保できない日があります。',
        suggestion: '担当者が少ないシフト種別（上記カバレッジ診断参照）に担当者を追加してください。',
      });
    }

    // 副店長不在の日
    if (cnt['vicemanager-absent']) {
      const vmVios = violations.filter(v => v.type === 'vicemanager-absent');
      const days   = vmVios.map(v => `${v.day}日`).join('、');
      results.push({
        level: 'error',
        title: `副店長不在 ${cnt['vicemanager-absent']} 件（副店長がだれも出勤せず、${shiftSym('早責')}・${shiftSym('遅責')}もチーフ以上で揃っていない日）`,
        detail: `次の日が該当します: ${days}\n副店長が2人以上いる店では、毎日、副店長のだれかが出勤しているか、${shiftSym('早責')}・${shiftSym('遅責')}の両方がチーフ以上（チーフ or 副店長）で埋まっている必要があります（副店長が1人の店では数えません）。`,
        suggestion: `副店長を出勤させるか、${shiftSym('早責')}・${shiftSym('遅責')}の両方をチーフ以上に配置してください。「シフト作成」の再実行でも改善します。`,
      });
    }

    // 行事日の休み
    if (cnt['event-absent']) {
      const evVios = violations.filter(v => v.type === 'event-absent');
      const detail = evVios.map(v => {
        const s = staff.find(m => m.id === v.staffId);
        return s ? `${s.name} ${v.day}日: ${v.message.replace(/🚨\s*/, '')}` : '';
      }).filter(Boolean).join('\n');
      results.push({
        level: 'error',
        title: `行事日に対象者が休み ${cnt['event-absent']} 件`,
        detail,
        suggestion: '「シフト作成」を再実行するか、該当日のシフトを手動で出勤に変更してください。',
      });
    }

    // 責任者・総務の重複
    if (cnt['resp-duplicate']) {
      const rdVios  = violations.filter(v => v.type === 'resp-duplicate');
      const detail  = rdVios.map(v => v.message.replace(/🚨\s*/, '')).join('\n');
      results.push({
        level: 'error',
        title: `責任者・総務の重複 ${cnt['resp-duplicate']} 件`,
        detail: `同じ時間帯に責任者・総務（${shiftSym('早責')}/${shiftSym('遅責')}/${_abbrSym('早総務', '早総')}/${_abbrSym('遅総務', '遅総')}）が必要人数を超えて配置されています。\n${detail}`,
        suggestion: `「シフト作成」を再実行してください。どちらか一方を通常シフト（${shiftSym('早')}/${shiftSym('遅')}）に変更するのも有効です。`,
      });
    }

    // 責任者ヒエラルキー
    if (cnt['hierarchy']) {
      results.push({
        level: 'warning',
        title: `責任者の順位 ${cnt['hierarchy']} 件`,
        detail: '同じ時間帯に、責任者を担当できる上位役職者が出勤しているのに、下位者が責任者シフトに就いている日があります。\n'
              + (hasAnyRespLike() ? `（②で「責任者として数える」にしたシフト（${(AppState.shiftTypes || []).filter(t => isRespLikeShift(t.key)).map(t => shiftSym(t.key)).join('・')}）に入っている上位役職者は数えません）\n` : '')
              + `対象: ${whoWhen('hierarchy')}`,
        suggestion: '上の「🔧 具体的な直し方を探す」で、その日の2人を入れ替えれば直ることが多いです。',
      });
    }

    // 6連勤以上（コンプラ違反）は、連勤超過と分けて一番重いものとして出す
    const compV = violations.filter(v => v.type === 'consecutive' && v.compliance);
    if (compV.length) {
      const who = compV.map(v => {
        const s = staff.find(m => m.id === v.staffId);
        return s ? `${s.name} ${v.from >= 1 ? v.from + '日' : '前月'}〜${v.to}日（${v.len}連勤）` : '';
      }).filter(Boolean).join('、');
      results.push({
        level: 'error',
        title: `⛔ コンプラ違反（6連勤以上） ${compV.length} 件`,
        detail: `6連勤以上はコンプライアンス違反です（5連勤まで可・連勤上限の設定とは関係ありません）。\n対象: ${who}`,
        suggestion: '連勤の途中に休みを入れて、必ず直してください。連勤の上限を上げても消えません。',
      });
    }
    // 連勤超過（6連勤以上を除く）
    const consOnly = violations.filter(v => v.type === 'consecutive' && !v.compliance);
    if (consOnly.length) {
      const who = consOnly.map(v => {
        const s = staff.find(m => m.id === v.staffId);
        return s ? `${s.name} ${v.from >= 1 ? v.from + '日' : '前月'}〜${v.to}日（${v.len}連勤）` : '';
      }).filter(Boolean).join('、');
      results.push({
        level: 'warning',
        title: `連勤超過 ${consOnly.length} 件`,
        detail: `設定上限（${AppState.settings.maxConsecutive}日）を超える連続勤務が残存しています。\n`
              + `対象: ${who}`,
        suggestion: '上の「🔧 具体的な直し方を探す」を試してください。'
                  + '消せない場合は、希望休の置き方が原因のことが多いので、生成前チェックの指摘をご確認ください。',
      });
    }
  }

  // ── 5. 余剰コマ（余）の可視化（生成済みシフトがある場合） ──────────
  // 公休(maxOff)・有給は満額消化済み。それでも余った人員は「余」として表示。
  if (AppState.generated && AppState.shifts) {
    const surplusItems = [];
    let totalSurplus = 0;
    staff.forEach(s => {
      let publicOff = 0, yo = 0;
      for (let d = 1; d <= days; d++) {
        const sh = (AppState.shifts[s.id] || {})[d] || '';
        if (isPublicOff(sh)) publicOff++;
        else if (sh === '余') yo++;
      }
      const excess = Math.max(0, publicOff - (s.maxOff || 0)) + yo;
      if (excess > 0) {
        surplusItems.push({ name: s.name, yo: excess });
        totalSurplus += excess;
      }
    });

    if (surplusItems.length > 0) {
      results.push({
        level: 'warning',
        title: `余剰コマ 合計 ${totalSurplus}コマ（${surplusItems.length}名）— 誰がどれだけ余っているか`,
        detail:
          '公休・有給は満額消化済み。それでも人員が余っている分を「余」で表示しています。\n' +
          '忙しい日の必要人数を増やすか、有給を追加すると、この「余」を出勤・有給に回せます。\n\n' +
          surplusItems
            .sort((a, b) => b.yo - a.yo)
            .map(r => `${r.name}: 余 ${r.yo}コマ`)
            .join('\n'),
        suggestion:
          '「日別必要人数（上書き設定）」で忙しい日の人数を増やす、または有給を増やしてから' +
          '「シフト作成」を再実行すると、余（オレンジ）が減っていきます。',
      });
    } else {
      results.push({
        level: 'ok',
        title: '余剰コマなし',
        detail: 'すべてのスタッフが出勤・公休・有給でちょうど埋まっています（余りなし）。',
        suggestion: null,
      });
    }
  }

  // ── 6. 担当できる人が少ない偏り（公休不足↔余の根本原因）──────────
  const bottlenecks = findCapabilityBottlenecks();
  if (bottlenecks.length > 0) {
    const lines = bottlenecks.map(b => {
      const cand = b.surplusCandidates.length
        ? `　→ 余っている ${b.surplusCandidates.slice(0, 4).join('・')} に「${shiftSym(b.key)}」を任せられると分散できます`
        : '';
      return `・「${shiftSym(b.key)}」ができるのは ${b.capable.length}人だけ（${b.capable.slice(0, 5).join('・')}）${cand}`;
    }).join('\n');
    results.push({
      level: 'warning',
      title: `⚖️ 担当できる人の偏り（公休不足・余の原因）`,
      detail:
        '次の担当は「できる人」が少なく、その人に負担が集中して公休不足になりやすく、\n' +
        '一方でその担当ができない人は「余」になりがちです。\n\n' + lines,
      suggestion:
        `③スタッフ管理で、余っている人に上記シフト（${shiftSym('早責')}・${shiftSym('遅責')}など）の担当チェックを追加して再生成すると、` +
        '公休不足と余の両方が減ります。',
    });
  }

  return results;
}

/* ===========================================
   エラー解消プラン（緩和の提案）
   「どの設定をいくつ動かせば、どのエラーが消えるか」を人日で計算して
   実行可能な案を並べる。UI側は id と params を見て設定を書き換える。
   =========================================== */

// 痛み（現場への影響）の小さい順。同じ痛みなら効果の大きい順に並べる。
const RELAX_PAIN_ORDER = { small: 0, mid: 1, large: 2 };

/**
 * 1人ぶんの、その月に出られる日数（v267。calcCapacity を1人ずつに分けたもの。全員を足すと calcCapacity の avail）。
 *  ・🔒を先に読み、無ければ④の希望（B1）
 *  ・有給は「決まっている有給＋設定の日数に足りない分を生成が入れる」。キャストには生成が有給を入れないので足さない
 *  ・研修の日・公休以外の休み（半・季・慶・引・余 など）を引く。公休は公休数（maxOff）で引く
 *  fixedWork は、希望・🔒で決まっている出勤の日 → シフト（研修を除く）
 */
function staffCapacity(s, days) {
  let lockedPaid = 0, train = 0, otherOff = 0;
  const fixedWork = {};
  for (let d = 1; d <= days; d++) {
    const lv = (AppState.fixedShifts[s.id] || {})[d] || (AppState.requests[s.id] || {})[d] || '';
    if (lv && isOff(lv)) {
      if (lv === '有') lockedPaid++;
      else if (!isPublicOff(lv)) otherOff++;   // 半 / 季 / 慶 / 引 / 余 など（公休系は公休目標に入っている）
      continue;
    }
    const f = getFixedShiftAt(s.id, d);
    if (f && isTraining(f)) { train++; continue; }
    if (f && isWork(f)) fixedWork[d] = f;
  }
  const auto = getStaffDepartment(s) === 'cast' ? 0 : Math.max(0, (parseInt(s.paidLeave) || 0) - lockedPaid);
  const paid = lockedPaid + auto;
  const maxOff = s.maxOff || 0;
  return { avail: days - maxOff - paid - train - otherOff, maxOff, paid, train, otherOff, fixedWork };
}
/**
 * 1部門ぶんの人日収支を計算する。
 * @returns {{required:number, avail:number, surplus:number, days:number,
 *            totalMaxOff:number, totalPaid:number, excessDaily:number}}
 */
function calcCapacity(g, days) {
  const shiftKeys = getWorkShiftKeys();
  const needAt = (k, d) => shiftKeys.includes(k) ? (Number(getDayReq(g.reqs, g.dailyReqs || {}, k, d)) || 0) : 0;
  let required = 0, excessDaily = 0;
  for (let d = 1; d <= days; d++) {
    shiftKeys.forEach(k => {
      const need = getDayReq(g.reqs, g.dailyReqs || {}, k, d);
      required += need;
      // 日別上書きが既定値より多い分＝「上乗せ」。戻せば取り返せる人日。
      const base = (g.reqs || {})[k] || 0;
      if (need > base) excessDaily += (need - base);
    });
  }
  // 1人1日ずつ、生成の計算（milp-core の公休の段）と同じ読み方で数える（v263）。1人ぶんは staffCapacity（v267。
  // できることごとの余り・不足の表と同じ数え方にするため、1人ずつに分けた。足し方は前と同じ）
  let totalPaid = 0, totalTrain = 0, totalOtherOff = 0;
  const forced = {};   // 日 → シフト → 希望・🔒で決まっている出勤の人数
  g.staff.forEach(s => {
    const c = staffCapacity(s, days);
    totalPaid += c.paid; totalTrain += c.train; totalOtherOff += c.otherOff;
    Object.keys(c.fixedWork).forEach(d => { const f = c.fixedWork[d]; forced[d] = forced[d] || {}; forced[d][f] = (forced[d][f] || 0) + 1; });
  });
  // 必要人数を超えて決まっている出勤（必要人数0のシフトへの希望・🔒など）。人数には数えないが、出勤日は使う
  let forcedExcess = 0;
  const forcedByKey = {};
  Object.keys(forced).forEach(d => Object.keys(forced[d]).forEach(k => {
    const ex = Math.max(0, forced[d][k] - needAt(k, parseInt(d)));
    if (ex > 0) { forcedExcess += ex; forcedByKey[k] = (forcedByKey[k] || 0) + ex; }
  }));
  const totalMaxOff = g.staff.reduce((sum, s) => sum + (s.maxOff || 0), 0);
  const avail = g.staff.length * days - totalMaxOff - totalPaid - totalTrain - totalOtherOff;
  const req = required + forcedExcess;
  return { required: req, avail, surplus: avail - req, days,
           totalMaxOff, totalPaid, totalTrain, totalOtherOff, excessDaily,
           baseRequired: required, forcedExcess, forcedByKey };
}
/** 画面に出す人日・コマの数。必要人数に小数があると 251.09999999999988 のように出るので、出すときだけ小数1けたまでにする
 *  （v267。calcCapacity などの数そのものは変えない） */
function capNum(n) {
  const x = Math.round((Number(n) || 0) * 10) / 10;
  return String(x === 0 ? 0 : x);
}
/**
 * 月の合計で見た、部門ごとの必要と出られる（calcCapacity。⑤の表の「全体」の行と同じ数）。生成のあとの知らせと、
 * AIレポートの根本原因で使う（v267）。社員とキャストは互いの枠を埋められないので、合計どうしでは比べない。
 *  short: 部門ごとの不足を足したもの
 *  titleText: 「月の合計で22コマ不足」／部門が2つなら「月の合計で、社員が24コマ不足」
 *  detailText: 本文。部門が2つなら部門ごとに出し、互いの枠を埋められないことも書く
 */
function capacityByDept(days) {
  const groups = getDepartmentGroups(AppState.staff);
  const multi = groups.length > 1;
  const parts = groups.map(g => { const cc = calcCapacity(g, days); return { label: g.label, required: cc.required, avail: cc.avail, surplus: cc.surplus }; });
  const short = parts.reduce((a, x) => a + Math.max(0, -x.surplus), 0);
  if (!parts.length) return { multi, parts, short: 0, titleText: '', detailText: '' };
  const diffText = x => x.surplus < 0 ? `${capNum(-x.surplus)}コマ不足` : (x.surplus > 0 ? `${capNum(x.surplus)}コマ余り` : 'ちょうど');
  const titleText = multi
    ? `月の合計で、${parts.filter(x => x.surplus < 0).map(x => `${x.label}が${capNum(-x.surplus)}コマ`).join('・')}不足`
    : `月の合計で${capNum(short)}コマ不足`;
  const detailText = multi
    ? `月の合計で見ると、${parts.map(x => `${x.label}：必要 ${capNum(x.required)}・出られる ${capNum(x.avail)}（${diffText(x)}）`).join('、')}です。`
      + `${parts.map(x => x.label).join('と')}は、互いの枠を埋められません（片方の余りで、もう片方の不足は埋まりません）。`
    : `月の合計で見ると、必要なコマ数 ${capNum(parts[0].required)} に対して、出られるコマ数は ${capNum(parts[0].avail)} です（${diffText(parts[0])}）。`;
  return { multi, parts, short, titleText, detailText };
}
/** 「必要人数を超えて決まっている出勤」の内訳の文（深夜 2人日・遅 1人日）。無ければ '' */
function forcedExcessText(cap) {
  if (!cap || !(cap.forcedExcess > 0)) return '';
  return Object.keys(cap.forcedByKey).map(k => `${shiftSym(k)} ${cap.forcedByKey[k]}人日`).join('・');
}

// その人がカレンダーで既に指定している'有'の日数（設定値との二重計上を防ぐ）
function countPaidRequests(s, days) {
  let n = 0;
  for (let d = 1; d <= days; d++) if ((AppState.requests[s.id] || {})[d] === '有') n++;
  return n;
}

/**
 * エラー解消プランを組み立てる。
 * @param {Array} violations 直近の生成結果の違反（無ければ人日の話だけになる）
 * @returns {Array} プラン配列（痛みの小さい順）
 */
/**
 * その設定変更が「いまの表」で何件のエラーを実際に消すかを数える。
 * 設定を一時的に変えて検証し直し、必ず元に戻す。ソルバーは使わないので即座に終わる。
 * 作り直すと他の並びも変わるため、あくまで「いまの表での効き目」。
 */
function measureRelaxEffect(mut) {
  const shifts = AppState.shifts || {};
  if (!Object.keys(shifts).length) return null;      // 表がまだ無いときは測れない
  // C4: 本物の入れ物は置き換えない。写しに差し替えて試算し、finally で本物の参照に戻す。
  // 以前は本物を写しで「戻して」いたため、入れ物が替わり、①の必要人数のルール欄が捕まえている
  // 古い配列への次の変更が捨てられていた（「つぎにやること」を描き直すたびにここが走る）。
  const realSettings = AppState.settings, realSkills = AppState.skills;
  let before = 0, after = 0, bSc = null, aSc = null;
  try {
    const bv = checkViolations(shifts); before = bv.length; bSc = scoreViolations(bv);
    AppState.settings = JSON.parse(JSON.stringify(realSettings || {}));
    AppState.skills   = JSON.parse(JSON.stringify(realSkills || []));
    mut(AppState);
    const av = checkViolations(shifts); after = av.length; aSc = scoreViolations(av);
  } catch (e) {
    return null;
  } finally {
    AppState.settings = realSettings;
    AppState.skills = realSkills;
  }
  // 件数が同じでも、連勤の上限を1日上げると超過日数は減る。件数だけ見ると
  // 「減りません」になってしまうので、scoreBetter で軽くなったかも返す。
  const lighter = after === before && scoreBetter(aSc, bSc);
  return { before, after, gain: before - after, lighter };
}
// 設定を緩めたときの効き目の言い方（件数が減る／件数は同じで軽くなる／減らない）
function relaxEffectText(e) {
  if (e.gain > 0) return `いまの表で ${e.gain}件 消えます`;
  if (e.lighter)  return 'いまの表で件数は同じですが、軽くなります（超えている日数が減ります）';
  return 'いまの表では減りません';
}

function buildRelaxPlans(violations) {
  const days = getDaysInMonth(AppState.settings.targetMonth);
  const vios = violations || AppState.violations || [];
  const plans = [];
  if (!AppState.staff.length || !days) return plans;

  const cnt = {};
  vios.forEach(v => { cnt[v.type] = (cnt[v.type] || 0) + 1; });

  // ── A. 人日が足りない場合の案（人員不足・公休不足の根本原因） ──
  getDepartmentGroups(AppState.staff).forEach(g => {
    const cap = calcCapacity(g, days);
    if (cap.surplus >= 0) return;
    const shortage = -cap.surplus;
    const pfx = (getDepartmentGroups(AppState.staff).length > 1) ? `【${g.label}】` : '';

    // A-1 日別必要人数の上乗せを戻す（いちばん効きやすく、痛みも中程度）
    if (cap.excessDaily > 0) {
      const gain = Math.min(cap.excessDaily, shortage);
      plans.push({
        id: 'daily-req-reset', group: 'capacity', pain: 'mid', gain, shortage, dept: g.key,
        title: `${pfx}「日別必要人数」の上乗せを戻す`,
        effect: `＋${cap.excessDaily}人日`,
        detail: `土日などで既定より増やしている分が合計 ${cap.excessDaily}人日 あります。これを既定値に戻すと、不足 ${shortage}人日 のうち ${gain}人日 が解消します。`,
        after: cap.excessDaily >= shortage ? 'これだけで不足は解消します。' : `まだ ${shortage - cap.excessDaily}人日 足りません。他の案と組み合わせてください。`,
        params: { dept: g.key },
      });
    }

    // A-2 有給の当月消化を減らす（翌月に回すだけなので痛みは小さい）
    const paidTotal = g.staff.reduce((n, s) => n + (parseInt(s.paidLeave) || 0), 0);
    if (paidTotal > 0) {
      const cut = Math.min(paidTotal, shortage);
      plans.push({
        id: 'paid-reduce', group: 'capacity', pain: 'small', gain: cut, shortage, dept: g.key,
        title: `${pfx}有給の当月消化を ${cut}日 減らす（翌月へ回す）`,
        effect: `＋${cut}人日`,
        detail: `設定した有給は必ず消化されるため、その分だけ出勤できる人が減ります。当月の消化目標を合計 ${cut}日 減らすと ${cut}人日 取り返せます（有給日数の多い人から減らします）。`,
        after: cut >= shortage ? 'これだけで不足は解消します。' : `まだ ${shortage - cut}人日 足りません。`,
        params: { dept: g.key, reduce: cut },
      });
    }

    // A-3 公休目標を減らす（痛みが大きいので下に置く）
    const cutDays = Math.ceil(shortage / Math.max(1, g.staff.length));
    plans.push({
      id: 'maxoff-reduce', group: 'capacity', pain: 'large', gain: cutDays * g.staff.length, shortage, dept: g.key,
      title: `${pfx}公休目標を全員 ${cutDays}日 減らす`,
      effect: `＋${cutDays * g.staff.length}人日`,
      detail: `${g.staff.length}人 × ${cutDays}日 ＝ ${cutDays * g.staff.length}人日 ぶん出勤できるようになります。休みが減るため、実施前に必ず現場と確認してください。`,
      after: '不足は解消しますが、スタッフの休みが減ります。',
      params: { dept: g.key, days: cutDays },
    });

    // A-4 必要人数（定数）そのものを1人減らす（影響が最大なので最後）
    const keys = getWorkShiftKeys().filter(k => ((g.reqs || {})[k] || 0) > 0);
    const solo = (typeof SOLO_SHIFT_KEYS !== 'undefined') ? new Set(SOLO_SHIFT_KEYS) : new Set();
    const target = keys.filter(k => !solo.has(k)).sort((a, b) => (g.reqs[b] || 0) - (g.reqs[a] || 0))[0];
    if (target) {
      plans.push({
        id: 'req-reduce', group: 'capacity', pain: 'large', gain: days, shortage, dept: g.key,
        title: `${pfx}「${shiftSym(target)}」の必要人数を1人減らす（${g.reqs[target]}人 → ${g.reqs[target] - 1}人）`,
        effect: `＋${days}人日`,
        detail: `毎日1人ずつ減るので ${days}人日 ぶん余裕ができます。営業に直結するため、他の案で足りないときの最後の手段です。`,
        after: '不足は解消しますが、日々の配置人数が減ります。',
        params: { dept: g.key, key: target },
      });
    }
  });

  // ── B. 人日は足りているのに残るエラーへの案 ──
  // リズム系・希望系は「ルールの強弱」を下げれば消える（人手は増減しない）。
  // 名前は VIOLATION_LABEL から引く（①の「ルールごとの強弱」・エラーの一覧と同じ名前。v268）
  const softenable = ['category-switch', 'bad-rest', 'long-rest', 'single-work', 'weekend-pref', 'rest-style', 'pair-rest', 'skill-short']
    .map(type => ({ type, label: getViolationLabel(type) }));
  softenable.forEach(r => {
    const n = cnt[r.type] || 0;
    if (!n) return;
    const lv = getRuleLevel(r.type);
    if (lv === 'off') return;
    const to = lv === 'must' ? 'should' : 'off';
    const eff = measureRelaxEffect(A => { A.settings.ruleLevels = A.settings.ruleLevels || {}; A.settings.ruleLevels[r.type] = to; });
    plans.push({
      id: 'rule-soften', group: 'rule', pain: 'small',
      gain: eff ? eff.gain : n, count: n, measured: eff,
      title: `「${r.label}」のルールを ${lv === 'must' ? '「できれば」に下げる' : 'OFF にする'}`,
      effect: eff ? relaxEffectText(eff) : `${n}件が対象`,
      detail: lv === 'must'
        // 🟡に下げても、そのルールのエラーは画面から消えない。優先順位が下がるだけ。
        // 以前は「件数が減るか警告扱いになります」と書いていたが、実測では
        // 減らないことが多く、設定を変えたのに何も起きないように見えていた。
        ? `${n}件出ています。「絶対」→「できれば」に下げても、${r.label}のエラー表示は消えません。`
          + `変わるのは優先順位だけで、他のルールを優先して並べ直せるようになります。`
          + `実測では、この変更だけでは件数が変わらないことが多いです。`
          + `確実に消したい場合は OFF にしてください。人手は増減しません。`
        : `${n}件出ています。OFF にすると、このルールは一切チェックしなくなります。人手は増減しません。`,
      after: eff && eff.gain <= 0 && !eff.lighter
        ? '※ いまの表では減りません。作り直すと並びが変わるため、結果は変わることがあります。'
        : '生成し直すと結果に反映されます。',
      params: { type: r.type, to },
    });
  });

  // 早遅バランス: 許容幅を広げれば消える。
  // ただし広げ続けると「早番多め／遅番多め」の設定そのものが効かなくなる。
  // 月の勤務が17〜21日程度なので、4日以上ずれを許すと比率の指定が無意味になる。
  // そのため3日までしか提案せず、それ以上は広げずに理由を知らせる。
  const BAL_TOL_MAX = 3;
  if (cnt['balance-diff']) {
    const tol = parseInt(AppState.settings.balanceTolerance) || 0;
    if (tol < BAL_TOL_MAX) {
      const eb = measureRelaxEffect(A => { A.settings.balanceTolerance = tol + 1; });
      plans.push({
        id: 'balance-tol', group: 'rule', pain: 'small',
        gain: eb ? eb.gain : cnt['balance-diff'], count: cnt['balance-diff'], measured: eb,
        title: `早遅バランスの許容幅を ${tol}日 → ${tol + 1}日 に広げる`,
        effect: eb ? relaxEffectText(eb) : `${cnt['balance-diff']}件が対象`,
        detail: `目標比率からのずれを ${tol + 1}日 まで許すようにします。`
              + (eb && eb.gain <= 0 && !eb.lighter
                 ? `ただし、いまの表のずれは1日広げただけでは収まりません。広げても件数は変わらない見込みです。`
                 : `出勤日数によっては比率がぴったりにならないため、1日広げるだけで消えることがよくあります。`),
        after: eb && eb.gain <= 0 && !eb.lighter
          ? '※ いまの表では減りません。ルールが緩むぶん他の並びが変わり、かえって増えることもあります。'
          : '生成し直すと結果に反映されます。',
        params: { to: tol + 1 },
      });
    } else {
      plans.push({
        id: 'balance-tol-max', group: 'rule', pain: 'large', gain: 0, count: cnt['balance-diff'], manual: true,
        title: `早遅バランスの許容幅は ${tol}日 です。これ以上は広げられません`,
        effect: `${cnt['balance-diff']}件は別の方法で対応してください`,
        detail: `許容幅を ${BAL_TOL_MAX}日 より広げると、「早番多め」「遅番多め」の設定そのものが効かなくなります。`
              + `月の勤務が17〜21日程度なので、4日以上のずれを許すと比率の指定が意味を持たなくなるためです。`
              + `対象の方の担当シフトを見直すか、早遅バランスを「早番のみ／遅番のみ（絶対）」にするか、`
              + `その方の早遅バランスを「指定なし（OFF）」にすることをご検討ください。`,
        after: '設定は変更されません（お知らせのみ）。',
        params: {},
      });
    }
  }

  // 連休が長すぎる: 上限日数を1日延ばす
  if (cnt['long-rest']) {
    const cur = getMaxOffRun();
    const er = measureRelaxEffect(A => { A.settings.maxConsecutiveOff = cur + 1; });
    plans.push({
      id: 'maxoffrun', group: 'rule', pain: 'small',
      gain: er ? er.gain : cnt['long-rest'], count: cnt['long-rest'], measured: er,
      title: `連休の上限を ${cur}日 → ${cur + 1}日 に延ばす`,
      effect: er ? relaxEffectText(er) : `${cnt['long-rest']}件が対象`,
      detail: `${cur + 1}連休までは許すようにします。`
            + (er && er.gain <= 0 && !er.lighter
               ? `ただし、いまの表の連休は1日延ばしただけでは収まりません。`
               : `人手が足りない月は連休が伸びやすいため、1日延ばすと消えることがあります。`),
      after: er && er.gain <= 0 && !er.lighter ? '※ いまの表では減りません。' : '生成し直すと結果に反映されます。',
      params: { to: cur + 1 },
    });
  }

  // 連勤の上限を1日延ばす（連勤超過だけでなく、連休や時間帯切替にも効くことがある）
  if (cnt['consecutive'] || cnt['long-rest'] || cnt['category-switch']) {
    const curC = parseInt(AppState.settings.maxConsecutive) || 0;
    // 6連勤以上はコンプライアンス違反なので、上限を6日以上にする案は出さない（5日まで）
    if (curC >= 1 && curC + 1 < COMPLIANCE_CONS_DAYS) {
      const ec = measureRelaxEffect(A => { A.settings.maxConsecutive = curC + 1; });
      if (!ec || ec.gain > 0 || ec.lighter) {
        plans.push({
          id: 'maxcons', group: 'rule', pain: 'mid',
          gain: ec ? ec.gain : (cnt['consecutive'] || 0), count: cnt['consecutive'] || 0, measured: ec,
          title: `連勤の上限を ${curC}日 → ${curC + 1}日 に延ばす`,
          effect: ec ? relaxEffectText(ec) : `${cnt['consecutive'] || 0}件が対象`,
          detail: `連続して働ける日数を1日増やします。休みの置き場所が自由になるため、`
                + `連勤超過だけでなく、連休の長さや時間帯の切替にも効くことがあります。`
                + `働く人の負担が増えるので、現場と相談してから使ってください。`,
          after: '生成し直すと結果に反映されます。',
          params: { to: curC + 1 },
        });
      }
    }
  }

  // スキル最低人数割れ: 最低ラインを1人下げる
  if (cnt['skill-late']) {
    (AppState.skills || []).forEach((sk, i) => {
      const base = (sk.req != null ? sk.req : sk.lateReq) || 0;
      const min  = (sk.min != null && sk.min >= 0) ? sk.min : base;
      if (min <= 0) return;
      plans.push({
        id: 'skill-min', group: 'rule', pain: 'mid', gain: cnt['skill-late'], count: cnt['skill-late'],
        title: `スキル「${sk.name}」の最低人数を ${min}人 → ${min - 1}人 に下げる`,
        effect: `${cnt['skill-late']}件が対象`,
        detail: `そのスキルを持つ人が足りない日があります。最低ラインを1人下げるか、③スタッフ管理でこのスキルを持つ人を増やしてください。`,
        after: '生成し直すと結果に反映されます。',
        params: { index: i, to: min - 1 },
      });
    });
  }

  // 希望休が公休目標より多い人 → その分だけ人日が減っている
  const over = [];
  AppState.staff.forEach(s => {
    let lockedPub = 0;
    for (let d = 1; d <= days; d++) {
      const rq = (AppState.requests[s.id]    || {})[d];
      const fx = (AppState.fixedShifts[s.id] || {})[d];
      if (isPublicOff(rq) || isPublicOff(fx)) lockedPub++;
    }
    if (lockedPub > (s.maxOff || 0)) over.push({ name: s.name, over: lockedPub - (s.maxOff || 0) });
  });
  if (over.length) {
    const total = over.reduce((n, o) => n + o.over, 0);
    plans.push({
      id: 'info-overreq', group: 'capacity', pain: 'mid', gain: total, manual: true,
      title: `希望休を入れすぎている人が ${over.length}人（合計 ${total}日ぶん）`,
      effect: `＋${total}人日`,
      detail: over.map(o => `${o.name}: 目標より +${o.over}日`).join(' / ') +
              `\n希望休は必ず尊重されるため、目標より多い分だけ出勤できる人が減ります。`,
      after: '④希望休入力で、該当スタッフの「休」を減らしてください（自動では変更しません）。',
      params: {},
    });
  }

  // 人日（人手）の案を先に出す。効果の単位が「人日」と「件」で違うため、
  // グループをまたいで効果の数字を比べない。
  const gOrder = { capacity: 0, rule: 1 };
  plans.sort((a, b) =>
    (gOrder[a.group] - gOrder[b.group]) ||
    (RELAX_PAIN_ORDER[a.pain] - RELAX_PAIN_ORDER[b.pain]) ||
    (b.gain - a.gain));
  // 効き目が実測できたものを上に、効かないと分かったものを下に並べる。
  // 「押しても何も起きない案」が先頭に並ぶと、直し方が分からなくなるため。
  plans.sort((a, b) => {
    const ga = (a.measured ? a.measured.gain : null), gb = (b.measured ? b.measured.gain : null);
    const ra = (ga === null) ? 1 : (ga > 0 ? 0 : 2);   // 0=効く 1=未測定 2=効かない
    const rb = (gb === null) ? 1 : (gb > 0 ? 0 : 2);
    if (ra !== rb) return ra - rb;
    if (a.group !== b.group) return a.group === 'capacity' ? -1 : 1;
    return (gb || 0) - (ga || 0);
  });
  return plans;
}

/* ===========================================
   理論下限の判定（ステップ1）
   「エラー0件が数学的に可能か」を生成する前に判定する。
   人日の総量だけでなく、日ごと・役割ごと・スキルごとに
   「その日、担当できる人が足りているか」まで調べるため、
   「日曜に責任者ができる人が全員休み希望」のような穴も見つかる。
   ここで挙がるものは配置をどう変えても消せない＝避けられないエラー。
   =========================================== */

// その日、そのスタッフが取れる状態を返す
//   'off'      … 休みで確定（希望休・固定の休み）
//   'training' … 研修で確定（出勤だが定数には数えない）
//   'fixed:キー' … その役割で確定
//   'free'     … 自由（担当シフトの中から選べる）
function staffDayState(s, d) {
  // B1: 🔒を先に読む。④の希望がある日を表で直して🔒にしたときは🔒の値（表・生成と同じ）
  const rq = (AppState.requests[s.id] || {})[d];
  const fx = (typeof getFixedShiftAt === 'function') ? getFixedShiftAt(s.id, d) : null;
  if (!fx && rq && isOff(rq)) return 'off';
  if (fx && isOff(fx))      return 'off';
  if (fx && isTraining(fx)) return 'training';
  if (fx)                   return 'fixed:' + fx;
  return 'free';
}

/**
 * その日、各役割（シフト）に入れる人（v267。作る前の見込みと、できることごとの余り・不足の表で同じ数え方）。
 *  ・休み・研修の日は入れない。🔒・希望で決まった出勤の日は、そのシフトにだけ数える（担当外でも）
 *  ・空いている日は担当シフトに数える。日ごとに要るスキル（v264）を持たないシフトには入れない
 * cap: 役割 → 入れる人数 / fixedIn: 役割 → 決まって入っている人数 / freeCount: 空いていて入れる人の数 /
 * who: 入れる人と、その日入れる役割（1人は1日に1つ）
 */
function dayRoleAvail(g, d, shiftKeys) {
  const cap = {}, fixedIn = {}, who = [];
  let freeCount = 0;
  shiftKeys.forEach(k => { cap[k] = 0; fixedIn[k] = 0; });
  g.staff.forEach(s => {
    const st = staffDayState(s, d);
    if (st === 'off' || st === 'training') return;
    if (st.indexOf('fixed:') === 0) {
      const k = st.slice(6);
      if (cap[k] != null) { cap[k]++; fixedIn[k]++; who.push({ s, keys: [k], fixed: true }); }
      return;
    }
    const ks = (s.allowedShifts || []).filter(k => cap[k] != null && hasDaySkill(s, k, d));
    ks.forEach(k => { cap[k]++; });
    if (ks.length) { freeCount++; who.push({ s, keys: ks, fixed: false }); }
  });
  return { cap, fixedIn, freeCount, who };
}
/** その日、スキル sk の時間帯に入れる保有者の数（店全体。休み・研修の日を除き、決まった出勤はそのシフトで見る） */
function daySkillHave(groups, sk, d, shiftKeys) {
  const inBand = _skillInBand(sk);
  let have = 0;
  groups.forEach(g => g.staff.forEach(s => {
    if (!(s.skills || []).includes(sk.name)) return;
    const st = staffDayState(s, d);
    if (st === 'off') return;
    // 希望・🔒で決まっている出勤は、検査（checkViolations）と同じく、その時間帯の人数に数えるシフトなら数える（v271: 研修・人数に数えない
    // シフトは、生成と同じく数えない。v267〜v270 は検査に合わせて数えていた）
    if (st !== 'free') { if (inBand(getFixedShiftAt(s.id, d))) have++; return; }
    if ((s.allowedShifts || []).some(k => shiftKeys.includes(k) && inBand(k))) have++;
  }));
  return have;
}
/**
 * スキルの人数に数える、その時間帯のシフトか（検査 checkViolations・生成と同じ: 人数に数える・研修でないシフトで、
 * 早番は早番の仲間、遅番は遅番の仲間）。v271: 研修・人数に数えないシフトは数えない（前は検査に合わせて数えていた）
 */
function _skillInBand(sk) {
  const early = (sk.target || 'late') === 'early';
  return k => !!k && isSkillCountShift(k) && (early ? isEarlyCategory(k) : isLate(k));
}
/**
 * 研修・人数に数えないシフトの保有者を数えていないことの一言（v271。検査の文・作る前の見込みで同じ言い方）。
 * cnt: シフト → 保有者の数。verb: 「入っている」（表）／「決まっている」（希望・🔒）。無ければ ''
 */
function skillNotCountedText(cnt, verb) {
  const ks = Object.keys(cnt || {});
  if (!ks.length) return '';
  return `${ks.map(k => `${isTraining(k) ? '研修' : '人数に数えないシフト'}（「${shiftSym(k)}」）`).join('・')}に${verb}${ks.reduce((a, k) => a + cnt[k], 0)}人は数えていません`;
}
/** その日、スキル sk の時間帯の研修・人数に数えないシフトに、希望・🔒で決まっている保有者（シフト → 人数。v271） */
function skillNotCountedFixed(sk, d) {
  const early = (sk.target || 'late') === 'early';
  const cnt = {};
  (AppState.staff || []).forEach(s => {
    if (!(s.skills || []).includes(sk.name)) return;
    const k = getFixedShiftAt(s.id, d);
    if (!k || !isWork(k) || isSkillCountShift(k) || !(early ? isEarlyCategory(k) : isLate(k))) return;
    cnt[k] = (cnt[k] || 0) + 1;
  });
  return cnt;
}
/**
 * その時間帯の枠に、保有者を最大何人まで置けるか（店全体。部門ごとの枠に置ける人数を足す）。
 * 最低ライン（min）に届かないときだけ、直し方の案（options。maxSkillInBand）を全部の部門から集める
 * （v267 の直し: 届いている日も案を探していて、人が多く必要人数がとても大きい月で見込みが何倍も遅くなっていた）
 */
function daySkillSlotMax(groups, sk, bandKeys, d, min) {
  let max = 0;
  groups.forEach(g => { max += maxSkillInBand(g, sk, bandKeys, d, false).max; });
  const options = [];
  if (min != null && max < min) groups.forEach(g => { options.push(...maxSkillInBand(g, sk, bandKeys, d, true).options); });
  return { max, options };
}
/**
 * その日、指定した時間帯（早番帯/遅番帯）の枠に、スキル保有者を最大何人置けるかを数える。
 * 枠は役割ごとに必要人数ぶんあり、1人は1枠まで。出勤希望・固定で確定している人は
 * その枠を先に埋める。小さな二部マッチング（人 ≦ 数十、役割 ≦ 数個）なので素朴な増加路法（_fillSlots）で十分。
 * options（wantOptions のとき）: 保有者でない人の希望・固定が枠を塞いでいるとき、その人を同じ時間帯の空いている役割へ
 * 移す（alt）か、外す（alt: null）と、置ける保有者が何人増えるか（gain）。決まっている保有者でない人を全員について数え、
 * 増える案だけを返す（同じ役に必要より多く決まっていれば、1人抜けても枠は空かない）。移し先は、担当していて、まだ枠が空いていて、
 * その日に要るスキル（日ごとに要るスキル）を持っている役割だけ。どの案を出すかは、作る前の見込みが数え直して決める（_lbResolveFixes）
 */
// keyOf（v276。無ければ今までどおり）: まだ役割が決まっていない保有者 s が役割 k に入れるか。作る前の見込みで、月の初めに
// 前の月の続きで問題なく入れない保有者を外して数えるときに使う
function maxSkillInBand(g, sk, bandKeys, d, wantOptions, keyOf) {
  const need = {}, fixedCnt = {};   // 役割 → 必要人数・希望/固定で決まっている人数
  const pinned = [];                // その日、役割が確定している保有者でない人
  bandKeys.forEach(k => { need[k] = getDayReq(g.reqs, g.dailyReqs || {}, k, d); fixedCnt[k] = 0; });

  const pool = [];                  // まだ役割が決まっていない保有者
  let fixedHolders = 0;             // すでに枠が確定している保有者（この人数はそのまま数える）
  const inBand = _skillInBand(sk);
  g.staff.forEach(s => {
    const st = staffDayState(s, d);
    if (st === 'off') return;
    const has = (s.skills || []).includes(sk.name);
    if (st !== 'free') {
      const k = getFixedShiftAt(s.id, d);
      // 枠の無いシフト（研修・人数に数えないシフト）や別の時間帯に決まっている人。v271 から、研修・人数に数えないシフトの保有者は
      // 検査・生成と同じく数えない（inBand が外す。v267〜v270 は数えていた）
      if (need[k] == null) { if (has && inBand(k)) fixedHolders++; return; }
      fixedCnt[k]++;
      if (has) fixedHolders++;
      else pinned.push({ staff: s, key: k });
      return;
    }
    if (has) pool.push(s);
  });

  // 増加路法で「保有者を何人まで枠に入れられるか」を求める（v267 の直し: 前は入れる役割が少ない人から順に当てはめていて、
  // P が遅責か遅・Q が遅責か遅総務（遅総務は0人）の日に、P を遅責へ入れて Q が入れず、2人入れるのに1人と数えていた）
  const who = pool.map(s => ({ keys: bandKeys.filter(k => (s.allowedShifts || []).includes(k) && (!keyOf || keyOf(s, k))) }));
  const count = (cnt) => _fillSlots(who, bandKeys.map(k => [k, Math.max(0, need[k] - cnt[k])]));
  const max = fixedHolders + count(fixedCnt);
  const options = [];
  if (!wantOptions || !pinned.length) return { max, options };
  // 保有者でない人を全員外しても増えなければ、1人だけ外す・移す案でも増えない（数えずに終わる）
  const none = Object.assign({}, fixedCnt);
  pinned.forEach(p => { none[p.key]--; });
  if (fixedHolders + count(none) <= max) return { max, options };
  const tryOpt = (p, alt) => {
    const cnt = Object.assign({}, fixedCnt);
    cnt[p.key]--;
    if (alt) cnt[alt]++;
    const gain = fixedHolders + count(cnt) - max;
    if (gain > 0) options.push({ id: p.staff.id, name: p.staff.name, key: p.key, alt: alt || null, gain, day: d });
  };
  pinned.forEach(p => {
    bandKeys.filter(k => k !== p.key && (p.staff.allowedShifts || []).includes(k) && need[k] - fixedCnt[k] > 0 && hasDaySkill(p.staff, k, d))
      .forEach(alt => tryOpt(p, alt));
    tryOpt(p, null);
  });
  return { max, options };
}

/**
 * 日ごとの人数の余裕（生成前チェック 3-1①）。計算はせず、希望・固定・担当できるシフトだけで数える。
 *   全体・早番帯・遅番帯: 出られる人数 − 必要人数。0 なら、出られる人は全員その日（その時間帯）に出勤になる。
 *   スキル: その時間帯に入れる保有者の人数 − 目標人数（最低ラインを下回ると必ずエラー）。店全体で数え、最初の部門の行にだけ出す
 *   （skillsAll。表・見込みと同じ数え方。v267）。
 * 休み・有給・半休の希望、休みの🔒固定、研修の日は「出られない」に数える。
 * v278: 1日（月の最初の日）だけ、前の月の続きで問題なく入れない人を外す（下の ms1。作る前の見込み v276 と同じ決まり）。
 * @returns {Array<{label, days: Array<{day, total, early, late, skills}>}>}
 *   total/early/late: { avail, need, margin, ids, excl?, soft? }（ids は出られる人。余裕0の日に「必ず出勤」の人として出す。
 *     excl: 1日に外した人 [{ id, why: 'le'|'cons', p, cap, L }]。soft: 数えているが、入ると「遅→早（休みなし）」（できれば）になる人）
 *   skills: [{ name, band, avail, need, min, margin, ids, excl?, soft? }]
 */
function analyzeDayMargins() {
  const days = getDaysInMonth(AppState.settings.targetMonth);
  const out = [];
  if (!AppState.staff.length || !days) return out;
  const shiftKeys = getWorkShiftKeys().filter(k => {
    const t = AppState.shiftTypes.find(x => x.key === k);
    return t && !t.isTraining;
  });
  const inBand = (k, band) => band === 'early' ? isEarlyCategory(k) : isLate(k);
  const groups = getDepartmentGroups(AppState.staff);
  // スキルは、できることごとの表・作る前の見込み（daySkillHave）と同じ数え方（v267 の直し）: 店全体（社員とキャストを合わせる）で、
  // 希望・🔒でその時間帯のシフトに決まっている保有者は、検査と同じく、人数に数える・研修でないシフトのときだけ数える（v271。生成と同じ）。
  // 部門が2つでも、スキルは最初の部門の行にだけ出す（同じ数を2回出さない）
  // v278: 月の最初の日（1日）だけ、前の月の続きで「問題なく入れない」人を出られる人から外す。決まりは作る前の見込み（v276）の
  // _lbMsPeople と同じ（新しい決まりは作らない）: 前の月の最後の日が遅番の仲間の人（キャストは数えない。「遅→早の禁止」が入で、
  // 「遅→早（休みなし）」が「絶対」のとき）は早番の仲間に入れない、前の月からの連勤がその人の連勤の上限（5日まで）に届いている人は
  // 何にも入れない。決まった出勤（希望・🔒）の人と、「遅→早（休みなし）」が「できれば」の人は今までどおり数える（「できれば」の人は
  // soft に出す。見込みがお知らせにしているのと同じ）。2日目からは、前の日に休むかどうかで変わるので外さない（v276 の区間の数え方は
  // 見込みのほうにある）。見込みの excused（連勤超過をもう数えている人）は、ここでは使わない（その日の人数の目安なので、数え重ねがない）
  const ms1 = {};
  if (days >= 1) groups.forEach(g => _lbMsPeople(g, shiftKeys, days, new Set()).forEach(P => {
    if (P.st[1] !== 0) return;
    const cons = _lbMsConsBlocked(P, 1);
    const le = !cons && P.leMust, leSoft = !cons && P.le && !P.leMust;
    if (cons || le || leSoft) ms1[P.s.id] = { cons, le, leSoft, p: P.p, cap: P.capRaw, L: P.L };
  }));
  // 外した人・「できれば」の人の印（理由の文は画面のほうで作る）
  const msMark = (id) => { const m = ms1[id]; return { id, why: m.cons ? 'cons' : 'le', p: m.p, cap: m.cap, L: m.L }; };
  const skillHolders = (sk, d, info) => {
    const fixedIn = _skillInBand(sk), band = (sk.target || 'late') === 'early' ? 'early' : 'late';
    return AppState.staff.filter(s => {
      if (!(s.skills || []).includes(sk.name)) return false;
      const st = staffDayState(s, d);
      if (st === 'off') return false;
      if (st !== 'free') return fixedIn(getFixedShiftAt(s.id, d));
      if (!(s.allowedShifts || []).some(k => shiftKeys.includes(k) && inBand(k, band))) return false;
      const m = d === 1 && ms1[s.id];
      if (m && (m.cons || (m.le && band === 'early'))) { if (info) info.excl.push(msMark(s.id)); return false; }
      if (m && m.leSoft && band === 'early' && info) info.soft.push(msMark(s.id));
      return true;
    }).map(s => s.id);
  };
  groups.forEach((g, gi) => {
    const rows = [];
    for (let d = 1; d <= days; d++) {
      // その人がその日に入れるシフト（出られなければ空）
      const keysOf = (s) => {
        const st = staffDayState(s, d);
        if (st === 'off' || st === 'training') return [];
        if (st.indexOf('fixed:') === 0) { const k = st.slice(6); return shiftKeys.includes(k) ? [k] : []; }
        return (s.allowedShifts || []).filter(k => shiftKeys.includes(k));
      };
      // v278: 1日は、前の月の続きで問題なく入れないシフトを外す（ks0 は外す前）
      const ks0 = {}, ks = {};
      g.staff.forEach(s => {
        ks0[s.id] = keysOf(s);
        const m = d === 1 && staffDayState(s, d) === 'free' && ms1[s.id];
        ks[s.id] = !m ? ks0[s.id] : m.cons ? [] : m.le ? ks0[s.id].filter(k => !isEarlyCategory(k)) : ks0[s.id];
      });
      const count = (pred) => {
        const need = shiftKeys.filter(pred).reduce((a, k) => a + getDayReq(g.reqs, g.dailyReqs || {}, k, d), 0);
        const ids = g.staff.filter(s => ks[s.id].some(pred)).map(s => s.id);
        const c = { avail: ids.length, need, margin: ids.length - need, ids };
        if (d === 1) {
          // 外した人（外す前は入れた人）と、数えているが入ると「できれば」のエラーになる人（入れるのが早番の仲間だけ）
          const excl = g.staff.filter(s => ks0[s.id].some(pred) && !ks[s.id].some(pred)).map(s => msMark(s.id));
          const soft = g.staff.filter(s => { const m = ms1[s.id]; if (!m || !m.leSoft || !ks[s.id].some(pred)) return false;
            return ks[s.id].filter(pred).every(k => isEarlyCategory(k)); }).map(s => msMark(s.id));
          if (excl.length) c.excl = excl;
          if (soft.length) c.soft = soft;
        }
        return c;
      };
      const row = { day: d, total: count(() => true),
                    early: count(k => inBand(k, 'early')), late: count(k => inBand(k, 'late')), skills: [] };
      if (gi === 0) (AppState.skills || []).forEach(sk => {
        const { need, min } = getDaySkillReq(sk, d);
        if (!(need > 0) && !(min > 0)) return;
        const band = (sk.target || 'late') === 'early' ? 'early' : 'late';
        const info = { excl: [], soft: [] };
        const ids = skillHolders(sk, d, info);
        const c = { name: sk.name, band, avail: ids.length, need, min, margin: ids.length - need, ids };
        if (info.excl.length) c.excl = info.excl;
        if (info.soft.length) c.soft = info.soft;
        row.skills.push(c);
      });
      rows.push(row);
    }
    out.push({ label: g.label, days: rows, skillsAll: groups.length > 1 && gi === 0 });
  });
  return out;
}

// ── 月の初めの日に、前の月の続きで「問題なく入れない」人（v276。作る前の見込み） ──
// ・前の月の最後の日が遅番の仲間の人は、1日に早番の仲間へ入ると「遅→早（休みなし）」（検査と同じく、キャストは数えない。
//   「遅→早の禁止」が入で、ルールが OFF でないとき）。
// ・前の月からの連勤が、その人の連勤の上限（6連勤以上はコンプラ違反なので5日まで）に届いている人は、続けて出ると「連勤超過」。
// ・決まった出勤（希望・🔒）の人は今までどおり数える（その人のエラーは、別の理由で出ている）。連勤が上限を超えると分かって
//   いる人（excused: ④''・⑤・⑤b）は、連勤では止めない（その人の連勤超過は、もう数えているかもしれないため）。
// 見込みは作れる表より多く言ってはいけないので、分からない所は「入れる」側に倒して数える。
const _LB_MS_DAYS = 6;   // 前の月の続きが効くのは、上限（5日まで）を超えない範囲＝月の初めの6日まで
function _lbMsPeople(g, shiftKeys, days, excused) {
  const CD = (typeof COMPLIANCE_CONS_DAYS !== 'undefined') ? COMPLIANCE_CONS_DAYS : 6;
  const leLv = getRuleLevel('late-early');
  const leOn = !!AppState.settings.forbidLateEarly && leLv !== 'off';
  const B = Math.min(days, _LB_MS_DAYS);
  return g.staff.map(s => {
    const pe = getPrevMonthEnd(s);
    const p = pe.cons || 0;
    const capRaw = getMaxConsFor(s);
    const L = Math.min(capRaw, CD - 1);
    const le = leOn && p > 0 && getStaffDepartment(s) !== 'cast' && isLate(pe.lastShift);
    // 日の状態: -1 休み確定 / 1 出勤確定（🔒・出勤の希望・研修・半休）/ 0 空き。fixK は決まった役割（⑦ の数え方と同じ）
    const st = [0], fixK = [''];
    for (let d = 1; d <= B; d++) {
      const x = staffDayState(s, d);
      const rq = (AppState.fixedShifts[s.id] || {})[d] || (AppState.requests[s.id] || {})[d] || '';
      fixK[d] = '';
      if (typeof isHalfWork === 'function' && isHalfWork(rq)) st[d] = 1;
      else if (x === 'off') st[d] = -1;
      else if (x === 'training') st[d] = 1;
      else if (x.indexOf('fixed:') === 0) { const k = x.slice(6); if (isWork(k)) { st[d] = 1; fixK[d] = k; } else st[d] = -1; }
      else st[d] = 0;
    }
    const keysOn = [null];
    for (let d = 1; d <= B; d++) keysOn[d] = st[d] === 0 ? (s.allowedShifts || []).filter(k => shiftKeys.includes(k) && hasDaySkill(s, k, d)) : [];
    return { s, p, L, capRaw, le, leMust: le && leLv === 'must', consOn: p > 0 && !excused.has(s.id), st, fixK, keysOn };
  });
}
// 1日〜b日に、前の月からの連勤だけを考えて、空いている日に最大何日出られるか（usable(d): その日入れる枠があれば 1）。
// 月の中の連勤の上限は数えない（一度休めば、あとは何日でも出られるとする＝多めに数える）
function _lbMsDays(P, b, usable) {
  if (!P.consOn) { let n = 0; for (let d = 1; d <= b; d++) if (P.st[d] === 0) n += usable(d); return n; }
  const NEG = -1e9, L = P.L;
  let A = new Array(L + 1).fill(NEG), R = NEG;   // A[r]: 前の月から続く連勤の途中（r 日続いている） / R: 一度休んだあと
  A[Math.min(P.p, L)] = 0;
  for (let d = 1; d <= b; d++) {
    const nA = new Array(L + 1).fill(NEG), u = usable(d);
    let nR = NEG;
    const bestA = Math.max(...A);
    if (P.st[d] === -1) nR = Math.max(R, bestA);
    else if (P.st[d] === 1) {
      nR = R;
      // 決まった出勤だけで上限を超えるなら、そのエラーは別に数えているので、ここからは止めない
      for (let r = 0; r <= L; r++) if (A[r] > NEG) { if (r + 1 <= L) nA[r + 1] = Math.max(nA[r + 1], A[r]); else nR = Math.max(nR, A[r]); }
    } else {
      nR = Math.max(R, bestA, R > NEG ? R + u : NEG);
      for (let r = 0; r < L; r++) if (A[r] > NEG) nA[r + 1] = Math.max(nA[r + 1], A[r] + u);
    }
    A = nA; R = nR;
  }
  return Math.max(R, ...A);
}
// その人が d 日に、前の月の続きのせいで、決まっていない出勤をすると連勤超過になるか（d 日より前がすべて決まった出勤のときだけ）
function _lbMsConsBlocked(P, d) {
  if (!P.consOn || P.st[d] !== 0) return false;
  if (d === 1) return P.p >= P.L;
  for (let x = 1; x < d; x++) if (P.st[x] !== 1) return false;
  return P.p + d - 1 === P.L;   // 決まった出勤だけでもう超えているなら、そのエラーは別に数えている
}
// 人の名前の並べ方（8人まで）
function _lbMsNames(list) {
  return list.slice(0, 8).map(n => n + 'さん').join('・') + (list.length > 8 ? ` ほか${list.length - 8}人` : '');
}
// 問題なく入れない理由の文（人ごと）。b は数えた期間の最後の日
function _lbMsWhyText(ppl, b) {
  const le = ppl.filter(x => x.why === 'le').map(x => x.P.s.name);
  const parts = [];
  if (le.length) parts.push(`${_lbMsNames(le)}は前の月の最後の日が遅番なので、1日に早番に入ると「遅→早（休みなし）」になります`);
  // 連勤の人は、前の月からの連勤・上限・出られる日数が同じ人をまとめる
  const grp = new Map();
  ppl.filter(x => x.why === 'cons').forEach(({ P, max }) => {
    const lim = P.capRaw <= P.L ? `連勤の上限（${P.capRaw}日）を超えます` : '6連勤以上（コンプラ違反）になります';
    const key = `${P.p}|${lim}|${max == null ? '' : max}`;
    if (!grp.has(key)) grp.set(key, { p: P.p, lim, max, names: [] });
    grp.get(key).names.push(P.s.name);
  });
  grp.forEach(({ p, lim, max, names }) => {
    if (b === 1 || max == null) parts.push(`${_lbMsNames(names)}は前の月から${p}連勤なので、1日に出ると${lim}`);
    else parts.push(`${_lbMsNames(names)}は前の月から${p}連勤なので、1日〜${b}日に続けて出ると${lim}（1人あたり、問題なく出られるのは最大${max}日）`);
  });
  return parts.join('。');
}
/**
 * 部門 g の、月の初めの日の人数（役割・時間帯・その日の合計をまとめて）。1日〜b日（b は6日まで）の枠を、全員なら埋められるのに、
 * 問題なく入れる人だけでは埋められなければ返す（must: 「絶対」のエラーが最低1件。soft: 「遅→早（休みなし）」が「できれば」の人を
 * 外すと足りない＝お知らせ）。数え方は、人（出られる日数）→ 人×日（1日1つ）→ 日×枠（必要人数から決まって入っている人を引いた数）の
 * 最大流。出られる日数は前の月からの連勤だけを考え、どの日に出るかまでは見ない（多めに数える）。
 */
function _lbMonthStartGroup(g, shiftKeys, days, dayReq, ppl) {
  const B = Math.min(days, _LB_MS_DAYS);
  const rem = [null], fixedCnt = [null];
  for (let d = 1; d <= B; d++) {
    rem[d] = {}; fixedCnt[d] = {};
    shiftKeys.forEach(k => { fixedCnt[d][k] = 0; });
    ppl.forEach(P => { if (P.st[d] === 1 && P.fixK[d] && fixedCnt[d][P.fixK[d]] != null) fixedCnt[d][P.fixK[d]]++; });
    shiftKeys.forEach(k => { rem[d][k] = Math.max(0, dayReq(k, d) - fixedCnt[d][k]); });
  }
  const blockLE = (P, variant) => variant === 'must' ? P.leMust : variant === 'soft' ? P.le : false;
  const usableKeys = (P, d, variant) => P.keysOn[d].filter(k => rem[d][k] > 0 && !(d === 1 && blockLE(P, variant) && isEarlyCategory(k)));
  const flow = (b, variant) => {
    const slotId = {}; let n = 2;
    const pid = ppl.map(() => n++);
    const edges = [];
    ppl.forEach((P, i) => {
      const u = (d) => usableKeys(P, d, variant).length ? 1 : 0;
      const capP = variant === 'all' ? _lbMsDays(Object.assign({}, P, { consOn: false }), b, u) : _lbMsDays(P, b, u);
      if (!(capP > 0)) return;
      edges.push([0, pid[i], capP]);
      for (let d = 1; d <= b; d++) {
        const ks = usableKeys(P, d, variant);
        if (!ks.length) continue;
        const pd = n++;
        edges.push([pid[i], pd, 1]);
        ks.forEach(k => {
          const sk = d + '|' + k;
          if (slotId[sk] == null) { slotId[sk] = n++; edges.push([slotId[sk], 1, rem[d][k]]); }
          edges.push([pd, slotId[sk], 1]);
        });
      }
    });
    return _maxFlow(n, edges, 0, 1);
  };
  const out = {};
  for (let b = 1; b <= B; b++) {
    let need = 0;
    for (let d = 1; d <= b; d++) shiftKeys.forEach(k => { need += rem[d][k]; });
    if (!(need > 0)) continue;
    const all = flow(b, 'all');
    if (all < need) continue;   // 全員でも足りない日は、前からある理由（人員不足）の話
    if (!out.must) { const m = flow(b, 'must'); if (m < need) out.must = { b, need, have: m }; }
    if (!out.must && !out.soft) { const sf = flow(b, 'soft'); if (sf < need) out.soft = { b, need, have: sf }; }
    if (out.must) break;
  }
  const res = out.must || out.soft;
  if (!res) return null;
  const variant = out.must ? 'must' : 'soft';
  // 文: 1日だけなら、足りない役割（無ければ時間帯・その日の合計）と、問題なく入れない人。何日かにまたがるなら、その期間の合計
  const b = res.b;
  let item = null;
  if (b === 1) {
    // その枠に1日に入れる人（must・soft では、前の月からの連勤で1日に出られない人も外す）
    const cnt = (keys, v) => ppl.filter(P => usableKeys(P, 1, v).some(k => keys.includes(k))
      && (v === 'all' || _lbMsDays(P, 1, () => 1) > 0)).length;
    const fx = (keys) => keys.reduce((a, k) => a + Math.min(fixedCnt[1][k], dayReq(k, 1)), 0);
    const nd = (keys) => keys.reduce((a, k) => a + dayReq(k, 1), 0);
    const cands = shiftKeys.filter(k => rem[1][k] > 0).map(k => ({ keys: [k], label: `「${shiftSym(k)}」` }));
    const eK = shiftKeys.filter(k => isEarlyCategory(k) && rem[1][k] > 0), lK = shiftKeys.filter(k => isLate(k) && rem[1][k] > 0);
    if (eK.length > 1) cands.push({ keys: eK, label: '早番' });
    if (lK.length > 1) cands.push({ keys: lK, label: '遅番' });
    for (const c of cands) {
      const need1 = nd(c.keys), have1 = fx(c.keys) + Math.min(cnt(c.keys, variant), need1);
      if (have1 < need1 && fx(c.keys) + cnt(c.keys, 'all') >= need1) { item = Object.assign(c, { need: need1, have: have1 }); break; }
    }
    if (!item) { const keys = shiftKeys.filter(k => rem[1][k] > 0); item = { keys, label: null, need: nd(shiftKeys), have: fx(shiftKeys) + res.have }; }
  }
  // 問題なく入れない人（その期間・その枠に、全員なら入れるのに、問題なく入れる人では入れない人）
  const keysOf = item ? item.keys : shiftKeys;
  const who = [];
  ppl.forEach(P => {
    const allD = [], okD = [];
    for (let d = 1; d <= b; d++) {
      allD[d] = usableKeys(P, d, 'all').some(k => keysOf.includes(k)) ? 1 : 0;
      okD[d] = usableKeys(P, d, variant).some(k => keysOf.includes(k)) ? 1 : 0;
    }
    const allN = _lbMsDays(Object.assign({}, P, { consOn: false }), b, d => allD[d]);
    if (!allN) return;
    if (blockLE(P, variant) && allD[1] && !okD[1]) { who.push({ P, why: 'le' }); return; }
    const okN = _lbMsDays(P, b, d => okD[d]);
    if (okN < allN) who.push({ P, why: 'cons', max: b === 1 ? null : okN });
  });
  return Object.assign({ variant, item, who }, res);
}

/**
 * 避けられないエラーの下限を求める。
 * @param {{ noFix?:boolean }} [opts] noFix: スキルの枠の直し方（数え直して選ぶ案）を探さない。最低件数・理由の数は同じ
 * @returns {{ possible:boolean, minErrors:number, reasons:Array, capacity:Array }}
 */
function analyzeLowerBound(opts) {
  const days = getDaysInMonth(AppState.settings.targetMonth);
  const res = { possible: true, minErrors: 0, reasons: [], capacity: [] };
  if (!AppState.staff.length || !days) return res;

  const shiftKeys = getWorkShiftKeys().filter(k => {
    const t = AppState.shiftTypes.find(x => x.key === k);
    return t && !t.isTraining;
  });
  const groups = getDepartmentGroups(AppState.staff);
  const multi  = groups.length > 1;

  const msAll = [];       // v276: 月の初めの人（全部の部門。スキルは店全体で数えるため）
  let msCounted = false;  // v276: どこかの部門で、月の初めの不足を最低件数に足したか
  groups.forEach(g => {
    const pfx = multi ? `【${g.label}】` : '';
    const rStart = res.reasons.length;   // v276: この部門の理由はここから
    // C9: 必要人数は整数にそろえる（日別必要人数に 2.5 や 1e9 が入っていても崩れない。数が大きくても、
    // 下の数え方は人数ぶん繰り返さないので止まらない）
    const dayReq = (k, d) => { const n = Math.ceil(Number(getDayReq(g.reqs, g.dailyReqs || {}, k, d))); return Number.isFinite(n) && n > 0 ? n : 0; };
    let dayShort = 0;    // 日別に確定する不足の合計（人日。検証用の understaffMin に使う）
    // C9: 最低件数は、画面と同じく人員不足を「1日・1種類で1件」と数える（人日のまま足していたため、
    // 実際に作れる表より多く出ていた。不足の人数（人日）は理由の文に残す）
    let dayCnt = 0;      // 日ごとの人員不足の件数の下限の合計
    // 連勤超過は画面では「1回の連勤につき1件」と数える（何日超えても1件）。
    //   固定・出勤希望で確定した長い連勤 … その区間の数（区間は必ず別々。確定なので足す）
    //   休みが足りない・置き方の矛盾     … 部門で最低1件。休むと人員不足になり、休まないと連勤超過・公休不足に
    //                                      なるので、人員不足の件数と大きいほうだけを数える（C9。1人1件足すと、
    //                                      同じ出られない日を人員不足と二重に数えていた）
    const consFixed = {}, consNeed = {};
    let slotShort = 0;   // スキルの枠不足（1日・1スキルで1件。C9）
    const singleShort = [0], needOf = [0];   // 日ごとの不足（人日。下の 6連勤を避ける区間の下限で使う）
    const singleCnt = [0];                   // 日ごとの人員不足の件数の下限（C9）
    // 区間 [a,b]・役割 keys で sh 人日足りないとき、人員不足は最低何件か（1日・1種類で1件。1件は、その日のその役割の
    // 必要人数ぶんまでしか不足を引き受けられないので、必要人数の大きい組から数える）
    const cntPairs = (keys, a, b, sh) => {
      if (!(sh > 0)) return 0;
      const arr = [];
      for (let d = a; d <= b; d++) keys.forEach(k => { const n = dayReq(k, d); if (n > 0) arr.push(n); });
      arr.sort((x, y) => y - x);
      let c = 0, s2 = 0;
      for (const n of arr) { if (s2 >= sh) break; s2 += n; c++; }
      return c;
    };

    for (let d = 1; d <= days; d++) {
      // その日、各役割に入れる人を数える（v267: できることごとの余り・不足の表と同じ関数）
      const { cap, fixedIn, freeCount } = dayRoleAvail(g, d, shiftKeys);

      // ① 役割ごとの不足（その役割を担当できる人がその日足りない）
      let roleShort = 0;
      const forcedK = [];   // その日、必ず人員不足になる役割（C9: 件数の下限に使う）
      shiftKeys.forEach(k => {
        const need = dayReq(k, d);
        if (need > 0 && cap[k] < need) {
          roleShort += (need - cap[k]);
          forcedK.push(k);
          const dsk = daySkillsFor(k, d);   // 日ごとに要るスキル（v264）で絞っている日は、それも書く
          res.reasons.push({
            kind: 'role', day: d, role: k, need, have: cap[k],
            text: `${pfx}${d}日: 「${shiftSym(k)}」が ${need}人 必要ですが、その日入れる人は ${cap[k]}人 しかいません（不足 ${need - cap[k]}人）`
                + (dsk ? `。この日の「${shiftSym(k)}」は${dsk.map(n => `「${n}」`).join('')}${dsk.length > 1 ? 'のどれか' : ''}を持つ人だけです` : ''),
          });
        }
      });

      // ② その日の総人数（役割ごとには足りていても、合計で足りないことがある）
      let needAll = 0, fixedAll = 0;
      shiftKeys.forEach(k => { needAll += dayReq(k, d); fixedAll += fixedIn[k]; });
      const availAll = freeCount + fixedAll;
      let totalShort = 0;
      if (needAll > availAll) {
        totalShort = needAll - availAll;
        res.reasons.push({
          kind: 'day', day: d, need: needAll, have: availAll,
          text: `${pfx}${d}日: 合計 ${needAll}人 必要ですが、その日出勤できる人は ${availAll}人 しかいません（不足 ${totalShort}人）`,
        });
      }
      dayShort += Math.max(roleShort, totalShort);
      singleShort[d] = Math.max(roleShort, totalShort); needOf[d] = needAll;
      // C9: その日の人員不足の件数の下限。必ず足りない役割はそれぞれ1件。足りない人日がそれらの必要人数より多ければ、
      // ほかの役割（必要人数の大きい順）も不足になる
      {
        const ts = singleShort[d];
        let c = forcedK.length, rem = ts - forcedK.reduce((a, k) => a + dayReq(k, d), 0);
        if (rem > 0) {
          const rest = shiftKeys.filter(k => !forcedK.includes(k)).map(k => dayReq(k, d)).filter(n => n > 0).sort((x, y) => y - x);
          for (const n of rest) { if (rem <= 0) break; rem -= n; c++; }
        }
        singleCnt[d] = ts > 0 ? Math.max(1, c) : 0;
        dayCnt += singleCnt[d];
      }

      // ③ スキルの最低ライン・③' スキルの「枠」不足。v267: 検査（checkViolations）と同じく店全体で数える
      //    （社員とキャストが別の部門のとき、部門ごとに数えていたため、キャストにスキルを持つ人がいない月に
      //    「キャストの◯◯が毎日0人」と出ていた）。最初の部門を数えるときに、全部の部門をまとめて1回だけ数える
      if (g === groups[0]) (AppState.skills || []).forEach(sk => {
        const { min } = getDaySkillReq(sk, d);
        if (!(min > 0)) return;
        const early = (sk.target || 'late') === 'early';
        const have = daySkillHave(groups, sk, d, shiftKeys);
        // 研修・人数に数えないシフトに決まっている保有者は数えない（v271）。そのことを文に添える（なぜ少ないかが分かるように）
        const ncNote = () => { const t = skillNotCountedText(skillNotCountedFixed(sk, d), '決まっている'); return t ? `（${t}）` : ''; };
        if (have < min) {
          res.reasons.push({
            kind: 'skill', day: d, skill: sk.name, need: min, have,
            text: `${d}日: スキル「${sk.name}」は最低 ${min}人 必要ですが、その日入れる保有者は ${have}人 です${ncNote()}`,
          });
        }
        // ③' スキルの「枠」不足（人はいるのに、入れる枠が無いケース）
        //    ③は「その日出勤できる保有者が何人いるか」しか見ていない。
        //    保有者がたくさんいても、その時間帯の枠が保有者の入れない役割
        //    （例: 早番総務＝保有者ゼロ）や、保有者でない人の出勤希望で
        //    埋まっていると、枠が足りずに必ずエラーになる。
        //    そこで「その時間帯の枠に、保有者を最大何人まで置けるか」を数える（部門ごとの枠に置ける人数を足す）。
        const bandKeys = shiftKeys.filter(k => (early ? isEarlyCategory(k) : isLate(k)));
        if (!bandKeys.length) return;
        const r = daySkillSlotMax(groups, sk, bandKeys, d, _lbQuick ? null : min);
        if (r.max >= min) return;
        slotShort += 1;   // C9: 1日・1スキルで1件（画面と同じ数え方）
        // 直し方（だれの希望・固定をどう変えるか）とボタンは、見込みを数え終えてから、案を1つずつ当てて数え直して決める
        // （_lbResolveFixes）。文（text）には直し方を入れない（画面は text と fix を並べて出すので、同じ文が2回出ていた）
        res.reasons.push({
          kind: 'skill-slot', day: d, skill: sk.name, need: min, have: r.max,
          fix: `「${sk.name}」を持つ人を増やすか、${early ? '早番' : '遅番'}帯の必要人数を見直してください`, act: null,
          text: `${d}日: スキル「${sk.name}」は最低 ${min}人 必要ですが、${early ? '早番' : '遅番'}の枠に置けるのは最大 ${r.max}人 です${ncNote()}。`,
          _opts: r.options.length ? r.options : null,
        });
      });

      // ④ 副店長カバレッジ（2人以上いる場合のみのルール）
      const vms = g.staff.filter(s => s.positionType === 'viceManager');
      if (vms.length >= 2) {
        const can = vms.filter(s => { const st = staffDayState(s, d); return st !== 'off' && st !== 'training'; }).length;
        if (can === 0) {
          res.reasons.push({
            kind: 'vice', day: d,
            text: `${pfx}${d}日: 副店長が全員休み（希望休・固定）のため、副店長不在が避けられません`,
          });
        }
      }
    }

    // ④' 必要人数のルールと、手入力の食い違い
    //     ルールで「この日は2人」と決めているのに、日別必要人数に別の数が
    //     直接入っていると、手入力が優先されてルールが効かない。
    //     日付の入れ違い（12日と18日など）がここで見つかる。
    if (!multi || g === groups[0]) {
      const rules = (AppState.settings.reqRules || []).filter(r => r && r.enabled !== false);
      if (rules.length) {
        const store = AppState.dailyRequirements || {};
        for (let d = 1; d <= days; d++) {
          rules.forEach(r => {
            if (!dayMatchesRule(r, d)) return;
            const manual = (store[r.key] || {})[d];
            if (manual == null || manual === parseInt(r.to)) return;
            res.reasons.push({
              kind: 'rule-conflict', day: d, fix: `日別必要人数の ${d}日「${shiftSym(r.key)}」を ${manual}人 → ${r.to}人 に戻すか、ルールの方を直してください`,
              act: { type: 'dailyReq', key: r.key, day: d, to: parseInt(r.to),
                     label: `${d}日「${shiftSym(r.key)}」を ${r.to}人 に直す` },
              text: `${d}日: ルール「${r.name || shiftSym(r.key) + ' ' + r.to + '人'}」では「${shiftSym(r.key)}」が ${r.to}人 のはずですが、`
                  + `日別必要人数に ${manual}人 と直接入っていて、そちらが優先されています`,
            });
          });
        }
        // ルールに当てはまらない日に、手入力だけで増やしている場合も知らせる
        // （入れ違いの片割れ。12日に入れて18日に入れ忘れた、など）
        // 毎月同じお知らせが何行も並ぶと煩わしいので、1行にまとめる。
        const extra = [], extraAct = [];
        Object.keys(store).forEach(k => {
          Object.keys(store[k] || {}).forEach(ds => {
            const d = parseInt(ds); if (!(d >= 1 && d <= days)) return;
            const base = (g.reqs || {})[k] || 0;
            const val = store[k][d];
            if (val <= base) return;                       // 減らす方は意図的なことが多いので触れない
            const sameKeyRules = rules.filter(r => r.key === k);
            if (!sameKeyRules.length) return;              // その役割にルールが無ければ対象外
            if (sameKeyRules.some(r => dayMatchesRule(r, d))) return;  // ルール通りの日ならOK
            extra.push(`${d}日「${shiftSym(k)}」${val}人`);
            extraAct.push({ key: k, day: d });
          });
        });
        if (extra.length) {
          res.reasons.push({
            kind: 'rule-extra', soft: true, extras: extraAct,
            fix: 'トレーニング用などで意図して増やしているならこのままで問題ありません。日付の入れ違いであれば、ルールに合う日に入れ直してください',
            text: `ルールに当てはまらない増員が ${extra.length}か所 あります： ${extra.join('・')}`,
          });
        }
      }
    }

    // ④a 生成しなくても分かるエラーを、まとめて先に出す
    //     出勤希望と固定シフトは「必ずそうなる」ので、それだけで矛盾が
    //     見つかるものは、生成する前に全部知らせる。
    {
      const confirmOf = (s, d) => {            // その日「確実にこうなる」と決まっている中身
        const fx = (typeof getFixedShiftAt === 'function') ? getFixedShiftAt(s.id, d) : null;
        return fx || (AppState.requests[s.id] || {})[d] || '';
      };
      const solo = (typeof SOLO_SHIFT_KEYS !== 'undefined') ? new Set(SOLO_SHIFT_KEYS) : new Set();

      // (1) 担当できないシフトの希望（必ず「担当外シフト」エラーになる）
      g.staff.forEach(s => {
        for (let d = 1; d <= days; d++) {
          const v = confirmOf(s, d);
          if (!v || !isWork(v) || isTraining(v)) continue;
          if ((s.allowedShifts || []).includes(v)) continue;
          res.reasons.push({
            kind: 'req-role', day: d, staffId: s.id,
            fix: `${s.name}さんの担当シフトに「${shiftSym(v)}」を足すか、${d}日の希望を別のシフトに変えてください`,
            text: `${pfx}${d}日: ${s.name}さんに「${shiftSym(v)}」の希望が入っていますが、この方の担当シフトに「${shiftSym(v)}」がありません`,
          });
        }
      });

      // (1') 日ごとに要るスキル（v264）を持たない人の希望・固定（必ず「日ごとに要るスキル」のエラーになる）
      g.staff.forEach(s => {
        for (let d = 1; d <= days; d++) {
          const v = confirmOf(s, d);
          if (!v || !isWork(v) || hasDaySkill(s, v, d)) continue;
          const dsk = daySkillsFor(v, d);
          const skTxt = `${dsk.map(n => `「${n}」`).join('')}${dsk.length > 1 ? 'のどれか' : ''}`;
          res.reasons.push({
            kind: 'req-day-skill', day: d, staffId: s.id, role: v,
            fix: `${s.name}さんの${d}日の希望・固定を別のシフトに変えるか、その日の「${shiftSym(v)}」に要るスキルを見直してください`,
            text: `${pfx}${d}日: ${s.name}さんに「${shiftSym(v)}」の希望・固定が入っていますが、この日の「${shiftSym(v)}」は${skTxt}を持つ人だけです`,
          });
        }
      });

      // (2) その日の人数より多く出勤希望が入っている（必ず定数オーバーになる）
      const workKeys = shiftKeys.slice();
      for (let d = 1; d <= days; d++) {
        workKeys.forEach(k => {
          if (solo.has(k)) return;            // 1人だけの役割は下の (3) で扱う
          const need = getDayReq(g.reqs, g.dailyReqs || {}, k, d);
          const who = g.staff.filter(s => confirmOf(s, d) === k);
          if (who.length <= need) return;
          const over = who.length - need;
          res.reasons.push({
            kind: 'req-over', day: d,
            fix: need === 0
              ? `${d}日の「${shiftSym(k)}」は0人の設定です。希望を別のシフトに変えるか、必要人数を ${who.length}人 にしてください`
              : `${d}日の「${shiftSym(k)}」の必要人数を ${who.length}人 にするか、${over}人ぶんの希望を別のシフトに変えてください`,
            text: `${pfx}${d}日: 「${shiftSym(k)}」は ${need}人 の設定ですが、${who.map(x => x.name).join('・')} の ${who.length}人 に希望が入っています（${over}人 多い）`,
          });
        });
      }

      // (3) 責任者など「1人だけ」の役割が重なっている
      for (let d = 1; d <= days; d++) {
        workKeys.filter(k => solo.has(k)).forEach(k => {
          const who = g.staff.filter(s => confirmOf(s, d) === k);
          const need = Math.max(1, getDayReq(g.reqs, g.dailyReqs || {}, k, d));
          if (who.length <= need) return;
          res.reasons.push({
            kind: 'req-solo', day: d,
            fix: `${who.slice(1).map(x => x.name).join('・')} さんの ${d}日 を別のシフトに変えてください`,
            text: `${pfx}${d}日: 「${shiftSym(k)}」は1人だけの役割ですが、${who.map(x => x.name).join('・')} の ${who.length}人 に希望が入っています`,
          });
        });
      }

      // (4) 遅番の翌日が早番（休みなしの遅→早）
      // 半休は検査と同じく出勤・早番として数える（「遅責 → 半休」も遅→早になる。数えていなかった）。
      // 前月末が遅番で、1日が早番（半休）の希望なら、それも遅→早になる。
      if (AppState.settings.forbidLateEarly !== false) {
        const wk = (x) => !!x && (isWork(x) || isHalfWork(x));
        const earlyish = (x) => isEarlyCategory(x) || isHalfWork(x);
        g.staff.forEach(s => {
          const pe = (typeof getPrevMonthEnd === 'function') ? getPrevMonthEnd(s) : {};
          const b1 = confirmOf(s, 1);
          if ((pe.cons || 0) >= 1 && pe.lastShift && isLate(pe.lastShift) && wk(b1) && earlyish(b1)) {
            res.reasons.push({
              kind: 'req-le', day: 0, staffId: s.id, cells: [1],
              fix: `1日を休みにするか、遅番に変えてください`,
              text: `${pfx}${s.name}さん: 前月末が遅番で、1日「${shiftSym(b1)}」なので、休みを挟まずに遅番→早番になります`,
            });
          }
          for (let d = 1; d < days; d++) {
            const a = confirmOf(s, d), b = confirmOf(s, d + 1);
            if (!wk(a) || !wk(b)) continue;
            if (isLate(a) && earlyish(b)) {
              res.reasons.push({
                kind: 'req-le', day: d, staffId: s.id, cells: [d, d + 1],
                fix: `${d}日か${d + 1}日のどちらかを休みにするか、時間帯を揃えてください`,
                text: `${pfx}${s.name}さん: ${d}日「${shiftSym(a)}」の翌日 ${d + 1}日「${shiftSym(b)}」で、休みを挟まずに遅番→${isTraining(b) ? '研修' : '早番'}になります`,
              });
            }
          }
        });
      }

      // (4b) 行事日に、対象の人が希望休を出している（🚨行事日の欠勤が確定）
      (AppState.events || []).forEach(ev => {
        if (!ev || !ev.day || ev.day < 1 || ev.day > days) return;
        (ev.staffIds || []).forEach(sid => {
          const s = g.staff.find(m => m.id === sid);
          if (!s) return;
          const v = confirmOf(s, ev.day);
          if (v && isOff(v)) {
            res.reasons.push({
              kind: 'event-req', day: ev.day, staffId: s.id,
              fix: `${s.name}さんの${ev.day}日の希望休を外すか、行事の対象から外してください`,
              text: `${pfx}${s.name}さん: ${ev.day}日は行事${ev.name ? `「${ev.name}」` : ''}の対象ですが、希望休（${shiftSym(v)}）が入っています`,
            });
          }
        });
      });

      // (4c) 夜勤の翌日に出勤の希望が入っている（🚨夜勤明けの出勤が確定）。翌日も夜勤なら続けてよい（v269。検査と同じ）
      g.staff.forEach(s => {
        for (let d = 1; d < days; d++) {
          const a = confirmOf(s, d), b = confirmOf(s, d + 1);
          if (!a || !b || !isWork(a) || !isWork(b)) continue;
          if (typeof isNight === 'function' && isNight(a) && !isNight(b)) {
            res.reasons.push({
              kind: 'req-night', day: d, staffId: s.id,
              fix: `${d + 1}日の希望を休みに変えてください（夜勤明けは休みが必須です）`,
              text: `${pfx}${s.name}さん: ${d}日「${shiftSym(a)}」は夜勤で、翌日 ${d + 1}日 に出勤の希望「${shiftSym(b)}」が入っています`,
            });
          }
        }
      });

      // (4d) 「遅→早は2連休必須」の人が、希望だけで 遅→休1日→早 になっている
      g.staff.forEach(s => {
        if (!s.needPairRest) return;
        for (let d = 2; d < days; d++) {
          const a = confirmOf(s, d - 1), m = confirmOf(s, d), b = confirmOf(s, d + 1);
          if (!a || !m || !b) continue;
          if (isWork(a) && isLate(a) && isOff(m) && isWork(b) && isEarlyCategory(b)) {
            res.reasons.push({
              kind: 'req-pair', day: d, staffId: s.id,
              fix: `${d - 1}日か${d + 1}日の希望を変えるか、${d}日の前後どちらかも休みにしてください`,
              text: `${pfx}${s.name}さん: ${d - 1}日「${shiftSym(a)}」→${d}日 休み→${d + 1}日「${shiftSym(b)}」が希望で確定しています。`
                  + `この方は「遅→早は2連休（個人ルール）」の人です（③の「遅→早は連休必須」）`,
            });
          }
        }
      });

      // (4e) 「土日休み（絶対）」の人が、土日に出勤の希望を出している
      g.staff.forEach(s => {
        if (s.weekendPref !== 'hard') return;
        if (getRuleLevel('weekend-pref') === 'off') return;
        for (let d = 1; d <= days; d++) {
          const w = getWeekday(AppState.settings.targetMonth, d);
          if (w !== 0 && w !== 6) continue;
          const v = confirmOf(s, d);
          if (v && isWork(v)) {
            res.reasons.push({
              kind: 'req-weekend', day: d, staffId: s.id,
              fix: `${d}日の希望を休みに変えるか、この方の「土日休み」を『なるべく』に下げてください`,
              text: `${pfx}${s.name}さん: ${d}日（${w === 0 ? '日' : '土'}曜）に出勤の希望「${shiftSym(v)}」がありますが、土日休みが『絶対』の設定です`,
            });
          }
        }
      });

      // (4h) 希望出勤が多すぎて、公休数を満たせない（🚨公休数不足が確定）
      g.staff.forEach(s => {
        if (getStaffDepartment(s) === 'cast') return;
        let wantWork = 0, wantOff = 0;
        for (let d = 1; d <= days; d++) {
          const v = confirmOf(s, d);
          if (!v) continue;
          if (isOff(v)) wantOff++; else if (isWork(v)) wantWork++;
        }
        const canWork = days - (s.maxOff || 0) - (parseInt(s.paidLeave) || 0);
        if (wantWork > canWork) {
          const over = wantWork - canWork;
          res.reasons.push({
            kind: 'req-offcount', staffId: s.id,
            fix: `出勤の希望を ${over}日ぶん減らすか、公休数・有給数の設定を見直してください`,
            text: `${pfx}${s.name}さん: 出勤の希望が ${wantWork}日 ありますが、`
                + `公休${s.maxOff || 0}日・有給${parseInt(s.paidLeave) || 0}日を引くと働けるのは ${canWork}日 までです（${over}日ぶん超過）`,
          });
        }
      });

      // (4f) 「休み方＝こまめに分散（絶対）」の人が、希望だけで4連勤以上になっている
      g.staff.forEach(s => {
        if (s.restStyle !== 'spread-hard') return;
        if (getRuleLevel('rest-style') === 'off') return;
        let run = 0, from = 0;
        for (let d = 1; d <= days + 1; d++) {
          const v = d <= days ? confirmOf(s, d) : '';
          if (v && isWork(v)) { if (!run) from = d; run++; continue; }
          if (run >= 4) {
            res.reasons.push({
              kind: 'req-spread', day: from, staffId: s.id,
              fix: `${from}日〜${from + run - 1}日 の希望出勤のうち1日を休みに変えてください`,
              text: `${pfx}${s.name}さん: ${from}日〜${from + run - 1}日 が希望で ${run}連勤に決まっています。`
                  + `この方は「こまめに分散（絶対）」の設定で、3連勤までです`,
            });
          }
          run = 0;
        }
      });

      // (4g) ルールを『絶対』『できれば』にしている場合、希望だけで確定してしまう並び。
      //      ルールを なるべく→絶対 に切り替えたときに、直しようのない違反が
      //      いきなり🚨として出てくるのを、生成前に知らせる。
      {
        const csOn = getRuleLevel('category-switch') !== 'off';
        const brOn = AppState.settings.penaltySingleOff !== false;
        g.staff.forEach(s => {
          for (let d = 1; d <= days; d++) {
            // 連勤中の時間帯切替（前日も翌日も出勤で、時間帯が変わる）
            if (csOn && d < days) {
              const a = confirmOf(s, d), b = confirmOf(s, d + 1);
              if (a && b && isWork(a) && isWork(b)) {
                const ca = getShiftCategory(a), cb = getShiftCategory(b);
                if (ca && cb && ca !== cb) {
                  res.reasons.push({
                    kind: 'req-switch', day: d, staffId: s.id, soft: getRuleLevel('category-switch') !== 'must',
                    fix: `${d}日か${d + 1}日の希望の時間帯を揃えるか、間に休みを入れてください`,
                    text: `${pfx}${s.name}さん: ${d}日「${shiftSym(a)}」→${d + 1}日「${shiftSym(b)}」が希望で確定しており、`
                        + `連勤の途中で時間帯が変わります（ルール「連勤中の時間帯切替」が有効）`,
                  });
                }
              }
            }
            // 遅→休1日→早
            if (brOn && d >= 2 && d < days) {
              const a = confirmOf(s, d - 1), m = confirmOf(s, d), b = confirmOf(s, d + 1);
              if (a && m && b && isWork(a) && isLate(a) && isOff(m) && isWork(b) && isEarlyCategory(b)) {
                res.reasons.push({
                  kind: 'req-badrest', day: d, staffId: s.id, soft: true,
                  fix: `${d}日の前後どちらかも休みにするか、${d - 1}日か${d + 1}日の時間帯を揃えてください`,
                  text: `${pfx}${s.name}さん: ${d - 1}日「${shiftSym(a)}」→${d}日 休み→${d + 1}日「${shiftSym(b)}」が希望で確定しており、`
                      + `遅→休→早になります`,
                });
              }
            }
          }
        });
      }

      // (5) 有給が消化しきれない
      g.staff.forEach(s => {
        if (getStaffDepartment(s) === 'cast') return;
        const want = parseInt(s.paidLeave) || 0;
        if (want <= 0) return;
        let already = 0, freeDays = 0;
        for (let d = 1; d <= days; d++) {
          const v = confirmOf(s, d);
          if (v === '有') { already++; continue; }
          if (!v) freeDays++;
        }
        // 公休目標＋有給が月の日数を超えていたら、どうやっても両方は取れない
        const off = parseInt(s.maxOff) || 0;
        if (off + want > days) {
          res.reasons.push({
            kind: 'paid-short', staffId: s.id,
            fix: `${s.name}さんの公休 ${off}日 か有給 ${want}日 を減らしてください（合わせて ${days}日 までです）`,
            text: `${pfx}${s.name}さん: 公休 ${off}日 ＋ 有給 ${want}日 ＝ ${off + want}日 で、月の日数 ${days}日 を超えています`,
          });
          return;
        }
        const need = want - already;
        if (need > freeDays) {
          res.reasons.push({
            kind: 'paid-short', staffId: s.id,
            fix: `${s.name}さんの有給日数を ${want - (need - freeDays)}日 に減らすか、希望休・固定を減らしてください`,
            text: `${pfx}${s.name}さん: 有給 ${want}日 の設定ですが、空いている日が ${freeDays}日 しかなく、${need - freeDays}日 ぶん消化できません`,
          });
        }
      });

      // (6) 特別日に副店長が別の予定になっている
      Object.keys(AppState.specialDays || {}).forEach(ds => {
        const d = parseInt(ds); if (!(d >= 1 && d <= days)) return;
        const kind = AppState.specialDays[ds];
        const want = kind === 'replacement' ? '遅責' : kind === 'renewal' ? '早責' : null;
        if (!want) return;
        const vms = g.staff.filter(s => s.positionType === 'viceManager');
        if (!vms.length) return;
        // v269: 同じ時間帯の「責任者として数える」シフト（②の印）に決まっていてもよい（検査と同じ）
        const alts = respLikeKeysFor(want);
        const ok = vms.some(s => { const v = confirmOf(s, d); return !v || v === want || alts.includes(v); });
        if (ok) return;
        const altText = alts.length ? `（または${alts.map(k => '「' + shiftSym(k) + '」').join('・')}）` : '';
        res.reasons.push({
          kind: 'special-req', day: d,
          fix: `副店長のどなたかの ${d}日 を「${shiftSym(want)}」${altText}にするか、空けてください`,
          text: `${pfx}${d}日(${kind === 'replacement' ? '入れ替え日' : '新装日'}): 副店長が全員、別の予定になっています`
              + `（${vms.map(s => s.name + 'さん=' + (shiftSym(confirmOf(s, d)) || '未定')).join('・')}）。この日は副店長が「${shiftSym(want)}」${altText}に入る決まりです`,
        });
      });
    }

    // ④'' 固定シフト・出勤希望だけで、すでに連勤上限を超えている人
    //     余の割り当てなどで出勤日を固定すると、続けすぎているのに
    //     生成するまで気づけなかった。確定している出勤だけを並べて数える。
    g.staff.forEach(s => {
      if (getStaffDepartment(s) === 'cast') return;
      const mc = Math.min(getMaxConsFor(s), COMPLIANCE_CONS_DAYS - 1);   // 6連勤以上はコンプラ違反
      if (!(mc >= 1)) return;
      const prev = (typeof getPrevMonthEnd === 'function') ? (getPrevMonthEnd(s).cons || 0) : 0;
      let run = 0, runStart = 0;
      const hit = [];
      for (let d = 1; d <= days + 1; d++) {
        // 「確実に出勤」と決まっている日だけを数える（休み希望・未定の日は連勤を切る）
        let working = false;
        if (d <= days) {
          const rq = (AppState.requests[s.id] || {})[d];
          const fx = (typeof getFixedShiftAt === 'function') ? getFixedShiftAt(s.id, d) : null;
          const v = fx || rq || '';
          // 半休も出勤として数える（検査の連勤と同じ。数えないと半休で連勤が切れていた）
          working = !!(v && (isWork(v) || isHalfWork(v)) && !isTraining(v));
        }
        if (working) { if (!run) runStart = d; run++; continue; }
        if (run) {
          const total = (runStart === 1) ? run + prev : run;   // 1日から続くなら前月末ぶんも足す
          if (total > mc) hit.push({ from: runStart, to: d - 1, total });
          run = 0;
        }
      }
      hit.forEach(h => {
        const extra = h.total - mc;
        consFixed[s.id] = (consFixed[s.id] || 0) + 1;
        res.reasons.push({
          kind: 'fixed-cons', staffId: s.id,
          fix: `${h.from}日〜${h.to}日 の固定・出勤希望のうち、${extra}日ぶんを外すか休みに変えてください`,
          text: `${pfx}${s.name}: ${h.from}日〜${h.to}日 が続けて出勤で確定しています`
              + (h.from === 1 && prev > 0 ? `（前月末の${prev}連勤と合わせて${h.total}連勤）` : `（${h.total}連勤）`)
              + `。連勤の上限は ${mc}日 なので、${extra}日ぶん超えます`,
        });
      });
    });

    // 人手に余りがある月は、誰かが「余」で休める。⑤・⑤b は休みの数を
    // 公休＋有給だけで数えていたため、余で休めば避けられる連勤まで
    // 「避けられません」と言っていた（実データ: Dさんが 余1日 で解消）。
    // 下限なので控えめに、余りの全部を1人ずつに使えるものとして数える。
    const cap = calcCapacity(g, days);
    const spare = Math.max(0, cap.surplus || 0);

    // ⑤ 連勤上限との矛盾（休みが少なすぎて、連勤上限を守れない人）
    //    連勤上限 c のとき、1人が働ける最大日数は days - floor(days / (c+1))。
    //    これを超える出勤日数が必要な人は、連勤超過か公休不足が必ず起きる。
    g.staff.forEach(s => {
      if (getStaffDepartment(s) === 'cast') return;
      const c = Math.min(getMaxConsFor(s), COMPLIANCE_CONS_DAYS - 1);
      if (!(c >= 1)) return;
      const maxWork = days - Math.floor(days / (c + 1));
      let paidN = 0, otherOffN = 0;
      for (let d = 1; d <= days; d++) {
        const st = staffDayState(s, d);
        if (st !== 'off') continue;
        const rq = (AppState.requests[s.id] || {})[d];
        const fx = (typeof getFixedShiftAt === 'function') ? getFixedShiftAt(s.id, d) : null;
        const off = fx || rq || '';   // B1: 🔒を先に読む（ここは staffDayState が 'off' の日だけ）
        if (off === '有') paidN++; else if (off && !isPublicOff(off)) otherOffN++;
      }
      const needPaid  = Math.max(paidN, parseInt(s.paidLeave) || 0);
      const workNeed  = days - (s.maxOff || 0) - needPaid - otherOffN - spare;
      if (workNeed > maxWork) {
        res.reasons.push({
          kind: 'cons', staffId: s.id, need: workNeed, have: maxWork,
          text: `${pfx}${s.name}: 出勤 ${workNeed}日 が必要ですが、連勤上限${c}日を守ると最大 ${maxWork}日 までしか働けません（${workNeed - maxWork}日ぶん矛盾）`,
        });
        consNeed[s.id] = 1;
      }
    });

    // ⑤b 希望休の「置き方」と連勤上限の矛盾。
    //    ⑤は休みの総数だけを見るため、希望休が2日ずつ固まって出されると見逃す。
    //    実データで、Dさんが希望休9日を2日ずつ4組で出したケースがあり、
    //    総数では足りているのに、空き期間が 5/4/6/5日 となって休みが3日必要、
    //    残り2日しか置けず、必ず5連勤が出る状態だった。生成前チェックは
    //    「問題なし」と言い、実際には10分かけても消えなかった。
    //    確定している休みで区切った空き期間ごとに、必要な休みの数を数える。
    g.staff.forEach(s => {
      if (getStaffDepartment(s) === 'cast') return;
      const c = Math.min(getMaxConsFor(s), COMPLIANCE_CONS_DAYS - 1);
      if (!(c >= 1)) return;
      const offAt = (d) => {
        // B1: 🔒を先に読む
        const fx = (typeof getFixedShiftAt === 'function') ? getFixedShiftAt(s.id, d) : null;
        if (fx) return isOff(fx);
        const rq = (AppState.requests[s.id] || {})[d];
        return !!(rq && isOff(rq));
      };
      let fixedOff = 0;
      for (let d = 1; d <= days; d++) if (offAt(d)) fixedOff++;
      const left = (s.maxOff || 0) + (parseInt(s.paidLeave) || 0) - fixedOff + spare;  // これから置ける休み（余を含む）
      if (left < 0) return;   // 休みの出しすぎは別の検査に任せる
      const segs = [];
      let run = Math.min(c, (getPrevMonthEnd(s).cons || 0));   // 前月末からの連勤を1つ目に足す
      for (let d = 1; d <= days; d++) {
        if (offAt(d)) { if (run > 0) segs.push(run); run = 0; }
        else run++;
      }
      if (run > 0) segs.push(run);
      let need = 0;
      segs.forEach(L => { if (L > c) need += Math.ceil((L - c) / (c + 1)); });
      if (need > left) {
        const gap = need - left;
        consNeed[s.id] = 1;
        res.reasons.push({
          kind: 'cons-place', staffId: s.id,
          fix: `2日続きの希望休のどれかを1日ずらして間隔を空けるか、希望休を ${gap}日 減らしてください`,
          text: `${pfx}${s.name}: 希望休の置き方から、連勤上限${c}日を守るには あと ${need}日 の休みが必要ですが、`
              + `置ける休みは ${left}日 しかありません。${gap}箇所で連勤超過が避けられません`,
        });
      }
    });

    // ⑥ 月全体の人日収支（従来のチェック。日別で見つからない不足を拾う）
    res.capacity.push({ label: g.label, required: cap.required, avail: cap.avail, surplus: cap.surplus });
    let monthShort = 0;
    if (cap.surplus < 0) {
      // C9: キャストの公休数は目安（エラーにしない）なので、キャストが公休を減らせば埋まる分は「必ずエラー」に数えず、
      // 「確認していただきたいこと」に回す（soft）
      const need = Math.ceil(cap.required), short = Math.ceil(-cap.surplus);
      const castOff = g.staff.filter(s => getStaffDepartment(s) === 'cast').reduce((a, s) => a + (parseInt(s.maxOff) || 0), 0);
      monthShort = Math.max(0, short - castOff);
      const castNote = castOff > 0 ? `キャストの公休数（合わせて ${castOff}日）は目安なので、キャストが公休を減らせば ${Math.min(short, castOff)}人日 まで埋まります` : '';
      res.reasons.push({
        kind: 'month', need, have: cap.avail, soft: monthShort === 0,
        text: `${pfx}月全体: 必要 ${need}人日 に対し、出せるのは ${cap.avail}人日 です（不足 ${short}人日）`
            + (cap.forcedExcess > 0 ? `。必要人日には、必要人数を超えて希望・固定で決まっている出勤 ${cap.forcedExcess}人日（${forcedExcessText(cap)}）を含みます` : '')
            + (castNote ? `。${castNote}` : ''),
      });
    }
    // ⑦ 6連勤（⛔）を避けると出られない日（v246）。日ごとの数え方は「その日出勤できる人」を、前月末からの連勤や
    //    🔒・出勤の希望で決まった連勤を考えずに数えていたため、月初などで少なく出ていた（見込み 12 → 生成の最小 15 など）。
    //    続いた日の区間 [a,b] ごとに、各人が6連勤を作らずに出られる最大の日数を数え（前月末の連勤・🔒や出勤の希望で
    //    決まった出勤・希望休を守る）、「必要な人日 − 出せる人日」を不足の下限にする。分からない所は出られる側に
    //    倒して数える（区間の前の日は、決まった出勤でなければ休みとみなす）ので、実際より多くは出ない。
    //    重ならない区間の不足は足し合わせられるので、日ごとの不足と区間の不足の組み合わせで一番大きいものを使う。
    //    v247: 同じ数え方を役割ごと（責任者など）にもする。役割ごとの不足は別々に数えられるので、役割ごとの下限の合計と、
    //    全体の下限の大きいほうを使う（責任者を担当できる人が少なく、何日分かをまとめると足りない月で少なく出ていた）。
    const dayCntDaily = dayCnt;   // v276: 日ごとに数えた人員不足の件数（区間の数え方で増えたかを、あとで見る）
    {
      const CD = (typeof COMPLIANCE_CONS_DAYS !== 'undefined') ? COMPLIANCE_CONS_DAYS : 6;
      const MAXRUN = CD - 1;
      // 人ごとの日の状態: -1 休み確定 / 1 出勤確定（🔒・出勤希望・研修・半休）/ 0 空き。fixK はその日に決まった役割
      const ppl = g.staff.map(s => {
        const st = [0], fixK = [''];
        for (let d = 1; d <= days; d++) {
          const x = staffDayState(s, d);
          // B1: 🔒を先に読む
          const rq = (AppState.fixedShifts[s.id] || {})[d] || (AppState.requests[s.id] || {})[d] || '';
          const half = typeof isHalfWork === 'function' && isHalfWork(rq);
          fixK[d] = '';
          if (half) st[d] = 1;
          else if (x === 'off') st[d] = -1;
          else if (x === 'training') st[d] = 1;
          // C9: 🔒のシフトがいまの種別に無い（削除した種別）なら、出勤には数えない（生成もその日は割り当てない）
          else if (x.indexOf('fixed:') === 0) { const k = x.slice(6); if (isWork(k)) { st[d] = 1; fixK[d] = k; } else st[d] = -1; }
          else st[d] = 0;
        }
        const prev = Math.min(MAXRUN, (typeof getPrevMonthEnd === 'function') ? (getPrevMonthEnd(s).cons || 0) : 0);
        const allowed = (s.allowedShifts || []).filter(k => shiftKeys.includes(k));
        return { s, st, fixK, prev, allowed };
      });
      // その人がその日、keys のどれかとして人数に数えられるか（1/0）
      const capOf = (P, d, keys) => {
        if (P.st[d] === -1) return 0;
        if (P.fixK[d]) return keys.includes(P.fixK[d]) ? 1 : 0;
        if (P.st[d] === 1) return 0;          // 研修・半休・役割の無い固定
        return P.allowed.some(k => keys.includes(k)) ? 1 : 0;
      };
      // W[a][b] = 区間 [a,b] で、全員が6連勤を作らずに keys として出られる最大の人日。区間の始まりごとに、日を進めながら数える。
      // 決まった出勤だけで6連勤になる人は、その区間の条件を外して数える（もともと⛔が避けられないため）
      const capTable = (keys) => {
        const W = [];
        for (let a = 1; a <= days; a++) W[a] = new Int32Array(days + 1);
        const NEG = -1000000;
        const dp = new Int32Array(MAXRUN + 1), nx = new Int32Array(MAXRUN + 1);
        ppl.forEach(P => {
          const c = new Int32Array(days + 1); let anyC = false;
          for (let d = 1; d <= days; d++) { c[d] = capOf(P, d, keys); if (c[d]) anyC = true; }
          if (!anyC) return;                    // この役割には一度も数えられない人
          for (let a = 1; a <= days; a++) {
            let r0 = 0;
            if (a === 1) r0 = P.prev;
            else { let d = a - 1; while (d >= 1 && P.st[d] === 1) { r0++; d--; } if (d === 0) r0 += P.prev; }
            let loose = r0 > MAXRUN, freeN = 0;
            dp.fill(NEG); if (!loose) dp[r0] = 0;
            const Wa = W[a];
            for (let b = a; b <= days; b++) {
              const cb = c[b]; freeN += (P.st[b] !== -1 ? cb : 0);
              if (!loose) {
                nx.fill(NEG);
                let mx = NEG;
                const canOff = P.st[b] !== 1, canOn = P.st[b] !== -1;
                for (let r = 0; r <= MAXRUN; r++) {
                  const v = dp[r]; if (v === NEG) continue;
                  if (canOff && v > nx[0]) nx[0] = v;
                  if (canOn && r < MAXRUN && v + cb > nx[r + 1]) nx[r + 1] = v + cb;
                }
                for (let r = 0; r <= MAXRUN; r++) { dp[r] = nx[r]; if (nx[r] > mx) mx = nx[r]; }
                if (mx === NEG) loose = true; else { Wa[b] += mx; continue; }
              }
              Wa[b] += freeN;
            }
          }
        });
        return W;
      };
      // 重ならない区間の不足を足して一番大きくなる組み合わせ。single[d] はその日だけの不足（ほかの数え方の日ごとの値）
      const bestOf = (need, W, single) => {
        const best = [0], from = [null];
        for (let t = 1; t <= days; t++) {
          best[t] = best[t - 1] + (single ? single[t] : 0); from[t] = null;
          let needSum = 0;
          for (let a = t; a >= 1; a--) {
            needSum += need[a];
            const sh = needSum - W[a][t];
            if (sh > 0 && best[a - 1] + sh > best[t]) { best[t] = best[a - 1] + sh; from[t] = { a, need: needSum, have: W[a][t], sh }; }
          }
        }
        const segs = [];
        for (let t = days; t >= 1;) { const f = from[t]; if (f) { segs.push(Object.assign({ b: t }, f)); t = f.a - 1; } else t--; }
        return { total: best[days], segs: segs.reverse() };
      };
      // C9: 同じ区間の選び方で、人員不足の件数（1日・1種類で1件）の下限を数える。single は日ごとの件数
      const bestCnt = (need, W, single, keys) => {
        const best = [0];
        for (let t = 1; t <= days; t++) {
          best[t] = best[t - 1] + (single ? single[t] : 0);
          let needSum = 0;
          for (let a = t; a >= 1; a--) {
            needSum += need[a];
            const sh = needSum - W[a][t];
            if (sh > 0) { const v = best[a - 1] + cntPairs(keys, a, t, sh); if (v > best[t]) best[t] = v; }
          }
        }
        return best[days];
      };
      // 全体
      const allW = capTable(shiftKeys);
      const allB = bestOf(needOf, allW, singleShort);
      const allCnt = bestCnt(needOf, allW, singleCnt, shiftKeys);
      // 役割ごと。役割を1つずつ数えると、早責と遅責を同じ2人しか担当できない月などで足りて見えるので、役割の組み合わせ
      // （1人は1日に1つの役割）ごとに数え、重ならない組み合わせの不足を足して一番大きくなる分け方を選ぶ
      const roleKeys = shiftKeys.filter(k => { for (let d = 1; d <= days; d++) if (dayReq(k, d) > 0) return true; return false; });
      const RK = roleKeys.slice(0, 10);   // 分け方は 2^10 まで（それより多い役割は数えない）
      const subB = {};
      // 数える組み合わせは、役割1つと2つまで（全部の役割をまとめたものは「全体」で数えている。3つ以上は時間がかかるため）
      const masks = [];
      for (let i = 0; i < RK.length; i++) { masks.push(1 << i); for (let j = i + 1; j < RK.length; j++) masks.push((1 << i) | (1 << j)); }
      for (const mask of masks) {
        const keys = RK.filter((_, i) => mask & (1 << i));
        const needK = [0]; let any = false;
        for (let d = 1; d <= days; d++) { needK[d] = keys.reduce((a, k) => a + dayReq(k, d), 0); if (needK[d] > 0) any = true; }
        if (!any) continue;
        const Wk = capTable(keys);
        const r = bestOf(needK, Wk, null);
        if (r.total > 0) subB[mask] = { keys, r, cnt: bestCnt(needK, Wk, null, keys) };
      }
      // 役割の分け方: part[m] = 役割の集まり m を重ならない組み合わせに分けたときの不足の合計の最大
      const part = [0], pick = [0], partC = [0];
      for (let m = 1; m < (1 << RK.length); m++) {
        part[m] = 0; pick[m] = 0; partC[m] = 0;
        for (let sub = m; sub > 0; sub = (sub - 1) & m) {
          const v = (subB[sub] ? subB[sub].r.total : 0) + part[m ^ sub];
          if (v > part[m]) { part[m] = v; pick[m] = sub; }
          const vc = (subB[sub] ? subB[sub].cnt : 0) + partC[m ^ sub];   // C9: 件数の分け方（役割が別なら件数も別）
          if (vc > partC[m]) partC[m] = vc;
        }
      }
      // C9: 件数の下限。日ごと・区間（全体）・役割の分け方のうち大きいもの
      dayCnt = Math.max(dayCnt, allCnt, partC[(1 << RK.length) - 1] || 0);
      const roleB = [];
      let roleSum = part[(1 << RK.length) - 1] || 0;
      for (let m = (1 << RK.length) - 1; m > 0 && pick[m];) { const sub = pick[m]; if (subB[sub]) roleB.push(subB[sub]); m ^= sub; }
      const useRole = roleSum > allB.total;
      const newShort = Math.max(allB.total, roleSum);
      if (newShort > dayShort) {
        // 区間の中で、連勤のために、出られる日より少なくしか出られない人
        // C9: 「（前月末からN連勤）」は、前月末の連勤が区間まで続いて届くとき（区間の前の日が全部決まった出勤で、
        // 区間の最初の日が休みと決まっていない）だけ付ける（届かない人にも付けていた）
        const whoOf = (keys, a, b) => {
          const out = [];
          ppl.forEach(P => {
            let freeN = 0; for (let d = a; d <= b; d++) freeN += capOf(P, d, keys);
            let r0 = 0, reach = a === 1;
            if (a === 1) r0 = P.prev;
            else { let d = a - 1; while (d >= 1 && P.st[d] === 1) { r0++; d--; } if (d === 0) { r0 += P.prev; reach = true; } }
            if (r0 > MAXRUN) return;
            const NEG = -1e9; let dp = new Array(MAXRUN + 1).fill(NEG); dp[r0] = 0;
            for (let d = a; d <= b; d++) {
              const nx = new Array(MAXRUN + 1).fill(NEG), c = capOf(P, d, keys);
              for (let r = 0; r <= MAXRUN; r++) {
                if (dp[r] === NEG) continue;
                if (P.st[d] !== 1) nx[0] = Math.max(nx[0], dp[r]);
                if (P.st[d] !== -1 && r + 1 <= MAXRUN) nx[r + 1] = Math.max(nx[r + 1], dp[r] + c);
              }
              dp = nx;
            }
            const m = Math.max(...dp);
            if (m > -1e8 && m < freeN) out.push(P.s.name + (P.prev && reach && P.st[a] !== -1 ? `（前月末から${P.prev}連勤）` : ''));
          });
          return out;
        };
        // C9: 連勤の上限を考えずに、担当できる人がこの区間に出られる人日（休みの希望・固定などだけで数える）。
        // これが出せる人日（6連勤を作らない数え方）と同じなら、不足は連勤と関係ないので「6連勤」とは書かない
        const freeOf = (keys, a, b) => { let n = 0; ppl.forEach(P => { for (let d = a; d <= b; d++) n += capOf(P, d, keys); }); return n; };
        const capText = (keys, f) => {
          const free = freeOf(keys, f.a, f.b);
          if (f.have >= free) return `この期間に出られるのは最大 ${f.have}人日 です`;
          if (free < f.need) return `この期間に出られるのは最大 ${free}人日で、6連勤（コンプラ違反）を作らずに出せるのは最大 ${f.have}人日 です`;
          return `6連勤（コンプラ違反）を作らずに出せるのは最大 ${f.have}人日 です`;
        };
        if (!useRole) {
          allB.segs.forEach(f => {
            let singles = 0; for (let d = f.a; d <= f.b; d++) singles += singleShort[d];
            if (f.sh <= singles) return;
            const who = whoOf(shiftKeys, f.a, f.b);
            res.reasons.push({
              kind: 'comp-days', from: f.a, to: f.b, need: f.need, have: f.have,
              text: `${pfx}${f.a}日〜${f.b}日: 合計 ${f.need}人日 必要ですが、${capText(shiftKeys, f)}`
                  + `（不足 ${f.sh}人。日ごとに数えると ${singles}人）。`
                  + (who.length ? `連勤のため出られない日がある人: ${who.slice(0, 8).join('・')}${who.length > 8 ? ` ほか${who.length - 8}人` : ''}` : ''),
            });
          });
        } else {
          roleB.forEach(({ keys, r }) => {
            const k = keys.join('・');
            r.segs.forEach(f => {
              // 日ごとの「役割の不足」（①）で同じ日に出している分より多いときだけ出す
              const one = f.a === f.b;
              if (one && keys.length === 1 && res.reasons.some(x => x.kind === 'role' && x.day === f.a && x.role === k)) return;
              res.reasons.push({
                kind: 'comp-days', from: f.a, to: f.b, role: k, need: f.need, have: f.have,
                text: `${pfx}${one ? f.a + '日' : f.a + '日〜' + f.b + '日'}の「${keys.map(shiftSym).join('・')}」: 合計 ${f.need}人日 必要ですが、${keys.length > 1 ? 'これらを' : '「' + shiftSym(k) + '」を'}担当できる人が`
                    + `${capText(keys, f)}（不足 ${f.sh}人）`
                    + (() => { const w = whoOf(keys, f.a, f.b); return w.length ? `。連勤のため出られない日がある人: ${w.slice(0, 8).join('・')}${w.length > 8 ? ` ほか${w.length - 8}人` : ''}` : ''; })(),
              });
            });
          });
        }
        dayShort = newShort;
      }
    }
    // 日別の不足と月全体の不足は重なりうるので、大きいほうを下限として採用する
    // C9: 件数は画面と同じ数え方。月全体の不足（人日）も、1日・1種類で1件として最低何件かに直す
    const monthCnt = cntPairs(shiftKeys, 1, days, monthShort);
    // 固定・出勤希望で確定した連勤超過は、その区間の数を足す（確定なので人員不足とは重ならない）
    const consFixedSum = Object.keys(consFixed).reduce((a, id) => a + consFixed[id], 0);
    // 休みが足りない・置き方の矛盾は、部門で最低1件。人員不足の件数と大きいほう（C9。休めば人員不足、休まなければ
    // 連勤超過か公休不足になり、同じ出られない日を二重に数えていた）
    const consNeedAny = Object.keys(consNeed).some(id => !consFixed[id]);
    res.understaffMin = (res.understaffMin || 0) + dayShort;   // 人員不足の人数（人日）の下限（日ごと・区間ごと。検証用。C9 で変えていない）
    res.minErrors += Math.max(dayCnt, monthCnt, consNeedAny ? 1 : 0) + consFixedSum + slotShort;

    // ⑧ 月の初めの日に、前の月の続きで問題なく入れない人（v276）。役割・時間帯・その日の合計は、全員なら足りるのに、問題なく
    //    入れる人だけでは足りなければ、最低1件（部門で1件まで。1人の長い連勤で何日分もの不足を埋められるため）。
    //    前の月の最後の日が遅番の人・前の月からの連勤が上限に届いている人は、前の見込みでは「その日入れる人」に数えていたため、
    //    「エラー0件で作れる」と言っていたのに、1日に「遅→早」か「連勤超過」か人員不足が必ず出る月があった。
    //    すでに数えた人員不足（区間の不足・月全体の不足）と同じエラーかもしれないときは、件数には足さず、理由だけを出す。
    {
      const excused = new Set(Object.keys(consFixed).concat(Object.keys(consNeed)));
      const ppl = _lbMsPeople(g, shiftKeys, days, excused);
      ppl.forEach(P => msAll.push(P));
      const r = _lbMonthStartGroup(g, shiftKeys, days, dayReq, ppl);
      if (r) {
        const span = r.b === 1 ? '1日' : `1日〜${r.b}日`;
        const why = _lbMsWhyText(r.who, r.b);
        const head = r.b === 1
          ? `${pfx}1日${r.item.label ? 'の' + r.item.label : ''}: ${r.item.label ? '' : '合計 '}${r.item.need}人 必要ですが、前の月からの続きを考えると、問題なく入れるのは ${r.item.have}人 です`
          : `${pfx}${span}: 合計 ${r.need}人日 必要ですが、前の月からの続きを考えると、問題なく出せるのは最大 ${r.have}人日 です`;
        const softNote = r.variant === 'soft' ? '。「遅→早（休みなし）」を「できれば」にしているので、必ず「絶対」のエラーになるわけではありません' : '';
        const covered = res.reasons.slice(rStart).some(x => x.kind === 'comp-days' && x.from <= r.b)
          || monthShort > 0 || dayCnt > dayCntDaily;
        res.reasons.push({
          kind: 'month-start', day: 1, to: r.b, need: r.b === 1 ? r.item.need : r.need, have: r.b === 1 ? r.item.have : r.have,
          soft: r.variant === 'soft',
          fix: `③スタッフ管理の「前月末の連勤日数（0＝月末は休み）」「前月末シフト（連勤1日以上で選択）」がまちがっていないか確かめてください。`
             + `合っていれば、${span}の必要人数（②の「日別必要人数（上書き設定）」）か、連勤の上限を見直してください`,
          text: head + (why ? `（${why}）` : '') + softNote,
        });
        if (r.variant === 'must' && !covered) { res.minErrors += 1; msCounted = true; }
      }
    }
  });

  // ⑧' 月の初めの日のスキルの最低ライン（v276。店全体。検査と同じ）。全員なら最低ラインに届くのに、問題なく入れる保有者だけでは
  //     届かない日。どこかの部門で月の初めの不足をもう足していれば、同じ人のエラーで埋まるかもしれないので、件数には足さない
  if (msAll.length && getRuleLevel('skill-late') !== 'off') {
    const pOf = new Map(msAll.map(P => [P.s.id, P]));
    const B = Math.min(days, _LB_MS_DAYS);
    let skillAdded = false;
    for (let d = 1; d <= B; d++) {
      (AppState.skills || []).forEach(sk => {
        const { min } = getDaySkillReq(sk, d);
        if (!(min > 0)) return;
        const early = (sk.target || 'late') === 'early';
        const bandKeys = shiftKeys.filter(k => (early ? isEarlyCategory(k) : isLate(k)));
        if (!bandKeys.length) return;
        if (res.reasons.some(x => (x.kind === 'skill' || x.kind === 'skill-slot') && x.day === d && x.skill === sk.name)) return;
        const okFor = (variant) => (s, k) => {
          const P = pOf.get(s.id);
          if (!P) return true;
          if (d === 1 && isEarlyCategory(k) && (variant === 'must' ? P.leMust : P.le)) return false;
          return !_lbMsConsBlocked(P, d);
        };
        const maxOf = (keyOf) => groups.reduce((a, g) => a + maxSkillInBand(g, sk, bandKeys, d, false, keyOf).max, 0);
        if (maxOf(null) < min) return;   // 全員でも届かない日は、前からある理由（スキルの枠）の話
        const mMax = maxOf(okFor('must'));
        const sMax = mMax < min ? mMax : maxOf(okFor('soft'));
        if (!(sMax < min)) return;
        const mustErr = mMax < min && getRuleLevel('skill-late') === 'must';
        // 問題なく入れない保有者（その時間帯のシフトを担当していて、その日空いている人）
        const who = [];
        msAll.forEach(P => {
          if (!(P.s.skills || []).includes(sk.name) || P.st[d] !== 0) return;
          if (!(P.s.allowedShifts || []).some(k => bandKeys.includes(k))) return;
          if (d === 1 && early && (mMax < min ? P.leMust : P.le)) who.push({ P, why: 'le' });
          else if (_lbMsConsBlocked(P, d)) who.push({ P, why: 'cons' });
        });
        const why = _lbMsWhyText(who, 1).replace(/1日に/g, `${d}日に`);
        const band = early ? '早番' : '遅番';
        res.reasons.push({
          kind: 'month-start-skill', day: d, skill: sk.name, need: min, have: mustErr || mMax < min ? mMax : sMax, soft: !mustErr,
          fix: `その日だけ最低ラインを下げる（②の「日別必要人数（上書き設定）」の「スキル：${sk.name}（${band}・最低ライン…）」の行の${d}日）か、`
             + `③スタッフ管理の「前月末の連勤日数（0＝月末は休み）」「前月末シフト（連勤1日以上で選択）」がまちがっていないか確かめてください。連勤の上限を見直す方法もあります`,
          text: `${d}日: ${band}の「${sk.name}」は最低 ${min}人 必要ですが、前の月からの続きを考えると、問題なく入れるのは ${mustErr || mMax < min ? mMax : sMax}人 です`
              + (why ? `（${why}）` : '')
              + (!mustErr ? (mMax < min ? '。「スキル不足」を「できれば」にしているので、必ず「絶対」のエラーになるわけではありません'
                                         : '。「遅→早（休みなし）」を「できれば」にしているので、必ず「絶対」のエラーになるわけではありません') : ''),
        });
        if (mustErr && !msCounted && !skillAdded) { res.minErrors += 1; skillAdded = true; }
      });
    }
  }

  // 上で件数に入れていない「必ずエラーになる」理由を、1つにつき1件として足す。
  // 画面には理由として出しているのに、最低エラー数には数えていなかったため、
  // 「最低1件」と出ているのに実際は3件避けられない、ということが起きていた。
  // skill は skill-slot が同じ日の不足を必ず数えているので足さない（二重になる）。
  // rule-conflict は設定の食い違いのお知らせで、エラーそのものではないので足さない。
  // 右側は、その理由が引き起こすエラーの種類。そのルールを「なし」にしている
  // 利用者もいる（副店長不在など）ので、なしのルールは数えない。
  const COUNT_ONE = {
    'vice': 'vicemanager-absent', 'req-role': 'role-mismatch', 'req-over': 'overstaff',
    'req-solo': 'resp-duplicate', 'req-le': 'late-early', 'event-req': 'event-absent',
    'req-night': 'night-after-work', 'req-pair': 'pair-rest', 'req-weekend': 'weekend-pref',
    'req-offcount': 'off-count', 'req-spread': 'rest-style', 'req-switch': 'category-switch',
    'paid-short': 'paid', 'special-req': 'special-day', 'req-day-skill': 'day-skill',
  };
  res.reasons = res.reasons.filter(r => !(COUNT_ONE[r.kind] && getRuleLevel(COUNT_ONE[r.kind]) === 'off'));
  res.reasons.forEach(r => { if (!r.soft && COUNT_ONE[r.kind]) res.minErrors += 1; });

  // soft は「お知らせ」なので、これだけなら『必ずエラーが出る』とは言わない
  res.possible = res.reasons.filter(r => !r.soft).length === 0;
  res.notes = res.reasons.filter(r => r.soft);
  res.reasons = res.reasons.filter(r => !r.soft);
  _lbResolveFixes(res, !!(opts && opts.noFix));   // noFix: 直し方のボタンを出さない所（最低件数・理由だけを使う所）は案を探さない
  return res;
}

// 作る前の見込みの、スキルの枠の直し方（v267 の直し）。案（maxSkillInBand の options）を1つずつ希望・🔒に当てて見込みを数え直し、
// 最低件数が減り、新しい理由（お知らせも）が出ない案だけを出す。その中で最低件数がいちばん減る案 → 同じなら「移す」（その人の
// 希望を消さない）を「外す」より先 → 同じなら id の順。どれも当てはまらなければ名指しもボタンもなし（文で案内だけ）。
// 前は置ける保有者の数だけで選んでいて、日ごとに要るスキルを持たない役へ移す・遅→早を作る・最低件数が減らない案を出していた。
let _lbQuick = false;          // 数え直している間（見込みの中から見込みを呼ぶ）は、案を探さない
// 1回の見込みで数え直す案の数の上限。数え直し1回の時間は人数にほぼ比例するので、人数で割る（12人で40回・30人で16回・
// 60人で8回・100人で4回。4回より少なくはしない）。超えた理由はボタンなし（文で案内だけ）
const _LB_TRY_BUDGET = 480;
// 時間でも打ち切る（数え直し1回の時間はパソコンの速さで何倍も違う。遅いパソコンで、手直しのたびに何秒も止まらないように）
const _LB_TRY_MS = 800;
// 前の見込みと同じ入力（表のマス・エラーの一覧・生成の控えのほか全部）なら、選んだ案を使い回す（「つぎにやること」は
// 表を描き直すたびに見込みを数えるので、手直しのたびに案を数え直さない）。見込みの最低件数・理由は毎回数える
let _lbFixMemo = null;
const _LB_MEMO_SKIP = new Set(['shifts', 'violations', 'generated', 'genBase', 'editLog', '_needsRegen']);
function _lbReasonKey(r) {
  return [r.kind, r.day == null ? '' : r.day, r.staffId || '', r.skill || '', r.role || '', r.from == null ? '' : r.from,
          r.to == null ? '' : r.to, (r.cells || []).join(',')].join('|');
}
function _lbResolveFixes(res, noFix) {
  const pend = res.reasons.filter(r => r._opts);
  pend.forEach(r => { r._optsList = r._opts; });
  res.reasons.forEach(r => { delete r._opts; });
  if (_lbQuick || noFix || !pend.length) { pend.forEach(r => { delete r._optsList; }); return; }
  const hasTable = !!(AppState.generated && Object.keys(AppState.shifts || {}).length);
  const inp = {};
  Object.keys(AppState).forEach(k => { if (!_LB_MEMO_SKIP.has(k)) inp[k] = AppState[k]; });
  const memoKey = JSON.stringify([hasTable, inp, res.minErrors, res.reasons.map(r => [_lbReasonKey(r), r._optsList || null]),
                                  (res.notes || []).map(_lbReasonKey)]);
  if (_lbFixMemo && _lbFixMemo.key === memoKey) {
    pend.forEach((r, i) => { const m = _lbFixMemo.fixes[i]; if (m) { r.fix = m.fix; r.act = m.act ? JSON.parse(JSON.stringify(m.act)) : null; } delete r._optsList; });
    return;
  }
  const maxTries = Math.max(4, Math.floor(_LB_TRY_BUDGET / Math.max(1, (AppState.staff || []).length)));
  const now = () => (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  const t0 = now();
  const baseKeys = new Set(res.reasons.concat(res.notes || []).map(_lbReasonKey));
  const byId = (a, b) => String(a).localeCompare(String(b), 'en', { numeric: true });
  const cache = new Map();
  let tries = 0;
  // 案をその人の希望・🔒に当てる（how: 当て方）。数え直したら、そのマスだけ元の値に戻す。
  // 覚えるのは当て方ごとの数え直しの結果（最低件数・新しい理由・その日のスキルごとの置ける保有者）。置ける保有者はスキルごとに引く
  // （v267 の直し: スキルを入れずに覚えていて、同じ日に足りない2つ目のスキルが1つ目の数を使い、「収まります」とまちがって出ていた）
  const evalOpt = (o, how) => {
    const key = `${o.id}|${o.day}|${how}|${o.alt || ''}`;
    if (cache.has(key)) return cache.get(key);
    if (tries >= maxTries || now() - t0 > _LB_TRY_MS) return null;
    tries++;
    const id = o.id, d = o.day;
    const hadRq = !!AppState.requests[id], hadFx = !!AppState.fixedShifts[id];
    const rq = AppState.requests[id] = AppState.requests[id] || {};
    const fx = AppState.fixedShifts[id] = AppState.fixedShifts[id] || {};
    const pr = Object.prototype.hasOwnProperty.call(rq, d) ? rq[d] : undefined;
    const pf = Object.prototype.hasOwnProperty.call(fx, d) ? fx[d] : undefined;
    let out = null;
    const allFx = AppState.fixedShifts;
    try {
      if (how === 'req-alt') rq[d] = o.alt;
      else if (how === 'req-del') delete rq[d];
      else if (how === 'fix-alt') fx[d] = o.alt;
      else if (how === 'fix-off') fx[d] = '休';
      else {
        // 表が無いときは「固定をすべて解除」をすすめるので、数え直すときも全部の固定を外す（その下の希望が効くようになる）
        AppState.fixedShifts = {};
        if (how === 'unfix-alt') rq[d] = o.alt; else if (rq[d] && isWork(rq[d])) delete rq[d];
      }
      _lbQuick = true;
      const a = analyzeLowerBound();
      const slotHave = {};   // その日のスキルの枠の理由（足りないまま残ったもの）の、置ける保有者の数
      a.reasons.forEach(x => { if (x.kind === 'skill-slot' && x.day === d) slotHave[x.skill] = x.have; });
      out = { drop: res.minErrors - a.minErrors, fresh: a.reasons.concat(a.notes || []).filter(x => !baseKeys.has(_lbReasonKey(x))).length,
              slotHave };
    } finally {
      _lbQuick = false;
      AppState.fixedShifts = allFx;
      if (pr === undefined) delete rq[d]; else rq[d] = pr;
      if (pf === undefined) delete fx[d]; else fx[d] = pf;
      if (!hadRq && !Object.keys(rq).length) delete AppState.requests[id];
      if (!hadFx && !Object.keys(fx).length) delete AppState.fixedShifts[id];
    }
    cache.set(key, out);
    return out;
  };
  // 選ぶ順（v267 の直し）: そのスキルの行が良くなる（置ける保有者が増える。足りるようになれば最低ラインの数）→ 「固定をすべて解除」は
  // ほかの案より後（ほかの人の固定まで外れるので、最低件数の下がり方にほかの人の分まで入る）→ 最低件数がいちばん下がる →
  // 「移す」を「外す」より先 → id の順。そのスキルの行が良くならない案は選ばない（ほかの固定が外れて最低件数だけが下がる案を、
  // 「置ける保有者が−1人増えます」と出していた）
  const allUnfix = (how) => how === 'unfix-alt' || how === 'unfix-del';
  const better = (c, b) => {
    if (c.rowHave !== b.rowHave) return c.rowHave > b.rowHave;
    if (allUnfix(c.how) !== allUnfix(b.how)) return !allUnfix(c.how);
    if (c.v.drop !== b.v.drop) return c.v.drop > b.v.drop;
    if (!!c.o.alt !== !!b.o.alt) return !!c.o.alt;
    return byId(c.o.id, b.o.id) < 0;
  };
  pend.forEach(r => {
    const d = r.day;
    let best = null;
    r._optsList.slice().sort((a, b) => (b.gain - a.gain) || ((b.alt ? 1 : 0) - (a.alt ? 1 : 0)) || byId(a.id, b.id)).forEach(o => {
      const locked = !!((AppState.fixedShifts[o.id] || {})[d]);
      const how = !locked ? (o.alt ? 'req-alt' : 'req-del') : (hasTable ? (o.alt ? 'fix-alt' : 'fix-off') : (o.alt ? 'unfix-alt' : 'unfix-del'));
      const v = evalOpt(o, how);
      if (!v || v.drop <= 0 || v.fresh > 0) return;
      const have = Object.prototype.hasOwnProperty.call(v.slotHave, r.skill) ? v.slotHave[r.skill] : null;   // null: 足りるようになった
      const rowHave = have == null ? r.need : have;
      if (rowHave <= r.have) return;
      const c = { o, how, locked, v, have, rowHave };
      if (!best || better(c, best)) best = c;
    });
    if (!best) return;   // 文は「…を持つ人を増やすか、…の必要人数を見直してください」のまま
    const { o, how, locked, have } = best;
    const after = have == null ? '収まります' : `、置ける保有者が${have - r.have}人増えます（まだ最低 ${r.need}人 には届きません）`;
    const k0 = shiftSym(o.key), k1 = o.alt ? shiftSym(o.alt) : '';
    if (locked) {
      const hasReq = !!((AppState.requests[o.id] || {})[d] && isWork(AppState.requests[o.id][d]));
      r.fix = `${o.name}さんの${d}日は「${k0}」に固定されているため、ボタンでは直せません。`
        + (how === 'fix-alt' ? `「シフト表」でこのマスを「${k1}」に直すと${after}`
          : how === 'fix-off' ? `「シフト表」でこのマスを「休」に直すと${after}`
          : `「シフト表」の「その他の操作」にある「固定をすべて解除」で固定を外`
            + (how === 'unfix-alt' ? `し、希望を「${k1}」にすると${after}` : (hasReq ? `し、この日の希望も外すと${after}` : `すと${after}`))
            + '。「固定をすべて解除」は、ほかの人の固定もすべて外します');
      r.act = null;
    } else if (o.alt) {
      r.fix = `${o.name}さんの${d}日の希望を「${k0}」から「${k1}」に変えると${after}`;
      r.act = { type: 'request', staffId: o.id, day: d, to: o.alt, label: `${o.name}さんの${d}日を「${k1}」に変える` };
    } else {
      r.fix = `${o.name}さんは「${r.skill}」を持っていないため、${d}日の希望「${k0}」がこの枠を塞いでいます。この希望を外すと${after}`;
      r.act = { type: 'request', staffId: o.id, day: d, to: '', label: `${o.name}さんの${d}日の希望「${k0}」を外す` };
    }
  });
  _lbFixMemo = { key: memoKey, fixes: pend.map(r => (r.act || r.fix) ? { fix: r.fix, act: r.act ? JSON.parse(JSON.stringify(r.act)) : null } : null) };
  pend.forEach(r => { delete r._optsList; });
}

/** 行のまとめ方: 名称から「早番」「遅番」を外して何か残れば、その言葉（早番責任者・遅番責任者 → 責任者）。残らなければ null */
function roleRowName(k) {
  const t = (typeof getShiftType === 'function') ? getShiftType(k) : null;
  const lab = String((t && t.label) || '').trim();
  if (!/早番|遅番/.test(lab)) return null;
  const r = lab.replace(/早番|遅番/g, '').replace(/[（(]\s*[）)]/g, '').trim();
  return r || null;
}
/**
 * その日の役の枠（[役, 人数]）に、入れる人（who。1人は1日に1つの役）を何人まで割り当てられるか（v267 の直し）。
 * 小さな二部グラフの最大マッチング（増加路法）。使う所:
 *  ・できることごとの表の「合わせて足りない日」。人数だけで比べると、ある役しかできない人が、ほかの役の枠を埋めたように数えていた
 *    （責任者の行に、責任者ではない「遅番責任者」のシフトがまとまった月など）
 *  ・作る前の見込みのスキルの枠（maxSkillInBand）。見込みは作れる表を超えてはいけない（少なく数えると「必ず起きる」と言ってしまう）
 * 役ごとの枠は、入れる人の数までで打ち切る（結果は同じ。必要人数がとても大きいと、枠を1つずつ並べて遅かった）。
 */
function _fillSlots(who, slotsSpec) {
  const slots = [];
  slotsSpec.forEach(([k, n]) => { const m = Math.min(n, who.length); for (let i = 0; i < m; i++) slots.push(k); });
  const owner = new Array(slots.length).fill(-1);
  const tryAssign = (p, seen) => {
    for (let j = 0; j < slots.length; j++) {
      if (seen[j] || !who[p].keys.includes(slots[j])) continue;
      seen[j] = true;
      if (owner[j] < 0 || tryAssign(owner[j], seen)) { owner[j] = p; return true; }
    }
    return false;
  };
  let n = 0;
  for (let p = 0; p < who.length && n < slots.length; p++) if (tryAssign(p, new Array(slots.length).fill(false))) n++;
  return n;
}
/**
 * 最大流（Dinic）。edges は [from, to, cap]。できることごとの表で、人（出られる日数）→ 人×日（1日1つ）→ 日×枠（必要人数）に
 * 何コマ流せるか（＝埋められる枠の数）を数える（v267 の直し）。頂点は多くても 30人×31日 ほど。
 */
function _maxFlow(n, edges, s, t) {
  const head = new Array(n).fill(-1), to = [], cap = [], nxt = [];
  const add = (u, v, c) => {
    to.push(v); cap.push(c); nxt.push(head[u]); head[u] = to.length - 1;
    to.push(u); cap.push(0); nxt.push(head[v]); head[v] = to.length - 1;
  };
  edges.forEach(([u, v, c]) => { if (c > 0) add(u, v, c); });
  const level = new Array(n), it = new Array(n);
  const bfs = () => {
    level.fill(-1); level[s] = 0;
    const q = [s];
    for (let i = 0; i < q.length; i++) {
      const u = q[i];
      for (let e = head[u]; e >= 0; e = nxt[e]) if (cap[e] > 0 && level[to[e]] < 0) { level[to[e]] = level[u] + 1; q.push(to[e]); }
    }
    return level[t] >= 0;
  };
  const dfs = (u, f) => {
    if (u === t) return f;
    for (; it[u] >= 0; it[u] = nxt[it[u]]) {
      const e = it[u], v = to[e];
      if (cap[e] > 0 && level[v] === level[u] + 1) {
        const d = dfs(v, Math.min(f, cap[e]));
        if (d > 0) { cap[e] -= d; cap[e ^ 1] += d; return d; }
      }
    }
    return 0;
  };
  let flow = 0;
  while (bfs()) {
    for (let i = 0; i < n; i++) it[i] = head[i];
    let f;
    while ((f = dfs(s, Infinity)) > 0) flow += f;
  }
  return flow;
}
/**
 * できることごとの余り・不足（v267）。行は設定から作る:
 *  ・役（シフト）ごと。名称から「早番」「遅番」を外すと同じになるもの（早番責任者・遅番責任者 → 責任者）は1行にまとめ、
 *    シフトごとの内訳（sub）を持つ。外すと何も残らないもの（早番・遅番）はまとめない。中の名前（key）では分けない
 *  ・部門ごと（社員・キャスト。合算の設定があれば全体1つ。検査・生成と同じ分け方）。先頭に「全体」の行（calcCapacity と同じ数）
 *  ・スキルごと（店全体。検査と同じ）。必要は最低ラインの合計、目標の合計も持つ
 * 数え方は作る前の見込みと同じ部品を使う: 1人ずつの出られる日数＝staffCapacity（全員を足すと calcCapacity の avail）、
 * その日入れる人＝dayRoleAvail（見込みの「役割の不足」と同じ）。
 * 6連勤を避けると出られない日（見込みの区間の数え方）は、ここでは数えない。
 * 行の余り・不足は、人を日と枠に割り当てて埋められる数（fill。_maxFlow）で決める: 埋まらない枠があれば 不足＝必要−fill、
 * 全部埋まれば 余り＝出られる−必要（0より小さければ0）。1人が埋める数は、その人の出られる日数（公休・有給の予定を引いたもの）を
 * 超えない。希望・🔒で決まっている出勤も、その中でだけ数え、超えた分（cut）は休み・有給を削って埋める日として不足に残す
 * （帯の「不足」と同じく、予定どおり休みと有給を取らせたときに足りるか）。出られるの合計から引くだけでは、ある日しか入れない人を何日ぶんにも数えたり、
 * だれも入れない日の枠を、ほかの日に余っている人で埋めたように数えたりした（v267 の直し）。全体の行は calcCapacity のまま。
 * スキルの行も同じ形の割り当て（保有者 → 保有者×日 → (部門, 日, シフト) の枠 → 日の最低ライン）。足りない日もこの形で数えるので、
 * 作る前の見込み（daySkillHave・daySkillSlotMax）の日に加えて、日ごとに要るスキルや必要人数0のシフトで入れない日も出る。
 * 希望・🔒で決まっている出勤のうち、どの人の日を枠を埋めるのに使ったことにするか（必要人数より多く決まっているとき）は、
 * 削る日に当たらない人から、同じなら出られる日数に余裕のある人から（同じなら id の順）。スタッフの並び順では変わらない。
 */
function roleCapacityTable() {
  const days = getDaysInMonth(AppState.settings.targetMonth);
  const res = { days, groups: [], skills: [] };
  if (!AppState.staff.length || !days) return res;
  const shiftKeys = getWorkShiftKeys().filter(k => { const t = AppState.shiftTypes.find(x => x.key === k); return t && !t.isTraining; });
  const groups = getDepartmentGroups(AppState.staff);
  const caps = {};
  AppState.staff.forEach(s => { caps[s.id] = staffCapacity(s, days); });
  const has = (set, id, d) => !!(set[id] && set[id].has(d));
  const mark = (set, id, d) => { (set[id] = set[id] || new Set()).add(d); };
  // その人の出られる日数のうち、この行に使える分＝この行の枠を埋めるのに使う決まった出勤（used。削る日を除く）＋空いている日に出られる日数。
  // 表の「出られる」は、これと「その行のどれかが必要で、その人が入れる日の数」（canDays）の小さいほう
  // （行の外のシフト・必要人数0の日・必要人数を超えて決まっている人の日は、出勤日を使ってしまうが行の必要には役立たない。v267 の直し）。
  const personAvail = (s, used) => {
    const c = caps[s.id];
    let n = Math.max(0, c.avail - Object.keys(c.fixedWork).length);
    Object.keys(c.fixedWork).forEach(d => { if (used(s.id, +d, c.fixedWork[d]) && !has(cutDays, s.id, +d)) n++; });
    return n;
  };
  // 割り当て（最大流）で使う、空いている日に出られる日数（決まっている出勤は先に枠へ入れるので、全部引く）
  const freeAvail = (s) => { const c = caps[s.id]; return Math.max(0, c.avail - Object.keys(c.fixedWork).length); };
  // 削る日がある人（多い順、同じなら id の順）。行の一言で「だれの希望・固定か」を出す
  const whoList = m => Object.keys(m).map(id => ({ id, name: ((AppState.staff.find(x => x.id === id)) || {}).name || '', n: m[id] }))
    .sort((a, b) => (b.n - a.n) || String(a.id).localeCompare(String(b.id), 'en', { numeric: true }));
  // 必要人数より多く決まっているとき、枠を埋めるのに使ったことにする順: 出られる日数に余裕のある人から、同じなら id の順
  // （v267 の直し: スタッフの並び順で、出られると「休み・有給を削った出勤」の一言が変わっていた）
  const spare = s => caps[s.id].avail - Object.keys(caps[s.id].fixedWork).length;
  const byRoom = list => list.slice().sort((a, b) => (spare(b) - spare(a)) || String(a.id).localeCompare(String(b.id), 'en', { numeric: true }));
  // 決まっている出勤のうち、枠を埋めるのに使う日。同じ日・同じシフトに必要人数より多く決まっていれば、必要人数ぶんだけ。
  // 使う順は、削る日（cutOf）に当たらない人を先に、同じなら出られる日数に余裕のある人から（cutOf が無ければ余裕の順だけ）
  const pickUsedFix = (x, cutOf) => {
    const usedFix = {};
    const order = byRoom(x.g.staff);
    for (let d = 1; d <= days; d++) shiftKeys.forEach(k => {
      const q = x.dayReq(k, d);
      if (!q) return;
      const fk = order.filter(s => caps[s.id].fixedWork[d] === k);
      (cutOf ? fk.filter(s => !cutOf(s.id, d)).concat(fk.filter(s => cutOf(s.id, d))) : fk)
        .slice(0, q).forEach(s => mark(usedFix, s.id, d));
    });
    return usedFix;
  };
  const gInfo = groups.map(g => {
    const dayReq = (k, d) => { const n = Math.ceil(Number(getDayReq(g.reqs, g.dailyReqs || {}, k, d))); return Number.isFinite(n) && n > 0 ? n : 0; };
    const av = [null];
    for (let d = 1; d <= days; d++) av[d] = dayRoleAvail(g, d, shiftKeys);
    return { g, dayReq, av, usedFix: null };
  });
  // 削る日（v267 の9回目）: 1人ずつ、希望・🔒で決まっている出勤（研修を除く）のうち、出られる日数（0より小さければ0）ぶんを残し、
  // 残りを、休み・有給を削らないと入れない日とする。残す順は ① 役の枠を埋める日（いまの並びで選んだ usedFix）② スキルの最低ラインを
  // 多く埋める日（下のスキルの行の、最低ラインを先に埋める人と同じ選び方: 同じ並び（byRoom）・同じ時間帯の判定。研修の日は数えない。
  // 目標だけの日は数えない）③ 日付の早い日。1人につき1回だけ決めて各行に配る。並び順・行の順にはよらない
  // （8回目までは、役の枠を埋める日とスキルの最低ラインを埋める日を同じ重さで日付の順に残していて、人員不足を防ぐ日を削ることがあった）
  const roleFill = {};
  gInfo.forEach(x => {
    x.usedFix = pickUsedFix(x, null);
    Object.keys(x.usedFix).forEach(id => x.usedFix[id].forEach(d => mark(roleFill, id, d)));
  });
  const skillFill = {};   // 人 → 日 → その日に最低ラインを先に埋めるスキルの数
  (AppState.skills || []).forEach(sk => {
    const inBand = _skillInBand(sk);
    const hOrder = byRoom(AppState.staff.filter(s => (s.skills || []).includes(sk.name)));
    for (let d = 1; d <= days; d++) {
      const { min } = getDaySkillReq(sk, d);
      if (!(min > 0)) continue;
      let fh = 0;
      hOrder.forEach(s => {
        const st = staffDayState(s, d);
        if (st === 'off' || st === 'free') return;
        if (!inBand(getFixedShiftAt(s.id, d))) return;
        if (fh < min && st !== 'training') { const m = (skillFill[s.id] = skillFill[s.id] || {}); m[d] = (m[d] || 0) + 1; }
        fh++;
      });
    }
  });
  const cutDays = {};
  AppState.staff.forEach(s => {
    const c = caps[s.id];
    const sf = d => (skillFill[s.id] && skillFill[s.id][d]) || 0;
    Object.keys(c.fixedWork).map(Number)
      .sort((a, b) => (+has(roleFill, s.id, b) - +has(roleFill, s.id, a)) || (sf(b) - sf(a)) || (a - b))
      .slice(Math.max(0, c.avail)).forEach(d => mark(cutDays, s.id, d));
  });
  // 削る日を決めたあとで、枠を埋める人を選び直す（削る日に当たらない人を先に）。削る人は、ほかの人が足りないときだけ数え、
  // その日は削る日として数える。選び直しても、だれの削る日も変わらない
  gInfo.forEach(x => { x.usedFix = pickUsedFix(x, (id, d) => has(cutDays, id, d)); });
  gInfo.forEach(({ g, dayReq, av, usedFix }) => {
    const statOf = (keys) => {
      let need = 0;
      const short = [];   // { day, keys: 足りない役, union: 合わせると足りない }
      const canDays = {};   // 人 → その行のどれかが必要な日のうち、入れる日の数
      // 最大流: 源 → 人（空いている日に出られる日数）→ 人×日（1日1つ）→ 日×シフトの枠（必要人数から、決まって入っている人を引いた数）→ 終
      const pIdx = new Map(), edges = [];
      let nNode = 2;
      for (let d = 1; d <= days; d++) {
        const nk = keys.map(k => dayReq(k, d));
        const nAll = nk.reduce((a, b) => a + b, 0);
        need += nAll;
        if (!nAll) continue;
        const needK = keys.filter((k, i) => nk[i] > 0);   // その日に必要なシフトだけ
        const ks = keys.filter((k, i) => nk[i] > 0 && av[d].cap[k] < nk[i]);   // 見込みの「役割の不足」と同じ日
        // 1人は1日に1つの役。必要人数を超えて決まっている人は、その日の枠を埋めないので入れない
        const ws = av[d].who.filter(w => w.keys.some(k => needK.includes(k)) && (!w.fixed || has(usedFix, w.s.id, d)));
        ws.forEach(w => { canDays[w.s.id] = (canDays[w.s.id] || 0) + 1; });
        if (ks.length) short.push({ day: d, keys: ks, union: false });
        else if (keys.length > 1 && _fillSlots(ws, needK.map(k => [k, dayReq(k, d)])) < nAll) short.push({ day: d, keys: [], union: true });
        const slot = {};
        needK.forEach(k => {
          const f = Math.min(av[d].fixedIn[k], dayReq(k, d));
          if (dayReq(k, d) > f) { slot[k] = nNode++; edges.push([slot[k], 1, dayReq(k, d) - f]); }
        });
        ws.forEach(w => {
          if (w.fixed) return;
          const to = w.keys.filter(k => slot[k] != null);
          if (!to.length) return;
          if (!pIdx.has(w.s.id)) { pIdx.set(w.s.id, nNode); edges.push([0, nNode++, freeAvail(w.s)]); }
          const pd = nNode++;
          edges.push([pIdx.get(w.s.id), pd, 1]);
          to.forEach(k => edges.push([pd, slot[k], 1]));
        });
      }
      const used = (id, d, k) => keys.includes(k) && has(usedFix, id, d);
      // 希望・🔒で決まっている出勤で埋める分は、その人の出られる日数（公休・有給の予定を引いたもの）の中でだけ数える
      // （v267 の直し: 予定の休み・有給を削って埋める分まで埋められるに数え、「余り0」と出ていた。帯の「不足」と同じく、
      // 予定どおり休みと有給を取らせたときに足りるかで決める）。削る日（cutDays）に当たる日（cut）は、休み・有給を削らないと入れない日
      let prefill = 0, cut = 0;
      const cutBy = {};
      g.staff.forEach(s => {
        const fw = caps[s.id].fixedWork;
        Object.keys(fw).forEach(d => {
          if (!used(s.id, +d, fw[d])) return;
          if (has(cutDays, s.id, +d)) { cut++; cutBy[s.id] = (cutBy[s.id] || 0) + 1; } else prefill++;
        });
      });
      const fill = prefill + (edges.length ? _maxFlow(nNode, edges, 0, 1) : 0);
      let avail = 0, people = 0;
      g.staff.forEach(s => {
        if ((s.allowedShifts || []).some(k => keys.includes(k))) people++;
        if (canDays[s.id]) avail += Math.min(personAvail(s, used), canDays[s.id]);
      });
      // 埋められるは出られるを超えない。全部埋まれば不足にしない
      return { keys, need, avail, fill, diff: fill < need ? fill - need : Math.max(0, avail - need), cut, cutWho: whoList(cutBy), people, short };
    };
    const keys = shiftKeys.filter(k => { for (let d = 1; d <= days; d++) if (dayReq(k, d) > 0) return true; return false; });
    const rows = [], byName = {};
    keys.forEach(k => {
      const nm = roleRowName(k);
      if (nm && byName[nm]) { byName[nm].keys.push(k); return; }
      const r = { name: nm, keys: [k] };
      if (nm) byName[nm] = r;
      rows.push(r);
    });
    const cc = calcCapacity(g, days);
    // 全体の足りない日: 見込みの「その日の総人数」と同じ（その日の必要人数の合計 ＞ その日出勤できる人）
    const totalShort = [];
    for (let d = 1; d <= days; d++) {
      let needAll = 0, fixedAll = 0;
      shiftKeys.forEach(k => { needAll += dayReq(k, d); fixedAll += av[d].fixedIn[k]; });
      if (needAll > av[d].freeCount + fixedAll) totalShort.push({ day: d, keys: [], union: false });
    }
    // どの行の枠も埋めない決まった出勤（必要人数0の日・必要人数より多く決まっている日・行の無いシフト）に当たる削る日は、全体の行に出す。
    // 役の行（上の行）の削る日と合わせると、部門の本当の削る日数（決まった出勤の日数 − 出られる日数 を1人ずつ足したもの）になる
    const extraBy = {};
    let extraCut = 0;
    g.staff.forEach(s => (cutDays[s.id] ? [...cutDays[s.id]] : []).forEach(d => {
      if (!has(usedFix, s.id, d)) { extraCut++; extraBy[s.id] = (extraBy[s.id] || 0) + 1; }
    }));
    res.groups.push({
      key: g.key, label: g.label,
      // 内訳はコマで（表は「1人が1日入る分＝1」。forcedExcessText の「人日」とまぜない。v267 の直し）
      total: { need: cc.required, avail: cc.avail, diff: cc.surplus, forcedExcess: cc.forcedExcess || 0,
               forcedText: Object.keys(cc.forcedByKey || {}).map(k => `${shiftSym(k)} ${capNum(cc.forcedByKey[k])}`).join('・'), short: totalShort,
               cut: extraCut, cutWho: whoList(extraBy) },
      rows: rows.map(r => Object.assign(statOf(r.keys), { name: r.name, sub: r.keys.length > 1 ? r.keys.map(k => statOf([k])) : null })),
    });
  });
  // スキル（店全体。検査と同じ）。役の行と同じ形の割り当てで数える（v267 の直し: 前は空いている保有者をそのまま日へつないでいて、
  // 担当・部門・必要人数・日ごとに要るスキルで、その日に入れるシフトの枠があるかを見ていなかった）:
  // 源 → 保有者（空いている日に出られる日数）→ 保有者×日（1日1つ）→ (部門, 日, シフト) の枠（必要人数から、決まって入っている人を
  // 引いた数）→ 日（最低ラインから、その時間帯に決まって入っている保有者を引いた数）→ 終。
  // 決まってその時間帯のシフトに入っている保有者は、検査と同じく、必要人数を超えていても最低ラインまで数える。
  const gOf = new Map();
  gInfo.forEach(x => x.g.staff.forEach(s => gOf.set(s.id, x)));
  (AppState.skills || []).forEach(sk => {
    const early = (sk.target || 'late') === 'early';
    const bandKeys = shiftKeys.filter(k => (early ? isEarlyCategory(k) : isLate(k)));
    const inBand = _skillInBand(sk);
    let minSum = 0, needSum = 0;
    for (let d = 1; d <= days; d++) {
      const { need, min } = getDaySkillReq(sk, d);
      minSum += (min > 0 ? min : 0); needSum += (need > 0 ? need : 0);
    }
    if (!minSum && !needSum) return;
    const holders = AppState.staff.filter(s => (s.skills || []).includes(sk.name));
    const hOrder = byRoom(holders);
    const short = [], usedSk = {}, canDays = {}, cutBy = {};
    const pIdx = new Map(), edges = [];
    let nNode = 2, prefill = 0, cut = 0;
    for (let d = 1; d <= days; d++) {
      const { need, min } = getDaySkillReq(sk, d);
      const want = Math.max(min > 0 ? min : 0, need > 0 ? need : 0);
      if (!want) continue;   // 最低ラインか目標のある日だけ（出られるは目標だけの日も数える。v267 の直し）
      // 希望・🔒でその時間帯の人数に数えるシフトに決まっている保有者。検査と同じく、必要人数を超えた人も数える
      // （v271: 研修・人数に数えないシフトの保有者は、生成と同じく数えない。前は研修の人も入れていた）。
      // 削る日に当たらない保有者を先にする。削る人は、ほかの保有者が足りないときだけ数える（v267 の9回目）
      let fh = 0;
      const inFix = hOrder.filter(s => { const st = staffDayState(s, d); return st !== 'off' && st !== 'free' && inBand(getFixedShiftAt(s.id, d)); });
      const cutHere = s => has(cutDays, s.id, d);
      inFix.filter(s => !cutHere(s)).concat(inFix.filter(cutHere)).forEach(s => {
        if (fh < want) { mark(usedSk, s.id, d); canDays[s.id] = (canDays[s.id] || 0) + 1; }
        // 最低ラインを先に埋める人。役の行と同じく、その人の削る日（cutDays）に当たれば埋められるに数えない
        if (min > 0 && fh < min) {
          if (cutHere(s)) { cut++; cutBy[s.id] = (cutBy[s.id] || 0) + 1; } else prefill++;
        }
        fh++;
      });
      const free = [];   // 空いている保有者と、その日に入れるシフト（担当・部門・必要人数・日ごとに要るスキル）
      let anyBand = 0;   // その時間帯のシフトを担当している、空いている保有者（入れる枠があるかは見ない。見込みの daySkillHave と同じ）
      holders.forEach(s => {
        if (staffDayState(s, d) !== 'free') return;
        if ((s.allowedShifts || []).some(k => shiftKeys.includes(k) && inBand(k))) anyBand++;
        const x = gOf.get(s.id);
        const ks = x ? (s.allowedShifts || []).filter(k => bandKeys.includes(k) && x.dayReq(k, d) > 0 && hasDaySkill(s, k, d)) : [];
        if (ks.length) { free.push({ s, x, keys: ks }); canDays[s.id] = (canDays[s.id] || 0) + 1; }
      });
      if (!(min > 0)) continue;   // ここから下（埋められる・足りない日）は最低ラインで決める
      const pre = Math.min(fh, min);
      const slotRem = new Map();   // 部門|シフト → 空いている枠
      gInfo.forEach(x => bandKeys.forEach(k => {
        const r = x.dayReq(k, d) - x.av[d].fixedIn[k];
        if (r > 0) slotRem.set(x.g.key + '|' + k, r);
      }));
      const capD = min - pre;
      // その日だけ見て、最低ラインまで置けるか（足りない日）。できる保有者が足りない日と、できる人はいても入れる枠が無い日（枠）を分ける
      // （v267 の直し: 担当しているシフトの必要人数が0の日を、できる人がいない日にしていた。見込みの「枠」と同じ分け方）
      if (fh + anyBand < min) short.push({ day: d, have: fh + anyBand, min, slot: false });
      else if (capD > 0) {
        const e = [], sn = {};
        let n = 3;
        e.push([2, 1, capD]);
        slotRem.forEach((r, key) => { sn[key] = n++; e.push([sn[key], 2, r]); });
        free.forEach(({ x, keys: ks }) => { const p = n++; e.push([0, p, 1]); ks.forEach(k => { const t = sn[x.g.key + '|' + k]; if (t != null) e.push([p, t, 1]); }); });
        const dayMax = pre + _maxFlow(n, e, 0, 1);
        if (dayMax < min) short.push({ day: d, have: dayMax, min, slot: true });
      }
      if (capD <= 0 || !free.length || !slotRem.size) continue;
      const dn = nNode++;
      edges.push([dn, 1, capD]);
      const sn = {};
      slotRem.forEach((r, key) => { sn[key] = nNode++; edges.push([sn[key], dn, r]); });
      free.forEach(({ s, x, keys: ks }) => {
        const to = ks.map(k => sn[x.g.key + '|' + k]).filter(t => t != null);
        if (!to.length) return;
        if (!pIdx.has(s.id)) { pIdx.set(s.id, nNode); edges.push([0, nNode++, freeAvail(s)]); }
        const pd = nNode++;
        edges.push([pIdx.get(s.id), pd, 1]);
        to.forEach(t => edges.push([pd, t, 1]));
      });
    }
    // 出られる: 保有者ごとに、出られる日数（スキルに数える日のほかに決まっている出勤を引く）と、
    // 最低ラインか目標のある日のうちその時間帯の枠に入れる日の数の小さいほう
    // （v271: 研修の日はスキルに数えないので、v270 までの「スキルに数える研修の日を足す」分は無くなった）
    const used = (id, d) => has(usedSk, id, d);
    const budget = s => personAvail(s, used);
    // 決まって入っている保有者で埋める分（prefill）は、上の日ごとの数え方で、削る日を除いてある（v267 の直し）
    const fill = prefill + (edges.length ? _maxFlow(nNode, edges, 0, 1) : 0);
    let avail = 0, people = 0;
    holders.forEach(s => {
      if ((s.allowedShifts || []).some(k => bandKeys.includes(k))) people++;
      if (canDays[s.id]) avail += Math.min(budget(s), canDays[s.id]);
    });
    res.skills.push({ name: sk.name, band: early ? 'early' : 'late', need: minSum, target: needSum, avail, fill,
      diff: fill < minSum ? fill - minSum : Math.max(0, avail - minSum), cut, cutWho: whoList(cutBy), people, short });
  });
  return res;
}
