# GeoHideNSeek v1 Spec

## Problem Statement
Casual friend groups and map enthusiasts want a social geography game where the challenge comes from outsmarting each other, not from a random drop. GeoGuessr proves panoramas are fun, but the location is random. Create GeoHideNSeek to let one player (or team) hide anywhere on a real-world map and a seeker track them down from their panoramic view. Success for v1 is a locally runnable multiplayer MVP: create room with code → hide with timer → seek with timer → score → repeat with a persistent scoreboard.

## Acceptance Criteria
- **Rooms:** When an owner creates a room, the system shall generate a 6-char room code and owner-configurable settings. When a player joins with code + display name, the system shall add them without login. Support max 10 players per room.
- **Modes:** When a game starts, the system shall support Classic (1 seeker vs 2-9 hiders), 1v1 (1 vs 1), Teams (N seekers vs M hiders, teams assigned by owner).
- **Seeker assignment:** When a round starts, the system shall assign seeker randomly or by owner pick. The system shall never assign a disconnected player as seeker.
- **Map selection:** When the owner selects a region, the system shall restrict choices to regions with verified Street View coverage (World / Continent / Country / City preset). Reject custom regions without coverage.
- **Hiding:** When the hiding phase starts, the system shall show hiders a zoomable map + timer + `Check Street View` + `Lock Hide`. The system shall allow Lock only if Street View panorama exists within 50m of the pin. The pin shall freeze at timer end. When a hider fails to lock, the system shall grant 10s overtime, then exclude that hider from the round.
- **Hider visibility:** When hiders pick spots, the system shall show anonymized teammate pins to other hiders to avoid duplicates.
- **Seeking:** When the seeking phase starts, the system shall show the seeker a hider list. When the seeker clicks a hider, the system shall show that hider's locked panorama (interactive pan/zoom, no movement). The system shall allow the seeker to place/check a map pin + `Check Street View` + `Lock Guess` per hider until time expires or all hiders are guessed.
- **Found / scoring:** When a guess locks, the system shall compute haversine distance and award points using `config/scoring.ts` thresholds. Use these defaults (tune later):
  - World: Found ≤10km (1000 pts), Partial ≤50km (scaled 100-999), Miss >50km (0)
  - Continent: Found ≤5km, Partial ≤25km
  - Country: Found ≤2km, Partial ≤10km
  - City: Found ≤0.5km, Partial ≤2km
  When a hider remains unfound at round end, the system shall award that hider 500 pts. When a seeker finds a hider, the system shall add `bonusTimeSec` (default 30s) to the seeking clock.
- **Seeker visibility:** During seeking, the system shall broadcast the seeker's currently viewed hider ID and guess-pin region to hiders (spectate mode).
- **Timers:** When hiding or seeking time expires, the system shall auto-lock state and score the round as-is. When the seeker disconnects, the system shall pause 30s, then end the round and score as-is. When a hider disconnects, the system shall keep their seat and allow rejoin next round with the same code + name.
- **Scoreboard:** When a round ends, the system shall show per-guess distance, points, and running totals. The room shall persist until the owner closes it.

## Technical Design
Create a monorepo with a real-time client + server. Keep dependencies minimal.

**Architecture:** Create a Node.js + TypeScript WebSocket server to own all game state, timers, and scoring. Create a static SPA client to render Maps, Panoramas, and game phases. Store rooms in-memory (no DB for v1). Gate every state transition on the server.

**Create these files/components:**
- `server/index.ts` — Create Express + Socket.io host to manage `createRoom`, `joinRoom`, `rejoin`, `startRound`, `lockHide`, `lockGuess`, `endRound`.
- `server/rooms.ts` — Create Room store to track players, connection status, teams, scores.
- `server/game.ts` — Create phase machine (`LOBBY → HIDING → SEEKING → RESULTS → LOBBY`) to enforce timers and overtime/disconnect rules.
- `server/scoring.ts` — Create `scoreGuess(distanceKm, mapScale)` to return `{tier: FOUND|PARTIAL|MISS, points}`.
- `config/scoring.ts` — Create tunable distance thresholds and points to allow tweaking without code changes.
- `client/app/` — Create `LobbyView`, `HideView` (map + panorama check), `SeekView` (hider list + hide panorama + guess map), `ResultsView` (scoreboard).
- `client/maps.ts` — Create wrapper for Maps JS API + Street View Service to validate `panoExists(lat,lng)` before any lock.

**Data contracts:** Implement these shapes exactly:
```ts
RoomSettings { mapScale: 'WORLD'|'CONTINENT'|'COUNTRY'|'CITY', regionId: string, hidingTimeSec: number, seekingTimeSec: number, bonusTimeSec: number, mode: 'CLASSIC'|'1V1'|'TEAMS', seekerId?: string }
Player { id: string, name: string, team?: string, connected: bool, score: number }
Hide { playerId: string, lat: number, lng: number, panoId: string }
Guess { seekerId: string, targetHiderId: string, lat: number, lng: number, distanceKm: number, points: number }
```

## Constraints & Guardrails
- Enforce Street View-only hides. Do NOT allow a lock without a `panoId`. Do NOT support maps without coverage.
- Keep login optional. Do NOT build accounts, passwords, OAuth, or persistent stats in v1.
- Use Google Maps Platform (Maps JS + Street View) with server key restriction and client key restriction. Do NOT use Google AI Studio for maps — it provides no map tiles or panoramas.
- Keep the stack simple: TypeScript, one backend, one SPA, in-memory state. Do NOT introduce Postgres/Redis/Docker/K8s in v1.
- Do NOT build anti-cheat, chat, custom map uploads, or mobile-native apps in v1. Ignore reverse-image search and voice-chat collusion.
- Do NOT exceed Maps free-tier blindly. Cache `panoExists` checks and debounce panorama loads.

## Implementation Plan
- [ ] Scaffold monorepo with `client/`, `server/`, `config/scoring.ts`, README + `.env.example` for `MAPS_API_KEY`.
- [ ] Implement `rooms.ts` + socket events for create/join/rejoin/disconnect with 30s seeker grace.
- [ ] Implement lobby UI with room code share, settings form, mode select, random/owner seeker pick, team assign.
- [ ] Implement `maps.ts` pano validator + `HideView` with map, timer, check-view, lock-hide, 10s overtime skip.
- [ ] Implement `SeekView` with hider list, locked panorama viewer, guess map, lock-guess, live seeker-activity broadcast.
- [ ] Implement `scoring.ts` + bonus-time logic + `ResultsView` scoreboard.
- [ ] Implement 1v1 and Teams assignment and multi-seeker guess handling.
- [ ] Add disconnect/rejoin flow and owner-close room.
- [ ] Verify local multiplayer via two browsers + incognito and document LAN test steps.

## Definition of Done
- Run `npm install && npm run dev` locally to launch server + client with only `MAPS_API_KEY` required.
- Pass manual E2E: create room → 3 clients join via code → set World map, 60s hide, 300s seek → all hiders lock Street View spots → seeker locks 1+ guesses → verify distances, points, bonus time, scoreboard → start next round → test 1v1 and Teams modes.
- Pass timeout tests: hider no-lock → 10s overtime → skipped; seeker timeout → scored as-is; seeker disconnect 30s → round ends; hider disconnect → rejoins next round.
- Deliver README with setup, Maps Platform billing/free-tier note, LAN testing (same Wi-Fi via `http://<host-ip>:3000` + 2 incognito windows), and scoring tuning guide.
- Hand to coding agent with no open questions on modes, timers, scoring, or disconnects.

## v2: Free-Roam Seeking & Live Spectate

### Problem Statement
Seeking currently locks the seeker to one static panorama per hider with no movement, and hiders get almost no visibility into what the seeker is doing while they wait. Update seeking to let the seeker navigate freely through Street View like GeoGuessr, lock their guess directly from wherever they end up, and broadcast their live panorama view to hiders so watching the seek is actually engaging.

### Acceptance Criteria
- When the seeker is viewing a hider's panorama, the system shall allow free navigation to adjacent panoramas via Street View's built-in movement controls, with no radius restriction.
- The system shall remove the separate map-pin guessing step. When the seeker clicks `Lock Guess`, the system shall use their current panorama's location as the guess, with no additional pin placement required.
- When the seeker moves, pans, or zooms, the system shall broadcast their current view state (`panoId`, heading, pitch, zoom) to every hider in the room, throttled to at most 4 updates/second per seeker.
- Hiders in spectate mode shall render the seeker's live panorama feed read-only, matching the broadcast view state, not just a position indicator.
- The system shall keep computing score the same way as before (haversine distance from guess location to the hider's actual `lat/lng`, scored against the existing `config/scoring.ts` thresholds) — only the source of the guess location changes.

### Technical Design
**Data contract change:** Add `panoId` to `Guess` for traceability; `lat`/`lng` are unchanged in shape but are now resolved from the locked panorama rather than a map pin.
```ts
Guess { seekerId: string, targetHiderId: string, panoId: string, lat: number, lng: number, distanceKm: number, points: number }
```

**New socket event:** `seekerViewUpdate` — seeker-to-server-to-room, payload `{ panoId: string, heading: number, pitch: number, zoom: number }`, throttled client-side before emit.

**Files touched:**
- `client/app/SeekView` — remove map-pin guess UI; wire Street View's navigation arrows; add `Lock Guess` bound to the currently loaded `panoId`.
- `client/app/HideView` or a new spectate component — render the broadcast `seekerViewUpdate` state as a read-only live panorama for hiders.
- `client/maps.ts` — add a helper to resolve `lat/lng` for a given `panoId`.
- `server/index.ts` — handle `seekerViewUpdate` (relay to room, server does not need to persist every frame); update the `lockGuess` handler.
- `server/game.ts` / `server/scoring.ts` — score using server-resolved coordinates, not client-submitted ones (see guardrail below).

### Constraints & Guardrails
- Do NOT trust a client-submitted `lat/lng` for scoring. On `Lock Guess`, the server shall resolve the authoritative location from `panoId` itself (Street View Service lookup), the same way `Hide` locations are already validated, so a client can't spoof coordinates to cheat.
- Debounce navigation clicks client-side so rapid clicking doesn't fire a new panorama load per pixel of movement; this directly controls Street View API cost under free-roam.
- Do NOT persist every `seekerViewUpdate` frame server-side — relay only, no history needed for v1.
- Flag for testing, don't fix blind: Street View panorama coordinates can be offset a few meters from true GPS location, which matters most for the City tier's tight 0.5km Found threshold — verify in practice before assuming the threshold is still right.

### Implementation Plan
- [ ] Add `maps.ts` helper to resolve `lat/lng` from a `panoId`.
- [ ] Remove map-pin guess UI from `SeekView`; wire Street View navigation + `Lock Guess` on current `panoId`.
- [ ] Add `seekerViewUpdate` event: throttled emit (seeker) → relay (server) → render (hider spectate view).
- [ ] Update server `lockGuess` handler to resolve coordinates server-side from `panoId`, not from client payload.
- [ ] Add debounce on navigation input to control panorama load rate.
- [ ] Test: City-tier Found threshold against real panorama offset; adjust `config/scoring.ts` if needed.
- [ ] Verify two-browser E2E: seeker free-roams, hider watches live feed update in near-real time, lock produces correct score.