-- Comptes API : clés machine-à-machine pour exposer les exports à une autre
-- application web. Seul le hash SHA-256 de la clé est stocké.
CREATE TABLE "ApiCredential" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "keyPrefix" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdById" INTEGER,
    "createdByEmail" TEXT,
    "lastUsedAt" TIMESTAMP(3),
    "lastUsedIp" TEXT,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApiCredential_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ApiCredential_keyHash_key" ON "ApiCredential"("keyHash");
CREATE INDEX "ApiCredential_isActive_idx" ON "ApiCredential"("isActive");
CREATE INDEX "ApiCredential_createdAt_idx" ON "ApiCredential"("createdAt");
