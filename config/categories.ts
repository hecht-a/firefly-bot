import { defineCategories } from '#lib/categories'

/*
|--------------------------------------------------------------------------
| Catégories Firefly
|--------------------------------------------------------------------------
|
| Source de vérité des catégories et de leur attribution automatique.
| Après modification : `node ace firefly:categories:sync` (ajouter
| `--history=12` pour reclasser les 12 derniers mois).
|
| Pour chaque catégorie :
|  - budget       budget Firefly associé (tri des listes Discord ; une
|                 catégorie choisie sur une alerte sans budget l'affecte aussi)
|  - merchants    comptes de destination (nom propre du commerçant, tel que
|                 renommé par les règles du groupe « Libellés »)
|  - sources      comptes source des revenus (employeur, CPAM…)
|  - bills        abonnements Firefly (nom exact)
|  - fallback     catégorie par défaut du budget quand rien d'autre ne
|                 correspond (ne remplace jamais une catégorie déjà posée)
|
| `node ace firefly:categories:suggest` liste les commerçants, abonnements et
| sources de revenus pas encore classés, prêts à copier ici.
|
*/

export default defineCategories({
  ruleGroup: 'Catégories',
  categories: [
    // Courses
    {
      name: 'Alimentation',
      budget: 'Courses',
      fallback: true,
      merchants: ['Leclerc', 'Carrefour'],
    },
    { name: 'Maison & entretien', budget: 'Courses', merchants: ['Action'] },

    // Restauration (« Cash account » et « (no name) » passent par le repli Restaurants)
    {
      name: 'Restaurants',
      budget: 'Restauration',
      fallback: true,
      merchants: ['Napoli / Milano'],
    },
    { name: 'Fast-food & livraison', budget: 'Restauration', merchants: ['Burger King'] },
    { name: 'Boulangerie & cafés', budget: 'Restauration', merchants: ['Marie Blachère'] },

    // Voiture
    { name: 'Carburant', budget: 'Voiture', merchants: [] },
    { name: 'Péage & parking', budget: 'Voiture', merchants: ['Vinci Autoroutes'] },
    { name: 'Entretien & réparations', budget: 'Voiture', merchants: [] },
    {
      name: 'Assurance auto',
      budget: 'Voiture',
      merchants: ['Direct Assurance'],
      bills: ['Direct Assurance'],
    },

    // Abonnements
    {
      name: 'Téléphonie & internet',
      budget: 'Abonnements',
      merchants: ['Free'],
      bills: ['Forfait Free', 'Free Mobile'],
    },
    {
      name: 'Streaming',
      budget: 'Abonnements',
      merchants: ['Canal', 'TF1'],
      bills: ['Canal+', 'YouTube Premium', 'Apple Music', 'Amazon Prime'],
    },
    {
      name: 'Logiciels & cloud',
      budget: 'Abonnements',
      merchants: ['Apple'],
      // Welldo : application mobile de mesure de la VFC
      bills: ['iCloud', 'iCloud+', 'Proton', 'Ionos', 'Snap+', 'Welldo'],
    },

    // Loisirs
    { name: 'Sorties & culture', budget: 'Loisirs', merchants: [] },
    { name: 'Voyages', budget: 'Loisirs', merchants: [] },
    { name: 'Jeux & hobbies', budget: 'Loisirs', merchants: [] },

    // Santé
    { name: 'Pharmacie', budget: 'Santé', merchants: [] },
    { name: 'Optique & soins', budget: 'Santé', merchants: ["Générale d'optique"] },
    { name: 'Mutuelle', budget: 'Santé', merchants: [], bills: [] },

    // Sport & nutrition
    {
      name: 'Salle de sport',
      budget: 'Sport & nutrition',
      merchants: ['Fitness Park'],
      bills: ['Fitness Park'],
    },
    { name: 'Compléments', budget: 'Sport & nutrition', merchants: ['BioTechUSA'] },
    { name: 'Équipement sportif', budget: 'Sport & nutrition', merchants: [] },

    // Habillement & hygiène
    {
      name: 'Vêtements',
      budget: 'Habillement & hygiène',
      fallback: true,
      merchants: ['Showroom', 'LaBoiserie'],
    },
    { name: 'Hygiène & beauté', budget: 'Habillement & hygiène', merchants: [] },
    { name: 'Coiffeur', budget: 'Habillement & hygiène', merchants: [] },

    // Hors budgets thématiques
    {
      name: 'Banque & frais',
      budget: 'Non budgeté',
      merchants: ['Crédit Agricole'],
      // Offre Premium et Predica : prélevés par le Crédit Agricole
      bills: ['Crédit Agricole', 'Offre Premium', 'Predica'],
    },
    { name: 'Impôts & taxes', budget: 'Non budgeté', merchants: [] },
    { name: 'Cadeaux', budget: 'Non budgeté', merchants: [] },
    { name: 'Achats divers', budget: 'Non budgeté', merchants: ['Amazon'] },
    { name: 'Investissements', budget: 'Non budgeté', merchants: ['Trade Republic'] },
    {
      name: 'Remboursement de crédit',
      budget: 'Non budgeté',
      merchants: ['Prêt étudiant', 'FLOA'],
      bills: ['Assurance prêt'],
    },

    // Revenus (dépôts)
    { name: 'Salaire', kind: 'income', sources: ['Cerfrance'] },
    {
      name: 'Remboursements',
      kind: 'income',
      sources: ['MSA', 'Amazon', 'Apple', 'Leclerc', 'LaBoiserie'],
    },
    {
      name: 'Intérêts & dividendes',
      kind: 'income',
      sources: ['Trade Republic', 'Air Liquide'],
    },
    { name: 'Autres revenus', kind: 'income', sources: ['Joko', 'FLOA', 'Banque', 'Revolut'] },
  ],
})
