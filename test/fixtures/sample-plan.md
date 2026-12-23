This plan was drafted after the third late invoice run in a month. Read the risks before the steps.

# Move invoice generation to a job queue

## Context

The billing service creates invoices with a nightly cron task that starts at 02:00 UTC. It loads every active account, renders a PDF for each one and emails it, all in a single process. In October the service had 4,200 active accounts and the run took about 95 minutes. In November it passed 6,000 accounts and twice ran past 05:00, when the database backup starts. The backup and the invoice run then compete for the same connections, and both slow down.

When the process crashes halfway, nothing records which accounts were already handled. The on-call engineer compares the email provider's log with the account table by hand and reruns the remaining accounts with a one-off script. This happened three times since September. One of those reruns sent 212 customers the same invoice twice, and support spent two days answering replies.

## Goal

Generate and send each invoice as an independent job, so that a failure affects one account, a retry is safe, and the whole run finishes before 04:00 UTC with 10,000 accounts. Success means no manual reconciliation after a crash and no duplicate invoice emails.

## Approach

### Add a queue table

We will use the existing PostgreSQL database as the queue instead of adding Redis or a hosted queue. A new `invoice_jobs` table holds the account id, the billing period, a status, an attempt count and the last error. A unique index on account id and billing period makes a second enqueue a no-op.

```sql
-- one row per account and billing period
CREATE UNIQUE INDEX invoice_jobs_period
  ON invoice_jobs (account_id, billing_period);
```

Workers claim rows with `FOR UPDATE SKIP LOCKED`, which lets several of them run without taking the same job.

### Split rendering from sending

Each job has two stages. The first renders the PDF and stores it in object storage. The second sends the email and records the provider's message id. A retry after a failed send reuses the stored PDF. Before sending, the worker checks whether a message id is already recorded for that job.

### Run four workers

Four worker processes start at 02:00. Each handles one job at a time, so the database sees at most four extra connections. A job that fails is retried with a delay of 1, 5 and 25 minutes, then marked `failed` and listed in the morning alert.

## Steps

1. Create the `invoice_jobs` table and its unique index with a migration.
2. Move rendering and sending into functions that take one account id.
3. Write the enqueue task and the worker loop.
4. Add a dashboard panel with counts per status.
5. Run the new path in shadow mode for one billing cycle: it renders PDFs but sends nothing.
6. Switch sending to the workers and remove the old cron task two weeks later.

## Decisions needed

We propose PostgreSQL as the queue. Redis would be faster, but it adds a service that nobody on the team has operated in production. At 10,000 jobs per night the table approach has plenty of headroom. If you expect more than one invoice run per day, or other teams want to share the queue, say so now because that changes the answer.

We also propose keeping failed jobs for 90 days and deleting completed ones after 400 days, which covers the yearly audit.

## Risks

A crash between the email provider accepting a message and the worker recording the message id can still send a duplicate. The provider offers idempotency keys for 24 hours; we will pass the job id as the key, which covers retries within that window but not a manual rerun the next week.

Shadow mode doubles PDF rendering load for one cycle. The migration adds a table and does not lock existing ones.

The dashboard panel depends on the metrics upgrade planned for January, and might slip.

## Rollback

The old cron task stays in the codebase, disabled by a flag, until two billing cycles have passed. Turning the flag back on restores the previous behaviour. Before doing that, the on-call engineer must stop the workers, or both paths will send invoices.

## Out of scope

Changing the invoice layout, moving to a different email provider, and billing more often than monthly are not part of this work. We will not backfill job rows for past periods.

## Testing

- Unit tests for claiming, retry delays and the duplicate check.
- An integration test that kills a worker between render and send, then verifies exactly one email.
- A load test with 10,000 synthetic accounts that must finish in under 90 minutes.

## Acceptance criteria

The run finishes before 04:00 UTC for three nights in a row, no customer receives a duplicate, and a killed worker recovers without any manual step.

## Open questions

Who owns the morning alert when a job is marked `failed`: billing or the on-call engineer? Do we need to keep the PDFs after they are sent, and for how long?

## Schedule

Two engineers, about three weeks of work, then one billing cycle in shadow mode. We would start on 6 January.
