'use strict';
/*
 * 두근두근 주식시장 서버
 * - 선생님(TV) 화면이 방을 만들고, 학생들은 휴대폰·크롬북으로 방 코드를 넣어 들어와요.
 * - 하루 = 아침 뉴스(뉴스 읽기·퀴즈) → 장 열림(사고팔기, 중간에 장중 속보) → 장 마감(가격 발표·결과)
 * - 주가는 하루에 세 번 움직여요: ① 장이 열릴 때(밤사이 뉴스 선반영) ② 장중 속보 ③ 장 마감
 * - 장 마감 결과는 TV 발표가 끝날 때까지 학생 화면에 보내지 않아요 (hold / reveal).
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
const R = D.RULES;
const STAR_FOR = [3, 2, 1]; // 오늘의 투자왕 1·2·3등이 받는 별
const REVEAL_WAIT = { result: 20000, final: 12000, noTv: 2500 }; // TV에서 '발표 끝' 신호가 안 오면 이만큼 기다렸다가 공개
const FEED_KEEP = 14;
const COS = D.COMPANIES.map((c) => c.id);
const CO = Object.fromEntries(D.COMPANIES.map((c) => [c.id, c]));
const HOLD = [...COS, 'etf']; // 가질 수 있는 것: 8개 회사 + 묶음 상품(ETF, 심화 모드)
// 묶음 상품 1개에 담긴 회사별 주식 수: 처음 값(1만 원)을 8개 회사에 똑같이 나눠 담아요
const ETF_W = Object.fromEntries(D.COMPANIES.map((c) => [c.id, D.ETF.price / COS.length / c.price]));
const isAdv = (room) => room.settings.mode === 'adv';
// 초보 모드: 회사 4곳만, 주가는 장 마감 때 한 번만 움직여요 (밤사이 미리 반영·장중 속보·소문·경제 뉴스·배당 없음)
const isEasy = (room) => room.settings.mode === 'easy';
const cosOf = (room) => (isEasy(room) ? D.EASY.cos : COS); // 이번 판에 나오는 회사
const startPrice = (room, c) => (isEasy(room) && D.EASY.price[c.id]) || c.price;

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
  return { days: 7, tradeSec: 120, startCash: 1000000, mode: 'basic', on: {} }; // mode: basic(기본) / adv(심화: 경제 뉴스·금리), on: 선생님이 바꾼 기능 켜기/끄기
}
// 이번 판에 쓸 기능: 선생님이 대기실에서 켜고 꺼요. 안 건드리면 모드에 맞는 기본값이에요.
const FEATURES = ['div', 'hint', 'etf', 'fee'];
const featureDefault = (mode, k) => (k === 'etf' || k === 'fee' ? mode === 'adv' : true);
const on = (room, k) => (isEasy(room) ? false : typeof room.settings.on?.[k] === 'boolean' ? room.settings.on[k] : featureDefault(room.settings.mode, k)); // 초보 모드는 모두 꺼요
const features = (room) => Object.fromEntries(FEATURES.map((k) => [k, on(room, k)]));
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
  clearTimeout(room.flashTimer);
  clearTimeout(room.revealTimer);
  room.hold = null; // 발표 전까지 학생에게 보여 줄 '마감 직전 화면'
  room.phase = 'lobby';
  room.day = 0;
  room.endsAt = 0;
  room.paused = false;
  room.pausedRemain = 0;
  room.market = {};
  for (const c of [...D.COMPANIES, D.ETF]) {
    const p0 = startPrice(room, c);
    room.market[c.id] = { price: p0, prev: p0, history: [p0], open: p0, yclose: p0, gap: 0, gapWhy: [], flash: null, lastCrowd: 0, netWon: 0, buyQty: 0, sellQty: 0, buyStreak: 0 };
  }
  room.practice = false; // 연습 날 (끝나면 처음으로 돌아가요)
  room.today = null;
  room.used = { news: new Set(), rumors: new Set(), macro: new Set(), quiz: new Set(), mission: [], follow: new Set(), surprise: new Set(), fmacro: new Set() };
  room.feed = [];
  room.result = null;
  room.final = null;
  room.plan = null; // 예고 뉴스(선반영)·깜짝 속보·경제 뉴스 날짜
  room.rate = D.DEPOSIT_RATE; // 예금 이자(금리). 금리 뉴스가 나오면 바뀌어요
  room.infl = D.INFLATION; // 하루 물가 상승률(%)
  room.clock = null; // 심화 모드 경제 시계 { i: 지금 칸, log: [{ day, i }] }
  room.rateLog = []; // 금리가 바뀐 기록 { day, from, to }
  room.learned = []; // 이번 판에서 배운 경제 지식 { day, topic, say }
  room.told = {}; // 길게 설명해 준 횟수 (같은 설명을 날마다 되풀이하지 않게)
  room.cpi = D.PRICE_START; // 물가 (라면 한 봉지 값)
  room.cpiHist = [D.PRICE_START];
  room.depGrow = 1; // 예금만 했을 때 불어난 배수 (비교용)
  room.bubble = {}; // 심화 모드: 거품 경고 중인 회사 { co: { day, tries, start, rise, holders } }
  room.divPaid = {}; // 회사별로 지금까지 준 배당금 합계(1주당)
  room.exdiv = null; // 심화 모드: 어제 배당금을 준 회사 { co: 1주당 배당금 } → 오늘 아침 배당락
  room.feeTotal = 0; // 심화 모드: 우리 반이 낸 거래 수수료 합계
  room.etfUsed = false; // 누군가 묶음 상품을 사 봤는지
  for (const p of room.players.values()) resetPlayer(room, p);
}
function resetPlayer(room, p) {
  p.cash = room.settings.startCash;
  p.deposit = 0;
  p.bonus = 0; // 퀴즈·미션으로 받은 돈 (투자 수익률에서는 빼요)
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
  p.feePaid = 0; // 낸 거래 수수료 합계 (심화 모드)
  p.stars = 0; // 오늘의 투자왕 별
  p.predOk = 0; // 초보 모드: "오를까? 내릴까?" 예측을 맞힌 횟수
  p.boost = false; // 역전 찬스 (퀴즈·미션 보너스 2배)
  // 투자 수익률: 하루하루의 투자 성과만 곱해 나가요. 보너스와 '보너스에 붙은 이자'가 섞이지 않아요.
  p.idx = 1;
  p.dayStart = room.settings.startCash;
  resetDay(p);
}
function resetDay(p) {
  p.quizToday = null;
  p.boughtNewToday = false;
  p.soldToday = new Set();
  p.dayStartHold = { ...p.hold };
  p.dayNet = {}; // 오늘 회사별로 판 돈 − 산 돈
  p.dayBonus = 0; // 오늘 장 마감 전에 받은 보너스
  p.dayTrades = 0;
  p.feeToday = 0;
  p.profitToday = false;
  p.hint = null; // 소문 확인권으로 알아낸 힌트
  p.pred = null; // 초보 모드: 오늘 뉴스 회사가 'up'(오를까) / 'down'(내릴까)
  p.dayResult = null;
  p.newBadges = [];
}
function giveBonus(p, money) {
  p.cash += money;
  p.bonus += money;
  p.dayBonus += money;
}
const holdValue = (room, p) => HOLD.reduce((s, id) => s + (p.hold[id] || 0) * room.market[id].price, 0);
const totalOf = (room, p) => p.cash + p.deposit + holdValue(room, p);
const heldCount = (p) => COS.filter((id) => (p.hold[id] || 0) > 0).length;
// 나눠 담은 회사 수: 묶음 상품을 가지고 있으면 8개 회사 모두에 나눠 담은 셈이에요
const spreadOf = (p) => ((p.hold.etf || 0) > 0 ? COS.length : heldCount(p));
const holdsAny = (p) => heldCount(p) > 0 || (p.hold.etf || 0) > 0;
// 묶음 상품 1개의 값 = 담긴 회사 주식들의 값
const etfPriceNow = (room) => Math.round(COS.reduce((s, id) => s + ETF_W[id] * room.market[id].price, 0));
// 배당일: 3일째, 6일째, …
const isDivDay = (room) => on(room, 'div') && room.day > 0 && room.day % R.divEvery === 0;
const nextDivDay = (room) => {
  if (!on(room, 'div')) return null;
  const d = Math.max(1, room.day) + ((R.divEvery - (Math.max(1, room.day) % R.divEvery)) % R.divEvery);
  return d <= room.settings.days ? d : null;
};
// 거래 수수료 (원 단위로 반올림, 선생님이 켰을 때만)
// 심화 모드: 며칠째 계속 몰려 사면 "다들 사니까 나도!" 하는 사람이 늘어서 몰려 사기의 힘이 커져요
const crowdBoost = (room, m) => (room.settings.mode === 'adv' && m.netWon > 0 ? 1 + R.hypeBoost * Math.min(2, m.buyStreak) : 1);
const feeOf = (room, cost) => (on(room, 'fee') ? Math.round((cost * R.fee) / 100) : 0);
const activePlayers = (room) => [...room.players.values()];

// 재산이 같으면 같은 등수(공동)예요
function ranking(room) {
  const start = room.settings.startCash;
  const list = activePlayers(room)
    .map((p) => ({ p, total: totalOf(room, p) }))
    .sort((a, b) => b.total - a.total);
  return list.map((r) => {
    const same = list.filter((x) => x.total === r.total).length;
    return { ...r, rank: list.findIndex((x) => x.total === r.total) + 1, tie: same > 1, pct: ((r.total - start) / start) * 100 };
  });
}
// 역전 찬스: 게임 절반부터, 아침 순위가 아래쪽 절반이면 그날 퀴즈·미션 보너스가 2배
const boostDay = (room) => Math.ceil(room.settings.days / 2);
function setBoost(room) {
  const rank = ranking(room);
  const line = rank[Math.ceil(rank.length / 2) - 1]?.total ?? 0; // 위쪽 절반의 마지막 사람
  for (const r of rank) r.p.boost = room.day >= boostDay(room) && r.total < line;
}
const bonusOf = (p, money) => money * (p.boost ? 2 : 1);

// ───────────────────────── 하루 진행 ─────────────────────────
function remainMs(room) {
  if (room.phase !== 'trade') return 0;
  if (room.paused) return room.pausedRemain;
  return Math.max(0, room.endsAt - Date.now());
}

// 게임 전체 흐름: 며칠째에 예고 뉴스(선반영)와 깜짝 속보(분산 투자)가 나올지 정해요.
// 예) 7일: 2~4일째 예고 → 다음 날 발표(선반영) → 그 뒤 아무 날 깜짝 속보
function makePlan(room) {
  const days = room.settings.days;
  const pv = pick(D.PREVIEWS);
  // 여러 번 해도 외우지 못하게 날짜도 매번 달라요 (5일 이상: 예고 2~4일째, 속보는 발표 다음 날 이후 아무 날)
  const ri = (lo, hi) => lo + crypto.randomInt(0, Math.max(0, hi - lo) + 1);
  const easy = isEasy(room);
  // 초보 모드에는 예고 뉴스(선반영)가 없어요. 깜짝 속보는 3일째부터 아무 날 (분산 투자를 배우는 날)
  const previewDay = easy ? -99 : days >= 5 ? ri(2, Math.min(4, days - 3)) : 2;
  const shockDay = easy ? (days >= 4 ? ri(3, days) : 0) : days >= 5 ? ri(previewDay + 2, days) : days >= 4 ? 4 : 0;
  const shock = pick(D.SHOCKS.filter((x) => x.co !== pv.co && cosOf(room).includes(x.co)));
  // 10번 중 3번쯤은 발표가 '기대 이상'이라 발표 날에도 올라요 (예고 다음 날은 무조건 판다는 공식이 생기지 않게)
  const beat = Math.random() < 0.3;
  return { preview: { ...pv, beat, rv: beat ? pv.surprise : pv.reveal, day: previewDay, prePct: 0 }, shock: shockDay ? { ...shock, day: shockDay } : null, preHolders: [], ...(room.settings.mode === 'adv' ? planClock(days, previewDay + 1, shockDay) : { macro: {} }) };
}
// 심화 모드: 경제 시계. 발표 날·첫날(7일 이상이면 깜짝 속보 날도)을 빼고 하루에 한 칸씩 움직여요.
// 첫 칸은 매번 다르고, 가끔 하루 쉬면서 다른 경제 뉴스(독감·기름값 등)가 나와요. 그래서 다음 날을 외워서 맞힐 수 없어요.
// 좋은 칸(경기 ↑·금리 ↓)과 나머지 칸을 둘 다 겪게 첫 칸을 골라요.
function planClock(days, revealDay, shockDay) {
  const C = D.CLOCK;
  const cand = [];
  for (let d = 2; d <= days; d++) if (d !== revealDay && !(days >= 7 && d === shockDay)) cand.push(d);
  const stays = cand.length >= 4 ? crypto.randomInt(0, 2) + (cand.length >= 6 ? 1 : 0) : 0;
  const stayDays = new Set(shuffled(cand).slice(0, stays));
  const path = (start) => Array.from({ length: cand.length - stays }, (_, k) => C[(start + k + 1) % C.length].id);
  const good = (id) => id === 'boom' || id === 'rate_down';
  const all = C.map((_, i) => i);
  const both = all.filter((i) => path(i).some(good) && !path(i).every(good));
  const start = pick(both.length ? both : all);
  const others = shuffled(D.ADV_MACRO.map((m) => m.id).filter((id) => !C.some((c) => c.id === id)));
  const steps = path(start);
  return { clockStart: start, macro: Object.fromEntries(cand.map((d) => [d, stayDays.has(d) ? others.pop() : steps.shift()])) };
}
const isPreviewDay = (room) => room.plan && room.day === room.plan.preview.day;
const isRevealDay = (room) => room.plan && room.day === room.plan.preview.day + 1;
const isShockDay = (room) => room.plan && room.plan.shock && room.day === room.plan.shock.day;

// 예금 이자와 물가 속도를 바꾸고, 바뀐 것만 알려 줘요 { rate: {from,to}|null, infl: {from,to}|null }
function setEcon(room, { rate, infl }) {
  const out = { rate: rate === room.rate ? null : { from: room.rate, to: rate }, infl: infl === room.infl ? null : { from: room.infl, to: infl } };
  room.rate = rate;
  room.infl = infl;
  if (out.rate) room.rateLog.push({ day: room.day, ...out.rate });
  return out;
}
// 경제 시계를 i번째 칸으로 (첫날은 시작 칸)
function moveClock(room, i) {
  const from = room.clock ? room.clock.i : null;
  room.clock = { i, log: [...(room.clock?.log || []), { day: room.day, i }] };
  return { from, to: i, ...setEcon(room, D.CLOCK[i]) };
}
const rateText = ({ rate }) => (rate ? ` 든든은행 예금 이자도 함께 ${rate.to > rate.from ? '올라요' : '내려요'}.` : '');
// 중요한 경제 지식이 담긴 사건인지, 그렇다면 주제가 무엇인지 (방향은 알려 주지 않아요)
const KEY_TOPIC = { clock: '경제 시계', preview: '예고된 소식', reveal: '예고의 결과', bubble: '거품', div: '배당금', exdiv: '배당락' };
const keyTopic = (n) => (n.kind === 'macro' ? D.MACRO_INFO[n.macroId]?.topic : n.kind === 'div' || n.kind === 'exdiv' ? (n.first ? KEY_TOPIC[n.kind] : null) : KEY_TOPIC[n.kind]) || null;

// 초보 모드: 하루에 회사 뉴스 1개만 (좋은 소식 또는 나쁜 소식). 열 번 중 두 번쯤은 예상과 반대로 움직여요.
function pickEasyNews(room) {
  const used = room.used;
  const E = D.EASY;
  const fits = (n, i) => E.cos.includes(n.co) && (n.tag === 'good' || n.tag === 'bad') && !n.adv && !n.dividend && !used.news.has(i);
  let pool = D.NEWS.map((n, i) => ({ ...n, i })).filter((n) => fits(n, n.i));
  if (pool.length < 3) {
    used.news.clear();
    pool = D.NEWS.map((n, i) => ({ ...n, i })).filter((n) => fits(n, n.i));
  }
  const want = rnd() < E.goodNews ? 'good' : 'bad';
  const n = pick(pool.filter((x) => x.tag === want).length ? pool.filter((x) => x.tag === want) : pool);
  used.news.add(n.i);
  return [{ id: `n${n.i}`, kind: 'company', co: n.co, tag: n.tag, title: n.title, body: n.body, think: n.think, eff: n.eff, why: n.why, flip: rnd() < E.flip, dividend: 0 }];
}
function pickNews(room) {
  if (isEasy(room)) return pickEasyNews(room);
  const used = room.used;
  const news = [];
  // 예고 날·발표 날에는 그 소식이 회사 뉴스 한 자리를 차지해요
  const pv = room.plan?.preview;
  if (isPreviewDay(room)) news.push({ id: `p-${pv.co}`, kind: 'preview', co: pv.co, tag: 'good', title: pv.title, body: pv.body, think: pv.think, eff: pv.eff, why: pv.why });
  if (isRevealDay(room)) news.push({ id: `v-${pv.co}`, kind: 'reveal', co: pv.co, tag: 'good', title: pv.rv.title, body: pv.rv.body, think: pv.rv.think, eff: pv.rv.eff, why: pv.rv.why });
  const avoid = new Set(news.map((n) => n.co));
  if (isShockDay(room)) avoid.add(room.plan.shock.co); // 속보 회사는 아침 뉴스에 나오지 않게
  // 회사 뉴스 2개 (서로 다른 회사, 되도록 좋은 소식 하나·나쁜 소식 하나)
  const advMode = room.settings.mode === 'adv';
  const okNews = (n) => (!n.adv || advMode) && (!n.dividend || on(room, 'div')); // 심화 모드에서만 나오는 뉴스도 있어요. 배당을 끄면 특별 배당 뉴스도 안 나와요
  let pool = D.NEWS.map((n, i) => ({ ...n, i })).filter((n) => okNews(n) && !used.news.has(n.i) && !avoid.has(n.co));
  if (pool.length < 4) {
    used.news.clear();
    pool = D.NEWS.map((n, i) => ({ ...n, i })).filter((n) => okNews(n) && !avoid.has(n.co));
  }
  // 예고·발표가 있는 날은 회사 뉴스 1개(나쁜 소식 위주), 보통 날은 2개(좋은 소식 하나·나쁜 소식 하나)
  const picked = [];
  if (news.length) {
    const bad = pool.filter((n) => n.tag === 'bad');
    picked.push(pick(bad.length ? bad : pool));
  } else {
    const first = pick(pool);
    const wantTag = first.tag === 'good' ? 'bad' : 'good';
    const rest = pool.filter((n) => n.co !== first.co);
    picked.push(first, pick(rest.filter((n) => n.tag === wantTag).length ? rest.filter((n) => n.tag === wantTag) : rest));
  }
  for (const n of picked) {
    used.news.add(n.i);
    // 섞인 뉴스: 오늘 사람들이 좋은 쪽을 볼지 나쁜 쪽을 볼지 반반이에요
    const up = n.tag === 'mixed' ? rnd() < 0.5 : null;
    const eff = n.tag === 'mixed' ? (up ? [2, 7] : [-7, -2]) : n.eff;
    const why = n.tag === 'mixed' ? (up ? n.whyUp : n.whyDown) : n.why;
    const flip = n.tag !== 'mixed' && rnd() < (n.tag === 'good' ? R.flipGood : R.flipBad); // 예상 밖으로 움직일까?
    news.push({ id: `n${n.i}`, kind: 'company', co: n.co, tag: n.tag, title: n.title, body: n.body, think: n.think, eff, why, flip, dividend: n.dividend || 0 });
  }
  // 하루건너 소문, 그 사이에는 가끔 경제 뉴스
  const taken = new Set([...news.map((n) => n.co), ...avoid]);
  const advId = room.plan?.macro?.[room.day];
  if (advId) {
    // 심화 모드 경제 뉴스 (경제 시계가 움직이면 예금 이자와 물가 속도도 바로 바뀌어요)
    const m = D.ADV_MACRO.find((x) => x.id === advId);
    const at = D.CLOCK.findIndex((c) => c.id === advId);
    const e = at >= 0 ? moveClock(room, at) : {};
    news.push({ id: `a-${m.id}`, kind: 'macro', adv: true, macroId: m.id, co: null, tag: m.tag, title: m.title, body: m.body + rateText(e), think: m.think, eff: m.eff, why: m.why, rate: e.rate, infl: e.infl, clock: at >= 0 });
  } else if (advMode ? room.day > 1 : room.day % 2 === 0) {
    const rp = D.RUMORS.map((r, i) => ({ ...r, i })).filter((r) => !used.rumors.has(r.i) && !taken.has(r.co));
    if (rp.length) {
      const r = pick(rp);
      used.rumors.add(r.i);
      const isTrue = rnd() < R.rumorTrue;
      const strong = rnd() < R.hintRight ? isTrue : !isTrue; // 힌트는 가끔 틀려요
      news.push({ id: `r${r.i}`, kind: 'rumor', co: r.co, tag: 'rumor', title: r.title, body: r.body, think: '이 소문은 믿을 만할까? 출처가 어디일까?', eff: isTrue ? r.effTrue : r.effFalse, effTrue: r.effTrue, effFalse: r.effFalse, why: isTrue ? r.whyTrue : r.whyFalse, isTrue, hint: { strong, text: pick(D.RUMOR_HINTS[strong ? 'strong' : 'weak']) } });
    }
  } else if (room.settings.mode !== 'adv' && room.day > 1 && rnd() < 0.7) {
    const mp = D.MACRO.map((m, i) => ({ ...m, i })).filter((m) => !used.macro.has(m.i));
    if (mp.length) {
      const m = pick(mp);
      used.macro.add(m.i);
      const e = m.rate ? setEcon(room, D.BASIC_HIKE) : {};
      news.push({ id: `m${m.i}`, kind: 'macro', macroId: m.id, co: null, tag: m.tag, title: m.title, body: m.body + rateText(e), think: m.think, eff: m.eff, why: m.why, rate: e.rate, infl: e.infl });
    }
  }
  // 심화 모드 첫날: 경제 시계가 지금 어느 칸인지 알려 줘요 (주가에는 영향 없음)
  if (advMode && room.day === 1) {
    const c = D.CLOCK[room.clock.i];
    news.push({
      id: 'clock', kind: 'clock', co: null, tag: 'clock', eff: [0, 0], why: '', clock: true,
      title: `지금 경제는? ${c.icon} ${c.name}`,
      body: '경제는 시계처럼 돌아요. 앞 칸의 일이 다음 칸의 까닭이 돼요. 하루에 한 칸까지 움직이고, 가끔은 쉬어 가요.',
      think: '다음 칸에서는 무슨 일이 생길까? 그때 어떤 회사가 오를까?',
    });
  }
  // 배당일 아침: 오늘 장이 끝날 때 배당 회사의 주식을 가지고 있으면 배당금을 받아요
  if (isDivDay(room)) {
    const list = D.COMPANIES.filter((c) => c.div).map((c) => `${c.name} ${c.div.toLocaleString('ko-KR')}원`).join(' · ');
    news.push({
      id: `div-${room.day}`, kind: 'div', co: null, tag: 'div', eff: [0, 0], why: '', first: room.day === R.divEvery,
      title: '🎁 오늘은 배당일! 회사가 번 돈을 주주에게 나눠 줘요',
      body: `오늘 장이 끝날 때 배당 회사의 주식을 가지고 있으면 1주당 배당금을 받아요. (${list}) 픽셀게임즈·튼튼제약·쑥쑥로봇은 번 돈을 다시 연구에 쓰는 성장 회사라 배당금이 없어요.${advMode ? ' 단, 내일 아침에는 배당금만큼 주가가 내려서 시작해요(배당락).' : ''}`,
      think: '꾸준히 나눠 주는 회사와 번 돈으로 더 크게 자라려는 회사, 나는 어느 쪽에 투자할까?',
    });
  }
  // 심화 모드 배당일 다음 날: 배당락
  if (advMode && room.exdiv) {
    news.push({
      id: `exdiv-${room.day}`, kind: 'exdiv', co: null, tag: 'div', eff: [0, 0], why: '', first: !room.told.exdiv,
      title: '어제 배당금을 준 회사들, 오늘 아침은 "배당락"',
      body: '어제 배당금으로 회사의 돈이 주주에게 나간 만큼 회사의 가치도 줄었어요. 그래서 오늘 아침 주가가 배당금만큼 내려서 시작해요.',
      think: '배당금을 받은 만큼 주가가 내렸다면, 배당만 노리고 하루 산 사람은 이득일까?',
    });
    room.told.exdiv = (room.told.exdiv || 0) + 1;
  }
  // 심화 모드: 거품 경고 중인 회사가 있으면 아침에 알려 줘요
  for (const [co, b] of Object.entries(room.bubble || {})) {
    const name = D.COMPANIES.find((x) => x.id === co).name;
    news.push({
      id: `b-${co}-${room.day}`, kind: 'bubble', co, tag: 'bubble', eff: [0, 0], why: '',
      title: `${name} 주가, 며칠 만에 +${b.rise}%! 혹시 "거품"?`,
      body: b.cause === 'crowd'
        ? `우리 반 친구들이 며칠째 ${name} 주식을 계속 몰려 사서 주가가 짧은 시간에 크게 올랐어요. 회사가 정말 그만큼 좋아진 걸까요, 아니면 "다들 사니까 나도!" 하고 따라 산 걸까요?`
        : `좋은 소식에 ${name} 주가가 크게 오르자, 우리 반 친구들도 "더 오를 거야!" 하며 계속 따라 샀어요. 그 소식이 정말 이만큼의 값어치일까요, 아니면 기대가 너무 부풀었을까요?`,
      think: '거품은 언제 꺼질지 아무도 몰라요. 계속 들고 있을까, 팔까?',
    });
  }
  // 중요한 사건이 맨 먼저 나오게
  return [...news.filter(keyTopic), ...news.filter((n) => !keyTopic(n))];
}
function pickQuiz(room) {
  // 발표 다음 날엔 선반영 퀴즈, 깜짝 속보 다음 날엔 분산 투자 퀴즈
  // 심화 모드: 경제 뉴스 다음 날엔 그 뉴스와 이어지는 퀴즈
  const prevMacro = room.plan?.macro?.[room.day - 1];
  const macroQuiz = { hot: 'a_hot', rate_up: 'a_rate2', rate_down: 'a_cut', recession: 'a_defensive', boom: 'a_risk', foreign: 'a_risk', flu: 'a_both', oil: 'a_both', heat: 'a_both' }[prevMacro] || null;
  const divQuiz = !on(room, 'div') ? null : room.day === R.divEvery ? 'divday' : room.day === R.divEvery + 1 ? (room.settings.mode === 'adv' ? 'a_exdiv' : 'divco') : null;
  const want = room.plan && room.day === room.plan.preview.day + 2 ? (room.plan.preview.beat ? 'newinfo' : 'pricedin') : room.plan?.shock && room.day === room.plan.shock.day + 1 ? 'basket' : macroQuiz || divQuiz;
  const all = D.QUIZZES.map((q, i) => ({ ...q, i }));
  const revealed = room.plan && room.day > room.plan.preview.day + 1; // 선반영을 겪은 뒤에만 나오는 퀴즈도 있어요
  const adv = room.settings.mode === 'adv';
  const ok = (q) => (isEasy(room) ? !!q.easy : !q.only && (!q.afterReveal || revealed) && (!q.adv || adv) && (!q.need || on(room, q.need))); // 초보 모드는 쉬운 퀴즈만
  let pool = all.filter((q) => ok(q) && !room.used.quiz.has(q.i));
  if (!pool.length) {
    room.used.quiz.clear();
    pool = all.filter(ok);
  }
  const q = (want && all.find((x) => x.id === want && !room.used.quiz.has(x.i))) || pick(pool);
  room.used.quiz.add(q.i);
  const order = shuffled(q.choices.map((c, i) => i));
  return { q: q.q, choices: order.map((i) => q.choices[i]), answer: order.indexOf(q.answer), tip: q.tip };
}
function pickMission(room) {
  // 한 판에 같은 미션이 다시 나오지 않게 (다 쓰면 처음부터). 깜짝 속보 날도 똑같이 골라서 미션만 보고 눈치챌 수 없어요.
  const ok = D.MISSIONS.filter((m) => (m.minDay || 1) <= room.day && (!m.adv || isAdv(room)) && (!m.need || on(room, m.need)) && (!m.divDay || isDivDay(room)) && (!isEasy(room) || D.EASY.missions.includes(m.id)));
  let pool = ok.filter((m) => !room.used.mission.includes(m.id));
  if (!pool.length) {
    room.used.mission = room.used.mission.slice(-1);
    pool = ok.filter((m) => !room.used.mission.includes(m.id));
  }
  const m = pick(pool);
  room.used.mission.push(m.id);
  return m;
}

// 연습 날이 끝나면: 학생은 그대로, 돈·주식·주가는 처음으로. 연습 때 나온 뉴스와 퀴즈는 진짜 게임에서 다시 나오지 않게 기억해 둬요.
function endPractice(room) {
  const keep = { news: room.used.news, quiz: room.used.quiz };
  resetGame(room);
  Object.assign(room.used, keep);
  pushFeed(room, { sys: '연습 끝! 돈과 주식이 처음으로 돌아갔어요. 이제 진짜 게임을 시작해요.' });
  broadcastAll(room);
}
function startDay(room) {
  room.day++;
  room.phase = 'news';
  room.result = null;
  if (room.day === 1 || !room.plan) room.plan = makePlan(room);
  if (room.plan.clockStart !== undefined && !room.clock) {
    moveClock(room, room.plan.clockStart);
    room.rateLog = []; // 첫날은 '바뀐 것'이 아니라 시작하는 칸이에요
  }
  for (const id of HOLD) Object.assign(room.market[id], { netWon: 0, buyQty: 0, sellQty: 0 });
  room.today = { news: pickNews(room), quiz: pickQuiz(room), mission: pickMission(room), answered: 0, correct: 0, flashes: [], fired: [] };
  room.feed = [];
  for (const p of room.players.values()) resetDay(p);
  setBoost(room);
  pushFeed(room, { sys: `${room.day}일째 아침이 밝았어요! 뉴스를 확인하세요.` });
  broadcastAll(room);
}
const round10 = (v) => Math.max(1000, Math.round(v / 10) * 10);
const mean = ([a, b]) => (a + b) / 2;
const r1 = (v) => Math.round(v * 10) / 10;
const plus = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${r1(Math.abs(v))}%`;
// 하루에 어제 마감 가격의 ±30%를 넘지 못해요
const inLimit = (m, price) => round10(clamp(price, m.yclose * (1 - LIMIT / 100), m.yclose * (1 + LIMIT / 100)));
// 초보 모드: 계산하기 쉽게 100원 단위 (상한가·하한가 안쪽으로)
const inLimitEasy = (m, price) => {
  const s = D.EASY.step;
  const lo = Math.ceil((m.yclose * (1 - LIMIT / 100)) / s) * s;
  const hi = Math.floor((m.yclose * (1 + LIMIT / 100)) / s) * s;
  return Math.max(1000, clamp(Math.round(price / s) * s, lo, hi));
};

// ① 장이 열릴 때: 뉴스의 절반쯤은 밤사이 먼저 산(판) 사람들 때문에 이미 가격에 들어가 있어요 (선반영).
//    그래서 좋은 소식을 보고 그대로 따라 사기만 해서는 큰 이득을 보기 어려워요.
//    n.rest = 아직 가격에 들어가지 않은 만큼. 장중 속보와 장 마감 때 나타나요.
function overnight(room) {
  const news = room.today.news;
  const macro = news.find((n) => n.kind === 'macro');
  const spec = macroSpec(macro);
  const macroBase = macro ? between(macro.eff) : 0;
  const e = room.market.etf;
  e.yclose = e.price;
  for (const c of D.COMPANIES) {
    const m = room.market[c.id];
    m.yclose = m.price;
    m.flash = null;
    m.gapWhy = [];
    m.gapTags = [];
    let gap = 0;
    // 어제 친구들이 몰려서 오른(내린) 만큼은 아침에 제자리로 돌아와요 (발표 날 회사는 선반영과 헷갈리지 않게 빼요)
    const isRv = isRevealDay(room) && room.plan.preview.co === c.id;
    const adv = room.settings.mode === 'adv';
    if (Math.abs(m.lastCrowd) >= 0.5 && !isRv) {
      if (adv && m.lastCrowd > 0 && m.buyStreak >= 2) {
        // 심화 모드: 이틀 넘게 계속 몰려 사면 열기가 식지 않아요. 어제 몰려서 오른 만큼이 그대로 남아 쌓여요.
        m.hype = (m.hype || 0) + m.lastCrowd;
        m.gapTags.push('🔥 따라 사기 열기');
        m.gapWhy.push(`친구들이 ${m.buyStreak}일째 계속 몰려 사서 "다들 사니까 나도!" 하는 열기가 식지 않았어요. 어제 오른 만큼이 제자리로 돌아오지 않았어요.`);
      } else {
        gap -= m.lastCrowd;
        m.gapTags.push(m.lastCrowd > 0 ? '어제 몰린 만큼 제자리' : '어제 판 만큼 제자리');
        m.gapWhy.push(m.lastCrowd > 0 ? '어제 친구들이 몰려 사서 올랐던 만큼 아침에 제자리로 돌아왔어요.' : '어제 친구들이 많이 팔아서 내렸던 만큼 아침에 제자리로 돌아왔어요.');
      }
    }
    m.lastCrowd = 0;
    // 몰려 사기가 멈추면 쌓였던 열기가 조금씩 식어요 (거품 경고 중에는 꺼질 때 한꺼번에 빠져요)
    if (m.hype > 0 && m.buyStreak === 0 && !room.bubble[c.id]) {
      const cool = m.hype >= 1 ? m.hype * R.hypeCool : m.hype;
      m.hype -= cool;
      if (cool >= 0.5) {
        gap -= cool;
        m.gapTags.push('열기가 식었어요');
        m.gapWhy.push('친구들이 더 이상 몰려 사지 않아서, 따라 사기 열기로 올랐던 가격이 조금 식었어요.');
      }
    }
    // 심화 모드: 어제 배당금을 준 만큼 회사의 돈이 줄어서 주가도 그만큼 내려서 시작해요 (배당락)
    if (room.exdiv?.[c.id]) {
      gap -= (room.exdiv[c.id] / m.yclose) * 100;
      m.gapTags.push('배당락');
      m.gapWhy.push(`어제 1주당 ${won(room.exdiv[c.id])}의 배당금을 나눠 준 만큼 회사의 돈이 줄어서, 주가가 그만큼 내려서 시작했어요(배당락).`);
    }
    for (const n of news) {
      if (n.co !== c.id || n.kind === 'bubble') continue;
      let total = between(n.eff);
      let g = 0;
      // 회사 뉴스의 크기는 위험도에 따라 달라요. 배당이 없는 성장 회사는 좋은 소식에 더 크게 뛰어요.
      const k = n.kind === 'company' ? R.riskNews[c.risk] * (on(room, 'div') && !c.div && (n.tag === 'good' || (n.tag === 'mixed' && mean(n.eff) > 0)) ? R.hype : 1) : 1;
      total *= k;
      // 초보 모드: 밤사이 미리 반영되지 않고, 뉴스의 힘이 모두 장 마감 때 나타나요
      if (isEasy(room)) {
        if (n.kind === 'company') total *= R.newsSize * D.EASY.newsK * (n.flip ? -R.flipSize : 1);
        n.rest = total;
        continue;
      }
      if (n.kind === 'company' && n.tag !== 'mixed') {
        total *= R.newsSize * (n.flip ? -R.flipSize : 1);
        g = mean(n.eff) * k * R.newsSize * (n.tag === 'good' ? R.gapGood : R.gapBad);
        if (n.dividend) g += (n.dividend / m.yclose) * 100 * 0.6; // 배당금을 받으려는 사람들도 미리 사요
        m.gapWhy.push(n.tag === 'good' ? '소식을 먼저 본 사람들이 밤사이 미리 샀어요.' : '소식을 먼저 본 사람들이 밤사이 미리 팔았어요.');
        m.gapTags.push('뉴스 미리 반영');
      } else if (n.kind === 'preview') {
        g = mean(n.eff) * R.gapPreview;
        m.gapWhy.push('예고를 먼저 본 사람들이 밤사이 미리 샀어요.');
        m.gapTags.push('예고 미리 반영');
      } else if (n.kind === 'rumor') {
        const up = mean(n.effTrue) > 0;
        g = R.rumorTrue * mean(n.effTrue) + (1 - R.rumorTrue) * mean(n.effFalse) + (up ? 1 : -1) * R.rumorExtra;
        m.gapWhy.push(up ? '소문을 듣고 밤사이 미리 산 사람들이 있어요.' : '소문을 듣고 밤사이 미리 판 사람들이 있어요.');
        m.gapTags.push('소문 미리 반영');
      }
      n.rest = total - g;
      gap += g;
    }
    // 경제 뉴스: 경제 민감도(beta)만큼, 따로 정한 회사는 그 범위로 움직여요
    m.macro = !macro ? 0 : spec.by?.[c.id] ? between(spec.by[c.id]) : macroBase * c.beta;
    const mGap = !macro || isRv ? 0 : R.gapMacro * (spec.by?.[c.id] ? mean(spec.by[c.id]) : mean(macro.eff) * c.beta);
    m.macroRest = m.macro - mGap;
    gap += mGap;
    if (Math.abs(mGap) >= 0.5) {
      m.gapWhy.push(`경제 뉴스를 본 사람들이 밤사이 미리 ${mGap > 0 ? '샀' : '팔았'}어요.`);
      m.gapTags.push('경제 뉴스 미리 반영');
    }
    m.price = inLimit(m, m.yclose * (1 + gap / 100));
    m.open = m.price;
    m.prev = m.price; // 장중 변화는 '오늘 시작 가격'과 비교해요
    m.gap = r1((m.price / m.yclose - 1) * 100);
  }
  room.exdiv = null;
  // 묶음 상품은 담긴 회사들의 아침 가격을 따라가요
  e.price = e.open = e.prev = etfPriceNow(room);
  e.flash = null;
  e.gap = r1((e.price / e.yclose - 1) * 100);
}
// 오늘 경제 뉴스의 자료 (기본·심화 모두 회사별로 다르게 움직여요)
function macroSpec(macro) {
  if (!macro) return null;
  return (macro.adv ? D.ADV_MACRO : D.MACRO).find((x) => x.id === macro.macroId);
}
// ② 장중 속보: 아침 뉴스의 뒷이야기가 장 중간에 나와서 주가가 바로 움직여요
function followOf(room, n) {
  const up = n.rest > 0;
  const set = D.FOLLOW[`${n.tag}${up ? 'Up' : 'Down'}`];
  const own = set.by[n.co];
  const used = room.used.follow;
  const all = [...set.any, ...(own ? [own, own] : [])];
  if (all.every((x) => used.has(x.title))) for (const x of all) used.delete(x.title);
  const f = pick(all.filter((x) => !used.has(x.title)));
  used.add(f.title);
  return { up, title: f.title.replace('{co}', CO[n.co].name), body: f.body };
}
function planFlashes(room) {
  const list = [];
  for (const n of room.today.news) {
    if (n.kind !== 'company' || n.tag === 'mixed') continue;
    n.follow = followOf(room, n);
    if (Math.abs(n.rest) >= 1.5 && rnd() < (n.flip ? R.flashFlip : R.flashSame)) list.push(n);
  }
  // 초보 모드: 장중 속보가 없어요. 장이 열린 동안 가격은 그대로예요 (빗나간 까닭은 결과 화면에서 설명해요)
  if (isEasy(room)) {
    room.today.extra = [];
    room.today.flashes = [];
    return;
  }
  // 새 속보: 아침 뉴스에 없던 깜짝 좋은 소식, 또는 여러 회사가 함께 움직이는 업종 소식 (하루 속보는 2개까지)
  room.today.extra = [];
  const ev = list.length < 2 && room.day >= 2 && !isShockDay(room) && rnd() < R.extraFlash ? pickExtra(room) : null;
  if (ev) {
    room.today.extra.push(ev);
    list.push(ev);
  }
  const T = room.settings.tradeSec * 1000;
  // 장이 열리고 1/3 ~ 2/3쯤 지났을 때. 두 개면 앞뒤로 나눠서
  const spots = list.length > 1 ? [[0.32, 0.42], [0.56, 0.66]] : [[0.35, 0.62]];
  room.today.flashes = shuffled(list).map((n, i) => ({ n, at: T * (1 - between(spots[Math.min(i, spots.length - 1)])) })); // at: 남은 시간이 이만큼일 때
}
function pickExtra(room) {
  const newsCos = new Set(room.today.news.map((n) => n.co).filter(Boolean));
  if (rnd() < 0.5) {
    const pool = D.SURPRISES.filter((x) => !newsCos.has(x.co) && !room.used.surprise.has(x.co));
    if (pool.length) {
      const x = pick(pool);
      room.used.surprise.add(x.co);
      return { kind: 'surprise', id: `s-${x.co}`, title: x.title, body: x.body, why: x.why, moves: { [x.co]: between(x.eff) } };
    }
  }
  let pool = D.FLASH_MACRO.filter((x) => !room.used.fmacro.has(x.id));
  if (!pool.length) {
    room.used.fmacro.clear();
    pool = D.FLASH_MACRO;
  }
  const x = pick(pool);
  room.used.fmacro.add(x.id);
  const moves = {};
  for (const c of D.COMPANIES) {
    if (x.by?.[c.id]) moves[c.id] = between(x.by[c.id]);
    else if (x.all) moves[c.id] = between(x.all) * c.beta;
  }
  return { kind: 'sector', id: x.id, title: x.title, body: x.body, why: x.why, moves };
}
// 새 속보가 터지면 여러 회사가 한꺼번에 움직여요. 일부는 바로, 나머지는 장 마감 때 (n.rest)
function fireExtra(room, n) {
  const moved = [];
  n.rest = {};
  for (const [co, total] of Object.entries(n.moves)) {
    const m = room.market[co];
    const part = between([0.6, 0.9]);
    const from = m.price;
    m.price = inLimit(m, from * (1 + (total * part) / 100));
    n.rest[co] = total * (1 - part);
    const pct = r1((m.price / from - 1) * 100);
    m.flash = { title: n.title, pct };
    moved.push({ co, from, to: m.price, pct });
  }
  n.fired = true;
  moved.sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct));
  const top = moved[0];
  room.market.etf.price = etfPriceNow(room);
  room.today.fired.push({ id: `f-${n.id}-${room.day}`, kind: n.kind, co: top.co, up: top.pct > 0, title: n.title, body: n.body, from: top.from, to: top.to, pct: top.pct, also: moved.slice(1).filter((x) => Math.abs(x.pct) >= 0.3).map((x) => ({ co: x.co, pct: x.pct })) });
  pushFeed(room, { sys: `⚡ 속보! ${n.title}` });
  armTimer(room);
  broadcastAll(room);
}
function fireFlash(room) {
  if (room.phase !== 'trade') return;
  const f = room.today.flashes.shift();
  if (!f) return;
  const { n } = f;
  if (n.moves) return fireExtra(room, n);
  const m = room.market[n.co];
  const part = between([0.6, 1.4]); // 속보에 지나치게 움직이기도, 덜 움직이기도 해요 (나머지는 마감 때)
  const from = m.price;
  m.price = inLimit(m, from * (1 + (n.rest * part) / 100));
  n.rest *= 1 - part;
  n.fired = true;
  const pct = r1((m.price / from - 1) * 100);
  m.flash = { title: n.follow.title, pct };
  room.market.etf.price = etfPriceNow(room);
  room.today.fired.push({ id: `f-${n.id}-${room.day}`, co: n.co, up: n.follow.up, title: n.follow.title, body: n.follow.body, from, to: m.price, pct });
  pushFeed(room, { sys: `⚡ 속보! ${n.follow.title}` });
  armTimer(room);
  broadcastAll(room);
}

function openMarket(room) {
  room.phase = 'trade';
  room.paused = false;
  overnight(room);
  planFlashes(room);
  room.endsAt = Date.now() + room.settings.tradeSec * 1000;
  armTimer(room);
  pushFeed(room, { sys: '딩동! 장이 열렸어요. 사고팔 수 있어요.' });
  broadcastAll(room);
}
function armTimer(room) {
  clearTimeout(room.timer);
  clearTimeout(room.flashTimer);
  if (room.phase !== 'trade' || room.paused) return;
  room.timer = setTimeout(() => closeMarket(room), Math.max(0, room.endsAt - Date.now()) + 300);
  const next = room.today.flashes[0];
  if (next) room.flashTimer = setTimeout(() => fireFlash(room), Math.max(0, remainMs(room) - next.at));
}

// ③ 결과는 TV 발표가 끝날 때까지 학생에게 보내지 않아요. 그동안 학생 화면은 '마감 직전' 그대로예요.
function holdBack(room) {
  if (!room.hold) room.hold = { st: publicState(room), me: new Map([...room.players.values()].map((p) => [p.pid, meState(room, p)])), hp: hostPlayers(room) };
}
function waitReveal(room) {
  clearTimeout(room.revealTimer);
  room.revealTimer = setTimeout(() => reveal(room), room.hostSockets.size ? REVEAL_WAIT[room.phase] : REVEAL_WAIT.noTv);
}
function reveal(room) {
  clearTimeout(room.revealTimer);
  if (!room.hold) return;
  room.hold = null;
  broadcastAll(room);
}

function closeMarket(room) {
  if (room.phase !== 'trade') return;
  clearTimeout(room.timer);
  clearTimeout(room.flashTimer);
  holdBack(room);
  const players = activePlayers(room);
  const classMoney = Math.max(1, players.length) * room.settings.startCash;
  const news = room.today.news;
  const macro = news.find((n) => n.kind === 'macro');
  const advM = macro?.adv ? D.ADV_MACRO.find((x) => x.id === macro.macroId) : null;
  const spec = macroSpec(macro);
  const adv = isAdv(room);
  const extras = (room.today.extra || []).filter((x) => x.fired);
  const mission = room.today.mission;
  // 미션은 장이 닫히는 순간(가격이 바뀌기 전) 기준으로 확인
  const passed = new Map(players.map((p) => [p.pid, missionOk(room, p, mission)]));

  // 1) 회사별 가격 변화
  const pv = room.plan?.preview;
  // 깜짝 속보는 오늘 뉴스가 없는 회사 중 우리 반이 돈을 가장 많이 넣은 회사에 터져요 (몰빵의 위험이 잘 보이게)
  let shockToday = null;
  if (isShockDay(room)) {
    const newsCos = new Set(news.map((n) => n.co).filter(Boolean));
    const value = (id) => players.reduce((sum, p) => sum + (p.hold[id] || 0) * room.market[id].price, 0);
    let target = cosOf(room).filter((id) => !newsCos.has(id)).sort((a, b) => value(b) - value(a))[0];
    // 초보 모드는 회사가 4곳뿐이라 뉴스가 나온 회사도 후보예요. 우리 반이 돈을 많이 넣은 회사일수록 걸리기 쉬워요(꼭 걸리는 건 아니에요).
    if (isEasy(room)) {
      let r = rnd() * cosOf(room).reduce((s, id) => s + value(id), 0);
      target = cosOf(room).find((id) => (r -= value(id)) < 0) || target;
    }
    if (target && value(target) > 0) room.plan.shock = { ...D.SHOCKS.find((x) => x.co === target), day: room.plan.shock.day };
    shockToday = room.plan.shock;
  }
  // 물가도 하루만큼 올라요
  const growth = isEasy(room) ? D.EASY.grow : inflationOf(room) + D.GROWTH_EXTRA; // 초보 모드: 물가 없이, 회사가 하루에 조금씩 자라요
  const cpiFrom = room.cpi;
  room.cpi = room.cpi * (1 + inflationOf(room) / 100);
  room.cpiHist.push(room.cpi);
  room.depGrow *= 1 + room.rate / 100;
  const cpiNow = { from: Math.round(cpiFrom), to: Math.round(room.cpi), rate: inflationOf(room), pct: Math.round((room.cpi / D.PRICE_START - 1) * 1000) / 10 };
  const changes = [];
  let popped = null; // 오늘 꺼진 거품
  let crowded = false; // 친구들이 몰린 회사가 있었는지
  const easy = isEasy(room);
  for (const c of D.COMPANIES.filter((x) => cosOf(room).includes(x.id))) {
    const m = room.market[c.id];
    const mine = news.filter((n) => n.co === c.id && n.kind !== 'bubble');
    const isPv = isPreviewDay(room) && pv.co === c.id; // 예고 날: 기대감에 미리 올라요
    const isRv = isRevealDay(room) && pv.co === c.id; // 발표 날: 예상대로면 이미 다 아는 소식이라 내려요 (선반영), 기대 이상이면 또 올라요
    const shock = shockToday && shockToday.co === c.id ? shockToday : null;
    const sk = R.riskShock[c.risk]; // 깜짝 속보의 크기도 위험도에 따라 달라요
    const mEff = m.macro;
    const exs = extras.filter((x) => x.rest[c.id] !== undefined);
    // growth: 물가만큼 회사도 조금씩 커져요. 기본 모드의 배당 회사는 번 돈을 나눠 주는 만큼 주가는 조금 천천히 올라요.
    // (심화 모드는 배당금을 준 다음 날 배당락으로 그만큼 내려요)
    const grow = growth + R.riskDrift[c.risk] - (!adv && on(room, 'div') && c.div ? (100 * c.div) / c.price / R.divEvery : 0);
    let eff = mine.reduce((s, n) => s + n.rest, 0) + exs.reduce((s, x) => s + x.rest[c.id], 0) + m.macroRest + (shock ? between(shock.eff) * sk : 0) + grow;
    const noise = gauss() * c.vol * (isRv ? 0.25 : mine.length || exs.length ? 0.45 : 0.7) * (easy ? D.EASY.noiseK : 1);
    // 친구들이 몰려 사고팔면 움직여요. 크고 안정된 회사(위험 낮음)는 잘 안 움직이고, 작고 위험한 회사는 크게 움직여요.
    // 초보 모드는 뉴스와 회사의 흔들림으로만 움직여요 (따라 사면 오르는 효과 없음)
    let crowd = easy ? 0 : clamp((m.netWon / classMoney) * CROWD_K, -CROWD_MAX, CROWD_MAX) * R.riskCrowd[c.risk] * crowdBoost(room, m);
    // 거품: 경고 뉴스가 나온 날 장 마감부터 매일 꺼질 수 있어요 (40% → 70% → 100%).
    // 친구들이 팔기 시작하면(파는 쪽이 많으면) 그날 바로 꺼져요. 먼저 판 친구는 빠져나가고, 남은 친구가 손해를 봐요.
    const bub = room.bubble[c.id];
    let pop = false;
    const deflate = false;
    if (bub && bub.day < room.day && !shock && !isRv && !isPv) {
      if (crowd <= -1.5 || rnd() < [0.4, 0.7, 1][Math.min(2, bub.tries)]) pop = true;
      else bub.tries++;
    }
    if (pop) eff += between([-25, -15]);
    if (isRv && !pv.beat) crowd = Math.min(crowd, 0); // 예상대로인 발표 날, 뒤늦게 따라 산 사람들은 가격을 올리지 못해요
    let pct = clamp(eff + noise + crowd, -LIMIT, LIMIT);
    // 개념을 배우는 날은 어제 마감과 비교해도 방향이 확실하게 (vs: 어제보다 x%가 되려면 지금 가격에서 몇 %?)
    const vs = (x) => ((m.yclose * (1 + x / 100)) / m.price - 1) * 100;
    if (isPv) pct = Math.max(pct, 1, vs(2));
    if (isRv) pct = pv.beat ? Math.max(pct, 3, vs(3)) : Math.min(pct, -2, vs(-2));
    if (shock) pct = Math.min(pct, -10 * sk, vs(-8 * sk)); // 깜짝 속보는 확실히 크게 떨어져요
    if (pop) pct = Math.min(pct, -12, vs(-12), -((m.hype || 0) + 6)); // 거품이 꺼지면 한꺼번에 무너져요 (따라 사기 열기로 오른 만큼은 모두 빠져요)
    const from = m.open;
    const to = (easy ? inLimitEasy : inLimit)(m, m.price * (1 + pct / 100));
    const realPct = ((to - from) / from) * 100; // 오늘 시작 가격 → 마감
    const dayPct = ((to - m.yclose) / m.yclose) * 100; // 어제 마감 → 오늘 마감
    const limit = dayPct >= LIMIT - 0.1 ? 'up' : dayPct <= -LIMIT + 0.1 ? 'down' : null;
    if (isPv) pv.prePct = r1(dayPct);
    // 설명 글: 문장(reasons)은 이 회사에만 해당하는 이야기만. 여러 회사에 되풀이되는 까닭은 짧은 이름표(tags)로,
    // 모두에게 해당하는 설명은 notes에 한 번만 적어요.
    const reasons = [];
    const tags = [];
    for (const n of mine) {
      if (n.kind === 'rumor') {
        tags.push({ k: 'rumor', t: n.isTrue ? '소문 → 사실' : '소문 → 거짓' });
        reasons.push(n.why);
      } else if (n.kind === 'preview') {
        tags.push({ k: 'key', t: '예고' });
        reasons.push(n.why);
      } else if (n.kind === 'reveal') {
        tags.push({ k: 'key', t: '발표' });
        reasons.push(pv.beat ? `어제 예고 때 ${plus(pv.prePct)} 올랐는데, 발표가 예상보다 더 좋아서 또 올랐어요.` : `어제 예고 때 이미 ${plus(pv.prePct)} 오른 소식이라, 발표 날에는 오히려 내렸어요.`);
      } else if (n.tag === 'mixed') {
        tags.push({ k: 'news', t: '좋은 점 + 나쁜 점' });
        reasons.push(n.why);
      } else {
        const good = n.tag === 'good';
        tags.push({ k: n.tag, t: good ? '좋은 소식' : '나쁜 소식' });
        if (n.fired) reasons.push(`⚡ "${n.follow.title.replace(/"/g, '')}" ${n.follow.body}`);
        else if (n.flip) reasons.push(`마감 무렵 새 소식! "${n.follow.title.replace(/"/g, '')}" ${n.follow.body}`);
        else {
          reasons.push(n.why);
          // 소식과 반대로 움직였으면 그 까닭을 꼭 적어요
          if (realPct > 0 !== good) {
            const end = good ? '내렸어요' : '올랐어요';
            const same = (x) => x > 0 === realPct > 0;
            reasons.push(
              easy ? `그런데 오늘은 다른 작은 일들로 주가가 더 크게 흔들려서 오히려 ${end}. 뉴스가 늘 맞는 건 아니에요.`
              : Math.abs(crowd) >= 1.5 && same(crowd) ? `그런데 친구들이 많이 ${good ? '팔아서' : '사서'} 오히려 ${end}.`
              : macro && Math.abs(mEff) >= 1.5 && same(mEff) ? `그런데 경제 뉴스의 힘이 더 커서 오히려 ${end}.`
              : `그런데 이 ${good ? '기대' : '걱정'}는 아침 가격에 이미 들어가 있어서, 장이 열린 뒤에는 오히려 ${end}.`.replace('걱정는', '걱정은')
            );
          }
        }
      }
    }
    for (const x of exs) {
      tags.unshift({ k: 'key', t: '⚡ 장중 속보' });
      const mv = x.moves?.[c.id] ?? x.rest[c.id];
      reasons.unshift(`⚡ 장중 속보 "${x.title.replace(/^속보:\s*/, '').replace(/"/g, '')}" 때문에 ${c.name} 주가가 ${mv >= 0 ? '올랐어요' : '내렸어요'}. ${x.why}`);
    }
    if (shock) {
      tags.unshift({ k: 'key', t: '⚡ 깜짝 속보' });
      reasons.unshift(`${shock.title}. ${shock.why}${c.risk <= 2 ? ' 그래도 안정된 회사라 덜 흔들렸어요.' : ''}`);
    }
    if (pop) {
      tags.unshift({ k: 'key', t: '🫧 거품 꺼짐' });
      reasons.unshift(crowd <= -1.5 ? `며칠 동안 ${plus(bub.rise)} 오른 주식을 친구들이 팔기 시작하자, 다들 따라 팔려고 했어요.` : `며칠 동안 ${plus(bub.rise)}나 올랐던 가격이 한꺼번에 무너졌어요.`);
    } else if (bub && bub.day < room.day) tags.push({ k: 'key', t: '🫧 거품 경고 중' });
    // 경제 뉴스만으로 밤사이 움직인 것은 모든 회사가 똑같으니 '경제 뉴스' 이름표 하나로 충분해요
    const onlyMacro = m.gapTags.length === 1 && m.gapTags[0] === '경제 뉴스 미리 반영' && Math.abs(mEff) >= 0.5;
    if ((Math.abs(m.gap) >= 0.5 || m.gapTags.includes('🔥 따라 사기 열기')) && !onlyMacro) tags.push({ k: 'gap', t: `🌙 밤사이 ${plus(m.gap)}${m.gapTags.length ? ` (${m.gapTags.join(', ')})` : ''}` });
    if (macro && Math.abs(mEff) >= 0.5) tags.push({ k: 'macro', t: `🌐 경제 뉴스 ${plus(mEff)}` });
    if (crowd >= 1.5) tags.push({ k: 'crowd', t: '🙋 친구들이 많이 샀어요 ↑' });
    if (crowd <= -1.5) tags.push({ k: 'crowd', t: '🙋 친구들이 많이 팔았어요 ↓' });
    if (Math.abs(crowd) >= 1.5) crowded = true;
    m.lastCrowd = crowd;
    m.price = to;
    m.history.push(to);
    m.buyStreak = m.netWon > 0 ? m.buyStreak + 1 : 0;
    let bubbleState = pop ? 'pop' : deflate ? 'deflate' : bub ? 'warn' : undefined;
    if (pop) popped = { co: c.id, bub, pct: r1(dayPct) };
    if (pop || deflate) { delete room.bubble[c.id]; m.hype = 0; }
    // 거품 생김: 심화 모드에서 3일 동안 22% 넘게 오르고, 우리 반이 이틀 넘게 계속 샀을 때
    const h = m.history;
    if (room.settings.mode === 'adv' && !bub && h.length >= 4 && m.buyStreak >= 2 && to / h[h.length - 4] - 1 >= 0.22 && room.day < room.settings.days) {
      const rise = (to / h[h.length - 4] - 1) * 100;
      room.bubble[c.id] = { day: room.day, tries: 0, start: h[h.length - 4], rise: Math.round(rise), cause: ((m.hype || 0) + Math.max(0, crowd)) / rise >= 0.4 ? 'crowd' : 'news', holders: players.filter((p) => (p.hold[c.id] || 0) > 0).map((p) => p.pid) };
      bubbleState = 'new';
    }
    changes.push({ co: c.id, from, to, pct: r1(realPct), yclose: m.yclose, gap: m.gap, dayPct: r1(dayPct), flash: m.flash || undefined, limit, crowd: Math.round(crowd * 10) / 10, reasons, tags, preview: isPv || undefined, pricedin: isRv ? pv.prePct : undefined, beat: isRv && pv.beat ? true : undefined, shock: shock ? shock.title : undefined, macro: macro ? Math.round(mEff * 10) / 10 : undefined, bubble: bubbleState });
  }
  const chg = Object.fromEntries(changes.map((c) => [c.co, c]));
  // 묶음 상품: 8개 회사 가격을 따라가요
  const em = room.market.etf;
  const eTo = etfPriceNow(room);
  chg.etf = { co: 'etf', from: em.open, to: eTo, yclose: em.yclose, pct: r1(((eTo - em.open) / em.open) * 100), dayPct: r1(((eTo - em.yclose) / em.yclose) * 100), gap: em.gap };
  em.price = eTo;
  em.history.push(eTo);
  // 배당금: 배당일에는 배당 회사가 정기 배당을, 특별 배당 뉴스가 있으면 그 회사가 더 줘요 (1주당)
  const per = {};
  if (isDivDay(room)) for (const c of D.COMPANIES) if (c.div) per[c.id] = c.div;
  for (const n of news) if (n.dividend) per[n.co] = (per[n.co] || 0) + n.dividend;
  const etfPer = COS.reduce((s, id) => s + ETF_W[id] * (per[id] || 0), 0); // 묶음 상품 1개에 담긴 주식들이 받는 배당금
  for (const [co, v] of Object.entries(per)) room.divPaid[co] = (room.divPaid[co] || 0) + v;
  if (adv && Object.keys(per).length) room.exdiv = { ...per }; // 내일 아침 배당락
  // 초보 모드: 오늘 뉴스 회사가 어제보다 올랐나, 내렸나 ("오를까? 내릴까?" 예측의 정답)
  const predCo = easy ? news.find((n) => n.kind === 'company')?.co || null : null;
  const predActual = predCo ? (chg[predCo].dayPct > 0 ? 'up' : chg[predCo].dayPct < 0 ? 'down' : 'same') : null;

  // 2) 학생별 정산 (이자, 배당금, 미션, 배지)
  for (const p of players) {
    const r = { day: room.day, before: p.dayStart, interest: 0, dividend: 0, mission: null, quiz: p.quizToday, items: [] };
    r.mission = { id: mission.id, title: mission.title, ok: passed.get(p.pid), reward: bonusOf(p, mission.reward) };
    // 이자
    if (p.deposit > 0) {
      r.interest = Math.floor((p.deposit * room.rate) / 100);
      p.deposit += r.interest;
    }
    r.cpi = cpiNow;
    // 배당금
    for (const [co, v] of Object.entries(per)) {
      const q = p.hold[co] || 0;
      if (q > 0) {
        r.dividend += q * v;
        r.items.push({ co, dividend: q * v, qty: q, per: v });
      }
    }
    if (etfPer && (p.hold.etf || 0) > 0) {
      const v = Math.round(p.hold.etf * etfPer);
      r.dividend += v;
      r.items.push({ co: 'etf', dividend: v, qty: p.hold.etf });
    }
    p.cash += r.dividend;
    r.fee = p.feeToday;
    // 주식별 손익: 밤사이 변화와 오늘 사고판 것까지 모두 (지금 값 + 판 돈 − 산 돈 − 어제 값)
    r.stocks = HOLD.filter((id) => (p.hold[id] || 0) > 0 || p.dayNet[id] !== undefined).map((id) => ({
      co: id, qty: p.hold[id] || 0, pct: chg[id].dayPct,
      diff: (p.hold[id] || 0) * chg[id].to + (p.dayNet[id] || 0) - (p.dayStartHold[id] || 0) * chg[id].yclose,
    }));
    const stockDiff = r.stocks.reduce((s, x) => s + x.diff, 0);
    const held = r.stocks.filter((x) => x.qty > 0);
    // 오늘의 투자 수익률: 퀴즈·미션 보너스는 빼고 계산해요
    const base = p.dayStart + p.dayBonus;
    const grow = base > 0 ? totalOf(room, p) / base : 1;
    r.quizBonus = p.dayBonus;
    r.hintCost = p.hint ? R.hintCost : 0;
    r.boost = p.boost;
    r.inv = r1((grow - 1) * 100);
    p.idx *= grow;
    if (r.mission.ok) {
      giveBonus(p, r.mission.reward);
      p.missionWins++;
    }
    // 초보 모드: "오를까? 내릴까?" 예측을 맞히면 보너스 (역전 찬스면 2배)
    if (predCo) {
      r.pred = { co: predCo, dir: p.pred, actual: predActual, ok: !!p.pred && p.pred === predActual, reward: 0 };
      if (r.pred.ok) {
        r.pred.reward = D.EASY.predBonus * (p.boost ? 2 : 1);
        giveBonus(p, r.pred.reward);
        p.predOk++;
      }
    }
    // 연속 보유
    for (const id of COS) p.streak[id] = (p.hold[id] || 0) > 0 ? (p.streak[id] || 0) + 1 : 0;
    r.after = totalOf(room, p);
    r.diff = r.after - r.before;
    r.bonus = r.quizBonus + (r.mission.ok ? r.mission.reward : 0) + (r.pred?.reward || 0); // 퀴즈·미션(·예측)으로 받은 돈
    r.invDiff = r.diff - r.bonus; // 투자로 번 돈 (주식·이자·배당금 − 소문 확인권 − 수수료)
    r.pct = r.before > 0 ? Math.round((r.diff / r.before) * 1000) / 10 : 0;
    // 주가 변화로만 생긴 수익률 (몰빵 vs 나눠 담기 비교용)
    r.spread = spreadOf(p);
    r.stockPct = base > 0 ? r1((stockDiff / base) * 100) : 0;
    // 다음 계산은 지금 재산에서 다시 시작해요
    p.dayStart = r.after;
    p.dayBonus = 0;
    if (isPreviewDay(room) && (p.hold[pv.co] || 0) > 0) room.plan.preHolders.push(p.pid);
    if (isRevealDay(room)) {
      const heldPreview = room.plan.preHolders.includes(p.pid);
      const holdNow = (p.hold[pv.co] || 0) > 0;
      const sold = heldPreview && p.soldToday.has(pv.co) && !holdNow;
      // 잘 읽은 학생: 예상대로면 예고 날 사서 팔았고, 기대 이상이면 장 마감 때 들고 있었어요
      r.lesson = { kind: 'pricedin', beat: pv.beat, heldPreview, sold, holdNow, good: pv.beat ? holdNow : sold };
    }
    if (popped && !r.lesson) r.lesson = { kind: 'bubble', heldWarn: popped.bub.holders.includes(p.pid), holdNow: (p.hold[popped.co] || 0) > 0 };
    if (shockToday) r.lesson = { kind: 'shock', spread: r.spread, hit: (p.hold[shockToday.co] || 0) > 0 };
    // 배지
    const nb = [];
    const give = (id) => {
      if (!p.badges.includes(id)) {
        p.badges.push(id);
        nb.push(id);
      }
    };
    if (held.some((s) => s.pct >= 15)) give('rocket');
    if (held.some((s) => chg[s.co].limit === 'up')) give('limit');
    if (COS.some((id) => p.streak[id] >= 3)) give('holder');
    if (p.quizCorrect >= 3) give('quiz3');
    if (p.deposit >= 300000) give('saver');
    if (p.lastPct < 0 && r.inv >= 5) give('comeback');
    if (p.missionWins >= 3) give('mission3');
    if (r.lesson?.kind === 'pricedin' && r.lesson.good) give('pricedin');
    if (shockToday && r.spread >= 3) give('basket');
    if (r.items.some((it) => it.co === 'etf' || CO[it.co]?.div) && isDivDay(room)) give('dividend');
    if (popped && popped.bub.holders.includes(p.pid) && !((p.hold[popped.co] || 0) > 0)) give('escape');
    if (advM && held.length && advM.tag === 'bad' && r.stockPct >= 0) give('storm');
    if (advM && held.length && advM.tag === 'good' && r.stockPct >= 5) give('surfer');
    // 소문 탐정: 오를 소문이 진짜면(내릴 소문이 거짓이면) 가지고 있고, 아니면 안 가지고 있기
    const rumor = news.find((n) => n.kind === 'rumor');
    if (p.hint && rumor) {
      const shouldHold = mean(rumor.effTrue) > 0 ? rumor.isTrue : !rumor.isTrue;
      if (shouldHold === (p.hold[rumor.co] || 0) > 0) give('detective');
    }
    p.newBadges = [...p.newBadges, ...nb];
    r.badges = [...p.newBadges];
    p.lastPct = r.inv;
    if (!p.bestDay || r.inv > p.bestDay.pct) p.bestDay = { day: room.day, pct: r.inv };
    p.history.push(r.after);
    p.dayResult = r;
  }

  // 3) 결과 요약
  const rank = ranking(room);
  // 오늘의 투자왕: 하루 투자 수익률 1·2·3등이 별을 받아요. 전체 순위가 뒤처져도 매일 새로 도전할 수 있어요.
  const stars = [];
  const byDay = [...players].sort((a, b) => b.dayResult.inv - a.dayResult.inv);
  for (const p of byDay) {
    const place = byDay.filter((x) => x.dayResult.inv > p.dayResult.inv).length;
    if (place >= STAR_FOR.length || p.dayResult.inv <= 0) break;
    p.stars += STAR_FOR[place];
    p.dayResult.star = STAR_FOR[place];
    if (p.stars >= 5 && !p.badges.includes('star5')) {
      p.badges.push('star5');
      p.dayResult.badges.push('star5');
    }
    stars.push({ name: p.name, animal: p.animal, pct: p.dayResult.inv, star: STAR_FOR[place], place: place + 1 });
  }
  // 몰빵(1개 회사) vs 나눠 담기(3개 이상): 주가 때문에 얼마나 출렁였나
  const group = (fn) => {
    const xs = players.filter(fn).map((p) => p.dayResult.stockPct);
    if (!xs.length) return null;
    return { n: xs.length, avg: r1(xs.reduce((a, b) => a + b, 0) / xs.length), worst: r1(Math.min(...xs)), best: r1(Math.max(...xs)) };
  };
  const spread = { one: group((p) => p.dayResult.spread === 1), many: group((p) => p.dayResult.spread >= 3) };
  let lesson = null;
  if (isRevealDay(room)) {
    const h = room.market[pv.co].history;
    lesson = {
      kind: 'pricedin', beat: pv.beat, co: pv.co, previewTitle: pv.title, revealTitle: pv.rv.title,
      prices: h.slice(-3), prePct: pv.prePct, pct: chg[pv.co].dayPct,
      preHolders: room.plan.preHolders.length, sold: players.filter((p) => p.dayResult.lesson?.sold).length,
    };
  }
  if (!lesson && popped) {
    const h = room.market[popped.co].history;
    const span = room.day - popped.bub.day + 4;
    lesson = {
      kind: 'bubble', co: popped.co, pct: popped.pct, rise: popped.bub.rise, cause: popped.bub.cause, warnDays: room.day - popped.bub.day,
      prices: h.slice(-span), holders: popped.bub.holders.length,
      escaped: popped.bub.holders.filter((pid) => { const p = room.players.get(pid); return p && !((p.hold[popped.co] || 0) > 0); }).length,
    };
  }
  const mInfo = macro ? D.MACRO_INFO[macro.macroId] : null;
  const mData = spec;
  if (!lesson && macro) {
    // 기본 모드의 단순한 경기·금리 뉴스(회사별 설명이 없는 것)는 흐름 그림 위주로, 나머지는 회사마다 얼마나 움직였는지 막대로 보여 줘요
    const simple = !advM && !spec.by;
    lesson = {
      kind: 'macro', simple, id: mData.id, topic: (advM && mInfo.adv) || mInfo.topic, flow: (advM && mInfo.advFlow) || mInfo.flow, tag: mData.tag, title: macro.title, why: mData.why, point: mData.point, say: mData.say, rate: macro.rate || null, infl: macro.infl || null, clock: !!macro.clock,
      items: simple ? [] : D.COMPANIES.map((c) => ({ co: c.id, risk: c.risk, macro: chg[c.id].macro, pct: chg[c.id].dayPct, why: spec.byWhy?.[c.id] || null })),
    };
  }
  if (shockToday) lesson = { kind: 'shock', co: shockToday.co, title: shockToday.title, why: shockToday.why, pct: chg[shockToday.co].pct, spread };
  // 모두에게 해당하는 설명은 여기에 한 번만. 같은 설명은 처음 두 번만 길게 나와요.
  const notes = [];
  const note = (k, t, d, max = 99) => {
    room.told[k] = (room.told[k] || 0) + 1;
    if (room.told[k] <= max) notes.push({ k, t, d });
  };
  if (macro && lesson?.kind !== 'macro') {
    note('macro', `🌐 ${macro.title}`, mData.point);
    for (const c of changes) if (spec.byWhy?.[c.co]) c.reasons.push(spec.byWhy[c.co]);
  }
  if (Object.keys(per).length) {
    const regular = isDivDay(room);
    note('div', regular ? '🎁 오늘은 배당일이었어요' : '🎁 특별 배당금', regular ? (adv ? '배당 회사의 주주들이 1주당 배당금을 받았어요. 회사의 돈이 주주에게 나간 만큼, 내일 아침 주가는 배당금만큼 내려서 시작해요(배당락).' : '배당 회사의 주주들이 1주당 배당금을 받았어요. 배당이 없는 성장 회사는 번 돈을 다시 연구에 써서 회사를 키워요.') : '회사가 정기 배당과 따로 배당금을 더 나눠 줬어요.');
    const learn = (k) => !room.learned.some((x) => x.topic === D.LEARNED[k].topic) && room.learned.push({ day: room.day, ...D.LEARNED[k] });
    if (regular) learn('dividend');
    if (regular && adv) learn('exdiv');
  }
  if (extras.length) note('flash', '⚡ 장중 속보', '장 중간에 나온 새 소식은 아침 뉴스만 봐서는 알 수 없어요. 속보가 나오자마자 일부가 움직이고, 나머지는 장 마감 때 움직여요.', 2);
  if (changes.some((c) => Math.abs(c.gap) >= 0.5)) note('gap', '🌙 밤사이 가격이 달라진 까닭', '뉴스를 먼저 본 사람들이 장이 열리기 전에 미리 사고팔아요. 그래서 아침 가격에는 소식이 벌써 들어가 있어요(선반영).', 2);
  if (crowded) note('crowd', '🙋 친구들이 몰리면', '많이 사면 오르고, 많이 팔면 내려요. 하지만 몰려서 움직인 만큼은 다음 날 아침 제자리로 돌아와요.', 2);
  // 이번 판에서 배운 경제 지식 모으기
  const learnt = !lesson ? null : lesson.kind === 'macro' ? { topic: lesson.topic, say: lesson.say.replace('💬 ', '') } : D.LEARNED[lesson.kind === 'pricedin' && lesson.beat ? 'beat' : lesson.kind];
  if (learnt && !room.learned.some((x) => x.say === learnt.say)) room.learned.push({ day: room.day, ...learnt });
  room.result = {
    day: room.day,
    changes,
    notes,
    cpi: cpiNow,
    rumors: news.filter((n) => n.kind === 'rumor').map((n) => ({ co: n.co, title: n.title, isTrue: n.isTrue })),
    dividends: Object.entries(per).map(([co, v]) => ({ co, per: v })),
    divDay: isDivDay(room),
    etf: on(room, 'etf') ? chg.etf : null,
    stars,
    missionWins: players.filter((p) => p.dayResult.mission.ok).length,
    up: changes.filter((c) => c.pct > 0).length,
    down: changes.filter((c) => c.pct < 0).length,
    top: rank.slice(0, 5).map((r) => topRow(r, room)),
    beat: beatCount(room, rank),
    spread,
    lesson,
    // 초보 모드: 우리 반의 예측 (몇 명이 오른다/내린다고 했고, 몇 명이 맞혔나)
    pred: predCo ? { co: predCo, actual: predActual, up: players.filter((p) => p.pred === 'up').length, down: players.filter((p) => p.pred === 'down').length, ok: players.filter((p) => p.dayResult.pred?.ok).length } : null,
    practice: room.practice || undefined,
  };
  room.phase = 'result';
  room.endsAt = 0;
  waitReveal(room);
  broadcastAll(room);
}
// 순위표 한 줄. inv: 투자 수익률(보너스 빼고), bonus: 퀴즈·미션으로 받은 돈
const topRow = (r, room) => ({ name: r.p.name, animal: r.p.animal, total: r.total, pct: r.pct, rank: r.rank, stars: r.p.stars, inv: invPctOf(room, r.p, r.total), bonus: r.p.bonus || 0 });
const cpiPctOf = (room) => (room.cpi / D.PRICE_START - 1) * 100;
const beatCount = (room, rank) => rank.filter((r) => invPctOf(room, r.p, r.total) > cpiPctOf(room)).length; // 지금 물가를 이기는 친구 수

function missionOk(room, p, m) {
  const total = totalOf(room, p);
  switch (m.id) {
    case 'diversify':
      return spreadOf(p) >= 3;
    case 'deposit':
      return p.deposit >= 100000;
    case 'newco':
      return p.boughtNewToday;
    case 'hold':
      return HOLD.some((id) => (p.dayStartHold[id] || 0) > 0 && !p.soldToday.has(id) && (p.hold[id] || 0) > 0);
    case 'balance':
      return holdsAny(p) && COS.every((id) => (p.hold[id] || 0) * room.market[id].price <= total * 0.5);
    case 'lowrisk':
      return COS.some((id) => CO[id].risk === 1 && (p.hold[id] || 0) > 0);
    case 'mixrisk':
      return COS.some((id) => CO[id].risk === 1 && (p.hold[id] || 0) > 0) && COS.some((id) => CO[id].risk >= 3 && (p.hold[id] || 0) > 0);
    case 'cash':
      return holdsAny(p) && p.cash > total * 0.1;
    case 'divhold':
      return COS.some((id) => CO[id].div && (p.hold[id] || 0) > 0) || (p.hold.etf || 0) > 0;
    case 'etf':
      return (p.hold.etf || 0) > 0;
    case 'calm':
      return p.dayTrades >= 1 && p.dayTrades <= 3;
    case 'nonews':
      return COS.some((id) => (p.hold[id] || 0) > 0 && !room.today.news.some((n) => n.co === id)) || (p.hold.etf || 0) > 0;
    case 'profit':
      return p.profitToday;
    case 'quizwin':
      return !!p.quizToday?.correct;
    default:
      return false;
  }
}

// 투자 수익률: 퀴즈·미션 보너스(와 거기에 붙은 이자)는 빼고, 투자(주식·예금·배당)로만 불린 비율
function invPctOf(room, p, total = totalOf(room, p)) {
  const base = p.dayStart + p.dayBonus;
  return (p.idx * (base > 0 ? total / base : 1) - 1) * 100;
}
function inflationOf(room) {
  return room.infl;
}
function cpiState(room) {
  const adv = room.settings.mode === 'adv';
  // plan: 대기실에서 보여 줄 평균 속도 (심화는 경제 시계에 따라 날마다 달라요)
  return { plan: adv ? { rate: D.CLOCK_AVG, text: '1~2%' } : { rate: D.INFLATION, text: `${D.INFLATION}%` }, start: D.PRICE_START, now: Math.round(room.cpi), pct: Math.round((room.cpi / D.PRICE_START - 1) * 1000) / 10, rate: inflationOf(room), hist: room.cpiHist.map((v) => Math.round(v)) };
}
function finishGame(room) {
  clearTimeout(room.timer);
  clearTimeout(room.flashTimer);
  holdBack(room); // 시상식이 끝날 때까지 학생 화면은 그대로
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
  add('star', '별 수집왕', '오늘의 투자왕 별을 가장 많이 모은 사람', best((p) => p.stars, 0), (v) => `⭐ ${v}개`);
  add('day', '하루 최고 수익상', '하루 동안 가장 크게 불린 사람', best((p) => (p.bestDay ? p.bestDay.pct : -Infinity), 0), (v) => `+${v.toFixed(1)}%`);
  add('quiz', '주식 박사상', '퀴즈를 가장 많이 맞힌 사람', best((p) => p.quizCorrect, 0), (v) => `${v}문제`);
  add('mission', '미션 달인상', '미션을 가장 많이 성공한 사람', best((p) => p.missionWins, 0), (v) => `${v}번`);
  add('spread', '분산 투자상', '가장 많은 회사의 주주가 되어 본 사람', best((p) => p.maxSpread, 2), (v) => `${v}개 회사`);
  add('saver', '저축왕', '예금을 가장 많이 모은 사람', best((p) => p.deposit, 0), (v) => won(v));
  add('badge', '배지 수집왕', '배지를 가장 많이 모은 사람', best((p) => p.badges.length, 1), (v) => `${v}개`);
  if (isEasy(room)) add('pred', '예측왕', '"오를까? 내릴까?"를 가장 많이 맞힌 사람', best((p) => p.predOk, 0), (v) => `${v}번`);
  // 물가를 이겼나요? (수익률 > 물가 상승률)
  const cpiPct = (room.cpi / D.PRICE_START - 1) * 100;
  const depositOnly = (room.depGrow - 1) * 100;
  for (const r of rank) r.inv = invPctOf(room, r.p, r.total);
  if (!isEasy(room)) for (const r of rank) if (r.inv > cpiPct && !r.p.badges.includes('cpi')) r.p.badges.push('cpi'); // 초보 모드에는 물가 이기기가 없어요
  room.final = {
    cpi: isEasy(room) ? null : { ...cpiState(room), pct: cpiPct, depositOnly, beat: rank.filter((r) => r.inv > cpiPct).length }, // 초보 모드는 물가 겨루기가 없어요
    podium: rank.slice(0, 3).map((r) => topRow(r, room)),
    learned: room.clock?.log.length > 1 ? [...room.learned, { day: room.day, ...D.LEARNED.clock }] : room.learned,
    list: rank.map((r) => ({ name: r.p.name, animal: r.p.animal, total: r.total, pct: r.pct, rank: r.rank, tie: r.tie, stars: r.p.stars, inv: r.inv, bonus: r.p.bonus || 0, beat: r.inv > cpiPct })),
    awards,
    played: room.result ? room.result.day : 0, // 장이 끝까지 열린 날 수
    avgPct: rank.length ? rank.reduce((s, r) => s + r.inv, 0) / rank.length : 0, // 투자 수익률 평균 (보너스 빼고)
    // pct: 주가 변화 + 받은 배당금까지 (1주를 처음부터 끝까지 가지고 있었다면)
    companies: D.COMPANIES.filter((c) => cosOf(room).includes(c.id)).map((c) => ({ co: c.id, from: room.market[c.id].history[0], to: room.market[c.id].price, div: room.divPaid[c.id] || 0, pricePct: ((room.market[c.id].price - startPrice(room, c)) / startPrice(room, c)) * 100, pct: ((room.market[c.id].price + (room.divPaid[c.id] || 0) - startPrice(room, c)) / startPrice(room, c)) * 100 })),
    fee: on(room, 'fee') ? { total: room.feeTotal, rate: R.fee } : null,
  };
  {
    const more = [room.etfUsed && 'etf', room.feeTotal > 0 && 'fee'].filter(Boolean).map((k) => ({ day: room.day, ...D.LEARNED[k] }));
    room.final.learned = [...room.final.learned, ...more];
  }
  // 만약에 실험: 첫날 100만 원을 한 회사에 몰빵했다면? 6곳에 똑같이 나눠 담았다면?
  const cps = room.final.companies.map((c) => c.pct);
  room.final.whatif = { split: cps.reduce((a, b) => a + b, 0) / cps.length, best: Math.max(...cps), worst: Math.min(...cps) };
  room.phase = 'final';
  waitReveal(room);
  broadcastAll(room);
}

// 사고팔기 (학생 거래와 모의 게임이 같은 규칙을 써요)
function trade(room, me, co, side, n) {
  const m = room.market[co];
  const cost = n * m.price;
  const fee = feeOf(room, cost); // 심화 모드: 사고팔 때마다 수수료
  // 친구들이 사고판 돈: 묶음 상품은 담긴 8개 회사에 똑같이 나눠서 들어가요
  const flow = (won) => {
    if (co === 'etf') for (const id of COS) room.market[id].netWon += won / COS.length;
    else m.netWon += won;
  };
  const give = (id) => {
    if (me.badges.includes(id)) return;
    me.badges.push(id);
    me.newBadges.push(id);
  };
  if (side === 'buy') {
    if (cost + fee > me.cash) return { ok: false, error: `현금이 부족해요. (필요 ${won(cost + fee)}${fee ? ' · 수수료 포함' : ''}, 가진 현금 ${won(me.cash)})` };
    if (!me.ever.has(co)) me.boughtNewToday = true;
    me.ever.add(co);
    if (co === 'etf') room.etfUsed = true;
    me.cash -= cost + fee;
    me.hold[co] = (me.hold[co] || 0) + n;
    me.cost[co] = (me.cost[co] || 0) + cost;
    me.dayNet[co] = (me.dayNet[co] || 0) - cost;
    flow(cost);
    m.buyQty += n;
    me.maxSpread = Math.max(me.maxSpread, heldCount(me));
    give('first');
    if (heldCount(me) >= 5) give('spread5');
  } else if (side === 'sell') {
    const have = me.hold[co] || 0;
    if (n > have) return { ok: false, error: `가진 주식이 ${have}주뿐이에요.` };
    const avg = me.cost[co] / have;
    if (m.price > avg) me.profitToday = true;
    me.cash += cost - fee;
    me.hold[co] = have - n;
    me.cost[co] = Math.max(0, me.cost[co] - avg * n);
    if (!me.hold[co]) {
      delete me.hold[co];
      delete me.cost[co];
    }
    me.dayNet[co] = (me.dayNet[co] || 0) + cost;
    me.soldToday.add(co);
    flow(-cost);
    m.sellQty += n;
  } else return { ok: false };
  me.trades++;
  me.dayTrades++;
  me.feePaid += fee;
  me.feeToday += fee;
  room.feeTotal += fee;
  return { ok: true, side, co, qty: n, price: m.price, fee };
}
function buyHint(room, me) {
  const n = room.today.news.find((x) => x.kind === 'rumor');
  if (!n) return { ok: false, error: '오늘은 소문이 없어요.' };
  if (me.hint) return { ok: false, error: '오늘은 이미 알아봤어요.' };
  if (me.cash < R.hintCost) return { ok: false, error: `현금이 ${won(R.hintCost)} 있어야 해요.` };
  me.cash -= R.hintCost;
  me.hint = { co: n.co, strong: n.hint.strong, text: n.hint.text };
  return { ok: true, ...me.hint };
}

function pushFeed(room, item) {
  room.feed.push({ ...item, t: Date.now(), id: randId(4) });
  if (room.feed.length > FEED_KEEP) room.feed.splice(0, room.feed.length - FEED_KEEP);
}

// ───────────────────────── 보내는 정보 ─────────────────────────
function publicState(room) {
  const players = activePlayers(room);
  const showTruth = room.phase === 'result' || room.phase === 'final';
  const live = room.phase === 'trade';
  const t = room.today;
  const rank = ranking(room);
  return {
    code: room.code,
    phase: room.phase,
    revealed: true, // 발표 전에는 false (viewState)
    day: room.day,
    days: room.settings.days,
    boostDay: boostDay(room),
    tradeSec: room.settings.tradeSec,
    startCash: room.settings.startCash,
    remain: remainMs(room),
    paused: room.paused,
    depositRate: room.rate,
    rateLog: room.rateLog, // 금리가 바뀐 기록
    cpi: cpiState(room),
    clock: room.clock && { i: room.clock.i, moved: room.day > 1 && room.clock.log.at(-1).day === room.day, log: room.clock.log, cells: D.CLOCK },
    mode: room.settings.mode,
    quizBonus: QUIZ_BONUS,
    companies: D.COMPANIES.filter((c) => cosOf(room).includes(c.id)).map((c) => {
      const m = room.market[c.id];
      return {
        id: c.id, name: c.name, sector: c.sector, color: c.color, risk: c.risk, riskLabel: D.RISK_LABEL[c.risk], about: c.about,
        price: m.price, prev: m.prev, history: live ? [...m.history, m.price] : m.history,
        gap: live ? m.gap : 0, gapWhy: live ? m.gapWhy : [], flash: live ? m.flash : null,
        holders: players.filter((p) => (p.hold[c.id] || 0) > 0).length,
        bubble: !!room.bubble?.[c.id],
        buyQty: m.buyQty, sellQty: m.sellQty,
        pressure: isEasy(room) ? 0 : clamp((m.netWon / (Math.max(1, players.length) * room.settings.startCash)) * CROWD_K, -CROWD_MAX, CROWD_MAX) * R.riskCrowd[c.risk] * crowdBoost(room, m),
        div: c.div, // 정기 배당금 (0이면 성장 회사)
      };
    }),
    etf: on(room, 'etf') ? etfState(room, players, live) : null,
    fee: on(room, 'fee') ? R.fee : 0,
    on: features(room), // 이번 판에 쓰는 기능
    divDay: isDivDay(room), // 오늘이 배당일
    nextDiv: nextDivDay(room), // 다음 배당일 (게임 안에 없으면 null)
    divDays: !on(room, 'div') ? [] : Array.from({ length: Math.floor(room.settings.days / R.divEvery) }, (_, i) => (i + 1) * R.divEvery), // 이번 판의 배당일
    news: t
      ? t.news.map((n) => ({ id: n.id, kind: n.kind, co: n.co, tag: room.settings.mode === 'adv' && !showTruth && (n.kind === 'company' || n.kind === 'macro') ? 'hidden' : n.tag, title: n.title, body: n.body, think: n.think, key: keyTopic(n), rate: n.rate || undefined, infl: n.infl || undefined, clock: n.clock || undefined, dividend: n.dividend || 0, isTrue: showTruth ? n.isTrue : undefined }))
      : [],
    flashes: t ? t.fired : [], // 오늘 나온 장중 속보
    hintCost: R.hintCost,
    predBonus: D.EASY.predBonus,
    quiz: t ? { q: t.quiz.q, choices: t.quiz.choices, answered: t.answered, correct: t.correct, answer: showTruth ? t.quiz.answer : undefined } : null,
    mission: t ? t.mission : null,
    // 초보 모드: 오늘 뉴스 회사가 "오를까? 내릴까?" 우리 반 예측 수 (TV에 보여 줘요)
    pred: t && isEasy(room) ? { co: t.news.find((n) => n.kind === 'company')?.co || null, up: players.filter((p) => p.pred === 'up').length, down: players.filter((p) => p.pred === 'down').length } : null,
    practice: room.practice, // 연습 날 (끝나면 처음으로 돌아가요)
    feed: room.feed,
    playerCount: players.length,
    online: players.filter((p) => p.socketId).length,
    players: players.map((p) => ({ name: p.name, animal: p.animal, online: !!p.socketId })),
    top: rank.slice(0, 5).map((r) => topRow(r, room)),
    beat: beatCount(room, rank),
    result: room.result,
    final: room.final,
    badges: D.BADGES,
  };
}
// 묶음 상품도 회사 카드처럼 보여 줘요 (위험도 대신 '8개 회사 묶음')
function etfState(room, players, live) {
  const m = room.market.etf;
  return {
    id: 'etf', etf: true, name: D.ETF.name, sector: D.ETF.sector, color: D.ETF.color, risk: 0, riskLabel: '나눠 담기', about: D.ETF.about,
    price: m.price, prev: m.prev, history: live ? [...m.history, m.price] : m.history,
    gap: live ? m.gap : 0, gapWhy: [], flash: null,
    holders: players.filter((p) => (p.hold.etf || 0) > 0).length,
    bubble: false, buyQty: m.buyQty, sellQty: m.sellQty, pressure: 0,
    div: Math.round(COS.reduce((s, id) => s + ETF_W[id] * CO[id].div, 0)),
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
    avg: Object.fromEntries(HOLD.filter((id) => p.hold[id] > 0).map((id) => [id, Math.round(p.cost[id] / p.hold[id])])),
    feePaid: p.feePaid || 0,
    total: me ? me.total : totalOf(room, p),
    pct: me ? me.pct : 0,
    bonus: p.bonus || 0,
    invWon: (me ? me.total : totalOf(room, p)) - room.settings.startCash - (p.bonus || 0), // 투자로 번 돈
    invPct: invPctOf(room, p, me ? me.total : totalOf(room, p)),
    rank: me ? me.rank : 0,
    tie: !!me?.tie,
    of: rank.length,
    stars: p.stars,
    boost: p.boost,
    hint: p.hint,
    quiz: p.quizToday,
    quizCorrect: p.quizCorrect,
    pred: p.pred, // 초보 모드: 오늘의 예측
    predOk: p.predOk || 0,
    missionWins: p.missionWins,
    missionNow: room.today && (room.phase === 'news' || room.phase === 'trade') ? missionOk(room, p, room.today.mission) : null,
    badges: p.badges,
    newBadges: p.newBadges,
    history: p.history,
    dayResult: p.dayResult,
    ever: [...p.ever],
  };
}
// 발표 전에는 '마감 직전' 화면을 보내요. TV에는 발표할 결과만 얹어서 보내고, 학생에게는 결과를 아예 보내지 않아요.
function viewState(room, tv = false) {
  if (!room.hold) return publicState(room);
  return { ...room.hold.st, phase: room.phase, revealed: false, remain: 0, paused: false, result: tv ? room.result : null, final: tv ? room.final : null };
}
function sendMe(room, p) {
  if (p.socketId) io.to(p.socketId).emit('me', room.hold?.me.get(p.pid) || meState(room, p));
}
function hostPlayers(room) {
  if (room.hold) return room.hold.hp.filter((x) => room.players.has(x.pid));
  return ranking(room).map((r) => ({ pid: r.p.pid, name: r.p.name, animal: r.p.animal, online: !!r.p.socketId, total: r.total, pct: r.pct, rank: r.rank, trades: r.p.trades }));
}
function broadcastAll(room) {
  clearTimeout(room.bcast);
  room.bcast = null;
  room.lastActive = Date.now();
  io.to(`room:${room.code}`).except([...room.hostSockets]).emit('state', viewState(room));
  for (const p of room.players.values()) sendMe(room, p);
  for (const sid of room.hostSockets) {
    io.to(sid).emit('state', viewState(room, true));
    io.to(sid).emit('host:players', hostPlayers(room));
  }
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
    socket.emit('state', viewState(room, true));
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
    if ((s.mode === 'easy' || s.mode === 'basic' || s.mode === 'adv') && room.phase === 'lobby' && s.mode !== room.settings.mode) {
      const wasEasy = isEasy(room);
      room.settings.mode = s.mode;
      room.settings.on = {}; // 모드를 바꾸면 기능도 그 모드의 기본값으로
      // 초보 모드는 5일·3분으로 시작해요 (선생님이 바꿀 수 있어요). 초보에서 나오면 7일·2분으로
      if (isEasy(room)) Object.assign(room.settings, { days: D.EASY.days, tradeSec: D.EASY.tradeSec });
      else if (wasEasy) Object.assign(room.settings, { days: 7, tradeSec: 120 });
      resetGame(room); // 회사와 처음 주가가 모드마다 달라요
    }
    // 기능 켜기/끄기 (대기실에서만)
    if (s.on && typeof s.on === 'object' && room.phase === 'lobby') for (const k of FEATURES) if (typeof s.on[k] === 'boolean') room.settings.on[k] = s.on[k];
    if (startCash !== null && room.phase === 'lobby') {
      room.settings.startCash = startCash;
      for (const p of room.players.values()) resetPlayer(room, p);
    }
    broadcastAll(room);
    ack({ ok: true });
  });
  // 진행 버튼 하나로 다음 단계로
  // 화면이 본 단계(phase, day)를 같이 보내요. 이미 넘어간 단계에서 온 두 번째 신호는 무시해요.
  socket.on('host:next', (x, ack) => {
    ack = safeAck(ack);
    const room = hostRoom();
    if (!room) return ack({ ok: false });
    if (x?.phase && (x.phase !== room.phase || x.day !== room.day)) return ack({ ok: false, stale: true });
    if (room.hold) return ack({ ok: false, error: '발표가 끝나면 넘어갈 수 있어요.' });
    if (room.phase === 'lobby') {
      if (!room.players.size) return ack({ ok: false, error: '아직 들어온 학생이 없어요.' });
      startDay(room);
    } else if (room.phase === 'news') openMarket(room);
    else if (room.phase === 'trade') closeMarket(room);
    else if (room.phase === 'result') {
      if (room.practice) endPractice(room);
      else if (room.day >= room.settings.days) finishGame(room);
      else startDay(room);
    }
    ack({ ok: true });
  });
  // 연습 날: 하루를 해 본 뒤 모두 처음 돈으로 돌아가서 진짜 게임을 시작해요
  socket.on('host:practice', (x, ack) => {
    ack = safeAck(ack);
    const room = hostRoom();
    if (!room || room.phase !== 'lobby') return ack({ ok: false });
    if (!room.players.size) return ack({ ok: false, error: '아직 들어온 학생이 없어요.' });
    room.practice = true;
    startDay(room);
    ack({ ok: true });
  });
  // TV의 주가 발표(시상식)가 끝났다는 신호 → 학생 화면에도 결과를 보여 줘요
  socket.on('host:revealed', (x, ack) => {
    ack = safeAck(ack);
    const room = hostRoom();
    if (!room || x?.phase !== room.phase || x?.day !== room.day) return ack({ ok: false });
    reveal(room);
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
      socket.emit('state', viewState(room));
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

  socket.on('trade', ({ co, side, qty, price } = {}, ack) => {
    ack = safeAck(ack);
    const { room, me } = ctx();
    if (!room) return ack({ ok: false, error: '연결이 끊겼어요. 새로 고침해 주세요.' });
    if (room.phase !== 'trade') return ack({ ok: false, error: '지금은 장이 닫혀 있어요. 장이 열리면 사고팔 수 있어요.' });
    if (!(CO[co] && cosOf(room).includes(co)) && !(co === 'etf' && on(room, 'etf'))) return ack({ ok: false, error: '없는 회사예요.' });
    const n = intIn(qty, 1, 100000);
    if (!n) return ack({ ok: false, error: '몇 주인지 정해 주세요.' });
    // 속보로 방금 가격이 바뀌었는데 옛날 가격을 보고 눌렀다면 한 번 더 확인하게 해요
    if (price !== undefined && price !== room.market[co].price) return ack({ ok: false, error: '방금 가격이 바뀌었어요! 새 가격을 보고 다시 눌러 주세요.' });
    const had = me.badges.length;
    const r = trade(room, me, co, side, n);
    if (!r.ok) return ack(r);
    for (const b of me.badges.slice(had)) socket.emit('badge', b);
    pushFeed(room, { name: me.name, animal: me.animal, co, side, qty: n });
    ack(r);
    sendMe(room, me);
    broadcastSoon(room);
  });
  // 소문 확인권: 1만 원을 내고 출처를 알아봐요 (하루 한 번)
  socket.on('hint', (_x, ack) => {
    ack = safeAck(ack);
    const { room, me } = ctx();
    if (!room || !room.today || (room.phase !== 'news' && room.phase !== 'trade')) return ack({ ok: false, error: '지금은 쓸 수 없어요.' });
    if (!on(room, 'hint')) return ack({ ok: false, error: '이번 판에는 소문 확인권이 없어요.' });
    const r = buyHint(room, me);
    ack(r);
    if (r.ok) sendMe(room, me);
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

  // 초보 모드: 오늘 뉴스가 나온 회사의 주가가 장 마감 때 "오를까? 내릴까?" (장이 닫힐 때까지 바꿀 수 있어요)
  socket.on('predict', ({ dir } = {}, ack) => {
    ack = safeAck(ack);
    const { room, me } = ctx();
    if (!room || !room.today) return ack({ ok: false, error: '연결이 끊겼어요. 새로 고침해 주세요.' });
    if (!isEasy(room)) return ack({ ok: false });
    if (room.phase !== 'news' && room.phase !== 'trade') return ack({ ok: false, error: '예측 시간이 끝났어요.' });
    if (dir !== 'up' && dir !== 'down') return ack({ ok: false });
    me.pred = dir;
    ack({ ok: true, dir });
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
      giveBonus(me, bonusOf(me, QUIZ_BONUS));
    }
    ack({ ok: true, correct, answer: q.answer, tip: q.tip, bonus: correct ? bonusOf(me, QUIZ_BONUS) : 0 });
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
      clearTimeout(room.flashTimer);
      clearTimeout(room.revealTimer);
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
