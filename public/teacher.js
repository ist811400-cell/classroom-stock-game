// 선생님(교실 TV) 화면
(() => {
  const { el, $, icon, img, avatar, logo, won, wonKo, num, pct, dir, arrow, countUp, spark } = T;
  const socket = io();
  let S = null;
  let players = [];
  let info = null;
  let room = null; // { code, hostToken }
  let endLocal = 0;
  let lastTick = -1;
  let seenFeed = new Set();
  let ovMode = null; // news | reveal | summary | final | rules | players
  let newsIdx = 0;
  let revealedDay = 0;
  let newsShownDay = 0;
  let finalShown = false;
  const seenFlash = new Set(); // 이미 보여 준 장중 속보
  let boardKey = '';
  const INIT = {}; // 회사 첫 가격

  T.hydrateIcons();

  // ───────────────────── 방 만들기 / 다시 잇기 ─────────────────────
  const saved = JSON.parse(T.store.get('si-host') || 'null');
  const hashPin = (location.hash.match(/pin=(\d+)/) || [])[1];
  if (hashPin) history.replaceState(null, '', location.pathname);
  function create(pin, fromGate) {
    socket.emit('host:create', { pin }, (r) => {
      if (!r?.ok) {
        $('#gate').hidden = false;
        if (fromGate || pin) $('#gateErr').textContent = r?.error || '방을 만들지 못했어요.';
        return;
      }
      room = { code: r.code, hostToken: r.hostToken };
      T.store.set('si-host', JSON.stringify(room));
      $('#gate').hidden = true;
    });
  }
  function start() {
    if (room || saved) {
      const r0 = room || saved;
      socket.emit('host:resume', r0, (r) => {
        if (r?.ok) {
          room = r0;
          $('#gate').hidden = true;
        } else {
          room = null;
          T.store.del('si-host');
          create(hashPin || '');
        }
      });
    } else create(hashPin || '');
  }
  socket.on('connect', start);
  $('#gateForm').addEventListener('submit', (e) => {
    e.preventDefault();
    create($('#pin').value.trim(), true);
  });

  socket.on('state', (s) => {
    const prev = S;
    S = s;
    if (!Object.keys(INIT).length || s.phase === 'lobby') for (const c of s.companies) INIT[c.id] = c.history[0]; // 대기실: 모드마다 처음 가격이 달라요
    endLocal = Date.now() + (s.remain || 0);
    onFeed(prev, s);
    onFlash(prev, s);
    onPhase(prev, s);
    render();
  });
  socket.on('host:players', (p) => {
    players = p;
    if (ovMode === 'players') drawPlayers();
  });
  socket.on('host:info', (i) => {
    info = i;
    boardKey = '';
    render();
  });

  const emit = (ev, data) =>
    new Promise((res) => socket.emit(ev, data, (r) => {
      if (r && !r.ok && r.error) T.toast(r.error, true);
      res(r);
    }));

  // ───────────────────── 버튼 ─────────────────────
  // 진행 버튼은 한 번 누르면 잠깐 잠가요. 빠르게 두 번 눌러도 단계를 건너뛰지 않아요.
  // (서버도 지금 단계(phase, day)와 다른 신호는 무시해요)
  let lockUntil = 0;
  const locked = () => Date.now() < lockUntil;
  const waiting = () => (S.phase === 'result' || S.phase === 'final') && !S.revealed; // TV 발표 중
  function lockNext(ms) {
    lockUntil = Date.now() + ms;
    setTimeout(render, ms + 30);
    render();
  }
  // 주가 발표 숫자를 TV에서 다 보여 줬다면, 학생 화면 공개 신호를 기다리지 않고 바로 넘어갈 수 있어요
  let revealDoneDay = 0;
  const shownAll = () => S.phase === 'result' && revealDoneDay === S.day;
  function canGo() {
    if (!S || locked()) return false;
    if (!waiting()) return true;
    if (shownAll()) {
      emit('host:revealed', { phase: S.phase, day: S.day }); // 서버는 받은 순서대로 처리해요: 공개 → 다음 날
      return true;
    }
    T.toast('주가 발표가 끝나면 넘어갈 수 있어요.', true);
    return false;
  }
  function goNext() {
    if (!canGo()) return;
    const at = { phase: S.phase, day: S.day };
    lockNext(1500);
    emit('host:next', at);
  }
  // 발표가 끝났다고 알리면 학생 화면에도 결과가 나와요
  function tellRevealed(phase, day) {
    if (S && S.phase === phase && S.day === day && !S.revealed) emit('host:revealed', { phase, day });
  }
  $('#nextBtn').onclick = () => {
    if (!S || locked() || (waiting() && !shownAll())) return;
    SFX.play('tap');
    if (S.phase === 'result' && ['reveal', 'lesson', 'summary', 'rules', 'players', 'clock'].includes(ovMode)) closeOv();
    if (S.phase === 'news' && ovMode === 'news') {
      lockNext(900);
      return closeOv();
    }
    if (S.phase === 'final') return openFinal();
    goNext();
  };
  $('#timerBtn').onclick = () => emit('host:pause');
  $('#plus30').onclick = () => emit('host:time', { delta: 30 });
  $('#btnPlayers').onclick = () => openPlayers();
  $('#btnRules').onclick = () => openRules();
  $('#btnSound').onclick = () => {
    SFX.cycle();
    $('#btnSound').textContent = `소리: ${SFX.mode === 'all' ? '음악+효과음' : SFX.mode === 'sfx' ? '효과음만' : '끔'}`;
  };
  $('#btnSound').textContent = `소리: ${SFX.mode === 'all' ? '음악+효과음' : SFX.mode === 'sfx' ? '효과음만' : '끔'}`;
  $('#btnFull').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.());
  $('#btnEnd').onclick = () => confirmBox('게임을 지금 끝내고 최종 결과를 볼까요?', () => emit('host:end'));
  $('#btnReset').onclick = () => confirmBox('처음부터 다시 할까요? 모든 학생의 돈과 주식이 처음으로 돌아가요. (학생들은 그대로 남아요)', () => {
    finalShown = false;
    revealedDay = revealDoneDay = 0;
    newsShownDay = 0;
    emit('host:reset');
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && ['rules', 'players', 'summary', 'lesson', 'confirm', 'clock'].includes(ovMode)) closeOv();
  });

  // ───────────────────── 단계가 바뀔 때 연출 ─────────────────────
  function onPhase(prev, s) {
    if (s.phase === 'news' && newsShownDay !== s.day) {
      newsShownDay = s.day;
      SFX.play('news');
      openNews(0);
    } else if (s.phase === 'trade' && prev && prev.phase !== 'trade') {
      closeOv();
      banner('/img/fx/bell.gif', '장이 열렸어요!', `${Math.round(s.tradeSec / 60 * 10) / 10}분 동안 주식을 사고팔아요`);
      SFX.play('open');
      T.flash('#fff6d0');
    } else if (s.phase === 'result' && revealedDay !== s.day && s.result) {
      revealedDay = s.day;
      SFX.setBgm(false);
      SFX.play('close');
      banner('/img/fx/bell.gif', '땡! 장 마감', '오늘의 주가를 발표합니다');
      setTimeout(openReveal, 2300);
    } else if (s.phase === 'final' && !finalShown) {
      finalShown = true;
      openFinal();
    } else if (s.phase === 'lobby' && prev && prev.phase !== 'lobby') {
      closeOv();
      finalShown = false;
      revealedDay = revealDoneDay = 0;
      newsShownDay = 0;
      for (const c of s.companies) INIT[c.id] = c.history[0];
      seenFlash.clear();
    }
  }

  // 학생이 사고팔면 그 회사 빌딩 위로 말풍선
  let lastCoinSound = 0;
  function onFeed(prev, s) {
    if (!prev) {
      for (const f of s.feed) seenFeed.add(f.id);
      return;
    }
    for (const f of s.feed) {
      if (seenFeed.has(f.id)) continue;
      seenFeed.add(f.id);
      if (f.join) {
        SFX.play('join');
        continue;
      }
      if (!f.co) continue;
      const shop = document.querySelector(`.shop[data-co="${f.co}"]`);
      if (shop) {
        const left = parseFloat(shop.style.left);
        const b = el('div', { class: `bub ${f.side}`, style: { left: `${left + (Math.random() - 0.5) * 5}%`, top: `${18 + Math.random() * 18}%` } }, avatar(f.animal, ''), `${f.name} ${f.qty}주 ${f.side === 'buy' ? '▲샀어요' : '▼팔았어요'}`);
        $('#bubbles').append(b);
        setTimeout(() => b.remove(), 2900);
      }
      if (Date.now() - lastCoinSound > 250) {
        lastCoinSound = Date.now();
        SFX.play(f.side === 'buy' ? 'coin' : 'tap', 0.5);
      }
    }
    if (seenFeed.size > 300) seenFeed = new Set(s.feed.map((f) => f.id));
  }

  // ⚡ 장중 속보: 화면 위쪽에 크게 (눌러야 사라지는 창이 아니라 잠깐 떴다 사라져요)
  function onFlash(prev, s) {
    const fresh = (s.flashes || []).filter((f) => !seenFlash.has(f.id));
    for (const f of fresh) seenFlash.add(f.id);
    if (!prev || s.phase !== 'trade') return;
    for (const f of fresh) {
      const c = s.companies.find((x) => x.id === f.co);
      const nm = (id) => s.companies.find((x) => x.id === id).name;
      const box = el(
        'div',
        { class: `flashnews ${dir(f.pct)}` },
        el('div', { class: 'fnin' }, logo(f.co, ''), el('div', { class: 'fnt' }, el('small', { text: `⚡ 장중 속보 · ${f.also?.length ? '여러 회사' : c.name}` }), el('b', { text: f.title }), el('p', { text: f.body }), f.also?.length ? el('div', { class: 'fnalso' }, [{ co: f.co, pct: f.pct }, ...f.also].map((x) => el('span', { class: dir(x.pct) }, logo(x.co, ''), `${nm(x.co)} ${arrow(x.pct)} ${pct(x.pct)}`))) : null), el('div', { class: 'fnp' }, el('span', { text: `${num(f.from)} → ${num(f.to)}원` }), el('b', { class: dir(f.pct), text: `${arrow(f.pct)} ${pct(f.pct)}` })))
      );
      $('#stage').append(box);
      setTimeout(() => box.remove(), 9000);
      SFX.play('news');
      setTimeout(() => SFX.play(f.pct > 0 ? 'up' : 'down'), 700);
      T.flash('#fff6d0');
    }
  }

  function banner(src, title, sub) {
    const b = el('div', { class: 'banner' }, el('div', { class: 'bn' }, img(src), el('div', {}, el('b', { text: title }), el('small', { text: sub }))));
    $('#stage').append(b);
    setTimeout(() => b.remove(), 2700);
  }

  // ───────────────────── 그리기 ─────────────────────
  const starChip = (n) => (n ? el('em', { class: 'starchip', title: '오늘의 투자왕 별', text: `⭐${n}` }) : null);
  const coOf = (id) => (id === 'etf' ? S.etf : S.companies.find((c) => c.id === id));
  const PHASES = [
    ['news', 'newspaper', '아침 뉴스', '뉴스 읽고 퀴즈'],
    ['trade', 'storefront', '장 열림', '사고팔기'],
    ['result', 'bell', '장 마감', '가격 발표'],
  ];
  const dayName = () => (S.practice ? '연습 날' : `${S.day}일째`);
  function render() {
    if (!S) return;
    // 위 상태줄
    const db = $('#dayBadge');
    db.replaceChildren();
    if (S.phase === 'lobby') db.append('대기실');
    else if (S.phase === 'final') db.append('끝!');
    else if (S.practice) db.append('연습하는 날');
    else db.append(`${S.day}일째`, el('small', { text: ` / ${S.days}` }));
    if (S.mode === 'adv') db.append(el('em', { class: 'advchip', text: '심화' }));
    if (S.mode === 'easy') db.append(el('em', { class: 'advchip', text: '초보' }));
    const order = PHASES.map((p) => p[0]);
    const cur = order.indexOf(S.phase);
    $('#phs').replaceChildren(
      ...PHASES.map(([k, ic, b, sm], i) => el('div', { class: `ph${S.phase === k ? ' on' : cur > i || S.phase === 'final' ? ' done' : ''}` }, el('span', { class: 'pic' }, icon(ic)), el('div', {}, el('b', { text: b }), el('small', { text: sm }))))
    );
    const nb = $('#nextBtn');
    const held = waiting() && !shownAll();
    nb.disabled = locked() || held;
    nb.textContent = held ? '발표 중…' : { lobby: '게임 시작 ▶', news: ovMode === 'news' ? '뉴스 닫기' : '장 열기 🔔', trade: '장 마감 🔔', result: S.practice ? '연습 끝! 처음으로 ▶' : S.day >= S.days ? '최종 결과 🏆' : '다음 날 ▶', final: '시상식 다시 보기' }[S.phase];
    nb.classList.toggle('glow', nb.disabled ? false : S.phase === 'lobby' ? S.playerCount > 0 : S.phase !== 'trade');
    $('#timerBtn').hidden = $('#plus30').hidden = S.phase !== 'trade';
    $('#roomCode').textContent = `방 코드 ${S.code}`;
    $('#onlineCnt').textContent = `· 접속 ${S.online}/${S.playerCount}명`;

    // 하늘
    const p = { lobby: 'morning', news: 'morning', trade: 'day', result: 'evening', final: 'night' }[S.phase];
    const sc = $('#scene');
    sc.className = `p-${p}`;
    for (const sky of sc.querySelectorAll('.sky')) sky.classList.toggle('on', sky.dataset.p === p);
    drawShops();
    drawChips();
    drawEcon();
    drawClock();
    drawBoard();
  }

  function shopHeight(c) {
    const ratio = c.price / (INIT[c.id] || c.price);
    return Math.max(1.8, Math.min(3.8, 2.9 * ratio ** 0.6)); // 위쪽 전광판과 겹치지 않는 높이
  }
  function drawShops(force = false) {
    const box = $('#shops');
    if (box.children.length !== S.companies.length) {
      box.replaceChildren(
        ...S.companies.map((c, i) =>
          el('div', { class: 'shop', 'data-co': c.id, '--c': c.color, style: { left: `${7 + (i * 86) / Math.max(1, S.companies.length - 1)}%` } }, el('div', { class: 'sflag' }), logo(c.id, 'slogo'), el('div', { class: 'sroof' }), el('div', { class: 'sbody' }), el('div', { class: 'slabel', text: c.name }))
        )
      );
    }
    if (ovMode === 'reveal' && !force) return; // 발표 중에는 연출이 직접 바꿈
    for (const c of S.companies) setShop(c.id, c.price, c.prev);
  }
  function setShop(co, price, prevPrice) {
    const shop = document.querySelector(`.shop[data-co="${co}"]`);
    if (!shop) return;
    const c = coOf(co);
    shop.querySelector('.sbody').style.setProperty('--h', `${shopHeight({ ...c, price })}rem`);
    const f = shop.querySelector('.sflag');
    const d = price - prevPrice;
    const showChg = S.phase !== 'lobby' && c.history.length > 1 && (S.phase !== 'trade' || d !== 0);
    f.className = `sflag ${showChg ? dir(d) : ''}`;
    f.textContent = showChg ? `${num(price)} ${arrow(d)}` : num(price);
  }

  function drawChips() {
    const lc = $('#leftChip');
    const r = $('#sright');
    r.replaceChildren();
    const chip = (src, b, s) => el('div', { class: 'schip' }, img(src), el('div', {}, el('b', { text: b }), s ? el('small', { text: s }) : null));
    if (S.phase === 'lobby') lc.replaceChildren(img('/img/fx/growth.gif'), el('div', {}, el('b', { text: '두근두근 주식시장에 오신 걸 환영해요!' }), el('small', { text: `휴대폰으로 QR을 찍거나 주소에 들어와 방 코드 ${S.code}을(를) 넣어요.` })));
    else if (S.phase === 'news') lc.replaceChildren(img('/img/fx/news.png'), el('div', {}, el('b', { text: `${dayName()} 아침 뉴스` }), el('small', { text: S.day >= S.boostDay ? '🔥 역전 찬스! 순위가 아래쪽 절반인 친구는 오늘 퀴즈·미션 보너스가 2배예요.' : '뉴스를 함께 읽고, 휴대폰으로 퀴즈를 풀어요. 준비되면 장을 열어요!' })));
    else if (S.phase === 'trade') lc.replaceChildren(img('/img/fx/cash.gif'), el('div', {}, el('b', { text: '장이 열렸어요!' }), el('small', { text: `오늘 거래 ${S.companies.reduce((s, c) => s + c.buyQty + c.sellQty, 0)}주 · ${S.mode === 'easy' ? '주가는 장이 끝날 때 한 번 바뀌어요.' : '장 중간에 ⚡ 속보가 나올 수 있어요!'}` })));
    else if (waiting()) lc.replaceChildren(img('/img/fx/bell.gif'), el('div', {}, el('b', { text: S.phase === 'final' ? '시상식을 시작합니다!' : `${dayName()} 장 마감` }), el('small', { text: '모두 TV를 봐 주세요. 발표가 끝나면 휴대폰에도 결과가 나와요.' })));
    else if (S.phase === 'result') lc.replaceChildren(img('/img/fx/chart.gif'), el('div', {}, el('b', { text: `${dayName()} 장 마감` }), el('small', { text: `오른 회사 ${S.result?.up ?? 0}곳 · 내린 회사 ${S.result?.down ?? 0}곳 · 미션 성공 ${S.result?.missionWins ?? 0}명${S.result?.pred ? ` · 🤔 예측 성공 ${S.result.pred.ok}명` : S.result?.cpi ? ` · 🍜 라면 ${num(S.result.cpi.to)}원` : ''}` })));
    else lc.replaceChildren(img('/img/fx/trophy.gif'), el('div', {}, el('b', { text: '게임 끝! 모두 수고했어요' }), el('small', { text: '시상식을 다시 보려면 오른쪽 위 버튼을 눌러요.' })));
    r.append(chip('/img/fx/stocks.png', `${S.playerCount}명`, '투자자'));
    if (S.quiz && S.phase === 'news') r.append(chip('/img/fx/quiz.png', `${S.quiz.correct}/${S.quiz.answered}`, '퀴즈 정답/푼 사람'));
  }

  // 경제 전광판: 지금 금리, 물가, 물가를 이기는 친구 수. 금리가 바뀐 날은 크게 반짝여요.
  function drawEcon() {
    const box = $('#econ');
    box.hidden = S.phase === 'lobby' || S.mode === 'easy';
    if (box.hidden) return;
    const last = S.rateLog.at(-1);
    const hot = last && last.day === S.day && S.phase !== 'final';
    const up = last && last.to > last.from;
    const k = `${S.depositRate}|${hot}|${S.cpi.now}|${S.cpi.rate}|${S.beat}|${S.playerCount}`;
    if (box.dataset.k === k) return;
    box.dataset.k = k;
    box.replaceChildren(
      el('div', { class: hot ? 'hot' : '' }, el('small', { text: hot ? `🏦 금리가 ${up ? '올랐어요' : '내렸어요'}!` : '🏦 금리 (예금 이자)' }), el('b', {}, hot ? `${last.from}% → ` : '하루 ', el('em', { text: `${S.depositRate}%` }))),
      el('div', {}, el('small', { text: `🍜 물가 (하루 ${S.cpi.rate}%씩)` }), el('b', {}, `${num(S.cpi.now)}원 `, el('em', { text: pct(S.cpi.pct) }))),
      el('div', {}, el('small', { text: '🎯 물가를 이기는 친구' }), el('b', {}, el('em', { text: `${S.beat}명` }), ` / ${S.playerCount}명`))
    );

  }
  // 심화 모드: 도로 위의 경제 시계. 움직인 날은 반짝여요. 누르면 크게 보여요.
  $('#clockBar').onclick = () => openClock();
  function drawClock() {
    const b = $('#clockBar');
    b.hidden = !S.clock || S.phase === 'lobby';
    if (b.hidden) return;
    const moved = S.clock.moved && S.phase !== 'final';
    const k = `${S.clock.i}|${moved}`;
    if (b.dataset.k === k) return;
    b.dataset.k = k;
    b.className = `clockbar${moved ? ' moved' : ''}`;
    b.replaceChildren(el('span', { class: 'ct', text: '🕐 경제 시계' }), T.clockStrip(S.clock));
  }
  // 경제 시계 크게 보기 (도로 위의 시계를 누르면)
  function openClock() {
    if (ovMode) return; // 다른 카드가 열려 있으면 그대로
    SFX.play('tap');
    const c = S.clock;
    const days = c.log.map((x) => el('li', {}, el('small', { text: `${x.day}일째` }), `${c.cells[x.i].icon} ${c.cells[x.i].short}`));
    openOv('clock', el('div', { class: 'panel clockp' },
      el('h2', {}, '🕐 경제 시계'),
      T.clockRing(c),
      el('div', { class: 'cside' },
        el('ol', { class: 'cwhy' }, ['경기가 좋으면 사람들이 물건을 많이 사요.', '사려는 사람이 많아서 물가가 빨리 올라요.', '물가를 식히려고 금리를 올려요.', '돈을 아끼니 경기가 나빠지고, 물가는 천천히 올라요.', '경기를 살리려고 금리를 내려요.'].map((x, i) => el('li', { class: i === c.i ? 'on' : '' }, el('i', { text: c.cells[i].icon }), x))),
        el('div', { class: 'cdays' }, el('b', { text: '지금까지' }), el('ul', {}, days))),
      el('div', { class: 'ovbtns' }, el('button', { type: 'button', class: 'btn', onclick: () => { SFX.play('tap'); closeOv(); } }, '닫기'))
    ));
  }
  // 순위표: 전 재산(돈)과 투자 수익률을 나눠서
  const money2 = (t) => el('span', { class: 'tm' }, el('b', { text: wonKo(Math.round(t.total / 1000) * 1000) }), el('small', {}, '투자 ', el('em', { class: dir(t.inv), text: pct(t.inv) })));

  // ── 아래 판 ──
  function drawBoard() {
    const b = $('#board');
    const key = S.phase === 'lobby' ? `lobby:${!!info?.qr}:${info?.qrTarget}` : 'market';
    if (key !== boardKey) {
      boardKey = key;
      b.className = S.phase === 'lobby' ? 'lobby' : 'market';
      b.replaceChildren(...(S.phase === 'lobby' ? lobbyBoard() : marketBoard()));
      T.hydrateIcons(b);
    }
    if (S.phase === 'lobby') updateLobby();
    else updateMarket();
  }

  function lobbyBoard() {
    const join = el('div', { class: 'panel2 joinp' }, el('h3', {}, icon('users-three'), '휴대폰으로 들어와요'), el('div', { id: 'qrBox' }), el('small', { text: '방 코드' }), el('div', { class: 'code', text: S.code }), el('div', { id: 'urlBox', class: 'url' }), el('small', { id: 'tunnelNote' }));
    const wall = el('div', { class: 'panel2', style: { display: 'flex', flexDirection: 'column' } }, el('h3', {}, img('/img/fx/stocks.png'), '도착한 투자자', el('small', { id: 'wallCnt' })), el('div', { id: 'wall', class: 'who-wall', style: { flex: 1 } }), el('div', { id: 'goalBox', class: 'goalbox' }));
    const stepper = (label, sub, key, val, fmt, delta) =>
      el('div', { class: 'srow' }, el('div', {}, label, el('small', { text: sub })), el('span', { class: 'stp' }, el('button', { type: 'button', class: 'sbtn', onclick: () => setSetting(key, delta(-1)) }, '−'), el('b', { id: `set-${key}`, text: fmt(val) }), el('button', { type: 'button', class: 'sbtn', onclick: () => setSetting(key, delta(1)) }, '+')));
    const CASH = [500000, 1000000, 3000000, 10000000];
    const sets = el(
      'div',
      { class: 'panel2 setp' },
      el('h3', {}, icon('gear'), '게임 설정'),
      el(
        'div',
        { class: 'srow' },
        el('div', {}, '게임 모드', el('small', { id: 'modeNote' })),
        el('span', { class: 'modes' }, ...[['easy', '초보'], ['basic', '기본'], ['adv', '심화']].map(([k, t]) => el('button', { type: 'button', id: `mode-${k}`, class: 'mbtn', onclick: () => setSetting('mode', k) }, t)))
      ),
      el(
        'div',
        { class: 'srow featrow' },
        el('div', {}, '이번 판에 쓸 것', el('small', { id: 'featNote', text: '눌러서 켜고 꺼요' })),
        el('span', { class: 'feats' }, ...FEATS.map(([k, t, tip]) => el('button', { type: 'button', id: `feat-${k}`, class: 'fbtn', title: tip, 'aria-pressed': 'false', onclick: () => { SFX.play('tap'); emit('host:settings', { on: { [k]: !S.on?.[k] } }); } }, t)))
      ),
      stepper('게임 기간', '하루 = 뉴스 → 거래 → 마감', 'days', S.days, (v) => `${v}일`, (d) => S.days + d),
      stepper('거래 시간', '하루에 사고파는 시간', 'tradeSec', S.tradeSec, (v) => `${Math.floor(v / 60)}분 ${v % 60 ? `${v % 60}초` : ''}`.trim(), (d) => S.tradeSec + d * 30),
      stepper('처음 받는 돈', '모두 같은 돈으로 시작', 'startCash', S.startCash, (v) => wonKo(v), (d) => CASH[Math.max(0, Math.min(CASH.length - 1, CASH.indexOf(S.startCash) + d))]),
      el('button', { type: 'button', class: 'btn sec', style: { width: '100%' }, onclick: openRules }, icon('lightbulb'), '게임 방법 화면 보기'),
      el('button', { type: 'button', id: 'practiceBtn', class: 'btn sec', style: { width: '100%', marginTop: '.4rem' }, onclick: startPractice }, '🌱 연습 하루 해 보기', el('small', { text: ' (끝나면 돈이 처음으로)' }))
    );
    return [join, wall, sets];
  }
  // 대기실에서 켜고 끄는 기능 (반 수준에 맞춰 한 판에 하나씩 늘려 가요)
  const FEATS = [
    ['div', '🎁 배당', '배당 회사는 배당일(3일째, 6일째…)에 배당금을 줘요. 성장 회사는 배당이 없는 대신 좋은 소식에 크게 뛰어요.'],
    ['hint', '🎫 확인권', '소문 확인권: 소문이 나온 날 1만 원을 내고 소문의 출처를 확인해요.'],
    ['etf', '🧺 묶음 상품', '8개 회사를 한 번에 담는 묶음 상품(ETF)을 사고팔 수 있어요.'],
    ['fee', '🧾 수수료', `사고팔 때마다 거래 금액의 수수료를 내요.`],
  ];
  // 연습 날: 하루를 해 본 뒤 모두 처음 돈으로 돌아가요 (초보 모드)
  function startPractice() {
    if (!S.playerCount) return T.toast('아직 들어온 학생이 없어요.');
    SFX.play('tap');
    emit('host:practice', {});
  }
  function setSetting(key, v) {
    SFX.play('tap');
    emit('host:settings', { [key]: v });
  }
  function updateLobby() {
    const qrBox = $('#qrBox');
    if (qrBox && info) {
      if (info.qr && !qrBox.querySelector('img')) qrBox.replaceChildren(img(info.qr, 'qr', '접속 QR 코드'));
      if (!info.qr) qrBox.replaceChildren(el('p', { class: 'muted', text: info.tunnel.status === 'starting' || info.tunnel.status === 'connecting' ? '인터넷 주소를 만드는 중…' : '' }));
      $('#urlBox').textContent = info.tunnel.status === 'on' ? info.internet.replace(/\?code=.*/, '') : info.lan[0]?.url.replace(/\?code=.*/, '') || info.localUrl || location.origin;
      $('#tunnelNote').textContent = info.tunnel.status === 'on' ? '어느 와이파이에서든 들어올 수 있어요' : info.tunnel.error || (info.lan.length ? '같은 와이파이에 있어야 들어올 수 있어요' : '');
    } else if (qrBox && !info) $('#urlBox').textContent = location.origin;
    const wall = $('#wall');
    if (!wall) return;
    $('#wallCnt').textContent = `${S.playerCount}명`;
    if (!S.players.length) {
      if (!wall.querySelector('.empty-wall')) wall.replaceChildren(el('div', { class: 'empty-wall' }, img('/illustrations/investor.svg'), '아직 아무도 없어요. 첫 번째 투자자는 누구?'));
    } else {
      const k = S.players.map((p) => `${p.name}${p.online}`).join('|');
      if (wall.dataset.k !== k) {
        wall.dataset.k = k;
        wall.classList.toggle('many', S.players.length > 10);
        wall.replaceChildren(...S.players.map((p) => el('div', { class: `wplayer${p.online ? '' : ' off'}` }, avatar(p.animal, ''), el('span', { text: p.name }))));
      }
    }
    $('#set-days').textContent = `${S.days}일`;
    const gb = $('#goalBox');
    if (gb) {
      const end = Math.round(S.cpi.start * Math.pow(1 + S.cpi.plan.rate / 100, S.days));
      const k = `${S.days}|${S.cpi.plan.text}|${S.depositRate}|${S.mode}`;
      if (gb.dataset.k !== k && S.mode === 'easy') {
        gb.dataset.k = k;
        gb.replaceChildren(
          el('div', { class: 'gtitle' }, '🎯 이번 판 목표: ', el('b', { text: '뉴스 읽고, 나눠 담고, 차분하게!' })),
          el('p', {}, `하루에 뉴스가 하나 나와요. 읽고 "오를까? 내릴까?"를 예측해요(맞히면 +1만 원). 예금은 매일 ${S.depositRate}% 이자가 붙어요. `, el('b', { text: '게임 중 하루는 ⚡ 깜짝 속보가 터져요.' }), ' 한 회사에만 넣으면 위험해요!')
        );
      } else if (gb.dataset.k !== k) {
        gb.dataset.k = k;
        gb.replaceChildren(
          el('div', { class: 'gtitle' }, '🎯 투자 성공 기준: ', el('b', { text: '물가를 이겨라!' })),
          el('div', { class: 'gramen' }, el('span', { class: 'gbowl', text: '🍜' }), el('div', {}, el('small', { text: '오늘 라면 한 봉지' }), el('b', { text: `${num(S.cpi.start)}원` })), el('span', { class: 'garrow', text: '→' }), el('div', {}, el('small', { text: `${S.days}일 뒤에는` }), el('b', { class: 'up', text: `약 ${num(end)}원` }))),
          el('p', {}, `물가가 매일 ${S.cpi.plan.text}씩 올라요. 예금 이자${S.mode === 'adv' ? '' : `(${S.depositRate}%)`}보다 조금 빨라서 `, el('b', { text: '예금만으로는 못 이겨요.' }), ` 퀴즈·미션 보너스는 빼고, 투자로 불린 수익률이 물가 상승률(+${pct(((end / S.cpi.start) - 1) * 100).replace('+', '')})보다 높으면 성공!${S.mode === 'adv' ? ' (심화: 경제 시계에 따라 날마다 달라요)' : ''}`)
        );
      }
    }
    for (const m of ['easy', 'basic', 'adv']) $(`#mode-${m}`)?.classList.toggle('on', S.mode === m);
    const easy = S.mode === 'easy';
    if ($('#feat-div')) $('#feat-div').closest('.featrow').hidden = easy; // 초보 모드는 기능을 모두 꺼요
    if ($('#practiceBtn')) $('#practiceBtn').hidden = !easy;
    for (const [k] of FEATS) {
      const b = $(`#feat-${k}`);
      if (b) {
        b.classList.toggle('on', !!S.on?.[k]);
        b.setAttribute('aria-pressed', String(!!S.on?.[k]));
      }
    }
    if ($('#featNote')) $('#featNote').textContent = '눌러서 켜고 꺼요 · 모드를 바꾸면 처음대로';
    if ($('#modeNote')) $('#modeNote').textContent = S.mode === 'easy' ? '회사 4곳 · 뉴스 하루 1개 · 오를까? 내릴까? 예측 · 5일 추천' : S.mode === 'adv' ? '+ 🕐 경제 시계(경기·물가·금리) · 뉴스 직접 해석 · 거품. 7일 추천' : '회사 뉴스·소문·선반영·분산 투자';
    $('#set-tradeSec').textContent = `${Math.floor(S.tradeSec / 60)}분 ${S.tradeSec % 60 ? `${S.tradeSec % 60}초` : ''}`.trim();
    $('#set-startCash').textContent = wonKo(S.startCash);
  }

  function marketBoard() {
    const cards = el('div', { class: 'cards' }, S.companies.map((c) => el('div', { class: 'ccard', 'data-co': c.id, '--c': c.color })));
    const side = el(
      'div',
      { class: 'side' },
      el('div', { class: 'panel2 feedp' }, el('h3', {}, img('/img/fx/cash.gif'), '실시간 거래', el('small', { id: 'tradeCnt' })), el('div', { id: 'tfeed', class: 'tfeed' })),
      el('div', { class: 'panel2' }, el('h3', {}, img('/img/fx/trophy.png'), '지금 순위 TOP 3'), el('ol', { id: 'miniTop', class: 'mini-top' })),
      el('div', { id: 'todayBox', class: 'panel2' })
    );
    return [cards, side];
  }
  function updateMarket() {
    for (const card of document.querySelectorAll('.ccard')) {
      const c = coOf(card.dataset.co);
      const d = c.price - c.prev;
      const first = c.history.length < 2;
      const live = S.phase === 'trade' || waiting();
      const marks = live || S.phase === 'news' ? T.newsMarks(S.news, c.id) : [];
      const k = `${c.price}|${c.holders}|${c.buyQty}|${c.sellQty}|${c.pressure.toFixed(2)}|${S.phase}|${S.revealed}|${c.bubble}|${marks.length}|${c.gap}|${c.flash?.pct}`;
      if (card.dataset.k === k) continue;
      const oldPrice = Number(card.dataset.price || c.price);
      card.dataset.k = k;
      card.dataset.price = c.price;
      const w = Math.min(50, Math.abs(c.pressure) * 12.5);
      card.replaceChildren(
        el('div', { class: 'ch' }, logo(c.id, ''), c.name, c.bubble ? el('em', { class: 'bubchip', text: '🫧 거품' }) : marks.length ? el('span', { class: 'nmarks' }, ...marks.slice(0, 2)) : el('small', { text: `${c.sector} · 위험 ${c.riskLabel}` })),
        el('div', { class: 'cp' }, el('b', { text: num(c.price) }), first || d || !live ? el('span', { class: `chg ${first ? 'flat' : dir(d)}`, text: first ? '첫날 가격' : `${live && c.flash ? '⚡ ' : ''}${arrow(d)} ${num(Math.abs(d))} (${pct((d / c.prev) * 100)})` }) : Math.abs(c.gap) < 0.5 ? el('span', { class: 'chg flat', text: '오늘 시작 가격' }) : null, live && Math.abs(c.gap) >= 0.5 ? el('span', { class: 'gapchip', title: '어제 마감 → 오늘 아침' }, '🌙 밤사이 ', el('b', { class: dir(c.gap), text: pct(c.gap) })) : null),
        el('div', { class: 'cs' }, spark(c.history, { w: 200, h: 80, dots: true })),
        el(
          'div',
          { class: 'cf' },
          icon('users-three'),
          `주주 ${c.holders}명`,
          S.phase === 'trade' && S.mode !== 'easy' ? el('span', { class: 'press2', title: '사자(빨강)·팔자(파랑)' }, el('i', { class: c.pressure >= 0 ? 'pu' : 'pd', style: { width: `${w}%` } })) : el('span', { style: { flex: 1 } }),
          el('span', { class: 'bq', text: `산 ${c.buyQty}` }),
          el('span', { class: 'sq', text: `판 ${c.sellQty}` })
        )
      );
      if (oldPrice !== c.price) {
        card.classList.remove('flash-up', 'flash-down');
        void card.offsetWidth;
        card.classList.add(c.price > oldPrice ? 'flash-up' : 'flash-down');
      }
    }
    const tf = $('#tfeed');
    if (tf) {
      const k = S.feed.map((f) => f.id).join();
      if (tf.dataset.k !== k) {
        tf.dataset.k = k;
        tf.replaceChildren(
          ...S.feed
            .slice(-9)
            .reverse()
            .map((f) => (f.sys ? el('div', { class: 'tf sys' }, icon('megaphone'), f.sys) : el('div', { class: 'tf' }, avatar(f.animal, 'av'), el('span', { text: f.name }), el('span', { class: `q ${f.side}`, text: `${coOf(f.co)?.name || ''} ${f.qty}${f.co === 'etf' ? '개' : '주'} ${f.side === 'buy' ? '샀어요' : '팔았어요'}` }))))
        );
      }
      $('#tradeCnt').textContent = `${S.companies.reduce((s, c) => s + c.buyQty + c.sellQty, 0)}주`;
    }
    const mt = $('#miniTop');
    if (mt) {
      const top3 = S.top.slice(0, 3);
      const k = top3.map((t) => `${t.name}${Math.round(t.total)}${t.rank}${t.stars}`).join();
      if (mt.dataset.k !== k) {
        mt.dataset.k = k;
        mt.replaceChildren(...top3.map((t) => el('li', {}, el('i', { class: 'medal', text: t.rank }), avatar(t.animal, 'av'), el('b', { text: t.name }), starChip(t.stars), money2(t))));
      }
    }
    const tb = $('#todayBox');
    if (tb) {
      const k = `${S.phase}|${S.quiz?.answered}|${S.quiz?.correct}|${S.mission?.id}|${S.pred?.up}|${S.pred?.down}`;
      if (tb.dataset.k !== k) {
        tb.dataset.k = k;
        tb.replaceChildren();
        if (S.mission) tb.append(el('h3', {}, img('/img/fx/target.png'), `미션: ${S.mission.title}`, el('small', { text: `+${wonKo(S.mission.reward)}` })), el('p', { class: 'mrow', style: { margin: 0 } }, S.mission.desc));
        if (S.pred?.co && (S.phase === 'news' || S.phase === 'trade')) {
          const n = S.pred.up + S.pred.down;
          const upW = n ? (S.pred.up / n) * 100 : 50;
          tb.append(el('div', { class: 'predtv' }, el('b', { text: `🤔 ${coOf(S.pred.co).name}, 장이 끝나면?` }), el('div', { class: 'pbar' }, el('i', { class: 'pu', style: { width: `${upW}%` } }), el('i', { class: 'pd', style: { width: `${100 - upW}%` } })), el('div', { class: 'pnums' }, el('span', { class: 'up', text: `▲ 오른다 ${S.pred.up}명` }), el('span', { class: 'down', text: `▼ 내린다 ${S.pred.down}명` }))));
        }
        if (S.quiz && S.phase === 'news') {
          const ratio = S.quiz.answered ? (S.quiz.correct / S.quiz.answered) * 100 : 0;
          tb.append(el('div', { class: 'qstat', style: { marginTop: '.5rem' } }, img('/img/fx/quiz.png', '', ''), el('span', { text: `퀴즈 ${S.quiz.answered}명 풀었어요` }), el('span', { class: 'qbar' }, el('i', { style: { width: `${ratio}%` } })), el('b', { text: `${Math.round(ratio)}%` })));
          tb.querySelector('.qstat img').style.cssText = 'width:2.2rem;height:2.2rem';
        }
      }
    }
  }

  // ───────────────────── 겹쳐 뜨는 판 ─────────────────────
  function openOv(mode, node, cls = '') {
    ovMode = mode;
    const ov = $('#ov');
    ov.className = `show ${cls}`;
    ov.replaceChildren(node);
    T.hydrateIcons(ov);
    render();
  }
  function closeOv() {
    if (!ovMode) return;
    ovMode = null;
    $('#ov').className = '';
    $('#ov').replaceChildren();
    if (S) {
      drawShops(true);
      render();
    }
  }
  $('#ov').addEventListener('click', (e) => {
    if (e.target.id !== 'ov') return;
    // 어둡게 덮인 화면 위에서도 오른쪽 위 진행 버튼은 눌려요
    const nb = $('#nextBtn').getBoundingClientRect();
    if (ovMode !== 'confirm' && !$('#nextBtn').disabled && e.clientX >= nb.left && e.clientX <= nb.right && e.clientY >= nb.top && e.clientY <= nb.bottom) return $('#nextBtn').click();
    if (['rules', 'players', 'summary', 'lesson', 'clock'].includes(ovMode)) closeOv();
  });
  function confirmBox(msg, yes) {
    openOv(
      'confirm',
      el('div', { class: 'panel', style: { width: '56rem' } }, el('h2', {}, icon('question'), '확인'), el('p', { style: { fontSize: '1.8rem', lineHeight: 1.5 }, text: msg }), el('div', { class: 'ovbtns' }, el('button', { type: 'button', class: 'btn sec', onclick: closeOv }, '아니요'), el('button', { type: 'button', class: 'btn', onclick: () => { closeOv(); yes(); } }, '네')))
    );
  }

  // ── 뉴스 카드 ──
  const TONE = { good: ['#e5383b', '좋은 소식'], bad: ['#1c6ed8', '나쁜 소식'], rumor: ['#8a5cf0', '소문 (사실인지 몰라요)'], macro: ['#c98a00', '경제 뉴스 · 모든 회사'], preview: ['#ff8a00', '예고 · 발표는 내일!'], reveal: ['#e5383b', '발표 · 어제 예고된 소식'], hidden: ['#4f6a9a', '회사 뉴스 · 좋을까? 나쁠까?'], mixed: ['#4f6a9a', '회사 뉴스 · 좋을까? 나쁠까?'], bubble: ['#1aa3c9', '🫧 거품 경고'], clock: ['#c98a00', '오늘의 경제'], div: ['#2f9e57', '🎁 배당 소식'], exdiv: ['#2f9e57', '🎁 배당락'] };
  function openNews(i) {
    newsIdx = i;
    const n = S.news[i];
    if (!n) return closeOv();
    const [tone, ribbon] = TONE[n.kind] || TONE[n.tag];
    const co = n.co ? coOf(n.co) : null;
    const total = S.news.length;
    const last = i === total - 1;
    const keyName = n.key ? (n.kind === 'macro' ? '중요한 경제 사건' : '중요한 소식') : '';
    const card = el(
      'div',
      { class: `evcard${n.key ? ' key' : ''}` },
      el('div', { class: 'face back' }, n.key ? el('div', { class: 'keyback' }, img('/img/fx/megaphone.png'), el('span', { text: `⭐ ${keyName}` }), el('b', { text: n.key })) : el('div', {}, img('/img/fx/news.png'), el('b', { text: `${dayName()} 아침 뉴스` }), el('span', { text: `${i + 1} / ${total}` }))),
      el(
        'div',
        { class: 'face front', '--tone': tone, '--art': co ? co.color : '#ffe08a' },
        el('div', { class: 'art' }, n.clock ? T.clockRing(S.clock) : img(co ? `/img/co/${co.id}.png` : n.kind === 'rumor' ? '/img/fx/megaphone.png' : n.tag === 'div' ? '/img/fx/gift.png' : '/img/fx/growth.gif', 'big'), n.kind === 'clock' ? null : el('div', { class: 'artname', text: co ? co.name : n.tag === 'div' ? '배당 회사들' : '모든 회사' })),
        el(
          'div',
          { class: 'evc' },
          el(
            'div',
            { class: 'evm' },
            el('div', { class: 'ribs' }, n.key ? el('span', { class: 'rib keyr', text: `⭐ ${keyName} · ${n.key}` }) : null, el('span', { class: 'rib', text: ribbon })),
            el('h3', { class: 'evt', text: n.title }),
            n.rate || n.infl ? el('div', { class: 'evrates' }, T.econSigns(n, 'evrate')) : null,
            el('p', { class: 'evx', text: n.body }),
            n.dividend ? el('p', { class: 'evd' }, icon('gift'), `장이 끝날 때 이 주식을 가진 사람은 1주당 ${won(n.dividend)}을 받아요!`) : null,
            el('div', { class: 'eve' }, img('/img/fx/bulb.gif'), n.think)
          ),
          el(
            'div',
            { class: 'evb' },
            el('small', { text: `뉴스 ${i + 1} / ${total}` }),
            el('span', {}, i > 0 ? el('button', { type: 'button', class: 'btn sec', onclick: () => { SFX.play('tap'); openNews(i - 1); } }, '◀ 이전') : null, ' ', el('button', { type: 'button', class: 'btn', onclick: () => { SFX.play('tap'); if (last) { lockNext(900); closeOv(); } else openNews(i + 1); } }, last ? '뉴스 다 봤어요 ✓' : '다음 뉴스 ▶'))
          )
        )
      )
    );
    openOv('news', el('div', { class: 'evwrap' }, card));
    fitNews(card);
    if (n.key) SFX.play('drum');
    setTimeout(() => {
      card.classList.add('flip');
      SFX.play('whoosh');
      setTimeout(() => SFX.play(n.tag === 'bad' ? 'down' : n.tag === 'good' ? 'up' : 'tick', 0.7), 500);
    }, n.key ? 2200 : i === 0 ? 900 : 350);
  }

  // 뉴스 글이 길어 카드를 넘치면 글자를 조금씩 줄여요 (아래 버튼이 늘 보이도록)
  function fitNews(card) {
    const m = card.querySelector('.evm');
    if (!m) return;
    const fit = () => {
      for (let fs = 1; fs >= 0.7; fs -= 0.05) {
        m.style.setProperty('--fs', fs.toFixed(2));
        if (m.scrollHeight <= m.clientHeight + 1) break;
      }
    };
    fit();
    document.fonts?.ready.then(() => card.isConnected && fit());
  }

  // ── 가격 발표 ──
  function openReveal() {
    const res = S.result;
    if (!res) return;
    const grid = el('div', { class: 'rv-grid' });
    const cells = res.changes.map((c) => {
      const co = coOf(c.co);
      const numEl = el('span', { class: 'num rolling', text: num(c.from) });
      const cell = el('div', { class: 'rvc' }, logo(c.co, ''), el('b', { class: 'n', text: co.name }), el('div', { class: 'pz' }, numEl, el('small', { text: '원' })), el('div', { class: 'bigchg', text: '두구두구…' }), el('div', { class: 'rvsub', text: '\u00a0' }));
      grid.append(cell);
      return { c, cell, numEl };
    });
    const btn = el('button', { type: 'button', class: 'btn', disabled: true, onclick: res.lesson ? openLesson : openSummary }, res.lesson ? '오늘의 주식 개념 📘' : '결과 자세히 보기 ▶');
    openOv('reveal', el('div', { class: 'panel reveal' }, el('h2', {}, img('/img/fx/chart.gif'), `${S.practice ? '연습 날' : `${res.day}일째`} 주가 발표`, el('small', { class: 'rvnote', text: S.mode === 'easy' ? '큰 숫자 = 어제보다 얼마나 변했나' : '큰 숫자 = 오늘 시작 가격에서 마감까지' })), grid, el('div', { class: 'ovbtns' }, btn)));
    SFX.play('drum');
    // 오른 폭이 작은 회사부터 차례로 공개 (가장 큰 변화는 마지막에!)
    const orderIdx = cells.map((_, i) => i).sort((a, b) => Math.abs(cells[a].c.pct) - Math.abs(cells[b].c.pct));
    orderIdx.forEach((idx, k) => {
      setTimeout(() => {
        const { c, cell, numEl } = cells[idx];
        numEl.classList.remove('rolling');
        cell.classList.add('in', dir(c.pct));
        countUp(numEl, c.from, c.to, 700, num);
        cell.querySelector('.bigchg').textContent = `${arrow(c.pct)} ${pct(c.pct)}`;
        if (S.mode === 'easy') {
          const pr = res.pred && res.pred.co === c.co;
          cell.querySelector('.rvsub').replaceChildren(pr ? el('span', {}, '🤔 예측 성공 ', el('b', { text: `${res.pred.ok}명` })) : '\u00a0');
        } else cell.querySelector('.rvsub').replaceChildren(el('span', {}, '어제보다 ', el('b', { class: dir(c.dayPct), text: pct(c.dayPct) })), Math.abs(c.gap) >= 0.5 ? el('span', {}, '🌙 밤사이 ', el('b', { class: dir(c.gap), text: pct(c.gap) })) : '', c.flash ? el('span', {}, '⚡ ', el('b', { class: dir(c.flash.pct), text: pct(c.flash.pct) })) : '');
        setShop(c.co, c.to, c.from);
        const shop = document.querySelector(`.shop[data-co="${c.co}"]`);
        shop?.classList.remove('boom', 'rocket');
        void shop?.offsetWidth;
        shop?.classList.add('boom');
        if (c.bubble === 'pop') cell.append(el('span', { class: 'stamp down', text: '🫧 거품 꺼짐' }));
        else if (c.bubble === 'new') cell.append(el('span', { class: 'stamp bubst', text: '🫧 거품 경고' }));
        else if (c.shock) cell.append(el('span', { class: 'stamp down', text: '⚡ 깜짝 속보' }));
        else if (c.beat) cell.append(el('span', { class: 'stamp', text: '기대 이상!' }));
        else if (c.pricedin !== undefined) cell.append(el('span', { class: 'stamp down', text: '선반영!' }));
        else if (c.preview) cell.append(el('span', { class: 'stamp', text: '기대감 ↑' }));
        if (c.limit && !c.shock && c.bubble !== 'pop') {
          cell.append(el('span', { class: `stamp ${c.limit}`, text: c.limit === 'up' ? '상한가!' : '하한가' }));
          if (c.limit === 'up') {
            SFX.play('limitup');
            shop?.classList.add('rocket');
            T.confetti(1800, 0.6);
          } else SFX.play('crash');
        } else if (c.pct >= 15) {
          SFX.play('limitup');
          shop?.classList.add('rocket');
        } else if (c.pct <= -12 || c.shock || c.bubble === 'pop') {
          SFX.play('crash');
          T.shake(cell);
        } else SFX.play(c.pct > 0 ? 'up' : c.pct < 0 ? 'down' : 'tick');
        if (k === orderIdx.length - 1) {
          btn.disabled = false;
          revealDoneDay = res.day;
          render();
          setTimeout(() => SFX.play('dayend'), 600);
          setTimeout(() => tellRevealed('result', res.day), 1000); // 숫자가 멈춘 뒤에 학생 화면에도
        }
      }, 1300 + k * 1100);
    });
  }

  // ── 오늘의 주식 개념 (선반영 / 분산 투자) ──
  function openLesson() {
    SFX.play('tap');
    const L = S.result.lesson;
    if (!L) return openSummary();
    const co = coOf(L.co);
    let left;
    let right;
    if (L.kind === 'macro') {
      // 아래 macroLesson에서 만들어요
    } else if (L.kind === 'bubble') {
      const ps = L.prices;
      const hi = Math.max(...ps);
      const lo = Math.min(...ps) * 0.9;
      const peak = ps.indexOf(hi);
      left = el(
        'div',
        { class: 'lleft' },
        el('div', { class: 'lco' }, logo(co.id, ''), co.name),
        el('div', { class: 'lcols bubcols', style: { gridTemplateColumns: `repeat(${ps.length}, 1fr)` } }, ps.map((v, i) => el('div', { class: `lcol ${i === ps.length - 1 ? 'down' : i >= ps.length - 1 - L.warnDays - 1 && i > 0 ? 'up' : 'flat'}` }, el('em', { text: i === peak ? '🫧' : i === ps.length - 1 ? '💥' : ' ' }), el('i', { style: { height: `${20 + ((v - lo) / (hi - lo || 1)) * 80}%`, animationDelay: `${i * 0.25}s` } }), el('b', { text: num(v) }), el('small', { text: i === ps.length - 1 ? '오늘' : i === peak ? '꼭대기' : '' }))))
      );
      right = el(
        'div',
        { class: 'lright' },
        el('p', { class: 'lq' }, '쑥쑥 오르던 주가가 왜 ', el('b', { class: 'down', text: `하루 만에 ${pct(L.pct)}?` })),
        el('div', { class: 'lstep' }, el('b', { text: '① 부풀기' }), el('span', { text: L.cause === 'news' ? `좋은 소식으로 오르자 친구들이 계속 따라 사서 며칠 만에 +${L.rise}%! "더 오를 거야!" 하는 기대가 소식보다 더 크게 부풀었어요.` : `친구들이 며칠째 몰려 사서 +${L.rise}%! "다들 사니까 나도!" 하며 따라 사는 사람이 늘어 열기가 식지 않았어요.` })),
        el('div', { class: 'lstep' }, el('b', { text: '② 꺼짐' }), el('span', { text: L.cause === 'news' ? '좋은 소식은 진짜였지만, 기대만큼의 값어치는 아니었어요. 누군가 팔기 시작하자 다들 팔려고 하고, 사려는 사람이 없어 한꺼번에 무너졌어요.' : '회사가 그만큼 좋아진 건 아니었어요. 누군가 팔기 시작하자 다들 팔려고 하고, 사려는 사람이 없어 한꺼번에 무너졌어요.' })),
        el('div', { class: 'lconcept' }, el('b', { text: '거품' }), el('span', { text: '회사의 실제 가치보다 기대와 인기 때문에 가격이 너무 오른 것. 언제 꺼질지 아무도 모르지만, 꺼질 때는 아주 빠르게 떨어져요.' })),
        el('p', { class: 'lsay', text: '💬 모두가 흥분해서 살 때, 한 번 더 생각하기' }),
        el('p', { class: 'lstat', text: `거품 경고 때 이 주식을 가지고 있던 친구 ${L.holders}명 중 ${L.escaped}명이 꺼지기 전에 팔았어요.` })
      );
    } else if (L.kind === 'pricedin') {
      const ps = L.prices;
      const lo = Math.min(...ps) * 0.92;
      const hi = Math.max(...ps);
      const col = (label, v, cls, chg) => el('div', { class: `lcol ${cls}` }, chg ? el('em', { class: cls, text: chg }) : el('em', { text: ' ' }), el('i', { style: { height: `${20 + ((v - lo) / (hi - lo || 1)) * 80}%` } }), el('b', { text: num(v) }), el('small', { text: label }));
      left = el(
        'div',
        { class: 'lleft' },
        el('div', { class: 'lco' }, logo(co.id, ''), co.name),
        el('div', { class: 'lcols' }, col('예고 전', ps[0], 'flat'), col('예고 날', ps[1], 'up', `${arrow(L.prePct)} ${pct(L.prePct)}`), col('발표 날', ps[2], L.beat ? 'up' : 'down', `${arrow(L.pct)} ${pct(L.pct)}`))
      );
      right = el(
        'div',
        { class: 'lright' },
        L.beat ? el('p', { class: 'lq' }, '예고로 이미 올랐는데 왜 ', el('b', { class: 'up', text: '또 올랐을까?' })) : el('p', { class: 'lq' }, '좋은 소식이 나왔는데 왜 ', el('b', { class: 'down', text: '내렸을까?' })),
        el('div', { class: 'lstep' }, el('b', { text: '① 예고' }), el('span', { text: `"${L.previewTitle.replace(/"/g, '')}" → 미리 사려는 사람이 몰려서 먼저 올랐어요.` })),
        el('div', { class: 'lstep' }, el('b', { text: '② 발표' }), el('span', { text: L.beat ? `"${L.revealTitle.replace(/"/g, '')}" → 모두의 예상보다 훨씬 좋았어요! 예상을 넘은 부분은 새 정보라서 또 올랐어요.` : '모두 이미 아는 소식! 새로 살 사람은 적고, 미리 산 사람들은 "이제 팔자!" → 내렸어요.' })),
        el('div', { class: 'lconcept' }, el('b', { text: '선반영(미리 반영)' }), el('span', { text: L.beat ? '예상한 만큼은 발표 전에 이미 주가에 들어가 있어요. 주가를 다시 움직이는 건 아무도 예상 못 한 새 정보예요.' : '사람들이 미리 알게 된 소식은 발표 전에 이미 주가에 들어가 있어요. 모두가 아는 좋은 소식은 더 이상 기회가 아닐 수 있어요.' })),
        el('p', { class: 'lsay', text: L.beat ? '💬 주가는 "좋은 소식"보다 "예상보다 좋은 소식"에 움직여요' : '💬 "소문에 사고, 뉴스에 팔아라"' }),
        el('p', { class: 'lstat', text: `예고 날 이 주식을 가지고 있던 친구 ${L.preHolders}명 중 ${L.sold}명이 오늘 팔았어요.${L.beat ? ' 이번엔 들고 있던 친구가 이득!' : ''}` })
      );
    } else {
      const sp = L.spread;
      const maxAbs = Math.max(5, ...[sp.one, sp.many].filter(Boolean).flatMap((g) => [Math.abs(g.avg), Math.abs(g.worst)]));
      const bar = (label, g, cls) =>
        el(
          'div',
          { class: `lcmp ${cls}` },
          el('b', { text: label }),
          g
            ? el('div', { class: 'lbars' }, el('div', { class: 'lworst' }, el('small', { text: '가장 크게 잃은 친구' }), el('span', { class: 'ltrack' }, el('i', { class: dir(g.worst), style: { width: `${(Math.abs(g.worst) / maxAbs) * 100}%` } })), el('em', { class: dir(g.worst), text: pct(g.worst) })), el('div', {}, el('small', { text: '평균' }), el('span', { class: 'ltrack' }, el('i', { class: dir(g.avg), style: { width: `${(Math.abs(g.avg) / maxAbs) * 100}%` } })), el('em', { class: dir(g.avg), text: pct(g.avg) })), el('small', { class: 'ln', text: `${g.n}명` }))
            : el('span', { class: 'muted', text: '이렇게 한 친구가 없었어요' })
        );
      left = el('div', { class: 'lleft shock' }, el('div', { class: 'lflash', text: '⚡ 깜짝 속보' }), logo(co.id, 'lbig'), el('b', { class: 'lt', text: L.title }), el('em', { class: 'down', text: `${co.name} ${pct(L.pct)}` }), el('small', { text: '아침 뉴스에도 없던 일! 아무도 미리 알 수 없었어요.' }));
      right = el(
        'div',
        { class: 'lright' },
        el('p', { class: 'lq', text: '오늘 우리 반 결과 (주가 때문에 변한 정도)' }),
        bar('🥚 한 회사에만 (몰빵)', sp.one, 'one'),
        bar('🧺 3곳 이상 나눠 담기', sp.many, 'many'),
        el('div', { class: 'lconcept' }, el('b', { text: '분산 투자' }), el('span', { text: '여러 회사에 나눠 투자하면, 한 회사에 갑자기 나쁜 일이 생겨도 다른 회사들이 받쳐 줘서 크게 망하지 않아요. ("가장 크게 잃은 친구"를 비교해 보세요!)' })),
        el('p', { class: 'lsay', text: '💬 "달걀을 한 바구니에 담지 마라"' })
      );
    }
    if (L.kind === 'macro') [left, right] = macroLesson(L);
    openOv('lesson', el('div', { class: `panel lessonp${L.simple ? ' simple' : ''}` }, el('h2', {}, el('span', { class: 'keyrib2', text: '⭐ 꼭 기억해요!' }), img('/img/fx/bulb.gif'), `오늘의 주식 개념: ${L.kind === 'pricedin' ? (L.beat ? '선반영과 새 정보' : '선반영') : L.kind === 'macro' ? L.topic : L.kind === 'bubble' ? '거품' : '분산 투자'}`), left, right, el('div', { class: 'ovbtns' }, el('button', { type: 'button', class: 'btn sec', onclick: () => { closeOv(); goNext(); } }, S.practice ? '연습 끝! 처음으로 ▶' : S.day >= S.days ? '최종 결과 🏆' : '다음 날 ▶'), ' ', el('button', { type: 'button', class: 'btn', onclick: openSummary }, '결과 자세히 보기 ▶'))));
    setTimeout(() => SFX.play(L.kind === 'pricedin' ? 'news' : 'bonus'), 200);
  }

  // 심화 모드 경제 뉴스 카드: 같은 뉴스에 회사마다 얼마나 움직였는지 (위험도 낮은 순)
  function macroLesson(L) {
    const rows = [...L.items].sort((a, b) => a.risk - b.risk);
    const maxAbs = Math.max(4, ...rows.map((r) => Math.abs(r.macro)));
    const left = el(
      'div',
      { class: `lleft macro ${L.tag}` },
      el('div', { class: 'lflash', text: L.tag === 'good' ? '📈 경제 뉴스' : '📉 경제 뉴스' }),
      el('b', { class: 'lt', text: L.title }),
      L.simple ? el('p', { class: 'lmwhy' }, el('b', { text: '왜 움직였을까? ' }), L.why) : null, // 심화에서는 흐름 그림과 회사별 설명이 같은 이야기를 해요
      L.clock ? T.clockStrip(S.clock) : null,
      L.rate || L.infl ? el('div', { class: 'lrates' }, T.econSigns(L, 'lrate')) : null,
      L.simple ? null : T.flowSteps(L.flow),
      el('div', { class: 'lwhy' }, rows.filter((r) => r.why).map((r) => el('p', {}, el('b', { text: `${coOf(r.co).name}: ` }), r.why)))
    );
    if (L.simple) return [left, el('div', { class: 'lright' }, el('p', { class: 'lq', text: '어떻게 주가까지 이어졌을까?' }), T.flowSteps(L.flow), el('div', { class: 'lconcept' }, el('b', { text: L.topic }), el('span', { text: L.point })), el('p', { class: 'lsay', text: L.say }))];
    const right = el(
      'div',
      { class: 'lright' },
      el('p', { class: 'lq', text: '같은 뉴스, 회사마다 얼마나 움직였을까?' }),
      el('small', { class: 'lsub', text: '경제 뉴스 때문에 움직인 만큼 · 위에서부터 위험도 낮은 순 (괄호: 실제 오늘 변화)' }),
      el(
        'div',
        { class: 'mbars' },
        rows.map((r, i) =>
          el(
            'div',
            { class: `mb${r.why ? ' special' : ''}`, style: { animationDelay: `${i * 0.12}s` } },
            logo(r.co, ''),
            el('span', { class: 'mn', text: coOf(r.co).name }),
            el('span', { class: 'mr', text: '●'.repeat(r.risk) + '○'.repeat(4 - r.risk) }),
            el('span', { class: 'mtrack' }, el('i', { class: dir(r.macro), style: { width: `${(Math.abs(r.macro) / maxAbs) * 50}%`, [r.macro >= 0 ? 'left' : 'right']: '50%' } })),
            el('b', { class: dir(r.macro), text: pct(r.macro) }),
            el('small', { text: `(${pct(r.pct)})` })
          )
        )
      ),
      el('div', { class: 'lconcept' }, el('b', { text: L.topic }), el('span', { text: L.point })),
      el('p', { class: 'lsay', text: L.say })
    );
    return [left, right];
  }

  function openRulesEasy() {
    const rc = (src, b, sub) => el('div', { class: 'rcard' }, img(src), el('b', { text: b }), el('small', { text: sub }));
    openOv(
      'rules',
      el(
        'div',
        { class: 'panel rulesp' },
        el('h2', {}, img('/img/fx/bulb.gif'), '두근두근 주식시장 게임 방법 (🌱 초보)'),
        el('div', { class: 'rgrid' }, rc('/img/fx/news.png', '① 아침 뉴스', '하루에 회사 소식이 하나! 읽고 휴대폰으로 "오를까? 내릴까?"를 골라요.'), rc('/img/fx/stocks.png', '② 장 열림', '주식을 사면 그 회사의 주인(주주)! 장이 열려 있는 동안 주가는 그대로예요.'), rc('/img/fx/bell.gif', '③ 장 마감', '주가가 한 번에 바뀌어요. 뉴스대로 움직일 때가 많지만 열 번 중 두 번쯤은 반대예요.'), rc('/img/fx/trophy.png', '④ 투자왕', `${S.days}일 뒤 전 재산이 가장 많은 사람이 1등!`)),
        el('p', { class: 'rnote' }, '주식이란? 회사를 아주 잘게 나눈 조각이에요. 주식을 가진 사람(주주)은 회사가 잘되면 주가가 올라 이익을 보고, 회사가 어려우면 손해를 봐요.'),
        el('p', { class: 'rnote' }, `🏦 예금: 매일 ${S.depositRate}% 이자가 붙고 줄지 않아요. 주식은 더 벌 수도, 잃을 수도 있어요. 위험도(●)가 높은 회사일수록 크게 움직여요.`),
        el('p', { class: 'rnote' }, '⚡ 깜짝 속보: 게임 중 하루는 아무도 모르던 일이 터져서 한 회사 주가가 크게 떨어져요. 달걀을 한 바구니에 담지 마세요!'),
        el('p', { class: 'rnote' }, `🎁 보너스: 예측 성공 +1만 원, 퀴즈 정답 +2만 원, 미션 성공 +3만 원. ⭐ 하루 수익률 1·2·3등은 별! 🔥 ${S.boostDay}일째부터 순위가 아래쪽 절반이면 보너스 2배!`),
        el('p', { class: 'rnote' }, el('b', { style: { color: 'var(--up)' }, text: '▲ 빨강 = 올랐어요' }), '  ', el('b', { style: { color: 'var(--down)' }, text: '▼ 파랑 = 내렸어요' })),
        el('div', { class: 'ovbtns' }, el('button', { type: 'button', class: 'btn', onclick: closeOv }, '알겠어요!'))
      )
    );
  }
  function openSummary() {
    SFX.play('tap');
    const res = S.result;
    const path = (c) => el('small', { class: 'wpath', text: `어제 ${num(c.yclose)} → ${c.from === c.yclose ? '' : `아침 ${num(c.from)} → `}마감 ${num(c.to)}` });
    const row = (c, quiet) => el('div', { class: `wy ${dir(c.pct)}${quiet ? ' q' : ''}` }, logo(c.co, ''), el('b', {}, coOf(c.co).name, quiet ? null : path(c)), el('span', { class: `chg ${dir(c.pct)}`, title: '오늘 시작 → 마감', text: `${arrow(c.pct)} ${pct(c.pct)}` }), quiet ? path(c) : null, c.reasons.length ? el('p', { text: c.reasons.join(' ') }) : null, c.tags.length ? el('div', { class: 'wtags' }, c.tags.map((t) => el('span', { class: `wt ${t.k}`, text: t.t }))) : null);
    const quiet = res.changes.filter((c) => !c.reasons.length);
    const why = el(
      'div',
      { class: 'why' },
      res.notes.map((n) => el('div', { class: `note ${n.k}` }, el('b', { text: n.t }), el('span', { text: n.d }))),
      res.changes.filter((c) => c.reasons.length).map((c) => row(c)),
      quiet.length ? el('p', { class: 'quiet-h' }, el('b', { text: '회사 소식 없이 움직인 곳' }), ` ${quiet.some((c) => c.tags.some((t) => t.k === 'macro')) ? '오늘은 경제 뉴스가 모든 회사를 함께 움직였어요.' : '특별한 소식이 없어도 주가는 날마다 조금씩 출렁여요.'}`) : null,
      el('div', { class: 'quiet2' }, quiet.map((c) => row(c, true))),
      res.dividends.map((d) => el('div', { class: 'rumorline', style: { background: '#e6f8ec' } }, img('/img/fx/gift.png'), `${coOf(d.co).name} 주주들은 1주당 ${won(d.per)}의 배당금을 받았어요!`))
    );
    const side = el(
      'div',
      { class: 'sumside' },
      el(
        'div',
        { class: 'mvpbox' },
        el('small', { text: '오늘의 투자왕 (하루 투자 수익률)' }),
        res.stars.length
          ? el('ol', { class: 'kings' }, res.stars.slice(0, 4).map((k) => el('li', { class: `k${k.place}` }, el('i', { text: '⭐'.repeat(k.star) }), avatar(k.animal, 'av'), el('b', { text: k.name }), el('span', { class: 'up', text: pct(k.pct) }))))
          : el('p', { class: 'nokings', text: '오늘은 투자로 이익을 본 친구가 없어요. 내일 다시 도전!' })
      ),
      el('div', { class: 'panel2' }, el('h3', {}, img('/img/fx/trophy.png'), '우리 반 TOP 5', el('small', { text: '전 재산 순서' })), el('ol', { class: 'big-top' }, res.top.map((t, i) => el('li', { style: { animationDelay: `${i * 0.12}s` } }, el('i', { class: 'medal', text: t.rank }), avatar(t.animal, 'av'), el('b', { text: t.name }), starChip(t.stars), money2(t)))), S.mode === 'easy' ? el('p', { class: 'beatline' }, '🤔 오늘 예측을 맞힌 친구 ', el('b', { text: `${res.pred?.ok ?? 0}명` }), ` / ${S.playerCount}명`) : el('p', { class: 'beatline' }, '🍜 물가를 이기는 친구 ', el('b', { text: `${res.beat}명` }), ` / ${S.playerCount}명`))
    );
    openOv(
      'summary',
      el(
        'div',
        { class: 'panel summary' },
        el('h2', {}, img('/img/fx/bulb.gif'), '주가는 왜 움직였을까?'),
        why,
        side,
        el('div', { class: 'sumfoot' }, el('span', {}, `미션 "${S.mission.title}" 성공 ${res.missionWins}명`, res.spread && (res.spread.one || res.spread.many) ? el('small', { class: 'spline' }, `🥚 몰빵 ${res.spread.one ? `평균 ${pct(res.spread.one.avg)} (최저 ${pct(res.spread.one.worst)})` : '없음'}  ·  🧺 나눠 담기 ${res.spread.many ? `평균 ${pct(res.spread.many.avg)} (최저 ${pct(res.spread.many.worst)})` : '없음'}`) : null), el('span', {}, el('button', { type: 'button', class: 'btn sec', onclick: closeOv }, '닫기'), ' ', el('button', { type: 'button', class: 'btn', onclick: () => { closeOv(); goNext(); } }, S.practice ? '연습 끝! 처음으로 ▶' : S.day >= S.days ? '최종 결과 🏆' : '다음 날 ▶')))
      )
    );
    if (res.stars.length) setTimeout(() => SFX.play('bonus'), 300);
  }

  // ── 최종 결과 ──
  function openFinal() {
    const f = S.final;
    if (!f) return;
    SFX.setBgm(false);
    SFX.play('drum');
    const pod = el(
      'div',
      { class: 'fpod' },
      [1, 0, 2].map((i) => {
        const p = f.podium[i];
        if (!p) return null;
        return el('div', { class: `fp p${i + 1}` }, i === 0 ? img('/img/fx/crown.png', 'crown') : null, avatar(p.animal, 'av'), el('b', { text: p.name }), el('span', { text: wonKo(p.total) }), el('span', { class: 'tot' }, '📈 투자 ', el('em', { class: dir(p.inv), text: pct(p.inv) })), el('span', { class: 'tot' }, `🎁 보너스 ${wonKo(p.bonus)}`), el('i', { text: p.rank }));
      })
    );
    const awards = el('div', { class: 'fawards' }, el('h3', { style: { margin: 0, fontSize: '1.8rem', fontWeight: 400 } }, '특별상'), f.awards.map((a, i) => el('div', { class: 'fa', style: { animationDelay: `${4.2 + i * 0.2}s` } }, avatar(a.animal, 'av'), el('div', {}, el('b', { text: a.title }), el('span', { text: `${a.name} · ${a.value}` })))));
    const cos = el(
      'div',
      { class: 'fcos' },
      f.companies.map((c) => el('div', { class: 'fco', title: c.div ? `주가 ${pct(c.pricePct)} + 배당금 1주 ${num(c.div)}원` : '배당 없음 (성장 회사)' }, logo(c.co, ''), el('div', {}, el('div', { text: coOf(c.co).name }), el('b', { class: dir(c.pct), style: { fontWeight: 400 }, text: `${arrow(c.pct)} ${pct(c.pct)}` }), !S.on?.div ? null : c.div ? el('small', { class: 'fdiv', text: `🎁 배당 ${num(c.div)}원 포함` }) : el('small', { class: 'fdiv g', text: '🚀 배당 없음' })))),
      f.whatif ? el('div', { class: 'fco split' }, el('span', { class: 'bk', text: '🧺' }), el('div', {}, el('div', { text: `${f.companies.length}곳 나눠 담기` }), el('b', { class: dir(f.whatif.split), style: { fontWeight: 400 }, text: `${arrow(f.whatif.split)} ${pct(f.whatif.split)}` }))) : null
    );
    openOv('final', el('div', { class: 'panel finalp' }, el('h2', {}, img('/img/fx/trophy.gif'), '우리 반 투자왕 시상식', img('/img/fx/trophy.gif')), pod, awards, f.cpi ? el('div', { class: 'fcpi' }, el('span', { class: 'gbowl', text: '🍜' }), el('div', {}, el('small', { text: '물가 (라면 한 봉지)' }), el('b', {}, `${num(f.cpi.start)}원 → ${num(f.cpi.now)}원 `, el('em', { class: 'up', text: pct(f.cpi.pct) }))), el('div', {}, el('small', { text: '예금만 했다면' }), el('b', { class: f.cpi.depositOnly > f.cpi.pct ? 'up' : 'down', text: pct(f.cpi.depositOnly) })), el('div', { class: 'fbeat' }, el('small', { text: '물가를 이긴 친구' }), el('b', {}, `${f.cpi.beat}명`, el('small', { text: ` / ${f.list.length}명` })), el('small', { class: 'fnote', text: '퀴즈·미션 보너스 빼고, 투자로 불린 수익률로 비교' }))) : null, el('div', { style: { gridColumn: '1 / -1' } }, el('p', { style: { margin: '0 0 .4rem', fontSize: '1.3rem' }, text: `우리 반 투자 수익률 평균 ${pct(f.avgPct)} · 만약에 첫날 100만 원을 한 회사에 몰빵했다면? ${f.companies.length}곳에 나눠 담았다면? (${Math.max(1, f.played)}일 동안${S.on?.div ? ', 받은 배당금까지' : ''})${f.fee ? ` · 우리 반이 낸 거래 수수료 모두 ${wonKo(f.fee.total)}` : ''}` }), cos), el('div', { class: 'ovbtns', style: { gridColumn: '1 / -1', marginTop: 0 } }, el('button', { type: 'button', class: 'btn sec', onclick: openLearned }, '우리가 배운 것 📘'), el('button', { type: 'button', class: 'btn', onclick: closeOv }, '닫기'))));
    setTimeout(() => {
      SFX.play('win');
      T.confetti(4200, 1.6);
      T.coinRain(24);
    }, 3500);
    for (const t of [700, 2000]) setTimeout(() => SFX.play('drum'), t);
    const day = S.day;
    setTimeout(() => tellRevealed('final', day), 4600); // 1등까지 나온 뒤에 학생 화면에도
  }

  // ── 우리가 배운 경제 지식 + 돌아보기 (게임이 끝난 뒤) ──
  function openLearned() {
    SFX.play('tap');
    const ask = ['좋은 소식에도 주가가 내린 날, 왜 그랬을까요?', '깜짝 속보 날, 몰빵한 친구와 나눠 담은 친구는 어떻게 달랐나요?', '물가를 이긴 친구와 못 이긴 친구는 무엇이 달랐나요?', '소문을 믿었을 때는 어땠나요?', '진짜 투자에서 조심할 점은 무엇일까요?'];
    openOv(
      'rules',
      el('div', { class: 'panel learnp' },
        el('h2', {}, img('/img/fx/bulb.gif'), '우리가 배운 경제 지식'),
        el('ol', { class: 'lk' }, S.final.learned.map((x, i) => el('li', { style: { animationDelay: `${i * 0.25}s` } }, el('small', { text: `${x.day}일째` }), el('b', { text: x.topic }), el('span', { text: x.say })))),
        el('div', { class: 'lask' }, el('b', { text: '🗣️ 함께 이야기해요' }), el('ul', {}, ask.map((q) => el('li', { text: q })))),
        el('div', { class: 'ovbtns' }, el('button', { type: 'button', class: 'btn sec', onclick: openFinal }, '시상식 다시 보기'), el('button', { type: 'button', class: 'btn', onclick: closeOv }, '닫기'))
      )
    );
  }

  // ── 게임 방법 ──
  function openRules() {
    if (S.mode === 'easy') return openRulesEasy();
    SFX.play('tap');
    const rc = (src, b, s) => el('div', { class: 'rcard' }, img(src), el('b', { text: b }), el('small', { text: s }));
    openOv(
      'rules',
      el(
        'div',
        { class: 'panel rulesp' },
        el('h2', {}, img('/img/fx/bulb.gif'), '두근두근 주식시장 게임 방법'),
        el('div', { class: 'rgrid' }, rc('/img/fx/news.png', '① 아침 뉴스', '회사 소식을 읽고 어느 회사가 오를지 생각해요. 휴대폰으로 퀴즈도 풀어요.'), rc('/img/fx/stocks.png', '② 장 열림', '주식을 사면 그 회사의 주인(주주)! 장 중간에 ⚡ 속보가 나오면 주가가 바로 움직여요.'), rc('/img/fx/bell.gif', '③ 장 마감', '남은 소식과 우리 반의 사고팔기에 따라 마감 가격이 정해져요. TV 발표 뒤에 휴대폰에도 나와요.'), rc('/img/fx/trophy.png', '④ 투자왕', `${S.days}일 뒤 전 재산이 가장 많은 사람이 1등!`)),
        el('p', { class: 'rnote' }, `🎯 투자 성공 기준: 물가를 이겨라! 라면 한 봉지 1,000원이 매일 ${S.cpi?.plan.text ?? '1.3%'}씩 올라요. 예금 이자만으로는 못 따라가요. 게임이 끝났을 때 투자 수익률(퀴즈·미션 보너스 빼고)이 물가 상승률보다 높으면 성공!`),
        el('p', { class: 'rnote' }, '주식이란? 회사를 아주 잘게 나눈 조각이에요. 주식을 가진 사람(주주)은 회사가 잘되면 주가가 올라 이익을 보고, 회사가 어려우면 손해를 봐요.'),
        el('p', { class: 'rnote' }, '🌙 좋은 소식은 장이 열릴 때 이미 가격에 절반 넘게 들어가 있어요. 게다가 열 번 중 서너 번은 예상과 다르게 움직여요. 그래서 한 회사에 몰빵하면 크게 벌 때도, 크게 잃을 때도 있어요. 여러 회사에 나눠 담고 뉴스를 보며 조금씩 조절해 보세요!'),
        el('p', { class: 'rnote' }, `⭐ 오늘의 투자왕: 하루 투자 수익률 1·2·3등이 별 3·2·1개를 받아요. 🔥 역전 찬스: ${S.boostDay}일째부터 순위가 아래쪽 절반이면 퀴즈·미션 보너스가 2배!${S.on?.hint ? ` 🎫 소문 확인권: ${wonKo(S.hintCost)}을 내면 소문이 어디서 나왔는지 알려 줘요.` : ''}`),
        S.on?.div || S.on?.etf || S.on?.fee ? el('p', { class: 'rnote' }, [S.on?.div && `🎁 배당: 라면·은행·자동차·태양광·엔터는 배당일(${S.divDays.map((d) => `${d}일째`).join(', ') || '이번 판은 없어요'}) 장 마감 때 주주에게 배당금을 줘요. 게임·제약·로봇은 배당이 없는 성장 회사라 좋은 소식에 더 크게 뛰어요.${S.mode === 'adv' ? ' 배당을 준 다음 날 아침에는 배당금만큼 내려서 시작해요(배당락).' : ''}`, S.on?.etf && '🧺 묶음 상품(ETF): 8개 회사를 한 번에 나눠 담는 바구니예요.', S.on?.fee && `🧾 수수료: 사고팔 때마다 거래 금액의 ${S.fee}%를 내요.`].filter(Boolean).join(' ')) : null,
        el('p', { class: 'rnote' }, el('b', { style: { color: 'var(--up)' }, text: '▲ 빨강 = 올랐어요' }), '  ', el('b', { style: { color: 'var(--down)' }, text: '▼ 파랑 = 내렸어요' }), `  · 사려는 사람이 많으면 오르고, 팔려는 사람이 많으면 내려요(수요와 공급). 소문은 거짓일 수 있어요! 예금은 매일 ${S.depositRate}% 이자로 안전하게 늘어요. 🏦 금리 뉴스가 나오면 예금 이자와 물가 빠르기도 바뀌어요.${S.mode === 'adv' ? ' (심화 모드: 뉴스에 좋은/나쁜 표시가 없어서 직접 판단해야 해요. 좋은 점과 나쁜 점이 섞인 뉴스도 나와요. 경제 뉴스는 위험도에 따라 회사마다 다르게 영향을 줘요. 우리 반이 한 회사를 계속 사서 너무 오르면 거품이 생겨 갑자기 꺼질 수 있어요!)' : ''}`),
        el('div', { class: 'ovbtns' }, el('button', { type: 'button', class: 'btn', onclick: closeOv }, '알겠어요!'))
      )
    );
  }

  // ── 참가자 ──
  function openPlayers() {
    SFX.play('tap');
    openOv('players', el('div', { class: 'panel plist' }, el('h2', {}, img('/img/fx/stocks.png'), '참가자', el('small', { id: 'pcount', style: { fontSize: '1.3rem', marginLeft: 'auto' } })), el('div', { id: 'ptable', class: 'ptable' }), el('div', { class: 'ovbtns' }, el('button', { type: 'button', class: 'btn', onclick: closeOv }, '닫기'))));
    drawPlayers();
  }
  function drawPlayers() {
    const t = $('#ptable');
    if (!t) return;
    $('#pcount').textContent = `${players.length}명`;
    t.replaceChildren(
      ...(players.length
        ? players.map((p) => el('div', { class: `prow${p.online ? '' : ' off'}` }, el('span', { text: `${p.rank}.` }), avatar(p.animal, 'av'), el('b', { text: p.name }), el('span', { class: dir(p.pct), text: `${wonKo(p.total)} (${pct(p.pct)})` }), el('button', { type: 'button', class: 'kick', onclick: () => confirmBox(`${p.name} 님을 내보낼까요? 다시 들어올 수 없어요.`, () => emit('host:kick', { pid: p.pid })) }, '내보내기')))
        : [el('p', { text: '아직 아무도 없어요.' })])
    );
  }

  // ───────────────────── 시계 ─────────────────────
  setInterval(() => {
    if (!S || S.phase !== 'trade') {
      SFX.setBgm(false);
      return;
    }
    const ms = S.paused ? S.remain : Math.max(0, endLocal - Date.now());
    const sec = Math.ceil(ms / 1000);
    $('#tLeft').textContent = S.paused ? '멈춤' : `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
    const tb = $('#timerBtn');
    tb.classList.toggle('warn', !S.paused && sec <= 10);
    tb.classList.toggle('paused', S.paused);
    SFX.setBgm(!S.paused, sec <= 10 ? 1 : sec <= 30 ? 0.5 : 0);
    if (!S.paused && sec <= 10 && sec > 0 && sec !== lastTick) {
      lastTick = sec;
      SFX.play('tick');
    }
  }, 200);
})();
