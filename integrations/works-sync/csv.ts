/**
 * CSV (RFC 4180) : lecture et écriture. Accepte l'indicateur UTF-8 (BOM) et les fins de
 * ligne Windows ; écrit en « ; » avec BOM, ce qu'Excel en français ouvre directement.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CsvSourceConfig, SourceAdapter, SourceData } from './types.ts';

/** Séparateur le plus fréquent hors guillemets dans la première ligne. */
function guessDelimiter(text: string): ';' | ',' | '\t' {
  const counts = { ';': 0, ',': 0, '\t': 0 };
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '\n' || ch === '\r')) break;
    else if (!quoted && ch in counts) counts[ch as keyof typeof counts]++;
  }
  return (Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0] as ';' | ',' | '\t') ?? ';';
}

export function parseCsv(input: string, delimiter: 'auto' | ';' | ',' | '\t' = 'auto'): string[][] {
  const text = input.replace(/^﻿/, '');
  const d = delimiter === 'auto' ? guessDelimiter(text) : delimiter;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === d) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  // Lignes entièrement vides (fin de fichier, lignes blanches) : ignorées.
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

export function toCsv(rows: string[][], delimiter: ';' | ',' = ';'): string {
  const cell = (v: string) => (/[";\r\n,]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return '﻿' + rows.map((r) => r.map(cell).join(delimiter)).join('\r\n') + '\r\n';
}

/** Lignes d'un CSV avec en-tête : colonne → valeur (espaces des noms de colonnes retirés). */
export function csvToData(text: string, delimiter: CsvSourceConfig['delimiter'], label: string): SourceData {
  const [head = [], ...body] = parseCsv(text, delimiter ?? 'auto');
  const columns = head.map((c) => c.trim());
  const rows = body.map((r) => Object.fromEntries(columns.map((c, i) => [c, (r[i] ?? '').trim()])));
  return { columns, rows, label };
}

export const csvAdapter: SourceAdapter<CsvSourceConfig> = {
  type: 'csv',
  async read(config, dir) {
    const file = join(dir, config.file);
    const text = await readFile(file, 'utf8').catch(() => {
      throw new Error(`Fichier source introuvable : ${config.file}`);
    });
    return csvToData(text, config.delimiter, `CSV ${config.file}`);
  },
};
