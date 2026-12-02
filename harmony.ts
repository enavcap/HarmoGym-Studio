import { intervalBetween } from '@/core/harmony/pitch';
import { listTonalChordDefinitions } from '@/core/music/tonality/tonalChordDefinitions';
import { ALL_TONAL_KEYS, buildTonalChord, tonalKeyLabel } from '@/core/music/tonality/tonalTriadGenerator';
import type { TonalChord } from '@/core/music/tonality/types';
import { keySignatureAccidentalFor } from '@/modules/intervals/keySignature';
import { absolute, location, type Position, type Score, type ScoreEvent } from './musicxml';

type Role = 'bass' | 'soprano';
type Pitch = NonNullable<ScoreEvent['note']>;
type Key = typeof ALL_TONAL_KEYS[number];
type Pitched = ScoreEvent & { note: Pitch };
interface Line { role: Role; attacks: Pitched[] }
interface Sound { role: Role; note: Pitch; time: number; ornamental: boolean; end: number }
export interface HarmonicPoint { at: Position; role: Role; options: { label: string; notes: Pitch[] }[] }
interface Cadence { key: Key; from: number; to: number; at: Position; local: boolean }
const sameSpelling = (a: Pick<Pitch, 'letter' | 'accidental'>, b: Pick<Pitch, 'letter' | 'accidental'>) =>
  a.letter === b.letter && a.accidental === b.accidental;
const outOfKey = (note: Pitch, key: Key) => note.accidental !== keySignatureAccidentalFor(note.letter, key.keySignature);

function sonorities(lines: Line[], score: Score) {
  const sounds: Sound[] = [];
  for (const { role, attacks } of lines) {
    for (const [index, event] of attacks.entries()) {
      const time = absolute(score, event.at);
      const before = attacks[index - 1], after = attacks[index + 1];
      let ornamental = false;
      if (before && after && event.duration <= score.unitsPerQuarter / 2
        && absolute(score, before.at) + before.duration === time && time + event.duration === absolute(score, after.at)) {
        const into = intervalBetween(before.note, event.note), out = intervalBetween(event.note, after.note);
        ornamental = Math.abs(into.steps) === 1 && Math.abs(out.steps) === 1
          && Math.abs(into.semitones) <= 2 && Math.abs(out.semitones) <= 2
          && (into.steps === out.steps || sameSpelling(before.note, after.note));
      }
      sounds.push({ note: event.note, role, time, ornamental, end: time + event.duration });
    }
  }
  return sounds.sort((left, right) => left.time - right.time);
}

function chordLibrary() {
  const cache = new Map<string, TonalChord[]>();
  return (key: Key) => {
    if (!cache.has(key.id)) {
      const definitions = listTonalChordDefinitions({ mode: key.mode, categories: ['diatonic', 'functional', 'secondaryDominant'], sizes: ['triad', 'seventh'] });
      cache.set(key.id, definitions.flatMap((definition) => {
        if (definition.size === 'seventh' && definition.degree !== 5 && definition.category !== 'secondaryDominant') return [];
        const chord = buildTonalChord(key, definition);
        return chord ? [chord] : [];
      }));
    }
    return cache.get(key.id)!;
  };
}

function cadences(score: Score, lines: Line[], sounds: Sound[], keyAt: (at: Position) => Key, library: ReturnType<typeof chordLibrary>) {
  const evidence: Cadence[] = [];
  const byRole = Map.groupBy(sounds, ({ role }) => role);
  const soundingAt = (line: Sound[], time: number) => {
    let low = 0, high = line.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (line[middle].time <= time) low = middle + 1;
      else high = middle;
    }
    const candidate = line[low - 1];
    return candidate && candidate.end > time ? candidate : undefined;
  };
  for (const { role, attacks } of lines) {
    for (let index = 1; index < attacks.length; index++) {
      const before = attacks[index - 1], arrival = attacks[index];
      const from = absolute(score, before.at), to = absolute(score, arrival.at);
      if (from + before.duration !== to || to - from > 3 * score.unitsPerQuarter) continue;
      const closing = index === attacks.length - 1;
      const reference = keyAt(arrival.at);
      const opposite = byRole.get(role === 'bass' ? 'soprano' : 'bass') ?? [];
      const coincidentBefore = soundingAt(opposite, from);
      const coincidentAfter = soundingAt(opposite, to);
      const candidates = ALL_TONAL_KEYS.filter((key) => sameSpelling(key.tonic, arrival.note));
      for (const key of candidates) {
        const chords = library(key);
        const dominant = chords.find((chord) => chord.degree === 5 && chord.size === 'triad' && chord.quality === 'major' && !chord.targetDegree);
        if (!dominant) continue;
        const root = dominant.tones[0], leading = dominant.tones[1];
        const move = intervalBetween(before.note, arrival.note);
        const bassGesture = role === 'bass' && sameSpelling(before.note, root);
        const leadingGesture = role === 'soprano' && move.steps === 1 && move.semitones === 1 && sameSpelling(before.note, leading);
        if (!bassGesture && !leadingGesture) continue;
        const supported = bassGesture ? coincidentBefore && sameSpelling(coincidentBefore.note, leading)
          : coincidentBefore && coincidentAfter && sameSpelling(coincidentBefore.note, root) && sameSpelling(coincidentAfter.note, key.tonic);
        const local = key.id !== reference.id;
        const knownMode = library(reference).find((chord) => !chord.targetDegree && chord.size === 'triad' && sameSpelling(chord.tones[0], key.tonic))?.quality;
        const actualThird = coincidentAfter && chords.find((chord) => chord.degree === 1 && chord.size === 'triad' && !chord.targetDegree)?.tones[1];
        const modeFits = Boolean(actualThird && sameSpelling(actualThird, coincidentAfter!.note)) || knownMode === key.mode;
        const chromatic = outOfKey(before.note, reference) || Boolean(coincidentBefore && outOfKey(coincidentBefore.note, reference));
        if (local ? !(modeFits && ((supported && (closing || chromatic)) || (closing && leadingGesture && chromatic))) : !(closing || supported)) continue;
        // A tonal arrival already covered by an explicitly written key is a cadence in that key.
        evidence.push({ key, from, to, at: arrival.at, local });
      }
    }
  }
  return [...new Map(evidence.map((entry) => [`${entry.from}:${entry.to}:${entry.key.id}`, entry])).values()]
    .sort((left, right) => left.to - right.to);
}

function rank(chords: TonalChord[], active: Sound[], following: Sound[], key: Key, previous?: TonalChord, cadenceDegree?: number) {
  const bass = active.find((sound) => sound.role === 'bass');
  return chords.flatMap((chord) => {
    const matching = active.map(({ note }) => chord.tones.find((tone) => sameSpelling(tone, note)));
    const unexplained = active.filter((sound, index) => !matching[index] && !sound.ornamental);
    if (unexplained.length || !matching.some(Boolean)) return [];
    if (chord.targetDegree) {
      const target = chords.find((candidate) => candidate.degree === chord.targetDegree && candidate.size === 'triad' && !candidate.targetDegree);
      const resolves = target && following.some((sound) => sameSpelling(sound.note, target.tones[0]));
      const distinctive = active.some(({ note }) => outOfKey(note, key) && chord.tones.some((tone) => sameSpelling(tone, note)))
        || (chord.size === 'seventh' && matching.some((tone) => tone?.role === 'seventh'));
      if (!resolves || !distinctive) return [];
    }
    const lowest = bass && chord.tones.findIndex((tone) => sameSpelling(tone, bass.note));
    const inversion = lowest && lowest > 0 ? lowest : 0;
    const seventhPresent = matching.some((tone) => tone?.role === 'seventh');
    const score = matching.filter(Boolean).length * 3 - (inversion === 2 ? 1.8 : inversion ? 0.6 : 0)
      + (bass && lowest === 0 ? 1.2 : 0) + (chord.size === 'seventh' ? seventhPresent ? 1.6 : -1.6 : 0)
      + (!chord.targetDegree && [1, 4, 5].includes(chord.degree) ? 0.8 : 0)
      + (chord.romanLabel === previous?.romanLabel ? 0.75 : 0)
      + (previous?.degree === 5 && chord.degree === 1 ? 1.3 : 0)
      + (chord.degree === cadenceDegree && !chord.targetDegree ? 3 : 0)
      - (active.length - matching.filter(Boolean).length) * 1.4;
    return [{ chord, score, inversion }];
  }).sort((left, right) => right.score - left.score);
}

function spell(chord: TonalChord, inversion: number) {
  const tones = [...chord.tones.slice(inversion), ...chord.tones.slice(0, inversion)];
  let octave = 3;
  const notes = tones.map(({ letter, accidental }, index) => {
    if (index && 'CDEFGAB'.indexOf(letter) < 'CDEFGAB'.indexOf(tones[index - 1].letter)) octave++;
    return { letter, accidental, octave };
  });
  const figures = (chord.size === 'seventh' ? ['', '6/5', '4/3', '4/2'] : ['', '6', '6/4'])[inversion];
  return { label: figures ? `${chord.romanLabel} (${figures})` : chord.romanLabel, notes };
}

export function analyzeHarmony(score: Score, lines: Line[], keyAt: (at: Position) => Key) {
  const sounds = sonorities(lines, score);
  const library = chordLibrary();
  const cadential = cadences(score, lines, sounds, keyAt, library);
  const atTime = (time: number): Position => {
    let low = 0, high = score.offsets.length;
    while (low + 1 < high) {
      const middle = Math.floor((low + high) / 2);
      if (score.offsets[middle] <= time) low = middle;
      else high = middle;
    }
    return { measure: low, tick: time - score.offsets[low] };
  };
  const checkpoints = new Set(sounds.map(({ time }) => time));
  const arrivals = Map.groupBy(cadential, ({ to }) => to);
  const departures = Map.groupBy(cadential, ({ from }) => from);
  const quarter = score.unitsPerQuarter;
  const offsetRange = (sound: Sound) => {
    const start = atTime(sound.time).measure;
    for (let measure = start; measure < score.offsets.length && score.offsets[measure] < sound.end; measure++) {
      const offset = score.offsets[measure];
      const length = Math.min(score.measures[measure].length, sound.end - offset);
      const tick = Math.max(0, sound.time - offset);
      const pulse = score.measures[measure].pulse;
      const steps = pulse && pulse % quarter ? [quarter, pulse] : [quarter];
      for (const step of steps) {
        for (let point = Math.ceil(tick / step) * step; point < Math.min(length, 128 * quarter); point += step) checkpoints.add(offset + point);
      }
    }
  };
  sounds.forEach(offsetRange);
  const positions = [...checkpoints].sort((a, b) => a - b);
  const chords: HarmonicPoint[] = [];
  const tonalities: { at: Position; label: string }[] = [];
  const linesOfReport = cadential.map(({ from, at, key, local }) => {
    if (local) tonalities.push({ at, label: `${tonalKeyLabel(key)} · llegada posible` });
    return `${location(score, atTime(from))} → ${location(score, at)} · ${local ? 'Tonicización o llegada local posible a' : 'Gesto cadencial compatible con'} ${tonalKeyLabel(key)}.`;
  });

  let nextSound = 0;
  let active: Sound[] = [];
  let previous: TonalChord | undefined;
  let previousAt = -Infinity;
  let lastKey = '';
  const localCadences = cadential.filter(({ local }) => local).sort((left, right) => left.from - right.from);
  let nextLocal = 0;
  let localContext: Cadence | undefined;
  for (const time of positions) {
    const at = atTime(time);
    active = active.filter(({ end }) => end > time);
    const attacks: Sound[] = [];
    while (nextSound < sounds.length && sounds[nextSound].time <= time) {
      const event = sounds[nextSound++];
      if (event.end > time) attacks.push(event);
    }
    active.push(...attacks);
    if (!active.length) continue;
    const arrival = arrivals.get(time)?.[0], departure = departures.get(time)?.[0];
    const cadence = arrival ?? departure;
    while (nextLocal < localCadences.length && localCadences[nextLocal].from <= time) localContext = localCadences[nextLocal++];
    const reference = keyAt(at);
    const key = cadence?.local ? cadence.key : localContext && time <= localContext.to ? localContext.key : reference;
    if (time - previousAt > quarter * 2 || lastKey !== key.id) previous = undefined;
    const pulse = score.measures[at.measure].pulse;
    const onGrid = at.tick % quarter === 0 || (pulse != null && at.tick % pulse === 0);
    const atEighth = at.tick % (quarter / 2) === 0;
    const bassAttack = attacks.find(({ role }) => role === 'bass');
    const supportsSubdivision = (bassAttack && !bassAttack.ornamental) || attacks.filter((sound) => !sound.ornamental).length > 1
      || attacks.some((sound) => !sound.ornamental && (outOfKey(sound.note, key)
        || (active.length > 1 && previous && !previous.tones.some((tone) => sameSpelling(tone, sound.note)))));
    if (!onGrid && !cadence && !(atEighth && (supportsSubdivision || !previous))) continue;
    const lookAhead = sounds.slice(nextSound, nextSound + 4).filter((sound) => sound.time - time <= quarter);
    const ranked = rank(library(key), active, lookAhead, key, previous, arrival ? 1 : departure ? 5 : undefined);
    const candidates = ranked.slice(0, 3);
    if (!candidates.length) {
      if (onGrid || cadence) linesOfReport.push(`${location(score, at)} · ${tonalKeyLabel(key)} · sin candidato claro para las voces dadas.`);
      continue;
    }
    const best = candidates[0].chord;
    const options = candidates.map(({ chord, inversion }) => spell(chord, inversion));
    if (!onGrid && !cadence && options[0].label === chords.at(-1)?.options[0]?.label) continue;
    const role = active.some((sound) => sound.role === 'bass') ? 'bass' : 'soprano';
    chords.push({ at, role, options });
    linesOfReport.push(`${location(score, at)} · ${tonalKeyLabel(key)} · ${options.map(({ label }) => label).join(' / ')}${onGrid ? '' : ' · subdivisión'}${active.length === 1 ? ' · una voz dada' : ''}.`);
    previous = best;
    previousAt = time;
    lastKey = key.id;
  }
  return { tonalities, chords, linesOfReport, cadential };
}
