import vine from '@vinejs/vine'

/**
 * Champs du modal « Créer une règle » (F1 et tri hebdomadaire).
 * Budget et catégorie sont facultatifs : sans budget, seule la règle de
 * renommage est créée ; la catégorie s'ajoute à cette règle de renommage.
 */
export const ruleModalValidator = vine.create({
  name: vine.string().trim().minLength(2).maxLength(60),
  budget: vine.string().trim().maxLength(100).optional(),
  category: vine.string().trim().maxLength(100).optional(),
  keyword: vine.string().trim().minLength(2).maxLength(90),
})

/**
 * Discord renvoie `''` pour un champ vide : on le traite comme absent.
 */
export function normalizeModalFields(fields: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value.trim() !== ''))
}
