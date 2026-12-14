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
  barCells,
  barItems,
  withCells,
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

/**
 * Glisser-déposer d'un bouton de la zone du bas, dans l'aperçu en mode Disposition.
 * Le bouton suit le pointeur ; au lâcher, il s'aimante au compartiment sous le pointeur
 * (repère jaune et trait d'insertion), ou crée un compartiment dans une colonne vide.
 */
function installBarDrag(screen: BarScreen, get: () => { cells: BarCell[]; setCells: (c: BarCell[]) => void; readOnly?: boolean }) {
  const COLS: [string, CellAlign][] = [
    ['.pv-zone__side--l', 'start'],
    ['.pv-zone__mid', 'center'],
    ['.pv-zone__side--r', 'end'],
  ];
  let drag: { el: HTMLElement; item: BarItem; x: number; y: number; moved: boolean; zone: HTMLElement; scale: number } | null = null;
  let marker: HTMLDivElement | null = null;
  let target: { cell: number | null; align: CellAlign; at: number; hl: HTMLElement | null } | null = null;
  const clearHl = () => document.querySelectorAll('.bo-drop-target').forEach((x) => x.classList.remove('bo-drop-target'));
  /** Compartiment et rang d'insertion sous le pointeur. */
  const locate = (zone: HTMLElement, x: number) => {
    // Près d'un bord de la zone : la colonne de ce bord, même étroite ou vide.
    const zr0 = zone.getBoundingClientRect();
    const edge = Math.min(56, zr0.width * 0.12);
    const byEdge = x < zr0.left + edge ? 0 : x > zr0.right - edge ? 2 : -1;
    let col =
      byEdge >= 0
        ? { el: zone.querySelector<HTMLElement>(COLS[byEdge][0])!, align: COLS[byEdge][1] }
        : COLS.map(([sel, align]) => ({ el: zone.querySelector<HTMLElement>(sel)!, align })).find((c) => {
            const r = c.el.getBoundingClientRect();
            return x >= r.left && x <= r.right;
          });
    if (!col) {
      const zr = zone.getBoundingClientRect();
      col = { el: zone.querySelector<HTMLElement>(x < zr.left + zr.width / 2 ? COLS[0][0] : COLS[2][0])!, align: x < zr.left + zr.width / 2 ? 'start' : 'end' };
    }
    const cellEls = [...col.el.querySelectorAll<HTMLElement>('[data-cell]')];
    const nums = [...new Set(cellEls.map((c) => Number(c.dataset.cell)))];
    if (!nums.length) return { cell: null, align: col.align, at: 0, hl: col.el, lineX: null as number | null, box: col.el.getBoundingClientRect() };
    // Le compartiment le plus proche horizontalement.
    const dist = (n: number) =>
      Math.min(
        ...cellEls
          .filter((c) => Number(c.dataset.cell) === n)
          .map((c) => {
            const r = c.getBoundingClientRect();
            return x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
          }),
      );
    const n = nums.reduce((a, b) => (dist(b) < dist(a) ? b : a));
    const els = cellEls.filter((c) => Number(c.dataset.cell) === n);
    // Boutons du compartiment (un bouton peut en produire deux : on les regroupe).
    const btns: { item: string; r: DOMRect }[] = [];
    for (const c of els)
      for (const b of c.querySelectorAll<HTMLElement>(':scope > [data-item]')) {
        if (b === drag?.el || !b.offsetWidth) continue;
        const r = b.getBoundingClientRect();
        if (btns.length && btns[btns.length - 1].item === b.dataset.item) continue;
        btns.push({ item: b.dataset.item!, r });
      }
    const at = btns.filter((b) => b.r.left + b.r.width / 2 < x).length;
    const box = els[0].getBoundingClientRect();
    const lineX = btns.length ? (at === 0 ? btns[0].r.left - 5 : btns[at - 1].r.right + 5) : box.left + box.width / 2;
    return { cell: n - 1, align: col.align, at, hl: els[0], lineX, box };
  };
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0 || get().readOnly) return;
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-item]');
    const zone = el?.closest<HTMLElement>('.pv-zone');
    if (!el || !zone || !el.closest('.bo-stage.is-guides')) return;
    if (zone.closest<HTMLElement>('.pv-bar')?.dataset.bar !== screen) return;
    // Pas d'autre geste (bonhomme, orbite) pendant qu'on range.
    e.stopPropagation();
    e.preventDefault();
    const r = el.getBoundingClientRect();
    drag = { el, item: el.dataset.item as BarItem, x: e.clientX, y: e.clientY, moved: false, zone, scale: r.width / (el.offsetWidth || r.width) || 1 };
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
    const t = locate(drag.zone, e.clientX);
    target = { cell: t.cell, align: t.align, at: t.at, hl: t.hl };
    clearHl();
    t.hl?.classList.add('bo-drop-target');
    if (!marker) {
      marker = document.createElement('div');
      marker.className = 'bo-drop-line';
      document.body.appendChild(marker);
    }
    const lx = t.lineX ?? t.box.left + t.box.width / 2;
    marker.style.left = `${lx - 1.5}px`;
    marker.style.top = `${t.box.top - 4}px`;
    marker.style.height = `${Math.max(t.box.height, 30) + 8}px`;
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
    const { cells, setCells } = get();
    const t = target;
    target = null;
    // Retire le bouton de son compartiment (le rang visé ne le compte déjà pas).
    const at = t.at;
    const next = cells.map((c) => ({ ...c, items: c.items.filter((x) => x !== d.item) }));
    if (t.cell != null && next[t.cell]) {
      next[t.cell].items.splice(Math.min(at, next[t.cell].items.length), 0, d.item);
    } else {
      // Colonne sans compartiment : on en crée un, à la bonne place dans l'ordre.
      const RANK = { start: 0, center: 1, end: 2 };
      const pos = next.filter((c) => RANK[c.align] <= RANK[t.align]).length;
      next.splice(pos, 0, { items: [d.item], align: t.align });
    }
    setCells(next);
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
  const options: { id: BarItem; name: string }[] = [
    ...BAR_ACTIONS.filter((a) => !a.screens || a.screens.includes(screen)).map((a) => ({ id: a.id as BarItem, name: a.name })),
    ...design.buttons.map((b) => ({ id: `btn:${b.id}` as BarItem, name: `Bouton « ${b.label || 'sans texte'} »` })),
  ];
  const name = (id: BarItem) => options.find((a) => a.id === id)?.name ?? id;
  const used = barItems(bar);
  // Zone du bas en compartiments : écrans à ligne simple (le parcours et la visite gardent leur dock).
  // Parcours et visite : compartiments rangés autour de la frise (pas de rangée ni de zone partielle).
  const dockScreen = screen === 'tour' || screen === 'motion';
  const zoneScreen = true;
  const device = useDevice();
  // Disposition propre au mobile : modifiée quand l'aperçu est en mobile.
  const mobileOwn = !!bar.cellsMobile?.length;
  const editMobile = mobileOwn && device === 'mobile';
  const cells = barCells(bar, editMobile);
  const setCells = (next: BarCell[]) =>
    onChange({ ...design, bars: { ...design.bars, [screen]: editMobile ? { ...bar, cellsMobile: next } : withCells(bar, next) } });
  const setBar = (b: BarConfig) => onChange({ ...design, bars: { ...design.bars, [screen]: b } });
  const RANK: Record<CellAlign, number> = { start: 0, center: 1, end: 2 };
  /** Alignement d'un compartiment : ceux d'avant restent à sa gauche, ceux d'après à sa droite. */
  const setAlign = (i: number, align: CellAlign) =>
    setCells(cells.map((c, j) => (j === i ? { ...c, align } : j < i && RANK[c.align] > RANK[align] ? { ...c, align } : j > i && RANK[c.align] < RANK[align] ? { ...c, align } : c)));
  /** Déplace un bouton d'un cran ; au bord de son compartiment, il passe dans le voisin. */
  const moveInCells = (ci: number, ii: number, d: -1 | 1) => {
    const next = cells.map((c) => ({ ...c, items: [...c.items] }));
    const list = next[ci].items;
    const to = ii + d;
    if (to >= 0 && to < list.length) {
      [list[ii], list[to]] = [list[to], list[ii]];
    } else {
      const nc = ci + d;
      if (nc < 0 || nc >= next.length) return;
      const [x] = list.splice(ii, 1);
      if (d < 0) next[nc].items.push(x);
      else next[nc].items.unshift(x);
    }
    setCells(next);
  };
  const addCell = () => setCells([...cells, { items: [], align: 'end' }]);
  /** Retire un compartiment : ses boutons passent dans le voisin (celui d'avant, sinon d'après). */
  const removeCell = (i: number) => {
    if (cells.length < 2) return;
    const into = i > 0 ? i - 1 : 1;
    setCells(cells.map((c, j) => (j === into ? { ...c, items: into < i ? [...c.items, ...cells[i].items] : [...cells[i].items, ...c.items] } : c)).filter((_, j) => j !== i));
  };
  /**
   * Rangement automatique : carte à gauche, boutons d'action au centre, navigation
   * (au sol, collection, à propos, partage) à droite ; l'ordre de chaque groupe est gardé.
   */
  const autoArrange = () => {
    const all = cells.flatMap((c) => c.items);
    const RIGHT = ['walk', 'collection', 'about', 'share'];
    setCells([
      { items: all.filter((a) => a === 'map'), align: 'start' },
      { items: all.filter((a) => a !== 'map' && !RIGHT.includes(a)), align: 'center' },
      { items: all.filter((a) => RIGHT.includes(a)), align: 'end' },
    ]);
  };
  // Glisser-déposer dans l'aperçu (mode Disposition) : dernières valeurs pour les écouteurs.
  const dragRef = useRef({ cells, setCells, readOnly });
  dragRef.current = { cells, setCells, readOnly };
  useEffect(() => {
    if (!zoneScreen) return;
    return installBarDrag(screen, () => dragRef.current);
  }, [screen, zoneScreen]);
  /** Modèles : la structure change, les boutons restent dans le même ordre. */
  const preset = (kind: 'center' | 'lcr' | 'cr') => {
    const all = cells.flatMap((c) => c.items);
    if (kind === 'center') setCells([{ items: all, align: 'center' }]);
    else if (kind === 'lcr') setCells([{ items: [], align: 'start' }, { items: all, align: 'center' }, { items: [], align: 'end' }]);
    else setCells([{ items: all.slice(0, Math.max(all.length - 1, 0)), align: 'center' }, { items: all.slice(-1), align: 'end' }]);
  };
  const free = options.filter((a) => !used.includes(a.id));
  const move = (g: BarGroup, i: number, to: number) => {
    const list = bar[g];
    if (to < 0 || to >= list.length) return;
    const next = [...list];
    const [x] = next.splice(i, 1);
    next.splice(to, 0, x);
    set({ [g]: next });
  };
  const create = (where: BarGroup | 'corner' | 'top' | number) => {
    const id = newId('b');
    const item = `btn:${id}` as BarItem;
    const nextBar: BarConfig =
      typeof where === 'number'
        ? withCells(bar, cells.map((c, i) => (i === where ? { ...c, items: [...c.items, item] } : c)))
        : where === 'corner' || where === 'top'
          ? { ...bar, [where]: item }
          : { ...bar, [where]: [...bar[where], item] };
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
          ...(v.cells ? { cells: v.cells.map((c) => ({ ...c, items: c.items.filter((x) => x !== item) })) } : {}),
          ...(v.cellsMobile ? { cellsMobile: v.cellsMobile.map((c) => ({ ...c, items: c.items.filter((x) => x !== item) })) } : {}),
          ...(v.zone ? { zone: v.zone } : {}),
        },
      ]),
    ) as D['bars'];
    const elements = { ...design.elements };
    delete elements[buttonElementId(id)];
    onChange({ ...design, buttons: design.buttons.filter((x) => x.id !== id), bars, elements });
    setEditing(null);
  };
  const row = (a: BarItem, g: BarGroup | null, i: number, slot: 'corner' | 'top' = 'corner') => {
    const list = g ? bar[g] : [];
    return itemRow(a, g ? i + 1 : '↘', {
      up: g && i > 0 ? () => move(g, i, i - 1) : undefined,
      down: g && i < list.length - 1 ? () => move(g, i, i + 1) : undefined,
      arrows: !!g,
      remove: () => (g ? set({ [g]: list.filter((x) => x !== a) }) : set({ [slot]: null })),
    });
  };
  /** Ligne d'un bouton : nom, fiche (bouton créé), ordre, retrait. */
  const itemRow = (a: BarItem, num: number | string, ctl: { up?: () => void; down?: () => void; arrows: boolean; remove: () => void; upTitle?: string; downTitle?: string }) => {
    const custom = a.startsWith('btn:') ? a.slice(4) : null;
    const open = !!custom && editing === custom;
    return (
      <div key={a} className={`bo-bar__item${open ? ' is-selected' : ''}`}>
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
              <button type="button" aria-label={ctl.upTitle ?? 'Vers la gauche'} title={ctl.upTitle ?? 'Vers la gauche'} disabled={readOnly || !ctl.up} onClick={() => ctl.up?.()}>
                <Icon.chevronUp size={14} />
              </button>
              <button type="button" aria-label={ctl.downTitle ?? 'Vers la droite'} title={ctl.downTitle ?? 'Vers la droite'} disabled={readOnly || !ctl.down} onClick={() => ctl.down?.()}>
                <Icon.chevronDown size={14} />
              </button>
            </span>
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
  const adder = (where: BarGroup | 'corner' | 'top' | number, label: string) => (
    <label className="bo-cut__row">
      <span>{label}</span>
      <select
        className="bo-input"
        value=""
        disabled={readOnly}
        onChange={(e) => {
          const v = e.currentTarget.value;
          if (v === '__new') create(where);
          else if (v && typeof where === 'number') setCells(cells.map((c, i) => (i === where ? { ...c, items: [...c.items, v as BarItem] } : c)));
          else if (v && (where === 'corner' || where === 'top')) set({ [where]: v as BarItem });
          else if (v && typeof where !== 'number' && where !== 'corner' && where !== 'top') set({ [where]: [...bar[where], v as BarItem] });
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
          {screen === 'tour' ? 'Rangée au-dessus du bandeau (à gauche, au milieu, à droite) et bouton d’angle' : screen === 'motion' ? 'Trois groupes autour de la frise et un bouton d’angle' : 'Zone du bas en compartiments, bouton en haut à droite, placement libre'} ; chaque
          bouton une seule fois par écran
        </small>
      </div>
      {zoneScreen && (
        <div className="bo-bar__group bo-cells">
          <div className="bo-scn__sub">
            <b>Zone · bas</b>
            <small>
              {dockScreen
                ? 'Compartiments rangés autour de la frise : ◀ avant, ▶ après, ● au-dessus'
                : 'Compartiments de gauche à droite ; chacun aligné à gauche, au centre ou à droite (repères : bouton « Disposition » de l’aperçu)'}
            </small>
          </div>
          <label className="bo-cut__row">
            <span>
              Disposition propre au mobile
              <small className="bo-scn__hint"> {mobileOwn ? (editMobile ? ' modifiée ici (aperçu mobile)' : ' passez l’aperçu en mobile pour la modifier') : ' sinon la même que sur écran large'}</small>
            </span>
            <input
              type="checkbox"
              checked={mobileOwn}
              disabled={readOnly}
              onChange={(e) => {
                if (e.currentTarget.checked) setBar({ ...bar, cellsMobile: structuredClone(barCells(bar)) });
                else {
                  const { cellsMobile: _drop, ...rest } = bar;
                  setBar(rest as BarConfig);
                }
              }}
            />
          </label>
          {mobileOwn && <div className={`bo-cells__dev${editMobile ? ' is-mobile' : ''}`}>{editMobile ? 'Vous modifiez la disposition du mobile' : 'Vous modifiez la disposition de l’écran large'}</div>}
          {!dockScreen && (
            <div className="bo-cells__zone">
              <label className="bo-cut__row">
                <span>Largeur de la zone</span>
                <span className="bo-cells__w">
                  <input
                    type="range"
                    min={30}
                    max={100}
                    step={5}
                    value={bar.zone?.w ?? 100}
                    disabled={readOnly}
                    onChange={(e) => {
                      const w = Number(e.currentTarget.value);
                      if (w >= 100) {
                        const { zone: _z, ...rest } = bar;
                        setBar(rest as BarConfig);
                      } else setBar({ ...bar, zone: { w, x: bar.zone?.x ?? 'start' } });
                    }}
                  />
                  <output>{bar.zone?.w ?? 100} %</output>
                </span>
              </label>
              {bar.zone && (
                <label className="bo-cut__row">
                  <span>Position de la zone</span>
                  <Seg<CellAlign>
                    value={bar.zone.x}
                    options={[
                      { id: 'start', label: '◀', title: 'Contre le bord gauche' },
                      { id: 'center', label: '●', title: 'Au centre' },
                      { id: 'end', label: '▶', title: 'Contre le bord droit' },
                    ]}
                    disabled={readOnly}
                    onChange={(x) => setBar({ ...bar, zone: { ...bar.zone!, x } })}
                  />
                </label>
              )}
            </div>
          )}
          <div className="bo-cells__presets">
            <span>Modèles</span>
            <Button variant="ghost" disabled={readOnly} title="Un seul compartiment, centré" onClick={() => preset('center')}>
              Tout au centre
            </Button>
            <Button variant="ghost" disabled={readOnly} title="Trois compartiments : à gauche, au centre (les boutons), à droite" onClick={() => preset('lcr')}>
              Gauche · centre · droite
            </Button>
            <Button variant="ghost" disabled={readOnly} title="Les boutons au centre, le dernier à droite" onClick={() => preset('cr')}>
              Centre · droite
            </Button>
            <Button variant="ghost" icon={<Icon.layout size={15} />} disabled={readOnly} title="Carte à gauche, boutons d’action au centre, navigation (au sol, collection, à propos) à droite" onClick={autoArrange}>
              Ranger automatiquement
            </Button>
          </div>
          {!dockScreen && <small className="bo-scn__hint">Ou glissez les boutons dans l’aperçu, avec le bouton « Disposition » activé : ils s’aimantent au compartiment visé (repère jaune).</small>}
          {cells.map((c, ci) => (
            <div key={ci} className="bo-cell">
              <div className="bo-cell__head">
                <span className="bo-cell__num">{ci + 1}</span>
                <Seg<CellAlign>
                  value={c.align}
                  options={[
                    { id: 'start', label: '◀', title: 'Aligné à gauche (les compartiments d’avant aussi)' },
                    { id: 'center', label: '●', title: 'Au centre de l’écran (se décale si un voisin manque de place)' },
                    { id: 'end', label: '▶', title: 'Aligné à droite (les compartiments d’après aussi)' },
                  ]}
                  disabled={readOnly}
                  onChange={(a) => setAlign(ci, a)}
                />
                {!dockScreen && (
                  <Seg<'1' | '2'>
                    value={c.row === 2 ? '2' : '1'}
                    options={[
                      { id: '1', label: 'Rangée 1', title: 'Rangée du bas' },
                      { id: '2', label: 'Rangée 2', title: 'Au-dessus de la rangée du bas, dans la même colonne (sans marge en plus)' },
                    ]}
                    disabled={readOnly}
                    onChange={(r) => setCells(cells.map((x, j) => (j === ci ? (r === '2' ? { ...x, row: 2 } : (({ row: _r, ...y }) => y)(x)) : x)))}
                  />
                )}
                {!dockScreen && (<Seg<'bottom' | 'middle' | 'top'>
                  value={c.v ?? 'bottom'}
                  options={[
                    { id: 'bottom', label: 'Bas', title: 'En bas de la zone' },
                    { id: 'middle', label: 'Milieu', title: 'Au milieu de la hauteur de la zone' },
                    { id: 'top', label: 'Haut', title: 'En haut de la zone' },
                  ]}
                  disabled={readOnly}
                  onChange={(v) => setCells(cells.map((x, j) => (j === ci ? (v === 'bottom' ? (({ v: _v, ...y }) => y)(x) : { ...x, v }) : x)))}
                />)}
                <Button variant="ghost" icon={<Icon.trash size={15} />} title={cells.length < 2 ? 'Il faut au moins un compartiment' : 'Retirer ce compartiment (ses boutons passent dans le voisin)'} disabled={readOnly || cells.length < 2} onClick={() => removeCell(ci)} />
              </div>
              {c.items.map((a, ii) =>
                itemRow(a, ii + 1, {
                  arrows: true,
                  up: ii > 0 || ci > 0 ? () => moveInCells(ci, ii, -1) : undefined,
                  down: ii < c.items.length - 1 || ci < cells.length - 1 ? () => moveInCells(ci, ii, 1) : undefined,
                  upTitle: ii > 0 ? 'Vers la gauche' : 'Dans le compartiment précédent',
                  downTitle: ii < c.items.length - 1 ? 'Vers la droite' : 'Dans le compartiment suivant',
                  remove: () => setCells(cells.map((x, j) => (j === ci ? { ...x, items: x.items.filter((y) => y !== a) } : x))),
                }),
              )}
              {adder(ci, c.items.length ? 'Ajouter ici' : 'Vide')}
            </div>
          ))}
          <div className="bo-scn__bar">
            <Button variant="ghost" icon={<Icon.plus size={15} />} disabled={readOnly || cells.length >= 8} onClick={addCell}>
              Compartiment
            </Button>
          </div>
        </div>
      )}
      {BAR_GROUPS.filter((g) => !zoneScreen || g === 'free').map((g) => (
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
      {!zoneScreen && (<div className="bo-bar__group">
        <div className="bo-scn__sub">
          <b>Bouton d’angle (bas droite)</b>
          {screen === 'tour' && <small>Sur mobile, il rejoint la fin de la rangée</small>}
        </div>
        {bar.corner ? row(bar.corner, null, 0) : adder('corner', 'Aucun')}
      </div>)}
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

/** Textes de la carte (réglages de l'écran, enregistrés avec lui) : élément « Titre et consigne ». */
function MapTexts({ readOnly }: { readOnly?: boolean }) {
  type P = { mapTitle?: string; mapSubtitle?: string; mapHint?: string };
  const props = usePuck((st) => st.appState.data.root?.props) as P | undefined;
  const dispatch = usePuck((st) => st.dispatch);
  const set = (k: keyof P, v: string) =>
    dispatch({ type: 'setData', data: (prev) => ({ ...prev, root: { ...prev.root, props: { ...(prev.root?.props ?? {}), [k]: v } } }) });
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
