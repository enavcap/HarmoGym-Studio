import { intervalBetween, intervalLabel } from '@/core/harmony/pitch';
import { diatonicPosition, letterFromIndex, pitchSemitones } from '@/modules/intervals/theory';
import { absolute, type Position, type Score, type ScoreEvent } from './musicxml';

type Role = 'bass' | 'soprano';
type Pitch = NonNullable<ScoreEvent['note']>;
export type PitchedEvent = ScoreEvent & { note: Pitch };
export interface Phrase { role: Role; attacks: PitchedEvent[]; end: number }
export interface Recurrence { at: Position; end: Position; role: Role; length: number; transport: string }
export interface Fit {
  source: Position;
  target: Position;
  role: 'soprano';
  consonances: number;
  coincident: number;
  attacks: PitchedEvent[];
  duration: number;
  transport: string;
  quality: number;
}
const minimumAttacks = 3;

function relabel(from: Pitch, to: Pitch) {
  const interval = intervalBetween(from, to);
  return interval.semitones === 0 && interval.steps === 0
    ? 'sin transporte'
    : `${intervalLabel(interval)} ${interval.semitones < 0 ? 'descendente' : 'ascendente'}`;
}

function atTime(score: Score, time: number): Position {
  const measure = Math.max(0, score.offsets.findLastIndex((start) => start <= time));
  return { measure, tick: time - score.offsets[measure] };
}

function findRecurrence(score: Score, model: PitchedEvent[], candidate: PitchedEvent[], offset: number, limit: number) {
  const origin = absolute(score, model[0].at);
  const target = absolute(score, candidate[offset].at);
  const firstPitch = candidate[offset].note;
  let length = 0, duration = 0;
  while (length < model.length && offset + length < candidate.length) {
    const expected = model[length], actual = candidate[offset + length];
    const onset = absolute(score, expected.at) - origin;
    if (onset >= limit || absolute(score, actual.at) - target !== onset) break;
    const a = intervalBetween(model[0].note, expected.note), b = intervalBetween(firstPitch, actual.note);
    if (a.steps !== b.steps || a.semitones !== b.semitones) break;
    duration = Math.min(limit, onset + Math.min(expected.duration, actual.duration));
    length++;
    if (expected.duration !== actual.duration) break;
  }
  return { length, duration };
}

const accidentals = ['bb', 'b', '', '#', '##'] as const;
const ascending = [[0], [1, 2], [3, 4], [5], [7], [8, 9], [10, 11], [12]];
const transpositions = ascending.flatMap((chromatic, steps) => chromatic.flatMap((semitones) => steps
  ? [{ steps, semitones }, { steps: -steps, semitones: -semitones }]
  : [{ steps, semitones }]));

function transpose(note: Pitch, steps: number, semitones: number): Pitch | undefined {
  const position = diatonicPosition(note) + steps;
  const octave = Math.floor(position / 7);
  const letter = letterFromIndex(position);
  const accidental = accidentals[pitchSemitones(note) + semitones - pitchSemitones({ letter, octave, accidental: '' }) + 2];
  return octave >= 0 && octave <= 9 && accidental !== undefined ? { letter, octave, accidental } : undefined;
}

function relative(score: Score, attacks: PitchedEvent[]) {
  const start = absolute(score, attacks[0].at);
  return attacks.map((event) => ({ time: absolute(score, event.at) - start, event }));
}

function consonant(interval: ReturnType<typeof intervalBetween>) {
  return interval.semitones >= 0 && (
    ([3, 6].includes(interval.simple) && ['major', 'minor'].includes(interval.quality ?? ''))
    || ([1, 5].includes(interval.simple) && interval.quality === 'perfect'));
}

function compare(score: Score, bass: PitchedEvent[], upper: PitchedEvent[], duration: number) {
  const below = relative(score, bass), above = relative(score, upper);
  const checkpoints = [...new Set([...below, ...above].map(({ time }) => time).filter((time) => time < duration))]
    .sort((a, b) => a - b);
  let lowerIndex = 0, upperIndex = 0, coincident = 0, consonances = 0;
  let stable = 0, sounded = 0, crossing = 0, parallels = 0;
  let perfect: { simple: number; low: Pitch; high: Pitch } | undefined;
  for (const [index, time] of checkpoints.entries()) {
    while (below[lowerIndex + 1]?.time <= time) lowerIndex++;
    while (above[upperIndex + 1]?.time <= time) upperIndex++;
    const low = below[lowerIndex], high = above[upperIndex];
    if (low.time + low.event.duration <= time || high.time + high.event.duration <= time) continue;
    const interval = intervalBetween(low.event.note, high.event.note);
    const length = Math.min(checkpoints[index + 1] ?? duration, low.time + low.event.duration, high.time + high.event.duration) - time;
    sounded += length;
    if (consonant(interval)) stable += length;
    if (interval.semitones < 0) crossing += length;
    if (low.time === time && high.time === time) {
      coincident++;
      if (consonant(interval)) consonances++;
    }
    const perfectNow = interval.quality === 'perfect' && [1, 5].includes(interval.simple);
    if (perfect && perfectNow && interval.simple === perfect.simple) {
      const bassMotion = intervalBetween(perfect.low, low.event.note).semitones;
      const upperMotion = intervalBetween(perfect.high, high.event.note).semitones;
      if (bassMotion && Math.sign(bassMotion) === Math.sign(upperMotion)) parallels++;
    }
    perfect = perfectNow ? { simple: interval.simple, low: low.event.note, high: high.event.note } : undefined;
  }
  return { coincident, consonances, compared: checkpoints.length, crossing,
    quality: sounded ? stable / sounded - 0.6 * crossing / sounded - 0.22 * parallels / Math.max(1, checkpoints.length - 1) : 0 };
}

export function analyzeForm(score: Score, phrases: Phrase[]) {
  const model = phrases[0];
  const modelStart = absolute(score, model.attacks[0].at);
  const recurrences: Recurrence[] = [];
  const voices = Map.groupBy(phrases, ({ role }) => role);
  const tracks = new Map([...voices].map(([role, entries]) => [role, entries.flatMap(({ attacks }) => attacks)]));
  const opening = tracks.get(model.role)!;
  // Formal phrase boundaries do not limit the comparison. Arrest the match at
  // the first divergence in relative attack, spelling or held duration.
  for (const [role, track] of tracks) {
    for (let index = 0; index <= track.length - minimumAttacks; index++) {
      const first = track[index];
      const time = absolute(score, first.at);
      if (time <= modelStart) continue;
      const limit = role === model.role ? time - modelStart : Infinity;
      const match = findRecurrence(score, opening, track, index, limit);
      if (match.length < minimumAttacks) continue;
      recurrences.push({ at: first.at, end: atTime(score, time + match.duration), role,
        length: match.length, transport: relabel(model.attacks[0].note, first.note) });
    }
  }

  // Join adjacent fragments of the same voice for the encaje even when a
  // fermata or double bar has created a formal division between them.
  const continuous = [...voices.values()].flatMap((entries) => {
    const merged: Phrase[] = [];
    for (const phrase of entries) {
      const last = merged.at(-1);
      if (last && last.end === absolute(score, phrase.attacks[0].at)) {
        last.attacks.push(...phrase.attacks);
        last.end = phrase.end;
      } else merged.push({ ...phrase, attacks: [...phrase.attacks] });
    }
    return merged;
  });
  const locate = (role: Role, at: Position, limit: number) => {
    const phrase = continuous.find((entry) => entry.role === role && entry.attacks.some((attack) => attack.at === at))!;
    const index = phrase.attacks.findIndex((attack) => attack.at === at);
    return { phrase, index, duration: Math.min(limit, phrase.end - absolute(score, at)) };
  };
  const anchors = [locate(model.role, model.attacks[0].at, Infinity),
    ...recurrences.map((entry) => locate(entry.role, entry.at, absolute(score, entry.end) - absolute(score, entry.at)))];
  const writtenUpper = tracks.get('soprano') ?? [];

  const fits: Fit[] = [];
  const seen = new Set<string>();
  for (const anchor of anchors) {
    const thematic = anchor.phrase.attacks.slice(anchor.index);
    const anchorStart = absolute(score, thematic[0].at);
    for (const other of continuous) {
      if (other.role === anchor.phrase.role || other.attacks.length < minimumAttacks) continue;
      const otherStart = absolute(score, other.attacks[0].at);
      // A test projection is only needed when the given voices occur separately.
      if (anchorStart < other.end && otherStart < anchorStart + anchor.duration) continue;
      let duration = Math.min(anchor.duration, other.end - otherStart);
      const bass = anchor.phrase.role === 'bass' ? thematic : other.attacks;
      const upper = anchor.phrase.role === 'soprano' ? thematic : other.attacks;
      const source = upper[0].at, target = bass[0].at;
      const targetTime = absolute(score, target);
      const obstruction = writtenUpper.find((event) => {
        const time = absolute(score, event.at);
        return time < targetTime + duration && time + event.duration > targetTime;
      });
      if (obstruction) duration = Math.min(duration, absolute(score, obstruction.at) - targetTime);
      if (duration <= 0) continue;
      const identity = `${absolute(score, source)}:${absolute(score, target)}:${duration}`;
      if (seen.has(identity)) continue;
      seen.add(identity);
      const start = absolute(score, source);
      const activeUpper = upper.filter((event) => absolute(score, event.at) - start < duration);
      const evaluated = transpositions.flatMap(({ steps, semitones }) => {
        const pitches = activeUpper.map(({ note }) => transpose(note, steps, semitones));
        if (pitches.some((pitch) => !pitch)) return [];
        const attacks = activeUpper.map((event, index) => ({ ...event, note: pitches[index]! }));
        const result = compare(score, bass, attacks, duration);
        if (result.compared < minimumAttacks || (steps && (result.crossing || result.quality < 0.5))) return [];
        const quality = result.quality - Math.abs(semitones) * 0.009;
        return [{ source, target, role: 'soprano' as const, consonances: result.consonances, coincident: result.coincident,
          attacks, duration, transport: relabel(upper[0].note, attacks[0].note), quality }];
      }).sort((left, right) => right.quality - left.quality);
      const literal = evaluated.find((fit) => fit.transport === 'sin transporte');
      const moved = evaluated.filter((fit) => fit !== literal).slice(0, 2);
      if (literal) fits.push(literal);
      fits.push(...moved);
    }
  }
  fits.sort((left, right) => right.duration - left.duration || right.quality - left.quality);
  recurrences.sort((left, right) => absolute(score, left.at) - absolute(score, right.at));
  return { model: { at: model.attacks[0].at, role: model.role }, recurrences, fits };
}
