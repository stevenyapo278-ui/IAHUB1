-- Tâches planifiées : envoi récurrent ou ponctuel d'extractions de tickets.
CREATE TABLE "ScheduledTask" (
  "id" SERIAL NOT NULL,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL DEFAULT 'TICKET_EXPORT',
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "scheduleType" TEXT NOT NULL,
  "recurrence" TEXT,
  "runAt" TIMESTAMP(3),
  "timeOfDay" TEXT,
  "dayOfWeek" INTEGER,
  "dayOfMonth" INTEGER,
  "intervalMinutes" INTEGER,
  "timezone" TEXT NOT NULL DEFAULT 'Africa/Abidjan',
  "config" JSONB NOT NULL,
  "nextRunAt" TIMESTAMP(3),
  "lastRunAt" TIMESTAMP(3),
  "lastStatus" TEXT,
  "lastError" TEXT,
  "runCount" INTEGER NOT NULL DEFAULT 0,
  "createdById" INTEGER,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ScheduledTask_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ScheduledTaskRun" (
  "id" SERIAL NOT NULL,
  "taskId" INTEGER NOT NULL,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP(3),
  "status" TEXT NOT NULL,
  "message" TEXT,
  "ticketCount" INTEGER,
  "triggeredBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ScheduledTaskRun_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ScheduledTask_isActive_nextRunAt_idx" ON "ScheduledTask"("isActive", "nextRunAt");
CREATE INDEX "ScheduledTask_type_idx" ON "ScheduledTask"("type");
CREATE INDEX "ScheduledTaskRun_taskId_startedAt_idx" ON "ScheduledTaskRun"("taskId", "startedAt");
CREATE INDEX "ScheduledTaskRun_createdAt_idx" ON "ScheduledTaskRun"("createdAt");

ALTER TABLE "ScheduledTask" ADD CONSTRAINT "ScheduledTask_createdById_fkey"
  FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ScheduledTaskRun" ADD CONSTRAINT "ScheduledTaskRun_taskId_fkey"
  FOREIGN KEY ("taskId") REFERENCES "ScheduledTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;
