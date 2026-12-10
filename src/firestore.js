import { applicationDefault, initializeApp } from 'firebase-admin/app'
import { FieldValue, getFirestore } from 'firebase-admin/firestore'

/**
 * Única camada que fala com o Firebase (D-22). Usa o SDK de administração com a chave da conta de serviço
 * (`GOOGLE_APPLICATION_CREDENTIALS`), que não passa pelas regras do Firestore.
 */

const POOLS = 'pools'
const TELEMETRY = 'pool_telemetry'
const SETTINGS = 'settings'
const ALERT_THRESHOLDS = 'alert_thresholds'
const BATCH_LIMIT = 500

export function createFirestoreStore({ projectId } = {}) {
  const app = initializeApp({ credential: applicationDefault(), projectId })
  const db = getFirestore(app)

  return {
    /** Piscinas ativas, só com os campos de que o simulador precisa. */
    async listActivePools() {
      const snapshot = await db
        .collection(POOLS)
        .where('is_active', '==', true)
        .select('client_id', 'treatment_type', 'name')
        .get()
      return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }))
    },

    /** Lista `recent` já gravada de cada piscina (uma leitura por piscina, só ao arrancar ou numa piscina nova). */
    async getRecent(poolIds) {
      if (poolIds.length === 0) return {}
      const refs = poolIds.map((id) => db.collection(TELEMETRY).doc(id))
      const snapshots = await db.getAll(...refs, { fieldMask: ['recent'] })
      return Object.fromEntries(snapshots.filter((doc) => doc.exists).map((doc) => [doc.id, doc.get('recent')]))
    },

    async getThresholds() {
      const snapshot = await db.collection(SETTINGS).doc(ALERT_THRESHOLDS).get()
      return snapshot.exists ? snapshot.data() : null
    },

    /** Substitui o documento de cada piscina (um por piscina), em batches de 500. */
    async writeTelemetry(readings) {
      for (let start = 0; start < readings.length; start += BATCH_LIMIT) {
        const batch = db.batch()
        readings.slice(start, start + BATCH_LIMIT).forEach((reading) => {
          batch.set(db.collection(TELEMETRY).doc(reading.pool_id), {
            ...reading,
            updated_at: FieldValue.serverTimestamp(),
          })
        })
        await batch.commit()
      }
    },
  }
}

/** Modo de ensaio: piscinas de exemplo e escritas só no terminal. */
export function createDryRunStore() {
  const pools = [
    { id: 'piscina-exemplo-1', client_id: 'cliente-exemplo-1', name: 'Piscina Exterior', treatment_type: 'cloro' },
    { id: 'piscina-exemplo-2', client_id: 'cliente-exemplo-1', name: 'Piscina Interior', treatment_type: 'sal' },
    { id: 'piscina-exemplo-3', client_id: 'cliente-exemplo-2', name: 'Piscina Principal', treatment_type: 'cloro' },
  ]
  return {
    async listActivePools() {
      return pools
    },
    async getThresholds() {
      return null
    },
    async getRecent() {
      return {}
    },
    async writeTelemetry(readings) {
      readings.forEach(({ recent, ...reading }) =>
        console.log(`  [ensaio] pool_telemetry/${reading.pool_id}`, JSON.stringify(reading), `recent: ${recent.length}`),
      )
    },
  }
}
