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
    { name: 'Alimentation', budget: 'Courses', fallback: true, merchants: [] },
    { name: 'Maison & entretien', budget: 'Courses', merchants: [] },

    // Restauration
    { name: 'Restaurants', budget: 'Restauration', fallback: true, merchants: [] },
    { name: 'Fast-food & livraison', budget: 'Restauration', merchants: [] },
    { name: 'Boulangerie & cafés', budget: 'Restauration', merchants: [] },

    // Voiture
    { name: 'Carburant', budget: 'Voiture', merchants: [] },
    { name: 'Péage & parking', budget: 'Voiture', merchants: [] },
    { name: 'Entretien & réparations', budget: 'Voiture', merchants: [] },
    { name: 'Assurance auto', budget: 'Voiture', merchants: [], bills: [] },

    // Abonnements
    { name: 'Téléphonie & internet', budget: 'Abonnements', merchants: [], bills: [] },
    { name: 'Streaming', budget: 'Abonnements', merchants: [], bills: [] },
    { name: 'Logiciels & cloud', budget: 'Abonnements', merchants: [], bills: [] },

    // Loisirs
    { name: 'Sorties & culture', budget: 'Loisirs', merchants: [] },
    { name: 'Voyages', budget: 'Loisirs', merchants: [] },
    { name: 'Jeux & hobbies', budget: 'Loisirs', merchants: [] },

    // Santé
    { name: 'Pharmacie', budget: 'Santé', merchants: [] },
    { name: 'Médecins', budget: 'Santé', merchants: [] },
    { name: 'Mutuelle', budget: 'Santé', merchants: [], bills: [] },

    // Sport & nutrition
    { name: 'Salle de sport', budget: 'Sport & nutrition', merchants: [], bills: [] },
    { name: 'Compléments', budget: 'Sport & nutrition', merchants: [] },
    { name: 'Équipement sportif', budget: 'Sport & nutrition', merchants: [] },

    // Habillement & hygiène
    { name: 'Vêtements', budget: 'Habillement & hygiène', fallback: true, merchants: [] },
    { name: 'Hygiène & beauté', budget: 'Habillement & hygiène', merchants: [] },
    { name: 'Coiffeur', budget: 'Habillement & hygiène', merchants: [] },

    // Hors budgets thématiques
    { name: 'Banque & frais', budget: 'Non budgeté', merchants: [], bills: [] },
    { name: 'Impôts & taxes', budget: 'Non budgeté', merchants: [] },
    { name: 'Cadeaux', budget: 'Non budgeté', merchants: [] },
    { name: 'Remboursement de crédit', budget: 'Non budgeté', merchants: [], bills: [] },

    // Revenus (dépôts)
    { name: 'Salaire', kind: 'income', sources: [] },
    { name: 'Remboursements', kind: 'income', sources: [] },
    { name: 'Intérêts & dividendes', kind: 'income', sources: [] },
    { name: 'Autres revenus', kind: 'income', sources: [] },
  ],
})
