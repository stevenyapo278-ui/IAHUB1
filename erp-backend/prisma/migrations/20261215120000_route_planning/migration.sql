-- Coordonnées GPS des lieux (planificateur de sorties)
ALTER TABLE "Location" ADD COLUMN "latitude" DOUBLE PRECISION,
ADD COLUMN "longitude" DOUBLE PRECISION;

-- Planification des sorties (tournées de techniciens)
CREATE TABLE "RoutePlan" (
    "id" SERIAL NOT NULL,
    "title" TEXT NOT NULL,
    "scheduledFor" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PLANNED',
    "driverId" INTEGER,
    "driverName" TEXT,
    "startLabel" TEXT,
    "startLatitude" DOUBLE PRECISION,
    "startLongitude" DOUBLE PRECISION,
    "roundTrip" BOOLEAN NOT NULL DEFAULT false,
    "totalDistanceKm" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "totalDurationMin" INTEGER NOT NULL DEFAULT 0,
    "notes" TEXT,
    "createdById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "RoutePlan_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "RouteStop" (
    "id" SERIAL NOT NULL,
    "routeId" INTEGER NOT NULL,
    "ticketId" INTEGER NOT NULL,
    "position" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "locationName" TEXT,
    "address" TEXT,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "completedAt" TIMESTAMP(3),
    "notes" TEXT,
    CONSTRAINT "RouteStop_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "RoutePlan_scheduledFor_idx" ON "RoutePlan"("scheduledFor");
CREATE INDEX "RoutePlan_status_idx" ON "RoutePlan"("status");
CREATE INDEX "RouteStop_routeId_position_idx" ON "RouteStop"("routeId", "position");
CREATE INDEX "RouteStop_ticketId_idx" ON "RouteStop"("ticketId");

ALTER TABLE "RouteStop" ADD CONSTRAINT "RouteStop_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "RoutePlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
