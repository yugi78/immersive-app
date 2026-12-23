import { useCallback, useEffect, useState } from 'react';
import type { ProjectReport } from '../../integrations/project-check';
import { activeProject } from './project';
import { useStructure } from './structureStore';
import { Button } from './tourFields';

const LABEL = { erreur: 'À corriger', attention: 'À surveiller', info: 'Info' } as const;

/**
 * Contrôle du projet ouvert (integrations/project-check.ts) : fichiers manquants, trop lourds
 * pour l'hébergeur ou pour la mémoire d'un téléphone. Porte sur ce qui est enregistré.
 */
export function ProjectCheck() {
  const slug = activeProject().slug;
  const { dirty } = useStructure();
  const [report, setReport] = useState<ProjectReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = useCallback(async () => {
    setBusy(true);
    try {
      const r = await fetch(`/__admin/project-check?project=${encodeURIComponent(slug)}`);
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? r.statusText);
      setReport(j);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [slug]);
  // À l'ouverture, puis après chaque enregistrement de la structure.
  useEffect(() => {
    if (!dirty) run();
  }, [dirty, run]);

  const m = report?.mobileMB;
  return (
    <div className="bo-import__report">
      {error && <p className="bo-warn">{error}</p>}
      {report && m && (
        <>
          <b>{report.findings.some((f) => f.level === 'erreur') ? 'À corriger avant la mise en ligne' : report.findings.some((f) => f.level === 'attention') ? 'Prêt, avec des points à surveiller' : 'Rien à signaler'}</b>
          <span>
            Mémoire graphique sur mobile : environ {m.textures + m.geometry + m.splats} Mo (textures {m.textures}, géométrie {m.geometry}, splats {m.splats})
          </span>
          {report.findings.map((f, i) => (
            <p key={i} className={f.level === 'info' ? undefined : 'bo-warn'}>
              <b>{LABEL[f.level]}</b> · {f.text}
              {f.fix && <small style={{ display: 'block' }}>{f.fix}</small>}
            </p>
          ))}
        </>
      )}
      <Button variant="ghost" onClick={run} disabled={busy}>
        {busy ? 'Contrôle…' : 'Contrôler à nouveau'}
      </Button>
    </div>
  );
}
