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
    if (!Object.keys(INIT).length) for (const c of s.companies) INIT[c.id] = c.history[0];
    endLocal = Date.now() + (s.remain || 0);
    onFeed(prev, s);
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
  $('#nextBtn').onclick = async () => {
    if (!S) return;
    SFX.play('tap');
    if (S.phase === 'news' && ovMode === 'news') return closeOv();
    if (S.phase === 'final') return openFinal();
    await emit('host:next');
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
    revealedDay = 0;
    newsShownDay = 0;
    emit('host:reset');
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && ['rules', 'players', 'summary', 'confirm'].includes(ovMode)) closeOv();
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
      revealedDay = 0;
      newsShownDay = 0;
      for (const c of s.companies) INIT[c.id] = c.history[0];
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

  function banner(src, title, sub) {
    const b = el('div', { class: 'banner' }, el('div', { class: 'bn' }, img(src), el('div', {}, el('b', { text: title }), el('small', { text: sub }))));
    $('#stage').append(b);
    setTimeout(() => b.remove(), 2700);
  }

  // ───────────────────── 그리기 ─────────────────────
  const coOf = (id) => S.companies.find((c) => c.id === id);
  const PHASES = [
    ['news', 'newspaper', '아침 뉴스', '뉴스 읽고 퀴즈'],
    ['trade', 'storefront', '장 열림', '사고팔기'],
    ['result', 'bell', '장 마감', '가격 발표'],
  ];
  function render() {
    if (!S) return;
    // 위 상태줄
    const db = $('#dayBadge');
    db.replaceChildren();
    if (S.phase === 'lobby') db.append('대기실');
    else if (S.phase === 'final') db.append('끝!');
    else db.append(`${S.day}일째`, el('small', { text: ` / ${S.days}` }));
    const order = PHASES.map((p) => p[0]);
    const cur = order.indexOf(S.phase);
    $('#phs').replaceChildren(
      ...PHASES.map(([k, ic, b, sm], i) => el('div', { class: `ph${S.phase === k ? ' on' : cur > i || S.phase === 'final' ? ' done' : ''}` }, el('span', { class: 'pic' }, icon(ic)), el('div', {}, el('b', { text: b }), el('small', { text: sm }))))
    );
    const nb = $('#nextBtn');
    nb.textContent = { lobby: '게임 시작 ▶', news: ovMode === 'news' ? '뉴스 닫기' : '장 열기 🔔', trade: '장 마감 🔔', result: S.day >= S.days ? '최종 결과 🏆' : '다음 날 ▶', final: '시상식 다시 보기' }[S.phase];
    nb.classList.toggle('glow', S.phase === 'lobby' ? S.playerCount > 0 : S.phase !== 'trade');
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
    drawBoard();
  }

  function shopHeight(c) {
    const ratio = c.price / (INIT[c.id] || c.price);
    return Math.max(2.6, Math.min(8, 4.8 * ratio));
  }
  function drawShops(force = false) {
    const box = $('#shops');
    if (box.children.length !== S.companies.length) {
      box.replaceChildren(
        ...S.companies.map((c, i) =>
          el('div', { class: 'shop', 'data-co': c.id, '--c': c.color, style: { left: `${9 + i * 16.4}%` } }, el('div', { class: 'sflag' }), logo(c.id, 'slogo'), el('div', { class: 'sroof' }), el('div', { class: 'sbody' }), el('div', { class: 'slabel', text: c.name }))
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
    const showChg = S.phase !== 'lobby' && c.history.length > 1;
    f.className = `sflag ${showChg ? dir(d) : ''}`;
    f.textContent = showChg ? `${num(price)} ${arrow(d)}` : num(price);
  }

  function drawChips() {
    const lc = $('#leftChip');
    const r = $('#sright');
    r.replaceChildren();
    const chip = (src, b, s) => el('div', { class: 'schip' }, img(src), el('div', {}, el('b', { text: b }), s ? el('small', { text: s }) : null));
    if (S.phase === 'lobby') lc.replaceChildren(img('/img/fx/growth.gif'), el('div', {}, el('b', { text: '두근두근 주식시장에 오신 걸 환영해요!' }), el('small', { text: `휴대폰으로 QR을 찍거나 주소에 들어와 방 코드 ${S.code}을(를) 넣어요.` })));
    else if (S.phase === 'news') lc.replaceChildren(img('/img/fx/news.png'), el('div', {}, el('b', { text: `${S.day}일째 아침 뉴스` }), el('small', { text: '뉴스를 함께 읽고, 휴대폰으로 퀴즈를 풀어요. 준비되면 장을 열어요!' })));
    else if (S.phase === 'trade') lc.replaceChildren(img('/img/fx/cash.gif'), el('div', {}, el('b', { text: '장이 열렸어요!' }), el('small', { text: `오늘 거래 ${S.companies.reduce((s, c) => s + c.buyQty + c.sellQty, 0)}주 · 친구들이 많이 사면 오르고, 많이 팔면 내려요` })));
    else if (S.phase === 'result') lc.replaceChildren(img('/img/fx/chart.gif'), el('div', {}, el('b', { text: `${S.day}일째 장 마감` }), el('small', { text: `오른 회사 ${S.result?.up ?? 0}곳 · 내린 회사 ${S.result?.down ?? 0}곳 · 미션 성공 ${S.result?.missionWins ?? 0}명` })));
    else lc.replaceChildren(img('/img/fx/trophy.gif'), el('div', {}, el('b', { text: '게임 끝! 모두 수고했어요' }), el('small', { text: '시상식을 다시 보려면 오른쪽 위 버튼을 눌러요.' })));
    r.append(chip('/img/fx/stocks.png', `${S.playerCount}명`, '투자자'));
    if (S.quiz && S.phase === 'news') r.append(chip('/img/fx/quiz.png', `${S.quiz.correct}/${S.quiz.answered}`, '퀴즈 정답/푼 사람'));
  }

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
    const wall = el('div', { class: 'panel2', style: { display: 'flex', flexDirection: 'column' } }, el('h3', {}, img('/img/fx/stocks.png'), '도착한 투자자', el('small', { id: 'wallCnt' })), el('div', { id: 'wall', class: 'who-wall', style: { flex: 1 } }));
    const stepper = (label, sub, key, val, fmt, delta) =>
      el('div', { class: 'srow' }, el('div', {}, label, el('small', { text: sub })), el('span', { class: 'stp' }, el('button', { type: 'button', class: 'sbtn', onclick: () => setSetting(key, delta(-1)) }, '−'), el('b', { id: `set-${key}`, text: fmt(val) }), el('button', { type: 'button', class: 'sbtn', onclick: () => setSetting(key, delta(1)) }, '+')));
    const CASH = [500000, 1000000, 3000000, 10000000];
    const sets = el(
      'div',
      { class: 'panel2 setp' },
      el('h3', {}, icon('gear'), '게임 설정'),
      stepper('게임 기간', '하루 = 뉴스 → 거래 → 마감', 'days', S.days, (v) => `${v}일`, (d) => S.days + d),
      stepper('거래 시간', '하루에 사고파는 시간', 'tradeSec', S.tradeSec, (v) => `${Math.floor(v / 60)}분 ${v % 60 ? `${v % 60}초` : ''}`.trim(), (d) => S.tradeSec + d * 30),
      stepper('처음 받는 돈', '모두 같은 돈으로 시작', 'startCash', S.startCash, (v) => wonKo(v), (d) => CASH[Math.max(0, Math.min(CASH.length - 1, CASH.indexOf(S.startCash) + d))]),
      el('p', { class: 'rnote', style: { fontSize: '1.15rem' } }, '하루 진행: ', el('b', { text: '아침 뉴스' }), '(뉴스 읽기·퀴즈) → ', el('b', { text: '장 열림' }), '(사고팔기) → ', el('b', { text: '장 마감' }), '(가격 발표). 오른쪽 위 큰 버튼 하나로 진행해요.'),
      el('button', { type: 'button', class: 'btn sec', style: { width: '100%' }, onclick: openRules }, icon('lightbulb'), '게임 방법 화면 보기')
    );
    return [join, wall, sets];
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
        wall.classList.toggle('many', S.players.length > 20);
        wall.replaceChildren(...S.players.map((p) => el('div', { class: `wplayer${p.online ? '' : ' off'}` }, avatar(p.animal, ''), el('span', { text: p.name }))));
      }
    }
    $('#set-days').textContent = `${S.days}일`;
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
      const k = `${c.price}|${c.holders}|${c.buyQty}|${c.sellQty}|${c.pressure.toFixed(2)}|${S.phase}`;
      if (card.dataset.k === k) continue;
      const oldPrice = Number(card.dataset.price || c.price);
      card.dataset.k = k;
      card.dataset.price = c.price;
      const w = Math.min(50, Math.abs(c.pressure) * 12.5);
      card.replaceChildren(
        el('div', { class: 'ch' }, logo(c.id, ''), c.name, el('small', { text: `${c.sector} · 위험 ${c.riskLabel}` })),
        el('div', { class: 'cp' }, el('b', { text: num(c.price) }), el('span', { class: `chg ${first ? 'flat' : dir(d)}`, text: first ? '첫날 가격' : `${arrow(d)} ${num(Math.abs(d))} (${pct((d / c.prev) * 100)})` })),
        el('div', { class: 'cs' }, spark(c.history, { w: 200, h: 80, dots: true })),
        el(
          'div',
          { class: 'cf' },
          icon('users-three'),
          `주주 ${c.holders}명`,
          S.phase === 'trade' ? el('span', { class: 'press2', title: '사자(빨강)·팔자(파랑)' }, el('i', { class: c.pressure >= 0 ? 'pu' : 'pd', style: { width: `${w}%` } })) : el('span', { style: { flex: 1 } }),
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
            .map((f) => (f.sys ? el('div', { class: 'tf sys' }, icon('megaphone'), f.sys) : el('div', { class: 'tf' }, avatar(f.animal, 'av'), el('span', { text: f.name }), el('span', { class: `q ${f.side}`, text: `${coOf(f.co).name} ${f.qty}주 ${f.side === 'buy' ? '샀어요' : '팔았어요'}` }))))
        );
      }
      $('#tradeCnt').textContent = `${S.companies.reduce((s, c) => s + c.buyQty + c.sellQty, 0)}주`;
    }
    const mt = $('#miniTop');
    if (mt) {
      const top3 = S.top.slice(0, 3);
      const k = top3.map((t) => `${t.name}${Math.round(t.total)}`).join();
      if (mt.dataset.k !== k) {
        mt.dataset.k = k;
        mt.replaceChildren(...top3.map((t, i) => el('li', {}, el('i', { class: 'medal', text: i + 1 }), avatar(t.animal, 'av'), el('b', { text: t.name }), el('span', { class: dir(t.pct), text: pct(t.pct) }))));
      }
    }
    const tb = $('#todayBox');
    if (tb) {
      const k = `${S.phase}|${S.quiz?.answered}|${S.quiz?.correct}|${S.mission?.id}`;
      if (tb.dataset.k !== k) {
        tb.dataset.k = k;
        tb.replaceChildren();
        if (S.mission) tb.append(el('h3', {}, img('/img/fx/target.png'), `미션: ${S.mission.title}`, el('small', { text: `+${wonKo(S.mission.reward)}` })), el('p', { class: 'mrow', style: { margin: 0 } }, S.mission.desc));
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
    if (e.target.id === 'ov' && ['rules', 'players', 'summary'].includes(ovMode)) closeOv();
  });
  function confirmBox(msg, yes) {
    openOv(
      'confirm',
      el('div', { class: 'panel', style: { width: '56rem' } }, el('h2', {}, icon('question'), '확인'), el('p', { style: { fontSize: '1.8rem', lineHeight: 1.5 }, text: msg }), el('div', { class: 'ovbtns' }, el('button', { type: 'button', class: 'btn sec', onclick: closeOv }, '아니요'), el('button', { type: 'button', class: 'btn', onclick: () => { closeOv(); yes(); } }, '네')))
    );
  }

  // ── 뉴스 카드 ──
  const TONE = { good: ['#e5383b', '좋은 소식'], bad: ['#1c6ed8', '나쁜 소식'], rumor: ['#8a5cf0', '소문 (사실인지 몰라요)'], macro: ['#c98a00', '경제 뉴스 · 모든 회사'] };
  function openNews(i) {
    newsIdx = i;
    const n = S.news[i];
    if (!n) return closeOv();
    const [tone, ribbon] = n.kind === 'macro' ? TONE.macro : TONE[n.tag];
    const co = n.co ? coOf(n.co) : null;
    const total = S.news.length;
    const last = i === total - 1;
    const card = el(
      'div',
      { class: 'evcard' },
      el('div', { class: 'face back' }, el('div', {}, img('/img/fx/news.png'), el('b', { text: `${S.day}일째 아침 뉴스` }), el('span', { text: `${i + 1} / ${total}` }))),
      el(
        'div',
        { class: 'face front', '--tone': tone, '--art': co ? co.color : '#ffe08a' },
        el('div', { class: 'art' }, img(co ? `/img/co/${co.id}.png` : n.kind === 'rumor' ? '/img/fx/megaphone.png' : '/img/fx/growth.gif', 'big'), el('div', { class: 'artname', text: co ? co.name : '모든 회사' })),
        el(
          'div',
          { class: 'evc' },
          el('span', { class: 'rib', text: ribbon }),
          el('h3', { class: 'evt', text: n.title }),
          el('p', { class: 'evx', text: n.body }),
          n.dividend ? el('p', { class: 'evd' }, icon('gift'), `장이 끝날 때 이 주식을 가진 사람은 1주당 ${won(n.dividend)}을 받아요!`) : null,
          el('div', { class: 'eve' }, img('/img/fx/bulb.gif'), n.think),
          el(
            'div',
            { class: 'evb' },
            el('small', { text: `뉴스 ${i + 1} / ${total}` }),
            el('span', {}, i > 0 ? el('button', { type: 'button', class: 'btn sec', onclick: () => { SFX.play('tap'); openNews(i - 1); } }, '◀ 이전') : null, ' ', el('button', { type: 'button', class: 'btn', onclick: () => { SFX.play('tap'); if (last) closeOv(); else openNews(i + 1); } }, last ? '뉴스 다 봤어요 ✓' : '다음 뉴스 ▶'))
          )
        )
      )
    );
    openOv('news', el('div', { class: 'evwrap' }, card));
    setTimeout(() => {
      card.classList.add('flip');
      SFX.play('whoosh');
      setTimeout(() => SFX.play(n.kind === 'rumor' ? 'tick' : n.tag === 'bad' ? 'down' : 'up', 0.7), 500);
    }, i === 0 ? 900 : 350);
  }

  // ── 가격 발표 ──
  function openReveal() {
    const res = S.result;
    if (!res) return;
    const grid = el('div', { class: 'rv-grid' });
    const cells = res.changes.map((c) => {
      const co = coOf(c.co);
      const numEl = el('span', { class: 'num rolling', text: num(c.from) });
      const cell = el('div', { class: 'rvc' }, logo(c.co, ''), el('b', { class: 'n', text: co.name }), el('div', { class: 'pz' }, numEl, el('small', { text: '원' })), el('div', { class: 'bigchg', text: '두구두구…' }));
      grid.append(cell);
      return { c, cell, numEl };
    });
    const btn = el('button', { type: 'button', class: 'btn', disabled: true, onclick: openSummary }, '결과 자세히 보기 ▶');
    openOv('reveal', el('div', { class: 'panel reveal' }, el('h2', {}, img('/img/fx/chart.gif'), `${res.day}일째 주가 발표`), grid, el('div', { class: 'ovbtns' }, btn)));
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
        setShop(c.co, c.to, c.from);
        const shop = document.querySelector(`.shop[data-co="${c.co}"]`);
        shop?.classList.remove('boom', 'rocket');
        void shop?.offsetWidth;
        shop?.classList.add('boom');
        if (c.limit) {
          cell.append(el('span', { class: `stamp ${c.limit}`, text: c.limit === 'up' ? '상한가!' : '하한가' }));
          if (c.limit === 'up') {
            SFX.play('limitup');
            shop?.classList.add('rocket');
            T.confetti(1800, 0.6);
          } else SFX.play('crash');
        } else if (c.pct >= 15) {
          SFX.play('limitup');
          shop?.classList.add('rocket');
        } else if (c.pct <= -12) {
          SFX.play('crash');
          T.shake(cell);
        } else SFX.play(c.pct > 0 ? 'up' : c.pct < 0 ? 'down' : 'tick');
        if (k === orderIdx.length - 1) {
          btn.disabled = false;
          setTimeout(() => SFX.play('dayend'), 600);
        }
      }, 1300 + k * 1100);
    });
  }

  function openSummary() {
    SFX.play('tap');
    const res = S.result;
    const why = el(
      'div',
      { class: 'why' },
      res.changes.map((c) => el('div', { class: `wy ${dir(c.pct)}` }, logo(c.co, ''), el('b', { text: `${coOf(c.co).name}  ${num(c.from)} → ${num(c.to)}` }), el('span', { class: `chg ${dir(c.pct)}`, text: `${arrow(c.pct)} ${pct(c.pct)}` }), el('p', { text: c.reasons.join(' ') }))),
      res.rumors.map((r) => el('div', { class: 'rumorline' }, img('/img/fx/megaphone.png'), el('span', {}, `소문 ${r.title} → `, el('b', { text: r.isTrue ? '사실이었어요!' : '거짓이었어요! 소문만 믿으면 위험해요.' })))),
      res.dividends.map((d) => el('div', { class: 'rumorline', style: { background: '#e6f8ec' } }, img('/img/fx/gift.png'), `${coOf(d.co).name} 주주들은 1주당 ${won(d.per)}의 배당금을 받았어요!`))
    );
    const side = el(
      'div',
      { class: 'sumside' },
      res.mvp ? el('div', { class: 'mvpbox' }, el('small', { text: '오늘의 MVP' }), el('div', {}, avatar(res.mvp.animal, 'av')), el('b', { text: res.mvp.name }), el('small', { text: `하루 만에 ${pct(res.mvp.pct)}` })) : null,
      el('div', { class: 'panel2' }, el('h3', {}, img('/img/fx/trophy.png'), '우리 반 TOP 5'), el('ol', { class: 'big-top' }, res.top.map((t, i) => el('li', { style: { animationDelay: `${i * 0.12}s` } }, el('i', { class: 'medal', text: i + 1 }), avatar(t.animal, 'av'), el('b', { text: t.name }), el('span', { class: dir(t.pct), text: pct(t.pct) })))))
    );
    openOv(
      'summary',
      el(
        'div',
        { class: 'panel summary' },
        el('h2', {}, img('/img/fx/bulb.gif'), '주가는 왜 움직였을까?'),
        why,
        side,
        el('div', { class: 'sumfoot' }, el('span', { text: `미션 "${S.mission.title}" 성공 ${res.missionWins}명` }), el('span', {}, el('button', { type: 'button', class: 'btn sec', onclick: closeOv }, '닫기'), ' ', el('button', { type: 'button', class: 'btn', onclick: () => { closeOv(); emit('host:next'); } }, S.day >= S.days ? '최종 결과 🏆' : '다음 날 ▶')))
      )
    );
    if (res.mvp) setTimeout(() => SFX.play('bonus'), 300);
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
        return el('div', { class: `fp p${i + 1}` }, i === 0 ? img('/img/fx/crown.png', 'crown') : null, avatar(p.animal, 'av'), el('b', { text: p.name }), el('span', { class: dir(p.pct), text: pct(p.pct) }), el('span', { class: 'tot', text: wonKo(p.total) }), el('i', { text: i + 1 }));
      })
    );
    const awards = el('div', { class: 'fawards' }, el('h3', { style: { margin: 0, fontSize: '1.8rem', fontWeight: 400 } }, '특별상'), f.awards.map((a, i) => el('div', { class: 'fa', style: { animationDelay: `${2 + i * 0.25}s` } }, avatar(a.animal, 'av'), el('div', {}, el('b', { text: a.title }), el('span', { text: `${a.name} · ${a.value}` })))));
    const cos = el('div', { class: 'fcos' }, f.companies.map((c) => el('div', { class: 'fco' }, logo(c.co, ''), el('div', {}, el('div', { text: coOf(c.co).name }), el('b', { class: dir(c.pct), style: { fontWeight: 400 }, text: `${arrow(c.pct)} ${pct(c.pct)}` })))));
    openOv('final', el('div', { class: 'panel finalp' }, el('h2', {}, img('/img/fx/trophy.gif'), '우리 반 투자왕 시상식', img('/img/fx/trophy.gif')), pod, awards, el('div', { style: { gridColumn: '1 / -1' } }, el('p', { style: { margin: '0 0 .4rem', fontSize: '1.3rem' }, text: `우리 반 평균 수익률 ${pct(f.avgPct)} · ${Math.max(1, S.companies[0].history.length - 1)}일 동안 회사들의 성적표` }), cos), el('div', { class: 'ovbtns', style: { gridColumn: '1 / -1', marginTop: 0 } }, el('button', { type: 'button', class: 'btn sec', onclick: openRules }, '돌아보기 질문'), el('button', { type: 'button', class: 'btn', onclick: closeOv }, '닫기'))));
    setTimeout(() => {
      SFX.play('win');
      T.confetti(4200, 1.6);
      T.coinRain(24, '/img/fx/moneybag.gif');
    }, 1900);
  }

  // ── 게임 방법 ──
  function openRules() {
    SFX.play('tap');
    const rc = (src, b, s) => el('div', { class: 'rcard' }, img(src), el('b', { text: b }), el('small', { text: s }));
    openOv(
      'rules',
      el(
        'div',
        { class: 'panel rulesp' },
        el('h2', {}, img('/img/fx/bulb.gif'), '두근두근 주식시장 게임 방법'),
        el('div', { class: 'rgrid' }, rc('/img/fx/news.png', '① 아침 뉴스', '회사 소식을 읽고 어느 회사가 오를지 생각해요. 휴대폰으로 퀴즈도 풀어요.'), rc('/img/fx/stocks.png', '② 장 열림', '주식을 사면 그 회사의 주인(주주)! 시간 안에 사고팔아요.'), rc('/img/fx/bell.gif', '③ 장 마감', '뉴스와 우리 반의 사고팔기에 따라 주가가 바뀌어요.'), rc('/img/fx/trophy.png', '④ 투자왕', `${S.days}일 뒤 전 재산이 가장 많은 사람이 1등!`)),
        el('p', { class: 'rnote' }, '주식이란? 회사를 아주 잘게 나눈 조각이에요. 주식을 가진 사람(주주)은 회사가 잘되면 주가가 올라 이익을 보고, 회사가 어려우면 손해를 봐요.'),
        el('p', { class: 'rnote' }, el('b', { style: { color: 'var(--up)' }, text: '▲ 빨강 = 올랐어요' }), '  ', el('b', { style: { color: 'var(--down)' }, text: '▼ 파랑 = 내렸어요' }), '  · 사려는 사람이 많으면 오르고, 팔려는 사람이 많으면 내려요(수요와 공급). 소문은 거짓일 수 있어요! 예금은 매일 1% 이자로 안전하게 늘어요.'),
        S.phase === 'final' ? el('p', { class: 'rnote' }, '돌아보기: ① 어떤 뉴스가 주가를 가장 크게 움직였나요? ② 한 회사에만 투자했다면? ③ 소문을 믿었을 때는? ④ 진짜 투자에서 조심할 점은?') : null,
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
