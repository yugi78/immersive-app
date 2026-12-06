/**
 * TOUR DE RÔLE DES CALCULS LOURDS : au plus un par image (ombre du soleil recalculée,
 * mélange des sondes, texture de tuile mise en place). Sur un téléphone, chacun peut
 * prendre plusieurs dizaines de millisecondes ; tombés sur la même image, ils font une
 * saccade visible. Un calcul refusé est simplement retenté à l'image suivante ; s'il attend
 * depuis plus de MAX_WAIT ms, il passe quand même (rien n'est jamais bloqué).
 */
const MAX_WAIT = 400;
let used = false;
const waiting = new Map<string, number>();

/** Début d'une image (boucle d'animation). */
export function newFrame() {
  used = false;
}

/** Vrai si le calcul `name` peut avoir lieu dans cette image (il prend alors la place). */
export function claimHeavy(name: string): boolean {
  const now = performance.now();
  if (used) {
    const since = waiting.get(name);
    if (since === undefined) waiting.set(name, now);
    if (since === undefined || now - since < MAX_WAIT) return false;
  }
  used = true;
  waiting.delete(name);
  return true;
}
