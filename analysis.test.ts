// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { analyzePrompt, analyzeScore } from './analysis';
import { location, parseMusicXML } from './musicxml';

const note = (letter: string, octave: number, duration = 2, extra = '') =>
  `<note><pitch><step>${letter}</step><octave>${octave}</octave></pitch><duration>${duration}</duration>${extra}</note>`;
const rest = (duration: number) => `<note><rest/><duration>${duration}</duration></note>`;
const part = (id: string, measures: string[]) =>
  `<part id="${id}">${measures.map((body, index) => `<measure number="${index + 1}">${body}</measure>`).join('')}</part>`;
const xml = (...parts: string[]) => `<score-partwise>${parts.join('')}</score-partwise>`;
const meter = '<attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>';

describe('Studio · enunciado MusicXML', () => {
  it('localiza el relevo, el encaje y el gesto cadencial por compás y pulso', () => {
    const score = parseMusicXML(xml(
      part('T', [meter + [...'EFDE'].map((letter) => note(letter, 4)).join(''), rest(8)]),
      part('B', [meter + rest(8), [...'CDGC'].map((letter) => note(letter, 3)).join('')]),
    ));
    const report = analyzePrompt(score, { soprano: score.lines[0].id, bass: score.lines[1].id }, 'major:C');
    expect(report).toContain('c. 1, pulso 1 ↔ c. 2, pulso 1');
    expect(report).toContain('4 de 4 ataques coincidentes');
    expect(report).toContain('c. 2, pulso 3 → c. 2, pulso 4');
  });

  it('mantiene la lectura por negras y omite la corchea de paso', () => {
    const score = parseMusicXML(xml(
      part('T', [meter + note('C', 4, 1) + note('D', 4, 1) + note('E', 4, 6)]),
      part('B', [meter + note('C', 3, 8)]),
    ));
    const analysis = analyzeScore(score, { soprano: score.lines[0].id, bass: score.lines[1].id }, 'major:C');
    expect(analysis.chords.map(({ at }) => at.tick)).toEqual([0, 8, 16, 24]);
  });

  it('analiza una dominante en corchea y señala una llegada tonal apoyada por las dos voces', () => {
    const altered = '<note><pitch><step>F</step><alter>1</alter><octave>4</octave></pitch><duration>1</duration></note>';
    const score = parseMusicXML(xml(
      part('T', [meter + note('E', 4, 1) + altered + note('G', 4, 6)]),
      part('B', [meter + note('C', 3, 1) + note('D', 3, 1) + note('G', 3, 6)]),
    ));
    const analysis = analyzeScore(score, { soprano: score.lines[0].id, bass: score.lines[1].id }, 'major:C');
    const onEighth = analysis.chords.find(({ at }) => at.tick === 4);
    expect(onEighth?.options[0].label).toBe('V');
    expect(analysis.tonalities).toContainEqual({ at: { measure: 0, tick: 8 }, label: 'Sol mayor · llegada posible' });
  });

  it('separa pentagramas tras backup y cuenta el pulso compuesto', () => {
    const score = parseMusicXML(xml(part('P', [
      '<attributes><divisions>2</divisions><time><beats>6</beats><beat-type>8</beat-type></time></attributes>'
      + note('C', 4, 6, '<staff>1</staff>') + '<backup><duration>6</duration></backup>'
      + '<forward><duration>2</duration></forward>' + note('E', 3, 4, '<staff>2</staff>'),
    ])));
    expect(score.lines).toHaveLength(2);
    expect(location(score, score.lines[1].events[0].at)).toBe('c. 1, pulso 1 + 2/3');
  });

  it('cuenta una ligadura entre compases como un ataque', () => {
    const score = parseMusicXML(xml(part('T', [
      meter + note('C', 4, 8, '<tie type="start"/>'),
      note('C', 4, 2, '<tie type="stop"/>') + note('D', 4),
    ])));
    const report = analyzePrompt(score, { soprano: score.lines[0].id }, 'major:C');
    expect(report).toContain('c. 1, pulso 1 a c. 2, pulso 2 (último ataque) · tiple dado · 2 ataques');
  });

  it('detecta el motivo transportado con el mismo ritmo', () => {
    const score = parseMusicXML(xml(part('T', [
      meter + [...'CDEF'].map((letter) => note(letter, 4)).join(''),
      rest(8),
      [...'GABC'].map((letter) => note(letter, letter === 'C' ? 5 : 4)).join(''),
    ])));
    expect(analyzePrompt(score, { soprano: score.lines[0].id }, 'major:C')).toContain('mismo ritmo y perfil interválico en c. 1, pulso 1 / c. 3, pulso 1');
  });

  it('rechaza XML mal formado, voces duplicadas y líneas polifónicas', () => {
    expect(() => parseMusicXML('<score-partwise>')).toThrow('XML mal formado');
    const score = parseMusicXML(xml(part('P', [meter + note('C', 4) + '<note><chord/><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration></note>'])));
    const id = score.lines[0].id;
    expect(() => analyzePrompt(score, { soprano: id, bass: id }, 'major:C')).toThrow('líneas distintas');
    expect(() => analyzePrompt(score, { soprano: id }, 'major:C')).toThrow('alturas simultáneas');
  });
});

it('carga el archivo, permite asignar voces y muestra el informe en el formulario', async () => {
  document.body.innerHTML = '<main id="studio"></main>';
  await import('./main');
  const input = document.querySelector<HTMLInputElement>('#file')!;
  const scoreFile = new File([xml(part('T', [meter + note('C', 4)]))], 'enunciado.musicxml');
  Object.defineProperty(input, 'files', { value: [scoreFile] });
  input.dispatchEvent(new Event('change'));
  await new Promise<void>((resolve) => {
    const status = document.querySelector('#status')!;
    if (status.textContent) return resolve();
    const observer = new MutationObserver(() => {
      observer.disconnect();
      resolve();
    });
    observer.observe(status, { childList: true });
  });
  document.querySelector<HTMLSelectElement>('#soprano')!.selectedIndex = 1;
  document.querySelector<HTMLSelectElement>('#key')!.value = 'major:C';
  document.querySelector('form')!.requestSubmit();
  expect(document.querySelector('pre')?.textContent).toContain('c. 1, pulso 1');
  expect(document.querySelector('#report')?.hasAttribute('hidden')).toBe(false);
});
