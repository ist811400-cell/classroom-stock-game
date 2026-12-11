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
  let revealUntil = 0; // 결과 발표 두구두구 시간
  let sheetCo = null;
  let sheetSide = 'buy';
  let sheetQty = 1;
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
    onPhaseChange(prev, s);
    render();
  });
  socket.on('me', (m) => {
    const prev = ME;
    ME = m;
    if (prev && m.badges.length > prev.badges.length && S?.phase !== 'result') {
      // 장중에 받은 배지
      for (const b of m.badges.filter((x) => !prev.badges.includes(x))) showBadge(b);
    }
    render();
  });
  socket.on('badge', (b) => showBadge(b));
  function showBadge(id) {
    if (!S?.badges?.[id]) return;
    SFX.play('badge');
    T.badgePop(S.badges[id]);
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
      revealUntil = Date.now() + 2600;
      setTimeout(() => SFX.play('drum'), 500);
      setTimeout(() => {
        render();
        celebrateMyDay();
      }, 2650);
    } else if (s.phase === 'final') {
      closeSheet();
      SFX.play('win');
      T.confetti(3500, 1.4);
      setTimeout(() => T.coinRain(18, '/img/fx/moneybag.gif'), 400);
    } else if (s.phase === 'lobby') closeSheet();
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
      if (r.pct >= 3) T.confetti(2400, 0.8);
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
    const revealing = S.phase === 'result' && Date.now() < revealUntil;
    const key = `${S.phase}:${S.day}:${revealing}`;
    if (key !== layoutKey) {
      layoutKey = key;
      buildLayout(revealing);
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
    if (shown.total === null || S.phase === 'result') t.textContent = won(ME.total);
    else if (shown.total !== ME.total) countUp(t, shown.total, ME.total, 600);
    if (S.phase === 'result' && Date.now() < revealUntil && ME.dayResult) t.textContent = won(ME.dayResult.before);
    else shown.total = ME.total;
    const p = $('#totalPct');
    p.className = `chg ${dir(ME.pct)}`;
    p.textContent = `${arrow(ME.pct)} ${pct(ME.pct)} (시작 ${wonKo(S.startCash)}부터)`;
    $('#rank').textContent = ME.rank ? `${ME.rank}등 / ${ME.of}명` : '-';
    $('#cash').textContent = wonKo(ME.cash);
    $('#stockVal').textContent = wonKo(stockValue());
    $('#deposit').textContent = wonKo(ME.deposit);
  }

  const PHASE_INFO = {
    lobby: { cls: 'lobby', ic: 'hand-waving', t: '친구들을 기다리는 중', d: '선생님이 시작하면 첫날 아침 뉴스가 나와요. 아래 게임 방법을 읽어 봐요!' },
    news: { cls: 'news', ic: 'newspaper', t: '아침 뉴스 시간', d: '아직 장이 닫혀 있어요. 뉴스를 읽고 어느 회사가 오를지 작전을 세워요. 퀴즈도 풀어요!' },
    trade: { cls: 'trade', ic: 'storefront', t: '장이 열렸어요!', d: '회사 카드를 눌러 주식을 사고팔아요. 시간이 끝나면 장이 닫혀요.' },
    result: { cls: 'result', ic: 'bell', t: '장 마감! 결과 발표', d: '오늘 주가가 어떻게 변했는지 확인해요.' },
    final: { cls: 'final', ic: 'trophy', t: '게임 끝! 최종 결과', d: '누가 우리 반 투자왕이 되었을까요?' },
  };

  function buildLayout(revealing) {
    const info = PHASE_INFO[S.phase];
    const b = $('#phaseBanner');
    b.className = `banner-card ${info.cls}`;
    b.replaceChildren(icon(info.ic, 'bic'), el('div', {}, el('b', { text: info.t }), el('span', { text: revealing ? '두구두구… 주가가 움직이고 있어요!' : info.d })));
    const c = $('#content');
    c.replaceChildren();
    if (S.phase === 'lobby') c.append(rulesCard(), marketSection(true));
    if (S.phase === 'news') c.append(newsSection(), quizCard(), missionCard(), marketSection(false), bankCard());
    if (S.phase === 'trade') c.append(feedCard(), marketSection(false), bankCard(), missionCard(), quizCard(), newsSection(true));
    if (S.phase === 'result') {
      if (revealing) c.append(el('div', { class: 'card drum' }, img('/img/fx/chart.gif', 'drumgif'), el('b', { text: '두구두구두구…' }), el('span', { text: '오늘의 주가가 정해지고 있어요' })));
      else c.append(myResultCard(), priceResultCard(), classTopCard(), marketSection(false));
    }
    if (S.phase === 'final') c.append(finalCard());
    T.hydrateIcons(c);
  }

  // 다시 만들지 않고 숫자만 바꾸는 부분
  function updateParts() {
    for (const card of document.querySelectorAll('.co-card')) fillCoCard(card, coOf(card.dataset.co));
    const feed = $('#feedList');
    if (feed) drawFeed(feed);
    const qc = $('#quizCard');
    if (qc && qc.dataset.state !== (ME.quiz ? 'done' : 'open')) qc.replaceWith(quizCard());
    const mc = $('#missionCard');
    if (mc) {
      const ok = ME.missionNow;
      mc.classList.toggle('ok', !!ok);
      $('#missionState').textContent = ok ? '지금 상태라면 성공! 장이 닫힐 때까지 유지해요.' : '아직 조건을 채우지 못했어요.';
    }
    const bank = $('#bankAmt');
    if (bank) bank.textContent = won(ME.deposit);
    const cnt = $('#playerCount');
    if (cnt) cnt.textContent = `지금 ${S.playerCount}명 입장`;
  }

  // ── 게임 방법 ──
  function rulesCard() {
    const step = (ic, t, d) => el('div', { class: 'rstep' }, img(ic, 'rimg'), el('div', {}, el('b', { text: t }), el('span', { text: d })));
    return el(
      'section',
      { class: 'card rules' },
      el('h3', {}, icon('lightbulb'), '게임 방법'),
      el('p', { class: 'lead' }, '선생님께 ', el('b', { text: wonKo(S.startCash) }), `을 받아 ${S.days}일 동안 투자해요. 마지막 날 전 재산이 가장 많은 사람이 투자왕!`),
      step('/img/fx/news.png', '① 아침 뉴스', '회사 소식을 읽고 어느 회사가 오를지 생각해요. 소문은 거짓일 수도 있어요!'),
      step('/img/fx/stocks.png', '② 장 열림', '주식을 사면 그 회사의 주인(주주)이 돼요. 회사가 잘되면 주가가 올라요.'),
      step('/img/fx/coins.gif', '③ 장 마감', '뉴스와 친구들의 사고팔기에 따라 주가가 바뀌어요. 많이 사면 오르고, 많이 팔면 내려요.'),
      step('/img/fx/gift.png', '④ 보너스', '퀴즈를 맞히면 2만 원, 미션을 성공하면 3만 원! 예금은 매일 1% 이자가 붙어요.'),
      el('p', { class: 'colornote' }, el('span', { class: 'up' }, '▲ 빨강 = 올랐어요'), el('span', { class: 'down' }, '▼ 파랑 = 내렸어요')),
      el('p', { id: 'playerCount', class: 'muted center' })
    );
  }

  // ── 뉴스 ──
  const TAG = { good: ['좋은 소식', 'good'], bad: ['나쁜 소식', 'bad'], rumor: ['소문 (확인 안 됨)', 'rumor'] };
  function newsSection(compact = false) {
    const box = el('section', { class: `newsbox${compact ? ' compact' : ''}` }, el('h3', { class: 'sec-h' }, img('/img/fx/news.png', 'hico'), `오늘의 뉴스`, el('small', { text: compact ? '다시 보기' : '꼭 읽어 봐요' })));
    for (const n of S.news) {
      const co = n.co ? coOf(n.co) : null;
      const [tagName, tagCls] = n.kind === 'macro' ? ['경제 뉴스 (모든 회사)', 'macro'] : TAG[n.tag];
      box.append(
        el(
          'article',
          { class: `news ${tagCls}` },
          el('div', { class: 'n-top' }, co ? logo(co.id, 'nlogo') : img('/img/fx/megaphone.png', 'nlogo'), el('span', { class: `ntag ${tagCls}`, text: tagName }), co ? el('small', { text: co.name }) : null),
          el('h4', { text: n.title }),
          compact ? null : el('p', { text: n.body }),
          n.dividend ? el('p', { class: 'div' }, icon('gift'), `장이 끝날 때 이 주식을 가지고 있으면 1주당 ${won(n.dividend)}을 받아요!`) : null,
          compact ? null : el('p', { class: 'think' }, icon('lightbulb'), n.think)
        )
      );
    }
    return box;
  }

  // ── 퀴즈 ──
  function quizCard() {
    const q = S.quiz;
    const done = ME.quiz;
    const card = el('section', { id: 'quizCard', class: `card quiz${done ? (done.correct ? ' right' : ' wrong') : ''}`, 'data-state': done ? 'done' : 'open' });
    card.append(el('h3', {}, img('/img/fx/quiz.png', 'hico'), '오늘의 주식 퀴즈', el('small', { text: done ? (done.correct ? `정답! +${won(S.quizBonus)}` : '아쉬워요') : `맞히면 ${won(S.quizBonus)}` })), el('p', { class: 'qq', text: q.q }));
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
      el('h3', {}, img('/img/fx/target.png', 'hico'), '오늘의 미션', el('small', { text: `성공하면 +${won(m.reward)}` })),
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
    const prevPrice = card.dataset.price ? Number(card.dataset.price) : null;
    card.replaceChildren(
      el('div', { class: 'cc-l' }, logo(c.id, 'clogo'), el('div', {}, el('b', { text: c.name }), el('small', {}, c.sector, ' · 위험 ', el('span', { class: `risk r${c.risk}`, text: '●'.repeat(c.risk) + '○'.repeat(4 - c.risk) })))),
      el('div', { class: 'cc-m' }, spark(c.history, { w: 90, h: 34 })),
      el('div', { class: 'cc-r' }, el('b', { class: 'price', text: num(c.price) }), el('span', { class: `chg ${dir(d)}`, text: S.day <= 1 && S.phase !== 'result' && c.history.length < 2 ? '첫날' : `${arrow(d)} ${pct(p)}` })),
      el(
        'div',
        { class: 'cc-b' },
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
    for (const s of r.stocks) rows.push(el('li', {}, logo(s.co, 'rlogo'), el('span', { text: `${coOf(s.co).name} ${s.qty}주` }), el('b', { class: dir(s.diff), text: `${signed(s.diff)}원` })));
    if (r.interest) rows.push(el('li', {}, img('/img/co/bank.png', 'rlogo'), el('span', { text: '예금 이자' }), el('b', { class: 'up', text: `+${num(r.interest)}원` })));
    for (const it of r.items) rows.push(el('li', {}, img('/img/fx/gift.png', 'rlogo'), el('span', { text: `${coOf(it.co).name} 배당금` }), el('b', { class: 'up', text: `+${num(it.dividend)}원` })));
    rows.push(el('li', { class: r.mission.ok ? '' : 'miss' }, img('/img/fx/target.png', 'rlogo'), el('span', { text: `미션: ${r.mission.title}` }), el('b', { class: r.mission.ok ? 'up' : 'flat', text: r.mission.ok ? `+${num(r.mission.reward)}원` : '실패' })));
    if (!r.stocks.length) rows.unshift(el('li', { class: 'miss' }, icon('info'), el('span', { text: '가진 주식이 없어서 주가 변화의 영향을 받지 않았어요.' })));
    return el(
      'section',
      { class: `card myres ${d}` },
      el('h3', {}, img(r.diff >= 0 ? '/img/fx/moneybag.gif' : '/img/fx/chart.gif', 'hico'), `${r.day}일째 나의 결과`),
      el('div', { class: 'resbig' }, totalEl, el('span', { class: `chg ${d}`, text: `${arrow(r.diff)} ${pct(r.pct)}` })),
      el('p', { class: 'muted center', text: `${wonKo(r.before)} → ${wonKo(r.after)}` }),
      el('ul', { class: 'reslist' }, rows),
      r.quiz ? el('p', { class: 'muted', text: r.quiz.correct ? `오늘 퀴즈 정답 보너스 ${won(S.quizBonus)}도 받았어요!` : '오늘 퀴즈는 아쉬웠어요. 내일 다시 도전!' }) : null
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
          el('div', { class: 'pr-h' }, logo(c.co, 'rlogo'), el('b', { text: co.name }), el('span', { class: 'pr-p' }, `${num(c.from)} → `, el('b', { text: num(c.to) })), el('span', { class: `chg ${dir(c.pct)}`, text: `${arrow(c.pct)} ${pct(c.pct)}` }), c.limit ? el('em', { class: `lim ${c.limit}`, text: c.limit === 'up' ? '상한가!' : '하한가' }) : null),
          el('ul', {}, c.reasons.map((t) => el('li', { text: t })))
        )
      );
    }
    for (const r of res.rumors) box.append(el('p', { class: `rumor-res ${r.isTrue ? 't' : 'f'}` }, img('/img/fx/megaphone.png', 'rlogo'), el('span', {}, `소문 "${r.title.replace(/"/g, '')}" → `, el('b', { text: r.isTrue ? '사실이었어요!' : '거짓이었어요!' }))));
    return box;
  }
  function classTopCard() {
    const res = S.result;
    return el(
      'section',
      { class: 'card topcard' },
      el('h3', {}, img('/img/fx/trophy.png', 'hico'), '우리 반 TOP 5'),
      res.mvp ? el('p', { class: 'mvp' }, img('/img/fx/crown.png', 'rlogo'), el('span', {}, '오늘의 MVP ', el('b', { text: res.mvp.name }), ` (하루 ${pct(res.mvp.pct)})`)) : null,
      el('ol', { class: 'toplist' }, res.top.map((t, i) => el('li', { class: t.name === ME.name ? 'me' : '' }, el('i', { class: 'medal', text: i + 1 }), avatar(t.animal, 'av sm'), el('b', { text: t.name }), el('span', { class: dir(t.pct), text: pct(t.pct) })))),
      el('p', { class: 'muted center', text: S.day >= S.days ? '선생님이 최종 결과를 발표할 거예요!' : '선생님이 다음 날로 넘기면 새 뉴스가 나와요.' })
    );
  }
  function finalCard() {
    const f = S.final;
    const me = f.list.find((x) => x.name === ME.name);
    const wrap = el('section', { class: 'card final' });
    wrap.append(
      el('img', { class: 'final-art', src: '/illustrations/win.svg', alt: '' }),
      el('h3', { class: 'center' }, `나는 ${me ? me.rank : '-'}등!`),
      el('p', { class: 'resbig' }, el('b', { class: `big ${dir(me?.pct || 0)}`, text: won(me?.total || 0) }), el('span', { class: `chg ${dir(me?.pct || 0)}`, text: pct(me?.pct || 0) })),
      el('div', { class: 'journey' }, el('small', { text: '나의 자산 그래프' }), spark(ME.history, { w: 300, h: 90, dots: true })),
      el('h4', {}, '시상대'),
      el('div', { class: 'podium' }, [1, 0, 2].map((i) => (f.podium[i] ? el('div', { class: `pod p${i + 1}` }, avatar(f.podium[i].animal, 'av'), el('b', { text: f.podium[i].name }), el('span', { text: pct(f.podium[i].pct) }), el('i', { text: i + 1 })) : null))),
      el('h4', {}, '특별상'),
      el('div', { class: 'awards' }, f.awards.map((a) => el('div', { class: 'award' }, avatar(a.animal, 'av sm'), el('div', {}, el('b', { text: a.title }), el('span', { text: `${a.name} · ${a.value}` }))))),
      el('div', { class: 'reflect' }, el('h4', {}, icon('lightbulb'), '생각해 보기'), el('ol', {}, el('li', { text: '어떤 뉴스가 주가를 가장 크게 움직였나요?' }), el('li', { text: '한 회사에만 투자했다면 어떻게 되었을까요?' }), el('li', { text: '소문을 믿고 투자했을 때 어땠나요?' }), el('li', { text: '진짜 주식 투자를 한다면 무엇을 조심해야 할까요?' })))
    );
    return wrap;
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
    const body = $('#sheetBody');
    const step = (delta, label) => el('button', { type: 'button', class: 'stepb', onclick: () => { sheetQty = Math.max(1, Math.min(Math.max(1, max), sheetQty + delta)); SFX.play('tap'); drawSheet(); } }, label);
    const after = sheetSide === 'buy' ? ME.cash - cost : ME.cash + cost;
    const can = open && max >= 1 && sheetQty <= max;
    body.replaceChildren(
      el('div', { class: 'sh-head', '--c': c.color }, logo(c.id, 'shlogo'), el('div', {}, el('h2', { id: 'sheetTitle', text: c.name }), el('small', {}, `${c.sector} · 위험 ${c.riskLabel}`)), el('div', { class: 'sh-price' }, el('b', { text: won(c.price) }), el('span', { class: `chg ${dir(d)}`, text: c.history.length > 1 ? `어제보다 ${arrow(d)} ${pct((d / c.prev) * 100)}` : '오늘 첫 가격' }))),
      el('div', { class: 'sh-chart' }, spark(c.history, { w: 320, h: 70, dots: true }), el('small', { text: `지금까지의 주가 (${c.history.length}개)` })),
      el('p', { class: 'about', text: c.about }),
      el('div', { class: 'sh-mine' }, mine ? el('span', {}, `내 주식 `, el('b', { text: `${mine}주` }), ` · 평균 ${won(avgP)}에 샀어요 · `, el('b', { class: dir(c.price - avgP), text: `${signed((c.price - avgP) * mine)}원` })) : el('span', { text: '아직 이 회사 주식이 없어요.' }), el('span', {}, icon('users-three'), ` 주주 ${c.holders}명`)),
      open
        ? el(
            'div',
            { class: 'trade' },
            el('div', { class: 'tabs', role: 'tablist' }, ['buy', 'sell'].map((sd) => el('button', { type: 'button', role: 'tab', 'aria-selected': String(sheetSide === sd), class: `tab ${sd}${sheetSide === sd ? ' on' : ''}`, onclick: () => { sheetSide = sd; sheetQty = 1; SFX.play('tap'); drawSheet(); } }, sd === 'buy' ? '사기' : '팔기'))),
            el('div', { class: 'qty' }, step(-10, '−10'), step(-1, '−'), el('b', { class: 'qn' }, `${sheetQty}`, el('small', { text: '주' })), step(1, '+'), step(10, '+10')),
            el('div', { class: 'qtyq' }, el('button', { type: 'button', class: 'btn sec sm', disabled: max < 1, onclick: () => { sheetQty = Math.max(1, Math.floor(max / 2)); drawSheet(); } }, '절반'), el('button', { type: 'button', class: 'btn sec sm', disabled: max < 1, onclick: () => { sheetQty = Math.max(1, max); drawSheet(); } }, `최대 ${max}주`)),
            el('div', { class: 'calc' }, el('span', { text: `${num(c.price)}원 × ${sheetQty}주 =` }), el('b', { text: won(cost) })),
            el('p', { class: 'aftercash' }, `${sheetSide === 'buy' ? '사고 나면' : '팔고 나면'} 현금 `, el('b', { class: after < 0 ? 'down' : '', text: won(after) })),
            max < 1 ? el('p', { class: 'warnline', text: sheetSide === 'buy' ? '현금이 부족해서 1주도 살 수 없어요.' : '팔 주식이 없어요.' }) : null,
            el('button', { type: 'button', class: `btn big full ${sheetSide}`, disabled: !can, onclick: doTrade }, icon(sheetSide === 'buy' ? 'hand-coins' : 'coins'), sheetSide === 'buy' ? `${sheetQty}주 사기` : `${sheetQty}주 팔기`)
          )
        : el('p', { class: 'closed' }, icon('lock'), S.phase === 'news' ? '아직 장이 열리지 않았어요. 뉴스를 읽고 기다려요!' : '지금은 장이 닫혀 있어요.')
    );
    T.hydrateIcons(body);
  }
  let busy = false;
  function doTrade(e) {
    if (busy) return;
    busy = true;
    const btn = e.currentTarget;
    socket.emit('trade', { co: sheetCo, side: sheetSide, qty: sheetQty }, (r) => {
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
