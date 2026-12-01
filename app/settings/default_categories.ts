import type { CategoryDefinition } from '#lib/categories'
import type { Locale } from '#settings/schema'

/**
 * Catégories proposées à une installation neuve (aucune correspondance ni
 * budget : chacun les rattache avec `/categorie`). Générique, sans donnée
 * personnelle.
 */
const NAMES: Record<Locale, { expense: string[]; income: string[] }> = {
  fr: {
    expense: [
      'Alimentation',
      'Maison & entretien',
      'Restaurants',
      'Fast-food & livraison',
      'Boulangerie & cafés',
      'Carburant',
      'Péage & parking',
      'Entretien & réparations',
      'Assurance auto',
      'Transports en commun',
      'Logement',
      'Énergie',
      'Téléphonie & internet',
      'Streaming',
      'Logiciels & cloud',
      'Sorties & culture',
      'Voyages',
      'Jeux & hobbies',
      'Pharmacie',
      'Optique & soins',
      'Mutuelle',
      'Sport',
      'Vêtements',
      'Hygiène & beauté',
      'Banque & frais',
      'Impôts & taxes',
      'Cadeaux',
      'Achats divers',
      'Investissements',
      'Remboursement de crédit',
    ],
    income: ['Salaire', 'Remboursements', 'Intérêts & dividendes', 'Autres revenus'],
  },
  en: {
    expense: [
      'Groceries',
      'Household',
      'Restaurants',
      'Fast food & delivery',
      'Bakery & coffee',
      'Fuel',
      'Tolls & parking',
      'Car maintenance',
      'Car insurance',
      'Public transport',
      'Housing',
      'Utilities',
      'Phone & internet',
      'Streaming',
      'Software & cloud',
      'Going out & culture',
      'Travel',
      'Games & hobbies',
      'Pharmacy',
      'Health care',
      'Health insurance',
      'Sport',
      'Clothing',
      'Personal care',
      'Bank fees',
      'Taxes',
      'Gifts',
      'Shopping',
      'Investments',
      'Loan repayment',
    ],
    income: ['Salary', 'Refunds', 'Interest & dividends', 'Other income'],
  },
}

export function defaultCategories(locale: Locale): CategoryDefinition[] {
  const names = NAMES[locale]
  return [
    ...names.expense.map((name) => ({ name, kind: 'expense' as const })),
    ...names.income.map((name) => ({ name, kind: 'income' as const })),
  ]
}
