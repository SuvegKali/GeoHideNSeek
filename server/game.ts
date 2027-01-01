import { SCORING } from '../config/scoring.js';
import {
  getRoom,
  isSeeker,
  normalizeCode,
  pickSeeker,
  seekerTeamOf,
  seekersOf,
  toClientRoom,
  RoomError,
  type Room,
} from './rooms.js';
import { scoreGuess, type Tier } from './scoring.js';

export type { Phase } from './rooms.js';

/** Overtime granted when a hider fails to lock before the freeze (mirrors client). */
export const HIDER_OVERTIME_SEC = 10;

/** Authoritative guess location resolved server-side from a panorama id. */
export interface PanoLocation {
  lat: number;
  lng: number;
}

const panoLocationCache = new Map<string, PanoLocation>();

export interface ResolvePanoOptions {
  apiKey?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Resolve a panorama id to coordinates via the Street View metadata endpoint.
 * The server never trusts client-submitted lat/lng for scoring — the guess
 * location always comes from here. Successful lookups are cached (free-tier).
 */
export async function resolvePanoLocation(
  panoId: string,
  opts: ResolvePanoOptions = {},
): Promise<PanoLocation> {
  if (typeof panoId !== 'string' || panoId.trim().length === 0) {
    throw new RoomError('INVALID_PANO', 'A panorama id is required');
  }
  const id = panoId.trim();
  const apiKey = opts.apiKey ?? process.env.MAPS_API_KEY ?? '';
  if (!apiKey || apiKey === 'your_key_here') {
    throw new RoomError('MISSING_KEY', 'Set MAPS_API_KEY for server-side panorama lookup');
  }
  const cached = panoLocationCache.get(id);
  if (cached) return cached;
  const fetchImpl = opts.fetchImpl ?? fetch;
  let data: { status?: string; location?: { lat?: unknown; lng?: unknown } };
  try {
    const res = await fetchImpl(
      `https://maps.googleapis.com/maps/api/streetview/metadata?pano=${encodeURIComponent(id)}&key=${encodeURIComponent(apiKey)}`,
      { signal: AbortSignal.timeout(8000) },
    );
    data = (await res.json()) as typeof data;
  } catch (e) {
    throw new RoomError(
      'PANO_LOCATION_ERROR',
      `Panorama lookup failed (${e instanceof Error ? e.message : 'network error'})`,
    );
  }
  if (!data || data.status === 'ZERO_RESULTS' || data.status === 'NOT_FOUND') {
    throw new RoomError('NO_PANO', 'Unknown panorama id');
  }
  if (data.status === 'REQUEST_DENIED') {
    throw new RoomError(
      'PANO_LOCATION_ERROR',
      'Panorama lookup denied — enable the Street View Static API on the Google Cloud project',
    );
  }
  if (data.status !== 'OK' || typeof data.location?.lat !== 'number' || typeof data.location?.lng !== 'number') {
    throw new RoomError('PANO_LOCATION_ERROR', `Panorama lookup failed (${data?.status ?? 'bad response'})`);
  }
  const loc = { lat: data.location.lat, lng: data.location.lng };
  if (panoLocationCache.size > 1000) panoLocationCache.clear();
  panoLocationCache.set(id, loc);
  return loc;
}

export interface PanoRef extends PanoLocation {
  panoId: string;
}

const panoNearCache = new Map<string, PanoRef>();

/**
 * Resolve the nearest panorama to a coordinate via the Street View metadata
 * endpoint. Used by server-driven bots to turn a chosen point into a legal
 * panoId + authoritative coordinates. Results are cached by ~10m grid.
 */
export async function resolvePanoNear(
  lat: number,
  lng: number,
  opts: ResolvePanoOptions = {},
): Promise<PanoRef> {
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    throw new RoomError('INVALID_PIN', 'Latitude must be -90..90');
  }
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
    throw new RoomError('INVALID_PIN', 'Longitude must be -180..180');
  }
  const cacheKey = `${lat.toFixed(4)},${lng.toFixed(4)}`;
  const cached = panoNearCache.get(cacheKey);
  if (cached) return cached;
  const apiKey = opts.apiKey ?? process.env.MAPS_API_KEY ?? '';
  if (!apiKey || apiKey === 'your_key_here') {
    throw new RoomError('MISSING_KEY', 'Set MAPS_API_KEY for server-side panorama lookup');
  }
  const fetchImpl = opts.fetchImpl ?? fetch;
  let data: {
    status?: string;
    pano_id?: unknown;
    location?: { lat?: unknown; lng?: unknown };
  };
  try {
    const res = await fetchImpl(
      `https://maps.googleapis.com/maps/api/streetview/metadata?location=${lat},${lng}&key=${encodeURIComponent(apiKey)}`,
      { signal: AbortSignal.timeout(8000) },
    );
    data = (await res.json()) as typeof data;
  } catch (e) {
    throw new RoomError(
      'PANO_LOCATION_ERROR',
      `Panorama lookup failed (${e instanceof Error ? e.message : 'network error'})`,
    );
  }
  if (!data || data.status === 'ZERO_RESULTS' || data.status === 'NOT_FOUND') {
    throw new RoomError('NO_PANO', 'No Street View panorama near this location');
  }
  if (data.status === 'REQUEST_DENIED') {
    throw new RoomError(
      'PANO_LOCATION_ERROR',
      'Panorama lookup denied — enable the Street View Static API on the Google Cloud project',
    );
  }
  if (
    data.status !== 'OK' ||
    typeof data.pano_id !== 'string' ||
    data.pano_id.length === 0 ||
    typeof data.location?.lat !== 'number' ||
    typeof data.location?.lng !== 'number'
  ) {
    throw new RoomError('PANO_LOCATION_ERROR', `Panorama lookup failed (${data?.status ?? 'bad response'})`);
  }
  const ref = { panoId: data.pano_id, lat: data.location.lat, lng: data.location.lng };
  if (panoNearCache.size > 1000) panoNearCache.clear();
  panoNearCache.set(cacheKey, ref);
  return ref;
}


export interface RoundEvents {
  broadcast(code: string, event: string, payload: unknown): void;
}

export interface RoundGuessResult {
  seekerId: string;
  targetHiderId: string;
  targetName: string;
  distanceKm: number;
  points: number;
  tier: Tier;
}

export interface RoundResults {
  reason: string;
  roundNo: number;
  guesses: RoundGuessResult[];
  survival: Array<{ playerId: string; name: string; points: number }>;
  totals: Array<{ playerId: string; name: string; score: number }>;
}

function emitState(room: Room, ev: RoundEvents): void {
  ev.broadcast(room.code, 'room:state', { room: toClientRoom(room) });
}

function checkModeSize(room: Room): void {
  const n = room.players.size;
  if (room.settings.mode === '1V1') {
    if (n !== 2) throw new RoomError('NEED_PLAYERS', '1v1 needs exactly 2 players to start');
  } else if (room.settings.mode === 'CLASSIC') {
    if (n < 3) throw new RoomError('NEED_PLAYERS', 'Classic needs at least 3 players (1 seeker + 2 hiders)');
  } else {
    const teams = new Set(
      [...room.players.values()].map((p) => (p.team ?? '').trim()).filter(Boolean),
    );
    if (n < 2 || teams.size < 2) {
      throw new RoomError('NEED_TEAMS', 'Teams mode needs at least 2 assigned teams to start');
    }
  }
}

/**
 * Owner starts a round: LOBBY/RESULTS → HIDING. Clears last round's
 * hides/guesses, ensures a connected seeker (auto random pick), and
 * emits `hiding:started` with the freeze deadline.
 */
export function startRound(
  code: string,
  requesterId: string | undefined,
  ev: RoundEvents,
  nowMs: number = Date.now(),
): { room: Room; freezeInMs: number; hidingInMs: number } {
  const room = getRoom(code);
  if (!room) throw new RoomError('ROOM_NOT_FOUND', `Room ${normalizeCode(code)} not found`);
  if (!requesterId || requesterId !== room.ownerId) {
    throw new RoomError('NOT_OWNER', 'Only the room owner can start a round');
  }
  if (room.phase === 'HIDING' || room.phase === 'SEEKING') {
    throw new RoomError('ROUND_ACTIVE', `Round ${room.roundNo} is already running`);
  }
  checkModeSize(room);
  const seeker = room.settings.seekerId ? room.players.get(room.settings.seekerId) : undefined;
  if (!seeker || !seeker.connected) {
    pickSeeker(code, requesterId, { mode: 'random' });
  }
  if (room.settings.mode === 'TEAMS') {
    if (!seekerTeamOf(room)) {
      throw new RoomError('SEEKER_NO_TEAM', 'In Teams mode the seeker must be on a team — assign teams and pick a seeker first');
    }
    if (!seekersOf(room).some((p) => p.connected)) {
      throw new RoomError('NEED_SEEKER', 'Teams mode needs at least one connected seeker');
    }
    if (![...room.players.values()].some((p) => !isSeeker(room, p.id))) {
      throw new RoomError('NEED_HIDERS', 'Teams mode needs at least one hider on another team');
    }
  }
  room.hides.clear();
  room.guesses = [];
  room.roundNo += 1;
  room.phase = 'HIDING';
  const freezeAt = nowMs + room.settings.hidingTimeSec * 1000;
  room.hidingFreezeAtMs = freezeAt;
  room.hidingEndsAtMs = freezeAt + HIDER_OVERTIME_SEC * 1000;
  delete room.seekingEndsAtMs;
  ev.broadcast(room.code, 'hiding:started', {
    roomCode: room.code,
    roundNo: room.roundNo,
    deadlineMs: freezeAt,
    endsAtMs: room.hidingEndsAtMs,
  });
  emitState(room, ev);
  return { room, freezeInMs: room.settings.hidingTimeSec * 1000, hidingInMs: room.hidingEndsAtMs - nowMs };
}

/** Hiding clock (incl. overtime) elapsed → SEEKING. Returns null unless HIDING. */
export function onHidingEnded(
  code: string,
  ev: RoundEvents,
  nowMs: number = Date.now(),
): { room: Room; seekingInMs: number } | null {
  const room = getRoom(code);
  if (!room || room.phase !== 'HIDING') return null;
  room.phase = 'SEEKING';
  room.seekingEndsAtMs = nowMs + room.settings.seekingTimeSec * 1000;
  delete room.hidingEndsAtMs;
  delete room.hidingFreezeAtMs;
  ev.broadcast(room.code, 'seeking:started', {
    roomCode: room.code,
    roundNo: room.roundNo,
    deadlineMs: room.seekingEndsAtMs,
  });
  emitState(room, ev);
  return { room, seekingInMs: room.settings.seekingTimeSec * 1000 };
}

/** All connected hiders locked → cut hiding short. Null unless it transitions. */
export function maybeStartSeeking(
  code: string,
  ev: RoundEvents,
  nowMs: number = Date.now(),
): { room: Room; seekingInMs: number } | null {
  const room = getRoom(code);
  if (!room || room.phase !== 'HIDING') return null;
  const hiders = [...room.players.values()].filter((p) => p.connected && !isSeeker(room, p.id));
  if (hiders.length === 0) return null;
  if (!hiders.every((h) => room.hides.has(h.id))) return null;
  return onHidingEnded(code, ev, nowMs);
}

/** Every locked hide guessed → score immediately. Null unless it ends. */
export function maybeEndSeeking(
  code: string,
  ev: RoundEvents,
): { room: Room; results: RoundResults } | null {
  const room = getRoom(code);
  if (!room || room.phase !== 'SEEKING') return null;
  if (room.hides.size === 0) return null;
  const guessed = new Set(room.guesses.map((g) => g.targetHiderId));
  if (![...room.hides.keys()].every((id) => guessed.has(id))) return null;
  return endRound(code, ev, 'all-guessed');
}

/** Seeking clock elapsed → score the round as-is. Returns null unless SEEKING. */
export function onSeekingEnded(code: string, ev: RoundEvents, reason = 'timeout'): { room: Room; results: RoundResults } | null {
  const room = getRoom(code);
  if (!room || room.phase !== 'SEEKING') return null;
  return endRound(code, ev, reason);
}

/** FOUND bonus: extend the seeking clock. Returns null outside SEEKING. */
export function addBonusTime(
  code: string,
  ev: RoundEvents,
  nowMs: number = Date.now(),
): { room: Room; deadlineMs: number } | null {
  const room = getRoom(code);
  if (!room || room.phase !== 'SEEKING') return null;
  const bonusSec = room.settings.bonusTimeSec;
  if (!Number.isFinite(bonusSec) || bonusSec <= 0) return null;
  room.seekingEndsAtMs = (room.seekingEndsAtMs ?? nowMs) + bonusSec * 1000;
  ev.broadcast(room.code, 'seeking:time-updated', {
    roomCode: room.code,
    roundNo: room.roundNo,
    deadlineMs: room.seekingEndsAtMs,
    bonusSec,
  });
  emitState(room, ev);
  return { room, deadlineMs: room.seekingEndsAtMs };
}

/**
 * Score the round as-is: guess points stand, unfound hiders (locked hide,
 * no FOUND guess) earn survival points. Room persists for the next round.
 */
export function endRound(code: string, ev: RoundEvents, reason: string): { room: Room; results: RoundResults } {
  const room = getRoom(code);
  if (!room) throw new RoomError('ROOM_NOT_FOUND', `Room ${normalizeCode(code)} not found`);
  if (room.phase !== 'HIDING' && room.phase !== 'SEEKING') {
    throw new RoomError('NO_ACTIVE_ROUND', 'There is no active round to end');
  }
  const mapScale = room.settings.mapScale;
  const foundTargets = new Set<string>();
  const guesses: RoundGuessResult[] = room.guesses.map((g) => {
    const target = room.players.get(g.targetHiderId);
    const tier = scoreGuess(g.distanceKm, mapScale).tier;
    if (tier === 'FOUND') foundTargets.add(g.targetHiderId);
    return {
      seekerId: g.seekerId,
      targetHiderId: g.targetHiderId,
      targetName: target?.name ?? 'unknown',
      distanceKm: g.distanceKm,
      points: g.points,
      tier,
    };
  });
  const survival: RoundResults['survival'] = [];
  for (const playerId of room.hides.keys()) {
    if (foundTargets.has(playerId)) continue;
    const player = room.players.get(playerId);
    if (!player) continue;
    const pts = SCORING[mapScale].hiderSurvivalPts;
    player.score += pts;
    survival.push({ playerId, name: player.name, points: pts });
  }
  const seekerTotals = new Map<string, number>();
  for (const g of room.guesses) {
    seekerTotals.set(g.seekerId, (seekerTotals.get(g.seekerId) ?? 0) + g.points);
  }
  for (const [seekerId, pts] of seekerTotals) {
    const seeker = room.players.get(seekerId);
    if (seeker) seeker.score += pts;
  }
  room.phase = 'RESULTS';
  delete room.hidingEndsAtMs;
  delete room.hidingFreezeAtMs;
  delete room.seekingEndsAtMs;
  const results: RoundResults = {
    reason,
    roundNo: room.roundNo,
    guesses,
    survival,
    totals: [...room.players.values()]
      .map((p) => ({ playerId: p.id, name: p.name, score: p.score }))
      .sort((a, b) => b.score - a.score),
  };
  ev.broadcast(room.code, 'round:ended', {
    roomCode: room.code,
    roundNo: room.roundNo,
    reason,
    results,
    room: toClientRoom(room),
  });
  return { room, results };
}
