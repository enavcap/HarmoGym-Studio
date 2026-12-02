import { intervalBetween, pitchClassOf } from '@/core/harmony/pitch';
import { noteName } from '@/core/music/noteLabels';
import { ALL_TONAL_KEYS, tonalKeyLabel } from '@/core/music/tonality/tonalTriadGenerator';
import { keySignatureAccidentalFor } from '@/modules/intervals/keySignature';
import { absolute, location, type Position, type Score, type VoiceLine } from './musicxml';

type Role = 'bass' | 'soprano';
type Key = typeof ALL_TONAL_KEYS[number];
type Pitch = NonNullable<VoiceLine['events'][number]['note']>;
interface Arrival { at: Position; key: Key }
export interface EnharmonicMark { at: Position; role: Role; label: string }

const name = (note: Pitch) => noteName(note.letter, note.accidental);
const changedSpelling = (left: Pitch, right: Pitch) =>
  pitchClassOf(left) === pitchClassOf(right) && (left.letter !== right.letter || left.accidental !== right.accidental);

export function analyzeEnharmony(
  score: Score,
  assignment: Partial<Record<Role, string>>,
  keyAt: (position: Position) => Key,
  arrivals: Arrival[],
) {
  const marks: EnharmonicMark[] = [];
  const report: string[] = [];
  const search = arrivals.map((arrival) => ({ ...arrival, time: absolute(score, arrival.at) }));
  for (const role of ['bass', 'soprano'] as const) {
    const line = score.lines.find(({ id }) => id === assignment[role]);
    if (!line?.graceNotes?.length) continue;
    const attacks = line.events.filter((event): event is typeof event & { note: Pitch } => event.note !== null);
    const byTime = new Map(attacks.map((event, index) => [absolute(score, event.at), { event, previous: attacks[index - 1] }]));
    const graceGroups = Map.groupBy(line.graceNotes, ({ at }) => absolute(score, at));
    for (const [time, graces] of graceGroups) {
      const entry = byTime.get(time);
      if (!entry) continue;
      const expected = entry.event;
      const principal = expected.note;
      const previous = entry.previous?.note;
      const key = keyAt(expected.at);
      const window = 6 * score.unitsPerQuarter;
      const reference = entry.previous ? keyAt(entry.previous.at) : key;
      const supportsTonic = (destination: Key) => {
        const relationship = (pitchClassOf(principal) - pitchClassOf(destination.tonic) + 12) % 12;
        return [0, 7].includes(relationship) || graces.some(({ note }) =>
          (pitchClassOf(destination.tonic) - pitchClassOf(note) + 12) % 12 === 1);
      };
      const support = search.find((arrival) => arrival.time >= time && arrival.time <= time + window
        && arrival.key.id !== reference.id && supportsTonic(arrival.key));
      const at = location(score, expected.at);
      const declaration = key.id !== reference.id ? key : undefined;
      const pitches = graces.map(({ note }) => note);
      const respelling = pitches.flatMap((note, index) => {
        const before = index ? pitches[index - 1] : previous;
        if (changedSpelling(note, principal)) return [{ from: note, to: principal }];
        return before && changedSpelling(before, note) ? [{ from: before, to: note }] : [];
      })[0];
      const last = pitches.at(-1)!;
      const resolution = intervalBetween(last, principal);
      const altered = last.accidental !== keySignatureAccidentalFor(last.letter, reference.keySignature);
      const semitone = Math.abs(resolution.semitones) === 1 && Math.abs(resolution.steps) === 1;
      const target = declaration ?? support?.key;
      const kind = graces.every(({ slash }) => slash) ? 'Nota de adorno escrita' : 'Apoyatura escrita';
      if (respelling) {
        const spelling = `${name(respelling.from)} → ${name(respelling.to)}`;
        const keyLabel = target ? ` · posible llegada a ${tonalKeyLabel(target)}` : '';
        marks.push({ at: expected.at, role, label: `Enarmonía · ${spelling}${keyLabel}` });
        report.push(`${at} · ${kind} · ${spelling} conserva la altura y cambia la grafía.${target
          ? ` La ${declaration ? 'indicación escrita' : 'llegada cadencial próxima'} apoya una posible reinterpretación hacia ${tonalKeyLabel(target)}.`
          : ' La tonalidad de llegada queda abierta.'}`);
      } else if (target && altered && semitone) {
        marks.push({ at: expected.at, role, label: `Apoyatura · posible giro a ${tonalKeyLabel(target)}` });
        report.push(`${at} · ${kind} · ${name(last)} → ${name(principal)}. El semitono cromático y la llegada a ${tonalKeyLabel(target)} señalan un posible giro tonal. La grafía no confirma una reinterpretación enarmónica.`);
      } else {
        const names = pitches.map(name).join(' → ');
        report.push(`${at} · ${kind} · ${names} → ${name(principal)}. Sin cambio de grafía ni confirmación tonal en el entorno.`);
      }
    }
  }
  marks.sort((left, right) => absolute(score, left.at) - absolute(score, right.at));
  return { marks, report };
}
