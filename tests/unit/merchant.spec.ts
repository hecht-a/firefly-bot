import { test } from '@japa/runner'
import {
  cardMerchant,
  extractMerchant,
  isRawDescription,
  rawPrefix,
  suggestMerchantName,
} from '#lib/merchant'

test.group('merchant / extractMerchant', () => {
  test('paiement carte avec date finale', ({ assert }) => {
    assert.equal(extractMerchant('PAIEMENT PAR CARTE X3531 CARREFOUR CITY 12/10'), 'CARREFOUR CITY')
  })

  test('paiement carte sans date', ({ assert }) => {
    assert.equal(extractMerchant('PAIEMENT PAR CARTE X3531 SNCF CONNECT'), 'SNCF CONNECT')
  })

  test('espaces multiples normalisés', ({ assert }) => {
    assert.equal(
      extractMerchant('PAIEMENT PAR CARTE X3531 RELAIS CHAMP DU ROY  24/11'),
      'RELAIS CHAMP DU ROY'
    )
  })

  test('prélèvement : préfixe retiré', ({ assert }) => {
    assert.equal(extractMerchant('PRELEVEMENT FREE MOBILE'), 'FREE MOBILE')
  })

  test('avoir carte', ({ assert }) => {
    assert.equal(extractMerchant('AVOIR CARTE X3531 DECATHLON 03/11'), 'DECATHLON')
  })

  test('libellé déjà propre : inchangé', ({ assert }) => {
    assert.equal(extractMerchant('Carrefour City'), 'Carrefour City')
  })
})

test.group('merchant / libellés bruts', () => {
  test('isRawDescription reconnaît les préfixes bancaires', ({ assert }) => {
    assert.isTrue(isRawDescription('PAIEMENT PAR CARTE X3531 LIDL 01/11'))
    assert.isTrue(isRawDescription('VIREMENT EMIS M. DUPONT'))
    assert.isTrue(isRawDescription('VIREMENT EN VOTRE FAVEUR SALAIRE'))
    assert.isTrue(isRawDescription('COTISATION CARTE'))
    assert.isTrue(isRawDescription('reglement echeance'))
    assert.isFalse(isRawDescription('Lidl'))
  })

  test('rawPrefix privilégie le préfixe le plus précis', ({ assert }) => {
    assert.equal(rawPrefix('VIREMENT EMIS LOYER'), 'VIREMENT EMIS')
    assert.equal(rawPrefix('VIREMENT INSTANTANE'), 'VIREMENT')
    assert.isNull(rawPrefix('Loyer'))
  })

  test('cardMerchant : seulement les paiements carte (comme firefly-notify.py)', ({ assert }) => {
    assert.equal(
      cardMerchant('PAIEMENT PAR CARTE X3531 RELAIS CHAMP DU ROY  24/11'),
      'RELAIS CHAMP DU ROY'
    )
    assert.isNull(cardMerchant('PRELEVEMENT FREE MOBILE'))
    assert.isNull(cardMerchant('AVOIR CARTE X3531 DECATHLON 03/11'))
    assert.isNull(cardMerchant('Carrefour'))
  })

  test('suggestMerchantName met en forme le nom propre', ({ assert }) => {
    assert.equal(suggestMerchantName('CARREFOUR CITY'), 'Carrefour City')
  })
})
