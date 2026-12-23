import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { cleanHtml, cleanSvgMarkup } from './safeHtml.ts';

test('les pièges disparaissent', () => {
  const bad = [
    '<img src=x onerror=alert(1)>', '<a href="javascript:alert(1)">x</a>', '<a href=" javascript:alert(1)">x</a>', '<script>alert(1)</script>',
    '<scr<script>ipt>alert(1)</script>', '<p onclick="x()">a</p>', '<svg/onload=alert(1)>', '<iframe src="//x"></iframe>', '<p title="><img src=x onerror=alert(1)>">a</p>',
    '<!--><img src=x onerror=alert(1)>-->', '<math><mi xlink:href="javascript:x"></math>', '<style>*{display:none}</style>', '<a href="&#106;avascript:alert(1)">x</a>', '<img src="//mal.test/x">',
    '<div style="background:url(//x)">a</div>', '<img src="x" onerror="a"', '<p <img src=x onerror=alert(1)>',
  ];
  for (const b of bad) {
    const out = cleanHtml(b);
    // Hors du texte échappé, aucune balise ne garde d'attribut dangereux.
    for (const t of out.match(/<[^>]*>/g) ?? []) assert.doesNotMatch(t, /\son\w+\s*=|javascript|&#|<script|<iframe|<svg|<style|\/\/mal|url\(/i, `${b} → ${out}`);
    assert.equal(cleanHtml(out), out, `stable : ${b}`);
  }
});

test('SVG : pièges retirés, dessin gardé', () => {
  const s = cleanSvgMarkup('<svg viewBox="0 0 1 1"><a/onclick=alert(1)></a><image/onerror=x href="//x"/><path d="M0 0" onclick="a" fill="url(//x)"/><use href="//x#a"/><style>*{}</style><foreignObject><p>a</p></foreignObject></svg>');
  assert.equal(s, '<svg viewBox="0 0 1 1"><path d="M0 0"/><use/></svg>');
  assert.equal(cleanSvgMarkup('bonjour'), '');
  assert.match(cleanSvgMarkup('<svg><path fill="url(#a)"/></svg>'), /url\(#a\)/);
});

test('les textes et icônes des projets ne changent pas', () => {
  const dir = new URL('../../../projects/', import.meta.url);
  let n = 0;
  const tight = (x: string) => x.replace(/\s+/g, ' ').replace(/ ?\/>/g, '/>').replace(/ target="_blank"| rel="[^"]*"/g, '').replace(/ >/g, '>');
  const walk = (v: unknown): void => {
    if (typeof v === 'string') {
      if (/^\s*<svg/i.test(v)) assert.equal(tight(cleanSvgMarkup(v)), tight(v.trim())), n++;
      else if (/<[a-z]/i.test(v)) assert.equal(tight(cleanHtml(v)), tight(v)), n++;
    } else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  for (const p of readdirSync(dir)) walk(JSON.parse(readFileSync(new URL(`${p}/content.json`, dir), 'utf8')));
  console.log(n, 'textes ou icônes comparés');
});
