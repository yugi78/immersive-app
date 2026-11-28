import { createUsePuck } from '@puckeditor/core';
import { useEffect, useRef, useState } from 'react';
import { DEFAULT_FREE_POS, uiElements, type DesignConfig, type Offset } from '../viewer/config/design';
import { bridge, useDevice, useUiSelected, useViewMode } from './bridge';
import { INTERFACE_TAB } from './InterfaceTab';

const usePuck = createUsePuck();

type Box = { x: number; y: number; w: number; h: number };

/**
 * Poignées 2D de l'onglet Interface : un cadre bleu autour de chaque instance de
 * l'élément sélectionné ; le glisser déplace l'élément (toutes ses instances
 * ensemble), pour l'aperçu en cours (écran large ou mobile). Maj : par pas de 10 px.
 * Pendant le glisser, le décalage est posé en style direct ; au relâcher, il est
 * enregistré dans le design (une seule étape d'annulation).
 */
export function UiGizmo() {
  const id = useUiSelected();
  const device = useDevice();
  const view = useViewMode();
  const tab = usePuck((s) => s.appState.ui.fieldTab);
  const dispatch = usePuck((s) => s.dispatch);
  const design = usePuck((s) => (s.appState.data.root?.props as { design?: DesignConfig } | undefined)?.design);
  const def = uiElements(design).find((e) => e.id === id);
  const active = !!def && !def.fixed && tab === INTERFACE_TAB && view === 'experience';
  const [boxes, setBoxes] = useState<Box[]>([]);
  const layer = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x0: number; y0: number; start: Offset; scale: number; now: Offset } | null>(null);
  const [live, setLive] = useState<Offset | null>(null);

  const instances = () =>
    id ? [...document.querySelectorAll<HTMLElement>(`.bo-preview [data-ui="${CSS.escape(id)}"]`)] : [];

  // Cadres recalculés à chaque image : l'interface s'anime et se reconstruit.
  useEffect(() => {
    if (!active) return setBoxes([]);
    let raf = 0;
    const tick = () => {
      const host = layer.current?.parentElement?.getBoundingClientRect();
      if (host) {
        const next = instances()
          .filter((el) => (el.checkVisibility ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : el.offsetParent !== null))
          .map((el) => el.getBoundingClientRect())
          .filter((r) => r.width > 0 && r.height > 0)
          .map((r) => ({ x: r.left - host.left, y: r.top - host.top, w: r.width, h: r.height }));
        setBoxes((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, id]);

  if (!active || !boxes.length || !design || !id) return <div ref={layer} className="bo-gizmo" aria-hidden="true" />;

  const saved: Offset = design.elements[id]?.offset?.[device] ?? [0, 0];
  const shown = live ?? saved;

  const setInline = (o: Offset | null) =>
    instances().forEach((el) => {
      if (o) {
        el.style.setProperty('--ox', `${o[0]}px`);
        el.style.setProperty('--oy', `${o[1]}px`);
      } else {
        el.style.removeProperty('--ox');
        el.style.removeProperty('--oy');
      }
    });

  const onDown = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    // Aperçu mis à l'échelle (mobile) : les pixels écran ne sont pas ceux de l'interface.
    const frame = document.querySelector<HTMLElement>('.bo-preview');
    const scale = frame ? frame.getBoundingClientRect().width / (frame.offsetWidth || 1) : 1;
    drag.current = { x0: e.clientX, y0: e.clientY, start: saved, scale: scale || 1, now: saved };
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const step = e.shiftKey ? 10 : 1;
    const q = (v: number) => Math.round(v / step) * step;
    const o: Offset = [q(d.start[0] + (e.clientX - d.x0) / d.scale), q(d.start[1] + (e.clientY - d.y0) / d.scale)];
    d.now = o;
    setInline(o);
    setLive(o);
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    const o = d.now;
    // Placement libre : le déplacement devient une position en % de l'écran.
    const freeEl = instances().find((x) => x.closest('.pv-bar__free'));
    const ui = freeEl?.closest<HTMLElement>('.pv-ui');
    if (freeEl && ui && (o[0] !== d.start[0] || o[1] !== d.start[1])) {
      const W = ui.offsetWidth || 1;
      const H = ui.offsetHeight || 1;
      const cur = design.elements[id]?.pos?.[device] ?? DEFAULT_FREE_POS;
      const r = (v: number) => Math.min(Math.max(Math.round(v * 10) / 10, 0), 100);
      const next: [number, number] = [r(cur[0] + ((o[0] - d.start[0]) / W) * 100), r(cur[1] + ((o[1] - d.start[1]) / H) * 100)];
      dispatch({
        type: 'setData',
        data: (prev) => {
          const props = (prev.root?.props ?? {}) as Record<string, unknown> & { design: DesignConfig };
          const des = props.design;
          const el = des.elements[id] ?? {};
          return {
            ...prev,
            root: { ...prev.root, props: { ...props, design: { ...des, elements: { ...des.elements, [id]: { ...el, pos: { ...el.pos, [device]: next } } } } } as typeof prev.root.props },
          };
        },
      });
    } else if (o[0] !== d.start[0] || o[1] !== d.start[1]) {
      dispatch({
        type: 'setData',
        data: (prev) => {
          const props = (prev.root?.props ?? {}) as Record<string, unknown> & { design: DesignConfig };
          const des = props.design;
          const el = des.elements[id] ?? {};
          return {
            ...prev,
            root: { ...prev.root, props: { ...props, design: { ...des, elements: { ...des.elements, [id]: { ...el, offset: { ...el.offset, [device]: o } } } } } as typeof prev.root.props },
          };
        },
      });
    }
    // Le style du design prend le relais à l'image suivante.
    requestAnimationFrame(() => requestAnimationFrame(() => setInline(null)));
    setLive(null);
    bridge.flashPanel(`el:${id}`);
  };

  return (
    <div ref={layer} className="bo-gizmo">
      {boxes.map((b, i) => (
        <div
          key={i}
          className={`bo-gizmo__box${i === 0 ? ' is-main' : ''}`}
          style={{ left: b.x, top: b.y, width: b.w, height: b.h }}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          title="Glisser pour déplacer (Maj : par 10 px)"
        >
          {i === 0 && (
            <span className="bo-gizmo__tag">
              {def!.name} · {device === 'mobile' ? 'mobile' : 'écran large'} · {shown[0]}, {shown[1]} px
            </span>
          )}
          <i className="bo-gizmo__h bo-gizmo__h--tl" />
          <i className="bo-gizmo__h bo-gizmo__h--tr" />
          <i className="bo-gizmo__h bo-gizmo__h--bl" />
          <i className="bo-gizmo__h bo-gizmo__h--br" />
        </div>
      ))}
    </div>
  );
}
