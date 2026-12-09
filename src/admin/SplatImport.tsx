import { useCallback, useEffect, useRef, useState } from 'react';
import { SPLAT_PRESETS, type SplatImportOptions, type SplatPreset } from '../../integrations/splat-import-options';
import { activeProject } from './project';
import { Icon } from './icons';
import { Button } from './tourFields';

/**
 * Import de nuages de splats — back-office LOCAL uniquement. Le fichier (.ply, .spz…) est
 * envoyé tel quel dans models/src/ (hors Git), puis l'outil build-lod de Spark le convertit
 * en .rad à niveaux de détail découpé en morceaux (.radc) : seuls les morceaux utiles à la
 * vue sont téléchargés. Le résultat est ajouté à la scène comme objet « splat ».
 */
const KEY = 'pv-splat-import';
const API = '/__admin/splat-import';
type Form = Omit<SplatImportOptions, 'source'> & { source: string };
const DEFAULT: Form = { source: '', name: '', objectName: '', replace: '', preset: 'mobile', method: 'quality', skipValidate: false };
const load = (): Form => {
  try {
    return { ...DEFAULT, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  } catch {
    return DEFAULT;
  }
};
const num = (v: number, d = 1) => v.toLocaleString('fr-FR', { maximumFractionDigits: d });

type Ev = { type: 'log'; message: string } | { type: 'error'; message: string } | { type: 'done'; id: string; file: string; chunks: number; mb: number | null; splats: number | null; seconds: number; warnings: string[] };
interface Status {
  tool: boolean;
  job: { running: boolean; started: number; count: number } | null;
  events: Ev[];
  sources: { file: string; mb: number }[];
  outputs: { name: string; rad: string; chunks: number; mb: number; splats: number | null; date: number }[];
  splats: { id: string; name: string; file?: string }[];
}

export function SplatImport({ dirty }: { dirty: boolean }) {
  const slug = activeProject().slug;
  const [open, setOpen] = useState(false);
  const [o, setO] = useState<Form>(load);
  const [status, setStatus] = useState<Status | null>(null);
  const [events, setEvents] = useState<Ev[]>([]);
  const [error, setError] = useState('');
  const count = useRef(0);
  const set = (patch: Partial<Form>) =>
    setO((v) => {
      const next = { ...v, ...patch };
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        // préférence non conservée
      }
      return next;
    });

  const poll = useCallback(async (): Promise<Status> => {
    const res = await fetch(`${API}?project=${encodeURIComponent(slug)}&since=${count.current}`);
    const s = (await res.json()) as Status & { error?: string };
    if (!res.ok) throw new Error(s.error ?? `HTTP ${res.status}`);
    if (s.job && s.job.count < count.current) {
      count.current = 0;
      setEvents([]);
      return poll();
    }
    count.current += s.events.length;
    if (s.events.length) setEvents((e) => [...e, ...s.events]);
    setStatus(s);
    return s;
  }, [slug]);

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
      await post('start', { ...o, replace: o.replace || undefined });
      count.current = 0;
      setEvents([]);
      await poll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  // Envoi d'un nuage dans models/src/ (XMLHttpRequest : progression d'un fichier de plusieurs Go).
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
      set({ source: out.file, name: '' });
      poll().catch(() => {});
    };
    xhr.onerror = () => {
      setUpload(null);
      setError('Envoi interrompu');
    };
    xhr.send(file);
  }

  const running = !!status?.job?.running;
  const done = events.find((e): e is Extract<Ev, { type: 'done' }> => e.type === 'done');
  const failed = events.find((e): e is Extract<Ev, { type: 'error' }> => e.type === 'error');
  const logs = events.filter((e) => e.type === 'log');
  const sources = status?.sources ?? [];
  const splats = status?.splats ?? [];
  const autoName = o.source.replace(/^src\//, '').replace(/\.(compressed\.)?(ply|spz|splat|ksplat|sog)$/i, '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
  const outName = o.name || autoName;
  const usedBy = (name: string) => splats.filter((s) => s.file?.includes(`/models/${name}/`));
  const elapsed = status?.job ? Math.round((Date.now() - status.job.started) / 1000) : 0;

  return (
    <div className="bo-import bo-tiler">
      {!open ? (
        <Button variant="dashed" icon={<Icon.splat size={15} />} onClick={() => setOpen(true)}>
          Import de nuage de splats (.rad optimisé)
        </Button>
      ) : (
        <div className="bo-import__form">
          <div className="bo-scn__sechead">
            <b>Import de nuage de splats</b>
            <small>
              En local uniquement. Convertit un nuage (.ply, .spz, .splat, .ksplat, .sog) en .rad à niveaux de détail découpé en morceaux : le visiteur ne télécharge que les
              morceaux utiles à sa vue, au niveau de détail adapté à son appareil.
            </small>
          </div>
          {status && !status.tool && (
            <p className="bo-warn">
              Outil build-lod introuvable : compilez-le depuis le dépôt de Spark (rust/build-lod) et placez build-lod.exe dans tools/ à la racine du projet, ou indiquez son chemin
              dans la variable PV_BUILD_LOD.
            </p>
          )}
          {dirty && <p className="bo-warn">Enregistrez d’abord la structure : l’import modifie la scène puis recharge l’aperçu.</p>}

          {(status?.outputs.length ?? 0) > 0 && (
            <>
              <div className="bo-scn__sub">
                <b>Nuages convertis</b>
              </div>
              <ul className="bo-tiler__outs">
                {status!.outputs.map((out) => {
                  const users = usedBy(out.name);
                  return (
                    <li key={out.name} className={users.length ? 'is-current' : ''}>
                      <span>
                        <b>{out.name}</b>
                        {users.length > 0 && <em> · utilisé par {users.map((u) => u.name).join(', ')}</em>}
                        <small>
                          {out.splats ? `${num(out.splats / 1e6, 2)} M splats · ` : ''}
                          {out.chunks} morceaux · {num(out.mb)} Mo
                        </small>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </>
          )}

          <div className="bo-scn__sub">
            <b>Source</b>
          </div>
          <label className="bo-cut__row">
            <span>Nuage source (models/src)</span>
            <select className="bo-input" value={o.source} onChange={(e) => set({ source: e.currentTarget.value, name: '' })}>
              {!o.source && <option value="">— choisir —</option>}
              {o.source && !sources.some((s) => s.file === o.source) && <option value={o.source}>{o.source} (introuvable)</option>}
              {sources.map((s) => (
                <option key={s.file} value={s.file}>
                  {s.file.replace(/^src\//, '')} · {num(s.mb)} Mo
                </option>
              ))}
            </select>
          </label>
          <div className="bo-cut__row">
            <span>Ou envoyer un nuage (gardé tel quel dans models/src, hors Git)</span>
            <input
              ref={fileInput}
              type="file"
              accept=".ply,.spz,.splat,.ksplat,.sog"
              hidden
              onChange={(e) => {
                const f = e.currentTarget.files?.[0];
                e.currentTarget.value = '';
                if (f) send(f);
              }}
            />
            <Button disabled={upload !== null || running} onClick={() => fileInput.current?.click()}>
              {upload === null ? 'Choisir un fichier' : `Envoi… ${Math.round(upload * 100)} %`}
            </Button>
          </div>

          <div className="bo-scn__sub">
            <b>Sortie</b>
          </div>
          <label className="bo-cut__row">
            <span>Dossier (models/…, vidé puis rempli)</span>
            <input className="bo-input" placeholder={autoName} value={o.name} onChange={(e) => set({ name: e.currentTarget.value.toLowerCase().replace(/[^a-z0-9_-]/g, '') })} />
          </label>
          {usedBy(outName).length > 0 && <p className="bo-warn">Ce dossier est utilisé par la scène : la conversion le remplace.</p>}
          <label className="bo-cut__row">
            <span>Dans la scène</span>
            <select className="bo-input" value={o.replace} onChange={(e) => set({ replace: e.currentTarget.value })}>
              <option value="">Ajouter un nouvel objet</option>
              {splats.map((s) => (
                <option key={s.id} value={s.id}>
                  Remplacer le fichier de « {s.name} »
                </option>
              ))}
            </select>
          </label>
          {!o.replace && (
            <label className="bo-cut__row">
              <span>Nom de l’objet</span>
              <input className="bo-input" placeholder={outName} value={o.objectName} onChange={(e) => set({ objectName: e.currentTarget.value })} />
            </label>
          )}

          <div className="bo-scn__sub">
            <b>Réglages</b>
          </div>
          <div className="bo-seg bo-seg--block" role="radiogroup">
            {(Object.keys(SPLAT_PRESETS) as SplatPreset[]).map((id) => (
              <button key={id} type="button" role="radio" aria-checked={o.preset === id} className={o.preset === id ? 'is-on' : ''} onClick={() => set({ preset: id })}>
                {SPLAT_PRESETS[id].name}
              </button>
            ))}
          </div>
          <small className="bo-scn__hint">{SPLAT_PRESETS[o.preset]?.hint}</small>
          <label className="bo-cut__row">
            <span>Arbre de détail</span>
            <select className="bo-input" value={o.method} onChange={(e) => set({ method: e.currentTarget.value as Form['method'] })}>
              <option value="quality">Qualité (recommandé, plus long)</option>
              <option value="quick">Rapide (essais)</option>
            </select>
          </label>
          <label className="bo-cut__row">
            <span>Ignorer les splats invalides</span>
            <input type="checkbox" checked={!!o.skipValidate} onChange={(e) => set({ skipValidate: e.currentTarget.checked })} />
          </label>

          {(running || events.length > 0) && (
            <div className="bo-tiler__run">
              <b>{running ? `Conversion en cours… ${Math.floor(elapsed / 60)} min ${elapsed % 60} s` : done ? `Terminé en ${num(done.seconds / 60)} min` : failed ? 'Échec' : 'Arrêté'}</b>
              {logs.slice(-4).map((l, i) => (
                <small key={i}>{l.message}</small>
              ))}
              {done && (
                <small>
                  Objet « {done.id} » · {done.splats ? `${num(done.splats / 1e6, 2)} M splats · ` : ''}
                  {done.chunks} morceaux · {done.mb !== null ? `${num(done.mb)} Mo` : ''}
                </small>
              )}
              {done?.warnings.map((w) => (
                <p key={w} className="bo-warn">
                  {w}
                </p>
              ))}
              {failed && <p className="bo-warn">{failed.message}</p>}
            </div>
          )}
          {error && <p className="bo-warn">{error}</p>}
          <div className="bo-scn__bar">
            {running ? (
              <Button variant="ghost" icon={<Icon.close size={15} />} onClick={() => post('cancel').then(poll)}>
                Arrêter la conversion
              </Button>
            ) : (
              <Button variant="primary" icon={<Icon.splat size={15} />} disabled={!o.source || !status?.tool || dirty} onClick={start}>
                Convertir et ajouter à la scène
              </Button>
            )}
            {done && !running && (
              <Button variant="ghost" onClick={() => location.reload()}>
                Recharger l’aperçu
              </Button>
            )}
            <Button variant="ghost" disabled={running} onClick={() => setOpen(false)}>
              Fermer
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
