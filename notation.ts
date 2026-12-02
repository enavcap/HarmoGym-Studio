import type { PromptAnalysis } from './analysis';
import { absolute, location, type Beam, type Position, type Score, type ScoreEvent } from './musicxml';

type Role = 'soprano' | 'bass';
type Match = PromptAnalysis['matches'][number];
type Pitch = NonNullable<ScoreEvent['note']>;
type EngravingOptions = Record<string, string | number | boolean | string[]>;
type Toolkit = {
  setOptions(options: EngravingOptions): void;
  loadData(xml: string): boolean;
  getPageCount(): number;
  renderToSVG(page: number): string;
  renderToTimemap(options: { includeMeasures: boolean }): { on?: string[]; qstamp: number }[];
  getMEI(): string;
  destroy(): void;
};
type Verovio = { module: { onRuntimeInitialized: () => void }; toolkit: new () => Toolkit };

const roleName = { soprano: 'Tiple', bass: 'Bajo' };
const green = '#225448';
const purple = '#672A9B';
const blue = '#244E78';
type HarmonyNotation = {
  opciones: EngravingOptions;
  preparar(xml: string, context: { fuente: 'edicion' }): string;
  ligadurasPendientes(xml: string): unknown[];
  ligadurasMEI(mei: string, ties: unknown[]): string;
  limpiarNumeros(page: SVGElement): void;
  svg: { aplicar(page: SVGElement, attacks: Map<string, number>): void };
};
type MusicWindow = Window & { verovio?: Verovio; Notacion?: HarmonyNotation };

const harmonyFinder = 'https://cdn.jsdelivr.net/gh/enavcap/HarmonyFinder@5e917ba8d24b5b68b89c325896a2e96bf27bf2ae/web/';
const scripts = [
  ['musica.js', 'bnmfbAiHrq2z0YlZBNGFMqO9ZVvu9qYDfLcSefN38pFsSVhmcY86wMcqlTH7vmd1'],
  ['notacion.js', 'SnCGhQDIyb1TruRjB+H7avhQIVymvka4KCbF8QSaDHDgHw/ZLGLZCVrm2FXKC8ra'],
  ['notacion_svg.js', '4dPkhkN5dNkY9YoKYTneDMqiqJVHAFgyJWh92gBo+4qcq8oN/n0eIu6l4nyDiy2M'],
] as const;
let engine: Promise<{ verovio: Verovio; notation: HarmonyNotation }> | undefined;

function loadScript<T>(url: string, hash: string, ready: (resolve: (value: T) => void, reject: () => void) => void) {
  return new Promise<T>((resolve, reject) => {
    const script = document.createElement('script');
    const fail = () => {
      window.clearTimeout(timeout);
      script.remove();
      reject(new Error('No se pudo cargar el motor de notación de HarmonyFinder. Comprueba la conexión e inténtalo de nuevo.'));
    };
    const timeout = window.setTimeout(fail, 20000);
    script.src = url;
    script.crossOrigin = 'anonymous';
    script.integrity = 'sha384-' + hash;
    script.onerror = fail;
    script.onload = () => ready((value) => {
      window.clearTimeout(timeout);
      resolve(value);
    }, fail);
    document.head.append(script);
  });
}

function loadEngine() {
  if (engine) return engine;
  const browser = window as MusicWindow;
  const verovio = loadScript<Verovio>('https://cdn.jsdelivr.net/npm/verovio@6.3.0/dist/verovio-toolkit-wasm.js',
    '7oICD/hf52uWdE8X0lMFqe7iIspaUj3aQjeZUnBQZpxjrZcHtqlRd3C78cje2e19', (resolve, reject) => {
      const library = browser.verovio;
      if (!library) return reject();
      library.module.onRuntimeInitialized = () => resolve(library);
    });
  const harmony = (async () => {
    for (const [file, hash] of scripts) {
      await loadScript(harmonyFinder + file, hash, (resolve) => resolve(undefined));
    }
    const notation = browser.Notacion;
    if (!notation?.svg?.aplicar) throw new Error('El motor de notación de HarmonyFinder no está disponible.');
    return notation;
  })();
  engine = Promise.all([verovio, harmony]).then(([verovio, notation]) => ({ verovio, notation })).catch((error: unknown) => {
    engine = undefined;
    throw error;
  });
  return engine;
}

function xmlNode(document: Document, tag: string, value?: string | number, attrs: Record<string, string> = {}) {
  const node = document.createElementNS(document.documentElement.namespaceURI, tag);
  if (value !== undefined) node.textContent = String(value);
  for (const [name, content] of Object.entries(attrs)) node.setAttribute(name, content);
  return node;
}

const child = (node: Element, name: string) => Array.from(node.children).find((element) => element.localName === name);
const children = (node: Element, name: string) => Array.from(node.children).filter((element) => element.localName === name);

function direction(measure: Element, text: string, offset: number, color: string, staff?: string) {
  const document = measure.ownerDocument;
  const node = xmlNode(document, 'direction', undefined, { placement: 'above' });
  const type = xmlNode(document, 'direction-type');
  type.append(xmlNode(document, 'words', text, { color, 'font-size': 'small' }));
  node.append(type);
  if (offset) node.append(xmlNode(document, 'offset', offset));
  if (staff && staff !== '1') node.append(xmlNode(document, 'staff', staff));
  return node;
}

interface SupplementEvent { at: Position; notes: Pitch[]; duration: number; label?: string; beams?: Beam[]; tieIn?: boolean; tieOut?: boolean }

function noteType(quarters: number) {
  const types = ['whole', 'half', 'quarter', 'eighth', '16th', '32nd', '64th'];
  for (const [index, type] of types.entries()) {
    const value = 4 / 2 ** index;
    for (const [dots, multiplier] of [1, 1.5, 1.75].entries()) {
      if (quarters === value * multiplier) return { type, dots };
    }
  }
}

function appendSupplement(partList: Element, score: Score, title: string, clef: 'G' | 'F', events: SupplementEvent[], color: string) {
  const document = partList.ownerDocument;
  const root = document.documentElement;
  let id = 'StudioAnalysis1';
  while (children(root, 'part').some((part) => part.getAttribute('id') === id)) id += 'a';
  const partEntry = xmlNode(document, 'score-part', undefined, { id });
  partEntry.append(xmlNode(document, 'part-name', title), xmlNode(document, 'part-abbreviation', title));
  partList.append(partEntry);
  const part = xmlNode(document, 'part', undefined, { id });
  root.append(part);
  const byMeasure = Map.groupBy(events, ({ at }) => at.measure);
  for (const [index, info] of score.measures.entries()) {
    const measure = xmlNode(document, 'measure', undefined, { number: info.label });
    part.append(measure);
    if (!index) {
      const attributes = xmlNode(document, 'attributes');
      const sign = xmlNode(document, 'clef');
      sign.append(xmlNode(document, 'sign', clef), xmlNode(document, 'line', clef === 'G' ? 2 : 4));
      attributes.append(xmlNode(document, 'divisions', score.unitsPerQuarter), sign);
      measure.append(attributes);
    }
    let cursor = 0;
    const writtenAccidentals = new Map<string, number>();
    for (const { at, notes, duration, label, beams, tieIn, tieOut } of byMeasure.get(index) ?? []) {
      if (at.tick > cursor) {
        // Verovio converts a forward to a single notated space. Break composite
        // gaps into exact values so a gap such as a negra and a semicorchea
        // cannot be rounded down to the negra by the importer.
        let remaining = at.tick - cursor;
        const unit = score.unitsPerQuarter;
        for (const fraction of [4, 2, 1, .5, .25, .125]) {
          const value = unit * fraction;
          while (value <= remaining) {
            const forward = xmlNode(document, 'forward');
            forward.append(xmlNode(document, 'duration', value));
            measure.append(forward);
            remaining -= value;
          }
        }
        if (remaining) {
          const forward = xmlNode(document, 'forward');
          forward.append(xmlNode(document, 'duration', remaining));
          measure.append(forward);
        }
      }
      if (label) measure.append(direction(measure, label, 0, color));
      const shape = noteType(duration / score.unitsPerQuarter);
      for (const [order, pitch] of notes.entries()) {
        const note = xmlNode(document, 'note', undefined, { color });
        const height = xmlNode(document, 'pitch');
        height.append(xmlNode(document, 'step', pitch.letter));
        const alter = ['bb', 'b', '', '#', '##'].indexOf(pitch.accidental) - 2;
        if (alter) height.append(xmlNode(document, 'alter', alter));
        height.append(xmlNode(document, 'octave', pitch.octave));
        if (order) note.append(xmlNode(document, 'chord'));
        note.append(height, xmlNode(document, 'duration', duration));
        const ties = [...(tieIn ? ['stop'] : []), ...(tieOut ? ['start'] : [])];
        for (const type of ties) note.append(xmlNode(document, 'tie', undefined, { type }));
        note.append(xmlNode(document, 'voice', 1));
        if (shape) {
          note.append(xmlNode(document, 'type', shape.type));
          for (let dot = 0; dot < shape.dots; dot++) note.append(xmlNode(document, 'dot'));
        }
        const position = pitch.letter + pitch.octave;
        const previous = writtenAccidentals.get(position) ?? 0;
        if (alter !== previous) {
          note.append(xmlNode(document, 'accidental', ['flat-flat', 'flat', 'natural', 'sharp', 'double-sharp'][alter + 2]));
          writtenAccidentals.set(position, alter);
        }
        if (label) note.append(xmlNode(document, 'stem', 'none'));
        for (const beam of beams ?? []) note.append(xmlNode(document, 'beam', beam.value, { number: beam.number }));
        if (ties.length) {
          const notations = xmlNode(document, 'notations');
          for (const type of ties) notations.append(xmlNode(document, 'tied', undefined, { type }));
          note.append(notations);
        }
        measure.append(note);
      }
      cursor = at.tick + duration;
    }
  }
}

function projectedEvents(score: Score, match: Match, assignment: Record<Role, string>): SupplementEvent[] {
  const source = absolute(score, match.source);
  const target = absolute(score, match.target);
  const existing = score.lines.find(({ id }) => id === assignment[match.role])?.events.filter(({ note }) => note) ?? [];
  const projected = match.attacks.flatMap((event) => {
    const offset = absolute(score, event.at) - source;
    if (offset >= match.duration) return [];
    const start = target + offset;
    const end = start + Math.min(event.duration, match.duration - offset);
    if (existing.some((other) => absolute(score, other.at) < end && absolute(score, other.at) + other.duration > start)) return [];
    const fragments = [];
    for (let cursor = start; cursor < end;) {
      const measure = score.offsets.findLastIndex((time) => time <= cursor);
      const tick = cursor - score.offsets[measure];
      const duration = Math.min(end - cursor, score.measures[measure].length - tick);
      if (duration <= 0) break;
      fragments.push({ at: { measure, tick }, notes: [event.note], duration,
        tieIn: cursor > start, tieOut: cursor + duration < end,
        sourceBeams: duration === event.duration ? event.beams : undefined, beams: [] as Beam[] });
      cursor += duration;
    }
    return fragments;
  });
  // Copy complete groups only. A clipped or displaced fragment may leave an open
  // group, which Verovio could otherwise join to unrelated notes.
  const groups = new Map<string, { event: SupplementEvent; beam: Beam }[]>();
  let previous: SupplementEvent | undefined;
  for (const event of projected) {
    if (!previous || previous.at.measure !== event.at.measure || previous.at.tick + previous.duration !== event.at.tick) groups.clear();
    const beams = event.sourceBeams ?? [];
    for (const number of groups.keys()) if (!beams.some((beam) => beam.number === number)) groups.delete(number);
    for (const beam of beams) {
      if (beam.value === 'begin') groups.set(beam.number, [{ event, beam }]);
      else if (beam.value.endsWith('hook')) event.beams.push(beam);
      else {
        const group = groups.get(beam.number);
        if (!group) continue;
        group.push({ event, beam });
        if (beam.value === 'end') {
          for (const item of group) item.event.beams!.push(item.beam);
          groups.delete(beam.number);
        }
      }
    }
    previous = event;
  }
  for (const event of projected) {
    if (!event.beams.some(({ number }) => number === '1')) event.beams.length = 0;
    event.beams.sort((left, right) => Number(left.number) - Number(right.number));
  }
  return projected;
}

function chordEvents(score: Score, analysis: PromptAnalysis, alternative: number): SupplementEvent[] {
  const positions = Map.groupBy(analysis.chords, ({ at }) => absolute(score, at));
  return [...positions.values()].map((entries) => {
    const options = entries.flatMap((entry) => entry.options.map((option) => ({
      ...option, label: entries.length > 1 ? `${entry.role === 'bass' ? 'B' : 'T'}: ${option.label}` : option.label,
    })));
    return { at: entries[0].at, notes: options[Math.min(alternative, options.length - 1)].notes,
      label: options[Math.min(alternative, options.length - 1)].label };
  }).sort((left, right) => absolute(score, left.at) - absolute(score, right.at)).flatMap((event, index, events) => {
    const next = events[index + 1]?.at;
    const gap = next?.measure === event.at.measure ? next.tick - event.at.tick : score.measures[event.at.measure].length - event.at.tick;
    const duration = [1, .5, .25, .125].map((factor) => score.unitsPerQuarter * factor).find((value) => value <= gap) ?? gap;
    return duration > 0 ? [{ ...event, duration }] : [];
  });
}

function edition(xml: string, score: Score, analysis: PromptAnalysis, assignment: Record<Role, string>, match: Match | undefined, showChords: boolean, alternative: number) {
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  if (document.doctype) document.removeChild(document.doctype);
  const root = document.documentElement;
  const parts = children(root, 'part');
  const locations = parts.map((part) => {
    let divisions = 1;
    return children(part, 'measure').map((measure) => {
      const attributes = child(measure, 'attributes');
      divisions = Number(attributes && child(attributes, 'divisions')?.textContent || divisions);
      return { measure, divisions };
    });
  });
  const addMark = (at: Position, label: string, color: string, role?: Role) => {
    const [partId, staff] = role && assignment[role] ? JSON.parse(assignment[role]) as [string, string, string] : [];
    const part = Math.max(0, parts.findIndex((entry) => entry.getAttribute('id') === partId));
    const target = locations[part][at.measure];
    const node = direction(target.measure, label, at.tick * target.divisions / score.unitsPerQuarter, color, staff);
    const firstEvent = Array.from(target.measure.children).find((element) =>
      ['note', 'backup', 'forward', 'direction', 'harmony'].includes(element.localName));
    target.measure.insertBefore(node, firstEvent ?? null);
  };
  analysis.phrases.forEach((phrase, index) => addMark(phrase.start, `Tramo ${index + 1} · ${roleName[phrase.role]}`, green, phrase.role));
  analysis.tonalities.forEach(({ at, label }) => addMark(at, label, green));
  analysis.enharmony.forEach(({ at, role, label }) => addMark(at, label, green, role));
  addMark(analysis.model.at, 'Motivo inicial', purple, analysis.model.role);
  for (const entry of analysis.recurrences) {
    addMark(entry.at, `Recurrencia melódica · ${entry.length} ataques`, purple, entry.role);
  }
  if (match) {
    if (absolute(score, match.source) !== absolute(score, analysis.model.at)) addMark(match.source, 'Bajo inicial', purple, 'bass');
    addMark(match.target, 'Posible reexposición', purple, 'soprano');
  }
  let partList = child(root, 'part-list');
  if (!partList) {
    partList = xmlNode(document, 'part-list');
    root.insertBefore(partList, parts[0]);
    parts.forEach((part) => {
      const id = part.getAttribute('id')!;
      const entry = xmlNode(document, 'score-part', undefined, { id });
      entry.append(xmlNode(document, 'part-name', id));
      partList!.append(entry);
    });
  }
  if (match) {
    const projected = projectedEvents(score, match, assignment);
    if (projected.length) appendSupplement(partList, score, 'Bajo inicial · reexposición', 'F', projected, purple);
  }
  if (showChords) appendSupplement(partList, score, 'Acordes posibles', 'F', chordEvents(score, analysis, alternative), blue);
  return new XMLSerializer().serializeToString(document);
}

function safeSVG(markup: string, page: number): SVGElement {
  const svg = new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement;
  if (svg.localName !== 'svg') throw new Error('El grabador devolvió una página inválida.');
  svg.querySelectorAll('script, foreignObject, iframe, image, style').forEach((node) => node.remove());
  for (const element of [svg, ...Array.from(svg.querySelectorAll('*'))]) {
    for (const attr of Array.from(element.attributes)) {
      if (/^on/i.test(attr.localName) || (attr.localName === 'href' && !attr.value.startsWith('#'))
        || /url\(\s*['"]?(?!#)/i.test(attr.value)) element.removeAttributeNode(attr);
    }
  }
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `Partitura, página ${page}`);
  return document.importNode(svg, true) as unknown as SVGElement;
}

export function renderNotation(container: HTMLElement, xml: string, score: Score, analysis: PromptAnalysis,
  assignment: Record<Role, string>, toggle: HTMLButtonElement) {
  const matchPicker = document.createElement('select');
  const matchLabel = document.createElement('label');
  matchLabel.textContent = 'Posible reexposición del bajo inicial';
  matchLabel.append(matchPicker);
  matchPicker.add(new Option('Sin superposición', ''));
  analysis.matches.forEach((match, index) => matchPicker.add(new Option(
    `${location(score, match.source)} → ${location(score, match.target)} · ${Number((match.duration / score.unitsPerQuarter).toFixed(2))} negras`, String(index))));
  matchLabel.hidden = !analysis.matches.length;
  if (analysis.matches.length) matchPicker.value = '0';
  const alternatives = document.createElement('select');
  const alternativeLabel = document.createElement('label');
  alternativeLabel.textContent = 'Acorde dibujado por posición';
  alternativeLabel.append(alternatives);
  const optionGroups = Map.groupBy(analysis.chords, ({ at }) => absolute(score, at));
  const maxOptions = Math.max(0, ...[...optionGroups.values()].map((entries) => entries.reduce((sum, entry) => sum + entry.options.length, 0)));
  for (let index = 0; index < maxOptions; index++) alternatives.add(new Option(`Alternativa ${index + 1}`, String(index)));
  toggle.hidden = !maxOptions;
  const caption = document.createElement('p');
  caption.className = 'score-caption';
  const scroller = document.createElement('div');
  scroller.className = 'engraved-score';
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  status.className = 'score-caption';
  const controls = document.createElement('div');
  controls.className = 'notation-controls';
  controls.append(matchLabel, alternativeLabel);
  container.replaceChildren(controls, caption, status, scroller);

  let engraving = 0;
  let preparedXML: string | undefined;
  let showChords = false;
  const updateToggle = () => {
    toggle.setAttribute('aria-expanded', String(showChords));
    toggle.textContent = showChords ? 'Ocultar pentagrama de acordes' : 'Mostrar pentagrama de acordes';
    alternativeLabel.hidden = !showChords || maxOptions < 2;
  };

  const draw = async () => {
    const request = ++engraving;
    const match = matchPicker.value === '' ? undefined : analysis.matches[Number(matchPicker.value)];
    caption.textContent = match
      ? `Bajo inicial en morado · ${Number((match.duration / score.unitsPerQuarter).toFixed(2))} negras de encaje.${match.coincident ? ` ${match.consonances} de ${match.coincident} ataques coincidentes son consonantes.` : ''}`
      : analysis.matches.length ? '' : 'No se ha localizado una superposición candidata.';
    status.textContent = 'Preparando la partitura…';
    try {
      const { verovio, notation } = await loadEngine();
      if (!scroller.isConnected || request !== engraving) return;
      const toolkit = new verovio.toolkit();
      try {
        toolkit.setOptions({ ...notation.opciones, breaks: 'auto', adjustPageHeight: true, svgViewBox: true,
          pageWidth: Math.max(1550, Math.min(2350, Math.round(scroller.clientWidth * 2.4))),
          pageHeight: 2300, scale: 38, header: 'none', footer: 'none', mnumInterval: 1 });
        preparedXML ??= notation.preparar(xml, { fuente: 'edicion' });
        const annotated = edition(preparedXML, score, analysis, assignment, match, showChords, Number(alternatives.value));
        const ties = notation.ligadurasPendientes(annotated);
        if (!toolkit.loadData(annotated) || (ties.length && !toolkit.loadData(notation.ligadurasMEI(toolkit.getMEI(), ties)))) {
          throw new Error('No se pudo grabar la partitura importada.');
        }
        const pages = Array.from({ length: toolkit.getPageCount() }, (_, index) => safeSVG(toolkit.renderToSVG(index + 1), index + 1));
        if (!pages.length) throw new Error('El grabador no encontró páginas de música.');
        const attacks = new Map<string, number>();
        for (const event of toolkit.renderToTimemap({ includeMeasures: true })) {
          for (const id of event.on ?? []) attacks.set(id, event.qstamp);
        }
        scroller.replaceChildren(...pages);
        for (const page of pages) {
          notation.limpiarNumeros(page);
          notation.svg.aplicar(page, attacks);
        }
      } finally {
        toolkit.destroy();
      }
      status.textContent = '';
    } catch (error) {
      if (request === engraving && scroller.isConnected) status.textContent = (error as Error).message;
    }
  };
  toggle.onclick = () => {
    showChords = !showChords;
    updateToggle();
    void draw();
  };
  matchPicker.addEventListener('change', draw);
  alternatives.addEventListener('change', draw);
  updateToggle();
  void draw();
}
