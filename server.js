'use strict';
/*
 * 두근두근 주식시장 서버
 * - 선생님(TV) 화면이 방을 만들고, 학생들은 휴대폰·크롬북으로 방 코드를 넣어 들어와요.
 * - 하루 = 아침 뉴스(뉴스 읽기·퀴즈) → 장 열림(사고팔기) → 장 마감(가격 발표·결과)
 * - 학생이 사고판 기록은 실시간으로 모두에게 보이고(거래 소식, 주주 수, 사자·팔자 게이지),
 *   반 전체가 많이 산 주식은 마감 때 조금 더 오르고, 많이 판 주식은 조금 더 내려요(수요와 공급).
 * - 모든 기록은 서버 메모리에만 있고, 서버를 끄면 사라져요. 실명·기기 정보는 저장하지 않아요.
 */
const express = require('express');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const { spawn, exec } = require('child_process');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const mod = require('./moderation');
const D = require('./data');

const PORT = Number(process.env.PORT) || 3002;
const ON_CLOUD = !!process.env.RENDER || !!process.env.PUBLIC_URL;
const PUBLIC_URL = String(process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
const PUBLIC_MODE = /^(1|true|yes|on)$/i.test(process.env.PUBLIC_MODE || '');
const CODE_LEN = PUBLIC_MODE ? 6 : 4;
const MAX_ROOMS = Number(process.env.MAX_ROOMS) || 300;
const ROOM_IDLE_MS = (PUBLIC_MODE ? 30 : 180) * 60 * 1000;
const ROOM_MAX_AGE_MS = 8 * 60 * 60 * 1000;
const PIN_FROM_ENV = /^\d{4,12}$/.test(process.env.TEACHER_PIN || '');
const TEACHER_PIN = PIN_FROM_ENV ? process.env.TEACHER_PIN : String(crypto.randomInt(0, 1000000)).padStart(6, '0');
const USE_TUNNEL = !PUBLIC_URL && !ON_CLOUD && process.env.TUNNEL !== '0';
const OPEN_BROWSER = !ON_CLOUD && process.env.OPEN_BROWSER !== '0';

const MAX_PLAYERS = 40;
const NAME_MAX = 8;
const ANIMALS = 16; // public/img/av/0~15.png
const QUIZ_BONUS = 20000;
const LIMIT = 30; // 상한가·하한가 (%)
// 우리 반 사고팔기 효과: 반 전체 돈의 10%만큼 한 회사를 더 사면 약 +2.5%, 최대 ±4%
const CROWD_K = 25;
const CROWD_MAX = 4;
const FEED_KEEP = 14;
const COS = D.COMPANIES.map((c) => c.id);
const CO = Object.fromEntries(D.COMPANIES.map((c) => [c.id, c]));

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.get('/teacher', (_req, res) => res.sendFile(path.join(__dirname, 'views', 'teacher.html')));
app.get('/healthz', (_req, res) => res.type('text').send('ok'));
app.get('/sfx/list.json', (_req, res) => {
  fs.readdir(path.join(__dirname, 'public', 'sfx'), (err, files) => {
    res.json(err ? [] : files.filter((f) => /\.(ogg|mp3|wav)$/i.test(f)));
  });
});
app.use(express.static(path.join(__dirname, 'public')));

// ───────────────────────── 선생님 비밀번호 ─────────────────────────
const pinFails = new Map();
function clientIp(socket) {
  const h = socket.handshake.headers;
  return h['cf-connecting-ip'] || String(h['x-forwarded-for'] || '').split(',')[0].trim() || socket.handshake.address;
}
function checkPin(socket, pin) {
  if (PUBLIC_MODE) return null;
  if (!pin) return '선생님 비밀번호를 입력하세요.';
  const ip = clientIp(socket);
  const f = pinFails.get(ip) || { count: 0, until: 0 };
  if (Date.now() < f.until) return '비밀번호를 여러 번 틀려서 5분 동안 잠겼어요.';
  const a = Buffer.from(String(pin));
  const b = Buffer.from(TEACHER_PIN);
  if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
    pinFails.delete(ip);
    return null;
  }
  f.count++;
  if (f.count >= 5) {
    f.until = Date.now() + 5 * 60 * 1000;
    f.count = 0;
  }
  pinFails.set(ip, f);
  return '선생님 비밀번호가 맞지 않아요.';
}

// ───────────────────────── 인터넷 주소 (Cloudflare 터널) ─────────────────────────
let tunnel = PUBLIC_URL ? { status: 'on', url: PUBLIC_URL, error: null, fixed: true } : { status: USE_TUNNEL ? 'starting' : 'off', url: null, error: null };
function findCloudflared() {
  const candidates = [
    process.env.CLOUDFLARED,
    path.join(__dirname, 'cloudflared.exe'),
    path.join(__dirname, '..', 'mafia-game', 'cloudflared.exe'),
    path.join(__dirname, '..', 'truth-game', 'cloudflared.exe'),
    'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
    'C:\\Program Files\\cloudflared\\cloudflared.exe',
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || 'cloudflared';
}
function setTunnel(next) {
  tunnel = { ...tunnel, ...next };
  for (const room of rooms.values()) sendHostInfo(room);
}
function startTunnel() {
  let child;
  try {
    child = spawn(findCloudflared(), ['tunnel', '--no-autoupdate', '--url', `http://localhost:${PORT}`], { windowsHide: true });
  } catch (e) {
    return setTunnel({ status: 'error', error: e.message });
  }
  const onData = (buf) => {
    const text = String(buf);
    const m = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (m && tunnel.url !== m[0]) setTunnel({ status: 'connecting', url: m[0], error: null });
    if (/Registered tunnel connection/i.test(text) && tunnel.url && tunnel.status !== 'on') {
      setTunnel({ status: 'on' });
      console.log(`\n  ✅ 인터넷 주소가 준비되었어요 (학생은 이 주소로 접속):\n     ${tunnel.url}\n`);
    }
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.on('error', (e) => {
    setTunnel({
      status: 'error',
      url: null,
      error: e.code === 'ENOENT' ? 'cloudflared 프로그램이 없어요. 같은 와이파이 주소를 쓰거나 README의 설치 방법을 확인하세요.' : `터널 오류: ${e.message}`,
    });
  });
  child.on('exit', (code) => {
    if (tunnel.status === 'error') return;
    setTunnel({
      status: 'error',
      url: null,
      error: tunnel.url ? `인터넷 연결(터널)이 끊겼어요 (코드 ${code}). 서버를 껐다가 다시 켜 주세요.` : '이 네트워크에서는 인터넷 주소를 만들 수 없어요. 같은 와이파이 주소를 쓰세요.',
    });
  });
  const stop = () => {
    try { child.kill(); } catch {}
  };
  process.on('exit', stop);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { stop(); process.exit(0); });
}

// ───────────────────────── 유틸 ─────────────────────────
const rooms = new Map();
const randId = (bytes = 8) => crypto.randomBytes(bytes).toString('hex');
const rnd = () => crypto.randomInt(0, 1e9) / 1e9;
const between = ([a, b]) => a + (b - a) * rnd();
const pick = (arr) => arr[crypto.randomInt(0, arr.length)];
function shuffled(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function gauss() {
  let u = 0;
  while (u === 0) u = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd());
}
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const intIn = (v, min, max) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? clamp(n, min, max) : null;
};
const safeAck = (ack) => (typeof ack === 'function' ? ack : () => {});
const won = (n) => `${Math.round(n).toLocaleString('ko-KR')}원`;
function newCode() {
  let code;
  do code = String(crypto.randomInt(0, 10 ** CODE_LEN)).padStart(CODE_LEN, '0');
  while (rooms.has(code));
  return code;
}
function lanAddresses() {
  const list = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) if (a.family === 'IPv4' && !a.internal) list.push({ name, address: a.address });
  }
  const score = (n) => (/wi-?fi|wlan|무선|wireless/i.test(n) ? 0 : /ethernet|이더넷/i.test(n) ? 1 : /vethernet|virtual|vmware|vbox|hyper-v|wsl|docker/i.test(n) ? 3 : 2);
  list.sort((a, b) => score(a.name) - score(b.name));
  return list;
}
function makeLimiter(max, windowMs, lockMs) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, h] of hits) if (now - h.start > windowMs && now > h.until) hits.delete(k);
  }, 60 * 1000).unref();
  return {
    blocked: (key) => {
      const h = hits.get(key);
      return !!h && Date.now() < h.until;
    },
    hit: (key) => {
      const now = Date.now();
      let h = hits.get(key);
      if (!h || now - h.start > windowMs) h = { count: 0, start: now, until: 0 };
      h.count++;
      if (h.count >= max) h.until = now + lockMs;
      hits.set(key, h);
    },
  };
}
const createLimit = makeLimiter(30, 10 * 60 * 1000, 10 * 60 * 1000);
const wrongCode = makeLimiter(10, 60 * 1000, 2 * 60 * 1000);

// ───────────────────────── 방과 참가자 ─────────────────────────
function defaultSettings() {
  return { days: 7, tradeSec: 120, startCash: 1000000 };
}
function newRoom() {
  const room = {
    code: newCode(),
    hostToken: randId(16),
    createdAt: Date.now(),
    lastActive: Date.now(),
    hostSockets: new Set(),
    settings: defaultSettings(),
    players: new Map(), // pid -> player
    banned: new Set(), // 쫓겨난 토큰
    timer: null,
    bcast: null,
  };
  resetGame(room);
  rooms.set(room.code, room);
  return room;
}
function resetGame(room) {
  clearTimeout(room.timer);
  room.phase = 'lobby';
  room.day = 0;
  room.endsAt = 0;
  room.paused = false;
  room.pausedRemain = 0;
  room.market = {};
  for (const c of D.COMPANIES) room.market[c.id] = { price: c.price, prev: c.price, history: [c.price], netWon: 0, buyQty: 0, sellQty: 0 };
  room.today = null;
  room.used = { news: new Set(), rumors: new Set(), macro: new Set(), quiz: new Set(), mission: [] };
  room.feed = [];
  room.result = null;
  room.final = null;
  for (const p of room.players.values()) resetPlayer(room, p);
}
function resetPlayer(room, p) {
  p.cash = room.settings.startCash;
  p.deposit = 0;
  p.hold = {};
  p.cost = {}; // 산 값 합계 (평균 단가 계산용)
  p.ever = new Set(); // 한 번이라도 산 회사
  p.boughtNewToday = false;
  p.soldToday = new Set();
  p.dayStartHold = {};
  p.streak = {};
  p.quizCorrect = 0;
  p.quizToday = null; // { choice, correct }
  p.missionWins = 0;
  p.badges = [];
  p.newBadges = [];
  p.history = [room.settings.startCash];
  p.dayResult = null;
  p.lastPct = 0;
  p.bestDay = null; // { day, pct }
  p.maxSpread = 0;
  p.trades = 0;
}
const holdValue = (room, p) => COS.reduce((s, id) => s + (p.hold[id] || 0) * room.market[id].price, 0);
const totalOf = (room, p) => p.cash + p.deposit + holdValue(room, p);
const heldCount = (p) => COS.filter((id) => (p.hold[id] || 0) > 0).length;
const activePlayers = (room) => [...room.players.values()];

function ranking(room) {
  const start = room.settings.startCash;
  return activePlayers(room)
    .map((p) => ({ p, total: totalOf(room, p) }))
    .sort((a, b) => b.total - a.total)
    .map((r, i) => ({ ...r, rank: i + 1, pct: ((r.total - start) / start) * 100 }));
}

// ───────────────────────── 하루 진행 ─────────────────────────
function remainMs(room) {
  if (room.phase !== 'trade') return 0;
  if (room.paused) return room.pausedRemain;
  return Math.max(0, room.endsAt - Date.now());
}

function pickNews(room) {
  const used = room.used;
  const news = [];
  // 회사 뉴스 2개 (서로 다른 회사, 되도록 좋은 소식 하나·나쁜 소식 하나)
  let pool = D.NEWS.map((n, i) => ({ ...n, i })).filter((n) => !used.news.has(n.i));
  if (pool.length < 4) {
    used.news.clear();
    pool = D.NEWS.map((n, i) => ({ ...n, i }));
  }
  const first = pick(pool);
  const wantTag = first.tag === 'good' ? 'bad' : 'good';
  let rest = pool.filter((n) => n.co !== first.co);
  const second = pick(rest.filter((n) => n.tag === wantTag).length ? rest.filter((n) => n.tag === wantTag) : rest);
  for (const n of [first, second]) {
    used.news.add(n.i);
    news.push({ id: `n${n.i}`, kind: 'company', co: n.co, tag: n.tag, title: n.title, body: n.body, think: n.think, eff: n.eff, why: n.why, dividend: n.dividend || 0 });
  }
  // 하루건너 소문, 그 사이에는 가끔 경제 뉴스
  const taken = new Set(news.map((n) => n.co));
  if (room.day % 2 === 0) {
    const rp = D.RUMORS.map((r, i) => ({ ...r, i })).filter((r) => !used.rumors.has(r.i) && !taken.has(r.co));
    if (rp.length) {
      const r = pick(rp);
      used.rumors.add(r.i);
      const isTrue = rnd() < 0.5;
      news.push({ id: `r${r.i}`, kind: 'rumor', co: r.co, tag: 'rumor', title: r.title, body: r.body, think: '이 소문은 믿을 만할까? 출처가 어디일까?', eff: isTrue ? r.effTrue : r.effFalse, why: isTrue ? r.whyTrue : r.whyFalse, isTrue });
    }
  } else if (room.day > 1 && rnd() < 0.7) {
    const mp = D.MACRO.map((m, i) => ({ ...m, i })).filter((m) => !used.macro.has(m.i));
    if (mp.length) {
      const m = pick(mp);
      used.macro.add(m.i);
      news.push({ id: `m${m.i}`, kind: 'macro', co: null, tag: m.tag, title: m.title, body: m.body, think: m.think, eff: m.eff, why: m.why });
    }
  }
  return news;
}
function pickQuiz(room) {
  let pool = D.QUIZZES.map((q, i) => ({ ...q, i })).filter((q) => !room.used.quiz.has(q.i));
  if (!pool.length) {
    room.used.quiz.clear();
    pool = D.QUIZZES.map((q, i) => ({ ...q, i }));
  }
  const q = pick(pool);
  room.used.quiz.add(q.i);
  const order = shuffled(q.choices.map((c, i) => i));
  return { q: q.q, choices: order.map((i) => q.choices[i]), answer: order.indexOf(q.answer), tip: q.tip };
}
function pickMission(room) {
  const pool = D.MISSIONS.filter((m) => (m.minDay || 1) <= room.day && room.used.mission.at(-1) !== m.id);
  const m = room.day === 1 ? D.MISSIONS.find((x) => x.id === 'diversify') : pick(pool);
  room.used.mission.push(m.id);
  return m;
}

function startDay(room) {
  room.day++;
  room.phase = 'news';
  room.result = null;
  for (const id of COS) Object.assign(room.market[id], { netWon: 0, buyQty: 0, sellQty: 0 });
  room.today = { news: pickNews(room), quiz: pickQuiz(room), mission: pickMission(room), answered: 0, correct: 0 };
  room.feed = [];
  for (const p of room.players.values()) {
    p.quizToday = null;
    p.boughtNewToday = false;
    p.soldToday = new Set();
    p.dayStartHold = { ...p.hold };
    p.dayResult = null;
    p.newBadges = [];
  }
  pushFeed(room, { sys: `${room.day}일째 아침이 밝았어요! 뉴스를 확인하세요.` });
  broadcastAll(room);
}
function openMarket(room) {
  room.phase = 'trade';
  room.paused = false;
  room.endsAt = Date.now() + room.settings.tradeSec * 1000;
  armTimer(room);
  pushFeed(room, { sys: '딩동! 장이 열렸어요. 사고팔 수 있어요.' });
  broadcastAll(room);
}
function armTimer(room) {
  clearTimeout(room.timer);
  if (room.phase !== 'trade' || room.paused) return;
  room.timer = setTimeout(() => closeMarket(room), Math.max(0, room.endsAt - Date.now()) + 300);
}

function closeMarket(room) {
  if (room.phase !== 'trade') return;
  clearTimeout(room.timer);
  const players = activePlayers(room);
  const before = new Map(players.map((p) => [p.pid, totalOf(room, p)]));
  const classMoney = Math.max(1, players.length) * room.settings.startCash;
  const news = room.today.news;
  const macro = news.find((n) => n.kind === 'macro');
  const macroEff = macro ? between(macro.eff) : 0;
  const mission = room.today.mission;
  // 미션은 장이 닫히는 순간(가격이 바뀌기 전) 기준으로 확인
  const passed = new Map(players.map((p) => [p.pid, missionOk(room, p, mission)]));

  // 1) 회사별 가격 변화
  const changes = [];
  for (const c of D.COMPANIES) {
    const m = room.market[c.id];
    const mine = news.filter((n) => n.co === c.id);
    let eff = mine.reduce((s, n) => s + between(n.eff), 0) + macroEff;
    const noise = gauss() * c.vol * (mine.length ? 0.45 : 0.7);
    const crowd = clamp((m.netWon / classMoney) * CROWD_K, -CROWD_MAX, CROWD_MAX);
    let pct = clamp(eff + noise + crowd, -LIMIT, LIMIT);
    const from = m.price;
    let to = Math.max(1000, Math.round((from * (1 + pct / 100)) / 10) * 10);
    const realPct = ((to - from) / from) * 100;
    const reasons = mine.map((n) => (n.kind === 'rumor' ? `${n.isTrue ? '소문이 사실이었어요!' : '소문은 거짓이었어요.'} ${n.why}` : n.why));
    if (macro) reasons.push(`(경제 뉴스) ${macro.why}`);
    if (!mine.length && !macro) reasons.push(Math.abs(realPct) < 3 ? '특별한 뉴스가 없어서 조금만 움직였어요.' : '특별한 뉴스는 없었지만 시장 분위기에 따라 움직였어요. 주가는 예측하기 어려워요!');
    if (crowd >= 1.5) reasons.push('우리 반 친구들이 많이 사서 가격이 더 올랐어요. (사려는 사람↑ → 가격↑)');
    if (crowd <= -1.5) reasons.push('우리 반 친구들이 많이 팔아서 가격이 더 내렸어요. (팔려는 사람↑ → 가격↓)');
    m.prev = from;
    m.price = to;
    m.history.push(to);
    changes.push({ co: c.id, from, to, pct: Math.round(realPct * 10) / 10, limit: pct >= LIMIT ? 'up' : pct <= -LIMIT ? 'down' : null, crowd: Math.round(crowd * 10) / 10, reasons });
  }
  const chg = Object.fromEntries(changes.map((c) => [c.co, c]));

  // 2) 학생별 정산 (이자, 배당금, 미션, 배지)
  const dividends = news.filter((n) => n.dividend);
  for (const p of players) {
    const r = { day: room.day, before: before.get(p.pid), interest: 0, dividend: 0, mission: null, quiz: p.quizToday, items: [] };
    r.mission = { id: mission.id, title: mission.title, ok: passed.get(p.pid), reward: mission.reward };
    // 이자
    if (p.deposit > 0) {
      r.interest = Math.floor((p.deposit * D.DEPOSIT_RATE) / 100);
      p.deposit += r.interest;
    }
    // 배당금
    for (const n of dividends) {
      const q = p.hold[n.co] || 0;
      if (q > 0) {
        r.dividend += q * n.dividend;
        r.items.push({ co: n.co, dividend: q * n.dividend });
      }
    }
    p.cash += r.dividend;
    if (r.mission.ok) {
      p.cash += mission.reward;
      p.missionWins++;
    }
    // 주식별 손익
    r.stocks = COS.filter((id) => (p.hold[id] || 0) > 0).map((id) => ({ co: id, qty: p.hold[id], diff: p.hold[id] * (chg[id].to - chg[id].from), pct: chg[id].pct }));
    // 연속 보유
    for (const id of COS) p.streak[id] = (p.hold[id] || 0) > 0 ? (p.streak[id] || 0) + 1 : 0;
    r.after = totalOf(room, p);
    r.diff = r.after - r.before;
    r.pct = r.before > 0 ? Math.round((r.diff / r.before) * 1000) / 10 : 0;
    // 배지
    const nb = [];
    const give = (id) => {
      if (!p.badges.includes(id)) {
        p.badges.push(id);
        nb.push(id);
      }
    };
    if (r.stocks.some((s) => s.pct >= 15)) give('rocket');
    if (r.stocks.some((s) => chg[s.co].limit === 'up')) give('limit');
    if (COS.some((id) => p.streak[id] >= 3)) give('holder');
    if (p.quizCorrect >= 3) give('quiz3');
    if (p.deposit >= 300000) give('saver');
    if (p.lastPct < 0 && r.pct >= 5) give('comeback');
    if (p.missionWins >= 3) give('mission3');
    p.newBadges = [...p.newBadges, ...nb];
    r.badges = [...p.newBadges];
    p.lastPct = r.pct;
    if (!p.bestDay || r.pct > p.bestDay.pct) p.bestDay = { day: room.day, pct: r.pct };
    p.history.push(r.after);
    p.dayResult = r;
  }

  // 3) 결과 요약
  const rank = ranking(room);
  const dayBest = [...players].sort((a, b) => b.dayResult.pct - a.dayResult.pct)[0];
  room.result = {
    day: room.day,
    changes,
    rumors: news.filter((n) => n.kind === 'rumor').map((n) => ({ co: n.co, title: n.title, isTrue: n.isTrue })),
    dividends: dividends.map((n) => ({ co: n.co, per: n.dividend })),
    mvp: dayBest && dayBest.dayResult.pct > 0 ? { name: dayBest.name, animal: dayBest.animal, pct: dayBest.dayResult.pct } : null,
    missionWins: players.filter((p) => p.dayResult.mission.ok).length,
    up: changes.filter((c) => c.pct > 0).length,
    down: changes.filter((c) => c.pct < 0).length,
    top: rank.slice(0, 5).map((r) => ({ name: r.p.name, animal: r.p.animal, total: r.total, pct: r.pct })),
  };
  room.phase = 'result';
  room.endsAt = 0;
  broadcastAll(room);
}

function missionOk(room, p, m) {
  const total = totalOf(room, p);
  switch (m.id) {
    case 'diversify':
      return heldCount(p) >= 3;
    case 'deposit':
      return p.deposit >= 100000;
    case 'newco':
      return p.boughtNewToday;
    case 'hold':
      return COS.some((id) => (p.dayStartHold[id] || 0) > 0 && !p.soldToday.has(id) && (p.hold[id] || 0) > 0);
    case 'balance':
      return heldCount(p) >= 1 && COS.every((id) => (p.hold[id] || 0) * room.market[id].price <= total * 0.5);
    default:
      return false;
  }
}

function finishGame(room) {
  clearTimeout(room.timer);
  const rank = ranking(room);
  const players = activePlayers(room);
  const best = (fn, min = -Infinity) => {
    let top = null;
    for (const p of players) {
      const v = fn(p);
      if (v > min && (!top || v > top.v)) top = { p, v };
    }
    return top;
  };
  const awards = [];
  const add = (key, title, desc, top, fmt) => top && awards.push({ key, title, desc, name: top.p.name, animal: top.p.animal, value: fmt(top.v) });
  add('day', '하루 최고 수익상', '하루 동안 가장 크게 불린 사람', best((p) => (p.bestDay ? p.bestDay.pct : -Infinity), 0), (v) => `+${v.toFixed(1)}%`);
  add('quiz', '주식 박사상', '퀴즈를 가장 많이 맞힌 사람', best((p) => p.quizCorrect, 0), (v) => `${v}문제`);
  add('mission', '미션 달인상', '미션을 가장 많이 성공한 사람', best((p) => p.missionWins, 0), (v) => `${v}번`);
  add('spread', '분산 투자상', '가장 많은 회사의 주주가 되어 본 사람', best((p) => p.maxSpread, 2), (v) => `${v}개 회사`);
  add('saver', '저축왕', '예금을 가장 많이 모은 사람', best((p) => p.deposit, 0), (v) => won(v));
  add('badge', '배지 수집왕', '배지를 가장 많이 모은 사람', best((p) => p.badges.length, 1), (v) => `${v}개`);
  room.final = {
    podium: rank.slice(0, 3).map((r) => ({ name: r.p.name, animal: r.p.animal, total: r.total, pct: r.pct })),
    list: rank.map((r) => ({ name: r.p.name, animal: r.p.animal, total: r.total, pct: r.pct, rank: r.rank })),
    awards,
    avgPct: rank.length ? rank.reduce((s, r) => s + r.pct, 0) / rank.length : 0,
    companies: D.COMPANIES.map((c) => ({ co: c.id, from: c.price, to: room.market[c.id].price, pct: ((room.market[c.id].price - c.price) / c.price) * 100 })),
  };
  room.phase = 'final';
  broadcastAll(room);
}

function pushFeed(room, item) {
  room.feed.push({ ...item, t: Date.now(), id: randId(4) });
  if (room.feed.length > FEED_KEEP) room.feed.splice(0, room.feed.length - FEED_KEEP);
}

// ───────────────────────── 보내는 정보 ─────────────────────────
function publicState(room) {
  const players = activePlayers(room);
  const showTruth = room.phase === 'result' || room.phase === 'final';
  const t = room.today;
  const rank = ranking(room);
  return {
    code: room.code,
    phase: room.phase,
    day: room.day,
    days: room.settings.days,
    tradeSec: room.settings.tradeSec,
    startCash: room.settings.startCash,
    remain: remainMs(room),
    paused: room.paused,
    depositRate: D.DEPOSIT_RATE,
    quizBonus: QUIZ_BONUS,
    companies: D.COMPANIES.map((c) => {
      const m = room.market[c.id];
      return {
        id: c.id, name: c.name, sector: c.sector, color: c.color, risk: c.risk, riskLabel: D.RISK_LABEL[c.risk], about: c.about,
        price: m.price, prev: m.prev, history: m.history,
        holders: players.filter((p) => (p.hold[c.id] || 0) > 0).length,
        buyQty: m.buyQty, sellQty: m.sellQty,
        pressure: clamp((m.netWon / (Math.max(1, players.length) * room.settings.startCash)) * CROWD_K, -CROWD_MAX, CROWD_MAX),
      };
    }),
    news: t
      ? t.news.map((n) => ({ id: n.id, kind: n.kind, co: n.co, tag: n.tag, title: n.title, body: n.body, think: n.think, dividend: n.dividend || 0, isTrue: showTruth ? n.isTrue : undefined }))
      : [],
    quiz: t ? { q: t.quiz.q, choices: t.quiz.choices, answered: t.answered, correct: t.correct, answer: showTruth ? t.quiz.answer : undefined } : null,
    mission: t ? t.mission : null,
    feed: room.feed,
    playerCount: players.length,
    online: players.filter((p) => p.socketId).length,
    players: players.map((p) => ({ name: p.name, animal: p.animal, online: !!p.socketId })),
    top: rank.slice(0, 5).map((r) => ({ name: r.p.name, animal: r.p.animal, total: r.total, pct: r.pct })),
    result: room.result,
    final: room.final,
    badges: D.BADGES,
  };
}
function meState(room, p) {
  const rank = ranking(room);
  const me = rank.find((r) => r.p === p);
  return {
    pid: p.pid,
    name: p.name,
    animal: p.animal,
    cash: p.cash,
    deposit: p.deposit,
    hold: p.hold,
    avg: Object.fromEntries(COS.filter((id) => p.hold[id] > 0).map((id) => [id, Math.round(p.cost[id] / p.hold[id])])),
    total: me ? me.total : totalOf(room, p),
    pct: me ? me.pct : 0,
    rank: me ? me.rank : 0,
    of: rank.length,
    quiz: p.quizToday,
    quizCorrect: p.quizCorrect,
    missionWins: p.missionWins,
    missionNow: room.today && (room.phase === 'news' || room.phase === 'trade') ? missionOk(room, p, room.today.mission) : null,
    badges: p.badges,
    newBadges: p.newBadges,
    history: p.history,
    dayResult: p.dayResult,
    ever: [...p.ever],
  };
}
function sendMe(room, p) {
  if (p.socketId) io.to(p.socketId).emit('me', meState(room, p));
}
function hostPlayers(room) {
  return ranking(room).map((r) => ({ pid: r.p.pid, name: r.p.name, animal: r.p.animal, online: !!r.p.socketId, total: r.total, pct: r.pct, rank: r.rank, trades: r.p.trades }));
}
function broadcastAll(room) {
  clearTimeout(room.bcast);
  room.bcast = null;
  room.lastActive = Date.now();
  io.to(`room:${room.code}`).emit('state', publicState(room));
  for (const p of room.players.values()) sendMe(room, p);
  for (const sid of room.hostSockets) io.to(sid).emit('host:players', hostPlayers(room));
}
// 거래가 몰릴 때는 0.3초에 한 번만 모아서 보냄
function broadcastSoon(room) {
  if (room.bcast) return;
  room.bcast = setTimeout(() => broadcastAll(room), 300);
}
async function joinInfo(room) {
  const lan = ON_CLOUD ? [] : lanAddresses().map((a) => ({ name: a.name, url: `http://${a.address}:${PORT}/?code=${room.code}` }));
  const internet = tunnel.url ? `${tunnel.url}/?code=${room.code}` : null;
  const qrTarget = tunnel.status === 'on' ? internet : tunnel.status !== 'starting' && tunnel.status !== 'connecting' ? lan[0]?.url : null;
  let qr = null;
  if (qrTarget) {
    try {
      qr = await QRCode.toDataURL(qrTarget, { margin: 1, width: 300 });
    } catch {}
  }
  return { tunnel: { status: tunnel.status, error: tunnel.error }, internet, lan, qr, qrTarget, localUrl: ON_CLOUD ? null : `http://localhost:${PORT}/?code=${room.code}` };
}
async function sendHostInfo(room) {
  if (!room.hostSockets.size) return;
  const info = await joinInfo(room);
  for (const sid of room.hostSockets) io.to(sid).emit('host:info', info);
}

// ───────────────────────── 소켓 ─────────────────────────
io.on('connection', (socket) => {
  const ctx = () => {
    const room = rooms.get(socket.data.code);
    if (!room) return {};
    const me = room.players.get(socket.data.pid);
    if (!me || me.socketId !== socket.id) return {};
    return { room, me };
  };
  const hostRoom = () => {
    const room = rooms.get(socket.data.hostCode);
    return room && room.hostSockets.has(socket.id) ? room : null;
  };
  const attachHost = (room) => {
    socket.data.hostCode = room.code;
    room.hostSockets.add(socket.id);
    socket.join(`room:${room.code}`);
    socket.emit('state', publicState(room));
    socket.emit('host:players', hostPlayers(room));
    sendHostInfo(room);
  };

  // ── 선생님 ──
  socket.on('host:create', ({ pin } = {}, ack) => {
    ack = safeAck(ack);
    const err = checkPin(socket, String(pin || ''));
    if (err) return ack({ ok: false, error: err });
    const ip = clientIp(socket);
    if (createLimit.blocked(ip)) return ack({ ok: false, error: '방을 너무 많이 만들었어요. 잠시 뒤에 다시 해 주세요.' });
    createLimit.hit(ip);
    if (rooms.size >= MAX_ROOMS) return ack({ ok: false, error: '지금은 방이 너무 많아요. 잠시 뒤에 다시 해 주세요.' });
    const room = newRoom();
    attachHost(room);
    ack({ ok: true, code: room.code, hostToken: room.hostToken, publicMode: PUBLIC_MODE });
  });
  socket.on('host:resume', ({ code, hostToken } = {}, ack) => {
    ack = safeAck(ack);
    const room = rooms.get(String(code || ''));
    if (!room || !hostToken || room.hostToken !== hostToken) return ack({ ok: false });
    attachHost(room);
    ack({ ok: true, code: room.code, publicMode: PUBLIC_MODE });
  });
  socket.on('host:settings', (s = {}, ack) => {
    ack = safeAck(ack);
    const room = hostRoom();
    if (!room) return ack({ ok: false });
    const days = intIn(s.days, 3, 15);
    const tradeSec = intIn(s.tradeSec, 30, 600);
    const startCash = intIn(s.startCash, 100000, 10000000);
    if (days !== null && room.phase === 'lobby') room.settings.days = days;
    if (days !== null && room.phase !== 'lobby' && room.phase !== 'final') room.settings.days = Math.max(room.day, days);
    if (tradeSec !== null) room.settings.tradeSec = tradeSec;
    if (startCash !== null && room.phase === 'lobby') {
      room.settings.startCash = startCash;
      for (const p of room.players.values()) resetPlayer(room, p);
    }
    broadcastAll(room);
    ack({ ok: true });
  });
  // 진행 버튼 하나로 다음 단계로
  socket.on('host:next', (_x, ack) => {
    ack = safeAck(ack);
    const room = hostRoom();
    if (!room) return ack({ ok: false });
    if (room.phase === 'lobby') {
      if (!room.players.size) return ack({ ok: false, error: '아직 들어온 학생이 없어요.' });
      startDay(room);
    } else if (room.phase === 'news') openMarket(room);
    else if (room.phase === 'trade') closeMarket(room);
    else if (room.phase === 'result') {
      if (room.day >= room.settings.days) finishGame(room);
      else startDay(room);
    }
    ack({ ok: true });
  });
  socket.on('host:time', ({ delta } = {}, ack) => {
    ack = safeAck(ack);
    const room = hostRoom();
    if (!room || room.phase !== 'trade') return ack({ ok: false });
    const d = intIn(delta, -600, 600) || 0;
    if (room.paused) room.pausedRemain = Math.max(5000, room.pausedRemain + d * 1000);
    else room.endsAt = Math.max(Date.now() + 5000, room.endsAt + d * 1000);
    armTimer(room);
    broadcastAll(room);
    ack({ ok: true });
  });
  socket.on('host:pause', (_x, ack) => {
    ack = safeAck(ack);
    const room = hostRoom();
    if (!room || room.phase !== 'trade') return ack({ ok: false });
    if (room.paused) {
      room.paused = false;
      room.endsAt = Date.now() + room.pausedRemain;
    } else {
      room.pausedRemain = remainMs(room);
      room.paused = true;
    }
    armTimer(room);
    broadcastAll(room);
    ack({ ok: true, paused: room.paused });
  });
  socket.on('host:end', (_x, ack) => {
    ack = safeAck(ack);
    const room = hostRoom();
    if (!room || room.phase === 'lobby') return ack({ ok: false });
    if (room.phase === 'trade') closeMarket(room);
    finishGame(room);
    ack({ ok: true });
  });
  socket.on('host:reset', (_x, ack) => {
    ack = safeAck(ack);
    const room = hostRoom();
    if (!room) return ack({ ok: false });
    resetGame(room);
    broadcastAll(room);
    ack({ ok: true });
  });
  socket.on('host:kick', ({ pid } = {}, ack) => {
    ack = safeAck(ack);
    const room = hostRoom();
    const p = room && room.players.get(String(pid || ''));
    if (!p) return ack({ ok: false });
    room.banned.add(p.token);
    room.players.delete(p.pid);
    if (p.socketId) {
      io.to(p.socketId).emit('kicked', '선생님이 게임에서 내보냈어요.');
      io.sockets.sockets.get(p.socketId)?.leave(`room:${room.code}`);
    }
    broadcastAll(room);
    ack({ ok: true });
  });

  // ── 학생 ──
  socket.on('join', ({ code, name, animal, token } = {}, ack) => {
    ack = safeAck(ack);
    if (wrongCode.blocked(socket.id)) return ack({ ok: false, error: '잠시 뒤에 다시 해 주세요.' });
    const room = rooms.get(String(code || '').trim());
    if (!room) {
      wrongCode.hit(socket.id);
      return ack({ ok: false, error: '방 코드를 다시 확인해 주세요.', field: 'code' });
    }
    if (token && room.banned.has(token)) return ack({ ok: false, error: '이 방에는 다시 들어올 수 없어요.' });
    // 다시 들어오기 (새로 고침, 화면 꺼짐)
    const back = token && [...room.players.values()].find((p) => p.token === token);
    if (back) {
      if (back.socketId && back.socketId !== socket.id) io.to(back.socketId).emit('kicked', '다른 화면에서 같은 이름으로 들어왔어요.');
      back.socketId = socket.id;
      socket.data.code = room.code;
      socket.data.pid = back.pid;
      socket.join(`room:${room.code}`);
      ack({ ok: true, token: back.token, pid: back.pid, code: room.code });
      broadcastSoon(room);
      socket.emit('state', publicState(room));
      sendMe(room, back);
      return;
    }
    const nick = String(name || '').replace(/\s+/g, ' ').trim();
    if (!nick) return ack({ ok: false, error: '별명을 써 주세요.', field: 'name' });
    if ([...nick].length > NAME_MAX) return ack({ ok: false, error: `별명은 ${NAME_MAX}글자까지예요.`, field: 'name' });
    if (mod.scan(nick).categories.length || /선생|관리자|사회자/.test(nick)) return ack({ ok: false, error: '사용할 수 없는 별명이에요.', field: 'name' });
    if ([...room.players.values()].some((p) => p.name === nick)) return ack({ ok: false, error: '이미 있는 별명이에요. 다른 별명을 써 주세요.', field: 'name' });
    if (room.players.size >= MAX_PLAYERS) return ack({ ok: false, error: '방이 꽉 찼어요.' });
    if (room.phase === 'final') return ack({ ok: false, error: '게임이 끝났어요. 다음 판을 기다려 주세요.' });
    const p = { pid: randId(6), token: randId(16), name: nick, animal: intIn(animal, 0, ANIMALS - 1) ?? crypto.randomInt(0, ANIMALS), socketId: socket.id };
    resetPlayer(room, p);
    if (room.phase !== 'lobby') {
      p.dayStartHold = {};
      p.history = [room.settings.startCash];
    }
    room.players.set(p.pid, p);
    socket.data.code = room.code;
    socket.data.pid = p.pid;
    socket.join(`room:${room.code}`);
    pushFeed(room, { sys: `${p.name} 님이 주식시장에 들어왔어요!`, animal: p.animal, join: true });
    ack({ ok: true, token: p.token, pid: p.pid, code: room.code });
    broadcastAll(room);
  });

  socket.on('trade', ({ co, side, qty } = {}, ack) => {
    ack = safeAck(ack);
    const { room, me } = ctx();
    if (!room) return ack({ ok: false, error: '연결이 끊겼어요. 새로 고침해 주세요.' });
    if (room.phase !== 'trade') return ack({ ok: false, error: '지금은 장이 닫혀 있어요. 장이 열리면 사고팔 수 있어요.' });
    if (!CO[co]) return ack({ ok: false, error: '없는 회사예요.' });
    const n = intIn(qty, 1, 100000);
    if (!n) return ack({ ok: false, error: '몇 주인지 정해 주세요.' });
    const m = room.market[co];
    const cost = n * m.price;
    if (side === 'buy') {
      if (cost > me.cash) return ack({ ok: false, error: `현금이 부족해요. (필요 ${won(cost)}, 가진 현금 ${won(me.cash)})` });
      const first = !me.ever.has(co);
      me.cash -= cost;
      me.hold[co] = (me.hold[co] || 0) + n;
      me.cost[co] = (me.cost[co] || 0) + cost;
      if (first) me.boughtNewToday = true;
      me.ever.add(co);
      m.netWon += cost;
      m.buyQty += n;
      if (!me.badges.includes('first')) {
        me.badges.push('first');
        me.newBadges.push('first');
        socket.emit('badge', 'first');
      }
      me.maxSpread = Math.max(me.maxSpread, heldCount(me));
      if (heldCount(me) >= 5 && !me.badges.includes('spread5')) {
        me.badges.push('spread5');
        me.newBadges.push('spread5');
        socket.emit('badge', 'spread5');
      }
    } else if (side === 'sell') {
      const have = me.hold[co] || 0;
      if (n > have) return ack({ ok: false, error: `가진 주식이 ${have}주뿐이에요.` });
      const avg = have ? me.cost[co] / have : 0;
      me.cash += cost;
      me.hold[co] = have - n;
      me.cost[co] = Math.max(0, (me.cost[co] || 0) - avg * n);
      if (!me.hold[co]) {
        delete me.hold[co];
        delete me.cost[co];
      }
      me.soldToday.add(co);
      m.netWon -= cost;
      m.sellQty += n;
    } else return ack({ ok: false });
    me.trades++;
    pushFeed(room, { name: me.name, animal: me.animal, co, side, qty: n });
    ack({ ok: true, side, co, qty: n, price: m.price });
    sendMe(room, me);
    broadcastSoon(room);
  });

  socket.on('bank', ({ side, amount } = {}, ack) => {
    ack = safeAck(ack);
    const { room, me } = ctx();
    if (!room) return ack({ ok: false, error: '연결이 끊겼어요.' });
    if (room.phase !== 'trade') return ack({ ok: false, error: '예금도 장이 열렸을 때만 넣고 뺄 수 있어요.' });
    let a = intIn(amount, 1, 1e10);
    if (!a) return ack({ ok: false });
    if (side === 'in') {
      a = Math.min(a, me.cash);
      if (a <= 0) return ack({ ok: false, error: '넣을 현금이 없어요.' });
      me.cash -= a;
      me.deposit += a;
    } else {
      a = Math.min(a, me.deposit);
      if (a <= 0) return ack({ ok: false, error: '예금에 돈이 없어요.' });
      me.deposit -= a;
      me.cash += a;
    }
    ack({ ok: true, side, amount: a });
    sendMe(room, me);
    broadcastSoon(room);
  });

  socket.on('quiz', ({ choice } = {}, ack) => {
    ack = safeAck(ack);
    const { room, me } = ctx();
    if (!room || !room.today) return ack({ ok: false });
    if (room.phase !== 'news' && room.phase !== 'trade') return ack({ ok: false, error: '퀴즈 시간이 끝났어요.' });
    if (me.quizToday) return ack({ ok: false, error: '오늘 퀴즈는 이미 풀었어요.' });
    const c = intIn(choice, 0, 3);
    if (c === null) return ack({ ok: false });
    const q = room.today.quiz;
    const correct = c === q.answer;
    me.quizToday = { choice: c, correct, answer: q.answer, tip: q.tip };
    room.today.answered++;
    if (correct) {
      room.today.correct++;
      me.quizCorrect++;
      me.cash += QUIZ_BONUS;
    }
    ack({ ok: true, correct, answer: q.answer, tip: q.tip, bonus: correct ? QUIZ_BONUS : 0 });
    sendMe(room, me);
    broadcastSoon(room);
  });

  socket.on('disconnect', () => {
    const hr = rooms.get(socket.data.hostCode);
    if (hr) hr.hostSockets.delete(socket.id);
    const room = rooms.get(socket.data.code);
    const p = room && room.players.get(socket.data.pid);
    if (p && p.socketId === socket.id) {
      p.socketId = null;
      broadcastSoon(room);
    }
  });
});

// 오래된 방 정리
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    const empty = !room.hostSockets.size && ![...room.players.values()].some((p) => p.socketId);
    if ((empty && now - room.lastActive > ROOM_IDLE_MS) || (PUBLIC_MODE && now - room.createdAt > ROOM_MAX_AGE_MS)) {
      clearTimeout(room.timer);
      io.to(`room:${room.code}`).emit('kicked', '방이 닫혔어요.');
      rooms.delete(room.code);
    }
  }
}, 60 * 1000).unref();

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.log(`\n  [!] ${PORT}번 포트를 이미 쓰고 있어요. 서버 창이 이미 켜져 있는지 확인하세요.\n`);
  else console.log(e);
  process.exit(1);
});

server.listen(PORT, '0.0.0.0', () => {
  if (ON_CLOUD) {
    console.log(`두근두근 주식시장 서버 시작 (포트 ${PORT})`);
    console.log(`학생 주소: ${PUBLIC_URL || '(Render 주소)'}   선생님 화면: ${PUBLIC_URL}/teacher`);
    if (PUBLIC_MODE) console.log(`공개 모드: 비밀번호 없이 누구나 방을 만들 수 있어요. (방 코드 ${CODE_LEN}자리)`);
    else if (!PIN_FROM_ENV) console.log(`⚠ TEACHER_PIN 환경 변수가 없어 임시 비밀번호를 만들었어요: ${TEACHER_PIN}`);
    return;
  }
  const addrs = lanAddresses();
  console.log('');
  console.log('==============================================');
  console.log('  📈 두근두근 주식시장 서버가 켜졌습니다!');
  console.log('==============================================');
  console.log(`  선생님 화면:  http://localhost:${PORT}/teacher`);
  if (PUBLIC_MODE) console.log('  🌍 공개 모드: 비밀번호 없이 누구나 방을 만들 수 있어요.');
  else console.log(`  🔑 선생님 비밀번호:  ${TEACHER_PIN}   (학생에게 보여 주지 마세요)`);
  console.log('');
  if (USE_TUNNEL) console.log('  🌐 학생용 인터넷 주소를 만드는 중… (10~30초)\n');
  if (addrs.length) {
    console.log(`  ${USE_TUNNEL ? '(참고) ' : ''}같은 와이파이일 때 주소:`);
    for (const a of addrs) console.log(`     http://${a.address}:${PORT}   (${a.name})`);
  }
  console.log('');
  console.log('  끄려면 이 창을 닫거나 Ctrl + C');
  console.log('==============================================');
  if (USE_TUNNEL) startTunnel();
  if (OPEN_BROWSER && process.platform === 'win32') exec(`start "" "http://localhost:${PORT}/teacher#pin=${TEACHER_PIN}"`);
});
