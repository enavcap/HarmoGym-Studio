import type { Accidental, MusicalNote, NoteLetter } from '@/modules/intervals/types';

export interface Position { measure: number; tick: number }
export interface Beam { number: string; value: string }
export interface ScoreEvent {
  at: Position;
  duration: number;
  note: MusicalNote | null;
  tieIn: boolean;
  tieOut: boolean;
  fermata: boolean;
  beams?: Beam[];
}
interface Measure {
  label: string;
  pulse: number | null;
  length: number;
  nominalLength: number;
  pickup: boolean;
}
export interface GraceNote { at: Position; note: MusicalNote; slash: boolean }
export interface VoiceLine { id: string; label: string; events: ScoreEvent[]; graceNotes?: GraceNote[] }
export interface Score {
  unitsPerQuarter: number;
  lines: VoiceLine[];
  measures: Measure[];
  offsets: number[];
  keys: { at: Position; fifths: number; mode: string }[];
  boundaries: Position[];
  warnings: string[];
}

const child = (node: Element, name: string) => Array.from(node.children).find((element) => element.localName === name);
const value = (node: Element, name: string) => child(node, name)?.textContent?.trim() ?? '';
const accidentals: Accidental[] = ['bb', 'b', '', '#', '##'];

function integer(raw: string, label: string, min: number, max: number): number {
  const number = Number(raw);
  if (!raw || !Number.isSafeInteger(number) || number < min || number > max) throw new Error(`Valor inválido o no compatible en ${label}.`);
  return number;
}

function gcd(a: number, b: number): number {
  return b ? gcd(b, a % b) : a;
}

export function parseMusicXML(xml: string): Score {
  // Standard MusicXML DOCTYPE declarations are accepted. Entity declarations are unnecessary.
  if (/<!ENTITY\s/i.test(xml)) throw new Error('El archivo contiene declaraciones XML de entidades.');
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  const root = document.documentElement;
  if (root.localName === 'parsererror' || document.getElementsByTagName('parsererror').length) throw new Error('XML mal formado o formato comprimido. Exporta MusicXML sin comprimir.');
  if (root.localName !== 'score-partwise') throw new Error('Se requiere MusicXML sin comprimir en formato score-partwise.');
  const grid = Array.from(root.getElementsByTagNameNS('*', 'divisions')).reduce((unit, node) => {
    const divisions = integer(node.textContent?.trim() ?? '', 'divisions', 1, 1000000);
    const next = unit / gcd(unit, divisions) * divisions;
    if (next > 10000000) throw new Error('La resolución rítmica del archivo excede el límite admitido.');
    return next;
  }, 8);
  const score: Score = { unitsPerQuarter: grid, lines: [], measures: [], offsets: [], boundaries: [], keys: [], warnings: [] };
  const names = new Map(Array.from(child(root, 'part-list')?.children ?? []).map((part) => [part.getAttribute('id'), value(part, 'part-name')]));
  const lines = new Map<string, VoiceLine>();
  const warnings = new Set<string>();
  const boundaries = new Map<string, Position>();
  const keys = new Map<string, Score['keys'][number]>();
  const parts = Array.from(root.children).filter((node) => node.localName === 'part');
  const partIds = new Set();
  for (const [partIndex, part] of parts.entries()) {
    const id = part.getAttribute('id');
    if (!id || partIds.has(id)) throw new Error('Cada parte necesita un identificador distinto.');
    partIds.add(id);
    let divisions = 1;
    let pulse: number | null = null;
    let nominalLength = 0;
    const measures = Array.from(part.children).filter((node) => node.localName === 'measure');
    if (partIndex && measures.length !== score.measures.length) throw new Error('Las partes tienen distinto número de compases.');
    for (const [index, measure] of measures.entries()) {
      const label = measure.getAttribute('number') ?? String(index + 1);
      const knownMeasure = score.measures[index];
      if (knownMeasure && label !== knownMeasure.label) throw new Error('La numeración de compases difiere entre partes.');
      let tick = 0;
      let furthest = 0;
      let chordStart: number | null = null;
      let meterChanged = false;
      const duration = (node: Element) => integer(value(node, 'duration'), 'duration', 1, 100000000) * (grid / divisions);
      for (const node of Array.from(measure.children)) {
        const name = node.localName;
        if (name === 'attributes') {
          if (child(node, 'transpose')) warnings.add('Se analizan alturas escritas. Comprueba las partes transpositoras.');
          if (child(node, 'divisions')) divisions = integer(value(node, 'divisions'), 'divisions', 1, 1000000);
          const time = child(node, 'time');
          if (time) {
            const beats = value(time, 'beats'), type = value(time, 'beat-type');
            const groups = beats.split('+').map((beat) => Number(beat));
            if (tick || groups.some((beat) => !Number.isSafeInteger(beat) || beat < 1 || beat > 100) || !/^(1|2|4|8|16|32)$/.test(type) || Array.from(time.children).filter((e) => e.localName === 'beats').length !== 1) {
              pulse = null;
              nominalLength = 0;
              warnings.add('Hay compases con métrica sin pulso uniforme compatible. Sus referencias muestran posición en negras.');
            } else {
              const unit = grid * 4 / Number(type);
              const total = groups.reduce((sum, item) => sum + item, 0);
              nominalLength = total * unit;
              pulse = groups.length > 1 ? null : unit * (Number(type) >= 8 && total >= 6 && total % 3 === 0 ? 3 : 1);
            }
            meterChanged = true;
          }
          const key = child(node, 'key');
          if (key && child(key, 'fifths')) {
            const fifths = integer(value(key, 'fifths'), 'fifths', -7, 7);
            const mode = value(key, 'mode');
            const keyId = `${index}:${tick}:${fifths}:${mode}`;
            keys.set(keyId, { at: { measure: index, tick }, fifths, mode });
          }
          continue;
        }
        if (name === 'backup' || name === 'forward') {
          tick += duration(node) * (name === 'backup' ? -1 : 1);
          if (tick < 0) throw new Error(`El cursor retrocede fuera del compás ${label}.`);
          furthest = Math.max(furthest, tick);
          chordStart = null;
          continue;
        }
        if (name === 'barline' && ['light-light', 'light-heavy', 'heavy-light', 'heavy-heavy'].includes(value(node, 'bar-style'))) {
          const at = { measure: index, tick: node.getAttribute('location') === 'left' ? 0 : tick };
          boundaries.set(`${index}:${at.tick}`, at);
        }
        if (name !== 'note') continue;
        const grace = child(node, 'grace');
        const pitch = child(node, 'pitch');
        let note: MusicalNote | null = null;
        if (pitch) {
          const step = value(pitch, 'step');
          if (!/^[A-G]$/.test(step)) throw new Error(`Nota inválida en el compás ${label}.`);
          const alter = value(pitch, 'alter');
          note = {
            letter: step as NoteLetter,
            accidental: accidentals[alter ? integer(alter, 'alter', -2, 2) + 2 : 2],
            octave: integer(value(pitch, 'octave'), 'octave', 0, 9),
          };
        }
        const unpitched = !pitch && !child(node, 'rest');
        if (unpitched) warnings.add('Se han omitido sonidos sin altura escrita.');
        const staff = value(node, 'staff') || '1', voice = value(node, 'voice') || '1';
        const lineId = JSON.stringify([id, staff, voice]);
        let line = lines.get(lineId);
        if (!line) {
          line = { id: lineId, label: `${names.get(id) || id} · pentagrama ${staff} · voz ${voice}`, events: [] };
          lines.set(lineId, line);
        }
        if (grace) {
          if (note) (line.graceNotes ??= []).push({ at: { measure: index, tick }, note, slash: grace.getAttribute('slash') === 'yes' });
          continue;
        }
        const chord = Boolean(child(node, 'chord'));
        if (chord && chordStart === null) throw new Error(`Nota de acorde sin ataque de referencia en el compás ${label}.`);
        const start: number = chord ? chordStart! : tick;
        const length = duration(node);
        chordStart = start;
        if (!chord) tick += length;
        furthest = Math.max(furthest, start + length);
        if (unpitched) continue;
        const notations = child(node, 'notations');
        const ties = [...Array.from(node.children).filter((element) => element.localName === 'tie'), ...Array.from(notations?.children ?? []).filter((element) => element.localName === 'tied')].map((element) => element.getAttribute('type'));
        const beams = Array.from(node.children).filter((element) => element.localName === 'beam')
          .map((beam) => ({ number: beam.getAttribute('number') ?? '1', value: beam.textContent?.trim() ?? '' }))
          .filter(({ number, value }) => /^[1-8]$/.test(number) && ['begin', 'continue', 'end', 'forward hook', 'backward hook'].includes(value));
        line.events.push({ ...(beams.length ? { beams } : {}), at: { measure: index, tick: start }, duration: length, note, tieIn: ties.includes('stop') || ties.includes('continue'), tieOut: ties.includes('start') || ties.includes('continue'), fermata: Boolean(notations && child(notations, 'fermata')) });
      }
      const length = furthest || nominalLength;
      if (!knownMeasure) score.measures.push({ label, pulse, length, nominalLength, pickup: measure.getAttribute('implicit') === 'yes' });
      else {
        if (meterChanged && knownMeasure.pulse !== pulse) {
          knownMeasure.pulse = null;
          warnings.add('La métrica difiere entre partes. Se indica posición en negras.');
        }
        knownMeasure.length = Math.max(knownMeasure.length, length);
      }
    }
  }
  score.lines = [...lines.values()].filter((line) => line.events.some((event) => event.note));
  if (!score.lines.length) throw new Error('La partitura no contiene notas con altura escrita.');
  let offset = 0;
  for (const measure of score.measures) {
    score.offsets.push(offset);
    offset += measure.length;
  }
  score.keys = [...keys.values()].sort((a, b) => absolute(score, a.at) - absolute(score, b.at));
  score.boundaries = [...boundaries.values()].sort((a, b) => absolute(score, a) - absolute(score, b));
  score.warnings = [...warnings];
  return score;
}

export function absolute(score: Score, position: Position): number {
  return score.offsets[position.measure] + position.tick;
}

export function metricPhase(score: Score, { measure, tick }: Position, unit = score.measures[measure].pulse ?? score.unitsPerQuarter): number {
  const info = score.measures[measure];
  const leadIn = info.pickup && info.nominalLength > info.length ? info.nominalLength - info.length : 0;
  return (tick + leadIn) % unit;
}

export function location(score: Score, position: Position): string {
  const measure = score.measures[position.measure];
  const unit = measure.pulse ?? score.unitsPerQuarter;
  const fraction = metricPhase(score, position, unit);
  const divisor = gcd(fraction, unit);
  const capacity = measure.pickup && measure.nominalLength > measure.length ? measure.nominalLength - measure.length : 0;
  const whole = Math.floor((position.tick + capacity) / unit) + 1;
  return `c. ${measure.label}, ${measure.pulse ? 'pulso' : 'negra'} ${whole}${fraction ? ` + ${fraction / divisor}/${unit / divisor}` : ''}`;
}
