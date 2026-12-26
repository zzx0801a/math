// Explicit opt-in only: initialize study tables in an existing LOCAL schema.
// No test in the default suites imports this file, because it must never run
// against production by accident. Example:
//   node test/real-schema-smoke.mjs math_sample
import assert from 'node:assert/strict'
import { normalizeConfig } from '../prompt.js'
import { createQuestionStore } from '../question-store.js'
import { createStudyPlanStore } from '../study-plan-store.js'
import { createStudyStatisticsStore } from '../study-statistics-store.js'

const schema = process.env.MATH_REAL_SCHEMA ?? process.argv[2]
if (!/^math_(sample|fixture|scratch)_[0-9a-f]{8,}$/.test(String(schema))) {
  throw new Error('Refusing to run: pass an existing scratch schema named math_sample_<hex>, e.g. math_sample_a1b2c3d4.')
}
const config = normalizeConfig({
  database: schema, host: process.env.MATH_DB_HOST ?? '127.0.0.1',
  port: Number(process.env.MATH_DB_PORT ?? '3306'), user: process.env.MATH_DB_USER ?? 'root',
  password: process.env.MYSQL_PWD ?? '1234',
})
const questions = createQuestionStore(config)
const plans = createStudyPlanStore(config)
const stats = createStudyStatisticsStore(config)
try {
  await plans.ensureSchema()
  await stats.ensureSchema()
  console.log(JSON.stringify({ initialized: schema, stores: ['math_questions', 'error_reason', 'knowledge_points', 'question_knowledge_points', 'study_plans', 'study_statistics'] }))
} finally {
  await Promise.all([questions.close(), plans.close(), stats.close()])
}
