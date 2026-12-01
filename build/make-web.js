'use strict';
// Builds dist-web/worker.js, a single file containing the whole website.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

function swap(text, from, to) {
  if (!text.includes(from)) throw new Error(`Missing in source: ${from}`);
  return text.replace(from, to);
}

const modules = {
  bestball: 'src/bestball.js', engine: 'src/engine.js', demo: 'src/demo.js',
  watcher: 'src/watcher.js', web: 'web/web.js',
};
const script = `'use strict';
(() => {
const defined = {};
const loaded = {};
function require(name) {
  const key = name.replace('./', '');
  if (!loaded[key]) { loaded[key] = { exports: {} }; defined[key](loaded[key], require); }
  return loaded[key].exports;
}
${Object.entries(modules).map(([name, file]) => `defined.${name} = (module, require) => {\n${read(file)}\n};`).join('\n')}
require('./web');
})();
${read('src/ui/renderer.js').replace("'use strict';", '')}`;

let html = read('src/ui/index.html');
html = swap(html, /<meta http-equiv="Content-Security-Policy"[^>]*>/.exec(html)[0],
  '<meta name="viewport" content="width=device-width, initial-scale=1">\n  <meta name="robots" content="noindex">');
html = swap(html, 'src="renderer.js"', 'src="app.js"');
html = swap(html, 'Pop-up notification when the app is in the background', 'Browser pop-up when this tab is in the background');
html = swap(html, "open Help → Developer's API.", "open Help → Developer's API. The key is saved in this browser.");

const css = `${read('src/ui/style.css')}
#main { height: 100dvh; }
@media (max-width: 560px) {
  header, main, aside { padding-left: 16px; padding-right: 16px; }
  input, select { font-size: 16px; }
  .controls { width: 100%; flex-wrap: nowrap; }
  .controls select { flex: 1; min-width: 0; }
  th, td { padding: 6px 5px; }
}
`;

const asset = (body, type) => ({ body, type: `${type}; charset=utf-8` });
const assets = {
  '/': asset(html, 'text/html'),
  '/app.js': asset(script, 'text/javascript'),
  '/style.css': asset(css, 'text/css'),
};
const worker = swap(read('web/worker.template.js'), '__ASSETS__', '__DATA__').split('__DATA__').join(JSON.stringify(assets));
fs.mkdirSync(path.join(root, 'dist-web'), { recursive: true });
fs.writeFileSync(path.join(root, 'dist-web/worker.js'), worker);
console.log(`dist-web/worker.js ${worker.length} bytes`);
