// Copies HTML/CSS/SVG from src/renderer to dist/renderer (tsc only emits .js).
import { cpSync, mkdirSync, readdirSync } from 'node:fs';
import { join, extname } from 'node:path';
const src = 'src/renderer', out = 'dist/renderer';
mkdirSync(out, { recursive: true });
for (const f of readdirSync(src)) {
  if (['.html', '.css', '.svg', '.png'].includes(extname(f))) cpSync(join(src, f), join(out, f));
}
console.log('static files copied');
