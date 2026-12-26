import mysql from 'mysql2/promise'

const IDENTIFIER = /^[A-Za-z0-9_]+$/

/** Validate and quote the configured schema name. */
export function databaseName(config) {
  if (typeof config.database !== 'string' || !IDENTIFIER.test(config.database)) {
    throw new Error('math：database 必须是合法的 MySQL 标识符。')
  }
  return `\`${config.database}\``
}

/** Shared connection settings for the question, plan and statistics stores. */
export function createMathPool(config) {
  return mysql.createPool({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    charset: 'utf8mb4',
    waitForConnections: true,
    connectionLimit: 4,
    queueLimit: 0,
    connectTimeout: 5000,
    enableKeepAlive: true,
    dateStrings: true,
    multipleStatements: false,
  })
}

/** Do not leak raw connection details; keep the established "not confirmed saved" wording. */
export function mathStorageError(area, action, error) {
  const code = typeof error?.code === 'string' ? error.code : 'UNKNOWN'
  const hints = {
    ECONNREFUSED: '无法连接 MySQL，请确认服务已启动且 host、port 配置正确',
    ENOTFOUND: '找不到配置的 MySQL 主机',
    ETIMEDOUT: '连接 MySQL 超时',
    PROTOCOL_SEQUENCE_TIMEOUT: 'MySQL 握手或查询超时',
    ER_ACCESS_DENIED_ERROR: 'MySQL 拒绝登录，请检查 user、password 及该账户的权限',
    ER_BAD_DB_ERROR: 'MySQL 数据库不存在或账户无权访问',
    ER_DBACCESS_DENIED_ERROR: 'MySQL 账户无权访问该数据库',
    ER_TABLEACCESS_DENIED_ERROR: `MySQL 账户无权操作${area}表`,
    ER_NO_REFERENCED_ROW_2: '引用的记录不存在或已被删除，请检查关联 ID',
    ER_ROW_IS_REFERENCED_2: '记录正被其他数据引用，不能直接删除',
    ER_DATA_TOO_LONG: '文本超过数据库字段可存储的长度',
  }
  const detail = hints[code] ?? (typeof error?.message === 'string' ? error.message : String(error))
  return new Error(`本地 MySQL ${area}${action}失败（${code}）：${detail}。本次操作未确认成功。`, { cause: error })
}

export function isPassThrough(error) {
  return error instanceof Error && (
    error.name === 'AbortError' ||
    error.name === 'SchemaMigrationRequiredError' ||
    error.name === 'QuestionInputError' ||
    error.name === 'QuestionNotFoundError' ||
    error.name === 'KnowledgePointInputError' ||
    error.name === 'KnowledgePointReferenceError' ||
    error.name === 'PlanInputError' ||
    error.name === 'PlanNotFoundError' ||
    error.name === 'StudyInputError' ||
    error.name === 'StudyReferenceError' ||
    error.name === 'StatisticNotFoundError'
  )
}

/** An existing 0.5 schema needs its explicit migration before new stores touch it. */
export class SchemaMigrationRequiredError extends Error {
  constructor() {
    super('math 数据库仍是旧版考点结构（math_questions.knowledge_point 文字列）：请先停止写入并执行 migrations/003_knowledge_points.sql，再重新启用插件。本次操作未写入 MySQL。')
    this.name = 'SchemaMigrationRequiredError'
  }
}
