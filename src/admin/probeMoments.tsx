import { useEffect, useMemo, useRef, useState } from 'react';
import { Color } from 'three';
import { MAX_PROBE_MOMENTS, type ProbeMomentDef, type ProbesDef, type SkyLightRampDef, type SunCycleDef } from '../viewer/config/scene-model';
import { fadeMid, fadeWindow, MIN_SPAN } from '../viewer/scene/probeMoments';
import { cycleSun } from '../viewer/scene/sunCycle';
import { fullRamp, rampColorAt, rampMarkers, sunSlope } from '../viewer/scene/skyLightRamp';
import { formatHour } from '../viewer/scene/timeOfDay';
import { useViewer } from './bridge';
import { Icon } from './icons';
import { activeProject } from './project';
import { Button } from './tourFields';

/**
 * MOMENTS DE LA JOURNÉE (sondes de lumière, back-office, usage local) : une frise de 24 h où
 * poser les moments à capturer (nuit, coucher, jour…). Chaque moment est capturé à son heure ;
 * à l'affichage, la lumière des sondes passe de l'un au suivant (voir
 * viewer/scene/probeMoments.ts).
 *
 * Frise : double-clic pour ajouter un moment à cette heure ; repère glissé pour changer son
 * heure (la capture est alors à refaire). Sous la frise, une poignée par intervalle : point de
 * passage d'un moment au suivant, moitié l'un, moitié l'autre (double-clic : au milieu) ; une
 * seconde, ronde, à la fin du fondu : le resserre autour du passage (double-clic : tout
 * l'intervalle).
 */

const c = new Color();
const css = (lin: Color) => `#${lin.getHexString()}`;
/** Pas de l'heure d'un moment (5 min). */
const snap = (h: number) => Math.round(Math.min(Math.max(h, 0), 23.999) * 12) / 12;

/** Heure où le soleil est au plus haut (midi solaire). */
function noon(cycle: SunCycleDef) {
  let best = 12;
  let el = -Infinity;
  for (let h = 0; h < 24; h += 1 / 12) {
    const e = cycleSun(cycle, h).elevation;
    if (e > el) {
      el = e;
      best = h;
    }
  }
  return best;
}

/** Moments proposés : nuit (juste sous l'étape « nuit » du dégradé, le soir), coucher, plein jour. */
function proposed(ramp: SkyLightRampDef, cycle: SunCycleDef | null): ProbeMomentDef[] {
  const marks = cycle ? rampMarkers(ramp, cycle) : [];
  const at = (step: string, rising: boolean) => marks.find((m) => m.step === step && m.rising === rising)?.hour;
  const night = at('night', false);
  return [
    { id: 'nuit', name: 'Nuit', hour: snap(night !== undefined ? night + 1 / 12 : 23) },
    { id: 'coucher', name: 'Coucher', hour: snap(at('sunset', false) ?? 19) },
    { id: 'jour', name: 'Jour', hour: snap(cycle ? noon(cycle) : 13) },
  ];
}

type Status = 'empty' | 'stale' | 'moved' | 'ok' | 'lost';

const wrap = (h: number) => ((h % 24) + 24) % 24;
/** Place sur la frise (0 à 24 h) : minuit au bout d'un intervalle reste à droite (24 h), pas au début. */
const atBar = (h: number) => (h > 24 + 1e-6 ? h - 24 : h);
/** Intervalles entre moments voisins (le dernier rejoint le premier) : point de passage borné. */
function intervals(moments: readonly ProbeMomentDef[]) {
  const order = [...moments].sort((a, b) => a.hour - b.hour).filter((m, k, l) => k === 0 || m.hour !== l[k - 1].hour);
  if (order.length < 2) return [];
  return order.map((a, k) => {
    const b = order[(k + 1) % order.length];
    const hb = b.hour > a.hour ? b.hour : b.hour + 24;
    return { a, b, ha: a.hour, hb, ...fadeWindow(a.hour, hb, a.fade, a.fadeSpan) };
  });
}

export function ProbeMomentsField({
  probes,
  ramp,
  cycle,
  layoutKey,
  canCapture,
  onChange,
  onTimed,
}: {
  probes: ProbesDef;
  ramp?: Partial<SkyLightRampDef>;
  cycle: SunCycleDef | null;
  /** Forme actuelle (clé de la grille) : une capture d'une autre forme est à refaire. */
  layoutKey: string | null;
  canCapture: boolean;
  onChange: (patch: Partial<ProbesDef>) => void;
  /** Durée d'une capture (ms), pour l'estimation. */
  onTimed: (ms: number, count: number) => void;
}) {
  const viewer = useViewer();
  const api = viewer?.lighting.probes;
  const hour = viewer?.time.hour ?? 12;
  const moments = probes.moments ?? [];
  const r = fullRamp(ramp);
  const [sel, setSel] = useState<string | null>(moments[0]?.id ?? null);
  const [busy, setBusy] = useState<{ id: string; p: number; queue: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sizes, setSizes] = useState<Record<string, number>>({});
  const [, bump] = useState(0);
  const bar = useRef<HTMLDivElement>(null);
  const drag = useRef<string | null>(null);
  const dragFade = useRef<string | null>(null);
  const dragSpan = useRef<string | null>(null);

  // Poids du mélange affichés : rafraîchis pendant que l'heure avance.
  useEffect(() => {
    const t = setInterval(() => bump((n) => n + 1), 500);
    return () => clearInterval(t);
  }, []);

  const gradient = useMemo(() => {
    if (!cycle) return '';
    const stops: string[] = [];
    for (let i = 0; i <= 96; i++) stops.push(`${css(rampColorAt(r, cycle, i / 4, c))} ${((i / 96) * 100).toFixed(2)}%`);
    return `linear-gradient(to right, ${stops.join(', ')})`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify([r, cycle])]);

  /** Moments à jour au moment d'écrire (une capture dure : la liste a pu changer entre-temps). */
  const current = () => api?.def.moments ?? moments;
  const setMoments = (list: ProbeMomentDef[]) => onChange({ moments: list.length ? list : undefined });
  const patch = (id: string, p: Partial<ProbeMomentDef>) => setMoments(current().map((m) => (m.id === id ? { ...m, ...p } : m)));

  const status = (m: ProbeMomentDef): Status => {
    if (!m.capture) return 'empty';
    if (m.capture.key !== layoutKey) return 'stale';
    // Heure changée après la capture (repère glissé) : le soleil n'y est plus à la même hauteur,
    // ou plus dans le même sens (sauf au plus haut ou au plus bas de sa course, où il hésite).
    if (cycle) {
      const el = cycleSun(cycle, m.hour).elevation;
      const slope = sunSlope(cycle, m.hour);
      if (Math.abs(el - m.capture.elevation) > 0.5 || (Math.abs(slope) > 1 && slope > 0 !== m.capture.rising)) return 'moved';
    }
    return api?.moment(m.id) ? 'ok' : 'lost';
  };

  /** Heure h ramenée dans l'intervalle de `iv` (au-delà de B : le bord le plus proche). */
  const inside = (iv: { ha: number; hb: number }, h: number) => {
    let x = h;
    while (x < iv.ha - 1e-6) x += 24;
    if (x > iv.hb) x = x - iv.hb < iv.ha + 24 - x ? iv.hb : iv.ha;
    return x;
  };
  /** Point de passage de `a` au suivant à l'heure h (borné à l'intervalle, hors des moments). */
  const setFade = (id: string, h: number) => {
    const iv = intervals(current()).find((x) => x.a.id === id);
    if (!iv) return;
    const fade = snap(wrap(fadeMid(iv.ha, iv.hb, inside(iv, h))));
    if (fade !== iv.a.fade) patch(id, { fade });
  };
  /** Fin du fondu de `a` au suivant à l'heure h : durée du fondu (même proportion avant le passage). */
  const setSpan = (id: string, h: number) => {
    const iv = intervals(current()).find((x) => x.a.id === id);
    if (!iv || iv.hb - iv.mid < 1e-6) return;
    const k = Math.round(Math.min(1, Math.max(MIN_SPAN, (inside(iv, h) - iv.mid) / (iv.hb - iv.mid))) * 100) / 100;
    const fadeSpan = k >= 1 ? undefined : k;
    if (fadeSpan !== iv.a.fadeSpan) patch(id, { fadeSpan });
  };

  const hourAt = (clientX: number) => {
    const b = bar.current!.getBoundingClientRect();
    return snap(((clientX - b.left) / b.width) * 24);
  };

  const add = (h: number) => {
    const list = current();
    if (list.length >= MAX_PROBE_MOMENTS) return;
    let n = list.length + 1;
    while (list.some((m) => m.id === `moment-${n}`)) n++;
    const m: ProbeMomentDef = { id: `moment-${n}`, name: `Moment ${n}`, hour: snap(h) };
    setMoments([...list, m].sort((a, b) => a.hour - b.hour));
    setSel(m.id);
  };

  /** Capture des moments donnés, l'un après l'autre ; chaque fichier enregistré aussitôt. */
  const capture = async (ids: string[]) => {
    if (!api || busy) return;
    setError(null);
    api.preview(false);
    for (let k = 0; k < ids.length; k++) {
      const m = current().find((x) => x.id === ids[k]);
      if (!m) continue;
      setBusy({ id: m.id, p: 0, queue: ids.length - k - 1 });
      try {
        const res = await api.capture(m.id, m.hour, (p) => setBusy({ id: m.id, p, queue: ids.length - k - 1 }));
        if (!res) continue;
        if (res.count) onTimed(res.ms, res.count);
        const buf = api.file(m.id);
        if (!buf) continue;
        const post = await fetch(`/__admin/probes?project=${encodeURIComponent(activeProject().slug)}&name=${encodeURIComponent(`moment-${m.id}`)}`, { method: 'POST', body: buf });
        const j = (await post.json()) as { file?: string; error?: string };
        if (!post.ok || !j.file) throw new Error(`« ${m.name || m.id} » capturé mais pas enregistré (${j.error ?? `erreur ${post.status}`}) : perdu au rechargement de la page`);
        setSizes((s) => ({ ...s, [m.id]: Math.max(1, Math.round(buf.byteLength / 1024)) }));
        patch(m.id, { capture: { file: j.file, v: Date.now(), key: res.key, elevation: Math.round(res.elevation * 100) / 100, rising: res.rising } });
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        break;
      }
    }
    setBusy(null);
  };

  const selected = moments.find((m) => m.id === sel) ?? null;
  const fades = intervals(moments);
  const selFade = selected ? fades.find((f) => f.a.id === selected.id) : undefined;
  const todo = moments.filter((m) => status(m) !== 'ok').map((m) => m.id);
  const labelOf = (s: Status) =>
    s === 'ok' ? 'capturé' : s === 'stale' ? 'à refaire (forme changée)' : s === 'moved' ? 'à refaire (heure changée)' : s === 'lost' ? 'fichier non chargé' : 'pas capturé';

  return (
    <div className="bo-field bo-ramp">
      <span className="bo-field__label">Moments de la journée</span>
      <span className="bo-field__hint">
        Chaque moment est capturé à son heure ; la lumière des sondes passe en douceur d’un moment au suivant. La poignée sous la frise est le
        point de passage, moitié l’un, moitié l’autre : vers le suivant, le premier domine plus longtemps. Double-clic sur la frise : ajouter un
        moment ; glisser un repère : changer son heure ; glisser un losange : déplacer le passage (double-clic : au milieu) ; glisser un rond :
        fin du fondu, plus près du losange pour un fondu plus court (double-clic : tout l’intervalle).
      </span>
      <div
        ref={bar}
        className="bo-ramp__bar bo-moments__bar"
        style={{ background: gradient || 'var(--bo-line, #ccc)' }}
        onDoubleClick={(e) => {
          if (e.target === bar.current) add(hourAt(e.clientX));
        }}
      >
        <span className="bo-skyramp__now" style={{ left: `${(hour / 24) * 100}%` }} title={`Maintenant : ${formatHour(hour)}`} />
        {moments.map((m) => {
          const st = status(m);
          return (
            <button
              key={m.id}
              type="button"
              className={`bo-ramp__stop bo-moments__stop is-${st}${m.id === sel ? ' is-on' : ''}`}
              style={{ left: `${(m.hour / 24) * 100}%` }}
              title={`${m.name || m.id} — ${formatHour(m.hour)} · ${labelOf(st)}`}
              aria-label={`${m.name || m.id} à ${formatHour(m.hour)}, ${labelOf(st)}`}
              onPointerDown={(e) => {
                setSel(m.id);
                if (busy) return;
                drag.current = m.id;
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerMove={(e) => {
                if (drag.current !== m.id) return;
                const h = hourAt(e.clientX);
                if (h !== m.hour) patch(m.id, { hour: h });
              }}
              onPointerUp={() => {
                drag.current = null;
              }}
            />
          );
        })}
      </div>
      {fades.length > 0 && (
        <div className="bo-moments__fades" aria-label="Points de passage">
          {fades.flatMap((f) => {
            // Fondu de part et d'autre de la poignée : de A à la poignée, puis de la poignée à B ;
            // chaque côté coupé à minuit.
            const cut = (x0: number, x1: number): [number, number][] => (x0 < 24 && x1 > 24 ? [[x0, 24], [0, x1 - 24]] : [[wrap(x0), wrap(x0) + x1 - x0]]);
            return (
              [
                ['a', cut(f.start, f.mid)],
                ['b', cut(f.mid, f.end)],
              ] as const
            ).flatMap(([side, parts]) =>
              parts.map(([x0, x1], k) => (
                <span key={`${f.a.id}-${side}${k}`} className={`bo-moments__zone is-${side}`} style={{ left: `${(x0 / 24) * 100}%`, width: `${((x1 - x0) / 24) * 100}%` }} />
              )),
            );
          })}
          {fades.map((f) => {
            const label = `Passage de « ${f.a.name || f.a.id} » à « ${f.b.name || f.b.id} » : moitié-moitié à ${formatHour(wrap(f.mid))}`;
            return (
              <button
                key={f.a.id}
                type="button"
                className={`bo-moments__fade${f.a.fade !== undefined ? ' is-set' : ''}`}
                style={{ left: `${(wrap(f.mid) / 24) * 100}%` }}
                title={`${label} (double-clic : au milieu)`}
                aria-label={label}
                onPointerDown={(e) => {
                  if (busy) return;
                  dragFade.current = f.a.id;
                  e.currentTarget.setPointerCapture(e.pointerId);
                }}
                onPointerMove={(e) => {
                  if (dragFade.current === f.a.id) setFade(f.a.id, hourAt(e.clientX));
                }}
                onPointerUp={() => {
                  dragFade.current = null;
                }}
                onDoubleClick={() => patch(f.a.id, { fade: undefined })}
              />
            );
          })}
          {fades.map((f) => {
            const label = `Fin du fondu vers « ${f.b.name || f.b.id} » : ${formatHour(wrap(f.end))} (début : ${formatHour(wrap(f.start))})`;
            return (
              <button
                key={`${f.a.id}-fin`}
                type="button"
                className={`bo-moments__end${f.a.fadeSpan !== undefined ? ' is-set' : ''}`}
                style={{ left: `${(atBar(f.end) / 24) * 100}%` }}
                title={`${label} — rapprocher du losange : fondu plus court (double-clic : tout l’intervalle)`}
                aria-label={label}
                onPointerDown={(e) => {
                  if (busy) return;
                  dragSpan.current = f.a.id;
                  e.currentTarget.setPointerCapture(e.pointerId);
                }}
                onPointerMove={(e) => {
                  if (dragSpan.current === f.a.id) setSpan(f.a.id, hourAt(e.clientX));
                }}
                onPointerUp={() => {
                  dragSpan.current = null;
                }}
                onDoubleClick={() => patch(f.a.id, { fadeSpan: undefined })}
              />
            );
          })}
        </div>
      )}
      <div className="bo-ramp__ends bo-field__hint">
        <span>0 h</span>
        <span>12 h</span>
        <span>24 h</span>
      </div>

      {moments.length ? (
        <ul className="bo-moments__list">
          {moments.map((m) => {
            const st = status(m);
            const info = api?.moment(m.id);
            const w = info && (st === 'ok' || st === 'moved') ? Math.round(info.weight * 100) : 0;
            return (
              <li key={m.id} className={m.id === sel ? 'is-on' : ''}>
                <button type="button" className="bo-moments__row" onClick={() => setSel(m.id)}>
                  <span className={`bo-moments__dot is-${st}`} />
                  <span className="bo-moments__name">{m.name || m.id}</span>
                  <span className="bo-field__hint">
                    {formatHour(m.hour)} · {labelOf(st)}
                    {w > 0 ? ` · ${w} % maintenant` : ''}
                    {sizes[m.id] ? ` · ${sizes[m.id]} Ko` : ''}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="bo-row">
          <Button icon={<Icon.plus size={15} />} onClick={() => setMoments(proposed(r, cycle))}>
            Proposer nuit, coucher et jour
          </Button>
        </div>
      )}

      {selected && (
        <div className="bo-moments__edit">
          <label className="bo-field">
            <span className="bo-field__label">Nom</span>
            <input className="bo-input" maxLength={40} value={selected.name ?? ''} placeholder={selected.id} onChange={(e) => patch(selected.id, { name: e.currentTarget.value || undefined })} />
          </label>
          <label className="bo-field">
            <span className="bo-field__label">Heure</span>
            <input
              className="bo-input"
              type="time"
              step={300}
              value={formatTime(selected.hour)}
              onChange={(e) => {
                const [hh, mm] = e.currentTarget.value.split(':').map(Number);
                if (Number.isFinite(hh) && Number.isFinite(mm)) patch(selected.id, { hour: snap(hh + mm / 60) });
              }}
            />
            {selected.capture && (
              <span className="bo-field__hint">
                Capturé soleil à {selected.capture.elevation.toLocaleString('fr-FR')}°, {selected.capture.rising ? 'montant' : 'descendant'}.
              </span>
            )}
          </label>
          {selFade && (
            <label className="bo-field">
              <span className="bo-field__label">Passage à « {selFade.b.name || selFade.b.id} » (moitié-moitié) à</span>
              <input
                className="bo-input"
                type="time"
                step={300}
                value={formatTime(wrap(selFade.mid))}
                onChange={(e) => {
                  const [hh, mm] = e.currentTarget.value.split(':').map(Number);
                  if (Number.isFinite(hh) && Number.isFinite(mm)) setFade(selected.id, hh + mm / 60);
                }}
              />
            </label>
          )}
          {selFade && (
            <label className="bo-field">
              <span className="bo-field__label">Fin du fondu (« {selFade.b.name || selFade.b.id} » seul) à</span>
              <input
                className="bo-input"
                type="time"
                step={300}
                value={formatTime(wrap(selFade.end))}
                onChange={(e) => {
                  const [hh, mm] = e.currentTarget.value.split(':').map(Number);
                  if (Number.isFinite(hh) && Number.isFinite(mm)) setSpan(selected.id, hh + mm / 60);
                }}
              />
              <span className="bo-field__hint">
                « {selected.name || selected.id} » seul jusqu’à {formatHour(wrap(selFade.start))}, fondu jusqu’à {formatHour(wrap(selFade.end))}
                {selFade.a.fadeSpan === undefined ? ' (tout l’intervalle).' : ` (${Math.round(selFade.a.fadeSpan * 100)} % de l’intervalle).`}
              </span>
            </label>
          )}
          <div className="bo-row">
            <Button icon={<Icon.camera size={15} />} disabled={!canCapture || !!busy} onClick={() => capture([selected.id])}>
              Capturer « {selected.name || selected.id} »
            </Button>
            <Button
              variant="ghost"
              icon={<Icon.trash size={15} />}
              disabled={!!busy}
              onClick={() => {
                setMoments(current().filter((m) => m.id !== selected.id));
                setSel(null);
              }}
            >
              Supprimer
            </Button>
          </div>
        </div>
      )}

      <div className="bo-row">
        {moments.length > 0 && (
          <Button icon={<Icon.camera size={15} />} disabled={!canCapture || !!busy || !todo.length} onClick={() => capture(todo)}>
            {todo.length ? `Capturer les moments à faire (${todo.length})` : 'Tous les moments sont capturés'}
          </Button>
        )}
        {moments.length > 0 && moments.length < MAX_PROBE_MOMENTS && (
          <Button variant="ghost" icon={<Icon.plus size={15} />} disabled={!!busy} onClick={() => add(hour)}>
            Ajouter à {formatHour(hour)}
          </Button>
        )}
      </div>
      {busy && (
        <>
          <span className="bo-field__hint">
            Capture de « {moments.find((m) => m.id === busy.id)?.name || busy.id} »… {Math.round(busy.p * 100)} %{busy.queue ? ` · encore ${busy.queue} après` : ''}
          </span>
          <div className="bo-probes__bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(busy.p * 100)}>
            <span style={{ width: `${busy.p * 100}%` }} />
          </div>
        </>
      )}
      {error && <p className="bo-warn">Capture interrompue : {error}</p>}
      {moments.some((m) => m.capture) && <span className="bo-field__hint">Fichiers dans probes/, chargés par le site : enregistrer la structure pour les garder.</span>}
    </div>
  );
}

const formatTime = (h: number) => {
  const m = Math.round(h * 60);
  return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
