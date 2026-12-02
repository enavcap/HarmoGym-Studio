import type { PromptAnalysis } from './analysis';
import { absolute, location, type Position, type Score, type ScoreEvent } from './musicxml';

type Role = 'soprano' | 'bass';
type Match = PromptAnalysis['matches'][number];
type Pitch = NonNullable<ScoreEvent['note']>;
type Toolkit = {
  setOptions(options: Record<string, string | number | boolean>): void;
  loadData(xml: string): boolean;
  getPageCount(): number;
  renderToSVG(page: number): string;
  destroy(): void;
};
type Verovio = { module: { onRuntimeInitialized: () => void }; toolkit: new () => Toolkit };

const roleName = { soprano: 'Tiple', bass: 'Bajo' };
const green = '#225448';
const purple = '#672A9B';
const blue = '#244E78';
let engraver: Promise<Verovio> | undefined;

function loadVerovio(): Promise<Verovio> {
  if (engraver) return engraver;
  engraver = new Promise<Verovio>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://www.verovio.org/javascript/6.4.1/verovio-toolkit-wasm.js';
    script.crossOrigin = 'anonymous';
    script.integrity = 'sha384-hzhma/xoJaEwUDLEd6OT7wWvVK1Tuj9yic8bwZJZIfY8U0G/RSkmFCGBZYm9AOWI';
    const timeout = window.setTimeout(() => fail(), 20000);
    const fail = () => {
      window.clearTimeout(timeout);
      script.remove();
      reject(new Error('No se pudo cargar el grabador de partituras. Comprueba la conexión e inténtalo de nuevo.'));
    };
    script.onerror = fail;
    script.onload = () => {
      const library = (window as Window & { verovio?: Verovio }).verovio;
      if (!library) return fail();
      library.module.onRuntimeInitialized = () => {
        window.clearTimeout(timeout);
        resolve(library);
      };
    };
    document.head.append(script);
  }).catch((error: unknown) => {
    engraver = undefined;
    throw error;
  });
  return engraver;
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

interface SupplementEvent { at: Position; notes: Pitch[]; duration: number; label?: string }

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
    for (const { at, notes, duration, label } of byMeasure.get(index) ?? []) {
      if (at.tick > cursor) {
        const forward = xmlNode(document, 'forward');
        forward.append(xmlNode(document, 'duration', at.tick - cursor));
        measure.append(forward);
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
        note.append(height, xmlNode(document, 'duration', duration), xmlNode(document, 'voice', 1));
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
  return match.attacks.flatMap((event) => {
    const offset = absolute(score, event.at) - source;
    if (offset >= match.duration) return [];
    const start = target + offset;
    const measure = score.offsets.findLastIndex((time) => time <= start);
    const tick = start - score.offsets[measure];
    const duration = Math.min(event.duration, match.duration - offset, score.measures[measure].length - tick);
    if (duration <= 0 || existing.some((other) => absolute(score, other.at) < start + duration
      && absolute(score, other.at) + other.duration > start)) return [];
    return [{ at: { measure, tick }, notes: [event.note], duration }];
  });
}

function chordEvents(score: Score, analysis: PromptAnalysis, alternative: number): SupplementEvent[] {
  const positions = Map.groupBy(analysis.chords, ({ at }) => absolute(score, at));
  return [...positions.values()].map((entries) => {
    const options = entries.flatMap((entry) => entry.options.map((option) => ({
      ...option, label: entries.length > 1 ? `${entry.role === 'bass' ? 'B' : 'T'}: ${option.label}` : option.label,
    })));
    return { at: entries[0].at, notes: options[Math.min(alternative, options.length - 1)].notes,
      label: options.map(({ label }, index) => index === Math.min(alternative, options.length - 1) ? `[${label}]` : label).join(' · ') };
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
    const node = direction(target.measure, label, Math.round(at.tick * target.divisions / score.unitsPerQuarter), color, staff);
    const firstEvent = Array.from(target.measure.children).find((element) =>
      ['note', 'backup', 'forward', 'direction', 'harmony'].includes(element.localName));
    target.measure.insertBefore(node, firstEvent ?? null);
  };
  analysis.phrases.forEach((phrase, index) => addMark(phrase.start, `Tramo ${index + 1} · ${roleName[phrase.role]}`, green, phrase.role));
  analysis.tonalities.forEach(({ at, label }) => addMark(at, label, green));
  if (match) {
    addMark(match.source, 'Modelo', purple, match.role);
    addMark(match.target, 'Posible reexposición', purple);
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
    if (projected.length) appendSupplement(partList, score, `Encaje · ${roleName[match.role]}`, match.role === 'bass' ? 'F' : 'G', projected, purple);
  }
  if (showChords) appendSupplement(partList, score, 'Tríadas posibles', 'F', chordEvents(score, analysis, alternative), blue);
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
  matchLabel.textContent = 'Posible reexposición';
  matchLabel.append(matchPicker);
  matchPicker.add(new Option('Sin superposición', ''));
  analysis.matches.forEach((match, index) => matchPicker.add(new Option(
    `${location(score, match.source)} → ${location(score, match.target)} · ${match.consonances}/${match.coincident} consonancias`, String(index))));
  matchLabel.hidden = !analysis.matches.length;
  if (analysis.matches.length) {
    const best = analysis.matches.reduce((left, right) =>
      right.consonances / right.coincident > left.consonances / left.coincident ? right : left);
    matchPicker.value = String(analysis.matches.indexOf(best));
  }
  const alternatives = document.createElement('select');
  const alternativeLabel = document.createElement('label');
  alternativeLabel.textContent = 'Tríada dibujada por posición';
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
      ? `${roleName[match.role]} en morado · ${match.consonances} de ${match.coincident} ataques coincidentes son consonantes.`
      : analysis.matches.length ? '' : 'No se ha localizado una superposición candidata.';
    status.textContent = 'Preparando la partitura…';
    try {
      const library = await loadVerovio();
      if (!scroller.isConnected || request !== engraving) return;
      const toolkit = new library.toolkit();
      try {
        toolkit.setOptions({ breaks: 'auto', adjustPageHeight: true, svgViewBox: true,
          pageWidth: Math.max(1300, Math.min(2350, Math.round(scroller.clientWidth * 2.5))),
          pageHeight: 2300, scale: 40, header: 'none', footer: 'none', spacingStaff: 13 });
        if (!toolkit.loadData(edition(xml, score, analysis, assignment, match, showChords, Number(alternatives.value)))) {
          throw new Error('No se pudo grabar la partitura importada.');
        }
        const pages = Array.from({ length: toolkit.getPageCount() }, (_, index) => safeSVG(toolkit.renderToSVG(index + 1), index + 1));
        if (!pages.length) throw new Error('El grabador no encontró páginas de música.');
        scroller.replaceChildren(...pages);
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
