import { analyzeSlot } from '@/core/harmony/analysis';
import { noteName } from '@/core/music/noteLabels';
import { chordForDegree } from '@/core/harmony/linking';
import { intervalBetween, sameNote } from '@/core/harmony/pitch';
import { ALL_TONAL_KEYS, tonalKeyLabel } from '@/core/music/tonality/tonalTriadGenerator';
import { keySignatureAccidentalFor, degreeOfLetter } from '@/modules/intervals/keySignature';
import type { ScaleDegree } from '@/modules/intervals/types';
import { absolute, location, type Position, type Score, type ScoreEvent, type VoiceLine } from './musicxml';

type Role = 'bass' | 'soprano';
type PitchedEvent = ScoreEvent & { note: NonNullable<ScoreEvent['note']> };
interface Phrase { role: Role; attacks: PitchedEvent[]; end: number }
const roleLabel = { bass: 'bajo', soprano: 'tiple' };
const degrees: ScaleDegree[] = [1, 2, 3, 4, 5, 6, 7];
const roman = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];

function collectPhrases(score: Score, line: VoiceLine, role: Role): Phrase[] {
  const events = [...line.events].sort((a, b) => absolute(score, a.at) - absolute(score, b.at));
  const phrases: Phrase[] = [];
  let active: Phrase | undefined;
  let previous: ScoreEvent | undefined;
  const boundaries = score.boundaries.map((position) => absolute(score, position));
  const checkTie = (event: ScoreEvent, left?: ScoreEvent) => Boolean(left?.note && event.note && sameNote(left.note, event.note) && left.tieOut && event.tieIn && absolute(score, left.at) + left.duration === absolute(score, event.at));
  for (const event of events) {
    const start = absolute(score, event.at);
    if (!event.note) {
      active = undefined;
      previous = event;
      continue;
    }
    const joined = checkTie(event, previous);
    const split = !active || (!joined && (start > active.end || previous?.fermata || boundaries.some((at) => at > absolute(score, previous!.at) && at <= start)));
    if (split) {
      active = { role, attacks: [], end: start };
      phrases.push(active);
    }
    if (!joined || split) active!.attacks.push({ ...event, note: event.note });
    else active!.attacks.at(-1)!.duration += event.duration;
    active!.end = start + event.duration;
    previous = event;
  }
  return phrases;
}

function endPosition(score: Score, phrase: Phrase): Position {
  const last = phrase.attacks.at(-1)!;
  let measure = last.at.measure;
  while (measure + 1 < score.offsets.length && score.offsets[measure + 1] < phrase.end) measure++;
  return { measure, tick: phrase.end - score.offsets[measure] };
}

function motifKey(attacks: PitchedEvent[]): string {
  const start = attacks[0].note;
  return attacks.map(({ note, duration }) => {
    const interval = intervalBetween(start, note);
    return `${interval.steps}:${interval.semitones}:${duration}`;
  }).join('|');
}

export interface PromptAnalysis {
  report: string;
  phrases: { role: Role; start: Position; end: Position }[];
  matches: { source: Position; target: Position; end: Position; role: Role; consonances: number; coincident: number; attacks: PitchedEvent[]; duration: number }[];
  tonalities: { at: Position; label: string }[];
  chords: { at: Position; role: Role; options: { label: string; notes: PitchedEvent['note'][] }[] }[];
}

export function analyzePrompt(score: Score, assignment: Partial<Record<Role, string>>, initialKeyId: string): string {
  return analyzeScore(score, assignment, initialKeyId).report;
}

export function analyzeScore(score: Score, assignment: Partial<Record<Role, string>>, initialKeyId: string): PromptAnalysis {
  if (assignment.bass && assignment.bass === assignment.soprano) throw new Error('Selecciona líneas distintas para bajo y tiple.');
  const initialKey = ALL_TONAL_KEYS.find((key) => key.id === initialKeyId);
  if (!initialKey) throw new Error('Indica la tonalidad inicial de referencia.');
  const at = (position: Position) => location(score, position);
  const phrases = (['soprano', 'bass'] as const).flatMap((role) => {
    const id = assignment[role];
    if (!id) return [];
    const line = score.lines.find((candidate) => candidate.id === id);
    if (!line) throw new Error('La línea elegida no pertenece al archivo.');
    const notes = line.events.filter((event) => event.note).sort((a, b) => absolute(score, a.at) - absolute(score, b.at));
    if (notes.some((event, index) => index > 0 && absolute(score, notes[index - 1].at) + notes[index - 1].duration > absolute(score, event.at))) {
      throw new Error(`La línea de ${roleLabel[role]} tiene alturas simultáneas. Selecciona una voz monódica.`);
    }
    return collectPhrases(score, line, role);
  }).sort((a, b) => absolute(score, a.attacks[0].at) - absolute(score, b.attacks[0].at));
  if (!phrases.length) throw new Error('Selecciona al menos una línea dada.');
  const keyChanges = new Map<number, typeof initialKey | null>();
  const declared = new Map<number, string>();
  for (const mark of score.keys) {
    const time = absolute(score, mark.at);
    const keys = ALL_TONAL_KEYS.filter(({ keySignature, mode }) => (keySignature.accidentalType === 'flat' ? -1 : 1) * keySignature.accidentalCount === mark.fifths && (!['major', 'minor'].includes(mark.mode) || mode === mark.mode));
    const key = keys.length === 1 ? keys[0] : null;
    const label = keys.map(tonalKeyLabel).join(' / ');
    if (declared.has(time) && declared.get(time) !== label) {
      keyChanges.set(time, null);
      declared.set(time, 'indicaciones de tonalidad discrepantes');
    } else {
      keyChanges.set(time, key);
      declared.set(time, label);
    }
  }
  const changes = [...keyChanges].sort((a, b) => a[0] - b[0]);
  const contextAt = (position: Position) => changes.findLast(([time]) => time > 0 && time <= absolute(score, position))?.[1];
  const keyAt = (position: Position) => {
    const context = contextAt(position);
    return context === undefined ? initialKey : context;
  };
  const extent = (phrase: Phrase) => `${at(phrase.attacks[0].at)} a ${at(phrase.attacks.at(-1)!.at)} (último ataque)`;
  const form = phrases.map((phrase) => `${extent(phrase)} · ${roleLabel[phrase.role]} dado · ${phrase.attacks.length} ataques. Fin del tramo en ${at(endPosition(score, phrase))}.`);
  const openings = phrases.map((phrase) => phrase.attacks.slice(0, 4)).filter((notes) => notes.length === 4);
  const patterns = new Map<string, { first: Position; occurrences: Position[] }>();
  for (const notes of openings) {
    patterns.set(motifKey(notes), { first: patterns.get(motifKey(notes))?.first ?? notes[0].at, occurrences: [] });
  }
  for (const phrase of phrases) {
    for (let index = 0; index + 4 <= phrase.attacks.length; index++) {
      const window = phrase.attacks.slice(index, index + 4);
      patterns.get(motifKey(window))?.occurrences.push(window[0].at);
    }
  }
  const themes = [...patterns.values()].filter(({ occurrences }) => occurrences.length > 1).map(({ first, occurrences }) =>
    `${at(first)} · motivo de cuatro ataques con el mismo ritmo y perfil interválico en ${occurrences.map(at).join(' / ')}. Puede estar transportado.`);
  const exchanges: string[] = [];
  const matches: PromptAnalysis['matches'] = [];
  for (let i = 1; i < phrases.length; i++) {
    const previous = phrases[i - 1], current = phrases[i];
    if (previous.role === current.role || previous.end > absolute(score, current.attacks[0].at)) continue;
    exchanges.push(`${at(current.attacks[0].at)} · relevo de ${roleLabel[previous.role]} a ${roleLabel[current.role]}. Contrastar el inicio de ambos tramos (${at(previous.attacks[0].at)} / ${at(current.attacks[0].at)}) para buscar una posible reexposición. La coincidencia formal requiere comprobar el encaje entre voces.`);
  }
  // Compare complementary openings without treating the implied accompaniment as given.
  for (const [index, first] of phrases.entries()) {
    for (const second of phrases.slice(index + 1)) {
      if (first.role === second.role || first.end > absolute(score, second.attacks[0].at)) continue;
      const bass = first.role === 'bass' ? first : second;
      const upper = first.role === 'soprano' ? first : second;
      const bassStart = absolute(score, bass.attacks[0].at);
      const upperStart = absolute(score, upper.attacks[0].at);
      const duration = Math.min(bass.end - bassStart, upper.end - upperStart);
      const upperEvents = upper.attacks.map((event) => ({ event, time: absolute(score, event.at) - upperStart }));
      const bassEvents = bass.attacks.map((event) => ({ event, time: absolute(score, event.at) - bassStart }));
      const sharedAttacks = bassEvents.filter(({ time }) => time < duration && upperEvents.some((event) => event.time === time));
      if (sharedAttacks.length < 3) continue;
      let consonances = 0;
      for (const { event, time } of sharedAttacks) {
        const top = upperEvents.find((entry) => entry.time === time)!.event;
        const interval = intervalBetween(event.note, top.note);
        const imperfect = [3, 6].includes(interval.simple) && ['major', 'minor'].includes(interval.quality ?? '');
        const perfect = [1, 5].includes(interval.simple) && interval.quality === 'perfect';
        if (interval.semitones >= 0 && (imperfect || perfect)) consonances++;
      }
      matches.push({ source: first.attacks[0].at, target: second.attacks[0].at,
        end: endPosition(score, second), role: first.role, consonances, coincident: sharedAttacks.length,
        attacks: first.attacks, duration });
      exchanges.push(`${at(first.attacks[0].at)} ↔ ${at(second.attacks[0].at)} · superposición de bajo y tiple: ${consonances} de ${sharedAttacks.length} ataques coincidentes forman consonancia. Comprobación parcial de encaje para reexposición. Las disonancias y los finales requieren interpretación.`);
    }
  }
  const harmony = [`Tonalidad inicial seleccionada · ${tonalKeyLabel(initialKey)}.`];
  const tonalities: PromptAnalysis['tonalities'] = [{ at: { measure: 0, tick: 0 }, label: tonalKeyLabel(initialKey) }];
  const chords: PromptAnalysis['chords'] = [];
  for (const [time, label] of declared) {
    const mark = score.keys.find(({ at: position }) => absolute(score, position) === time)!;
    if (time > 0) tonalities.push({ at: mark.at, label: label || 'Tonalidad indeterminada' });
    harmony.push(`${at(mark.at)} · indicación escrita · ${label}. Una armadura por sí sola admite varias lecturas.`);
  }
  const chordOptions = new Map<string, ReturnType<typeof chordForDegree>[]>();
  for (const phrase of phrases) {
    const first = phrase.attacks[0], last = phrase.attacks.at(-1)!;
    const lastKey = keyAt(last.at);
    if (lastKey) {
      const degree = degreeOfLetter(lastKey.tonic.letter, last.note.letter);
      const previous = phrase.attacks.at(-2);
      const movement = previous && intervalBetween(previous.note, last.note);
      const endsOnTonic = sameNote(last.note, { ...lastKey.tonic, octave: last.note.octave });
      if (endsOnTonic && movement && previous && keyAt(previous.at)?.id === lastKey.id) {
        const previousDegree = degreeOfLetter(lastKey.tonic.letter, previous.note.letter);
        const previousIsDiatonic = previous.note.accidental === keySignatureAccidentalFor(previous.note.letter, lastKey.keySignature);
        const bassGesture = phrase.role === 'bass' && previousDegree === 5 && previousIsDiatonic;
        const upperGesture = phrase.role === 'soprano' && ((previousDegree === 7 && movement.steps === 1 && movement.semitones === 1)
          || (previousDegree === 2 && previousIsDiatonic && movement.steps === -1));
        if (bassGesture || upperGesture) harmony.push(`${at(previous.at)} → ${at(last.at)} · ${roleLabel[phrase.role]} ${previousDegree}–${degree}. Gesto compatible con cierre en ${tonalKeyLabel(lastKey)}. La cadencia requiere confirmar las demás voces.`);
      }
    }
    for (const event of first === last ? [first] : [first, last]) {
      const key = keyAt(event.at);
      if (!key) {
        harmony.push(`${at(event.at)} · tonalidad local indeterminada a partir de la armadura escrita.`);
        continue;
      }
      if (!chordOptions.has(key.id)) chordOptions.set(key.id, degrees.map((degree) => chordForDegree(key, degree)));
      const options = chordOptions.get(key.id)!.flatMap((chord, index) => {
        const tone = chord?.tones.find(({ letter, accidental }) => letter === event.note.letter && accidental === event.note.accidental);
        const inversion = tone && ({ root: '', third: '6', fifth: '6/4', seventh: '' })[tone.role];
        if (!chord || !tone) return [];
        const tones = phrase.role === 'bass' ? [...chord.tones.slice(chord.tones.indexOf(tone)), ...chord.tones.slice(0, chord.tones.indexOf(tone))] : chord.tones;
        let octave = 3;
        const notes = tones.map(({ letter, accidental }, toneIndex) => {
          if (toneIndex && 'CDEFGAB'.indexOf(letter) < 'CDEFGAB'.indexOf(tones[toneIndex - 1].letter)) octave++;
          return { letter, accidental, octave };
        });
        return [{ label: `${roman[index]}${phrase.role === 'bass' && inversion ? ` (${inversion})` : ''}`, notes }];
      });
      if (options.length) chords.push({ at: event.at, role: phrase.role, options });
      harmony.push(`${at(event.at)} · ${roleLabel[phrase.role]} · tríadas compatibles en ${tonalKeyLabel(key)}: ${options.map(({ label }) => label).join(', ') || 'ninguna del repertorio diatónico/funcional consultado'}. Lectura provisional.`);
    }
    for (const event of phrase.attacks) {
      const key = keyAt(event.at);
      if (!key || event.note.accidental === keySignatureAccidentalFor(event.note.letter, key.keySignature)) continue;
      const slot = analyzeSlot({ voices: { [phrase.role]: event.note } }, key, 0);
      if (slot.voices[phrase.role]?.isLeadingTone && key.mode === 'minor') continue;
      harmony.push(`${at(event.at)} · ${roleLabel[phrase.role]} · ${noteName(event.note.letter, event.note.accidental)} queda fuera de la armadura de referencia. Puede señalar tonicización, modulación o cromatismo melódico.`);
    }
  }
  const section = (heading: string, lines: string[], empty: string) => [heading, ...(lines.length ? lines : [empty])].join('\n');
  const report = [
    section('Forma · tramos delimitados por silencios, calderones o barras', form, ''),
    section('Relevo de voces y reexposición', exchanges, 'No se localizó un relevo entre tramos separados de bajo y tiple.'),
    section('Motivos recurrentes', themes, 'Sin coincidencias literales de ritmo y perfil interválico en los motivos iniciales de cuatro ataques.'),
    section('Armonía · indicios del enunciado', harmony, ''),
    ...(score.warnings.length ? [section('Observaciones de importación', score.warnings, '')] : []),
  ].join('\n\n');
  return { report, phrases: phrases.map((phrase) => ({ role: phrase.role, start: phrase.attacks[0].at, end: endPosition(score, phrase) })),
    matches, tonalities, chords };
}
