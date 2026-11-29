// First-run slope tutorial — no pauses. The sim stays live; this module
// only watches input/terrain, draws affordances, and decides when the
// opening hills should stop being forgiving.
import { SITE } from "../../content/site.js";

export const TUTORIAL_KEY = "snowboard.tutorial.v4";

const RELEASE_DIST = 8; // m before a valley when the release cue takes over
const SUCCESS_DIVE = 0.24; // s of held downhill input that counts as a dive
const LAUNCH_WINDOW = 2.1; // s after release where the launch still belongs to it
const SAFE_VALLEYS = 6; // forgiving opening zone, counted as real terrain valleys
const SAFE_DIST = 460; // enough room for the dive and backflip lessons

export const freshTutorial = () => ({
  t: 0,
  alpha: 1,
  lesson: "dive", // dive → backflip → done
  cue: "hold", // "hold" on descents, "release" into valleys/uphills/air
  streak: 0, // successful dive-and-launch transitions in the first lesson
  dive: 0, // seconds held on the current descent
  waitingLaunch: false,
  releaseT: 0,
  releaseLock: false,
  valleys: 0,
  valleyArmed: true,
  valleyX: null,
  waitLanding: false, // trick lessons wait for a landing, then a fresh flight
  airCue: false, // current flight is a useful trick opportunity
  seenFlip: 0,
  backDone: false,
  wasGround: true,
  wasHeld: false,
  flash: 0,
  praise: 0, // seconds of positive feedback after a caused launch
  outro: 0, // final card stays up briefly before the whole tutorial fades
  done: false,
  saved: false,
});

export const tutorialForced = () => {
  try {
    const q = new URLSearchParams(window.location.search).get("tutorial");
    return q === "1" || q === "true";
  } catch {
    return false;
  }
};

export const tutorialWanted = (best) => {
  try {
    const q = new URLSearchParams(window.location.search).get("tutorial");
    if (q === "1" || q === "true") return true;
    if (q === "0" || q === "false") return false;
    if (localStorage.getItem(TUTORIAL_KEY) === "done") return false;
  } catch {}
  return best <= 0;
};

export const tutorialSafe = (st) =>
  !!st.tut &&
  st.tut.valleys < SAFE_VALLEYS &&
  st.x - st.start < SAFE_DIST;

const saveDone = () => {
  try {
    localStorage.setItem(TUTORIAL_KEY, "done");
  } catch {}
};

// Next downhill→uphill valley ahead, in meters. The sign bands add
// hysteresis so ripple-scale slope noise doesn't count as terrain rhythm.
const nextValley = (x, ter, slope) => {
  let armed = slope(x, ter) < -0.12;
  for (let d = 0.5; d < 42; d += 0.5) {
    const s = slope(x + d, ter);
    if (s < -0.12) armed = true;
    if (armed && s > 0.02) return d;
  }
  return null;
};

export function updateTutorial(st, dt, slope) {
  const tut = st.tut;
  if (!tut) return;
  tut.t += dt;
  if (tut.flash > 0) tut.flash -= dt;
  if (tut.praise > 0) tut.praise -= dt;
  if (tut.outro > 0) tut.outro -= dt;

  const finish = () => {
    tut.lesson = "done";
    tut.done = true;
    tut.outro = 1.45;
    tut.flash = 0.7;
    tut.praise = 0.95;
  };
  const nextTrickLesson = (waitForLanding = true) => {
    tut.waitLanding = waitForLanding;
    if (tut.backDone) finish();
    else tut.lesson = "backflip";
  };

  const s = slope(st.x, st.ter);

  // Count real valleys, whether the rider is on the snow or flying over
  // them. Forgiveness is geography-based: the opening valleys are the
  // safe learning zone, independent of how quickly the prompts fade.
  if (s < -0.12) tut.valleyArmed = true;
  if (tut.valleyArmed && s > 0.02) {
    tut.valleys += 1;
    tut.valleyArmed = false;
    if (st.held && tut.lesson === "dive") {
      tut.streak = 0;
      tut.dive = 0;
      tut.waitingLaunch = false;
    }
  }

  const vd = nextValley(st.x, st.ter, slope);
  tut.valleyX = vd == null ? null : st.x + vd;
  const wantsRelease =
    (vd != null && vd < RELEASE_DIST) || s > 0.02 || !st.ground;
  if (wantsRelease) tut.releaseLock = true;
  else if (st.ground && s < -0.12) tut.releaseLock = false;
  tut.cue = tut.releaseLock ? "release" : "hold";

  // A successful dive-and-launch is input plus causation, not just airtime:
  // hold while descending for SUCCESS_DIVE, release, then leave the snow
  // inside LAUNCH_WINDOW. Terrain outcome alone never completes the lesson —
  // the input has to cause the launch.
  if (st.ground && s < -0.08 && st.held) tut.dive += dt;
  if (tut.wasHeld && !st.held) {
    tut.waitingLaunch = tut.dive >= SUCCESS_DIVE;
    tut.releaseT = 0;
  }
  if (tut.waitingLaunch) {
    tut.releaseT += dt;
    if (tut.releaseT > LAUNCH_WINDOW) {
      tut.waitingLaunch = false;
      tut.dive = 0;
      if (tut.lesson === "dive") tut.streak = 0;
    }
  }
  if (tut.wasGround && !st.ground) {
    if (
      tut.lesson === "dive" &&
      tut.waitingLaunch &&
      !st.held &&
      tut.dive >= SUCCESS_DIVE &&
      st.vx >= 20
    ) {
      tut.streak = 1;
      tut.flash = 0.7;
      nextTrickLesson(tut.backDone);
    }
    tut.waitingLaunch = false;
    tut.dive = 0;
  }

  // A player who already knows the trick can satisfy the lesson early;
  // the visible order still stays dive → backflip.
  const flip = st.lastFlip;
  if (flip && flip.id !== tut.seenFlip) {
    tut.seenFlip = flip.id;
    tut.backDone = true;
    if (tut.lesson === "backflip") {
      tut.flash = 0.7;
      finish();
    }
  }

  if (tut.waitLanding && st.ground) tut.waitLanding = false;

  const airtime = st.t - st.air;
  const trickCue = tut.lesson === "backflip" && airtime > 0.12;
  tut.airCue = trickCue && !tut.waitLanding && !st.ground;

  if (tut.done) {
    if (tut.outro <= 0) tut.alpha = Math.max(0, tut.alpha - dt * 1.8);
    if (!tut.saved) {
      tut.saved = true;
      saveDone();
    }
  } else {
    tut.alpha = Math.min(1, tut.alpha + dt * 3);
  }

  tut.wasGround = st.ground;
  tut.wasHeld = st.held;
}

const FONT = '"Mononoki", monospace';

const chamfer = (ctx, x, y, w, h, c) => {
  ctx.beginPath();
  ctx.moveTo(x + c, y);
  ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y + h - c);
  ctx.lineTo(x + w - c, y + h);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x, y + c);
  ctx.closePath();
};

// Setup Rush-style coach copy: one stable card, two or three words,
// driven by player events instead of a fixed script. "wait" cards have
// no ring — they are feedback that the player is already doing it.
const coachCopy = (st) => {
  const tut = st.tut;
  const touch = window.matchMedia?.("(pointer: coarse)").matches;
  const copy = SITE.gameTutorial[touch ? "touch" : "desktop"];
  const fb = SITE.gameTutorial.feedback;
  const card = (pair, kind) => [pair.title, pair.sub, kind];

  if (tut.done) return card(fb.dialed, "wait");
  if (tut.praise > 0) return card(fb.clean, "wait");

  if (tut.lesson === "dive") {
    if (tut.cue === "hold") {
      if (st.held) return card(fb.keepHolding, "wait");
      return card(copy.dive, "hold");
    }
    if (!st.held && tut.waitingLaunch) return card(fb.float, "wait");
    return card(copy.release, "tap");
  }

  if (tut.waitLanding && !st.ground) return card(fb.rideOut, "wait");
  if (!tut.airCue) return card(fb.waitAir, "wait");
  if (st.backflip || st.spin < -0.2) return card(fb.committed, "wait");
  return card(copy.backflip, "tap");
};

const drawControl = (ctx, st, C, x, y, ui) => {
  const tut = st.tut;
  const [title, sub, kind] = coachCopy(st);
  const correct = kind === "hold" ? st.held : kind === "tap" ? !st.held : true;
  const col = correct ? C.accent : C.accent2;
  const compact = ui.compact;
  const titleSize = compact ? 15 : 17;
  const subSize = 11;
  const padX = compact ? 20 : 34;
  const h = compact ? 50 : 53;

  ctx.save();
  ctx.textAlign = "center";
  ctx.font = `bold ${titleSize}px ${FONT}`;
  const titleW = ctx.measureText(title).width;
  ctx.font = `${subSize}px ${FONT}`;
  const subW = ctx.measureText(sub).width;
  const w = Math.min(
    ui.maxW,
    Math.max(compact ? 118 : 154, Math.ceil(Math.max(titleW, subW)) + padX)
  );
  const left = x - w / 2;
  const top = y - h / 2;

  // Inverted chamfered card. It floats over the world and never moves
  // the HUD or terrain, matching the reference game's stable coach card.
  chamfer(ctx, left, top, w, h, compact ? 8 : 9);
  ctx.fillStyle = C.accent;
  ctx.fill();
  ctx.fillStyle = C.bg;
  ctx.font = `bold ${titleSize}px ${FONT}`;
  ctx.fillText(title, x, top + (compact ? 20 : 22));
  ctx.globalAlpha *= 0.74;
  ctx.font = `${subSize}px ${FONT}`;
  ctx.fillText(sub, x, top + (compact ? 35 : 39));
  ctx.globalAlpha /= 0.74;

  if (kind !== "wait") {
    // Empty pulsing input ring: quick pulse for a tap/release, slower
    // compressed pulse for a hold. The live center dot shows pressed state.
    const duration = kind === "hold" ? 1.6 : 0.8;
    const phase = (tut.t % duration) / duration;
    const squeeze = kind === "hold" ? 0.16 : 0.22;
    const scale = 1 - squeeze * Math.sin(Math.PI * phase);
    const ry = y + ui.ringGap;
    ctx.save();
    ctx.translate(x, ry);
    ctx.scale(scale, scale);
    ctx.strokeStyle = col;
    ctx.lineWidth = compact ? 2.3 : 2.6;
    ctx.beginPath();
    ctx.arc(0, 0, ui.ringR, 0, Math.PI * 2);
    ctx.stroke();
    if (st.held) {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(0, 0, compact ? 4 : 4.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  if (tut.flash > 0) {
    ctx.globalAlpha *= Math.max(0, tut.flash / 0.7);
    ctx.strokeStyle = C.accent;
    ctx.lineWidth = compact ? 1.5 : 1.8;
    ctx.beginPath();
    ctx.arc(
      x,
      y + ui.ringGap,
      ui.ringR + 2 + (0.7 - tut.flash) * (compact ? 24 : 32),
      0,
      Math.PI * 2
    );
    ctx.stroke();
  }
  ctx.restore();
};

export function drawTutorial(ctx, st, C, g) {
  const tut = st.tut;
  if (!tut || tut.alpha <= 0.01 || st.over) return;
  const compact = g.W < 520 || g.H < 380;
  const ringGap = compact ? 54 : 66;
  const ringR = compact ? 23 : 28;
  const maxY = g.H - ringGap - ringR - 18;
  const minY = compact ? 44 : 58;
  const ix = g.W * 0.5;
  const iy = Math.max(
    30,
    Math.min(maxY, Math.max(minY, g.H * (compact ? 0.36 : 0.38)))
  );
  ctx.save();
  ctx.globalAlpha = tut.alpha;
  drawControl(ctx, st, C, ix, iy, {
    compact,
    ringGap,
    ringR,
    maxW: Math.max(120, g.W - 24),
  });
  ctx.restore();
}
