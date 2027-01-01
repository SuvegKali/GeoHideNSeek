// Room store — tracks players, connection status, teams, scores.
// In-memory for v1. All state transitions are gated on the server.
//
// Spec: 6-char room code, no login, max 10 players/room.
// Hider disconnect → keep seat, allow rejoin next round with same code + name.
// Seeker disconnect → 30s grace (timer lives in index.ts), then round ends as-is.

import { randomBytes, randomUUID } from 'node:crypto';
import { haversineKm, scoreGuess, type Tier } from './scoring.js';

export interface RoomSettings {
  mapScale: 'WORLD' | 'CONTINENT' | 'COUNTRY' | 'CITY';
  regionId: string;
  hidingTimeSec: number;
  seekingTimeSec: number;
  bonusTimeSec: number;
  mode: 'CLASSIC' | '1V1' | 'TEAMS';
  seekerId?: string;
}

export type BotDifficulty = 'EASY' | 'MEDIUM' | 'HARD';

export const BOT_DIFFICULTIES: BotDifficulty[] = ['EASY', 'MEDIUM', 'HARD'];

export function isBotDifficulty(value: unknown): value is BotDifficulty {
  return typeof value === 'string' && (BOT_DIFFICULTIES as string[]).includes(value);
}

export interface Player {
  id: string;
  name: string;
  team?: string;
  connected: boolean;
  score: number;
  /** Server-driven seat: no socket, acts through server/bots.ts. */
  isBot?: boolean;
  botDifficulty?: BotDifficulty;
}

export interface Hide {
  playerId: string;
  lat: number;
  lng: number;
  panoId: string;
}

export interface Guess {
  seekerId: string;
  targetHiderId: string;
  panoId: string;
  lat: number;
  lng: number;
  distanceKm: number;
  points: number;
}

export interface Room {
  code: string;
  settings: RoomSettings;
  players: Map<string, Player>;
  /** Locked hides by player id (panoId required — Street View only). */
  hides: Map<string, Hide>;
  /** Locked guesses (re-lock per hider overwrites). */
  guesses: Guess[];
  /** Round phase machine state (transitions live in game.ts). */
  phase: Phase;
  roundNo: number;
  /** Freeze+overtime end (hiding) and seeking end, ms epoch. */
  hidingEndsAtMs?: number;
  /** Hiding freeze instant: already-locked hides cannot change after this. */
  hidingFreezeAtMs?: number;
  seekingEndsAtMs?: number;
  ownerId: string;
  createdAtMs: number;
}

export type Phase = 'LOBBY' | 'HIDING' | 'SEEKING' | 'RESULTS';

/** Serializable snapshot broadcast to clients. */
export interface ClientRoom {
  code: string;
  settings: RoomSettings;
  ownerId: string;
  players: Player[];
  playerCount: number;
  /** Count only — hide locations stay server-side until seeking. */
  hideCount: number;
  phase: Phase;
  roundNo: number;
  hidingEndsAtMs?: number;
  hidingFreezeAtMs?: number;
  seekingEndsAtMs?: number;
}

export const MAX_PLAYERS = 10;
/** Seeker disconnect grace before the round ends scored as-is. */
export const SEEKER_GRACE_SEC = 30;
export const ROOM_CODE_LEN = 6;

/** Region presets with verified Street View coverage. Custom regions are rejected. */
export interface RegionPreset {
  id: string;
  label: string;
  scale: RoomSettings['mapScale'];
  /** Bounding box hides must fall inside (server-enforced in setHide). */
  bounds: { minLat: number; maxLat: number; minLng: number; maxLng: number };
}

const WORLD_BOUNDS = { minLat: -90, maxLat: 90, minLng: -180, maxLng: 180 };

export const REGION_PRESETS: RegionPreset[] = [
  { id: 'world', label: 'World', scale: 'WORLD', bounds: WORLD_BOUNDS },
  { id: 'europe', label: 'Europe', scale: 'CONTINENT', bounds: { minLat: 35, maxLat: 72, minLng: -12, maxLng: 42 } },
  { id: 'asia', label: 'Asia', scale: 'CONTINENT', bounds: { minLat: -11, maxLat: 46, minLng: 60, maxLng: 142 } },
  { id: 'north-america', label: 'North America', scale: 'CONTINENT', bounds: { minLat: 7, maxLat: 72, minLng: -170, maxLng: -52 } },
  { id: 'africa', label: 'Africa', scale: 'CONTINENT', bounds: { minLat: -35, maxLat: 37, minLng: -18, maxLng: 52 } },
  { id: 'united-states', label: 'United States', scale: 'COUNTRY', bounds: { minLat: 24, maxLat: 50, minLng: -125, maxLng: -66 } },
  { id: 'france', label: 'France', scale: 'COUNTRY', bounds: { minLat: 41, maxLat: 51.5, minLng: -5, maxLng: 10 } },
  { id: 'japan', label: 'Japan', scale: 'COUNTRY', bounds: { minLat: 24, maxLat: 46, minLng: 127, maxLng: 143 } },
  { id: 'brazil', label: 'Brazil', scale: 'COUNTRY', bounds: { minLat: -34, maxLat: 6, minLng: -74, maxLng: -33 } },
  { id: 'paris', label: 'Paris', scale: 'CITY', bounds: { minLat: 48.75, maxLat: 48.96, minLng: 2.18, maxLng: 2.48 } },
  { id: 'tokyo', label: 'Tokyo', scale: 'CITY', bounds: { minLat: 35.55, maxLat: 35.82, minLng: 139.52, maxLng: 139.87 } },
  { id: 'new-york', label: 'New York', scale: 'CITY', bounds: { minLat: 40.6, maxLat: 40.83, minLng: -74.05, maxLng: -73.7 } },
];

/** True when a point falls inside the preset's bounding box. */
export function isInRegion(regionId: string, lat: number, lng: number): boolean {
  const preset = REGION_PRESETS.find((p) => p.id === regionId);
  if (!preset) return false;
  const b = preset.bounds;
  return lat >= b.minLat && lat <= b.maxLat && lng >= b.minLng && lng <= b.maxLng;
}

/** Mirror of this list lives in client/src/regions.ts — keep them in sync. */
export function isSupportedRegion(regionId: string, mapScale: RoomSettings['mapScale']): boolean {
  return REGION_PRESETS.some((p) => p.id === regionId && p.scale === mapScale);
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const rooms = new Map<string, Room>();

export class RoomError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export function normalizeCode(code: string): string {
  return code.trim().toUpperCase();
}

export function generateRoomCode(): string {
  const bytes = randomBytes(ROOM_CODE_LEN);
  let out = '';
  for (let i = 0; i < ROOM_CODE_LEN; i++) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return out;
}

export function generateUniqueRoomCode(): string {
  for (let i = 0; i < 100; i++) {
    const code = generateRoomCode();
    if (!rooms.has(code)) return code;
  }
  throw new RoomError('CODE_COLLISION', 'Could not generate a unique room code');
}

const MAP_SCALES = new Set(['WORLD', 'CONTINENT', 'COUNTRY', 'CITY']);
const MODES = new Set(['CLASSIC', '1V1', 'TEAMS']);

export function validateSettings(s: RoomSettings): string | null {
  if (!s || typeof s !== 'object') return 'Settings are required';
  if (!MAP_SCALES.has(s.mapScale)) return 'Invalid mapScale (WORLD|CONTINENT|COUNTRY|CITY)';
  if (typeof s.regionId !== 'string' || !isSupportedRegion(s.regionId.trim(), s.mapScale)) {
    return 'Unsupported region (pick a preset with Street View coverage for this map scale)';
  }
  if (!Number.isFinite(s.hidingTimeSec) || s.hidingTimeSec <= 0 || s.hidingTimeSec > 3600) {
    return 'hidingTimeSec must be 1..3600';
  }
  if (!Number.isFinite(s.seekingTimeSec) || s.seekingTimeSec <= 0 || s.seekingTimeSec > 3600) {
    return 'seekingTimeSec must be 1..3600';
  }
  if (!Number.isFinite(s.bonusTimeSec) || s.bonusTimeSec < 0 || s.bonusTimeSec > 600) {
    return 'bonusTimeSec must be 0..600';
  }
  if (!MODES.has(s.mode)) return 'Invalid mode (CLASSIC|1V1|TEAMS)';
  if (s.seekerId !== undefined && typeof s.seekerId !== 'string') return 'seekerId must be a string';
  return null;
}

export function validateDisplayName(name: string): string | null {
  if (typeof name !== 'string') return 'Display name is required';
  const t = name.trim();
  if (t.length === 0) return 'Display name is required';
  if (t.length > 20) return 'Display name must be ≤20 chars';
  return null;
}

export function defaultSettings(): RoomSettings {
  return {
    mapScale: 'WORLD',
    regionId: 'world',
    hidingTimeSec: 60,
    seekingTimeSec: 300,
    bonusTimeSec: 30,
    mode: 'CLASSIC',
  };
}

export function createRoom(ownerName: string, settings: RoomSettings): { room: Room; player: Player } {
  const nameErr = validateDisplayName(ownerName);
  if (nameErr) throw new RoomError('INVALID_NAME', nameErr);
  const settingsErr = validateSettings(settings);
  if (settingsErr) throw new RoomError('INVALID_SETTINGS', settingsErr);

  const code = generateUniqueRoomCode();
  const player: Player = {
    id: randomUUID(),
    name: ownerName.trim(),
    connected: true,
    score: 0,
  };
  const room: Room = {
    code,
    settings: { ...settings },
    players: new Map([[player.id, player]]),
    hides: new Map(),
    guesses: [],
    phase: 'LOBBY',
    roundNo: 0,
    ownerId: player.id,
    createdAtMs: Date.now(),
  };
  rooms.set(code, room);
  return { room, player };
}

export function getRoom(code: string): Room | undefined {
  return rooms.get(normalizeCode(code));
}

export function findPlayerByName(room: Room, name: string): Player | undefined {
  const t = name.trim().toLowerCase();
  for (const p of room.players.values()) {
    if (p.name.toLowerCase() === t) return p;
  }
  return undefined;
}

export function joinRoom(code: string, displayName: string): { room: Room; player: Player } {
  const room = getRoom(code);
  if (!room) throw new RoomError('ROOM_NOT_FOUND', `Room ${normalizeCode(code)} not found`);
  const nameErr = validateDisplayName(displayName);
  if (nameErr) throw new RoomError('INVALID_NAME', nameErr);

  const existing = findPlayerByName(room, displayName);
  if (existing) {
    if (!existing.connected) {
      throw new RoomError(
        'NAME_TAKEN_REJOIN_AVAILABLE',
        `"${existing.name}" is reserved for a disconnected player — use rejoin with the same code + name`,
      );
    }
    throw new RoomError('NAME_TAKEN', `"${existing.name}" is already in this room`);
  }
  if (room.players.size >= MAX_PLAYERS) {
    throw new RoomError('ROOM_FULL', `Room is full (max ${MAX_PLAYERS} players)`);
  }

  const player: Player = {
    id: randomUUID(),
    name: displayName.trim(),
    connected: true,
    score: 0,
  };
  room.players.set(player.id, player);
  return { room, player };
}

/**
 * Rejoin keeps the same seat (id, team, score) and flips connected=true.
 * With allowTakeover, a seat flagged connected may be re-claimed — the
 * caller must first verify the holding socket is dead (ghost phone /
 * dropped network), otherwise genuine duplicates would steal each other.
 */
export function rejoinRoom(
  code: string,
  displayName: string,
  opts?: { allowTakeover?: boolean },
): { room: Room; player: Player } {
  const room = getRoom(code);
  if (!room) throw new RoomError('ROOM_NOT_FOUND', `Room ${normalizeCode(code)} not found`);
  const nameErr = validateDisplayName(displayName);
  if (nameErr) throw new RoomError('INVALID_NAME', nameErr);

  const existing = findPlayerByName(room, displayName);
  if (!existing) throw new RoomError('NOT_IN_ROOM', `"${displayName.trim()}" has no seat in room ${room.code}`);
  if (existing.isBot) throw new RoomError('BOT_SEAT', 'Bot seats cannot be rejoined');
  if (existing.connected && !opts?.allowTakeover) {
    throw new RoomError('ALREADY_CONNECTED', `"${existing.name}" is already connected`);
  }
  existing.connected = true;
  return { room, player: existing };
}

/** Mark a player disconnected but keep their seat. Returns true if they were the seeker. */
export function markDisconnected(room: Room, playerId: string): { player: Player; wasSeeker: boolean } {
  const player = room.players.get(playerId);
  if (!player) throw new RoomError('NOT_IN_ROOM', 'Player not in room');
  const wasSeekerRole = isSeeker(room, playerId);
  player.connected = false;
  // Grace only matters when no seeker remains connected (Teams: teammates may cover).
  const wasSeeker = wasSeekerRole && !seekersOf(room).some((p) => p.connected);
  return { player, wasSeeker };
}

function normTeam(team: string | undefined): string {
  return (team ?? '').trim().toLowerCase();
}

/** Team of the picked seeker — in Teams mode the whole team seeks. */
export function seekerTeamOf(room: Room): string | undefined {
  const picked = room.settings.seekerId ? room.players.get(room.settings.seekerId) : undefined;
  const team = normTeam(picked?.team);
  return team || undefined;
}

/** All players in a seeker role (Teams: picked seeker's team; otherwise the picked player). */
export function seekersOf(room: Room): Player[] {
  if (room.settings.mode === 'TEAMS') {
    const team = seekerTeamOf(room);
    if (team) return [...room.players.values()].filter((p) => normTeam(p.team) === team);
  }
  const picked = room.settings.seekerId ? room.players.get(room.settings.seekerId) : undefined;
  return picked ? [picked] : [];
}

export function isSeeker(room: Room, playerId: string): boolean {
  return seekersOf(room).some((p) => p.id === playerId);
}

export function toClientRoom(room: Room): ClientRoom {
  return {
    code: room.code,
    settings: { ...room.settings },
    ownerId: room.ownerId,
    players: [...room.players.values()],
    playerCount: room.players.size,
    hideCount: room.hides.size,
    phase: room.phase,
    roundNo: room.roundNo,
    hidingEndsAtMs: room.hidingEndsAtMs,
    hidingFreezeAtMs: room.hidingFreezeAtMs,
    seekingEndsAtMs: room.seekingEndsAtMs,
  };
}

/** Lobby ops only make sense between rounds. */
export function requireIdlePhase(room: Room): void {
  if (room.phase !== 'LOBBY' && room.phase !== 'RESULTS') {
    throw new RoomError('ROUND_ACTIVE', `Round ${room.roundNo} is running — wait for results`);
  }
}

/**
 * Lock a hide from a server-resolved panorama location (v2 pin → roam → lock).
 * The caller resolves lat/lng from panoId itself — client coordinates are
 * never trusted. Re-locking overwrites (until the phase machine gates it).
 */
export function setHide(
  code: string,
  playerId: string,
  resolved: { panoId: string; lat: number; lng: number },
  nowMs: number = Date.now(),
): { room: Room; hide: Hide } {
  const room = getRoom(code);
  if (!room) throw new RoomError('ROOM_NOT_FOUND', `Room ${normalizeCode(code)} not found`);
  if (room.phase !== 'HIDING') throw new RoomError('WRONG_PHASE', 'Hides lock during the hiding phase only');
  if (room.hidingEndsAtMs !== undefined && nowMs > room.hidingEndsAtMs) {
    throw new RoomError('WRONG_PHASE', 'Hiding is closed');
  }
  const player = room.players.get(playerId);
  if (!player) throw new RoomError('NOT_IN_ROOM', 'Player not in room');
  if (!player.connected) throw new RoomError('OFFLINE', 'Disconnected players cannot lock a hide');
  if (isSeeker(room, playerId)) throw new RoomError('NOT_HIDER', 'Seekers do not hide');
  // Freeze: once the hiding timer ends, an already-locked hide cannot change.
  // Players who never locked may still use the overtime window (spec).
  if (
    room.hides.has(playerId) &&
    room.hidingFreezeAtMs !== undefined &&
    nowMs > room.hidingFreezeAtMs
  ) {
    throw new RoomError('HIDE_FROZEN', 'Your hide is frozen — the hiding timer has ended');
  }
  if (typeof resolved?.panoId !== 'string' || resolved.panoId.trim().length === 0) {
    throw new RoomError('INVALID_PANO', 'A Street View panorama is required to lock');
  }
  if (!Number.isFinite(resolved.lat) || resolved.lat < -90 || resolved.lat > 90) {
    throw new RoomError('INVALID_PIN', 'Latitude must be -90..90');
  }
  if (!Number.isFinite(resolved.lng) || resolved.lng < -180 || resolved.lng > 180) {
    throw new RoomError('INVALID_PIN', 'Longitude must be -180..180');
  }
  if (!isInRegion(room.settings.regionId, resolved.lat, resolved.lng)) {
    throw new RoomError('OUT_OF_REGION', 'Hide must be inside the selected region');
  }
  const hide: Hide = { playerId, lat: resolved.lat, lng: resolved.lng, panoId: resolved.panoId.trim() };
  room.hides.set(playerId, hide);
  return { room, hide };
}

/**
 * Anonymized teammate pins (rounded, no identity/panoId) so hiders can
 * avoid duplicate spots. Anti-cheat is out of scope for v1.
 */
export function anonymizedPins(room: Room): Array<{ lat: number; lng: number }> {
  const round3 = (n: number) => Math.round(n * 1000) / 1000;
  return [...room.hides.values()].map((h) => ({ lat: round3(h.lat), lng: round3(h.lng) }));
}

/** A seeker in this round: the picked player, or their whole team in Teams mode. */
function requireSeeker(room: Room, playerId: string | undefined): Player {
  const player = (playerId && room.players.get(playerId)) || null;
  if (!player) throw new RoomError('NOT_IN_ROOM', 'Player not in room');
  if (!player.connected) throw new RoomError('OFFLINE', 'Disconnected players cannot seek');
  if (!isSeeker(room, player.id)) throw new RoomError('NOT_SEEKER', 'Only the seeker can do this');
  return player;
}

function requireTargetHider(room: Room, targetHiderId: string): { target: Player; hide: Hide } {
  const target = room.players.get(targetHiderId);
  if (!target) throw new RoomError('NOT_IN_ROOM', 'Target hider not in room');
  if (target.id === room.settings.seekerId) throw new RoomError('SELF_GUESS', 'Cannot guess yourself');
  if (isSeeker(room, target.id)) throw new RoomError('NOT_HIDER', 'Cannot guess a fellow seeker');
  const hide = room.hides.get(targetHiderId);
  if (!hide) throw new RoomError('NO_HIDE', `${target.name} has no locked hide`);
  return { target, hide };
}

/** Seeking actions only make sense while the seeking clock runs. */
function requireSeekingPhase(room: Room): void {
  if (room.phase !== 'SEEKING') throw new RoomError('WRONG_PHASE', 'Seeking is not running');
}

/** Seeker opens a hider's locked panorama (panoId only — no coordinates leak). */
export function getHideForSeeker(
  code: string,
  seekerId: string | undefined,
  targetHiderId: string,
): { room: Room; target: Player; panoId: string } {
  const room = getRoom(code);
  if (!room) throw new RoomError('ROOM_NOT_FOUND', `Room ${normalizeCode(code)} not found`);
  requireSeekingPhase(room);
  requireSeeker(room, seekerId);
  const { target, hide } = requireTargetHider(room, targetHiderId);
  return { room, target, panoId: hide.panoId };
}

function checkGuessPin(lat: number, lng: number): void {
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) throw new RoomError('INVALID_PIN', 'Latitude must be -90..90');
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
    throw new RoomError('INVALID_PIN', 'Longitude must be -180..180');
  }
}

/**
 * Lock a guess from a server-resolved panorama location (v2 free-roam).
 * The caller resolves lat/lng from panoId itself — client coordinates are
 * never trusted. Scoring (haversine + thresholds) is unchanged.
 * Re-locking the same hider overwrites (until the phase machine gates it).
 */
export function setGuess(
  code: string,
  seekerId: string | undefined,
  targetHiderId: string,
  resolved: { panoId: string; lat: number; lng: number },
): { room: Room; guess: Guess; tier: Tier } {
  const room = getRoom(code);
  if (!room) throw new RoomError('ROOM_NOT_FOUND', `Room ${normalizeCode(code)} not found`);
  requireSeekingPhase(room);
  const seeker = requireSeeker(room, seekerId);
  const { hide } = requireTargetHider(room, targetHiderId);
  if (typeof resolved?.panoId !== 'string' || resolved.panoId.trim().length === 0) {
    throw new RoomError('INVALID_PANO', 'A panorama id is required');
  }
  checkGuessPin(resolved.lat, resolved.lng);
  const distanceKm = haversineKm(hide.lat, hide.lng, resolved.lat, resolved.lng);
  const { tier, points } = scoreGuess(distanceKm, room.settings.mapScale);
  const guess: Guess = {
    seekerId: seeker.id,
    targetHiderId,
    panoId: resolved.panoId.trim(),
    lat: resolved.lat,
    lng: resolved.lng,
    distanceKm,
    points,
  };
  const idx = room.guesses.findIndex(
    (g) => g.seekerId === seeker.id && g.targetHiderId === targetHiderId,
  );
  if (idx >= 0) room.guesses[idx] = guess;
  else room.guesses.push(guess);
  return { room, guess, tier };
}

function requireOwner(room: Room, requesterId: string | undefined): void {
  if (!requesterId || requesterId !== room.ownerId) {
    throw new RoomError('NOT_OWNER', 'Only the room owner can do this');
  }
}

/** Owner updates lobby settings. Seeker seat is kept only if still connected. */
export function updateSettings(
  code: string,
  requesterId: string | undefined,
  patch: Partial<RoomSettings>,
): { room: Room } {
  const room = getRoom(code);
  if (!room) throw new RoomError('ROOM_NOT_FOUND', `Room ${normalizeCode(code)} not found`);
  requireOwner(room, requesterId);
  requireIdlePhase(room);
  const merged: RoomSettings = { ...room.settings, ...patch, regionId: patch.regionId ?? room.settings.regionId };
  const err = validateSettings(merged);
  if (err) throw new RoomError('INVALID_SETTINGS', err);
  if (merged.seekerId !== undefined) {
    const seeker = room.players.get(merged.seekerId);
    if (!seeker || !seeker.connected) delete merged.seekerId;
  }
  room.settings = merged;
  return { room };
}

export type SeekerSelection = { mode: 'random' } | { playerId: string };

/** Owner assigns the seeker: random (connected players only) or explicit pick. */
export function pickSeeker(
  code: string,
  requesterId: string | undefined,
  sel: SeekerSelection,
): { room: Room; seeker: Player } {
  const room = getRoom(code);
  if (!room) throw new RoomError('ROOM_NOT_FOUND', `Room ${normalizeCode(code)} not found`);
  requireOwner(room, requesterId);
  requireIdlePhase(room);
  let seeker: Player | undefined;
  if ('playerId' in sel) {
    seeker = room.players.get(sel.playerId);
    if (!seeker) throw new RoomError('NOT_IN_ROOM', 'Player not in room');
    if (!seeker.connected) throw new RoomError('SEEKER_OFFLINE', 'Seeker must be a connected player');
    if (room.settings.mode === 'TEAMS' && !normTeam(seeker.team)) {
      throw new RoomError('SEEKER_NO_TEAM', 'In Teams mode the seeker must be on a team — assign one first');
    }
  } else {
    const connected = [...room.players.values()].filter((p) => p.connected);
    // Teams: the picked player's team seeks, so the pick must carry a team.
    const candidates =
      room.settings.mode === 'TEAMS' ? connected.filter((p) => normTeam(p.team)) : connected;
    if (candidates.length === 0) {
      throw new RoomError(
        'NO_CANDIDATES',
        room.settings.mode === 'TEAMS'
          ? 'No connected player is on a team — owner assigns teams first'
          : 'No connected players to pick from',
      );
    }
    seeker = candidates[randomBytes(1)[0] % candidates.length];
  }
  room.settings.seekerId = seeker.id;
  return { room, seeker };
}

/** Owner assigns (or clears with '') a player's team label. */
export function assignTeam(
  code: string,
  requesterId: string | undefined,
  playerId: string,
  team: string,
): { room: Room; player: Player } {
  const room = getRoom(code);
  if (!room) throw new RoomError('ROOM_NOT_FOUND', `Room ${normalizeCode(code)} not found`);
  requireOwner(room, requesterId);
  requireIdlePhase(room);
  const player = room.players.get(playerId);
  if (!player) throw new RoomError('NOT_IN_ROOM', 'Player not in room');
  const t = (team ?? '').trim();
  if (t.length > 12) throw new RoomError('INVALID_TEAM', 'Team name must be ≤12 chars');
  if (t === '') delete player.team;
  else player.team = t;
  return { room, player };
}

/** Owner adds a server-driven bot seat (lobby only, counts toward MAX_PLAYERS). */
export function addBot(
  code: string,
  requesterId: string | undefined,
  difficulty: BotDifficulty,
): { room: Room; player: Player } {
  const room = getRoom(code);
  if (!room) throw new RoomError('ROOM_NOT_FOUND', `Room ${normalizeCode(code)} not found`);
  requireOwner(room, requesterId);
  requireIdlePhase(room);
  if (!isBotDifficulty(difficulty)) {
    throw new RoomError('INVALID_DIFFICULTY', 'Bot difficulty must be EASY|MEDIUM|HARD');
  }
  if (room.players.size >= MAX_PLAYERS) {
    throw new RoomError('ROOM_FULL', `Room is full (max ${MAX_PLAYERS} players)`);
  }
  let name = '';
  for (let i = 1; i < 100 && !name; i++) {
    const candidate = `Bot ${i}`;
    if (!findPlayerByName(room, candidate)) name = candidate;
  }
  if (!name) throw new RoomError('INVALID_NAME', 'Could not allocate a bot name');
  const player: Player = {
    id: randomUUID(),
    name,
    connected: true,
    score: 0,
    isBot: true,
    botDifficulty: difficulty,
  };
  room.players.set(player.id, player);
  return { room, player };
}

/** Owner removes a bot seat; a bot holding the seeker slot releases it. */
export function removeBot(
  code: string,
  requesterId: string | undefined,
  playerId: string,
): { room: Room; player: Player } {
  const room = getRoom(code);
  if (!room) throw new RoomError('ROOM_NOT_FOUND', `Room ${normalizeCode(code)} not found`);
  requireOwner(room, requesterId);
  requireIdlePhase(room);
  const player = room.players.get(playerId);
  if (!player) throw new RoomError('NOT_IN_ROOM', 'Player not in room');
  if (!player.isBot) throw new RoomError('NOT_A_BOT', 'Only bot seats can be removed');
  room.players.delete(playerId);
  if (room.settings.seekerId === playerId) delete room.settings.seekerId;
  return { room, player };
}

export function closeRoom(code: string): boolean {
  return rooms.delete(normalizeCode(code));
}
