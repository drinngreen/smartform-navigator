import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const backupSecret = Deno.env.get("BACKUP_VPS_SECRET")!;
    const vpsEndpoint = Deno.env.get("BACKUP_VPS_ENDPOINT")?.trim() ||
      "http://46.224.136.98:4000/upload-backup";


    const supabase = createClient(supabaseUrl, serviceRoleKey);

    // Get all public tables
    const { data: tables, error: tablesError } = await supabase.rpc(
      "exec_sql_readonly",
      {
        query: `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`,
      }
    );

    if (tablesError) throw new Error(`Tables query failed: ${tablesError.message}`);

    const tableNames: string[] = (tables as any[]).map((t: any) => t.table_name);

    // Export each table in pages. A read error must fail the whole backup:
    // an empty table in the archive would silently lose data on restore.
    // Adaptive page size: wide JSONB tables (e.g. rentri_operazioni) time out
    // at 1000 rows, so on timeout the page shrinks and is retried.
    const MAX_PAGE = 1000;
    const MIN_PAGE = 10;
    const MAX_ROWS = 200000;
    // Memory-safe: each table is uploaded on its own (split into parts of
    // PART_ROWS), so only one chunk is ever held in memory. A single giant
    // payload made the runtime kill the worker (HTTP 546).
    const PART_ROWS = 5000;
    const ts = new Date().toISOString().replace(/[:.]/g, "-");
    const filename = `backup_${ts}`;
    let uploads = 0;
    let lastStatus = 0;

    const upload = async (tableName: string, part: number, rows: any[]) => {
      const name = `${filename}__${tableName}__part${String(part).padStart(3, "0")}.json`;
      let response: Response;
      try {
        response = await fetch(vpsEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ data: { [tableName]: rows }, filename: name, secret: backupSecret }),
          signal: AbortSignal.timeout(60_000),
        });
      } catch (netErr) {
        throw new Error(
          `Backup destination unreachable (${vpsEndpoint}). Set the BACKUP_VPS_ENDPOINT secret to a reachable URL or bring the backup server online. Details: ${(netErr as Error).message}`
        );
      }
      const responseText = await response.text();
      if (!response.ok) throw new Error(`VPS responded ${response.status}: ${responseText}`);
      uploads++;
      lastStatus = response.status;
    };

    for (const tableName of tableNames) {
      let chunk: any[] = [];
      let part = 1;
      let total = 0;
      let from = 0;
      let pageSize = MAX_PAGE;
      while (true) {
        if (from >= MAX_ROWS) {
          throw new Error(`Backup aborted: table "${tableName}" exceeds the ${MAX_ROWS} row export limit`);
        }
        const { data: page, error } = await supabase
          .from(tableName)
          .select("*")
          .range(from, from + pageSize - 1);

        if (error) {
          const isTimeout = error.code === "57014" || /timeout/i.test(error.message);
          if (isTimeout && pageSize > MIN_PAGE) {
            pageSize = Math.max(MIN_PAGE, Math.floor(pageSize / 4));
            continue;
          }
          throw new Error(
            `Backup aborted: failed to read table "${tableName}" (rows ${from}-${from + pageSize - 1}): ${error.message}`
          );
        }

        const batch = page || [];
        for (const r of batch) chunk.push(r);
        total += batch.length;
        if (chunk.length >= PART_ROWS) {
          await upload(tableName, part++, chunk);
          chunk = [];
        }
        if (batch.length < pageSize) break;
        from += pageSize;
      }
      // Always upload the last part (also empty tables, so restore sees them).
      if (chunk.length > 0 || part === 1) await upload(tableName, part, chunk);
      console.log(`Table ${tableName}: ${total} rows`);
    }

    const response = { status: lastStatus };
    console.log(`Backup sent: ${filename}, tables: ${tableNames.length}, uploads: ${uploads}`);

    return new Response(
      JSON.stringify({
        success: true,
        filename,
        tables_count: tableNames.length,
        uploads,
        vps_status: response.status,
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (error) {
    console.error("Backup failed:", error);
    return new Response(
      JSON.stringify({ success: false, error: error.message }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
