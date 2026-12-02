import { noteName } from '@/core/music/noteLabels';
import { intervalBetween } from '@/core/harmony/pitch';
import { listTonalChordDefinitions } from '@/core/music/tonality/tonalChordDefinitions';
import { ALL_TONAL_KEYS, buildTonalChord, tonalKeyLabel } from '@/core/music/tonality/tonalTriadGenerator';
import type { TonalChord } from '@/core/music/tonality/types';
import { keySignatureAccidentalFor } from '@/modules/intervals/keySignature';
import { absolute, location, metricPhase, type Position, type Score, type ScoreEvent } from './musicxml';

type Role = 'bass' | 'soprano';
type Pitch = NonNullable<ScoreEvent['note']>;
type Key = typeof ALL_TONAL_KEYS[number];
type Pitched = ScoreEvent & { note: Pitch };
interface Line { role: Role; attacks: Pitched[] }
interface Sound { role: Role; note: Pitch; time: number; ornament?: 'paso' | 'bordadura' | 'apoyatura'; end: number; next?: Pitch }
interface Modulation { key: Key; from: number; arrival: number; until: number; evidence: string }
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
      let ornament: Sound['ornament'];
      if (before && after && event.duration <= score.unitsPerQuarter
        && absolute(score, before.at) + before.duration === time && time + event.duration === absolute(score, after.at)) {
        const into = intervalBetween(before.note, event.note), out = intervalBetween(event.note, after.note);
        const step = (move: ReturnType<typeof intervalBetween>) =>
          Math.abs(move.steps) <= 1 && Math.abs(move.semitones) >= 1 && Math.abs(move.semitones) <= 2;
        if (step(into) && step(out)) {
          if (sameSpelling(before.note, after.note)) ornament = 'bordadura';
          else if (Math.sign(into.semitones) === Math.sign(out.semitones)) ornament = 'paso';
        } else if (Math.abs(into.steps) > 1 && step(out) && event.duration <= score.unitsPerQuarter / 2) ornament = 'apoyatura';
      }
      sounds.push({ note: event.note, role, time, ornament, end: time + event.duration, next: after?.note });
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
        const thirdAtArrival = Boolean(actualThird && sameSpelling(actualThird, coincidentAfter!.note));
        const modeFits = thirdAtArrival || knownMode === key.mode;
        const chromatic = outOfKey(before.note, reference) || Boolean(coincidentBefore && outOfKey(coincidentBefore.note, reference));
        const modalChange = thirdAtArrival && Boolean(coincidentAfter && outOfKey(coincidentAfter.note, reference));
        if (local ? !(modeFits && ((supported && (closing || chromatic || modalChange))
          || (bassGesture && modalChange) || (closing && leadingGesture && chromatic))) : !(closing || supported)) continue;
        // A tonal arrival already covered by an explicitly written key is a cadence in that key.
        evidence.push({ key, from, to, at: arrival.at, local });
      }
    }
  }
  return [...new Map(evidence.map((entry) => [`${entry.from}:${entry.to}:${entry.key.id}`, entry])).values()]
    .sort((left, right) => left.to - right.to);
}

function lowerBound(sounds: Sound[], time: number) {
  let low = 0, high = sounds.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (sounds[middle].time < time) low = middle + 1;
    else high = middle;
  }
  return low;
}

function sustainedKeys(score: Score, evidence: Cadence[], sounds: Sound[], keyAt: (at: Position) => Key, library: ReturnType<typeof chordLibrary>) {
  const quarter = score.unitsPerQuarter;
  const results: Modulation[] = [];
  for (const [index, entry] of evidence.entries()) {
    if (!entry.local || results.some(({ key, from, until }) => key.id === entry.key.id && entry.from >= from && entry.from < until)) continue;
    const reference = keyAt(entry.at);
    const later = evidence.slice(index + 1);
    const rival = later.find(({ key, from }) => key.id !== entry.key.id && from >= entry.to + quarter);
    const written = score.keys.find(({ at }) => absolute(score, at) > entry.to && keyAt(at).id !== reference.id);
    const until = Math.min(rival?.from ?? Infinity, written ? absolute(score, written.at) : Infinity);
    const proofLimit = Math.min(until, entry.to + 16 * quarter);
    const continuation = sounds.slice(lowerBound(sounds, entry.to + 1), lowerBound(sounds, proofLimit));
    const repeated = later.some(({ key, from, to }) => key.id === entry.key.id && to > entry.to && from >= entry.to && to < proofLimit);
    const retained = continuation.filter((sound) => !sound.ornament && outOfKey(sound.note, reference) && !outOfKey(sound.note, entry.key));
    const independent = new Set(retained.map(({ time }) => time));
    const probes = Map.groupBy(continuation.filter(({ ornament }) => !ornament), ({ time }) => time);
    const referenceChords = library(reference).filter(({ targetDegree }) => !targetDegree);
    const localChords = library(entry.key).filter(({ targetDegree }) => !targetDegree);
    const fits = (chords: TonalChord[], notes: Sound[]) => chords.some(({ tones }) =>
      notes.every(({ note }) => tones.some((tone) => sameSpelling(tone, note))));
    const distinctive = [...probes.values()].filter((notes) => notes.length > 1
      && fits(localChords, notes) && !fits(referenceChords, notes));
    const end = continuation.at(-1)?.time ?? entry.to;
    const persists = (repeated && end - entry.to >= quarter)
      || (end - entry.to >= 2 * quarter && independent.size >= 3)
      || (end - entry.to >= quarter && independent.size >= 1 && distinctive.length >= 1);
    if (!persists) continue;
    const lastSupport = Math.max(entry.to, ...independent, ...(repeated ? later.filter(({ key, to }) => key.id === entry.key.id && to < proofLimit).map(({ to }) => to) : []));
    let contradiction: number | undefined;
    let previousContradiction: number | undefined;
    for (let cursor = lowerBound(sounds, lastSupport + 1); cursor < sounds.length && sounds[cursor].time < until; cursor++) {
      const sound = sounds[cursor];
      if (sound.ornament) continue;
      if (!outOfKey(sound.note, entry.key) && outOfKey(sound.note, reference)) previousContradiction = undefined;
      if (!outOfKey(sound.note, reference) && outOfKey(sound.note, entry.key)) {
        if (previousContradiction !== undefined && sound.time > previousContradiction && sound.time - previousContradiction <= 4 * quarter) {
          contradiction = previousContradiction;
          break;
        }
        previousContradiction = sound.time;
      }
    }
    results.push({ key: entry.key, from: entry.from, arrival: entry.to, until: contradiction ?? until,
      evidence: repeated ? 'repite el cierre en la nueva tónica' : distinctive.length ? 'la continuación contiene sonoridades propias de la nueva tonalidad' : 'mantiene las alteraciones propias de la nueva tonalidad' });
  }
  return results;
}

function nextHarmony(sounds: Sound[], active: Sound[], index: number, time: number, quarter: number) {
  // Ornamented attacks do not hide the next structural sonority.
  let start = index;
  while (start < sounds.length && sounds[start].time <= time + 2 * quarter) {
    const nextTime = sounds[start].time;
    let end = start + 1;
    while (sounds[end]?.time === nextTime) end++;
    const attacks = sounds.slice(start, end).filter((event) => !event.ornament);
    if (attacks.length) {
      const held = active.filter((event) => event.end > nextTime && !attacks.some(({ role }) => role === event.role));
      return [...held, ...attacks];
    }
    start = end;
  }
  return [];
}

function rank(chords: TonalChord[], active: Sound[], following: Sound[], key: Key, previous?: TonalChord, cadenceDegree?: number, nextCadence = false) {
  const bass = active.find((sound) => sound.role === 'bass');
  const continues = (chord: TonalChord) => following.some(({ note }) => chord.tones.some((tone) => sameSpelling(tone, note)))
    && following.every(({ note, ornament }) => ornament || chord.tones.some((tone) => sameSpelling(tone, note)));
  return chords.flatMap((chord) => {
    const matching = active.map(({ note }) => chord.tones.find((tone) => sameSpelling(tone, note)));
    const unexplained = active.filter((sound, index) => !matching[index] && !sound.ornament);
    if (unexplained.length || !matching.some(Boolean)) return [];
    if (chord.targetDegree) {
      const target = chords.find((candidate) => candidate.degree === chord.targetDegree && candidate.size === 'triad' && !candidate.targetDegree);
      const leading = chord.tones[1];
      const leadingResolves = active.some(({ note, next }) => next && sameSpelling(note, leading) && target && sameSpelling(next, target.tones[0]));
      const resolves = target && following.some((sound) => sameSpelling(sound.note, target.tones[0])) && continues(target);
      const distinctive = active.some(({ note }) => outOfKey(note, key) && chord.tones.some((tone) => sameSpelling(tone, note)))
        || (chord.size === 'seventh' && matching.some((tone) => tone?.role === 'seventh'));
      if (!resolves || !distinctive || (active.length === 1 && active[0].ornament && !leadingResolves)) return [];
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
      + (chord.targetDegree && nextCadence ? 1.6 : 0)
      + (chord.romanLabel === previous?.romanLabel && continues(chord) && active.some((sound, index) =>
        !matching[index] && (sound.ornament === 'paso' || sound.ornament === 'bordadura')) ? 2 : 0)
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
        for (let point = tick + ((step - metricPhase(score, { measure, tick }, step)) % step); point < Math.min(length, 128 * quarter); point += step) checkpoints.add(offset + point);
      }
    }
  };
  sounds.forEach(offsetRange);
  const positions = [...checkpoints].sort((a, b) => a - b);
  const chords: HarmonicPoint[] = [];
  const tonalities: { at: Position; label: string }[] = [];
  const modulations = sustainedKeys(score, cadential, sounds, keyAt, library);
  const contextualChanges = modulations.sort((left, right) => left.from - right.from);
  const chromaticReport: string[] = [];
  const linesOfReport = cadential.map(({ from, to, at, key, local }) => {
    const modulation = contextualChanges.find((entry) => entry.key.id === key.id && entry.arrival === to);
    if (modulation) {
      const start = atTime(modulation.from);
      tonalities.push({ at: start, label: `${tonalKeyLabel(key)} · modulación probable` });
      return `${location(score, start)} → ${location(score, at)} · Modulación probable a ${tonalKeyLabel(key)}: ${modulation.evidence}.`;
    }
    if (local) return `${location(score, atTime(from))} → ${location(score, at)} · Posible tonicización de ${tonalKeyLabel(key)}.`;
    return `${location(score, atTime(from))} → ${location(score, at)} · Gesto cadencial compatible con ${tonalKeyLabel(key)}.`;
  });
  const tonicizedRoot = (key: Key, arrived: Cadence | undefined) => arrived?.local
    ? library(key).find((chord) => !chord.targetDegree && chord.size === 'triad'
      && sameSpelling(chord.tones[0], arrived.key.tonic))?.degree : undefined;
  const describeChromatic = (at: Position, attacks: Sound[], key: Key, chord: TonalChord | undefined, modulation: Modulation | undefined) => {
    for (const sound of attacks) {
      if (!outOfKey(sound.note, keyAt(at))) continue;
      const tone = chord?.tones.find((candidate) => sameSpelling(candidate, sound.note));
      if (tone?.isLeadingTone && key.mode === 'minor' && key.id === keyAt(at).id && !chord?.targetDegree) continue;
      let explanation = 'Función cromática indeterminada con las voces dadas.';
      if (tone && chord?.targetDegree) explanation = `Nota real de ${chord.romanLabel} en ${tonalKeyLabel(key)}; dominante secundaria con resolución en el acorde siguiente.`;
      else if (tone && modulation) explanation = `Nota real en ${tonalKeyLabel(key)}; apoya la modulación probable.`;
      else if (!tone && sound.ornament && chord) explanation = `Posible nota extraña de ${sound.ornament}; la lectura de ${chord.romanLabel} se mantiene.`;
      const role = sound.role === 'bass' ? 'bajo' : 'tiple';
      chromaticReport.push(`${location(score, at)} · ${role} · ${noteName(sound.note.letter, sound.note.accidental)}. ${explanation}`);
    }
  };

  let nextSound = 0;
  let active: Sound[] = [];
  let previous: TonalChord | undefined;
  let previousAt = -Infinity;
  let lastKey = '';
  let nextModulation = 0;
  let prevailing: Modulation | undefined;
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
    while (nextModulation < contextualChanges.length && contextualChanges[nextModulation].from <= time) prevailing = contextualChanges[nextModulation++];
    const modulation = prevailing && time < prevailing.until ? prevailing : undefined;
    const key = modulation?.key ?? keyAt(at);
    if (time - previousAt > quarter * 2 || lastKey !== key.id) previous = undefined;
    const pulse = score.measures[at.measure].pulse;
    const onGrid = metricPhase(score, at, quarter) === 0 || (pulse != null && metricPhase(score, at, pulse) === 0);
    const atEighth = metricPhase(score, at, quarter / 2) === 0;
    const bassAttack = attacks.find(({ role }) => role === 'bass');
    const supportsSubdivision = (bassAttack && !bassAttack.ornament) || attacks.filter((sound) => !sound.ornament).length > 1
      || attacks.some((sound) => !sound.ornament && (outOfKey(sound.note, key)
        || (active.length > 1 && previous && !previous.tones.some((tone) => sameSpelling(tone, sound.note)))));
    const analyse = onGrid || cadence || (atEighth && (supportsSubdivision || !previous));
    const lookAhead = nextHarmony(sounds, active, nextSound, time, quarter);
    const degree = arrival ? (arrival.key.id === key.id ? 1 : tonicizedRoot(key, arrival)) : departure?.key.id === key.id ? 5 : undefined;
    const ranked = rank(library(key), active, lookAhead, key, previous, degree, Boolean(departure?.local));
    const chromaticChord = ranked[0]?.chord;
    if (analyse || attacks.some(({ note }) => outOfKey(note, keyAt(at)))) describeChromatic(at, attacks, key, chromaticChord, modulation);
    if (!analyse) continue;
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
  return { tonalities, chords, linesOfReport, cadential, chromaticReport };
}
