import { analyzeSlot } from '@/core/harmony/analysis';
import { noteName } from '@/core/music/noteLabels';
import { analyzeHarmony, type HarmonicPoint } from './harmony';
import { analyzeEnharmony, type EnharmonicMark } from './enharmony';
import { analyzeForm, type Fit, type Phrase, type Recurrence } from './form';
import { intervalBetween, sameNote } from '@/core/harmony/pitch';
import { ALL_TONAL_KEYS, tonalKeyLabel } from '@/core/music/tonality/tonalTriadGenerator';
import { keySignatureAccidentalFor, degreeOfLetter } from '@/modules/intervals/keySignature';
import { absolute, location, type Position, type Score, type ScoreEvent, type VoiceLine } from './musicxml';

type Role = 'bass' | 'soprano';
const roleLabel = { bass: 'bajo', soprano: 'tiple' };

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

export interface PromptAnalysis {
  report: string;
  phrases: { role: Role; start: Position; end: Position }[];
  model: { at: Position; role: Role };
  recurrences: Recurrence[];
  matches: Fit[];
  tonalities: { at: Position; label: string }[];
  chords: HarmonicPoint[];
  enharmony: EnharmonicMark[];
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
  const thematic = analyzeForm(score, phrases);
  const themes = thematic.recurrences.map(({ at: entry, end, role, length, transport }) =>
    `${at(entry)} → ${at(end)} · ${roleLabel[role]} · ${length} ataques del motivo inicial · ${transport}.`);
  const exchanges = thematic.fits.map((fit) =>
    `${at(fit.source)} ↔ ${at(fit.target)} · tiple ${fit.transport} sobre el bajo, durante ${Number((fit.duration / score.unitsPerQuarter).toFixed(2))} negras · ${fit.consonances} de ${fit.coincident} ataques coincidentes consonantes.`);
  const harmony = [`Tonalidad inicial seleccionada · ${tonalKeyLabel(initialKey)}.`];
  const tonalities: PromptAnalysis['tonalities'] = [{ at: { measure: 0, tick: 0 }, label: tonalKeyLabel(initialKey) }];
  const harmonicAnalysis = analyzeHarmony(score, phrases, (position) => keyAt(position) ?? initialKey);
  tonalities.push(...harmonicAnalysis.tonalities);
  const enharmony = analyzeEnharmony(score, assignment, (position) => keyAt(position) ?? initialKey, harmonicAnalysis.cadential);
  for (const [time, label] of declared) {
    const mark = score.keys.find(({ at: position }) => absolute(score, position) === time)!;
    if (time > 0) tonalities.push({ at: mark.at, label: label || 'Tonalidad indeterminada' });
    harmony.push(`${at(mark.at)} · indicación escrita · ${label}. Una armadura por sí sola admite varias lecturas.`);
  }
  for (const phrase of phrases) {
    const last = phrase.attacks.at(-1)!;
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
    section('Reexposición del motivo inicial', [`Modelo · ${at(thematic.model.at)} · ${roleLabel[thematic.model.role]}.`,
      ...(themes.length ? themes : ['No se encontró una recurrencia melódico-rítmica de al menos tres ataques.'])], ''),
    section('Pruebas de encaje entre tiple y bajo', exchanges, 'No se encontró un tramo complementario para superponer.'),
    section('Tonalidades y cadencias', harmony, ''),
    ...(enharmony.report.length ? [section('Apoyaturas e indicios de enarmonía', enharmony.report, '')] : []),
    section('Lectura armónica por negra y subdivisiones', harmonicAnalysis.linesOfReport, 'Sin puntos armónicos interpretables.'),
    ...(score.warnings.length ? [section('Observaciones de importación', score.warnings, '')] : []),
  ].join('\n\n');
  return { report, phrases: phrases.map((phrase) => ({ role: phrase.role, start: phrase.attacks[0].at, end: endPosition(score, phrase) })),
    model: thematic.model, recurrences: thematic.recurrences, matches: thematic.fits, tonalities: tonalities.sort((left, right) => absolute(score, left.at) - absolute(score, right.at)), chords: harmonicAnalysis.chords, enharmony: enharmony.marks };
}
