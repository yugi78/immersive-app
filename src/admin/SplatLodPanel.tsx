import { useEffect, useState } from 'react';
import { DEFAULT_SPLAT_LOD, splatLodOf, TIER_DRAW_DEFAULTS, type SplatLodDef, type SplatTier } from '../viewer/config/scene-model';
import { useViewer } from './bridge';
import { Slider, Switch } from './fields';
import { Icon } from './icons';
import { saveStructure, setStructure, useStructure } from './structureStore';
import { Button } from './tourFields';

type V = NonNullable<ReturnType<typeof useViewer>>;
type Stats = NonNullable<ReturnType<V['splats']['stats']>>;
type Frame = ReturnType<V['splats']['frame']>;
type Tier = NonNullable<ReturnType<V['splats']['tier']>>;

const fr = (n: number, d = 1) => n.toFixed(d).replace('.', ',');

/** Identifiant libre dérivé du nom (minuscules, chiffres, tirets). */
function newId(name: string, taken: string[]) {
  const base =
    name
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 30) || 'niveau';
  let id = base;
  for (let i = 2; taken.includes(id); i++) id = `${base}-${i}`;
  return id;
}

/**
 * Onglet Rendu → « Splats : niveaux de détail » (administration complète, en local) et mode
 * Live : BUDGET ADAPTATIF. Une liste de niveaux, du plus riche au plus léger (budget de
 * splats, taille minimale, résolution) ; chaque appareil démarre à son niveau de départ
 * (ordinateur, mobile) puis descend d'un niveau quand il ne tient plus le nombre d'images
 * par seconde demandé. L'œil d'un niveau l'impose à l'aperçu (bascule suspendue).
 * Enregistré dans scene.json (structure).
 */
export function SplatLodPanel({ compact = false }: { compact?: boolean } = {}) {
  const viewer = useViewer();
  const { state, dirty, status } = useStructure();
  const lod = splatLodOf(state.splatLod);
  const [stats, setStats] = useState<Stats | null>(null);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [tier, setTier] = useState<Tier | null>(null);
  /** Niveau déplié (réglages visibles) ; undefined : celui en cours. */
  const [open, setOpen] = useState<string | null | undefined>(undefined);
  /** Niveau imposé à l'aperçu (null : départ de cet appareil et bascule automatique). */
  const [preview, setPreview] = useState<string | null>(null);
  const tierIds = lod.tiers.map((t) => t.id).join('|');

  useEffect(() => {
    viewer?.splats.setLod(state.splatLod);
  }, [viewer, state.splatLod]);
  useEffect(() => {
    viewer?.splats.forceTier(preview && tierIds.split('|').includes(preview) ? preview : null);
  }, [viewer, preview, tierIds]);
  // En quittant le panneau : retour au niveau de départ et à la bascule automatique.
  useEffect(() => () => viewer?.splats.forceTier(null), [viewer]);
  useEffect(() => {
    if (!viewer) return;
    const tick = () => {
      setStats(viewer.splats.stats());
      setFrame(viewer.splats.frame());
      setTier(viewer.splats.tier());
    };
    tick();
    const id = window.setInterval(tick, 500);
    return () => window.clearInterval(id);
  }, [viewer]);

  const set = (patch: Partial<SplatLodDef>) => setStructure((s) => ({ ...s, splatLod: { ...splatLodOf(s.splatLod), ...patch } }));
  const setTiers = (fn: (t: SplatTier[]) => SplatTier[]) =>
    setStructure((s) => {
      const cur = splatLodOf(s.splatLod);
      return { ...s, splatLod: { ...cur, tiers: fn(cur.tiers) } };
    });
  const patchTier = (id: string, patch: Partial<SplatTier>) => setTiers((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  const move = (i: number, by: number) =>
    setTiers((ts) => {
      const j = i + by;
      if (j < 0 || j >= ts.length) return ts;
      const next = [...ts];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  const add = () => {
    const last = lod.tiers[lod.tiers.length - 1];
    const name = `Niveau ${lod.tiers.length + 1}`;
    const id = newId(name, lod.tiers.map((t) => t.id));
    // Copie du dernier niveau, avec un budget plus léger.
    setTiers((ts) => [...ts, { ...last, id, name, budget: Math.max(0.1, Math.round(last.budget * 6) / 10), minPixels: Math.min(8, last.minPixels + 1) }]);
    setOpen(id);
  };
  const remove = (id: string) => {
    setStructure((s) => {
      const cur = splatLodOf(s.splatLod);
      const tiers = cur.tiers.filter((t) => t.id !== id);
      const fix = (x: string, d: string) => (tiers.some((t) => t.id === x) ? x : d);
      return { ...s, splatLod: { ...cur, tiers, startDesktop: fix(cur.startDesktop, tiers[0].id), startMobile: fix(cur.startMobile, tiers[tiers.length - 1].id) } };
    });
    if (preview === id) setPreview(null);
  };

  if (viewer && !viewer.splats.stats()) {
    return <span className="bo-field__hint">Aucun nuage de splats dans cette scène.</span>;
  }
  const nameOf = (id: string) => lod.tiers.find((t) => t.id === id)?.name ?? id;
  const currentId = tier?.id;

  return (
    <div className="bo-field">
      {frame && stats && (
        <div className="bo-live-stats" aria-live="off">
          <span>
            <b>{frame.ms ? Math.round(1000 / frame.ms) : '…'}</b> i/s
          </span>
          <span>
            <b>{fr(frame.ms, 1)}</b> ms
          </span>
          <span>
            <b>{fr(stats.active / 1e6, 2)}</b> M splats
          </span>
          <span>
            {frame.width} × {frame.height} px
          </span>
          {tier && (
            <span className="bo-live-stats__tier">
              Niveau <b>{nameOf(tier.id)}</b> {tier.forced ? '(aperçu imposé)' : tier.adaptive ? '(automatique)' : '(fixe)'}
            </span>
          )}
          {tier?.lastChange && !tier.forced && (
            <span className="bo-live-stats__tier">
              Dernier changement : {nameOf(tier.lastChange.from)} → {nameOf(tier.lastChange.to)} à {Math.round(tier.lastChange.fps)} i/s
            </span>
          )}
        </div>
      )}

      <Switch label="Budget adaptatif" hint="Sous le seuil, l’appareil passe au niveau suivant (plus léger) de la liste." value={lod.adaptive} onChange={(adaptive) => set({ adaptive })} />
      {lod.adaptive && (
        <>
          <Slider label="Descendre sous" min={5} max={60} step={1} unit="i/s" value={lod.minFps} onChange={(minFps) => set({ minFps })} />
          <Slider label="… mesuré sur" min={1} max={15} step={0.5} unit="s" value={lod.downSeconds} onChange={(downSeconds) => set({ downSeconds })} />
          <Slider label="Remonter au-dessus de" min={0} max={120} step={1} unit="i/s" value={lod.upFps} onChange={(upFps) => set({ upFps })} />
          {lod.upFps > 0 ? (
            <Slider label="… tenu pendant" min={2} max={60} step={1} unit="s" value={lod.upSeconds} onChange={(upSeconds) => set({ upSeconds })} />
          ) : (
            <span className="bo-field__hint">0 : ne remonte jamais (le niveau baisse au besoin et y reste jusqu’au rechargement de la page).</span>
          )}
        </>
      )}

      <span className="bo-field__label">Niveaux, du plus riche au plus léger</span>
      <ol className="bo-tiers">
        {lod.tiers.map((t, i) => {
          const isOpen = (open === undefined ? currentId : open) === t.id;
          return (
            <li key={t.id} className={`bo-tier${isOpen ? ' is-open' : ''}${currentId === t.id ? ' is-current' : ''}`}>
              <div className="bo-tier__head">
                <button type="button" className="bo-tier__main" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : t.id)}>
                  <span className="bo-tier__name">{t.name}</span>
                  <span className="bo-tier__sum">
                    {fr(t.budget)} M · {fr(t.minPixels)} px{t.resolution ? ` · ${Math.round(t.resolution * 100)} %` : ''}
                  </span>
                  <span className="bo-tier__tags">
                    {lod.startDesktop === t.id && <i title="Niveau de départ des ordinateurs">départ ordinateur</i>}
                    {lod.startMobile === t.id && <i title="Niveau de départ des mobiles">départ mobile</i>}
                    {currentId === t.id && <i className="is-now">en cours</i>}
                  </span>
                </button>
                <button
                  type="button"
                  className={`bo-iconbtn${preview === t.id ? ' is-on' : ''}`}
                  aria-pressed={preview === t.id}
                  title={preview === t.id ? 'Fin de l’aperçu : retour au départ et à la bascule automatique' : 'Aperçu de ce niveau (bascule automatique suspendue)'}
                  aria-label={`Aperçu du niveau ${t.name}`}
                  onClick={() => setPreview(preview === t.id ? null : t.id)}
                >
                  <Icon.eye size={15} />
                </button>
                <button type="button" className="bo-iconbtn" disabled={i === 0} title="Monter (plus riche)" aria-label={`Monter ${t.name}`} onClick={() => move(i, -1)}>
                  <Icon.chevronUp size={15} />
                </button>
                <button type="button" className="bo-iconbtn" disabled={i === lod.tiers.length - 1} title="Descendre (plus léger)" aria-label={`Descendre ${t.name}`} onClick={() => move(i, 1)}>
                  <Icon.chevronDown size={15} />
                </button>
              </div>
              {isOpen && (
                <div className="bo-tier__body">
                  <label className="bo-field">
                    <span className="bo-field__label">Nom</span>
                    <input
                      className="bo-input"
                      value={t.name}
                      maxLength={40}
                      onChange={(e) => patchTier(t.id, { name: e.currentTarget.value })}
                      onBlur={(e) => !e.currentTarget.value.trim() && patchTier(t.id, { name: `Niveau ${i + 1}` })}
                    />
                  </label>
                  <Slider label="Splats affichés par image" min={0.1} max={6} step={0.1} unit="M" value={t.budget} onChange={(budget) => patchTier(t.id, { budget })} />
                  <Slider label="Taille minimale d’un splat" min={0.5} max={6} step={0.1} unit="px" value={t.minPixels} onChange={(minPixels) => patchTier(t.id, { minPixels })} />
                  <Slider
                    label="Résolution du rendu"
                    min={25}
                    max={100}
                    step={5}
                    unit="%"
                    value={Math.round((t.resolution ?? 1) * 100)}
                    onChange={(v) => patchTier(t.id, { resolution: v >= 100 ? undefined : v / 100 })}
                  />

                  <span className="bo-field__label">Dessin des splats</span>
                  <Slider label="Étendue d’un splat" min={1.5} max={3.5} step={0.05} unit={null} value={t.spread} onChange={(spread) => patchTier(t.id, { spread })} />
                  <span className="bo-field__hint">En écarts-types (Spark : 2,83, 2,24 conseillé en VR). Moins : bords des taches coupés plus tôt, moins de pixels remplis.</span>
                  <Slider label="Intervalle entre deux tris" min={0} max={200} step={5} unit="ms" value={t.sortIntervalMs} onChange={(sortIntervalMs) => patchTier(t.id, { sortIntervalMs })} />
                  <span className="bo-field__hint">0 : tri à chaque image. Plus : moins de calcul en mouvement, petits sauts possibles en tournant vite.</span>

                  <span className="bo-field__label">Détail selon la direction du regard</span>
                  <Slider label="Cône de détail plein" min={0} max={180} step={1} unit="°" value={t.coneFull} onChange={(coneFull) => patchTier(t.id, { coneFull })} />
                  <Slider label="Cône réduit (bord)" min={0} max={180} step={1} unit="°" value={t.coneEdge} onChange={(coneEdge) => patchTier(t.id, { coneEdge })} />
                  <Slider label="Détail au bord du cône" min={0} max={1} step={0.01} unit={null} value={t.edgeDetail} onChange={(edgeDetail) => patchTier(t.id, { edgeDetail })} />
                  <Slider label="Détail derrière la caméra" min={0} max={1} step={0.01} unit={null} value={t.behindDetail} onChange={(behindDetail) => patchTier(t.id, { behindDetail })} />

                  <span className="bo-field__label">Mémoire</span>
                  <Slider label="Libérer un nuage masqué après" min={0} max={60} step={1} unit="s" value={t.releaseSeconds} onChange={(releaseSeconds) => patchTier(t.id, { releaseSeconds })} />
                  <span className="bo-field__hint">Nuage masqué ou hors de sa distance d’affichage : ses morceaux sont libérés, puis rechargés à son retour.</span>
                  <Button icon={<Icon.undo size={15} />} onClick={() => patchTier(t.id, { ...TIER_DRAW_DEFAULTS })}>
                    Dessin, regard et mémoire par défaut
                  </Button>

                  <div className="bo-tier__actions">
                    <Button disabled={lod.startDesktop === t.id} onClick={() => set({ startDesktop: t.id })}>
                      Départ ordinateur
                    </Button>
                    <Button disabled={lod.startMobile === t.id} onClick={() => set({ startMobile: t.id })}>
                      Départ mobile
                    </Button>
                    <span className="bo-spacer" />
                    <button type="button" className="bo-iconbtn" disabled={lod.tiers.length < 2} title="Supprimer ce niveau" aria-label={`Supprimer ${t.name}`} onClick={() => remove(t.id)}>
                      <Icon.trash size={15} />
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ol>
      <Button icon={<Icon.plus size={15} />} disabled={lod.tiers.length >= 12} onClick={add}>
        Ajouter un niveau
      </Button>
      <span className="bo-field__hint">
        Budget : splats de toute la scène, premier plan affiné d’abord. Taille minimale : 2 à 3 px est souvent invisible et nettement plus rapide. Résolution : 75 % ≈ 44 % de pixels en moins.
      </span>

      {!compact && (
        <>
          <span className="bo-field__label">Mémoire des nuages par morceaux (.rad)</span>
          <Slider label="Ordinateur" min={2} max={32} step={0.1} unit="M" value={lod.memoryDesktop} onChange={(memoryDesktop) => set({ memoryDesktop })} />
          <Slider label="Mobile" min={2} max={32} step={0.1} unit="M" value={lod.memoryMobile} onChange={(memoryMobile) => set({ memoryMobile })} />
          <span className="bo-field__hint">Splats gardés chargés (≈ 64 octets chacun en mémoire graphique). Appliqué au chargement de la page. Mobile : 6,3 M au plus sur iPhone.</span>
        </>
      )}

      {stats && (
        <div className="bo-field__hint bo-mono">
          En mémoire : {fr((stats.pages * stats.pageSplats) / 1e6)} M / {fr((stats.maxPages * stats.pageSplats) / 1e6)} M ({stats.pages} / {stats.maxPages} pages)
          <br />
          Téléchargés depuis l’ouverture : {stats.chunks} morceaux · {fr(stats.downloadedMB, 0)} Mo
        </div>
      )}

      <Button icon={<Icon.undo size={15} />} disabled={!state.splatLod} onClick={() => setStructure((s) => ({ ...s, splatLod: undefined }))}>
        Valeurs par défaut
      </Button>
      <span className="bo-field__hint">
        Par défaut : {DEFAULT_SPLAT_LOD.tiers.map((t) => `${t.name} ${fr(t.budget)} M`).join(' · ')} ; ordinateurs au premier niveau, mobiles au troisième ; descente sous {DEFAULT_SPLAT_LOD.minFps} i/s.
      </span>

      {(dirty || status) && (
        <div className="bo-insp__save">
          <span>{status?.text ?? 'Structure modifiée : non enregistrée.'}</span>
          <Button variant="primary" icon={<Icon.upload size={15} />} disabled={!dirty || status?.kind === 'busy'} onClick={saveStructure}>
            Enregistrer la structure
          </Button>
        </div>
      )}
    </div>
  );
}
