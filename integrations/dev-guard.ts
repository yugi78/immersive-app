import type { IncomingMessage, ServerResponse } from 'node:http';
import { open, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, basename, join } from 'node:path';

/**
 * L'API locale écrit dans les projets : elle ne répond qu'aux pages de ce serveur. Sans ce
 * contrôle, n'importe quel site ouvert dans le navigateur pouvait lui envoyer des ordres
 * pendant que `npm run dev` tourne.
 */
export function refusal(headers: IncomingMessage['headers']): string | null {
  const host = headers.host ?? '';
  // Adresse locale (localhost ou IP, pour l'essai sur téléphone), jamais un nom de domaine : un
  // site peut faire pointer le sien vers cette machine.
  const name = host.replace(/:\d+$/, '');
  if (!/^(localhost|[\w-]+\.localhost|\d{1,3}(\.\d{1,3}){3}|\[[\da-f:.]+\])$/i.test(name)) return 'Adresse refusée';
  const site = headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return 'Demande venant d’un autre site refusée';
  if (headers.origin) {
    try {
      if (new URL(headers.origin).host !== host) return 'Origine refusée';
    } catch {
      return 'Origine refusée';
    }
  }
  return null;
}

export function devGuard(req: IncomingMessage, res: ServerResponse, next: () => void) {
  const why = refusal(req.headers);
  if (!why) return next();
  res.statusCode = 403;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ error: why }));
}

/** Corps d'une requête en texte. Les morceaux sont réunis avant d'être lus : un accent coupé entre deux restait abîmé. */
export async function readText(req: AsyncIterable<unknown>): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(Buffer.from(c as Buffer));
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Remplace un fichier d'un seul coup : écrit à côté, puis renommé. Une coupure pendant
 * l'écriture laisse l'ancien fichier entier.
 */
export async function writeSafe(file: string, text: string) {
  const tmp = join(dirname(file), `.${basename(file)}.tmp`);
  const h = await open(tmp, 'w');
  try {
    await h.writeFile(text, 'utf8');
    await h.sync();
  } finally {
    await h.close();
  }
  for (let i = 0; ; i++) {
    try {
      return await rename(tmp, file);
    } catch (err) {
      // Windows : fichier tenu un instant par un autre programme (antivirus, éditeur).
      if (i < 5) {
        await new Promise((r) => setTimeout(r, 60 * (i + 1)));
        continue;
      }
      if (!/^(EPERM|EACCES|EBUSY)$/.test((err as NodeJS.ErrnoException).code ?? '')) throw err;
      await writeFile(file, text, 'utf8');
      return rm(tmp, { force: true });
    }
  }
}
