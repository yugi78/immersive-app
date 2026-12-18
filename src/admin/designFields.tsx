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
  DOCK_SCREENS,
  TIMELINE_ITEM,
  isNode,
  layoutItems,
  layoutOf,
  mapPlanTree,
  nodeLabel,
  stripItem,
  type BarLayout,
  type LAlign,
  type LJustify,
  type LNode,
  type LSize,
  type LZone,
  PIECES,
  LOOSE_PIECES,
  type BarCell,
  type CellAlign,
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
import { useMapFocus } from './mapFields';
import type { MapView } from '../viewer/config/types';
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
export function IconPicker({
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

/**
 * Glisser-déposer d'un élément d'une zone rangée en conteneurs, dans l'aperçu en mode
 * Disposition. L'élément suit le pointeur ; au lâcher, il va dans le conteneur le plus
 * profond sous le pointeur (repère jaune), au rang marqué par le trait d'insertion.
 */
function installTreeDrag(screen: BarScreen, zone: 'top' | 'bottom', get: () => { tree: LNode; setTree: (n: LNode) => void; readOnly?: boolean }) {
  let drag: { el: HTMLElement; item: BarItem; x: number; y: number; moved: boolean; host: HTMLElement; scale: number } | null = null;
  let marker: HTMLDivElement | null = null;
  let target: { path: number[]; before: BarItem | LNode | null } | null = null;
  const clearHl = () => document.querySelectorAll('.bo-drop-target').forEach((x) => x.classList.remove('bo-drop-target'));
  const screenOf = (n: HTMLElement) => n.closest<HTMLElement>('.pv-zone--top')?.dataset.screen ?? n.closest<HTMLElement>('.pv-bar')?.dataset.bar;
  /** Conteneur le plus profond sous le pointeur (sinon le plus proche), et rang d'insertion. */
  const locate = (host: HTMLElement, x: number, y: number) => {
    const nodes = [...host.querySelectorAll<HTMLElement>(`.pv-node[data-zone="${zone}"]`)].filter((n) => n.offsetWidth || n.offsetHeight);
    const dist = (n: HTMLElement) => {
      const r = n.getBoundingClientRect();
      return Math.hypot(x < r.left ? r.left - x : x > r.right ? x - r.right : 0, y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0);
    };
    const depth = (n: HTMLElement) => n.dataset.node!.split('.').length;
    // Sous le pointeur : le plus profond ; sinon le plus proche.
    const inside = nodes.filter((n) => dist(n) === 0);
    const el = inside.length ? inside.reduce((a, b) => (depth(b) > depth(a) ? b : a)) : nodes.reduce((a, b) => (dist(b) < dist(a) ? b : a), nodes[0]);
    if (!el) return null;
    const path = el.dataset.node!.split('.').slice(1).map(Number);
    const tree = get().tree;
    const node = path.reduce<LNode>((n, i) => n.items[i] as LNode, tree);
    const column = el.classList.contains('pv-node--column');
    // Enfants affichés (un bouton peut en produire deux : regroupés), avec leur place dans l'arbre.
    const kids: { ref: BarItem | LNode; r: DOMRect }[] = [];
    for (const k of el.children as HTMLCollectionOf<HTMLElement>) {
      if (k === drag?.el || !(k.offsetWidth || k.offsetHeight)) continue;
      const ref = k.dataset.node ? node.items[Number(k.dataset.node.split('.').pop())] : (k.dataset.item as BarItem | undefined);
      if (ref == null || (kids.length && kids[kids.length - 1].ref === ref)) continue;
      kids.push({ ref, r: k.getBoundingClientRect() });
    }
    const after = column ? kids.findIndex((k) => k.r.top + k.r.height / 2 > y) : kids.findIndex((k) => k.r.left + k.r.width / 2 > x);
    const at = after < 0 ? kids.length : after;
    const box = el.getBoundingClientRect();
    const line = column
      ? { y: kids.length ? (at === 0 ? kids[0].r.top - 5 : kids[at - 1].r.bottom + 5) : box.top + box.height / 2, x: null as number | null }
      : { x: kids.length ? (at === 0 ? kids[0].r.left - 5 : kids[at - 1].r.right + 5) : box.left + box.width / 2, y: null as number | null };
    return { el, path, before: at < kids.length ? kids[at].ref : null, box, line };
  };
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0 || get().readOnly) return;
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-item]');
    const node = el?.closest<HTMLElement>('.pv-node');
    if (!el || !node || node.dataset.zone !== zone || !el.closest('.bo-stage.is-guides')) return;
    if (screenOf(node) !== screen) return;
    const host = node.closest<HTMLElement>('.pv-zone, .pv-dock');
    if (!host) return;
    // Pas d'autre geste (bonhomme, orbite) pendant qu'on range.
    e.stopPropagation();
    e.preventDefault();
    const r = el.getBoundingClientRect();
    drag = { el, item: el.dataset.item as BarItem, x: e.clientX, y: e.clientY, moved: false, host, scale: r.width / (el.offsetWidth || r.width) || 1 };
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
  };
  const onMove = (e: PointerEvent) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 6) return;
    drag.moved = true;
    drag.el.classList.add('bo-dragging');
    drag.el.style.transform = `translate(${dx / drag.scale}px, ${dy / drag.scale}px)`;
    const t = locate(drag.host, e.clientX, e.clientY);
    clearHl();
    if (!t) return;
    target = { path: t.path, before: t.before };
    t.el.classList.add('bo-drop-target');
    if (!marker) {
      marker = document.createElement('div');
      marker.className = 'bo-drop-line';
      document.body.appendChild(marker);
    }
    if (t.line.y != null) {
      marker.style.left = `${t.box.left - 4}px`;
      marker.style.top = `${t.line.y - 1.5}px`;
      marker.style.width = `${Math.max(t.box.width, 30) + 8}px`;
      marker.style.height = '3px';
    } else {
      marker.style.left = `${t.line.x! - 1.5}px`;
      marker.style.top = `${t.box.top - 4}px`;
      marker.style.width = '';
      marker.style.height = `${Math.max(t.box.height, 30) + 8}px`;
    }
  };
  const onUp = () => {
    window.removeEventListener('pointermove', onMove, true);
    window.removeEventListener('pointerup', onUp, true);
    const d = drag;
    drag = null;
    marker?.remove();
    marker = null;
    clearHl();
    if (!d) return;
    d.el.classList.remove('bo-dragging');
    d.el.style.transform = '';
    if (!d.moved || !target) return;
    // Le clic qui suit le lâcher ne déclenche pas le bouton.
    const swallow = (ev: Event) => {
      ev.stopPropagation();
      ev.preventDefault();
    };
    window.addEventListener('click', swallow, { capture: true, once: true });
    window.setTimeout(() => window.removeEventListener('click', swallow, true), 300);
    const t = target;
    target = null;
    if (t.before === d.item) return;
    const { tree, setTree } = get();
    // Copie de l'arbre ; le conteneur visé et le repère « avant » y sont retrouvés avant de
    // retirer l'élément (le retrait décale les rangs, pas l'identité des conteneurs).
    const next = structuredClone(tree);
    const at = (r: LNode) => t.path.reduce<LNode>((n, i) => n.items[i] as LNode, r);
    const dest = at(next);
    const bi = t.before == null ? -1 : at(tree).items.indexOf(t.before);
    const ref = bi < 0 ? null : dest.items[bi];
    const strip = (n: LNode) => {
      n.items = n.items.filter((x) => x !== d.item);
      n.items.forEach((x) => isNode(x) && strip(x));
    };
    strip(next);
    const pos = ref == null ? -1 : dest.items.indexOf(ref);
    if (pos < 0) dest.items.push(d.item);
    else dest.items.splice(pos, 0, d.item);
    setTree(next);
  };
  document.addEventListener('pointerdown', onDown, true);
  return () => {
    document.removeEventListener('pointerdown', onDown, true);
    window.removeEventListener('pointermove', onMove, true);
    window.removeEventListener('pointerup', onUp, true);
    marker?.remove();
    clearHl();
  };
}

/** Choix segmenté (alignement, position verticale d'un compartiment). */
function Seg<T extends string>({ value, options, onChange, disabled }: { value: T; options: { id: T; label: string; title: string }[]; onChange: (v: T) => void; disabled?: boolean }) {
  return (
    <div className="bo-seg" role="radiogroup">
      {options.map((o) => (
        <button key={o.id} type="button" role="radio" aria-checked={value === o.id} className={value === o.id ? 'is-on' : ''} title={o.title} disabled={disabled} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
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
  const setBar = (b: BarConfig) => onChange({ ...design, bars: { ...design.bars, [screen]: b } });
  // Parcours et visite : la frise est un élément de la zone du bas (à placer où l'on veut).
  const dockScreen = DOCK_SCREENS.includes(screen);
  const options: { id: BarItem; name: string }[] = [
    ...BAR_ACTIONS.filter((a) => !a.screens || a.screens.includes(screen)).map((a) => ({ id: a.id as BarItem, name: a.name })),
    ...design.buttons.map((b) => ({ id: `btn:${b.id}` as BarItem, name: `Bouton « ${b.label || 'sans texte'} »` })),
    ...PIECES.filter((p) => p.screens.includes(screen)).map((p) => ({ id: `p:${p.id}` as BarItem, name: p.name })),
    ...(dockScreen ? [{ id: TIMELINE_ITEM as BarItem, name: screen === 'tour' ? 'Frise des œuvres (avancement)' : 'Frise du parcours (avancement)' }] : []),
  ];
  const name = (id: BarItem) => options.find((a) => a.id === id)?.name ?? id;
  const device = useDevice();
  // On modifie la disposition de l'appareil de l'aperçu (écran large ou mobile).
  const em = device === 'mobile';
  type ZK = 'top' | 'bottom';
  // Carte : disposition commune, ou propre à une vue (« plan »), rangée dans cette vue.
  const mapViews = usePuck((st) => (st.appState.data.root?.props as { mapViews?: MapView[] } | undefined)?.mapViews) ?? [];
  const dispatch = usePuck((st) => st.dispatch);
  const [plan, setPlan] = useState(-1);
  const planView = screen === 'map' && plan >= 0 ? mapViews[plan] : undefined;
  const shown = useMapFocus().view;
  /** Vue modifiée : sa disposition propre ; les anciens masqués de la vue y deviennent des éléments masqués. */
  const putPlan = (i: number, layout: BarLayout | undefined) =>
    dispatch({
      type: 'setData',
      recordHistory: true,
      data: (prev) => {
        const props = (prev.root?.props ?? {}) as Record<string, unknown> & { mapViews?: MapView[] };
        const views = [...(props.mapViews ?? [])];
        const { hud: _h, compass: _c, coords: _o, layout: _l, ...rest } = views[i];
        // Avec ou sans disposition propre, ses anciens masqués n'ont plus cours (ils y sont).
        views[i] = (layout ? { ...rest, layout } : rest) as MapView;
        return { ...prev, root: { ...prev.root, props: { ...props, mapViews: views } as typeof prev.root.props } };
      },
    });
  const treeOfDev = (k: ZK, mobile: boolean) => (planView ? mapPlanTree(bar, planView, k, mobile) : layoutOf(bar, k, mobile, screen));
  const treeOf = (k: ZK) => treeOfDev(k, em);
  /**
   * Disposition complète à enregistrer : les zones modifiées, et l'autre appareil figé tel
   * qu'il s'affichait (vue de la carte : toutes ses zones, ses anciens masqués compris).
   */
  const withFrozen = (changed: Partial<BarLayout>): BarLayout => {
    const layout: BarLayout = { ...((planView ? planView.layout : bar.layout) ?? {}), ...changed };
    const zones: ZK[] = planView ? ['top', 'bottom'] : (['top', 'bottom'] as ZK[]).filter((z) => changed[z] || changed[`${z}Mobile` as LZone]);
    for (const z of zones)
      for (const mob of [false, true]) {
        const key = (mob ? `${z}Mobile` : z) as LZone;
        if (!layout[key]) layout[key] = structuredClone(treeOfDev(z, mob));
      }
    return layout;
  };
  const putLayout = (layout: BarLayout) => (planView ? putPlan(plan, layout) : setBar({ ...bar, layout }));
  /**
   * Enregistre l'arbre d'une zone pour l'appareil de l'aperçu ; l'autre appareil garde
   * l'affichage qu'il avait (son arbre déduit est figé s'il n'en avait pas).
   */
  const saveTree = (k: ZK, next: LNode) => putLayout(withFrozen({ [(em ? `${k}Mobile` : k) as LZone]: next }));
  /** Modifie une copie de l'arbre d'une zone, puis l'enregistre. */
  const edit = (k: ZK, f: (root: LNode) => void) => {
    const r = structuredClone(treeOf(k));
    f(r);
    saveTree(k, r);
  };
  const at = (root: LNode, p: number[]) => p.reduce<LNode>((n, i) => n.items[i] as LNode, root);
  const trees = { top: treeOf('top'), bottom: treeOf('bottom') };
  // Déjà placés (sur cet appareil) : dans un des deux arbres, ou en placement libre.
  const placed = [...layoutItems(trees.top), ...layoutItems(trees.bottom), ...(bar.free ?? [])];
  const free = options.filter((a) => !placed.includes(a.id));
  // Éléments de la carte encore à leur place d'origine (dans aucun conteneur).
  const loose = PIECES.filter((p) => LOOSE_PIECES.includes(p.id) && p.screens.includes(screen) && !placed.includes(`p:${p.id}`));
  // Glisser-déposer dans l'aperçu (mode Disposition) : dernières valeurs pour les écouteurs.
  const dragRef = useRef({ top: { tree: trees.top, setTree: (n: LNode) => saveTree('top', n), readOnly }, bottom: { tree: trees.bottom, setTree: (n: LNode) => saveTree('bottom', n), readOnly } });
  dragRef.current = { top: { tree: trees.top, setTree: (n: LNode) => saveTree('top', n), readOnly }, bottom: { tree: trees.bottom, setTree: (n: LNode) => saveTree('bottom', n), readOnly } };
  useEffect(() => {
    const a = installTreeDrag(screen, 'bottom', () => dragRef.current.bottom);
    const b = installTreeDrag(screen, 'top', () => dragRef.current.top);
    return () => {
      a();
      b();
    };
  }, [screen]);
  const move = (g: BarGroup, i: number, to: number) => {
    const list = bar[g];
    if (to < 0 || to >= list.length) return;
    const next = [...list];
    const [x] = next.splice(i, 1);
    next.splice(to, 0, x);
    set({ [g]: next });
  };
  /** Nouveau bouton : en placement libre, ou à la fin d'un conteneur. */
  const create = (where: 'free' | { k: ZK; path: number[] }) => {
    const id = newId('b');
    const item = `btn:${id}` as BarItem;
    let nextBar: BarConfig;
    if (where === 'free') nextBar = { ...bar, free: [...(bar.free ?? []), item] };
    else {
      const r = structuredClone(treeOf(where.k));
      at(r, where.path).items.push(item);
      const layout = withFrozen({ [(em ? `${where.k}Mobile` : where.k) as LZone]: r });
      nextBar = planView ? bar : { ...bar, layout };
      if (planView) putPlan(plan, layout);
    }
    onChange({
      ...design,
      buttons: [...design.buttons, { id, label: 'Nouveau bouton', shape: 'pill', target: { kind: 'tour' } }],
      bars: { ...design.bars, [screen]: nextBar },
    });
    setEditing(id);
  };
  const remove = (id: string) => {
    const item = `btn:${id}` as BarItem;
    const cellsOut = (l?: BarCell[]) => l?.map((c) => ({ ...c, items: c.items.filter((x) => x !== item) }));
    const bars = Object.fromEntries(
      Object.entries(design.bars).map(([k, v]) => [
        k,
        {
          ...v,
          left: v.left.filter((x) => x !== item),
          center: v.center.filter((x) => x !== item),
          right: v.right.filter((x) => x !== item),
          free: (v.free ?? []).filter((x) => x !== item),
          corner: v.corner === item ? null : v.corner,
          top: v.top === item ? null : v.top,
          ...(v.cells ? { cells: cellsOut(v.cells) } : {}),
          ...(v.cellsMobile ? { cellsMobile: cellsOut(v.cellsMobile) } : {}),
          ...(v.topCells ? { topCells: cellsOut(v.topCells) } : {}),
          ...(v.topCellsMobile ? { topCellsMobile: cellsOut(v.topCellsMobile) } : {}),
          ...(v.layout ? { layout: Object.fromEntries(Object.entries(v.layout).map(([z, n]) => [z, stripItem(n, item)])) } : {}),
        },
      ]),
    ) as D['bars'];
    const elements = { ...design.elements };
    delete elements[buttonElementId(id)];
    onChange({ ...design, buttons: design.buttons.filter((x) => x.id !== id), bars, elements });
    setEditing(null);
  };
  /** Ligne d'un élément : nom, fiche (bouton créé), ordre, déplacement, retrait. */
  const itemRow = (
    a: BarItem,
    num: number | string,
    ctl: { up?: () => void; down?: () => void; arrows: boolean; remove: () => void; upTitle?: string; downTitle?: string; extra?: React.ReactNode; hidden?: boolean; toggle?: () => void },
  ) => {
    const custom = a.startsWith('btn:') ? a.slice(4) : null;
    const open = !!custom && editing === custom;
    return (
      <div key={a} className={`bo-bar__item${open ? ' is-selected' : ''}${ctl.hidden ? ' is-off' : ''}`}>
        <div className="bo-ds__row bo-bar__row">
          <span className="bo-num">{num}</span>
          {custom ? (
            <button type="button" className="bo-bar__name is-link" title="Texte, forme et destination (panneau de droite)" onClick={() => setEditing(open ? null : custom)}>
              {name(a)}
            </button>
          ) : (
            <span className="bo-bar__name">{name(a)}</span>
          )}
          {custom && <Button variant="ghost" on={open} icon={<Icon.text size={15} />} title="Texte, forme et destination" disabled={readOnly} onClick={() => setEditing(open ? null : custom)} />}
          {ctl.arrows && (
            <span className="bo-shot__order">
              <button type="button" aria-label={ctl.upTitle ?? 'Avant'} title={ctl.upTitle ?? 'Avant'} disabled={readOnly || !ctl.up} onClick={() => ctl.up?.()}>
                <Icon.chevronUp size={14} />
              </button>
              <button type="button" aria-label={ctl.downTitle ?? 'Après'} title={ctl.downTitle ?? 'Après'} disabled={readOnly || !ctl.down} onClick={() => ctl.down?.()}>
                <Icon.chevronDown size={14} />
              </button>
            </span>
          )}
          {ctl.extra}
          {ctl.toggle && (
            <Button
              variant="ghost"
              on={ctl.hidden}
              icon={ctl.hidden ? <Icon.eyeOff size={15} /> : <Icon.eye size={15} />}
              title={ctl.hidden ? 'Masqué : gardé à sa place, pas affiché (cliquer pour l’afficher)' : 'Masquer (gardé à sa place, pour le réafficher plus tard)'}
              disabled={readOnly}
              onClick={ctl.toggle}
            />
          )}
          <Button variant="ghost" icon={<Icon.trash size={15} />} title="Retirer de cet écran" disabled={readOnly} onClick={ctl.remove} />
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
  /** Ajout d'un élément : en placement libre, ou à la fin d'un conteneur. */
  const adder = (where: 'free' | { k: ZK; path: number[] }, label: string) => (
    <label className="bo-cut__row">
      <span>{label}</span>
      <select
        className="bo-input"
        value=""
        disabled={readOnly}
        onChange={(e) => {
          const v = e.currentTarget.value as BarItem;
          if (!v) return;
          if ((v as string) === '__new') create(where);
          else if (where === 'free') set({ free: [...(bar.free ?? []), v] });
          else edit(where.k, (r) => at(r, where.path).items.push(v));
        }}
      >
        <option value="">Ajouter…</option>
        {/* Pièces (titre, fiche, éléments de la carte) et frise : seulement dans un conteneur. */}
        {free
          .filter((a) => where !== 'free' || (!a.id.startsWith('p:') && a.id !== TIMELINE_ITEM))
          .map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        <option value="__new">＋ Nouveau bouton (destination au choix)…</option>
      </select>
    </label>
  );
  /** Conteneurs d'une zone (chemins et repères), pour « Déplacer vers… ». */
  const containers = (k: ZK, root: LNode, path: number[] = []): { path: number[]; label: string }[] => [
    { path, label: nodeLabel(k, path) + (at(root, path).name ? ` · ${at(root, path).name}` : '') },
    ...at(root, path).items.flatMap((x, i) => (isNode(x) ? containers(k, root, [...path, i]) : [])),
  ];
  const same = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i]);
  const inside = (p: number[], of: number[]) => p.length >= of.length && of.every((x, i) => x === p[i]);
  /** « Déplacer vers… » : dans un autre conteneur (à la fin), de cette zone ou de l'autre. */
  const mover = (k: ZK, from: number[], index: number, isContainer: boolean) => {
    const self = [...from, index];
    const dests = (['top', 'bottom'] as ZK[]).flatMap((z) =>
      containers(z, trees[z])
        .filter((c) => !(z === k && same(c.path, from)) && !(isContainer && z === k && inside(c.path, self)))
        .map((c) => ({ ...c, z })),
    );
    return (
      <select
        className="bo-input bo-node__move"
        value=""
        disabled={readOnly}
        title="Déplacer dans un autre conteneur (à la fin)"
        onChange={(e) => {
          const d = dests[Number(e.currentTarget.value)];
          if (!d) return;
          const src = structuredClone(trees[k]);
          const [x] = at(src, from).items.splice(index, 1);
          if (d.z === k) {
            // Même zone : le retrait a pu décaler le chemin de la destination.
            const p = [...d.path];
            if (p.length > from.length && same(p.slice(0, from.length), from) && p[from.length] > index) p[from.length]--;
            at(src, p).items.push(x);
            saveTree(k, src);
          } else {
            const dst = structuredClone(trees[d.z]);
            at(dst, d.path).items.push(x);
            // Masqué : il le reste dans l'autre zone (éléments masqués de la zone).
            const moved = isNode(x) ? [] : [x];
            for (const a of moved)
              if (src.hide?.includes(a)) {
                src.hide = src.hide.filter((y) => y !== a);
                if (!src.hide.length) delete src.hide;
                dst.hide = [...(dst.hide ?? []), a];
              }
            // Les deux zones changent ensemble.
            const keyOf = (z: ZK) => (em ? `${z}Mobile` : z) as LZone;
            putLayout(withFrozen({ [keyOf(k)]: src, [keyOf(d.z)]: dst }));
          }
        }}
      >
        <option value="">⇄</option>
        {dests.map((d, i) => (
          <option key={i} value={i}>
            {d.label}
          </option>
        ))}
      </select>
    );
  };
  const SIZE_KINDS = [
    { id: 'auto', label: 'Auto' },
    { id: '%', label: '%' },
    { id: 'fr', label: 'Parts' },
    { id: 'px', label: 'px' },
  ] as const;
  /** Largeur d'un enfant dans un conteneur en ligne. */
  const sizeField = (k: ZK, path: number[], size?: LSize) => {
    const m = /^(\d+(?:\.\d+)?)(%|fr|px)$/.exec(size ?? '');
    const kind = m ? m[2] : 'auto';
    const num = m ? Number(m[1]) : 0;
    const put = (kd: string, v: number) =>
      edit(k, (r) => {
        const n = at(r, path);
        if (kd === 'auto') delete n.size;
        else n.size = `${Math.max(0, v)}${kd}` as LSize;
      });
    const DEF: Record<string, number> = { '%': 50, fr: 1, px: 200 };
    return (
      <span className="bo-node__size" title="Largeur dans le conteneur en ligne : à sa taille (auto), en % de la largeur, en parts de la place restante, ou en pixels">
        <span>Largeur</span>
        <select className="bo-input" value={kind} disabled={readOnly} onChange={(e) => put(e.currentTarget.value, DEF[e.currentTarget.value] ?? 0)}>
          {SIZE_KINDS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
        {kind !== 'auto' && (
          <input
            className="bo-input"
            type="number"
            min={0}
            max={kind === '%' ? 100 : kind === 'fr' ? 12 : 2000}
            step={kind === 'fr' ? 0.5 : 1}
            value={num}
            disabled={readOnly}
            onChange={(e) => put(kind, Number(e.currentTarget.value) || 0)}
          />
        )}
      </span>
    );
  };
  /** Un conteneur : ses réglages, ses enfants (éléments et conteneurs), ses ajouts. */
  const nodeView = (k: ZK, root: LNode, path: number[], parent?: LNode): React.ReactNode => {
    const n = at(root, path);
    const idx = path[path.length - 1];
    const ppath = path.slice(0, -1);
    const row = n.dir === 'row';
    const patch = (f: (x: LNode) => void) => edit(k, (r) => f(at(r, path)));
    const swap = (d: -1 | 1) =>
      edit(k, (r) => {
        const list = at(r, ppath).items;
        [list[idx], list[idx + d]] = [list[idx + d], list[idx]];
      });
    return (
      <div key={path.join('.')} className={`bo-cell bo-node${path.length ? '' : ' is-root'}${n.off ? ' is-off' : ''}`}>
        <div className="bo-cell__head">
          <span className="bo-cell__num" title="Repère dans l'aperçu (bouton « Disposition »)">
            {nodeLabel(k, path)}
          </span>
          <Seg<'row' | 'column'>
            value={n.dir}
            options={[
              { id: 'row', label: '⇢', title: 'En ligne : côte à côte' },
              { id: 'column', label: '⇣', title: 'Empilés : les uns sous les autres (chaque conteneur prend toute la largeur)' },
            ]}
            disabled={readOnly}
            onChange={(d) => patch((x) => (x.dir = d))}
          />
          <Seg<LJustify>
            value={n.justify ?? 'start'}
            options={[
              { id: 'start', label: row ? '⇤' : '⤒', title: row ? 'Au début (à gauche)' : 'Au début (en haut)' },
              { id: 'center', label: '●', title: 'Au centre' },
              { id: 'end', label: row ? '⇥' : '⤓', title: row ? 'À la fin (à droite)' : 'À la fin (en bas)' },
              { id: 'between', label: '⟷', title: 'Espacés : le premier au début, le dernier à la fin' },
            ]}
            disabled={readOnly}
            onChange={(j) => patch((x) => (j === 'start' ? delete x.justify : (x.justify = j)))}
          />
          {parent && (
            <span className="bo-shot__order">
              <button type="button" title={parent.dir === 'row' ? 'Vers la gauche' : 'Vers le haut'} disabled={readOnly || idx === 0} onClick={() => swap(-1)}>
                <Icon.chevronUp size={14} />
              </button>
              <button type="button" title={parent.dir === 'row' ? 'Vers la droite' : 'Vers le bas'} disabled={readOnly || idx >= parent.items.length - 1} onClick={() => swap(1)}>
                <Icon.chevronDown size={14} />
              </button>
            </span>
          )}
          {parent && (
            <Button
              variant="ghost"
              on={!!n.off}
              icon={n.off ? <Icon.eyeOff size={15} /> : <Icon.eye size={15} />}
              title={n.off ? 'Masqué avec tout son contenu (cliquer pour l’afficher)' : 'Masquer ce conteneur et son contenu (gardés, pour les réafficher plus tard)'}
              disabled={readOnly}
              onClick={() => patch((x) => (x.off ? delete x.off : (x.off = true)))}
            />
          )}
          {parent && (
            <Button
              variant="ghost"
              icon={<Icon.trash size={15} />}
              title="Retirer ce conteneur (son contenu reste, à sa place)"
              disabled={readOnly}
              onClick={() =>
                edit(k, (r) => {
                  const list = at(r, ppath).items;
                  list.splice(idx, 1, ...(list[idx] as LNode).items);
                })
              }
            />
          )}
        </div>
        <div className="bo-node__opts">
          {parent?.dir === 'row' && sizeField(k, path, n.size)}
          <span className="bo-node__size" title={row ? 'Alignement des enfants sur la hauteur' : 'Alignement des éléments sur la largeur (les conteneurs prennent toute la largeur)'}>
            <span>Alignement</span>
            <select
              className="bo-input"
              value={n.align ?? ''}
              disabled={readOnly}
              onChange={(e) => {
                const v = e.currentTarget.value as LAlign | '';
                patch((x) => (v ? (x.align = v) : delete x.align));
              }}
            >
              <option value="">Auto</option>
              <option value="start">{row ? 'En haut' : 'À gauche'}</option>
              <option value="center">{row ? 'Au milieu' : 'Au centre'}</option>
              <option value="end">{row ? 'En bas' : 'À droite'}</option>
              <option value="stretch">{row ? 'Étirés (même hauteur)' : 'Étirés (toute la largeur)'}</option>
            </select>
          </span>
          <span className="bo-node__size" title="Écart entre les enfants, en pixels (vide : celui du style)">
            <span>Écart</span>
            <input
              className="bo-input"
              type="number"
              min={0}
              max={80}
              placeholder="auto"
              value={n.gap ?? ''}
              disabled={readOnly}
              onChange={(e) => {
                const v = e.currentTarget.value;
                patch((x) => (v === '' ? delete x.gap : (x.gap = Math.min(80, Math.max(0, Math.round(Number(v)))))));
              }}
            />
          </span>
          {parent && (
            <label className="bo-node__size" title="Ne réserve pas sa place : posé par-dessus les autres, contre le bord de son conteneur">
              <input type="checkbox" checked={!!n.over} disabled={readOnly} onChange={(e) => patch((x) => (e.currentTarget.checked ? (x.over = true) : delete x.over))} />
              <span>Par-dessus</span>
            </label>
          )}
          <input
            className="bo-input bo-node__name"
            placeholder="Nom (repère)"
            value={n.name ?? ''}
            maxLength={40}
            disabled={readOnly}
            onChange={(e) => {
              const v = e.currentTarget.value;
              patch((x) => (v ? (x.name = v) : delete x.name));
            }}
          />
          {parent && mover(k, ppath, idx, true)}
        </div>
        {n.items.map((x, i) =>
          isNode(x)
            ? nodeView(k, root, [...path, i], n)
            : itemRow(x, i + 1, {
                arrows: true,
                up: i > 0 ? () => edit(k, (r) => { const l = at(r, path).items; [l[i - 1], l[i]] = [l[i], l[i - 1]]; }) : undefined,
                down: i < n.items.length - 1 ? () => edit(k, (r) => { const l = at(r, path).items; [l[i + 1], l[i]] = [l[i], l[i + 1]]; }) : undefined,
                upTitle: row ? 'Vers la gauche' : 'Vers le haut',
                downTitle: row ? 'Vers la droite' : 'Vers le bas',
                remove: () =>
                  edit(k, (r) => {
                    at(r, path).items.splice(i, 1);
                    if (r.hide?.includes(x)) r.hide = r.hide.filter((y) => y !== x);
                    if (r.hide && !r.hide.length) delete r.hide;
                  }),
                extra: mover(k, path, i, false),
                hidden: !!root.hide?.includes(x),
                toggle: () =>
                  edit(k, (r) => {
                    const h = r.hide ?? [];
                    r.hide = h.includes(x) ? h.filter((y) => y !== x) : [...h, x];
                    if (!r.hide.length) delete r.hide;
                  }),
              }),
        )}
        {adder({ k, path }, n.items.length ? 'Ajouter ici' : 'Vide')}
        <div className="bo-scn__bar">
          <Button
            variant="ghost"
            icon={<Icon.plus size={15} />}
            disabled={readOnly || n.items.length >= 12 || path.length >= 4}
            title={row ? 'Ajoute un conteneur empilé à la fin (ex. : titre et auteur l’un sous l’autre)' : 'Ajoute un conteneur en ligne à la fin (ex. : deux boutons côte à côte)'}
            onClick={() => patch((x) => x.items.push({ dir: row ? 'column' : 'row', items: [] }))}
          >
            Conteneur
          </Button>
        </div>
      </div>
    );
  };
  /** Une zone (haut ou bas) : son arbre pour l'appareil de l'aperçu. */
  const treeBlock = (k: ZK) => {
    const top = k === 'top';
    const own = !!(planView ? planView.layout : bar.layout)?.[(em ? `${k}Mobile` : k) as LZone];
    return (
      <div className="bo-bar__group bo-cells" data-zone={k}>
        <div className="bo-scn__sub">
          <b>{top ? 'Zone · haut' : 'Zone · bas'}</b>
          <small>
            {top
              ? screen === 'tour'
                ? 'Titre, auteur, Découvrir, Partager et fiche s’y rangent comme les boutons ; la fiche suit ce qui la précède et s’arrête avant les commandes du bas.'
                : 'Contre le haut de l’écran.'
              : dockScreen
                ? 'Contre le bas de l’écran ; la frise y est un élément comme les autres.'
                : 'Contre le bas de l’écran.'}{' '}
            Un conteneur range ses enfants en ligne (⇢, chacun avec sa largeur) ou empilés (⇣, chacun sur toute la largeur) ; il peut contenir d’autres conteneurs. Repères {top ? 'H' : 'B'}… dans l’aperçu (bouton « Disposition »), où l’on peut aussi glisser les éléments.
          </small>
          {top && loose.length > 0 && (
            <small className="bo-cells__loose">À leur place d’origine (ajoutez-les à un conteneur, en haut ou en bas, pour les ranger) : {loose.map((p) => p.name).join(' · ')}</small>
          )}
        </div>
        <div className={`bo-cells__dev${em ? ' is-mobile' : ''}`}>
          {em ? 'Disposition du mobile' : 'Disposition de l’écran large'} (changez l’appareil de l’aperçu pour l’autre){own ? '' : ' · déduite des anciens réglages'}
        </div>
        {em && (
          <div className="bo-scn__bar">
            <Button
              variant="ghost"
              disabled={readOnly}
              title="Le mobile reprend la disposition de l’écran large (modifiable ensuite)"
              onClick={() => saveTree(k, structuredClone(layoutOf(bar, k, false, screen)))}
            >
              Reprendre celle de l’écran large
            </Button>
          </div>
        )}
        {nodeView(k, trees[k], [])}
      </div>
    );
  };
  const unused = design.buttons.filter((b) => !Object.values(design.bars).some((v) => barItems(v).includes(`btn:${b.id}`)));
  return (
    <div className="bo-scn__section" data-flash-key={`bar:${screen}`}>
      <div className="bo-scn__sechead">
        <b>Disposition de l’écran</b>
        <small>Zones du haut et du bas en conteneurs, placement libre ; chaque élément une seule fois par écran</small>
      </div>
      {screen === 'map' && mapViews.length > 0 && (
        <div className="bo-bar__group bo-plan">
          <label className="bo-cut__row">
            <span>
              Plan
              <small className="bo-scn__hint"> disposition commune, ou propre à une vue</small>
            </span>
            <select
              className="bo-input"
              value={plan}
              onChange={(e) => {
                const i = Number(e.currentTarget.value);
                setPlan(i);
                // L'aperçu montre la vue choisie.
                if (i >= 0) bridge.viewer?.map.open(i);
              }}
            >
              <option value={-1}>Tous les plans (disposition commune)</option>
              {mapViews.map((v, i) => (
                <option key={i} value={i}>
                  {v.name || `Vue ${i + 1}`}
                  {v.layout ? ' · disposition propre' : ''}
                </option>
              ))}
            </select>
          </label>
          {planView ? (
            <>
              <small className="bo-scn__hint">
                {planView.layout
                  ? 'Cette vue a sa propre disposition : la disposition commune ne la change plus.'
                  : 'Cette vue suit la disposition commune ; une modification ici lui crée sa propre disposition (les éléments qu’elle masquait déjà y sont masqués).'}
              </small>
              {planView.layout && (
                <div className="bo-scn__bar">
                  <Button variant="ghost" icon={<Icon.undo size={15} />} disabled={readOnly} title="Cette vue reprend la disposition commune de la carte" onClick={() => putPlan(plan, undefined)}>
                    Reprendre la disposition commune
                  </Button>
                </div>
              )}
            </>
          ) : (
            mapViews.some((v) => v.layout) && (
              <small className="bo-scn__hint">
                Sans effet sur les vues qui ont leur propre disposition : {mapViews.flatMap((v, i) => (v.layout ? [v.name || `Vue ${i + 1}`] : [])).join(', ')}
                {shown >= 0 && mapViews[shown]?.layout ? ' (dont celle affichée dans l’aperçu)' : ''}.
              </small>
            )
          )}
        </div>
      )}
      {treeBlock('top')}
      {treeBlock('bottom')}
      <div className="bo-bar__group">
        <div className="bo-scn__sub">
          <b>{groupLabel(screen, 'free')}</b>
        </div>
        {(bar.free ?? []).map((a, i) =>
          itemRow(a, i + 1, {
            arrows: true,
            up: i > 0 ? () => move('free', i, i - 1) : undefined,
            down: i < (bar.free ?? []).length - 1 ? () => move('free', i, i + 1) : undefined,
            remove: () => set({ free: (bar.free ?? []).filter((x) => x !== a) }),
          }),
        )}
        {adder('free', (bar.free ?? []).length ? 'Ajouter ici' : 'Vide')}
        {(bar.free ?? []).length > 0 && (
          <small className="bo-scn__hint">Position de chacun : sélectionnez-le dans l’aperçu et glissez-le, ou réglez-la (en % de l’écran) dans sa fiche ci-dessous ; une position par appareil.</small>
        )}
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
      <div className="bo-scn__bar" hidden={!!planView}>
        <Button
          variant="ghost"
          icon={<Icon.undo size={15} />}
          disabled={readOnly}
          title="Remet les éléments de cet écran comme à l’origine (les boutons créés restent dans la liste)"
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

/** Textes de la carte (réglages de l'écran, enregistrés avec lui) : élément « Titre et consigne ». */
function MapTexts({ readOnly }: { readOnly?: boolean }) {
  type P = { mapTitle?: string; mapSubtitle?: string; mapHint?: string };
  const props = usePuck((st) => st.appState.data.root?.props) as P | undefined;
  const dispatch = usePuck((st) => st.dispatch);
  const set = (k: keyof P, v: string) =>
    dispatch({ type: 'setData', recordHistory: true, data: (prev) => ({ ...prev, root: { ...prev.root, props: { ...(prev.root?.props ?? {}), [k]: v } } }) });
  const row = (k: keyof P, label: string, area = false) => (
    <label className="bo-cut__row bo-cut__row--top bo-cut__row--stack">
      <span>{label}</span>
      {area ? (
        <textarea className="bo-input" rows={3} value={props?.[k] ?? ''} disabled={readOnly} onChange={(e) => set(k, e.currentTarget.value)} />
      ) : (
        <input className="bo-input" value={props?.[k] ?? ''} disabled={readOnly} onChange={(e) => set(k, e.currentTarget.value)} />
      )}
    </label>
  );
  return (
    <>
      {row('mapTitle', 'Titre')}
      {row('mapSubtitle', 'Sous-titre (souligné)')}
      {row('mapHint', 'Consigne', true)}
    </>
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
      {elementId === 'maptitle' && <MapTexts readOnly={readOnly} />}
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
      {elementId === 'focusarrow' && (
        <>
          <label className="bo-cut__row">
            <span>Taille (px)</span>
            <input className="bo-input" type="number" min={8} max={200} step={1} value={el.arrowSize ?? 44} disabled={readOnly} onChange={(e) => { const n = Number(e.currentTarget.value); if (Number.isFinite(n)) setEl({ arrowSize: Math.min(200, Math.max(8, Math.round(n))) }); }} />
          </label>
          <label className="bo-cut__row">
            <span>Contour blanc (px)</span>
            <input className="bo-input" type="number" min={0} max={20} step={0.5} value={el.arrowOutline ?? 3} disabled={readOnly} onChange={(e) => { const n = Number(e.currentTarget.value); if (Number.isFinite(n)) setEl({ arrowOutline: Math.min(20, Math.max(0, n)) }); }} />
          </label>
        </>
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
