// Read-only documentation check run explicitly outside the test runner.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { SCHEMA_COMMENTS } from '../schema.js'

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'))
// 001 is the historical 0.4.1 metadata migration. 002 replaces the question
// reason text column with error_reason_id. 003 adds the knowledge-point
// dictionaries/junction and retires the old knowledge_point column.
const migration = readFileSync(new URL('../migrations/001_schema_comments.sql', import.meta.url), 'utf8')
  + readFileSync(new URL('../migrations/002_math_questions_error_reason_fk.sql', import.meta.url), 'utf8')
  + readFileSync(new URL('../migrations/003_knowledge_points.sql', import.meta.url), 'utf8')

assert.equal(manifest.version, lock.version)
assert.equal(manifest.version, lock.packages[''].version)
assert.ok(manifest.files.includes('migrations/*.sql'))
let total = 0
for (const [table, comment] of Object.entries(SCHEMA_COMMENTS.tables)) {
  assert.ok(readme.includes(`| \`${table}\` | ${comment} |`), `README table comment: ${table}`)
  assert.match(migration, new RegExp(`COMMENT\\s*=\\s*'${comment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`), `migration table comment: ${table}`)
  for (const [column, text] of Object.entries(SCHEMA_COMMENTS.columns[table])) {
    assert.ok(readme.includes(`| \`${column}\` | ${text} |`), `README comment for ${table}.${column}`)
    assert.ok(
      migration.includes(`COLUMN \`${column}\``) || migration.includes(`\`${column}\``),
      `migration defines/comments ${table}.${column}`,
    )
    assert.ok(migration.includes(`COMMENT '${text}'`), `migration comment for ${table}.${column}`)
    assert.ok(text.length > 0 && text.length <= 1024, `comment length ${table}.${column}`)
    assert.ok(!/['\\]/.test(text), `comment ${table}.${column} needs no SQL quoting`)
    total += 1
  }
}
assert.equal(total, 32)
console.log(`README, migration and schema metadata agree: ${Object.keys(SCHEMA_COMMENTS.tables).length} tables, ${total} columns; plugin ${manifest.version}.`)
