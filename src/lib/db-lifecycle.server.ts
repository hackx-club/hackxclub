import {
  ensurePostgresSchema,
  getPool,
  getPoolInfo,
  getSlowQueryBuffer,
  refreshRegistrationStatsView,
  timedQuery,
  type SlowQueryEntry,
} from "./db.server";

export type ExplainPreset = "registrations_cursor" | "registrations_status" | "stats_aggregate";

export interface ExplainAnalysisResult {
  ok: boolean;
  preset: ExplainPreset;
  executionTimeMs?: number;
  planningTimeMs?: number;
  topNodeType?: string;
  usesSeqScan?: boolean;
  sharedHitBlocks?: number;
  sharedReadBlocks?: number;
  planJson?: string;
  error?: string;
}

export interface IndexUsageStat {
  tableName: string;
  indexName: string;
  idxScan: number;
  idxTupRead: number;
  idxTupFetch: number;
  indexSize: string;
  unused: boolean;
}

export interface SlowQueryReport {
  inAppSlowQueries: SlowQueryEntry[];
  pgStatStatementsAvailable: boolean;
  pgTopSlowQueries: Array<{
    query: string;
    calls: number;
    meanExecTimeMs: number;
    totalExecTimeMs: number;
  }>;
}

export interface DatabaseMaintenanceResult {
  ok: boolean;
  refreshedMaterializedView: boolean;
  prunedWebhookEvents: number;
  analyzedTables: string[];
  error?: string;
}

export interface DatabaseHealthSummary {
  pool: ReturnType<typeof getPoolInfo>;
  migrations: Array<{ version: string; description: string; appliedAt: string }>;
  tableStats: Array<{
    tableName: string;
    liveRows: number;
    deadRows: number;
    tableSize: string;
  }>;
  cacheHitRatioPercent: number | null;
}

/**
 * Runs `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` against fixed parameterized query presets
 * so admins can inspect index usage, buffer hits, and sequential scans safely.
 */
export async function analyzeQueryExecution(
  preset: ExplainPreset,
  statusFilter = "confirmed",
): Promise<ExplainAnalysisResult> {
  const pool = await getPool();
  if (!pool) {
    return { ok: false, preset, error: "PostgreSQL pool is not connected." };
  }

  try {
    await ensurePostgresSchema(pool);
    const rows = await timedQuery(`explain:${preset}`, async () => {
      if (preset === "registrations_cursor") {
        return await pool`
          EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
          SELECT id, ticket_code, name, payment_status, created_at
          FROM public.registrations
          ORDER BY created_at DESC, id DESC
          LIMIT 50;
        `;
      }
      if (preset === "registrations_status") {
        return await pool`
          EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
          SELECT id, ticket_code, amount, track
          FROM public.registrations
          WHERE payment_status = ${statusFilter}
          ORDER BY created_at DESC
          LIMIT 50;
        `;
      }
      return await pool`
        EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
        SELECT track, total_count, confirmed_count, confirmed_revenue
        FROM public.mv_registration_stats;
      `;
    });

    const rawPlan = rows[0]?.["QUERY PLAN"] as Array<Record<string, unknown>> | undefined;
    const root = rawPlan?.[0];
    const planNode = (root?.["Plan"] || {}) as Record<string, unknown>;

    const hasSeqScan = (node: Record<string, unknown>): boolean => {
      if (node["Node Type"] === "Seq Scan") return true;
      const children = node["Plans"] as Array<Record<string, unknown>> | undefined;
      return Array.isArray(children) ? children.some(hasSeqScan) : false;
    };

    return {
      ok: true,
      preset,
      executionTimeMs: Number(root?.["Execution Time"] || 0),
      planningTimeMs: Number(root?.["Planning Time"] || 0),
      topNodeType: String(planNode["Node Type"] || ""),
      usesSeqScan: hasSeqScan(planNode),
      sharedHitBlocks: Number(planNode["Shared Hit Blocks"] || 0),
      sharedReadBlocks: Number(planNode["Shared Read Blocks"] || 0),
      planJson: root ? JSON.stringify(root, null, 2) : undefined,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      preset,
      error: err instanceof Error ? err.message : "Failed to run EXPLAIN ANALYZE.",
    };
  }
}

/**
 * Queries `pg_stat_user_indexes` to monitor index scan counts and sizes.
 */
export async function getIndexUsageStats(): Promise<{
  ok: boolean;
  indexes: IndexUsageStat[];
  error?: string;
}> {
  const pool = await getPool();
  if (!pool) {
    return { ok: false, indexes: [], error: "PostgreSQL pool is not connected." };
  }

  try {
    await ensurePostgresSchema(pool);
    const rows = await timedQuery(
      "monitor.index_usage",
      () =>
        pool`
        SELECT
          relname AS table_name,
          indexrelname AS index_name,
          idx_scan::bigint AS idx_scan,
          idx_tup_read::bigint AS idx_tup_read,
          idx_tup_fetch::bigint AS idx_tup_fetch,
          pg_size_pretty(pg_relation_size(indexrelid)) AS index_size
        FROM pg_stat_user_indexes
        WHERE schemaname = 'public'
        ORDER BY idx_scan DESC, pg_relation_size(indexrelid) DESC;
      `,
    );

    return {
      ok: true,
      indexes: rows.map((r) => {
        const scans = Number(r["idx_scan"] || 0);
        return {
          tableName: String(r["table_name"] || ""),
          indexName: String(r["index_name"] || ""),
          idxScan: scans,
          idxTupRead: Number(r["idx_tup_read"] || 0),
          idxTupFetch: Number(r["idx_tup_fetch"] || 0),
          indexSize: String(r["index_size"] || "0 bytes"),
          unused: scans === 0,
        };
      }),
    };
  } catch (err: unknown) {
    return {
      ok: false,
      indexes: [],
      error: err instanceof Error ? err.message : "Failed to fetch index usage stats.",
    };
  }
}

/**
 * Combines the in-app slow-query ring buffer with `pg_stat_statements` if available.
 */
export async function getSlowQueryReport(): Promise<SlowQueryReport> {
  const inAppSlowQueries = getSlowQueryBuffer();
  const pool = await getPool();
  if (!pool) {
    return {
      inAppSlowQueries,
      pgStatStatementsAvailable: false,
      pgTopSlowQueries: [],
    };
  }

  try {
    const extRows = await pool`
      SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements' LIMIT 1;
    `;
    if (extRows.length === 0) {
      return {
        inAppSlowQueries,
        pgStatStatementsAvailable: false,
        pgTopSlowQueries: [],
      };
    }

    const statRows = await pool`
      SELECT
        LEFT(query, 180) AS query,
        calls::bigint AS calls,
        ROUND(mean_exec_time::numeric, 2)::float AS mean_exec_time_ms,
        ROUND(total_exec_time::numeric, 2)::float AS total_exec_time_ms
      FROM pg_stat_statements
      ORDER BY mean_exec_time DESC
      LIMIT 15;
    `;

    return {
      inAppSlowQueries,
      pgStatStatementsAvailable: true,
      pgTopSlowQueries: statRows.map((r) => ({
        query: String(r["query"] || ""),
        calls: Number(r["calls"] || 0),
        meanExecTimeMs: Number(r["mean_exec_time_ms"] || 0),
        totalExecTimeMs: Number(r["total_exec_time_ms"] || 0),
      })),
    };
  } catch {
    return {
      inAppSlowQueries,
      pgStatStatementsAvailable: false,
      pgTopSlowQueries: [],
    };
  }
}

/**
 * Performs lifecycle maintenance: refreshes materialized views, prunes expired webhook
 * idempotency records, and runs `ANALYZE` on active tables so the query planner stays accurate.
 */
export async function runDatabaseMaintenance(opts?: {
  pruneWebhookEventsOlderThanDays?: number;
  refreshStats?: boolean;
  analyzeTables?: boolean;
}): Promise<DatabaseMaintenanceResult> {
  const retentionDays = Math.max(1, Math.floor(opts?.pruneWebhookEventsOlderThanDays ?? 30));
  const refreshStats = opts?.refreshStats ?? true;
  const analyzeTables = opts?.analyzeTables ?? true;

  const pool = await getPool();
  if (!pool) {
    return {
      ok: false,
      refreshedMaterializedView: false,
      prunedWebhookEvents: 0,
      analyzedTables: [],
      error: "PostgreSQL pool is not connected.",
    };
  }

  try {
    await ensurePostgresSchema(pool);

    const refreshedMaterializedView = refreshStats
      ? await refreshRegistrationStatsView(true)
      : false;

    const prunedRows = await timedQuery(
      "maintenance.prune_webhook_events",
      () =>
        pool`
        DELETE FROM public.webhook_events
        WHERE processed_at < now() - (${retentionDays} * interval '1 day')
        RETURNING event_id;
      `,
    );

    const analyzedTables: string[] = [];
    if (analyzeTables) {
      await pool`ANALYZE public.registrations;`;
      analyzedTables.push("public.registrations");
      await pool`ANALYZE public.payment_confirmations;`;
      analyzedTables.push("public.payment_confirmations");
      await pool`ANALYZE public.contact_messages;`;
      analyzedTables.push("public.contact_messages");
    }

    return {
      ok: true,
      refreshedMaterializedView,
      prunedWebhookEvents: prunedRows.length,
      analyzedTables,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      refreshedMaterializedView: false,
      prunedWebhookEvents: 0,
      analyzedTables: [],
      error: err instanceof Error ? err.message : "Database maintenance failed.",
    };
  }
}

/**
 * Returns pool connectivity, applied schema migrations, live/dead tuple counts, and buffer cache hit ratio.
 */
export async function getDatabaseHealthSummary(): Promise<DatabaseHealthSummary> {
  const poolInfo = getPoolInfo();
  const pool = await getPool();
  if (!pool) {
    return {
      pool: poolInfo,
      migrations: [],
      tableStats: [],
      cacheHitRatioPercent: null,
    };
  }

  try {
    await ensurePostgresSchema(pool);
    const [migrations, tableStats, cacheStats] = await Promise.all([
      pool`
        SELECT version, description, applied_at
        FROM public.schema_migrations
        ORDER BY applied_at DESC
        LIMIT 20;
      `.catch(() => []),
      pool`
        SELECT
          relname AS table_name,
          n_live_tup::bigint AS live_rows,
          n_dead_tup::bigint AS dead_rows,
          pg_size_pretty(pg_total_relation_size(relid)) AS table_size
        FROM pg_stat_user_tables
        WHERE schemaname = 'public'
        ORDER BY pg_total_relation_size(relid) DESC;
      `.catch(() => []),
      pool`
        SELECT
          CASE
            WHEN COALESCE(SUM(heap_blks_hit) + SUM(heap_blks_read), 0) = 0 THEN 100.0
            ELSE ROUND(
              (SUM(heap_blks_hit)::numeric / (SUM(heap_blks_hit) + SUM(heap_blks_read))) * 100,
              2
            )
          END::float AS hit_ratio
        FROM pg_statio_user_tables
        WHERE schemaname = 'public';
      `.catch(() => []),
    ]);

    return {
      pool: getPoolInfo(),
      migrations: migrations.map((m) => ({
        version: String(m["version"] || ""),
        description: String(m["description"] || ""),
        appliedAt: new Date(String(m["applied_at"] || Date.now())).toISOString(),
      })),
      tableStats: tableStats.map((t) => ({
        tableName: String(t["table_name"] || ""),
        liveRows: Number(t["live_rows"] || 0),
        deadRows: Number(t["dead_rows"] || 0),
        tableSize: String(t["table_size"] || "0 bytes"),
      })),
      cacheHitRatioPercent:
        cacheStats[0]?.["hit_ratio"] !== undefined && cacheStats[0]?.["hit_ratio"] !== null
          ? Number(cacheStats[0]["hit_ratio"])
          : null,
    };
  } catch {
    return {
      pool: poolInfo,
      migrations: [],
      tableStats: [],
      cacheHitRatioPercent: null,
    };
  }
}
