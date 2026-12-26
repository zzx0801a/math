# math

面向考研数学备考的 DSH 角色插件。当前 profile 启用后，只有属于显示名称以 `math` 开头的工作区的会话，才会收到教师角色指令并使用数学工具：按考研数学老师的方式讲解、批改和规划，同时在本地 MySQL 的同一个 `math` 数据库保存错题、错因与考点字典、一题多考点的关联、学习计划和学习统计。其他工作区继续使用默认助手，不注入该指令，也不提供这些工具。

## 当前提供什么（0.7.0）

- **教师角色**：在原有系统提示词之外追加独立段 `math:teacher-persona`，不删除宿主已有的工具、运行时上下文或审批机制。
- **数据库注释**：六张表共 32 个字段；新建表由 `schema.js`（以及 `003` 迁移）写入表注释和字段注释，全部表、字段的非空中文注释以 `SCHEMA_COMMENTS` 为唯一文本来源。历史文字列的旧注释迁移见 [001_schema_comments.sql](<migrations/001_schema_comments.sql>)，当前完整清单见下文“数据库注释”。
- **按工作区生效**：每次组装系统提示词和列出模型工具时，实时检查会话的工作区归属和显示标题。非目标会话不会收到教师指令和数学工具。
- **自适应教学**：默认先提示；用户要求直接讲解、已尝试但卡住或需要示范时给出完整、可核查的推导。批改时定位最早的实质性错误；长期规划只问关键项。
- **错题持久化**：`math_save_question` 保存新题、正确答案、解析及数据库生成的错误时间；`wrong_answer` 保存错误答案；`error_reason_id` 是可空的 `INT` 外键，直接存 `error_reason.id`，不是错因文字。学生未提供自己的错误解法时，`wrong_answer` 与 `error_reason_id` 都是 SQL `NULL`。`math_update_question` 用于补录错因或更正已有记录，不新建行，也不改首次错误时间。
- **错因字典与外键（0.5.0 新增）**：工具仍接收 `errorReason` 文字；同一事务内按原文复用或新增 `error_reason` 行，以其真实 `id` 写入 `math_questions.error_reason_id` 并返回 `errorReasonId`。外键 `fk_math_questions_error_reason` 为 `ON DELETE RESTRICT`：题目不能指向不存在的错因，不能直接删除被错题引用的错因。清空错题只置外键为 `NULL`，不删字典。已有 0.4.x 库先停插件并执行 [002_math_questions_error_reason_fk.sql](<migrations/002_math_questions_error_reason_fk.sql>)。
- **考点字典与一题多考点（0.6.0 建表；0.7.0 改为仅 ID 关联）**：每道具体题保存前，模型先调用 `math_list_knowledge_points` **按 ID 升序分页读完整个字典，直到 `hasMore=false`**，按同一数学概念复用已有规范考点的 ID（同义/别称不另建，相关但不同粒度不强行合并）。确认缺少合适规范考点时调用新增的 `math_create_knowledge_point` 单独建立一个名称，并采用返回的真实 ID。`math_save_question` / `math_update_question` 的 `knowledgePoints` 必为 **1–10 个已有正整数 ID**（重复去重、升序返回），经 `question_knowledge_points` 关联，返回实际 `{ id, name }`。**保存/更新题目不按名称新增或解析考点，也不再接受名称字符串；创建工具不会自动关联题目。** `math_questions.knowledge_point` 列及旧索引已删除，题目表不存任何考点数据。六表结构不需要新迁移；已有 0.5.0 库仍未执行 003 的先按“考点结构迁移”处理，已到 0.6/0.7 结构的库直接随包重载代码即可。
- **学习计划**：`study_plans` 一行保存一份独立计划（标题、考型、目标分、阶段、完整正文、状态），提供创建、读取、列出、更新和归档工具；没有阶段子表、任务子表、任务进度或改期历史。
- **学习统计**：`study_statistics` 每行保存“对一道已保存题的一次实际学习／复盘记录”，通过真实 ID 关联题目、错因字典与可选计划；提供录入、更正、作废、明细查询和分组汇总，不自动记时或自动从聊天截获学习。
- **可覆盖默认值**：教师设置及本地 MySQL 连接参数在插件 `config` 中配置，没有独立设置页。

当前版本不包含：错题历史浏览／检索／删除、阶段和任务表、学习时长、正确率或活动类型统计、计划完成率、刷题评分、公式计算工具、复习面板、自动联网检索、总结日志或前端查询页面；也**不提供按考点汇总的查询工具或 `groupBy: knowledge_point`**。本次建立的是考点数据和关联结构，供后续考点统计使用。写入 MySQL 不代表模型会自动记得历史错题或进度。

## 安装、启用与停用

包名是 `@local/math`，插件行 ID 与显示名为 `math`。当前 desktop profile 已将它作为本地 bundle 链接到本目录。

1. 在其他环境安装时，使用插件管理的“添加本地插件”或 `plugin_manager` 的 `install_bundle`，目标为 `math` 目录的绝对路径；安装包依赖已在 `package.json` 和 `package-lock.json` 中声明。
2. 在名称以 `math` 开头的工作区新建会话，或使用已关联到该工作区的会话。下一次模型请求会包含教师指令和十三个数学工具。其他工作区不受影响。
3. 在插件管理中停用 `math` 会撤回教师指令和工具，并关闭三个存储各自的连接池；已写入 MySQL 的数据仍保留。重新启用后恢复。**停用插件不等于删除业务数据库。** 修改代码后要重新启用插件以重载运行中的 Host，再用新会话验收。

## 生效范围（工作区）

- **匹配对象**：工作区的显示标题 `Workspace.title`，不是目录路径、工作区 ID、会话标题或消息正文。例如 `mathlearning` 是目标工作区，即使它的物理目录名不同。
- **前缀规则**：区分大小写的字面量前缀匹配 `title.startsWith(prefix)`，不用正则或通配符。默认 `math` 匹配 `math`、`mathlearning`、`math-2027`；不匹配 `Math`、`pre-math`、`my math` 或带前导空格的标题。
- **归属规则**：会话必须被宿主登记到至少一个名称匹配的工作区（`workspace.sessionIds` 包含该会话）。仅把工作目录设在同名文件夹下不够。未关联工作区、未匹配或无法判断的会话不会获得教师指令及数学工具。
- **动态变化**：名称和归属每次实时读取，不缓存。工作区改名或会话迁移后，后续模型步骤启用或撤回教师指令和工具；已经生成的历史消息不会被改写。模型会看到系统撤回通知，但不会看到教师指令正文。
- **权限边界**：这是角色与工具可见性控制，不是文件系统或数据库账户隔离。插件在当前 profile 全局加载，非目标会话看不到这些工具，原生工具注册表会拒绝调用，工具执行体也会再次检查。越过范围检查之前不访问 MySQL。

## 配置

通过配置加载器读取 `math` 行的 `config`。要覆盖默认值，在**当前 profile 的用户补丁**（插件管理编辑时落到的用户层）追加按 `id` 定位的整段覆盖；不要直接修改包内默认补丁。覆盖会替换整个 `config`，只省略与默认值一致的字段。

| 字段 | 默认值 | 合法值 | 作用 |
|---|---|---|---|
| `workspacePrefix` | `math` | 非空字符串，最多 100 字符（去除首尾空白） | 仅对标题以此字面量开头的工作区启用。要全局停用请关闭插件。 |
| `database` | `math` | 英文字母、数字、下划线，最多 64 字符 | 唯一的业务 MySQL schema；六张表全部放在这里，不新增数据库配置。 |
| `host` | `127.0.0.1` | 非空字符串，最多 255 字符 | MySQL 主机。 |
| `port` | `3306` | 1–65535 的整数 | MySQL TCP 端口。 |
| `user` | `root` | 非空字符串，最多 100 字符 | 建库、建表、读写业务表的账户。 |
| `password` | `1234` | 字符串，最多 1024 字符 | 该账户口令；本地开发便利按需求直接写入配置。它是明文、不是凭据保险箱，不要分享含真实口令的定制配置。 |
| `subject` | `未指定` | `未指定`、`数学一`、`数学二`、`数学三` | 默认考型，不擅自假设。 |
| `targetScore` | 未设置 | `1`–`150` 的整数，或省略／`null` | 数学单科目标分，不是四科总分。 |
| `stage` | `未指定` | `未指定`、`基础`、`强化`、`冲刺` | 调整讲解和训练侧重点。 |
| `style` | `引导` | `引导`、`精讲` | 引导：先提示再按需展开；精讲：默认完整分步。 |
| `context` | 空 | 不超过 500 字符 | 可选的学习背景，只作参考，不覆盖当前对话。 |

教师字段别名：科目 `数一/数二/数三/math1/math2/math3`；阶段 `基础阶段/强化阶段/冲刺阶段`；风格 `guided/detailed`。

在当前 profile 的用户补丁中完整覆盖的示例：

```yaml
- id: math
  config:
    workspacePrefix: math
    database: math
    host: 127.0.0.1
    port: 3306
    user: root
    password: '1234'
    subject: 数学二
    targetScore: 110
    stage: 强化
    style: 引导
    context: 每天可用两小时，线性代数特征值部分需要加强。
```

非法枚举、未知字段、越界／非整数 `port`／`targetScore`、空或越界的前缀会让插件激活时抛出中文错误，不悄悄回退。省略可选字段采用默认值。保存补丁后由 DSH 重载；若没有自动应用，请重启应用。

## MySQL 存储

- 默认连接 `127.0.0.1:3306`，`root`／`1234`，数据库 `math`；MySQL `9.7.0`，`utf8mb4`、`utf8mb4_0900_ai_ci`、InnoDB、`DATETIME(3)`。开发用明文 root 口令不适合公网或不受信环境。
- 插件加载本身不连接数据库。服务启动时创建连接池，不预先查询 MySQL；错题（含考点字典和中间表）、计划、统计各有独立连接池和单飞、延迟、幂等初始化；首次实际操作时才用 `CREATE DATABASE IF NOT EXISTS` 与 `CREATE TABLE IF NOT EXISTS` 准备表。三者共享连接参数但也共享 `math` schema，因此共享 `math` 数据库；统计初始化会确保它依赖的题目、考点/错因、计划表存在。
- 插件初始化只执行 `CREATE ... IF NOT EXISTS`，不会把旧库自动改成新结构，不会自动执行迁移。**0.5.0 的旧库必须先执行 `003`**：三个存储（含打印识别的考点列表的只读查询）在未迁移时统一返回提示执行 `003_knowledge_points.sql` 的错误，不写数据、不把旧库悄悄当作新库。全部六张表的全新环境由 `schema.js` 按依赖顺序建表（`error_reason`、`knowledge_points` → `math_questions` → `question_knowledge_points`，计划/统计）。`error_reason.reason` 保持 `TEXT`（最多 65535 字节），错题工具仍按 `20000` JS 字符上限接收错因文字，去除首尾空白后精确匹配或新增，不截断。
- 所有业务值用预处理占位符绑定；数据库名受标识符白名单限制。连接拒绝、认证失败、约束失败等作为工具错误返回，不假报成功，也不另建替代存储。写操作错误文案为“本地 MySQL <错题|学习计划|学习统计><操作>失败（错误码）：…。本次操作未确认成功。”
- 实际数据库初始化与数据验收要以本机 MySQL 为准；测试库结构不能替代正式库核查。
- 新库建表时一并写入简洁的 `TABLE_COMMENT` 与 `COLUMN_COMMENT`；`IF NOT EXISTS` **不会**为已存在的表补注释。当前真实库由 `003` 建两张新表并删除旧考点列；历史 `001`/`002` 只用于升级旧版本，见下文。

### 数据库注释

以下为 `schema.js` 中 `SCHEMA_COMMENTS` 的同一份中文注释。`003_knowledge_points.sql` 新建的 `knowledge_points`、`question_knowledge_points` 及字段带同样注释；旧四表的注释在 `001`/`002` 已补齐。对象名带反引号，注释用于理解字段，不代替约束或工具校验；`comments.check.mjs` 机械核对 README、DDL/迁移与 `SCHEMA_COMMENTS` 一致。

| 表 | 表注释 | 字段数 |
|---|---|---:|
| `math_questions` | 错题表：保存题目、答案、解析及当前错因 | 10 |
| `error_reason` | 错因字典表：保存可复用的错误原因 | 2 |
| `knowledge_points` | 考点字典表：保存可复用的规范考点 | 2 |
| `question_knowledge_points` | 题目考点关联表：一行表示一道题的一个考点 | 2 |
| `study_plans` | 学习计划表：一行保存一份完整计划 | 9 |
| `study_statistics` | 学习统计表：一行记录对一道题的一次学习或复盘 | 8 |

#### `math_questions` 字段注释

| 字段 | 字段注释 |
|---|---|
| `id` | 错题 ID，自增主键 |
| `question` | 题目原文（含条件、选项与分问） |
| `correct_answer` | 经核验的正确答案 |
| `analysis` | 完整关键解析与必要推导 |
| `error_time` | 错题首次入库时间（数据库本地时钟生成） |
| `wrong_answer` | 学生实际提供的错误答案或关键错误式，可为空 |
| `error_reason_id` | 当前错因关联的 error_reason.id，可为空（空不代表答对） |
| `created_at` | 首次创建时间（数据库生成） |
| `updated_at` | 最后更新时间（数据库自动维护） |

#### `error_reason` 字段注释

| 字段 | 字段注释 |
|---|---|
| `id` | 错因 ID，自增主键 |
| `reason` | 错因文字，可被错题与学习统计复用关联 |

#### `knowledge_points` 字段注释

| 字段 | 字段注释 |
|---|---|
| `id` | 考点 ID，自增主键 |
| `name` | 规范考点名称，唯一 |

#### `question_knowledge_points` 字段注释

| 字段 | 字段注释 |
|---|---|
| `question_id` | 关联的错题 ID |
| `knowledge_point_id` | 关联的考点 ID |

#### `study_plans` 字段注释

| 字段 | 字段注释 |
|---|---|
| `id` | 计划 ID，自增主键 |
| `title` | 计划标题 |
| `subject` | 考型：未指定/数学一/数学二/数学三 |
| `target_score` | 数学单科目标分（1-150），可为空 |
| `stage` | 当前阶段：未指定/基础/强化/冲刺 |
| `plan_content` | 完整计划正文（含阶段建议、学习方法与注意事项） |
| `status` | 计划状态：草稿/进行中/暂停/已完成/已归档 |
| `created_at` | 首次创建时间（数据库生成） |
| `updated_at` | 最后更新时间（数据库自动维护） |

#### `study_statistics` 字段注释

| 字段 | 字段注释 |
|---|---|
| `id` | 学习统计 ID，自增主键 |
| `plan_id` | 关联的学习计划 ID，可为空；计划删除时置空 |
| `question_id` | 关联的错题 ID，非空 |
| `error_reason_id` | 关联的错因 ID，可为空（空不代表答对） |
| `note` | 可选学习备注，可为空 |
| `recorded_at` | 首次入库时间（数据库生成，非实际学习日期） |
| `updated_at` | 最后更新时间（数据库自动维护） |
| `voided_at` | 作废时间；非空表示已作废且默认不计入统计 |

说明：注释里的“可为空”指 SQL `NULL`，与空字符串不同。`003` 后真实 `math` 的六张表、32 列均有非空注释；没有为索引、外键约束单独添加注释，它们仍由各自的名称和规则说明。

### `math_questions`：错题表（0.6.0 起无考点列）

| 字段 | 类型与含义 |
|---|---|
| `id` | `BIGINT UNSIGNED` 自增主键，错题 ID。 |
| `question` | `MEDIUMTEXT NOT NULL`，原题面及条件、选项、分问。 |
| `correct_answer` | `MEDIUMTEXT NOT NULL`，经核验的正确答案。 |
| `analysis` | `MEDIUMTEXT NOT NULL`，完整关键解析。 |
| `error_time` | `DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)`，错题首次入库时间，由数据库会话本地时钟生成，不接收模型时间。 |
| `wrong_answer` | `MEDIUMTEXT NULL`，仅学生实际提供错误解法时保存错误结论或关键错误式；否则 `NULL`。 |
| `error_reason_id` | `INT NULL`（有符号，与 `error_reason.id` 类型一致），FK → `error_reason(id)`，`ON DELETE RESTRICT`。可为空表示未关联错因；空不代表答对。它直接保存错因 ID，不再保存错因文字。 |
| `created_at`、`updated_at` | `DATETIME(3)`，数据库生成，更新时 `updated_at` 自动变化。 |

另有按 `error_time`、`error_reason_id` 的普通索引；外键名 `fk_math_questions_error_reason`。数学文本保留内部 LaTeX 反斜杠、换行和 UTF-8 字符，只有首尾空白被去掉。错误时间表示首次入库时间，不等于学生实际做错的时间。读题与错因文字用 `JOIN error_reason r ON r.id = q.error_reason_id`，无错因的 LEFT JOIN 结果为空，不要用 `0` 或空串作为无错因值。**`knowledge_point` 文字列及其 `idx_math_questions_knowledge_point` 索引在 `003` 中已删除**，题目无任何单列考点字段。

### `error_reason`：错因字典（已有；插件建表、查询与新增）

真实库中由用户建立并调整，当前结构如下；全新临时库由插件以 `IF NOT EXISTS` 建同形表。

| 字段 | 类型与含义 |
|---|---|
| `id` | `INT NOT NULL AUTO_INCREMENT` 主键，错因 ID。 |
| `reason` | `TEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NULL`，错因文字。 |

- `error_reason` 不属于某一道题，可被多道题、多条统计复用；`math_questions.error_reason_id` 和 `study_statistics.error_reason_id` 都引用 `error_reason.id`，删除规则都是 `RESTRICT`。字典没有全局唯一文字索引。
- 保存或更新带非空错因时，在同一事务中先用二进制原文精确匹配 `reason` 查找最小 `id`，找不到才向 `error_reason` 插入一行，再把该真实 ID 写入题目的 `error_reason_id` 外键列；返回结果与读回均取已存外键。来源文字首尾空白按现有规则去除。清空或不提供错解时外键与 `wrong_answer` 都为 `NULL`，不新增字典行。
- 更新题目时只改提供的字段；更换错因会解析成（复用或新增的）真实 ID 并写入 `error_reason_id`，旧字典行保留。只改其他字段不改当前外键，返回当前关联 ID。两错误字段仍必须成对传入；一起传 `null` 只解除错题关联。实际习题与错因文字 JOIN 时读取字典最新 `reason`，所以字典文字被其他系统修改后显示会更新，但 ID 不变；被题或统计引用的字典行受 `RESTRICT` 保护，不能直接删除。
- 字典插入失败会回滚本次事务；若触发器等导致题目更新失败也不会提交字典改动。外键由数据库校验，非法 ID 的写题尝试直接拒绝，不依赖工具层猜测。
- **并发限制**：未加唯一约束。两事务首次写入同一个新错因仍可能各自产生字典行；后续新写入按最小 ID 复用其中一行。需要严格并发去重时应另行设计规范化哈希列与唯一索引。

### `knowledge_points`：考点字典（0.6.0 新建）

一行代表一个有规范名称的考点，可关联多道题，也可暂无关联。

| 字段 | 类型与约束 | 含义 |
|---|---|---|
| `id` | `INT UNSIGNED AUTO_INCREMENT` 主键 | 考点 ID。 |
| `name` | `VARCHAR(255) NOT NULL`，`utf8mb4`、`utf8mb4_0900_ai_ci` | 唯一的规范考点名称。`uq_knowledge_points_name(name)` 为唯一索引；长中文/Emoji 按数据库字符计不超过 255。 |

- 只有 `math_create_knowledge_point` 写考点字典。它每次接收一个名称 `name`、去首尾空白后 1–255 字符；插件尝试 `INSERT`，正常提交时 `created=true, knowledgePoint={id,name}`。唯一索引 `utf8mb4_0900_ai_ci` 使同名或排序规则等价写法（如大小写、重音、全半角括号）触发重复键，插件回滚单条失败语句、只读回已有 `{id, name}` 并返回 `created=false`，不写重复行、不合并近义词。语义同义但文字不等价的名称仍可能并存，需模型谨慎选择和一个概念一个规范名。
- **模型驱动，但保存只认字典里已有的 ID**：保存/更新在同一事务检查所有去重 ID 均存在，读回字典规范名称；任一 ID 缺失则拒绝整次操作，不自动建字典项、不跳过该项。相同的有效 ID 可在同题重复输入或跨题共用，关联每条题目—考点配对只写一次；返回 `{ id, name }` 按字典 ID 升序。字典与中间表均不做硬删除，外键 `RESTRICT` 阻止删除仍被引用的考点；未被引用的字典项也保留以复用历史命名。没有改名/删除/合并/别名管理工具。
- 名称是当前规范字典值；若有其他运维直接修改 `knowledge_points.name`，错题关联查询和统计的显示会同步更新，ID 不变。字典的规范拼写由首次成功创建决定；之后用大小写、重音等排序等价写法调用创建工具只是复用返回原拼写，不会另存该拼写。如需不同规范名，应后续实现明确的管理工具而非在普通出题中改名。

### `question_knowledge_points`：题目—考点中间表（0.6.0 新建）

一行只表示一道题关联一个考点；一题有 N 个考点就有 N 行。`question_id`、`knowledge_point_id` 均非空、无自增列，题目和考点都没有在自身表里存对方的数组。

| 字段 | 类型与约束 | 含义 |
|---|---|---|
| `question_id` | `BIGINT UNSIGNED NOT NULL` | FK → `math_questions(id)`，`ON DELETE RESTRICT ON UPDATE RESTRICT`，约束名 `fk_qkp_question`。 |
| `knowledge_point_id` | `INT UNSIGNED NOT NULL` | FK → `knowledge_points(id)`，`ON DELETE RESTRICT ON UPDATE RESTRICT`，约束名 `fk_qkp_knowledge_point`。 |

主键 `(question_id, knowledge_point_id)` 防止重复配对；反向索引 `idx_qkp_knowledge_point(knowledge_point_id, question_id)` 支持按考点查题目。应用层拒绝名称字符串、非整数项、空数组、零/负数、小数、超出 `INT UNSIGNED` 范围、超 10 项及不存在的 ID；数据库层以类型、唯一键、主键与外键兜底。新增/更新错题时读取已有考点、插入题目及各关联在同一个 MySQL 事务，失败整体回滚；更新题目的 `knowledgePoints` 是完整替换该题集合（在锁定题目行后只替换该题关联），固定字典 ID 顺序返回；省略不改集合，仅重排或重复同一集合不改关联也不更新 `updated_at`，集合实际变化时更新该题 `updated_at`，`error_time` 不变。更新不存在的题目不建考点或关联。

### `study_plans`：计划主表（0.4.0 新建）

一行代表一份独立、完整的计划。创建后直接更新同一行；不硬删除，归档用 `status='已归档'`。

| 字段 | 类型与约束 | 含义 |
|---|---|---|
| `id` | `BIGINT UNSIGNED AUTO_INCREMENT` 主键 | 计划 ID。 |
| `title` | `VARCHAR(255) NOT NULL` | 计划标题，去除首尾空白后非空。 |
| `subject` | `VARCHAR(16) NOT NULL DEFAULT '未指定'` | 考型：`未指定`、`数学一`、`数学二`、`数学三`。 |
| `target_score` | `SMALLINT UNSIGNED NULL DEFAULT NULL` | 数学目标分 `1–150`，可空；CHECK 约束 `target_score IS NULL OR target_score BETWEEN 1 AND 150`。 |
| `stage` | `VARCHAR(16) NOT NULL DEFAULT '未指定'` | 当前阶段：`未指定`、`基础`、`强化`、`冲刺`。 |
| `plan_content` | `MEDIUMTEXT NOT NULL` | 完整计划正文，上限 `100000` 个 JS 字符；保存阶段建议、学习方法和注意事项。 |
| `status` | `VARCHAR(16) NOT NULL DEFAULT '草稿'` | `草稿`、`进行中`、`暂停`、`已完成`、`已归档`。 |
| `created_at`、`updated_at` | `DATETIME(3)`，默认 `CURRENT_TIMESTAMP(3)` | 首次创建／最后更新，数据库本地时间；`updated_at` 自动更新。 |

索引：`idx_study_plans_status(status)`。**没有** `start_date`、`exam_date`、`daily_available_minutes` 字段，也没有阶段、任务、进度、改期历史表。`status` 是整份计划的一个手工维护值，不能由统计记录数推算完成率。

### `study_statistics`：学习统计表（0.4.0 新建）

一行 = 对一道已入库题目的一次实际学习／复盘记录。同一道题多次学习可多行；一次学习涉及多道题时应分别记录。

| 字段 | 类型与约束 | 含义 |
|---|---|---|
| `id` | `BIGINT UNSIGNED AUTO_INCREMENT` 主键 | 学习统计记录 ID。 |
| `plan_id` | `BIGINT UNSIGNED NULL` | 可选，FK → `study_plans(id)`，`ON DELETE SET NULL`。若不关联计划或计划被删除则为 `NULL`。 |
| `question_id` | `BIGINT UNSIGNED NOT NULL` | FK → `math_questions(id)`，`ON DELETE RESTRICT`。记录必有真实题目。 |
| `error_reason_id` | `INT NULL`（有符号，与字典主键一致） | FK → `error_reason(id)`，`ON DELETE RESTRICT`。可空表示未关联错因，**不表示答对或错误次数**。 |
| `note` | `MEDIUMTEXT NULL` | 可选补充备注，最多 `20000` 个 JS 字符，首尾去空白；空为 `NULL`。 |
| `recorded_at` | `DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)` | 数据库生成的首次入库时间，不接受模型自报时间。**是入库时间，不是实际学习日期。** |
| `updated_at` | `DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)` | 自动更新时间。 |
| `voided_at` | `DATETIME(3) NULL DEFAULT NULL` | 作废时间；误录／重复保留原行但默认排除出查询和汇总；重复作废保留首次时间。 |

索引：`(plan_id, recorded_at)`、`(question_id, recorded_at)`、`(error_reason_id)`、`(recorded_at)`。外键名：`fk_study_statistics_plan`、`fk_study_statistics_question`、`fk_study_statistics_error_reason`。

**没有** `study_date`、`duration_seconds`、`activity_type`、`answer_result` 字段，也不增加考点列。不存储学习时长、实际学习日、活动类型、正确率、得分或计划任务；查询统计只返回入库记录条数，并明确说明口径，不能把这些数字表述为学习时长、总题数、正确率或计划完成率。

`study_statistics` 通过 `question_id` 经 `question_knowledge_points` 联到当前题目全部考点；多标签的一个学习记录可以计入多个考点，各组相加可能大于总记录数。当前不对这种重叠求和的百分比，也不提供考点汇总工具。后续 SQL 口径与例子见“后续可扩展方向”前的考点查询说明。

## 模型工具

全部十三个工具只对匹配的 `math*` 工作区可见；工具返回成功后才可声称已保存、更新或作废。考点有独立只读列表和单条创建工具，保存/更新题目不会写字典；其余工具为错因/计划/统计查询与写入。

### 错题与错因

- `math_save_question`：必填 `question`、`correctAnswer`、`analysis`、`knowledgePoints`；`wrongAnswer`、`errorReason` 同时提供或省略，空时 `wrong_answer`／`error_reason_id` 落库为 `NULL`。返回 `{ ok, id, errorTime, hasErrorDetails, errorReasonId, knowledgePoints }`，`errorReasonId` 是字典 ID，`knowledgePoints` 是实际关联的 `[{ id, name }]`，不是题目 ID/单个考点 ID。即使学生只要答案也要先求完整解并保存；无法核验不编造解析。
- `knowledgePoints`（保存必填、更新可选）必须是 **1–10 项已有正整数考点 ID**；数字字符串、名称、逗号拼接列表、旧 `knowledgePoint` 单字符串参数、null、空数组、零/负数、小数、对象或超出字段范围的值均拒绝，合法重复去重。ID 只能来自实际查询/创建返回，不能凭近义名称猜 ID。保存前同事务检查所有 ID 存在，不存在不写题、错因或字典；一题可多考点，实际返回 `{id, name}`。
- `math_update_question`：按正整数 `id` 局部更新，至少改一个字段（`question`、`correctAnswer`、`analysis`、`knowledgePoints`、`wrongAnswer`/`errorReason` 成对）；不新建行或考点、不改 `error_time`；不存在报错；一并返回当前 `errorReasonId`（题目无错因则为 `null`）及当前全部 `knowledgePoints`（按字典 ID 升序，省略考点参数也返回当前值）。传入 `knowledgePoints` **是整题 ID 集合替换而非追加**，例如原关联 `[1, 3]`，更新为 `[2]` 后只关联已有字典 ID 2（原字典行保留）；省略保持原关联。工具层不接受传 `errorReasonId` 直接替换错题错因；更正传实际文字，由插件解析为真实字典 ID。
- `math_list_knowledge_points`：只读读取已有字典，**每次保存或更新题目之前读完全部条目**。`limit` 可选整数 1–100，默认 50；`offset` 可选非负整数，默认 0，按 `id` 升序稳定分页。返回 `{ ok, knowledgePoints: [{ id, name }], count, total, nextOffset, hasMore }`；`count` 本页数量、`total` 字典总条目数，`hasMore=true` 时 `nextOffset=offset+count` 用其取下一页，读完/本页为空时 `hasMore=false, nextOffset=null`。`total/hasMore` 以一致读取快照计算。删除旧 `query` 文本片段搜索，避免仅看一页或搜索漏项就断言不存在；不返回题目、统计或错误率，不创建或改数据。
- `math_create_knowledge_point`：只在读完全部字典、确认没有同一数学概念的已有条目后，单独新增一个规范名称。参数仅 `{ name }`（一个字符串，去首尾空白后 1–255 字符），不接受数组/对象/ID 或额外字段。返回 `{ ok, created, knowledgePoint: { id, name } }`；`created=true` 是新插入，`false` 是唯一约束下已有排序等价条目的 ID/原规范名，不重复入库。唯一索引保证并发创建同名只落一行；它不判断同义不同文字，也不建立别名或合并。创建后须用真实 ID 保存/更新题目，本工具自身不创建题目、不自动添加关联。
- 一条消息里各道独立题目各建一行；同一题干的小问合并一行；多轮提示、追问、分步求解只留一行。问候、纯概念问答、规划不建档。
- 只在学生实际提供错误尝试时填两字段；教师自己推演的错误不算。工具结果为准；没有错题历史查询工具，不能假称已读过往记录。

### 学习计划

- `math_create_study_plan`：仅在已给出计划且用户明确要求或确认保存时调用。必填 `title`、`planContent`；选填 `subject`、`targetScore`、`stage`、`status`；省略默认 `未指定`／`未指定`／`草稿`，`targetScore` 默认 `null`。返回新计划 `#id` 和保存后的全部字段。
- `math_update_study_plan`：必传已有 `id` 及至少一个待改字段；`targetScore` 可传 `1–150` 或 `null` 清除。同 id 原地更新，不保留变更历史；归档改 `status='已归档'`。
- `math_get_study_plan`：按 `id` 返回完整计划正文及时间戳；不存在报错。
- `math_list_study_plans`：可按 `status` 筛选，`limit` 为 `1–50`（默认 `10`），最近更新倒序；返回摘要（不含 `planContent`）与本页数 `count`、全部匹配总数 `total`。

### 学习统计

- `math_record_study`：只有在用户明确汇报实际学习／复盘了某道题时调用，不因普通解题、讲解或 `math_save_question` 自动记录。必填 `questionId`（真实已保存题目 ID，未保存先保存该题）；选填 `planId`（真实已有计划 ID 或 `null`）、`note`、错因二选一表达：`errorReasonId`（已有字典 ID 或 `null`）、`errorReason`（真实错因文字最多 `20000` 字符，按原文查找或新增字典，`null`/空串表示不关联）、或两者均不传（不关联）。`errorReasonId` 与 `errorReason` 同时传会被拒绝。任何显式给出的空 ID/不存在 ID 都会拒绝整个写入，不会隐式创建错因。返回新记录含实时字典文字。该工具不接收考点参数，统计的考点来自当前 `questionId` 的中间表关联；题目的多个考点都自动适用于该题的统计。
- `math_update_study_record`：必传未作废记录 `id`，至少一个待改字段：`planId`、`errorReasonId`、`errorReason`、`note`。只能更正计划关联、错因、备注；不能改 `questionId` 或 `recorded_at`，不新增行。错因同样 ID/文字二选一；清除 association 用 `null`。已作废记录拒绝更正。更正时若改成新的真实错因文字，会复用／新增字典行。
- `math_void_study_record`：按 `id` 把未作废记录标为作废并保留原行；重复调用幂等且保留首次 `voidedAt`。仅用于误录／重复；不删除关联题目、错因、计划。作废后重新学习要录新行，不恢复旧行。
- `math_list_study_records`：可按 `questionId`、`planId`（可为 `null` 查未关联）、`errorReasonId`（可为 `null` 查未关联）、`from`/`to` 组合筛选。时间筛选针对 **`recorded_at` 入库时间**，格式 `YYYY-MM-DD HH:MM:SS[.mmm]`，含边界，按数据库会话本地时区；`from` 不晚于 `to`。默认 `includeVoided=false`（只看有效），可设 `true` 包含作废；`limit` 默认 `10`，范围 `1–50`，最新在前；返回 `records`、本页 `count`、全部匹配 `total`。
- `math_study_summary`：与明细相同筛选（但总是只计未作废，无 `includeVoided`）。`groupBy='none'`（默认）仅返回 `totalRecords` 与空 `groups`；可改为 `question`、`error_reason`、`plan`，返回按记录条数降序的分组 `{ key, label, count }`，`key=null` 为未关联组。**`question` 分组的 `label` 现在取题目原文前 80 字**（0.6.0 删除考点列后不再读旧 `knowledge_point`，超出加省略号，仅用于显示分组），`error_reason` 取字典错因文字前 80 字，`plan` 取计划标题前 80 字。不接受 `groupBy: knowledge_point`：按考点汇总留待后续明确实现。最多展示前 `100` 组，超过时 `truncated=true`，`totalRecords` 仍是全部匹配条数。只列出有记录的键，未出现不表示零次，除非已知道该键没有匹配记录。

### 考点相关只读 SQL（供核对与后续统计参考，未封装成模型工具）

```sql
-- 一道题当前的全部考点
SELECT q.id AS question_id, k.id AS knowledge_point_id, k.name
FROM math.math_questions q
JOIN math.question_knowledge_points qkp ON qkp.question_id = q.id
JOIN math.knowledge_points k ON k.id = qkp.knowledge_point_id
ORDER BY q.id, k.id;

-- 每个考点已保存的题目数（与错题数/错误率不同）
SELECT k.id, k.name, COUNT(qkp.question_id) AS question_count
FROM math.knowledge_points k
LEFT JOIN math.question_knowledge_points qkp ON qkp.knowledge_point_id = k.id
GROUP BY k.id, k.name ORDER BY question_count DESC, k.id;

-- 每个考点当前归属下的有效学习记录数：一条多标签学习记录在各个关联考点分别计入，
-- 各组相加可能大于总记录数；排除已作废；不计算时长或正确率。
SELECT k.id, k.name, COUNT(DISTINCT s.id) AS valid_study_records
FROM math.knowledge_points k
LEFT JOIN math.question_knowledge_points qkp ON qkp.knowledge_point_id = k.id
LEFT JOIN math.study_statistics s ON s.question_id = qkp.question_id AND s.voided_at IS NULL
GROUP BY k.id, k.name ORDER BY valid_study_records DESC, k.id;
```

## 工作方式

- 首次接触数学问题或复习请求时，老师按需确认考型、目标、时间、薄弱点；单题可直接作答，不强迫填写档案。
- 具体题目默认引导，但尊重“直接讲”“只要答案”等明确偏好；输出使用自然中文和 Markdown / LaTeX。
- 学生提交解答时先定位最早错误，再解释错因并给最小修正，不夸大符号笔误。
- 非数学问题正常回答，不强行拉回数学。
- 对话中用户明确的更正优先于插件默认值；持久化的计划、错题和统计字段只来自成功工具调用。模型驱动写库，上下文压缩或重开后依赖工具查询已保存数据，不自动保持记忆。

## 开发与验证

运行时要求 DSH `^0.3.0-rc.4`，针对 `0.3.0-rc.4` 开发。宿主服务 `systemPrompt`、`workspaceRegistry`、`tools` 声明在 `inject`；唯一 npm 运行依赖是固定的 `mysql2@3.27.0`，锁文件保留用于可重现安装。

```powershell
Set-Location math
npm ci --registry=https://registry.npmjs.org/
npm test
npm run test:integration
```

- `npm test` 执行 `test/*.test.js` 共 29 项，覆盖配置默认值／校验、教师提示词（全量分页、同义复用与粒度边界、单独创建、仅 ID 写入）、工作区匹配、工具来源、13 工具真实 DSH 原生注册和参数 schema（旧 `knowledgePoint`、名称数组、字符串/逗号列表、类型错误、空数组/超限均由 schema 或双半校验拒绝）、错误与考点字典、计划、统计及临时 MySQL 集成；需要本机测试 MySQL 可用。`node test/comments.check.mjs` 只读核对 README、`SCHEMA_COMMENTS` 与 DDL/迁移中的注释一致（6 表 32 列、版本一致）。
- `npm run test:integration` 对三个集成文件共 **17 项**：原错题/错因 8 项、原学习计划与统计 7 项、考点专属 2 项，都使用独立临时库 `math_test_<pid>_<随机>`，只操作自建库并在清理阶段删除，绝不指向正式 `math`。测试不替代真实模型调用验收。
- `test/persistence.integration.test.js` 验证 0.6 数据结构的无旧考点列/索引、类型/唯一键/外键保持；0.7 仅 ID 的数组与单名称校验，保存/更新不会新增字典行或接受名称、缺失 ID 不写题目/错因/字典；单条创建的大小写、重音、全半角等价 `created=false` 返回原规范名，255/256 UTF-16 边界；分页每页 ID/数量/nextOffset/hasMore/尾页空页；多考点共享、局部更新保留、替换只影响一题、更新时间；统一错误、文本保真/注入/NULL、取消/连接失败、错因回归、旧结构 003 拒绝。[002 历史迁移](<migrations/002_math_questions_error_reason_fk.sql>) 仍验证幂等与映射。
- `test/study.integration.test.js` 验证六表结构、注释、计划/错因/统计原有语义、**统计 `groupBy: 'question'` 标签取题目原文而不访问已删考点列**、字典复用与 20000 错因、旧 0.4.1 `001` 注释迁移的独立历史夹具、统计按 `recorded_at` 筛选与作废重算、工具范围/取消/连接故障隔离；旧结构下三个存储初始化均被迁移守卫拒绝。
- `test/knowledge-points.integration.test.js` 从真实 0.4.1 DDL 加当前 `001`、`002`（在隔离库中执行）得到 0.5.0 夹具，再执行 `003`：未登记旧文字/行导致拒绝且旧列保留；完成正式映射后只有 id=2 的三条规范关联、旧字段/索引删除、其它列/行/计划/统计/错因与时间戳保留、重复执行无副作用、迁移后用仅 ID 更新/保存且不写字典、分页及单条创建正常；另验证显式创建的触发器失败整事务回滚、并发首次同名插入只留一条、并发保存使用同一组 ID 不新增字典行、并发更新同题不留下半套或重复关联。

### 正式库初始化

代码模块：`schema.js` 定义六张表的幂等 DDL 及旧结构迁移守卫；`question-store.js` 在事务中维护题目、`error_reason`（经 `error-reason.js`）与**只读校验已有考点 ID**，另提供独立的 `createKnowledgePoint` 和一致快照分页 `listKnowledgePoints`；`knowledge-points.js` 做名称/ID 数组/分页校验及已有 ID 查询，没有按名称解析插入的方法；`study-plan-store.js`、`study-statistics-store.js` 为独立存储；`study-validation.js`、`study-plan-validation.js` 是参数校验；`question-tools.js` 是错题/考点工具声明与渲染；`study-tools.js` 是计划/统计工具；`storage.js` 共享连接池与错误翻译。三个存储在真实 `math` 下操作，无新增数据库配置；`package.json`、lockfile、locales 为 `0.7.0`，六表结构及 `error_reason_id` 错因流程不变，不需要 004 迁移。

验收时可直接查看：

```sql
USE math;
SHOW TABLES;
SHOW CREATE TABLE knowledge_points;
SHOW CREATE TABLE question_knowledge_points;
SHOW CREATE TABLE study_plans;
SHOW CREATE TABLE study_statistics;
SHOW CREATE TABLE math_questions;
SELECT id, title, subject, target_score, stage, status, created_at, updated_at FROM study_plans ORDER BY id DESC;
SELECT s.id, s.plan_id, s.question_id, s.error_reason_id, r.reason AS error_reason,
       s.note, s.recorded_at, s.updated_at, s.voided_at
FROM study_statistics s LEFT JOIN error_reason r ON r.id = s.error_reason_id
ORDER BY s.id DESC;
```

改代码后用插件管理重新启用 `@local/math`，让运行中 Host 重新加载；新增依赖或重载无效时重启应用，再用新会话验收。不要手改 profile 的 `package.json` 或 `cordis.patch.yml` 模拟安装。

验收时可核对六张表、32 个非空注释、关联无孤儿，并检查原来 `math_questions.knowledge_point` 与旧索引已消失：

```sql
USE math;
SELECT TABLE_NAME,TABLE_COMMENT FROM information_schema.TABLES WHERE TABLE_SCHEMA='math' ORDER BY TABLE_NAME;
SELECT COUNT(*) AS cols, SUM(COLUMN_COMMENT='') AS uncommented FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='math';
SELECT COUNT(*) AS legacy_cols FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='math' AND TABLE_NAME='math_questions' AND COLUMN_NAME='knowledge_point';
SELECT q.id AS question_id,k.id AS point_id,k.name FROM math.math_questions q JOIN math.question_knowledge_points qkp ON qkp.question_id=q.id JOIN math.knowledge_points k ON k.id=qkp.knowledge_point_id ORDER BY q.id,k.id;
SELECT COUNT(*) AS questions_without_point FROM math.math_questions q LEFT JOIN math.question_knowledge_points qkp ON qkp.question_id=q.id WHERE qkp.question_id IS NULL;
```

### 考点结构迁移（0.5.0 → 0.6.0；0.7.0 无结构变更）

1. **先停用 `math` 插件并备份当前 `math` 库**（例如 `mysqldump --single-transaction ... math > backup.sql`）；确保没有其他写入者。`003` 不指定库名，必须由客户端选中当前 `math`，UTF-8 连接。脚本不会自动运行，也不会回退到旧结构写入。
2. 使用客户端 `<` 重定向执行迁移（不要用 `-e "SOURCE ..."`，该客户端不接受；PowerShell 由 `cmd /c` 处理重定向）：

   ```powershell
   cmd /c '"C:\development\MySQL Server 9.7\bin\mysql.exe" --protocol=TCP -h 127.0.0.1 -P 3306 -u root -p --default-character-set=utf8mb4 math < "C:\development\agent\deepseek\plugin\math\migrations\003_knowledge_points.sql"'
   ```

3. `003` 先校验 `fk_math_questions_error_reason` 表明它是 0.5.0 结构，再 `CREATE TABLE IF NOT EXISTS knowledge_points(... UNIQUE name)`、`question_knowledge_points(... PRIMARY KEY(question_id, knowledge_point_id) ... RESTRICT)` 并保留中文注释；只在本事务/连接的 `utf8mb4` 中插入三个经批准的规范名称：`莱布尼茨判别法`、`绝对收敛与条件收敛`、`p 级数的敛散性`。预期 id=2 的旧文字必须与 `交错级数的莱布尼茨判别法与绝对收敛、条件收敛的判定（$p$ 级数）` 二进制原文一致；其它非空旧文字或行、非预期 id=2 数据、未预期缺失均报错并保留旧列，不会用标点或猜测自动建考点。处理新增行时，先人工核定并扩充显式映射后重跑。
4. 校验预期三行关联均存在、没有题目完全没有考点后，删除 `idx_math_questions_knowledge_point` 与 `math_questions.knowledge_point`。脚本不关闭 `foreign_key_checks`、不改题面/答案/解析/错因外键/错误时间/其它时间字段/统计和计划；DDL 分步提交而非单事务，失败后旧文字未丢、可修正后重跑，成功后重跑只做幂等完整性检查（新增已经完成不会再改任何行）。
5. 确认结果与实际六表结构一致后，重新启用当前 0.7.0 插件；不需要再次执行 003。在 `math*` 工作区验收：先分页读完已有字典，用已有 ID 保存多考点/单考点题；确认缺少概念时单独创建规范考点并复用返回 ID，保存时重复 ID 去重，更新为另一组已有 ID 是完整替换、省略不变；用只读 SQL 核对真实 `knowledge_points`、`question_knowledge_points` 及 `math_questions`。保存/创建工具的参数已分开，任何引用名称数组或旧单字符串 `knowledgePoint` 的外部提示/调用须同步更新；不要编造 ID，并发同名创建返回已有 ID。

### 已有库的注释迁移（0.4.0 → 0.4.1）

如果旧库要升级到当前结构，先停写并按照下方的“外键结构迁移”执行 002；001 仅用于补充旧类型表的注释（历史步骤），不会把文字列变成 ID 列。

仅增加表注释和全部字段注释，不改已有字段的类型、可空性、默认值、自增、更新时自动时间戳、CHECK 或外键规则。脚本不显式指定数据库名，必须先在客户端选择要升级的库；不要把该脚本执行到共享的未知库。

```powershell
# PowerShell 不直接支持 < 重定向，用 cmd 把 UTF-8 的 SQL 文件送入 mysql 客户端；
# mysql -p 会在终端提示输入口令（不要用明文口令代替 -p，除非只是在隔离的开发环境）。
cmd /c '"C:\development\MySQL Server 9.7\bin\mysql.exe" --protocol=TCP -h 127.0.0.1 -P 3306 -u root -p --default-character-set=utf8mb4 math < "C:\development\agent\deepseek\plugin\math\migrations\001_schema_comments.sql"'
# 注释迁移后核对当前会话外键检查为 1，并查看表/字段注释。
& 'C:\development\MySQL Server 9.7\bin\mysql.exe' --protocol=TCP -h 127.0.0.1 -P 3306 -u root -p --default-character-set=utf8mb4 math `
  -e "SELECT @@SESSION.foreign_key_checks AS fk_checks; SELECT TABLE_NAME,TABLE_COMMENT FROM information_schema.TABLES WHERE TABLE_SCHEMA='math' ORDER BY TABLE_NAME; SELECT TABLE_NAME,COLUMN_NAME,COLUMN_COMMENT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='math' ORDER BY TABLE_NAME,ORDINAL_POSITION;"
```

> 该版本 `mysql.exe` 的 `-e` 后不能使用 `SOURCE` 命令（会报语法错误）；请用上面的 `<` 文件重定向。文件内容不含外层 `DELIMITER` 变更，可直接由客户端执行。

- 脚本先保存当前连接的 `@@SESSION.foreign_key_checks`，仅在这一个连接的迁移期间临时关闭，最后恢复原值；重新连接后默认仍应为 `1`。不要用复制表或手工删除外键的方式代替。
- 只重声明已有列以附带 `COMMENT`，不删除或重建表，不插入、更新或删除任何业务行；`AUTO_INCREMENT`、索引、自增和 `ON UPDATE` 设置保持不变。
- 脚本可重复执行，重复应用相同的注释没有额外变化。执行前请保证连接字符集为 `utf8mb4`（脚本也设置 `SET NAMES utf8mb4`）。
- 0.4.1 的自动化用例使用独立的临时库验证：迁移前后对比表/列/索引/外键/检查约束与代表性业务行摘要，验证关闭和恢复会话外键检查、重复执行幂等，以及迁移后外键仍拒绝无效引用。
- 之后新环境由 `schema.js` 直接给新建的 `math_questions`、`error_reason`、`study_plans`、`study_statistics` 添加相同注释；插件启动时的幂等建表不对已经存在的旧表做 `ALTER`。

### 外键结构迁移（0.4.x → 0.5.0）

1. **先停用 `math` 插件**，确保没有模型在进行错题写入或更新，然后备份当前 schema。不要在插件运行时迁移。连接字符集使用 `utf8mb4`；[002 脚本](<migrations/002_math_questions_error_reason_fk.sql>) 不指定数据库名，必须在客户端选择正确的数据库（默认 `math`）。
2. 在已安装 MySQL 客户端的开发机，使用当前 root 的开发口令交互执行（不要把明文密码写进共享脚本/历史记录）：

   ```powershell
   & 'C:\development\MySQL Server 9.7\bin\mysql.exe' --protocol=TCP -h 127.0.0.1 -P 3306 -u root -p --default-character-set=utf8mb4 math < .\migrations\002_math_questions_error_reason_fk.sql
   ```

3. 脚本只为旧文字补字典行（按二进制精确匹配，沿用当前字典解析；找不到时插入原文字），回填可空 `error_reason_id`，新增 `fk_math_questions_error_reason ... ON DELETE RESTRICT` 与索引，确认映射无误后再删 `error_reason` 文字列。非空旧错因的文字保留在 `error_reason.reason`，题面、答案、解析、考点、错题时间、其它列、计划及统计不变；迁移回填显式保持 `updated_at`。不关闭 `foreign_key_checks`。
4. 脚本不是单事务 DDL；步骤幂等，遇错保留已完成的步骤（旧列在验证映射与外键成功前不删），排除阻塞后可重跑。迁移已完成后重跑是无副作用检查。
5. 重启/重新启用 0.5.0 插件并验收。可用如下语句核对没有不属于字典的错因、删除规则已生效；`SHOW CREATE TABLE math_questions` 应显示 `error_reason_id int DEFAULT NULL` 而非旧的 `mediumtext`，并包含 `FOREIGN KEY`：

   ```sql
   SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA='math' AND TABLE_NAME='math_questions' AND COLUMN_NAME='error_reason_id';
   SELECT COUNT(*) AS dangling_error_reason
     FROM math.math_questions q LEFT JOIN math.error_reason r ON r.id=q.error_reason_id
    WHERE q.error_reason_id IS NOT NULL AND r.id IS NULL;
   SELECT CONSTRAINT_NAME, DELETE_RULE FROM information_schema.REFERENTIAL_CONSTRAINTS
    WHERE CONSTRAINT_SCHEMA='math' AND CONSTRAINT_NAME='fk_math_questions_error_reason';
   ```

### 后续可扩展方向

1. 增加只读错题查询、按考点或时间检索、待复习提醒和安全删除，继续使用现有错题表。
2. 若需要时长、正确率、实际学习日期或任务完成情况，另行设计字段与迁移，不能从现有 `study_statistics` 条数推算。
3. 增加数学计算校验工具，辅助核验极限、积分、矩阵与级数结果。
4. 视需要增加面板时应遵守 DSH Client Slot 与主题规范，并提供预置查询语句以便读取数据。
5. 在插件文件夹保存一份总结日志采用 markdown 格式，在自动压缩或手动压缩上下文或发出 conclude 指令时总结错题与评价，追加标记时间、统计错误；这是独立待实现功能。
6. 添加一个前端页面用于查询数据库内容，预备几条 SQL 语句方便读取。
7. 每一道识别到的题目先分析考点，再按字典分页读取→规范 ID 复用/单独创建→保存已核验题目；当前教师指令已执行该流程，后续可增加辅助查询/审计。
8. 错因字典若需严格并发去重，在保留现有 ID 和文字兼容的前提下设计规范哈希列与唯一约束迁移（考点字典已具备唯一约束）。
9. 在现有字典与中间表基础上扩展**考点统计**专用查询工具或 `groupBy: 'knowledge_point'`：区分考点下题目数（`COUNT(DISTINCT qkp.question_id)`）与有效学习记录数（`COUNT(DISTINCT s.id)`，过滤 `voided_at IS NULL`）；多标签各组记录可重叠，不能把各组直接相加；不推算时长/正确率。若要让统计固定为“学习当时所属考点”，另设计历史快照表，不把当前实时归属误称历史归属。
10. 考点字典管理可后续增加规范别名、重命名或人工合并工具，当前唯一索引只解决排序规则意义下的重名，不自动合并语义近义词；需要合并时应保留主 ID、迁移去重关联并审计，不能直接删除仍被引用的字典行或在保存接口中静默处理。当前没有修改/删除/别名管理工具。
11. 字典规模增大后可增加关键词检索、语义候选召回与人工审核；现阶段先要求模型分页读完全量字典，不能以单页查询替代全量复核。
