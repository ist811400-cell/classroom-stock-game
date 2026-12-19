// 학생 화면
(() => {
  const { el, $, icon, img, avatar, logo, won, wonKo, num, signed, pct, dir, arrow, countUp, spark } = T;
  const socket = io();
  let S = null; // 모두가 보는 정보
  let ME = null; // 내 정보
  let joined = null; // { code, token }
  let myAnimal = Math.floor(Math.random() * 16);
  let layoutKey = '';
  let endLocal = 0;
  let lastTickSec = -1;
  let celebrated = 0; // 결과 축하 연출을 보여 준 날
  let finalDone = false;
  const seenFlash = new Set(); // 이미 본 장중 속보
  let sheetCo = null;
  let sheetSide = 'buy';
  let sheetQty = 1;
  let sheetPrice = 0; // 창에 보이는 가격 (속보로 바뀌면 서버가 다시 확인해 줘요)
  const shown = { total: null };
  const easy = () => S?.mode === 'easy'; // 초보 모드

  T.hydrateIcons();

  // ───────────────────── 입장 ─────────────────────
  const params = new URLSearchParams(location.search);
  const last = JSON.parse(T.store.get('si-last') || 'null');
  $('#code').value = params.get('code') || last?.code || '';
  if (last?.name) $('#name').value = last.name;
  if (Number.isInteger(last?.animal)) myAnimal = last.animal;
  function drawAnimals() {
    const box = $('#animals');
    box.replaceChildren(
      ...T.ANIMAL_NAMES.map((nm, i) =>
        el('button', { type: 'button', class: `ani${i === myAnimal ? ' on' : ''}`, role: 'radio', 'aria-checked': String(i === myAnimal), 'aria-label': nm, onclick: () => { myAnimal = i; SFX.play('tap'); drawAnimals(); } }, avatar(i, 'av'))
      )
    );
  }
  drawAnimals();

  $('#joinForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = $('#code').value.trim();
    const name = $('#name').value.trim();
    join({ code, name, animal: myAnimal, token: T.store.get(`si-token-${code}`) });
  });
  function join(payload, silent = false) {
    socket.emit('join', payload, (r) => {
      if (!r?.ok) {
        if (silent) return;
        $('#joinErr').textContent = r?.error || '들어가지 못했어요.';
        SFX.play('error');
        if (r?.field) $(`#${r.field}`)?.focus();
        return;
      }
      joined = { code: r.code, token: r.token };
      T.store.set(`si-token-${r.code}`, r.token);
      T.store.set('si-last', JSON.stringify({ code: r.code, name: payload.name || last?.name, animal: payload.animal ?? myAnimal }));
      $('#join').hidden = true;
      $('#game').hidden = false;
      SFX.play('join');
    });
  }
  // 새로 고침해도 그대로 이어서
  const autoCode = $('#code').value;
  const autoToken = autoCode && T.store.get(`si-token-${autoCode}`);
  socket.on('connect', () => {
    if (joined) join({ code: joined.code, token: joined.token }, true);
    else if (autoToken) join({ code: autoCode, token: autoToken }, true);
  });
  socket.on('kicked', (msg) => {
    if (joined) T.store.del(`si-token-${joined.code}`);
    joined = null;
    $('#game').hidden = true;
    $('#join').hidden = false;
    $('#joinErr').textContent = msg;
  });

  // ───────────────────── 소리 버튼 ─────────────────────
  const soundIcon = () => {
    const b = $('#soundBtn');
    b.replaceChildren(icon(SFX.mode === 'off' ? 'speaker-slash' : SFX.mode === 'sfx' ? 'speaker-high' : 'music-notes'));
    b.title = SFX.mode === 'all' ? '음악+효과음' : SFX.mode === 'sfx' ? '효과음만' : '소리 끔';
  };
  $('#soundBtn').onclick = () => {
    SFX.cycle();
    soundIcon();
    T.toast(SFX.mode === 'all' ? '음악과 효과음을 켰어요' : SFX.mode === 'sfx' ? '효과음만 들려요' : '소리를 껐어요');
  };
  soundIcon();
  $('#helpTotal').onclick = () => T.toast('전 재산 = 현금 + 주식(지금 가격 × 주식 수) + 예금. 칸마다 적힌 %는 전 재산에서 차지하는 비율이에요. 처음 받은 돈에 투자로 번 돈과 퀴즈·미션 보너스를 더한 것과 같아요.', false, 6000);

  // ───────────────────── 서버 소식 ─────────────────────
  socket.on('state', (s) => {
    const prev = S;
    S = s;
    endLocal = Date.now() + (s.remain || 0);
    if (!prev) {
      // 새로 고침했을 때는 지난 연출을 다시 보여 주지 않아요
      if (s.phase === 'result' && s.revealed) celebrated = s.day;
      if (s.phase === 'final' && s.revealed) finalDone = true;
      for (const f of s.flashes) seenFlash.add(f.id);
    }
    onPhaseChange(prev, s);
    for (const f of s.flashes) {
      if (seenFlash.has(f.id)) continue;
      seenFlash.add(f.id);
      if (s.phase === 'trade') showFlash(f);
    }
    render();
    celebrate();
  });
  socket.on('me', (m) => {
    const prev = ME;
    ME = m;
    if (prev && m.badges.length > prev.badges.length && S?.phase !== 'result' && S?.phase !== 'final') {
      // 장중에 받은 배지
      for (const b of m.badges.filter((x) => !prev.badges.includes(x))) showBadge(b);
    }
    render();
    celebrate();
  });
  socket.on('badge', (b) => showBadge(b));
  function showBadge(id) {
    if (!S?.badges?.[id]) return;
    SFX.play('badge');
    T.badgePop(S.badges[id]);
  }

  // TV 발표 중에는 결과를 보여 주지 않아요. 서버도 발표가 끝날 때까지 '마감 직전' 정보만 보내요.
  const revealing = () => (S.phase === 'result' || S.phase === 'final') && !S.revealed;
  function celebrate() {
    if (!S || !ME || revealing()) return;
    if (S.phase === 'result' && celebrated !== S.day && ME.dayResult?.day === S.day) {
      celebrated = S.day;
      celebrateMyDay();
    }
    if (S.phase === 'final' && !finalDone) {
      finalDone = true;
      window.scrollTo({ top: 0, behavior: 'smooth' });
      SFX.play('win');
      T.confetti(3500, 1.4);
      setTimeout(() => T.coinRain(18), 400);
    }
  }
  // ⚡ 장중 속보: 위쪽에 잠깐 떠요
  let flashTimer = null;
  function showFlash(f) {
    const c = coOf(f.co);
    const mine = [f.co, ...(f.also || []).map((x) => x.co)].reduce((s, id) => s + (ME?.hold[id] || 0), 0);
    const pop = $('#flashPop');
    const close = () => { pop.hidden = true; };
    pop.className = `flashpop ${dir(f.pct)}`;
    pop.replaceChildren(
      el('div', { class: 'fp-h' }, el('b', { text: '⚡ 장중 속보' }), mine ? el('em', { text: '내 주식이 움직여요!' }) : null, el('button', { type: 'button', class: 'iconbtn', 'aria-label': '닫기', onclick: close }, icon('x'))),
      el('div', { class: 'fp-b' }, logo(f.co, 'clogo'), el('div', {}, el('b', { text: f.title }), el('p', { text: f.body }))),
      f.also?.length ? el('div', { class: 'fp-also' }, f.also.map((x) => el('span', { class: `chg ${dir(x.pct)}` }, logo(x.co, 'rlogo'), `${coOf(x.co).name} ${pct(x.pct)}`))) : null,
      el('div', { class: 'fp-f' }, el('span', { class: `chg ${dir(f.pct)}`, text: `${c.name} ${arrow(f.pct)} ${pct(f.pct)}` }), el('button', { type: 'button', class: 'btn sm', onclick: () => { close(); openSheet(f.co); } }, '보러 가기'))
    );
    pop.hidden = false;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(close, 10000);
    SFX.play('news');
    if (mine) navigator.vibrate?.(200);
  }

  function onPhaseChange(prev, s) {
    if (!prev || (prev.phase === s.phase && prev.day === s.day)) return;
    if (s.phase === 'news') {
      SFX.play('news');
      SFX.play('whoosh');
    } else if (s.phase === 'trade') {
      SFX.play('open');
      T.flash('#fff6d0');
      T.toast('딩동! 장이 열렸어요. 주식을 사고팔 수 있어요!');
    } else if (s.phase === 'result') {
      SFX.play('close');
      closeSheet();
      setTimeout(() => SFX.play('drum'), 500);
    } else if (s.phase === 'final') closeSheet();
    else if (s.phase === 'lobby') {
      closeSheet();
      celebrated = 0;
      finalDone = false;
      seenFlash.clear();
    }
    $('#flashPop').hidden = true;
    const key = s.phase === 'news' && s.news.find((n) => n.key);
    if (key) {
      SFX.play('bonus');
      navigator.vibrate?.([120, 80, 120]);
      if (innerWidth < 900) showKeyNews(key); // 넓은 화면에서는 금색 카드가 바로 보여서 알림 창을 또 띄우지 않아요
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  const keyName = (n) => `${n.kind === 'macro' ? '중요한 경제 사건' : '중요한 소식'} · ${n.key}`;
  const signs = (x) => T.econSigns(x, 'ratesign');
  function showKeyNews(n) {
    const pop = $('#flashPop');
    const close = () => { pop.hidden = true; };
    pop.className = 'flashpop key';
    pop.replaceChildren(
      el('div', { class: 'fp-h' }, el('b', { text: `⭐ ${keyName(n)}` }), el('button', { type: 'button', class: 'iconbtn', 'aria-label': '닫기', onclick: close }, icon('x'))),
      el('div', { class: 'fp-b' }, n.co ? logo(n.co, 'clogo') : img('/img/fx/megaphone.png', 'clogo'), el('div', {}, el('b', { text: n.title }), el('p', { text: n.think }))),
      ...signs(n).filter(Boolean)
    );
    pop.hidden = false;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(close, 9000);
  }
  function celebrateMyDay() {
    const r = ME?.dayResult;
    if (!r) return;
    const anyLimit = S.result?.changes?.some((c) => c.limit === 'up' && (ME.hold[c.co] || 0) > 0);
    if (anyLimit) SFX.play('limitup');
    if (r.diff > 0) {
      SFX.play('up');
      setTimeout(() => SFX.play('dayend'), 400);
      T.coinRain(Math.min(24, 6 + Math.round(r.pct * 3)));
      if (r.pct >= 3 || r.star) T.confetti(2400, 0.8);
    } else if (r.diff < 0) {
      SFX.play(r.pct <= -8 ? 'crash' : 'down');
      T.shake($('#wallet'));
    } else SFX.play('tick');
    (r.badges || []).forEach((b, i) => setTimeout(() => showBadge(b), 1600 + i * 1800));
  }

  // ───────────────────── 그리기 ─────────────────────
  const coOf = (id) => (id === 'etf' ? S.etf : S.companies.find((c) => c.id === id));
  const items = () => (S.etf ? [...S.companies, S.etf] : S.companies); // 살 수 있는 것: 회사들 + 묶음 상품(심화)
  const feeOf = (cost) => Math.round((cost * (S.fee || 0)) / 100); // 심화 모드 거래 수수료
  function stockValue() {
    return items().reduce((s, c) => s + (ME.hold[c.id] || 0) * c.price, 0);
  }

  // 누르는 도중에 화면을 다시 그리면 버튼이 바뀌어 터치가 씹혀요. 손을 뗄 때까지 미뤄요.
  let pressing = false;
  let pendingRender = false;
  addEventListener('pointerdown', () => { pressing = true; }, true);
  const release = () => {
    pressing = false;
    if (pendingRender) {
      pendingRender = false;
      setTimeout(render, 60);
    }
  };
  addEventListener('pointerup', release, true);
  addEventListener('pointercancel', release, true);

  function render() {
    if (!S || !ME || $('#game').hidden) return;
    if (pressing) {
      pendingRender = true;
      return;
    }
    drawHud();
    drawWallet();
    const key = `${S.phase}:${S.day}:${revealing()}:${S.phase === 'result' && ME.dayResult?.day}:${S.mode}:${JSON.stringify(S.on)}:${S.practice}`;
    if (key !== layoutKey) {
      layoutKey = key;
      buildLayout(revealing());
    }
    updateParts();
    drawBadges();
    if (sheetCo) drawSheet();
    else if (bankSide) updateBank();
  }

  function drawHud() {
    $('#meAv').src = `/img/av/${ME.animal}.png`;
    $('#meName').textContent = ME.name;
    const chip = $('#dayChip');
    chip.replaceChildren();
    if (S.phase === 'lobby') chip.append('대기실');
    else if (S.phase === 'final') chip.append('게임 끝!');
    else if (S.practice) chip.append(el('b', { text: '연습하는 날' }));
    else chip.append(el('b', { text: `${S.day}일째` }), el('small', { text: ` / ${S.days}일` }));
    $('#timer').hidden = S.phase !== 'trade';
  }

  function drawWallet() {
    const t = $('#total');
    if (shown.total === null) t.textContent = won(ME.total);
    else if (shown.total !== ME.total) countUp(t, shown.total, ME.total, S.phase === 'result' ? 1200 : 600);
    shown.total = ME.total;
    drawMoneyEq();
    $('#rank').textContent = ME.rank ? `${T.rankText(ME.rank, ME.tie)} / ${ME.of}명` : '-';
    $('#stars').hidden = !ME.stars;
    $('#stars').textContent = `⭐ ${ME.stars}`;
    $('#boostBar').hidden = !(ME.boost && (S.phase === 'news' || S.phase === 'trade'));
    $('#cash').textContent = wonKo(ME.cash);
    // 초보 모드: 전 재산·현금·주식·예금 네 칸만 (물가 겨루기와 금리 칸은 숨겨요)
    $('#cpiBar').hidden = easy();
    $('#econ').hidden = easy();
    if (!easy()) {
      drawCpi();
      drawEcon();
    }
    $('#stockVal').textContent = wonKo(stockValue());
    $('#deposit').textContent = wonKo(ME.deposit);
    drawRatio();
  }
  // 전 재산에서 현금·주식·예금이 차지하는 비율(%). 소수 첫째 자리까지, 셋을 더하면 언제나 100.0%가 되게 맞춰요.
  function ratio3(vals) {
    const sum = vals.reduce((a, b) => a + b, 0);
    if (!(sum > 0)) return null;
    const raw = vals.map((v) => (v / sum) * 1000); // 0.1% 단위
    const out = raw.map((v) => Math.floor(v + 1e-9));
    let left = 1000 - out.reduce((a, b) => a + b, 0);
    for (const i of [0, 1, 2].sort((a, b) => raw[b] - out[b] - (raw[a] - out[a]))) if (left > 0) { out[i]++; left--; }
    return out.map((v) => `${(v / 10).toFixed(1)}%`);
  }
  // 모든 모드의 지갑에 보여요 (대기실에서는 숨겨요)
  function drawRatio() {
    const r = S.phase === 'lobby' ? null : ratio3([ME.cash, stockValue(), ME.deposit]);
    ['#cash', '#stockVal', '#deposit'].forEach((id, i) => {
      const box = $(id).parentElement;
      let em = box.querySelector('.wpct');
      if (!em) box.append((em = el('em', { class: 'wpct', title: '전 재산에서 차지하는 비율' })));
      em.hidden = !r;
      em.textContent = r ? r[i] : '';
    });
  }

  const PHASE_INFO = {
    lobby: { cls: 'lobby', ic: 'hand-waving', t: '친구들을 기다리는 중', d: '선생님이 시작하면 첫날 아침 뉴스가 나와요. 아래 게임 방법을 읽어 봐요!' },
    news: { cls: 'news', ic: 'newspaper', t: '아침 뉴스 시간', d: '아직 장이 닫혀 있어요. 뉴스를 읽고 어느 회사가 오를지 작전을 세워요. 퀴즈도 풀어요!' },
    trade: { cls: 'trade', ic: 'storefront', t: '장이 열렸어요!', d: '회사 카드를 눌러 주식을 사고팔아요. 장 중간에 ⚡ 속보가 나올 수도 있어요!' },
    result: { cls: 'result', ic: 'bell', t: '장 마감! 결과 발표', d: '오늘 주가가 어떻게 변했는지 확인해요.' },
    final: { cls: 'final', ic: 'trophy', t: '게임 끝! 최종 결과', d: '누가 우리 반 투자왕이 되었을까요?' },
  };

  // 초보 모드에서 바뀌는 안내 문구 (장중 속보가 없어요)
  const EASY_INFO = {
    news: { d: '아직 장이 닫혀 있어요. 뉴스를 읽고 "오를까? 내릴까?"를 골라 봐요. 퀴즈도 풀어요!' },
    trade: { d: '회사 카드를 눌러 주식을 사고팔아요. 주가는 장이 끝날 때 한 번 바뀌어요.' },
  };
  function buildLayout(revealing) {
    const info = { ...PHASE_INFO[S.phase], ...(easy() ? EASY_INFO[S.phase] : null) };
    const b = $('#phaseBanner');
    b.className = `banner-card ${info.cls}`;
    const practice = S.practice && S.phase !== 'lobby' ? ' (연습하는 날이에요. 끝나면 돈이 처음으로 돌아가요.)' : '';
    b.replaceChildren(icon(info.ic, 'bic'), el('div', {}, el('b', { text: info.t }), el('span', { text: revealing ? '교실 TV를 봐요! 발표가 끝나면 여기에도 나와요.' : info.d + practice })));
    // 넓은 화면에서는 side가 왼쪽 줄, main이 오른쪽 줄. 휴대폰에서는 한 줄이고, 숫자(order) 순서대로 보여요.
    const side = [];
    const main = [];
    const put = (list, order, node) => {
      if (!node) return;
      node.style.order = order;
      list.push(node);
    };
    if (revealing) put(main, 1, drumCard());
    else if (S.phase === 'lobby') {
      put(side, 1, rulesCard());
      put(main, 2, marketSection(true));
    } else if (S.phase === 'news') {
      put(side, 2, quizCard());
      put(side, 3, missionCard());
      put(side, 5, bankCard());
      put(main, 1, newsSection());
      put(main, 4, marketSection(false));
    } else if (S.phase === 'trade') {
      put(side, 4, missionCard());
      put(side, 3, bankCard());
      put(side, 5, quizCard());
      put(side, 1, feedCard());
      put(main, 0, el('div', { id: 'flashList', class: 'flashlist' }));
      put(main, 2, marketSection(false));
      put(main, 6, newsSection(true));
    } else if (S.phase === 'result') {
      put(side, 1, myResultCard());
      put(side, 4, spreadCard());
      put(side, 5, classTopCard());
      if (S.result.lesson) put(main, 2, lessonCard());
      put(main, 3, priceResultCard());
      put(main, 6, marketSection(false));
    } else if (S.phase === 'final') {
      const [mine, all] = finalCards();
      put(side, 1, mine);
      put(main, 2, all);
    }
    $('#side').replaceChildren(...side);
    $('#content').replaceChildren(...main);
    T.hydrateIcons($('#side'));
    T.hydrateIcons($('#content'));
  }
  function drumCard() {
    const mine = S.companies.filter((c) => ME.hold[c.id] > 0);
    return el(
      'div',
      { class: 'card drum' },
      img(S.phase === 'final' ? '/img/fx/trophy.gif' : '/img/fx/chart.gif', 'drumgif'),
      el('b', { text: '두구두구두구…' }),
      el('span', { text: S.phase === 'final' ? '우리 반 투자왕은 누구일까요? TV를 봐요!' : '오늘의 주가를 발표하고 있어요. TV를 봐요!' }),
      S.phase === 'result' ? el('div', { class: 'drumine' }, mine.length ? mine.map((c) => el('span', {}, logo(c.id, 'rlogo'), `${c.name} ${ME.hold[c.id]}주`)) : el('span', { text: '나는 오늘 가진 주식이 없어요.' })) : null
    );
  }
  const myBonus = (money) => money * (ME.boost ? 2 : 1); // 역전 찬스면 2배

  // 다시 만들지 않고 숫자만 바꾸는 부분
  function updateParts() {
    for (const card of document.querySelectorAll('.co-card')) fillCoCard(card, coOf(card.dataset.co));
    const feed = $('#feedList');
    if (feed) drawFeed(feed);
    const qc = $('#quizCard');
    if (qc && qc.dataset.state !== quizState()) {
      const n = quizCard();
      n.style.order = qc.style.order;
      qc.replaceWith(n);
      T.hydrateIcons(n);
    }
    const fl = $('#flashList');
    if (fl && fl.childElementCount !== S.flashes.length) {
      fl.replaceChildren(...S.flashes.map((f) => el('button', { type: 'button', class: `fline ${dir(f.pct)}`, onclick: () => openSheet(f.co) }, logo(f.co, 'rlogo'), el('span', {}, '⚡ ', f.title), el('b', { class: `chg ${dir(f.pct)}`, text: pct(f.pct) }))));
    }
    const hb = $('#hintBox');
    if (hb) drawHint(hb);
    const pb = $('#predBox');
    if (pb && S.pred) drawPred(pb);
    const mc = $('#missionCard');
    if (mc) {
      const ok = ME.missionNow;
      mc.classList.toggle('ok', !!ok);
      $('#missionReward').textContent = `성공하면 +${won(myBonus(S.mission.reward))}`;
      $('#missionState').textContent = ok ? '지금 상태라면 성공! 장이 닫힐 때까지 유지해요.' : '아직 조건을 채우지 못했어요.';
    }
    updateBankCard();
    const cnt = $('#playerCount');
    if (cnt) cnt.textContent = `지금 ${S.playerCount}명 입장`;
    const ml = $('#modeLine');
    if (ml) ml.replaceWith(modeLine());
    const gt = $('#goalText');
    if (gt) gt.textContent = goalText();
  }

  // ── 게임 방법 ──
  // 전 재산 = 처음 받은 돈 + 투자로 번 돈 + 퀴즈·미션 보너스
  function drawMoneyEq() {
    const box = $('#moneyEq');
    box.hidden = S.phase === 'lobby' || easy();
    const k = `${S.startCash}|${ME.invWon}|${ME.bonus}`;
    if (box.dataset.k === k) return;
    box.dataset.k = k;
    const part = (cls, label, v, c = '') => el('span', { class: cls }, el('small', { text: label }), el('b', { class: c, text: v }));
    box.replaceChildren(
      part('', '처음 받은 돈', wonKo(S.startCash)),
      part('inv', '📈 투자로 번 돈', ME.invWon ? T.signedWon(ME.invWon) : '0원', dir(ME.invWon)),
      part('bon', '🎁 퀴즈·미션', ME.bonus ? T.signedWon(ME.bonus) : '0원')
    );
  }
  // 물가와 내 투자 겨루기 (보너스는 빼고, 투자로 불린 수익률 vs 물가 상승률)
  function drawCpi() {
    const bar = $('#cpiBar');
    if (!bar || !S.cpi) return;
    const c = S.cpi;
    let k;
    let parts;
    if (S.phase === 'lobby') {
      k = `l|${c.plan.text}`;
      bar.className = 'duel';
      parts = [el('p', { class: 'duel-h' }, el('b', { text: '🎯 목표: 물가 이기기!' })), el('small', { class: 'duel-n', text: `라면 1,000원이 매일 ${c.plan.text}씩 올라요. 투자로 이것보다 더 불려야 해요.` })];
    } else {
      const gap = ME.invPct - c.pct;
      const tie = Math.abs(gap) < 0.05;
      const win = !tie && gap > 0;
      const end = S.phase === 'final';
      k = `${c.now}|${ME.invPct.toFixed(1)}|${S.phase}`;
      bar.className = `duel ${tie ? 'tie' : win ? 'win' : 'lose'}`;
      parts = [
        el('p', { class: 'duel-h' }, el('b', { text: '🎯 물가 이기기' }), el('em', { text: tie ? '비기는 중' : win ? (end ? '이겼어요!' : '이기는 중!') : end ? '졌어요' : '지는 중' })),
        el('div', { class: 'duel-r' },
          el('span', { class: 'me' }, el('small', { text: '📈 내 투자' }), el('b', { class: dir(ME.invPct), text: pct(ME.invPct) })),
          el('i', { text: tie ? '=' : win ? '>' : '<' }),
          el('span', {}, el('small', { text: `🍜 물가 (라면 ${num(c.now)}원)` }), el('b', { text: pct(c.pct) }))),
        el('small', { class: 'duel-n', text: '퀴즈·미션 보너스는 빼고, 투자로 불린 것만 겨뤄요.' }),
      ];
    }
    if (bar.dataset.k === k) return;
    bar.dataset.k = k;
    bar.replaceChildren(...parts);
  }
  // 지금 금리와 물가 (금리가 바뀐 날은 반짝여요)
  function drawEcon() {
    const box = $('#econ');
    const last = S.rateLog.at(-1);
    const hot = last && last.day === S.day && S.phase !== 'final';
    const k = `${S.depositRate}|${S.cpi.rate}|${hot}|${S.clock?.i}|${S.clock?.moved}|${S.cpi.plan.text}|${S.phase === 'lobby'}`;
    if (box.dataset.k === k) return;
    box.dataset.k = k;
    const up = last && last.to > last.from;
    box.replaceChildren(
      el('span', { class: `rate${hot ? ' hot' : ''}` }, el('small', { text: hot ? `🏦 금리가 ${up ? '올랐어요' : '내렸어요'}!` : '🏦 금리 (예금 이자)' }), el('b', {}, hot ? `${last.from}% → ` : '하루 ', el('em', { class: hot ? (up ? 'up' : 'down') : '', text: `${S.depositRate}%` }))),
      el('span', {}, el('small', { text: '🍜 물가 상승' }), el('b', {}, '하루 ', el('em', { text: S.phase === 'lobby' ? S.cpi.plan.text : `${S.cpi.rate}%` })))
    );
    if (S.clock) box.append(el('div', { class: `eclock${S.clock.moved ? ' moved' : ''}` }, el('small', {}, '🕐 경제 시계 ', el('b', { text: S.clock.cells[S.clock.i].name })), T.clockStrip(S.clock)));
  }
  const goalText = () => `라면 한 봉지 1,000원이 매일 ${S.cpi?.plan.text ?? '1.3%'}씩 올라요. 예금 이자보다 빨라서 예금만으로는 못 이겨요. 게임이 끝났을 때 투자 수익률(퀴즈·미션 보너스 빼고)이 물가 상승률보다 높으면 성공!`;
  function rulesCard() {
    const step = (ic, t, d) => el('div', { class: 'rstep' }, img(ic, 'rimg'), el('div', {}, el('b', { text: t }), el('span', { text: d })));
    if (easy())
      return el(
        'section',
        { class: 'card rules' },
        el('h3', {}, icon('lightbulb'), '게임 방법', el('small', { text: ' 🌱 초보 모드' })),
        el('p', { class: 'lead' }, '선생님께 ', el('b', { text: wonKo(S.startCash) }), `을 받아 ${S.days}일 동안 4개 회사에 투자해요. 마지막 날 전 재산이 가장 많은 사람이 투자왕!`),
        step('/img/fx/news.png', '① 아침 뉴스', '하루에 회사 소식이 하나 나와요. 읽고 그 회사 주가가 "오를까? 내릴까?"를 골라요. 맞히면 보너스!'),
        step('/img/fx/stocks.png', '② 장 열림', '주식을 사면 그 회사의 주인(주주)이 돼요. 주가는 장이 열려 있는 동안 그대로예요.'),
        step('/img/fx/coins.gif', '③ 장 마감', '주가가 한 번에 바뀌어요. 뉴스대로 움직일 때가 많지만, 열 번 중 두 번쯤은 반대로 움직여요. 결과는 TV 발표가 끝나면 나와요.'),
        step('/img/fx/gift.png', '④ 보너스와 예금', `예측을 맞히면 1만 원, 퀴즈를 맞히면 2만 원, 미션을 성공하면 3만 원! 예금은 매일 ${S.depositRate}% 이자가 붙고 줄지 않아요.`),
        step('/img/fx/crown.png', '⭐ 오늘의 투자왕', `하루 수익률 1·2·3등은 별 3·2·1개! 그리고 ${S.boostDay}일째부터 순위가 아래쪽이면 🔥 역전 찬스로 보너스가 2배예요.`),
        el('div', { class: 'goalline' }, el('b', { text: '⚡ 조심! 깜짝 속보' }), el('span', { text: '게임 중 하루는 아무도 모르던 일이 터져서 한 회사 주가가 크게 떨어져요. 어느 회사일지는 아무도 몰라요. 달걀을 한 바구니에 담지 마세요!' })),
        el('p', { class: 'colornote' }, el('span', { class: 'up' }, '▲ 빨강 = 올랐어요'), el('span', { class: 'down' }, '▼ 파랑 = 내렸어요')),
        el('p', { id: 'playerCount', class: 'muted center' })
      );
    return el(
      'section',
      { class: 'card rules' },
      el('h3', {}, icon('lightbulb'), '게임 방법'),
      el('p', { class: 'lead' }, '선생님께 ', el('b', { text: wonKo(S.startCash) }), `을 받아 ${S.days}일 동안 투자해요. 마지막 날 전 재산이 가장 많은 사람이 투자왕!`),
      step('/img/fx/news.png', '① 아침 뉴스', '회사 소식을 읽고 어느 회사가 오를지 생각해요. 소문은 거짓일 수도 있어요!'),
      step('/img/fx/stocks.png', '② 장 열림', '주식을 사면 그 회사의 주인(주주)이 돼요. 좋은 소식은 아침 가격에 이미 들어가 있기도 해요. 장 중간에 ⚡ 속보도 나와요!'),
      step('/img/fx/coins.gif', '③ 장 마감', '뉴스와 친구들의 사고팔기에 따라 주가가 바뀌어요. 많이 사면 오르고, 많이 팔면 내려요. 결과는 TV 발표가 끝나면 나와요.'),
      step('/img/fx/gift.png', S.on?.div ? '④ 배당금과 보너스' : '④ 보너스', `${S.on?.div ? `🎁 배당 회사는 배당일(${S.divDays.length ? S.divDays.map((d) => `${d}일째`).join(', ') : '이번 판은 없어요'}) 장 마감 때 주주에게 배당금을 나눠 줘요. 배당이 없는 🚀 성장 회사는 좋은 소식에 크게 뛰어요. ` : ''}퀴즈를 맞히면 2만 원, 미션을 성공하면 3만 원! 예금은 매일 ${S.depositRate}% 이자가 붙어요.`),
      step('/img/fx/crown.png', '⭐ 오늘의 투자왕', `하루 수익률 1·2·3등은 별 3·2·1개! 그리고 ${S.boostDay}일째부터 순위가 아래쪽이면 🔥 역전 찬스로 보너스가 2배예요.`),
      el('div', { class: 'goalline' }, el('b', { text: '🎯 투자 성공 기준: 물가를 이겨라!' }), el('span', { id: 'goalText', text: goalText() })),
      modeLine(),
      el('p', { class: 'colornote' }, el('span', { class: 'up' }, '▲ 빨강 = 올랐어요'), el('span', { class: 'down' }, '▼ 파랑 = 내렸어요')),
      el('p', { id: 'playerCount', class: 'muted center' })
    );
  }

  // ── 뉴스 ──
  const TAG = { div: ['배당 소식', 'div'], good: ['좋은 소식', 'good'], bad: ['나쁜 소식', 'bad'], rumor: ['소문 (확인 안 됨)', 'rumor'], hidden: ['좋을까? 나쁠까? 직접 판단!', 'hidden'], mixed: ['좋은 점 + 나쁜 점', 'mixed'], bubble: ['🫧 거품 경고', 'bubble'] };
  function newsSection(compact = false) {
    const box = el('section', { class: `newsbox${compact ? ' compact' : ''}` }, el('h3', { class: 'sec-h' }, img('/img/fx/news.png', 'hico'), `오늘의 뉴스`, el('small', { text: compact ? '다시 보기' : '꼭 읽어 봐요' })));
    for (const n of S.news) {
      const co = n.co ? coOf(n.co) : null;
      const [tagName, tagCls] = n.kind === 'clock' ? ['오늘의 경제', 'macro'] : n.kind === 'macro' ? ['경제 뉴스 (모든 회사)', 'macro'] : n.kind === 'preview' ? ['예고 · 발표는 내일', 'preview'] : n.kind === 'reveal' ? ['발표 · 어제 예고된 소식', 'reveal'] : TAG[n.tag];
      box.append(
        el(
          'article',
          { class: `news ${tagCls}${n.key ? ' key' : ''}` },
          n.key ? el('div', { class: 'keyrib' }, `⭐ ${keyName(n)}`) : null,
          el('div', { class: 'n-top' }, co ? logo(co.id, 'nlogo') : img('/img/fx/megaphone.png', 'nlogo'), el('span', { class: `ntag ${tagCls}`, text: tagName }), co ? el('small', { text: co.name }) : null),
          el('h4', { text: n.title }),
          ...signs(n),
          n.kind === 'clock' && !compact ? T.clockRing(S.clock) : null,
          compact ? null : el('p', { text: n.body }),
          n.dividend ? el('p', { class: 'div' }, icon('gift'), `장이 끝날 때 이 주식을 가지고 있으면 1주당 ${won(n.dividend)}을 받아요!`) : null,
          compact ? null : el('p', { class: 'think' }, icon('lightbulb'), n.think),
          n.kind === 'rumor' && S.on?.hint && (S.phase === 'news' || S.phase === 'trade') ? el('div', { id: 'hintBox', class: 'hintbox' }) : null,
          easy() && n.kind === 'company' && S.pred && (S.phase === 'news' || S.phase === 'trade') ? el('div', { id: 'predBox', class: 'predbox' }) : null
        )
      );
    }
    return box;
  }
  // 초보 모드: 오늘 뉴스가 나온 회사, 장이 끝나면 "오를까? 내릴까?" (장이 닫힐 때까지 바꿀 수 있어요)
  function drawPred(box) {
    const k = `${ME.pred}|${S.pred.up}|${S.pred.down}`;
    if (box.dataset.k === k) return;
    box.dataset.k = k;
    const co = coOf(S.pred.co);
    const b = (dirName, label) => el('button', { type: 'button', class: `predbtn ${dirName}${ME.pred === dirName ? ' on' : ''}`, onclick: () => predict(dirName) }, label);
    box.replaceChildren(
      el('b', { text: `🤔 장이 끝나면 ${co.name} 주가는?` }),
      el('div', { class: 'predrow' }, b('up', '▲ 오를 거야'), b('down', '▼ 내릴 거야')),
      el('small', { class: 'muted', text: ME.pred ? `맞히면 +${won(myBonus(S.predBonus))}! 장이 닫힐 때까지 바꿀 수 있어요. (우리 반: 오른다 ${S.pred.up}명 · 내린다 ${S.pred.down}명)` : `맞히면 +${won(myBonus(S.predBonus))}! 뉴스를 읽고 골라 봐요.` })
    );
  }
  function predict(d) {
    SFX.play('tap');
    socket.emit('predict', { dir: d }, (r) => {
      if (!r?.ok) return r?.error && T.toast(r.error);
      ME.pred = r.dir;
      const box = $('#predBox');
      if (box) drawPred(box);
    });
  }
  // 소문 확인권: 돈을 조금 내고 소문이 어디서 나왔는지 알아봐요
  // 심화 모드 규칙과 이번 판에 켠 기능(묶음 상품·수수료·배당락)
  function modeLine() {
    const adv = S.mode === 'adv';
    const extra = [S.on?.etf && '🧺 묶음 상품(ETF)으로 8개 회사에 한 번에 나눠 투자할 수 있어요.', S.on?.fee && `🧾 사고팔 때마다 거래 수수료(${S.fee}%)가 붙어요.`, adv && S.on?.div && '🎁 배당금을 준 다음 날 아침에는 그만큼 주가가 내려서 시작해요(배당락).'].filter(Boolean);
    const rules = [...(adv ? ['뉴스에 좋은/나쁜 표시가 없어요. 직접 판단해요!', '🕐 경제 시계가 하루 한 칸까지 돌아요(경기 ↑ → 물가 ↑ → 금리 ↑ → 경기 ↓ → 금리 ↓). 칸마다 예금 이자와 물가 속도가 달라지고, 위험도(●)가 높은 회사일수록 크게 움직여요.', '다 같이 한 회사만 계속 사면 거품이 생겨서 갑자기 꺼질 수 있어요!'] : []), ...extra];
    const nums = '①②③④⑤⑥⑦⑧';
    return el('div', { id: 'modeLine', class: 'modeline', hidden: !rules.length }, el('b', { text: adv ? '🌦️ 심화 모드' : '➕ 이번 판 추가 규칙' }), el('span', { text: rules.map((t, i) => `${nums[i]} ${t}`).join(' ') }));
  }
  function drawHint(box) {
    const k = ME.hint ? 'used' : 'open';
    if (box.dataset.k === k) return;
    box.dataset.k = k;
    if (ME.hint) box.replaceChildren(el('b', { text: '🎫 알아봤더니…' }), el('span', { text: ME.hint.text }), el('small', { text: '이런 힌트는 열 번 중 여덟 번쯤 맞아요. 마지막 판단은 내가!' }));
    else
      box.replaceChildren(
        el('button', { type: 'button', class: 'btn sec sm', onclick: useHint }, `🎫 소문 확인권 쓰기 (${wonKo(S.hintCost)})`),
        el('small', { text: '소문이 어디서 나왔는지 알려 줘요. 나만 볼 수 있어요.' })
      );
  }
  function useHint(e) {
    const btn = e.currentTarget;
    SFX.play('tap');
    btn.disabled = true;
    socket.emit('hint', {}, (r) => {
      btn.disabled = false;
      if (r?.ok) return SFX.play('tick');
      SFX.play('error');
      T.toast(r?.error || '지금은 쓸 수 없어요.', true);
    });
  }

  // ── 퀴즈 ──
  const quizState = () => `${ME.quiz ? 'done' : 'open'}${ME.boost ? ' x2' : ''}`;
  function quizCard() {
    const q = S.quiz;
    const done = ME.quiz;
    const card = el('section', { id: 'quizCard', class: `card quiz${done ? (done.correct ? ' right' : ' wrong') : ''}`, 'data-state': quizState() });
    card.append(el('h3', {}, img('/img/fx/quiz.png', 'hico'), '오늘의 주식 퀴즈', el('small', { text: done ? (done.correct ? `정답! +${won(myBonus(S.quizBonus))}` : '아쉬워요') : `맞히면 ${won(myBonus(S.quizBonus))}` })), el('p', { class: 'qq', text: q.q }));
    const list = el('div', { class: 'qchoices' });
    q.choices.forEach((c, i) => {
      const cls = done ? (i === done.answer ? 'ans' : i === done.choice ? 'mine' : '') : '';
      list.append(
        el('button', { type: 'button', class: `qbtn2 ${cls}`, disabled: !!done || !(S.phase === 'news' || S.phase === 'trade'), onclick: (e) => answerQuiz(i, e.currentTarget) }, el('i', { class: 'qn', text: '①②③④'[i] }), c)
      );
    });
    card.append(list);
    if (done) card.append(el('p', { class: 'tip' }, icon('lightbulb'), done.tip));
    return card;
  }
  function answerQuiz(i, btn) {
    SFX.play('tap');
    socket.emit('quiz', { choice: i }, (r) => {
      if (!r?.ok) return r?.error && T.toast(r.error, true);
      if (r.correct) {
        SFX.play('correct');
        setTimeout(() => SFX.play('bonus'), 250);
        T.floatAt(btn, `+${won(r.bonus)}`, 'pos');
        T.coinRain(10);
      } else {
        SFX.play('wrong');
        T.shake(btn);
      }
    });
  }

  // ── 미션 ──
  function missionCard() {
    const m = S.mission;
    return el(
      'section',
      { id: 'missionCard', class: 'card mission' },
      el('h3', {}, img('/img/fx/target.png', 'hico'), '오늘의 미션', el('small', { id: 'missionReward', text: `성공하면 +${won(myBonus(m.reward))}` })),
      el('b', { class: 'mt', text: m.title }),
      el('p', { text: m.desc }),
      el('p', { id: 'missionState', class: 'mstate' })
    );
  }

  // ── 실시간 거래 소식 ──
  function feedCard() {
    return el('section', { class: 'card feed' }, el('h3', {}, icon('megaphone'), '실시간 거래 소식'), el('div', { id: 'feedList', class: 'feedlist' }));
  }
  function drawFeed(box) {
    const items = S.feed.filter((f) => !f.sys).slice(-4).reverse();
    box.replaceChildren(
      ...(items.length
        ? items.map((f) => el('div', { class: `fi ${f.side}` }, avatar(f.animal, 'av sm'), el('span', {}, el('b', { text: f.name }), ` 님이 ${coOf(f.co).name} `, el('b', { text: `${f.qty}주` }), f.side === 'buy' ? ' 샀어요' : ' 팔았어요')))
        : [el('p', { class: 'muted', text: '아직 거래가 없어요. 첫 거래를 해 볼까요?' })])
    );
  }

  // ── 회사 목록 ──
  function marketSection(preview) {
    const box = el('section', { class: 'market' }, el('h3', { class: 'sec-h' }, img('/img/fx/stocks.png', 'hico'), '투자할 수 있는 회사들', el('small', { text: S.phase === 'trade' ? '눌러서 사고팔기' : preview ? '어떤 회사가 있을까?' : '눌러서 자세히 보기' })));
    for (const c of items()) {
      const card = el('button', { type: 'button', class: `co-card${c.etf ? ' etfcard' : ''}`, 'data-co': c.id, '--c': c.color, onclick: () => openSheet(c.id) });
      box.append(card);
      fillCoCard(card, c);
    }
    return box;
  }
  function fillCoCard(card, c) {
    if (!c) return;
    const d = c.price - c.prev;
    const p = c.prev ? (d / c.prev) * 100 : 0;
    const mine = ME.hold[c.id] || 0;
    const live = S.phase === 'trade';
    const marks = live || S.phase === 'news' ? T.newsMarks(S.news, c.id) : [];
    const prevPrice = card.dataset.price ? Number(card.dataset.price) : null;
    card.replaceChildren(
      el('div', { class: 'cc-l' }, logo(c.id, 'clogo'), el('div', {}, el('b', { text: c.name }), c.bubble ? el('em', { class: 'bubchip', text: '🫧 거품 주의' }) : null, c.etf ? el('small', { text: '8개 회사에 한 번에 나눠 담기' }) : el('small', {}, c.sector, ' · 위험 ', el('span', { class: `risk r${c.risk}`, text: '●'.repeat(c.risk) + '○'.repeat(4 - c.risk) })))),
      el('div', { class: 'cc-m' }, spark(c.history, { w: 90, h: 34 })),
      el('div', { class: 'cc-r' }, el('b', { class: 'price', text: num(c.price) }), el('span', { class: `chg ${dir(d)}`, text: c.history.length < 2 ? '첫날' : live && !d ? '시작 가격' : `${live && c.flash ? '⚡' : ''}${arrow(d)} ${pct(p)}` })),
      el(
        'div',
        { class: 'cc-b' },
        ...marks,
        divChip(c),
        live && Math.abs(c.gap) >= 0.5 ? el('span', { class: 'gapchip', title: '어제 마감 가격에서 오늘 아침 가격까지' }, '🌙 밤사이 ', el('b', { class: dir(c.gap), text: pct(c.gap) })) : null,
        el('span', { class: 'holders' }, icon('users-three'), `${c.etf ? '가진 친구' : '주주'} ${c.holders}명`),
        S.phase === 'trade' && !easy() ? pressureBar(c.pressure) : null,
        mine ? el('span', { class: 'mine' }, `내 주식 ${mine}주`, ME.avg[c.id] ? el('em', { class: dir(c.price - ME.avg[c.id]), text: ` ${pct(((c.price - ME.avg[c.id]) / ME.avg[c.id]) * 100)}` }) : null) : null
      )
    );
    card.classList.toggle('owned', mine > 0);
    if (prevPrice !== null && prevPrice !== c.price) T.bump(card);
    card.dataset.price = c.price;
  }
  // 🎁 배당 회사 / 🚀 성장 회사 (배당일에는 반짝)
  function divChip(c) {
    if (!S.on?.div) return null;
    if (c.etf) return el('span', { class: `divchip${S.divDay ? ' today' : ''}`, title: '담긴 회사들이 주는 배당금' }, `🎁 배당 1개당 약 ${num(c.div)}원`);
    if (!c.div) return el('span', { class: 'divchip grow', title: '번 돈을 다시 연구에 써서 배당금이 없어요' }, '🚀 성장 회사 · 배당 없음');
    return el('span', { class: `divchip${S.divDay ? ' today' : ''}`, title: '배당일 장 마감 때 1주당 받는 돈' }, `🎁 배당 1주 ${num(c.div)}원${S.divDay ? ' · 오늘!' : ''}`);
  }
  function pressureBar(v) {
    const w = Math.min(50, Math.abs(v) * 12.5);
    return el('span', { class: 'press', title: '우리 반의 사자(빨강)·팔자(파랑) 분위기' }, el('i', { class: v >= 0 ? 'pu' : 'pd', style: { width: `${w}%`, [v >= 0 ? 'left' : 'right']: '50%' } }), el('small', { text: v > 0.3 ? '사자↑' : v < -0.3 ? '팔자↓' : '조용' }));
  }

  // ── 예금 ──
  function bankCard() {
    const open = S.phase === 'trade';
    return el(
      'section',
      { class: 'card bank' },
      el('h3', {}, img('/img/co/bank.png', 'hico'), '든든은행 예금', el('small', {}, '지금 금리 하루 ', el('b', { text: `${S.depositRate}%` }))),
      el('div', { class: 'bank-row' }, el('span', { text: '예금한 돈' }), el('b', { id: 'bankAmt', text: won(ME.deposit) })),
      el(
        'div',
        { class: 'bank-btns' },
        el('button', { type: 'button', id: 'bankIn', class: 'btn sec', onclick: () => openBank('in') }, icon('piggy-bank'), '넣기'),
        el('button', { type: 'button', id: 'bankOut', class: 'btn sec', onclick: () => openBank('out') }, icon('wallet'), '꺼내기')
      ),
      el('p', { class: 'muted', text: open ? '원하는 만큼 정해서 넣고 뺄 수 있어요. 예금은 조금씩 확실하게 늘어나요.' : '장이 열리면 넣고 뺄 수 있어요.' })
    );
  }
  function updateBankCard() {
    const n = $('#bankAmt');
    if (!n) return;
    n.textContent = won(ME.deposit);
    const open = S.phase === 'trade';
    $('#bankIn').disabled = !open || ME.cash < 1;
    $('#bankOut').disabled = !open || ME.deposit < 1;
  }
  // 예금 창: 금액을 직접 쓰거나, 막대를 끌거나, 버튼으로 조절해요
  let bankSide = null; // 'in' | 'out' | null(닫힘)
  let bankWon = 0;
  let bankUI = null;
  const bankMax = () => (bankSide === 'in' ? ME.cash : ME.deposit);
  function openBank(side) {
    SFX.play('tap');
    closeSheet();
    bankSide = side;
    $('#sheet').hidden = false;
    document.body.classList.add('noscroll');
    buildBank();
  }
  function setBank(v, from) {
    const max = bankMax();
    bankWon = Math.max(0, Math.min(max, Math.round(v) || 0));
    const u = bankUI;
    const shownWon = from === u.input && !u.input.value ? '' : num(bankWon); // 쓰는 동안에도 쉼표를 찍고, 다 지웠을 때는 비워 둬요
    if (u.input.value !== shownWon) u.input.value = shownWon;
    if (from !== u.range) u.range.value = max ? Math.round((bankWon / max) * 1000) : 0;
    const inn = bankSide === 'in';
    const dep = ME.deposit + (inn ? bankWon : -bankWon);
    u.have.replaceChildren(el('span', {}, '내 현금 ', el('b', { text: won(ME.cash) })), el('span', {}, '내 예금 ', el('b', { text: won(ME.deposit) })));
    u.after.replaceChildren(
      el('span', {}, `${inn ? '넣고' : '꺼내고'} 나면 현금 `, el('b', { text: won(ME.cash + (inn ? -bankWon : bankWon)) })),
      el('span', {}, '예금 ', el('b', { text: won(dep) })),
      el('span', { class: 'int' }, '오늘 장이 끝나면 받는 이자 ', el('b', { text: `+${won(Math.floor((dep * S.depositRate) / 100))}` }))
    );
    u.go.disabled = S.phase !== 'trade' || bankWon < 1;
    u.go.textContent = bankWon < 1 ? '금액을 정해요' : `${won(bankWon)} ${inn ? '넣기' : '꺼내기'}`;
    u.max = max;
  }
  function buildBank() {
    const inn = bankSide === 'in';
    const body = $('#sheetBody');
    body.className = 'sh-body banksheet';
    const step = (d, label) => el('button', { type: 'button', class: 'stepb', onclick: () => { SFX.play('tap'); setBank(bankWon + d); } }, label);
    const part = (f, label) => el('button', { type: 'button', class: 'btn sec sm', onclick: () => { SFX.play('tap'); setBank(f === 1 ? bankMax() : Math.floor((bankMax() * f) / 1000) * 1000); } }, label);
    const input = el('input', { id: 'bankInput', type: 'text', inputmode: 'numeric', maxlength: '13', 'aria-label': '금액', autocomplete: 'off' });
    const range = el('input', { type: 'range', min: '0', max: '1000', step: '1', 'aria-label': '금액 막대' });
    bankUI = { input, range, have: el('div', { class: 'bk-have' }), after: el('div', { class: 'bk-after' }), go: el('button', { type: 'button', class: `btn big full ${inn ? 'sell' : 'buy'}`, onclick: goBank }), max: 0 };
    input.addEventListener('focus', () => input.select());
    input.addEventListener('input', () => setBank(Number(input.value.replace(/\D/g, '')), input));
    input.addEventListener('blur', () => setBank(bankWon));
    input.addEventListener('keydown', (e) => e.key === 'Enter' && !bankUI.go.disabled && goBank());
    // 막대는 1,000원 단위로, 끝까지 밀면 전부
    range.addEventListener('input', () => setBank(range.value === '1000' ? bankMax() : Math.round((bankMax() * range.value) / 1e6) * 1000, range));
    body.replaceChildren(
      el('div', { class: 'sh-head', '--c': '#ffd98a' }, img('/img/co/bank.png', 'shlogo'), el('div', {}, el('h2', { id: 'sheetTitle', text: '든든은행 예금' }), el('small', { text: '잃지 않고 조금씩 늘어나요' })), el('div', { class: 'sh-price' }, el('small', { text: '지금 금리 (하루)' }), el('b', { text: `${S.depositRate}%` }))),
      bankUI.have,
      el('div', { class: 'tabs', role: 'tablist' }, [['in', '넣기'], ['out', '꺼내기']].map(([sd, t]) => el('button', { type: 'button', role: 'tab', 'aria-selected': String(bankSide === sd), class: `tab ${sd === 'in' ? 'sell' : 'buy'}${bankSide === sd ? ' on' : ''}`, onclick: () => { SFX.play('tap'); bankSide = sd; buildBank(); } }, t))),
      el('label', { class: 'bk-input' }, input, el('span', { text: '원' })),
      range,
      el('div', { class: 'bk-steps' }, step(-100000, '−10만'), step(-10000, '−1만'), step(-1000, '−1천'), step(1000, '+1천'), step(10000, '+1만'), step(100000, '+10만')),
      el('div', { class: 'qtyq' }, part(0.25, '4분의 1'), part(0.5, '절반'), part(1, '전부')),
      bankUI.after,
      bankUI.go
    );
    setBank(0);
  }
  // 가격이나 재산이 바뀌어도, 쓰고 있는 금액은 지우지 않아요
  function updateBank() {
    if (S.phase !== 'trade') return closeSheet();
    if (document.activeElement === bankUI.input) setBank(bankWon, bankUI.input);
    else setBank(bankWon);
  }
  function goBank() {
    const side = bankSide;
    bankUI.go.disabled = true;
    socket.emit('bank', { side, amount: bankWon }, (r) => {
      if (!r?.ok) {
        SFX.play('error');
        if (bankSide) setBank(bankWon);
        return r?.error && T.toast(r.error, true);
      }
      SFX.play(side === 'in' ? 'coin' : 'sell');
      T.toast(side === 'in' ? `${won(r.amount)}을 예금했어요` : `${won(r.amount)}을 꺼냈어요`);
      closeSheet();
    });
  }

  // ── 오늘의 내 결과 ──
  function myResultCard() {
    const r = ME.dayResult;
    if (!r) return el('section', { class: 'card', text: '오늘 결과가 없어요.' });
    const d = dir(r.diff);
    const totalEl = el('b', { class: `big ${d}`, text: won(0) });
    setTimeout(() => countUp(totalEl, 0, r.diff, 1200, (v) => `${signed(v)}원`), 50);
    const line = (src, text, v, cls, rowCls = '') => el('li', { class: rowCls }, typeof src === 'string' ? img(src, 'rlogo') : src, el('span', { text }), el('b', { class: cls, text: v }));
    // 투자로 번 돈과 보너스를 나눠서 보여 줘요
    const inv = r.stocks.map((s) => line(logo(s.co, 'rlogo'), `${coOf(s.co).name} ${s.qty ? `${s.qty}${s.co === 'etf' ? '개' : '주'}` : '(모두 팔았어요)'}`, `${signed(s.diff)}원`, dir(s.diff)));
    if (r.interest) inv.push(line('/img/co/bank.png', '예금 이자', `+${num(r.interest)}원`, 'up'));
    for (const it of r.items) inv.push(line('/img/fx/gift.png', `🎁 ${coOf(it.co).name} 배당금${it.per ? ` (${num(it.per)}원 × ${it.qty}주)` : ''}`, `+${num(it.dividend)}원`, 'up'));
    if (r.fee) inv.push(line('/img/fx/coins.gif', '🧾 거래 수수료 (오늘 사고판 것)', `${signed(-r.fee)}원`, 'down'));
    if (r.hintCost) inv.push(line('/img/fx/megaphone.png', '소문 확인권', `${signed(-r.hintCost)}원`, 'down'));
    if (!r.stocks.length) inv.unshift(el('li', { class: 'miss' }, icon('info'), el('span', { text: '가진 주식이 없어서 주가 변화의 영향을 받지 않았어요.' })));
    const bon = [];
    if (r.quizBonus) bon.push(line('/img/fx/quiz.png', `퀴즈 보너스${r.boost ? ' (역전 찬스 2배)' : ''}`, `+${num(r.quizBonus)}원`, 'gold'));
    if (r.pred) {
      const name = coOf(r.pred.co).name;
      const act = r.pred.actual === 'up' ? '올랐어요' : r.pred.actual === 'down' ? '내렸어요' : '그대로였어요';
      const text = !r.pred.dir ? `예측: 고르지 않았어요 (${name} ${act})` : `예측: ${name} ${r.pred.dir === 'up' ? '▲ 오른다' : '▼ 내린다'} → ${act}`;
      bon.push(line('/img/fx/target.png', text, r.pred.ok ? `+${num(r.pred.reward)}원` : r.pred.dir ? '빗나감' : '-', r.pred.ok ? 'gold' : 'flat', r.pred.ok ? '' : 'miss'));
    }
    bon.push(line('/img/fx/target.png', `미션: ${r.mission.title}`, r.mission.ok ? `+${num(r.mission.reward)}원` : '실패', r.mission.ok ? 'gold' : 'flat', r.mission.ok ? '' : 'miss'));
    const beat = r.inv > r.cpi.rate;
    const head = (cls, t, v, p) => el('div', { class: `rs-h ${cls}` }, el('span', { text: t }), el('b', { class: cls === 'inv' ? dir(r.invDiff) : 'gold', text: `${v ? signed(v) : 0}원` }), p ? el('em', { class: `chg ${dir(r.inv)}`, text: p }) : null);
    return el(
      'section',
      { class: `card myres ${d}` },
      el('h3', {}, img(r.diff >= 0 ? '/img/fx/moneybag.gif' : '/img/fx/chart.gif', 'hico'), `${S.practice ? '연습 날' : `${r.day}일째`} 나의 결과`),
      el('div', { class: 'resbig' }, totalEl),
      el('p', { class: 'muted center', text: `전 재산 ${wonKo(r.before)} → ${wonKo(r.after)}` }),
      r.star ? el('p', { class: 'starline' }, el('b', { text: `${'⭐'.repeat(r.star)} 오늘의 투자왕!` }), ` 별 ${r.star}개를 받았어요.`) : null,
      head('inv', '📈 투자로 번 돈', r.invDiff, pct(r.inv)),
      easy() ? null : el('p', { class: `daybeat ${beat ? 'win' : 'lose'}`, text: `오늘 물가 +${r.cpi.rate}%${beat ? '보다 더 불렸어요. 👍' : '를 넘지 못했어요.'}` }),
      el('ul', { class: 'reslist' }, inv),
      head('bon', easy() ? '🎁 예측·퀴즈·미션 보너스' : '🎁 퀴즈·미션 보너스', r.bonus),
      el('ul', { class: 'reslist' }, bon)
    );
  }
  // 여러 회사에 되풀이되는 까닭은 짧은 이름표로만
  const whyTags = (c) => el('div', { class: 'wtags' }, c.tags.map((t) => el('span', { class: `wt ${t.k}`, text: t.t })));
  function priceResultCard() {
    const res = S.result;
    const box = el('section', { class: 'card pres' }, el('h3', {}, img('/img/fx/growth.gif', 'hico'), '오늘 주가는 왜 움직였을까?'));
    const head = (c) => el('div', { class: 'pr-h' }, logo(c.co, 'rlogo'), el('b', { text: coOf(c.co).name }), (ME.hold[c.co] || 0) > 0 ? el('em', { class: 'mineco', text: '내 주식' }) : null, el('span', { class: 'pr-p' }, `어제 ${num(c.yclose)} → ${c.from === c.yclose ? '' : `아침 ${num(c.from)} → `}마감 `, el('b', { text: num(c.to) })), el('span', { class: `chg ${dir(c.pct)}`, text: `${arrow(c.pct)} ${pct(c.pct)}` }), c.limit ? el('em', { class: `lim ${c.limit}`, text: c.limit === 'up' ? '상한가!' : '하한가' }) : null);
    const told = res.changes.filter((c) => c.reasons.length);
    const quiet = res.changes.filter((c) => !c.reasons.length);
    for (const n of res.notes) box.append(el('div', { class: `note ${n.k}` }, el('b', { text: n.t }), el('span', { text: n.d })));
    for (const c of told) box.append(el('div', { class: `pr ${dir(c.pct)}` }, head(c), whyTags(c), ...c.reasons.map((t) => el('p', { text: t }))));
    if (res.etf && S.etf) box.append(el('div', { class: `pr etfrow ${dir(res.etf.pct)}` }, head({ ...res.etf, reasons: [] }), el('p', { text: '🧺 묶음 상품은 담긴 8개 회사의 가격을 따라 움직여요. 한 회사가 크게 떨어져도 나머지가 받쳐 줘서 덜 흔들려요.' })));
    if (quiet.length)
      box.append(
        el('p', { class: 'quiet-h' }, el('b', { text: '회사 소식 없이 움직인 곳' }), el('small', { text: `${quiet.some((c) => c.tags.some((t) => t.k === 'macro')) ? '오늘은 경제 뉴스가 모든 회사를 함께 움직였어요.' : '특별한 소식이 없어도 주가는 날마다 조금씩 출렁여요.'}` })),
        el('div', { class: 'quiet' }, quiet.map((c) => el('div', { class: `pr ${dir(c.pct)}` }, head(c), c.tags.length ? whyTags(c) : null)))
      );
    return box;
  }
  // ── 오늘의 주식 개념 (선반영 / 분산 투자) ──
  function lessonCard() {
    const L = S.result.lesson;
    const mine = ME.dayResult?.lesson;
    const co = coOf(L.co);
    const box = el('section', { class: `card lesson ${L.kind}` }, el('div', { class: 'keyrib', text: '⭐ 꼭 기억해요!' }));
    const append = box.append.bind(box);
    box.append = (...xs) => append(...xs.filter((x) => x != null)); // 빈 칸(null)은 건너뛰어요
    if (L.kind === 'macro') {
      // 심화 모드 경제 뉴스: 같은 뉴스에 회사마다 얼마나 움직였는지
      const rows = [...L.items].sort((a, b) => a.risk - b.risk);
      const maxAbs = Math.max(4, ...rows.map((r) => Math.abs(r.macro)));
      const myPct = ME.dayResult?.stockPct;
      const heldAny = ME.dayResult?.spread > 0;
      box.append(
        el('h3', {}, img('/img/fx/bulb.gif', 'hico'), `오늘의 주식 개념: ${L.topic}`),
        el('p', { class: 'lead' }, L.tag === 'good' ? '📈 ' : '📉 ', el('b', { text: L.title })),
        L.clock ? T.clockRing(S.clock) : null,
        ...signs(L),
        T.flowSteps(L.flow),
        L.simple ? null : el('small', { class: 'muted', text: '경제 뉴스 때문에 움직인 만큼 (위에서부터 위험도 낮은 순)' }),
        L.simple ? null : el(
          'div',
          { class: 'wbars mbars-s' },
          rows.map((r) => el('div', { class: `wb${r.why ? ' split' : ''}${(ME.hold[r.co] || 0) > 0 ? ' myco' : ''}` }, logo(r.co, 'wlogo'), el('span', { class: 'wl', text: `${coOf(r.co).name}${(ME.hold[r.co] || 0) > 0 ? ' ★' : ''}` }), el('span', { class: 'wtrack' }, el('i', { class: dir(r.macro), style: { width: `${(Math.abs(r.macro) / maxAbs) * 50}%`, [r.macro >= 0 ? 'left' : 'right']: '50%' } })), el('b', { class: dir(r.macro), text: pct(r.macro) })))
        ),
        ...rows.filter((r) => r.why).map((r) => el('p', { class: 'whyline' }, '🔎 ', el('b', { text: `${coOf(r.co).name}: ` }), r.why)),
        el('p', { class: 'concept', text: L.point }),
        el('p', { class: 'saying', text: L.say }),
        el('p', { class: 'mine-l', text: heldAny ? `★ = 내 주식. 오늘 내 주식은 주가 때문에 ${pct(myPct)} ${myPct >= 0 ? '늘었어요.' : '줄었어요.'}${L.rate && L.rate.to > L.rate.from ? ' 예금 이자가 올랐으니 예금도 생각해 봐요!' : ''}` : `나는 오늘 주식이 없었어요.${L.rate ? ` 예금 이자는 이제 하루 ${L.rate.to}%예요.` : ''}` })
      );
      return box;
    }
    if (L.kind === 'bubble') {
      const ps = L.prices;
      box.append(
        el('h3', {}, img('/img/fx/bulb.gif', 'hico'), '오늘의 주식 개념: 거품'),
        el('p', { class: 'lead' }, '쑥쑥 오르던 ', el('b', { text: co.name }), ' 주가가 ', el('b', { class: 'down', text: `하루 만에 ${pct(L.pct)}!` })),
        el('div', { class: 'bubpath' }, ps.map((v, i) => el('span', { class: i === ps.length - 1 ? 'down' : '' }, num(v))).flatMap((x, i) => (i ? [el('i', { text: '→' }), x] : [x]))),
        el(
          'ol',
          { class: 'steps3' },
          el('li', {}, el('b', { text: '① 부풀기' }), el('span', { text: L.cause === 'news' ? `좋은 소식으로 오르자 친구들이 계속 따라 사서 며칠 만에 +${L.rise}%! 기대가 소식보다 더 크게 부풀었어요.` : `친구들이 며칠째 몰려 사서 +${L.rise}%! "다들 사니까 나도!" 하며 따라 샀어요.` })),
          el('li', {}, el('b', { text: '② 꺼짐' }), el('span', { text: L.cause === 'news' ? '좋은 소식은 진짜였지만, 기대만큼의 값어치는 아니었어요. 누군가 팔기 시작하자 다들 팔려고 해서 한꺼번에 무너졌어요.' : '회사가 그만큼 좋아진 건 아니었어요. 누군가 팔기 시작하자 다들 팔려고 해서 한꺼번에 무너졌어요.' }))
        ),
        el('p', { class: 'concept' }, el('b', { text: '거품' }), ' = 회사의 실제 가치보다 기대와 인기 때문에 가격이 너무 오른 것. ', el('b', { text: '언제 꺼질지 아무도 모르지만, 꺼질 때는 아주 빠르게 떨어져요.' })),
        el('p', { class: 'saying', text: '💬 모두가 흥분해서 살 때, 한 번 더 생각하기' }),
        mine && mine.kind === 'bubble' ? el('p', { class: 'mine-l', text: mine.heldWarn && !mine.holdNow ? '🎉 나는 거품 경고를 보고 꺼지기 전에 팔았어요!' : mine.holdNow ? '😢 나는 거품이 꺼질 때 이 주식을 들고 있었어요.' : '나는 이번에는 이 주식이 없었어요.' }) : null
      );
      return box;
    }
    if (L.kind === 'pricedin') {
      const [p0, p1, p2] = L.prices;
      box.append(
        el('h3', {}, img('/img/fx/bulb.gif', 'hico'), L.beat ? '오늘의 주식 개념: 선반영과 새 정보' : '오늘의 주식 개념: 선반영'),
        L.beat
          ? el('p', { class: 'lead' }, '어제 예고로 이미 올랐는데, ', el('b', { text: co.name }), ' 주가가 오늘 ', el('b', { class: 'up', text: '또 올랐어요!' }), ' 왜 그럴까요?')
          : el('p', { class: 'lead' }, '좋은 소식이 나왔는데 ', el('b', { text: co.name }), ' 주가가 ', el('b', { class: 'down', text: '내렸어요!' }), ' 왜 그럴까요?'),
        el(
          'ol',
          { class: 'steps3' },
          el('li', {}, el('b', { text: '어제 (예고)' }), el('span', { text: `"내일 좋은 발표가 있대!" → 미리 사는 사람이 몰려서 ${num(p0)} → ${num(p1)}원` }), el('em', { class: 'up', text: `${arrow(L.prePct)} ${pct(L.prePct)}` })),
          L.beat
            ? el('li', {}, el('b', { text: '오늘 (발표)' }), el('span', { text: `결과가 모두의 예상보다 훨씬 좋았어요! 아무도 몰랐던 "더 좋은 부분"은 새 정보라서 → ${num(p1)} → ${num(p2)}원` }), el('em', { class: 'up', text: `${arrow(L.pct)} ${pct(L.pct)}` }))
            : el('li', {}, el('b', { text: '오늘 (발표)' }), el('span', { text: `모두 이미 아는 소식이라 새로 살 사람은 적고, 미리 산 사람은 "이제 팔자!" → ${num(p1)} → ${num(p2)}원` }), el('em', { class: 'down', text: `${arrow(L.pct)} ${pct(L.pct)}` }))
        ),
        L.beat
          ? el('p', { class: 'concept' }, el('b', { text: '선반영(미리 반영)' }), ' = 예상한 만큼은 발표 전에 이미 주가에 들어가 있어요. 그래서 주가를 다시 움직이는 건 ', el('b', { text: '아무도 예상 못 한 새 정보예요.' }))
          : el('p', { class: 'concept' }, el('b', { text: '선반영(미리 반영)' }), ' = 사람들이 미리 알게 된 소식은 발표 전에 이미 주가에 들어가 있어요. 그래서 ', el('b', { text: '모두가 아는 좋은 소식은 더 이상 나에게 기회가 아닐 수 있어요.' })),
        el('p', { class: 'saying' }, L.beat ? '💬 주가는 "좋은 소식"보다 "예상보다 좋은 소식"에 움직여요' : '💬 "소문에 사고, 뉴스에 팔아라"'),
        mine
          ? el(
              'p',
              { class: 'mine-l' },
              L.beat
                ? mine.sold
                  ? '😅 나는 오늘 팔았어요. 발표가 예상보다 훨씬 좋아서 더 오를 기회를 놓쳤어요. 뉴스 제목의 "예상보다"를 잘 봐야 했어요!'
                  : mine.heldPreview && mine.holdNow
                    ? '🎉 나는 예고 날 사서 계속 들고 있었어요. 기대 이상 발표로 또 올랐어요!'
                    : mine.holdNow
                      ? '🎉 나는 "예상보다 좋다"는 발표를 보고 샀어요. 새 정보를 잘 읽었어요!'
                      : '나는 이번에는 이 회사 주식이 없었어요.'
                : mine.sold
                  ? '🎉 나는 예고 날 사서 오늘 팔았어요. 선반영을 제대로 이용했어요!'
                  : mine.heldPreview && mine.holdNow
                    ? '😅 나는 예고 날 샀지만 오늘까지 들고 있었어요. 어제 번 돈 일부가 줄었어요.'
                    : mine.holdNow
                      ? '😢 나는 좋은 발표를 보고 오늘 샀어요. 이미 다 오른 뒤라 늦었어요.'
                      : '나는 이번에는 이 회사 주식이 없었어요.'
            )
          : null
      );
    } else {
      const sp = L.spread;
      const row = (label, g, cls) => el('div', { class: `cmp ${cls}` }, el('b', { text: label }), g ? el('span', {}, '가장 크게 잃은 친구 ', el('em', { class: `${dir(g.worst)} big`, text: pct(g.worst) }), ` · 평균 ${pct(g.avg)} · ${g.n}명`) : el('span', { class: 'muted', text: '이렇게 한 친구가 없었어요' }));
      box.append(
        el('h3', {}, img('/img/fx/bulb.gif', 'hico'), '오늘의 주식 개념: 분산 투자'),
        el('p', { class: 'lead' }, '⚡ 깜짝 속보! ', el('b', { text: L.title }), ' → ', el('b', { class: 'down', text: `${co.name} ${pct(L.pct)}` })),
        el('p', { class: 'muted', text: '아침 뉴스에도 없던 일이라 아무도 미리 알 수 없었어요.' }),
        row('🥚 한 회사에만 (몰빵)', sp.one, 'one'),
        row('🧺 3곳 이상 나눠 담기', sp.many, 'many'),
        el('p', { class: 'concept' }, el('b', { text: '분산 투자' }), ' = 여러 회사에 나눠서 투자하는 것. 한 회사에 갑자기 나쁜 일이 생겨도 ', el('b', { text: '다른 회사들이 받쳐 줘서 크게 망하지 않아요.' })),
        el('p', { class: 'saying' }, '💬 "달걀을 한 바구니에 담지 마라"'),
        mine ? el('p', { class: 'mine-l' }, mine.hit ? (mine.spread >= 3 ? `나는 ${co.name} 주식이 있었지만 ${mine.spread}곳에 나눠 담아서 덜 다쳤어요. 🧺` : `나는 ${co.name} 주식이 있었고 나눠 담지 않아서 크게 다쳤어요. 😢`) : mine.spread >= 3 ? `나는 ${mine.spread}곳에 나눠 담았어요. 🧺` : `나는 ${co.name} 주식이 없어서 다행히 피했어요. 운이 좋았어요!`) : null
      );
    }
    return box;
  }
  // ── 몰빵 vs 나눠 담기 (매일) ──
  function spreadCard() {
    const sp = S.result.spread;
    if (!sp || (!sp.one && !sp.many) || S.result.lesson?.kind === 'shock') return el('span');
    const mine = ME.dayResult;
    const g = (label, x) => el('div', { class: 'sg' }, el('b', { text: label }), x ? el('span', {}, `평균 `, el('em', { class: dir(x.avg), text: pct(x.avg) })) : el('span', { class: 'muted', text: '없음' }), x ? el('small', {}, '최고 ', el('em', { class: dir(x.best), text: pct(x.best) }), ' · 최저 ', el('em', { class: dir(x.worst), text: pct(x.worst) })) : null);
    return el(
      'section',
      { class: 'card spreadc' },
      el('h3', {}, img('/img/fx/coins.gif', 'hico'), '오늘 몰빵 vs 나눠 담기', el('small', { text: '주가 때문에 변한 정도' })),
      el('div', { class: 'sgrid' }, g('🥚 한 회사만', sp.one), g('🧺 3곳 이상', sp.many)),
      el('p', { class: 'muted', text: `몰빵은 크게 벌 수도, 크게 잃을 수도 있어요. 나눠 담으면 최고·최저의 차이가 작아져요(덜 출렁여요).${mine ? ` (나는 오늘 ${mine.spread}곳에 투자)` : ''}` })
    );
  }
  function classTopCard() {
    const res = S.result;
    return el(
      'section',
      { class: 'card topcard' },
      el('h3', {}, img('/img/fx/trophy.png', 'hico'), '우리 반 TOP 5', el('small', { text: '전 재산 순서' })),
      res.stars.length ? el('div', { class: 'mvp' }, img('/img/fx/crown.png', 'rlogo'), el('div', {}, el('small', { text: '오늘의 투자왕 (하루 투자 수익률)' }), ...res.stars.slice(0, 5).map((k) => el('div', {}, '⭐'.repeat(k.star), ' ', el('b', { text: k.name }), ` ${pct(k.pct)}`)))) : null,
      el('ol', { class: 'toplist' }, res.top.map((t) => el('li', { class: t.name === ME.name ? 'me' : '' }, el('i', { class: 'medal', text: t.rank }), avatar(t.animal, 'av sm'), el('b', {}, t.name, t.stars ? el('small', { text: ` ⭐${t.stars}` }) : null), el('span', { class: 'tm' }, el('b', { text: wonKo(t.total) }), el('small', {}, '투자 ', el('em', { class: dir(t.inv), text: pct(t.inv) })))))),
      easy() ? (res.pred ? el('p', { class: 'muted center', text: `🤔 오늘 예측을 맞힌 친구 ${res.pred.ok}명 / ${S.playerCount}명` }) : null) : el('p', { class: 'muted center', text: `🍜 지금 물가를 이기는 친구 ${res.beat}명 / ${S.playerCount}명` }),
      el('p', { class: 'muted center', text: S.day >= S.days ? '선생님이 최종 결과를 발표할 거예요!' : '선생님이 다음 날로 넘기면 새 뉴스가 나와요.' })
    );
  }
  function finalCards() {
    const f = S.final;
    const me = f.list.find((x) => x.name === ME.name);
    const wrap = el('section', { class: 'card final' });
    const all = el('section', { class: 'card final' });
    const add = (box, ...xs) => box.append(...xs.filter(Boolean));
    add(
      wrap,
      el('img', { class: 'final-art', src: '/illustrations/win.svg', alt: '' }),
      el('h3', { class: 'center' }, `나는 ${me ? T.rankText(me.rank, me.tie) : '-'}!`),
      me?.stars ? el('p', { class: 'center starline' }, `⭐ 오늘의 투자왕 별 ${me.stars}개`) : null,
      el('p', { class: 'resbig' }, el('b', { class: 'big', text: won(me?.total || 0) })),
      el('div', { class: 'journey' }, el('small', { text: '나의 자산 그래프' }), spark(ME.history, { w: 300, h: 90, dots: true })),
      f.cpi && me ? el('div', { class: `cpiverdict ${me.beat ? 'win' : 'lose'}` },
        el('b', { text: me.beat ? '🎉 물가를 이겼어요!' : '😢 물가를 못 이겼어요' }),
        el('div', { class: 'cvrow' }, el('span', {}, el('small', { text: '📈 내 투자' }), el('b', { class: dir(me.inv), text: pct(me.inv) })), el('i', { text: me.beat ? '>' : '<' }), el('span', {}, el('small', { text: '🍜 물가' }), el('b', { text: pct(f.cpi.pct) }))),
        el('small', { text: `라면 한 봉지 ${num(f.cpi.start)}원 → ${num(f.cpi.now)}원. 예금만 했다면 ${pct(f.cpi.depositOnly)}. 퀴즈·미션 보너스 ${wonKo(me.bonus)}은 빼고 계산했어요. 우리 반 ${f.list.length}명 중 ${f.cpi.beat}명이 물가를 이겼어요.` })
      ) : null,
      f.fee ? el('p', { class: 'feesum' }, '🧾 내가 낸 거래 수수료 ', el('b', { text: won(ME.feePaid) }), el('small', { text: ` · 우리 반 모두 ${won(f.fee.total)}. 자주 사고팔수록 수수료가 쌓여요.` })) : null
    );
    add(
      all,
      el('h4', {}, '시상대'),
      el('div', { class: 'podium' }, [1, 0, 2].map((i) => (f.podium[i] ? el('div', { class: `pod p${i + 1}` }, avatar(f.podium[i].animal, 'av'), el('b', { text: f.podium[i].name }), el('span', { text: wonKo(f.podium[i].total) }), el('small', { text: `투자 ${pct(f.podium[i].inv)}` }), el('i', { text: f.podium[i].rank })) : null))),
      el('h4', {}, '특별상'),
      el('div', { class: 'awards' }, f.awards.map((a) => el('div', { class: 'award' }, avatar(a.animal, 'av sm'), el('div', {}, el('b', { text: a.title }), el('span', { text: `${a.name} · ${a.value}` }))))),
      f.learned.length ? el('div', { class: 'learned' }, el('h4', {}, '📘 우리가 배운 경제 지식'), el('ol', {}, f.learned.map((x) => el('li', {}, el('b', { text: x.topic }), el('span', { text: x.say }), el('small', { text: `${x.day}일째` }))))) : null,
      whatIf(f),
      easy() ? el('div', { class: 'reflect' }, el('h4', {}, icon('lightbulb'), '생각해 보기'), el('ol', {}, el('li', { text: '좋은 소식이 나왔는데 주가가 내린 날이 있었나요? 왜 그랬을까요?' }), el('li', { text: '깜짝 속보 날, 한 회사에만 넣은 친구와 나눠 담은 친구는 어떻게 달랐나요?' }), el('li', { text: '예금과 주식은 무엇이 다를까요? 나는 어떻게 나눴나요?' }), el('li', { text: '내가 가장 잘한 선택은 무엇인가요? 다시 한다면 무엇을 바꿀까요?' }))) :
      el('div', { class: 'reflect' }, el('h4', {}, icon('lightbulb'), '생각해 보기'), el('ol', {}, el('li', { text: '좋은 소식이 나왔는데 주가가 내린 날이 있었죠? 왜 그랬을까요? (선반영, 예상 밖의 새 소식)' }), el('li', { text: '깜짝 속보 날, 한 회사에 몰빵한 친구와 나눠 담은 친구는 어떻게 달랐나요?' }), el('li', { text: '장중 속보가 나왔을 때 나는 어떻게 했나요? 서둘러 사고판 것이 도움이 되었나요?' }), el('li', { text: '소문을 믿고 투자했을 때 어땠나요?' }), el('li', { text: '예금만 한 돈은 왜 물가를 못 이겼을까요? 물가를 이긴 친구는 어떻게 투자했나요?' }), el('li', { text: '진짜 주식 투자를 한다면 무엇을 조심해야 할까요?' })))
    );
    return [wrap, all];
  }

  // 만약에 실험: 첫날 한 회사에 몰빵 vs 6곳에 똑같이 나눠 담기
  function whatIf(f) {
    if (!f.whatif) return null;
    const rows = [...f.companies.map((c) => ({ label: coOf(c.co).name, co: c.co, v: c.pct })), { label: '나눠 담기', v: f.whatif.split, split: true }].sort((a, b) => b.v - a.v);
    const maxAbs = Math.max(5, ...rows.map((r) => Math.abs(r.v)));
    return el(
      'div',
      { class: 'whatif' },
      el('h4', {}, `만약에… 첫날 100만 원을 전부 한 회사에 넣었다면?${S.on?.div ? ' (받은 배당금까지)' : ''}`),
      el('div', { class: 'wbars' }, rows.map((r) => el('div', { class: `wb${r.split ? ' split' : ''}` }, r.co ? logo(r.co, 'wlogo') : el('span', { class: 'wlogo', text: '🧺' }), el('span', { class: 'wl', text: r.label }), el('span', { class: 'wtrack' }, el('i', { class: dir(r.v), style: { width: `${(Math.abs(r.v) / maxAbs) * 50}%`, [r.v >= 0 ? 'left' : 'right']: '50%' } })), el('b', { class: dir(r.v), text: pct(r.v) })))),
      el('p', { class: 'muted', text: '1등 회사를 미리 알았다면 몰빵이 최고예요. 하지만 아무도 미리 알 수 없어요! 나눠 담으면 1등은 못 해도 꼴찌 회사의 큰 손해는 피할 수 있어요.' })
    );
  }

  // ── 배지 선반 ──
  function drawBadges() {
    const shelf = $('#badgeShelf');
    shelf.hidden = !ME.badges.length;
    const key = ME.badges.join(',');
    if (shelf.dataset.k === key) return;
    shelf.dataset.k = key;
    $('#badges').replaceChildren(...ME.badges.map((b) => S.badges[b] && el('div', { class: 'bdg', title: S.badges[b].desc }, img(`/img/${S.badges[b].img}`, 'bimg'), el('small', { text: S.badges[b].name }))));
  }

  // ───────────────────── 사고팔기 창 ─────────────────────
  function openSheet(co) {
    SFX.play('tap');
    bankSide = null;
    sheetCo = co;
    sheetSide = (ME.hold[co] || 0) > 0 && S.phase === 'trade' && ME.cash < coOf(co).price ? 'sell' : 'buy';
    sheetQty = 1;
    $('#sheet').hidden = false;
    document.body.classList.add('noscroll');
    drawSheet();
  }
  function closeSheet() {
    sheetCo = null;
    bankSide = null;
    $('#sheet').hidden = true;
    document.body.classList.remove('noscroll');
  }
  for (const n of document.querySelectorAll('[data-close]')) n.addEventListener('click', closeSheet);
  document.addEventListener('keydown', (e) => e.key === 'Escape' && closeSheet());

  function maxQty() {
    const c = coOf(sheetCo);
    return sheetSide === 'buy' ? Math.floor(ME.cash / (c.price * (1 + (S.fee || 0) / 100))) : ME.hold[sheetCo] || 0;
  }
  function drawSheet() {
    const c = coOf(sheetCo);
    if (!c) return closeSheet();
    const mine = ME.hold[c.id] || 0;
    const avgP = ME.avg[c.id];
    const open = S.phase === 'trade';
    const max = maxQty();
    sheetQty = Math.max(1, Math.min(sheetQty, Math.max(1, max)));
    const cost = sheetQty * c.price;
    const fee = feeOf(cost);
    const d = c.price - c.prev;
    sheetPrice = c.price;
    const live = open && Math.abs(c.gap) >= 0.5;
    const news = S.phase === 'news' || open ? S.news.filter((n) => n.co === c.id && n.kind !== 'bubble') : [];
    const flash = open ? S.flashes.find((f) => f.co === c.id) : null;
    const body = $('#sheetBody');
    body.className = open ? 'sh-body open' : 'sh-body';
    const step = (delta, label) => el('button', { type: 'button', class: 'stepb', onclick: () => { sheetQty = Math.max(1, Math.min(Math.max(1, max), sheetQty + delta)); SFX.play('tap'); drawSheet(); } }, label);
    const after = sheetSide === 'buy' ? ME.cash - cost - fee : ME.cash + cost - fee;
    const can = open && max >= 1 && sheetQty <= max;
    const parts = [
      el('div', { class: 'sh-head', '--c': c.color }, logo(c.id, 'shlogo'), el('div', {}, el('h2', { id: 'sheetTitle', text: c.name }), el('small', {}, c.etf ? c.sector : `${c.sector} · 위험 ${c.riskLabel}`)), el('div', { class: 'sh-price' }, el('b', { text: won(c.price) }), el('span', { class: `chg ${dir(d)}`, text: c.history.length < 2 ? '첫날 가격' : open ? (d ? `오늘 아침보다 ${arrow(d)} ${pct((d / c.prev) * 100)}` : '오늘 시작 가격') : `${S.phase === 'news' ? '어제' : '오늘'} 장중 ${arrow(d)} ${pct((d / c.prev) * 100)}` }))),
      el('div', { class: 'sh-mine' }, mine ? el('span', {}, `내 주식 `, el('b', { text: `${mine}${c.etf ? '개' : '주'}` }), ` · 평균 ${won(avgP)}에 샀어요 · `, el('b', { class: dir(c.price - avgP), text: `${signed((c.price - avgP) * mine)}원` })) : el('span', { text: c.etf ? '아직 묶음 상품이 없어요.' : '아직 이 회사 주식이 없어요.' }), el('span', {}, icon('users-three'), ` ${c.etf ? '가진 친구' : '주주'} ${c.holders}명`)),
      news.length || live || flash
        ? el(
            'div',
            { class: 'sh-news' },
            flash ? el('p', {}, '⚡ ', el('b', { text: flash.title }), ' ', el('em', { class: dir(flash.pct), text: pct(flash.pct) })) : null,
            ...news.map((n, i) => el('p', {}, T.newsMarks(S.news, c.id)[i] || '📰', ' ', n.title)),
            live ? el('p', { class: 'why' }, '🌙 밤사이 ', el('b', { class: dir(c.gap), text: pct(c.gap) }), ` ${c.gapWhy.join(' ')}`) : null
          )
        : null,
      open
        ? el(
            'div',
            { class: 'trade' },
            el('div', { class: 'tabs', role: 'tablist' }, ['buy', 'sell'].map((sd) => el('button', { type: 'button', role: 'tab', 'aria-selected': String(sheetSide === sd), class: `tab ${sd}${sheetSide === sd ? ' on' : ''}`, onclick: () => { sheetSide = sd; sheetQty = 1; SFX.play('tap'); drawSheet(); } }, sd === 'buy' ? '사기' : '팔기'))),
            el('div', { class: 'qty' }, step(-10, '−10'), step(-1, '−'), el('b', { class: 'qn' }, `${sheetQty}`, el('small', { text: c.etf ? '개' : '주' })), step(1, '+'), step(10, '+10')),
            el('div', { class: 'qtyq' }, el('button', { type: 'button', class: 'btn sec sm', disabled: max < 1, onclick: () => { sheetQty = Math.max(1, Math.floor(max / 2)); drawSheet(); } }, '절반'), el('button', { type: 'button', class: 'btn sec sm', disabled: max < 1, onclick: () => { sheetQty = Math.max(1, max); drawSheet(); } }, `최대 ${max}${c.etf ? '개' : '주'}`)),
            el('div', { class: 'calc' }, el('span', { text: `${num(c.price)}원 × ${sheetQty}${c.etf ? '개' : '주'} =` }), el('b', { text: won(cost) })),
            S.fee ? el('p', { class: 'feeline' }, `🧾 거래 수수료 ${S.fee}% `, el('b', { text: `−${won(fee)}` }), el('small', { text: ' 사고팔 때마다 내요' })) : null,
            el('p', { class: 'aftercash' }, `${sheetSide === 'buy' ? '사고 나면' : '팔고 나면'} 현금 `, el('b', { class: after < 0 ? 'down' : '', text: won(after) })),
            el('div', { class: 'sh-go' },
            max < 1 ? el('p', { class: 'warnline', text: sheetSide === 'buy' ? '현금이 부족해서 1주도 살 수 없어요.' : '팔 주식이 없어요.' }) : null,
            el('button', { type: 'button', class: `btn big full ${sheetSide}`, disabled: !can, onclick: doTrade }, icon(sheetSide === 'buy' ? 'hand-coins' : 'coins'), `${sheetQty}${c.etf ? '개' : '주'} ${sheetSide === 'buy' ? '사기' : '팔기'}`))
          )
        : el('p', { class: 'closed' }, icon('lock'), S.phase === 'news' ? '아직 장이 열리지 않았어요. 뉴스를 읽고 기다려요!' : '지금은 장이 닫혀 있어요.'),
      el('div', { class: 'sh-more' }, el('div', { class: 'sh-chart' }, spark(c.history, { w: 320, h: 70, dots: true }), el('small', { text: `지금까지의 ${c.etf ? '값' : '주가'} (${c.history.length}개)` })), el('p', { class: 'about', text: c.about }), divInfo(c)),
    ];
    body.replaceChildren(...parts.filter(Boolean));
    T.hydrateIcons(body);
  }
  // 배당 이야기: 배당 회사는 언제 얼마를, 성장 회사는 왜 없는지
  function divInfo(c) {
    if (!S.on?.div) return null;
    const when = S.nextDiv ? `다음 배당일: ${S.nextDiv}일째 장 마감${S.nextDiv === S.day ? ' (오늘!)' : ''}` : '이번 판에는 배당일이 더 없어요.';
    if (c.etf) return el('div', { class: 'divinfo' }, el('b', { text: '🎁 배당금' }), el('span', { text: `담긴 회사들이 배당금을 주면 묶음 상품 1개당 약 ${won(c.div)}을 받아요. ${when}` }));
    if (!c.div) return el('div', { class: 'divinfo grow' }, el('b', { text: '🚀 성장 회사' }), el('span', { text: '번 돈을 다시 연구에 써서 배당금이 없어요. 대신 회사가 크게 자라면 주가가 많이 오를 수 있어요. 좋은 소식이 나오면 크게 뛰지만, 그만큼 크게 떨어지기도 해요.' }));
    return el('div', { class: 'divinfo' }, el('b', { text: '🎁 배당 회사' }), el('span', { text: `배당일 장이 끝날 때 1주당 ${won(c.div)}을 받아요. ${when}${S.mode === 'adv' ? ' 배당금을 준 다음 날 아침에는 그만큼 주가가 내려서 시작해요(배당락).' : ''}` }));
  }
  let busy = false;
  function doTrade(e) {
    if (busy) return;
    busy = true;
    const btn = e.currentTarget;
    socket.emit('trade', { co: sheetCo, side: sheetSide, qty: sheetQty, price: sheetPrice }, (r) => {
      busy = false;
      if (!r?.ok) {
        SFX.play('error');
        T.shake(btn);
        return T.toast(r?.error || '거래하지 못했어요.', true);
      }
      const co = coOf(r.co);
      SFX.play(r.side === 'buy' ? 'buy' : 'sell');
      const unit = r.co === 'etf' ? '개' : '주';
      T.floatAt(btn, r.side === 'buy' ? `−${num(r.qty * r.price + (r.fee || 0))}원` : `+${num(r.qty * r.price - (r.fee || 0))}원`, r.side === 'buy' ? 'neg' : 'pos');
      T.toast(`${r.side === 'buy' ? `${co.name} ${r.qty}${unit}를 샀어요!${r.co === 'etf' ? ' 8개 회사에 나눠 담았어요.' : ' 이제 주주예요.'}` : `${co.name} ${r.qty}${unit}를 팔았어요.`}${r.fee ? ` (수수료 ${won(r.fee)})` : ''}`);
      sheetQty = 1;
      setTimeout(closeSheet, 450);
    });
  }

  // ───────────────────── 시계 ─────────────────────
  setInterval(() => {
    if (!S || S.phase !== 'trade') {
      SFX.setBgm(false);
      return;
    }
    const ms = S.paused ? S.remain : Math.max(0, endLocal - Date.now());
    const sec = Math.ceil(ms / 1000);
    $('#timeLeft').textContent = S.paused ? '멈춤' : `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
    const t = $('#timer');
    t.classList.toggle('warn', !S.paused && sec <= 10);
    SFX.setBgm(!S.paused, sec <= 10 ? 1 : sec <= 30 ? 0.5 : 0);
    if (!S.paused && sec <= 10 && sec > 0 && sec !== lastTickSec) {
      lastTickSec = sec;
      SFX.play('tick');
    }
  }, 200);
})();
