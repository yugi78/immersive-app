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
/** Recalage par cibles : paires point de l'objet → cible (au millimètre, l'un des deux peut manquer), 100 au plus. */
function align(v: unknown, n: string) {
  if (v === undefined || v === null) return undefined;
  if (!isObj(v) || !Array.isArray(v.pairs)) throw new Error(`${n} : { pairs: [...] } attendu`);
  if (v.pairs.length > 100) throw new Error(`${n}.pairs : 100 paires au plus`);
  const mm = (p: [number, number, number]) => p.map((x) => Math.round(x * 1000) / 1000) as [number, number, number];
  const pairs = v.pairs.map((p: unknown, i: number) => {
    if (!isObj(p)) throw new Error(`${n}.pairs[${i}] : objet attendu`);
    const at = (k: 'source' | 'target' | 'lambert') => (p[k] === undefined || p[k] === null ? undefined : mm(vec3(p[k], `${n}.pairs[${i}].${k}`)));
    const source = at('source');
    const target = at('target');
    const lambert = at('lambert');
    if (target && lambert) throw new Error(`${n}.pairs[${i}] : cible sur un objet ou sur la carte, pas les deux`);
    if (!source && !target && !lambert) throw new Error(`${n}.pairs[${i}] : point ou cible attendu`);
    if (p.surface !== undefined && p.surface !== 'mns') throw new Error(`${n}.pairs[${i}].surface : « mns » ou absent`);
    return clean({ source, target, lambert, surface: lambert && p.surface === 'mns' ? 'mns' : undefined });
  });
  return pairs.length ? { pairs } : undefined;
}
/** Zones de marche : contours fermés (3 points ou plus) et trous, au centimètre. */
/** LOD des splats (scene.json → splatLod) : niveaux de budget, départ par appareil, budget adaptatif. */
function splatLod(v: unknown) {
  if (v === undefined || v === null) return undefined;
  if (!isObj(v)) throw new Error('splatLod : objet attendu');
  const r = (x: unknown, n: string, min: number, max: number) => {
    const f = num(x, `splatLod.${n}`);
    if (f < min || f > max) throw new Error(`splatLod.${n} : entre ${min} et ${max}`);
    return Math.round(f * 1000) / 1000;
  };
  const opt = (x: unknown, n: string, min: number, max: number, d: number) => (x === undefined ? d : r(x, n, min, max));
  // Anciens réglages communs (cônes, dessin, mémoire libérée) : base des niveaux qui ne les ont pas.
  const base = {
    spread: opt(v.spread, 'spread', 1.5, 3.5, Math.round(Math.sqrt(8) * 1000) / 1000),
    sortIntervalMs: opt(v.sortIntervalMs, 'sortIntervalMs', 0, 500, 0),
    coneFull: opt(v.coneFull, 'coneFull', 0, 180, 30),
    coneEdge: opt(v.coneEdge, 'coneEdge', 0, 180, 75),
    edgeDetail: opt(v.edgeDetail, 'edgeDetail', 0, 1, 0.4),
    behindDetail: opt(v.behindDetail, 'behindDetail', 0, 1, 0.03),
    releaseSeconds: opt(v.releaseSeconds, 'releaseSeconds', 0, 600, 3),
  };
  const tier = (t: unknown, n: string) => {
    if (!isObj(t)) throw new Error(`splatLod.${n} : objet attendu`);
    const id = String(t.id ?? '').trim();
    if (!/^[a-z0-9-]{1,40}$/.test(id)) throw new Error(`splatLod.${n}.id : lettres minuscules, chiffres et tirets`);
    const name = String(t.name ?? '').trim().slice(0, 40);
    if (!name) throw new Error(`splatLod.${n}.name : nom attendu`);
    return {
      id,
      name,
      budget: r(t.budget, `${n}.budget`, 0.1, 20),
      minPixels: r(t.minPixels, `${n}.minPixels`, 0.5, 8),
      ...(t.resolution === undefined ? {} : { resolution: r(t.resolution, `${n}.resolution`, 0.25, 1) }),
      spread: opt(t.spread, `${n}.spread`, 1.5, 3.5, base.spread),
      sortIntervalMs: opt(t.sortIntervalMs, `${n}.sortIntervalMs`, 0, 500, base.sortIntervalMs),
      coneFull: opt(t.coneFull, `${n}.coneFull`, 0, 180, base.coneFull),
      coneEdge: opt(t.coneEdge, `${n}.coneEdge`, 0, 180, base.coneEdge),
      edgeDetail: opt(t.edgeDetail, `${n}.edgeDetail`, 0, 1, base.edgeDetail),
      behindDetail: opt(t.behindDetail, `${n}.behindDetail`, 0, 1, base.behindDetail),
      releaseSeconds: opt(t.releaseSeconds, `${n}.releaseSeconds`, 0, 600, base.releaseSeconds),
    };
  };
  // Ancien format (un réglage ordinateur et un réglage mobile) : converti en deux niveaux.
  let src: Record<string, unknown> = v;
  if (!Array.isArray(v.tiers) && (isObj(v.desktop) || isObj(v.mobile))) {
    const dk = (isObj(v.desktop) ? v.desktop : {}) as Record<string, unknown>;
    const mb = (isObj(v.mobile) ? v.mobile : {}) as Record<string, unknown>;
    src = {
      ...v,
      tiers: [
        { id: 'ordinateur', name: 'Ordinateur', budget: dk.budget ?? 2.5, minPixels: dk.minPixels ?? 1, resolution: dk.resolution },
        { id: 'mobile', name: 'Mobile', budget: mb.budget ?? 1.2, minPixels: mb.minPixels ?? 2, resolution: mb.resolution },
      ],
      startDesktop: 'ordinateur',
      startMobile: 'mobile',
      memoryDesktop: dk.memory ?? 16.8,
      memoryMobile: mb.memory ?? 6.3,
    };
  }
  if (!Array.isArray(src.tiers) || !src.tiers.length) throw new Error('splatLod.tiers : au moins un niveau');
  if (src.tiers.length > 12) throw new Error('splatLod.tiers : 12 niveaux au plus');
  const tiers = src.tiers.map((t, i) => tier(t, `tiers[${i}]`));
  if (new Set(tiers.map((t) => t.id)).size !== tiers.length) throw new Error('splatLod.tiers : identifiants en double');
  const start = (x: unknown, n: string, d: string) => {
    const id = x === undefined ? d : String(x);
    if (!tiers.some((t) => t.id === id)) throw new Error(`splatLod.${n} : niveau inconnu « ${id} »`);
    return id;
  };
  return {
    tiers,
    startDesktop: start(src.startDesktop, 'startDesktop', tiers[0].id),
    startMobile: start(src.startMobile, 'startMobile', tiers[tiers.length - 1].id),
    memoryDesktop: opt(src.memoryDesktop, 'memoryDesktop', 1, 64, 16.8),
    memoryMobile: opt(src.memoryMobile, 'memoryMobile', 1, 64, 6.3),
    adaptive: src.adaptive === undefined ? true : !!src.adaptive,
    minFps: opt(src.minFps, 'minFps', 5, 120, 20),
    downSeconds: opt(src.downSeconds, 'downSeconds', 1, 30, 3),
    upFps: opt(src.upFps, 'upFps', 0, 240, 0),
    upSeconds: opt(src.upSeconds, 'upSeconds', 2, 120, 10),
  };
}

/** Calques vectoriels : calques (nom, couleur) et formes (îlots rangés dans un calque). */
function vectors(v: unknown) {
  if (v === undefined || v === null) return undefined;
  if (!isObj(v) || !Array.isArray(v.layers) || !Array.isArray(v.shapes)) throw new Error('vectors : { layers: [...], shapes: [...] } attendu');
  if (v.layers.length > 64) throw new Error('vectors.layers : 64 calques au plus');
  const ids = new Set<string>();
  const layers = v.layers.map((l, i) => {
    const n = `vectors.layers[${i}]`;
    if (!isObj(l)) throw new Error(`${n} : objet attendu`);
    const id = str(l.id, `${n}.id`);
    if (!/^[\w-]{1,60}$/.test(id)) throw new Error(`${n}.id invalide`);
    if (ids.has(id)) throw new Error(`${n}.id : « ${id} » en double`);
    ids.add(id);
    const color = str(l.color, `${n}.color`);
    if (!/^#[0-9a-f]{6}$/i.test(color)) throw new Error(`${n}.color : #rrggbb attendu`);
    const name = typeof l.name === 'string' ? l.name.trim().slice(0, 80) : '';
    if (l.hidden !== undefined && l.hidden !== true) throw new Error(`${n}.hidden : seule la valeur vrai est permise`);
    for (const k of ['area', 'lengths'] as const) if (l[k] !== undefined && l[k] !== true) throw new Error(`${n}.${k} : seule la valeur vrai est permise`);
    const labelZoom = l.labelZoom === undefined || l.labelZoom === null ? undefined : Math.round((range(l.labelZoom, `${n}.labelZoom`, 1, 60) as number) * 10) / 10;
    return clean({ id, name: name || id, color, hidden: l.hidden === true ? true : undefined, area: l.area === true ? true : undefined, lengths: l.lengths === true ? true : undefined, labelZoom: labelZoom && labelZoom > 1 ? labelZoom : undefined });
  });
  // Les formes ont la même géométrie que les zones de marche (contour, trous, arêtes).
  const shapes = v.shapes.map((s, i) => {
    if (!isObj(s)) throw new Error(`vectors.shapes[${i}] : objet attendu`);
    const layer = str(s.layer, `vectors.shapes[${i}].layer`);
    if (!ids.has(layer)) throw new Error(`vectors.shapes[${i}].layer : calque « ${layer} » inconnu`);
    const { zones } = navigation({ zones: [{ ...s, layer: undefined }] }, `vectors.shapes[${i}]`)!;
    return { ...zones[0], layer };
  });
  const shapeIds = new Set<string>();
  for (const s of shapes) {
    if (shapeIds.has(s.id)) throw new Error(`vectors.shapes : « ${s.id} » en double`);
    shapeIds.add(s.id);
  }
  return layers.length || shapes.length ? { layers, shapes } : undefined;
}

function navigation(v: unknown, label?: string) {
  if (v === undefined || v === null) return undefined;
  if (!isObj(v) || !Array.isArray(v.zones)) throw new Error('navigation : { zones: [...] } attendu');
  const cm = (p: [number, number, number]) => p.map((x) => Math.round(x * 100) / 100) as [number, number, number];
  const ring = (r: unknown, n: string) => {
    if (!Array.isArray(r) || r.length < 3) throw new Error(`${n} : au moins 3 points attendus`);
    if (r.length > 2000) throw new Error(`${n} : 2000 points au plus`);
    return r.map((p, i) => cm(vec3(p, `${n}[${i}]`)));
  };
  const ids = new Set<string>();
  const zones = v.zones.map((z, i) => {
    const n = label ?? `navigation.zones[${i}]`;
    if (!isObj(z)) throw new Error(`${n} : objet attendu`);
    const id = str(z.id, `${n}.id`);
    if (ids.has(id)) throw new Error(`${n}.id : « ${id} » en double`);
    ids.add(id);
    const holes = z.holes === undefined ? [] : Array.isArray(z.holes) ? z.holes.map((h, k) => ring(h, `${n}.holes[${k}]`)) : [];
    if (z.edges !== undefined && !Array.isArray(z.edges)) throw new Error(`${n}.edges : liste attendue`);
    const rawEdges = (z.edges ?? []) as unknown[];
    if (rawEdges.length > 200) throw new Error(`${n}.edges : 200 arêtes au plus`);
    const edges = rawEdges.map((e, k) => {
      if (!Array.isArray(e) || e.length < 2) throw new Error(`${n}.edges[${k}] : au moins 2 points attendus`);
      if (e.length > 500) throw new Error(`${n}.edges[${k}] : 500 points au plus`);
      return e.map((p, j) => cm(vec3(p, `${n}.edges[${k}][${j}]`)));
    });
    return clean({ id, name: typeof z.name === 'string' && z.name.trim() ? z.name.trim() : undefined, outline: ring(z.outline, `${n}.outline`), holes: holes.length ? holes : undefined, edges: edges.length ? edges : undefined });
  });
  return zones.length ? { zones } : undefined;
}
/** Géoréférencement : origine en Lambert 93 (au millimètre), rotation, échelle. */
function geo(v: unknown) {
  if (v === undefined || v === null) return undefined;
  if (!isObj(v)) throw new Error('geo : objet attendu');
  if (v.crs !== 'EPSG:2154') throw new Error('geo.crs : « EPSG:2154 » (Lambert 93) attendu');
  const o = vec3(v.origin, 'geo.origin');
  if (o[0] < -500_000 || o[0] > 2_000_000 || o[1] < 5_000_000 || o[1] > 8_000_000 || Math.abs(o[2]) > 10_000) throw new Error('geo.origin : hors de la zone du Lambert 93');
  const rot = Number(v.rotation);
  const scale = Number(v.scale);
  if (!Number.isFinite(rot)) throw new Error('geo.rotation : nombre attendu');
  if (!Number.isFinite(scale) || scale < 0.01 || scale > 100) throw new Error('geo.scale : entre 0,01 et 100');
  const mm = (x: number) => Math.round(x * 1000) / 1000;
  if (v.pairs !== undefined && !Array.isArray(v.pairs)) throw new Error('geo.pairs : liste attendue');
  const raw = (v.pairs ?? []) as unknown[];
  if (raw.length > 100) throw new Error('geo.pairs : 100 paires au plus');
  const pairs = raw.map((p, i) => {
    if (!isObj(p)) throw new Error(`geo.pairs[${i}] : objet attendu`);
    const at = (key: 'source' | 'target') => (p[key] === undefined || p[key] === null ? undefined : (vec3(p[key], `geo.pairs[${i}].${key}`).map(mm) as [number, number, number]));
    const source = at('source');
    const target = at('target');
    if (!source && !target) throw new Error(`geo.pairs[${i}] : point ou cible attendu`);
    return clean({ source, target, surface: p.surface === 'mns' ? ('mns' as const) : undefined });
  });
  return clean({
    crs: 'EPSG:2154' as const,
    origin: o.map(mm) as [number, number, number],
    rotation: Math.round((((rot % 360) + 540) % 360 - 180) * 1e4) / 1e4,
    scale: Math.round(scale * 1e6) / 1e6,
    pairs: pairs.length ? pairs : undefined,
    lockScale: v.lockScale === true ? true : undefined,
    map: geoMap(v.map),
  });
}
/** Carte des visiteurs : rayon, détail, décalage, luminosité, brume, zones découpées. */
function geoMap(v: unknown) {
  if (v === undefined || v === null) return undefined;
  if (!isObj(v)) throw new Error('geo.map : objet attendu');
  const num = (x: unknown, n: string, min: number, max: number, def: number) => {
    if (x === undefined) return def;
    const f = Number(x);
    if (!Number.isFinite(f) || f < min || f > max) throw new Error(`geo.map.${n} : entre ${min} et ${max}`);
    return f;
  };
  const cm = (p: [number, number, number]) => p.map((x) => Math.round(x * 100) / 100) as [number, number, number];
  const ring = (r: unknown, n: string) => {
    if (!Array.isArray(r) || r.length < 3) throw new Error(`${n} : au moins 3 points attendus`);
    if (r.length > 2000) throw new Error(`${n} : 2000 points au plus`);
    return r.map((p, i) => cm(vec3(p, `${n}[${i}]`)));
  };
  if (v.cut !== undefined && !Array.isArray(v.cut)) throw new Error('geo.map.cut : liste attendue');
  const ids = new Set<string>();
  const cut = ((v.cut ?? []) as unknown[]).map((z, i) => {
    const n = `geo.map.cut[${i}]`;
    if (!isObj(z)) throw new Error(`${n} : objet attendu`);
    const id = str(z.id, `${n}.id`);
    if (ids.has(id)) throw new Error(`${n}.id : « ${id} » en double`);
    ids.add(id);
    const holes = Array.isArray(z.holes) ? z.holes.map((h, k) => ring(h, `${n}.holes[${k}]`)) : [];
    return clean({ id, outline: ring(z.outline, `${n}.outline`), holes: holes.length ? holes : undefined });
  });
  const offset = num(v.offset, 'offset', -50, 50, 0);
  const brightness = num(v.brightness, 'brightness', 0.1, 3, 1);
  let blend: Json | undefined;
  if (v.blend !== undefined) {
    const b = v.blend;
    if (!isObj(b)) throw new Error('geo.map.blend : objet attendu');
    if (typeof b.object !== 'string' || !/^[\w-]{1,60}$/.test(b.object)) throw new Error('geo.map.blend.object : identifiant d\'objet attendu');
    const bn = (x: unknown, n: string, min: number, max: number, def: number) => Math.round(num(x, `blend.${n}`, min, max, def) * 1000) / 1000;
    const curve = b.curve ?? 'smooth';
    if (!['linear', 'smooth', 'smoother'].includes(curve as string)) throw new Error('geo.map.blend.curve : linear, smooth ou smoother');
    const fade = bn(b.fade, 'fade', 0, 60, 0);
    let tint: Json | undefined;
    if (b.tint !== undefined) {
      if (!isObj(b.tint)) throw new Error('geo.map.blend.tint : objet attendu');
      const t = b.tint;
      if (t.colors !== undefined && (!Array.isArray(t.colors) || t.colors.length > 1000)) throw new Error('geo.map.blend.tint.colors : liste de 1000 teintes au plus');
      const colors = ((t.colors ?? []) as unknown[]).map((c, i) => {
        const n = `geo.map.blend.tint.colors[${i}]`;
        if (!isObj(c) || !Array.isArray(c.p) || c.p.length !== 2 || !c.p.every((x) => Number.isFinite(Number(x)) && Math.abs(Number(x)) < 1e6)) throw new Error(`${n}.p : position [x, z] attendue`);
        if (typeof c.c !== 'string' || !/^#[0-9a-f]{6}$/i.test(c.c)) throw new Error(`${n}.c : couleur #rrggbb attendue`);
        return { p: c.p.map((x) => Math.round(Number(x) * 100) / 100), c: c.c.toLowerCase() };
      });
      const spacing = bn(t.spacing, 'tint.spacing', 2, 50, 10);
      tint = clean({ radius: bn(t.radius, 'tint.radius', 1, 150, 25), strength: bn(t.strength, 'tint.strength', 0, 1, 0.8), band: bn(t.band, 'tint.band', 0.5, 20, 4), spacing: spacing === 10 ? undefined : spacing, colors: colors.length ? colors : undefined });
    }
    blend = clean({ object: b.object, width: bn(b.width, 'width', 1, 60, 15), offset: bn(b.offset, 'offset', 0, 2, 0.05), curve: curve === 'smooth' ? undefined : (curve as string), fade: fade || undefined, tint });
  }
  let grade: Json | undefined;
  if (v.grade !== undefined) {
    const g = v.grade;
    if (!isObj(g)) throw new Error('geo.map.grade : objet attendu');
    const gn = (k: string, min: number, max: number, neutral: number) => {
      const f = Math.round(num(g[k], `grade.${k}`, min, max, neutral) * 100) / 100;
      return f === neutral ? undefined : f;
    };
    grade = clean({ hue: gn('hue', -180, 180, 0), saturation: gn('saturation', 0, 2, 1), contrast: gn('contrast', 0.5, 1.5, 1), gamma: gn('gamma', 0.5, 2, 1), temperature: gn('temperature', -1, 1, 0) });
    if (!Object.keys(grade).length) grade = undefined;
  }
  return clean({
    radius: Math.round(num(v.radius, 'radius', 100, 30_000, 2000)),
    maxLevel: Math.round(num(v.maxLevel, 'maxLevel', 14, 20, 19)),
    offset: offset ? Math.round(offset * 100) / 100 : undefined,
    brightness: brightness !== 1 ? Math.round(brightness * 100) / 100 : undefined,
    mist: v.mist === false ? false : undefined,
    cut: cut.length ? cut : undefined,
    blend,
    grade,
  });
}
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
    exposure: range(v.exposure, `${n}.exposure`, 0, 10),
    emissive: color(v.emissive, `${n}.emissive`),
    emissiveIntensity: range(v.emissiveIntensity, `${n}.emissiveIntensity`, 0, 20),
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

/** Soleil : bornes des réglages. */
function sun(s: unknown) {
  if (s === undefined) return undefined;
  if (!isObj(s)) throw new Error('lighting.sun : objet attendu');
  const n = 'lighting.sun';
  if (s.resolution !== undefined && ![1024, 2048, 4096].includes(s.resolution as number)) throw new Error(`${n}.resolution : 1024, 2048 ou 4096`);
  const out = clean({
    enabled: bool(s.enabled, `${n}.enabled`),
    azimuth: range(s.azimuth, `${n}.azimuth`, -360, 360),
    elevation: range(s.elevation, `${n}.elevation`, -90, 90),
    color: color(s.color, `${n}.color`),
    intensity: range(s.intensity, `${n}.intensity`, 0, 20),
    shadows: bool(s.shadows, `${n}.shadows`),
    softness: range(s.softness, `${n}.softness`, 0, 100),
    bias: range(s.bias, `${n}.bias`, -0.05, 0.05),
    normalBias: range(s.normalBias, `${n}.normalBias`, 0, 2),
    resolution: s.resolution as 1024 | 2048 | 4096 | undefined,
    margin: range(s.margin, `${n}.margin`, 0, 500),
    twilight: range(s.twilight, `${n}.twilight`, 0, 30),
    moon: bool(s.moon, `${n}.moon`),
    moonColor: color(s.moonColor, `${n}.moonColor`),
    moonIntensity: range(s.moonIntensity, `${n}.moonIntensity`, 0, 20),
  });
  return Object.keys(out).length ? out : undefined;
}

const ID = /^[\w-]{1,40}$/;
/** Volumes de cull d'ombre (au plus 64 enregistrés ; 16 actifs à la fois dans le rendu). */
function cullVolumes(list: unknown) {
  if (list === undefined) return undefined;
  if (!Array.isArray(list) || list.length > 64) throw new Error('lighting.cullVolumes : liste (64 au plus) attendue');
  const ids = new Set<string>();
  const out = list.map((v: unknown, i: number) => {
    const n = `lighting.cullVolumes[${i}]`;
    if (!isObj(v)) throw new Error(`${n} : objet attendu`);
    if (typeof v.id !== 'string' || !ID.test(v.id) || ids.has(v.id)) throw new Error(`${n}.id : identifiant unique attendu`);
    ids.add(v.id);
    if (v.shape !== 'box' && v.shape !== 'sphere' && v.shape !== 'cylinder') throw new Error(`${n}.shape : box, sphere ou cylinder`);
    const text = (x: unknown, k: string) => {
      if (x === undefined || x === '') return undefined;
      if (typeof x !== 'string') throw new Error(`${n}.${k} : texte attendu`);
      // Nom trop long (copies de copies…) : raccourci plutôt que refusé.
      return x.trim().slice(0, 60).trim() || undefined;
    };
    let targets: string[] | undefined;
    if (v.targets !== undefined) {
      if (!Array.isArray(v.targets) || v.targets.some((t) => typeof t !== 'string')) throw new Error(`${n}.targets : liste d'objets attendue`);
      targets = v.targets.length ? (v.targets as string[]) : undefined;
    }
    return clean({
      id: v.id,
      name: text(v.name, 'name'),
      group: text(v.group, 'group'),
      shape: v.shape as 'box' | 'sphere' | 'cylinder',
      position: vec3(v.position, `${n}.position`),
      rotation: vec3(v.rotation, `${n}.rotation`),
      scale: vec3(v.scale, `${n}.scale`),
      enabled: v.enabled === false ? false : undefined,
      targets,
    });
  });
  return out.length ? out : undefined;
}

/** Lumières ponctuelles (au plus 64 enregistrées ; 8 actives sur ordinateur, 4 sur mobile). */
function pointLights(list: unknown) {
  if (list === undefined) return undefined;
  if (!Array.isArray(list) || list.length > 64) throw new Error('lighting.pointLights : liste (64 au plus) attendue');
  const ids = new Set<string>();
  const out = list.map((v: unknown, i: number) => {
    const n = `lighting.pointLights[${i}]`;
    if (!isObj(v)) throw new Error(`${n} : objet attendu`);
    if (typeof v.id !== 'string' || !ID.test(v.id) || ids.has(v.id)) throw new Error(`${n}.id : identifiant unique attendu`);
    ids.add(v.id);
    const text = (x: unknown, k: string) => {
      if (x === undefined || x === '') return undefined;
      if (typeof x !== 'string') throw new Error(`${n}.${k} : texte attendu`);
      // Nom trop long (copies de copies…) : raccourci plutôt que refusé.
      return x.trim().slice(0, 60).trim() || undefined;
    };
    return clean({
      id: v.id,
      name: text(v.name, 'name'),
      group: text(v.group, 'group'),
      position: vec3(v.position, `${n}.position`),
      color: color(v.color, `${n}.color`),
      intensity: range(v.intensity, `${n}.intensity`, 0, 10000),
      range: range(v.range, `${n}.range`, 0, 1000),
      decay: range(v.decay, `${n}.decay`, 0, 3),
      enabled: v.enabled === false ? false : undefined,
    });
  });
  return out.length ? out : undefined;
}

const TARGET = /^(environment|sun|render|pl:[\w-]{1,40}|mat:[\w-]{1,40})$/;
const hourOf = (v: unknown, n: string) => range(v, n, 0, 24);

/** Timelines jour / nuit : états nommés sur 24 h, valeurs (nombres, couleurs) par élément piloté. */
function timelines(list: unknown) {
  if (list === undefined) return undefined;
  if (!Array.isArray(list) || list.length > 16) throw new Error('lighting.timelines : liste (16 au plus) attendue');
  const ids = new Set<string>();
  const out = list.map((tl: unknown, i: number) => {
    const n = `lighting.timelines[${i}]`;
    if (!isObj(tl)) throw new Error(`${n} : objet attendu`);
    if (typeof tl.id !== 'string' || !ID.test(tl.id) || ids.has(tl.id)) throw new Error(`${n}.id : identifiant unique attendu`);
    ids.add(tl.id);
    const name = str(tl.name, `${n}.name`).slice(0, 60);
    if (!Array.isArray(tl.targets) || tl.targets.some((t) => typeof t !== 'string' || !TARGET.test(t))) throw new Error(`${n}.targets : éléments pilotés invalides`);
    if (!Array.isArray(tl.keys) || tl.keys.length > 48) throw new Error(`${n}.keys : liste (48 états au plus) attendue`);
    const keyIds = new Set<string>();
    const keys = tl.keys.map((k: unknown, j: number) => {
      const m = `${n}.keys[${j}]`;
      if (!isObj(k)) throw new Error(`${m} : objet attendu`);
      if (typeof k.id !== 'string' || !ID.test(k.id) || keyIds.has(k.id)) throw new Error(`${m}.id : identifiant unique attendu`);
      keyIds.add(k.id);
      if (!isObj(k.values)) throw new Error(`${m}.values : objet attendu`);
      const values: Record<string, Record<string, number | string>> = {};
      for (const [target, vals] of Object.entries(k.values)) {
        if (!TARGET.test(target) || !isObj(vals)) throw new Error(`${m}.values.${target} : élément invalide`);
        values[target] = {};
        for (const [prop, x] of Object.entries(vals)) {
          if (!/^\w{1,30}$/.test(prop)) throw new Error(`${m}.values.${target} : propriété invalide`);
          if (typeof x === 'number' && Number.isFinite(x)) values[target][prop] = x;
          else if (typeof x === 'string' && /^#[0-9a-f]{6}$/i.test(x)) values[target][prop] = x.toLowerCase();
          else throw new Error(`${m}.values.${target}.${prop} : nombre ou couleur attendu`);
        }
      }
      return { id: k.id, name: str(k.name, `${m}.name`).slice(0, 60), hour: hourOf(k.hour, `${m}.hour`) ?? 0, values };
    });
    return { id: tl.id, name, keys, targets: [...new Set(tl.targets as string[])] };
  });
  return out.length ? out : undefined;
}

/** Heure de l'expérience : démarrage, modes, œuvres, zones, durée des changements. */
/** Cycle du soleil : orientation (°), durée du jour (−1…1), décalage d'heure (h). */
function cycle(c: unknown, n: string) {
  if (c === undefined) return undefined;
  if (!isObj(c)) throw new Error(`${n} : objet attendu`);
  const rot = vec3(c.rotation, `${n}.rotation`);
  if (rot.some((x) => Math.abs(x) > 720)) throw new Error(`${n}.rotation : entre −720 et 720`);
  return { rotation: rot, season: range(c.season, `${n}.season`, -1, 1) ?? 0, offset: range(c.offset, `${n}.offset`, -12, 12) ?? 0 };
}
function cycles(v: unknown, n: string) {
  if (v === undefined) return undefined;
  if (!isObj(v)) throw new Error(`${n} : objet attendu`);
  const o: Record<string, ReturnType<typeof cycle>> = {};
  for (const [id, c] of Object.entries(v)) {
    if (!ID.test(id)) throw new Error(`${n} : identifiant invalide`);
    o[id] = cycle(c, `${n}.${id}`);
  }
  return Object.keys(o).length ? o : undefined;
}

function time(v: unknown) {
  if (v === undefined) return undefined;
  if (!isObj(v)) throw new Error('lighting.time : objet attendu');
  const n = 'lighting.time';
  const hours = (x: unknown, k: string) => {
    if (x === undefined) return undefined;
    if (!isObj(x)) throw new Error(`${n}.${k} : objet attendu`);
    const o: Record<string, number> = {};
    for (const [id, h] of Object.entries(x)) {
      if (!ID.test(id)) throw new Error(`${n}.${k} : identifiant invalide`);
      o[id] = hourOf(h, `${n}.${k}.${id}`)!;
    }
    return Object.keys(o).length ? o : undefined;
  };
  const out = clean({
    enabled: v.enabled === undefined ? undefined : bool(v.enabled, `${n}.enabled`) === false ? false : undefined,
    startHour: hourOf(v.startHour, `${n}.startHour`),
    tourHour: hourOf(v.tourHour, `${n}.tourHour`),
    motionHour: hourOf(v.motionHour, `${n}.motionHour`),
    works: hours(v.works, 'works'),
    zones: hours(v.zones, 'zones'),
    transitionMs: range(v.transitionMs, `${n}.transitionMs`, 0, 60000),
    mapControls: bool(v.mapControls, `${n}.mapControls`),
    cycleOn: bool(v.cycleOn, `${n}.cycleOn`),
    cycle: cycle(v.cycle, `${n}.cycle`),
    tourCycle: cycle(v.tourCycle, `${n}.tourCycle`),
    motionCycle: cycle(v.motionCycle, `${n}.motionCycle`),
    workCycles: cycles(v.workCycles, `${n}.workCycles`),
    zoneCycles: cycles(v.zoneCycles, `${n}.zoneCycles`),
    flow:
      v.flow === undefined
        ? undefined
        : (() => {
            if (!isObj(v.flow)) throw new Error(`${n}.flow : objet attendu`);
            return { speed: range(v.flow.speed, `${n}.flow.speed`, 0, 120) ?? 0, holdMs: range(v.flow.holdMs, `${n}.flow.holdMs`, 0, 120000) ?? 4000 };
          })(),
  });
  return Object.keys(out).length ? out : undefined;
}

/** Ombres d'un objet (absent : valeurs par défaut selon le matériau). */
function objectShadow(v: unknown, n: string) {
  if (v === undefined || v === null) return undefined;
  if (!isObj(v)) throw new Error(`${n} : objet attendu`);
  const out = clean({ cast: bool(v.cast, `${n}.cast`), receive: bool(v.receive, `${n}.receive`), cull: bool(v.cull, `${n}.cull`) });
  return Object.keys(out).length ? out : undefined;
}

/** Environnement de l'éclairage. */
function environment(e: unknown) {
  if (e === undefined) return undefined;
  if (!isObj(e)) throw new Error('lighting.environment : objet attendu');
  const n = 'lighting.environment';
  if (e.mode !== undefined && e.mode !== 'color' && e.mode !== 'hdr' && e.mode !== 'sky') throw new Error(`${n}.mode : color, hdr ou sky`);
  const hdrFile = (v: unknown, m: string) => {
    if (v !== undefined && (typeof v !== 'string' || (v !== '' && !/^\/projects\/[\w-]+\/env\/[\w.-]+\.hdr$/i.test(v)))) throw new Error(`${m} : fichier .hdr du dossier env/ du projet`);
  };
  hdrFile(e.file, `${n}.file`);
  hdrFile(e.nightFile, `${n}.nightFile`);
  /** Fondu [début, fin] en heures, dans l'ordre. */
  const fade = (v: unknown, m: string): [number, number] | undefined => {
    if (v === undefined) return undefined;
    if (!Array.isArray(v) || v.length !== 2) throw new Error(`${m} : [début, fin] attendu`);
    const a = range(v[0], `${m}[0]`, 0, 24) as number;
    const b = range(v[1], `${m}[1]`, 0, 24) as number;
    if (b < a) throw new Error(`${m} : la fin doit suivre le début`);
    return [a, b];
  };
  const dawn = fade(e.dawn, `${n}.dawn`);
  const dusk = fade(e.dusk, `${n}.dusk`);
  if (dawn && dusk && dusk[0] < dawn[1]) throw new Error(`${n} : le fondu du soir doit suivre celui du matin`);
  /** Ciel procédural : plages des curseurs de l'exemple de three. */
  let sky: Record<string, number | boolean | string | [number, string][]> | undefined;
  /** Dégradé de nuit : 1 à 8 étapes [position 0–1, couleur]. */
  const ramp = (v: unknown, m: string): [number, string][] | undefined => {
    if (v === undefined) return undefined;
    if (!Array.isArray(v) || v.length < 1 || v.length > 8) throw new Error(`${m} : 1 à 8 étapes [position, couleur]`);
    return v.map((st, i) => {
      if (!Array.isArray(st) || st.length !== 2) throw new Error(`${m}[${i}] : [position, couleur] attendu`);
      return [range(st[0], `${m}[${i}][0]`, 0, 1) as number, color(st[1], `${m}[${i}][1]`) as string];
    });
  };
  if (e.sky !== undefined) {
    if (!isObj(e.sky)) throw new Error(`${n}.sky : objet attendu`);
    const k = e.sky;
    const m = `${n}.sky`;
    const known = ['turbidity', 'rayleigh', 'mieCoefficient', 'mieDirectionalG', 'exposure', 'showSunDisc', 'cloudCoverage', 'cloudDensity', 'cloudElevation', 'cloudDetail', 'cloudMotion', 'stars', 'moonSize', 'sunSize', 'sunset', 'sunColor', 'milkyWay', 'lightContrast', 'nightCloud', 'nightRamp'];
    for (const key of Object.keys(k)) if (!known.includes(key)) throw new Error(`${m}.${key} : réglage inconnu`);
    const out = clean({
      turbidity: range(k.turbidity, `${m}.turbidity`, 0, 20),
      rayleigh: range(k.rayleigh, `${m}.rayleigh`, 0, 4),
      mieCoefficient: range(k.mieCoefficient, `${m}.mieCoefficient`, 0, 0.1),
      mieDirectionalG: range(k.mieDirectionalG, `${m}.mieDirectionalG`, 0, 1),
      exposure: range(k.exposure, `${m}.exposure`, 0, 1),
      showSunDisc: bool(k.showSunDisc, `${m}.showSunDisc`),
      cloudCoverage: range(k.cloudCoverage, `${m}.cloudCoverage`, 0, 1),
      cloudDensity: range(k.cloudDensity, `${m}.cloudDensity`, 0, 1),
      cloudElevation: range(k.cloudElevation, `${m}.cloudElevation`, 0, 1),
      cloudDetail: k.cloudDetail === undefined ? undefined : Math.round(range(k.cloudDetail, `${m}.cloudDetail`, 1, 4) as number),
      cloudMotion: bool(k.cloudMotion, `${m}.cloudMotion`),
      stars: range(k.stars, `${m}.stars`, 0, 5),
      moonSize: range(k.moonSize, `${m}.moonSize`, 0, 5),
      sunSize: range(k.sunSize, `${m}.sunSize`, 0.1, 20),
      sunset: range(k.sunset, `${m}.sunset`, 0, 10),
      sunColor: bool(k.sunColor, `${m}.sunColor`),
      milkyWay: range(k.milkyWay, `${m}.milkyWay`, 0, 5),
      lightContrast: range(k.lightContrast, `${m}.lightContrast`, 0, 1.5),
      nightCloud: color(k.nightCloud, `${m}.nightCloud`),
      nightRamp: ramp(k.nightRamp, `${m}.nightRamp`),
    });
    if (Object.keys(out).length) sky = out as Record<string, number | boolean | string | [number, string][]>;
  }
  /** Dégradé de la lumière du ciel : couleurs et hauteurs du soleil, dans l'ordre. */
  let skyLightRamp: Record<string, string | number> | undefined;
  if (e.skyLightRamp !== undefined) {
    if (!isObj(e.skyLightRamp)) throw new Error(`${n}.skyLightRamp : objet attendu`);
    const k = e.skyLightRamp;
    const m = `${n}.skyLightRamp`;
    const known = ['night', 'sunrise', 'golden', 'day', 'sunset', 'nightElevation', 'goldenElevation', 'dayElevation'];
    for (const key of Object.keys(k)) if (!known.includes(key)) throw new Error(`${m}.${key} : réglage inconnu`);
    const out = clean({
      night: color(k.night, `${m}.night`),
      sunrise: color(k.sunrise, `${m}.sunrise`),
      golden: color(k.golden, `${m}.golden`),
      day: color(k.day, `${m}.day`),
      sunset: color(k.sunset, `${m}.sunset`),
      nightElevation: range(k.nightElevation, `${m}.nightElevation`, -30, -0.5),
      goldenElevation: range(k.goldenElevation, `${m}.goldenElevation`, 0.5, 45),
      dayElevation: range(k.dayElevation, `${m}.dayElevation`, 1, 60),
    });
    const g = (out.goldenElevation as number | undefined) ?? 8;
    const d = (out.dayElevation as number | undefined) ?? 30;
    if (d <= g) throw new Error(`${m} : le plein jour doit être plus haut que la lumière dorée`);
    if (Object.keys(out).length) skyLightRamp = out as Record<string, string | number>;
  }
  if (e.skyLightMode !== undefined && e.skyLightMode !== 'bake' && e.skyLightMode !== 'ramp') throw new Error(`${n}.skyLightMode : bake ou ramp`);
  const environment = clean({
    mode: e.mode as 'color' | 'hdr' | 'sky' | undefined,
    color: color(e.color, `${n}.color`),
    file: (e.file as string | undefined) || undefined,
    nightFile: (e.nightFile as string | undefined) || undefined,
    hdrLight: bool(e.hdrLight, `${n}.hdrLight`),
    sky,
    skyLight: bool(e.skyLight, `${n}.skyLight`),
    skyLightMode: e.skyLightMode as 'bake' | 'ramp' | undefined,
    skyLightRamp,
    dawn,
    dusk,
    intensity: range(e.intensity, `${n}.intensity`, 0, 20),
    rotation: range(e.rotation, `${n}.rotation`, -360, 360),
    tint: color(e.tint, `${n}.tint`),
    background: bool(e.background, `${n}.background`),
  });
  return Object.keys(environment).length ? environment : undefined;
}

/** Sondes de lumière : formes de remplissage (32 au plus) et réglages. */
function probes(v: unknown) {
  if (v === undefined) return undefined;
  if (!isObj(v)) throw new Error('lighting.probes : objet attendu');
  for (const key of Object.keys(v)) if (!['shapes', 'spacing', 'yaw', 'gain', 'bounces', 'enabled', 'ignore', 'moments'].includes(key)) throw new Error(`lighting.probes.${key} : réglage inconnu`);
  let shapes: Json[] | undefined;
  if (v.shapes !== undefined) {
    if (!Array.isArray(v.shapes) || v.shapes.length > 32) throw new Error('lighting.probes.shapes : liste (32 au plus) attendue');
    const ids = new Set<string>();
    shapes = v.shapes.map((x: unknown, i: number) => {
      const n = `lighting.probes.shapes[${i}]`;
      if (!isObj(x)) throw new Error(`${n} : objet attendu`);
      if (typeof x.id !== 'string' || !ID.test(x.id) || ids.has(x.id)) throw new Error(`${n}.id : identifiant unique attendu`);
      ids.add(x.id);
      if (x.shape !== 'box' && x.shape !== 'sphere' && x.shape !== 'cylinder') throw new Error(`${n}.shape : box, sphere ou cylinder`);
      if (x.mode !== undefined && x.mode !== 'add' && x.mode !== 'remove') throw new Error(`${n}.mode : add ou remove`);
      const text = (t: unknown, k: string) => {
        if (t === undefined || t === '') return undefined;
        if (typeof t !== 'string') throw new Error(`${n}.${k} : texte attendu`);
        return t.trim().slice(0, 60).trim() || undefined;
      };
      return clean({
        id: x.id,
        name: text(x.name, 'name'),
        group: text(x.group, 'group'),
        shape: x.shape,
        mode: x.mode === 'remove' ? 'remove' : undefined,
        position: vec3(x.position, `${n}.position`),
        rotation: vec3(x.rotation, `${n}.rotation`),
        scale: vec3(x.scale, `${n}.scale`),
        enabled: x.enabled === false ? false : undefined,
      });
    });
    if (!shapes.length) shapes = undefined;
  }
  const out = clean({
    shapes,
    spacing: range(v.spacing, 'lighting.probes.spacing', 0.5, 20),
    yaw: range(v.yaw, 'lighting.probes.yaw', -180, 180),
    gain: range(v.gain, 'lighting.probes.gain', 0, 30),
    bounces: v.bounces === undefined ? undefined : Math.round(range(v.bounces, 'lighting.probes.bounces', 0, 4) as number),
    enabled: bool(v.enabled, 'lighting.probes.enabled'),
    ignore: (() => {
      if (v.ignore === undefined) return undefined;
      if (!Array.isArray(v.ignore) || v.ignore.length > 64 || v.ignore.some((t) => typeof t !== 'string' || !ID.test(t))) throw new Error("lighting.probes.ignore : liste d'objets attendue");
      return v.ignore.length ? (v.ignore as string[]) : undefined;
    })(),
    moments: (() => {
      if (v.moments === undefined) return undefined;
      if (!Array.isArray(v.moments) || v.moments.length > 8) throw new Error('lighting.probes.moments : liste (8 au plus) attendue');
      const ids = new Set<string>();
      const list = v.moments.map((m: unknown, i: number) => {
        const n = `lighting.probes.moments[${i}]`;
        if (!isObj(m)) throw new Error(`${n} : objet attendu`);
        for (const key of Object.keys(m)) if (!['id', 'name', 'hour', 'fade', 'fadeSpan', 'capture'].includes(key)) throw new Error(`${n}.${key} : réglage inconnu`);
        if (typeof m.id !== 'string' || !ID.test(m.id) || ids.has(m.id)) throw new Error(`${n}.id : identifiant unique attendu`);
        ids.add(m.id);
        if (m.name !== undefined && typeof m.name !== 'string') throw new Error(`${n}.name : texte attendu`);
        let capture: Json | undefined;
        const c = m.capture;
        if (c !== undefined) {
          const cn = `${n}.capture`;
          if (!isObj(c)) throw new Error(`${cn} : objet attendu`);
          for (const key of Object.keys(c)) if (!['file', 'v', 'key', 'elevation', 'rising'].includes(key)) throw new Error(`${cn}.${key} : réglage inconnu`);
          if (typeof c.file !== 'string' || !/^\/projects\/[a-z0-9][a-z0-9-]{0,62}\/probes\/[\w-]{1,60}\.bin$/.test(c.file)) throw new Error(`${cn}.file : fichier de sondes attendu (/projects/<projet>/probes/<nom>.bin)`);
          if (typeof c.v !== 'number' || !Number.isFinite(c.v) || c.v < 0) throw new Error(`${cn}.v : nombre attendu`);
          if (typeof c.key !== 'string' || c.key.length > 20000) throw new Error(`${cn}.key : texte attendu`);
          if (typeof c.rising !== 'boolean') throw new Error(`${cn}.rising : vrai ou faux attendu`);
          capture = { file: c.file, v: Math.round(c.v), key: c.key, elevation: range(c.elevation, `${cn}.elevation`, -90, 90) ?? 0, rising: c.rising };
        }
        return clean({ id: m.id, name: typeof m.name === 'string' ? m.name.trim().slice(0, 40).trim() || undefined : undefined, hour: range(m.hour, `${n}.hour`, 0, 24) ?? 0, fade: range(m.fade, `${n}.fade`, 0, 24), fadeSpan: range(m.fadeSpan, `${n}.fadeSpan`, 0.05, 1), capture });
      });
      return list.length ? list : undefined;
    })(),
  });
  return Object.keys(out).length ? out : undefined;
}

/** Éclairage (environnement, soleil, volumes) ; absent ou vide : environnement blanc neutre, sans soleil. */
function lighting(v: unknown) {
  if (v === undefined || v === null) return undefined;
  if (!isObj(v)) throw new Error('lighting : objet attendu');
  const out = clean({ environment: environment(v.environment), sun: sun(v.sun), cullVolumes: cullVolumes(v.cullVolumes), probes: probes(v.probes), pointLights: pointLights(v.pointLights), timelines: timelines(v.timelines), time: time(v.time) });
  return Object.keys(out).length ? out : undefined;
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
      // « pick » (ancien réglage Pointage) n'est plus écrit : tout objet affiché est visé.
      color: objectColor(o.color, `${n}.color`),
      shadow: objectShadow(o.shadow, `${n}.shadow`),
      maxDistance: o.maxDistance === undefined || o.maxDistance === null ? undefined : Math.round(range(o.maxDistance, `${n}.maxDistance`, 1, 100000) as number),
    };
    if (o.type === 'tiled') {
      // Ensemble tuilé : ses paramètres techniques (manifeste, matrice, LOD) sont repris tels quels.
      str(o.manifest, `${n}.manifest`);
      if (!Array.isArray(o.transform) || o.transform.length !== 16) throw new Error(`${n}.transform : matrice 4×4 attendue`);
      if (!isObj(o.lod)) throw new Error(`${n}.lod : objet attendu`);
      // Limites de la définition maximale (réglées dans l'inspecteur) : vérifiées.
      const l = o.lod;
      const m = `${n}.lod`;
      range(l.hdDistance, `${m}.hdDistance`, 0, 1000);
      range(l.hdMax, `${m}.hdMax`, 0, 10000);
      range(l.nearDistance, `${m}.nearDistance`, 0, 100);
      bool(l.autoFps, `${m}.autoFps`);
      range(l.fpsTarget, `${m}.fpsTarget`, 10, 120);
      range(l.hdMin, `${m}.hdMin`, 0, 10000);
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
    // Nuage de splats (Spark) : fichier, chargement par morceaux, placement.
    const aligned = align(o.align, `${n}.align`);
    if (o.type === 'splat') return clean({ ...common, type: 'splat', file: str(o.file, `${n}.file`), paged: typeof o.paged === 'boolean' ? o.paged : undefined, lodDetail: o.lodDetail === undefined || o.lodDetail === null ? undefined : Math.round((range(o.lodDetail, `${n}.lodDetail`, 0.1, 8) as number) * 100) / 100, transform, align: aligned });
    return clean({
      ...common,
      file: str(o.file, `${n}.file`),
      merge: o.merge ? true : o.merge === false ? false : undefined,
      optional: o.optional ? true : undefined,
      transform,
      align: aligned,
    });
  });
  if (references !== 1) throw new Error(`Il faut exactement un objet de référence (actuellement ${references})`);
  // Mode de rendu (maillages seuls / splats + maillages).
  if (body.renderMode !== undefined && body.renderMode !== 'mesh' && body.renderMode !== 'splat') throw new Error('renderMode : « mesh » ou « splat » attendu');
  const renderMode = body.renderMode as 'mesh' | 'splat' | undefined;
  return { objects, materials, lighting: lighting(body.lighting), hasLighting: 'lighting' in body, renderMode, navigation: navigation(body.navigation), geo: geo(body.geo), splatLod: splatLod(body.splatLod), vectors: vectors(body.vectors) };
}
