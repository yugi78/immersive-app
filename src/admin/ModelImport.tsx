import { useEffect, useRef, useState } from 'react';
import { activeProject } from './project';
import { Icon } from './icons';
import { Button } from './tourFields';
import { DEFAULT_NORMAL_ANGLE, NORMAL_MODES, type NormalMode } from '../../integrations/normals';

/**
 * Import d'un modèle 3D (GLB) dans le projet — back-office LOCAL uniquement : le fichier
 * est envoyé au serveur de dev, qui garde la source (models/src/, hors Git), en écrit
 * une version optimisée (models/) et ajoute l'objet à la scène (ou remplace le fichier
 * d'un objet existant). Réglages : géométrie (normales, meshopt), textures (garder, JPEG, WebP,
 * KTX2 ETC1S / UASTC), qualité, taille maximale, encodeur KTX2.
 */
type TextureMode = 'keep' | 'jpeg' | 'webp' | 'etc1s' | 'uastc';
interface Settings {
  meshopt: boolean;
  quantizePosition: number;
  stripUnused: boolean;
  normals: NormalMode;
  normalAngle: number;
  textures: TextureMode;
  quality: Record<TextureMode, number>;
  effort: number;
  maxTextureSize: number;
  encoder: 'auto' | 'ktx' | 'wasm';
}
const DEFAULTS: Settings = {
  meshopt: true,
  quantizePosition: 16,
  stripUnused: true,
  normals: 'angle',
  normalAngle: DEFAULT_NORMAL_ANGLE,
  textures: 'webp',
  quality: { keep: 0, jpeg: 90, webp: 90, etc1s: 255, uastc: 2 },
  effort: 5,
  // Au-delà, un téléphone manque de mémoire (voir loaders/textureBudget.ts).
  maxTextureSize: 4096,
  encoder: 'auto',
};
const KEY = 'pv-model-import';
const REPORT_KEY = 'pv-model-import-report';
const load = (): Settings => {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    // Réglages gardés d'avant la limite de 4096 px : l'ancien défaut (« taille d'origine ») n'était pas un choix.
    if (!saved.v && saved.maxTextureSize === 0) delete saved.maxTextureSize;
    return { ...DEFAULTS, ...saved };
  } catch {
    return DEFAULTS;
  }
};
const TEXTURE_MODES: { id: TextureMode; name: string; hint: string }[] = [
  { id: 'keep', name: 'Garder', hint: 'Textures d’origine, sans recompression' },
  { id: 'jpeg', name: 'JPEG', hint: 'Léger ; pas de transparence' },
  { id: 'webp', name: 'WebP', hint: 'Léger, net ; 100 = sans perte' },
  { id: 'etc1s', name: 'KTX2 ETC1S', hint: 'Très léger en mémoire et en poids ; lisse les détails fins (adapté aux textures unies, clay)' },
  { id: 'uastc', name: 'KTX2 UASTC', hint: 'Qualité élevée, plus lourd ; reste compressé dans la carte graphique' },
];
const QUALITY: Record<TextureMode, { min: number; max: number; step: number; label: string }> = {
  keep: { min: 0, max: 0, step: 1, label: '' },
  jpeg: { min: 40, max: 100, step: 1, label: 'Qualité JPEG' },
  webp: { min: 40, max: 100, step: 1, label: 'Qualité WebP (100 : sans perte)' },
  etc1s: { min: 1, max: 255, step: 1, label: 'Qualité ETC1S (1–255)' },
  uastc: { min: 0, max: 3, step: 1, label: 'Qualité UASTC (0–3 ; en dessous de 3 : RDO, plus léger)' },
};
const mo = (n: number) => `${(n / 1e6).toFixed(2)} Mo`;

interface Report {
  name: string;
  id: string;
  before: number;
  after: number;
  seconds: number;
  encoder?: string;
  textures: { name: string; size: string; before: number; after: number }[];
  warnings: string[];
}

export function ModelImport({ objects, materials, dirty }: { objects: { id: string; name?: string }[]; materials: string[]; dirty: boolean }) {
  const [open, setOpen] = useState(false);
  const [s, setS] = useState<Settings>(load);
  const [file, setFile] = useState<File | null>(null);
  const [objectName, setObjectName] = useState('');
  const [material, setMaterial] = useState(materials[0] ?? '');
  const [replace, setReplace] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [ktx, setKtx] = useState<boolean | null>(null);
  const [report, setReport] = useState<Report | null>(() => {
    try {
      const r = sessionStorage.getItem(REPORT_KEY);
      if (r) sessionStorage.removeItem(REPORT_KEY);
      return r ? (JSON.parse(r) as Report) : null;
    } catch {
      return null;
    }
  });
  const input = useRef<HTMLInputElement>(null);
  const set = (patch: Partial<Settings>) =>
    setS((v) => {
      const next = { ...v, ...patch };
      try {
        localStorage.setItem(KEY, JSON.stringify({ ...next, v: 2 }));
      } catch {
        // préférence non conservée
      }
      return next;
    });
  useEffect(() => {
    if (!open || ktx !== null) return;
    fetch('/__admin/import-model?probe')
      .then((r) => r.json())
      .then((j: { ktx?: boolean }) => setKtx(!!j.ktx))
      .catch(() => setKtx(false));
  }, [open, ktx]);
  const isKtx = s.textures === 'etc1s' || s.textures === 'uastc';
  const q = QUALITY[s.textures];

  async function start() {
    if (!file) return;
    setError('');
    setBusy(`Envoi et optimisation de ${file.name}…${isKtx && (s.encoder === 'wasm' || (s.encoder === 'auto' && !ktx)) ? ' (encodeur intégré : compter environ une minute par texture 2048 px)' : ''}`);
    try {
      const options = {
        meshopt: s.meshopt,
        quantizePosition: s.quantizePosition,
        stripUnused: s.stripUnused,
        normals: s.normals,
        normalAngle: s.normalAngle,
        textures: s.textures,
        quality: s.quality[s.textures],
        effort: s.effort,
        maxTextureSize: s.maxTextureSize,
        encoder: s.encoder,
        objectName: objectName || undefined,
        material: material || undefined,
        replace: replace || undefined,
      };
      const url = `/__admin/import-model?project=${encodeURIComponent(activeProject().slug)}&name=${encodeURIComponent(file.name)}&options=${encodeURIComponent(JSON.stringify(options))}`;
      const res = await fetch(url, { method: 'POST', body: file });
      const out = await res.json().catch(() => ({ error: 'Réponse invalide (serveur de dev à relancer ?)' }));
      if (!res.ok) throw new Error(out.error ?? `HTTP ${res.status}`);
      const r: Report = { name: file.name, id: out.id, ...out.report, warnings: out.warnings ?? [] };
      // scene.json a changé : la page va se recharger ; le compte rendu est gardé pour la suite.
      try {
        sessionStorage.setItem(REPORT_KEY, JSON.stringify(r));
      } catch {
        // tant pis
      }
      setReport(r);
      setBusy('Modèle importé · rechargement de l’aperçu…');
      // Nouvelle structure : la page est rechargée (aperçu, liste des objets).
      setTimeout(() => location.reload(), 900);
    } catch (err) {
      setBusy(null);
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="bo-import">
      {report && (
        <div className="bo-import__report">
          <b>
            {report.name} → objet « {report.id} »
          </b>
          <span>
            {mo(report.before)} → <b>{mo(report.after)}</b> en {report.seconds} s{report.encoder ? ` · KTX2 : ${report.encoder === 'ktx' ? 'KTX-Software' : 'encodeur intégré'}` : ''}
          </span>
          {report.textures.length > 0 && (
            <ul>
              {report.textures.map((t, i) => (
                <li key={i}>
                  {t.name} {t.size} : {mo(t.before)} → {mo(t.after)}
                </li>
              ))}
            </ul>
          )}
          {report.warnings.map((w, i) => (
            <p key={i} className="bo-warn">
              {w}
            </p>
          ))}
          <Button variant="ghost" icon={<Icon.close size={14} />} onClick={() => setReport(null)}>
            Fermer
          </Button>
        </div>
      )}
      {!open ? (
        <Button variant="dashed" icon={<Icon.upload size={15} />} onClick={() => setOpen(true)}>
          Importer un modèle 3D (.glb)
        </Button>
      ) : (
        <div className="bo-import__form">
          <div className="bo-scn__sechead">
            <b>Importer un modèle 3D</b>
            <small>En local uniquement. La source est gardée dans models/src/ (hors Git), la version optimisée dans models/.</small>
          </div>
          {dirty && <p className="bo-warn">Enregistrez d’abord la structure : l’import recharge l’aperçu.</p>}
          <div className="bo-field">
            <span className="bo-field__label">Fichier</span>
            <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <Button icon={<Icon.upload size={15} />} onClick={() => input.current?.click()}>
                Choisir un .glb
              </Button>
              <span className="bo-field__hint">{file ? `${file.name} · ${mo(file.size)}` : 'Aucun fichier'}</span>
            </span>
            <input
              ref={input}
              type="file"
              accept=".glb,model/gltf-binary"
              hidden
              onChange={(e) => {
                const f = e.currentTarget.files?.[0] ?? null;
                setFile(f);
                if (f && !objectName) setObjectName(f.name.replace(/\.glb$/i, ''));
              }}
            />
          </div>
          <label className="bo-field">
            <span className="bo-field__label">Destination</span>
            <select className="bo-input" value={replace} onChange={(e) => setReplace(e.currentTarget.value)}>
              <option value="">Nouvel objet</option>
              {objects.map((o) => (
                <option key={o.id} value={o.id}>
                  Remplacer le fichier de « {o.name || o.id} »
                </option>
              ))}
            </select>
          </label>
          {!replace && (
            <>
              <label className="bo-field">
                <span className="bo-field__label">Nom de l’objet</span>
                <input className="bo-input" value={objectName} onChange={(e) => setObjectName(e.currentTarget.value)} />
              </label>
              <label className="bo-field">
                <span className="bo-field__label">Matériau</span>
                <select className="bo-input" value={material} onChange={(e) => setMaterial(e.currentTarget.value)}>
                  {materials.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                  {!materials.length && <option value="">standard (créé)</option>}
                </select>
              </label>
            </>
          )}

          <div className="bo-scn__sub">
            <b>Géométrie</b>
          </div>
          <label className="bo-cut__row">
            <span>Compression meshopt</span>
            <input type="checkbox" checked={s.meshopt} onChange={(e) => set({ meshopt: e.currentTarget.checked })} />
          </label>
          {s.meshopt && (
            <label className="bo-cut__row">
              <span>Précision des positions</span>
              <select className="bo-input" value={s.quantizePosition} onChange={(e) => set({ quantizePosition: Number(e.currentTarget.value) })}>
                <option value={16}>16 bits (précis)</option>
                <option value={14}>14 bits (plus léger)</option>
                <option value={12}>12 bits (le plus léger, petits objets)</option>
              </select>
            </label>
          )}
          <label className="bo-field">
            <span className="bo-field__label">Normales (éclairage)</span>
            <select className="bo-input" value={s.normals} onChange={(e) => set({ normals: e.currentTarget.value as NormalMode })}>
              {NORMAL_MODES.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
          <small className="bo-scn__hint">{NORMAL_MODES.find((m) => m.id === s.normals)?.hint}</small>
          {s.normals === 'angle' && (
            <label className="bo-field">
              <span className="bo-field__label">
                Seuil des arêtes vives : <b>{s.normalAngle}°</b>
              </span>
              <input type="range" min={10} max={90} step={5} value={s.normalAngle} onChange={(e) => set({ normalAngle: Number(e.currentTarget.value) })} />
            </label>
          )}
          <label className="bo-cut__row">
            <span>Retirer couleurs de sommet, tangentes et UV inutiles</span>
            <input type="checkbox" checked={s.stripUnused} onChange={(e) => set({ stripUnused: e.currentTarget.checked })} />
          </label>

          <div className="bo-scn__sub">
            <b>Textures</b>
          </div>
          <div className="bo-seg bo-seg--block" role="radiogroup">
            {TEXTURE_MODES.map((m) => (
              <button key={m.id} type="button" role="radio" aria-checked={s.textures === m.id} className={s.textures === m.id ? 'is-on' : ''} title={m.hint} onClick={() => set({ textures: m.id })}>
                {m.name}
              </button>
            ))}
          </div>
          <small className="bo-scn__hint">{TEXTURE_MODES.find((m) => m.id === s.textures)?.hint}</small>
          {s.textures !== 'keep' && (
            <>
              <label className="bo-field">
                <span className="bo-field__label">
                  {q.label} : <b>{s.quality[s.textures]}</b>
                </span>
                <input
                  type="range"
                  min={q.min}
                  max={q.max}
                  step={q.step}
                  value={s.quality[s.textures]}
                  onChange={(e) => set({ quality: { ...s.quality, [s.textures]: Number(e.currentTarget.value) } })}
                />
              </label>
              {s.textures === 'etc1s' && (
                <label className="bo-field">
                  <span className="bo-field__label">
                    Effort de compression (0–6) : <b>{s.effort}</b> · plus haut : plus lent, un peu plus léger
                  </span>
                  <input type="range" min={0} max={6} step={1} value={s.effort} onChange={(e) => set({ effort: Number(e.currentTarget.value) })} />
                </label>
              )}
              <label className="bo-cut__row">
                <span>Taille maximale des textures</span>
                <select className="bo-input" value={s.maxTextureSize} onChange={(e) => set({ maxTextureSize: Number(e.currentTarget.value) })}>
                  <option value={0}>Taille d’origine</option>
                  {[8192, 4096, 2048, 1024, 512].map((n) => (
                    <option key={n} value={n}>
                      {n} px
                    </option>
                  ))}
                </select>
              </label>
              {isKtx && (
                <label className="bo-cut__row">
                  <span>Encodeur KTX2</span>
                  <select className="bo-input" value={s.encoder} onChange={(e) => set({ encoder: e.currentTarget.value as Settings['encoder'] })}>
                    <option value="auto">Automatique {ktx === null ? '' : ktx ? '(KTX-Software installé)' : '(intégré : KTX-Software absent)'}</option>
                    <option value="ktx" disabled={ktx === false}>
                      KTX-Software (rapide)
                    </option>
                    <option value="wasm">Intégré, sans installation (lent)</option>
                  </select>
                </label>
              )}
            </>
          )}

          {error && <p className="bo-warn">{error}</p>}
          {busy && <p className="bo-scn__hint">{busy}</p>}
          <div className="bo-scn__bar">
            <Button variant="primary" icon={<Icon.upload size={15} />} disabled={!file || !!busy || dirty} onClick={start}>
              Importer et optimiser
            </Button>
            <Button variant="ghost" disabled={!!busy} onClick={() => setOpen(false)}>
              Fermer
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
