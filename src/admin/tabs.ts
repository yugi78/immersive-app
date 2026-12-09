import { isFull } from './backend';

/**
 * Noms des onglets propres à l'administration complète (libellés identiques aux FieldTab de
 * SceneEditor, gardés dans l'état de Puck).
 *  - Scène : comment les objets s'affichent (liste, matériaux, ombres, lumières, repères) ;
 *    dans l'espace client, il ne reste que les repères : l'onglet garde le nom « Outils ».
 *  - Éditeur : préparer les données 3D (placer et caler un objet, géoréférencer la scène,
 *    trier un nuage, importer et convertir).
 */
export const TOOLS_TAB = isFull ? 'Scène' : 'Outils';
export const EDITOR_TAB = 'Éditeur';
