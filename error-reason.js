/**
 * Reuse an error_reason row with the same reason text or add a new dictionary
 * row using the caller's transaction. The existing table has no unique key on
 * reason, so concurrent first insertions of the same new text are not merged
 * by the database; sequential calls reuse the row by id.
 */
export async function findErrorReasonId(connection, errorReasonTable, reason) {
  const [rows] = await connection.execute(
    `SELECT id FROM ${errorReasonTable} WHERE CAST(reason AS BINARY) = CAST(? AS BINARY) ORDER BY id ASC LIMIT 1`,
    [reason],
  )
  return rows.length === 0 ? null : Number(rows[0].id)
}

export async function findOrCreateErrorReason(connection, errorReasonTable, reason) {
  const existing = await findErrorReasonId(connection, errorReasonTable, reason)
  if (existing !== null) return existing
  const [result] = await connection.execute(
    `INSERT INTO ${errorReasonTable} (reason) VALUES (?)`,
    [reason],
  )
  const id = Number(result.insertId)
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('MySQL 返回了无效的错因记录 id。')
  return id
}
