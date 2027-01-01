import './style.css';
import { LobbyView } from './app/LobbyView';
import { HideView } from './app/HideView';
import { SeekView } from './app/SeekView';
import { ResultsView } from './app/ResultsView';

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
        <span class="brand-word">Geo<span>Hide</span>NSeek</span>
      </span>
    </a>
    <div class="masthead-meta" aria-label="Game facts">
      <span>No sign-up needed</span>
      <span>2–10 players</span>
    </div>
  </header>
  <main id="view"></main>
  <footer class="site-foot">
    <span>GeoHideNSeek</span>
    <span>Hide on a real street. See if they can find you.</span>
  </footer>`;
const view = document.getElementById('view')!;
view.appendChild(LobbyView());
view.appendChild(HideView());
view.appendChild(SeekView());
view.appendChild(ResultsView());
