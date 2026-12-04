/**
 * Validation de la STRUCTURE de la scène (objets + matériaux de scene.json), envoyée
 * par l'administration complète (outliner, éditeur de matériaux). Serveur de dev
 * uniquement : la version en ligne (espace client) ne peut jamais l'écrire.
 */

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, n: string) => {
  if (typeof v !== 'string' || !v.trim()) throw new Error(`${n} : texte attendu`);
  return v.trim();
};
const num = (v: unknown, n: string) => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${n} : nombre attendu`);
  return v;
};
const vec3 = (v: unknown, n: string) => {
  if (!Array.isArray(v) || v.length !== 3) throw new Error(`${n} : [x, y, z] attendu`);
  return v.map((x, i) => num(x, `${n}[${i}]`)) as [number, number, number];
};
const bool = (v: unknown, n: string) => {
  if (v === undefined) return undefined;
  if (typeof v !== 'boolean') throw new Error(`${n} : vrai / faux attendu`);
  return v;
};
/** Copie sans les clés indéfinies (JSON propre). */
const clean = <T extends Json>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

function material(v: unknown, n: string) {
  if (!isObj(v)) throw new Error(`${n} : objet attendu`);
  const grade = v.grade ?? null;
  if (grade !== null && grade !== 'clay' && grade !== 'scan') throw new Error(`${n}.grade : clay, scan ou aucun`);
  if (v.fill !== undefined && v.fill !== 'coupe') throw new Error(`${n}.fill : « coupe » ou absent`);
  return clean({
    unlit: bool(v.unlit, `${n}.unlit`),
    doubleSided: bool(v.doubleSided, `${n}.doubleSided`),
    cutaway: bool(v.cutaway, `${n}.cutaway`),
    cuts:
      v.cuts === undefined
        ? undefined
        : (() => {
            if (!Array.isArray(v.cuts) || v.cuts.length > 32) throw new Error(`${n}.cuts : liste d'identifiants`);
            return v.cuts.map((x, i) => {
              if (typeof x !== 'string' || !/^[\w-]{1,40}$/.test(x)) throw new Error(`${n}.cuts[${i}] invalide`);
              return x;
            });
          })(),
    fill: v.fill as 'coupe' | undefined,
    grade: grade ?? undefined,
    mist: bool(v.mist, `${n}.mist`),
  });
}

function mapFlags(v: unknown, n: string) {
  if (v === undefined) return undefined;
  if (!isObj(v)) throw new Error(`${n} : objet attendu`);
  const out = clean({ plan: bool(v.plan, `${n}.plan`), views: bool(v.views, `${n}.views`), minimap: bool(v.minimap, `${n}.minimap`) });
  return Object.keys(out).length ? out : undefined;
}

const color = (v: unknown, n: string) => {
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || !/^#[0-9a-f]{6}$/i.test(v)) throw new Error(`${n} : couleur #rrggbb attendue`);
  return v.toLowerCase();
};
const range = (v: unknown, n: string, min: number, max: number) => {
  if (v === undefined) return undefined;
  const x = num(v, n);
  if (x < min || x > max) throw new Error(`${n} : entre ${min} et ${max}`);
  return x;
};

/** Éclairage (environnement) ; absent ou vide : environnement blanc neutre. */
function lighting(v: unknown) {
  if (v === undefined || v === null) return undefined;
  if (!isObj(v)) throw new Error('lighting : objet attendu');
  const e = v.environment;
  if (e === undefined) return undefined;
  if (!isObj(e)) throw new Error('lighting.environment : objet attendu');
  const n = 'lighting.environment';
  if (e.mode !== undefined && e.mode !== 'color' && e.mode !== 'hdr') throw new Error(`${n}.mode : color ou hdr`);
  if (e.file !== undefined && (typeof e.file !== 'string' || (e.file !== '' && !/^\/projects\/[\w-]+\/env\/[\w.-]+\.hdr$/i.test(e.file)))) throw new Error(`${n}.file : fichier .hdr du dossier env/ du projet`);
  const environment = clean({
    mode: e.mode as 'color' | 'hdr' | undefined,
    color: color(e.color, `${n}.color`),
    file: (e.file as string | undefined) || undefined,
    intensity: range(e.intensity, `${n}.intensity`, 0, 20),
    rotation: range(e.rotation, `${n}.rotation`, -360, 360),
    tint: color(e.tint, `${n}.tint`),
    background: bool(e.background, `${n}.background`),
  });
  return Object.keys(environment).length ? { environment } : undefined;
}

/** Valide { objects, materials, lighting? } ; renvoie une copie propre, prête à écrire. */
export function sanitizeStructure(body: unknown) {
  if (!isObj(body)) throw new Error('Corps JSON attendu');
  if (!isObj(body.materials)) throw new Error('materials : objet attendu');
  if (!Array.isArray(body.objects) || !body.objects.length) throw new Error('objects : liste non vide attendue');

  const materials: Record<string, unknown> = {};
  for (const [key, m] of Object.entries(body.materials)) {
    if (!/^[\w-]{1,40}$/.test(key)) throw new Error(`Nom de matériau invalide : « ${key} » (lettres, chiffres, tirets)`);
    materials[key] = material(m, `materials.${key}`);
  }

  /** Réglage couleur d'un objet : bornes des curseurs ; valeurs neutres retirées. */
  function objectColor(v: unknown, at: string) {
    if (v === undefined || v === null) return undefined;
    if (!isObj(v)) throw new Error(`${at} : objet attendu`);
    const RANGES: Record<string, [number, number, number]> = {
      hue: [-180, 180, 0],
      saturation: [0, 3, 1],
      contrast: [0, 3, 1],
      brightness: [-1, 1, 0],
      gamma: [0.1, 5, 1],
      shadows: [-1, 1, 0],
      highlights: [-1, 1, 0],
    };
    const out: Record<string, number> = {};
    for (const [k, x] of Object.entries(v)) {
      const r = RANGES[k];
      if (!r) throw new Error(`${at}.${k} : réglage inconnu`);
      if (typeof x !== 'number' || !Number.isFinite(x) || x < r[0] || x > r[1]) throw new Error(`${at}.${k} : nombre entre ${r[0]} et ${r[1]} attendu`);
      if (x !== r[2]) out[k] = x;
    }
    return Object.keys(out).length ? out : undefined;
  }

  const ids = new Set<string>();
  let references = 0;
  const objects = body.objects.map((o: unknown, i: number) => {
    const n = `objects[${i}]`;
    if (!isObj(o)) throw new Error(`${n} : objet attendu`);
    const id = str(o.id, `${n}.id`);
    if (ids.has(id)) throw new Error(`Identifiant en double : ${id}`);
    ids.add(id);
    const mat = str(o.material, `${n}.material`);
    if (!(mat in materials)) throw new Error(`${id} : matériau inconnu « ${mat} »`);
    if (o.reference) references++;
    const common = {
      id,
      name: typeof o.name === 'string' && o.name.trim() ? o.name.trim() : undefined,
      material: mat,
      visible: o.visible === false ? false : undefined,
      reference: o.reference ? true : undefined,
      map: mapFlags(o.map, `${n}.map`),
      pick: o.pick ? true : undefined,
      color: objectColor(o.color, `${n}.color`),
    };
    if (o.type === 'tiled') {
      // Ensemble tuilé : ses paramètres techniques (manifeste, matrice, LOD) sont repris tels quels.
      str(o.manifest, `${n}.manifest`);
      if (!Array.isArray(o.transform) || o.transform.length !== 16) throw new Error(`${n}.transform : matrice 4×4 attendue`);
      if (!isObj(o.lod)) throw new Error(`${n}.lod : objet attendu`);
      return clean({ ...common, type: 'tiled', manifest: o.manifest, transform: o.transform, lod: o.lod });
    }
    let transform: unknown;
    if (o.transform !== undefined) {
      if (!isObj(o.transform)) throw new Error(`${n}.transform : objet attendu`);
      transform = {
        position: vec3(o.transform.position, `${n}.transform.position`),
        rotation: vec3(o.transform.rotation, `${n}.transform.rotation`),
        scale: vec3(o.transform.scale, `${n}.transform.scale`),
      };
    }
    return clean({
      ...common,
      file: str(o.file, `${n}.file`),
      merge: o.merge ? true : o.merge === false ? false : undefined,
      optional: o.optional ? true : undefined,
      transform,
    });
  });
  if (references !== 1) throw new Error(`Il faut exactement un objet de référence (actuellement ${references})`);
  return { objects, materials, lighting: lighting(body.lighting), hasLighting: 'lighting' in body };
}
