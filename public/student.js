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
  $('#helpTotal').onclick = () => T.toast('전 재산 = 현금 + 주식(지금 가격 × 주식 수) + 예금', false, 4200);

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
      setTimeout(() => T.coinRain(18, '/img/fx/moneybag.gif'), 400);
    }
  }
  // ⚡ 장중 속보: 위쪽에 잠깐 떠요
  let flashTimer = null;
  function showFlash(f) {
    const c = coOf(f.co);
    const mine = ME?.hold[f.co] || 0;
    const pop = $('#flashPop');
    const close = () => { pop.hidden = true; };
    pop.className = `flashpop ${dir(f.pct)}`;
    pop.replaceChildren(
      el('div', { class: 'fp-h' }, el('b', { text: '⚡ 장중 속보' }), mine ? el('em', { text: `내 주식 ${mine}주!` }) : null, el('button', { type: 'button', class: 'iconbtn', 'aria-label': '닫기', onclick: close }, icon('x'))),
      el('div', { class: 'fp-b' }, logo(f.co, 'clogo'), el('div', {}, el('b', { text: f.title }), el('p', { text: f.body }))),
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
    window.scrollTo({ top: 0, behavior: 'smooth' });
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
  const coOf = (id) => S.companies.find((c) => c.id === id);
  function stockValue() {
    return S.companies.reduce((s, c) => s + (ME.hold[c.id] || 0) * c.price, 0);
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
    const key = `${S.phase}:${S.day}:${revealing()}:${S.phase === 'result' && ME.dayResult?.day}`;
    if (key !== layoutKey) {
      layoutKey = key;
      buildLayout(revealing());
    }
    updateParts();
    drawBadges();
    if (sheetCo) drawSheet();
  }

  function drawHud() {
    $('#meAv').src = `/img/av/${ME.animal}.png`;
    $('#meName').textContent = ME.name;
    const chip = $('#dayChip');
    chip.replaceChildren();
    if (S.phase === 'lobby') chip.append('대기실');
    else if (S.phase === 'final') chip.append('게임 끝!');
    else chip.append(el('b', { text: `${S.day}일째` }), el('small', { text: ` / ${S.days}일` }));
    $('#timer').hidden = S.phase !== 'trade';
  }

  function drawWallet() {
    const t = $('#total');
    if (shown.total === null) t.textContent = won(ME.total);
    else if (shown.total !== ME.total) countUp(t, shown.total, ME.total, S.phase === 'result' ? 1200 : 600);
    shown.total = ME.total;
    const p = $('#totalPct');
    p.className = `chg ${dir(ME.pct)}`;
    p.textContent = `${arrow(ME.pct)} ${pct(ME.pct)} (시작 ${wonKo(S.startCash)}부터)`;
    $('#rank').textContent = ME.rank ? `${T.rankText(ME.rank, ME.tie)} / ${ME.of}명` : '-';
    $('#stars').hidden = !ME.stars;
    $('#stars').textContent = `⭐ ${ME.stars}`;
    $('#boostBar').hidden = !(ME.boost && (S.phase === 'news' || S.phase === 'trade'));
    $('#cash').textContent = wonKo(ME.cash);
    drawCpi();
    $('#stockVal').textContent = wonKo(stockValue());
    $('#deposit').textContent = wonKo(ME.deposit);
  }

  const PHASE_INFO = {
    lobby: { cls: 'lobby', ic: 'hand-waving', t: '친구들을 기다리는 중', d: '선생님이 시작하면 첫날 아침 뉴스가 나와요. 아래 게임 방법을 읽어 봐요!' },
    news: { cls: 'news', ic: 'newspaper', t: '아침 뉴스 시간', d: '아직 장이 닫혀 있어요. 뉴스를 읽고 어느 회사가 오를지 작전을 세워요. 퀴즈도 풀어요!' },
    trade: { cls: 'trade', ic: 'storefront', t: '장이 열렸어요!', d: '회사 카드를 눌러 주식을 사고팔아요. 장 중간에 ⚡ 속보가 나올 수도 있어요!' },
    result: { cls: 'result', ic: 'bell', t: '장 마감! 결과 발표', d: '오늘 주가가 어떻게 변했는지 확인해요.' },
    final: { cls: 'final', ic: 'trophy', t: '게임 끝! 최종 결과', d: '누가 우리 반 투자왕이 되었을까요?' },
  };

  function buildLayout(revealing) {
    const info = PHASE_INFO[S.phase];
    const b = $('#phaseBanner');
    b.className = `banner-card ${info.cls}`;
    b.replaceChildren(icon(info.ic, 'bic'), el('div', {}, el('b', { text: info.t }), el('span', { text: revealing ? '교실 TV를 봐요! 발표가 끝나면 여기에도 나와요.' : info.d })));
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
    const mc = $('#missionCard');
    if (mc) {
      const ok = ME.missionNow;
      mc.classList.toggle('ok', !!ok);
      $('#missionReward').textContent = `성공하면 +${won(myBonus(S.mission.reward))}`;
      $('#missionState').textContent = ok ? '지금 상태라면 성공! 장이 닫힐 때까지 유지해요.' : '아직 조건을 채우지 못했어요.';
    }
    const bank = $('#bankAmt');
    if (bank) bank.textContent = won(ME.deposit);
    const cnt = $('#playerCount');
    if (cnt) cnt.textContent = `지금 ${S.playerCount}명 입장`;
    const ml = $('#modeLine');
    if (ml) ml.hidden = S.mode !== 'adv';
  }

  // ── 게임 방법 ──
  // 물가 막대: 투자 성공 기준 (퀴즈·미션 보너스는 빼고, 투자로 불린 수익률 vs 물가 상승률)
  function drawCpi() {
    const bar = $('#cpiBar');
    if (!bar || !S.cpi) return;
    const c = S.cpi;
    let k;
    let parts;
    if (S.phase === 'lobby') {
      k = `l|${c.rate}`;
      parts = [el('span', { class: 'cb', text: '🍜' }), el('span', {}, '목표: ', el('b', { text: '물가 이기기!' }), ` 라면 1,000원이 매일 ${c.rate}%씩 올라요`)];
    } else {
      const win = ME.invPct > c.pct;
      const tie = Math.abs(ME.invPct - c.pct) < 0.05;
      k = `${c.now}|${ME.invPct.toFixed(1)}|${S.phase}`;
      parts = [
        el('span', { class: 'cb', text: '🍜' }),
        el('span', {}, `물가 ${pct(c.pct)}`, el('small', { text: ` (라면 ${num(c.now)}원)` })),
        el('span', { class: 'vs', text: 'vs' }),
        el('span', {}, '내 투자 ', el('b', { class: dir(ME.invPct), text: pct(ME.invPct) })),
        tie && S.phase !== 'final' ? el('em', { class: 'tie', text: '비기는 중' }) : el('em', { class: win ? 'win' : 'lose', text: S.phase === 'final' ? (win ? '이겼어요!' : '졌어요') : win ? '이기는 중' : '지는 중' }),
      ];
    }
    if (bar.dataset.k === k) return;
    bar.dataset.k = k;
    bar.replaceChildren(...parts);
  }
  function rulesCard() {
    const step = (ic, t, d) => el('div', { class: 'rstep' }, img(ic, 'rimg'), el('div', {}, el('b', { text: t }), el('span', { text: d })));
    return el(
      'section',
      { class: 'card rules' },
      el('h3', {}, icon('lightbulb'), '게임 방법'),
      el('p', { class: 'lead' }, '선생님께 ', el('b', { text: wonKo(S.startCash) }), `을 받아 ${S.days}일 동안 투자해요. 마지막 날 전 재산이 가장 많은 사람이 투자왕!`),
      step('/img/fx/news.png', '① 아침 뉴스', '회사 소식을 읽고 어느 회사가 오를지 생각해요. 소문은 거짓일 수도 있어요!'),
      step('/img/fx/stocks.png', '② 장 열림', '주식을 사면 그 회사의 주인(주주)이 돼요. 좋은 소식은 아침 가격에 이미 들어가 있기도 해요. 장 중간에 ⚡ 속보도 나와요!'),
      step('/img/fx/coins.gif', '③ 장 마감', '뉴스와 친구들의 사고팔기에 따라 주가가 바뀌어요. 많이 사면 오르고, 많이 팔면 내려요. 결과는 TV 발표가 끝나면 나와요.'),
      step('/img/fx/gift.png', '④ 보너스', `퀴즈를 맞히면 2만 원, 미션을 성공하면 3만 원! 예금은 매일 ${S.depositRate}% 이자가 붙어요.`),
      step('/img/fx/crown.png', '⭐ 오늘의 투자왕', `하루 수익률 1·2·3등은 별 3·2·1개! 그리고 ${S.boostDay}일째부터 순위가 아래쪽이면 🔥 역전 찬스로 보너스가 2배예요.`),
      el('div', { class: 'goalline' }, el('b', { text: '🎯 투자 성공 기준: 물가를 이겨라!' }), el('span', { text: `라면 한 봉지 1,000원이 매일 ${S.cpi?.rate ?? 1.3}%씩 올라요. 예금 이자(${S.depositRate}%)보다 빨라서 예금만으로는 못 이겨요. 게임이 끝났을 때 투자 수익률(퀴즈·미션 보너스 빼고)이 물가 상승률보다 높으면 성공!` })),
      el('div', { id: 'modeLine', class: 'modeline', hidden: S.mode !== 'adv' }, el('b', { text: '🌦️ 심화 모드' }), el('span', { text: '① 뉴스에 좋은/나쁜 표시가 없어요. 직접 판단해요! ② 금리·경기 같은 경제 뉴스는 위험도(●)에 따라 회사마다 다르게 움직이고, 금리가 오르면 예금 이자도 올라요. ③ 다 같이 한 회사만 계속 사면 거품이 생겨서 갑자기 꺼질 수 있어요!' })),
      el('p', { class: 'colornote' }, el('span', { class: 'up' }, '▲ 빨강 = 올랐어요'), el('span', { class: 'down' }, '▼ 파랑 = 내렸어요')),
      el('p', { id: 'playerCount', class: 'muted center' })
    );
  }

  // ── 뉴스 ──
  const TAG = { good: ['좋은 소식', 'good'], bad: ['나쁜 소식', 'bad'], rumor: ['소문 (확인 안 됨)', 'rumor'], hidden: ['좋을까? 나쁠까? 직접 판단!', 'hidden'], mixed: ['좋은 점 + 나쁜 점', 'mixed'], bubble: ['🫧 거품 경고', 'bubble'] };
  function newsSection(compact = false) {
    const box = el('section', { class: `newsbox${compact ? ' compact' : ''}` }, el('h3', { class: 'sec-h' }, img('/img/fx/news.png', 'hico'), `오늘의 뉴스`, el('small', { text: compact ? '다시 보기' : '꼭 읽어 봐요' })));
    for (const n of S.news) {
      const co = n.co ? coOf(n.co) : null;
      const [tagName, tagCls] = n.kind === 'macro' ? ['경제 뉴스 (모든 회사)', 'macro'] : n.kind === 'preview' ? ['예고 · 발표는 내일', 'preview'] : n.kind === 'reveal' ? ['발표 · 어제 예고된 소식', 'reveal'] : TAG[n.tag];
      box.append(
        el(
          'article',
          { class: `news ${tagCls}` },
          el('div', { class: 'n-top' }, co ? logo(co.id, 'nlogo') : img('/img/fx/megaphone.png', 'nlogo'), el('span', { class: `ntag ${tagCls}`, text: tagName }), co ? el('small', { text: co.name }) : null),
          el('h4', { text: n.title }),
          compact ? null : el('p', { text: n.body }),
          n.dividend ? el('p', { class: 'div' }, icon('gift'), `장이 끝날 때 이 주식을 가지고 있으면 1주당 ${won(n.dividend)}을 받아요!`) : null,
          compact ? null : el('p', { class: 'think' }, icon('lightbulb'), n.think),
          n.kind === 'rumor' && (S.phase === 'news' || S.phase === 'trade') ? el('div', { id: 'hintBox', class: 'hintbox' }) : null
        )
      );
    }
    return box;
  }
  // 소문 확인권: 돈을 조금 내고 소문이 어디서 나왔는지 알아봐요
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
    for (const c of S.companies) {
      const card = el('button', { type: 'button', class: 'co-card', 'data-co': c.id, '--c': c.color, onclick: () => openSheet(c.id) });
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
      el('div', { class: 'cc-l' }, logo(c.id, 'clogo'), el('div', {}, el('b', { text: c.name }), c.bubble ? el('em', { class: 'bubchip', text: '🫧 거품 주의' }) : null, el('small', {}, c.sector, ' · 위험 ', el('span', { class: `risk r${c.risk}`, text: '●'.repeat(c.risk) + '○'.repeat(4 - c.risk) })))),
      el('div', { class: 'cc-m' }, spark(c.history, { w: 90, h: 34 })),
      el('div', { class: 'cc-r' }, el('b', { class: 'price', text: num(c.price) }), el('span', { class: `chg ${dir(d)}`, text: c.history.length < 2 ? '첫날' : live && !d ? '시작 가격' : `${live && c.flash ? '⚡' : ''}${arrow(d)} ${pct(p)}` })),
      el(
        'div',
        { class: 'cc-b' },
        ...marks,
        live && Math.abs(c.gap) >= 0.5 ? el('span', { class: 'gapchip', title: '어제 마감 가격에서 오늘 아침 가격까지' }, '🌙 밤사이 ', el('b', { class: dir(c.gap), text: pct(c.gap) })) : null,
        el('span', { class: 'holders' }, icon('users-three'), `주주 ${c.holders}명`),
        S.phase === 'trade' ? pressureBar(c.pressure) : null,
        mine ? el('span', { class: 'mine' }, `내 주식 ${mine}주`, ME.avg[c.id] ? el('em', { class: dir(c.price - ME.avg[c.id]), text: ` ${pct(((c.price - ME.avg[c.id]) / ME.avg[c.id]) * 100)}` }) : null) : null
      )
    );
    card.classList.toggle('owned', mine > 0);
    if (prevPrice !== null && prevPrice !== c.price) T.bump(card);
    card.dataset.price = c.price;
  }
  function pressureBar(v) {
    const w = Math.min(50, Math.abs(v) * 12.5);
    return el('span', { class: 'press', title: '우리 반의 사자(빨강)·팔자(파랑) 분위기' }, el('i', { class: v >= 0 ? 'pu' : 'pd', style: { width: `${w}%`, [v >= 0 ? 'left' : 'right']: '50%' } }), el('small', { text: v > 0.3 ? '사자↑' : v < -0.3 ? '팔자↓' : '조용' }));
  }

  // ── 예금 ──
  function bankCard() {
    const open = S.phase === 'trade';
    const amt = (a) => () => bank('in', a);
    return el(
      'section',
      { class: 'card bank' },
      el('h3', {}, img('/img/co/bank.png', 'hico'), '든든은행 예금', el('small', { text: `매일 ${S.depositRate}% 이자 · 잃지 않아요` })),
      el('div', { class: 'bank-row' }, el('span', { text: '예금한 돈' }), el('b', { id: 'bankAmt', text: won(ME.deposit) })),
      el(
        'div',
        { class: 'bank-btns' },
        el('button', { type: 'button', class: 'btn sec sm', disabled: !open, onclick: amt(100000) }, '+10만 넣기'),
        el('button', { type: 'button', class: 'btn sec sm', disabled: !open, onclick: amt(500000) }, '+50만 넣기'),
        el('button', { type: 'button', class: 'btn sec sm', disabled: !open, onclick: () => bank('out', 1e10) }, '모두 꺼내기')
      ),
      el('p', { class: 'muted', text: open ? '주식은 오를 수도 내릴 수도 있지만, 예금은 조금씩 확실하게 늘어나요.' : '장이 열리면 넣고 뺄 수 있어요.' })
    );
  }
  function bank(side, amount) {
    socket.emit('bank', { side, amount }, (r) => {
      if (!r?.ok) {
        SFX.play('error');
        return r?.error && T.toast(r.error, true);
      }
      SFX.play(side === 'in' ? 'coin' : 'sell');
      T.toast(side === 'in' ? `${won(r.amount)}을 예금했어요` : `${won(r.amount)}을 꺼냈어요`);
    });
  }

  // ── 오늘의 내 결과 ──
  function myResultCard() {
    const r = ME.dayResult;
    if (!r) return el('section', { class: 'card', text: '오늘 결과가 없어요.' });
    const d = dir(r.diff);
    const totalEl = el('b', { class: `big ${d}`, text: won(0) });
    setTimeout(() => countUp(totalEl, 0, r.diff, 1200, (v) => `${signed(v)}원`), 50);
    const rows = [];
    for (const s of r.stocks) rows.push(el('li', {}, logo(s.co, 'rlogo'), el('span', {}, `${coOf(s.co).name} ${s.qty ? `${s.qty}주` : '(모두 팔았어요)'}`), el('b', { class: dir(s.diff), text: `${signed(s.diff)}원` })));
    if (r.interest) rows.push(el('li', {}, img('/img/co/bank.png', 'rlogo'), el('span', { text: '예금 이자' }), el('b', { class: 'up', text: `+${num(r.interest)}원` })));
    for (const it of r.items) rows.push(el('li', {}, img('/img/fx/gift.png', 'rlogo'), el('span', { text: `${coOf(it.co).name} 배당금` }), el('b', { class: 'up', text: `+${num(it.dividend)}원` })));
    if (r.quizBonus) rows.push(el('li', {}, img('/img/fx/quiz.png', 'rlogo'), el('span', { text: `퀴즈 보너스${r.boost ? ' (역전 찬스 2배)' : ''}` }), el('b', { class: 'up', text: `+${num(r.quizBonus)}원` })));
    if (r.hintCost) rows.push(el('li', {}, img('/img/fx/megaphone.png', 'rlogo'), el('span', { text: '소문 확인권' }), el('b', { class: 'down', text: `${signed(-r.hintCost)}원` })));
    rows.push(el('li', { class: r.mission.ok ? '' : 'miss' }, img('/img/fx/target.png', 'rlogo'), el('span', { text: `미션: ${r.mission.title}` }), el('b', { class: r.mission.ok ? 'up' : 'flat', text: r.mission.ok ? `+${num(r.mission.reward)}원` : '실패' })));
    if (!r.stocks.length) rows.unshift(el('li', { class: 'miss' }, icon('info'), el('span', { text: '가진 주식이 없어서 주가 변화의 영향을 받지 않았어요.' })));
    return el(
      'section',
      { class: `card myres ${d}` },
      el('h3', {}, img(r.diff >= 0 ? '/img/fx/moneybag.gif' : '/img/fx/chart.gif', 'hico'), `${r.day}일째 나의 결과`),
      el('div', { class: 'resbig' }, totalEl, el('span', { class: `chg ${d}`, text: `${arrow(r.diff)} ${pct(r.pct)}` })),
      el('p', { class: 'muted center', text: `${wonKo(r.before)} → ${wonKo(r.after)}` }),
      r.star ? el('p', { class: 'starline' }, el('b', { text: `${'⭐'.repeat(r.star)} 오늘의 투자왕!` }), ` 별 ${r.star}개를 받았어요.`) : null,
      el('ul', { class: 'reslist' }, rows),
      el('p', { class: 'muted', text: `보너스를 뺀 오늘의 투자 수익률은 ${pct(r.inv)}예요. (별은 이 수익률로 정해요)` })
    );
  }
  function priceResultCard() {
    const res = S.result;
    const box = el('section', { class: 'card pres' }, el('h3', {}, img('/img/fx/growth.gif', 'hico'), '오늘 주가는 왜 움직였을까?'));
    for (const c of res.changes) {
      const co = coOf(c.co);
      box.append(
        el(
          'div',
          { class: `pr ${dir(c.pct)}` },
          el('div', { class: 'pr-h' }, logo(c.co, 'rlogo'), el('b', { text: co.name }), el('span', { class: 'pr-p' }, `어제 ${num(c.yclose)} → 아침 ${num(c.from)} → 마감 `, el('b', { text: num(c.to) })), el('span', { class: `chg ${dir(c.pct)}`, text: `${arrow(c.pct)} ${pct(c.pct)}` }), c.limit ? el('em', { class: `lim ${c.limit}`, text: c.limit === 'up' ? '상한가!' : '하한가' }) : null),
          el('ul', {}, c.reasons.map((t) => el('li', { text: t })))
        )
      );
    }
    for (const r of res.rumors) box.append(el('p', { class: `rumor-res ${r.isTrue ? 't' : 'f'}` }, img('/img/fx/megaphone.png', 'rlogo'), el('span', {}, `소문 "${r.title.replace(/"/g, '')}" → `, el('b', { text: r.isTrue ? '사실이었어요!' : '거짓이었어요!' }))));
    return box;
  }
  // ── 오늘의 주식 개념 (선반영 / 분산 투자) ──
  function lessonCard() {
    const L = S.result.lesson;
    const mine = ME.dayResult?.lesson;
    const co = coOf(L.co);
    const box = el('section', { class: `card lesson ${L.kind}` });
    const append = box.append.bind(box);
    box.append = (...xs) => append(...xs.filter((x) => x != null)); // 빈 칸(null)은 건너뛰어요
    if (L.kind === 'macro') {
      // 심화 모드 경제 뉴스: 같은 뉴스에 회사마다 얼마나 움직였는지
      const TOPIC = { rate_up: '금리와 주식', rate_down: '금리와 주식', recession: '위험과 수익', boom: '위험과 수익', foreign: '위험과 수익', flu: '위기 속의 기회', oil: '위기 속의 기회', heat: '위기 속의 기회' };
      const rows = [...L.items].sort((a, b) => a.risk - b.risk);
      const maxAbs = Math.max(4, ...rows.map((r) => Math.abs(r.macro)));
      const myPct = ME.dayResult?.stockPct;
      const heldAny = ME.dayResult?.spread > 0;
      box.append(
        el('h3', {}, img('/img/fx/bulb.gif', 'hico'), `오늘의 주식 개념: ${TOPIC[L.id]}`),
        el('p', { class: 'lead' }, L.tag === 'good' ? '📈 ' : '📉 ', el('b', { text: L.title })),
        ...(L.rate ? [el('p', { class: 'rateline' }, '든든은행 예금 이자 ', el('b', { text: `하루 ${L.rate.from}% → ` }), el('b', { class: L.rate.to > L.rate.from ? 'up' : 'down', text: `${L.rate.to}%` }))] : []),
        el('small', { class: 'muted', text: '경제 뉴스 때문에 움직인 만큼 (위에서부터 위험도 낮은 순)' }),
        el(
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
          el('li', {}, el('b', { text: '① 부풀기' }), el('span', { text: `친구들이 계속 사서 며칠 만에 +${L.rise}%! "다들 사니까 나도!" 하며 따라 샀어요.` })),
          el('li', {}, el('b', { text: '② 꺼짐' }), el('span', { text: '회사가 그만큼 좋아진 건 아니었어요. 누군가 팔기 시작하자 다들 팔려고 해서 한꺼번에 무너졌어요.' }))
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
      el('h3', {}, img('/img/fx/trophy.png', 'hico'), '우리 반 TOP 5'),
      res.stars.length ? el('div', { class: 'mvp' }, img('/img/fx/crown.png', 'rlogo'), el('div', {}, el('small', { text: '오늘의 투자왕 (하루 투자 수익률)' }), ...res.stars.slice(0, 5).map((k) => el('div', {}, '⭐'.repeat(k.star), ' ', el('b', { text: k.name }), ` ${pct(k.pct)}`)))) : null,
      el('ol', { class: 'toplist' }, res.top.map((t) => el('li', { class: t.name === ME.name ? 'me' : '' }, el('i', { class: 'medal', text: t.rank }), avatar(t.animal, 'av sm'), el('b', {}, t.name, t.stars ? el('small', { text: ` ⭐${t.stars}` }) : null), el('span', { class: dir(t.pct), text: pct(t.pct) })))),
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
      el('p', { class: 'resbig' }, el('b', { class: `big ${dir(me?.pct || 0)}`, text: won(me?.total || 0) }), el('span', { class: `chg ${dir(me?.pct || 0)}`, text: pct(me?.pct || 0) })),
      el('div', { class: 'journey' }, el('small', { text: '나의 자산 그래프' }), spark(ME.history, { w: 300, h: 90, dots: true })),
      f.cpi && me ? el('div', { class: `cpiverdict ${me.beat ? 'win' : 'lose'}` },
        el('b', { text: me.beat ? '🎉 물가를 이겼어요!' : '😢 물가를 못 이겼어요' }),
        el('div', { class: 'cvrow' }, el('span', {}, '🍜 물가 ', el('b', { text: pct(f.cpi.pct) })), el('span', {}, '내 투자 수익률 ', el('b', { class: dir(me.inv), text: pct(me.inv) }))),
        el('small', { text: `라면 한 봉지 ${num(f.cpi.start)}원 → ${num(f.cpi.now)}원. 예금만 했다면 ${pct(f.cpi.depositOnly)}. 투자 수익률은 퀴즈·미션 보너스 ${wonKo(me.bonus)}을 빼고 계산했어요. 우리 반 ${f.list.length}명 중 ${f.cpi.beat}명이 물가를 이겼어요.` })
      ) : null
    );
    add(
      all,
      el('h4', {}, '시상대'),
      el('div', { class: 'podium' }, [1, 0, 2].map((i) => (f.podium[i] ? el('div', { class: `pod p${i + 1}` }, avatar(f.podium[i].animal, 'av'), el('b', { text: f.podium[i].name }), el('span', { text: pct(f.podium[i].pct) }), el('i', { text: f.podium[i].rank })) : null))),
      el('h4', {}, '특별상'),
      el('div', { class: 'awards' }, f.awards.map((a) => el('div', { class: 'award' }, avatar(a.animal, 'av sm'), el('div', {}, el('b', { text: a.title }), el('span', { text: `${a.name} · ${a.value}` }))))),
      whatIf(f),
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
      el('h4', {}, '만약에… 첫날 100만 원을 전부 한 회사에 넣었다면?'),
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
    sheetCo = co;
    sheetSide = (ME.hold[co] || 0) > 0 && S.phase === 'trade' && ME.cash < coOf(co).price ? 'sell' : 'buy';
    sheetQty = 1;
    $('#sheet').hidden = false;
    document.body.classList.add('noscroll');
    drawSheet();
  }
  function closeSheet() {
    sheetCo = null;
    $('#sheet').hidden = true;
    document.body.classList.remove('noscroll');
  }
  for (const n of document.querySelectorAll('[data-close]')) n.addEventListener('click', closeSheet);
  document.addEventListener('keydown', (e) => e.key === 'Escape' && closeSheet());

  function maxQty() {
    const c = coOf(sheetCo);
    return sheetSide === 'buy' ? Math.floor(ME.cash / c.price) : ME.hold[sheetCo] || 0;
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
    const d = c.price - c.prev;
    sheetPrice = c.price;
    const live = open && Math.abs(c.gap) >= 0.5;
    const news = S.phase === 'news' || open ? S.news.filter((n) => n.co === c.id && n.kind !== 'bubble') : [];
    const flash = open ? S.flashes.find((f) => f.co === c.id) : null;
    const body = $('#sheetBody');
    body.className = open ? 'sh-body open' : 'sh-body';
    const step = (delta, label) => el('button', { type: 'button', class: 'stepb', onclick: () => { sheetQty = Math.max(1, Math.min(Math.max(1, max), sheetQty + delta)); SFX.play('tap'); drawSheet(); } }, label);
    const after = sheetSide === 'buy' ? ME.cash - cost : ME.cash + cost;
    const can = open && max >= 1 && sheetQty <= max;
    const parts = [
      el('div', { class: 'sh-head', '--c': c.color }, logo(c.id, 'shlogo'), el('div', {}, el('h2', { id: 'sheetTitle', text: c.name }), el('small', {}, `${c.sector} · 위험 ${c.riskLabel}`)), el('div', { class: 'sh-price' }, el('b', { text: won(c.price) }), el('span', { class: `chg ${dir(d)}`, text: c.history.length < 2 ? '첫날 가격' : open ? (d ? `오늘 아침보다 ${arrow(d)} ${pct((d / c.prev) * 100)}` : '오늘 시작 가격') : `${S.phase === 'news' ? '어제' : '오늘'} 장중 ${arrow(d)} ${pct((d / c.prev) * 100)}` }))),
      el('div', { class: 'sh-mine' }, mine ? el('span', {}, `내 주식 `, el('b', { text: `${mine}주` }), ` · 평균 ${won(avgP)}에 샀어요 · `, el('b', { class: dir(c.price - avgP), text: `${signed((c.price - avgP) * mine)}원` })) : el('span', { text: '아직 이 회사 주식이 없어요.' }), el('span', {}, icon('users-three'), ` 주주 ${c.holders}명`)),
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
            el('div', { class: 'qty' }, step(-10, '−10'), step(-1, '−'), el('b', { class: 'qn' }, `${sheetQty}`, el('small', { text: '주' })), step(1, '+'), step(10, '+10')),
            el('div', { class: 'qtyq' }, el('button', { type: 'button', class: 'btn sec sm', disabled: max < 1, onclick: () => { sheetQty = Math.max(1, Math.floor(max / 2)); drawSheet(); } }, '절반'), el('button', { type: 'button', class: 'btn sec sm', disabled: max < 1, onclick: () => { sheetQty = Math.max(1, max); drawSheet(); } }, `최대 ${max}주`)),
            el('div', { class: 'calc' }, el('span', { text: `${num(c.price)}원 × ${sheetQty}주 =` }), el('b', { text: won(cost) })),
            el('p', { class: 'aftercash' }, `${sheetSide === 'buy' ? '사고 나면' : '팔고 나면'} 현금 `, el('b', { class: after < 0 ? 'down' : '', text: won(after) })),
            el('div', { class: 'sh-go' },
            max < 1 ? el('p', { class: 'warnline', text: sheetSide === 'buy' ? '현금이 부족해서 1주도 살 수 없어요.' : '팔 주식이 없어요.' }) : null,
            el('button', { type: 'button', class: `btn big full ${sheetSide}`, disabled: !can, onclick: doTrade }, icon(sheetSide === 'buy' ? 'hand-coins' : 'coins'), sheetSide === 'buy' ? `${sheetQty}주 사기` : `${sheetQty}주 팔기`))
          )
        : el('p', { class: 'closed' }, icon('lock'), S.phase === 'news' ? '아직 장이 열리지 않았어요. 뉴스를 읽고 기다려요!' : '지금은 장이 닫혀 있어요.'),
      el('div', { class: 'sh-more' }, el('div', { class: 'sh-chart' }, spark(c.history, { w: 320, h: 70, dots: true }), el('small', { text: `지금까지의 주가 (${c.history.length}개)` })), el('p', { class: 'about', text: c.about })),
    ];
    body.replaceChildren(...parts.filter(Boolean));
    T.hydrateIcons(body);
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
      T.floatAt(btn, r.side === 'buy' ? `−${num(r.qty * r.price)}원` : `+${num(r.qty * r.price)}원`, r.side === 'buy' ? 'neg' : 'pos');
      T.toast(r.side === 'buy' ? `${co.name} ${r.qty}주를 샀어요! 이제 주주예요.` : `${co.name} ${r.qty}주를 팔았어요.`);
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
