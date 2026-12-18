/**
 * Validation des réglages envoyés par le back-office Puck (POST /__admin/scene-config).
 *
 * Ce module est chargé par le serveur de dev via Vite (ssrLoadModule) à chaque
 * requête : une modification ici est prise en compte sans redémarrer `astro dev`.
 * Pour exposer un nouveau réglage dans Puck, ajouter sa clé ci-dessous.
 */

const NUMBER_KEYS = {
  focus: ['heightOffset', 'offsetX', 'offsetZ'],
  cutaway: ['transitFade'],
  mist: ['startDistance', 'endDistance'],
  clay: ['hue', 'saturation', 'contrast', 'brightness', 'gamma'],
  scanGrade: ['saturation', 'contrast', 'shadows', 'highlights'],
  dof: ['focusDistance', 'focusRange', 'aperture', 'maxBlur'],
  tour: ['cutFadeStart', 'resumeDelayMs', 'cubeResumeMs', 'loopSpeed', 'hotspotIntervalMs'],
  /** Objectif des caméras en perspective (onglet Rendu) : champ de vision vertical, en degrés. */
  lens: ['fov'],
  /** Post-traitement (onglet Rendu) : exposition, bloom, occlusion ambiante. */
  post: ['exposure', 'bloomThreshold', 'bloomStrength', 'bloomRadius', 'aoIntensity', 'aoRadius', 'atmoDensity', 'atmoHeight', 'atmoFalloff', 'atmoSunGlow', 'atmoSunFocus', 'atmoProbeTint', 'atmoMaxDistance', 'atmoShafts', 'haloDensity', 'haloRadius'],
} as const;

/** Cases à cocher, par section. */
const BOOL_KEYS = {
  dof: ['enabled', 'autoFocus'],
  tour: ['viaHub'],
  post: ['bloomEnabled', 'aoEnabled', 'atmoEnabled', 'haloEnabled'],
  /** Brume éclairée par l'environnement (sa couleur suit la lumière ambiante). */
  mist: ['lit'],
} as const;

/** Couleurs #rrggbb autorisées, par section. */
const COLOR_KEYS = {
  cutaway: ['cutColor'],
  mist: ['color'],
  /** Couleur de l'air (atmosphère). */
  post: ['atmoColor'],
} as const;

const num = (v: unknown, n: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${n} doit être un nombre`);
  return v;
};
const vec3 = (v: unknown, n: string): [number, number, number] => {
  if (!Array.isArray(v) || v.length !== 3) throw new Error(`${n} doit être [x, y, z]`);
  return [num(v[0], `${n}.x`), num(v[1], `${n}.y`), num(v[2], `${n}.z`)];
};
const str = (v: unknown, n: string, re?: RegExp): string => {
  if (typeof v !== 'string' || (re && !re.test(v))) throw new Error(`${n} invalide`);
  return v;
};

/** Valeurs structurées (objets, listes), validées en entier. */
/** Identifiants d'objets de la scène (masquage du point d'une œuvre) : sans doublon, 100 au plus. */
function occluderIds(v: unknown, n: string): string[] {
  if (!Array.isArray(v) || v.length > 100) throw new Error(`${n} doit être une liste (100 objets au plus)`);
  const ids = v.map((x, j) => {
    if (typeof x !== 'string' || !/^[\w-]{1,60}$/.test(x)) throw new Error(`${n}[${j}] : identifiant d'objet attendu`);
    return x;
  });
  return [...new Set(ids)];
}

/** Nombre dans [min, max]. */
const within = (v: unknown, n: string, min: number, max: number): number => {
  const x = num(v, n);
  if (x < min || x > max) throw new Error(`${n} doit être entre ${min} et ${max}`);
  return x;
};
/** Éléments rangeables : actions, boutons créés, pièces (titre, fiche, éléments de la carte…), frise. */
const ACT = /^(tour|motion|map|collection|exit|pause|about|share|tourpause|orbit|back|walk|mapback|tl|btn:[\w-]{1,40}|p:(title|author|more|share|info|about|maptitle|legend|hud|geo|compass|coords|views|time|wx|humid|place|tchart|sun|wind|air|focus3d|wind3d|windmast|air3d))$/;
/** Disposition en conteneurs imbriqués : 4 niveaux, 12 enfants par conteneur au plus. */
const SIZE = /^(auto|\d{1,3}(\.\d+)?(%|fr|px))$/;
const node = (v: unknown, m: string, depth: number): Record<string, unknown> => {
  if (depth > 5) throw new Error(`${m} : 5 niveaux de conteneurs au plus`);
  const q = (v ?? {}) as Record<string, unknown>;
  if (!Array.isArray(q.items) || q.items.length > 12) throw new Error(`${m}.items : 12 enfants au plus`);
  return {
    dir: str(q.dir, `${m}.dir`, /^(row|column)$/),
    items: q.items.map((x, i) => (typeof x === 'string' ? str(x, `${m}.items[${i}]`, ACT) : node(x, `${m}.items[${i}]`, depth + 1))),
    ...(q.size != null ? { size: str(q.size, `${m}.size`, SIZE) } : {}),
    ...(q.justify != null ? { justify: str(q.justify, `${m}.justify`, /^(start|center|end|between)$/) } : {}),
    ...(q.align != null ? { align: str(q.align, `${m}.align`, /^(start|center|end|stretch)$/) } : {}),
    ...(q.gap != null ? { gap: Math.round(within(q.gap, `${m}.gap`, 0, 80)) } : {}),
    ...(q.name != null ? { name: str(q.name, `${m}.name`).slice(0, 40) } : {}),
    ...(q.over === true ? { over: true } : {}),
    ...(q.off === true ? { off: true } : {}),
    // Racine : éléments masqués de la zone (gardés dans l'arbre).
    ...(depth === 1 && Array.isArray(q.hide) ? { hide: q.hide.slice(0, 60).map((x, i) => str(x, `${m}.hide[${i}]`, ACT)) } : {}),
  };
};
const layoutOf = (v: unknown, m: string) => {
  const q = (v ?? {}) as Record<string, unknown>;
  return Object.fromEntries(['top', 'bottom', 'topMobile', 'bottomMobile'].filter((k) => q[k] != null).map((k) => [k, node(q[k], `${m}.${k}`, 1)]));
};
/** Chemin d'un média du site (/projects/…) ou adresse http(s), 500 caractères au plus. */
const media = (v: unknown, n: string): string => {
  const x = str(v, n);
  if (x.length > 500 || (x && !/^(https?:\/\/|\/)[^\s"'<>]*$/.test(x))) throw new Error(`${n} : chemin ou adresse http(s) attendu`);
  return x;
};
const ZONE_SHAPES = ['box', 'sphere', 'cylinder'];
/** Point d'intérêt : texte (défaut) ou zone (formes, tracés, miniature, bulle et volet). */
/** Apparence d'un point : couleur (id d'une couleur du design) et icône SVG. */
function markerOf(v: unknown, n: string) {
  if (v == null) return undefined;
  if (typeof v !== 'object' || Array.isArray(v)) throw new Error(`${n} doit être un objet`);
  const m = v as Record<string, unknown>;
  const out: { color?: string; icon?: string } = {};
  if (m.color) out.color = str(m.color, `${n}.color`, /^[\w-]{1,40}$/);
  if (m.icon) {
    const svg = str(m.icon, `${n}.icon`);
    if (svg.length > 20000 || !/^\s*<svg[\s>]/i.test(svg) || /<script|<foreignObject|<iframe|\son\w+\s*=/i.test(svg)) throw new Error(`${n}.icon : SVG invalide`);
    out.icon = svg;
  }
  return out.color || out.icon ? out : undefined;
}

function hotspotOf(h: Record<string, unknown>, q: string) {
  const marker = markerOf(h?.marker, `${q}.marker`);
  const base = {
    id: str(h?.id, `${q}.id`, /^[\w-]{1,40}$/),
    position: vec3(h?.position, `${q}.position`),
    text: str(h?.text ?? '', `${q}.text`),
    ...(marker ? { marker } : {}),
  };
  const durationMs = h.durationMs != null ? Math.round(within(h.durationMs, `${q}.durationMs`, 1000, 120000)) : undefined;
  if (h.kind == null || h.kind === 'text') return { ...base, ...(durationMs ? { durationMs } : {}) };
  if (h.kind !== 'zone') throw new Error(`${q}.kind doit être text ou zone`);
  const list = (v: unknown, n: string, max: number) => {
    if (v == null) return [];
    if (!Array.isArray(v) || v.length > max) throw new Error(`${n} doit être une liste (${max} au plus)`);
    return v as Record<string, unknown>[];
  };
  const ids = new Set<string>();
  const uid = (v: unknown, n: string) => {
    const id = str(v, n, /^[\w-]{1,40}$/);
    if (ids.has(id)) throw new Error(`${n} en double : ${id}`);
    ids.add(id);
    return id;
  };
  const shapes = list(h.shapes, `${q}.shapes`, 8).map((f, k) => {
    const n = `${q}.shapes[${k}]`;
    if (!ZONE_SHAPES.includes(f?.shape as string)) throw new Error(`${n}.shape doit être box, sphere ou cylinder`);
    const scale = vec3(f.scale, `${n}.scale`);
    if (scale.some((x) => x <= 0 || x > 10000)) throw new Error(`${n}.scale doit être entre 0 et 10000 m`);
    return { id: uid(f.id, `${n}.id`), shape: f.shape as string, position: vec3(f.position, `${n}.position`), rotation: vec3(f.rotation ?? [0, 0, 0], `${n}.rotation`), scale };
  });
  const ring = (v: unknown, n: string, min: number) => {
    if (!Array.isArray(v) || v.length < min || v.length > 500) throw new Error(`${n} : de ${min} à 500 points`);
    return v.map((c, k) => vec3(c, `${n}[${k}]`));
  };
  const traces = list(h.traces, `${q}.traces`, 16).map((t, k) => {
    const n = `${q}.traces[${k}]`;
    const closed = t.closed === true;
    const holes = closed ? list(t.holes, `${n}.holes`, 32).map((r, m) => ring(r, `${n}.holes[${m}]`, 3)) : [];
    return {
      id: uid(t.id, `${n}.id`),
      points: ring(t.points, `${n}.points`, closed ? 3 : 2),
      closed,
      ...(holes.length ? { holes } : {}),
      height: within(t.height ?? 10, `${n}.height`, 0, 500),
    };
  });
  const c = (h.card ?? {}) as Record<string, unknown>;
  if (typeof c !== 'object' || Array.isArray(c)) throw new Error(`${q}.card doit être un objet`);
  const opt = (k: string, check: (v: unknown, n: string) => string) => (c[k] ? { [k]: check(c[k], `${q}.card.${k}`) } : {});
  const short = (v: unknown, n: string) => {
    const x = str(v, n);
    if (x.length > 200) throw new Error(`${n} : 200 caractères au plus`);
    return x;
  };
  const images = list(c.images, `${q}.card.images`, 60).map((v, k) => media(v, `${q}.card.images[${k}]`)).filter(Boolean);
  const card = {
    title: short(c.title ?? '', `${q}.card.title`),
    ...(images.length ? { images } : {}),
    ...(c.slideMs != null ? { slideMs: Math.round(within(c.slideMs, `${q}.card.slideMs`, 500, 20000)) } : {}),
    ...opt('subtitle', short),
    ...opt('image', media),
    ...opt('button', short),
    ...opt('video', media),
    ...opt('html', str),
  };
  const thumbnail = h.thumbnail ? media(h.thumbnail, `${q}.thumbnail`) : '';
  return {
    ...base,
    kind: 'zone',
    ...(durationMs ? { durationMs } : {}),
    ...(thumbnail ? { thumbnail } : {}),
    ...(shapes.length ? { shapes } : {}),
    ...(traces.length ? { traces } : {}),
    card,
  };
}

const OBJECT_KEYS: Record<string, Record<string, Check>> = {
  tour: {
    durations: (v, n) => {
      const d = (v ?? {}) as Record<string, unknown>;
      const keys = ['enterMs', 'betweenMs', 'exitMs'];
      const out: Record<string, number> = {};
      for (const k of keys) {
        out[k] = num(d[k], `${n}.${k}`);
        if (out[k] < 0) throw new Error(`${n}.${k} doit être positif`);
      }
      return out;
    },
    hub: (v, n) => ({ position: vec3((v as { position?: unknown })?.position, `${n}.position`) }),
    /** Points « zone » : assombrissement, marge des tracés, largeur du dégradé. */
    zone: (v, n) => {
      const z = (v ?? {}) as Record<string, unknown>;
      return { dim: within(z.dim ?? 0.5, `${n}.dim`, 0, 1), margin: within(z.margin ?? 2, `${n}.margin`, 0, 50), fade: within(z.fade ?? 4, `${n}.fade`, 0, 100) };
    },
    /** Vue extérieure : distance d'apparition des points d'intérêt (0 : jamais). */
    extSpotDistance: (v, n) => within(v, n, 0, 500),
    pointsThroughWalls: (v, n) => bool(v, n),
    works: (v, n) => {
      if (!Array.isArray(v)) throw new Error(`${n} doit être une liste`);
      const ids = new Set<string>();
      const slugs = new Set<string>();
      const externalIds = new Set<string>();
      return v.map((w, i) => {
        const p = `${n}[${i}]`;
        const id = str(w?.id, `${p}.id`, /^[\w-]{1,40}$/);
        const slug = str(w?.slug, `${p}.slug`, /^[a-z0-9]+(-[a-z0-9]+)*$/);
        if (ids.has(id)) throw new Error(`${p}.id en double : ${id}`);
        if (slugs.has(slug)) throw new Error(`${p}.slug en double : ${slug}`);
        ids.add(id);
        slugs.add(slug);
        // Identifiant dans la source externe (synchronisation) : facultatif, unique.
        const externalId = w.externalId ? str(w.externalId, `${p}.externalId`, /^[\w.-]{1,64}$/) : '';
        if (externalId && externalIds.has(externalId)) throw new Error(`${p}.externalId en double : ${externalId}`);
        if (externalId) externalIds.add(externalId);
        if (!Array.isArray(w.cameraPoints)) throw new Error(`${p}.cameraPoints doit être une liste`);
        const content = w.content ?? {};
        if (typeof content !== 'object' || Array.isArray(content)) throw new Error(`${p}.content doit être un objet`);
        const blocks = Array.isArray(content.blocks) ? content.blocks : [];
        const cleanBlocks = blocks.map((b: Record<string, unknown>, j: number) => {
          const q = `${p}.content.blocks[${j}]`;
          if (b?.type === 'image') return { type: 'image', src: str(b.src ?? '', `${q}.src`), alt: str(b.alt ?? '', `${q}.alt`) };
          if (b?.type === 'text') return { type: 'text', html: str(b.html ?? '', `${q}.html`) };
          throw new Error(`${q}.type doit être text ou image`);
        });
        if (w.hotspots != null && !Array.isArray(w.hotspots)) throw new Error(`${p}.hotspots doit être une liste`);
        const hotspots = (w.hotspots ?? []).map((h: Record<string, unknown>, j: number) => hotspotOf(h ?? {}, `${p}.hotspots[${j}]`));
        let bounds;
        if (w.bounds != null) {
          const size = vec3(w.bounds.size, `${p}.bounds.size`);
          if (size.some((v) => v <= 0)) throw new Error(`${p}.bounds.size doit être positif`);
          bounds = {
            center: vec3(w.bounds.center, `${p}.bounds.center`),
            size,
            rotationY: num(w.bounds.rotationY ?? 0, `${p}.bounds.rotationY`),
          };
        }
        return {
          id,
          ...(externalId ? { externalId } : {}),
          title: str(w.title, `${p}.title`),
          author: str(w.author ?? '', `${p}.author`),
          thumbnail: str(w.thumbnail ?? '', `${p}.thumbnail`),
          slug,
          focus: vec3(w.focus, `${p}.focus`),
          ...(markerOf(w.marker, `${p}.marker`) ? { marker: markerOf(w.marker, `${p}.marker`) } : {}),
          ...(w.occluders != null ? { occluders: occluderIds(w.occluders, `${p}.occluders`) } : {}),
          cameraPoints: w.cameraPoints.map((c: unknown, j: number) => vec3(c, `${p}.cameraPoints[${j}]`)),
          ...(bounds ? { bounds } : {}),
          ...(w.zoomOutExit === true ? { zoomOutExit: true } : {}),
          hotspots,
          content: { ...content, blocks: cleanBlocks },
        };
      });
    },
  },
};

// Interface publique : crédits (HTML du texte riche) et orientation de la mini-carte.
OBJECT_KEYS.ui = {
  aboutHtml: (v, n) => str(v, n),
  minimap: (v, n) => {
    const m = (v ?? {}) as Record<string, unknown>;
    const rot = (x: unknown, k: string) => {
      const d = num(x, `${n}.${k}`);
      if (d % 90 !== 0) throw new Error(`${n}.${k} doit être un multiple de 90`);
      return d;
    };
    return { rotationDesktop: rot(m.rotationDesktop, 'rotationDesktop'), rotationMobile: rot(m.rotationMobile, 'rotationMobile') };
  },
  // Carte interactive : textes, fond, rotation du plan, 4 vues de face.
  map: (v, n) => {
    const m = (v ?? {}) as Record<string, unknown>;
    if (!Array.isArray(m.views)) throw new Error(`${n}.views doit être une liste`);
    return {
      title: str(m.title ?? '', `${n}.title`),
      subtitle: str(m.subtitle ?? '', `${n}.subtitle`),
      hint: str(m.hint ?? '', `${n}.hint`),
      background: str(m.background, `${n}.background`, /^#[0-9a-f]{6}$/i),
      planRotationDesktop: num(m.planRotationDesktop, `${n}.planRotationDesktop`),
      planRotationMobile: num(m.planRotationMobile, `${n}.planRotationMobile`),
      ...(() => {
        const out: Record<string, false> = {};
        for (const k of ['compass', 'coords'] as const) {
          if (m[k] == null) continue;
          if (m[k] !== false) throw new Error(`${n}.${k} : seule la valeur faux est permise`);
          out[k] = false;
        }
        return out;
      })(),
      ...(() => {
        if (m.hud == null) return {};
        if (typeof m.hud !== 'object' || Array.isArray(m.hud)) throw new Error(`${n}.hud doit être un objet`);
        const h = m.hud as Record<string, unknown>;
        const out: Record<string, false | string> = {};
        for (const [k, v] of Object.entries(h)) {
          if (k === 'place') {
            if (v == null || v === '') continue;
            if (typeof v !== 'string' || v.length > 80) throw new Error(`${n}.hud.place : texte de 80 caractères au plus`);
            out.place = v.trim();
            continue;
          }
          if (!['weather', 'chart', 'wind', 'sun', 'air'].includes(k)) throw new Error(`${n}.hud.${k} : bloc inconnu`);
          if (v === undefined) continue;
          if (v !== false) throw new Error(`${n}.hud.${k} : seule la valeur faux est permise`);
          out[k] = false;
        }
        return { hud: out };
      })(),
      ...(() => {
        if (m.strata == null) return {};
        const q = m.strata as Record<string, unknown>;
        if (!Array.isArray(q.stops) || q.stops.length < 1 || q.stops.length > 16) throw new Error(`${n}.strata.stops : de 1 à 16 couleurs`);
        const stops = q.stops.map((x: unknown, i: number) => {
          const o = (x ?? {}) as Record<string, unknown>;
          return { at: Math.round(within(o.at, `${n}.strata.stops[${i}].at`, 0, 1) * 1000) / 1000, color: str(o.color, `${n}.strata.stops[${i}].color`, /^#[0-9a-f]{6}$/i) };
        });
        stops.sort((a: { at: number }, b: { at: number }) => a.at - b.at);
        return { strata: { depth: within(q.depth, `${n}.strata.depth`, 0, 500), stops, ...(q.hard === true ? { hard: true } : {}) } };
      })(),
      views: m.views.map((x: unknown, i: number) => {
        const w = (x ?? {}) as Record<string, unknown>;
        const p = `${n}.views[${i}]`;
        const width = num(w.width, `${p}.width`);
        const height = num(w.height, `${p}.height`);
        if (width <= 0 || height <= 0) throw new Error(`${p} : cadre vide`);
        const kind = str(w.kind ?? 'wall', `${p}.kind`, /^(plan|wall|ceiling)$/);
        if (w.free !== undefined && typeof w.free !== 'boolean') throw new Error(`${p}.free doit être vrai/faux`);
        const out: Record<string, unknown> = { name: str(w.name ?? '', `${p}.name`), kind, center: vec3(w.center, `${p}.center`), yaw: num(w.yaw, `${p}.yaw`), width, height };
        if (w.free && kind !== 'ceiling') out.free = true;
        if (w.orient != null) {
          const q = w.orient as Record<string, unknown>;
          out.orient = { az: Math.round(num(q.az, `${p}.orient.az`) * 10) / 10, el: within(q.el, `${p}.orient.el`, -90, 90) };
        }
        if (w.zoom != null) out.zoom = within(w.zoom, `${p}.zoom`, 0.1, 60);
        for (const k of ['spin', 'dots', 'cut'] as const) {
          if (w[k] === undefined) continue;
          if (w[k] !== false) throw new Error(`${p}.${k} : seule la valeur faux est permise`);
          out[k] = false;
        }
        if (w.cuts != null) {
          const cs = [...new Set(cutIds(w.cuts, `${p}.cuts`))];
          if (cs.length) out.cuts = cs;
        }
        if (w.layers != null) {
          if (!Array.isArray(w.layers) || w.layers.length > 64) throw new Error(`${p}.layers : liste de 64 calques au plus`);
          const ls = [...new Set(w.layers.map((x: unknown, k: number) => str(x, `${p}.layers[${k}]`, /^[\w-]{1,60}$/)))];
          if (ls.length) out.layers = ls;
        }
        for (const k of ['hud', 'compass', 'coords'] as const) {
          if (w[k] == null) continue;
          if (w[k] !== false) throw new Error(`${p}.${k} : seule la valeur faux est permise`);
          out[k] = false;
        }
        // Disposition propre à cette vue (zones de la carte) ; absente : celle de la carte.
        if (w.layout != null) out.layout = layoutOf(w.layout, `${p}.layout`);
        // Objets 3D de la vue (outliner du back-office).
        if (w.objects3d != null) {
          if (!Array.isArray(w.objects3d) || w.objects3d.length > 40) throw new Error(`${p}.objects3d : liste de 40 objets au plus`);
          const ids = new Set<string>();
          out.objects3d = w.objects3d.map((q: any, k: number) => {
            const n = `${p}.objects3d[${k}]`;
            if (!q || typeof q !== 'object') throw new Error(`${n} : objet attendu`);
            const kind = str(q.kind, `${n}.kind`, /^(compass|wind|arrow|air|icon)$/);
            const id = str(q.id, `${n}.id`, kind === 'icon' ? /^i-[\w-]{1,40}$/ : new RegExp(`^${kind}$`));
            if (ids.has(id)) throw new Error(`${n}.id : en double`);
            ids.add(id);
            const o: Record<string, unknown> = { id, kind };
            if (q.name != null) o.name = str(q.name, `${n}.name`).slice(0, 60);
            for (const f of ['hideDesktop', 'hideMobile', 'flat'] as const) {
              if (q[f] == null) continue;
              if (q[f] !== true) throw new Error(`${n}.${f} : seule la valeur vrai est permise`);
              o[f] = true;
            }
            if (q.pos != null) o.pos = vec3(q.pos, `${n}.pos`);
            if (q.size != null) {
              const v = num(q.size, `${n}.size`);
              if (!(v > 0 && v <= 100000)) throw new Error(`${n}.size : hors limites`);
              o.size = v;
            }
            if (q.rot != null) o.rot = vec3(q.rot, `${n}.rot`);
            if (q.color != null) o.color = str(q.color, `${n}.color`, /^[\w-]{1,40}$/);
            if (q.svg != null) {
              const svg = str(q.svg, `${n}.svg`);
              if (svg.length > 20000 || !/^\s*<svg[\s>]/i.test(svg) || /<script|<foreignObject|<iframe|\son\w+\s*=/i.test(svg)) throw new Error(`${n}.svg : SVG invalide`);
              o.svg = svg;
            }
            return o;
          });
        }
        if (w.thumb != null) out.thumb = str(w.thumb, `${p}.thumb`, /^\/projects\/[\w-]{1,80}\/media\/[\w-]{1,80}\.(webp|jpe?g|png)$/i);
        if (w.legend != null) {
          if (w.legend !== true) throw new Error(`${p}.legend : seule la valeur vrai est permise`);
          out.legend = true;
        }
        if (w.strata !== undefined) {
          if (w.strata !== true) throw new Error(`${p}.strata : seule la valeur vrai est permise`);
          out.strata = true;
        }
        if (w.ign !== undefined) {
          if (w.ign !== true) throw new Error(`${p}.ign : seule la valeur vrai est permise`);
          out.ign = true;
        }
        if (w.objects != null) {
          if (typeof w.objects !== 'object' || Array.isArray(w.objects)) throw new Error(`${p}.objects doit être un objet`);
          const o: Record<string, boolean> = {};
          const ents = Object.entries(w.objects as Record<string, unknown>);
          if (ents.length > 200) throw new Error(`${p}.objects : 200 objets au plus`);
          for (const [id, on] of ents) {
            if (!/^[\w-]{1,80}$/.test(id)) throw new Error(`${p}.objects : identifiant invalide`);
            if (typeof on !== 'boolean') throw new Error(`${p}.objects.${id} doit être vrai/faux`);
            o[id] = on;
          }
          if (Object.keys(o).length) out.objects = o;
        }
        return out;
      }),
    };
  },
};

// Scénario d'ouverture : intro, boucle d'attente, prise en main, inactivité.
const scenarioPoints = (v: unknown, n: string) => {
  if (!Array.isArray(v)) throw new Error(`${n} doit être une liste`);
  if (v.length > 64) throw new Error(`${n} : 64 points au plus`);
  return v.map((x, i) => {
    const q = (x ?? {}) as Record<string, unknown>;
    const p = `${n}[${i}]`;
    const durationMs = num(q.durationMs, `${p}.durationMs`);
    if (durationMs < 0) throw new Error(`${p}.durationMs doit être positif`);
    return { position: vec3(q.position, `${p}.position`), target: vec3(q.target, `${p}.target`), durationMs };
  });
};
const bool = (v: unknown, n: string) => {
  if (typeof v !== 'boolean') throw new Error(`${n} doit être vrai/faux`);
  return v;
};
const positive = (v: unknown, n: string) => {
  const x = num(v, n);
  if (x < 0) throw new Error(`${n} doit être positif`);
  return x;
};
// Scénario : accueil (intro, boucle d'attente, premier mode), modes, passages.
const cutIds = (v: unknown, n: string) => {
  if (v == null) return [];
  if (!Array.isArray(v) || v.length > 8) throw new Error(`${n} doit être une liste`);
  return v.map((x, i) => str(x, `${n}[${i}]`, /^[\w-]{1,40}$/));
};
const waypoints = (v: unknown, n: string) => {
  const w = v ?? [];
  if (!Array.isArray(w) || w.length > 64) throw new Error(`${n} : liste de 64 points au plus`);
  return w.map((p, i) => vec3(p, `${n}[${i}]`));
};
const lookOf = (v: unknown, n: string) => (v == null ? null : vec3(v, n));
/** Pastilles de la timeline d'une zone : œuvre, place sur le parcours (0–1). */
const markers = (v: unknown, n: string) => {
  if (!Array.isArray(v) || v.length > 64) throw new Error(`${n} : 64 pastilles au plus`);
  return v.map((x, i) => {
    const r = (x ?? {}) as Record<string, unknown>;
    const m = `${n}[${i}]`;
    return {
      id: str(r.id, `${m}.id`, /^[\w-]{1,40}$/),
      work: Math.max(0, Math.floor(num(r.work, `${m}.work`))),
      t: Math.min(Math.max(num(r.t, `${m}.t`), 0), 1),
    };
  });
};
/** Zones du parcours animé : nom, image, plans, pastilles. */
const zones = (v: unknown, n: string) => {
  if (!Array.isArray(v) || v.length > 24) throw new Error(`${n} : 24 zones au plus`);
  const seen = new Set<string>();
  return v.map((x, i) => {
    const q = (x ?? {}) as Record<string, unknown>;
    const p = `${n}[${i}]`;
    const id = str(q.id, `${p}.id`, /^[\w-]{1,40}$/);
    if (seen.has(id)) throw new Error(`${p}.id en double`);
    seen.add(id);
    const name = str(q.name ?? '', `${p}.name`);
    if (name.length > 80) throw new Error(`${p}.name : 80 caractères au plus`);
    return { id, name, image: str(q.image ?? '', `${p}.image`), shots: shots(q.shots ?? [], `${p}.shots`), markers: markers(q.markers ?? [], `${p}.markers`) };
  });
};
/** Plans animés (boucle d'attente, parcours animé). */
const shots = (v: unknown, n: string) => {
  if (!Array.isArray(v)) throw new Error(`${n} doit être une liste`);
  if (v.length > 32) throw new Error(`${n} : 32 plans au plus`);
  const seen = new Set<string>();
  return v.map((x, i) => {
    const q = (x ?? {}) as Record<string, unknown>;
    const p = `${n}[${i}]`;
    const id = str(q.id, `${p}.id`, /^[\w-]{1,40}$/);
    if (seen.has(id)) throw new Error(`${p}.id en double`);
    seen.add(id);
    const pts = q.points ?? [];
    if (!Array.isArray(pts) || pts.length > 64) throw new Error(`${p}.points : 64 points au plus`);
    const ease = q.ease;
    if (!Array.isArray(ease) || ease.length !== 4) throw new Error(`${p}.ease doit être [x1, y1, x2, y2]`);
    return {
      id,
      name: str(q.name ?? '', `${p}.name`),
      points: pts.map((pt, j) => {
        const r = (pt ?? {}) as Record<string, unknown>;
        return { position: vec3(r.position, `${p}.points[${j}].position`), target: vec3(r.target, `${p}.points[${j}].target`) };
      }),
      durationMs: positive(q.durationMs, `${p}.durationMs`),
      ease: ease.map((e, k) => Math.min(Math.max(num(e, `${p}.ease[${k}]`), 0), 1)),
      enter: str(q.enter ?? 'cut', `${p}.enter`, /^(cut|blend)$/),
      closed: bool(q.closed ?? false, `${p}.closed`),
      cut: cutIds(q.cut, `${p}.cut`),
      ownCut: bool(q.ownCut ?? false, `${p}.ownCut`),
    };
  });
};
/** Fondu de chaque forme sur un trajet : { id: part du trajet (0,01–0,5) }. */
const fades = (v: unknown, n: string) => {
  if (v == null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) throw new Error(`${n} doit être un objet`);
  const entries = Object.entries(v as Record<string, unknown>);
  if (entries.length > 16) throw new Error(`${n} : 16 formes au plus`);
  return Object.fromEntries(
    entries.map(([k, x]) => {
      str(k, `${n} (clé)`, /^[\w-]{1,40}$/);
      return [k, Math.min(Math.max(num(x, `${n}.${k}`), 0.01), 0.5)];
    }),
  );
};
const passage = (v: unknown, n: string) => {
  const q = (v ?? {}) as Record<string, unknown>;
  return {
    kind: str(q.kind ?? 'direct', `${n}.kind`, /^(direct|path)$/),
    durationMs: positive(q.durationMs ?? 4000, `${n}.durationMs`),
    waypoints: waypoints(q.waypoints, `${n}.waypoints`),
    look: lookOf(q.look, `${n}.look`),
    cut: cutIds(q.cut, `${n}.cut`),
    cutFade: fades(q.cutFade, `${n}.cutFade`),
  };
};
/** Plage [début, fin] (0–1), remise dans l'ordre. */
const range = (r: unknown, m: string): [number, number] => {
  if (!Array.isArray(r) || r.length !== 2) throw new Error(`${m} doit être [début, fin]`);
  const a = Math.min(Math.max(num(r[0], `${m}[0]`), 0), 1);
  const b = Math.min(Math.max(num(r[1], `${m}[1]`), 0), 1);
  return [Math.min(a, b), Math.max(a, b)];
};
/** Plages par forme de découpe (id → [début, fin]). */
const ranges = (v: unknown, m: string) => {
  if (v == null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) throw new Error(`${m} doit être un objet`);
  const entries = Object.entries(v as Record<string, unknown>);
  if (entries.length > 32) throw new Error(`${m} : 32 formes au plus`);
  return Object.fromEntries(entries.map(([k, r]) => [str(k, `${m} (clé)`, /^[\w-]{1,40}$/), range(r, `${m}.${k}`)]));
};
OBJECT_KEYS.scenario = {
  intro: (v, n) => {
    const q = (v ?? {}) as Record<string, unknown>;
    return {
      enabled: bool(q.enabled, `${n}.enabled`),
      style: str(q.style, `${n}.style`, /^(sky|points)$/),
      durationMs: positive(q.durationMs, `${n}.durationMs`),
      startHeightAboveGround: num(q.startHeightAboveGround, `${n}.startHeightAboveGround`),
      startDistance: positive(q.startDistance, `${n}.startDistance`),
      sweepDeg: num(q.sweepDeg, `${n}.sweepDeg`),
      waypoints: waypoints(q.waypoints, `${n}.waypoints`),
      look: lookOf(q.look, `${n}.look`),
      cut: cutIds(q.cut, `${n}.cut`),
      interruptible: bool(q.interruptible ?? false, `${n}.interruptible`),
      endAtNext: bool(q.endAtNext ?? true, `${n}.endAtNext`),
    };
  },
  loop: (v, n) => {
    const q = (v ?? {}) as Record<string, unknown>;
    return { enabled: bool(q.enabled, `${n}.enabled`), shots: shots(q.shots ?? [], `${n}.shots`), cut: cutIds(q.cut ?? [], `${n}.cut`) };
  },
  motion: (v, n) => {
    const q = (v ?? {}) as Record<string, unknown>;
    return {
      enabled: bool(q.enabled ?? false, `${n}.enabled`),
      // Zones (ancien format : plans et pastilles à la racine → une zone « Parcours »).
      zones: zones(
        Array.isArray(q.zones) && q.zones.length ? q.zones : (Array.isArray(q.shots) && q.shots.length) || (Array.isArray(q.markers) && q.markers.length) ? [{ id: 'z-parcours', name: 'Parcours', image: '', shots: q.shots, markers: q.markers }] : [],
        `${n}.zones`,
      ),
      repeat: bool(q.repeat ?? true, `${n}.repeat`),
      cut: cutIds(q.cut ?? [], `${n}.cut`),
      interruptible: bool(q.interruptible ?? true, `${n}.interruptible`),
      resumeMs: Math.min(positive(q.resumeMs ?? 4000, `${n}.resumeMs`), 120000),
      timeline: bool(q.timeline ?? true, `${n}.timeline`),
      captionMs: Math.min(Math.max(num(q.captionMs ?? 3000, `${n}.captionMs`), 0), 30000),
      dof: bool(q.dof ?? false, `${n}.dof`),
      transition: (() => {
        const t = (q.transition ?? {}) as Record<string, unknown>;
        return { durationMs: positive(t.durationMs ?? 3000, `${n}.transition.durationMs`) };
      })(),
    };
  },
  firstMode: (v, n) => str(v, n, /^(orbit|tour|motion|map)$/),
  // Mode carte : rotation automatique, zoom, inclinaison, clic.
  map: (v, n) => {
    const q = (v ?? {}) as Record<string, unknown>;
    const a = (q.autoRotate ?? {}) as Record<string, unknown>;
    const zoomMin = within(q.zoomMin ?? 1, `${n}.zoomMin`, 0.2, 10);
    const zoomMax = within(q.zoomMax ?? 14, `${n}.zoomMax`, 1, 60);
    if (zoomMax < zoomMin) throw new Error(`${n} : zoom max inférieur au zoom min`);
    return {
      autoRotate: { enabled: bool(a.enabled ?? true, `${n}.autoRotate.enabled`), afterMs: within(a.afterMs ?? 6000, `${n}.autoRotate.afterMs`, 500, 300000), speed: within(a.speed ?? 4, `${n}.autoRotate.speed`, 0.2, 60) },
      zoomMin,
      zoomMax,
      minElevationDeg: within(q.minElevationDeg ?? 25, `${n}.minElevationDeg`, 0, 89),
      clickMove: bool(q.clickMove ?? true, `${n}.clickMove`),
    };
  },
  // Déplacement au sol : hauteur des yeux, vitesse, point de départ (facultatif).
  walk: (v, n) => {
    const q = (v ?? {}) as Record<string, unknown>;
    const s = q.start as Record<string, unknown> | null | undefined;
    return {
      enabled: bool(q.enabled ?? true, `${n}.enabled`),
      eyeHeight: Math.min(Math.max(num(q.eyeHeight ?? 1.6, `${n}.eyeHeight`), 0.3), 5),
      speed: Math.min(Math.max(num(q.speed ?? 1.4, `${n}.speed`), 0.2), 10),
      start: s ? { position: vec3(s.position, `${n}.start.position`), ...(s.look ? { look: vec3(s.look, `${n}.start.look`) } : {}) } : null,
      ...(() => {
        const ids = (v: unknown, at: string) => {
          if (v == null) return undefined;
          if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new Error(`${at} : liste d'identifiants attendue`);
          return [...new Set(v as string[])];
        };
        const out: Record<string, unknown> = {};
        const g = ids(q.groundShow, `${n}.groundShow`);
        const a = ids(q.aerialHide, `${n}.aerialHide`);
        if (g) out.groundShow = g;
        if (a?.length) out.aerialHide = a;
        if (q.lookSpeed != null) out.lookSpeed = Math.min(Math.max(num(q.lookSpeed, `${n}.lookSpeed`), 0.25), 5);
        if (q.turnSpeed != null) out.turnSpeed = Math.min(Math.max(num(q.turnSpeed, `${n}.turnSpeed`), 0), 10);
        // Descente au sol, remontée : durée, courbe, orientation (et arrivée de la remontée).
        const tr = (x: unknown, at: string, exit: boolean) => {
          const t = (x ?? {}) as Record<string, unknown>;
          const d = num(t.durationMs, `${at}.durationMs`);
          if (d < 200 || d > 15000) throw new Error(`${at}.durationMs : de 0,2 à 15 s`);
          const o: Record<string, unknown> = { durationMs: Math.round(d) };
          if (t.ease != null) o.ease = str(t.ease, `${at}.ease`, /^(inOut|out|in|linear)$/);
          if (t.turn != null) {
            const r = t.turn;
            if (!Array.isArray(r) || r.length !== 2 || r.some((x) => typeof x !== 'number' || x < 0 || x > 1) || r[0] > r[1]) throw new Error(`${at}.turn : plage de 0 à 1 attendue`);
            o.turn = r;
          }
          if (exit && t.arrival != null) o.arrival = str(t.arrival, `${at}.arrival`, /^(home|here)$/);
          return o;
        };
        if (q.enter != null) out.enter = tr(q.enter, `${n}.enter`, false);
        if (q.reveal != null) {
          const r = q.reveal as Record<string, unknown>;
          if (typeof r !== 'object') throw new Error(`${n}.reveal : objet attendu`);
          const o: Record<string, unknown> = {};
          const lim = (k: string, a: number, b: number) => {
            if (r[k] == null) return;
            const x = num(r[k], `${n}.reveal.${k}`);
            if (x < a || x > b) throw new Error(`${n}.reveal.${k} : de ${a} à ${b}`);
            o[k] = x;
          };
          if (r.enabled != null) o.enabled = bool(r.enabled, `${n}.reveal.enabled`);
          lim('durationMs', 300, 15000);
          lim('range', 5, 500);
          lim('ahead', 0, 50);
          lim('noise', 0, 30);
          lim('noiseSize', 0.5, 100);
          lim('small', 0, 1);
          lim('delay', 0, 0.9);
          lim('edge', 0.1, 30);
          if (r.color !== undefined) o.color = r.color === null ? null : str(r.color, `${n}.reveal.color`, /^#[0-9a-f]{6}$/i);
          if (r.clouds != null) {
            if (!Array.isArray(r.clouds)) throw new Error(`${n}.reveal.clouds : liste attendue`);
            const ids = [...new Set(r.clouds.map((x, i) => str(x, `${n}.reveal.clouds[${i}]`, /^[a-z0-9][a-z0-9_-]{0,63}$/i)))];
            if (ids.length > 4) throw new Error(`${n}.reveal.clouds : 4 nuages au plus`);
            o.clouds = ids;
          }
          out.reveal = o;
        }
        if (q.exit != null) out.exit = tr(q.exit, `${n}.exit`, true);
        if (q.ease != null) {
          const e = q.ease;
          if (!Array.isArray(e) || e.length !== 4 || e.some((x) => typeof x !== 'number' || !Number.isFinite(x))) throw new Error(`${n}.ease : 4 nombres attendus`);
          out.ease = e.map((x, i) => (i % 2 === 0 ? Math.min(Math.max(x, 0), 1) : Math.min(Math.max(x, -1), 2)));
        }
        return out;
      })(),
    };
  },
  orbit: (v, n) => {
    const q = (v ?? {}) as Record<string, unknown>;
    const st = (q.start ?? {}) as Record<string, unknown>;
    const idle = (q.idle ?? {}) as Record<string, unknown>;
    const minDistance = positive(q.minDistance, `${n}.minDistance`);
    const maxDistance = positive(q.maxDistance, `${n}.maxDistance`);
    if (maxDistance < minDistance) throw new Error(`${n} : distance max inférieure à la distance min`);
    return {
      start: {
        distance: positive(st.distance, `${n}.start.distance`),
        azimuthDeg: num(st.azimuthDeg, `${n}.start.azimuthDeg`),
        elevationDeg: num(st.elevationDeg, `${n}.start.elevationDeg`),
      },
      minDistance,
      maxDistance,
      dampingFactor: positive(q.dampingFactor, `${n}.dampingFactor`),
      groundMargin: num(q.groundMargin, `${n}.groundMargin`),
      autoRotateSpeed: num(q.autoRotateSpeed, `${n}.autoRotateSpeed`),
      idle: { action: str(idle.action, `${n}.idle.action`, /^(none|rotate|loop)$/), afterMs: positive(idle.afterMs, `${n}.idle.afterMs`) },
      cut: cutIds(q.cut, `${n}.cut`),
      ...(() => {
        const c = q.clickMove as Record<string, unknown> | undefined;
        if (c == null) return {};
        if (typeof c.enabled !== 'boolean') throw new Error(`${n}.clickMove.enabled doit être vrai/faux`);
        return {
          clickMove: {
            enabled: c.enabled,
            durationMs: within(c.durationMs, `${n}.clickMove.durationMs`, 100, 10000),
            ease: str(c.ease, `${n}.clickMove.ease`, /^(linear|in|out|inOut)$/),
            ...(c.arrow === false ? { arrow: false } : {}),
          },
        };
      })(),
    };
  },
  tour: (v, n) => {
    const q = (v ?? {}) as Record<string, unknown>;
    return {
      startWork: Math.max(0, Math.floor(num(q.startWork ?? 0, `${n}.startWork`))),
      workCut: cutIds(q.workCut, `${n}.workCut`),
      transitCut: cutIds(q.transitCut, `${n}.transitCut`),
      transitFade: fades(q.transitFade, `${n}.transitFade`),
    };
  },
  transitions: (v, n) => {
    const q = (v ?? {}) as Record<string, unknown>;
    const IDS = ['orbit>tour', 'tour>orbit', 'orbit>motion', 'motion>orbit', 'motion>tour', 'tour>motion'];
    for (const k of Object.keys(q)) if (!IDS.includes(k)) throw new Error(`${n} : transition inconnue ${k}`);
    return Object.fromEntries(
      IDS.map((id) => {
        const t = (q[id] ?? {}) as Record<string, unknown>;
        const m = `${n}.${id}`;
        const turn = t.turn == null ? [0, 1] : range(t.turn, `${m}.turn`);
        const dur = t.durationMs == null ? {} : { durationMs: Math.min(positive(t.durationMs, `${m}.durationMs`), 60000) };
        return [id, { ...dur, outRange: ranges(t.outRange, `${m}.outRange`), inRange: ranges(t.inRange, `${m}.inRange`), turn }];
      }),
    );
  },
  passages: (v, n) => {
    const q = (v ?? {}) as Record<string, unknown>;
    return { 'orbit>tour': passage(q['orbit>tour'], `${n}.orbit>tour`), 'tour>orbit': passage(q['tour>orbit'], `${n}.tour>orbit`) };
  },
  blend: (v, n) => {
    const q = (v ?? {}) as Record<string, unknown>;
    return { durationMs: positive(q.durationMs, `${n}.durationMs`), cut: cutIds(q.cut, `${n}.cut`), cutFade: fades(q.cutFade, `${n}.cutFade`) };
  },
};

// Découpes : formes nommées et découpe de chaque moment.
const CUT_MOMENTS = ['work', 'transit'] as const;
OBJECT_KEYS.post = {
  toneMapping: (v, n) => str(v, n, /^(none|aces|agx|neutral|reinhard)$/),
  quality: (v, n) => str(v, n, /^(auto|high|low)$/),
};

OBJECT_KEYS.cutaway = {
  presets: (v, n) => {
    if (!Array.isArray(v)) throw new Error(`${n} doit être une liste`);
    if (v.length > 32) throw new Error(`${n} : 32 découpes au plus`);
    const ids = new Set<string>();
    return v.map((x, i) => {
      const q = (x ?? {}) as Record<string, unknown>;
      const p = `${n}[${i}]`;
      const id = str(q.id, `${p}.id`, /^[\w-]{1,40}$/);
      if (ids.has(id)) throw new Error(`${p}.id en double : ${id}`);
      ids.add(id);
      return {
        id,
        name: str(q.name ?? '', `${p}.name`),
        kind: str(q.kind, `${p}.kind`, /^(cylinder|sphere)$/),
        radius: positive(q.radius, `${p}.radius`),
        feather: positive(q.feather, `${p}.feather`),
        fadeStartDistance: positive(q.fadeStartDistance, `${p}.fadeStartDistance`),
        fadeEndDistance: positive(q.fadeEndDistance, `${p}.fadeEndDistance`),
        cameraRadius: positive(q.cameraRadius, `${p}.cameraRadius`),
      };
    });
  },
  use: (v, n) => {
    const m = (v ?? {}) as Record<string, unknown>;
    return Object.fromEntries(CUT_MOMENTS.map((k) => [k, str(m[k] ?? '', `${n}.${k}`, /^[\w-]{0,40}$/)]));
  },
};

// Écran de démarrage.
OBJECT_KEYS.start = {
  enabled: bool,
  title: (v, n) => str(v, n),
  description: (v, n) => str(v, n),
  image: (v, n) => str(v, n),
  button: (v, n) => str(v, n),
};

// Design de l'interface : styles (couleurs, arrondis), composants, éléments.
const DESIGN_ID = /^[\w-]{1,40}$/;
const idList = <T>(v: unknown, n: string, max: number, item: (x: Record<string, unknown>, p: string) => T) => {
  if (!Array.isArray(v) || v.length > max) throw new Error(`${n} : liste de ${max} au plus`);
  const seen = new Set<string>();
  return v.map((x, i) => {
    const q = (x ?? {}) as Record<string, unknown>;
    const p = `${n}[${i}]`;
    const id = str(q.id, `${p}.id`, DESIGN_ID);
    if (seen.has(id)) throw new Error(`${p}.id en double : ${id}`);
    seen.add(id);
    return { id, name: str(q.name ?? '', `${p}.name`), ...item(q, p) };
  });
};
const idMap = <T>(v: unknown, n: string, max: number, item: (x: Record<string, unknown>, p: string) => T) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${n} doit être un objet`);
  const entries = Object.entries(v as Record<string, unknown>);
  if (entries.length > max) throw new Error(`${n} : ${max} au plus`);
  return Object.fromEntries(entries.map(([k, x]) => [str(k, `${n} (clé)`, DESIGN_ID), item((x ?? {}) as Record<string, unknown>, `${n}.${k}`)]));
};
const refId = (v: unknown, n: string) => str(v ?? '', n, /^[\w-]{0,40}$/);
OBJECT_KEYS.design = {
  mapBar: (v, n) => bool(v, n),
  colors: (v, n) => idList(v, n, 32, (q, p) => ({ value: str(q.value, `${p}.value`, /^#[0-9a-f]{6}$/i) })),
  radii: (v, n) => idList(v, n, 32, (q, p) => ({ value: Math.min(positive(q.value, `${p}.value`), 999) })),
  fonts: (v, n) =>
    idList(v, n, 16, (q, p) => ({
      family: str(q.family, `${p}.family`, /^[\w À-ÿ-]{1,60}$/),
      // Fichier du site (media du projet) ou adresse https ; '' : police fournie avec l'application.
      src: str(q.src ?? '', `${p}.src`, /^((\/|https:\/\/)[\w\-./%:]{1,300})?$/),
    })),
  font: (v, n) => refId(v, n),
  components: (v, n) =>
    idMap(v, n, 64, (q, p) => ({
      name: str(q.name ?? '', `${p}.name`),
      kind: str(q.kind, `${p}.kind`, /^(button|panel|thumb|text|point)$/),
      bg: refId(q.bg, `${p}.bg`),
      fg: refId(q.fg, `${p}.fg`),
      radius: refId(q.radius, `${p}.radius`),
      ...(q.font ? { font: refId(q.font, `${p}.font`) } : {}),
    })),
  icons: (v, n) =>
    idList(v, n, 64, (q, p) => {
      const svg = str(q.svg, `${p}.svg`);
      if (svg.length > 20000 || !/^\s*<svg[\s>]/i.test(svg) || /<script|<foreignObject|<iframe|\son\w+\s*=/i.test(svg)) throw new Error(`${p}.svg : SVG invalide`);
      return { svg };
    }),
  bars: (v, n) => {
    const q = (v ?? {}) as Record<string, unknown>;
    // Actions, boutons créés, pièces (titre, fiche, éléments de la carte…), frise.
    const list = (v: unknown, m: string) => {
      if (v == null) return [];
      if (!Array.isArray(v) || v.length > 8) throw new Error(`${m} : 8 boutons au plus`);
      return v.map((a, i) => str(a, `${m}[${i}]`, ACT));
    };
    const cellList = (v: unknown, m: string) => {
      if (!Array.isArray(v) || v.length < 1 || v.length > 8) throw new Error(`${m} : 1 à 8 compartiments`);
      return v.map((c, i) => {
        const cc = (c ?? {}) as Record<string, unknown>;
        return {
          items: list(cc.items, `${m}[${i}].items`),
          align: str(cc.align, `${m}[${i}].align`, /^(start|center|end)$/),
          ...(cc.v != null ? { v: str(cc.v, `${m}[${i}].v`, /^(bottom|middle|top)$/) } : {}),
          ...(cc.row != null ? { row: [2, 3, 4].includes(cc.row as number) ? (cc.row as number) : (() => { throw new Error(`${m}[${i}].row : 2 à 4 ou absent`); })() } : {}),
          ...(cc.dir === 'column' ? { dir: 'column' } : {}),
        };
      });
    };
    const bar = (x: unknown, m: string) => {
      const b = (x ?? {}) as Record<string, unknown>;
      return {
        left: list(b.left, `${m}.left`),
        center: list(b.center, `${m}.center`),
        right: list(b.right, `${m}.right`),
        free: list(b.free, `${m}.free`),
        corner: b.corner == null ? null : str(b.corner, `${m}.corner`, ACT),
        top: b.top == null ? null : str(b.top, `${m}.top`, ACT),
        ...(b.cells != null ? { cells: cellList(b.cells, `${m}.cells`) } : {}),
        ...(b.cellsMobile != null ? { cellsMobile: cellList(b.cellsMobile, `${m}.cellsMobile`) } : {}),
        ...(b.topCells != null ? { topCells: Array.isArray(b.topCells) && b.topCells.length === 0 ? [] : cellList(b.topCells, `${m}.topCells`) } : {}),
        ...(b.topCellsMobile != null ? { topCellsMobile: cellList(b.topCellsMobile, `${m}.topCellsMobile`) } : {}),
        ...(b.pieces === true ? { pieces: true } : {}),
        ...(b.layout != null ? { layout: layoutOf(b.layout, `${m}.layout`) } : {}),
        ...(b.zone != null
          ? {
              zone: (() => {
                const z = (b.zone ?? {}) as Record<string, unknown>;
                if (typeof z.w !== 'number' || !Number.isFinite(z.w) || z.w < 30 || z.w > 100) throw new Error(`${m}.zone.w : largeur de 30 à 100 %`);
                return { w: Math.round(z.w), x: str(z.x, `${m}.zone.x`, /^(start|center|end)$/) };
              })(),
            }
          : {}),
      };
    };
    const SCREENS = ['exterior', 'walk', 'motion', 'tour', 'map', 'collection', 'about'];
    for (const k of Object.keys(q)) if (!SCREENS.includes(k)) throw new Error(`${n} : écran inconnu ${k}`);
    return Object.fromEntries(SCREENS.filter((k) => q[k] != null).map((k) => [k, bar(q[k], `${n}.${k}`)]));
  },
  panels: (v, n) => {
    const q = (v ?? {}) as Record<string, unknown>;
    const list = (x: unknown, m: string, re: RegExp) => {
      if (x == null) return [];
      if (!Array.isArray(x)) throw new Error(`${m} doit être une liste`);
      return [...new Set(x.map((y, i) => str(y, `${m}[${i}]`, re)))];
    };
    return { minimap: list(q.minimap, `${n}.minimap`, /^(tour|motion|exterior|walk)$/), strip: list(q.strip, `${n}.strip`, /^tour$/) };
  },
  minimap: (v, n) => {
    const q = (v ?? {}) as Record<string, unknown>;
    const range = (x: unknown, m: string, lo: number, hi: number) => {
      const y = num(x, m);
      if (y < lo || y > hi) throw new Error(`${m} : entre ${lo} et ${hi}`);
      return y;
    };
    const flag = (x: unknown, m: string) => {
      if (typeof x !== 'boolean') throw new Error(`${m} : vrai ou faux attendu`);
      return x;
    };
    return {
      ...(q.title != null ? { title: str(q.title, `${n}.title`, /^[^<>]{0,60}$/) } : {}),
      ...(q.expand != null ? { expand: flag(q.expand, `${n}.expand`) } : {}),
      ...(q.works != null ? { works: flag(q.works, `${n}.works`) } : {}),
      ...(q.invert != null ? { invert: flag(q.invert, `${n}.invert`) } : {}),
      ...(q.north != null ? { north: flag(q.north, `${n}.north`) } : {}),
      ...(q.rotate != null ? { rotate: flag(q.rotate, `${n}.rotate`) } : {}),
      ...(q.coords != null ? { coords: flag(q.coords, `${n}.coords`) } : {}),
      ...(q.coordsColor != null ? { coordsColor: str(q.coordsColor, `${n}.coordsColor`, /^#[0-9a-f]{6}$/i) } : {}),
      ...(q.zoom != null ? { zoom: range(q.zoom, `${n}.zoom`, 0.05, 1) } : {}),
      ...(q.camera != null
        ? (() => {
            const c = q.camera as Record<string, unknown>;
            const t = c.target;
            if (!Array.isArray(t) || t.length !== 3) throw new Error(`${n}.camera.target : 3 nombres attendus`);
            return {
              camera: {
                target: t.map((x, i) => range(x, `${n}.camera.target[${i}]`, -1e5, 1e5)),
                azimuth: range(c.azimuth, `${n}.camera.azimuth`, -720, 720),
                elevation: range(c.elevation, `${n}.camera.elevation`, 1, 90),
                width: range(c.width, `${n}.camera.width`, 1, 20000),
              },
            };
          })()
        : {}),
      ...(q.objects != null
        ? (() => {
            if (!Array.isArray(q.objects) || q.objects.length > 200) throw new Error(`${n}.objects : liste de 200 au plus`);
            return { objects: [...new Set(q.objects.map((x, i) => str(x, `${n}.objects[${i}]`, /^[\w-]{1,80}$/)))] };
          })()
        : {}),
      ...(q.image != null && q.image !== '' ? { image: str(q.image, `${n}.image`, /^\/projects\/[\w-]{1,80}\/media\/[\w-]{1,80}\.(webp|jpe?g|png)$/) } : {}),
      ...(q.matrix != null
        ? (() => {
            if (!Array.isArray(q.matrix) || q.matrix.length !== 16) throw new Error(`${n}.matrix : 16 nombres attendus`);
            return { matrix: q.matrix.map((x, i) => range(x, `${n}.matrix[${i}]`, -1e6, 1e6)) };
          })()
        : {}),
    };
  },
  buttons: (v, n) =>
    idList(v, n, 32, (q, p) => {
      const t = (q.target ?? {}) as Record<string, unknown>;
      const kind = str(t.kind, `${p}.target.kind`, /^(tour|motion|map|collection|exit|about|pause|work|sheet|url)$/);
      const url = t.url == null || t.url === '' ? '' : str(t.url, `${p}.target.url`, /^(https?:\/\/|mailto:|tel:|\/)[^\s"'<>]{0,500}$/i);
      return {
        label: str(q.label ?? '', `${p}.label`),
        shape: str(q.shape ?? 'pill', `${p}.shape`, /^(pill|round)$/),
        target: {
          kind,
          ...(t.work != null ? { work: Math.max(0, Math.floor(num(t.work, `${p}.target.work`))) } : {}),
          ...(url ? { url } : {}),
          ...(t.newTab != null ? { newTab: bool(t.newTab, `${p}.target.newTab`) } : {}),
        },
      };
    }),
  elements: (v, n) =>
    idMap(v, n, 64, (q, p) => {
      const off = (x: unknown, m: string): [number, number] | undefined => {
        if (x == null) return undefined;
        if (!Array.isArray(x) || x.length !== 2) throw new Error(`${m} doit être [x, y]`);
        return [Math.max(-4000, Math.min(4000, Math.round(num(x[0], `${m}[0]`)))), Math.max(-4000, Math.min(4000, Math.round(num(x[1], `${m}[1]`))))];
      };
      const o = (q.offset ?? null) as Record<string, unknown> | null;
      const desktop = o ? off(o.desktop, `${p}.offset.desktop`) : undefined;
      const mobile = o ? off(o.mobile, `${p}.offset.mobile`) : undefined;
      let icon: string | undefined;
      if (q.icon != null && q.icon !== '') {
        icon = str(q.icon, `${p}.icon`);
        // SVG seul, sans script ni gestionnaire d'évènement (le site l'insère tel quel, nettoyé).
        if (icon.length > 20000 || !/^\s*<svg[\s>]/i.test(icon) || /<script|<foreignObject|<iframe|\son\w+\s*=/i.test(icon)) throw new Error(`${p}.icon : SVG invalide`);
      }
      // Bouton « Au sol » : icône du bonhomme attrapé, textes de la bulle d'aide.
      let grabIcon: string | undefined;
      if (q.grabIcon != null && q.grabIcon !== '') {
        grabIcon = str(q.grabIcon, `${p}.grabIcon`);
        if (grabIcon.length > 20000 || !/^\s*<svg[\s>]/i.test(grabIcon) || /<script|<foreignObject|<iframe|\son\w+\s*=/i.test(grabIcon)) throw new Error(`${p}.grabIcon : SVG invalide`);
      }
      const short = (x: unknown, m: string) => (x == null || x === '' ? undefined : str(x, m).slice(0, 200));
      const bubbleTitle = short(q.bubbleTitle, `${p}.bubbleTitle`);
      const bubbleHint = short(q.bubbleHint, `${p}.bubbleHint`);
      return {
        ...(grabIcon ? { grabIcon } : {}),
        ...(bubbleTitle ? { bubbleTitle } : {}),
        ...(bubbleHint ? { bubbleHint } : {}),
        ...(q.bubbleBorder === false ? { bubbleBorder: false } : {}),
        ...(q.arrowSize != null ? { arrowSize: within(q.arrowSize, `${p}.arrowSize`, 8, 200) } : {}),
        ...(q.arrowOutline != null ? { arrowOutline: within(q.arrowOutline, `${p}.arrowOutline`, 0, 20) } : {}),
        ...(q.component != null ? { component: refId(q.component, `${p}.component`) } : {}),
        ...(q.label != null ? { label: str(q.label, `${p}.label`) } : {}),
        ...(icon ? { icon } : {}),
        ...(desktop || mobile ? { offset: { ...(desktop ? { desktop } : {}), ...(mobile ? { mobile } : {}) } } : {}),
        ...(() => {
          const sh = (q.shape ?? null) as Record<string, unknown> | null;
          if (!sh) return {};
          const one = (x: unknown, m: string) => (x == null ? undefined : str(x, m, /^(pill|text|round)$/));
          const d = one(sh.desktop, `${p}.shape.desktop`);
          const mo = one(sh.mobile, `${p}.shape.mobile`);
          return d || mo ? { shape: { ...(d ? { desktop: d } : {}), ...(mo ? { mobile: mo } : {}) } } : {};
        })(),
        // Bouton carte : forme par écran (mini-carte comprise).
        ...(() => {
          const by = (q.shapeBy ?? null) as Record<string, Record<string, unknown> | null> | null;
          if (!by) return {};
          const out: Record<string, Record<string, string>> = {};
          for (const [sc, sh] of Object.entries(by)) {
            if (!/^(exterior|walk|motion|tour|map|collection|about)$/.test(sc)) throw new Error(`${p}.shapeBy : écran inconnu ${sc}`);
            if (!sh) continue;
            const one = (x: unknown, m: string) => (x == null ? undefined : str(x, m, /^(pill|text|round|minimap)$/));
            const d = one(sh.desktop, `${p}.shapeBy.${sc}.desktop`);
            const mo = one(sh.mobile, `${p}.shapeBy.${sc}.mobile`);
            if (d || mo) out[sc] = { ...(d ? { desktop: d } : {}), ...(mo ? { mobile: mo } : {}) };
          }
          return Object.keys(out).length ? { shapeBy: out } : {};
        })(),
        ...(() => {
          const ps = (q.pos ?? null) as Record<string, unknown> | null;
          if (!ps) return {};
          const pt = (x: unknown, m: string): [number, number] | undefined => {
            if (x == null) return undefined;
            if (!Array.isArray(x) || x.length !== 2) throw new Error(`${m} doit être [x, y] (%)`);
            return [Math.min(Math.max(num(x[0], `${m}[0]`), 0), 100), Math.min(Math.max(num(x[1], `${m}[1]`), 0), 100)];
          };
          const d = pt(ps.desktop, `${p}.pos.desktop`);
          const mo = pt(ps.mobile, `${p}.pos.mobile`);
          return d || mo ? { pos: { ...(d ? { desktop: d } : {}), ...(mo ? { mobile: mo } : {}) } } : {};
        })(),
      };
    }),
};

export type Patch = Record<string, Record<string, unknown>>;

type Check = (v: unknown, name: string) => unknown;
const RULES: [Record<string, readonly string[]>, Check][] = [
  ...Object.entries(OBJECT_KEYS).flatMap(([section, checks]) =>
    Object.entries(checks).map(([key, check]): [Record<string, readonly string[]>, Check] => [{ [section]: [key] }, check]),
  ),
  [NUMBER_KEYS, (v, n) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${n} doit être un nombre`);
    return v;
  }],
  [BOOL_KEYS, (v, n) => {
    if (typeof v !== 'boolean') throw new Error(`${n} doit être vrai/faux`);
    return v;
  }],
  [COLOR_KEYS, (v, n) => {
    if (typeof v !== 'string' || !/^#[0-9a-f]{6}$/i.test(v)) throw new Error(`${n} doit être #rrggbb`);
    return v;
  }],
];

/** Ne garde que les clés autorisées, avec des valeurs valides. */
/** Sections ajoutées après coup : créées à la première publication si content.json ne les a pas. */
export const OPTIONAL_SECTIONS: readonly string[] = ['lens', 'post'];

/**
 * Fusionne des réglages validés dans content.json (sur place). Seules les sections déjà
 * présentes, ou ajoutées après coup (OPTIONAL_SECTIONS), sont acceptées : la structure
 * de la scène reste hors d'atteinte. Ici plutôt que dans la route : rechargé à chaque requête.
 */
export function applyPatch(content: Record<string, unknown>, patch: Patch, strict = true) {
  for (const [section, values] of Object.entries(patch)) {
    if (strict && !(section in content) && !OPTIONAL_SECTIONS.includes(section)) throw new Error(`Section hors contenu : ${section}`);
    content[section] = { ...(content[section] as object | undefined), ...values };
  }
  return content;
}

export function sanitize(body: unknown): Patch {
  if (!body || typeof body !== 'object') throw new Error('Corps JSON attendu');
  const src = body as Patch;
  // Une section ou une clé inconnue est une erreur visible dans Puck, jamais ignorée en silence.
  for (const [section, values] of Object.entries(src)) {
    for (const key of Object.keys(values ?? {})) {
      if (!RULES.some(([keys]) => keys[section]?.includes(key))) throw new Error(`Réglage inconnu : ${section}.${key}`);
    }
  }
  const out: Patch = {};
  for (const [keys, check] of RULES) {
    for (const [section, list] of Object.entries(keys)) {
      for (const key of list) {
        const v = src[section]?.[key];
        if (v !== undefined) (out[section] ??= {})[key] = check(v, `${section}.${key}`);
      }
    }
  }
  return out;
}
