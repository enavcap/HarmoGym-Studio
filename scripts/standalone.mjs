import { readFile, writeFile } from 'node:fs/promises';

const dist = new URL('../dist/', import.meta.url);
let page = await readFile(new URL('app.html', dist), 'utf8');
const scriptTag = page.match(/<script type="module" crossorigin src="\.\/(assets\/[^"]+)"><\/script>/);
const styleTag = page.match(/<link rel="stylesheet" crossorigin href="\.\/(assets\/[^"]+)">/);
if (!scriptTag || !styleTag) throw new Error('No se encontraron los recursos compilados de Studio.');
const [script, css] = await Promise.all([scriptTag, styleTag].map((tag) => readFile(new URL(tag[1], dist), 'utf8')));
if (/<\/script/i.test(script) || /<\/style/i.test(css)) throw new Error('Los recursos compilados no se pueden insertar directamente.');
page = page.replace(scriptTag[0], '').replace(styleTag[0], () => '<style>' + css + '</style>')
  .replace('</body>', () => '<script>' + script + '</script></body>');
await writeFile(new URL('index.html', dist), page);
