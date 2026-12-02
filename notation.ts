import type { PromptAnalysis } from './analysis';
import { absolute, location, type Position, type Score, type ScoreEvent } from './musicxml';

type Role = 'soprano' | 'bass';
const ns = 'http://www.w3.org/2000/svg';
const roleNames = { soprano: 'Tiple', bass: 'Bajo' };
const accidentalGlyph = { bb: '𝄫', b: '♭', '': '♮', '#': '♯', '##': '𝄪' };
const staffHeight = 32;

function svgElement<K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, string | number>, parent?: SVGElement) {
  const node = document.createElementNS(ns, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  parent?.append(node);
  return node;
}

function text(parent: SVGElement, x: number, y: number, label: string, attributes = {}) {
  const node = svgElement('text', { x, y, ...attributes }, parent);
  node.textContent = label;
  return node;
}

function line(parent: SVGElement, x1: number, y1: number, x2: number, y2: number, attributes = {}) {
  svgElement('line', { x1, y1, x2, y2, stroke: 'currentColor', ...attributes }, parent);
}

function staff(parent: SVGElement, y: number, width: number, label: string, clef: 'treble' | 'bass') {
  text(parent, 11, y + 3, label, { class: 'staff-label' });
  text(parent, 75, y + 27, clef === 'treble' ? '𝄞' : '𝄢', { class: 'music-clef' });
  for (let index = 0; index < 5; index++) line(parent, 70, y + index * 8, width - 10, y + index * 8, { opacity: .43 });
}

function noteY(note: NonNullable<ScoreEvent['note']>, top: number, clef: 'treble' | 'bass') {
  // The bottom lines of the treble and bass staves are E4 and G2.
  return top + staffHeight - 4 * (note.octave * 7 + 'CDEFGAB'.indexOf(note.letter) - (clef === 'treble' ? 30 : 18));
}

function drawNote(parent: SVGElement, x: number, top: number, note: NonNullable<ScoreEvent['note']>,
  clef: 'treble' | 'bass', quarters?: number, accidental: string = note.accidental ? accidentalGlyph[note.accidental] : '') {
  const y = noteY(note, top, clef);
  for (let ledger = top - 8; ledger >= y; ledger -= 8) line(parent, x - 8, ledger, x + 8, ledger);
  for (let ledger = top + 40; ledger <= y; ledger += 8) line(parent, x - 8, ledger, x + 8, ledger);
  const base = quarters && [4, 2, 1, .5, .25, .125].find((duration) => quarters >= duration);
  const open = !quarters || (base ?? 0) >= 2;
  svgElement('ellipse', { cx: x, cy: y, rx: 5.3, ry: 3.35, transform: `rotate(-16 ${x} ${y})`,
    fill: open ? 'white' : 'currentColor', stroke: 'currentColor', 'stroke-width': 1.25 }, parent);
  if (accidental) text(parent, x - 17, y + 4, accidental, { class: 'music-symbol' });
  if (base && base < 4) {
    const down = y < top + 16;
    const stemX = x + (down ? -5 : 5);
    const tip = y + (down ? 26 : -26);
    line(parent, stemX, y, stemX, tip);
    if (base < 1) {
      const flags = Math.round(-Math.log2(base));
      for (let index = 0; index < flags; index++) {
        const flag = tip + index * (down ? -5 : 5);
        svgElement('path', { d: `M${stemX} ${flag} q11 ${down ? -11 : 11} 7 ${down ? -15 : 15}`,
          fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5 }, parent);
      }
    }
  }
  if (base && quarters === base * 1.5) svgElement('circle', { cx: x + 9, cy: y - 2, r: 1.55, fill: 'currentColor' }, parent);
  return y;
}

function addTitle(parent: SVGElement, label: string) {
  svgElement('title', {}, parent).textContent = label;
}

interface PlacedNote { event: ScoreEvent; at: Position }
interface MeasureLayout { measure: number; ticks: number[]; x: number; width: number }
const topByRole = { soprano: 85, bass: 161 };

function positionOf(score: Score, time: number): Position {
  const measure = score.offsets.findLastIndex((start) => start <= time);
  return { measure, tick: time - score.offsets[measure] };
}

export function renderNotation(container: HTMLElement, score: Score, analysis: PromptAnalysis, assignment: Record<Role, string>) {
  const roles = (['soprano', 'bass'] as const);
  const events = Object.fromEntries(roles.map((role) => [role, score.lines.find((voice) => voice.id === assignment[role])?.events ?? []])) as Record<Role, ScoreEvent[]>;
  const byMeasure = Object.fromEntries(roles.map((role) => [role, Map.groupBy(events[role], ({ at }) => at.measure)])) as Record<Role, Map<number, ScoreEvent[]>>;
  const chordMeasures = Map.groupBy(analysis.chords, ({ at }) => at.measure);
  const tonalMeasures = Map.groupBy(analysis.tonalities, ({ at }) => at.measure);
  const matchPicker = document.createElement('select');
  matchPicker.setAttribute('aria-label', 'Posible reexposición');
  matchPicker.add(new Option('Sin superposición', ''));
  analysis.matches.forEach((match, index) => {
    matchPicker.add(new Option(`${location(score, match.source)} → ${location(score, match.target)} · ${match.consonances}/${match.coincident} consonancias`, String(index)));
  });
  const control = document.createElement('label');
  control.textContent = 'Posible reexposición';
  control.append(matchPicker);
  const matchStatus = document.createElement('p');
  matchStatus.className = 'score-caption';
  matchStatus.setAttribute('role', 'status');
  const scroller = document.createElement('div');
  scroller.className = 'score-scroll';
  container.replaceChildren(control, matchStatus, scroller);
  if (analysis.matches.length) {
    const best = analysis.matches.reduce((left, right) =>
      right.consonances / right.coincident > left.consonances / left.coincident ? right : left);
    matchPicker.value = String(analysis.matches.indexOf(best));
  } else control.hidden = true;

  const draw = () => {
    scroller.replaceChildren();
    const match = matchPicker.value === '' ? undefined : analysis.matches[Number(matchPicker.value)];
    matchStatus.textContent = match
      ? `${roleNames[match.role]} en morado · prueba de encaje desde ${location(score, match.source)} sobre ${location(score, match.target)}. ${match.consonances} de ${match.coincident} ataques coincidentes son consonantes.`
      : analysis.matches.length ? 'Selecciona una coincidencia para visualizar el encaje.' : 'No se ha localizado una superposición candidata.';
    const ghost: PlacedNote[] = [];
    if (match) {
      const source = absolute(score, match.source), target = absolute(score, match.target);
      for (const event of match.attacks) {
        const offset = absolute(score, event.at) - source;
        if (offset >= match.duration) continue;
        const start = target + offset;
        const duration = Math.min(event.duration, match.duration - offset);
        if (events[match.role].some((other) => other.note && absolute(score, other.at) < start + duration
          && absolute(score, other.at) + other.duration > start)) continue;
        ghost.push({ event: { ...event, duration }, at: positionOf(score, start) });
      }
    }

    const ghostMeasures = Map.groupBy(ghost, ({ at }) => at.measure);
    for (let first = 0; first < score.measures.length; first += 4) {
      const layouts: MeasureLayout[] = [];
      let width = 112;
      for (let measure = first; measure < Math.min(first + 4, score.measures.length); measure++) {
        const positions = [0];
        const include = (at: Position) => { if (at.measure === measure) positions.push(at.tick); };
        roles.forEach((role) => byMeasure[role].get(measure)?.forEach(({ at }) => include(at)));
        ghostMeasures.get(measure)?.forEach(({ at }) => include(at));
        tonalMeasures.get(measure)?.forEach(({ at }) => include(at));
        analysis.phrases.forEach(({ start, end }) => { include(start); include(end); });
        const chords = chordMeasures.get(measure) ?? [];
        chords.forEach(({ at }) => include(at));
        const ticks = [...new Set(positions)].sort((a, b) => a - b);
        const measureWidth = Math.max(153, ticks.reduce((sum, tick) => {
          const options = chords.filter(({ at }) => at.tick === tick).reduce((count, item) => count + item.options.length, 0);
          return sum + Math.max(40, options * 42 + 12);
        }, 12));
        layouts.push({ measure, ticks, x: width, width: measureWidth });
        width += measureWidth;
      }
      width += 10;
      const system = document.createElement('div');
      system.className = 'score-system';
      system.style.width = `${width}px`;
      scroller.append(system);
      const sheet = svgElement('svg', { viewBox: `0 0 ${width} 222`, role: 'img', 'aria-label': `Partitura desde el compás ${score.measures[first].label}` });
      system.append(sheet);
      const harmony = svgElement('svg', { viewBox: `0 0 ${width} 116`, class: 'chord-staff', role: 'img', 'aria-label': 'Pentagrama de tríadas posibles' });
      system.append(harmony);
      staff(sheet, topByRole.soprano, width, 'Tiple', 'treble');
      staff(sheet, topByRole.bass, width, 'Bajo', 'bass');
      staff(harmony, 60, width, 'Tríadas', 'bass');
      for (const layout of layouts) {
        const { measure, x, ticks } = layout;
        const chords = chordMeasures.get(measure) ?? [];
        const spacing = (tick: number) => Math.max(40, chords.filter(({ at }) => at.tick === tick)
          .reduce((count, item) => count + item.options.length, 0) * 42 + 12);
        const xAt = (tick: number) => x + 22 + ticks.filter((value) => value < tick).reduce((sum, value) => sum + spacing(value), 0);
        text(sheet, x + 5, 57, score.measures[measure].label, { class: 'measure-number' });
        line(sheet, x, 85, x, 193, { opacity: .45 });
        line(harmony, x, 60, x, 92, { opacity: .45 });
        for (const mark of tonalMeasures.get(measure) ?? []) {
          const label = mark.label.length > 35 ? mark.label.slice(0, 32) + '…' : mark.label;
          addTitle(text(sheet, xAt(mark.at.tick), 20, label, { class: 'tonal-mark' }), mark.label);
        }
        if (measure === first && !analysis.tonalities.some(({ at }) => at.measure === first && at.tick === 0)) {
          const prevailing = analysis.tonalities.findLast(({ at }) => at.measure < first);
          if (prevailing) text(sheet, x + 8, 20, prevailing.label, { class: 'tonal-mark' });
        }
        analysis.phrases.forEach((phrase, index) => {
          if (measure < phrase.start.measure || measure > phrase.end.measure || (measure === phrase.end.measure && phrase.end.tick === 0)) return;
          const start = measure === phrase.start.measure ? xAt(phrase.start.tick) - 8 : x;
          const end = measure === phrase.end.measure ? Math.min(x + layout.width, xAt(phrase.end.tick) + 10) : x + layout.width;
          const y = topByRole[phrase.role] - 13;
          const group = svgElement('g', { class: 'form-mark' }, sheet);
          line(group, start, y, end, y, { 'stroke-width': 2.5 });
          if (measure === phrase.start.measure) text(group, start, y - 4, `Tramo ${index + 1}`);
          addTitle(group, `Tramo ${index + 1} · ${roleNames[phrase.role]} dado`);
        });
        if (match && measure === match.source.measure) text(sheet, xAt(match.source.tick), 38, 'Modelo', { class: 'match-mark' });
        if (match && measure === match.target.measure) text(sheet, xAt(match.target.tick), 38, 'Posible reexposición', { class: 'match-mark' });

        for (const role of roles) {
          const clef = role === 'soprano' ? 'treble' : 'bass';
          const top = topByRole[role];
          const drawn = (byMeasure[role].get(measure) ?? []).map((event) => ({ at: event.at, event, projected: false }));
          const projectedNotes = role === match?.role ? ghostMeasures.get(measure) ?? [] : [];
          drawn.push(...projectedNotes.map((item) => ({ ...item, projected: true })));
          drawn.sort((left, right) => left.at.tick - right.at.tick);
          const accidentals = new Map<string, string>();
          for (const { event, at, projected } of drawn) {
            const px = xAt(at.tick);
            if (!event.note) {
              if (projectedNotes.some((item) => item.at.tick < at.tick + event.duration && item.at.tick + item.event.duration > at.tick)) continue;
              const length = event.duration / score.unitsPerQuarter;
              const glyph = length >= 4 ? '𝄻' : length >= 2 ? '𝄼' : length >= 1 ? '𝄽' : length >= .5 ? '𝄾' : '𝄿';
              text(sheet, px - 4, top + 23, glyph, { class: 'rest-mark' });
              continue;
            }
            const group = svgElement('g', { class: projected ? 'projected-note' : 'given-note' }, sheet);
            const pitch = event.note.letter + event.note.octave;
            const accidental = event.note.accidental || (accidentals.get(pitch) ? 'natural' : '');
            if (!projected) accidentals.set(pitch, event.note.accidental);
            const y = drawNote(group, px, top, event.note, clef, event.duration / score.unitsPerQuarter,
              accidental === 'natural' ? '♮' : accidental ? accidentalGlyph[accidental] : '');
            addTitle(group, `${projected ? 'Encaje propuesto · ' : ''}${location(score, at)}`);
            if (event.fermata) text(group, px - 6, Math.min(top - 3, y - 9), '𝄐', { class: 'music-symbol' });
            if (event.tieOut && !projected) {
              const next = events[role].find((candidate) => candidate.tieIn && absolute(score, candidate.at) === absolute(score, at) + event.duration
                && candidate.note?.letter === event.note?.letter && candidate.note?.octave === event.note?.octave && candidate.note?.accidental === event.note?.accidental);
              if (next) {
                const end = next.at.measure === measure ? xAt(next.at.tick) - 4 : x + layout.width - 4;
                svgElement('path', { d: `M${px + 4} ${y + 6} Q${(px + end) / 2} ${y + 16} ${end} ${y + 6}`,
                  fill: 'none', stroke: 'currentColor' }, group);
              }
            }
          }
        }

        const chordCounts = new Map<number, number>();
        for (const { at, options, role } of chords) {
          let count = chordCounts.get(at.tick) ?? 0;
          for (const option of options) {
            const px = xAt(at.tick) + count++ * 42;
            const group = svgElement('g', { class: 'chord-option' }, harmony);
            text(group, px, 17, option.label, { 'text-anchor': 'middle' });
            const pulse = at.tick / (score.measures[measure].pulse ?? score.unitsPerQuarter) + 1;
            text(group, px, 34, `${role === 'bass' ? 'B' : 'T'} · ${Number(pulse.toFixed(2))}`, { 'text-anchor': 'middle', class: 'measure-number' });
            for (const note of option.notes) drawNote(group, px, 60, note, 'bass');
            addTitle(group, `${option.label} · ${roleNames[role]} · ${location(score, at)}`);
          }
          chordCounts.set(at.tick, count);
        }
      }
      line(sheet, width - 10, 85, width - 10, 193, { opacity: .45 });
      line(harmony, width - 10, 60, width - 10, 92, { opacity: .45 });
    }
  };
  matchPicker.addEventListener('change', draw);
  draw();
}
