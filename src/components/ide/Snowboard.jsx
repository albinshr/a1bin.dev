import { useEffect, useRef, useState } from "react";
import {
  cleanName,
  loadBest,
  postScore,
  riderName,
  saveBest,
  saveName,
  shareScore,
} from "./scores.js";
import { trackEvent } from "../../lib/metrics.js";
import { SITE } from "../../content/site.js";
import {
  drawTutorial,
  freshTutorial,
  tutorialForced,
  tutorialSafe,
  tutorialWanted,
  updateTutorial,
} from "./snowboardTutorial.js";

// ASCII-flavored snowboard on canvas. Hold SPACE — or press the snow —
// to drop into the downhill and build speed; release to float off the
// crest. In the air, two quick taps throw a backflip. Restart is the
// on-screen button only — a stray tap or a held
// space can't eat a run. The scene is drawn as vectors so it reads as a
// game; the sky specks, pines and HUD stay literal Mononoki text, and
// a dot-matrix overlay keeps the terminal texture. Land on a downslope
// transition for a "perfect slide" — flat landings bounce, upslope
// landings kill your speed, and rotated landings slap you back up.
// Endless — a run ends on a head hit, a stall, or a night landing. The
// sun sets as you ride: 15 seconds of daylight banked and never
// more — the buffer is the mistake budget. Ringed-dot tokens buy
// +1s; clean downslope slides pay a small bonus plus a slice of
// the flight it took to land. Perfect play refills toward 15s but
// can't hoard, rough landings and missed tokens bleed it, and at
// zero the next touchdown ends it — the last flight glides out.
// Tokens hang on jump arcs: daylight is earned by launching high
// at speed. Two quick airborne taps throw a backflip — +2s and a
// speed kick for it, planing on lighter gravity. Touches deep into the turn
// slap speed away and pop the rider back up; only a head hit slams.
// Three chained perfect slides start fever — faster ceiling, bright
// trail, speed lines and a HUD timer. Clouds are rare high-air +1s
// targets. Every run rolls a fresh seed. Hills steepen with distance.

const LEAD = 13; // rider's distance from the left edge, world units
const VIEW_W = 52; // world units visible across the canvas
const VIEW_H = 26; // world units of vertical range

// hills steepen with distance — a run has its own difficulty curve.
// ter is the run's terrain roll from fresh(): the first DIVERGE
// meters ride the shared foothills, then each octave's amplitude,
// frequency and phase blend toward the run's own params over FADE —
// every start stays learnable, no two mountains match
const DIVERGE = 300; // meters of shared terrain before runs split
const FADE = 600; // meters until the run's own params are fully in
const TER_BASE = {
  amp: [5.2, 3.0, 1.5],
  frq: [0.072, 0.027, 0.13],
  ph: [0, 1.7, 4.2],
  steep: 0.001, // distance-steepening rate
};
// each octave drifts inside a band, then amplitudes rescale to a
// slope budget — Σ amp·freq pinned near the original 0.65, so no
// seed draws flat plains or sheer walls and the landing bands keep
// the same difficulty envelope run to run
const rollTer = (seed) => {
  const r = (k) => hash(seed + k * 101) / 4294967296;
  const ter = {
    amp: [4.2 + r(1) * 2.4, 2.0 + r(2) * 2.0, 0.9 + r(3) * 1.7],
    frq: [0.05 + r(4) * 0.045, 0.018 + r(5) * 0.022, 0.08 + r(6) * 0.1],
    ph: TER_BASE.ph.map((p, i) => p + r(7 + i) * Math.PI * 2),
    steep: 0.0012 + r(10) * 0.001,
  };
  const k = ter.amp.reduce((s, a, i) => s + a * ter.frq[i], 0);
  const m = k > 0.8 ? 0.8 / k : k < 0.5 ? 0.5 / k : 1;
  if (m !== 1) ter.amp = ter.amp.map((a) => a * m);
  return ter;
};
const baseHill = (x, ter) => {
  const b = Math.min(1, Math.max(0, (x - DIVERGE) / FADE));
  const mix = (r, base) => base + (r - base) * b;
  let y = 0;
  for (let i = 0; i < 3; i++)
    y +=
      mix(ter.amp[i], TER_BASE.amp[i]) *
      Math.sin(
        x * mix(ter.frq[i], TER_BASE.frq[i]) + mix(ter.ph[i], TER_BASE.ph[i])
      );
  return (1 + Math.min(1, Math.max(0, x)) * mix(ter.steep, TER_BASE.steep)) * y;
};

// tutorial terrain — one clean sinusoidal rhythm for the opening hills.
// The normal noise octaves make fine expert terrain, but they also make
// noisy micro-hops; this wave keeps the first lesson large and readable.
const TUTOR_AMP = 4.5;
const TUTOR_LEN = 72; // m crest-to-crest — valleys every half wavelength
const TUTOR_PHASE = 0.65; // starts just past a crest, already descending
const TUTOR_BLEND_IN = 12;
const TUTOR_HOLD_OUT = 180;
const TUTOR_BLEND_OUT = 30;
const tutorWave = (u, lift) =>
  lift + TUTOR_AMP * Math.cos((u * Math.PI * 2) / TUTOR_LEN + TUTOR_PHASE);
const smooth01 = (t) => {
  const q = Math.min(1, Math.max(0, t));
  return q * q * (3 - 2 * q);
};
const hill = (x, ter) => {
  const raw = baseHill(x, ter);
  if (ter.tutStart == null) return raw;
  const u = x - ter.tutStart;
  if (u < -TUTOR_BLEND_IN || u > TUTOR_HOLD_OUT + TUTOR_BLEND_OUT) return raw;
  const shaped = tutorWave(u, ter.tutLift);
  if (u < 0) {
    const m = smooth01((u + TUTOR_BLEND_IN) / TUTOR_BLEND_IN);
    return raw * (1 - m) + shaped * m;
  }
  if (u < TUTOR_HOLD_OUT) return shaped;
  const m = smooth01((u - TUTOR_HOLD_OUT) / TUTOR_BLEND_OUT);
  return shaped * (1 - m) + raw * m;
};
const slope = (x, ter) => (hill(x + 0.4, ter) - hill(x - 0.4, ter)) / 0.8;
// the run starts just past the first crest — the lift drops you on
// the roll, not the flat top, so the run opens already descending
const startFor = (ter) => {
  let crest = 0;
  for (let x = 0.5; x < 200; x += 0.25)
    if (slope(x - 0.5, ter) > 0 && slope(x + 0.5, ter) <= 0) {
      crest = x;
      break;
    }
  for (let x = crest; x < crest + 30; x += 0.25)
    if (slope(x, ter) < -0.2) return x;
  return crest;
};

const G_FLOAT = 16; // released — floaty, hangs in the air
const G_GLIDE = 12; // spinning — only slightly lighter than normal flight
const G_DIVE = 70; // held — drops hard
const PUSH = 50; // slope → speed coupling on the snow
const PITCH_MAX = 1.15; // rad — the board's steepest pitch; diving past it throws the flip
const SPIN_RAMP = 7; // wound up — spin rate climbs fast
const SPIN_MAX = 15; // rad/s — quick but readable backflip rotation
const SPIN_FALL = -8; // fall speed a fast spin planes toward
const SPIN_OUT = 36; // released — the spin glides back to zero
const SPIN_GLIDE = 4; // rad/s — this much spin planes on lighter gravity
const TAP_MAX = 0.22; // s — a press longer than this is a hold, not a tap
const DOUBLE_TAP = 0.42; // s between quick airborne taps for a backflip
const FLIP_OK = 0.9; // rad off-level — past this a touch is a rotated slap
const SLIDE_AIR = 0.7; // seconds aloft before a downslope landing counts
// rider extremities in world units — while spinning the head swings
// below the board; the head touching snow is a slam, a board tip or
// an arm is still a landing
const HEAD_R = 1.4; // head tip above the board
const TIP_R = 0.9; // board tip reach
const V_MIN = 18; // glide floor — unheld rides never drop under this
const V_MAX = 55;
const RUN_LEN = 15; // seconds before the first nightfall
const INTRO = 0.55; // lift ride before the run starts

// scoped game audio — only combo/fever feedback, not a full soundscape.
// The context is unlocked by the same first press that drives the game.
const SOUND_KEY = "snowboard.sound";
let actx = null;
const soundWanted = () => {
  try {
    return localStorage.getItem(SOUND_KEY) !== "off";
  } catch {
    return true;
  }
};
const storeSound = (on) => {
  try {
    localStorage.setItem(SOUND_KEY, on ? "on" : "off");
  } catch {}
};
const unlockAudio = () => {
  if (!soundWanted()) return null;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    actx ??= new AC();
    if (actx.state === "suspended") void actx.resume();
    return actx;
  } catch {
    return null;
  }
};
const tone = (freq, dur = 0.08, type = "square", volume = 0.025, delay = 0, endFreq = null) => {
  const ac = unlockAudio();
  if (!ac) return;
  const t0 = ac.currentTime + delay;
  const osc = ac.createOscillator();
  const gain = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, t0 + dur);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(volume, t0 + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(gain);
  gain.connect(ac.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
  osc.onended = () => {
    osc.disconnect();
    gain.disconnect();
  };
};
const playPerfect = (combo) => {
  // the third perfect is covered by the fever arpeggio in the same step
  if (combo !== 3)
    tone(340 + Math.min(combo, 8) * 55, 0.075, "square", 0.022);
};
const playFever = () => {
  tone(392, 0.09, "square", 0.024);
  tone(523, 0.1, "square", 0.026, 0.045);
  tone(784, 0.13, "square", 0.028, 0.09);
};
const playFlip = () => {
  // low punch plus a rising major chime — impact first, sparkle after
  tone(190, 0.11, "sine", 0.045, 0, 75);
  tone(392, 0.055, "triangle", 0.024, 0.015);
  tone(587, 0.07, "triangle", 0.027, 0.06);
  tone(784, 0.1, "triangle", 0.03, 0.105);
  tone(1568, 0.15, "sine", 0.017, 0.15, 2093);
};

const fresh = (tutorial = false) => {
  const seed = (Math.random() * 0xffffffff) >>> 0;
  const ter = rollTer(seed);
  const start = startFor(ter);
  if (tutorial) {
    ter.tutLift =
      baseHill(start, ter) - TUTOR_AMP * Math.cos(TUTOR_PHASE);
    ter.tutStart = start;
  }
  return {
    seed,
    ter,
    start,
    x: start,
    y: hill(start, ter),
    vy: tutorial ? slope(start, ter) * 20 : 0,
    vx: 20,
    cam: hill(start, ter),
    ground: true,
    held: false,
    combo: 0, // consecutive perfect slides
    feverT: 0, // seconds in the current fever chain — zero means inactive
    feverFlash: 0, // border pulse left after entering fever
    trail: [], // fading fever breadcrumbs in world coordinates
    air: 0, // st.t at launch — hangtime refunds land on a clean slide
    spin: 0, // board rotation this flight, rad — negative is a backflip
    spinV: 0, // rad/s — ramps while held, glides out on release
    backflip: false, // double-tap trick is committed — finishes without holding
    pressT: -Infinity, // real time of the current input press
    lastTap: -Infinity, // real time of the last quick airborne tap release
    lastTapAir: false,
    flips: 0, // full backflips banked this flight — each pays +2s
    flipId: 0, // monotone id so the tutorial can consume each payout once
    lastFlip: null, // latest banked backflip {id}
    stoked: 0, // hands-up celebration left after a banked turn, sec
    hitstop: 0, // brief freeze on a banked turn — the punch
    boost: 0, // seconds of flip-landing speed burst left
    fx: null, // floating feedback label {x, y, t, text, kind}
    intro: INTRO, // riding the lift in — the clock hasn't started
    t: 0, // seconds ridden — night falls at dayLen
    dayLen: RUN_LEN, // sun pickups buy more daylight
    collected: new Set(), // grabbed sun tokens
    clouded: new Set(), // clouds already touched this run
    death: null, // head hit, stall, or night landing
    crashed: false, // rider lies flat on the snow
    over: false,
    recorded: false, // best already saved for this run
    naming: false, // typing a rider name on the over screen
    nameBuf: "",
    tut: tutorial ? freshTutorial() : null,
  };
};

const hash = (n) => {
  // imul keeps the low 32 exact — plain * overflows 2^53 — and >>>
  // is required: a signed >> 13 sign-extends and the XOR clears the
  // top bit, halving the range (phases never passed PI)
  n = Math.imul(n, 2654435761) >>> 0;
  return (n ^ (n >>> 13)) >>> 0;
};

// placement (tokens, pines, specks) re-keys on the run seed from the
// first meter — the foothills stay shared, the dressing never is
const placeHash = (n, seed) => hash(n ^ seed);

// sun tokens thin out with distance until a plateau — from ~1km on
// the spacing holds, so a run that keeps speed and keeps grabbing
// tokens stays ahead of the sun. Miss a stretch and you ride in the
// dark. The pacing rolls with the seed inside bands that keep
// daylight income fair.
const sunGap = (n, seed) => {
  const h = hash(seed ^ 0x5eed);
  const base = 20 + (h % 9); // first gaps: every 20–28 candidacies
  const per = 48 + ((h >>> 4) % 17); // thins one step every 48–64 m
  const cap = 33 + ((h >>> 9) % 8); // plateau: every 33–40
  return Math.min(cap, Math.round((base + Math.floor(Math.max(0, n) / per)) / 1.25));
};
// a token at world x — candidacy is hashed per meter, and a
// candidate survives only with clear air behind it. The lookback
// runs on candidates, not survivors, so clumps collapse to their
// first member instead of flapping.
const TOKEN_MIN = 9; // meters of clear snow before a token may spawn
const isToken = (n, seed) => {
  if (placeHash(n, seed) % sunGap(n, seed) !== 0) return false;
  for (let k = n - TOKEN_MIN; k < n; k++)
    if (placeHash(k, seed) % sunGap(k, seed) === 0) return false;
  return true;
};
// token height at world x, or null where none belongs. Terrain
// decides the hang: flat and downhill ground caps a token at
// helmet level — pickable on the ride-through — while rising
// ground is a launch, and there the token may sit on the jump arc,
// capped at hop height. A rare few stay at boot level as a
// breadcrumb for runs still building speed.
const tokenY = (n, h, ter) => {
  if ((h >>> 7) % 10 === 0) return hill(n, ter) + 0.7 + ((h >>> 4) % 3) * 0.5;
  // knee-to-head jitter — some skim the boot, some need a hop
  const band = hill(n, ter) + 0.6 + ((h >>> 5) % 21) / 10;
  if (slope(n, ter) <= 0.2) return band;
  let y = -Infinity;
  for (let x0 = n - 16; x0 < n - 3; x0++) {
    const v = 55;
    const vy0 = Math.min(Math.max(0, slope(x0 - 0.6, ter)) * v * 1.25, 28);
    const t = (n - x0) / v;
    y = Math.max(y, hill(x0, ter) + vy0 * t - 0.5 * G_FLOAT * t * t);
  }
  return y > band + 0.6 ? Math.min(y, hill(n, ter) + 5) : band;
};

// clouds sit high enough that only committed launches can touch them.
// They are sparse — a bonus target, not a second token economy.
const CLOUD_RATE = 97; // candidacy: about one meter in ninety-seven
const CLOUD_MIN = 44; // meters between surviving clouds
const cloudCandidate = (n, seed) => placeHash(n, seed) % CLOUD_RATE === 0;
const isCloud = (n, seed) => {
  if (n < 80 || isToken(n, seed) || !cloudCandidate(n, seed)) return false;
  for (let k = n - CLOUD_MIN; k < n; k++)
    if (cloudCandidate(k, seed)) return false;
  return true;
};
const cloudY = (n, h, ter) => hill(n, ter) + 8 + ((h >>> 5) % 45) / 10;
const cloudW = (h) => 3.8 + ((h >>> 9) % 3) * 0.8;

function step(st, dt) {
  if (st.intro > 0) {
    st.intro -= dt;
    return;
  }
  // a banked turn stops the world for a beat so the payout lands
  if (st.hitstop > 0) {
    st.hitstop -= dt;
    return;
  }
  st.t += dt;
  st.x += st.vx * dt;
  const forgiving = tutorialSafe(st);
  // a live flip payout keeps floating up the rider — lesser pops can't clobber it
  const say = (fx) => {
    if (st.fx?.kind !== "flip") st.fx = fx;
  };
  const s = slope(st.x, st.ter);
  const g =
    Math.abs(st.spinV) > SPIN_GLIDE
      ? G_GLIDE
      : st.held && st.spin === 0
        ? G_DIVE
        : G_FLOAT;
  if (st.ground) {
    const y2 = hill(st.x, st.ter);
    // launch when the ballistic arc stays above the new ground —
    // i.e. the hill curved away under the board. The tutorial pins the
    // board through hold-cued descents so noise in the opening hills
    // can't throw accidental hops before the player learns the rhythm.
    const launching = st.y + st.vy * dt - 0.5 * g * dt * dt > y2;
    const pinned = forgiving && st.tut?.cue === "hold";
    if (launching && !pinned) {
      st.ground = false;
      st.air = st.t; // hangtime clock starts at launch
      st.spin = 0;
      st.spinV = 0;
      st.backflip = false;
      st.pressT = -Infinity;
      st.lastTap = -Infinity;
      st.lastTapAir = false;
      st.flips = 0; // spin state starts fresh each flight
      st.stoked = 0;
      // lip kick — a sharp crest throws extra height, like a real kicker
      st.vy = Math.min(st.vy * 1.25, 28);
      st.vy -= g * dt;
      st.y += st.vy * dt;
    } else {
      st.y = y2;
      st.vy = s * st.vx;
      // held doubles the downhill pump — the committed tuck — while
      // the release only gets the loose pump
      if (s < 0) st.vx += -s * PUSH * (st.held ? 2 : 1) * dt;
      // climbs invert the input: released edges glide over the rise,
      // held edges bite and plow snow. Holding through an uphill face
      // bleeds speed as hard as holding down a descent builds it
      else st.vx += -s * PUSH * (st.held ? (forgiving ? 0.7 : 2) : 0.5) * dt;
      // the glide pull only rescues a released ride — held and already
      // slow, no assist is left: a climb stalls the run outright
      // instead of pinning it mid-slope
      if (!st.held || st.vx > V_MIN || forgiving) st.vx += (18 - st.vx) * 0.5 * dt;
    }
  } else {
    st.vy -= g * dt;
    // rotation catches a little air — the tuck bleeds fall speed, but
    // not enough to float the trick for free
    if (Math.abs(st.spinV) > SPIN_GLIDE)
      st.vy += (SPIN_FALL - st.vy) * Math.min(1, 10 * dt);
    st.y += st.vy * dt;
    // The only trick is the double-tap backflip. Once thrown it stays
    // committed even after release; holding the button otherwise just dives.
    if (st.backflip) {
      if (st.spinV > -SPIN_MAX * 0.68) st.spinV = -SPIN_MAX * 0.68;
      st.spinV += (-SPIN_MAX - st.spinV) * Math.min(1, SPIN_RAMP * dt);
    } else {
      st.spinV += (0 - st.spinV) * Math.min(1, SPIN_OUT * dt);
      // release swings the board to the nearest level — bail before
      // halfway and the turn unwinds flat; commit past it and the
      // roll carries through to the payout
      const level =
        Math.abs(st.spin) < Math.PI ? 0 : Math.sign(st.spin) * Math.PI * 2;
      const rest = level - st.spin;
      st.spin += Math.abs(rest) < 0.2 ? rest : rest * Math.min(1, SPIN_OUT * 0.6 * dt);
    }
    st.spin += st.spinV * dt;
    if (st.spin <= -Math.PI * 2) {
      st.flips += 1; // count them — enough air chains into the next
      const pay = 2;
      st.flipId += 1;
      st.lastFlip = { id: st.flipId };
      st.spin = 0;
      st.spinV = 0;
      st.backflip = false;
      // Backflips are the only trick: quick to input, expensive to mistime.
      st.dayLen = Math.min(st.dayLen + pay, st.t + RUN_LEN);
      st.stoked = 0.8; // hands up — the flip paid out
      st.hitstop = 0.12; // freeze a beat so the payout lands
      playFlip();
      st.fx = {
        x: st.x,
        y: st.y,
        t: 0,
        text: `+${pay}s`,
        kind: "flip",
        stick: true,
      };
    }
    const y2 = hill(st.x, st.ter);
    // body angle off the slope — spinning swings the head below the
    // board. The only lethal touchdown is the head itself hitting snow.
    // Rotated board and limb touches slap speed away instead.
    const tilt =
      st.spin +
      Math.max(-PITCH_MAX, Math.min(PITCH_MAX, -Math.atan2(st.vy, st.vx))) +
      Math.atan(s);
    const headLow = -HEAD_R * Math.cos(tilt); // head-tip reach below the board
    const boardTip =
      TIP_R * Math.abs(Math.sin(tilt)) + 0.1 * Math.cos(tilt);
    const limbHit = headLow > boardTip && st.y - headLow <= y2;
    if (limbHit || st.y <= y2) {
      st.spinV *= 0.5; // contact eats half the rate, not the turn
      const s2 = slope(st.x, st.ter);
      // board angle off the slope — a rotated touch is a slap, the
      // rest is the usual landing math
      const off = tilt - Math.round(tilt / (Math.PI * 2)) * Math.PI * 2;
      if (limbHit) {
        // head-first is the one lethal impact. Anything shallower is
        // survivable: slap, bounce, or ride.
        if (forgiving) {
          // tutorial opening — lethal inputs become recoverable slaps
          st.combo = 0;
          st.y = Math.max(st.y, y2 + 0.2);
          st.vy = 7;
          st.vx *= 0.9;
          st.spin = 0;
          st.spinV = 0;
          st.backflip = false;
          say({ x: st.x, y: st.y, t: 0, text: "sketchy", kind: "bad" });
        } else {
          st.ground = true;
          st.crashed = true;
          st.death = "head-first slam";
          st.over = true;
          st.y = y2;
          say({ x: st.x, y: st.y, t: 0, text: "slam!", kind: "bad" });
        }
      } else if (Math.abs(off) > FLIP_OK) {
        // rotated contact — popped back up still turning. Each slap
        // bleeds speed; if the ride later becomes too slow, the normal stall wins.
        st.combo = 0;
        st.y = Math.max(st.y, y2 + 0.2); // eject above the surface
        st.vy = 7;
        st.vx *= 0.9;
        say({ x: st.x, y: st.y, t: 0, text: "sketchy", kind: "bad" });
      } else if (s2 < -0.28) {
        st.ground = true;
        st.y = y2;
        st.vy = s2 * st.vx;
        st.combo += 1;
        playPerfect(st.combo);
        st.vx += -s2 * 9 + Math.min(6, 2 + st.combo);
        // daylight income only lands after a real flight — hops still
        // kick and combo, but riding the terrain's own little bumps
        // never buys time, so coasting a run out doesn't pay
        if (st.t - st.air > SLIDE_AIR) {
          // a small slide bonus (doubled in fever) plus a slice of
          // the flight it took to arrive. The bank caps at the
          // starting 15s — income is only worth what mistakes spent.
          st.dayLen = Math.min(
            st.dayLen + (st.combo >= 3 ? 0.2 : 0.1) + (st.t - st.air) * 0.1,
            st.t + RUN_LEN
          );
        }
        say({
          x: st.x,
          y: st.y,
          t: 0,
          text: st.combo > 1 ? `perfect x${st.combo}` : "perfect!",
          kind: "good",
        });
      } else if (s2 > 0.28) {
        // upslope — even a hard face-plant is not lethal unless the
        // head itself hit above. The hill scrubs speed; too slow stalls.
        st.ground = true;
        st.y = y2;
        st.combo = 0;
        st.vx += -s2 * 9;
        say({ x: st.x, y: st.y, t: 0, text: "rough", kind: "bad" });
        st.vy = s2 * st.vx;
      } else if (st.vy < -7) {
        // flat landing with real impact — bounce instead of sliding
        st.combo = 0;
        st.vy = 5;
        st.vx *= 0.94;
        say({ x: st.x, y: st.y, t: 0, text: "bounce", kind: "bad" });
      } else {
        st.ground = true;
        st.y = y2;
        st.vy = s2 * st.vx;
        st.combo = 0;
      }
      // riding out banked flips starts a speed boost — longer the
      // more rotations you brought down with you
      if (st.ground && !st.crashed && st.flips > 0) {
        st.boost = 2 + st.flips;
        st.flips = 0;
      }
    }
  }
  // time tokens — strung along jump arcs and the snow; the rider's
  // body has to touch one. Each buys a second of daylight, capped
  // by the 15s buffer like everything else.
  const pn = Math.round(st.x);
  const h = placeHash(pn, st.seed);
  if (isToken(pn, st.seed) && !st.collected.has(pn)) {
    const py = tokenY(pn, h, st.ter);
    if (py != null && (st.x - pn) ** 2 + (st.y + 1.2 - py) ** 2 < 1.7) {
      st.collected.add(pn);
      st.dayLen = Math.min(st.dayLen + 1, st.t + RUN_LEN);
      say({ x: pn, y: py, t: 0, text: "+1s", kind: "time" });
    }
  }
  // cloud touch — rare high-air target. The small lift makes the reward
  // physical, while the daylight payout stays inside the same 15s cap.
  if (!st.ground) {
    // Scan centers across the cloud's whole width — a fast frame can
    // jump past the single meter Math.round(x) would otherwise test.
    for (let cn = Math.floor(st.x - 5.5); cn <= Math.ceil(st.x + 5.5); cn++) {
      const ch = placeHash(cn, st.seed);
      if (!isCloud(cn, st.seed) || st.clouded.has(cn)) continue;
      const cy = cloudY(cn, ch, st.ter);
      const cw = cloudW(ch);
      const dx = (st.x - cn) / cw;
      const dy = (st.y + 1.2 - cy) / 1.8;
      if (dx * dx + dy * dy < 1) {
        st.clouded.add(cn);
        st.dayLen = Math.min(st.dayLen + 1, st.t + RUN_LEN);
        st.vy += 2.4;
        say({ x: cn, y: cy, t: 0, text: "cloud +1s", kind: "cloud" });
        break;
      }
    }
  }
  if (st.fx && (st.fx.t += dt) > 0.9) st.fx = null;
  if (st.stoked > 0) st.stoked -= dt; // hands come back down
  // flip-landing boost — a few seconds of free acceleration and a
  // higher ceiling while it burns
  if (st.boost > 0) {
    st.boost -= dt;
    st.vx += 25 * dt;
  }
  // fever — chained slides unlock a higher top speed. The state gets
  // its own clock, flash and world-space trail so it reads as a mode,
  // not as a hidden stat tweak.
  for (const p of st.trail) p.ttl -= dt;
  st.trail = st.trail.filter((p) => p.ttl > 0);
  if (st.combo >= 3 && !st.over) {
    if (st.feverT === 0) {
      st.feverFlash = 0.55;
      st.hitstop = Math.max(st.hitstop, 0.08);
      playFever();
    }
    st.feverT += dt;
    st.trail.push({ x: st.x, y: st.y, ttl: 0.48 });
    if (st.trail.length > 34) st.trail.splice(0, st.trail.length - 34);
  } else {
    st.feverT = 0;
  }
  if (st.feverFlash > 0) st.feverFlash -= dt;
  const vmax =
    (st.combo >= 3 ? V_MAX + 8 : V_MAX) + (st.boost > 0 ? 15 : 0);
  // carving can pull speed under the glide floor — that's the stall.
  // Release before it hits zero and the snow hands the glide back.
  const vmin = st.ground && st.held ? (forgiving ? 8 : 0) : V_MIN;
  st.vx = Math.min(vmax, Math.max(vmin, st.vx));
  if (!forgiving && st.ground && st.vx <= 0.3 && !st.over) {
    st.vx = 0;
    st.death = "stalled out";
    st.over = true;
  }
  // out of time — past dayLen, the next touchdown ends the run. Riders
  // still in the air get the rest of the flight for free distance.
  if (st.t >= st.dayLen && st.ground && !st.over) {
    st.death = "out of time";
    st.over = true;
  }
  st.cam += (st.y - st.cam) * Math.min(1, 8 * dt);
  updateTutorial(st, dt, slope);
}

const FONT = '"Mononoki", monospace';
const TOUCH = window.matchMedia?.("(pointer: coarse)").matches;

// the sky sun — circle + 8 rays. Pickups are drawn by drawToken so the
// two never get confused.
function drawSun(ctx, x, y, r) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.stroke();
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(x + Math.cos(a) * (r + 2), y + Math.sin(a) * (r + 2));
    ctx.lineTo(x + Math.cos(a) * (r + 5), y + Math.sin(a) * (r + 5));
    ctx.stroke();
  }
}

// a time token — ringed dot, reads like a coin. Each is worth +1s.
function drawToken(ctx, x, y) {
  ctx.beginPath();
  ctx.arc(x, y, 4, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x, y, 1.6, 0, Math.PI * 2);
  ctx.fill();
}

// high-air bonus target — a simple vector cloud, wide enough to read
// through the dot-matrix overlay without becoming a second sun token.
function drawCloud(ctx, x, y, w) {
  const h = w * 0.32;
  ctx.beginPath();
  ctx.moveTo(x - w * 0.48, y + h * 0.25);
  ctx.bezierCurveTo(
    x - w * 0.55,
    y - h * 0.15,
    x - w * 0.28,
    y - h * 0.4,
    x - w * 0.14,
    y - h * 0.25
  );
  ctx.bezierCurveTo(
    x - w * 0.05,
    y - h * 0.65,
    x + w * 0.3,
    y - h * 0.55,
    x + w * 0.32,
    y - h * 0.18
  );
  ctx.bezierCurveTo(
    x + w * 0.52,
    y - h * 0.2,
    x + w * 0.58,
    y + h * 0.05,
    x + w * 0.44,
    y + h * 0.25
  );
  ctx.closePath();
  ctx.stroke();
}

function draw(ctx, st, C, W, H, best) {
  const sx = W / VIEW_W;
  const sy = H / VIEW_H;
  // rider parks high on screen — the slope below stays in view on big air
  const anchorY = H * 0.45;
  const camX = st.x - LEAD;
  const ty = (h) => anchorY - (h - st.cam) * sy;
  ctx.clearRect(0, 0, W, H);

  // sun — sinks toward the horizon as daylight runs out; a token can
  // pull it back up
  const day = Math.min(1, st.t / st.dayLen);
  ctx.strokeStyle = C.accent2;
  ctx.lineWidth = 2;
  drawSun(ctx, W * 0.82, 30 + day * anchorY * 0.7, 7);

  // sky specks — faint ' and . drifting at half speed. Small and plain
  // on purpose: nothing in the sky should read as a pickup.
  ctx.fillStyle = C.noise;
  ctx.font = `10px ${FONT}`;
  const n0 = Math.floor(camX * 0.5);
  for (let n = n0; n < n0 + VIEW_W * 2 + 4; n++) {
    const h = placeHash(n, st.seed);
    if (h % (17 + (hash(st.seed ^ 0x5ec) % 13)) !== 0) continue;
    ctx.fillText(h % 2 ? "'" : ".", (n - camX * 0.5) * sx, 10 + ((h >>> 5) % Math.round(anchorY * 0.5)));
  }

  // fever speed lines — fixed screen-space streaks, stronger with speed.
  if (st.combo >= 3 && !st.over) {
    ctx.save();
    ctx.strokeStyle = C.accent;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.14 + Math.min(0.18, st.vx / 240);
    const span = W + 120;
    for (let i = 0; i < 12; i++) {
      const lx = W + 50 - ((st.t * (170 + st.vx * 4) + i * 97) % span);
      const ly = 18 + ((hash(i * 7919) >>> 4) % Math.max(40, H * 0.72));
      const len = 7 + (hash(i * 131) % 15);
      ctx.beginPath();
      ctx.moveTo(lx, ly);
      ctx.lineTo(lx + len, ly);
      ctx.stroke();
    }
    ctx.restore();
  }

  // main slope — filled snow body + bright surface line
  ctx.beginPath();
  ctx.moveTo(0, H);
  for (let p = 0; p <= W; p += 2) ctx.lineTo(p, ty(hill(camX + p / sx, st.ter)));
  ctx.lineTo(W, H);
  ctx.closePath();
  ctx.fillStyle = C.raise;
  ctx.fill();
  ctx.beginPath();
  for (let p = 0; p <= W; p += 2) {
    const y = ty(hill(camX + p / sx, st.ter));
    p === 0 ? ctx.moveTo(p, y) : ctx.lineTo(p, y);
  }
  ctx.strokeStyle = C.ink;
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // pines planted on the slope — landmarks sell the speed
  ctx.fillStyle = C.dim;
  ctx.font = `11px ${FONT}`;
  ctx.textAlign = "center";
  for (let n = Math.floor(camX); n < camX + VIEW_W + 4; n++) {
    // density rolls with the seed — one run's glade is the next's forest
    if (placeHash(n, st.seed) % (40 + (hash(st.seed ^ 0x51e) % 25)) !== 0) continue;
    const tx = (n - camX) * sx;
    const gy = ty(hill(n, st.ter));
    if (gy < 30 || gy > H - 8) continue;
    ctx.fillText("/\\", tx, gy - 24);
    ctx.fillText("/||\\", tx, gy - 14);
    ctx.fillText("||", tx, gy - 5);
  }

  // distance flags — a milestone planted on the slope every 200 m
  ctx.fillStyle = C.noise;
  for (let n = Math.ceil((camX - st.start) / 200) * 200 + st.start; n <= camX + VIEW_W; n += 200) {
    if (n <= st.start) continue;
    const tx = (n - camX) * sx;
    const gy = ty(hill(n, st.ter));
    if (gy < 44 || gy > H - 8) continue;
    ctx.fillText("|", tx, gy - 6);
    ctx.fillText(`${n - st.start}m`, tx, gy - 32);
  }

  // fever trail — world-space breadcrumbs behind the rider. They fade
  // out even after the chain breaks, so the mode leaves a visible wake.
  if (st.trail.length) {
    ctx.save();
    ctx.fillStyle = C.accent;
    for (const p of st.trail) {
      const a = Math.max(0, p.ttl / 0.48);
      ctx.globalAlpha = a * 0.44;
      ctx.beginPath();
      ctx.arc((p.x - camX) * sx, ty(p.y), 1.2 + a * 2.1, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // rider — snowboarder + board, rotated with the slope / flight path.
  // The intro rides a lift chair in from the upper left first.
  const px = LEAD * sx;
  const py = ty(st.y);
  const intro = st.intro > 0 ? 1 - st.intro / INTRO : 1;
  if (st.intro > 0) {
    // unload point just above the start knoll
    const ux = px - 4;
    const uy = py - 34;
    // cable rising to the unload bullwheel
    ctx.strokeStyle = C.dim;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(-20, uy + 36);
    ctx.lineTo(ux + 24, uy - 6);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(ux + 24, uy - 6, 4, 0, Math.PI * 2);
    ctx.stroke();
    // chair rides the cable in, then keeps past the wheel once the
    // rider hopped off
    const q = Math.min(1.35, intro / 0.8);
    const cx = -20 + q * (ux + 44);
    const cy = uy + 36 - q * 42;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx, cy + 7);
    ctx.moveTo(cx - 5, cy + 13);
    ctx.lineTo(cx + 6, cy + 13);
    ctx.lineTo(cx + 6, cy + 7);
    ctx.stroke();
    if (intro < 0.8) {
      // seated rider — hunched forward, board dangling
      ctx.strokeStyle = C.accent;
      ctx.fillStyle = C.accent;
      ctx.beginPath();
      ctx.arc(cx - 1, cy + 4.5, 2.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(cx - 1, cy + 7);
      ctx.lineTo(cx - 1, cy + 12);
      ctx.lineTo(cx + 3, cy + 12.5);
      ctx.lineTo(cx + 3.5, cy + 17);
      ctx.stroke();
      ctx.fillRect(cx - 3, cy + 17, 10, 2.4);
    }
  }
  if (intro >= 0.8) {
  const ang = st.crashed
    ? -Math.atan(slope(st.x, st.ter)) + 1.35 // ragdoll flat against the slope
    : st.ground
      ? -Math.atan(slope(st.x, st.ter))
      : Math.max(-1.15, Math.min(1.15, -Math.atan2(st.vy, st.vx))) +
        st.spin; // negative backflip rotation
  // spin ghosts — the deck leaves afterimages while the flip is fast
  if (!st.ground && !st.crashed && Math.abs(st.spinV) > 3) {
    ctx.save();
    ctx.translate(px, py);
    ctx.fillStyle = C.accent;
    for (let k = 1; k <= 2; k++) {
      ctx.save();
      ctx.rotate(ang - st.spinV * 0.05 * k);
      ctx.globalAlpha = 0.22 / k;
      ctx.beginPath();
      ctx.roundRect(-17, -3.5, 34, 3.5, 1.75);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }
  ctx.save();
  ctx.translate(px, py);
  ctx.rotate(ang);

  // snowboard — long rounded deck
  ctx.fillStyle = C.accent;
  ctx.beginPath();
  ctx.roundRect(-17, -3.5, 34, 3.5, 1.75);
  ctx.fill();

  // snowboarder — vector stick figure in a riding stance. Arms out for
  // balance in the air; one hand grabs the nose when diving.
  ctx.strokeStyle = C.accent;
  ctx.fillStyle = C.accent;
  ctx.lineWidth = 2.5;
  ctx.lineCap = "round";
  const leg = (kx, ky, bx) => {
    ctx.beginPath();
    ctx.moveTo(-1, -11); // hip
    ctx.lineTo(kx, ky);
    ctx.lineTo(bx, -4);
    ctx.stroke();
  };
  const ARM = 13; // shoulder→hand reach — same in every pose
  const arm = (sx, sy, hx, hy) => {
    const d = Math.hypot(hx - sx, hy - sy) || 1;
    ctx.moveTo(sx, sy);
    ctx.lineTo(sx + ((hx - sx) * ARM) / d, sy + ((hy - sy) * ARM) / d);
  };
  // ball up whenever the rider isn't level — fast spin or a tumbled
  // recovery both read better tucked than sprawled
  const tucked =
    !st.ground &&
    !st.crashed &&
    (Math.abs(st.spinV) > 2.5 ||
      Math.abs(
        st.spin - Math.round(st.spin / (Math.PI * 2)) * Math.PI * 2
      ) > FLIP_OK);
  // held without the spin — the speed crouch: hips and chest fold
  // down like a carve, both hands come to the deck
  const diving = st.held && !st.crashed && !tucked;
  const sh = tucked ? [4.5, -16.5] : diving ? [4, -14.5] : [3, -19];
  if (tucked) {
    // balled up for the spin — knees pulled to chest
    leg(5, -13.5, 4);
    leg(-4, -13, -4);
  } else {
    leg(4, -7, 6); // front leg, knee forward
    leg(-5, -6.5, -6); // back leg
  }
  ctx.beginPath(); // torso, leaning into the ride
  ctx.moveTo(-1, -11);
  ctx.lineTo(sh[0], sh[1]);
  ctx.stroke();
  ctx.beginPath(); // head
  const hc = tucked ? [6.5, -19.5] : diving ? [5.5, -18] : [4.5, -22.5];
  ctx.arc(hc[0], hc[1], 3, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath(); // arms
  if ((st.stoked > 0 || tucked) && !st.crashed) {
    // hands up — through the rotation and the ride-out
    arm(sh[0], sh[1], sh[0] + 6, sh[1] - 9);
    arm(sh[0], sh[1], sh[0] - 6, sh[1] - 8);
  } else if (diving) {
    // speed crouch — only the lead hand reaches for the deck, the
    // trailing arm swings back for balance
    ctx.moveTo(sh[0], sh[1]);
    ctx.lineTo(6.5, -8.5);
    ctx.lineTo(10, -3.4);
    arm(sh[0], sh[1], -7, -18);
  } else if (!st.ground || st.crashed) {
    // airborne or sprawled on the snow — arms out
    arm(3, -19, 11, -15);
    arm(3, -19, -9, -16);
  } else {
    // cruising — relaxed tuck, trailing arm
    arm(3, -19, 8, -14);
    arm(3, -19, -7, -13);
  }
  ctx.stroke();
  ctx.restore();
  }

  drawTutorial(ctx, st, C, {
    W,
    H,
    sx,
    sy,
    camX,
    ty,
    px,
    py,
    hill,
    slope,
  });

  // floating landing feedback — rises and fades
  if (st.fx) {
    const a = 1 - st.fx.t / 0.9;
    ctx.globalAlpha = Math.max(0, a);
    ctx.fillStyle =
      st.fx.kind === "good"
        ? C.accent
        : st.fx.kind === "time" || st.fx.kind === "flip" || st.fx.kind === "cloud"
          ? C.accent2
          : C.dim;
    ctx.font = `bold ${st.fx.kind === "flip" ? 17 : 13}px ${FONT}`;
    ctx.textAlign = "center";
    ctx.fillText(
      st.fx.text,
      st.fx.stick ? px : (st.fx.x - camX) * sx,
      st.fx.stick ? py - 34 - st.fx.t * 24 : ty(st.fx.y) - 14 - st.fx.t * 26
    );
    ctx.globalAlpha = 1;
    ctx.textAlign = "left";
  }

  // dusk → night — the scene dims toward the page background as daylight
  // runs out, and stays dark past dayLen until a token pushes it back
  const dusk = Math.max(
    st.over ? 0.6 : 0,
    Math.min(0.68, ((st.t - (st.dayLen - 18)) / 18) * 0.68)
  );
  if (dusk > 0) {
    ctx.globalAlpha = dusk;
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, W, H);
    ctx.globalAlpha = 1;
  }

  // clouds — sparse high-air targets. Touched clouds vanish; they are
  // bonuses for committed launches, not repeatable farming spots. Drawn
  // over the night dim like tokens so the target stays readable.
  ctx.strokeStyle = C.accent2;
  ctx.lineWidth = 1.2;
  for (let n = Math.floor(camX) - 4; n < camX + VIEW_W + 8; n++) {
    const ch = placeHash(n, st.seed);
    if (!isCloud(n, st.seed) || st.clouded.has(n)) continue;
    const cx = (n - camX) * sx;
    const cy = ty(cloudY(n, ch, st.ter)) + Math.sin(st.t * 1.4 + n) * 1.2;
    if (cy < -30 || cy > H + 30) continue;
    drawCloud(ctx, cx, cy, Math.max(22, cloudW(ch) * sx));
  }

  // time tokens — ringed dots bobbing on the snow, +1s each. Drawn
  // over the night dim so they read as beacons in the dark.
  ctx.strokeStyle = C.accent2;
  ctx.fillStyle = C.accent2;
  ctx.lineWidth = 1.4;
  for (let n = Math.floor(camX); n < camX + VIEW_W + 4; n++) {
    const h = placeHash(n, st.seed);
    if (!isToken(n, st.seed) || st.collected.has(n)) continue;
    const wy = tokenY(n, h, st.ter);
    if (wy == null) continue;
    const gy = ty(wy) + Math.sin(st.t * 3 + n) * 1.5;
    drawToken(ctx, (n - camX) * sx, gy);
  }

  // fever entry pulse — a hard border flash makes the state change
  // visible even before the trail and speed lines read.
  if (st.feverFlash > 0) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, st.feverFlash / 0.55) * 0.62;
    ctx.strokeStyle = C.accent;
    ctx.lineWidth = 2;
    ctx.strokeRect(5, 5, W - 10, H - 10);
    ctx.restore();
  }

  // HUD — monospace text, same voice as the rest of the IDE
  ctx.textAlign = "left";
  ctx.font = `12px ${FONT}`;
  ctx.fillStyle = C.dim;
  const left = Math.ceil(st.dayLen - st.t);
  const hud = `${st.vx.toFixed(0)} m/s   ${Math.floor(st.x - st.start)} m   ${left > 0 ? `${left}s` : "night"}`;
  ctx.fillText(hud, 12, 22);
  if (st.combo > 1) {
    const fever = st.combo >= 3;
    const label = fever
      ? `fever x${st.combo} ${st.feverT.toFixed(1)}s`
      : `slide x${st.combo}`;
    const tx = 24 + ctx.measureText(hud).width;
    if (fever) {
      ctx.fillStyle = C.accent;
      ctx.fillRect(tx - 5, 10, ctx.measureText(label).width + 10, 16);
      ctx.fillStyle = C.bg;
      ctx.fillText(label, tx, 22);
    } else {
      ctx.fillStyle = C.dim;
      ctx.fillText(label, tx, 22);
    }
    ctx.fillStyle = C.dim;
  }
  ctx.textAlign = "right";
  const plowing = st.ground && st.held && slope(st.x, st.ter) > 0;
  ctx.fillStyle = plowing ? C.accent2 : st.held ? C.accent : C.dim;
  const action = st.held ? (plowing ? "plowing" : "dropping") : null;
  if (!st.tut || st.tut.alpha <= 0.01)
    ctx.fillText(
      TOUCH
        ? `${action ?? "hold — drop"}`
        : `${action ?? "hold space — drop"}`,
      W - 12,
      22
    );
  ctx.textAlign = "left";

  // control hint — up during the lift ride, lingers into the first
  // stretch of the run
  if ((!st.tut || st.tut.alpha <= 0.01) && (st.intro > 0 || st.t < 1.2)) {
    ctx.textAlign = "center";
    ctx.font = `bold 14px ${FONT}`;
    ctx.fillStyle = C.ink;
    ctx.fillText(
      TOUCH ? "press + hold — drop" : "hold space — drop",
      W / 2,
      H * 0.42
    );
    ctx.textAlign = "left";
  }

  // run over — show the distance and the restart hint
  if (st.over) {
    ctx.textAlign = "center";
    ctx.font = `bold 16px ${FONT}`;
    ctx.fillStyle = C.accent2;
    ctx.fillText(st.death, W / 2, H * 0.4);
    ctx.font = `13px ${FONT}`;
    ctx.fillStyle = C.ink;
    ctx.fillText(
      `${Math.floor(st.x - st.start)} m   best ${best} m`,
      W / 2,
      H * 0.4 + 22
    );
    if (st.naming) {
      ctx.fillStyle = C.accent;
      ctx.fillText(
        `name: ${st.nameBuf}${Math.floor(Date.now() / 500) % 2 ? "_" : ""}`,
        W / 2,
        H * 0.4 + 64
      );
      ctx.fillStyle = C.dim;
      ctx.fillText("enter — save", W / 2, H * 0.4 + 82);
    } else {
      const who = riderName();
      ctx.fillText(
        who ? `riding as ${who}` : "name your runs → leaderboard.txt",
        W / 2,
        H * 0.4 + 64
      );
    }
    ctx.textAlign = "left";
  }
}

const commitName = (st) => {
  st.naming = false;
  saveName(cleanName(st.nameBuf));
  st.nameBuf = "";
};

// input edges — the same single button carries rhythm and the one trick.
// A backflip needs two quick airborne taps. A long second press is a
// downhill hold, not a trick, so normal slope input never misfires.
const pressInput = (st) => {
  if (st.over) return;
  unlockAudio();
  st.held = true;
  st.pressT = performance.now() / 1000;
};

const releaseInput = (st, countTap = true) => {
  st.held = false;
  if (!countTap || st.over) return;
  const now = performance.now() / 1000;
  const quick = now - st.pressT <= TAP_MAX;
  const air = !st.ground && st.intro <= 0;
  if (!air || !quick) {
    st.lastTapAir = false;
    return;
  }
  if (st.lastTapAir && now - st.lastTap <= DOUBLE_TAP) {
    if (!st.backflip) {
      st.backflip = true;
      st.spinV = Math.min(st.spinV, -SPIN_MAX * 0.68);
    }
    st.lastTapAir = false;
  } else {
    st.lastTap = now;
    st.lastTapAir = true;
  }
};

export default function Snowboard({ onOpenFile }) {
  const [sound, setSound] = useState(soundWanted);
  const sim = useRef(null);
  if (!sim.current) sim.current = fresh(tutorialWanted(loadBest()));
  const best = useRef(loadBest());
  // dev-only: scripts/record-game.mjs reads the live sim to play a take
  if (import.meta.env.DEV) window.__st = sim.current;
  const wrapRef = useRef(null);
  const canvasRef = useRef(null);
  // Touch can't type on a canvas — the name prompt is a real input.
  const [touchNaming, setTouchNaming] = useState(false);
  const [touchBuf, setTouchBuf] = useState("");
  const [over, setOver] = useState(false);
  const [shareMsg, setShareMsg] = useState("share");

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas.getContext("2d");
    const read = () => {
      const cs = getComputedStyle(document.documentElement);
      const v = (n) => cs.getPropertyValue(n).trim();
      return {
        ink: v("--ink"),
        dim: v("--ink-dim"),
        noise: v("--noise"),
        accent: v("--accent"),
        accent2: v("--accent-2"),
        raise: v("--bg-raise"),
        bg: v("--bg"),
      };
    };
    let colors = read();
    const mo = new MutationObserver(() => (colors = read()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

    const size = () => {
      const r = wrapRef.current.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(r.width * dpr);
      canvas.height = Math.round(r.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    size();
    const ro = new ResizeObserver(size);
    ro.observe(wrapRef.current);

    let raf;
    let last = performance.now();
    const tick = (t) => {
      const dt = Math.min(0.05, (t - last) / 1000);
      last = t;
      if (!sim.current.over) step(sim.current, dt);
      if (sim.current.over && !sim.current.recorded) {
        sim.current.recorded = true;
        setOver(true);
        // one finished run = one game played — counted when the over
        // screen shows, so 0m slams and never-posted runs count too.
        // why feeds the death-mix counter in api/metrics.js
        trackEvent("run", { why: sim.current.death });
        const st = sim.current;
        const d = Math.floor(st.x - st.start);
        if (d > best.current) {
          best.current = d;
          saveBest(d);
        }
        postScore({
          d,
          why: st.death,
          name: riderName() || null,
          at: Date.now(),
        });
        // name prompt — only while there's no rider name saved. Once
        // given, it sticks in localStorage until storage is cleared;
        // later runs never ask again.
        if (!riderName()) {
          if (!TOUCH) {
            sim.current.naming = true;
            sim.current.nameBuf = "";
          } else {
            setTouchNaming(true);
            setTouchBuf("");
          }
        }
      }
      const r = wrapRef.current.getBoundingClientRect();
      draw(ctx, sim.current, colors, r.width, r.height, best.current);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      mo.disconnect();
    };
  }, []);

  useEffect(() => {
    const editable = (t) =>
      t instanceof Element && t.closest("input, textarea, [contenteditable]");
    const down = (e) => {
      if (editable(e.target)) return;
      const st = sim.current;
      if (st.naming) {
        if (e.code === "Enter") commitName(st);
        else if (e.code === "Escape") {
          st.naming = false;
          st.nameBuf = "";
        } else if (e.code === "Backspace") st.nameBuf = st.nameBuf.slice(0, -1);
        else if (
          e.key.length === 1 &&
          e.code !== "Space" &&
          st.nameBuf.length < 12 &&
          /^[a-z0-9 .'_-]$/i.test(e.key)
        ) {
          st.nameBuf += e.key;
        }
        e.preventDefault();
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        if (!st.over) {
          if (!e.repeat) pressInput(st);
          else st.held = true;
        }
      }
    };
    const up = (e) => {
      if (e.code === "Space") releaseInput(sim.current);
    };
    const blur = () => releaseInput(sim.current, false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);

  const commitTouch = () => {
    saveName(cleanName(touchBuf));
    setTouchBuf("");
    setTouchNaming(false);
  };

  const restart = () => {
    setTouchNaming(false);
    setShareMsg("share");
    const teach = tutorialForced() || (!!sim.current.tut && !sim.current.tut.done);
    Object.assign(sim.current, fresh(teach));
    best.current = loadBest();
    setOver(false);
  };

  const toggleSound = () => {
    const next = !sound;
    storeSound(next);
    setSound(next);
    if (next) unlockAudio();
    else if (actx) void actx.suspend();
  };

  // native share sheet where it exists (iMessage etc.), clipboard
  // otherwise — the brag card itself is built in scores.js
  const share = async () => {
    const done = await shareScore(
      riderName() || "rider",
      Math.floor(sim.current.x - sim.current.start)
    );
    if (done) {
      setShareMsg(done);
      setTimeout(() => setShareMsg("share"), 1500);
    }
  };

  return (
    <div
      ref={wrapRef}
      className="game"
      onContextMenu={(e) => e.preventDefault()}
      onSelectStart={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        // a run's ending is inert — only the restart button rides again
        if (sim.current.over) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        pressInput(sim.current);
      }}
      onPointerUp={() => releaseInput(sim.current)}
      onPointerCancel={() => releaseInput(sim.current, false)}
    >
      <canvas ref={canvasRef} className="game__canvas" aria-label="ascii snowboard game" />
      {touchNaming && (
        <div className="game__name" onPointerDown={(e) => e.stopPropagation()}>
          <input
            className="game__input"
            value={touchBuf}
            onChange={(e) => setTouchBuf(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && commitTouch()}
            placeholder="name your run"
            maxLength={10}
            enterKeyHint="done"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoFocus
          />
          <button className="game__save" onClick={commitTouch}>
            save
          </button>
        </div>
      )}
      {over && (
        <div className="game__actions">
          <button
            className="game__share"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={share}
          >
            {shareMsg}
          </button>
          <a
            className="game__board"
            href={`/${encodeURI(SITE.urls[SITE.boardFile] ?? SITE.boardFile)}`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.preventDefault();
              onOpenFile?.(SITE.boardFile);
            }}
          >
            leaderboard
          </a>
          <button
            className="game__restart"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={restart}
          >
            restart
          </button>
        </div>
      )}
      <div
        className="game__controls"
        onPointerDown={(e) => e.stopPropagation()}
        onPointerUp={(e) => e.stopPropagation()}
        onPointerCancel={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="game__sound"
          aria-pressed={sound}
          title="toggle combo and fever sound"
          onClick={(e) => {
            toggleSound();
            e.currentTarget.blur();
          }}
        >
          {sound ? "sound" : "muted"}
        </button>
      </div>
    </div>
  );
}
