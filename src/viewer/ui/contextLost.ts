/**
 * AFFICHAGE 3D INTERROMPU. Quand la mémoire manque (iPhone surtout), le navigateur peut retirer
 * la carte graphique à la page : l'image reste figée, sans aucun message. On le dit au visiteur
 * et on lui propose de recharger. L'adresse n'est pas touchée : l'œuvre qu'elle désigne est gardée.
 */
export function showLost(container: HTMLElement, message: string, action = 'Recharger') {
  const box = document.createElement('div');
  box.className = 'pv-lost';
  box.setAttribute('role', 'alert');
  const text = document.createElement('p');
  text.textContent = message;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = action;
  btn.onclick = () => location.reload();
  box.append(text, btn);
  container.append(box);
  btn.focus({ preventScroll: true });
  return box;
}

export function watchContext(container: HTMLElement, canvas: HTMLCanvasElement) {
  let box: HTMLElement | null = null;
  let wait = 0;
  const hide = () => {
    clearTimeout(wait);
    box?.remove();
    box = null;
  };
  const show = () => {
    // Page en arrière-plan : on attend son retour, l'affichage est souvent rendu entre-temps.
    if (box || document.hidden) return;
    box = showLost(container, 'L’affichage 3D s’est interrompu, sans doute par manque de mémoire.');
  };
  let lost = false;
  const arm = () => {
    clearTimeout(wait);
    // Court délai : le navigateur rend parfois l'affichage de lui-même.
    if (lost && !document.hidden) wait = window.setTimeout(show, 1500);
  };
  const onLost = () => {
    lost = true;
    console.warn('[affichage] contexte graphique perdu');
    arm();
  };
  const onBack = () => {
    lost = false;
    hide();
  };
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onBack);
  document.addEventListener('visibilitychange', arm);
  return () => {
    canvas.removeEventListener('webglcontextlost', onLost);
    canvas.removeEventListener('webglcontextrestored', onBack);
    document.removeEventListener('visibilitychange', arm);
    hide();
  };
}
