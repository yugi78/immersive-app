import { createUsePuck, type CustomField } from '@puckeditor/core';
import { MinimapPanel } from './MinimapPanel';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  cleanSvg,
  componentOf,
  type ComponentKind,
  type DesignComponent,
  type DesignConfig,
  type DesignElement,
  type Offset,
  type ScreenId,
  BAR_ACTIONS,
  SCREENS,
  BAR_GROUPS,
  barItems,
  isBarScreen,
  type BarGroup,
  BUTTON_SHAPES,
  DEFAULT_DESIGN,
  elementBarItem,
  freePosOf,
  BUTTON_TARGETS,
  type ButtonShape,
  buttonElementId,
  safeLink,
  uiElements,
  type BarConfig,
  type BarItem,
  type BarScreen,
  type ButtonTarget,
  type ButtonTargetKind,
  type CustomButton,
} from '../viewer/config/design';
import { uploadImage } from './backend';
import { bridge, useDevice, useUiScreen, useUiSelected, useUiSelectMode } from './bridge';
import { Icon } from './icons';
import { ICONS as APP_ICONS } from '../viewer/ui/icons';
import { Inspect } from './inspector';
import { Button } from './tourFields';

/**
 * Onglet « Interface » : le design de l'interface publique, une seule valeur Puck
 * (`design`, au format de content.json), affichée selon le sous-onglet :
 * - Styles : la bibliothèque (couleurs, arrondis, polices, composants) ;
 * - un écran : ses éléments (texte, composant, icône, position).
 */

type D = DesignConfig;
const usePuck = createUsePuck();
const KIND_LABEL: Record<ComponentKind, string> = { button: 'Bouton', panel: 'Panneau', thumb: 'Vignette', text: 'Texte', point: 'Point' };
const newId = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 7)}`;
const radiusLabel = (v: number) => (v >= 999 ? 'pilule' : `${v} px`);
const stamp = () => Date.now().toString(36);

function ColorSelect({ value, design, onChange, allowNone, readOnly }: { value: string; design: D; onChange: (id: string) => void; allowNone?: boolean; readOnly?: boolean }) {
  const c = design.colors.find((x) => x.id === value);
  return (
    <span className="bo-ds__select">
      <i className="bo-ds__swatch" style={{ background: c?.value ?? 'transparent' }} aria-hidden="true" />
      <select className="bo-input" value={value} disabled={readOnly} onChange={(e) => onChange(e.currentTarget.value)}>
        {allowNone && <option value="">Aucune</option>}
        {design.colors.map((x) => (
          <option key={x.id} value={x.id}>
            {x.name}
          </option>
        ))}
      </select>
    </span>
  );
}

function FontSelect({ value, design, onChange, readOnly, inherit }: { value: string; design: D; onChange: (id: string) => void; readOnly?: boolean; inherit?: boolean }) {
  return (
    <select className="bo-input" value={value} disabled={readOnly} onChange={(e) => onChange(e.currentTarget.value)}>
      {inherit && <option value="">Police de l’interface</option>}
      {design.fonts.map((f) => (
        <option key={f.id} value={f.id}>
          {f.name}
        </option>
      ))}
    </select>
  );
}

/** Réglages d'un composant, selon sa nature. */
function ComponentEditor({ id, design, onChange, readOnly }: { id: string; design: D; onChange: (v: D) => void; readOnly?: boolean }) {
  const c = design.components[id];
  if (!c) return null;
  const set = (patch: Partial<DesignComponent>) => onChange({ ...design, components: { ...design.components, [id]: { ...c, ...patch } } });
  const users = uiElements(design).filter((e) => componentOf(design, e.id) === id).map((e) => e.name);
  const boxed = c.kind === 'button' || c.kind === 'panel' || c.kind === 'thumb';
  return (
    <div className="bo-ds__comp">
      <label className="bo-cut__row">
        <span>Nom</span>
        <input className="bo-input" value={c.name} disabled={readOnly} onChange={(e) => set({ name: e.currentTarget.value })} />
      </label>
      {c.kind === 'point' ? (
        <>
          <label className="bo-cut__row">
            <span>Point</span>
            <ColorSelect value={c.fg} design={design} readOnly={readOnly} onChange={(fg) => set({ fg })} />
          </label>
          <label className="bo-cut__row">
            <span>Point inactif</span>
            <ColorSelect value={c.bg} design={design} readOnly={readOnly} onChange={(bg) => set({ bg })} />
          </label>
        </>
      ) : (
        <>
          {boxed && (
            <label className="bo-cut__row">
              <span>Fond</span>
              <ColorSelect value={c.bg} design={design} allowNone readOnly={readOnly} onChange={(bg) => set({ bg })} />
            </label>
          )}
          <label className="bo-cut__row">
            <span>{boxed ? 'Texte et icône' : 'Couleur'}</span>
            <ColorSelect value={c.fg} design={design} readOnly={readOnly} onChange={(fg) => set({ fg })} />
          </label>
          {boxed && (
            <label className="bo-cut__row">
              <span>Arrondi</span>
              <select className="bo-input" value={c.radius} disabled={readOnly} onChange={(e) => set({ radius: e.currentTarget.value })}>
                {design.radii.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} ({radiusLabel(r.value)})
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="bo-cut__row">
            <span>Police</span>
            <FontSelect value={c.font ?? ''} design={design} inherit readOnly={readOnly} onChange={(font) => set({ font })} />
          </label>
        </>
      )}
      <small className="bo-scn__hint">Utilisé par : {users.length ? users.join(', ') : 'aucun élément'}.</small>
    </div>
  );
}

// ---- Icônes ----------------------------------------------------------------------------

type IconNode = [string, Record<string, string | number>][];
let lucide: Promise<{ nodes: Record<string, IconNode>; tags: Record<string, string[]> }> | null = null;
/** Bibliothèque Lucide (libre, licence ISC), chargée à la première ouverture du sélecteur. */
const loadLucide = () =>
  (lucide ??= Promise.all([import('lucide-static/icon-nodes.json'), import('lucide-static/tags.json')]).then(([n, t]) => ({
    nodes: (n.default ?? n) as unknown as Record<string, IconNode>,
    tags: (t.default ?? t) as unknown as Record<string, string[]>,
  })));
const attrEsc = (v: string | number) => String(v).replace(/[&"<>]/g, '');
const toSvg = (nodes: IconNode) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${nodes
    .map(([tag, attrs]) => `<${tag.replace(/[^a-z]/gi, '')} ${Object.entries(attrs).map(([k, v]) => `${k.replace(/[^\w-]/g, '')}="${attrEsc(v)}"`).join(' ')}/>`)
    .join('')}</svg>`;
/** Quelques mots français → mots-clés de la bibliothèque (en anglais). */
const FR: Record<string, string> = {
  carte: 'map', plan: 'map', maison: 'house', accueil: 'house', partager: 'share', fermer: 'x', croix: 'x', fleche: 'arrow', lecture: 'play',
  pause: 'pause', grille: 'grid', collection: 'grid', cube: 'box', retour: 'undo', oeil: 'eye', voir: 'eye', recherche: 'search', etoile: 'star',
  coeur: 'heart', musee: 'landmark', monument: 'landmark', eglise: 'church', photo: 'camera', position: 'map-pin', lieu: 'map-pin', son: 'volume',
  ecran: 'maximize', agrandir: 'maximize', info: 'info', aide: 'help', main: 'hand', tourner: 'rotate', orbite: 'orbit', livre: 'book', lien: 'link',
  telecharger: 'download', menu: 'menu', reglages: 'settings', calendrier: 'calendar', horloge: 'clock', personne: 'user', boussole: 'compass',
  marcher: 'walk', marche: 'walk', pieton: 'walk', bonhomme: 'walk', pegman: 'walk', pas: 'footprints', debout: 'person-standing',
};
/** Icônes de l'application (bonhomme du bouton « Au sol ») en tête des résultats. */
const APP_LIB: { name: string; svg: string; words: string[] }[] = [
  { name: 'Bonhomme qui marche (application)', svg: APP_ICONS.walk, words: ['walk', 'walking', 'person', 'pegman', 'man'] },
  { name: 'Bonhomme attrapé (application)', svg: APP_ICONS.walkGrab, words: ['walk', 'grab', 'person', 'pegman', 'man'] },
];
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

function IconLibrary({ onPick, onClose }: { onPick: (svg: string) => void; onClose: () => void }) {
  const [lib, setLib] = useState<Awaited<ReturnType<typeof loadLucide>> | null>(null);
  const [q, setQ] = useState('');
  useEffect(() => {
    let on = true;
    loadLucide().then((l) => on && setLib(l));
    return () => {
      on = false;
    };
  }, []);
  const results = useMemo(() => {
    if (!lib) return [];
    const words = fold(q)
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => FR[w] ?? w);
    const names = Object.keys(lib.nodes);
    // « walk » (marcher, bonhomme…) : aussi les personnages proches de Lucide.
    if (words.includes('walk')) words.push('person-walking|person-walking-stick|person-standing|footprints');
    if (!words.length) return names.slice(0, 120);
    // Rang : nom exact, nom qui commence par le mot, nom qui le contient, puis mots-clés.
    const rank = (n: string) =>
      words.reduce((acc, w) => {
        if (w.includes('|')) return w.split('|').includes(n) ? acc + 1 : acc + 5;
        if (n === w) return acc;
        if (n.startsWith(w)) return acc + 1;
        if (n.includes(w)) return acc + 2;
        if (lib.tags[n]?.some((t) => t === w)) return acc + 3;
        if (lib.tags[n]?.some((t) => t.includes(w))) return acc + 4;
        return Infinity;
      }, 0);
    return names
      .map((n) => [n, rank(n)] as const)
      .filter(([, r]) => r < Infinity)
      .sort((a, b) => a[1] - b[1] || a[0].length - b[0].length)
      .slice(0, 120)
      .map(([n]) => n);
  }, [lib, q]);
  return (
    <div className="bo-icons">
      <div className="bo-icons__bar">
        <input className="bo-input" autoFocus placeholder="Rechercher (carte, maison, partager…)" value={q} onChange={(e) => setQ(e.currentTarget.value)} />
        <Button variant="ghost" icon={<Icon.close size={15} />} title="Fermer" onClick={onClose} />
      </div>
      {!lib ? (
        <small className="bo-scn__hint">Chargement de la bibliothèque…</small>
      ) : (
        <div className="bo-icons__grid">
          {APP_LIB.filter((a) => !q.trim() || fold(q).split(/\s+/).some((w) => a.words.includes(FR[w] ?? w) || a.words.some((x) => x.startsWith(FR[w] ?? w)))).map((a) => (
            <button key={a.name} type="button" title={a.name} className="bo-icons__item" onClick={() => onPick(a.svg)} dangerouslySetInnerHTML={{ __html: a.svg }} />
          ))}
          {results.map((n) => {
            const svg = toSvg(lib.nodes[n]);
            return <button key={n} type="button" title={n} className="bo-icons__item" onClick={() => onPick(svg)} dangerouslySetInnerHTML={{ __html: svg }} />;
          })}
          {!results.length && <small className="bo-scn__hint">Aucune icône pour « {q} ».</small>}
        </div>
      )}
      <small className="bo-scn__hint">Icônes Lucide (licence libre ISC) · {lib ? Object.keys(lib.nodes).length : '…'} icônes</small>
    </div>
  );
}

/** Lit un fichier SVG (nettoyé) ; null s'il est inutilisable. */
async function readSvg(f: File) {
  const svg = cleanSvg(await f.text());
  return svg ? { svg, name: f.name.replace(/\.svg$/i, '').replace(/[-_]+/g, ' ').slice(0, 40) || 'Icône' } : null;
}

/** Icônes du projet : grille (choix), ou liste éditable (onglet Styles). */
function ProjectIcons({ icons, onPick, selected }: { icons: DesignConfig['icons']; onPick: (svg: string) => void; selected?: string }) {
  if (!icons.length) return <small className="bo-scn__hint">Aucune icône dans ce projet : importez un SVG, il s’ajoutera ici.</small>;
  return (
    <div className="bo-icons__grid">
      {icons.map((ic) => (
        <button
          key={ic.id}
          type="button"
          title={ic.name}
          className={`bo-icons__item${selected === ic.svg ? ' is-on' : ''}`}
          onClick={() => onPick(ic.svg)}
          dangerouslySetInnerHTML={{ __html: cleanSvg(ic.svg) }}
        />
      ))}
    </div>
  );
}

/**
 * Choix d'une icône : bibliothèque DU PROJET (icônes importées, propres à ce projet,
 * jamais visibles dans un autre), bibliothèque Lucide, import d'un SVG (ajouté à la
 * bibliothèque du projet).
 */
function IconPicker({
  value,
  onChange,
  library,
  onImport,
  readOnly,
}: {
  value: string | undefined;
  onChange: (svg: string | undefined) => void;
  library: DesignConfig['icons'];
  /** Import : l'icône rejoint la bibliothèque du projet et est choisie. */
  onImport: (icon: { svg: string; name: string }) => void;
  readOnly?: boolean;
}) {
  const [open, setOpen] = useState<null | 'project' | 'lucide'>(null);
  const [error, setError] = useState('');
  const file = useRef<HTMLInputElement>(null);
  return (
    <div className="bo-iconpick">
      <div className="bo-iconpick__row">
        <span className="bo-iconpick__now" aria-hidden="true" dangerouslySetInnerHTML={{ __html: value ? cleanSvg(value) : '' }} />
        <span className="bo-iconpick__label">{value ? 'Icône choisie' : 'Icône par défaut'}</span>
        {value && <Button variant="ghost" icon={<Icon.undo size={15} />} title="Remettre l’icône par défaut" disabled={readOnly} onClick={() => onChange(undefined)} />}
      </div>
      <div className="bo-seg bo-seg--block">
        <button type="button" className={open === 'project' ? 'is-on' : ''} disabled={readOnly} onClick={() => setOpen(open === 'project' ? null : 'project')}>
          Projet ({library.length})
        </button>
        <button type="button" className={open === 'lucide' ? 'is-on' : ''} disabled={readOnly} onClick={() => setOpen(open === 'lucide' ? null : 'lucide')}>
          Lucide
        </button>
        <button type="button" disabled={readOnly} title="Importer un fichier SVG (ajouté aux icônes du projet)" onClick={() => file.current?.click()}>
          Importer
        </button>
      </div>
      <input
        ref={file}
        type="file"
        accept=".svg,image/svg+xml"
        hidden
        onChange={async (e) => {
          const f = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (!f) return;
          const icon = await readSvg(f);
          setError(icon ? '' : 'Ce fichier n’est pas un SVG utilisable (20 Ko max, sans script).');
          if (icon) onImport(icon);
        }}
      />
      {error && <small className="bo-scn__hint bo-error">{error}</small>}
      {open === 'project' && (
        <div className="bo-icons">
          <ProjectIcons
            icons={library}
            selected={value}
            onPick={(svg) => {
              onChange(svg);
              setOpen(null);
            }}
          />
          <small className="bo-scn__hint">Icônes de ce projet uniquement.</small>
        </div>
      )}
      {open === 'lucide' && (
        <IconLibrary
          onClose={() => setOpen(null)}
          onPick={(svg) => {
            onChange(svg);
            setOpen(null);
          }}
        />
      )}
    </div>
  );
}

/** Onglet Styles : icônes du projet (importées, renommables, supprimables si inutilisées). */
function ProjectIconsSection({ design, onChange, readOnly }: { design: D; onChange: (v: D) => void; readOnly?: boolean }) {
  const file = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const used = (svg: string) => Object.values(design.elements).some((e) => e.icon === svg);
  return (
    <div className="bo-scn__section">
      <div className="bo-scn__sechead">
        <b>Icônes du projet</b>
        <small>Propres à ce projet (jamais visibles dans un autre) ; chaque SVG importé s’y ajoute</small>
      </div>
      {design.icons.map((ic, i) => (
        <div key={ic.id} className="bo-ds__row">
          <span className="bo-iconpick__now" aria-hidden="true" dangerouslySetInnerHTML={{ __html: cleanSvg(ic.svg) }} />
          <input
            className="bo-input"
            value={ic.name}
            disabled={readOnly}
            aria-label="Nom de l’icône"
            onChange={(e) => onChange({ ...design, icons: design.icons.map((x, j) => (j === i ? { ...x, name: e.currentTarget.value } : x)) })}
          />
          <span className="bo-field__hint">{used(ic.svg) ? 'utilisée' : ''}</span>
          <Button
            variant="ghost"
            icon={<Icon.trash size={15} />}
            title={used(ic.svg) ? 'Utilisée par un élément' : 'Supprimer'}
            disabled={readOnly || used(ic.svg)}
            onClick={() => onChange({ ...design, icons: design.icons.filter((_, j) => j !== i) })}
          />
        </div>
      ))}
      <Button variant="dashed" icon={<Icon.upload size={15} />} disabled={readOnly} onClick={() => file.current?.click()}>
        Importer un SVG
      </Button>
      <input
        ref={file}
        type="file"
        accept=".svg,image/svg+xml"
        multiple
        hidden
        onChange={async (e) => {
          const files = [...(e.currentTarget.files ?? [])];
          e.currentTarget.value = '';
          const read = (await Promise.all(files.map(readSvg))).filter((x): x is { svg: string; name: string } => !!x);
          setError(read.length < files.length ? 'Un fichier n’est pas un SVG utilisable (20 Ko max, sans script).' : '');
          if (read.length) onChange({ ...design, icons: [...design.icons, ...read.map((x) => ({ id: newId('i'), ...x }))] });
        }}
      />
      {error && <small className="bo-scn__hint bo-error">{error}</small>}
    </div>
  );
}

/** Bouton créé dans le back-office : texte, forme, destination. */
function CustomButtonEditor({ id, design, onChange, readOnly }: { id: string; design: D; onChange: (v: D) => void; readOnly?: boolean }) {
  const b = design.buttons.find((x) => x.id === id);
  const tourWorks = usePuck((st) => (st.appState.data.root?.props as { tourWorks?: { infos?: { title?: string } }[] } | undefined)?.tourWorks);
  const works = useMemo(() => (tourWorks ?? []).map((w, i) => w.infos?.title || `Œuvre ${i + 1}`), [tourWorks]);
  if (!b) return null;
  const set = (patch: Partial<CustomButton>) => onChange({ ...design, buttons: design.buttons.map((x) => (x.id === id ? { ...x, ...patch } : x)) });
  const setTarget = (patch: Partial<ButtonTarget>) => set({ target: { ...b.target, ...patch } });
  const t = b.target;
  const badUrl = t.kind === 'url' && !safeLink(t.url);
  return (
    <div className="bo-ds__el bo-btnedit">
      <label className="bo-cut__row">
        <span>Texte</span>
        <input className="bo-input" value={b.label} disabled={readOnly} onChange={(e) => set({ label: e.currentTarget.value })} />
      </label>
      <label className="bo-cut__row">
        <span>Forme par défaut</span>
        <select className="bo-input" value={b.shape} disabled={readOnly} onChange={(e) => set({ shape: e.currentTarget.value as CustomButton['shape'] })}>
          <option value="pill">Pilule : texte et icône</option>
          <option value="round">Rond : icône seule (texte au survol)</option>
        </select>
      </label>
      <label className="bo-cut__row">
        <span>Mène vers</span>
        <select className="bo-input" value={t.kind} disabled={readOnly} onChange={(e) => setTarget({ kind: e.currentTarget.value as ButtonTargetKind })}>
          {BUTTON_TARGETS.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
      </label>
      {(t.kind === 'work' || t.kind === 'sheet') && (
        <label className="bo-cut__row">
          <span>Œuvre</span>
          <select className="bo-input" value={t.work ?? 0} disabled={readOnly} onChange={(e) => setTarget({ work: Number(e.currentTarget.value) })}>
            {works.map((w, i) => (
              <option key={i} value={i}>
                {i + 1}. {w}
              </option>
            ))}
          </select>
        </label>
      )}
      {t.kind === 'url' && (
        <>
          <label className="bo-cut__row">
            <span>Adresse</span>
            <input className="bo-input" value={t.url ?? ''} placeholder="https://…" disabled={readOnly} onChange={(e) => setTarget({ url: e.currentTarget.value.trim() })} />
          </label>
          {badUrl && <small className="bo-scn__hint bo-error">Adresse attendue : https://…, mailto:… ou tel:…</small>}
          <label className="bo-cut__row">
            <span>Nouvel onglet</span>
            <input type="checkbox" checked={!!t.newTab} disabled={readOnly} onChange={(e) => setTarget({ newTab: e.currentTarget.checked })} />
          </label>
          <small className="bo-scn__hint">Dans l’aperçu, le lien n’est pas suivi : son adresse s’affiche.</small>
        </>
      )}
      <small className="bo-scn__hint">Icône, forme par appareil (écran large, mobile), composant et position : élément « Bouton « {b.label || 'sans texte'} » » dans la liste ci-dessous.</small>
    </div>
  );
}

/** Libellés des groupes d'une barre, selon l'écran. */
const groupLabel = (screen: BarScreen, g: BarGroup) =>
  screen === 'tour'
    ? { left: 'Rangée de la visite : à gauche', center: 'Rangée de la visite : au milieu', right: 'Rangée de la visite : à droite', free: FREE_LABEL }[g]
    : { left: 'En bas à gauche', center: 'En bas au centre', right: 'En bas à droite (avant l’angle)', free: FREE_LABEL }[g];
const FREE_LABEL = 'Placement libre (n’importe où : glisser dans l’aperçu)';

/** Boutons d'un écran : trois groupes (ordre, ajout, retrait), bouton d'angle, boutons créés ici. */
function BarEditor({ screen, design, onChange, readOnly }: { screen: BarScreen; design: D; onChange: (v: D) => void; readOnly?: boolean }) {
  const [editing, setEditing] = useState<string | null>(null);
  const bar = design.bars[screen];
  const set = (patch: Partial<BarConfig>) => onChange({ ...design, bars: { ...design.bars, [screen]: { ...bar, ...patch } } });
  const options: { id: BarItem; name: string }[] = [
    ...BAR_ACTIONS.filter((a) => !a.screens || a.screens.includes(screen)).map((a) => ({ id: a.id as BarItem, name: a.name })),
    ...design.buttons.map((b) => ({ id: `btn:${b.id}` as BarItem, name: `Bouton « ${b.label || 'sans texte'} »` })),
  ];
  const name = (id: BarItem) => options.find((a) => a.id === id)?.name ?? id;
  const used = barItems(bar);
  const free = options.filter((a) => !used.includes(a.id));
  const move = (g: BarGroup, i: number, to: number) => {
    const list = bar[g];
    if (to < 0 || to >= list.length) return;
    const next = [...list];
    const [x] = next.splice(i, 1);
    next.splice(to, 0, x);
    set({ [g]: next });
  };
  const create = (where: BarGroup | 'corner' | 'top') => {
    const id = newId('b');
    const item = `btn:${id}` as BarItem;
    const nextBar: BarConfig = where === 'corner' || where === 'top' ? { ...bar, [where]: item } : { ...bar, [where]: [...bar[where], item] };
    onChange({
      ...design,
      buttons: [...design.buttons, { id, label: 'Nouveau bouton', shape: 'pill', target: { kind: 'tour' } }],
      bars: { ...design.bars, [screen]: nextBar },
    });
    setEditing(id);
  };
  const remove = (id: string) => {
    const item = `btn:${id}`;
    const bars = Object.fromEntries(
      Object.entries(design.bars).map(([k, v]) => [
        k,
        {
          left: v.left.filter((x) => x !== item),
          center: v.center.filter((x) => x !== item),
          right: v.right.filter((x) => x !== item),
          free: (v.free ?? []).filter((x) => x !== item),
          corner: v.corner === item ? null : v.corner,
          top: v.top === item ? null : v.top,
        },
      ]),
    ) as D['bars'];
    const elements = { ...design.elements };
    delete elements[buttonElementId(id)];
    onChange({ ...design, buttons: design.buttons.filter((x) => x.id !== id), bars, elements });
    setEditing(null);
  };
  const row = (a: BarItem, g: BarGroup | null, i: number, slot: 'corner' | 'top' = 'corner') => {
    const custom = a.startsWith('btn:') ? a.slice(4) : null;
    const open = !!custom && editing === custom;
    const list = g ? bar[g] : [];
    return (
      <div key={a} className={`bo-bar__item${open ? ' is-selected' : ''}`}>
        <div className="bo-ds__row bo-bar__row">
          <span className="bo-num">{g ? i + 1 : '↘'}</span>
          {custom ? (
            <button type="button" className="bo-bar__name is-link" title="Texte, forme et destination (panneau de droite)" onClick={() => setEditing(open ? null : custom)}>
              {name(a)}
            </button>
          ) : (
            <span className="bo-bar__name">{name(a)}</span>
          )}
          {custom && <Button variant="ghost" on={open} icon={<Icon.text size={15} />} title="Texte, forme et destination" disabled={readOnly} onClick={() => setEditing(open ? null : custom)} />}
          {g && (
            <span className="bo-shot__order">
              <button type="button" aria-label="Vers la gauche" title="Vers la gauche" disabled={readOnly || i === 0} onClick={() => move(g, i, i - 1)}>
                <Icon.chevronUp size={14} />
              </button>
              <button type="button" aria-label="Vers la droite" title="Vers la droite" disabled={readOnly || i === list.length - 1} onClick={() => move(g, i, i + 1)}>
                <Icon.chevronDown size={14} />
              </button>
            </span>
          )}
          <Button
            variant="ghost"
            icon={<Icon.trash size={15} />}
            title="Retirer de cet écran"
            disabled={readOnly}
            onClick={() => (g ? set({ [g]: list.filter((x) => x !== a) }) : set({ [slot]: null }))}
          />
        </div>
        {custom && (
          <Inspect
            id={`btn:${custom}`}
            open={open}
            close={() => setEditing((e) => (e === custom ? null : e))}
            title={name(a)}
            subtitle="Bouton créé : texte, forme et destination"
            icon={<Icon.text size={15} />}
          >
            <CustomButtonEditor id={custom} design={design} onChange={onChange} readOnly={readOnly} />
            <div className="bo-scn__bar">
              <Button variant="ghost" icon={<Icon.trash size={15} />} disabled={readOnly} onClick={() => remove(custom)}>
                Supprimer ce bouton (tous les écrans)
              </Button>
            </div>
          </Inspect>
        )}
      </div>
    );
  };
  const adder = (where: BarGroup | 'corner' | 'top', label: string) => (
    <label className="bo-cut__row">
      <span>{label}</span>
      <select
        className="bo-input"
        value=""
        disabled={readOnly}
        onChange={(e) => {
          const v = e.currentTarget.value;
          if (v === '__new') create(where);
          else if (v && (where === 'corner' || where === 'top')) set({ [where]: v as BarItem });
          else if (v && where !== 'corner' && where !== 'top') set({ [where]: [...bar[where], v as BarItem] });
        }}
      >
        <option value="">Ajouter…</option>
        {free.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
        <option value="__new">＋ Nouveau bouton (destination au choix)…</option>
      </select>
    </label>
  );
  const unused = design.buttons.filter((b) => !Object.values(design.bars).some((v) => barItems(v).includes(`btn:${b.id}`)));
  return (
    <div className="bo-scn__section" data-flash-key={`bar:${screen}`}>
      <div className="bo-scn__sechead">
        <b>Boutons de l’écran</b>
        <small>
          {screen === 'tour' ? 'Rangée au-dessus du bandeau (à gauche, au milieu, à droite) et bouton d’angle' : 'Trois groupes en bas de l’écran et un bouton d’angle'} ; chaque
          bouton une seule fois par écran
        </small>
      </div>
      {BAR_GROUPS.map((g) => (
        <div key={g} className="bo-bar__group">
          <div className="bo-scn__sub">
            <b>{groupLabel(screen, g)}</b>
          </div>
          {(bar[g] ?? []).map((a, i) => row(a, g, i))}
          {adder(g, (bar[g] ?? []).length ? 'Ajouter ici' : 'Vide')}
          {g === 'free' && (bar.free ?? []).length > 0 && (
            <small className="bo-scn__hint">Position de chacun : sélectionnez-le dans l’aperçu et glissez-le, ou réglez-la (en % de l’écran) dans sa fiche ci-dessous ; une position par appareil.</small>
          )}
        </div>
      ))}
      <div className="bo-bar__group">
        <div className="bo-scn__sub">
          <b>Bouton d’angle (bas droite)</b>
          {screen === 'tour' && <small>Sur mobile, il rejoint la fin de la rangée</small>}
        </div>
        {bar.corner ? row(bar.corner, null, 0) : adder('corner', 'Aucun')}
      </div>
      <div className="bo-bar__group">
        <div className="bo-scn__sub">
          <b>En haut à droite</b>
          <small>À la place de « à propos » (le monument, par défaut, dans le parcours et la visite)</small>
        </div>
        {bar.top ? row(bar.top, null, 0, 'top') : adder('top', 'Aucun')}
      </div>
      {unused.length > 0 && (
        <>
          <div className="bo-scn__sub">
            <b>Boutons créés, sur aucun écran</b>
            <small>Ajoutez-les à une barre, ou supprimez-les</small>
          </div>
          {unused.map((b) => (
            <div key={b.id} className="bo-ds__row bo-bar__row">
              <span className="bo-bar__name">Bouton « {b.label || 'sans texte'} »</span>
              <Button variant="ghost" icon={<Icon.trash size={15} />} title="Supprimer ce bouton" disabled={readOnly} onClick={() => remove(b.id)} />
            </div>
          ))}
        </>
      )}
      <div className="bo-scn__bar">
        <Button
          variant="ghost"
          icon={<Icon.undo size={15} />}
          disabled={readOnly}
          title="Remet les boutons de cet écran comme à l’origine (les boutons créés restent dans la liste)"
          onClick={() => onChange({ ...design, bars: { ...design.bars, [screen]: structuredClone(DEFAULT_DESIGN.bars[screen]) } })}
        >
          Rétablir la disposition d’origine
        </Button>
      </div>
      <small className="bo-scn__hint">Un bouton créé peut être placé sur plusieurs écrans. Son apparence (composant, icône, position) se règle dans la liste ci-dessous.</small>
    </div>
  );
}

/** Panneaux d'un écran : mini-carte « Plans » (visite, parcours), bandeau des œuvres (visite). */
function PanelsEditor({ screen, design, onChange, readOnly }: { screen: 'tour' | 'motion' | 'exterior' | 'walk'; design: D; onChange: (v: D) => void; readOnly?: boolean }) {
  const p = design.panels;
  const toggle = <K extends keyof D['panels']>(k: K, on: boolean) => {
    const list = p[k] as string[];
    const next = on ? [...new Set([...list, screen])] : list.filter((x) => x !== screen);
    onChange({ ...design, panels: { ...p, [k]: next } });
  };
  const row = (k: keyof D['panels'], label: string, hint: string) => (
    <label className="bo-cut__row">
      <span>
        {label}
        <small className="bo-scn__hint"> {hint}</small>
      </span>
      <input type="checkbox" checked={(p[k] as string[]).includes(screen)} disabled={readOnly} onChange={(e) => toggle(k, e.currentTarget.checked)} />
    </label>
  );
  return (
    <div className="bo-scn__section">
      <div className="bo-scn__sechead">
        <b>Panneaux</b>
        <small>Éléments à afficher ou retirer sur cet écran</small>
      </div>
      {screen === 'tour' && row('strip', 'Bandeau des œuvres', 'Vignettes en bas ; la frise et les boutons remontent au-dessus')}
    </div>
  );
}

// ---- Polices -------------------------------------------------------------------------------

/** Récupère le fichier woff2 (caractères latins) d'une police Google Fonts, pour l'héberger avec le site. */
async function fetchGoogleFont(family: string): Promise<Blob> {
  const fam = encodeURIComponent(family.trim()).replace(/%20/g, '+');
  for (const q of [`family=${fam}:wght@100..900`, `family=${fam}`]) {
    const res = await fetch(`https://fonts.googleapis.com/css2?${q}&display=swap`);
    if (!res.ok) continue;
    const css = await res.text();
    // Une règle par jeu de caractères : on garde le latin (ou la dernière).
    const faces = css.split('@font-face').slice(1);
    const latin = faces.find((f) => /U\+0000-00FF/.test(f)) ?? faces[faces.length - 1];
    const url = latin && /url\((https:\/\/fonts\.gstatic\.com\/[^)]+\.woff2)\)/.exec(latin)?.[1];
    if (!url) continue;
    const file = await fetch(url);
    if (file.ok) return file.blob();
  }
  throw new Error(`Police « ${family} » introuvable sur Google Fonts`);
}

function FontsSection({ design, onChange, readOnly }: { design: D; onChange: (v: D) => void; readOnly?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [google, setGoogle] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const used = (id: string) => design.font === id || Object.values(design.components).some((c) => c.font === id);
  const add = (family: string, src: string) => {
    const fam = family.replace(/[^\w À-ÿ-]/g, '').trim().slice(0, 60) || 'Police';
    onChange({ ...design, fonts: [...design.fonts, { id: newId('f'), name: fam, family: fam, src }] });
  };
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="bo-scn__section">
      <div className="bo-scn__sechead">
        <b>Polices</b>
        <small>Hébergées avec le site ; chaque composant peut avoir la sienne</small>
      </div>
      <label className="bo-cut__row">
        <span>Police de l’interface</span>
        <FontSelect value={design.font} design={design} readOnly={readOnly} onChange={(font) => onChange({ ...design, font })} />
      </label>
      {design.fonts.map((f, i) => (
        <div key={f.id} className="bo-ds__row">
          <span className="bo-ds__fontprev" style={{ fontFamily: `'${f.family}', system-ui` }} aria-hidden="true">
            Aa
          </span>
          <input
            className="bo-input"
            value={f.name}
            disabled={readOnly}
            aria-label="Nom de la police"
            onChange={(e) => onChange({ ...design, fonts: design.fonts.map((x, j) => (j === i ? { ...x, name: e.currentTarget.value } : x)) })}
          />
          <span className="bo-field__hint">{f.src ? 'importée' : 'fournie'}</span>
          <Button
            variant="ghost"
            icon={<Icon.trash size={15} />}
            title={used(f.id) ? 'Utilisée' : f.src ? 'Supprimer' : 'Police fournie avec l’application'}
            disabled={readOnly || used(f.id) || !f.src}
            onClick={() => onChange({ ...design, fonts: design.fonts.filter((_, j) => j !== i) })}
          />
        </div>
      ))}
      <div className="bo-ds__row">
        <input className="bo-input" placeholder="Nom sur Google Fonts (ex. Inter)" value={google} disabled={readOnly || busy} onChange={(e) => setGoogle(e.currentTarget.value)} />
        <Button
          icon={<Icon.plus size={15} />}
          disabled={readOnly || busy || !google.trim()}
          title="Télécharge la police depuis Google Fonts et l’ajoute aux fichiers du site"
          onClick={() =>
            run(async () => {
              const blob = await fetchGoogleFont(google);
              const name = google.trim();
              const url = await uploadImage(blob, `police-${fold(name).replace(/[^a-z0-9]+/g, '-')}-${stamp()}.woff2`);
              add(name, url);
              setGoogle('');
            })
          }
        >
          Ajouter
        </Button>
      </div>
      <Button variant="dashed" icon={<Icon.upload size={15} />} disabled={readOnly || busy} onClick={() => file.current?.click()}>
        Importer un fichier .woff2
      </Button>
      <input
        ref={file}
        type="file"
        accept=".woff2,font/woff2"
        hidden
        onChange={(e) => {
          const f = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (!f) return;
          run(async () => {
            const base = f.name.replace(/\.woff2$/i, '');
            const url = await uploadImage(f, `police-${fold(base).replace(/[^a-z0-9]+/g, '-').slice(0, 40)}-${stamp()}.woff2`);
            add(base.replace(/[-_]+/g, ' '), url);
          });
        }}
      />
      {busy && <small className="bo-scn__hint">Ajout de la police…</small>}
      {error && <small className="bo-scn__hint bo-error">{error}</small>}
    </div>
  );
}

// ---- Bibliothèque (sous-onglet Styles) ------------------------------------------------------

function StylesPanel({ design, onChange, readOnly }: { design: D; onChange: (v: D) => void; readOnly?: boolean }) {
  const [openCmp, setOpenCmp] = useState<string | null>(null);
  const colorUsed = (id: string) => Object.values(design.components).some((c) => c.bg === id || c.fg === id);
  const radiusUsed = (id: string) => Object.values(design.components).some((c) => c.radius === id);
  const setColor = (i: number, patch: Partial<D['colors'][number]>) => onChange({ ...design, colors: design.colors.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  const setRadius = (i: number, patch: Partial<D['radii'][number]>) => onChange({ ...design, radii: design.radii.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  return (
    <div className="bo-scn__wrap">
      <div className="bo-scn__section">
        <div className="bo-scn__sechead">
          <b>Couleurs</b>
          <small>Partagées par les composants : changer « Noir » change tout ce qui est noir</small>
        </div>
        {design.colors.map((c, i) => (
          <div key={c.id} className="bo-ds__row">
            <label className="bo-color__swatch bo-ds__colorpick" style={{ background: c.value }}>
              <input type="color" value={c.value} disabled={readOnly} aria-label={`Couleur ${c.name}`} onChange={(e) => setColor(i, { value: e.currentTarget.value })} />
            </label>
            <input className="bo-input" value={c.name} disabled={readOnly} aria-label="Nom de la couleur" onChange={(e) => setColor(i, { name: e.currentTarget.value })} />
            <span className="bo-field__hint bo-mono">{c.value.toUpperCase()}</span>
            <Button
              variant="ghost"
              icon={<Icon.trash size={15} />}
              title={colorUsed(c.id) ? 'Utilisée par un composant' : 'Supprimer'}
              disabled={readOnly || colorUsed(c.id)}
              onClick={() => onChange({ ...design, colors: design.colors.filter((_, j) => j !== i) })}
            />
          </div>
        ))}
        <Button variant="dashed" icon={<Icon.plus size={15} />} disabled={readOnly} onClick={() => onChange({ ...design, colors: [...design.colors, { id: newId('c'), name: `Couleur ${design.colors.length + 1}`, value: '#888888' }] })}>
          Couleur
        </Button>
      </div>

      <div className="bo-scn__section">
        <div className="bo-scn__sechead">
          <b>Arrondis</b>
          <small>999 : bords entièrement arrondis (pilule)</small>
        </div>
        {design.radii.map((r, i) => (
          <div key={r.id} className="bo-ds__row">
            <input className="bo-input" value={r.name} disabled={readOnly} aria-label="Nom de l’arrondi" onChange={(e) => setRadius(i, { name: e.currentTarget.value })} />
            <label className="bo-mini">
              <input
                type="number"
                min={0}
                max={999}
                step={1}
                value={r.value}
                disabled={readOnly}
                onChange={(e) => {
                  const n = Number(e.currentTarget.value);
                  if (Number.isFinite(n)) setRadius(i, { value: Math.max(0, Math.min(999, n)) });
                }}
              />
              px
            </label>
            <Button
              variant="ghost"
              icon={<Icon.trash size={15} />}
              title={radiusUsed(r.id) ? 'Utilisé par un composant' : 'Supprimer'}
              disabled={readOnly || radiusUsed(r.id)}
              onClick={() => onChange({ ...design, radii: design.radii.filter((_, j) => j !== i) })}
            />
          </div>
        ))}
        <Button variant="dashed" icon={<Icon.plus size={15} />} disabled={readOnly} onClick={() => onChange({ ...design, radii: [...design.radii, { id: newId('r'), name: `Arrondi ${design.radii.length + 1}`, value: 8 }] })}>
          Arrondi
        </Button>
      </div>

      <FontsSection design={design} onChange={onChange} readOnly={readOnly} />

      <ProjectIconsSection design={design} onChange={onChange} readOnly={readOnly} />

      <div className="bo-scn__section">
        <div className="bo-scn__sechead">
          <b>Composants</b>
          <small>Modèles réutilisés par les éléments de chaque écran</small>
        </div>
        {Object.entries(design.components).map(([id, c]) => {
          const bg = design.colors.find((x) => x.id === c.bg)?.value;
          const fg = design.colors.find((x) => x.id === c.fg)?.value;
          const r = design.radii.find((x) => x.id === c.radius)?.value ?? 0;
          const font = design.fonts.find((f) => f.id === (c.font || design.font));
          const boxed = c.kind !== 'text' && c.kind !== 'point';
          return (
            <section key={id} data-flash-key={`cmp:${id}`} className={`bo-scn bo-step${openCmp === id ? ' is-open is-selected' : ''}`}>
              <header className="bo-scn__head bo-step__head">
                <button type="button" className="bo-step__toggle" aria-expanded={openCmp === id} onClick={() => setOpenCmp(openCmp === id ? null : id)}>
                  <span
                    className="bo-ds__preview"
                    style={{
                      background: c.kind === 'point' ? '#2b2b2b' : boxed ? (bg ?? 'transparent') : '#2b2b2b',
                      color: fg,
                      borderRadius: c.kind === 'point' ? 999 : Math.min(r, 14),
                      fontFamily: font ? `'${font.family}', system-ui` : undefined,
                    }}
                    aria-hidden="true"
                  >
                    {c.kind === 'point' ? <i className="bo-ds__dot" style={{ background: fg }} /> : 'Aa'}
                  </span>
                  <span className="bo-step__title">
                    <b>{c.name}</b>
                    <small>
                      {KIND_LABEL[c.kind]} · {boxed ? `${design.colors.find((x) => x.id === c.bg)?.name ?? 'sans fond'} / ` : ''}
                      {design.colors.find((x) => x.id === c.fg)?.name ?? '—'}
                      {c.font ? ` · ${font?.name ?? ''}` : ''}
                    </small>
                  </span>
                </button>
                <span className="bo-step__chev" aria-hidden="true">
                  <Icon.chevronRight size={16} />
                </span>
              </header>
              <Inspect id={`cmp:${id}`} open={openCmp === id} close={() => setOpenCmp((o) => (o === id ? null : o))} title={c.name} subtitle={`Composant · ${KIND_LABEL[c.kind]}`} icon={<Icon.palette size={15} />}>
                <div className="bo-scn__body">
                  <ComponentEditor id={id} design={design} onChange={onChange} readOnly={readOnly} />
                </div>
              </Inspect>
            </section>
          );
        })}
      </div>
    </div>
  );
}

// ---- Éléments d'un écran -----------------------------------------------------------------

function OffsetEditor({ value, onChange, readOnly }: { value: DesignElement['offset']; onChange: (o: DesignElement['offset']) => void; readOnly?: boolean }) {
  const device = useDevice();
  const cur: Offset = value?.[device] ?? [0, 0];
  const set = (o: Offset) => onChange({ ...value, [device]: o });
  const num = (k: 0 | 1, label: string) => (
    <label className="bo-mini">
      {label}
      <input
        type="number"
        step={1}
        value={cur[k]}
        disabled={readOnly}
        onChange={(e) => {
          const n = Math.round(Number(e.currentTarget.value));
          if (!Number.isFinite(n)) return;
          set(k === 0 ? [n, cur[1]] : [cur[0], n]);
        }}
      />
      px
    </label>
  );
  return (
    <div className="bo-ds__offset">
      <div className="bo-ds__row">
        <span className="bo-ds__offlabel">{device === 'mobile' ? 'Mobile' : 'Écran large'}</span>
        {num(0, 'X')}
        {num(1, 'Y')}
        {(cur[0] || cur[1]) !== 0 && <Button variant="ghost" icon={<Icon.undo size={15} />} title="Remettre à sa place" disabled={readOnly} onClick={() => set([0, 0])} />}
      </div>
      <small className="bo-scn__hint">Glisser les poignées bleues dans l’aperçu. Réglage propre à l’aperçu {device === 'mobile' ? 'mobile' : 'écran large'} (bouton en haut).</small>
    </div>
  );
}

/** Placement libre : centre du bouton en % de l'écran, pour l'écran large et pour le mobile. */
function FreePosEditor({ elementId, value, onChange, readOnly }: { elementId: string; value: DesignElement['pos']; onChange: (v: DesignElement['pos']) => void; readOnly?: boolean }) {
  const device = useDevice();
  const row = (k: 'desktop' | 'mobile', label: string) => {
    const cur = value?.[k] ?? freePosOf({ elements: { [elementId]: {} } }, elementId, k);
    const set = (i: 0 | 1, n: number) => {
      const next: [number, number] = [...cur] as [number, number];
      next[i] = Math.min(Math.max(Math.round(n * 10) / 10, 0), 100);
      onChange({ ...value, [k]: next });
    };
    const num = (i: 0 | 1, axis: string) => (
      <input
        type="number"
        min={0}
        max={100}
        step={0.5}
        value={cur[i]}
        disabled={readOnly}
        aria-label={`${label} : ${axis} (%)`}
        onChange={(e) => {
          const n = Number(e.currentTarget.value);
          if (Number.isFinite(n)) set(i, n);
        }}
      />
    );
    return (
      <div className={`bo-ds__row bo-fades__row${device === k ? ' is-current' : ''}`}>
        <span className="bo-ds__offlabel">{label}</span>
        {num(0, 'X')}
        <span className="bo-fades__unit">%</span>
        {num(1, 'Y')}
        <span className="bo-fades__unit">%</span>
      </div>
    );
  };
  return (
    <div className="bo-cut__row bo-cut__row--top bo-cut__row--stack bo-ds__shape">
      <span>Position libre</span>
      <div className="bo-ds__offset">
        {row('desktop', 'Écran large')}
        {row('mobile', 'Mobile')}
        <small className="bo-scn__hint">Centre du bouton, en % de la largeur (X) et de la hauteur (Y) de l’écran. Glissez-le aussi dans l’aperçu.</small>
      </div>
    </div>
  );
}

/** Forme d'un bouton de barre, pour l'écran large et pour le mobile (« par défaut » : celle d'origine). */
function ShapeEditor<S extends string>({
  value,
  onChange,
  readOnly,
  minimap,
  screenName,
}: {
  value: { desktop?: S; mobile?: S } | undefined;
  onChange: (v: { desktop?: S; mobile?: S } | undefined) => void;
  readOnly?: boolean;
  /** Bouton carte : la forme « Mini-carte » est proposée ; réglage propre à l'écran. */
  minimap?: boolean;
  screenName?: string;
}) {
  const device = useDevice();
  const set = (k: 'desktop' | 'mobile', v: string) => {
    const next = { ...value, [k]: (v || undefined) as S | undefined };
    if (!next.desktop) delete next.desktop;
    if (!next.mobile) delete next.mobile;
    onChange(next.desktop || next.mobile ? next : undefined);
  };
  const row = (k: 'desktop' | 'mobile', label: string) => (
    <label className={`bo-cut__row${device === k ? ' is-current' : ''}`}>
      <span>{label}</span>
      <select className="bo-input" value={value?.[k] ?? ''} disabled={readOnly} onChange={(e) => set(k, e.currentTarget.value)}>
        <option value="">Par défaut</option>
        {BUTTON_SHAPES.map((x) => (
          <option key={x.id} value={x.id}>
            {x.name}
          </option>
        ))}
        {minimap && <option value="minimap">Mini-carte (plan et position)</option>}
      </select>
    </label>
  );
  return (
    <div className="bo-ds__shape">
      {row('desktop', 'Forme : écran large')}
      {row('mobile', 'Forme : mobile')}
      <small className="bo-scn__hint">
        {minimap && `Pour l’écran « ${screenName ?? ''} » seulement. Mini-carte : le plan et la position de la caméra, à la place du bouton (sans image capturée : un rond). `}
        L’aperçu montre la forme de l’appareil choisi en haut (Desktop / Mobile). L’icône compte pour la pilule et le rond ; le texte pour la pilule et le texte seul.
      </small>
    </div>
  );
}

function ElementEditor({ elementId, screen, design, onChange, readOnly }: { elementId: string; screen?: ScreenId; design: D; onChange: (v: D) => void; readOnly?: boolean }) {
  const def = uiElements(design).find((e) => e.id === elementId);
  const [cmpOpen, setCmpOpen] = useState(false);
  if (!def) return null;
  const el = design.elements[elementId] ?? {};
  const cmp = componentOf(design, elementId);
  const setEl = (patch: Partial<DesignElement>) => {
    const next: DesignElement = { ...el, ...patch };
    for (const k of Object.keys(next) as (keyof DesignElement)[]) if (next[k] === undefined) delete next[k];
    // Plus aucun réglage : l'élément revient à l'origine (rien d'enregistré).
    const elements = { ...design.elements, [elementId]: next };
    if (!Object.keys(next).length) delete elements[elementId];
    onChange({ ...design, elements });
  };
  const comps = Object.entries(design.components).filter(([, c]) => c.kind === def.kind);
  const item = elementBarItem(elementId);
  const isFree = !!item && Object.values(design.bars).some((b) => (b.free ?? []).includes(item));
  return (
    <div className="bo-ds__el">
      {def.hint && <small className="bo-scn__hint">{def.hint}</small>}
      {def.label !== undefined && (
        <label className="bo-cut__row">
          <span>Texte</span>
          <input className="bo-input" value={el.label ?? def.label} disabled={readOnly} onChange={(e) => setEl({ label: e.currentTarget.value })} />
        </label>
      )}
      <label className="bo-cut__row">
        <span>Composant</span>
        <select className="bo-input" value={cmp} disabled={readOnly} onChange={(e) => setEl({ component: e.currentTarget.value })}>
          {comps.map(([id, c]) => (
            <option key={id} value={id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <div className="bo-scn__bar">
        <Button icon={cmpOpen ? <Icon.chevronUp size={15} /> : <Icon.chevronDown size={15} />} onClick={() => setCmpOpen(!cmpOpen)}>
          Modifier le composant
        </Button>
        <Button
          variant="dashed"
          icon={<Icon.plus size={15} />}
          disabled={readOnly}
          title="Crée un composant à partir de celui-ci, réservé à cet élément"
          onClick={() => {
            const src = design.components[cmp];
            if (!src) return;
            const id = newId('cmp');
            onChange({
              ...design,
              components: { ...design.components, [id]: { ...src, name: `${src.name} (${def.name})` } },
              elements: { ...design.elements, [elementId]: { ...el, component: id } },
            });
          }}
        >
          Composant à part
        </Button>
      </div>
      {cmpOpen && (
        <div className="bo-ds__cmpbox">
          <small className="bo-scn__hint">« {design.components[cmp]?.name ?? cmp} » : le modifier change tous les éléments qui l’utilisent.</small>
          <ComponentEditor id={cmp} design={design} onChange={onChange} readOnly={readOnly} />
        </div>
      )}
      {def.shape &&
        (elementId === 'map' && screen && isBarScreen(screen) ? (
          // Bouton carte : forme propre à cet écran, mini-carte comprise.
          <ShapeEditor
            value={el.shapeBy?.[screen]}
            minimap
            screenName={SCREENS.find((x) => x.id === screen)?.name}
            readOnly={readOnly}
            onChange={(v) => {
              const by = { ...el.shapeBy, [screen]: v };
              if (!v) delete by[screen];
              setEl({ shapeBy: Object.keys(by).length ? by : undefined });
            }}
          />
        ) : (
          <ShapeEditor value={el.shape} readOnly={readOnly} onChange={(shape) => setEl({ shape })} />
        ))}
      {def.icon && (
        <div className="bo-cut__row bo-cut__row--top">
          <span>Icône</span>
          <IconPicker
            value={el.icon}
            library={design.icons}
            readOnly={readOnly}
            onChange={(icon) => setEl({ icon })}
            onImport={(icon) =>
              onChange({
                ...design,
                icons: [...design.icons, { id: newId('i'), ...icon }],
                elements: { ...design.elements, [elementId]: { ...el, icon: icon.svg } },
              })
            }
          />
        </div>
      )}
      {elementId === 'walk' && (
        <>
          <div className="bo-cut__row bo-cut__row--top">
            <span>Bonhomme attrapé</span>
            <IconPicker
              value={el.grabIcon}
              library={design.icons}
              readOnly={readOnly}
              onChange={(grabIcon) => setEl({ grabIcon })}
              onImport={(icon) =>
                onChange({
                  ...design,
                  icons: [...design.icons, { id: newId('i'), ...icon }],
                  elements: { ...design.elements, [elementId]: { ...el, grabIcon: icon.svg } },
                })
              }
            />
          </div>
          <small className="bo-scn__hint">Bulle d’aide, affichée quand on touche le bonhomme sans le glisser</small>
          <label className="bo-cut__row">
            <span>Titre de la bulle</span>
            <input className="bo-input" value={el.bubbleTitle ?? ''} placeholder="Posez le bonhomme sur le sol" disabled={readOnly} onChange={(e) => setEl({ bubbleTitle: e.currentTarget.value || undefined })} />
          </label>
          <label className="bo-cut__row">
            <span>Consigne</span>
            <input className="bo-input" value={el.bubbleHint ?? ''} placeholder="Glissez-le sur une zone bleue, ou cliquez la zone" disabled={readOnly} onChange={(e) => setEl({ bubbleHint: e.currentTarget.value || undefined })} />
          </label>
          <label className="bo-check">
            <input type="checkbox" checked={el.bubbleBorder !== false} disabled={readOnly} onChange={(e) => setEl({ bubbleBorder: e.currentTarget.checked ? undefined : false })} /> Contour noir de la bulle
          </label>
          <small className="bo-scn__hint">Consigne vide : « … cliquez la zone » à la souris, « … touchez la zone » au doigt</small>
        </>
      )}
      {isFree && <FreePosEditor elementId={elementId} value={el.pos} readOnly={readOnly} onChange={(pos) => setEl({ pos })} />}
      {!def.fixed ? (
        <div className="bo-cut__row bo-cut__row--top bo-cut__row--stack">
          <span>{isFree ? 'Décalage (px)' : 'Position'}</span>
          <OffsetEditor value={el.offset} readOnly={readOnly} onChange={(offset) => setEl({ offset })} />
        </div>
      ) : (
        <small className="bo-scn__hint">Position calculée par l’application (suit la 3D).</small>
      )}
    </div>
  );
}

function ScreenElements({ screen, design, onChange, readOnly }: { screen: ScreenId; design: D; onChange: (v: D) => void; readOnly?: boolean }) {
  const selected = useUiSelected();
  const selectMode = useUiSelectMode();
  const list = uiElements(design).filter((e) => e.screens.includes(screen));
  return (
    <div className="bo-scn__wrap">
      <div className="bo-ds__select-bar">
        <Button variant={selectMode ? 'primary' : undefined} on={selectMode} icon={<Icon.target size={15} />} onClick={() => bridge.setUiSelectMode(!selectMode)}>
          {selectMode ? 'Sélection active : cliquez dans l’aperçu' : 'Sélectionner dans l’aperçu'}
        </Button>
      </div>
      {screen === 'tour' && <PanelsEditor screen={screen} design={design} onChange={onChange} readOnly={readOnly} />}
      {screen === 'minimap' && <MinimapPanel design={design} onChange={onChange} readOnly={readOnly} />}
      {isBarScreen(screen) && <BarEditor screen={screen} design={design} onChange={onChange} readOnly={readOnly} />}
      {list.map((def) => {
        const on = selected === def.id;
        const c = design.components[componentOf(design, def.id)];
        const changed = !!design.elements[def.id] && Object.keys(design.elements[def.id]).length > 0;
        return (
          <section key={def.id} data-flash-key={`el:${def.id}`} className={`bo-scn bo-step bo-ds__elrow${on ? ' is-open is-selected' : ''}`}>
            <header className="bo-scn__head bo-step__head">
              <button type="button" className="bo-step__toggle" aria-expanded={on} onClick={() => bridge.setUiSelected(on ? null : def.id)}>
                <span className="bo-step__title">
                  <b>
                    {def.name}
                    {changed && <i className="bo-ds__changed" title="Modifié" />}
                  </b>
                  <small>
                    {KIND_LABEL[def.kind]} · {c?.name ?? '—'}
                  </small>
                </span>
              </button>
              <span className="bo-step__chev" aria-hidden="true">
                <Icon.chevronRight size={16} />
              </span>
            </header>
            <Inspect
              id={`el:${def.id}`}
              open={on}
              close={() => bridge.uiSelected === def.id && bridge.setUiSelected(null)}
              title={def.name}
              subtitle={`${KIND_LABEL[def.kind]} · ${c?.name ?? '—'}`}
              icon={<Icon.target size={15} />}
            >
              <div className="bo-scn__body">
                <ElementEditor elementId={def.id} screen={screen} design={design} onChange={onChange} readOnly={readOnly} />
              </div>
            </Inspect>
          </section>
        );
      })}
    </div>
  );
}

function DesignUI({ value, onChange, readOnly }: { value: D; onChange: (v: D) => void; readOnly?: boolean }) {
  const screen = useUiScreen();
  return screen === 'styles' ? (
    <StylesPanel design={value} onChange={onChange} readOnly={readOnly} />
  ) : (
    <ScreenElements screen={screen} design={value} onChange={onChange} readOnly={readOnly} />
  );
}

export const designField: CustomField<D> = {
  type: 'custom',
  label: 'Design',
  render: ({ value, onChange, readOnly }) => <DesignUI value={value} onChange={onChange} readOnly={readOnly} />,
};
