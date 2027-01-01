import { getSocket } from '../socket';
import { ensureSession, loadSession } from '../session';
import { regionCenter } from '../regions';
import { MapsError, debounce, loadMaps, panoExists } from '../maps';
import { isSeekerInRoom, type ClientRoom, type Guess, type Player } from '../types';
import { sfx } from '../sound';
import type { Socket } from 'socket.io-client';

interface AckRes {
  ok: boolean;
  panoId?: string;
  guess?: Guess;
  tier?: string;
  error?: string;
  code?: string;
}

function emitAck(socket: Socket, ev: string, payload: unknown): Promise<AckRes> {
  return new Promise((resolve) => {
    socket.emit(ev, payload, (res: AckRes) => resolve(res));
  });
}

function gmaps(): any | null {
  return (globalThis as { google?: { maps?: unknown } }).google?.maps ?? null;
}

/**
 * SeekView (v2 pin → roam → lock): hider list, hider panorama viewer with
 * full Street View navigation for reconnaissance, then a guess map to drop
 * a pin where the seeker thinks the hider is, an explorable guess panorama
 * around that pin, and `Lock Guess` bound to the guess viewer's current
 * panoId. Emits lockGuess({ code, targetHiderId, panoId }); the server
 * resolves coordinates itself. View state (panoId/heading/pitch/zoom) is
 * broadcast throttled (≤4/s) via seekerViewUpdate so hiders spectate.
 * Activates on the server `seeking:started` event (round flow);
 * `?view=seek` forces it visible for manual testing.
 */
export function SeekView(): HTMLElement {
  const socket = getSocket();
  const previewMode = new URLSearchParams(location.search).get('view') === 'seek';
  const el = document.createElement('section');
  el.hidden = !previewMode;

  let room: ClientRoom | null = null;
  let selectedId: string | null = null;
  let viewer: any | null = null;
  let currentPanoId: string | null = null;
  let guesses = new Map<string, Guess>();
  let noHide = new Set<string>();
  let seekEndsAtMs: number | null = null;
  // Throttle for seekerViewUpdate (spec: at most 4 updates/second per seeker).
  let viewLastSent = 0;
  let viewTimer: ReturnType<typeof setTimeout> | null = null;
  // Guess theory state: map pin + explorable panorama around it.
  let guessMap: any | null = null;
  let guessMarker: any | null = null;
  let guessMapReady = false;
  let guessMapError = '';
  let guessPin: { lat: number; lng: number } | null = null;
  let guessViewer: any | null = null;
  let guessPanoId: string | null = null;

  el.innerHTML = `
    <div class="card seek-card">
      <div class="phase-head">
        <div>
          <p class="eyebrow">Phase 03 / Seeking</p>
          <h2>Close in.</h2>
        </div>
        <div class="phase-tools">
          <div class="phase-clock" data-s="timer"></div>
          <button class="secondary" data-act="toggle-rail" data-s="rail-toggle">Hide targets</button>
        </div>
      </div>
      <p class="hint status-line" data-s="status">Waiting for the seeking phase…</p>
      <p class="hint me-line" data-s="me"></p>
      <div class="target-chips" data-s="chips"></div>
      <div class="seek-grid">
        <aside class="hunter-rail">
          <section class="module">
            <div class="module-head"><span>Targets</span><span class="mono">Hiders</span></div>
            <ul class="players" data-s="hiders"></ul>
            <p class="feed" data-s="activity"></p>
          </section>
        </aside>
        <div class="seek-main">
          <section class="module recon-module">
            <div class="module-head"><span>Captured panorama</span><span class="mono">Recon</span></div>
            <div class="pano-frame"><div data-s="pano"></div><div class="ops-compass" data-s="compass"><span data-s="compass-arrow">↑</span><small data-s="compass-deg">0°</small></div><div class="ops-feed" data-s="feed">FEED: NO TARGET SELECTED</div><div class="ops-corners"><i class="tl"></i><i class="tr"></i><i class="bl"></i><i class="br"></i></div></div>
            <p class="hint" data-s="viewline">Pick a hider to load their panorama.</p>
          </section>
          <section class="module guess-module" data-s="lockbox">
            <div class="module-head"><span>Guess vector</span><span class="mono">Lock</span></div>
            <p class="hint" data-s="lockline">Roam the hider's streets. When you have a theory, drop a pin, explore around it, then lock.</p>
            <div class="guess-grid">
              <div class="guess-cell">
                <div class="map-frame"><div data-s="gmap"></div></div>
                <p class="hint" data-s="guessline">Drop a pin where you think this hider is hiding.</p>
              </div>
              <div class="guess-cell">
                <div class="pano-frame"><div data-s="guesspano"></div></div>
              </div>
            </div>
            <div class="row">
              <button data-act="lock">Lock Guess</button>
            </div>
          </section>
          <p class="hint" data-s="result"></p>
          <p class="error" data-s="error"></p>
          <p class="notice" data-s="notice"></p>
        </div>
      </div>
    </div>`;

  const q = <T extends HTMLElement = HTMLElement>(sel: string): T => el.querySelector(sel) as T;
  const statusLine = q('[data-s="status"]');
  const meLine = q('[data-s="me"]');
  const timerLine = q('[data-s="timer"]');
  const hidersUl = q('[data-s="hiders"]');
  const activityLine = q('[data-s="activity"]');
  const lockBox = q('[data-s="lockbox"]');
  const panoDiv = q('[data-s="pano"]');
  const viewLine = q('[data-s="viewline"]');
  const guessMapDiv = q('[data-s="gmap"]');
  const guessLine = q('[data-s="guessline"]');
  const guessPanoDiv = q('[data-s="guesspano"]');
  const resultLine = q('[data-s="result"]');
  const errorLine = q('[data-s="error"]');
  const noticeLine = q('[data-s="notice"]');
  const lockBtn = q<HTMLButtonElement>('[data-act="lock"]');
  const railToggle = q<HTMLButtonElement>('[data-s="rail-toggle"]');
  const chipsDiv = q('[data-s="chips"]');
  const compassEl = q('[data-s="compass"]');
  const compassArrow = q('[data-s="compass-arrow"]');
  const compassDeg = q('[data-s="compass-deg"]');
  const feedEl = q('[data-s="feed"]');

  const code = () => loadSession()?.code ?? '';
  const myId = () => loadSession()?.playerId ?? null;
  const myName = () =>
    room?.players.find((p) => p.id === myId())?.name ?? loadSession()?.name ?? '';
  const isSeeker = () => isSeekerInRoom(room, myId());
  const hiders = (): Player[] => room?.players.filter((p) => !isSeekerInRoom(room, p.id)) ?? [];
  const seekingClosed = () => seekEndsAtMs !== null && Date.now() >= seekEndsAtMs;
  const nameOf = (id: string) => room?.players.find((p) => p.id === id)?.name ?? 'a hider';
  let activity = '';
  // Default to full-bleed street view (concept 2C); expandable back to the 2A sidebar.
  let railCollapsed = true;
  let lastTickSec = -1;

  function escapeHtml(s: string): string {
    return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
  }

  function render() {
    const seeker = room?.players.find((p) => p.id === room?.settings.seekerId);
    const spectate = !!room && !isSeeker() && !previewMode;
    el.classList.toggle('is-spectate', spectate);
    el.classList.toggle('rail-collapsed', railCollapsed);
    el.firstElementChild?.classList.toggle('rail-collapsed', railCollapsed);
    lockBox.style.display = spectate ? 'none' : '';
    compassEl.style.display = spectate ? 'none' : '';
    feedEl.style.display = spectate ? 'none' : '';
    railToggle.textContent = railCollapsed ? 'Show targets' : 'Hide targets';
    panoDiv.style.display = spectate ? 'none' : '';
    viewLine.style.display = spectate ? 'none' : '';
    meLine.textContent = room && myName() ? `Playing as ${myName()}.` : '';
    activityLine.textContent = room ? activity || 'Waiting for seeker activity…' : '';
    if (!room) {
      statusLine.textContent = 'Waiting for the seeking phase…';
    } else if (!isSeeker()) {
      statusLine.textContent = seeker
        ? `${seeker.name} is seeking — your panorama may be under review.`
        : 'Waiting for the seeking phase…';
    } else {
      const remaining = hiders().filter((h) => !guesses.has(h.id) && !noHide.has(h.id));
      statusLine.textContent =
        remaining.length === 0 && hiders().length > 0
          ? 'All hiders guessed.'
          : `Seeking as ${seeker?.name ?? 'seeker'} — ${remaining.length} hider(s) left to guess.`;
    }
    if (seekEndsAtMs !== null) {
      const left = Math.max(0, Math.ceil((seekEndsAtMs - Date.now()) / 1000));
      if (isSeeker() && left <= 5 && left > 0 && lastTickSec !== left) {
        lastTickSec = left;
        sfx.tick();
      }
      timerLine.textContent = seekingClosed() ? 'Seeking time expired.' : `Seeking ends in ${left}s`;
    } else {
      timerLine.textContent = '';
    }
    hidersUl.innerHTML = '';
    for (const h of hiders()) {
      const li = document.createElement('li');
      const g = guesses.get(h.id);
      const tags = [
        g ? `<span class="badge seeker">${g.points} pts</span>` : '',
        noHide.has(h.id) ? '<span class="badge offline">no hide</span>' : '',
        h.connected ? '' : '<span class="badge offline">offline</span>',
      ].join('');
      const btn = document.createElement('button');
      btn.className = 'secondary' + (h.id === selectedId ? ' sel' : '');
      btn.textContent = h.id === selectedId ? `Viewing: ${h.name}` : h.name;
      btn.disabled = !isSeeker();
      btn.addEventListener('click', () => void selectHider(h.id));
      li.appendChild(btn);
      li.insertAdjacentHTML('beforeend', ` ${tags}`);
      hidersUl.appendChild(li);
    }
    // Collapsed-rail target chips (full-bleed mode, concept 2C).
    chipsDiv.innerHTML = '';
    for (const h of hiders()) {
      const g = guesses.get(h.id);
      const chip = document.createElement('button');
      chip.className = 'secondary chip' + (h.id === selectedId ? ' sel' : '');
      chip.textContent = g ? `${h.name} — FOUND` : h.name;
      chip.disabled = !isSeeker();
      chip.addEventListener('click', () => void selectHider(h.id));
      chipsDiv.appendChild(chip);
    }
    const sel = hiders().find((h) => h.id === selectedId);
    feedEl.textContent = sel ? `FEED: ${sel.name.toUpperCase()} — STREET VIEW` : 'FEED: NO TARGET SELECTED';
    viewLine.textContent = sel
      ? `Viewing ${sel.name}'s panorama — roam it for clues, then pin your theory below.`
      : 'Pick a hider to load their panorama.';
    guessLine.textContent = !selectedId
      ? 'Pick a hider first, then drop a pin where you think they are hiding.'
      : guessPin
        ? `Theory pin: ${guessPin.lat.toFixed(5)}, ${guessPin.lng.toFixed(5)} — ${
            guessPanoId ? 'exploring its streets below.' : 'no Street View nearby, move the pin.'
          }`
        : 'Drop a pin where you think this hider is hiding.';
    const canLock = isSeeker() && !!selectedId && !!guessPanoId && !seekingClosed() && !guesses.has(selectedId);
    lockBtn.disabled = !canLock;
    if (guessMapError) errorLine.textContent = guessMapError;
  }

  /** Make sure the Maps JS API is available for the panorama viewer. */
  function ensureApi() {
    void loadMaps().catch((e) => {
      errorLine.textContent =
        e instanceof MapsError && e.code === 'MISSING_KEY'
          ? 'Set VITE_MAPS_API_KEY in .env (see README) to load Street View.'
          : `Street View failed to load (${e instanceof Error ? e.message : 'unknown error'})`;
      render();
    });
  }

  /** Guess map: drop a pin where the seeker thinks the selected hider is. */
  function ensureGuessMap() {
    if (guessMapReady || guessMapError) return;
    const maps = gmaps();
    if (!maps) {
      guessMapError = 'Map is not loaded yet — open a hider first.';
      render();
      return;
    }
    const c = regionCenter(room?.settings.regionId);
    guessMap = new maps.Map(guessMapDiv, {
      center: { lat: c.lat, lng: c.lng },
      zoom: c.zoom,
      clickableIcons: false,
    });
    guessMarker = new maps.Marker({ map: guessMap, draggable: true, visible: false });
    guessMarker.addListener('dragend', () => {
      const pos = guessMarker.getPosition();
      if (pos && isSeeker() && !seekingClosed() && selectedId) {
        void debouncedGuessPin(pos.lat(), pos.lng());
      }
    });
    guessMap.addListener('click', (e: { latLng?: { lat(): number; lng(): number } | null }) => {
      if (!e.latLng || !isSeeker() || seekingClosed() || !selectedId) return;
      void setGuessPin({ lat: e.latLng.lat(), lng: e.latLng.lng() });
    });
    guessMapReady = true;
    render();
  }

  const debouncedGuessPin = debounce((lat: number, lng: number) => {
    void setGuessPin({ lat, lng });
  }, 400);

  async function setGuessPin(next: { lat: number; lng: number }) {
    guessPin = next;
    guessPanoId = null;
    guessViewer = null;
    guessPanoDiv.innerHTML = '';
    guessMarker?.setPosition(next);
    guessMarker?.setVisible(true);
    render();
    // Let hiders spectate the pin drop (coarse region broadcast).
    if (selectedId && isSeeker()) {
      socket.emit('previewGuess', { code: code(), targetHiderId: selectedId, lat: next.lat, lng: next.lng });
    }
    try {
      const id = await panoExists(next.lat, next.lng);
      // Ignore stale responses after the pin moved on.
      if (!guessPin || Math.abs(guessPin.lat - next.lat) > 1e-9 || Math.abs(guessPin.lng - next.lng) > 1e-9) return;
      if (id) {
        sfx.dropPin();
        showGuessPano(id);
      }
      render();
    } catch (e) {
      errorLine.textContent = `Street View check failed (${e instanceof Error ? e.message : 'unknown error'})`;
      render();
    }
  }

  /**
   * Explorable panorama around the seeker's pin. Tracks its panoId as the
   * seeker roams — that pano is what Lock Guess submits.
   */
  function showGuessPano(id: string) {
    const maps = gmaps();
    if (!maps) {
      errorLine.textContent = 'Map is not loaded yet.';
      return;
    }
    try {
      guessViewer = new maps.StreetViewPanorama(guessPanoDiv, {
        pano: id,
        pov: { heading: 0, pitch: 0 },
        zoom: 1,
        linksControl: true,
        addressControl: false,
        clickToGo: true,
      });
      guessPanoId = id;
      guessViewer.addListener('pano_changed', () => {
        try {
          const panoNext = guessViewer.getPano();
          if (typeof panoNext === 'string' && panoNext.length > 0 && panoNext !== guessPanoId) {
            guessPanoId = panoNext;
            render();
          }
        } catch {
          // Ignore pano probe errors.
        }
      });
      guessViewer.addListener('status_changed', () => {
        try {
          if (guessViewer.getStatus() !== 'OK') {
            errorLine.textContent = `Guess panorama failed to load (${guessViewer.getStatus()}).`;
          }
        } catch {
          // Ignore status probe errors.
        }
      });
    } catch (e) {
      errorLine.textContent = `Guess panorama failed to load (${e instanceof Error ? e.message : 'unknown error'}).`;
    }
  }

  async function selectHider(id: string) {
    errorLine.textContent = '';
    resultLine.textContent = '';
    const res = await emitAck(socket, 'viewHide', { code: code(), targetHiderId: id });
    if (!res.ok || !res.panoId) {
      if (res.code === 'NO_HIDE') {
        noHide.add(id);
        errorLine.textContent = 'That hider has no locked hide.';
        render();
        return;
      }
      errorLine.textContent = res.error ?? 'Could not load panorama';
      return;
    }
    selectedId = id;
    viewer = null;
    currentPanoId = null;
    resetGuessTheory();
    sfx.select();
    ensureApi();
    if (!showPanoById(res.panoId)) return;
    queueViewUpdate();
    render();
  }

  /** Clear the pin + guess explorer (hider switch, round start). */
  function resetGuessTheory() {
    guessPin = null;
    guessPanoId = null;
    guessViewer = null;
    guessPanoDiv.innerHTML = '';
    guessMarker?.setVisible(false);
  }

  /**
   * Render a hider's panorama with full navigation (movement arrows +
   * click-to-go, no radius restriction). Tracks the currently loaded
   * panoId as the seeker roams for the spectate feed.
   */
  function showPanoById(id: string): boolean {
    const maps = gmaps();
    if (!maps) {
      errorLine.textContent = 'Map is not loaded yet.';
      return false;
    }
    try {
      viewer = new maps.StreetViewPanorama(panoDiv, {
        pano: id,
        pov: { heading: 0, pitch: 0 },
        zoom: 1,
        linksControl: true,
        addressControl: false,
        clickToGo: true,
      });
      currentPanoId = id;
      viewer.addListener('pano_changed', () => {
        try {
          const next = viewer.getPano();
          if (typeof next === 'string' && next.length > 0 && next !== currentPanoId) {
            currentPanoId = next;
            render();
            queueViewUpdate();
          }
        } catch {
          // Ignore pano probe errors.
        }
      });
      viewer.addListener('pov_changed', () => queueViewUpdate());
      viewer.addListener('zoom_changed', () => queueViewUpdate());
      viewer.addListener('status_changed', () => {
        try {
          if (viewer.getStatus() !== 'OK') {
            errorLine.textContent = `Panorama failed to load (${viewer.getStatus()}).`;
          }
        } catch {
          // Ignore status probe errors.
        }
      });
      return true;
    } catch (e) {
      errorLine.textContent = `Panorama failed to load (${e instanceof Error ? e.message : 'unknown error'}).`;
      return false;
    }
  }

  /**
   * Broadcast current view state to hiders (fire-and-forget). Leading +
   * trailing throttle at 250ms keeps it at most 4 updates/second.
   */
  function sendViewUpdate() {
    if (!isSeeker() || !selectedId || !currentPanoId || seekingClosed()) return;
    let pov: { heading: unknown; pitch: unknown } | null = null;
    let zoom: unknown = null;
    try {
      pov = viewer?.getPov?.() ?? null;
      zoom = viewer?.getZoom?.() ?? null;
    } catch {
      return;
    }
    const heading = pov && typeof pov.heading === 'number' ? pov.heading : NaN;
    const pitch = pov && typeof pov.pitch === 'number' ? pov.pitch : NaN;
    if (!Number.isFinite(heading) || !Number.isFinite(pitch) || typeof zoom !== 'number' || !Number.isFinite(zoom)) return;
    compassArrow.style.transform = `rotate(${heading}deg)`;
    compassDeg.textContent = `${Math.round(((heading % 360) + 360) % 360)}°`;
    socket.emit('seekerViewUpdate', {
      code: code(),
      targetHiderId: selectedId,
      panoId: currentPanoId,
      heading,
      pitch,
      zoom,
    });
  }

  function queueViewUpdate() {
    if (!isSeeker() || !selectedId || !currentPanoId || seekingClosed()) return;
    const elapsed = Date.now() - viewLastSent;
    if (elapsed >= 250 && !viewTimer) {
      viewLastSent = Date.now();
      sendViewUpdate();
    } else if (!viewTimer) {
      viewTimer = setTimeout(() => {
        viewTimer = null;
        viewLastSent = Date.now();
        sendViewUpdate();
      }, Math.max(0, 250 - elapsed));
    }
    // Otherwise a trailing send is already scheduled and picks up latest state.
  }

  async function doLock() {
    errorLine.textContent = '';
    if (!selectedId || !guessPanoId) return;
    const res = await emitAck(socket, 'lockGuess', {
      code: code(),
      targetHiderId: selectedId,
      panoId: guessPanoId,
    });
    if (!res.ok || !res.guess) {
      sfx.error();
      errorLine.textContent = res.error ?? 'Lock failed';
      return;
    }
    if (res.tier === 'FOUND') sfx.found();
    else if (res.tier === 'PARTIAL') sfx.partial();
    else sfx.miss();
    guesses.set(selectedId, res.guess);
    resultLine.textContent =
      `${res.tier} — ${res.guess.points} pts (${res.guess.distanceKm.toFixed(2)} km).`;
    // Advance to the next unguessed hider with a hide.
    const next = hiders().find((h) => !guesses.has(h.id) && !noHide.has(h.id) && h.id !== selectedId);
    render();
    if (next) void selectHider(next.id);
  }

  el.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest('[data-act]') as HTMLElement | null;
    if (!btn) return;
    if (btn.getAttribute('data-act') === 'lock') void doLock();
    if (btn.getAttribute('data-act') === 'toggle-rail') {
      railCollapsed = !railCollapsed;
      el.classList.toggle('rail-collapsed', railCollapsed);
      render();
    }
  });

  socket.on('room:state', (payload: { room: ClientRoom }) => {
    if (payload.room.code === code()) {
      room = payload.room;
      render();
    }
  });
  socket.on('seeking:started', (payload: { roomCode: string; deadlineMs: number }) => {
    if (payload.roomCode !== code()) return;
    el.hidden = false;
    guesses = new Map();
    noHide = new Set();
    selectedId = null;
    viewer = null;
    currentPanoId = null;
    panoDiv.innerHTML = '';
    resetGuessTheory();
    railCollapsed = true;
    lastTickSec = -1;
    seekEndsAtMs = payload.deadlineMs;
    ensureApi();
    ensureGuessMap();
    render();
  });
  socket.on('guess:locked', (payload: { roomCode: string; guess: Guess; tier: string }) => {
    if (payload.roomCode !== code()) return;
    // Other seeker's lock (own lock already sounded in doLock).
    if (payload.guess.seekerId !== myId()) {
      if (payload.tier === 'FOUND') sfx.found();
      else if (payload.tier === 'PARTIAL') sfx.partial();
      else sfx.miss();
    }
    guesses.set(payload.guess.targetHiderId, payload.guess);
    activity =
      `Seeker: ${payload.tier} on ${nameOf(payload.guess.targetHiderId)} ` +
      `+${payload.guess.points} pts (${payload.guess.distanceKm.toFixed(2)} km).`;
    render();
  });
  socket.on('seeker:viewing', (payload: { roomCode: string; targetHiderId: string }) => {
    if (payload.roomCode !== code()) return;
    activity = `Seeker is viewing ${nameOf(payload.targetHiderId)}.`;
    render();
  });
  socket.on(
    'seeker:guessing',
    (payload: { roomCode: string; targetHiderId: string; region: { lat: number; lng: number } }) => {
      if (payload.roomCode !== code()) return;
      activity =
        `Seeker guess pin near ${payload.region.lat}, ${payload.region.lng} ` +
        `for ${nameOf(payload.targetHiderId)}.`;
      render();
    },
  );
  socket.on('seeking:time-updated', (payload: { roomCode: string; deadlineMs: number; bonusSec: number }) => {
    if (payload.roomCode !== code()) return;
    seekEndsAtMs = payload.deadlineMs;
    noticeLine.textContent = `Seeker found a hider — +${payload.bonusSec}s on the clock.`;
    render();
  });
  socket.on('hiding:started', (payload: { roomCode: string }) => {
    if (payload.roomCode !== code() || previewMode) return;
    el.hidden = true;
  });
  socket.on('round:ended', (payload: { roomCode: string }) => {
    if (payload.roomCode !== code() || previewMode) return;
    el.hidden = true;
  });

  setInterval(() => {
    if (seekEndsAtMs !== null && !el.hidden) render();
  }, 500);
  if (previewMode) {
    ensureApi();
    ensureGuessMap();
  }
  // Rebind this tab's seat after reload/reconnect; then refresh.
  void ensureSession(socket).then((r) => {
    if (r.session && !r.restored) {
      errorLine.textContent = 'Session not restored — rejoin from the lobby if seeking stops working.';
    }
    render();
  });
  socket.on('reconnect', () => {
    void ensureSession(socket).then(() => render());
  });
  render();
  return el;
}
