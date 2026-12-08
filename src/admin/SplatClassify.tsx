import { useCallback, useEffect, useRef, useState } from 'react';
import { BufferAttribute, BufferGeometry, Group, Mesh, MeshBasicMaterial, Points, PointsMaterial, type Object3D } from 'three';
import { CLASSES, DEFAULT_CLASSIFY, type ClassifyParams } from '../../integrations/splat-classify-options';
import type { ObjectTransform, SceneObject } from '../viewer/config/scene-model';
import { useViewer } from './bridge';
import { Slider } from './fields';
import { Icon } from './icons';
import { activeProject } from './project';
import { Button } from './tourFields';

/**
 * TRI AUTOMATIQUE d'un nuage de splats (back-office local) : sol (simulation de tissu), puis
 * végétation basse et arbres selon la hauteur au-dessus du sol, indice de vert en option.
 * Calcul côté serveur sur le fichier complet ; aperçu coloré par catégorie dans la vue (points
 * à la place des splats) et terrain calculé. Rien n'est publié : le résultat servira aux calques.
 */
const API = '/__admin/splat-classify';

interface Meta {
  source: string;
  count: number;
  params: ClassifyParams;
  transform?: Partial<ObjectTransform>;
  counts: number[];
  iterations: number;
  ms: number;
  date: number;
}

const RIGID: { v: 1 | 2 | 3; label: string; hint: string }[] = [
  { v: 1, label: 'Accidenté', hint: 'Talus, fossés : le tissu épouse le relief' },
  { v: 2, label: 'Ondulé', hint: 'Pentes douces' },
  { v: 3, label: 'Plat', hint: 'Terrain plat : le tissu reste tendu sous les arbres' },
];
const nf = (n: number) => n.toLocaleString('fr-FR');
const sameT = (a: Partial<ObjectTransform> | undefined, b: ObjectTransform) =>
  !!a && (['position', 'rotation', 'scale'] as const).every((k) => (a[k] ?? []).every((v, i) => Math.abs(v - b[k][i]) < 1e-4));

export function SplatClassify({ object, transform }: { object: SceneObject & { file: string }; transform: ObjectTransform }) {
  const viewer = useViewer();
  const slug = activeProject().slug;
  const [params, setParams] = useState<ClassifyParams>(DEFAULT_CLASSIFY);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [busy, setBusy] = useState<'' | 'run' | 'preview'>('');
  const [error, setError] = useState('');
  const [preview, setPreview] = useState(false);
  const [shown, setShown] = useState([true, true, true, true]);
  const [terrain, setTerrain] = useState(false);
  const overlay = useRef<{ group: Group; layers: Points[]; terrain: Mesh; hidden: Object3D | null; root: Object3D; wasVisible: boolean } | null>(null);
  const q = `project=${encodeURIComponent(slug)}&id=${encodeURIComponent(object.id)}`;

  // Dernier tri enregistré pour cet objet.
  useEffect(() => {
    let off = false;
    setMeta(null);
    setError('');
    fetch(`${API}?${q}`)
      .then((r) => r.json())
      .then((d: { meta?: Meta | null; error?: string }) => {
        if (off) return;
        if (d.error) setError(d.error);
        setMeta(d.meta ?? null);
        setParams({ ...DEFAULT_CLASSIFY, ...(d.meta?.params ?? {}) });
      })
      .catch(() => {});
    return () => {
      off = true;
    };
  }, [q]);

  const removeOverlay = useCallback(() => {
    const o = overlay.current;
    if (!o) return;
    o.group.removeFromParent();
    o.terrain.removeFromParent();
    for (const p of o.layers) {
      p.geometry.dispose();
      (p.material as PointsMaterial).dispose();
    }
    o.terrain.geometry.dispose();
    (o.terrain.material as MeshBasicMaterial).dispose();
    if (o.hidden) o.hidden.visible = true;
    o.root.visible = o.wasVisible;
    overlay.current = null;
  }, []);
  useEffect(() => () => removeOverlay(), [removeOverlay, object.id]);
  useEffect(() => {
    if (!preview) removeOverlay();
  }, [preview, removeOverlay]);

  const loadPreview = useCallback(async () => {
    const root = viewer?.objects.root(object.id);
    if (!root) return setError('Objet absent de la vue');
    setBusy('preview');
    setError('');
    try {
      const r = await fetch(`${API}?${q}&file=${encodeURIComponent(object.file)}&preview`);
      if (!r.ok) throw new Error(((await r.json()) as { error?: string }).error ?? 'Aperçu impossible');
      const buf = await r.arrayBuffer();
      const len = new DataView(buf).getUint32(0, true);
      const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, len))) as {
        count: number;
        cloth: { x0: number; z0: number; cell: number; nx: number; nz: number };
      };
      const m = head.count;
      const { x0, z0, cell, nx, nz } = head.cloth;
      let off = 4 + len;
      const pos = new Float32Array(buf, off, m * 3);
      off += m * 12;
      const heights = new Float32Array(buf, off, nx * nz);
      off += nx * nz * 4;
      const cls = new Uint8Array(buf, off, m);
      removeOverlay();
      // Un nuage de points par catégorie (affichage par catégorie sans reconstruire).
      const group = new Group();
      group.name = `${object.id}:tri`;
      const layers = CLASSES.map((c) => {
        let n = 0;
        for (let i = 0; i < m; i++) if (cls[i] === c.id) n++;
        const p = new Float32Array(n * 3);
        for (let i = 0, j = 0; i < m; i++) if (cls[i] === c.id) p.set(pos.subarray(i * 3, i * 3 + 3), 3 * j++);
        const g = new BufferGeometry();
        g.setAttribute('position', new BufferAttribute(p, 3));
        const pts = new Points(g, new PointsMaterial({ size: 2, sizeAttenuation: false, toneMapped: false, fog: false }));
        (pts.material as PointsMaterial).color.setRGB(c.color[0], c.color[1], c.color[2]);
        pts.name = `${object.id}:tri:${c.key}`;
        pts.frustumCulled = false;
        group.add(pts);
        return pts;
      });
      root.add(group);
      // Terrain calculé (coordonnées de la scène, au moment du calcul) en fil de fer.
      const tp = new Float32Array(nx * nz * 3);
      for (let j = 0; j < nz; j++)
        for (let i = 0; i < nx; i++) tp.set([x0 + i * cell, heights[j * nx + i], z0 + j * cell], (j * nx + i) * 3);
      const idx = new Uint32Array((nx - 1) * (nz - 1) * 6);
      let k = 0;
      for (let j = 0; j < nz - 1; j++)
        for (let i = 0; i < nx - 1; i++) {
          const a = j * nx + i;
          idx.set([a, a + nx, a + 1, a + 1, a + nx, a + nx + 1], k);
          k += 6;
        }
      const tg = new BufferGeometry();
      tg.setAttribute('position', new BufferAttribute(tp, 3));
      tg.setIndex(new BufferAttribute(idx, 1));
      const tm = new Mesh(tg, new MeshBasicMaterial({ color: 0xff8a2a, wireframe: true, transparent: true, opacity: 0.5, depthWrite: false, toneMapped: false, fog: false }));
      tm.name = `${object.id}:tri:terrain`;
      tm.frustumCulled = false;
      root.parent?.add(tm);
      const hidden = root.getObjectByName(`${object.id}:splats`) ?? null;
      if (hidden) hidden.visible = false;
      // Objet masqué dans la scène : affiché le temps de l'aperçu.
      const wasVisible = root.visible;
      root.visible = true;
      overlay.current = { group, layers, terrain: tm, hidden, root, wasVisible };
      setPreview(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPreview(false);
    } finally {
      setBusy('');
    }
  }, [viewer, object.id, object.file, q, removeOverlay]);

  // Catégories et terrain affichés.
  useEffect(() => {
    const o = overlay.current;
    if (!o) return;
    o.layers.forEach((p, i) => (p.visible = shown[i]));
    o.terrain.visible = terrain;
  }, [shown, terrain, preview, busy]);

  const run = async () => {
    setBusy('run');
    setError('');
    try {
      const r = await fetch(`${API}?${q}&action=run`, {
        method: 'POST',
        body: JSON.stringify({ file: object.file, transform, params }),
      });
      const d = (await r.json()) as { meta?: Meta; error?: string };
      if (!r.ok || !d.meta) throw new Error(d.error ?? 'Calcul impossible');
      setMeta(d.meta);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy('');
      return;
    }
    setBusy('');
    if (preview || overlay.current) await loadPreview();
  };

  const set = <K extends keyof ClassifyParams>(k: K, v: ClassifyParams[K]) => setParams((p) => ({ ...p, [k]: v }));
  const total = meta ? meta.counts.reduce((a, b) => a + b, 0) : 0;

  return (
    <div className="bo-field">
      <span className="bo-field__label">Tri automatique (sol, végétation)</span>
      <small className="bo-field__hint">
        Calculé sur le fichier complet (pour un .rad, sa source dans models/src). Le sol est trouvé par un tissu posé sous le nuage
        retourné ; le reste est classé selon sa hauteur au-dessus du sol. Rien n’est publié ni modifié : le résultat servira aux calques.
      </small>
      <Slider label="Maille du tissu" min={0.3} max={5} step={0.1} value={params.cell} onChange={(v) => set('cell', v)} />
      <span className="bo-field__hint">Terrain</span>
      <div className="bo-row">
        {RIGID.map((r) => (
          <Button key={r.v} on={params.rigidness === r.v} title={r.hint} onClick={() => set('rigidness', r.v)}>
            {r.label}
          </Button>
        ))}
      </div>
      <Slider label="Distance au sol" min={0.05} max={2} step={0.05} value={params.threshold} onChange={(v) => set('threshold', v)} />
      <Slider label="Végétation basse jusqu’à" min={0.3} max={10} step={0.1} value={params.lowMax} onChange={(v) => set('lowMax', v)} />
      <details>
        <summary className="bo-field__hint">Réglages avancés</summary>
        <Slider label="Opacité minimale pour le sol" min={0} max={0.95} step={0.05} unit={null} value={params.minOpacity} onChange={(v) => set('minOpacity', v)} />
        <Slider label="Points bas ignorés par maille" min={0} max={10} step={1} unit={null} value={params.ignoreLowest} onChange={(v) => set('ignoreLowest', v)} />
        <label className="bo-check">
          <input type="checkbox" checked={params.green} onChange={(e) => set('green', e.currentTarget.checked)} /> Indice de vert : hors sol, ce qui
          n’est pas vert reste non classé
        </label>
        {params.green && (
          <Slider label="Vert minimal" min={-0.2} max={0.3} step={0.01} unit={null} value={params.greenMin} onChange={(v) => set('greenMin', v)} />
        )}
        <Button variant="ghost" icon={<Icon.undo size={15} />} onClick={() => setParams(DEFAULT_CLASSIFY)}>
          Réglages par défaut
        </Button>
      </details>
      <div className="bo-row">
        <Button icon={<Icon.check size={15} />} disabled={!!busy} onClick={run}>
          {busy === 'run' ? 'Calcul…' : meta ? 'Recalculer' : 'Calculer'}
        </Button>
        {meta && (
          <Button on={preview} disabled={!!busy} onClick={() => (preview ? setPreview(false) : loadPreview())}>
            {busy === 'preview' ? 'Chargement…' : 'Aperçu coloré'}
          </Button>
        )}
      </div>
      {error && <p className="bo-warn">{error}</p>}
      {meta && (
        <>
          {CLASSES.map((c, i) => (
            <label key={c.key} className="bo-check" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {preview && (
                <input type="checkbox" checked={shown[i]} onChange={(e) => setShown((s) => s.map((v, j) => (j === i ? e.currentTarget.checked : v)))} />
              )}
              <span
                aria-hidden="true"
                style={{ width: 12, height: 12, borderRadius: 3, background: `rgb(${c.color.map((v) => Math.round(v * 255)).join(',')})` }}
              />
              <span style={{ flex: 1 }}>{c.label}</span>
              <small className="bo-field__hint">
                {nf(meta.counts[i])} ({(total ? meta.counts[i] / total : 0).toLocaleString('fr-FR', { style: 'percent', maximumFractionDigits: 1 })})
              </small>
            </label>
          ))}
          {preview && (
            <label className="bo-check">
              <input type="checkbox" checked={terrain} onChange={(e) => setTerrain(e.currentTarget.checked)} /> Terrain calculé (fil de fer)
            </label>
          )}
          <small className="bo-field__hint">
            {nf(meta.count)} splats de {meta.source}, {meta.iterations} itérations, {(meta.ms / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} s —{' '}
            {new Date(meta.date).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}
          </small>
          {!sameT(meta.transform, transform) && <p className="bo-warn">Placement changé depuis le calcul : recalculer (le sol dépend de la verticale).</p>}
          {preview && <small className="bo-field__hint">Aperçu : un point par splat (au plus 800 000), le nuage est masqué pendant l’aperçu.</small>}
        </>
      )}
    </div>
  );
}
