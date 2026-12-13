## Development

When starting the dev server, use background mode:

```
astro dev --background
```

Manage the background server with `astro dev stop`, `astro dev status`, and `astro dev logs`.

## Documentation

Full documentation: https://docs.astro.build

Consult these guides before working on related tasks:

- [Adding pages, dynamic routes, or middleware](https://docs.astro.build/en/guides/routing/)
- [Working with Astro components](https://docs.astro.build/en/basics/astro-components/)
- [Using React, Vue, Svelte, or other framework components](https://docs.astro.build/en/guides/framework-components/)
- [Adding or managing content](https://docs.astro.build/en/guides/content-collections/)
- [Adding styles or using Tailwind](https://docs.astro.build/en/guides/styling/)
- [Supporting multiple languages](https://docs.astro.build/en/guides/internationalization/)

## Règles : points d'œuvre et points d'intérêt

Ces points sont placés à l'écran à partir de mesures du DOM (zone libre entre le titre et les commandes du bas). Ils cassent dès qu'une mesure devient fausse. Avant de toucher à l'interface (barres, dock, frise, grille, aperçu réduit) :

- **Ne jamais mesurer un conteneur plein écran** (`.pv-tbar`, `.pv-ui`) pour trouver les commandes du bas : seulement des éléments affichés (hauteur > 0) dans la moitié basse de la vue.
- **Un élément masqué (`display: none`) mesure 0** : toute mesure doit prévoir ce cas.
- **Mesures à l'écran → pixels de la vue** : l'aperçu du back-office est réduit (facteur `clientWidth / rect.width`).
- **Vérification obligatoire** après un changement d'interface, sur le Panthéon et le Grand Charme, en écran large et mobile : la position de chaque point (`.pv-spot`, `transform`) doit égaler la projection caméra de sa position 3D, à 2 px près, hors point actif ramené au bord quand il est hors champ.
