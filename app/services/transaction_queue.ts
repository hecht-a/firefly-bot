import AnalyzeTransactionJob from '#jobs/analyze_transaction_job'

/**
 * Mise en file de l'analyse d'un journal, différée de 30 s pour laisser les
 * règles Firefly s'appliquer. Déduplication par ID de journal : un webhook
 * reçu deux fois ne crée qu'un job tant que le premier n'est pas terminé
 * (au-delà, `seen_journals` prend le relais).
 *
 * Classe à part pour pouvoir la remplacer dans les tests (container.swap).
 */
export class TransactionQueue {
  async enqueue(journalId: string): Promise<void> {
    await AnalyzeTransactionJob.dispatch({ journalId }).in('30s').dedup({ id: journalId }).run()
  }
}
