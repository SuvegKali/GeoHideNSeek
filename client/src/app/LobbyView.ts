import { getSocket } from '../socket';
import { loadSession, saveSession } from '../session';
import { MODE_INFO, regionsFor, type RegionPreset } from '../regions';
import { isSeekerInRoom, type ClientRoom, type GameMode, type MapScale, type Player, type BotDifficulty } from '../types';
import type { Socket } from 'socket.io-client';

interface AckRes {
  ok: boolean;
  room?: ClientRoom;
  player?: Player;
  error?: string;
  code?: string;
}

function emitAck(socket: Socket, ev: string, payload: unknown): Promise<AckRes> {
  return new Promise((resolve) => {
    socket.emit(ev, payload, (res: AckRes) => resolve(res));
  });
}

function num(value: string, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** Lobby: entry (create/join) + room (code share, settings, seeker pick, teams). */
export function LobbyView(): HTMLElement {
  const socket = getSocket();
  const el = document.createElement('section');

  let room: ClientRoom | null = null;
  let myId: string | null = loadSession()?.playerId ?? null;
  let settingsDirty = false;

  el.innerHTML = `
    <div class="card entry-card" data-part="entry">
      <div class="hero-copy">
        <p class="eyebrow">Field briefing / 01</p>
        <h2 class="hero-title">Disappear.<br /><span class="outline">Then</span><br /><em>watch them hunt.</em></h2>
        <p class="hero-lede">A social geography standoff. Drop somewhere real on Street View, lock your panorama, and let the seeker try to close the distance.</p>
        <ol class="brief-list">
          <li><span>01</span><div><b>Drop</b>Pin a place with Street View. Roam before you commit.</div></li>
          <li><span>02</span><div><b>Roam</b>The seeker follows linked panoramas, hunting for clues.</div></li>
          <li><span>03</span><div><b>Score</b>Distance decides. Precision pays. Survival pays more.</div></li>
        </ol>
        <div class="hero-stamp">
          <span>No accounts</span>
          <span>No random drops</span>
          <span>6-char rooms</span>
        </div>
      </div>
      <div class="entry-console">
        <div class="console-head"><span>Access terminal</span><span class="mono">/ 0x01</span></div>
        <div class="row">
          <div class="field"><label>Display name</label><input data-f="name" maxlength="20" placeholder="e.g. Atlas" /></div>
          <div class="field"><label>Room code</label><input data-f="code" maxlength="6" placeholder="ABC123" style="text-transform:uppercase" /></div>
        </div>
        <div class="row" style="margin-top:12px">
          <button data-act="join">Join room</button>
          <button data-act="rejoin" class="secondary">Rejoin</button>
        </div>
        <div class="rule"></div>
        <h3>Create a room</h3>
        <div data-f="create-settings"></div>
        <div class="row" style="margin-top:12px">
          <button data-act="create">Create room</button>
        </div>
        <div class="rule"></div>
        <h3>Play vs bot</h3>
        <div class="row">
          <div class="field"><label>Bot difficulty</label><select data-f="quick-bot-diff">
            <option value="EASY">Easy</option>
            <option value="MEDIUM" selected>Medium</option>
            <option value="HARD">Hard</option>
          </select></div>
        </div>
        <div class="row" style="margin-top:10px">
          <button data-act="quick-bot-hide" class="secondary">I hide · bot seeks</button>
          <button data-act="quick-bot-seek" class="secondary">I seek · bot hides</button>
        </div>
        <p class="hint">Quick 1v1 with the settings above — starts immediately.</p>
        <p class="error" data-f="entry-error"></p>
      </div>
    </div>
    <div class="card room-card" data-part="room" hidden>
      <div class="room-top">
        <div class="room-id">
          <p class="eyebrow">Live session</p>
          <div class="room-code" data-f="room-code"></div>
          <p class="share-line" data-f="share-hint"></p>
        </div>
        <div class="room-top-right">
          <ol class="steps" data-f="steps" aria-label="Round progress">
            <li data-phase="LOBBY">Lobby</li>
            <li data-phase="HIDING">Hide</li>
            <li data-phase="SEEKING">Seek</li>
            <li data-phase="RESULTS">Score</li>
          </ol>
          <div class="row room-actions">
            <button data-act="copy" class="secondary">Copy code</button>
            <button data-act="leave" class="secondary">Leave</button>
            <button data-act="close" class="secondary" data-f="close-btn" hidden>Close room</button>
          </div>
        </div>
      </div>
      <div class="room-grid">
        <aside class="room-side">
          <section class="block">
            <h3>Players</h3>
            <ul class="players" data-f="players"></ul>
          </section>
          <section class="block">
            <h3>Bots</h3>
            <div class="stack" data-f="bot-controls">
              <div class="field"><label>Difficulty</label><select data-f="bot-diff">
                <option value="EASY">Easy</option>
                <option value="MEDIUM" selected>Medium</option>
                <option value="HARD">Hard</option>
              </select></div>
              <button data-act="add-bot" class="secondary">Add bot</button>
            </div>
            <p class="hint" data-f="bot-hint"></p>
          </section>
          <section class="block">
            <h3>Seeker</h3>
            <div class="seeker-line">
              <span data-f="seeker-line" class="hint"></span>
              <button data-act="random-seeker" class="secondary" data-f="random-btn" hidden>Pick random seeker</button>
            </div>
          </section>
        </aside>
        <section class="room-main">
          <h3 data-f="settings-title">Settings</h3>
          <div data-f="room-settings"></div>
          <div class="row" style="margin-top:12px">
            <button data-act="save" data-f="save-btn" hidden>Save settings</button>
            <button data-act="start" data-f="start-btn" hidden>Start round</button>
          </div>
          <p class="hint" data-f="mode-hint"></p>
          <p class="error" data-f="room-error"></p>
          <p class="notice" data-f="room-notice"></p>
        </section>
      </div>
    </div>`;

  const q = <T extends HTMLElement = HTMLElement>(sel: string): T => el.querySelector(sel) as T;
  const entry = q('[data-part="entry"]');
  const roomCard = q('[data-part="room"]');
  const nameInput = q<HTMLInputElement>('[data-f="name"]');
  const codeInput = q<HTMLInputElement>('[data-f="code"]');
  const entryError = q('[data-f="entry-error"]');
  const roomError = q('[data-f="room-error"]');
  const roomNotice = q('[data-f="room-notice"]');
  const playersUl = q('[data-f="players"]');
  const seekerLine = q('[data-f="seeker-line"]');
  const modeHint = q('[data-f="mode-hint"]');

  nameInput.value = loadSession()?.name ?? '';
  codeInput.value =
    new URLSearchParams(location.search).get('code') ?? loadSession()?.code ?? '';

  interface SettingsForm {
    element: HTMLElement;
    read: () => {
      mapScale: MapScale;
      regionId: string;
      hidingTimeSec: number;
      seekingTimeSec: number;
      bonusTimeSec: number;
      mode: GameMode;
    };
    write: (r: ClientRoom) => void;
    scaleSelect: HTMLSelectElement;
    regionSelect: HTMLSelectElement;
  }

  function makeSettingsForm(initial: ClientRoom | null): SettingsForm {
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <div class="row">
        <div class="field"><label>Map scale</label><select data-s="scale">
          <option value="WORLD">World</option>
          <option value="CONTINENT">Continent</option>
          <option value="COUNTRY">Country</option>
          <option value="CITY">City</option>
        </select></div>
        <div class="field"><label>Region (Street View verified)</label><select data-s="region"></select></div>
        <div class="field"><label>Mode</label><select data-s="mode">
          <option value="CLASSIC">Classic</option>
          <option value="1V1">1v1</option>
          <option value="TEAMS">Teams</option>
        </select></div>
      </div>
      <div class="row" style="margin-top:8px">
        <div class="field"><label>Hiding time (s)</label><input data-s="hide" type="number" min="10" max="3600" /></div>
        <div class="field"><label>Seeking time (s)</label><input data-s="seek" type="number" min="30" max="3600" /></div>
        <div class="field"><label>Bonus per find (s)</label><input data-s="bonus" type="number" min="0" max="600" /></div>
      </div>
      <p class="hint" data-s="modeinfo"></p>`;
    const qs = <T extends HTMLElement = HTMLElement>(s: string): T => wrap.querySelector(s) as T;
    const scaleSelect = qs<HTMLSelectElement>('[data-s="scale"]');
    const regionSelect = qs<HTMLSelectElement>('[data-s="region"]');
    const modeSelect = qs<HTMLSelectElement>('[data-s="mode"]');
    const hideInput = qs<HTMLInputElement>('[data-s="hide"]');
    const seekInput = qs<HTMLInputElement>('[data-s="seek"]');
    const bonusInput = qs<HTMLInputElement>('[data-s="bonus"]');
    const modeInfo = qs('[data-s="modeinfo"]');

    const seed = initial?.settings ?? {
      mapScale: 'WORLD' as MapScale,
      regionId: 'world',
      hidingTimeSec: 60,
      seekingTimeSec: 300,
      bonusTimeSec: 30,
      mode: 'CLASSIC' as GameMode,
    };

    function fillRegions(scale: MapScale, keep?: string) {
      const list: RegionPreset[] = regionsFor(scale);
      regionSelect.innerHTML = list.map((r) => `<option value="${r.id}">${r.label}</option>`).join('');
      if (keep && list.some((r) => r.id === keep)) regionSelect.value = keep;
    }

    function refreshModeInfo() {
      modeInfo.textContent = MODE_INFO[modeSelect.value] ?? '';
    }

    scaleSelect.value = seed.mapScale;
    fillRegions(seed.mapScale, seed.regionId);
    modeSelect.value = seed.mode;
    hideInput.value = String(seed.hidingTimeSec);
    seekInput.value = String(seed.seekingTimeSec);
    bonusInput.value = String(seed.bonusTimeSec);
    refreshModeInfo();

    scaleSelect.addEventListener('change', () => {
      fillRegions(scaleSelect.value as MapScale);
      settingsDirty = true;
    });
    wrap.addEventListener('input', () => {
      settingsDirty = true;
      refreshModeInfo();
    });

    return {
      element: wrap,
      scaleSelect,
      regionSelect,
      read: () => ({
        mapScale: scaleSelect.value as MapScale,
        regionId: regionSelect.value,
        hidingTimeSec: num(hideInput.value, 60),
        seekingTimeSec: num(seekInput.value, 300),
        bonusTimeSec: num(bonusInput.value, 30),
        mode: modeSelect.value as GameMode,
      }),
      write: (r: ClientRoom) => {
        scaleSelect.value = r.settings.mapScale;
        fillRegions(r.settings.mapScale, r.settings.regionId);
        modeSelect.value = r.settings.mode;
        hideInput.value = String(r.settings.hidingTimeSec);
        seekInput.value = String(r.settings.seekingTimeSec);
        bonusInput.value = String(r.settings.bonusTimeSec);
        refreshModeInfo();
      },
    };
  }

  const createForm = makeSettingsForm(null);
  q('[data-f="create-settings"]').appendChild(createForm.element);
  let roomForm: SettingsForm | null = null;

  const isOwner = () => !!room && !!myId && room.ownerId === myId;

  function showError(target: HTMLElement, res: AckRes) {
    if (res.code === 'NAME_TAKEN_REJOIN_AVAILABLE') {
      target.textContent = `${res.error} — use Rejoin.`;
    } else if (res.code === 'ALREADY_CONNECTED') {
      target.textContent = `${res.error} — if that's you on another tab or a sleeping phone, close it there, then Rejoin.`;
    } else {
      target.textContent = res.error ?? 'Something went wrong';
    }
  }

  function setRoom(next: ClientRoom | null, player?: Player) {
    room = next;
    if (player && next) {
      myId = player.id;
      saveSession(next.code, player.id, player.name);
    }
    entry.hidden = !!next;
    roomCard.hidden = !next;
    settingsDirty = false;
    if (next) {
      q('[data-f="room-code"]').textContent = next.code;
      q('[data-f="share-hint"]').textContent =
        `Share: ${location.origin}${location.pathname}?code=${next.code}`;
      const holder = q('[data-f="room-settings"]');
      holder.innerHTML = '';
      roomForm = makeSettingsForm(next);
      roomForm.element
        .querySelectorAll('select, input')
        .forEach((n) => ((n as HTMLInputElement).disabled = !isOwner()));
      holder.appendChild(roomForm.element);
      q('[data-f="close-btn"]').hidden = !isOwner();
      q('[data-f="random-btn"]').hidden = !isOwner();
      q('[data-f="save-btn"]').hidden = !isOwner();
      q('[data-f="start-btn"]').hidden = !isOwner();
      renderRoom();
    }
  }

  function renderRoom() {
    const r = room;
    if (!r) return;
    const owner = isOwner();
    const roundActive = r.phase === 'HIDING' || r.phase === 'SEEKING';
    if (roomForm && !settingsDirty && owner) roomForm.write(r);
    if (roomForm) {
      roomForm.element
        .querySelectorAll('select, input')
        .forEach((n) => ((n as HTMLInputElement).disabled = !owner || roundActive));
    }
    q('[data-f="random-btn"]').hidden = !owner || roundActive;
    q('[data-f="save-btn"]').hidden = !owner || roundActive;
    q('[data-f="start-btn"]').hidden = !owner || roundActive;
    q('[data-f="bot-controls"]').hidden = !owner || roundActive;
    q('[data-f="bot-hint"]').textContent = owner
      ? 'Bots act automatically. Easy guesses far and slowly; Hard guesses tight and fast.'
      : '';
    playersUl.innerHTML = '';
    for (const p of r.players) {
      const li = document.createElement('li');
      const tags = [
        p.id === r.ownerId ? '<span class="badge">owner</span>' : '',
        isSeekerInRoom(r, p.id) ? '<span class="badge seeker">seeker</span>' : '',
        p.isBot
          ? `<span class="badge bot">bot · ${(p.botDifficulty ?? 'MEDIUM').toLowerCase()}</span>`
          : '',
        p.team ? `<span class="badge">team ${escapeHtml(p.team)}</span>` : '',
        p.connected ? '' : '<span class="badge offline">offline</span>',
      ].join('');
      li.innerHTML = `<strong>${escapeHtml(p.name)}</strong> ${tags} <span class="hint">${p.score} pts</span>`;
      if (owner && !roundActive && !isSeekerInRoom(r, p.id) && p.connected) {
        const btn = document.createElement('button');
        btn.className = 'secondary';
        btn.textContent = 'Make seeker';
        btn.addEventListener('click', () => void doPickSeeker(p.id));
        li.appendChild(btn);
      }
      if (owner && !roundActive && p.isBot) {
        const btn = document.createElement('button');
        btn.className = 'secondary';
        btn.textContent = 'Remove bot';
        btn.addEventListener('click', () => void doRemoveBot(p.id));
        li.appendChild(btn);
      }
      if (owner && !roundActive) {
        const teamInput = document.createElement('input');
        teamInput.placeholder = 'Team';
        teamInput.maxLength = 12;
        teamInput.value = p.team ?? '';
        teamInput.style.maxWidth = '110px';
        teamInput.setAttribute('aria-label', `Team for ${p.name}`);
        teamInput.addEventListener('change', () => void doAssignTeam(p.id, teamInput.value));
        li.appendChild(teamInput);
      }
      playersUl.appendChild(li);
    }
    const seekerNames = r.players.filter((p) => isSeekerInRoom(r, p.id)).map((p) => p.name);
    seekerLine.textContent = seekerNames.length
      ? `${r.settings.mode === 'TEAMS' ? 'Seekers' : 'Seeker'}: ${seekerNames.join(', ')}`
      : 'No seeker picked yet.';
    modeHint.textContent =
      r.phase === 'HIDING' || r.phase === 'SEEKING'
        ? `Round ${r.roundNo} running — ${r.phase === 'HIDING' ? 'hiders are hiding.' : 'seeker is seeking.'}`
        : lobbyWarnings(r);
    const order = ['LOBBY', 'HIDING', 'SEEKING', 'RESULTS'];
    const at = order.indexOf(r.phase);
    el.querySelectorAll('[data-f="steps"] li').forEach((node) => {
      const li = node as HTMLElement;
      const i = order.indexOf(li.getAttribute('data-phase') ?? '');
      li.classList.toggle('done', i < at);
      li.classList.toggle('current', i === at);
    });
  }

  function lobbyWarnings(r: ClientRoom): string {
    const n = r.playerCount;
    if (r.settings.mode === '1V1' && n !== 2) return '1v1 needs exactly 2 players to start.';
    if (r.settings.mode === 'CLASSIC' && n < 3) return 'Classic needs at least 3 players (1 seeker + 2 hiders).';
    if (r.settings.mode === 'TEAMS') {
      const teams = new Set(r.players.map((p) => (p.team ?? '').trim()).filter(Boolean));
      if (teams.size < 2) return 'Teams mode needs at least 2 teams — owner assigns them above.';
      const picked = r.players.find((p) => p.id === r.settings.seekerId);
      if (picked && !(picked.team ?? '').trim()) {
        return 'Teams mode: pick a seeker who is on a team — their whole team will seek.';
      }
      if (picked && !r.players.some((p) => !isSeekerInRoom(r, p.id))) {
        return 'Teams mode needs at least one hider on another team.';
      }
    }
    if (!r.settings.seekerId) return 'Pick a seeker (random or owner pick) before starting.';
    return '';
  }

  function escapeHtml(s: string): string {
    return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
  }

  async function doCreate() {
    entryError.textContent = '';
    const name = nameInput.value.trim();
    const res = await emitAck(socket, 'createRoom', { name, settings: createForm.read() });
    if (!res.ok || !res.room || !res.player) return showError(entryError, res);
    setRoom(res.room, res.player);
  }

  async function doJoin() {
    entryError.textContent = '';
    const res = await emitAck(socket, 'joinRoom', { code: codeInput.value, name: nameInput.value });
    if (!res.ok || !res.room || !res.player) return showError(entryError, res);
    setRoom(res.room, res.player);
  }

  async function doRejoin() {
    entryError.textContent = '';
    if (!socket.connected) socket.connect();
    const res = await emitAck(socket, 'rejoin', { code: codeInput.value, name: nameInput.value });
    if (!res.ok || !res.room || !res.player) return showError(entryError, res);
    setRoom(res.room, res.player);
  }

  async function doSave() {
    if (!room || !roomForm) return;
    roomError.textContent = '';
    roomNotice.textContent = '';
    const res = await emitAck(socket, 'updateSettings', { code: room.code, settings: roomForm.read() });
    if (!res.ok || !res.room) return showError(roomError, res);
    settingsDirty = false;
    setRoomKeepForm(res.room);
    roomNotice.textContent = 'Settings saved.';
  }

  /** Update state without rebuilding the owner's (possibly edited) settings form. */
  function setRoomKeepForm(next: ClientRoom) {
    room = next;
    renderRoom();
  }

  async function doPickSeeker(playerId?: string) {
    if (!room) return;
    roomError.textContent = '';
    const res = await emitAck(socket, 'pickSeeker', playerId ? { code: room.code, playerId } : { code: room.code, mode: 'random' });
    if (!res.ok || !res.room) return showError(roomError, res);
    setRoomKeepForm(res.room);
  }

  async function doAssignTeam(playerId: string, team: string) {
    if (!room) return;
    roomError.textContent = '';
    const res = await emitAck(socket, 'assignTeam', { code: room.code, playerId, team });
    if (!res.ok || !res.room) return showError(roomError, res);
    setRoomKeepForm(res.room);
  }

  async function doAddBot() {
    if (!room) return;
    roomError.textContent = '';
    roomNotice.textContent = '';
    const difficulty = q<HTMLSelectElement>('[data-f="bot-diff"]').value as BotDifficulty;
    const res = await emitAck(socket, 'addBot', { code: room.code, difficulty });
    if (!res.ok || !res.room) return showError(roomError, res);
    setRoomKeepForm(res.room);
    roomNotice.textContent = `Bot added (${difficulty.toLowerCase()}).`;
  }

  async function doRemoveBot(playerId: string) {
    if (!room) return;
    roomError.textContent = '';
    const res = await emitAck(socket, 'removeBot', { code: room.code, playerId });
    if (!res.ok || !res.room) return showError(roomError, res);
    setRoomKeepForm(res.room);
  }

  /** Create a 1v1 vs a bot from the entry form and start immediately. */
  async function doQuickBot(role: 'hide' | 'seek') {
    entryError.textContent = '';
    const name = nameInput.value.trim();
    if (!name) {
      entryError.textContent = 'Enter a display name first.';
      return;
    }
    const difficulty = q<HTMLSelectElement>('[data-f="quick-bot-diff"]').value as BotDifficulty;
    const settings = { ...createForm.read(), mode: '1V1' as GameMode };
    const created = await emitAck(socket, 'createRoom', { name, settings });
    if (!created.ok || !created.room || !created.player) return showError(entryError, created);
    setRoom(created.room, created.player);
    const added = await emitAck(socket, 'addBot', { code: created.room.code, difficulty });
    if (!added.ok || !added.player) return showError(roomError, added);
    const seekerId = role === 'seek' ? created.player.id : added.player.id;
    const picked = await emitAck(socket, 'pickSeeker', {
      code: created.room.code,
      playerId: seekerId,
    });
    if (!picked.ok) return showError(roomError, picked);
    const started = await emitAck(socket, 'startRound', { code: created.room.code });
    if (!started.ok) {
      roomNotice.textContent = started.error ?? 'Could not start the round';
      return;
    }
    if (started.room) setRoomKeepForm(started.room);
    roomNotice.textContent =
      role === 'hide' ? 'You hide — the bot is seeking.' : 'You seek — the bot is hiding.';
  }

  async function doStart() {
    if (!room) return;
    roomError.textContent = '';
    roomNotice.textContent = '';
    const res = await emitAck(socket, 'startRound', { code: room.code });
    if (!res.ok || !res.room) {
      roomNotice.textContent = res.error ?? 'Could not start round';
      return;
    }
    setRoomKeepForm(res.room);
    roomNotice.textContent = 'Round started — hiding phase is live.';
  }

  async function doClose() {
    if (!room) return;
    const res = await emitAck(socket, 'closeRoom', { code: room.code });
    if (!res.ok) return showError(roomError, res);
    setRoom(null);
  }

  function doLeave() {
    socket.disconnect();
    setRoom(null);
  }

  function doCopy() {
    if (!room) return;
    const code = room.code;
    const done = () => (roomNotice.textContent = 'Code copied.');
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(code).then(done, () => (roomNotice.textContent = code));
    else roomNotice.textContent = code;
  }

  el.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest('[data-act]') as HTMLElement | null;
    if (!btn) return;
    const act = btn.getAttribute('data-act');
    if (act === 'create') void doCreate();
    else if (act === 'join') void doJoin();
    else if (act === 'rejoin') void doRejoin();
    else if (act === 'save') void doSave();
    else if (act === 'random-seeker') void doPickSeeker();
    else if (act === 'add-bot') void doAddBot();
    else if (act === 'quick-bot-hide') void doQuickBot('hide');
    else if (act === 'quick-bot-seek') void doQuickBot('seek');
    else if (act === 'start') void doStart();
    else if (act === 'close') void doClose();
    else if (act === 'leave') doLeave();
    else if (act === 'copy') doCopy();
  });

  socket.on('room:state', (payload: { room: ClientRoom }) => {
    if (room && payload.room.code === room.code) setRoomKeepForm(payload.room);
  });
  socket.on('seeker:assigned', (payload: { room: ClientRoom }) => {
    if (room && payload.room.code === room.code) {
      setRoomKeepForm(payload.room);
      roomNotice.textContent = 'Seeker assigned.';
    }
  });
  socket.on('player:joined', (payload: { room: ClientRoom }) => {
    if (room && payload.room.code === room.code) setRoomKeepForm(payload.room);
  });
  socket.on('player:rejoined', (payload: { room: ClientRoom }) => {
    if (room && payload.room.code === room.code) setRoomKeepForm(payload.room);
  });
  socket.on('player:disconnected', (payload: { room: ClientRoom; player: Player; wasSeeker: boolean }) => {
    if (room && payload.room.code === room.code) {
      setRoomKeepForm(payload.room);
      roomNotice.textContent = payload.wasSeeker
        ? `${payload.player.name} (seeker) disconnected — 30s grace.`
        : `${payload.player.name} disconnected — seat kept for rejoin.`;
    }
  });
  socket.on('seeker:grace-started', () => {
    roomNotice.textContent = 'Seeker disconnected — 30s grace before the round ends as-is.';
  });
  socket.on('seeker:grace-cancelled', () => {
    roomNotice.textContent = 'Seeker rejoined — grace cancelled.';
  });
  socket.on('room:closed', () => {
    setRoom(null);
    entryError.textContent = 'Room was closed by the owner.';
  });
  socket.on('reconnect', () => {
    // Transport drop loses the server-side socket binding — rejoin this tab's seat.
    const s = loadSession();
    if (room && s && s.name) {
      void emitAck(socket, 'rejoin', { code: s.code, name: s.name }).then((res) => {
        if (res?.ok && res.room) setRoomKeepForm(res.room);
      });
    }
  });

  return el;
}
