import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { EASE_PRESETS, newShot, newShotId, type Ease } from '../viewer/config/motion';
import type { Shot, ShotPoint, Vec3 } from '../viewer/config/types';
import { createShotCurve } from '../viewer/scene/scenario';
import { useViewer } from './bridge';
import { Slider, Switch } from './fields';
import { Icon } from './icons';
import { Button, GizmoButton, XYZ } from './tourFields';

/**
 * Plans animés (boucle d'attente, parcours animé) : liste de plans repliables. Chaque
 * plan : ses points (vue de la caméra), sa durée (ou sa vitesse moyenne), sa courbe de
 * vitesse, l'enchaînement depuis le plan précédent (coupe ou raccord) et sa découpe.
 */

const sec = (msv: number) => Math.round(msv / 100) / 10;
const ms = (s: number) => Math.round(s * 1000);
const fmt = (n: number, d = 1) => n.toLocaleString('fr-FR', { maximumFractionDigits: d });

/** Plan en cours de lecture dans l'aperçu (surligné dans la liste). */
function usePlaying(kind: 'loop' | 'motion') {
  const viewer = useViewer();
  const [now, setNow] = useState<{ id: string; progress: number } | null>(null);
  useEffect(() => {
    if (!viewer) return;
    const id = window.setInterval(() => {
      const s = viewer.scenario.shot;
      const next = s && s.kind === kind ? { id: s.id, progress: Math.round(s.progress * 100) / 100 } : null;
      setNow((prev) => (prev?.id === next?.id && prev?.progress === next?.progress ? prev : next));
    }, 120);
    return () => window.clearInterval(id);
  }, [viewer, kind]);
  return now;
}

// ---- Courbe de vitesse ---------------------------------------------------------------------

const W = 168;
const PAD = 14;
const SZ = W - PAD * 2;
const toX = (x: number) => PAD + x * SZ;
const toY = (y: number) => PAD + (1 - y) * SZ;
const r2 = (v: number) => Math.round(v * 100) / 100;

/** Lecture du départ et de l'arrivée d'une courbe, en mots. */
function describe([x1, y1, x2, y2]: Ease) {
  // Direction de départ : vers la 1re poignée, ou vers la 2e si la 1re est sur le point.
  const slope = (dx: number, dy: number, ex: number, ey: number) => {
    const [x, y] = Math.hypot(dx, dy) > 0.001 ? [dx, dy] : [ex, ey];
    return x > 0.001 ? y / x : 9;
  };
  const startSlope = slope(x1, y1, x2, y2);
  const endSlope = slope(1 - x2, 1 - y2, 1 - x1, 1 - y1);
  const start = startSlope < 0.35 ? 'Départ lissé' : startSlope > 1.6 ? 'Départ d’un coup' : 'Départ régulier';
  const end = endSlope < 0.35 ? 'arrivée lissée' : endSlope > 1.6 ? 'arrivée d’un coup' : 'arrivée régulière';
  return `${start} · ${end}`;
}

/**
 * Éditeur de courbe (cubic-bezier, comme en CSS) : avancement sur le chemin (vertical)
 * en fonction du temps (horizontal). Deux poignées : départ (bas gauche) et arrivée
 * (haut droit). Pente douce au départ : démarrage lissé ; pente raide : d'un coup.
 */
export function EaseEditor({ value, onChange, readOnly }: { value: Ease; onChange: (e: Ease) => void; readOnly?: boolean }) {
  const svg = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<0 | 1 | null>(null);
  const [x1, y1, x2, y2] = value;
  const pointer = (e: React.PointerEvent) => {
    const r = svg.current!.getBoundingClientRect();
    const k = W / r.width;
    const x = Math.min(Math.max(((e.clientX - r.left) * k - PAD) / SZ, 0), 1);
    const y = Math.min(Math.max(1 - ((e.clientY - r.top) * k - PAD) / SZ, 0), 1);
    return [r2(x), r2(y)] as const;
  };
  const move = (e: React.PointerEvent) => {
    if (drag === null || readOnly) return;
    const [x, y] = pointer(e);
    onChange(drag === 0 ? [x, y, x2, y2] : [x1, y1, x, y]);
  };
  const preset = EASE_PRESETS.find((p) => p.value.every((v, i) => Math.abs(v - value[i]) < 0.005));
  const handle = (i: 0 | 1, hx: number, hy: number, ax: number, ay: number) => (
    <g>
      <line x1={toX(ax)} y1={toY(ay)} x2={toX(hx)} y2={toY(hy)} className="bo-ease__arm" />
      <circle
        cx={toX(hx)}
        cy={toY(hy)}
        r={7}
        className={`bo-ease__handle${drag === i ? ' is-drag' : ''}`}
        onPointerDown={(e) => {
          if (readOnly) return;
          (e.currentTarget as Element).setPointerCapture(e.pointerId);
          setDrag(i);
        }}
      />
    </g>
  );
  return (
    <div className="bo-ease">
      <svg ref={svg} viewBox={`0 0 ${W} ${W}`} className="bo-ease__svg" onPointerMove={move} onPointerUp={() => setDrag(null)} onPointerCancel={() => setDrag(null)} role="img" aria-label="Courbe de vitesse">
        <rect x={PAD} y={PAD} width={SZ} height={SZ} className="bo-ease__box" />
        <line x1={toX(0)} y1={toY(0)} x2={toX(1)} y2={toY(1)} className="bo-ease__diag" />
        <path d={`M${toX(0)},${toY(0)} C${toX(x1)},${toY(y1)} ${toX(x2)},${toY(y2)} ${toX(1)},${toY(1)}`} className="bo-ease__curve" />
        {handle(0, x1, y1, 0, 0)}
        {handle(1, x2, y2, 1, 1)}
        <text x={PAD} y={W - 2} className="bo-ease__label">temps →</text>
        <text x={4} y={PAD + 2} className="bo-ease__label" transform={`rotate(-90 4 ${PAD + 2})`} textAnchor="end">
          chemin →
        </text>
      </svg>
      <div className="bo-ease__side">
        <div className="bo-ease__presets">
          {EASE_PRESETS.map((p) => (
            <button key={p.id} type="button" title={p.hint} className={preset?.id === p.id ? 'is-on' : ''} disabled={readOnly} onClick={() => onChange([...p.value])}>
              {p.label}
            </button>
          ))}
        </div>
        <small className="bo-scn__hint">{describe(value)}</small>
        <small className="bo-scn__hint bo-mono">
          cubic-bezier({x1}, {y1}, {x2}, {y2})
        </small>
      </div>
    </div>
  );
}

// ---- Points d'un plan ----------------------------------------------------------------------

function ShotPoints({ markerPrefix, points, onChange, readOnly }: { markerPrefix: string; points: ShotPoint[]; onChange: (p: ShotPoint[]) => void; readOnly?: boolean }) {
  const viewer = useViewer();
  const [open, setOpen] = useState<number | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const set = (i: number, patch: Partial<ShotPoint>) => onChange(points.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  const pose = () => {
    const p = viewer?.view.pose();
    return p ? { position: p.position, target: p.target } : null;
  };
  const move = (from: number, to: number) => {
    if (to < 0 || to >= points.length || from === to) return;
    const next = [...points];
    const [p] = next.splice(from, 1);
    next.splice(to, 0, p);
    onChange(next);
  };
  return (
    <div className="bo-scn__points">
      {points.map((p, i) => (
        <div
          key={i}
          className={`bo-item${drag === i ? ' is-drag' : ''}`}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            if (drag !== null) move(drag, i);
            setDrag(null);
          }}
        >
          <div className="bo-item__head">
            <span className="bo-item__handle">
              <span
                className="bo-grip"
                draggable={!readOnly}
                title="Glisser pour changer l'ordre"
                onDragStart={(e) => {
                  setDrag(i);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onDragEnd={() => setDrag(null)}
              >
                <Icon.grip size={16} />
              </span>
              <span className="bo-num bo-num--loop">{i + 1}</span>
              {i === 0 ? 'Départ' : i === points.length - 1 ? 'Arrivée' : 'Passage'}
            </span>
            <span className="bo-scn__actions">
              <GizmoButton markerKey={`${markerPrefix}:${i}`} label="" onMove={(position: Vec3) => set(i, { position })} />
              <Button
                variant="ghost"
                icon={<Icon.camera size={15} />}
                title="Remplacer par la vue actuelle de la caméra"
                disabled={readOnly || !viewer}
                onClick={() => {
                  const v = pose();
                  if (v) set(i, v);
                }}
              />
              <Button variant="ghost" icon={<Icon.eye size={15} />} title="Placer la caméra sur ce point" disabled={!viewer} onClick={() => viewer?.view.setPose(p.position, p.target)} />
              <Button variant="ghost" icon={open === i ? <Icon.chevronUp size={15} /> : <Icon.chevronDown size={15} />} title="Coordonnées" onClick={() => setOpen(open === i ? null : i)} />
              <Button variant="ghost" icon={<Icon.trash size={15} />} title="Supprimer ce point" disabled={readOnly} onClick={() => onChange(points.filter((_, j) => j !== i))} />
            </span>
          </div>
          {open === i && (
            <div className="bo-scn__coords">
              <small>Position de la caméra</small>
              <XYZ value={p.position} onChange={(position: Vec3) => set(i, { position })} readOnly={readOnly} />
              <small>Point regardé</small>
              <XYZ value={p.target} onChange={(target: Vec3) => set(i, { target })} readOnly={readOnly} />
            </div>
          )}
        </div>
      ))}
      <Button
        variant="dashed"
        icon={<Icon.plus size={15} />}
        disabled={readOnly || !viewer}
        onClick={() => {
          const v = pose();
          if (v) onChange([...points, v]);
        }}
      >
        Ajouter la vue actuelle
      </Button>
      {points.length < 2 && <p className="bo-scn__warn">Au moins 2 points pour former un chemin.</p>}
    </div>
  );
}

// ---- Plan ------------------------------------------------------------------------------------

function ShotCard(p: {
  kind: 'loop' | 'motion';
  shot: Shot;
  index: number;
  count: number;
  playing: { id: string; progress: number } | null;
  onChange: (s: Shot) => void;
  onMove: (to: number) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onPlay: () => void;
  renderCut: (shot: Shot, set: (patch: { cut?: string[]; ownCut?: boolean }) => void) => ReactNode;
  readOnly?: boolean;
  /** Glisser-déposer : plan déplacé, survol. */
  dragging: boolean;
  dropTarget: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDragOver: () => void;
  onDrop: () => void;
}) {
  const { shot } = p;
  const [open, setOpen] = useState(false);
  const set = (patch: Partial<Shot>) => p.onChange({ ...shot, ...patch });
  // Longueur du chemin : vitesse moyenne affichée et réglable.
  const length = useMemo(() => (shot.points.length >= 2 ? createShotCurve(shot).length : 0), [shot]);
  const speed = length > 0 ? length / (shot.durationMs / 1000) : 0;
  const isPlaying = p.playing?.id === shot.id;
  return (
    <section
      className={`bo-scn bo-step bo-shot${open ? ' is-open' : ''}${isPlaying ? ' is-playing' : ''}${p.dragging ? ' is-drag' : ''}${p.dropTarget ? ' is-drop' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        p.onDragOver();
      }}
      onDrop={(e) => {
        e.preventDefault();
        p.onDrop();
      }}
    >
      <header className="bo-scn__head bo-step__head">
        <span
          className="bo-grip bo-shot__grip"
          draggable={!p.readOnly}
          title="Glisser pour changer l’ordre des plans"
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = 'move';
            p.onDragStart();
          }}
          onDragEnd={p.onDragEnd}
        >
          <Icon.grip size={16} />
        </span>
        <button type="button" className="bo-step__toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="bo-num bo-num--loop">{p.index + 1}</span>
          <span className="bo-step__title">
            <b>{shot.name || `Plan ${p.index + 1}`}</b>
            <small>
              {p.index === 0 && p.kind === 'motion' ? 'Début' : shot.enter === 'cut' ? 'Cut' : 'Raccord doux'} · {shot.points.length} point{shot.points.length > 1 ? 's' : ''} · {fmt(sec(shot.durationMs))} s
              {speed > 0 ? ` · ${fmt(speed)} m/s` : ''}
            </small>
          </span>
        </button>
        <span className="bo-shot__order">
          <button type="button" title="Monter (plan précédent)" aria-label="Monter" disabled={p.readOnly || p.index === 0} onClick={() => p.onMove(p.index - 1)}>
            <Icon.chevronUp size={14} />
          </button>
          <button type="button" title="Descendre (plan suivant)" aria-label="Descendre" disabled={p.readOnly || p.index === p.count - 1} onClick={() => p.onMove(p.index + 1)}>
            <Icon.chevronDown size={14} />
          </button>
        </span>
        {isPlaying && <i className="bo-shot__progress" style={{ width: `${p.playing!.progress * 100}%` }} aria-hidden="true" />}
      </header>
      {open && (
        <div className="bo-scn__body">
          <label className="bo-cut__row">
            <span>Nom</span>
            <input className="bo-input" value={shot.name} disabled={p.readOnly} onChange={(e) => set({ name: e.currentTarget.value })} />
          </label>
          <div className="bo-cut__row">
            <span>{p.index === 0 ? 'En boucle, après le dernier plan' : 'Depuis le plan précédent'}</span>
            <div className="bo-seg bo-seg--block" role="radiogroup">
              {(
                [
                  ['cut', 'Cut'],
                  ['blend', 'Raccord doux'],
                ] as const
              ).map(([v, l]) => (
                <button key={v} type="button" role="radio" aria-checked={shot.enter === v} className={shot.enter === v ? 'is-on' : ''} disabled={p.readOnly} onClick={() => set({ enter: v })}>
                  {l}
                </button>
              ))}
            </div>
          </div>
          <ShotPoints markerPrefix={`scn:${p.kind}.${shot.id}`} points={shot.points} readOnly={p.readOnly} onChange={(points) => set({ points })} />
          <Switch label="Chemin fermé" hint="Le chemin revient au premier point sans à-coup (boucle d’un seul plan)" value={shot.closed} readOnly={p.readOnly} onChange={(closed) => set({ closed })} />
          <div className="bo-scn__sub">
            <b>Vitesse</b>
            <small>Du premier au dernier point{length > 0 ? ` · chemin de ${fmt(length, 0)} m` : ''}</small>
          </div>
          <Slider label="Durée du plan" min={0.5} max={120} step={0.1} unit="s" value={sec(shot.durationMs)} readOnly={p.readOnly} onChange={(v) => set({ durationMs: ms(v) })} />
          {length > 0 && (
            <label className="bo-cut__row">
              <span>Vitesse moyenne</span>
              <label className="bo-mini">
                <input
                  type="number"
                  min={0.1}
                  step={0.1}
                  value={Math.round(speed * 10) / 10}
                  disabled={p.readOnly}
                  onChange={(e) => {
                    const v = Number(e.currentTarget.value);
                    if (Number.isFinite(v) && v > 0) set({ durationMs: Math.max(500, ms(length / v)) });
                  }}
                />
                m/s
              </label>
            </label>
          )}
          <EaseEditor value={shot.ease} readOnly={p.readOnly} onChange={(ease) => set({ ease })} />
          {p.renderCut(shot, (x) => set(x))}
          <div className="bo-scn__bar">
            <Button icon={<Icon.play size={15} />} disabled={shot.points.length < 2} onClick={p.onPlay}>
              Jouer depuis ce plan
            </Button>
            <Button variant="ghost" icon={<Icon.copy size={15} />} title="Dupliquer ce plan" disabled={p.readOnly} onClick={p.onDuplicate} />
            <Button variant="ghost" icon={<Icon.trash size={15} />} title="Supprimer ce plan" disabled={p.readOnly} onClick={p.onDelete} />
          </div>
        </div>
      )}
    </section>
  );
}

/** Liste des plans d'une suite (boucle d'attente ou parcours animé). */
export function ShotList(p: {
  kind: 'loop' | 'motion';
  shots: Shot[];
  onChange: (shots: Shot[]) => void;
  renderCut: (shot: Shot, set: (patch: { cut?: string[]; ownCut?: boolean }) => void) => ReactNode;
  readOnly?: boolean;
}) {
  const viewer = useViewer();
  const playing = usePlaying(p.kind);
  const { shots } = p;
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const moveShot = (from: number, to: number) => {
    if (from === to || to < 0 || to >= shots.length) return;
    const next = [...shots];
    const [x] = next.splice(from, 1);
    next.splice(to, 0, x);
    p.onChange(next);
  };
  const total = shots.reduce((a, s) => a + (s.points.length >= 2 ? s.durationMs : 0), 0);
  const play = (from: number) => (p.kind === 'loop' ? viewer?.scenario.playLoop(from) : viewer?.scenario.playMotion(from));
  return (
    <div className="bo-shots">
      <div className="bo-shots__head">
        <small className="bo-scn__hint">
          {shots.length} plan{shots.length > 1 ? 's' : ''} · {fmt(sec(total))} s au total
        </small>
        <Button icon={<Icon.play size={15} />} disabled={!viewer || !shots.some((s) => s.points.length >= 2)} onClick={() => play(0)}>
          Jouer
        </Button>
      </div>
      {shots.map((s, i) => (
        <ShotCard
          key={s.id}
          kind={p.kind}
          shot={s}
          index={i}
          count={shots.length}
          playing={playing}
          readOnly={p.readOnly}
          renderCut={p.renderCut}
          onChange={(next) => p.onChange(shots.map((x, j) => (j === i ? next : x)))}
          onMove={(to) => moveShot(i, to)}
          dragging={drag === i}
          dropTarget={drag !== null && over === i && drag !== i}
          onDragStart={() => setDrag(i)}
          onDragEnd={() => {
            setDrag(null);
            setOver(null);
          }}
          onDragOver={() => setOver(i)}
          onDrop={() => {
            if (drag !== null) moveShot(drag, i);
            setDrag(null);
            setOver(null);
          }}
          onDuplicate={() => p.onChange([...shots.slice(0, i + 1), { ...structuredClone(s), id: newShotId(), name: `${s.name} (copie)` }, ...shots.slice(i + 1)])}
          onDelete={() => p.onChange(shots.filter((_, j) => j !== i))}
          onPlay={() => play(i)}
        />
      ))}
      <Button variant="dashed" icon={<Icon.plus size={15} />} disabled={p.readOnly} onClick={() => p.onChange([...shots, newShot(`Plan ${shots.length + 1}`)])}>
        Ajouter un plan
      </Button>
    </div>
  );
}
