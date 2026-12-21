          "UPDATE audit_crawl_sessions SET status='running',started_at=COALESCE(started_at,$1::timestamptz),updated_at=$1::timestamptz WHERE id=$2::uuid",
          [createdAt, input.sessionId],
        );
      }
      return mapJob(rows[0]);
    });
  }

  async claimNextJob(input: {
    workerId: string; now: string; leaseMs: number; kind?: CrawlSessionKind;
  }): Promise<CrawlSessionJob | null> {
    validTime(input.now, 'now');
    if (!input.workerId.trim()) throw new TypeError('workerId must be non-empty');
    const expiresAt = leaseExpiry(input.now, input.leaseMs);
    const token = globalThis.crypto.randomUUID();
    return this.client.begin(async (tx) => {
      await tx.unsafe(
        `UPDATE crawl_session_jobs j SET status='failed',last_error=COALESCE(last_error,'Worker lease expired after maximum attempts'),
          lease_token=NULL,lease_owner=NULL,lease_expires_at=NULL,completed_at=$1::timestamptz,updated_at=$1::timestamptz
         FROM audit_crawl_sessions s
         WHERE s.id=j.session_id AND s.status IN ('queued','running') AND j.status='processing'
           AND j.lease_expires_at <= $1::timestamptz AND j.retry_count >= j.max_attempts`,
        [input.now],
      );
      await tx.unsafe(
        `UPDATE audit_crawl_sessions s SET status='failed',