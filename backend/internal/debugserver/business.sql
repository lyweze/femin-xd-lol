-- Each column is a bigint gauge. Keep dimensions independent of catalog size.
WITH audience AS (
    SELECT count(DISTINCT user_id) AS listeners_30d,
           count(DISTINCT user_id) FILTER (WHERE played_at >= now() - interval '7 days') AS listeners_7d,
           count(DISTINCT user_id) FILTER (WHERE recent) AS listeners_24h,
           count(DISTINCT track_id) FILTER (WHERE recent) AS unique_tracks_24h,
           count(*) FILTER (WHERE recent) AS plays_24h,
           count(*) FILTER (WHERE recent AND ms_listened < 10000) AS short_plays_24h,
           count(*) FILTER (WHERE recent AND ms_listened >= 30000) AS long_plays_24h,
           coalesce(sum(ms_listened) FILTER (WHERE recent), 0) AS listened_milliseconds_24h
    FROM (
        SELECT *, played_at >= now() - interval '24 hours' AS recent
        FROM listening_history WHERE played_at >= now() - interval '30 days'
    ) history
), accounts AS (
    SELECT count(*) AS users,
           count(*) FILTER (WHERE role = 'admin') AS admins,
           count(*) FILTER (WHERE created_at >= now() - interval '24 hours') AS registrations_24h,
           count(*) FILTER (WHERE created_at >= now() - interval '7 days') AS registrations_7d
    FROM users WHERE deleted_at IS NULL
), releases AS (
    SELECT count(*) FILTER (WHERE published_at IS NULL) AS albums_draft,
           count(*) FILTER (WHERE published_at > now()) AS albums_scheduled,
           count(*) FILTER (WHERE published_at <= now()) AS albums_live,
           count(*) FILTER (WHERE cover_key IS NULL) AS albums_no_cover
    FROM albums WHERE deleted_at IS NULL
), catalog AS (
    SELECT count(*) AS tracks,
           count(*) FILTER (WHERE t.status = 'draft') AS tracks_draft,
           count(*) FILTER (WHERE t.status = 'processing') AS tracks_processing,
           count(*) FILTER (WHERE t.status = 'failed') AS tracks_failed,
           count(*) FILTER (WHERE t.status = 'ready') AS tracks_ready,
           count(*) FILTER (WHERE t.status = 'ready' AND a.published_at <= now()) AS tracks_live,
           coalesce(sum(t.duration_ms) FILTER (WHERE t.status = 'ready' AND a.published_at <= now()),0) AS live_milliseconds,
           count(l.track_id) AS tracks_lyrics,
           count(*) FILTER (WHERE l.synced) AS tracks_synced
    FROM tracks t JOIN albums a ON a.id = t.album_id
    LEFT JOIN (SELECT track_id, bool_or(synced) AS synced FROM lyrics GROUP BY track_id) l ON l.track_id = t.id
    WHERE t.deleted_at IS NULL AND a.deleted_at IS NULL
), storage AS (
    SELECT coalesce(sum(size_bytes) FILTER (WHERE kind = 'source'),0)::bigint AS source_bytes,
           coalesce(sum(size_bytes) FILTER (WHERE kind = 'stream'),0)::bigint AS stream_bytes
    FROM track_files
), queue AS (
    SELECT count(*) FILTER (WHERE status = 'pending') AS jobs_pending,
           count(*) FILTER (WHERE status = 'running') AS jobs_running,
           count(*) FILTER (WHERE status = 'failed') AS jobs_failed,
           count(*) FILTER (WHERE status = 'done') AS jobs_done,
           count(*) FILTER (WHERE attempts > 1) AS jobs_retried,
           greatest(0,extract(epoch FROM now() - min(run_at) FILTER (WHERE status = 'pending')))::bigint AS queue_wait_seconds,
           greatest(0,extract(epoch FROM now() - min(updated_at) FILTER (WHERE status = 'running')))::bigint AS oldest_running_seconds
    FROM jobs
)
SELECT *, (SELECT count(*) FROM artists WHERE deleted_at IS NULL) AS artists,
       pg_database_size(current_database()) AS database_bytes,
       pg_total_relation_size('listening_history') AS history_bytes
FROM audience CROSS JOIN accounts CROSS JOIN releases CROSS JOIN catalog CROSS JOIN storage CROSS JOIN queue
