import { useEffect, useMemo, useRef, useState } from 'react';
import type { NavigationDef, NavZone } from '../viewer/config/scene-model';
import { buildNavMesh } from '../viewer/nav/navmesh';
import { useViewer } from './bridge';
import { Icon } from './icons';
import { Button } from './tourFields';

/**
 * ZONES DE MARCHE (administration complète, locale) : dessinées point par point dans la vue
 * 3D, sur la surface visible (maillages et nuages de splats). Le visiteur se déplacera au
 * sol à l'intérieur de ces zones, par le plus court chemin.
 */
type Busy = 'zone' | { hole: string } | 'path' | null;

export function NavZones({ navigation, onChange }: { navigation: NavigationDef | undefined; onChange: (n: NavigationDef | undefined) => void }) {
  const viewer = useViewer();
  const nav = viewer?.editor?.nav ?? null;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const zones = navigation?.zones ?? [];
  const mesh = useMemo(() => buildNavMesh(navigation), [navigation]);

  // Affichage et gestes actifs tant que la section est ouverte ; les retouches faites dans la
  // vue 3D (sommets déplacés, ajoutés, supprimés) reviennent dans la structure.
  useEffect(() => {
    if (!nav || !open) return;
    nav.setActive(true, (def) => onChange(def));
    return () => nav.setActive(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nav, open]);
  useEffect(() => {
    nav?.setZones(navigation);
    viewer?.setNavigation(navigation);
  }, [nav, viewer, navigation]);
  useEffect(() => {
    nav?.select(sel);
  }, [nav, sel]);

  const set = (list: NavZone[]) => onChange(list.length ? { zones: list } : undefined);
  /** Nouvelle zone à partir d'un contour (tracé ou rectangle projeté). */
  const addRing = (list: NavZone[], points: NavZone['outline']) => {
    const taken = new Set(list.map((z) => z.id));
    let n = list.length + 1;
    while (taken.has(`zone-${n}`)) n++;
    const id = `zone-${n}`;
    set([...list, { id, name: `Zone ${n}`, outline: points }]);
    setSel(id);
  };
  const zonesRef = useRef(zones);
  zonesRef.current = zones;
  useEffect(() => {
    if (!nav || !open) return;
    nav.setRectHandler((ring) => addRing(zonesRef.current, ring));
    nav.setEdgeTool(true);
    return () => {
      nav.setRectHandler(null);
      nav.setEdgeTool(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nav, open]);
  const patch = (id: string, p: Partial<NavZone>) => set(zones.map((z) => (z.id === id ? { ...z, ...p } : z)));

  async function addZone() {
    if (!nav) return;
    setBusy('zone');
    setMessage('');
    const points = await nav.draw();
    setBusy(null);
    if (!points) return;
    addRing(zonesRef.current, points);
  }
  async function addHole(id: string) {
    if (!nav) return;
    setBusy({ hole: id });
    setMessage('');
    const points = await nav.draw();
    setBusy(null);
    if (!points) return;
    const z = zones.find((x) => x.id === id);
    if (z) patch(id, { holes: [...(z.holes ?? []), points] });
  }
  async function testPath() {
    if (!nav) return;
    setBusy('path');
    setMessage('Cliquez le départ puis l’arrivée dans la vue 3D (Échap : annuler).');
    const r = await nav.testPath();
    setBusy(null);
    setMessage(r ? `Chemin : ${r.length.toFixed(1).replace('.', ',')} m, ${r.points.length} points.` : 'Pas de chemin (zones non raccordées, ou test annulé).');
  }

  if (!viewer?.editor) return <p className="bo-field__hint">Aperçu non chargé.</p>;
  if (!open)
    return (
      <Button variant="dashed" icon={<Icon.route size={15} />} onClick={() => setOpen(true)}>
        Afficher et dessiner les zones de marche
      </Button>
    );

  return (
    <div className="bo-import__form">
      <small className="bo-scn__hint">
        Zones où le visiteur pourra marcher. Pointage sur la surface visible (maillages et splats). Tracé : un clic par point, clic sur le premier point ou Entrée pour
        fermer, Retour arrière pour annuler le dernier point, Échap pour abandonner ; glisser fait tourner la vue. Retouche : glisser un sommet (lâché sur un autre point, il fusionne : d’une autre forme, les deux restent soudés et bougent ensemble ; de la même forme, elle se coupe à ce point : la partie entourée devient un trou, une partie extérieure une forme séparée ; sur son voisin direct, il n’en reste qu’un), glisser un milieu de côté pour ajouter un sommet. Sélection : clic sur un point,
        Maj + clic pour en ajouter, outil de sélection à droite de la vue ; Suppr ou la corbeille les supprime. Rectangle projeté (à droite) : un rectangle tiré à l’écran devient une zone posée sur la surface. Arête (à droite, en jaune) : une ligne tracée dans la zone ; partie d’un point ou d’un côté du contour et arrivée sur un autre, elle découpe la zone pour que la pente suive ses points (sinon, c’est une simple mesure). Un point posé sur un sommet d’une autre zone raccorde les deux zones.
      </small>
      {busy && busy !== 'path' && (
        <p className="bo-warn">
          {busy === 'zone' ? 'Nouvelle zone' : 'Nouveau trou'} : cliquez les points dans la vue 3D, puis Entrée ou clic sur le premier point pour fermer.
        </p>
      )}
      {zones.length > 0 && (
        <ul className="bo-tiler__outs">
          {zones.map((z) => (
            <li key={z.id} className={z.id === sel ? 'is-current' : ''}>
              <span>
                <input className="bo-input" value={z.name ?? ''} placeholder={z.id} onFocus={() => setSel(z.id)} onChange={(e) => patch(z.id, { name: e.currentTarget.value })} />
                <small>
                  {z.outline.length} points{z.holes?.length ? ` · ${z.holes.length} trou${z.holes.length > 1 ? 's' : ''}` : ''}
                </small>
              </span>
              <span className="bo-tiler__acts">
                <Button variant="ghost" disabled={!!busy} onClick={() => setSel(sel === z.id ? null : z.id)}>
                  {sel === z.id ? 'Désélectionner' : 'Repérer'}
                </Button>
                <Button variant="ghost" disabled={!!busy} onClick={() => addHole(z.id)}>
                  Ajouter un trou
                </Button>
                {(z.holes?.length ?? 0) > 0 && (
                  <Button variant="ghost" disabled={!!busy} title="Retirer le dernier trou" onClick={() => patch(z.id, { holes: z.holes!.slice(0, -1).length ? z.holes!.slice(0, -1) : undefined })}>
                    Retirer un trou
                  </Button>
                )}
                <Button variant="ghost" icon={<Icon.trash size={15} />} title="Supprimer la zone" disabled={!!busy} onClick={() => set(zones.filter((x) => x.id !== z.id))} />
              </span>
            </li>
          ))}
        </ul>
      )}
      <small className="bo-scn__hint">
        {zones.length ? `${mesh.triangles} triangles de marche.` : 'Aucune zone : le déplacement au sol est désactivé.'}
        {zones.length > 0 && mesh.triangles === 0 ? ' Contour invalide (côtés qui se croisent ?).' : ''}
      </small>
      {message && <small className="bo-scn__hint">{message}</small>}
      <div className="bo-scn__bar">
        {busy ? (
          <Button variant="ghost" icon={<Icon.close size={15} />} onClick={() => nav?.cancel()}>
            Annuler
          </Button>
        ) : (
          <>
            <Button variant="primary" icon={<Icon.plus size={15} />} onClick={addZone}>
              Nouvelle zone
            </Button>
            <Button variant="ghost" icon={<Icon.route size={15} />} disabled={!mesh.triangles} onClick={testPath}>
              Tester un chemin
            </Button>
          </>
        )}
        <Button variant="ghost" disabled={!!busy} onClick={() => setOpen(false)}>
          Fermer
        </Button>
      </div>
    </div>
  );
}
