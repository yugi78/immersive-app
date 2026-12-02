/**
 * Synchronisation des œuvres d'un projet avec une source externe (en local uniquement).
 * Aussi disponible dans le back-office : Outils › Synchronisation des œuvres.
 *
 *   npm run oeuvres -- <projet> export [--force]
 *       Crée la base de départ à partir du projet : identifiant externe attribué aux œuvres
 *       qui n'en ont pas (PAN-001…), sync/oeuvres.csv et sync/mapping.json.
 *
 *   npm run oeuvres -- <projet> sync [--appliquer]
 *       Compare la source au projet et écrit le rapport (sync/rapports/). Sans --appliquer,
 *       rien n'est modifié ; avec, content.json est mis à jour après une copie de sauvegarde
 *       (sync/sauvegardes/).
 *
 * Seuls le titre, l'auteur, la vignette et le contenu de la fiche peuvent changer ; tout
 * le reste du projet est vérifié identique avant l'écriture. Publiez ou fermez le
 * back-office avant de synchroniser : un brouillon ouvert écraserait la synchronisation.
 */
import { exportBase, runSync } from './engine.ts';
import { summary } from './report.ts';

const [slug, cmd = 'sync', ...flags] = process.argv.slice(2);

async function main() {
  if (!slug) throw new Error('Usage : npm run oeuvres -- <projet> export|sync [--appliquer] [--force]');
  if (cmd === 'export') {
    const r = await exportBase(slug, flags.includes('--force'));
    console.log(`Base créée : ${r.file} (${r.works} œuvres, colonnes ${r.columns.join(', ')})`);
    if (r.assigned.length) console.log(`Identifiants attribués (${r.assigned.length}) :\n  ${r.assigned.join('\n  ')}\nSauvegarde : ${r.backup}`);
    else console.log('Toutes les œuvres avaient déjà un identifiant externe.');
    return;
  }
  if (cmd !== 'sync') throw new Error(`Commande inconnue : ${cmd} (export ou sync)`);
  const apply = flags.includes('--appliquer');
  const { report, file, backup } = await runSync(slug, apply);
  console.log(`${report.blocked ? 'ARRÊT' : report.applied ? 'Appliquée' : 'Simulation'} · ${summary(report)}`);
  if (report.blocked) {
    console.log(report.blocked);
    process.exitCode = 2;
  } else if (!apply && report.updated.length) console.log('Rien n’a été écrit : relancez avec --appliquer pour mettre à jour content.json.');
  if (backup) console.log(`Sauvegarde : ${backup}`);
  console.log(`Rapport : ${file}`);
}

main().catch((err) => {
  console.error(`Erreur : ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
