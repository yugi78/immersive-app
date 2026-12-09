import { useCallback, useEffect, useRef, useState } from 'react';
import { NORMAL_MODES } from '../../integrations/normals';
import { DEFAULT_TILER, type TileTextureMode, type TilerEvent, type TilerOptions, type TilerSummary } from '../../integrations/scan-tiler/options';
import { activeProject } from './project';
import { Icon } from './icons';
import { Button } from './tourFields';

/**
 * Tuilage du scan — back-office LOCAL uniquement. Les réglages sont envoyés au serveur de
 * dev, qui lance le calcul dans un processus Node séparé (tous les cœurs) ; la progression
 * est suivie ici, puis l'aperçu des UV de chaque tuile permet de vérifier le rangement
 * avant de faire utiliser le résultat par la scène.
 */
const KEY = 'pv-scan-tiler';
const API = '/__admin/scan-tiler';
const load = (): TilerOptions => {
  try {
    return { ...DEFAULT_TILER, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  } catch {
    return DEFAULT_TILER;
  }
};
const MODES: { id: TileTextureMode; name: string; hint: string; q: { min: number; max: number; def: number; label: string } }[] = [
  { id: 'etc1s', name: 'KTX2 ETC1S', hint: 'Le plus léger en poids et en mémoire graphique ; lisse un peu les détails fins.', q: { min: 1, max: 255, def: 192, label: 'Qualité ETC1S (1–255)' } },
  { id: 'uastc', name: 'KTX2 UASTC', hint: 'Très fidèle, reste compressé en mémoire graphique ; fichiers plus lourds.', q: { min: 0, max: 3, def: 2, label: 'Qualité UASTC (0–3)' } },
  { id: 'webp', name: 'WebP', hint: 'Léger à télécharger, net ; décompressé en mémoire graphique (4 o/px).', q: { min: 40, max: 100, def: 90, label: 'Qualité WebP' } },
  { id: 'jpeg', name: 'JPEG', hint: 'Compatible partout ; décompressé en mémoire graphique (4 o/px).', q: { min: 40, max: 100, def: 90, label: 'Qualité JPEG' } },
];
const num = (v: number, d = 1) => v.toLocaleString('fr-FR', { maximumFractionDigits: d });
const mo = (n: number) => `${num(n / 1e6)} Mo`;
const pct = (v: number) => `${Math.round(v * 100)} %`;

interface Output {
  name: string;
  summary: TilerSummary | null;
  date: number;
  tiles: number;
}
interface Status {
  job: { running: boolean; started: number; count: number } | null;
  events: TilerEvent[];
  sources: { file: string; mb: number; raw: boolean }[];
  outputs: Output[];
  tiled: { id: string; name: string; manifest?: string }[];
}
interface TileInfo {
  id: string;
  width: number;
  height: number;
  fill: number;
  islands: number;
  triangles: number;
  bytes?: number;
}

export function ScanTiler({ dirty }: { dirty: boolean }) {
  const slug = activeProject().slug;
  const [open, setOpen] = useState(false);
  const [o, setO] = useState<TilerOptions>(load);
  const [status, setStatus] = useState<Status | null>(null);
  const [events, setEvents] = useState<TilerEvent[]>([]);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<string | null>(null);
  const count = useRef(0);
  const set = (patch: Partial<TilerOptions>) =>
    setO((v) => {
      const next = { ...v, ...patch };
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        // préférence non conservée
      }
      return next;
    });

  const poll = useCallback(async () => {
    const res = await fetch(`${API}?project=${encodeURIComponent(slug)}&since=${count.current}`);
    const s = (await res.json()) as Status & { error?: string };
    if (!res.ok) throw new Error(s.error ?? `HTTP ${res.status}`);
    if (s.job && s.job.count < count.current) {
      // Nouveau calcul (ou serveur relancé) : on repart de zéro.
      count.current = 0;
      return poll();
    }
    count.current += s.events.length;
    if (s.events.length) setEvents((e) => [...e, ...s.events]);
    setStatus(s);
    return s;
  }, [slug]);

  // Ouverture : état actuel (un calcul lancé avant un rechargement continue d'être suivi).
  useEffect(() => {
    if (!open) return;
    count.current = 0;
    setEvents([]);
    poll().catch((err) => setError(String(err)));
  }, [open, poll]);
  useEffect(() => {
    if (!status?.job?.running) return;
    const t = setInterval(() => poll().catch(() => {}), 700);
    return () => clearInterval(t);
  }, [status?.job?.running, poll]);

  async function post(action: string, body: unknown = {}) {
    const res = await fetch(`${API}?project=${encodeURIComponent(slug)}&action=${action}`, { method: 'POST', body: JSON.stringify(body) });
    const out = await res.json().catch(() => ({ error: 'Réponse invalide (serveur de dev à relancer ?)' }));
    if (!res.ok) throw new Error(out.error ?? `HTTP ${res.status}`);
    return out;
  }
  async function start() {
    setError('');
    try {
      await post('start', { ...o, levels });
      count.current = 0;
      setEvents([]);
      await poll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }
  // Envoi d'un scan dans models/src/, tel quel (aucune optimisation, aucun objet ajouté à la
  // scène) : XMLHttpRequest pour suivre la progression d'un fichier de plusieurs centaines de Mo.
  const fileInput = useRef<HTMLInputElement>(null);
  const [upload, setUpload] = useState<number | null>(null);
  function send(file: File) {
    setError('');
    setUpload(0);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API}?project=${encodeURIComponent(slug)}&action=upload&name=${encodeURIComponent(file.name)}`);
    xhr.upload.onprogress = (e) => e.lengthComputable && setUpload(e.loaded / e.total);
    xhr.onload = () => {
      setUpload(null);
      let out: { file?: string; error?: string } = {};
      try {
        out = JSON.parse(xhr.responseText);
      } catch {
        out = { error: xhr.status === 408 ? 'Envoi trop long : le serveur a coupé la requête (serveur de dev à relancer)' : `Réponse invalide du serveur (HTTP ${xhr.status})` };
      }
      if (xhr.status !== 200 || !out.file) return setError(out.error ?? `HTTP ${xhr.status}`);
      set({ source: out.file });
      poll().catch(() => {});
    };
    xhr.onerror = () => {
      setUpload(null);
      setError('Envoi interrompu');
    };
    xhr.send(file);
  }

  async function use(output: string) {
    setError('');
    try {
      await post('use', { output, object: status?.tiled[0]?.id });
      // scene.json a changé : l'aperçu est rechargé.
      location.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const running = !!status?.job?.running;
  const progress = [...events].reverse().find((e): e is Extract<TilerEvent, { type: 'progress' }> => e.type === 'progress');
  const step = [...events].reverse().find((e): e is Extract<TilerEvent, { type: 'step' }> => e.type === 'step');
  const done = events.find((e): e is Extract<TilerEvent, { type: 'done' }> => e.type === 'done');
  const failed = events.find((e): e is Extract<TilerEvent, { type: 'error' }> => e.type === 'error');
  const logs = events.filter((e): e is Extract<TilerEvent, { type: 'log' }> => e.type === 'log');
  const tilesDone = events.filter((e): e is Extract<TilerEvent, { type: 'tile' }> => e.type === 'tile');
  const mode = MODES.find((m) => m.id === o.textures) ?? MODES[0];
  const currentManifest = status?.tiled[0]?.manifest ?? '';
  const isCurrent = (name: string) => currentManifest.endsWith(`/models/${name}/manifest.json`);
  // Niveaux proposés : de largeur/16 à la largeur.
  const levelChoices = [16, 8, 4, 2, 1].map((d) => o.width / d);
  const levels = [...new Set([...o.levels.filter((l) => levelChoices.includes(l)), o.width])].sort((a, b) => a - b);
  const sources = status?.sources ?? [];

  return (
    <div className="bo-import bo-tiler">
      {!open ? (
        <Button variant="dashed" icon={<Icon.frame size={15} />} onClick={() => setOpen(true)}>
          Tuilage du scan (niveaux de texture)
        </Button>
      ) : (
        <div className="bo-import__form">
          <div className="bo-scn__sechead">
            <b>Tuilage du scan</b>
            <small>
              En local uniquement. Découpe le scan en tuiles, range les îlots UV sans perte (1 px source = 1 px tuile) dans des textures de largeur fixe et de hauteur
              ajustée au contenu, puis produit les niveaux chargés selon la distance.
            </small>
          </div>
          {dirty && <p className="bo-warn">Enregistrez d’abord la structure : « Utiliser dans la scène » recharge l’aperçu.</p>}

          {(status?.outputs.length ?? 0) > 0 && (
            <>
              <div className="bo-scn__sub">
                <b>Tuilages existants</b>
              </div>
              <ul className="bo-tiler__outs">
                {status!.outputs.map((out) => (
                  <li key={out.name} className={isCurrent(out.name) ? 'is-current' : ''}>
                    <span>
                      <b>{out.name}</b>
                      {isCurrent(out.name) && <em> · utilisé par la scène</em>}
                      <small>
                        {out.tiles} tuiles
                        {out.summary ? ` · remplissage ${pct(out.summary.fill)} · ${num(out.summary.megapixels)} Mpx · ${mo(out.summary.bytes)} · ${out.summary.textures.toUpperCase()} ${out.summary.levels.join('/')}` : ' · ancien format'}
                      </small>
                    </span>
                    <span className="bo-tiler__acts">
                      {out.summary && (
                        <Button variant="ghost" onClick={() => setPreview(out.name)}>
                          Aperçu des UV
                        </Button>
                      )}
                      {!isCurrent(out.name) && (
                        <Button variant="ghost" disabled={dirty || running} onClick={() => use(out.name)}>
                          Utiliser
                        </Button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}

          <div className="bo-scn__sub">
            <b>Source et sortie</b>
          </div>
          <label className="bo-cut__row">
            <span>Scan source</span>
            <select className="bo-input" value={o.source} onChange={(e) => set({ source: e.currentTarget.value })}>
              {!sources.some((s) => s.file === o.source) && <option value={o.source}>{o.source}</option>}
              {[true, false].map((raw) =>
                sources.some((s) => s.raw === raw) ? (
                  <optgroup key={String(raw)} label={raw ? 'Fichiers d’origine (models/src, non optimisés)' : 'Modèles du projet (models/, déjà optimisés)'}>
                    {sources
                      .filter((s) => s.raw === raw)
                      .map((s) => (
                        <option key={s.file} value={s.file}>
                          {s.file.replace(/^src\//, '')} · {s.mb} Mo
                        </option>
                      ))}
                  </optgroup>
                ) : null,
              )}
            </select>
          </label>
          <div className="bo-cut__row">
            <span>Ou envoyer un scan (.glb, gardé tel quel dans models/src, hors Git)</span>
            <input
              ref={fileInput}
              type="file"
              accept=".glb"
              hidden
              onChange={(e) => {
                const f = e.currentTarget.files?.[0];
                e.currentTarget.value = '';
                if (f) send(f);
              }}
            />
            <Button disabled={upload !== null || running} onClick={() => fileInput.current?.click()}>
              {upload === null ? 'Choisir un .glb' : `Envoi… ${Math.round(upload * 100)} %`}
            </Button>
          </div>
          {!sources.find((s) => s.file === o.source)?.raw && (
            <small className="bo-scn__hint">
              Ce fichier a déjà été optimisé à l’import (géométrie quantifiée, textures recompressées) : le tuilage le recompresse une seconde fois. Préférez le fichier d’origine.
            </small>
          )}
          <label className="bo-cut__row">
            <span>Dossier de sortie (vidé puis rempli)</span>
            <input className="bo-input" value={o.output} onChange={(e) => set({ output: e.currentTarget.value.toLowerCase().replace(/[^a-z0-9_-]/g, '') })} />
          </label>
          {isCurrent(o.output) && <p className="bo-warn">Ce dossier est utilisé par la scène : le calcul le remplace pendant qu’il tourne. Préférez un autre nom puis « Utiliser ».</p>}
          <label className="bo-cut__row">
            <span>Atlas de travail</span>
            <select className="bo-input" value={o.downscale} onChange={(e) => set({ downscale: Number(e.currentTarget.value) })}>
              <option value={1}>Taille d’origine</option>
              <option value={2}>Moitié (conseillé pour un atlas 16K)</option>
              <option value={4}>Quart</option>
            </select>
          </label>

          <div className="bo-scn__sub">
            <b>Découpage et rangement</b>
          </div>
          <label className="bo-field">
            <span className="bo-field__label">
              Nombre de tuiles : <b>{o.tiles}</b> · plus de tuiles : chargement plus fin, plus de fichiers
            </span>
            <input type="range" min={4} max={240} step={1} value={o.tiles} onChange={(e) => set({ tiles: Number(e.currentTarget.value) })} />
          </label>
          <label className="bo-field">
            <span className="bo-field__label">
              Marge entre îlots : <b>{o.margin} px</b> · protège des débordements de couleur aux niveaux réduits
            </span>
            <input type="range" min={0} max={16} step={1} value={o.margin} onChange={(e) => set({ margin: Number(e.currentTarget.value) })} />
          </label>
          <label className="bo-cut__row">
            <span>Précision du rangement</span>
            <select className="bo-input" value={o.cell} onChange={(e) => set({ cell: Number(e.currentTarget.value) })}>
              <option value={1}>1 px (le plus serré, lent)</option>
              <option value={2}>2 px (conseillé)</option>
              <option value={4}>4 px (rapide)</option>
            </select>
          </label>
          <label className="bo-cut__row">
            <span>Tourner les îlots (quarts de tour)</span>
            <input type="checkbox" checked={o.rotate} onChange={(e) => set({ rotate: e.currentTarget.checked })} />
          </label>

          <div className="bo-scn__sub">
            <b>Textures</b>
          </div>
          <label className="bo-cut__row">
            <span>Largeur des tuiles (hauteur ajustée)</span>
            <select
              className="bo-input"
              value={o.width}
              onChange={(e) => {
                const w = Number(e.currentTarget.value);
                set({ width: w, levels: [w / 8, w] });
              }}
            >
              {[1024, 2048, 4096].map((w) => (
                <option key={w} value={w}>
                  {w} px
                </option>
              ))}
            </select>
          </label>
          <div className="bo-field">
            <span className="bo-field__label">Niveaux produits (le plus petit est chargé au départ, le plus grand est toujours produit)</span>
            <div className="bo-seg bo-seg--block">
              {levelChoices.map((l) => (
                <button
                  key={l}
                  type="button"
                  className={levels.includes(l) ? 'is-on' : ''}
                  disabled={l === o.width}
                  onClick={() => set({ levels: levels.includes(l) ? levels.filter((x) => x !== l) : [...levels, l] })}
                >
                  {l}
                </button>
              ))}
            </div>
          </div>
          <div className="bo-seg bo-seg--block" role="radiogroup">
            {MODES.map((m) => (
              <button key={m.id} type="button" role="radio" aria-checked={o.textures === m.id} className={o.textures === m.id ? 'is-on' : ''} onClick={() => set({ textures: m.id, quality: m.q.def })}>
                {m.name}
              </button>
            ))}
          </div>
          <small className="bo-scn__hint">{mode.hint}</small>
          <label className="bo-field">
            <span className="bo-field__label">
              {mode.q.label} : <b>{o.quality}</b>
            </span>
            <input type="range" min={mode.q.min} max={mode.q.max} step={1} value={Math.min(Math.max(o.quality, mode.q.min), mode.q.max)} onChange={(e) => set({ quality: Number(e.currentTarget.value) })} />
          </label>
          {o.textures === 'etc1s' && (
            <label className="bo-field">
              <span className="bo-field__label">
                Effort de compression (0–6) : <b>{o.effort}</b>
              </span>
              <input type="range" min={0} max={6} step={1} value={o.effort} onChange={(e) => set({ effort: Number(e.currentTarget.value) })} />
            </label>
          )}
          <label className="bo-cut__row">
            <span>Géométrie compressée (meshopt)</span>
            <input type="checkbox" checked={o.meshopt} onChange={(e) => set({ meshopt: e.currentTarget.checked })} />
          </label>
          <label className="bo-field">
            <span className="bo-field__label">Normales (éclairage)</span>
            <select className="bo-input" value={o.normals} onChange={(e) => set({ normals: e.currentTarget.value as TilerOptions['normals'] })}>
              {NORMAL_MODES.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
          <small className="bo-scn__hint">
            {NORMAL_MODES.find((m) => m.id === o.normals)?.hint}
            {o.normals === 'smooth' || o.normals === 'angle' ? ' Calculées sur le scan entier : pas de couture entre les tuiles.' : ''}
          </small>
          {o.normals === 'angle' && (
            <label className="bo-field">
              <span className="bo-field__label">
                Seuil des arêtes vives : <b>{o.normalAngle}°</b>
              </span>
              <input type="range" min={10} max={90} step={5} value={o.normalAngle} onChange={(e) => set({ normalAngle: Number(e.currentTarget.value) })} />
            </label>
          )}
          <label className="bo-cut__row">
            <span>Calculs en parallèle</span>
            <select className="bo-input" value={o.jobs} onChange={(e) => set({ jobs: Number(e.currentTarget.value) })}>
              <option value={0}>Tous les cœurs</option>
              {[1, 2, 4, 6, 8, 12, 16].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>

          {(running || events.length > 0) && (
            <div className="bo-tiler__run">
              <b>{running ? (step?.label ?? 'Démarrage…') : done ? `Terminé en ${num(done.seconds / 60)} min` : failed ? 'Échec' : 'Arrêté'}</b>
              {progress && (
                <div className="bo-tiler__bar">
                  <i style={{ width: `${(progress.done / progress.total) * 100}%` }} />
                  <span>
                    {progress.done} / {progress.total} tuiles
                  </span>
                </div>
              )}
              {logs.slice(-3).map((l, i) => (
                <small key={i}>{l.message}</small>
              ))}
              {tilesDone.length > 0 && !done && (
                <small>
                  Dernière : {tilesDone.at(-1)!.id} · {tilesDone.at(-1)!.width}×{tilesDone.at(-1)!.height} · remplissage {pct(tilesDone.at(-1)!.fill)}
                </small>
              )}
              {done && (
                <small>
                  {done.summary.tiles} tuiles · remplissage moyen <b>{pct(done.summary.fill)}</b> · {num(done.summary.megapixels)} Mpx · {mo(done.summary.bytes)}
                </small>
              )}
              {failed && <p className="bo-warn">{failed.message}</p>}
            </div>
          )}

          {error && <p className="bo-warn">{error}</p>}
          <div className="bo-scn__bar">
            {running ? (
              <Button variant="ghost" icon={<Icon.close size={15} />} onClick={() => post('cancel').then(poll)}>
                Arrêter le calcul
              </Button>
            ) : (
              <Button variant="primary" icon={<Icon.frame size={15} />} disabled={!o.output} onClick={start}>
                Lancer le tuilage
              </Button>
            )}
            {done && !running && (
              <>
                <Button variant="ghost" onClick={() => setPreview(o.output)}>
                  Aperçu des UV
                </Button>
                {!isCurrent(o.output) && (
                  <Button variant="ghost" disabled={dirty} onClick={() => use(o.output)}>
                    Utiliser dans la scène
                  </Button>
                )}
              </>
            )}
            <Button variant="ghost" disabled={running} onClick={() => setOpen(false)}>
              Fermer
            </Button>
          </div>
        </div>
      )}
      {preview && <UvPreview slug={slug} output={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}

/** Aperçu des UV : toutes les tuiles (texture + contours des îlots), et une tuile en grand. */
function UvPreview({ slug, output, onClose }: { slug: string; output: string; onClose: () => void }) {
  const base = `/projects/${slug}/models/${output}/`;
  const [data, setData] = useState<{ tiles: TileInfo[]; summary?: TilerSummary; version: string } | null>(null);
  const [sel, setSel] = useState<TileInfo | null>(null);
  const [sort, setSort] = useState<'id' | 'fill'>('id');
  const [error, setError] = useState('');
  useEffect(() => {
    fetch(`${base}manifest.json`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((m: { tiles: TileInfo[]; summary?: TilerSummary }) => setData({ ...m, version: String(Date.now()) }))
      .catch(() => setError('Manifeste illisible'));
  }, [base]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && (sel ? setSel(null) : onClose());
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [sel, onClose]);
  const tiles = data ? [...data.tiles].sort((a, b) => (sort === 'fill' ? a.fill - b.fill : a.id.localeCompare(b.id))) : [];
  const img = (t: TileInfo) => `${base}_apercu/${t.id}.jpg?v=${data?.version}`;
  return (
    <div className="bo-uv" role="dialog" aria-label="Aperçu des UV">
      <header className="bo-uv__head">
        <b>Aperçu des UV · {output}</b>
        <Button variant="ghost" icon={<Icon.close size={15} />} onClick={onClose}>
          Fermer
        </Button>
        <div className="bo-uv__meta">
          {data?.summary && (
            <span>
              {data.summary.tiles} tuiles · remplissage moyen {pct(data.summary.fill)} · {num(data.summary.megapixels)} Mpx · {mo(data.summary.bytes)}
            </span>
          )}
          <span className="bo-seg">
            <button type="button" className={sort === 'id' ? 'is-on' : ''} onClick={() => setSort('id')}>
              Ordre
            </button>
            <button type="button" className={sort === 'fill' ? 'is-on' : ''} onClick={() => setSort('fill')}>
              Moins remplies d’abord
            </button>
          </span>
        </div>
      </header>
      {error && <p className="bo-warn">{error}</p>}
      {sel ? (
        <div className="bo-uv__one">
          <img src={img(sel)} alt={`UV de la tuile ${sel.id}`} />
          <p>
            <b>{sel.id}</b> · {sel.width}×{sel.height} px · remplissage {pct(sel.fill)} · {sel.islands} îlots · {sel.triangles} triangles
          </p>
          <Button variant="ghost" onClick={() => setSel(null)}>
            Retour à toutes les tuiles
          </Button>
        </div>
      ) : (
        <ul className="bo-uv__grid">
          {tiles.map((t) => (
            <li key={t.id}>
              <button type="button" onClick={() => setSel(t)} title={`${t.id} · ${t.width}×${t.height} · ${t.islands} îlots`}>
                <img src={img(t)} alt="" loading="lazy" style={{ aspectRatio: `${t.width} / ${t.height}` }} />
                <span>
                  {t.id} · {t.width}×{t.height} · <b>{pct(t.fill)}</b>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
