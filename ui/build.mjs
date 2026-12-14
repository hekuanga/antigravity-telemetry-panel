import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outHtml = path.resolve(__dirname, '..', 'panel.html');
const cssPath = path.join(__dirname, 'styles.css');

const result = await build({
  entryPoints: [path.join(__dirname, 'app.ts')],
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['es2020'],
  write: false,
});

const jsCode = result.outputFiles[0].text;
const cssCode = fs.readFileSync(cssPath, 'utf-8').trim();

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>用量监控</title>
<style>
${cssCode}
</style>
</head>
<body>
<div id="app"></div>
<script>${jsCode}</script>
</body>
</html>
`;

fs.writeFileSync(outHtml, html, 'utf-8');
console.log(`Built ${outHtml} (${html.length} bytes)`);
