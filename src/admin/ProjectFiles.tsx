import { useCallback, useEffect, useState } from 'react';
import { Icon } from './icons';
import { activeProject } from './project';
import { useStructure } from './structureStore';
import { Button } from './tourFields';

const API = '/__admin/project-files';

interface Entry {
  path: string;
  kind: 'file' | 'dir';
  bytes: number;
  files: number;
  usedBy: string[];
  source: boolean;
}
interface Listing {
  entries: Entry[];
  trash: { bytes: number; files: number; items: number };
}

const size = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(2).replace('.', ',')} Go` : b >= 1e6 ? `${Math.round(b / 1e6)} Mo` : `${Math.max(1, Math.round(b / 1e3))} ko`);

/**
 * Mode suppression de l'outliner : fichiers 3D du projet (models/) avec leur taille et
 * l'objet qui les utilise. Un fichier ou dossier inutilisé va à la corbeille du projet
 * (projects/<projet>/.corbeille/ : hors du site publié et de Git, récupérable) ; la
 * corbeille se vide ensuite (définitif). Confirmation en deux clics.
 */
export function ProjectFiles() {
  const slug = activeProject().slug;
  const { state, dirty } = useStructure();
  const [list, setList] = useState<Listing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Entrée (ou « corbeille ») en attente de confirmation. */
  const [confirm, setConfirm] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`${API}?project=${encodeURIComponent(slug)}`);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? r.statusText);
      setList(j);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [slug]);
  useEffect(() => {
    load();
  }, [load]);
  // Liste rafraîchie après un enregistrement de la structure (usage des fichiers).
  useEffect(() => {
    if (!dirty) load();
  }, [dirty, load]);

  const post = async (action: string, body?: unknown) => {
    setBusy(true);
    try {
      const r = await fetch(`${API}?project=${encodeURIComponent(slug)}&action=${action}`, { method: 'POST', body: body ? JSON.stringify(body) : undefined });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? r.statusText);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setConfirm(null);
      setBusy(false);
      load();
    }
  };

  // Objets de la structure en cours (pas encore enregistrée) qui utilisent une entrée.
  const base = `/projects/${slug}/models/`;
  const pending = (p: string) => state.objects.filter((o) => 'file' in o && typeof o.file === 'string' && (o.file === base + p || o.file.startsWith(`${base}${p}/`))).map((o) => o.name || o.id);

  return (
    <div className="bo-field bo-files">
      <span className="bo-field__label">Fichiers 3D du projet</span>
      {!list && !error && <span className="bo-field__hint">Lecture des fichiers…</span>}
      {list && (
        <ul className="bo-files__list">
          {list.entries.map((e) => {
            const now = pending(e.path);
            const saved = e.usedBy;
            const locked = saved.length > 0;
            const asking = confirm === e.path;
            return (
              <li key={e.path} className={`bo-files__row${locked ? '' : ' is-free'}`}>
                <span className="bo-files__icon">{e.kind === 'dir' ? <Icon.layout size={14} /> : <Icon.box size={14} />}</span>
                <span className="bo-files__main">
                  <span className="bo-files__name">{e.path}</span>
                  <span className="bo-field__hint">
                    {size(e.bytes)}
                    {e.kind === 'dir' ? ` · ${e.files} fichiers` : ''}
                    {e.source ? ' · source de conversion' : ''}
                    {' · '}
                    {now.length ? `utilisé par ${now.join(', ')}` : locked ? 'utilisé par la structure enregistrée : enregistrez d’abord' : 'inutilisé'}
                  </span>
                </span>
                {asking ? (
                  <span className="bo-files__confirm">
                    <Button variant="danger" disabled={busy} onClick={() => post('trash', { paths: [e.path] })}>
                      Confirmer
                    </Button>
                    <button type="button" className="bo-iconbtn" title="Annuler" aria-label="Annuler" onClick={() => setConfirm(null)}>
                      <Icon.close size={15} />
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="bo-iconbtn"
                    disabled={locked || busy}
                    title={locked ? 'Utilisé par un objet de la scène enregistrée' : 'Mettre à la corbeille du projet'}
                    aria-label={`Mettre ${e.path} à la corbeille`}
                    onClick={() => setConfirm(e.path)}
                  >
                    <Icon.trash size={15} />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <span className="bo-field__hint">
        Corbeille : dossier .corbeille du projet, hors du site publié et de GitHub ; un fichier s’y récupère à la main tant qu’elle n’est pas vidée.
        {dirty ? ' Structure modifiée : les fichiers d’un objet retiré se libèrent une fois la structure enregistrée.' : ''}
      </span>
      {list && list.trash.items > 0 && (
        <div className="bo-files__trash">
          <span>
            Corbeille : {size(list.trash.bytes)} ({list.trash.files} fichiers)
          </span>
          {confirm === '#corbeille' ? (
            <>
              <Button variant="danger" disabled={busy} onClick={() => post('empty')}>
                Effacer définitivement
              </Button>
              <button type="button" className="bo-iconbtn" title="Annuler" aria-label="Annuler" onClick={() => setConfirm(null)}>
                <Icon.close size={15} />
              </button>
            </>
          ) : (
            <Button icon={<Icon.trash size={15} />} disabled={busy} onClick={() => setConfirm('#corbeille')}>
              Vider la corbeille
            </Button>
          )}
        </div>
      )}
      {error && <p className="bo-warn">{error}</p>}
    </div>
  );
}
