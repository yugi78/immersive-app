import { ProjectCheck } from './ProjectCheck';
import { setContentDirty, setUnsaved } from './draftState';
import { createUsePuck, Puck, useGetPuck, type Data } from '@puckeditor/core';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { BRAND } from '../config/brand';
import { projectName } from './project';
import { isFull, LOCAL } from './backend';
import { useStructure } from './structureStore';
import { useSelectedObject } from './selectionStore';
import { bridge, useFlash, useUiSelected, useUiSelectMode, useViewer, useViewMode } from './bridge';
import { INTERFACE_TAB } from './InterfaceTab';
import { UiGizmo } from './UiGizmo';
import { uiElements, type DesignConfig } from '../viewer/config/design';
import { Icon } from './icons';
import { Section, StructurePanel } from './StructurePanel';
import { GeoPanel } from './GeoPanel';
import { ImportTools, ObjectEditor } from './ObjectEditor';
import { EDITOR_TAB, TOOLS_TAB } from './tabs';
import { AddressesDialog } from './Addresses';
import { InspectorPanel } from './inspector';
import { useViewport, ViewportBar } from './viewport';
import { ObserverSettings } from './scenarioFields';
import { WORKS_ARRAY } from './workEditor';
import { HourBar } from './hourBar';
import { LiveFps, LivePanel } from './LivePanel';
import { AssistantPanel } from './assistant';

/** Panneau de droite affiché ou masqué : préférence de ce navigateur. */
const INSP_KEY = 'immersive-app:inspector';
function loadInspOpen() {
  try {
    return localStorage.getItem(INSP_KEY) !== '0';
  } catch {
    return true;
  }
}
function saveInspOpen(on: boolean) {
  try {
    localStorage.setItem(INSP_KEY, on ? '1' : '0');
  } catch {
    // Préférence non mémorisée, sans gravité.
  }
}

/** Mode Live (aperçu plein écran et réglages flottants) : préférence de ce navigateur. */
const LIVE_KEY = 'immersive-app:live';
function loadLive() {
  try {
    return isFull && localStorage.getItem(LIVE_KEY) === '1';
  } catch {
    return false;
  }
}

const usePuck = createUsePuck();

/**
 * Onglets (libellés identiques aux FieldTab de SceneEditor) : un onglet par partie de
 * l'expérience, dans l'ordre où le visiteur la découvre, puis l'apparence, puis les
 * outils d'édition (en bas).
 */
export { TOOLS_TAB };
/** Éditeur (administration complète, en local) : placer et caler les objets, géoréférencer, importer. */
const GEO_TAB = EDITOR_TAB;
const TABS: { tab: string; label: string; icon: ReactNode; bottom?: boolean }[] = [
  { tab: 'Expérience', label: 'Expérience', icon: <Icon.play size={20} /> },
  { tab: INTERFACE_TAB, label: 'Interface', icon: <Icon.layout size={20} /> },
  { tab: 'Rendu', label: 'Rendu', icon: <Icon.scene size={20} /> },
  ...(isFull ? [{ tab: GEO_TAB, label: 'Éditeur', icon: <Icon.move size={20} /> }] : []),
  { tab: TOOLS_TAB, label: TOOLS_TAB, icon: <Icon.box size={20} />, bottom: true },
];
const SUBTITLES: Record<string, string> = {
  Expérience: 'Intro, boucle d’attente, modes, passages, vue de contrôle',
  [INTERFACE_TAB]: 'Chaque écran : ses contenus et ses éléments ; Styles : la bibliothèque commune',
  Rendu: 'Découpes, jour / nuit (exposition, bloom, brume, atmosphère), focale, flou, effets',
  [GEO_TAB]: 'Préparer les données 3D : placer et caler les objets, géoréférencer la scène, importer',
  [TOOLS_TAB]: isFull ? 'Affichage des objets, matériaux, lumières, repères' : 'Repères (outils d’édition)',
};

export type SaveState = { kind: 'idle' | 'saving' | 'saved' | 'error'; message?: string };

/**
 * Mise en page du back-office (composition Puck) : en-tête (état d'enregistrement,
 * annuler / rétablir, aperçu bureau / mobile, Publier), colonne d'onglets à icônes,
 * panneau des réglages (Puck.Fields), aperçu 3D agrandi avec sa barre d'outils.
 */
export function AdminLayout({ onPublish, save }: { onPublish: (data: Data) => void; save: SaveState }) {
  const dispatch = usePuck((s) => s.dispatch);
  const history = usePuck((s) => s.history);
  const data = usePuck((s) => s.appState.data);
  const fieldTab = usePuck((s) => s.appState.ui.fieldTab);
  const tab = String(fieldTab ?? TABS[0].tab);
  const viewMode = useViewMode();
  const viewport = useViewport();
  const [inspOpen, setInspOpen] = useState(loadInspOpen);
  const [live, setLiveState] = useState(loadLive);
  // Repères de disposition (marges, zones, compartiments) sur l'aperçu, onglet Interface.
  const [guides, setGuides] = useState(false);
  const setLive = (on: boolean) => {
    setLiveState(on);
    try {
      localStorage.setItem(LIVE_KEY, on ? '1' : '0');
    } catch {
      // préférence non gardée
    }
  };
  // Live : l'aperçu remplit toute la place, quel que soit le format choisi.
  const fill = viewport.fill || live;

  // Modifié depuis le dernier enregistrement : comparaison des réglages (JSON).
  const props = data.root?.props ?? {};
  // Préférences d'édition (vue de contrôle, repères) : jamais publiées, ignorées ici.
  const json = useMemo(() => {
    const { flySpeed, observerCut, observerCutFly, showTourHelpers, ...rest } = props as Record<string, unknown>;
    void flySpeed, void observerCut, void observerCutFly, void showTourHelpers;
    return JSON.stringify(rest);
  }, [props]);
  const [, refresh] = useState(0);
  const savedJson = useRef<string | null>(null);
  if (savedJson.current === null) savedJson.current = json;
  /** Contenu parti à la publication : ce qui est modifié pendant l'envoi reste « non publié ». */
  const sentJson = useRef<string | null>(null);
  if (save.kind === 'saving') sentJson.current ??= json;
  useEffect(() => {
    if (save.kind === 'saving') return;
    if (save.kind === 'saved' && sentJson.current !== null) savedJson.current = sentJson.current;
    sentJson.current = null;
    refresh((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [save]);
  const contentDirty = json !== savedJson.current;
  // Administration complète : la structure (Outils, Jour / nuit) est publiée avec le contenu.
  const structure = useStructure();
  const structureDirty = structure.dirty && isFull;
  // Carte des visiteurs : l'aperçu suit la géo-origine et ses réglages, même non enregistrés.
  const viewerForGeo = useViewer();
  const geoKey = JSON.stringify(structure.state.geo ?? null);
  useEffect(() => {
    viewerForGeo?.geo.setVisitor(structure.state.geo);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewerForGeo, geoKey]);
  // Objet choisi (Scène ou Éditeur) affiché même s'il est réservé à la vue au sol ou hors de
  // sa distance d'affichage : on le voit pour le placer ou le géoréférencer.
  const [selObject] = useSelectedObject();
  useEffect(() => {
    if (!viewerForGeo || !selObject) return;
    viewerForGeo.objects.setEditorShow(selObject, true);
    return () => viewerForGeo.objects.setEditorShow(selObject, false);
  }, [viewerForGeo, selObject]);
  const dirty = contentDirty || structureDirty;
  useEffect(() => setContentDirty(contentDirty), [contentDirty]);
  // Le serveur local recharge la page dès l'écriture : pas d'alerte pour ce qui vient d'être envoyé.
  useEffect(() => setUnsaved(contentDirty && json !== sentJson.current), [contentDirty, json, save]);

  // Adresses du projet : bouton de l'en-tête, et rappel après chaque publication réussie.
  const [addresses, setAddresses] = useState<null | 'manual' | 'published'>(null);
  const [assistant, setAssistant] = useState(false);

  // Textes d'aide coupés à deux lignes (Scène, Éditeur, panneau de droite) : un clic les déplie ou les replie.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const el = (e.target as HTMLElement | null)?.closest<HTMLElement>('.bo-field__hint');
      if (!el || !el.closest('.bo-structure, .bo-tools__structure, .bo-inspector')) return;
      if (el.closest('button')) return;
      if (!el.classList.contains('is-open') && el.scrollHeight <= el.clientHeight + 1) return;
      // Dans un interrupteur (label) : le clic déplie le texte sans basculer l'interrupteur.
      if (el.closest('label')) e.preventDefault();
      el.classList.toggle('is-open');
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, []);
  const prevSave = useRef(save.kind);
  useEffect(() => {
    if (prevSave.current === 'saving' && save.kind === 'saved') setAddresses('published');
    prevSave.current = save.kind;
  }, [save]);

  const pill =
    save.kind === 'saving'
      ? { cls: 'is-busy', text: 'Enregistrement…' }
      : save.kind === 'error'
        ? { cls: 'is-error', text: save.message ?? 'Erreur' }
        : dirty
          ? { cls: 'is-dirty', text: structureDirty && !contentDirty ? 'Structure non enregistrée' : 'Modifications non publiées' }
          : { cls: 'is-ok', text: save.kind === 'saved' && save.message ? save.message : 'Publié' };

  const setTab = (t: string) => dispatch({ type: 'setUi', ui: { fieldTab: t } });
  // L'historique de Puck contient aussi l'onglet ouvert : on annule les réglages
  // sans quitter l'onglet courant.
  // Même chose pour l'œuvre dont la fiche est ouverte à droite.
  const getPuck = useGetPuck();
  const step = (go: () => void) => {
    const keep = tab;
    const before = getPuck().appState.ui.arrayState?.[WORKS_ARRAY];
    const openId = before?.openId ?? '';
    go();
    dispatch({ type: 'setUi', ui: { fieldTab: keep } });
    // L'historique s'applique juste après : on rouvre ensuite la fiche.
    if (openId)
      window.setTimeout(() => {
        const ui = getPuck().appState.ui;
        const works = ui.arrayState?.[WORKS_ARRAY]?.items?.length ? ui.arrayState[WORKS_ARRAY] : before;
        if (works && ui.arrayState?.[WORKS_ARRAY]?.openId !== openId && works.items.some((x) => x._arrayId === openId))
          dispatch({ type: 'setUi', ui: { arrayState: { ...ui.arrayState, [WORKS_ARRAY]: { ...works, openId } } } });
      }, 0);
  };

  return (
    <div className={`bo${live ? ' is-live' : ''}`}>
      <header className="bo-header">
        <div className="bo-brand">
          <span className="bo-brand__mark">
            <Icon.logo />
          </span>
          <span className="bo-brand__text">
            <b>{BRAND}</b>
            <span>
              {projectName()} · {isFull ? 'administration complète' : 'espace client'}
            </span>
          </span>
        </div>
        {LOCAL && (
          <a className="bo-modelink" href={isFull ? '?client' : '?'} title="Basculer entre l'administration complète et l'espace client (test local)">
            {isFull ? 'Voir l’espace client' : 'Mode complet'}
          </a>
        )}
        <span className={`bo-pill ${pill.cls}`} role="status" title={pill.text}>
          <i />
          {pill.text}
        </span>
        <div className="bo-spacer" />
        <div className="bo-group">
          <button type="button" className="bo-iconbtn" aria-label="Annuler" title="Annuler (Ctrl+Z)" disabled={!history.hasPast} onClick={() => step(history.back)}>
            <Icon.undo />
          </button>
          <button type="button" className="bo-iconbtn" aria-label="Rétablir" title="Rétablir (Ctrl+Maj+Z)" disabled={!history.hasFuture} onClick={() => step(history.forward)}>
            <Icon.redo />
          </button>
        </div>
        {LOCAL && isFull && (
          <button type="button" className={`bo-btn${assistant ? ' is-on' : ''}`} aria-pressed={assistant} onClick={() => setAssistant(!assistant)} title="Assistant : demander des modifications en langage courant (plan à valider)">
            <Icon.text size={16} />
            Assistant
          </button>
        )}
        <button type="button" className="bo-btn" onClick={() => setAddresses('manual')} title="Adresses du site à transmettre">
          <Icon.link size={16} />
          Adresses
        </button>
        {!LOCAL && (
          <button
            type="button"
            className="bo-iconbtn"
            aria-label="Se déconnecter"
            title="Se déconnecter"
            onClick={async () => {
              await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
              location.assign('/connexion/');
            }}
          >
            <Icon.close />
          </button>
        )}
        <button type="button" className="bo-btn bo-btn--primary bo-btn--lg" disabled={save.kind === 'saving'} onClick={() => onPublish(data)}>
          <Icon.upload size={16} />
          Publier
        </button>
      </header>

      {assistant && <AssistantPanel onClose={() => setAssistant(false)} />}
      {addresses && <AddressesDialog published={addresses === 'published'} onClose={() => setAddresses(null)} />}

      <div className="bo-body">
        <nav className="bo-rail" aria-label="Sections">
          {TABS.map((t) => (
            <button
              key={t.tab}
              type="button"
              className={`bo-rail__item${t.tab === tab ? ' is-on' : ''}${t.bottom ? ' is-bottom' : ''}`}
              aria-current={t.tab === tab ? 'page' : undefined}
              onClick={() => setTab(t.tab)}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          ))}
        </nav>

        <aside className="bo-panel">
          <div className="bo-panel__head">
            <h1>{tab}</h1>
            <p>{SUBTITLES[tab] ?? ''}</p>
          </div>
          <div className="bo-panel__fields">
            {/* Scène, en local : la structure (scene.json) d'abord, les outils d'affichage (repères, comparaison) ensuite. */}
            {tab === TOOLS_TAB && isFull && (
              <section className="bo-tools__structure">
                <StructurePanel />
                <Section title="Contrôle du projet" icon={<Icon.check size={16} />}>
                  <ProjectCheck />
                </Section>
              </section>
            )}
            <Puck.Fields />
            {tab === GEO_TAB && isFull && (
              <>
                <ObjectEditor />
                <Section title="Géoréférencement de la scène" icon={<Icon.globe size={16} />} keepMounted>
                  <small className="bo-field__hint">Cale toute la scène sur la carte : tous les objets bougent ensemble. Pour un seul objet, utilisez « Objets » ci-dessus.</small>
                  <GeoPanel />
                </Section>
                <ImportTools />
              </>
            )}
          </div>
        </aside>

        <main className={`bo-stage${guides && tab === INTERFACE_TAB ? ' is-guides' : ''}`}>
          <ViewportBar
            state={viewport}
            start={
              <>
                <PreviewToolbar />
                {isFull && (
                  <button
                    type="button"
                    className={`bo-btn bo-livebtn${live ? ' is-on' : ''}`}
                    aria-pressed={live}
                    title={live ? 'Revenir à l’éditeur avancé (onglets, panneaux)' : 'Mode Live : aperçu plein écran avec les réglages principaux en direct'}
                    onClick={() => setLive(!live)}
                  >
                    <Icon.live size={16} />
                    {live ? 'Éditeur avancé' : 'Live'}
                  </button>
                )}
                {tab === INTERFACE_TAB && !live && (
                  <button
                    type="button"
                    className={`bo-btn bo-livebtn${guides ? ' is-on' : ''}`}
                    aria-pressed={guides}
                    title="Repères de disposition : marges de l’écran, zones, compartiments numérotés et leur alignement"
                    onClick={() => setGuides(!guides)}
                  >
                    <Icon.frame size={16} />
                    Disposition
                  </button>
                )}
              </>
            }
            end={
              <button
                type="button"
                className={`bo-iconbtn${inspOpen ? ' is-on' : ''}`}
                aria-pressed={inspOpen}
                title={inspOpen ? 'Masquer le panneau de droite' : 'Afficher le panneau de droite'}
                aria-label="Panneau de droite"
                onClick={() => {
                  setInspOpen(!inspOpen);
                  saveInspOpen(!inspOpen);
                }}
              >
                <Icon.panelRight size={17} />
              </button>
            }
          />
          <div className={`bo-stage__view${fill ? ' is-fill' : ' is-device'}`}>
            <div className="bo-stage__area" ref={viewport.area}>
              <div className="bo-stage__box" style={fill ? undefined : { width: viewport.w * viewport.scale, height: viewport.h * viewport.scale }}>
                <div
                  className={`bo-stage__frame${viewport.mobile && !fill ? ' is-phone' : ''}${viewMode !== 'experience' ? ' is-observing' : ''}`}
                  style={fill ? undefined : { width: viewport.w, height: viewport.h, transform: `scale(${viewport.scale})` }}
                >
                  {viewMode !== 'experience' && (
                    <div className="bo-observing-badge" role="status">
                      Vue de contrôle : l’expérience continue (caméra en orange)
                      <button type="button" onClick={() => bridge.setViewMode('experience')}>
                        Revenir à l’expérience
                      </button>
                    </div>
                  )}
                  <div className="bo-preview">
                    <Puck.Preview />
                  </div>
                  <ScanStatus />
                </div>
              </div>
            </div>
            <UiSelectLayer />
            <UiGizmo />
            {live && <LivePanel onExit={() => setLive(false)} />}
            {live && <LiveFps />}
          </div>
          <PanelFlash />
        </main>
        {inspOpen && !live && <InspectorPanel tab={tab} />}
      </div>
    </div>
  );
}

/** Barre flottante de l'aperçu : orbite / vol libre, repères, carte. */
function PreviewToolbar() {
  const dispatch = usePuck((s) => s.dispatch);
  const uiSelect = useUiSelectMode();
  const view = useViewMode();
  const helpers = usePuck((s) => s.appState.data.root?.props?.showTourHelpers !== false);
  const viewer = useViewer();
  const [mapOpen, setMapOpen] = useState(false);
  const [gear, setGear] = useState(false);
  const setProp = (key: string, value: unknown) =>
    dispatch({
      type: 'setData',
      data: (prev) => ({ ...prev, root: { ...prev.root, props: { ...(prev.root?.props ?? {}), [key]: value } } }),
    });
  return (
    <div className="bo-toolbar-wrap">
    <div className="bo-toolbar" role="toolbar" aria-label="Aperçu">
      <button
        type="button"
        className={view === 'experience' ? 'is-on' : ''}
        aria-pressed={view === 'experience'}
        title="Voir l’expérience comme le visiteur (et la piloter)"
        disabled={!viewer}
        onClick={() => bridge.setViewMode('experience')}
      >
        <Icon.eye size={16} />
        Expérience
      </button>
      <span className={`bo-toolbar__group${gear ? ' is-open' : ''}`} role="group" aria-label="Vue de contrôle">
        <button
          type="button"
          className={view === 'orbit' ? 'is-on' : ''}
          aria-pressed={view === 'orbit'}
          title="Vue de contrôle : tourner autour de la scène ; l’expérience continue (caméra en orange)"
          disabled={!viewer}
          onClick={() => bridge.setViewMode('orbit')}
        >
          <Icon.rotate size={16} />
          Orbite
        </button>
        <button
          type="button"
          className={view === 'fly' ? 'is-on' : ''}
          aria-pressed={view === 'fly'}
          title="Vue de contrôle en vol libre : ZQSD pour avancer, glisser pour regarder, A / E : bas / haut, Maj : vite ; l’expérience continue"
          disabled={!viewer}
          onClick={() => bridge.setViewMode('fly')}
        >
          <Icon.fly size={16} />
          Vol libre
        </button>
        <button
          type="button"
          className={`is-icon${gear ? ' is-soft' : ''}`}
          aria-expanded={gear}
          aria-label="Réglages de la vue de contrôle"
          title="Réglages de la vue de contrôle (découpes, vitesse)"
          onClick={() => setGear(!gear)}
        >
          <Icon.gear size={16} />
        </button>
      </span>
      <span className="bo-toolbar__sep" />
      <button
        type="button"
        className={`is-icon${helpers ? ' is-soft' : ''}`}
        aria-pressed={helpers}
        aria-label="Repères d’édition"
        title={helpers ? 'Masquer les repères d’édition (points, trajets, plans)' : 'Afficher les repères d’édition'}
        onClick={() => setProp('showTourHelpers', !helpers)}
      >
        <Icon.pin size={16} />
      </button>
      <button
        type="button"
        className={`is-icon${mapOpen ? ' is-soft' : ''}`}
        aria-pressed={mapOpen}
        aria-label="Ouvrir la carte"
        title="Carte interactive"
        disabled={!viewer}
        onClick={() => {
          if (mapOpen) viewer?.map.close();
          else viewer?.map.open(0);
          setMapOpen(!mapOpen);
        }}
      >
        <Icon.map size={16} />
      </button>
      <span className="bo-toolbar__sep" />
      <button
        type="button"
        className={`is-icon${uiSelect ? ' is-select' : ''}`}
        aria-pressed={uiSelect}
        aria-label="Sélectionner un élément de l’interface"
        title="Sélectionner un élément de l’interface (onglet Interface)"
        onClick={() => {
          bridge.setUiSelectMode(!uiSelect);
          if (!uiSelect) dispatch({ type: 'setUi', ui: { fieldTab: INTERFACE_TAB } });
        }}
      >
        <Icon.target size={16} />
      </button>
      {isFull && (
        <>
          <span className="bo-toolbar__sep" />
          <HourBar />
        </>
      )}
    </div>
      {gear && (
        <div className="bo-pop" role="dialog" aria-label="Réglages de la vue de contrôle">
          <div className="bo-pop__head">
            <b>Vue de contrôle</b>
            <button type="button" className="bo-iconbtn" aria-label="Fermer" title="Fermer" onClick={() => setGear(false)}>
              <Icon.close size={15} />
            </button>
          </div>
          <ObserverSettings />
        </div>
      )}
    </div>
  );
}


/**
 * Mode sélection (onglet Interface) : au survol, les éléments de l'interface publique
 * (data-ui) s'entourent ; un clic sélectionne l'élément au lieu de l'activer : l'onglet
 * de son écran s'ouvre, l'élément est déplié, et pour un élément lié à une œuvre (titre,
 * vignette, point d'intérêt…), la fiche de l'œuvre s'ouvre ; le réglage clignote.
 */
function UiSelectLayer() {
  const dispatch = usePuck((s) => s.dispatch);
  const ui = usePuck((s) => s.appState.ui);
  const works = usePuck((s) => (s.appState.data.root?.props as { tourWorks?: unknown[] } | undefined)?.tourWorks);
  const design = usePuck((s) => (s.appState.data.root?.props as { design?: DesignConfig } | undefined)?.design);
  const latest = useRef({ ui, works, design });
  latest.current = { ui, works, design };
  const on = useUiSelectMode();
  const selected = useUiSelected();
  useEffect(() => {
    const preview = document.querySelector<HTMLElement>('.bo-preview');
    if (!preview) return;
    preview.classList.toggle('bo-uiselect', on);
    if (!on) return;
    const openWork = (index: number) => {
      const n = latest.current.works?.length ?? 0;
      if (index < 0 || index >= n) return;
      const cur = latest.current.ui.arrayState?.[WORKS_ARRAY];
      const items = cur?.items?.length ? cur.items : Array.from({ length: n }, (_, i) => ({ _arrayId: `${WORKS_ARRAY}-${i}`, _originalIndex: i, _currentIndex: i }));
      const item = items[index];
      if (!item) return;
      dispatch({ type: 'setUi', ui: { arrayState: { ...latest.current.ui.arrayState, [WORKS_ARRAY]: { items, openId: item._arrayId } } } });
    };
    const pick = (e: Event) => {
      const t = (e.target as HTMLElement).closest<HTMLElement>('[data-ui]');
      if (!t || !preview.contains(t)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.type !== 'click') return;
      const id = t.dataset.ui ?? '';
      const def = uiElements(latest.current.design).find((x) => x.id === id);
      const viewer = bridge.viewer;
      if (!def || !viewer) return;
      // Écran : celui qu'affiche l'aperçu s'il contient l'élément (rien n'est relancé).
      const shown = viewer.ui.screen;
      bridge.setUiScreen(def.screens.includes(shown) ? shown : def.screens[0]);
      dispatch({ type: 'setUi', ui: { fieldTab: INTERFACE_TAB } });
      bridge.setUiSelected(id);
      let work = -1;
      if (def.work === 'index') work = Number(t.closest<HTMLElement>('[data-work]')?.dataset.work ?? -1);
      else if (def.work) work = viewer.ui.workIndex;
      if (work >= 0 && def.workTab) {
        openWork(work);
        bridge.setWorkTab(String(work), def.workTab);
        const spot = def.work === 'spot' ? Number(t.dataset.spot ?? -1) : -1;
        bridge.flashPanel(spot >= 0 ? `spot:${work}:${spot}` : `work:${work}`);
      } else bridge.flashPanel(`el:${id}`);
      // Dans l'aperçu aussi, l'élément clignote.
      preview.querySelectorAll<HTMLElement>(`[data-ui="${CSS.escape(id)}"]`).forEach((x) => {
        x.classList.remove('bo-flash-ui');
        void x.offsetWidth;
        x.classList.add('bo-flash-ui');
        window.setTimeout(() => x.classList.remove('bo-flash-ui'), 1100);
      });
    };
    // Capture : avant l'interface publique, qui ne doit pas réagir.
    for (const type of ['click', 'pointerdown', 'pointerup']) preview.addEventListener(type, pick, true);
    return () => {
      preview.classList.remove('bo-uiselect');
      for (const type of ['click', 'pointerdown', 'pointerup']) preview.removeEventListener(type, pick, true);
    };
  }, [on, dispatch]);
  // Élément sélectionné entouré (règle CSS : l'interface se reconstruit souvent).
  useEffect(() => {
    const style = document.createElement('style');
    style.textContent = selected ? `.bo-preview [data-ui="${CSS.escape(selected)}"] { outline: 2px solid #3b5bff !important; outline-offset: 3px; }` : '';
    document.head.appendChild(style);
    return () => style.remove();
  }, [selected]);
  return null;
}

/**
 * Mise en évidence d'un réglage du panneau (data-flash-key) : défilement jusqu'à lui,
 * puis un halo bleu pendant 1 s. Le réglage peut n'apparaître qu'après un rendu
 * (onglet ou fiche qui s'ouvre) : on le cherche pendant un court instant.
 */
function PanelFlash() {
  const flash = useFlash();
  useEffect(() => {
    if (!flash) return;
    let tries = 0;
    let timer = 0;
    const find = () => {
      const el = document.querySelector<HTMLElement>(`.bo-insp [data-flash-key="${CSS.escape(flash.key)}"], .bo-panel [data-flash-key="${CSS.escape(flash.key)}"]`);
      if (!el) {
        if (++tries < 25) timer = window.setTimeout(find, 60);
        return;
      }
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.classList.remove('bo-flash');
      void el.offsetWidth;
      el.classList.add('bo-flash');
      timer = window.setTimeout(() => el.classList.remove('bo-flash'), 1100);
    };
    timer = window.setTimeout(find, 60);
    return () => window.clearTimeout(timer);
  }, [flash]);
  return null;
}

/** État du scan (niveaux chargés, mémoire), en bas à gauche de l'aperçu. */
function ScanStatus() {
  const viewer = useViewer();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const scan = (viewer?.debug as { scan?: { stats(): { perLevel: Record<string, number>; textureMB: number; loading: number } } } | undefined)?.scan;
    if (!scan) return;
    const tick = () => {
      const s = scan.stats();
      const top = Object.keys(s.perLevel)
        .map(Number)
        .filter((l) => s.perLevel[l] > 0)
        .sort((a, b) => b - a)[0];
      setText(`Scan ${top ?? '—'} · ${Math.round(s.textureMB)} Mo${s.loading ? ` · ${s.loading} en cours` : ''}`);
      setBusy(s.loading > 0);
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [viewer]);
  if (!text) return null;
  return (
    <div className="bo-scanchip">
      <i className={busy ? 'is-busy' : ''} />
      {text}
    </div>
  );
}
