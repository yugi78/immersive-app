import { createUsePuck, useGetPuck } from '@puckeditor/core';
import { useEffect, useRef, useState } from 'react';
import { isSplat } from '../viewer/config/scene-model';
import type { ContentBlock, TourHotspot, Vec3 } from '../viewer/config/types';
import { newWorkId } from '../viewer/tour/slug';
import { useViewer } from './bridge';
import { Icon } from './icons';
import { activeProject } from './project';
import { useStructure } from './structureStore';

/**
 * Assistant du back-office (administration complète, en local).
 *
 * Le modèle de langage (Gemini ou Mistral, via le serveur de dev) lit le projet avec des outils de
 * LECTURE, puis PROPOSE des actions avec des outils d'écriture. Rien n'est modifié avant
 * ta validation : chaque action proposée est vérifiée et décrite par l'application elle-même
 * (pas par le modèle), puis appliquée d'un coup sur le brouillon, comme une modification à la
 * main (« Annuler » la défait, rien n'est publié). Chaque demande est notée dans le journal
 * (projects/<projet>/assistant/journal.jsonl) pour repérer ses erreurs.
 */

const usePuck = createUsePuck();

type Item = {
  id: string;
  externalId?: string;
  infos?: { title: string; author: string; thumbnail: string };
  parcours?: { focus: Vec3; cameraPoints: Vec3[]; bounds: unknown; occluders?: string[]; zoomOutExit?: boolean };
  hotspots?: TourHotspot[];
  blocks?: ContentBlock[];
  contentRest?: unknown;
};

/** Action proposée, déjà vérifiée (identifiants résolus). */
type Action =
  | { type: 'edit'; work: string; title?: string; author?: string; description?: string }
  | { type: 'occluders'; works: string[]; objects: string[] | null }
  | { type: 'points'; work: string; count: number }
  | { type: 'create'; title: string; author: string; description?: string }
  | { type: 'delete'; works: string[] };

type Msg = { role: 'system' | 'user' | 'assistant' | 'tool'; content: unknown; tool_calls?: ToolCall[]; tool_call_id?: string; name?: string };
type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } };

const fn = (name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
});
const WORK = { type: 'string', description: 'Identifiant de l’œuvre (champ id de lister_oeuvres)' };

const TOOLS = [
  fn('lister_oeuvres', 'Liste les œuvres du projet : id, numéro, titre, auteur, nombre de points, objets qui masquent son point, début de son texte.'),
  fn('lire_oeuvre', 'Détail d’une œuvre : textes complets, points d’intérêt, réglages.', { oeuvre: WORK }, ['oeuvre']),
  fn('lister_objets', 'Liste les objets 3D de la scène (id, nom, type) : sert pour « Point masqué par ».'),
  fn('capturer_vue', 'Capture la vue 3D affichée dans l’aperçu (image jointe au message suivant), pour décrire ce qu’on y voit.'),
  fn('proposer_modification', 'Propose de changer le titre, l’auteur et/ou la description (texte principal) d’une œuvre.', {
    oeuvre: WORK,
    titre: { type: 'string' },
    auteur: { type: 'string' },
    description: { type: 'string', description: 'Texte principal de l’œuvre (remplace le premier paragraphe de texte). Paragraphes séparés par une ligne vide.' },
  }, ['oeuvre']),
  fn('proposer_masque_par', 'Propose de régler « Point masqué par » (objets qui cachent le point de l’œuvre).', {
    oeuvres: { type: 'array', items: { type: 'string' }, description: 'Identifiants des œuvres, ou ["toutes"]' },
    objets: { type: 'array', items: { type: 'string' }, description: 'Identifiants des objets (lister_objets) ; liste vide : jamais masqué' },
    defaut: { type: 'boolean', description: 'true : revenir au réglage par défaut (ignore objets)' },
  }, ['oeuvres']),
  fn('proposer_points', 'Propose de créer des points d’intérêt vierges (type texte) sur une œuvre, placés sur son point de focus.', {
    oeuvre: WORK,
    nombre: { type: 'integer', description: 'De 1 à 50' },
  }, ['oeuvre', 'nombre']),
  fn('proposer_creation', 'Propose de créer une nouvelle œuvre.', { titre: { type: 'string' }, auteur: { type: 'string' }, description: { type: 'string' } }, ['titre']),
  fn('proposer_suppression', 'Propose de supprimer des œuvres (irréversible après publication).', { oeuvres: { type: 'array', items: { type: 'string' } } }, ['oeuvres']),
];

const SYSTEM = `Tu es l'assistant du back-office d'une visite 3D interactive (projet « {PROJET} »). Tu aides à faire des modifications répétitives sur les œuvres.
Règles :
- Tu ne modifies rien toi-même : les outils « proposer_… » ajoutent une action à un plan que l'utilisateur relira et validera.
- Utilise d'abord les outils de lecture pour connaître les identifiants exacts. N'invente jamais d'œuvre, d'objet ni d'identifiant.
- Si la demande est ambiguë ou si une information n'existe pas dans le projet, ne propose rien et pose une question courte.
- Pour décrire ce qu'on voit, appelle capturer_vue, puis décris uniquement ce qui est visible, sans inventer de faits (date, technique) que l'image ne montre pas.
- Réponds toujours en français. Termine par un résumé court de ce que tu proposes, ou de ce qui te manque.`;

const plain = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const toHtml = (t: string) => t.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
const short = (t: string, n = 80) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

async function blobToDataUrl(b: Blob): Promise<string> {
  return new Promise((ok, ko) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.onerror = () => ko(r.error);
    r.readAsDataURL(b);
  });
}

type Line = { text: string; danger?: boolean };

export function AssistantPanel({ onClose }: { onClose: () => void }) {
  const getPuck = useGetPuck();
  const dispatch = usePuck((s) => s.dispatch);
  const { state } = useStructure();
  const viewer = useViewer();
  const [status, setStatus] = useState<{ configured: boolean; provider: string; model: string; keyName: string } | null>(null);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [log, setLog] = useState<{ who: 'toi' | 'assistant' | 'info'; text: string }[]>([]);
  const [plan, setPlan] = useState<{ actions: Action[]; keep: boolean[]; ask: string; reply: string; model: string } | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetch('/__admin/assistant').then((r) => r.json()).then(setStatus).catch(() => setStatus({ configured: false, provider: '', model: '', keyName: 'GEMINI_API_KEY' }));
  }, []);
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [log, plan, busy]);

  const works = (): Item[] => ((getPuck().appState.data.root?.props as { tourWorks?: Item[] } | undefined)?.tourWorks ?? []);
  const objects = state.objects;
  const titleOf = (id: string) => works().find((w) => w.id === id)?.infos?.title || id;
  const objName = (id: string) => objects.find((o) => o.id === id)?.name ?? id;

  /** Retrouve une œuvre par id, numéro ou titre exact (le modèle se trompe parfois de forme). */
  const resolve = (ref: unknown): Item => {
    const list = works();
    const r = String(ref ?? '').trim();
    const w = list.find((x) => x.id === r) ?? (/^\d+$/.test(r) ? list[Number(r) - 1] : undefined) ?? list.find((x) => (x.infos?.title ?? '').toLowerCase() === r.toLowerCase());
    if (!w) throw new Error(`œuvre introuvable : « ${r} ». Appelle lister_oeuvres pour les identifiants.`);
    return w;
  };

  const describe = (a: Action): Line[] => {
    switch (a.type) {
      case 'edit':
        return [
          ...(a.title !== undefined ? [{ text: `${titleOf(a.work)} : titre → « ${a.title} »` }] : []),
          ...(a.author !== undefined ? [{ text: `${titleOf(a.work)} : auteur → « ${a.author} »` }] : []),
          ...(a.description !== undefined ? [{ text: `${titleOf(a.work)} : description → « ${short(a.description, 160)} »` }] : []),
        ];
      case 'occluders':
        return a.works.map((w) => ({ text: `${titleOf(w)} : « Point masqué par » → ${a.objects === null ? 'réglage par défaut' : a.objects.length ? a.objects.map(objName).join(', ') : 'aucun (toujours affiché)'}` }));
      case 'points':
        return [{ text: `${titleOf(a.work)} : créer ${a.count} point${a.count > 1 ? 's' : ''} d’intérêt vierge${a.count > 1 ? 's' : ''}` }];
      case 'create':
        return [{ text: `Créer l’œuvre « ${a.title} »${a.author ? ` (${a.author})` : ''}` }];
      case 'delete':
        return a.works.map((w) => ({ text: `Supprimer l’œuvre « ${titleOf(w)} »`, danger: true }));
    }
  };

  /** Exécute un outil : lecture (résultat direct) ou proposition (ajoutée au plan). */
  const runTool = async (name: string, args: Record<string, unknown>, actions: Action[]): Promise<{ result: unknown; image?: string }> => {
    const list = works();
    switch (name) {
      case 'lister_oeuvres':
        return {
          result: list.map((w, i) => ({
            id: w.id,
            numero: i + 1,
            titre: w.infos?.title ?? '',
            auteur: w.infos?.author ?? '',
            points: w.hotspots?.length ?? 0,
            masque_par: w.parcours?.occluders ?? 'défaut',
            texte: short(plain((w.blocks ?? []).map((b) => (b.type === 'text' ? b.html : '')).join(' ')), 160),
          })),
        };
      case 'lire_oeuvre': {
        const w = resolve(args.oeuvre);
        return {
          result: {
            id: w.id,
            titre: w.infos?.title,
            auteur: w.infos?.author,
            identifiant_externe: w.externalId,
            masque_par: w.parcours?.occluders ?? 'défaut',
            textes: (w.blocks ?? []).filter((b) => b.type === 'text').map((b) => plain((b as { html: string }).html)),
            images: (w.blocks ?? []).filter((b) => b.type === 'image').length,
            points: (w.hotspots ?? []).map((h) => ({ id: h.id, type: h.kind ?? 'text', texte: plain(h.text ?? ''), titre: h.card?.title })),
          },
        };
      }
      case 'lister_objets':
        return { result: objects.map((o) => ({ id: o.id, nom: o.name, type: isSplat(o) ? 'nuage de splats' : 'maillage' })) };
      case 'capturer_vue': {
        if (!viewer?.editor) throw new Error('aperçu 3D indisponible');
        const url = await blobToDataUrl(await viewer.editor.captureThumbnail(960));
        return { result: 'Capture jointe au message suivant.', image: url };
      }
      case 'proposer_modification': {
        const w = resolve(args.oeuvre);
        const s = (k: string) => (typeof args[k] === 'string' ? (args[k] as string).trim() : undefined);
        const a: Action = { type: 'edit', work: w.id, title: s('titre'), author: s('auteur'), description: s('description') };
        if (a.title === undefined && a.author === undefined && a.description === undefined) throw new Error('rien à modifier');
        if (a.title === '') throw new Error('un titre ne peut pas être vide');
        actions.push(a);
        return { result: 'Proposé (en attente de validation).' };
      }
      case 'proposer_masque_par': {
        const raw = Array.isArray(args.oeuvres) ? args.oeuvres : [];
        const ids = raw.some((x) => String(x).toLowerCase() === 'toutes') ? list.map((w) => w.id) : raw.map((x) => resolve(x).id);
        if (!ids.length) throw new Error('aucune œuvre');
        let objs: string[] | null = null;
        if (args.defaut !== true) {
          if (!Array.isArray(args.objets)) throw new Error('objets manquants (ou defaut: true)');
          objs = args.objets.map((x) => {
            const r = String(x);
            const o = objects.find((ob) => ob.id === r) ?? objects.find((ob) => (ob.name ?? '').toLowerCase() === r.toLowerCase());
            if (!o) throw new Error(`objet introuvable : « ${r} ». Appelle lister_objets.`);
            return o.id;
          });
        }
        actions.push({ type: 'occluders', works: [...new Set(ids)], objects: objs });
        return { result: 'Proposé (en attente de validation).' };
      }
      case 'proposer_points': {
        const w = resolve(args.oeuvre);
        const n = Math.round(Number(args.nombre));
        if (!(n >= 1 && n <= 50)) throw new Error('nombre : de 1 à 50');
        actions.push({ type: 'points', work: w.id, count: n });
        return { result: 'Proposé (en attente de validation).' };
      }
      case 'proposer_creation': {
        const t = typeof args.titre === 'string' ? args.titre.trim() : '';
        if (!t) throw new Error('titre requis');
        actions.push({ type: 'create', title: t, author: typeof args.auteur === 'string' ? args.auteur.trim() : '', description: typeof args.description === 'string' ? args.description.trim() : undefined });
        return { result: 'Proposé (en attente de validation).' };
      }
      case 'proposer_suppression': {
        const ids = (Array.isArray(args.oeuvres) ? args.oeuvres : []).map((x) => resolve(x).id);
        if (!ids.length) throw new Error('aucune œuvre');
        actions.push({ type: 'delete', works: [...new Set(ids)] });
        return { result: 'Proposé (en attente de validation).' };
      }
    }
    throw new Error(`outil inconnu : ${name}`);
  };

  const journal = (entry: Record<string, unknown>) => {
    void fetch(`/__admin/assistant-journal?project=${encodeURIComponent(activeProject().slug)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(entry),
    }).catch(() => {});
  };

  const ask = async () => {
    const q = input.trim();
    if (!q || busy) return;
    setInput('');
    setPlan(null);
    setLog((l) => [...l, { who: 'toi', text: q }]);
    const messages: Msg[] = [
      { role: 'system', content: SYSTEM.replace('{PROJET}', activeProject().cfg.project?.name ?? activeProject().slug) },
      { role: 'user', content: q },
    ];
    const actions: Action[] = [];
    const trace: unknown[] = [];
    let vision = false;
    let reply = '';
    let model = '';
    try {
      for (let turn = 0; turn < 10; turn++) {
        setBusy(turn ? 'L’assistant consulte le projet…' : 'L’assistant réfléchit…');
        const r = await fetch('/__admin/assistant', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages, tools: TOOLS, vision }) });
        const data = (await r.json()) as { message?: Msg; error?: string; model?: string };
        if (!r.ok || !data.message) throw new Error(data.error ?? `erreur ${r.status}`);
        model = data.model ?? model;
        const m = data.message;
        // On renvoie le message tel quel (Gemini y joint des signatures de réflexion à rendre au tour suivant).
        messages.push({ ...m, role: 'assistant', content: m.content ?? '' });
        if (!m.tool_calls?.length) {
          reply = typeof m.content === 'string' ? m.content : '';
          break;
        }
        const images: string[] = [];
        for (const call of m.tool_calls) {
          let args: Record<string, unknown> = {};
          let out: unknown;
          try {
            args = JSON.parse(call.function.arguments || '{}');
            const res = await runTool(call.function.name, args, actions);
            out = res.result;
            if (res.image) images.push(res.image);
          } catch (err) {
            out = { erreur: err instanceof Error ? err.message : String(err) };
          }
          trace.push({ outil: call.function.name, arguments: args, resultat: typeof out === 'string' ? out : out && typeof out === 'object' && 'erreur' in out ? out : 'ok' });
          messages.push({ role: 'tool', name: call.function.name, tool_call_id: call.id, content: JSON.stringify(out) });
        }
        if (images.length) {
          vision = true;
          messages.push({ role: 'user', content: [{ type: 'text', text: 'Capture de la vue 3D :' }, ...images.map((u) => ({ type: 'image_url', image_url: u }))] });
        }
      }
      if (reply) setLog((l) => [...l, { who: 'assistant', text: reply }]);
      if (actions.length) setPlan({ actions, keep: actions.map(() => true), ask: q, reply, model });
      else {
        if (!reply) setLog((l) => [...l, { who: 'info', text: 'Aucune réponse de l’assistant.' }]);
        journal({ demande: q, modele: model, reponse: reply, outils: trace, plan: [], decision: 'aucune action' });
      }
    } catch (err) {
      const e = err instanceof Error ? err.message : String(err);
      setLog((l) => [...l, { who: 'info', text: `Erreur : ${e}` }]);
      journal({ demande: q, modele: model, outils: trace, erreur: e });
    } finally {
      setBusy(null);
    }
  };

  /** Applique les actions gardées en une seule modification du brouillon (un « Annuler »). */
  const apply = () => {
    if (!plan) return;
    const chosen = plan.actions.filter((_, i) => plan.keep[i]);
    const hub = activeProject().cfg.tour.hub.position;
    dispatch({
      type: 'setData',
      recordHistory: true,
      data: (prev) => {
        const props = (prev.root?.props ?? {}) as Record<string, unknown>;
        let list = [...((props.tourWorks as Item[] | undefined) ?? [])];
        const patch = (id: string, f: (w: Item) => Item) => (list = list.map((w) => (w.id === id ? f(w) : w)));
        for (const a of chosen) {
          if (a.type === 'edit')
            patch(a.work, (w) => {
              const infos = { title: '', author: '', thumbnail: '', ...w.infos, ...(a.title !== undefined ? { title: a.title } : {}), ...(a.author !== undefined ? { author: a.author } : {}) };
              let blocks = w.blocks ?? [];
              if (a.description !== undefined) {
                const k = blocks.findIndex((b) => b.type === 'text');
                const b: ContentBlock = { type: 'text', html: toHtml(a.description) };
                blocks = k >= 0 ? blocks.map((x, i) => (i === k ? b : x)) : [b, ...blocks];
              }
              return { ...w, infos, blocks };
            });
          else if (a.type === 'occluders')
            for (const id of a.works)
              patch(id, (w) => {
                const { occluders: _o, ...rest } = w.parcours ?? { focus: hub, cameraPoints: [], bounds: null };
                return { ...w, parcours: a.objects === null ? rest : { ...rest, occluders: a.objects } } as Item;
              });
          else if (a.type === 'points')
            patch(a.work, (w) => ({
              ...w,
              hotspots: [...(w.hotspots ?? []), ...Array.from({ length: a.count }, (): TourHotspot => ({ id: `h-${Math.random().toString(36).slice(2, 8)}`, position: [...(w.parcours?.focus ?? hub)] as Vec3, text: '' }))],
            }));
          else if (a.type === 'create')
            list.push({
              id: newWorkId(),
              infos: { title: a.title, author: a.author, thumbnail: '' },
              parcours: { focus: [...hub] as Vec3, cameraPoints: [], bounds: null },
              hotspots: [],
              blocks: a.description ? [{ type: 'text', html: toHtml(a.description) }] : [],
            });
          else if (a.type === 'delete') list = list.filter((w) => !a.works.includes(w.id));
        }
        return { ...prev, root: { ...prev.root, props: { ...props, tourWorks: list } } } as typeof prev;
      },
    });
    const removed = plan.actions.filter((_, i) => !plan.keep[i]);
    journal({
      demande: plan.ask,
      modele: plan.model,
      reponse: plan.reply,
      plan: plan.actions.map((a, i) => ({ action: a, lignes: describe(a).map((l) => l.text), garde: plan.keep[i] })),
      decision: removed.length ? 'appliqué en partie' : 'appliqué',
    });
    setLog((l) => [...l, { who: 'info', text: `${chosen.length} action${chosen.length > 1 ? 's' : ''} appliquée${chosen.length > 1 ? 's' : ''} au brouillon (« Annuler » les défait ; rien n’est publié).` }]);
    setPlan(null);
  };

  const refuse = () => {
    if (!plan) return;
    journal({ demande: plan.ask, modele: plan.model, reponse: plan.reply, plan: plan.actions.map((a) => ({ action: a, lignes: describe(a).map((l) => l.text) })), decision: 'refusé' });
    setLog((l) => [...l, { who: 'info', text: 'Plan refusé : rien n’a été modifié.' }]);
    setPlan(null);
  };

  return (
    <div className="bo-assist" role="dialog" aria-label="Assistant">
      <div className="bo-assist__head">
        <b>Assistant</b>
        <span className="bo-assist__model">{status?.configured ? `${status.provider} · ${status.model}` : ''}</span>
        <button type="button" className="bo-iconbtn" aria-label="Fermer l’assistant" onClick={onClose}>
          <Icon.close size={16} />
        </button>
      </div>
      <div className="bo-assist__log">
        {status && !status.configured && (
          <p className="bo-assist__info">
            Clé absente. Crée une clé gratuite sur Google AI Studio (aistudio.google.com, « Get API key »), puis ajoute dans le fichier <code>.env</code> à la racine du projet la ligne <code>GEMINI_API_KEY=ta-clé</code>. Pas besoin de redémarrer.
          </p>
        )}
        {!log.length && status?.configured && (
          <p className="bo-assist__info">
            Exemples : « coche la maquette du Panthéon dans “masqué par” pour toutes les œuvres », « crée 5 points vierges sur la Gloire », « regarde la vue et écris une description de l’œuvre affichée dans la Patrie ». Je te montre toujours le plan avant de modifier quoi que ce soit.
          </p>
        )}
        {log.map((m, i) => (
          <div key={i} className={`bo-assist__msg is-${m.who}`}>
            {m.text}
          </div>
        ))}
        {plan && (
          <div className="bo-assist__plan">
            <b>Plan proposé : coche ce que tu gardes</b>
            {plan.actions.map((a, i) => (
              <label key={i} className="bo-assist__action">
                <input type="checkbox" checked={plan.keep[i]} onChange={(e) => setPlan({ ...plan, keep: plan.keep.map((k, j) => (j === i ? e.currentTarget.checked : k)) })} />
                <span>
                  {describe(a).map((l, k) => (
                    <span key={k} className={l.danger ? 'is-danger' : ''}>
                      {l.text}
                    </span>
                  ))}
                </span>
              </label>
            ))}
            <div className="bo-assist__row">
              <button type="button" className="bo-btn bo-btn--primary" disabled={!plan.keep.some(Boolean)} onClick={apply}>
                <Icon.check size={15} />
                Appliquer
              </button>
              <button type="button" className="bo-btn" onClick={refuse}>
                Refuser
              </button>
            </div>
          </div>
        )}
        {busy && <div className="bo-assist__msg is-info">{busy}</div>}
        <div ref={endRef} />
      </div>
      <form
        className="bo-assist__form"
        onSubmit={(e) => {
          e.preventDefault();
          void ask();
        }}
      >
        <textarea
          className="bo-input"
          rows={2}
          value={input}
          placeholder="Ta demande…"
          disabled={!status?.configured || !!busy || !!plan}
          onChange={(e) => setInput(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void ask();
            }
          }}
        />
        <button type="submit" className="bo-btn bo-btn--primary" disabled={!input.trim() || !!busy || !!plan || !status?.configured}>
          Envoyer
        </button>
      </form>
    </div>
  );
}
