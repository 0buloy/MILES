// Renders the Teams app icons (generic flag-on-a-milestone mark, no third-party logos).
// Playwright comes preinstalled in the build sandbox; require() finds it from any folder.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');

const color = `<svg xmlns="http://www.w3.org/2000/svg" width="192" height="192" viewBox="0 0 192 192">
  <rect width="192" height="192" rx="36" fill="#1F4E79"/>
  <line x1="28" y1="140" x2="164" y2="140" stroke="#9FC3E7" stroke-width="8" stroke-linecap="round"/>
  <circle cx="96" cy="140" r="12" fill="#FFFFFF"/>
  <line x1="96" y1="128" x2="96" y2="44" stroke="#FFFFFF" stroke-width="8" stroke-linecap="round"/>
  <path d="M100 46 L150 62 L100 80 Z" fill="#7CC47F"/>
</svg>`;
const outline = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
  <line x1="4" y1="24" x2="28" y2="24" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round"/>
  <circle cx="16" cy="24" r="2.5" fill="#FFFFFF"/>
  <line x1="16" y1="22" x2="16" y2="6" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round"/>
  <path d="M17 6.5 L26 9.5 L17 13 Z" fill="#FFFFFF"/>
</svg>`;

const browser = await chromium.launch();
for (const [name, svg, size] of [['color', color, 192], ['outline', outline, 32]]) {
  const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`);
  await page.screenshot({ path: `appPackage/${name}.png`, omitBackground: true });
  await page.close();
}
await browser.close();
console.log('wrote appPackage/color.png and appPackage/outline.png');
