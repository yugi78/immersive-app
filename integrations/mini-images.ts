import type { AstroIntegration } from 'astro';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { MINI_SIZES, parseMini, type MiniSize } from '../src/viewer/url.ts';

/**
 * PETITES COPIES DES IMAGES (vignettes, pastilles des points, fiches), pour tous les projets.
 * Une pastille de 60 pixels n'a pas à charger une image de 1 300 ou 6 000 pixels : décodée,
 * elle pèse des dizaines de Mo sur un téléphone.
 *
 * Les originaux (public/projects/<projet>/media/) ne sont jamais modifiés :
 * - à la construction du site, les copies sont écrites dans dist/ seulement ;
 * - en local, elles sont faites à la première demande (cache : node_modules/.cache/).
 * Adresse : media/mini/<taille>/<nom d'origine>.webp (voir `mini` dans src/viewer/url.ts).
 */
const root = fileURLToPath(new URL('../', import.meta.url));
const IMAGE = /\.(webp|jpe?g|png|avif)$/i;

async function shrink(file: string, size: MiniSize): Promise<Buffer> {
  const { width, height, fit } = MINI_SIZES[size];
  return sharp(await readFile(file))
    .rotate()
    .resize({ width, height, fit, withoutEnlargement: true })
    .webp({ quality: size === 'fiche' ? 88 : 80 })
    .toBuffer();
}

/** Images d'un projet citées dans son contenu ou sa structure (les autres ne servent pas en ligne). */
async function used(slug: string): Promise<string[]> {
  const text = (await Promise.all(['content.json', 'scene.json'].map((f) => readFile(join(root, 'projects', slug, f), 'utf8').catch(() => '')))).join('\n');
  const dir = join(root, 'public/projects', slug, 'media');
  const files = await readdir(dir).catch(() => [] as string[]);
  return files.filter((f) => IMAGE.test(f) && (text.includes(`/media/${f}`) || text.includes(`/media/${encodeURIComponent(f)}`)));
}

export default function miniImages(): AstroIntegration {
  return {
    name: 'mini-images',
    hooks: {
      'astro:server:setup': ({ server }) => {
        const cache = join(root, 'node_modules/.cache/pv-mini');
        server.middlewares.use(async (req, res, next) => {
          const p = parseMini((req.url ?? '').split('?')[0]);
          if (!p) return next();
          try {
            const file = join(root, 'public/projects', p.slug, 'media', p.file);
            const st = await stat(file);
            const key = createHash('sha1').update(`${file}|${st.mtimeMs}|${st.size}|${p.size}|${JSON.stringify(MINI_SIZES[p.size])}`).digest('hex');
            const kept = join(cache, `${key}.webp`);
            let data: Uint8Array | null = await readFile(kept).catch(() => null);
            if (!data) {
              data = await shrink(file, p.size);
              await mkdir(cache, { recursive: true });
              await writeFile(kept, data);
            }
            res.setHeader('content-type', 'image/webp');
            res.setHeader('cache-control', 'no-cache');
            res.end(data);
          } catch {
            // Image absente ou illisible : le site reprend l'originale.
            res.statusCode = 404;
            res.end();
          }
        });
      },
      'astro:build:done': async ({ dir, logger }) => {
        const dist = fileURLToPath(dir);
        const jobs: { file: string; out: string; size: MiniSize }[] = [];
        for (const slug of await readdir(join(root, 'projects')).catch(() => [] as string[]))
          for (const f of await used(slug))
            for (const size of Object.keys(MINI_SIZES) as MiniSize[])
              jobs.push({ file: join(root, 'public/projects', slug, 'media', f), out: join(dist, 'projects', slug, 'media/mini', size, `${f}.webp`), size });
        let bytes = 0;
        let failed = 0;
        let next = 0;
        const total = jobs.length;
        const worker = async () => {
          while (next < total) {
            const j = jobs[next++];
            try {
              const data = await shrink(j.file, j.size);
              await mkdir(dirname(j.out), { recursive: true });
              await writeFile(j.out, data);
              bytes += data.length;
            } catch (err) {
              failed++;
              logger.warn(`${j.file} : ${err instanceof Error ? err.message : String(err)}`);
            }
          }
        };
        await Promise.all([worker(), worker(), worker(), worker()]);
        logger.info(`${total - failed} petites images (${(bytes / 1e6).toFixed(1)} Mo)${failed ? `, ${failed} illisibles (l’originale sera affichée)` : ''}`);
      },
    },
  };
}
