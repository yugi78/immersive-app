import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SyncReport } from '../../integrations/works-sync/report';
import { FIELD_LABELS, SYNC_FIELDS, type SyncField, type SyncMapping } from '../../integrations/works-sync/types';
import { useContentDirty } from './draftState';
import { activeProject } from './project';
import { Icon } from './icons';
import { Button } from './tourFields';

/**
 * Synchronisation des œuvres — back-office LOCAL uniquement.
 *
 *   base du client (CSV aujourd'hui) ──synchro──▶ content.json (le projet) ──▶ site
 *
 * La source, la correspondance colonnes → champs, la simulation, l'application et les
 * rapports. Seuls le titre, l'auteur, la vignette et le contenu des fiches peuvent changer.
 */
const API = '/__admin/works-sync';
const REPORT_KEY = 'pv-works-sync-report';

interface Status {
  mapping: SyncMapping;
  mappingSaved: boolean;
  files: string[];
  source: { columns: string[]; rows: number; label: string } | { error: string };
  works: number;
  withId: number;
  reports: string[];
}

const short = (s: string, n = 160) => {
  const one = s
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return one.length > n ? `${one.slice(0, n)}…` : one || '(vide)';
};

export function WorksSync() {
  const slug = activeProject().slug;
  const dirty = useContentDirty();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [mapping, setMapping] = useState<SyncMapping | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [report, setReport] = useState<{ data: SyncReport; name?: string } | null>(() => {
    try {
      const r = sessionStorage.getItem(REPORT_KEY);
      if (r) sessionStorage.removeItem(REPORT_KEY);
      return r ? JSON.parse(r) : null;
    } catch {
      return null;
    }
  });
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const res = await fetch(`${API}?project=${encodeURIComponent(slug)}`);
    const s = (await res.json()) as Status & { error?: string };
    if (!res.ok) throw new Error(s.error ?? `HTTP ${res.status}`);
    setStatus(s);
    setMapping(s.mapping);
    return s;
  }, [slug]);
  useEffect(() => {
    if (open || report) load().catch((e) => setError(String(e instanceof Error ? e.message : e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    if (report) setOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function call<T>(label: string, query: string, body?: BodyInit): Promise<T | null> {
    setError('');
    setBusy(label);
    try {
      const res = await fetch(`${API}?project=${encodeURIComponent(slug)}&${query}`, { method: 'POST', body });
      const out = await res.json().catch(() => ({ error: 'Réponse invalide (serveur de dev à relancer ?)' }));
      if (!res.ok) throw new Error(out.error ?? `HTTP ${res.status}`);
      return out as T;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setBusy(null);
    }
  }

  const columns = status && 'columns' in status.source ? status.source.columns : [];
  const mappingChanged = useMemo(() => !!status && !!mapping && (JSON.stringify(mapping) !== JSON.stringify(status.mapping) || !status.mappingSaved), [mapping, status]);
  const setM = (patch: Partial<SyncMapping>) => setMapping((m) => (m ? { ...m, ...patch } : m));
  const setField = (f: SyncField, col: string) => setMapping((m) => (m ? { ...m, fields: { ...m.fields, [f]: col || undefined } } : m));

  async function saveMapping() {
    if (!mapping) return;
    const out = await call<{ mapping: SyncMapping }>('Enregistrement…', 'action=mapping', JSON.stringify(mapping));
    if (out) await load();
  }
  async function upload(f: File) {
    const out = await call<{ file: string }>(`Envoi de ${f.name}…`, `action=upload&name=${encodeURIComponent(f.name)}`, f);
    if (!out) return;
    const s = await load();
    // Le fichier déposé devient la source (correspondance à enregistrer).
    setMapping({ ...s.mapping, source: { ...s.mapping.source, file: out.file } });
  }
  async function exportBase() {
    const exists = status?.files.includes(mapping?.source.file ?? '');
    if (exists && !window.confirm(`Remplacer ${mapping?.source.file} par l’état actuel du projet ? Les modifications faites dans ce fichier seront perdues.`)) return;
    const out = await call<{ assigned: string[]; works: number; file: string }>('Création de la base…', `action=export${exists ? '&force' : ''}`);
    if (!out) return;
    // Identifiants attribués : content.json a changé, le back-office se recharge.
    if (out.assigned.length) return location.reload();
    await load();
  }
  async function sync(apply: boolean) {
    const out = await call<{ report: SyncReport; file: string }>(apply ? 'Synchronisation…' : 'Simulation…', `action=sync${apply ? '&apply' : ''}`);
    if (!out) return;
    if (out.report.applied) {
      // content.json a changé : rechargement, le rapport est gardé pour la suite.
      try {
        sessionStorage.setItem(REPORT_KEY, JSON.stringify({ data: out.report, name: out.file }));
      } catch {
        // tant pis
      }
      return location.reload();
    }
    setReport({ data: out.report, name: out.file });
    await load();
  }
  async function showReport(name: string) {
    setError('');
    const res = await fetch(`${API}?project=${encodeURIComponent(slug)}&report=${encodeURIComponent(name)}`);
    const out = await res.json();
    if (!res.ok) return setError(out.error ?? `HTTP ${res.status}`);
    setReport({ data: out, name });
  }

  const canApply = !!report && !report.data.applied && !report.data.blocked && report.data.updated.length > 0;

  return (
    <div className="bo-import bo-wsync">
      {!open ? (
        <Button variant="dashed" icon={<Icon.copy size={15} />} onClick={() => setOpen(true)}>
          Synchronisation des œuvres (base de données)
        </Button>
      ) : (
        <div className="bo-import__form">
          <div className="bo-scn__sechead">
            <b>Synchronisation des œuvres</b>
            <small>
              En local uniquement. Recopie depuis une base (fichier CSV aujourd’hui) le titre, l’auteur, la vignette et le contenu des fiches. La caméra, les points
              d’intérêt, l’ordre des œuvres et les pastilles ne sont jamais touchés. Tant que vous ne cliquez pas sur « Appliquer », rien ne change.
            </small>
          </div>

          {status && (
            <p className="bo-scn__hint">
              {status.withId} œuvre{status.withId > 1 ? 's' : ''} sur {status.works} relié{status.withId > 1 ? 'es' : 'e'} à la base (identifiant externe).
            </p>
          )}

          <div className="bo-scn__sub">
            <b>1. La base</b>
            <small>Le fichier qui fait foi pour les textes et les images des œuvres.</small>
          </div>
          <label className="bo-cut__row">
            <span>Type de source</span>
            <select className="bo-input" value="csv" onChange={() => {}}>
              <option value="csv">Fichier CSV</option>
              <option disabled>Google Sheets (bientôt)</option>
              <option disabled>API (bientôt)</option>
            </select>
          </label>
          <label className="bo-cut__row">
            <span>Fichier</span>
            <select className="bo-input" value={mapping?.source.file ?? ''} onChange={(e) => mapping && setM({ source: { ...mapping.source, file: e.currentTarget.value } })}>
              {mapping && !status?.files.includes(mapping.source.file) && <option value={mapping.source.file}>{mapping.source.file} (absent)</option>}
              {status?.files.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          </label>
          {status && <p className="bo-scn__hint">{'error' in status.source ? status.source.error : `${status.source.rows} ligne${status.source.rows > 1 ? 's' : ''} · colonnes : ${status.source.columns.join(', ')}`}</p>}
          <div className="bo-wsync__row">
            <Button icon={<Icon.upload size={15} />} disabled={!!busy} onClick={() => fileInput.current?.click()}>
              Importer un CSV
            </Button>
            <Button variant="ghost" icon={<Icon.copy size={15} />} disabled={!!busy || dirty} title={dirty ? 'Publiez d’abord vos modifications' : undefined} onClick={exportBase}>
              {status?.files.includes(mapping?.source.file ?? '') ? 'Remplacer la base par l’état du projet' : 'Créer la base depuis le projet'}
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept=".csv,text/csv"
              hidden
              onChange={(e) => {
                const f = e.currentTarget.files?.[0];
                e.currentTarget.value = '';
                if (f) upload(f);
              }}
            />
          </div>

          {mapping && (
            <>
              <div className="bo-scn__sub">
                <b>2. Correspondance des colonnes</b>
                <small>Quelle colonne de la base alimente quel champ des œuvres. Un champ « non synchronisé » n’est jamais modifié.</small>
              </div>
              <ColumnSelect label="Identifiant externe (relie la ligne à l’œuvre)" value={mapping.key} columns={columns} onChange={(key) => setM({ key })} required />
              {SYNC_FIELDS.map((f) => (
                <ColumnSelect key={f} label={FIELD_LABELS[f]} value={mapping.fields[f] ?? ''} columns={columns} onChange={(c) => setField(f, c)} />
              ))}
              <label className="bo-cut__row">
                <span>Cellule vide dans la base</span>
                <select className="bo-input" value={mapping.emptyCells} onChange={(e) => setM({ emptyCells: e.currentTarget.value as SyncMapping['emptyCells'] })}>
                  <option value="ignore">Ne change rien (conseillé)</option>
                  <option value="clear">Vide le champ (jamais le titre)</option>
                </select>
              </label>
              <label className="bo-cut__row">
                <span>Préfixe des identifiants créés</span>
                <input className="bo-input" value={mapping.idPrefix} maxLength={12} onChange={(e) => setM({ idPrefix: e.currentTarget.value.replace(/[^A-Za-z0-9]/g, '').toUpperCase() })} />
              </label>
              <small className="bo-scn__hint">
                Contenu de la fiche : un bloc par paragraphe, séparés par une ligne vide ; une image par ligne « ![légende](nom-du-fichier.jpg) », le fichier étant dans les
                médias du projet.
              </small>
              <div className="bo-scn__bar">
                <Button variant="primary" disabled={!mappingChanged || !!busy} onClick={saveMapping}>
                  Enregistrer la correspondance
                </Button>
              </div>
            </>
          )}

          <div className="bo-scn__sub">
            <b>3. Synchroniser</b>
            <small>Simulez d’abord : le rapport montre chaque changement avant / après. Puis appliquez.</small>
          </div>
          {dirty && <p className="bo-warn">Publiez d’abord vos modifications : un brouillon ouvert remettrait les anciens textes par-dessus la synchronisation.</p>}
          {mappingChanged && <p className="bo-warn">Enregistrez la correspondance avant de synchroniser.</p>}
          <div className="bo-wsync__row">
            <Button icon={<Icon.play size={15} />} disabled={!!busy || mappingChanged || !status?.mappingSaved} onClick={() => sync(false)}>
              Simuler
            </Button>
            <Button variant="primary" icon={<Icon.check size={15} />} disabled={!canApply || !!busy || dirty || mappingChanged} onClick={() => sync(true)}>
              {canApply ? `Appliquer ${report!.data.updated.length} mise${report!.data.updated.length > 1 ? 's' : ''} à jour` : 'Appliquer'}
            </Button>
          </div>
          {busy && <p className="bo-scn__hint">{busy}</p>}
          {error && <p className="bo-warn">{error}</p>}
          {report && <ReportView r={report.data} />}

          {(status?.reports.length ?? 0) > 0 && (
            <label className="bo-cut__row">
              <span>Rapports précédents</span>
              <select className="bo-input" value="" onChange={(e) => e.currentTarget.value && showReport(e.currentTarget.value)}>
                <option value="">Choisir…</option>
                {status!.reports.map((r) => (
                  <option key={r} value={r}>
                    {r.replace(/^synchro-/, '').replace(/\.json$/, '').replace(/-simulation$/, ' (simulation)')}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="bo-scn__bar">
            <Button variant="ghost" disabled={!!busy} onClick={() => setOpen(false)}>
              Fermer
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function ColumnSelect({ label, value, columns, onChange, required }: { label: string; value: string; columns: string[]; onChange: (v: string) => void; required?: boolean }) {
  // Pas de colonnes lisibles (fichier absent) : saisie libre.
  if (!columns.length)
    return (
      <label className="bo-cut__row">
        <span>{label}</span>
        <input className="bo-input" value={value} placeholder={required ? 'nom de colonne' : 'non synchronisé'} onChange={(e) => onChange(e.currentTarget.value.trim())} />
      </label>
    );
  return (
    <label className="bo-cut__row">
      <span>{label}</span>
      <select className="bo-input" value={value} onChange={(e) => onChange(e.currentTarget.value)}>
        {!required && <option value="">— Non synchronisé —</option>}
        {value && !columns.includes(value) && <option value={value}>{value} (absente)</option>}
        {columns.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </select>
    </label>
  );
}

function ReportView({ r }: { r: SyncReport }) {
  const date = new Date(r.date).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
  const warned = r.unchanged.filter((w) => w.warnings.length);
  return (
    <div className="bo-wsync__report">
      <b>{r.blocked ? 'Synchronisation arrêtée' : r.applied ? 'Synchronisation appliquée' : 'Simulation'} · {date}</b>
      <small>
        {r.updated.length} à mettre à jour · {r.unchanged.length} inchangée{r.unchanged.length > 1 ? 's' : ''} · {r.orphanRows.length} ligne{r.orphanRows.length > 1 ? 's' : ''} sans
        œuvre · {r.missing.length} absente{r.missing.length > 1 ? 's' : ''} de la base
        {r.applied ? ' · copie de sauvegarde faite' : r.updated.length && !r.blocked ? ' · rien n’a encore été écrit' : ''}
      </small>
      {r.blocked && <p className="bo-warn">{r.blocked}</p>}
      {r.updated.map((w) => (
        <details key={w.externalId} className="bo-wsync__work" open={r.updated.length <= 3}>
          <summary>
            <code>{w.externalId}</code> {w.title} · {w.changes.map((c) => FIELD_LABELS[c.field].toLowerCase()).join(', ')}
          </summary>
          {w.changes.map((c, i) => (
            <div key={i} className="bo-wsync__change">
              <span>{FIELD_LABELS[c.field]}</span>
              <del>{short(c.before)}</del>
              <ins>{short(c.after)}</ins>
              {c.field === 'title' && <small>L’adresse #… de l’œuvre suivra le nouveau titre à la prochaine publication du back-office.</small>}
            </div>
          ))}
          {w.warnings.map((m, i) => (
            <p key={i} className="bo-warn">
              {m}
            </p>
          ))}
        </details>
      ))}
      {warned.map((w) =>
        w.warnings.map((m, i) => (
          <p key={`${w.externalId}-${i}`} className="bo-warn">
            {w.externalId} · {w.title} : {m}
          </p>
        )),
      )}
      {r.orphanRows.length > 0 && (
        <p className="bo-scn__hint">
          Lignes sans œuvre (aucune œuvre créée) : {r.orphanRows.map((o) => `${o.externalId} (ligne ${o.line})`).join(', ')}. Créez l’œuvre dans le back-office pour la placer en 3D.
        </p>
      )}
      {r.badRows.length > 0 && <p className="bo-scn__hint">Lignes ignorées : {r.badRows.map((b) => `ligne ${b.line} (${b.reason})`).join(', ')}.</p>}
      {r.missing.length > 0 && <p className="bo-scn__hint">Absentes de la base (gardées telles quelles) : {r.missing.map((m) => `${m.externalId} ${m.title}`).join(', ')}.</p>}
      {r.noId.length > 0 && <p className="bo-scn__hint">Sans identifiant externe (pas synchronisées) : {r.noId.join(', ')}. « Créer la base depuis le projet » leur en attribue un.</p>}
    </div>
  );
}
