/** Contrôle des projets avant mise en ligne (voir integrations/project-check.ts). Ne modifie rien. */
import { allProjects, checkProject } from '../integrations/project-check.ts';

const slugs = process.argv.slice(2).length ? process.argv.slice(2) : await allProjects();
let errors = 0;
for (const slug of slugs) {
  const r = await checkProject(slug);
  const m = r.mobileMB;
  console.log(`\n${slug} · mémoire graphique sur mobile ≈ ${m.textures + m.geometry + m.splats} Mo (textures ${m.textures}, géométrie ${m.geometry}, splats ${m.splats})`);
  if (!r.findings.length) console.log('  Rien à signaler.');
  for (const f of r.findings) {
    if (f.level === 'erreur') errors++;
    console.log(`  ${f.level === 'erreur' ? 'ERREUR   ' : f.level === 'attention' ? 'Attention' : 'Info     '}  ${f.text}${f.fix ? `\n             → ${f.fix}` : ''}`);
  }
}
console.log(errors ? `\n${errors} erreur(s) à corriger avant la mise en ligne.` : '\nAucune erreur bloquante.');
process.exitCode = errors ? 1 : 0;
