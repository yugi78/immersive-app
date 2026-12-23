import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * Assistant du back-office (serveur de dev local uniquement) : relaie la conversation vers
 * le fournisseur de modèle de langage et tient le journal des demandes.
 *
 * Fournisseurs (même format d'échange, compatible OpenAI) : Google Gemini (offre gratuite
 * d'AI Studio) ou Mistral. La clé reste sur ce PC : elle est lue dans le fichier `.env` à la
 * racine du dépôt (ignoré par Git), jamais envoyée au navigateur ni au site public.
 *   GEMINI_API_KEY=…   GEMINI_MODEL=…    (défaut : gemini-3.8-flash)
 *   MISTRAL_API_KEY=…  MISTRAL_MODEL=…   (défaut : mistral-large-2512)
 *   ASSISTANT_PROVIDER=gemini|mistral    (facultatif : sinon, le premier dont la clé est renseignée)
 *
 * L'assistant ne modifie aucun fichier : il ne fait que proposer des actions, que le
 * back-office applique après validation (comme une modification faite à la main).
 */

const PROVIDERS = {
  gemini: { name: 'Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', key: 'GEMINI_API_KEY', model: 'GEMINI_MODEL', fallback: 'gemini-3.8-flash' },
  mistral: { name: 'Mistral', url: 'https://api.mistral.ai/v1/chat/completions', key: 'MISTRAL_API_KEY', model: 'MISTRAL_MODEL', fallback: 'mistral-large-2512' },
} as const;
type ProviderId = keyof typeof PROVIDERS;

async function readEnv(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const text = await readFile(join(root, '.env'), 'utf8').catch(() => '');
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  // Une variable d'environnement du système l'emporte sur le fichier.
  for (const k of ['ASSISTANT_PROVIDER', 'GEMINI_API_KEY', 'GEMINI_MODEL', 'MISTRAL_API_KEY', 'MISTRAL_MODEL']) if (process.env[k]) out[k] = process.env[k]!;
  return out;
}

function settings(env: Record<string, string>) {
  const wanted = env.ASSISTANT_PROVIDER as ProviderId | undefined;
  const id: ProviderId = wanted && wanted in PROVIDERS ? wanted : (Object.keys(PROVIDERS) as ProviderId[]).find((p) => env[PROVIDERS[p].key]) ?? 'gemini';
  const p = PROVIDERS[id];
  return { id, name: p.name, url: p.url, key: env[p.key] ?? '', model: env[p.model] || p.fallback, keyName: p.key };
}

/** Image d'un message : chaîne pour Mistral, objet { url } pour le format OpenAI (Gemini). */
function adapt(messages: unknown[], id: ProviderId): unknown[] {
  return messages.map((m) => {
    const c = (m as { content?: unknown }).content;
    if (!Array.isArray(c)) return m;
    return {
      ...(m as object),
      content: c.map((part: { type?: string; image_url?: unknown }) =>
        part?.type === 'image_url' && typeof part.image_url === 'string' && id !== 'mistral' ? { type: 'image_url', image_url: { url: part.image_url } } : part,
      ),
    };
  });
}

const send = (res: ServerResponse, status: number, data: unknown) => {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(data));
};

async function body(req: IncomingMessage, max: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > max) throw new Error('Demande trop volumineuse');
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/** Conversation → réponse du modèle (un tour : texte et/ou appels d'outils). */
export function assistantHandler(root: string) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const cfg = settings(await readEnv(root));
      if (req.method === 'GET') return send(res, 200, { configured: !!cfg.key, provider: cfg.name, model: cfg.model, keyName: cfg.keyName });
      if (req.method !== 'POST') return send(res, 405, { error: 'GET ou POST uniquement' });
      if (!cfg.key) return send(res, 400, { error: `Clé absente : ajoute ${cfg.keyName}=… dans le fichier .env à la racine du projet, puis relance la demande.` });
      const b = (await body(req, 20 * 1024 * 1024)) as { messages?: unknown; tools?: unknown; vision?: unknown };
      if (!Array.isArray(b.messages) || !b.messages.length) throw new Error('Conversation vide');
      if (b.tools !== undefined && !Array.isArray(b.tools)) throw new Error('Outils invalides');
      const model = cfg.model;
      const call = () =>
        fetch(cfg.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.key}` },
          body: JSON.stringify({ model, messages: adapt(b.messages as unknown[], cfg.id), ...(b.tools ? { tools: b.tools, tool_choice: 'auto' } : {}), temperature: 0.2 }),
        });
      // Limite de débit (offre gratuite) ou modèle surchargé : on patiente et on réessaie, 3 fois au plus.
      let r = await call();
      for (let i = 0; (r.status === 429 || r.status === 503) && i < 3; i++) {
        const wait = Math.min(20, Number(r.headers.get('retry-after')) || 2 * (i + 1));
        await new Promise((ok) => setTimeout(ok, wait * 1000));
        r = await call();
      }
      const text = await r.text();
      if (!r.ok) {
        const why =
          r.status === 401 || r.status === 400 && /api key/i.test(text) ? `clé refusée (vérifie ${cfg.keyName})` :
          r.status === 402 ? 'aucune offre active sur ce compte (l’API n’est pas gratuite chez ce fournisseur)' :
          r.status === 403 ? `modèle « ${model} » non autorisé par ton offre : choisis-en un autre dans .env` :
          r.status === 404 ? `modèle « ${model} » introuvable : choisis-en un autre dans .env` :
          r.status === 429 ? 'limite de l’offre gratuite atteinte, réessaie dans un moment' :
          r.status === 503 ? 'modèle surchargé chez le fournisseur, réessaie dans un instant' :
          `erreur ${r.status}`;
        return send(res, 502, { error: `${cfg.name} : ${why}`, detail: text.slice(0, 600) });
      }
      const data = JSON.parse(text) as { choices?: { message?: unknown; finish_reason?: string }[]; usage?: unknown };
      const choice = data.choices?.[0];
      if (!choice?.message) throw new Error('Réponse vide du modèle');
      send(res, 200, { message: choice.message, finish: choice.finish_reason, usage: data.usage, model });
    } catch (err) {
      send(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
  };
}

/** Journal des demandes (projects/<projet>/assistant/journal.jsonl, ignoré par Git). */
export function journalHandler(projectsDir: string) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    try {
      if (req.method !== 'POST') return send(res, 405, { error: 'POST uniquement' });
      const slug = new URL(req.url ?? '', 'http://x').searchParams.get('project') ?? '';
      if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) throw new Error('Projet invalide');
      const entry = await body(req, 2 * 1024 * 1024);
      if (!entry || typeof entry !== 'object') throw new Error('Entrée invalide');
      const dir = join(projectsDir, slug, 'assistant');
      await mkdir(dir, { recursive: true });
      await appendFile(join(dir, 'journal.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...(entry as object) }) + '\n', 'utf8');
      send(res, 200, { ok: true });
    } catch (err) {
      send(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
  };
}
