// 효과음과 배경음
// - public/sfx 폴더의 Kenney 효과음(CC0)을 먼저 쓰고, 파일이 없으면 Web Audio로 직접 만든 소리를 써요.
// - 효과음 이름: tap join buy sell open close news up down limitup dayend win correct wrong tick bonus badge error crash coin drum
// - 배경음: 장이 열린 동안 통통 튀는 시장 음악, 마감 10초 전부터 빨라져요.
window.SFX = (() => {
  let ctx = null;
  let master = null;
  let mode = 'all'; // all | sfx | off
  try {
    mode = localStorage.getItem('si-sound') || 'all';
  } catch {}
  if (!['all', 'sfx', 'off'].includes(mode)) mode = 'all';
  const files = {};

  function ensure() {
    if (ctx) return ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0.75;
    master.connect(ctx.destination);
    loadFiles();
    return ctx;
  }
  const unlock = () => {
    const c = ensure();
    if (c && c.state === 'suspended') c.resume();
  };
  for (const ev of ['pointerdown', 'keydown', 'touchstart']) document.addEventListener(ev, unlock, { passive: true });

  async function loadFiles() {
    try {
      const list = await (await fetch('/sfx/list.json')).json();
      for (const f of list) {
        const name = f.replace(/\.(ogg|mp3|wav)$/i, '');
        fetch(`/sfx/${encodeURIComponent(f)}`)
          .then((r) => r.arrayBuffer())
          .then((b) => ctx.decodeAudioData(b))
          .then((buf) => (files[name] = buf))
          .catch(() => {});
      }
    } catch {}
  }

  function tone(freq, dur, { type = 'sine', vol = 0.3, at = 0, slide = 0, attack = 0.005, dest } = {}) {
    const t = ctx.currentTime + at;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, freq * slide), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(dest || master);
    o.start(t);
    o.stop(t + dur + 0.05);
  }
  let noiseBuf = null;
  function noise(dur, { vol = 0.2, at = 0, freq = 2000, q = 1, type = 'bandpass', sweep = 0, dest } = {}) {
    if (!noiseBuf) {
      noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    const t = ctx.currentTime + at;
    const s = ctx.createBufferSource();
    s.buffer = noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t);
    if (sweep) f.frequency.exponentialRampToValueAtTime(freq * sweep, t + dur);
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f).connect(g).connect(dest || master);
    s.start(t);
    s.stop(t + dur + 0.05);
  }
  const arp = (notes, step, opt) => notes.forEach((f, i) => tone(f, opt.dur || 0.2, { ...opt, at: (opt.at || 0) + i * step }));

  // 파일이 없을 때 쓰는 소리 (그리고 파일과 함께 겹쳐 쓰는 소리)
  const SYNTH = {
    tap: () => tone(720, 0.06, { type: 'triangle', vol: 0.12 }),
    join: () => arp([523, 784], 0.09, { type: 'triangle', vol: 0.18 }),
    buy: () => {
      tone(1568, 0.08, { type: 'square', vol: 0.06 });
      tone(2093, 0.3, { type: 'triangle', vol: 0.14, at: 0.07 });
    },
    sell: () => arp([1047, 784], 0.08, { type: 'triangle', vol: 0.14 }),
    coin: () => {
      tone(1976, 0.07, { type: 'square', vol: 0.05 });
      tone(2637, 0.25, { type: 'square', vol: 0.05, at: 0.06 });
    },
    open: () => [0, 0.35, 0.7].forEach((at) => tone(988, 0.9, { vol: 0.22, at })),
    close: () => {
      tone(659, 1.2, { vol: 0.25 });
      tone(494, 1.6, { vol: 0.22, at: 0.45 });
    },
    news: () => noise(0.4, { vol: 0.2, freq: 900, sweep: 4, q: 1.5 }),
    up: () => arp([523, 659, 784, 1047], 0.06, { type: 'triangle', vol: 0.14 }),
    down: () => arp([523, 415, 330], 0.09, { type: 'sine', vol: 0.18, dur: 0.3 }),
    limitup: () => {
      noise(0.8, { vol: 0.15, freq: 400, sweep: 10, q: 1 });
      arp([523, 659, 784, 1047, 1319, 1568], 0.07, { type: 'square', vol: 0.06, at: 0.3 });
    },
    crash: () => tone(330, 1.1, { type: 'sawtooth', vol: 0.12, slide: 0.35 }),
    dayend: () => arp([784, 988, 1175, 1568], 0.1, { type: 'triangle', vol: 0.14, dur: 0.4 }),
    win: () => {
      arp([523, 659, 784, 1047], 0.12, { type: 'square', vol: 0.06, dur: 0.25 });
      tone(1047, 1.2, { type: 'triangle', vol: 0.18, at: 0.5 });
    },
    correct: () => arp([880, 1319], 0.1, { type: 'triangle', vol: 0.18, dur: 0.3 }),
    wrong: () => tone(196, 0.4, { type: 'square', vol: 0.1, slide: 0.8 }),
    tick: () => noise(0.03, { vol: 0.35, freq: 3200, q: 4 }),
    bonus: () => arp([1047, 1319, 1568, 2093], 0.05, { type: 'triangle', vol: 0.14 }),
    badge: () => arp([784, 1047, 1319, 1568, 2093], 0.07, { type: 'square', vol: 0.06, dur: 0.3 }),
    error: () => tone(220, 0.25, { type: 'square', vol: 0.1 }),
    drum: () => {
      for (let i = 0; i < 18; i++) noise(0.06, { vol: 0.12 + i * 0.012, freq: 180, q: 0.8, at: i * 0.07, type: 'lowpass' });
    },
    whoosh: () => noise(0.35, { vol: 0.16, freq: 500, sweep: 6, q: 0.8 }),
  };

  function playFile(name, vol = 1) {
    const s = ctx.createBufferSource();
    s.buffer = files[name];
    const g = ctx.createGain();
    g.gain.value = vol;
    s.connect(g).connect(master);
    s.start();
  }
  function play(name, vol = 1) {
    if (mode === 'off' || !ensure() || ctx.state !== 'running') return;
    if (files[name]) return playFile(name, vol);
    SYNTH[name] && SYNTH[name]();
  }

  // ── 시장 배경음: 통통 튀는 베이스 + 하이햇. 마감이 다가오면 빨라지고 높아짐 ──
  const bgm = { on: false, timer: null, step: 0, urgency: 0, out: null };
  const BASS = [131, 0, 196, 0, 165, 0, 196, 175, 147, 0, 220, 0, 175, 0, 220, 196];
  const MELO = [523, 0, 0, 659, 0, 784, 0, 0, 587, 0, 0, 698, 0, 880, 0, 784];
  function beat() {
    if (!bgm.on || mode !== 'all' || !ctx || ctx.state !== 'running') return;
    const i = bgm.step++ % 16;
    const up = bgm.urgency > 0.6 ? 2 : 1;
    if (BASS[i]) tone(BASS[i] * up, 0.18, { type: 'triangle', vol: 0.11, dest: bgm.out });
    if (MELO[i] && bgm.step % 32 < 16) tone(MELO[i] * up, 0.12, { type: 'square', vol: 0.025, dest: bgm.out });
    noise(0.03, { vol: i % 4 === 2 ? 0.08 : 0.035, freq: 7000, q: 1, type: 'highpass', dest: bgm.out });
    if (i % 8 === 0) tone(70, 0.12, { vol: 0.25, slide: 0.5, dest: bgm.out });
    const bpm = 112 + 70 * bgm.urgency;
    bgm.timer = setTimeout(beat, 60000 / bpm / 2);
  }
  /** on: 장이 열렸는지, urgency 0~1 (마감 직전일수록 1) */
  function setBgm(on, urgency = 0) {
    bgm.urgency = Math.max(0, Math.min(1, urgency));
    on = on && mode === 'all' && !!ensure() && ctx.state === 'running';
    if (on && !bgm.out) {
      bgm.out = ctx.createGain();
      bgm.out.gain.value = 0.8;
      bgm.out.connect(master);
    }
    if (on && !bgm.on) {
      bgm.on = true;
      beat();
    } else if (!on && bgm.on) {
      bgm.on = false;
      clearTimeout(bgm.timer);
    }
  }

  function cycle() {
    mode = mode === 'all' ? 'sfx' : mode === 'sfx' ? 'off' : 'all';
    try {
      localStorage.setItem('si-sound', mode);
    } catch {}
    if (mode !== 'all') setBgm(false);
    return mode;
  }

  return {
    play,
    setBgm,
    cycle,
    get mode() {
      return mode;
    },
  };
})();
