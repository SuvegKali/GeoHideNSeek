import './style.css';
import { LobbyView } from './app/LobbyView';
import { HideView } from './app/HideView';
import { SeekView } from './app/SeekView';
import { ResultsView } from './app/ResultsView';
import { getSocket } from './socket';
import { initClickSound, setSoundEnabled, sfx, soundEnabled } from './sound';

const app = document.getElementById('app')!;

app.innerHTML = `
  <header class="masthead">
    <a class="brand" href="/" aria-label="GeoHideNSeek home">
      <svg class="brand-mark" viewBox="0 0 56 56" aria-hidden="true">
        <rect x="1" y="1" width="54" height="54" fill="currentColor"/>
        <circle cx="28" cy="28" r="17" fill="none" stroke="#f2b63d" stroke-width="2"/>
        <path d="M28 3v13M28 40v13M3 28h13M40 28h13" stroke="#f2b63d" stroke-width="2"/>
        <path d="M28 11 L32.5 28 L28 45 L23.5 28 Z" fill="#0b0e0a"/>
        <circle cx="28" cy="28" r="2.6" fill="#f2b63d"/>
      </svg>
      <span class="brand-copy">
        <span class="brand-cap">Field operations / No. 001</span>
        <span class="brand-word">Geo<span>Hide</span>NSeek</span>
      </span>
    </a>
    <div class="masthead-meta" aria-label="Game facts">
      <span>Street View only</span>
      <span>6-char rooms</span>
      <button type="button" class="secondary sound-toggle" id="sound-toggle">Sound: on</button>
    </div>
  </header>
  <div class="ticker" aria-hidden="true">
    <div class="ticker-track">
      <div class="ticker-group">
        <span>Hide anywhere</span><i></i><span>Seek everywhere</span><i></i>
        <span>No random drops</span><i></i><span>Distance decides</span><i></i>
      </div>
      <div class="ticker-group">
        <span>Hide anywhere</span><i></i><span>Seek everywhere</span><i></i>
        <span>No random drops</span><i></i><span>Distance decides</span><i></i>
      </div>
    </div>
  </div>
  <main id="view"></main>
  <footer class="site-foot">
    <span>GeoHideNSeek / 2026</span>
    <span>Drop a pin. Vanish. Watch them close in.</span>
  </footer>`;
const view = document.getElementById('view')!;

// Sound: click blips on all buttons, round-start sweeps, mute toggle in the header.
initClickSound();
const soundToggle = document.getElementById('sound-toggle') as HTMLButtonElement | null;
function refreshSoundLabel(): void {
  if (soundToggle) soundToggle.textContent = soundEnabled() ? 'Sound: on' : 'Sound: off';
}
refreshSoundLabel();
soundToggle?.addEventListener('click', () => {
  setSoundEnabled(!soundEnabled());
  refreshSoundLabel();
});
const gameSocket = getSocket();
gameSocket.on('hiding:started', () => sfx.roundStart());
gameSocket.on('seeking:started', () => sfx.roundStart());

view.appendChild(LobbyView());
view.appendChild(HideView());
view.appendChild(SeekView());
view.appendChild(ResultsView());
