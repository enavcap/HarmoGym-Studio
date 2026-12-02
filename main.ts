import { ALL_TONAL_KEYS, tonalKeyLabel } from '@/core/music/tonality/tonalTriadGenerator';
import { analyzeScore } from './analysis';
import { renderNotation } from './notation';
import { parseMusicXML, type Score } from './musicxml';
import './style.css';

const app = document.querySelector<HTMLElement>('#studio')!;
app.innerHTML = `
<header><p>HarmoGym Studio</p><h1>Análisis de bajo-tiple</h1><p>Importa el enunciado de Sibelius en MusicXML sin comprimir.</p></header>
<section aria-label="Enunciado">
  <form>
    <label>Archivo MusicXML<input id="file" type="file" accept=".musicxml,.xml"></label>
    <fieldset hidden>
      <legend>Voces dadas</legend>
      <label>Tiple<select id="soprano"></select></label>
      <label>Bajo<select id="bass"></select></label>
      <label>Tonalidad inicial<select id="key" required></select></label>
      <button>Analizar enunciado</button>
    </fieldset>
  </form>
  <p id="status" role="status" aria-live="polite"></p>
</section>
<section id="visual-score" hidden aria-labelledby="score-heading">
  <div class="score-heading"><h2 id="score-heading" tabindex="-1">Partitura analizada</h2>
  <button type="button" id="toggle-chords" aria-controls="notation" aria-expanded="false">Mostrar pentagrama de acordes</button></div>
  <p class="score-caption">En verde, los tramos dados. Las tonalidades proceden de la referencia inicial y de las armaduras escritas. Las tríadas son alternativas en los inicios y finales de tramo.</p>
  <div id="notation"></div>
</section>
<section id="report" hidden><h2>Informe de análisis</h2><pre tabindex="0"></pre></section>
`;
const file = app.querySelector<HTMLInputElement>('#file')!;
const soprano = app.querySelector<HTMLSelectElement>('#soprano')!;
const bass = app.querySelector<HTMLSelectElement>('#bass')!;
const key = app.querySelector<HTMLSelectElement>('#key')!;
const fields = app.querySelector<HTMLFieldSetElement>('fieldset')!;
const form = app.querySelector('form')!;
const status = app.querySelector<HTMLElement>('#status')!;
const report = app.querySelector<HTMLElement>('#report')!;
const output = app.querySelector('pre')!;
const visualScore = app.querySelector<HTMLElement>('#visual-score')!;
const notation = app.querySelector<HTMLElement>('#notation')!;
const toggle = app.querySelector<HTMLButtonElement>('#toggle-chords')!;
toggle.addEventListener('click', () => {
  const visible = notation.classList.toggle('show-chords');
  toggle.setAttribute('aria-expanded', String(visible));
  toggle.textContent = visible ? 'Ocultar pentagrama de acordes' : 'Mostrar pentagrama de acordes';
});
let score: Score | undefined;

function invalidateReport() {
  visualScore.hidden = true;
  notation.replaceChildren();
  report.hidden = true;
  output.textContent = '';
}

file.addEventListener('change', async () => {
  const selected = file.files?.[0];
  score = undefined;
  fields.hidden = true;
  invalidateReport();
  status.textContent = '';
  if (!selected) return;
  try {
    if (selected.size > 5_000_000) throw new Error('El archivo supera el límite de 5 MB.');
    const xml = await selected.text();
    if (file.files?.[0] !== selected) return;
    score = parseMusicXML(xml);
    for (const select of [soprano, bass]) {
      select.replaceChildren(new Option('Sin asignar', ''), ...score.lines.map((line) => new Option(line.label, line.id)));
    }
    key.replaceChildren(new Option('Selecciona una tonalidad', ''),
      ...ALL_TONAL_KEYS.map((item) => new Option(tonalKeyLabel(item), item.id)));
    const initial = score.keys.find((mark) => mark.at.measure === 0 && mark.at.tick === 0);
    if (initial) key.value = ALL_TONAL_KEYS.find(({ keySignature, mode }) => mode === initial.mode
      && (keySignature.accidentalType === 'flat' ? -1 : 1) * keySignature.accidentalCount === initial.fifths)?.id ?? '';
    fields.hidden = false;
    status.textContent = `${score.measures.length} compases y ${score.lines.length} líneas detectadas. Confirma la función de cada línea dada.`;
  } catch (error) {
    if (file.files?.[0] === selected) status.textContent = (error as Error).message;
  }
});

for (const select of [soprano, bass, key]) select.addEventListener('change', invalidateReport);
form.addEventListener('submit', (event) => {
  event.preventDefault();
  invalidateReport();
  if (!score) return;
  try {
    const assignment = { soprano: soprano.value, bass: bass.value };
    const analysis = analyzeScore(score, assignment, key.value);
    renderNotation(notation, score, analysis, assignment);
    visualScore.hidden = false;
    output.textContent = analysis.report;
    status.textContent = 'Análisis generado.';
    report.hidden = false;
    visualScore.querySelector<HTMLElement>('h2')!.focus();
  } catch (error) {
    status.textContent = (error as Error).message;
  }
});
