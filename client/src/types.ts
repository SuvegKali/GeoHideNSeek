// Shared client-side shapes — mirrors server/rooms.ts contracts exactly.
export type MapScale = 'WORLD' | 'CONTINENT' | 'COUNTRY' | 'CITY';
export type GameMode = 'CLASSIC' | '1V1' | 'TEAMS';
export type BotDifficulty = 'EASY' | 'MEDIUM' | 'HARD';

export interface RoomSettings {
  mapScale: MapScale;
  regionId: string;
  hidingTimeSec: number;
  seekingTimeSec: number;
  bonusTimeSec: number;
  mode: GameMode;
  seekerId?: string;
}

export interface Player {
  id: string;
  name: string;
  team?: string;
  connected: boolean;
  score: number;
  isBot?: boolean;
  botDifficulty?: BotDifficulty;
}

export interface Guess {
  seekerId: string;
  targetHiderId: string;
  lat: number;
  lng: number;
  distanceKm: number;
  points: number;
}

export type Phase = 'LOBBY' | 'HIDING' | 'SEEKING' | 'RESULTS';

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

/** Mirror of server isSeeker: Teams mode — the picked seeker's whole team seeks. */
export function isSeekerInRoom(room: ClientRoom | null | undefined, playerId: string | null | undefined): boolean {
  if (!room || !playerId) return false;
  const picked = room.players.find((p) => p.id === room.settings.seekerId);
  if (room.settings.mode === 'TEAMS') {
    const team = (picked?.team ?? '').trim().toLowerCase();
    if (team) {
      const me = room.players.find((p) => p.id === playerId);
      return (me?.team ?? '').trim().toLowerCase() === team;
    }
  }
  return room.settings.seekerId === playerId;
}
