import type { AstroIntegration } from 'astro';
import { execFile, spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { access, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { constants, setPriority } from 'node:os';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assistantHandler, journalHandler } from './assistant-api';
// Conversion des splats : chargée avec la configuration, pas par le serveur de dev. Une
// conversion dure plusieurs minutes ; si le serveur redémarre entre-temps (fichier de
// l'intégration modifié), un module chargé par lui ne répond plus (« Vite module runner has
// been closed ») et la conversion échoue à la fin.
import * as splatImport from './splat-import';
import * as splatIo from './splat-io';
import { devGuard, readText, writeSafe } from './dev-guard';
import { CONFLICT, contentVersion, isStale } from '../src/viewer/config/contentVersion';

/**
 * API de dev pour le back-office Puck : écrit les réglages de scène directement
 * dans src/viewer/config/content.json. N'existe que sur le serveur de dev
 * (astro dev), jamais dans le site construit.
 *
 *   POST /__admin/scene-config  { focus: { ... }, cutaway: { ... }, mist: { ... }, ... }
 *
 * Les clés acceptées sont dans scene-config-schema.ts, rechargé à chaque requête.
 *
 *   POST /__admin/upload?name=fichier.webp  (corps : le fichier brut)
 *
 * Enregistre une image (vignette, image du contenu) dans public/media/ et
 * renvoie son URL depuis la racine du site (« /media/fichier.webp »).
 */
const ROUTE = '/__admin/scene-config';
const UPLOAD = '/__admin/upload';
/** Captures du rendu (tests de non-régression, mesures) : captures/ à la racine, hors Git. */
const CAPTURE = '/__admin/capture';
/** Images d'environnement HDR du projet (public/projects/<projet>/env/) : liste et envoi. */
const ENV = '/__admin/env';
const ENV_MAX = 256 * 1024 * 1024;
const STRUCTURE = '/__admin/scene-structure';
/** Capture des sondes de lumière (binaire) : public/projects/<projet>/probes/<nom>.bin. */
const PROBES = '/__admin/probes';
/** Création d'un projet depuis un modèle (templates/<modèle>/) : en local uniquement. */
const NEW_PROJECT = '/__admin/new-project';
/** Import d'un modèle 3D (GLB) : optimisation et ajout à la scène, en local uniquement. */
const IMPORT_MODEL = '/__admin/import-model';
/** Synchronisation des œuvres avec une source externe (CSV…). */
const WORKS_SYNC = '/__admin/works-sync';
/** Tuilage du scan (calcul local en processus séparé). */
const SCAN_TILER = '/__admin/scan-tiler';
// Import de nuages de splats (local) : conversion en .rad par build-lod.
const SPLAT_IMPORT = '/__admin/splat-import';
/** Tri automatique d'un nuage de splats (sol, végétation basse, arbres). */
const SPLAT_CLASSIFY = '/__admin/splat-classify';
const GEO_EXPORT = '/__admin/geo-export';
/** Fichiers 3D du projet : liste, mise à la corbeille (projects/<projet>/.corbeille/), vidage. */
const PROJECT_FILES = '/__admin/project-files';
const SPLAT_MAX = 4 * 1024 * 1024 * 1024;
const MODEL_MAX = 1024 * 1024 * 1024;
/** Taille maximale d'un fichier sur Cloudflare Pages (espace client). */
const HOST_FILE_MAX = 25 * 1024 * 1024;
/** Identifiants pris par les pages et dossiers du site. */
const RESERVED = new Set(['admin', 'api', 'connexion', 'projects', 'templates', 'libs', 'fonts', 'media', 'models', '404', 'index']);
const UPLOAD_MAX = 15 * 1024 * 1024;

export default function sceneConfigApi(): AstroIntegration {
  return {
    name: 'scene-config-api',
    hooks: {
      'astro:server:setup': ({ server, logger }) => {
        // Serveur de dev local : pas de délai maximal par requête (Node coupe à 5 min par défaut,
        // ce qui interrompt l'envoi d'un nuage ou d'un modèle de plusieurs centaines de Mo).
        if (server.httpServer && 'requestTimeout' in server.httpServer) server.httpServer.requestTimeout = 0;
        // Le back-office ne modifie que le CONTENU (content.json), jamais la structure (scene.json).
        // Chaque requête vise un projet (?project=<slug>) : projects/<slug>/ pour les
        // réglages, public/projects/<slug>/media/ pour les images.
        const projectsDir = fileURLToPath(new URL('../projects/', import.meta.url));
        const publicProjects = fileURLToPath(new URL('../public/projects/', import.meta.url));
        async function projectOf(url: string | undefined) {
          const slug = new URL(url ?? '', 'http://x').searchParams.get('project') ?? '';
          if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) throw new Error('Projet invalide (paramètre project)');
          await access(join(projectsDir, slug, 'scene.json')).catch(() => {
            throw new Error(`Projet inconnu : ${slug}`);
          });
          return {
            slug,
            content: join(projectsDir, slug, 'content.json'),
            scene: join(projectsDir, slug, 'scene.json'),
            media: join(publicProjects, slug, 'media'),
          };
        }
        const schema = fileURLToPath(new URL('./scene-config-schema.ts', import.meta.url));

        // Toutes les routes locales : pages de ce serveur seulement.
        server.middlewares.use('/__admin', devGuard);

        // Assistant du back-office : relais vers le modèle de langage (clé dans .env) et journal.
        server.middlewares.use('/__admin/assistant-journal', journalHandler(projectsDir));
        server.middlewares.use('/__admin/assistant', assistantHandler(fileURLToPath(new URL('../', import.meta.url))));


        // Nouveau projet : copie d'un modèle (scene.json, content.json) avec son nom.
        const templatesDir = fileURLToPath(new URL('../templates/', import.meta.url));
        server.middlewares.use(NEW_PROJECT, async (req, res) => {
          const send = (status: number, data: unknown) => {
            res.statusCode = status;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(data));
          };
          if (req.method !== 'POST') return send(405, { error: 'POST uniquement' });
          try {
            const raw = await readText(req);
            const body = JSON.parse(raw) as { name?: unknown; slug?: unknown; template?: unknown };
            const name = typeof body.name === 'string' ? body.name.trim() : '';
            const slug = typeof body.slug === 'string' ? body.slug.trim() : '';
            const template = typeof body.template === 'string' ? body.template : '';
            if (!name || name.length > 80) throw new Error('Nom du projet requis (80 caractères au plus)');
            if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) throw new Error('Identifiant : minuscules, chiffres et tirets (ex. « musee-orsay »)');
            if (RESERVED.has(slug)) throw new Error(`Identifiant réservé : ${slug}`);
            if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(template)) throw new Error('Modèle invalide');
            const dir = join(projectsDir, slug);
            const exists = await access(dir).then(
              () => true,
              () => false,
            );
            if (exists) throw new Error(`Un projet « ${slug} » existe déjà`);
            const tdir = join(templatesDir, template);
            // Le nom est inséré dans les chaînes JSON du modèle (échappé).
            const esc = JSON.stringify(name).slice(1, -1);
            const fill = (text: string) => text.split('{{name}}').join(esc);
            const [scene, content] = await Promise.all([readFile(join(tdir, 'scene.json'), 'utf8'), readFile(join(tdir, 'content.json'), 'utf8')]).catch(() => {
              throw new Error(`Modèle introuvable : ${template}`);
            });
            // Contrôle : le résultat doit rester du JSON valide.
            JSON.parse(fill(scene));
            JSON.parse(fill(content));
            await mkdir(dir, { recursive: true });
            await writeFile(join(dir, 'scene.json'), fill(scene), 'utf8');
            await writeFile(join(dir, 'content.json'), fill(content), 'utf8');
            await mkdir(join(publicProjects, slug, 'media'), { recursive: true });
            await mkdir(join(publicProjects, slug, 'models'), { recursive: true });
            // Le registre des projets (import.meta.glob) et les pages /<projet>/ sont recalculés :
            // on signale un changement du registre (sans toucher au fichier).
            server.watcher.emit('change', fileURLToPath(new URL('../src/viewer/config/projects.ts', import.meta.url)));
            logger.info(`nouveau projet « ${name} » : projects/${slug}/ (modèle ${template})`);
            send(200, { ok: true, slug });
          } catch (err) {
            send(400, { error: err instanceof Error ? err.message : String(err) });
          }
        });

        // Import d'un modèle 3D : source gardée hors Git (models/src/), version optimisée
        // dans models/, objet ajouté à scene.json (ou fichier d'un objet existant remplacé).
        //   GET  ?probe            → { ktx: boolean } (KTX-Software installé ?)
        //   POST ?project&name&options(JSON)  corps : le GLB brut
        server.middlewares.use(IMPORT_MODEL, async (req, res) => {
          const send = (status: number, data: unknown) => {
            res.statusCode = status;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(data));
          };
          const opt = (await server.ssrLoadModule(fileURLToPath(new URL('./model-optimizer.ts', import.meta.url)))) as typeof import('./model-optimizer');
          const url = new URL(req.originalUrl ?? req.url ?? '', 'http://x');
          if (req.method === 'GET') {
            const tryKtx = (bin: string) => new Promise<boolean>((ok) => execFile(bin, ['--version'], (err) => ok(!err)));
            const ktx = (await tryKtx('ktx')) || (await tryKtx('C:\\Program Files\\KTX-Software\\bin\\ktx.exe'));
            return send(200, { ktx });
          }
          if (req.method !== 'POST') return send(405, { error: 'GET ou POST uniquement' });
          try {
            const { slug, scene: sceneFile } = await projectOf(req.originalUrl ?? req.url);
            const raw = url.searchParams.get('name') ?? '';
            const base = raw
              .normalize('NFD')
              .replace(/[\u0300-\u036f]/g, '')
              .replace(/\.glb$/i, '')
              .replace(/[^\w-]+/g, '-')
              .replace(/^-+|-+$/g, '')
              .slice(0, 60);
            if (!base || !/\.glb$/i.test(raw)) throw new Error('Fichier .glb attendu');
            const options = JSON.parse(url.searchParams.get('options') ?? '{}') as Partial<import('./model-optimizer').OptimizeOptions> & {
              objectName?: string;
              material?: string;
              replace?: string;
            };
            const chunks: Buffer[] = [];
            let size = 0;
            for await (const chunk of req) {
              size += chunk.length;
              if (size > MODEL_MAX) throw new Error('Fichier trop lourd (1 Go max)');
              chunks.push(chunk as Buffer);
            }
            const input = new Uint8Array(Buffer.concat(chunks));
            const models = join(publicProjects, slug, 'models');
            await mkdir(join(models, 'src'), { recursive: true });
            await writeFile(join(models, 'src', `${base}.glb`), input);
            logger.info(`import ${slug}/${base}.glb : optimisation…`);
            const { glb, report } = await opt.optimizeGlb(input, options, (m) => logger.info(`  ${m}`));
            await writeFile(join(models, `${base}.glb`), glb);
            const file = `/projects/${slug}/models/${base}.glb`;

            // scene.json : nouvel objet, ou fichier d'un objet existant remplacé.
            const text = await readFile(sceneFile, 'utf8');
            const scene = JSON.parse(text) as { objects?: Record<string, unknown>[]; materials?: Record<string, unknown> };
            scene.objects ??= [];
            scene.materials ??= {};
            let id = options.replace ?? '';
            const target = id ? scene.objects.find((o) => o.id === id) : undefined;
            if (target) {
              target.file = file;
            } else {
              const taken = new Set(scene.objects.map((o) => String(o.id)));
              id = base.toLowerCase();
              for (let i = 2; taken.has(id); i++) id = `${base.toLowerCase()}-${i}`;
              let material = options.material && scene.materials[options.material] ? options.material : Object.keys(scene.materials)[0];
              if (!material) {
                material = 'standard';
                scene.materials[material] = { unlit: true, mist: true };
              }
              const first = !scene.objects.some((o) => o.reference);
              scene.objects.push({ id, name: options.objectName?.trim() || base, material, file, ...(first ? { reference: true } : {}) });
            }
            const eol = text.includes('\r\n') ? '\r\n' : '\n';
            await writeSafe(sceneFile, JSON.stringify(scene, null, 2).replace(/\n/g, eol) + eol);
            const warnings: string[] = [];
            if (glb.byteLength > HOST_FILE_MAX)
              warnings.push(`Le fichier optimisé fait ${(glb.byteLength / 1048576).toFixed(1)} Mo : au-delà de 25 Mo, l’espace client (Cloudflare Pages) le refusera. Réduisez les textures ou passez en KTX2.`);
            // Mêmes règles que le contrôle du projet : prévenir dès l'import.
            const label = String(scene.objects.find((o) => o.id === id)?.name ?? id);
            const C = (await server.ssrLoadModule(fileURLToPath(new URL('./project-check.ts', import.meta.url)))) as typeof import('./project-check');
            const check = await C.checkProject(slug).catch(() => null);
            for (const f of check?.findings ?? []) if (f.level !== 'info' && (f.text.startsWith(`« ${label} »`) || /^(Textures|Mémoire graphique)/.test(f.text))) warnings.push(f.fix ? `${f.text}. ${f.fix}` : f.text);
            logger.info(`import ${slug}/${base}.glb : ${(report.before / 1e6).toFixed(2)} → ${(report.after / 1e6).toFixed(2)} Mo en ${report.seconds} s (objet ${id})`);
            send(200, { ok: true, id, file, report, warnings });
          } catch (err) {
            send(400, { error: err instanceof Error ? err.message : String(err) });
          }
        });

        // Tuilage du scan : calcul dans un processus Node séparé (tous les cœurs), suivi
        // par interrogation. Un seul calcul à la fois.
        //   GET  ?project&since=n     → { job, events (depuis n), sources, outputs }
        //   POST ?project&action=start  corps : TilerOptions
        //   POST ?project&action=cancel
        //   POST ?project&action=upload&name=x.glb  corps : le GLB → models/src/ (tel quel)
        //   POST ?project&action=use    corps : { output, object? } → manifeste de l'objet tuilé
        type TilerJob = { slug: string; events: unknown[]; running: boolean; started: number; kill: () => void };
        // État gardé sur l'objet global : un redémarrage du serveur de dev (modification d'une
        // intégration) ne perd pas le suivi d'un calcul en cours dans le même processus.
        const store = globalThis as typeof globalThis & { __pvTilerJob?: TilerJob | null };
        server.middlewares.use(SCAN_TILER, async (req, res) => {
          const send = (status: number, data: unknown) => {
            res.statusCode = status;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(data));
          };
          try {
            const { slug, scene: sceneFile } = await projectOf(req.originalUrl ?? req.url);
            const url = new URL(req.originalUrl ?? req.url ?? '', 'http://x');
            const models = join(publicProjects, slug, 'models');
            if (req.method === 'GET') {
              const since = Number(url.searchParams.get('since') ?? 0) || 0;
              const files = await readdir(models).catch(() => [] as string[]);
              // Sources : d'abord les GLB d'origine (models/src/, jamais réoptimisés), puis
              // les modèles du projet (models/, déjà optimisés à l'import).
              const sources: { file: string; mb: number; raw: boolean }[] = [];
              for (const f of await readdir(join(models, 'src')).catch(() => [] as string[])) {
                const st = await stat(join(models, 'src', f));
                if (st.isFile() && f.endsWith('.glb')) sources.push({ file: `src/${f}`, mb: Math.round(st.size / 1e5) / 10, raw: true });
              }
              const outputs: { name: string; summary: unknown; date: number; tiles: number }[] = [];
              for (const f of files) {
                const full = join(models, f);
                const st = await stat(full);
                if (st.isFile() && f.endsWith('.glb')) sources.push({ file: f, mb: Math.round(st.size / 1e5) / 10, raw: false });
                if (st.isDirectory()) {
                  const m = await readFile(join(full, 'manifest.json'), 'utf8').then(JSON.parse, () => null);
                  if (m) outputs.push({ name: f, summary: m.summary ?? null, date: (await stat(join(full, 'manifest.json'))).mtimeMs, tiles: m.tiles?.length ?? 0 });
                }
              }
              const scene = JSON.parse(await readFile(sceneFile, 'utf8')) as { objects?: { id: string; name?: string; type?: string; manifest?: string }[] };
              const tiled = (scene.objects ?? []).filter((o) => o.type === 'tiled').map((o) => ({ id: o.id, name: o.name ?? o.id, manifest: o.manifest }));
              const job = store.__pvTilerJob && store.__pvTilerJob.slug === slug ? { running: store.__pvTilerJob.running, started: store.__pvTilerJob.started, count: store.__pvTilerJob.events.length } : null;
              return send(200, { job, events: job ? store.__pvTilerJob!.events.slice(since) : [], sources, outputs, tiled });
            }
            if (req.method !== 'POST') return send(405, { error: 'GET ou POST uniquement' });
            if (url.searchParams.get('action') === 'upload') {
              // Scan envoyé tel quel dans models/src/ (hors Git) : ni optimisation, ni objet ajouté
              // à la scène. Le tuilage le lit ensuite sans perte.
              const raw = (url.searchParams.get('name') ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
              const base = raw.replace(/\.glb$/i, '').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
              if (!base || !/\.glb$/i.test(raw)) throw new Error('Fichier .glb attendu');
              await mkdir(join(models, 'src'), { recursive: true });
              const dest = join(models, 'src', `${base}.glb`);
              let size = 0;
              const limit = new Transform({
                transform(chunk: Buffer, _enc, cb) {
                  size += chunk.length;
                  cb(size > MODEL_MAX ? new Error('Fichier trop lourd (1 Go max)') : null, chunk);
                },
              });
              // Fichier temporaire puis renommage : une source existante n'est remplacée qu'une fois l'envoi complet.
              const tmp = `${dest}.part`;
              try {
                await pipeline(req, limit, createWriteStream(tmp));
                await rename(tmp, dest);
              } catch (err) {
                await rm(tmp, { force: true });
                throw err;
              }
              logger.info(`tuilage ${slug} : source reçue src/${base}.glb (${Math.round(size / 1e6)} Mo)`);
              return send(200, { ok: true, file: `src/${base}.glb` });
            }
            const raw = await readText(req);
            const body = raw ? JSON.parse(raw) : {};
            const action = url.searchParams.get('action');
            if (action === 'cancel') {
              if (store.__pvTilerJob?.running) store.__pvTilerJob.kill();
              return send(200, { ok: true });
            }
            if (action === 'use') {
              const output = String(body.output ?? '');
              if (!/^[a-z0-9][a-z0-9_-]{1,40}$/.test(output)) throw new Error('Dossier invalide');
              const m = JSON.parse(await readFile(join(models, output, 'manifest.json'), 'utf8')) as { transform?: number[]; tileMax?: number };
              const text = await readFile(sceneFile, 'utf8');
              const scene = JSON.parse(text) as { objects?: Record<string, unknown>[]; materials?: Record<string, unknown> };
              scene.objects ??= [];
              const manifest = `/projects/${slug}/models/${output}/manifest.json`;
              let target = scene.objects.find((o) => o.type === 'tiled' && (!body.object || o.id === body.object));
              if (target) target.manifest = manifest;
              else {
                // Premier scan du projet : objet tuilé placé comme dans le fichier source.
                const taken = new Set(scene.objects.map((o) => String(o.id)));
                let id = 'scan';
                for (let i = 2; taken.has(id); i++) id = `scan-${i}`;
                const material = Object.keys(scene.materials ?? {})[0] ?? 'scan';
                if (!scene.materials?.[material]) (scene.materials ??= {})[material] = { unlit: true };
                target = { id, name: 'Scan', material, pick: true, type: 'tiled', manifest, transform: m.transform ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], lod: { maxLevel: m.tileMax ?? 2048, budgetMB: { mobile: 160, desktop: 320 }, lodBias: 1, downgradeDelayMs: 1000 } };
                scene.objects.push(target);
              }
              const eol = text.includes('\r\n') ? '\r\n' : '\n';
              await writeSafe(sceneFile, JSON.stringify(scene, null, 2).replace(/\n/g, eol) + eol);
              logger.info(`scan ${slug} : la scène utilise ${output}/`);
              return send(200, { ok: true, object: target.id, manifest });
            }
            if (action !== 'start') throw new Error('Action inconnue');
            if (store.__pvTilerJob?.running) throw new Error('Un tuilage est déjà en cours');
            const runner = fileURLToPath(new URL('./scan-tiler/run.ts', import.meta.url));
            const child = spawn(process.execPath, [runner, models, JSON.stringify(body)], { stdio: ['ignore', 'pipe', 'pipe'] });
            // Priorité basse (héritée par les encodeurs KTX) : tous les cœurs servent au calcul
            // quand ils sont libres, mais le serveur de dev et le navigateur restent réactifs.
            try {
              if (child.pid) setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL);
            } catch {
              // priorité inchangée
            }
            const job: TilerJob = { slug, events: [], running: true, started: Date.now(), kill: () => child.kill() };
            store.__pvTilerJob = job;
            let buf = '';
            child.stdout.on('data', (d: Buffer) => {
              buf += d.toString('utf8');
              let i: number;
              while ((i = buf.indexOf('\n')) >= 0) {
                const line = buf.slice(0, i).trim();
                buf = buf.slice(i + 1);
                if (!line.startsWith('{')) continue;
                try {
                  job.events.push(JSON.parse(line));
                } catch {
                  // ligne non JSON : ignorée
                }
              }
            });
            let errText = '';
            child.stderr.on('data', (d: Buffer) => (errText = (errText + d.toString('utf8')).slice(-2000)));
            child.on('exit', (code, signal) => {
              job.running = false;
              const last = job.events.at(-1) as { type?: string } | undefined;
              if (signal || code) {
                if (last?.type !== 'error') job.events.push({ type: 'error', message: signal ? 'Calcul arrêté' : `Le calcul s'est arrêté (code ${code}) ${errText.split('\n').filter(Boolean).at(-1) ?? ''}` });
              }
              logger.info(`tuilage ${slug} terminé (${signal ?? code})`);
            });
            logger.info(`tuilage ${slug} lancé`);
            send(200, { ok: true });
          } catch (err) {
            send(400, { error: err instanceof Error ? err.message : String(err) });
          }
        });

        // Tri automatique d'un nuage (sol par simulation de tissu, hauteur au-dessus du sol).
        //   GET  ?project&id                         → { meta } (dernier tri enregistré ou null)
        //   GET  ?project&id&file&preview            → aperçu binaire (positions, terrain, classes)
        //   POST ?project&id&action=run  corps : { file, transform, params } → { meta }
        server.middlewares.use(SPLAT_CLASSIFY, async (req, res) => {
          const send = (status: number, data: unknown) => {
            res.statusCode = status;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(data));
          };
          try {
            const { slug } = await projectOf(req.originalUrl ?? req.url);
            const url = new URL(req.originalUrl ?? req.url ?? '', 'http://x');
            const models = join(publicProjects, slug, 'models');
            const id = url.searchParams.get('id') ?? '';
            const C = (await server.ssrLoadModule(fileURLToPath(new URL('./splat-classify-store.ts', import.meta.url)))) as typeof import('./splat-classify-store');
            if (req.method === 'GET') {
              if (url.searchParams.has('preview')) {
                const buf = await C.previewBuffer(models, slug, id, url.searchParams.get('file') ?? '');
                res.statusCode = 200;
                res.setHeader('content-type', 'application/octet-stream');
                return res.end(buf);
              }
              return send(200, { meta: await C.readMeta(models, id) });
            }
            if (req.method !== 'POST' || url.searchParams.get('action') !== 'run') return send(405, { error: 'GET, ou POST action=run' });
            const raw = await readText(req);
            const body = JSON.parse(raw || '{}') as { file?: string; transform?: { position?: number[]; rotation?: number[]; scale?: number[] }; params?: object };
            const t0 = Date.now();
            const meta = await C.runClassify(models, slug, id, String(body.file ?? ''), body.transform, body.params ?? {});
            logger.info(`tri ${slug}/${id} : ${meta.count} splats, ${meta.counts.join(' / ')} (${Date.now() - t0} ms)`);
            send(200, { meta });
          } catch (err) {
            send(400, { error: err instanceof Error ? err.message : String(err) });
          }
        });

        // Export géoréférencé d'un objet (PLY, Lambert 93 en double précision), d'après
        // scene.json tel qu'enregistré (géo-origine et placement des objets).
        //   GET ?project&id&check  → { ok, name } ou { error }
        //   GET ?project&id        → le fichier .ply (téléchargement)
        server.middlewares.use(GEO_EXPORT, async (req, res) => {
          const send = (status: number, data: unknown) => {
            res.statusCode = status;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(data));
          };
          let started = false;
          try {
            if (req.method !== 'GET') return send(405, { error: 'GET uniquement' });
            const { slug, scene: sceneFile } = await projectOf(req.originalUrl ?? req.url);
            const url = new URL(req.originalUrl ?? req.url ?? '', 'http://x');
            const id = url.searchParams.get('id') ?? '';
            const scene = JSON.parse(await readFile(sceneFile, 'utf8')) as { geo?: { origin: [number, number, number]; rotation: number; scale: number }; objects?: { id: string; type?: string; file: string }[] };
            if (!scene.geo) throw new Error('Scène pas encore géoréférencée (enregistrer d’abord la géo-origine)');
            const obj = scene.objects?.find((o) => o.id === id);
            if (!obj) throw new Error(`Objet inconnu : ${id}`);
            const models = join(publicProjects, slug, 'models');
            const name = `${slug}-${id}-lambert93.ply`;
            const X = (await server.ssrLoadModule(fileURLToPath(new URL('./geo-export.ts', import.meta.url)))) as typeof import('./geo-export');
            if (url.searchParams.has('check')) {
              if (obj.type === 'splat') {
                const C = (await server.ssrLoadModule(fileURLToPath(new URL('./splat-classify-store.ts', import.meta.url)))) as typeof import('./splat-classify-store');
                await C.resolveSource(models, slug, obj.file);
              } else if (obj.type === 'tiled') throw new Error('Scan en tuiles : export non pris en charge');
              return send(200, { ok: true, name });
            }
            res.statusCode = 200;
            res.setHeader('content-type', 'application/octet-stream');
            res.setHeader('content-disposition', `attachment; filename="${name}"`);
            started = true;
            const t0 = Date.now();
            const r = await X.exportObject(repoRoot, models, slug, obj, scene.geo, res);
            res.end();
            logger.info(`export Lambert 93 ${slug}/${id} : ${r.vertices} sommets, ${r.faces} faces (${Date.now() - t0} ms)`);
          } catch (err) {
            if (started) return res.destroy(err instanceof Error ? err : new Error(String(err)));
            send(400, { error: err instanceof Error ? err.message : String(err) });
          }
        });

        // Import de nuages de splats : conversion en .rad à niveaux de détail par l'outil
        // build-lod de Spark (processus séparé, priorité basse), suivi par interrogation.
        //   GET  ?project&since=n                 → { tool, job, events, sources, outputs, splats }
        //   POST ?project&action=upload&name=x.ply  corps : le fichier → models/src/ (tel quel)
        //   POST ?project&action=start  corps : SplatImportOptions
        //   POST ?project&action=cancel
        type SplatJob = { slug: string; events: unknown[]; running: boolean; started: number; kill: () => void };
        /** Copie d'un nuage depuis le disque (fichier choisi dans une fenêtre Windows), faite par le serveur. */
        type SplatCopy = { slug: string; file: string; name: string; total: number; received: number; started: number; running: boolean; error: string; stop: () => void };
        const splatStore = globalThis as typeof globalThis & { __pvSplatJob?: SplatJob | null; __pvSplatCopy?: SplatCopy | null };
        const repoRoot = fileURLToPath(new URL('../', import.meta.url));
        server.middlewares.use(SPLAT_IMPORT, async (req, res) => {
          const send = (status: number, data: unknown) => {
            res.statusCode = status;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(data));
          };
          try {
            const { slug, scene: sceneFile } = await projectOf(req.originalUrl ?? req.url);
            const url = new URL(req.originalUrl ?? req.url ?? '', 'http://x');
            const models = join(publicProjects, slug, 'models');
            const S = splatImport;
            const cur = splatStore.__pvSplatJob;
            if (req.method === 'GET') {
              const since = Number(url.searchParams.get('since') ?? 0) || 0;
              const { sources, outputs } = await S.listSplats(models);
              const scene = JSON.parse(await readFile(sceneFile, 'utf8')) as { objects?: { id: string; name?: string; type?: string; file?: string; transform?: unknown }[] };
              const splats = (scene.objects ?? []).filter((o) => o.type === 'splat').map((o) => ({ id: o.id, name: o.name ?? o.id, file: o.file, transform: o.transform }));
              const job = cur && cur.slug === slug ? { running: cur.running, started: cur.started, count: cur.events.length } : null;
              const tool = !!(await S.findBuildLod(repoRoot));
              const cp = splatStore.__pvSplatCopy;
              const copy = cp && cp.slug === slug ? { file: cp.file, name: cp.name, total: cp.total, received: cp.received, started: cp.started, running: cp.running, error: cp.error } : null;
              return send(200, { tool, job, copy, events: job ? cur!.events.slice(since) : [], sources, outputs, splats });
            }
            if (req.method !== 'POST') return send(405, { error: 'GET ou POST uniquement' });
            const action = url.searchParams.get('action');
            if (action === 'upload') {
              // Nuage envoyé tel quel dans models/src/ (hors Git), converti ensuite.
              const name = url.searchParams.get('name') ?? '';
              const ext = S.SPLAT_EXT.exec(name)?.[0].toLowerCase();
              const base = S.slugify(name);
              if (!ext || !base) throw new Error('Fichier .ply, .spz, .splat, .ksplat ou .sog attendu');
              await mkdir(join(models, 'src'), { recursive: true });
              const dest = join(models, 'src', `${base}${ext}`);
              let size = 0;
              const limit = new Transform({
                transform(chunk: Buffer, _enc, cb) {
                  size += chunk.length;
                  cb(size > SPLAT_MAX ? new Error('Fichier trop lourd (4 Go max)') : null, chunk);
                },
              });
              const tmp = `${dest}.part`;
              try {
                await pipeline(req, limit, createWriteStream(tmp));
                await rename(tmp, dest);
              } catch (err) {
                await rm(tmp, { force: true });
                throw err;
              }
              logger.info(`splats ${slug} : source reçue src/${base}${ext} (${Math.round(size / 1e6)} Mo)`);
              return send(200, { ok: true, file: `src/${base}${ext}` });
            }
            const raw = await readText(req);
            const body = (raw ? JSON.parse(raw) : {}) as import('./splat-import').SplatImportOptions;
            if (action === 'cancel') {
              if (cur?.running) cur.kill();
              return send(200, { ok: true });
            }
            // Fenêtre Windows de choix du fichier, ouverte par le serveur (local) : renvoie son chemin.
            if (action === 'pick') {
              if (process.platform !== 'win32') throw new Error('Fenêtre de choix : Windows uniquement');
              const ps = [
                '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
                'Add-Type -AssemblyName System.Windows.Forms',
                '$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }',
                '$d = New-Object System.Windows.Forms.OpenFileDialog',
                "$d.Title = 'Nuage de splats à importer'",
                "$d.Filter = 'Nuages de splats|*.ply;*.spz;*.splat;*.ksplat;*.sog'",
                "if ($d.ShowDialog($owner) -eq 'OK') { [Console]::Out.Write($d.FileName) }",
              ].join('; ');
              const path = await new Promise<string>((ok, ko) =>
                execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', ps], { timeout: 15 * 60_000, encoding: 'utf8' }, (err, out) => (err ? ko(err) : ok(String(out).trim()))),
              );
              return send(200, { path });
            }
            // Copie disque à disque par le serveur, en arrière-plan (suivie par GET → copy).
            if (action === 'copy') {
              if (splatStore.__pvSplatCopy?.running) throw new Error('Une copie est déjà en cours');
              const from = resolve(String((body as { path?: string }).path ?? ''));
              const ext = S.SPLAT_EXT.exec(from)?.[0].toLowerCase();
              const base = S.slugify(basename(from));
              if (!ext || !base) throw new Error('Fichier .ply, .spz, .splat, .ksplat ou .sog attendu');
              const st = await stat(from).catch(() => null);
              if (!st?.isFile()) throw new Error(`Fichier introuvable : ${from}`);
              const srcDir = resolve(join(models, 'src'));
              // Déjà dans models/src (copié à la main) : rien à copier.
              if (dirname(from).toLowerCase() === srcDir.toLowerCase() && /^[\w-]+\.(ply|spz|splat|ksplat|sog)$/i.test(basename(from))) return send(200, { file: `src/${basename(from)}`, copied: false });
              await mkdir(srcDir, { recursive: true });
              const file = `src/${base}${ext}`;
              const dest = join(models, file);
              const tmp = `${dest}.part`;
              const rs = createReadStream(from, { highWaterMark: 8 << 20 });
              const c: SplatCopy = { slug, file, name: basename(from), total: st.size, received: 0, started: Date.now(), running: true, error: '', stop: () => rs.destroy(new Error('Copie arrêtée')) };
              splatStore.__pvSplatCopy = c;
              const count = new Transform({
                transform(chunk: Buffer, _enc, cb) {
                  c.received += chunk.length;
                  cb(null, chunk);
                },
              });
              pipeline(rs, count, createWriteStream(tmp, { highWaterMark: 8 << 20 }))
                .then(() => rename(tmp, dest))
                .then(() => logger.info(`splats ${slug} : ${from} copié dans ${file} (${Math.round(st.size / 1e6)} Mo, ${Math.round((Date.now() - c.started) / 1000)} s)`))
                .catch(async (err) => {
                  c.error = err instanceof Error ? err.message : String(err);
                  await rm(tmp, { force: true }).catch(() => {});
                })
                .finally(() => {
                  c.running = false;
                });
              logger.info(`splats ${slug} : copie de ${from} vers ${file}`);
              return send(200, { file, copied: true });
            }
            if (action === 'copy-cancel') {
              if (splatStore.__pvSplatCopy?.running) splatStore.__pvSplatCopy.stop();
              return send(200, { ok: true });
            }
            const source = String(body.source ?? '');
            if (!/^src\/[\w-]+\.(ply|spz|splat|ksplat|sog)$/i.test(source)) throw new Error('Source invalide');
            await access(join(models, source)).catch(() => {
              throw new Error(`Source introuvable : ${source}`);
            });
            if (action === 'add') {
              // Nuage ajouté tel quel (sans conversion), pour être placé ou géoréférencé dans la vue.
              const added = await S.addToScene(sceneFile, `/projects/${slug}/models/${source}`, S.slugify(source.slice(4)), body);
              logger.info(`splats ${slug} : ${source} ajouté sans conversion → objet ${added.id}`);
              return send(200, { ok: true, ...added });
            }
            if (action !== 'start') throw new Error('Action inconnue');
            if (cur?.running) throw new Error('Une conversion est déjà en cours');
            const tool = await S.findBuildLod(repoRoot);
            if (!tool) throw new Error('Outil build-lod introuvable (tools/build-lod.exe ou variable PV_BUILD_LOD)');
            const name = S.slugify(body.name || source.slice(4));
            if (!name) throw new Error('Nom invalide');
            // Placement de l'objet remplacé, intégré aux splats avant la conversion.
            let placement: import('./splat-import').Placement | undefined;
            let input = source;
            if (body.bake) {
              if (!body.replace) throw new Error('Choisissez l’objet dont le placement est intégré');
              const scene = JSON.parse(await readFile(sceneFile, 'utf8')) as { objects?: { id: string; type?: string; transform?: import('./splat-import').Placement }[] };
              const target = scene.objects?.find((x) => x.id === body.replace && x.type === 'splat');
              if (!target) throw new Error(`Objet introuvable : ${body.replace}`);
              S.uniformScale(target.transform);
              if (!S.isIdentity(target.transform)) {
                placement = target.transform;
                input = `src/${name}.ply`;
                if (input.toLowerCase() === source.toLowerCase()) throw new Error(`Le nuage placé est écrit dans ${input}, qui est la source : choisissez un autre nom de dossier`);
              }
            }
            const job: SplatJob = { slug, events: [], running: true, started: Date.now(), kill: () => {} };
            splatStore.__pvSplatJob = job;
            const log = (message: string) => job.events.push({ type: 'log', message });
            let cancelled = false;
            job.kill = () => {
              cancelled = true;
            };
            const convert = async () => {
              if (placement) {
                const IO = splatIo;
                log(`Lecture de ${source}…`);
                const cloud = await IO.readSplats(join(models, source));
                if (cancelled) throw new Error('Conversion arrêtée');
                log(`Placement intégré à ${cloud.count.toLocaleString('fr-FR')} splats (échelle ${S.uniformScale(placement)})…`);
                S.bakePlacement(cloud, placement);
                const tmp = join(models, `${input}.part`);
                await IO.writePly(tmp, cloud);
                await rename(tmp, join(models, input));
                log(`Nuage placé écrit dans ${input}`);
                if (cancelled) throw new Error('Conversion arrêtée');
              }
              const child = spawn(tool, S.buildLodArgs(join(models, input), body), { stdio: ['ignore', 'pipe', 'pipe'], cwd: join(models, 'src') });
              job.kill = () => {
                cancelled = true;
                child.kill();
              };
              try {
                if (child.pid) setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL);
              } catch {
                // priorité inchangée
              }
              // build-lod écrit du texte : chaque ligne devient un évènement « log ».
              const lines = (stream: NodeJS.ReadableStream) => {
                let buf = '';
                stream.on('data', (d: Buffer) => {
                  buf += d.toString('utf8');
                  let i: number;
                  while ((i = buf.search(/[\r\n]/)) >= 0) {
                    const line = buf.slice(0, i).trim();
                    buf = buf.slice(i + 1);
                    if (line) log(line.slice(0, 300));
                  }
                });
              };
              lines(child.stdout);
              lines(child.stderr);
              const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((ok, ko) => {
                child.on('error', ko);
                child.on('exit', (c, s) => ok([c, s]));
              });
              if (signal || code) throw new Error(signal || cancelled ? 'Conversion arrêtée' : `build-lod s'est arrêté (code ${code})`);
              const out = await S.moveOutputs(models, input, name);
              const added = await S.addToScene(sceneFile, `/projects/${slug}/models/${name}/${out.rad}`, name, body, placement);
              const { outputs } = await S.listSplats(models);
              const o = outputs.find((x) => x.name === name);
              const big: string[] = [];
              for (const f of await readdir(join(models, name))) if ((await stat(join(models, name, f))).size > HOST_FILE_MAX) big.push(f);
              const warnings = big.length ? [`Fichiers de plus de 25 Mo (refusés par l’espace client) : ${big.join(', ')}`] : [];
              if (placement) warnings.push(`Placement intégré : l’objet « ${added.id} » revient à zéro ; nuage placé gardé dans ${input} (source du tri et des tuiles).`);
              job.events.push({ type: 'done', id: added.id, file: added.file, chunks: out.chunks, mb: o?.mb ?? null, splats: o?.splats ?? null, seconds: Math.round((Date.now() - job.started) / 1000), warnings });
              logger.info(`splats ${slug} : ${name}/${out.rad} (${out.chunks} morceaux) → objet ${added.id}`);
            };
            convert()
              .catch(async (err) => {
                await rm(join(models, `${input}.part`), { force: true }).catch(() => {});
                job.events.push({ type: 'error', message: err instanceof Error ? err.message : String(err) });
              })
              .finally(() => {
                job.running = false;
              });
            logger.info(`splats ${slug} : conversion de ${source} lancée${placement ? ' (placement intégré)' : ''}`);
            send(200, { ok: true });
          } catch (err) {
            send(400, { error: err instanceof Error ? err.message : String(err) });
          }
        });

        // Synchronisation des œuvres avec une source externe (local uniquement).
        //   GET  ?project                       → état (mapping, fichiers, colonnes, rapports)
        //   GET  ?project&report=<nom>.json     → un rapport
        //   POST ?project&action=mapping        corps : mapping → enregistré
        //   POST ?project&action=upload&name=x.csv  corps : le fichier
        //   POST ?project&action=export[&force] → base de départ depuis le projet
        //   POST ?project&action=sync[&apply]   → simulation, ou synchronisation appliquée
        server.middlewares.use(WORKS_SYNC, async (req, res) => {
          const send = (status: number, data: unknown) => {
            res.statusCode = status;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(data));
          };
          try {
            const { slug } = await projectOf(req.originalUrl ?? req.url);
            const url = new URL(req.originalUrl ?? req.url ?? '', 'http://x');
            const engine = (await server.ssrLoadModule(fileURLToPath(new URL('./works-sync/engine.ts', import.meta.url)))) as typeof import('./works-sync/engine');
            if (req.method === 'GET') {
              const report = url.searchParams.get('report');
              return send(200, report ? await engine.readReport(slug, report) : await engine.syncStatus(slug));
            }
            if (req.method !== 'POST') return send(405, { error: 'GET ou POST uniquement' });
            const chunks: Buffer[] = [];
            for await (const chunk of req) chunks.push(chunk as Buffer);
            const body = Buffer.concat(chunks);
            const action = url.searchParams.get('action');
            if (action === 'mapping') return send(200, { ok: true, mapping: await engine.saveMapping(slug, JSON.parse(body.toString('utf8'))) });
            if (action === 'upload') return send(200, { ok: true, file: await engine.saveSourceFile(slug, url.searchParams.get('name') ?? '', new Uint8Array(body)) });
            if (action === 'export') {
              const r = await engine.exportBase(slug, url.searchParams.has('force'));
              logger.info(`œuvres ${slug} : base créée (${r.file}, ${r.assigned.length} identifiant(s) attribué(s))`);
              return send(200, { ok: true, ...r });
            }
            if (action === 'sync') {
              const apply = url.searchParams.has('apply');
              const r = await engine.runSync(slug, apply);
              logger.info(`œuvres ${slug} : ${r.report.applied ? 'synchronisation appliquée' : 'simulation'} (${r.report.updated.length} mise(s) à jour)`);
              return send(200, { ok: true, report: r.report, file: r.file.split(/[\\/]/).pop()?.replace(/\.md$/, '.json') });
            }
            throw new Error('Action inconnue');
          } catch (err) {
            send(400, { error: err instanceof Error ? err.message : String(err) });
          }
        });

        // Contrôle du projet avant mise en ligne (lecture seule) : GET ?project
        server.middlewares.use('/__admin/project-check', async (req, res) => {
          res.setHeader('content-type', 'application/json');
          try {
            const { slug } = await projectOf(req.originalUrl ?? req.url);
            const C = (await server.ssrLoadModule(fileURLToPath(new URL('./project-check.ts', import.meta.url)))) as typeof import('./project-check');
            res.end(JSON.stringify(await C.checkProject(slug)));
          } catch (err) {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
          }
        });

        // Fichiers 3D du projet (models/) : liste avec taille et usage ; mise à la corbeille
        // du projet (déplacés, hors du site et de Git) ; vidage de la corbeille (définitif).
        //   GET  ?project                       → { entries, trash }
        //   POST ?project&action=trash  corps : { paths: string[] }
        //   POST ?project&action=empty
        server.middlewares.use(PROJECT_FILES, async (req, res) => {
          const send = (status: number, data: unknown) => {
            res.statusCode = status;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(data));
          };
          try {
            const { slug, scene: sceneFile } = await projectOf(req.originalUrl ?? req.url);
            const F = (await server.ssrLoadModule(fileURLToPath(new URL('./project-files.ts', import.meta.url)))) as typeof import('./project-files');
            const models = join(publicProjects, slug, 'models');
            const trash = join(projectsDir, slug, '.corbeille');
            const urlBase = `/projects/${slug}/models`;
            const scene = JSON.parse(await readFile(sceneFile, 'utf8')) as { objects?: { id: string; file?: string }[] };
            const objects = scene.objects ?? [];
            if (req.method === 'GET') return send(200, { entries: await F.listModels(models, urlBase, objects), trash: await F.trashInfo(trash) });
            if (req.method !== 'POST') return send(405, { error: 'GET ou POST uniquement' });
            const action = new URL(req.originalUrl ?? req.url ?? '', 'http://x').searchParams.get('action');
            if (action === 'trash') {
              const raw = await readText(req);
              const paths = (JSON.parse(raw || '{}') as { paths?: unknown }).paths;
              if (!Array.isArray(paths) || !paths.length) throw new Error('Aucun fichier indiqué');
              const r = await F.trashModels(models, trash, urlBase, objects, paths);
              logger.info(`fichiers ${slug} : à la corbeille ${r.moved.join(', ')} (.corbeille/${r.folder})`);
              return send(200, { ok: true, ...r });
            }
            if (action === 'empty') {
              await F.emptyTrash(trash);
              logger.info(`fichiers ${slug} : corbeille vidée`);
              return send(200, { ok: true });
            }
            return send(400, { error: 'Action inconnue' });
          } catch (err) {
            send(400, { error: err instanceof Error ? err.message : String(err) });
          }
        });

        // Structure de la scène (objets + matériaux) : administration complète en local uniquement.

        const structureSchema = fileURLToPath(new URL('./scene-structure-schema.ts', import.meta.url));
        server.middlewares.use(STRUCTURE, async (req, res) => {
          const send = (status: number, data: unknown) => {
            res.statusCode = status;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(data));
          };
          if (req.method !== 'POST') return send(405, { error: 'POST uniquement' });
          try {
            const raw = await readText(req);
            const { sanitizeStructure } = (await server.ssrLoadModule(structureSchema)) as typeof import('./scene-structure-schema');
            const { objects, materials, lighting, hasLighting, renderMode, navigation, geo, splatLod, vectors } = sanitizeStructure(JSON.parse(raw));
            const { scene: sceneFile, slug } = await projectOf(req.originalUrl ?? req.url);
            const text = await readFile(sceneFile, 'utf8');
            const scene = JSON.parse(text);
            // Ancien format (rôles) remplacé par le nouveau : on retire ses sections.
            delete scene.assets;
            delete scene.scan;
            delete scene.scanTransform;
            const out: Record<string, unknown> = {};
            // Ordre des sections conservé : project, objects, materials, puis le reste.
            if (scene.project) out.project = scene.project;
            out.objects = objects;
            out.materials = materials;
            // Éclairage : remplacé s'il est envoyé (retiré s'il est neutre), gardé sinon.
            if (hasLighting) {
              delete scene.lighting;
              if (lighting) out.lighting = lighting;
            }
            // Mode de rendu : écrit s'il est envoyé, retiré sinon (valeur par défaut).
            delete scene.renderMode;
            if (renderMode) out.renderMode = renderMode;
            // Zones de marche : écrites si présentes, retirées sinon.
            delete scene.navigation;
            if (navigation) out.navigation = navigation;
            // Géoréférencement : écrit s'il est présent, retiré sinon.
            delete scene.geo;
            if (geo) out.geo = geo;
            // Calques vectoriels : écrits s'ils sont présents, retirés sinon.
            delete scene.vectors;
            if (vectors) out.vectors = vectors;
            // LOD des splats : écrit s'il est présent, retiré sinon (valeurs par défaut).
            delete scene.splatLod;
            if (splatLod) out.splatLod = splatLod;
            for (const [k, v] of Object.entries(scene)) if (!(k in out)) out[k] = v;
            const eol = text.includes('\r\n') ? '\r\n' : '\n';
            await writeSafe(sceneFile, JSON.stringify(out, null, 2).replace(/\n/g, eol) + eol);
            logger.info(`${slug}/scene.json : structure mise à jour (${objects.length} objets, ${Object.keys(materials).length} matériaux)`);
            send(200, { ok: true });
          } catch (err) {
            send(400, { error: err instanceof Error ? err.message : String(err) });
          }
        });
        //   GET  ?project              → { files: [{ file, mb }] }
        //   POST ?project&name=x.hdr     corps : le fichier → env/x.hdr
        server.middlewares.use(ENV, async (req, res) => {
          const send = (status: number, data: unknown) => {
            res.statusCode = status;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(data));
          };
          try {
            const { slug } = await projectOf(req.originalUrl ?? req.url);
            const dir = join(publicProjects, slug, 'env');
            if (req.method === 'GET') {
              const files: { file: string; mb: number }[] = [];
              for (const f of await readdir(dir).catch(() => [] as string[])) {
                if (!/\.hdr$/i.test(f)) continue;
                files.push({ file: `/projects/${slug}/env/${f}`, mb: Math.round((await stat(join(dir, f))).size / 1e5) / 10 });
              }
              return send(200, { files });
            }
            if (req.method !== 'POST') return send(405, { error: 'GET ou POST uniquement' });
            const raw = (new URL(req.originalUrl ?? req.url ?? '', 'http://x').searchParams.get('name') ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
            const base = raw.replace(/\.hdr$/i, '').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
            if (!base || !/\.hdr$/i.test(raw)) throw new Error('Fichier .hdr attendu');
            const chunks: Buffer[] = [];
            let size = 0;
            for await (const chunk of req) {
              size += chunk.length;
              if (size > ENV_MAX) throw new Error('Fichier trop lourd (256 Mo max)');
              chunks.push(chunk as Buffer);
            }
            const data = Buffer.concat(chunks);
            if (!data.subarray(0, 10).toString('latin1').startsWith('#?')) throw new Error('Ce fichier n’est pas une image HDR (Radiance .hdr)');
            await mkdir(dir, { recursive: true });
            await writeFile(join(dir, `${base}.hdr`), data);
            logger.info(`${slug} : environnement env/${base}.hdr (${Math.round(size / 1e6)} Mo)`);
            send(200, { ok: true, file: `/projects/${slug}/env/${base}.hdr` });
          } catch (err) {
            send(400, { error: err instanceof Error ? err.message : String(err) });
          }
        });

        // Capture des sondes de lumière (fichier binaire « PRB1 ») : public/projects/<projet>/probes/,
        // publié avec le site (le site en ligne le charge, ne capture jamais).
        server.middlewares.use(PROBES, async (req, res) => {
          const send = (status: number, data: unknown) => {
            res.statusCode = status;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(data));
          };
          try {
            if (req.method !== 'POST') return send(405, { error: 'POST uniquement' });
            const { slug } = await projectOf(req.originalUrl ?? req.url);
            const name = new URL(req.originalUrl ?? req.url ?? '', 'http://x').searchParams.get('name') ?? '';
            if (!/^[\w-]{1,60}$/.test(name)) throw new Error('Nom de fichier invalide');
            const chunks: Buffer[] = [];
            let size = 0;
            for await (const chunk of req) {
              size += chunk.length;
              if (size > HOST_FILE_MAX) throw new Error('Capture trop lourde (25 Mo max) : augmentez l’espacement');
              chunks.push(chunk as Buffer);
            }
            const data = Buffer.concat(chunks);
            if (data.subarray(0, 4).toString('latin1') !== 'PRB1') throw new Error('Ce fichier n’est pas une capture de sondes');
            const dir = join(publicProjects, slug, 'probes');
            await mkdir(dir, { recursive: true });
            await writeFile(join(dir, `${name}.bin`), data);
            logger.info(`${slug} : sondes probes/${name}.bin (${Math.round(size / 1024)} Ko)`);
            send(200, { ok: true, file: `/projects/${slug}/probes/${name}.bin` });
          } catch (err) {
            send(400, { error: err instanceof Error ? err.message : String(err) });
          }
        });

        // Capture d'écran du viewer (PNG) écrite dans captures/<nom>.png : comparaisons avant /
        // après d'un changement de rendu. Serveur de dev uniquement.
        server.middlewares.use(CAPTURE, async (req, res) => {
          const send = (status: number, data: unknown) => {
            res.statusCode = status;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(data));
          };
          try {
            if (req.method !== 'POST') return send(405, { error: 'POST uniquement' });
            const name = new URL(req.originalUrl ?? req.url ?? '', 'http://x').searchParams.get('name') ?? '';
            if (!/^[\w-]{1,80}$/.test(name)) throw new Error('Nom invalide');
            const chunks: Buffer[] = [];
            let size = 0;
            for await (const chunk of req) {
              size += chunk.length;
              if (size > 64 * 1024 * 1024) throw new Error('Capture trop lourde');
              chunks.push(chunk as Buffer);
            }
            const dir = fileURLToPath(new URL('../captures/', import.meta.url));
            await mkdir(dir, { recursive: true });
            await writeFile(join(dir, `${name}.png`), Buffer.concat(chunks));
            send(200, { ok: true, file: `captures/${name}.png` });
          } catch (err) {
            send(400, { error: err instanceof Error ? err.message : String(err) });
          }
        });
        server.middlewares.use(UPLOAD, async (req, res) => {
          const send = (status: number, data: unknown) => {
            res.statusCode = status;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(data));
          };
          if (req.method !== 'POST') return send(405, { error: 'POST uniquement' });
          try {
            const raw = new URL(req.url ?? '', 'http://x').searchParams.get('name') ?? '';
            // Nom de fichier sûr : lettres, chiffres, tirets ; extension d'image uniquement.
            const m = /^([\w-]{1,80})\.(webp|jpe?g|png|avif|woff2)$/i.exec(raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w.-]+/g, '-'));
            if (!m) throw new Error('Nom de fichier invalide (webp, jpg, png, avif ou woff2)');
            const chunks: Buffer[] = [];
            let size = 0;
            for await (const chunk of req) {
              size += chunk.length;
              if (size > UPLOAD_MAX) throw new Error('Fichier trop lourd (15 Mo max)');
              chunks.push(chunk as Buffer);
            }
            const name = `${m[1]}.${m[2].toLowerCase()}`;
            const { media, slug } = await projectOf(req.originalUrl ?? req.url);
            await mkdir(media, { recursive: true });
            await writeFile(join(media, name), Buffer.concat(chunks));
            logger.info(`image enregistrée : public/projects/${slug}/media/${name}`);
            send(200, { url: `/projects/${slug}/media/${name}` });
          } catch (err) {
            send(400, { error: err instanceof Error ? err.message : String(err) });
          }
        });

        server.middlewares.use(ROUTE, async (req, res) => {
          const send = (status: number, data: unknown) => {
            res.statusCode = status;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(data));
          };
          if (req.method !== 'POST') return send(405, { error: 'POST uniquement' });
          try {
            const raw = await readText(req);
            // Chargé via Vite à chaque requête : toujours la version à jour du fichier.
            const { sanitize, applyPatch } = (await server.ssrLoadModule(schema)) as typeof import('./scene-config-schema');
            const patch = sanitize(JSON.parse(raw));
            const { content: file, slug } = await projectOf(req.originalUrl ?? req.url);
            const config = JSON.parse(await readFile(file, 'utf8'));
            // Contenu publié depuis un autre onglet : refus, sauf confirmation (force=1).
            if (isStale(config, new URL(req.originalUrl ?? req.url ?? '', 'http://x').searchParams)) return send(409, { error: CONFLICT, conflict: true });
            applyPatch(config, patch);
            await writeSafe(file, JSON.stringify(config, null, 2) + '\n');
            logger.info(`${slug}/content.json mis à jour : ${Object.keys(patch).join(', ')}`);
            send(200, { ok: true, config, version: contentVersion(config) });
          } catch (err) {
            send(400, { error: err instanceof Error ? err.message : String(err) });
          }
        });
      },
    },
  };
}
