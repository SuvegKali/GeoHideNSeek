// Server-driven bots. They act through the same authoritative lock paths as
// human sockets (see index.ts), so scoring/phase rules are never bypassed.
//
// Difficulty changes two things only (per product decision):
//   - accuracy: guess error radius, as a multiple of the scale's FOUND radius
//   - speed: think time before guesses and how quickly a bot hider locks

import { SCORING, type MapScale } from '../config/scoring.js';
import { resolvePanoNear, type PanoRef } from './game.js';
import { getRoom, isSeeker, seekersOf, type BotDifficulty, type Player, type Room } from './rooms.js';

export type Rng = () => number;

export interface BotProfile {
  /** Delay before the bot's first guess, ms. */
  firstGuessMs: [number, number];
  /** Delay between successive hider guesses, ms. */
  gapMs: [number, number];
  /** Delay before a bot hider locks its hide, ms. */
  hideDelayMs: [number, number];
  /** Guess error radius = FOUND threshold × this factor. */
  errorFactor: number;
}

export const BOT_PROFILES: Record<BotDifficulty, BotProfile> = {
  EASY: {
    firstGuessMs: [18000, 28000],
    gapMs: [20000, 32000],
    hideDelayMs: [8000, 16000],
    errorFactor: 6,
  },
  MEDIUM: {
    firstGuessMs: [9000, 15000],
    gapMs: [10000, 18000],
    hideDelayMs: [5000, 10000],
    errorFactor: 2.5,
  },
  HARD: {
    firstGuessMs: [3500, 7000],
    gapMs: [5000, 9000],
    hideDelayMs: [2000, 6000],
    errorFactor: 0.7,
  },
};

export interface BotHooks {
  broadcast(code: string, event: string, payload: unknown): void;
  performHide(code: string, playerId: string, resolved: PanoRef): void;
  performGuess(code: string, seekerId: string, targetHiderId: string, resolved: PanoRef): void;
}

function randBetween(range: [number, number], rng: Rng): number {
  return range[0] + rng() * (range[1] - range[0]);
}

export function botDifficultyOf(player: Player | undefined): BotDifficulty {
  return player?.botDifficulty ?? 'MEDIUM';
}

/** Move a point by distance/bearing on the sphere. */
export function destinationPoint(
  lat: number,
  lng: number,
  distanceKm: number,
  bearingRad: number,
): { lat: number; lng: number } {
  const earthKm = 6371;
  const d = distanceKm / earthKm;
  const lat1 = (lat * Math.PI) / 180;
  const lng1 = (lng * Math.PI) / 180;
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(bearingRad),
  );
  const lng2 =
    lng1 +
    Math.atan2(
      Math.sin(bearingRad) * Math.sin(d) * Math.cos(lat1),
      Math.cos(d) - Math.sin(lat1) * Math.sin(lat2),
    );
  return {
    lat: (lat2 * 180) / Math.PI,
    lng: (((lng2 * 180) / Math.PI + 540) % 360) - 180,
  };
}

/**
 * Guess point for a bot: a point offset from the true hide by up to
 * `FOUND × errorFactor`, uniform over the disk. Difficulty therefore scales
 * correctly across World and City thresholds.
 */
export function botGuessPoint(
  hide: { lat: number; lng: number },
  mapScale: MapScale,
  difficulty: BotDifficulty,
  rng: Rng = Math.random,
): { lat: number; lng: number } {
  const radiusKm = SCORING[mapScale].foundKm * BOT_PROFILES[difficulty].errorFactor;
  // 0.1r floor keeps HARD from landing exactly on the hide pano.
  const distanceKm = radiusKm * (0.1 + 0.9 * Math.sqrt(rng()));
  const bearing = rng() * Math.PI * 2;
  return destinationPoint(hide.lat, hide.lng, distanceKm, bearing);
}

/**
 * City anchors with verified Street View coverage. Bots pick one at random
 * and jitter a few km so consecutive rounds are not identical.
 */
const ANCHORS: Record<string, Array<[number, number]>> = {
  world: [
    [48.8566, 2.3522],
    [40.7128, -74.006],
    [35.6762, 139.6503],
    [-33.8688, 151.2093],
    [51.5074, -0.1278],
    [37.7749, -122.4194],
    [55.7558, 37.6173],
    [19.4326, -99.1332],
    [-23.5505, -46.6333],
    [28.6139, 77.209],
    [31.2304, 121.4737],
    [-26.2041, 28.0473],
  ],
  europe: [
    [48.8566, 2.3522],
    [51.5074, -0.1278],
    [52.52, 13.405],
    [41.9028, 12.4964],
    [40.4168, -3.7038],
    [52.3676, 4.9041],
    [59.3293, 18.0686],
    [48.2082, 16.3738],
    [50.0755, 14.4378],
    [38.7223, -9.1393],
  ],
  asia: [
    [35.6762, 139.6503],
    [37.5665, 126.978],
    [13.7563, 100.5018],
    [1.3521, 103.8198],
    [22.3193, 114.1694],
    [25.033, 121.5654],
    [19.076, 72.8777],
    [41.0082, 28.9784],
  ],
  'north-america': [
    [40.7128, -74.006],
    [34.0522, -118.2437],
    [41.8781, -87.6298],
    [43.6532, -79.3832],
    [49.2827, -123.1207],
    [19.4326, -99.1332],
    [25.7617, -80.1918],
  ],
  africa: [
    [-33.9249, 18.4241],
    [-26.2041, 28.0473],
    [-1.2921, 36.8219],
    [30.0444, 31.2357],
    [33.5731, -7.5898],
    [5.6037, -0.187],
  ],
  'united-states': [
    [40.7128, -74.006],
    [34.0522, -118.2437],
    [41.8781, -87.6298],
    [37.7749, -122.4194],
    [47.6062, -122.3321],
    [25.7617, -80.1918],
    [42.3601, -71.0589],
    [30.2672, -97.7431],
    [39.7392, -104.9903],
    [38.9072, -77.0369],
  ],
  france: [
    [48.8566, 2.3522],
    [45.764, 4.8357],
    [43.2965, 5.3698],
    [43.6047, 1.4442],
    [50.6292, 3.0573],
    [43.7102, 7.262],
    [44.8378, -0.5792],
    [48.5734, 7.7521],
  ],
  japan: [
    [35.6762, 139.6503],
    [34.6937, 135.5023],
    [35.0116, 135.7681],
    [43.0618, 141.3545],
    [33.5904, 130.4017],
    [35.1815, 136.9066],
    [34.3853, 132.4553],
  ],
  brazil: [
    [-23.5505, -46.6333],
    [-22.9068, -43.1729],
    [-15.7939, -47.8828],
    [-12.9777, -38.5016],
    [-8.0476, -34.877],
    [-30.0346, -51.2177],
    [-3.7319, -38.5267],
    [-25.4284, -49.2733],
  ],
  paris: [
    [48.8566, 2.3522],
    [48.8606, 2.3376],
    [48.8529, 2.3499],
  ],
  tokyo: [
    [35.6812, 139.7671],
    [35.6938, 139.7034],
    [35.6595, 139.7005],
  ],
  'new-york': [
    [40.758, -73.9855],
    [40.7306, -73.9866],
    [40.7061, -74.0087],
  ],
};

const CITY_REGIONS = new Set(['paris', 'tokyo', 'new-york']);

/** Random point near a region anchor (not yet guaranteed to have coverage). */
export function botHideCandidate(
  regionId: string,
  rng: Rng = Math.random,
): { lat: number; lng: number } {
  const list = ANCHORS[regionId] ?? ANCHORS.world;
  const index = Math.min(list.length - 1, Math.floor(rng() * list.length));
  const pick = list[index];
  const spread = CITY_REGIONS.has(regionId) ? 0.012 : 0.035;
  return {
    lat: pick[0] + (rng() * 2 - 1) * spread,
    lng: pick[1] + (rng() * 2 - 1) * spread * 1.2,
  };
}

interface BotState {
  key: string;
  timers: Set<ReturnType<typeof setTimeout>>;
}

const botStates = new Map<string, BotState>();

function beginPhase(code: string, key: string): BotState {
  cancelBots(code);
  const state: BotState = { key, timers: new Set() };
  botStates.set(code, state);
  return state;
}

function schedule(state: BotState, delayMs: number, fn: () => Promise<void> | void): void {
  const timer = setTimeout(() => {
    state.timers.delete(timer);
    void Promise.resolve(fn()).catch(() => {
      // A bot action failing must never crash the round clock.
    });
  }, Math.max(0, delayMs));
  state.timers.add(timer);
}

/** Clear every pending bot action for a room (round end, close, restart). */
export function cancelBots(code: string): void {
  const state = botStates.get(code);
  if (!state) return;
  for (const t of state.timers) clearTimeout(t);
  state.timers.clear();
  botStates.delete(code);
}

async function resolveBotHideSpot(regionId: string, avoid: Set<string>): Promise<PanoRef | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = botHideCandidate(regionId);
    try {
      const ref = await resolvePanoNear(candidate.lat, candidate.lng);
      if (!avoid.has(ref.panoId)) return ref;
    } catch {
      // Try another anchor/jitter.
    }
  }
  return null;
}

/** Schedule each bot hider to lock a Street View spot after a think delay. */
export function onHidingStarted(code: string, hooks: BotHooks): void {
  const room = getRoom(code);
  if (!room || room.phase !== 'HIDING') return;
  const bots = [...room.players.values()].filter(
    (p) => p.isBot && !isSeeker(room, p.id),
  );
  if (bots.length === 0) return;
  const state = beginPhase(code, `${room.roundNo}:HIDING`);
  const maxDelay = Math.max(1000, room.settings.hidingTimeSec * 1000 * 0.7);
  for (const bot of bots) {
    const profile = BOT_PROFILES[botDifficultyOf(bot)];
    const delay = Math.min(randBetween(profile.hideDelayMs, Math.random), maxDelay);
    schedule(state, delay, async () => {
      const live = getRoom(code);
      if (!live || live.phase !== 'HIDING') return;
      if (isSeeker(live, bot.id) || live.hides.has(bot.id)) return;
      const avoid = new Set([...live.hides.values()].map((h) => h.panoId));
      const spot = await resolveBotHideSpot(live.settings.regionId, avoid);
      if (!spot) return;
      const after = getRoom(code);
      if (!after || after.phase !== 'HIDING') return;
      hooks.performHide(code, bot.id, spot);
    });
  }
}

async function botLockGuess(
  code: string,
  seekerId: string,
  targetHiderId: string,
  hooks: BotHooks,
): Promise<void> {
  const room = getRoom(code);
  if (!room || room.phase !== 'SEEKING' || !isSeeker(room, seekerId)) return;
  if (room.guesses.some((g) => g.seekerId === seekerId && g.targetHiderId === targetHiderId)) return;
  const hide = room.hides.get(targetHiderId);
  const seeker = room.players.get(seekerId);
  if (!hide || !seeker) return;
  const difficulty = botDifficultyOf(seeker);

  // Spectate: hiders see which panorama the bot is "viewing", then its probe.
  hooks.broadcast(code, 'seeker:viewing', {
    roomCode: code,
    seekerId,
    targetHiderId,
  });
  hooks.broadcast(code, 'seekerViewUpdate', {
    roomCode: code,
    seekerId,
    targetHiderId,
    panoId: hide.panoId,
    heading: Math.random() * 360,
    pitch: 0,
    zoom: 1,
  });

  let resolved: PanoRef | null = null;
  for (let attempt = 0; attempt < 3 && !resolved; attempt++) {
    const point = botGuessPoint(hide, room.settings.mapScale, difficulty);
    try {
      resolved = await resolvePanoNear(point.lat, point.lng);
    } catch {
      // Nearest-pano lookup failed; roll another point.
    }
  }
  if (!resolved) return;

  const after = getRoom(code);
  if (!after || after.phase !== 'SEEKING' || !isSeeker(after, seekerId)) return;
  if (after.guesses.some((g) => g.seekerId === seekerId && g.targetHiderId === targetHiderId)) return;

  const round3 = (n: number) => Math.round(n * 1000) / 1000;
  hooks.broadcast(code, 'seeker:guessing', {
    roomCode: code,
    seekerId,
    targetHiderId,
    region: { lat: round3(resolved.lat), lng: round3(resolved.lng) },
  });
  hooks.performGuess(code, seekerId, targetHiderId, resolved);
}

/**
 * Schedule the bot seeker's guesses. Times are packed into ~85% of the
 * remaining seeking window so easy bots still act before the clock ends.
 */
export function onSeekingStarted(code: string, hooks: BotHooks): void {
  const room = getRoom(code);
  if (!room || room.phase !== 'SEEKING') return;
  // Every bot on the seeker side seeks (Teams: whole seeker team, bots included).
  const botSeekers = seekersOf(room).filter((p) => p.isBot && p.connected);
  if (botSeekers.length === 0) return;
  const targets = [...room.players.values()].filter(
    (p) => !isSeeker(room, p.id) && p.connected && room.hides.has(p.id),
  );
  if (targets.length === 0) return;

  const windowMs = Math.max(1000, (room.seekingEndsAtMs ?? Date.now() + 30_000) - Date.now());
  const budget = windowMs * 0.85;
  const state = beginPhase(code, `${room.roundNo}:SEEKING`);

  for (const seeker of botSeekers) {
    const profile = BOT_PROFILES[botDifficultyOf(seeker)];
    let at = Math.min(randBetween(profile.firstGuessMs, Math.random), budget * 0.4);
    for (const target of targets) {
      schedule(state, Math.min(at, budget), () => botLockGuess(code, seeker.id, target.id, hooks));
      at += randBetween(profile.gapMs, Math.random);
    }
  }
}

/** Convenience for lobby tests: bot seats in a room. */
export function botsInRoom(room: Room): Player[] {
  return [...room.players.values()].filter((p) => p.isBot);
}
