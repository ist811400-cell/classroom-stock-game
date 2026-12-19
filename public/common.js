// 학생 화면과 선생님(TV) 화면이 같이 쓰는 도구
window.T = (() => {
  function el(tag, attrs = {}, ...children) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
      else if (k.startsWith('--')) e.style.setProperty(k, v);
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      e.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return e;
  }
  const $ = (s, r = document) => r.querySelector(s);

  // Phosphor 아이콘 (글자색으로 칠해짐). 아이콘은 icons.js 한 파일에 묶여 있어요.
  const icUrl = (name) => `url("${(window.ICON_SVG || {})[name] || `/icons/${name}.svg`}")`;
  function icon(name, cls = '') {
    const i = document.createElement('i');
    i.className = `ic${cls ? ` ${cls}` : ''}`;
    i.style.setProperty('--ic', icUrl(name));
    i.setAttribute('aria-hidden', 'true');
    return i;
  }
  function hydrateIcons(root = document) {
    for (const n of root.querySelectorAll('[data-ic]')) {
      n.classList.add('ic');
      n.style.setProperty('--ic', icUrl(n.dataset.ic));
      n.setAttribute('aria-hidden', 'true');
    }
  }
  const img = (src, cls = '', alt = '') => el('img', { src, class: cls, alt, draggable: 'false' });
  const ANIMAL_NAMES = ['여우', '개구리', '판다', '토끼', '펭귄', '호랑이', '코알라', '부엉이', '유니콘', '햄스터', '너구리', '기린', '닭', '생쥐', '레서판다', '늑대'];
  const avatar = (n, cls = 'av') => img(`/img/av/${n}.png`, cls, ANIMAL_NAMES[n] || '');
  const logo = (co, cls = 'logo') => img(`/img/co/${co}.png`, cls, '');

  let toastTimer = null;
  function toast(msg, bad = false, ms = 2600) {
    const t = document.getElementById('toast');
    if (!t) return;
    t.replaceChildren(icon(bad ? 'warning' : 'sparkle'), el('span', { text: msg }));
    t.classList.toggle('bad', bad);
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), ms);
  }

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch {} },
    del(k) { try { localStorage.removeItem(k); } catch {} },
  };

  // ── 숫자 ──
  const num = (n) => Math.round(n).toLocaleString('ko-KR');
  const won = (n) => `${num(n)}원`;
  const signed = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + num(Math.abs(n));
  const pct = (p, digits = 1) => `${p > 0 ? '+' : p < 0 ? '−' : ''}${Math.abs(p).toFixed(p && Math.abs(p) < 0.1 ? 2 : digits)}%`; // +300원처럼 아주 작은 변화도 0.0%로 보이지 않게
  const dir = (n) => (n > 0 ? 'up' : n < 0 ? 'down' : 'flat');
  // 큰 돈을 읽기 쉽게: 1,234,000 → 123만 4천 원
  function wonKo(n) {
    const neg = n < 0;
    n = Math.round(Math.abs(n));
    const man = Math.floor(n / 10000);
    const rest = n % 10000;
    let s = '';
    if (man) s += `${num(man)}만`;
    if (rest) s += `${s ? ' ' : ''}${num(rest)}`;
    if (!s) s = '0';
    return `${neg ? '−' : ''}${s}원`;
  }
  // +3만 2,000원 / −5,000원 처럼 (투자로 번 돈, 보너스)
  const signedWon = (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${wonKo(Math.abs(Math.round(n)))}`;
  // 흐름 그림: 금리 ↑ → 예금 인기 → …
  const flowSteps = (steps) => el('ol', { class: 'flow' }, steps.map((t, i) => el('li', { class: i === steps.length - 1 ? 'end' : '', text: t })));
  // 심화 모드 경제 시계. clock = { i: 지금 칸, moved: 오늘 움직였나, cells }
  // 한 줄 띠 (전광판·지갑)
  const clockStrip = (clock) => {
    const prev = clock.moved ? clock.log.at(-2)?.i : -1;
    return el('ol', { class: 'cstrip', 'aria-label': `경제 시계: 지금은 ${clock.cells[clock.i].name}` }, clock.cells.map((x, i) => el('li', { class: i === clock.i ? 'on' : i === prev ? 'cprev' : '' }, el('i', { text: x.icon }), el('span', { text: x.short }))));
  };
  // 동그란 시계 (뉴스·개념 카드)
  const clockRing = (clock) => {
    const n = clock.cells.length;
    const at = (k, r) => { const a = (k / n) * 2 * Math.PI - Math.PI / 2; return { left: `${50 + r * Math.cos(a)}%`, top: `${50 + r * Math.sin(a)}%` }; };
    const now = clock.cells[clock.i];
    return el('div', { class: 'cring', role: 'img', 'aria-label': `경제 시계: ${clock.cells.map((x) => x.short).join(' 다음 ')} 순서로 돌아요. 지금은 ${now.name}` },
      clock.cells.map((x, i) => el('div', { class: `cnode${i === clock.i ? ' on' : ''}`, style: at(i, 39) }, el('i', { text: x.icon }), el('span', { text: x.short }))),
      clock.cells.map((x, i) => el('b', { class: 'carrow', style: { ...at(i + 0.5, 39), transform: `translate(-50%, -50%) rotate(${((i + 0.5) / n) * 360}deg)` }, text: '➜' })),
      el('div', { class: 'cmid' }, el('small', { text: '지금은' }), el('b', { text: now.name }))
    );
  };
  // 금리·물가 속도가 바뀐 만큼
  const econSigns = (x, cls) => [
    x.rate ? el('div', { class: cls }, el('small', { text: '🏦 금리 (예금 이자) 하루' }), el('b', {}, `${x.rate.from}% → `, el('em', { class: x.rate.to > x.rate.from ? 'up' : 'down', text: `${x.rate.to}%` }))) : null,
    x.infl ? el('div', { class: cls }, el('small', { text: '🍜 물가 상승 하루' }), el('b', {}, `${x.infl.from}% → `, el('em', { class: x.infl.to > x.infl.from ? 'up' : 'down', text: `${x.infl.to}%` }))) : null,
  ];
  // 공동 등수까지 읽기 쉽게
  const rankText = (rank, tie) => `${tie ? '공동 ' : ''}${rank}등`;
  // 회사 카드에 붙이는 뉴스 표시. 심화 모드에서는 좋은지 나쁜지 알려 주지 않아요.
  const NEWS_MARK = { preview: ['pv', '예고'], reveal: ['rv', '발표'], rumor: ['ru', '소문'], bubble: ['bu', '거품 경고'] };
  function newsMarks(news, co) {
    return (news || [])
      .filter((n) => n.co === co && n.kind !== 'bubble')
      .map((n) => {
        const [cls, text] = NEWS_MARK[n.kind] || (n.tag === 'good' ? ['good', '좋은 소식'] : n.tag === 'bad' ? ['bad', '나쁜 소식'] : ['nw', '뉴스']);
        return el('em', { class: `nmark ${cls}` }, `${n.kind === 'rumor' ? '🗣' : '📰'} ${text}`);
      });
  }
  // 오르면 ▲ 빨강, 내리면 ▼ 파랑 (우리나라 주식 색)
  const arrow = (n) => (n > 0 ? '▲' : n < 0 ? '▼' : '—');

  // 숫자가 촤라락 올라가는 연출
  function countUp(node, from, to, ms = 900, fmt = won) {
    const t0 = performance.now();
    cancelAnimationFrame(node._cu);
    const step = (t) => {
      const k = Math.min(1, (t - t0) / ms);
      const e = 1 - Math.pow(1 - k, 3);
      node.textContent = fmt(from + (to - from) * e);
      if (k < 1) node._cu = requestAnimationFrame(step);
    };
    node._cu = requestAnimationFrame(step);
  }

  // 작은 꺾은선 그래프 (SVG)
  function spark(values, { w = 120, h = 36, stroke, fill = true, dots = false } = {}) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.setAttribute('class', 'spark');
    svg.setAttribute('preserveAspectRatio', 'none');
    if (!values || values.length < 2) values = [values?.[0] || 1, values?.[0] || 1];
    const lo = Math.min(...values);
    const hi = Math.max(...values);
    const pad = 3;
    const x = (i) => pad + (i * (w - pad * 2)) / (values.length - 1);
    const y = (v) => (hi === lo ? h / 2 : h - pad - ((v - lo) * (h - pad * 2)) / (hi - lo));
    const d = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    const up = values.at(-1) >= values[0];
    const color = stroke || (up ? '#e5383b' : '#1c6ed8');
    if (fill) {
      const a = document.createElementNS(ns, 'path');
      a.setAttribute('d', `${d} L${x(values.length - 1)},${h} L${x(0)},${h} Z`);
      a.setAttribute('fill', color);
      a.setAttribute('opacity', '.15');
      svg.append(a);
    }
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    p.setAttribute('fill', 'none');
    p.setAttribute('stroke', color);
    p.setAttribute('stroke-width', '2.5');
    p.setAttribute('stroke-linejoin', 'round');
    p.setAttribute('stroke-linecap', 'round');
    p.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.append(p);
    if (dots) {
      values.forEach((v, i) => {
        const c = document.createElementNS(ns, 'circle');
        c.setAttribute('cx', x(i));
        c.setAttribute('cy', y(v));
        c.setAttribute('r', i === values.length - 1 ? 4 : 2.5);
        c.setAttribute('fill', i === values.length - 1 ? color : '#fff');
        c.setAttribute('stroke', color);
        c.setAttribute('stroke-width', '1.5');
        c.setAttribute('vector-effect', 'non-scaling-stroke');
        svg.append(c);
      });
    }
    return svg;
  }

  // ── 화면 효과 ──
  function fxLayer() {
    let l = document.getElementById('fxl');
    if (!l) {
      l = el('div', { id: 'fxl' });
      document.body.append(l);
    }
    return l;
  }
  // 글자가 둥실 떠올랐다 사라짐
  function floatText(text, x, y, cls = '') {
    const n = el('div', { class: `fl ${cls}`, style: { left: `${x}px`, top: `${y}px` } }, text);
    fxLayer().append(n);
    setTimeout(() => n.remove(), 1900);
  }
  function floatAt(node, text, cls = '') {
    if (!node) return;
    const r = node.getBoundingClientRect();
    floatText(text, r.left + r.width / 2, r.top + r.height / 3, cls);
  }
  // 동전(Icons8 움직이는 아이콘)이 쏟아짐
  function coinRain(n = 14) {
    const l = fxLayer();
    for (let i = 0; i < n; i++) {
      const c = el('i', { class: 'coinfall', text: '₩' });
      c.style.left = `${Math.random() * 100}vw`;
      c.style.animationDelay = `${Math.random() * 0.8}s`;
      c.style.animationDuration = `${1.6 + Math.random() * 1.2}s`;
      c.style.setProperty('--rot', `${(Math.random() - 0.5) * 540}deg`);
      l.append(c);
      setTimeout(() => c.remove(), 3800);
    }
  }
  // 색종이
  function confetti(ms = 2600, power = 1) {
    const cv = el('canvas', { class: 'confetti' });
    fxLayer().append(cv);
    const W = (cv.width = innerWidth);
    const H = (cv.height = innerHeight);
    const g = cv.getContext('2d');
    const colors = ['#ff6a4d', '#ffc233', '#2ec4e6', '#7be0ad', '#ff8fa3', '#a99bff', '#fff'];
    const parts = Array.from({ length: Math.round(160 * power) }, () => ({
      x: W / 2 + (Math.random() - 0.5) * W * 0.3,
      y: H * 0.55,
      vx: (Math.random() - 0.5) * 18,
      vy: -10 - Math.random() * 14,
      s: 6 + Math.random() * 8,
      r: Math.random() * 6,
      vr: (Math.random() - 0.5) * 0.4,
      c: colors[(Math.random() * colors.length) | 0],
    }));
    const t0 = performance.now();
    const frame = (t) => {
      g.clearRect(0, 0, W, H);
      for (const p of parts) {
        p.vy += 0.42;
        p.vx *= 0.99;
        p.x += p.vx;
        p.y += p.vy;
        p.r += p.vr;
        g.save();
        g.translate(p.x, p.y);
        g.rotate(p.r);
        g.fillStyle = p.c;
        g.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2);
        g.restore();
      }
      if (t - t0 < ms) requestAnimationFrame(frame);
      else cv.remove();
    };
    requestAnimationFrame(frame);
  }
  // 화면 번쩍
  function flash(color = '#fff') {
    const f = el('div', { class: 'flash', style: { background: color } });
    fxLayer().append(f);
    setTimeout(() => f.remove(), 700);
  }
  function shake(node) {
    if (!node) return;
    node.classList.remove('shake');
    void node.offsetWidth;
    node.classList.add('shake');
  }
  function bump(node) {
    if (!node) return;
    node.classList.remove('bump');
    void node.offsetWidth;
    node.classList.add('bump');
  }

  // 배지 팝업
  function badgePop(def) {
    if (!def) return;
    const box = el('div', { class: 'badgepop' }, img(`/img/${def.img}`, 'bimg'), el('div', {}, el('small', { text: '새 배지!' }), el('b', { text: def.name }), el('span', { text: def.desc })));
    fxLayer().append(box);
    setTimeout(() => box.remove(), 3400);
  }

  return { el, $, icon, hydrateIcons, img, avatar, logo, ANIMAL_NAMES, toast, store, num, won, wonKo, signed, pct, dir, arrow, rankText, signedWon, flowSteps, clockStrip, clockRing, econSigns, newsMarks, countUp, spark, floatText, floatAt, coinRain, confetti, flash, shake, bump, badgePop };
})();
